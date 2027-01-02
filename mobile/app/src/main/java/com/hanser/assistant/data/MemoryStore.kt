package com.hanser.assistant.data

import android.content.ContentValues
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
 * SQLite-primary memory database (memory.db, WAL mode) with single-row incremental
 * FTS5 (Android 11+) / FTS4 (Android 8–10) / Kotlin fallback indexing.
 * Zero full-table rebuilds on normal writes; scales cleanly to 100,000+ rows.
 */
private class MemoryDbHelper(context: Context) :
    SQLiteOpenHelper(context, "memory.db", null, 1) {

    @Volatile
    var ftsMode: String = "none" // "fts5" | "fts4" | "none"

    override fun onConfigure(db: SQLiteDatabase) {
        super.onConfigure(db)
        try {
            db.enableWriteAheadLogging()
        } catch (_: Exception) {
        }
    }

    override fun onCreate(db: SQLiteDatabase) {
        ensureSchema(db)
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
        ensureSchema(db)
    }

    fun ensureSchema(db: SQLiteDatabase) {
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS persona (
                id INTEGER PRIMARY KEY CHECK (id = 1),
                name TEXT NOT NULL,
                user_nickname TEXT NOT NULL,
                background TEXT NOT NULL,
                speaking_style TEXT NOT NULL,
                extra_instructions TEXT NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS short_term (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                id TEXT UNIQUE NOT NULL,
                role TEXT NOT NULL,
                content TEXT NOT NULL,
                emotion TEXT NOT NULL DEFAULT 'neutral',
                has_screenshot INTEGER NOT NULL DEFAULT 0,
                timestamp TEXT NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS long_term_facts (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                id TEXT UNIQUE NOT NULL,
                category TEXT NOT NULL DEFAULT 'fact',
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS summaries (
                seq INTEGER PRIMARY KEY AUTOINCREMENT,
                id TEXT UNIQUE NOT NULL,
                category TEXT NOT NULL DEFAULT 'summary',
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL(
            """
            CREATE TABLE IF NOT EXISTS journals (
                id TEXT PRIMARY KEY,
                date TEXT NOT NULL,
                character_id TEXT NOT NULL,
                character_name TEXT NOT NULL,
                title TEXT NOT NULL,
                mood TEXT NOT NULL DEFAULT 'neutral',
                content TEXT NOT NULL,
                created_at TEXT NOT NULL
            )
            """.trimIndent()
        )
        db.execSQL("CREATE INDEX IF NOT EXISTS idx_journals_date ON journals(date DESC, created_at DESC)")

        if (ftsMode == "none") {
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
            } catch (_: Exception) {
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
        }
    }

    fun ftsUpsert(db: SQLiteDatabase, itemId: String, kind: String, category: String, createdAt: String, rawText: String) {
        if (ftsMode == "none") return
        try {
            db.delete("memory_fts", "item_id = ? AND kind = ?", arrayOf(itemId, kind))
            val cv = ContentValues().apply {
                put("item_id", itemId)
                put("kind", kind)
                put("category", category)
                put("created_at", createdAt)
                put("raw_text", rawText)
                put("tokens", tokenizeForFts(rawText))
            }
            db.insert("memory_fts", null, cv)
        } catch (_: Exception) {
        }
    }

    fun ftsDelete(db: SQLiteDatabase, itemId: String, kind: String? = null) {
        if (ftsMode == "none") return
        try {
            if (kind != null) {
                db.delete("memory_fts", "item_id = ? AND kind = ?", arrayOf(itemId, kind))
            } else {
                db.delete("memory_fts", "item_id = ?", arrayOf(itemId))
            }
        } catch (_: Exception) {
        }
    }

    fun searchFts(query: String, kinds: List<String>? = null, limit: Int = 12): List<Map<String, Any>> {
        val toks = tokenizeForFts(query).split(" ").filter { it.isNotBlank() }.distinct().take(18)
        if (toks.isEmpty()) return emptyList()
        return try {
            val db = readableDatabase
            ensureSchema(db)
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

    private val legacyJsonFile = File(context.filesDir, "memory.json")
    private val legacyBakFile = File(context.filesDir, "memory.json.migrated.bak")
    private val gson: Gson = GsonBuilder().setPrettyPrinting().create()
    private val dbHelper = MemoryDbHelper(context)

    @Volatile
    var data: MemoryStoreData = MemoryStoreData()
        private set

    init {
        val db = dbHelper.writableDatabase
        dbHelper.ensureSchema(db)
        seedDefaultPersonaIfMissing(db)
        migrateLegacyJsonIfNeeded(db)
        data = loadAllFromDb(db)
    }

    private fun seedDefaultPersonaIfMissing(db: SQLiteDatabase) {
        val count = db.rawQuery("SELECT COUNT(*) FROM persona WHERE id = 1", null).use { c ->
            if (c.moveToFirst()) c.getInt(0) else 0
        }
        if (count == 0) {
            val p = PersonaProfile()
            writePersonaRow(db, p)
        }
    }

    private fun writePersonaRow(db: SQLiteDatabase, p: PersonaProfile) {
        val cv = ContentValues().apply {
            put("id", 1)
            put("name", p.name)
            put("user_nickname", p.user_nickname)
            put("background", p.background)
            put("speaking_style", p.speaking_style)
            put("extra_instructions", p.extra_instructions)
        }
        db.insertWithOnConflict("persona", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
    }

    private fun migrateLegacyJsonIfNeeded(db: SQLiteDatabase) {
        if (!legacyJsonFile.isFile) return
        val existingRows = listOf("short_term", "long_term_facts", "summaries", "journals").sumOf { tbl ->
            db.rawQuery("SELECT COUNT(*) FROM $tbl", null).use { c -> if (c.moveToFirst()) c.getInt(0) else 0 }
        }
        if (existingRows > 0) return

        val legacy = try {
            gson.fromJson(legacyJsonFile.readText(Charsets.UTF_8), MemoryStoreData::class.java)
        } catch (_: Exception) {
            null
        } ?: return

        db.beginTransaction()
        try {
            writePersonaRow(db, legacy.persona)
            for (m in legacy.short_term) {
                val cv = ContentValues().apply {
                    put("id", m.id)
                    put("role", m.role)
                    put("content", m.content)
                    put("emotion", m.emotion)
                    put("has_screenshot", if (m.has_screenshot) 1 else 0)
                    put("timestamp", m.timestamp)
                }
                db.insertWithOnConflict("short_term", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
            }
            for (f in legacy.long_term_facts) {
                val cv = ContentValues().apply {
                    put("id", f.id)
                    put("category", f.category)
                    put("content", f.content)
                    put("created_at", f.created_at)
                }
                db.insertWithOnConflict("long_term_facts", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
                dbHelper.ftsUpsert(db, f.id, "fact", f.category, f.created_at, f.content)
            }
            for (s in legacy.summaries) {
                val cv = ContentValues().apply {
                    put("id", s.id)
                    put("category", s.category)
                    put("content", s.content)
                    put("created_at", s.created_at)
                }
                db.insertWithOnConflict("summaries", null, cv, SQLiteDatabase.CONFLICT_IGNORE)
                dbHelper.ftsUpsert(db, s.id, "summary", s.category, s.created_at, s.content)
            }
            for (j in legacy.journals) {
                val cv = ContentValues().apply {
                    put("id", j.id)
                    put("date", j.date)
                    put("character_id", j.character_id)
                    put("character_name", j.character_name)
                    put("title", j.title)
                    put("mood", j.mood)
                    put("content", j.content)
                    put("created_at", j.created_at)
                }
                db.insertWithOnConflict("journals", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
                dbHelper.ftsUpsert(db, j.id, "journal", j.date, j.created_at, "${j.title} ${j.content}")
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        try {
            if (!legacyBakFile.exists()) legacyJsonFile.copyTo(legacyBakFile, overwrite = true)
            legacyJsonFile.delete()
        } catch (_: Exception) {
        }
    }

    private fun loadAllFromDb(db: SQLiteDatabase): MemoryStoreData {
        val persona = db.rawQuery(
            "SELECT name, user_nickname, background, speaking_style, extra_instructions FROM persona WHERE id = 1",
            null
        ).use { c ->
            if (c.moveToFirst()) {
                PersonaProfile(
                    name = c.getString(0),
                    user_nickname = c.getString(1),
                    background = c.getString(2),
                    speaking_style = c.getString(3),
                    extra_instructions = c.getString(4)
                )
            } else PersonaProfile()
        }

        val shortTerm = ArrayList<ChatMessage>()
        db.rawQuery("SELECT id, role, content, emotion, has_screenshot, timestamp FROM short_term ORDER BY seq ASC", null).use { c ->
            while (c.moveToNext()) {
                shortTerm.add(
                    ChatMessage(
                        id = c.getString(0),
                        role = c.getString(1),
                        content = c.getString(2),
                        emotion = c.getString(3),
                        has_screenshot = c.getInt(4) != 0,
                        timestamp = c.getString(5)
                    )
                )
            }
        }

        val facts = ArrayList<MemoryFact>()
        db.rawQuery("SELECT id, category, content, created_at FROM long_term_facts ORDER BY seq ASC", null).use { c ->
            while (c.moveToNext()) {
                facts.add(MemoryFact(id = c.getString(0), category = c.getString(1), content = c.getString(2), created_at = c.getString(3)))
            }
        }

        val summaries = ArrayList<MemoryFact>()
        db.rawQuery("SELECT id, category, content, created_at FROM summaries ORDER BY seq ASC", null).use { c ->
            while (c.moveToNext()) {
                summaries.add(MemoryFact(id = c.getString(0), category = c.getString(1), content = c.getString(2), created_at = c.getString(3)))
            }
        }

        val journals = ArrayList<JournalEntry>()
        db.rawQuery(
            "SELECT id, date, character_id, character_name, title, mood, content, created_at FROM journals ORDER BY date DESC, created_at DESC",
            null
        ).use { c ->
            while (c.moveToNext()) {
                journals.add(
                    JournalEntry(
                        id = c.getString(0),
                        date = c.getString(1),
                        character_id = c.getString(2),
                        character_name = c.getString(3),
                        title = c.getString(4),
                        mood = c.getString(5),
                        content = c.getString(6),
                        created_at = c.getString(7)
                    )
                )
            }
        }

        return MemoryStoreData(
            persona = persona,
            long_term_facts = facts,
            summaries = summaries,
            journals = journals,
            short_term = shortTerm
        )
    }

    @Synchronized
    fun exportJsonBackup(): String = gson.toJson(data)

    @Synchronized
    fun updatePersona(patch: Map<String, String?>): PersonaProfile {
        val p = data.persona
        patch["name"]?.let { p.name = it }
        patch["user_nickname"]?.let { p.user_nickname = it }
        patch["background"]?.let { p.background = it }
        patch["speaking_style"]?.let { p.speaking_style = it }
        patch["extra_instructions"]?.let { p.extra_instructions = it }
        writePersonaRow(dbHelper.writableDatabase, p)
        return p
    }

    @Synchronized
    fun setPersona(persona: PersonaProfile): PersonaProfile {
        data.persona = persona.copy()
        writePersonaRow(dbHelper.writableDatabase, data.persona)
        return data.persona
    }

    @Synchronized
    fun addMessage(role: String, content: String, emotion: String = "neutral", hasScreenshot: Boolean = false): ChatMessage {
        val msg = ChatMessage(role = role, content = content, emotion = emotion, has_screenshot = hasScreenshot)
        data.short_term.add(msg)
        val cv = ContentValues().apply {
            put("id", msg.id)
            put("role", msg.role)
            put("content", msg.content)
            put("emotion", msg.emotion)
            put("has_screenshot", if (msg.has_screenshot) 1 else 0)
            put("timestamp", msg.timestamp)
        }
        dbHelper.writableDatabase.insertWithOnConflict("short_term", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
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
        dbHelper.writableDatabase.delete("short_term", null, null)
    }

    @Synchronized
    fun addFact(content: String, category: String = "fact"): MemoryFact {
        val cleaned = content.trim()
        data.long_term_facts.firstOrNull { it.content.trim() == cleaned }?.let { return it }
        val fact = MemoryFact(category = category, content = cleaned)
        data.long_term_facts.add(fact)
        val db = dbHelper.writableDatabase
        val cv = ContentValues().apply {
            put("id", fact.id)
            put("category", fact.category)
            put("content", fact.content)
            put("created_at", fact.created_at)
        }
        db.insertWithOnConflict("long_term_facts", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
        dbHelper.ftsUpsert(db, fact.id, "fact", fact.category, fact.created_at, fact.content)
        return fact
    }

    @Synchronized
    fun deleteFact(factId: String): Boolean {
        val db = dbHelper.writableDatabase
        val r1 = data.long_term_facts.removeAll { it.id == factId }
        if (r1) {
            db.delete("long_term_facts", "id = ?", arrayOf(factId))
            dbHelper.ftsDelete(db, factId, "fact")
            return true
        }
        val r2 = data.summaries.removeAll { it.id == factId }
        if (r2) {
            db.delete("summaries", "id = ?", arrayOf(factId))
            dbHelper.ftsDelete(db, factId, "summary")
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
        val db = dbHelper.writableDatabase
        val replacedIds = data.journals.filter { it.date == day && it.character_id == characterId }.map { it.id }
        data.journals.removeAll { it.date == day && it.character_id == characterId }
        data.journals.add(0, entry)

        db.beginTransaction()
        try {
            for (rid in replacedIds) {
                db.delete("journals", "id = ?", arrayOf(rid))
                dbHelper.ftsDelete(db, rid, "journal")
            }
            val cv = ContentValues().apply {
                put("id", entry.id)
                put("date", entry.date)
                put("character_id", entry.character_id)
                put("character_name", entry.character_name)
                put("title", entry.title)
                put("mood", entry.mood)
                put("content", entry.content)
                put("created_at", entry.created_at)
            }
            db.insertWithOnConflict("journals", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
            dbHelper.ftsUpsert(db, entry.id, "journal", entry.date, entry.created_at, "${entry.title} ${entry.content}")
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        return entry
    }

    @Synchronized
    fun deleteJournal(journalId: String): Boolean {
        val removed = data.journals.removeAll { it.id == journalId }
        if (removed) {
            val db = dbHelper.writableDatabase
            db.delete("journals", "id = ?", arrayOf(journalId))
            dbHelper.ftsDelete(db, journalId, "journal")
        }
        return removed
    }

    @Synchronized
    fun clearAll() {
        data.short_term.clear()
        data.long_term_facts.clear()
        data.summaries.clear()
        data.journals.clear()
        val db = dbHelper.writableDatabase
        db.beginTransaction()
        try {
            db.delete("short_term", null, null)
            db.delete("long_term_facts", null, null)
            db.delete("summaries", null, null)
            db.delete("journals", null, null)
            if (dbHelper.ftsMode != "none") db.delete("memory_fts", null, null)
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
    }

    @Synchronized
    fun applyCompaction(summaryText: String, newFacts: List<String>, keepRecent: Int = 12): MemoryFact {
        val summary = MemoryFact(category = "summary", content = summaryText.trim())
        data.summaries.add(summary)
        val db = dbHelper.writableDatabase
        db.beginTransaction()
        try {
            val cv = ContentValues().apply {
                put("id", summary.id)
                put("category", summary.category)
                put("content", summary.content)
                put("created_at", summary.created_at)
            }
            db.insertWithOnConflict("summaries", null, cv, SQLiteDatabase.CONFLICT_REPLACE)
            dbHelper.ftsUpsert(db, summary.id, "summary", summary.category, summary.created_at, summary.content)
            if (data.short_term.size > keepRecent) {
                val dropped = data.short_term.dropLast(keepRecent)
                data.short_term = data.short_term.takeLast(keepRecent).toMutableList()
                for (d in dropped) {
                    db.delete("short_term", "id = ?", arrayOf(d.id))
                }
            }
            db.setTransactionSuccessful()
        } finally {
            db.endTransaction()
        }
        newFacts.map { it.trim() }.filter { it.isNotEmpty() }.forEach { addFact(it, "user_info") }
        return summary
    }

    fun searchMemories(query: String, kinds: List<String>? = null, limit: Int = 12): List<Map<String, Any>> {
        val q = query.trim()
        if (q.isEmpty()) return emptyList()
        val ftsHits = dbHelper.searchFts(q, kinds, limit)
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
