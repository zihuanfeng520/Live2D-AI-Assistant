"""In-memory desktop screen capture, multi-monitor support, and sensitive window redaction (never written to disk)."""
from __future__ import annotations

import base64
import ctypes
import io
import logging
import math
import sys
import time
from dataclasses import dataclass
from typing import Any, Dict, List, Optional, Sequence, Tuple

from PIL import Image, ImageDraw, ImageFont, ImageGrab

from app.win32_helper import get_assistant_hwnd, set_window_exclude_from_capture

logger = logging.getLogger(__name__)


@dataclass
class ScreenshotPayload:
    jpeg_bytes: bytes
    base64_str: str
    width: int
    height: int
    original_size: Tuple[int, int]
    byte_size: int
    origin: Tuple[int, int] = (0, 0)
    redacted_count: int = 0


def _get_virtual_screen_origin() -> Tuple[int, int]:
    if sys.platform != "win32":
        return (0, 0)
    try:
        u32 = ctypes.windll.user32
        return (int(u32.GetSystemMetrics(76)), int(u32.GetSystemMetrics(77)))
    except Exception:
        return (0, 0)


def get_display_resolution_presets() -> Dict[str, Any]:
    """
    Detects the primary display's native physical resolution & aspect ratio (e.g. 16:9, 4:3, 16:10, 21:9)
    and returns strictly proportional downward-only screenshot resolution presets (NEVER upscales beyond
    native resolution and NEVER distorts the aspect ratio).
    """
    native_w, native_h = 1920, 1080
    if sys.platform == "win32":
        try:
            u32 = ctypes.windll.user32
            w = int(u32.GetSystemMetrics(0))
            h = int(u32.GetSystemMetrics(1))
            if w >= 640 and h >= 480:
                native_w, native_h = w, h
        except Exception:
            pass

    g = math.gcd(native_w, native_h)
    rw, rh = native_w // g, native_h // g
    # Normalize near-standard aspect ratios (e.g. 1366x768 -> 16:9, 3440x1440 -> 21:9)
    ratio = native_w / float(max(1, native_h))
    if abs(ratio - 16 / 9) < 0.02:
        aspect_label = "16:9"
        std_widths = [3840, 2560, 1920, 1600, 1280, 960]
    elif abs(ratio - 4 / 3) < 0.02:
        aspect_label = "4:3"
        std_widths = [2048, 1600, 1400, 1280, 1024, 800, 640]
    elif abs(ratio - 16 / 10) < 0.02:
        aspect_label = "16:10"
        std_widths = [2560, 1920, 1680, 1440, 1280, 960]
    elif abs(ratio - 21 / 9) < 0.05:
        aspect_label = "21:9"
        std_widths = [3440, 2560, 1920, 1680, 1280]
    elif abs(ratio - 3 / 2) < 0.02:
        aspect_label = "3:2"
        std_widths = [3000, 2160, 1800, 1440, 1200, 960]
    else:
        aspect_label = f"{rw}:{rh}"
        std_widths = [int(round(native_w * f)) for f in (1.0, 0.75, 0.625, 0.5)]

    candidates: List[int] = [native_w]
    for sw in std_widths:
        if 640 <= sw < native_w:
            if not any(abs(sw - c) < 60 for c in candidates):
                candidates.append(sw)
    candidates = sorted(set(candidates), reverse=True)

    # Pick default recommended width: 1920 if native >= 1920 and aspect ~16:9/16:10/21:9, else native_w
    rec_w = native_w
    if native_w > 1920 and 1920 in candidates:
        rec_w = 1920

    presets: List[Dict[str, Any]] = []
    for w in candidates:
        h = max(1, int(round(native_h * (w / float(native_w)))))
        pct = int(round((w / float(native_w)) * 100))
        if w == native_w:
            tag = "原生 100%・最清晰"
        elif w == rec_w:
            tag = f"{pct}%・推薦平衡"
        elif pct <= 55:
            tag = f"{pct}%・省流極速"
        else:
            tag = f"{pct}%・同比例縮放"
        presets.append({
            "width": w,
            "height": h,
            "percent": pct,
            "label": f"{w}×{h} ({aspect_label}・{tag})",
        })

    return {
        "native_width": native_w,
        "native_height": native_h,
        "aspect_label": aspect_label,
        "recommended_width": rec_w,
        "presets": presets,
    }


def redact_screen_rects(
    img: Image.Image,
    rects: Sequence[Tuple[int, int, int, int]],
    origin: Tuple[int, int] = (0, 0),
) -> Tuple[Image.Image, int]:
    """
    Paints opaque privacy masks over visible sensitive windows (e.g., side-by-side password managers)
    before encoding the screenshot for any AI model. Handles negative multi-monitor coordinates via origin.
    """
    if not rects:
        return img, 0
    if img.mode != "RGB":
        img = img.convert("RGB")
    ox, oy = origin
    w, h = img.size
    draw = ImageDraw.Draw(img)
    applied = 0
    for left, top, right, bottom in rects:
        x1 = max(0, min(w, int(left) - ox))
        y1 = max(0, min(h, int(top) - oy))
        x2 = max(0, min(w, int(right) - ox))
        y2 = max(0, min(h, int(bottom) - oy))
        if x2 - x1 >= 8 and y2 - y1 >= 8:
            draw.rectangle([x1, y1, x2, y2], fill=(12, 12, 16), outline=(235, 64, 96), width=2)
            applied += 1
    return img, applied


def _load_overlay_font(size: int = 13):
    for candidate in ("arialbd.ttf", "segoeui.ttf", "arial.ttf"):
        try:
            return ImageFont.truetype(candidate, size)
        except Exception:
            continue
    return ImageFont.load_default()


def annotate_control_image(
    img: Image.Image,
    orig_size: Tuple[int, int],
    elements: Optional[Sequence[Any]] = None,
    last_point: Optional[Tuple[int, int]] = None,
    origin: Tuple[int, int] = (0, 0),
) -> Image.Image:
    """
    Draws crisp Set-of-Marks (#id) bounding badges for interactive UIA controls and a red LAST-action
    crosshair directly onto the resized in-memory control screenshot so VLMs can pinpoint exact
    inputs/buttons and visually verify where the previous click/type actually landed.
    """
    if not elements and not last_point:
        return img
    if img.mode != "RGB":
        img = img.convert("RGB")
    orig_w, orig_h = max(1, orig_size[0]), max(1, orig_size[1])
    w, h = img.size
    sx = w / float(orig_w)
    sy = h / float(orig_h)
    ox, oy = origin
    draw = ImageDraw.Draw(img)
    font = _load_overlay_font(12)

    placed_tags: List[Tuple[int, int, int, int]] = []
    if elements:
        # Prioritize Edit/ComboBox/Search fields first so search inputs ALWAYS get crisp visible badges
        ordered = sorted(
            [e for e in elements if not getattr(e, "is_password", False)],
            key=lambda e: (0 if getattr(e, "control_type", "") in ("Edit", "ComboBox", "Search") else 1, getattr(e, "element_id", 0)),
        )
        for el in ordered[:70]:
            ew = int(getattr(el, "width", 0))
            eh = int(getattr(el, "height", 0))
            if ew < 10 or eh < 10:
                continue
            cx = int(getattr(el, "x", 0))
            cy = int(getattr(el, "y", 0))
            x1 = int(round((cx - ew / 2.0 - ox) * sx))
            y1 = int(round((cy - eh / 2.0 - oy) * sy))
            x2 = int(round((cx + ew / 2.0 - ox) * sx))
            y2 = int(round((cy + eh / 2.0 - oy) * sy))
            if x2 < 2 or y2 < 2 or x1 > w - 2 or y1 > h - 2:
                continue
            x1, y1 = max(0, x1), max(0, y1)
            x2, y2 = min(w - 1, x2), min(h - 1, y2)
            if x2 - x1 < 8 or y2 - y1 < 8:
                continue

            ctype = getattr(el, "control_type", "")
            is_input = ctype in ("Edit", "ComboBox", "Search")
            outline_col = (0, 210, 255) if is_input else (255, 168, 38)
            badge_bg = (0, 145, 210) if is_input else (204, 42, 104)
            draw.rectangle([x1, y1, x2, y2], outline=outline_col, width=(2 if is_input else 1))

            tag = f"#{getattr(el, 'element_id', '')}"
            tw = max(18, len(tag) * 7 + 8)
            th = 16
            # Place badge just outside top-left corner so input text stays completely unobstructed
            bx1 = max(0, min(w - tw - 1, x1))
            by1 = max(0, y1 - th) if y1 >= th else min(h - th - 1, y1)
            bx2, by2 = bx1 + tw, by1 + th

            # Avoid stacking badges directly on top of another badge (inputs always win)
            overlaps = any(
                not (bx2 <= px1 or bx1 >= px2 or by2 <= py1 or by1 >= py2)
                for px1, py1, px2, py2 in placed_tags
            )
            if overlaps and not is_input:
                continue
            placed_tags.append((bx1, by1, bx2, by2))
            draw.rectangle([bx1, by1, bx2, by2], fill=badge_bg)
            draw.text((bx1 + 3, by1 + 1), tag, fill=(255, 255, 255), font=font)

    if last_point is not None:
        lx = int(round((last_point[0] - ox) * sx))
        ly = int(round((last_point[1] - oy) * sy))
        if 0 <= lx < w and 0 <= ly < h:
            r = 14
            draw.ellipse([lx - r, ly - r, lx + r, ly + r], outline=(255, 48, 72), width=3)
            draw.line([lx - r - 6, ly, lx + r + 6, ly], fill=(255, 48, 72), width=2)
            draw.line([lx, ly - r - 6, lx, ly + r + 6], fill=(255, 48, 72), width=2)
            lbl_x = max(2, min(w - 46, lx + r + 4))
            lbl_y = max(2, min(h - 18, ly - 9))
            draw.rectangle([lbl_x, lbl_y, lbl_x + 42, lbl_y + 16], fill=(220, 28, 52))
            draw.text((lbl_x + 4, lbl_y + 1), "LAST", fill=(255, 255, 255), font=font)
    return img


def encode_image_for_vision(
    img: Image.Image,
    max_width: int = 1920,
    jpeg_quality: int = 88,
    origin: Tuple[int, int] = (0, 0),
    redacted_count: int = 0,
    annotate_elements: Optional[Sequence[Any]] = None,
    last_point: Optional[Tuple[int, int]] = None,
) -> ScreenshotPayload:
    """Resizes, optionally annotates (Set-of-Marks), and compresses a PIL Image in memory."""
    orig_w, orig_h = img.size

    if img.mode != "RGB":
        img = img.convert("RGB")

    # Strictly proportional downscale ONLY (never upscale past native resolution, never distort aspect ratio)
    if max_width > 0 and orig_w > max_width:
        ratio = max_width / float(orig_w)
        new_h = max(1, int(round(orig_h * ratio)))
        img = img.resize((int(max_width), new_h), Image.Resampling.LANCZOS)

    if annotate_elements or last_point is not None:
        img = annotate_control_image(
            img,
            orig_size=(orig_w, orig_h),
            elements=annotate_elements,
            last_point=last_point,
            origin=origin,
        )

    buf = io.BytesIO()
    img.save(buf, format="JPEG", quality=jpeg_quality, optimize=True)
    raw = buf.getvalue()
    b64 = base64.b64encode(raw).decode("ascii")

    logger.info(
        "Prepared in-memory screenshot %dx%d -> %dx%d (%d KB, origin=%s, redacted=%d)",
        orig_w,
        orig_h,
        img.width,
        img.height,
        max(1, len(raw) // 1024),
        origin,
        redacted_count,
    )
    return ScreenshotPayload(
        jpeg_bytes=raw,
        base64_str=b64,
        width=img.width,
        height=img.height,
        original_size=(orig_w, orig_h),
        byte_size=len(raw),
        origin=origin,
        redacted_count=redacted_count,
    )


def compute_thumbnail_signature(jpeg_bytes: bytes, size: Tuple[int, int] = (64, 36)) -> bytes:
    """Computes a tiny in-memory grayscale signature (2.3 KB) for fast screen-change detection."""
    with Image.open(io.BytesIO(jpeg_bytes)) as img:
        gray = img.convert("L").resize(size, Image.Resampling.BILINEAR)
        return gray.tobytes()


def compute_signature_diff(sig_a: Optional[bytes], sig_b: Optional[bytes]) -> float:
    """Returns normalized Mean Absolute Difference in [0.0, 1.0] between two grayscale signatures."""
    if not sig_a or not sig_b or len(sig_a) != len(sig_b):
        return 1.0
    total = sum(abs(a - b) for a, b in zip(sig_a, sig_b))
    return total / (255.0 * len(sig_a))


def capture_desktop_screenshot(
    max_width: int = 1920,
    jpeg_quality: int = 88,
    all_screens: bool = False,
    redact_rects: Optional[Sequence[Tuple[int, int, int, int]]] = None,
    annotate_elements: Optional[Sequence[Any]] = None,
    last_point: Optional[Tuple[int, int]] = None,
) -> ScreenshotPayload:
    """
    Captures the current Windows desktop (primary or full multi-monitor virtual desktop) into memory
    while excluding the assistant's own window via Win32 WDA_EXCLUDEFROMCAPTURE (zero flicker),
    optionally blacks out side-by-side sensitive/password-manager windows, downscales to max_width
    (default 1080p / 1920px), optionally overlays Set-of-Marks (#id) and LAST click crosshair,
    and compresses to JPEG. Never saves the image to disk or logs pixel content.
    """
    hwnd = get_assistant_hwnd()
    excluded = False
    origin = _get_virtual_screen_origin() if all_screens else (0, 0)
    try:
        if hwnd:
            excluded = set_window_exclude_from_capture(hwnd, True)
            if excluded:
                # Allow 1–2 DWM composition frames (~40ms) so the assistant window is excluded cleanly
                time.sleep(0.045)
        img = ImageGrab.grab(all_screens=bool(all_screens))
    except OSError as exc:
        raise RuntimeError(
            f"無法擷取目前桌面畫面（可能處於鎖定畫面或權限隔離狀態）：{exc}"
        ) from exc
    finally:
        if excluded and hwnd:
            set_window_exclude_from_capture(hwnd, False)

    redacted_count = 0
    if redact_rects:
        img, redacted_count = redact_screen_rects(img, redact_rects, origin=origin)
    return encode_image_for_vision(
        img,
        max_width=max_width,
        jpeg_quality=jpeg_quality,
        origin=origin,
        redacted_count=redacted_count,
        annotate_elements=annotate_elements,
        last_point=last_point,
    )
