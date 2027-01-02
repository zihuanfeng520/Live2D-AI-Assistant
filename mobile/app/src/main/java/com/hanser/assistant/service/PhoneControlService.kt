package com.hanser.assistant.service

import android.content.Intent
import android.net.Uri
import com.google.gson.Gson
import com.google.gson.JsonObject
import com.hanser.assistant.HanserMobileApp
import com.hanser.assistant.model.StagedImage
import com.hanser.assistant.net.AiServiceError
import java.net.URLEncoder
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.UUID

/**
 * Autonomous Android Phone Control Agent (AccessibilityService UI Tree + Vision + dispatchGesture):
 * - Works with ALL AI providers (Gemini, DeepSeek, OpenAI, OpenRouter, Local Ollama/LM Studio, Custom)
 * - Automatic graceful fallback to UI-tree-only mode if a text-only model rejects image payloads
 * - NO artificial step limit — runs until task completion, ask_user, or emergency stop
 * - High-risk Safety Gate with default-ON second confirmation modal (toggleable in Settings)
 * - Always displays a native TYPE_ACCESSIBILITY_OVERLAY red emergency stop pill across all apps
 */
class PhoneControlService(private val app: HanserMobileApp) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val gson = Gson()

    @Volatile private var job: Job? = null
    @Volatile private var running: Boolean = false
    @Volatile private var stopRequested: Boolean = false
    @Volatile private var stopReason: String = ""
    @Volatile private var goalText: String = ""
    @Volatile private var stepCount: Int = 0
    @Volatile private var lastMessage: String = ""
    @Volatile private var pendingConfirmId: String? = null
    @Volatile private var pendingConfirmInfo: Map<String, Any?>? = null
    @Volatile private var confirmDeferred: CompletableDeferred<Boolean>? = null

    companion object {
        private val HIGH_RISK_KEYWORDS = listOf(
            "delete", "remove", "erase", "uninstall", "factory reset", "reset", "format",
            "pay", "payment", "checkout", "purchase", "transfer", "confirm order",
            "刪除", "删除", "移除", "解除安裝", "卸载", "清空", "恢復原廠", "重置", "重設",
            "付款", "支付", "結帳", "结账", "轉帳", "转账", "購買", "购买", "下單", "下单", "確認付款",
            "密碼", "密码", "授權", "授权"
        )

        private const val CONTROL_SYSTEM_PROMPT = """你現在是「Android 手機操控執行引擎」，正在幫助使用者在 Android 手機上完成指定任務。
每一步你都會收到：
1. 使用者的最終目標
2. 目前前景 App 套件名稱、螢幕解析度，以及 Android 無障礙服務擷取到的可互動元件清單（含 #element_id 與像素座標）
3. 目前手機螢幕截圖（若模型支援視覺）
4. 你先前已經執行過的步驟紀錄

請嚴格只回傳「單一 JSON 物件」（不要附加 Markdown 以外的多餘解釋），格式如下：
{
  "thought": "簡短分析目前畫面狀態與下一步原因",
  "speak": "用親切簡短的 1 句話向使用者回報你正在做什麼",
  "emotion": "confident",
  "action": "quick_search | open_url | open_app | tap | double_tap | long_press | swipe | type | back | home | recents | wait | done | ask_user",
  "done_after": false,
  "site": "",
  "query": "",
  "url": "",
  "element_id": null,
  "x": null,
  "y": null,
  "x2": null,
  "y2": null,
  "text": "",
  "app": "",
  "seconds": 1.0,
  "high_risk": false,
  "risk_reason": ""
}

重要規則：
1. 【先理解意圖，再靈活組合多種工具】在同一個任務內自由混搭快捷工具與看圖觸控操作：
   - `quick_search`：提供 `site`（`youtube`/`bilibili`/`google`/`douyin`/`tiktok`/`shopee`/`github` 等）與**已優化的精準 `query`**，秒開搜尋頁（先剝離口語贅詞與「並打開／並播放」等動作詞，並自動修正歌名或拼字筆誤，如「hanser的室內系的tracker maker並打開」→ `query: "hanser 室內系的TrackMaker"`）。
   - `open_url`：直接透過系統開啟指定 `https://...` 網址。
   - `open_app`：直接開啟指定 App（如 `YouTube`、`LINE`、`Chrome`）。
   - **`done_after`**：若整個目標只包含這一個動作（如單純「打開 YouTube」或「回桌面」），可設 `"done_after": true` 一次完成；若還有後續步驟（如「搜尋……並打開／播放」），務必設 `"done_after": false` 以便下一步看圖點擊！
2. 【完整達成所有後續步驟（跳過廣告）】若使用者要求「搜尋……並打開／播放／點開」，抵達搜尋結果頁不算完成！下一步務必跳過頂部「贊助商廣告 / Sponsored / Ad」卡片，點擊真正目標項目並確認已開啟後再回傳 `"action": "done"`。
3. 點擊按鈕或輸入框時，優先指定清單中的 `element_id`；若清單找不到則直接給螢幕像素 `(x, y)`。
4. 嚴禁點擊或讀取任何 `[PasswordField]`（密碼欄）或密碼管理器；遇到密碼、驗證碼、指紋／人臉辨識或登入確認，請回傳 `"action": "ask_user"`。
5. 涉及刪除、解除安裝、重置系統、付款／轉帳／下單或敏感授權時，請務必標記 `"high_risk": true` 並填寫 `"risk_reason"`。
6. 任務全部完成時才回傳 `"action": "done"` 並在 `"speak"` 告知結果。"""
    }

    fun getStatus(): Map<String, Any?> {
        val cfg = app.configStore.config.device_control
        return mapOf(
            "enabled" to cfg.enabled,
            "disclaimer_accepted" to cfg.disclaimer_accepted,
            "confirm_high_risk" to cfg.confirm_high_risk,
            "accessibility_enabled" to HanserAccessibilityService.isServiceEnabled,
            "running" to running,
            "goal" to goalText,
            "step" to stepCount,
            "last_message" to lastMessage,
            "pending_confirm" to pendingConfirmInfo
        )
    }

    fun startTask(goal: String): Map<String, Any?> {
        val cfg = app.configStore.config.device_control
        if (!cfg.enabled || !cfg.disclaimer_accepted) {
            throw SecurityException("AI 手機操控功能目前預設關閉，請先至「設定 → 浮窗與系統」同意免責聲明並手動啟用。")
        }
        if (!HanserAccessibilityService.isServiceEnabled) {
            throw IllegalStateException("尚未開啟系統「無障礙服務」，請先在設定中點擊「前往系統無障礙設定」開啟「Hanser 桌面助理」。")
        }
        val cleanGoal = goal.trim()
        if (cleanGoal.isEmpty()) throw IllegalArgumentException("請告訴我你希望幫你操作什麼任務。")
        if (running) throw IllegalStateException("目前已有正在執行的手機操控任務，請先停止後再開始。")

        // All commands enter the unified AI Agent loop so the AI understands full intent
        // and flexibly orchestrates quick_search / open_url / open_app + Vision Accessibility taps.
        stopRequested = false
        stopReason = ""
        running = true
        goalText = cleanGoal
        stepCount = 0
        lastMessage = "正在觀察手機畫面並規劃第一步..."
        pendingConfirmId = null
        pendingConfirmInfo = null

        HanserAccessibilityService.instance?.showEmergencyStopPill("停止 AI 操控")
        broadcastState("started", lastMessage, "confident")
        job = scope.launch { runLoop(cleanGoal) }
        return getStatus()
    }

    fun stopTask(reason: String = "使用者手動停止"): Map<String, Any?> {
        stopRequested = true
        stopReason = reason
        confirmDeferred?.complete(false)
        confirmDeferred = null
        job?.cancel()
        job = null
        running = false
        pendingConfirmId = null
        pendingConfirmInfo = null
        HanserAccessibilityService.instance?.hideEmergencyStopPill()
        lastMessage = "已中止手機操控：$reason"
        broadcastState("stopped", lastMessage, "bow")
        return getStatus()
    }

    fun resolveConfirmation(confirmId: String, approved: Boolean): Map<String, Any?> {
        if (pendingConfirmId == null || pendingConfirmId != confirmId) {
            return mapOf("ok" to false, "message" to "目前沒有對應的待確認操作。")
        }
        if (!approved) {
            stopRequested = true
            stopReason = "使用者拒絕執行高風險操作"
        }
        confirmDeferred?.complete(approved)
        return mapOf("ok" to true, "approved" to approved)
    }

    private fun tryInstantMobileCommand(goal: String): String? {
        val svc = HanserAccessibilityService.instance ?: return null
        val low = goal.lowercase()
        if (HIGH_RISK_KEYWORDS.any { low.contains(it) }) return null
        val multiStepMarkers = listOf(
            "然後", "然后", "並且", "并且", "接著", "接着", "之後", "之后", "順便", "顺便",
            "再幫", "再帮", "再把", "再點", "再点", "再打", "再開", "再开", "再播", "再去", "再找", "再搜",
            "並", "并", "點開", "点开", "點進", "点进", "點擊", "点击", "播放", "觀看", "观看",
            "搜尋", "搜索", "找一下", "查一下", "第一個", "第一个", "下載", "下载", "->", "→"
        )
        if (multiStepMarkers.any { goal.contains(it) }) return null

        if (Regex("^(?:幫我|帮我|請|请)?(?:回|返回)(?:主畫面|桌面|首頁|home)$").matches(low)) {
            svc.performHomeAction()
            return "已幫你回到手機主畫面！"
        }
        if (Regex("^(?:幫我|帮我|請|请)?(?:返回|上一頁|上一页|back)$").matches(low)) {
            svc.performBackAction()
            return "已幫你按下返回鍵！"
        }
        val mOpen = Regex("^(?:幫我|帮我|請|请)?(?:(?:打開|打开|開啟|开启|啟動|启动)\\s*|(?:open|launch)\\s+)(.+)$", RegexOption.IGNORE_CASE).find(goal)
        if (mOpen != null) {
            val target = mOpen.groupValues[1].trim().trimEnd('。', '！', '!', '？', '?')
            val opened = svc.openAppByQuery(target)
            if (opened != null) return "已幫你直接開啟「$opened」囉！"
        }
        return null
    }

    private fun broadcastState(phase: String, message: String, emotion: String = "confident") {
        app.server?.broadcast(
            "control_status",
            mapOf(
                "phase" to phase,
                "message" to message,
                "emotion" to emotion,
                "status" to getStatus()
            )
        )
    }

    private suspend fun callPlanner(prompt: String, shot: StagedImage?): String {
        val cfg = app.configStore.config
        return try {
            app.aiService.chat(
                cfg = cfg,
                systemPrompt = CONTROL_SYSTEM_PROMPT,
                history = emptyList(),
                userText = prompt,
                image = shot,
                taskMode = "control"
            ).text
        } catch (e: AiServiceError) {
            if (shot != null) {
                app.aiService.chat(
                    cfg = cfg,
                    systemPrompt = CONTROL_SYSTEM_PROMPT,
                    history = emptyList(),
                    userText = "$prompt\n\n（注意：目前模型不支援圖片輸入，請純粹依據上方無障礙元件樹與座標決策）",
                    image = null,
                    taskMode = "control"
                ).text
            } else {
                throw e
            }
        }
    }

    private fun extractJsonObject(raw: String): JsonObject {
        var txt = raw.trim()
        val fence = Regex("```(?:json)?\\s*(\\{.*?\\})\\s*```", setOf(RegexOption.DOT_MATCHES_ALL, RegexOption.IGNORE_CASE)).find(txt)
        if (fence != null) {
            txt = fence.groupValues[1].trim()
        } else {
            val s = txt.indexOf('{')
            val e = txt.lastIndexOf('}')
            if (s != -1 && e > s) txt = txt.substring(s, e + 1)
        }
        return gson.fromJson(txt, JsonObject::class.java)
    }

    private fun assessHighRisk(obj: JsonObject, targetEl: MobileUiElement?, pkg: String): String? {
        if (obj.get("high_risk")?.asBoolean == true) {
            return obj.get("risk_reason")?.asString?.takeIf { it.isNotBlank() } ?: "AI 判定此步驟屬於高風險操作"
        }
        val act = obj.get("action")?.asString?.lowercase().orEmpty()
        if (act !in setOf("tap", "double_tap", "long_press", "type", "open_app")) return null
        val hay = listOf(
            obj.get("app")?.asString.orEmpty(),
            obj.get("text")?.asString.orEmpty(),
            obj.get("speak")?.asString.orEmpty(),
            targetEl?.label.orEmpty(),
            pkg
        ).joinToString(" ").lowercase()
        for (kw in HIGH_RISK_KEYWORDS) {
            if (hay.contains(kw)) return "偵測到高風險關鍵字「$kw」（動作：$act）"
        }
        return null
    }

    private suspend fun waitHighRiskConfirm(summary: String, reason: String, actionName: String): Boolean {
        val cid = UUID.randomUUID().toString().replace("-", "").take(10)
        pendingConfirmId = cid
        pendingConfirmInfo = mapOf(
            "confirm_id" to cid,
            "summary" to summary,
            "reason" to reason,
            "action" to actionName
        )
        val def = CompletableDeferred<Boolean>()
        confirmDeferred = def
        broadcastState("confirm_required", "等待確認高風險操作：$summary", "thinking")
        val ok = try { def.await() } catch (_: Exception) { false }
        pendingConfirmId = null
        pendingConfirmInfo = null
        confirmDeferred = null
        return ok && !stopRequested
    }

    private suspend fun runLoop(goal: String) {
        val historyLines = ArrayList<String>()
        var consecutiveErrors = 0
        try {
            // No artificial step limit: runs until done, ask_user, stop, or 5 consecutive errors
            while (!stopRequested) {
                val cfg = app.configStore.config
                val svc = HanserAccessibilityService.instance
                if (!cfg.device_control.enabled || svc == null) {
                    stopRequested = true
                    stopReason = if (svc == null) "無障礙服務已中斷" else "手機操控開關已關閉"
                    break
                }

                stepCount++
                svc.showEmergencyStopPill("停止 AI 操控 (#$stepCount)")
                val (pkg, elements, pwdMgr) = svc.inspectUiElements()
                if (pwdMgr) {
                    lastMessage = "偵測到密碼管理器（$pkg），為保護隱私已自動暫停。"
                    broadcastState("ask_user", lastMessage, "guard")
                    break
                }

                val shot = if (cfg.device_control.use_vision_in_control && cfg.vision.enabled) {
                    try { svc.captureScreen(maxOf(1080, minOf(1920, cfg.vision.max_width)), maxOf(82, minOf(92, cfg.vision.jpeg_quality)), elements) } catch (_: Exception) { null }
                } else null

                val (sw, sh) = svc.getScreenSize()
                val shotW = shot?.width?.takeIf { it > 0 } ?: sw
                val shotH = shot?.height?.takeIf { it > 0 } ?: sh
                val scaleX = shotW.toFloat() / sw.toFloat()
                val scaleY = shotH.toFloat() / sh.toFloat()
                val uiSummary = buildString {
                    if (shot != null && (shotW != sw || shotH != sh)) {
                        appendLine("目前前景 App：$pkg | 附圖座標空間：${shotW}x${shotH}（對應真實螢幕 ${sw}x${sh}，系統會自動等比例精準換算；手動填寫 (x,y) 請直接以附圖左上角 0,0 至右下角 ${shotW},${shotH} 為準！）")
                    } else {
                        appendLine("目前前景 App：$pkg | 螢幕解析度：${sw}x${sh}")
                    }
                    if (elements.isEmpty()) {
                        appendLine("（未擷取到可互動元件，請直接依附圖像素座標 (x, y) 操作）")
                    } else {
                        appendLine("可互動元件清單（優先使用 element_id）：")
                        for (el in elements) {
                            if (el.isPassword) {
                                appendLine("  #${el.id} [PasswordField] [已遮罩密碼欄，嚴禁點擊或輸入]")
                            } else {
                                val dx = kotlin.math.round(el.x * scaleX).toInt()
                                val dy = kotlin.math.round(el.y * scaleY).toInt()
                                appendLine("  #${el.id} [${el.className}] \"${el.label}\" @ ($dx, $dy)")
                            }
                        }
                    }
                }
                val recentHist = if (historyLines.isEmpty()) "（尚未執行任何步驟）" else historyLines.takeLast(12).joinToString("\n")
                val prompt = "【最終目標】\n$goal\n\n【第 $stepCount 步畫面狀態】\n$uiSummary\n【近期執行紀錄】\n$recentHist\n\n請回傳下一步單一 JSON 指令："

                val actionObj = try {
                    val raw = callPlanner(prompt, shot)
                    consecutiveErrors = 0
                    extractJsonObject(raw)
                } catch (e: Exception) {
                    consecutiveErrors++
                    historyLines.add("Step $stepCount: 解析/模型失敗 (${e.message})")
                    if (consecutiveErrors >= 5) {
                        lastMessage = "連續 5 次無法解析 AI 操控指令，已自動停止：${e.message}"
                        broadcastState("error", lastMessage, "sad")
                        break
                    }
                    delay(650L)
                    continue
                }

                if (stopRequested) break

                val act = actionObj.get("action")?.asString?.trim()?.lowercase().orEmpty()
                val speak = actionObj.get("speak")?.asString?.trim().orEmpty()
                val emotion = actionObj.get("emotion")?.asString?.trim()?.lowercase().orEmpty().ifEmpty { "confident" }

                if (act == "done") {
                    lastMessage = speak.ifEmpty { "任務已經順利完成囉！" }
                    app.memoryStore.addMessage("assistant", lastMessage, emotion = emotion)
                    broadcastState("done", lastMessage, "happy")
                    break
                }
                if (act == "ask_user") {
                    lastMessage = speak.ifEmpty { "這一步需要你親自確認或輸入敏感資料，我先暫停交給你！" }
                    broadcastState("ask_user", lastMessage, "curious")
                    break
                }

                val eid = actionObj.get("element_id")?.takeIf { !it.isJsonNull }?.asInt
                val targetEl = if (eid != null) elements.firstOrNull { it.id == eid } else null
                if (targetEl?.isPassword == true) {
                    lastMessage = "偵測到密碼欄位，為保護您的隱私，請由您自行輸入密碼。"
                    broadcastState("ask_user", lastMessage, "guard")
                    break
                }

                val riskReason = assessHighRisk(actionObj, targetEl, pkg)
                if (riskReason != null && cfg.device_control.confirm_high_risk) {
                    val summary = speak.ifEmpty { "$act (${targetEl?.label ?: actionObj.get("app")?.asString.orEmpty()})" }
                    val approved = waitHighRiskConfirm(summary, riskReason, act)
                    if (!approved) {
                        lastMessage = "已依您的選擇取消高風險操作並停止任務。"
                        broadcastState("stopped", lastMessage, "bow")
                        break
                    }
                }

                if (stopRequested) break

                lastMessage = speak.ifEmpty { "第 $stepCount 步：正在執行 $act..." }
                broadcastState("running", lastMessage, emotion)

                val desc = executeAction(svc, actionObj, targetEl, sw, sh, shotW, shotH)
                historyLines.add("Step $stepCount: $desc")
                val doneAfter = actionObj.get("done_after")?.takeIf { !it.isJsonNull }?.asBoolean == true
                if (doneAfter && act in setOf("quick_search", "open_url", "open_app", "back", "home")) {
                    lastMessage = speak.ifEmpty { "已經幫你完成囉！" }
                    app.memoryStore.addMessage("assistant", lastMessage, emotion = emotion.ifEmpty { "happy" })
                    broadcastState("done", lastMessage, emotion.ifEmpty { "happy" })
                    break
                }
                delay(cfg.device_control.action_delay_ms.coerceIn(150, 3000).toLong())
            }
        } catch (_: kotlinx.coroutines.CancellationException) {
        } finally {
            HanserAccessibilityService.instance?.hideEmergencyStopPill()
            val wasRunning = running
            running = false
            pendingConfirmId = null
            pendingConfirmInfo = null
            if (wasRunning && stopRequested) {
                broadcastState("stopped", "已停止手機操控：${stopReason.ifEmpty { "已中止" }}", "bow")
            }
        }
    }

    private suspend fun executeAction(
        svc: HanserAccessibilityService,
        obj: JsonObject,
        targetEl: MobileUiElement?,
        sw: Int,
        sh: Int,
        shotW: Int,
        shotH: Int
    ): String {
        val act = obj.get("action")?.asString?.trim()?.lowercase().orEmpty()
        fun mapShotToNative(rawX: Float, rawY: Float): Pair<Float, Float> {
            val nx = if (shotW > 0 && shotW != sw) rawX * (sw.toFloat() / shotW.toFloat()) else rawX
            val ny = if (shotH > 0 && shotH != sh) rawY * (sh.toFloat() / shotH.toFloat()) else rawY
            return nx.coerceIn(1f, (sw - 1).toFloat()) to ny.coerceIn(1f, (sh - 1).toFloat())
        }
        fun resolveXy(): Pair<Float, Float> {
            if (targetEl != null) return targetEl.x.toFloat() to targetEl.y.toFloat()
            val x = obj.get("x")?.takeIf { !it.isJsonNull }?.asFloat ?: (shotW / 2f)
            val y = obj.get("y")?.takeIf { !it.isJsonNull }?.asFloat ?: (shotH / 2f)
            return mapShotToNative(x, y)
        }
        return when (act) {
            "tap", "click" -> {
                val (x, y) = resolveXy()
                svc.performTap(x, y)
                "tap(${x.toInt()},${y.toInt()})"
            }
            "double_tap", "double_click" -> {
                val (x, y) = resolveXy()
                svc.performDoubleTap(x, y)
                "double_tap(${x.toInt()},${y.toInt()})"
            }
            "long_press" -> {
                val (x, y) = resolveXy()
                svc.performTap(x, y, 650L)
                "long_press(${x.toInt()},${y.toInt()})"
            }
            "swipe", "scroll", "drag" -> {
                val (x1, y1) = resolveXy()
                val rawX2 = obj.get("x2")?.takeIf { !it.isJsonNull }?.asFloat
                val rawY2 = obj.get("y2")?.takeIf { !it.isJsonNull }?.asFloat
                val (x2, y2) = if (rawX2 != null || rawY2 != null) {
                    mapShotToNative(rawX2 ?: (x1 * shotW / sw.toFloat()), rawY2 ?: ((y1 - sh * 0.35f).coerceAtLeast(40f) * shotH / sh.toFloat()))
                } else {
                    x1 to (y1 - sh * 0.35f).coerceAtLeast(40f)
                }
                svc.performSwipe(x1, y1, x2, y2, 340L)
                "swipe(${x1.toInt()},${y1.toInt()}->${x2.toInt()},${y2.toInt()})"
            }
            "type" -> {
                if (targetEl != null || (obj.has("x") && !obj.get("x").isJsonNull)) {
                    val (x, y) = resolveXy()
                    svc.performTap(x, y)
                    delay(220L)
                }
                val text = obj.get("text")?.asString.orEmpty()
                svc.performTextInput(text)
                "type(${text.length} chars)"
            }
            "quick_search" -> {
                val site = obj.get("site")?.asString?.trim()?.lowercase().orEmpty()
                val query = obj.get("query")?.asString?.ifBlank { obj.get("text")?.asString.orEmpty() }?.trim().orEmpty()
                val enc = URLEncoder.encode(query, "UTF-8")
                val url = when {
                    site.contains("youtu") || site == "yt" -> "https://www.youtube.com/results?search_query=$enc"
                    site.contains("bili") || site == "b站" -> "https://search.bilibili.com/all?keyword=$enc"
                    site.contains("douyin") || site.contains("抖音") -> "https://www.douyin.com/search/$enc"
                    site.contains("tiktok") -> "https://www.tiktok.com/search?q=$enc"
                    site.contains("shopee") || site.contains("蝦皮") -> "https://shopee.tw/search?keyword=$enc"
                    site.contains("github") -> "https://github.com/search?q=$enc"
                    else -> "https://www.google.com/search?q=$enc"
                }
                val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                app.startActivity(intent)
                delay(1600L)
                "quick_search(site=$site, query=$query)"
            }
            "open_url" -> {
                val rawUrl = obj.get("url")?.asString?.ifBlank { obj.get("text")?.asString.orEmpty() }?.trim().orEmpty()
                if (rawUrl.startsWith("http://", true) || rawUrl.startsWith("https://", true)) {
                    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(rawUrl)).apply {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    app.startActivity(intent)
                    delay(1500L)
                    "open_url($rawUrl)"
                } else {
                    "open_url_rejected($rawUrl)"
                }
            }
            "open_app" -> {
                val q = obj.get("app")?.asString?.ifBlank { obj.get("text")?.asString.orEmpty() }.orEmpty()
                val opened = svc.openAppByQuery(q)
                delay(900L)
                "open_app(${opened ?: "not_found:$q"})"
            }
            "back" -> { svc.performBackAction(); "back" }
            "home" -> { svc.performHomeAction(); "home" }
            "recents" -> { svc.performRecentsAction(); "recents" }
            "wait" -> {
                val sec = obj.get("seconds")?.takeIf { !it.isJsonNull }?.asDouble?.coerceIn(0.2, 5.0) ?: 1.0
                delay((sec * 1000).toLong())
                "wait(${sec}s)"
            }
            else -> "unknown($act)"
        }
    }
}
