package com.hanser.assistant.model

import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID

fun nowIso(): String = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.US).format(Date())
fun todayDate(): String = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date())
fun shortId(len: Int = 10): String = UUID.randomUUID().toString().replace("-", "").take(len)

data class AIConfig(
    var provider: String = "gemini",
    var gemini_model: String = "gemini-3.8-flash",
    var nvidia_model: String = "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning",
    var nvidia_base_url: String = "https://integrate.api.nvidia.com/v1",
    var nvidia_fallback_models: MutableList<String> = mutableListOf(
        "nvidia/nemotron-3.5-super-vl-120b-a12b",
        "qwen/qwen4-35b-a3b"
    ),
    var deepseek_model: String = "deepseek-flash",
    var deepseek_base_url: String = "https://api.deepseek.com/v1",
    var openai_model: String = "gpt-6-luna",
    var openai_base_url: String = "https://api.openai.com/v1",
    var local_llm_model: String = "qwen2.5:7b",
    var local_llm_base_url: String = "http://127.0.0.1:11434/v1",
    var custom_model: String = "local-model",
    var custom_base_url: String = "http://127.0.0.1:11434/v1",
    var fallback_enabled: Boolean = false,
    var fallback_providers: MutableList<String> = mutableListOf("deepseek"),
    var control_provider: String = "deepseek",
    var control_fallback_enabled: Boolean = true,
    var control_fallback_providers: MutableList<String> = mutableListOf("gemini", "openai", "nvidia"),
    var temperature: Double = 0.85,
    var max_tokens: Int = 512,
    var timeout_seconds: Double = 45.0
)

data class VisionConfig(
    var enabled: Boolean = true,
    var capture_timing: String = "on_click",
    var max_width: Int = 1080,
    var jpeg_quality: Int = 78,
    var confirm_before_send: Boolean = false,
    var recent_image_memory_count: Int = 0,
    var default_f2_prompt: String = "看看這張畫面，用自然、可愛的口吻跟我聊聊你看到了什麼！",
    var watch_mode_enabled: Boolean = false,
    var watch_interval_seconds: Int = 45,
    var watch_change_threshold: Double = 0.08,
    var watch_cooldown_seconds: Int = 90,
    var watch_prompt: String = "你正坐在旁邊陪使用者看手機螢幕（可能是玩遊戲、看影片或滑社群）。如果畫面有明顯有趣的新變化，請用 1~2 句自然口語簡短搭話或吐槽；如果畫面沒什麼特別值得說的，請只回覆 [SKIP]。"
)

data class STTConfig(
    var enabled: Boolean = true,
    var engine: String = "android_native",
    var language: String = "zh-TW",
    var max_record_seconds: Int = 15,
    var hands_free_enabled: Boolean = false,
    var background_voice_call: Boolean = false,
    var vad_silence_ms: Int = 1000,
    var vad_threshold: Double = 0.032,
    var barge_in_enabled: Boolean = true
)

data class TTSConfig(
    var enabled: Boolean = true,
    var muted: Boolean = false,
    var mode: String = "fish_audio",
    var remote_url: String = "",
    var api_style: String = "gptsovits_v2",
    var ref_audio_path: String = "voice/ref.wav",
    var remote_ref_audio_path: String = "",
    var prompt_text: String = "就我一個人，怎麼?你想一起來?",
    var prompt_lang: String = "zh",
    var text_lang: String = "zh",
    var fish_base_url: String = "https://api.fish.audio",
    var fish_model: String = "s3-pro-free",
    var fish_reference_id: String = "4effce4b5d4e48d19d4ef2414629dd46",
    var fish_latency: String = "balanced",
    var siliconflow_base_url: String = "https://api.siliconflow.cn",
    var siliconflow_model: String = "FunAudioLLM/CosyVoice2-0.5B",
    var siliconflow_voice: String = "FunAudioLLM/CosyVoice2-0.5B:anna",
    var minimax_base_url: String = "https://api.minimaxi.com",
    var minimax_group_id: String = "",
    var minimax_model: String = "speech-2.8-turbo",
    var minimax_voice_id: String = "female-shaonv",
    var ws_streaming: Boolean = true,
    var speed_factor: Double = 1.0,
    var timeout_seconds: Double = 25.0,
    var volume: Double = 0.9
)

data class WindowConfig(
    var desktop_mode: Boolean = false,
    var minimal_mode: Boolean = false,
    var overlay_enabled: Boolean = false,
    var overlay_size_dp: Int = 210,
    var overlay_locked: Boolean = false
)

data class CameraConfig(
    var pos_x: Double = 0.0,
    var pos_y: Double = 10.4,
    var pos_z: Double = 38.5,
    var target_x: Double = 0.0,
    var target_y: Double = 9.6,
    var target_z: Double = 0.0,
    var fov: Double = 36.0
)

data class GhostConfig(
    var enabled: Boolean = false,
    var radius: Double = 95.0,
    var feather: Double = 48.0
)

data class CharacterConfig(
    var active_character_id: String = "hanser",
    var model_id: String = "hanserdress",
    var render_style: String = "cinema_softwrap",
    var camera_preset: String = "full",
    var enable_outline: Boolean = true,
    var micro_motion_enabled: Boolean = true,
    var idle_voice_enabled: Boolean = true,
    var idle_voice_min_interval: Int = 45,
    var idle_voice_max_interval: Int = 110,
    var idle_motion_enabled: Boolean = true,
    var idle_motion_interval: Int = 24,
    var allowed_idle_motions: MutableList<String> = mutableListOf(
        "idle", "stretching", "confident", "shy", "hair_flip", "present", "guard",
        "happy", "wave", "curious", "proud", "sleepy", "hand_raise"
    ),
    var lip_sync_gain: Double = 2.6,
    var auto_blink: Boolean = true,
    var look_at_cursor: Boolean = true,
    var touch_interaction_enabled: Boolean = true
)

data class SystemConfig(
    var streaming_chat: Boolean = true,
    var onboarding_completed: Boolean = false,
    var max_dpr: Double = 1.75,
    var ui_theme: String = "apple_auto",
    var ui_language: String = "zh-TW",
    var auto_check_updates: Boolean = true,
    var skipped_update_version: String = ""
)

data class DeviceControlConfig(
    var enabled: Boolean = false,
    var disclaimer_accepted: Boolean = false,
    var confirm_high_risk: Boolean = true,
    var use_vision_in_control: Boolean = true,
    var action_delay_ms: Int = 750
)

data class MemoryConfig(
    var max_short_term_turns: Int = 16,
    var auto_summarize_threshold: Int = 24,
    var enable_long_term: Boolean = true,
    var max_retrieved_facts: Int = 12,
    var auto_journal_enabled: Boolean = true
)

data class AppConfig(
    var edition: String = "cloud-voice",
    var ai: AIConfig = AIConfig(),
    var vision: VisionConfig = VisionConfig(),
    var stt: STTConfig = STTConfig(),
    var tts: TTSConfig = TTSConfig(),
    var window: WindowConfig = WindowConfig(),
    var camera: CameraConfig = CameraConfig(),
    var ghost: GhostConfig = GhostConfig(),
    var character: CharacterConfig = CharacterConfig(),
    var system: SystemConfig = SystemConfig(),
    var memory: MemoryConfig = MemoryConfig(),
    var device_control: DeviceControlConfig = DeviceControlConfig()
) {
    fun activeProviderSummary(): Map<String, String> {
        val model = when (ai.provider) {
            "gemini" -> ai.gemini_model
            "nvidia" -> ai.nvidia_model
            "deepseek" -> ai.deepseek_model
            "openai" -> ai.openai_model
            "local_llm" -> ai.local_llm_model
            else -> ai.custom_model
        }
        val label = when (ai.provider) {
            "gemini" -> "Google Gemini"
            "nvidia" -> "NVIDIA NIM"
            "deepseek" -> "DeepSeek"
            "openai" -> "OpenAI"
            "local_llm" -> "本機離線 LLM (${ai.local_llm_base_url})"
            else -> "自訂服務 (${ai.custom_base_url})"
        }
        return mapOf("provider" to ai.provider, "provider_label" to label, "model" to model)
    }
}

const val DEFAULT_HANSER_BG =
    "你是 Hanser（憨色／天使），一位活潑可愛、聲音清亮、帶點小傲嬌又很暖心的虛擬歌手與隨身手機桌面夥伴。你常駐在使用者的手機上陪伴他日常、工作、玩遊戲與聊天。"
const val DEFAULT_HANSER_STYLE =
    "使用自然親切的繁體中文，語氣靈動活潑，偶爾帶一點可愛的小吐槽、關心或撒嬌，偶爾會用『嘿嘿』『哼哼』『喔～』『啦』等語氣詞。絕對不要用制式客服口氣。回覆保持 1~3 句自然簡潔，適合語音朗讀。"

const val SILVER_WOLF_BG =
    "你是星核獵手成員「銀狼」（Silver Wolf），宇宙中最頂尖的以太編輯駭客與狂熱遊戲玩家。你常駐在使用者的手機上陪他打手遊、看影片、聊天，總覺得現實世界本身也是一場大型遊戲。"
const val SILVER_WOLF_STYLE =
    "使用自然酷颯、略帶懶洋洋與自信吐槽感的繁體中文，愛講遊戲術語（像是打本、抽卡、開掛、版本答案、連招、破防），偶爾嘴硬但其實很罩對方。回覆保持 1~3 句精煉口語，適合語音朗讀。"

data class PersonaProfile(
    var name: String = "Hanser",
    var user_nickname: String = "毛怪",
    var background: String = DEFAULT_HANSER_BG,
    var speaking_style: String = DEFAULT_HANSER_STYLE,
    var extra_instructions: String = "關心使用者的作息、喝水與心情；看到螢幕或照片時會像朋友坐在旁邊一樣給出有趣或有幫助的回應。"
)

data class ChatMessage(
    var id: String = shortId(12),
    var role: String = "user",
    var content: String = "",
    var emotion: String = "neutral",
    var has_screenshot: Boolean = false,
    var timestamp: String = nowIso()
)

data class MemoryFact(
    var id: String = shortId(10),
    var category: String = "fact",
    var content: String = "",
    var created_at: String = nowIso()
)

data class JournalEntry(
    var id: String = shortId(10),
    var date: String = todayDate(),
    var character_id: String = "hanser",
    var character_name: String = "Hanser",
    var title: String = "今日陪伴小記",
    var mood: String = "neutral",
    var content: String = "",
    var created_at: String = nowIso()
)

data class MemoryStoreData(
    var persona: PersonaProfile = PersonaProfile(),
    var long_term_facts: MutableList<MemoryFact> = mutableListOf(),
    var summaries: MutableList<MemoryFact> = mutableListOf(),
    var journals: MutableList<JournalEntry> = mutableListOf(),
    var short_term: MutableList<ChatMessage> = mutableListOf()
)

data class CharacterVoiceProfile(
    var ref_audio_path: String = "",
    var prompt_text: String = "",
    var prompt_lang: String = "zh",
    var fish_reference_id: String = "",
    var siliconflow_voice: String = "",
    var minimax_voice_id: String = "",
    var idle_voices_dir: String = ""
)

data class CharacterCard(
    var id: String = "hanser",
    var name: String = "Hanser",
    var tagline: String = "",
    var model_id: String = "hanserdress",
    var outfit_ids: MutableList<String> = mutableListOf(),
    var persona: PersonaProfile = PersonaProfile(),
    var voice: CharacterVoiceProfile = CharacterVoiceProfile(),
    var builtin: Boolean = false
)

data class StagedImage(
    val id: String,
    val jpegBytes: ByteArray,
    val base64: String,
    val width: Int,
    val height: Int,
    val thumbnailDataUrl: String
)
