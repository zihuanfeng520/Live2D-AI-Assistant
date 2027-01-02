/**
 * Voice input controller supporting:
 * 1. Push-to-talk recording (browser MediaRecorder with automatic Windows PyAudio fallback)
 * 2. Hands-Free Full-Duplex Continuous VAD mode with Chromium WebRTC AEC3,
 *    350ms pre-roll PCM capture, pure-JS 16kHz mono WAV encoding (zero ffmpeg required!),
 *    automatic silence segmentation, and instant barge-in interruption.
 */

function _downsampleAndEncodeWav16k(floatChunks, srcSampleRate) {
  let totalLen = 0;
  for (const c of floatChunks) totalLen += c.length;
  if (totalLen === 0) return new Blob([], { type: "audio/wav" });

  const merged = new Float32Array(totalLen);
  let off = 0;
  for (const c of floatChunks) {
    merged.set(c, off);
    off += c.length;
  }

  const targetRate = 16000;
  let samples;
  if (srcSampleRate === targetRate) {
    samples = merged;
  } else {
    const ratio = srcSampleRate / targetRate;
    const outLen = Math.max(1, Math.floor(merged.length / ratio));
    samples = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const pos = i * ratio;
      const idx = Math.floor(pos);
      const frac = pos - idx;
      const a = merged[idx] || 0;
      const b = merged[Math.min(idx + 1, merged.length - 1)] || 0;
      samples[i] = a + (b - a) * frac;
    }
  }

  const dataBytes = samples.length * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);
  const writeStr = (o, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(o + i, s.charCodeAt(i));
  };
  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, targetRate, true);
  view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  let pos = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(pos, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
    pos += 2;
  }
  return new Blob([buf], { type: "audio/wav" });
}

export class VoiceInputController {
  constructor() {
    this.isRecording = false;
    this.mediaRecorder = null;
    this.mediaStream = null;
    this.chunks = [];
    this.autoStopTimer = null;
    this._recordStartedAt = 0;
    this._discardNextStop = false;

    // Hands-free full-duplex VAD state
    this.handsFreeActive = false;
    this._hfStream = null;
    this._hfCtx = null;
    this._hfSource = null;
    this._hfProc = null;
    this._hfSpeaking = false;
    this._hfSpeechStartMs = 0;
    this._hfLastVoiceMs = 0;
    this._hfOnsetFrames = 0;
    this._hfNoiseFloor = 0.008;
    this._hfPreRoll = [];
    this._hfCaptured = [];
    this._hfBusyUploading = false;
    this._hfConfig = {
      threshold: 0.026,
      silenceMs: 1000,
      maxSeconds: 15,
      bargeInEnabled: true,
    };

    this.onStateChange = null; // (state: 'idle' | 'listening' | 'recording' | 'transcribing') => void
    this.onSpeechStart = null; // () => void (fired on VAD onset for instant barge-in interruption!)
    this.onResult = null; // ({ text, engine }) => void
    this.onError = null; // (msg: string) => void
    this.isAssistantSpeaking = () => false; // Injected by HanserApp to tune barge-in threshold
  }

  _setState(state) {
    if (typeof this.onStateChange === "function") {
      this.onStateChange(state);
    }
  }

  // -------------------------------------------------------------------------
  // Hands-Free Full-Duplex Continuous VAD Mode (with WebRTC AEC3 & Barge-In)
  // -------------------------------------------------------------------------
  updateHandsFreeConfig(opts = {}) {
    if (typeof opts.threshold === "number") this._hfConfig.threshold = opts.threshold;
    if (typeof opts.silenceMs === "number") this._hfConfig.silenceMs = opts.silenceMs;
    if (typeof opts.maxSeconds === "number") this._hfConfig.maxSeconds = opts.maxSeconds;
    if (typeof opts.bargeInEnabled === "boolean") this._hfConfig.bargeInEnabled = opts.bargeInEnabled;
  }

  async startHandsFree(opts = {}) {
    this.updateHandsFreeConfig(opts);
    if (this.handsFreeActive) return true;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      if (typeof this.onError === "function") {
        this.onError("此環境不支援瀏覽器連續麥克風串流，請改用單次點擊麥克風錄音。");
      }
      return false;
    }

    try {
      this._hfStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
          channelCount: 1,
        },
      });
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this._hfCtx = new AudioCtx();
      this._hfSource = this._hfCtx.createMediaStreamSource(this._hfStream);
      // 2048 samples @ 48kHz ≈ 42.6ms frame cadence
      this._hfProc = this._hfCtx.createScriptProcessor(2048, 1, 1);

      const muteGain = this._hfCtx.createGain();
      muteGain.gain.value = 0;
      this._hfSource.connect(this._hfProc);
      this._hfProc.connect(muteGain);
      muteGain.connect(this._hfCtx.destination);

      this._hfPreRoll = [];
      this._hfCaptured = [];
      this._hfSpeaking = false;
      this._hfOnsetFrames = 0;
      this._hfNoiseFloor = 0.008;
      this.handsFreeActive = true;
      this._setState("listening");

      this._hfProc.onaudioprocess = (ev) => this._onHandsFreeAudioFrame(ev);
      return true;
    } catch (err) {
      this.stopHandsFree();
      if (typeof this.onError === "function") {
        this.onError(`無法啟動免按鍵連續語音模式：${err.message || err}`);
      }
      return false;
    }
  }

  stopHandsFree() {
    this.handsFreeActive = false;
    this._hfSpeaking = false;
    this._hfOnsetFrames = 0;
    this._hfPreRoll = [];
    this._hfCaptured = [];
    if (this._hfProc) {
      try {
        this._hfProc.onaudioprocess = null;
        this._hfProc.disconnect();
      } catch (_) {}
      this._hfProc = null;
    }
    if (this._hfSource) {
      try {
        this._hfSource.disconnect();
      } catch (_) {}
      this._hfSource = null;
    }
    if (this._hfCtx) {
      try {
        this._hfCtx.close();
      } catch (_) {}
      this._hfCtx = null;
    }
    if (this._hfStream) {
      for (const t of this._hfStream.getTracks()) {
        try {
          t.stop();
        } catch (_) {}
      }
      this._hfStream = null;
    }
    if (!this.isRecording) {
      this._setState("idle");
    }
  }

  _onHandsFreeAudioFrame(ev) {
    if (!this.handsFreeActive || this._hfBusyUploading) return;
    const input = ev.inputBuffer.getChannelData(0);
    const frameCopy = new Float32Array(input.length);
    frameCopy.set(input);

    // Compute frame RMS energy
    let sumSq = 0;
    for (let i = 0; i < frameCopy.length; i++) {
      sumSq += frameCopy[i] * frameCopy[i];
    }
    const rms = Math.sqrt(sumSq / frameCopy.length);

    const botTalking = typeof this.isAssistantSpeaking === "function" && this.isAssistantSpeaking();
    // Require slightly stronger speech energy to trigger barge-in when assistant is talking (prevents speaker echo)
    const baseThresh = Math.max(this._hfConfig.threshold, this._hfNoiseFloor * 2.4);
    const effectiveThresh = botTalking ? baseThresh * 1.65 : baseThresh;
    const now = performance.now();

    if (!this._hfSpeaking) {
      // Keep ~350ms pre-roll ring buffer (8 frames of ~43ms) so the first syllable is preserved
      this._hfPreRoll.push(frameCopy);
      if (this._hfPreRoll.length > 8) this._hfPreRoll.shift();

      if (rms >= effectiveThresh) {
        if (botTalking && !this._hfConfig.bargeInEnabled) {
          return;
        }
        this._hfOnsetFrames += 1;
        // Require 3 consecutive speech frames (~130ms) to ignore keyboard taps / mouse clicks
        if (this._hfOnsetFrames >= 3) {
          this._hfSpeaking = true;
          this._hfSpeechStartMs = now;
          this._hfLastVoiceMs = now;
          this._hfCaptured = this._hfPreRoll.slice();
          this._hfPreRoll = [];
          this.isRecording = true;
          this._setState("recording");
          if (typeof this.onSpeechStart === "function") {
            this.onSpeechStart();
          }
        }
      } else {
        this._hfOnsetFrames = 0;
        // Slowly adapt ambient noise floor when quiet
        this._hfNoiseFloor = this._hfNoiseFloor * 0.96 + Math.min(rms, 0.03) * 0.04;
      }
      return;
    }

    // Currently capturing user speech
    this._hfCaptured.push(frameCopy);
    if (rms >= baseThresh * 0.8) {
      this._hfLastVoiceMs = now;
    }

    const silenceElapsed = now - this._hfLastVoiceMs;
    const speechDuration = now - this._hfSpeechStartMs;
    if (silenceElapsed >= this._hfConfig.silenceMs || speechDuration >= this._hfConfig.maxSeconds * 1000) {
      const captured = this._hfCaptured;
      const sr = this._hfCtx ? this._hfCtx.sampleRate : 48000;
      this._hfCaptured = [];
      this._hfSpeaking = false;
      this._hfOnsetFrames = 0;
      this.isRecording = false;

      if (speechDuration < 380) {
        this._setState(this.handsFreeActive ? "listening" : "idle");
        return;
      }
      this._uploadHandsFreeSegment(captured, sr);
    }
  }

  async _uploadHandsFreeSegment(floatChunks, sampleRate) {
    this._hfBusyUploading = true;
    this._setState("transcribing");
    try {
      const wavBlob = _downsampleAndEncodeWav16k(floatChunks, sampleRate);
      const fd = new FormData();
      fd.append("file", wavBlob, "vad_speech.wav");
      const resp = await fetch("/api/stt/transcribe", { method: "POST", body: fd });
      const data = await resp.json();
      if (resp.ok && data.text && data.text.trim()) {
        if (typeof this.onResult === "function") this.onResult(data);
      }
    } catch (err) {
      console.debug("Hands-free STT segment skipped:", err);
    } finally {
      this._hfBusyUploading = false;
      this._setState(this.handsFreeActive ? "listening" : "idle");
    }
  }

  // -------------------------------------------------------------------------
  // Push-to-Talk Single Utterance Recording
  // -------------------------------------------------------------------------
  async toggle(maxSeconds = 15) {
    if (this.isRecording) {
      this.stop();
      return;
    }
    await this.start(maxSeconds);
  }

  async start(maxSeconds = 15) {
    if (this.isRecording) return;

    if (navigator.mediaDevices && navigator.mediaDevices.getUserMedia && typeof MediaRecorder !== "undefined") {
      try {
        this.mediaStream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
          ? "audio/webm;codecs=opus"
          : MediaRecorder.isTypeSupported("audio/webm")
          ? "audio/webm"
          : "";
        this.mediaRecorder = mimeType
          ? new MediaRecorder(this.mediaStream, { mimeType })
          : new MediaRecorder(this.mediaStream);
        this.chunks = [];

        this.mediaRecorder.ondataavailable = (e) => {
          if (e.data && e.data.size > 0) this.chunks.push(e.data);
        };
        this.mediaRecorder.onstop = () => this._handleRecordingComplete();

        this._discardNextStop = false;
        this._recordStartedAt = Date.now();
        this.mediaRecorder.start();
        this.isRecording = true;
        this._setState("recording");

        clearTimeout(this.autoStopTimer);
        this.autoStopTimer = setTimeout(() => {
          if (this.isRecording) this.stop();
        }, Math.max(3, maxSeconds) * 1000);
        return;
      } catch (err) {
        this._cleanupStream();
        console.warn("Browser getUserMedia unavailable, falling back to local PyAudio:", err);
      }
    }

    this.isRecording = true;
    this._setState("recording");
    try {
      const resp = await fetch("/api/stt/record-local", { method: "POST" });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.detail || "麥克風辨識失敗");
      if (typeof this.onResult === "function") this.onResult(data);
    } catch (err) {
      if (typeof this.onError === "function") this.onError(err.message || "語音辨識失敗");
    } finally {
      this.isRecording = false;
      this._setState(this.handsFreeActive ? "listening" : "idle");
    }
  }

  stop() {
    clearTimeout(this.autoStopTimer);
    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      try {
        this.mediaRecorder.stop();
      } catch (_) {}
    }
    this.isRecording = false;
  }

  /**
   * Aborts an active push-to-talk recording cleanly without uploading or transcribing
   * (used when cycling quickly from Mic -> Continuous Conversation mode).
   */
  cancel() {
    this._discardNextStop = true;
    clearTimeout(this.autoStopTimer);
    this.chunks = [];
    if (this.mediaRecorder && this.mediaRecorder.state !== "inactive") {
      try {
        this.mediaRecorder.stop();
      } catch (_) {}
    } else {
      this._cleanupStream();
    }
    this.isRecording = false;
    this._setState(this.handsFreeActive ? "listening" : "idle");
  }

  getRecordingDurationMs() {
    return this._recordStartedAt > 0 ? Math.max(0, Date.now() - this._recordStartedAt) : 0;
  }

  _cleanupStream() {
    if (this.mediaStream) {
      for (const t of this.mediaStream.getTracks()) {
        try {
          t.stop();
        } catch (_) {}
      }
      this.mediaStream = null;
    }
    this.mediaRecorder = null;
  }

  async _handleRecordingComplete() {
    const discard = this._discardNextStop;
    this._discardNextStop = false;
    const mime = this.mediaRecorder?.mimeType || "audio/webm";
    const blob = new Blob(this.chunks, { type: mime });
    this.chunks = [];
    this._cleanupStream();

    if (discard) {
      this._setState(this.handsFreeActive ? "listening" : "idle");
      return;
    }

    if (blob.size < 400) {
      this._setState(this.handsFreeActive ? "listening" : "idle");
      if (typeof this.onError === "function") this.onError("錄音時間太短，請按住或說完再點擊停止。");
      return;
    }

    this._setState("transcribing");
    try {
      const fd = new FormData();
      fd.append("file", blob, "recording.webm");
      const resp = await fetch("/api/stt/transcribe", { method: "POST", body: fd });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.detail || "語音辨識失敗");
      if (typeof this.onResult === "function") this.onResult(data);
    } catch (err) {
      if (typeof this.onError === "function") this.onError(err.message || "語音辨識失敗");
    } finally {
      this._setState(this.handsFreeActive ? "listening" : "idle");
    }
  }
}
