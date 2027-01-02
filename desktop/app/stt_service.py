"""Speech-to-Text service: Google Speech Recognition (zh-TW) primary + offline faster-whisper."""
from __future__ import annotations

import asyncio
import io
import logging
import os
import shutil
import subprocess
import sys
import tempfile
import threading
from pathlib import Path
from typing import Optional

from app.config import AppConfig
from app.paths import get_models_cache_dir

logger = logging.getLogger(__name__)

_SR_PATCHED = False


def _win_no_window_kwargs() -> dict:
    """Returns Windows subprocess kwargs that strictly suppress any console window flash."""
    if sys.platform != "win32":
        return {}
    si = subprocess.STARTUPINFO()
    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
    si.wShowWindow = subprocess.SW_HIDE
    return {
        "creationflags": subprocess.CREATE_NO_WINDOW,
        "startupinfo": si,
    }


def _patch_speech_recognition_no_window() -> None:
    """
    Ensures SpeechRecognition's bundled flac-win32.exe never flashes a black console window
    on Windows 11 (where STARTUPINFO SW_HIDE alone without CREATE_NO_WINDOW still flashes).
    """
    global _SR_PATCHED
    if _SR_PATCHED or sys.platform != "win32":
        return
    try:
        import speech_recognition as sr
        import speech_recognition.audio as sr_audio

        orig_popen = subprocess.Popen

        class _SilentPopen(orig_popen):
            def __init__(self, *args, **kwargs):
                kwargs["creationflags"] = int(kwargs.get("creationflags", 0)) | subprocess.CREATE_NO_WINDOW
                if "startupinfo" not in kwargs or kwargs["startupinfo"] is None:
                    si = subprocess.STARTUPINFO()
                    si.dwFlags |= subprocess.STARTF_USESHOWWINDOW
                    si.wShowWindow = subprocess.SW_HIDE
                    kwargs["startupinfo"] = si
                super().__init__(*args, **kwargs)

        if getattr(sr_audio, "subprocess", None) is subprocess:
            # Replace only inside speech_recognition modules via lightweight proxy namespace
            class _SilentSubprocessProxy:
                def __getattr__(self, name):
                    if name == "Popen":
                        return _SilentPopen
                    return getattr(subprocess, name)

            proxy = _SilentSubprocessProxy()
            sr_audio.subprocess = proxy
            sr.subprocess = proxy
        _SR_PATCHED = True
    except Exception:
        pass


class STTError(RuntimeError):
    """User-friendly speech recognition error."""


class STTService:
    """Handles audio decoding, microphone recording, Google STT, and offline faster-whisper."""

    def __init__(self) -> None:
        self._whisper_lock = threading.Lock()
        self._whisper_model = None
        self._whisper_model_key = ""

    def _ensure_wav_bytes(self, audio_bytes: bytes, content_type: str = "") -> bytes:
        """Converts WebM/OGG/MP3 uploads to 16kHz mono PCM WAV via ffmpeg if not already WAV."""
        if audio_bytes[:4] == b"RIFF" and audio_bytes[8:12] == b"WAVE":
            return audio_bytes

        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise STTError("系統找不到 ffmpeg，無法轉換麥克風錄音格式。")

        with tempfile.TemporaryDirectory(prefix="hanser_stt_") as td:
            ext = ".webm"
            if "ogg" in content_type:
                ext = ".ogg"
            elif "mp4" in content_type or "m4a" in content_type:
                ext = ".m4a"
            src = Path(td) / f"in{ext}"
            dst = Path(td) / "out.wav"
            src.write_bytes(audio_bytes)
            proc = subprocess.run(
                [ffmpeg, "-y", "-i", str(src), "-ar", "16000", "-ac", "1", "-f", "wav", str(dst)],
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                timeout=20,
                **_win_no_window_kwargs(),
            )
            if proc.returncode != 0 or not dst.exists():
                raise STTError("音訊轉檔失敗，請重新錄音再試一次。")
            return dst.read_bytes()

    async def transcribe_bytes(
        self, cfg: AppConfig, audio_bytes: bytes, content_type: str = "audio/wav"
    ) -> dict:
        if not cfg.stt.enabled:
            raise STTError("語音辨識目前已在設定中關閉。")
        if not audio_bytes or len(audio_bytes) < 512:
            raise STTError("錄音內容太短或沒有收到聲音，請再試一次。")

        wav_bytes = await asyncio.to_thread(self._ensure_wav_bytes, audio_bytes, content_type)
        engine = cfg.stt.engine

        if engine == "google":
            try:
                text = await asyncio.to_thread(self._transcribe_google, wav_bytes, cfg.stt.language)
                return {"text": text, "engine": "google"}
            except STTError as exc:
                logger.warning("Google STT failed: %s", exc)
                raise
        else:
            text = await asyncio.to_thread(self._transcribe_whisper, wav_bytes, cfg)
            return {"text": text, "engine": f"faster-whisper ({cfg.stt.whisper_model})"}

    async def record_and_transcribe_local(self, cfg: AppConfig) -> dict:
        """Captures directly from Windows default microphone using SpeechRecognition/PyAudio."""
        if not cfg.stt.enabled:
            raise STTError("語音辨識目前已在設定中關閉。")
        wav_bytes = await asyncio.to_thread(self._capture_microphone_wav, cfg.stt.max_record_seconds)
        return await self.transcribe_bytes(cfg, wav_bytes, "audio/wav")

    def _capture_microphone_wav(self, max_seconds: int) -> bytes:
        try:
            import speech_recognition as sr
        except ImportError:
            raise STTError("尚未安裝 SpeechRecognition 套件。")

        recognizer = sr.Recognizer()
        try:
            with sr.Microphone(sample_rate=16000) as source:
                recognizer.adjust_for_ambient_noise(source, duration=0.35)
                audio = recognizer.listen(source, timeout=5, phrase_time_limit=max_seconds)
                return audio.get_wav_data()
        except sr.WaitTimeoutError:
            raise STTError("沒有偵測到說話聲音，請靠近麥克風再試一次。")
        except OSError as exc:
            raise STTError(f"找不到可用的麥克風裝置：{exc}")
        except Exception as exc:
            raise STTError(f"麥克風錄音失敗：{exc}")

    def _transcribe_google(self, wav_bytes: bytes, language: str = "zh-TW") -> str:
        try:
            import speech_recognition as sr
        except ImportError:
            raise STTError("尚未安裝 SpeechRecognition 套件，請改用 faster-whisper 或安裝套件。")
        _patch_speech_recognition_no_window()

        recognizer = sr.Recognizer()
        with sr.AudioFile(io.BytesIO(wav_bytes)) as source:
            audio = recognizer.record(source)
        try:
            text = recognizer.recognize_google(audio, language=language or "zh-TW")
            text = (text or "").strip()
            if not text:
                raise STTError("沒有辨識出文字內容，請再說一次。")
            return text
        except sr.UnknownValueError:
            raise STTError("聽不太清楚剛才說的話，可以再說一次嗎？")
        except sr.RequestError as exc:
            raise STTError(f"Google 語音辨識連線失敗（可於設定改用離線 faster-whisper）：{exc}")

    def _get_whisper_model(self, cfg: AppConfig):
        key = f"{cfg.stt.whisper_model}:{cfg.stt.whisper_device}:{cfg.stt.whisper_compute_type}"
        with self._whisper_lock:
            if self._whisper_model is not None and self._whisper_model_key == key:
                return self._whisper_model
            try:
                from faster_whisper import WhisperModel
            except ImportError:
                raise STTError("尚未安裝 faster-whisper，無法使用離線語音辨識。")

            cache_dir = str(get_models_cache_dir() / "faster-whisper")
            os.makedirs(cache_dir, exist_ok=True)
            device = cfg.stt.whisper_device
            if device == "auto":
                device = "cpu"
                try:
                    import ctranslate2

                    if ctranslate2.get_cuda_device_count() > 0:
                        device = "cuda"
                except Exception:
                    device = "cpu"

            compute = cfg.stt.whisper_compute_type
            if device == "cpu" and compute == "float16":
                compute = "int8"

            logger.info("Loading faster-whisper model=%s device=%s compute=%s", cfg.stt.whisper_model, device, compute)
            self._whisper_model = WhisperModel(
                cfg.stt.whisper_model,
                device=device,
                compute_type=compute,
                download_root=cache_dir,
            )
            self._whisper_model_key = key
            return self._whisper_model

    def _transcribe_whisper(self, wav_bytes: bytes, cfg: AppConfig) -> str:
        model = self._get_whisper_model(cfg)
        with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
            tf.write(wav_bytes)
            tmp_path = tf.name
        try:
            segments, _info = model.transcribe(
                tmp_path,
                language="zh",
                initial_prompt="以下是繁體中文的日常對話。",
                vad_filter=True,
            )
            text = "".join(seg.text for seg in segments).strip()
            if not text:
                raise STTError("離線語音沒有辨識到有效文字，請再試一次。")
            return text
        except STTError:
            raise
        except Exception as exc:
            raise STTError(f"faster-whisper 辨識失敗：{exc}")
        finally:
            try:
                os.remove(tmp_path)
            except OSError:
                pass
