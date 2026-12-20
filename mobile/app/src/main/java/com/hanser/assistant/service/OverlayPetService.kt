package com.hanser.assistant.service

import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import com.hanser.assistant.HanserMobileApp
import com.hanser.assistant.MainActivity
import com.hanser.assistant.R
import org.json.JSONObject
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * Floating Transparent 3D Desktop Pet Overlay (Dual-Window Architecture):
 * - Window 1 (petContainer): Transparent 3D MMD WebView + speech subtitle bubble.
 *   When click-through ("穿透") is enabled, ONLY this window receives FLAG_NOT_TOUCHABLE.
 * - Window 2 (controlContainer): Compact floating control pill ("拖曳 / 對話 / 穿透 / 展開 / 關")
 *   + expandable native mini chat input bar. NEVER receives FLAG_NOT_TOUCHABLE so every control
 *   button stays 100% clickable and draggable even while the 3D pet is click-through!
 */
class OverlayPetService : Service() {

    companion object {
        const val ACTION_START = "com.hanser.assistant.OVERLAY_START"
        const val ACTION_STOP = "com.hanser.assistant.OVERLAY_STOP"
        const val ACTION_TOGGLE_LOCK = "com.hanser.assistant.OVERLAY_LOCK"
        private const val CHANNEL_ID = "hanser_overlay_pet"
        private const val NOTIF_ID = 3001

        @Volatile
        var isRunning: Boolean = false
            private set

        @Volatile
        var instance: OverlayPetService? = null
            private set

        /**
         * Temporarily hides both the 3D pet window and floating control bar on the main thread
         * so MediaProjection captures ONLY the underlying app/game without the assistant.
         */
        fun setTemporarilyHiddenForCapture(hidden: Boolean) {
            val svc = instance ?: return
            val vis = if (hidden) View.INVISIBLE else View.VISIBLE
            if (Looper.myLooper() == Looper.getMainLooper()) {
                svc.petContainer?.visibility = vis
                svc.controlContainer?.visibility = vis
                return
            }
            val latch = CountDownLatch(1)
            Handler(Looper.getMainLooper()).post {
                try {
                    svc.petContainer?.visibility = vis
                    svc.controlContainer?.visibility = vis
                } finally {
                    latch.countDown()
                }
            }
            try { latch.await(150, TimeUnit.MILLISECONDS) } catch (_: Exception) {}
        }
    }

    private lateinit var windowManager: WindowManager
    private var petContainer: FrameLayout? = null
    private var petParams: WindowManager.LayoutParams? = null
    private var webView: WebView? = null

    private var controlContainer: LinearLayout? = null
    private var controlParams: WindowManager.LayoutParams? = null
    private var lockBtnView: TextView? = null
    private var chatBtnView: TextView? = null
    private var chatInputRow: LinearLayout? = null
    private var chatEditText: EditText? = null

    private var isPassThroughLocked = false
    private var isChatInputOpen = false
    private var petWidthPx = 0
    private var barOffsetYPx = 0

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        windowManager = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }
        if (intent?.action == ACTION_TOGGLE_LOCK) {
            setPassThroughLocked(!isPassThroughLocked)
            return START_STICKY
        }
        if (!Settings.canDrawOverlays(this)) {
            stopSelf()
            return START_NOT_STICKY
        }

        val notif = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NOTIF_ID, notif)
        }

        if (petContainer == null) {
            createOverlayWindows()
        }
        isRunning = true
        HanserMobileApp.get().server?.broadcast("overlay_changed", mapOf("running" to true, "locked" to isPassThroughLocked))
        return START_STICKY
    }

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    private fun pillBg(fillColor: Int, strokeColor: Int = Color.TRANSPARENT, radiusDp: Int = 10): GradientDrawable {
        return GradientDrawable().apply {
            setColor(fillColor)
            cornerRadius = dp(radiusDp).toFloat()
            if (strokeColor != Color.TRANSPARENT) {
                setStroke(dp(1), strokeColor)
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    private fun createOverlayWindows() {
        val cfg = HanserMobileApp.get().configStore.config
        val sizeDp = cfg.window.overlay_size_dp.coerceIn(150, 320)
        petWidthPx = dp(sizeDp)
        val petHeightPx = dp((sizeDp * 1.42).toInt())
        barOffsetYPx = dp(34)

        val initX = dp(24)
        val initY = dp(110)

        // --- Window 1: 3D Transparent Pet WebView (can become click-through independently) ---
        val pLp = WindowManager.LayoutParams(
            petWidthPx,
            petHeightPx,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = initX
            y = initY + barOffsetYPx
        }
        petParams = pLp

        val pContainer = FrameLayout(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
        }

        val wv = WebView(this).apply {
            setBackgroundColor(Color.TRANSPARENT)
            setLayerType(View.LAYER_TYPE_HARDWARE, null)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            webViewClient = WebViewClient()
            webChromeClient = WebChromeClient()
        }
        val port = HanserMobileApp.get().serverPort
        wv.loadUrl("http://127.0.0.1:$port/?overlay=1")
        pContainer.addView(
            wv,
            FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT)
        )
        petContainer = pContainer
        webView = wv

        // --- Window 2: Always-Touchable Control Bar + Expandable Mini Chat Input ---
        val cLp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
                WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = initX
            y = initY
            softInputMode = WindowManager.LayoutParams.SOFT_INPUT_ADJUST_PAN
        }
        controlParams = cLp

        val cRoot = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_HORIZONTAL
            setBackgroundColor(Color.TRANSPARENT)
            setOnTouchListener { _, ev ->
                if (ev.action == MotionEvent.ACTION_OUTSIDE && isChatInputOpen) {
                    setChatInputOpen(false)
                }
                false
            }
        }

        // Top pill bar
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(6), dp(3), dp(6), dp(3))
            background = pillBg(
                fillColor = Color.argb(205, 22, 17, 36),
                strokeColor = Color.argb(120, 255, 111, 165),
                radiusDp = 16
            )
        }

        fun pillBtn(label: String, bgColor: Int = Color.TRANSPARENT, onClick: (() -> Unit)? = null): TextView {
            return TextView(this).apply {
                text = label
                textSize = 11.5f
                setTextColor(Color.WHITE)
                setPadding(dp(7), dp(3), dp(7), dp(3))
                if (bgColor != Color.TRANSPARENT) {
                    background = pillBg(bgColor, radiusDp = 10)
                }
                if (onClick != null) setOnClickListener { onClick() }
            }
        }

        val dragGrip = pillBtn("拖曳")
        var downRawX = 0f
        var downRawY = 0f
        var startX = 0
        var startY = 0
        dragGrip.setOnTouchListener { _, ev ->
            when (ev.action) {
                MotionEvent.ACTION_DOWN -> {
                    downRawX = ev.rawX
                    downRawY = ev.rawY
                    startX = cLp.x
                    startY = cLp.y
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val nx = startX + (ev.rawX - downRawX).toInt()
                    val ny = startY + (ev.rawY - downRawY).toInt()
                    cLp.x = nx
                    cLp.y = ny
                    pLp.x = nx
                    pLp.y = ny + barOffsetYPx
                    try {
                        windowManager.updateViewLayout(cRoot, cLp)
                        windowManager.updateViewLayout(pContainer, pLp)
                    } catch (_: Exception) {}
                    true
                }
                else -> false
            }
        }

        val chatBtn = pillBtn("對話") { setChatInputOpen(!isChatInputOpen) }
        chatBtnView = chatBtn

        val shotBtn = pillBtn("看圖") {
            setChatInputOpen(false)
            if (ScreenCaptureService.isReady) {
                val prompt = HanserMobileApp.get().configStore.config.vision.default_f2_prompt
                val quoted = JSONObject.quote(prompt)
                webView?.post {
                    webView?.evaluateJavascript(
                        "if(window.sendOverlayVisionChat){window.sendOverlayVisionChat($quoted);}",
                        null
                    )
                }
            } else {
                val i = Intent(this, MainActivity::class.java).apply {
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                }
                startActivity(i)
            }
        }

        val lockBtn = pillBtn("穿透") { setPassThroughLocked(!isPassThroughLocked) }
        lockBtnView = lockBtn

        val openAppBtn = pillBtn("展開") {
            setChatInputOpen(false)
            val i = Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            }
            startActivity(i)
        }

        val closeBtn = pillBtn("關", Color.argb(150, 220, 60, 100)) { stopSelf() }

        bar.addView(dragGrip)
        bar.addView(chatBtn)
        bar.addView(shotBtn)
        bar.addView(lockBtn)
        bar.addView(openAppBtn)
        bar.addView(closeBtn)
        cRoot.addView(bar)

        // Expandable mini chat input bar (hidden until user taps "對話")
        val inputRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            setPadding(dp(7), dp(5), dp(7), dp(5))
            background = pillBg(
                fillColor = Color.argb(232, 20, 16, 34),
                strokeColor = Color.argb(150, 255, 111, 165),
                radiusDp = 14
            )
            layoutParams = LinearLayout.LayoutParams(
                dp(250),
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                topMargin = dp(5)
            }
        }

        val edit = EditText(this).apply {
            hint = "輸入訊息聊聊…"
            setHintTextColor(Color.argb(160, 190, 184, 210))
            setTextColor(Color.WHITE)
            textSize = 13f
            setSingleLine(true)
            imeOptions = EditorInfo.IME_ACTION_SEND
            setPadding(dp(8), dp(5), dp(8), dp(5))
            background = pillBg(Color.argb(40, 255, 255, 255), radiusDp = 9)
            layoutParams = LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f)
            setOnEditorActionListener { _, actionId, _ ->
                if (actionId == EditorInfo.IME_ACTION_SEND) {
                    sendOverlayMessage()
                    true
                } else {
                    false
                }
            }
        }
        chatEditText = edit

        val sendBtn = TextView(this).apply {
            text = "送出"
            textSize = 12f
            setTextColor(Color.WHITE)
            setPadding(dp(10), dp(6), dp(10), dp(6))
            background = pillBg(Color.argb(235, 255, 96, 152), radiusDp = 9)
            layoutParams = LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT,
                LinearLayout.LayoutParams.WRAP_CONTENT
            ).apply {
                marginStart = dp(6)
            }
            setOnClickListener { sendOverlayMessage() }
        }

        inputRow.addView(edit)
        inputRow.addView(sendBtn)
        chatInputRow = inputRow
        cRoot.addView(inputRow)

        controlContainer = cRoot

        // Add pet window first, then control bar window above it in Z-order
        windowManager.addView(pContainer, pLp)
        windowManager.addView(cRoot, cLp)
    }

    private fun setChatInputOpen(open: Boolean) {
        val cRoot = controlContainer ?: return
        val cLp = controlParams ?: return
        val row = chatInputRow ?: return
        val edit = chatEditText ?: return
        isChatInputOpen = open

        val imm = getSystemService(Context.INPUT_METHOD_SERVICE) as InputMethodManager
        if (open) {
            row.visibility = View.VISIBLE
            chatBtnView?.background = pillBg(Color.argb(195, 255, 111, 165), radiusDp = 10)
            cLp.flags = cLp.flags and WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE.inv()
            try { windowManager.updateViewLayout(cRoot, cLp) } catch (_: Exception) {}
            edit.requestFocus()
            edit.postDelayed({
                try { imm.showSoftInput(edit, InputMethodManager.SHOW_IMPLICIT) } catch (_: Exception) {}
            }, 80)
        } else {
            try { imm.hideSoftInputFromWindow(edit.windowToken, 0) } catch (_: Exception) {}
            row.visibility = View.GONE
            chatBtnView?.background = null
            cLp.flags = cLp.flags or WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
            try { windowManager.updateViewLayout(cRoot, cLp) } catch (_: Exception) {}
        }
    }

    private fun sendOverlayMessage() {
        val edit = chatEditText ?: return
        val msg = edit.text?.toString()?.trim().orEmpty()
        if (msg.isEmpty()) {
            setChatInputOpen(false)
            return
        }
        edit.setText("")
        setChatInputOpen(false)
        val quoted = JSONObject.quote(msg)
        webView?.post {
            webView?.evaluateJavascript(
                "if(window.sendOverlayChat){window.sendOverlayChat($quoted);}",
                null
            )
        }
    }

    private fun setPassThroughLocked(locked: Boolean) {
        val pRoot = petContainer ?: return
        val pLp = petParams ?: return
        isPassThroughLocked = locked
        if (locked) {
            pLp.flags = pLp.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
            lockBtnView?.text = "已穿透"
            lockBtnView?.background = pillBg(Color.argb(205, 255, 111, 165), radiusDp = 10)
        } else {
            pLp.flags = pLp.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
            lockBtnView?.text = "穿透"
            lockBtnView?.background = null
        }
        try {
            windowManager.updateViewLayout(pRoot, pLp)
        } catch (_: Exception) {}
        HanserMobileApp.get().server?.broadcast("overlay_changed", mapOf("running" to true, "locked" to locked))
    }

    override fun onDestroy() {
        webView?.let {
            try {
                it.stopLoading()
                it.destroy()
            } catch (_: Exception) {}
        }
        controlContainer?.let {
            try { windowManager.removeView(it) } catch (_: Exception) {}
        }
        petContainer?.let {
            try { windowManager.removeView(it) } catch (_: Exception) {}
        }
        webView = null
        controlContainer = null
        petContainer = null
        isRunning = false
        if (instance === this) instance = null
        HanserMobileApp.get().server?.broadcast("overlay_changed", mapOf("running" to false, "locked" to false))
        super.onDestroy()
    }

    private fun createChannel() {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        mgr.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "桌面懸浮 3D 桌寵", NotificationManager.IMPORTANCE_LOW)
        )
    }

    private fun buildNotification(): Notification {
        val openPi = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val lockPi = PendingIntent.getService(
            this, 3, Intent(this, OverlayPetService::class.java).apply { action = ACTION_TOGGLE_LOCK },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopPi = PendingIntent.getService(
            this, 4, Intent(this, OverlayPetService::class.java).apply { action = ACTION_STOP },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Hanser 懸浮桌寵運行中")
            .setContentText("點擊回到主介面，或於懸浮列點「對話／穿透／收起」。")
            .setOngoing(true)
            .setContentIntent(openPi)
            .addAction(0, "切換穿透", lockPi)
            .addAction(0, "收起桌寵", stopPi)
            .build()
    }
}
