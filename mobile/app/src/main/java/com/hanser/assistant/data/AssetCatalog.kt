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
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.InputStream
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.charset.Charset
import java.nio.charset.CodingErrorAction
import java.text.Normalizer
import java.util.zip.Inflater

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
    private val customLive2dDir = File(customRoot, "live2d").apply { mkdirs() }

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
        ".moc3", ".moc", ".mtn", ".json",
        ".vmd", ".png", ".jpg", ".jpeg", ".bmp", ".tga", ".spa", ".sph",
        ".wav", ".mp3", ".ogg", ".m4a", ".flac"
    )

    private fun sanitizeId(raw: String): String {
        val nfc = Normalizer.normalize(raw.trim(), Normalizer.Form.NFC)
        val cleaned = nfc.replace(Regex("[<>:\"/\\\\|?*\\x00-\\x1f\\s]+"), "_")
            .replace(Regex("_+"), "_")
            .trim('.', '_', ' ')
            .take(64)
        return if (cleaned.isBlank() || cleaned == "." || cleaned == "..") "custom" else cleaned
    }

    private fun encodeAssetUrl(category: String, relPath: String): String {
        val encoded = relPath.replace("\\", "/")
            .split("/")
            .filter { it.isNotEmpty() }
            .joinToString("/") { URLEncoder.encode(it, "UTF-8").replace("+", "%20") }
        return "/assets/$category/$encoded"
    }

    private fun findLive2dModel3(folder: File): File? {
        val v3 = folder.walkTopDown()
            .filter { it.isFile && it.name.lowercase().endsWith(".model3.json") }
            .sortedWith(compareBy({ it.relativeTo(folder).path.count { c -> c == File.separatorChar } }, { it.name.lowercase() }))
            .firstOrNull()
        if (v3 != null) return v3
        val hasMoc = folder.walkTopDown().any { it.isFile && it.extension.equals("moc", true) }
        if (hasMoc) {
            val cands = folder.walkTopDown()
                .filter { it.isFile && (it.name.equals("model.json", true) || it.name.lowercase().endsWith(".model.json")) }
                .sortedWith(compareBy({ it.relativeTo(folder).path.count { c -> c == File.separatorChar } }, { it.name.lowercase() }))
            for (f in cands) {
                try {
                    val txt = f.readText(Charsets.UTF_8)
                    if (txt.contains(".moc", ignoreCase = true)) return f
                } catch (_: Exception) {}
            }
        }
        return null
    }

    /** Resolves an asset path under /assets/{category}/{relPath} from user files first, then APK assets. */
    fun openAssetStream(category: String, relPath: String): Pair<InputStream, Long>? {
        if (category !in setOf("pmx", "live2d", "action", "idle_voices", "voice", "dance", "characters", "scenes")) return null
        val norm = Normalizer.normalize(relPath, Normalizer.Form.NFC).replace("\\", "/").trimStart('/')
        if (norm.isEmpty() || norm.split("/").any { it == ".." || it.isEmpty() }) return null
        val ext = "." + norm.substringAfterLast('.', "").lowercase()
        if (ext !in allowedAssetExts) return null

        // 1. User-imported custom assets (with NFC/NFD fallback)
        val userBase = File(customRoot, category).canonicalFile
        val userFile = File(userBase, norm).canonicalFile
        if (userFile.path.startsWith(userBase.path) && userFile.isFile) {
            return userFile.inputStream() to userFile.length()
        }
        val nfdFile = File(userBase, Normalizer.normalize(norm, Normalizer.Form.NFD)).canonicalFile
        if (nfdFile.path.startsWith(userBase.path) && nfdFile.isFile) {
            return nfdFile.inputStream() to nfdFile.length()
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

        // User-imported custom PMX / VRM / GLB / Live2D folders under custom/pmx
        customPmxDir.listFiles()?.filter { it.isDirectory }?.sortedBy { it.name }?.forEach { folder ->
            val files = folder.listFiles()?.filter { it.isFile }.orEmpty()
            val primary3d = files.firstOrNull { it.extension.equals("pmx", true) }
                ?: files.firstOrNull { it.extension.equals("vrm", true) }
                ?: files.firstOrNull { it.extension.equals("glb", true) || it.extension.equals("gltf", true) }
            val primaryL2d = if (primary3d == null) findLive2dModel3(folder) else null
            val primary = primary3d ?: primaryL2d ?: return@forEach
            val isL2d = primaryL2d != null
            val sz = folder.walkTopDown().filter { it.isFile }.sumOf { it.length() }
            val relPosix = primary.relativeTo(customPmxDir).path.replace("\\", "/")
            models[folder.name] = mapOf(
                "id" to folder.name,
                "name" to (pmxDisplayNames[folder.name] ?: if (isL2d) "${folder.name} (Live2D)" else folder.name),
                "url" to encodeAssetUrl("pmx", relPosix),
                "file" to primary.name,
                "format" to if (isL2d) "live2d" else primary.extension.lowercase(),
                "size_label" to fmtSize(sz),
                "installed" to true,
                "protected" to false
            )
        }

        // User-imported Live2D models under custom/live2d
        customLive2dDir.listFiles()?.filter { it.isDirectory }?.sortedBy { it.name }?.forEach { folder ->
            val model3 = findLive2dModel3(folder) ?: return@forEach
            val mid = if (models.containsKey(folder.name)) "l2d_${folder.name}" else folder.name
            val sz = folder.walkTopDown().filter { it.isFile }.sumOf { it.length() }
            val relPosix = model3.relativeTo(customLive2dDir).path.replace("\\", "/")
            models[mid] = mapOf(
                "id" to mid,
                "name" to "${folder.name} (Live2D)",
                "url" to encodeAssetUrl("live2d", relPosix),
                "file" to model3.name,
                "format" to "live2d",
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
                prompt_text = "就我一個人，怎麼?你想一起來?",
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
            val isL2d = File(customLive2dDir, mid).isDirectory ||
                (File(customPmxDir, mid).isDirectory && findLive2dModel3(File(customPmxDir, mid)) != null)
            map[cid] = CharacterCard(
                id = cid,
                name = mid,
                tagline = if (isL2d) "匯入的 Live2D 角色卡" else "匯入的自訂角色卡",
                model_id = mid,
                outfit_ids = mutableListOf(mid),
                persona = PersonaProfile(
                    name = mid,
                    user_nickname = "你",
                    background = "你是常駐在手機上的 ${if (isL2d) "Live2D" else "3D"} 角色夥伴「$mid」，親切自然地陪伴使用者。",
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

    private fun scoreDecodedFilename(raw: ByteArray, enc: String, text: String): Int {
        var score = 0
        var nonAscii = 0
        var cjkCount = 0
        var kanaCount = 0
        var hangulCount = 0
        for (ch in text) {
            val cp = ch.code
            if (ch == '\uFFFD' || cp < 0x20) return -1_000_000
            if (cp <= 0x7E) {
                score += 1
                continue
            }
            nonAscii++
            when {
                cp in 0x3041..0x30FA || cp == 0x30FC -> { kanaCount++; score += 10 }
                cp in 0xAC00..0xD7A3 -> { hangulCount++; score += 7 }
                cp in 0x4E00..0x9FFF -> { cjkCount++; score += 5 }
                cp in 0x00C0..0x024F || cp in 0x0400..0x04FF -> score += 4
                cp in 0x3000..0x303F || cp in 0xFF01..0xFF5E -> score += 2
                else -> score -= 10
            }
        }
        if (nonAscii == 0) return score
        when (enc) {
            "GB18030" -> {
                var i = 0; var lv1 = 0; var other = 0
                while (i < raw.size) {
                    val b = raw[i].toInt() and 0xFF
                    if (b < 0x80) i++
                    else if (i + 1 < raw.size) {
                        val b2 = raw[i + 1].toInt() and 0xFF
                        if (b in 0xB0..0xD7 && b2 in 0xA1..0xFE) lv1++ else other++
                        i += 2
                    } else i++
                }
                score += lv1 * 6 - other * 4
            }
            "Big5" -> {
                var i = 0; var lv1 = 0; var lv2 = 0
                while (i < raw.size) {
                    val b = raw[i].toInt() and 0xFF
                    if (b < 0x80) i++
                    else if (i + 1 < raw.size) {
                        val code = (b shl 8) or (raw[i + 1].toInt() and 0xFF)
                        if (code in 0xA440..0xC67E) lv1++ else lv2++
                        i += 2
                    } else i++
                }
                score += lv1 * 5 - lv2 * 5
            }
            "Shift_JIS" -> score += if (kanaCount > 0) kanaCount * 6 else -6
            "EUC-KR" -> score += when {
                cjkCount > 0 && hangulCount > 0 -> -(cjkCount * 12 + hangulCount * 4)
                hangulCount > 0 -> hangulCount * 6
                else -> -10
            }
            "windows-1252" -> {
                var highPairs = 0
                for (j in 0 until raw.size - 1) {
                    if ((raw[j].toInt() and 0xFF) >= 0x80 && (raw[j + 1].toInt() and 0xFF) >= 0x80) highPairs++
                }
                score -= highPairs * 8
            }
        }
        return score
    }

    private fun decodeZipRawFilename(raw: ByteArray, isUtf8Flag: Boolean): String {
        fun tryStrict(charsetName: String): String? = try {
            val dec = Charset.forName(charsetName).newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
            dec.decode(ByteBuffer.wrap(raw)).toString()
        } catch (_: Exception) {
            null
        }
        if (isUtf8Flag) {
            tryStrict("UTF-8")?.let { return Normalizer.normalize(it, Normalizer.Form.NFC) }
        }
        tryStrict("UTF-8")?.let { return Normalizer.normalize(it, Normalizer.Form.NFC) }

        var best = String(raw, Charsets.UTF_8)
        var bestScore = Int.MIN_VALUE
        for (enc in listOf("GB18030", "Big5", "Shift_JIS", "EUC-KR", "windows-1252")) {
            val cand = tryStrict(enc) ?: continue
            val sc = scoreDecodedFilename(raw, enc, cand)
            if (sc > bestScore) {
                bestScore = sc
                best = cand
            }
        }
        return Normalizer.normalize(best, Normalizer.Form.NFC)
    }

    /** Pure-Kotlin ZIP reader parsing Central Directory raw filename bytes with full i18n encoding support. */
    private fun extractZipEntriesI18n(zipBytes: ByteArray): List<Pair<String, ByteArray>> {
        val len = zipBytes.size
        var eocdOffset = -1
        val minOff = maxOf(0, len - 65557)
        for (i in (len - 22) downTo minOff) {
            if (zipBytes[i] == 0x50.toByte() && zipBytes[i + 1] == 0x4B.toByte() &&
                zipBytes[i + 2] == 0x05.toByte() && zipBytes[i + 3] == 0x06.toByte()
            ) {
                eocdOffset = i
                break
            }
        }
        require(eocdOffset >= 0) { "無法解析 ZIP 壓縮檔（找不到中央目錄標記）。" }

        val bb = ByteBuffer.wrap(zipBytes).order(ByteOrder.LITTLE_ENDIAN)
        val totalEntries = bb.getShort(eocdOffset + 10).toInt() and 0xFFFF
        val cdOffset = bb.getInt(eocdOffset + 16).toLong() and 0xFFFFFFFFL
        require(cdOffset < len) { "ZIP 檔案結構損壞或超出支援大小。" }

        val out = ArrayList<Pair<String, ByteArray>>()
        var cursor = cdOffset.toInt()
        for (idx in 0 until totalEntries) {
            if (cursor + 46 > len || bb.getInt(cursor) != 0x02014B50) break
            val flags = bb.getShort(cursor + 8).toInt() and 0xFFFF
            val method = bb.getShort(cursor + 10).toInt() and 0xFFFF
            val compSize = bb.getInt(cursor + 20)
            val nameLen = bb.getShort(cursor + 28).toInt() and 0xFFFF
            val extraLen = bb.getShort(cursor + 30).toInt() and 0xFFFF
            val commentLen = bb.getShort(cursor + 32).toInt() and 0xFFFF
            val localOff = bb.getInt(cursor + 42)

            val nameBytes = zipBytes.copyOfRange(cursor + 46, minOf(len, cursor + 46 + nameLen))
            cursor += 46 + nameLen + extraLen + commentLen

            val rawPath = decodeZipRawFilename(nameBytes, (flags and 0x0800) != 0)
                .replace("\\", "/")
                .trimStart('/')
            if (rawPath.isEmpty() || rawPath.endsWith("/") || rawPath.startsWith("__MACOSX/") || "/._" in rawPath) {
                continue
            }
            if (rawPath.split("/").any { it == ".." || it.contains(":") }) continue
            if (localOff < 0 || localOff + 30 > len || bb.getInt(localOff) != 0x04034B50) continue

            val lNameLen = bb.getShort(localOff + 26).toInt() and 0xFFFF
            val lExtraLen = bb.getShort(localOff + 28).toInt() and 0xFFFF
            val dataStart = localOff + 30 + lNameLen + lExtraLen
            val dataEnd = dataStart + compSize
            if (compSize < 0 || dataEnd > len) continue

            val payload = when (method) {
                0 -> zipBytes.copyOfRange(dataStart, dataEnd)
                8 -> {
                    val inf = Inflater(true)
                    try {
                        inf.setInput(zipBytes, dataStart, compSize)
                        val baos = ByteArrayOutputStream()
                        val buf = ByteArray(8192)
                        while (!inf.finished()) {
                            val n = inf.inflate(buf)
                            if (n > 0) baos.write(buf, 0, n)
                            else if (inf.needsInput() || inf.needsDictionary()) break
                        }
                        baos.toByteArray()
                    } finally {
                        inf.end()
                    }
                }
                else -> continue
            }
            out.add(rawPath to payload)
        }
        return out
    }

    fun importPmxZip(zipBytes: ByteArray, fileName: String): Map<String, Any> {
        val safeName = sanitizeId(fileName.substringBeforeLast('.'))
        val allEntries = extractZipEntriesI18n(zipBytes)

        val hasLive2d = allEntries.any {
            val l = it.first.lowercase()
            l.endsWith(".model3.json") || l.endsWith(".moc")
        }
        val has3d = allEntries.any {
            val l = it.first.lowercase()
            l.endsWith(".pmx") || l.endsWith(".vrm") || l.endsWith(".glb") || l.endsWith(".gltf")
        }
        require(hasLive2d || has3d) { "壓縮檔內找不到任何 .pmx / .vrm / .glb / .gltf 或 Live2D (.model3.json / .moc) 模型檔案。" }

        val isLive2d = hasLive2d && !has3d
        val allowed = if (isLive2d) {
            setOf(".moc3", ".moc", ".mtn", ".json", ".png", ".jpg", ".jpeg", ".webp", ".bmp", ".txt", ".wav", ".mp3", ".ogg")
        } else {
            setOf(".pmx", ".vrm", ".glb", ".gltf", ".bin", ".webp", ".png", ".jpg", ".jpeg", ".bmp", ".tga", ".spa", ".sph", ".txt")
        }
        val entries = allEntries.filter { (name, _) ->
            val ext = "." + name.substringAfterLast('.', "").lowercase()
            ext in allowed
        }

        val targetRoot = if (isLive2d) customLive2dDir else customPmxDir
        val dest = File(targetRoot, safeName).canonicalFile
        val base = targetRoot.canonicalFile
        require(dest.path.startsWith(base.path)) { "無效的模型名稱" }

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
        val kindLabel = if (isLive2d) "Live2D" else "3D"
        return mapOf(
            "model_id" to safeName,
            "format" to if (isLive2d) "live2d" else "3d",
            "extracted_files" to count,
            "message" to "已匯入 $kindLabel 模型：$safeName（共 $count 個檔案）"
        )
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
