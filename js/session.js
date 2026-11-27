// Session state machine: enter -> sitting -> out -> summary -> sit again.
// Owns the timer, milestones, the long minute, percentile, and the end screen.
import { CONFIG, COPY, fmt } from "./config.js";

// The end card's numbers come from the server (it timed the sit, counted the
// lights that went out meanwhile, and ranks it against today's real sits).

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// Seconds into the long minute (0..60), or -1 outside it.
function longMinuteSeconds(previewStart) {
  if (previewStart) {
    const s = (performance.now() - previewStart) / 1000;
    return s < 60 ? s : -1;
  }
  const d = new Date();
  const { hour, minute } = CONFIG.longMinuteUtc;
  if (d.getUTCHours() === hour && d.getUTCMinutes() === minute) return d.getUTCSeconds() + d.getUTCMilliseconds() / 1000;
  return -1;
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
    this.presence.onYou = (r) => { this.result = r; };
  }

  setServerState(s) { this.lastState = s; }

  previewLongMinute() { this._preview = performance.now(); this._chordPlayed = false; }

  // eases in over 8 s, holds, eases out over the last 10 s
  _longMinute() {
    const s = longMinuteSeconds(this._preview);
    if (s < 0) { this._preview = null; this._chordPlayed = false; return 0; }
    if (!this._chordPlayed) { this._chordPlayed = true; this.audio.longMinuteChord(); }
    return smooth(0, 8, s) * (1 - smooth(50, 60, s));
  }

  // phones: keep the screen awake while sitting (a locked screen would end the sit)
  async _wake(on) {
    try {
      if (on && "wakeLock" in navigator && document.visibilityState === "visible") {
        this._lock = await navigator.wakeLock.request("screen");
      } else if (!on && this._lock) { await this._lock.release(); this._lock = null; }
    } catch { /* not supported or refused: the sit still works, the screen may just dim */ }
  }

  enter() {
    this.audio.start();
    this._wake(true);
    this.state = "sitting";
    document.body.classList.add("sitting");
    this.startedAt = performance.now();
    this._milestonesFired.clear();
    this.scene.setRainSoft(0);
    this.scene.addMyLight();
    this.hud.show((this.lastState?.now ?? 0) + 1); // others already sitting, plus you
    this.hud.timer(0);
    this.presence.sitAgain();
    cancelAnimationFrame(this._raf);
    this._raf = requestAnimationFrame(() => this._loop());
  }

  _loop() {
    if (this.state !== "sitting") return;
    const still = performance.now() - this.startedAt;
    this.presence.setStill(still);
    this.scene.setLightStill("me", still);
    this.hud.timer(still);
    // milestones: the room rewards lasting
    if (still > 10 * 60e3 && !this._milestonesFired.has(10)) { this._milestonesFired.add(10); this.scene.setRainSoft(1); this.audio.soften(); }
    this.scene.setBrighten(this._longMinute());
    this.scene.tick();
    this._raf = requestAnimationFrame(() => this._loop());
  }

  out() {
    if (this.state !== "sitting") return;
    this.state = "out";
    document.body.classList.remove("sitting");
    this._wake(false);
    const still = performance.now() - this.startedAt;
    this.presence.markOut();
    this.scene.myLightOut();
    this.audio.chime();
    this.hud.fadeOut();
    this.stillMs = still;
    this.result = null;   // filled in by the server's reply, usually within ~100 ms
    this.others = Math.max(0, (this.lastState?.now ?? 1) - 1); // strangers sitting with you
    this._raf = requestAnimationFrame(() => this._idleLoop()); // keep the room alive
    setTimeout(() => this._summary(), 1600); // let the light fall first
  }

  _summary() {
    if (this.state !== "out") return;
    const r = this.result;
    this.pct = r ? r.pct : null;
        document.getElementById("endEyebrow").textContent = COPY.endEyebrow;
    document.getElementById("endTime").textContent = fmt(this.stillMs);
    document.getElementById("endLine").textContent = COPY.endLine(this.stillMs, this.others + 1);
    const stats = document.getElementById("endStats");
    stats.replaceChildren(...COPY.endStats(r ? r.during : null, this.pct).map((t) => { const d = document.createElement("div"); d.textContent = t; return d; }));
    this.endEl.hidden = false;
  }

  _idleLoop() {
    if (this.state === "sitting") return;
    this.scene.setBrighten(this._longMinute());
    this.scene.tick();
    this._raf = requestAnimationFrame(() => this._idleLoop());
  }

  sitAgain() {
    this.endEl.hidden = true;
    cancelAnimationFrame(this._raf);
    this.enter();
    this._rearm?.();
  }
  onRearm(fn) { this._rearm = fn; }

  async share() {
    const { openShare } = await import("./sharecard.js");
    await openShare({ snapshot: this.scene.snapshot(), stillMs: this.stillMs, others: this.others ?? 0, pct: this.pct });
  }
}
