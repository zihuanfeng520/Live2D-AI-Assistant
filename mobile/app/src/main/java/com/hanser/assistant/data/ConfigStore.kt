package com.hanser.assistant.data

import android.content.Context
import com.google.gson.Gson
import com.google.gson.GsonBuilder
import com.google.gson.JsonElement
import com.google.gson.JsonObject
import com.hanser.assistant.model.AppConfig
import java.io.File

class ConfigStore(context: Context) {

    private val file = File(context.filesDir, "settings.json")
    private val bakFile = File(context.filesDir, "settings.json.bak")
    private val gson: Gson = GsonBuilder().setPrettyPrinting().create()

    @Volatile
    var config: AppConfig = load()
        private set

    @Synchronized
    private fun load(): AppConfig {
        if (!file.isFile) {
            val def = AppConfig()
            save(def)
            return def
        }
        return try {
            val loaded = gson.fromJson(file.readText(Charsets.UTF_8), AppConfig::class.java) ?: AppConfig()
            @Suppress("SENSELESS_COMPARISON")
            if (loaded.device_control == null) {
                loaded.device_control = com.hanser.assistant.model.DeviceControlConfig()
            }
            var changed = migrateLegacyAiModels(loaded)
            val inferred = inferEdition(loaded)
            if (loaded.edition != inferred) {
                loaded.edition = inferred
                changed = true
            }
            if (changed) {
                save(loaded)
            }
            loaded
        } catch (_: Exception) {
            val def = AppConfig()
            save(def)
            def
        }
    }

    @Synchronized
    fun save(cfg: AppConfig = config): AppConfig {
        config = cfg
        file.parentFile?.mkdirs()
        val json = gson.toJson(cfg)
        val tmp = File(file.parentFile, "settings.json.tmp")
        tmp.writeText(json, Charsets.UTF_8)
        if (file.isFile) {
            try { file.copyTo(bakFile, overwrite = true) } catch (_: Exception) {}
        }
        if (file.exists()) file.delete()
        tmp.renameTo(file)
        return config
    }

    @Synchronized
    fun updateFromJsonPatch(patchJson: String): AppConfig {
        val currentTree = gson.toJsonTree(config).asJsonObject
        val patchObj = gson.fromJson(patchJson, JsonObject::class.java) ?: JsonObject()
        deepMerge(currentTree, patchObj)
        val merged = gson.fromJson(currentTree, AppConfig::class.java) ?: AppConfig()
        if (merged.character.idle_voice_max_interval < merged.character.idle_voice_min_interval) {
            merged.character.idle_voice_max_interval = merged.character.idle_voice_min_interval + 15
        }
        merged.edition = inferEdition(merged)
        return save(merged)
    }

    private fun inferEdition(cfg: AppConfig): String {
        val ttsOff = !cfg.tts.enabled || cfg.tts.mode == "off"
        val sttOn = cfg.stt.enabled
        return when {
            ttsOff -> if (!sttOn) "desktop-text" else "custom"
            cfg.tts.mode in listOf("fish_audio", "siliconflow", "minimax") -> if (sttOn) "cloud-voice" else "custom"
            cfg.tts.mode in listOf("remote_first", "remote_only") -> if (sttOn) "remote-voice" else "custom"
            else -> "custom"
        }
    }

    @Synchronized
    fun applyEdition(edition: String): AppConfig {
        val cur = gson.fromJson(gson.toJson(config), AppConfig::class.java)
        cur.edition = edition
        when (edition) {
            "desktop-text" -> {
                cur.stt.enabled = false
                cur.tts.enabled = false
                cur.tts.mode = "off"
            }
            "cloud-voice" -> {
                cur.stt.enabled = true
                cur.stt.engine = "android_native"
                cur.tts.enabled = true
                if (cur.tts.mode !in listOf("fish_audio", "siliconflow", "minimax")) {
                    cur.tts.mode = "fish_audio"
                }
            }
            "remote-voice" -> {
                cur.stt.enabled = true
                cur.stt.engine = "android_native"
                cur.tts.enabled = true
                cur.tts.mode = "remote_only"
            }
        }
        return save(cur)
    }

    @Synchronized
    fun reload(): AppConfig {
        config = load()
        return config
    }

    private fun migrateLegacyAiModels(cfg: AppConfig): Boolean {
        var changed = false
        val dsMap = mapOf(
            "deepseek-chat" to "deepseek-flash",
            "deepseek-reasoner" to "deepseek-v4-pro"
        )
        val oaiMap = mapOf(
            "gpt-4o" to "gpt-6-luna",
            "gpt-4o-mini" to "gpt-6-luna",
            "gpt-4.1" to "gpt-6-luna",
            "gpt-4.1-mini" to "gpt-6-luna"
        )
        val gemMap = mapOf(
            "gemini-2.0-flash" to "gemini-3.8-flash",
            "gemini-2.5-flash" to "gemini-3.8-flash"
        )
        dsMap[cfg.ai.deepseek_model.trim().lowercase()]?.let {
            cfg.ai.deepseek_model = it
            changed = true
        }
        oaiMap[cfg.ai.openai_model.trim().lowercase()]?.let {
            cfg.ai.openai_model = it
            changed = true
        }
        gemMap[cfg.ai.gemini_model.trim().lowercase()]?.let {
            cfg.ai.gemini_model = it
            changed = true
        }
        if (cfg.tts.prompt_text.trim() == "大家好，我是你們最喜歡的 Hanser 喔！") {
            cfg.tts.prompt_text = "就我一個人，怎麼?你想一起來?"
            changed = true
        }
        return changed
    }

    private fun deepMerge(dst: JsonObject, src: JsonObject) {
        for ((k, v) in src.entrySet()) {
            val existing: JsonElement? = dst.get(k)
            if (v.isJsonObject && existing != null && existing.isJsonObject) {
                deepMerge(existing.asJsonObject, v.asJsonObject)
            } else {
                dst.add(k, v)
            }
        }
    }
}
