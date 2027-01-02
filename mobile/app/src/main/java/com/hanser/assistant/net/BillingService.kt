package com.hanser.assistant.net

import com.google.gson.Gson
import com.google.gson.JsonObject
import com.hanser.assistant.data.SecretVault
import com.hanser.assistant.model.AppConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import okhttp3.Request
import java.net.URI
import java.util.Locale
import java.util.concurrent.TimeUnit

/**
 * Multi-provider live API balance/credit checker (LLM + Cloud TTS) matching Desktop billing_service.py.
 */
class BillingService(private val vault: SecretVault) {
    private val gson = Gson()
    private val http = OkHttpClient.Builder()
        .connectTimeout(8, TimeUnit.SECONDS)
        .readTimeout(10, TimeUnit.SECONDS)
        .build()

    private fun originOf(url: String, fallback: String): String {
        val raw = url.trim()
        if (raw.isEmpty()) return fallback
        return try {
            val u = URI(raw)
            if (!u.scheme.isNullOrBlank() && !u.host.isNullOrBlank()) {
                val portPart = if (u.port > 0) ":${u.port}" else ""
                "${u.scheme}://${u.host}$portPart"
            } else fallback
        } catch (_: Exception) {
            fallback
        }
    }

    private fun fmtNum(v: String?): String {
        val d = v?.trim()?.toDoubleOrNull() ?: return v?.trim().orEmpty().ifEmpty { "0.00" }
        return String.format(Locale.US, "%.2f", d)
    }

    private fun getJson(url: String, apiKey: String): Pair<Int, JsonObject?> {
        val req = Request.Builder()
            .url(url)
            .get()
            .header("Authorization", "Bearer $apiKey")
            .header("Accept", "application/json")
            .build()
        http.newCall(req).execute().use { resp ->
            val body = resp.body?.string().orEmpty()
            val obj = try {
                if (body.isNotBlank()) gson.fromJson(body, JsonObject::class.java) else null
            } catch (_: Exception) {
                null
            }
            return resp.code to obj
        }
    }

    private suspend fun queryDeepSeek(apiKey: String, baseUrl: String): Map<String, Any?> = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) {
            return@withContext mapOf("role" to "llm", "provider" to "DeepSeek", "ok" to false, "supported" to true, "line" to "DeepSeek：尚未設定 API Key")
        }
        try {
            val (code, json) = getJson("${originOf(baseUrl, "https://api.deepseek.com")}/user/balance", apiKey)
            if (code == 401) return@withContext mapOf("role" to "llm", "provider" to "DeepSeek", "ok" to false, "supported" to true, "line" to "DeepSeek：API Key 無效或未授權")
            if (code !in 200..299 || json == null) return@withContext mapOf("role" to "llm", "provider" to "DeepSeek", "ok" to false, "supported" to true, "line" to "DeepSeek：查詢失敗（HTTP $code）")
            val infos = json.getAsJsonArray("balance_infos")
            if (infos == null || infos.size() == 0) {
                val avail = json.get("is_available")?.asBoolean == true
                return@withContext mapOf("role" to "llm", "provider" to "DeepSeek", "ok" to true, "supported" to true, "line" to "DeepSeek：帳號狀態 ${if (avail) "可用" else "無可用餘額"}")
            }
            val nonZero = infos.filter { (fmtNum(it.asJsonObject.get("total_balance")?.asString).toDoubleOrNull() ?: 0.0) > 0.0 }
            val showInfos = if (nonZero.isNotEmpty()) nonZero else infos.toList()
            val parts = mutableListOf<String>()
            var pAmt = ""
            var pCur = ""
            for (el in showInfos) {
                val o = el.asJsonObject
                val cur = o.get("currency")?.asString?.uppercase(Locale.US) ?: "CNY"
                val total = fmtNum(o.get("total_balance")?.asString)
                val topped = fmtNum(o.get("topped_up_balance")?.asString)
                val granted = fmtNum(o.get("granted_balance")?.asString)
                if (pAmt.isEmpty()) { pAmt = total; pCur = cur }
                val g = granted.toDoubleOrNull() ?: 0.0
                val t = topped.toDoubleOrNull() ?: 0.0
                val detail = when {
                    g > 0 && t > 0 -> "（儲值 $topped + 贈送 $granted）"
                    g > 0 -> "（贈送 $granted）"
                    else -> ""
                }
                parts.add("$total $cur$detail")
            }
            mapOf("role" to "llm", "provider" to "DeepSeek", "ok" to true, "supported" to true, "amount" to pAmt, "currency" to pCur, "line" to "DeepSeek：剩餘 ${parts.joinToString(" / ")}")
        } catch (e: Exception) {
            mapOf("role" to "llm", "provider" to "DeepSeek", "ok" to false, "supported" to true, "line" to "DeepSeek：查詢失敗（${e.javaClass.simpleName}）")
        }
    }

    private suspend fun queryOpenRouter(apiKey: String): Map<String, Any?> = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) return@withContext mapOf("role" to "llm", "provider" to "OpenRouter", "ok" to false, "supported" to true, "line" to "OpenRouter：尚未設定 API Key")
        try {
            val (code, json) = getJson("https://openrouter.ai/api/v1/credits", apiKey)
            if (code == 200 && json != null) {
                val d = json.getAsJsonObject("data")
                val total = d?.get("total_credits")?.asDouble ?: 0.0
                val usage = d?.get("total_usage")?.asDouble ?: 0.0
                val rem = (total - usage).coerceAtLeast(0.0)
                val remS = String.format(Locale.US, "%.2f", rem)
                return@withContext mapOf("role" to "llm", "provider" to "OpenRouter", "ok" to true, "supported" to true, "amount" to remS, "currency" to "USD", "line" to "OpenRouter：剩餘 $remS USD（總額度 ${String.format(Locale.US, "%.2f", total)} / 已用 ${String.format(Locale.US, "%.2f", usage)} USD）")
            }
            val (c2, j2) = getJson("https://openrouter.ai/api/v1/auth/key", apiKey)
            if (c2 == 200 && j2 != null) {
                val d2 = j2.getAsJsonObject("data")
                val usage = d2?.get("usage")?.asDouble ?: 0.0
                val remEl = d2?.get("limit_remaining")
                if (remEl != null && !remEl.isJsonNull) {
                    val remS = String.format(Locale.US, "%.2f", remEl.asDouble)
                    return@withContext mapOf("role" to "llm", "provider" to "OpenRouter", "ok" to true, "supported" to true, "amount" to remS, "currency" to "USD", "line" to "OpenRouter：剩餘 $remS USD（已用 ${String.format(Locale.US, "%.2f", usage)} USD）")
                }
                return@withContext mapOf("role" to "llm", "provider" to "OpenRouter", "ok" to true, "supported" to true, "line" to "OpenRouter：目前金鑰已使用 ${String.format(Locale.US, "%.2f", usage)} USD")
            }
            mapOf("role" to "llm", "provider" to "OpenRouter", "ok" to false, "supported" to true, "line" to "OpenRouter：查詢失敗（HTTP $code）")
        } catch (e: Exception) {
            mapOf("role" to "llm", "provider" to "OpenRouter", "ok" to false, "supported" to true, "line" to "OpenRouter：查詢失敗（${e.javaClass.simpleName}）")
        }
    }

    private suspend fun querySiliconFlow(apiKey: String, baseUrl: String, role: String): Map<String, Any?> = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) return@withContext mapOf("role" to role, "provider" to "矽基流動 SiliconFlow", "ok" to false, "supported" to true, "line" to "矽基流動：尚未設定 API Key")
        val origin = originOf(baseUrl, "https://api.siliconflow.cn")
        val cur = if (origin.endsWith(".com")) "USD" else "CNY"
        try {
            val (code, json) = getJson("$origin/v1/user/info", apiKey)
            if (code == 401) return@withContext mapOf("role" to role, "provider" to "矽基流動 SiliconFlow", "ok" to false, "supported" to true, "line" to "矽基流動：API Key 無效或未授權")
            if (code !in 200..299 || json == null) return@withContext mapOf("role" to role, "provider" to "矽基流動 SiliconFlow", "ok" to false, "supported" to true, "line" to "矽基流動：查詢失敗（HTTP $code）")
            val d = json.getAsJsonObject("data")
            val total = fmtNum(d?.get("totalBalance")?.asString ?: d?.get("balance")?.asString)
            val charge = fmtNum(d?.get("chargeBalance")?.asString)
            val gift = fmtNum(d?.get("balance")?.asString)
            val detail = if ((charge.toDoubleOrNull() ?: 0.0) > 0 && (gift.toDoubleOrNull() ?: 0.0) > 0) "（儲值 $charge + 贈送 $gift）" else ""
            mapOf("role" to role, "provider" to "矽基流動 SiliconFlow", "ok" to true, "supported" to true, "amount" to total, "currency" to cur, "line" to "矽基流動：剩餘 $total $cur$detail")
        } catch (e: Exception) {
            mapOf("role" to role, "provider" to "矽基流動 SiliconFlow", "ok" to false, "supported" to true, "line" to "矽基流動：查詢失敗（${e.javaClass.simpleName}）")
        }
    }

    private suspend fun queryFishAudio(apiKey: String, baseUrl: String, modelName: String): Map<String, Any?> = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) return@withContext mapOf("role" to "tts", "provider" to "Fish Audio", "ok" to false, "supported" to true, "line" to "Fish Audio：尚未設定 API Key")
        try {
            val (code, json) = getJson("${originOf(baseUrl, "https://api.fish.audio")}/wallet/self/api-credit", apiKey)
            if (code == 401) return@withContext mapOf("role" to "tts", "provider" to "Fish Audio", "ok" to false, "supported" to true, "line" to "Fish Audio：API Key 無效或未授權")
            if (code !in 200..299 || json == null) return@withContext mapOf("role" to "tts", "provider" to "Fish Audio", "ok" to false, "supported" to true, "line" to "Fish Audio：查詢失敗（HTTP $code）")
            val credit = fmtNum(json.get("credit")?.asString)
            val freeNote = if (modelName.lowercase(Locale.US).contains("free")) "（目前使用免費模型 $modelName）" else ""
            mapOf("role" to "tts", "provider" to "Fish Audio", "ok" to true, "supported" to true, "amount" to credit, "currency" to "USD", "line" to "Fish Audio：剩餘 $credit USD$freeNote")
        } catch (e: Exception) {
            mapOf("role" to "tts", "provider" to "Fish Audio", "ok" to false, "supported" to true, "line" to "Fish Audio：查詢失敗（${e.javaClass.simpleName}）")
        }
    }

    private suspend fun queryMiniMax(apiKey: String, baseUrl: String): Map<String, Any?> = withContext(Dispatchers.IO) {
        if (apiKey.isBlank()) return@withContext mapOf("role" to "tts", "provider" to "MiniMax", "ok" to false, "supported" to true, "line" to "MiniMax：尚未設定 API Key")
        val origin = originOf(baseUrl, "https://api.minimaxi.com")
        try {
            val (code, json) = getJson("$origin/v1/admin/balance", apiKey)
            if (code in listOf(401, 403, 404)) {
                return@withContext mapOf("role" to "tts", "provider" to "MiniMax", "ok" to false, "supported" to false, "line" to "MiniMax：一般語音金鑰無餘額查詢權限（需 Admin Key 或至官網控制台查看）")
            }
            if (code !in 200..299 || json == null) return@withContext mapOf("role" to "tts", "provider" to "MiniMax", "ok" to false, "supported" to true, "line" to "MiniMax：查詢失敗（HTTP $code）")
            val avail = fmtNum(json.get("available_amount")?.asString ?: json.get("cash_balance")?.asString)
            val cur = json.get("currency")?.asString?.uppercase(Locale.US) ?: if (origin.contains("minimaxi.com")) "CNY" else "USD"
            mapOf("role" to "tts", "provider" to "MiniMax", "ok" to true, "supported" to true, "amount" to avail, "currency" to cur, "line" to "MiniMax：剩餘 $avail $cur")
        } catch (e: Exception) {
            mapOf("role" to "tts", "provider" to "MiniMax", "ok" to false, "supported" to true, "line" to "MiniMax：查詢失敗（${e.javaClass.simpleName}）")
        }
    }

    suspend fun queryActiveBalances(cfg: AppConfig): Map<String, Any?> = coroutineScope {
        val deferred = mutableListOf<kotlinx.coroutines.Deferred<Map<String, Any?>>>()
        val staticItems = mutableListOf<Map<String, Any?>>()

        val seen = HashSet<String>()
        fun enqueueLlm(rawProv: String, isFallback: Boolean) {
            val p = rawProv.trim().lowercase(Locale.US)
            if (p.isEmpty() || !seen.add(p)) return
            val tag = if (isFallback) "（備援）" else ""
            when (p) {
                "deepseek" -> {
                    val k = vault.get("deepseek_api_key").trim()
                    if (!isFallback || k.isNotEmpty()) deferred.add(async { queryDeepSeek(k, cfg.ai.deepseek_base_url) })
                }
                "nvidia" -> {
                    val hasNv = vault.get("nvidia_api_key").trim().isNotEmpty()
                    staticItems.add(mapOf(
                        "role" to "llm",
                        "provider" to "NVIDIA NIM",
                        "ok" to hasNv,
                        "supported" to false,
                        "line" to "NVIDIA NIM$tag：${if (hasNv) "已設定金鑰（開發者額度請至 build.nvidia.com 查看）" else "尚未設定 API Key"}"
                    ))
                }
                "custom" -> {
                    val u = cfg.ai.custom_base_url.trim().lowercase(Locale.US)
                    val k = vault.get("custom_api_key").trim()
                    when {
                        u.contains("openrouter.ai") -> deferred.add(async { queryOpenRouter(k) })
                        u.contains("siliconflow") -> deferred.add(async { querySiliconFlow(k, cfg.ai.custom_base_url, "llm") })
                        u.contains("deepseek") -> deferred.add(async { queryDeepSeek(k, cfg.ai.custom_base_url) })
                        !isFallback -> staticItems.add(mapOf("role" to "llm", "provider" to "自訂端點", "ok" to true, "supported" to false, "line" to "自訂 AI 端點：未提供標準餘額查詢 API，請至對應服務商後台查看"))
                    }
                }
                "local_llm" -> if (!isFallback) staticItems.add(mapOf("role" to "llm", "provider" to "本機離線 LLM", "ok" to true, "supported" to true, "amount" to "0.00", "currency" to "FREE", "line" to "本機離線 LLM：免費離線運行，無需消耗 API 額度"))
                "gemini" -> if (!isFallback) staticItems.add(mapOf("role" to "llm", "provider" to "Google Gemini", "ok" to true, "supported" to false, "line" to "Google Gemini：不開放 API Key 查詢餘額，免費額度／計費請至 Google AI Studio 查看"))
                "openai" -> if (!isFallback) staticItems.add(mapOf("role" to "llm", "provider" to "OpenAI", "ok" to true, "supported" to false, "line" to "OpenAI：一般 API Key 不開放餘額查詢接口，請至 OpenAI Billing 頁面查看"))
            }
        }
        enqueueLlm(cfg.ai.provider, false)
        if (cfg.ai.fallback_enabled) {
            (cfg.ai.fallback_providers ?: emptyList()).forEach { enqueueLlm(it, true) }
        }

        val ttsMode = cfg.tts.mode.lowercase(Locale.US)
        if (cfg.tts.enabled && ttsMode != "off") {
            when (ttsMode) {
                "fish_audio" -> deferred.add(async { queryFishAudio(vault.get("fish_api_key").trim(), cfg.tts.fish_base_url, cfg.tts.fish_model) })
                "siliconflow" -> deferred.add(async { querySiliconFlow(vault.get("siliconflow_api_key").trim(), cfg.tts.siliconflow_base_url, "tts") })
                "minimax" -> deferred.add(async { queryMiniMax(vault.get("minimax_api_key").trim(), cfg.tts.minimax_base_url) })
            }
        }

        val items = deferred.map { it.await() } + staticItems
        val lines = items.mapNotNull { it["line"] as? String }.map { "• $it" }
        val replyText = "幫你查好目前的 API 剩餘額度囉：\n" + if (lines.isNotEmpty()) lines.joinToString("\n") else "目前沒有可查詢的雲端計費服務。"
        mapOf("ok" to true, "items" to items, "reply_text" to replyText)
    }
}
