package com.hanser.assistant.service

import android.app.Activity
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.PixelFormat
import android.hardware.display.DisplayManager
import android.hardware.display.VirtualDisplay
import android.media.ImageReader
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.IBinder
import android.util.DisplayMetrics
import android.view.WindowManager
import androidx.core.app.NotificationCompat
import com.hanser.assistant.HanserMobileApp
import com.hanser.assistant.MainActivity
import com.hanser.assistant.R
import com.hanser.assistant.model.StagedImage
import com.hanser.assistant.net.splitTtsSegments
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

/**
 * Optional MediaProjection foreground service (Android 8–16 compliant):
 * - Captures current phone screen frames strictly in RAM on demand (one-tap freeze-frame from floating pet or app)
 * - Runs the optional Proactive Watch-Along Companion loop (64x36 diff check -> AI reaction only on meaningful change).
 */
class ScreenCaptureService : Service() {

    companion object {
        const val ACTION_START = "com.hanser.assistant.ACTION_START_PROJECTION"
        const val ACTION_STOP = "com.hanser.assistant.ACTION_STOP_PROJECTION"
        const val EXTRA_RESULT_CODE = "result_code"
        const val EXTRA_RESULT_DATA = "result_data"
        private const val CHANNEL_ID = "hanser_screen_watch"
        private const val NOTIF_ID = 3002

        @Volatile
        var instance: ScreenCaptureService? = null
            private set

        val isReady: Boolean
            get() = instance?.projection != null
    }

    fun hasLatestFrame(): Boolean = latestFrameRef.get() != null

    private var projection: MediaProjection? = null
    private var virtualDisplay: VirtualDisplay? = null
    private var imageReader: ImageReader? = null
    private var readerThread: HandlerThread? = null
    private var readerHandler: Handler? = null
    private val latestFrameRef = AtomicReference<Bitmap?>(null)
    private val frameSeq = AtomicLong(0L)

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var watchJob: Job? = null
    private var lastSig: ByteArray? = null
    private var lastReactMs: Long = 0L
    @Volatile var lastDiff: Double = 0.0
    @Volatile var lastStatus: String = "未授予螢幕截圖權限"

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        instance = this
        createNotificationChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        if (intent?.action == ACTION_STOP) {
            stopSelf()
            return START_NOT_STICKY
        }

        val notif = buildNotification()
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION)
        } else {
            startForeground(NOTIF_ID, notif)
        }

        val code = intent?.getIntExtra(EXTRA_RESULT_CODE, Activity.RESULT_CANCELED) ?: Activity.RESULT_CANCELED
        val data: Intent? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            intent?.getParcelableExtra(EXTRA_RESULT_DATA, Intent::class.java)
        } else {
            @Suppress("DEPRECATION")
            intent?.getParcelableExtra(EXTRA_RESULT_DATA)
        }

        if (code == Activity.RESULT_OK && data != null) {
            initProjection(code, data)
        } else {
            stopSelf()
        }
        return START_NOT_STICKY
    }

    private fun initProjection(resultCode: Int, data: Intent) {
        releaseProjection()
        val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
        val proj = mgr.getMediaProjection(resultCode, data) ?: run {
            stopSelf()
            return
        }
        projection = proj

        val wm = getSystemService(Context.WINDOW_SERVICE) as WindowManager
        val dm = DisplayMetrics()
        @Suppress("DEPRECATION")
        wm.defaultDisplay.getRealMetrics(dm)
        val scale = if (dm.widthPixels > 1080) 1080f / dm.widthPixels else 1f
        val capW = maxOf(240, (dm.widthPixels * scale).toInt() and 0xFFFE)
        val capH = maxOf(240, (dm.heightPixels * scale).toInt() and 0xFFFE)

        readerThread = HandlerThread("HanserScreenReader").apply { start() }
        readerHandler = Handler(readerThread!!.looper)
        val reader = ImageReader.newInstance(capW, capH, PixelFormat.RGBA_8888, 2)
        imageReader = reader

        reader.setOnImageAvailableListener({ r ->
            val img = try { r.acquireLatestImage() } catch (_: Exception) { null } ?: return@setOnImageAvailableListener
            try {
                val plane = img.planes[0]
                val buf = plane.buffer
                val pixelStride = plane.pixelStride
                val rowStride = plane.rowStride
                val rowPadding = rowStride - pixelStride * capW
                val rawBmp = Bitmap.createBitmap(capW + rowPadding / pixelStride, capH, Bitmap.Config.ARGB_8888)
                rawBmp.copyPixelsFromBuffer(buf)
                val cropped = Bitmap.createBitmap(rawBmp, 0, 0, capW, capH)
                rawBmp.recycle()
                latestFrameRef.getAndSet(cropped)?.recycle()
                frameSeq.incrementAndGet()
            } catch (_: Exception) {
            } finally {
                img.close()
            }
        }, readerHandler)

        proj.registerCallback(object : MediaProjection.Callback() {
            override fun onStop() {
                lastStatus = "螢幕權限已由系統結束"
                stopSelf()
            }
        }, readerHandler)

        virtualDisplay = proj.createVirtualDisplay(
            "HanserScreenWatch",
            capW,
            capH,
            dm.densityDpi,
            DisplayManager.VIRTUAL_DISPLAY_FLAG_AUTO_MIRROR,
            reader.surface,
            null,
            readerHandler
        )
        lastStatus = "螢幕截圖與陪看權限已就緒"
        HanserMobileApp.get().server?.broadcast("watch_status_changed", getStatusMap())
        startWatchLoop()
    }

    /**
     * Captures the current screen while excluding our assistant windows:
     * - If the floating overlay pet is running, temporarily hides both pet & control bar for ~80ms
     *   until SurfaceFlinger emits a clean frame without the overlay (zero black box!).
     * - If called while MainActivity is in foreground (excludeMainActivity=true), briefly backgrounds
     *   MainActivity so MediaProjection captures the underlying app/desktop instead of our own UI.
     */
    fun captureCurrentScreen(
        maxWidth: Int = 1080,
        jpegQuality: Int = 78,
        excludeMainActivity: Boolean = true
    ): StagedImage? {
        val hidOverlay = OverlayPetService.isRunning
        val hidMain = excludeMainActivity && MainActivity.isForeground && MainActivity.activeInstance != null
        try {
            if (hidOverlay) {
                OverlayPetService.setTemporarilyHiddenForCapture(true)
            }
            if (hidMain) {
                MainActivity.activeInstance?.moveToBackgroundForCapture()
            }
            if (hidOverlay || hidMain) {
                val beforeSeq = frameSeq.get()
                val minWaitMs = if (hidMain) 360L else 80L
                val maxWaitMs = if (hidMain) 600L else 220L
                val startMs = System.currentTimeMillis()
                while (true) {
                    val elapsed = System.currentTimeMillis() - startMs
                    if (elapsed >= minWaitMs && frameSeq.get() > beforeSeq && latestFrameRef.get() != null) break
                    if (elapsed >= maxWaitMs) break
                    try { Thread.sleep(15) } catch (_: Exception) { break }
                }
            }
            if (latestFrameRef.get() == null) {
                val waitStart = System.currentTimeMillis()
                while (latestFrameRef.get() == null && System.currentTimeMillis() - waitStart < 500L) {
                    try { Thread.sleep(20) } catch (_: Exception) { break }
                }
            }
            val bmp = latestFrameRef.get() ?: return null
            val copy = try { bmp.copy(Bitmap.Config.ARGB_8888, false) } catch (_: Exception) { return null }
            return try {
                ImageUtils.bitmapToStagedImage(copy, maxWidth, jpegQuality)
            } finally {
                copy.recycle()
            }
        } finally {
            if (hidOverlay) {
                OverlayPetService.setTemporarilyHiddenForCapture(false)
            }
            if (hidMain) {
                MainActivity.activeInstance?.bringBackAfterCapture()
            }
        }
    }

    fun resetBaseline() {
        lastSig = null
    }

    fun getStatusMap(): Map<String, Any> {
        val cfg = HanserMobileApp.get().configStore.config
        return mapOf(
            "projection_granted" to (projection != null),
            "enabled" to (cfg.vision.watch_mode_enabled && cfg.vision.enabled && projection != null),
            "interval_seconds" to cfg.vision.watch_interval_seconds,
            "change_threshold" to cfg.vision.watch_change_threshold,
            "cooldown_seconds" to cfg.vision.watch_cooldown_seconds,
            "last_diff" to lastDiff,
            "last_status" to lastStatus
        )
    }

    private fun startWatchLoop() {
        watchJob?.cancel()
        watchJob = scope.launch {
            while (isActive && projection != null) {
                delay(2500L)
                val app = HanserMobileApp.get()
                val cfg = app.configStore.config
                if (!cfg.vision.enabled || !cfg.vision.watch_mode_enabled) {
                    lastSig = null
                    continue
                }
                if (MainActivity.isForeground) {
                    lastStatus = "位於助理主畫面，暫停陪看截圖"
                    continue
                }
                val now = System.currentTimeMillis()
                if (now - lastReactMs < cfg.vision.watch_cooldown_seconds * 1000L) {
                    lastStatus = "陪看冷卻中"
                    continue
                }
                checkOnce(force = false)
                delay(maxOf(10, cfg.vision.watch_interval_seconds) * 1000L)
            }
        }
    }

    suspend fun checkOnce(force: Boolean): Map<String, Any> = withContext(Dispatchers.IO) {
        val app = HanserMobileApp.get()
        val cfg = app.configStore.config
        if (projection == null) return@withContext mapOf("reacted" to false, "reason" to "no_projection", "detail" to "請先授權螢幕擷取權限")
        val shot = captureCurrentScreen(
            minOf(cfg.vision.max_width, 960),
            minOf(cfg.vision.jpeg_quality, 72),
            excludeMainActivity = force
        )
            ?: return@withContext mapOf("reacted" to false, "reason" to "no_frame", "detail" to "尚未收到螢幕畫面")

        val sig = ImageUtils.computeGrayscaleSignature(shot.jpegBytes)
        if (lastSig == null && !force) {
            lastSig = sig
            lastDiff = 0.0
            lastStatus = "已建立基準畫面，安靜陪看中"
            return@withContext mapOf("reacted" to false, "reason" to "baseline_initialized")
        }
        val diff = ImageUtils.computeSignatureDiff(lastSig, sig)
        lastDiff = diff
        lastSig = sig
        if (!force && diff < cfg.vision.watch_change_threshold) {
            lastStatus = String.format("畫面變化微小 (%.1f%%)，安靜陪伴中", diff * 100.0)
            return@withContext mapOf("reacted" to false, "reason" to "below_threshold", "diff" to diff)
        }

        return@withContext try {
            val history = app.memoryStore.getRecentMessages(6)
            val sysPrompt = app.memoryStore.buildSystemPrompt(
                enableLongTerm = cfg.memory.enable_long_term,
                query = "手機 遊戲 影片 陪伴",
                maxFacts = minOf(8, cfg.memory.max_retrieved_facts)
            )
            val recentImgs = app.server?.getRecentImages(cfg).orEmpty()
            val reply = app.aiService.chat(cfg, sysPrompt, history, cfg.vision.watch_prompt, shot, recentImgs)
            if (reply.text.uppercase().contains("[SKIP]") || reply.text.trim().length < 2) {
                lastStatus = "AI 判斷無須打擾，繼續安靜陪看"
                mapOf("reacted" to false, "reason" to "ai_skipped", "diff" to diff)
            } else {
                app.server?.rememberImages(cfg, listOf(shot), "陪看畫面")
                lastReactMs = System.currentTimeMillis()
                lastStatus = String.format("已主動搭話（變化 %.1f%%）", diff * 100.0)
                val botRec = app.memoryStore.addMessage("assistant", reply.text, reply.emotion, hasScreenshot = true)
                val segs = if (cfg.tts.enabled && cfg.tts.mode != "off" && !cfg.tts.muted) splitTtsSegments(reply.text) else emptyList()
                val payload = mapOf(
                    "assistant_message" to botRec,
                    "text" to reply.text,
                    "emotion" to reply.emotion,
                    "tts_segments" to segs,
                    "diff" to diff
                )
                app.server?.broadcast("watch_reaction", payload)
                mapOf("reacted" to true) + payload
            }
        } catch (e: Exception) {
            lastStatus = "陪看分析暫停：${e.message}"
            mapOf("reacted" to false, "reason" to "error", "detail" to (e.message ?: "error"))
        }
    }

    private fun releaseProjection() {
        watchJob?.cancel()
        try { virtualDisplay?.release() } catch (_: Exception) {}
        try { imageReader?.close() } catch (_: Exception) {}
        try { projection?.stop() } catch (_: Exception) {}
        try { readerThread?.quitSafely() } catch (_: Exception) {}
        latestFrameRef.getAndSet(null)?.recycle()
        virtualDisplay = null
        imageReader = null
        projection = null
    }

    override fun onDestroy() {
        releaseProjection()
        scope.cancel()
        if (instance === this) instance = null
        HanserMobileApp.get().server?.broadcast("watch_status_changed", mapOf("projection_granted" to false, "enabled" to false))
        super.onDestroy()
    }

    private fun createNotificationChannel() {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        val ch = NotificationChannel(CHANNEL_ID, "螢幕截圖與陪看模式", NotificationManager.IMPORTANCE_LOW)
        mgr.createNotificationChannel(ch)
    }

    private fun buildNotification(): Notification {
        val openPi = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopIntent = Intent(this, ScreenCaptureService::class.java).apply { action = ACTION_STOP }
        val stopPi = PendingIntent.getService(
            this, 1, stopIntent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Hanser 螢幕陪看與截圖已就緒")
            .setContentText("僅於記憶體即時分析，絕不存檔；點擊可隨時關閉。")
            .setOngoing(true)
            .setContentIntent(openPi)
            .addAction(0, "關閉螢幕權限", stopPi)
            .build()
    }
}
