package com.hanser.assistant.net

import com.google.gson.Gson
import com.google.gson.JsonArray
import com.google.gson.JsonObject
import com.hanser.assistant.data.SecretVault
import com.hanser.assistant.model.AppConfig
import com.hanser.assistant.model.ChatMessage
import com.hanser.assistant.model.StagedImage
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOn
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.BufferedReader
import java.io.InputStreamReader
import java.util.concurrent.TimeUnit

val VALID_EMOTIONS = setOf(
    "neutral", "happy", "excited", "shy", "confident", "impatient", "thinking", "stretching",
    "surprised", "wave", "cheer", "bow", "sad", "eureka", "proud", "curious",
    "sleepy", "hand_raise", "present", "guard", "hair_flip"
)
private val EMOTION_RE = Regex("\\[emotion\\s*:\\s*([a-zA-Z_]+)]", RegexOption.IGNORE_CASE)
private val REMEMBER_RE = Regex("\\[remember\\s*:\\s*([^\\]]+)]", RegexOption.IGNORE_CASE)
private val DANCE_RE = Regex("\\[dance\\s*:\\s*([^\\]]+)]", RegexOption.IGNORE_CASE)

data class ParsedAiOutput(
    val text: String,
    val emotion: String,
    val rememberedFacts: List<String>,
    val danceId: String?
)

data class AiReply(
    val text: String,
    val emotion: String,
    val rememberedFacts: List<String>,
    val danceId: String?,
    val provider: String,
    val model: String
)

private val RETIRED_DEEPSEEK_MODELS = mapOf(
    "deepseek-chat" to "deepseek-flash",
    "deepseek-reasoner" to "deepseek-v4-pro"
)
private val OPENAI_NEXTGEN_RE = Regex("(?:^|/)(?:gpt-6|gpt-5|o[134](?:[-.]|$))", RegexOption.IGNORE_CASE)

private fun normalizeDeepSeekModel(model: String): String {
    val trimmed = model.trim()
    if (trimmed.isEmpty()) return "deepseek-flash"
    return RETIRED_DEEPSEEK_MODELS[trimmed.lowercase()] ?: trimmed
}

private fun isOpenAiNextGenModel(model: String): Boolean = OPENAI_NEXTGEN_RE.containsMatchIn(model.trim())

class AiServiceError(message: String) : RuntimeException(message)

fun parseAiResponse(raw: String): ParsedAiOutput {
    var text = raw.trim()
    var emotion = "neutral"
    val emMatch = EMOTION_RE.find(text)
    if (emMatch != null) {
        val cand = emMatch.groupValues[1].trim().lowercase()
        if (cand in VALID_EMOTIONS) emotion = cand
        text = EMOTION_RE.replace(text, "")
    }
    val facts = REMEMBER_RE.findAll(text).map { it.groupValues[1].trim() }.filter { it.isNotEmpty() }.toList()
    text = REMEMBER_RE.replace(text, "")
    val danceId = DANCE_RE.find(text)?.groupValues?.getOrNull(1)?.trim()?.takeIf { it.isNotEmpty() }
    text = DANCE_RE.replace(text, "")

    if (emotion == "neutral") {
        emotion = when {
            listOf("早安", "嗨", "哈囉", "掰掰", "再見", "回見", "拜拜").any { it in text } -> "wave"
            listOf("謝謝", "感謝", "抱歉", "對不起", "不好意思", "辛苦了").any { it in text } -> "bow"
            listOf("加油", "太棒了", "衝呀", "一定行", "好耶", "超讚").any { it in text } -> "excited"
            listOf("恭喜", "萬歲", "慶祝", "太厲害了", "歡呼").any { it in text } -> "cheer"
            listOf("哈哈", "開心", "高興", "真好玩", "太好了").any { it in text } -> "happy"
            listOf("難過", "可惜", "拍拍", "沒關係", "別傷心", "安慰").any { it in text } -> "sad"
            listOf("想到", "靈感", "懂了", "恍然大悟", "原來是這樣", "有辦法了").any { it in text } -> "eureka"
            listOf("害羞", "臉紅", "討厭啦", "才沒有", "笨蛋", "哼！").any { it in text } -> "shy"
            listOf("哼哼", "當然啦", "厲害吧", "交給我", "小菜一碟", "嘿嘿").any { it in text } -> "confident"
            listOf("驕傲", "自豪", "包在我身上", "我可是").any { it in text } -> "proud"
            listOf("等好久", "都不理我", "拜託", "快點啦", "無聊").any { it in text } -> "impatient"
            listOf("嗯...", "想想", "讓我想", "原來如此", "分析").any { it in text } -> "thinking"
            listOf("好奇", "那是什麼", "看看", "找找").any { it in text } -> "curious"
            listOf("好睏", "想睡", "晚安", "打哈欠", "熬夜").any { it in text } -> "sleepy"
            listOf("伸個懶腰", "休息一下", "喝口水", "放鬆").any { it in text } -> "stretching"
            listOf("哇！", "真的假的", "嚇一跳", "居然", "天啊", "咦？！").any { it in text } -> "surprised"
            listOf("選我", "我來", "舉手", "在這裡").any { it in text } -> "hand_raise"
            listOf("介紹", "你看這個", "說明一下", "推薦").any { it in text } -> "present"
            else -> "neutral"
        }
    }
    val cleaned = text.replace(Regex("\\n{3,}"), "\n\n").trim()
    return ParsedAiOutput(cleaned, emotion, facts, danceId)
}

class AiService(private val vault: SecretVault) {

    private val gson = Gson()
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    private fun client(timeoutSec: Double): OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(timeoutSec.toLong().coerceIn(10L, 180L), TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    suspend fun chat(
        cfg: AppConfig,
        systemPrompt: String,
        history: List<ChatMessage>,
        userText: String,
        image: StagedImage? = null,
        recentImages: List<Pair<String, StagedImage>> = emptyList(),
        taskMode: String = "chat"
    ): AiReply = chat(cfg, systemPrompt, history, userText, listOfNotNull(image), recentImages, taskMode)

    suspend fun chat(
        cfg: AppConfig,
        systemPrompt: String,
        history: List<ChatMessage>,
        userText: String,
        images: List<StagedImage>,
        recentImages: List<Pair<String, StagedImage>> = emptyList(),
        taskMode: String = "chat"
    ): AiReply = withContext(Dispatchers.IO) {
        val sb = StringBuilder()
        chatStream(cfg, systemPrompt, history, userText, images, recentImages, taskMode).collect { sb.append(it) }
        val parsed = parseAiResponse(sb.toString())
        val finalText = parsed.text.ifBlank { "嗯？我剛剛好像走神了一下下，可以再說一次嗎？" }
        AiReply(
            text = finalText,
            emotion = parsed.emotion,
            rememberedFacts = parsed.rememberedFacts,
            danceId = parsed.danceId,
            provider = if (taskMode == "control") cfg.ai.control_provider else cfg.ai.provider,
            model = cfg.activeProviderSummary()["model"].orEmpty()
        )
    }

    fun chatStream(
        cfg: AppConfig,
        systemPrompt: String,
        history: List<ChatMessage>,
        userText: String,
        image: StagedImage? = null,
        recentImages: List<Pair<String, StagedImage>> = emptyList(),
        taskMode: String = "chat"
    ): Flow<String> = chatStream(cfg, systemPrompt, history, userText, listOfNotNull(image), recentImages, taskMode)

    private fun isVisionUnsupportedError(errMsg: String): Boolean {
        val low = errMsg.lowercase()
        if ("(400)" !in low && "(422)" !in low && "unsupported" !in low && "not support" !in low) return false
        return listOf(
            "image_url", "image", "vision", "multimodal", "unknown variant",
            "does not support", "not support", "invalid content", "expected a string",
            "input_image", "inline_data"
        ).any { it in low }
    }

    private fun providerHasCredentials(provider: String): Boolean {
        return when (provider) {
            "local_llm", "custom" -> true
            "gemini" -> vault.get("gemini_api_key").isNotBlank()
            "nvidia" -> vault.get("nvidia_api_key").isNotBlank()
            "deepseek" -> vault.get("deepseek_api_key").isNotBlank()
            "openai" -> vault.get("openai_api_key").isNotBlank()
            else -> false
        }
    }

    private fun buildAttemptQueue(cfg: AppConfig, taskMode: String = "chat"): List<Pair<String, String?>> {
        val validProvs = setOf("gemini", "nvidia", "deepseek", "openai", "local_llm", "custom")
        val orderedProvs = mutableListOf<String>()
        if (taskMode == "control") {
            val primary = (cfg.ai.control_provider ?: "deepseek").trim().lowercase().ifBlank { "deepseek" }
            if (primary in validProvs && providerHasCredentials(primary)) orderedProvs.add(primary)
            if (cfg.ai.control_fallback_enabled) {
                val fallbacks = cfg.ai.control_fallback_providers ?: emptyList()
                for (fp in fallbacks) {
                    val cand = fp.trim().lowercase()
                    if (cand in validProvs && cand !in orderedProvs && providerHasCredentials(cand)) {
                        orderedProvs.add(cand)
                    }
                }
            }
            val chatPrimary = cfg.ai.provider.trim().lowercase().ifBlank { "gemini" }
            if (orderedProvs.isEmpty()) {
                if (chatPrimary in validProvs && providerHasCredentials(chatPrimary)) orderedProvs.add(chatPrimary)
                else if (primary in validProvs) orderedProvs.add(primary)
            }
        } else {
            val primary = cfg.ai.provider.trim().lowercase().ifBlank { "gemini" }
            if (primary in validProvs) orderedProvs.add(primary)
            if (cfg.ai.fallback_enabled) {
                val fallbacks = cfg.ai.fallback_providers ?: emptyList()
                for (fp in fallbacks) {
                    val cand = fp.trim().lowercase()
                    if (cand in validProvs && cand !in orderedProvs && providerHasCredentials(cand)) {
                        orderedProvs.add(cand)
                    }
                }
            }
        }
        val queue = mutableListOf<Pair<String, String?>>()
        for (prov in orderedProvs) {
            if (prov == "nvidia") {
                val nvModels = mutableListOf<String>()
                val m0 = cfg.ai.nvidia_model.trim().ifBlank { "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning" }
                nvModels.add(m0)
                val backups = cfg.ai.nvidia_fallback_models ?: emptyList()
                for (bm in backups) {
                    val b = bm.trim()
                    if (b.isNotEmpty() && b !in nvModels) nvModels.add(b)
                }
                for (nm in nvModels) queue.add("nvidia" to nm)
            } else {
                queue.add(prov to null)
            }
        }
        return if (queue.isNotEmpty()) queue else listOf(cfg.ai.provider.ifBlank { "gemini" } to null)
    }

    fun chatStream(
        cfg: AppConfig,
        systemPrompt: String,
        history: List<ChatMessage>,
        userText: String,
        images: List<StagedImage>,
        recentImages: List<Pair<String, StagedImage>> = emptyList(),
        taskMode: String = "chat"
    ): Flow<String> = flow {
        val queue = buildAttemptQueue(cfg, taskMode)
        val errors = mutableListOf<String>()
        var visionUnsupportedOnly = true

        for (idx in queue.indices) {
            val (prov, modelOverride) = queue[idx]
            var emittedAny = false
            try {
                if (prov == "gemini") {
                    streamGemini(cfg, systemPrompt, history, userText, images, recentImages) {
                        emittedAny = true
                        emit(it)
                    }
                } else {
                    streamOpenAiCompat(cfg, prov, systemPrompt, history, userText, images, recentImages, modelOverride) {
                        emittedAny = true
                        emit(it)
                    }
                }
                return@flow
            } catch (e: AiServiceError) {
                if (emittedAny) throw e
                val msg = e.message.orEmpty()
                if (!isVisionUnsupportedError(msg)) visionUnsupportedOnly = false
                errors.add("$prov${if (!modelOverride.isNullOrBlank()) "/$modelOverride" else ""}: $msg")
                if (idx + 1 < queue.size) continue
            }
        }

        if (images.isNotEmpty() && visionUnsupportedOnly) {
            val (prov, modelOverride) = queue.first()
            val fallbackNote = "[系統提示：目前所選的 $prov 模型不支援圖片解析，本次已自動略過 ${images.size} 張圖片並僅傳送文字與文檔內容；請正常回覆文字與文檔問題，並溫和提醒使用者可切換至支援視覺的模型。]\n\n"
            if (prov == "gemini") {
                streamGemini(cfg, systemPrompt, history, fallbackNote + userText, emptyList(), emptyList()) { emit(it) }
            } else {
                streamOpenAiCompat(cfg, prov, systemPrompt, history, fallbackNote + userText, emptyList(), emptyList(), modelOverride) { emit(it) }
            }
            return@flow
        }

        if (errors.size == 1) {
            throw AiServiceError(errors[0].substringAfter(": ", errors[0]))
        }
        throw AiServiceError("主要與備援 AI 均呼叫失敗：" + errors.take(3).joinToString(" ｜ "))
    }.flowOn(Dispatchers.IO)

    private suspend fun streamGemini(
        cfg: AppConfig,
        systemPrompt: String,
        history: List<ChatMessage>,
        userText: String,
        images: List<StagedImage>,
        recentImages: List<Pair<String, StagedImage>>,
        onPiece: suspend (String) -> Unit
    ) {
        val apiKey = vault.get("gemini_api_key")
        if (apiKey.isBlank()) throw AiServiceError("尚未設定 Gemini API Key，請先到「設定 → AI 與視覺」輸入金鑰。")

        val model = cfg.ai.gemini_model.trim().ifBlank { "gemini-3.8-flash" }
        val url = "https://generativelanguage.googleapis.com/v1beta/models/$model:streamGenerateContent?alt=sse"

        val contents = JsonArray()
        for (m in history) {
            val obj = JsonObject()
            obj.addProperty("role", if (m.role == "user") "user" else "model")
            val parts = JsonArray()
            parts.add(JsonObject().apply { addProperty("text", m.content) })
            obj.add("parts", parts)
            contents.add(obj)
        }
        val userParts = JsonArray().apply {
            if (recentImages.isEmpty()) {
                add(JsonObject().apply { addProperty("text", userText) })
                for (img in images) {
                    add(JsonObject().apply {
                        add("inline_data", JsonObject().apply {
                            addProperty("mime_type", "image/jpeg")
                            addProperty("data", img.base64)
                        })
                    })
                }
            } else {
                recentImages.forEachIndexed { idx, (label, img) ->
                    add(JsonObject().apply { addProperty("text", "[稍早看過的歷史畫面 ${idx + 1}（$label）]") })
                    add(JsonObject().apply {
                        add("inline_data", JsonObject().apply {
                            addProperty("mime_type", "image/jpeg")
                            addProperty("data", img.base64)
                        })
                    })
                }
                if (images.isNotEmpty()) {
                    add(JsonObject().apply { addProperty("text", "[以下為目前最新畫面，請結合前述歷史畫面對比或回應使用者]") })
                    for (img in images) {
                        add(JsonObject().apply {
                            add("inline_data", JsonObject().apply {
                                addProperty("mime_type", "image/jpeg")
                                addProperty("data", img.base64)
                            })
                        })
                    }
                    add(JsonObject().apply { addProperty("text", userText) })
                } else {
                    add(JsonObject().apply {
                        addProperty("text", "[以上為稍早看過的最近 ${recentImages.size} 張畫面，僅供回答使用者追問時參考]\n$userText")
                    })
                }
            }
        }
        contents.add(JsonObject().apply {
            addProperty("role", "user")
            add("parts", userParts)
        })

        val payload = JsonObject().apply {
            add("system_instruction", JsonObject().apply {
                add("parts", JsonArray().apply {
                    add(JsonObject().apply { addProperty("text", systemPrompt) })
                })
            })
            add("contents", contents)
            add("generationConfig", JsonObject().apply {
                addProperty("temperature", cfg.ai.temperature)
                addProperty("maxOutputTokens", cfg.ai.max_tokens)
            })
        }

        val req = Request.Builder()
            .url(url)
            .addHeader("x-goog-api-key", apiKey)
            .addHeader("Content-Type", "application/json")
            .post(gson.toJson(payload).toRequestBody(jsonMedia))
            .build()

        client(cfg.ai.timeout_seconds).newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) {
                val errBody = resp.body?.string().orEmpty().take(240)
                throw AiServiceError("Gemini API 回傳錯誤 (${resp.code})：$errBody")
            }
            val body = resp.body ?: throw AiServiceError("Gemini 回傳空白內容")
            BufferedReader(InputStreamReader(body.byteStream(), Charsets.UTF_8)).use { reader ->
                var line = reader.readLine()
                while (line != null) {
                    if (line.startsWith("data:")) {
                        val raw = line.substring(5).trim()
                        if (raw.isNotEmpty() && raw != "[DONE]") {
                            try {
                                val obj = gson.fromJson(raw, JsonObject::class.java)
                                val parts = obj.getAsJsonArray("candidates")
                                    ?.get(0)?.asJsonObject
                                    ?.getAsJsonObject("content")
                                    ?.getAsJsonArray("parts")
                                if (parts != null) {
                                    val piece = StringBuilder()
                                    for (el in parts) {
                                        val pObj = el.asJsonObject
                                        val isThought = pObj.get("thought")?.takeIf { !it.isJsonNull }?.asBoolean == true
                                        if (isThought) continue
                                        pObj.get("text")?.takeIf { !it.isJsonNull }?.asString?.let { piece.append(it) }
                                    }
                                    if (piece.isNotEmpty()) onPiece(piece.toString())
                                }
                            } catch (_: Exception) {}
                        }
                    }
                    line = reader.readLine()
                }
            }
        }
    }

    private suspend fun streamOpenAiResponses(
        cfg: AppConfig,
        baseUrl: String,
        apiKey: String,
        model: String,
        systemPrompt: String,
        history: List<ChatMessage>,
        userText: String,
        images: List<StagedImage>,
        recentImages: List<Pair<String, StagedImage>>,
        onPiece: suspend (String) -> Unit
    ) {
        val inputItems = JsonArray().apply {
            for (m in history) {
                val isUser = m.role == "user"
                add(JsonObject().apply {
                    addProperty("role", if (isUser) "user" else "assistant")
                    add("content", JsonArray().apply {
                        add(JsonObject().apply {
                            addProperty("type", if (isUser) "input_text" else "output_text")
                            addProperty("text", m.content)
                        })
                    })
                })
            }
            val userContent = JsonArray().apply {
                if (recentImages.isEmpty()) {
                    add(JsonObject().apply {
                        addProperty("type", "input_text")
                        addProperty("text", userText)
                    })
                    for (img in images) {
                        add(JsonObject().apply {
                            addProperty("type", "input_image")
                            addProperty("image_url", "data:image/jpeg;base64,${img.base64}")
                            addProperty("detail", "auto")
                        })
                    }
                } else {
                    recentImages.forEachIndexed { idx, (label, img) ->
                        add(JsonObject().apply {
                            addProperty("type", "input_text")
                            addProperty("text", "[稍早看過的歷史畫面 ${idx + 1}（$label）]")
                        })
                        add(JsonObject().apply {
                            addProperty("type", "input_image")
                            addProperty("image_url", "data:image/jpeg;base64,${img.base64}")
                            addProperty("detail", "auto")
                        })
                    }
                    if (images.isNotEmpty()) {
                        add(JsonObject().apply {
                            addProperty("type", "input_text")
                            addProperty("text", "[以下為目前最新畫面，請結合前述歷史畫面對比或回應使用者]")
                        })
                        for (img in images) {
                            add(JsonObject().apply {
                                addProperty("type", "input_image")
                                addProperty("image_url", "data:image/jpeg;base64,${img.base64}")
                                addProperty("detail", "auto")
                            })
                        }
                        add(JsonObject().apply {
                            addProperty("type", "input_text")
                            addProperty("text", userText)
                        })
                    } else {
                        add(JsonObject().apply {
                            addProperty("type", "input_text")
                            addProperty("text", "[以上為稍早看過的最近 ${recentImages.size} 張畫面，僅供回答使用者追問時參考]\n$userText")
                        })
                    }
                }
            }
            add(JsonObject().apply {
                addProperty("role", "user")
                add("content", userContent)
            })
        }

        val payload = JsonObject().apply {
            addProperty("model", model)
            addProperty("instructions", systemPrompt)
            add("input", inputItems)
            addProperty("max_output_tokens", maxOf(cfg.ai.max_tokens, 2048))
            addProperty("stream", true)
        }

        val req = Request.Builder()
            .url("$baseUrl/responses")
            .addHeader("Content-Type", "application/json")
            .addHeader("Authorization", "Bearer $apiKey")
            .post(gson.toJson(payload).toRequestBody(jsonMedia))
            .build()

        client(cfg.ai.timeout_seconds).newCall(req).execute().use { resp ->
            if (!resp.isSuccessful) {
                val errBody = resp.body?.string().orEmpty().take(240)
                throw AiServiceError("openai API 回傳錯誤 (${resp.code})：$errBody")
            }
            val body = resp.body ?: throw AiServiceError("openai 回傳空白內容")
            BufferedReader(InputStreamReader(body.byteStream(), Charsets.UTF_8)).use { reader ->
                var line = reader.readLine()
                while (line != null) {
                    if (line.startsWith("data:")) {
                        val raw = line.substring(5).trim()
                        if (raw == "[DONE]") break
                        if (raw.isNotEmpty()) {
                            try {
                                val obj = gson.fromJson(raw, JsonObject::class.java)
                                if (obj.get("type")?.takeIf { !it.isJsonNull }?.asString == "response.output_text.delta") {
                                    val piece = obj.get("delta")?.takeIf { !it.isJsonNull }?.asString
                                    if (!piece.isNullOrEmpty()) onPiece(piece)
                                }
                            } catch (_: Exception) {}
                        }
                    }
                    line = reader.readLine()
                }
            }
        }
    }

    private suspend fun streamOpenAiCompat(
        cfg: AppConfig,
        provider: String,
        systemPrompt: String,
        history: List<ChatMessage>,
        userText: String,
        images: List<StagedImage>,
        recentImages: List<Pair<String, StagedImage>>,
        modelOverride: String? = null,
        onPiece: suspend (String) -> Unit
    ) {
        val (apiKey, baseUrl, model) = when (provider) {
            "nvidia" -> Triple(
                vault.get("nvidia_api_key").ifBlank { throw AiServiceError("尚未設定 NVIDIA NIM API Key，請先到設定輸入金鑰。") },
                cfg.ai.nvidia_base_url.trimEnd('/').ifBlank { "https://integrate.api.nvidia.com/v1" },
                (modelOverride ?: cfg.ai.nvidia_model).trim().ifBlank { "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning" }
            )
            "deepseek" -> Triple(
                vault.get("deepseek_api_key").ifBlank { throw AiServiceError("尚未設定 DeepSeek API Key，請先到設定輸入金鑰。") },
                cfg.ai.deepseek_base_url.trimEnd('/'),
                normalizeDeepSeekModel(modelOverride ?: cfg.ai.deepseek_model)
            )
            "openai" -> Triple(
                vault.get("openai_api_key").ifBlank { throw AiServiceError("尚未設定 OpenAI API Key，請先到設定輸入金鑰。") },
                cfg.ai.openai_base_url.trimEnd('/'),
                (modelOverride ?: cfg.ai.openai_model).trim().ifBlank { "gpt-6-luna" }
            )
            "local_llm" -> Triple(
                vault.get("local_llm_api_key"),
                cfg.ai.local_llm_base_url.trimEnd('/').ifBlank { "http://127.0.0.1:11434/v1" },
                (modelOverride ?: cfg.ai.local_llm_model).trim().ifBlank { "qwen2.5:7b" }
            )
            else -> Triple(
                vault.get("custom_api_key"),
                cfg.ai.custom_base_url.trimEnd('/'),
                (modelOverride ?: cfg.ai.custom_model).trim().ifBlank { "local-model" }
            )
        }

        if (provider == "openai" && baseUrl.lowercase().contains("api.openai.com") && isOpenAiNextGenModel(model)) {
            streamOpenAiResponses(cfg, baseUrl, apiKey, model, systemPrompt, history, userText, images, recentImages, onPiece)
            return
        }

        val messages = JsonArray().apply {
            add(JsonObject().apply {
                addProperty("role", "system")
                addProperty("content", systemPrompt)
            })
            for (m in history) {
                add(JsonObject().apply {
                    addProperty("role", if (m.role == "user") "user" else "assistant")
                    addProperty("content", m.content)
                })
            }
            if (images.isNotEmpty() || recentImages.isNotEmpty()) {
                val arr = JsonArray().apply {
                    if (recentImages.isEmpty()) {
                        add(JsonObject().apply {
                            addProperty("type", "text")
                            addProperty("text", userText)
                        })
                        for (img in images) {
                            add(JsonObject().apply {
                                addProperty("type", "image_url")
                                add("image_url", JsonObject().apply {
                                    addProperty("url", "data:image/jpeg;base64,${img.base64}")
                                    addProperty("detail", "auto")
                                })
                            })
                        }
                    } else {
                        recentImages.forEachIndexed { idx, (label, img) ->
                            add(JsonObject().apply {
                                addProperty("type", "text")
                                addProperty("text", "[稍早看過的歷史畫面 ${idx + 1}（$label）]")
                            })
                            add(JsonObject().apply {
                                addProperty("type", "image_url")
                                add("image_url", JsonObject().apply {
                                    addProperty("url", "data:image/jpeg;base64,${img.base64}")
                                    addProperty("detail", "auto")
                                })
                            })
                        }
                        if (images.isNotEmpty()) {
                            add(JsonObject().apply {
                                addProperty("type", "text")
                                addProperty("text", "[以下為目前最新畫面，請結合前述歷史畫面對比或回應使用者]")
                            })
                            for (img in images) {
                                add(JsonObject().apply {
                                    addProperty("type", "image_url")
                                    add("image_url", JsonObject().apply {
                                        addProperty("url", "data:image/jpeg;base64,${img.base64}")
                                        addProperty("detail", "auto")
                                    })
                                })
                            }
                            add(JsonObject().apply {
                                addProperty("type", "text")
                                addProperty("text", userText)
                            })
                        } else {
                            add(JsonObject().apply {
                                addProperty("type", "text")
                                addProperty("text", "[以上為稍早看過的最近 ${recentImages.size} 張畫面，僅供回答使用者追問時參考]\n$userText")
                            })
                        }
                    }
                }
                add(JsonObject().apply {
                    addProperty("role", "user")
                    add("content", arr)
                })
            } else {
                add(JsonObject().apply {
                    addProperty("role", "user")
                    addProperty("content", userText)
                })
            }
        }

        val lowerModel = model.lowercase()
        val effectiveMaxTokens = when {
            provider == "deepseek" && (lowerModel.contains("flash") || lowerModel.contains("pro") || lowerModel.contains("reasoner")) -> maxOf(cfg.ai.max_tokens, 2048)
            provider == "nvidia" -> maxOf(cfg.ai.max_tokens, 1024)
            else -> cfg.ai.max_tokens
        }

        val nextGenOai = isOpenAiNextGenModel(model)
        val payload = JsonObject().apply {
            addProperty("model", model)
            add("messages", messages)
            if (provider == "nvidia") {
                add("chat_template_kwargs", JsonObject().apply {
                    addProperty("enable_thinking", false)
                })
            }
            if (nextGenOai) {
                addProperty("max_completion_tokens", maxOf(effectiveMaxTokens, 2048))
            } else {
                addProperty("temperature", cfg.ai.temperature)
                addProperty("max_tokens", effectiveMaxTokens)
            }
            addProperty("stream", true)
        }

        val reqBuilder = Request.Builder()
            .url("$baseUrl/chat/completions")
            .addHeader("Content-Type", "application/json")
            .post(gson.toJson(payload).toRequestBody(jsonMedia))
        if (apiKey.isNotBlank()) reqBuilder.addHeader("Authorization", "Bearer $apiKey")

        client(cfg.ai.timeout_seconds).newCall(reqBuilder.build()).execute().use { resp ->
            if (!resp.isSuccessful) {
                val errBody = resp.body?.string().orEmpty().take(240)
                throw AiServiceError("$provider API 回傳錯誤 (${resp.code})：$errBody")
            }
            val body = resp.body ?: throw AiServiceError("$provider 回傳空白內容")
            BufferedReader(InputStreamReader(body.byteStream(), Charsets.UTF_8)).use { reader ->
                var line = reader.readLine()
                while (line != null) {
                    if (line.startsWith("data:")) {
                        val raw = line.substring(5).trim()
                        if (raw == "[DONE]") break
                        if (raw.isNotEmpty()) {
                            try {
                                val obj = gson.fromJson(raw, JsonObject::class.java)
                                val delta = obj.getAsJsonArray("choices")?.get(0)?.asJsonObject?.getAsJsonObject("delta")
                                val piece = delta?.get("content")?.takeIf { !it.isJsonNull }?.asString
                                if (!piece.isNullOrEmpty()) onPiece(piece)
                            } catch (_: Exception) {}
                        }
                    }
                    line = reader.readLine()
                }
            }
        }
    }

    suspend fun summarizeMemory(cfg: AppConfig, messages: List<ChatMessage>): Pair<String, List<String>> {
        if (messages.isEmpty()) return "" to emptyList()
        val transcript = messages.joinToString("\n") { "${if (it.role == "user") "使用者" else "角色"}: ${it.content}" }
        val prompt = """
            請將以下對話整理成純 JSON（不要加 Markdown 程式碼區塊），格式：
            {"summary": "2~3句繁體中文對話重點摘要", "facts": ["值得長期記住的使用者資訊或偏好"]}
            
            對話內容：
            $transcript
        """.trimIndent()
        try {
            val reply = chat(cfg, "你是精確的記憶整理助手，只回傳合法 JSON。", emptyList(), prompt)
            val m = Regex("\\{[\\s\\S]*\\}").find(reply.text)
            if (m != null) {
                val obj = gson.fromJson(m.value, JsonObject::class.java)
                val summary = obj.get("summary")?.asString?.trim().orEmpty()
                val facts = obj.getAsJsonArray("facts")?.mapNotNull { it.asString?.trim()?.takeIf { s -> s.isNotEmpty() } } ?: emptyList()
                if (summary.isNotEmpty()) return summary to facts
            }
        } catch (_: Exception) {}
        val preview = messages.filter { it.role == "user" }.take(4).joinToString("；") { it.content.take(28) }
        return "過去對話提及：$preview" to emptyList()
    }

    suspend fun generateDailyJournal(
        cfg: AppConfig,
        personaName: String,
        userNickname: String,
        speakingStyle: String,
        messages: List<ChatMessage>,
        recentFacts: List<String>
    ): Triple<String, String, String> {
        val transcript = messages.takeLast(24).joinToString("\n") {
            "${if (it.role == "user") userNickname else personaName}: ${it.content}"
        }
        val factsStr = recentFacts.takeLast(8).joinToString("；").ifBlank { "無特別新增" }
        val prompt = """
            請以「$personaName」的第一人稱視角，用自己的口吻寫一篇今天陪伴「$userNickname」的簡短私密日記。
            說話風格：$speakingStyle
            請輸出純 JSON（不要加 Markdown 程式碼區塊）：
            {"title": "10字內可愛標題", "mood": "neutral|happy|excited|shy|confident|impatient|thinking|stretching|surprised|wave|cheer|bow|sad|eureka|proud|curious|sleepy|hand_raise|present|guard|hair_flip", "content": "80~160字繁體中文日記內容"}
            
            近期記憶：$factsStr
            今日互動對話：
            ${transcript.ifBlank { "今天靜靜待在手機桌面上陪著對方。" }}
        """.trimIndent()
        try {
            val reply = chat(cfg, "你正在幫角色撰寫每日日記，只輸出合法 JSON。", emptyList(), prompt)
            val m = Regex("\\{[\\s\\S]*\\}").find(reply.text)
            if (m != null) {
                val obj = gson.fromJson(m.value, JsonObject::class.java)
                val title = obj.get("title")?.asString?.trim()?.take(30).orEmpty()
                val mood = obj.get("mood")?.asString?.trim()?.lowercase()?.takeIf { it in VALID_EMOTIONS } ?: "confident"
                val content = obj.get("content")?.asString?.trim().orEmpty()
                if (content.isNotEmpty()) return Triple(title.ifBlank { "$personaName 的今日小記" }, mood, content)
            }
        } catch (_: Exception) {}
        val userMsgs = messages.filter { it.role == "user" }.takeLast(3)
        val content = if (userMsgs.isNotEmpty()) {
            val snip = userMsgs.joinToString("、") { it.content.take(18) }
            "今天在手機上陪著${userNickname}，我們聊到了「$snip」這些事。雖然時間過得很快，但能隨時待在螢幕裡陪著你真的超開心！"
        } else {
            "今天靜靜待在手機裡陪著${userNickname}度過忙碌的一天。明天也要記得多喝水、早點休息喔！"
        }
        return Triple("和${userNickname}在一起的一天", "confident", content)
    }
}
