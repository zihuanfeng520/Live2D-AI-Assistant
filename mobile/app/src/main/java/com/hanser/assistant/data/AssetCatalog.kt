package com.hanser.assistant.data

import android.content.Context
import com.google.gson.GsonBuilder
import com.hanser.assistant.model.CharacterCard
import com.hanser.assistant.model.CharacterVoiceProfile
import com.hanser.assistant.model.DEFAULT_HANSER_BG
import com.hanser.assistant.model.DEFAULT_HANSER_STYLE
import com.hanser.assistant.model.PersonaProfile
import com.hanser.assistant.model.SILVER_WOLF_BG
import com.hanser.assistant.model.SILVER_WOLF_STYLE
import java.io.ByteArrayInputStream
import java.io.File
import java.io.InputStream
import java.util.zip.ZipInputStream

/**
 * Unified Asset, Multi-Character Card & Dance Manager reading seamlessly from both:
 * 1. Bundled APK assets (assets/assets/{pmx,action,idle_voices,voice})
 * 2. User-imported external files in filesDir/custom/{pmx,dance,characters}
 */
class AssetCatalog(private val context: Context) {

    private val gson = GsonBuilder().setPrettyPrinting().create()
    private val customRoot = File(context.filesDir, "custom").apply { mkdirs() }
    private val cardsDir = File(context.filesDir, "characters").apply { mkdirs() }
    private val danceDir = File(customRoot, "dance").apply { mkdirs() }
    private val customPmxDir = File(customRoot, "pmx").apply { mkdirs() }

    private val pmxDisplayNames = mapOf(
        "hanserdress" to "Hanser 小禮服（新版）",
        "hansernormal" to "Hanser 常服",
        "hansertan" to "Hanser 偵探服",
        "hansermaid" to "Hanser 女僕裝",
        "hansergufeng" to "Hanser 古風裝",
        "hanserblack" to "Hanser 黑禮服",
        "wolf" to "銀狼 (Silver Wolf)",
        "wolf999" to "銀狼 LV.999 (Silver Wolf)"
    )

    private val audioExts = setOf(".mp3", ".wav", ".ogg", ".m4a", ".flac")
    private val allowedAssetExts = setOf(
        ".pmx", ".vrm", ".glb", ".gltf", ".bin", ".webp",
        ".vmd", ".png", ".jpg", ".jpeg", ".bmp", ".tga", ".spa", ".sph",
        ".wav", ".mp3", ".ogg", ".m4a", ".flac"
    )

    private fun sanitizeId(raw: String): String =
        raw.trim().replace(Regex("[^a-zA-Z0-9_\\-\\u4e00-\\u9fff]+"), "_").trim('_').lowercase().take(48)
            .ifBlank { "custom" }

    /** Resolves an asset path under /assets/{category}/{relPath} from user files first, then APK assets. */
    fun openAssetStream(category: String, relPath: String): Pair<InputStream, Long>? {
        if (category !in setOf("pmx", "action", "idle_voices", "voice", "dance", "characters", "scenes")) return null
        val norm = relPath.replace("\\", "/").trimStart('/')
        if (norm.isEmpty() || norm.split("/").any { it == ".." || it.isEmpty() }) return null
        val ext = "." + norm.substringAfterLast('.', "").lowercase()
        if (ext !in allowedAssetExts) return null

        // 1. User-imported custom assets
        val userFile = File(File(customRoot, category), norm).canonicalFile
        val userBase = File(customRoot, category).canonicalFile
        if (userFile.path.startsWith(userBase.path) && userFile.isFile) {
            return userFile.inputStream() to userFile.length()
        }

        // 2. Bundled APK assets under assets/assets/<category>/<norm>
        val apkPath = "assets/$category/$norm"
        return try {
            val afd = context.assets.openFd(apkPath)
            val len = afd.length
            afd.close()
            context.assets.open(apkPath) to len
        } catch (_: Exception) {
            try {
                val bytes = context.assets.open(apkPath).use { it.readBytes() }
                ByteArrayInputStream(bytes) to bytes.size.toLong()
            } catch (_: Exception) {
                null
            }
        }
    }

    fun readRefAudioBytes(refPath: String): Pair<String, ByteArray>? {
        val clean = refPath.replace("\\", "/").trimStart('/').ifBlank { "voice/ref.wav" }
        val parts = clean.split("/", limit = 2)
        if (parts.size == 2) {
            openAssetStream(parts[0], parts[1])?.let { (stream, _) ->
                return File(clean).name to stream.use { it.readBytes() }
            }
        }
        return openAssetStream("voice", "ref.wav")?.let { (stream, _) ->
            "ref.wav" to stream.use { it.readBytes() }
        }
    }

    fun discoverPmxModels(): List<Map<String, Any>> {
        val models = LinkedHashMap<String, Map<String, Any>>()

        // Bundled APK PMX folders
        val bundledDirs = context.assets.list("assets/pmx") ?: emptyArray()
        for (folder in bundledDirs.sorted()) {
            val files = context.assets.list("assets/pmx/$folder") ?: continue
            val pmxFiles = files.filter { it.lowercase().endsWith(".pmx") }.sorted()
            if (pmxFiles.isEmpty()) continue
            val primary = pmxFiles.firstOrNull {
                val stem = it.substringBeforeLast('.').lowercase()
                stem in setOf("hanser", "hanser_ver1.0", "wolf")
            } ?: pmxFiles.first()
            models[folder] = mapOf(
                "id" to folder,
                "name" to (pmxDisplayNames[folder] ?: folder),
                "url" to "/assets/pmx/$folder/$primary",
                "file" to primary,
                "size_label" to "內建最佳化",
                "installed" to true,
                "protected" to true
            )
        }

        // User-imported custom PMX / VRM / GLB folders
        customPmxDir.listFiles()?.filter { it.isDirectory }?.sortedBy { it.name }?.forEach { folder ->
            val files = folder.listFiles()?.filter { it.isFile }.orEmpty()
            val primary = files.firstOrNull { it.extension.equals("pmx", true) }
                ?: files.firstOrNull { it.extension.equals("vrm", true) }
                ?: files.firstOrNull { it.extension.equals("glb", true) || it.extension.equals("gltf", true) }
                ?: return@forEach
            val sz = folder.walkTopDown().filter { it.isFile }.sumOf { it.length() }
            models[folder.name] = mapOf(
                "id" to folder.name,
                "name" to (pmxDisplayNames[folder.name] ?: folder.name),
                "url" to "/assets/pmx/${folder.name}/${primary.name}",
                "file" to primary.name,
                "format" to primary.extension.lowercase(),
                "size_label" to fmtSize(sz),
                "installed" to true,
                "protected" to false
            )
        }
        // Always provide built-in original copyright-free 3D starter avatar when no bundled PMX exists
        if (models.isEmpty()) {
            models["starter_lumi"] = mapOf(
                "id" to "starter_lumi",
                "name" to "Lumi（內建原創 3D 模擬角色・可匯入自訂 PMX）",
                "url" to "builtin://starter_lumi",
                "file" to "starter_lumi",
                "size_label" to "內建原創",
                "installed" to true,
                "protected" to true
            )
        }
        return models.values.toList()
    }

    fun discoverVmdMotions(): List<Map<String, Any>> {
        val labels = mapOf(
            "idle" to "一般／待機", "happy" to "開心大笑", "excited" to "元氣加油",
            "shy" to "害羞", "confident" to "自信", "impatient" to "不耐煩",
            "thinking" to "思考", "stretching" to "伸展", "surprised" to "驚訝",
            "wave" to "揮手問好", "cheer" to "雙手歡呼", "bow" to "禮貌鞠躬",
            "sad" to "難過安慰", "eureka" to "靈光一閃", "proud" to "自豪挺胸",
            "curious" to "好奇張望", "sleepy" to "犯睏想睡", "hand_raise" to "舉手回應",
            "present" to "展示／說明", "guard" to "害羞交手", "hair_flip" to "撩頭髮"
        )
        val files = context.assets.list("assets/action") ?: emptyArray()
        return files.filter { it.lowercase().endsWith(".vmd") }.sorted().map { name ->
            val stem = name.substringBeforeLast('.')
            mapOf(
                "id" to stem,
                "label" to (labels[stem] ?: stem),
                "url" to "/assets/action/$name",
                "size_label" to "內建"
            )
        }
    }

    fun discoverIdleVoicesForCard(card: CharacterCard?): List<Map<String, Any>> {
        val relDir = card?.voice?.idle_voices_dir?.trim()?.replace("\\", "/")?.trim('/') ?: "idle_voices"
        if (relDir.isEmpty()) return emptyList()
        val out = ArrayList<Map<String, Any>>()

        // Check user directory first
        val userDir = File(customRoot, relDir)
        if (userDir.isDirectory) {
            val parts = relDir.split("/", limit = 2)
            val cat = parts[0]
            val sub = if (parts.size > 1) "${parts[1]}/" else ""
            userDir.listFiles()?.filter { it.isFile && ".${it.extension.lowercase()}" in audioExts }?.sortedBy { it.name }?.forEach { f ->
                out.add(mapOf("id" to f.nameWithoutExtension, "text" to f.nameWithoutExtension, "filename" to f.name, "url" to "/assets/$cat/$sub${f.name}"))
            }
            if (out.isNotEmpty()) return out
        }

        // Check bundled APK assets
        val apkList = context.assets.list("assets/$relDir") ?: emptyArray()
        for (name in apkList.sorted()) {
            val ext = "." + name.substringAfterLast('.', "").lowercase()
            if (ext in audioExts) {
                val stem = name.substringBeforeLast('.')
                out.add(mapOf("id" to stem, "text" to stem, "filename" to name, "url" to "/assets/$relDir/$name"))
            }
        }
        return out
    }

    // -----------------------------------------------------------------------
    // Multi-Character Cards
    // -----------------------------------------------------------------------
    private fun defaultBuiltinCards(): LinkedHashMap<String, CharacterCard> {
        val pmxIds = discoverPmxModels().map { it["id"].toString() }
        val map = LinkedHashMap<String, CharacterCard>()

        val hanserOutfits = listOf(
            "hanserdress", "hansernormal", "hansertan", "hansermaid", "hansergufeng", "hanserblack"
        ).filter { it in pmxIds }.toMutableList()
        if (hanserOutfits.isEmpty() && pmxIds.isNotEmpty()) hanserOutfits.add(pmxIds.first())
        val isStarterOnly = hanserOutfits.firstOrNull() == "starter_lumi"
        map["hanser"] = CharacterCard(
            id = "hanser",
            name = if (isStarterOnly) "Lumi (模擬角色)" else "Hanser",
            tagline = if (isStarterOnly) {
                "內建原創防侵權 3D 模擬角色・可隨時於設定匯入自訂 .pmx/.zip 模型"
            } else {
                "活潑可愛、微傲嬌又暖心的虛擬歌手隨身夥伴"
            },
            model_id = hanserOutfits.firstOrNull() ?: "starter_lumi",
            outfit_ids = hanserOutfits,
            persona = PersonaProfile(
                name = if (isStarterOnly) "Lumi" else "Hanser",
                user_nickname = "毛怪",
                background = DEFAULT_HANSER_BG,
                speaking_style = DEFAULT_HANSER_STYLE
            ),
            voice = CharacterVoiceProfile(
                ref_audio_path = "voice/ref.wav",
                prompt_text = "大家好，我是你們最喜歡的 Hanser 喔！",
                prompt_lang = "zh",
                fish_reference_id = "4effce4b5d4e48d19d4ef2414629dd46",
                idle_voices_dir = "idle_voices"
            ),
            builtin = true
        )

        val wolfOutfits = listOf("wolf999", "wolf").filter { it in pmxIds }.toMutableList()
        if (wolfOutfits.isNotEmpty()) {
            map["silver_wolf"] = CharacterCard(
                id = "silver_wolf",
                name = "銀狼 (Silver Wolf)",
                tagline = "星核獵手天才駭客・陪打手遊與吐槽的毒舌搭檔",
                model_id = wolfOutfits.first(),
                outfit_ids = wolfOutfits,
                persona = PersonaProfile(
                    name = "銀狼",
                    user_nickname = "開拓者",
                    background = SILVER_WOLF_BG,
                    speaking_style = SILVER_WOLF_STYLE,
                    extra_instructions = "看到使用者在打手遊或看影片時，用遊戲老手與駭客視角吐槽或給建議；偶爾吹一下自己的通關紀錄。"
                ),
                voice = CharacterVoiceProfile(prompt_text = "這局我來帶飛，別拖後腿喔。", prompt_lang = "zh"),
                builtin = true
            )
        }

        val grouped = (hanserOutfits + wolfOutfits).toSet()
        for (mid in pmxIds) {
            if (mid in grouped) continue
            val cid = sanitizeId(mid)
            if (cid in map) continue
            map[cid] = CharacterCard(
                id = cid,
                name = mid,
                tagline = "匯入的自訂 PMX 角色卡",
                model_id = mid,
                outfit_ids = mutableListOf(mid),
                persona = PersonaProfile(
                    name = mid,
                    user_nickname = "你",
                    background = "你是常駐在手機上的 3D 角色夥伴「$mid」，親切自然地陪伴使用者。",
                    speaking_style = "使用自然親切的繁體中文，語氣生動簡潔（1~3 句），適合語音朗讀。"
                ),
                voice = CharacterVoiceProfile(prompt_text = "你好呀，我是 $mid！", prompt_lang = "zh"),
                builtin = false
            )
        }
        return map
    }

    fun listCards(): List<CharacterCard> {
        val merged = defaultBuiltinCards()
        cardsDir.listFiles()?.filter { it.isFile && it.extension == "json" }?.forEach { f ->
            try {
                val saved = gson.fromJson(f.readText(Charsets.UTF_8), CharacterCard::class.java)
                if (saved != null) {
                    merged[saved.id]?.outfit_ids?.forEach { oid ->
                        if (oid !in saved.outfit_ids) saved.outfit_ids.add(oid)
                    }
                    merged[saved.id] = saved
                }
            } catch (_: Exception) {}
        }
        val order = mapOf("hanser" to 0, "silver_wolf" to 1)
        return merged.values.sortedWith(compareBy({ order[it.id] ?: 10 }, { it.name.lowercase() }))
    }

    fun getCard(id: String): CharacterCard? = listCards().firstOrNull { it.id == id }

    fun saveCard(card: CharacterCard): CharacterCard {
        card.id = sanitizeId(card.id)
        if (card.model_id.isNotBlank() && card.model_id !in card.outfit_ids) {
            card.outfit_ids.add(0, card.model_id)
        }
        val f = File(cardsDir, "${card.id}.json")
        val tmp = File(cardsDir, "${card.id}.json.tmp")
        tmp.writeText(gson.toJson(card), Charsets.UTF_8)
        if (f.exists()) f.delete()
        tmp.renameTo(f)
        return card
    }

    fun importSingleModel(rawBytes: ByteArray, fileName: String): Map<String, Any> {
        val ext = "." + fileName.substringAfterLast('.', "").lowercase()
        require(ext in setOf(".vrm", ".glb", ".gltf")) { "僅支援 .vrm / .glb / .gltf 單檔角色模型。" }
        val safeName = sanitizeId(fileName.substringBeforeLast('.'))
        val dest = File(customPmxDir, safeName).canonicalFile
        val base = customPmxDir.canonicalFile
        require(dest.path.startsWith(base.path)) { "無效的模型名稱" }
        dest.mkdirs()
        File(dest, "$safeName$ext").writeBytes(rawBytes)
        return mapOf("model_id" to safeName, "extracted_files" to 1, "message" to "已匯入 ${ext.uppercase().drop(1)} 3D 模型：$safeName")
    }

    fun importPmxZip(zipBytes: ByteArray, fileName: String): Map<String, Any> {
        val safeName = sanitizeId(fileName.substringBeforeLast('.'))
        val dest = File(customPmxDir, safeName).canonicalFile
        val base = customPmxDir.canonicalFile
        require(dest.path.startsWith(base.path)) { "無效的模型名稱" }

        val allowed = setOf(".pmx", ".vrm", ".glb", ".gltf", ".bin", ".webp", ".png", ".jpg", ".jpeg", ".bmp", ".tga", ".spa", ".sph", ".txt")
        val entries = ArrayList<Pair<String, ByteArray>>()
        ZipInputStream(ByteArrayInputStream(zipBytes)).use { zis ->
            var entry = zis.nextEntry
            while (entry != null) {
                if (!entry.isDirectory) {
                    val name = entry.name.replace("\\", "/")
                    val ext = "." + name.substringAfterLast('.', "").lowercase()
                    if (ext in allowed && !name.split("/").any { it == ".." }) {
                        entries.add(name to zis.readBytes())
                    }
                }
                zis.closeEntry()
                entry = zis.nextEntry
            }
        }
        require(entries.any {
            val l = it.first.lowercase()
            l.endsWith(".pmx") || l.endsWith(".vrm") || l.endsWith(".glb") || l.endsWith(".gltf")
        }) { "壓縮檔內找不到任何 .pmx / .vrm / .glb / .gltf 模型檔案。" }

        val topDirs = entries.mapNotNull {
            val p = it.first.split("/")
            if (p.size > 1) p[0] else null
        }.toSet()
        val stripPrefix = if (topDirs.size == 1) "${topDirs.first()}/" else null

        dest.mkdirs()
        var count = 0
        for ((rawName, data) in entries) {
            val rel = if (stripPrefix != null && rawName.startsWith(stripPrefix)) rawName.removePrefix(stripPrefix) else rawName
            val out = File(dest, rel).canonicalFile
            if (!out.path.startsWith(dest.path)) continue
            out.parentFile?.mkdirs()
            out.writeBytes(data)
            count++
        }
        return mapOf("model_id" to safeName, "extracted_files" to count, "message" to "已匯入 PMX 模型：$safeName（共 $count 個檔案）")
    }

    // -----------------------------------------------------------------------
    // Desktop/Mobile VMD Dance Library
    // -----------------------------------------------------------------------
    fun listDances(): List<Map<String, Any?>> {
        val out = ArrayList<Map<String, Any?>>()
        danceDir.listFiles()?.filter { it.isDirectory }?.sortedBy { it.name }?.forEach { folder ->
            val vmd = folder.listFiles()?.firstOrNull { it.isFile && it.extension.equals("vmd", true) } ?: return@forEach
            val audio = folder.listFiles()?.firstOrNull { it.isFile && ".${it.extension.lowercase()}" in audioExts }
            val sz = vmd.length() + (audio?.length() ?: 0L)
            out.add(
                mapOf(
                    "id" to folder.name,
                    "name" to folder.name,
                    "type" to "vmd",
                    "vmd_url" to "/assets/dance/${folder.name}/${vmd.name}",
                    "vmd_file" to vmd.name,
                    "audio_url" to if (audio != null) "/assets/dance/${folder.name}/${audio.name}" else null,
                    "audio_file" to audio?.name,
                    "size_label" to fmtSize(sz),
                    "removable" to true
                )
            )
        }
        out.add(
            mapOf(
                "id" to "builtin_showcase",
                "name" to "內建元氣小連舞（無需額外檔案）",
                "type" to "routine",
                "sequence" to listOf("confident", "hair_flip", "present", "shy"),
                "vmd_url" to null,
                "audio_url" to null,
                "size_label" to "內建",
                "removable" to false
            )
        )
        return out
    }

    fun importDanceFiles(files: List<Pair<String, ByteArray>>, danceName: String? = null): Map<String, Any?> {
        val vmd = files.firstOrNull { it.first.lowercase().endsWith(".vmd") }
            ?: throw IllegalArgumentException("請至少選取一個 .vmd 舞蹈動作檔（可同時選取 .mp3/.wav 配樂）。")
        val audio = files.firstOrNull { "." + it.first.substringAfterLast('.', "").lowercase() in audioExts }
        val id = sanitizeId(danceName?.takeIf { it.isNotBlank() } ?: vmd.first.substringBeforeLast('.'))
        val dest = File(danceDir, id).apply { mkdirs() }
        val vmdFile = File(dest, "$id.vmd")
        vmdFile.writeBytes(vmd.second)
        var audioName: String? = null
        if (audio != null) {
            val ext = audio.first.substringAfterLast('.', "mp3").lowercase()
            val aFile = File(dest, "$id.$ext")
            aFile.writeBytes(audio.second)
            audioName = aFile.name
        }
        return mapOf(
            "id" to id,
            "name" to id,
            "vmd_file" to vmdFile.name,
            "audio_file" to audioName,
            "message" to if (audioName != null) "已匯入舞蹈「$id」（含配樂 $audioName）！" else "已匯入舞蹈「$id」！"
        )
    }

    fun deleteDance(danceId: String): Boolean {
        if (danceId == "builtin_showcase") throw IllegalArgumentException("內建連舞不可移除。")
        val dir = File(danceDir, sanitizeId(danceId))
        return if (dir.isDirectory) dir.deleteRecursively() else false
    }

    private fun fmtSize(bytes: Long): String = when {
        bytes < 1024 * 1024 -> "${maxOf(1, bytes / 1024)} KB"
        else -> String.format("%.1f MB", bytes / (1024.0 * 1024.0))
    }
}
