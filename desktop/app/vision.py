"""In-memory desktop screen capture and resizing for AI vision analysis (never written to disk)."""
from __future__ import annotations

import base64
import io
import logging
import time
from dataclasses import dataclass
from typing import Optional, Tuple

from PIL import Image, ImageGrab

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


def encode_image_for_vision(
    img: Image.Image, max_width: int = 1280, jpeg_quality: int = 80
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
        "Prepared in-memory screenshot %dx%d -> %dx%d (%d KB)",
        orig_w,
        orig_h,
        img.width,
        img.height,
        max(1, len(raw) // 1024),
    )
    return ScreenshotPayload(
        jpeg_bytes=raw,
        base64_str=b64,
        width=img.width,
        height=img.height,
        original_size=(orig_w, orig_h),
        byte_size=len(raw),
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


def capture_desktop_screenshot(max_width: int = 1280, jpeg_quality: int = 80) -> ScreenshotPayload:
    """
    Captures the current Windows desktop into memory while excluding the assistant's own
    window via Win32 WDA_EXCLUDEFROMCAPTURE (zero flicker), downscales if wider than max_width,
    and compresses to JPEG. Never saves the image to disk or logs its pixel content.
    """
    hwnd = get_assistant_hwnd()
    excluded = False
    try:
        if hwnd:
            excluded = set_window_exclude_from_capture(hwnd, True)
            if excluded:
                # Allow 1–2 DWM composition frames (~40ms) so the assistant window is excluded cleanly
                time.sleep(0.045)
        img = ImageGrab.grab(all_screens=False)
    except OSError as exc:
        raise RuntimeError(
            f"無法擷取目前桌面畫面（可能處於鎖定畫面或權限隔離狀態）：{exc}"
        ) from exc
    finally:
        if excluded and hwnd:
            set_window_exclude_from_capture(hwnd, False)
    return encode_image_for_vision(img, max_width=max_width, jpeg_quality=jpeg_quality)
