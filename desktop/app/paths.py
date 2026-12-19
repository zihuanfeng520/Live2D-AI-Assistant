"""Path resolution that works cleanly in both development mode and PyInstaller .exe builds."""
from __future__ import annotations

import os
import sys
from pathlib import Path


def is_frozen() -> bool:
    return bool(getattr(sys, "frozen", False))


def get_bundle_root() -> Path:
    """Directory containing bundled application code and frontend files."""
    if is_frozen():
        meipass = getattr(sys, "_MEIPASS", None)
        if meipass:
            return Path(meipass).resolve()
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


def get_app_root() -> Path:
    """Directory containing the executable or project root."""
    if is_frozen():
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parent.parent


def get_assets_root() -> Path:
    """
    Locate the asset root containing pmx/, action/, idle_voices/, voice/.
    Checks:
      1. HANSER_ASSETS_DIR env var (if set and valid)
      2. App root (e.g. next to HanserAssistant.exe or repo root)
      3. Parent directories (when running from dist/HanserAssistant/)
    """
    env_dir = os.environ.get("HANSER_ASSETS_DIR")
    if env_dir:
        p = Path(env_dir).resolve()
        if (p / "pmx").is_dir():
            return p

    app_root = get_app_root()
    candidates = [
        app_root,
        app_root / "assets",
        app_root.parent,
        app_root.parent.parent,
        Path.cwd(),
    ]
    for cand in candidates:
        if (cand / "pmx").is_dir() and (cand / "action").is_dir():
            return cand.resolve()

    return app_root


def get_frontend_dir() -> Path:
    """Locate the frontend directory."""
    for base in (get_bundle_root(), get_app_root()):
        cand = base / "frontend"
        if cand.is_dir():
            return cand.resolve()
    return (get_app_root() / "frontend").resolve()


def get_data_dir() -> Path:
    """Persistent user data directory (settings, encrypted secrets, memory, logs)."""
    env_data = os.environ.get("HANSER_DATA_DIR")
    if env_data:
        d = Path(env_data).resolve()
    else:
        d = get_assets_root() / "data"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_models_cache_dir() -> Path:
    """Directory for downloaded local AI models (e.g., faster-whisper)."""
    d = get_data_dir() / "models"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_logs_dir() -> Path:
    d = get_data_dir() / "logs"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_webcache_dir() -> Path:
    """Portable Chromium/QtWebEngine cache & storage directory kept inside data/webcache (never writes to C: AppData)."""
    d = get_data_dir() / "webcache"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_extensions_dir() -> Path:
    """Portable optional extensions directory (e.g., user-downloaded local GPT-SoVITS) kept inside data/extensions."""
    d = get_data_dir() / "extensions"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_characters_data_dir() -> Path:
    """Portable directory storing user character cards (data/characters)."""
    d = get_data_dir() / "characters"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_dances_dir() -> Path:
    """Directory storing user VMD dance motions and paired audio tracks (dance/)."""
    d = get_assets_root() / "dance"
    d.mkdir(parents=True, exist_ok=True)
    return d
