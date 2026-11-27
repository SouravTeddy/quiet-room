import { COPY } from "./config.js";

export class Hud {
  constructor() {
    this.el = document.getElementById("hud");
    this.l1 = document.getElementById("line1");
    this.l2 = document.getElementById("line2");
    this.badge = document.getElementById("offlineBadge");
  }
  show(n) {
    this.l1.textContent = n > 0 ? COPY.arrive(n) : COPY.arriveSolo;
    this.el.classList.add("on");
  }
  tick(state) {
    if (!state) return;
    const parts = [COPY.counter(state.now ?? 0, state.outToday ?? 0)];
    const lt = COPY.longestToday(state.longestTodayMs ?? 0, state.longestTodayTz);
    if (lt) parts.push(lt);
    this.l2.textContent = parts.join("   ·   ");
  }
  offline(on) { this.badge.hidden = !on; }
  fadeOut() { this.el.classList.remove("on"); }
}
