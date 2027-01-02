package com.hanser.assistant

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.media.projection.MediaProjectionManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.Settings
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Toast
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.hanser.assistant.server.MobileUiBridge
import com.hanser.assistant.service.ImageUtils
import com.hanser.assistant.service.OverlayPetService
import com.hanser.assistant.service.ScreenCaptureService
import com.hanser.assistant.service.VoiceCallService
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import java.io.File

class MainActivity : AppCompatActivity(), MobileUiBridge {

    companion object {
        const val EXTRA_REQUEST_OVERLAY_VISION = "com.hanser.assistant.EXTRA_REQUEST_OVERLAY_VISION"
        private const val MAX_PICKED_IMAGES = 6

        @Volatile
        var isForeground: Boolean = false
            private set

        @Volatile
        var activeInstance: MainActivity? = null
            private set
    }

    private lateinit var webView: WebView
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var fileChooserCallback: ValueCallback<Array<Uri>>? = null
    private var pendingCameraFile: File? = null
    private var pendingOverlayAfterPerm = false
    private var pendingOverlayVisionAfterProjection = false

    // File chooser for <input type="file"> inside WebView (PMX .zip / VMD dances)
    private val webFilePicker = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val cb = fileChooserCallback
        fileChooserCallback = null
        if (cb == null) return@registerForActivityResult
        if (res.resultCode == Activity.RESULT_OK && res.data != null) {
            val clip = res.data?.clipData
            if (clip != null && clip.itemCount > 0) {
                val uris = Array(clip.itemCount) { i -> clip.getItemAt(i).uri }
                cb.onReceiveValue(uris)
            } else {
                val single = res.data?.data
                cb.onReceiveValue(if (single != null) arrayOf(single) else null)
            }
        } else {
            cb.onReceiveValue(null)
        }
    }

    // Multi-photo gallery picker for zero-permission vision image selection (up to 6 images)
    private val galleryPicker = registerForActivityResult(ActivityResultContracts.GetMultipleContents()) { uris ->
        if (!uris.isNullOrEmpty()) {
            ingestSharedOrPickedImages(uris, "相簿圖片")
        }
    }

    // Camera capture for taking real-world photos to show Hanser/Silver Wolf
    private val cameraLauncher = registerForActivityResult(ActivityResultContracts.TakePicture()) { ok ->
        val f = pendingCameraFile
        pendingCameraFile = null
        if (ok && f != null && f.isFile) {
            scope.launch {
                try {
                    val cfg = HanserMobileApp.get().configStore.config.vision
                    val staged = ImageUtils.decodeBytesToStaged(f.readBytes(), cfg.max_width, cfg.jpeg_quality)
                    f.delete()
                    HanserMobileApp.get().server?.stageAndBroadcastImage(staged, "相機拍照")
                } catch (e: Exception) {
                    runOnUiThread { Toast.makeText(this@MainActivity, "處理照片失敗：${e.message}", Toast.LENGTH_SHORT).show() }
                }
            }
        } else {
            f?.delete()
        }
    }

    // MediaProjection permission for on-demand screen freeze-frame & watch-along mode
    private val projectionLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        val fromOverlayVision = pendingOverlayVisionAfterProjection
        pendingOverlayVisionAfterProjection = false
        if (res.resultCode == Activity.RESULT_OK && res.data != null) {
            val svcIntent = Intent(this, ScreenCaptureService::class.java).apply {
                action = ScreenCaptureService.ACTION_START
                putExtra(ScreenCaptureService.EXTRA_RESULT_CODE, res.resultCode)
                putExtra(ScreenCaptureService.EXTRA_RESULT_DATA, res.data)
            }
            ContextCompat.startForegroundService(this, svcIntent)
            if (fromOverlayVision && OverlayPetService.isRunning) {
                Toast.makeText(this, "已授權！正在返回原畫面並分析…", Toast.LENGTH_SHORT).show()
                try { moveTaskToBack(true) } catch (_: Exception) {}
                scope.launch {
                    val startMs = System.currentTimeMillis()
                    while (System.currentTimeMillis() - startMs < 2600L) {
                        val ready = ScreenCaptureService.isReady && (ScreenCaptureService.instance?.hasLatestFrame() == true)
                        if (ready && System.currentTimeMillis() - startMs >= 650L) break
                        kotlinx.coroutines.delay(80L)
                    }
                    OverlayPetService.instance?.triggerVisionChat()
                }
            } else {
                Toast.makeText(this, "螢幕截圖與陪看權限已啟用！", Toast.LENGTH_SHORT).show()
            }
        } else {
            Toast.makeText(this, "已取消螢幕截圖授權（仍可使用相簿／拍照視覺）", Toast.LENGTH_SHORT).show()
            if (fromOverlayVision && OverlayPetService.isRunning) {
                try { moveTaskToBack(true) } catch (_: Exception) {}
            }
        }
    }

    // Overlay permission launcher (SYSTEM_ALERT_WINDOW)
    private val overlayPermLauncher = registerForActivityResult(ActivityResultContracts.StartActivityForResult()) {
        if (pendingOverlayAfterPerm && Settings.canDrawOverlays(this)) {
            pendingOverlayAfterPerm = false
            startOverlayService()
        }
    }

    private val runtimePermsLauncher = registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        if (granted[Manifest.permission.CAMERA] == true && pendingCameraFile != null) {
            launchCameraInternal()
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        webView = WebView(this).apply {
            setBackgroundColor(Color.parseColor("#0B0B0E"))
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            settings.allowFileAccess = false
            settings.allowContentAccess = true
            settings.mixedContentMode = WebSettings.MIXED_CONTENT_ALWAYS_ALLOW
            settings.cacheMode = WebSettings.LOAD_DEFAULT
            webViewClient = WebViewClient()
            webChromeClient = object : WebChromeClient() {
                override fun onPermissionRequest(request: PermissionRequest) {
                    runOnUiThread { request.grant(request.resources) }
                }

                override fun onShowFileChooser(
                    webView: WebView,
                    filePathCallback: ValueCallback<Array<Uri>>,
                    fileChooserParams: FileChooserParams
                ): Boolean {
                    fileChooserCallback?.onReceiveValue(null)
                    fileChooserCallback = filePathCallback
                    val intent = Intent(Intent.ACTION_GET_CONTENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = "*/*"
                        putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
                    }
                    webFilePicker.launch(Intent.createChooser(intent, "選擇檔案或圖片（支援多選）"))
                    return true
                }
            }
        }
        setContentView(webView)

        val app = HanserMobileApp.get()
        requestBasicRuntimePermissions()
        scope.launch {
            val port = try {
                app.serverReady.await()
            } catch (_: Exception) {
                app.serverPort
            }
            app.server?.uiBridge = this@MainActivity
            runOnUiThread {
                webView.loadUrl("http://127.0.0.1:$port/?mobile=1")
            }
        }
        handleIncomingShareIntent(intent)
        handleOverlayActionIntent(intent)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingShareIntent(intent)
        handleOverlayActionIntent(intent)
    }

    private fun handleOverlayActionIntent(intent: Intent?) {
        if (intent?.getBooleanExtra(EXTRA_REQUEST_OVERLAY_VISION, false) == true) {
            intent.removeExtra(EXTRA_REQUEST_OVERLAY_VISION)
            if (ScreenCaptureService.isReady) {
                try { moveTaskToBack(true) } catch (_: Exception) {}
                scope.launch {
                    kotlinx.coroutines.delay(450L)
                    OverlayPetService.instance?.triggerVisionChat()
                }
            } else {
                pendingOverlayVisionAfterProjection = true
                requestScreenProjection()
            }
        }
    }

    private fun handleIncomingShareIntent(intent: Intent?) {
        val action = intent?.action ?: return
        if (action == Intent.ACTION_SEND && intent.type?.startsWith("image/") == true) {
            val uri: Uri? = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableExtra(Intent.EXTRA_STREAM)
            }
            if (uri != null) ingestSharedOrPickedImages(listOf(uri), "外部圖片分享")
        } else if (action == Intent.ACTION_SEND_MULTIPLE && intent.type?.startsWith("image/") == true) {
            val uris: List<Uri> = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java).orEmpty()
            } else {
                @Suppress("DEPRECATION")
                intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM).orEmpty()
            }
            if (uris.isNotEmpty()) ingestSharedOrPickedImages(uris, "外部圖片分享")
        }
    }

    private fun ingestSharedOrPickedImages(uris: List<Uri>, label: String) {
        val limited = if (uris.size > MAX_PICKED_IMAGES) {
            runOnUiThread {
                Toast.makeText(this, "單次最多附帶 $MAX_PICKED_IMAGES 張圖片，已選取前 $MAX_PICKED_IMAGES 張。", Toast.LENGTH_SHORT).show()
            }
            uris.take(MAX_PICKED_IMAGES)
        } else {
            uris
        }
        scope.launch {
            val cfg = HanserMobileApp.get().configStore.config.vision
            val stagedList = mutableListOf<com.hanser.assistant.model.StagedImage>()
            for (uri in limited) {
                try {
                    val raw = contentResolver.openInputStream(uri)?.use { it.readBytes() } ?: continue
                    stagedList.add(ImageUtils.decodeBytesToStaged(raw, cfg.max_width, cfg.jpeg_quality))
                } catch (_: Exception) {
                }
            }
            if (stagedList.isNotEmpty()) {
                HanserMobileApp.get().server?.stageAndBroadcastImages(stagedList, label)
            } else {
                runOnUiThread { Toast.makeText(this@MainActivity, "讀取圖片失敗，請重試。", Toast.LENGTH_SHORT).show() }
            }
        }
    }

    private fun requestBasicRuntimePermissions() {
        val needed = ArrayList<String>()
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            needed.add(Manifest.permission.RECORD_AUDIO)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
        ) {
            needed.add(Manifest.permission.POST_NOTIFICATIONS)
        }
        if (needed.isNotEmpty()) {
            runtimePermsLauncher.launch(needed.toTypedArray())
        }
    }

    // -----------------------------------------------------------------------
    // MobileUiBridge implementation (called from LocalApiServer on UI triggers)
    // -----------------------------------------------------------------------
    override fun requestGalleryImage() {
        runOnUiThread { galleryPicker.launch("image/*") }
    }

    override fun requestCameraPhoto() {
        runOnUiThread {
            val dir = File(cacheDir, "camera").apply { mkdirs() }
            pendingCameraFile = File(dir, "shot_${System.currentTimeMillis()}.jpg")
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
                runtimePermsLauncher.launch(arrayOf(Manifest.permission.CAMERA))
                return@runOnUiThread
            }
            launchCameraInternal()
        }
    }

    private fun launchCameraInternal() {
        val f = pendingCameraFile ?: return
        val uri = FileProvider.getUriForFile(this, "$packageName.fileprovider", f)
        cameraLauncher.launch(uri)
    }

    override fun requestScreenProjection() {
        runOnUiThread {
            val mgr = getSystemService(Context.MEDIA_PROJECTION_SERVICE) as MediaProjectionManager
            projectionLauncher.launch(mgr.createScreenCaptureIntent())
        }
    }

    override fun toggleFloatingOverlay() {
        runOnUiThread {
            if (OverlayPetService.isRunning) {
                startService(Intent(this, OverlayPetService::class.java).apply { action = OverlayPetService.ACTION_STOP })
                return@runOnUiThread
            }
            if (!Settings.canDrawOverlays(this)) {
                pendingOverlayAfterPerm = true
                Toast.makeText(this, "請允許「顯示在其他應用程式上層」以開啟桌面懸浮桌寵", Toast.LENGTH_LONG).show()
                val intent = Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:$packageName"))
                overlayPermLauncher.launch(intent)
                return@runOnUiThread
            }
            startOverlayService()
        }
    }

    private fun startOverlayService() {
        val intent = Intent(this, OverlayPetService::class.java).apply { action = OverlayPetService.ACTION_START }
        ContextCompat.startForegroundService(this, intent)
    }

    override fun triggerNativeListenOnce() {
        runOnUiThread {
            if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                runtimePermsLauncher.launch(arrayOf(Manifest.permission.RECORD_AUDIO))
                return@runOnUiThread
            }
            startService(Intent(this, VoiceCallService::class.java).apply { action = VoiceCallService.ACTION_LISTEN_ONCE })
        }
    }

    override fun syncHandsFreeService(enabled: Boolean, background: Boolean) {
        runOnUiThread {
            if (enabled) {
                if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
                    runtimePermsLauncher.launch(arrayOf(Manifest.permission.RECORD_AUDIO))
                    return@runOnUiThread
                }
                val i = Intent(this, VoiceCallService::class.java).apply {
                    action = VoiceCallService.ACTION_START_HANDS_FREE
                    putExtra(VoiceCallService.EXTRA_BACKGROUND, background)
                }
                if (background) ContextCompat.startForegroundService(this, i) else startService(i)
            } else {
                startService(Intent(this, VoiceCallService::class.java).apply { action = VoiceCallService.ACTION_STOP_HANDS_FREE })
            }
        }
    }

    fun moveToBackgroundForCapture() {
        runOnUiThread {
            try { moveTaskToBack(true) } catch (_: Exception) {}
        }
    }

    fun bringBackAfterCapture() {
        runOnUiThread {
            try {
                val i = Intent(this, MainActivity::class.java).apply {
                    addFlags(
                        Intent.FLAG_ACTIVITY_NEW_TASK or
                            Intent.FLAG_ACTIVITY_SINGLE_TOP or
                            Intent.FLAG_ACTIVITY_REORDER_TO_FRONT
                    )
                }
                startActivity(i)
            } catch (_: Exception) {}
        }
    }

    override fun onResume() {
        super.onResume()
        isForeground = true
        activeInstance = this
        val cfg = HanserMobileApp.get().configStore.config.stt
        if (cfg.enabled && cfg.hands_free_enabled && !VoiceCallService.isHandsFreeRunning) {
            syncHandsFreeService(true, cfg.background_voice_call)
        }
    }

    override fun onPause() {
        super.onPause()
        isForeground = false
        val cfg = HanserMobileApp.get().configStore.config.stt
        // Pause foreground-only hands-free VAD when app goes to background unless background voice-call mode is enabled
        if (VoiceCallService.isHandsFreeRunning && !cfg.background_voice_call) {
            syncHandsFreeService(false, false)
        }
    }

    override fun onDestroy() {
        if (activeInstance === this) activeInstance = null
        isForeground = false
        val app = HanserMobileApp.get()
        if (app.server?.uiBridge === this) app.server?.uiBridge = null
        scope.cancel()
        webView.destroy()
        super.onDestroy()
    }
}
