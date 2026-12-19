package com.hanser.assistant

import android.app.Application
import com.hanser.assistant.data.AssetCatalog
import com.hanser.assistant.data.ConfigStore
import com.hanser.assistant.data.MemoryStore
import com.hanser.assistant.data.SecretVault
import com.hanser.assistant.net.AiService
import com.hanser.assistant.net.TtsService
import com.hanser.assistant.server.LocalApiServer
import java.net.ServerSocket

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

    var serverPort: Int = 18775
        private set
    var server: LocalApiServer? = null
        private set

    override fun onCreate() {
        super.onCreate()
        instance = this
        secretVault = SecretVault(this)
        configStore = ConfigStore(this)
        memoryStore = MemoryStore(this)
        assetCatalog = AssetCatalog(this)
        aiService = AiService(secretVault)
        ttsService = TtsService(secretVault, assetCatalog)

        serverPort = findFreePort(18775)
        server = LocalApiServer(this, this, serverPort).also { it.start() }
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
