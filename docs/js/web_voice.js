/**
 * Pure-browser Voice Engine (Option A: 100% static GitHub Pages compatible).
 * - STT: Browser native Web Speech API (SpeechRecognition / webkitSpeechRecognition), free & zero key
 * - TTS:
 *   1) 'mute'    -> pure text mode
 *   2) 'browser' -> free built-in window.speechSynthesis + procedural lip-sync envelope
 *   3) 'proxy'   -> optional user-supplied CORS-enabled TTS proxy URL + WebAudio AnalyserNode lip-sync
 */

export class WebVoiceEngine {
  constructor(storage) {
    this.storage = storage;
    this._speaking = false;
    this._speechEnvelope = 0;
    this._speechPhase = 0;
    this._recognition = null;
    this._listening = false;

    // Optional WebAudio analyser for custom proxy TTS audio
    this._audioCtx = null;
    this._analyser = null;
    this._freqData = null;
    this._activeAudio = null;
  }

  isSpeaking() {
    return this._speaking;
  }

  getMouthLevel() {
    if (this._analyser && this._activeAudio && !this._activeAudio.paused) {
      this._analyser.getByteFrequencyData(this._freqData);
      let sum = 0;
      const len = Math.min(28, this._freqData.length);
      for (let i = 2; i < len; i++) sum += this._freqData[i];
      const rms = sum / ((len - 2) * 255);
      return Math.min(1, rms * 1.9);
    }
    if (this._speaking) {
      this._speechPhase += 0.34;
      const target = 0.24 + Math.abs(Math.sin(this._speechPhase)) * 0.42 + Math.abs(Math.cos(this._speechPhase * 1.7)) * 0.22;
      this._speechEnvelope += (target - this._speechEnvelope) * 0.35;
      return this._speechEnvelope;
    }
    this._speechEnvelope *= 0.8;
    return this._speechEnvelope;
  }

  listBrowserVoices() {
    if (!("speechSynthesis" in window)) return [];
    const list = window.speechSynthesis.getVoices() || [];
    // Prioritize Chinese & Japanese voices first
    return [...list].sort((a, b) => {
      const score = (v) => {
        const l = (v.lang || "").toLowerCase();
        if (l.startsWith("zh-tw") || l.startsWith("zh-hk")) return 0;
        if (l.startsWith("zh")) return 1;
        if (l.startsWith("ja")) return 2;
        if (l.startsWith("en")) return 3;
        return 4;
      };
      return score(a) - score(b);
    });
  }

  stopSpeaking() {
    this._speaking = false;
    this._speechEnvelope = 0;
    if ("speechSynthesis" in window) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    if (this._activeAudio) {
      try {
        this._activeAudio.pause();
        this._activeAudio.currentTime = 0;
      } catch {}
      this._activeAudio = null;
    }
  }

  async speak(text) {
    const clean = String(text || "").replace(/[*_`#~]/g, "").trim();
    if (!clean) return;

    const mode = this.storage.config.voiceMode || "browser";
    if (mode === "mute") return;

    this.stopSpeaking();

    if (mode === "proxy" && this.storage.config.ttsProxyUrl) {
      try {
        await this._speakViaProxy(clean);
        return;
      } catch (err) {
        console.warn("Custom TTS proxy failed, falling back to browser TTS:", err);
      }
    }

    if (!("speechSynthesis" in window)) return;
    const utter = new SpeechSynthesisUtterance(clean);
    utter.lang = this.storage.config.voiceLang || "zh-TW";
    utter.rate = Number(this.storage.config.voiceRate) || 1.05;
    utter.pitch = Number(this.storage.config.voicePitch) || 1.08;

    const voices = this.listBrowserVoices();
    const chosenName = this.storage.config.voiceName;
    const picked =
      voices.find((v) => chosenName && v.name === chosenName) ||
      voices.find((v) => (v.lang || "").toLowerCase().startsWith(utter.lang.toLowerCase())) ||
      voices.find((v) => (v.lang || "").toLowerCase().startsWith("zh"));
    if (picked) utter.voice = picked;

    utter.onstart = () => { this._speaking = true; };
    utter.onend = () => { this._speaking = false; };
    utter.onerror = () => { this._speaking = false; };

    this._speaking = true;
    window.speechSynthesis.speak(utter);
  }

  async _speakViaProxy(text) {
    const url = this.storage.config.ttsProxyUrl.trim();
    const proxyKey = this.storage.getApiKey("tts_proxy");
    const headers = { "Content-Type": "application/json" };
    if (proxyKey) headers.Authorization = `Bearer ${proxyKey}`;

    const resp = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({
        text,
        voice_id: this.storage.config.ttsProxyVoiceId || "",
      }),
    });
    if (!resp.ok) {
      throw new Error(`TTS 代理回應錯誤 (${resp.status})`);
    }
    const blob = await resp.blob();
    const blobUrl = URL.createObjectURL(blob);

    if (!this._audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      this._audioCtx = new AC();
      this._analyser = this._audioCtx.createAnalyser();
      this._analyser.fftSize = 256;
      this._freqData = new Uint8Array(this._analyser.frequencyBinCount);
    }
    if (this._audioCtx.state === "suspended") {
      await this._audioCtx.resume();
    }

    const audio = new Audio(blobUrl);
    audio.crossOrigin = "anonymous";
    const src = this._audioCtx.createMediaElementSource(audio);
    src.connect(this._analyser);
    this._analyser.connect(this._audioCtx.destination);

    this._activeAudio = audio;
    this._speaking = true;
    audio.onended = () => {
      this._speaking = false;
      URL.revokeObjectURL(blobUrl);
    };
    audio.onerror = () => {
      this._speaking = false;
      URL.revokeObjectURL(blobUrl);
    };
    await audio.play();
  }

  isSttSupported() {
    return Boolean(window.SpeechRecognition || window.webkitSpeechRecognition);
  }

  toggleListening({ onResult, onStatus, onError }) {
    if (this._listening && this._recognition) {
      this._recognition.stop();
      return false;
    }
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      onError?.("此瀏覽器不支援 Web Speech 語音輸入（建議使用 Chrome / Edge）");
      return false;
    }

    this.stopSpeaking();
    const rec = new SR();
    rec.lang = this.storage.config.sttLang || "zh-TW";
    rec.interimResults = true;
    rec.continuous = false;

    let finalText = "";
    rec.onstart = () => {
      this._listening = true;
      onStatus?.(true, "");
    };
    rec.onresult = (ev) => {
      let interim = "";
      for (let i = ev.resultIndex; i < ev.results.length; i++) {
        const t = ev.results[i][0].transcript;
        if (ev.results[i].isFinal) finalText += t;
        else interim += t;
      }
      onStatus?.(true, finalText + interim);
    };
    rec.onerror = (ev) => {
      this._listening = false;
      onStatus?.(false, "");
      if (ev.error !== "aborted" && ev.error !== "no-speech") {
        onError?.(`語音辨識錯誤：${ev.error}`);
      }
    };
    rec.onend = () => {
      this._listening = false;
      onStatus?.(false, "");
      if (finalText.trim()) {
        onResult?.(finalText.trim());
      }
    };

    this._recognition = rec;
    rec.start();
    return true;
  }
}
