"""Windows Win32 helpers: click-through, topmost, hotkeys (F1-F4), Ctrl polling, fullscreen game detect, and auto-start."""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wintypes
import logging
import sys
from pathlib import Path

logger = logging.getLogger(__name__)

GWL_EXSTYLE = -20
WS_EX_TOPMOST = 0x00000008
WS_EX_LAYERED = 0x00080000
WS_EX_TRANSPARENT = 0x00000020

WM_HOTKEY = 0x0312
MOD_ALT = 0x0001
MOD_CONTROL = 0x0002
MOD_SHIFT = 0x0004
MOD_WIN = 0x0008
MOD_NOREPEAT = 0x4000

HWND_TOPMOST = ctypes.c_void_p(-1)
HWND_NOTOPMOST = ctypes.c_void_p(-2)
SWP_NOSIZE = 0x0001
SWP_NOMOVE = 0x0002
SWP_NOACTIVATE = 0x0010
SWP_NOOWNERZORDER = 0x0200

WDA_NONE = 0x00000000
WDA_EXCLUDEFROMCAPTURE = 0x00000011

_ASSISTANT_HWND: int = 0

VK_CONTROL = 0x11
VK_F1 = 0x70
VK_F2 = 0x71
VK_F3 = 0x72
VK_F4 = 0x73
VK_F11 = 0x7A


def _configure_user32():
    if sys.platform != "win32":
        return None
    u32 = ctypes.WinDLL("user32", use_last_error=True)
    u32.SetWindowPos.argtypes = [
        wintypes.HWND,
        wintypes.HWND,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        ctypes.c_int,
        wintypes.UINT,
    ]
    u32.SetWindowPos.restype = wintypes.BOOL
    u32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
    u32.GetWindowLongW.restype = ctypes.c_long
    u32.SetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int, ctypes.c_long]
    u32.SetWindowLongW.restype = ctypes.c_long
    u32.RegisterHotKey.argtypes = [wintypes.HWND, ctypes.c_int, wintypes.UINT, wintypes.UINT]
    u32.RegisterHotKey.restype = wintypes.BOOL
    u32.UnregisterHotKey.argtypes = [wintypes.HWND, ctypes.c_int]
    u32.UnregisterHotKey.restype = wintypes.BOOL
    u32.GetForegroundWindow.argtypes = []
    u32.GetForegroundWindow.restype = wintypes.HWND
    u32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    u32.GetWindowRect.restype = wintypes.BOOL
    u32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    u32.GetClassNameW.restype = ctypes.c_int
    u32.MonitorFromWindow.argtypes = [wintypes.HWND, wintypes.DWORD]
    u32.MonitorFromWindow.restype = wintypes.HMONITOR
    u32.SetWindowDisplayAffinity.argtypes = [wintypes.HWND, wintypes.DWORD]
    u32.SetWindowDisplayAffinity.restype = wintypes.BOOL
    u32.GetAsyncKeyState.argtypes = [ctypes.c_int]
    u32.GetAsyncKeyState.restype = ctypes.c_short
    return u32


_USER32 = _configure_user32()

_NAMED_VKS = {
    "SPACE": 0x20,
    "TAB": 0x09,
    "ENTER": 0x0D,
    "ESC": 0x1B,
    "ESCAPE": 0x1B,
    "INSERT": 0x2D,
    "DELETE": 0x2E,
    "HOME": 0x24,
    "END": 0x23,
    "PAGEUP": 0x21,
    "PAGEDOWN": 0x22,
    "UP": 0x26,
    "DOWN": 0x28,
    "LEFT": 0x25,
    "RIGHT": 0x27,
    "`": 0xC0,
    "-": 0xBD,
    "=": 0xBB,
    "[": 0xDB,
    "]": 0xDD,
    ";": 0xBA,
    "'": 0xDE,
    ",": 0xBC,
    ".": 0xBE,
    "/": 0xBF,
}
for _i in range(1, 13):
    _NAMED_VKS[f"F{_i}"] = 0x6F + _i


def parse_hotkey_string(hotkey_str: str):
    """
    Parses a human-readable hotkey string such as 'F1', 'Alt+Space', or 'Ctrl+Shift+H'
    into (win32_modifiers, virtual_key_code), or None if empty/invalid.
    """
    raw = (hotkey_str or "").strip()
    if not raw:
        return None
    parts = [p.strip() for p in raw.split("+") if p.strip()]
    if not parts:
        return None
    mods = 0
    vk = None
    for part in parts:
        u = part.upper()
        if u in ("CTRL", "CONTROL"):
            mods |= MOD_CONTROL
        elif u == "ALT":
            mods |= MOD_ALT
        elif u == "SHIFT":
            mods |= MOD_SHIFT
        elif u in ("WIN", "META", "SUPER"):
            mods |= MOD_WIN
        elif u in _NAMED_VKS:
            vk = _NAMED_VKS[u]
        elif len(u) == 1 and ("A" <= u <= "Z" or "0" <= u <= "9"):
            vk = ord(u)
        else:
            return None
    if vk is None:
        return None
    return mods, vk

MONITOR_DEFAULTTONEAREST = 2
AUTOSTART_REG_PATH = r"Software\Microsoft\Windows\CurrentVersion\Run"
AUTOSTART_VALUE_NAME = "HanserDesktopAssistant"


class _MONITORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("rcMonitor", wintypes.RECT),
        ("rcWork", wintypes.RECT),
        ("dwFlags", wintypes.DWORD),
    ]


def register_assistant_hwnd(hwnd: int) -> None:
    """Registers the desktop assistant main HWND so screen captures can exclude it cleanly."""
    global _ASSISTANT_HWND
    _ASSISTANT_HWND = int(hwnd or 0)


def get_assistant_hwnd() -> int:
    return _ASSISTANT_HWND


def set_window_exclude_from_capture(hwnd: int, exclude: bool) -> bool:
    """
    Uses Windows 10 (2004+) / Windows 11 SetWindowDisplayAffinity(WDA_EXCLUDEFROMCAPTURE)
    so our own assistant window is invisible to screen capture without flickering on screen.
    """
    if sys.platform != "win32" or not hwnd:
        return False
    try:
        flag = WDA_EXCLUDEFROMCAPTURE if exclude else WDA_NONE
        res = ctypes.windll.user32.SetWindowDisplayAffinity(wintypes.HWND(hwnd), wintypes.DWORD(flag))
        return bool(res)
    except Exception as exc:
        logger.debug("set_window_exclude_from_capture failed: %s", exc)
        return False


def is_window_topmost(hwnd: int) -> bool:
    """Checks whether the Win32 WS_EX_TOPMOST extended style flag is currently active."""
    if sys.platform != "win32" or not hwnd or _USER32 is None:
        return False
    try:
        style = _USER32.GetWindowLongW(wintypes.HWND(hwnd), GWL_EXSTYLE)
        return bool(style & WS_EX_TOPMOST)
    except Exception:
        return False


def set_window_topmost(hwnd: int, topmost: bool) -> bool:
    """Instant, flicker-free 64-bit-safe Win32 always-on-top toggle without recreating the HWND."""
    if sys.platform != "win32" or not hwnd or _USER32 is None:
        return False
    try:
        z_order = HWND_TOPMOST if topmost else HWND_NOTOPMOST
        ok = bool(
            _USER32.SetWindowPos(
                wintypes.HWND(hwnd),
                z_order,
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_NOOWNERZORDER,
            )
        )
        if not ok:
            logger.debug("set_window_topmost SetWindowPos returned False (err=%s)", ctypes.get_last_error())
        return ok
    except Exception as exc:
        logger.debug("set_window_topmost failed: %s", exc)
        return False


def set_window_click_through(hwnd: int, enable: bool) -> bool:
    """Toggles WS_EX_TRANSPARENT on a Windows HWND so mouse events pass through to desktop apps."""
    if sys.platform != "win32" or not hwnd or _USER32 is None:
        return False
    try:
        h = wintypes.HWND(hwnd)
        style = _USER32.GetWindowLongW(h, GWL_EXSTYLE)
        if enable:
            new_style = style | WS_EX_LAYERED | WS_EX_TRANSPARENT
        else:
            new_style = (style | WS_EX_LAYERED) & ~WS_EX_TRANSPARENT
        if new_style != style:
            _USER32.SetWindowLongW(h, GWL_EXSTYLE, new_style)
        return True
    except Exception as exc:
        logger.debug("set_window_click_through failed: %s", exc)
        return False


def is_ctrl_pressed() -> bool:
    """Returns True if either Left or Right Ctrl key is currently held down."""
    if sys.platform != "win32" or _USER32 is None:
        return False
    try:
        return bool(_USER32.GetAsyncKeyState(VK_CONTROL) & 0x8000)
    except Exception:
        return False


def is_fullscreen_app_active(own_hwnd: int = 0) -> bool:
    """
    Detects whether another Windows application (e.g. fullscreen game or fullscreen video)
    is currently occupying the entire monitor in the foreground.
    Excludes Windows Desktop Shell (Progman / WorkerW / Shell_TrayWnd) and our own HWND.
    """
    if sys.platform != "win32":
        return False
    try:
        user32 = ctypes.windll.user32
        fg = user32.GetForegroundWindow()
        if not fg or fg == own_hwnd:
            return False

        # Ignore Windows desktop / taskbar shell windows
        cls_buf = ctypes.create_unicode_buffer(64)
        user32.GetClassNameW(fg, cls_buf, 64)
        if cls_buf.value in ("Progman", "WorkerW", "Shell_TrayWnd", "Shell_SecondaryTrayWnd"):
            return False

        rect = wintypes.RECT()
        if not user32.GetWindowRect(fg, ctypes.byref(rect)):
            return False

        mon = user32.MonitorFromWindow(fg, MONITOR_DEFAULTTONEAREST)
        if not mon:
            return False
        mi = _MONITORINFO()
        mi.cbSize = ctypes.sizeof(_MONITORINFO)
        if not user32.GetMonitorInfoW(mon, ctypes.byref(mi)):
            return False

        mw = mi.rcMonitor.right - mi.rcMonitor.left
        mh = mi.rcMonitor.bottom - mi.rcMonitor.top
        if mw <= 0 or mh <= 0:
            return False

        ww = rect.right - rect.left
        wh = rect.bottom - rect.top
        # Window covers at least 98% of the monitor width & height (true fullscreen / borderless fullscreen)
        return (
            rect.left <= mi.rcMonitor.left + 2
            and rect.top <= mi.rcMonitor.top + 2
            and ww >= mw - 4
            and wh >= mh - 4
        )
    except Exception:
        return False


def get_autostart_enabled() -> bool:
    """Checks HKCU Run registry key for Hanser Desktop Assistant auto-start."""
    if sys.platform != "win32":
        return False
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, AUTOSTART_REG_PATH, 0, winreg.KEY_READ) as key:
            val, _ = winreg.QueryValueEx(key, AUTOSTART_VALUE_NAME)
            return bool(str(val).strip())
    except OSError:
        return False


def set_autostart_enabled(enable: bool, assets_root: Path) -> bool:
    """Enables or disables Windows current-user login auto-start (no admin privileges needed)."""
    if sys.platform != "win32":
        return False
    try:
        import winreg

        with winreg.OpenKey(
            winreg.HKEY_CURRENT_USER, AUTOSTART_REG_PATH, 0, winreg.KEY_SET_VALUE
        ) as key:
            if enable:
                root_launcher = assets_root / "Hanser桌面助理.exe"
                dist_exe = assets_root / "dist" / "HanserAssistant" / "HanserAssistant.exe"
                if root_launcher.is_file():
                    cmd = f'"{root_launcher}"'
                elif dist_exe.is_file():
                    cmd = f'"{dist_exe}"'
                elif getattr(sys, "frozen", False):
                    cmd = f'"{sys.executable}"'
                else:
                    pythonw = Path(sys.executable).with_name("pythonw.exe")
                    py = pythonw if pythonw.is_file() else Path(sys.executable)
                    cmd = f'"{py}" -m app.main'
                winreg.SetValueEx(key, AUTOSTART_VALUE_NAME, 0, winreg.REG_SZ, cmd)
            else:
                try:
                    winreg.DeleteValue(key, AUTOSTART_VALUE_NAME)
                except FileNotFoundError:
                    pass
        return True
    except Exception as exc:
        logger.warning("Failed to update Windows auto-start registry: %s", exc)
        return False


def register_global_hotkey(hwnd: int, hotkey_id: int, vk_code: int, modifiers: int = 0) -> bool:
    """Registers a Windows global hotkey without requiring administrator privileges."""
    if sys.platform != "win32" or not hwnd or _USER32 is None:
        return False
    try:
        ok = bool(_USER32.RegisterHotKey(wintypes.HWND(hwnd), hotkey_id, modifiers | MOD_NOREPEAT, vk_code))
        if not ok:
            logger.warning("RegisterHotKey failed for id=%d vk=0x%X (may already be in use)", hotkey_id, vk_code)
        return ok
    except Exception as exc:
        logger.warning("RegisterHotKey exception: %s", exc)
        return False


def unregister_global_hotkey(hwnd: int, hotkey_id: int) -> None:
    if sys.platform != "win32" or not hwnd or _USER32 is None:
        return
    try:
        _USER32.UnregisterHotKey(wintypes.HWND(hwnd), hotkey_id)
    except Exception:
        pass
