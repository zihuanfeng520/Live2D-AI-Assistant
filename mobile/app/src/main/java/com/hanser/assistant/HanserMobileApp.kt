package com.hanser.assistant

import android.app.Application
import android.content.Context
import com.google.gson.Gson
import com.google.gson.JsonObject
import com.hanser.assistant.data.AssetCatalog
import com.hanser.assistant.data.ConfigStore
import com.hanser.assistant.data.MemoryStore
import com.hanser.assistant.data.SecretVault
import com.hanser.assistant.net.AiService
import com.hanser.assistant.net.TtsService
import com.hanser.assistant.server.LocalApiServer
import com.hanser.assistant.service.PhoneControlService
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket

class HanserMobileApp : Application() {

    companion object {
        @Volatile
        private lateinit var instance: HanserMobileApp

        fun get(): HanserMobileApp = instance
    }

    lateinit var secretVault: SecretVault
        private set
    lateinit var configStore: ConfigStore
        private set
    lateinit var memoryStore: MemoryStore
        private set
    lateinit var assetCatalog: AssetCatalog
        private set
    lateinit var aiService: AiService
        private set
    lateinit var ttsService: TtsService
        private set
    lateinit var phoneControl: PhoneControlService
        private set

    private val appScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    val serverReady = CompletableDeferred<Int>()

    @Volatile
    var serverPort: Int = 18775
        private set
    @Volatile
    var server: LocalApiServer? = null
        private set

    override fun onCreate() {
        super.onCreate()
        instance = this
        secretVault = SecretVault(this)
        configStore = ConfigStore(this)
        memoryStore = MemoryStore(this)
        assetCatalog = AssetCatalog(this)
        applyOptionalPrivateSeedOnce()
        aiService = AiService(secretVault)
        ttsService = TtsService(secretVault, assetCatalog)
        phoneControl = PhoneControlService(this)

        // Start embedded Ktor localhost server on IO thread & probe until listening
        appScope.launch {
            try {
                val port = findFreePort(18775)
                serverPort = port
                val srv = LocalApiServer(this@HanserMobileApp, this@HanserMobileApp, port)
                server = srv
                srv.start()
                // Wait up to 4 seconds for TCP listener to accept connections
                repeat(40) {
                    try {
                        Socket().use { s ->
                            s.connect(InetSocketAddress("127.0.0.1", port), 150)
                            serverReady.complete(port)
                            return@launch
                        }
                    } catch (_: Exception) {
                        Thread.sleep(100)
                    }
                }
                serverReady.complete(port)
            } catch (e: Exception) {
                serverReady.completeExceptionally(e)
            }
        }
    }

    /**
     * In private personal builds (src/privateFull/assets/private_seed.json, gitignored),
     * seeds personal API keys & defaults once on first launch into hardware-encrypted SecretVault.
     * Public GitHub builds do not contain this asset at all.
     */
    private fun applyOptionalPrivateSeedOnce() {
        val prefs = getSharedPreferences("hanser_seed_state", Context.MODE_PRIVATE)
        if (prefs.getBoolean("private_seed_v3_applied", false)) return
        val raw = try {
            assets.open("private_seed.json").bufferedReader(Charsets.UTF_8).use { it.readText() }
        } catch (_: Exception) {
            return
        }
        try {
            val obj = Gson().fromJson(raw, JsonObject::class.java) ?: return
            val secretUpdates = LinkedHashMap<String, String?>()
            listOf("nvidia_api_key", "deepseek_api_key", "fish_api_key", "gemini_api_key", "openai_api_key").forEach { keyName ->
                obj.get(keyName)?.asString?.trim()?.takeIf { it.isNotEmpty() }?.let { k ->
                    secretUpdates[keyName] = k
                }
            }
            if (secretUpdates.isNotEmpty()) {
                secretVault.setMany(secretUpdates)
            }
            val cfg = configStore.config
            obj.get("provider")?.asString?.trim()?.takeIf { it.isNotEmpty() }?.let { cfg.ai.provider = it }
            obj.get("nvidia_model")?.asString?.trim()?.takeIf { it.isNotEmpty() }?.let { cfg.ai.nvidia_model = it }
            obj.getAsJsonArray("nvidia_fallback_models")?.let { arr ->
                val list = arr.mapNotNull { it.asString?.trim()?.takeIf { s -> s.isNotEmpty() } }.toMutableList()
                if (list.isNotEmpty()) cfg.ai.nvidia_fallback_models = list
            }
            obj.get("fallback_enabled")?.takeIf { !it.isJsonNull }?.asBoolean?.let { cfg.ai.fallback_enabled = it }
            obj.getAsJsonArray("fallback_providers")?.let { arr ->
                val list = arr.mapNotNull { it.asString?.trim()?.takeIf { s -> s.isNotEmpty() } }.toMutableList()
                if (list.isNotEmpty()) cfg.ai.fallback_providers = list
            }
            obj.get("control_provider")?.asString?.trim()?.takeIf { it.isNotEmpty() }?.let { cfg.ai.control_provider = it }
            obj.get("control_fallback_enabled")?.takeIf { !it.isJsonNull }?.asBoolean?.let { cfg.ai.control_fallback_enabled = it }
            obj.getAsJsonArray("control_fallback_providers")?.let { arr ->
                val list = arr.mapNotNull { it.asString?.trim()?.takeIf { s -> s.isNotEmpty() } }.toMutableList()
                if (list.isNotEmpty()) cfg.ai.control_fallback_providers = list
            }
            obj.get("deepseek_model")?.asString?.trim()?.takeIf { it.isNotEmpty() }?.let { cfg.ai.deepseek_model = it }
            obj.get("tts_mode")?.asString?.trim()?.takeIf { it.isNotEmpty() }?.let {
                cfg.tts.enabled = true
                cfg.tts.mode = it
            }
            obj.get("fish_model")?.asString?.trim()?.takeIf { it.isNotEmpty() }?.let { cfg.tts.fish_model = it }
            obj.get("fish_reference_id")?.asString?.trim()?.takeIf { it.isNotEmpty() }?.let { cfg.tts.fish_reference_id = it }
            obj.get("prompt_text")?.asString?.trim()?.takeIf { it.isNotEmpty() }?.let { cfg.tts.prompt_text = it }
            cfg.system.onboarding_completed = true
            configStore.save(cfg)
            prefs.edit().putBoolean("private_seed_v1_applied", true).putBoolean("private_seed_v2_applied", true).putBoolean("private_seed_v3_applied", true).apply()
        } catch (_: Exception) {}
    }

    private fun findFreePort(preferred: Int): Int {
        for (p in preferred..(preferred + 25)) {
            try {
                ServerSocket(p).use { return p }
            } catch (_: Exception) {}
        }
        ServerSocket(0).use { return it.localPort }
    }
}
