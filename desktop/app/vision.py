"""In-memory desktop screen capture, multi-monitor support, and sensitive window redaction (never written to disk)."""
from __future__ import annotations

import base64
import ctypes
import io
import logging
import sys
import time
from dataclasses import dataclass
from typing import List, Optional, Sequence, Tuple

from PIL import Image, ImageDraw, ImageGrab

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


def encode_image_for_vision(
    img: Image.Image,
    max_width: int = 1280,
    jpeg_quality: int = 80,
    origin: Tuple[int, int] = (0, 0),
    redacted_count: int = 0,
) -> ScreenshotPayload:
    """Resizes and compresses a PIL Image in memory without ever writing to disk."""
    orig_w, orig_h = img.size

    if img.mode != "RGB":
        img = img.convert("RGB")

    if orig_w > max_width:
        ratio = max_width / float(orig_w)
        new_h = max(1, int(orig_h * ratio))
        img = img.resize((max_width, new_h), Image.Resampling.LANCZOS)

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
    max_width: int = 1280,
    jpeg_quality: int = 80,
    all_screens: bool = False,
    redact_rects: Optional[Sequence[Tuple[int, int, int, int]]] = None,
) -> ScreenshotPayload:
    """
    Captures the current Windows desktop (primary or full multi-monitor virtual desktop) into memory
    while excluding the assistant's own window via Win32 WDA_EXCLUDEFROMCAPTURE (zero flicker),
    optionally blacks out side-by-side sensitive/password-manager windows, downscales if wider than
    max_width, and compresses to JPEG. Never saves the image to disk or logs pixel content.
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
    )
