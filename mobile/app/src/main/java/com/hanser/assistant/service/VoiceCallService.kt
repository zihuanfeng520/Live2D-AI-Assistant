package com.hanser.assistant.service

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.hanser.assistant.HanserMobileApp
import com.hanser.assistant.MainActivity
import com.hanser.assistant.R
import kotlin.math.sqrt

/**
 * Native Android Voice Engine:
 * - Hardware AcousticEchoCanceler (AEC) + NoiseSuppressor + AudioRecord RMS VAD for hands-free onset & instant barge-in!
 * - Native Android SpeechRecognizer for free, ultra-low-latency Traditional Chinese speech-to-text (no Whisper downloads needed!).
 * - Runs as foreground microphone service when background voice-call mode is enabled (ideal with earphones while using other apps).
 */
class VoiceCallService : Service() {

    companion object {
        const val ACTION_START_HANDS_FREE = "com.hanser.assistant.ACTION_START_HF"
        const val ACTION_STOP_HANDS_FREE = "com.hanser.assistant.ACTION_STOP_HF"
        const val ACTION_LISTEN_ONCE = "com.hanser.assistant.ACTION_LISTEN_ONCE"
        const val EXTRA_BACKGROUND = "extra_background"

        private const val CHANNEL_ID = "hanser_voice_call"
        private const val NOTIF_ID = 3003

        @Volatile
        var isHandsFreeRunning: Boolean = false
            private set

        @Volatile
        var assistantSpeaking: Boolean = false
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private var vadThread: Thread? = null
    @Volatile private var vadStopFlag = false
    @Volatile private var recognizerBusy = false
    private var speechRecognizer: SpeechRecognizer? = null
    private var foregroundPromoted = false

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        createChannel()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP_HANDS_FREE -> {
                stopHandsFreeInternal()
                stopSelf()
                return START_NOT_STICKY
            }
            ACTION_LISTEN_ONCE -> {
                triggerSingleRecognition(fromHandsFree = false)
                return START_NOT_STICKY
            }
            ACTION_START_HANDS_FREE -> {
                val bg = intent.getBooleanExtra(EXTRA_BACKGROUND, false)
                if (bg && !foregroundPromoted) {
                    val notif = buildNotification()
                    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                        startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE)
                    } else {
                        startForeground(NOTIF_ID, notif)
                    }
                    foregroundPromoted = true
                }
                startHandsFreeInternal()
            }
        }
        return START_NOT_STICKY
    }

    private fun startHandsFreeInternal() {
        if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            HanserMobileApp.get().server?.broadcast("voice_error", mapOf("detail" to "請先允許麥克風權限以使用語音對話。"))
            stopSelf()
            return
        }
        if (isHandsFreeRunning) return
        isHandsFreeRunning = true
        vadStopFlag = false
        HanserMobileApp.get().server?.broadcast("voice_state", mapOf("state" to "listening", "hands_free" to true))

        vadThread = Thread({ runHardwareAecVadLoop() }, "HanserNativeVAD").apply { start() }
    }

    private fun runHardwareAecVadLoop() {
        val sampleRate = 16000
        val minBuf = AudioRecord.getMinBufferSize(sampleRate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val bufBytes = maxOf(minBuf, 2048 * 2)
        val recorder = try {
            AudioRecord(
                MediaRecorder.AudioSource.VOICE_COMMUNICATION,
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufBytes
            )
        } catch (_: SecurityException) {
            return
        }

        var aec: AcousticEchoCanceler? = null
        var ns: NoiseSuppressor? = null
        try {
            if (AcousticEchoCanceler.isAvailable()) {
                aec = AcousticEchoCanceler.create(recorder.audioSessionId)?.apply { enabled = true }
            }
            if (NoiseSuppressor.isAvailable()) {
                ns = NoiseSuppressor.create(recorder.audioSessionId)?.apply { enabled = true }
            }
        } catch (_: Exception) {}

        val samples = ShortArray(1024)
        var noiseFloor = 0.010
        var onsetFrames = 0

        try {
            recorder.startRecording()
            while (!vadStopFlag && isHandsFreeRunning) {
                if (recognizerBusy) {
                    Thread.sleep(80)
                    continue
                }
                val read = recorder.read(samples, 0, samples.size)
                if (read <= 0) {
                    Thread.sleep(30)
                    continue
                }
                var sumSq = 0.0
                for (i in 0 until read) {
                    val norm = samples[i] / 32768.0
                    sumSq += norm * norm
                }
                val rms = sqrt(sumSq / read)
                val cfg = HanserMobileApp.get().configStore.config.stt
                val baseThresh = maxOf(cfg.vad_threshold, noiseFloor * 2.5)
                val effThresh = if (assistantSpeaking) baseThresh * 1.7 else baseThresh

                if (rms >= effThresh) {
                    if (assistantSpeaking && !cfg.barge_in_enabled) continue
                    onsetFrames++
                    if (onsetFrames >= 3) {
                        onsetFrames = 0
                        // Release mic briefly while SpeechRecognizer captures the utterance cleanly
                        try { recorder.stop() } catch (_: Exception) {}
                        if (assistantSpeaking && cfg.barge_in_enabled) {
                            HanserMobileApp.get().server?.broadcast("voice_barge_in", emptyMap<String, Any>())
                        }
                        recognizerBusy = true
                        triggerSingleRecognition(fromHandsFree = true)
                        while (recognizerBusy && !vadStopFlag && isHandsFreeRunning) {
                            Thread.sleep(80)
                        }
                        if (!vadStopFlag && isHandsFreeRunning) {
                            try { recorder.startRecording() } catch (_: Exception) { break }
                        }
                    }
                } else {
                    onsetFrames = 0
                    noiseFloor = noiseFloor * 0.96 + minOf(rms, 0.03) * 0.04
                }
            }
        } catch (_: Exception) {
        } finally {
            try { recorder.stop() } catch (_: Exception) {}
            try { aec?.release() } catch (_: Exception) {}
            try { ns?.release() } catch (_: Exception) {}
            try { recorder.release() } catch (_: Exception) {}
        }
    }

    private fun triggerSingleRecognition(fromHandsFree: Boolean) {
        mainHandler.post {
            if (!SpeechRecognizer.isRecognitionAvailable(this)) {
                recognizerBusy = false
                HanserMobileApp.get().server?.broadcast(
                    "voice_error",
                    mapOf("detail" to "系統未安裝語音辨識服務（Google 語音服務），請檢查系統設定。")
                )
                return@post
            }
            val cfg = HanserMobileApp.get().configStore.config.stt
            val lang = cfg.language.ifBlank { "zh-TW" }
            try {
                speechRecognizer?.destroy()
                val sr = SpeechRecognizer.createSpeechRecognizer(this)
                speechRecognizer = sr
                sr.setRecognitionListener(object : RecognitionListener {
                    override fun onReadyForSpeech(params: Bundle?) {
                        HanserMobileApp.get().server?.broadcast("voice_state", mapOf("state" to "recording", "hands_free" to isHandsFreeRunning))
                    }
                    override fun onBeginningOfSpeech() {}
                    override fun onRmsChanged(rmsdB: Float) {}
                    override fun onBufferReceived(buffer: ByteArray?) {}
                    override fun onEndOfSpeech() {
                        HanserMobileApp.get().server?.broadcast("voice_state", mapOf("state" to "transcribing", "hands_free" to isHandsFreeRunning))
                    }
                    override fun onError(error: Int) {
                        recognizerBusy = false
                        val nextState = if (isHandsFreeRunning) "listening" else "idle"
                        HanserMobileApp.get().server?.broadcast("voice_state", mapOf("state" to nextState, "hands_free" to isHandsFreeRunning))
                        if (!fromHandsFree && error != SpeechRecognizer.ERROR_NO_MATCH && error != SpeechRecognizer.ERROR_SPEECH_TIMEOUT) {
                            HanserMobileApp.get().server?.broadcast("voice_error", mapOf("detail" to "語音辨識未成功 (code=$error)，請再試一次。"))
                        }
                    }
                    override fun onResults(results: Bundle?) {
                        recognizerBusy = false
                        val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                        val text = matches?.firstOrNull()?.trim().orEmpty()
                        val nextState = if (isHandsFreeRunning) "listening" else "idle"
                        HanserMobileApp.get().server?.broadcast("voice_state", mapOf("state" to nextState, "hands_free" to isHandsFreeRunning))
                        if (text.isNotEmpty()) {
                            HanserMobileApp.get().server?.broadcast("voice_result", mapOf("text" to text, "engine" to "Android 原生語音"))
                        }
                    }
                    override fun onPartialResults(partialResults: Bundle?) {}
                    override fun onEvent(eventType: Int, params: Bundle?) {}
                })

                val recIntent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE, lang)
                    putExtra(RecognizerIntent.EXTRA_LANGUAGE_PREFERENCE, lang)
                    putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS, cfg.vad_silence_ms.toLong())
                    putExtra(RecognizerIntent.EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS, cfg.vad_silence_ms.toLong())
                    putExtra(RecognizerIntent.EXTRA_MAX_RESULTS, 1)
                }
                sr.startListening(recIntent)
            } catch (e: Exception) {
                recognizerBusy = false
                HanserMobileApp.get().server?.broadcast("voice_error", mapOf("detail" to "啟動原生語音失敗：${e.message}"))
            }
        }
    }

    private fun stopHandsFreeInternal() {
        isHandsFreeRunning = false
        vadStopFlag = true
        recognizerBusy = false
        mainHandler.post {
            try { speechRecognizer?.cancel() } catch (_: Exception) {}
            try { speechRecognizer?.destroy() } catch (_: Exception) {}
            speechRecognizer = null
        }
        HanserMobileApp.get().server?.broadcast("voice_state", mapOf("state" to "idle", "hands_free" to false))
    }

    override fun onDestroy() {
        stopHandsFreeInternal()
        super.onDestroy()
    }

    private fun createChannel() {
        val mgr = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
        mgr.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "免按鍵連續語音通話", NotificationManager.IMPORTANCE_LOW)
        )
    }

    private fun buildNotification(): Notification {
        val openPi = PendingIntent.getActivity(
            this, 0, Intent(this, MainActivity::class.java),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val stopPi = PendingIntent.getService(
            this, 2, Intent(this, VoiceCallService::class.java).apply { action = ACTION_STOP_HANDS_FREE },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        return NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.mipmap.ic_launcher)
            .setContentTitle("Hanser 免按鍵語音通話中")
            .setContentText("硬體回音消除已開啟，直接開口說話即可隨時互動。")
            .setOngoing(true)
            .setContentIntent(openPi)
            .addAction(0, "掛斷語音", stopPi)
            .build()
    }
}
