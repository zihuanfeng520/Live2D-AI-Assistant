package com.hanser.assistant.service

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.DisplayMetrics
import android.view.Display
import android.view.Gravity
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.TextView
import com.hanser.assistant.HanserMobileApp
import com.hanser.assistant.model.StagedImage
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.withTimeoutOrNull
import java.io.ByteArrayOutputStream
import java.util.UUID

data class MobileUiElement(
    val id: Int,
    val className: String,
    val label: String,
    val x: Int,
    val y: Int,
    val width: Int,
    val height: Int,
    val clickable: Boolean,
    val editable: Boolean,
    val isPassword: Boolean
)

/**
 * Optional Android AccessibilityService for AI Phone Control (default OFF):
 * - Extracts interactive AccessibilityNodeInfo UI tree while strictly masking password fields & password managers
 * - Executes taps, double-taps, long-presses, swipes via dispatchGesture(), text input via ACTION_SET_TEXT
 * - Captures screenshots on Android 11+ via AccessibilityService.takeScreenshot() (MediaProjection fallback on Android 8-10)
 * - Displays an always-reachable red Emergency Stop pill (TYPE_ACCESSIBILITY_OVERLAY) while any task runs
 */
class HanserAccessibilityService : AccessibilityService() {

    companion object {
        @Volatile
        var instance: HanserAccessibilityService? = null
            private set

        val isServiceEnabled: Boolean
            get() = instance != null

        private val PASSWORD_MANAGER_PACKAGES = setOf(
            "com.x8bit.bitwarden",
            "com.onepassword.android",
            "com.agilebits.onepassword",
            "keepass2android.keepass2android",
            "com.kunzisoft.keepass.free",
            "com.lastpass.lpandroid",
            "com.dashlane",
            "proton.android.pass",
            "com.nordpass.android.app.password.manager"
        )
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var stopOverlayView: TextView? = null
    @Volatile
    var currentPackageName: String = ""
        private set

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        HanserMobileApp.get().server?.broadcast(
            "control_status",
            mapOf(
                "phase" to "accessibility_changed",
                "message" to "Android 無障礙服務已連線",
                "status" to HanserMobileApp.get().phoneControl.getStatus()
            )
        )
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        val pkg = event?.packageName?.toString()?.trim()
        if (!pkg.isNullOrEmpty()) {
            currentPackageName = pkg
        }
    }

    override fun onInterrupt() {
        hideEmergencyStopPill()
    }

    override fun onDestroy() {
        hideEmergencyStopPill()
        if (instance === this) instance = null
        super.onDestroy()
    }

    fun getScreenSize(): Pair<Int, Int> {
        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            // maximumWindowMetrics always matches the full physical display coordinates used by takeScreenshot() & dispatchGesture()
            val bounds = wm.maximumWindowMetrics.bounds
            bounds.width().coerceAtLeast(1) to bounds.height().coerceAtLeast(1)
        } else {
            val dm = DisplayMetrics()
            @Suppress("DEPRECATION")
            wm.defaultDisplay.getRealMetrics(dm)
            dm.widthPixels.coerceAtLeast(1) to dm.heightPixels.coerceAtLeast(1)
        }
    }

    fun isPasswordManagerActive(): Boolean {
        val pkg = (rootInActiveWindow?.packageName?.toString() ?: currentPackageName).lowercase()
        return PASSWORD_MANAGER_PACKAGES.any { pkg.contains(it) } ||
            pkg.contains("keepass") || pkg.contains("bitwarden") || pkg.contains("1password")
    }

    fun inspectUiElements(maxElements: Int = 80): Triple<String, List<MobileUiElement>, Boolean> {
        val root = rootInActiveWindow
        val pkg = root?.packageName?.toString() ?: currentPackageName
        if (isPasswordManagerActive()) {
            return Triple(pkg, emptyList(), true)
        }
        if (root == null) return Triple(pkg, emptyList(), false)

        val (sw, sh) = getScreenSize()
        val results = ArrayList<MobileUiElement>()
        val stack = ArrayDeque<Pair<AccessibilityNodeInfo, Int>>()
        stack.addLast(root to 0)
        var visited = 0

        while (stack.isNotEmpty() && results.size < maxElements && visited < 650) {
            val (node, depth) = stack.removeLast()
            visited++
            try {
                if (!node.isVisibleToUser) continue
                val rect = Rect()
                node.getBoundsInScreen(rect)
                val w = rect.width()
                val h = rect.height()
                val cx = rect.centerX()
                val cy = rect.centerY()

                if (node.isPassword) {
                    if (w >= 8 && h >= 8) {
                        results.add(
                            MobileUiElement(
                                id = results.size + 1,
                                className = "PasswordField",
                                label = "[已遮罩密碼欄 - 嚴禁讀取或操作]",
                                x = cx,
                                y = cy,
                                width = w,
                                height = h,
                                clickable = false,
                                editable = false,
                                isPassword = true
                            )
                        )
                    }
                    continue
                }

                val text = node.text?.toString()?.trim().orEmpty()
                val desc = node.contentDescription?.toString()?.trim().orEmpty()
                val hint = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) node.hintText?.toString()?.trim().orEmpty() else ""
                val label = listOf(text, desc, hint).firstOrNull { it.isNotEmpty() }.orEmpty().take(72)
                val cls = node.className?.toString()?.substringAfterLast('.') ?: "View"
                val interactive = node.isClickable || node.isEditable || node.isCheckable || node.isScrollable

                if ((interactive || label.isNotEmpty()) && w >= 12 && h >= 12 && cx in 0..sw && cy in 0..sh) {
                    results.add(
                        MobileUiElement(
                            id = results.size + 1,
                            className = cls,
                            label = if (label.isNotEmpty()) label else "($cls)",
                            x = cx,
                            y = cy,
                            width = w,
                            height = h,
                            clickable = node.isClickable,
                            editable = node.isEditable,
                            isPassword = false
                        )
                    )
                }

                if (depth < 10) {
                    val count = node.childCount.coerceAtMost(40)
                    for (i in (count - 1) downTo 0) {
                        val child = node.getChild(i) ?: continue
                        stack.addLast(child to (depth + 1))
                    }
                }
            } catch (_: Exception) {}
        }
        return Triple(pkg, results, false)
    }

    suspend fun performTap(x: Float, y: Float, durationMs: Long = 80L): Boolean {
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs.coerceIn(30L, 1500L))
        return dispatchAndWait(GestureDescription.Builder().addStroke(stroke).build())
    }

    suspend fun performDoubleTap(x: Float, y: Float): Boolean {
        val ok1 = performTap(x, y, 60L)
        if (!ok1) return false
        kotlinx.coroutines.delay(90L)
        return performTap(x, y, 60L)
    }

    suspend fun performSwipe(x1: Float, y1: Float, x2: Float, y2: Float, durationMs: Long = 320L): Boolean {
        val path = Path().apply {
            moveTo(x1, y1)
            lineTo(x2, y2)
        }
        val stroke = GestureDescription.StrokeDescription(path, 0L, durationMs.coerceIn(100L, 1600L))
        return dispatchAndWait(GestureDescription.Builder().addStroke(stroke).build())
    }

    private suspend fun dispatchAndWait(gesture: GestureDescription): Boolean {
        val done = CompletableDeferred<Boolean>()
        mainHandler.post {
            val started = try {
                dispatchGesture(
                    gesture,
                    object : GestureResultCallback() {
                        override fun onCompleted(gestureDescription: GestureDescription?) {
                            done.complete(true)
                        }

                        override fun onCancelled(gestureDescription: GestureDescription?) {
                            done.complete(false)
                        }
                    },
                    mainHandler
                )
            } catch (_: Exception) {
                false
            }
            if (!started) done.complete(false)
        }
        return withTimeoutOrNull(4000L) { done.await() } ?: false
    }

    fun performTextInput(text: String): Boolean {
        val root = rootInActiveWindow ?: return false
        val target = findEditableNode(root) ?: return false
        if (target.isPassword) return false
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        if (target.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) {
            return true
        }
        // Fallback: copy to clipboard & paste
        return try {
            val cm = getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager
            cm.setPrimaryClip(ClipData.newPlainText("hanser_input", text))
            target.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            target.performAction(AccessibilityNodeInfo.ACTION_PASTE)
        } catch (_: Exception) {
            false
        }
    }

    private fun findEditableNode(root: AccessibilityNodeInfo): AccessibilityNodeInfo? {
        root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.let { focused ->
            if (!focused.isPassword && focused.isEditable) return focused
        }
        val stack = ArrayDeque<AccessibilityNodeInfo>()
        stack.addLast(root)
        var visited = 0
        while (stack.isNotEmpty() && visited < 400) {
            val node = stack.removeLast()
            visited++
            if (node.isVisibleToUser && node.isEditable && !node.isPassword) {
                return node
            }
            for (i in 0 until node.childCount.coerceAtMost(30)) {
                node.getChild(i)?.let { stack.addLast(it) }
            }
        }
        return null
    }

    fun performBackAction(): Boolean = performGlobalAction(GLOBAL_ACTION_BACK)
    fun performHomeAction(): Boolean = performGlobalAction(GLOBAL_ACTION_HOME)
    fun performRecentsAction(): Boolean = performGlobalAction(GLOBAL_ACTION_RECENTS)

    fun openAppByQuery(query: String): String? {
        val q = query.trim().lowercase()
        if (q.isEmpty()) return null
        val pm = packageManager
        val intent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val apps = pm.queryIntentActivities(intent, 0)
        val match = apps.firstOrNull { ri ->
            val pkg = ri.activityInfo.packageName.lowercase()
            val lbl = ri.loadLabel(pm)?.toString()?.lowercase().orEmpty()
            pkg == q || lbl == q
        } ?: apps.firstOrNull { ri ->
            val pkg = ri.activityInfo.packageName.lowercase()
            val lbl = ri.loadLabel(pm)?.toString()?.lowercase().orEmpty()
            pkg.contains(q) || lbl.contains(q)
        } ?: return null

        val launch = pm.getLaunchIntentForPackage(match.activityInfo.packageName) ?: return null
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(launch)
        return match.loadLabel(pm)?.toString() ?: match.activityInfo.packageName
    }

    /**
     * Captures current screen via Android 11+ AccessibilityService.takeScreenshot(),
     * falling back to ScreenCaptureService (MediaProjection) on Android 8-10.
     */
    suspend fun captureScreen(
        maxWidth: Int = 900,
        jpegQuality: Int = 75,
        redactPasswordElements: List<MobileUiElement> = emptyList()
    ): StagedImage? {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            val result = CompletableDeferred<StagedImage?>()
            try {
                takeScreenshot(
                    Display.DEFAULT_DISPLAY,
                    mainExecutor,
                    object : TakeScreenshotCallback {
                        override fun onSuccess(screenshot: ScreenshotResult) {
                            try {
                                val hwBmp = Bitmap.wrapHardwareBuffer(screenshot.hardwareBuffer, screenshot.colorSpace)
                                screenshot.hardwareBuffer.close()
                                if (hwBmp == null) {
                                    result.complete(null)
                                    return
                                }
                                val softBmp = hwBmp.copy(Bitmap.Config.ARGB_8888, true)
                                hwBmp.recycle()
                                applyPasswordRedaction(softBmp, redactPasswordElements)
                                result.complete(encodeBitmap(softBmp, maxWidth, jpegQuality))
                                softBmp.recycle()
                            } catch (_: Exception) {
                                result.complete(null)
                            }
                        }

                        override fun onFailure(errorCode: Int) {
                            result.complete(null)
                        }
                    }
                )
            } catch (_: Exception) {
                result.complete(null)
            }
            val shot = withTimeoutOrNull(3000L) { result.await() }
            if (shot != null) return shot
        }
        return ScreenCaptureService.instance?.captureCurrentScreen(maxWidth, jpegQuality, excludeMainActivity = false)
    }

    private fun applyPasswordRedaction(bmp: Bitmap, elements: List<MobileUiElement>) {
        val pwdEls = elements.filter { it.isPassword && it.width >= 6 && it.height >= 6 }
        if (pwdEls.isEmpty()) return
        val canvas = android.graphics.Canvas(bmp)
        val fill = android.graphics.Paint().apply {
            color = Color.rgb(12, 12, 16)
            style = android.graphics.Paint.Style.FILL
        }
        val stroke = android.graphics.Paint().apply {
            color = Color.rgb(235, 64, 96)
            style = android.graphics.Paint.Style.STROKE
            strokeWidth = 3f
        }
        val pad = 8
        for (el in pwdEls) {
            val l = (el.x - el.width / 2 - pad).coerceIn(0, bmp.width).toFloat()
            val t = (el.y - el.height / 2 - pad).coerceIn(0, bmp.height).toFloat()
            val r = (el.x + el.width / 2 + pad).coerceIn(0, bmp.width).toFloat()
            val b = (el.y + el.height / 2 + pad).coerceIn(0, bmp.height).toFloat()
            if (r - l >= 6f && b - t >= 6f) {
                canvas.drawRect(l, t, r, b, fill)
                canvas.drawRect(l, t, r, b, stroke)
            }
        }
    }

    private fun encodeBitmap(src: Bitmap, maxWidth: Int, jpegQuality: Int): StagedImage {
        val ratio = if (maxWidth > 0 && src.width > maxWidth) maxWidth.toFloat() / src.width.toFloat() else 1f
        val dstW = if (ratio < 1f) maxWidth.coerceAtLeast(1) else src.width.coerceAtLeast(1)
        val dstH = kotlin.math.round(src.height * ratio).toInt().coerceAtLeast(1)
        val scaled = if (ratio < 1f) Bitmap.createScaledBitmap(src, dstW, dstH, true) else src
        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, jpegQuality.coerceIn(30, 95), out)
        if (scaled !== src) scaled.recycle()
        val bytes = out.toByteArray()
        val b64 = Base64.encodeToString(bytes, Base64.NO_WRAP)
        return StagedImage(
            id = UUID.randomUUID().toString().take(10),
            jpegBytes = bytes,
            base64 = b64,
            width = dstW,
            height = dstH,
            thumbnailDataUrl = ""
        )
    }

    fun showEmergencyStopPill(labelText: String = "停止 AI 操控") {
        mainHandler.post {
            val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
            val existing = stopOverlayView
            if (existing != null) {
                existing.text = labelText
                return@post
            }
            val density = resources.displayMetrics.density
            val tv = TextView(this).apply {
                text = labelText
                setTextColor(Color.WHITE)
                textSize = 13f
                setPadding((14 * density).toInt(), (8 * density).toInt(), (14 * density).toInt(), (8 * density).toInt())
                background = GradientDrawable().apply {
                    shape = GradientDrawable.RECTANGLE
                    cornerRadius = 999f
                    setColor(Color.parseColor("#E53935"))
                    setStroke((1 * density).toInt(), Color.parseColor("#66FFFFFF"))
                }
                elevation = 8 * density
                setOnClickListener {
                    HanserMobileApp.get().phoneControl.stopTask("使用者點擊浮動急停按鈕")
                }
            }
            val lp = WindowManager.LayoutParams(
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT
            ).apply {
                gravity = Gravity.TOP or Gravity.END
                x = (14 * density).toInt()
                y = (42 * density).toInt()
            }
            try {
                wm.addView(tv, lp)
                stopOverlayView = tv
            } catch (_: Exception) {}
        }
    }

    fun hideEmergencyStopPill() {
        mainHandler.post {
            val v = stopOverlayView ?: return@post
            stopOverlayView = null
            try {
                val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
                wm.removeView(v)
            } catch (_: Exception) {}
        }
    }
}
