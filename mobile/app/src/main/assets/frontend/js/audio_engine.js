/**
 * Single-channel sequential audio playback engine for Hanser TTS & Idle Voices.
 * Guarantees zero overlapping voices and exposes real-time RMS volume for 60fps lip-sync.
 */
export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.analyser = null;
    this.gainNode = null;
    this.timeData = null;

    this.currentSource = null;
    this.volume = 0.9;
    this.isPlaying = false;
    this.isSpeakingTTS = false;
    this._synthesizingTTS = false;
    this._synthAbortCtrl = null;
    this._liveWatchdog = null;
    this.playbackSessionId = 0;

    this.smoothedLevel = 0;
    this.onStateChange = null; // (state: { playing, speakingTTS, sourceLabel }) => void
    this.onError = null; // (msg: string) => void

    // Streaming TTS producer/consumer queue state (HTTP sentence fallback)
    this._streamQueue = [];
    this._streamFinished = true;
    this._streamWaiter = null;

    // Live WebSocket PCM streaming state (Fish Audio & MiniMax ultra-low-latency)
    this._liveWs = null;
    this._liveSessionId = 0;
    this._liveReady = false;
    this._liveEnded = true;
    this._liveReceivedAudio = false;
    this._livePendingTexts = [];
    this._liveFinishQueued = false;
    this._liveSampleRate = 24000;
    this._liveSourceLabel = "";
    this._pcmNextTime = 0;
    this._pcmActiveNodes = new Set();
    this._pcmCarryByte = null;
    this._liveFallbackCb = null;

    // Dedicated dance BGM audio element (independent of TTS stream, shares master volume)
    this._danceAudio = null;
  }

  _ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx();
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 512;
      this.analyser.smoothingTimeConstant = 0.55;
      this.timeData = new Uint8Array(this.analyser.fftSize);

      this.gainNode = this.ctx.createGain();
      this.gainNode.gain.value = this.volume;

      this.analyser.connect(this.gainNode);
      this.gainNode.connect(this.ctx.destination);
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume().catch(() => {});
    }
  }

  setVolume(vol) {
    this.volume = Math.max(0, Math.min(1, Number(vol) || 0));
    if (this.gainNode && this.ctx) {
      this.gainNode.gain.setTargetAtTime(this.volume, this.ctx.currentTime, 0.03);
    }
    if (this._danceAudio) {
      this._danceAudio.volume = this.volume;
    }
  }

  playDanceMusicUrl(url, onEnded = null) {
    this.stopDanceMusic();
    if (!url) return;
    const audio = new Audio(url);
    audio.volume = this.volume;
    audio.onended = () => {
      if (this._danceAudio === audio) this._danceAudio = null;
      if (typeof onEnded === "function") onEnded();
    };
    this._danceAudio = audio;
    audio.play().catch((err) => {
      console.warn("Dance music playback failed:", err);
    });
  }

  stopDanceMusic() {
    if (!this._danceAudio) return;
    try {
      this._danceAudio.onended = null;
      this._danceAudio.pause();
      this._danceAudio.currentTime = 0;
    } catch (_) {}
    this._danceAudio = null;
  }

  /**
   * Stops any currently playing voice (TTS or idle voice) immediately and invalidates queued segments.
   */
  stopAll() {
    const wasActive = this.isPlaying || this.isSpeakingTTS || this._synthesizingTTS || Boolean(this.currentSource);
    this.playbackSessionId += 1;
    if (this._synthAbortCtrl) {
      try {
        this._synthAbortCtrl.abort();
      } catch (_) {}
      this._synthAbortCtrl = null;
    }
    this._synthesizingTTS = false;
    if (this._liveWatchdog) {
      clearTimeout(this._liveWatchdog);
      this._liveWatchdog = null;
    }
    this._streamQueue = [];
    this._streamFinished = true;
    if (this._streamWaiter) {
      const resolve = this._streamWaiter;
      this._streamWaiter = null;
      resolve();
    }
    this._closeLiveStream();
    if (this.currentSource) {
      try {
        this.currentSource.onended = null;
        this.currentSource.stop();
        this.currentSource.disconnect();
      } catch (_) {}
      this.currentSource = null;
    }
    this.isPlaying = false;
    this.isSpeakingTTS = false;
    this.smoothedLevel = 0;
    if (wasActive) {
      this._emitState(null);
    }
  }

  _sourceLabel(source) {
    const map = {
      fish_audio: "Fish Audio 語音",
      siliconflow: "矽基流動 CosyVoice",
      minimax: "MiniMax 海螺語音",
      remote: "遠端 GPT-SoVITS",
      local: "本機 GPT-SoVITS",
    };
    return map[source] || "語音合成";
  }

  _emitState(sourceLabel) {
    if (typeof this.onStateChange === "function") {
      this.onStateChange({
        playing: this.isPlaying,
        speakingTTS: this.isSpeakingTTS,
        sourceLabel: sourceLabel || "",
      });
    }
  }

  async _playDecodedBuffer(audioBuffer, sessionId, sourceLabel = "") {
    if (sessionId !== this.playbackSessionId) return false;
    this._ensureContext();
    if (this.ctx && this.ctx.state === "suspended") {
      try {
        await this.ctx.resume();
      } catch (_) {}
    }
    if (sessionId !== this.playbackSessionId) return false;

    return new Promise((resolve) => {
      const src = this.ctx.createBufferSource();
      src.buffer = audioBuffer;
      src.connect(this.analyser);
      this.currentSource = src;
      this.isPlaying = true;
      this._emitState(sourceLabel);

      src.onended = () => {
        if (this.currentSource === src) {
          this.currentSource = null;
        }
        try {
          src.disconnect();
        } catch (_) {}
        resolve(sessionId === this.playbackSessionId);
      };
      try {
        src.start(0);
      } catch (_) {
        resolve(false);
      }
    });
  }

  /**
   * Plays an ArrayBuffer of audio (WAV/MP3/etc.) strictly on the single voice channel.
   */
  async _playBuffer(arrayBuffer, sessionId, sourceLabel = "") {
    if (sessionId !== this.playbackSessionId) return false;
    this._ensureContext();

    let audioBuffer;
    try {
      audioBuffer = await this.ctx.decodeAudioData(arrayBuffer.slice(0));
    } catch (err) {
      throw new Error(`音訊解碼失敗：${err.message || err}`);
    }
    return this._playDecodedBuffer(audioBuffer, sessionId, sourceLabel);
  }

  /**
   * Synthesizes & pre-decodes ALL TTS segments BEFORE displaying text so reply bubble + voice
   * play together with zero desync. Strictly enforces a hard timeoutMs deadline and ALWAYS
   * releases isSpeakingTTS/isPlaying on timeout or error so touch/idle audio is never blocked.
   */
  async synthesizeAllBuffered(segments, timeoutMs = 35000) {
    const cleanSegs = (Array.isArray(segments) ? segments : [segments])
      .map((s) => String(s || "").trim())
      .filter(Boolean);
    if (cleanSegs.length === 0) {
      return { ok: false, timedOut: false, items: [], sessionId: this.playbackSessionId, reason: "" };
    }

    this.stopAll();
    const sessionId = this.playbackSessionId;
    const ctrl = new AbortController();
    this._synthAbortCtrl = ctrl;
    this._synthesizingTTS = true;
    this.isSpeakingTTS = true;
    this._emitState("合成語音中...");

    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        ctrl.abort();
      } catch (_) {}
    }, Math.max(8000, Number(timeoutMs) || 35000));

    try {
      this._ensureContext();
      // Fetch segments with bounded concurrency (2 at a time) to stay fast yet polite to cloud APIs
      const rawResults = new Array(cleanSegs.length);
      let cursor = 0;
      const worker = async () => {
        while (cursor < cleanSegs.length) {
          const idx = cursor++;
          if (sessionId !== this.playbackSessionId || ctrl.signal.aborted) return;
          const resp = await fetch("/api/tts/synthesize", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text: cleanSegs[idx] }),
            signal: ctrl.signal,
          });
          if (!resp.ok) {
            let detail = `HTTP ${resp.status}`;
            try {
              const j = await resp.json();
              if (j.detail) detail = j.detail;
            } catch (_) {}
            const isTo = resp.status === 408 || resp.status === 504 || /timeout|超時|逾時/i.test(detail);
            const err = new Error(detail);
            err.isTimeout = isTo;
            throw err;
          }
          const source = resp.headers.get("X-TTS-Source") || "tts";
          const buf = await resp.arrayBuffer();
          if (sessionId !== this.playbackSessionId || ctrl.signal.aborted) return;
          const audioBuffer = await this.ctx.decodeAudioData(buf.slice(0));
          rawResults[idx] = { audioBuffer, sourceLabel: this._sourceLabel(source) };
        }
      };
      const workers = Array.from({ length: Math.min(2, cleanSegs.length) }, () => worker());
      await Promise.all(workers);

      if (sessionId !== this.playbackSessionId) {
        return { ok: false, timedOut: false, items: [], sessionId, reason: "cancelled" };
      }
      const items = rawResults.filter(Boolean);
      if (items.length === 0) {
        throw new Error("未取得有效語音音檔");
      }
      this._synthesizingTTS = false;
      this._synthAbortCtrl = null;
      return { ok: true, timedOut: false, items, sessionId, reason: "" };
    } catch (err) {
      const isTimeoutErr =
        timedOut ||
        Boolean(err && err.isTimeout) ||
        err?.name === "AbortError" ||
        /timeout|timed out|超時|逾時/i.test(String(err?.message || ""));
      if (sessionId === this.playbackSessionId) {
        this._synthesizingTTS = false;
        this._synthAbortCtrl = null;
        this.isPlaying = false;
        this.isSpeakingTTS = false;
        this.smoothedLevel = 0;
        this._emitState("");
      }
      return {
        ok: false,
        timedOut: isTimeoutErr,
        items: [],
        sessionId,
        reason: isTimeoutErr ? "音檔超時" : (err?.message || "語音合成失敗"),
      };
    } finally {
      clearTimeout(timer);
      if (this._synthAbortCtrl === ctrl) {
        this._synthAbortCtrl = null;
      }
      this._synthesizingTTS = false;
    }
  }

  /**
   * Plays pre-decoded audio items produced by synthesizeAllBuffered() synchronously from 0ms.
   */
  async playPreparedItems(items, sessionId) {
    if (!Array.isArray(items) || items.length === 0 || sessionId !== this.playbackSessionId) {
      if (sessionId === this.playbackSessionId) {
        this.isPlaying = false;
        this.isSpeakingTTS = false;
        this.smoothedLevel = 0;
        this._emitState("");
      }
      return;
    }
    this.isSpeakingTTS = true;
    try {
      for (const item of items) {
        if (sessionId !== this.playbackSessionId) break;
        await this._playDecodedBuffer(item.audioBuffer, sessionId, item.sourceLabel || "語音合成");
      }
    } catch (err) {
      if (sessionId === this.playbackSessionId && typeof this.onError === "function") {
        this.onError(err.message || "語音播放失敗");
      }
    } finally {
      if (sessionId === this.playbackSessionId) {
        this.isPlaying = false;
        this.isSpeakingTTS = false;
        this.smoothedLevel = 0;
        this._emitState("");
      }
    }
  }

  /**
   * Synthesizes & plays a list of TTS text segments sequentially with 1-ahead prefetching.
   * Never overlaps audio; automatically cleans up and notifies when finished.
   */
  async speakSegments(segments) {
    if (!Array.isArray(segments) || segments.length === 0) return;
    this.stopAll();
    const sessionId = this.playbackSessionId;
    this.isSpeakingTTS = true;
    this._emitState("合成語音中...");

    const fetchSegment = async (text) => {
      const resp = await fetch("/api/tts/synthesize", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!resp.ok) {
        let detail = `HTTP ${resp.status}`;
        try {
          const j = await resp.json();
          if (j.detail) detail = j.detail;
        } catch (_) {}
        throw new Error(detail);
      }
      const source = resp.headers.get("X-TTS-Source") || "tts";
      const buf = await resp.arrayBuffer();
      return { buf, source };
    };

    try {
      let nextPromise = fetchSegment(segments[0]);
      for (let i = 0; i < segments.length; i++) {
        if (sessionId !== this.playbackSessionId) break;
        const { buf, source } = await nextPromise;
        if (sessionId !== this.playbackSessionId) break;

        if (i + 1 < segments.length) {
          // Prefetch next sentence while current plays for seamless transitions
          nextPromise = fetchSegment(segments[i + 1]).catch((err) => ({ error: err }));
        }

        const label = this._sourceLabel(source);
        await this._playBuffer(buf, sessionId, label);

        if (i + 1 < segments.length) {
          const peek = await nextPromise;
          if (peek && peek.error) {
            throw peek.error;
          }
          nextPromise = Promise.resolve(peek);
        }
      }
    } catch (err) {
      if (sessionId === this.playbackSessionId && typeof this.onError === "function") {
        this.onError(err.message || "語音合成或播放失敗");
      }
    } finally {
      if (sessionId === this.playbackSessionId) {
        this.isPlaying = false;
        this.isSpeakingTTS = false;
        this.smoothedLevel = 0;
        this._emitState("");
      }
    }
  }

  /**
   * Starts a live streaming TTS session: sentences are pushed as soon as the LLM finishes
   * each clause, prefetched in parallel, and played strictly sequentially.
   * If Sentence 1 finishes before Sentence 2 is ready, mouth closes cleanly (level 0)
   * and the player waits attentively without resetting to idle or dropping Sentence 2.
   */
  beginStream() {
    this.stopAll();
    const sessionId = this.playbackSessionId;
    this._streamQueue = [];
    this._streamFinished = false;
    this.isSpeakingTTS = true;
    this._emitState("準備語音串流...");
    this._runStreamConsumer(sessionId);
    return sessionId;
  }

  enqueueStreamSentence(text, sessionId) {
    if (sessionId !== this.playbackSessionId) return;
    const cleaned = (text || "").trim();
    if (!cleaned) return;

    // Immediately kick off TTS synthesis in parallel so next sentence prefetches while current plays
    const fetchPromise = fetch("/api/tts/synthesize", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: cleaned }),
    })
      .then(async (resp) => {
        if (!resp.ok) {
          let detail = `HTTP ${resp.status}`;
          try {
            const j = await resp.json();
            if (j.detail) detail = j.detail;
          } catch (_) {}
          throw new Error(detail);
        }
        const source = resp.headers.get("X-TTS-Source") || "tts";
        const buf = await resp.arrayBuffer();
        return { buf, source };
      })
      .catch((err) => ({ error: err }));

    this._streamQueue.push(fetchPromise);
    if (this._streamWaiter) {
      const resolve = this._streamWaiter;
      this._streamWaiter = null;
      resolve();
    }
  }

  finishStream(sessionId) {
    if (sessionId !== this.playbackSessionId) return;
    this._streamFinished = true;
    if (this._streamWaiter) {
      const resolve = this._streamWaiter;
      this._streamWaiter = null;
      resolve();
    }
  }

  async _runStreamConsumer(sessionId) {
    try {
      while (sessionId === this.playbackSessionId) {
        if (this._streamQueue.length === 0) {
          if (this._streamFinished) break;
          // Sentence N finished before Sentence N+1 arrived: close mouth gently and wait
          this.isPlaying = false;
          this.smoothedLevel = 0;
          this._emitState("等待下一句語音...");
          await new Promise((resolve) => {
            this._streamWaiter = resolve;
          });
          continue;
        }

        const itemPromise = this._streamQueue.shift();
        const result = await itemPromise;
        if (sessionId !== this.playbackSessionId) break;

        if (result && result.error) {
          if (typeof this.onError === "function") {
            this.onError(result.error.message || "語音片段合成失敗，已略過");
          }
          continue;
        }

        const label = this._sourceLabel(result.source);
        await this._playBuffer(result.buf, sessionId, label);
      }
    } finally {
      if (sessionId === this.playbackSessionId) {
        this.isPlaying = false;
        this.isSpeakingTTS = false;
        this.smoothedLevel = 0;
        this._emitState("");
      }
    }
  }

  // -------------------------------------------------------------------------
  // Real-Time Bidirectional WebSocket PCM Streaming (Fish Audio / MiniMax)
  // -------------------------------------------------------------------------
  _closeLiveStream() {
    if (this._liveWs) {
      try {
        this._liveWs.onopen = null;
        this._liveWs.onmessage = null;
        this._liveWs.onerror = null;
        this._liveWs.onclose = null;
        this._liveWs.close();
      } catch (_) {}
      this._liveWs = null;
    }
    for (const node of this._pcmActiveNodes) {
      try {
        node.onended = null;
        node.stop();
        node.disconnect();
      } catch (_) {}
    }
    this._pcmActiveNodes.clear();
    this._liveReady = false;
    this._liveEnded = true;
    this._livePendingTexts = [];
    this._liveFinishQueued = false;
    this._pcmCarryByte = null;
    this._liveFallbackCb = null;

    // Dedicated dance BGM audio element (independent of TTS stream, shares master volume)
    this._danceAudio = null;
  }

  /**
   * Opens a real-time /ws/tts-stream bridge so LLM text chunks turn into gapless PCM audio
   * within ~0.3-0.5s. If the WS fails before producing audio, onFallback() is invoked seamlessly.
   */
  beginLiveStream(mode, onFallback = null) {
    this.stopAll();
    const sessionId = this.playbackSessionId;
    this._ensureContext();

    this._liveSessionId = sessionId;
    this._liveReady = false;
    this._liveEnded = false;
    this._liveReceivedAudio = false;
    this._livePendingTexts = [];
    this._liveFinishQueued = false;
    this._pcmCarryByte = null;
    this._pcmNextTime = this.ctx.currentTime + 0.02;
    this._liveSourceLabel = `${this._sourceLabel(mode)} (WS 極速)`;
    this._liveFallbackCb = onFallback;
    this.isSpeakingTTS = true;
    this._emitState("連接極速語音串流...");

    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/tts-stream`);
    ws.binaryType = "arraybuffer";
    this._liveWs = ws;

    const triggerFallbackOrError = (reason) => {
      if (sessionId !== this.playbackSessionId) return;
      const hadAudio = this._liveReceivedAudio;
      const cb = this._liveFallbackCb;
      this._closeLiveStream();
      this.isPlaying = false;
      this.isSpeakingTTS = false;
      this.smoothedLevel = 0;
      if (!hadAudio && typeof cb === "function") {
        // Silently degrade to HTTP sentence queue so user never loses audio
        // (beginStream will re-set isSpeakingTTS = true only if sentences actually start!)
        cb(reason);
        return;
      }
      this._emitState("");
      if (reason && typeof this.onError === "function") {
        this.onError(reason);
      }
    };

    ws.onmessage = (ev) => {
      if (sessionId !== this.playbackSessionId) return;
      if (typeof ev.data === "string") {
        let msg = {};
        try {
          msg = JSON.parse(ev.data);
        } catch (_) {
          return;
        }
        if (msg.type === "ready") {
          this._liveReady = true;
          this._liveSampleRate = Number(msg.sample_rate) || 24000;
          if (msg.source) this._liveSourceLabel = `${this._sourceLabel(msg.source)} (WS 極速)`;
          for (const txt of this._livePendingTexts) {
            ws.send(JSON.stringify({ type: "text", text: txt }));
          }
          this._livePendingTexts = [];
          if (this._liveFinishQueued) {
            ws.send(JSON.stringify({ type: "finish" }));
          }
        } else if (msg.type === "done") {
          this._liveEnded = true;
          this._maybeCompleteLiveStream(sessionId);
        } else if (msg.type === "error") {
          triggerFallbackOrError(msg.detail || "WebSocket 語音串流失敗");
        }
        return;
      }

      if (ev.data instanceof ArrayBuffer && ev.data.byteLength > 0) {
        this._liveReceivedAudio = true;
        this._schedulePcmChunk(ev.data, sessionId);
      }
    };

    ws.onerror = () => {
      triggerFallbackOrError("WebSocket 語音串流連線錯誤");
    };

    ws.onclose = () => {
      if (sessionId !== this.playbackSessionId) return;
      if (!this._liveEnded) {
        if (!this._liveReceivedAudio) {
          triggerFallbackOrError("WebSocket 語音串流提前關閉");
        } else {
          this._liveEnded = true;
          this._maybeCompleteLiveStream(sessionId);
        }
      }
    };

    return sessionId;
  }

  pushLiveText(text, sessionId) {
    if (sessionId !== this.playbackSessionId || !this._liveWs) return;
    const cleaned = String(text || "")
      .replace(/[*`#_~>]+/g, "")
      .replace(/\[[^\]]*\]/g, "")
      .trim();
    if (!cleaned) return;
    if (this._liveReady && this._liveWs.readyState === WebSocket.OPEN) {
      this._liveWs.send(JSON.stringify({ type: "text", text: cleaned }));
    } else {
      this._livePendingTexts.push(cleaned);
    }
  }

  finishLiveStream(sessionId) {
    if (sessionId !== this.playbackSessionId || !this._liveWs) return;
    this._liveFinishQueued = true;
    if (this._liveReady && this._liveWs.readyState === WebSocket.OPEN) {
      this._liveWs.send(JSON.stringify({ type: "finish" }));
    }
  }

  _schedulePcmChunk(arrayBuffer, sessionId) {
    if (sessionId !== this.playbackSessionId) return;
    this._ensureContext();

    let raw = new Uint8Array(arrayBuffer);
    if (this._pcmCarryByte !== null) {
      const merged = new Uint8Array(raw.length + 1);
      merged[0] = this._pcmCarryByte;
      merged.set(raw, 1);
      raw = merged;
      this._pcmCarryByte = null;
    }
    if (raw.length % 2 === 1) {
      this._pcmCarryByte = raw[raw.length - 1];
      raw = raw.subarray(0, raw.length - 1);
    }
    const sampleCount = raw.length / 2;
    if (sampleCount <= 0) return;

    const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const audioBuf = this.ctx.createBuffer(1, sampleCount, this._liveSampleRate);
    const ch = audioBuf.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      ch[i] = view.getInt16(i * 2, true) / 32768.0;
    }

    const src = this.ctx.createBufferSource();
    src.buffer = audioBuf;
    src.connect(this.analyser);

    const now = this.ctx.currentTime;
    const startAt = Math.max(now + 0.015, this._pcmNextTime);
    this._pcmNextTime = startAt + audioBuf.duration;

    this._pcmActiveNodes.add(src);
    if (!this.isPlaying) {
      this.isPlaying = true;
      this._emitState(this._liveSourceLabel);
    }

    src.onended = () => {
      this._pcmActiveNodes.delete(src);
      try {
        src.disconnect();
      } catch (_) {}
      if (sessionId !== this.playbackSessionId) return;
      if (this._pcmActiveNodes.size === 0) {
        this.isPlaying = false;
        this.smoothedLevel = 0;
        if (this._liveEnded) {
          this._maybeCompleteLiveStream(sessionId);
        } else {
          this._emitState("等待下一段語音...");
        }
      }
    };
    src.start(startAt);
  }

  _maybeCompleteLiveStream(sessionId) {
    if (sessionId !== this.playbackSessionId) return;
    if (this._liveEnded && this._pcmActiveNodes.size === 0) {
      this._closeLiveStream();
      this.isPlaying = false;
      this.isSpeakingTTS = false;
      this.smoothedLevel = 0;
      this._emitState("");
    }
  }

  /**
   * Plays a pre-recorded idle/touch voice WAV from URL (strictly suppressed if AI TTS is active).
   */
  async playIdleVoiceUrl(url, sourceLabel = "待機語音", allowInterrupt = false) {
    // Only suppress idle/touch voice if AI TTS is genuinely playing or actively synthesizing right now
    const ttsBusy = this.isSpeakingTTS && (this.isPlaying || this._synthesizingTTS);
    if (ttsBusy) return false;
    if (this.isSpeakingTTS && !ttsBusy) {
      // Self-heal any stale isSpeakingTTS lock so built-in interaction audio never dies
      this.isSpeakingTTS = false;
    }
    if (this.isPlaying && !allowInterrupt) return false;
    this.stopAll();
    const sessionId = this.playbackSessionId;
    try {
      const resp = await fetch(url);
      if (!resp.ok) throw new Error(`無法載入語音檔 (${resp.status})`);
      const buf = await resp.arrayBuffer();
      await this._playBuffer(buf, sessionId, sourceLabel);
      return true;
    } catch (err) {
      if (sessionId === this.playbackSessionId && typeof this.onError === "function") {
        this.onError(err.message || "待機語音播放失敗");
      }
      return false;
    } finally {
      if (sessionId === this.playbackSessionId) {
        this.isPlaying = false;
        this.isSpeakingTTS = false;
        this.smoothedLevel = 0;
        this._emitState("");
      }
    }
  }

  /**
   * Returns smoothed mouth-open level in [0..1] for 60fps lip-sync.
   */
  getMouthOpenLevel(gainMultiplier = 2.6) {
    if (!this.isPlaying || !this.analyser || !this.timeData) {
      this.smoothedLevel *= 0.72;
      if (this.smoothedLevel < 0.008) this.smoothedLevel = 0;
      return this.smoothedLevel;
    }
    this.analyser.getByteTimeDomainData(this.timeData);
    let sumSq = 0;
    for (let i = 0; i < this.timeData.length; i++) {
      const centered = (this.timeData[i] - 128) / 128;
      sumSq += centered * centered;
    }
    const rms = Math.sqrt(sumSq / this.timeData.length);
    const target = Math.min(1.0, Math.max(0.0, (rms - 0.005) * gainMultiplier * 3.6));
    // Fast attack, smooth release for natural anime lip movement
    const alpha = target > this.smoothedLevel ? 0.62 : 0.28;
    this.smoothedLevel += (target - this.smoothedLevel) * alpha;
    return this.smoothedLevel;
  }
}
