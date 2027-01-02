package com.hanser.assistant.service

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import android.util.Base64
import android.util.Xml
import com.hanser.assistant.model.StagedImage
import org.xmlpull.v1.XmlPullParser
import java.io.ByteArrayInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.charset.Charset
import java.util.UUID
import java.util.zip.Inflater
import java.util.zip.ZipInputStream

data class StagedAttachment(
    val id: String,
    val name: String,
    val kind: String, // "image" | "document"
    val mimeType: String,
    val sizeBytes: Int,
    val summary: String,
    val thumbnailDataUrl: String? = null,
    val images: List<StagedImage> = emptyList(),
    val extractedText: String = ""
) {
    fun toPublicMap(): Map<String, Any?> = mapOf(
        "id" to id,
        "name" to name,
        "kind" to kind,
        "mime_type" to mimeType,
        "size_bytes" to sizeBytes,
        "kb" to maxOf(1, (sizeBytes + 512) / 1024),
        "summary" to summary,
        "thumbnail_data_url" to thumbnailDataUrl,
        "char_count" to extractedText.length
    )
}

data class AttachmentPromptBundle(
    val llmUserText: String,
    val memoryUserText: String,
    val extraImages: List<StagedImage>
)

object AttachmentParser {
    const val MAX_ATTACHMENTS = 8
    private const val MAX_FILE_BYTES = 18 * 1024 * 1024
    private const val MAX_DOC_CHARS_PER_FILE = 14000
    private const val MAX_DOC_CHARS_TOTAL = 32000

    private val IMAGE_EXTS = setOf("png", "jpg", "jpeg", "webp", "gif", "bmp")
    private val TEXT_EXTS = setOf(
        "txt", "md", "markdown", "csv", "tsv", "json", "jsonl", "xml", "yaml", "yml",
        "log", "ini", "cfg", "conf", "toml", "srt", "lrc", "vtt",
        "py", "js", "mjs", "ts", "tsx", "jsx", "kt", "kts", "java",
        "c", "cpp", "h", "hpp", "cs", "go", "rs", "rb", "php", "swift",
        "html", "htm", "css", "scss", "sql", "sh", "bat", "ps1"
    )

    fun parse(
        context: Context,
        filename: String,
        raw: ByteArray,
        contentType: String = "",
        maxImageWidth: Int = 1440,
        jpegQuality: Int = 84
    ): StagedAttachment {
        if (raw.isEmpty()) throw IllegalArgumentException("檔案「$filename」為空。")
        if (raw.size > MAX_FILE_BYTES) throw IllegalArgumentException("檔案「$filename」超過單檔上限 18 MB。")

        val safeName = filename.substringAfterLast('/').substringAfterLast('\\')
            .replace(Regex("[<>:\"/\\\\|?*\\x00-\\x1f]"), "_").trim().take(120)
            .ifBlank { "attachment" }
        val ext = safeName.substringAfterLast('.', "").lowercase()
        val mime = contentType.substringBefore(';').trim().lowercase()
        val id = UUID.randomUUID().toString().replace("-", "").take(12)

        if (mime.startsWith("image/") || ext in IMAGE_EXTS) {
            val staged = ImageUtils.decodeBytesToStaged(raw, maxImageWidth, jpegQuality)
            return StagedAttachment(
                id = id,
                name = if (ext.isNotEmpty()) safeName else "$safeName.jpg",
                kind = "image",
                mimeType = "image/jpeg",
                sizeBytes = raw.size,
                summary = "圖片 ${staged.width}×${staged.height}",
                thumbnailDataUrl = staged.thumbnailDataUrl,
                images = listOf(staged)
            )
        }

        if (ext == "pdf" || mime == "application/pdf") {
            val pdfImages = renderPdfPages(context, raw, maxPages = 3, maxWidth = 1280, quality = 80)
            val txt = extractPdfTextHeuristic(raw)
            val summary = if (pdfImages.isNotEmpty()) {
                "PDF · ${pdfImages.size} 頁" + if (txt.length >= 40) "（含文字）" else "（頁面視覺）"
            } else {
                "PDF · ${txt.length} 字"
            }
            return StagedAttachment(
                id = id,
                name = safeName,
                kind = "document",
                mimeType = "application/pdf",
                sizeBytes = raw.size,
                summary = summary,
                thumbnailDataUrl = pdfImages.firstOrNull()?.thumbnailDataUrl,
                images = pdfImages,
                extractedText = txt.take(MAX_DOC_CHARS_PER_FILE)
            )
        }

        var extracted = when {
            ext == "docx" -> extractOfficeXml(raw, setOf("word/document.xml", "word/header1.xml", "word/footer1.xml"))
            ext == "xlsx" -> extractXlsxText(raw)
            ext == "pptx" -> extractPptxText(raw)
            ext in TEXT_EXTS || mime.startsWith("text/") || mime in setOf("application/json", "application/xml", "application/javascript") ->
                decodeText(raw)
            else -> {
                val sample = raw.copyOfRange(0, minOf(raw.size, 4096))
                if (sample.none { it == 0.toByte() }) {
                    val cand = decodeText(raw)
                    val sampleStr = cand.take(2000)
                    val printable = sampleStr.count { !it.isISOControl() || it == '\n' || it == '\r' || it == '\t' }
                    if (sampleStr.isNotEmpty() && printable.toDouble() / sampleStr.length > 0.85) cand
                    else throw IllegalArgumentException("暫不支援此二進位格式：$safeName")
                } else {
                    throw IllegalArgumentException("暫不支援此二進位格式：$safeName")
                }
            }
        }

        var truncated = false
        if (extracted.length > MAX_DOC_CHARS_PER_FILE) {
            extracted = extracted.take(MAX_DOC_CHARS_PER_FILE) + "\n…（文檔內容過長，已自動節錄前段）"
            truncated = true
        }
        val label = ext.uppercase().ifEmpty { "FILE" }
        val summary = "$label · ${extracted.length} 字" + if (truncated) "（已節錄）" else ""
        return StagedAttachment(
            id = id,
            name = safeName,
            kind = "document",
            mimeType = mime.ifEmpty { "text/plain" },
            sizeBytes = raw.size,
            summary = summary,
            extractedText = extracted
        )
    }

    fun buildPromptAndMemory(userMessage: String, attachments: List<StagedAttachment>): AttachmentPromptBundle {
        if (attachments.isEmpty()) {
            return AttachmentPromptBundle(userMessage, userMessage, emptyList())
        }
        val extraImages = ArrayList<StagedImage>()
        val docBlocks = ArrayList<String>()
        val metaTags = ArrayList<String>()
        var usedChars = 0

        attachments.forEachIndexed { idx, att ->
            metaTags.add("${att.name}（${att.summary}）")
            if (att.images.isNotEmpty()) extraImages.addAll(att.images)
            if (att.kind == "document" && att.extractedText.isNotBlank()) {
                val rem = maxOf(0, MAX_DOC_CHARS_TOTAL - usedChars)
                if (rem > 200) {
                    val piece = if (att.extractedText.length > rem) {
                        att.extractedText.take(rem) + "\n…（總字數已達上限）"
                    } else att.extractedText
                    usedChars += piece.length
                    docBlocks.add("[附加文檔 ${idx + 1}：${att.name}（${att.summary}）]\n$piece\n[/附加文檔 ${idx + 1}]")
                }
            }
        }

        val baseQ = userMessage.trim().ifEmpty { "請幫我查看並說明這些附加的檔案或圖片內容。" }
        val llmParts = ArrayList<String>()
        llmParts.add(baseQ)
        if (docBlocks.isNotEmpty()) llmParts.add(docBlocks.joinToString("\n\n"))
        llmParts.add("（提示：以上為使用者本次附加的檔案／圖片；請直接回應重點。若內容對後續對話有參考價值，請在回覆尾端用 [remember:檔名與一句話重點摘要] 以簡潔文字記住大致內容即可。）")
        val memText = "$baseQ\n[已附加檔案：${metaTags.joinToString("、")}]"
        return AttachmentPromptBundle(llmParts.joinToString("\n\n"), memText, extraImages)
    }

    private fun decodeText(raw: ByteArray): String {
        val charsets = listOf(Charsets.UTF_8, Charset.forName("Big5"), Charset.forName("GB18030"), Charsets.ISO_8859_1)
        for (cs in charsets) {
            try {
                val s = String(raw, cs)
                if (!s.contains('\uFFFD')) return s.removePrefix("\uFEFF")
            } catch (_: Exception) {}
        }
        return String(raw, Charsets.UTF_8).removePrefix("\uFEFF")
    }

    private fun extractOfficeXml(raw: ByteArray, targets: Set<String>): String {
        val lines = ArrayList<String>()
        ZipInputStream(ByteArrayInputStream(raw)).use { zis ->
            var entry = zis.nextEntry
            while (entry != null) {
                if (entry.name in targets) {
                    val xmlBytes = zis.readBytes()
                    val parser = Xml.newPullParser()
                    parser.setInput(ByteArrayInputStream(xmlBytes), "UTF-8")
                    var ev = parser.eventType
                    val curPara = StringBuilder()
                    while (ev != XmlPullParser.END_DOCUMENT) {
                        if (ev == XmlPullParser.START_TAG && parser.name == "t") {
                            curPara.append(parser.nextText())
                        } else if (ev == XmlPullParser.END_TAG && parser.name == "p") {
                            if (curPara.isNotBlank()) {
                                lines.add(curPara.toString())
                                curPara.setLength(0)
                            }
                        }
                        ev = parser.next()
                    }
                    if (curPara.isNotBlank()) lines.add(curPara.toString())
                }
                entry = zis.nextEntry
            }
        }
        return lines.joinToString("\n").trim()
    }

    private fun extractXlsxText(raw: ByteArray): String {
        val shared = ArrayList<String>()
        val sheets = LinkedHashMap<String, ByteArray>()
        ZipInputStream(ByteArrayInputStream(raw)).use { zis ->
            var entry = zis.nextEntry
            while (entry != null) {
                when {
                    entry.name == "xl/sharedStrings.xml" -> {
                        val parser = Xml.newPullParser()
                        parser.setInput(ByteArrayInputStream(zis.readBytes()), "UTF-8")
                        var ev = parser.eventType
                        val cur = StringBuilder()
                        while (ev != XmlPullParser.END_DOCUMENT) {
                            if (ev == XmlPullParser.START_TAG && parser.name == "t") cur.append(parser.nextText())
                            else if (ev == XmlPullParser.END_TAG && parser.name == "si") {
                                shared.add(cur.toString())
                                cur.setLength(0)
                            }
                            ev = parser.next()
                        }
                    }
                    entry.name.startsWith("xl/worksheets/sheet") && entry.name.endsWith(".xml") -> {
                        sheets[entry.name] = zis.readBytes()
                    }
                }
                entry = zis.nextEntry
            }
        }
        val out = ArrayList<String>()
        sheets.entries.sortedBy { it.key }.take(6).forEachIndexed { idx, (_, bytes) ->
            val rows = ArrayList<String>()
            val parser = Xml.newPullParser()
            parser.setInput(ByteArrayInputStream(bytes), "UTF-8")
            var ev = parser.eventType
            val rowVals = ArrayList<String>()
            var cellType = ""
            while (ev != XmlPullParser.END_DOCUMENT && rows.size < 140) {
                when (ev) {
                    XmlPullParser.START_TAG -> when (parser.name) {
                        "row" -> rowVals.clear()
                        "c" -> cellType = parser.getAttributeValue(null, "t").orEmpty()
                        "v" -> {
                            val rawV = parser.nextText()
                            if (cellType == "s") {
                                val si = rawV.toIntOrNull()
                                rowVals.add(if (si != null && si in shared.indices) shared[si] else rawV)
                            } else {
                                rowVals.add(rawV)
                            }
                        }
                        "t" -> rowVals.add(parser.nextText())
                    }
                    XmlPullParser.END_TAG -> if (parser.name == "row" && rowVals.any { it.isNotBlank() }) {
                        rows.add(rowVals.joinToString("\t"))
                    }
                }
                ev = parser.next()
            }
            if (rows.isNotEmpty()) out.add("--- 工作表 ${idx + 1} ---\n" + rows.joinToString("\n"))
        }
        return out.joinToString("\n\n").trim()
    }

    private fun extractPptxText(raw: ByteArray): String {
        val slides = LinkedHashMap<Int, String>()
        ZipInputStream(ByteArrayInputStream(raw)).use { zis ->
            var entry = zis.nextEntry
            while (entry != null) {
                val m = Regex("^ppt/slides/slide(\\d+)\\.xml$").matchEntire(entry.name)
                if (m != null) {
                    val idx = m.groupValues[1].toIntOrNull() ?: 0
                    val texts = ArrayList<String>()
                    val parser = Xml.newPullParser()
                    parser.setInput(ByteArrayInputStream(zis.readBytes()), "UTF-8")
                    var ev = parser.eventType
                    while (ev != XmlPullParser.END_DOCUMENT) {
                        if (ev == XmlPullParser.START_TAG && parser.name == "t") {
                            val t = parser.nextText().trim()
                            if (t.isNotEmpty()) texts.add(t)
                        }
                        ev = parser.next()
                    }
                    if (texts.isNotEmpty()) slides[idx] = "[投影片 $idx]\n" + texts.joinToString("\n")
                }
                entry = zis.nextEntry
            }
        }
        return slides.entries.sortedBy { it.key }.take(30).joinToString("\n\n") { it.value }.trim()
    }

    private fun renderPdfPages(context: Context, raw: ByteArray, maxPages: Int, maxWidth: Int, quality: Int): List<StagedImage> {
        val tmp = File.createTempFile("hanser_pdf_", ".pdf", context.cacheDir)
        return try {
            tmp.writeBytes(raw)
            val pfd = ParcelFileDescriptor.open(tmp, ParcelFileDescriptor.MODE_READ_ONLY)
            pfd.use {
                PdfRenderer(it).use { renderer ->
                    val out = ArrayList<StagedImage>()
                    val count = minOf(renderer.pageCount, maxPages)
                    for (i in 0 until count) {
                        renderer.openPage(i).use { page ->
                            val scale = minOf(2.0f, maxWidth.toFloat() / maxOf(1, page.width))
                            val bw = maxOf(1, (page.width * scale).toInt())
                            val bh = maxOf(1, (page.height * scale).toInt())
                            val bmp = Bitmap.createBitmap(bw, bh, Bitmap.Config.ARGB_8888)
                            Canvas(bmp).drawColor(Color.WHITE)
                            page.render(bmp, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                            val baos = ByteArrayOutputStream()
                            bmp.compress(Bitmap.CompressFormat.JPEG, quality, baos)
                            val jpeg = baos.toByteArray()
                            val thumbW = minOf(140, bw)
                            val thumbH = maxOf(1, (bh.toFloat() * thumbW / bw).toInt())
                            val tbmp = Bitmap.createScaledBitmap(bmp, thumbW, thumbH, true)
                            val tbaos = ByteArrayOutputStream()
                            tbmp.compress(Bitmap.CompressFormat.JPEG, 68, tbaos)
                            tbmp.recycle()
                            bmp.recycle()
                            out.add(
                                StagedImage(
                                    id = UUID.randomUUID().toString().replace("-", "").take(10),
                                    jpegBytes = jpeg,
                                    base64 = Base64.encodeToString(jpeg, Base64.NO_WRAP),
                                    width = bw,
                                    height = bh,
                                    thumbnailDataUrl = "data:image/jpeg;base64," + Base64.encodeToString(tbaos.toByteArray(), Base64.NO_WRAP)
                                )
                            )
                        }
                    }
                    out
                }
            }
        } catch (_: Exception) {
            emptyList()
        } finally {
            tmp.delete()
        }
    }

    private fun extractPdfTextHeuristic(raw: ByteArray): String {
        val latin = String(raw, Charsets.ISO_8859_1)
        val chunks = ArrayList<String>()
        val streamRe = Regex("stream\\r?\\n([\\s\\S]*?)\\r?\\nendstream")
        for (m in streamRe.findAll(latin)) {
            val rawBytes = m.groupValues[1].toByteArray(Charsets.ISO_8859_1)
            val data = try {
                val inf = Inflater()
                inf.setInput(rawBytes)
                val out = ByteArrayOutputStream()
                val buf = ByteArray(4096)
                while (!inf.finished()) {
                    val n = inf.inflate(buf)
                    if (n <= 0) break
                    out.write(buf, 0, n)
                }
                inf.end()
                if (out.size() > 0) out.toByteArray() else rawBytes
            } catch (_: Exception) {
                rawBytes
            }
            val text = String(data, Charsets.UTF_8)
            if (!text.contains("Tj") && !text.contains("TJ")) continue
            Regex("\\(([^()\\\\]*(?:\\\\.[^()\\\\]*)*)\\)\\s*Tj").findAll(text).forEach { tm ->
                val s = tm.groupValues[1].replace("\\(", "(").replace("\\)", ")").replace("\\\\", "\\").trim()
                if (s.isNotEmpty()) chunks.add(s)
            }
        }
        val joined = chunks.joinToString(" ").replace(Regex("\\s+"), " ").trim()
        val printable = joined.count { !it.isISOControl() || it == '\n' || it == '\t' }
        return if (joined.length >= 20 && printable.toDouble() / joined.length > 0.85) joined else ""
    }
}
