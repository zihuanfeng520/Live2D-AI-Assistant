"""Autonomous Windows Computer Control Agent (Route 2 Complete Suite).

Capabilities:
1. Vision + Windows UIA + native ctypes SendInput (works with ALL cloud & local AI APIs, auto UIA-only fallback).
2. Side-by-side visible password manager screenshot black-out redaction (EnumWindows -> Pillow).
3. Multi-monitor virtual desktop capture & negative coordinate mapping (all_screens=True).
4. Background zero-cursor-movement UIA control (InvokePattern / TogglePattern / ValuePattern.SetValue)
   with 3 selectable modes: "auto" (prefer background, fallback foreground), "background" (never move cursor),
   and "guide" (Guide Mode: draws glowing click-through PyQt6 highlight overlay without touching mouse/keyboard!).
5. 0.1s Local Instant Command Router (open apps, websites/search, volume & media controls — 0ms LLM, 0 tokens).
6. Foreground focus-steal guard during typing + post-typing UIA read-back verification.
7. High-risk Safety Gate with default-ON second confirmation modal, no step cap, and instant Esc/takeover kill switch.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
import urllib.parse
import uuid
import webbrowser
from typing import Any, Dict, List, Optional, Tuple

from app.ai_service import AIServiceError
from app.vision import (
    ScreenshotPayload,
    capture_desktop_screenshot,
    compute_signature_diff,
    compute_thumbnail_signature,
)
from app.win32_control import (
    APP_ALIASES,
    EmergencyStopMonitor,
    UIElementInfo,
    background_uia_invoke,
    background_uia_set_value,
    detect_active_anticheat_or_game,
    extract_password_field_rects,
    find_visible_password_manager_rects,
    format_uia_for_prompt,
    get_foreground_hwnd,
    get_screen_bounds,
    get_virtual_screen_bounds,
    inspect_foreground_uia_elements,
    is_assistant_foreground,
    is_browser_window_title,
    mouse_click,
    mouse_drag,
    mouse_scroll,
    open_application,
    press_hotkey,
    press_key,
    read_focused_uia_state,
    read_focused_uia_text,
    release_all_modifiers,
    type_unicode_text,
)

logger = logging.getLogger(__name__)

HIGH_RISK_KEYWORDS = (
    "delete", "remove", "erase", "format", "diskpart", "regedit", "uninstall",
    "powershell", "cmd.exe", "terminal", "shutdown", "restart", "factory reset",
    "pay", "payment", "checkout", "purchase", "transfer", "confirm order",
    "刪除", "删除", "永久刪除", "清空", "移除", "解除安裝", "卸载", "格式化",
    "終端機", "终端", "命令提示字元", "關機", "关机", "重新啟動", "重启", "重設", "重置",
    "付款", "支付", "結帳", "结账", "轉帳", "转账", "購買", "购买", "下單", "下单", "確認付款",
    "密碼", "密码", "授權", "授权", "管理員", "管理员",
)

DANGEROUS_HOTKEYS = {
    frozenset({"alt", "f4"}),
    frozenset({"win", "r"}),
    frozenset({"shift", "delete"}),
    frozenset({"shift", "del"}),
    frozenset({"ctrl", "alt", "delete"}),
    frozenset({"ctrl", "alt", "del"}),
}

INSTANT_SITE_MAP: Dict[str, str] = {
    "youtube": "https://www.youtube.com",
    "yt": "https://www.youtube.com",
    "bilibili": "https://www.bilibili.com",
    "b站": "https://www.bilibili.com",
    "嗶哩嗶哩": "https://www.bilibili.com",
    "哔哩哔哩": "https://www.bilibili.com",
    "google": "https://www.google.com",
    "谷歌": "https://www.google.com",
    "github": "https://github.com",
    "twitch": "https://www.twitch.tv",
    "x": "https://x.com",
    "twitter": "https://x.com",
    "spotify": "https://open.spotify.com",
}

CONTROL_SYSTEM_PROMPT = """你現在是「電腦操控執行引擎」，正在幫助使用者在 Windows 電腦上完成指定任務。
每一步你都會收到：
1. 使用者的最終目標與目前操控模式（auto / background / guide 只指不點引導）
2. 目前前景視窗標題、螢幕／多螢幕虛擬桌面解析度，以及 Windows UI Automation (UIA) 擷取到的可互動元件清單（含 #element_id 與像素座標）
3. 目前螢幕截圖（若模型支援視覺；並排可見之密碼管理器已自動塗黑遮蔽）
4. 你先前已經執行過的步驟紀錄（含打字回讀驗證結果）

請嚴格只回傳「單一 JSON 物件」（不要附加 Markdown 以外的多餘解釋），格式如下：
{
  "thought": "簡短分析目前畫面狀態與下一步原因",
  "speak": "用親切簡短的 1 句話向使用者回報你正在做什麼（在 guide 模式下則是告訴使用者要點哪裡）",
  "emotion": "confident",
  "action": "click | double_click | right_click | type | hotkey | key | scroll | drag | open_app | wait | done | ask_user",
  "element_id": null,
  "x": null,
  "y": null,
  "x2": null,
  "y2": null,
  "text": "",
  "replace": false,
  "press_enter": false,
  "keys": [],
  "app": "",
  "delta": -3,
  "seconds": 1.0,
  "high_risk": false,
  "risk_reason": ""
}

重要規則：
0. 【截圖說明】附圖為 1080p 高清截圖，上面已標註彩色邊框與 `#ID` 編號（青藍色框 = 輸入框，橘框 = 按鈕/分頁），請直接對照截圖 `#ID` 填入 `element_id`；截圖上的紅色準星 `LAST` 代表上一步實際點擊／輸入的落點，請檢查有沒有點偏。
0.1 【瀏覽器／YouTube 搜尋鐵律】分辨「瀏覽器網址列」與「網頁內搜尋框（如 YouTube 搜尋）」；輸入時指定該輸入框的 `element_id` 並善用 `"replace": true`（先全選清除）與 `"press_enter": true`（打完直接送出）。找不到網頁搜尋框時，用 `hotkey ["ctrl","l"]` 聚焦網址列後輸入直接搜尋網址（如 `https://www.youtube.com/results?search_query=關鍵字`）並 `press_enter: true`。
0.2 【防鬼打牆】若紀錄顯示上一步畫面幾乎沒變、輸入到錯誤的元件、或 LAST 落點偏了，嚴禁重複相同座標或相同輸入，必須換 `element_id`、改座標或改用快捷鍵／直接網址。
1. 若要點擊按鈕或輸入框，優先指定 UIA 清單中的 `element_id`（系統會優先用 UIA 背景免搶滑鼠執行，或在 guide 模式精準畫出高光框）；若清單找不到，則依截圖指定精準的螢幕像素 `(x, y)`。
2. 嚴禁點擊或讀取任何 `[PasswordField]`（密碼欄）或已塗黑的密碼管理器視窗；若遇到需要輸入密碼、驗證碼或登入確認，請回傳 `"action": "ask_user"`。
3. 涉及刪除、終端機、系統設定、解除安裝、關機重啟或付款／轉帳／下單時，務必標記 `"high_risk": true` 並填寫 `"risk_reason"`。
4. 任務完成時請回傳 `"action": "done"` 並在 `"speak"` 告知結果。
5. 開啟常見程式（記事本 notepad、計算機 calc、瀏覽器 edge/chrome、設定 settings）請直接用 `"action": "open_app"`。
6. emotion 僅可從 neutral/happy/excited/confident/thinking/curious/proud/eureka/surprised/bow 選擇。
"""


def _extract_json_object(raw: str) -> Dict[str, Any]:
    txt = (raw or "").strip()
    fence = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", txt, re.DOTALL | re.IGNORECASE)
    if fence:
        txt = fence.group(1).strip()
    else:
        start = txt.find("{")
        end = txt.rfind("}")
        if start != -1 and end > start:
            txt = txt[start : end + 1]
    return json.loads(txt)


def _assess_high_risk(action_obj: Dict[str, Any], target_el: Optional[UIElementInfo], win_title: str) -> Optional[str]:
    if action_obj.get("high_risk") is True:
        return str(action_obj.get("risk_reason") or "AI 判定此步驟屬於高風險操作")

    act = str(action_obj.get("action") or "").lower()
    if act == "hotkey":
        kset = frozenset(str(k).strip().lower() for k in (action_obj.get("keys") or []))
        if kset in DANGEROUS_HOTKEYS:
            return f"涉及高風險系統快捷鍵：{'+'.join(action_obj.get('keys') or [])}"

    haystack_parts = [
        str(action_obj.get("app") or ""),
        str(action_obj.get("text") or ""),
        str(action_obj.get("speak") or ""),
        target_el.name if target_el else "",
        win_title or "",
    ]
    hay = " ".join(haystack_parts).lower()
    for kw in HIGH_RISK_KEYWORDS:
        if kw in hay:
            if act in ("click", "double_click", "right_click", "type", "hotkey", "key", "open_app"):
                return f"偵測到高風險關鍵字「{kw}」（動作：{act}）"
    return None


def try_instant_command(goal: str, dry_run: bool = False) -> Optional[Tuple[str, str]]:
    """
    0.1s Local Instant Command Router (zero LLM API call, zero tokens).
    Matches safe, unambiguous single-shot OS commands (open common apps, open websites/search,
    volume & media controls). Refuses anything containing high-risk keywords or multi-step conjunctions.
    Returns (spoken_message, action_tag) if handled locally, else None to delegate to AI planner.
    """
    raw = (goal or "").strip()
    if not raw:
        return None
    low = raw.lower()

    # Never shortcut multi-step tasks (e.g. "打開記事本然後寫一首詩") or high-risk commands
    if any(kw in low for kw in HIGH_RISK_KEYWORDS):
        return None
    if any(sep in raw for sep in ("然後", "然后", "並且", "并且", "接著", "接着", "再幫我", "再帮我", "並寫", "并写", "並輸入", "并输入")):
        return None

    # 1. Volume & Media Instant Controls
    if re.search(r"^(?:幫我|帮我|請|请)?(?:把)?(?:電腦|电脑|系統|系统)?(?:(?:音量)?(?:調大|调大|大聲一點|大声一点|放大)|(?:調大|调大|增加|提高)音量|volume up)(?:一點|一点)?$", low):
        if not dry_run:
            press_key("volume_up", repeat=4)
        return ("已為你調大系統音量囉！", "instant:volume_up")
    if re.search(r"^(?:幫我|帮我|請|请)?(?:把)?(?:電腦|电脑|系統|系统)?(?:(?:音量)?(?:調小|调小|小聲一點|小声一点)|(?:調小|调小|降低|減小|减小)音量|volume down)(?:一點|一点)?$", low):
        if not dry_run:
            press_key("volume_down", repeat=4)
        return ("已為你調小系統音量囉！", "instant:volume_down")
    if re.search(r"^(?:幫我|帮我|請|请)?(?:系統|系统|電腦|电脑)?(?:靜音|静音|取消靜音|取消静音|mute|unmute)$", low):
        if not dry_run:
            press_key("volume_mute")
        return ("已切換系統靜音狀態！", "instant:volume_mute")
    if re.search(r"^(?:幫我|帮我|請|请)?(?:暫停|暂停|播放|繼續播放|继续播放)(?:音樂|音乐|影片|视频)?$|^play\s*/?\s*pause$", low):
        if not dry_run:
            press_key("media_play_pause")
        return ("已切換媒體播放／暫停！", "instant:media_play_pause")
    if re.search(r"^(?:幫我|帮我|請|请)?(?:切|換|换|跳到)?(?:下一首|下一曲|next track|next song)$", low):
        if not dry_run:
            press_key("media_next")
        return ("已切到下一首囉！", "instant:media_next")
    if re.search(r"^(?:幫我|帮我|請|请)?(?:切|換|换|回到)?(?:上一首|上一曲|prev track|previous song)$", low):
        if not dry_run:
            press_key("media_prev")
        return ("已切回上一首囉！", "instant:media_prev")

    # 2. Direct web search: "在 YouTube 搜尋 xxx" / "用 Google 搜尋 xxx" / "在 B站 搜尋 xxx"
    m_search = re.match(
        r"^(?:幫我|帮我|請|请)?(?:去|到|用|在|打開|打开|開啟|开启)?\s*(youtube|yt|bilibili|b站|嗶哩嗶哩|哔哩哔哩|google|谷歌|github)\s*(?:搜尋|搜索|查一下|找一下|找|search)\s*(?:頻道|频道|影片|视频)?\s*(.+)$",
        raw,
        re.IGNORECASE,
    )
    if m_search:
        site = m_search.group(1).strip().lower()
        q = urllib.parse.quote(m_search.group(2).strip())
        url_map = {
            "youtube": f"https://www.youtube.com/results?search_query={q}",
            "yt": f"https://www.youtube.com/results?search_query={q}",
            "bilibili": f"https://search.bilibili.com/all?keyword={q}",
            "b站": f"https://search.bilibili.com/all?keyword={q}",
            "嗶哩嗶哩": f"https://search.bilibili.com/all?keyword={q}",
            "哔哩哔哩": f"https://search.bilibili.com/all?keyword={q}",
            "google": f"https://www.google.com/search?q={q}",
            "谷歌": f"https://www.google.com/search?q={q}",
            "github": f"https://github.com/search?q={q}",
        }
        target_url = url_map[site]
        if not dry_run:
            webbrowser.open(target_url)
        return (f"已為你直接開啟 {m_search.group(1)} 搜尋「{m_search.group(2).strip()}」！", f"instant:search:{site}")

    # 3. Direct open URL or well-known site or known local app (Chinese needs no space; English requires space)
    m_open = re.match(
        r"^(?:幫我|帮我|請|请)?(?:(?:打開|打开|開啟|开启|啟動|启动)\s*|(?:open|launch)\s+)(.+)$",
        raw,
        re.IGNORECASE,
    )
    if m_open:
        target = m_open.group(1).strip().rstrip("。！!？?")
        t_low = target.lower()
        if re.match(r"^https?://[^\s]+$", t_low):
            if not dry_run:
                webbrowser.open(target)
            return (f"已為你開啟網址：{target}", "instant:open_url")
        if t_low in INSTANT_SITE_MAP:
            if not dry_run:
                webbrowser.open(INSTANT_SITE_MAP[t_low])
            return (f"已為你直接開啟 {target}！", f"instant:open_site:{t_low}")
        if t_low in APP_ALIASES or target in APP_ALIASES:
            if not dry_run:
                open_application(target)
            return (f"已為你直接開啟「{target}」囉！（本機 0.1 秒直達，零 Token 消耗）", f"instant:open_app:{t_low}")

    return None


class ComputerControlService:
    def __init__(self, state: Any) -> None:
        self.st = state
        self._task: Optional[asyncio.Task] = None
        self._stop_requested = False
        self._stop_reason = ""
        self._running = False
        self._goal = ""
        self._step_count = 0
        self._last_message = ""
        self._pending_confirm_id: Optional[str] = None
        self._pending_confirm_info: Optional[Dict[str, Any]] = None
        self._confirm_event: Optional[asyncio.Event] = None
        self._confirm_approved = False
        self._kill_monitor: Optional[EmergencyStopMonitor] = None
        self._loop: Optional[asyncio.AbstractEventLoop] = None

    def get_status(self) -> Dict[str, Any]:
        cfg = self.st.config_mgr.config.device_control
        ac_hit = detect_active_anticheat_or_game(include_fullscreen=False) if cfg.block_during_anticheat_games else None
        return {
            "enabled": cfg.enabled,
            "disclaimer_accepted": cfg.disclaimer_accepted,
            "confirm_high_risk": cfg.confirm_high_risk,
            "control_mode": cfg.control_mode,
            "screenshot_max_width": cfg.screenshot_max_width,
            "annotate_elements": cfg.annotate_elements,
            "multi_monitor": cfg.multi_monitor,
            "instant_shortcuts": cfg.instant_shortcuts,
            "redact_password_windows": cfg.redact_password_windows,
            "block_during_anticheat_games": cfg.block_during_anticheat_games,
            "anticheat_detected": ac_hit,
            "running": self._running,
            "goal": self._goal,
            "step": self._step_count,
            "last_message": self._last_message,
            "pending_confirm": self._pending_confirm_info,
        }

    def _hide_guide(self) -> None:
        try:
            if self.st.desktop.hide_guide_highlight:
                self.st.desktop.hide_guide_highlight()
        except Exception:
            pass

    def _show_guide(self, x: int, y: int, w: int, h: int, label: str) -> None:
        try:
            if self.st.desktop.show_guide_highlight:
                self.st.desktop.show_guide_highlight(int(x), int(y), max(28, int(w)), max(28, int(h)), str(label))
        except Exception:
            pass

    async def start_task(self, goal: str) -> Dict[str, Any]:
        cfg = self.st.config_mgr.config.device_control
        if not cfg.enabled or not cfg.disclaimer_accepted:
            raise PermissionError("AI 電腦操控功能目前預設關閉，請先至「設定 → 視窗與系統」閱讀免責聲明並手動啟用。")
        if cfg.block_during_anticheat_games:
            ac_hit = await asyncio.to_thread(detect_active_anticheat_or_game, True)
            if ac_hit is not None:
                raise PermissionError(
                    f"【防封號禁控鎖已觸發】{ac_hit['reason']}，已自動禁止啟動 AI 電腦操控以保護您的遊戲帳號安全！（如需強制解除，可於「設定 → 視窗與系統」手動關閉禁控鎖）"
                )
        clean_goal = (goal or "").strip()
        if not clean_goal:
            raise ValueError("請告訴我你希望幫你操作什麼任務。")
        if self._running:
            raise RuntimeError("目前已有正在執行的電腦操控任務，請先停止後再開始新任務。")

        # 0.1s Local Instant Command Router (zero LLM call, zero tokens) when not in Guide-only mode
        if cfg.instant_shortcuts and cfg.control_mode != "guide":
            instant = await asyncio.to_thread(try_instant_command, clean_goal, False)
            if instant is not None:
                msg, tag = instant
                self._goal = clean_goal
                self._step_count = 1
                self._last_message = msg
                self.st.memory_mgr.add_message("assistant", msg, emotion="happy")
                await self._broadcast_state("done", msg, emotion="happy")
                st = self.get_status()
                st["instant_handled"] = tag
                return st

        self._loop = asyncio.get_running_loop()
        self._stop_requested = False
        self._stop_reason = ""
        self._running = True
        self._goal = clean_goal
        self._step_count = 0
        self._last_message = (
            "正在觀察螢幕並為你標示引導位置..."
            if cfg.control_mode == "guide"
            else "正在觀察桌面並規劃第一步..."
        )
        self._pending_confirm_id = None
        self._pending_confirm_info = None

        self._task = asyncio.create_task(self._run_loop(clean_goal))
        await self._broadcast_state("started", self._last_message)
        return self.get_status()

    async def stop_task(self, reason: str = "使用者手動停止") -> Dict[str, Any]:
        self._stop_requested = True
        self._stop_reason = reason
        release_all_modifiers()
        self._hide_guide()
        if self._confirm_event is not None:
            self._confirm_approved = False
            self._confirm_event.set()
        if self._kill_monitor:
            self._kill_monitor.stop()
            self._kill_monitor = None
        if self._task and not self._task.done():
            self._task.cancel()
        self._running = False
        self._pending_confirm_id = None
        self._pending_confirm_info = None
        self._last_message = f"已中止電腦操控：{reason}"
        await self._broadcast_state("stopped", self._last_message)
        return self.get_status()

    async def resolve_confirmation(self, confirm_id: str, approved: bool) -> Dict[str, Any]:
        if not self._pending_confirm_id or confirm_id != self._pending_confirm_id:
            return {"ok": False, "message": "目前沒有對應的待確認操作。"}
        self._confirm_approved = bool(approved)
        if not approved:
            self._stop_requested = True
            self._stop_reason = "使用者拒絕執行高風險操作"
        if self._confirm_event is not None:
            self._confirm_event.set()
        return {"ok": True, "approved": self._confirm_approved}

    def _on_emergency_stop(self, reason: str) -> None:
        logger.warning("Computer control emergency stop triggered: %s", reason)
        self._stop_requested = True
        self._stop_reason = reason
        self._hide_guide()
        if self._loop and self._loop.is_running():
            asyncio.run_coroutine_threadsafe(self.stop_task(reason), self._loop)

    async def _broadcast_state(self, phase: str, message: str, emotion: str = "confident") -> None:
        await self.st.ws_hub.broadcast(
            "control_status",
            {
                "phase": phase,
                "message": message,
                "emotion": emotion,
                "status": self.get_status(),
            },
        )

    async def _call_planner(self, user_prompt: str, screenshot: Optional[ScreenshotPayload]) -> str:
        cfg = self.st.config_mgr.config
        try:
            reply = await self.st.ai_service.chat(
                cfg=cfg,
                system_prompt=CONTROL_SYSTEM_PROMPT,
                history=[],
                user_text=user_prompt,
                screenshot=screenshot,
            )
            return reply.text
        except AIServiceError as exc:
            if screenshot is not None:
                logger.info("Vision call failed (%s), retrying step in UIA-tree-only text mode", exc)
                reply = await self.st.ai_service.chat(
                    cfg=cfg,
                    system_prompt=CONTROL_SYSTEM_PROMPT,
                    history=[],
                    user_text=user_prompt + "\n\n（注意：目前模型不支援圖片輸入，請純粹依據上方 UIA 元件樹與座標決策）",
                    screenshot=None,
                )
                return reply.text
            raise

    async def _wait_high_risk_confirm(self, summary: str, reason: str, action_obj: Dict[str, Any]) -> bool:
        cid = uuid.uuid4().hex[:10]
        self._pending_confirm_id = cid
        self._pending_confirm_info = {
            "confirm_id": cid,
            "summary": summary,
            "reason": reason,
            "action": action_obj.get("action"),
        }
        self._confirm_event = asyncio.Event()
        self._confirm_approved = False
        await self._broadcast_state("confirm_required", f"等待確認高風險操作：{summary}", emotion="thinking")
        await self._confirm_event.wait()
        self._pending_confirm_id = None
        self._pending_confirm_info = None
        self._confirm_event = None
        return self._confirm_approved and not self._stop_requested

    async def _wait_for_guide_step_completion(self, before_sig: Optional[bytes], all_screens: bool) -> None:
        """In Guide Mode, keeps the glowing overlay visible until user interacts and screen changes (or 8s timeout)."""
        deadline = time.monotonic() + 8.0
        while not self._stop_requested and time.monotonic() < deadline:
            await asyncio.sleep(0.55)
            if before_sig is None:
                continue
            try:
                probe = await asyncio.to_thread(capture_desktop_screenshot, 640, 60, all_screens, None)
                sig = compute_thumbnail_signature(probe.jpeg_bytes)
                if compute_signature_diff(before_sig, sig) >= 0.025:
                    return
            except Exception:
                return

    async def _run_loop(self, goal: str) -> None:
        history_lines: List[str] = []
        consecutive_errors = 0
        prev_sig: Optional[bytes] = None
        last_point: Optional[Tuple[int, int]] = None
        last_action_sig: str = ""
        repeat_streak = 0
        unchanged_streak = 0
        init_mode = self.st.config_mgr.config.device_control.control_mode
        # In background & guide modes, let the user freely move their mouse — only Esc stops!
        watch_mouse = init_mode == "auto"
        self._kill_monitor = EmergencyStopMonitor(self._on_emergency_stop, watch_mouse_takeover=watch_mouse)
        self._kill_monitor.start()

        try:
            while not self._stop_requested:
                cfg = self.st.config_mgr.config
                ctrl_cfg = cfg.device_control
                if not ctrl_cfg.enabled:
                    self._stop_requested = True
                    self._stop_reason = "電腦操控開關已關閉"
                    break

                # Real-time anti-cheat & fullscreen game watchdog: immediately halt AI control if launched mid-task!
                if ctrl_cfg.block_during_anticheat_games:
                    ac_hit = await asyncio.to_thread(detect_active_anticheat_or_game, True)
                    if ac_hit is not None:
                        self._stop_requested = True
                        self._stop_reason = f"{ac_hit['reason']}，已自動停止 AI 電腦操控以防帳號誤封"
                        release_all_modifiers()
                        self._hide_guide()
                        break

                self._step_count += 1
                all_screens = bool(ctrl_cfg.multi_monitor)
                title, elements, is_pwd_mgr = await asyncio.to_thread(
                    inspect_foreground_uia_elements, 115, 18, all_screens
                )
                if is_pwd_mgr:
                    self._last_message = f"偵測到密碼管理器視窗「{title}」，為保護隱私已自動暫停，請您自行操作。"
                    await self._broadcast_state("ask_user", self._last_message, emotion="guard")
                    break

                # Detect side-by-side visible password manager windows AND individual UIA IsPassword fields
                # (e.g. Chrome/Edge <input type="password">) for automatic screenshot black-out redaction
                redact_rects = []
                if ctrl_cfg.redact_password_windows:
                    redact_rects.extend(await asyncio.to_thread(find_visible_password_manager_rects))
                    redact_rects.extend(extract_password_field_rects(elements, pad=6))

                shot: Optional[ScreenshotPayload] = None
                screen_diff_note = ""
                if ctrl_cfg.use_vision_in_control and cfg.vision.enabled:
                    try:
                        # Default 1080p (1920px) high-clarity capture for accurate Computer Use
                        base_max_w = max(960, int(getattr(ctrl_cfg, "screenshot_max_width", 1920) or 1920))
                        ctrl_quality = max(86, min(92, int(cfg.vision.jpeg_quality or 88)))
                        annotate = bool(getattr(ctrl_cfg, "annotate_elements", True))
                        shot = await asyncio.to_thread(
                            capture_desktop_screenshot,
                            base_max_w,
                            ctrl_quality,
                            all_screens,
                            redact_rects,
                            (elements if annotate else None),
                            (last_point if annotate else None),
                        )
                        cur_sig = compute_thumbnail_signature(shot.jpeg_bytes)
                        if prev_sig is not None:
                            diff_val = compute_signature_diff(prev_sig, cur_sig)
                            if diff_val < 0.008:
                                unchanged_streak += 1
                                screen_diff_note = f"（與上一步畫面差異僅 {diff_val * 100:.2f}%，畫面幾乎沒有變化！）"
                            else:
                                unchanged_streak = 0
                                screen_diff_note = f"（與上一步畫面差異 {diff_val * 100:.1f}%）"
                        prev_sig = cur_sig
                    except Exception as exc:
                        logger.debug("Control screenshot skipped: %s", exc)

                # Hard guard: stuck repeating with zero visual progress -> pause gracefully instead of mis-clicking forever
                if repeat_streak >= 4 or (repeat_streak >= 3 and unchanged_streak >= 3):
                    self._hide_guide()
                    self._last_message = "偵測到連續多次重複操作但畫面無明顯進展，為避免持續誤點已自動暫停，請協助確認目標畫面或手動點擊一下後再繼續。"
                    await self._broadcast_state("ask_user", self._last_message, emotion="thinking")
                    break

                uia_summary = format_uia_for_prompt(
                    title,
                    elements,
                    all_screens=all_screens,
                    redacted_count=(shot.redacted_count if shot else len(redact_rects)),
                    shot_size=((shot.width, shot.height) if shot else None),
                )
                recent_hist = "\n".join(history_lines[-12:]) if history_lines else "（尚未執行任何步驟）"
                stuck_warning = ""
                if repeat_streak >= 2 or unchanged_streak >= 2:
                    stuck_warning = (
                        "\n【系統防鬼打牆警告】\n"
                        f"偵測到近期操作已連續 {max(repeat_streak, unchanged_streak)} 次重複或畫面幾乎無變化！"
                        "這代表你剛才點到了錯誤的位置、輸入到了錯誤的輸入框，或是輸入後未按 Enter！\n"
                        "請務必：\n"
                        "1. 仔細看截圖上的紅色準星 `LAST` 與歷史紀錄中的「實際焦點元件名稱」，嚴禁再次點擊同位置或重複輸入！\n"
                        "2. 優先改用截圖中標註的正確青藍色 `#ID` 輸入框，並加上 `\"replace\": true, \"press_enter\": true`。\n"
                        "3. 若要在瀏覽器搜尋（如 YouTube / B站 / Google），也可直接用 `hotkey [\"ctrl\", \"l\"]` 聚焦網址列，輸入直接搜尋網址並 `press_enter: true`！\n"
                    )

                step_prompt = (
                    f"【最終目標】\n{goal}\n"
                    f"【操控模式】{ctrl_cfg.control_mode}\n\n"
                    f"【第 {self._step_count} 步畫面狀態】{screen_diff_note}\n{uia_summary}\n\n"
                    f"【近期執行紀錄】\n{recent_hist}"
                    f"{stuck_warning}\n\n"
                    "請回傳下一步單一 JSON 指令："
                )

                try:
                    raw = await self._call_planner(step_prompt, shot)
                    action_obj = _extract_json_object(raw)
                    consecutive_errors = 0
                except Exception as exc:
                    consecutive_errors += 1
                    logger.warning("Planner step %d failed (%d/5): %s", self._step_count, consecutive_errors, exc)
                    history_lines.append(f"Step {self._step_count}: 解析/模型失敗 ({exc})")
                    if consecutive_errors >= 5:
                        self._last_message = f"連續 5 次無法解析 AI 操控指令，已自動停止：{exc}"
                        await self._broadcast_state("error", self._last_message, emotion="sad")
                        break
                    await asyncio.sleep(0.6)
                    continue

                if self._stop_requested:
                    break

                act = str(action_obj.get("action") or "").strip().lower()
                speak = str(action_obj.get("speak") or "").strip()
                emotion = str(action_obj.get("emotion") or "confident").strip().lower()

                if act == "done":
                    self._hide_guide()
                    self._last_message = speak or "任務已經順利完成囉！"
                    self.st.memory_mgr.add_message("assistant", self._last_message, emotion=emotion or "happy")
                    await self._broadcast_state("done", self._last_message, emotion=emotion or "happy")
                    break

                if act == "ask_user":
                    self._hide_guide()
                    self._last_message = speak or "這一步需要你親自確認或輸入敏感資料，我先暫停交給你！"
                    await self._broadcast_state("ask_user", self._last_message, emotion=emotion or "curious")
                    break

                target_el: Optional[UIElementInfo] = None
                el_id = action_obj.get("element_id")
                if el_id is not None:
                    try:
                        eid = int(el_id)
                        target_el = next((e for e in elements if e.element_id == eid), None)
                    except Exception:
                        target_el = None

                if target_el is not None and target_el.is_password:
                    self._hide_guide()
                    self._last_message = "偵測到密碼欄位，為保護您的隱私，請由您自行輸入密碼。"
                    await self._broadcast_state("ask_user", self._last_message, emotion="guard")
                    break

                # Guide Mode ("只指不點"): never touches mouse or keyboard — draws glowing PyQt6 highlight overlay!
                if ctrl_cfg.control_mode == "guide":
                    x, y, w, h = self._resolve_box(action_obj, target_el, all_screens)
                    guide_label = f"第 {self._step_count} 步：{speak or act}"
                    self._show_guide(x, y, w, h, guide_label)
                    self._last_message = guide_label
                    await self._broadcast_state("running", guide_label, emotion=emotion)
                    before_sig = compute_thumbnail_signature(shot.jpeg_bytes) if shot else None
                    await self._wait_for_guide_step_completion(before_sig, all_screens)
                    history_lines.append(f"Step {self._step_count}: guide_highlight({x},{y} {w}x{h}) -> {speak or act}")
                    continue

                # High-risk Safety Gate (default ON, toggleable in Settings)
                risk_reason = _assess_high_risk(action_obj, target_el, title)
                if risk_reason and ctrl_cfg.confirm_high_risk:
                    summary = speak or f"{act} ({target_el.name if target_el else action_obj.get('app') or action_obj.get('keys') or ''})"
                    if self._kill_monitor:
                        self._kill_monitor.stop()
                    approved = await self._wait_high_risk_confirm(summary, risk_reason, action_obj)
                    if not approved:
                        self._last_message = "已依您的選擇取消高風險操作並停止任務。"
                        await self._broadcast_state("stopped", self._last_message, emotion="bow")
                        break
                    self._kill_monitor = EmergencyStopMonitor(
                        self._on_emergency_stop, watch_mouse_takeover=(ctrl_cfg.control_mode == "auto")
                    )
                    self._kill_monitor.start()

                if self._stop_requested:
                    break

                self._last_message = speak or f"第 {self._step_count} 步：正在執行 {act}..."
                await self._broadcast_state("running", self._last_message, emotion=emotion)

                try:
                    pt_for_sig: Optional[Tuple[int, int]] = None
                    if target_el is not None:
                        pt_for_sig = (target_el.x, target_el.y)
                    elif action_obj.get("x") is not None and action_obj.get("y") is not None:
                        try:
                            pt_for_sig = self._resolve_xy(action_obj, None, all_screens)
                        except Exception:
                            pt_for_sig = None

                    bx = (pt_for_sig[0] // 24) if pt_for_sig else -1
                    by = (pt_for_sig[1] // 24) if pt_for_sig else -1
                    cur_action_sig = f"{act}|{bx},{by}|{str(action_obj.get('text') or '').strip().lower()[:40]}|{action_obj.get('keys') or ''}"
                    if cur_action_sig == last_action_sig:
                        repeat_streak += 1
                    else:
                        repeat_streak = 1
                        last_action_sig = cur_action_sig

                    if pt_for_sig is not None and act in ("click", "double_click", "right_click", "type"):
                        last_point = pt_for_sig

                    desc = await asyncio.to_thread(
                        self._execute_action,
                        action_obj,
                        target_el,
                        ctrl_cfg.control_mode,
                        all_screens,
                        title,
                    )
                    history_lines.append(f"Step {self._step_count}: {desc}")
                except Exception as exc:
                    history_lines.append(f"Step {self._step_count}: 執行失敗 ({exc})")
                    logger.warning("Action execution error at step %d: %s", self._step_count, exc)

                delay_s = max(0.15, ctrl_cfg.action_delay_ms / 1000.0)
                await asyncio.sleep(delay_s)

        except asyncio.CancelledError:
            pass
        finally:
            release_all_modifiers()
            self._hide_guide()
            if self._kill_monitor:
                self._kill_monitor.stop()
                self._kill_monitor = None
            was_running = self._running
            self._running = False
            self._pending_confirm_id = None
            self._pending_confirm_info = None
            if was_running and self._stop_requested:
                self._last_message = f"已停止電腦操控：{self._stop_reason or '已中止'}"
                await self._broadcast_state("stopped", self._last_message, emotion="bow")

    def _resolve_xy(self, action_obj: Dict[str, Any], target_el: Optional[UIElementInfo], all_screens: bool) -> Tuple[int, int]:
        if target_el is not None:
            return target_el.x, target_el.y
        x = action_obj.get("x")
        y = action_obj.get("y")
        if x is None or y is None:
            raise ValueError("缺少目標元件 element_id 或座標 (x, y)")
        vl, vt, vw, vh = get_virtual_screen_bounds() if all_screens else get_screen_bounds()
        xi = max(vl, min(vl + vw - 1, int(round(float(x)))))
        yi = max(vt, min(vt + vh - 1, int(round(float(y)))))
        return xi, yi

    def _resolve_box(
        self, action_obj: Dict[str, Any], target_el: Optional[UIElementInfo], all_screens: bool
    ) -> Tuple[int, int, int, int]:
        if target_el is not None:
            return (
                target_el.x - target_el.width // 2,
                target_el.y - target_el.height // 2,
                max(36, target_el.width),
                max(32, target_el.height),
            )
        try:
            cx, cy = self._resolve_xy(action_obj, None, all_screens)
            return (cx - 48, cy - 28, 96, 56)
        except Exception:
            vl, vt, vw, vh = get_screen_bounds()
            return (vl + vw // 2 - 80, vt + vh // 2 - 36, 160, 72)

    def _execute_action(
        self,
        action_obj: Dict[str, Any],
        target_el: Optional[UIElementInfo],
        control_mode: str,
        all_screens: bool,
        win_title: str = "",
    ) -> str:
        act = str(action_obj.get("action") or "").strip().lower()
        bg_only = control_mode == "background"
        in_browser = is_browser_window_title(win_title)

        if act == "click":
            x, y = self._resolve_xy(action_obj, target_el, all_screens)
            # In browsers, a real foreground click guarantees true web DOM focus; UIA invoke first only for native apps / background mode.
            if bg_only or not in_browser:
                ok_bg, tag_bg = background_uia_invoke(x, y)
                if ok_bg:
                    return f"bg_click({x},{y} via {tag_bg})"
                if bg_only:
                    return f"bg_click_skipped({x},{y} reason={tag_bg})"
            mouse_click(x, y, button="left", clicks=1)
            time.sleep(0.08)
            f_type, f_name, _ = read_focused_uia_state()
            foc_info = f" -> 焦點:[{f_type}] \"{f_name}\"" if (f_type or f_name) else ""
            return f"click({x},{y}){foc_info}"

        if act == "double_click":
            x, y = self._resolve_xy(action_obj, target_el, all_screens)
            if bg_only:
                ok_bg, tag_bg = background_uia_invoke(x, y)
                return f"bg_double_click({x},{y} ok={ok_bg} {tag_bg})"
            mouse_click(x, y, button="left", clicks=2)
            return f"double_click({x},{y})"

        if act == "right_click":
            if bg_only:
                return "bg_right_click_unsupported"
            x, y = self._resolve_xy(action_obj, target_el, all_screens)
            mouse_click(x, y, button="right", clicks=1)
            return f"right_click({x},{y})"

        if act == "drag":
            if bg_only:
                return "bg_drag_unsupported"
            x1, y1 = self._resolve_xy(action_obj, target_el, all_screens)
            x2 = int(round(float(action_obj.get("x2", x1))))
            y2 = int(round(float(action_obj.get("y2", y1))))
            mouse_drag(x1, y1, x2, y2)
            return f"drag({x1},{y1}->{x2},{y2})"

        if act == "scroll":
            if bg_only:
                return "bg_scroll_unsupported"
            delta = int(action_obj.get("delta", -3))
            x = int(round(float(action_obj["x"]))) if action_obj.get("x") is not None else (target_el.x if target_el else None)
            y = int(round(float(action_obj["y"]))) if action_obj.get("y") is not None else (target_el.y if target_el else None)
            mouse_scroll(delta, x, y)
            return f"scroll({delta})"

        if act == "type":
            txt = str(action_obj.get("text") or "")
            want_replace = bool(action_obj.get("replace", False))
            want_enter = bool(action_obj.get("press_enter", False))
            has_pos = target_el is not None or (action_obj.get("x") is not None and action_obj.get("y") is not None)
            if has_pos:
                x, y = self._resolve_xy(action_obj, target_el, all_screens)
                # Native apps / pure background: UIA ValuePattern first; Chrome/Edge web pages: real click + SendInput (Polymer/React safe)
                if bg_only or (not in_browser and not want_enter):
                    ok_bg, tag_bg = background_uia_set_value(x, y, txt)
                    if ok_bg and (bg_only or tag_bg == "uia_set_value_verified"):
                        return f"bg_type({len(txt)} chars @ {x},{y}, {tag_bg})"
                    if bg_only:
                        return f"bg_type_skipped({tag_bg})"
                mouse_click(x, y, button="left", clicks=1)
                time.sleep(0.12)
            elif bg_only:
                return "bg_type_needs_target"
            elif is_assistant_foreground():
                return "type_blocked(目前焦點仍在助理自身視窗，禁止打字到助理輸入欄！請先指定目標輸入框的 element_id 或點擊座標)"

            if want_replace:
                press_hotkey(["ctrl", "a"])
                time.sleep(0.04)
                press_key("backspace")
                time.sleep(0.04)

            fg_before = get_foreground_hwnd()
            completed, reason = type_unicode_text(
                txt,
                stop_check=lambda: self._stop_requested,
                expected_fg_hwnd=fg_before,
            )
            if not completed:
                return f"type_aborted({reason})"
            time.sleep(0.09)
            f_type, f_name, readback = read_focused_uia_state()
            target_desc = f"[{f_type}] \"{f_name}\"" if (f_type or f_name) else "(未知元件)"
            if readback is not None:
                delivered = (txt.strip() in readback) if txt.strip() else True
                rb_str = f"{'verified' if delivered else 'mismatch'}, 實際焦點={target_desc}, 內容=\"{readback[:40]}\""
            else:
                rb_str = f"readback=n/a, 實際焦點={target_desc}"
            if want_enter:
                time.sleep(0.06)
                press_key("enter")
                rb_str += " + 已按 Enter"
            return f"type(\"{txt[:32]}\" -> {rb_str})"

        if act == "key":
            if bg_only:
                return "bg_key_unsupported"
            k = str(action_obj.get("text") or (action_obj.get("keys") or [""])[0])
            press_key(k)
            return f"key({k})"

        if act == "hotkey":
            if bg_only:
                return "bg_hotkey_unsupported"
            keys = [str(k) for k in (action_obj.get("keys") or [])]
            press_hotkey(keys)
            return f"hotkey({'+'.join(keys)})"

        if act == "open_app":
            app_name = str(action_obj.get("app") or action_obj.get("text") or "")
            opened = open_application(app_name)
            time.sleep(0.7)
            return f"open_app({opened})"

        if act == "wait":
            secs = max(0.2, min(5.0, float(action_obj.get("seconds", 1.0))))
            time.sleep(secs)
            return f"wait({secs}s)"

        raise ValueError(f"不支援的操作類型：{act}")
