import { CAMERA_PRESETS, MMDStage } from "/js/mmd_stage.js";
import { AudioEngine } from "/js/audio_engine.js";
import { VoiceInputController } from "/js/voice_input.js";
import { DesktopBridge } from "/js/desktop_bridge.js";
import { SettingsUI } from "/js/settings_ui.js";
import { OnboardingWizard } from "/js/onboarding.js";
import { icon, hydrateIcons } from "/js/icons.js";
import { applyI18n, initLanguage, setLanguage, setTranslatedPlaceholder, setTranslatedText, translateText } from "/js/i18n.js";

const EMOTION_LABELS = {
  neutral: "一般",
  happy: "開心",
  excited: "元氣加油",
  shy: "害羞",
  confident: "自信",
  impatient: "不耐煩",
  thinking: "思考中",
  stretching: "伸展",
  surprised: "驚訝",
  wave: "揮手",
  cheer: "歡呼",
  bow: "鞠躬",
  sad: "難過安慰",
  eureka: "靈光一閃",
  proud: "自豪",
  curious: "好奇",
  sleepy: "犯睏",
  hand_raise: "舉手",
  present: "展示說明",
  guard: "害羞交手",
  hair_flip: "撩頭髮",
};

/**
 * Semantic pairing pool between pre-recorded voice lines (idle_voices/*.wav),
 * reasonable 3D motions/emotions, and applicable touch zones.
 * Guarantees spoken voice, displayed speech bubble text, and 3D action ALWAYS match!
 */
const VOICE_MOTION_PROFILES = [
  { keywords: ["可愛", "嘿嘿"], motions: ["shy", "hair_flip", "confident"], zones: ["head", "body", "idle"] },
  { keywords: ["加油", "好吃的"], motions: ["confident", "present"], zones: ["head", "idle"] },
  { keywords: ["喝點水", "酸酸"], motions: ["present", "shy"], zones: ["head", "idle"] },
  { keywords: ["螢幕", "好看"], motions: ["hair_flip", "confident", "present"], zones: ["head", "body", "idle"] },
  { keywords: ["笨蛋", "忘啦"], motions: ["impatient", "guard"], zones: ["body", "idle"] },
  { keywords: ["無聊", "陪我聊天"], motions: ["impatient", "stretching"], zones: ["body", "idle"] },
  { keywords: ["理我", "還在忙"], motions: ["impatient", "shy"], zones: ["body", "idle"] },
  { keywords: ["蚊子", "看到嗎"], motions: ["surprised", "thinking"], zones: ["body", "idle"] },
  { keywords: ["好睏", "熬夜"], motions: ["stretching"], zones: ["idle"] },
  { keywords: ["好餓", "小蛋糕"], motions: ["thinking", "stretching"], zones: ["idle"] },
];

/** Motion-only touch reactions (used on the 50% silent branch or when muted). */
const TOUCH_SILENT_REACTIONS = {
  head: [
    { emotion: "shy", text: "嘿嘿～摸頭什麼的，我才沒有很開心呢…好啦再摸一下也可以！" },
    { emotion: "confident", text: "嗯哼～毛怪的手暖暖的！今天也辛苦啦～" },
    { emotion: "hair_flip", text: "喂喂～小心把我的呆毛弄亂啦！看在是你的份上就原諒你吧～" },
    { emotion: "present", text: "嘻嘻，被毛怪摸頭的感覺真不錯呢～" },
  ],
  body: [
    { emotion: "surprised", text: "唔哇！突然戳我幹嘛啦毛怪，嚇我一跳！" },
    { emotion: "guard", text: "呀～別亂戳啦！有話可以直接打字或用語音跟我講喔～" },
    { emotion: "impatient", text: "哼！一直戳來戳去的，你是不是太無聊了呀？" },
    { emotion: "shy", text: "喂、喂！別鬧啦，很癢耶！" },
  ],
};

function _getVoiceProfile(text) {
  const s = String(text || "");
  for (const rule of VOICE_MOTION_PROFILES) {
    if (rule.keywords.some((k) => s.includes(k))) {
      return rule;
    }
  }
  return { motions: ["confident", "shy"], zones: ["head", "body", "idle"] };
}

class HanserApp {
  constructor() {
    this.config = null;
    this.providerSummary = null;
    this.secrets = {};
    this.pmxModels = [];
    this.vmdMotions = [];
    this.idleVoices = [];
    this.characterCards = [];
    this.activeCharacterId = "hanser";
    this.persona = { name: "Hanser", user_nickname: "毛怪" };
    this.dances = [];
    this.journals = [];
    this.watchStatus = null;
    this.recentMessages = [];
    this.isDesktopApp = false;
    this._loadedModelId = null;
    this.inGameMode = false;
    this._lastTouchAt = 0;

    this.isThinking = false;
    this.attachScreenshotNext = false;
    this.stagedScreenshot = null; // { id, width, height, kb, thumbnail_data_url }
    this.stagedAttachments = []; // [{ id, name, kind, summary, thumbnail_data_url, kb }]
    this.voiceCycleMode = "off"; // "off" | "mic" | "handsfree"
    this.pendingVisionConfirm = null;
    this._lastIdleVoiceIdx = -1;
    this._lastIdleMotionId = null;
    this._lastTouchVoiceUrl = "";
    this._lastTouchSilentKey = "";
    this._idleVoiceTimer = null;
    this._idleMotionTimer = null;
    this._bubbleHideTimer = null;
    this._cameraSaveDebounce = null;
    this._ws = null;

    this.audio = new AudioEngine();
    this.stage = new MMDStage(document.getElementById("mmd-canvas"), this.audio);
    this.voiceInput = new VoiceInputController();
    this.bridge = new DesktopBridge();
    this.settingsUI = new SettingsUI(this);
    this.onboarding = new OnboardingWizard(this);

    this._bindDOM();
    this._bindEngines();
    this._exposeDesktopHooks();
    this.applyUiTheme(localStorage.getItem("hanser_ui_theme") || "apple_auto", false);
    initLanguage();
    hydrateIcons(document);
    applyI18n(document.body);
  }

  async init() {
    this._setLoading(true, "正在載入設定與角色資產...");
    try {
      const data = await fetch("/api/bootstrap").then((r) => r.json());
      this.pmxModels = data.pmx_models || [];
      this.vmdMotions = data.vmd_motions || [];
      this.idleVoices = data.idle_voices || [];
      this.characterCards = data.character_cards || [];
      this.activeCharacterId = data.active_character_id || "hanser";
      this.persona = data.persona || this.persona;
      this.dances = data.dances || [];
      this.journals = data.journals || [];
      this.watchStatus = data.watch_status || null;
      this.recentMessages = data.recent_messages || [];
      this.secrets = data.secrets || {};
      this.isDesktopApp = Boolean(data.desktop_app);
      this.appVersion = data.app_version || "2.5.0";
      this._pendingUpdateInfo = null;

      this._syncPersonaLabels();
      this.applyConfig(data.config, data.provider_summary);
      this.renderHistory();
      this.bridge.init(this.isDesktopApp);

      if (this.isDesktopApp) {
        document.getElementById("btn-open-browser").classList.remove("hidden");
        document.getElementById("drag-grip").classList.remove("hidden");
        document.getElementById("btn-win-move").classList.remove("hidden");
        document.getElementById("btn-win-min").classList.remove("hidden");
        document.getElementById("btn-win-close").classList.remove("hidden");
        document.getElementById("resize-grip").classList.remove("hidden");
      }

      await this.loadSelectedModel();
      this._connectWebSocket();
      this._scheduleIdleVoice();
      this._scheduleIdleMotion();
      this._setLoading(false);
      if (this.onboarding.shouldAutoShow()) {
        this.onboarding.open();
      } else {
        const hk = this.config?.hotkeys || { toggle_mode: "F1", vision_capture: "F2", toggle_ghost: "F3", toggle_minimal: "F4" };
        this.showToast(
          this.isDesktopApp
            ? `Hanser 已上線！${hk.toggle_mode}穿透、${hk.vision_capture}截圖、${hk.toggle_ghost}虛化、${hk.toggle_minimal}極簡，一般模式輕點角色即可互動`
            : "Hanser 已在瀏覽器模式啟動！按 G 切換虛化、輕點角色即可摸頭互動",
          "success"
        );
        if (this.config?.system?.auto_check_updates !== false) {
          setTimeout(() => this.checkForUpdates(false), 2600);
        }
      }
    } catch (err) {
      this._setLoading(true, `初始化失敗：${err.message}`);
      console.error(err);
    }
  }

  async loadSelectedModel() {
    if (!this.pmxModels.length) {
      // Fallback-only built-in 3D Starter Avatar when zero custom PMX skins exist (e.g. clean public zip)
      this._loadedModelId = "starter_lumi";
      this._loadedRenderStyle = this.config?.character?.render_style || "cinema_softwrap";
      this.stage.setCharacterSettings({ renderStyle: this._loadedRenderStyle });
      this._setLoading(true, "正在載入內建 3D 預設角色...");
      try {
        await this.stage.loadModel("builtin://starter_lumi", this.vmdMotions, null, "starter_lumi");
        this.stage.applyCameraState(this.config.camera);
        this.showToast("未偵測到自訂 PMX 皮膚，已自動啟用內建 3D 預設角色（拖入 .zip 模型包即可自動替換）", "info", 5000);
      } catch (err) {
        this.showToast(`內建預設角色載入失敗：${err.message || err}`, "error");
        console.error(err);
      } finally {
        this._setLoading(false);
      }
      return;
    }
    const targetId = this.config?.character?.model_id;
    const entry = this.pmxModels.find((m) => m.id === targetId) || this.pmxModels[0];
    this._loadedModelId = entry.id;
    this._loadedRenderStyle = this.config?.character?.render_style || "cinema_softwrap";
    this.stage.setCharacterSettings({ renderStyle: this._loadedRenderStyle });
    this._setLoading(true, `正在載入 3D 角色：${entry.name}...`);
    try {
      await this.stage.loadModel(
        entry.url,
        this.vmdMotions,
        (pct) => {
          this._setLoading(true, `載入 ${entry.name} (${pct}%)...`);
        },
        entry.id
      );
      this.stage.applyCameraState(this.config.camera);
    } catch (err) {
      this.showToast(`3D 模型載入失敗：${err.message || err}`, "error");
      console.error(err);
    } finally {
      this._setLoading(false);
    }
  }

  applyConfig(cfg, providerSummary = null) {
    this.config = cfg;
    if (providerSummary) this.providerSummary = providerSummary;

    const ctrlEnabled = Boolean(cfg.device_control?.enabled && cfg.device_control?.disclaimer_accepted);
    const ctrlBtn = document.getElementById("btn-control-mode");
    if (ctrlBtn) {
      ctrlBtn.classList.toggle("hidden", !ctrlEnabled);
      if (!ctrlEnabled) {
        this.controlModeActive = false;
        ctrlBtn.classList.remove("control-on");
      }
    }

    this.audio.setVolume(cfg.tts.muted ? 0 : cfg.tts.volume);
    if (this.stage?.live2d) this.stage.live2d.setSoundMuted(Boolean(cfg.tts.muted));
    if (cfg.tts.muted && this.audio.isPlaying) {
      this.audio.stopAll();
    }
    this.stage.setGhostConfig(cfg.ghost);
    const targetRenderStyle = cfg.character.render_style || "cinema_softwrap";
    this.stage.setCharacterSettings({
      enableOutline: cfg.character.enable_outline,
      lipSyncGain: cfg.character.lip_sync_gain,
      autoBlink: cfg.character.auto_blink,
      lookAtCursor: cfg.character.look_at_cursor !== false,
      microMotionEnabled: cfg.character.micro_motion_enabled !== false,
      renderStyle: targetRenderStyle,
    });

    this._applyDesktopModeVisuals(cfg.window.desktop_mode);
    this._applyMinimalModeVisuals(Boolean(cfg.window.minimal_mode));
    this._applyGhostVisuals(cfg.ghost.enabled);
    this._applyMuteVisuals(Boolean(cfg.tts.muted));
    this._applyWatchVisuals(Boolean(cfg.vision?.watch_mode_enabled && cfg.vision?.enabled));
    this.applyUiTheme(cfg.system?.ui_theme || "apple_auto", true);
    this.applyUiLanguage(cfg.system?.ui_language || "zh-TW", true);
    this._syncHandsFreeFromConfig(cfg);
    this._syncHotkeyTooltips(cfg.hotkeys);
    this._updateVisionDisclosure();

    // Instant live reload when model_id or render_style changes
    const modelChanged = this._loadedModelId && cfg.character.model_id && cfg.character.model_id !== this._loadedModelId;
    const styleChanged = this._loadedModelId && this._loadedRenderStyle && targetRenderStyle !== this._loadedRenderStyle;
    if (modelChanged || styleChanged) {
      this.loadSelectedModel();
    }

    // Reschedule idle timers with updated intervals
    this._scheduleIdleVoice();
    this._scheduleIdleMotion();
  }

  applyUiTheme(themeId = "apple_auto", persistCache = false) {
    const valid = ["apple_auto", "apple_light", "apple_dark", "classic_purple_pink"];
    const next = valid.includes(themeId) ? themeId : "apple_auto";
    if (next === "apple_auto") {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", next);
    }
    if (persistCache) {
      try { localStorage.setItem("hanser_ui_theme", next); } catch (_) {}
    }
  }

  applyUiLanguage(langId = "zh-TW", persistCache = false) {
    setLanguage(langId, persistCache);
    this._syncPersonaLabels();
    this.renderHistory();
  }

  _applyMinimalModeVisuals(minimal) {
    document.body.classList.toggle("minimal-mode", Boolean(minimal));
    document.getElementById("btn-minimal-mode")?.classList.toggle("active", Boolean(minimal));
    this.bridge.syncNow();
  }

  _applyMuteVisuals(muted) {
    const btn = document.getElementById("btn-mute-toggle");
    if (!btn) return;
    btn.innerHTML = icon(muted ? "volume-x" : "volume-2", 14);
    btn.classList.toggle("muted", Boolean(muted));
    btn.title = muted
      ? "目前為靜音模式（已停用 AI 語音生成與待機語音，點擊恢復聲音）"
      : "點擊切換為靜音模式（停用 AI 語音生成與待機語音）";
  }

  _applyDesktopModeVisuals(isDesktopMode) {
    document.documentElement.classList.toggle("desktop-mode", Boolean(isDesktopMode));
    document.body.classList.toggle("desktop-mode", Boolean(isDesktopMode));
    document.getElementById("lock-badge").classList.toggle("hidden", !isDesktopMode);
    document.getElementById("btn-desktop-mode").classList.toggle("active", Boolean(isDesktopMode));
    this.stage.setControlsEnabled(!isDesktopMode);
    this.stage.bgManager?.setTransparentDesktopMode(Boolean(isDesktopMode));
    this.bridge.syncNow();
  }

  _applyGhostVisuals(enabled) {
    document.getElementById("ghost-badge").classList.toggle("hidden", !enabled);
    document.getElementById("btn-ghost").classList.toggle("active", Boolean(enabled));
  }

  _applyWatchVisuals(enabled) {
    const btn = document.getElementById("btn-watch-toggle");
    if (!btn) return;
    btn.classList.toggle("active", Boolean(enabled));
    btn.title = enabled
      ? "陪看／陪玩主動反應模式：已開啟（畫面有變化時偶爾主動搭話，點擊關閉）"
      : "陪看／陪玩主動反應模式：未開啟（點擊啟用螢幕主動陪伴）";
  }

  _syncPersonaLabels() {
    const name = this.persona?.name || "Hanser";
    const inp = document.getElementById("chat-input");
    if (inp) {
      const compact = window.innerWidth < 520;
      const rawPh = compact ? `跟 ${name} 聊聊天…` : `跟 ${name} 聊聊天…（Enter 傳送 / +截圖）`;
      setTranslatedPlaceholder(inp, rawPh);
    }
    const rawTitle = `${name} 桌面角色助理`;
    window.__i18nOrigTitle = rawTitle;
    document.title = translateText(rawTitle);
  }

  _bindDockClearanceObserver() {
    const dock = document.getElementById("chat-dock");
    if (!dock) return;
    const sync = () => {
      const rect = dock.getBoundingClientRect();
      if (rect.height > 0) {
        const distFromBottom = Math.max(12, Math.round(window.innerHeight - rect.top));
        document.documentElement.style.setProperty("--dock-clearance", `${distFromBottom + 10}px`);
      }
      this._syncPersonaLabels();
    };
    sync();
    if (typeof ResizeObserver !== "undefined") {
      new ResizeObserver(sync).observe(dock);
    }
    window.addEventListener("resize", sync);
  }

  _syncVoiceCycleButton(isRecordingNow = false) {
    const btn = document.getElementById("btn-voice-cycle");
    if (!btn) return;
    const mode = this.voiceInput.handsFreeActive
      ? "handsfree"
      : (this.voiceCycleMode === "mic" || isRecordingNow ? "mic" : "off");
    this.voiceCycleMode = mode;
    btn.dataset.voiceMode = mode;
    btn.classList.toggle("recording", mode === "mic" && (isRecordingNow || this.voiceInput.isRecording));
    const tipMap = {
      off: "語音模式：已關閉（按一下開啟麥克風輸入）",
      mic: "語音模式：麥克風收音中（再按一下切換至連續對話）",
      handsfree: "語音模式：連續對話開啟中（再按一下關閉語音）",
    };
    btn.title = translateText(tipMap[mode] || tipMap.off);
    btn.setAttribute("aria-label", btn.title);
  }

  _syncHandsFreeFromConfig(cfg) {
    const stt = cfg?.stt || {};
    const wantOn = Boolean(stt.enabled && stt.hands_free_enabled);
    this.voiceInput.updateHandsFreeConfig({
      threshold: stt.vad_threshold ?? 0.026,
      silenceMs: stt.vad_silence_ms ?? 1000,
      maxSeconds: stt.max_record_seconds ?? 15,
      bargeInEnabled: stt.barge_in_enabled !== false,
    });
    if (wantOn && !this.voiceInput.handsFreeActive) {
      this.voiceInput.startHandsFree().then((ok) => {
        if (ok) this.voiceCycleMode = "handsfree";
        this._syncVoiceCycleButton();
      });
    } else if (!wantOn && this.voiceInput.handsFreeActive) {
      this.voiceInput.stopHandsFree();
      if (this.voiceCycleMode === "handsfree") this.voiceCycleMode = "off";
      this._syncVoiceCycleButton();
    } else {
      this._syncVoiceCycleButton();
    }
  }

  _syncHotkeyTooltips(hotkeys) {
    const hk = hotkeys || { toggle_mode: "F1", vision_capture: "F2", toggle_ghost: "F3", toggle_minimal: "F4", toggle_fullscreen: "F11" };
    const fsKey = hk.toggle_fullscreen || "F11";
    const setT = (id, text) => {
      const el = document.getElementById(id);
      if (el) el.title = text;
    };
    const setKbd = (id, text) => {
      const kbd = document.querySelector(`#${id} .overflow-kbd`);
      if (kbd) kbd.textContent = text || "未設";
    };
    setT("btn-desktop-mode", `切換桌面鎖定置頂穿透／一般視窗模式 (${hk.toggle_mode || "未設"})`);
    setT("btn-minimal-mode", `極簡純角色模式：隱藏工具列與輸入框，按 ${hk.toggle_minimal || "F4"} 隨時呼出`);
    setT("btn-vision", `擷取螢幕交由 AI 分析 (${hk.vision_capture || "未設"})`);
    setT("btn-ghost", `切換滑鼠虛化挖空＋穿透桌面 (${hk.toggle_ghost || "未設"} / G)`);
    setT("btn-win-fullscreen", `無邊框全螢幕切換 (${fsKey})`);
    setKbd("btn-desktop-mode", hk.toggle_mode || "F1");
    setKbd("btn-minimal-mode", hk.toggle_minimal || "F4");
    setKbd("btn-ghost", hk.toggle_ghost || "F3");
    const timing = this.config?.vision?.capture_timing || "on_click";
    setT(
      "btn-attach-shot",
      timing === "on_click"
        ? "按下立刻定格目前螢幕畫面並顯示縮圖預覽（再點取消）"
        : "本次訊息於送出瞬間附帶螢幕截圖（等同輸入 +截圖）"
    );
  }

  _updateVisionDisclosure() {
    const bar = document.getElementById("vision-disclosure");
    const lbl = document.getElementById("vision-provider-label");
    const prefix = document.getElementById("vision-mode-prefix");
    const thumb = document.getElementById("vision-thumb");
    const actions = document.getElementById("vision-staged-actions");
    const inputVal = document.getElementById("chat-input").value || "";
    const hasStaged = Boolean(this.stagedScreenshot);
    const active = hasStaged || this.attachScreenshotNext || inputVal.includes("+截圖") || inputVal.includes("+截图");

    document.getElementById("btn-attach-shot").classList.toggle("active", hasStaged || this.attachScreenshotNext);
    if (active && this.providerSummary) {
      lbl.textContent = `${this.providerSummary.provider_label} (${this.providerSummary.model})`;
      if (hasStaged) {
        if (prefix) prefix.textContent = `已定格畫面 (${this.stagedScreenshot.width}×${this.stagedScreenshot.height}) · 將傳送至：`;
        if (thumb) {
          thumb.src = this.stagedScreenshot.thumbnail_data_url;
          thumb.classList.remove("hidden");
        }
        if (actions) actions.classList.remove("hidden");
      } else {
        if (prefix) prefix.textContent = "送出瞬間將擷取螢幕並傳送至：";
        if (thumb) thumb.classList.add("hidden");
        if (actions) actions.classList.add("hidden");
      }
      bar.classList.remove("hidden");
    } else {
      bar.classList.add("hidden");
      if (thumb) thumb.classList.add("hidden");
      if (actions) actions.classList.add("hidden");
    }
    this.bridge.syncNow();
  }

  async _stageScreenshotNow() {
    if (!this.config?.vision?.enabled) {
      this.showToast("視覺分析已在設定中關閉，請先啟用後再截圖。", "info");
      return;
    }
    if (this.stagedScreenshot?.id) {
      fetch(`/api/vision/stage/${encodeURIComponent(this.stagedScreenshot.id)}`, { method: "DELETE" }).catch(() => {});
    }
    try {
      const resp = await fetch("/api/vision/stage", { method: "POST" });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.detail || "定格截圖失敗");
      this.stagedScreenshot = {
        id: data.screenshot_id,
        width: data.width,
        height: data.height,
        kb: data.kb,
        thumbnail_data_url: data.thumbnail_data_url,
      };
      this.attachScreenshotNext = true;
      this._updateVisionDisclosure();
    } catch (err) {
      this.showToast(err.message || "定格截圖失敗", "error");
    }
  }

  _clearStagedScreenshot(notifyServer = true) {
    if (notifyServer && this.stagedScreenshot?.id) {
      fetch(`/api/vision/stage/${encodeURIComponent(this.stagedScreenshot.id)}`, { method: "DELETE" }).catch(() => {});
    }
    this.stagedScreenshot = null;
    this.attachScreenshotNext = false;
    this._updateVisionDisclosure();
  }

  _setLoading(visible, text = "") {
    const overlay = document.getElementById("loading-overlay");
    if (text) document.getElementById("loading-text").textContent = text;
    overlay.classList.toggle("hidden", !visible);
  }

  _setStatus(state, label) {
    const dot = document.getElementById("status-dot");
    dot.className = `status-dot ${state}`;
    setTranslatedText(document.getElementById("status-label"), label);
  }

  showToast(message, type = "info", durationMs = 3400, iconName = "") {
    const container = document.getElementById("toast-container");
    const el = document.createElement("div");
    el.className = `toast ${type}`;
    const localizedMsg = translateText(message);
    const defaultIcon = type === "success" ? "circle-check" : type === "error" ? "circle-alert" : "";
    const chosen = iconName || defaultIcon;
    if (chosen) {
      el.innerHTML = `${icon(chosen, 14)}<span>${escapeHtml(localizedMsg)}</span>`;
    } else {
      el.textContent = localizedMsg;
    }
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      setTimeout(() => el.remove(), 220);
    }, durationMs);
  }

  dismissControlResumeToast() {
    if (this._controlResumeToastEl) {
      this._controlResumeToastEl.remove();
      this._controlResumeToastEl = null;
      this.bridge.syncNow();
    }
  }

  showControlResumeToast(message) {
    this.dismissControlResumeToast();
    const root = document.getElementById("app-root") || document.body;
    if (!root) return;
    // Hide the normal speech bubble so the bottom control-resume card takes the exact same slot cleanly
    clearTimeout(this._bubbleHideTimer);
    document.getElementById("speech-bubble")?.classList.add("hidden");

    const el = document.createElement("div");
    el.id = "control-resume-toast";
    el.className = "control-resume-card";
    el.setAttribute("data-interactive", "true");
    const localizedMsg = translateText(message);
    el.innerHTML = `
      <div class="control-resume-header">
        <span class="emotion-tag">${escapeHtml(translateText("電腦操控"))}</span>
        <span class="source-tag">${icon("mouse-pointer-click", 13)}</span>
        <button type="button" id="btn-toast-close-control" class="mini-close" title="關閉提示" aria-label="關閉提示">${icon("x", 14)}</button>
      </div>
      <div class="control-resume-body">
        <div class="control-resume-text">${escapeHtml(localizedMsg)}</div>
        <div class="control-resume-actions">
          <button type="button" id="btn-toast-resume-control" class="toast-resume-btn">${icon("play", 12)}<span>${escapeHtml(translateText("繼續完成任務"))}</span></button>
        </div>
      </div>
    `;
    el.querySelector("#btn-toast-resume-control")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.resumeControlTask();
    });
    el.querySelector("#btn-toast-close-control")?.addEventListener("click", (e) => {
      e.stopPropagation();
      this.dismissControlResumeToast();
    });
    root.appendChild(el);
    this._controlResumeToastEl = el;
    this.bridge.syncNow();
  }

  showSpeechBubble(text, emotion = "neutral", sourceLabel = "", autoHideMs = 11000) {
    this.dismissControlResumeToast();
    const bubble = document.getElementById("speech-bubble");
    setTranslatedText(document.getElementById("bubble-emotion"), EMOTION_LABELS[emotion] || emotion);
    document.getElementById("bubble-source").textContent = translateText(sourceLabel || "");
    document.getElementById("bubble-text").textContent = text;
    bubble.classList.remove("hidden");
    this.bridge.syncNow();

    clearTimeout(this._bubbleHideTimer);
    if (autoHideMs > 0) {
      this._bubbleHideTimer = setTimeout(() => {
        if (!this.audio.isPlaying && !this.isThinking) {
          bubble.classList.add("hidden");
          this.bridge.syncNow();
        }
      }, autoHideMs);
    }
  }

  renderHistory() {
    const list = document.getElementById("history-list");
    const charName = this.persona?.name || "助理";
    if (!this.recentMessages.length) {
      list.innerHTML = `<div class="resource-desc" style="text-align:center;margin-top:24px;">${escapeHtml(translateText(`還沒有對話紀錄，快跟 ${charName} 打招呼吧！`))}</div>`;
      return;
    }
    list.innerHTML = this.recentMessages
      .map((m) => {
        const who = m.role === "user" ? translateText("你") : escapeHtml(charName);
        const extra = m.has_screenshot
          ? ` · <span class="inline-icon-text">${icon("camera", 11)}${escapeHtml(translateText("附帶截圖"))}</span>`
          : m.role === "assistant"
            ? ` · ${escapeHtml(translateText(EMOTION_LABELS[m.emotion] || m.emotion))}`
            : "";
        return `
          <div class="msg-item ${m.role}">
            <div class="msg-meta">${who}${extra} · ${(m.timestamp || "").slice(11, 16)}</div>
            <div>${escapeHtml(m.content)}</div>
          </div>
        `;
      })
      .join("");
    list.scrollTop = list.scrollHeight;
  }

  _bindDOM() {
    // Track mouse position for Ghost Cutout shader in normal/browser mode
    window.addEventListener("pointermove", (e) => {
      this.stage.setCursorPosition(e.clientX, e.clientY);
    });
    window.addEventListener("pointerleave", () => {
      if (!this.isDesktopApp) {
        this.stage.setCursorPosition(-9999, -9999);
      }
    });

    // Global in-window keyboard shortcuts: G toggles ghost in normal window mode + custom hotkeys in browser mode
    const matchHotkey = (e, comboStr) => {
      const raw = (comboStr || "").trim();
      if (!raw) return false;
      const parts = raw.split("+").map((p) => p.trim().toUpperCase()).filter(Boolean);
      const wantCtrl = parts.includes("CTRL") || parts.includes("CONTROL");
      const wantAlt = parts.includes("ALT");
      const wantShift = parts.includes("SHIFT");
      const keyToken = parts.find((p) => !["CTRL", "CONTROL", "ALT", "SHIFT", "WIN", "META"].includes(p));
      if (!keyToken) return false;
      if (e.ctrlKey !== wantCtrl || e.altKey !== wantAlt || e.shiftKey !== wantShift) return false;
      let evKey = e.key === " " ? "SPACE" : e.key.toUpperCase();
      if (evKey.startsWith("ARROW")) evKey = evKey.slice(5);
      return evKey === keyToken;
    };

    window.addEventListener("keydown", (e) => {
      const tag = (document.activeElement?.tagName || "").toLowerCase();
      const typing = tag === "input" || tag === "textarea" || tag === "select";

      if (!typing && (e.key === "g" || e.key === "G") && !e.ctrlKey && !e.altKey && !this.config?.window?.desktop_mode) {
        e.preventDefault();
        this.toggleGhostMode();
      }
      if (!this.isDesktopApp && !typing) {
        const hk = this.config?.hotkeys || { toggle_mode: "F1", vision_capture: "F2", toggle_ghost: "F3", toggle_minimal: "F4", toggle_fullscreen: "F11" };
        if (matchHotkey(e, hk.toggle_mode)) {
          e.preventDefault();
          this.toggleDesktopMode();
        } else if (matchHotkey(e, hk.vision_capture)) {
          e.preventDefault();
          this.triggerVisionCapture();
        } else if (matchHotkey(e, hk.toggle_ghost)) {
          e.preventDefault();
          this.toggleGhostMode();
        } else if (matchHotkey(e, hk.toggle_minimal)) {
          e.preventDefault();
          this.toggleMinimalMode();
        } else if (matchHotkey(e, hk.toggle_fullscreen || "F11")) {
          e.preventDefault();
          this.toggleBorderlessFullscreen();
        }
      }
    });

    const chatInput = document.getElementById("chat-input");
    this._bindDockClearanceObserver();
    chatInput.addEventListener("input", () => {
      chatInput.style.height = "auto";
      const nextH = Math.min(92, chatInput.scrollHeight);
      chatInput.style.height = `${nextH}px`;
      chatInput.style.overflowY = chatInput.scrollHeight > 92 ? "auto" : "hidden";
      this._updateVisionDisclosure();
    });
    chatInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        this.sendChatFromInput();
      }
    });

    document.getElementById("btn-send").addEventListener("click", () => this.sendChatFromInput());
    document.getElementById("btn-attach-shot").addEventListener("click", async () => {
      if (this.stagedScreenshot || this.attachScreenshotNext) {
        this._clearStagedScreenshot(true);
        return;
      }
      const timing = this.config?.vision?.capture_timing || "on_click";
      if (timing === "on_click") {
        await this._stageScreenshotNow();
      } else {
        this.attachScreenshotNext = true;
        this._updateVisionDisclosure();
      }
    });
    document.getElementById("btn-control-mode")?.addEventListener("click", () => {
      const enabled = Boolean(this.config?.device_control?.enabled && this.config?.device_control?.disclaimer_accepted);
      if (!enabled) {
        this.showToast("AI 電腦操控目前預設關閉，請至「設定 → 視窗與系統」閱讀免責聲明後手動啟用。", "info", 4200);
        return;
      }
      this.controlModeActive = !this.controlModeActive;
      document.getElementById("btn-control-mode")?.classList.toggle("control-on", this.controlModeActive);
      const inp = document.getElementById("chat-input");
      if (inp) {
        inp.placeholder = this.controlModeActive
          ? "已開啟電腦操控模式：輸入或說出任務（例如：幫我打開記事本）…"
          : `跟 ${this.persona?.name || "Hanser"} 聊聊天…（Enter 傳送 / +截圖）`;
      }
      this.showToast(
        this.controlModeActive
          ? "已切換為「AI 電腦操控模式」：傳送文字或語音即可讓助理操作電腦（按 Esc 或動滑鼠隨時急停）"
          : "已切回一般聊天模式",
        "info",
        3800,
        "mouse-pointer-click"
      );
    });
    document.getElementById("btn-stop-control")?.addEventListener("click", () => this.stopControlTask());
    // Disclaimer modal bindings
    const discChk = document.getElementById("chk-control-disclaimer");
    const discOk = document.getElementById("btn-control-disclaimer-ok");
    discChk?.addEventListener("change", () => {
      if (discOk) discOk.disabled = !discChk.checked;
    });
    document.getElementById("btn-control-disclaimer-cancel")?.addEventListener("click", () => {
      document.getElementById("control-disclaimer-dialog")?.classList.remove("open");
      this.bridge.syncNow();
      if (this._pendingDisclaimerResolve) {
        const fn = this._pendingDisclaimerResolve;
        this._pendingDisclaimerResolve = null;
        fn(false);
      }
    });
    discOk?.addEventListener("click", () => {
      if (!discChk?.checked) return;
      document.getElementById("control-disclaimer-dialog")?.classList.remove("open");
      this.bridge.syncNow();
      if (this._pendingDisclaimerResolve) {
        const fn = this._pendingDisclaimerResolve;
        this._pendingDisclaimerResolve = null;
        fn(true);
      }
    });
    // High-risk confirmation modal bindings
    document.getElementById("btn-control-risk-approve")?.addEventListener("click", () => this._resolveControlRisk(true));
    document.getElementById("btn-control-risk-reject")?.addEventListener("click", () => this._resolveControlRisk(false));

    // Anti-Cheat Override Warning modal bindings
    const acChk = document.getElementById("chk-anticheat-override");
    const acOk = document.getElementById("btn-anticheat-override-ok");
    acChk?.addEventListener("change", () => {
      if (acOk) acOk.disabled = !acChk.checked;
    });
    document.getElementById("btn-anticheat-override-cancel")?.addEventListener("click", () => {
      document.getElementById("anticheat-override-dialog")?.classList.remove("open");
      this.bridge.syncNow();
      if (this._pendingAntiCheatResolve) {
        const fn = this._pendingAntiCheatResolve;
        this._pendingAntiCheatResolve = null;
        fn(false);
      }
    });
    acOk?.addEventListener("click", () => {
      if (!acChk?.checked) return;
      document.getElementById("anticheat-override-dialog")?.classList.remove("open");
      this.bridge.syncNow();
      if (this._pendingAntiCheatResolve) {
        const fn = this._pendingAntiCheatResolve;
        this._pendingAntiCheatResolve = null;
        fn(true);
      }
    });

    // Silent Background Shell Disclaimer modal bindings
    const shChk = document.getElementById("chk-shell-disclaimer");
    const shOk = document.getElementById("btn-shell-disclaimer-ok");
    shChk?.addEventListener("change", () => {
      if (shOk) shOk.disabled = !shChk.checked;
    });
    document.getElementById("btn-shell-disclaimer-cancel")?.addEventListener("click", () => {
      document.getElementById("shell-disclaimer-dialog")?.classList.remove("open");
      this.bridge.syncNow();
      if (this._pendingShellDisclaimerResolve) {
        const fn = this._pendingShellDisclaimerResolve;
        this._pendingShellDisclaimerResolve = null;
        fn(false);
      }
    });
    shOk?.addEventListener("click", () => {
      if (!shChk?.checked) return;
      document.getElementById("shell-disclaimer-dialog")?.classList.remove("open");
      this.bridge.syncNow();
      if (this._pendingShellDisclaimerResolve) {
        const fn = this._pendingShellDisclaimerResolve;
        this._pendingShellDisclaimerResolve = null;
        fn(true);
      }
    });
    document.getElementById("btn-retake-shot")?.addEventListener("click", () => this._stageScreenshotNow());
    document.getElementById("btn-cancel-shot")?.addEventListener("click", () => this._clearStagedScreenshot(true));
    document.getElementById("btn-voice-cycle")?.addEventListener("click", () => this.cycleVoiceMode());

    const attachBtn = document.getElementById("btn-attach-files");
    const fileInput = document.getElementById("file-attach-input");
    attachBtn?.addEventListener("click", () => {
      if (fileInput) {
        fileInput.value = "";
        fileInput.click();
      }
    });
    fileInput?.addEventListener("change", async () => {
      const files = Array.from(fileInput.files || []);
      if (files.length > 0) await this._uploadAttachmentFiles(files);
      fileInput.value = "";
    });
    document.addEventListener("paste", (ev) => this._handleClipboardPaste(ev));

    document.getElementById("btn-desktop-mode").addEventListener("click", () => this.toggleDesktopMode());
    document.getElementById("btn-minimal-mode").addEventListener("click", () => this.toggleMinimalMode());
    document.getElementById("btn-win-fullscreen")?.addEventListener("click", () => this.toggleBorderlessFullscreen());
    document.getElementById("btn-api-balance")?.addEventListener("click", () => this.checkApiBalance());
    document.addEventListener("fullscreenchange", () => {
      if (!this.isDesktopApp) this._applyFullscreenVisuals(Boolean(document.fullscreenElement));
    });
    document.getElementById("btn-camera-preset")?.addEventListener("click", () => this.cycleCameraPreset());
    document.getElementById("btn-vision").addEventListener("click", () => this.triggerVisionCapture());
    document.getElementById("btn-watch-toggle")?.addEventListener("click", () => this.toggleWatchMode());
    document.getElementById("btn-ghost").addEventListener("click", () => this.toggleGhostMode());
    document.getElementById("btn-mute-toggle").addEventListener("click", () => this.toggleMute());
    document.getElementById("btn-stop-dance")?.addEventListener("click", () => this.stopDance(true));

    this._bindDragAndDropImport();

    const moreBtn = document.getElementById("btn-toolbar-more");
    const overflowMenu = document.getElementById("toolbar-overflow-menu");
    if (moreBtn && overflowMenu) {
      const positionOverflowMenu = () => {
        const vwCheck = window.innerWidth || document.documentElement.clientWidth || 360;
        if (document.documentElement.getAttribute("data-theme") === "classic_purple_pink" || vwCheck >= 720) {
          overflowMenu.style.left = "";
          overflowMenu.style.right = "";
          overflowMenu.style.top = "";
          overflowMenu.style.width = "";
          overflowMenu.style.maxHeight = "";
          return;
        }
        const rect = moreBtn.getBoundingClientRect();
        const vw = window.innerWidth || document.documentElement.clientWidth || 360;
        const vh = window.innerHeight || document.documentElement.clientHeight || 640;
        const menuW = Math.min(236, Math.max(168, vw - 16));
        const left = Math.max(8, Math.min(vw - menuW - 8, rect.right - menuW));
        const top = Math.min(vh - 72, Math.max(8, rect.bottom + 8));
        // backdrop-filter ancestors make position:fixed relative to themselves -> measure real origin and compensate
        overflowMenu.style.right = "auto";
        overflowMenu.style.left = "0px";
        overflowMenu.style.top = "0px";
        const origin = overflowMenu.getBoundingClientRect();
        overflowMenu.style.left = `${Math.round(left - origin.left)}px`;
        overflowMenu.style.top = `${Math.round(top - origin.top)}px`;
        overflowMenu.style.width = `${Math.round(menuW)}px`;
        overflowMenu.style.maxHeight = `${Math.max(140, Math.round(vh - top - 14))}px`;
      };
      const setOverflowOpen = (open) => {
        if (open) positionOverflowMenu();
        overflowMenu.classList.toggle("open", open);
        moreBtn.classList.toggle("active", open);
        moreBtn.setAttribute("aria-expanded", String(open));
        this.bridge.syncNow();
      };
      window.addEventListener("resize", () => {
        if (overflowMenu.classList.contains("open")) {
          if ((window.innerWidth || 0) >= 720) {
            setOverflowOpen(false);
          } else {
            positionOverflowMenu();
          }
        }
      });
      moreBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        setOverflowOpen(!overflowMenu.classList.contains("open"));
      });
      overflowMenu.addEventListener("click", () => {
        if (overflowMenu.classList.contains("open")) {
          setOverflowOpen(false);
        }
      });
      document.addEventListener("click", (e) => {
        if (overflowMenu.classList.contains("open") && !overflowMenu.contains(e.target) && e.target !== moreBtn) {
          setOverflowOpen(false);
        }
      });
    }

    document.getElementById("btn-history").addEventListener("click", () => {
      document.getElementById("history-drawer").classList.toggle("open");
      this.bridge.syncNow();
    });
    document.getElementById("btn-close-history").addEventListener("click", () => {
      document.getElementById("history-drawer").classList.remove("open");
      this.bridge.syncNow();
    });
    document.getElementById("btn-clear-history-quick").addEventListener("click", async () => {
      await fetch("/api/memory/short-term", { method: "DELETE" });
      this.recentMessages = [];
      this.renderHistory();
      this.showToast("已清除短期對話紀錄（長期記憶仍保留）", "info");
    });

    document.getElementById("btn-settings").addEventListener("click", () => this.settingsUI.open());
    document.getElementById("btn-open-browser").addEventListener("click", () => {
      fetch("/api/desktop/open-browser", { method: "POST" }).catch(() => {});
    });

    // Native smooth window drag anywhere on top bar (non-button space) OR dedicated move button
    const startWindowMove = (e) => {
      if (!this.isDesktopApp || e.button !== 0) return;
      e.preventDefault();
      fetch("/api/desktop/start-move", { method: "POST" }).catch(() => {});
    };
    document.getElementById("top-bar").addEventListener("mousedown", (e) => {
      if (e.target.closest("button") && e.target.closest("button").id !== "btn-win-move") return;
      startWindowMove(e);
    });
    document.getElementById("btn-win-move").addEventListener("mousedown", startWindowMove);
    // Alt+Left-drag repositions window; Ctrl+click interacts in desktop-locked mode;
    // in Normal Window Mode, a quick left tap (<6px drag, <320ms) directly pats/teases Hanser without holding Ctrl!
    const bindStageCanvasInteraction = (canvasEl) => {
      if (!canvasEl) return;
      let canvasDown = null;
      canvasEl.addEventListener("mousedown", (e) => {
        if (e.button !== 0) return;
        if (this.isDesktopApp && e.altKey) {
          startWindowMove(e);
          return;
        }
        if (e.ctrlKey && this.config?.character?.touch_interaction_enabled !== false) {
          e.preventDefault();
          e.stopPropagation();
          this.handleCharacterTouch(e.clientX, e.clientY);
          return;
        }
        if (!this.config?.window?.desktop_mode && this.config?.character?.touch_interaction_enabled !== false) {
          canvasDown = { x: e.clientX, y: e.clientY, t: Date.now() };
        }
      });
      canvasEl.addEventListener("mouseup", (e) => {
        if (e.button !== 0 || !canvasDown) return;
        const dx = e.clientX - canvasDown.x;
        const dy = e.clientY - canvasDown.y;
        const dt = Date.now() - canvasDown.t;
        canvasDown = null;
        if (
          !this.config?.window?.desktop_mode &&
          !e.altKey &&
          !e.ctrlKey &&
          this.config?.character?.touch_interaction_enabled !== false &&
          Math.hypot(dx, dy) < 12 &&
          dt < 550
        ) {
          this.handleCharacterTouch(e.clientX, e.clientY);
        }
      });
    };
    bindStageCanvasInteraction(document.getElementById("mmd-canvas"));
    bindStageCanvasInteraction(document.getElementById("live2d-canvas"));
    document.getElementById("resize-grip").addEventListener("mousedown", (e) => {
      if (!this.isDesktopApp || e.button !== 0) return;
      e.preventDefault();
      fetch("/api/desktop/start-resize", { method: "POST" }).catch(() => {});
    });
    document.getElementById("btn-win-min").addEventListener("click", () => {
      fetch("/api/desktop/minimize", { method: "POST" }).catch(() => {});
    });
    document.getElementById("btn-win-close").addEventListener("click", () => {
      fetch("/api/desktop/quit", { method: "POST" }).catch(() => {});
    });
    document.getElementById("btn-close-bubble").addEventListener("click", () => {
      document.getElementById("speech-bubble").classList.add("hidden");
      this.bridge.syncNow();
    });

    // Vision confirm dialog
    document.getElementById("btn-vision-cancel").addEventListener("click", () => {
      this.pendingVisionConfirm = null;
      document.getElementById("vision-confirm-dialog").classList.remove("open");
      this.bridge.syncNow();
    });
    document.getElementById("btn-vision-ok").addEventListener("click", () => {
      const pending = this.pendingVisionConfirm;
      this.pendingVisionConfirm = null;
      document.getElementById("vision-confirm-dialog").classList.remove("open");
      this.bridge.syncNow();
      if (pending) {
        this.sendChat(pending.message, true, true, pending.stagedScreenshotId || null);
      }
    });

    // Software Update Prompt Dialog
    const closeUpdateDlg = () => {
      document.getElementById("update-confirm-dialog")?.classList.remove("open");
      this.bridge.syncNow();
    };
    document.getElementById("btn-update-later")?.addEventListener("click", closeUpdateDlg);
    document.getElementById("update-confirm-dialog")?.addEventListener("click", (e) => {
      if (e.target.id === "update-confirm-dialog") closeUpdateDlg();
    });
    document.getElementById("btn-update-download")?.addEventListener("click", async () => {
      const info = this._pendingUpdateInfo;
      const targetUrl = info?.release_url || info?.download_url || "https://github.com/zihuanfeng520/Live2D-AI-Assistant/releases";
      closeUpdateDlg();
      try {
        const resp = await fetch("/api/desktop/open-url", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: targetUrl }),
        });
        if (!resp.ok) window.open(targetUrl, "_blank", "noopener");
      } catch {
        window.open(targetUrl, "_blank", "noopener");
      }
    });
    document.getElementById("btn-update-skip-ver")?.addEventListener("click", async () => {
      const tag = this._pendingUpdateInfo?.latest_tag || this._pendingUpdateInfo?.latest_version || "";
      closeUpdateDlg();
      if (!tag) return;
      try {
        const resp = await fetch("/api/config", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ system: { skipped_update_version: tag } }),
        });
        if (resp.ok) {
          const data = await resp.json();
          if (data.config) this.applyConfig(data.config, data.provider_summary);
        }
        this.showToast(`已略過 ${tag} 的更新提示（日後有更新版本仍會通知）`, "info", 3600);
      } catch {}
    });
    document.getElementById("btn-update-disable-auto")?.addEventListener("click", async () => {
      closeUpdateDlg();
      try {
        const resp = await fetch("/api/config", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ system: { auto_check_updates: false } }),
        });
        if (resp.ok) {
          const data = await resp.json();
          if (data.config) this.applyConfig(data.config, data.provider_summary);
        }
        this.showToast("已關閉開啟時自動檢查更新（隨時可在設定中手動檢查）", "info", 3800);
      } catch {}
    });
  }

  _showUpdateDialog(info) {
    this._pendingUpdateInfo = info;
    const dlg = document.getElementById("update-confirm-dialog");
    if (!dlg) return;
    const titleEl = document.getElementById("update-dialog-title");
    const badgeEl = document.getElementById("update-version-badge");
    const subEl = document.getElementById("update-dialog-subtitle");
    const notesEl = document.getElementById("update-dialog-notes");
    if (titleEl) titleEl.textContent = "發現新版本可更新";
    if (badgeEl) badgeEl.textContent = info.latest_tag || `v${info.latest_version}`;
    if (subEl) {
      subEl.textContent = `目前版本 v${info.current_version} → 最新版本 ${info.latest_tag || "v" + info.latest_version}（不強制更新，可自由決定）`;
    }
    if (notesEl) {
      const cleanNotes = String(info.release_notes || info.release_name || "包含功能升級與體驗優化，歡迎前往 GitHub Releases 查看完整更新日誌。")
        .replace(/^#{1,6}\s*/gm, "")
        .replace(/\*\*(.*?)\*\*/g, "$1")
        .replace(/`([^`]+)`/g, "$1")
        .trim();
      notesEl.textContent = cleanNotes;
    }
    dlg.classList.add("open");
    this.bridge.syncNow();
  }

  async checkForUpdates(manual = false) {
    try {
      const resp = await fetch(`/api/system/check-update?manual=${manual ? "true" : "false"}`);
      const info = await resp.json();
      if (!info.ok) {
        if (manual) this.showToast(info.error || "檢查更新失敗，請確認網路連線。", "error", 3600);
        return info;
      }
      if (info.should_prompt) {
        this._showUpdateDialog(info);
      } else if (manual) {
        this.showToast(`目前已是最新版本 (v${info.current_version})`, "success", 3000, "circle-check");
      }
      return info;
    } catch (err) {
      if (manual) this.showToast(`檢查更新失敗：${err.message}`, "error", 3600);
      return { ok: false, error: err.message };
    }
  }

  _bindEngines() {
    this.stage.onCameraChanged = (camState) => {
      clearTimeout(this._cameraSaveDebounce);
      this._cameraSaveDebounce = setTimeout(() => {
        if (!this.config) return;
        this.config.camera = camState;
        fetch("/api/config", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ camera: camState }),
        }).catch(() => {});
      }, 650);
    };

    this.audio.onStateChange = ({ playing, speakingTTS, sourceLabel }) => {
      if (playing) {
        this._setStatus("speaking", sourceLabel || "說話中");
      } else if (!this.isThinking && !this.voiceInput.isRecording) {
        if (!this.stage.isDancing) {
          this._setStatus("idle", "待機中");
        }
        // Smoothly return to idle motion shortly after speaking completes & restart idle countdown
        setTimeout(() => {
          if (!this.audio.isPlaying && !this.isThinking && !this.stage.isDancing) {
            this.stage.setEmotion("neutral");
            this._scheduleIdleMotion();
          }
        }, 1200);
      }
      if (sourceLabel) {
        const srcEl = document.getElementById("bubble-source");
        if (srcEl) srcEl.textContent = sourceLabel;
      }
    };

    this.audio.onError = (msg) => {
      this.showToast(msg, "error", 4500);
    };

    this.voiceInput.isAssistantSpeaking = () => this.audio.isPlaying;
    this.voiceInput.onSpeechStart = () => {
      // Instant barge-in: stop character's current speech when user starts speaking in hands-free mode
      if (this.audio.isPlaying && this.config?.stt?.barge_in_enabled !== false) {
        this.audio.stopAll();
      }
    };
    this.voiceInput.onStateChange = (st) => {
      if (st === "idle" && !this.voiceInput.handsFreeActive && this.voiceCycleMode === "mic") {
        this.voiceCycleMode = "off";
      }
      this._syncVoiceCycleButton(st === "recording");
      if (st === "recording") {
        this._setStatus("recording", this.voiceInput.handsFreeActive ? "偵測說話中..." : "聆聽語音中...");
      } else if (st === "transcribing") {
        this._setStatus("thinking", "語音辨識中...");
      } else if (st === "listening") {
        if (!this.isThinking && !this.audio.isPlaying) {
          this._setStatus("idle", "免按鍵聆聽中");
        }
      } else if (!this.isThinking && !this.audio.isPlaying) {
        this._setStatus("idle", "待機中");
      }
    };

    this.voiceInput.onResult = ({ text, engine }) => {
      this.showToast(`語音辨識完成 (${engine})：「${text}」`, "success", 2800);
      if (this.controlModeActive) {
        this.startControlTask(text);
        return;
      }
      const stagedId = this.stagedScreenshot?.id || null;
      const includeShot = this.attachScreenshotNext || Boolean(stagedId);
      const attachmentIds = this.stagedAttachments.map((a) => a.id);
      this._clearStagedScreenshot(false);
      this._clearStagedAttachments(false);
      this.sendChat(text, includeShot, false, stagedId, attachmentIds);
    };

    this.voiceInput.onError = (msg) => {
      this.showToast(msg, "error", 4200);
    };
  }

  _exposeDesktopHooks() {
    // Called directly from PyQt6 at 60Hz for zero-latency Ghost Cutout tracking even during click-through!
    window.__hanserUpdateCursor = (cssX, cssY) => {
      this.stage.setCursorPosition(cssX, cssY);
    };
  }

  _connectWebSocket() {
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const url = `${proto}//${window.location.host}/ws`;
    const ws = new WebSocket(url);
    this._ws = ws;

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        this._handleServerEvent(msg.type, msg.payload || {});
      } catch (_) {}
    };
    ws.onclose = () => {
      setTimeout(() => this._connectWebSocket(), 2000);
    };
  }

  _handleServerEvent(type, payload) {
    if (type === "desktop_mode_changed") {
      const on = Boolean(payload.desktop_mode);
      if (this.config) this.config.window.desktop_mode = on;
      this._applyDesktopModeVisuals(on);
      this.showToast(
        on ? "已進入桌面鎖定穿透模式（F1 解鎖，輸入框仍可點擊操作）" : "已切換回一般視窗模式（可拖曳縮放與旋轉鏡頭）",
        "info"
      );
    } else if (type === "ghost_mode_changed") {
      const on = Boolean(payload.enabled);
      if (this.config) this.config.ghost.enabled = on;
      this.stage.setGhostConfig({ enabled: on });
      this._applyGhostVisuals(on);
      this.showToast(
        on ? "虛化模式已開啟：滑鼠周圍將透明挖空露出後方桌面" : "虛化模式已關閉：角色恢復完整顯示",
        "info",
        3400,
        on ? "ghost" : "sparkles"
      );
    } else if (type === "minimal_mode_changed") {
      const on = Boolean(payload.minimal_mode);
      if (this.config) this.config.window.minimal_mode = on;
      this._applyMinimalModeVisuals(on);
      if (on) {
        this.showToast("已進入極簡純角色模式（按 F4 隨時呼出輸入框）", "info", 2600, "eye-off");
      } else if (payload.focus_input) {
        setTimeout(() => document.getElementById("chat-input")?.focus(), 60);
      }
    } else if (type === "fullscreen_changed") {
      const on = Boolean(payload.fullscreen);
      this._applyFullscreenVisuals(on);
      const fsKey = this.config?.hotkeys?.toggle_fullscreen || "F11";
      this.showToast(
        on ? `已進入無邊框全螢幕（再按 ${fsKey} 還原視窗）` : "已還原視窗大小",
        "info",
        2400,
        on ? "maximize-2" : "minimize-2"
      );
    } else if (type === "game_mode_changed") {
      const active = Boolean(payload.active);
      this.inGameMode = active;
      const targetFps = payload.target_fps ?? this.config?.system?.game_mode_fps ?? 15;
      this.stage.setGameThrottle(active, targetFps);
      if (active && this.audio.isPlaying && !this.audio.isSpeakingTTS) {
        this.audio.stopAll();
      }
    } else if (type === "hotkey_vision_trigger") {
      this.triggerVisionCapture();
    } else if (type === "hotkey_warning") {
      if (payload.detail) this.showToast(payload.detail, "error", 5200);
    } else if (type === "sovits_download_progress") {
      this.settingsUI.onSovitsDownloadProgress(payload);
    } else if (type === "control_status") {
      this._handleControlStatusEvent(payload);
    } else if (type === "character_changed") {
      if (payload.persona) this.persona = payload.persona;
      if (payload.active_character_id) this.activeCharacterId = payload.active_character_id;
      if (Array.isArray(payload.idle_voices)) this.idleVoices = payload.idle_voices;
      this._syncPersonaLabels();
      this.renderHistory();
      if (payload.config) this.applyConfig(payload.config);
      this.showToast(`已切換角色卡：${payload.card?.name || this.persona.name}`, "success", 3400, "user-round");
    } else if (type === "watch_mode_changed") {
      const on = Boolean(payload.enabled);
      if (this.config?.vision) this.config.vision.watch_mode_enabled = on;
      this._applyWatchVisuals(on);
    } else if (type === "watch_reaction") {
      this._handleWatchReaction(payload);
    } else if (type === "dances_updated") {
      if (Array.isArray(payload.dances)) this.dances = payload.dances;
    } else if (type === "assets_updated") {
      if (Array.isArray(payload.pmx_models)) this.pmxModels = payload.pmx_models;
      if (Array.isArray(payload.character_cards)) this.characterCards = payload.character_cards;
      if (this._loadedModelId === "starter_lumi" && this.pmxModels.length > 0) {
        this.loadSelectedModel();
      }
    } else if (type === "config_updated") {
      this.applyConfig(payload);
    }
  }

  _handleWatchReaction(payload) {
    if (!payload || !payload.text) return;
    if (payload.assistant_message) {
      this.recentMessages.push(payload.assistant_message);
      this.renderHistory();
    }
    const emotion = payload.emotion || "surprised";
    const willSpeak = Boolean(!this.config?.tts?.muted && payload.tts_segments && payload.tts_segments.length > 0);
    clearTimeout(this._idleMotionTimer);
    this.stage.setEmotion(emotion, {
      loop: false,
      resetEmotion: !willSpeak,
      onComplete: () => {
        if (!this.audio.isPlaying && !this.isThinking) this._scheduleIdleMotion();
      },
    });
    this.showSpeechBubble(payload.text, emotion, "陪看主動反應", 12000);
    if (willSpeak) {
      this.audio.speakSegments(payload.tts_segments);
    }
  }

  _applyFullscreenVisuals(on) {
    this._isFullscreen = Boolean(on);
    const btn = document.getElementById("btn-win-fullscreen");
    const menuBtn = document.getElementById("btn-fullscreen-menu");
    const iconName = this._isFullscreen ? "minimize-2" : "maximize-2";
    if (btn) {
      btn.classList.toggle("active", this._isFullscreen);
      btn.innerHTML = icon(iconName, 14);
    }
    if (menuBtn) {
      menuBtn.classList.toggle("active", this._isFullscreen);
      const svg = menuBtn.querySelector("svg.ui-icon");
      if (svg) svg.outerHTML = icon(iconName, 15);
    }
    this.bridge.syncNow();
  }

  async toggleBorderlessFullscreen() {
    if (this.isDesktopApp) {
      try {
        await fetch("/api/desktop/toggle-fullscreen", { method: "POST" });
      } catch (err) {
        this.showToast(`切換全螢幕失敗：${err.message}`, "error");
      }
      return;
    }
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
      } else {
        await document.exitFullscreen();
      }
    } catch (err) {
      this.showToast(`瀏覽器切換全螢幕失敗：${err.message}`, "error");
    }
  }

  async toggleWatchMode() {
    try {
      const resp = await fetch("/api/vision/watch/toggle", { method: "POST" });
      const data = await resp.json();
      if (resp.ok) {
        this._applyWatchVisuals(Boolean(data.enabled));
        this.showToast(
          data.enabled
            ? "陪看／陪玩主動反應已開啟（僅於畫面明顯變化時偶爾搭話）"
            : "陪看／陪玩主動反應已關閉",
          "info",
          3600,
          "scan-eye"
        );
      }
    } catch (err) {
      this.showToast(`切換陪看模式失敗：${err.message}`, "error");
    }
  }

  async setHandsFreeEnabled(nextOn, silent = false) {
    if (!this.config) return false;
    if (nextOn && !this.config.stt?.enabled) {
      this.showToast("請先在「設定 → 語音與克隆」啟用語音輸入功能。", "info");
      return false;
    }
    try {
      const resp = await fetch("/api/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stt: { hands_free_enabled: Boolean(nextOn) } }),
      });
      if (resp.ok) {
        const data = await resp.json();
        this.applyConfig(data.config, data.provider_summary);
        if (!silent) {
          this.showToast(
            nextOn
              ? "已切換至免按鍵連續對話：直接開口即可，說完停頓自動送出！"
              : "已關閉語音輸入與連續對話",
            "info",
            3200,
            "audio-lines"
          );
        }
        return true;
      }
    } catch (err) {
      this.showToast(`切換連續語音失敗：${err.message}`, "error");
    }
    return false;
  }

  async toggleHandsFree() {
    if (!this.config) return;
    await this.setHandsFreeEnabled(!Boolean(this.config.stt?.hands_free_enabled));
  }

  async cycleVoiceMode() {
    if (!this.config?.stt?.enabled) {
      this.showToast("語音輸入目前已關閉，請至「設定 → 語音與克隆」開啟。", "info");
      return;
    }
    const cur = this.voiceInput.handsFreeActive
      ? "handsfree"
      : (this.voiceCycleMode === "mic" || this.voiceInput.isRecording ? "mic" : "off");

    if (cur === "off") {
      // State 0 -> State 1: Mic input mode
      this.audio.stopAll();
      this.voiceCycleMode = "mic";
      this._syncVoiceCycleButton(true);
      this.showToast("已開啟麥克風輸入模式（再按一下切換至連續對話）", "info", 2200, "mic");
      await this.voiceInput.start(this.config.stt.max_record_seconds || 15);
    } else if (cur === "mic") {
      // State 1 -> State 2: Hands-Free continuous conversation mode
      if (this.voiceInput.isRecording) {
        // Quick click-through (<1.4s) cancels transient mic capture cleanly without spawning STT/error toast
        if (this.voiceInput.getRecordingDurationMs() < 1400) {
          this.voiceInput.cancel();
        } else {
          this.voiceInput.stop();
        }
      }
      this.voiceCycleMode = "handsfree";
      this._syncVoiceCycleButton(false);
      await this.setHandsFreeEnabled(true, false);
    } else {
      // State 2 -> State 0: Off
      this.voiceCycleMode = "off";
      this.voiceInput.stopHandsFree();
      this._syncVoiceCycleButton(false);
      await this.setHandsFreeEnabled(false, false);
    }
  }

  async _handleClipboardPaste(ev) {
    // Ignore paste when settings or modal dialogs are open
    if (document.querySelector(".modal-backdrop.open, .confirm-dialog.open")) return;
    const active = document.activeElement;
    if (active && active.id !== "chat-input" && ["INPUT", "TEXTAREA"].includes(active.tagName)) return;

    const dt = ev.clipboardData;
    const pastedFiles = [];
    if (dt?.files && dt.files.length > 0) {
      for (const f of dt.files) pastedFiles.push(f);
    } else if (dt?.items && dt.items.length > 0) {
      for (const item of dt.items) {
        if (item.kind === "file") {
          const f = item.getAsFile();
          if (f) pastedFiles.push(f);
        }
      }
    }

    if (pastedFiles.length > 0) {
      ev.preventDefault();
      await this._uploadAttachmentFiles(pastedFiles);
      return;
    }

    // Windows File Explorer Ctrl+C (CF_HDROP) often leaves clipboardData.files AND text empty in WebView
    const plainText = dt?.getData ? dt.getData("text/plain") : "";
    if (!plainText) {
      try {
        const resp = await fetch("/api/attachments/clipboard", { method: "POST" });
        if (resp.ok) {
          const data = await resp.json();
          if (Array.isArray(data.attachments) && data.attachments.length > 0) {
            ev.preventDefault();
            this._appendStagedAttachments(data.attachments);
            this.showToast(`已從剪貼簿貼上 ${data.attachments.length} 個檔案`, "success", 2400, "folder");
          }
          if (Array.isArray(data.errors) && data.errors.length > 0) {
            this.showToast(data.errors[0], "error", 3600);
          }
        }
      } catch {}
    }
  }

  async _uploadAttachmentFiles(files) {
    const remaining = Math.max(0, 8 - this.stagedAttachments.length);
    if (remaining <= 0) {
      this.showToast("單次對話最多附加 8 個檔案或圖片。", "info", 3000);
      return;
    }
    const batch = files.slice(0, remaining);
    const fd = new FormData();
    batch.forEach((f, idx) => {
      const fname = f.name || (f.type?.startsWith("image/") ? `pasted_image_${idx + 1}.png` : `pasted_file_${idx + 1}.txt`);
      fd.append("files", f, fname);
    });
    try {
      const resp = await fetch("/api/attachments/upload", { method: "POST", body: fd });
      const data = await resp.json();
      if (!resp.ok) {
        this.showToast(data.detail || "附加檔案失敗", "error", 4000);
        return;
      }
      if (Array.isArray(data.attachments) && data.attachments.length > 0) {
        this._appendStagedAttachments(data.attachments);
        this.showToast(`已附加 ${data.attachments.length} 個檔案`, "success", 2200, "folder");
      }
      if (Array.isArray(data.errors) && data.errors.length > 0) {
        this.showToast(data.errors[0], "error", 3800);
      }
    } catch (err) {
      this.showToast(`讀取附加檔案失敗：${err.message}`, "error", 4000);
    }
  }

  _appendStagedAttachments(items) {
    for (const item of items) {
      if (this.stagedAttachments.length >= 8) break;
      this.stagedAttachments.push(item);
    }
    this._renderAttachmentTray();
  }

  async _removeStagedAttachment(id) {
    this.stagedAttachments = this.stagedAttachments.filter((a) => a.id !== id);
    this._renderAttachmentTray();
    fetch(`/api/attachments/${encodeURIComponent(id)}`, { method: "DELETE" }).catch(() => {});
  }

  _clearStagedAttachments(notifyServer = false) {
    this.stagedAttachments = [];
    this._renderAttachmentTray();
    if (notifyServer) {
      fetch("/api/attachments", { method: "DELETE" }).catch(() => {});
    }
  }

  _renderAttachmentTray() {
    const tray = document.getElementById("attachment-tray");
    const attachBtn = document.getElementById("btn-attach-files");
    if (!tray) return;
    if (attachBtn) attachBtn.classList.toggle("active", this.stagedAttachments.length > 0);
    if (this.stagedAttachments.length === 0) {
      tray.classList.add("hidden");
      tray.innerHTML = "";
      this.bridge.syncNow();
      return;
    }
    tray.classList.remove("hidden");
    const esc = (s) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
    tray.innerHTML = this.stagedAttachments
      .map((a) => {
        const preview = a.thumbnail_data_url
          ? `<img class="attachment-chip-thumb" src="${a.thumbnail_data_url}" alt="${esc(a.name)}" />`
          : `<span class="attachment-chip-icon">${icon("file-text", 14)}</span>`;
        return `
          <div class="attachment-chip" data-att-id="${esc(a.id)}">
            ${preview}
            <div class="attachment-chip-meta">
              <span class="attachment-chip-name" title="${esc(a.name)}">${esc(a.name)}</span>
              <span class="attachment-chip-sub">${esc(a.summary || `${a.kb} KB`)}</span>
            </div>
            <button type="button" class="attachment-chip-remove" data-remove-att="${esc(a.id)}" aria-label="移除檔案">${icon("x", 12)}</button>
          </div>
        `;
      })
      .join("") + (this.stagedAttachments.length >= 2 ? `<button type="button" class="attachment-clear-btn" id="btn-clear-all-att">全部清除</button>` : "");

    tray.querySelectorAll("[data-remove-att]").forEach((btn) => {
      btn.addEventListener("click", () => this._removeStagedAttachment(btn.dataset.removeAtt));
    });
    tray.querySelector("#btn-clear-all-att")?.addEventListener("click", () => this._clearStagedAttachments(true));
    this.bridge.syncNow();
  }

  applyCameraPreset(presetId) {
    const preset = this.stage.setCameraPreset(presetId, true);
    if (!preset) return;
    if (this.config?.character) this.config.character.camera_preset = preset.id;
    fetch("/api/config", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        character: { camera_preset: preset.id },
        camera: {
          pos_x: preset.pos_x,
          pos_y: preset.pos_y,
          pos_z: preset.pos_z,
          target_x: preset.target_x,
          target_y: preset.target_y,
          target_z: preset.target_z,
          fov: preset.fov,
        },
      }),
    }).catch(() => {});
    this.showToast(`鏡頭已平滑切換為：${preset.label}`, "info", 2200, "video");
  }

  cycleCameraPreset() {
    const order = ["full", "half", "closeup"];
    const cur = this.config?.character?.camera_preset || "full";
    const idx = order.indexOf(cur);
    const next = order[(idx + 1) % order.length];
    this.applyCameraPreset(next);
  }

  async playDanceById(danceId) {
    if (!this.dances.length) {
      try {
        const res = await fetch("/api/dances").then((r) => r.json());
        this.dances = res.dances || [];
      } catch (_) {}
    }
    let target = null;
    if (!danceId || danceId === "random") {
      const customDances = this.dances.filter((d) => d.type === "vmd");
      const pool = customDances.length ? customDances : this.dances;
      target = pool[Math.floor(Math.random() * pool.length)] || null;
    } else {
      target =
        this.dances.find((d) => d.id === danceId || d.name === danceId) ||
        this.dances.find((d) => d.id.toLowerCase().includes(danceId.toLowerCase())) ||
        this.dances[0] ||
        null;
    }
    if (!target) {
      this.showToast("尚未找到可播放的舞蹈，請把 .vmd 拖進視窗或放進 dance/ 資料夾。", "info");
      return;
    }

    clearTimeout(this._idleMotionTimer);
    this.audio.stopAll();
    const banner = document.getElementById("dance-banner");
    const bannerTitle = document.getElementById("dance-banner-title");
    if (bannerTitle) bannerTitle.textContent = `正在表演：${target.name}`;
    if (banner) banner.classList.remove("hidden");
    this.bridge.syncNow();

    const finishDance = () => {
      this.audio.stopDanceMusic();
      if (banner) banner.classList.add("hidden");
      this.bridge.syncNow();
      this._scheduleIdleMotion();
    };

    try {
      let started = false;
      if (target.type === "routine") {
        const seq =
          target.id === "builtin_showcase"
            ? ["hair_flip", "present", "stretching", "shy"]
            : target.sequence || ["hair_flip", "present", "stretching", "shy"];
        started = await this.stage.playDanceRoutine(target.id, seq, finishDance);
      } else if (target.vmd_url) {
        if (target.audio_url && !this.config?.tts?.muted) {
          this.audio.playDanceMusicUrl(target.audio_url);
        }
        started = await this.stage.playDanceVmd(target.id, target.vmd_url, finishDance);
      }
      if (!started) {
        finishDance();
        this.showToast("目前角色尚未載入對應舞蹈動作（請確認動作檔已載入完成）。", "info");
      }
    } catch (err) {
      finishDance();
      this.showToast(`舞蹈播放失敗：${err.message || err}`, "error");
    }
  }

  stopDance(notify = false) {
    this.audio.stopDanceMusic();
    this.stage.stopDance(true);
    document.getElementById("dance-banner")?.classList.add("hidden");
    this.bridge.syncNow();
    this._scheduleIdleMotion();
    if (notify) this.showToast("已停止舞蹈表演，回到待機狀態", "info", 2200);
  }

  _bindDragAndDropImport() {
    const overlay = document.getElementById("drop-overlay");
    if (!overlay) return;
    let dragDepth = 0;

    window.addEventListener("dragenter", (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
      e.preventDefault();
      dragDepth += 1;
      overlay.classList.remove("hidden");
    });
    window.addEventListener("dragover", (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    });
    window.addEventListener("dragleave", (e) => {
      if (dragDepth > 0) dragDepth -= 1;
      if (dragDepth === 0) overlay.classList.add("hidden");
    });
    window.addEventListener("drop", async (e) => {
      dragDepth = 0;
      overlay.classList.add("hidden");
      const files = Array.from(e.dataTransfer?.files || []);
      if (!files.length) return;
      e.preventDefault();

      const zipFile = files.find((f) => f.name.toLowerCase().endsWith(".zip"));
      const vmdFiles = files.filter((f) => f.name.toLowerCase().endsWith(".vmd"));
      const audioFiles = files.filter((f) => /\.(mp3|wav|ogg|m4a|flac)$/i.test(f.name));

      if (vmdFiles.length > 0) {
        const fd = new FormData();
        for (const f of [...vmdFiles, ...audioFiles]) fd.append("files", f, f.name);
        this.showToast("正在匯入 VMD 舞蹈檔案...", "info");
        try {
          const resp = await fetch("/api/dances/import", { method: "POST", body: fd });
          const data = await resp.json();
          if (!resp.ok) throw new Error(data.detail || "匯入舞蹈失敗");
          this.dances = data.dances || this.dances;
          this.showToast(data.message || "舞蹈匯入完成！立即開始表演！", "success", 3800, "music");
          this.playDanceById(data.id);
        } catch (err) {
          this.showToast(err.message, "error", 4500);
        }
        return;
      }

      if (zipFile) {
        const fd = new FormData();
        fd.append("file", zipFile, zipFile.name);
        this.showToast(`正在匯入角色模型包：${zipFile.name}...`, "info");
        try {
          const resp = await fetch("/api/pmx/import", { method: "POST", body: fd });
          const data = await resp.json();
          if (!resp.ok) throw new Error(data.detail || "匯入模型包失敗");
          this.pmxModels = data.pmx_models || this.pmxModels;
          this.characterCards = data.character_cards || this.characterCards;
          if (this._loadedModelId === "starter_lumi" && this.pmxModels.length > 0) {
            await this.loadSelectedModel();
            this.showToast(`${data.message}，已自動切換為自訂皮膚！`, "success", 4500);
          } else {
            this.showToast(`${data.message}（可至設定 → 角色與動作一鍵切換）`, "success", 4500);
          }
        } catch (err) {
          this.showToast(err.message, "error", 4500);
        }
        return;
      }

      this.showToast("請拖入 .vmd 舞蹈檔（可配 .mp3/.wav）或包含 PMX／Live2D 的 .zip 壓縮檔。", "info", 3800);
    });
  }

  async toggleDesktopMode() {
    try {
      await fetch("/api/desktop/toggle-mode", { method: "POST" });
    } catch (err) {
      this.showToast(`切換視窗模式失敗：${err.message}`, "error");
    }
  }

  async toggleGhostMode() {
    try {
      await fetch("/api/desktop/toggle-ghost", { method: "POST" });
    } catch (err) {
      this.showToast(`切換虛化模式失敗：${err.message}`, "error");
    }
  }

  async toggleMinimalMode() {
    try {
      await fetch("/api/desktop/toggle-minimal", { method: "POST" });
    } catch (err) {
      this.showToast(`切換極簡模式失敗：${err.message}`, "error");
    }
  }

  handleCharacterTouch(clientX, clientY) {
    const now = Date.now();
    if (now - this._lastTouchAt < 750 || this.isThinking) return;
    const zone = this.stage.hitTestCharacter(clientX, clientY, { ignoreDragCheck: true });
    if (!zone) return;
    this._lastTouchAt = now;

    const isHead = zone === "head";
    const baseLabel = isHead ? "摸頭互動" : "點擊互動";
    const zoneVoices = this.idleVoices.filter((v) => _getVoiceProfile(v.text).zones.includes(zone));
    const ttsActiveNow = this.audio.isSpeakingTTS && (this.audio.isPlaying || this.audio._synthesizingTTS);
    const canSpeakTouch =
      !this.config?.tts?.muted &&
      !this.inGameMode &&
      !ttsActiveNow &&
      zoneVoices.length > 0;

    // 50% motion + matching voice + synced dialogue bubble; 50% motion-only (silent)
    const withVoice = canSpeakTouch && Math.random() < 0.5;
    clearTimeout(this._idleMotionTimer);

    if (withVoice) {
      const candidates =
        zoneVoices.length > 1
          ? zoneVoices.filter((v) => v.url !== this._lastTouchVoiceUrl)
          : zoneVoices;
      const voiceItem = candidates[Math.floor(Math.random() * candidates.length)];
      this._lastTouchVoiceUrl = voiceItem.url;

      const profile = _getVoiceProfile(voiceItem.text);
      const emotion = profile.motions[Math.floor(Math.random() * profile.motions.length)];

      // Sync motion + speech bubble text (exact spoken line!) + audio playback
      this.stage.setEmotion(emotion, {
        loop: false,
        resetEmotion: false,
        onComplete: () => {
          if (!this.audio.isPlaying && !this.isThinking) {
            this.stage.setEmotion("neutral");
            this._scheduleIdleMotion();
          }
        },
      });
      this.showSpeechBubble(voiceItem.text, emotion, baseLabel, 8500);
      this.audio.playIdleVoiceUrl(voiceItem.url, baseLabel, true);
    } else {
      const silentPool = TOUCH_SILENT_REACTIONS[isHead ? "head" : "body"];
      const candidates =
        silentPool.length > 1
          ? silentPool.filter((r) => `${r.emotion}:${r.text}` !== this._lastTouchSilentKey)
          : silentPool;
      const pick = candidates[Math.floor(Math.random() * candidates.length)];
      this._lastTouchSilentKey = `${pick.emotion}:${pick.text}`;

      this.stage.setEmotion(pick.emotion, {
        loop: false,
        resetEmotion: true,
        onComplete: () => this._scheduleIdleMotion(),
      });
      this.stage.setTextSpeaking(true, Math.min(2600, Math.max(1100, pick.text.length * 130)));
      this.showSpeechBubble(pick.text, pick.emotion, baseLabel, 4800);
    }
  }

  async toggleMute() {
    if (!this.config) return;
    const nextMuted = !Boolean(this.config.tts.muted);
    if (nextMuted) {
      this.audio.stopAll();
    }
    try {
      const resp = await fetch("/api/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tts: { muted: nextMuted } }),
      });
      if (resp.ok) {
        const data = await resp.json();
        this.applyConfig(data.config, data.provider_summary);
        this.showToast(
          nextMuted
            ? "已開啟靜音模式：AI 回覆將不進行語音生成，並暫停待機語音"
            : "已恢復語音模式",
          "info",
          3400,
          nextMuted ? "volume-x" : "volume-2"
        );
      }
    } catch (err) {
      this.showToast(`切換靜音失敗：${err.message}`, "error");
    }
  }

  async triggerVisionCapture() {
    if (!this.config?.vision?.enabled) {
      this.showToast("視覺分析已在設定中關閉，請先啟用後再按 F2。", "info");
      return;
    }
    const prompt = this.config.vision.default_f2_prompt || "看看我現在的螢幕畫面吧！";
    await this.sendChat(prompt, true, false);
  }

  sendChatFromInput() {
    const inp = document.getElementById("chat-input");
    let text = (inp.value || "").trim();
    const stagedId = this.stagedScreenshot?.id || null;
    const includeShot = this.attachScreenshotNext || Boolean(stagedId);
    const attachmentIds = this.stagedAttachments.map((a) => a.id);
    if (!text) {
      if (attachmentIds.length > 0) {
        text = "請幫我查看並說明這些附加的檔案或圖片內容。";
      } else if (includeShot) {
        text = this.config?.vision?.default_f2_prompt || "看看我現在螢幕上的畫面吧！";
      } else {
        return;
      }
    }
    inp.value = "";
    inp.style.height = "auto";
    this._clearStagedScreenshot(false);
    this._clearStagedAttachments(false);
    this.dismissControlResumeToast();
    const prefixMatch = text.match(/^\/(?:控|control)\s+([\s\S]+)$/i);
    if (prefixMatch) {
      this.startControlTask(prefixMatch[1].trim());
      return;
    }
    if (this.controlModeActive) {
      this.startControlTask(text);
      return;
    }
    this.sendChat(text, includeShot, false, stagedId, attachmentIds);
  }

  openControlDisclaimerModal() {
    return new Promise((resolve) => {
      this._pendingDisclaimerResolve = resolve;
      const dlg = document.getElementById("control-disclaimer-dialog");
      const chk = document.getElementById("chk-control-disclaimer");
      const okBtn = document.getElementById("btn-control-disclaimer-ok");
      if (!dlg) {
        resolve(false);
        return;
      }
      if (chk) chk.checked = false;
      if (okBtn) okBtn.disabled = true;
      dlg.classList.add("open");
      this.bridge.syncNow();
    });
  }

  openAntiCheatOverrideModal() {
    return new Promise((resolve) => {
      this._pendingAntiCheatResolve = resolve;
      const dlg = document.getElementById("anticheat-override-dialog");
      const chk = document.getElementById("chk-anticheat-override");
      const okBtn = document.getElementById("btn-anticheat-override-ok");
      if (!dlg) {
        resolve(false);
        return;
      }
      if (chk) chk.checked = false;
      if (okBtn) okBtn.disabled = true;
      dlg.classList.add("open");
      this.bridge.syncNow();
    });
  }

  openShellDisclaimerModal() {
    return new Promise((resolve) => {
      this._pendingShellDisclaimerResolve = resolve;
      const dlg = document.getElementById("shell-disclaimer-dialog");
      const chk = document.getElementById("chk-shell-disclaimer");
      const okBtn = document.getElementById("btn-shell-disclaimer-ok");
      if (!dlg) {
        resolve(false);
        return;
      }
      if (chk) chk.checked = false;
      if (okBtn) okBtn.disabled = true;
      dlg.classList.add("open");
      this.bridge.syncNow();
    });
  }

  async _refreshShortTermHistory() {
    try {
      const resp = await fetch("/api/memory");
      if (resp.ok) {
        const mem = await resp.json();
        if (Array.isArray(mem.short_term)) {
          this.recentMessages = mem.short_term;
          this.renderHistory();
        }
      }
    } catch {}
  }

  async startControlTask(goal) {
    const enabled = Boolean(this.config?.device_control?.enabled && this.config?.device_control?.disclaimer_accepted);
    if (!enabled) {
      this.showToast("AI 電腦操控預設關閉，請至「設定 → 視窗與系統」同意免責聲明後手動啟用。", "info", 4600);
      return;
    }
    this.dismissControlResumeToast();
    try {
      const resp = await fetch("/api/control/start", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ goal }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.detail || `啟動失敗 (${resp.status})`);
      this._refreshShortTermHistory();
      if (!data.instant_handled) {
        this._updateControlBanner(true, `準備執行：${goal.slice(0, 32)}（按 Esc 或動滑鼠隨時急停）`);
      }
    } catch (err) {
      this.showToast(err.message || "無法啟動 AI 電腦操控", "error", 4800);
    }
  }

  async resumeControlTask() {
    this.dismissControlResumeToast();
    try {
      const resp = await fetch("/api/control/resume", { method: "POST" });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.detail || `無法繼續任務 (${resp.status})`);
      this._updateControlBanner(true, `正在接續任務：${(data.goal || "").slice(0, 32)}（按 Esc 或動滑鼠隨時急停）`);
    } catch (err) {
      this.showToast(err.message || "無法繼續電腦操控任務", "error", 4400);
    }
  }

  async stopControlTask() {
    try {
      await fetch("/api/control/stop", { method: "POST" });
    } catch {}
    this._updateControlBanner(false);
    document.getElementById("control-risk-confirm-dialog")?.classList.remove("open");
    this.bridge.syncNow();
  }

  async _resolveControlRisk(approved) {
    const cid = this._pendingControlConfirmId;
    this._pendingControlConfirmId = null;
    document.getElementById("control-risk-confirm-dialog")?.classList.remove("open");
    this.bridge.syncNow();
    if (!cid) return;
    try {
      await fetch("/api/control/confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm_id: cid, approved }),
      });
    } catch {}
  }

  _updateControlBanner(visible, text = "") {
    const banner = document.getElementById("control-banner");
    const title = document.getElementById("control-banner-title");
    if (!banner) return;
    if (text && title) title.textContent = text;
    banner.classList.toggle("hidden", !visible);
    this.bridge.syncNow();
  }

  _handleControlStatusEvent(payload) {
    const phase = payload.phase || "";
    const msg = payload.message || "";
    const emotion = payload.emotion || "confident";
    const st = payload.status || {};

    if (phase === "started" || phase === "running") {
      this.dismissControlResumeToast();
      this._updateControlBanner(true, `第 ${st.step || 1} 步：${msg}（按 Esc / 動滑鼠急停）`);
      this._setStatus("thinking", "AI 操控電腦中...");
      if (msg) this.showSpeechBubble(msg, emotion, "電腦操控", 6500);
      this.stage.setEmotion(emotion, { loop: false });
    } else if (phase === "confirm_required") {
      const pending = st.pending_confirm;
      if (pending?.confirm_id) {
        this._pendingControlConfirmId = pending.confirm_id;
        const sumEl = document.getElementById("control-risk-summary");
        const rsnEl = document.getElementById("control-risk-reason");
        if (sumEl) sumEl.textContent = `即將執行：${pending.summary || pending.action || "高風險動作"}`;
        if (rsnEl) rsnEl.textContent = `觸發原因：${pending.reason || "高風險操作"}`;
        document.getElementById("control-risk-confirm-dialog")?.classList.add("open");
        this.bridge.syncNow();
      }
    } else {
      this._updateControlBanner(false);
      document.getElementById("control-risk-confirm-dialog")?.classList.remove("open");
      this._setStatus("idle", "待機中");
      this._refreshShortTermHistory();
      if (msg) {
        if (st.resumable && (phase === "stopped" || phase === "ask_user" || phase === "error")) {
          this.showControlResumeToast(msg);
        } else {
          this.dismissControlResumeToast();
          this.showSpeechBubble(msg, emotion, "電腦操控", 9000);
          this.showToast(msg, phase === "done" ? "success" : phase === "error" ? "error" : "info", 4200);
        }
      }
      this.stage.setEmotion(phase === "done" ? "happy" : "neutral", { loop: false });
    }
  }

  async sendChat(message, includeScreenshot = false, confirmedVision = false, stagedScreenshotId = null, attachmentIds = []) {
    this.dismissControlResumeToast();
    if (this.isThinking) {
      const charName = this.persona?.name || "助理";
      this.showToast(`${charName} 正在思考上一句話，請等她說完再傳送喔！`, "info");
      return;
    }

    if (this.config?.system?.streaming_chat !== false) {
      await this.sendChatStreaming(message, includeScreenshot, confirmedVision, stagedScreenshotId, attachmentIds);
      return;
    }

    // Non-streaming fallback path
    clearTimeout(this._idleMotionTimer);
    this.audio.stopAll();
    this.isThinking = true;
    document.getElementById("btn-send").disabled = true;
    this._setStatus("thinking", includeScreenshot ? "觀察螢幕與思考中..." : (attachmentIds.length > 0 ? "閱讀檔案與思考中..." : "思考中..."));
    this.stage.setEmotion("thinking", { loop: true });

    try {
      const resp = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message,
          include_screenshot: includeScreenshot,
          confirmed_vision: confirmedVision,
          staged_screenshot_id: stagedScreenshotId,
          attachment_ids: attachmentIds,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data.detail || `請求失敗 (${resp.status})`);
      }

      if (data.requires_vision_confirmation) {
        this.pendingVisionConfirm = {
          message: data.pending_message,
          stagedScreenshotId: data.staged_screenshot_id || stagedScreenshotId,
        };
        document.getElementById("vision-confirm-text").textContent = data.notice;
        document.getElementById("vision-confirm-dialog").classList.add("open");
        this.stage.setEmotion("neutral");
        this._setStatus("idle", "待機中");
        this.bridge.syncNow();
        return;
      }

      if (data.user_message) this.recentMessages.push(data.user_message);
      if (data.assistant_message) this.recentMessages.push(data.assistant_message);
      this.renderHistory();

      const emotion = data.emotion || "neutral";
      const replyText = data.assistant_message?.content || "";
      const willSpeak = Boolean(!this.config?.tts?.muted && data.tts_segments && data.tts_segments.length > 0);
      const srcInfo = data.screenshot_meta
        ? `視覺 ${data.screenshot_meta.width}×${data.screenshot_meta.height}`
        : "";

      if (data.remembered_facts && data.remembered_facts.length > 0) {
        const charName = this.persona?.name || "助理";
        this.showToast(`${charName} 記住了：${data.remembered_facts[0].content}`, "success", 3600, "brain");
      }

      if (willSpeak) {
        this._setStatus("thinking", "合成語音中...");
        const timeoutMs = Math.max(30000, Math.min(60000, Number(this.config?.tts?.timeout_seconds || 25) * 1000));
        const synth = await this.audio.synthesizeAllBuffered(data.tts_segments, timeoutMs);
        const displayText = synth.timedOut ? `${replyText}（音檔超時）` : replyText;
        this.stage.setEmotion(emotion, {
          loop: false,
          resetEmotion: !synth.ok,
          onComplete: () => {
            if (!this.audio.isPlaying && !this.isThinking) this._scheduleIdleMotion();
          },
        });
        this.showSpeechBubble(displayText, emotion, srcInfo, 14000);
        if (synth.ok) {
          this.audio.playPreparedItems(synth.items, synth.sessionId);
        } else {
          if (!synth.timedOut && synth.reason && synth.reason !== "cancelled") {
            this.showToast(synth.reason, "error", 4200);
          }
          this.stage.setTextSpeaking(true, Math.min(2400, Math.max(900, replyText.length * 90)));
          this._setStatus("idle", "待機中");
          if (emotion === "neutral") this._scheduleIdleMotion();
        }
      } else {
        this.stage.setEmotion(emotion, {
          loop: false,
          resetEmotion: true,
          onComplete: () => {
            if (!this.audio.isPlaying && !this.isThinking) this._scheduleIdleMotion();
          },
        });
        this.showSpeechBubble(replyText, emotion, srcInfo, 14000);
        this._setStatus("idle", "待機中");
        if (emotion === "neutral") this._scheduleIdleMotion();
      }
      if (data.dance_id) {
        setTimeout(() => this.playDanceById(data.dance_id), willSpeak ? 1500 : 300);
      }
    } catch (err) {
      this.stage.setEmotion("impatient", {
        loop: false,
        resetEmotion: true,
        onComplete: () => this._scheduleIdleMotion(),
      });
      this.showToast(err.message || "網路或 AI 服務發生錯誤", "error", 5000);
      this._setStatus("idle", "待機中");
    } finally {
      this.isThinking = false;
      document.getElementById("btn-send").disabled = false;
    }
  }

  async checkApiBalance() {
    const btn = document.getElementById("btn-api-balance");
    if (btn?.classList.contains("loading")) return;
    btn?.classList.add("loading");
    this._setStatus("thinking", "查詢 API 額度中...");
    try {
      const resp = await fetch("/api/billing/balance");
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.detail || `查詢失敗 (${resp.status})`);
      const reply = data.reply_text || "無法取得額度資訊。";
      this.stage.setEmotion("confident", {
        loop: false,
        resetEmotion: true,
        onComplete: () => {
          if (!this.audio.isPlaying && !this.isThinking) this._scheduleIdleMotion();
        },
      });
      this.stage.setTextSpeaking(true, 1600);
      this.showSpeechBubble(reply, "confident", "API 餘額", 14000);
    } catch (err) {
      this.showToast(`API 額度查詢失敗：${err.message || err}`, "error", 4500);
    } finally {
      btn?.classList.remove("loading");
      if (!this.isThinking && !this.audio.isPlaying) {
        this._setStatus("idle", "待機中");
      }
    }
  }

  async sendChatStreaming(message, includeScreenshot = false, confirmedVision = false, stagedScreenshotId = null, attachmentIds = []) {
    clearTimeout(this._idleMotionTimer);
    this.audio.stopAll();
    this.isThinking = true;
    document.getElementById("btn-send").disabled = true;
    this._setStatus("thinking", includeScreenshot ? "觀察螢幕與串流思考中..." : (attachmentIds.length > 0 ? "閱讀檔案與思考中..." : "思考中..."));
    this.stage.setEmotion("thinking", { loop: true });

    const ttsMode = this.config?.tts?.mode || "off";
    const ttsCanSpeak =
      this.config?.tts?.enabled &&
      ttsMode !== "off" &&
      !this.config?.tts?.muted;

    let collectedSentences = [];
    let streamEmotion = "neutral";
    let streamedText = "";
    let donePayload = null;

    try {
      const resp = await fetch("/api/chat/stream", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message,
          include_screenshot: includeScreenshot,
          confirmed_vision: confirmedVision,
          staged_screenshot_id: stagedScreenshotId,
          attachment_ids: attachmentIds,
        }),
      });
      if (!resp.ok) {
        let detail = `請求失敗 (${resp.status})`;
        try {
          const j = await resp.json();
          if (j.detail) detail = j.detail;
        } catch (_) {}
        throw new Error(detail);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let sseBuf = "";

      const handleEvent = (evType, payload) => {
        if (evType === "confirm") {
          this.pendingVisionConfirm = {
            message: payload.pending_message,
            stagedScreenshotId: payload.staged_screenshot_id || stagedScreenshotId,
          };
          document.getElementById("vision-confirm-text").textContent = payload.notice;
          document.getElementById("vision-confirm-dialog").classList.add("open");
          this.stage.setEmotion("neutral");
          this._setStatus("idle", "待機中");
          this.bridge.syncNow();
        } else if (evType === "emotion") {
          streamEmotion = payload.emotion || "neutral";
          if (!ttsCanSpeak) {
            this.stage.setEmotion(streamEmotion, { loop: false, resetEmotion: false });
          }
        } else if (evType === "delta") {
          const chunk = payload.text || "";
          streamedText += chunk;
          // When TTS is OFF/muted, stream text immediately; when TTS is ON, hold bubble so text + full audio play together!
          if (!ttsCanSpeak) {
            this.showSpeechBubble(streamedText, streamEmotion, "串流回覆中…", 0);
            if (chunk && !this.audio.isPlaying) {
              this.stage.setTextSpeaking(true, 900);
            }
          }
        } else if (evType === "sentence") {
          if (ttsCanSpeak && payload.text) {
            collectedSentences.push(payload.text);
          }
        } else if (evType === "done") {
          donePayload = payload;
        } else if (evType === "error") {
          throw new Error(payload.detail || "AI 串流發生錯誤");
        }
      };

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        sseBuf += decoder.decode(value, { stream: true });
        let splitIdx;
        while ((splitIdx = sseBuf.indexOf("\n\n")) !== -1) {
          const block = sseBuf.slice(0, splitIdx);
          sseBuf = sseBuf.slice(splitIdx + 2);
          let evType = "message";
          let dataStr = "";
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith("event:")) evType = line.slice(6).trim();
            else if (line.startsWith("data:")) dataStr += line.slice(5).trim();
          }
          if (dataStr) {
            handleEvent(evType, JSON.parse(dataStr));
          }
        }
      }

      if (donePayload) {
        if (donePayload.user_message) this.recentMessages.push(donePayload.user_message);
        if (donePayload.assistant_message) this.recentMessages.push(donePayload.assistant_message);
        this.renderHistory();

        const finalEmotion = donePayload.emotion || streamEmotion;
        const finalText = donePayload.assistant_message?.content || streamedText;
        const srcInfo = donePayload.screenshot_meta
          ? `視覺 ${donePayload.screenshot_meta.width}×${donePayload.screenshot_meta.height}`
          : "";

        if (donePayload.remembered_facts && donePayload.remembered_facts.length > 0) {
          const charName = this.persona?.name || "助理";
          this.showToast(`${charName} 記住了：${donePayload.remembered_facts[0].content}`, "success", 3600, "brain");
        }

        const segsToSpeak = collectedSentences.length > 0 ? collectedSentences : (finalText ? [finalText] : []);
        if (ttsCanSpeak && segsToSpeak.length > 0) {
          this._setStatus("thinking", "合成語音中...");
          const timeoutMs = Math.max(30000, Math.min(60000, Number(this.config?.tts?.timeout_seconds || 25) * 1000));
          const synth = await this.audio.synthesizeAllBuffered(segsToSpeak, timeoutMs);
          const displayText = synth.timedOut ? `${finalText}（音檔超時）` : finalText;

          this.stage.setEmotion(finalEmotion, {
            loop: false,
            resetEmotion: !synth.ok,
            onComplete: () => {
              if (!this.audio.isPlaying && !this.isThinking) this._scheduleIdleMotion();
            },
          });
          // Reveal reply bubble & start pre-decoded audio at the exact same instant!
          this.showSpeechBubble(displayText, finalEmotion, srcInfo, 14000);
          if (synth.ok) {
            this.audio.playPreparedItems(synth.items, synth.sessionId);
          } else {
            if (!synth.timedOut && synth.reason && synth.reason !== "cancelled") {
              this.showToast(synth.reason, "error", 4200);
            }
            this.stage.setTextSpeaking(true, Math.min(2400, Math.max(900, finalText.length * 90)));
            this._setStatus("idle", "待機中");
          }
          if (donePayload.dance_id) {
            setTimeout(() => this.playDanceById(donePayload.dance_id), synth.ok ? 1500 : 300);
          }
        } else {
          this.stage.setTextSpeaking(false);
          if (finalEmotion !== streamEmotion || this.stage.currentMotionId === "thinking") {
            this.stage.setEmotion(finalEmotion, {
              loop: false,
              resetEmotion: true,
              onComplete: () => {
                if (!this.audio.isPlaying && !this.isThinking) this._scheduleIdleMotion();
              },
            });
          } else if (this.stage.currentMotionId === "idle") {
            this.stage.setEmotion("neutral");
            this._scheduleIdleMotion();
          } else if (this.stage._activeOneShot) {
            this.stage._activeOneShot.resetEmotion = true;
            this.stage._activeOneShot.onComplete = () => this._scheduleIdleMotion();
          }
          this.showSpeechBubble(finalText, finalEmotion, srcInfo, 14000);
          this._setStatus("idle", "待機中");
          if (donePayload.dance_id) {
            setTimeout(() => this.playDanceById(donePayload.dance_id), 300);
          }
        }
      }
    } catch (err) {
      this.audio.stopAll();
      this.stage.setEmotion("impatient", {
        loop: false,
        resetEmotion: true,
        onComplete: () => this._scheduleIdleMotion(),
      });
      this.showToast(err.message || "網路或 AI 服務發生錯誤", "error", 5000);
      this._setStatus("idle", "待機中");
    } finally {
      this.isThinking = false;
      document.getElementById("btn-send").disabled = false;
    }
  }

  _scheduleIdleVoice() {
    clearTimeout(this._idleVoiceTimer);
    if (!this.config?.character?.idle_voice_enabled || !this.idleVoices.length) return;
    const minS = Math.max(10, this.config.character.idle_voice_min_interval || 45);
    const maxS = Math.max(minS + 5, this.config.character.idle_voice_max_interval || 110);
    const delayMs = (minS + Math.random() * (maxS - minS)) * 1000;
    this._idleVoiceTimer = setTimeout(() => {
      this.triggerIdleVoice(false);
      this._scheduleIdleVoice();
    }, delayMs);
  }

  async triggerIdleVoice(manual = false) {
    if (!this.idleVoices.length) return;
    if (this.config?.tts?.muted) {
      if (manual) this.showToast("目前為靜音模式，請先取消靜音再播放語音。", "info");
      return;
    }
    if (!manual && (this.inGameMode || this.isThinking || this.audio.isPlaying || this.audio.isSpeakingTTS || this.voiceInput.isRecording)) {
      return;
    }
    if (manual) this.audio.stopAll();

    let idx = Math.floor(Math.random() * this.idleVoices.length);
    if (this.idleVoices.length > 1 && idx === this._lastIdleVoiceIdx) {
      idx = (idx + 1) % this.idleVoices.length;
    }
    this._lastIdleVoiceIdx = idx;
    const item = this.idleVoices[idx];
    const profile = _getVoiceProfile(item.text);
    const emotion = profile.motions[Math.floor(Math.random() * profile.motions.length)];

    clearTimeout(this._idleMotionTimer);
    this.stage.setEmotion(emotion, {
      loop: false,
      resetEmotion: false,
      onComplete: () => {
        if (!this.audio.isPlaying && !this.isThinking) {
          this.stage.setEmotion("neutral");
          this._scheduleIdleMotion();
        }
      },
    });
    this.showSpeechBubble(item.text, emotion, "待機語音", 9000);
    await this.audio.playIdleVoiceUrl(item.url, "待機語音", manual);
  }

  _scheduleIdleMotion() {
    clearTimeout(this._idleMotionTimer);
    if (!this.config?.character?.idle_motion_enabled) return;
    const intervalMs = Math.max(8, this.config.character.idle_motion_interval || 24) * 1000;
    this._idleMotionTimer = setTimeout(() => {
      const settingsOpen = document.getElementById("settings-modal")?.classList.contains("open");
      if (
        this.inGameMode ||
        this.isThinking ||
        this.audio.isPlaying ||
        this.voiceInput.isRecording ||
        settingsOpen
      ) {
        this._scheduleIdleMotion();
        return;
      }
      const allowed = (this.config?.character?.allowed_idle_motions || []).filter((id) => id !== "idle");
      if (!allowed.length) {
        this._scheduleIdleMotion();
        return;
      }
      // Avoid repeating the exact same idle action twice in a row when multiple choices exist
      const pool = allowed.length > 1 ? allowed.filter((id) => id !== this._lastIdleMotionId) : allowed;
      const pick = pool[Math.floor(Math.random() * pool.length)];
      this._lastIdleMotionId = pick;

      // Play the picked idle action ONCE, smoothly return to idle.vmd, and ONLY THEN restart the countdown!
      const started = this.stage.playMotion(
        pick,
        0.55,
        true,
        () => {
          this._scheduleIdleMotion();
        },
        { resetEmotion: true }
      );
      if (!started) {
        this._scheduleIdleMotion();
      }
    }, intervalMs);
  }
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

const app = new HanserApp();
window.__hanserApp = app;
app.init();
