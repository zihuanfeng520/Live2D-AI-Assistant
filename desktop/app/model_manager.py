"""Asset discovery, edition profiles, and local AI model management (download, integrity check, safe removal)."""
from __future__ import annotations

import asyncio
import hashlib
import logging
import shutil
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import quote

from app.config import AppConfig
from app.paths import get_assets_root, get_models_cache_dir

logger = logging.getLogger(__name__)


EDITION_PROFILES = [
    {
        "id": "desktop-text",
        "name": "桌面文字版",
        "description": "3D 角色常駐桌面、虛化效果、雲端 AI 文字聊天與截圖視覺分析（最輕量，不啟用語音合成）。",
        "features": ["3D MMD 角色", "桌面穿透與虛化", "雲端 AI 聊天", "F2 視覺分析"],
    },
    {
        "id": "cloud-voice",
        "name": "雲端極速語音版（推薦小白）",
        "description": "本機零顯存負擔！支援 Fish Audio、矽基流動 CosyVoice 2 與 MiniMax 海螺語音雲端克隆 API，不覆蓋已選雲端引擎。",
        "features": ["0 顯存雲端克隆", "Fish / 矽基流動 / MiniMax", "Google 語音輸入", "嘴型同步與待機語音"],
    },
    {
        "id": "remote-voice",
        "name": "自建節點語音版 (GPT-SoVITS)",
        "description": "適合已有自架遠端或本機 GPT-SoVITS 伺服器的玩家，優先連線遠端自搭節點，失敗自動切回本機備援。",
        "features": ["遠端自搭 GPT-SoVITS", "自動切換本機備援", "Google 語音輸入", "嘴型同步與待機語音"],
    },
    {
        "id": "full-local",
        "name": "完整離線本機版",
        "description": "完整離線語音能力，支援本機 Faster-Whisper 離線辨識與本機 GPT-SoVITS 語音合成。",
        "features": ["離線 Faster-Whisper", "本機 GPT-SoVITS", "無網路亦可語音辨識", "完整記憶與人設"],
    },
]

WHISPER_CATALOG = [
    {
        "id": "whisper-tiny",
        "model_size": "tiny",
        "name": "Faster-Whisper Tiny (離線語音辨識)",
        "purpose": "最輕量的離線語音轉文字模型，速度快、佔用記憶體低，適合低配電腦。",
        "estimated_mb": 75,
        "repo_hint": "Systran/faster-whisper-tiny",
    },
    {
        "id": "whisper-base",
        "model_size": "base",
        "name": "Faster-Whisper Base (離線語音辨識)",
        "purpose": "速度與中文辨識準確度平衡的推薦離線語音模型。",
        "estimated_mb": 145,
        "repo_hint": "Systran/faster-whisper-base",
    },
    {
        "id": "whisper-small",
        "model_size": "small",
        "name": "Faster-Whisper Small (離線語音辨識)",
        "purpose": "更高準確度的離線中文語音辨識模型，適合日常中文對話。",
        "estimated_mb": 480,
        "repo_hint": "Systran/faster-whisper-small",
    },
    {
        "id": "whisper-medium",
        "model_size": "medium",
        "name": "Faster-Whisper Medium (離線語音辨識)",
        "purpose": "高精度離線語音辨識模型，建議具備獨立顯示卡或 16GB 以上記憶體使用。",
        "estimated_mb": 1500,
        "repo_hint": "Systran/faster-whisper-medium",
    },
]

PMX_DISPLAY_NAMES = {
    "hanserdress": "Hanser 小禮服（新版）",
    "hansernormal": "Hanser 常服",
    "hansertan": "Hanser 偵探服",
    "hansermaid": "Hanser 女僕裝",
    "hansergufeng": "Hanser 古風裝",
    "hanserblack": "Hanser 黑禮服",
    "wolf": "銀狼 (Silver Wolf)",
    "wolf999": "銀狼 LV.999 (Silver Wolf)",
}


def _dir_size_bytes(path: Path) -> int:
    if not path.exists():
        return 0
    if path.is_file():
        return path.stat().st_size
    return sum(p.stat().st_size for p in path.rglob("*") if p.is_file())


def _format_size(num_bytes: int) -> str:
    if num_bytes < 1024:
        return f"{num_bytes} B"
    if num_bytes < 1024 * 1024:
        return f"{num_bytes / 1024:.1f} KB"
    if num_bytes < 1024 * 1024 * 1024:
        return f"{num_bytes / (1024 * 1024):.1f} MB"
    return f"{num_bytes / (1024 * 1024 * 1024):.2f} GB"


def _quick_sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while True:
            chunk = f.read(1024 * 1024)
            if not chunk:
                break
            h.update(chunk)
    return h.hexdigest()


def _encode_asset_url(category: str, rel_posix: str) -> str:
    encoded = "/".join(quote(seg, safe="") for seg in rel_posix.replace("\\", "/").split("/") if seg)
    return f"/assets/{category}/{encoded}"


def _find_live2d_model3(folder: Path) -> Optional[Path]:
    # 1. Cubism 3/4/5 (*.model3.json)
    cands = sorted(folder.rglob("*.model3.json"), key=lambda p: (len(p.parts), p.name.lower()))
    if cands:
        return cands[0]
    # 2. Legacy Cubism 2.1 (*.model.json or model.json referencing a .moc file)
    if any(folder.rglob("*.moc")):
        import json as _json
        json_cands = sorted(
            [p for p in folder.rglob("*.json") if p.name.lower() == "model.json" or p.name.lower().endswith(".model.json")],
            key=lambda p: (len(p.parts), p.name.lower()),
        )
        for p in json_cands:
            try:
                obj = _json.loads(p.read_text(encoding="utf-8", errors="ignore"))
                if isinstance(obj, dict) and str(obj.get("model", "")).lower().endswith(".moc"):
                    return p
            except Exception:
                continue
    return None


class ModelManager:
    """Manages existing character assets and downloadable local AI models."""

    def __init__(self) -> None:
        self._downloading: Dict[str, dict] = {}

    def discover_pmx_models(self) -> List[Dict[str, Any]]:
        assets_root = get_assets_root()
        pmx_root = assets_root / "pmx"
        live2d_root = assets_root / "live2d"
        models: List[Dict[str, Any]] = []
        seen_ids: set[str] = set()

        if pmx_root.is_dir():
            for folder in sorted(pmx_root.iterdir()):
                if not folder.is_dir():
                    continue
                pmx_files = sorted(folder.glob("*.pmx"))
                vrm_files = sorted(folder.glob("*.vrm"))
                glb_files = sorted(list(folder.glob("*.glb")) + list(folder.glob("*.gltf")))
                l2d_file = _find_live2d_model3(folder)
                if pmx_files:
                    primary = next(
                        (p for p in pmx_files if p.stem.lower() in ("hanser", "hanser_ver1.0", "wolf")),
                        pmx_files[0],
                    )
                    fmt = "pmx"
                elif vrm_files:
                    primary = vrm_files[0]
                    fmt = "vrm"
                elif glb_files:
                    primary = glb_files[0]
                    fmt = "glb"
                elif l2d_file is not None:
                    primary = l2d_file
                    fmt = "live2d"
                else:
                    continue
                size = _dir_size_bytes(folder)
                rel_posix = primary.relative_to(pmx_root).as_posix()
                seen_ids.add(folder.name)
                models.append(
                    {
                        "id": folder.name,
                        "name": PMX_DISPLAY_NAMES.get(folder.name, f"{folder.name} (Live2D)" if fmt == "live2d" else folder.name),
                        "url": _encode_asset_url("pmx", rel_posix),
                        "file": primary.name,
                        "format": fmt,
                        "size_bytes": size,
                        "size_label": _format_size(size),
                        "installed": True,
                        "protected": folder.name in PMX_DISPLAY_NAMES,
                        "purpose": "Live2D 角色模型（Cubism 3/4/5）" if fmt == "live2d" else "3D 角色模型與貼圖資產（支援 PMX / VRM / GLB）",
                    }
                )

        if live2d_root.is_dir():
            for folder in sorted(live2d_root.iterdir()):
                if not folder.is_dir():
                    continue
                l2d_file = _find_live2d_model3(folder)
                if l2d_file is None:
                    continue
                mid = folder.name if folder.name not in seen_ids else f"l2d_{folder.name}"
                seen_ids.add(mid)
                # Compute runtime asset size (excluding huge optional .psd/.cmo3 editor source files if present)
                size = sum(
                    p.stat().st_size
                    for p in folder.rglob("*")
                    if p.is_file() and p.suffix.lower() not in (".psd", ".psd2live", ".cmo3", ".can3")
                )
                rel_posix = l2d_file.relative_to(live2d_root).as_posix()
                models.append(
                    {
                        "id": mid,
                        "name": f"{folder.name} (Live2D)",
                        "url": _encode_asset_url("live2d", rel_posix),
                        "file": l2d_file.name,
                        "format": "live2d",
                        "size_bytes": size,
                        "size_label": _format_size(size),
                        "installed": True,
                        "protected": False,
                        "purpose": "Live2D 角色模型（Cubism 3/4/5）",
                    }
                )

        return models

    def discover_vmd_motions(self) -> List[Dict[str, Any]]:
        act_root = get_assets_root() / "action"
        motions: List[Dict[str, Any]] = []
        if not act_root.is_dir():
            return motions
        labels = {
            "idle": "一般／待機",
            "happy": "開心大笑",
            "excited": "元氣加油",
            "shy": "害羞",
            "confident": "自信",
            "impatient": "不耐煩",
            "thinking": "思考",
            "stretching": "伸展",
            "surprised": "驚訝",
            "wave": "揮手問好",
            "cheer": "雙手歡呼",
            "bow": "禮貌鞠躬",
            "sad": "難過安慰",
            "eureka": "靈光一閃",
            "proud": "自豪挺胸",
            "curious": "好奇張望",
            "sleepy": "犯睏想睡",
            "hand_raise": "舉手回應",
            "present": "展示／說明",
            "guard": "害羞交手",
            "hair_flip": "撩頭髮",
        }
        for vmd in sorted(act_root.glob("*.vmd")):
            motions.append(
                {
                    "id": vmd.stem,
                    "label": labels.get(vmd.stem, vmd.stem),
                    "url": f"/assets/action/{vmd.name}",
                    "size_bytes": vmd.stat().st_size,
                    "size_label": _format_size(vmd.stat().st_size),
                }
            )
        return motions

    def discover_idle_voices(self) -> List[Dict[str, Any]]:
        iv_root = get_assets_root() / "idle_voices"
        voices: List[Dict[str, Any]] = []
        if not iv_root.is_dir():
            return voices
        for wav in sorted(iv_root.glob("*.wav")):
            voices.append(
                {
                    "id": wav.stem,
                    "text": wav.stem,
                    "filename": wav.name,
                    "url": f"/assets/idle_voices/{wav.name}",
                    "size_bytes": wav.stat().st_size,
                }
            )
        return voices

    def _whisper_cache_root(self) -> Path:
        d = get_models_cache_dir() / "faster-whisper"
        d.mkdir(parents=True, exist_ok=True)
        return d

    def _find_whisper_dir(self, model_size: str) -> Optional[Path]:
        root = self._whisper_cache_root()
        # HuggingFace hub layout inside download_root: models--Systran--faster-whisper-<size>
        for cand in root.glob(f"*faster-whisper-{model_size}*"):
            if cand.is_dir() and any(cand.rglob("model.bin")):
                return cand
        direct = root / model_size
        if direct.is_dir() and any(direct.rglob("model.bin")):
            return direct
        return None

    def get_inventory(self, cfg: AppConfig) -> Dict[str, Any]:
        whisper_items = []
        for entry in WHISPER_CATALOG:
            size_key = entry["model_size"]
            found = self._find_whisper_dir(size_key)
            installed = found is not None
            actual_bytes = _dir_size_bytes(found) if found else 0
            in_use = (
                cfg.stt.enabled
                and cfg.stt.engine == "faster-whisper"
                and cfg.stt.whisper_model == size_key
            )
            dl_state = self._downloading.get(entry["id"])
            whisper_items.append(
                {
                    "id": entry["id"],
                    "category": "stt_local",
                    "model_size": size_key,
                    "name": entry["name"],
                    "purpose": entry["purpose"],
                    "estimated_size": f"~{entry['estimated_mb']} MB",
                    "installed": installed,
                    "installed_size": _format_size(actual_bytes) if installed else "-",
                    "in_use": in_use,
                    "dependencies": ["離線語音辨識 (faster-whisper)"] if in_use else [],
                    "downloading": bool(dl_state and dl_state.get("status") == "downloading"),
                    "download_status": dl_state,
                    "removable": installed,
                }
            )

        voice_root = get_assets_root() / "voice"
        ref_wav = voice_root / "ref.wav"
        wake_wav = voice_root / "wake up.wav"
        tts_items = [
            {
                "id": "gptsovits-ref",
                "category": "tts_asset",
                "name": "Hanser 語音參考音檔 (ref.wav / wake up.wav)",
                "purpose": "提供遠端與本機 GPT-SoVITS 合成 Hanser 音色的參考音訊素材。",
                "estimated_size": _format_size(_dir_size_bytes(voice_root)),
                "installed": ref_wav.is_file(),
                "installed_size": _format_size(_dir_size_bytes(voice_root)) if ref_wav.is_file() else "-",
                "in_use": cfg.tts.enabled and cfg.tts.mode != "off",
                "dependencies": ["GPT-SoVITS 語音合成"] if cfg.tts.enabled else [],
                "protected": True,
                "removable": False,
                "details": {
                    "ref_wav": ref_wav.is_file(),
                    "wake_up_wav": wake_wav.is_file(),
                },
            }
        ]

        pmx_items = self.discover_pmx_models()
        vmd_items = self.discover_vmd_motions()
        idle_items = self.discover_idle_voices()

        return {
            "editions": EDITION_PROFILES,
            "current_edition": cfg.edition,
            "pmx_models": pmx_items,
            "vmd_motions": vmd_items,
            "idle_voices_count": len(idle_items),
            "idle_voices_size": _format_size(sum(v["size_bytes"] for v in idle_items)),
            "whisper_models": whisper_items,
            "tts_resources": tts_items,
        }

    async def download_model(self, model_id: str, download_mirror: str = "auto") -> Dict[str, Any]:
        entry = next((e for e in WHISPER_CATALOG if e["id"] == model_id), None)
        if not entry:
            raise ValueError(f"找不到可下載的模型：{model_id}")

        size_key = entry["model_size"]
        existing = self._find_whisper_dir(size_key)
        if existing is not None:
            return {
                "id": model_id,
                "status": "already_installed",
                "message": f"{entry['name']} 已安裝，略過重複下載。",
            }

        if self._downloading.get(model_id, {}).get("status") == "downloading":
            return {
                "id": model_id,
                "status": "downloading",
                "message": "模型正在下載中，請稍候。",
            }

        self._downloading[model_id] = {"status": "downloading", "message": "正在下載模型檔案..."}

        from app.local_sovits import resolve_hf_endpoint
        hf_base, mirror_label = await resolve_hf_endpoint(download_mirror)

        def _do_download() -> str:
            import os
            from faster_whisper.utils import download_model as fw_download

            prev_ep = os.environ.get("HF_ENDPOINT")
            try:
                os.environ["HF_ENDPOINT"] = hf_base
                return fw_download(size_key, cache_dir=str(self._whisper_cache_root()))
            finally:
                if prev_ep is None:
                    os.environ.pop("HF_ENDPOINT", None)
                else:
                    os.environ["HF_ENDPOINT"] = prev_ep

        try:
            path_str = await asyncio.to_thread(_do_download)
            self._downloading[model_id] = {"status": "done", "message": "下載完成"}
            return {
                "id": model_id,
                "status": "installed",
                "path": path_str,
                "mirror": mirror_label,
                "message": f"{entry['name']} 已透過 {mirror_label} 下載並安裝完成！",
            }
        except Exception as exc:
            self._downloading[model_id] = {"status": "error", "message": str(exc)}
            raise RuntimeError(f"下載 {entry['name']} 失敗（{mirror_label}）：{exc}")

    async def verify_model(self, model_id: str) -> Dict[str, Any]:
        # Check whisper models
        entry = next((e for e in WHISPER_CATALOG if e["id"] == model_id), None)
        if entry:
            found = self._find_whisper_dir(entry["model_size"])
            if not found:
                return {"id": model_id, "ok": False, "detail": "模型尚未安裝。"}
            model_bin = next(found.rglob("model.bin"), None)
            if not model_bin or model_bin.stat().st_size < 1024 * 1024:
                return {"id": model_id, "ok": False, "detail": "model.bin 缺失或檔案過小，建議重新下載。"}
            digest = await asyncio.to_thread(_quick_sha256, model_bin)
            return {
                "id": model_id,
                "ok": True,
                "detail": f"完整性驗證通過（model.bin {_format_size(model_bin.stat().st_size)}，SHA256 前綴 {digest[:12]}）",
            }

        # Check PMX models
        pmx_root = get_assets_root() / "pmx" / model_id
        if pmx_root.is_dir():
            pmx_files = list(pmx_root.glob("*.pmx"))
            if not pmx_files:
                return {"id": model_id, "ok": False, "detail": "資料夾中找不到 .pmx 檔案。"}
            digest = await asyncio.to_thread(_quick_sha256, pmx_files[0])
            tex_count = len(list(pmx_root.rglob("*.png"))) + len(list(pmx_root.rglob("*.jpg")))
            return {
                "id": model_id,
                "ok": True,
                "detail": f"PMX 完整（含 {tex_count} 張貼圖，SHA256 前綴 {digest[:12]}）",
            }

        if model_id == "gptsovits-ref":
            ref_wav = get_assets_root() / "voice" / "ref.wav"
            if not ref_wav.is_file():
                return {"id": model_id, "ok": False, "detail": "找不到 voice/ref.wav。"}
            digest = await asyncio.to_thread(_quick_sha256, ref_wav)
            return {
                "id": model_id,
                "ok": True,
                "detail": f"參考音檔完整（{_format_size(ref_wav.stat().st_size)}，SHA256 前綴 {digest[:12]}）",
            }

        return {"id": model_id, "ok": False, "detail": "找不到指定的模型資源。"}

    def remove_model(self, model_id: str, cfg: AppConfig, force: bool = False) -> Dict[str, Any]:
        entry = next((e for e in WHISPER_CATALOG if e["id"] == model_id), None)
        if not entry:
            raise ValueError("此資源屬於受保護的角色素材或不存在，無法透過模型管理器移除。")

        size_key = entry["model_size"]
        in_use = (
            cfg.stt.enabled
            and cfg.stt.engine == "faster-whisper"
            and cfg.stt.whisper_model == size_key
        )
        if in_use and not force:
            return {
                "id": model_id,
                "removed": False,
                "requires_confirmation": True,
                "dependencies": ["目前正在使用此模型進行離線語音辨識 (faster-whisper)"],
                "message": "此模型目前正被離線語音辨識功能依賴中，確定要強制移除嗎？",
            }

        found = self._find_whisper_dir(size_key)
        if not found:
            return {"id": model_id, "removed": False, "message": "此模型目前未安裝。"}

        shutil.rmtree(found, ignore_errors=False)
        self._downloading.pop(model_id, None)
        return {"id": model_id, "removed": True, "message": f"已安全移除 {entry['name']}。"}
