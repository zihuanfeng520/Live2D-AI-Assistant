/**
 * Settings, Persona, Memory Manager, and Edition/Model Manager Modal UI.
 */
import { icon } from "/js/icons.js";
import { applyI18n, getLanguage, renderLanguagePickerHtml, setTranslatedText } from "/js/i18n.js";
import { BUNDLED_BACKGROUNDS, BG_TINT_PRESETS } from "/js/background_manager.js";

export class SettingsUI {
  constructor(app) {
    this.app = app;
    this.modal = document.getElementById("settings-modal");
    this.tabsEl = document.getElementById("settings-tabs");
    this.bodyEl = document.getElementById("settings-body");
    this.editionBadge = document.getElementById("settings-edition-badge");

    this.activeTab = "ai";
    this.draftConfig = null;
    this.draftSecrets = {};
    this.memoryData = null;
    this.modelsData = null;
    this.sovitsStatus = null;
    this.characterCards = [];
    this.dances = [];
    this.watchStatus = null;
    this.editingCardId = null;
    this.memorySearchResults = null;
    this.memorySearchQuery = "";

    this._bindEvents();
  }

  _bindEvents() {
    document.getElementById("btn-close-settings").addEventListener("click", () => this.close());
    document.getElementById("btn-close-settings-pane")?.addEventListener("click", () => this.close());
    document.getElementById("btn-save-settings").addEventListener("click", () => this.save());
    document.getElementById("btn-reload-settings").addEventListener("click", () => this.reload());

    this.modal.addEventListener("click", (e) => {
      if (e.target === this.modal) this.close();
    });

    this.tabsEl.addEventListener("click", (e) => {
      const btn = e.target.closest(".tab-btn");
      if (!btn) return;
      this.activeTab = btn.dataset.tab;
      this.tabsEl.querySelectorAll(".tab-btn").forEach((b) => {
        b.classList.toggle("active", b === btn);
      });
      this.renderTab();
    });
  }

  _buildResolutionSelectOptions(currentVal) {
    const disp = this._displayInfo || {
      native_width: 1920,
      native_height: 1080,
      aspect_label: "16:9",
      presets: [
        { width: 1920, height: 1080, label: "1920×1080 (16:9・原生 100%・最清晰)" },
        { width: 1600, height: 900, label: "1600×900 (16:9・83%・同比例縮放)" },
        { width: 1280, height: 720, label: "1280×720 (16:9・67%・省流極速)" },
      ],
    };
    const nativeW = Number(disp.native_width || 1920);
    const nativeH = Number(disp.native_height || 1080);
    const aspectLabel = disp.aspect_label || "16:9";
    const clampedW = Math.min(nativeW, Math.max(640, Number(currentVal || disp.recommended_width || nativeW)));
    const clampedH = Math.max(360, Math.round((clampedW * nativeH) / nativeW));
    const presets = Array.isArray(disp.presets) && disp.presets.length ? disp.presets : [];
    const options = presets.map((p) => ({ value: String(p.width), label: p.label }));
    options.push({
      value: "__custom__",
      label: `自訂解析度（鎖定原生 ${aspectLabel} 比例・上限 ${nativeW}×${nativeH}）`,
    });
    const isPreset = presets.some((p) => Number(p.width) === clampedW);
    const selected = isPreset ? String(clampedW) : "__custom__";
    return {
      options,
      selected,
      isCustom: !isPreset,
      width: clampedW,
      height: clampedH,
      nativeW,
      nativeH,
      aspectLabel,
      nativeText: `${nativeW}×${nativeH}`,
    };
  }

  _renderAspectResolutionControl(bindPath, currentVal) {
    const r = this._buildResolutionSelectOptions(currentVal);
    const minH = Math.max(360, Math.round((640 * r.nativeH) / r.nativeW));
    return `
      ${this._customSelect(bindPath, r.selected, r.options)}
      <div class="res-custom-row ${r.isCustom ? "" : "hidden"}"
           data-res-custom-for="${bindPath}"
           data-native-w="${r.nativeW}"
           data-native-h="${r.nativeH}">
        <input type="number" class="res-custom-w" min="640" max="${r.nativeW}" step="1" value="${r.width}" aria-label="自訂寬度" />
        <span class="res-custom-x">×</span>
        <input type="number" class="res-custom-h" min="${minH}" max="${r.nativeH}" step="1" value="${r.height}" aria-label="自訂高度" />
        <span class="pill-badge">鎖定 ${r.aspectLabel}・上限 ${r.nativeText}</span>
      </div>
    `;
  }

  async _ensureDisplayInfoLoaded() {
    if (this._displayInfo) return this._displayInfo;
    try {
      const resp = await fetch("/api/system/display-info");
      if (resp.ok) {
        this._displayInfo = await resp.json();
        return this._displayInfo;
      }
    } catch {}
    return null;
  }

  async open(tab = null) {
    if (tab) {
      this.activeTab = tab;
      this.tabsEl.querySelectorAll(".tab-btn").forEach((b) => {
        b.classList.toggle("active", b.dataset.tab === tab);
      });
    }
    this.draftConfig = structuredClone(this.app.config);
    this.draftSecrets = {};
    this.modal.classList.add("open");
    // Pause background WebGL redraws while Settings covers the viewport to completely
    // prevent Chromium/QtWebEngine DWM compositor flicker and save GPU power.
    this.app.stage.setRenderPaused(true);
    this.app.bridge.syncNow();
    await Promise.all([this._refreshAuxData(), this._ensureDisplayInfoLoaded()]);
    this.renderTab();
  }

  close() {
    this.modal.classList.remove("open");
    this.app.applyUiTheme(this.app.config?.system?.ui_theme || "apple_auto", false);
    this.app.stage.setRenderPaused(false);
    this.app.bridge.syncNow();
  }

  async _refreshAuxData() {
    const editionLabels = {
      "desktop-text": "桌面文字版",
      "cloud-voice": "雲端極速語音版",
      "remote-voice": "自建節點語音版",
      "full-local": "完整離線本機版",
      "custom": "自訂版",
    };
    const edLabel = editionLabels[this.draftConfig.edition] || this.draftConfig.edition;
    setTranslatedText(this.editionBadge, edLabel);
    const sbEd = document.getElementById("settings-sidebar-edition");
    if (sbEd) setTranslatedText(sbEd, edLabel);

    try {
      const [memRes, modRes, secRes, sovRes, charRes, danceRes, watchRes] = await Promise.all([
        fetch("/api/memory").then((r) => r.json()),
        fetch("/api/models").then((r) => r.json()),
        fetch("/api/secrets").then((r) => r.json()),
        fetch("/api/sovits/status").then((r) => r.json()).catch(() => null),
        fetch("/api/characters").then((r) => r.json()).catch(() => ({ cards: [] })),
        fetch("/api/dances").then((r) => r.json()).catch(() => ({ dances: [] })),
        fetch("/api/vision/watch/status").then((r) => r.json()).catch(() => null),
      ]);
      this.memoryData = memRes;
      this.modelsData = modRes;
      this.sovitsStatus = sovRes;
      this.characterCards = charRes.cards || [];
      this.dances = danceRes.dances || [];
      this.watchStatus = watchRes;
      this.app.characterCards = this.characterCards;
      this.app.dances = this.dances;
      this.app.secrets = secRes.secrets || {};
    } catch (err) {
      this.app.showToast(`載入輔助設定失敗：${err.message}`, "error");
    }
  }

  onSovitsDownloadProgress(stateDict) {
    if (!this.sovitsStatus) return;
    this.sovitsStatus.download_state = stateDict;
    const bar = document.getElementById("sovits-progress-fill");
    const txt = document.getElementById("sovits-progress-text");
    if (bar && typeof stateDict.progress === "number") {
      bar.style.width = `${Math.max(0, Math.min(100, stateDict.progress))}%`;
    }
    if (txt && stateDict.detail) {
      txt.textContent = stateDict.detail;
    }
    if (stateDict.status === "done" || stateDict.status === "error" || stateDict.status === "cancelled") {
      this._refreshAuxData().then(() => {
        if (this.activeTab === "models") this.renderTab();
      });
    }
  }

  async reload() {
    try {
      const res = await fetch("/api/config/reload", { method: "POST" }).then((r) => r.json());
      this.app.applyConfig(res.config);
      this.draftConfig = structuredClone(res.config);
      await this._refreshAuxData();
      this.renderTab();
      this.app.showToast("已重新載入設定檔", "info");
    } catch (err) {
      this.app.showToast(`重新載入失敗：${err.message}`, "error");
    }
  }

  async save() {
    try {
      const cfgResp = await fetch("/api/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(this.draftConfig),
      });
      const cfgData = await cfgResp.json();
      if (!cfgResp.ok) throw new Error(cfgData.detail || "設定驗證失敗");

      // Save any non-empty modified encrypted secrets via Windows DPAPI ("留空不變更")
      const nonEmptySecrets = {};
      for (const [k, v] of Object.entries(this.draftSecrets)) {
        if (typeof v === "string" && v.trim() !== "") {
          nonEmptySecrets[k] = v.trim();
        }
      }
      if (Object.keys(nonEmptySecrets).length > 0) {
        const secResp = await fetch("/api/secrets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(nonEmptySecrets),
        });
        const secData = await secResp.json();
        if (secResp.ok) {
          this.app.secrets = secData.secrets || {};
          this.draftSecrets = {};
        }
      }

      // Save persona if on memory tab & edited
      if (this.memoryData && this.memoryData.persona) {
        const pResp = await fetch("/api/memory/persona", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(this.memoryData.persona),
        });
        if (pResp.ok) {
          this.app.persona = structuredClone(this.memoryData.persona);
          this.app._syncPersonaLabels();
        }
      }

      this.app.applyConfig(cfgData.config, cfgData.provider_summary);
      this.app.showToast("設定已儲存並套用！", "success");
      this.close();
    } catch (err) {
      this.app.showToast(`儲存失敗：${err.message}`, "error");
    }
  }

  renderTab() {
    if (!this.draftConfig) return;
    const tabTitles = {
      ai: "AI 與視覺",
      voice: "語音與克隆",
      character: "角色與動作",
      window: "視窗與系統",
      memory: "人設與記憶",
      models: "版本與模型",
    };
    const paneTitle = document.getElementById("settings-pane-title");
    if (paneTitle) setTranslatedText(paneTitle, tabTitles[this.activeTab] || "設定中心");
    if (this.activeTab === "ai") this._renderAiTab();
    else if (this.activeTab === "voice") this._renderVoiceTab();
    else if (this.activeTab === "character") this._renderCharacterTab();
    else if (this.activeTab === "window") this._renderWindowTab();
    else if (this.activeTab === "memory") this._renderMemoryTab();
    else if (this.activeTab === "models") this._renderModelsTab();
    applyI18n(this.bodyEl);
  }

  _toggleRow(bindPath, checked, title, desc = "") {
    return `
      <label class="toggle-row">
        <span class="toggle-copy">
          <span class="toggle-title">${title}</span>
          ${desc ? `<span class="toggle-desc">${desc}</span>` : ""}
        </span>
        <span class="switch">
          <input type="checkbox" ${checked ? "checked" : ""} data-bind-bool="${bindPath}" />
          <span class="switch-track"></span>
        </span>
      </label>
    `;
  }

  _secBadge(key) {
    const info = (this.app.secrets || {})[key];
    if (info && info.configured) {
      return `<span class="pill-badge accent">已加密儲存 (${info.preview})</span>`;
    }
    return `<span class="pill-badge">未設定</span>`;
  }

  _customSelect(bindPath, currentValue, options) {
    const active = options.find((o) => String(o.value) === String(currentValue)) || options[0] || { value: "", label: "" };
    return `
      <div class="cselect" data-cselect="${bindPath}">
        <button type="button" class="cselect-btn">
          <span class="cselect-label">${_esc(active.label)}</span>
          <span class="cselect-arrow"><svg class="ui-icon" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg></span>
        </button>
        <div class="cselect-menu">
          ${options
            .map(
              (o) => `
            <div class="cselect-opt ${String(o.value) === String(currentValue) ? "selected" : ""}" data-value="${_esc(o.value)}">
              ${_esc(o.label)}
            </div>`
            )
            .join("")}
        </div>
      </div>
    `;
  }

  _renderAiProviderBox(c) {
    const p = c.ai.provider || "gemini";
    if (p === "gemini") {
      return `
        <div class="provider-box">
          <div class="provider-box-head">
            <div class="icon-heading">
              ${icon("sparkles", 14)}<strong>Google Gemini 設定</strong>
              <span class="pill-badge accent">支援 F2 截圖視覺</span>
            </div>
            <div class="provider-links">
              <button type="button" class="btn-link" data-open-url="https://aistudio.google.com/apikey">${icon("external-link", 12)}取得 Gemini API Key</button>
            </div>
          </div>
          <div class="form-grid">
            <div class="field">
              <label>模型名稱（推薦：gemini-3.8-flash / gemini-4-hydrogen）</label>
              <input type="text" value="${_esc(c.ai.gemini_model)}" placeholder="gemini-3.8-flash" data-bind="ai.gemini_model" />
            </div>
            <div class="field">
              <label>Gemini API Key ${this._secBadge("gemini_api_key")}</label>
              <input type="password" placeholder="輸入新金鑰以更新（留空不變更）" data-secret="gemini_api_key" />
            </div>
          </div>
        </div>
      `;
    }
    if (p === "nvidia") {
      const nvFallbacks = Array.isArray(c.ai.nvidia_fallback_models)
        ? c.ai.nvidia_fallback_models.join(", ")
        : "nvidia/nemotron-3.5-super-vl-120b-a12b, qwen/qwen4-35b-a3b";
      return `
        <div class="provider-box">
          <div class="provider-box-head">
            <div class="icon-heading">
              ${icon("cpu", 14)}<strong>NVIDIA NIM 設定</strong>
              <span class="pill-badge accent">多模型輪替・免費開發者額度</span>
            </div>
            <div class="provider-links">
              <button type="button" class="btn-link" data-open-url="https://build.nvidia.com/explore/discover">${icon("external-link", 12)}前往 NVIDIA Build</button>
            </div>
          </div>
          <div class="chip-group" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:10px;">
            <button type="button" class="btn-secondary mini-btn" data-nvidia-model="nvidia/nemotron-3-nano-omni-30b-a3b-reasoning">Nemotron 3 Nano Omni（推薦）</button>
            <button type="button" class="btn-secondary mini-btn" data-nvidia-model="nvidia/nemotron-3.5-super-vl-120b-a12b">Nemotron 3.5 Super VL 120B</button>
            <button type="button" class="btn-secondary mini-btn" data-nvidia-model="qwen/qwen4-35b-a3b">Qwen 4 35B</button>
            <button type="button" class="btn-secondary mini-btn" data-nvidia-model="z-ai/glm-5.3-flash">GLM 5.3 Flash</button>
          </div>
          <div class="form-grid">
            <div class="field">
              <label>預設模型名稱</label>
              <input type="text" id="inp-nvidia-model" value="${_esc(c.ai.nvidia_model || "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning")}" placeholder="nvidia/nemotron-3-nano-omni-30b-a3b-reasoning" data-bind="ai.nvidia_model" />
            </div>
            <div class="field">
              <label>NVIDIA API Key ${this._secBadge("nvidia_api_key")}</label>
              <input type="password" placeholder="輸入 nvapi-... 金鑰（留空不變更）" data-secret="nvidia_api_key" />
            </div>
            <div class="field" style="grid-column: 1 / -1;">
              <label>同帳號備用模型（以逗號分隔，主模型異常時依序切換）</label>
              <input type="text" id="inp-nvidia-fallbacks" value="${_esc(nvFallbacks)}" placeholder="nvidia/nemotron-3.5-super-vl-120b-a12b, qwen/qwen4-35b-a3b" />
            </div>
            <div class="field" style="grid-column: 1 / -1;">
              <label>API 位址 (Base URL)</label>
              <input type="text" value="${_esc(c.ai.nvidia_base_url || "https://integrate.api.nvidia.com/v1")}" placeholder="https://integrate.api.nvidia.com/v1" data-bind="ai.nvidia_base_url" />
            </div>
          </div>
        </div>
      `;
    }
    if (p === "deepseek") {
      return `
        <div class="provider-box">
          <div class="provider-box-head">
            <div class="icon-heading">
              ${icon("bot", 14)}<strong>DeepSeek 設定</strong>
              <span class="pill-badge accent">大陸直連・支援截圖視覺</span>
            </div>
            <div class="provider-links">
              <button type="button" class="btn-link" data-open-url="https://platform.deepseek.com/api_keys">${icon("external-link", 12)}前往 DeepSeek 平台</button>
            </div>
          </div>
          <div class="form-grid">
            <div class="field">
              <label>模型名稱（支援多模態看圖：deepseek-flash / deepseek-v4-pro）</label>
              <input type="text" value="${_esc(c.ai.deepseek_model)}" placeholder="deepseek-flash" data-bind="ai.deepseek_model" />
            </div>
            <div class="field">
              <label>DeepSeek API Key ${this._secBadge("deepseek_api_key")}</label>
              <input type="password" placeholder="輸入新金鑰以更新（留空不變更）" data-secret="deepseek_api_key" />
            </div>
          </div>
        </div>
      `;
    }
    if (p === "openai") {
      return `
        <div class="provider-box">
          <div class="provider-box-head">
            <div class="icon-heading">
              ${icon("bot", 14)}<strong>OpenAI 設定</strong>
              <span class="pill-badge accent">支援截圖視覺</span>
            </div>
            <div class="provider-links">
              <button type="button" class="btn-link" data-open-url="https://platform.openai.com/api-keys">${icon("external-link", 12)}前往 OpenAI 平台</button>
            </div>
          </div>
          <div class="form-grid">
            <div class="field">
              <label>模型名稱（推薦：gpt-6-luna / gpt-6.2-sol / gpt-6.3-astra）</label>
              <input type="text" value="${_esc(c.ai.openai_model)}" placeholder="gpt-6-luna" data-bind="ai.openai_model" />
            </div>
            <div class="field">
              <label>OpenAI API Key ${this._secBadge("openai_api_key")}</label>
              <input type="password" placeholder="輸入新金鑰以更新（留空不變更）" data-secret="openai_api_key" />
            </div>
          </div>
        </div>
      `;
    }
    if (p === "local_llm") {
      return `
        <div class="provider-box">
          <div class="provider-box-head">
            <div class="icon-heading">
              ${icon("laptop", 14)}<strong>本機離線 LLM 設定（Ollama / LM Studio）</strong>
              <span class="pill-badge accent">完全免費・免金鑰・100% 離線隱私</span>
            </div>
            <div class="provider-links">
              <button type="button" class="btn-link" id="btn-scan-local-llm">${icon("refresh-cw", 12)}掃描本機模型</button>
              <button type="button" class="btn-link" data-open-url="https://ollama.com/download">${icon("external-link", 12)}下載 Ollama</button>
            </div>
          </div>
          <div class="preset-btn-group" style="margin-bottom:10px;">
            <button type="button" class="btn-secondary mini-btn" data-local-preset="http://127.0.0.1:11434/v1">Ollama (11434)</button>
            <button type="button" class="btn-secondary mini-btn" data-local-preset="http://127.0.0.1:1234/v1">LM Studio (1234)</button>
            <button type="button" class="btn-secondary mini-btn" data-local-preset="http://127.0.0.1:8080/v1">llama.cpp (8080)</button>
            <button type="button" class="btn-secondary mini-btn" data-local-preset="http://127.0.0.1:8000/v1">vLLM (8000)</button>
          </div>
          <div class="form-grid">
            <div class="field" style="grid-column: 1 / -1;">
              <label>本機 API 位址 (OpenAI 相容 Base URL)</label>
              <input type="text" id="inp-local-llm-url" value="${_esc(c.ai.local_llm_base_url || "http://127.0.0.1:11434/v1")}" placeholder="http://127.0.0.1:11434/v1" data-bind="ai.local_llm_base_url" />
            </div>
            <div class="field">
              <label>本機模型名稱（例：qwen2.5:7b / llama3.2 / gemma3）</label>
              <input type="text" id="inp-local-llm-model" value="${_esc(c.ai.local_llm_model || "qwen2.5:7b")}" placeholder="qwen2.5:7b" data-bind="ai.local_llm_model" />
            </div>
            <div class="field">
              <label>API Key（選填）${this._secBadge("local_llm_api_key")}</label>
              <input type="password" placeholder="本機模型可留空免填" data-secret="local_llm_api_key" />
            </div>
          </div>
          <div id="local-llm-models-row" class="chip-group" style="margin-top:8px;"></div>
        </div>
      `;
    }
    return `
      <div class="provider-box">
        <div class="provider-box-head">
          <div class="icon-heading">
            ${icon("server", 14)}<strong>自訂 OpenAI 相容端點 (OpenRouter / 矽基流動 / 代理)</strong>
          </div>
        </div>
        <div class="form-grid">
          <div class="field" style="grid-column: 1 / -1;">
            <label>API 位址 (Base URL)</label>
            <input type="text" value="${_esc(c.ai.custom_base_url)}" data-bind="ai.custom_base_url" />
          </div>
          <div class="field">
            <label>模型名稱</label>
            <input type="text" value="${_esc(c.ai.custom_model)}" data-bind="ai.custom_model" />
          </div>
          <div class="field">
            <label>API Key ${this._secBadge("custom_api_key")}</label>
            <input type="password" placeholder="選填（本機 Ollama 可留空）" data-secret="custom_api_key" />
          </div>
        </div>
      </div>
    `;
  }

  _renderAiFailoverBox(c) {
    const primary = c.ai.provider || "gemini";
    const enabled = Boolean(c.ai.fallback_enabled);
    const metaMap = {
      nvidia: { label: "NVIDIA NIM", secret: "nvidia_api_key" },
      deepseek: { label: "DeepSeek", secret: "deepseek_api_key" },
      gemini: { label: "Google Gemini", secret: "gemini_api_key" },
      openai: { label: "OpenAI", secret: "openai_api_key" },
      local_llm: { label: "本機離線 LLM", secret: "" },
      custom: { label: "自訂端點", secret: "custom_api_key" },
    };
    const allOrder = ["nvidia", "deepseek", "gemini", "openai", "local_llm", "custom"];
    const activeList = (Array.isArray(c.ai.fallback_providers) ? c.ai.fallback_providers : ["deepseek"]).filter(
      (id) => id !== primary && metaMap[id]
    );
    const inactiveList = allOrder.filter((id) => id !== primary && !activeList.includes(id));

    const chainText = [
      `主：${metaMap[primary]?.label || primary}`,
      ...activeList.map((id, i) => `備援 ${i + 1}：${metaMap[id]?.label || id}`),
    ].join(" → ");

    const renderRow = (id, idxInActive) => {
      const m = metaMap[id];
      const isSelected = idxInActive >= 0;
      const badge = m.secret ? this._secBadge(m.secret) : `<span class="pill-badge accent">免金鑰</span>`;
      return `
        <div class="resource-row" style="padding:8px 10px;">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;flex:1;min-width:0;">
            <input type="checkbox" data-fallback-toggle="${id}" ${isSelected ? "checked" : ""} />
            <span class="resource-title" style="margin:0;">${_esc(m.label)}</span>
            ${badge}
          </label>
          ${
            isSelected
              ? `<div style="display:flex;gap:4px;">
                  <button type="button" class="btn-secondary mini-btn" data-fallback-move="${id}" data-dir="-1" ${idxInActive === 0 ? "disabled" : ""}>上移</button>
                  <button type="button" class="btn-secondary mini-btn" data-fallback-move="${id}" data-dir="1" ${idxInActive === activeList.length - 1 ? "disabled" : ""}>下移</button>
                </div>`
              : ""
          }
        </div>
      `;
    };

    return `
      <div class="provider-box" style="margin-top:10px;">
        <div class="provider-box-head">
          <div class="icon-heading">
            ${icon("refresh-cw", 14)}<strong>一般對話：多家 API 混用與自動備援順序</strong>
          </div>
          <span class="pill-badge ${enabled ? "accent" : ""}">${enabled ? "自動備援開啟" : "僅用主服務"}</span>
        </div>
        <div class="toggle-list" style="margin-bottom:8px;">
          ${this._toggleRow(
            "ai.fallback_enabled",
            enabled,
            "啟用一般對話自動備援切換",
            "主服務遇到超時、額度不足、503 或暫不支援看圖時，自動依序切換至已勾選的備援服務"
          )}
        </div>
        <div class="resource-desc" style="margin-bottom:8px;">目前一般對話順序：<strong>${_esc(chainText)}</strong></div>
        <div style="display:flex;flex-direction:column;gap:6px;opacity:${enabled ? "1" : "0.55"};">
          ${activeList.map((id, i) => renderRow(id, i)).join("")}
          ${inactiveList.map((id) => renderRow(id, -1)).join("")}
        </div>
      </div>
    `;
  }

  _renderControlAiFailoverBox(c) {
    const primary = c.ai.control_provider || "deepseek";
    const enabled = c.ai.control_fallback_enabled !== false;
    const metaMap = {
      deepseek: { label: "DeepSeek（預設推薦・看圖穩定）", short: "DeepSeek", secret: "deepseek_api_key" },
      gemini: { label: "Google Gemini（免費額度・看圖強）", short: "Google Gemini", secret: "gemini_api_key" },
      openai: { label: "OpenAI（GPT-6 看圖精準）", short: "OpenAI", secret: "openai_api_key" },
      nvidia: { label: "NVIDIA NIM（純文字／元件樹佳）", short: "NVIDIA NIM", secret: "nvidia_api_key" },
      local_llm: { label: "本機離線 LLM", short: "本機離線 LLM", secret: "" },
      custom: { label: "自訂端點", short: "自訂端點", secret: "custom_api_key" },
    };
    const allOrder = ["deepseek", "gemini", "openai", "nvidia", "local_llm", "custom"];
    const activeList = (
      Array.isArray(c.ai.control_fallback_providers) ? c.ai.control_fallback_providers : ["gemini", "openai", "nvidia"]
    ).filter((id) => id !== primary && metaMap[id]);
    const inactiveList = allOrder.filter((id) => id !== primary && !activeList.includes(id));

    const chainText = [
      `主：${metaMap[primary]?.short || primary}`,
      ...activeList.map((id, i) => `備援 ${i + 1}：${metaMap[id]?.short || id}`),
    ].join(" → ");

    const renderRow = (id, idxInActive) => {
      const m = metaMap[id];
      const isSelected = idxInActive >= 0;
      const badge = m.secret ? this._secBadge(m.secret) : `<span class="pill-badge accent">免金鑰</span>`;
      return `
        <div class="resource-row" style="padding:8px 10px;">
          <label style="display:flex;align-items:center;gap:8px;cursor:pointer;flex:1;min-width:0;">
            <input type="checkbox" data-ctrl-fallback-toggle="${id}" ${isSelected ? "checked" : ""} />
            <span class="resource-title" style="margin:0;">${_esc(m.short)}</span>
            ${badge}
          </label>
          ${
            isSelected
              ? `<div style="display:flex;gap:4px;">
                  <button type="button" class="btn-secondary mini-btn" data-ctrl-fallback-move="${id}" data-dir="-1" ${idxInActive === 0 ? "disabled" : ""}>上移</button>
                  <button type="button" class="btn-secondary mini-btn" data-ctrl-fallback-move="${id}" data-dir="1" ${idxInActive === activeList.length - 1 ? "disabled" : ""}>下移</button>
                </div>`
              : ""
          }
        </div>
      `;
    };

    return `
      <div class="provider-box" style="margin-top:10px;">
        <div class="provider-box-head">
          <div class="icon-heading">
            ${icon("mouse-pointer-click", 14)}<strong>AI 電腦操控 (Computer Use) 獨立指定模型順序</strong>
          </div>
          <span class="pill-badge accent">與一般對話分開</span>
        </div>
        <div class="form-grid" style="margin-bottom:8px;">
          <div class="field" style="grid-column: 1 / -1;">
            <label>Computer Use 首選 AI 服務（預設 DeepSeek，原生支援看圖與精準 JSON 工具規劃）</label>
            ${this._customSelect("ai.control_provider", primary, [
              { value: "deepseek", label: "DeepSeek（預設推薦・看圖穩定）" },
              { value: "gemini", label: "Google Gemini（免費額度・看圖強）" },
              { value: "openai", label: "OpenAI（GPT-6 看圖精準）" },
              { value: "nvidia", label: "NVIDIA NIM（純文字／元件樹佳）" },
              { value: "local_llm", label: "本機離線 LLM（Ollama / LM Studio）" },
              { value: "custom", label: "自訂 OpenAI 相容端點" },
            ])}
          </div>
        </div>
        <div class="toggle-list" style="margin-bottom:8px;">
          ${this._toggleRow(
            "ai.control_fallback_enabled",
            enabled,
            "啟用 Computer Use 自動備援切換",
            "首選控機模型異常、超時或未填金鑰時，自動依序切換至下列備援服務"
          )}
        </div>
        <div class="resource-desc" style="margin-bottom:8px;">目前控機順序：<strong>${_esc(chainText)}</strong></div>
        <div style="display:flex;flex-direction:column;gap:6px;opacity:${enabled ? "1" : "0.55"};">
          ${activeList.map((id, i) => renderRow(id, i)).join("")}
          ${inactiveList.map((id) => renderRow(id, -1)).join("")}
        </div>
      </div>
    `;
  }

  _renderAiTab() {
    const c = this.draftConfig;
    this.bodyEl.innerHTML = `
      <div class="section-card">
        <h4 class="icon-heading">${icon("bot", 15)}AI 對話服務與模型</h4>
        <div class="form-grid">
          <div class="field">
            <label>AI 服務提供者</label>
            ${this._customSelect("ai.provider", c.ai.provider, [
              { value: "gemini", label: "Google Gemini（推薦，免費額度・支援截圖視覺）" },
              { value: "nvidia", label: "NVIDIA NIM（開發者免費額度・支援多模型輪替）" },
              { value: "deepseek", label: "DeepSeek（大陸直連，中文流暢）" },
              { value: "openai", label: "OpenAI（支援截圖視覺）" },
              { value: "local_llm", label: "本機離線 LLM（Ollama / LM Studio・免費免金鑰）" },
              { value: "custom", label: "自訂 OpenAI 相容端點 (OpenRouter / 代理)" },
            ])}
          </div>
          <div class="field">
            <label>創意溫度 (Temperature: <span id="lbl-temp">${c.ai.temperature}</span>)</label>
            <input type="range" min="0" max="1.6" step="0.05" value="${c.ai.temperature}" data-bind-num="ai.temperature" data-label="lbl-temp" />
          </div>
        </div>
        ${this._renderAiProviderBox(c)}
        ${this._renderAiFailoverBox(c)}
        ${this._renderControlAiFailoverBox(c)}
        <div class="toggle-list">
          ${this._toggleRow(
            "system.streaming_chat",
            c.system?.streaming_chat !== false,
            "串流回覆與首句秒發語音",
            "AI 邊生成文字邊逐句朗讀，顯著降低等待延遲"
          )}
        </div>
      </div>

      <div class="section-card">
        <h4 class="icon-heading">${icon("scan-eye", 15)}螢幕截圖視覺分析 (F2 / +截圖)</h4>
        <div class="toggle-list">
          ${this._toggleRow(
            "vision.enabled",
            c.vision.enabled,
            "啟用螢幕截圖視覺分析",
            "截圖僅於記憶體即時縮放傳送，絕不寫入硬碟或日誌"
          )}
          ${this._toggleRow(
            "vision.confirm_before_send",
            c.vision.confirm_before_send,
            "傳送截圖前跳出確認視窗",
            "每次送出影像前明確提示將傳送至哪個 AI 服務"
          )}
        </div>
        <div class="form-grid">
          <div class="field" style="grid-column: 1 / -1;">
            <label>輸入框旁「附帶截圖」按鈕的擷取時機</label>
            ${this._customSelect("vision.capture_timing", c.vision.capture_timing || "on_click", [
              { value: "on_click", label: "按下相機鈕瞬間立刻定格截圖並預覽縮圖（預設推薦・看影片／打遊戲不漏畫面）" },
              { value: "on_send", label: "按下「傳送」的瞬間才即時擷取當時螢幕畫面" },
            ])}
          </div>
          <div class="field" style="grid-column: 1 / -1;">
            <label>視覺畫面記憶（記住最近幾張圖片供追問與前後對比・僅存於記憶體）</label>
            ${this._customSelect("vision.recent_image_memory_count", String(c.vision.recent_image_memory_count ?? 0), [
              { value: "0", label: "關閉（僅送當次畫面，最省 Token・預設）" },
              { value: "1", label: "記住最近 1 張畫面（適合前後畫面對比與追問細節）" },
              { value: "2", label: "記住最近 2 張畫面（適合連續追番／對局過程）" },
              { value: "3", label: "記住最近 3 張畫面（完整視覺脈絡，會略增圖片 Token）" },
            ])}
            <div class="resource-desc" style="margin-top:4px;">開啟後圖片僅暫存於記憶體、絕不寫入硬碟；清除短期記憶或關閉程式會立即清空。</div>
          </div>
          <div class="field">
            <label>截圖解析度（僅依原生 ${this._buildResolutionSelectOptions(c.vision.max_width).aspectLabel} 同比例向下調整）</label>
            ${this._renderAspectResolutionControl("vision.max_width", c.vision.max_width)}
          </div>
          <div class="field">
            <label>JPEG 壓縮品質 (30~95)</label>
            <input type="number" min="30" max="95" value="${c.vision.jpeg_quality}" data-bind-int="vision.jpeg_quality" />
          </div>
        </div>
        <div class="field">
          <label>按下 F2 的預設提問提示詞</label>
          <input type="text" value="${_esc(c.vision.default_f2_prompt)}" data-bind="vision.default_f2_prompt" />
        </div>
      </div>

      <div class="section-card">
        <h4>
          <span class="icon-heading">${icon("sparkles", 15)}陪看 ／ 陪玩主動螢幕反應模式</span>
          <button type="button" id="btn-watch-check-now" class="btn-secondary btn-with-icon">${icon("scan-eye", 13)}立即觀察一次螢幕</button>
        </h4>
        <div class="toggle-list">
          ${this._toggleRow(
            "vision.watch_mode_enabled",
            Boolean(c.vision.watch_mode_enabled),
            "啟用主動陪看／陪玩陪伴（預設關閉）",
            "每隔一段時間靜默檢查螢幕；只在畫面有明顯變化時才呼叫 AI 偶爾吐槽或搭話，畫面沒變時完全不耗費 Token"
          )}
        </div>
        <div class="form-grid">
          <div class="field">
            <label>螢幕檢查間隔（秒，15~3600，如 600 = 10 分鐘）</label>
            <input type="number" min="15" max="3600" value="${c.vision.watch_interval_seconds ?? 45}" data-bind-int="vision.watch_interval_seconds" />
          </div>
          <div class="field">
            <label>兩次主動搭話最短冷卻（秒，20~3600）</label>
            <input type="number" min="20" max="3600" value="${c.vision.watch_cooldown_seconds ?? 90}" data-bind-int="vision.watch_cooldown_seconds" />
          </div>
          <div class="field" style="grid-column: 1 / -1;">
            <label>畫面變化觸發門檻 (<span id="lbl-wth">${Math.round((c.vision.watch_change_threshold ?? 0.08) * 100)}%</span>，越高代表需要更大畫面變動才搭話)</label>
            <input type="range" min="0.02" max="0.40" step="0.01" value="${c.vision.watch_change_threshold ?? 0.08}" data-bind-num="vision.watch_change_threshold" data-label-pct="lbl-wth" />
          </div>
        </div>
        <div class="field">
          <label>陪看主動觀察提示詞</label>
          <input type="text" value="${_esc(c.vision.watch_prompt || "")}" data-bind="vision.watch_prompt" />
        </div>
        <div id="watch-status-line" class="resource-desc">
          目前狀態：${_esc(this.watchStatus?.last_status || (c.vision.watch_mode_enabled ? "已啟用" : "未啟用"))}
        </div>
      </div>
    `;
    this._wireBindings();

    // NVIDIA NIM quick model presets & intra-account fallback list
    this.bodyEl.querySelectorAll("[data-nvidia-model]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const m = btn.dataset.nvidiaModel;
        this.draftConfig.ai.nvidia_model = m;
        const inp = document.getElementById("inp-nvidia-model");
        if (inp) inp.value = m;
        this.app.showToast(`已選擇 NVIDIA 模型：${m}`, "success");
      });
    });
    document.getElementById("inp-nvidia-fallbacks")?.addEventListener("input", (e) => {
      this.draftConfig.ai.nvidia_fallback_models = String(e.target.value || "")
        .split(/[,，\n]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    });

    // Multi-API Failover toggle & priority reorder bindings
    this.bodyEl.querySelector('[data-bind-bool="ai.fallback_enabled"]')?.addEventListener("change", () => {
      this._renderAiTab();
    });
    this.bodyEl.querySelectorAll("[data-fallback-toggle]").forEach((chk) => {
      chk.addEventListener("change", () => {
        const id = chk.dataset.fallbackToggle;
        const primary = this.draftConfig.ai.provider || "gemini";
        const cur = (Array.isArray(this.draftConfig.ai.fallback_providers) ? this.draftConfig.ai.fallback_providers : []).filter(
          (x) => x !== primary
        );
        if (chk.checked) {
          if (!cur.includes(id)) cur.push(id);
        } else {
          const idx = cur.indexOf(id);
          if (idx >= 0) cur.splice(idx, 1);
        }
        this.draftConfig.ai.fallback_providers = cur;
        this._renderAiTab();
      });
    });
    this.bodyEl.querySelectorAll("[data-fallback-move]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.fallbackMove;
        const dir = Number(btn.dataset.dir || 0);
        const primary = this.draftConfig.ai.provider || "gemini";
        const cur = (Array.isArray(this.draftConfig.ai.fallback_providers) ? this.draftConfig.ai.fallback_providers : []).filter(
          (x) => x !== primary
        );
        const idx = cur.indexOf(id);
        const nxt = idx + dir;
        if (idx >= 0 && nxt >= 0 && nxt < cur.length) {
          [cur[idx], cur[nxt]] = [cur[nxt], cur[idx]];
          this.draftConfig.ai.fallback_providers = cur;
          this._renderAiTab();
        }
      });
    });

    // Computer Use independent failover toggle & priority reorder bindings
    this.bodyEl.querySelector('[data-bind-bool="ai.control_fallback_enabled"]')?.addEventListener("change", () => {
      this._renderAiTab();
    });
    this.bodyEl.querySelectorAll("[data-ctrl-fallback-toggle]").forEach((chk) => {
      chk.addEventListener("change", () => {
        const id = chk.dataset.ctrlFallbackToggle;
        const primary = this.draftConfig.ai.control_provider || "deepseek";
        const cur = (
          Array.isArray(this.draftConfig.ai.control_fallback_providers)
            ? this.draftConfig.ai.control_fallback_providers
            : []
        ).filter((x) => x !== primary);
        if (chk.checked) {
          if (!cur.includes(id)) cur.push(id);
        } else {
          const idx = cur.indexOf(id);
          if (idx >= 0) cur.splice(idx, 1);
        }
        this.draftConfig.ai.control_fallback_providers = cur;
        this._renderAiTab();
      });
    });
    this.bodyEl.querySelectorAll("[data-ctrl-fallback-move]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.ctrlFallbackMove;
        const dir = Number(btn.dataset.dir || 0);
        const primary = this.draftConfig.ai.control_provider || "deepseek";
        const cur = (
          Array.isArray(this.draftConfig.ai.control_fallback_providers)
            ? this.draftConfig.ai.control_fallback_providers
            : []
        ).filter((x) => x !== primary);
        const idx = cur.indexOf(id);
        const nxt = idx + dir;
        if (idx >= 0 && nxt >= 0 && nxt < cur.length) {
          [cur[idx], cur[nxt]] = [cur[nxt], cur[idx]];
          this.draftConfig.ai.control_fallback_providers = cur;
          this._renderAiTab();
        }
      });
    });

    // Local LLM presets & live model scanner
    this.bodyEl.querySelectorAll("[data-local-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const url = btn.dataset.localPreset;
        this.draftConfig.ai.local_llm_base_url = url;
        const inp = document.getElementById("inp-local-llm-url");
        if (inp) inp.value = url;
        this.app.showToast(`已套用本機位址：${url}`, "info");
      });
    });
    document.getElementById("btn-scan-local-llm")?.addEventListener("click", async () => {
      const row = document.getElementById("local-llm-models-row");
      const baseUrl = document.getElementById("inp-local-llm-url")?.value.trim() || this.draftConfig.ai.local_llm_base_url;
      if (row) row.innerHTML = `<span class="resource-desc">正在掃描 ${baseUrl} ...</span>`;
      try {
        const res = await fetch("/api/ai/local-models", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ base_url: baseUrl }),
        }).then((r) => r.json());
        if (res.ok && res.models?.length) {
          if (row) {
            row.innerHTML = res.models
              .map((m) => `<button type="button" class="btn-secondary mini-btn" data-pick-local-model="${_esc(m)}">${_esc(m)}</button>`)
              .join("");
            row.querySelectorAll("[data-pick-local-model]").forEach((b) => {
              b.addEventListener("click", () => {
                const name = b.dataset.pickLocalModel;
                this.draftConfig.ai.local_llm_model = name;
                const mi = document.getElementById("inp-local-llm-model");
                if (mi) mi.value = name;
                this.app.showToast(`已選擇本機模型：${name}`, "success");
              });
            });
          }
        } else {
          if (row) row.innerHTML = `<span class="resource-desc">未偵測到執行中的本機模型（${_esc(res.error || "請確認 Ollama / LM Studio 已啟動")}）</span>`;
        }
      } catch (err) {
        if (row) row.innerHTML = `<span class="resource-desc">掃描失敗：${_esc(err.message)}</span>`;
      }
    });

    document.getElementById("btn-watch-check-now")?.addEventListener("click", async () => {
      const line = document.getElementById("watch-status-line");
      if (line) line.textContent = "正在觀察目前螢幕畫面...";
      try {
        const res = await fetch("/api/vision/watch/check-now", { method: "POST" }).then((r) => r.json());
        if (res.reacted) {
          this.app.showToast("陪看反應已觸發！", "success");
          if (line) line.textContent = `已主動搭話：${res.text}`;
        } else {
          const msg = res.detail || res.reason || "畫面無須打擾";
          if (line) line.textContent = `檢查完成（未發話）：${msg}`;
        }
      } catch (err) {
        if (line) line.textContent = `觀察失敗：${err.message}`;
      }
    });
  }

  _renderVoiceTab() {
    const c = this.draftConfig;
    const isWhisper = c.stt.engine === "faster-whisper";
    this.bodyEl.innerHTML = `
      <div class="section-card">
        <h4 class="icon-heading">${icon("mic", 15)}語音輸入 (STT)</h4>
        <div class="toggle-list">
          ${this._toggleRow("stt.enabled", c.stt.enabled, "啟用語音輸入功能", "點擊底部麥克風即可語音對話")}
          ${this._toggleRow(
            "stt.hands_free_enabled",
            Boolean(c.stt.hands_free_enabled),
            "免按鍵全雙工連續語音對話 (VAD)",
            "開啟後背景持續輕量偵測人聲，開口自動收音、停頓自動送出（亦可點輸入框旁波形按鈕快速切換）"
          )}
          ${this._toggleRow(
            "stt.barge_in_enabled",
            c.stt.barge_in_enabled !== false,
            "支援隨時插話打斷 (Barge-In)",
            "連續語音模式下，角色正在講話時你直接開口會立刻停止她的語音並聆聽你說話"
          )}
        </div>
        <div class="form-grid">
          <div class="field">
            <label>停頓多久自動送出 (<span id="lbl-vadsil">${c.stt.vad_silence_ms ?? 1000}</span> ms)</label>
            <input type="range" min="400" max="2500" step="100" value="${c.stt.vad_silence_ms ?? 1000}" data-bind-int="stt.vad_silence_ms" data-label="lbl-vadsil" />
          </div>
          <div class="field">
            <label>免按鍵收音觸發靈敏度 (<span id="lbl-vadth">${(c.stt.vad_threshold ?? 0.026).toFixed(3)}</span>，越低越靈敏)</label>
            <input type="range" min="0.008" max="0.090" step="0.002" value="${c.stt.vad_threshold ?? 0.026}" data-bind-num="stt.vad_threshold" data-label="lbl-vadth" />
          </div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label>語音辨識引擎</label>
            ${this._customSelect("stt.engine", c.stt.engine, [
              { value: "google", label: "Google Speech Recognition（免下載，繁中佳）" },
              { value: "faster-whisper", label: "Faster-Whisper（本機離線辨識）" },
            ])}
          </div>
          <div class="field">
            <label>辨識語言代碼</label>
            <input type="text" value="${_esc(c.stt.language)}" data-bind="stt.language" />
          </div>
          ${
            isWhisper
              ? `<div class="field">
                  <label>Whisper 離線模型大小</label>
                  ${this._customSelect("stt.whisper_model", c.stt.whisper_model, [
                    { value: "tiny", label: "tiny (~75 MB)" },
                    { value: "base", label: "base (~145 MB)" },
                    { value: "small", label: "small (~480 MB)" },
                    { value: "medium", label: "medium (~1.5 GB)" },
                  ])}
                </div>`
              : ""
          }
          <div class="field">
            <label>單次最長錄音秒數</label>
            <input type="number" min="3" max="60" value="${c.stt.max_record_seconds}" data-bind-int="stt.max_record_seconds" />
          </div>
        </div>
      </div>

      <div class="section-card">
        <h4>
          <span class="icon-heading">${icon("audio-lines", 15)}Hanser 語音輸出（雲端極速克隆 ／ GPT-SoVITS）</span>
          <button id="btn-probe-tts" class="btn-secondary btn-with-icon" type="button">${icon("refresh-cw", 13)}測試目前語音連線</button>
        </h4>
        <div class="toggle-list">
          ${this._toggleRow("tts.enabled", c.tts.enabled, "啟用 AI 語音朗讀與嘴型同步", "關閉時僅顯示文字氣泡與角色動作")}
          ${
            c.tts.mode === "fish_audio" || c.tts.mode === "minimax"
              ? this._toggleRow(
                  "tts.ws_streaming",
                  c.tts.ws_streaming !== false,
                  "WebSocket 即時邊下邊播（極速開口）",
                  "AI 剛生成前幾個字就即時串流播放 PCM 音訊，失敗時自動降級回標準 HTTP 模式"
                )
              : ""
          }
        </div>
        <div class="form-grid">
          <div class="field" style="grid-column: 1 / -1;">
            <label>選擇語音引擎</label>
            ${this._customSelect("tts.mode", c.tts.mode, [
              { value: "fish_audio", label: "Fish Audio（極速雲端克隆・免費試用端點／海外付費）" },
              { value: "siliconflow", label: "矽基流動 SiliconFlow CosyVoice 2（大陸直連・支付寶／微信）" },
              { value: "minimax", label: "MiniMax 海螺語音 T2A v2（大陸直連・支付寶／微信）" },
              { value: "remote_first", label: "GPT-SoVITS：遠端自搭節點優先，失敗自動切換本機備援" },
              { value: "remote_only", label: "GPT-SoVITS：僅使用遠端自搭節點" },
              { value: "local_only", label: "GPT-SoVITS：僅使用本機節點" },
              { value: "off", label: "關閉語音合成" },
            ])}
          </div>
        </div>

        ${this._renderTTSProviderPanel(c)}

        <div class="form-grid" style="margin-top: 10px;">
          <div class="field">
            <label>本地參考音檔路徑（用於聲音克隆）</label>
            <input type="text" value="${_esc(c.tts.ref_audio_path)}" data-bind="tts.ref_audio_path" />
          </div>
          <div class="field">
            <label>參考音檔對應文字 (prompt_text)</label>
            <input type="text" value="${_esc(c.tts.prompt_text)}" data-bind="tts.prompt_text" />
          </div>
          <div class="field">
            <label>語速 (<span id="lbl-speed">${c.tts.speed_factor}</span>x)</label>
            <input type="range" min="0.6" max="1.6" step="0.05" value="${c.tts.speed_factor}" data-bind-num="tts.speed_factor" data-label="lbl-speed" />
          </div>
          <div class="field">
            <label>音量 (<span id="lbl-vol">${Math.round(c.tts.volume * 100)}%</span>)</label>
            <input type="range" min="0" max="1" step="0.05" value="${c.tts.volume}" data-bind-num="tts.volume" data-label-pct="lbl-vol" />
          </div>
        </div>
        <div id="tts-probe-result" class="resource-desc"></div>
      </div>
    `;
    this._wireBindings();

    const saveDraftTtsAndSecrets = async () => {
      const secretsToSave = {};
      for (const [k, v] of Object.entries(this.draftSecrets)) {
        if (v !== "") secretsToSave[k] = v;
      }
      if (Object.keys(secretsToSave).length > 0) {
        const sResp = await fetch("/api/secrets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(secretsToSave),
        });
        if (sResp.ok) {
          const sd = await sResp.json();
          this.app.secrets = sd.secrets;
          this.draftSecrets = {};
        }
      }
      await fetch("/api/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tts: this.draftConfig.tts }),
      });
    };

    const probeBtn = document.getElementById("btn-probe-tts");
    probeBtn?.addEventListener("click", async () => {
      const out = document.getElementById("tts-probe-result");
      out.textContent = "正在測試語音連線與合成...";
      try {
        await saveDraftTtsAndSecrets();
        const res = await fetch("/api/tts/probe").then((r) => r.json());
        out.innerHTML = `<span class="inline-icon-text ${res.ok ? "status-ok" : "status-err"}">${icon(
          res.ok ? "circle-check" : "circle-alert",
          14
        )}${_esc(res.detail || JSON.stringify(res))}</span>`;
      } catch (err) {
        out.innerHTML = `<span class="inline-icon-text status-err">${icon("circle-alert", 14)}測試失敗：${_esc(err.message)}</span>`;
      }
    });

    const cloneBtn = document.getElementById("btn-clone-local-voice");
    cloneBtn?.addEventListener("click", async () => {
      const provider = cloneBtn.dataset.cloneProvider;
      const out = document.getElementById("tts-probe-result");
      cloneBtn.disabled = true;
      out.textContent = "正在上傳本地參考音檔並建立克隆音色，請稍候...";
      try {
        await saveDraftTtsAndSecrets();
        const resp = await fetch("/api/tts/clone-voice", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider }),
        });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.detail || `HTTP ${resp.status}`);
        if (data.field && data.value) {
          this.draftConfig.tts[data.field] = data.value;
        }
        if (data.config) {
          this.app.applyConfig(data.config);
        }
        this.app.showToast(data.message || "音色克隆成功！", "success", 4200);
        this._renderVoiceTab();
        const outAfter = document.getElementById("tts-probe-result");
        if (outAfter) {
          outAfter.innerHTML = `<span class="inline-icon-text status-ok">${icon("circle-check", 14)}${_esc(data.message)}（已自動填入：${_esc(data.value)}）</span>`;
        }
      } catch (err) {
        out.innerHTML = `<span class="inline-icon-text status-err">${icon("circle-alert", 14)}${_esc(err.message)}</span>`;
        cloneBtn.disabled = false;
      }
    });
  }

  _renderTTSProviderPanel(c) {
    const mode = c.tts.mode;

    if (mode === "fish_audio") {
      return `
        <div class="provider-box">
          <div class="provider-box-head">
            <div class="icon-heading">
              ${icon("audio-lines", 15)}<strong>Fish Audio 設定</strong>
              <span class="pill-badge accent">免費試用端點 / 付費極速</span>
            </div>
            <div class="provider-links">
              <button type="button" class="btn-link" data-open-url="https://fish.audio/zh-CN/">${icon("external-link", 12)}前往官網／取得 API Key</button>
              <button type="button" class="btn-link" data-open-url="https://fish.audio/zh-CN/plan/">${icon("credit-card", 12)}價格與儲值（國際卡）</button>
            </div>
          </div>
          <div class="resource-desc" style="margin-bottom:8px;">
            免費模型 <code>s3-pro-free</code> / <code>s2.1-pro-free</code> 可免費測試（官方有公平使用限速且速度較慢，政策可能調整）；付費模型 <code>s3-pro</code> 約 \$15 / 百萬 UTF-8 bytes（約 ¥3.2 / 萬中文字）。中國大陸建議搭配系統代理使用。
          </div>
          <div class="form-grid">
            <div class="field">
              <label>Fish Audio API Key（必填） ${this._secBadge("fish_api_key")}</label>
              <input type="password" placeholder="貼上 Fish Audio API Key（留空不變更）" data-secret="fish_api_key" />
            </div>
            <div class="field">
              <label>模型 (model header)</label>
              ${this._customSelect("tts.fish_model", c.tts.fish_model || "s3-pro-free", [
                { value: "s3-pro-free", label: "s3-pro-free（免費測試版・有限速）" },
                { value: "s3-pro", label: "s3-pro（付費旗艦・極速低延遲）" },
                { value: "s2.1-pro-free", label: "s2.1-pro-free（免費測試版・有限速）" },
                { value: "s2.1-pro", label: "s2.1-pro（付費標準版）" },
                { value: "s1", label: "s1（穩定舊版付費）" },
              ])}
            </div>
            <div class="field">
              <label>音色 Reference ID（選填，留空則自動用本地 ref.wav 零樣本克隆）</label>
              <input type="text" placeholder="例如 9a9cf477...（填官網音色 ID 速度更快）" value="${_esc(c.tts.fish_reference_id || "")}" data-bind="tts.fish_reference_id" />
            </div>
            <div class="field">
              <label>延遲與音質偏好</label>
              ${this._customSelect("tts.fish_latency", c.tts.fish_latency || "balanced", [
                { value: "balanced", label: "balanced（極速低延遲・推薦對話）" },
                { value: "normal", label: "normal（標準精細音質）" },
              ])}
            </div>
            <div class="field" style="grid-column: 1 / -1;">
              <label>API 網址（預設官方網址，可改自建代理／中轉位址）</label>
              <input type="text" value="${_esc(c.tts.fish_base_url || "https://api.fish.audio")}" data-bind="tts.fish_base_url" />
            </div>
          </div>
        </div>
      `;
    }

    if (mode === "siliconflow") {
      return `
        <div class="provider-box">
          <div class="provider-box-head">
            <div class="icon-heading">
              ${icon("zap", 15)}<strong>矽基流動 SiliconFlow (CosyVoice 2)</strong>
              <span class="pill-badge accent">大陸直連・支付寶／微信</span>
            </div>
            <div class="provider-links">
              <button type="button" class="btn-link" data-open-url="https://cloud.siliconflow.cn/">${icon("external-link", 12)}前往矽基流動官網／儲值</button>
              <button type="button" class="btn-link" data-open-url="https://docs.siliconflow.cn/">${icon("book-open", 12)}API 文件</button>
            </div>
          </div>
          <div class="resource-desc" style="margin-bottom:8px;">
            中國大陸 100% 直連免代理、支援支付寶與微信充值（新帳號常贈免費額度）。填入 API Key 後可點下方按鈕「一鍵上傳本地 ref.wav 克隆 Hanser 音色」自動取得專屬 URI。
          </div>
          <div class="form-grid">
            <div class="field">
              <label>矽基流動 API Key（必填，sk-...） ${this._secBadge("siliconflow_api_key")}</label>
              <input type="password" placeholder="貼上矽基流動 API Key（留空不變更）" data-secret="siliconflow_api_key" />
            </div>
            <div class="field">
              <label>站點區域 (Base URL)</label>
              ${this._customSelect("tts.siliconflow_base_url", c.tts.siliconflow_base_url || "https://api.siliconflow.cn", [
                { value: "https://api.siliconflow.cn", label: "大陸直連站 (api.siliconflow.cn・推薦)" },
                { value: "https://api.siliconflow.com", label: "海外國際站 (api.siliconflow.com)" },
              ])}
            </div>
            <div class="field">
              <label>語音模型 (model)</label>
              <input type="text" value="${_esc(c.tts.siliconflow_model || "FunAudioLLM/CosyVoice2-0.5B")}" data-bind="tts.siliconflow_model" />
            </div>
            <div class="field">
              <label>音色 URI 或系統預設 (voice)</label>
              <input type="text" placeholder="speech:... 或 FunAudioLLM/CosyVoice2-0.5B:anna" value="${_esc(c.tts.siliconflow_voice || "FunAudioLLM/CosyVoice2-0.5B:anna")}" data-bind="tts.siliconflow_voice" />
            </div>
          </div>
          <div class="chip-group" style="margin-top:8px;">
            <button type="button" id="btn-clone-local-voice" class="btn-primary btn-with-icon" data-clone-provider="siliconflow">${icon("upload", 14)}一鍵上傳本地 ref.wav 克隆音色</button>
          </div>
        </div>
      `;
    }

    if (mode === "minimax") {
      return `
        <div class="provider-box">
          <div class="provider-box-head">
            <div class="icon-heading">
              ${icon("audio-lines", 15)}<strong>MiniMax 海螺語音 (T2A v2)</strong>
              <span class="pill-badge accent">大陸直連・支付寶／微信</span>
            </div>
            <div class="provider-links">
              <button type="button" class="btn-link" data-open-url="https://platform.minimaxi.com/">${icon("external-link", 12)}前往大陸開放平台／儲值</button>
              <button type="button" class="btn-link" data-open-url="https://platform.minimax.io/">${icon("globe", 12)}海外國際站</button>
            </div>
          </div>
          <div class="resource-desc" style="margin-bottom:8px;">
            中文語氣與情緒極自然，Turbo 模型響應速度快。大陸帳號請選 <code>api.minimaxi.com</code>（支援支付寶／微信），海外帳號請選 <code>api.minimax.io</code>。克隆音色要求本地音檔長度為 10 秒～5 分鐘。
          </div>
          <div class="form-grid">
            <div class="field">
              <label>MiniMax API Key（必填） ${this._secBadge("minimax_api_key")}</label>
              <input type="password" placeholder="貼上 MiniMax API Key（留空不變更）" data-secret="minimax_api_key" />
            </div>
            <div class="field">
              <label>Group ID（選填，舊版帳號才需要）</label>
              <input type="text" placeholder="新版帳號可留空" value="${_esc(c.tts.minimax_group_id || "")}" data-bind="tts.minimax_group_id" />
            </div>
            <div class="field">
              <label>站點區域 (Base URL)</label>
              ${this._customSelect("tts.minimax_base_url", c.tts.minimax_base_url || "https://api.minimaxi.com", [
                { value: "https://api.minimaxi.com", label: "大陸直連站 (api.minimaxi.com・推薦)" },
                { value: "https://api.minimax.io", label: "海外國際站 (api.minimax.io)" },
              ])}
            </div>
            <div class="field">
              <label>語音模型 (model)</label>
              ${this._customSelect("tts.minimax_model", c.tts.minimax_model || "speech-2.8-turbo", [
                { value: "speech-2.8-turbo", label: "speech-2.8-turbo（最新極速版・推薦）" },
                { value: "speech-2.6-turbo", label: "speech-2.6-turbo（低延遲極速版）" },
                { value: "speech-02-turbo", label: "speech-02-turbo（經濟極速版）" },
                { value: "speech-2.8-hd", label: "speech-2.8-hd（高音質版）" },
              ])}
            </div>
            <div class="field" style="grid-column: 1 / -1;">
              <label>音色 Voice ID（預設 female-shaonv 少女音，或填克隆後的自訂 voice_id）</label>
              <input type="text" placeholder="例如 female-shaonv 或 hanser_voice_01" value="${_esc(c.tts.minimax_voice_id || "female-shaonv")}" data-bind="tts.minimax_voice_id" />
            </div>
          </div>
          <div class="chip-group" style="margin-top:8px;">
            <button type="button" id="btn-clone-local-voice" class="btn-primary btn-with-icon" data-clone-provider="minimax">${icon("upload", 14)}一鍵上傳本地 ref.wav 克隆音色</button>
          </div>
        </div>
      `;
    }

    if (mode === "off") {
      return `
        <div class="provider-box">
          <div class="resource-desc">語音合成已關閉，Hanser 將僅以文字氣泡與動作回覆（仍可使用待機語音音檔）。</div>
        </div>
      `;
    }

    // GPT-SoVITS (remote_first / remote_only / local_only) — fully preserved!
    const sv = this.sovitsStatus;
    const w = sv?.weights || {};
    const weightSummary =
      w.gpt_found && w.sovits_found
        ? `已自動偵測專訓權重：${w.gpt_name} (${w.gpt_size}) + ${w.sovits_name} (${w.sovits_size})，合成時自動載入`
        : "將使用 GPT-SoVITS 底模進行零樣本克隆（將 hanser.ckpt / hanser.pth 放進根目錄即可自動掛載）";
    return `
      <div class="provider-box">
        <div class="provider-box-head">
          <div class="icon-heading">
            ${icon("server", 15)}<strong>GPT-SoVITS 自建節點設定（本機 ／ 遠端）</strong>
            <span class="pill-badge accent">${sv?.service_reachable ? "本機 9880 連線就緒" : "預留接口・不預裝套件"}</span>
          </div>
        </div>
        <div class="resource-desc" style="margin-bottom:8px;">
          ${_esc(weightSummary)}。若需下載或一鍵啟動本機 GPT-SoVITS 整合包，請前往左側「<strong>版本與模型</strong>」分頁。
        </div>
        <div class="form-grid">
          <div class="field">
            <label>GPT-SoVITS API 版本</label>
            ${this._customSelect("tts.api_style", c.tts.api_style, [
              { value: "gptsovits_v2", label: "API v2 (/tts)" },
              { value: "gptsovits_v1", label: "API v1 (/)" },
            ])}
          </div>
          <div class="field">
            <label>遠端驗證 Token ${this._secBadge("remote_tts_token")}</label>
            <input type="password" placeholder="選填（留空不變更）" data-secret="remote_tts_token" />
          </div>
          <div class="field">
            <label>遠端自搭 GPT-SoVITS 網址</label>
            <input type="text" placeholder="例如 https://your-host:9880" value="${_esc(c.tts.remote_url)}" data-bind="tts.remote_url" />
          </div>
          <div class="field">
            <label>本機 GPT-SoVITS 網址</label>
            <input type="text" value="${_esc(c.tts.local_url)}" data-bind="tts.local_url" />
          </div>
          <div class="field" style="grid-column: 1 / -1;">
            <label>遠端伺服器參考音檔路徑（選填）</label>
            <input type="text" placeholder="若遠端伺服器路徑不同可填寫" value="${_esc(c.tts.remote_ref_audio_path)}" data-bind="tts.remote_ref_audio_path" />
          </div>
        </div>
      </div>
    `;
  }

  _renderBackgroundSectionHtml() {
    const bg = this.app.stage?.getBackgroundState ? this.app.stage.getBackgroundState() : { presetId: "none", kind: "none", rotationDeg: 0, scale: 1.0, offsetX: 0, offsetY: 0, offsetZ: 0, lighting: 1.0, blur: 0, tint: "neutral" };
    const hasBg = bg.kind && bg.kind !== "none";
    const is3DStage = bg.kind === "glb_stage" || bg.kind === "pmx_stage" || bg.kind === "x_stage";
    return `
      <div class="section-card">
        <h4>
          <span class="icon-heading">${icon("monitor", 15)}3D 舞台場景（MMD .pmx / .x / .zip / Blender .glb）</span>
          <div class="chip-group">
            <button type="button" id="btn-import-any-bg" class="btn-secondary btn-with-icon">${icon("upload", 13)}匯入 3D 舞台 (.pmx/.x/.zip/.glb)</button>
            ${hasBg ? `<button type="button" id="btn-reset-bg-adj" class="btn-secondary mini-btn">重設位置與光照</button>` : ""}
          </div>
        </h4>
        <input type="file" id="inp-any-bg" accept=".pmx,.pmd,.x,.zip,.glb,.gltf,.hdr,.png,.jpg,.jpeg,.webp,.mp4,.webm" multiple class="hidden" />
        <div class="resource-desc">
          預設維持純色／透明背景，亦可一鍵切換 4 款開源 3D 動畫舞台（Three.js CC-BY 4.0），或匯入你的 <strong>MMD 舞台 <code>.pmx / .pmd / .x / .zip</code></strong>（含貼圖）與 <strong>Blender <code>.glb / .gltf</code></strong>（桌面透明穿透模式下會自動隱藏背景）。
        </div>
        <div class="bg-preset-grid">
          ${BUNDLED_BACKGROUNDS.map((p) => {
            const active = bg.presetId === p.id;
            return `
              <button type="button" class="bg-preset-card ${active ? "active" : ""}" data-bg-preset="${p.id}">
                ${p.thumb
                  ? `<img class="bg-preset-thumb" src="${p.thumb}" alt="${_esc(p.name)}" loading="lazy" />`
                  : `<div class="bg-preset-none-thumb">${icon("eye-off", 20)}</div>`}
                <div class="bg-preset-meta">
                  <div class="bg-preset-name">${_esc(p.name)}</div>
                  <div class="bg-preset-sub">${_esc(p.subtitle)}</div>
                </div>
              </button>`;
          }).join("")}
        </div>
        ${hasBg ? `
          <div class="provider-box" style="margin-top:12px;">
            <div class="provider-box-head">
              <strong>目前舞台微調：${_esc(bg.customName || bg.presetId)}</strong>
              <span class="pill-badge accent">${_esc(bg.kind.toUpperCase())}</span>
            </div>
            <div class="form-grid">
              <div class="field">
                <label>水平角度／旋轉 (<span id="lbl-bg-rot">${Math.round(bg.rotationDeg)}°</span>)</label>
                <input type="range" id="rng-bg-rot" min="0" max="360" step="1" value="${Math.round(bg.rotationDeg)}" />
              </div>
              <div class="field">
                <label>舞台大小／縮放 (<span id="lbl-bg-scale">${Number(bg.scale).toFixed(2)}x</span>)</label>
                <input type="range" id="rng-bg-scale" min="0.25" max="3.0" step="0.05" value="${Number(bg.scale).toFixed(2)}" />
              </div>
              <div class="field">
                <label>前後距離 Z (<span id="lbl-bg-z">${Number(bg.offsetZ || 0).toFixed(1)}</span>)</label>
                <input type="range" id="rng-bg-z" min="-90" max="40" step="0.5" value="${Number(bg.offsetZ || 0).toFixed(1)}" />
              </div>
              <div class="field">
                <label>左右偏移 X (<span id="lbl-bg-x">${Number(bg.offsetX || 0).toFixed(1)}</span>)</label>
                <input type="range" id="rng-bg-x" min="-40" max="40" step="0.5" value="${Number(bg.offsetX || 0).toFixed(1)}" />
              </div>
              <div class="field">
                <label>垂直高度 Y (<span id="lbl-bg-y">${Number(bg.offsetY || 0).toFixed(1)}</span>)</label>
                <input type="range" id="rng-bg-y" min="-20" max="20" step="0.2" value="${Number(bg.offsetY || 0).toFixed(1)}" />
              </div>
              <div class="field">
                <label>舞台光照／亮度 (<span id="lbl-bg-lit">${Math.round(Number(bg.lighting) * 100)}%</span>)</label>
                <input type="range" id="rng-bg-lit" min="0.2" max="2.2" step="0.05" value="${Number(bg.lighting).toFixed(2)}" />
              </div>
              ${!is3DStage ? `
                <div class="field" style="grid-column: 1 / -1;">
                  <label>景深虛化 Bokeh (<span id="lbl-bg-blur">${Math.round(bg.blur)} px</span>)</label>
                  <input type="range" id="rng-bg-blur" min="0" max="20" step="1" value="${Math.round(bg.blur)}" />
                </div>
              ` : ""}
            </div>
            <div class="field" style="margin-top:6px;">
              <label>場景氛圍光色溫</label>
              <div class="bg-tint-row">
                ${Object.entries(BG_TINT_PRESETS).map(([tid, info]) => {
                  const hexCss = "#" + info.hex.toString(16).padStart(6, "0");
                  return `<button type="button" class="bg-tint-chip ${bg.tint === tid ? "active" : ""}" data-bg-tint="${tid}"><span class="bg-tint-dot" style="background:${hexCss};"></span>${_esc(info.label)}</button>`;
                }).join("")}
              </div>
            </div>
          </div>
        ` : ""}
      </div>
    `;
  }

  _bindBackgroundSectionEvents() {
    this.bodyEl.querySelectorAll("[data-bg-preset]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pid = btn.dataset.bgPreset;
        try {
          await this.app.stage.applyBackgroundPreset(pid);
          this.app.showToast(pid === "none" ? "已切換回純色／透明背景" : "已套用 3D 舞台場景", "success");
          this.renderTab();
        } catch (err) {
          this.app.showToast(`3D 舞台載入失敗：${err.message}`, "error");
        }
      });
    });

    const anyBgInput = document.getElementById("inp-any-bg");
    document.getElementById("btn-import-any-bg")?.addEventListener("click", () => anyBgInput?.click());
    anyBgInput?.addEventListener("change", async () => {
      const files = anyBgInput.files;
      if (!files || !files.length) return;
      try {
        const res = await this.app.stage.importBackgroundFile(files);
        this.app.showToast(`已載入${res.label || files[0].name}`, "success");
        this.renderTab();
      } catch (err) {
        this.app.showToast(err.message, "error");
      }
    });

    document.getElementById("btn-reset-bg-adj")?.addEventListener("click", () => {
      const cur = this.app.stage.getBackgroundState();
      const preset = BUNDLED_BACKGROUNDS.find((p) => p.id === cur.presetId);
      this.app.stage.updateBackgroundSettings({
        rotationDeg: preset?.defaultRotDeg ?? 0,
        scale: preset?.defaultScale ?? 1.0,
        offsetX: preset?.defaultX ?? 0.0,
        offsetY: preset?.defaultY ?? 0.0,
        offsetZ: preset?.defaultZ ?? 0.0,
        lighting: preset?.defaultLighting ?? 1.0,
        blur: 0,
        tint: "neutral",
      });
      this.renderTab();
    });

    const bindRange = (id, lblId, key, fmt) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.addEventListener("input", () => {
        const val = Number(el.value);
        const lbl = document.getElementById(lblId);
        if (lbl) lbl.textContent = fmt(val);
        this.app.stage.updateBackgroundSettings({ [key]: val });
      });
    };
    bindRange("rng-bg-rot",   "lbl-bg-rot",   "rotationDeg", (v) => `${Math.round(v)}°`);
    bindRange("rng-bg-scale", "lbl-bg-scale", "scale",       (v) => `${v.toFixed(2)}x`);
    bindRange("rng-bg-z",     "lbl-bg-z",     "offsetZ",     (v) => v.toFixed(1));
    bindRange("rng-bg-x",     "lbl-bg-x",     "offsetX",     (v) => v.toFixed(1));
    bindRange("rng-bg-y",     "lbl-bg-y",     "offsetY",     (v) => v.toFixed(1));
    bindRange("rng-bg-lit",   "lbl-bg-lit",   "lighting",    (v) => `${Math.round(v * 100)}%`);
    bindRange("rng-bg-blur",  "lbl-bg-blur",  "blur",        (v) => `${Math.round(v)} px`);

    this.bodyEl.querySelectorAll("[data-bg-tint]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.app.stage.updateBackgroundSettings({ tint: btn.dataset.bgTint });
        this.bodyEl.querySelectorAll("[data-bg-tint]").forEach((b) => b.classList.toggle("active", b === btn));
      });
    });
  }

  _renderCharacterTab() {
    const c = this.draftConfig;
    const pmxList = this.app.pmxModels || [];
    const motions = this.app.vmdMotions || [];
    const cards = this.characterCards || [];
    const activeCardId = c.character.active_character_id || "hanser";
    const activePreset = c.character.camera_preset || "full";
    const dances = this.dances || [];
    const editingCard = cards.find((x) => x.id === this.editingCardId) || null;

    this.bodyEl.innerHTML = `
      <div class="section-card">
        <h4>
          <span class="icon-heading">${icon("layers", 15)}多角色卡一體化切換（支援 PMX / Live2D / VRM / GLB）</span>
          <div class="chip-group">
            <button type="button" id="btn-import-pmx-zip" class="btn-secondary btn-with-icon">${icon("upload", 13)}匯入角色模型 (.zip/.vrm/.glb)</button>
            <button type="button" id="btn-import-bg-scene" class="btn-secondary btn-with-icon">${icon("monitor", 13)}載入 3D 場景 (.glb)</button>
            ${this.app.stage?.vrmGlb?.hasBackground ? `<button type="button" id="btn-clear-bg-scene" class="btn-secondary mini-btn">清除場景</button>` : ""}
          </div>
        </h4>
        <input type="file" id="inp-pmx-zip" accept=".zip,.vrm,.glb,.gltf" class="hidden" />
        <input type="file" id="inp-bg-scene" accept=".glb,.gltf" class="hidden" />
        <div class="char-card-grid">
          ${cards
            .map((card) => {
              const isActive = card.id === activeCardId;
              const hasCustomVoice = Boolean(
                card.voice?.gpt_weights_path ||
                  card.voice?.ref_audio_path ||
                  card.voice?.fish_reference_id ||
                  card.voice?.minimax_voice_id
              );
              return `
                <div class="char-card ${isActive ? "active" : ""}">
                  <div class="char-card-head">
                    <strong>${_esc(card.name)}</strong>
                    <span class="pill-badge ${isActive ? "accent" : ""}">${isActive ? "使用中" : `${(card.outfit_ids || []).length} 套服裝`}</span>
                  </div>
                  <div class="resource-desc">${_esc(card.tagline || card.persona?.background?.slice(0, 48) || "")}</div>
                  <div class="resource-desc">稱呼：${_esc(card.persona?.user_nickname || "你")} · ${hasCustomVoice ? "已綁定語音配置" : "待配置語音"}</div>
                  <div class="chip-group" style="margin-top:4px;">
                    ${
                      isActive
                        ? `<button type="button" class="btn-secondary mini-btn" data-edit-card="${_esc(card.id)}">編輯此卡語音</button>`
                        : `<button type="button" class="btn-primary mini-btn" data-activate-card="${_esc(card.id)}">切換為此角色</button>
                           <button type="button" class="btn-secondary mini-btn" data-edit-card="${_esc(card.id)}">編輯語音</button>`
                    }
                  </div>
                </div>`;
            })
            .join("")}
        </div>
        ${
          editingCard
            ? `
          <div class="provider-box" style="margin-top:8px;">
            <div class="provider-box-head">
              <strong>編輯角色卡語音與素材綁定：${_esc(editingCard.name)}</strong>
              <button type="button" id="btn-close-card-edit" class="text-btn">收合</button>
            </div>
            <div class="form-grid">
              <div class="field">
                <label>參考音檔路徑 (ref.wav)</label>
                <input type="text" id="card-edit-ref" value="${_esc(editingCard.voice?.ref_audio_path || "")}" placeholder="例如 voice/ref.wav 或 characters/silver_wolf/ref.wav" />
              </div>
              <div class="field">
                <label>參考音檔提示文字</label>
                <input type="text" id="card-edit-prompt" value="${_esc(editingCard.voice?.prompt_text || "")}" />
              </div>
              <div class="field">
                <label>本機 GPT 權重 (.ckpt)</label>
                <input type="text" id="card-edit-gpt" value="${_esc(editingCard.voice?.gpt_weights_path || "")}" placeholder="留空為預設偵測或底模" />
              </div>
              <div class="field">
                <label>本機 SoVITS 權重 (.pth)</label>
                <input type="text" id="card-edit-sovits" value="${_esc(editingCard.voice?.sovits_weights_path || "")}" placeholder="留空為預設偵測或底模" />
              </div>
              <div class="field">
                <label>待機語音資料夾 (相對路徑)</label>
                <input type="text" id="card-edit-idle-dir" value="${_esc(editingCard.voice?.idle_voices_dir || "")}" placeholder="例如 idle_voices 或 characters/silver_wolf/idle_voices" />
              </div>
              <div class="field">
                <label>雲端音色 ID (Fish Reference ID)</label>
                <input type="text" id="card-edit-fish" value="${_esc(editingCard.voice?.fish_reference_id || "")}" placeholder="選填：切換此角色時自動套用" />
              </div>
            </div>
            <div class="chip-group" style="margin-top:8px;">
              <button type="button" id="btn-save-card-edit" class="btn-primary">儲存角色卡語音設定</button>
            </div>
          </div>`
            : ""
        }
      </div>

      <div class="section-card">
        <h4 class="icon-heading">${icon("user-round", 15)}角色外觀、鏡頭構圖與程序化微動作</h4>
        <div class="form-grid">
          <div class="field">
            <label>目前服裝模型 (PMX / Live2D / VRM / GLB)</label>
            ${this._customSelect(
              "character.model_id",
              c.character.model_id,
              pmxList.map((m) => ({ value: m.id, label: `${m.name} (${m.size_label})` }))
            )}
          </div>
          <div class="field">
            <label>嘴型同步靈敏度 (<span id="lbl-lip">${c.character.lip_sync_gain}</span>)</label>
            <input type="range" min="0.8" max="5.0" step="0.1" value="${c.character.lip_sync_gain}" data-bind-num="character.lip_sync_gain" data-label="lbl-lip" />
          </div>
          <div class="field" style="grid-column: 1 / -1;">
            <label>3D 渲染畫質風格（單 Pass 高效著色，即時切換免重啟）</label>
            ${this._customSelect("character.render_style", c.character.render_style || "cinema_softwrap", [
              { value: "cinema_softwrap", label: "Style 1 電影柔光 / Ray-MMD 質感（解析球面臉・暖色 SSS 紅暈・彩色縫隙 AO・天使環高光・極細描邊・推薦）" },
              { value: "flat_2d", label: "經典 2D 賽璐珞平塗（清爽平塗・深墨描邊）" },
            ])}
          </div>
        </div>

        <div class="field">
          <label>一鍵鏡頭構圖預設（平滑切換，亦可隨時按頂部攝影機圖示輪切）</label>
          <div class="preset-btn-group">
            <button type="button" class="btn-secondary ${activePreset === "full" ? "active" : ""}" data-cam-preset="full">全身構圖</button>
            <button type="button" class="btn-secondary ${activePreset === "half" ? "active" : ""}" data-cam-preset="half">半身構圖</button>
            <button type="button" class="btn-secondary ${activePreset === "closeup" ? "active" : ""}" data-cam-preset="closeup">近距離特寫</button>
          </div>
        </div>

        <div class="toggle-list">
          ${this._toggleRow("character.micro_motion_enabled", c.character.micro_motion_enabled !== false, "自然呼吸與說話微動作", "胸腹自然呼吸起伏、說話時柔和點頭歪頭、閒置時自然視線轉移（無物理穿模風險）")}
          ${this._toggleRow("character.auto_blink", c.character.auto_blink, "自然自動眨眼", "待機與說話時定時自然眨眼")}
          ${this._toggleRow("character.look_at_cursor", c.character.look_at_cursor !== false, "人眼與頭部追蹤滑鼠（3D / Live2D 通用）", "開啟時眼球與頭部會自然跟隨游標注視；關閉後視線不再追蹤滑鼠")}
          ${this._toggleRow("character.touch_interaction_enabled", c.character.touch_interaction_enabled !== false, "點擊摸頭／戳身體互動", "一般視窗模式輕點角色即可互動（拖曳旋轉鏡頭）；桌面穿透模式請按住 Ctrl 點擊")}
          ${this._toggleRow("character.enable_outline", c.character.enable_outline, "卡通描邊外框", "啟用深墨色 2D 賽璐珞角色輪廓線")}
        </div>

        <div class="field">
          <label>立即預覽情緒與動作（點擊後自動關閉設定以預覽）</label>
          <div class="action-grid" id="emotion-preview-group">
            ${[
              ["neutral", "一般"],
              ["happy", "開心"],
              ["excited", "元氣加油"],
              ["wave", "揮手"],
              ["cheer", "歡呼"],
              ["bow", "鞠躬"],
              ["shy", "害羞"],
              ["confident", "自信"],
              ["proud", "自豪"],
              ["impatient", "不耐煩"],
              ["thinking", "思考"],
              ["eureka", "靈光一閃"],
              ["curious", "好奇"],
              ["surprised", "驚訝"],
              ["sad", "難過安慰"],
              ["stretching", "伸展"],
              ["sleepy", "犯睏"],
              ["hand_raise", "舉手"],
              ["present", "展示說明"],
              ["guard", "害羞交手"],
              ["hair_flip", "撩頭髮"],
            ]
              .map(([id, lbl]) => `<button type="button" class="btn-secondary" data-preview-emotion="${id}">${lbl}</button>`)
              .join("")}
          </div>
        </div>
      </div>

      ${this._renderBackgroundSectionHtml()}

      <div class="section-card">
        <h4>
          <span class="icon-heading">${icon("music", 15)}桌面 VMD 舞蹈表演（支援直接拖放 .vmd ＋ 配樂至視窗）</span>
          <button type="button" id="btn-import-dance" class="btn-secondary btn-with-icon">${icon("upload", 13)}匯入舞蹈</button>
        </h4>
        <input type="file" id="inp-dance-files" accept=".vmd,.mp3,.wav,.ogg,.m4a,.flac" multiple class="hidden" />
        <div class="resource-desc">
          把 <code>.vmd</code> 舞蹈檔（可同時選取 <code>.mp3/.wav</code> 配樂）放進 <code>dance/</code> 資料夾或直接拖進主視窗即可跳舞；聊天時說「跳段舞給我看看」也會自動開跳！
        </div>
        <div style="display:flex;flex-direction:column;gap:7px;">
          ${dances
            .map(
              (d) => `
            <div class="resource-row">
              <div class="resource-info">
                <div class="resource-title">
                  ${_esc(d.name)}
                  <span class="pill-badge ${d.audio_file ? "accent" : ""}">${d.audio_file ? "含配樂" : d.size_label}</span>
                </div>
                <div class="resource-desc">${d.vmd_file ? `${_esc(d.vmd_file)}${d.audio_file ? ` + ${_esc(d.audio_file)}` : ""}` : "使用內建動作連舞表演"}</div>
              </div>
              <div class="resource-actions">
                <button type="button" class="btn-primary mini-btn" data-play-dance="${_esc(d.id)}">開始跳舞</button>
                ${d.removable ? `<button type="button" class="btn-danger mini-btn" data-del-dance="${_esc(d.id)}">刪除</button>` : ""}
              </div>
            </div>`
            )
            .join("")}
        </div>
      </div>

      <div class="section-card">
        <h4>
          <span class="icon-heading">${icon("music", 15)}待機語音與隨機動作</span>
          <button type="button" id="btn-test-idle-voice" class="btn-secondary btn-with-icon">${icon("audio-lines", 13)}試聽待機語音</button>
        </h4>
        <div class="toggle-list">
          ${this._toggleRow(
            "character.idle_voice_enabled",
            c.character.idle_voice_enabled,
            `啟用隨機待機語音（共 ${(this.app.idleVoices || []).length} 段）`,
            "閒置一段時間後自動播放可愛語音，靜音或全螢幕遊戲時自動暫停"
          )}
          ${this._toggleRow(
            "character.idle_motion_enabled",
            c.character.idle_motion_enabled,
            "啟用隨機待機動作",
            "待機倒數結束後隨機做一次動作並自動平滑回站立待機"
          )}
        </div>
        <div class="form-grid">
          <div class="field">
            <label>待機語音間隔（最短 / 最長秒數）</label>
            <div style="display:flex;gap:8px;">
              <input type="number" min="10" max="1800" value="${c.character.idle_voice_min_interval}" data-bind-int="character.idle_voice_min_interval" />
              <input type="number" min="15" max="3600" value="${c.character.idle_voice_max_interval}" data-bind-int="character.idle_voice_max_interval" />
            </div>
          </div>
          <div class="field">
            <label>隨機動作觸發間隔（秒）</label>
            <input type="number" min="8" max="300" value="${c.character.idle_motion_interval}" data-bind-int="character.idle_motion_interval" />
          </div>
        </div>
        <div class="field">
          <label>允許隨機抽到的待機動作（點擊切換啟用狀態）</label>
          <div class="motion-pill-grid">
            ${motions
              .filter((m) => m.id !== "idle")
              .map((m) => {
                const checked = (c.character.allowed_idle_motions || []).includes(m.id);
                return `
              <label class="motion-pill ${checked ? "selected" : ""}">
                <input type="checkbox" class="idle-motion-chk" value="${m.id}" ${checked ? "checked" : ""} />
                ${checked ? icon("check", 12) : ""}<span>${_esc(m.label)}</span>
              </label>`;
              })
              .join("")}
          </div>
        </div>
      </div>
    `;
    this._wireBindings();
    this._bindBackgroundSectionEvents();

    this.bodyEl.querySelectorAll("[data-preview-emotion]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.close();
        this.app.stage.setEmotion(btn.dataset.previewEmotion);
      });
    });

    this.bodyEl.querySelectorAll(".idle-motion-chk").forEach((chk) => {
      chk.addEventListener("change", () => {
        const pill = chk.closest(".motion-pill");
        if (pill) {
          pill.classList.toggle("selected", chk.checked);
          const existingSvg = pill.querySelector("svg.ui-icon");
          if (chk.checked && !existingSvg) {
            pill.insertAdjacentHTML("afterbegin", icon("check", 12));
          } else if (!chk.checked && existingSvg) {
            existingSvg.remove();
          }
        }
        const selected = Array.from(this.bodyEl.querySelectorAll(".idle-motion-chk:checked")).map(
          (el) => el.value
        );
        this.draftConfig.character.allowed_idle_motions = selected.length ? ["idle", ...selected] : ["idle"];
      });
    });

    document.getElementById("btn-test-idle-voice")?.addEventListener("click", () => {
      this.app.triggerIdleVoice(true);
    });

    // Character card activation & inline voice editor
    this.bodyEl.querySelectorAll("[data-activate-card]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const cardId = btn.dataset.activateCard;
        try {
          const resp = await fetch("/api/characters/activate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ card_id: cardId }),
          });
          const data = await resp.json();
          if (!resp.ok) throw new Error(data.detail || "切換角色失敗");
          this.draftConfig = structuredClone(data.config);
          if (data.persona) this.app.persona = data.persona;
          else if (data.card?.persona) this.app.persona = data.card.persona;
          this.app.activeCharacterId = cardId;
          this.app._syncPersonaLabels();
          this.app.renderHistory();
          await this._refreshAuxData();
          this.renderTab();
        } catch (err) {
          this.app.showToast(`切換角色失敗：${err.message}`, "error");
        }
      });
    });

    this.bodyEl.querySelectorAll("[data-edit-card]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.editingCardId = btn.dataset.editCard;
        this.renderTab();
      });
    });

    document.getElementById("btn-close-card-edit")?.addEventListener("click", () => {
      this.editingCardId = null;
      this.renderTab();
    });

    document.getElementById("btn-save-card-edit")?.addEventListener("click", async () => {
      const target = this.characterCards.find((x) => x.id === this.editingCardId);
      if (!target) return;
      const updatedCard = structuredClone(target);
      updatedCard.voice = {
        ...updatedCard.voice,
        ref_audio_path: document.getElementById("card-edit-ref")?.value.trim() || "",
        prompt_text: document.getElementById("card-edit-prompt")?.value.trim() || "",
        gpt_weights_path: document.getElementById("card-edit-gpt")?.value.trim() || "",
        sovits_weights_path: document.getElementById("card-edit-sovits")?.value.trim() || "",
        idle_voices_dir: document.getElementById("card-edit-idle-dir")?.value.trim() || "",
        fish_reference_id: document.getElementById("card-edit-fish")?.value.trim() || "",
      };
      const resp = await fetch(`/api/characters/${encodeURIComponent(updatedCard.id)}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(updatedCard),
      });
      if (resp.ok) {
        this.app.showToast(`已儲存「${updatedCard.name}」的語音設定`, "success");
        this.editingCardId = null;
        await this._refreshAuxData();
        this.renderTab();
      }
    });

    // Camera framing presets
    this.bodyEl.querySelectorAll("[data-cam-preset]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const pid = btn.dataset.camPreset;
        this.draftConfig.character.camera_preset = pid;
        this.app.applyCameraPreset(pid);
        this.close();
      });
    });

    // Dance playback, delete, and file-picker import
    this.bodyEl.querySelectorAll("[data-play-dance]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.dataset.playDance;
        this.close();
        this.app.playDanceById(id);
      });
    });

    this.bodyEl.querySelectorAll("[data-del-dance]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await fetch(`/api/dances/${encodeURIComponent(btn.dataset.delDance)}`, { method: "DELETE" });
        await this._refreshAuxData();
        this.renderTab();
      });
    });

    const danceInput = document.getElementById("inp-dance-files");
    document.getElementById("btn-import-dance")?.addEventListener("click", () => danceInput?.click());
    danceInput?.addEventListener("change", async () => {
      const files = Array.from(danceInput.files || []);
      if (!files.length) return;
      const fd = new FormData();
      for (const f of files) fd.append("files", f, f.name);
      try {
        const resp = await fetch("/api/dances/import", { method: "POST", body: fd });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.detail || "匯入失敗");
        this.app.showToast(data.message || "舞蹈匯入完成！", "success");
        await this._refreshAuxData();
        this.renderTab();
      } catch (err) {
        this.app.showToast(err.message, "error");
      }
    });

    const pmxZipInput = document.getElementById("inp-pmx-zip");
    document.getElementById("btn-import-pmx-zip")?.addEventListener("click", () => pmxZipInput?.click());
    pmxZipInput?.addEventListener("change", async () => {
      const file = pmxZipInput.files?.[0];
      if (!file) return;
      const fd = new FormData();
      fd.append("file", file, file.name);
      try {
        const resp = await fetch("/api/pmx/import", { method: "POST", body: fd });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.detail || "匯入失敗");
        this.app.pmxModels = data.pmx_models || this.app.pmxModels;
        if (data.model_id) {
          this.draftConfig.character.model_id = data.model_id;
          await this.app.stage.loadModel(
            (this.app.pmxModels.find((m) => m.id === data.model_id) || {}).url,
            this.app.vmdMotions,
            null,
            data.model_id
          );
          this.app._loadedModelId = data.model_id;
        }
        this.app.showToast(data.message || "3D 模型匯入完成！", "success");
        await this._refreshAuxData();
        this.renderTab();
      } catch (err) {
        this.app.showToast(err.message, "error");
      }
    });

    const bgSceneInput = document.getElementById("inp-bg-scene");
    document.getElementById("btn-import-bg-scene")?.addEventListener("click", () => bgSceneInput?.click());
    bgSceneInput?.addEventListener("change", async () => {
      const file = bgSceneInput.files?.[0];
      if (!file) return;
      try {
        const res = await this.app.stage.loadBackgroundSceneFile(file);
        this.app.showToast(`已載入 Blender 3D 背景場景：${res?.name || file.name}`, "success");
        this.renderTab();
      } catch (err) {
        this.app.showToast(`3D 場景載入失敗：${err.message}`, "error");
      }
    });
    document.getElementById("btn-clear-bg-scene")?.addEventListener("click", () => {
      this.app.stage.clearBackgroundScene();
      this.app.showToast("已清除 3D 背景場景", "info");
      this.renderTab();
    });
  }

  _renderWindowTab() {
    const c = this.draftConfig;
    const curTheme = c.system?.ui_theme || "apple_auto";
    const themeOptions = [
      {
        id: "apple_auto",
        name: "Apple 現代玻璃（自動）",
        desc: "懸浮雙島工具列＋「更多」選單、macOS 分欄設定頁，跟隨系統淺／深色",
        swatch: "linear-gradient(135deg, #f5f5fa 0%, #f5f5fa 50%, #1c1c1e 50%, #1c1c1e 100%)",
        dot: "#cc225e",
      },
      {
        id: "apple_light",
        name: "Apple 珍珠淺色",
        desc: "完整 Apple 佈局＋明亮珍珠白背景與透亮淺色毛玻璃控制列",
        swatch: "linear-gradient(135deg, #ffffff 0%, #e9ebf3 100%)",
        dot: "#c41e5a",
      },
      {
        id: "apple_dark",
        name: "Apple 曜石深色",
        desc: "完整 Apple 佈局＋中性深灰背景、Apple 綠開關與高對比玫瑰紅",
        swatch: "linear-gradient(135deg, #26262d 0%, #0b0b0e 100%)",
        dot: "#cc225e",
      },
      {
        id: "classic_purple_pink",
        name: "經典夜紫粉（原版佈局＋風格）",
        desc: "還原原本單條全展開工具列、深紫漸層底色與亮粉紅漸層按鈕",
        swatch: "linear-gradient(135deg, #2c223e 0%, #12101c 100%)",
        dot: "#ff6fa5",
      },
    ];
    const curLang = c.system?.ui_language || getLanguage();
    this.bodyEl.innerHTML = `
      ${renderLanguagePickerHtml(curLang)}
      <div class="section-card">
        <h4 class="icon-heading">${icon("palette", 15)}介面外觀風格（點擊即時預覽，儲存後永久生效）</h4>
        <div class="theme-picker-grid">
          ${themeOptions
            .map(
              (t) => `
            <button type="button" class="theme-card ${curTheme === t.id ? "active" : ""}" data-ui-theme="${t.id}">
              <div class="theme-card-top">
                <span class="theme-swatch" style="background:${t.swatch};"><span class="theme-swatch-dot" style="background:${t.dot};"></span></span>
                <strong>${t.name}</strong>
              </div>
              <div class="resource-desc">${t.desc}</div>
            </button>`
            )
            .join("")}
        </div>
      </div>

      <div class="section-card">
        <h4 class="icon-heading">${icon("ghost", 15)}桌面視窗與虛化效果</h4>
        <div class="toggle-list">
          ${this._toggleRow(
            "window.always_on_top",
            c.window.always_on_top,
            "一般視窗模式也保持置頂",
            "桌面鎖定穿透模式 (F1) 本身會自動置頂"
          )}
          ${this._toggleRow(
            "window.minimal_mode",
            c.window.minimal_mode,
            "極簡純角色模式 (F4)",
            "隱藏頂部工具列與下方輸入框，僅留 Hanser 浮於桌面；按 F4 或 F1 隨時恢復"
          )}
          ${this._toggleRow(
            "ghost.enabled",
            c.ghost.enabled,
            "滑鼠虛化挖空效果 (F3 / G)",
            "游標周圍圓形區域完全透明露出後方桌面，外緣平滑過渡"
          )}
        </div>
        <div class="form-grid">
          <div class="field">
            <label>圓形挖空半徑 (<span id="lbl-gr">${c.ghost.radius}</span> px)</label>
            <input type="range" min="35" max="260" step="5" value="${c.ghost.radius}" data-bind-num="ghost.radius" data-label="lbl-gr" />
          </div>
          <div class="field">
            <label>外圍羽化寬度 (<span id="lbl-gf">${c.ghost.feather}</span> px)</label>
            <input type="range" min="10" max="140" step="4" value="${c.ghost.feather}" data-bind-num="ghost.feather" data-label="lbl-gf" />
          </div>
        </div>
      </div>

      <div class="section-card">
        <h4>
          <span class="icon-heading">${icon("settings", 15)}全域快捷鍵自訂（點擊輸入框後直接按下想設定的按鍵組合）</span>
          <button type="button" id="btn-reset-hotkeys" class="btn-secondary">恢復預設 F1–F4 / F11</button>
        </h4>
        <div class="form-grid">
          <div class="field">
            <label>切換桌面鎖定穿透／一般視窗</label>
            <input type="text" readonly class="hotkey-input" data-hotkey-field="toggle_mode" value="${_esc(c.hotkeys?.toggle_mode ?? "F1")}" placeholder="點此按下快捷鍵（BackSpace 清除）" />
          </div>
          <div class="field">
            <label>擷取螢幕 AI 視覺分析</label>
            <input type="text" readonly class="hotkey-input" data-hotkey-field="vision_capture" value="${_esc(c.hotkeys?.vision_capture ?? "F2")}" placeholder="點此按下快捷鍵（BackSpace 清除）" />
          </div>
          <div class="field">
            <label>切換滑鼠虛化挖空模式</label>
            <input type="text" readonly class="hotkey-input" data-hotkey-field="toggle_ghost" value="${_esc(c.hotkeys?.toggle_ghost ?? "F3")}" placeholder="點此按下快捷鍵（BackSpace 清除）" />
          </div>
          <div class="field">
            <label>切換極簡純角色模式／呼出輸入框</label>
            <input type="text" readonly class="hotkey-input" data-hotkey-field="toggle_minimal" value="${_esc(c.hotkeys?.toggle_minimal ?? "F4")}" placeholder="點此按下快捷鍵（BackSpace 清除）" />
          </div>
          <div class="field">
            <label>無邊框全螢幕切換</label>
            <input type="text" readonly class="hotkey-input" data-hotkey-field="toggle_fullscreen" value="${_esc(c.hotkeys?.toggle_fullscreen ?? "F11")}" placeholder="點此按下快捷鍵（BackSpace 清除）" />
          </div>
        </div>
        <div class="resource-desc">
          支援單鍵（如 <code>F1</code>–<code>F12</code>）或組合鍵（如 <code>Alt+Space</code>、<code>Ctrl+Shift+H</code>）。儲存後會立即重新註冊，無須重啟程式。
        </div>
      </div>

      <div class="section-card">
        <h4>
          <span class="icon-heading">${icon("mouse-pointer-click", 15)}AI 電腦操控（方案 B：視覺＋Windows UIA・預設關閉）</span>
          <span class="pill-badge ${c.device_control?.enabled ? "accent" : ""}">${c.device_control?.enabled ? "已啟用" : "預設關閉"}</span>
        </h4>
        <div class="toggle-list">
          <label class="toggle-row">
            <span class="toggle-copy">
              <span class="toggle-title">啟用 AI 控制電腦功能（實驗性高權限）</span>
              <span class="toggle-desc">開啟後可透過聊天欄的「電腦操控」按鈕或輸入 <code>/控 任務</code> 讓助理代為操作滑鼠鍵盤；不設步數上限，按 Esc 或移動滑鼠隨時急停。任何軟硬體或資料損壞本專案概不負責。</span>
            </span>
            <span class="switch">
              <input type="checkbox" id="chk-device-control-enabled" ${c.device_control?.enabled ? "checked" : ""} />
              <span class="switch-track"></span>
            </span>
          </label>
          <label class="toggle-row">
            <span class="toggle-copy">
              <span class="toggle-title">允許背景靜默執行 CMD / PowerShell 指令（獨立授權・預設關閉）</span>
              <span class="toggle-desc">像 Agent 一樣在背景無黑框靜默執行指令並讀取輸出結果（適合查找／開啟本機檔案與系統查詢）；刪除與系統修改指令一律強制二次確認，誤刪或損壞電腦本專案概不負責。</span>
            </span>
            <span class="switch">
              <input type="checkbox" id="chk-shell-control-enabled" ${c.device_control?.shell_enabled && c.device_control?.shell_disclaimer_accepted ? "checked" : ""} />
              <span class="switch-track"></span>
            </span>
          </label>
          ${this._toggleRow(
            "device_control.confirm_high_risk",
            c.device_control?.confirm_high_risk !== false,
            "高風險操作前彈出二次確認視窗（推薦開啟）",
            "偵測到刪除檔案、終端機、系統設定、付款／轉帳、關機重啟等操作時先暫停詢問你確認"
          )}
          ${this._toggleRow(
            "device_control.use_vision_in_control",
            c.device_control?.use_vision_in_control !== false,
            "操控時附帶高清截圖（視覺＋UIA 雙重感知）",
            "預設以 1080p (1920px) 高清截圖送給 AI；若選用的是純文字模型，會自動降級為純 UIA 元件樹模式繼續運作"
          )}
          ${this._toggleRow(
            "device_control.annotate_elements",
            c.device_control?.annotate_elements !== false,
            "截圖自動標註 #ID 元件編號與上一步紅圈落點（大幅提升點擊準確率）",
            "於送給 AI 的截圖自動標記青藍色輸入框、橘色按鈕編號與 LAST 紅圈落點，避免點偏或鬼打牆"
          )}
          ${this._toggleRow(
            "device_control.multi_monitor",
            c.device_control?.multi_monitor !== false,
            "跨多螢幕支援（副螢幕也能截圖與操控）",
            "改用全虛擬桌面擷取並自動對應副螢幕負座標，雙螢幕／多螢幕環境皆可操作"
          )}
          ${this._toggleRow(
            "device_control.instant_shortcuts",
            c.device_control?.instant_shortcuts !== false,
            "常用指令 0.1 秒本地直達（免等 AI、零 Token）",
            "開記事本／計算機／網頁搜尋、調大調小音量、靜音、播放暫停與切歌由本機 0.1 秒直接完成"
          )}
          ${this._toggleRow(
            "device_control.redact_password_windows",
            c.device_control?.redact_password_windows !== false,
            "並排密碼管理器截圖自動塗黑（隱私防護）",
            "掃描所有可見視窗，送給 AI 前自動於截圖上將 Bitwarden / 1Password / KeePass / 瀏覽器密碼管理員與單一密碼框塗黑遮蔽"
          )}
          <label class="toggle-row">
            <span class="toggle-copy">
              <span class="toggle-title">反作弊遊戲自動禁控鎖（預設開啟・強烈推薦）</span>
              <span class="toggle-desc">自動偵測全螢幕遊戲與主流反作弊進程（Vanguard、EAC、BattlEye、騰訊 ACE / SGuard、HoYoKProtect、網易 NEAC、EA AntiCheat、FACEIT 等）；偵測到即禁止啟動或立即中止 AI 操控，避免帳號誤封。</span>
            </span>
            <span class="switch">
              <input type="checkbox" id="chk-anticheat-guard" ${c.device_control?.block_during_anticheat_games !== false ? "checked" : ""} />
              <span class="switch-track"></span>
            </span>
          </label>
        </div>
        <div id="anticheat-live-status" class="hidden"></div>
        <div class="field">
          <label>控機截圖解析度</label>
          ${this._renderAspectResolutionControl("device_control.screenshot_max_width", c.device_control?.screenshot_max_width ?? 1920)}
        </div>
        <div class="field">
          <label>操控運作模式（可選背景不搶滑鼠或只指不點引導）</label>
          ${this._customSelect("device_control.control_mode", c.device_control?.control_mode || "auto", [
            { value: "auto", label: "智慧混合（優先 UIA 背景免搶滑鼠，不支援時自動切換前台鍵鼠）" },
            { value: "background", label: "純背景操控（僅 UIA Invoke/SetValue，絕不移動你的滑鼠游標）" },
            { value: "guide", label: "只指不點引導模式（僅在螢幕畫發光框指給你自己點，絕不碰鍵鼠）" },
          ])}
        </div>
        <div class="field">
          <label>每步操作緩衝間隔 (<span id="lbl-ctrl-delay">${c.device_control?.action_delay_ms ?? 600}</span> ms)</label>
          <input type="range" min="150" max="3000" step="50" value="${c.device_control?.action_delay_ms ?? 600}" data-bind-int="device_control.action_delay_ms" data-label="lbl-ctrl-delay" />
        </div>
      </div>

      <div class="section-card">
        <h4>
          <span class="icon-heading">${icon("download", 15)}版本檢查與更新</span>
          <span class="pill-badge accent">目前版本 v${_esc(this.app.appVersion || "2.7.2")}</span>
        </h4>
        <div class="toggle-list">
          ${this._toggleRow(
            "system.auto_check_updates",
            c.system?.auto_check_updates !== false,
            "每次開啟時自動檢查新版本",
            "啟動時於背景檢查 GitHub Releases 是否有新版；發現更新僅溫和彈窗提示，絕不強制更新"
          )}
        </div>
        <div class="chip-group">
          <button type="button" id="btn-check-update-now" class="btn-secondary btn-with-icon">${icon("refresh-cw", 13)}立即手動檢查更新</button>
          ${c.system?.skipped_update_version ? `<button type="button" id="btn-clear-skipped-update" class="btn-secondary">清除已略過版本 (${_esc(c.system.skipped_update_version)})</button>` : ""}
        </div>
        <div id="update-check-status" class="resource-desc">${c.system?.skipped_update_version ? `目前已略過 ${_esc(c.system.skipped_update_version)} 的自動彈窗提醒，點擊「立即手動檢查更新」仍可隨時查看。` : ""}</div>
      </div>

      <div class="section-card">
        <h4 class="icon-heading">${icon("monitor", 15)}系統啟動與遊戲省電感知</h4>
        <div class="toggle-list">
          ${this._toggleRow(
            "system.auto_start",
            c.system?.auto_start,
            "Windows 開機自動啟動",
            "登入桌面後自動常駐啟動 Hanser 助理"
          )}
          ${this._toggleRow(
            "system.game_mode_enabled",
            c.system?.game_mode_enabled !== false,
            "全螢幕遊戲／影片自動省電",
            "偵測到全螢幕應用程式時自動暫停待機語音並降低 3D 幀率"
          )}
        </div>
        <div class="field">
          <label>省電模式幀率上限 (<span id="lbl-gfps">${c.system?.game_mode_fps ?? 15}</span> FPS，0 = 完全暫停繪製)</label>
          <input type="range" min="0" max="60" step="5" value="${c.system?.game_mode_fps ?? 15}" data-bind-int="system.game_mode_fps" data-label="lbl-gfps" />
        </div>
      </div>

      <div class="section-card">
        <h4 class="icon-heading">${icon("video", 15)}鏡頭視角與視窗位置</h4>
        <div class="chip-group">
          <button type="button" id="btn-reset-camera" class="btn-secondary">重設預設鏡頭視角</button>
          <button type="button" id="btn-save-camera-now" class="btn-secondary">記錄目前拖曳好的鏡頭視角</button>
          <button type="button" id="btn-reopen-onboarding" class="btn-secondary btn-with-icon">${icon("sparkles", 13)}開啟 3 步驟新手引導</button>
        </div>
        <div class="resource-desc">
          一般視窗模式下可用左鍵旋轉鏡頭、右鍵平移、滾輪縮放。
        </div>
      </div>
    `;
    this._wireBindings();

    // Instant UI language switch & binding
    this.bodyEl.querySelectorAll("[data-ui-lang]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const langId = btn.dataset.uiLang;
        if (!this.draftConfig.system) this.draftConfig.system = {};
        this.draftConfig.system.ui_language = langId;
        this.app.applyUiLanguage(langId, true);
        this.renderTab();
      });
    });

    // Instant UI theme preview & binding
    this.bodyEl.querySelectorAll("[data-ui-theme]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const themeId = btn.dataset.uiTheme;
        if (!this.draftConfig.system) this.draftConfig.system = {};
        this.draftConfig.system.ui_theme = themeId;
        this.app.applyUiTheme(themeId, false);
        this.bodyEl.querySelectorAll("[data-ui-theme]").forEach((b) => {
          b.classList.toggle("active", b.dataset.uiTheme === themeId);
        });
      });
    });

    // Hotkey recorder inputs
    if (!this.draftConfig.hotkeys) {
      this.draftConfig.hotkeys = {
        toggle_mode: "F1",
        vision_capture: "F2",
        toggle_ghost: "F3",
        toggle_minimal: "F4",
        toggle_fullscreen: "F11",
      };
    }
    this.bodyEl.querySelectorAll(".hotkey-input").forEach((inp) => {
      inp.addEventListener("keydown", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const field = inp.dataset.hotkeyField;
        if (e.key === "Backspace" || e.key === "Delete") {
          inp.value = "";
          this.draftConfig.hotkeys[field] = "";
          return;
        }
        const combo = formatKeyEventCombo(e);
        if (!combo) return;
        inp.value = combo;
        this.draftConfig.hotkeys[field] = combo;
      });
    });

    document.getElementById("btn-reset-hotkeys")?.addEventListener("click", () => {
      this.draftConfig.hotkeys = {
        toggle_mode: "F1",
        vision_capture: "F2",
        toggle_ghost: "F3",
        toggle_minimal: "F4",
        toggle_fullscreen: "F11",
      };
      this._renderWindowTab();
      this.app.showToast("已重設為預設快捷鍵 F1–F4 / F11（點擊儲存並套用生效）", "info");
    });

    document.getElementById("chk-device-control-enabled")?.addEventListener("change", async (e) => {
      const box = e.currentTarget;
      if (!this.draftConfig.device_control) {
        this.draftConfig.device_control = {
          enabled: false,
          disclaimer_accepted: false,
          confirm_high_risk: true,
          use_vision_in_control: true,
          action_delay_ms: 600,
        };
      }
      if (box.checked) {
        // Always require explicit disclaimer confirmation when turning ON from OFF
        box.checked = false;
        const agreed = await this.app.openControlDisclaimerModal();
        if (agreed) {
          box.checked = true;
          this.draftConfig.device_control.enabled = true;
          this.draftConfig.device_control.disclaimer_accepted = true;
          this.app.showToast("已同意免責聲明，請點擊下方「儲存並套用」正式啟用電腦操控功能。", "info", 4200);
        }
      } else {
        this.draftConfig.device_control.enabled = false;
      }
    });

    document.getElementById("chk-shell-control-enabled")?.addEventListener("change", async (e) => {
      const box = e.currentTarget;
      if (!this.draftConfig.device_control) {
        this.draftConfig.device_control = { shell_enabled: false, shell_disclaimer_accepted: false };
      }
      if (box.checked) {
        box.checked = false;
        const agreed = await this.app.openShellDisclaimerModal();
        if (agreed) {
          box.checked = true;
          this.draftConfig.device_control.shell_enabled = true;
          this.draftConfig.device_control.shell_disclaimer_accepted = true;
          this.app.showToast("已同意背景指令風險聲明，請點擊下方「儲存並套用」正式啟用。", "info", 4200);
        }
      } else {
        this.draftConfig.device_control.shell_enabled = false;
      }
    });

    // Live check if any anti-cheat/game process is currently detected
    fetch("/api/control/status")
      .then((r) => r.json())
      .then((st) => {
        const box = document.getElementById("anticheat-live-status");
        if (!box) return;
        const hit = st?.anticheat_detected;
        if (hit && hit.reason) {
          box.className = "anticheat-live-alert";
          box.innerHTML = `${icon("triangle-alert", 16, "danger-warning-icon")}<span><strong>防封號禁控鎖生效中：</strong>${_esc(hit.reason)}，已自動鎖定 AI 電腦操控。</span>`;
        } else {
          box.className = "hidden";
          box.innerHTML = "";
        }
      })
      .catch(() => {});

    document.getElementById("chk-anticheat-guard")?.addEventListener("change", async (e) => {
      const box = e.currentTarget;
      if (!this.draftConfig.device_control) {
        this.draftConfig.device_control = { block_during_anticheat_games: true, anticheat_override_accepted: false };
      }
      if (!box.checked) {
        // Switching OFF anti-cheat protection requires explicit red warning confirmation!
        box.checked = true;
        const confirmed = await this.app.openAntiCheatOverrideModal();
        if (confirmed) {
          box.checked = false;
          this.draftConfig.device_control.block_during_anticheat_games = false;
          this.draftConfig.device_control.anticheat_override_accepted = true;
          this.app.showToast("已確認解除反作弊遊戲禁控鎖（請點擊「儲存並套用」，遊玩線上遊戲時請務必自行關閉控機）", "error", 5200, "triangle-alert");
        }
      } else {
        this.draftConfig.device_control.block_during_anticheat_games = true;
        this.app.showToast("已恢復開啟反作弊遊戲自動禁控鎖", "success", 3200);
      }
    });

    document.getElementById("btn-check-update-now")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      const statusEl = document.getElementById("update-check-status");
      btn.disabled = true;
      if (statusEl) statusEl.textContent = "正在連線 GitHub 檢查最新版本...";
      const res = await this.app.checkForUpdates(true);
      btn.disabled = false;
      if (statusEl) {
        if (!res?.ok) {
          statusEl.textContent = res?.error || "檢查失敗，請稍後再試。";
        } else if (res.has_update) {
          statusEl.textContent = `發現新版本 ${res.latest_tag}（目前為 v${res.current_version}），已開啟更新提示視窗。`;
        } else {
          statusEl.textContent = `目前已是最新版本（v${res.current_version}）。`;
        }
      }
    });

    document.getElementById("btn-clear-skipped-update")?.addEventListener("click", async () => {
      if (!this.draftConfig.system) this.draftConfig.system = {};
      this.draftConfig.system.skipped_update_version = "";
      try {
        await fetch("/api/config", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ system: { skipped_update_version: "" } }),
        });
        if (this.app.config?.system) this.app.config.system.skipped_update_version = "";
      } catch {}
      this._renderWindowTab();
      this.app.showToast("已清除略過版本紀錄", "info");
    });

    document.getElementById("btn-reset-camera")?.addEventListener("click", () => {
      this.app.stage.resetCamera();
      this.draftConfig.camera = this.app.stage.getCameraState();
      this.app.showToast("已重設鏡頭視角", "info");
    });
    document.getElementById("btn-save-camera-now")?.addEventListener("click", () => {
      this.draftConfig.camera = this.app.stage.getCameraState();
      this.app.showToast("已抓取目前鏡頭座標，點擊「儲存並套用」即可永久記住", "info");
    });
    document.getElementById("btn-reopen-onboarding")?.addEventListener("click", () => {
      this.close();
      this.app.onboarding.open();
    });
  }

  _renderMemoryTab() {
    const m = this.memoryData || { persona: {}, long_term_facts: [], summaries: [], journals: [], short_term: [] };
    const p = m.persona || {};
    const c = this.draftConfig;
    const journals = m.journals || [];

    this.bodyEl.innerHTML = `
      <div class="section-card">
        <h4 class="icon-heading">${icon("sparkles", 15)}角色人設與說話風格（同步儲存於目前角色卡）</h4>
        <div class="form-grid">
          <div class="field">
            <label>角色名稱</label>
            <input type="text" id="p-name" value="${_esc(p.name || "Hanser")}" />
          </div>
          <div class="field">
            <label>對你的稱呼</label>
            <input type="text" id="p-nick" value="${_esc(p.user_nickname || "毛怪")}" />
          </div>
        </div>
        <div class="field">
          <label>角色背景設定</label>
          <textarea id="p-bg">${_esc(p.background || "")}</textarea>
        </div>
        <div class="field">
          <label>說話風格</label>
          <textarea id="p-style">${_esc(p.speaking_style || "")}</textarea>
        </div>
        <div class="field">
          <label>額外互動準則</label>
          <textarea id="p-extra">${_esc(p.extra_instructions || "")}</textarea>
        </div>
      </div>

      <div class="section-card">
        <h4>
          <span class="icon-heading">${icon("book-open", 15)}角色每日日記 (${journals.length} 篇)</span>
          <button type="button" id="btn-gen-journal" class="btn-primary btn-with-icon">${icon("sparkles", 13)}立即撰寫今日日記</button>
        </h4>
        <div class="resource-desc">
          角色會以自己的第一人稱口吻記錄今天和你聊過的事，最新日記也會作為溫柔的情感背景注入後續對話。
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${
            journals.length === 0
              ? `<div class="resource-desc">還沒有日記，點右上角「立即撰寫今日日記」讓 ${_esc(p.name || "Hanser")} 寫下第一篇吧！</div>`
              : journals
                  .map(
                    (j) => `
              <div class="journal-card">
                <div class="journal-head">
                  <div class="chip-group">
                    <span class="pill-badge accent">${_esc(j.date)}</span>
                    <strong>${_esc(j.title)}</strong>
                    <span class="pill-badge">${_esc(j.character_name || "Hanser")}</span>
                  </div>
                  <button type="button" class="btn-danger mini-btn" data-del-journal="${_esc(j.id)}">刪除</button>
                </div>
                <div class="journal-body">${_esc(j.content)}</div>
              </div>`
                  )
                  .join("")
          }
        </div>
      </div>

      <div class="section-card">
        <h4>
          <span class="icon-heading">${icon("brain", 15)}SQLite FTS5 檢索式長期記憶 (${(m.long_term_facts || []).length} 筆)</span>
          <div style="display:flex;gap:6px;">
            <button type="button" id="btn-compact-mem" class="btn-secondary">立即壓縮摘要對話</button>
            <button type="button" id="btn-clear-all-mem" class="btn-danger">清除全部記憶</button>
          </div>
        </h4>
        <div class="resource-desc">
          已啟用本機 SQLite FTS5 語意關鍵字檢索（0 額外套件）：對話超過 ${c.memory?.auto_summarize_threshold ?? 24} 則會自動壓縮上下文，每次對話只精準撈出最相關的 ${c.memory?.max_retrieved_facts ?? 12} 筆長期記憶送入 AI，省 Token 且記憶量無上限。
        </div>
        <div style="display:flex;gap:8px;">
          <input type="text" id="mem-search-input" class="inline-text-input" value="${_esc(this.memorySearchQuery)}" placeholder="輸入關鍵字測試 SQLite FTS5 記憶檢索（例如：遊戲、拉麵、工作）" />
          <button type="button" id="btn-search-mem" class="btn-secondary">檢索</button>
          ${this.memorySearchResults ? `<button type="button" id="btn-clear-search" class="text-btn">顯示全部</button>` : ""}
        </div>
        ${
          this.memorySearchResults
            ? `<div class="provider-box">
                <div class="resource-title" style="margin-bottom:6px;">檢索結果 (${this.memorySearchResults.length} 筆)</div>
                ${
                  this.memorySearchResults.length === 0
                    ? `<div class="resource-desc">找不到相關記憶。</div>`
                    : this.memorySearchResults
                        .map(
                          (h) => `
                    <div class="resource-row">
                      <div class="resource-info">
                        <div class="resource-title">${_esc(h.content)}</div>
                        <div class="resource-desc">${_esc(h.kind)} · ${_esc(h.category)} · 相關度 ${h.score}</div>
                      </div>
                    </div>`
                        )
                        .join("")
                }
              </div>`
            : ""
        }
        <div style="display:flex;gap:8px;">
          <input type="text" id="new-fact-input" class="inline-text-input" placeholder="新增想讓角色永遠記住的事（例如：我喜歡喝無糖綠茶）" />
          <button type="button" id="btn-add-fact" class="btn-primary">新增</button>
        </div>
        <div id="facts-list" style="display:flex;flex-direction:column;gap:7px;">
          ${
            (m.long_term_facts || []).length === 0
              ? `<div class="resource-desc">尚無長期記憶，聊天時告訴角色你的喜好或在上方手動新增。</div>`
              : (m.long_term_facts || [])
                  .map(
                    (f) => `
              <div class="resource-row">
                <div class="resource-info">
                  <div class="resource-title">${_esc(f.content)}</div>
                  <div class="resource-desc">${_esc(f.category)} · ${_esc(f.created_at)}</div>
                </div>
                <button type="button" class="btn-danger" data-del-fact="${f.id}">刪除</button>
              </div>`
                  )
                  .join("")
          }
        </div>
      </div>

      <div class="section-card">
        <h4 class="icon-heading">${icon("file-text", 15)}歷史對話壓縮摘要 (${(m.summaries || []).length} 筆)</h4>
        ${
          (m.summaries || []).length === 0
            ? `<div class="resource-desc">目前沒有自動整理的摘要（短期對話共 ${(m.short_term || []).length} 則訊息，超過 ${c.memory?.auto_summarize_threshold ?? 24} 則會自動壓縮）。</div>`
            : (m.summaries || [])
                .map(
                  (s) => `
            <div class="resource-row">
              <div class="resource-info">
                <div class="resource-title">${_esc(s.content)}</div>
                <div class="resource-desc">${_esc(s.created_at)}</div>
              </div>
              <button type="button" class="btn-danger" data-del-fact="${s.id}">刪除</button>
            </div>`
                )
                .join("")
        }
      </div>
    `;

    const bindPersona = (id, key) => {
      document.getElementById(id)?.addEventListener("input", (e) => {
        this.memoryData.persona[key] = e.target.value;
      });
    };
    bindPersona("p-name", "name");
    bindPersona("p-nick", "user_nickname");
    bindPersona("p-bg", "background");
    bindPersona("p-style", "speaking_style");
    bindPersona("p-extra", "extra_instructions");

    document.getElementById("btn-add-fact")?.addEventListener("click", async () => {
      const inp = document.getElementById("new-fact-input");
      const val = (inp.value || "").trim();
      if (!val) return;
      const resp = await fetch("/api/memory/facts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content: val, category: "user_info" }),
      });
      if (resp.ok) {
        await this._refreshAuxData();
        this.renderTab();
        this.app.showToast("已加入長期記憶", "success");
      }
    });

    this.bodyEl.querySelectorAll("[data-del-fact]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await fetch(`/api/memory/facts/${btn.dataset.delFact}`, { method: "DELETE" });
        await this._refreshAuxData();
        this.renderTab();
      });
    });

    document.getElementById("btn-compact-mem")?.addEventListener("click", async () => {
      this.app.showToast("正在安全整理並摘要歷史對話...", "info");
      const res = await fetch("/api/memory/summarize", { method: "POST" }).then((r) => r.json());
      await this._refreshAuxData();
      this.renderTab();
      this.app.showToast(res.compacted ? "對話摘要整理完成！" : res.message || "無須整理", "success");
    });

    document.getElementById("btn-clear-all-mem")?.addEventListener("click", async () => {
      if (!confirm("確定要清除所有短期對話、長期記憶、日記與摘要嗎？（角色人設會保留）")) return;
      await fetch("/api/memory/all", { method: "DELETE" });
      this.memorySearchResults = null;
      this.memorySearchQuery = "";
      await this._refreshAuxData();
      this.app.recentMessages = [];
      this.app.renderHistory();
      this.renderTab();
      this.app.showToast("已清除所有對話與長期記憶", "info");
    });

    document.getElementById("btn-gen-journal")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      this.app.showToast("正在撰寫今日角色日記...", "info");
      try {
        const resp = await fetch("/api/memory/journal/generate", { method: "POST" });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.detail || "日記撰寫失敗");
        await this._refreshAuxData();
        this.renderTab();
        this.app.showToast(`今日日記「${data.journal?.title || ""}」已完成！`, "success", 3600, "book-open");
      } catch (err) {
        this.app.showToast(err.message, "error");
        btn.disabled = false;
      }
    });

    this.bodyEl.querySelectorAll("[data-del-journal]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        await fetch(`/api/memory/journal/${encodeURIComponent(btn.dataset.delJournal)}`, { method: "DELETE" });
        await this._refreshAuxData();
        this.renderTab();
      });
    });

    document.getElementById("btn-search-mem")?.addEventListener("click", async () => {
      const q = document.getElementById("mem-search-input")?.value.trim() || "";
      this.memorySearchQuery = q;
      if (!q) {
        this.memorySearchResults = null;
        this.renderTab();
        return;
      }
      const res = await fetch(`/api/memory/search?q=${encodeURIComponent(q)}`).then((r) => r.json());
      this.memorySearchResults = res.results || [];
      this.renderTab();
    });

    document.getElementById("btn-clear-search")?.addEventListener("click", () => {
      this.memorySearchResults = null;
      this.memorySearchQuery = "";
      this.renderTab();
    });
  }

  _renderModelsTab() {
    const inv = this.modelsData;
    if (!inv) {
      this.bodyEl.innerHTML = `<div class="resource-desc">載入模型清單中...</div>`;
      return;
    }

    const aiLabels = {
      gemini: "Gemini 雲端 AI",
      deepseek: "DeepSeek 雲端 AI",
      openai: "OpenAI 雲端 AI",
      local_llm: "本機離線 LLM",
      custom: "自訂相容 AI",
    };
    const ttsLabels = {
      fish_audio: "Fish Audio 語音",
      siliconflow: "矽基流動 CosyVoice",
      minimax: "MiniMax 海螺語音",
      remote_first: "遠端優先 GPT-SoVITS",
      remote_only: "遠端 GPT-SoVITS",
      local_only: "本機 GPT-SoVITS",
      off: "純文字不發聲",
    };
    const curAiTag = aiLabels[this.draftConfig.ai?.provider] || "雲端 AI";
    const curTtsTag =
      !this.draftConfig.tts?.enabled || this.draftConfig.tts?.mode === "off"
        ? "純文字不發聲"
        : (ttsLabels[this.draftConfig.tts?.mode] || this.draftConfig.tts?.mode);
    const curSttTag = !this.draftConfig.stt?.enabled
      ? "關閉語音輸入"
      : (this.draftConfig.stt?.engine === "faster-whisper" ? "離線 Faster-Whisper" : "Google 語音輸入");
    const customTags = [curAiTag, curTtsTag, curSttTag];
    if (this.draftConfig.stt?.enabled && this.draftConfig.stt?.hands_free_enabled) customTags.push("免按鍵連續對話");
    if (this.draftConfig.vision?.enabled !== false) customTags.push("F2 視覺分析");
    if (this.draftConfig.device_control?.enabled) customTags.push("AI 電腦操控");
    if (this.draftConfig.device_control?.enabled && this.draftConfig.device_control?.shell_enabled) {
      customTags.push("後台指令模式");
    }
    const isCustomEdition = this.draftConfig.edition === "custom";

    this.bodyEl.innerHTML = `
      <div class="section-card">
        <h4 class="icon-heading">${icon("layers", 15)}功能版本方案</h4>
        <div class="edition-grid">
          ${inv.editions
            .map(
              (ed) => `
            <div class="edition-card ${this.draftConfig.edition === ed.id ? "active" : ""}" data-select-edition="${ed.id}">
              <div class="resource-title icon-heading">${_esc(ed.name)} ${this.draftConfig.edition === ed.id ? icon("check", 14, "accent-icon") : ""}</div>
              <div class="resource-desc">${_esc(ed.description)}</div>
              <div class="chip-group" style="margin-top:4px;">
                ${ed.features.map((f) => `<span class="pill-badge">${_esc(f)}</span>`).join("")}
              </div>
            </div>`
            )
            .join("")}
          <div class="edition-card ${isCustomEdition ? "active" : ""}" data-select-edition="custom">
            <div class="resource-title icon-heading">自訂版 ${isCustomEdition ? icon("check", 14, "accent-icon") : ""}</div>
            <div class="resource-desc">依你在各設定分頁自由混搭的 AI 模型、語音合成、語音辨識與互動功能組合，下方標籤會隨目前設定自動更新。</div>
            <div class="chip-group" style="margin-top:4px;">
              ${customTags.map((t) => `<span class="pill-badge">${_esc(t)}</span>`).join("")}
            </div>
          </div>
        </div>
      </div>

      <div class="section-card">
        <h4 class="icon-heading">${icon("globe", 15)}擴充與模型下載來源（支援國際官方與中國大陸直連鏡像）</h4>
        <div class="field">
          <label>下載線路選擇（同時套用於本機 GPT-SoVITS 整合包與 Faster-Whisper 離線模型）</label>
          ${this._customSelect("system.download_mirror", this.draftConfig.system?.download_mirror || "auto", [
            { value: "auto", label: "自動偵測（優先國際官方源，無法連線自動切中國大陸鏡像 hf-mirror.com）" },
            { value: "cn_mirror", label: "中國大陸直連鏡像 (hf-mirror.com・免代理推薦)" },
            { value: "official", label: "國際官方源 (GitHub / HuggingFace)" },
          ])}
        </div>
      </div>

      ${this._renderLocalSovitsExtensionCard()}

      <div class="section-card">
        <h4 class="icon-heading">${icon("mic", 15)}離線語音辨識模型 (Faster-Whisper)</h4>
        ${inv.whisper_models
          .map(
            (m) => `
          <div class="resource-row">
            <div class="resource-info">
              <div class="resource-title">
                ${_esc(m.name)}
                <span class="pill-badge ${m.installed ? "accent" : ""}">${
              m.downloading ? "下載中..." : m.installed ? `已安裝 (${m.installed_size})` : `未安裝 (${m.estimated_size})`
            }</span>
                ${m.in_use ? `<span class="pill-badge">使用中</span>` : ""}
              </div>
              <div class="resource-desc">${_esc(m.purpose)}</div>
            </div>
            <div class="resource-actions">
              ${
                !m.installed
                  ? `<button type="button" class="btn-primary" data-dl-model="${m.id}" ${m.downloading ? "disabled" : ""}>下載安裝</button>`
                  : `
                    <button type="button" class="btn-secondary" data-verify-model="${m.id}">檢查完整性</button>
                    <button type="button" class="btn-danger" data-remove-model="${m.id}">移除</button>
                  `
              }
            </div>
          </div>`
          )
          .join("")}
      </div>

      <div class="section-card">
        <h4 class="icon-heading">${icon("palette", 15)}現有角色與語音素材資產（保留授權、不隨意刪除）</h4>
        ${inv.pmx_models
          .map(
            (p) => `
          <div class="resource-row">
            <div class="resource-info">
              <div class="resource-title">${_esc(p.name)} <span class="pill-badge accent">已就緒 (${p.size_label})</span></div>
              <div class="resource-desc">${_esc(p.purpose)}</div>
            </div>
            <button type="button" class="btn-secondary" data-verify-model="${p.id}">驗證</button>
          </div>`
          )
          .join("")}
        ${inv.tts_resources
          .map(
            (t) => `
          <div class="resource-row">
            <div class="resource-info">
              <div class="resource-title">${_esc(t.name)} <span class="pill-badge accent">${t.installed ? `已就緒 (${t.installed_size})` : "缺失"}</span></div>
              <div class="resource-desc">${_esc(t.purpose)}</div>
            </div>
            <button type="button" class="btn-secondary" data-verify-model="${t.id}">驗證</button>
          </div>`
          )
          .join("")}
        <div class="resource-desc">
          VMD 動作檔：${inv.vmd_motions.length} 個 ｜ 待機語音：${inv.idle_voices_count} 段 (${inv.idle_voices_size})
        </div>
      </div>
    `;

    this.bodyEl.querySelectorAll("[data-select-edition]").forEach((card) => {
      card.addEventListener("click", async () => {
        const ed = card.dataset.selectEdition;
        if (ed === "custom") {
          this.app.showToast("可在「AI 與視覺」、「語音與克隆」等分頁自由混搭設定，儲存後會自動套用自訂版！", "info", 3200);
          return;
        }
        const resp = await fetch("/api/config/edition", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ edition: ed }),
        });
        const data = await resp.json();
        if (resp.ok) {
          this.app.applyConfig(data.config);
          this.draftConfig = structuredClone(data.config);
          await this._refreshAuxData();
          this.renderTab();
          this.app.showToast("已切換功能版本方案！", "success");
        }
      });
    });

    this.bodyEl.querySelectorAll("[data-dl-model]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.dlModel;
        btn.disabled = true;
        btn.textContent = "下載中...";
        this.app.showToast(`開始下載 ${id}，請稍候...`, "info");
        try {
          const resp = await fetch("/api/models/download", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ model_id: id }),
          });
          const data = await resp.json();
          if (!resp.ok) throw new Error(data.detail || "下載失敗");
          this.app.showToast(data.message, "success");
        } catch (err) {
          this.app.showToast(err.message, "error");
        } finally {
          await this._refreshAuxData();
          this.renderTab();
        }
      });
    });

    this.bodyEl.querySelectorAll("[data-verify-model]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.verifyModel;
        const res = await fetch("/api/models/verify", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model_id: id }),
        }).then((r) => r.json());
        this.app.showToast(res.detail, res.ok ? "success" : "error");
      });
    });

    this.bodyEl.querySelectorAll("[data-remove-model]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const id = btn.dataset.removeModel;
        let res = await fetch("/api/models/remove", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ model_id: id, force: false }),
        }).then((r) => r.json());

        if (res.requires_confirmation) {
          if (!confirm(`${res.message}\n依賴項目：${(res.dependencies || []).join("、")}`)) {
            return;
          }
          res = await fetch("/api/models/remove", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ model_id: id, force: true }),
          }).then((r) => r.json());
        }
        this.app.showToast(res.message || "操作完成", res.removed ? "success" : "info");
        await this._refreshAuxData();
        this.renderTab();
      });
    });

    this._wireBindings();
    this._wireLocalSovitsEvents();
  }

  _renderLocalSovitsExtensionCard() {
    const sv = this.sovitsStatus;
    const c = this.draftConfig;
    const w = sv?.weights || {};
    const dl = sv?.download_state || { status: "idle", progress: 0, detail: "" };
    const isBusy = dl.status === "downloading" || dl.status === "extracting";

    return `
      <div class="section-card">
        <h4>
          <span class="icon-heading">${icon("server", 15)}本機 GPT-SoVITS 語音擴充（選配・零設定自動掛載權重）</span>
          <span class="pill-badge ${sv?.service_reachable || sv?.installed ? "accent" : ""}">
            ${sv?.service_reachable ? "本機 9880 運行中" : sv?.installed ? "整合包已安裝" : "尚未安裝（不預裝）"}
          </span>
        </h4>
        <div class="resource-desc">
          打包主程式不含 GPT-SoVITS（維持輕量）。需要使用本機免費離線 Hanser 聲音時，在此下載整合包或指定現有目錄；啟動時程式會自動開啟 <code>${_esc(
            sv?.local_url || c.tts.local_url
          )}</code> 並自動載入 Hanser 專訓權重與 <code>voice/ref.wav</code>，完全不用手動改參數。
        </div>

        <div class="resource-row">
          <div class="resource-info">
            <div class="resource-title">自動偵測到的 Hanser 專訓權重與參考音檔</div>
            <div class="chip-group" style="margin-top:6px;">
              <span class="pill-badge ${w.gpt_found ? "accent" : ""}">GPT 權重：${
      w.gpt_found ? `${_esc(w.gpt_name)} (${_esc(w.gpt_size)})` : "未放置（將用底模）"
    }</span>
              <span class="pill-badge ${w.sovits_found ? "accent" : ""}">SoVITS 權重：${
      w.sovits_found ? `${_esc(w.sovits_name)} (${_esc(w.sovits_size)})` : "未放置（將用底模）"
    }</span>
              <span class="pill-badge ${w.ref_found ? "accent" : ""}">參考音檔：${
      w.ref_found ? _esc(w.ref_name) : "缺失"
    }</span>
            </div>
          </div>
        </div>

        <div class="toggle-list">
          ${this._toggleRow(
            "tts.auto_start_local_sovits",
            c.tts.auto_start_local_sovits !== false,
            "使用本機 SoVITS 時自動背景啟動並載入權重",
            "關閉 Hanser 助理時會自動結束背景服務並釋放顯存"
          )}
        </div>

        <div class="field">
          <label>現有本機 GPT-SoVITS 資料夾路徑（選填，留空則自動使用本地 data/extensions/gpt-sovits）</label>
          <input type="text" placeholder="若電腦裡已有解壓好的 GPT-SoVITS 整合包，直接貼上資料夾路徑即可免重複下載" value="${_esc(
            c.tts.local_sovits_dir || ""
          )}" data-bind="tts.local_sovits_dir" />
        </div>

        ${
          isBusy || dl.detail
            ? `
          <div class="provider-box" style="margin-top:2px;">
            <div class="progress-bar"><div id="sovits-progress-fill" class="progress-fill" style="width:${Math.max(
              0,
              Math.min(100, Number(dl.progress) || 0)
            )}%"></div></div>
            <div id="sovits-progress-text" class="resource-desc" style="margin-top:6px;">${_esc(dl.detail || "準備中...")}</div>
          </div>`
            : ""
        }

        <div class="chip-group">
          ${
            !sv?.installed
              ? isBusy
                ? `<button type="button" id="btn-sovits-cancel-dl" class="btn-danger">取消下載（保留續傳檔）</button>`
                : `<button type="button" id="btn-sovits-download" class="btn-primary btn-with-icon">${icon(
                    "upload",
                    14
                  )}程式內自動下載並安裝 GPT-SoVITS 整合包</button>`
              : sv?.service_reachable
                ? `<button type="button" id="btn-sovits-reload-weights" class="btn-secondary btn-with-icon">${icon(
                    "refresh-cw",
                    13
                  )}重新載入 Hanser 權重</button>
                   ${
                     sv?.managed_running
                       ? `<button type="button" id="btn-sovits-stop" class="btn-danger">停止本機 SoVITS 服務</button>`
                       : ""
                   }`
                : `<button type="button" id="btn-sovits-start" class="btn-primary btn-with-icon">${icon(
                    "audio-lines",
                    14
                  )}一鍵啟動本機 SoVITS（自動載入權重並切換）</button>`
          }
          <button type="button" class="btn-link" data-open-url="${_esc(
            sv?.links?.github_releases || "https://github.com/RVC-Boss/GPT-SoVITS/releases"
          )}">${icon("external-link", 12)}GitHub 國際載點</button>
          <button type="button" class="btn-link" data-open-url="${_esc(
            sv?.links?.cn_yuque_docs || "https://www.yuque.com/baicaigongchang1145haoyuangong/ib3g1e"
          )}">${icon("book-open", 12)}中國大陸網盤／官方文件</button>
        </div>
      </div>
    `;
  }

  _wireLocalSovitsEvents() {
    document.getElementById("btn-sovits-download")?.addEventListener("click", async () => {
      try {
        await fetch("/api/config", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            system: { download_mirror: this.draftConfig.system?.download_mirror || "auto" },
            tts: { local_sovits_dir: this.draftConfig.tts.local_sovits_dir || "" },
          }),
        });
        const res = await fetch("/api/sovits/download", { method: "POST" }).then((r) => r.json());
        this.app.showToast(res.message || "已開始下載本機 GPT-SoVITS", "info", 4200);
        await this._refreshAuxData();
        this.renderTab();
      } catch (err) {
        this.app.showToast(`啟動下載失敗：${err.message}`, "error");
      }
    });

    document.getElementById("btn-sovits-cancel-dl")?.addEventListener("click", async () => {
      const res = await fetch("/api/sovits/cancel-download", { method: "POST" }).then((r) => r.json());
      this.app.showToast(res.message || "已取消下載", "info");
      await this._refreshAuxData();
      this.renderTab();
    });

    document.getElementById("btn-sovits-start")?.addEventListener("click", async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.textContent = "正在啟動 9880 並載入 Hanser 權重（約 10～30 秒）...";
      try {
        await fetch("/api/config", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tts: {
              local_sovits_dir: this.draftConfig.tts.local_sovits_dir || "",
              auto_start_local_sovits: this.draftConfig.tts.auto_start_local_sovits !== false,
            },
          }),
        });
        const resp = await fetch("/api/sovits/start", { method: "POST" });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.detail || `HTTP ${resp.status}`);
        if (data.config) {
          this.app.applyConfig(data.config);
          this.draftConfig = structuredClone(data.config);
        }
        this.app.showToast(data.message || "本機 GPT-SoVITS 啟動成功！", "success", 4500);
      } catch (err) {
        this.app.showToast(err.message || "啟動失敗", "error", 5200);
      } finally {
        await this._refreshAuxData();
        this.renderTab();
      }
    });

    document.getElementById("btn-sovits-stop")?.addEventListener("click", async () => {
      const res = await fetch("/api/sovits/stop", { method: "POST" }).then((r) => r.json());
      this.app.showToast(res.message || "已停止本機服務", "info");
      await this._refreshAuxData();
      this.renderTab();
    });

    document.getElementById("btn-sovits-reload-weights")?.addEventListener("click", async () => {
      try {
        const resp = await fetch("/api/sovits/load-weights", { method: "POST" });
        const data = await resp.json();
        if (!resp.ok) throw new Error(data.detail || "載入權重失敗");
        this.app.showToast(data.detail || "已重新載入 Hanser 專訓權重！", "success");
      } catch (err) {
        this.app.showToast(err.message, "error");
      }
    });
  }

  _wireBindings() {
    const setPath = (obj, path, val) => {
      const parts = path.split(".");
      let cur = obj;
      for (let i = 0; i < parts.length - 1; i++) cur = cur[parts[i]];
      cur[parts[parts.length - 1]] = val;
    };

    this.bodyEl.querySelectorAll("[data-bind]").forEach((el) => {
      const ev = el.tagName === "SELECT" ? "change" : "input";
      el.addEventListener(ev, () => setPath(this.draftConfig, el.dataset.bind, el.value));
    });
    this.bodyEl.querySelectorAll("[data-bind-bool]").forEach((el) => {
      el.addEventListener("change", () => setPath(this.draftConfig, el.dataset.bindBool, el.checked));
    });
    this.bodyEl.querySelectorAll("[data-bind-int]").forEach((el) => {
      el.addEventListener("input", () => {
        const val = parseInt(el.value, 10) || 0;
        setPath(this.draftConfig, el.dataset.bindInt, val);
        if (el.dataset.label) {
          const lbl = document.getElementById(el.dataset.label);
          if (lbl) lbl.textContent = String(val);
        }
      });
    });
    this.bodyEl.querySelectorAll("[data-bind-num]").forEach((el) => {
      el.addEventListener("input", () => {
        const num = parseFloat(el.value);
        setPath(this.draftConfig, el.dataset.bindNum, num);
        if (el.dataset.label) {
          const lbl = document.getElementById(el.dataset.label);
          if (lbl) lbl.textContent = String(num);
        }
        if (el.dataset.labelPct) {
          const lbl = document.getElementById(el.dataset.labelPct);
          if (lbl) lbl.textContent = `${Math.round(num * 100)}%`;
        }
        // Live preview ghost radius/feather immediately while dragging slider
        if (el.dataset.bindNum.startsWith("ghost.")) {
          this.app.stage.setGhostConfig(this.draftConfig.ghost);
        }
      });
    });
    this.bodyEl.querySelectorAll("[data-secret]").forEach((el) => {
      el.addEventListener("input", () => {
        if (el.value.trim() === "") {
          delete this.draftSecrets[el.dataset.secret];
        } else {
          this.draftSecrets[el.dataset.secret] = el.value;
        }
      });
    });

    // Wire custom in-DOM dropdowns (never triggers native OS popup window)
    this.bodyEl.querySelectorAll(".cselect").forEach((wrap) => {
      const bindPath = wrap.dataset.cselect;
      const btn = wrap.querySelector(".cselect-btn");
      const lbl = wrap.querySelector(".cselect-label");
      const opts = wrap.querySelectorAll(".cselect-opt");

      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const willOpen = !wrap.classList.contains("open");
        this.bodyEl.querySelectorAll(".cselect.open").forEach((other) => other.classList.remove("open"));
        if (willOpen) wrap.classList.add("open");
      });

      opts.forEach((opt) => {
        opt.addEventListener("click", (e) => {
          e.stopPropagation();
          const val = opt.dataset.value;
          const customRow = this.bodyEl.querySelector(`.res-custom-row[data-res-custom-for="${bindPath}"]`);
          if (val === "__custom__" && customRow) {
            customRow.classList.remove("hidden");
            const wInp = customRow.querySelector(".res-custom-w");
            const nw = Number(customRow.dataset.nativeW || 1920);
            const curW = Math.min(nw, Math.max(640, parseInt(wInp?.value || String(nw), 10) || nw));
            setPath(this.draftConfig, bindPath, curW);
          } else {
            if (customRow) {
              customRow.classList.add("hidden");
              const nw = Number(customRow.dataset.nativeW || 1920);
              const nh = Number(customRow.dataset.nativeH || 1080);
              const numVal = parseInt(val, 10);
              if (!Number.isNaN(numVal)) {
                const wInp = customRow.querySelector(".res-custom-w");
                const hInp = customRow.querySelector(".res-custom-h");
                if (wInp) wInp.value = String(numVal);
                if (hInp) hInp.value = String(Math.round((numVal * nh) / nw));
                setPath(this.draftConfig, bindPath, numVal);
              } else {
                setPath(this.draftConfig, bindPath, val);
              }
            } else {
              setPath(this.draftConfig, bindPath, val);
            }
          }
          lbl.textContent = opt.textContent.trim();
          opts.forEach((o) => o.classList.toggle("selected", o === opt));
          wrap.classList.remove("open");
          if ((bindPath === "ai.provider" || bindPath === "ai.control_provider") && this.activeTab === "ai") {
            this._renderAiTab();
          } else if ((bindPath === "tts.mode" || bindPath === "stt.engine") && this.activeTab === "voice") {
            this._renderVoiceTab();
          }
        });
      });
    });

    // Wire aspect-ratio-locked custom resolution inputs (strictly downward <= native, exact aspect ratio)
    this.bodyEl.querySelectorAll(".res-custom-row").forEach((row) => {
      const bindPath = row.dataset.resCustomFor;
      const nw = Math.max(640, Number(row.dataset.nativeW || 1920));
      const nh = Math.max(360, Number(row.dataset.nativeH || 1080));
      const wInp = row.querySelector(".res-custom-w");
      const hInp = row.querySelector(".res-custom-h");
      if (!wInp || !hInp || !bindPath) return;

      const applyFromWidth = (clampNow) => {
        let w = parseInt(wInp.value, 10);
        if (Number.isNaN(w)) return;
        if (clampNow || w > nw) w = Math.min(nw, Math.max(640, w));
        const h = Math.max(360, Math.round((w * nh) / nw));
        if (clampNow || parseInt(wInp.value, 10) > nw) wInp.value = String(w);
        hInp.value = String(h);
        if (w >= 640 && w <= nw) setPath(this.draftConfig, bindPath, w);
      };

      const applyFromHeight = (clampNow) => {
        let h = parseInt(hInp.value, 10);
        if (Number.isNaN(h)) return;
        const minH = Math.max(360, Math.round((640 * nh) / nw));
        if (clampNow || h > nh) h = Math.min(nh, Math.max(minH, h));
        const w = Math.min(nw, Math.max(640, Math.round((h * nw) / nh)));
        const snappedH = Math.max(minH, Math.round((w * nh) / nw));
        wInp.value = String(w);
        if (clampNow || parseInt(hInp.value, 10) > nh) hInp.value = String(snappedH);
        setPath(this.draftConfig, bindPath, w);
      };

      wInp.addEventListener("input", () => applyFromWidth(false));
      wInp.addEventListener("change", () => applyFromWidth(true));
      hInp.addEventListener("input", () => applyFromHeight(false));
      hInp.addEventListener("change", () => applyFromHeight(true));
    });

    // External official website / billing links (safely opened in default OS browser)
    this.bodyEl.querySelectorAll("[data-open-url]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const url = btn.dataset.openUrl;
        if (!url) return;
        try {
          const resp = await fetch("/api/desktop/open-url", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url }),
          });
          if (!resp.ok) {
            window.open(url, "_blank", "noopener");
          }
        } catch (_) {
          window.open(url, "_blank", "noopener");
        }
      });
    });

    this.bodyEl.onclick = () => {
      this.bodyEl.querySelectorAll(".cselect.open").forEach((el) => el.classList.remove("open"));
    };
  }
}

function formatKeyEventCombo(e) {
  const ignore = new Set(["Control", "Alt", "Shift", "Meta"]);
  if (ignore.has(e.key)) return "";
  const parts = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  let key = e.key;
  if (key === " ") key = "Space";
  else if (/^f([1-9]|1[0-2])$/i.test(key)) key = key.toUpperCase();
  else if (key.length === 1) key = key.toUpperCase();
  else if (key.startsWith("Arrow")) key = key.slice(5);
  parts.push(key);
  return parts.join("+");
}

function _esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
