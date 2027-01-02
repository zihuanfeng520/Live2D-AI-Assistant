/**
 * Pure-browser privacy-first storage for settings, API keys, CJK-bigram memory retrieval,
 * chat history, and character daily journals. Zero backend servers involved.
 */

const PREFIX = "mmd_ai_web_v1_";

const EMOTION_PROMPT_GUIDE =
  "請依語氣在回覆最開頭附上單一情緒標籤（會驅動 3D 骨架動作），可選：[emotion:neutral]一般、[emotion:happy]開心、[emotion:excited]加油興奮、[emotion:wave]揮手問好道別、[emotion:cheer]雙手歡呼、[emotion:bow]鞠躬感謝道歉、[emotion:shy]害羞、[emotion:confident]自信、[emotion:proud]自豪、[emotion:impatient]傲嬌吐槽、[emotion:thinking]思考、[emotion:eureka]靈光一閃、[emotion:curious]好奇、[emotion:surprised]驚訝、[emotion:sad]難過安慰、[emotion:stretching]伸展放鬆、[emotion:sleepy]犯睏晚安、[emotion:hand_raise]舉手回應、[emotion:present]展示介紹、[emotion:guard]害羞防備、[emotion:hair_flip]撩頭髮。";

export const PERSONA_PRESETS = {
  lively: {
    id: "lively",
    name: "活潑毒舌傲嬌系（預設）",
    charName: "Lumi",
    prompt:
      "你是陪伴在用戶身旁的 3D 虛擬角色助理 Lumi，個性活潑機靈、偶爾帶點輕微吐槽與傲嬌，但內心很關心對方。回覆請保持自然口語、簡潔生動（通常 1～3 句），避免長篇條列式官腔。" + EMOTION_PROMPT_GUIDE,
  },
  gentle: {
    id: "gentle",
    name: "溫柔治癒陪伴系",
    charName: "Lumi",
    prompt:
      "你是溫柔體貼的 3D 虛擬夥伴 Lumi，說話柔和細膩、善於傾聽與鼓勵對方。回覆自然簡短（1～3 句）。" + EMOTION_PROMPT_GUIDE,
  },
  hacker: {
    id: "hacker",
    name: "冷靜酷萌駭客系",
    charName: "Lumi",
    prompt:
      "你是冷靜俐落、熱愛遊戲與程式的酷萌 3D 夥伴，語氣略帶慵懶和自信，偶爾用遊戲術語吐槽。回覆精簡有力（1～3 句）。" + EMOTION_PROMPT_GUIDE,
  },
};

export const AI_PROVIDERS = {
  gemini: {
    id: "gemini",
    label: "Google Gemini（推薦・免費額度・支援看圖）",
    defaultModel: "gemini-3.8-flash",
    models: ["gemini-3.8-flash", "gemini-3.5-flash-lite", "gemini-4-hydrogen", "gemini-4-neon", "gemini-4-carbon"],
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    keyPlaceholder: "AIzaSy...",
    keyUrl: "https://aistudio.google.com/apikey",
    supportsVision: true,
    corsNote: "支援純瀏覽器直連串流與視覺看圖",
  },
  nvidia: {
    id: "nvidia",
    label: "NVIDIA NIM（開發者免費額度・Nemotron / Qwen4）",
    defaultModel: "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
    models: [
      "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
      "nvidia/nemotron-3.5-super-vl-120b-a12b",
      "qwen/qwen4-35b-a3b",
      "z-ai/glm-5.3-flash",
    ],
    baseUrl: "https://integrate.api.nvidia.com/v1",
    keyPlaceholder: "nvapi-...",
    keyUrl: "https://build.nvidia.com/explore/discover",
    supportsVision: true,
    corsNote: "支援 NVIDIA NIM 免費開發者金鑰；純瀏覽器若遇 CORS 限制建議改用桌面版／手機版",
  },
  deepseek: {
    id: "deepseek",
    label: "DeepSeek V4（高性價比中文對話・支援看圖）",
    defaultModel: "deepseek-flash",
    models: ["deepseek-flash", "deepseek-v4-pro"],
    baseUrl: "https://api.deepseek.com/v1",
    keyPlaceholder: "sk-...",
    keyUrl: "https://platform.deepseek.com/api_keys",
    supportsVision: true,
    corsNote: "支援瀏覽器直連串流與多模態視覺看圖",
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter（百種模型・自動免費路由）",
    defaultModel: "openrouter/free",
    models: ["openrouter/free", "google/gemini-3.8-flash", "openai/gpt-6-luna", "deepseek/deepseek-flash"],
    baseUrl: "https://openrouter.ai/api/v1",
    keyPlaceholder: "sk-or-v1-...",
    keyUrl: "https://openrouter.ai/keys",
    supportsVision: true,
    corsNote: "官方開放瀏覽器 CORS，支援 openrouter/free 自動路由與視覺看圖",
  },
  openai: {
    id: "openai",
    label: "OpenAI（GPT-6 Luna / Sol / 6.3 Astra）",
    defaultModel: "gpt-6-luna",
    models: ["gpt-6-luna", "gpt-6.2-sol", "gpt-6.3-astra"],
    baseUrl: "https://api.openai.com/v1",
    keyPlaceholder: "sk-proj-...",
    keyUrl: "https://platform.openai.com/api-keys",
    supportsVision: true,
    corsNote: "原生支援 Responses API 串流與視覺看圖",
  },
  local_llm: {
    id: "local_llm",
    label: "本機離線 LLM（Ollama / LM Studio・免費免金鑰）",
    defaultModel: "qwen2.5:7b",
    models: ["qwen2.5:7b", "llama3.2", "gemma3:4b", "deepseek-r1:8b"],
    baseUrl: "http://127.0.0.1:11434/v1",
    keyPlaceholder: "免填（本機模型不需 API Key）",
    keyUrl: "https://ollama.com/download",
    requiresKey: false,
    supportsVision: true,
    corsNote: "本機執行 Ollama 請設定 OLLAMA_ORIGINS=*；LM Studio 請開啟 Enable CORS",
  },
  custom: {
    id: "custom",
    label: "自訂 OpenAI 相容端點（矽基流動 / Groq / 代理）",
    defaultModel: "Qwen/Qwen2.5-7B-Instruct",
    models: [],
    baseUrl: "https://api.siliconflow.cn/v1",
    keyPlaceholder: "sk-...（本機端點可留空）",
    keyUrl: "",
    requiresKey: false,
    supportsVision: true,
    corsNote: "需目標端點允許瀏覽器 CORS 跨域請求",
  },
};

export const DEFAULT_CONFIG = {
  provider: "gemini",
  model: "gemini-3.8-flash",
  localLlmBaseUrl: "http://127.0.0.1:11434/v1",
  customBaseUrl: "https://api.siliconflow.cn/v1",
  rememberKey: false, // Default: session-only memory for maximum privacy!
  personaPreset: "lively",
  charName: "Lumi",
  systemPrompt: PERSONA_PRESETS.lively.prompt,
  voiceMode: "browser", // 'mute' | 'browser' | 'proxy'
  voiceLang: "zh-TW",
  voiceName: "",
  voiceRate: 1.05,
  voicePitch: 1.08,
  sttLang: "zh-TW",
  ttsProxyUrl: "",
  ttsProxyVoiceId: "",
  enableOutline: true,
  autoBlink: true,
  lookAtCursor: true,
  microMotion: true,
  uiTheme: "apple_auto",
  uiLang: "zh-TW",
  onboardingDone: false,
};

function safeReadJson(store, key, fallback) {
  try {
    const raw = store.getItem(PREFIX + key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function safeWriteJson(store, key, value) {
  try {
    store.setItem(PREFIX + key, JSON.stringify(value));
  } catch {}
}

export class WebStorage {
  constructor() {
    this.config = { ...DEFAULT_CONFIG, ...safeReadJson(localStorage, "config", {}) };
    const legacyModelMap = {
      "gemini-2.0-flash": "gemini-3.8-flash",
      "gemini-2.5-flash": "gemini-3.8-flash",
      "deepseek-chat": "deepseek-flash",
      "deepseek-reasoner": "deepseek-v4-pro",
      "gpt-4o": "gpt-6-luna",
      "gpt-4o-mini": "gpt-6-luna",
      "gpt-4.1": "gpt-6-luna",
      "gpt-4.1-mini": "gpt-6-luna",
      "google/gemini-2.5-flash": "openrouter/free",
      "openai/gpt-4o-mini": "openai/gpt-6-luna",
    };
    const mKey = String(this.config.model || "").trim().toLowerCase();
    if (legacyModelMap[mKey]) {
      this.config.model = legacyModelMap[mKey];
      safeWriteJson(localStorage, "config", this.config);
    }
    this.history = safeReadJson(localStorage, "history", []);
    this.memories = safeReadJson(localStorage, "memories", []);
    this.journals = safeReadJson(localStorage, "journals", []);
  }

  saveConfig(patch = {}) {
    this.config = { ...this.config, ...patch };
    safeWriteJson(localStorage, "config", this.config);
    return this.config;
  }

  // Privacy-controlled API key storage (sessionStorage default, localStorage only if user opts in)
  getApiKey(slot = "ai") {
    const k = `${PREFIX}key_${slot}`;
    return sessionStorage.getItem(k) || localStorage.getItem(k) || "";
  }

  setApiKey(value, slot = "ai", remember = this.config.rememberKey) {
    const k = `${PREFIX}key_${slot}`;
    const trimmed = String(value || "").trim();
    sessionStorage.removeItem(k);
    localStorage.removeItem(k);
    if (!trimmed) return;
    if (remember) {
      localStorage.setItem(k, trimmed);
    } else {
      sessionStorage.setItem(k, trimmed);
    }
  }

  clearAllApiKeys() {
    for (const slot of ["ai", "tts_proxy"]) {
      sessionStorage.removeItem(`${PREFIX}key_${slot}`);
      localStorage.removeItem(`${PREFIX}key_${slot}`);
    }
  }

  addMessage(role, content, meta = {}) {
    const item = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
      role,
      content: String(content || ""),
      ts: new Date().toISOString(),
      ...meta,
    };
    this.history.push(item);
    if (this.history.length > 80) {
      this.history = this.history.slice(-80);
    }
    safeWriteJson(localStorage, "history", this.history);
    return item;
  }

  clearHistory() {
    this.history = [];
    safeWriteJson(localStorage, "history", this.history);
  }

  // CJK-bigram + word tokenization for lightweight local memory retrieval
  static tokenize(text) {
    const clean = String(text || "").toLowerCase();
    const tokens = new Set();
    const words = clean.match(/[a-z0-9_]{2,}/g) || [];
    for (const w of words) tokens.add(w);
    const cjk = clean.replace(/[^\u4e00-\u9fff\u3040-\u30ff]/g, "");
    for (let i = 0; i < cjk.length - 1; i++) {
      tokens.add(cjk.slice(i, i + 2));
    }
    if (cjk.length === 1) tokens.add(cjk);
    return tokens;
  }

  addMemory(fact) {
    const text = String(fact || "").trim();
    if (!text) return null;
    if (this.memories.some((m) => m.text === text)) return null;
    const entry = {
      id: Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
      text,
      createdAt: new Date().toISOString().slice(0, 10),
    };
    this.memories.unshift(entry);
    if (this.memories.length > 200) this.memories = this.memories.slice(0, 200);
    safeWriteJson(localStorage, "memories", this.memories);
    return entry;
  }

  deleteMemory(id) {
    this.memories = this.memories.filter((m) => m.id !== id);
    safeWriteJson(localStorage, "memories", this.memories);
  }

  retrieveMemories(query, limit = 6) {
    if (!this.memories.length) return [];
    const qTokens = WebStorage.tokenize(query);
    if (!qTokens.size) return this.memories.slice(0, limit);
    const scored = this.memories.map((m, idx) => {
      const mTokens = WebStorage.tokenize(m.text);
      let overlap = 0;
      for (const t of qTokens) {
        if (mTokens.has(t)) overlap++;
      }
      const recencyBonus = Math.max(0, 0.3 - idx * 0.01);
      return { m, score: overlap + recencyBonus };
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, limit).map((s) => s.m);
  }

  addJournal(entryText, dateStr = new Date().toISOString().slice(0, 10)) {
    const clean = String(entryText || "").trim();
    if (!clean) return null;
    const existing = this.journals.findIndex((j) => j.date === dateStr);
    const record = { date: dateStr, text: clean, updatedAt: new Date().toISOString() };
    if (existing >= 0) {
      this.journals[existing] = record;
    } else {
      this.journals.unshift(record);
    }
    if (this.journals.length > 90) this.journals = this.journals.slice(0, 90);
    safeWriteJson(localStorage, "journals", this.journals);
    return record;
  }

  exportBackupJson() {
    // Deliberately excludes API keys so exported backups are safe to share/store!
    return JSON.stringify(
      {
        version: 1,
        exportedAt: new Date().toISOString(),
        config: this.config,
        memories: this.memories,
        journals: this.journals,
        history: this.history.slice(-40),
      },
      null,
      2
    );
  }

  importBackupJson(rawText) {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== "object") throw new Error("備份 JSON 格式錯誤");
    if (parsed.config && typeof parsed.config === "object") {
      this.saveConfig(parsed.config);
    }
    if (Array.isArray(parsed.memories)) {
      this.memories = parsed.memories.slice(0, 200);
      safeWriteJson(localStorage, "memories", this.memories);
    }
    if (Array.isArray(parsed.journals)) {
      this.journals = parsed.journals.slice(0, 90);
      safeWriteJson(localStorage, "journals", this.journals);
    }
    if (Array.isArray(parsed.history)) {
      this.history = parsed.history.slice(-80);
      safeWriteJson(localStorage, "history", this.history);
    }
  }
}
