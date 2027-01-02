"""Real end-to-end 5-zone fullscreen physical click calibration test for Windows Computer Use.

Manual / developer verification script (NOT bundled into release .exe builds).
Creates a fullscreen PyQt6 canvas with 5 colored target squares, captures the desktop at BOTH
1920x1080 and 1280x720 via production capture_desktop_screenshot(), detects target centroids
directly on the downscaled JPEG screenshots (simulating a VLM), maps them via
ComputerControlService._map_shot_xy_to_native(), fires real Win32 SendInput mouse_click(),
and verifies exact physical pixel error (<= 3px).

Usage:
    python tests/verify_click_accuracy_real.py [--out-dir ./tmp_verify]
"""
from __future__ import annotations

import argparse
import ctypes
import ctypes.wintypes as wintypes
import io
import sys
import tempfile
import threading
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

if sys.platform == "win32":
    ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))

from PIL import Image, ImageDraw
from PyQt6.QtCore import QRect, Qt, QTimer
from PyQt6.QtGui import QColor, QPainter
from PyQt6.QtWidgets import QApplication, QWidget

from app.computer_control import ComputerControlService
from app.vision import capture_desktop_screenshot
from app.win32_control import get_screen_bounds, mouse_click

TARGETS = [
    ("Top-Left", (255, 20, 147), 0.16, 0.20),
    ("Top-Right", (0, 230, 118), 0.84, 0.20),
    ("Center", (255, 196, 0), 0.50, 0.50),
    ("Bottom-Left", (0, 191, 255), 0.18, 0.80),
    ("Bottom-Right", (179, 136, 255), 0.82, 0.80),
]


class CalibrationCanvas(QWidget):
    def __init__(self) -> None:
        super().__init__()
        self.setWindowTitle("Hanser Click Calibration Target")
        self.setWindowFlags(Qt.WindowType.FramelessWindowHint | Qt.WindowType.WindowStaysOnTopHint)
        scr = QApplication.primaryScreen()
        self.dpr = float(scr.devicePixelRatio() or 1.0)
        self.setGeometry(scr.geometry())
        self.clicks = []

    def paintEvent(self, _ev) -> None:
        p = QPainter(self)
        p.fillRect(self.rect(), QColor(20, 22, 30))
        w, h = self.width(), self.height()
        box = 48
        for _name, rgb, fx, fy in TARGETS:
            cx, cy = int(w * fx), int(h * fy)
            p.fillRect(QRect(cx - box // 2, cy - box // 2, box, box), QColor(*rgb))

    def mousePressEvent(self, ev) -> None:
        pt = wintypes.POINT()
        ctypes.windll.user32.GetCursorPos(ctypes.byref(pt))
        gp = ev.globalPosition()
        self.clicks.append({
            "phys_x": int(pt.x),
            "phys_y": int(pt.y),
            "qt_log_x": round(gp.x(), 1),
            "qt_log_y": round(gp.y(), 1),
        })


def find_color_centroid(img: Image.Image, target_rgb):
    px = img.load()
    w, h = img.size
    tr, tg, tb = target_rgb
    sx = sy = cnt = 0
    for y in range(0, h, 2):
        for x in range(0, w, 2):
            r, g, b = px[x, y]
            if abs(r - tr) < 35 and abs(g - tg) < 35 and abs(b - tb) < 35:
                sx += x
                sy += y
                cnt += 1
    assert cnt > 15, f"Target color {target_rgb} not found in screenshot (cnt={cnt})"
    return sx / cnt, sy / cnt


def main() -> int:
    parser = argparse.ArgumentParser(description="5-zone fullscreen physical click calibration test")
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path(tempfile.gettempdir()) / "hanser_click_verify",
        help="Directory to save calibration proof image",
    )
    args = parser.parse_args()
    out_dir: Path = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)

    app = QApplication([])
    win = CalibrationCanvas()
    win.show()
    app.processEvents()
    time.sleep(0.45)

    _, _, phys_w, phys_h = get_screen_bounds()
    dpr = win.dpr
    svc = ComputerControlService(None)
    results = []
    proof_img = None

    def run_test() -> None:
        nonlocal proof_img
        time.sleep(0.4)
        for test_max_w in (1920, 1280):
            shot = capture_desktop_screenshot(max_width=test_max_w, jpeg_quality=92, all_screens=False)
            img = Image.open(io.BytesIO(shot.jpeg_bytes)).convert("RGB")
            if test_max_w == 1920:
                proof_img = img.copy()
                draw = ImageDraw.Draw(proof_img)
            for name, rgb, fx, fy in TARGETS:
                exp_phys_x = int(round(int(win.width() * fx) * dpr))
                exp_phys_y = int(round(int(win.height() * fy) * dpr))
                shot_x, shot_y = find_color_centroid(img, rgb)
                mapped_x, mapped_y = svc._map_shot_xy_to_native(shot_x, shot_y, False, shot)

                before_n = len(win.clicks)
                mouse_click(mapped_x, mapped_y, button="left", clicks=1)
                for _ in range(25):
                    if len(win.clicks) > before_n:
                        break
                    time.sleep(0.02)
                assert len(win.clicks) > before_n, f"Click did not hit window for {name} @ {test_max_w}p!"
                hit = win.clicks[-1]
                dx = hit["phys_x"] - exp_phys_x
                dy = hit["phys_y"] - exp_phys_y
                results.append({
                    "res": f"{shot.width}x{shot.height}",
                    "target": name,
                    "shot_xy": (round(shot_x, 1), round(shot_y, 1)),
                    "mapped_xy": (mapped_x, mapped_y),
                    "actual_hit": (hit["phys_x"], hit["phys_y"]),
                    "expected": (exp_phys_x, exp_phys_y),
                    "err_px": (dx, dy),
                })
                if test_max_w == 1920:
                    lx = int(round(hit["phys_x"] * (shot.width / phys_w)))
                    ly = int(round(hit["phys_y"] * (shot.height / phys_h)))
                    draw.line([lx - 18, ly, lx + 18, ly], fill=(255, 255, 255), width=3)
                    draw.line([lx, ly - 18, lx, ly + 18], fill=(255, 255, 255), width=3)
                    draw.ellipse([lx - 10, ly - 10, lx + 10, ly + 10], outline=(255, 40, 70), width=3)
        QTimer.singleShot(50, app.quit)

    threading.Thread(target=run_test, daemon=True).start()
    app.exec()

    if proof_img is not None:
        proof_img.save(out_dir / "verify_click_accuracy_real.png")

    print(f"Native Display: {phys_w}x{phys_h}, Windows DPI Scale: {int(round(dpr * 100))}% (dpr={dpr})")
    max_err = 0
    for r in results:
        ex, ey = r["err_px"]
        max_err = max(max_err, abs(ex), abs(ey))
        print(
            f"  [{r['res']}] {r['target']:12s} shot={r['shot_xy']} -> mapped={r['mapped_xy']} "
            f"-> hit={r['actual_hit']} (expected={r['expected']}) err=({ex:+d}, {ey:+d}) px"
        )
    print(f"MAX PHYSICAL ERROR ACROSS ALL 10 REAL CLICKS: {max_err} px")
    assert max_err <= 3, f"Click error too large: {max_err}px"
    print("REAL PHYSICAL CLICK ACCURACY VERIFICATION 100% PASSED!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
