"""Security utilities: Windows DPAPI secret storage, log redaction, and safe asset path resolution."""
from __future__ import annotations

import base64
import ctypes
import ctypes.wintypes as wintypes
import json
import logging
import os
import re
import sys
import unicodedata
from pathlib import Path
from typing import Dict, Optional

from app.paths import get_assets_root, get_data_dir

logger = logging.getLogger(__name__)


# ---------------------------------------------------------------------------
# Log Redaction Filter
# ---------------------------------------------------------------------------
_SECRET_PATTERNS = [
    (re.compile(r"AIza[0-9A-Za-z\-_]{20,}"), "[REDACTED_GEMINI_KEY]"),
    (re.compile(r"nvapi-[0-9A-Za-z\-_]{20,}"), "[REDACTED_NVIDIA_KEY]"),
    (re.compile(r"sk-[0-9A-Za-z\-_]{16,}"), "[REDACTED_API_KEY]"),
    (re.compile(r"(Bearer\s+)[A-Za-z0-9\-._~+/]+=*", re.IGNORECASE), r"\1[REDACTED_TOKEN]"),
    (re.compile(r'("?(?:api_key|password|secret|token|ssh_password)"?\s*[:=]\s*"?)([^"\s,}]+)', re.IGNORECASE), r"\1[REDACTED]"),
    (re.compile(r"data:image/[a-zA-Z]+;base64,[A-Za-z0-9+/=]{64,}"), "[REDACTED_SCREENSHOT_DATA]"),
]


def redact_text(text: str) -> str:
    if not text:
        return text
    out = text
    for pattern, repl in _SECRET_PATTERNS:
        out = pattern.sub(repl, out)
    return out


class SensitiveDataFilter(logging.Filter):
    """Prevents API keys, passwords, tokens, and screenshot payloads from entering logs."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = redact_text(record.msg)
        if record.args:
            if isinstance(record.args, tuple):
                record.args = tuple(redact_text(a) if isinstance(a, str) else a for a in record.args)
            elif isinstance(record.args, dict):
                record.args = {
                    k: redact_text(v) if isinstance(v, str) else v
                    for k, v in record.args.items()
                }
        return True


def setup_logging(log_file: Optional[Path] = None) -> None:
    root = logging.getLogger()
    if getattr(root, "_hanser_configured", False):
        return
    root.setLevel(logging.INFO)
    fmt = logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s")
    redactor = SensitiveDataFilter()

    if sys.stdout is not None:
        sh = logging.StreamHandler(sys.stdout)
        sh.setFormatter(fmt)
        sh.addFilter(redactor)
        root.addHandler(sh)

    if log_file is not None:
        try:
            log_file.parent.mkdir(parents=True, exist_ok=True)
            from logging.handlers import RotatingFileHandler

            fh = RotatingFileHandler(
                str(log_file), maxBytes=2 * 1024 * 1024, backupCount=3, encoding="utf-8"
            )
            fh.setFormatter(fmt)
            fh.addFilter(redactor)
            root.addHandler(fh)
        except Exception as exc:
            root.warning("Unable to initialize file logger: %s", exc)

    root._hanser_configured = True  # type: ignore[attr-defined]


# ---------------------------------------------------------------------------
# Windows DPAPI Secret Vault (encrypted at rest for current Windows user)
# ---------------------------------------------------------------------------
class _DATA_BLOB(ctypes.Structure):
    _fields_ = [
        ("cbData", wintypes.DWORD),
        ("pbData", ctypes.POINTER(ctypes.c_char)),
    ]


def _dpapi_protect(data: bytes) -> bytes:
    if sys.platform != "win32":
        return base64.b64encode(data)
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    blob_in = _DATA_BLOB(len(data), ctypes.cast(ctypes.create_string_buffer(data, len(data)), ctypes.POINTER(ctypes.c_char)))
    blob_out = _DATA_BLOB()
    # CRYPTPROTECT_UI_FORBIDDEN = 0x1
    if not crypt32.CryptProtectData(
        ctypes.byref(blob_in), "HanserAssistantVault", None, None, None, 0x1, ctypes.byref(blob_out)
    ):
        raise OSError("Windows DPAPI CryptProtectData failed")
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        kernel32.LocalFree(blob_out.pbData)


def _dpapi_unprotect(data: bytes) -> bytes:
    if sys.platform != "win32":
        return base64.b64decode(data)
    crypt32 = ctypes.windll.crypt32
    kernel32 = ctypes.windll.kernel32
    blob_in = _DATA_BLOB(len(data), ctypes.cast(ctypes.create_string_buffer(data, len(data)), ctypes.POINTER(ctypes.c_char)))
    blob_out = _DATA_BLOB()
    if not crypt32.CryptUnprotectData(
        ctypes.byref(blob_in), None, None, None, None, 0x1, ctypes.byref(blob_out)
    ):
        raise OSError("Windows DPAPI CryptUnprotectData failed")
    try:
        return ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        kernel32.LocalFree(blob_out.pbData)


class SecretVault:
    """Stores API keys & sensitive tokens encrypted via Windows DPAPI in data/secrets.vault."""

    KNOWN_KEYS = (
        "gemini_api_key",
        "nvidia_api_key",
        "deepseek_api_key",
        "openai_api_key",
        "local_llm_api_key",
        "custom_api_key",
        "remote_tts_token",
        "fish_api_key",
        "siliconflow_api_key",
        "minimax_api_key",
    )

    def __init__(self, vault_path: Optional[Path] = None) -> None:
        self.vault_path = vault_path or (get_data_dir() / "secrets.vault")
        self._cache: Dict[str, str] = {}
        self._load()

    def _load(self) -> None:
        if not self.vault_path.exists():
            self._cache = {}
            return
        try:
            raw = self.vault_path.read_bytes()
            decrypted = _dpapi_unprotect(raw)
            data = json.loads(decrypted.decode("utf-8"))
            if isinstance(data, dict):
                self._cache = {str(k): str(v) for k, v in data.items() if v}
        except Exception as exc:
            logger.warning("Failed to decrypt secret vault (starting empty): %s", exc)
            self._cache = {}

    def _save(self) -> None:
        self.vault_path.parent.mkdir(parents=True, exist_ok=True)
        payload = json.dumps(self._cache, ensure_ascii=False).encode("utf-8")
        encrypted = _dpapi_protect(payload)
        tmp = self.vault_path.with_suffix(".vault.tmp")
        tmp.write_bytes(encrypted)
        os.replace(tmp, self.vault_path)

    def get(self, key: str) -> str:
        # Environment variable override allowed for non-persistent CI/testing
        env_name = f"HANSER_{key.upper()}"
        if env_name in os.environ and os.environ[env_name].strip():
            return os.environ[env_name].strip()
        return self._cache.get(key, "")

    def set(self, key: str, value: str) -> None:
        value = (value or "").strip()
        if not value:
            self._cache.pop(key, None)
        else:
            self._cache[key] = value
        self._save()

    def set_many(self, updates: Dict[str, Optional[str]]) -> None:
        changed = False
        for k, v in updates.items():
            if v is None:
                continue  # None means "leave unchanged"
            val = v.strip()
            if not val:
                if k in self._cache:
                    del self._cache[k]
                    changed = True
            else:
                if self._cache.get(k) != val:
                    self._cache[k] = val
                    changed = True
        if changed:
            self._save()

    def masked_status(self) -> Dict[str, Dict[str, object]]:
        """Returns whether each key is configured + a safe masked preview (never full key)."""
        status: Dict[str, Dict[str, object]] = {}
        for k in self.KNOWN_KEYS:
            val = self.get(k)
            if not val:
                status[k] = {"configured": False, "preview": ""}
            else:
                preview = f"{val[:4]}...{val[-3:]}" if len(val) >= 10 else "****"
                status[k] = {"configured": True, "preview": preview}
        return status


# ---------------------------------------------------------------------------
# Strict Asset Allowlist Path Resolver
# ---------------------------------------------------------------------------
ALLOWED_ASSET_ROOTS = ("pmx", "live2d", "action", "idle_voices", "voice", "dance", "characters", "scenes")
ALLOWED_ASSET_EXTENSIONS = {
    ".pmx", ".vrm", ".glb", ".gltf", ".bin", ".webp",
    ".moc3", ".moc", ".mtn", ".json",
    ".vmd", ".png", ".jpg", ".jpeg", ".bmp", ".tga", ".spa", ".sph",
    ".wav", ".mp3", ".ogg", ".m4a", ".flac",
}


def resolve_safe_asset(category: str, rel_path: str) -> Optional[Path]:
    """Resolves a relative path strictly inside an allowlisted asset category without traversal."""
    if category not in ALLOWED_ASSET_ROOTS:
        return None
    norm_rel = unicodedata.normalize("NFC", rel_path).replace("\\", "/").lstrip("/")
    if not norm_rel or ".." in norm_rel.split("/"):
        return None
    base = (get_assets_root() / category).resolve()
    target = (base / norm_rel).resolve()
    if not target.is_file():
        # Fallback for NFD/NFC or minor filename Unicode mismatches
        nfd_rel = unicodedata.normalize("NFD", norm_rel)
        alt = (base / nfd_rel).resolve()
        if alt.is_file():
            target = alt
    try:
        if not target.is_relative_to(base):
            return None
    except AttributeError:
        if str(base) not in str(target):
            return None
    if not target.is_file():
        return None
    if target.suffix.lower() not in ALLOWED_ASSET_EXTENSIONS:
        return None
    return target
