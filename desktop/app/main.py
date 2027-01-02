"""Application entrypoint supporting Desktop Overlay (.exe / PyQt6) and Browser modes."""
from __future__ import annotations

import argparse
import logging
import os
import socket
import sys
import threading
import time
import webbrowser

import uvicorn

from app.paths import get_logs_dir
from app.security import setup_logging
from app.server import AppState, create_app

logger = logging.getLogger(__name__)


def _find_free_port(preferred: int = 18765) -> int:
    for port in [preferred] + list(range(preferred + 1, preferred + 40)):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            try:
                s.bind(("127.0.0.1", port))
                return port
            except OSError:
                continue
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _start_server_thread(app, port: int) -> uvicorn.Server:
    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=port,
        log_level="warning",
        log_config=None,
        access_log=False,
    )
    server = uvicorn.Server(config)
    t = threading.Thread(target=server.run, name="hanser-api", daemon=True)
    t.start()

    # Wait briefly until port accepts connections
    deadline = time.time() + 10.0
    while time.time() < deadline:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", port)) == 0:
                break
        time.sleep(0.08)
    return server


def main(argv=None) -> int:
    # Ensure Per-Monitor DPI Awareness v2 at the earliest possible moment so GetSystemMetrics,
    # UIA bounding rects, ImageGrab screenshots, and SendInput share 1:1 physical pixel coordinates!
    if sys.platform == "win32":
        try:
            import ctypes
            ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
        except Exception:
            try:
                import ctypes
                ctypes.windll.shcore.SetProcessDpiAwareness(2)
            except Exception:
                try:
                    import ctypes
                    ctypes.windll.user32.SetProcessDPIAware()
                except Exception:
                    pass

    # In PyInstaller --windowed builds on Windows, sys.stdout/stderr are None;
    # redirect to devnull before logging/uvicorn initialization to prevent isatty() crashes.
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")

    setup_logging(get_logs_dir() / "hanser.log")

    parser = argparse.ArgumentParser(description="Hanser 桌面角色助理")
    parser.add_argument(
        "--browser",
        action="store_true",
        help="以瀏覽器模式啟動（僅開本機伺服器並開啟預設瀏覽器，不含 Windows 透明桌面穿透）",
    )
    parser.add_argument("--port", type=int, default=18765, help="本機服務埠號（預設 18765）")
    parser.add_argument("--no-open", action="store_true", help="瀏覽器模式下不自動開啟分頁")
    args = parser.parse_args(argv)

    port = _find_free_port(args.port)
    state = AppState()
    fastapi_app = create_app(state)
    url = f"http://127.0.0.1:{port}"

    if args.browser:
        logger.info("Starting Hanser Assistant in Browser Mode at %s", url)
        print(f"\n  Hanser 桌面角色助理（瀏覽器模式）已啟動：{url}\n  按 Ctrl+C 結束程式。\n")
        if not args.no_open:
            threading.Timer(0.8, lambda: webbrowser.open(url)).start()
        uvicorn.run(fastapi_app, host="127.0.0.1", port=port, log_level="warning", log_config=None)
        return 0

    # Desktop Overlay Mode (PyQt6 + QWebEngineView)
    # Enable transparent Chromium compositing & hardware WebGL before QApplication init
    os.environ.setdefault(
        "QTWEBENGINE_CHROMIUM_FLAGS",
        "--enable-webgl --ignore-gpu-blocklist --autoplay-policy=no-user-gesture-required",
    )

    server = _start_server_thread(fastapi_app, port)
    logger.info("Local API server ready at %s", url)

    code = 0
    try:
        from PyQt6.QtWidgets import QApplication
        from app.desktop_window import HanserDesktopWindow

        qt_app = QApplication(sys.argv)
        qt_app.setApplicationName("Hanser 桌面角色助理")
        qt_app.setQuitOnLastWindowClosed(True)

        win = HanserDesktopWindow(state, url)
        win.show()
        code = qt_app.exec()
        try:
            win._perform_shutdown_cleanup()
            win.deleteLater()
            qt_app.processEvents()
        except Exception:
            pass
    finally:
        server.should_exit = True
        try:
            state.local_sovits_mgr.stop_service()
        except Exception:
            pass
        logging.shutdown()
        # Give uvicorn/WebEngine a brief moment to release sockets, then force-exit cleanly
        # so zero hidden background processes or idle-voice timers can ever survive after closing!
        time.sleep(0.25)
        os._exit(int(code or 0))
    return code


if __name__ == "__main__":
    raise SystemExit(main())
