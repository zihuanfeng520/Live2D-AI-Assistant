"""Multi-provider API credit/balance query service (LLM + Cloud TTS).

Supported official balance endpoints:
- DeepSeek:      GET {origin}/user/balance              -> balance_infos[{currency, total_balance, granted_balance, topped_up_balance}]
- Fish Audio:    GET {base}/wallet/self/api-credit      -> {credit} (USD)
- SiliconFlow:   GET {base}/v1/user/info                -> data.{totalBalance, chargeBalance, balance} (CNY on .cn / USD on .com)
- OpenRouter:    GET https://openrouter.ai/api/v1/credits (fallback /api/v1/auth/key) -> USD credits/remaining
- MiniMax:       GET {base}/v1/admin/balance            -> {available_amount, cash_balance, voucher_balance, currency}
- Local LLM:     Free offline (no quota)
- Gemini/OpenAI: Standard inference API keys do not expose a wallet balance REST endpoint; reported gracefully.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Any, Dict, List
from urllib.parse import urlsplit

import httpx

from app.config import AppConfig
from app.security import SecretVault

logger = logging.getLogger(__name__)


def _origin(url: str, default_origin: str) -> str:
    raw = (url or "").strip()
    if not raw:
        return default_origin
    p = urlsplit(raw)
    if p.scheme and p.netloc:
        return f"{p.scheme}://{p.netloc}"
    return default_origin


def _fmt_num(val: Any) -> str:
    try:
        f = float(str(val).strip())
        return f"{f:.2f}"
    except Exception:
        return str(val or "0.00").strip()


async def _query_deepseek(api_key: str, base_url: str) -> Dict[str, Any]:
    if not api_key:
        return {
            "role": "llm",
            "provider": "DeepSeek",
            "ok": False,
            "supported": True,
            "line": "DeepSeek：尚未設定 API Key",
        }
    url = f"{_origin(base_url, 'https://api.deepseek.com')}/user/balance"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(url, headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"})
        if resp.status_code == 401:
            return {"role": "llm", "provider": "DeepSeek", "ok": False, "supported": True, "line": "DeepSeek：API Key 無效或未授權"}
        resp.raise_for_status()
        data = resp.json()
        infos = data.get("balance_infos") or []
        if not infos:
            avail = data.get("is_available")
            return {
                "role": "llm",
                "provider": "DeepSeek",
                "ok": True,
                "supported": True,
                "line": f"DeepSeek：帳號狀態 {'可用' if avail else '無可用餘額'}（無明細）",
            }
        # Skip 0.00 secondary currency wallets when another currency has a positive balance
        non_zero = [i for i in infos if float(_fmt_num(i.get("total_balance", "0"))) > 0]
        show_infos = non_zero if non_zero else infos
        parts = []
        primary_amount = ""
        primary_currency = ""
        for info in show_infos:
            cur = str(info.get("currency") or "CNY").upper()
            total = _fmt_num(info.get("total_balance", "0"))
            topped = _fmt_num(info.get("topped_up_balance", "0"))
            granted = _fmt_num(info.get("granted_balance", "0"))
            if not primary_amount:
                primary_amount, primary_currency = total, cur
            detail = ""
            if float(granted) > 0 and float(topped) > 0:
                detail = f"（儲值 {topped} + 贈送 {granted}）"
            elif float(granted) > 0:
                detail = f"（贈送 {granted}）"
            parts.append(f"{total} {cur}{detail}")
        return {
            "role": "llm",
            "provider": "DeepSeek",
            "ok": True,
            "supported": True,
            "amount": primary_amount,
            "currency": primary_currency,
            "line": f"DeepSeek：剩餘 {' / '.join(parts)}",
        }
    except Exception as exc:
        logger.debug("DeepSeek balance query failed: %s", exc)
        return {
            "role": "llm",
            "provider": "DeepSeek",
            "ok": False,
            "supported": True,
            "line": f"DeepSeek：查詢失敗（{type(exc).__name__}）",
        }


async def _query_openrouter(api_key: str) -> Dict[str, Any]:
    if not api_key:
        return {"role": "llm", "provider": "OpenRouter", "ok": False, "supported": True, "line": "OpenRouter：尚未設定 API Key"}
    headers = {"Authorization": f"Bearer {api_key}", "Accept": "application/json"}
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            r = await client.get("https://openrouter.ai/api/v1/credits", headers=headers)
            if r.status_code == 200:
                d = (r.json() or {}).get("data") or {}
                total = float(d.get("total_credits", 0) or 0)
                usage = float(d.get("total_usage", 0) or 0)
                rem = max(0.0, total - usage)
                return {
                    "role": "llm",
                    "provider": "OpenRouter",
                    "ok": True,
                    "supported": True,
                    "amount": f"{rem:.2f}",
                    "currency": "USD",
                    "line": f"OpenRouter：剩餘 {rem:.2f} USD（總額度 {total:.2f} / 已用 {usage:.2f} USD）",
                }
            # Fallback to /api/v1/auth/key for standard inference keys
            r2 = await client.get("https://openrouter.ai/api/v1/auth/key", headers=headers)
            if r2.status_code == 200:
                d2 = (r2.json() or {}).get("data") or {}
                rem = d2.get("limit_remaining")
                usage = float(d2.get("usage", 0) or 0)
                if rem is not None:
                    rem_f = float(rem)
                    return {
                        "role": "llm",
                        "provider": "OpenRouter",
                        "ok": True,
                        "supported": True,
                        "amount": f"{rem_f:.2f}",
                        "currency": "USD",
                        "line": f"OpenRouter：剩餘 {rem_f:.2f} USD（已用 {usage:.2f} USD）",
                    }
                return {
                    "role": "llm",
                    "provider": "OpenRouter",
                    "ok": True,
                    "supported": True,
                    "amount": f"{usage:.2f}",
                    "currency": "USD",
                    "line": f"OpenRouter：目前金鑰已使用 {usage:.2f} USD（無單金鑰上限，請於帳號頁查總餘額）",
                }
            return {"role": "llm", "provider": "OpenRouter", "ok": False, "supported": True, "line": f"OpenRouter：查詢失敗（HTTP {r.status_code}）"}
    except Exception as exc:
        return {"role": "llm", "provider": "OpenRouter", "ok": False, "supported": True, "line": f"OpenRouter：查詢失敗（{type(exc).__name__}）"}


async def _query_siliconflow(api_key: str, base_url: str, role: str = "tts") -> Dict[str, Any]:
    if not api_key:
        return {"role": role, "provider": "矽基流動 SiliconFlow", "ok": False, "supported": True, "line": "矽基流動：尚未設定 API Key"}
    origin = _origin(base_url, "https://api.siliconflow.cn")
    currency = "USD" if origin.endswith(".com") else "CNY"
    url = f"{origin}/v1/user/info"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(url, headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"})
        if resp.status_code == 401:
            return {"role": role, "provider": "矽基流動 SiliconFlow", "ok": False, "supported": True, "line": "矽基流動：API Key 無效或未授權"}
        resp.raise_for_status()
        d = (resp.json() or {}).get("data") or {}
        total = _fmt_num(d.get("totalBalance", d.get("balance", "0")))
        charge = _fmt_num(d.get("chargeBalance", "0"))
        gift = _fmt_num(d.get("balance", "0"))
        detail = f"（儲值 {charge} + 贈送 {gift}）" if float(charge) > 0 and float(gift) > 0 else ""
        return {
            "role": role,
            "provider": "矽基流動 SiliconFlow",
            "ok": True,
            "supported": True,
            "amount": total,
            "currency": currency,
            "line": f"矽基流動：剩餘 {total} {currency}{detail}",
        }
    except Exception as exc:
        return {"role": role, "provider": "矽基流動 SiliconFlow", "ok": False, "supported": True, "line": f"矽基流動：查詢失敗（{type(exc).__name__}）"}


async def _query_fish_audio(api_key: str, base_url: str, model_name: str = "") -> Dict[str, Any]:
    if not api_key:
        return {"role": "tts", "provider": "Fish Audio", "ok": False, "supported": True, "line": "Fish Audio：尚未設定 API Key"}
    url = f"{_origin(base_url, 'https://api.fish.audio')}/wallet/self/api-credit"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(url, headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"})
        if resp.status_code == 401:
            return {"role": "tts", "provider": "Fish Audio", "ok": False, "supported": True, "line": "Fish Audio：API Key 無效或未授權"}
        resp.raise_for_status()
        d = resp.json() or {}
        credit = _fmt_num(d.get("credit", "0"))
        free_note = f"（目前使用免費模型 {model_name}）" if "free" in (model_name or "").lower() else ""
        return {
            "role": "tts",
            "provider": "Fish Audio",
            "ok": True,
            "supported": True,
            "amount": credit,
            "currency": "USD",
            "line": f"Fish Audio：剩餘 {credit} USD{free_note}",
        }
    except Exception as exc:
        return {"role": "tts", "provider": "Fish Audio", "ok": False, "supported": True, "line": f"Fish Audio：查詢失敗（{type(exc).__name__}）"}


async def _query_minimax(api_key: str, base_url: str) -> Dict[str, Any]:
    if not api_key:
        return {"role": "tts", "provider": "MiniMax", "ok": False, "supported": True, "line": "MiniMax：尚未設定 API Key"}
    origin = _origin(base_url, "https://api.minimaxi.com")
    url = f"{origin}/v1/admin/balance"
    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.get(url, headers={"Authorization": f"Bearer {api_key}", "Accept": "application/json"})
        if resp.status_code in (401, 403, 404):
            return {
                "role": "tts",
                "provider": "MiniMax",
                "ok": False,
                "supported": False,
                "line": "MiniMax：一般語音金鑰無餘額查詢權限（需 Admin Key 或至官網控制台查看）",
            }
        resp.raise_for_status()
        d = resp.json() or {}
        avail = _fmt_num(d.get("available_amount", d.get("cash_balance", "0")))
        cur = str(d.get("currency") or ("CNY" if "minimaxi.com" in origin else "USD")).upper()
        return {
            "role": "tts",
            "provider": "MiniMax",
            "ok": True,
            "supported": True,
            "amount": avail,
            "currency": cur,
            "line": f"MiniMax：剩餘 {avail} {cur}",
        }
    except Exception as exc:
        return {"role": "tts", "provider": "MiniMax", "ok": False, "supported": True, "line": f"MiniMax：查詢失敗（{type(exc).__name__}）"}


async def query_active_balances(cfg: AppConfig, vault: SecretVault) -> Dict[str, Any]:
    """Queries live remaining API credit balances for the currently configured LLM & Cloud TTS providers."""
    tasks = []
    static_items: List[Dict[str, Any]] = []

    prov = (cfg.ai.provider or "gemini").lower()
    seen_provs = set()

    def _enqueue_llm(p_name: str, is_fallback: bool = False) -> None:
        p = (p_name or "").lower()
        if not p or p in seen_provs:
            return
        seen_provs.add(p)
        tag = "（備援）" if is_fallback else ""
        if p == "deepseek":
            key = (vault.get("deepseek_api_key") or "").strip()
            if not is_fallback or key:
                tasks.append(_query_deepseek(key, cfg.ai.deepseek_base_url))
        elif p == "nvidia":
            has_nv = bool((vault.get("nvidia_api_key") or "").strip())
            static_items.append({
                "role": "llm",
                "provider": "NVIDIA NIM",
                "ok": has_nv,
                "supported": False,
                "line": f"NVIDIA NIM{tag}：{'已設定金鑰（開發者額度請至 build.nvidia.com 查看）' if has_nv else '尚未設定 API Key'}",
            })
        elif p == "custom":
            c_url = (cfg.ai.custom_base_url or "").strip().lower()
            c_key = (vault.get("custom_api_key") or "").strip()
            if "openrouter.ai" in c_url:
                tasks.append(_query_openrouter(c_key))
            elif "siliconflow" in c_url:
                tasks.append(_query_siliconflow(c_key, cfg.ai.custom_base_url, role="llm"))
            elif "deepseek" in c_url:
                tasks.append(_query_deepseek(c_key, cfg.ai.custom_base_url))
            elif not is_fallback:
                static_items.append({
                    "role": "llm",
                    "provider": "自訂端點",
                    "ok": True,
                    "supported": False,
                    "line": "自訂 AI 端點：未提供標準餘額查詢 API，請至對應服務商後台查看",
                })
        elif p == "local_llm" and not is_fallback:
            static_items.append({
                "role": "llm",
                "provider": "本機離線 LLM",
                "ok": True,
                "supported": True,
                "amount": "0.00",
                "currency": "FREE",
                "line": "本機離線 LLM：免費離線運行，無需消耗 API 額度",
            })
        elif p == "gemini" and not is_fallback:
            static_items.append({
                "role": "llm",
                "provider": "Google Gemini",
                "ok": True,
                "supported": False,
                "line": "Google Gemini：不開放 API Key 查詢餘額，免費額度／計費請至 Google AI Studio 查看",
            })
        elif p == "openai" and not is_fallback:
            static_items.append({
                "role": "llm",
                "provider": "OpenAI",
                "ok": True,
                "supported": False,
                "line": "OpenAI：一般 API Key 不開放餘額查詢接口，請至 OpenAI Billing 頁面查看",
            })

    _enqueue_llm(prov, False)
    if getattr(cfg.ai, "fallback_enabled", False):
        for fp in getattr(cfg.ai, "fallback_providers", None) or []:
            _enqueue_llm(str(fp), True)

    # Active Cloud TTS provider (if enabled)
    tts_mode = (cfg.tts.mode or "off").lower()
    if cfg.tts.enabled and tts_mode != "off":
        if tts_mode == "fish_audio":
            tasks.append(_query_fish_audio((vault.get("fish_api_key") or "").strip(), cfg.tts.fish_base_url, cfg.tts.fish_model))
        elif tts_mode == "siliconflow":
            tasks.append(_query_siliconflow((vault.get("siliconflow_api_key") or "").strip(), cfg.tts.siliconflow_base_url, role="tts"))
        elif tts_mode == "minimax":
            tasks.append(_query_minimax((vault.get("minimax_api_key") or "").strip(), cfg.tts.minimax_base_url))

    fetched = list(await asyncio.gather(*tasks)) if tasks else []
    items = fetched + static_items
    lines = [f"• {it['line']}" for it in items if it.get("line")]
    reply_text = "幫你查好目前的 API 剩餘額度囉：\n" + ("\n".join(lines) if lines else "目前沒有可查詢的雲端計費服務。")
    return {
        "ok": True,
        "items": items,
        "reply_text": reply_text,
    }
