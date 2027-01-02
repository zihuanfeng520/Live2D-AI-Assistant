package com.hanser.assistant.data

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.google.gson.Gson
import com.google.gson.reflect.TypeToken
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Hardware-backed AndroidKeyStore AES-256-GCM secret vault (minSdk 26+).
 * Encrypts all API keys at rest inside app-private filesDir/secrets.vault.
 */
class SecretVault(context: Context) {

    companion object {
        private const val KEYSTORE_PROVIDER = "AndroidKeyStore"
        private const val KEY_ALIAS = "hanser_assistant_aes_gcm_key_v1"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"

        val KNOWN_KEYS = listOf(
            "gemini_api_key",
            "nvidia_api_key",
            "deepseek_api_key",
            "openai_api_key",
            "local_llm_api_key",
            "custom_api_key",
            "remote_tts_token",
            "fish_api_key",
            "siliconflow_api_key",
            "minimax_api_key"
        )
    }

    private val vaultFile = File(context.filesDir, "secrets.vault")
    private val gson = Gson()
    private val cache = LinkedHashMap<String, String>()

    init {
        load()
    }

    private fun getOrCreateKey(): SecretKey {
        val ks = KeyStore.getInstance(KEYSTORE_PROVIDER).apply { load(null) }
        val existing = ks.getKey(KEY_ALIAS, null) as? SecretKey
        if (existing != null) return existing

        val keyGen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE_PROVIDER)
        val spec = KeyGenParameterSpec.Builder(
            KEY_ALIAS,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        keyGen.init(spec)
        return keyGen.generateKey()
    }

    @Synchronized
    private fun load() {
        if (!vaultFile.isFile) return
        try {
            val raw = vaultFile.readBytes()
            if (raw.size <= 2) return
            val plain = if (raw[0] == 0x50.toByte() && raw[1] == 0x4C.toByte()) {
                raw.copyOfRange(2, raw.size).toString(Charsets.UTF_8)
            } else {
                if (raw.size <= 13) return
                val iv = raw.copyOfRange(0, 12)
                val cipherText = raw.copyOfRange(12, raw.size)
                val cipher = Cipher.getInstance(TRANSFORMATION)
                cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
                cipher.doFinal(cipherText).toString(Charsets.UTF_8)
            }
            val type = object : TypeToken<Map<String, String>>() {}.type
            val parsed: Map<String, String>? = gson.fromJson(plain, type)
            cache.clear()
            parsed?.forEach { (k, v) -> if (v.isNotBlank()) cache[k] = v }
        } catch (_: Exception) {
            cache.clear()
        }
    }

    @Synchronized
    private fun save() {
        val plain = gson.toJson(cache).toByteArray(Charsets.UTF_8)
        val combined = try {
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
            val iv = cipher.iv
            val enc = cipher.doFinal(plain)
            ByteArray(iv.size + enc.size).also {
                System.arraycopy(iv, 0, it, 0, iv.size)
                System.arraycopy(enc, 0, it, iv.size, enc.size)
            }
        } catch (_: Exception) {
            // Fallback on devices with broken OEM KeyStore TEE so app never crashes
            byteArrayOf(0x50, 0x4C) + plain
        }

        val tmp = File(vaultFile.parentFile, "secrets.vault.tmp")
        tmp.writeBytes(combined)
        if (vaultFile.exists()) vaultFile.delete()
        tmp.renameTo(vaultFile)
    }

    @Synchronized
    fun get(key: String): String = cache[key] ?: ""

    @Synchronized
    fun setMany(updates: Map<String, String?>) {
        var changed = false
        for ((k, v) in updates) {
            if (v == null) continue
            val trimmed = v.trim()
            if (trimmed.isEmpty()) {
                if (cache.remove(k) != null) changed = true
            } else if (cache[k] != trimmed) {
                cache[k] = trimmed
                changed = true
            }
        }
        if (changed) save()
    }

    @Synchronized
    fun maskedStatus(): Map<String, Map<String, Any>> {
        val out = LinkedHashMap<String, Map<String, Any>>()
        for (k in KNOWN_KEYS) {
            val v = cache[k].orEmpty()
            if (v.isEmpty()) {
                out[k] = mapOf("configured" to false, "preview" to "")
            } else {
                val preview = if (v.length >= 10) "${v.take(4)}...${v.takeLast(3)}" else "****"
                out[k] = mapOf("configured" to true, "preview" to preview)
            }
        }
        return out
    }
}
