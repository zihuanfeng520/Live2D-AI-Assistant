import { AI_PROVIDERS } from "./web_storage.js";

/**
 * Pure-browser BYOK (Bring Your Own Key) Streaming AI Engine.
 * Calls Gemini / DeepSeek / OpenRouter / OpenAI / Custom OpenAI-compatible APIs directly
 * from the user's browser with zero middleman server.
 */

const VALID_EMOTIONS = new Set([
  "neutral", "happy", "excited", "shy", "confident", "impatient", "thinking",
  "stretching", "surprised", "wave", "cheer", "bow", "sad", "eureka", "proud",
  "curious", "sleepy", "hand_raise", "present", "guard", "hair_flip",
]);
const EMOTION_RE = /\[emotion:\s*([a-z_]+)\]/i;

const RETIRED_DEEPSEEK_MODELS = {
  "deepseek-chat": "deepseek-flash",
  "deepseek-reasoner": "deepseek-v4-pro",
};
const OPENAI_NEXTGEN_RE = /(?:^|\/)(?:gpt-6|gpt-5|o[134](?:[-.]|$))/i;

function normalizeDeepSeekModel(model) {
  const m = String(model || "").trim();
  if (!m) return "deepseek-flash";
  return RETIRED_DEEPSEEK_MODELS[m.toLowerCase()] || m;
}

function isOpenAiNextGenModel(model) {
  return OPENAI_NEXTGEN_RE.test(String(model || "").trim());
}

export function parseEmotionPrefix(text) {
  const raw = String(text || "");
  const match = raw.match(EMOTION_RE);
  const cand = match ? match[1].toLowerCase() : null;
  let emotion = cand && VALID_EMOTIONS.has(cand) ? cand : null;
  const cleanText = raw.replace(/\[emotion:\s*[a-z_]+\]\s*/gi, "");
  if (!emotion && cleanText.length >= 4) {
    if (/(早安|嗨|哈囉|掰掰|再見|拜拜)/.test(cleanText)) emotion = "wave";
    else if (/(謝謝|感謝|抱歉|對不起|辛苦了)/.test(cleanText)) emotion = "bow";
    else if (/(加油|太棒了|一定行|好耶|超讚)/.test(cleanText)) emotion = "excited";
    else if (/(恭喜|萬歲|慶祝|歡呼)/.test(cleanText)) emotion = "cheer";
    else if (/(哈哈|開心|高興|太好了)/.test(cleanText)) emotion = "happy";
    else if (/(難過|可惜|拍拍|沒關係|別傷心)/.test(cleanText)) emotion = "sad";
    else if (/(想到|靈感|恍然大悟|有辦法了)/.test(cleanText)) emotion = "eureka";
    else if (/(害羞|臉紅|討厭啦|笨蛋)/.test(cleanText)) emotion = "shy";
    else if (/(好睏|想睡|晚安|打哈欠)/.test(cleanText)) emotion = "sleepy";
    else if (/(好奇|那是什麼|找找)/.test(cleanText)) emotion = "curious";
    else if (/(哇！|真的假的|嚇一跳|天啊)/.test(cleanText)) emotion = "surprised";
  }
  return { emotion, cleanText };
}

function buildSystemInstruction(storage, userText) {
  const base = storage.config.systemPrompt || "";
  const relevant = storage.retrieveMemories(userText, 6);
  const parts = [base];
  const lang = storage.config.uiLang || "zh-TW";
  if (lang === "zh-CN") {
    parts.push("\n【回复语言要求】请一律使用自然口语的简体中文回复。");
  } else if (lang === "ja") {
    parts.push("\n【応答言語】タグ以外は自然な日本語の話し言葉で返答してください。");
  } else if (lang === "en") {
    parts.push("\n[Response Language] Outside of emotion tags, reply naturally in conversational English.");
  }
  if (relevant.length) {
    parts.push(
      "\n【與本次話題相關的長期記憶】\n" +
        relevant.map((m) => `- ${m.text}`).join("\n")
    );
  }
  if (storage.journals.length) {
    const latest = storage.journals[0];
    parts.push(`\n【最近一次角色日記 (${latest.date})】\n${latest.text}`);
  }
  return parts.join("\n");
}

async function streamGemini({ apiKey, model, systemPrompt, history, userText, imagesBase64 = [], onChunk, signal }) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;

  const contents = [];
  for (const h of history.slice(-14)) {
    contents.push({
      role: h.role === "assistant" ? "model" : "user",
      parts: [{ text: h.content }],
    });
  }

  const userParts = [{ text: userText || "請描述並回應這些圖片或檔案的內容。" }];
  for (const imgB64 of imagesBase64 || []) {
    if (!imgB64) continue;
    const cleanB64 = imgB64.replace(/^data:image\/[a-z+]+;base64,/i, "");
    userParts.push({
      inline_data: {
        mime_type: "image/jpeg",
        data: cleanB64,
      },
    });
  }
  contents.push({ role: "user", parts: userParts });

  const body = {
    system_instruction: { parts: [{ text: systemPrompt }] },
    contents,
    generationConfig: {
      temperature: 0.85,
      maxOutputTokens: 512,
    },
  };

  const resp = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal,
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`Gemini API 錯誤 (${resp.status})：${errText.slice(0, 220)}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  let fullRaw = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || "";

    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const json = JSON.parse(payload);
        const parts = json?.candidates?.[0]?.content?.parts || [];
        let piece = "";
        for (const p of parts) {
          if (p && p.thought === true) continue;
          if (p?.text) piece += p.text;
        }
        if (piece) {
          fullRaw += piece;
          onChunk(fullRaw);
        }
      } catch {}
    }
  }
  return fullRaw;
}

async function streamOpenAIResponses({ baseUrl, apiKey, model, systemPrompt, history, userText, imagesBase64 = [], supportsVision, onChunk, signal }) {
  const endpoint = baseUrl.replace(/\/+$/, "") + "/responses";
  const input = [];
  for (const h of history.slice(-14)) {
    const isUser = h.role !== "assistant";
    input.push({
      role: isUser ? "user" : "assistant",
      content: [{ type: isUser ? "input_text" : "output_text", text: h.content }],
    });
  }
  const userContent = [{ type: "input_text", text: userText || "請描述並回應這些圖片或檔案的內容。" }];
  if (supportsVision && Array.isArray(imagesBase64)) {
    for (const imgB64 of imagesBase64) {
      if (!imgB64) continue;
      const dataUrl = imgB64.startsWith("data:") ? imgB64 : `data:image/jpeg;base64,${imgB64}`;
      userContent.push({ type: "input_image", image_url: dataUrl, detail: "auto" });
    }
  }
  input.push({ role: "user", content: userContent });

  const resp = await fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model,
      instructions: systemPrompt,
      input,
      max_output_tokens: 2048,
      stream: true,
    }),
    signal,
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`OpenAI API 錯誤 (${resp.status})：${errText.slice(0, 220)}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  let fullRaw = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || "";

    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const json = JSON.parse(payload);
        if (json?.type === "response.output_text.delta" && json?.delta) {
          fullRaw += json.delta;
          onChunk(fullRaw);
        }
      } catch {}
    }
  }
  return fullRaw;
}

async function streamOpenAICompat({ provider, baseUrl, apiKey, model, systemPrompt, history, userText, imagesBase64 = [], supportsVision, onChunk, signal }) {
  const effectiveModel = provider === "deepseek" ? normalizeDeepSeekModel(model) : model;
  if (provider === "openai" && /api\.openai\.com/i.test(baseUrl) && isOpenAiNextGenModel(effectiveModel)) {
    return streamOpenAIResponses({
      baseUrl,
      apiKey,
      model: effectiveModel,
      systemPrompt,
      history,
      userText,
      imagesBase64,
      supportsVision,
      onChunk,
      signal,
    });
  }

  const endpoint = baseUrl.replace(/\/+$/, "") + "/chat/completions";
  const messages = [{ role: "system", content: systemPrompt }];

  for (const h of history.slice(-14)) {
    messages.push({ role: h.role === "assistant" ? "assistant" : "user", content: h.content });
  }

  const validImgs = supportsVision ? (imagesBase64 || []).filter(Boolean) : [];
  if (validImgs.length > 0) {
    const blocks = [{ type: "text", text: userText || "請描述並回應這些圖片或檔案的內容。" }];
    for (const imgB64 of validImgs) {
      const dataUrl = imgB64.startsWith("data:") ? imgB64 : `data:image/jpeg;base64,${imgB64}`;
      blocks.push({ type: "image_url", image_url: { url: dataUrl, detail: "auto" } });
    }
    messages.push({ role: "user", content: blocks });
  } else {
    messages.push({ role: "user", content: userText });
  }

  const headers = {
    "Content-Type": "application/json",
  };
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  if (endpoint.includes("openrouter.ai")) {
    headers["HTTP-Referer"] = window.location.href;
    headers["X-Title"] = "3D MMD AI Web Preview";
  }

  const isDeepSeekReasoning = /flash|pro|reasoner/i.test(effectiveModel) && endpoint.includes("deepseek.com");
  const isNvidia = endpoint.includes("nvidia.com");
  const isNextGenOai = isOpenAiNextGenModel(effectiveModel);
  const reqBody = {
    model: effectiveModel,
    messages,
    stream: true,
  };
  if (isNextGenOai) {
    reqBody.max_completion_tokens = 2048;
  } else {
    reqBody.temperature = 0.85;
    reqBody.max_tokens = isDeepSeekReasoning ? 2048 : (isNvidia ? 1024 : 512);
  }
  if (isNvidia) {
    reqBody.chat_template_kwargs = { enable_thinking: false };
  }

  const resp = await fetch(endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify(reqBody),
    signal,
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => "");
    throw new Error(`AI API 錯誤 (${resp.status})：${errText.slice(0, 220)}`);
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buf = "";
  let fullRaw = "";

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const lines = buf.split(/\r?\n/);
    buf = lines.pop() || "";

    for (const line of lines) {
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        const json = JSON.parse(payload);
        const delta = json?.choices?.[0]?.delta?.content || "";
        if (delta) {
          fullRaw += delta;
          onChunk(fullRaw);
        }
      } catch {}
    }
  }
  return fullRaw;
}

export async function fetchLocalModels(baseUrl = "http://127.0.0.1:11434/v1") {
  const clean = String(baseUrl || "http://127.0.0.1:11434/v1").trim().replace(/\/+$/, "");
  const tryUrls = [`${clean}/models`];
  if (clean.endsWith("/v1")) {
    tryUrls.push(`${clean.slice(0, -3)}/api/tags`);
  }
  let lastErr = "無法連線至本機 LLM 服務";
  for (const url of tryUrls) {
    try {
      const resp = await fetch(url, { method: "GET" });
      if (!resp.ok) {
        lastErr = `HTTP ${resp.status}`;
        continue;
      }
      const data = await resp.json();
      const list = Array.isArray(data?.data)
        ? data.data.map((m) => m.id || m.name).filter(Boolean)
        : Array.isArray(data?.models)
          ? data.models.map((m) => m.name || m.model || m.id).filter(Boolean)
          : [];
      return { ok: true, models: [...new Set(list)] };
    } catch (err) {
      lastErr = err?.message || String(err);
    }
  }
  return { ok: false, models: [], error: lastErr };
}

export async function sendChatMessage({ storage, userText, imageBase64 = null, imagesBase64 = null, onDelta, signal }) {
  const cfg = storage.config;
  const providerMeta = AI_PROVIDERS[cfg.provider] || AI_PROVIDERS.gemini;
  const apiKey = storage.getApiKey("ai");
  const requiresKey = providerMeta.requiresKey !== false;
  if (requiresKey && !apiKey) {
    throw new Error("尚未填入 AI API Key，請先點右上角「設定」填入你自己的金鑰。");
  }

  const model = (cfg.model || providerMeta.defaultModel || "").trim();
  if (!model) throw new Error("尚未指定模型名稱");

  const imgList = Array.isArray(imagesBase64) ? imagesBase64.filter(Boolean) : (imageBase64 ? [imageBase64] : []);
  const systemPrompt = buildSystemInstruction(storage, userText);
  let lastEmotion = "neutral";

  const handleRawUpdate = (raw) => {
    const { emotion, cleanText } = parseEmotionPrefix(raw);
    if (emotion) lastEmotion = emotion;
    if (typeof onDelta === "function") {
      onDelta({ emotion: lastEmotion, text: cleanText });
    }
  };

  let rawResult = "";
  const invoke = async (imgs, promptText) => {
    if (cfg.provider === "gemini") {
      return streamGemini({
        apiKey,
        model,
        systemPrompt,
        history: storage.history,
        userText: promptText,
        imagesBase64: imgs,
        onChunk: handleRawUpdate,
        signal,
      });
    }
    const baseUrl = cfg.provider === "local_llm"
      ? (cfg.localLlmBaseUrl || providerMeta.baseUrl)
      : cfg.provider === "custom"
        ? cfg.customBaseUrl
        : providerMeta.baseUrl;
    return streamOpenAICompat({
      provider: cfg.provider,
      baseUrl,
      apiKey,
      model,
      systemPrompt,
      history: storage.history,
      userText: promptText,
      imagesBase64: imgs,
      supportsVision: providerMeta.supportsVision,
      onChunk: handleRawUpdate,
      signal,
    });
  };

  try {
    rawResult = await invoke(imgList, userText);
  } catch (err) {
    const em = String(err?.message || "").toLowerCase();
    if (imgList.length > 0 && (em.includes("400") || em.includes("vision") || em.includes("image") || em.includes("multimodal"))) {
      const note = `[系統提示：目前選用的模型不支援圖片解析，已略過 ${imgList.length} 張圖片並僅傳送文字與文檔內容。]\n\n`;
      rawResult = await invoke([], note + userText);
    } else {
      throw err;
    }
  }

  const { emotion, cleanText } = parseEmotionPrefix(rawResult);
  return {
    emotion: emotion || lastEmotion || "neutral",
    text: cleanText.trim() || "（沒有收到回覆內容）",
  };
}

export async function generateDailyJournal(storage) {
  const recent = storage.history.slice(-16);
  if (!recent.length) {
    throw new Error("今天還沒有對話紀錄，先跟我聊幾句再寫日記吧！");
  }
  const transcript = recent
    .map((m) => `${m.role === "user" ? "用戶" : storage.config.charName}: ${m.content}`)
    .join("\n");

  const prompt =
    `請以角色「${storage.config.charName}」的第一人稱口吻，根據以下今天的互動紀錄，寫一篇約 80～140 字的溫暖簡短每日日記（不要加情緒標籤，也不要標題）：\n\n${transcript}`;

  const res = await sendChatMessage({
    storage,
    userText: prompt,
    onDelta: null,
  });
  return storage.addJournal(res.text);
}
