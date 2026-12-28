/**
 * Bridge between the web UI and the PyQt6 desktop overlay host.
 * Reports interactive UI element bounding boxes (input bar, toolbar, open modals) so the
 * Windows click-through controller enables clicks over UI controls while letting clicks
 * everywhere else pass straight through to the desktop behind Hanser.
 */
export class DesktopBridge {
  constructor() {
    this.isDesktopApp = false;
    this._lastPayload = "";
    this._timer = null;
  }

  init(isDesktopApp) {
    this.isDesktopApp = Boolean(isDesktopApp);
    if (!this.isDesktopApp) return;

    this._syncHitRects();
    window.addEventListener("resize", () => this._syncHitRects());
    this._timer = setInterval(() => this._syncHitRects(), 250);
  }

  syncNow() {
    if (this.isDesktopApp) {
      this._syncHitRects();
    }
  }

  _syncHitRects() {
    const selectors = [
      "[data-interactive='true']",
      ".modal-backdrop.open",
      ".modal-backdrop.open .modal-card",
      ".history-drawer.open",
      ".confirm-dialog.open",
      ".confirm-dialog.open .confirm-card",
    ];
    const rects = [];
    const seen = new Set();

    for (const sel of selectors) {
      document.querySelectorAll(sel).forEach((el) => {
        if (seen.has(el)) return;
        seen.add(el);
        const style = window.getComputedStyle(el);
        if (style.display === "none" || style.visibility === "hidden" || style.pointerEvents === "none" || Number(style.opacity) === 0) {
          return;
        }
        const r = el.getBoundingClientRect();
        if (r.width > 2 && r.height > 2) {
          rects.push({
            x: Math.round(r.left),
            y: Math.round(r.top),
            width: Math.round(r.width),
            height: Math.round(r.height),
          });
        }
      });
    }

    const serialized = JSON.stringify(rects);
    if (serialized === this._lastPayload) return;
    this._lastPayload = serialized;

    fetch("/api/desktop/hit-rects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rects }),
    }).catch(() => {});
  }
}
