import { CONFIG, COPY, fmt } from "./config.js";

export class Hud {
  constructor() {
    this.el = document.getElementById("hud");
    this.l1 = document.getElementById("line1");
    this.l2 = document.getElementById("line2");
    this.timerEl = document.getElementById("timer");
    this.badge = document.getElementById("offlineBadge");
    this.enterCount = document.getElementById("enterCount");
  }
  // one serif line on arrival; it fades so the room can take over
  // the arrival line and the counter always show the same number
  _counter(n) {
    const st = this._state || {};
    const parts = [COPY.counter(n, st.outToday ?? 0)];
    const lt = COPY.longestToday(st.longestTodayMs ?? 0, st.longestTodayTz);
    if (lt) parts.push(lt);
    this.l2.textContent = parts.join("   ·   ");
  }
  show(n) {
    this._n = n;
    this.l1.textContent = n > 1 ? COPY.arrive(n) : COPY.arriveSolo;
    this._counter(n);
    this.el.classList.remove("quiet");
    this.el.classList.add("on");
    this.timerEl.classList.add("on");
    clearTimeout(this._q);
    this._q = setTimeout(() => this.el.classList.add("quiet"), CONFIG.hudLineMs);
  }
  tick(state) {
    if (!state) return;
    this._state = state;
    const now = state.now ?? 0;
    // while the arrival line is showing, it follows the room (up or down) with the counter
    if (this.el.classList.contains("on") && !this.el.classList.contains("quiet") && now > 0 && now !== this._n) {
      this._n = now;
      this.l1.textContent = now > 1 ? COPY.arrive(now) : COPY.arriveSolo;
    }
    this._counter(now > 0 ? now : (this._n || 0));   // same number as the line while it shows
    // arrival screen: a live count of who's already sitting
    if (this.enterCount) {
      const n = state.now ?? 0;
      this.enterCount.replaceChildren();
      if (n > 0) { const d = document.createElement("span"); d.className = "dot"; this.enterCount.append(d); }
      this.enterCount.append(COPY.hereNow(n));
    }
  }
  timer(ms) { const s = fmt(ms); if (s !== this._t) { this._t = s; this.timerEl.textContent = s; } }
  // on: false | true (connection lost) | "full" (room at capacity) | "busy" (too many from this network)
  offline(on) {
    this.badge.hidden = !on;
    if (on) this.badge.textContent = COPY.offline(on);
  }
  fadeOut() { this.el.classList.remove("on", "quiet"); this.timerEl.classList.remove("on"); }
}
