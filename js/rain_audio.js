// Procedural audio: rain from filtered noise, a bell for the light-out chime,
// and a soft chord for the long minute. No audio assets required.
// To use a real rain recording instead, drop assets/rain.mp3 next to index.html
// and set USE_FILE below. (Suggested source: freesound.org, search "rain window loop".)
const USE_FILE = false;

// Background music: piano with rain. One track at a time, picked at random,
// never the same track twice in a row. Fades in and out.
export const TRACKS = [
  // lufs: measured integrated loudness; each track is levelled to the same loudness
  { file: "./assets/music/calm-piano-with-rain.mp3", title: "calm piano with rain", lufs: -16.0 },
  { file: "./assets/music/a-rainy-day.mp3", title: "a rainy day", lufs: -11.0 },
  { file: "./assets/music/the-silent-blue-hour.mp3", title: "the silent blue hour", lufs: -20.6 },
  { file: "./assets/music/warm-rain.mp3", title: "warm rain", lufs: -13.3 },                          // grand_project, Pixabay licence
  { file: "./assets/music/gymnopedie-no-1.mp3", title: "gymnopédie no. 1", lufs: -20.4 },             // Kevin MacLeod, CC BY 4.0 (credited in the footer)
];
export const MIX_KEYS = ["music", "rain", "road", "splash", "fireworks"];
const MUSIC_LUFS = -18;
const trackGain = (t) => Math.min(1.6, Math.pow(10, (MUSIC_LUFS - (t.lufs ?? MUSIC_LUFS)) / 20));

// Recorded sounds (all levelled to -20 LUFS / the splash to -16 when prepared):
//  rain-loop: Mixkit "Long rain ambience" (90 s, seamless) - the rain outside
//  wet-road-loop: Mixkit "Driving in the rain" (32 s, seamless) - tyres on the wet road
//  glass-splash: spray hitting the window (1.1 s; its peak is ~0.38 s in)
// Levels relative to the music (which sits at about -23 LUFS):
// The mix (a calm rainy evening): music soft in the background, the rain just under it,
// a passing car rising a little above both, the splash the brief loudest moment.
const RAIN_REAL = 0.162;     // tuned by ear (was 0.3 x 54%)
const ROAD_MAX = 0.23;       // a car right outside: a few dB above the music, never drowning its splash
const SPLASH_GAIN = 0.2;     // tuned by ear (0.88 x 23%, -12.8 dB)
const SPLASH_PEAK = 0.6;     // seconds from the start of the splash file to its peak (it builds, hits, then decays ~1 s)
const MUSIC_LEVEL = 0.138;  // tuned by ear (was 0.3 x 46%): soft, in the background
const RAIN_WITH_MUSIC = 0.038; // (generated rain, only until the recording loads) matched to RAIN_REAL
const FIREWORKS_GAIN = 1.33; // tuned by ear
const FADE = 4;             // seconds

export class RainAudio {
  constructor() {
    this.ctx = null; this.started = false; this.muted = localStorage.getItem("qr-muted") === "1";
    // mixer: a multiplier per sound on top of the balanced defaults (1 = as designed)
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem("qr-mix-v3") || "{}"); localStorage.removeItem("qr-mix"); localStorage.removeItem("qr-mix-v2"); } catch {}
    this.mix = Object.fromEntries(MIX_KEYS.map((k) => [k, typeof saved[k] === "number" ? saved[k] : 1]));
  }
  setMix(key, value) {
    this.mix[key] = value;
    localStorage.setItem("qr-mix-v3", JSON.stringify(this.mix));
    if (this.bus?.[key]) this.bus[key].gain.setTargetAtTime(value, this.ctx.currentTime, 0.05);
  }
  start() {
    if (this.started) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    // iPhone/iPad: play like a music app, so the side silent switch doesn't mute the room
    try { if (navigator.audioSession) navigator.audioSession.type = "playback"; } catch {}
    this.ctx = new AC();
    this.started = true;
    // everything goes through one master gain so sound can be muted cleanly
    this.master = this.ctx.createGain();
    this.master.gain.value = this.muted ? 0 : 1;
    this.master.connect(this.ctx.destination);
    // one fader per kind of sound (test build: the mixer sliders move these)
    this.bus = {};
    for (const k of MIX_KEYS) { const g = this.ctx.createGain(); g.gain.value = this.mix[k]; g.connect(this.master); this.bus[k] = g; }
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
    src.connect(lp); lp.connect(hp); hp.connect(this.gain); this.gain.connect(this.bus.rain);
    src.start();
    this.gain.gain.linearRampToValueAtTime(TRACKS.length ? RAIN_WITH_MUSIC : 0.16, ctx.currentTime + 3);
    this._plinkTimer = setInterval(() => this._plink(), 900);
    this._music();
    this._recordings();
  }

  // ---- recordings ------------------------------------------------------------
  _recordings() {
    const ctx = this.ctx;
    this.buf = {};
    const load = (name) => fetch(`./assets/sfx/${name}.mp3`).then((r) => r.arrayBuffer()).then((b) => ctx.decodeAudioData(b)).then((d) => (this.buf[name] = d));
    // heard through the window: the glass takes the top off outdoor sound
    const glass = (f) => { const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = f; lp.Q.value = 0.5; return lp; };
    load("rain-loop").then((b) => {
      // the real rain takes over from the generated one
      this.realRainFilter = glass(6500);
      this.realRain = ctx.createGain(); this.realRain.gain.value = 0;
      this.realRainFilter.connect(this.realRain); this.realRain.connect(this.bus.rain);
      this._bed(b, this.realRainFilter);
      const t = ctx.currentTime;
      this.realRain.gain.linearRampToValueAtTime(RAIN_REAL, t + 4);
      this.gain.gain.cancelScheduledValues(t); this.gain.gain.setValueAtTime(this.gain.gain.value, t); this.gain.gain.linearRampToValueAtTime(0, t + 4);
      clearInterval(this._plinkTimer);
      if (this._soft) this.soften();
    }).catch(() => {});
    load("wet-road-loop").then((b) => {
      this.roadGain = ctx.createGain(); this.roadGain.gain.value = 0;
      const lp = glass(4800);
      this.roadPan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      lp.connect(this.roadGain);
      if (this.roadPan) { this.roadGain.connect(this.roadPan); this.roadPan.connect(this.bus.road); } else this.roadGain.connect(this.bus.road);
      this._roadSrc = new Set();
      this._bed(b, lp, this._roadSrc);
      if (this.hissGain) this.hissGain.gain.setTargetAtTime(0, ctx.currentTime, 0.5);     // retire the generated hiss
    }).catch(() => {});
    load("glass-splash").catch(() => {});
  }
  // an endless bed from a loop: each pass overlaps the next by a couple of seconds
  // (equal-power), so there is never a click or gap where the file repeats
  _bed(buf, out, track) {
    const ctx = this.ctx, X = 2, d = buf.duration - 0.08;
    const up = new Float32Array(32).map((_, i) => Math.sin((i / 31) * Math.PI / 2));
    const down = up.slice().reverse();
    const play = (t0) => {
      const s = ctx.createBufferSource(); s.buffer = buf;
      const g = ctx.createGain(); g.gain.value = 0;
      g.gain.setValueCurveAtTime(up, t0, X); g.gain.setValueCurveAtTime(down, t0 + d - X, X);
      s.connect(g); g.connect(out);
      s.start(t0, 0.04); s.stop(t0 + d + 0.05);
      if (track) { track.add(s); s.onended = () => track.delete(s); s.playbackRate.value = this._rate || 1; }
      const next = t0 + d - X;
      setTimeout(() => play(next), Math.max(0, (next - ctx.currentTime - 1.5) * 1000));
    };
    play(ctx.currentTime + 0.05);
  }

  // ---- music ---------------------------------------------------------------
  _music() {
    if (!TRACKS.length) return;
    this.musicGain = this.ctx.createGain();
    this.musicGain.gain.value = 0;
    this.musicGain.connect(this.bus.music);
    this.el = new Audio();
    this.el.preload = "auto";
    this.el.crossOrigin = "anonymous";
    this.ctx.createMediaElementSource(this.el).connect(this.musicGain);
    this.el.addEventListener("ended", () => this.nextTrack());
    this.el.addEventListener("timeupdate", () => {
      // fade out ahead of the end so tracks never cut
      const left = this.el.duration - this.el.currentTime;
      if (left < FADE + 0.2 && !this._fadingOut) {
        this._fadingOut = true;
        const g = this.musicGain.gain, t = this.ctx.currentTime;
        g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(0, t + Math.max(0.5, left));
      }
    });
    this.nextTrack();
  }
  nextTrack() {
    if (!this.el) return;
    let i;
    do { i = Math.floor(Math.random() * TRACKS.length); } while (TRACKS.length > 1 && i === this.trackIndex);
    this.trackIndex = i;
    this._fadingOut = false;
    const g = this.musicGain.gain, t = this.ctx.currentTime;
    this._trackLevel = MUSIC_LEVEL * trackGain(TRACKS[i]);
    g.cancelScheduledValues(t); g.setValueAtTime(0, t); g.linearRampToValueAtTime(this._trackLevel, t + FADE);
    this.el.src = TRACKS[i].file;
    this.el.play().catch(() => {});
    this.onTrack?.(TRACKS[i]);
  }
  get track() { return TRACKS[this.trackIndex] || null; }

  _file() {
    fetch("./assets/rain.mp3").then(r => r.arrayBuffer()).then(b => this.ctx.decodeAudioData(b)).then(buf => {
      const src = this.ctx.createBufferSource();
      src.buffer = buf; src.loop = true;
      this.gain = this.ctx.createGain(); this.gain.gain.value = 0.16;
      src.connect(this.gain); this.gain.connect(this.bus.rain); src.start();
    }).catch(() => {});
  }
  _plink() { // occasional droplet
    if (Math.random() < 0.55 || !this.ctx) return;
    const ctx = this.ctx, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = "sine"; o.frequency.value = 1800 + Math.random() * 2400;
    g.gain.setValueAtTime(0.0, ctx.currentTime);
    g.gain.linearRampToValueAtTime(0.012 + Math.random() * 0.012, ctx.currentTime + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.09);
    o.connect(g); g.connect(this.bus.rain);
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
  // ---- street sounds ---------------------------------------------------------
  // Tyre hiss of nearby traffic: a band-passed noise bed whose level and pan follow the cars.
  _street() {
    const ctx = this.ctx;
    const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this._noise = buf;
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.frequency.value = 900; bp.Q.value = 0.6;
    this.hissGain = ctx.createGain(); this.hissGain.gain.value = 0;
    this.hissPan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    src.connect(bp); bp.connect(this.hissGain);
    if (this.hissPan) { this.hissGain.connect(this.hissPan); this.hissPan.connect(this.bus.road); } else this.hissGain.connect(this.bus.road);
    src.start();
  }
  traffic(level, pan = 0, doppler = 0) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, p = Math.max(-0.8, Math.min(0.8, pan));
    if (this.roadGain) {
      // the recorded wet road, as loud and as far left/right as the cars actually are; the pitch
      // rises a little as one comes toward you and drops as it goes by (doppler)
      this.roadGain.gain.setTargetAtTime(Math.min(1, level) * ROAD_MAX, t, 0.2);
      if (this.roadPan) this.roadPan.pan.setTargetAtTime(p, t, 0.2);
      this._rate = 1 + Math.max(-0.05, Math.min(0.05, doppler));
      for (const s of this._roadSrc) s.playbackRate.setTargetAtTime(this._rate, t, 0.25);
      return;
    }
    if (!this.hissGain) this._street();
    this.hissGain.gain.setTargetAtTime(level * 0.09, t, 0.25);
    if (this.hissPan) this.hissPan.pan.setTargetAtTime(p, t, 0.25);
  }
  // a car going by on the wet road: the tyres' rush builds, a slap of water hits
  // the glass, then the spray patters down over the next half second
  splash(strength = 1, pan = 0) {
    if (!this.ctx) return 0;
    const rec = this.buf?.["glass-splash"];
    if (rec) {
      const ctx = this.ctx, t = ctx.currentTime, k = Math.min(1.3, strength);
      const s = ctx.createBufferSource(); s.buffer = rec;
      const rate = 0.9 + Math.random() * 0.2;                // every splash a little different
      s.playbackRate.value = rate;
      const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 7000 + Math.random() * 5000;
      const g = ctx.createGain(); g.gain.value = SPLASH_GAIN * (0.55 + 0.45 * k);
      this._splashOut = g;                                     // (for level checks)
      const p = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      s.connect(lp); lp.connect(g);
      if (p) { p.pan.value = Math.max(-0.8, Math.min(0.8, pan)); g.connect(p); p.connect(this.bus.splash); } else g.connect(this.bus.splash);
      s.start(t);
      // the music dips under the hit and comes back
      if (this.musicGain && !this._fadingOut) {
        const m = this.musicGain.gain, lvl = this._trackLevel ?? MUSIC_LEVEL, hit = t + SPLASH_PEAK / rate;
        m.cancelScheduledValues(t); m.setValueAtTime(m.value, t);
        m.linearRampToValueAtTime(lvl * 0.72, hit); m.linearRampToValueAtTime(lvl, hit + 1.6);
      }
      return SPLASH_PEAK / rate;                             // when its peak lands (the scene times the spray to it)
    }
    if (!this._noise) this._street();
    const ctx = this.ctx, t = ctx.currentTime, k = Math.min(1.3, strength);
    const out = ctx.createGain(); out.gain.value = 1;
    const p = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    if (p) { p.pan.value = Math.max(-0.8, Math.min(0.8, pan)); out.connect(p); p.connect(this.bus.splash); } else out.connect(this.bus.splash);
    // tyre rush: band of noise swelling and sweeping down in pitch as it passes (doppler)
    const rush = ctx.createBufferSource(); rush.buffer = this._noise;
    const bp = ctx.createBiquadFilter(); bp.type = "bandpass"; bp.Q.value = 0.7;
    bp.frequency.setValueAtTime(1800, t); bp.frequency.exponentialRampToValueAtTime(650, t + 0.9);
    const rg = ctx.createGain();
    rg.gain.setValueAtTime(0.0001, t); rg.gain.exponentialRampToValueAtTime(0.08 * k, t + 0.22); rg.gain.exponentialRampToValueAtTime(0.0001, t + 1.1);
    rush.connect(bp); bp.connect(rg); rg.connect(out); rush.start(t, Math.random()); rush.stop(t + 1.2);
    // the slap of water on glass: bright, fast
    const slap = ctx.createBufferSource(); slap.buffer = this._noise;
    const hp = ctx.createBiquadFilter(); hp.type = "highpass"; hp.frequency.value = 1400;
    const sg = ctx.createGain(); const t1 = t + 0.12;
    sg.gain.setValueAtTime(0.0001, t1); sg.gain.exponentialRampToValueAtTime(0.09 * k, t1 + 0.02); sg.gain.exponentialRampToValueAtTime(0.0001, t1 + 0.35);
    slap.connect(hp); hp.connect(sg); sg.connect(out); slap.start(t1, Math.random()); slap.stop(t1 + 0.4);
    // patter: drops landing after the sheet
    if (!this._drip) {
      const len = Math.round(ctx.sampleRate * 0.01), b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.0012));
      this._drip = b;
    }
    const bus = ctx.createBiquadFilter(); bus.type = "bandpass"; bus.frequency.value = 3200; bus.Q.value = 0.6; bus.connect(out);
    const n = Math.round(26 * k);
    for (let i = 0; i < n; i++) {
      const s = ctx.createBufferSource(); s.buffer = this._drip; s.playbackRate.value = 0.7 + Math.random() * 0.8;
      const g = ctx.createGain(); g.gain.value = 0.05 * Math.random() * k;
      s.connect(g); g.connect(bus); s.start(t1 + Math.pow(Math.random(), 1.8) * 0.6);
    }
    return 0.14;
  }
  // ---- fireworks: the boom and crackle arrive after the light ------------------
  boom(strength = 1, pan = 0, delay = 1) {
    if (!this.ctx) return;
    if (!this._noise) this._street();
    const ctx = this.ctx, t = ctx.currentTime + delay;
    const out = ctx.createGain(); out.gain.value = FIREWORKS_GAIN;
    const p = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
    if (p) { p.pan.value = Math.max(-0.7, Math.min(0.7, pan)); out.connect(p); p.connect(this.bus.fireworks); } else out.connect(this.bus.fireworks);
    // a deep thud...
    const o = ctx.createOscillator(); o.type = "sine";
    o.frequency.setValueAtTime(70, t); o.frequency.exponentialRampToValueAtTime(32, t + 0.6);
    const og = ctx.createGain(); og.gain.setValueAtTime(0.0001, t); og.gain.exponentialRampToValueAtTime(0.32 * strength, t + 0.02); og.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
    o.connect(og); og.connect(out); o.start(t); o.stop(t + 1.5);
    // ...with the rumble of air, distance having taken the top off it
    const n = ctx.createBufferSource(); n.buffer = this._noise;
    const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 260;
    const ng = ctx.createGain(); ng.gain.setValueAtTime(0.0001, t); ng.gain.exponentialRampToValueAtTime(0.22 * strength, t + 0.03); ng.gain.exponentialRampToValueAtTime(0.0001, t + 1.8);
    n.connect(lp); lp.connect(ng); ng.connect(out); n.start(t, Math.random()); n.stop(t + 2);
  }
  // crackle: many tiny clicks (1.6 ms decaying noise), spread over a second or two
  crackle(count = 40, pan = 0, delay = 1) {
    if (!this.ctx) return;
    const ctx = this.ctx;
    if (!this._click) {
      const len = Math.round(ctx.sampleRate * 0.012), b = ctx.createBuffer(1, len, ctx.sampleRate), d = b.getChannelData(0);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.0016));
      this._click = b;
      this._crackleBus = ctx.createBiquadFilter(); this._crackleBus.type = "highpass"; this._crackleBus.frequency.value = 900;
      const lp = ctx.createBiquadFilter(); lp.type = "lowpass"; lp.frequency.value = 6500;   // distance softens the top
      this._crackleBus.connect(lp); lp.connect(this.bus.fireworks);
    }
    const n = Math.min(90, count), t0 = ctx.currentTime + delay;
    for (let i = 0; i < n; i++) {
      const s = ctx.createBufferSource(); s.buffer = this._click; s.playbackRate.value = 0.6 + Math.random() * 0.9;
      const g = ctx.createGain(); g.gain.value = 0.05 * FIREWORKS_GAIN * (0.4 + Math.random() * 0.6);
      const p = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      s.connect(g);
      if (p) { p.pan.value = Math.max(-1, Math.min(1, pan + (Math.random() - 0.5) * 0.5)); g.connect(p); p.connect(this._crackleBus); } else g.connect(this._crackleBus);
      s.start(t0 + Math.pow(Math.random(), 1.6) * 1.8);
    }
  }
  soften() {
    this._soft = true;
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    if (this.rainFilter) this.rainFilter.frequency.linearRampToValueAtTime(700, t + 8);
    // the real rain eases off with the picture (the drops slow at the same milestone)
    if (this.realRainFilter) this.realRainFilter.frequency.linearRampToValueAtTime(2600, t + 8);
    if (this.realRain) { const g = this.realRain.gain; g.cancelScheduledValues(t); g.setValueAtTime(g.value, t); g.linearRampToValueAtTime(RAIN_REAL * 0.7, t + 8); }
  }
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
