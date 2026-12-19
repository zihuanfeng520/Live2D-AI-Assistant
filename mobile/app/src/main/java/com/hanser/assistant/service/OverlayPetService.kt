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
import android.os.IBinder
import android.provider.Settings
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.app.NotificationCompat
import com.hanser.assistant.HanserMobileApp
import com.hanser.assistant.MainActivity
import com.hanser.assistant.R

/**
 * Floating Transparent 3D Desktop Pet Overlay (Dual-Mode Option A).
 * Hosts a compact transparent hardware-accelerated WebView over other apps,
 * with smooth drag repositioning, one-tap lock pass-through (+ tiny unlock handle),
 * quick screen capture, expand back to full App, and clean one-tap close.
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
    }

    private lateinit var windowManager: WindowManager
    private var rootView: FrameLayout? = null
    private var webView: WebView? = null
    private var layoutParams: WindowManager.LayoutParams? = null
    private var unlockHandleView: View? = null
    private var isPassThroughLocked = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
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

        if (rootView == null) {
            createOverlayWindow()
        }
        isRunning = true
        HanserMobileApp.get().server?.broadcast("overlay_changed", mapOf("running" to true, "locked" to isPassThroughLocked))
        return START_STICKY
    }

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
    private fun createOverlayWindow() {
        val cfg = HanserMobileApp.get().configStore.config
        val wPx = dp(cfg.window.overlay_size_dp.coerceIn(150, 320))
        val hPx = dp((cfg.window.overlay_size_dp.coerceIn(150, 320) * 1.45).toInt())

        val lp = WindowManager.LayoutParams(
            wPx,
            hPx,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = dp(24)
            y = dp(120)
        }
        layoutParams = lp

        val container = FrameLayout(this).apply {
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
        container.addView(wv, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))

        // Compact floating mini control bar on top of the pet (drag handle, lock, expand, close)
        val bar = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(dp(6), dp(3), dp(6), dp(3))
            background = GradientDrawable().apply {
                setColor(Color.argb(185, 22, 17, 36))
                cornerRadius = dp(16).toFloat()
                setStroke(dp(1), Color.argb(110, 255, 111, 165))
            }
        }

        fun pillBtn(label: String, bgColor: Int = Color.TRANSPARENT, onClick: (() -> Unit)? = null): TextView {
            return TextView(this).apply {
                text = label
                textSize = 11f
                setTextColor(Color.WHITE)
                setPadding(dp(7), dp(2), dp(7), dp(2))
                if (bgColor != Color.TRANSPARENT) {
                    background = GradientDrawable().apply {
                        setColor(bgColor)
                        cornerRadius = dp(10).toFloat()
                    }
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
                    startX = lp.x
                    startY = lp.y
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    lp.x = startX + (ev.rawX - downRawX).toInt()
                    lp.y = startY + (ev.rawY - downRawY).toInt()
                    windowManager.updateViewLayout(container, lp)
                    true
                }
                else -> false
            }
        }

        val lockBtn = pillBtn("穿透") { setPassThroughLocked(true) }
        val openAppBtn = pillBtn("展開") {
            val i = Intent(this, MainActivity::class.java).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            }
            startActivity(i)
        }
        val closeBtn = pillBtn("關", Color.argb(140, 220, 60, 100)) { stopSelf() }

        bar.addView(dragGrip)
        bar.addView(lockBtn)
        bar.addView(openAppBtn)
        bar.addView(closeBtn)

        val barLp = FrameLayout.LayoutParams(
            FrameLayout.LayoutParams.WRAP_CONTENT,
            FrameLayout.LayoutParams.WRAP_CONTENT,
            Gravity.TOP or Gravity.CENTER_HORIZONTAL
        ).apply { topMargin = dp(2) }
        container.addView(bar, barLp)

        rootView = container
        webView = wv
        windowManager.addView(container, lp)
    }

    private fun setPassThroughLocked(locked: Boolean) {
        val rv = rootView ?: return
        val lp = layoutParams ?: return
        isPassThroughLocked = locked
        if (locked) {
            lp.flags = lp.flags or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE
            windowManager.updateViewLayout(rv, lp)
            showUnlockPill()
        } else {
            lp.flags = lp.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE.inv()
            windowManager.updateViewLayout(rv, lp)
            removeUnlockPill()
        }
        HanserMobileApp.get().server?.broadcast("overlay_changed", mapOf("running" to true, "locked" to locked))
    }

    private fun showUnlockPill() {
        if (unlockHandleView != null) return
        val pill = TextView(this).apply {
            text = "解鎖桌寵"
            textSize = 11f
            setTextColor(Color.WHITE)
            setPadding(dp(10), dp(5), dp(10), dp(5))
            background = GradientDrawable().apply {
                setColor(Color.argb(195, 255, 111, 165))
                cornerRadius = dp(18).toFloat()
            }
            setOnClickListener { setPassThroughLocked(false) }
        }
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.END
            x = dp(12)
            y = dp(90)
        }
        unlockHandleView = pill
        windowManager.addView(pill, lp)
    }

    private fun removeUnlockPill() {
        unlockHandleView?.let {
            try { windowManager.removeView(it) } catch (_: Exception) {}
        }
        unlockHandleView = null
    }

    override fun onDestroy() {
        removeUnlockPill()
        webView?.let {
            try {
                it.stopLoading()
                it.destroy()
            } catch (_: Exception) {}
        }
        rootView?.let {
            try { windowManager.removeView(it) } catch (_: Exception) {}
        }
        webView = null
        rootView = null
        isRunning = false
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
            .setContentText("點擊回到主介面，或於通知列切換穿透／收起。")
            .setOngoing(true)
            .setContentIntent(openPi)
            .addAction(0, "切換穿透", lockPi)
            .addAction(0, "收起桌寵", stopPi)
            .build()
    }
}
