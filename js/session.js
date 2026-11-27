// Session state machine: enter -> sitting -> out -> summary -> sit again.
// Owns the timer, milestones, percentile, and the end screen.
import { CONFIG, COPY, fmt } from "./config.js";

// Percentile from a stillness-duration model (median sit ~75s).
// Swap for real distribution data later: the server can send quantiles in state.
export function percentile(ms) {
  const p = 100 * (1 - Math.exp(-ms / 75000));
  return Math.max(1, Math.min(99, Math.round(p)));
}

export class Session {
  constructor({ scene, audio, hud, presence }) {
    this.scene = scene; this.audio = audio; this.hud = hud; this.presence = presence;
    this.state = "idle";
    this.startedAt = 0;
    this.lastState = null; // latest server state frame
    this._milestonesFired = new Set();
    this.endEl = document.getElementById("end");
    document.getElementById("againBtn").onclick = () => this.sitAgain();
    document.getElementById("shareBtn").onclick = () => this.share();
  }

  setServerState(s) {
    this.lastState = s;
    if (this.state === "sitting") this.hud.tick(s);
    this._longMinute(s);
  }

  _longMinute(s) {
    const active = !!(s.longMinute && s.longMinute.active);
    if (active && !this._lm) {
      this._lm = true;
      this.audio.longMinuteChord();
      this._lmRamp = 0;
    } else if (!active) this._lm = false;
  }

  enter() {
    this.audio.start();
    this.state = "sitting";
    this.startedAt = performance.now();
    this._milestonesFired.clear();
    this.hud.show(Math.max(0, (this.lastState?.now ?? 1) - 1));
    this.presence.sitAgain();
    this._raf = requestAnimationFrame(() => this._loop());
  }

  _loop() {
    if (this.state !== "sitting") return;
    const still = performance.now() - this.startedAt;
    this.presence.setStill(still);
    // milestones: the room rewards lasting
    if (still > 10 * 60e3 && !this._milestonesFired.has(10)) { this._milestonesFired.add(10); this.scene.setRainSoft(1); this.audio.soften(); }
    // long-minute brightening eases in/out across the minute
    const target = this._lm ? 1 : 0;
    this._lmRamp = Math.min(1, Math.max(0, (this._lmRamp ?? 0) + (target ? 0.012 : -0.02)));
    this.scene.setBrighten(this._lmRamp);
    this.scene.tick();
    this._raf = requestAnimationFrame(() => this._loop());
  }

  out() {
    if (this.state !== "sitting") return;
    this.state = "out";
    const still = performance.now() - this.startedAt;
    this.presence.markOut();
    this.scene.myLightOut();
    this.audio.chime();
    this.hud.fadeOut();
    this.stillMs = still;
    this.pct = percentile(still);
    setTimeout(() => this._summary(), 1400); // let the light fall first
  }

  _summary() {
    const out = this.lastState?.outToday ?? 0;
    document.getElementById("endTime").textContent = fmt(this.stillMs);
    document.getElementById("endLine").textContent = COPY.endLine(this.stillMs);
    document.getElementById("endStats").textContent = COPY.endStats(out, this.pct);
    this.endEl.hidden = false;
    // keep the room rendering behind the summary
    this._raf = requestAnimationFrame(() => this._idleLoop());
  }

  _idleLoop() {
    if (this.state === "sitting") return;
    this.scene.setBrighten(0);
    this.scene.tick();
    this._raf = requestAnimationFrame(() => this._idleLoop());
  }

  sitAgain() {
    this.endEl.hidden = true;
    cancelAnimationFrame(this._raf);
    this.scene.setRainSoft(0);
    this.enter();
    this._rearm?.();
  }
  onRearm(fn) { this._rearm = fn; }

  async share() {
    const { shareCard } = await import("./sharecard.js");
    const withN = this.lastState?.now ?? 1;
    await shareCard({ snapshot: this.scene.snapshot(), stillMs: this.stillMs, withN, pct: this.pct });
  }
}
