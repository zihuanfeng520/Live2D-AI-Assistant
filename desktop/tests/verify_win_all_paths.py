"""Comprehensive live Windows Computer Use click & overlay alignment verification.

Manual / developer verification script (NOT bundled into release .exe builds).
Tests ALL 6 real production paths on a live Windows desktop:
1. Real Windows UIA inspection + Set-of-Marks (#ID) bounding box alignment
2. UIA #element_id direct native click
3. Vision single-screen 1920x1080 -> _map_shot_xy_to_native() -> Win32 SendInput mouse_click()
4. Vision multi-monitor virtual desktop (all_screens=True @ 1280px) -> mouse_click()
5. Vision 960x540 click on small CheckBox control
6. Click Edit box + Unicode type_unicode_text() + UIA read-back + live ControlGuideOverlay DPI alignment

Usage:
    python tests/verify_win_all_paths.py [--out-dir ./tmp_verify]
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
import traceback
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

# Production Per-Monitor DPI Awareness v2 (matches app/main.py)
if sys.platform == "win32":
    ctypes.windll.user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))

from PIL import Image, ImageGrab
from PyQt6.QtCore import Qt, QTimer, pyqtSignal
from PyQt6.QtWidgets import (
    QApplication,
    QCheckBox,
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QPushButton,
    QVBoxLayout,
    QWidget,
)

from app.computer_control import ComputerControlService
from app.desktop_window import ControlGuideOverlay
from app.vision import capture_desktop_screenshot
from app.win32_control import (
    get_screen_bounds,
    get_virtual_screen_bounds,
    inspect_foreground_uia_elements,
    list_monitors,
    mouse_click,
    read_focused_uia_state,
    type_unicode_text,
)


class RealTestApp(QWidget):
    show_guide_sig = pyqtSignal(int, int, int, int, str)
    hide_guide_sig = pyqtSignal()

    def __init__(self) -> None:
        super().__init__()
        self.setWindowTitle("Hanser Windows Click Verification App")
        self.setWindowFlags(self.windowFlags() | Qt.WindowType.WindowStaysOnTopHint)
        self.setStyleSheet(
            "QWidget { background: #181a20; color: #f2f4f8; font-family: 'Microsoft JhengHei UI'; font-size: 14px; }"
            "QPushButton { background: #2c3140; border: 2px solid #4a5572; border-radius: 8px; padding: 10px 18px; font-weight: bold; }"
            "QPushButton:pressed { background: #ff375f; }"
            "QLineEdit { background: #101218; border: 2px solid #00c4ff; border-radius: 8px; padding: 8px 12px; color: #ffffff; }"
            "QCheckBox { spacing: 10px; font-weight: bold; }"
        )
        self.resize(860, 480)
        self.move(320, 220)

        root = QVBoxLayout(self)
        root.setContentsMargins(32, 28, 32, 28)
        root.setSpacing(24)

        self.status_lbl = QLabel("實機點擊驗證視窗：等待點擊測試...")
        root.addWidget(self.status_lbl)

        row1 = QHBoxLayout()
        row1.setSpacing(28)
        self.btn_alpha = QPushButton("按鈕 A (左上目標)")
        self.btn_beta = QPushButton("按鈕 B (中上目標)")
        self.btn_gamma = QPushButton("按鈕 C (右上目標)")
        row1.addWidget(self.btn_alpha)
        row1.addWidget(self.btn_beta)
        row1.addWidget(self.btn_gamma)
        root.addLayout(row1)

        self.input_box = QLineEdit()
        self.input_box.setPlaceholderText("目標輸入框（驗證點擊聚焦＋打字）")
        self.input_box.setAccessibleName("目標輸入框")
        root.addWidget(self.input_box)

        row2 = QHBoxLayout()
        row2.setSpacing(28)
        self.chk_box = QCheckBox("驗證核取方塊 (CheckBox)")
        self.btn_submit = QPushButton("確認送出按鈕 (右下目標)")
        row2.addWidget(self.chk_box)
        row2.addStretch(1)
        row2.addWidget(self.btn_submit)
        root.addLayout(row2)

        self.hit_log = []
        for btn in (self.btn_alpha, self.btn_beta, self.btn_gamma, self.btn_submit):
            btn.clicked.connect(lambda _=False, b=btn: self._record_hit(b.text()))
        self.chk_box.toggled.connect(lambda checked: self._record_hit(f"CheckBox={checked}"))

    def _record_hit(self, label: str) -> None:
        pt = wintypes.POINT()
        ctypes.windll.user32.GetCursorPos(ctypes.byref(pt))
        self.hit_log.append((label, int(pt.x), int(pt.y)))
        self.status_lbl.setText(f"最新命中：{label} @ ({pt.x}, {pt.y}) | 累計 {len(self.hit_log)} 次")


def main() -> int:
    parser = argparse.ArgumentParser(description="Live Windows Computer Use click & overlay alignment verification")
    parser.add_argument(
        "--out-dir",
        type=Path,
        default=Path(tempfile.gettempdir()) / "hanser_click_verify",
        help="Directory to save verification proof screenshots",
    )
    args = parser.parse_args()
    out_dir: Path = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)

    app = QApplication([])
    win = RealTestApp()
    guide = ControlGuideOverlay()
    win.show_guide_sig.connect(guide.show_target)
    win.hide_guide_sig.connect(guide.hide_target)
    win.show()
    win.raise_()
    win.activateWindow()
    app.processEvents()
    time.sleep(0.5)

    monitors = list_monitors()
    scr_bounds = get_screen_bounds()
    virt_bounds = get_virtual_screen_bounds()
    dpr = float(QApplication.primaryScreen().devicePixelRatio() or 1.0)
    print(f"Monitors: {monitors}")
    print(f"Primary bounds: {scr_bounds} | Virtual bounds: {virt_bounds} | Primary DPI scale: {int(round(dpr * 100))}%")

    svc = ComputerControlService(None)

    def run_test() -> None:
        exit_code = [0]
        try:
            time.sleep(0.4)
            geo0 = win.geometry()
            mouse_click(int(round((geo0.x() + 120) * dpr)), int(round((geo0.y() + 24) * dpr)), button="left", clicks=1)
            time.sleep(0.25)

            title, elements, is_pwd = inspect_foreground_uia_elements(max_elements=80, max_depth=14, all_screens=False)
            print(f"\n[UIA] Foreground title='{title}', elements={len(elements)}, is_pwd={is_pwd}")
            for e in elements:
                print(f"  #{e.element_id:2d} [{e.control_type:10s}] '{e.name}' center=({e.x},{e.y}) size={e.width}x{e.height}")

            by_name = {e.name: e for e in elements if e.name}
            for req in ("按鈕 A (左上目標)", "按鈕 B (中上目標)", "按鈕 C (右上目標)", "確認送出按鈕 (右下目標)"):
                assert req in by_name, f"UIA missing expected control: {req}"

            # 1. UIA #element_id direct native click
            el_a = by_name["按鈕 A (左上目標)"]
            before = len(win.hit_log)
            mouse_click(el_a.x, el_a.y, button="left", clicks=1)
            time.sleep(0.18)
            assert len(win.hit_log) > before and win.hit_log[-1][0] == "按鈕 A (左上目標)"
            pt_a = win.hit_log[-1]
            print(f"\n[TEST 1 - UIA #ID Click] err=({pt_a[1]-el_a.x:+d},{pt_a[2]-el_a.y:+d})px PASS")

            # 2. Vision 1080p mapping + Set-of-Marks screenshot
            shot_1080 = capture_desktop_screenshot(
                max_width=1920, jpeg_quality=90, all_screens=False, annotate_elements=elements, last_point=(el_a.x, el_a.y)
            )
            sx_1080 = shot_1080.width / float(shot_1080.original_size[0])
            sy_1080 = shot_1080.height / float(shot_1080.original_size[1])
            som_img = Image.open(io.BytesIO(shot_1080.jpeg_bytes))
            geo = win.frameGeometry()
            sc_x1 = max(0, int(round(geo.x() * dpr * sx_1080)) - 20)
            sc_y1 = max(0, int(round(geo.y() * dpr * sy_1080)) - 20)
            sc_x2 = min(som_img.width, int(round((geo.x() + geo.width()) * dpr * sx_1080)) + 20)
            sc_y2 = min(som_img.height, int(round((geo.y() + geo.height()) * dpr * sy_1080)) + 20)
            som_img.crop((sc_x1, sc_y1, sc_x2, sc_y2)).save(out_dir / "verify_win_uia_som.png")

            el_b = by_name["按鈕 B (中上目標)"]
            vlm_bx = round((el_b.x - shot_1080.origin[0]) * sx_1080)
            vlm_by = round((el_b.y - shot_1080.origin[1]) * sy_1080)
            mapped_bx, mapped_by = svc._map_shot_xy_to_native(vlm_bx, vlm_by, False, shot_1080)
            before = len(win.hit_log)
            mouse_click(mapped_bx, mapped_by, button="left", clicks=1)
            time.sleep(0.18)
            assert len(win.hit_log) > before and win.hit_log[-1][0] == "按鈕 B (中上目標)"
            pt_b = win.hit_log[-1]
            print(f"[TEST 2 - Vision 1080p Click] err=({pt_b[1]-el_b.x:+d},{pt_b[2]-el_b.y:+d})px PASS")

            # 3. Vision all_screens=True @ 1280px
            shot_multi = capture_desktop_screenshot(max_width=1280, jpeg_quality=90, all_screens=True)
            el_c = by_name["按鈕 C (右上目標)"]
            vlm_cx = round((el_c.x - shot_multi.origin[0]) * (shot_multi.width / float(shot_multi.original_size[0])))
            vlm_cy = round((el_c.y - shot_multi.origin[1]) * (shot_multi.height / float(shot_multi.original_size[1])))
            mapped_cx, mapped_cy = svc._map_shot_xy_to_native(vlm_cx, vlm_cy, True, shot_multi)
            before = len(win.hit_log)
            mouse_click(mapped_cx, mapped_cy, button="left", clicks=1)
            time.sleep(0.18)
            assert len(win.hit_log) > before and win.hit_log[-1][0] == "按鈕 C (右上目標)"
            pt_c = win.hit_log[-1]
            print(f"[TEST 3 - Vision VirtualDesktop 720p Click] err=({pt_c[1]-el_c.x:+d},{pt_c[2]-el_c.y:+d})px PASS")

            # 4. Vision 960x540 CheckBox click
            el_chk = next((e for e in elements if e.control_type == "CheckBox"), None)
            assert el_chk is not None
            shot_540 = capture_desktop_screenshot(max_width=960, jpeg_quality=88, all_screens=False)
            vlm_kx = round((el_chk.x - shot_540.origin[0]) * (shot_540.width / float(shot_540.original_size[0])))
            vlm_ky = round((el_chk.y - shot_540.origin[1]) * (shot_540.height / float(shot_540.original_size[1])))
            mapped_kx, mapped_ky = svc._map_shot_xy_to_native(vlm_kx, vlm_ky, False, shot_540)
            before = len(win.hit_log)
            mouse_click(mapped_kx, mapped_ky, button="left", clicks=1)
            time.sleep(0.18)
            assert len(win.hit_log) > before and "CheckBox=True" in win.hit_log[-1][0]
            pt_k = win.hit_log[-1]
            print(f"[TEST 4 - Vision 960x540 CheckBox Click] err=({pt_k[1]-el_chk.x:+d},{pt_k[2]-el_chk.y:+d})px PASS")

            # 5. Click Edit + Unicode typing + UIA readback
            el_edit = next((e for e in elements if e.control_type == "Edit"), None)
            assert el_edit is not None
            mouse_click(el_edit.x, el_edit.y, button="left", clicks=1)
            time.sleep(0.15)
            ok_type, _ = type_unicode_text("Hanser精準點擊測試OK!")
            time.sleep(0.15)
            f_type, f_name, readback = read_focused_uia_state()
            assert ok_type and win.input_box.text() == "Hanser精準點擊測試OK!"
            print(f"[TEST 5 - Click + Type + UIA Readback] focused=[{f_type}] '{f_name}' readback='{readback}' PASS")

            # 6. Live ControlGuideOverlay DPI alignment + Submit click
            el_sub = by_name["確認送出按鈕 (右下目標)"]
            win.show_guide_sig.emit(
                el_sub.x - el_sub.width // 2,
                el_sub.y - el_sub.height // 2,
                el_sub.width,
                el_sub.height,
                "只指不點引導驗證：請點擊「確認送出按鈕」",
            )
            time.sleep(0.45)
            raw_guide = ImageGrab.grab(all_screens=False)
            crop_x1 = max(0, int(round(geo.x() * dpr)) - 20)
            crop_y1 = max(0, int(round(geo.y() * dpr)) - 20)
            crop_x2 = min(raw_guide.width, int(round((geo.x() + geo.width()) * dpr)) + 20)
            crop_y2 = min(raw_guide.height, int(round((geo.y() + geo.height()) * dpr)) + 20)
            raw_guide.crop((crop_x1, crop_y1, crop_x2, crop_y2)).save(out_dir / "verify_win_guide_overlay.png")
            win.hide_guide_sig.emit()
            time.sleep(0.12)

            vlm_sx = round((el_sub.x - shot_1080.origin[0]) * sx_1080)
            vlm_sy = round((el_sub.y - shot_1080.origin[1]) * sy_1080)
            mapped_sx, mapped_sy = svc._map_shot_xy_to_native(vlm_sx, vlm_sy, False, shot_1080)
            before = len(win.hit_log)
            mouse_click(mapped_sx, mapped_sy, button="left", clicks=1)
            time.sleep(0.18)
            assert len(win.hit_log) > before and win.hit_log[-1][0] == "確認送出按鈕 (右下目標)"
            pt_s = win.hit_log[-1]
            print(f"[TEST 6 - Submit Button + Guide Mode DPI] err=({pt_s[1]-el_sub.x:+d},{pt_s[2]-el_sub.y:+d})px PASS")
            print(f"\nALL 6 VERIFICATIONS PASSED! Proof screenshots saved to: {out_dir}")
        except Exception:
            traceback.print_exc()
            exit_code[0] = 1
        finally:
            win.hide_guide_sig.emit()
            QTimer.singleShot(80, lambda: app.exit(exit_code[0]))

    threading.Thread(target=run_test, daemon=True).start()
    return int(app.exec())


if __name__ == "__main__":
    raise SystemExit(main())
