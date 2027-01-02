import { hydrateIcons, icon } from "./icons.js";
import { applyI18n, initLanguage, setLanguage, setTranslatedText, translateText } from "./i18n.js";
import { AI_PROVIDERS, PERSONA_PRESETS, WebStorage } from "./web_storage.js";
import { WebVoiceEngine } from "./web_voice.js";
import { CAMERA_PRESETS, WebMMDStage } from "./web_stage.js";
import { BUNDLED_BACKGROUNDS, BG_TINT_PRESETS } from "./background_manager.js";
import { fetchLocalModels, generateDailyJournal, sendChatMessage } from "./web_ai.js";

const EMOTION_LABELS = {
  neutral: "一般",
  happy: "開心",
  excited: "元氣加油",
  shy: "害羞",
  confident: "自信",
  impatient: "傲嬌",
  thinking: "思考",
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

const TOUCH_LINES = {
  head: [
    { emotion: "shy", text: "唔…突然摸頭會把髮型弄亂啦，不過看在你這麼認真的份上就讓你摸一下。" },
    { emotion: "happy", text: "嘿嘿，手感還不錯吧？今天也辛苦你囉！" },
    { emotion: "confident", text: "哼哼，想靠摸頭收買我嗎？那下次記得帶好玩的話題來聊喔。" },
  ],
  body: [
    { emotion: "surprised", text: "唔哇！突然戳我幹嘛啦，嚇我一跳！" },
    { emotion: "impatient", text: "喂～不要一直戳來戳去啦，有話可以直接打字或用語音跟我說喔！" },
    { emotion: "thinking", text: "嗯？是在叫我嗎？把你的 .pmx 模型拖進來也可以幫我換造型喔。" },
  ],
};

const storage = new WebStorage();
const voice = new WebVoiceEngine(storage);
let stage = null;
let stagedImageBase64 = null;
let stagedAttachments = []; // [{ id, name, kind, summary, dataUrl?, text? }]
let voiceCycleMode = "off"; // "off" | "mic" | "handsfree"
let isSending = false;
let currentPresetIdx = 0;
const PRESET_ORDER = ["full", "half", "closeup"];

const $ = (id) => document.getElementById(id);

function showToast(msg, type = "info") {
  const container = $("toast-container");
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = translateText(msg);
  container.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity 0.25s ease";
    setTimeout(() => el.remove(), 260);
  }, 3400);
}

function setStatus(state, label) {
  const dot = $("status-dot");
  dot.className = `status-dot ${state}`;
  setTranslatedText($("status-label"), label);
}

function updateKeyBadge() {
  const meta = AI_PROVIDERS[storage.config.provider] || AI_PROVIDERS.gemini;
  const hasKey = Boolean(storage.getApiKey("ai")) || meta.requiresKey === false;
  $("key-badge").classList.toggle("hidden", hasKey);
}

function applyUiTheme(themeId = "apple_auto", persist = false) {
  const valid = ["apple_auto", "apple_light", "apple_dark", "classic_purple_pink"];
  const next = valid.includes(themeId) ? themeId : "apple_auto";
  if (next === "apple_auto") {
    document.documentElement.removeAttribute("data-theme");
  } else {
    document.documentElement.setAttribute("data-theme", next);
  }
  document.querySelectorAll("[data-ui-theme]").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.uiTheme === next);
  });
  if (persist) {
    storage.saveConfig({ uiTheme: next });
  }
}

function applyUiLanguage(langId = "zh-TW", persist = false) {
  const next = setLanguage(langId, persist);
  document.querySelectorAll("[data-ui-lang]").forEach((btn) => {
    const active = btn.dataset.uiLang === next;
    btn.classList.toggle("active", active);
    const badge = btn.querySelector(".pill-badge");
    if (badge) badge.classList.toggle("accent", active);
  });
  if (persist) {
    storage.saveConfig({ uiLang: next });
  }
  updateMuteButton();
  renderHistory();
  renderJournals();
  renderMemories();
}

function updateMuteButton() {
  const muted = storage.config.voiceMode === "mute";
  const btn = $("btn-mute-toggle");
  const label = translateText(muted ? "已靜音（點此開啟語音）" : "語音朗讀切換");
  btn.innerHTML = `${icon(muted ? "volume-x" : "volume-2", 15)}<span class="overflow-label">${label}</span>`;
  btn.classList.toggle("active", muted);
  btn.title = translateText(muted ? "目前為純文字靜音（點擊開啟瀏覽器語音朗讀）" : "目前開啟語音朗讀（點擊靜音）");
}

function showBubble(text, emotion = "neutral", source = "") {
  const bubble = $("speech-bubble");
  setTranslatedText($("bubble-emotion"), EMOTION_LABELS[emotion] || "一般");
  $("bubble-source").textContent = translateText(source || storage.config.charName || "Lumi");
  $("bubble-text").textContent = text;
  bubble.classList.remove("hidden");
  stage?.setEmotion(emotion);
}

function setStagedImage(dataUrl) {
  stagedImageBase64 = dataUrl || null;
  const bar = $("vision-preview-bar");
  if (stagedImageBase64) {
    $("vision-thumb").src = stagedImageBase64;
    const meta = AI_PROVIDERS[storage.config.provider] || AI_PROVIDERS.gemini;
    $("vision-provider-name").textContent = `${meta.id.toUpperCase()} (${storage.config.model})`;
    bar.classList.remove("hidden");
  } else {
    bar.classList.add("hidden");
    $("vision-thumb").removeAttribute("src");
  }
}

async function compressImageToJpegBase64(fileOrBlob, maxDim = 1280) {
  const bitmap = await createImageBitmap(fileOrBlob);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(bitmap, 0, 0, w, h);
  bitmap.close?.();
  return canvas.toDataURL("image/jpeg", 0.85);
}

async function captureBrowserScreenFrame() {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    showToast("此瀏覽器不支援螢幕擷取，請改用左側上傳圖片或 Ctrl+V 貼圖", "error");
    return;
  }
  let stream = null;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
    const video = document.createElement("video");
    video.srcObject = stream;
    video.muted = true;
    await video.play();
    await new Promise((r) => setTimeout(r, 140));
    const maxDim = 1280;
    const vw = video.videoWidth || 1280;
    const vh = video.videoHeight || 720;
    const scale = Math.min(1, maxDim / Math.max(vw, vh));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(vw * scale);
    canvas.height = Math.round(vh * scale);
    canvas.getContext("2d").drawImage(video, 0, 0, canvas.width, canvas.height);
    const jpeg = canvas.toDataURL("image/jpeg", 0.85);
    setStagedImage(jpeg);
    showToast("已定格擷取螢幕畫面！輸入問題後按傳送即可分析", "success");
    $("chat-input").focus();
  } catch (err) {
    if (err?.name !== "NotAllowedError") {
      showToast(`螢幕擷取失敗：${err.message || err}`, "error");
    }
  } finally {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
    }
  }
}

async function ingestWebAttachments(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;
  let added = 0;
  for (const file of files) {
    if (stagedAttachments.length >= 8) {
      showToast("單次對話最多附加 8 個檔案或圖片。", "info");
      break;
    }
    const name = file.name || (file.type?.startsWith("image/") ? `pasted_image_${stagedAttachments.length + 1}.jpg` : `pasted_file_${stagedAttachments.length + 1}.txt`);
    const ext = name.includes(".") ? name.split(".").pop().toLowerCase() : "";
    try {
      if (file.type?.startsWith("image/") || ["png", "jpg", "jpeg", "webp", "gif", "bmp"].includes(ext)) {
        const dataUrl = await compressImageToJpegBase64(file);
        stagedAttachments.push({
          id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          name,
          kind: "image",
          summary: `圖片 · ${Math.max(1, Math.round(file.size / 1024))} KB`,
          dataUrl,
        });
        added++;
      } else {
        const rawText = await file.text();
        const clipped = rawText.length > 14000 ? rawText.slice(0, 14000) + "\n…（已節錄前段）" : rawText;
        stagedAttachments.push({
          id: `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
          name,
          kind: "document",
          summary: `${(ext || "TXT").toUpperCase()} · ${clipped.length} 字`,
          text: clipped,
        });
        added++;
      }
    } catch (err) {
      showToast(`讀取檔案 ${name} 失敗：${err.message}`, "error");
    }
  }
  renderWebAttachmentTray();
  if (added > 0) showToast(`已附加 ${added} 個檔案`, "success");
}

function renderWebAttachmentTray() {
  const tray = $("attachment-tray");
  const btn = $("btn-attach-files");
  if (!tray) return;
  if (btn) btn.classList.toggle("active", stagedAttachments.length > 0);
  if (!stagedAttachments.length) {
    tray.classList.add("hidden");
    tray.innerHTML = "";
    return;
  }
  tray.classList.remove("hidden");
  const esc = (s) => String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  tray.innerHTML = stagedAttachments
    .map((a) => {
      const preview = a.dataUrl
        ? `<img class="attachment-chip-thumb" src="${a.dataUrl}" alt="${esc(a.name)}" />`
        : `<span class="attachment-chip-icon">${icon("file-text", 14)}</span>`;
      return `
        <div class="attachment-chip">
          ${preview}
          <div class="attachment-chip-meta">
            <span class="attachment-chip-name">${esc(a.name)}</span>
            <span class="attachment-chip-sub">${esc(a.summary)}</span>
          </div>
          <button type="button" class="attachment-chip-remove" data-remove-web-att="${esc(a.id)}" aria-label="移除檔案">${icon("x", 12)}</button>
        </div>
      `;
    })
    .join("") + (stagedAttachments.length >= 2 ? `<button type="button" class="attachment-clear-btn" id="btn-web-clear-att">全部清除</button>` : "");

  tray.querySelectorAll("[data-remove-web-att]").forEach((b) => {
    b.addEventListener("click", () => {
      stagedAttachments = stagedAttachments.filter((a) => a.id !== b.dataset.removeWebAtt);
      renderWebAttachmentTray();
    });
  });
  tray.querySelector("#btn-web-clear-att")?.addEventListener("click", () => {
    stagedAttachments = [];
    renderWebAttachmentTray();
  });
}

function syncWebVoiceCycleBtn(recordingNow = false) {
  const btn = $("btn-voice-cycle");
  if (!btn) return;
  btn.dataset.voiceMode = voiceCycleMode;
  btn.classList.toggle("recording", voiceCycleMode === "mic" && recordingNow);
  const tips = {
    off: "語音模式：已關閉（按一下開啟麥克風輸入）",
    mic: "語音模式：麥克風收音中（再按一下切換至連續對話）",
    handsfree: "語音模式：連續對話開啟中（再按一下關閉語音）",
  };
  btn.title = translateText(tips[voiceCycleMode] || tips.off);
  btn.setAttribute("aria-label", btn.title);
}

function startWebVoiceListen() {
  voice.toggleListening({
    onStatus: (active, interimText) => {
      if (!active && voiceCycleMode === "mic") {
        voiceCycleMode = "off";
      }
      syncWebVoiceCycleBtn(active);
      setStatus(active ? "listening" : "idle", active ? (voiceCycleMode === "handsfree" ? "連續聆聽中..." : "聆聽中...") : "待機中");
      if (interimText) $("chat-input").value = interimText;
    },
    onResult: async (finalText) => {
      $("chat-input").value = finalText;
      await handleSend();
      if (voiceCycleMode === "handsfree" && !voice.isListening) {
        setTimeout(() => {
          if (voiceCycleMode === "handsfree" && !voice.isListening) startWebVoiceListen();
        }, 450);
      }
    },
    onError: (msg) => {
      voiceCycleMode = "off";
      syncWebVoiceCycleBtn(false);
      showToast(msg, "error");
    },
  });
}

async function handleSend() {
  if (isSending) return;
  const input = $("chat-input");
  const text = input.value.trim();
  if (!text && !stagedImageBase64 && stagedAttachments.length === 0) return;

  const providerMeta = AI_PROVIDERS[storage.config.provider] || AI_PROVIDERS.gemini;
  if (providerMeta.requiresKey !== false && !storage.getApiKey("ai")) {
    showToast("請先填入你自己的 AI API Key（支援免費 Gemini）", "error");
    openSettings("ai");
    return;
  }

  const baseMsg = text || (stagedAttachments.length > 0 ? "請幫我查看並說明這些附加的檔案或圖片內容。" : "請看看這張畫面並跟我聊聊。");
  const attachedImg = stagedImageBase64;
  const currentAtts = stagedAttachments.slice();
  input.value = "";
  autoGrowInput();
  setStagedImage(null);
  stagedAttachments = [];
  renderWebAttachmentTray();
  voice.stopSpeaking();

  const imgsToSend = [];
  if (attachedImg) imgsToSend.push(attachedImg);
  const docBlocks = [];
  const metaLabels = [];
  currentAtts.forEach((a, idx) => {
    metaLabels.push(`${a.name}（${a.summary}）`);
    if (a.kind === "image" && a.dataUrl) imgsToSend.push(a.dataUrl);
    else if (a.kind === "document" && a.text) {
      docBlocks.push(`[附加文檔 ${idx + 1}：${a.name}]\n${a.text}\n[/附加文檔 ${idx + 1}]`);
    }
  });
  const llmUserText = docBlocks.length
    ? `${baseMsg}\n\n${docBlocks.join("\n\n")}\n\n（請簡潔回應檔案重點，並於後續記憶中僅保留文字摘要即可。）`
    : baseMsg;
  const memUserText = metaLabels.length
    ? `${baseMsg}\n[已附加檔案：${metaLabels.join("、")}]`
    : (attachedImg ? `[附帶圖片] ${baseMsg}` : baseMsg);

  storage.addMessage("user", memUserText);
  renderHistory();

  isSending = true;
  $("btn-send").disabled = true;
  setStatus("thinking", "思考中...");
  showBubble("…", "thinking", `${storage.config.charName} 思考中`);

  try {
    const result = await sendChatMessage({
      storage,
      userText: llmUserText,
      imagesBase64: imgsToSend,
      onDelta: ({ emotion, text: partial }) => {
        if (partial) {
          showBubble(partial, emotion || "neutral", storage.config.charName);
        }
      },
    });

    storage.addMessage("assistant", result.text, { emotion: result.emotion });
    renderHistory();
    showBubble(result.text, result.emotion, storage.config.charName);

    if (storage.config.voiceMode !== "mute") {
      setStatus("speaking", "說話中");
      await voice.speak(result.text);
    }
    setStatus("idle", "待機中");
  } catch (err) {
    const msg = err?.message || String(err);
    showBubble(msg, "surprised", "連線提示");
    showToast(msg, "error");
    setStatus("idle", "待機中");
  } finally {
    isSending = false;
    $("btn-send").disabled = false;
  }
}

function autoGrowInput() {
  const el = $("chat-input");
  el.style.height = "auto";
  el.style.height = Math.min(el.scrollHeight, 110) + "px";
}

function renderHistory() {
  const list = $("history-list");
  list.innerHTML = "";
  if (!storage.history.length) {
    list.innerHTML = `<div class="muted-note">還沒有對話紀錄，試著跟 ${storage.config.charName} 打個招呼吧！</div>`;
    return;
  }
  for (const m of storage.history) {
    const div = document.createElement("div");
    div.className = `msg-item ${m.role}`;
    const meta = document.createElement("div");
    meta.className = "msg-meta";
    meta.textContent = m.role === "user" ? "你" : storage.config.charName;
    const body = document.createElement("div");
    body.textContent = m.content;
    div.append(meta, body);
    list.appendChild(div);
  }
  list.scrollTop = list.scrollHeight;
}

function renderJournals() {
  const list = $("journal-list");
  list.innerHTML = "";
  if (!storage.journals.length) {
    list.innerHTML = `<div class="muted-note">尚未撰寫任何角色日記。聊天幾句後可點擊上方「撰寫今日日記」。</div>`;
    return;
  }
  for (const j of storage.journals) {
    const card = document.createElement("div");
    card.className = "journal-card";
    const date = document.createElement("div");
    date.className = "journal-date";
    date.textContent = j.date;
    const body = document.createElement("div");
    body.className = "journal-body";
    body.textContent = j.text;
    card.append(date, body);
    list.appendChild(card);
  }
}

function renderMemories() {
  const list = $("memory-list");
  list.innerHTML = "";
  if (!storage.memories.length) {
    list.innerHTML = `<div class="muted-note">目前尚無手動長期記憶。新增後對話時會自動依關鍵字檢索注入。</div>`;
    return;
  }
  for (const m of storage.memories) {
    const row = document.createElement("div");
    row.className = "memory-item";
    const span = document.createElement("span");
    span.textContent = m.text;
    const del = document.createElement("button");
    del.className = "mini-icon-btn";
    del.title = "刪除此記憶";
    del.innerHTML = icon("trash-2", 13);
    del.addEventListener("click", () => {
      storage.deleteMemory(m.id);
      renderMemories();
    });
    row.append(span, del);
    list.appendChild(row);
  }
}

async function handleLocalFilesImport(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) return;

  // Check if user dropped a single image -> stage for AI vision!
  if (files.length === 1 && files[0].type?.startsWith("image/")) {
    try {
      const jpeg = await compressImageToJpegBase64(files[0]);
      setStagedImage(jpeg);
      showToast("已附帶圖片，輸入問題即可請 AI 分析", "success");
    } catch (err) {
      showToast(`圖片讀取失敗：${err.message}`, "error");
    }
    return;
  }

  setStatus("thinking", "載入本機檔案...");
  try {
    const res = await stage.loadLocalFiles(files);
    $("model-badge").textContent = stage.activeModelName;
    if (res.type === "scene") {
      renderBackgroundUi();
    }
    if (res.type === "dance" || res.info.includes("播放")) {
      $("dance-banner-title").textContent = `正在播放：${res.name}`;
      $("dance-banner").classList.remove("hidden");
    }
    $("stage-hint").classList.add("hidden");
    showToast(res.info, "success");
    showBubble(res.info, "happy", "本機模型載入完成");
  } catch (err) {
    showToast(err?.message || "檔案載入失敗", "error");
  } finally {
    setStatus("idle", "待機中");
  }
}

// Recursively traverse dropped folders (DataTransferItem.webkitGetAsEntry)
async function collectDroppedFiles(dataTransfer) {
  const items = Array.from(dataTransfer.items || []);
  if (!items.length || typeof items[0].webkitGetAsEntry !== "function") {
    return Array.from(dataTransfer.files || []);
  }
  const collected = [];
  const walkEntry = (entry, prefix = "") =>
    new Promise((resolve) => {
      if (!entry) return resolve();
      if (entry.isFile) {
        entry.file((file) => {
          // Attach relative path for texture subfolder matching
          const fullRel = prefix ? `${prefix}/${file.name}` : file.name;
          Object.defineProperty(file, "webkitRelativePath", {
            value: fullRel,
            configurable: true,
          });
          collected.push(file);
          resolve();
        }, () => resolve());
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        const readAll = () => {
          reader.readEntries(async (batch) => {
            if (!batch.length) return resolve();
            for (const child of batch) {
              await walkEntry(child, prefix ? `${prefix}/${entry.name}` : entry.name);
            }
            readAll();
          }, () => resolve());
        };
        readAll();
      } else {
        resolve();
      }
    });

  for (const item of items) {
    const entry = item.webkitGetAsEntry();
    if (entry) await walkEntry(entry, "");
  }
  return collected;
}

function populateProviderSelectors() {
  const optionsHtml = Object.values(AI_PROVIDERS)
    .map((p) => `<option value="${p.id}">${p.label}</option>`)
    .join("");
  $("set-provider").innerHTML = optionsHtml;
  $("ob-provider").innerHTML = optionsHtml;
}

function syncProviderFields(providerId) {
  const meta = AI_PROVIDERS[providerId] || AI_PROVIDERS.gemini;
  const showBaseUrl = providerId === "custom" || providerId === "local_llm";
  $("custom-baseurl-wrap").classList.toggle("hidden", !showBaseUrl);
  $("local-llm-presets")?.classList.toggle("hidden", providerId !== "local_llm");
  if (providerId === "local_llm") {
    $("set-custom-url").value = storage.config.localLlmBaseUrl || meta.baseUrl;
  } else if (providerId === "custom") {
    $("set-custom-url").value = storage.config.customBaseUrl || meta.baseUrl;
  }
  $("set-api-key").placeholder = meta.keyPlaceholder || "sk-...";
  $("provider-cors-note").textContent = meta.corsNote || "";
  const link = $("provider-key-link");
  if (meta.keyUrl) {
    link.href = meta.keyUrl;
    link.classList.remove("hidden");
  } else {
    link.classList.add("hidden");
  }
  $("model-suggestions").innerHTML = (meta.models || [])
    .map((m) => `<option value="${m}"></option>`)
    .join("");
}

function populateBrowserVoices() {
  const select = $("set-browser-voice");
  const voices = voice.listBrowserVoices();
  select.innerHTML = `<option value="">自動選擇最佳中文語音</option>` +
    voices
      .map((v) => `<option value="${v.name}">${v.name} (${v.lang})</option>`)
      .join("");
  select.value = storage.config.voiceName || "";
}

function renderBackgroundUi() {
  if (!stage) return;
  const bg = stage.getBackgroundState();
  const hasBg = Boolean(bg.kind && bg.kind !== "none");

  const grid = $("web-bg-preset-grid");
  if (grid) {
    grid.innerHTML = BUNDLED_BACKGROUNDS.map((p) => {
      const active = bg.presetId === p.id;
      const thumbSrc = p.thumb ? `.${p.thumb}` : "";
      return `
        <button type="button" class="bg-preset-card ${active ? "active" : ""}" data-bg-preset="${p.id}">
          ${thumbSrc
            ? `<img class="bg-preset-thumb" src="${thumbSrc}" alt="${p.name}" loading="lazy" />`
            : `<div class="bg-preset-none-thumb">${icon("eye-off", 20)}</div>`}
          <div class="bg-preset-meta">
            <div class="bg-preset-name">${p.name}</div>
            <div class="bg-preset-sub">${p.subtitle}</div>
          </div>
        </button>`;
    }).join("");

    grid.querySelectorAll("[data-bg-preset]").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const pid = btn.dataset.bgPreset;
        setStatus("thinking", "載入 3D 舞台...");
        try {
          await stage.applyBackgroundPreset(pid);
          renderBackgroundUi();
          showToast(pid === "none" ? "已恢復純色背景" : "已套用 3D 舞台場景", "success");
        } catch (err) {
          showToast(`3D 舞台載入失敗：${err?.message || err}`, "error");
        } finally {
          setStatus("idle", "待機中");
        }
      });
    });
  }

  $("btn-reset-bg-adj")?.classList.toggle("hidden", !hasBg);
  $("btn-clear-scene")?.classList.toggle("hidden", !hasBg);
  $("web-bg-controls")?.classList.toggle("hidden", !hasBg);

  if (hasBg) {
    if ($("set-bg-rot")) $("set-bg-rot").value = String(Math.round(bg.rotationDeg));
    if ($("val-bg-rot")) $("val-bg-rot").textContent = `${Math.round(bg.rotationDeg)}°`;
    if ($("set-bg-scale")) $("set-bg-scale").value = Number(bg.scale).toFixed(2);
    if ($("val-bg-scale")) $("val-bg-scale").textContent = `${Number(bg.scale).toFixed(2)}x`;
    if ($("set-bg-z")) $("set-bg-z").value = Number(bg.offsetZ || 0).toFixed(1);
    if ($("val-bg-z")) $("val-bg-z").textContent = Number(bg.offsetZ || 0).toFixed(1);
    if ($("set-bg-x")) $("set-bg-x").value = Number(bg.offsetX || 0).toFixed(1);
    if ($("val-bg-x")) $("val-bg-x").textContent = Number(bg.offsetX || 0).toFixed(1);
    if ($("set-bg-y")) $("set-bg-y").value = Number(bg.offsetY || 0).toFixed(1);
    if ($("val-bg-y")) $("val-bg-y").textContent = Number(bg.offsetY || 0).toFixed(1);
    if ($("set-bg-lit")) $("set-bg-lit").value = Number(bg.lighting).toFixed(2);
    if ($("val-bg-lit")) $("val-bg-lit").textContent = `${Math.round(Number(bg.lighting) * 100)}%`;

    const tintRow = $("web-bg-tint-row");
    if (tintRow) {
      tintRow.innerHTML = Object.entries(BG_TINT_PRESETS)
        .map(([tid, info]) => {
          const hexCss = "#" + info.hex.toString(16).padStart(6, "0");
          return `<button type="button" class="bg-tint-chip ${bg.tint === tid ? "active" : ""}" data-bg-tint="${tid}"><span class="bg-tint-dot" style="background:${hexCss};"></span>${info.label}</button>`;
        })
        .join("");
      tintRow.querySelectorAll("[data-bg-tint]").forEach((btn) => {
        btn.addEventListener("click", () => {
          stage.updateBackgroundSettings({ tint: btn.dataset.bgTint });
          tintRow.querySelectorAll("[data-bg-tint]").forEach((b) => b.classList.toggle("active", b === btn));
        });
      });
    }
  }
}

function syncSettingsUiFromConfig() {
  const c = storage.config;
  $("set-provider").value = c.provider;
  syncProviderFields(c.provider);
  $("set-model").value = c.model;
  $("set-custom-url").value = c.customBaseUrl || "";
  $("set-api-key").value = storage.getApiKey("ai");
  $("set-remember-key").checked = Boolean(c.rememberKey);

  $("set-voice-mode").value = c.voiceMode;
  $("set-stt-lang").value = c.sttLang;
  $("set-voice-rate").value = c.voiceRate;
  $("val-voice-rate").textContent = Number(c.voiceRate).toFixed(2);
  $("set-voice-pitch").value = c.voicePitch;
  $("val-voice-pitch").textContent = Number(c.voicePitch).toFixed(2);
  $("set-proxy-url").value = c.ttsProxyUrl || "";
  $("set-proxy-key").value = storage.getApiKey("tts_proxy");
  $("set-proxy-voice").value = c.ttsProxyVoiceId || "";
  toggleVoiceSubBoxes(c.voiceMode);
  populateBrowserVoices();

  $("set-outline").checked = Boolean(c.enableOutline);
  $("set-blink").checked = Boolean(c.autoBlink);
  $("set-cursor").checked = Boolean(c.lookAtCursor);
  $("set-micro").checked = Boolean(c.microMotion);
  $("set-persona-preset").value = c.personaPreset || "lively";
  $("set-char-name").value = c.charName || "Lumi";
  $("set-system-prompt").value = c.systemPrompt || PERSONA_PRESETS.lively.prompt;

  renderBackgroundUi();
  renderMemories();
}

function toggleVoiceSubBoxes(mode) {
  $("browser-tts-box").classList.toggle("hidden", mode !== "browser");
  $("proxy-tts-box").classList.toggle("hidden", mode !== "proxy");
}

function openSettings(tab = "ai") {
  syncSettingsUiFromConfig();
  const tabTitles = { ai: "AI 連線", voice: "語音朗讀", stage: "外觀與模型", memory: "記憶與備份", about: "完整版下載" };
  document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tab));
  document.querySelectorAll(".tab-pane").forEach((p) => p.classList.toggle("active", p.dataset.pane === tab));
  const pt = $("settings-pane-title");
  if (pt) pt.textContent = tabTitles[tab] || "設定中心";
  $("settings-modal").classList.add("open");
}

function applyStageConfig() {
  const c = storage.config;
  if (!stage) return;
  stage.enableOutline = Boolean(c.enableOutline);
  stage.autoBlink = Boolean(c.autoBlink);
  stage.lookAtCursor = Boolean(c.lookAtCursor);
  stage.microMotionEnabled = Boolean(c.microMotion);
  stage.live2d?.setSoundMuted(c.voiceMode === "mute");
}

function bindEvents() {
  // Pointer move gaze + short-click tap interaction vs drag orbit (3D + Live2D)
  const bindTapCanvas = (canvas) => {
    if (!canvas) return;
    let downPos = null;
    let downTime = 0;
    canvas.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      downPos = { x: e.clientX, y: e.clientY };
      downTime = performance.now();
    });
    canvas.addEventListener("pointerup", (e) => {
      if (!downPos || e.button !== 0) return;
      const dist = Math.hypot(e.clientX - downPos.x, e.clientY - downPos.y);
      const elapsed = performance.now() - downTime;
      downPos = null;
      if (dist < 14 && elapsed < 550) {
        const zone = stage.hitTest(e.clientX, e.clientY, { ignoreDragCheck: true });
        if (zone) {
          const pool = TOUCH_LINES[zone] || TOUCH_LINES.head;
          const pick = pool[Math.floor(Math.random() * pool.length)];
          stage.setEmotion(pick.emotion, { loop: false, resetEmotion: true });
          showBubble(pick.text, pick.emotion, zone === "head" ? "摸頭互動" : "互動反應");
          if (storage.config.voiceMode !== "mute" && Math.random() < 0.5) {
            voice.speak(pick.text);
          } else {
            stage.setTextSpeaking(true, Math.min(2600, Math.max(1100, pick.text.length * 130)));
          }
        }
      }
    });
  };
  window.addEventListener("pointermove", (e) => {
    stage.updatePointer(e.clientX, e.clientY);
  });
  bindTapCanvas($("mmd-canvas"));
  bindTapCanvas($("live2d-canvas"));

  // Top bar actions
  $("key-badge").addEventListener("click", () => openSettings("ai"));
  $("btn-api-balance")?.addEventListener("click", async () => {
    const btn = $("btn-api-balance");
    if (btn?.classList.contains("loading")) return;
    btn?.classList.add("loading");
    setStatus("thinking", "查詢 API 額度中...");
    try {
      const cfg = getConfig();
      const prov = cfg.ai.provider || "gemini";
      const key = getApiKey(prov) || "";
      let line = "";
      if (prov === "deepseek") {
        if (!key) line = "DeepSeek：尚未設定 API Key";
        else {
          const r = await fetch("https://api.deepseek.com/user/balance", { headers: { Authorization: `Bearer ${key}` } });
          if (r.ok) {
            const j = await r.json();
            const infos = j.balance_infos || [];
            line = infos.length
              ? "DeepSeek：剩餘 " + infos.map((b) => `${Number(b.total_balance || 0).toFixed(2)} ${b.currency || "CNY"}`).join(" / ")
              : "DeepSeek：已連線，無餘額明細";
          } else line = `DeepSeek：查詢失敗 (HTTP ${r.status})`;
        }
      } else if (prov === "openrouter" || (prov === "custom" && (cfg.ai.customBaseUrl || "").includes("openrouter.ai"))) {
        if (!key) line = "OpenRouter：尚未設定 API Key";
        else {
          const r = await fetch("https://openrouter.ai/api/v1/credits", { headers: { Authorization: `Bearer ${key}` } });
          if (r.ok) {
            const d = (await r.json()).data || {};
            const rem = Math.max(0, Number(d.total_credits || 0) - Number(d.total_usage || 0));
            line = `OpenRouter：剩餘 ${rem.toFixed(2)} USD`;
          } else line = `OpenRouter：查詢失敗 (HTTP ${r.status})`;
        }
      } else if (prov === "local_llm") {
        line = "本機離線 LLM：免費離線運行，無需消耗 API 額度";
      } else if (prov === "gemini") {
        line = "Google Gemini：不開放 API Key 查詢餘額，免費額度／計費請至 Google AI Studio 查看";
      } else if (prov === "openai") {
        line = "OpenAI：一般 API Key 不開放餘額查詢接口，請至 OpenAI Billing 頁面查看";
      } else {
        line = "自訂端點：未提供標準餘額查詢 API，請至服務商控制台查看";
      }
      showSpeechBubble(`幫你查好目前的 API 剩餘額度囉：\n• ${line}`, "confident", "API 餘額", 14000);
    } catch (err) {
      showSpeechBubble(`查詢時受瀏覽器 CORS 或網路限制（${err?.message || err}），建議使用桌面／手機完整版直接查詢。`, "thinking", "API 餘額", 10000);
    } finally {
      btn?.classList.remove("loading");
      setStatus("idle", "待機中");
    }
  });
  $("btn-settings").addEventListener("click", () => openSettings("ai"));
  $("btn-close-settings").addEventListener("click", () => $("settings-modal").classList.remove("open"));
  $("settings-modal").addEventListener("click", (e) => {
    if (e.target === $("settings-modal")) $("settings-modal").classList.remove("open");
  });

  $("btn-import-model").addEventListener("click", () => openSettings("stage"));
  $("btn-pick-folder").addEventListener("click", () => $("input-model-folder").click());
  $("btn-pick-zip").addEventListener("click", () => $("input-model-files").click());
  $("btn-pick-scene")?.addEventListener("click", () => $("input-scene-file")?.click());
  $("btn-reset-bg-adj")?.addEventListener("click", () => {
    const cur = stage.getBackgroundState();
    const preset = BUNDLED_BACKGROUNDS.find((p) => p.id === cur.presetId);
    stage.updateBackgroundSettings({
      rotationDeg: preset?.defaultRotDeg ?? 0,
      scale: preset?.defaultScale ?? 1.0,
      offsetX: preset?.defaultX ?? 0.0,
      offsetY: preset?.defaultY ?? 0.0,
      offsetZ: preset?.defaultZ ?? 0.0,
      lighting: preset?.defaultLighting ?? 1.0,
      blur: 0,
      tint: "neutral",
    });
    renderBackgroundUi();
    showToast("已重設 3D 舞台位置與光照");
  });
  $("btn-clear-scene")?.addEventListener("click", () => {
    stage.clearBackgroundScene();
    renderBackgroundUi();
    showToast("已恢復純色背景");
  });
  $("input-scene-file")?.addEventListener("change", async (e) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = "";
    if (!files.length) return;
    setStatus("thinking", "載入 3D 舞台...");
    try {
      const res = await stage.loadBackgroundSceneFile(files);
      renderBackgroundUi();
      showToast(res.info, "success");
    } catch (err) {
      showToast(`舞台載入失敗：${err?.message || err}`, "error");
    } finally {
      setStatus("idle", "待機中");
    }
  });
  const bindWebBgRange = (id, valId, key, fmt) => {
    const el = $(id);
    if (!el) return;
    el.addEventListener("input", () => {
      const v = Number(el.value);
      if ($(valId)) $(valId).textContent = fmt(v);
      stage.updateBackgroundSettings({ [key]: v });
    });
  };
  bindWebBgRange("set-bg-rot",   "val-bg-rot",   "rotationDeg", (v) => `${Math.round(v)}°`);
  bindWebBgRange("set-bg-scale", "val-bg-scale", "scale",       (v) => `${v.toFixed(2)}x`);
  bindWebBgRange("set-bg-z",     "val-bg-z",     "offsetZ",     (v) => v.toFixed(1));
  bindWebBgRange("set-bg-x",     "val-bg-x",     "offsetX",     (v) => v.toFixed(1));
  bindWebBgRange("set-bg-y",     "val-bg-y",     "offsetY",     (v) => v.toFixed(1));
  bindWebBgRange("set-bg-lit",   "val-bg-lit",   "lighting",    (v) => `${Math.round(v * 100)}%`);
  $("input-model-folder").addEventListener("change", (e) => {
    handleLocalFilesImport(e.target.files);
    e.target.value = "";
    $("settings-modal").classList.remove("open");
  });
  $("input-model-files").addEventListener("change", (e) => {
    handleLocalFilesImport(e.target.files);
    e.target.value = "";
    $("settings-modal").classList.remove("open");
  });

  $("btn-reset-starter").addEventListener("click", () => {
    stage.resetToStarter();
    $("model-badge").textContent = stage.activeModelName;
    $("dance-banner").classList.add("hidden");
    showToast("已切換回內建示範角色 Lumi", "success");
  });

  $("btn-camera-preset").addEventListener("click", () => {
    currentPresetIdx = (currentPresetIdx + 1) % PRESET_ORDER.length;
    const preset = stage.applyCameraPreset(PRESET_ORDER[currentPresetIdx]);
    showToast(`鏡頭構圖：${preset.label}`);
  });

  $("btn-screen-cap").addEventListener("click", captureBrowserScreenFrame);

  $("btn-mute-toggle").addEventListener("click", () => {
    const nextMode = storage.config.voiceMode === "mute" ? "browser" : "mute";
    storage.saveConfig({ voiceMode: nextMode });
    if (nextMode === "mute") voice.stopSpeaking();
    updateMuteButton();
    showToast(nextMode === "mute" ? "已切換為純文字靜音模式" : "已開啟瀏覽器免費語音朗讀");
  });

  $("btn-stop-dance").addEventListener("click", () => {
    stage.stopDance();
    $("dance-banner").classList.add("hidden");
    showToast("已停止動作／配樂");
  });

  $("btn-close-hint").addEventListener("click", () => $("stage-hint").classList.add("hidden"));
  $("btn-close-bubble").addEventListener("click", () => $("speech-bubble").classList.add("hidden"));

  // History & Journal Drawer
  $("btn-history").addEventListener("click", () => {
    renderHistory();
    renderJournals();
    $("history-drawer").classList.toggle("open");
  });
  $("btn-close-history").addEventListener("click", () => $("history-drawer").classList.remove("open"));
  document.querySelectorAll(".drawer-tab").forEach((btn) => {
    btn.addEventListener("click", () => {
      const target = btn.dataset.drawerTab;
      document.querySelectorAll(".drawer-tab").forEach((b) => b.classList.toggle("active", b === btn));
      $("drawer-chat-pane").classList.toggle("hidden", target !== "chat");
      $("drawer-journal-pane").classList.toggle("hidden", target !== "journal");
    });
  });

  $("btn-clear-history").addEventListener("click", () => {
    storage.clearHistory();
    renderHistory();
    showToast("已清除本機對話紀錄");
  });

  $("btn-write-journal").addEventListener("click", async () => {
    const btn = $("btn-write-journal");
    btn.disabled = true;
    btn.textContent = "撰寫中...";
    try {
      await generateDailyJournal(storage);
      renderJournals();
      showToast("今日角色日記已寫好！", "success");
    } catch (err) {
      showToast(err?.message || "撰寫日記失敗", "error");
    } finally {
      btn.disabled = false;
      btn.textContent = "撰寫今日日記";
    }
  });

  // Chat Dock: Folder Multi-File Picker + Clipboard Multi-File/Image Paste
  $("btn-attach-files")?.addEventListener("click", () => $("input-attach-files")?.click());
  $("input-attach-files")?.addEventListener("change", async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length) await ingestWebAttachments(files);
  });
  $("btn-clear-vision")?.addEventListener("click", () => setStagedImage(null));

  // Clipboard Ctrl+V multi-file & screenshot paste
  window.addEventListener("paste", async (e) => {
    if (document.querySelector(".modal-backdrop.open")) return;
    const files = [];
    if (e.clipboardData?.files?.length) {
      files.push(...Array.from(e.clipboardData.files));
    } else if (e.clipboardData?.items?.length) {
      for (const it of Array.from(e.clipboardData.items)) {
        if (it.kind === "file") {
          const f = it.getAsFile();
          if (f) files.push(f);
        }
      }
    }
    if (!files.length) return;
    e.preventDefault();
    await ingestWebAttachments(files);
  });

  // Circular 3-State Voice Mode Toggle: off -> mic -> handsfree -> off
  $("btn-voice-cycle")?.addEventListener("click", () => {
    if (voiceCycleMode === "off") {
      voiceCycleMode = "mic";
      syncWebVoiceCycleBtn(true);
      showToast("已開啟麥克風輸入模式（再按一下切換至連續對話）", "info");
      if (!voice.isListening) startWebVoiceListen();
    } else if (voiceCycleMode === "mic") {
      voiceCycleMode = "handsfree";
      syncWebVoiceCycleBtn(false);
      showToast("已切換至連續語音對話模式（再按一下關閉）", "info");
      if (!voice.isListening) startWebVoiceListen();
    } else {
      voiceCycleMode = "off";
      if (voice.isListening) voice.stopListening();
      syncWebVoiceCycleBtn(false);
      setStatus("idle", "待機中");
      showToast("已關閉語音輸入與連續對話", "info");
    }
  });

  $("chat-input").addEventListener("input", autoGrowInput);
  $("chat-input").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  });
  $("btn-send").addEventListener("click", handleSend);

  // Settings Tabs & Controls
  const tabTitles = {
    ai: "AI 連線",
    voice: "語音朗讀",
    stage: "外觀與模型",
    memory: "記憶與備份",
    about: "完整版下載",
  };
  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const t = btn.dataset.tab;
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".tab-pane").forEach((p) => p.classList.toggle("active", p.dataset.pane === t));
      const paneTitle = $("settings-pane-title");
      if (paneTitle) paneTitle.textContent = tabTitles[t] || "設定中心";
    });
  });

  $("btn-close-settings-pane")?.addEventListener("click", () => $("settings-modal").classList.remove("open"));

  // Instant UI language switcher (zh-TW / zh-CN / ja / en)
  document.querySelectorAll("[data-ui-lang]").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyUiLanguage(btn.dataset.uiLang, true);
      showToast(`已切換語言：${btn.querySelector("strong")?.textContent || btn.dataset.uiLang}`, "success");
    });
  });

  // Instant UI theme switcher (Apple Glass vs Classic Purple-Pink)
  document.querySelectorAll("[data-ui-theme]").forEach((btn) => {
    btn.addEventListener("click", () => {
      applyUiTheme(btn.dataset.uiTheme, true);
      showToast("已切換介面外觀風格", "success");
    });
  });

  // Apple Mode top-bar overflow popover menu
  const moreBtn = $("btn-toolbar-more");
  const overflowMenu = $("toolbar-overflow-menu");
  if (moreBtn && overflowMenu) {
    const positionOverflowMenu = () => {
      if (document.documentElement.getAttribute("data-theme") === "classic_purple_pink") {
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
      const menuW = Math.min(224, Math.max(168, vw - 16));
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
      overflowMenu.style.maxHeight = `${Math.max(140, Math.round(vh - top - 16))}px`;
    };
    const setOverflowOpen = (open) => {
      if (open) positionOverflowMenu();
      overflowMenu.classList.toggle("open", open);
      moreBtn.classList.toggle("active", open);
      moreBtn.setAttribute("aria-expanded", String(open));
    };
    window.addEventListener("resize", () => {
      if (overflowMenu.classList.contains("open")) positionOverflowMenu();
    });
    moreBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      setOverflowOpen(!overflowMenu.classList.contains("open"));
    });
    overflowMenu.addEventListener("click", () => {
      if (overflowMenu.classList.contains("open")) setOverflowOpen(false);
    });
    document.addEventListener("click", (e) => {
      if (overflowMenu.classList.contains("open") && !overflowMenu.contains(e.target) && e.target !== moreBtn) {
        setOverflowOpen(false);
      }
    });
  }

  $("set-provider").addEventListener("change", (e) => {
    const pid = e.target.value;
    syncProviderFields(pid);
    const meta = AI_PROVIDERS[pid];
    if (meta?.defaultModel) $("set-model").value = meta.defaultModel;
  });

  document.querySelectorAll("[data-local-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("set-custom-url").value = btn.dataset.localPreset;
      showToast(`已套用本機位址：${btn.dataset.localPreset}`);
    });
  });

  $("btn-scan-local-models")?.addEventListener("click", async () => {
    const url = $("set-custom-url").value.trim() || "http://127.0.0.1:11434/v1";
    const btn = $("btn-scan-local-models");
    btn.disabled = true;
    try {
      const res = await fetchLocalModels(url);
      if (res.ok && res.models.length) {
        $("model-suggestions").innerHTML = res.models.map((m) => `<option value="${m}"></option>`).join("");
        $("set-model").value = res.models[0];
        showToast(`已偵測到 ${res.models.length} 個本機模型，已帶入 ${res.models[0]}`, "success");
      } else {
        showToast(`未能連線本機 LLM（${res.error || "請確認已啟動並開啟 CORS"}）`, "error");
      }
    } finally {
      btn.disabled = false;
    }
  });

  $("btn-save-ai").addEventListener("click", () => {
    const remember = $("set-remember-key").checked;
    const provider = $("set-provider").value;
    const urlVal = $("set-custom-url").value.trim();
    storage.saveConfig({
      provider,
      model: $("set-model").value.trim() || AI_PROVIDERS[provider]?.defaultModel,
      localLlmBaseUrl: provider === "local_llm" ? (urlVal || "http://127.0.0.1:11434/v1") : storage.config.localLlmBaseUrl,
      customBaseUrl: provider === "custom" ? urlVal : storage.config.customBaseUrl,
      rememberKey: remember,
    });
    storage.setApiKey($("set-api-key").value, "ai", remember);
    updateKeyBadge();
    showToast(
      provider === "local_llm"
        ? "已儲存本機離線 LLM 設定（無需 API Key）"
        : remember
          ? "AI 設定與金鑰已儲存至本機瀏覽器"
          : "AI 設定已儲存（金鑰僅保留於本次分頁）",
      "success"
    );
  });

  $("btn-clear-keys").addEventListener("click", () => {
    storage.clearAllApiKeys();
    $("set-api-key").value = "";
    $("set-proxy-key").value = "";
    updateKeyBadge();
    showToast("已立即清除瀏覽器內所有 API 金鑰", "success");
  });

  $("set-voice-mode").addEventListener("change", (e) => toggleVoiceSubBoxes(e.target.value));
  $("set-voice-rate").addEventListener("input", (e) => ($("val-voice-rate").textContent = Number(e.target.value).toFixed(2)));
  $("set-voice-pitch").addEventListener("input", (e) => ($("val-voice-pitch").textContent = Number(e.target.value).toFixed(2)));

  $("btn-save-voice").addEventListener("click", () => {
    const remember = storage.config.rememberKey;
    storage.saveConfig({
      voiceMode: $("set-voice-mode").value,
      sttLang: $("set-stt-lang").value,
      voiceName: $("set-browser-voice").value,
      voiceRate: Number($("set-voice-rate").value),
      voicePitch: Number($("set-voice-pitch").value),
      ttsProxyUrl: $("set-proxy-url").value.trim(),
      ttsProxyVoiceId: $("set-proxy-voice").value.trim(),
    });
    storage.setApiKey($("set-proxy-key").value, "tts_proxy", remember);
    updateMuteButton();
    showToast("語音設定已儲存", "success");
  });

  $("btn-test-voice").addEventListener("click", () => {
    storage.saveConfig({
      voiceMode: "browser",
      voiceName: $("set-browser-voice").value,
      voiceRate: Number($("set-voice-rate").value),
      voicePitch: Number($("set-voice-pitch").value),
    });
    voice.speak(`你好呀，我是 ${storage.config.charName}，瀏覽器免費語音運作正常！`);
  });

  $("set-persona-preset").addEventListener("change", (e) => {
    const preset = PERSONA_PRESETS[e.target.value];
    if (preset) {
      $("set-char-name").value = preset.charName;
      $("set-system-prompt").value = preset.prompt;
    }
  });

  document.querySelectorAll(".chip-btn[data-emo]").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("settings-modal").classList.remove("open");
      stage.setEmotion(btn.dataset.emo);
      showToast(`已播放動作與情緒：${btn.textContent}`);
    });
  });

  $("btn-save-stage").addEventListener("click", () => {
    storage.saveConfig({
      enableOutline: $("set-outline").checked,
      autoBlink: $("set-blink").checked,
      lookAtCursor: $("set-cursor").checked,
      microMotion: $("set-micro").checked,
      personaPreset: $("set-persona-preset").value,
      charName: $("set-char-name").value.trim() || "Lumi",
      systemPrompt: $("set-system-prompt").value.trim() || PERSONA_PRESETS.lively.prompt,
    });
    applyStageConfig();
    showToast("外觀與人設已套用", "success");
  });

  // Memory & Backup
  $("btn-add-memory").addEventListener("click", () => {
    const inp = $("input-new-memory");
    if (!inp.value.trim()) return;
    storage.addMemory(inp.value.trim());
    inp.value = "";
    renderMemories();
    showToast("已加入長期記憶", "success");
  });

  $("btn-export-backup").addEventListener("click", () => {
    const blob = new Blob([storage.exportBackupJson()], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `mmd-ai-web-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast("已匯出 JSON 備份（不含金鑰）", "success");
  });

  $("btn-import-backup").addEventListener("click", () => $("input-backup-file").click());
  $("input-backup-file").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      storage.importBackupJson(await file.text());
      syncSettingsUiFromConfig();
      applyStageConfig();
      updateMuteButton();
      renderHistory();
      renderJournals();
      showToast("備份還原成功！", "success");
    } catch (err) {
      showToast(`匯入失敗：${err.message}`, "error");
    }
  });

  // Global Drag & Drop
  let dragDepth = 0;
  window.addEventListener("dragenter", (e) => {
    e.preventDefault();
    dragDepth++;
    $("drop-overlay").classList.remove("hidden");
  });
  window.addEventListener("dragover", (e) => e.preventDefault());
  window.addEventListener("dragleave", (e) => {
    e.preventDefault();
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $("drop-overlay").classList.add("hidden");
  });
  window.addEventListener("drop", async (e) => {
    e.preventDefault();
    dragDepth = 0;
    $("drop-overlay").classList.add("hidden");
    const files = await collectDroppedFiles(e.dataTransfer);
    if (files.length) handleLocalFilesImport(files);
  });

  // Onboarding
  $("btn-skip-onboarding").addEventListener("click", () => {
    storage.saveConfig({ onboardingDone: true });
    $("onboarding-modal").classList.remove("open");
  });
  $("btn-finish-onboarding").addEventListener("click", () => {
    const pid = $("ob-provider").value;
    const key = $("ob-api-key").value.trim();
    const voiceRadio = document.querySelector('input[name="ob-voice"]:checked')?.value || "browser";
    storage.saveConfig({
      provider: pid,
      model: AI_PROVIDERS[pid]?.defaultModel || "gemini-2.5-flash",
      voiceMode: voiceRadio,
      onboardingDone: true,
    });
    if (key) {
      storage.setApiKey(key, "ai", false);
    }
    updateKeyBadge();
    updateMuteButton();
    $("onboarding-modal").classList.remove("open");
    showBubble(
      key
        ? "設定完成！現在可以直接跟我聊天，或是拖入你的 .pmx 模型換裝囉！"
        : "歡迎來到 3D 舞台！你可以先點我摸頭互動、拖放本機 .pmx 模型，想聊天時隨時點右上角「設定」填入 API Key。",
      "happy",
      storage.config.charName
    );
  });

  if ("speechSynthesis" in window) {
    window.speechSynthesis.onvoiceschanged = populateBrowserVoices;
  }
}

function init() {
  hydrateIcons(document);
  applyUiTheme(storage.config.uiTheme || "apple_auto", false);
  populateProviderSelectors();
  initLanguage(storage.config.uiLang || "zh-TW");
  applyUiLanguage(storage.config.uiLang || "zh-TW", false);

  stage = new WebMMDStage($("mmd-canvas"), voice);
  applyStageConfig();
  renderBackgroundUi();
  updateKeyBadge();
  updateMuteButton();
  bindEvents();

  if (!storage.config.onboardingDone && !storage.getApiKey("ai")) {
    $("ob-provider").value = storage.config.provider || "gemini";
    $("onboarding-modal").classList.add("open");
  } else {
    showBubble(
      "歡迎回來！短按角色即可互動，也能隨時拖放本機 .pmx / .zip 模型或 .vmd 舞蹈。",
      "happy",
      storage.config.charName
    );
  }
}

init();
