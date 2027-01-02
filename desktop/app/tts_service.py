"""Text-to-Speech service supporting Fish Audio, SiliconFlow (CosyVoice 2), MiniMax (T2A v2), and GPT-SoVITS."""
from __future__ import annotations

import asyncio
import base64
import json
import logging
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlencode

import httpx

from app.config import AppConfig
from app.paths import get_assets_root
from app.security import SecretVault

logger = logging.getLogger(__name__)


class TTSError(RuntimeError):
    """User-friendly TTS synthesis error."""


@dataclass
class TTSResult:
    audio_bytes: bytes
    media_type: str
    source: str  # "fish_audio" | "siliconflow" | "minimax" | "remote" | "local"


def split_tts_segments(text: str, max_len: int = 48) -> List[str]:
    """
    Splits Chinese/mixed replies into natural spoken sentences for low-latency sequential TTS playback.
    Strips markdown symbols & bracketed stage directions so Hanser reads cleanly.
    """
    cleaned = re.sub(r"[*`#_~>]+", "", text or "")
    cleaned = re.sub(r"\[[^\]]*\]", "", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()
    if not cleaned:
        return []

    raw_parts = re.split(r"(?<=[。！？!?；;…\n])", cleaned)
    segments: List[str] = []
    buf = ""
    for part in raw_parts:
        part = part.strip()
        if not part:
            continue
        if len(buf) + len(part) <= max_len:
            buf += part
        else:
            if buf:
                segments.append(buf)
            if len(part) > max_len:
                sub_parts = re.split(r"(?<=[，,、])", part)
                sub_buf = ""
                for sp in sub_parts:
                    if len(sub_buf) + len(sp) <= max_len:
                        sub_buf += sp
                    else:
                        if sub_buf.strip():
                            segments.append(sub_buf.strip())
                        sub_buf = sp
                buf = sub_buf.strip()
            else:
                buf = part
    if buf.strip():
        segments.append(buf.strip())
    return segments


class TTSService:
    """Multi-provider TTS service: Fish Audio, SiliconFlow CosyVoice2, MiniMax T2A v2, and GPT-SoVITS."""

    def __init__(self, vault: SecretVault, local_sovits_mgr: Optional[Any] = None) -> None:
        self.vault = vault
        self.local_sovits_mgr = local_sovits_mgr

    def _resolve_local_ref_file(self, cfg: AppConfig) -> Optional[Path]:
        raw = (cfg.tts.ref_audio_path or "").strip() or "voice/ref.wav"
        p = Path(raw)
        if not p.is_absolute():
            p = get_assets_root() / raw
        if p.is_file():
            return p.resolve()
        return None

    def _resolve_ref_audio(self, cfg: AppConfig, is_remote: bool) -> str:
        if is_remote and cfg.tts.remote_ref_audio_path.strip():
            return cfg.tts.remote_ref_audio_path.strip()
        local_file = self._resolve_local_ref_file(cfg)
        if local_file:
            return str(local_file)
        return (cfg.tts.ref_audio_path or "").strip() or "voice/ref.wav"

    async def synthesize(self, cfg: AppConfig, text: str) -> TTSResult:
        if not cfg.tts.enabled or cfg.tts.mode == "off":
            raise TTSError("語音合成目前為關閉狀態。")
        clean_text = (text or "").strip()
        if not clean_text:
            raise TTSError("沒有可合成的文字內容。")

        mode = cfg.tts.mode
        if mode == "fish_audio":
            audio, media_type = await self._call_fish_audio(cfg, clean_text)
            return TTSResult(audio_bytes=audio, media_type=media_type, source="fish_audio")
        if mode == "siliconflow":
            audio, media_type = await self._call_siliconflow(cfg, clean_text)
            return TTSResult(audio_bytes=audio, media_type=media_type, source="siliconflow")
        if mode == "minimax":
            audio, media_type = await self._call_minimax(cfg, clean_text)
            return TTSResult(audio_bytes=audio, media_type=media_type, source="minimax")

        # GPT-SoVITS (remote_first / remote_only / local_only)
        attempts: List[Tuple[str, str]] = []
        remote = cfg.tts.remote_url.strip().rstrip("/")
        local = cfg.tts.local_url.strip().rstrip("/")

        if mode == "remote_first":
            if remote:
                attempts.append(("remote", remote))
            if local:
                attempts.append(("local", local))
        elif mode == "remote_only":
            if remote:
                attempts.append(("remote", remote))
        elif mode == "local_only":
            if local:
                attempts.append(("local", local))

        if not attempts:
            raise TTSError("尚未設定遠端或本機 GPT-SoVITS 服務網址。")

        errors: List[str] = []
        for source_name, base_url in attempts:
            try:
                audio, media_type = await self._call_gptsovits(
                    cfg, base_url, clean_text, is_remote=(source_name == "remote")
                )
                return TTSResult(audio_bytes=audio, media_type=media_type, source=source_name)
            except Exception as exc:
                label = "遠端 GPT-SoVITS" if source_name == "remote" else "本機 GPT-SoVITS"
                logger.warning("%s synthesis failed (%s): %s", label, base_url, exc)
                errors.append(f"{label}: {exc}")

        raise TTSError("語音合成失敗 — " + "；".join(errors))

    # -----------------------------------------------------------------------
    # 1. Fish Audio (https://api.fish.audio/v1/tts)
    # -----------------------------------------------------------------------
    async def _call_fish_audio(self, cfg: AppConfig, text: str) -> Tuple[bytes, str]:
        api_key = (self.vault.get("fish_api_key") or "").strip()
        if not api_key:
            raise TTSError("尚未設定 Fish Audio API Key，請到「語音設定」填入後再試。")

        base = (cfg.tts.fish_base_url or "https://api.fish.audio").strip().rstrip("/")
        endpoint = base if base.endswith("/v1/tts") else f"{base}/v1/tts"
        model_name = (cfg.tts.fish_model or "s3-pro-free").strip()

        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
            "model": model_name,
        }
        payload: Dict[str, Any] = {
            "text": text,
            "format": "mp3",
            "latency": cfg.tts.fish_latency or "balanced",
            "prosody": {
                "speed": float(cfg.tts.speed_factor),
                "volume": 0,
            },
        }
        ref_id = (cfg.tts.fish_reference_id or "").strip()
        if ref_id:
            payload["reference_id"] = ref_id
        else:
            local_ref = self._resolve_local_ref_file(cfg)
            if local_ref:
                payload["references"] = [
                    {
                        "audio": base64.b64encode(local_ref.read_bytes()).decode("ascii"),
                        "text": (cfg.tts.prompt_text or "").strip(),
                    }
                ]

        try:
            async with httpx.AsyncClient(timeout=cfg.tts.timeout_seconds) as client:
                resp = await client.post(endpoint, json=payload, headers=headers)
        except httpx.RequestError as exc:
            raise TTSError(f"無法連線至 Fish Audio（若在中國大陸請確認代理設定）：{type(exc).__name__}")

        if resp.status_code == 401:
            raise TTSError("Fish Audio API Key 無效或未授權，請確認金鑰是否正確。")
        if resp.status_code == 402:
            raise TTSError(
                "Fish Audio 帳戶餘額不足：使用付費模型需先至官網儲值，或可先改選免費測試端點 s3-pro-free。"
            )
        if resp.status_code == 429:
            raise TTSError("Fish Audio 請求過於頻繁（免費試用端點有速率限制），請稍候再試或切換至付費模型。")
        if resp.status_code != 200:
            raise TTSError(f"Fish Audio HTTP {resp.status_code}: {(resp.text or '')[:160]}")

        content_type = resp.headers.get("content-type", "audio/mpeg").split(";")[0].strip()
        if len(resp.content) < 128 or "application/json" in content_type:
            raise TTSError(f"Fish Audio 未回傳有效音訊：{(resp.text or '')[:160]}")
        return resp.content, content_type or "audio/mpeg"

    # -----------------------------------------------------------------------
    # 2. SiliconFlow / 矽基流動 (CosyVoice 2 - /v1/audio/speech)
    # -----------------------------------------------------------------------
    async def _call_siliconflow(self, cfg: AppConfig, text: str) -> Tuple[bytes, str]:
        api_key = (self.vault.get("siliconflow_api_key") or "").strip()
        if not api_key:
            raise TTSError("尚未設定矽基流動 (SiliconFlow) API Key，請到「語音設定」填入後再試。")

        base = (cfg.tts.siliconflow_base_url or "https://api.siliconflow.cn").strip().rstrip("/")
        endpoint = base if base.endswith("/audio/speech") else f"{base}/v1/audio/speech"
        model_name = (cfg.tts.siliconflow_model or "FunAudioLLM/CosyVoice2-0.5B").strip()
        voice = (cfg.tts.siliconflow_voice or f"{model_name}:anna").strip()

        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        payload: Dict[str, Any] = {
            "model": model_name,
            "input": text,
            "voice": voice,
            "response_format": "mp3",
            "speed": float(cfg.tts.speed_factor),
        }

        try:
            async with httpx.AsyncClient(timeout=cfg.tts.timeout_seconds) as client:
                resp = await client.post(endpoint, json=payload, headers=headers)
        except httpx.RequestError as exc:
            raise TTSError(f"無法連線至矽基流動：{type(exc).__name__}")

        if resp.status_code == 401:
            raise TTSError("矽基流動 API Key 無效，請檢查金鑰是否正確。")
        if resp.status_code in (402, 403):
            raise TTSError(f"矽基流動餘額不足或無權限（HTTP {resp.status_code}），請至官網檢查餘額。")
        if resp.status_code == 429:
            raise TTSError("矽基流動請求過於頻繁，請稍候再試。")
        if resp.status_code != 200:
            raise TTSError(f"矽基流動 HTTP {resp.status_code}: {(resp.text or '')[:160]}")

        content_type = resp.headers.get("content-type", "audio/mpeg").split(";")[0].strip()
        if len(resp.content) < 128 or "application/json" in content_type:
            raise TTSError(f"矽基流動未回傳有效音訊：{(resp.text or '')[:160]}")
        return resp.content, content_type or "audio/mpeg"

    # -----------------------------------------------------------------------
    # 3. MiniMax / 海螺語音 (T2A v2 - /v1/t2a_v2)
    # -----------------------------------------------------------------------
    async def _call_minimax(self, cfg: AppConfig, text: str) -> Tuple[bytes, str]:
        api_key = (self.vault.get("minimax_api_key") or "").strip()
        if not api_key:
            raise TTSError("尚未設定 MiniMax API Key，請到「語音設定」填入後再試。")

        base = (cfg.tts.minimax_base_url or "https://api.minimaxi.com").strip().rstrip("/")
        endpoint = base if base.endswith("/v1/t2a_v2") else f"{base}/v1/t2a_v2"
        params = {}
        group_id = (cfg.tts.minimax_group_id or "").strip()
        if group_id:
            params["GroupId"] = group_id

        headers = {
            "Authorization": f"Bearer {api_key}",
            "Content-Type": "application/json",
        }
        payload: Dict[str, Any] = {
            "model": (cfg.tts.minimax_model or "speech-2.8-turbo").strip(),
            "text": text,
            "stream": False,
            "voice_setting": {
                "voice_id": (cfg.tts.minimax_voice_id or "female-shaonv").strip(),
                "speed": float(cfg.tts.speed_factor),
                "vol": 1.0,
                "pitch": 0,
            },
            "audio_setting": {
                "sample_rate": 32000,
                "bitrate": 128000,
                "format": "mp3",
                "channel": 1,
            },
        }

        try:
            async with httpx.AsyncClient(timeout=cfg.tts.timeout_seconds) as client:
                resp = await client.post(endpoint, params=params or None, json=payload, headers=headers)
        except httpx.RequestError as exc:
            raise TTSError(f"無法連線至 MiniMax：{type(exc).__name__}")

        if resp.status_code == 401:
            raise TTSError("MiniMax API Key 無效或未授權，請確認金鑰與站點（大陸站／國際站）是否匹配。")
        if resp.status_code != 200:
            raise TTSError(f"MiniMax HTTP {resp.status_code}: {(resp.text or '')[:160]}")

        try:
            body = resp.json()
        except Exception:
            raise TTSError(f"MiniMax 回應格式異常：{(resp.text or '')[:160]}")

        base_resp = body.get("base_resp") or {}
        status_code = base_resp.get("status_code", 0)
        if status_code not in (0, None):
            status_msg = base_resp.get("status_msg") or "未知錯誤"
            raise TTSError(f"MiniMax 錯誤 ({status_code}): {status_msg}")

        audio_hex = ((body.get("data") or {}).get("audio") or "").strip()
        if not audio_hex:
            raise TTSError("MiniMax 未回傳音訊資料，請檢查 Voice ID 與模型設定。")

        try:
            audio_bytes = bytes.fromhex(audio_hex)
        except ValueError:
            try:
                audio_bytes = base64.b64decode(audio_hex)
            except Exception:
                raise TTSError("無法解碼 MiniMax 回傳的音訊資料。")

        if len(audio_bytes) < 128:
            raise TTSError("MiniMax 回傳的音訊資料過短。")
        return audio_bytes, "audio/mpeg"

    # -----------------------------------------------------------------------
    # One-click Local ref.wav Voice Cloning Registration (SiliconFlow / MiniMax)
    # -----------------------------------------------------------------------
    async def clone_local_voice(self, cfg: AppConfig, provider: str) -> Dict[str, Any]:
        local_ref = self._resolve_local_ref_file(cfg)
        if not local_ref:
            raise TTSError(f"找不到本地參考音檔：{cfg.tts.ref_audio_path or 'voice/ref.wav'}")

        audio_bytes = local_ref.read_bytes()
        mime = "audio/wav" if local_ref.suffix.lower() == ".wav" else "audio/mpeg"

        if provider == "siliconflow":
            api_key = (self.vault.get("siliconflow_api_key") or "").strip()
            if not api_key:
                raise TTSError("請先填入矽基流動 API Key 後再上傳克隆音色。")
            base = (cfg.tts.siliconflow_base_url or "https://api.siliconflow.cn").strip().rstrip("/")
            endpoint = f"{base}/v1/uploads/audio/voice"
            model_name = (cfg.tts.siliconflow_model or "FunAudioLLM/CosyVoice2-0.5B").strip()
            custom_name = f"hanser_{int(time.time()) % 100000}"
            form_data = {
                "model": model_name,
                "customName": custom_name,
                "text": (cfg.tts.prompt_text or "就我一個人，怎麼?你想一起來?").strip(),
            }
            files = {"file": (local_ref.name, audio_bytes, mime)}
            async with httpx.AsyncClient(timeout=45.0) as client:
                resp = await client.post(
                    endpoint,
                    headers={"Authorization": f"Bearer {api_key}"},
                    data=form_data,
                    files=files,
                )
            if resp.status_code != 200:
                raise TTSError(f"矽基流動上傳克隆失敗 (HTTP {resp.status_code}): {(resp.text or '')[:180]}")
            data = resp.json()
            uri = (data.get("uri") or "").strip()
            if not uri:
                raise TTSError(f"矽基流動未回傳音色 URI：{str(data)[:160]}")
            return {
                "provider": "siliconflow",
                "field": "siliconflow_voice",
                "value": uri,
                "message": f"已成功上傳 {local_ref.name} 並建立克隆音色 URI！",
            }

        if provider == "minimax":
            api_key = (self.vault.get("minimax_api_key") or "").strip()
            if not api_key:
                raise TTSError("請先填入 MiniMax API Key 後再上傳克隆音色。")
            base = (cfg.tts.minimax_base_url or "https://api.minimaxi.com").strip().rstrip("/")
            params = {}
            group_id = (cfg.tts.minimax_group_id or "").strip()
            if group_id:
                params["GroupId"] = group_id
            headers = {"Authorization": f"Bearer {api_key}"}

            async with httpx.AsyncClient(timeout=60.0) as client:
                # Step 1: Upload audio file
                up_resp = await client.post(
                    f"{base}/v1/files/upload",
                    params=params or None,
                    headers=headers,
                    data={"purpose": "voice_clone"},
                    files={"file": (local_ref.name, audio_bytes, mime)},
                )
                if up_resp.status_code != 200:
                    raise TTSError(
                        f"MiniMax 音檔上傳失敗 (HTTP {up_resp.status_code})，注意 MiniMax 要求克隆音檔需為 10 秒～5 分鐘：{(up_resp.text or '')[:160]}"
                    )
                up_json = up_resp.json()
                up_base = up_json.get("base_resp") or {}
                if up_base.get("status_code", 0) not in (0, None):
                    raise TTSError(
                        f"MiniMax 上傳錯誤 ({up_base.get('status_code')}): {up_base.get('status_msg')}（注意音檔需 10 秒以上）"
                    )
                file_id = (up_json.get("file") or {}).get("file_id")
                if not file_id:
                    raise TTSError(f"MiniMax 未回傳 file_id：{str(up_json)[:160]}")

                # Step 2: Register custom voice_id
                voice_id = f"hanser_voice_{int(time.time()) % 100000}"
                clone_resp = await client.post(
                    f"{base}/v1/voice_clone",
                    params=params or None,
                    headers={**headers, "Content-Type": "application/json"},
                    json={"file_id": file_id, "voice_id": voice_id},
                )
                if clone_resp.status_code != 200:
                    raise TTSError(
                        f"MiniMax 音色註冊失敗 (HTTP {clone_resp.status_code}): {(clone_resp.text or '')[:160]}"
                    )
                clone_json = clone_resp.json()
                clone_base = clone_json.get("base_resp") or {}
                if clone_base.get("status_code", 0) not in (0, None):
                    raise TTSError(
                        f"MiniMax 音色克隆錯誤 ({clone_base.get('status_code')}): {clone_base.get('status_msg')}"
                    )

            return {
                "provider": "minimax",
                "field": "minimax_voice_id",
                "value": voice_id,
                "message": f"已成功上傳 {local_ref.name} 並註冊 MiniMax 克隆音色：{voice_id}",
            }

        raise TTSError(f"此語音引擎不支援自動上傳克隆：{provider}")

    # -----------------------------------------------------------------------
    # Probing & GPT-SoVITS
    # -----------------------------------------------------------------------
    async def probe_active(self, cfg: AppConfig) -> Dict[str, Any]:
        """Tests the currently active TTS provider (real synthesis test for cloud APIs, HTTP probe for GPT-SoVITS)."""
        mode = cfg.tts.mode
        if mode in ("fish_audio", "siliconflow", "minimax"):
            t0 = time.perf_counter()
            try:
                res = await self.synthesize(cfg, "你好呀！")
                ms = int((time.perf_counter() - t0) * 1000)
                return {
                    "mode": mode,
                    "ok": True,
                    "latency_ms": ms,
                    "detail": f"連線與合成正常（耗時 {ms} ms，回傳 {len(res.audio_bytes)} bytes）",
                }
            except Exception as exc:
                return {
                    "mode": mode,
                    "ok": False,
                    "detail": str(exc),
                }

        remote_res = await self.probe_endpoint(cfg.tts.remote_url, is_remote=True)
        local_res = await self.probe_endpoint(cfg.tts.local_url, is_remote=False)
        return {
            "mode": mode,
            "ok": bool(remote_res.get("reachable") or local_res.get("reachable")),
            "remote": remote_res,
            "local": local_res,
            "detail": (
                f"遠端：{'連線正常' if remote_res['reachable'] else '無法連線'} ({remote_res['detail']}) ｜ "
                f"本機：{'連線正常' if local_res['reachable'] else '無法連線'} ({local_res['detail']})"
            ),
        }

    async def probe_endpoint(self, base_url: str, is_remote: bool = False) -> dict:
        """Checks whether a GPT-SoVITS endpoint responds."""
        url = (base_url or "").strip().rstrip("/")
        if not url:
            return {"reachable": False, "detail": "未設定網址"}
        headers = {}
        if is_remote:
            token = self.vault.get("remote_tts_token")
            if token:
                headers["Authorization"] = f"Bearer {token}"
        try:
            async with httpx.AsyncClient(timeout=4.0) as client:
                resp = await client.get(url, headers=headers)
                return {
                    "reachable": resp.status_code < 500,
                    "status_code": resp.status_code,
                    "detail": f"HTTP {resp.status_code}",
                }
        except Exception as exc:
            return {"reachable": False, "detail": type(exc).__name__}

    async def _call_gptsovits(
        self, cfg: AppConfig, base_url: str, text: str, is_remote: bool
    ) -> Tuple[bytes, str]:
        # Zero-config local SoVITS support: if installed locally & auto_start enabled, ensure running & Hanser weights loaded!
        if not is_remote and self.local_sovits_mgr is not None:
            if cfg.tts.auto_start_local_sovits and not self.local_sovits_mgr.is_running():
                if self.local_sovits_mgr.find_installation(cfg) is not None:
                    # Check if external instance is already listening; if not, auto-start managed instance
                    probe = await self.probe_endpoint(base_url, is_remote=False)
                    if not probe.get("reachable"):
                        await self.local_sovits_mgr.start_service(cfg)
            if cfg.tts.api_style == "gptsovits_v2":
                try:
                    await self.local_sovits_mgr.ensure_weights_loaded(cfg, base_url, force=False)
                except Exception as exc:
                    logger.warning("Auto-loading Hanser GPT-SoVITS weights skipped: %s", exc)

        ref_path = self._resolve_ref_audio(cfg, is_remote=is_remote)
        headers = {}
        if is_remote:
            token = self.vault.get("remote_tts_token")
            if token:
                headers["Authorization"] = f"Bearer {token}"

        async with httpx.AsyncClient(timeout=cfg.tts.timeout_seconds) as client:
            if cfg.tts.api_style == "gptsovits_v2":
                endpoint = base_url if base_url.endswith("/tts") else f"{base_url}/tts"
                payload = {
                    "text": text,
                    "text_lang": cfg.tts.text_lang or "zh",
                    "ref_audio_path": ref_path,
                    "prompt_text": cfg.tts.prompt_text,
                    "prompt_lang": cfg.tts.prompt_lang or "zh",
                    "speed_factor": cfg.tts.speed_factor,
                    "media_type": "wav",
                    "streaming_mode": False,
                }
                resp = await client.post(endpoint, json=payload, headers=headers)
            else:
                endpoint = base_url
                payload = {
                    "refer_wav_path": ref_path,
                    "prompt_text": cfg.tts.prompt_text,
                    "prompt_language": cfg.tts.prompt_lang or "zh",
                    "text": text,
                    "text_language": cfg.tts.text_lang or "zh",
                    "speed": cfg.tts.speed_factor,
                }
                resp = await client.post(endpoint, json=payload, headers=headers)

        if resp.status_code != 200:
            raise TTSError(f"HTTP {resp.status_code}: {(resp.text or '')[:140]}")

        content_type = resp.headers.get("content-type", "audio/wav")
        if len(resp.content) < 128 or "application/json" in content_type:
            raise TTSError(f"服務未回傳有效音訊：{(resp.text or '')[:140]}")
        return resp.content, content_type.split(";")[0].strip()

    # -----------------------------------------------------------------------
    # Real-Time Bidirectional WebSocket Streaming (Fish Audio & MiniMax)
    # -----------------------------------------------------------------------
    async def stream_websocket_bridge(self, cfg: AppConfig, client_ws: Any) -> None:
        """
        Bridges a local browser WebSocket (/ws/tts-stream) directly to Fish Audio or MiniMax
        real-time WebSocket TTS, forwarding raw 16-bit LE mono PCM audio chunks with <100ms overhead.
        Client -> Server JSON messages:
          {"type": "text", "text": "..."}
          {"type": "finish"}
        Server -> Client messages:
          JSON {"type": "ready", "sample_rate": int, "source": str}
          Binary frames: raw 16-bit signed LE PCM audio bytes
          JSON {"type": "done"}
          JSON {"type": "error", "detail": str}
        """
        if cfg.tts.muted or not cfg.tts.enabled or not cfg.tts.ws_streaming:
            await client_ws.send_json({"type": "error", "detail": "即時 WebSocket 語音串流未啟用或已靜音。"})
            return

        mode = cfg.tts.mode
        try:
            if mode == "fish_audio":
                await self._bridge_fish_ws(cfg, client_ws)
            elif mode == "minimax":
                await self._bridge_minimax_ws(cfg, client_ws)
            else:
                await client_ws.send_json({"type": "error", "detail": f"目前引擎 ({mode}) 不支援 WebSocket 串流。"})
        except TTSError as exc:
            try:
                await client_ws.send_json({"type": "error", "detail": str(exc)})
            except Exception:
                pass
        except Exception as exc:
            logger.warning("TTS WebSocket bridge error (%s): %r", mode, exc)
            try:
                await client_ws.send_json({"type": "error", "detail": f"WebSocket 串流連線中斷：{exc or type(exc).__name__}"})
            except Exception:
                pass

    @staticmethod
    def _to_ws_url(http_url: str, default_host: str, suffix: str) -> str:
        base = (http_url or default_host).strip().rstrip("/")
        if base.startswith("https://"):
            ws_base = "wss://" + base[8:]
        elif base.startswith("http://"):
            ws_base = "ws://" + base[7:]
        elif base.startswith(("wss://", "ws://")):
            ws_base = base
        else:
            ws_base = "wss://" + base
        if ws_base.endswith(suffix):
            return ws_base
        return ws_base + suffix

    async def _bridge_fish_ws(self, cfg: AppConfig, client_ws: Any) -> None:
        import msgpack
        import websockets

        api_key = (self.vault.get("fish_api_key") or "").strip()
        if not api_key:
            raise TTSError("尚未設定 Fish Audio API Key。")

        ws_url = self._to_ws_url(cfg.tts.fish_base_url, "https://api.fish.audio", "/v1/tts/live")
        sample_rate = 24000
        headers = {
            "Authorization": f"Bearer {api_key}",
            "model": (cfg.tts.fish_model or "s3-pro-free").strip(),
        }

        start_req: Dict[str, Any] = {
            "text": "",
            "format": "pcm",
            "sample_rate": sample_rate,
            "latency": cfg.tts.fish_latency or "balanced",
            "prosody": {"speed": float(cfg.tts.speed_factor), "volume": 0},
        }
        ref_id = (cfg.tts.fish_reference_id or "").strip()
        if ref_id:
            start_req["reference_id"] = ref_id
        else:
            local_ref = self._resolve_local_ref_file(cfg)
            if local_ref:
                start_req["references"] = [
                    {"audio": local_ref.read_bytes(), "text": (cfg.tts.prompt_text or "").strip()}
                ]

        async with websockets.connect(ws_url, additional_headers=headers, open_timeout=12, max_size=None) as up_ws:
            await up_ws.send(msgpack.packb({"event": "start", "request": start_req}))
            await client_ws.send_json({"type": "ready", "sample_rate": sample_rate, "source": "fish_audio"})

            async def _client_to_upstream() -> None:
                try:
                    while True:
                        raw = await client_ws.receive_text()
                        msg = json.loads(raw)
                        mtype = msg.get("type")
                        if mtype == "text":
                            txt = (msg.get("text") or "").strip()
                            if txt:
                                await up_ws.send(msgpack.packb({"event": "text", "text": txt}))
                                await up_ws.send(msgpack.packb({"event": "flush"}))
                        elif mtype == "finish":
                            await up_ws.send(msgpack.packb({"event": "stop"}))
                            break
                except Exception:
                    try:
                        await up_ws.send(msgpack.packb({"event": "stop"}))
                    except Exception:
                        pass

            async def _upstream_to_client() -> None:
                async for frame in up_ws:
                    if isinstance(frame, (bytes, bytearray)):
                        data = msgpack.unpackb(frame, raw=False)
                    else:
                        data = json.loads(frame)
                    ev = data.get("event")
                    if ev == "audio":
                        pcm = data.get("audio")
                        if pcm:
                            await client_ws.send_bytes(bytes(pcm))
                    elif ev == "finish":
                        reason = data.get("reason")
                        if reason == "error":
                            raise TTSError(str(data.get("message") or "Fish Audio WebSocket 合成失敗"))
                        break

            send_task = asyncio.create_task(_client_to_upstream())
            recv_task = asyncio.create_task(_upstream_to_client())
            done, pending = await asyncio.wait({send_task, recv_task}, return_when=asyncio.FIRST_EXCEPTION)
            for p in pending:
                if p is recv_task:
                    # Wait for remaining audio chunks after client finishes sending
                    await p
                else:
                    p.cancel()
            for d in done:
                exc = d.exception()
                if exc:
                    raise exc
            await client_ws.send_json({"type": "done"})

    async def _bridge_minimax_ws(self, cfg: AppConfig, client_ws: Any) -> None:
        import websockets

        api_key = (self.vault.get("minimax_api_key") or "").strip()
        if not api_key:
            raise TTSError("尚未設定 MiniMax API Key。")

        ws_url = self._to_ws_url(cfg.tts.minimax_base_url, "https://api.minimaxi.com", "/ws/v1/t2a_v2")
        group_id = (cfg.tts.minimax_group_id or "").strip()
        if group_id:
            ws_url = f"{ws_url}?{urlencode({'GroupId': group_id})}"

        sample_rate = 32000
        headers = {"Authorization": f"Bearer {api_key}"}

        async with websockets.connect(ws_url, additional_headers=headers, open_timeout=12, max_size=None) as up_ws:
            # 1. Wait for connected_success (or check error)
            first_raw = await asyncio.wait_for(up_ws.recv(), timeout=10.0)
            first_msg = json.loads(first_raw)
            br = first_msg.get("base_resp") or {}
            if br.get("status_code", 0) not in (0, None):
                raise TTSError(f"MiniMax WS 連線錯誤 ({br.get('status_code')}): {br.get('status_msg')}")

            # 2. Send task_start
            await up_ws.send(
                json.dumps(
                    {
                        "event": "task_start",
                        "model": (cfg.tts.minimax_model or "speech-2.8-turbo").strip(),
                        "voice_setting": {
                            "voice_id": (cfg.tts.minimax_voice_id or "female-shaonv").strip(),
                            "speed": float(cfg.tts.speed_factor),
                            "vol": 1.0,
                            "pitch": 0,
                        },
                        "audio_setting": {
                            "sample_rate": sample_rate,
                            "bitrate": 128000,
                            "format": "pcm",
                            "channel": 1,
                        },
                    }
                )
            )
            started_raw = await asyncio.wait_for(up_ws.recv(), timeout=10.0)
            started_msg = json.loads(started_raw)
            s_br = started_msg.get("base_resp") or {}
            if s_br.get("status_code", 0) not in (0, None):
                raise TTSError(f"MiniMax WS 啟動失敗 ({s_br.get('status_code')}): {s_br.get('status_msg')}")

            await client_ws.send_json({"type": "ready", "sample_rate": sample_rate, "source": "minimax"})

            async def _client_to_upstream() -> None:
                try:
                    while True:
                        raw = await client_ws.receive_text()
                        msg = json.loads(raw)
                        mtype = msg.get("type")
                        if mtype == "text":
                            txt = (msg.get("text") or "").strip()
                            if txt:
                                await up_ws.send(json.dumps({"event": "task_continue", "text": txt}))
                        elif mtype == "finish":
                            await up_ws.send(json.dumps({"event": "task_finish"}))
                            break
                except Exception:
                    try:
                        await up_ws.send(json.dumps({"event": "task_finish"}))
                    except Exception:
                        pass

            async def _upstream_to_client() -> None:
                async for frame in up_ws:
                    data = json.loads(frame)
                    e_br = data.get("base_resp") or {}
                    if e_br.get("status_code", 0) not in (0, None):
                        raise TTSError(f"MiniMax WS 錯誤 ({e_br.get('status_code')}): {e_br.get('status_msg')}")
                    audio_hex = ((data.get("data") or {}).get("audio") or "").strip()
                    if audio_hex:
                        await client_ws.send_bytes(bytes.fromhex(audio_hex))
                    if data.get("event") in ("task_finished", "task_failed"):
                        if data.get("event") == "task_failed":
                            raise TTSError("MiniMax WebSocket 語音合成任務失敗")
                        break

            send_task = asyncio.create_task(_client_to_upstream())
            recv_task = asyncio.create_task(_upstream_to_client())
            done, pending = await asyncio.wait({send_task, recv_task}, return_when=asyncio.FIRST_EXCEPTION)
            for p in pending:
                if p is recv_task:
                    await p
                else:
                    p.cancel()
            for d in done:
                exc = d.exception()
                if exc:
                    raise exc
            await client_ws.send_json({"type": "done"})
