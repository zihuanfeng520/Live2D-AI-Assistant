"""Autonomous Windows Computer Control Agent (v2.8.0 Complete Suite).

Capabilities:
1. Vision (native aspect-ratio downward scaling, 1080p default, Set-of-Marks #ID + LAST crosshair)
   + Windows UIA + exact screenshot-to-native coordinate mapping (works with ALL cloud & local AI APIs).
2. Dedicated Computer Use Short-Term & Long-Term Task Memory + full short-term chat history sync
   so follow-up tasks ("接著剛才的做") and normal chat both remember every task & step.
3. Resumable interrupted tasks: moving mouse or pressing Esc preserves full step context so the user
   can click "繼續完成任務" on the persistent toast to resume seamlessly from where it stopped.
4. Optional independent silent background Shell Agent tool (PowerShell / CMD, CREATE_NO_WINDOW,
   zero console flash, stdout/stderr fed back to planner, mandatory confirmation for destructive commands).
5. Windows UAC Secure Desktop auto-detection: automatically suspends mouse-takeover kill-switch while
   UAC is open so the user can safely click Yes/No and the task resumes automatically without aborting.
6. Side-by-side visible password manager & IsPassword field screenshot black-out redaction.
7. Massively expanded 0.1s Local Instant Command Router (50+ websites/search & 70+ popular apps/games
   with Start Menu + Registry App Paths smart resolution, zero tokens).
8. Anti-cheat game auto-lock, high-risk confirmation gate, and Esc/takeover emergency kill switch.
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
    get_display_resolution_presets,
)
from app.win32_control import (
    APP_ALIASES,
    EmergencyStopMonitor,
    UIElementInfo,
    assess_shell_high_risk,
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
    is_uac_prompt_active,
    mouse_click,
    mouse_drag,
    mouse_scroll,
    mouse_xbutton,
    open_application,
    press_hotkey,
    press_key,
    read_focused_uia_state,
    release_all_modifiers,
    run_silent_shell_command,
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

# Expanded 0.1s Instant Website Dictionary
INSTANT_SITE_MAP: Dict[str, str] = {
    # Video & Streaming
    "youtube": "https://www.youtube.com",
    "yt": "https://www.youtube.com",
    "youtube music": "https://music.youtube.com",
    "ytm": "https://music.youtube.com",
    "bilibili": "https://www.bilibili.com",
    "b站": "https://www.bilibili.com",
    "嗶哩嗶哩": "https://www.bilibili.com",
    "哔哩哔哩": "https://www.bilibili.com",
    "twitch": "https://www.twitch.tv",
    "圖奇": "https://www.twitch.tv",
    "netflix": "https://www.netflix.com",
    "網飛": "https://www.netflix.com",
    "disney+": "https://www.disneyplus.com",
    "disney plus": "https://www.disneyplus.com",
    "動畫瘋": "https://ani.gamer.com.tw",
    "巴哈姆特動畫瘋": "https://ani.gamer.com.tw",
    "niconico": "https://www.nicovideo.jp",
    "n站": "https://www.nicovideo.jp",
    # Social Media & Forums
    "facebook": "https://www.facebook.com",
    "fb": "https://www.facebook.com",
    "臉書": "https://www.facebook.com",
    "脸书": "https://www.facebook.com",
    "instagram": "https://www.instagram.com",
    "ig": "https://www.instagram.com",
    "ins": "https://www.instagram.com",
    "threads": "https://www.threads.net",
    "脆": "https://www.threads.net",
    "tiktok": "https://www.tiktok.com",
    "國際版抖音": "https://www.tiktok.com",
    "抖音": "https://www.douyin.com",
    "大陸抖音": "https://www.douyin.com",
    "大陆抖音": "https://www.douyin.com",
    "douyin": "https://www.douyin.com",
    "dcard": "https://www.dcard.tw",
    "低卡": "https://www.dcard.tw",
    "ptt": "https://www.ptt.cc/bbs/index.html",
    "批踢踢": "https://www.ptt.cc/bbs/index.html",
    "巴哈姆特": "https://www.gamer.com.tw",
    "巴哈": "https://www.gamer.com.tw",
    "x": "https://x.com",
    "twitter": "https://x.com",
    "推特": "https://x.com",
    "reddit": "https://www.reddit.com",
    "小紅書": "https://www.xiaohongshu.com",
    "小红书": "https://www.xiaohongshu.com",
    "知乎": "https://www.zhihu.com",
    "微博": "https://weibo.com",
    "weibo": "https://weibo.com",
    "pixiv": "https://www.pixiv.net",
    "p站": "https://www.pixiv.net",
    # Music
    "spotify": "https://open.spotify.com",
    "spotify網頁版": "https://open.spotify.com",
    "apple music": "https://music.apple.com",
    "網易雲音樂網頁版": "https://music.163.com",
    "kkbox": "https://play.kkbox.com",
    # Search, AI, Dev & Tools
    "google": "https://www.google.com",
    "谷歌": "https://www.google.com",
    "百度": "https://www.baidu.com",
    "baidu": "https://www.baidu.com",
    "gmail": "https://mail.google.com",
    "google drive": "https://drive.google.com",
    "雲端硬碟": "https://drive.google.com",
    "google maps": "https://maps.google.com",
    "谷歌地圖": "https://maps.google.com",
    "google翻譯": "https://translate.google.com",
    "google 翻譯": "https://translate.google.com",
    "谷歌翻譯": "https://translate.google.com",
    "翻譯": "https://translate.google.com",
    "維基百科": "https://zh.wikipedia.org",
    "维基百科": "https://zh.wikipedia.org",
    "wikipedia": "https://www.wikipedia.org",
    "github": "https://github.com",
    "chatgpt": "https://chatgpt.com",
    "claude": "https://claude.ai",
    "gemini": "https://gemini.google.com",
    "notion網頁版": "https://www.notion.so",
    "figma": "https://www.figma.com",
    "canva": "https://www.canva.com",
    "discord網頁版": "https://discord.com/app",
    # Shopping & Gaming Stores
    "steam商店": "https://store.steampowered.com",
    "蝦皮": "https://shopee.tw",
    "shopee": "https://shopee.tw",
    "momo": "https://www.momoshop.com.tw",
    "pchome": "https://24h.pchome.com.tw",
    "淘寶": "https://www.taobao.com",
    "淘宝": "https://www.taobao.com",
    "京東": "https://www.jd.com",
    "京东": "https://www.jd.com",
    "amazon": "https://www.amazon.com",
}

INSTANT_SEARCH_TEMPLATES: Dict[str, str] = {
    "youtube": "https://www.youtube.com/results?search_query={q}",
    "yt": "https://www.youtube.com/results?search_query={q}",
    "bilibili": "https://search.bilibili.com/all?keyword={q}",
    "b站": "https://search.bilibili.com/all?keyword={q}",
    "嗶哩嗶哩": "https://search.bilibili.com/all?keyword={q}",
    "哔哩哔哩": "https://search.bilibili.com/all?keyword={q}",
    "google": "https://www.google.com/search?q={q}",
    "谷歌": "https://www.google.com/search?q={q}",
    "百度": "https://www.baidu.com/s?wd={q}",
    "baidu": "https://www.baidu.com/s?wd={q}",
    "github": "https://github.com/search?q={q}",
    "抖音": "https://www.douyin.com/search/{q}",
    "大陸抖音": "https://www.douyin.com/search/{q}",
    "大陆抖音": "https://www.douyin.com/search/{q}",
    "douyin": "https://www.douyin.com/search/{q}",
    "tiktok": "https://www.tiktok.com/search?q={q}",
    "小紅書": "https://www.xiaohongshu.com/search_result?keyword={q}",
    "小红书": "https://www.xiaohongshu.com/search_result?keyword={q}",
    "知乎": "https://www.zhihu.com/search?type=content&q={q}",
    "dcard": "https://www.dcard.tw/search?query={q}",
    "低卡": "https://www.dcard.tw/search?query={q}",
    "巴哈姆特": "https://search.gamer.com.tw/?q={q}",
    "巴哈": "https://search.gamer.com.tw/?q={q}",
    "pixiv": "https://www.pixiv.net/tags/{q}",
    "p站": "https://www.pixiv.net/tags/{q}",
    "spotify": "https://open.spotify.com/search/{q}",
    "twitch": "https://www.twitch.tv/search?term={q}",
    "x": "https://x.com/search?q={q}",
    "twitter": "https://x.com/search?q={q}",
    "推特": "https://x.com/search?q={q}",
    "reddit": "https://www.reddit.com/search/?q={q}",
    "維基百科": "https://zh.wikipedia.org/w/index.php?search={q}",
    "维基百科": "https://zh.wikipedia.org/w/index.php?search={q}",
    "wikipedia": "https://en.wikipedia.org/w/index.php?search={q}",
    "蝦皮": "https://shopee.tw/search?keyword={q}",
    "shopee": "https://shopee.tw/search?keyword={q}",
    "淘寶": "https://s.taobao.com/search?q={q}",
    "淘宝": "https://s.taobao.com/search?q={q}",
}

_SEARCH_SITE_PATTERN = "|".join(
    sorted((re.escape(k) for k in INSTANT_SEARCH_TEMPLATES.keys()), key=len, reverse=True)
)
_SEARCH_CMD_RE = re.compile(
    rf"^(?:幫我|帮我|請|请)?(?:去|到|用|在|打開|打开|開啟|开启)?\s*({_SEARCH_SITE_PATTERN})\s*(?:搜尋|搜索|查一下|找一下|找|search)\s*(?:頻道|频道|影片|视频|歌曲|文章|商品)?\s*(.+)$",
    re.IGNORECASE,
)


def _build_control_system_prompt(shell_enabled: bool) -> str:
    shell_action_list = " | shell" if shell_enabled else ""
    shell_fields = (
        '  "shell": "powershell | cmd",\n'
        '  "command": "",\n'
        if shell_enabled
        else ""
    )
    shell_rules = (
        "7. 【背景靜默指令工具（已授權開啟）】你可以自主決定使用 GUI 看圖點擊，或使用 `\"action\": \"shell\"`（`\"shell\": \"powershell\"` 或 `\"cmd\"` + `\"command\": \"...\"`）在背景無黑框靜默執行指令！\n"
        "   - 特別適合：尋找／列舉／開啟本機檔案與資料夾、檢查檔案內容、查詢系統或進程狀態、開啟特定路徑程式（`Start-Process`）。\n"
        "   - 執行後系統會把完整 `exit_code` 與 `stdout/stderr` 回傳在下一步紀錄裡供你閱讀與接續推理。\n"
        "   - 若指令涉及刪除、格式化、修改登錄檔、強制關進程等高風險行為，務必標記 `\"high_risk\": true` 並填寫 `\"risk_reason\"`（系統會自動彈窗請使用者確認）。\n"
        if shell_enabled
        else "7. 背景指令工具（shell）目前未開啟，請一律透過 GUI 點擊、輸入、快捷鍵或 open_app 完成任務，切勿回傳 shell 動作。\n"
    )
    return f"""你現在是「電腦操控執行引擎」，正在幫助使用者在 Windows 電腦上完成指定任務。
每一步你都會收到：
1. 使用者的最終目標、目前操控模式（auto / background / guide）與近期電腦操控任務記憶（可延續先前任務繼續往下做）
2. 目標視窗標題、附圖座標空間與 Windows UI Automation (UIA) 可互動元件清單（含 #element_id、已對齊附圖的像素座標、是否目前焦點與目前內容）
3. 等比例高清螢幕截圖（若模型支援視覺）：
   - 截圖上已標註彩色邊框與 `#ID` 編號（青藍色框 = 輸入框 Edit/ComboBox，橘框 = 按鈕/分頁），請直接對照 `#ID` 填入 `element_id`！
   - 截圖上的紅色準星 `LAST` 代表「上一步實際點擊／輸入的落點」，請檢查是否點偏。
4. 你先前已經執行過的步驟紀錄（含實際焦點元件、輸入驗證、指令回傳 stdout/stderr 與畫面變化百分比）

請嚴格只回傳「單一 JSON 物件」（不要附加 Markdown 以外的多餘解釋），格式如下：
{{
  "thought": "簡短分析目前畫面狀態、記憶脈絡、上一步結果與下一步策略",
  "speak": "用親切簡短的 1 句話向使用者回報你正在做什麼（在 guide 模式下告訴使用者要點哪裡）",
  "emotion": "confident",
  "action": "quick_search | open_site | open_url | open_app | media_control | click | double_click | right_click | drag | mouse_back | mouse_forward | type | hotkey | key | scroll{shell_action_list} | wait | done | ask_user",
  "done_after": false,
  "site": "",
  "query": "",
  "url": "",
  "app": "",
  "command": "",
  "element_id": null,
  "x": null,
  "y": null,
  "x2": null,
  "y2": null,
  "button": "left",
  "text": "",
  "replace": false,
  "press_enter": false,
  "keys": [],
{shell_fields}  "delta": -3,
  "seconds": 1.0,
  "high_risk": false,
  "risk_reason": ""
}}

重要規則：
1. 【核心原則：先理解意圖，再靈活組合多種工具】你不是只能單選一種做法，而是在同一個任務中**自由混搭「快捷工具＋背景指令＋看圖 GUI 操控」**：
   - `quick_search`：提供 `site`（支援 `youtube`/`yt`/`bilibili`/`google`/`baidu`/`douyin`/`tiktok`/`xiaohongshu`/`zhihu`/`dcard`/`bahamut`/`pixiv`/`spotify`/`twitch`/`x`/`reddit`/`wikipedia`/`shopee`/`taobao`/`github`）與**已優化後的精準 `query`**，0.1 秒瞬間開啟搜尋結果頁！
     * 範例：使用者說「幫我打開yt搜尋hanser的室內系的tracker maker並打開」，你應先理解意圖、去掉口語贅詞「的」與動作詞「並打開」、自動糾正拼字筆誤為 `hanser 室內系的TrackMaker`，第 1 步呼叫 `{{"action": "quick_search", "site": "youtube", "query": "hanser 室內系的TrackMaker", "done_after": false}}` 秒開搜尋頁；第 2 步再看截圖用 `click` 點開真正的影片！
   - `open_site` / `open_url`：提供常見網站名（如 `youtube`/`bilibili`/`douyin`/`fb`/`ig`/`threads`/`shopee`/`gmail`/`github` 等）或完整 `https://...` 網址，瞬間開啟網頁。
   - `open_app`：直接啟動常見本機軟體／遊戲（Chrome、Edge、Discord、LINE、Steam、Word、Excel、記事本、計算機等，自動查開始功能表與登錄檔）。
   - `media_control`：透過 `command`（`volume_up` / `volume_down` / `volume_mute` / `play_pause` / `next_track` / `prev_track`）瞬間控制系統音量與媒體播放。
   - **`done_after` 捷徑旗標**：如果使用者的整個目標**只包含這一個動作**（例如單純「打開 Chrome」、「打開 YouTube」、「調大音量」、「幫我查台北天氣」而沒要求點開特定結果），可在上述快捷動作中同時設 `"done_after": true` 一次完成；若還有後續步驟（如「搜尋……並打開／播放／點第一個」），務必設 `"done_after": false` 以便下一步繼續看圖操作！
2. 【完整達成所有後續步驟（務必跳過廣告）】若使用者要求「搜尋……並打開／播放／點開／進入」，**抵達搜尋結果頁絕對不算完成**！下一步務必查看截圖，**跳過頂部「贊助商廣告 / 廣告 / Sponsored / Ad」卡片**，點擊真正符合目標的影片或連結，確認目標已實際開啟／播放後，才回傳 `"action": "done"`！
3. 【座標精準規則】優先指定 UIA 清單中的 `element_id`（零誤差）。若清單找不到目標而須手動填 `(x, y)`，請**直接填寫這張附圖本身像素座標**（左上角 0,0，右下角為附圖寬高），系統會自動等比例精準換算至真實螢幕像素！
4. 【進階滑鼠操作能力】你可以完整操作以下滑鼠功能：
   - `right_click`：點擊滑鼠右鍵（可指定 `element_id` 或 `(x, y)`，用來開啟右鍵功能選單）。
   - `drag`：按住滑鼠不放並平滑移動到 `(x2, y2)` 再鬆開（預設 `"button": "left"`，也支援 `"button": "right"`）。可用於**左鍵長按拖曳框選多個檔案／文字／畫面區域**、拖動檔案、拉動滑桿或拖曳視窗。
   - `mouse_back` / `mouse_forward`：按下滑鼠側鍵「上一頁 (`XBUTTON1`)」或「下一頁 (`XBUTTON2`)」，可在瀏覽器、檔案總管等軟體中快速返回上一頁或前進下一頁（可選擇性附帶 `(x, y)` 指定視窗）。
5. 【瀏覽器與搜尋防呆】分辨「瀏覽器網址列」與「網頁內搜尋框」；輸入時指定正確的 `element_id` 並善用 `"replace": true`（先全選清除）與 `"press_enter": true`（打完自動送出）。
6. 【防鬼打牆自我糾錯】若紀錄顯示上一步畫面幾乎沒變、輸入到了錯誤元件、或 LAST 落點偏了，嚴禁重複相同座標或相同輸入！必須立刻換正確 `element_id`、調整座標或改用 `quick_search`／`open_url`／快捷鍵／shell。
7. 嚴禁點擊或讀取任何 `[PasswordField]`（密碼欄）或已塗黑的密碼管理器視窗；遇到密碼、驗證碼或登入確認請回傳 `"action": "ask_user"`。
8. 涉及刪除、格式化、登錄檔、解除安裝、關機重啟或付款／轉帳／下單時，務必標記 `"high_risk": true` 並填寫 `"risk_reason"`。
{shell_rules}9. 任務全部完成時才回傳 `"action": "done"` 並在 `"speak"` 簡潔總結成果。
10. emotion 僅可從 neutral/happy/excited/confident/thinking/curious/proud/eureka/surprised/bow 選擇。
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
    act = str(action_obj.get("action") or "").lower()
    if act == "shell":
        cmd = str(action_obj.get("command") or action_obj.get("text") or "")
        sh_risk = assess_shell_high_risk(cmd)
        if sh_risk:
            return sh_risk
        if action_obj.get("high_risk") is True:
            return str(action_obj.get("risk_reason") or "AI 判定此背景指令屬於高風險操作")
        return None

    if action_obj.get("high_risk") is True:
        return str(action_obj.get("risk_reason") or "AI 判定此步驟屬於高風險操作")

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


_MULTISTEP_MARKERS = (
    "然後", "然后", "並且", "并且", "接著", "接着", "之後", "之后", "順便", "顺便",
    "再幫", "再帮", "再把", "再點", "再点", "再打", "再開", "再开", "再播", "再去", "再找", "再搜", "再看", "再選", "再选",
    "並打", "并打", "並開", "并开", "並播", "并播", "並點", "并点", "並看", "并看", "並聽", "并听",
    "並進", "并进", "並選", "并选", "並寫", "并写", "並輸", "并输", "並下", "并下", "並複", "并复",
    "並訂", "并订", "並留", "并留", "並按", "并按", "並幫", "并帮", "並把", "并把",
    "點開", "点开", "點進", "点进", "點擊", "点击", "播放", "播一下", "放給我", "放给我",
    "觀看", "观看", "進去", "进去", "第一個", "第一个", "第一首", "最新那",
    "下載", "下载", "訂閱", "订阅", "按讚", "点赞", "留言", "評論", "评论", "複製", "复制", "截圖", "截图",
    "->", "→",
)

_SEARCH_COMPLEX_MARKERS = (
    "並", "并", "打開", "打开", "開啟", "开启", "播放", "播", "點", "点",
    "觀看", "观看", "進去", "进去", "聽", "听", "選", "选", "買", "买",
    "下載", "下载", "的", "，", ",", "、", "；", ";",
)


def _has_multistep_intent(raw: str, low: str) -> bool:
    if any(sep in raw for sep in _MULTISTEP_MARKERS):
        return True
    if re.search(r"\b(?:and\s+(?:open|play|click|watch|select|download|type)|then\s+)\b", low):
        return True
    return False


def try_instant_command(goal: str, dry_run: bool = False) -> Optional[Tuple[str, str]]:
    """
    Local Instant Command Router for unambiguous, strictly single-step OS commands
    (volume/media, direct website/app launch, or simple single-keyword web search).
    Always defers multi-step tasks, follow-up actions ("並打開/播放/點開"), and colloquial/complex
    search queries to the AI Planner so the AI understands full intent and fixes typos.
    """
    raw = (goal or "").strip()
    if not raw:
        return None
    low = raw.lower()

    # Never shortcut high-risk or multi-step/follow-up tasks
    if any(kw in low for kw in HIGH_RISK_KEYWORDS):
        return None
    if _has_multistep_intent(raw, low):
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

    # 2. Direct web search ONLY for short, clean, single-step keyword queries
    #    (colloquial phrasing, typos/long phrases, or follow-up verbs go to AI Planner!)
    m_search = _SEARCH_CMD_RE.match(raw)
    if m_search:
        site = m_search.group(1).strip().lower()
        query_text = m_search.group(2).strip().rstrip("。！!？?")
        if (
            query_text
            and len(query_text) <= 16
            and not any(m in query_text for m in _SEARCH_COMPLEX_MARKERS)
            and site in INSTANT_SEARCH_TEMPLATES
        ):
            target_url = INSTANT_SEARCH_TEMPLATES[site].format(q=urllib.parse.quote(query_text))
            if not dry_run:
                webbrowser.open(target_url)
            return (f"已為你直接開啟 {m_search.group(1)} 搜尋「{query_text}」！", f"instant:search:{site}")
        return None

    # 3. Direct open URL, well-known website, or popular local app/game
    m_open = re.match(
        r"^(?:幫我|帮我|請|请)?(?:(?:打開|打开|開啟|开启|啟動|启动|開一下|开一下|開|开|去|進入|进入)\s*|(?:open|launch)\s+)(.+)$",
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
            return (f"已為你直接開啟「{target}」囉！", f"instant:open_app:{t_low}")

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
        self._current_task_id: Optional[str] = None
        self._history_lines: List[str] = []
        self._resumable = False
        self._last_goal = ""
        self._last_stop_reason = ""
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
            "shell_enabled": cfg.shell_enabled,
            "shell_disclaimer_accepted": cfg.shell_disclaimer_accepted,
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
            "resumable": bool(self._resumable and not self._running and self._last_goal),
            "resume_goal": self._last_goal if (self._resumable and not self._running) else "",
            "stop_reason": self._last_stop_reason,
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

    def _persist_task_memory(self, status: str, summary: str, promote_long_term: bool = False) -> None:
        if not self._goal:
            return
        try:
            self.st.memory_mgr.record_control_task(
                goal=self._goal,
                status=status,
                steps=self._history_lines,
                summary=summary,
                task_id=self._current_task_id,
                promote_long_term=promote_long_term,
            )
        except Exception as exc:
            logger.debug("Control task memory persistence skipped: %s", exc)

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

        # Record user's computer-use command into normal short-term chat history so normal chat knows too!
        self.st.memory_mgr.add_message("user", f"[電腦操控指令] {clean_goal}")
        self._current_task_id = uuid.uuid4().hex[:10]
        self._history_lines = []
        self._resumable = False
        self._last_goal = clean_goal
        self._last_stop_reason = ""

        # All commands enter the unified AI Agent loop so the AI understands full user intent
        # and flexibly orchestrates quick tools (quick_search / open_site / open_app / media_control),
        # background shell commands, and Vision + UIA GUI steps within the same task!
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
        self._persist_task_memory("running", "任務開始", promote_long_term=False)

        self._task = asyncio.create_task(self._run_loop(clean_goal))
        await self._broadcast_state("started", self._last_message)
        return self.get_status()

    async def resume_task(self) -> Dict[str, Any]:
        """Resumes the most recently interrupted Computer Use task with full prior step memory preserved."""
        cfg = self.st.config_mgr.config.device_control
        if not cfg.enabled or not cfg.disclaimer_accepted:
            raise PermissionError("AI 電腦操控功能目前尚未啟用。")
        if self._running:
            raise RuntimeError("目前已有正在執行的電腦操控任務。")
        if not self._resumable or not self._last_goal:
            raise ValueError("目前沒有可繼續的未完成任務。")
        if cfg.block_during_anticheat_games:
            ac_hit = await asyncio.to_thread(detect_active_anticheat_or_game, True)
            if ac_hit is not None:
                raise PermissionError(f"【防封號禁控鎖已觸發】{ac_hit['reason']}，已禁止繼續任務。")

        self._loop = asyncio.get_running_loop()
        self._stop_requested = False
        self._stop_reason = ""
        self._running = True
        self._resumable = False
        self._goal = self._last_goal
        self._pending_confirm_id = None
        self._pending_confirm_info = None
        self._history_lines.append(
            f"（先前因「{self._last_stop_reason or '手動介入'}」暫停，使用者已點擊「繼續完成任務」；請觀察目前最新畫面接續完成剩餘目標，勿重複已完成步驟）"
        )
        self._last_message = f"正在接續剛才的任務：{self._goal}"
        self._persist_task_memory("running", "使用者點擊繼續完成任務", promote_long_term=False)

        self._task = asyncio.create_task(self._run_loop(self._goal))
        await self._broadcast_state("started", self._last_message)
        return self.get_status()

    async def stop_task(self, reason: str = "使用者手動停止") -> Dict[str, Any]:
        self._stop_requested = True
        self._stop_reason = reason
        self._last_stop_reason = reason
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
        was_active = self._running or bool(self._goal)
        self._running = False
        if was_active and self._goal:
            self._resumable = True
            self._last_goal = self._goal
        self._pending_confirm_id = None
        self._pending_confirm_info = None
        self._last_message = f"已中止電腦操控：{reason}"
        self._persist_task_memory("stopped", self._last_message, promote_long_term=False)
        await self._broadcast_state("stopped", self._last_message, emotion="bow")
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

    async def _call_planner(self, user_prompt: str, screenshot: Optional[ScreenshotPayload], shell_enabled: bool) -> str:
        cfg = self.st.config_mgr.config
        sys_prompt = _build_control_system_prompt(shell_enabled)
        try:
            reply = await self.st.ai_service.chat(
                cfg=cfg,
                system_prompt=sys_prompt,
                history=[],
                user_text=user_prompt,
                screenshot=screenshot,
                task_mode="control",
            )
            return reply.text
        except AIServiceError as exc:
            if screenshot is not None:
                logger.info("Vision call failed (%s), retrying step in UIA-tree-only text mode", exc)
                reply = await self.st.ai_service.chat(
                    cfg=cfg,
                    system_prompt=sys_prompt,
                    history=[],
                    user_text=user_prompt + "\n\n（注意：目前模型不支援圖片輸入，請純粹依據上方 UIA 元件樹與座標決策）",
                    screenshot=None,
                    task_mode="control",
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

    async def _wait_if_uac_active(self) -> bool:
        """
        Detects Windows User Account Control (UAC) Secure Desktop prompts.
        Windows blocks standard apps from auto-clicking UAC for OS security; instead of letting the user's
        mouse movement abort the task, we pause the mouse-takeover hook, wait for the user to click Yes/No,
        give a 2.0s grace period to settle, re-anchor the cursor, and seamlessly continue!
        Returns True if a UAC prompt was encountered and resolved.
        """
        if not await asyncio.to_thread(is_uac_prompt_active):
            return False
        if self._kill_monitor:
            self._kill_monitor.pause_mouse_watch(True)
        self._last_message = "偵測到 Windows 使用者帳戶控制（UAC）確認視窗，已自動暫停滑鼠急停偵測；請您手動點擊「是」或「否」，完成後將自動繼續任務..."
        await self._broadcast_state("running", self._last_message, emotion="thinking")
        deadline = time.monotonic() + 180.0
        while not self._stop_requested and time.monotonic() < deadline:
            await asyncio.sleep(0.45)
            if not await asyncio.to_thread(is_uac_prompt_active):
                break
        if self._stop_requested:
            return True
        # Give the user 2.0s after clicking UAC before re-enabling mouse-takeover detection
        await asyncio.sleep(2.0)
        if self._kill_monitor and not self._stop_requested:
            self._kill_monitor.pause_mouse_watch(False)
        self._history_lines.append("（系統偵測到 Windows UAC 權限視窗並已等待使用者確認完成，請繼續觀察最新畫面執行下一步）")
        return True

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
        consecutive_errors = 0
        prev_sig: Optional[bytes] = None
        last_point: Optional[Tuple[int, int]] = None
        last_action_sig: str = ""
        repeat_streak = 0
        unchanged_streak = 0
        init_mode = self.st.config_mgr.config.device_control.control_mode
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

                # Real-time anti-cheat & fullscreen game watchdog
                if ctrl_cfg.block_during_anticheat_games:
                    ac_hit = await asyncio.to_thread(detect_active_anticheat_or_game, True)
                    if ac_hit is not None:
                        self._stop_requested = True
                        self._stop_reason = f"{ac_hit['reason']}，已自動停止 AI 電腦操控以防帳號誤封"
                        release_all_modifiers()
                        self._hide_guide()
                        break

                # Auto-pause & wait gracefully if Windows UAC Secure Desktop is currently up
                if await self._wait_if_uac_active():
                    if self._stop_requested:
                        break
                    continue

                self._step_count += 1
                all_screens = bool(ctrl_cfg.multi_monitor)
                title, elements, is_pwd_mgr = await asyncio.to_thread(
                    inspect_foreground_uia_elements, 115, 18, all_screens
                )
                if is_pwd_mgr:
                    self._last_message = f"偵測到密碼管理器視窗「{title}」，為保護隱私已自動暫停，請您自行操作。"
                    self._resumable = True
                    self._last_stop_reason = "密碼管理器隱私暫停"
                    self._persist_task_memory("ask_user", self._last_message, promote_long_term=False)
                    await self._broadcast_state("ask_user", self._last_message, emotion="guard")
                    break

                redact_rects = []
                if ctrl_cfg.redact_password_windows:
                    redact_rects.extend(await asyncio.to_thread(find_visible_password_manager_rects))
                    redact_rects.extend(extract_password_field_rects(elements, pad=6))

                shot: Optional[ScreenshotPayload] = None
                screen_diff_note = ""
                if ctrl_cfg.use_vision_in_control and cfg.vision.enabled:
                    try:
                        # Clamp strictly <= native display width to preserve native aspect ratio without upscaling
                        disp = get_display_resolution_presets()
                        native_w = int(disp.get("native_width", 1920) or 1920)
                        req_max_w = int(getattr(ctrl_cfg, "screenshot_max_width", 1920) or 1920)
                        base_max_w = max(640, min(native_w, req_max_w)) if not all_screens else max(640, req_max_w)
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
                        # If UAC Secure Desktop appeared right during screenshot capture, wait gracefully!
                        if await self._wait_if_uac_active():
                            self._step_count -= 1
                            continue
                        logger.debug("Control screenshot skipped: %s", exc)

                if repeat_streak >= 4 or (repeat_streak >= 3 and unchanged_streak >= 3):
                    self._hide_guide()
                    self._last_message = "偵測到連續多次重複操作但畫面無明顯進展，為避免持續誤點已自動暫停，請協助確認目標畫面後點「繼續完成任務」。"
                    self._resumable = True
                    self._last_stop_reason = "連續重複操作自動暫停"
                    self._persist_task_memory("ask_user", self._last_message, promote_long_term=False)
                    await self._broadcast_state("ask_user", self._last_message, emotion="thinking")
                    break

                uia_summary = format_uia_for_prompt(
                    title,
                    elements,
                    all_screens=all_screens,
                    redacted_count=(shot.redacted_count if shot else len(redact_rects)),
                    shot_size=((shot.width, shot.height) if shot else None),
                    shot_orig_size=(shot.original_size if shot else None),
                    shot_origin=(shot.origin if shot else (0, 0)),
                )
                recent_hist = "\n".join(self._history_lines[-14:]) if self._history_lines else "（尚未執行任何步驟）"
                prior_ctrl_mem = self.st.memory_mgr.format_control_memory_for_prompt(
                    max_tasks=5, exclude_task_id=self._current_task_id
                )
                recent_chat_msgs = self.st.memory_mgr.get_recent_messages(max_turns=3)
                chat_ctx = "\n".join(f"- {m.role}: {m.content[:120]}" for m in recent_chat_msgs[-6:])
                mem_block = ""
                if prior_ctrl_mem:
                    mem_block += f"\n【近期電腦操控任務記憶（若使用者要求延續前面任務，請參考這裡）】\n{prior_ctrl_mem}\n"
                if chat_ctx:
                    mem_block += f"\n【最近對話脈絡】\n{chat_ctx}\n"

                stuck_warning = ""
                if repeat_streak >= 2 or unchanged_streak >= 2:
                    stuck_warning = (
                        "\n【系統防鬼打牆警告】\n"
                        f"偵測到近期操作已連續 {max(repeat_streak, unchanged_streak)} 次重複或畫面幾乎無變化！"
                        "請務必檢查截圖紅色準星 `LAST` 與實際焦點元件，嚴禁重複點擊同一處！\n"
                        "請改用正確的青藍色 `#ID` 輸入框（搭配 `replace: true, press_enter: true`）、快捷鍵或背景指令。\n"
                    )

                step_prompt = (
                    f"【最終目標】\n{goal}\n"
                    f"【操控模式】{ctrl_cfg.control_mode}\n"
                    f"{mem_block}\n"
                    f"【第 {self._step_count} 步畫面狀態】{screen_diff_note}\n{uia_summary}\n\n"
                    f"【本任務近期步驟紀錄】\n{recent_hist}"
                    f"{stuck_warning}\n\n"
                    "請回傳下一步單一 JSON 指令："
                )

                shell_allowed = bool(ctrl_cfg.shell_enabled and ctrl_cfg.shell_disclaimer_accepted)
                try:
                    raw = await self._call_planner(step_prompt, shot, shell_allowed)
                    action_obj = _extract_json_object(raw)
                    consecutive_errors = 0
                except Exception as exc:
                    consecutive_errors += 1
                    logger.warning("Planner step %d failed (%d/5): %s", self._step_count, consecutive_errors, exc)
                    self._history_lines.append(f"Step {self._step_count}: 解析/模型失敗 ({exc})")
                    if consecutive_errors >= 5:
                        self._last_message = f"連續 5 次無法解析 AI 操控指令，已自動停止：{exc}"
                        self._resumable = True
                        self._last_stop_reason = "連續解析失敗"
                        self._persist_task_memory("error", self._last_message, promote_long_term=False)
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
                    self._resumable = False
                    self._last_message = speak or "任務已經順利完成囉！"
                    self.st.memory_mgr.add_message("assistant", self._last_message, emotion=emotion or "happy")
                    self._persist_task_memory("done", self._last_message, promote_long_term=True)
                    await self._broadcast_state("done", self._last_message, emotion=emotion or "happy")
                    break

                if act == "ask_user":
                    self._hide_guide()
                    self._resumable = True
                    self._last_stop_reason = "等待使用者親自確認"
                    self._last_message = speak or "這一步需要你親自確認或輸入敏感資料，完成後可點「繼續完成任務」！"
                    self.st.memory_mgr.add_message("assistant", self._last_message, emotion=emotion or "curious")
                    self._persist_task_memory("ask_user", self._last_message, promote_long_term=False)
                    await self._broadcast_state("ask_user", self._last_message, emotion=emotion or "curious")
                    break

                if act == "shell" and not shell_allowed:
                    self._history_lines.append(
                        f"Step {self._step_count}: shell_rejected（使用者未在設定開啟背景指令執行權限，請改用 GUI 或 open_app）"
                    )
                    continue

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
                    self._resumable = True
                    self._last_stop_reason = "遇到密碼欄位"
                    self._last_message = "偵測到密碼欄位，為保護您的隱私，請由您自行輸入密碼後點擊「繼續完成任務」。"
                    self._persist_task_memory("ask_user", self._last_message, promote_long_term=False)
                    await self._broadcast_state("ask_user", self._last_message, emotion="guard")
                    break

                # Guide Mode ("只指不點")
                if ctrl_cfg.control_mode == "guide" and act != "shell":
                    x, y, w, h = self._resolve_box(action_obj, target_el, all_screens, shot)
                    guide_label = f"第 {self._step_count} 步：{speak or act}"
                    self._show_guide(x, y, w, h, guide_label)
                    self._last_message = guide_label
                    await self._broadcast_state("running", guide_label, emotion=emotion)
                    before_sig = compute_thumbnail_signature(shot.jpeg_bytes) if shot else None
                    await self._wait_for_guide_step_completion(before_sig, all_screens)
                    self._history_lines.append(f"Step {self._step_count}: guide_highlight({x},{y} {w}x{h}) -> {speak or act}")
                    self._persist_task_memory("running", guide_label, promote_long_term=False)
                    continue

                # High-risk Safety Gate (always enforced for destructive shell commands; toggleable for GUI)
                risk_reason = _assess_high_risk(action_obj, target_el, title)
                must_confirm = bool(risk_reason and (act == "shell" or ctrl_cfg.confirm_high_risk))
                if must_confirm:
                    if act == "shell":
                        sh_kind = str(action_obj.get("shell") or "powershell").upper()
                        cmd_preview = str(action_obj.get("command") or action_obj.get("text") or "")[:180]
                        summary = f"[{sh_kind} 指令] {cmd_preview}"
                    else:
                        summary = speak or f"{act} ({target_el.name if target_el else action_obj.get('app') or action_obj.get('keys') or ''})"
                    if self._kill_monitor:
                        self._kill_monitor.stop()
                    approved = await self._wait_high_risk_confirm(summary, risk_reason or "高風險操作", action_obj)
                    if not approved:
                        self._resumable = True
                        self._last_stop_reason = "使用者取消高風險操作"
                        self._last_message = "已依您的選擇取消高風險操作並暫停任務。"
                        self._persist_task_memory("stopped", self._last_message, promote_long_term=False)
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
                            pt_for_sig = self._resolve_xy(action_obj, None, all_screens, shot)
                        except Exception:
                            pt_for_sig = None

                    bx = (pt_for_sig[0] // 24) if pt_for_sig else -1
                    by = (pt_for_sig[1] // 24) if pt_for_sig else -1
                    sig_payload = str(action_obj.get("command") or action_obj.get("text") or "").strip().lower()[:40]
                    cur_action_sig = f"{act}|{bx},{by}|{sig_payload}|{action_obj.get('keys') or ''}"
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
                        shot,
                    )
                    self._history_lines.append(f"Step {self._step_count}: {desc}")
                    self._persist_task_memory("running", self._last_message, promote_long_term=False)

                    # Fast single-step completion when AI marks done_after=true on a quick tool
                    if bool(action_obj.get("done_after")) and act in (
                        "quick_search", "open_site", "open_url", "open_app", "media_control"
                    ):
                        self._hide_guide()
                        self._resumable = False
                        done_msg = speak or "已經幫你完成囉！"
                        self._last_message = done_msg
                        self.st.memory_mgr.add_message("assistant", done_msg, emotion=emotion or "happy")
                        self._persist_task_memory("done", done_msg, promote_long_term=True)
                        await self._broadcast_state("done", done_msg, emotion=emotion or "happy")
                        break
                except Exception as exc:
                    self._history_lines.append(f"Step {self._step_count}: 執行失敗 ({exc})")
                    logger.warning("Action execution error at step %d: %s", self._step_count, exc)

                # If opening an app or clicking an installer immediately popped up a UAC prompt, catch it right away!
                if act in ("open_app", "click", "double_click", "shell"):
                    await asyncio.sleep(0.35)
                    await self._wait_if_uac_active()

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
                self._resumable = bool(self._goal)
                self._last_goal = self._goal
                self._last_stop_reason = self._stop_reason or "已中止"
                self._last_message = f"已中止電腦操控：{self._last_stop_reason}"
                self._persist_task_memory("stopped", self._last_message, promote_long_term=False)
                await self._broadcast_state("stopped", self._last_message, emotion="bow")

    def _map_shot_xy_to_native(
        self, raw_x: float, raw_y: float, all_screens: bool, shot: Optional[ScreenshotPayload]
    ) -> Tuple[int, int]:
        """Maps AI coordinates from exact screenshot pixel space (0..shot.w, 0..shot.h) into native physical desktop coordinates."""
        vl, vt, vw, vh = get_virtual_screen_bounds() if all_screens else get_screen_bounds()
        if shot is not None and shot.width > 0 and shot.height > 0:
            ow, oh = shot.original_size
            ox, oy = shot.origin
            nx = ox + (float(raw_x) * (ow / float(shot.width)))
            ny = oy + (float(raw_y) * (oh / float(shot.height)))
            return (
                max(vl, min(vl + vw - 1, int(round(nx)))),
                max(vt, min(vt + vh - 1, int(round(ny)))),
            )
        return (
            max(vl, min(vl + vw - 1, int(round(float(raw_x))))),
            max(vt, min(vt + vh - 1, int(round(float(raw_y))))),
        )

    def _resolve_xy(
        self,
        action_obj: Dict[str, Any],
        target_el: Optional[UIElementInfo],
        all_screens: bool,
        shot: Optional[ScreenshotPayload] = None,
    ) -> Tuple[int, int]:
        if target_el is not None:
            return target_el.x, target_el.y
        x = action_obj.get("x")
        y = action_obj.get("y")
        if x is None or y is None:
            raise ValueError("缺少目標元件 element_id 或座標 (x, y)")
        return self._map_shot_xy_to_native(float(x), float(y), all_screens, shot)

    def _resolve_box(
        self,
        action_obj: Dict[str, Any],
        target_el: Optional[UIElementInfo],
        all_screens: bool,
        shot: Optional[ScreenshotPayload] = None,
    ) -> Tuple[int, int, int, int]:
        if target_el is not None:
            return (
                target_el.x - target_el.width // 2,
                target_el.y - target_el.height // 2,
                max(36, target_el.width),
                max(32, target_el.height),
            )
        try:
            cx, cy = self._resolve_xy(action_obj, None, all_screens, shot)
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
        shot: Optional[ScreenshotPayload] = None,
    ) -> str:
        act = str(action_obj.get("action") or "").strip().lower()
        bg_only = control_mode == "background"
        in_browser = is_browser_window_title(win_title)

        if act == "shell":
            sh = str(action_obj.get("shell") or "powershell").strip().lower()
            cmd = str(action_obj.get("command") or action_obj.get("text") or "").strip()
            res = run_silent_shell_command(cmd, shell=sh, timeout_s=25.0)
            parts = [f"shell({res['shell']}, rc={res['exit_code']}) cmd=`{cmd[:80]}`"]
            if res["stdout"]:
                parts.append(f"stdout:\n{res['stdout'][:900]}")
            if res["stderr"]:
                parts.append(f"stderr:\n{res['stderr'][:400]}")
            return " | ".join(parts)

        if act == "click":
            x, y = self._resolve_xy(action_obj, target_el, all_screens, shot)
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
            x, y = self._resolve_xy(action_obj, target_el, all_screens, shot)
            if bg_only:
                ok_bg, tag_bg = background_uia_invoke(x, y)
                return f"bg_double_click({x},{y} ok={ok_bg} {tag_bg})"
            mouse_click(x, y, button="left", clicks=2)
            return f"double_click({x},{y})"

        if act == "right_click":
            if bg_only:
                return "bg_right_click_unsupported"
            x, y = self._resolve_xy(action_obj, target_el, all_screens, shot)
            mouse_click(x, y, button="right", clicks=1)
            return f"right_click({x},{y})"

        if act == "drag":
            if bg_only:
                return "bg_drag_unsupported"
            x1, y1 = self._resolve_xy(action_obj, target_el, all_screens, shot)
            if action_obj.get("x2") is not None and action_obj.get("y2") is not None:
                x2, y2 = self._map_shot_xy_to_native(float(action_obj["x2"]), float(action_obj["y2"]), all_screens, shot)
            else:
                x2, y2 = x1, y1
            btn = str(action_obj.get("button") or "left").strip().lower()
            steps = int(action_obj.get("steps") or 18)
            mouse_drag(x1, y1, x2, y2, steps=steps, button=btn)
            return f"drag({btn}, {x1},{y1}->{x2},{y2})"

        if act in ("mouse_back", "mouse_forward"):
            if bg_only:
                return f"bg_{act}_unsupported"
            side = "back" if act == "mouse_back" else "forward"
            if target_el is not None:
                sx, sy = target_el.x, target_el.y
            elif action_obj.get("x") is not None and action_obj.get("y") is not None:
                sx, sy = self._map_shot_xy_to_native(float(action_obj["x"]), float(action_obj["y"]), all_screens, shot)
            else:
                sx, sy = None, None
            mouse_xbutton(side, sx, sy)
            return f"{act}({sx},{sy})" if sx is not None else f"{act}()"

        if act == "scroll":
            if bg_only:
                return "bg_scroll_unsupported"
            delta = int(action_obj.get("delta", -3))
            if target_el is not None:
                sx, sy = target_el.x, target_el.y
            elif action_obj.get("x") is not None and action_obj.get("y") is not None:
                sx, sy = self._map_shot_xy_to_native(float(action_obj["x"]), float(action_obj["y"]), all_screens, shot)
            else:
                sx, sy = None, None
            mouse_scroll(delta, sx, sy)
            return f"scroll({delta})"

        if act == "type":
            txt = str(action_obj.get("text") or "")
            want_replace = bool(action_obj.get("replace", False))
            want_enter = bool(action_obj.get("press_enter", False))
            has_pos = target_el is not None or (action_obj.get("x") is not None and action_obj.get("y") is not None)
            if has_pos:
                x, y = self._resolve_xy(action_obj, target_el, all_screens, shot)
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

        if act == "quick_search":
            site_raw = str(action_obj.get("site") or "google").strip().lower()
            query_text = str(action_obj.get("query") or action_obj.get("text") or "").strip()
            if not query_text:
                raise ValueError("quick_search 缺少搜尋關鍵字 query")
            tpl = INSTANT_SEARCH_TEMPLATES.get(site_raw)
            if not tpl:
                # Fuzzy alias match
                if "youtu" in site_raw or site_raw == "yt":
                    tpl = INSTANT_SEARCH_TEMPLATES["youtube"]
                elif "bili" in site_raw or "b站" in site_raw:
                    tpl = INSTANT_SEARCH_TEMPLATES["bilibili"]
                elif "douyin" in site_raw or "抖音" in site_raw:
                    tpl = INSTANT_SEARCH_TEMPLATES["douyin"]
                elif "shopee" in site_raw or "蝦皮" in site_raw:
                    tpl = INSTANT_SEARCH_TEMPLATES["shopee"]
                elif "bahamut" in site_raw or "巴哈" in site_raw:
                    tpl = INSTANT_SEARCH_TEMPLATES["巴哈"]
                else:
                    tpl = INSTANT_SEARCH_TEMPLATES["google"]
            target_url = tpl.format(q=urllib.parse.quote(query_text))
            webbrowser.open(target_url)
            if not bool(action_obj.get("done_after")):
                time.sleep(1.9)
            return f"quick_search(site={site_raw}, query=\"{query_text}\", url={target_url[:120]})"

        if act == "open_site":
            site_raw = str(action_obj.get("site") or action_obj.get("url") or action_obj.get("text") or "").strip()
            s_low = site_raw.lower()
            target_url = INSTANT_SITE_MAP.get(s_low)
            if not target_url:
                if re.match(r"^https?://", s_low):
                    target_url = site_raw
                elif "." in s_low and " " not in s_low:
                    target_url = f"https://{site_raw}"
                else:
                    raise ValueError(f"未知網站名稱：{site_raw}（請改用 open_url 提供完整網址）")
            webbrowser.open(target_url)
            if not bool(action_obj.get("done_after")):
                time.sleep(1.6)
            return f"open_site({site_raw} -> {target_url})"

        if act == "media_control":
            cmd = str(action_obj.get("command") or action_obj.get("text") or "").strip().lower()
            if cmd in ("volume_up", "vol_up", "up"):
                press_key("volume_up", repeat=4)
            elif cmd in ("volume_down", "vol_down", "down"):
                press_key("volume_down", repeat=4)
            elif cmd in ("volume_mute", "mute", "unmute"):
                press_key("volume_mute")
            elif cmd in ("play_pause", "media_play_pause", "play", "pause"):
                press_key("media_play_pause")
            elif cmd in ("next_track", "media_next", "next"):
                press_key("media_next")
            elif cmd in ("prev_track", "media_prev", "prev", "previous"):
                press_key("media_prev")
            else:
                raise ValueError(f"不支援的媒體控制指令：{cmd}")
            return f"media_control({cmd})"

        if act == "open_app":
            app_name = str(action_obj.get("app") or action_obj.get("text") or "")
            opened = open_application(app_name)
            if not bool(action_obj.get("done_after")):
                time.sleep(0.8)
            return f"open_app({opened})"

        if act == "open_url":
            raw_url = str(action_obj.get("url") or action_obj.get("text") or "").strip()
            if not re.match(r"^https?://", raw_url, re.IGNORECASE):
                raise ValueError(f"open_url 僅允許 http:// 或 https:// 網址：{raw_url}")
            parsed = urllib.parse.urlsplit(raw_url)
            safe_path = urllib.parse.quote(urllib.parse.unquote(parsed.path), safe="/:@!$&'()*+,;=-._~")
            safe_query = urllib.parse.quote(urllib.parse.unquote(parsed.query), safe="=&+/:@!$'()*,-._~")
            safe_url = urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, safe_path, safe_query, parsed.fragment))
            webbrowser.open(safe_url)
            if not bool(action_obj.get("done_after")):
                time.sleep(1.8)
            return f"open_url({safe_url[:140]})"

        if act == "wait":
            secs = max(0.2, min(5.0, float(action_obj.get("seconds", 1.0))))
            time.sleep(secs)
            return f"wait({secs}s)"

        raise ValueError(f"不支援的操作類型：{act}")
