"""Build script to package Hanser Desktop Character Assistant into a lean Windows .exe.

Always builds inside an isolated virtual environment (stored outside the project folder
in <parent>\\.build_venvs\\hanser-assistant) containing ONLY the packages declared in requirements.txt, so unrelated global environment
packages (torch, faiss, bitsandbytes, transformers, onnxruntime-gpu, etc.) are NEVER
bundled into dist/ and Drive C is kept clean.
"""
from __future__ import annotations

import argparse
import dis
import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REQUIREMENTS_FILE = ROOT / "requirements.txt"

FORBIDDEN_LEAK_MODULES = {
    "torch",
    "torchvision",
    "torchaudio",
    "bitsandbytes",
    "triton",
    "transformers",
    "accelerate",
    "diffusers",
    "datasets",
    "pyarrow",
    "faiss",
    "faiss_cpu.libs",
    "sklearn",
    "scipy",
    "matplotlib",
    "pandas",
    "tensorflow",
    "imageio_ffmpeg",
    "grpc",
    "lxml",
    "Cython",
    "Pythonwin",
}


def _get_isolated_venv_dir() -> Path:
    return ROOT.parent / ".build_venvs" / "hanser-assistant"


def _ensure_isolated_venv() -> Path:
    """Creates/updates an isolated venv outside the workspace with ONLY requirements.txt."""
    venv_dir = _get_isolated_venv_dir()
    venv_python = venv_dir / "Scripts" / "python.exe"
    stamp_file = venv_dir / ".req_sha256"

    req_hash = hashlib.sha256(REQUIREMENTS_FILE.read_bytes()).hexdigest()
    py_ver = f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"
    expected_stamp = f"{py_ver}:{req_hash}"

    if not venv_python.is_file():
        print(f"Creating isolated build venv at: {venv_dir}")
        venv_dir.parent.mkdir(parents=True, exist_ok=True)
        subprocess.run([sys.executable, "-m", "venv", str(venv_dir)], check=True)

    current_stamp = stamp_file.read_text(encoding="utf-8").strip() if stamp_file.is_file() else ""
    if current_stamp != expected_stamp:
        print("Installing minimal project dependencies from requirements.txt into isolated venv...")
        subprocess.run(
            [str(venv_python), "-m", "pip", "install", "--upgrade", "pip"],
            check=True,
        )
        subprocess.run(
            [
                str(venv_python),
                "-m",
                "pip",
                "install",
                "--prefer-binary",
                "-r",
                str(REQUIREMENTS_FILE),
            ],
            check=True,
        )
        stamp_file.write_text(expected_stamp, encoding="utf-8")
    else:
        print(f"Reusing up-to-date isolated build venv: {venv_dir}")

    return venv_python


def _build_root_gui_launcher(icon_path: Path) -> None:
    """
    Compiles a tiny native Win32 GUI launcher (Hanser桌面助理.exe, /target:winexe)
    in the project root so double-clicking launches dist/HanserAssistant/HanserAssistant.exe
    directly with ZERO cmd.exe black window flash.
    """
    csc = Path(r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe")
    if not csc.is_file():
        print("WARN: csc.exe not found, skipping root GUI launcher exe.")
        return

    cs_src = ROOT / "build" / "_launcher.cs"
    cs_src.parent.mkdir(parents=True, exist_ok=True)
    cs_src.write_text(
        r"""using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

static class Launcher {
    [STAThread]
    static void Main(string[] args) {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        string target = Path.Combine(baseDir, "dist", "HanserAssistant", "HanserAssistant.exe");
        if (!File.Exists(target)) {
            MessageBox.Show("找不到主程式：\n" + target, "Hanser 桌面角色助理", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return;
        }
        var psi = new ProcessStartInfo {
            FileName = target,
            WorkingDirectory = baseDir,
            UseShellExecute = false,
            CreateNoWindow = true,
            Arguments = args != null && args.Length > 0 ? string.Join(" ", args) : ""
        };
        Process.Start(psi);
    }
}
""",
        encoding="utf-8",
    )

    out_exe = ROOT / "Hanser桌面助理.exe"
    cmd = [
        str(csc),
        "/nologo",
        "/optimize+",
        "/target:winexe",
        f"/out:{out_exe}",
        "/reference:System.Windows.Forms.dll",
    ]
    if icon_path.is_file():
        cmd.append(f"/win32icon:{icon_path}")
    cmd.append(str(cs_src))

    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode == 0 and out_exe.is_file():
        print(f"Built zero-console root launcher: {out_exe}")
    else:
        print("WARN: root launcher compile failed:", res.stdout, res.stderr)


def _patch_python_3100_dis_bug() -> None:
    """
    Workaround for CPython 3.10.0 bug bpo-45494 (fixed in 3.10.1):
    dis._unpack_opargs failed to reset extended_arg when op < HAVE_ARGUMENT,
    causing PyInstaller's modulegraph bytecode scanner to raise IndexError.
    """
    if sys.version_info[:3] != (3, 10, 0):
        return

    def _fixed_unpack_opargs(code):
        extended_arg = 0
        for i in range(0, len(code), 2):
            op = code[i]
            if op >= dis.HAVE_ARGUMENT:
                arg = code[i + 1] | extended_arg
                extended_arg = (arg << 8) if op == dis.EXTENDED_ARG else 0
            else:
                arg = None
                extended_arg = 0
            yield (i, op, arg)

    dis._unpack_opargs = _fixed_unpack_opargs  # type: ignore[attr-defined]


def _audit_dist_bundle(dist_app_dir: Path) -> None:
    """Prints bundle size breakdown and verifies no unrelated global packages leaked in."""
    total_bytes = 0
    for p in dist_app_dir.rglob("*"):
        if p.is_file():
            total_bytes += p.stat().st_size
    print(f"\nBundle total size: {total_bytes / (1024 * 1024):.1f} MB ({dist_app_dir})")

    internal = dist_app_dir / "_internal"
    if not internal.is_dir():
        return

    sizes = []
    leaked = []
    for entry in internal.iterdir():
        if entry.name in FORBIDDEN_LEAK_MODULES:
            leaked.append(entry.name)
        if entry.is_dir():
            sz = sum(f.stat().st_size for f in entry.rglob("*") if f.is_file())
        else:
            sz = entry.stat().st_size
        sizes.append((sz, entry.name))

    sizes.sort(reverse=True)
    print("Top 10 largest items in _internal/:")
    for sz, name in sizes[:10]:
        print(f"  {sz / (1024 * 1024):7.1f} MB  {name}")

    if leaked:
        print(f"WARNING: Forbidden unrelated packages detected in _internal/: {leaked}")
    else:
        print("OK: Zero unrelated global ML/dev packages leaked into bundle.")


def _run_pyinstaller_build() -> int:
    _patch_python_3100_dis_bug()
    import PyInstaller.__main__ as pyi_main

    dist_dir = ROOT / "dist"
    dist_app_dir = dist_dir / "HanserAssistant"
    build_dir = ROOT / "build"
    icon_path = ROOT / "app" / "hanser.ico"

    # Remove old dist/HanserAssistant first so stale files never linger
    if dist_app_dir.exists():
        shutil.rmtree(dist_app_dir, ignore_errors=True)

    args = [
        "--noconfirm",
        "--clean",
        "--onedir",
        "--windowed",
        "--name",
        "HanserAssistant",
        "--distpath",
        str(dist_dir),
        "--workpath",
        str(build_dir),
        "--specpath",
        str(ROOT),
        "--add-data",
        f"{ROOT / 'frontend'};frontend",
        # Uvicorn / FastAPI / Starlette dynamic imports
        "--hidden-import",
        "uvicorn.logging",
        "--hidden-import",
        "uvicorn.loops",
        "--hidden-import",
        "uvicorn.loops.auto",
        "--hidden-import",
        "uvicorn.protocols",
        "--hidden-import",
        "uvicorn.protocols.http",
        "--hidden-import",
        "uvicorn.protocols.http.auto",
        "--hidden-import",
        "uvicorn.protocols.http.h11_impl",
        "--hidden-import",
        "uvicorn.protocols.websockets",
        "--hidden-import",
        "uvicorn.protocols.websockets.auto",
        "--hidden-import",
        "uvicorn.protocols.websockets.websockets_impl",
        "--hidden-import",
        "uvicorn.lifespan",
        "--hidden-import",
        "uvicorn.lifespan.on",
        "--hidden-import",
        "multipart",
        "--hidden-import",
        "python_multipart",
        "--hidden-import",
        "speech_recognition",
        "--hidden-import",
        "faster_whisper",
        "--hidden-import",
        "msgpack",
        "--hidden-import",
        "websockets",
        "--hidden-import",
        "comtypes",
        "--hidden-import",
        "comtypes.client",
        "--hidden-import",
        "comtypes.stream",
        # Defense-in-depth exclusions (even inside isolated venv)
        "--exclude-module",
        "torch",
        "--exclude-module",
        "torchvision",
        "--exclude-module",
        "torchaudio",
        "--exclude-module",
        "bitsandbytes",
        "--exclude-module",
        "triton",
        "--exclude-module",
        "transformers",
        "--exclude-module",
        "accelerate",
        "--exclude-module",
        "diffusers",
        "--exclude-module",
        "datasets",
        "--exclude-module",
        "pyarrow",
        "--exclude-module",
        "faiss",
        "--exclude-module",
        "sklearn",
        "--exclude-module",
        "tensorflow",
        "--exclude-module",
        "scipy",
        "--exclude-module",
        "matplotlib",
        "--exclude-module",
        "pandas",
        "--exclude-module",
        "PySide6",
        "--exclude-module",
        "pygame",
        "--exclude-module",
        "tkinter",
        "--exclude-module",
        "IPython",
        "--exclude-module",
        "jupyter",
        "--exclude-module",
        "yt_dlp",
        "--exclude-module",
        "curl_cffi",
        "--exclude-module",
        "numba",
        "--exclude-module",
        "llvmlite",
        "--exclude-module",
        "cv2",
        "--exclude-module",
        "sympy",
        "--exclude-module",
        "imageio",
        "--exclude-module",
        "imageio_ffmpeg",
        "--exclude-module",
        "grpc",
        "--exclude-module",
        "lxml",
        "--exclude-module",
        "Cython",
        "--exclude-module",
        "pytest",
        "--exclude-module",
        "tests",
    ]
    if icon_path.is_file():
        args.extend(["--icon", str(icon_path)])
    args.append(str(ROOT / "app" / "main.py"))

    print(f"Building HanserAssistant.exe via PyInstaller ({sys.executable})...")
    pyi_main.run(args)

    exe_path = dist_app_dir / "HanserAssistant.exe"
    if not exe_path.is_file():
        print("ERROR: Expected exe not found:", exe_path)
        return 1

    _build_root_gui_launcher(icon_path)

    shutil.rmtree(build_dir, ignore_errors=True)
    spec_file = ROOT / "HanserAssistant.spec"
    if spec_file.exists():
        spec_file.unlink()

    _audit_dist_bundle(dist_app_dir)
    print(f"\nSUCCESS! Packaged executables ready:\n  {ROOT / 'Hanser桌面助理.exe'}\n  {exe_path}\n")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Build lean Hanser Desktop Assistant Windows .exe")
    parser.add_argument(
        "--in-isolated-venv",
        action="store_true",
        help="Internal flag: run PyInstaller directly in the current Python environment.",
    )
    parser.add_argument(
        "--use-current-env",
        action="store_true",
        help="Skip isolated venv creation and build with the current Python environment.",
    )
    args = parser.parse_args()

    if args.in_isolated_venv or args.use_current_env:
        return _run_pyinstaller_build()

    venv_python = _ensure_isolated_venv()
    res = subprocess.run([str(venv_python), str(Path(__file__).resolve()), "--in-isolated-venv"])
    return res.returncode


if __name__ == "__main__":
    raise SystemExit(main())
