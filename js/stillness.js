// Stillness detection. Any qualifying input ends the sit. That IS the rule.
// Grace period at start so the entry tap/click and settling don't count.
const EVENTS = ["mousemove", "pointermove", "touchmove", "wheel", "keydown"];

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
    // Ignore sub-pixel mouse jitter (some mice emit tiny moves).
    if (e && e.type === "mousemove") {
      const now = performance.now();
      if (this._lastMove && now - this._lastMove.t < 90) {
        const dx = e.clientX - this._lastMove.x, dy = e.clientY - this._lastMove.y;
        if (dx * dx + dy * dy < 9) { this._lastMove = { x: e.clientX, y: e.clientY, t: now }; return; }
      }
      this._lastMove = { x: e.clientX, y: e.clientY, t: now };
    }
    this.over = true;
    this.disarm();
    this.onOut();
  }
}
