package com.hanser.assistant.net

import com.google.gson.Gson
import com.google.gson.JsonObject
import com.hanser.assistant.data.AssetCatalog
import com.hanser.assistant.data.SecretVault
import com.hanser.assistant.model.AppConfig
import io.ktor.websocket.Frame
import io.ktor.websocket.WebSocketSession
import io.ktor.websocket.readText
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.msgpack.core.MessagePack
import java.io.ByteArrayOutputStream
import java.util.concurrent.TimeUnit

data class TtsAudioResult(
    val audioBytes: ByteArray,
    val mediaType: String,
    val source: String
)

class TtsError(message: String) : RuntimeException(message)

fun splitTtsSegments(text: String, maxChars: Int = 90): List<String> {
    val clean = text.trim()
    if (clean.isEmpty()) return emptyList()
    val rawParts = clean.split(Regex("(?<=[。！？!?；;\\n])")).map { it.trim() }.filter { it.isNotEmpty() }
    val out = ArrayList<String>()
    var buf = ""
    for (p in rawParts) {
        if (buf.length + p.length <= maxChars) {
            buf += p
        } else {
            if (buf.isNotEmpty()) out.add(buf)
            buf = p
        }
    }
    if (buf.isNotEmpty()) out.add(buf)
    return out
}

class TtsService(
    private val vault: SecretVault,
    private val catalog: AssetCatalog
) {
    private val gson = Gson()
    private val jsonMedia = "application/json; charset=utf-8".toMediaType()

    private fun client(timeoutSec: Double): OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS)
        .readTimeout(timeoutSec.toLong().coerceIn(8L, 120L), TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()

    suspend fun synthesize(cfg: AppConfig, text: String): TtsAudioResult = withContext(Dispatchers.IO) {
        if (!cfg.tts.enabled || cfg.tts.mode == "off") throw TtsError("語音合成目前已關閉。")
        val clean = text.trim()
        if (clean.isEmpty()) throw TtsError("沒有需要朗讀的文字。")

        when (cfg.tts.mode) {
            "fish_audio" -> synthFishAudio(cfg, clean)
            "siliconflow" -> synthSiliconFlow(cfg, clean)
            "minimax" -> synthMiniMax(cfg, clean)
            "remote_only", "remote_first" -> synthRemoteGptSovits(cfg, clean)
            else -> throw TtsError("Android 手機版不支援本機 PyTorch GPT-SoVITS，請選擇雲端語音或遠端自建節點。")
        }
    }

    suspend fun probeActive(cfg: AppConfig): Map<String, Any> = withContext(Dispatchers.IO) {
        try {
            val res = synthesize(cfg, "測試一下，聲音聽得清楚嗎？")
            mapOf("ok" to true, "source" to res.source, "detail" to "連線成功！已收到 ${res.audioBytes.size / 1024} KB 音訊 (${res.source})")
        } catch (e: Exception) {
            mapOf("ok" to false, "detail" to (e.message ?: "測試失敗"))
        }
    }

    private fun synthFishAudio(cfg: AppConfig, text: String): TtsAudioResult {
        val apiKey = vault.get("fish_api_key")
        if (apiKey.isBlank()) throw TtsError("尚未設定 Fish Audio API Key。")
        val baseUrl = cfg.tts.fish_base_url.trim().trimEnd('/').ifBlank { "https://api.fish.audio" }
        val model = cfg.tts.fish_model.trim().ifBlank { "s3-pro-free" }
        val refId = cfg.tts.fish_reference_id.trim()

        val baos = ByteArrayOutputStream()
        MessagePack.newDefaultPacker(baos).use { packer ->
            if (refId.isNotEmpty()) {
                packer.packMapHeader(4)
                packer.packString("text"); packer.packString(text)
                packer.packString("format"); packer.packString("mp3")
                packer.packString("latency"); packer.packString(cfg.tts.fish_latency)
                packer.packString("reference_id"); packer.packString(refId)
            } else {
                val ref = catalog.readRefAudioBytes(cfg.tts.ref_audio_path)
                val mapSize = if (ref != null) 4 else 3
                packer.packMapHeader(mapSize)
                packer.packString("text"); packer.packString(text)
                packer.packString("format"); packer.packString("mp3")
                packer.packString("latency"); packer.packString(cfg.tts.fish_latency)
                if (ref != null) {
                    packer.packString("references")
                    packer.packArrayHeader(1)
                    packer.packMapHeader(2)
                    packer.packString("audio")
                    packer.packBinaryHeader(ref.second.size)
                    packer.writePayload(ref.second)
                    packer.packString("text")
                    packer.packString(cfg.tts.prompt_text)
                }
            }
        }

        val req = Request.Builder()
            .url("$baseUrl/v1/tts")
            .addHeader("Authorization", "Bearer $apiKey")
            .addHeader("model", model)
            .addHeader("Content-Type", "application/msgpack")
            .post(baos.toByteArray().toRequestBody("application/msgpack".toMediaType()))
            .build()

        client(cfg.tts.timeout_seconds).newCall(req).execute().use { resp ->
            val bytes = resp.body?.bytes() ?: ByteArray(0)
            if (!resp.isSuccessful || bytes.size < 128) {
                throw TtsError("Fish Audio 合成失敗 (${resp.code})：${bytes.toString(Charsets.UTF_8).take(180)}")
            }
            return TtsAudioResult(bytes, resp.header("Content-Type") ?: "audio/mpeg", "fish_audio")
        }
    }

    private fun synthSiliconFlow(cfg: AppConfig, text: String): TtsAudioResult {
        val apiKey = vault.get("siliconflow_api_key")
        if (apiKey.isBlank()) throw TtsError("尚未設定矽基流動 API Key。")
        val baseUrl = cfg.tts.siliconflow_base_url.trim().trimEnd('/').ifBlank { "https://api.siliconflow.cn" }
        val payload = JsonObject().apply {
            addProperty("model", cfg.tts.siliconflow_model.ifBlank { "FunAudioLLM/CosyVoice2-0.5B" })
            addProperty("input", text)
            addProperty("voice", cfg.tts.siliconflow_voice.ifBlank { "FunAudioLLM/CosyVoice2-0.5B:anna" })
            addProperty("response_format", "mp3")
            addProperty("speed", cfg.tts.speed_factor)
        }
        val req = Request.Builder()
            .url("$baseUrl/v1/audio/speech")
            .addHeader("Authorization", "Bearer $apiKey")
            .post(gson.toJson(payload).toRequestBody(jsonMedia))
            .build()
        client(cfg.tts.timeout_seconds).newCall(req).execute().use { resp ->
            val bytes = resp.body?.bytes() ?: ByteArray(0)
            if (!resp.isSuccessful || bytes.size < 128) {
                throw TtsError("矽基流動合成失敗 (${resp.code})：${bytes.toString(Charsets.UTF_8).take(180)}")
            }
            return TtsAudioResult(bytes, "audio/mpeg", "siliconflow")
        }
    }

    private fun synthMiniMax(cfg: AppConfig, text: String): TtsAudioResult {
        val apiKey = vault.get("minimax_api_key")
        if (apiKey.isBlank()) throw TtsError("尚未設定 MiniMax API Key。")
        val baseUrl = cfg.tts.minimax_base_url.trim().trimEnd('/').ifBlank { "https://api.minimaxi.com" }
        val url = if (cfg.tts.minimax_group_id.isNotBlank()) {
            "$baseUrl/v1/t2a_v2?GroupId=${cfg.tts.minimax_group_id.trim()}"
        } else "$baseUrl/v1/t2a_v2"

        val payload = JsonObject().apply {
            addProperty("model", cfg.tts.minimax_model.ifBlank { "speech-2.8-turbo" })
            addProperty("text", text)
            addProperty("stream", false)
            add("voice_setting", JsonObject().apply {
                addProperty("voice_id", cfg.tts.minimax_voice_id.ifBlank { "female-shaonv" })
                addProperty("speed", cfg.tts.speed_factor)
                addProperty("vol", 1.0)
                addProperty("pitch", 0)
            })
            add("audio_setting", JsonObject().apply {
                addProperty("sample_rate", 32000)
                addProperty("bitrate", 128000)
                addProperty("format", "mp3")
                addProperty("channel", 1)
            })
        }
        val req = Request.Builder()
            .url(url)
            .addHeader("Authorization", "Bearer $apiKey")
            .post(gson.toJson(payload).toRequestBody(jsonMedia))
            .build()
        client(cfg.tts.timeout_seconds).newCall(req).execute().use { resp ->
            val raw = resp.body?.string().orEmpty()
            if (!resp.isSuccessful) throw TtsError("MiniMax 合成失敗 (${resp.code})：${raw.take(180)}")
            val obj = gson.fromJson(raw, JsonObject::class.java)
            val hex = obj.getAsJsonObject("data")?.get("audio")?.asString.orEmpty()
            if (hex.isBlank()) {
                val msg = obj.getAsJsonObject("base_resp")?.get("status_msg")?.asString ?: raw.take(150)
                throw TtsError("MiniMax 未回傳音訊：$msg")
            }
            return TtsAudioResult(hexToBytes(hex), "audio/mpeg", "minimax")
        }
    }

    private fun synthRemoteGptSovits(cfg: AppConfig, text: String): TtsAudioResult {
        val baseUrl = cfg.tts.remote_url.trim().trimEnd('/')
        if (baseUrl.isBlank()) throw TtsError("尚未填寫遠端自搭 GPT-SoVITS 伺服器網址。")
        val token = vault.get("remote_tts_token")
        val refPath = cfg.tts.remote_ref_audio_path.trim().ifBlank { cfg.tts.ref_audio_path }

        val reqBuilder = if (cfg.tts.api_style == "gptsovits_v1") {
            val httpUrl = "$baseUrl/".toHttpUrlOrNull()?.newBuilder()
                ?.addQueryParameter("text", text)
                ?.addQueryParameter("text_language", cfg.tts.text_lang)
                ?.build() ?: throw TtsError("無效的遠端網址：$baseUrl")
            Request.Builder().url(httpUrl).get()
        } else {
            val payload = JsonObject().apply {
                addProperty("text", text)
                addProperty("text_lang", cfg.tts.text_lang)
                addProperty("ref_audio_path", refPath)
                addProperty("prompt_text", cfg.tts.prompt_text)
                addProperty("prompt_lang", cfg.tts.prompt_lang)
                addProperty("speed_factor", cfg.tts.speed_factor)
                addProperty("media_type", "wav")
            }
            Request.Builder().url("$baseUrl/tts").post(gson.toJson(payload).toRequestBody(jsonMedia))
        }
        if (token.isNotBlank()) reqBuilder.addHeader("Authorization", "Bearer $token")

        client(cfg.tts.timeout_seconds).newCall(reqBuilder.build()).execute().use { resp ->
            val bytes = resp.body?.bytes() ?: ByteArray(0)
            if (!resp.isSuccessful || bytes.size < 128) {
                throw TtsError("遠端 GPT-SoVITS 合成失敗 (${resp.code})：${bytes.toString(Charsets.UTF_8).take(180)}")
            }
            return TtsAudioResult(bytes, resp.header("Content-Type") ?: "audio/wav", "remote")
        }
    }

    suspend fun cloneLocalVoice(cfg: AppConfig, provider: String): Map<String, Any> = withContext(Dispatchers.IO) {
        val (fname, wavBytes) = catalog.readRefAudioBytes(cfg.tts.ref_audio_path)
            ?: throw TtsError("找不到參考音檔：${cfg.tts.ref_audio_path}")

        when (provider) {
            "siliconflow" -> {
                val apiKey = vault.get("siliconflow_api_key")
                if (apiKey.isBlank()) throw TtsError("請先填入矽基流動 API Key。")
                val baseUrl = cfg.tts.siliconflow_base_url.trim().trimEnd('/').ifBlank { "https://api.siliconflow.cn" }
                val body = MultipartBody.Builder().setType(MultipartBody.FORM)
                    .addFormDataPart("model", cfg.tts.siliconflow_model.ifBlank { "FunAudioLLM/CosyVoice2-0.5B" })
                    .addFormDataPart("customName", "hanser_mobile_${System.currentTimeMillis() % 100000}")
                    .addFormDataPart("text", cfg.tts.prompt_text.ifBlank { "大家好，我是你們最喜歡的 Hanser 喔！" })
                    .addFormDataPart("file", fname, wavBytes.toRequestBody("audio/wav".toMediaType()))
                    .build()
                val req = Request.Builder()
                    .url("$baseUrl/v1/uploads/audio/voice")
                    .addHeader("Authorization", "Bearer $apiKey")
                    .post(body)
                    .build()
                client(45.0).newCall(req).execute().use { resp ->
                    val raw = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) throw TtsError("矽基流動音色上傳失敗 (${resp.code})：${raw.take(200)}")
                    val uri = gson.fromJson(raw, JsonObject::class.java)?.get("uri")?.asString.orEmpty()
                    if (uri.isBlank()) throw TtsError("未取得音色 URI：$raw")
                    mapOf("provider" to "siliconflow", "field" to "siliconflow_voice", "value" to uri, "message" to "矽基流動音色克隆成功！")
                }
            }
            "minimax" -> {
                val apiKey = vault.get("minimax_api_key")
                if (apiKey.isBlank()) throw TtsError("請先填入 MiniMax API Key。")
                val baseUrl = cfg.tts.minimax_base_url.trim().trimEnd('/').ifBlank { "https://api.minimaxi.com" }
                val uploadBody = MultipartBody.Builder().setType(MultipartBody.FORM)
                    .addFormDataPart("purpose", "voice_clone")
                    .addFormDataPart("file", fname, wavBytes.toRequestBody("audio/wav".toMediaType()))
                    .build()
                val upReq = Request.Builder()
                    .url("$baseUrl/v1/files/upload")
                    .addHeader("Authorization", "Bearer $apiKey")
                    .post(uploadBody)
                    .build()
                val fileId = client(45.0).newCall(upReq).execute().use { resp ->
                    val raw = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) throw TtsError("MiniMax 上傳音檔失敗 (${resp.code})：${raw.take(180)}")
                    gson.fromJson(raw, JsonObject::class.java)?.getAsJsonObject("file")?.get("file_id")?.asLong
                        ?: throw TtsError("MiniMax 未回傳 file_id：$raw")
                }
                val voiceId = "hanser_${System.currentTimeMillis() % 1000000}"
                val clonePayload = JsonObject().apply {
                    addProperty("file_id", fileId)
                    addProperty("voice_id", voiceId)
                }
                val clReq = Request.Builder()
                    .url("$baseUrl/v1/voice_clone")
                    .addHeader("Authorization", "Bearer $apiKey")
                    .post(gson.toJson(clonePayload).toRequestBody(jsonMedia))
                    .build()
                client(45.0).newCall(clReq).execute().use { resp ->
                    val raw = resp.body?.string().orEmpty()
                    if (!resp.isSuccessful) throw TtsError("MiniMax 克隆音色失敗 (${resp.code})：${raw.take(180)}")
                    mapOf("provider" to "minimax", "field" to "minimax_voice_id", "value" to voiceId, "message" to "MiniMax 音色克隆成功！")
                }
            }
            else -> throw TtsError("不支援此語音商的一鍵克隆：$provider")
        }
    }

    /**
     * Real-time WebSocket PCM Streaming Bridge (/ws/tts-stream) for Fish Audio & MiniMax!
     * Matches frontend audio_engine.js protocol 1:1.
     */
    suspend fun streamWebSocketBridge(cfg: AppConfig, clientWs: WebSocketSession) {
        val mode = cfg.tts.mode
        if (mode == "fish_audio") {
            bridgeFishLiveWs(cfg, clientWs)
        } else if (mode == "minimax") {
            bridgeMiniMaxLiveWs(cfg, clientWs)
        } else {
            clientWs.send(Frame.Text(gson.toJson(mapOf("type" to "error", "detail" to "目前模式不支援 WebSocket 串流，自動降級 HTTP"))))
        }
    }

    private suspend fun bridgeFishLiveWs(cfg: AppConfig, clientWs: WebSocketSession) {
        val apiKey = vault.get("fish_api_key")
        if (apiKey.isBlank()) {
            clientWs.send(Frame.Text(gson.toJson(mapOf("type" to "error", "detail" to "尚未設定 Fish Audio API Key"))))
            return
        }
        val baseUrl = cfg.tts.fish_base_url.trim().trimEnd('/').ifBlank { "https://api.fish.audio" }
        val wsUrl = baseUrl.replaceFirst("https://", "wss://").replaceFirst("http://", "ws://") + "/v1/tts/live"
        val model = cfg.tts.fish_model.trim().ifBlank { "s3-pro-free" }
        val refId = cfg.tts.fish_reference_id.trim()

        val done = CompletableDeferred<Unit>()
        val scope = CoroutineScope(Dispatchers.IO)
        val okClient = OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).build()

        val req = Request.Builder()
            .url(wsUrl)
            .addHeader("Authorization", "Bearer $apiKey")
            .addHeader("model", model)
            .build()

        var upstream: WebSocket? = null
        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                // Send Fish start event in MessagePack
                val baos = ByteArrayOutputStream()
                MessagePack.newDefaultPacker(baos).use { p ->
                    p.packMapHeader(2)
                    p.packString("event"); p.packString("start")
                    p.packString("request")
                    val ref = if (refId.isEmpty()) catalog.readRefAudioBytes(cfg.tts.ref_audio_path) else null
                    val fields = 4 + (if (refId.isNotEmpty() || ref != null) 1 else 0)
                    p.packMapHeader(fields)
                    p.packString("text"); p.packString("")
                    p.packString("format"); p.packString("pcm")
                    p.packString("sample_rate"); p.packInt(24000)
                    p.packString("latency"); p.packString(cfg.tts.fish_latency)
                    if (refId.isNotEmpty()) {
                        p.packString("reference_id"); p.packString(refId)
                    } else if (ref != null) {
                        p.packString("references")
                        p.packArrayHeader(1)
                        p.packMapHeader(2)
                        p.packString("audio"); p.packBinaryHeader(ref.second.size); p.writePayload(ref.second)
                        p.packString("text"); p.packString(cfg.tts.prompt_text)
                    }
                }
                webSocket.send(baos.toByteArray().toByteString())
                scope.launch {
                    try {
                        clientWs.send(Frame.Text(gson.toJson(mapOf("type" to "ready", "sample_rate" to 24000, "source" to "fish_audio"))))
                    } catch (_: Exception) {}
                }
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                try {
                    MessagePack.newDefaultUnpacker(bytes.toByteArray()).use { u ->
                        val mapCount = u.unpackMapHeader()
                        var eventName = ""
                        var audioChunk: ByteArray? = null
                        repeat(mapCount) {
                            val k = u.unpackString()
                            when (k) {
                                "event" -> eventName = u.unpackString()
                                "audio" -> {
                                    val len = u.unpackBinaryHeader()
                                    audioChunk = u.readPayload(len)
                                }
                                else -> u.skipValue()
                            }
                        }
                        if (eventName == "audio" && audioChunk != null && audioChunk!!.isNotEmpty()) {
                            scope.launch {
                                try { clientWs.send(Frame.Binary(true, audioChunk!!)) } catch (_: Exception) {}
                            }
                        } else if (eventName == "finish") {
                            scope.launch {
                                try { clientWs.send(Frame.Text(gson.toJson(mapOf("type" to "done")))) } catch (_: Exception) {}
                                done.complete(Unit)
                            }
                        }
                    }
                } catch (_: Exception) {}
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                scope.launch {
                    try { clientWs.send(Frame.Text(gson.toJson(mapOf("type" to "error", "detail" to (t.message ?: "WS error"))))) } catch (_: Exception) {}
                    done.complete(Unit)
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                done.complete(Unit)
            }
        }

        upstream = okClient.newWebSocket(req, listener)
        try {
            for (frame in clientWs.incoming) {
                if (frame is Frame.Text) {
                    val obj = gson.fromJson(frame.readText(), JsonObject::class.java)
                    val ev = obj.get("type")?.asString.orEmpty()
                    if (ev == "text") {
                        val txt = obj.get("text")?.asString.orEmpty()
                        if (txt.isNotEmpty()) {
                            val baos = ByteArrayOutputStream()
                            MessagePack.newDefaultPacker(baos).use { p ->
                                p.packMapHeader(2)
                                p.packString("event"); p.packString("text")
                                p.packString("text"); p.packString(txt)
                            }
                            upstream.send(baos.toByteArray().toByteString())
                        }
                    } else if (ev == "finish") {
                        val baos = ByteArrayOutputStream()
                        MessagePack.newDefaultPacker(baos).use { p ->
                            p.packMapHeader(1)
                            p.packString("event"); p.packString("stop")
                        }
                        upstream.send(baos.toByteArray().toByteString())
                        break
                    }
                }
            }
            done.await()
        } finally {
            upstream.close(1000, "done")
            okClient.dispatcher.executorService.shutdown()
        }
    }

    private suspend fun bridgeMiniMaxLiveWs(cfg: AppConfig, clientWs: WebSocketSession) {
        val apiKey = vault.get("minimax_api_key")
        if (apiKey.isBlank()) {
            clientWs.send(Frame.Text(gson.toJson(mapOf("type" to "error", "detail" to "尚未設定 MiniMax API Key"))))
            return
        }
        val baseUrl = cfg.tts.minimax_base_url.trim().trimEnd('/').ifBlank { "https://api.minimaxi.com" }
        val wsUrl = baseUrl.replaceFirst("https://", "wss://").replaceFirst("http://", "ws://") + "/ws/v1/t2a_v2"
        val done = CompletableDeferred<Unit>()
        val scope = CoroutineScope(Dispatchers.IO)
        val okClient = OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS).build()

        val req = Request.Builder().url(wsUrl).addHeader("Authorization", "Bearer $apiKey").build()
        val upstream = okClient.newWebSocket(req, object : WebSocketListener() {
            override fun onMessage(webSocket: WebSocket, text: String) {
                try {
                    val obj = gson.fromJson(text, JsonObject::class.java)
                    val ev = obj.get("event")?.asString.orEmpty()
                    when (ev) {
                        "connected_success" -> {
                            val startMsg = JsonObject().apply {
                                addProperty("event", "task_start")
                                addProperty("model", cfg.tts.minimax_model.ifBlank { "speech-2.8-turbo" })
                                add("voice_setting", JsonObject().apply {
                                    addProperty("voice_id", cfg.tts.minimax_voice_id.ifBlank { "female-shaonv" })
                                    addProperty("speed", cfg.tts.speed_factor)
                                    addProperty("vol", 1.0)
                                    addProperty("pitch", 0)
                                })
                                add("audio_setting", JsonObject().apply {
                                    addProperty("sample_rate", 32000)
                                    addProperty("format", "pcm")
                                    addProperty("channel", 1)
                                })
                            }
                            webSocket.send(gson.toJson(startMsg))
                        }
                        "task_started" -> {
                            scope.launch {
                                try { clientWs.send(Frame.Text(gson.toJson(mapOf("type" to "ready", "sample_rate" to 32000, "source" to "minimax")))) } catch (_: Exception) {}
                            }
                        }
                        "task_continued" -> {
                            val hex = obj.getAsJsonObject("data")?.get("audio")?.asString.orEmpty()
                            if (hex.isNotEmpty()) {
                                val pcm = hexToBytes(hex)
                                scope.launch {
                                    try { clientWs.send(Frame.Binary(true, pcm)) } catch (_: Exception) {}
                                }
                            }
                        }
                        "task_finished", "task_failed" -> {
                            scope.launch {
                                try {
                                    if (ev == "task_failed") {
                                        clientWs.send(Frame.Text(gson.toJson(mapOf("type" to "error", "detail" to "MiniMax WS failed"))))
                                    } else {
                                        clientWs.send(Frame.Text(gson.toJson(mapOf("type" to "done"))))
                                    }
                                } catch (_: Exception) {}
                                done.complete(Unit)
                            }
                        }
                    }
                } catch (_: Exception) {}
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                scope.launch {
                    try { clientWs.send(Frame.Text(gson.toJson(mapOf("type" to "error", "detail" to (t.message ?: "MiniMax WS error"))))) } catch (_: Exception) {}
                    done.complete(Unit)
                }
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                done.complete(Unit)
            }
        })

        try {
            for (frame in clientWs.incoming) {
                if (frame is Frame.Text) {
                    val obj = gson.fromJson(frame.readText(), JsonObject::class.java)
                    val ev = obj.get("type")?.asString.orEmpty()
                    if (ev == "text") {
                        val txt = obj.get("text")?.asString.orEmpty()
                        if (txt.isNotEmpty()) {
                            upstream.send(gson.toJson(mapOf("event" to "task_continue", "text" to txt)))
                        }
                    } else if (ev == "finish") {
                        upstream.send(gson.toJson(mapOf("event" to "task_finish")))
                        break
                    }
                }
            }
            done.await()
        } finally {
            upstream.close(1000, "done")
            okClient.dispatcher.executorService.shutdown()
        }
    }

    private fun hexToBytes(hex: String): ByteArray {
        val len = hex.length
        val data = ByteArray(len / 2)
        var i = 0
        while (i < len - 1) {
            data[i / 2] = ((Character.digit(hex[i], 16) shl 4) + Character.digit(hex[i + 1], 16)).toByte()
            i += 2
        }
        return data
    }
}
