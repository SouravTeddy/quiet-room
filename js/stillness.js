// Stillness detection. Any qualifying input ends the sit. That IS the rule.
// Grace period at start so the entry tap/click and settling don't count.
// Touching counts too: a tap or click ends the sit, not just movement.
const EVENTS = ["mousemove", "pointermove", "pointerdown", "mousedown", "touchstart", "touchmove", "wheel", "keydown"];

export class Stillness {
  constructor(graceMs, onOut) {
    this.graceMs = graceMs;
    this.onOut = onOut;
    this.armed = false;
    this.over = false;
    this.enabled = true;          // test build can switch detection off
    this.ignore = () => false;    // test build: inputs aimed at the test bar don't count
    this._handler = (e) => this._input(e);
    this._vis = () => { if (document.hidden) this._input(); };
  }
  arm() {
    this.disarm();
    this.over = false;
    this.armed = false;
    this._origin = null;
    clearTimeout(this._g);
    this._g = setTimeout(() => { if (!this.over) this.armed = true; }, this.graceMs);
    for (const ev of EVENTS) window.addEventListener(ev, this._handler, { passive: true });
    document.addEventListener("visibilitychange", this._vis);
    window.addEventListener("blur", this._handler);
  }
  disarm() {
    for (const ev of EVENTS) window.removeEventListener(ev, this._handler);
    document.removeEventListener("visibilitychange", this._vis);
    window.removeEventListener("blur", this._handler);
  }
  _input(e) {
    if (!this.armed || this.over || !this.enabled) return;
    if (e && this.ignore(e)) return;
    // Mouse jitter: some mice report tiny movements on their own. The first
    // pointer report only sets where the hand rests; after that, the sit ends
    // once the pointer has drifted more than 4 px from there (slow creeping adds up).
    if (e && (e.type === "mousemove" || e.type === "pointermove") && e.pointerType !== "touch") {
      if (!this._origin) { this._origin = { x: e.clientX, y: e.clientY }; return; }
      const dx = e.clientX - this._origin.x, dy = e.clientY - this._origin.y;
      if (dx * dx + dy * dy < 16) return;
    }
    this.over = true;
    this.disarm();
    this.onOut();
  }
}
