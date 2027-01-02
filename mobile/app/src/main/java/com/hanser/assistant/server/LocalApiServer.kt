package com.hanser.assistant.server

import android.content.Context
import android.content.Intent
import android.net.Uri
import com.google.gson.Gson
import com.google.gson.JsonObject
import com.hanser.assistant.HanserMobileApp
import com.hanser.assistant.model.CharacterCard
import com.hanser.assistant.model.StagedImage
import com.hanser.assistant.net.AiServiceError
import com.hanser.assistant.net.BillingService
import com.hanser.assistant.net.TtsError
import com.hanser.assistant.net.VALID_EMOTIONS
import com.hanser.assistant.net.parseAiResponse
import com.hanser.assistant.net.splitTtsSegments
import com.hanser.assistant.service.AttachmentParser
import com.hanser.assistant.service.ImageUtils
import com.hanser.assistant.service.OverlayPetService
import com.hanser.assistant.service.ScreenCaptureService
import com.hanser.assistant.service.StagedAttachment
import com.hanser.assistant.service.VoiceCallService
import io.ktor.http.ContentType
import io.ktor.http.HttpHeaders
import io.ktor.http.HttpStatusCode
import io.ktor.http.content.PartData
import io.ktor.http.content.forEachPart
import io.ktor.http.content.streamProvider
import io.ktor.server.application.call
import io.ktor.server.application.install
import io.ktor.server.cio.CIO
import io.ktor.server.cio.CIOApplicationEngine
import io.ktor.server.engine.embeddedServer
import io.ktor.server.request.receiveMultipart
import io.ktor.server.request.receiveText
import io.ktor.server.response.header
import io.ktor.server.response.respondBytes
import io.ktor.server.response.respondText
import io.ktor.server.response.respondTextWriter
import io.ktor.server.routing.delete
import io.ktor.server.routing.get
import io.ktor.server.routing.patch
import io.ktor.server.routing.post
import io.ktor.server.routing.put
import io.ktor.server.routing.routing
import io.ktor.server.websocket.WebSockets
import io.ktor.server.websocket.webSocket
import io.ktor.websocket.Frame
import io.ktor.websocket.WebSocketSession
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import java.net.URLDecoder
import java.text.SimpleDateFormat
import java.util.Collections
import java.util.Date
import java.util.Locale
import java.util.concurrent.ConcurrentHashMap

interface MobileUiBridge {
    fun requestGalleryImage()
    fun requestCameraPhoto()
    fun requestScreenProjection()
    fun toggleFloatingOverlay()
    fun triggerNativeListenOnce()
    fun syncHandsFreeService(enabled: Boolean, background: Boolean)
}

class LocalApiServer(
    private val appContext: Context,
    private val app: HanserMobileApp,
    val port: Int
) {
    private val gson = Gson()
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val chatMutex = Mutex()
    private val wsClients = Collections.newSetFromMap(ConcurrentHashMap<WebSocketSession, Boolean>())
    private val stagedImages = LinkedHashMap<String, StagedImage>()
    private val stagedAttachments = LinkedHashMap<String, StagedAttachment>()
    private val recentImageHistory = ArrayList<Pair<String, StagedImage>>()

    fun getRecentImages(cfg: com.hanser.assistant.model.AppConfig): List<Pair<String, StagedImage>> {
        val limit = cfg.vision.recent_image_memory_count.coerceIn(0, 3)
        synchronized(recentImageHistory) {
            if (limit <= 0 || !cfg.vision.enabled) {
                recentImageHistory.clear()
                return emptyList()
            }
            return recentImageHistory.takeLast(limit)
        }
    }

    fun rememberImages(cfg: com.hanser.assistant.model.AppConfig, imgs: List<StagedImage>, sourceLabel: String = "對話圖片") {
        val limit = cfg.vision.recent_image_memory_count.coerceIn(0, 3)
        synchronized(recentImageHistory) {
            if (limit <= 0) {
                recentImageHistory.clear()
                return
            }
            if (imgs.isEmpty()) return
            val stamp = SimpleDateFormat("HH:mm:ss", Locale.US).format(Date())
            for (img in imgs) {
                recentImageHistory.add("$stamp $sourceLabel" to img)
            }
            while (recentImageHistory.size > limit) {
                recentImageHistory.removeAt(0)
            }
        }
    }

    fun clearRecentImages() {
        synchronized(recentImageHistory) {
            recentImageHistory.clear()
        }
    }

    @Volatile
    var uiBridge: MobileUiBridge? = null

    private var engine: CIOApplicationEngine? = null

    fun start() {
        if (engine != null) return
        engine = embeddedServer(CIO, host = "127.0.0.1", port = port) {
            install(WebSockets)
            routing {
                // -----------------------------------------------------------
                // Health & Bootstrap
                // -----------------------------------------------------------
                get("/api/health") {
                    call.respondJson(mapOf("status" to "ok", "mobile_app" to true, "desktop_app" to false))
                }

                // -----------------------------------------------------------
                // Autonomous Android Phone Control (AccessibilityService)
                // -----------------------------------------------------------
                get("/api/control/status") {
                    call.respondJson(app.phoneControl.getStatus())
                }

                post("/api/control/start") {
                    val body = gson.fromJson(call.receiveText(), JsonObject::class.java) ?: JsonObject()
                    val goal = body.get("goal")?.asString.orEmpty()
                    try {
                        call.respondJson(app.phoneControl.startTask(goal))
                    } catch (e: SecurityException) {
                        call.respondJson(mapOf("detail" to (e.message ?: "未啟用操控權限")), HttpStatusCode.Forbidden)
                    } catch (e: Exception) {
                        call.respondJson(mapOf("detail" to (e.message ?: "無法啟動手機操控")), HttpStatusCode.BadRequest)
                    }
                }

                post("/api/control/stop") {
                    call.respondJson(app.phoneControl.stopTask("使用者點擊停止按鈕"))
                }

                post("/api/control/confirm") {
                    val body = gson.fromJson(call.receiveText(), JsonObject::class.java) ?: JsonObject()
                    val cid = body.get("confirm_id")?.asString.orEmpty()
                    val approved = body.get("approved")?.asBoolean == true
                    call.respondJson(app.phoneControl.resolveConfirmation(cid, approved))
                }

                post("/api/control/open-accessibility") {
                    try {
                        val intent = android.content.Intent(android.provider.Settings.ACTION_ACCESSIBILITY_SETTINGS).apply {
                            addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        app.startActivity(intent)
                        call.respondJson(mapOf("ok" to true))
                    } catch (e: Exception) {
                        call.respondJson(mapOf("ok" to false, "detail" to (e.message ?: "無法開啟無障礙設定")), HttpStatusCode.BadRequest)
                    }
                }

                post("/api/control/open-app-details") {
                    try {
                        val intent = android.content.Intent(
                            android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                            android.net.Uri.parse("package:${app.packageName}")
                        ).apply {
                            addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        app.startActivity(intent)
                        call.respondJson(mapOf("ok" to true))
                    } catch (e: Exception) {
                        call.respondJson(mapOf("ok" to false, "detail" to (e.message ?: "無法開啟應用程式資訊")), HttpStatusCode.BadRequest)
                    }
                }

                get("/api/bootstrap") {
                    val cfg = app.configStore.config
                    val cards = app.assetCatalog.listCards()
                    val activeCard = app.assetCatalog.getCard(cfg.character.active_character_id) ?: cards.firstOrNull()
                    val appVer = getInstalledVersionName()
                    call.respondJson(
                        mapOf(
                            "config" to cfg,
                            "provider_summary" to cfg.activeProviderSummary(),
                            "secrets" to app.secretVault.maskedStatus(),
                            "persona" to app.memoryStore.data.persona,
                            "recent_messages" to app.memoryStore.data.short_term.takeLast(30),
                            "pmx_models" to app.assetCatalog.discoverPmxModels(),
                            "vmd_motions" to app.assetCatalog.discoverVmdMotions(),
                            "idle_voices" to app.assetCatalog.discoverIdleVoicesForCard(activeCard),
                            "character_cards" to cards,
                            "active_character_id" to (activeCard?.id ?: cfg.character.active_character_id),
                            "dances" to app.assetCatalog.listDances(),
                            "journals" to app.memoryStore.data.journals.take(20),
                            "watch_status" to getWatchStatus(),
                            "control_status" to app.phoneControl.getStatus(),
                            "mobile_app" to true,
                            "desktop_app" to false,
                            "app_version" to appVer,
                            "overlay_running" to OverlayPetService.isRunning,
                            "projection_granted" to ScreenCaptureService.isReady,
                            "hands_free_running" to VoiceCallService.isHandsFreeRunning
                        )
                    )
                }

                get("/api/system/check-update") {
                    val manual = call.request.queryParameters["manual"]?.equals("true", ignoreCase = true) == true
                    val cfg = app.configStore.config
                    val currentVer = getInstalledVersionName()
                    val currentClean = currentVer.trim().removePrefix("v").removePrefix("V").substringBefore("-")
                    val skippedVer = cfg.system.skipped_update_version.trim()
                    val repoApi = "https://api.github.com/repos/zihuanfeng520/Live2D-AI-Assistant/releases/latest"
                    val fallbackUrl = "https://github.com/zihuanfeng520/Live2D-AI-Assistant/releases"
                    try {
                        val client = okhttp3.OkHttpClient.Builder()
                            .connectTimeout(6, java.util.concurrent.TimeUnit.SECONDS)
                            .readTimeout(6, java.util.concurrent.TimeUnit.SECONDS)
                            .build()
                        val req = okhttp3.Request.Builder()
                            .url(repoApi)
                            .addHeader("Accept", "application/vnd.github+json")
                            .addHeader("User-Agent", "Live2D-AI-Assistant/$currentVer")
                            .get()
                            .build()
                        client.newCall(req).execute().use { resp ->
                            if (!resp.isSuccessful) {
                                call.respondJson(
                                    mapOf(
                                        "ok" to false,
                                        "current_version" to currentClean,
                                        "has_update" to false,
                                        "skipped" to false,
                                        "should_prompt" to false,
                                        "release_url" to fallbackUrl,
                                        "error" to "GitHub API 回應 HTTP ${resp.code}"
                                    )
                                )
                                return@get
                            }
                            val raw = resp.body?.string().orEmpty()
                            val obj = gson.fromJson(raw, JsonObject::class.java) ?: JsonObject()
                            val latestTag = obj.get("tag_name")?.takeIf { !it.isJsonNull }?.asString?.trim().orEmpty()
                            val latestVer = latestTag.removePrefix("v").removePrefix("V")
                            val releaseUrl = obj.get("html_url")?.takeIf { !it.isJsonNull }?.asString?.trim().orEmpty().ifEmpty { fallbackUrl }
                            val releaseName = obj.get("name")?.takeIf { !it.isJsonNull }?.asString?.trim().orEmpty().ifEmpty { latestTag }
                            val releaseNotes = obj.get("body")?.takeIf { !it.isJsonNull }?.asString?.trim().orEmpty().take(1200)
                            val publishedAt = obj.get("published_at")?.takeIf { !it.isJsonNull }?.asString?.trim().orEmpty()
                            var downloadUrl = releaseUrl
                            obj.getAsJsonArray("assets")?.forEach { el ->
                                val aObj = el.asJsonObject
                                val aname = aObj.get("name")?.takeIf { !it.isJsonNull }?.asString?.lowercase().orEmpty()
                                val aurl = aObj.get("browser_download_url")?.takeIf { !it.isJsonNull }?.asString?.trim().orEmpty()
                                if (aurl.isNotEmpty() && ("android" in aname || aname.endsWith(".apk"))) {
                                    downloadUrl = aurl
                                }
                            }
                            val hasUpdate = latestTag.isNotEmpty() && compareSemver(latestVer, currentClean) > 0
                            val isSkipped = skippedVer.isNotEmpty() &&
                                latestTag.lowercase().removePrefix("v") == skippedVer.lowercase().removePrefix("v")
                            val shouldPrompt = hasUpdate && (manual || !isSkipped)
                            call.respondJson(
                                mapOf(
                                    "ok" to true,
                                    "current_version" to currentClean,
                                    "latest_version" to latestVer,
                                    "latest_tag" to latestTag,
                                    "has_update" to hasUpdate,
                                    "skipped" to isSkipped,
                                    "should_prompt" to shouldPrompt,
                                    "release_name" to releaseName,
                                    "release_notes" to releaseNotes,
                                    "release_url" to releaseUrl,
                                    "download_url" to downloadUrl,
                                    "published_at" to publishedAt
                                )
                            )
                        }
                    } catch (e: Exception) {
                        call.respondJson(
                            mapOf(
                                "ok" to false,
                                "current_version" to currentClean,
                                "has_update" to false,
                                "skipped" to false,
                                "should_prompt" to false,
                                "release_url" to fallbackUrl,
                                "error" to "無法連線檢查更新（${e.javaClass.simpleName}）"
                            )
                        )
                    }
                }

                // -----------------------------------------------------------
                // Multi-File & Clipboard Attachments (Documents + Images)
                // -----------------------------------------------------------
                post("/api/attachments/upload") {
                    val cfg = app.configStore.config
                    val added = ArrayList<Map<String, Any?>>()
                    val errors = ArrayList<String>()
                    val multipart = call.receiveMultipart()
                    multipart.forEachPart { part ->
                        if (part is PartData.FileItem && added.size < AttachmentParser.MAX_ATTACHMENTS) {
                            val fname = part.originalFileName ?: "attachment"
                            val ctype = part.contentType?.toString().orEmpty()
                            try {
                                val bytes = part.streamProvider().use { it.readBytes() }
                                val item = AttachmentParser.parse(
                                    context = appContext,
                                    filename = fname,
                                    raw = bytes,
                                    contentType = ctype,
                                    maxImageWidth = maxOf(1280, cfg.vision.max_width),
                                    jpegQuality = maxOf(80, cfg.vision.jpeg_quality)
                                )
                                synchronized(stagedAttachments) {
                                    while (stagedAttachments.size >= 16) {
                                        val oldest = stagedAttachments.keys.firstOrNull() ?: break
                                        stagedAttachments.remove(oldest)
                                    }
                                    stagedAttachments[item.id] = item
                                }
                                added.add(item.toPublicMap())
                            } catch (e: Exception) {
                                errors.add("$fname：${e.message}")
                            }
                        }
                        part.dispose()
                    }
                    if (added.isEmpty() && errors.isNotEmpty()) {
                        call.respondJson(mapOf("detail" to errors.take(3).joinToString("；")), HttpStatusCode.BadRequest)
                    } else {
                        call.respondJson(mapOf("attachments" to added, "errors" to errors))
                    }
                }

                delete("/api/attachments/{id}") {
                    val id = call.parameters["id"].orEmpty()
                    val removed = synchronized(stagedAttachments) { stagedAttachments.remove(id) != null }
                    call.respondJson(mapOf("removed" to removed))
                }

                delete("/api/attachments") {
                    val cleared = synchronized(stagedAttachments) {
                        val n = stagedAttachments.size
                        stagedAttachments.clear()
                        n
                    }
                    call.respondJson(mapOf("cleared" to cleared))
                }

                // -----------------------------------------------------------
                // Chat & SSE Streaming Chat
                // -----------------------------------------------------------
                post("/api/chat") {
                    val body = gson.fromJson(call.receiveText(), JsonObject::class.java) ?: JsonObject()
                    val rawMsg = body.get("message")?.asString?.trim().orEmpty()
                    val attIds = body.getAsJsonArray("attachment_ids")?.mapNotNull {
                        it.takeIf { !it.isJsonNull }?.asString?.trim()?.takeIf { s -> s.isNotEmpty() }
                    }.orEmpty()
                    val hasAttachments = synchronized(stagedAttachments) { attIds.any { stagedAttachments.containsKey(it) } }
                    val stagedIds = extractStagedIds(body)
                    val includeShot = body.get("include_screenshot")?.asBoolean ?: false
                    val confirmed = body.get("confirmed_vision")?.asBoolean ?: false
                    val cfg = app.configStore.config
                    val hasStaged = synchronized(stagedImages) { stagedIds.any { stagedImages.containsKey(it) } }
                    val wantsShot = hasStaged || includeShot || "+截圖" in rawMsg || "+截图" in rawMsg
                    if (rawMsg.isEmpty() && !hasAttachments && !wantsShot) {
                        call.respondJson(mapOf("detail" to "訊息內容不能為空。"), HttpStatusCode.BadRequest)
                        return@post
                    }
                    val cleanMsg = rawMsg.replace("+截圖", "").replace("+截图", "").trim()
                        .ifEmpty {
                            when {
                                hasAttachments -> "請幫我查看並說明這些附加的檔案或圖片內容。"
                                wantsShot -> cfg.vision.default_f2_prompt
                                else -> ""
                            }
                        }

                    if (wantsShot && cfg.vision.confirm_before_send && !confirmed) {
                        val prov = cfg.activeProviderSummary()
                        val validIds = synchronized(stagedImages) { stagedIds.filter { stagedImages.containsKey(it) } }
                        call.respondJson(
                            mapOf(
                                "requires_vision_confirmation" to true,
                                "provider_summary" to prov,
                                "pending_message" to rawMsg,
                                "staged_screenshot_id" to validIds.firstOrNull(),
                                "staged_screenshot_ids" to validIds,
                                "notice" to if (validIds.size > 1) {
                                    "即將傳送 ${validIds.size} 張圖片至 ${prov["provider_label"]} (${prov["model"]})，圖片僅存於記憶體不寫入硬碟。"
                                } else {
                                    "即將傳送畫面至 ${prov["provider_label"]} (${prov["model"]})，圖片僅存於記憶體不寫入硬碟。"
                                }
                            )
                        )
                        return@post
                    }

                    chatMutex.withLock {
                        try {
                            val imgs: List<StagedImage> = if (wantsShot) {
                                val fromStaged = synchronized(stagedImages) {
                                    stagedIds.mapNotNull { stagedImages.remove(it) }
                                }
                                if (fromStaged.isNotEmpty()) {
                                    fromStaged
                                } else {
                                    val captured = ScreenCaptureService.instance?.captureCurrentScreen(
                                        cfg.vision.max_width,
                                        cfg.vision.jpeg_quality
                                    )
                                    if (captured != null) listOf(captured) else emptyList()
                                }
                            } else emptyList()

                            if (wantsShot && imgs.isEmpty()) {
                                call.respondJson(
                                    mapOf("detail" to "尚未取得螢幕畫面（請確認已授予螢幕擷取權限後再點一次「看圖」）。"),
                                    HttpStatusCode.PreconditionFailed
                                )
                                return@withLock
                            }

                            val attachedItems = synchronized(stagedAttachments) {
                                attIds.mapNotNull { stagedAttachments.remove(it) }
                            }
                            val attBundle = AttachmentParser.buildPromptAndMemory(cleanMsg, attachedItems)
                            val allImgs = imgs + attBundle.extraImages

                            val history = app.memoryStore.getRecentMessages(cfg.memory.max_short_term_turns)
                            val sysPrompt = app.memoryStore.buildSystemPrompt(
                                enableLongTerm = cfg.memory.enable_long_term,
                                query = cleanMsg,
                                maxFacts = cfg.memory.max_retrieved_facts,
                                availableDances = app.assetCatalog.listDances(),
                                uiLanguage = cfg.system.ui_language
                            )
                            val recentImgs = getRecentImages(cfg)
                            val reply = app.aiService.chat(cfg, sysPrompt, history, attBundle.llmUserText, allImgs, recentImgs)
                            if (allImgs.isNotEmpty()) rememberImages(cfg, allImgs, "對話圖片")
                            val userRec = app.memoryStore.addMessage("user", attBundle.memoryUserText, hasScreenshot = allImgs.isNotEmpty())
                            val botRec = app.memoryStore.addMessage("assistant", reply.text, reply.emotion)
                            val savedFacts = if (cfg.memory.enable_long_term) {
                                reply.rememberedFacts.map { app.memoryStore.addFact(it, "user_info") }
                            } else emptyList()

                            var compacted = false
                            if (cfg.memory.enable_long_term && app.memoryStore.data.short_term.size >= cfg.memory.auto_summarize_threshold) {
                                val older = app.memoryStore.data.short_term.dropLast(12)
                                val (sumTxt, extraFacts) = app.aiService.summarizeMemory(cfg, older)
                                if (sumTxt.isNotBlank()) {
                                    app.memoryStore.applyCompaction(sumTxt, extraFacts, 12)
                                    compacted = true
                                }
                            }
                            val segs = if (cfg.tts.enabled && cfg.tts.mode != "off" && !cfg.tts.muted) splitTtsSegments(reply.text) else emptyList()
                            val firstImg = imgs.firstOrNull()
                            call.respondJson(
                                mapOf(
                                    "user_message" to userRec,
                                    "assistant_message" to botRec,
                                    "emotion" to reply.emotion,
                                    "dance_id" to reply.danceId,
                                    "tts_segments" to segs,
                                    "remembered_facts" to savedFacts,
                                    "compacted" to compacted,
                                    "provider_summary" to cfg.activeProviderSummary(),
                                    "screenshot_meta" to firstImg?.let {
                                        mapOf(
                                            "width" to it.width,
                                            "height" to it.height,
                                            "kb" to imgs.sumOf { s -> maxOf(1, s.jpegBytes.size / 1024) },
                                            "count" to imgs.size
                                        )
                                    }
                                )
                            )
                        } catch (e: AiServiceError) {
                            call.respondJson(mapOf("detail" to (e.message ?: "AI 錯誤")), HttpStatusCode.BadGateway)
                        } catch (e: Exception) {
                            call.respondJson(mapOf("detail" to "對話錯誤：${e.message}"), HttpStatusCode.InternalServerError)
                        }
                    }
                }

                post("/api/chat/stream") {
                    val body = gson.fromJson(call.receiveText(), JsonObject::class.java) ?: JsonObject()
                    val rawMsg = body.get("message")?.asString?.trim().orEmpty()
                    val attIds = body.getAsJsonArray("attachment_ids")?.mapNotNull {
                        it.takeIf { !it.isJsonNull }?.asString?.trim()?.takeIf { s -> s.isNotEmpty() }
                    }.orEmpty()
                    val hasAttachments = synchronized(stagedAttachments) { attIds.any { stagedAttachments.containsKey(it) } }
                    val stagedIds = extractStagedIds(body)
                    val includeShot = body.get("include_screenshot")?.asBoolean ?: false
                    val confirmed = body.get("confirmed_vision")?.asBoolean ?: false
                    val cfg = app.configStore.config
                    val validIds = synchronized(stagedImages) { stagedIds.filter { stagedImages.containsKey(it) } }
                    val hasStaged = validIds.isNotEmpty()
                    val wantsShot = hasStaged || includeShot || "+截圖" in rawMsg || "+截图" in rawMsg
                    if (rawMsg.isEmpty() && !hasAttachments && !wantsShot) {
                        call.respondJson(mapOf("detail" to "訊息內容不能為空。"), HttpStatusCode.BadRequest)
                        return@post
                    }
                    val cleanMsg = rawMsg.replace("+截圖", "").replace("+截图", "").trim()
                        .ifEmpty {
                            when {
                                hasAttachments -> "請幫我查看並說明這些附加的檔案或圖片內容。"
                                wantsShot -> cfg.vision.default_f2_prompt
                                else -> ""
                            }
                        }

                    call.response.header(HttpHeaders.CacheControl, "no-cache")
                    call.respondTextWriter(contentType = ContentType.Text.EventStream) {
                        fun emit(ev: String, data: Any) {
                            write("event: $ev\ndata: ${gson.toJson(data)}\n\n")
                            flush()
                        }

                        if (wantsShot && cfg.vision.confirm_before_send && !confirmed) {
                            val prov = cfg.activeProviderSummary()
                            emit(
                                "confirm",
                                mapOf(
                                    "requires_vision_confirmation" to true,
                                    "provider_summary" to prov,
                                    "pending_message" to rawMsg,
                                    "staged_screenshot_id" to validIds.firstOrNull(),
                                    "staged_screenshot_ids" to validIds,
                                    "notice" to if (validIds.size > 1) {
                                        "即將傳送 ${validIds.size} 張圖片至 ${prov["provider_label"]} (${prov["model"]})，圖片僅存於記憶體不寫入硬碟。"
                                    } else {
                                        "即將傳送畫面至 ${prov["provider_label"]} (${prov["model"]})，圖片僅存於記憶體不寫入硬碟。"
                                    }
                                )
                            )
                            return@respondTextWriter
                        }

                        chatMutex.withLock {
                            try {
                                val imgs: List<StagedImage> = if (wantsShot) {
                                    val fromStaged = synchronized(stagedImages) {
                                        stagedIds.mapNotNull { stagedImages.remove(it) }
                                    }
                                    if (fromStaged.isNotEmpty()) {
                                        fromStaged
                                    } else {
                                        val captured = ScreenCaptureService.instance?.captureCurrentScreen(
                                            cfg.vision.max_width,
                                            cfg.vision.jpeg_quality
                                        )
                                        if (captured != null) listOf(captured) else emptyList()
                                    }
                                } else emptyList()

                                if (wantsShot && imgs.isEmpty()) {
                                    emit("error", mapOf("detail" to "尚未取得螢幕畫面（請確認已授予螢幕擷取權限後再點一次「看圖」）。"))
                                    return@withLock
                                }

                                val history = app.memoryStore.getRecentMessages(cfg.memory.max_short_term_turns)
                                val sysPrompt = app.memoryStore.buildSystemPrompt(
                                    enableLongTerm = cfg.memory.enable_long_term,
                                    query = cleanMsg,
                                    maxFacts = cfg.memory.max_retrieved_facts,
                                    availableDances = app.assetCatalog.listDances(),
                                    uiLanguage = cfg.system.ui_language
                                )
                                val ttsActive = cfg.tts.enabled && cfg.tts.mode != "off" && !cfg.tts.muted
                                val fullRaw = StringBuilder()
                                var headerResolved = false
                                var headerBuf = ""
                                var inBracket = false
                                var bracketBuf = ""
                                var sentenceBuf = ""
                                var emittedEmotion = "neutral"

                                fun flushSentences(force: Boolean) {
                                    if (!ttsActive) return
                                    if (!force) {
                                        while (true) {
                                            val m = Regex("[。！？!?；;\\n]").find(sentenceBuf)
                                            if (m != null) {
                                                val seg = sentenceBuf.substring(0, m.range.last + 1).trim()
                                                sentenceBuf = sentenceBuf.substring(m.range.last + 1)
                                                if (seg.isNotEmpty()) {
                                                    splitTtsSegments(seg).forEach { emit("sentence", mapOf("text" to it)) }
                                                }
                                                continue
                                            }
                                            if (sentenceBuf.length >= 38) {
                                                val mc = Regex("[，,、]").find(sentenceBuf.substring(14))
                                                if (mc != null) {
                                                    val cut = 14 + mc.range.last + 1
                                                    val seg = sentenceBuf.substring(0, cut).trim()
                                                    sentenceBuf = sentenceBuf.substring(cut)
                                                    if (seg.isNotEmpty()) {
                                                        splitTtsSegments(seg).forEach { emit("sentence", mapOf("text" to it)) }
                                                    }
                                                    continue
                                                }
                                            }
                                            break
                                        }
                                    } else if (sentenceBuf.isNotBlank()) {
                                        splitTtsSegments(sentenceBuf.trim()).forEach { emit("sentence", mapOf("text" to it)) }
                                        sentenceBuf = ""
                                    }
                                }

                                val attachedItems = synchronized(stagedAttachments) {
                                    attIds.mapNotNull { stagedAttachments.remove(it) }
                                }
                                val attBundle = AttachmentParser.buildPromptAndMemory(cleanMsg, attachedItems)
                                val allImgs = imgs + attBundle.extraImages

                                val recentImgs = getRecentImages(cfg)
                                app.aiService.chatStream(cfg, sysPrompt, history, attBundle.llmUserText, allImgs, recentImgs).collect { chunk ->
                                    fullRaw.append(chunk)
                                    var visible = ""
                                    if (!headerResolved) {
                                        headerBuf += chunk
                                        val trimmed = headerBuf.trimStart()
                                        if (trimmed.startsWith("[")) {
                                            val endIdx = trimmed.indexOf(']')
                                            if (endIdx == -1 && trimmed.length < 32) return@collect
                                            if (endIdx != -1) {
                                                val tag = trimmed.substring(0, endIdx + 1)
                                                val em = Regex("\\[emotion\\s*:\\s*([a-zA-Z_]+)]", RegexOption.IGNORE_CASE).matchEntire(tag)
                                                if (em != null && em.groupValues[1].lowercase() in VALID_EMOTIONS) {
                                                    emittedEmotion = em.groupValues[1].lowercase()
                                                    visible = trimmed.substring(endIdx + 1).trimStart()
                                                } else {
                                                    visible = trimmed
                                                }
                                            } else {
                                                visible = headerBuf
                                            }
                                            headerResolved = true
                                            emit("emotion", mapOf("emotion" to emittedEmotion))
                                        } else if (trimmed.isNotEmpty()) {
                                            headerResolved = true
                                            visible = headerBuf
                                            emit("emotion", mapOf("emotion" to emittedEmotion))
                                        }
                                    } else {
                                        visible = chunk
                                    }

                                    val cleanOut = StringBuilder()
                                    for (ch in visible) {
                                        if (inBracket) {
                                            bracketBuf += ch
                                            if (ch == ']') {
                                                val low = bracketBuf.lowercase()
                                                if (!low.startsWith("[remember") && !low.startsWith("[dance")) {
                                                    cleanOut.append(bracketBuf)
                                                }
                                                inBracket = false
                                                bracketBuf = ""
                                            }
                                        } else if (ch == '[') {
                                            inBracket = true
                                            bracketBuf = "["
                                        } else {
                                            cleanOut.append(ch)
                                        }
                                    }

                                    if (cleanOut.isNotEmpty()) {
                                        val s = cleanOut.toString()
                                        emit("delta", mapOf("text" to s))
                                        sentenceBuf += s
                                        flushSentences(false)
                                    }
                                }

                                val tail = buildString {
                                    if (!headerResolved && headerBuf.isNotEmpty()) append(headerBuf)
                                    if (inBracket && bracketBuf.isNotEmpty()) {
                                        val low = bracketBuf.lowercase()
                                        if (!low.startsWith("[remember") && !low.startsWith("[dance")) append(bracketBuf)
                                    }
                                }
                                if (tail.isNotEmpty()) {
                                    emit("delta", mapOf("text" to tail))
                                    sentenceBuf += tail
                                }
                                flushSentences(true)

                                val parsed = parseAiResponse(fullRaw.toString())
                                val finalText = parsed.text.ifBlank { "嗯？我剛剛好像走神了一下下，可以再說一次嗎？" }
                                val finalEmotion = if (emittedEmotion != "neutral") emittedEmotion else parsed.emotion
                                val userRec = app.memoryStore.addMessage("user", attBundle.memoryUserText, hasScreenshot = allImgs.isNotEmpty())
                                if (allImgs.isNotEmpty()) rememberImages(cfg, allImgs, "對話圖片")
                                val botRec = app.memoryStore.addMessage("assistant", finalText, finalEmotion)
                                val savedFacts = if (cfg.memory.enable_long_term) {
                                    parsed.rememberedFacts.map { app.memoryStore.addFact(it, "user_info") }
                                } else emptyList()

                                var compacted = false
                                if (cfg.memory.enable_long_term && app.memoryStore.data.short_term.size >= cfg.memory.auto_summarize_threshold) {
                                    val older = app.memoryStore.data.short_term.dropLast(12)
                                    val (sumTxt, extraFacts) = app.aiService.summarizeMemory(cfg, older)
                                    if (sumTxt.isNotBlank()) {
                                        app.memoryStore.applyCompaction(sumTxt, extraFacts, 12)
                                        compacted = true
                                    }
                                }
                                val firstImg = imgs.firstOrNull()
                                emit(
                                    "done",
                                    mapOf(
                                        "user_message" to userRec,
                                        "assistant_message" to botRec,
                                        "emotion" to finalEmotion,
                                        "dance_id" to parsed.danceId,
                                        "remembered_facts" to savedFacts,
                                        "compacted" to compacted,
                                        "provider_summary" to cfg.activeProviderSummary(),
                                        "screenshot_meta" to firstImg?.let {
                                            mapOf(
                                                "width" to it.width,
                                                "height" to it.height,
                                                "kb" to imgs.sumOf { s -> maxOf(1, s.jpegBytes.size / 1024) },
                                                "count" to imgs.size
                                            )
                                        }
                                    )
                                )
                            } catch (e: AiServiceError) {
                                emit("error", mapOf("detail" to (e.message ?: "AI 錯誤")))
                            } catch (e: Exception) {
                                emit("error", mapOf("detail" to "串流對話錯誤：${e.message}"))
                            }
                        }
                    }
                }

                // -----------------------------------------------------------
                // Vision Staging (Screen / Gallery / Camera) & Watch Companion
                // -----------------------------------------------------------
                post("/api/vision/stage") {
                    val cfg = app.configStore.config
                    if (!cfg.vision.enabled) {
                        call.respondJson(mapOf("detail" to "視覺分析目前已關閉。"), HttpStatusCode.BadRequest)
                        return@post
                    }
                    val shot = ScreenCaptureService.instance?.captureCurrentScreen(cfg.vision.max_width, cfg.vision.jpeg_quality)
                    if (shot == null) {
                        call.respondJson(
                            mapOf("requires_projection" to true, "detail" to "尚未開啟螢幕截圖權限（可點「相簿／拍照」免權限選圖，或先授權螢幕截圖）。"),
                            HttpStatusCode(428, "Precondition Required")
                        )
                        return@post
                    }
                    stageImage(shot)
                    call.respondJson(
                        mapOf(
                            "screenshot_id" to shot.id,
                            "width" to shot.width,
                            "height" to shot.height,
                            "kb" to maxOf(1, shot.jpegBytes.size / 1024),
                            "thumbnail_data_url" to shot.thumbnailDataUrl
                        )
                    )
                }

                delete("/api/vision/stage/{id}") {
                    val id = call.parameters["id"].orEmpty()
                    val removed = synchronized(stagedImages) { stagedImages.remove(id) != null }
                    call.respondJson(mapOf("removed" to removed))
                }

                get("/api/vision/watch/status") {
                    call.respondJson(getWatchStatus())
                }

                post("/api/vision/watch/toggle") {
                    val cur = app.configStore.config.vision.watch_mode_enabled
                    if (!cur && !ScreenCaptureService.isReady) {
                        uiBridge?.requestScreenProjection()
                        call.respondJson(mapOf("enabled" to false, "needs_projection" to true, "status" to getWatchStatus()))
                        return@post
                    }
                    val nextOn = !cur
                    val updated = app.configStore.updateFromJsonPatch("""{"vision":{"watch_mode_enabled":$nextOn}}""")
                    ScreenCaptureService.instance?.resetBaseline()
                    broadcast("config_updated", updated)
                    broadcast("watch_mode_changed", mapOf("enabled" to nextOn))
                    call.respondJson(mapOf("enabled" to nextOn, "status" to getWatchStatus()))
                }

                post("/api/vision/watch/check-now") {
                    val svc = ScreenCaptureService.instance
                    if (svc == null) {
                        uiBridge?.requestScreenProjection()
                        call.respondJson(mapOf("reacted" to false, "detail" to "請先授權螢幕截圖權限"))
                    } else {
                        call.respondJson(svc.checkOnce(force = true))
                    }
                }

                // -----------------------------------------------------------
                // TTS HTTP & Live WebSocket Streaming
                // -----------------------------------------------------------
                post("/api/tts/synthesize") {
                    if (app.configStore.config.tts.muted) {
                        call.respondJson(mapOf("detail" to "目前為靜音模式"), HttpStatusCode.Conflict)
                        return@post
                    }
                    val body = gson.fromJson(call.receiveText(), JsonObject::class.java)
                    val txt = body?.get("text")?.asString.orEmpty()
                    try {
                        val res = app.ttsService.synthesize(app.configStore.config, txt)
                        call.response.header("X-TTS-Source", res.source)
                        call.respondBytes(res.audioBytes, ContentType.parse(res.mediaType))
                    } catch (e: TtsError) {
                        call.respondJson(mapOf("detail" to (e.message ?: "語音合成失敗")), HttpStatusCode.BadGateway)
                    }
                }

                get("/api/tts/probe") {
                    call.respondJson(app.ttsService.probeActive(app.configStore.config))
                }

                post("/api/tts/clone-voice") {
                    val body = gson.fromJson(call.receiveText(), JsonObject::class.java)
                    val provider = body?.get("provider")?.asString.orEmpty()
                    try {
                        val res = app.ttsService.cloneLocalVoice(app.configStore.config, provider).toMutableMap()
                        val field = res["field"]?.toString()
                        val value = res["value"]?.toString()
                        if (!field.isNullOrBlank() && !value.isNullOrBlank()) {
                            val updated = app.configStore.updateFromJsonPatch("""{"tts":{"$field":${gson.toJson(value)}}}""")
                            broadcast("config_updated", updated)
                            res["config"] = updated
                        }
                        call.respondJson(res)
                    } catch (e: TtsError) {
                        call.respondJson(mapOf("detail" to (e.message ?: "克隆失敗")), HttpStatusCode.BadRequest)
                    }
                }

                webSocket("/ws/tts-stream") {
                    app.ttsService.streamWebSocketBridge(app.configStore.config, this)
                }

                // -----------------------------------------------------------
                // Config & Encrypted Keystore Secrets
                // -----------------------------------------------------------
                get("/api/config") {
                    val cfg = app.configStore.config
                    call.respondJson(mapOf("config" to cfg, "provider_summary" to cfg.activeProviderSummary()))
                }

                patch("/api/config") {
                    val patchTxt = call.receiveText()
                    val updated = app.configStore.updateFromJsonPatch(patchTxt)
                    uiBridge?.syncHandsFreeService(updated.stt.enabled && updated.stt.hands_free_enabled, updated.stt.background_voice_call)
                    broadcast("config_updated", updated)
                    call.respondJson(mapOf("config" to updated, "provider_summary" to updated.activeProviderSummary()))
                }

                post("/api/config/reload") {
                    val cfg = app.configStore.reload()
                    broadcast("config_updated", cfg)
                    call.respondJson(mapOf("config" to cfg))
                }

                post("/api/config/edition") {
                    val body = gson.fromJson(call.receiveText(), JsonObject::class.java)
                    val ed = body?.get("edition")?.asString.orEmpty()
                    val updated = app.configStore.applyEdition(ed)
                    broadcast("config_updated", updated)
                    call.respondJson(mapOf("config" to updated))
                }

                get("/api/secrets") {
                    call.respondJson(mapOf("secrets" to app.secretVault.maskedStatus()))
                }

                get("/api/billing/balance") {
                    val svc = BillingService(app.secretVault)
                    call.respondJson(svc.queryActiveBalances(app.configStore.config))
                }

                post("/api/secrets") {
                    val obj = gson.fromJson(call.receiveText(), JsonObject::class.java) ?: JsonObject()
                    val map = LinkedHashMap<String, String?>()
                    for ((k, v) in obj.entrySet()) {
                        map[k] = if (v.isJsonNull) null else v.asString
                    }
                    app.secretVault.setMany(map)
                    call.respondJson(mapOf("secrets" to app.secretVault.maskedStatus(), "message" to "憑證已透過 Android Keystore 硬體加密儲存。"))
                }

                // -----------------------------------------------------------
                // Memory, SQLite FTS Search & Character Daily Journals
                // -----------------------------------------------------------
                get("/api/memory") {
                    call.respondJson(app.memoryStore.data)
                }

                patch("/api/memory/persona") {
                    val obj = gson.fromJson(call.receiveText(), JsonObject::class.java) ?: JsonObject()
                    val map = obj.entrySet().associate { it.key to (if (it.value.isJsonNull) null else it.value.asString) }
                    val updated = app.memoryStore.updatePersona(map)
                    val activeCard = app.assetCatalog.getCard(app.configStore.config.character.active_character_id)
                    if (activeCard != null) {
                        activeCard.persona = updated.copy()
                        app.assetCatalog.saveCard(activeCard)
                    }
                    call.respondJson(mapOf("persona" to updated))
                }

                post("/api/memory/facts") {
                    val obj = gson.fromJson(call.receiveText(), JsonObject::class.java)
                    val content = obj?.get("content")?.asString?.trim().orEmpty()
                    val cat = obj?.get("category")?.asString ?: "fact"
                    if (content.isEmpty()) {
                        call.respondJson(mapOf("detail" to "記憶內容不能為空"), HttpStatusCode.BadRequest)
                        return@post
                    }
                    call.respondJson(mapOf("fact" to app.memoryStore.addFact(content, cat)))
                }

                delete("/api/memory/facts/{id}") {
                    val ok = app.memoryStore.deleteFact(call.parameters["id"].orEmpty())
                    call.respondJson(mapOf("deleted" to ok))
                }

                get("/api/memory/search") {
                    val q = call.request.queryParameters["q"].orEmpty()
                    val lim = call.request.queryParameters["limit"]?.toIntOrNull()?.coerceIn(1, 50) ?: 15
                    call.respondJson(mapOf("query" to q, "results" to app.memoryStore.searchMemories(q, limit = lim)))
                }

                post("/api/memory/summarize") {
                    val msgs = app.memoryStore.data.short_term
                    if (msgs.size < 2) {
                        call.respondJson(mapOf("compacted" to false, "message" to "對話數量還很少，無須壓縮摘要。"))
                        return@post
                    }
                    val (sumTxt, facts) = app.aiService.summarizeMemory(app.configStore.config, msgs)
                    val entry = app.memoryStore.applyCompaction(sumTxt, facts, minOf(6, msgs.size))
                    call.respondJson(mapOf("compacted" to true, "summary" to entry, "extracted_facts" to facts, "memory" to app.memoryStore.data))
                }

                delete("/api/memory/short-term") {
                    app.memoryStore.clearShortTerm()
                    clearRecentImages()
                    call.respondJson(mapOf("cleared" to true))
                }

                delete("/api/memory/all") {
                    app.memoryStore.clearAll()
                    clearRecentImages()
                    call.respondJson(mapOf("cleared" to true))
                }

                get("/api/memory/journal") {
                    call.respondJson(mapOf("journals" to app.memoryStore.data.journals))
                }

                post("/api/memory/journal/generate") {
                    val cfg = app.configStore.config
                    val p = app.memoryStore.data.persona
                    val (title, mood, content) = app.aiService.generateDailyJournal(
                        cfg, p.name, p.user_nickname, p.speaking_style,
                        app.memoryStore.data.short_term.takeLast(24),
                        app.memoryStore.data.long_term_facts.takeLast(10).map { it.content }
                    )
                    val entry = app.memoryStore.addJournal(title, content, mood, cfg.character.active_character_id, p.name)
                    call.respondJson(mapOf("journal" to entry, "journals" to app.memoryStore.data.journals))
                }

                delete("/api/memory/journal/{id}") {
                    call.respondJson(mapOf("deleted" to app.memoryStore.deleteJournal(call.parameters["id"].orEmpty())))
                }

                // -----------------------------------------------------------
                // Multi-Character Cards, PMX Zip Import & Dances
                // -----------------------------------------------------------
                get("/api/characters") {
                    call.respondJson(
                        mapOf(
                            "active_character_id" to app.configStore.config.character.active_character_id,
                            "cards" to app.assetCatalog.listCards()
                        )
                    )
                }

                post("/api/characters/activate") {
                    val obj = gson.fromJson(call.receiveText(), JsonObject::class.java)
                    val cardId = obj?.get("card_id")?.asString.orEmpty()
                    val card = app.assetCatalog.getCard(cardId)
                    if (card == null) {
                        call.respondJson(mapOf("detail" to "找不到角色卡：$cardId"), HttpStatusCode.NotFound)
                        return@post
                    }
                    // Save previous persona back to previous card
                    val prevId = app.configStore.config.character.active_character_id
                    if (prevId != card.id) {
                        app.assetCatalog.getCard(prevId)?.let { prev ->
                            prev.persona = app.memoryStore.data.persona.copy()
                            app.assetCatalog.saveCard(prev)
                        }
                    }
                    val persona = app.memoryStore.setPersona(card.persona)
                    val patchMap = linkedMapOf<String, Any>(
                        "character" to mapOf("active_character_id" to card.id, "model_id" to card.model_id),
                        "tts" to buildMap {
                            put("ref_audio_path", card.voice.ref_audio_path)
                            put("prompt_text", card.voice.prompt_text)
                            put("prompt_lang", card.voice.prompt_lang.ifBlank { "zh" })
                            if (card.voice.fish_reference_id.isNotBlank()) put("fish_reference_id", card.voice.fish_reference_id)
                            if (card.voice.siliconflow_voice.isNotBlank()) put("siliconflow_voice", card.voice.siliconflow_voice)
                            if (card.voice.minimax_voice_id.isNotBlank()) put("minimax_voice_id", card.voice.minimax_voice_id)
                        }
                    )
                    val updated = app.configStore.updateFromJsonPatch(gson.toJson(patchMap))
                    val idleVoices = app.assetCatalog.discoverIdleVoicesForCard(card)
                    val payload = mapOf(
                        "card" to card,
                        "active_character_id" to card.id,
                        "config" to updated,
                        "persona" to persona,
                        "idle_voices" to idleVoices
                    )
                    broadcast("character_changed", payload)
                    broadcast("config_updated", updated)
                    call.respondJson(payload)
                }

                put("/api/characters/{id}") {
                    val card = gson.fromJson(call.receiveText(), CharacterCard::class.java)
                    card.id = call.parameters["id"].orEmpty()
                    val saved = app.assetCatalog.saveCard(card)
                    if (app.configStore.config.character.active_character_id == saved.id) {
                        app.memoryStore.setPersona(saved.persona)
                    }
                    call.respondJson(mapOf("card" to saved, "cards" to app.assetCatalog.listCards()))
                }

                post("/api/ai/local-models") {
                    val body = try {
                        gson.fromJson(call.receiveText(), JsonObject::class.java) ?: JsonObject()
                    } catch (_: Exception) {
                        JsonObject()
                    }
                    val baseUrl = body.get("base_url")?.asString?.trim()?.trimEnd('/')
                        ?.takeIf { it.isNotEmpty() }
                        ?: app.configStore.config.ai.local_llm_base_url.trimEnd('/')
                    val urls = mutableListOf("$baseUrl/models")
                    if (baseUrl.endsWith("/v1")) urls.add("${baseUrl.removeSuffix("/v1")}/api/tags")
                    val probeClient = okhttp3.OkHttpClient.Builder()
                        .connectTimeout(4, java.util.concurrent.TimeUnit.SECONDS)
                        .readTimeout(5, java.util.concurrent.TimeUnit.SECONDS)
                        .build()
                    var lastErr = "無法連線至本機/區網 LLM 服務"
                    var found: List<String>? = null
                    for (u in urls) {
                        try {
                            val req = okhttp3.Request.Builder().url(u).get().build()
                            probeClient.newCall(req).execute().use { resp ->
                                if (!resp.isSuccessful) {
                                    lastErr = "HTTP ${resp.code}"
                                } else {
                                    val txt = resp.body?.string().orEmpty()
                                    val obj = gson.fromJson(txt, JsonObject::class.java)
                                    val names = LinkedHashSet<String>()
                                    obj?.getAsJsonArray("data")?.forEach { el ->
                                        val o = el.asJsonObject
                                        val id = o.get("id")?.asString ?: o.get("name")?.asString
                                        if (!id.isNullOrBlank()) names.add(id.trim())
                                    }
                                    obj?.getAsJsonArray("models")?.forEach { el ->
                                        val o = el.asJsonObject
                                        val id = o.get("name")?.asString ?: o.get("model")?.asString ?: o.get("id")?.asString
                                        if (!id.isNullOrBlank()) names.add(id.trim())
                                    }
                                    found = names.toList()
                                }
                            }
                            if (found != null) break
                        } catch (e: Exception) {
                            lastErr = e.message ?: e.javaClass.simpleName
                        }
                    }
                    if (found != null) {
                        call.respondJson(mapOf("ok" to true, "models" to found!!))
                    } else {
                        call.respondJson(mapOf("ok" to false, "models" to emptyList<String>(), "error" to lastErr))
                    }
                }

                post("/api/pmx/import") {
                    val multipart = call.receiveMultipart()
                    var fname = "custom.zip"
                    var bytes: ByteArray? = null
                    multipart.forEachPart { part ->
                        if (part is PartData.FileItem) {
                            fname = part.originalFileName ?: fname
                            bytes = part.streamProvider().use { it.readBytes() }
                        }
                        part.dispose()
                    }
                    val raw = bytes ?: run {
                        call.respondJson(mapOf("detail" to "未收到檔案"), HttpStatusCode.BadRequest)
                        return@post
                    }
                    try {
                        val lower = fname.lowercase()
                        val res = (if (lower.endsWith(".zip")) {
                            app.assetCatalog.importPmxZip(raw, fname)
                        } else {
                            app.assetCatalog.importSingleModel(raw, fname)
                        }).toMutableMap()
                        val pmx = app.assetCatalog.discoverPmxModels()
                        val cards = app.assetCatalog.listCards()
                        res["pmx_models"] = pmx
                        res["character_cards"] = cards
                        broadcast("assets_updated", mapOf("pmx_models" to pmx, "character_cards" to cards))
                        call.respondJson(res)
                    } catch (e: Exception) {
                        call.respondJson(mapOf("detail" to (e.message ?: "匯入失敗")), HttpStatusCode.BadRequest)
                    }
                }

                get("/api/dances") {
                    call.respondJson(mapOf("dances" to app.assetCatalog.listDances()))
                }

                post("/api/dances/import") {
                    val multipart = call.receiveMultipart()
                    val files = ArrayList<Pair<String, ByteArray>>()
                    multipart.forEachPart { part ->
                        if (part is PartData.FileItem) {
                            val n = part.originalFileName ?: "dance.vmd"
                            files.add(n to part.streamProvider().use { it.readBytes() })
                        }
                        part.dispose()
                    }
                    try {
                        val res = app.assetCatalog.importDanceFiles(files).toMutableMap()
                        val dances = app.assetCatalog.listDances()
                        res["dances"] = dances
                        broadcast("dances_updated", mapOf("dances" to dances))
                        call.respondJson(res)
                    } catch (e: Exception) {
                        call.respondJson(mapOf("detail" to (e.message ?: "匯入舞蹈失敗")), HttpStatusCode.BadRequest)
                    }
                }

                delete("/api/dances/{id}") {
                    try {
                        val ok = app.assetCatalog.deleteDance(call.parameters["id"].orEmpty())
                        val dances = app.assetCatalog.listDances()
                        broadcast("dances_updated", mapOf("dances" to dances))
                        call.respondJson(mapOf("deleted" to ok, "dances" to dances))
                    } catch (e: Exception) {
                        call.respondJson(mapOf("detail" to (e.message ?: "刪除失敗")), HttpStatusCode.BadRequest)
                    }
                }

                get("/api/models") {
                    val cfg = app.configStore.config
                    val editions = listOf(
                        mapOf(
                            "id" to "desktop-text",
                            "name" to "極簡純文字版",
                            "description" to "3D 角色互動、懸浮桌寵、雲端 AI 聊天與拍照／截圖視覺（最省電零語音 API 費）。",
                            "features" to listOf("3D MMD 全 5 套", "桌面懸浮桌寵", "雲端 AI 聊天", "相簿／螢幕視覺")
                        ),
                        mapOf(
                            "id" to "cloud-voice",
                            "name" to "雲端極速語音版（推薦手機）",
                            "description" to "手機零負擔！支援 Fish Audio / 矽基流動 / MiniMax WebSocket 極速克隆語音 ＋ Android 原生免費語音辨識。",
                            "features" to listOf("WebSocket 秒出聲", "Android 原生免費 STT", "硬體回音消除 VAD", "零顯存壓力")
                        ),
                        mapOf(
                            "id" to "remote-voice",
                            "name" to "遠端自建 GPT-SoVITS 版",
                            "description" to "連線你在家裡電腦或雲端伺服器開好的 GPT-SoVITS 節點，享受專屬訓練權重音色。",
                            "features" to listOf("連家中電腦 SoVITS", "Android 原生免費 STT", "嘴型同步", "完整日記與記憶")
                        )
                    )
                    call.respondJson(
                        mapOf(
                            "editions" to editions,
                            "current_edition" to cfg.edition,
                            "pmx_models" to app.assetCatalog.discoverPmxModels(),
                            "vmd_motions" to app.assetCatalog.discoverVmdMotions(),
                            "idle_voices_count" to app.assetCatalog.discoverIdleVoicesForCard(app.assetCatalog.getCard(cfg.character.active_character_id)).size,
                            "idle_voices_size" to "內建",
                            "whisper_models" to emptyList<Any>(),
                            "tts_resources" to listOf(
                                mapOf(
                                    "id" to "gptsovits-ref",
                                    "name" to "Hanser 語音參考音檔 (voice/ref.wav)",
                                    "purpose" to "用於 Fish Audio / 矽基流動 / MiniMax 雲端一鍵克隆 Hanser 音色。",
                                    "installed" to true,
                                    "installed_size" to "275 KB"
                                )
                            )
                        )
                    )
                }

                // -----------------------------------------------------------
                // Mobile Native Action Endpoints (Overlay, Camera, Gallery, Voice, External URL)
                // -----------------------------------------------------------
                post("/api/mobile/overlay/toggle") {
                    uiBridge?.toggleFloatingOverlay()
                    call.respondJson(mapOf("ok" to true, "running" to OverlayPetService.isRunning))
                }

                post("/api/mobile/vision/pick-gallery") {
                    uiBridge?.requestGalleryImage()
                    call.respondJson(mapOf("ok" to true))
                }

                post("/api/mobile/vision/take-photo") {
                    uiBridge?.requestCameraPhoto()
                    call.respondJson(mapOf("ok" to true))
                }

                post("/api/mobile/vision/request-projection") {
                    uiBridge?.requestScreenProjection()
                    call.respondJson(mapOf("ok" to true))
                }

                post("/api/mobile/voice/listen-once") {
                    uiBridge?.triggerNativeListenOnce()
                    call.respondJson(mapOf("ok" to true))
                }

                post("/api/mobile/voice/speaking-state") {
                    val obj = gson.fromJson(call.receiveText(), JsonObject::class.java)
                    VoiceCallService.assistantSpeaking = obj?.get("speaking")?.asBoolean ?: false
                    call.respondJson(mapOf("ok" to true))
                }

                post("/api/desktop/open-url") {
                    val obj = gson.fromJson(call.receiveText(), JsonObject::class.java)
                    val url = obj?.get("url")?.asString?.trim().orEmpty()
                    if (url.startsWith("https://")) {
                        val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                        }
                        appContext.startActivity(intent)
                        call.respondJson(mapOf("ok" to true))
                    } else {
                        call.respondJson(mapOf("detail" to "無效網址"), HttpStatusCode.BadRequest)
                    }
                }

                // -----------------------------------------------------------
                // Real-time Event WebSocket Hub (/ws)
                // -----------------------------------------------------------
                webSocket("/ws") {
                    wsClients.add(this)
                    try {
                        for (frame in incoming) { /* keep alive */ }
                    } finally {
                        wsClients.remove(this)
                    }
                }

                // -----------------------------------------------------------
                // Live2D Cubism Core Runtime Caching Proxy (official CDN + offline cache)
                // -----------------------------------------------------------
                get("/api/live2d/core.js") {
                    val cacheDir = java.io.File(appContext.filesDir, "live2d_cache").apply { mkdirs() }
                    val cacheFile = java.io.File(cacheDir, "live2dcubismcore.min.js")
                    if (!cacheFile.isFile || cacheFile.length() < 50_000L) {
                        try {
                            val client = okhttp3.OkHttpClient.Builder()
                                .connectTimeout(12, java.util.concurrent.TimeUnit.SECONDS)
                                .readTimeout(20, java.util.concurrent.TimeUnit.SECONDS)
                                .followRedirects(true)
                                .build()
                            val req = okhttp3.Request.Builder()
                                .url("https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js")
                                .get()
                                .build()
                            client.newCall(req).execute().use { resp ->
                                if (!resp.isSuccessful) {
                                    call.respondJson(mapOf("detail" to "Live2D Core 下載失敗 HTTP ${resp.code}"), HttpStatusCode.BadGateway)
                                    return@get
                                }
                                val data = resp.body?.bytes() ?: ByteArray(0)
                                val tmp = java.io.File(cacheDir, "live2dcubismcore.min.js.tmp")
                                tmp.writeBytes(data)
                                if (cacheFile.exists()) cacheFile.delete()
                                tmp.renameTo(cacheFile)
                            }
                        } catch (e: Exception) {
                            call.respondJson(mapOf("detail" to "無法載入 Live2D Cubism Core：${e.message}"), HttpStatusCode.BadGateway)
                            return@get
                        }
                    }
                    call.respondBytes(cacheFile.readBytes(), ContentType.Application.JavaScript)
                }

                get("/api/live2d/core2.js") {
                    val cacheDir = java.io.File(appContext.filesDir, "live2d_cache").apply { mkdirs() }
                    val cacheFile = java.io.File(cacheDir, "live2d.min.js")
                    if (!cacheFile.isFile || cacheFile.length() < 40_000L) {
                        var lastErr: String? = null
                        val client = okhttp3.OkHttpClient.Builder()
                            .connectTimeout(12, java.util.concurrent.TimeUnit.SECONDS)
                            .readTimeout(20, java.util.concurrent.TimeUnit.SECONDS)
                            .followRedirects(true)
                            .build()
                        for (u in listOf(
                            "https://cdn.jsdelivr.net/gh/dylanNew/live2d/webgl/Live2D/lib/live2d.min.js",
                            "https://fastly.jsdelivr.net/gh/dylanNew/live2d/webgl/Live2D/lib/live2d.min.js"
                        )) {
                            try {
                                val req = okhttp3.Request.Builder().url(u).get().build()
                                client.newCall(req).execute().use { resp ->
                                    if (!resp.isSuccessful) {
                                        lastErr = "HTTP ${resp.code}"
                                        return@use
                                    }
                                    val data = resp.body?.bytes() ?: ByteArray(0)
                                    val tmp = java.io.File(cacheDir, "live2d.min.js.tmp")
                                    tmp.writeBytes(data)
                                    if (cacheFile.exists()) cacheFile.delete()
                                    tmp.renameTo(cacheFile)
                                    lastErr = null
                                }
                                if (lastErr == null) break
                            } catch (e: Exception) {
                                lastErr = e.message
                            }
                        }
                        if (lastErr != null) {
                            call.respondJson(mapOf("detail" to "無法載入 Live2D Cubism 2.1 Core：$lastErr"), HttpStatusCode.BadGateway)
                            return@get
                        }
                    }
                    call.respondBytes(cacheFile.readBytes(), ContentType.Application.JavaScript)
                }

                // -----------------------------------------------------------
                // Asset Serving (/assets/{category}/{rel...}) & Frontend Static Files
                // -----------------------------------------------------------
                get("/assets/{category}/{rel...}") {
                    val cat = call.parameters["category"].orEmpty()
                    val rel = call.parameters.getAll("rel")?.joinToString("/") { seg ->
                        if ('%' in seg) URLDecoder.decode(seg.replace("+", "%2B"), "UTF-8") else seg
                    }.orEmpty()
                    val pair = app.assetCatalog.openAssetStream(cat, rel)
                    if (pair == null) {
                        call.respondJson(mapOf("detail" to "Asset not found: $cat/$rel"), HttpStatusCode.NotFound)
                        return@get
                    }
                    val bytes = pair.first.use { it.readBytes() }
                    call.respondBytes(bytes, guessContentType(rel))
                }

                get("/") {
                    serveFrontendFile(call, "index.html")
                }

                get("/{static...}") {
                    val rel = call.parameters.getAll("static")?.joinToString("/") ?: "index.html"
                    if (rel.startsWith("api/") || rel.startsWith("assets/") || rel.startsWith("ws")) {
                        call.respondText("Not Found", status = HttpStatusCode.NotFound)
                    } else {
                        serveFrontendFile(call, rel)
                    }
                }
            }
        }
        engine?.start(wait = false)
    }

    fun stop() {
        engine?.stop(300, 800)
        engine = null
    }

    private fun extractStagedIds(body: JsonObject): List<String> {
        val ids = LinkedHashSet<String>()
        val arr = body.get("staged_screenshot_ids")?.takeIf { it.isJsonArray }?.asJsonArray
        if (arr != null) {
            for (el in arr) {
                val s = el?.takeIf { !it.isJsonNull }?.asString?.trim()
                if (!s.isNullOrEmpty()) ids.add(s)
            }
        }
        val single = body.get("staged_screenshot_id")?.takeIf { !it.isJsonNull }?.asString?.trim()
        if (!single.isNullOrEmpty()) ids.add(single)
        return ids.toList()
    }

    fun stageImage(img: StagedImage) {
        synchronized(stagedImages) {
            while (stagedImages.size >= 12) {
                stagedImages.remove(stagedImages.keys.first())
            }
            stagedImages[img.id] = img
        }
    }

    fun stageAndBroadcastImage(img: StagedImage, sourceLabel: String) {
        stageAndBroadcastImages(listOf(img), sourceLabel)
    }

    fun stageAndBroadcastImages(imgs: List<StagedImage>, sourceLabel: String) {
        if (imgs.isEmpty()) return
        val items = imgs.map { img ->
            stageImage(img)
            mapOf(
                "screenshot_id" to img.id,
                "width" to img.width,
                "height" to img.height,
                "kb" to maxOf(1, img.jpegBytes.size / 1024),
                "thumbnail_data_url" to img.thumbnailDataUrl,
                "source_label" to sourceLabel
            )
        }
        broadcast(
            "images_staged",
            mapOf(
                "items" to items,
                "source_label" to sourceLabel
            )
        )
    }

    fun broadcast(eventType: String, payload: Any) {
        val text = gson.toJson(mapOf("type" to eventType, "payload" to payload))
        scope.launch {
            for (ws in wsClients.toList()) {
                try {
                    ws.send(Frame.Text(text))
                } catch (_: Exception) {
                    wsClients.remove(ws)
                }
            }
        }
    }

    private fun getInstalledVersionName(): String {
        return try {
            val pi = appContext.packageManager.getPackageInfo(appContext.packageName, 0)
            pi.versionName ?: "2.5.0-mobile"
        } catch (_: Exception) {
            "2.5.0-mobile"
        }
    }

    private fun parseSemverParts(ver: String): IntArray {
        val base = ver.trim().removePrefix("v").removePrefix("V").substringBefore("-")
        val tokens = base.split(".")
        return IntArray(3) { idx ->
            tokens.getOrNull(idx)?.filter { it.isDigit() }?.toIntOrNull() ?: 0
        }
    }

    private fun compareSemver(a: String, b: String): Int {
        val pa = parseSemverParts(a)
        val pb = parseSemverParts(b)
        for (i in 0..2) {
            if (pa[i] != pb[i]) return pa[i].compareTo(pb[i])
        }
        return 0
    }

    private fun getWatchStatus(): Map<String, Any> {
        return ScreenCaptureService.instance?.getStatusMap() ?: mapOf(
            "projection_granted" to false,
            "enabled" to false,
            "interval_seconds" to app.configStore.config.vision.watch_interval_seconds,
            "change_threshold" to app.configStore.config.vision.watch_change_threshold,
            "cooldown_seconds" to app.configStore.config.vision.watch_cooldown_seconds,
            "last_diff" to 0.0,
            "last_status" to "尚未開啟螢幕截圖權限"
        )
    }

    private suspend fun serveFrontendFile(call: io.ktor.server.application.ApplicationCall, rel: String) {
        val clean = rel.replace("\\", "/").trimStart('/')
        if (clean.contains("..")) {
            call.respondText("Forbidden", status = HttpStatusCode.Forbidden)
            return
        }
        try {
            val bytes = appContext.assets.open("frontend/$clean").use { it.readBytes() }
            call.response.header(HttpHeaders.CacheControl, "no-store")
            call.respondBytes(bytes, guessContentType(clean))
        } catch (_: Exception) {
            call.respondText("Not Found", status = HttpStatusCode.NotFound)
        }
    }

    private fun guessContentType(path: String): ContentType = when (path.substringAfterLast('.', "").lowercase()) {
        "html" -> ContentType.Text.Html
        "js", "mjs" -> ContentType("application", "javascript")
        "css" -> ContentType.Text.CSS
        "svg" -> ContentType.Image.SVG
        "png" -> ContentType.Image.PNG
        "jpg", "jpeg" -> ContentType.Image.JPEG
        "webp" -> ContentType("image", "webp")
        "bmp" -> ContentType("image", "bmp")
        "wasm" -> ContentType("application", "wasm")
        "glb" -> ContentType("model", "gltf-binary")
        "gltf" -> ContentType("model", "gltf+json")
        "mp4" -> ContentType("video", "mp4")
        "webm" -> ContentType("video", "webm")
        "wav" -> ContentType("audio", "wav")
        "mp3" -> ContentType("audio", "mpeg")
        "ogg" -> ContentType("audio", "ogg")
        "json" -> ContentType.Application.Json
        else -> ContentType.Application.OctetStream
    }

    private suspend fun io.ktor.server.application.ApplicationCall.respondJson(
        obj: Any,
        status: HttpStatusCode = HttpStatusCode.OK
    ) {
        respondText(gson.toJson(obj), ContentType.Application.Json, status)
    }
}
