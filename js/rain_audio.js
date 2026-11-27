// Procedural audio: rain from filtered noise, a bell for the light-out chime,
// and a soft chord for the long minute. No audio assets required.
// To use a real rain recording instead, drop assets/rain.mp3 next to index.html
// and set USE_FILE below. (Suggested source: freesound.org, search "rain window loop".)
const USE_FILE = false;

export class RainAudio {
  constructor() { this.ctx = null; this.started = false; this.muted = localStorage.getItem("qr-muted") === "1"; }
  start() {
    if (this.started) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.started = true;
    // everything goes through one master gain so sound can be muted cleanly
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 1;
    this.master.connect(this.ctx.destination);
    if (USE_FILE) { this._file(); return; }
    // Brown-ish noise -> lowpass -> slow amplitude swell = rain on a window.
    const ctx = this.ctx;
    const len = ctx.sampleRate * 4;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.02 * white) / 1.02;
      d[i] = last * 3.2;
    }
    const src = ctx.createBufferSource();
    src.buffer = buf; src.loop = true;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass"; lp.frequency.value = 1400; lp.Q.value = 0.4;
    this.rainFilter = lp;
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass"; hp.frequency.value = 180;
    this.gain = ctx.createGain(); this.gain.gain.value = 0.0;
    src.connect(lp); lp.connect(hp); hp.connect(this.gain); this.gain.connect(this.master);
    src.start();
    this.gain.gain.linearRampToValueAtTime(0.16, ctx.currentTime + 3);
    this._plinkTimer = setInterval(() => this._plink(), 900);
  }
  _file() {
    fetch("./assets/rain.mp3").then(r => r.arrayBuffer()).then(b => this.ctx.decodeAudioData(b)).then(buf => {
      const src = this.ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      this.gain = this.ctx.createGain(); this.gain.gain.value = 0.16;
      src.connect(this.gain); this.gain.connect(this.master); src.start();
    }).catch(() => {});
  }
  _plink() { // occasional droplet
    if (Math.random() < 0.55 || !this.ctx) return;
    const ctx = this.ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = "sine"; o.frequency.value = 1800 + Math.random() * 2400;
    g.gain.setValueAtTime(0.0, ctx.currentTime);
    g.gain.linearRampToValueAtTime(0.012 + Math.random() * 0.012, ctx.currentTime + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.09);
    o.connect(g); g.connect(this.master);
    o.start(); o.stop(ctx.currentTime + 0.1);
  }
  // test build: sound on/off (remembered between visits)
  setMuted(m) {
    this.muted = m;
    localStorage.setItem("qr-muted", m ? "1" : "0");
    if (!this.ctx) return;
    const g = this.master.gain, t = this.ctx.currentTime;
    g.cancelScheduledValues(t); g.setValueAtTime(g.value, t);
    g.linearRampToValueAtTime(m ? 0 : 1, t + 0.4);
  }
  soften() { if (this.rainFilter) this.rainFilter.frequency.linearRampToValueAtTime(700, this.ctx.currentTime + 8); }
  chime() { // the light-out bell: a fifth, soft decay
    if (!this.ctx) return;
    const ctx = this.ctx;
    for (const [f, v] of [[523.25, 0.05], [783.99, 0.03]]) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(v, ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 1.8);
      o.connect(g); g.connect(this.master);
      o.start(); o.stop(ctx.currentTime + 1.9);
    }
  }
  longMinuteChord() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    for (const f of [261.63, 329.63, 392.0]) {
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type = "sine"; o.frequency.value = f;
      g.gain.setValueAtTime(0.0001, ctx.currentTime);
      g.gain.linearRampToValueAtTime(0.02, ctx.currentTime + 6);
      g.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + 55);
      o.connect(g); g.connect(this.master);
      o.start(); o.stop(ctx.currentTime + 56);
    }
  }
}
