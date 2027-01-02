"""Validated configuration schema, edition profiles, and atomic persistence."""
from __future__ import annotations

import json
import logging
import os
import shutil
from pathlib import Path
from typing import Dict, List, Literal, Optional

from pydantic import BaseModel, Field

from app.paths import get_data_dir

logger = logging.getLogger(__name__)


class AIConfig(BaseModel):
    provider: Literal["gemini", "nvidia", "deepseek", "openai", "local_llm", "custom"] = "gemini"
    gemini_model: str = "gemini-3.8-flash"
    nvidia_model: str = "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning"
    nvidia_base_url: str = "https://integrate.api.nvidia.com/v1"
    nvidia_fallback_models: List[str] = Field(
        default_factory=lambda: [
            "nvidia/nemotron-3.5-super-vl-120b-a12b",
            "qwen/qwen4-35b-a3b",
        ]
    )
    deepseek_model: str = "deepseek-flash"
    deepseek_base_url: str = "https://api.deepseek.com/v1"
    openai_model: str = "gpt-6-luna"
    openai_base_url: str = "https://api.openai.com/v1"
    local_llm_model: str = "qwen2.5:7b"
    local_llm_base_url: str = "http://127.0.0.1:11434/v1"
    custom_model: str = "local-model"
    custom_base_url: str = "http://127.0.0.1:11434/v1"
    fallback_enabled: bool = False
    fallback_providers: List[str] = Field(default_factory=lambda: ["deepseek"])
    # Independent AI provider & failover priority for Computer / Phone Control tasks
    control_provider: Literal["gemini", "nvidia", "deepseek", "openai", "local_llm", "custom"] = "deepseek"
    control_fallback_enabled: bool = True
    control_fallback_providers: List[str] = Field(default_factory=lambda: ["gemini", "openai", "nvidia"])
    temperature: float = Field(default=0.85, ge=0.0, le=2.0)
    max_tokens: int = Field(default=512, ge=64, le=4096)
    timeout_seconds: float = Field(default=45.0, ge=5.0, le=180.0)


class VisionConfig(BaseModel):
    enabled: bool = True
    capture_timing: Literal["on_click", "on_send"] = "on_click"
    max_width: int = Field(default=1920, ge=480, le=3840)
    jpeg_quality: int = Field(default=88, ge=30, le=95)
    confirm_before_send: bool = False
    recent_image_memory_count: int = Field(default=0, ge=0, le=3)
    default_f2_prompt: str = "看看我現在螢幕上的畫面，用自然、可愛的口吻跟我聊聊你看到了什麼！"
    # Proactive watch-along / gaming companion mode (OFF by default for privacy & token control)
    watch_mode_enabled: bool = False
    watch_interval_seconds: int = Field(default=45, ge=15, le=3600)
    watch_change_threshold: float = Field(default=0.08, ge=0.02, le=0.45)
    watch_cooldown_seconds: int = Field(default=90, ge=20, le=3600)
    watch_prompt: str = (
        "你正坐在旁邊陪使用者看螢幕（可能是玩遊戲、看影片或工作）。"
        "如果畫面有明顯有趣的新變化，請用 1~2 句自然口語簡短搭話、吐槽或關心；"
        "如果畫面沒什麼特別值得說的，請只回覆 [SKIP]。"
    )


class STTConfig(BaseModel):
    enabled: bool = True
    engine: Literal["google", "faster-whisper"] = "google"
    language: str = "zh-TW"
    whisper_model: Literal["tiny", "base", "small", "medium"] = "base"
    whisper_device: Literal["auto", "cpu", "cuda"] = "auto"
    whisper_compute_type: Literal["int8", "float16", "float32"] = "int8"
    max_record_seconds: int = Field(default=15, ge=3, le=60)
    # Hands-free full-duplex continuous VAD voice chat (OFF by default)
    hands_free_enabled: bool = False
    vad_silence_ms: int = Field(default=1000, ge=400, le=3000)
    vad_threshold: float = Field(default=0.026, ge=0.005, le=0.2)
    barge_in_enabled: bool = True


class TTSConfig(BaseModel):
    enabled: bool = True
    muted: bool = False
    mode: Literal[
        "fish_audio",
        "siliconflow",
        "minimax",
        "remote_first",
        "local_only",
        "remote_only",
        "off",
    ] = "fish_audio"

    # GPT-SoVITS (Remote self-hosted & Local)
    remote_url: str = ""
    local_url: str = "http://127.0.0.1:9880"
    api_style: Literal["gptsovits_v2", "gptsovits_v1"] = "gptsovits_v2"
    ref_audio_path: str = "voice/ref.wav"
    remote_ref_audio_path: str = ""
    prompt_text: str = "就我一個人，怎麼?你想一起來?"
    prompt_lang: str = "zh"
    text_lang: str = "zh"
    local_sovits_dir: str = ""
    gpt_weights_path: str = ""
    sovits_weights_path: str = ""
    auto_start_local_sovits: bool = True

    # Fish Audio (Cloud Zero-Shot Cloning & Ultra-Low Latency)
    fish_base_url: str = "https://api.fish.audio"
    fish_model: str = "s3-pro-free"
    fish_reference_id: str = "4effce4b5d4e48d19d4ef2414629dd46"
    fish_latency: Literal["balanced", "normal"] = "balanced"

    # SiliconFlow (CosyVoice 2 - Mainland China Direct + Alipay/WeChat)
    siliconflow_base_url: str = "https://api.siliconflow.cn"
    siliconflow_model: str = "FunAudioLLM/CosyVoice2-0.5B"
    siliconflow_voice: str = "FunAudioLLM/CosyVoice2-0.5B:anna"

    # MiniMax (海螺語音 T2A v2 - Mainland China Direct + Alipay/WeChat)
    minimax_base_url: str = "https://api.minimaxi.com"
    minimax_group_id: str = ""
    minimax_model: str = "speech-2.8-turbo"
    minimax_voice_id: str = "female-shaonv"

    # Common output controls
    ws_streaming: bool = True
    speed_factor: float = Field(default=1.0, ge=0.5, le=2.0)
    timeout_seconds: float = Field(default=25.0, ge=3.0, le=120.0)
    volume: float = Field(default=0.9, ge=0.0, le=1.0)


class WindowConfig(BaseModel):
    x: int = 120
    y: int = 80
    width: int = Field(default=440, ge=300, le=1920)
    height: int = Field(default=680, ge=400, le=1440)
    always_on_top: bool = False
    desktop_mode: bool = True
    minimal_mode: bool = False


class CameraConfig(BaseModel):
    pos_x: float = 0.0
    pos_y: float = 10.2
    pos_z: float = 37.5
    target_x: float = 0.0
    target_y: float = 9.6
    target_z: float = 0.0
    fov: float = Field(default=35.0, ge=15.0, le=75.0)


class GhostConfig(BaseModel):
    enabled: bool = False
    radius: float = Field(default=95.0, ge=30.0, le=320.0)
    feather: float = Field(default=48.0, ge=8.0, le=160.0)


class CharacterConfig(BaseModel):
    active_character_id: str = "hanser"
    model_id: str = "hanserdress"
    render_style: Literal["cinema_softwrap", "flat_2d"] = "cinema_softwrap"
    camera_preset: Literal["full", "half", "closeup", "custom"] = "full"
    enable_outline: bool = True
    micro_motion_enabled: bool = True
    idle_voice_enabled: bool = True
    idle_voice_min_interval: int = Field(default=45, ge=10, le=1800)
    idle_voice_max_interval: int = Field(default=110, ge=15, le=3600)
    idle_motion_enabled: bool = True
    idle_motion_interval: int = Field(default=24, ge=8, le=300)
    allowed_idle_motions: List[str] = Field(
        default_factory=lambda: [
            "idle", "stretching", "confident", "shy", "hair_flip", "present", "guard",
            "happy", "wave", "curious", "proud", "sleepy", "hand_raise",
        ]
    )
    lip_sync_gain: float = Field(default=2.6, ge=0.5, le=6.0)
    auto_blink: bool = True
    look_at_cursor: bool = True
    touch_interaction_enabled: bool = True


class HotkeysConfig(BaseModel):
    toggle_mode: str = "F1"
    vision_capture: str = "F2"
    toggle_ghost: str = "F3"
    toggle_minimal: str = "F4"
    toggle_fullscreen: str = "F11"


class SystemConfig(BaseModel):
    auto_start: bool = False
    game_mode_enabled: bool = True
    game_mode_fps: int = Field(default=15, ge=0, le=60)
    streaming_chat: bool = True
    onboarding_completed: bool = False
    download_mirror: Literal["auto", "cn_mirror", "official"] = "auto"
    ui_theme: Literal["apple_auto", "apple_light", "apple_dark", "classic_purple_pink"] = "apple_auto"
    ui_language: Literal["zh-TW", "zh-CN", "ja", "en"] = "zh-TW"
    auto_check_updates: bool = True
    skipped_update_version: str = ""


class DeviceControlConfig(BaseModel):
    enabled: bool = False
    disclaimer_accepted: bool = False
    shell_enabled: bool = False
    shell_disclaimer_accepted: bool = False
    confirm_high_risk: bool = True
    use_vision_in_control: bool = True
    screenshot_max_width: int = Field(default=1920, ge=640, le=3840)
    annotate_elements: bool = True
    control_mode: Literal["auto", "background", "guide"] = "auto"
    multi_monitor: bool = True
    instant_shortcuts: bool = True
    redact_password_windows: bool = True
    block_during_anticheat_games: bool = True
    anticheat_override_accepted: bool = False
    action_delay_ms: int = Field(default=600, ge=150, le=3000)


class MemoryConfig(BaseModel):
    max_short_term_turns: int = Field(default=16, ge=4, le=60)
    auto_summarize_threshold: int = Field(default=24, ge=10, le=100)
    enable_long_term: bool = True
    max_retrieved_facts: int = Field(default=12, ge=3, le=40)
    auto_journal_enabled: bool = True


class AppConfig(BaseModel):
    edition: Literal["desktop-text", "cloud-voice", "remote-voice", "full-local", "custom"] = "cloud-voice"
    ai: AIConfig = Field(default_factory=AIConfig)
    vision: VisionConfig = Field(default_factory=VisionConfig)
    stt: STTConfig = Field(default_factory=STTConfig)
    tts: TTSConfig = Field(default_factory=TTSConfig)
    window: WindowConfig = Field(default_factory=WindowConfig)
    camera: CameraConfig = Field(default_factory=CameraConfig)
    ghost: GhostConfig = Field(default_factory=GhostConfig)
    character: CharacterConfig = Field(default_factory=CharacterConfig)
    hotkeys: HotkeysConfig = Field(default_factory=HotkeysConfig)
    system: SystemConfig = Field(default_factory=SystemConfig)
    memory: MemoryConfig = Field(default_factory=MemoryConfig)
    device_control: DeviceControlConfig = Field(default_factory=DeviceControlConfig)

    def active_provider_summary(self) -> Dict[str, str]:
        p = self.ai.provider
        model_map = {
            "gemini": self.ai.gemini_model,
            "nvidia": self.ai.nvidia_model,
            "deepseek": self.ai.deepseek_model,
            "openai": self.ai.openai_model,
            "local_llm": self.ai.local_llm_model,
            "custom": self.ai.custom_model,
        }
        label_map = {
            "gemini": "Google Gemini",
            "nvidia": "NVIDIA NIM",
            "deepseek": "DeepSeek",
            "openai": "OpenAI",
            "local_llm": f"本機離線 LLM ({self.ai.local_llm_base_url})",
            "custom": f"自訂服務 ({self.ai.custom_base_url})",
        }
        return {
            "provider": p,
            "provider_label": label_map.get(p, p),
            "model": model_map.get(p, ""),
        }


class ConfigManager:
    """Loads, validates, and atomically persists non-secret application settings."""

    def __init__(self, config_path: Optional[Path] = None) -> None:
        self.config_path = config_path or (get_data_dir() / "settings.json")
        self.config: AppConfig = self._load()

    def _load(self) -> AppConfig:
        if not self.config_path.exists():
            cfg = AppConfig()
            cfg.edition = infer_edition(cfg)
            self.save(cfg)
            return cfg
        try:
            data = json.loads(self.config_path.read_text(encoding="utf-8"))
            cfg = AppConfig.model_validate(data)
            migrated = _migrate_legacy_ai_models(cfg)
            inferred = infer_edition(cfg)
            if cfg.edition != inferred:
                cfg.edition = inferred
                migrated = True
            if migrated:
                self.save(cfg)
            return cfg
        except Exception as exc:
            logger.warning("Settings file invalid, restoring defaults (backup kept): %s", exc)
            bak = self.config_path.with_suffix(".json.corrupt")
            try:
                shutil.copy2(self.config_path, bak)
            except Exception:
                pass
            cfg = AppConfig()
            self.save(cfg)
            return cfg

    def save(self, cfg: Optional[AppConfig] = None) -> AppConfig:
        if cfg is not None:
            self.config = cfg
        self.config_path.parent.mkdir(parents=True, exist_ok=True)
        payload = self.config.model_dump_json(indent=2)
        tmp = self.config_path.with_suffix(".json.tmp")
        tmp.write_text(payload, encoding="utf-8")
        if self.config_path.exists():
            try:
                shutil.copy2(self.config_path, self.config_path.with_suffix(".json.bak"))
            except Exception:
                pass
        os.replace(tmp, self.config_path)
        return self.config

    def update(self, patch: dict) -> AppConfig:
        current = self.config.model_dump()
        _deep_merge(current, patch)
        validated = AppConfig.model_validate(current)
        if validated.character.idle_voice_max_interval < validated.character.idle_voice_min_interval:
            validated.character.idle_voice_max_interval = validated.character.idle_voice_min_interval + 15
        # Always keep edition label strictly synchronized with actual TTS/STT switches
        validated.edition = infer_edition(validated)
        return self.save(validated)

    def apply_edition(
        self, edition: Literal["desktop-text", "cloud-voice", "remote-voice", "full-local"]
    ) -> AppConfig:
        cfg = self.config.model_copy(deep=True)
        cfg.edition = edition
        if edition == "desktop-text":
            cfg.stt.enabled = False
            cfg.tts.mode = "off"
            cfg.tts.enabled = False
        elif edition == "cloud-voice":
            cfg.stt.enabled = True
            cfg.stt.engine = "google"
            cfg.tts.enabled = True
            # Preserve user's already selected cloud TTS provider (Fish Audio / SiliconFlow / MiniMax)
            if cfg.tts.mode not in ("fish_audio", "siliconflow", "minimax"):
                cfg.tts.mode = "fish_audio"
        elif edition == "remote-voice":
            cfg.stt.enabled = True
            cfg.stt.engine = "google"
            cfg.tts.enabled = True
            if cfg.tts.mode not in ("remote_first", "remote_only"):
                cfg.tts.mode = "remote_first"
        elif edition == "full-local":
            cfg.stt.enabled = True
            cfg.stt.engine = "faster-whisper"
            cfg.tts.enabled = True
            cfg.tts.mode = "local_only"
        return self.save(cfg)

    def reload(self) -> AppConfig:
        self.config = self._load()
        return self.config


def infer_edition(
    cfg: AppConfig,
) -> Literal["desktop-text", "cloud-voice", "remote-voice", "full-local", "custom"]:
    """Derives the exact matching edition preset from active TTS & STT flags, or 'custom' for hybrid combos."""
    tts_off = (not cfg.tts.enabled) or (cfg.tts.mode == "off")
    stt_on = bool(cfg.stt.enabled)
    stt_eng = cfg.stt.engine

    if tts_off:
        return "desktop-text" if not stt_on else "custom"
    if cfg.tts.mode in ("fish_audio", "siliconflow", "minimax"):
        return "cloud-voice" if (stt_on and stt_eng == "google") else "custom"
    if cfg.tts.mode in ("remote_first", "remote_only"):
        return "remote-voice" if (stt_on and stt_eng == "google") else "custom"
    if cfg.tts.mode == "local_only":
        return "full-local" if (stt_on and stt_eng == "faster-whisper") else "custom"
    return "custom"


def _migrate_legacy_ai_models(cfg: AppConfig) -> bool:
    """Auto-migrates retired 2024/2025 model IDs to active 2026 equivalents."""
    changed = False
    ds_map = {
        "deepseek-chat": "deepseek-flash",
        "deepseek-reasoner": "deepseek-v4-pro",
    }
    oai_map = {
        "gpt-4o": "gpt-6-luna",
        "gpt-4o-mini": "gpt-6-luna",
        "gpt-4.1": "gpt-6-luna",
        "gpt-4.1-mini": "gpt-6-luna",
    }
    gem_map = {
        "gemini-2.0-flash": "gemini-3.8-flash",
        "gemini-2.5-flash": "gemini-3.8-flash",
    }
    ds = (cfg.ai.deepseek_model or "").strip().lower()
    if ds in ds_map:
        cfg.ai.deepseek_model = ds_map[ds]
        changed = True
    oai = (cfg.ai.openai_model or "").strip().lower()
    if oai in oai_map:
        cfg.ai.openai_model = oai_map[oai]
        changed = True
    gem = (cfg.ai.gemini_model or "").strip().lower()
    if gem in gem_map:
        cfg.ai.gemini_model = gem_map[gem]
        changed = True
    if (cfg.tts.prompt_text or "").strip() == "大家好，我是你們最喜歡的 Hanser 喔！":
        cfg.tts.prompt_text = "就我一個人，怎麼?你想一起來?"
        changed = True
    return changed


def _deep_merge(dst: dict, src: dict) -> dict:
    for k, v in src.items():
        if isinstance(v, dict) and isinstance(dst.get(k), dict):
            _deep_merge(dst[k], v)
        else:
            dst[k] = v
    return dst
