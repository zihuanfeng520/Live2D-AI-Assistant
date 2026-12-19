/**
 * 3-Step First-Run Onboarding Wizard for new users.
 * Automatically appears on first launch when no AI API key is configured yet,
 * and can be reopened anytime from Settings -> 視窗與系統.
 */
import { icon } from "/js/icons.js";

const AI_PROVIDERS = [
  {
    id: "gemini",
    name: "Google Gemini",
    badge: "推薦・支援截圖視覺",
    desc: "回應自然、支援 F2 螢幕截圖分析，Google AI Studio 提供免費試用額度。",
    keyField: "gemini_api_key",
    url: "https://aistudio.google.com/apikey",
    urlLabel: "前往取得 Gemini API Key",
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    badge: "大陸直連・中文流暢",
    desc: "中國大陸免代理直連，支援支付寶充值，中文對話成本極低。",
    keyField: "deepseek_api_key",
    url: "https://platform.deepseek.com/api_keys",
    urlLabel: "前往 DeepSeek 開放平台",
  },
  {
    id: "openai",
    name: "OpenAI",
    badge: "支援截圖視覺",
    desc: "相容 GPT-4o / GPT-4o-mini 等全系列模型與視覺理解。",
    keyField: "openai_api_key",
    url: "https://platform.openai.com/api-keys",
    urlLabel: "前往 OpenAI 平台",
  },
  {
    id: "custom",
    name: "本機 Ollama / 自訂端點",
    badge: "免 API Key",
    desc: "連線本機 Ollama 或 OpenRouter 等相容 OpenAI 格式的服務。",
    keyField: "custom_api_key",
    url: "",
    urlLabel: "",
  },
];

const VOICE_MODES = [
  {
    id: "off",
    name: "先純文字模式（免費零設定）",
    badge: "最快速上手",
    desc: "暫不啟用 AI 語音合成，仍可文字對話、看動作表情與播放內建待機語音。",
    keyField: "",
    url: "",
    urlLabel: "",
  },
  {
    id: "fish_audio",
    name: "Fish Audio（雲端極速克隆）",
    badge: "免費測試端點 / WebSocket 極速",
    desc: "預設 s3-pro-free 可免費試聽，付費 s3-pro 支援 WebSocket 邊下邊播（海外，需代理）。",
    keyField: "fish_api_key",
    url: "https://fish.audio/zh-CN/",
    urlLabel: "前往 Fish Audio 官網",
  },
  {
    id: "siliconflow",
    name: "矽基流動 CosyVoice 2",
    badge: "大陸直連・支付寶",
    desc: "大陸免代理直連、支援支付寶／微信，後續可在設定一鍵上傳 ref.wav 克隆音色。",
    keyField: "siliconflow_api_key",
    url: "https://cloud.siliconflow.cn/",
    urlLabel: "前往矽基流動官網",
  },
  {
    id: "minimax",
    name: "MiniMax 海螺語音 T2A v2",
    badge: "大陸直連・WebSocket 極速",
    desc: "中文語氣極自然，支援 WebSocket 邊下邊播與支付寶充值。",
    keyField: "minimax_api_key",
    url: "https://platform.minimaxi.com/",
    urlLabel: "前往 MiniMax 平台",
  },
  {
    id: "local_only",
    name: "本機 GPT-SoVITS（完全離線免費）",
    badge: "免 API 費・需獨顯",
    desc: "免付雲端 API 費、使用本機 Hanser 權重離線生語音；可於「設定 → 語音與克隆」一鍵選中國鏡像或官方源下載安裝，裝完即用免額外設定。",
    keyField: "",
    url: "",
    urlLabel: "",
    wide: true,
  },
];

export class OnboardingWizard {
  constructor(app) {
    this.app = app;
    this.modal = document.getElementById("onboarding-modal");
    this.step = 1;
    this.aiProvider = "gemini";
    this.ttsMode = "off";
    this.apiKeys = {};
    this.customBaseUrl = "http://127.0.0.1:11434/v1";
    this.customModel = "local-model";
    this.downloadMirror = "auto";
    this.sovitsStatus = null;
  }

  shouldAutoShow() {
    if (this.app.config?.system?.onboarding_completed) return false;
    const sec = this.app.secrets || {};
    const hasAnyAiKey = ["gemini_api_key", "deepseek_api_key", "openai_api_key", "custom_api_key"].some(
      (k) => sec[k]?.configured
    );
    return !hasAnyAiKey;
  }

  open() {
    if (!this.modal) return;
    this.step = 1;
    this.aiProvider = this.app.config?.ai?.provider || "gemini";
    const curTts = this.app.config?.tts?.mode || "off";
    this.ttsMode = VOICE_MODES.some((v) => v.id === curTts) ? curTts : "off";
    this.customBaseUrl = this.app.config?.ai?.custom_base_url || "http://127.0.0.1:11434/v1";
    this.customModel = this.app.config?.ai?.custom_model || "local-model";
    this.downloadMirror = this.app.config?.system?.download_mirror || "auto";
    this.apiKeys = {};

    this.modal.classList.add("open");
    this.app.stage.setRenderPaused(true);
    this.app.bridge.syncNow();
    this.render();
    fetch("/api/sovits/status")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d) {
          this.sovitsStatus = d;
          if (this.step === 2 && this.ttsMode === "local_only") this.render();
        }
      })
      .catch(() => {});
  }

  close() {
    if (!this.modal) return;
    this.modal.classList.remove("open");
    this.app.stage.setRenderPaused(false);
    this.app.bridge.syncNow();
  }

  async _openUrl(url) {
    if (!url) return;
    try {
      const resp = await fetch("/api/desktop/open-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      if (!resp.ok) window.open(url, "_blank", "noopener");
    } catch (_) {
      window.open(url, "_blank", "noopener");
    }
  }

  async _skip() {
    try {
      await fetch("/api/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ system: { onboarding_completed: true } }),
      });
      if (this.app.config?.system) this.app.config.system.onboarding_completed = true;
    } catch (_) {}
    this.close();
  }

  async _finish() {
    const edition =
      this.ttsMode === "off"
        ? "desktop-text"
        : this.ttsMode === "local_only"
          ? "full-local"
          : "cloud-voice";
    const patch = {
      edition,
      ai: {
        provider: this.aiProvider,
        custom_base_url: this.customBaseUrl,
        custom_model: this.customModel,
      },
      tts: {
        enabled: this.ttsMode !== "off",
        mode: this.ttsMode,
      },
      system: {
        onboarding_completed: true,
        download_mirror: this.downloadMirror,
      },
    };

    try {
      const nonEmpty = {};
      for (const [k, v] of Object.entries(this.apiKeys)) {
        if (typeof v === "string" && v.trim()) nonEmpty[k] = v.trim();
      }
      if (Object.keys(nonEmpty).length > 0) {
        const sResp = await fetch("/api/secrets", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(nonEmpty),
        });
        if (sResp.ok) {
          const sd = await sResp.json();
          this.app.secrets = sd.secrets || {};
        }
      }

      const cResp = await fetch("/api/config", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (cResp.ok) {
        const cd = await cResp.json();
        this.app.applyConfig(cd.config, cd.provider_summary);
      }
      this.close();
      if (this.ttsMode === "local_only" && !this.sovitsStatus?.installed) {
        this.app.showToast("已切換為本機 GPT-SoVITS 方案，為你開啟一鍵下載安裝頁！", "info", 4200);
        this.app.settingsUI.open("voice");
      } else {
        this.app.showToast("設定完成！歡迎與 Hanser 開始互動！", "success", 3800);
      }
    } catch (err) {
      this.app.showToast(`儲存引導設定失敗：${err.message}`, "error");
    }
  }

  render() {
    const hk = this.app.config?.hotkeys || {
      toggle_mode: "F1",
      vision_capture: "F2",
      toggle_ghost: "F3",
      toggle_minimal: "F4",
    };

    const stepsBar = `
      <div class="wizard-steps">
        <span class="wizard-step ${this.step === 1 ? "active" : this.step > 1 ? "done" : ""}">1. 連接 AI 大腦</span>
        <span class="wizard-step ${this.step === 2 ? "active" : this.step > 2 ? "done" : ""}">2. 選擇聲音引擎</span>
        <span class="wizard-step ${this.step === 3 ? "active" : ""}">3. 快捷操作速覽</span>
      </div>
    `;

    let bodyHtml = "";
    if (this.step === 1) {
      const sel = AI_PROVIDERS.find((p) => p.id === this.aiProvider) || AI_PROVIDERS[0];
      const configured = Boolean(this.app.secrets?.[sel.keyField]?.configured);
      bodyHtml = `
        <div class="wizard-intro">
          <h3>選擇 Hanser 使用的 AI 對話模型</h3>
          <p>金鑰只會透過 Windows DPAPI 加密存在你的電腦本機，不會上傳第三方。</p>
        </div>
        <div class="wizard-cards">
          ${AI_PROVIDERS.map(
            (p) => `
            <button type="button" class="wizard-card ${p.id === this.aiProvider ? "selected" : ""}" data-wiz-ai="${p.id}">
              <div class="wizard-card-top">
                <strong>${_esc(p.name)}</strong>
                <span class="pill-badge ${p.id === this.aiProvider ? "accent" : ""}">${_esc(p.badge)}</span>
              </div>
              <div class="resource-desc">${_esc(p.desc)}</div>
            </button>`
          ).join("")}
        </div>
        <div class="provider-box">
          <div class="provider-box-head">
            <div class="icon-heading">${icon("bot", 14)}<strong>${_esc(sel.name)} 金鑰設定</strong></div>
            ${
              sel.url
                ? `<button type="button" class="btn-link" data-wiz-url="${sel.url}">${icon("external-link", 12)}${_esc(sel.urlLabel)}</button>`
                : ""
            }
          </div>
          ${
            sel.id === "custom"
              ? `
            <div class="form-grid">
              <div class="field">
                <label>API 位址 (Base URL)</label>
                <input type="text" id="wiz-custom-url" value="${_esc(this.customBaseUrl)}" />
              </div>
              <div class="field">
                <label>模型名稱</label>
                <input type="text" id="wiz-custom-model" value="${_esc(this.customModel)}" />
              </div>
            </div>`
              : ""
          }
          <div class="field" style="margin-top:6px;">
            <label>API Key ${configured ? '<span class="pill-badge accent">已儲存</span>' : '<span class="pill-badge">可先留空稍後再填</span>'}</label>
            <input type="password" id="wiz-ai-key" value="${_esc(this.apiKeys[sel.keyField] || "")}" placeholder="${
              configured ? "已儲存金鑰（留空不變更）" : "貼上 API Key（也可先按「下一步」稍後再到設定填寫）"
            }" />
          </div>
        </div>
      `;
    } else if (this.step === 2) {
      const sel = VOICE_MODES.find((v) => v.id === this.ttsMode) || VOICE_MODES[0];
      const configured = sel.keyField ? Boolean(this.app.secrets?.[sel.keyField]?.configured) : false;
      bodyHtml = `
        <div class="wizard-intro">
          <h3>選擇 Hanser 的語音朗讀方式</h3>
          <p>隨時都能在「設定 → 語音與克隆」切換，或改用自建 GPT-SoVITS 節點。</p>
        </div>
        <div class="wizard-cards">
          ${VOICE_MODES.map(
            (v) => `
            <button type="button" class="wizard-card ${v.wide ? "wizard-card-wide" : ""} ${v.id === this.ttsMode ? "selected" : ""}" data-wiz-tts="${v.id}">
              <div class="wizard-card-top">
                <strong>${_esc(v.name)}</strong>
                <span class="pill-badge ${v.id === this.ttsMode ? "accent" : ""}">${_esc(v.badge)}</span>
              </div>
              <div class="resource-desc">${_esc(v.desc)}</div>
            </button>`
          ).join("")}
        </div>
        ${
          sel.id === "local_only"
            ? (() => {
                const st = this.sovitsStatus;
                const w = st?.weights || {};
                const wReady = Boolean(w.gpt_found && w.sovits_found);
                const installed = Boolean(st?.installed);
                return `
                  <div class="provider-box">
                    <div class="provider-box-head">
                      <div class="icon-heading">${icon("server", 14)}<strong>本機 GPT-SoVITS 環境與下載鏡像</strong></div>
                      <span class="pill-badge ${installed ? "accent" : ""}">${installed ? "已安裝本機引擎" : "未安裝・稍後一鍵下載"}</span>
                    </div>
                    <div class="resource-desc" style="margin-bottom:8px;">
                      ${
                        wReady
                          ? `已自動偵測到 Hanser 語音權重（<code>${_esc(w.gpt_name)}</code> + <code>${_esc(w.sovits_name)}</code>），下載引擎後會自動掛載、完全免手動設定！`
                          : "將 Hanser 的 <code>.ckpt</code> 與 <code>.pth</code> 權重放於程式根目錄即可自動偵測載入。"
                      }
                    </div>
                    <div class="field">
                      <label>下載來源鏡像（同時適用於本機 GPT-SoVITS 與離線 Whisper）</label>
                      <select id="wiz-download-mirror">
                        <option value="auto" ${this.downloadMirror === "auto" ? "selected" : ""}>自動偵測（連不上官方自動改中國鏡像）</option>
                        <option value="cn_mirror" ${this.downloadMirror === "cn_mirror" ? "selected" : ""}>中國鏡像站優先（hf-mirror.com，大陸直連）</option>
                        <option value="official" ${this.downloadMirror === "official" ? "selected" : ""}>官方來源優先（HuggingFace / GitHub）</option>
                      </select>
                    </div>
                  </div>`;
              })()
            : sel.keyField
              ? `
          <div class="provider-box">
            <div class="provider-box-head">
              <div class="icon-heading">${icon("audio-lines", 14)}<strong>${_esc(sel.name)} API Key</strong></div>
              ${
                sel.url
                  ? `<button type="button" class="btn-link" data-wiz-url="${sel.url}">${icon("external-link", 12)}${_esc(sel.urlLabel)}</button>`
                  : ""
              }
            </div>
            <div class="field">
              <label>API Key ${configured ? '<span class="pill-badge accent">已儲存</span>' : '<span class="pill-badge">選填（可稍後補填）</span>'}</label>
              <input type="password" id="wiz-tts-key" value="${_esc(this.apiKeys[sel.keyField] || "")}" placeholder="${
                configured ? "已儲存金鑰（留空不變更）" : "貼上語音服務 API Key"
              }" />
            </div>
          </div>`
              : ""
        }
      `;
    } else {
      bodyHtml = `
        <div class="wizard-intro">
          <h3>一頁看懂常用操作與快捷鍵</h3>
          <p>所有快捷鍵日後都能在「設定 → 視窗與系統」自由重新錄製。</p>
        </div>
        <div class="wizard-guide-grid">
          <div class="wizard-guide-item">
            <span class="kbd-badge">${_esc(hk.toggle_mode || "F1")}</span>
            <div><strong>桌面鎖定穿透 ／ 一般視窗</strong><div class="resource-desc">鎖定時透明置頂、點空白直接操作桌面；再按一次切回可拖曳與轉鏡頭的一般視窗。</div></div>
          </div>
          <div class="wizard-guide-item">
            <span class="kbd-badge">${_esc(hk.vision_capture || "F2")}</span>
            <div><strong>截圖視覺分析</strong><div class="resource-desc">讓 Hanser 看你目前的螢幕畫面並即時跟你聊畫面內容。</div></div>
          </div>
          <div class="wizard-guide-item">
            <span class="kbd-badge">${_esc(hk.toggle_ghost || "F3")}</span>
            <div><strong>滑鼠局部虛化挖空</strong><div class="resource-desc">游標周圍圓形區域平滑透明挖空，不擋到後方文件或按鈕。</div></div>
          </div>
          <div class="wizard-guide-item">
            <span class="kbd-badge">${_esc(hk.toggle_minimal || "F4")}</span>
            <div><strong>極簡純角色模式</strong><div class="resource-desc">隱藏工具列與輸入框，桌面上只留純粹的 Hanser；按 ${_esc(hk.toggle_minimal || "F4")} 或 ${_esc(hk.toggle_mode || "F1")} 立刻呼出。</div></div>
          </div>
          <div class="wizard-guide-item">
            <span class="kbd-badge">輕點 / Ctrl</span>
            <div><strong>摸頭與戳身體互動</strong><div class="resource-desc">一般視窗下<strong>直接輕點角色</strong>就能摸頭／戳她（拖曳轉鏡頭）；桌面穿透模式時按住 <code>Ctrl</code> 點擊。</div></div>
          </div>
        </div>
      `;
    }

    this.modal.innerHTML = `
      <div class="modal-card wizard-modal-card">
        <div class="modal-header">
          <div class="modal-title-group">
            <h2 class="icon-heading">${icon("sparkles", 17)}歡迎使用 Hanser 桌面助理</h2>
          </div>
          <button type="button" id="wiz-skip-top" class="text-btn">略過引導</button>
        </div>
        ${stepsBar}
        <div class="modal-body">${bodyHtml}</div>
        <div class="modal-footer">
          <button type="button" id="wiz-prev" class="btn-secondary ${this.step === 1 ? "hidden" : ""}">上一步</button>
          <div class="footer-btns" style="margin-left:auto;">
            ${
              this.step < 3
                ? `<button type="button" id="wiz-next" class="btn-primary">下一步</button>`
                : `<button type="button" id="wiz-done" class="btn-primary">${
                    this.ttsMode === "local_only" && !this.sovitsStatus?.installed
                      ? "完成並前往安裝本機語音"
                      : "完成並開始使用"
                  }</button>`
            }
          </div>
        </div>
      </div>
    `;

    this.modal.querySelector("#wiz-skip-top")?.addEventListener("click", () => this._skip());
    this.modal.querySelector("#wiz-prev")?.addEventListener("click", () => {
      this.step = Math.max(1, this.step - 1);
      this.render();
    });
    this.modal.querySelector("#wiz-next")?.addEventListener("click", () => {
      this.step = Math.min(3, this.step + 1);
      this.render();
    });
    this.modal.querySelector("#wiz-done")?.addEventListener("click", () => this._finish());

    this.modal.querySelectorAll("[data-wiz-ai]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.aiProvider = btn.dataset.wizAi;
        this.render();
      });
    });
    this.modal.querySelectorAll("[data-wiz-tts]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.ttsMode = btn.dataset.wizTts;
        this.render();
      });
    });
    this.modal.querySelectorAll("[data-wiz-url]").forEach((btn) => {
      btn.addEventListener("click", () => this._openUrl(btn.dataset.wizUrl));
    });

    const aiKeyInp = this.modal.querySelector("#wiz-ai-key");
    if (aiKeyInp) {
      const sel = AI_PROVIDERS.find((p) => p.id === this.aiProvider);
      aiKeyInp.addEventListener("input", () => {
        if (sel) this.apiKeys[sel.keyField] = aiKeyInp.value;
      });
    }
    this.modal.querySelector("#wiz-custom-url")?.addEventListener("input", (e) => {
      this.customBaseUrl = e.target.value;
    });
    this.modal.querySelector("#wiz-custom-model")?.addEventListener("input", (e) => {
      this.customModel = e.target.value;
    });

    const ttsKeyInp = this.modal.querySelector("#wiz-tts-key");
    if (ttsKeyInp) {
      const sel = VOICE_MODES.find((v) => v.id === this.ttsMode);
      ttsKeyInp.addEventListener("input", () => {
        if (sel?.keyField) this.apiKeys[sel.keyField] = ttsKeyInp.value;
      });
    }
    this.modal.querySelector("#wiz-download-mirror")?.addEventListener("change", (e) => {
      this.downloadMirror = e.target.value;
    });
  }
}

function _esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
