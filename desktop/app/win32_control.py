"""Windows native computer control (Route 2 Full Feature Suite):
1. Pure-ctypes Win32 SendInput for mouse & keyboard (tagged with OUR_TAG in dwExtraInfo)
2. Low-level WH_KEYBOARD_LL + WH_MOUSE_LL emergency stop monitor (Esc or real human takeover)
3. Windows UI Automation (UIAutomationCore.dll via lightweight comtypes):
   - Foreground interactive element tree across multi-monitor virtual desktop
   - Background zero-cursor-movement invocation (InvokePattern / TogglePattern / SelectionItemPattern / ValuePattern.SetValue)
   - Foreground focus guard during typing + post-typing UIA read-back verification
4. Side-by-side visible password-manager window detection via EnumWindows (for screenshot black-out redaction)
5. Multi-monitor enumeration via EnumDisplayMonitors
"""
from __future__ import annotations

import ctypes
import ctypes.wintypes as wintypes
import logging
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Tuple

from app.paths import get_data_dir
from app.win32_helper import get_assistant_hwnd, is_fullscreen_app_active

logger = logging.getLogger(__name__)

# Unique dwExtraInfo tag ("HANS") so our low-level hook distinguishes AI input from real user input
OUR_TAG = 0x48414E53

INPUT_MOUSE = 0
INPUT_KEYBOARD = 1

MOUSEEVENTF_MOVE = 0x0001
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
MOUSEEVENTF_RIGHTDOWN = 0x0008
MOUSEEVENTF_RIGHTUP = 0x0010
MOUSEEVENTF_MIDDLEDOWN = 0x0020
MOUSEEVENTF_MIDDLEUP = 0x0040
MOUSEEVENTF_XDOWN = 0x0080
MOUSEEVENTF_XUP = 0x0100
MOUSEEVENTF_WHEEL = 0x0800
MOUSEEVENTF_HWHEEL = 0x1000
MOUSEEVENTF_VIRTUALDESK = 0x4000
MOUSEEVENTF_ABSOLUTE = 0x8000

XBUTTON1 = 0x0001  # Mouse side button 1 (Browser / Explorer Back / 上一頁)
XBUTTON2 = 0x0002  # Mouse side button 2 (Browser / Explorer Forward / 下一頁)

KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002
KEYEVENTF_UNICODE = 0x0004

WHEEL_DELTA = 120

SM_XVIRTUALSCREEN = 76
SM_YVIRTUALSCREEN = 77
SM_CXVIRTUALSCREEN = 78
SM_CYVIRTUALSCREEN = 79

WH_KEYBOARD_LL = 13
WH_MOUSE_LL = 14
WM_QUIT = 0x0012
WM_KEYDOWN = 0x0100
WM_SYSKEYDOWN = 0x0104
WM_MOUSEMOVE = 0x0200
WM_LBUTTONDOWN = 0x0201
WM_RBUTTONDOWN = 0x0204
WM_MBUTTONDOWN = 0x0207

# Windows UI Automation Control Pattern IDs
UIA_INVOKE_PATTERN_ID = 10000
UIA_VALUE_PATTERN_ID = 10002
UIA_SELECTION_ITEM_PATTERN_ID = 10010
UIA_TEXT_PATTERN_ID = 10014
UIA_TOGGLE_PATTERN_ID = 10015

ULONG_PTR = ctypes.c_size_t
LRESULT = ctypes.c_ssize_t

# Known password manager process/window hints that must be redacted and never clicked
PASSWORD_MANAGER_HINTS = (
    "1password",
    "bitwarden",
    "keepass",
    "lastpass",
    "dashlane",
    "enpass",
    "nordpass",
    "proton pass",
    "credential manager",
    "password manager",
    "google password manager",
    "認證管理員",
    "凭据管理器",
    "密碼管理員",
    "密码管理器",
    "密碼管理",
    "密码管理",
)

# Major global & Chinese kernel/user-mode anti-cheat engines + protected online game executables
ANTICHEAT_PROCESS_CATALOG: Dict[str, str] = {
    # Riot Vanguard (Valorant / League of Legends)
    "vgc.exe": "Riot Vanguard 反作弊服務",
    "vgtray.exe": "Riot Vanguard 系統常駐",
    "valorant.exe": "Valorant (Vanguard)",
    "valorant-win64-shipping.exe": "Valorant (Vanguard)",
    "league of legends.exe": "League of Legends (Vanguard)",
    # Tencent ACE / Anti-Cheat Expert / TenProtect (Delta Force, Wuthering Waves, CF, DNF, etc.)
    "sguard64.exe": "騰訊 ACE 反作弊 (SGuard64)",
    "sguard32.exe": "騰訊 ACE 反作弊 (SGuard32)",
    "sguardsvc64.exe": "騰訊 ACE 反作弊服務 (AntiCheatExpert)",
    "sguardsvc32.exe": "騰訊 ACE 反作弊服務 (AntiCheatExpert)",
    "sguardupdate64.exe": "騰訊 ACE 更新進程",
    "anticheatexpert.exe": "騰訊 ACE (AntiCheatExpert)",
    "tphelper.exe": "騰訊 TenProtect (TP)",
    "tesSafe.exe".lower(): "騰訊 TenProtect (TesSafe)",
    "deltaforceclient-win64-shipping.exe": "三角洲行動 (騰訊 ACE)",
    "client-win64-shipping.exe": "鳴潮 / Unreal 線上遊戲 (ACE)",
    "crossfire.exe": "穿越火線 CF (騰訊 ACE)",
    "dnf.exe": "地下城與勇士 DNF (騰訊 ACE)",
    # Easy Anti-Cheat (Apex Legends, Fortnite, Rust, Dead by Daylight, Elden Ring, etc.)
    "easyanticheat.exe": "Easy Anti-Cheat (EAC)",
    "easyanticheat_eos.exe": "Easy Anti-Cheat EOS",
    "r5apex.exe": "Apex Legends (EAC)",
    "r5apex_dx12.exe": "Apex Legends DX12 (EAC)",
    "fortniteclient-win64-shipping.exe": "Fortnite (EAC)",
    "rustclient.exe": "Rust (EAC)",
    "deadbydaylight-win64-shipping.exe": "Dead by Daylight (EAC)",
    # BattlEye (PUBG, Rainbow Six Siege, Tarkov, DayZ, ARK)
    "beservice.exe": "BattlEye 反作弊服務",
    "bedaisy.exe": "BattlEye 驅動守護",
    "tslgame.exe": "PUBG (BattlEye / ACE)",
    "rainbowsix.exe": "Rainbow Six Siege (BattlEye)",
    "rainbowsix_be.exe": "Rainbow Six Siege (BattlEye)",
    "escapefromtarkov.exe": "Escape from Tarkov (BattlEye)",
    # EA AntiCheat / Javelin (Battlefield, EA Sports FC)
    "eaanticheat.gameservice.exe": "EA AntiCheat 服務",
    "eaanticheat.gameservicelauncher.exe": "EA AntiCheat 啟動器",
    "bf2042.exe": "Battlefield 2042 (EA AntiCheat)",
    "fc25.exe": "EA Sports FC 25 (EA AntiCheat)",
    "fc26.exe": "EA Sports FC 26 (EA AntiCheat)",
    # HoYoverse / miHoYo (HoYoKProtect / mhyprot)
    "yuanshen.exe": "原神 (HoYoKProtect)",
    "genshinimpact.exe": "Genshin Impact (HoYoKProtect)",
    "starrail.exe": "崩壞：星穹鐵道 (HoYoKProtect)",
    "zenlesszonezero.exe": "絕區零 (HoYoKProtect)",
    # NetEase Anti-Cheat / NEAC / Yidun (Naraka, Marvel Rivals, Once Human, FragPunk)
    "neacclient.exe": "網易 NEAC 反作弊",
    "neacsafe.exe": "網易 NEAC 安全守護",
    "narakabladepoint.exe": "永劫無間 (NEAC / ACE)",
    "marvel-win64-shipping.exe": "Marvel Rivals (NEAC)",
    # FACEIT / Valve VAC / Activision Ricochet / Blizzard / Korean Anti-Cheats
    "faceitservice.exe": "FACEIT 反作弊服務",
    "faceitclient.exe": "FACEIT 反作弊客戶端",
    "cs2.exe": "Counter-Strike 2 (VAC / FACEIT)",
    "overwatch.exe": "Overwatch 2 (Blizzard Defense Matrix)",
    "cod.exe": "Call of Duty (Ricochet Anti-Cheat)",
    "gamemon.des": "nProtect GameGuard",
    "gamemon64.des": "nProtect GameGuard 64",
    "gamemon.exe": "nProtect GameGuard",
    "xigncode.exe": "XIGNCODE3 反作弊",
    "xdva.exe": "XIGNCODE3 模組",
    "blackcipher.aes": "Nexon BlackCipher 反作弊",
    "blackcipher64.aes": "Nexon BlackCipher64 反作弊",
    "pnkbstra.exe": "PunkBuster A",
    "pnkbstrb.exe": "PunkBuster B",
    "blackdesert64.exe": "黑色沙漠 (XIGNCODE3 / EAC)",
    "lostark.exe": "Lost Ark (EAC)",
    "zksvc.exe": "反作弊防護服務 (zksvc)",
}

ANTICHEAT_PREFIX_RULES: Tuple[Tuple[str, str], ...] = (
    ("easyanticheat", "Easy Anti-Cheat (EAC)"),
    ("sguard", "騰訊 ACE 反作弊 (SGuard)"),
    ("eaanticheat", "EA AntiCheat"),
    ("anticheatexpert", "騰訊 ACE (AntiCheatExpert)"),
    ("blackcipher", "Nexon BlackCipher 反作弊"),
    ("gamemon", "nProtect GameGuard"),
    ("neacsafe", "網易 NEAC 反作弊"),
    ("xigncode", "XIGNCODE3 反作弊"),
)

TH32CS_SNAPPROCESS = 0x00000002
INVALID_HANDLE_VALUE = ctypes.c_void_p(-1).value


class PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wintypes.DWORD),
        ("cntUsage", wintypes.DWORD),
        ("th32ProcessID", wintypes.DWORD),
        ("th32DefaultHeapID", ULONG_PTR),
        ("th32ModuleID", wintypes.DWORD),
        ("cntThreads", wintypes.DWORD),
        ("th32ParentProcessID", wintypes.DWORD),
        ("pcPriClassBase", wintypes.LONG),
        ("dwFlags", wintypes.DWORD),
        ("szExeFile", wintypes.WCHAR * 260),
    ]


# Common app & popular game aliases for open_app and 0.1s Instant Router
APP_ALIASES: Dict[str, str] = {
    # Windows built-in & utilities
    "notepad": "notepad.exe",
    "記事本": "notepad.exe",
    "记事本": "notepad.exe",
    "calc": "calc.exe",
    "calculator": "calc.exe",
    "計算機": "calc.exe",
    "计算器": "calc.exe",
    "小算盤": "calc.exe",
    "paint": "mspaint.exe",
    "小畫家": "mspaint.exe",
    "画图": "mspaint.exe",
    "explorer": "explorer.exe",
    "檔案總管": "explorer.exe",
    "文件资源管理器": "explorer.exe",
    "資料夾": "explorer.exe",
    "settings": "ms-settings:",
    "系統設定": "ms-settings:",
    "系统设置": "ms-settings:",
    "設定": "ms-settings:",
    "设置": "ms-settings:",
    "store": "ms-windows-store:",
    "微軟商店": "ms-windows-store:",
    "微软商店": "ms-windows-store:",
    "taskmgr": "taskmgr.exe",
    "工作管理員": "taskmgr.exe",
    "任务管理器": "taskmgr.exe",
    "snippingtool": "snippingtool.exe",
    "剪取工具": "snippingtool.exe",
    "截图工具": "snippingtool.exe",
    # Browsers
    "edge": "msedge",
    "microsoft edge": "msedge",
    "chrome": "chrome",
    "google chrome": "chrome",
    "谷歌瀏覽器": "chrome",
    "谷歌浏览器": "chrome",
    "firefox": "firefox",
    "火狐": "firefox",
    "brave": "brave",
    "瀏覽器": "msedge",
    "浏览器": "msedge",
    # Social & Chat
    "discord": "discord",
    "dc": "discord",
    "line": "line",
    "賴": "line",
    "wechat": "wechat",
    "微信": "wechat",
    "qq": "qq",
    "telegram": "telegram",
    "tg": "telegram",
    "teams": "ms-teams:",
    "slack": "slack",
    "zoom": "zoom",
    # Microsoft Office & Productivity
    "word": "winword.exe",
    "microsoft word": "winword.exe",
    "excel": "excel.exe",
    "microsoft excel": "excel.exe",
    "ppt": "powerpnt.exe",
    "powerpoint": "powerpnt.exe",
    "microsoft powerpoint": "powerpnt.exe",
    "outlook": "outlook.exe",
    "onenote": "onenote.exe",
    "notion": "notion",
    "obsidian": "obsidian",
    "vscode": "code",
    "vs code": "code",
    "visual studio code": "code",
    # Adobe Creative Suite & Media / Creator Tools
    "adobe": "Adobe Creative Cloud",
    "creative cloud": "Adobe Creative Cloud",
    "photoshop": "photoshop.exe",
    "ps": "photoshop.exe",
    "adobe photoshop": "photoshop.exe",
    "premiere": "Adobe Premiere Pro",
    "pr": "Adobe Premiere Pro",
    "premiere pro": "Adobe Premiere Pro",
    "after effects": "Adobe After Effects",
    "ae": "Adobe After Effects",
    "illustrator": "illustrator.exe",
    "ai軟體": "illustrator.exe",
    "adobe illustrator": "illustrator.exe",
    "lightroom": "Adobe Lightroom",
    "acrobat": "acrobat.exe",
    "obs": "OBS Studio",
    "obs studio": "OBS Studio",
    "blender": "blender",
    "剪映": "JianyingPro",
    "capcut": "CapCut",
    "spotify": "spotify:",
    "potplayer": "PotPlayerMini64.exe",
    "vlc": "vlc.exe",
    "網易雲音樂": "cloudmusic",
    "网易云音乐": "cloudmusic",
    "qq音樂": "QQMusic",
    "qq音乐": "QQMusic",
    "steam": "steam://open/main",
    "epic": "com.epicgames.launcher://",
    "epic games": "com.epicgames.launcher://",
    "battle.net": "Battle.net",
    "戰網": "Battle.net",
    "战网": "Battle.net",
    "ea": "EA",
    "ubisoft": "Ubisoft Connect",
    "wegame": "WeGame",
    "riot": "Riot Client",
    "riot client": "Riot Client",
    # Popular Games (Start Menu / Launcher / Steam protocol)
    "hoyoplay": "HoYoPlay",
    "米哈遊啟動器": "HoYoPlay",
    "米哈游启动器": "HoYoPlay",
    "原神": "HoYoPlay",
    "genshin": "HoYoPlay",
    "genshin impact": "HoYoPlay",
    "星穹鐵道": "HoYoPlay",
    "崩壞星穹鐵道": "HoYoPlay",
    "崩坏星穹铁道": "HoYoPlay",
    "星鐵": "HoYoPlay",
    "星铁": "HoYoPlay",
    "star rail": "HoYoPlay",
    "絕區零": "HoYoPlay",
    "绝区零": "HoYoPlay",
    "zzz": "HoYoPlay",
    "鳴潮": "Wuthering Waves",
    "鸣潮": "Wuthering Waves",
    "wuthering waves": "Wuthering Waves",
    "lol": "League of Legends",
    "英雄聯盟": "League of Legends",
    "英雄联盟": "League of Legends",
    "league of legends": "League of Legends",
    "valorant": "VALORANT",
    "特戰英豪": "VALORANT",
    "無畏契約": "VALORANT",
    "无畏契约": "VALORANT",
    "apex": "steam://rungameid/1172470",
    "apex legends": "steam://rungameid/1172470",
    "cs2": "steam://rungameid/730",
    "csgo": "steam://rungameid/730",
    "pubg": "steam://rungameid/578080",
    "絕地求生": "steam://rungameid/578080",
    "绝地求生": "steam://rungameid/578080",
    "dota2": "steam://rungameid/570",
    "dota 2": "steam://rungameid/570",
    "艾爾登法環": "steam://rungameid/1245620",
    "艾尔登法环": "steam://rungameid/1245620",
    "elden ring": "steam://rungameid/1245620",
    "魔物獵人荒野": "steam://rungameid/2246340",
    "怪物猎人荒野": "steam://rungameid/2246340",
    "永劫無間": "steam://rungameid/1203220",
    "永劫无间": "steam://rungameid/1203220",
    "minecraft": "Minecraft Launcher",
    "麥塊": "Minecraft Launcher",
    "我的世界": "Minecraft Launcher",
    "wallpaper engine": "steam://rungameid/431960",
    "小紅車": "steam://rungameid/431960",
}

# Destructive / high-risk shell command patterns (ALWAYS require user confirmation!)
DANGEROUS_SHELL_PATTERNS: Tuple[Tuple[re.Pattern, str], ...] = (
    (re.compile(r"(?:^|[\s;&|])(?:del|erase|rd|rmdir)\b", re.IGNORECASE), "CMD 檔案／資料夾刪除指令"),
    (re.compile(r"\b(?:remove-item|ri|rm|clear-content|clc)\b", re.IGNORECASE), "PowerShell 刪除／清空指令"),
    (re.compile(r"\b(?:format(?:\.com)?|diskpart|bcdedit|cipher\s+/w)\b", re.IGNORECASE), "磁碟格式化／開機分割區指令"),
    (re.compile(r"\b(?:shutdown|stop-computer|restart-computer)\b", re.IGNORECASE), "關機／重新啟動指令"),
    (re.compile(r"\b(?:reg\s+(?:delete|add)|remove-itemproperty|set-itemproperty.*hk(?:lm|cu))\b", re.IGNORECASE), "登錄檔修改／刪除指令"),
    (re.compile(r"\b(?:taskkill|stop-process|sc\s+(?:delete|stop)|net\s+user|icacls|takeown|schtasks)\b", re.IGNORECASE), "系統進程／權限／排程變更指令"),
    (re.compile(r"\b(?:invoke-expression|iex)\b|\|\s*(?:iex|powershell|cmd)\b", re.IGNORECASE), "遠端腳本動態執行指令"),
)

VK_MAP: Dict[str, int] = {
    "backspace": 0x08,
    "tab": 0x09,
    "enter": 0x0D,
    "return": 0x0D,
    "shift": 0x10,
    "lshift": 0xA0,
    "rshift": 0xA1,
    "ctrl": 0x11,
    "control": 0x11,
    "lctrl": 0xA2,
    "rctrl": 0xA3,
    "alt": 0x12,
    "menu": 0x12,
    "lalt": 0xA4,
    "ralt": 0xA5,
    "pause": 0x13,
    "capslock": 0x14,
    "esc": 0x1B,
    "escape": 0x1B,
    "space": 0x20,
    "pageup": 0x21,
    "pgup": 0x21,
    "pagedown": 0x22,
    "pgdn": 0x22,
    "end": 0x23,
    "home": 0x24,
    "left": 0x25,
    "up": 0x26,
    "right": 0x27,
    "down": 0x28,
    "printscreen": 0x2C,
    "insert": 0x2D,
    "delete": 0x2E,
    "del": 0x2E,
    "win": 0x5B,
    "lwin": 0x5B,
    "rwin": 0x5C,
    "meta": 0x5B,
    "super": 0x5B,
    "cmd": 0x5B,
    "apps": 0x5D,
    "volume_mute": 0xAD,
    "volume_down": 0xAE,
    "volume_up": 0xAF,
    "media_next": 0xB0,
    "media_prev": 0xB1,
    "media_stop": 0xB2,
    "media_play_pause": 0xB3,
    ";": 0xBA,
    "=": 0xBB,
    ",": 0xBC,
    "-": 0xBD,
    ".": 0xBE,
    "/": 0xBF,
    "`": 0xC0,
    "[": 0xDB,
    "\\": 0xDC,
    "]": 0xDD,
    "'": 0xDE,
}
for _c in "abcdefghijklmnopqrstuvwxyz":
    VK_MAP[_c] = ord(_c.upper())
for _c in "0123456789":
    VK_MAP[_c] = ord(_c)
for _i in range(1, 13):
    VK_MAP[f"f{_i}"] = 0x6F + _i

EXTENDED_VKS = {
    0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28,
    0x2D, 0x2E, 0x5B, 0x5C, 0x5D, 0xA3, 0xA5,
}

UIA_INTERACTIVE_CONTROL_TYPES = {
    50000: "Button",
    50002: "CheckBox",
    50003: "ComboBox",
    50004: "Edit",
    50005: "Hyperlink",
    50007: "ListItem",
    50008: "List",
    50009: "Menu",
    50011: "MenuItem",
    50013: "RadioButton",
    50015: "Slider",
    50016: "Spinner",
    50018: "Tab",
    50019: "TabItem",
    50020: "Text",
    50021: "ToolBar",
    50024: "TreeItem",
    50029: "DataItem",
    50030: "Document",
    50031: "SplitButton",
    50032: "Window",
    50033: "Pane",
}


class MOUSEINPUT(ctypes.Structure):
    _fields_ = [
        ("dx", wintypes.LONG),
        ("dy", wintypes.LONG),
        ("mouseData", wintypes.DWORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ULONG_PTR),
    ]


class KEYBDINPUT(ctypes.Structure):
    _fields_ = [
        ("wVk", wintypes.WORD),
        ("wScan", wintypes.WORD),
        ("dwFlags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ULONG_PTR),
    ]


class HARDWAREINPUT(ctypes.Structure):
    _fields_ = [
        ("uMsg", wintypes.DWORD),
        ("wParamL", wintypes.WORD),
        ("wParamH", wintypes.WORD),
    ]


class _INPUTUNION(ctypes.Union):
    _fields_ = [("mi", MOUSEINPUT), ("ki", KEYBDINPUT), ("hi", HARDWAREINPUT)]


class INPUT(ctypes.Structure):
    _anonymous_ = ("u",)
    _fields_ = [("type", wintypes.DWORD), ("u", _INPUTUNION)]


class KBDLLHOOKSTRUCT(ctypes.Structure):
    _fields_ = [
        ("vkCode", wintypes.DWORD),
        ("scanCode", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ULONG_PTR),
    ]


class MSLLHOOKSTRUCT(ctypes.Structure):
    _fields_ = [
        ("pt", wintypes.POINT),
        ("mouseData", wintypes.DWORD),
        ("flags", wintypes.DWORD),
        ("time", wintypes.DWORD),
        ("dwExtraInfo", ULONG_PTR),
    ]


class MONITORINFO(ctypes.Structure):
    _fields_ = [
        ("cbSize", wintypes.DWORD),
        ("rcMonitor", wintypes.RECT),
        ("rcWork", wintypes.RECT),
        ("dwFlags", wintypes.DWORD),
    ]


HOOKPROC = ctypes.WINFUNCTYPE(LRESULT, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM)
ENUMWINDOWSPROC = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
MONITORENUMPROC = ctypes.WINFUNCTYPE(
    wintypes.BOOL, wintypes.HMONITOR, wintypes.HDC, ctypes.POINTER(wintypes.RECT), wintypes.LPARAM
)


def _init_user32():
    if sys.platform != "win32":
        return None
    u32 = ctypes.WinDLL("user32", use_last_error=True)
    # Guarantee Per-Monitor DPI Awareness v2 so GetSystemMetrics, UIA rects, ImageGrab, and SendInput are 1:1 physical pixels
    try:
        u32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
    except Exception:
        try:
            ctypes.windll.shcore.SetProcessDpiAwareness(2)
        except Exception:
            try:
                u32.SetProcessDPIAware()
            except Exception:
                pass
    u32.SendInput.argtypes = [wintypes.UINT, ctypes.POINTER(INPUT), ctypes.c_int]
    u32.SendInput.restype = wintypes.UINT
    u32.GetSystemMetrics.argtypes = [ctypes.c_int]
    u32.GetSystemMetrics.restype = ctypes.c_int
    u32.GetForegroundWindow.argtypes = []
    u32.GetForegroundWindow.restype = wintypes.HWND
    u32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    u32.GetWindowTextLengthW.restype = ctypes.c_int
    u32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    u32.GetWindowTextW.restype = ctypes.c_int
    u32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    u32.GetWindowRect.restype = wintypes.BOOL
    u32.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
    u32.GetWindowLongW.restype = ctypes.c_long
    u32.IsWindowVisible.argtypes = [wintypes.HWND]
    u32.IsWindowVisible.restype = wintypes.BOOL
    u32.IsIconic.argtypes = [wintypes.HWND]
    u32.IsIconic.restype = wintypes.BOOL
    u32.EnumWindows.argtypes = [ENUMWINDOWSPROC, wintypes.LPARAM]
    u32.EnumWindows.restype = wintypes.BOOL
    u32.EnumDisplayMonitors.argtypes = [wintypes.HDC, ctypes.POINTER(wintypes.RECT), MONITORENUMPROC, wintypes.LPARAM]
    u32.EnumDisplayMonitors.restype = wintypes.BOOL
    u32.GetMonitorInfoW.argtypes = [wintypes.HMONITOR, ctypes.POINTER(MONITORINFO)]
    u32.GetMonitorInfoW.restype = wintypes.BOOL
    u32.WindowFromPoint.argtypes = [wintypes.POINT]
    u32.WindowFromPoint.restype = wintypes.HWND
    u32.GetAncestor.argtypes = [wintypes.HWND, wintypes.UINT]
    u32.GetAncestor.restype = wintypes.HWND
    u32.SetWindowsHookExW.argtypes = [ctypes.c_int, HOOKPROC, wintypes.HINSTANCE, wintypes.DWORD]
    u32.SetWindowsHookExW.restype = wintypes.HHOOK
    u32.UnhookWindowsHookEx.argtypes = [wintypes.HHOOK]
    u32.UnhookWindowsHookEx.restype = wintypes.BOOL
    u32.CallNextHookEx.argtypes = [wintypes.HHOOK, ctypes.c_int, wintypes.WPARAM, wintypes.LPARAM]
    u32.CallNextHookEx.restype = LRESULT
    u32.GetMessageW.argtypes = [ctypes.POINTER(wintypes.MSG), wintypes.HWND, wintypes.UINT, wintypes.UINT]
    u32.GetMessageW.restype = wintypes.BOOL
    u32.PostThreadMessageW.argtypes = [wintypes.DWORD, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    u32.PostThreadMessageW.restype = wintypes.BOOL
    u32.GetCursorPos.argtypes = [ctypes.POINTER(wintypes.POINT)]
    u32.GetCursorPos.restype = wintypes.BOOL
    u32.OpenInputDesktop.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    u32.OpenInputDesktop.restype = wintypes.HANDLE
    u32.CloseDesktop.argtypes = [wintypes.HANDLE]
    u32.CloseDesktop.restype = wintypes.BOOL
    return u32


_U32 = _init_user32()
_K32 = ctypes.WinDLL("kernel32", use_last_error=True) if sys.platform == "win32" else None
if _K32 is not None:
    _K32.GetCurrentThreadId.argtypes = []
    _K32.GetCurrentThreadId.restype = wintypes.DWORD
    _K32.GetModuleHandleW.argtypes = [wintypes.LPCWSTR]
    _K32.GetModuleHandleW.restype = wintypes.HMODULE
    _K32.CreateToolhelp32Snapshot.argtypes = [wintypes.DWORD, wintypes.DWORD]
    _K32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
    _K32.Process32FirstW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    _K32.Process32FirstW.restype = wintypes.BOOL
    _K32.Process32NextW.argtypes = [wintypes.HANDLE, ctypes.POINTER(PROCESSENTRY32W)]
    _K32.Process32NextW.restype = wintypes.BOOL
    _K32.CloseHandle.argtypes = [wintypes.HANDLE]
    _K32.CloseHandle.restype = wintypes.BOOL


def list_running_process_names() -> List[str]:
    """Zero-console, zero-dependency (<2ms) Win32 Toolhelp32 running process enumerator."""
    if sys.platform != "win32" or _K32 is None:
        return []
    snap = _K32.CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)
    if not snap or int(snap) == int(INVALID_HANDLE_VALUE):
        return []
    names: List[str] = []
    try:
        entry = PROCESSENTRY32W()
        entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
        if _K32.Process32FirstW(snap, ctypes.byref(entry)):
            while True:
                exe = (entry.szExeFile or "").strip()
                if exe:
                    names.append(exe)
                if not _K32.Process32NextW(snap, ctypes.byref(entry)):
                    break
    finally:
        _K32.CloseHandle(snap)
    return names


def match_anticheat_process(process_names: List[str]) -> Optional[Dict[str, str]]:
    """Checks a list of running executable names against major global & Chinese anti-cheat/game catalogs."""
    for raw in process_names:
        low = raw.lower()
        if low in ANTICHEAT_PROCESS_CATALOG:
            label = ANTICHEAT_PROCESS_CATALOG[low]
            return {
                "kind": "process",
                "process": raw,
                "label": label,
                "reason": f"偵測到反作弊／線上遊戲進程：{label}（{raw}）",
            }
        if low.endswith("_be.exe"):
            return {
                "kind": "process",
                "process": raw,
                "label": "BattlEye 保護遊戲",
                "reason": f"偵測到 BattlEye 保護遊戲進程：{raw}",
            }
        for prefix, label in ANTICHEAT_PREFIX_RULES:
            if low.startswith(prefix):
                return {
                    "kind": "process",
                    "process": raw,
                    "label": label,
                    "reason": f"偵測到反作弊進程：{label}（{raw}）",
                }
    return None


def detect_active_anticheat_or_game(include_fullscreen: bool = True) -> Optional[Dict[str, str]]:
    """
    Detects whether any known kernel/user-mode anti-cheat engine (Vanguard, EAC, BattlEye,
    Tencent ACE / SGuard, HoYoKProtect, NetEase NEAC, EA AntiCheat, FACEIT, GameGuard, XIGNCODE3, etc.),
    protected online game executable, or fullscreen exclusive game is currently running.
    """
    hit = match_anticheat_process(list_running_process_names())
    if hit is not None:
        return hit
    if include_fullscreen and sys.platform == "win32":
        try:
            if is_fullscreen_app_active(get_assistant_hwnd()):
                fg_title = get_foreground_window_title() or "全螢幕應用程式"
                return {
                    "kind": "fullscreen",
                    "process": fg_title,
                    "label": "全螢幕遊戲／應用程式",
                    "reason": f"偵測到全螢幕遊戲／程式運行中（{fg_title}）",
                }
        except Exception:
            pass
    return None


@dataclass
class UIElementInfo:
    element_id: int
    control_type: str
    name: str
    x: int
    y: int
    width: int
    height: int
    value_preview: str = ""
    is_password: bool = False
    has_focus: bool = False


BROWSER_TITLE_HINTS = (
    "google chrome",
    "microsoft edge",
    "mozilla firefox",
    "brave",
    "opera",
    "vivaldi",
    "arc",
    "youtube",
    "bilibili",
    "chrome",
    "edge",
)


def is_browser_window_title(title: str) -> bool:
    low = (title or "").lower()
    return any(h in low for h in BROWSER_TITLE_HINTS)


def is_assistant_foreground() -> bool:
    own_hwnd = get_assistant_hwnd()
    fg_hwnd = get_foreground_hwnd()
    return bool(own_hwnd and fg_hwnd and int(fg_hwnd) == int(own_hwnd))


def _find_top_target_window_hwnd(own_hwnd: int) -> int:
    """Finds the top-most visible normal application window underneath the assistant window (Z-order)."""
    if _U32 is None:
        return 0
    GWL_EXSTYLE = -20
    WS_EX_TOOLWINDOW = 0x00000080
    WS_EX_NOACTIVATE = 0x08000000
    found = [0]

    def _cb(hwnd, _lparam) -> bool:
        try:
            if own_hwnd and int(hwnd) == int(own_hwnd):
                return True
            if not _U32.IsWindowVisible(hwnd) or _U32.IsIconic(hwnd):
                return True
            ex = int(_U32.GetWindowLongW(hwnd, GWL_EXSTYLE) or 0)
            if ex & (WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE):
                return True
            title = _get_window_title(hwnd)
            if not title or title in ("Program Manager", "Windows Input Experience", "Default IME", "MSCTFIME UI"):
                return True
            rc = wintypes.RECT()
            if _U32.GetWindowRect(hwnd, ctypes.byref(rc)):
                if (rc.right - rc.left) >= 160 and (rc.bottom - rc.top) >= 120:
                    found[0] = int(hwnd)
                    return False
        except Exception:
            pass
        return True

    _U32.EnumWindows(ENUMWINDOWSPROC(_cb), 0)
    return found[0]


def get_screen_bounds() -> Tuple[int, int, int, int]:
    """Returns (left, top, width, height) of the primary monitor."""
    if _U32 is None:
        return (0, 0, 1920, 1080)
    w = _U32.GetSystemMetrics(0)
    h = _U32.GetSystemMetrics(1)
    return (0, 0, max(1, w), max(1, h))


def get_virtual_screen_bounds() -> Tuple[int, int, int, int]:
    """Returns (left, top, width, height) spanning all attached monitors (supports negative coordinates)."""
    if _U32 is None:
        return (0, 0, 1920, 1080)
    left = _U32.GetSystemMetrics(SM_XVIRTUALSCREEN)
    top = _U32.GetSystemMetrics(SM_YVIRTUALSCREEN)
    width = max(1, _U32.GetSystemMetrics(SM_CXVIRTUALSCREEN))
    height = max(1, _U32.GetSystemMetrics(SM_CYVIRTUALSCREEN))
    return (left, top, width, height)


def list_monitors() -> List[Dict[str, int | bool]]:
    """Enumerates all attached displays via Win32 EnumDisplayMonitors."""
    if _U32 is None:
        return [{"index": 1, "left": 0, "top": 0, "width": 1920, "height": 1080, "primary": True}]
    monitors: List[Dict[str, int | bool]] = []

    def _cb(hmon, _hdc, _lprect, _lparam) -> bool:
        mi = MONITORINFO()
        mi.cbSize = ctypes.sizeof(MONITORINFO)
        if _U32.GetMonitorInfoW(hmon, ctypes.byref(mi)):
            r = mi.rcMonitor
            monitors.append({
                "index": len(monitors) + 1,
                "left": int(r.left),
                "top": int(r.top),
                "width": int(r.right - r.left),
                "height": int(r.bottom - r.top),
                "primary": bool(mi.dwFlags & 1),
            })
        return True

    _U32.EnumDisplayMonitors(None, None, MONITORENUMPROC(_cb), 0)
    return monitors or [{"index": 1, "left": 0, "top": 0, "width": 1920, "height": 1080, "primary": True}]


def get_foreground_hwnd() -> int:
    if _U32 is None:
        return 0
    return int(_U32.GetForegroundWindow() or 0)


def _get_window_title(hwnd: int) -> str:
    if _U32 is None or not hwnd:
        return ""
    n = _U32.GetWindowTextLengthW(hwnd)
    if n <= 0:
        return ""
    buf = ctypes.create_unicode_buffer(n + 1)
    _U32.GetWindowTextW(hwnd, buf, n + 1)
    return buf.value.strip()


def get_foreground_window_title() -> str:
    return _get_window_title(get_foreground_hwnd())


def is_password_manager_title(title: str) -> bool:
    low = (title or "").lower()
    return any(h in low for h in PASSWORD_MANAGER_HINTS)


def find_visible_password_manager_rects() -> List[Tuple[int, int, int, int]]:
    """
    Scans ALL visible top-level windows via Win32 EnumWindows and returns (left, top, right, bottom)
    rectangles of any side-by-side visible password manager windows so Vision screenshots can
    paint opaque black redaction boxes over them even when they are NOT the active foreground window.
    """
    if _U32 is None:
        return []
    own_hwnd = get_assistant_hwnd()
    rects: List[Tuple[int, int, int, int]] = []

    def _cb(hwnd, _lparam) -> bool:
        try:
            if own_hwnd and int(hwnd) == int(own_hwnd):
                return True
            if not _U32.IsWindowVisible(hwnd) or _U32.IsIconic(hwnd):
                return True
            title = _get_window_title(hwnd)
            if not title or not is_password_manager_title(title):
                return True
            rc = wintypes.RECT()
            if _U32.GetWindowRect(hwnd, ctypes.byref(rc)):
                if rc.right - rc.left >= 24 and rc.bottom - rc.top >= 24:
                    rects.append((int(rc.left), int(rc.top), int(rc.right), int(rc.bottom)))
        except Exception:
            pass
        return True

    _U32.EnumWindows(ENUMWINDOWSPROC(_cb), 0)
    return rects


def is_point_inside_assistant_window(x: int, y: int) -> bool:
    """Hard safety guard: prevents AI from clicking Hanser's own overlay/UI window."""
    if _U32 is None:
        return False
    own_hwnd = get_assistant_hwnd()
    if not own_hwnd:
        return False
    pt = wintypes.POINT(int(x), int(y))
    hit_hwnd = _U32.WindowFromPoint(pt)
    if not hit_hwnd:
        return False
    GA_ROOT = 2
    root_hwnd = _U32.GetAncestor(hit_hwnd, GA_ROOT) or hit_hwnd
    return int(root_hwnd) == int(own_hwnd) or int(hit_hwnd) == int(own_hwnd)


def _normalize_absolute(x: int, y: int) -> Tuple[int, int]:
    left, top, width, height = get_virtual_screen_bounds()
    ax = int(round((x - left) * 65535 / max(1, width - 1)))
    ay = int(round((y - top) * 65535 / max(1, height - 1)))
    return max(0, min(65535, ax)), max(0, min(65535, ay))


def _send_inputs(items: List[INPUT]) -> int:
    if _U32 is None or not items:
        return 0
    arr = (INPUT * len(items))(*items)
    return int(_U32.SendInput(len(items), arr, ctypes.sizeof(INPUT)))


def _mouse_event(flags: int, dx: int = 0, dy: int = 0, data: int = 0) -> INPUT:
    inp = INPUT()
    inp.type = INPUT_MOUSE
    inp.mi = MOUSEINPUT(dx, dy, data & 0xFFFFFFFF, flags, 0, OUR_TAG)
    return inp


def _key_event(vk: int = 0, scan: int = 0, flags: int = 0) -> INPUT:
    inp = INPUT()
    inp.type = INPUT_KEYBOARD
    inp.ki = KEYBDINPUT(vk, scan, flags, 0, OUR_TAG)
    return inp


def release_all_modifiers() -> None:
    """Releases any held modifier keys so emergency stops never leave Ctrl/Alt/Shift/Win stuck."""
    if _U32 is None:
        return
    mod_vks = [0x10, 0xA0, 0xA1, 0x11, 0xA2, 0xA3, 0x12, 0xA4, 0xA5, 0x5B, 0x5C]
    items = []
    for vk in mod_vks:
        fl = KEYEVENTF_KEYUP | (KEYEVENTF_EXTENDEDKEY if vk in EXTENDED_VKS else 0)
        items.append(_key_event(vk=vk, flags=fl))
    _send_inputs(items)


def mouse_move(x: int, y: int) -> None:
    ax, ay = _normalize_absolute(x, y)
    _send_inputs([_mouse_event(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, ax, ay)])


def mouse_xbutton(button: str = "back", x: Optional[int] = None, y: Optional[int] = None) -> None:
    """Presses hardware mouse side button XBUTTON1 (back / 上一頁) or XBUTTON2 (forward / 下一頁)."""
    b = (button or "back").strip().lower()
    x_data = XBUTTON2 if b in ("forward", "next", "x2", "xbutton2") else XBUTTON1
    if x is not None and y is not None and not is_point_inside_assistant_window(x, y):
        mouse_move(x, y)
        time.sleep(0.025)
    _send_inputs([
        _mouse_event(MOUSEEVENTF_XDOWN, data=x_data),
        _mouse_event(MOUSEEVENTF_XUP, data=x_data),
    ])


def mouse_click(x: int, y: int, button: str = "left", clicks: int = 1) -> None:
    if is_point_inside_assistant_window(x, y):
        raise PermissionError("安全護欄已攔截：禁止點擊助理自身視窗。")
    b = (button or "left").strip().lower()
    if b in ("back", "x1", "xbutton1", "forward", "x2", "xbutton2"):
        mouse_xbutton(b, x, y)
        return
    ax, ay = _normalize_absolute(x, y)
    if b == "right":
        down_f, up_f = MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP
    elif b == "middle":
        down_f, up_f = MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP
    else:
        down_f, up_f = MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP
    _send_inputs([_mouse_event(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, ax, ay)])
    time.sleep(0.03)
    for i in range(max(1, clicks)):
        _send_inputs([_mouse_event(down_f), _mouse_event(up_f)])
        if i + 1 < clicks:
            time.sleep(0.06)


def mouse_drag(
    x1: int,
    y1: int,
    x2: int,
    y2: int,
    steps: int = 18,
    button: str = "left",
    hold_ms: int = 60,
) -> None:
    """Holds left/right/middle mouse button at (x1, y1), smoothly moves to (x2, y2), then releases.
    Reliably performs desktop/explorer marquee box selection (長按左鍵框選), text highlighting,
    slider/file dragging, and right-button dragging.
    """
    if is_point_inside_assistant_window(x1, y1) or is_point_inside_assistant_window(x2, y2):
        raise PermissionError("安全護欄已攔截：禁止在助理自身視窗上拖曳。")
    b = (button or "left").strip().lower()
    if b == "right":
        down_f, up_f = MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP
    elif b == "middle":
        down_f, up_f = MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP
    else:
        down_f, up_f = MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP
    ax1, ay1 = _normalize_absolute(x1, y1)
    _send_inputs([_mouse_event(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, ax1, ay1)])
    time.sleep(0.035)
    _send_inputs([_mouse_event(down_f)])
    time.sleep(max(0.03, min(0.5, hold_ms / 1000.0)))
    n = max(6, min(40, int(steps)))
    try:
        for i in range(1, n + 1):
            cx = int(round(x1 + (x2 - x1) * (i / n)))
            cy = int(round(y1 + (y2 - y1) * (i / n)))
            ax, ay = _normalize_absolute(cx, cy)
            _send_inputs([_mouse_event(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK, ax, ay)])
            time.sleep(0.014)
        time.sleep(0.045)
    finally:
        _send_inputs([_mouse_event(up_f)])


def mouse_scroll(delta: int, x: Optional[int] = None, y: Optional[int] = None) -> None:
    if x is not None and y is not None and not is_point_inside_assistant_window(x, y):
        mouse_move(x, y)
        time.sleep(0.02)
    notches = max(-20, min(20, int(delta)))
    _send_inputs([_mouse_event(MOUSEEVENTF_WHEEL, data=notches * WHEEL_DELTA)])


def type_unicode_text(
    text: str,
    stop_check: Optional[Callable[[], bool]] = None,
    expected_fg_hwnd: int = 0,
) -> Tuple[bool, str]:
    """
    Types arbitrary Unicode text via SendInput with 15ms pacing.
    Focus-steal guard: before every character, verifies foreground HWND still matches expected_fg_hwnd
    (if provided) so sudden popups/notifications never receive typed text!
    Returns (completed_ok, reason).
    """
    if not text:
        return True, "empty"
    for ch in text:
        if stop_check and stop_check():
            release_all_modifiers()
            return False, "stopped"
        if expected_fg_hwnd:
            cur_fg = get_foreground_hwnd()
            if cur_fg and cur_fg != expected_fg_hwnd:
                release_all_modifiers()
                return False, f"focus_changed({_get_window_title(cur_fg)})"
        if ch == "\n":
            press_key("enter")
            time.sleep(0.02)
            continue
        if ch == "\t":
            press_key("tab")
            time.sleep(0.02)
            continue
        code_units = ch.encode("utf-16-le")
        for i in range(0, len(code_units), 2):
            unit = int.from_bytes(code_units[i : i + 2], "little")
            _send_inputs([
                _key_event(vk=0, scan=unit, flags=KEYEVENTF_UNICODE),
                _key_event(vk=0, scan=unit, flags=KEYEVENTF_UNICODE | KEYEVENTF_KEYUP),
            ])
        time.sleep(0.015)
    return True, "ok"


def press_key(key_name: str, repeat: int = 1) -> None:
    k = (key_name or "").strip().lower()
    vk = VK_MAP.get(k)
    if vk is None:
        if len(k) == 1:
            type_unicode_text(k)
            return
        raise ValueError(f"不支援的按鍵名稱：{key_name}")
    ext = KEYEVENTF_EXTENDEDKEY if vk in EXTENDED_VKS else 0
    for _ in range(max(1, min(15, repeat))):
        _send_inputs([
            _key_event(vk=vk, flags=ext),
            _key_event(vk=vk, flags=ext | KEYEVENTF_KEYUP),
        ])
        if repeat > 1:
            time.sleep(0.03)


def press_hotkey(keys: List[str]) -> None:
    vks: List[int] = []
    for raw in keys:
        k = (raw or "").strip().lower()
        vk = VK_MAP.get(k)
        if vk is None:
            raise ValueError(f"不支援的快捷鍵元素：{raw}")
        vks.append(vk)
    if not vks:
        return
    try:
        for vk in vks:
            ext = KEYEVENTF_EXTENDEDKEY if vk in EXTENDED_VKS else 0
            _send_inputs([_key_event(vk=vk, flags=ext)])
            time.sleep(0.015)
        time.sleep(0.03)
        for vk in reversed(vks):
            ext = KEYEVENTF_EXTENDEDKEY if vk in EXTENDED_VKS else 0
            _send_inputs([_key_event(vk=vk, flags=ext | KEYEVENTF_KEYUP)])
            time.sleep(0.012)
    finally:
        release_all_modifiers()


_SHORTCUT_CACHE: Optional[Dict[str, str]] = None
_SHORTCUT_CACHE_TS: float = 0.0


def _scan_start_menu_shortcuts(force: bool = False) -> Dict[str, str]:
    """Caches Windows Start Menu & Desktop .lnk/.url shortcuts (refreshed every 120s) for instant 0.01s app launching."""
    global _SHORTCUT_CACHE, _SHORTCUT_CACHE_TS
    now = time.monotonic()
    if not force and _SHORTCUT_CACHE is not None and (now - _SHORTCUT_CACHE_TS) < 120.0:
        return _SHORTCUT_CACHE
    mapping: Dict[str, str] = {}
    roots = [
        Path(os.environ.get("APPDATA", "")) / "Microsoft" / "Windows" / "Start Menu" / "Programs",
        Path(os.environ.get("ProgramData", r"C:\ProgramData")) / "Microsoft" / "Windows" / "Start Menu" / "Programs",
        Path.home() / "Desktop",
        Path(os.environ.get("PUBLIC", r"C:\Users\Public")) / "Desktop",
    ]
    for root in roots:
        if not root.is_dir():
            continue
        try:
            for p in root.rglob("*"):
                if p.suffix.lower() not in (".lnk", ".url"):
                    continue
                stem = p.stem.strip().lower()
                if stem and stem not in mapping:
                    mapping[stem] = str(p)
        except Exception:
            continue
    _SHORTCUT_CACHE = mapping
    _SHORTCUT_CACHE_TS = now
    return mapping


def _lookup_registry_app_path(exe_name: str) -> Optional[str]:
    """Looks up executable paths registered under Windows App Paths (Word, Excel, Chrome, Photoshop, etc.)."""
    if sys.platform != "win32":
        return None
    try:
        import winreg
    except Exception:
        return None
    cand = exe_name if exe_name.lower().endswith(".exe") else f"{exe_name}.exe"
    for hive in (winreg.HKEY_CURRENT_USER, winreg.HKEY_LOCAL_MACHINE):
        for key_path in (
            rf"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{cand}",
            rf"SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\App Paths\{cand}",
        ):
            try:
                with winreg.OpenKey(hive, key_path) as k:
                    val, _ = winreg.QueryValueEx(k, None)
                    val = str(val or "").strip().strip('"')
                    if val and os.path.exists(val):
                        return val
            except OSError:
                continue
    return None


def _resolve_local_app_target(target: str) -> Tuple[str, Optional[List[str]]]:
    """
    4-stage zero-dependency Windows app resolver:
      1. URI scheme (steam://, ms-settings:, spotify:) or PATH executable
      2. Well-known %LOCALAPPDATA% launchers (Discord, LINE, VS Code)
      3. Windows Registry App Paths (Word, Excel, PowerPoint, Chrome, Edge, Photoshop, VLC...)
      4. Start Menu & Desktop .lnk shortcut fuzzy match (HoYoPlay, Riot, OBS, Adobe, games...)
    Returns (launch_target, optional_popen_args).
    """
    resolved = APP_ALIASES.get(target.lower(), APP_ALIASES.get(target, target))
    low = resolved.lower()

    # 1. Protocol URI or explicit existing file
    if "://" in low or low.startswith(("ms-settings:", "ms-windows-store:", "ms-teams:", "spotify:")):
        return resolved, None
    if os.path.exists(resolved):
        return resolved, None
    found_path = shutil.which(resolved)
    if found_path:
        return found_path, None

    # 2. Well-known per-user app paths
    local_app = Path(os.environ.get("LOCALAPPDATA", ""))
    if low == "discord":
        upd = local_app / "Discord" / "Update.exe"
        if upd.is_file():
            return str(upd), [str(upd), "--processStart", "Discord.exe"]
    elif low == "line":
        for cand in (
            local_app / "LINE" / "bin" / "LineLauncher.exe",
            local_app / "LINE" / "bin" / "current" / "LINE.exe",
        ):
            if cand.is_file():
                return str(cand), None
    elif low == "code":
        cand = local_app / "Programs" / "Microsoft VS Code" / "Code.exe"
        if cand.is_file():
            return str(cand), None

    # 3. Registry App Paths
    reg_hit = _lookup_registry_app_path(resolved)
    if reg_hit:
        return reg_hit, None

    # 4. Start Menu & Desktop shortcut index (exact stem -> token/substring match)
    shortcuts = _scan_start_menu_shortcuts()
    queries = [low, target.lower()]
    for q in queries:
        q_clean = q.replace(".exe", "").strip()
        if q_clean in shortcuts:
            return shortcuts[q_clean], None
    for q in queries:
        q_clean = q.replace(".exe", "").strip()
        if len(q_clean) < 2:
            continue
        for stem, full_path in shortcuts.items():
            if q_clean in stem and "uninstall" not in stem and "解除安裝" not in stem and "卸载" not in stem:
                return full_path, None

    return resolved, None


def open_application(app_name: str) -> str:
    """Safely launches an application, Start Menu shortcut, game, or URI on Windows without showing a console."""
    target = (app_name or "").strip()
    if not target:
        raise ValueError("未指定要開啟的應用程式名稱。")
    resolved, popen_args = _resolve_local_app_target(target)
    if sys.platform != "win32":
        return f"Non-Windows skip: {resolved}"
    if popen_args:
        subprocess.Popen(popen_args, creationflags=0x08000000)
        return resolved
    try:
        os.startfile(resolved)  # type: ignore[attr-defined]
        return resolved
    except OSError:
        subprocess.Popen(["cmd", "/c", "start", "", resolved], creationflags=0x08000000)
        return resolved


def assess_shell_high_risk(command: str) -> Optional[str]:
    """Checks whether a CMD/PowerShell command contains destructive or system-modifying operations."""
    cmd = (command or "").strip()
    if not cmd:
        return None
    for pattern, desc in DANGEROUS_SHELL_PATTERNS:
        if pattern.search(cmd):
            return f"偵測到高風險指令（{desc}），需使用者明確確認後方可執行"
    return None


def run_silent_shell_command(
    command: str,
    shell: str = "powershell",
    timeout_s: float = 25.0,
    max_output_chars: int = 3500,
) -> Dict[str, Any]:
    """
    Executes a PowerShell or CMD command completely silently in the background (CREATE_NO_WINDOW,
    zero black console flash) and returns exit_code + decoded stdout/stderr so the AI agent can
    inspect files, folders, and command output to plan subsequent steps.
    """
    cmd_text = (command or "").strip()
    if not cmd_text:
        raise ValueError("指令內容不可為空。")
    sh = (shell or "powershell").strip().lower()
    if sh not in ("powershell", "cmd"):
        sh = "powershell"

    if sys.platform != "win32":
        return {"shell": sh, "exit_code": 0, "stdout": "", "stderr": "Non-Windows mock", "truncated": False}

    if sh == "powershell":
        wrapped = (
            "[Console]::InputEncoding = [System.Text.Encoding]::UTF8; "
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
            "$OutputEncoding = [System.Text.Encoding]::UTF8; "
            f"{cmd_text}"
        )
        args = ["powershell.exe", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", wrapped]
    else:
        args = ["cmd.exe", "/d", "/c", f"chcp 65001 >nul & {cmd_text}"]

    try:
        proc = subprocess.run(
            args,
            capture_output=True,
            stdin=subprocess.DEVNULL,
            timeout=max(2.0, min(60.0, float(timeout_s))),
            creationflags=0x08000000,
        )
    except subprocess.TimeoutExpired:
        return {
            "shell": sh,
            "exit_code": -1,
            "stdout": "",
            "stderr": f"指令執行超過 {int(timeout_s)} 秒逾時已自動中止。",
            "truncated": False,
        }

    def _dec(raw: bytes) -> str:
        for enc in ("utf-8", "cp950", "gbk"):
            try:
                return raw.decode(enc)
            except UnicodeDecodeError:
                continue
        return raw.decode("utf-8", errors="replace")

    out = _dec(proc.stdout or b"").strip()
    err = _dec(proc.stderr or b"").strip()
    truncated = False
    if len(out) > max_output_chars:
        out = out[:max_output_chars] + "\n...（輸出過長已截斷）"
        truncated = True
    if len(err) > 1200:
        err = err[:1200] + "\n...（錯誤輸出已截斷）"
        truncated = True

    return {
        "shell": sh,
        "exit_code": int(proc.returncode),
        "stdout": out,
        "stderr": err,
        "truncated": truncated,
    }


def is_secure_desktop_active() -> bool:
    """Returns True when Windows has switched to the UAC / Winlogon Secure Desktop."""
    if sys.platform != "win32" or _U32 is None:
        return False
    hdesk = _U32.OpenInputDesktop(0, False, 0x0001)  # DESKTOP_READOBJECTS
    if not hdesk:
        return True
    try:
        _U32.CloseDesktop(hdesk)
    except Exception:
        pass
    return False


def is_uac_prompt_active() -> bool:
    """Detects Windows User Account Control (UAC) prompts (both dimmed Secure Desktop and non-dimmed consent.exe)."""
    if sys.platform != "win32":
        return False
    if is_secure_desktop_active():
        return True
    try:
        for proc_name in list_running_process_names():
            if proc_name.lower() == "consent.exe":
                return True
    except Exception:
        pass
    return False


# ---------------------------------------------------------------------------
# Low-level Emergency Stop Monitor (Esc OR Real Human Mouse/Key Takeover)
# ---------------------------------------------------------------------------
class EmergencyStopMonitor:
    """Listens passively via WH_KEYBOARD_LL & WH_MOUSE_LL on a background thread.
    Ignores events tagged with OUR_TAG; triggers callback on:
      - Esc press (always active, including in background/guide mode)
      - When watch_mouse_takeover=True and NOT paused for UAC: real human mouse click, >=36px mouse move, or key press
    """

    def __init__(self, on_trigger: Callable[[str], None], watch_mouse_takeover: bool = True) -> None:
        self._on_trigger = on_trigger
        self._watch_mouse_takeover = watch_mouse_takeover
        self._uac_paused = False
        self._thread: Optional[threading.Thread] = None
        self._thread_id: int = 0
        self._stop_evt = threading.Event()
        self._triggered = False
        self._anchor_pt: Optional[Tuple[int, int]] = None
        self._kb_hook = None
        self._ms_hook = None
        self._kb_cb = None
        self._ms_cb = None

    def pause_mouse_watch(self, paused: bool) -> None:
        """Temporarily suspends human mouse/keyboard takeover detection (e.g. while user clicks UAC Yes/No)
        and cleanly re-anchors the cursor upon resume so continuing the task never false-triggers."""
        self._uac_paused = bool(paused)
        if not paused and _U32 is not None:
            pt = wintypes.POINT()
            if _U32.GetCursorPos(ctypes.byref(pt)):
                self._anchor_pt = (pt.x, pt.y)
            else:
                self._anchor_pt = None

    def start(self) -> None:
        if _U32 is None or _K32 is None:
            return
        self._triggered = False
        self._uac_paused = False
        self._stop_evt.clear()
        self._anchor_pt = None
        pt = wintypes.POINT()
        if _U32.GetCursorPos(ctypes.byref(pt)):
            self._anchor_pt = (pt.x, pt.y)
        self._thread = threading.Thread(target=self._run, name="HanserControlKillSwitch", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop_evt.set()
        if _U32 is not None and self._thread_id:
            try:
                _U32.PostThreadMessageW(self._thread_id, WM_QUIT, 0, 0)
            except Exception:
                pass
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=1.0)
        self._thread = None
        self._thread_id = 0

    def _fire(self, reason: str) -> None:
        if self._triggered:
            return
        self._triggered = True
        release_all_modifiers()
        try:
            self._on_trigger(reason)
        except Exception as exc:
            logger.debug("Emergency stop callback error: %s", exc)

    def _run(self) -> None:
        self._thread_id = int(_K32.GetCurrentThreadId())

        def _kb_proc(n_code: int, w_param: int, l_param: int) -> int:
            if n_code >= 0 and not self._triggered:
                info = ctypes.cast(l_param, ctypes.POINTER(KBDLLHOOKSTRUCT)).contents
                if info.dwExtraInfo != OUR_TAG and w_param in (WM_KEYDOWN, WM_SYSKEYDOWN):
                    if info.vkCode == 0x1B:  # VK_ESCAPE
                        self._fire("使用者按下 Esc 緊急停止")
                    elif self._watch_mouse_takeover and not self._uac_paused:
                        self._fire("偵測到真人鍵盤輸入，已交還控制權")
            return _U32.CallNextHookEx(self._kb_hook, n_code, w_param, l_param)

        def _ms_proc(n_code: int, w_param: int, l_param: int) -> int:
            if n_code >= 0 and not self._triggered and self._watch_mouse_takeover and not self._uac_paused:
                info = ctypes.cast(l_param, ctypes.POINTER(MSLLHOOKSTRUCT)).contents
                if info.dwExtraInfo != OUR_TAG:
                    if w_param in (WM_LBUTTONDOWN, WM_RBUTTONDOWN, WM_MBUTTONDOWN):
                        self._fire("偵測到真人點擊滑鼠，已交還控制權")
                    elif w_param == WM_MOUSEMOVE:
                        x, y = info.pt.x, info.pt.y
                        if self._anchor_pt is None:
                            self._anchor_pt = (x, y)
                        else:
                            if abs(x - self._anchor_pt[0]) + abs(y - self._anchor_pt[1]) >= 36:
                                self._fire("偵測到真人移動滑鼠，已交還控制權")
            return _U32.CallNextHookEx(self._ms_hook, n_code, w_param, l_param)

        self._kb_cb = HOOKPROC(_kb_proc)
        self._ms_cb = HOOKPROC(_ms_proc)
        hmod = _K32.GetModuleHandleW(None)
        self._kb_hook = _U32.SetWindowsHookExW(WH_KEYBOARD_LL, self._kb_cb, hmod, 0)
        if self._watch_mouse_takeover:
            self._ms_hook = _U32.SetWindowsHookExW(WH_MOUSE_LL, self._ms_cb, hmod, 0)
        try:
            msg = wintypes.MSG()
            while not self._stop_evt.is_set():
                ret = _U32.GetMessageW(ctypes.byref(msg), None, 0, 0)
                if ret <= 0:
                    break
        finally:
            if self._kb_hook:
                _U32.UnhookWindowsHookEx(self._kb_hook)
                self._kb_hook = None
            if self._ms_hook:
                _U32.UnhookWindowsHookEx(self._ms_hook)
                self._ms_hook = None


# ---------------------------------------------------------------------------
# Windows UI Automation (UIAutomationCore.dll via lightweight comtypes)
# ---------------------------------------------------------------------------
_UIA_LOCK = threading.Lock()
_UIA_READY = False
_UIA_MOD = None


def _ensure_uia_module():
    global _UIA_READY, _UIA_MOD
    if _UIA_READY:
        return _UIA_MOD
    with _UIA_LOCK:
        if _UIA_READY:
            return _UIA_MOD
        if sys.platform != "win32":
            _UIA_READY = True
            return None
        try:
            import comtypes
            import comtypes.client

            # Keep comtypes generated cache strictly inside <app>\data\comtypes_gen (never Drive C!)
            gen_dir = get_data_dir() / "comtypes_gen"
            gen_dir.mkdir(parents=True, exist_ok=True)
            comtypes.client.gen_dir = str(gen_dir)
            try:
                import comtypes.client._code_cache as _cc
                _cc._find_gen_dir = lambda: str(gen_dir)
            except Exception:
                pass
            _UIA_MOD = comtypes.client.GetModule("UIAutomationCore.dll")
        except Exception as exc:
            logger.warning("UIAutomationCore initialization unavailable: %s", exc)
            _UIA_MOD = None
        _UIA_READY = True
        return _UIA_MOD


def inspect_foreground_uia_elements(
    max_elements: int = 115,
    max_depth: int = 18,
    all_screens: bool = True,
) -> Tuple[str, List[UIElementInfo], bool]:
    """
    Walks the active foreground window's Windows UI Automation tree across all monitors and returns:
      (window_title, interactive_elements, is_password_manager_blocked)
    If the assistant's own window is currently foreground (e.g. Step 1 right after user clicks Send),
    automatically inspects the topmost application window right underneath it so Chromium/YouTube
    inputs are never missed! Strictly masks IsPassword controls and traverses up to depth 18 for web DOMs.
    """
    own_hwnd = get_assistant_hwnd()
    fg_hwnd = int(_U32.GetForegroundWindow() or 0) if _U32 is not None else 0
    target_hwnd = fg_hwnd
    assistant_was_fg = bool(own_hwnd and fg_hwnd and int(fg_hwnd) == int(own_hwnd))
    if assistant_was_fg:
        below = _find_top_target_window_hwnd(int(own_hwnd))
        if below:
            target_hwnd = below

    title = _get_window_title(target_hwnd) if target_hwnd else get_foreground_window_title()
    if is_password_manager_title(title):
        return (title, [], True)

    if sys.platform != "win32" or _U32 is None:
        return (title, [], False)

    uia_mod = _ensure_uia_module()
    if uia_mod is None:
        return (title, [], False)

    if own_hwnd and target_hwnd and int(target_hwnd) == int(own_hwnd):
        return (title, [], False)

    elements: List[UIElementInfo] = []
    import comtypes
    import comtypes.client

    comtypes.CoInitialize()
    try:
        uia = comtypes.client.CreateObject(
            "{ff48dba4-60ef-4201-aa87-54103eef594e}",
            interface=uia_mod.IUIAutomation,
        )
        root = uia.ElementFromHandle(target_hwnd) if target_hwnd else uia.GetRootElement()
        if not root:
            return (title, [], False)

        walker = uia.ControlViewWalker
        v_left, v_top, v_w, v_h = get_virtual_screen_bounds() if all_screens else get_screen_bounds()
        v_right = v_left + v_w
        v_bottom = v_top + v_h

        stack: List[Tuple[object, int]] = [(root, 0)]
        seen = 0
        max_visits = 2400
        soft_cap = max(40, max_elements - 20)

        while stack and len(elements) < max_elements and seen < max_visits:
            node, depth = stack.pop()
            seen += 1
            try:
                if bool(node.CurrentIsOffscreen):
                    continue
                is_pwd = bool(node.CurrentIsPassword)
                ctrl_id = int(node.CurrentControlType)
                ctrl_name = UIA_INTERACTIVE_CONTROL_TYPES.get(ctrl_id, "")
                rect = node.CurrentBoundingRectangle
                left, top, right, bottom = int(rect.left), int(rect.top), int(rect.right), int(rect.bottom)
                w = right - left
                h = bottom - top
                cx = left + w // 2
                cy = top + h // 2

                raw_name = (node.CurrentName or "").strip()
                if is_pwd:
                    if w >= 8 and h >= 8:
                        elements.append(
                            UIElementInfo(
                                element_id=len(elements) + 1,
                                control_type="PasswordField",
                                name="[已遮罩密碼欄 - 禁止讀取或操作]",
                                x=cx,
                                y=cy,
                                width=w,
                                height=h,
                                is_password=True,
                            )
                        )
                    continue

                is_high_prio = ctrl_name in ("Edit", "ComboBox", "Search", "TabItem")
                if (
                    ctrl_name
                    and ctrl_name not in ("Window", "Pane", "Document")
                    and (len(elements) < soft_cap or is_high_prio)
                    and w >= 6
                    and h >= 6
                    and v_left <= cx <= v_right
                    and v_top <= cy <= v_bottom
                    and (raw_name or ctrl_name in ("Edit", "ComboBox", "Button", "Slider"))
                ):
                    label = raw_name[:72] if raw_name else f"({ctrl_name})"
                    if not (own_hwnd and is_point_inside_assistant_window(cx, cy)):
                        val_prev = ""
                        has_foc = False
                        try:
                            has_foc = bool(node.CurrentHasKeyboardFocus)
                        except Exception:
                            pass
                        if ctrl_name in ("Edit", "ComboBox"):
                            try:
                                raw_v = node.GetCurrentPattern(UIA_VALUE_PATTERN_ID)
                                if raw_v:
                                    vp = raw_v.QueryInterface(uia_mod.IUIAutomationValuePattern)
                                    val_prev = str(vp.CurrentValue or "").strip()[:44]
                            except Exception:
                                pass
                        elements.append(
                            UIElementInfo(
                                element_id=len(elements) + 1,
                                control_type=ctrl_name,
                                name=label,
                                x=cx,
                                y=cy,
                                width=w,
                                height=h,
                                value_preview=val_prev,
                                is_password=False,
                                has_focus=has_foc,
                            )
                        )

                if depth < max_depth:
                    children = []
                    child = walker.GetFirstChildElement(node)
                    c_count = 0
                    while child and c_count < 64:
                        children.append((child, depth + 1))
                        child = walker.GetNextSiblingElement(child)
                        c_count += 1
                    for item in reversed(children):
                        stack.append(item)
            except Exception:
                continue
    except Exception as exc:
        logger.debug("UIA inspection error: %s", exc)
    finally:
        try:
            comtypes.CoUninitialize()
        except Exception:
            pass

    if assistant_was_fg and title:
        title = f"{title}（目前為助理下方目標視窗，請先點擊目標元件以取得焦點）"
    return (title, elements, False)


def background_uia_invoke(x: int, y: int) -> Tuple[bool, str]:
    """
    Background zero-cursor-movement click using UIA InvokePattern / TogglePattern / SelectionItemPattern.
    Never moves the user's mouse cursor! Strictly blocks password fields & assistant window.
    """
    if sys.platform != "win32" or _U32 is None:
        return False, "not_windows"
    if is_point_inside_assistant_window(x, y):
        raise PermissionError("安全護欄已攔截：禁止操作助理自身視窗。")
    uia_mod = _ensure_uia_module()
    if uia_mod is None:
        return False, "uia_unavailable"

    import comtypes
    import comtypes.client

    comtypes.CoInitialize()
    try:
        uia = comtypes.client.CreateObject(
            "{ff48dba4-60ef-4201-aa87-54103eef594e}",
            interface=uia_mod.IUIAutomation,
        )
        pt = wintypes.POINT(int(x), int(y))
        el = uia.ElementFromPoint(pt)
        if not el:
            return False, "no_element"
        if bool(el.CurrentIsPassword):
            raise PermissionError("安全護欄已攔截：禁止對密碼欄執行背景操作。")

        # Try InvokePattern -> TogglePattern -> SelectionItemPattern
        for pat_id, iface_name, action_fn, tag in (
            (UIA_INVOKE_PATTERN_ID, "IUIAutomationInvokePattern", lambda p: p.Invoke(), "uia_invoke"),
            (UIA_TOGGLE_PATTERN_ID, "IUIAutomationTogglePattern", lambda p: p.Toggle(), "uia_toggle"),
            (UIA_SELECTION_ITEM_PATTERN_ID, "IUIAutomationSelectionItemPattern", lambda p: p.Select(), "uia_select"),
        ):
            try:
                raw_pat = el.GetCurrentPattern(pat_id)
                if raw_pat:
                    iface = getattr(uia_mod, iface_name)
                    pat = raw_pat.QueryInterface(iface)
                    action_fn(pat)
                    return True, tag
            except Exception:
                continue
        return False, "no_background_pattern"
    except PermissionError:
        raise
    except Exception as exc:
        return False, f"uia_err:{exc}"
    finally:
        try:
            comtypes.CoUninitialize()
        except Exception:
            pass


def background_uia_set_value(x: int, y: int, text: str) -> Tuple[bool, str]:
    """
    Background zero-cursor-movement text input using UIA ValuePattern.SetValue + read-back verification.
    Strictly refuses password fields & assistant window.
    """
    if sys.platform != "win32" or _U32 is None:
        return False, "not_windows"
    if is_point_inside_assistant_window(x, y):
        raise PermissionError("安全護欄已攔截：禁止對助理自身視窗輸入。")
    uia_mod = _ensure_uia_module()
    if uia_mod is None:
        return False, "uia_unavailable"

    import comtypes
    import comtypes.client

    comtypes.CoInitialize()
    try:
        uia = comtypes.client.CreateObject(
            "{ff48dba4-60ef-4201-aa87-54103eef594e}",
            interface=uia_mod.IUIAutomation,
        )
        el = uia.ElementFromPoint(wintypes.POINT(int(x), int(y)))
        if not el:
            return False, "no_element"
        if bool(el.CurrentIsPassword):
            raise PermissionError("安全護欄已攔截：禁止讀取或寫入密碼欄。")

        raw_pat = el.GetCurrentPattern(UIA_VALUE_PATTERN_ID)
        if not raw_pat:
            return False, "no_value_pattern"
        vpat = raw_pat.QueryInterface(uia_mod.IUIAutomationValuePattern)
        if bool(vpat.CurrentIsReadOnly):
            return False, "readonly"
        vpat.SetValue(str(text))
        time.sleep(0.06)
        readback = str(vpat.CurrentValue or "")
        verified = (str(text) in readback) or (readback == str(text))
        return True, ("uia_set_value_verified" if verified else "uia_set_value_unverified")
    except PermissionError:
        raise
    except Exception as exc:
        return False, f"uia_set_err:{exc}"
    finally:
        try:
            comtypes.CoUninitialize()
        except Exception:
            pass


def read_focused_uia_state() -> Tuple[str, str, Optional[str]]:
    """
    Returns (control_type, element_name, text_value_or_None) for the currently focused UIA element.
    Strictly returns None text for password controls (IsPassword=True).
    """
    if sys.platform != "win32":
        return ("", "", None)
    uia_mod = _ensure_uia_module()
    if uia_mod is None:
        return ("", "", None)

    import comtypes
    import comtypes.client

    comtypes.CoInitialize()
    try:
        uia = comtypes.client.CreateObject(
            "{ff48dba4-60ef-4201-aa87-54103eef594e}",
            interface=uia_mod.IUIAutomation,
        )
        el = uia.GetFocusedElement()
        if not el:
            return ("", "", None)
        ctrl_type = UIA_INTERACTIVE_CONTROL_TYPES.get(int(el.CurrentControlType), "Control")
        el_name = (el.CurrentName or "").strip()[:64]
        if bool(el.CurrentIsPassword):
            return ("PasswordField", "[已遮罩密碼欄]", None)
        try:
            raw_v = el.GetCurrentPattern(UIA_VALUE_PATTERN_ID)
            if raw_v:
                vpat = raw_v.QueryInterface(uia_mod.IUIAutomationValuePattern)
                val = vpat.CurrentValue
                if val is not None:
                    return (ctrl_type, el_name, str(val))
        except Exception:
            pass
        try:
            raw_t = el.GetCurrentPattern(UIA_TEXT_PATTERN_ID)
            if raw_t:
                tpat = raw_t.QueryInterface(uia_mod.IUIAutomationTextPattern)
                rng = tpat.DocumentRange
                if rng:
                    return (ctrl_type, el_name, str(rng.GetText(512) or ""))
        except Exception:
            pass
        return (ctrl_type, el_name, None)
    except Exception:
        return ("", "", None)
    finally:
        try:
            comtypes.CoUninitialize()
        except Exception:
            pass


def read_focused_uia_text() -> Optional[str]:
    """Reads the currently focused control's text via UIA ValuePattern or TextPattern."""
    _, _, val = read_focused_uia_state()
    return val


def extract_password_field_rects(elements: List[UIElementInfo], pad: int = 6) -> List[Tuple[int, int, int, int]]:
    """Returns padded (left, top, right, bottom) screen rects for every UIA IsPassword=True control
    (e.g. Chrome/Edge <input type='password'> fields) so screenshots black them out even if 'show password' is toggled."""
    rects: List[Tuple[int, int, int, int]] = []
    for el in elements or []:
        if el.is_password and el.width >= 6 and el.height >= 6:
            half_w = el.width // 2
            half_h = el.height // 2
            rects.append((
                el.x - half_w - pad,
                el.y - half_h - pad,
                el.x + half_w + pad,
                el.y + half_h + pad,
            ))
    return rects


def format_uia_for_prompt(
    title: str,
    elements: List[UIElementInfo],
    all_screens: bool = True,
    redacted_count: int = 0,
    shot_size: Optional[Tuple[int, int]] = None,
    shot_orig_size: Optional[Tuple[int, int]] = None,
    shot_origin: Tuple[int, int] = (0, 0),
) -> str:
    vl, vt, vw, vh = get_virtual_screen_bounds() if all_screens else get_screen_bounds()
    mons = list_monitors()
    if shot_size:
        sw, sh = shot_size
        ow, oh = shot_orig_size or (vw, vh)
        ox, oy = shot_origin
        sx = sw / float(max(1, ow))
        sy = sh / float(max(1, oh))
        mon_desc = (
            f"附圖座標空間：{sw}x{sh}（對應真實桌面 {ow}x{oh}，系統會自動等比例精準換算；手動填寫 (x,y) 請直接以附圖左上角 0,0 至右下角 {sw},{sh} 為準！）"
        )
    else:
        sx = sy = 1.0
        ox, oy = vl, vt
        mon_desc = (
            f"多螢幕虛擬桌面原點 ({vl},{vt}) 真實尺寸 {vw}x{vh}（共 {len(mons)} 台螢幕）"
            if (all_screens and len(mons) > 1)
            else f"桌面真實座標尺寸：{vw}x{vh}"
        )
    lines = [f"目標視窗：{title or '(無標題)'} | {mon_desc}"]
    if redacted_count > 0:
        lines.append(f"隱私保護：已自動於截圖上塗黑 {redacted_count} 個並排密碼視窗／密碼輸入框。")
    if not elements:
        lines.append("（未擷取到可互動 UIA 元件，請依附圖座標 (x, y) 操作）")
        return "\n".join(lines)
    lines.append("可互動 UI 元件清單（截圖已標註對應 #ID 編號框，請優先指定 element_id）：")
    for el in elements:
        if el.is_password:
            lines.append(f"  #{el.element_id} [PasswordField] [已遮罩密碼欄，嚴禁點擊或輸入]")
        else:
            dx = int(round((el.x - ox) * sx)) if shot_size else el.x
            dy = int(round((el.y - oy) * sy)) if shot_size else el.y
            dw = max(1, int(round(el.width * sx))) if shot_size else el.width
            dh = max(1, int(round(el.height * sy))) if shot_size else el.height
            extra = []
            if el.has_focus:
                extra.append("目前焦點")
            if el.value_preview:
                extra.append(f"目前內容=\"{el.value_preview}\"")
            suffix = f" ({', '.join(extra)})" if extra else ""
            lines.append(
                f"  #{el.element_id} [{el.control_type}] \"{el.name}\" @ ({dx}, {dy}) [{dw}x{dh}]{suffix}"
            )
    return "\n".join(lines)
