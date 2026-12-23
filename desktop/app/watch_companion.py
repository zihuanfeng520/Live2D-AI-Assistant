"""Proactive Watch-Along / Gaming Screen Companion: detects significant screen changes in RAM and reacts naturally."""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Any, Dict, Optional

from app.ai_service import AIServiceError
from app.tts_service import split_tts_segments
from app.vision import capture_desktop_screenshot, compute_signature_diff, compute_thumbnail_signature

logger = logging.getLogger(__name__)


class WatchCompanionService:
    """
    Optional background screen companion (OFF by default).
    Captures screenshots strictly in memory, compares a tiny 64x36 grayscale diff,
    and only calls the AI vision model when the screen meaningfully changes and cooldown elapsed.
    """

    def __init__(self, state: Any) -> None:
        self._state = state
        self._task: Optional[asyncio.Task] = None
        self._stop_event = asyncio.Event()
        self._last_sig: Optional[bytes] = None
        self._last_check_ts: float = 0.0
        self._last_react_ts: float = 0.0
        self._last_diff: float = 0.0
        self._last_status: str = "待機中（未啟用）"

    def start(self) -> None:
        if self._task and not self._task.done():
            return
        self._stop_event.clear()
        self._task = asyncio.create_task(self._loop(), name="watch-companion")

    async def stop(self) -> None:
        self._stop_event.set()
        if self._task and not self._task.done():
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
        self._task = None

    def reset_baseline(self) -> None:
        self._last_sig = None

    def get_status(self) -> Dict[str, Any]:
        cfg = self._state.config_mgr.config
        return {
            "enabled": bool(cfg.vision.watch_mode_enabled and cfg.vision.enabled),
            "interval_seconds": cfg.vision.watch_interval_seconds,
            "change_threshold": cfg.vision.watch_change_threshold,
            "cooldown_seconds": cfg.vision.watch_cooldown_seconds,
            "last_diff": round(self._last_diff, 4),
            "last_status": self._last_status,
        }

    def _has_vision_credentials(self) -> bool:
        cfg = self._state.config_mgr.config
        p = cfg.ai.provider
        if p == "gemini":
            return bool(self._state.vault.get("gemini_api_key"))
        if p == "openai":
            return bool(self._state.vault.get("openai_api_key"))
        if p == "deepseek":
            return bool(self._state.vault.get("deepseek_api_key"))
        return True  # custom / Ollama endpoint may not require an API key

    async def _loop(self) -> None:
        while not self._stop_event.is_set():
            try:
                await asyncio.wait_for(self._stop_event.wait(), timeout=2.5)
                break
            except asyncio.TimeoutError:
                pass

            cfg = self._state.config_mgr.config
            if not cfg.vision.enabled or not cfg.vision.watch_mode_enabled:
                self._last_sig = None
                self._last_status = "未啟用"
                continue

            now = time.monotonic()
            if now - self._last_check_ts < cfg.vision.watch_interval_seconds:
                continue
            if self._state.is_busy:
                continue
            if now - self._last_react_ts < cfg.vision.watch_cooldown_seconds:
                self._last_status = "冷卻中"
                continue

            await self.check_once(force=False)

    async def check_once(self, force: bool = False) -> Dict[str, Any]:
        """Performs a single in-memory screen check; broadcasts `watch_reaction` if interesting."""
        cfg = self._state.config_mgr.config
        if not cfg.vision.enabled:
            self._last_status = "視覺功能已關閉"
            return {"reacted": False, "reason": "vision_disabled"}
        if not self._has_vision_credentials():
            self._last_status = "目前的 AI 模型不支援視覺或尚未填入 API Key"
            return {"reacted": False, "reason": "no_vision_provider"}
        if self._state.is_busy:
            return {"reacted": False, "reason": "busy"}

        self._last_check_ts = time.monotonic()
        try:
            shot = await asyncio.to_thread(
                capture_desktop_screenshot,
                min(cfg.vision.max_width, 960),
                min(cfg.vision.jpeg_quality, 72),
            )
            sig = await asyncio.to_thread(compute_thumbnail_signature, shot.jpeg_bytes)
        except Exception as exc:
            self._last_status = f"截圖略過：{exc}"
            return {"reacted": False, "reason": "capture_failed", "detail": str(exc)}

        if self._last_sig is None and not force:
            # First frame establishes baseline without firing an immediate reaction
            self._last_sig = sig
            self._last_diff = 0.0
            self._last_status = "已建立基準畫面，持續陪伴觀察中"
            return {"reacted": False, "reason": "baseline_initialized", "diff": 0.0}

        diff = compute_signature_diff(self._last_sig, sig)
        self._last_diff = diff
        self._last_sig = sig

        if not force and diff < cfg.vision.watch_change_threshold:
            self._last_status = f"畫面變化微小 ({diff:.1%})，安靜陪伴中"
            return {"reacted": False, "reason": "below_threshold", "diff": diff}

        lock = self._state.get_chat_lock()
        if lock.locked():
            return {"reacted": False, "reason": "busy"}

        async with lock:
            self._state.is_busy = True
            try:
                history = self._state.memory_mgr.get_recent_messages(min(6, cfg.memory.max_short_term_turns))
                system_prompt = self._state.memory_mgr.build_system_prompt(
                    enable_long_term=cfg.memory.enable_long_term,
                    query="螢幕 遊戲 影片 陪伴",
                    max_facts=min(8, cfg.memory.max_retrieved_facts),
                )
                reply = await self._state.ai_service.chat(
                    cfg=cfg,
                    system_prompt=system_prompt,
                    history=history,
                    user_text=cfg.vision.watch_prompt,
                    screenshot=shot,
                    recent_images=self._state.get_recent_images(cfg),
                )
                if "[SKIP]" in reply.text.upper() or len(reply.text.strip()) < 2:
                    self._last_status = "AI 判斷無須打擾，繼續安靜陪伴"
                    return {"reacted": False, "reason": "ai_skipped", "diff": diff}

                self._state.remember_screenshot(cfg, shot, "陪看畫面")

                self._last_react_ts = time.monotonic()
                self._last_status = f"已主動搭話（變化 {diff:.1%}）"
                bot_record = self._state.memory_mgr.add_message(
                    "assistant", reply.text, emotion=reply.emotion, has_screenshot=True
                )
                tts_segments = (
                    split_tts_segments(reply.text)
                    if (cfg.tts.enabled and cfg.tts.mode != "off" and not cfg.tts.muted)
                    else []
                )
                payload = {
                    "assistant_message": bot_record.model_dump(),
                    "text": reply.text,
                    "emotion": reply.emotion,
                    "tts_segments": tts_segments,
                    "diff": round(diff, 4),
                    "screenshot_meta": {"width": shot.width, "height": shot.height},
                }
                await self._state.ws_hub.broadcast("watch_reaction", payload)
                return {"reacted": True, **payload}
            except AIServiceError as exc:
                self._last_status = f"陪看分析暫停：{exc}"
                logger.debug("Watch companion AI warning: %s", exc)
                return {"reacted": False, "reason": "ai_error", "detail": str(exc)}
            except Exception as exc:
                self._last_status = f"陪看錯誤：{exc}"
                logger.debug("Watch companion error: %s", exc)
                return {"reacted": False, "reason": "error", "detail": str(exc)}
            finally:
                self._state.is_busy = False
