"""PyQt6 true transparent always-on-top Bongo-Cat-style desktop overlay host with selective click-through."""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wintypes
import logging
import sys
import webbrowser
from typing import List, Optional

from PyQt6.QtCore import QAbstractNativeEventFilter, QEvent, QObject, QRect, Qt, QTimer, QUrl, pyqtSignal
from PyQt6.QtGui import QAction, QColor, QCursor, QFont, QIcon, QPainter, QPen, QPixmap
from PyQt6.QtWebEngineCore import QWebEnginePage, QWebEngineProfile, QWebEngineSettings
from PyQt6.QtWebEngineWidgets import QWebEngineView
from PyQt6.QtWidgets import QApplication, QMainWindow, QMenu, QSystemTrayIcon, QWidget

from app.paths import get_webcache_dir
from app.server import AppState
from app.win32_helper import (
    VK_F1,
    VK_F2,
    VK_F3,
    VK_F4,
    VK_F11,
    WM_HOTKEY,
    is_ctrl_pressed,
    is_fullscreen_app_active,
    is_window_topmost,
    parse_hotkey_string,
    register_assistant_hwnd,
    register_global_hotkey,
    set_window_click_through,
    set_window_topmost,
    unregister_global_hotkey,
)

logger = logging.getLogger(__name__)

HOTKEY_F1_MODE = 1001
HOTKEY_F2_VISION = 1002
HOTKEY_F3_GHOST = 1003
HOTKEY_F4_MINIMAL = 1004
HOTKEY_F11_FULLSCREEN = 1005


class _WinMsg(ctypes.Structure):
    _fields_ = [
        ("hwnd", wintypes.HWND),
        ("message", wintypes.UINT),
        ("wParam", wintypes.WPARAM),
        ("lParam", wintypes.LPARAM),
        ("time", wintypes.DWORD),
        ("pt", wintypes.POINT),
    ]


class GlobalHotkeyFilter(QAbstractNativeEventFilter):
    """Intercepts Windows WM_HOTKEY messages for global F1/F2/F3."""

    def __init__(self, on_hotkey_cb) -> None:
        super().__init__()
        self._on_hotkey = on_hotkey_cb

    def nativeEventFilter(self, eventType, message):
        if sys.platform == "win32" and eventType in (b"windows_generic_MSG", b"windows_dispatcher_MSG"):
            try:
                msg = _WinMsg.from_address(int(message))
                if msg.message == WM_HOTKEY:
                    self._on_hotkey(int(msg.wParam))
                    return True, 0
            except Exception:
                pass
        return False, 0


class HanserWebPage(QWebEnginePage):
    """Custom QWebEnginePage granting microphone capture strictly to localhost."""

    def __init__(self, parent=None) -> None:
        super().__init__(parent)
        self.featurePermissionRequested.connect(self._handle_permission)

    def _handle_permission(self, origin: QUrl, feature: QWebEnginePage.Feature) -> None:
        if origin.host() in ("127.0.0.1", "localhost") and feature in (
            QWebEnginePage.Feature.MediaAudioCapture,
            QWebEnginePage.Feature.MediaAudioVideoCapture,
        ):
            self.setFeaturePermission(
                origin, feature, QWebEnginePage.PermissionPolicy.PermissionGrantedByUser
            )
        else:
            self.setFeaturePermission(
                origin, feature, QWebEnginePage.PermissionPolicy.PermissionDeniedByUser
            )


class ThreadBridge(QObject):
    """Marshals calls from FastAPI background thread safely onto the Qt GUI thread."""

    toggle_mode_sig = pyqtSignal(object)
    toggle_ghost_sig = pyqtSignal(object)
    toggle_minimal_sig = pyqtSignal(object)
    toggle_fullscreen_sig = pyqtSignal(object)
    always_on_top_sig = pyqtSignal(bool)
    hit_rects_sig = pyqtSignal(list)
    open_browser_sig = pyqtSignal()
    start_move_sig = pyqtSignal()
    start_resize_sig = pyqtSignal()
    minimize_sig = pyqtSignal()
    quit_sig = pyqtSignal()
    reload_hotkeys_sig = pyqtSignal()
    show_guide_sig = pyqtSignal(int, int, int, int, str)
    hide_guide_sig = pyqtSignal()


class ControlGuideOverlay(QWidget):
    """
    Transparent, always-on-top, 100% click-through PyQt6 highlight overlay for Guide Mode ("只指不點").
    Draws a pulsing Apple rose-red glow ring + frosted instruction pill at any multi-monitor screen rect
    without ever moving the user's mouse cursor or stealing keyboard focus.
    """

    def __init__(self) -> None:
        super().__init__(None)
        self.setWindowFlags(
            Qt.WindowType.FramelessWindowHint
            | Qt.WindowType.WindowStaysOnTopHint
            | Qt.WindowType.Tool
            | Qt.WindowType.WindowTransparentForInput
            | Qt.WindowType.WindowDoesNotAcceptFocus
        )
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setAttribute(Qt.WidgetAttribute.WA_ShowWithoutActivating, True)
        self.setAttribute(Qt.WidgetAttribute.WA_TransparentForMouseEvents, True)
        self._target_rect = QRect(0, 0, 80, 40)
        self._label = ""
        self._pulse_phase = 0
        self._pulse_timer = QTimer(self)
        self._pulse_timer.setInterval(40)
        self._pulse_timer.timeout.connect(self._tick_pulse)

    def show_target(self, x: int, y: int, w: int, h: int, label: str) -> None:
        # Convert physical screen pixels (from Per-Monitor DPI v2 UIA/Vision) into Qt logical pixels
        # using the target monitor's live devicePixelRatio so 125%/150%/175% DPI screens align 1:1!
        dpr = 1.0
        try:
            screens = QApplication.screens()
            matched_screen = None
            for scr in screens:
                sdpr = float(scr.devicePixelRatio() or 1.0)
                sg = scr.geometry()
                px1 = int(round(sg.x() * sdpr))
                py1 = int(round(sg.y() * sdpr))
                px2 = px1 + int(round(sg.width() * sdpr))
                py2 = py1 + int(round(sg.height() * sdpr))
                if px1 <= x <= px2 and py1 <= y <= py2:
                    matched_screen = scr
                    break
            if matched_screen is None:
                matched_screen = QApplication.primaryScreen()
            if matched_screen is not None:
                dpr = max(0.5, float(matched_screen.devicePixelRatio() or 1.0))
        except Exception:
            dpr = 1.0

        lx = int(round(x / dpr))
        ly = int(round(y / dpr))
        lw = max(24, int(round(w / dpr)))
        lh = max(24, int(round(h / dpr)))

        pad = 96
        box_x = lx - pad
        box_y = ly - pad
        box_w = max(lw + pad * 2, 340)
        box_h = max(lh + pad * 2, 160)
        self._target_rect = QRect(lx - box_x, ly - box_y, max(28, lw), max(28, lh))
        self._label = (label or "").strip()[:72]
        self.setGeometry(box_x, box_y, box_w, box_h)
        self.show()
        hwnd = int(self.winId())
        if hwnd:
            set_window_click_through(hwnd, True)
            set_window_topmost(hwnd, True)
        if not self._pulse_timer.isActive():
            self._pulse_timer.start()
        self.update()

    def hide_target(self) -> None:
        self._pulse_timer.stop()
        self.hide()

    def _tick_pulse(self) -> None:
        self._pulse_phase = (self._pulse_phase + 1) % 40
        self.update()

    def paintEvent(self, event) -> None:
        import math

        p = QPainter(self)
        p.setRenderHint(QPainter.RenderHint.Antialiasing)
        pulse = 0.5 + 0.5 * math.sin((self._pulse_phase / 40.0) * math.tau)
        tr = self._target_rect

        # Outer pulsing glow ring
        expand = int(4 + pulse * 7)
        outer = tr.adjusted(-expand, -expand, expand, expand)
        glow_alpha = int(70 + pulse * 95)
        p.setBrush(QColor(255, 55, 95, int(22 + pulse * 20)))
        p.setPen(QPen(QColor(255, 79, 121, glow_alpha), 3.0))
        p.drawRoundedRect(outer, 14, 14)

        # Inner crisp target highlight border
        p.setBrush(Qt.BrushStyle.NoBrush)
        p.setPen(QPen(QColor(255, 55, 95, 240), 2.5))
        p.drawRoundedRect(tr.adjusted(-2, -2, 2, 2), 10, 10)

        # Frosted dark instruction pill above (or below) the highlighted target
        if self._label:
            font = QFont("Microsoft JhengHei UI", 10, QFont.Weight.DemiBold)
            p.setFont(font)
            fm = p.fontMetrics()
            tw = min(self.width() - 20, fm.horizontalAdvance(self._label) + 28)
            th = 32
            px = max(8, min(self.width() - tw - 8, tr.center().x() - tw // 2))
            py = tr.top() - th - 14
            if py < 6:
                py = min(self.height() - th - 6, tr.bottom() + 14)
            pill = QRect(px, py, tw, th)
            p.setBrush(QColor(22, 22, 26, 232))
            p.setPen(QPen(QColor(255, 79, 121, 210), 1.4))
            p.drawRoundedRect(pill, 16, 16)
            p.setPen(QColor(255, 255, 255, 245))
            p.drawText(pill, Qt.AlignmentFlag.AlignCenter, self._label)
        p.end()


def _create_tray_icon() -> QIcon:
    pix = QPixmap(64, 64)
    pix.fill(Qt.GlobalColor.transparent)
    painter = QPainter(pix)
    painter.setRenderHint(QPainter.RenderHint.Antialiasing)
    painter.setBrush(QColor("#ff6fa5"))
    painter.setPen(Qt.PenStyle.NoPen)
    painter.drawEllipse(6, 6, 52, 52)
    painter.setPen(QColor("#ffffff"))
    font = painter.font()
    font.setBold(True)
    font.setPointSize(28)
    painter.setFont(font)
    painter.drawText(pix.rect(), Qt.AlignmentFlag.AlignCenter, "H")
    painter.end()
    return QIcon(pix)


class HanserDesktopWindow(QMainWindow):
    """
    True per-pixel transparent frameless desktop overlay window.
    Always stays WA_TranslucentBackground so Windows DWM alpha transparency works reliably
    every single time without swapchain glitches:
      - Desktop Mode (F1 / default): 100% transparent backdrop, Bongo-Cat click-through everywhere
        except interactive UI controls (chat input bar / compact toolbar / open settings modal).
      - Normal Window Mode (F1): sleek custom rounded glass frame with draggable titlebar,
        bottom-right resize grip, and full 3D OrbitControls.
    """

    def __init__(self, state: AppState, server_url: str) -> None:
        super().__init__()
        self.state = state
        self.server_url = server_url

        cfg = self.state.config_mgr.config
        self._desktop_mode: bool = bool(cfg.window.desktop_mode)
        self._minimal_mode: bool = bool(cfg.window.minimal_mode)
        self._always_on_top: bool = bool(cfg.window.always_on_top)
        self._ghost_enabled: bool = bool(cfg.ghost.enabled)
        self._borderless_fullscreen: bool = False
        self._pre_fullscreen_geom: Optional[QRect] = None
        self._click_through_active: bool = False
        self._game_mode_active: bool = False
        self._interactive_rects: List[dict] = []
        self._last_cursor_sent = (-9999, -9999)
        self._hotkeys_registered = False
        self._page_loaded = False
        self._is_closing = False

        self.setWindowTitle("Hanser 桌面角色助理")
        self.setWindowIcon(_create_tray_icon())

        # CRITICAL for Windows Qt6 QWebEngineView true desktop transparency:
        # FramelessWindowHint + WA_TranslucentBackground MUST be set from initial creation!
        flags = Qt.WindowType.Window | Qt.WindowType.FramelessWindowHint
        if self._always_on_top or self._desktop_mode:
            flags |= Qt.WindowType.WindowStaysOnTopHint
        self.setWindowFlags(flags)
        self.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.setStyleSheet("background: transparent;")

        # Redirect QtWebEngine persistent storage, HTTP cache, and downloads into local data/webcache/
        # so portable installations (e.g. D:\Hanser桌面助理\) never leave cache files on C:\AppData!
        webcache_root = get_webcache_dir()
        storage_dir = webcache_root / "storage"
        cache_dir = webcache_root / "cache"
        dl_dir = webcache_root / "downloads"
        storage_dir.mkdir(parents=True, exist_ok=True)
        cache_dir.mkdir(parents=True, exist_ok=True)
        dl_dir.mkdir(parents=True, exist_ok=True)

        profile = QWebEngineProfile.defaultProfile()
        profile.setPersistentStoragePath(str(storage_dir))
        profile.setCachePath(str(cache_dir))
        profile.setDownloadPath(str(dl_dir))

        self.webview = QWebEngineView(self)
        self.page = HanserWebPage(self.webview)
        self.page.setBackgroundColor(QColor(0, 0, 0, 0))
        self.webview.setPage(self.page)
        self.webview.setAttribute(Qt.WidgetAttribute.WA_TranslucentBackground, True)
        self.webview.setStyleSheet("background: transparent;")

        ws = self.webview.settings()
        ws.setAttribute(QWebEngineSettings.WebAttribute.WebGLEnabled, True)
        ws.setAttribute(QWebEngineSettings.WebAttribute.Accelerated2dCanvasEnabled, True)
        ws.setAttribute(QWebEngineSettings.WebAttribute.PlaybackRequiresUserGesture, False)
        ws.setAttribute(QWebEngineSettings.WebAttribute.LocalContentCanAccessRemoteUrls, False)

        self.setCentralWidget(self.webview)

        # Debounced geometry save timer (created before resize/move events fire)
        self._geo_timer = QTimer(self)
        self._geo_timer.setSingleShot(True)
        self._geo_timer.setInterval(500)
        self._geo_timer.timeout.connect(self._persist_geometry)

        # Apply saved geometry
        self.resize(cfg.window.width, cfg.window.height)
        self.move(cfg.window.x, cfg.window.y)

        # Thread-safe FastAPI -> Qt bridge
        self.bridge = ThreadBridge()
        self.bridge.toggle_mode_sig.connect(self.set_desktop_mode)
        self.bridge.toggle_ghost_sig.connect(self.set_ghost_mode)
        self.bridge.toggle_minimal_sig.connect(self.set_minimal_mode)
        self.bridge.toggle_fullscreen_sig.connect(self.set_borderless_fullscreen)
        self.bridge.always_on_top_sig.connect(self.set_always_on_top)
        self.bridge.hit_rects_sig.connect(self._set_interactive_rects)
        self.bridge.open_browser_sig.connect(self.open_in_browser)
        self.bridge.start_move_sig.connect(self._start_system_move)
        self.bridge.start_resize_sig.connect(self._start_system_resize)
        self.bridge.minimize_sig.connect(self.showMinimized)
        self.bridge.quit_sig.connect(self.close_completely)
        self.bridge.reload_hotkeys_sig.connect(self._register_hotkeys)
        self._guide_overlay = ControlGuideOverlay()
        self.bridge.show_guide_sig.connect(self._guide_overlay.show_target)
        self.bridge.hide_guide_sig.connect(self._guide_overlay.hide_target)

        # Register hooks on FastAPI state
        self.state.desktop.is_desktop_app = True
        self.state.desktop.toggle_desktop_mode = lambda val=None: self.bridge.toggle_mode_sig.emit(val)
        self.state.desktop.toggle_ghost_mode = lambda val=None: self.bridge.toggle_ghost_sig.emit(val)
        self.state.desktop.toggle_minimal_mode = lambda val=None: self.bridge.toggle_minimal_sig.emit(val)
        self.state.desktop.toggle_fullscreen = lambda val=None: self.bridge.toggle_fullscreen_sig.emit(val)
        self.state.desktop.set_always_on_top = lambda val: self.bridge.always_on_top_sig.emit(val)
        self.state.desktop.update_hit_rects = lambda rects: self.bridge.hit_rects_sig.emit(rects)
        self.state.desktop.open_in_browser = lambda: self.bridge.open_browser_sig.emit()
        self.state.desktop.start_move = lambda: self.bridge.start_move_sig.emit()
        self.state.desktop.start_resize = lambda: self.bridge.start_resize_sig.emit()
        self.state.desktop.minimize_window = lambda: self.bridge.minimize_sig.emit()
        self.state.desktop.quit_app = lambda: self.bridge.quit_sig.emit()
        self.state.desktop.reload_hotkeys = lambda: self.bridge.reload_hotkeys_sig.emit()
        self.state.desktop.show_guide_highlight = (
            lambda x, y, w, h, label: self.bridge.show_guide_sig.emit(int(x), int(y), int(w), int(h), str(label))
        )
        self.state.desktop.hide_guide_highlight = lambda: self.bridge.hide_guide_sig.emit()

        # 60Hz global cursor tracker for Ghost Cutout + selective Bongo-Cat click-through + Ctrl-touch
        self._cursor_timer = QTimer(self)
        self._cursor_timer.setInterval(16)
        self._cursor_timer.timeout.connect(self._poll_cursor_and_hit_test)
        self._cursor_timer.start()

        # 1.5s fullscreen game/app detector for automatic GPU power-saving & idle voice pause
        self._game_timer = QTimer(self)
        self._game_timer.setInterval(1500)
        self._game_timer.timeout.connect(self._poll_fullscreen_game)
        self._game_timer.start()

        # Global hotkeys filter
        self._hotkey_filter = GlobalHotkeyFilter(self._on_global_hotkey)
        QApplication.instance().installNativeEventFilter(self._hotkey_filter)

        self._setup_tray()
        self.webview.loadFinished.connect(lambda ok: setattr(self, "_page_loaded", bool(ok)))
        self.webview.load(QUrl(self.server_url))

        QTimer.singleShot(120, self._register_hotkeys)
        QTimer.singleShot(140, self._sync_topmost_and_click_through)

    def _want_topmost(self) -> bool:
        return bool(self._desktop_mode or self._always_on_top)

    def _enforce_topmost_if_needed(self) -> None:
        if not self.isVisible() or not self._want_topmost():
            return
        hwnd = int(self.winId())
        if hwnd:
            set_window_topmost(hwnd, True)

    def _sync_topmost_and_click_through(self) -> None:
        """
        Enforces strict desktop/normal mode semantics:
          - Desktop Locked Mode (desktop_mode=True): ALWAYS topmost + selective click-through enabled.
          - Normal Window Mode (desktop_mode=False): click-through ALWAYS OFF + respects always_on_top setting.
        """
        hwnd = int(self.winId())
        if not hwnd:
            return
        register_assistant_hwnd(hwnd)
        want_topmost = self._want_topmost()
        set_window_topmost(hwnd, want_topmost)
        if not self._desktop_mode:
            set_window_click_through(hwnd, False)
            self._click_through_active = False

    def changeEvent(self, event) -> None:
        super().changeEvent(event)
        if event is None:
            return
        et = event.type()
        if et in (QEvent.Type.ActivationChange, QEvent.Type.WindowStateChange):
            if self._want_topmost():
                self._enforce_topmost_if_needed()
                QTimer.singleShot(30, self._enforce_topmost_if_needed)

    def _setup_tray(self) -> None:
        self.tray = QSystemTrayIcon(_create_tray_icon(), self)
        self.tray.setToolTip("Hanser 桌面角色助理 (F1穿透 / F2截圖 / F3虛化)")
        menu = QMenu()

        act_show = QAction("顯示／聚焦 Hanser", self)
        act_show.triggered.connect(self._bring_to_front)
        menu.addAction(act_show)

        self._act_mode = QAction("切換桌面穿透／一般視窗 (F1)", self)
        self._act_mode.triggered.connect(lambda: self.set_desktop_mode(None))
        menu.addAction(self._act_mode)

        self._act_vision = QAction("擷取螢幕 AI 分析 (F2)", self)
        self._act_vision.triggered.connect(self._trigger_vision)
        menu.addAction(self._act_vision)

        self._act_ghost = QAction("切換滑鼠虛化挖空 (F3)", self)
        self._act_ghost.triggered.connect(lambda: self.set_ghost_mode(None))
        menu.addAction(self._act_ghost)

        self._act_minimal = QAction("極簡純角色模式／呼出輸入框 (F4)", self)
        self._act_minimal.triggered.connect(lambda: self.set_minimal_mode(None))
        menu.addAction(self._act_minimal)

        self._act_fullscreen = QAction("無邊框全螢幕切換 (F11)", self)
        self._act_fullscreen.triggered.connect(lambda: self.set_borderless_fullscreen(None))
        menu.addAction(self._act_fullscreen)

        menu.addSeparator()
        act_browser = QAction("在瀏覽器開啟介面", self)
        act_browser.triggered.connect(self.open_in_browser)
        menu.addAction(act_browser)

        act_quit = QAction("結束 Hanser 助理", self)
        act_quit.triggered.connect(self.close_completely)
        menu.addAction(act_quit)

        self.tray.setContextMenu(menu)
        self.tray.activated.connect(
            lambda reason: self._bring_to_front()
            if reason == QSystemTrayIcon.ActivationReason.DoubleClick
            else None
        )
        self.tray.show()

    def _bring_to_front(self) -> None:
        self.showNormal()
        self.raise_()
        self.activateWindow()

    def open_in_browser(self) -> None:
        webbrowser.open(self.server_url)

    def _start_system_move(self) -> None:
        # Temporarily ensure click-through is off while dragging
        hwnd = int(self.winId())
        if self._click_through_active:
            set_window_click_through(hwnd, False)
            self._click_through_active = False
        wh = self.windowHandle()
        if wh:
            wh.startSystemMove()

    def _start_system_resize(self) -> None:
        hwnd = int(self.winId())
        if self._click_through_active:
            set_window_click_through(hwnd, False)
            self._click_through_active = False
        wh = self.windowHandle()
        if wh:
            wh.startSystemResize(Qt.Edge.RightEdge | Qt.Edge.BottomEdge)

    def _register_hotkeys(self) -> None:
        hwnd = int(self.winId())
        if not hwnd:
            return
        self._unregister_hotkeys()
        hk = self.state.config_mgr.config.hotkeys
        bindings = [
            (HOTKEY_F1_MODE, hk.toggle_mode, VK_F1, 0),
            (HOTKEY_F2_VISION, hk.vision_capture, VK_F2, 0),
            (HOTKEY_F3_GHOST, hk.toggle_ghost, VK_F3, 0),
            (HOTKEY_F4_MINIMAL, hk.toggle_minimal, VK_F4, 0),
            (HOTKEY_F11_FULLSCREEN, getattr(hk, "toggle_fullscreen", "F11"), VK_F11, 0),
        ]
        failed = []
        for hid, key_str, fallback_vk, fallback_mod in bindings:
            parsed = parse_hotkey_string(key_str)
            if parsed is not None:
                mods, vk = parsed
            elif not (key_str or "").strip():
                continue  # User intentionally disabled this hotkey
            else:
                mods, vk = fallback_mod, fallback_vk
            if not register_global_hotkey(hwnd, hid, vk, mods):
                failed.append(key_str)
        self._hotkeys_registered = True

        # Sync tray labels & tooltip to reflect user's custom hotkeys
        if hasattr(self, "_act_mode"):
            self._act_mode.setText(f"切換桌面穿透／一般視窗 ({hk.toggle_mode or '未設'})")
            self._act_vision.setText(f"擷取螢幕 AI 分析 ({hk.vision_capture or '未設'})")
            self._act_ghost.setText(f"切換滑鼠虛化挖空 ({hk.toggle_ghost or '未設'})")
            self._act_minimal.setText(f"極簡純角色模式／呼出輸入框 ({hk.toggle_minimal or '未設'})")
            if hasattr(self, "_act_fullscreen"):
                fs_hk = getattr(hk, "toggle_fullscreen", "F11") or "未設"
                self._act_fullscreen.setText(f"無邊框全螢幕切換 ({fs_hk})")
            self.tray.setToolTip(
                f"Hanser 桌面角色助理 ({hk.toggle_mode}穿透 / {hk.vision_capture}截圖 / {hk.toggle_ghost}虛化 / {hk.toggle_minimal}極簡 / {getattr(hk, 'toggle_fullscreen', 'F11')}全螢幕)"
            )
        if failed:
            self.state.ws_hub.broadcast_threadsafe(
                "hotkey_warning",
                {"detail": f"部分全域快捷鍵可能已被其他程式佔用：{', '.join(failed)}"},
            )

    def _unregister_hotkeys(self) -> None:
        if not self._hotkeys_registered:
            return
        hwnd = int(self.winId())
        if hwnd:
            unregister_global_hotkey(hwnd, HOTKEY_F1_MODE)
            unregister_global_hotkey(hwnd, HOTKEY_F2_VISION)
            unregister_global_hotkey(hwnd, HOTKEY_F3_GHOST)
            unregister_global_hotkey(hwnd, HOTKEY_F4_MINIMAL)
            unregister_global_hotkey(hwnd, HOTKEY_F11_FULLSCREEN)
        self._hotkeys_registered = False

    def _on_global_hotkey(self, hotkey_id: int) -> None:
        if hotkey_id == HOTKEY_F1_MODE:
            self.set_desktop_mode(None)
        elif hotkey_id == HOTKEY_F2_VISION:
            self._trigger_vision()
        elif hotkey_id == HOTKEY_F3_GHOST:
            self.set_ghost_mode(None)
        elif hotkey_id == HOTKEY_F4_MINIMAL:
            self.set_minimal_mode(None)
        elif hotkey_id == HOTKEY_F11_FULLSCREEN:
            self.set_borderless_fullscreen(None)

    def _trigger_vision(self) -> None:
        self.state.ws_hub.broadcast_threadsafe("hotkey_vision_trigger", {})

    def set_desktop_mode(self, enabled: Optional[bool] = None) -> None:
        target = (not self._desktop_mode) if enabled is None else bool(enabled)
        self._desktop_mode = target
        self.state.config_mgr.update({"window": {"desktop_mode": target}})
        # Leaving Desktop Locked Mode (F1 -> Normal Window) also exits Minimal Mode so UI is always reachable!
        if not target and self._minimal_mode:
            self.set_minimal_mode(False)
        self._sync_topmost_and_click_through()
        self.state.ws_hub.broadcast_threadsafe("desktop_mode_changed", {"desktop_mode": target})

    def set_ghost_mode(self, enabled: Optional[bool] = None) -> None:
        target = (not self._ghost_enabled) if enabled is None else bool(enabled)
        self._ghost_enabled = target
        self.state.config_mgr.update({"ghost": {"enabled": target}})
        # When enabling Ghost mode in Normal Window mode, automatically switch to Desktop Locked
        # Always-on-Top Click-Through Mode so cutout reveals & clicks through to real desktop!
        if target and not self._desktop_mode:
            self.set_desktop_mode(True)
        self.state.ws_hub.broadcast_threadsafe("ghost_mode_changed", {"enabled": target})

    def set_minimal_mode(self, enabled: Optional[bool] = None) -> None:
        """
        Toggles Minimal Pure-Character Mode (F4):
          - ON: ensures transparent desktop mode and hides top bar + chat dock so ONLY Hanser floats on desktop.
          - OFF: summons the floating chat dock & toolbar right back and focuses the chat input!
        """
        target = (not self._minimal_mode) if enabled is None else bool(enabled)
        self._minimal_mode = target
        self.state.config_mgr.update({"window": {"minimal_mode": target}})
        if target and not self._desktop_mode:
            self.set_desktop_mode(True)
        if not target:
            # Summon & activate input box immediately when waking from minimal mode via F4!
            hwnd = int(self.winId())
            set_window_click_through(hwnd, False)
            self._click_through_active = False
            self.raise_()
            self.activateWindow()
        self.state.ws_hub.broadcast_threadsafe(
            "minimal_mode_changed", {"minimal_mode": target, "focus_input": not target}
        )

    def set_borderless_fullscreen(self, enabled: Optional[bool] = None) -> None:
        """
        Toggles crisp borderless fullscreen spanning the active monitor without recreating the HWND
        or breaking WA_TranslucentBackground / topmost semantics.
        """
        target = (not self._borderless_fullscreen) if enabled is None else bool(enabled)
        if target == self._borderless_fullscreen:
            return
        if target:
            self._pre_fullscreen_geom = QRect(self.geometry())
            screen = self.screen() or QApplication.primaryScreen()
            if screen is not None:
                self.setGeometry(screen.geometry())
            self._borderless_fullscreen = True
        else:
            self._borderless_fullscreen = False
            if self._pre_fullscreen_geom is not None and self._pre_fullscreen_geom.isValid():
                self.setGeometry(self._pre_fullscreen_geom)
            else:
                cfg = self.state.config_mgr.config
                self.setGeometry(cfg.window.x, cfg.window.y, cfg.window.width, cfg.window.height)
        self._sync_topmost_and_click_through()
        QTimer.singleShot(40, self._enforce_topmost_if_needed)
        self.state.ws_hub.broadcast_threadsafe(
            "fullscreen_changed", {"fullscreen": self._borderless_fullscreen}
        )

    def _poll_fullscreen_game(self) -> None:
        # Watchdog: ensure WS_EX_TOPMOST never silently drops when other apps take focus
        if self.isVisible() and self._want_topmost():
            hwnd = int(self.winId())
            if hwnd and not is_window_topmost(hwnd):
                set_window_topmost(hwnd, True)

        cfg = self.state.config_mgr.config
        if not cfg.system.game_mode_enabled:
            if self._game_mode_active:
                self._game_mode_active = False
                self.state.ws_hub.broadcast_threadsafe("game_mode_changed", {"active": False})
            return
        active = is_fullscreen_app_active(int(self.winId()))
        if active != self._game_mode_active:
            self._game_mode_active = active
            self.state.ws_hub.broadcast_threadsafe(
                "game_mode_changed",
                {"active": active, "target_fps": cfg.system.game_mode_fps},
            )

    def set_always_on_top(self, enabled: bool) -> None:
        self._always_on_top = bool(enabled)
        self._sync_topmost_and_click_through()

    def _set_interactive_rects(self, rects: List[dict]) -> None:
        self._interactive_rects = rects or []

    def _poll_cursor_and_hit_test(self) -> None:
        if not self.isVisible():
            return
        global_pos = QCursor.pos()
        local_pt = self.webview.mapFromGlobal(global_pos)
        lx, ly = local_pt.x(), local_pt.y()

        # 1. Push global cursor coordinates to WebGL (for Ghost Cutout & gentle head-look tracking!)
        cfg = self.state.config_mgr.config
        need_cursor = self._ghost_enabled or cfg.character.look_at_cursor
        if self._page_loaded and need_cursor and (lx, ly) != self._last_cursor_sent:
            self._last_cursor_sent = (lx, ly)
            self.page.runJavaScript(
                f"window.__hanserUpdateCursor && window.__hanserUpdateCursor({lx}, {ly});"
            )

        # 2. Selective Bongo-Cat mouse pass-through in Desktop Mode:
        #    - Over chat input dock, compact top toolbar, or open modal -> receive clicks normally
        #    - Holding Ctrl while inside window (when touch interaction enabled) -> temporarily allow
        #      clicking Hanser's head/body for pat/tease reactions!
        #    - Everywhere else -> click straight through to desktop!
        if self._desktop_mode:
            over_ui = False
            for r in self._interactive_rects:
                if (
                    r["x"] <= lx <= r["x"] + r["width"]
                    and r["y"] <= ly <= r["y"] + r["height"]
                ):
                    over_ui = True
                    break
            in_bounds = 0 <= lx <= self.width() and 0 <= ly <= self.height()
            ctrl_touch = bool(cfg.character.touch_interaction_enabled and in_bounds and is_ctrl_pressed())
            want_pass_through = not (over_ui or ctrl_touch)
            if want_pass_through != self._click_through_active:
                hwnd = int(self.winId())
                if set_window_click_through(hwnd, want_pass_through):
                    self._click_through_active = want_pass_through
                    if self._want_topmost() and not is_window_topmost(hwnd):
                        set_window_topmost(hwnd, True)

    def moveEvent(self, event) -> None:
        super().moveEvent(event)
        if hasattr(self, "_geo_timer") and not self._borderless_fullscreen:
            self._geo_timer.start()

    def resizeEvent(self, event) -> None:
        super().resizeEvent(event)
        if hasattr(self, "_geo_timer") and not self._borderless_fullscreen:
            self._geo_timer.start()

    def _persist_geometry(self) -> None:
        if self._borderless_fullscreen:
            return
        try:
            g = self.geometry()
            if g.width() >= 300 and g.height() >= 400:
                self.state.config_mgr.update(
                    {"window": {"x": g.x(), "y": g.y(), "width": g.width(), "height": g.height()}}
                )
        except Exception:
            pass

    def _detach_hooks(self) -> None:
        self.state.desktop.is_desktop_app = False
        self.state.desktop.toggle_desktop_mode = None
        self.state.desktop.toggle_ghost_mode = None
        self.state.desktop.toggle_minimal_mode = None
        self.state.desktop.toggle_fullscreen = None
        self.state.desktop.set_always_on_top = None
        self.state.desktop.update_hit_rects = None
        self.state.desktop.open_in_browser = None
        self.state.desktop.start_move = None
        self.state.desktop.start_resize = None
        self.state.desktop.minimize_window = None
        self.state.desktop.quit_app = None
        self.state.desktop.reload_hotkeys = None
        self.state.desktop.show_guide_highlight = None
        self.state.desktop.hide_guide_highlight = None
        if hasattr(self, "_guide_overlay"):
            self._guide_overlay.hide_target()

    def _perform_shutdown_cleanup(self) -> None:
        if self._is_closing:
            return
        self._is_closing = True
        self._detach_hooks()
        try:
            self.state.local_sovits_mgr.stop_service()
        except Exception:
            pass
        self._persist_geometry()
        self._unregister_hotkeys()
        for timer_name in ("_cursor_timer", "_game_timer", "_geo_timer"):
            tmr = getattr(self, timer_name, None)
            if tmr is not None:
                try:
                    tmr.stop()
                except Exception:
                    pass
        try:
            if hasattr(self, "page") and self.page is not None:
                self.page.setAudioMuted(True)
        except Exception:
            pass
        try:
            if hasattr(self, "webview") and self.webview is not None:
                self.webview.stop()
                self.webview.setUrl(QUrl("about:blank"))
                self.webview.close()
        except Exception:
            pass
        try:
            if hasattr(self, "_guide_overlay") and self._guide_overlay is not None:
                self._guide_overlay.hide_target()
                self._guide_overlay.close()
        except Exception:
            pass
        try:
            if hasattr(self, "tray") and self.tray is not None:
                self.tray.hide()
        except Exception:
            pass

    def close_completely(self) -> None:
        self._perform_shutdown_cleanup()
        self.hide()
        self.close()
        app = QApplication.instance()
        if app is not None:
            app.quit()

    def closeEvent(self, event) -> None:
        self._perform_shutdown_cleanup()
        super().closeEvent(event)
        app = QApplication.instance()
        if app is not None:
            app.quit()
