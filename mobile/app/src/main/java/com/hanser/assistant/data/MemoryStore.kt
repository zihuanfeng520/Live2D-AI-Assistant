package com.hanser.assistant.data

import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import com.google.gson.Gson
import com.google.gson.GsonBuilder
import com.hanser.assistant.model.ChatMessage
import com.hanser.assistant.model.JournalEntry
import com.hanser.assistant.model.MemoryFact
import com.hanser.assistant.model.MemoryStoreData
import com.hanser.assistant.model.PersonaProfile
import com.hanser.assistant.model.todayDate
import java.io.File

private val CJK_SPAN_RE = Regex("[\\u3400-\\u9fff]+")
private val WORD_RE = Regex("[a-zA-Z0-9_]+")

fun tokenizeForFts(text: String): String {
    val raw = text.trim().lowercase()
    if (raw.isEmpty()) return ""
    val tokens = ArrayList<String>()
    WORD_RE.findAll(raw).forEach { m ->
        if (m.value.length >= 2) tokens.add(m.value)
    }
    CJK_SPAN_RE.findAll(raw).forEach { m ->
        val span = m.value
        if (span.length == 1) {
            tokens.add(span)
        } else {
            for (i in 0 until span.length - 1) {
                tokens.add(span.substring(i, i + 2))
            }
            if (span.length <= 4) tokens.add(span)
        }
    }
    return tokens.joinToString(" ")
}

/**
 * Native Android SQLite FTS5 (API 30+) -> FTS4 (API 26-29) -> Safe Kotlin fallback search index.
 * Guarantees 100% crash-free operation across Android 8.0 through Android 16+.
 */
private class MemoryFtsHelper(context: Context) :
    SQLiteOpenHelper(context, "memory_index.db", null, 1) {

    var ftsMode: String = "none" // "fts5" | "fts4" | "none"

    override fun onCreate(db: SQLiteDatabase) {
        ensureTable(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        db.execSQL("DROP TABLE IF EXISTS memory_fts")
        ensureTable(db)
    }

    fun ensureTable(db: SQLiteDatabase) {
        if (ftsMode != "none") return
        try {
            db.execSQL(
                """
                CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts5(
                    item_id UNINDEXED,
                    kind UNINDEXED,
                    category UNINDEXED,
                    created_at UNINDEXED,
                    raw_text UNINDEXED,
                    tokens
                )
                """.trimIndent()
            )
            ftsMode = "fts5"
            return
        } catch (_: Exception) {
        }
        try {
            db.execSQL(
                """
                CREATE VIRTUAL TABLE IF NOT EXISTS memory_fts USING fts4(
                    item_id, kind, category, created_at, raw_text, tokens
                )
                """.trimIndent()
            )
            ftsMode = "fts4"
        } catch (_: Exception) {
            ftsMode = "none"
        }
    }

    fun rebuild(store: MemoryStoreData) {
        try {
            val db = writableDatabase
            ensureTable(db)
            if (ftsMode == "none") return
            db.beginTransaction()
            try {
                db.execSQL("DELETE FROM memory_fts")
                val stmt = db.compileStatement(
                    "INSERT INTO memory_fts (item_id, kind, category, created_at, raw_text, tokens) VALUES (?, ?, ?, ?, ?, ?)"
                )
                fun insertRow(id: String, kind: String, cat: String, ts: String, raw: String) {
                    stmt.clearBindings()
                    stmt.bindString(1, id)
                    stmt.bindString(2, kind)
                    stmt.bindString(3, cat)
                    stmt.bindString(4, ts)
                    stmt.bindString(5, raw)
                    stmt.bindString(6, tokenizeForFts(raw))
                    stmt.executeInsert()
                }
                for (f in store.long_term_facts) insertRow(f.id, "fact", f.category, f.created_at, f.content)
                for (s in store.summaries) insertRow(s.id, "summary", s.category, s.created_at, s.content)
                for (j in store.journals) insertRow(j.id, "journal", j.date, j.created_at, "${j.title} ${j.content}")
                db.setTransactionSuccessful()
            } finally {
                db.endTransaction()
            }
        } catch (_: Exception) {
        }
    }

    fun search(query: String, kinds: List<String>? = null, limit: Int = 12): List<Map<String, Any>> {
        val toks = tokenizeForFts(query).split(" ").filter { it.isNotBlank() }.distinct().take(18)
        if (toks.isEmpty()) return emptyList()
        return try {
            val db = readableDatabase
            ensureTable(db)
            if (ftsMode == "none") return emptyList()
            val matchExpr = toks.joinToString(" OR ") { "\"$it\"" }
            val out = ArrayList<Map<String, Any>>()
            val sql = if (ftsMode == "fts5") {
                if (!kinds.isNullOrEmpty()) {
                    val ph = kinds.joinToString(",") { "?" }
                    "SELECT item_id, kind, category, created_at, raw_text, bm25(memory_fts) FROM memory_fts WHERE memory_fts MATCH ? AND kind IN ($ph) ORDER BY bm25(memory_fts) ASC LIMIT ?"
                } else {
                    "SELECT item_id, kind, category, created_at, raw_text, bm25(memory_fts) FROM memory_fts WHERE memory_fts MATCH ? ORDER BY bm25(memory_fts) ASC LIMIT ?"
                }
            } else {
                if (!kinds.isNullOrEmpty()) {
                    val ph = kinds.joinToString(",") { "?" }
                    "SELECT item_id, kind, category, created_at, raw_text, -1.0 FROM memory_fts WHERE tokens MATCH ? AND kind IN ($ph) LIMIT ?"
                } else {
                    "SELECT item_id, kind, category, created_at, raw_text, -1.0 FROM memory_fts WHERE tokens MATCH ? LIMIT ?"
                }
            }
            val args = ArrayList<String>()
            args.add(matchExpr)
            kinds?.forEach { args.add(it) }
            args.add(limit.toString())

            db.rawQuery(sql, args.toTypedArray()).use { c ->
                while (c.moveToNext()) {
                    out.add(
                        mapOf(
                            "id" to c.getString(0),
                            "kind" to c.getString(1),
                            "category" to c.getString(2),
                            "created_at" to c.getString(3),
                            "content" to c.getString(4),
                            "score" to kotlin.math.abs(c.getDouble(5))
                        )
                    )
                }
            }
            out
        } catch (_: Exception) {
            emptyList()
        }
    }
}

class MemoryStore(context: Context) {

    private val file = File(context.filesDir, "memory.json")
    private val bakFile = File(context.filesDir, "memory.json.bak")
    private val gson: Gson = GsonBuilder().setPrettyPrinting().create()
    private val fts = MemoryFtsHelper(context)

    @Volatile
    var data: MemoryStoreData = load()
        private set

    init {
        fts.rebuild(data)
    }

    @Synchronized
    private fun load(): MemoryStoreData {
        if (!file.isFile) {
            val fresh = MemoryStoreData()
            save(fresh)
            return fresh
        }
        return try {
            gson.fromJson(file.readText(Charsets.UTF_8), MemoryStoreData::class.java) ?: MemoryStoreData()
        } catch (_: Exception) {
            try {
                if (bakFile.isFile) {
                    val rec = gson.fromJson(bakFile.readText(Charsets.UTF_8), MemoryStoreData::class.java)
                    if (rec != null) {
                        save(rec)
                        return rec
                    }
                }
            } catch (_: Exception) {}
            MemoryStoreData()
        }
    }

    @Synchronized
    fun save(store: MemoryStoreData = data) {
        data = store
        file.parentFile?.mkdirs()
        val tmp = File(file.parentFile, "memory.json.tmp")
        tmp.writeText(gson.toJson(store), Charsets.UTF_8)
        if (file.isFile) {
            try { file.copyTo(bakFile, overwrite = true) } catch (_: Exception) {}
        }
        if (file.exists()) file.delete()
        tmp.renameTo(file)
        fts.rebuild(store)
    }

    @Synchronized
    fun updatePersona(patch: Map<String, String?>): PersonaProfile {
        val p = data.persona
        patch["name"]?.let { p.name = it }
        patch["user_nickname"]?.let { p.user_nickname = it }
        patch["background"]?.let { p.background = it }
        patch["speaking_style"]?.let { p.speaking_style = it }
        patch["extra_instructions"]?.let { p.extra_instructions = it }
        save()
        return p
    }

    @Synchronized
    fun setPersona(persona: PersonaProfile): PersonaProfile {
        data.persona = persona.copy()
        save()
        return data.persona
    }

    @Synchronized
    fun addMessage(role: String, content: String, emotion: String = "neutral", hasScreenshot: Boolean = false): ChatMessage {
        val msg = ChatMessage(role = role, content = content, emotion = emotion, has_screenshot = hasScreenshot)
        data.short_term.add(msg)
        save()
        return msg
    }

    @Synchronized
    fun getRecentMessages(maxTurns: Int = 16): List<ChatMessage> {
        val limit = maxOf(2, maxTurns * 2)
        return data.short_term.takeLast(limit)
    }

    @Synchronized
    fun clearShortTerm() {
        data.short_term.clear()
        save()
    }

    @Synchronized
    fun addFact(content: String, category: String = "fact"): MemoryFact {
        val cleaned = content.trim()
        data.long_term_facts.firstOrNull { it.content.trim() == cleaned }?.let { return it }
        val fact = MemoryFact(category = category, content = cleaned)
        data.long_term_facts.add(fact)
        save()
        return fact
    }

    @Synchronized
    fun deleteFact(factId: String): Boolean {
        val r1 = data.long_term_facts.removeAll { it.id == factId }
        val r2 = data.summaries.removeAll { it.id == factId }
        if (r1 || r2) {
            save()
            return true
        }
        return false
    }

    @Synchronized
    fun addJournal(
        title: String,
        content: String,
        mood: String,
        characterId: String,
        characterName: String
    ): JournalEntry {
        val day = todayDate()
        val entry = JournalEntry(
            date = day,
            character_id = characterId,
            character_name = characterName,
            title = title.ifBlank { "$day 的陪伴日記" },
            mood = mood.ifBlank { "neutral" },
            content = content.trim()
        )
        data.journals.removeAll { it.date == day && it.character_id == characterId }
        data.journals.add(0, entry)
        if (data.journals.size > 90) {
            data.journals = data.journals.take(90).toMutableList()
        }
        save()
        return entry
    }

    @Synchronized
    fun deleteJournal(journalId: String): Boolean {
        val removed = data.journals.removeAll { it.id == journalId }
        if (removed) save()
        return removed
    }

    @Synchronized
    fun clearAll() {
        data.short_term.clear()
        data.long_term_facts.clear()
        data.summaries.clear()
        data.journals.clear()
        save()
    }

    @Synchronized
    fun applyCompaction(summaryText: String, newFacts: List<String>, keepRecent: Int = 12): MemoryFact {
        val summary = MemoryFact(category = "summary", content = summaryText.trim())
        data.summaries.add(summary)
        if (data.summaries.size > 20) {
            data.summaries = data.summaries.takeLast(20).toMutableList()
        }
        newFacts.map { it.trim() }.filter { it.isNotEmpty() }.forEach { addFact(it, "user_info") }
        if (data.short_term.size > keepRecent) {
            data.short_term = data.short_term.takeLast(keepRecent).toMutableList()
        }
        save()
        return summary
    }

    fun searchMemories(query: String, kinds: List<String>? = null, limit: Int = 12): List<Map<String, Any>> {
        val q = query.trim()
        if (q.isEmpty()) return emptyList()
        val ftsHits = fts.search(q, kinds, limit)
        if (ftsHits.isNotEmpty()) return ftsHits

        val qLow = q.lowercase()
        val allow = kinds?.toSet() ?: setOf("fact", "summary", "journal")
        val out = ArrayList<Map<String, Any>>()
        if ("fact" in allow) {
            data.long_term_facts.asReversed().forEach { f ->
                if (f.content.lowercase().contains(qLow)) {
                    out.add(mapOf("id" to f.id, "kind" to "fact", "category" to f.category, "created_at" to f.created_at, "content" to f.content, "score" to 1.0))
                }
            }
        }
        if ("summary" in allow) {
            data.summaries.asReversed().forEach { s ->
                if (s.content.lowercase().contains(qLow)) {
                    out.add(mapOf("id" to s.id, "kind" to "summary", "category" to s.category, "created_at" to s.created_at, "content" to s.content, "score" to 1.0))
                }
            }
        }
        if ("journal" in allow) {
            data.journals.forEach { j ->
                val comb = "${j.title} ${j.content}"
                if (comb.lowercase().contains(qLow)) {
                    out.add(mapOf("id" to j.id, "kind" to "journal", "category" to j.date, "created_at" to j.created_at, "content" to comb, "score" to 1.0))
                }
            }
        }
        return out.take(limit)
    }

    fun retrieveRelevantFacts(query: String, limit: Int = 12): List<MemoryFact> {
        val all = data.long_term_facts
        if (all.isEmpty()) return emptyList()
        if (all.size <= limit || query.isBlank()) return all.takeLast(limit)

        val byId = all.associateBy { it.id }
        val hits = searchMemories(query, listOf("fact"), maxOf(4, limit - 3))
        val picked = ArrayList<MemoryFact>()
        val seen = HashSet<String>()
        for (h in hits) {
            val id = h["id"] as? String ?: continue
            val fact = byId[id] ?: continue
            if (seen.add(id)) picked.add(fact)
        }
        for (f in all.asReversed()) {
            if (picked.size >= limit) break
            if (seen.add(f.id)) picked.add(f)
        }
        return picked.take(limit)
    }

    fun buildSystemPrompt(
        enableLongTerm: Boolean = true,
        query: String = "",
        maxFacts: Int = 12,
        availableDances: List<Map<String, Any?>> = emptyList(),
        uiLanguage: String = "zh-TW"
    ): String {
        val p = data.persona
        val parts = ArrayList<String>()
        parts.add("你的名字是「${p.name}」。你稱呼使用者為「${p.user_nickname}」。")
        parts.add("【角色背景】\n${p.background}")
        parts.add("【說話風格】\n${p.speaking_style}")
        if (p.extra_instructions.isNotBlank()) {
            parts.add("【互動準則】\n${p.extra_instructions}")
        }
        if (enableLongTerm) {
            val facts = retrieveRelevantFacts(query, maxFacts)
            if (facts.isNotEmpty()) {
                parts.add("【長期記憶（與目前話題最相關的使用者資訊）】\n" + facts.joinToString("\n") { "- (${it.category}) ${it.content}" })
            }
            if (data.summaries.isNotEmpty()) {
                parts.add("【過往對話壓縮摘要】\n" + data.summaries.takeLast(4).joinToString("\n") { "- ${it.content}" })
            }
            if (data.journals.isNotEmpty()) {
                parts.add("【近期角色日記】\n" + data.journals.take(2).joinToString("\n") { "- [${it.date}] ${it.title}：${it.content.take(120)}" })
            }
        }
        val danceHint = if (availableDances.isNotEmpty()) {
            val names = availableDances.take(8).joinToString(", ") { "${it["id"]}(${it["name"]})" }
            "3. 若使用者要求你跳舞或表演一段舞步，可在回覆結尾加上 [dance:舞蹈ID]（可用：$names；或寫 [dance:random]）。沒被要求跳舞就不要加。\n"
        } else ""
        val endNum = if (danceHint.isNotEmpty()) "4" else "3"
        val langReplyHint = when (uiLanguage) {
            "zh-CN" -> "标签之外请一律使用自然口语的简体中文输出角色对话内容，适合语音朗读。"
            "ja" -> "タグ以外はキャラクターらしい自然な日本語の話し言葉で返答してください。"
            "en" -> "Outside of tags, reply naturally in conversational English in character."
            else -> "標籤之外只輸出角色自然說出的繁體中文對話內容，適合語音朗讀。"
        }
        parts.add(
            "【情緒、記憶與動作標記格式（務必遵守）】\n" +
                "1. 每次回覆最開頭請加上一個情緒標籤，從以下動作情緒中選擇最適合的一種：\n" +
                "   [emotion:neutral] 一般/待機 | [emotion:happy] 開心大笑 | [emotion:excited] 興奮加油 | [emotion:wave] 揮手問好道別 | [emotion:cheer] 雙手歡呼 | [emotion:bow] 禮貌鞠躬感謝 | [emotion:shy] 害羞臉紅\n" +
                "   [emotion:confident] 自信得意 | [emotion:proud] 自豪挺胸 | [emotion:impatient] 不耐煩吐槽 | [emotion:thinking] 思考分析 | [emotion:eureka] 靈光一閃 | [emotion:curious] 好奇張望 | [emotion:surprised] 驚訝\n" +
                "   [emotion:sad] 難過安慰 | [emotion:stretching] 伸展放鬆 | [emotion:sleepy] 犯睏想睡 | [emotion:hand_raise] 舉手回應 | [emotion:present] 展示說明 | [emotion:guard] 害羞防備 | [emotion:hair_flip] 撩頭髮\n" +
                "2. 若使用者提到值得長期記住的重要個人資訊，可在結尾加 [remember:簡短記憶內容]（沒有就不要加）。\n" +
                danceHint +
                "$endNum. $langReplyHint"
        )
        return parts.joinToString("\n\n")
    }
}
