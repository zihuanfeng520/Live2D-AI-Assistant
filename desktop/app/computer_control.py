"""Autonomous Windows Computer Control Agent (Plan B: Vision + Windows UIA + SendInput).

Features:
- Works with ALL configured AI providers (Gemini, DeepSeek, OpenAI, OpenRouter, Local Ollama/LM Studio, Custom)
  via universal structured JSON action output.
- Automatic graceful fallback to UIA-tree-only mode if a text-only model rejects image payloads.
- NO artificial step limit — runs until task completion, ask_user, or emergency stop.
- High-risk Safety Gate with optional second confirmation modal (default ON, toggleable in Settings).
- Instant emergency stop via double-Esc / real human mouse/keyboard takeover or UI Stop button.
"""
from __future__ import annotations

import asyncio
import json
import logging
import re
import time
import uuid
from typing import Any, Dict, List, Optional

from app.ai_service import AIServiceError
from app.vision import ScreenshotPayload, capture_desktop_screenshot
from app.win32_control import (
    EmergencyStopMonitor,
    UIElementInfo,
    format_uia_for_prompt,
    get_screen_bounds,
    inspect_foreground_uia_elements,
    mouse_click,
    mouse_drag,
    mouse_scroll,
    open_application,
    press_hotkey,
    press_key,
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

CONTROL_SYSTEM_PROMPT = """你現在是「電腦操控執行引擎」，正在幫助使用者在 Windows 電腦上完成指定任務。
每一步你都會收到：
1. 使用者的最終目標
2. 目前前景視窗標題、螢幕解析度，以及 Windows UI Automation (UIA) 擷取到的可互動元件清單（含 #element_id 與像素座標）
3. 目前螢幕截圖（若模型支援視覺）
4. 你先前已經執行過的步驟紀錄

請嚴格只回傳「單一 JSON 物件」（不要附加 Markdown 以外的多餘解釋），格式如下：
{
  "thought": "簡短分析目前畫面狀態與下一步原因",
  "speak": "用親切簡短的 1 句話向使用者回報你正在做什麼（適合角色氣泡顯示）",
  "emotion": "confident",
  "action": "click | double_click | right_click | type | hotkey | key | scroll | drag | open_app | wait | done | ask_user",
  "element_id": null,
  "x": null,
  "y": null,
  "x2": null,
  "y2": null,
  "text": "",
  "keys": [],
  "app": "",
  "delta": -3,
  "seconds": 1.0,
  "high_risk": false,
  "risk_reason": ""
}

重要規則：
1. 若要點擊畫面上的按鈕或輸入框，優先指定 UIA 清單中的 `element_id`（系統會自動點到該元件中心）；若清單中找不到，則依截圖指定精準的螢幕像素 `(x, y)`。
2. 嚴禁點擊或讀取任何 `[PasswordField]`（密碼欄）或密碼管理器視窗；若遇到需要輸入密碼、驗證碼、雙重驗證或登入確認，請使用 `"action": "ask_user"` 交由使用者自行操作。
3. 若該步驟涉及刪除檔案、開啟終端機/系統設定、解除安裝、關機重啟、付款/轉帳/下單或修改敏感系統設定，請務必標記 `"high_risk": true` 並填寫 `"risk_reason"`。
4. 任務完成時請回傳 `"action": "done"` 並在 `"speak"` 告知使用者結果。
5. 若只需開啟常見程式（如記事本 notepad、計算機 calc、瀏覽器 edge/chrome、設定 settings），可直接用 `"action": "open_app", "app": "notepad"`，比慢慢找捷徑更快更穩。
6. emotion 僅可從 neutral/happy/excited/confident/thinking/curious/proud/eureka/surprised/bow 選擇。
"""


def _extract_json_object(raw: str) -> Dict[str, Any]:
    txt = (raw or "").strip()
    # Strip markdown fences if present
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
        return {
            "enabled": cfg.enabled,
            "disclaimer_accepted": cfg.disclaimer_accepted,
            "confirm_high_risk": cfg.confirm_high_risk,
            "running": self._running,
            "goal": self._goal,
            "step": self._step_count,
            "last_message": self._last_message,
            "pending_confirm": self._pending_confirm_info,
        }

    async def start_task(self, goal: str) -> Dict[str, Any]:
        cfg = self.st.config_mgr.config.device_control
        if not cfg.enabled or not cfg.disclaimer_accepted:
            raise PermissionError("AI 電腦操控功能目前預設關閉，請先至「設定 → 視窗與系統」閱讀免責聲明並手動啟用。")
        clean_goal = (goal or "").strip()
        if not clean_goal:
            raise ValueError("請告訴我你希望幫你操作什麼任務。")
        if self._running:
            raise RuntimeError("目前已有正在執行的電腦操控任務，請先停止後再開始新任務。")

        self._loop = asyncio.get_running_loop()
        self._stop_requested = False
        self._stop_reason = ""
        self._running = True
        self._goal = clean_goal
        self._step_count = 0
        self._last_message = "正在觀察桌面並規劃第一步..."
        self._pending_confirm_id = None
        self._pending_confirm_info = None

        self._task = asyncio.create_task(self._run_loop(clean_goal))
        await self._broadcast_state("started", self._last_message)
        return self.get_status()

    async def stop_task(self, reason: str = "使用者手動停止") -> Dict[str, Any]:
        self._stop_requested = True
        self._stop_reason = reason
        release_all_modifiers()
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

    async def _call_planner(
        self,
        user_prompt: str,
        screenshot: Optional[ScreenshotPayload],
    ) -> str:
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
            # Graceful automatic fallback for text-only / non-vision models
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

    async def _run_loop(self, goal: str) -> None:
        history_lines: List[str] = []
        consecutive_errors = 0
        self._kill_monitor = EmergencyStopMonitor(self._on_emergency_stop)
        self._kill_monitor.start()

        try:
            # No artificial step cap: continues until done, ask_user, stop, or 5 consecutive hard errors
            while not self._stop_requested:
                cfg = self.st.config_mgr.config
                if not cfg.device_control.enabled:
                    self._stop_requested = True
                    self._stop_reason = "電腦操控開關已關閉"
                    break

                self._step_count += 1
                title, elements, is_pwd_mgr = await asyncio.to_thread(inspect_foreground_uia_elements)
                if is_pwd_mgr:
                    self._last_message = f"偵測到密碼管理器視窗「{title}」，為保護隱私已自動暫停，請您自行操作。"
                    await self._broadcast_state("ask_user", self._last_message, emotion="guard")
                    break

                shot: Optional[ScreenshotPayload] = None
                if cfg.device_control.use_vision_in_control and cfg.vision.enabled:
                    try:
                        shot = await asyncio.to_thread(
                            capture_desktop_screenshot,
                            min(1280, cfg.vision.max_width),
                            min(78, cfg.vision.jpeg_quality),
                        )
                    except Exception as exc:
                        logger.debug("Control screenshot skipped: %s", exc)

                uia_summary = format_uia_for_prompt(title, elements)
                recent_hist = "\n".join(history_lines[-12:]) if history_lines else "（尚未執行任何步驟）"
                step_prompt = (
                    f"【最終目標】\n{goal}\n\n"
                    f"【第 {self._step_count} 步畫面狀態】\n{uia_summary}\n\n"
                    f"【近期執行紀錄】\n{recent_hist}\n\n"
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
                    self._last_message = speak or "任務已經順利完成囉！"
                    self.st.memory_mgr.add_message("assistant", self._last_message, emotion=emotion or "happy")
                    await self._broadcast_state("done", self._last_message, emotion=emotion or "happy")
                    break

                if act == "ask_user":
                    self._last_message = speak or "這一步需要你親自確認或輸入敏感資料，我先暫停交給你！"
                    await self._broadcast_state("ask_user", self._last_message, emotion=emotion or "curious")
                    break

                # Resolve target element or coordinates
                target_el: Optional[UIElementInfo] = None
                el_id = action_obj.get("element_id")
                if el_id is not None:
                    try:
                        eid = int(el_id)
                        target_el = next((e for e in elements if e.element_id == eid), None)
                    except Exception:
                        target_el = None

                if target_el is not None and target_el.is_password:
                    self._last_message = "偵測到密碼欄位，為保護您的隱私，請由您自行輸入密碼。"
                    await self._broadcast_state("ask_user", self._last_message, emotion="guard")
                    break

                # High-risk Safety Gate (default ON, user-toggleable in Settings)
                risk_reason = _assess_high_risk(action_obj, target_el, title)
                if risk_reason and cfg.device_control.confirm_high_risk:
                    summary = speak or f"{act} ({target_el.name if target_el else action_obj.get('app') or action_obj.get('keys') or ''})"
                    # Pause emergency hook while waiting on confirmation dialog inside our own UI
                    if self._kill_monitor:
                        self._kill_monitor.stop()
                    approved = await self._wait_high_risk_confirm(summary, risk_reason, action_obj)
                    if not approved:
                        self._last_message = "已依您的選擇取消高風險操作並停止任務。"
                        await self._broadcast_state("stopped", self._last_message, emotion="bow")
                        break
                    self._kill_monitor = EmergencyStopMonitor(self._on_emergency_stop)
                    self._kill_monitor.start()

                if self._stop_requested:
                    break

                self._last_message = speak or f"第 {self._step_count} 步：正在執行 {act}..."
                await self._broadcast_state("running", self._last_message, emotion=emotion)

                # Execute Win32 action on worker thread
                try:
                    desc = await asyncio.to_thread(self._execute_action, action_obj, target_el)
                    history_lines.append(f"Step {self._step_count}: {desc}")
                except Exception as exc:
                    history_lines.append(f"Step {self._step_count}: 執行失敗 ({exc})")
                    logger.warning("Action execution error at step %d: %s", self._step_count, exc)

                delay_s = max(0.15, cfg.device_control.action_delay_ms / 1000.0)
                await asyncio.sleep(delay_s)

        except asyncio.CancelledError:
            pass
        finally:
            release_all_modifiers()
            if self._kill_monitor:
                self._kill_monitor.stop()
                self._kill_monitor = None
            was_running = self._running
            self._running = False
            self._pending_confirm_id = None
            self._pending_confirm_info = None
            if was_running and self._stop_requested:
                await self._broadcast_state("stopped", f"已停止電腦操控：{self._stop_reason or '已中止'}", emotion="bow")

    def _resolve_xy(self, action_obj: Dict[str, Any], target_el: Optional[UIElementInfo]) -> tuple[int, int]:
        if target_el is not None:
            return target_el.x, target_el.y
        x = action_obj.get("x")
        y = action_obj.get("y")
        if x is None or y is None:
            raise ValueError("缺少目標元件 element_id 或座標 (x, y)")
        _, _, sw, sh = get_screen_bounds()
        xi = max(0, min(sw - 1, int(round(float(x)))))
        yi = max(0, min(sh - 1, int(round(float(y)))))
        return xi, yi

    def _execute_action(self, action_obj: Dict[str, Any], target_el: Optional[UIElementInfo]) -> str:
        act = str(action_obj.get("action") or "").strip().lower()
        if act == "click":
            x, y = self._resolve_xy(action_obj, target_el)
            mouse_click(x, y, button="left", clicks=1)
            return f"click({x},{y})"
        if act == "double_click":
            x, y = self._resolve_xy(action_obj, target_el)
            mouse_click(x, y, button="left", clicks=2)
            return f"double_click({x},{y})"
        if act == "right_click":
            x, y = self._resolve_xy(action_obj, target_el)
            mouse_click(x, y, button="right", clicks=1)
            return f"right_click({x},{y})"
        if act == "drag":
            x1, y1 = self._resolve_xy(action_obj, target_el)
            x2 = int(round(float(action_obj.get("x2", x1))))
            y2 = int(round(float(action_obj.get("y2", y1))))
            mouse_drag(x1, y1, x2, y2)
            return f"drag({x1},{y1}->{x2},{y2})"
        if act == "scroll":
            delta = int(action_obj.get("delta", -3))
            x = int(round(float(action_obj["x"]))) if action_obj.get("x") is not None else (target_el.x if target_el else None)
            y = int(round(float(action_obj["y"]))) if action_obj.get("y") is not None else (target_el.y if target_el else None)
            mouse_scroll(delta, x, y)
            return f"scroll({delta})"
        if act == "type":
            if target_el is not None or (action_obj.get("x") is not None and action_obj.get("y") is not None):
                x, y = self._resolve_xy(action_obj, target_el)
                mouse_click(x, y, button="left", clicks=1)
                time.sleep(0.08)
            txt = str(action_obj.get("text") or "")
            type_unicode_text(txt, stop_check=lambda: self._stop_requested)
            return f"type({len(txt)} chars)"
        if act == "key":
            k = str(action_obj.get("text") or (action_obj.get("keys") or [""])[0])
            press_key(k)
            return f"key({k})"
        if act == "hotkey":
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
