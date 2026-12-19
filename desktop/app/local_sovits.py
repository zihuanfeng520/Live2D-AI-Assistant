"""Optional Local GPT-SoVITS Extension Manager: auto weight discovery, mirror-aware download, and zero-config process hosting."""
from __future__ import annotations

import asyncio
import logging
import os
import shutil
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Any, Callable, Dict, Optional, Tuple
from urllib.parse import urlparse

import httpx

from app.config import AppConfig
from app.paths import get_assets_root, get_extensions_dir

logger = logging.getLogger(__name__)

# Official GPT-SoVITS v2 Windows portable package (hosted on HuggingFace & mirrored on hf-mirror.com)
SOVITS_PACKAGE_FILENAME = "GPT-SoVITS-v2-240821.7z"
SOVITS_OFFICIAL_URL = (
    "https://huggingface.co/lj1995/GPT-SoVITS-windows-package/resolve/main/"
    + SOVITS_PACKAGE_FILENAME
)
SOVITS_CN_MIRROR_URL = (
    "https://hf-mirror.com/lj1995/GPT-SoVITS-windows-package/resolve/main/"
    + SOVITS_PACKAGE_FILENAME
)
SOVITS_GITHUB_RELEASES_URL = "https://github.com/RVC-Boss/GPT-SoVITS/releases"
SOVITS_YUQUE_CN_DOCS_URL = "https://www.yuque.com/baicaigongchang1145haoyuangong/ib3g1e"


def _fmt_size(n: int) -> str:
    if n < 1024 * 1024:
        return f"{n / 1024:.1f} KB"
    if n < 1024 * 1024 * 1024:
        return f"{n / (1024 * 1024):.1f} MB"
    return f"{n / (1024 * 1024 * 1024):.2f} GB"


def discover_hansers_weights(cfg: Optional[AppConfig] = None) -> Dict[str, Optional[Path]]:
    """
    Automatically locates Hanser's trained GPT (.ckpt) and SoVITS (.pth) weights without
    requiring any manual configuration. Checks:
      1. Explicit user-configured paths (if set and valid)
      2. Assets root (e.g. <app-root>/hanser.ckpt & hanser.pth)
      3. assets/voice/weights/
      4. assets/voice/
    """
    assets_root = get_assets_root()

    def _resolve_custom(raw: str) -> Optional[Path]:
        if not raw or not raw.strip():
            return None
        p = Path(raw.strip())
        if not p.is_absolute():
            p = assets_root / p
        return p.resolve() if p.is_file() else None

    gpt_path = _resolve_custom(cfg.tts.gpt_weights_path if cfg else "")
    sovits_path = _resolve_custom(cfg.tts.sovits_weights_path if cfg else "")

    search_dirs = [
        assets_root,
        assets_root / "voice" / "weights",
        assets_root / "voice",
    ]

    def _find_by_ext(ext: str) -> Optional[Path]:
        candidates = []
        for d in search_dirs:
            if not d.is_dir():
                continue
            for f in sorted(d.glob(f"*{ext}")):
                if f.is_file():
                    candidates.append(f.resolve())
        if not candidates:
            return None
        # Prefer files explicitly named with 'hanser'
        for c in candidates:
            if "hanser" in c.stem.lower():
                return c
        return candidates[0]

    is_hanser_active = (cfg is None) or (cfg.character.active_character_id == "hanser")
    if gpt_path is None and is_hanser_active:
        gpt_path = _find_by_ext(".ckpt")
    if sovits_path is None and is_hanser_active:
        sovits_path = _find_by_ext(".pth")

    return {"gpt": gpt_path, "sovits": sovits_path}


async def resolve_hf_endpoint(mirror_pref: str = "auto") -> Tuple[str, str]:
    """
    Resolves whether to use official HuggingFace or China mainland mirror (hf-mirror.com).
    Returns (endpoint_base_url, label).
    """
    pref = (mirror_pref or "auto").strip().lower()
    if pref == "cn_mirror":
        return "https://hf-mirror.com", "中國大陸直連鏡像 (hf-mirror.com)"
    if pref == "official":
        return "https://huggingface.co", "國際官方源 (huggingface.co)"

    # Auto-detect: quick 2.5s probe to huggingface.co; fall back to hf-mirror.com if blocked/unreachable
    try:
        async with httpx.AsyncClient(timeout=2.5, follow_redirects=True) as client:
            resp = await client.head("https://huggingface.co")
            if resp.status_code < 500:
                return "https://huggingface.co", "自動偵測：國際官方源 (huggingface.co)"
    except Exception:
        pass
    return "https://hf-mirror.com", "自動偵測：中國大陸直連鏡像 (hf-mirror.com)"


class LocalSoVITSManager:
    """
    Manages the optional local GPT-SoVITS runtime downloaded into data/extensions/gpt-sovits/
    (never bundled into HanserAssistant.exe) and provides zero-config start/stop + auto weight loading.
    """

    def __init__(self) -> None:
        self._proc: Optional[subprocess.Popen] = None
        self._proc_port: int = 9880
        self._install_task: Optional[asyncio.Task] = None
        self._cancel_requested: bool = False
        self._weights_synced_url: Optional[str] = None
        self._state: Dict[str, Any] = {
            "status": "idle",  # idle | downloading | extracting | done | error | cancelled
            "progress": 0.0,
            "downloaded_bytes": 0,
            "total_bytes": 0,
            "detail": "",
            "mirror_used": "",
        }

    def default_install_dir(self) -> Path:
        return get_extensions_dir() / "gpt-sovits"

    def find_installation(self, cfg: Optional[AppConfig] = None) -> Optional[Dict[str, Path]]:
        """
        Locates a usable GPT-SoVITS runtime containing api_v2.py (or api.py) and an embedded Python.
        Checks custom configured directory first, then portable data/extensions/gpt-sovits/.
        """
        roots = []
        if cfg and cfg.tts.local_sovits_dir.strip():
            roots.append(Path(cfg.tts.local_sovits_dir.strip()))
        roots.append(self.default_install_dir())

        for base in roots:
            if not base.is_dir():
                continue
            # Check root and up to 2 nested levels (archives often extract into GPT-SoVITS-v2-xxxxxx/)
            candidates = [base]
            for child in sorted(base.iterdir()):
                if child.is_dir():
                    candidates.append(child)
                    for sub in sorted(child.iterdir()):
                        if sub.is_dir():
                            candidates.append(sub)

            for cand in candidates:
                api_v2 = cand / "api_v2.py"
                api_v1 = cand / "api.py"
                api_script = api_v2 if api_v2.is_file() else (api_v1 if api_v1.is_file() else None)
                if not api_script:
                    continue
                # Find bundled Python runtime inside the package
                py_candidates = [
                    cand / "runtime" / "python.exe",
                    cand / "python" / "python.exe",
                    cand / "venv" / "Scripts" / "python.exe",
                    cand / ".venv" / "Scripts" / "python.exe",
                ]
                py_exe = next((p for p in py_candidates if p.is_file()), None)
                if py_exe:
                    return {
                        "root": cand.resolve(),
                        "python": py_exe.resolve(),
                        "api_script": api_script.resolve(),
                        "is_v2": api_script.name == "api_v2.py",
                    }
        return None

    def is_running(self) -> bool:
        return self._proc is not None and self._proc.poll() is None

    async def get_status(self, cfg: AppConfig) -> Dict[str, Any]:
        install = self.find_installation(cfg)
        weights = discover_hansers_weights(cfg)
        ref_raw = cfg.tts.ref_audio_path.strip() or "voice/ref.wav"
        ref_path = Path(ref_raw) if Path(ref_raw).is_absolute() else (get_assets_root() / ref_raw)

        # Ultra-fast localhost port check (<150ms when closed, <2ms when open — never stalls Settings modal!)
        port_alive = False
        local_url = (cfg.tts.local_url or "http://127.0.0.1:9880").strip().rstrip("/")
        parsed = urlparse(local_url)
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or 9880
        try:
            _, writer = await asyncio.wait_for(asyncio.open_connection(host, port), timeout=0.15)
            writer.close()
            try:
                await writer.wait_closed()
            except Exception:
                pass
            port_alive = True
        except Exception:
            port_alive = False

        return {
            "installed": install is not None,
            "install_dir": str(install["root"]) if install else str(self.default_install_dir()),
            "api_script": install["api_script"].name if install else None,
            "managed_running": self.is_running(),
            "service_reachable": port_alive,
            "local_url": local_url,
            "weights": {
                "gpt_found": weights["gpt"] is not None,
                "gpt_name": weights["gpt"].name if weights["gpt"] else None,
                "gpt_size": _fmt_size(weights["gpt"].stat().st_size) if weights["gpt"] else "-",
                "gpt_path": str(weights["gpt"]) if weights["gpt"] else "",
                "sovits_found": weights["sovits"] is not None,
                "sovits_name": weights["sovits"].name if weights["sovits"] else None,
                "sovits_size": _fmt_size(weights["sovits"].stat().st_size) if weights["sovits"] else "-",
                "sovits_path": str(weights["sovits"]) if weights["sovits"] else "",
                "ref_found": ref_path.is_file(),
                "ref_name": ref_path.name if ref_path.is_file() else None,
            },
            "download_state": dict(self._state),
            "links": {
                "github_releases": SOVITS_GITHUB_RELEASES_URL,
                "cn_yuque_docs": SOVITS_YUQUE_CN_DOCS_URL,
                "official_pkg": SOVITS_OFFICIAL_URL,
                "cn_mirror_pkg": SOVITS_CN_MIRROR_URL,
            },
        }

    # -----------------------------------------------------------------------
    # Mirror-Aware Resumable Download & Native Extraction (No C: Pollution)
    # -----------------------------------------------------------------------
    async def start_download(
        self,
        cfg: AppConfig,
        on_progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
    ) -> Dict[str, Any]:
        if self._install_task and not self._install_task.done():
            return {"started": False, "message": "本機 GPT-SoVITS 整合包已在下載或解壓中。", "state": dict(self._state)}

        if self.find_installation(cfg) is not None:
            return {"started": False, "message": "已偵測到本機 GPT-SoVITS 整合包，無須重複下載！", "state": dict(self._state)}

        self._cancel_requested = False
        self._install_task = asyncio.create_task(self._download_and_extract_worker(cfg, on_progress_cb))
        return {"started": True, "message": "已開始在背景下載 GPT-SoVITS 整合包（支援斷點續傳）...", "state": dict(self._state)}

    def cancel_download(self) -> Dict[str, Any]:
        self._cancel_requested = True
        if self._install_task and not self._install_task.done():
            self._state["status"] = "cancelled"
            self._state["detail"] = "已請求取消下載（已下載部分保留，下次可斷點續傳）。"
            return {"cancelled": True, "message": self._state["detail"]}
        return {"cancelled": False, "message": "目前沒有進行中的下載任務。"}

    async def _download_and_extract_worker(
        self,
        cfg: AppConfig,
        on_progress_cb: Optional[Callable[[Dict[str, Any]], None]] = None,
    ) -> None:
        def _emit() -> None:
            if on_progress_cb:
                try:
                    on_progress_cb(dict(self._state))
                except Exception:
                    pass

        try:
            hf_base, mirror_label = await resolve_hf_endpoint(cfg.system.download_mirror)
            url = f"{hf_base}/lj1995/GPT-SoVITS-windows-package/resolve/main/{SOVITS_PACKAGE_FILENAME}"
            dest_root = self.default_install_dir()
            dest_root.mkdir(parents=True, exist_ok=True)
            part_file = dest_root / (SOVITS_PACKAGE_FILENAME + ".part")
            archive_file = dest_root / SOVITS_PACKAGE_FILENAME

            self._state.update(
                {
                    "status": "downloading",
                    "progress": 0.0,
                    "detail": f"連線中：{mirror_label}",
                    "mirror_used": mirror_label,
                }
            )
            _emit()

            # Resumable HTTP Range download if partial file exists
            existing = part_file.stat().st_size if part_file.is_file() else 0
            headers = {"Range": f"bytes={existing}-"} if existing > 0 else {}

            async with httpx.AsyncClient(timeout=httpx.Timeout(30.0, read=120.0), follow_redirects=True) as client:
                async with client.stream("GET", url, headers=headers) as resp:
                    if resp.status_code == 416:
                        # Already complete
                        existing = 0
                    elif resp.status_code not in (200, 206):
                        raise RuntimeError(f"下載伺服器回傳 HTTP {resp.status_code}（可切換下載來源路線再試）")

                    mode = "ab" if (resp.status_code == 206 and existing > 0) else "wb"
                    downloaded = existing if mode == "ab" else 0
                    content_len = int(resp.headers.get("content-length") or 0)
                    total = (downloaded + content_len) if (mode == "ab" and content_len > 0) else content_len
                    self._state["downloaded_bytes"] = downloaded
                    self._state["total_bytes"] = total

                    last_emit_bytes = downloaded
                    with part_file.open(mode) as fh:
                        async for chunk in resp.aiter_bytes(chunk_size=1024 * 512):
                            if self._cancel_requested:
                                self._state["status"] = "cancelled"
                                self._state["detail"] = f"已取消下載（已保存 {_fmt_size(downloaded)}，下次可續傳）"
                                _emit()
                                return
                            fh.write(chunk)
                            downloaded += len(chunk)
                            if downloaded - last_emit_bytes >= 2 * 1024 * 1024:
                                last_emit_bytes = downloaded
                                pct = (downloaded / total * 100.0) if total > 0 else 0.0
                                self._state.update(
                                    {
                                        "downloaded_bytes": downloaded,
                                        "total_bytes": total,
                                        "progress": round(pct, 1),
                                        "detail": (
                                            f"下載中 ({mirror_label})：{_fmt_size(downloaded)} / {_fmt_size(total)} ({pct:.1f}%)"
                                            if total > 0
                                            else f"下載中 ({mirror_label})：{_fmt_size(downloaded)}"
                                        ),
                                    }
                                )
                                _emit()

            os.replace(part_file, archive_file)
            self._state.update(
                {
                    "status": "extracting",
                    "progress": 99.0,
                    "detail": "下載完成，正在自動解壓至本地 data/extensions/gpt-sovits（約 1～2 分鐘）...",
                }
            )
            _emit()

            await asyncio.to_thread(self._extract_archive, archive_file, dest_root)
            try:
                archive_file.unlink()
            except Exception:
                pass

            if self.find_installation(cfg) is None:
                raise RuntimeError("解壓完成但未找到 api_v2.py 與 runtime/python.exe，請確認壓縮檔完整性。")

            self._state.update(
                {
                    "status": "done",
                    "progress": 100.0,
                    "detail": "本機 GPT-SoVITS 安裝完成！現在可一鍵啟動並自動載入 Hanser 專訓權重。",
                }
            )
            _emit()
        except Exception as exc:
            logger.warning("Local GPT-SoVITS download/install failed: %s", exc)
            self._state.update(
                {
                    "status": "error",
                    "detail": f"安裝失敗：{exc}",
                }
            )
            _emit()

    @staticmethod
    def _extract_archive(archive_path: Path, dest_dir: Path) -> None:
        suffix = archive_path.suffix.lower()
        if suffix == ".zip":
            with zipfile.ZipFile(archive_path, "r") as zf:
                zf.extractall(dest_dir)
            return

        # Windows 10/11 built-in bsdtar (libarchive) natively extracts .7z without external tools!
        creation_flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
        tar_bin = shutil.which("tar")
        if tar_bin:
            res = subprocess.run(
                [tar_bin, "-xf", str(archive_path), "-C", str(dest_dir)],
                capture_output=True,
                text=True,
                creationflags=creation_flags,
            )
            if res.returncode == 0:
                return

        seven_z = shutil.which("7z") or shutil.which("7za")
        if seven_z:
            res = subprocess.run(
                [seven_z, "x", str(archive_path), f"-o{dest_dir}", "-y"],
                capture_output=True,
                text=True,
                creationflags=creation_flags,
            )
            if res.returncode == 0:
                return

        raise RuntimeError("無法自動解壓 .7z 檔案（系統缺少 libarchive tar 或 7z），請手動解壓至 data/extensions/gpt-sovits。")

    # -----------------------------------------------------------------------
    # Zero-Config Subprocess Launch & Automatic Hanser Weight Loading
    # -----------------------------------------------------------------------
    async def ensure_weights_loaded(self, cfg: AppConfig, base_url: str, force: bool = False) -> Dict[str, Any]:
        """
        Automatically binds Hanser's discovered .ckpt and .pth weights onto a running GPT-SoVITS v2 server
        via /set_gpt_weights and /set_sovits_weights so users never need to configure paths manually!
        """
        clean_url = (base_url or "").strip().rstrip("/")
        if not clean_url:
            return {"loaded": False, "detail": "未設定網址"}
        if not force and self._weights_synced_url == clean_url:
            return {"loaded": True, "detail": "權重已同步"}

        weights = discover_hansers_weights(cfg)
        gpt_p = weights["gpt"]
        sovits_p = weights["sovits"]
        if not gpt_p and not sovits_p:
            self._weights_synced_url = clean_url
            return {"loaded": False, "detail": "未放置專訓權重，將使用 GPT-SoVITS 內建底模進行零樣本克隆"}

        results = []
        async with httpx.AsyncClient(timeout=45.0) as client:
            if gpt_p:
                r1 = await client.get(f"{clean_url}/set_gpt_weights", params={"weights_path": str(gpt_p)})
                if r1.status_code != 200:
                    raise RuntimeError(f"載入 GPT 權重失敗 (HTTP {r1.status_code}): {(r1.text or '')[:120]}")
                results.append(gpt_p.name)
            if sovits_p:
                r2 = await client.get(f"{clean_url}/set_sovits_weights", params={"weights_path": str(sovits_p)})
                if r2.status_code != 200:
                    raise RuntimeError(f"載入 SoVITS 權重失敗 (HTTP {r2.status_code}): {(r2.text or '')[:120]}")
                results.append(sovits_p.name)

        self._weights_synced_url = clean_url
        logger.info("Auto-loaded Hanser GPT-SoVITS weights on %s: %s", clean_url, ", ".join(results))
        return {"loaded": True, "weights": results, "detail": f"已自動載入專訓權重：{' + '.join(results)}"}

    async def start_service(self, cfg: AppConfig) -> Dict[str, Any]:
        install = self.find_installation(cfg)
        if not install:
            raise RuntimeError(
                "尚未偵測到本機 GPT-SoVITS 整合包，請先在「版本與模型」點擊下載，或指定現有整合包資料夾。"
            )

        local_url = (cfg.tts.local_url or "http://127.0.0.1:9880").strip().rstrip("/")
        parsed = urlparse(local_url)
        host = parsed.hostname or "127.0.0.1"
        port = parsed.port or 9880

        # If service is already running on target port, just ensure Hanser weights are bound!
        try:
            async with httpx.AsyncClient(timeout=1.5) as client:
                r = await client.get(local_url)
                if r.status_code < 500:
                    w_res = await self.ensure_weights_loaded(cfg, local_url, force=True)
                    return {"running": True, "url": local_url, "message": f"本機 GPT-SoVITS 已在執行中（{w_res['detail']}）"}
        except Exception:
            pass

        self.stop_service()
        self._weights_synced_url = None

        cmd = [str(install["python"]), str(install["api_script"]), "-a", host, "-p", str(port)]
        creation_flags = subprocess.CREATE_NO_WINDOW if sys.platform == "win32" else 0
        env = os.environ.copy()
        env.setdefault("PYTHONIOENCODING", "utf-8")

        logger.info("Launching local GPT-SoVITS: %s (cwd=%s)", cmd, install["root"])
        self._proc = subprocess.Popen(
            cmd,
            cwd=str(install["root"]),
            env=env,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=creation_flags,
        )
        self._proc_port = port

        # Wait up to 45s for api_v2.py to warm up & open port
        ready = False
        async with httpx.AsyncClient(timeout=2.0) as client:
            for _ in range(90):
                if self._proc.poll() is not None:
                    raise RuntimeError(
                        f"本機 GPT-SoVITS 進程意外結束 (exit={self._proc.returncode})，請檢查顯示卡驅動或整合包完整性。"
                    )
                try:
                    r = await client.get(local_url)
                    if r.status_code < 500:
                        ready = True
                        break
                except Exception:
                    pass
                await asyncio.sleep(0.5)

        if not ready:
            self.stop_service()
            raise RuntimeError("本機 GPT-SoVITS 啟動逾時（45 秒內未回應），請稍候再試。")

        w_res = await self.ensure_weights_loaded(cfg, local_url, force=True)
        return {
            "running": True,
            "url": local_url,
            "message": f"本機 GPT-SoVITS 已於 {local_url} 啟動完成！（{w_res['detail']}）",
        }

    def stop_service(self) -> Dict[str, Any]:
        self._weights_synced_url = None
        if self._proc is None:
            return {"stopped": True, "message": "本機 GPT-SoVITS 目前未由助理託管執行。"}
        try:
            if self._proc.poll() is None:
                self._proc.terminate()
                try:
                    self._proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    self._proc.kill()
        except Exception as exc:
            logger.debug("Error stopping local GPT-SoVITS: %s", exc)
        finally:
            self._proc = None
        return {"stopped": True, "message": "已停止本機 GPT-SoVITS 服務並釋放顯存。"}
