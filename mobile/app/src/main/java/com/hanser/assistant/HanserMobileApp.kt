package com.hanser.assistant

import android.app.Application
import com.hanser.assistant.data.AssetCatalog
import com.hanser.assistant.data.ConfigStore
import com.hanser.assistant.data.MemoryStore
import com.hanser.assistant.data.SecretVault
import com.hanser.assistant.net.AiService
import com.hanser.assistant.net.TtsService
import com.hanser.assistant.server.LocalApiServer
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
        aiService = AiService(secretVault)
        ttsService = TtsService(secretVault, assetCatalog)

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

    private fun findFreePort(preferred: Int): Int {
        for (p in preferred..(preferred + 25)) {
            try {
                ServerSocket(p).use { return p }
            } catch (_: Exception) {}
        }
        ServerSocket(0).use { return it.localPort }
    }
}
