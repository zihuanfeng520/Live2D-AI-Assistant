"""Local FastAPI server (127.0.0.1 only) providing REST API, WebSocket events, and allowlisted assets."""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
import json
import logging
import mimetypes
import re
import time
import uuid
import webbrowser
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Set, Tuple
from urllib.parse import unquote, urlparse

from fastapi import FastAPI, File, HTTPException, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
import httpx
from pydantic import BaseModel, Field

from app import __version__ as APP_VERSION
from app.ai_service import AIService, AIServiceError, VALID_EMOTIONS, extract_dance_tag, parse_ai_response
from app.billing_service import query_active_balances
from app.attachments import (
    MAX_ATTACHMENTS_PER_TURN,
    StagedAttachment,
    build_attachment_prompt_and_memory,
    parse_attachment_bytes,
    read_windows_clipboard_files,
)
from app.character_cards import CharacterCard, CharacterCardManager
from app.computer_control import ComputerControlService
from app.config import ConfigManager
from app.dance_manager import DanceManager
from app.local_sovits import LocalSoVITSManager
from app.memory import MemoryManager
from app.model_manager import ModelManager
from app.paths import get_assets_root, get_data_dir, get_frontend_dir
from app.security import SecretVault, resolve_safe_asset
from app.stt_service import STTError, STTService
from app.tts_service import TTSError, TTSService, split_tts_segments
from app.vision import ScreenshotPayload, capture_desktop_screenshot, encode_image_for_vision, get_display_resolution_presets
from app.watch_companion import WatchCompanionService
from app.win32_helper import get_autostart_enabled, set_autostart_enabled

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Request Schemas
# ---------------------------------------------------------------------------
class ChatRequest(BaseModel):
    message: str = ""
    include_screenshot: bool = False
    confirmed_vision: bool = False
    staged_screenshot_id: Optional[str] = None
    attachment_ids: List[str] = Field(default_factory=list)


class VisionTriggerRequest(BaseModel):
    prompt: Optional[str] = None
    confirmed: bool = False


class TTSRequest(BaseModel):
    text: str


class TTSCloneRequest(BaseModel):
    provider: str


class OpenUrlRequest(BaseModel):
    url: str


class ControlStartRequest(BaseModel):
    goal: str


class ControlConfirmRequest(BaseModel):
    confirm_id: str
    approved: bool


class SecretUpdateRequest(BaseModel):
    gemini_api_key: Optional[str] = None
    nvidia_api_key: Optional[str] = None
    deepseek_api_key: Optional[str] = None
    openai_api_key: Optional[str] = None
    local_llm_api_key: Optional[str] = None
    custom_api_key: Optional[str] = None
    remote_tts_token: Optional[str] = None
    fish_api_key: Optional[str] = None
    siliconflow_api_key: Optional[str] = None
    minimax_api_key: Optional[str] = None


class EditionRequest(BaseModel):
    edition: str


class PersonaUpdateRequest(BaseModel):
    name: Optional[str] = None
    user_nickname: Optional[str] = None
    background: Optional[str] = None
    speaking_style: Optional[str] = None
    extra_instructions: Optional[str] = None


class FactCreateRequest(BaseModel):
    content: str
    category: str = "fact"


class FactUpdateRequest(BaseModel):
    content: str
    category: Optional[str] = None


class ModelActionRequest(BaseModel):
    model_id: str
    force: bool = False


class CharacterActivateRequest(BaseModel):
    card_id: str
    model_id: Optional[str] = None


class HitRect(BaseModel):
    x: float
    y: float
    width: float
    height: float


class HitRectsUpdate(BaseModel):
    rects: List[HitRect]


# ---------------------------------------------------------------------------
# Desktop Host Callback Bridge
# ---------------------------------------------------------------------------
class DesktopBridgeHooks:
    """Optional hooks attached when running inside the PyQt6 desktop overlay window."""

    def __init__(self) -> None:
        self.is_desktop_app: bool = False
        self.toggle_desktop_mode: Optional[Callable[[Optional[bool]], None]] = None
        self.toggle_ghost_mode: Optional[Callable[[Optional[bool]], None]] = None
        self.toggle_minimal_mode: Optional[Callable[[Optional[bool]], None]] = None
        self.toggle_fullscreen: Optional[Callable[[Optional[bool]], None]] = None
        self.set_always_on_top: Optional[Callable[[bool], None]] = None
        self.update_hit_rects: Optional[Callable[[List[dict]], None]] = None
        self.open_in_browser: Optional[Callable[[], None]] = None
        self.start_move: Optional[Callable[[], None]] = None
        self.start_resize: Optional[Callable[[], None]] = None
        self.minimize_window: Optional[Callable[[], None]] = None
        self.quit_app: Optional[Callable[[], None]] = None
        self.reload_hotkeys: Optional[Callable[[], None]] = None
        self.show_guide_highlight: Optional[Callable[[int, int, int, int, str], None]] = None
        self.hide_guide_highlight: Optional[Callable[[], None]] = None


class WebSocketHub:
    """Broadcasts real-time desktop/hotkey/download events to all connected UI clients."""

    def __init__(self) -> None:
        self._clients: Set[WebSocket] = set()
        self._loop: Optional[asyncio.AbstractEventLoop] = None

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    async def connect(self, ws: WebSocket) -> None:
        await ws.accept()
        self._clients.add(ws)

    def disconnect(self, ws: WebSocket) -> None:
        self._clients.discard(ws)

    async def broadcast(self, event_type: str, payload: Optional[Dict[str, Any]] = None) -> None:
        msg = {"type": event_type, "payload": payload or {}}
        dead: List[WebSocket] = []
        for ws in list(self._clients):
            try:
                await ws.send_json(msg)
            except Exception:
                dead.append(ws)
        for ws in dead:
            self._clients.discard(ws)

    def broadcast_threadsafe(self, event_type: str, payload: Optional[Dict[str, Any]] = None) -> None:
        if self._loop and self._loop.is_running():
            asyncio.run_coroutine_threadsafe(self.broadcast(event_type, payload), self._loop)


# ---------------------------------------------------------------------------
# FastAPI Application Factory
# ---------------------------------------------------------------------------
class AppState:
    def __init__(self) -> None:
        self.vault = SecretVault()
        self.config_mgr = ConfigManager()
        self.memory_mgr = MemoryManager()
        self.ai_service = AIService(self.vault)
        self.stt_service = STTService()
        self.local_sovits_mgr = LocalSoVITSManager()
        self.tts_service = TTSService(self.vault, local_sovits_mgr=self.local_sovits_mgr)
        self.model_mgr = ModelManager()
        self.character_mgr = CharacterCardManager()
        self.dance_mgr = DanceManager()
        self.watch_service = WatchCompanionService(self)
        self.control_service = ComputerControlService(self)
        self.ws_hub = WebSocketHub()
        self.desktop = DesktopBridgeHooks()
        self._chat_lock: Optional[asyncio.Lock] = None
        self.is_busy = False
        # In-memory only staged freeze-frame screenshots, attachments & optional recent image memory (never written to disk)
        self._staged_screenshots: Dict[str, ScreenshotPayload] = {}
        self._staged_attachments: Dict[str, StagedAttachment] = {}
        self._recent_screenshots: List[Tuple[str, ScreenshotPayload]] = []

    def get_recent_images(self, cfg: Any) -> List[Tuple[str, ScreenshotPayload]]:
        limit = int(getattr(cfg.vision, "recent_image_memory_count", 0) or 0)
        if limit <= 0 or not cfg.vision.enabled:
            self._recent_screenshots.clear()
            return []
        return list(self._recent_screenshots[-limit:])

    def remember_screenshot(self, cfg: Any, shot: Optional[ScreenshotPayload], source_label: str = "對話截圖") -> None:
        limit = int(getattr(cfg.vision, "recent_image_memory_count", 0) or 0)
        if limit <= 0 or shot is None:
            if limit <= 0:
                self._recent_screenshots.clear()
            return
        stamp = time.strftime("%H:%M:%S")
        self._recent_screenshots.append((f"{stamp} {source_label}", shot))
        if len(self._recent_screenshots) > limit:
            self._recent_screenshots = self._recent_screenshots[-limit:]

    def clear_recent_screenshots(self) -> None:
        self._recent_screenshots.clear()

    def get_chat_lock(self) -> asyncio.Lock:
        if self._chat_lock is None:
            self._chat_lock = asyncio.Lock()
        return self._chat_lock


def create_app(state: Optional[AppState] = None) -> FastAPI:
    st = state or AppState()

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        st.ws_hub.bind_loop(asyncio.get_running_loop())
        st.watch_service.start()
        yield
        await st.watch_service.stop()
        if st.control_service.get_status().get("running"):
            await st.control_service.stop_task("應用程式關閉")
        st.local_sovits_mgr.stop_service()

    app = FastAPI(title="Hanser Desktop Character Assistant", version=APP_VERSION, lifespan=lifespan)
    app.state.hanser = st

    # Strictly allow only localhost origins
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://127.0.0.1", "http://localhost"],
        allow_origin_regex=r"^http://(127\.0\.0\.1|localhost)(:\d+)?$",
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    # -----------------------------------------------------------------------
    # Bootstrap & Diagnostics
    # -----------------------------------------------------------------------
    @app.get("/api/health")
    async def health() -> dict:
        return {"status": "ok", "desktop_app": st.desktop.is_desktop_app, "busy": st.is_busy}

    @app.get("/api/bootstrap")
    async def bootstrap() -> dict:
        cfg = st.config_mgr.config
        cfg_dict = cfg.model_dump()
        # Reflect real Windows Registry auto-start status
        cfg_dict["system"]["auto_start"] = get_autostart_enabled()
        cards = st.character_mgr.list_cards()
        active_card = st.character_mgr.get_card(cfg.character.active_character_id) or (cards[0] if cards else None)
        idle_voices = st.character_mgr.discover_idle_voices_for_card(active_card)
        return {
            "config": cfg_dict,
            "provider_summary": cfg.active_provider_summary(),
            "secrets": st.vault.masked_status(),
            "persona": st.memory_mgr.data.persona.model_dump(),
            "recent_messages": [m.model_dump() for m in st.memory_mgr.data.short_term[-30:]],
            "pmx_models": st.model_mgr.discover_pmx_models(),
            "vmd_motions": st.model_mgr.discover_vmd_motions(),
            "idle_voices": idle_voices,
            "character_cards": [c.model_dump() for c in cards],
            "active_character_id": active_card.id if active_card else cfg.character.active_character_id,
            "dances": st.dance_mgr.list_dances(),
            "journals": [j.model_dump() for j in st.memory_mgr.data.journals[:20]],
            "watch_status": st.watch_service.get_status(),
            "control_status": st.control_service.get_status(),
            "desktop_app": st.desktop.is_desktop_app,
            "app_version": APP_VERSION,
        }

    # -----------------------------------------------------------------------
    # Autonomous Computer Control (Plan B: Vision + Windows UIA + SendInput)
    # -----------------------------------------------------------------------
    @app.get("/api/control/status")
    async def control_status() -> dict:
        return st.control_service.get_status()

    @app.post("/api/control/start")
    async def control_start(req: ControlStartRequest) -> dict:
        try:
            return await st.control_service.start_task(req.goal)
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc))
        except (ValueError, RuntimeError) as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/control/stop")
    async def control_stop() -> dict:
        return await st.control_service.stop_task("使用者點擊停止按鈕")

    @app.post("/api/control/resume")
    async def control_resume() -> dict:
        try:
            return await st.control_service.resume_task()
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc))
        except (ValueError, RuntimeError) as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.get("/api/system/display-info")
    async def system_display_info() -> dict:
        return get_display_resolution_presets()

    @app.post("/api/control/confirm")
    async def control_confirm(req: ControlConfirmRequest) -> dict:
        return await st.control_service.resolve_confirmation(req.confirm_id, req.approved)

    @app.get("/api/control/uia-preview")
    async def control_uia_preview() -> dict:
        from app.win32_control import find_visible_password_manager_rects, inspect_foreground_uia_elements, list_monitors
        all_screens = bool(st.config_mgr.config.device_control.multi_monitor)
        title, els, blocked = await asyncio.to_thread(inspect_foreground_uia_elements, 40, 6, all_screens)
        pwd_rects = await asyncio.to_thread(find_visible_password_manager_rects)
        return {
            "window_title": title,
            "password_manager_blocked": blocked,
            "side_by_side_password_windows": len(pwd_rects),
            "monitors": list_monitors(),
            "element_count": len(els),
            "elements": [
                {
                    "id": e.element_id,
                    "type": e.control_type,
                    "name": e.name,
                    "x": e.x,
                    "y": e.y,
                    "is_password": e.is_password,
                }
                for e in els[:25]
            ],
        }

    def _parse_semver(ver: str) -> tuple:
        cleaned = (ver or "").strip().lstrip("vV")
        base = cleaned.split("-", 1)[0]
        parts = []
        for token in base.split("."):
            digits = "".join(ch for ch in token if ch.isdigit())
            parts.append(int(digits) if digits else 0)
        while len(parts) < 3:
            parts.append(0)
        return tuple(parts[:3])

    @app.get("/api/system/check-update")
    async def check_system_update(manual: bool = False) -> dict:
        cfg = st.config_mgr.config
        current_ver = APP_VERSION
        skipped_ver = (cfg.system.skipped_update_version or "").strip()
        repo_api = "https://api.github.com/repos/zihuanfeng520/Live2D-AI-Assistant/releases/latest"
        fallback_url = "https://github.com/zihuanfeng520/Live2D-AI-Assistant/releases"
        try:
            async with httpx.AsyncClient(timeout=6.0, follow_redirects=True) as client:
                resp = await client.get(
                    repo_api,
                    headers={
                        "Accept": "application/vnd.github+json",
                        "User-Agent": f"Live2D-AI-Assistant/{current_ver}",
                    },
                )
            if resp.status_code != 200:
                return {
                    "ok": False,
                    "current_version": current_ver,
                    "has_update": False,
                    "skipped": False,
                    "should_prompt": False,
                    "release_url": fallback_url,
                    "error": f"GitHub API 回應 HTTP {resp.status_code}",
                }
            data = resp.json()
            latest_tag = str(data.get("tag_name") or "").strip()
            latest_ver = latest_tag.lstrip("vV")
            release_url = str(data.get("html_url") or fallback_url).strip()
            release_name = str(data.get("name") or latest_tag).strip()
            release_notes = str(data.get("body") or "").strip()[:1200]
            published_at = str(data.get("published_at") or "").strip()
            download_url = release_url
            for asset in data.get("assets") or []:
                aname = str(asset.get("name") or "").lower()
                aurl = str(asset.get("browser_download_url") or "").strip()
                if aurl and ("windows" in aname or aname.endswith(".zip")):
                    download_url = aurl
                    break
            has_update = bool(latest_tag) and (_parse_semver(latest_ver) > _parse_semver(current_ver))
            is_skipped = (
                bool(skipped_ver)
                and latest_tag.lower().lstrip("v") == skipped_ver.lower().lstrip("v")
            )
            should_prompt = has_update and (manual or not is_skipped)
            return {
                "ok": True,
                "current_version": current_ver,
                "latest_version": latest_ver,
                "latest_tag": latest_tag,
                "has_update": has_update,
                "skipped": is_skipped,
                "should_prompt": should_prompt,
                "release_name": release_name,
                "release_notes": release_notes,
                "release_url": release_url,
                "download_url": download_url,
                "published_at": published_at,
            }
        except Exception as exc:
            return {
                "ok": False,
                "current_version": current_ver,
                "has_update": False,
                "skipped": False,
                "should_prompt": False,
                "release_url": fallback_url,
                "error": f"無法連線檢查更新（{type(exc).__name__}）",
            }

    # -----------------------------------------------------------------------
    # API Credit / Balance Query
    # -----------------------------------------------------------------------
    @app.get("/api/billing/balance")
    async def billing_balance_endpoint() -> dict:
        return await query_active_balances(st.config_mgr.config, st.vault)

    # -----------------------------------------------------------------------
    # Chat & Vision
    # -----------------------------------------------------------------------
    @app.post("/api/chat")
    async def chat_endpoint(req: ChatRequest) -> dict:
        raw_msg = (req.message or "").strip()
        has_attachments = any(aid in st._staged_attachments for aid in (req.attachment_ids or []))
        if not raw_msg and not has_attachments and not req.include_screenshot and not req.staged_screenshot_id:
            raise HTTPException(status_code=400, detail="訊息內容不能為空。")

        cfg = st.config_mgr.config
        has_staged = bool(req.staged_screenshot_id and req.staged_screenshot_id in st._staged_screenshots)
        wants_screenshot = has_staged or req.include_screenshot or ("+截圖" in raw_msg) or ("+截图" in raw_msg)
        clean_msg = raw_msg.replace("+截圖", "").replace("+截图", "").strip()
        if wants_screenshot and not clean_msg and not has_attachments:
            clean_msg = cfg.vision.default_f2_prompt
        elif has_attachments and not clean_msg:
            clean_msg = "請幫我查看並說明這些附加的檔案或圖片內容。"

        if wants_screenshot and not cfg.vision.enabled:
            raise HTTPException(
                status_code=400, detail="視覺分析目前已在設定中關閉，請先開啟後再使用截圖功能。"
            )

        provider_info = cfg.active_provider_summary()
        if wants_screenshot and cfg.vision.confirm_before_send and not req.confirmed_vision:
            return {
                "requires_vision_confirmation": True,
                "provider_summary": provider_info,
                "pending_message": raw_msg,
                "staged_screenshot_id": req.staged_screenshot_id if has_staged else None,
                "notice": (
                    f"即將傳送剛才定格的螢幕畫面至 {provider_info['provider_label']} ({provider_info['model']})，截圖僅存於記憶體不會寫入硬碟。"
                    if has_staged
                    else f"即將擷取目前螢幕畫面並傳送至 {provider_info['provider_label']} ({provider_info['model']})，截圖僅存於記憶體不會寫入硬碟。"
                ),
            }

        async with st.get_chat_lock():
            st.is_busy = True
            await st.ws_hub.broadcast("assistant_state", {"state": "thinking"})
            screenshot_payload = None
            try:
                if wants_screenshot:
                    if req.staged_screenshot_id and req.staged_screenshot_id in st._staged_screenshots:
                        screenshot_payload = st._staged_screenshots.pop(req.staged_screenshot_id)
                    else:
                        screenshot_payload = await asyncio.to_thread(
                            capture_desktop_screenshot,
                            cfg.vision.max_width,
                            cfg.vision.jpeg_quality,
                        )

                attached_items: List[StagedAttachment] = []
                for aid in (req.attachment_ids or []):
                    item = st._staged_attachments.pop(aid, None)
                    if item is not None:
                        attached_items.append(item)

                llm_user_text, memory_user_text, extra_images, extra_pdfs = build_attachment_prompt_and_memory(
                    clean_msg, attached_items
                )

                history = st.memory_mgr.get_recent_messages(cfg.memory.max_short_term_turns)
                system_prompt = st.memory_mgr.build_system_prompt(
                    enable_long_term=cfg.memory.enable_long_term,
                    query=clean_msg,
                    max_facts=cfg.memory.max_retrieved_facts,
                    available_dances=st.dance_mgr.list_dances(),
                    ui_language=cfg.system.ui_language,
                )

                reply = await st.ai_service.chat(
                    cfg=cfg,
                    system_prompt=system_prompt,
                    history=history,
                    user_text=llm_user_text,
                    screenshot=screenshot_payload,
                    recent_images=st.get_recent_images(cfg),
                    extra_images=extra_images,
                    extra_pdfs=extra_pdfs,
                )
                if screenshot_payload is not None:
                    st.remember_screenshot(cfg, screenshot_payload, "對話截圖")
                elif extra_images:
                    st.remember_screenshot(cfg, extra_images[0], "附加圖片")

                user_record = st.memory_mgr.add_message(
                    "user", memory_user_text, has_screenshot=(wants_screenshot or bool(extra_images))
                )
                bot_record = st.memory_mgr.add_message(
                    "assistant", reply.text, emotion=reply.emotion
                )

                saved_facts = []
                if cfg.memory.enable_long_term:
                    for fact_text in reply.remembered_facts:
                        saved_facts.append(st.memory_mgr.add_fact(fact_text, category="user_info").model_dump())

                # Auto-summarize older turns if short-term history exceeds threshold
                compacted = False
                if (
                    cfg.memory.enable_long_term
                    and len(st.memory_mgr.data.short_term) >= cfg.memory.auto_summarize_threshold
                ):
                    older = st.memory_mgr.data.short_term[:-12]
                    summary_txt, extra_facts = await st.ai_service.summarize_memory(cfg, older)
                    if summary_txt:
                        st.memory_mgr.apply_compaction(summary_txt, extra_facts, keep_recent_messages=12)
                        compacted = True

                tts_segments = (
                    split_tts_segments(reply.text)
                    if (cfg.tts.enabled and cfg.tts.mode != "off" and not cfg.tts.muted)
                    else []
                )

                return {
                    "user_message": user_record.model_dump(),
                    "assistant_message": bot_record.model_dump(),
                    "emotion": reply.emotion,
                    "dance_id": reply.dance_id,
                    "tts_segments": tts_segments,
                    "remembered_facts": saved_facts,
                    "compacted": compacted,
                    "provider_summary": provider_info,
                    "screenshot_meta": (
                        {
                            "width": screenshot_payload.width,
                            "height": screenshot_payload.height,
                            "kb": max(1, screenshot_payload.byte_size // 1024),
                        }
                        if screenshot_payload
                        else None
                    ),
                }
            except AIServiceError as exc:
                raise HTTPException(status_code=502, detail=str(exc))
            except Exception as exc:
                logger.exception("Unexpected error during chat")
                raise HTTPException(status_code=500, detail=f"對話處理發生錯誤：{exc}")
            finally:
                st.is_busy = False
                await st.ws_hub.broadcast("assistant_state", {"state": "idle"})

    @app.post("/api/vision/stage")
    async def vision_stage() -> dict:
        """Captures the current screen immediately in RAM and returns a lightweight thumbnail preview."""
        cfg = st.config_mgr.config
        if not cfg.vision.enabled:
            raise HTTPException(status_code=400, detail="視覺分析目前已在設定中關閉，請先開啟後再使用截圖功能。")
        try:
            payload = await asyncio.to_thread(
                capture_desktop_screenshot,
                cfg.vision.max_width,
                cfg.vision.jpeg_quality,
            )
            import io
            from PIL import Image

            def _make_thumb(jpeg_bytes: bytes) -> str:
                with Image.open(io.BytesIO(jpeg_bytes)) as im:
                    thumb = encode_image_for_vision(im, max_width=180, jpeg_quality=68)
                    return f"data:image/jpeg;base64,{thumb.base64_str}"

            thumb_url = await asyncio.to_thread(_make_thumb, payload.jpeg_bytes)
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"擷取定格畫面失敗：{exc}")

        sid = uuid.uuid4().hex[:12]
        # Keep at most 3 recent staged frames in RAM
        while len(st._staged_screenshots) >= 3:
            oldest_key = next(iter(st._staged_screenshots))
            st._staged_screenshots.pop(oldest_key, None)
        st._staged_screenshots[sid] = payload
        return {
            "screenshot_id": sid,
            "width": payload.width,
            "height": payload.height,
            "kb": max(1, payload.byte_size // 1024),
            "thumbnail_data_url": thumb_url,
        }

    @app.delete("/api/vision/stage/{screenshot_id}")
    async def vision_unstage(screenshot_id: str) -> dict:
        removed = st._staged_screenshots.pop(screenshot_id, None) is not None
        return {"removed": removed}

    # -----------------------------------------------------------------------
    # Multi-File & Clipboard Attachments (Documents + Images, RAM-only)
    # -----------------------------------------------------------------------
    @app.post("/api/attachments/upload")
    async def attachments_upload(files: List[UploadFile] = File(...)) -> dict:
        if not files:
            raise HTTPException(status_code=400, detail="未選擇任何檔案。")
        cfg = st.config_mgr.config
        added = []
        errors = []
        for f in files[:MAX_ATTACHMENTS_PER_TURN]:
            try:
                raw = await f.read()
                item = await asyncio.to_thread(
                    parse_attachment_bytes,
                    f.filename or "attachment",
                    raw,
                    f.content_type or "",
                    max(1280, int(cfg.vision.max_width or 1600)),
                    max(80, int(cfg.vision.jpeg_quality or 86)),
                )
                while len(st._staged_attachments) >= 16:
                    oldest_k = next(iter(st._staged_attachments))
                    st._staged_attachments.pop(oldest_k, None)
                st._staged_attachments[item.id] = item
                added.append(item.to_public_dict())
            except Exception as exc:
                errors.append(f"{f.filename or '檔案'}：{exc}")
        if not added and errors:
            raise HTTPException(status_code=400, detail="；".join(errors[:3]))
        return {"attachments": added, "errors": errors}

    @app.post("/api/attachments/clipboard")
    async def attachments_from_clipboard() -> dict:
        """Reads multi-file selections copied in Windows Explorer (CF_HDROP) or clipboard bitmap images."""
        cfg = st.config_mgr.config
        raw_items = await asyncio.to_thread(read_windows_clipboard_files)
        if not raw_items:
            return {"attachments": [], "errors": []}
        added = []
        errors = []
        for fname, raw, ctype in raw_items[:MAX_ATTACHMENTS_PER_TURN]:
            try:
                item = await asyncio.to_thread(
                    parse_attachment_bytes,
                    fname,
                    raw,
                    ctype,
                    max(1280, int(cfg.vision.max_width or 1600)),
                    max(80, int(cfg.vision.jpeg_quality or 86)),
                )
                while len(st._staged_attachments) >= 16:
                    oldest_k = next(iter(st._staged_attachments))
                    st._staged_attachments.pop(oldest_k, None)
                st._staged_attachments[item.id] = item
                added.append(item.to_public_dict())
            except Exception as exc:
                errors.append(f"{fname}：{exc}")
        return {"attachments": added, "errors": errors}

    @app.delete("/api/attachments/{attachment_id}")
    async def attachment_delete(attachment_id: str) -> dict:
        removed = st._staged_attachments.pop(attachment_id, None) is not None
        return {"removed": removed}

    @app.delete("/api/attachments")
    async def attachments_clear() -> dict:
        cnt = len(st._staged_attachments)
        st._staged_attachments.clear()
        return {"cleared": cnt}

    @app.post("/api/vision/analyze")
    async def vision_analyze(req: VisionTriggerRequest) -> dict:
        cfg = st.config_mgr.config
        prompt = (req.prompt or "").strip() or cfg.vision.default_f2_prompt
        return await chat_endpoint(
            ChatRequest(message=prompt, include_screenshot=True, confirmed_vision=req.confirmed)
        )

    @app.post("/api/chat/stream")
    async def chat_stream_endpoint(req: ChatRequest):
        """
        SSE Streaming chat endpoint:
          - event: emotion   -> immediate emotion tag extracted from start of stream
          - event: delta     -> incremental visible reply text
          - event: sentence  -> complete spoken sentence ready for immediate TTS synthesis
          - event: done      -> final persisted messages, facts, and metadata
          - event: confirm   -> vision confirmation required before capturing screenshot
          - event: error     -> user-friendly error message
        """
        raw_msg = (req.message or "").strip()
        has_attachments = any(aid in st._staged_attachments for aid in (req.attachment_ids or []))
        if not raw_msg and not has_attachments and not req.include_screenshot and not req.staged_screenshot_id:
            raise HTTPException(status_code=400, detail="訊息內容不能為空。")

        cfg = st.config_mgr.config
        has_staged = bool(req.staged_screenshot_id and req.staged_screenshot_id in st._staged_screenshots)
        wants_screenshot = has_staged or req.include_screenshot or ("+截圖" in raw_msg) or ("+截图" in raw_msg)
        clean_msg = raw_msg.replace("+截圖", "").replace("+截图", "").strip()
        if wants_screenshot and not clean_msg and not has_attachments:
            clean_msg = cfg.vision.default_f2_prompt
        elif has_attachments and not clean_msg:
            clean_msg = "請幫我查看並說明這些附加的檔案或圖片內容。"

        if wants_screenshot and not cfg.vision.enabled:
            raise HTTPException(
                status_code=400, detail="視覺分析目前已在設定中關閉，請先開啟後再使用截圖功能。"
            )

        provider_info = cfg.active_provider_summary()

        def _sse(event: str, data: dict) -> str:
            return f"event: {event}\ndata: {json.dumps(data, ensure_ascii=False)}\n\n"

        async def event_generator():
            if wants_screenshot and cfg.vision.confirm_before_send and not req.confirmed_vision:
                yield _sse(
                    "confirm",
                    {
                        "requires_vision_confirmation": True,
                        "provider_summary": provider_info,
                        "pending_message": raw_msg,
                        "staged_screenshot_id": req.staged_screenshot_id if has_staged else None,
                        "notice": (
                            f"即將傳送剛才定格的螢幕畫面至 {provider_info['provider_label']} ({provider_info['model']})，截圖僅存於記憶體不會寫入硬碟。"
                            if has_staged
                            else f"即將擷取目前螢幕畫面並傳送至 {provider_info['provider_label']} ({provider_info['model']})，截圖僅存於記憶體不會寫入硬碟。"
                        ),
                    },
                )
                return

            async with st.get_chat_lock():
                st.is_busy = True
                await st.ws_hub.broadcast("assistant_state", {"state": "thinking"})
                screenshot_payload = None
                try:
                    if wants_screenshot:
                        if req.staged_screenshot_id and req.staged_screenshot_id in st._staged_screenshots:
                            screenshot_payload = st._staged_screenshots.pop(req.staged_screenshot_id)
                        else:
                            screenshot_payload = await asyncio.to_thread(
                                capture_desktop_screenshot,
                                cfg.vision.max_width,
                                cfg.vision.jpeg_quality,
                            )

                    attached_items: List[StagedAttachment] = []
                    for aid in (req.attachment_ids or []):
                        item = st._staged_attachments.pop(aid, None)
                        if item is not None:
                            attached_items.append(item)

                    llm_user_text, memory_user_text, extra_images, extra_pdfs = build_attachment_prompt_and_memory(
                        clean_msg, attached_items
                    )

                    history = st.memory_mgr.get_recent_messages(cfg.memory.max_short_term_turns)
                    system_prompt = st.memory_mgr.build_system_prompt(
                        enable_long_term=cfg.memory.enable_long_term,
                        query=clean_msg,
                        max_facts=cfg.memory.max_retrieved_facts,
                        available_dances=st.dance_mgr.list_dances(),
                        ui_language=cfg.system.ui_language,
                    )
                    tts_active = cfg.tts.enabled and cfg.tts.mode != "off" and not cfg.tts.muted

                    full_raw = ""
                    header_resolved = False
                    header_buf = ""
                    in_bracket_tag = False
                    bracket_buf = ""
                    sentence_buf = ""
                    emitted_emotion = "neutral"

                    def _pop_sentences(buf: str, flush_all: bool = False):
                        emitted = []
                        rest = buf
                        if not flush_all:
                            # Split immediately on Chinese/English sentence enders or long comma clause
                            while True:
                                m = re.search(r"[。！？!?；;\n]", rest)
                                if m:
                                    cut = m.end()
                                    seg = rest[:cut].strip()
                                    rest = rest[cut:]
                                    if seg:
                                        emitted.append(seg)
                                    continue
                                if len(rest) >= 38:
                                    mc = re.search(r"[，,、]", rest[14:])
                                    if mc:
                                        cut = 14 + mc.end()
                                        seg = rest[:cut].strip()
                                        rest = rest[cut:]
                                        if seg:
                                            emitted.append(seg)
                                        continue
                                break
                        else:
                            if rest.strip():
                                emitted.append(rest.strip())
                            rest = ""
                        return emitted, rest

                    async for chunk in st.ai_service.chat_stream(
                        cfg=cfg,
                        system_prompt=system_prompt,
                        history=history,
                        user_text=llm_user_text,
                        screenshot=screenshot_payload,
                        recent_images=st.get_recent_images(cfg),
                        extra_images=extra_images,
                        extra_pdfs=extra_pdfs,
                    ):
                        full_raw += chunk
                        visible_piece = ""

                        if not header_resolved:
                            header_buf += chunk
                            stripped = header_buf.lstrip()
                            if stripped.startswith("["):
                                end_idx = stripped.find("]")
                                if end_idx == -1 and len(stripped) < 32:
                                    continue  # wait for closing ']' of [emotion:...]
                                if end_idx != -1:
                                    tag = stripped[: end_idx + 1]
                                    m_em = re.match(r"\[emotion\s*:\s*([a-zA-Z_]+)\]", tag, re.IGNORECASE)
                                    if m_em and m_em.group(1).lower() in VALID_EMOTIONS:
                                        emitted_emotion = m_em.group(1).lower()
                                        visible_piece = stripped[end_idx + 1 :].lstrip()
                                    else:
                                        visible_piece = stripped
                                else:
                                    visible_piece = header_buf
                                header_resolved = True
                                yield _sse("emotion", {"emotion": emitted_emotion})
                            elif len(stripped) >= 1:
                                header_resolved = True
                                visible_piece = header_buf
                                yield _sse("emotion", {"emotion": emitted_emotion})
                        else:
                            visible_piece = chunk

                        # Filter any trailing [remember:...] or [dance:...] tag before emitting to UI/TTS
                        clean_out = ""
                        for ch in visible_piece:
                            if in_bracket_tag:
                                bracket_buf += ch
                                if ch == "]":
                                    low_b = bracket_buf.lower()
                                    if not (low_b.startswith("[remember") or low_b.startswith("[dance")):
                                        clean_out += bracket_buf
                                    in_bracket_tag = False
                                    bracket_buf = ""
                            elif ch == "[":
                                in_bracket_tag = True
                                bracket_buf = "["
                            else:
                                clean_out += ch

                        if clean_out:
                            yield _sse("delta", {"text": clean_out})
                            if tts_active:
                                sentence_buf += clean_out
                                ready_segs, sentence_buf = _pop_sentences(sentence_buf, flush_all=False)
                                for s in ready_segs:
                                    for sub in split_tts_segments(s):
                                        yield _sse("sentence", {"text": sub})

                    # Flush any remaining text / buffered non-remember bracket
                    tail = ""
                    if not header_resolved and header_buf:
                        tail += header_buf
                    if in_bracket_tag and bracket_buf and not (
                        bracket_buf.lower().startswith("[remember") or bracket_buf.lower().startswith("[dance")
                    ):
                        tail += bracket_buf
                    if tail:
                        yield _sse("delta", {"text": tail})
                        if tts_active:
                            sentence_buf += tail

                    if tts_active and sentence_buf.strip():
                        ready_segs, _ = _pop_sentences(sentence_buf, flush_all=True)
                        for s in ready_segs:
                            for sub in split_tts_segments(s):
                                yield _sse("sentence", {"text": sub})

                    cleaned_text, parsed_emotion, facts = parse_ai_response(full_raw)
                    dance_id = extract_dance_tag(full_raw)
                    if not cleaned_text:
                        cleaned_text = "嗯？我剛剛好像走神了一下下，可以再說一次嗎？"
                    final_emotion = emitted_emotion if emitted_emotion != "neutral" else parsed_emotion

                    user_record = st.memory_mgr.add_message(
                        "user", memory_user_text, has_screenshot=(wants_screenshot or bool(extra_images))
                    )
                    if screenshot_payload is not None:
                        st.remember_screenshot(cfg, screenshot_payload, "對話截圖")
                    elif extra_images:
                        st.remember_screenshot(cfg, extra_images[0], "附加圖片")
                    bot_record = st.memory_mgr.add_message(
                        "assistant", cleaned_text, emotion=final_emotion
                    )

                    saved_facts = []
                    if cfg.memory.enable_long_term:
                        for fact_text in facts:
                            saved_facts.append(
                                st.memory_mgr.add_fact(fact_text, category="user_info").model_dump()
                            )

                    compacted = False
                    if (
                        cfg.memory.enable_long_term
                        and len(st.memory_mgr.data.short_term) >= cfg.memory.auto_summarize_threshold
                    ):
                        older = st.memory_mgr.data.short_term[:-12]
                        summary_txt, extra_facts = await st.ai_service.summarize_memory(cfg, older)
                        if summary_txt:
                            st.memory_mgr.apply_compaction(
                                summary_txt, extra_facts, keep_recent_messages=12
                            )
                            compacted = True

                    yield _sse(
                        "done",
                        {
                            "user_message": user_record.model_dump(),
                            "assistant_message": bot_record.model_dump(),
                            "emotion": final_emotion,
                            "dance_id": dance_id,
                            "remembered_facts": saved_facts,
                            "compacted": compacted,
                            "provider_summary": provider_info,
                            "screenshot_meta": (
                                {
                                    "width": screenshot_payload.width,
                                    "height": screenshot_payload.height,
                                    "kb": max(1, screenshot_payload.byte_size // 1024),
                                }
                                if screenshot_payload
                                else None
                            ),
                        },
                    )
                except AIServiceError as exc:
                    yield _sse("error", {"detail": str(exc)})
                except Exception as exc:
                    logger.exception("Unexpected error during streaming chat")
                    yield _sse("error", {"detail": f"串流對話處理發生錯誤：{exc}"})
                finally:
                    st.is_busy = False
                    await st.ws_hub.broadcast("assistant_state", {"state": "idle"})

        return StreamingResponse(
            event_generator(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    # -----------------------------------------------------------------------
    # Speech-to-Text (Voice Input)
    # -----------------------------------------------------------------------
    @app.post("/api/stt/transcribe")
    async def stt_transcribe(file: UploadFile = File(...)) -> dict:
        try:
            raw = await file.read()
            result = await st.stt_service.transcribe_bytes(
                st.config_mgr.config, raw, file.content_type or "audio/webm"
            )
            return result
        except STTError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            logger.exception("Unexpected STT error")
            raise HTTPException(status_code=500, detail=f"語音辨識發生錯誤：{exc}")

    @app.post("/api/stt/record-local")
    async def stt_record_local() -> dict:
        try:
            return await st.stt_service.record_and_transcribe_local(st.config_mgr.config)
        except STTError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            logger.exception("Local mic STT error")
            raise HTTPException(status_code=500, detail=f"本機麥克風辨識失敗：{exc}")

    # -----------------------------------------------------------------------
    # Text-to-Speech (Voice Output)
    # -----------------------------------------------------------------------
    @app.post("/api/tts/synthesize")
    async def tts_synthesize(req: TTSRequest) -> Response:
        if st.config_mgr.config.tts.muted:
            raise HTTPException(status_code=409, detail="目前為靜音模式，已略過語音合成。")
        try:
            result = await st.tts_service.synthesize(st.config_mgr.config, req.text)
            return Response(
                content=result.audio_bytes,
                media_type=result.media_type,
                headers={"X-TTS-Source": result.source},
            )
        except TTSError as exc:
            raise HTTPException(status_code=502, detail=str(exc))
        except Exception as exc:
            logger.exception("Unexpected TTS error")
            raise HTTPException(status_code=500, detail=f"語音合成發生錯誤：{exc}")

    @app.get("/api/tts/probe")
    async def tts_probe() -> dict:
        return await st.tts_service.probe_active(st.config_mgr.config)

    @app.post("/api/tts/clone-voice")
    async def tts_clone_voice(req: TTSCloneRequest) -> dict:
        try:
            res = await st.tts_service.clone_local_voice(st.config_mgr.config, req.provider)
            # Persist the newly cloned voice URI / ID immediately into config
            field = res.get("field")
            value = res.get("value")
            if field and value:
                updated = st.config_mgr.update({"tts": {field: value}})
                await st.ws_hub.broadcast("config_updated", updated.model_dump())
                res["config"] = updated.model_dump()
            return res
        except TTSError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        except Exception as exc:
            logger.exception("Unexpected voice clone error")
            raise HTTPException(status_code=500, detail=f"上傳克隆音色失敗：{exc}")

    # -----------------------------------------------------------------------
    # Configuration & Encrypted Secrets
    # -----------------------------------------------------------------------
    @app.get("/api/config")
    async def get_config() -> dict:
        return {
            "config": st.config_mgr.config.model_dump(),
            "provider_summary": st.config_mgr.config.active_provider_summary(),
        }

    @app.patch("/api/config")
    async def patch_config(request: Request) -> dict:
        patch = await request.json()
        try:
            updated = st.config_mgr.update(patch)
        except Exception as exc:
            raise HTTPException(status_code=422, detail=f"設定驗證失敗：{exc}")

        # Sync Windows auto-start registry when system.auto_start changed
        if "system" in patch and "auto_start" in patch["system"]:
            set_autostart_enabled(bool(updated.system.auto_start), get_assets_root())

        # Sync relevant desktop window properties immediately
        if st.desktop.is_desktop_app:
            if "window" in patch and "always_on_top" in patch["window"] and st.desktop.set_always_on_top:
                st.desktop.set_always_on_top(updated.window.always_on_top)
            if "window" in patch and "desktop_mode" in patch["window"] and st.desktop.toggle_desktop_mode:
                st.desktop.toggle_desktop_mode(updated.window.desktop_mode)
            if "window" in patch and "minimal_mode" in patch["window"] and st.desktop.toggle_minimal_mode:
                st.desktop.toggle_minimal_mode(updated.window.minimal_mode)
            if "ghost" in patch and "enabled" in patch["ghost"] and st.desktop.toggle_ghost_mode:
                st.desktop.toggle_ghost_mode(updated.ghost.enabled)
            if "hotkeys" in patch and st.desktop.reload_hotkeys:
                st.desktop.reload_hotkeys()

        await st.ws_hub.broadcast("config_updated", updated.model_dump())
        return {
            "config": updated.model_dump(),
            "provider_summary": updated.active_provider_summary(),
        }

    @app.post("/api/config/reload")
    async def reload_config() -> dict:
        reloaded = st.config_mgr.reload()
        await st.ws_hub.broadcast("config_updated", reloaded.model_dump())
        return {"config": reloaded.model_dump()}

    @app.post("/api/config/edition")
    async def set_edition(req: EditionRequest) -> dict:
        if req.edition not in ("desktop-text", "cloud-voice", "remote-voice", "full-local"):
            raise HTTPException(status_code=400, detail="無效的版本設定。")
        updated = st.config_mgr.apply_edition(req.edition)  # type: ignore[arg-type]
        await st.ws_hub.broadcast("config_updated", updated.model_dump())
        return {"config": updated.model_dump()}

    @app.get("/api/secrets")
    async def get_secrets_status() -> dict:
        return {"secrets": st.vault.masked_status()}

    @app.post("/api/secrets")
    async def update_secrets(req: SecretUpdateRequest) -> dict:
        st.vault.set_many(req.model_dump())
        return {"secrets": st.vault.masked_status(), "message": "憑證已透過 Windows DPAPI 加密儲存。"}

    # -----------------------------------------------------------------------
    # Persona & Memory Management
    # -----------------------------------------------------------------------
    @app.get("/api/memory")
    async def get_memory() -> dict:
        return st.memory_mgr.data.model_dump()

    @app.get("/api/memory/export")
    async def export_memory_json():
        from fastapi.responses import Response
        payload = st.memory_mgr.export_json_backup()
        return Response(
            content=payload,
            media_type="application/json; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="hanser-memory-backup.json"'},
        )

    @app.patch("/api/memory/persona")
    async def update_persona(req: PersonaUpdateRequest) -> dict:
        patch = {k: v for k, v in req.model_dump().items() if v is not None}
        updated = st.memory_mgr.update_persona(patch)
        # Keep active character card's persona in sync so switching characters preserves edits
        active_id = st.config_mgr.config.character.active_character_id
        card = st.character_mgr.get_card(active_id)
        if card:
            card.persona = updated.model_copy(deep=True)
            st.character_mgr.save_card(card)
        return {"persona": updated.model_dump()}

    @app.get("/api/memory/search")
    async def search_memory(q: str = "", limit: int = 15) -> dict:
        hits = st.memory_mgr.search_memories(q, limit=max(1, min(limit, 50)))
        return {"query": q, "results": hits}

    @app.get("/api/memory/journal")
    async def list_journals() -> dict:
        return {"journals": [j.model_dump() for j in st.memory_mgr.data.journals]}

    @app.post("/api/memory/journal/generate")
    async def generate_journal() -> dict:
        cfg = st.config_mgr.config
        p = st.memory_mgr.data.persona
        facts = [f.content for f in st.memory_mgr.data.long_term_facts[-10:]]
        title, mood, content = await st.ai_service.generate_daily_journal(
            cfg=cfg,
            persona_name=p.name,
            user_nickname=p.user_nickname,
            speaking_style=p.speaking_style,
            messages=st.memory_mgr.data.short_term[-24:],
            recent_facts=facts,
        )
        entry = st.memory_mgr.add_journal(
            title=title,
            content=content,
            mood=mood,
            character_id=cfg.character.active_character_id,
            character_name=p.name,
        )
        return {"journal": entry.model_dump(), "journals": [j.model_dump() for j in st.memory_mgr.data.journals]}

    @app.delete("/api/memory/journal/{journal_id}")
    async def delete_journal(journal_id: str) -> dict:
        ok = st.memory_mgr.delete_journal(journal_id)
        if not ok:
            raise HTTPException(status_code=404, detail="找不到指定的日記項目。")
        return {"deleted": True}

    # -----------------------------------------------------------------------
    # Multi-Character Cards & Drag-and-Drop PMX Import
    # -----------------------------------------------------------------------
    @app.get("/api/characters")
    async def list_characters() -> dict:
        cards = st.character_mgr.list_cards()
        return {
            "active_character_id": st.config_mgr.config.character.active_character_id,
            "cards": [c.model_dump() for c in cards],
        }

    @app.post("/api/characters/activate")
    async def activate_character(req: CharacterActivateRequest) -> dict:
        card = st.character_mgr.get_card(req.card_id)
        if not card:
            raise HTTPException(status_code=404, detail=f"找不到角色卡：{req.card_id}")

        # Persist current persona back onto previous card before switching
        prev_id = st.config_mgr.config.character.active_character_id
        if prev_id and prev_id != card.id:
            prev_card = st.character_mgr.get_card(prev_id)
            if prev_card:
                prev_card.persona = st.memory_mgr.data.persona.model_copy(deep=True)
                st.character_mgr.save_card(prev_card)

        target_model = req.model_id if (req.model_id and req.model_id in card.outfit_ids) else card.model_id
        # Apply card persona + voice settings atomically
        persona = st.memory_mgr.set_persona(card.persona)

        tts_patch: Dict[str, Any] = {
            "ref_audio_path": card.voice.ref_audio_path,
            "prompt_text": card.voice.prompt_text,
            "prompt_lang": card.voice.prompt_lang or "zh",
            "gpt_weights_path": card.voice.gpt_weights_path,
            "sovits_weights_path": card.voice.sovits_weights_path,
        }
        if card.voice.fish_reference_id:
            tts_patch["fish_reference_id"] = card.voice.fish_reference_id
        if card.voice.siliconflow_voice:
            tts_patch["siliconflow_voice"] = card.voice.siliconflow_voice
        if card.voice.minimax_voice_id:
            tts_patch["minimax_voice_id"] = card.voice.minimax_voice_id

        updated = st.config_mgr.update(
            {
                "character": {
                    "active_character_id": card.id,
                    "model_id": target_model,
                },
                "tts": tts_patch,
            }
        )

        # If local GPT-SoVITS is running, reload weights for the newly activated character automatically
        weight_notice = ""
        if st.local_sovits_mgr.is_running():
            try:
                w_res = await st.local_sovits_mgr.ensure_weights_loaded(updated, updated.tts.local_url, force=True)
                weight_notice = w_res.get("detail", "")
            except Exception as exc:
                logger.warning("Character switch weight sync warning: %s", exc)

        idle_voices = st.character_mgr.discover_idle_voices_for_card(card)
        payload = {
            "card": card.model_dump(),
            "active_character_id": card.id,
            "config": updated.model_dump(),
            "persona": persona.model_dump(),
            "idle_voices": idle_voices,
            "weight_notice": weight_notice,
        }
        await st.ws_hub.broadcast("character_changed", payload)
        await st.ws_hub.broadcast("config_updated", updated.model_dump())
        return payload

    @app.put("/api/characters/{card_id}")
    async def save_character_card(card_id: str, card: CharacterCard) -> dict:
        card.id = card_id
        saved = st.character_mgr.save_card(card)
        if st.config_mgr.config.character.active_character_id == saved.id:
            st.memory_mgr.set_persona(saved.persona)
        cards = st.character_mgr.list_cards()
        return {"card": saved.model_dump(), "cards": [c.model_dump() for c in cards]}

    @app.post("/api/characters")
    async def create_character_card(card: CharacterCard) -> dict:
        saved = st.character_mgr.save_card(card)
        cards = st.character_mgr.list_cards()
        return {"card": saved.model_dump(), "cards": [c.model_dump() for c in cards]}

    @app.delete("/api/characters/{card_id}")
    async def delete_character_card(card_id: str) -> dict:
        try:
            ok = st.character_mgr.delete_card(card_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        if not ok:
            raise HTTPException(status_code=404, detail="找不到可刪除的自訂角色卡。")
        return {"deleted": True, "cards": [c.model_dump() for c in st.character_mgr.list_cards()]}

    @app.post("/api/ai/local-models")
    async def list_local_llm_models(req: Request) -> dict:
        import httpx

        body = await req.json()
        base_url = str(body.get("base_url") or st.cfg_mgr.config.ai.local_llm_base_url or "http://127.0.0.1:11434/v1").strip().rstrip("/")
        candidates = [f"{base_url}/models"]
        if base_url.endswith("/v1"):
            candidates.append(f"{base_url[:-3]}/api/tags")
        last_err = "無法連線至本機 LLM 服務"
        async with httpx.AsyncClient(timeout=5.0) as client:
            for url in candidates:
                try:
                    resp = await client.get(url)
                    if resp.status_code != 200:
                        last_err = f"HTTP {resp.status_code}"
                        continue
                    data = resp.json()
                    raw_list = data.get("data") if isinstance(data, dict) else None
                    if isinstance(raw_list, list):
                        names = [str(x.get("id") or x.get("name") or "").strip() for x in raw_list if isinstance(x, dict)]
                    elif isinstance(data, dict) and isinstance(data.get("models"), list):
                        names = [str(x.get("name") or x.get("model") or x.get("id") or "").strip() for x in data["models"] if isinstance(x, dict)]
                    else:
                        names = []
                    clean = list(dict.fromkeys([n for n in names if n]))
                    return {"ok": True, "models": clean, "endpoint": url}
                except Exception as exc:
                    last_err = str(exc)
        return {"ok": False, "models": [], "error": last_err}

    @app.post("/api/pmx/import")
    async def import_pmx_archive(file: UploadFile = File(...)) -> dict:
        fname = file.filename or "custom_model.zip"
        lower = fname.lower()
        if not lower.endswith((".zip", ".vrm", ".glb", ".gltf")):
            raise HTTPException(status_code=400, detail="請選擇 PMX / Live2D 壓縮包 (.zip)，或直接匯入 .vrm / .glb / .gltf 模型。")
        try:
            raw = await file.read()
            if lower.endswith(".zip"):
                res = await asyncio.to_thread(st.character_mgr.import_pmx_zip, raw, fname)
            else:
                res = await asyncio.to_thread(st.character_mgr.import_single_model, raw, fname)
            pmx_models = st.model_mgr.discover_pmx_models()
            cards = [c.model_dump() for c in st.character_mgr.list_cards()]
            await st.ws_hub.broadcast("assets_updated", {"pmx_models": pmx_models, "character_cards": cards})
            return {**res, "pmx_models": pmx_models, "character_cards": cards}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    # -----------------------------------------------------------------------
    # Desktop VMD Dance Performance & Drag-and-Drop Import
    # -----------------------------------------------------------------------
    @app.get("/api/dances")
    async def list_dances() -> dict:
        return {"dances": st.dance_mgr.list_dances()}

    @app.post("/api/dances/import")
    async def import_dance(files: List[UploadFile] = File(...), name: Optional[str] = None) -> dict:
        payload_files = []
        for f in files:
            data = await f.read()
            payload_files.append((f.filename or "dance.vmd", data))
        try:
            res = await asyncio.to_thread(st.dance_mgr.import_dance_files, payload_files, name)
            dances = st.dance_mgr.list_dances()
            await st.ws_hub.broadcast("dances_updated", {"dances": dances})
            return {**res, "dances": dances}
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.delete("/api/dances/{dance_id}")
    async def delete_dance(dance_id: str) -> dict:
        try:
            ok = st.dance_mgr.delete_dance(dance_id)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))
        if not ok:
            raise HTTPException(status_code=404, detail="找不到指定的舞蹈檔案。")
        dances = st.dance_mgr.list_dances()
        await st.ws_hub.broadcast("dances_updated", {"dances": dances})
        return {"deleted": True, "dances": dances}

    # -----------------------------------------------------------------------
    # Proactive Watch-Along / Gaming Companion Mode
    # -----------------------------------------------------------------------
    @app.get("/api/vision/watch/status")
    async def watch_status() -> dict:
        return st.watch_service.get_status()

    @app.post("/api/vision/watch/toggle")
    async def watch_toggle() -> dict:
        next_on = not st.config_mgr.config.vision.watch_mode_enabled
        updated = st.config_mgr.update({"vision": {"watch_mode_enabled": next_on}})
        st.watch_service.reset_baseline()
        await st.ws_hub.broadcast("config_updated", updated.model_dump())
        await st.ws_hub.broadcast("watch_mode_changed", {"enabled": next_on})
        return {"enabled": next_on, "status": st.watch_service.get_status()}

    @app.post("/api/vision/watch/check-now")
    async def watch_check_now() -> dict:
        return await st.watch_service.check_once(force=True)

    @app.post("/api/memory/facts")
    async def add_fact(req: FactCreateRequest) -> dict:
        if not req.content.strip():
            raise HTTPException(status_code=400, detail="記憶內容不能為空。")
        fact = st.memory_mgr.add_fact(req.content, req.category)
        return {"fact": fact.model_dump()}

    @app.patch("/api/memory/facts/{fact_id}")
    async def edit_fact(fact_id: str, req: FactUpdateRequest) -> dict:
        updated = st.memory_mgr.update_fact(fact_id, req.content, req.category)
        if not updated:
            raise HTTPException(status_code=404, detail="找不到指定的記憶項目。")
        return {"fact": updated.model_dump()}

    @app.delete("/api/memory/facts/{fact_id}")
    async def delete_fact(fact_id: str) -> dict:
        ok = st.memory_mgr.delete_fact(fact_id)
        if not ok:
            raise HTTPException(status_code=404, detail="找不到指定的記憶項目。")
        return {"deleted": True}

    @app.post("/api/memory/summarize")
    async def summarize_now() -> dict:
        msgs = st.memory_mgr.data.short_term
        if len(msgs) < 2:
            return {"compacted": False, "message": "目前對話數量還很少，不需要整理摘要。"}
        summary_txt, facts = await st.ai_service.summarize_memory(st.config_mgr.config, msgs)
        if not summary_txt:
            return {"compacted": False, "message": "無法產生摘要。"}
        keep = min(6, len(msgs))
        entry = st.memory_mgr.apply_compaction(summary_txt, facts, keep_recent_messages=keep)
        return {
            "compacted": True,
            "summary": entry.model_dump(),
            "extracted_facts": facts,
            "memory": st.memory_mgr.data.model_dump(),
        }

    @app.delete("/api/memory/short-term")
    async def clear_short_term() -> dict:
        st.memory_mgr.clear_short_term()
        st.clear_recent_screenshots()
        return {"cleared": True}

    @app.delete("/api/memory/all")
    async def clear_all_memory() -> dict:
        st.memory_mgr.clear_all()
        st.clear_recent_screenshots()
        return {"cleared": True}

    # -----------------------------------------------------------------------
    # Model & Resource Manager
    # -----------------------------------------------------------------------
    @app.get("/api/models")
    async def get_models() -> dict:
        return st.model_mgr.get_inventory(st.config_mgr.config)

    @app.post("/api/models/download")
    async def download_model(req: ModelActionRequest) -> dict:
        try:
            res = await st.model_mgr.download_model(
                req.model_id, download_mirror=st.config_mgr.config.system.download_mirror
            )
            await st.ws_hub.broadcast("models_updated", {})
            return res
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    # -----------------------------------------------------------------------
    # Optional Local GPT-SoVITS Extension Manager (Download, Auto-Weights, Host)
    # -----------------------------------------------------------------------
    @app.get("/api/sovits/status")
    async def sovits_status() -> dict:
        return await st.local_sovits_mgr.get_status(st.config_mgr.config)

    @app.post("/api/sovits/download")
    async def sovits_download() -> dict:
        def _on_prog(state_dict: dict) -> None:
            st.ws_hub.broadcast_threadsafe("sovits_download_progress", state_dict)

        return await st.local_sovits_mgr.start_download(st.config_mgr.config, on_progress_cb=_on_prog)

    @app.post("/api/sovits/cancel-download")
    async def sovits_cancel_download() -> dict:
        return st.local_sovits_mgr.cancel_download()

    @app.post("/api/sovits/start")
    async def sovits_start() -> dict:
        try:
            res = await st.local_sovits_mgr.start_service(st.config_mgr.config)
            # Zero-config UX: automatically switch TTS to local_only & enabled once started!
            updated = st.config_mgr.update({"tts": {"enabled": True, "mode": "local_only"}})
            await st.ws_hub.broadcast("config_updated", updated.model_dump())
            res["config"] = updated.model_dump()
            return res
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/sovits/stop")
    async def sovits_stop() -> dict:
        return st.local_sovits_mgr.stop_service()

    @app.post("/api/sovits/load-weights")
    async def sovits_load_weights() -> dict:
        try:
            cfg = st.config_mgr.config
            return await st.local_sovits_mgr.ensure_weights_loaded(cfg, cfg.tts.local_url, force=True)
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @app.post("/api/models/verify")
    async def verify_model(req: ModelActionRequest) -> dict:
        return await st.model_mgr.verify_model(req.model_id)

    @app.post("/api/models/remove")
    async def remove_model(req: ModelActionRequest) -> dict:
        try:
            res = st.model_mgr.remove_model(req.model_id, st.config_mgr.config, force=req.force)
            if res.get("removed"):
                await st.ws_hub.broadcast("models_updated", {})
            return res
        except Exception as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    # -----------------------------------------------------------------------
    # Desktop Host Controls (for F1 / F3 / click-through hit-rects / browser open)
    # -----------------------------------------------------------------------
    @app.post("/api/desktop/toggle-mode")
    async def desktop_toggle_mode() -> dict:
        new_state = not st.config_mgr.config.window.desktop_mode
        if st.desktop.is_desktop_app and st.desktop.toggle_desktop_mode:
            st.desktop.toggle_desktop_mode(new_state)
        else:
            st.config_mgr.update({"window": {"desktop_mode": new_state}})
            await st.ws_hub.broadcast("desktop_mode_changed", {"desktop_mode": new_state})
        return {"desktop_mode": new_state, "desktop_app": st.desktop.is_desktop_app}

    @app.post("/api/desktop/toggle-ghost")
    async def desktop_toggle_ghost() -> dict:
        new_state = not st.config_mgr.config.ghost.enabled
        if st.desktop.is_desktop_app and st.desktop.toggle_ghost_mode:
            st.desktop.toggle_ghost_mode(new_state)
        else:
            st.config_mgr.update({"ghost": {"enabled": new_state}})
            await st.ws_hub.broadcast("ghost_mode_changed", {"enabled": new_state})
        return {"enabled": new_state}

    @app.post("/api/desktop/toggle-minimal")
    async def desktop_toggle_minimal() -> dict:
        new_state = not st.config_mgr.config.window.minimal_mode
        if st.desktop.is_desktop_app and st.desktop.toggle_minimal_mode:
            st.desktop.toggle_minimal_mode(new_state)
        else:
            st.config_mgr.update({"window": {"minimal_mode": new_state}})
            await st.ws_hub.broadcast("minimal_mode_changed", {"minimal_mode": new_state, "focus_input": not new_state})
        return {"minimal_mode": new_state}

    @app.post("/api/desktop/toggle-fullscreen")
    async def desktop_toggle_fullscreen() -> dict:
        if st.desktop.is_desktop_app and st.desktop.toggle_fullscreen:
            st.desktop.toggle_fullscreen(None)
            return {"ok": True, "desktop_app": True}
        return {"ok": False, "desktop_app": False}

    @app.post("/api/desktop/hit-rects")
    async def desktop_hit_rects(payload: HitRectsUpdate) -> dict:
        if st.desktop.is_desktop_app and st.desktop.update_hit_rects:
            st.desktop.update_hit_rects([r.model_dump() for r in payload.rects])
        return {"ok": True}

    @app.post("/api/desktop/open-browser")
    async def desktop_open_browser() -> dict:
        if st.desktop.open_in_browser:
            st.desktop.open_in_browser()
            return {"ok": True}
        return {"ok": False}

    @app.post("/api/desktop/open-url")
    async def desktop_open_url(req: OpenUrlRequest) -> dict:
        url = (req.url or "").strip()
        parsed = urlparse(url)
        allowed_hosts = {
            "fish.audio",
            "docs.fish.audio",
            "cloud.siliconflow.cn",
            "cloud.siliconflow.com",
            "docs.siliconflow.cn",
            "platform.minimaxi.com",
            "platform.minimax.io",
            "aistudio.google.com",
            "platform.deepseek.com",
            "platform.openai.com",
            "github.com",
            "huggingface.co",
            "hf-mirror.com",
            "www.yuque.com",
            "modelscope.cn",
        }
        if parsed.scheme != "https" or (parsed.hostname or "").lower() not in allowed_hosts:
            raise HTTPException(status_code=400, detail="不允許開啟未受信任的外部網址。")
        webbrowser.open(url)
        return {"ok": True, "url": url}

    @app.post("/api/desktop/start-move")
    async def desktop_start_move() -> dict:
        if st.desktop.start_move:
            st.desktop.start_move()
            return {"ok": True}
        return {"ok": False}

    @app.post("/api/desktop/start-resize")
    async def desktop_start_resize() -> dict:
        if st.desktop.start_resize:
            st.desktop.start_resize()
            return {"ok": True}
        return {"ok": False}

    @app.post("/api/desktop/minimize")
    async def desktop_minimize() -> dict:
        if st.desktop.minimize_window:
            st.desktop.minimize_window()
            return {"ok": True}
        return {"ok": False}

    @app.post("/api/desktop/quit")
    async def desktop_quit() -> dict:
        if st.desktop.quit_app:
            st.desktop.quit_app()
            return {"ok": True}
        return {"ok": False}

    # -----------------------------------------------------------------------
    # WebSocket Real-time Channel
    # -----------------------------------------------------------------------
    @app.websocket("/ws")
    async def websocket_endpoint(ws: WebSocket) -> None:
        await st.ws_hub.connect(ws)
        try:
            while True:
                await ws.receive_text()
        except WebSocketDisconnect:
            st.ws_hub.disconnect(ws)
        except Exception:
            st.ws_hub.disconnect(ws)

    @app.websocket("/ws/tts-stream")
    async def tts_stream_websocket(ws: WebSocket) -> None:
        await ws.accept()
        try:
            await st.tts_service.stream_websocket_bridge(st.config_mgr.config, ws)
        except WebSocketDisconnect:
            pass
        except Exception as exc:
            logger.debug("TTS stream websocket closed: %s", exc)
        finally:
            try:
                await ws.close()
            except Exception:
                pass

    # -----------------------------------------------------------------------
    # Live2D Cubism Core Runtime Caching Proxy (fetches official Live2D SDK core on demand)
    # -----------------------------------------------------------------------
    @app.get("/api/live2d/core.js")
    async def serve_live2d_core():
        cache_dir = get_data_dir() / "cache"
        cache_file = cache_dir / "live2dcubismcore.min.js"
        if not cache_file.is_file() or cache_file.stat().st_size < 50000:
            try:
                async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
                    resp = await client.get("https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js")
                    resp.raise_for_status()
                    cache_dir.mkdir(parents=True, exist_ok=True)
                    tmp = cache_file.with_suffix(".js.tmp")
                    tmp.write_bytes(resp.content)
                    tmp.replace(cache_file)
            except Exception as exc:
                raise HTTPException(status_code=502, detail=f"無法從 Live2D 官方伺服器取得 Cubism Core：{exc}")
        return FileResponse(str(cache_file), media_type="application/javascript; charset=utf-8")

    @app.get("/api/live2d/core2.js")
    async def serve_live2d_core2():
        cache_dir = get_data_dir() / "cache"
        cache_file = cache_dir / "live2d.min.js"
        if not cache_file.is_file() or cache_file.stat().st_size < 40000:
            last_err = None
            for url in (
                "https://cdn.jsdelivr.net/gh/dylanNew/live2d/webgl/Live2D/lib/live2d.min.js",
                "https://fastly.jsdelivr.net/gh/dylanNew/live2d/webgl/Live2D/lib/live2d.min.js",
            ):
                try:
                    async with httpx.AsyncClient(timeout=20.0, follow_redirects=True) as client:
                        resp = await client.get(url)
                        resp.raise_for_status()
                        cache_dir.mkdir(parents=True, exist_ok=True)
                        tmp = cache_file.with_suffix(".js.tmp")
                        tmp.write_bytes(resp.content)
                        tmp.replace(cache_file)
                        last_err = None
                        break
                except Exception as exc:
                    last_err = exc
            if last_err is not None:
                raise HTTPException(status_code=502, detail=f"無法取得 Live2D Cubism 2.1 Core：{last_err}")
        return FileResponse(str(cache_file), media_type="application/javascript; charset=utf-8")

    # -----------------------------------------------------------------------
    # Strict Allowlisted Asset Serving (pmx / live2d / action / idle_voices / voice)
    # -----------------------------------------------------------------------
    @app.get("/assets/{category}/{rel_path:path}")
    async def serve_asset(category: str, rel_path: str):
        decoded = unquote(rel_path)
        target = resolve_safe_asset(category, decoded)
        if target is None:
            raise HTTPException(status_code=404, detail="找不到指定的角色素材或存取被拒絕。")
        mime, _ = mimetypes.guess_type(str(target))
        if target.suffix.lower() in (".pmx", ".vmd", ".vrm", ".glb", ".bin", ".moc3", ".moc"):
            mime = "application/octet-stream"
        elif target.suffix.lower() == ".mtn":
            mime = "text/plain; charset=utf-8"
        elif target.suffix.lower() == ".gltf":
            mime = "model/gltf+json"
        elif target.suffix.lower() == ".json":
            mime = "application/json; charset=utf-8"
        return FileResponse(str(target), media_type=mime or "application/octet-stream")

    # -----------------------------------------------------------------------
    # Frontend Static Files (never exposes repo/project root files!)
    # -----------------------------------------------------------------------
    frontend_dir = get_frontend_dir()

    @app.get("/")
    async def serve_index():
        idx = frontend_dir / "index.html"
        if not idx.is_file():
            return JSONResponse({"error": "Frontend index.html missing"}, status_code=500)
        return FileResponse(str(idx), media_type="text/html; charset=utf-8")

    @app.get("/{static_path:path}")
    async def serve_frontend_file(static_path: str):
        if static_path.startswith(("api/", "assets/", "ws")):
            raise HTTPException(status_code=404, detail="Not Found")
        norm = static_path.replace("\\", "/").lstrip("/")
        if ".." in norm.split("/"):
            raise HTTPException(status_code=403, detail="Forbidden")
        target = (frontend_dir / norm).resolve()
        try:
            if not target.is_relative_to(frontend_dir.resolve()):
                raise HTTPException(status_code=403, detail="Forbidden")
        except AttributeError:
            if str(frontend_dir.resolve()) not in str(target):
                raise HTTPException(status_code=403, detail="Forbidden")
        if not target.is_file():
            raise HTTPException(status_code=404, detail="Not Found")
        mime, _ = mimetypes.guess_type(str(target))
        if target.suffix.lower() == ".js":
            mime = "application/javascript; charset=utf-8"
        elif target.suffix.lower() == ".css":
            mime = "text/css; charset=utf-8"
        elif target.suffix.lower() == ".wasm":
            mime = "application/wasm"
        elif target.suffix.lower() == ".webp":
            mime = "image/webp"
        elif target.suffix.lower() == ".glb":
            mime = "model/gltf-binary"
        elif target.suffix.lower() == ".gltf":
            mime = "model/gltf+json"
        elif target.suffix.lower() == ".mp4":
            mime = "video/mp4"
        elif target.suffix.lower() == ".webm":
            mime = "video/webm"
        headers = {"Cache-Control": "no-store"} if target.suffix.lower() in (".js", ".css", ".html") else {}
        return FileResponse(str(target), media_type=mime or "application/octet-stream", headers=headers)

    return app
