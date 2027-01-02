"""Cloud & local LLM chat + vision + emotion parsing + memory summarization."""
from __future__ import annotations

import json
import logging
import re
from dataclasses import dataclass, field
from typing import AsyncGenerator, List, Optional, Tuple

import httpx

from app.config import AppConfig
from app.memory import ChatMessage
from app.security import SecretVault
from app.vision import ScreenshotPayload

logger = logging.getLogger(__name__)

VALID_EMOTIONS = (
    "neutral",
    "happy",
    "excited",
    "shy",
    "confident",
    "impatient",
    "thinking",
    "stretching",
    "surprised",
    "wave",
    "cheer",
    "bow",
    "sad",
    "eureka",
    "proud",
    "curious",
    "sleepy",
    "hand_raise",
    "present",
    "guard",
    "hair_flip",
)

_EMOTION_RE = re.compile(r"\[emotion\s*:\s*([a-zA-Z_]+)\]", re.IGNORECASE)
_REMEMBER_RE = re.compile(r"\[remember\s*:\s*([^\]]+)\]", re.IGNORECASE)
_DANCE_RE = re.compile(r"\[dance\s*:\s*([^\]]+)\]", re.IGNORECASE)


def extract_dance_tag(raw_text: str) -> Optional[str]:
    """Extracts optional [dance:<id>] trigger tag from model output."""
    m = _DANCE_RE.search(raw_text or "")
    if not m:
        return None
    val = m.group(1).strip()
    return val or None


@dataclass
class AIReply:
    text: str
    emotion: str = "neutral"
    remembered_facts: List[str] = field(default_factory=list)
    dance_id: Optional[str] = None
    provider: str = ""
    model: str = ""


def parse_ai_response(raw_text: str) -> Tuple[str, str, List[str]]:
    """Extracts [emotion:...] and [remember:...] tags cleanly from model output (also strips [dance:...])."""
    text = (raw_text or "").strip()
    emotion = "neutral"

    m = _EMOTION_RE.search(text)
    if m:
        cand = m.group(1).strip().lower()
        if cand in VALID_EMOTIONS:
            emotion = cand
        text = _EMOTION_RE.sub("", text)

    facts: List[str] = []
    for fm in _REMEMBER_RE.finditer(text):
        fact = fm.group(1).strip()
        if fact:
            facts.append(fact)
    text = _REMEMBER_RE.sub("", text)
    text = _DANCE_RE.sub("", text)

    # Fallback heuristic emotion inference if model omitted the tag
    if emotion == "neutral":
        if any(k in text for k in ("早安", "嗨", "哈囉", "掰掰", "再見", "回見", "拜拜")):
            emotion = "wave"
        elif any(k in text for k in ("謝謝", "感謝", "抱歉", "對不起", "不好意思", "辛苦了")):
            emotion = "bow"
        elif any(k in text for k in ("加油", "太棒了", "衝呀", "一定行", "好耶", "超讚")):
            emotion = "excited"
        elif any(k in text for k in ("恭喜", "萬歲", "慶祝", "太厲害了", "歡呼")):
            emotion = "cheer"
        elif any(k in text for k in ("哈哈", "開心", "高興", "真好玩", "太好了")):
            emotion = "happy"
        elif any(k in text for k in ("難過", "可惜", "拍拍", "沒關係", "別傷心", "安慰")):
            emotion = "sad"
        elif any(k in text for k in ("想到", "靈感", "懂了", "恍然大悟", "原來是這樣", "有辦法了")):
            emotion = "eureka"
        elif any(k in text for k in ("害羞", "臉紅", "討厭啦", "才沒有", "笨蛋", "哼！")):
            emotion = "shy"
        elif any(k in text for k in ("哼哼", "當然啦", "厲害吧", "交給我", "小菜一碟", "嘿嘿")):
            emotion = "confident"
        elif any(k in text for k in ("驕傲", "自豪", "包在我身上", "我可是")):
            emotion = "proud"
        elif any(k in text for k in ("等好久", "都不理我", "拜託", "快點啦", "無聊")):
            emotion = "impatient"
        elif any(k in text for k in ("嗯...", "想想", "讓我想", "原來如此", "分析")):
            emotion = "thinking"
        elif any(k in text for k in ("好奇", "那是什麼", "看看", "找找")):
            emotion = "curious"
        elif any(k in text for k in ("好睏", "想睡", "晚安", "打哈欠", "熬夜")):
            emotion = "sleepy"
        elif any(k in text for k in ("伸個懶腰", "休息一下", "喝口水", "放鬆")):
            emotion = "stretching"
        elif any(k in text for k in ("哇！", "真的假的", "嚇一跳", "居然", "天啊", "咦？！")):
            emotion = "surprised"
        elif any(k in text for k in ("選我", "我來", "舉手", "在這裡")):
            emotion = "hand_raise"
        elif any(k in text for k in ("介紹", "你看這個", "說明一下", "推薦")):
            emotion = "present"

    cleaned = re.sub(r"\n{3,}", "\n\n", text).strip()
    return cleaned, emotion, facts


_RETIRED_DEEPSEEK_MODELS = {
    "deepseek-chat": "deepseek-flash",
    "deepseek-reasoner": "deepseek-v4-pro",
}
_OPENAI_RESPONSES_MODEL_RE = re.compile(r"(?:^|/)(?:gpt-6|gpt-5|o[134](?:[-.]|$))", re.IGNORECASE)


def normalize_deepseek_model(model: str) -> str:
    m = (model or "").strip()
    if not m:
        return "deepseek-flash"
    return _RETIRED_DEEPSEEK_MODELS.get(m.lower(), m)


def is_openai_nextgen_model(model: str) -> bool:
    return bool(_OPENAI_RESPONSES_MODEL_RE.search((model or "").strip()))


def _extract_gemini_text_parts(parts: list) -> str:
    """Joins visible text parts while skipping internal Gemini thinking drafts (thought: true)."""
    out: List[str] = []
    for p in parts or []:
        if not isinstance(p, dict):
            continue
        if p.get("thought") is True:
            continue
        txt = p.get("text")
        if txt:
            out.append(str(txt))
    return "".join(out)


def _extract_responses_text(data: dict) -> str:
    """Extracts final text from OpenAI /v1/responses JSON."""
    direct = data.get("output_text")
    if isinstance(direct, str) and direct.strip():
        return direct.strip()
    chunks: List[str] = []
    for item in data.get("output") or []:
        if not isinstance(item, dict):
            continue
        if item.get("type") != "message":
            continue
        for c in item.get("content") or []:
            if isinstance(c, dict) and c.get("type") in ("output_text", "text"):
                txt = c.get("text")
                if txt:
                    chunks.append(str(txt))
    return "".join(chunks).strip()


class AIServiceError(RuntimeError):
    """User-friendly error raised when AI provider fails."""


class AIService:
    """Unified async client for Gemini, DeepSeek, OpenAI, and custom OpenAI-compatible APIs."""

    def __init__(self, vault: SecretVault) -> None:
        self.vault = vault

    def _provider_has_credentials(self, provider: str) -> bool:
        if provider == "local_llm":
            return True
        key_map = {
            "gemini": "gemini_api_key",
            "nvidia": "nvidia_api_key",
            "deepseek": "deepseek_api_key",
            "openai": "openai_api_key",
            "custom": "custom_api_key",
        }
        kn = key_map.get(provider)
        if not kn:
            return False
        if provider == "custom":
            return True
        return bool((self.vault.get(kn) or "").strip())

    def _build_attempt_queue(self, cfg: AppConfig, task_mode: str = "chat") -> List[Tuple[str, Optional[str]]]:
        """Builds ordered (provider, optional_model_override) failover attempts for 'chat' or 'control'."""
        valid_provs = ("gemini", "nvidia", "deepseek", "openai", "local_llm", "custom")
        ordered_provs: List[str] = []

        if task_mode == "control":
            primary = (getattr(cfg.ai, "control_provider", None) or "deepseek").strip().lower()
            fb_on = bool(getattr(cfg.ai, "control_fallback_enabled", True))
            fb_list = getattr(cfg.ai, "control_fallback_providers", None) or []
            if primary in valid_provs and self._provider_has_credentials(primary):
                ordered_provs.append(primary)
            if fb_on:
                for fp in fb_list:
                    cand = str(fp or "").strip().lower()
                    if cand in valid_provs and cand not in ordered_provs and self._provider_has_credentials(cand):
                        ordered_provs.append(cand)
            # Safety net: if user hasn't configured control_provider key yet, fall back to active chat provider
            chat_primary = (cfg.ai.provider or "gemini").strip().lower()
            if not ordered_provs:
                if chat_primary in valid_provs and self._provider_has_credentials(chat_primary):
                    ordered_provs.append(chat_primary)
                elif primary in valid_provs:
                    ordered_provs.append(primary)
        else:
            primary = (cfg.ai.provider or "gemini").strip().lower()
            if primary in valid_provs:
                ordered_provs.append(primary)
            if getattr(cfg.ai, "fallback_enabled", False):
                for fp in getattr(cfg.ai, "fallback_providers", None) or []:
                    cand = str(fp or "").strip().lower()
                    if cand in valid_provs and cand not in ordered_provs and self._provider_has_credentials(cand):
                        ordered_provs.append(cand)

        queue: List[Tuple[str, Optional[str]]] = []
        for prov in ordered_provs:
            if prov == "nvidia":
                nv_models: List[str] = []
                m0 = (cfg.ai.nvidia_model or "").strip() or "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning"
                nv_models.append(m0)
                for bm in getattr(cfg.ai, "nvidia_fallback_models", None) or []:
                    b = str(bm or "").strip()
                    if b and b not in nv_models:
                        nv_models.append(b)
                for nm in nv_models:
                    queue.append(("nvidia", nm))
            else:
                queue.append((prov, None))
        return queue or [(cfg.ai.provider or "gemini", None)]

    async def chat(
        self,
        cfg: AppConfig,
        system_prompt: str,
        history: List[ChatMessage],
        user_text: str,
        screenshot: Optional[ScreenshotPayload] = None,
        recent_images: Optional[List[Tuple[str, ScreenshotPayload]]] = None,
        extra_images: Optional[List[ScreenshotPayload]] = None,
        extra_pdfs: Optional[List[Tuple[str, str]]] = None,
        task_mode: str = "chat",
    ) -> AIReply:
        has_media = bool(screenshot is not None or (extra_images and len(extra_images) > 0) or (extra_pdfs and len(extra_pdfs) > 0))
        queue = self._build_attempt_queue(cfg, task_mode=task_mode)
        errors: List[str] = []
        used_provider = cfg.ai.provider
        used_model = ""
        raw = ""
        succeeded = False
        vision_unsupported_only = True

        for idx, (prov, model_override) in enumerate(queue):
            try:
                if prov == "gemini":
                    raw = await self._call_gemini(
                        cfg, system_prompt, history, user_text, screenshot, recent_images, extra_images, extra_pdfs
                    )
                    used_model = cfg.ai.gemini_model
                elif prov in ("nvidia", "deepseek", "openai", "local_llm", "custom"):
                    raw, used_model = await self._call_openai_compat(
                        cfg, prov, system_prompt, history, user_text, screenshot, recent_images, extra_images, extra_pdfs,
                        model_override=model_override,
                    )
                else:
                    raise AIServiceError(f"不支援的 AI 服務提供者：{prov}")
                used_provider = prov
                succeeded = True
                if idx > 0:
                    logger.info("[AI Failover] Chat succeeded via fallback %s (%s)", prov, used_model)
                break
            except AIServiceError as exc:
                err_s = str(exc)
                if not _is_vision_unsupported_error(err_s):
                    vision_unsupported_only = False
                errors.append(f"{prov}{f'/{model_override}' if model_override else ''}: {err_s}")
                if idx + 1 < len(queue):
                    nxt_p, nxt_m = queue[idx + 1]
                    logger.warning("[AI Failover] %s failed (%s) -> switching to %s%s", prov, err_s[:120], nxt_p, f"/{nxt_m}" if nxt_m else "")
                    continue

        if not succeeded:
            if has_media and vision_unsupported_only:
                n_imgs = (1 if screenshot is not None else 0) + len(extra_images or [])
                prov, model_override = queue[0]
                fallback_note = (
                    f"[系統提示：目前所選的 {prov} 模型不支援圖片解析，本次已自動略過 {n_imgs} 張圖片並僅傳送文字與文檔內容；"
                    "請正常回覆文字與文檔問題，並溫和提醒使用者若需解析圖片可切換至支援視覺的模型。]\n\n"
                )
                if prov == "gemini":
                    raw = await self._call_gemini(cfg, system_prompt, history, fallback_note + user_text, None, None)
                    used_model = cfg.ai.gemini_model
                else:
                    raw, used_model = await self._call_openai_compat(
                        cfg, prov, system_prompt, history, fallback_note + user_text, None, None,
                        model_override=model_override,
                    )
                used_provider = prov
            else:
                if len(errors) == 1:
                    raise AIServiceError(errors[0].split(": ", 1)[-1])
                raise AIServiceError("主要與備援 AI 均呼叫失敗：" + " ｜ ".join(errors[:3]))

        cleaned, emotion, facts = parse_ai_response(raw)
        dance_id = extract_dance_tag(raw)
        if not cleaned:
            cleaned = "嗯？我剛剛好像走神了一下下，可以再說一次嗎？"
        return AIReply(
            text=cleaned,
            emotion=emotion,
            remembered_facts=facts,
            dance_id=dance_id,
            provider=used_provider,
            model=used_model,
        )

    async def chat_stream(
        self,
        cfg: AppConfig,
        system_prompt: str,
        history: List[ChatMessage],
        user_text: str,
        screenshot: Optional[ScreenshotPayload] = None,
        recent_images: Optional[List[Tuple[str, ScreenshotPayload]]] = None,
        extra_images: Optional[List[ScreenshotPayload]] = None,
        extra_pdfs: Optional[List[Tuple[str, str]]] = None,
    ) -> AsyncGenerator[str, None]:
        """Streams raw text deltas with automatic multi-provider & intra-NVIDIA failover."""
        has_media = bool(screenshot is not None or (extra_images and len(extra_images) > 0) or (extra_pdfs and len(extra_pdfs) > 0))
        queue = self._build_attempt_queue(cfg)
        errors: List[str] = []
        vision_unsupported_only = True

        for idx, (prov, model_override) in enumerate(queue):
            emitted_any = False
            try:
                if prov == "gemini":
                    async for chunk in self._stream_gemini(
                        cfg, system_prompt, history, user_text, screenshot, recent_images, extra_images, extra_pdfs
                    ):
                        emitted_any = True
                        yield chunk
                elif prov in ("nvidia", "deepseek", "openai", "local_llm", "custom"):
                    async for chunk in self._stream_openai_compat(
                        cfg, prov, system_prompt, history, user_text, screenshot, recent_images, extra_images, extra_pdfs,
                        model_override=model_override,
                    ):
                        emitted_any = True
                        yield chunk
                else:
                    raise AIServiceError(f"不支援的 AI 服務提供者：{prov}")
                if idx > 0:
                    logger.info("[AI Failover] Stream succeeded via fallback %s%s", prov, f"/{model_override}" if model_override else "")
                return
            except AIServiceError as exc:
                if emitted_any:
                    raise
                err_s = str(exc)
                if not _is_vision_unsupported_error(err_s):
                    vision_unsupported_only = False
                errors.append(f"{prov}{f'/{model_override}' if model_override else ''}: {err_s}")
                if idx + 1 < len(queue):
                    nxt_p, nxt_m = queue[idx + 1]
                    logger.warning("[AI Failover] Stream %s failed (%s) -> switching to %s%s", prov, err_s[:120], nxt_p, f"/{nxt_m}" if nxt_m else "")
                    continue

        if has_media and vision_unsupported_only:
            n_imgs = (1 if screenshot is not None else 0) + len(extra_images or [])
            prov, model_override = queue[0]
            fallback_note = (
                f"[系統提示：目前所選的 {prov} 模型不支援圖片解析，本次已自動略過 {n_imgs} 張圖片並僅傳送文字與文檔內容；"
                "請正常回覆文字與文檔問題，並溫和提醒使用者若需解析圖片可切換至支援視覺的模型。]\n\n"
            )
            if prov == "gemini":
                async for chunk in self._stream_gemini(cfg, system_prompt, history, fallback_note + user_text, None, None):
                    yield chunk
            else:
                async for chunk in self._stream_openai_compat(
                    cfg, prov, system_prompt, history, fallback_note + user_text, None, None,
                    model_override=model_override,
                ):
                    yield chunk
            return

        if len(errors) == 1:
            raise AIServiceError(errors[0].split(": ", 1)[-1])
        raise AIServiceError("主要與備援 AI 均呼叫失敗：" + " ｜ ".join(errors[:3]))

    @staticmethod
    def _build_gemini_user_parts(
        user_text: str,
        screenshot: Optional[ScreenshotPayload],
        recent_images: Optional[List[Tuple[str, ScreenshotPayload]]],
        extra_images: Optional[List[ScreenshotPayload]] = None,
        extra_pdfs: Optional[List[Tuple[str, str]]] = None,
    ) -> List[dict]:
        hist_imgs = list(recent_images or [])
        cur_imgs: List[ScreenshotPayload] = []
        if screenshot is not None:
            cur_imgs.append(screenshot)
        if extra_images:
            cur_imgs.extend(extra_images)
        pdfs = list(extra_pdfs or [])

        if not hist_imgs:
            parts: List[dict] = [{"text": user_text}]
            for img in cur_imgs:
                parts.append({"inline_data": {"mime_type": "image/jpeg", "data": img.base64_str}})
            for _fname, pdf_b64 in pdfs:
                parts.append({"inline_data": {"mime_type": "application/pdf", "data": pdf_b64}})
            return parts

        parts = []
        for idx, (label, img) in enumerate(hist_imgs, start=1):
            parts.append({"text": f"[稍早看過的歷史畫面 {idx}（{label}）]"})
            parts.append({"inline_data": {"mime_type": "image/jpeg", "data": img.base64_str}})
        if cur_imgs or pdfs:
            parts.append({"text": "[以下為本次最新附帶的圖片或文件，請結合前述歷史畫面回應使用者]"})
            for img in cur_imgs:
                parts.append({"inline_data": {"mime_type": "image/jpeg", "data": img.base64_str}})
            for _fname, pdf_b64 in pdfs:
                parts.append({"inline_data": {"mime_type": "application/pdf", "data": pdf_b64}})
            parts.append({"text": user_text})
        else:
            parts.append(
                {
                    "text": (
                        f"[以上為稍早看過的最近 {len(hist_imgs)} 張畫面，僅供回答使用者追問時參考]\n"
                        f"{user_text}"
                    )
                }
            )
        return parts

    @staticmethod
    def _build_openai_user_content(
        user_text: str,
        screenshot: Optional[ScreenshotPayload],
        recent_images: Optional[List[Tuple[str, ScreenshotPayload]]],
        extra_images: Optional[List[ScreenshotPayload]] = None,
        omit_detail: bool = False,
    ):
        hist_imgs = list(recent_images or [])
        cur_imgs: List[ScreenshotPayload] = []
        if screenshot is not None:
            cur_imgs.append(screenshot)
        if extra_images:
            cur_imgs.extend(extra_images)

        def _img_obj(img: ScreenshotPayload, detail_mode: str = "auto") -> dict:
            iu: dict = {"url": f"data:image/jpeg;base64,{img.base64_str}"}
            if not omit_detail:
                iu["detail"] = detail_mode
            return {"type": "image_url", "image_url": iu}

        if not hist_imgs and not cur_imgs:
            return user_text
        if not hist_imgs:
            blocks: List[dict] = [{"type": "text", "text": user_text}]
            for img in cur_imgs:
                detail_mode = "high" if img.width >= 1600 else "auto"
                blocks.append(_img_obj(img, detail_mode))
            return blocks
        blocks = []
        for idx, (label, img) in enumerate(hist_imgs, start=1):
            blocks.append({"type": "text", "text": f"[稍早看過的歷史畫面 {idx}（{label}）]"})
            blocks.append(_img_obj(img, "auto"))
        if cur_imgs:
            blocks.append(
                {"type": "text", "text": "[以下為本次最新附帶的畫面／圖片，請結合前述歷史畫面對比或回應使用者]"}
            )
            for img in cur_imgs:
                blocks.append(_img_obj(img, "auto"))
            blocks.append({"type": "text", "text": user_text})
        else:
            blocks.append(
                {
                    "type": "text",
                    "text": (
                        f"[以上為稍早看過的最近 {len(hist_imgs)} 張畫面，僅供回答使用者追問時參考]\n"
                        f"{user_text}"
                    ),
                }
            )
        return blocks

    @staticmethod
    def _build_openai_responses_input(
        history: List[ChatMessage],
        user_text: str,
        screenshot: Optional[ScreenshotPayload],
        recent_images: Optional[List[Tuple[str, ScreenshotPayload]]],
        extra_images: Optional[List[ScreenshotPayload]] = None,
        extra_pdfs: Optional[List[Tuple[str, str]]] = None,
    ) -> List[dict]:
        items: List[dict] = []
        for msg in history:
            if msg.role == "user":
                items.append(
                    {"role": "user", "content": [{"type": "input_text", "text": msg.content}]}
                )
            else:
                items.append(
                    {"role": "assistant", "content": [{"type": "output_text", "text": msg.content}]}
                )

        hist_imgs = list(recent_images or [])
        cur_imgs: List[ScreenshotPayload] = []
        if screenshot is not None:
            cur_imgs.append(screenshot)
        if extra_images:
            cur_imgs.extend(extra_images)
        pdfs = list(extra_pdfs or [])

        user_content: List[dict] = []
        if not hist_imgs:
            user_content.append({"type": "input_text", "text": user_text})
            for img in cur_imgs:
                detail_mode = "high" if img.width >= 1600 else "auto"
                user_content.append(
                    {
                        "type": "input_image",
                        "image_url": f"data:image/jpeg;base64,{img.base64_str}",
                        "detail": detail_mode,
                    }
                )
            for fname, pdf_b64 in pdfs:
                user_content.append(
                    {
                        "type": "input_file",
                        "filename": fname,
                        "file_data": f"data:application/pdf;base64,{pdf_b64}",
                    }
                )
        else:
            for idx, (label, img) in enumerate(hist_imgs, start=1):
                user_content.append(
                    {"type": "input_text", "text": f"[稍早看過的歷史畫面 {idx}（{label}）]"}
                )
                user_content.append(
                    {
                        "type": "input_image",
                        "image_url": f"data:image/jpeg;base64,{img.base64_str}",
                        "detail": "auto",
                    }
                )
            if cur_imgs or pdfs:
                user_content.append(
                    {
                        "type": "input_text",
                        "text": "[以下為本次最新附帶的圖片或文件，請結合前述歷史畫面回應使用者]",
                    }
                )
                for img in cur_imgs:
                    user_content.append(
                        {
                            "type": "input_image",
                            "image_url": f"data:image/jpeg;base64,{img.base64_str}",
                            "detail": "auto",
                        }
                    )
                for fname, pdf_b64 in pdfs:
                    user_content.append(
                        {
                            "type": "input_file",
                            "filename": fname,
                            "file_data": f"data:application/pdf;base64,{pdf_b64}",
                        }
                    )
                user_content.append({"type": "input_text", "text": user_text})
            else:
                user_content.append(
                    {
                        "type": "input_text",
                        "text": (
                            f"[以上為稍早看過的最近 {len(hist_imgs)} 張畫面，僅供回答使用者追問時參考]\n"
                            f"{user_text}"
                        ),
                    }
                )
        items.append({"role": "user", "content": user_content})
        return items

    async def _stream_gemini(
        self,
        cfg: AppConfig,
        system_prompt: str,
        history: List[ChatMessage],
        user_text: str,
        screenshot: Optional[ScreenshotPayload],
        recent_images: Optional[List[Tuple[str, ScreenshotPayload]]] = None,
        extra_images: Optional[List[ScreenshotPayload]] = None,
        extra_pdfs: Optional[List[Tuple[str, str]]] = None,
    ) -> AsyncGenerator[str, None]:
        api_key = self.vault.get("gemini_api_key")
        if not api_key:
            raise AIServiceError("尚未設定 Gemini API Key，請先到「設定 → AI 模型」輸入金鑰。")

        model = cfg.ai.gemini_model.strip() or "gemini-3.8-flash"
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:streamGenerateContent?alt=sse"

        contents = []
        for msg in history:
            role = "user" if msg.role == "user" else "model"
            contents.append({"role": role, "parts": [{"text": msg.content}]})

        user_parts = self._build_gemini_user_parts(user_text, screenshot, recent_images, extra_images, extra_pdfs)
        contents.append({"role": "user", "parts": user_parts})

        payload = {
            "system_instruction": {"parts": [{"text": system_prompt}]},
            "contents": contents,
            "generationConfig": {
                "temperature": cfg.ai.temperature,
                "maxOutputTokens": cfg.ai.max_tokens,
            },
        }

        try:
            async with httpx.AsyncClient(timeout=cfg.ai.timeout_seconds) as client:
                async with client.stream(
                    "POST",
                    url,
                    headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                    json=payload,
                ) as resp:
                    if resp.status_code != 200:
                        await resp.aread()
                        raise AIServiceError(
                            f"Gemini API 回傳錯誤 ({resp.status_code})：{_extract_http_error(resp)}"
                        )
                    async for line in resp.aiter_lines():
                        if not line or not line.startswith("data:"):
                            continue
                        raw_data = line[5:].strip()
                        if not raw_data or raw_data == "[DONE]":
                            continue
                        try:
                            obj = json.loads(raw_data)
                            parts = obj.get("candidates", [{}])[0].get("content", {}).get("parts", [])
                            piece = _extract_gemini_text_parts(parts)
                            if piece:
                                yield piece
                        except Exception:
                            continue
        except AIServiceError:
            raise
        except httpx.TimeoutException:
            raise AIServiceError("連線 Gemini 串流逾時，請檢查網路狀態或稍後再試。")
        except httpx.HTTPError as exc:
            raise AIServiceError(f"無法連線到 Gemini API：{type(exc).__name__}")

    async def _stream_openai_responses(
        self,
        cfg: AppConfig,
        base_url: str,
        api_key: str,
        model: str,
        system_prompt: str,
        history: List[ChatMessage],
        user_text: str,
        screenshot: Optional[ScreenshotPayload],
        recent_images: Optional[List[Tuple[str, ScreenshotPayload]]] = None,
        extra_images: Optional[List[ScreenshotPayload]] = None,
        extra_pdfs: Optional[List[Tuple[str, str]]] = None,
    ) -> AsyncGenerator[str, None]:
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        }
        payload = {
            "model": model,
            "instructions": system_prompt,
            "input": self._build_openai_responses_input(
                history, user_text, screenshot, recent_images, extra_images, extra_pdfs
            ),
            "max_output_tokens": max(cfg.ai.max_tokens, 2048),
            "stream": True,
        }
        try:
            async with httpx.AsyncClient(timeout=cfg.ai.timeout_seconds) as client:
                async with client.stream(
                    "POST", f"{base_url}/responses", headers=headers, json=payload
                ) as resp:
                    if resp.status_code != 200:
                        await resp.aread()
                        raise AIServiceError(
                            f"openai API 回傳錯誤 ({resp.status_code})：{_extract_http_error(resp)}"
                        )
                    async for line in resp.aiter_lines():
                        if not line or not line.startswith("data:"):
                            continue
                        raw_data = line[5:].strip()
                        if not raw_data or raw_data == "[DONE]":
                            break
                        try:
                            obj = json.loads(raw_data)
                            ev_type = obj.get("type", "")
                            if ev_type == "response.output_text.delta":
                                piece = obj.get("delta") or ""
                                if piece:
                                    yield piece
                        except Exception:
                            continue
        except AIServiceError:
            raise
        except httpx.TimeoutException:
            raise AIServiceError("連線 openai 串流逾時，請檢查網路狀態或 API 位址。")
        except httpx.HTTPError as exc:
            raise AIServiceError(f"無法連線到 openai API：{type(exc).__name__}")

    async def _call_openai_responses(
        self,
        cfg: AppConfig,
        base_url: str,
        api_key: str,
        model: str,
        system_prompt: str,
        history: List[ChatMessage],
        user_text: str,
        screenshot: Optional[ScreenshotPayload],
        recent_images: Optional[List[Tuple[str, ScreenshotPayload]]] = None,
        extra_images: Optional[List[ScreenshotPayload]] = None,
        extra_pdfs: Optional[List[Tuple[str, str]]] = None,
    ) -> Tuple[str, str]:
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        }
        payload = {
            "model": model,
            "instructions": system_prompt,
            "input": self._build_openai_responses_input(
                history, user_text, screenshot, recent_images, extra_images, extra_pdfs
            ),
            "max_output_tokens": max(cfg.ai.max_tokens, 2048),
        }
        try:
            async with httpx.AsyncClient(timeout=cfg.ai.timeout_seconds) as client:
                resp = await client.post(
                    f"{base_url}/responses", headers=headers, json=payload
                )
        except httpx.TimeoutException:
            raise AIServiceError("連線 openai 逾時，請檢查網路狀態或 API 位址。")
        except httpx.HTTPError as exc:
            raise AIServiceError(f"無法連線到 openai API：{type(exc).__name__}")

        if resp.status_code != 200:
            detail = _extract_http_error(resp)
            raise AIServiceError(f"openai API 回傳錯誤 ({resp.status_code})：{detail}")

        text = _extract_responses_text(resp.json())
        if not text:
            raise AIServiceError("openai 回傳格式異常，無法解析回覆。")
        return text, model

    async def _stream_openai_compat(
        self,
        cfg: AppConfig,
        provider: str,
        system_prompt: str,
        history: List[ChatMessage],
        user_text: str,
        screenshot: Optional[ScreenshotPayload],
        recent_images: Optional[List[Tuple[str, ScreenshotPayload]]] = None,
        extra_images: Optional[List[ScreenshotPayload]] = None,
        extra_pdfs: Optional[List[Tuple[str, str]]] = None,
        model_override: Optional[str] = None,
    ) -> AsyncGenerator[str, None]:
        if provider == "nvidia":
            api_key = self.vault.get("nvidia_api_key")
            base_url = (cfg.ai.nvidia_base_url or "https://integrate.api.nvidia.com/v1").rstrip("/")
            model = (model_override or cfg.ai.nvidia_model or "").strip() or "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning"
            if not api_key:
                raise AIServiceError("尚未設定 NVIDIA NIM API Key，請先到「設定 → AI 模型」輸入金鑰。")
        elif provider == "deepseek":
            api_key = self.vault.get("deepseek_api_key")
            base_url = cfg.ai.deepseek_base_url.rstrip("/")
            model = normalize_deepseek_model(model_override or cfg.ai.deepseek_model)
            if not api_key:
                raise AIServiceError("尚未設定 DeepSeek API Key，請先到「設定 → AI 模型」輸入金鑰。")
        elif provider == "openai":
            api_key = self.vault.get("openai_api_key")
            base_url = cfg.ai.openai_base_url.rstrip("/")
            model = (model_override or cfg.ai.openai_model or "").strip() or "gpt-6-luna"
            if not api_key:
                raise AIServiceError("尚未設定 OpenAI API Key，請先到「設定 → AI 模型」輸入金鑰。")
            if "api.openai.com" in base_url.lower() and is_openai_nextgen_model(model):
                async for piece in self._stream_openai_responses(
                    cfg, base_url, api_key, model, system_prompt, history, user_text, screenshot, recent_images, extra_images, extra_pdfs
                ):
                    yield piece
                return
        elif provider == "local_llm":
            api_key = self.vault.get("local_llm_api_key") or ""
            base_url = cfg.ai.local_llm_base_url.rstrip("/") or "http://127.0.0.1:11434/v1"
            model = (model_override or cfg.ai.local_llm_model or "").strip() or "qwen2.5:7b"
        else:
            api_key = self.vault.get("custom_api_key")
            base_url = cfg.ai.custom_base_url.rstrip("/")
            model = (model_override or cfg.ai.custom_model or "").strip() or "local-model"

        messages: List[dict] = [{"role": "system", "content": system_prompt}]
        for msg in history:
            role = "user" if msg.role == "user" else "assistant"
            messages.append({"role": role, "content": msg.content})

        messages.append(
            {
                "role": "user",
                "content": self._build_openai_user_content(
                    user_text, screenshot, recent_images, extra_images, omit_detail=(provider == "nvidia")
                ),
            }
        )

        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

        effective_max_tokens = cfg.ai.max_tokens
        if provider == "deepseek" and any(k in model.lower() for k in ("flash", "pro", "reasoner")):
            # DeepSeek V4/Flash emit reasoning_content before final answer; ensure sufficient budget
            effective_max_tokens = max(effective_max_tokens, 2048)
        elif provider == "nvidia":
            effective_max_tokens = max(effective_max_tokens, 1024)

        nextgen_oai = is_openai_nextgen_model(model)
        payload: dict = {
            "model": model,
            "messages": messages,
            "stream": True,
        }
        if nextgen_oai:
            payload["max_completion_tokens"] = max(effective_max_tokens, 2048)
        else:
            payload["temperature"] = cfg.ai.temperature
            payload["max_tokens"] = effective_max_tokens
        if provider == "nvidia":
            payload["chat_template_kwargs"] = {"enable_thinking": False}

        try:
            async with httpx.AsyncClient(timeout=cfg.ai.timeout_seconds) as client:
                async with client.stream(
                    "POST", f"{base_url}/chat/completions", headers=headers, json=payload
                ) as resp:
                    if resp.status_code != 200:
                        await resp.aread()
                        raise AIServiceError(
                            f"{provider} API 回傳錯誤 ({resp.status_code})：{_extract_http_error(resp)}"
                        )
                    async for line in resp.aiter_lines():
                        if not line or not line.startswith("data:"):
                            continue
                        raw_data = line[5:].strip()
                        if not raw_data or raw_data == "[DONE]":
                            break
                        try:
                            obj = json.loads(raw_data)
                            delta = obj.get("choices", [{}])[0].get("delta", {})
                            piece = delta.get("content") or ""
                            if piece:
                                yield piece
                        except Exception:
                            continue
        except AIServiceError:
            raise
        except httpx.TimeoutException:
            raise AIServiceError(f"連線 {provider} 串流逾時，請檢查網路狀態或 API 位址。")
        except httpx.HTTPError as exc:
            raise AIServiceError(f"無法連線到 {provider} API：{type(exc).__name__}")

    async def summarize_memory(
        self, cfg: AppConfig, messages: List[ChatMessage]
    ) -> Tuple[str, List[str]]:
        """Summarizes older turns into a concise Traditional Chinese summary + user facts."""
        if not messages:
            return "", []
        transcript = "\n".join(
            f"{'使用者' if m.role == 'user' else 'Hanser'}: {m.content}" for m in messages
        )
        prompt = (
            "請將以下對話整理成 JSON 格式，包含兩個欄位：\n"
            '{"summary": "2~3句繁體中文對話重點摘要", "facts": ["值得長期記住的使用者資訊或偏好（沒有就給空陣列）"]}\n'
            "只輸出純 JSON，不要加任何程式碼區塊或額外說明。\n\n"
            f"對話內容：\n{transcript}"
        )
        try:
            reply = await self.chat(
                cfg=cfg,
                system_prompt="你是精確的對話記憶整理助手，只回傳合法的 JSON。",
                history=[],
                user_text=prompt,
                screenshot=None,
            )
            raw = reply.text
            m = re.search(r"\{[\s\S]*\}", raw)
            if m:
                parsed = json.loads(m.group(0))
                summary = str(parsed.get("summary", "")).strip()
                facts = [str(x).strip() for x in parsed.get("facts", []) if str(x).strip()]
                return summary, facts
        except Exception as exc:
            logger.warning("LLM memory summarization fell back to local summary: %s", exc)

        # Safe deterministic fallback so memory compaction NEVER fails or loses data
        user_lines = [m.content for m in messages if m.role == "user"]
        preview = "；".join(line[:30] for line in user_lines[:4])
        return f"過去對話提及：{preview}", []

    async def generate_daily_journal(
        self,
        cfg: AppConfig,
        persona_name: str,
        user_nickname: str,
        speaking_style: str,
        messages: List[ChatMessage],
        recent_facts: List[str],
    ) -> Tuple[str, str, str]:
        """Generates a charming first-person character daily journal entry (title, mood, content)."""
        transcript = "\n".join(
            f"{user_nickname if m.role == 'user' else persona_name}: {m.content}"
            for m in messages[-24:]
        )
        facts_str = "；".join(recent_facts[-8:]) if recent_facts else "無特別新增"
        prompt = (
            f"請以「{persona_name}」的第一人稱視角，用自己的口吻寫一篇今天陪伴「{user_nickname}」的簡短私密日記。\n"
            f"說話風格：{speaking_style}\n"
            "請輸出純 JSON，格式如下（不要加 Markdown 程式碼區塊）：\n"
            '{"title": "10字內可愛標題", "mood": "neutral|happy|excited|shy|confident|impatient|thinking|stretching|surprised|wave|cheer|bow|sad|eureka|proud|curious|sleepy|hand_raise|present|guard|hair_flip", "content": "80~160字繁體中文日記內容"}\n\n'
            f"近期記憶：{facts_str}\n"
            f"今日互動對話：\n{transcript or '今天靜靜待在桌面上陪著對方。'}"
        )
        try:
            reply = await self.chat(
                cfg=cfg,
                system_prompt="你正在幫桌面角色撰寫每日日記，只輸出合法 JSON。",
                history=[],
                user_text=prompt,
                screenshot=None,
            )
            m = re.search(r"\{[\s\S]*\}", reply.text)
            if m:
                parsed = json.loads(m.group(0))
                title = str(parsed.get("title") or "").strip()[:30]
                mood = str(parsed.get("mood") or "confident").strip().lower()
                if mood not in VALID_EMOTIONS:
                    mood = "confident"
                content = str(parsed.get("content") or "").strip()
                if content:
                    return title or f"{persona_name} 的今日小記", mood, content
        except Exception as exc:
            logger.warning("Daily journal LLM generation fell back to local template: %s", exc)

        # Deterministic offline fallback so journal works even without API key
        user_msgs = [m.content for m in messages if m.role == "user"]
        if user_msgs:
            snippet = "、".join(t[:18] for t in user_msgs[-3:])
            content = f"今天在桌面上陪著{user_nickname}，我們聊到了「{snippet}」這些事。雖然時間過得很快，但能待在螢幕前看著對方忙碌又偶爾跟我搭話，感覺真的很開心呢！"
        else:
            content = f"今天靜靜待在桌面上陪著{user_nickname}工作與休息。明天也要記得多喝水、別太晚睡喔！"
        return f"和{user_nickname}在一起的一天", "confident", content

    async def _call_gemini(
        self,
        cfg: AppConfig,
        system_prompt: str,
        history: List[ChatMessage],
        user_text: str,
        screenshot: Optional[ScreenshotPayload],
        recent_images: Optional[List[Tuple[str, ScreenshotPayload]]] = None,
        extra_images: Optional[List[ScreenshotPayload]] = None,
        extra_pdfs: Optional[List[Tuple[str, str]]] = None,
    ) -> str:
        api_key = self.vault.get("gemini_api_key")
        if not api_key:
            raise AIServiceError("尚未設定 Gemini API Key，請先到「設定 → AI 模型」輸入金鑰。")

        model = cfg.ai.gemini_model.strip() or "gemini-3.8-flash"
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

        contents = []
        for msg in history:
            role = "user" if msg.role == "user" else "model"
            contents.append({"role": role, "parts": [{"text": msg.content}]})

        user_parts = self._build_gemini_user_parts(user_text, screenshot, recent_images, extra_images, extra_pdfs)
        contents.append({"role": "user", "parts": user_parts})

        payload = {
            "system_instruction": {"parts": [{"text": system_prompt}]},
            "contents": contents,
            "generationConfig": {
                "temperature": cfg.ai.temperature,
                "maxOutputTokens": cfg.ai.max_tokens,
            },
        }

        try:
            async with httpx.AsyncClient(timeout=cfg.ai.timeout_seconds) as client:
                resp = await client.post(
                    url,
                    headers={"x-goog-api-key": api_key, "Content-Type": "application/json"},
                    json=payload,
                )
        except httpx.TimeoutException:
            raise AIServiceError("連線 Gemini 逾時，請檢查網路狀態或稍後再試。")
        except httpx.HTTPError as exc:
            raise AIServiceError(f"無法連線到 Gemini API：{type(exc).__name__}")

        if resp.status_code != 200:
            detail = _extract_http_error(resp)
            raise AIServiceError(f"Gemini API 回傳錯誤 ({resp.status_code})：{detail}")

        data = resp.json()
        try:
            candidates = data.get("candidates") or []
            parts = candidates[0]["content"]["parts"]
            return _extract_gemini_text_parts(parts).strip()
        except Exception:
            raise AIServiceError("Gemini 回傳格式異常，沒有取得文字內容。")

    async def _call_openai_compat(
        self,
        cfg: AppConfig,
        provider: str,
        system_prompt: str,
        history: List[ChatMessage],
        user_text: str,
        screenshot: Optional[ScreenshotPayload],
        recent_images: Optional[List[Tuple[str, ScreenshotPayload]]] = None,
        extra_images: Optional[List[ScreenshotPayload]] = None,
        extra_pdfs: Optional[List[Tuple[str, str]]] = None,
        model_override: Optional[str] = None,
    ) -> Tuple[str, str]:
        if provider == "nvidia":
            api_key = self.vault.get("nvidia_api_key")
            base_url = (cfg.ai.nvidia_base_url or "https://integrate.api.nvidia.com/v1").rstrip("/")
            model = (model_override or cfg.ai.nvidia_model or "").strip() or "nvidia/nemotron-3-nano-omni-30b-a3b-reasoning"
            if not api_key:
                raise AIServiceError("尚未設定 NVIDIA NIM API Key，請先到「設定 → AI 模型」輸入金鑰。")
        elif provider == "deepseek":
            api_key = self.vault.get("deepseek_api_key")
            base_url = cfg.ai.deepseek_base_url.rstrip("/")
            model = normalize_deepseek_model(model_override or cfg.ai.deepseek_model)
            if not api_key:
                raise AIServiceError("尚未設定 DeepSeek API Key，請先到「設定 → AI 模型」輸入金鑰。")
        elif provider == "openai":
            api_key = self.vault.get("openai_api_key")
            base_url = cfg.ai.openai_base_url.rstrip("/")
            model = (model_override or cfg.ai.openai_model or "").strip() or "gpt-6-luna"
            if not api_key:
                raise AIServiceError("尚未設定 OpenAI API Key，請先到「設定 → AI 模型」輸入金鑰。")
            if "api.openai.com" in base_url.lower() and is_openai_nextgen_model(model):
                return await self._call_openai_responses(
                    cfg, base_url, api_key, model, system_prompt, history, user_text, screenshot, recent_images, extra_images, extra_pdfs
                )
        elif provider == "local_llm":
            api_key = self.vault.get("local_llm_api_key") or ""
            base_url = cfg.ai.local_llm_base_url.rstrip("/") or "http://127.0.0.1:11434/v1"
            model = (model_override or cfg.ai.local_llm_model or "").strip() or "qwen2.5:7b"
        else:
            api_key = self.vault.get("custom_api_key")
            base_url = cfg.ai.custom_base_url.rstrip("/")
            model = (model_override or cfg.ai.custom_model or "").strip() or "local-model"

        messages: List[dict] = [{"role": "system", "content": system_prompt}]
        for msg in history:
            role = "user" if msg.role == "user" else "assistant"
            messages.append({"role": role, "content": msg.content})

        messages.append(
            {
                "role": "user",
                "content": self._build_openai_user_content(
                    user_text, screenshot, recent_images, extra_images, omit_detail=(provider == "nvidia")
                ),
            }
        )

        headers = {"Content-Type": "application/json"}
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

        effective_max_tokens = cfg.ai.max_tokens
        if provider == "deepseek" and any(k in model.lower() for k in ("flash", "pro", "reasoner")):
            effective_max_tokens = max(effective_max_tokens, 2048)
        elif provider == "nvidia":
            effective_max_tokens = max(effective_max_tokens, 1024)

        nextgen_oai = is_openai_nextgen_model(model)
        payload: dict = {
            "model": model,
            "messages": messages,
        }
        if nextgen_oai:
            payload["max_completion_tokens"] = max(effective_max_tokens, 2048)
        else:
            payload["temperature"] = cfg.ai.temperature
            payload["max_tokens"] = effective_max_tokens
        if provider == "nvidia":
            payload["chat_template_kwargs"] = {"enable_thinking": False}

        try:
            async with httpx.AsyncClient(timeout=cfg.ai.timeout_seconds) as client:
                resp = await client.post(
                    f"{base_url}/chat/completions", headers=headers, json=payload
                )
        except httpx.TimeoutException:
            raise AIServiceError(f"連線 {provider} 逾時，請檢查網路狀態或 API 位址。")
        except httpx.HTTPError as exc:
            raise AIServiceError(f"無法連線到 {provider} API：{type(exc).__name__}")

        if resp.status_code != 200:
            detail = _extract_http_error(resp)
            raise AIServiceError(f"{provider} API 回傳錯誤 ({resp.status_code})：{detail}")

        data = resp.json()
        try:
            text = data["choices"][0]["message"]["content"]
            return (text or "").strip(), model
        except Exception:
            raise AIServiceError(f"{provider} 回傳格式異常，無法解析回覆。")


def _is_vision_unsupported_error(err_msg: str) -> bool:
    low = (err_msg or "").lower()
    if "(400)" not in low and "(422)" not in low and "unsupported" not in low and "not support" not in low:
        return False
    hints = (
        "image_url", "image", "vision", "multimodal", "unknown variant",
        "does not support", "not support", "invalid content", "expected a string",
        "input_image", "input_file", "inline_data",
    )
    return any(h in low for h in hints)


def _extract_http_error(resp: httpx.Response) -> str:
    try:
        j = resp.json()
        if isinstance(j, dict):
            err = j.get("error")
            if isinstance(err, dict):
                return str(err.get("message") or err.get("status") or resp.reason_phrase)[:200]
            if isinstance(err, str):
                return err[:200]
    except Exception:
        pass
    return (resp.text or resp.reason_phrase or "未知錯誤")[:200]
