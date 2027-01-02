"""Desktop VMD Dance Performance Manager: discovers dance/*.vmd + audio and handles drag-and-drop import."""
from __future__ import annotations

import logging
import re
import shutil
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote

from app.paths import get_dances_dir

logger = logging.getLogger(__name__)

AUDIO_EXTS = (".mp3", ".wav", ".ogg", ".m4a", ".flac")


def _sanitize_dance_id(name: str) -> str:
    text = unicodedata.normalize("NFC", (name or "").strip())
    text = re.sub(r'[<>:"/\\|?*\x00-\x1f\s]+', "_", text)
    text = re.sub(r"_+", "_", text).strip("._ ")
    return text[:64] or "dance"


def _encode_dance_url(rel_posix: str) -> str:
    encoded = "/".join(quote(seg, safe="") for seg in rel_posix.replace("\\", "/").split("/") if seg)
    return f"/assets/dance/{encoded}"


def _fmt_size(num_bytes: int) -> str:
    if num_bytes < 1024 * 1024:
        return f"{max(1, num_bytes // 1024)} KB"
    return f"{num_bytes / (1024 * 1024):.1f} MB"


class DanceManager:
    """Manages VMD dance routines and paired background music inside dance/."""

    def list_dances(self) -> List[Dict[str, Any]]:
        root = get_dances_dir()
        dances: List[Dict[str, Any]] = []

        # 1. Subfolder dances: dance/<name>/<file>.vmd + optional audio
        for entry in sorted(root.iterdir()):
            if not entry.is_dir():
                continue
            vmds = sorted(entry.glob("*.vmd"))
            if not vmds:
                continue
            vmd_file = vmds[0]
            audio_file = next(
                (f for ext in AUDIO_EXTS for f in sorted(entry.glob(f"*{ext}"))),
                None,
            )
            rel_vmd = vmd_file.relative_to(root).as_posix()
            rel_audio = audio_file.relative_to(root).as_posix() if audio_file else None
            total_sz = vmd_file.stat().st_size + (audio_file.stat().st_size if audio_file else 0)
            dances.append(
                {
                    "id": entry.name,
                    "name": entry.name,
                    "type": "vmd",
                    "vmd_url": _encode_dance_url(rel_vmd),
                    "vmd_file": vmd_file.name,
                    "audio_url": _encode_dance_url(rel_audio) if rel_audio else None,
                    "audio_file": audio_file.name if audio_file else None,
                    "size_label": _fmt_size(total_sz),
                    "removable": True,
                }
            )

        # 2. Flat dances directly in dance/: dance/<name>.vmd + optional <name>.mp3/.wav
        for vmd_file in sorted(root.glob("*.vmd")):
            stem = vmd_file.stem
            audio_file = next(
                (root / f"{stem}{ext}" for ext in AUDIO_EXTS if (root / f"{stem}{ext}").is_file()),
                None,
            )
            total_sz = vmd_file.stat().st_size + (audio_file.stat().st_size if audio_file else 0)
            dances.append(
                {
                    "id": stem,
                    "name": stem,
                    "type": "vmd",
                    "vmd_url": _encode_dance_url(vmd_file.name),
                    "vmd_file": vmd_file.name,
                    "audio_url": _encode_dance_url(audio_file.name) if audio_file else None,
                    "audio_file": audio_file.name if audio_file else None,
                    "size_label": _fmt_size(total_sz),
                    "removable": True,
                }
            )

        # 3. Always include a built-in mini-showcase choreography using bundled action VMDs
        dances.append(
            {
                "id": "builtin_showcase",
                "name": "內建元氣小連舞（無需額外檔案）",
                "type": "routine",
                "sequence": ["hair_flip", "present", "stretching", "shy"],
                "vmd_url": None,
                "audio_url": None,
                "size_label": "內建",
                "removable": False,
            }
        )
        return dances

    def import_dance_files(
        self,
        files: List[Tuple[str, bytes]],
        dance_name: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Imports one .vmd and optional paired audio (.mp3/.wav/.ogg/.m4a) into dance/<id>/."""
        vmd_items = [(fn, data) for fn, data in files if Path(fn).suffix.lower() == ".vmd"]
        audio_items = [(fn, data) for fn, data in files if Path(fn).suffix.lower() in AUDIO_EXTS]

        if not vmd_items:
            raise ValueError("請至少提供一個 .vmd 舞蹈動作檔（可同時附帶 .mp3 / .wav 配樂）。")

        primary_vmd_name, primary_vmd_bytes = vmd_items[0]
        raw_title = (dance_name or "").strip() or Path(primary_vmd_name).stem
        dance_id = _sanitize_dance_id(raw_title)

        root = get_dances_dir().resolve()
        dest_dir = (root / dance_id).resolve()
        if not dest_dir.is_relative_to(root):
            raise ValueError("無效的舞蹈名稱。")
        dest_dir.mkdir(parents=True, exist_ok=True)

        vmd_out = dest_dir / f"{dance_id}.vmd"
        vmd_out.write_bytes(primary_vmd_bytes)

        audio_saved = None
        if audio_items:
            a_name, a_bytes = audio_items[0]
            ext = Path(a_name).suffix.lower()
            a_out = dest_dir / f"{dance_id}{ext}"
            a_out.write_bytes(a_bytes)
            audio_saved = a_out.name

        return {
            "id": dance_id,
            "name": dance_id,
            "vmd_file": vmd_out.name,
            "audio_file": audio_saved,
            "message": (
                f"已匯入舞蹈「{dance_id}」（含配樂 {audio_saved}）！"
                if audio_saved
                else f"已匯入舞蹈「{dance_id}」（無配樂，可之後補放同資料夾音檔）！"
            ),
        }

    def delete_dance(self, dance_id: str) -> bool:
        if dance_id == "builtin_showcase":
            raise ValueError("內建示範連舞不可移除。")
        root = get_dances_dir().resolve()
        target_dir = (root / dance_id).resolve()
        if target_dir.is_relative_to(root) and target_dir.is_dir():
            shutil.rmtree(target_dir, ignore_errors=False)
            return True
        flat_vmd = (root / f"{dance_id}.vmd").resolve()
        if flat_vmd.is_relative_to(root) and flat_vmd.is_file():
            flat_vmd.unlink()
            for ext in AUDIO_EXTS:
                flat_aud = (root / f"{dance_id}{ext}").resolve()
                if flat_aud.is_relative_to(root) and flat_aud.is_file():
                    flat_aud.unlink()
            return True
        return False
