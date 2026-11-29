// Fireworks over the city, seen from far away.
//
// Physics and colour after the ideas in senko-hanabi (aiimpl, MIT), our own code:
// - every spark moves under linear air drag plus gravity, integrated exactly per step
//   (v -> vt + (v - vt)·e^(-k·dt), vt = -g/k), so stars burst fast, stall, then droop
// - hot sparks are blackbody emitters: colour from Planck's law at three wavelengths,
//   white-balanced like a tungsten camera, and they cool as they burn (white-gold ->
//   orange -> deep red) and dim with temperature (T^4)
// - sparks branch: a hot spark splits into smaller, faster-cooling children, a few
//   generations deep, which gives the feathery crackle of real gold and willow shells
// - coloured stars burn their chemical colour, then die as a fading ember
// - every spark is drawn as a short streak along its motion (a camera's shutter)
// - sound arrives late: light is instant, the boom and crackle come ~1 s later
import * as THREE from "three";

const SLOW = 0.62;             // the show plays at ~60% speed: everything drifts
const CAM = { x: -3.4, z: 7 };  // where the window is (for distance, loudness, pan)
const G = 2.4;                 // scene gravity (the city is a scale model of itself)
const MAX = 7000;              // spark budget
const SHUTTER = 1 / 30;        // streak length = distance travelled in one frame of film

const rnd = () => Math.random();
const rand = (a, b) => a + rnd() * (b - a);
const pick = (arr) => arr[(rnd() * arr.length) | 0];

// ---- blackbody colour ---------------------------------------------------------------
// Planck at 610 / 549 / 465 nm, white-balanced to 3200 K, luminance-normalised;
// brightness comes from temperature separately (T^4).
const C2 = 1.4388e-2, WL = [610e-9, 549e-9, 465e-9];
const planck = (l, T) => 1 / (Math.pow(l, 5) * (Math.exp(C2 / (l * T)) - 1));
const REF = WL.map((l) => planck(l, 3200));
const BB = new Map();
export function blackbody(T) {
  const key = Math.round(T / 10);
  if (BB.has(key)) return BB.get(key);
  const c = WL.map((l, i) => planck(l, T) / REF[i]);
  const y = 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const out = c.map((v) => v / y);
  BB.set(key, out);
  return out;
}
const glow = (T) => Math.pow(T / 2000, 4);        // Stefan–Boltzmann: hotter is much brighter

// chemical star colours (strontium red, barium green, copper blue, violet, sodium gold)
const CHEM = [[1.6, 0.18, 0.12], [0.35, 1.5, 0.45], [0.3, 0.55, 1.7], [1.1, 0.35, 1.5], [1.6, 1.05, 0.35]];

// shell types: how stars move, burn and shed sparks
const SHELLS = {
  // gold chrysanthemum: blackbody stars that shed branching gold sparks
  gold: { n: [110, 150], speed: [7.5, 9.5], k: 1.15, life: [1.9, 2.6], T: [2300, 1250], chem: false, trail: 26, tLife: [0.25, 0.55] },
  // willow: slow, heavy, long-lived, hangs and drips gold
  willow: { n: [80, 110], speed: [6.0, 7.6], k: 0.55, life: [3.8, 5.0], T: [2050, 1150], chem: false, trail: 34, tLife: [0.9, 1.6], tk: 1.6 },
  // coloured peony: chemical colour, then an ember, no trail
  peony: { n: [110, 160], speed: [7.6, 9.6], k: 1.3, life: [1.5, 2.1], T: [1900, 1100], chem: true, trail: 0 },
  // coloured stars with a glitter of white-hot branching sparks
  crossette: { n: [70, 100], speed: [7.0, 9.0], k: 1.2, life: [1.7, 2.3], T: [2200, 1200], chem: true, trail: 10, tLife: [0.12, 0.3], hot: true },
};

export class Fireworks {
  constructor(world) {
    this.world = world;
    this.p = [];            // live sparks
    this.shells = [];       // shells on the way up / waiting to launch
    this.flash = [0, 0, 0]; // sky lit by the latest bursts (read by the scene)
    this.onBoom = null;     // (strength, pan, delaySeconds)
    this.onCrackle = null;  // (count, pan, delaySeconds)

    // streaks: every spark is a soft glowing stroke from where it was one shutter ago to
    // where it is now: a few pixels wide with a gaussian falloff across and rounded ends,
    // tail dim -> head bright (one instanced quad per spark). Never a 1-pixel line, so it
    // stays smooth at any resolution.
    this.segPos = new Float32Array(MAX * 6);         // tail xyz, head xyz
    this.segCol = new Float32Array(MAX * 6);         // tail rgb, head rgb
    this.segW = new Float32Array(MAX);               // half-width in pixels
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute("corner", new THREE.BufferAttribute(new Float32Array([0, -1, 1, -1, 1, 1, 0, 1]), 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    const pb = new THREE.InstancedInterleavedBuffer(this.segPos, 6), cb = new THREE.InstancedInterleavedBuffer(this.segCol, 6);
    pb.setUsage(THREE.DynamicDrawUsage); cb.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("iA", new THREE.InterleavedBufferAttribute(pb, 3, 0));
    g.setAttribute("iB", new THREE.InterleavedBufferAttribute(pb, 3, 3));
    g.setAttribute("iCA", new THREE.InterleavedBufferAttribute(cb, 3, 0));
    g.setAttribute("iCB", new THREE.InterleavedBufferAttribute(cb, 3, 3));
    const wb = new THREE.InstancedBufferAttribute(this.segW, 1); wb.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute("iW", wb);
    g.instanceCount = 0;
    this._pb = pb; this._cb = cb; this._wb = wb;
    this.res = new THREE.Vector2(1280, 800);
    this.lines = new THREE.Mesh(g, new THREE.ShaderMaterial({
      uniforms: { res: { value: this.res } },
      vertexShader: /* glsl */`
        attribute vec2 corner; attribute vec3 iA, iB, iCA, iCB; attribute float iW;
        uniform vec2 res;
        varying vec3 vCol; varying float vU, vS, vHL, vW;
        void main() {
          vec4 a = projectionMatrix * viewMatrix * vec4(iA, 1.0), b = projectionMatrix * viewMatrix * vec4(iB, 1.0);
          vec2 sa = a.xy / a.w * res * 0.5, sb = b.xy / b.w * res * 0.5;
          vec2 d = sb - sa; float len = length(d);
          vec2 dir = len > 1e-3 ? d / len : vec2(0.0, 1.0), nrm = vec2(-dir.y, dir.x);
          float w = iW;
          vec4 c = mix(a, b, corner.x);
          float along = corner.x * 2.0 - 1.0;
          c.xy += (nrm * corner.y * w + dir * along * w) / (res * 0.5) * c.w;
          gl_Position = c;
          vCol = mix(iCA, iCB, corner.x);
          vHL = len * 0.5; vW = w; vU = along * (vHL + w); vS = corner.y;
        }`,
      fragmentShader: /* glsl */`
        varying vec3 vCol; varying float vU, vS, vHL, vW;
        void main() {
          float du = max(abs(vU) - vHL, 0.0) / max(vW, 1e-3);
          float a = exp(-(du * du + vS * vS) * 2.6);
          gl_FragColor = vec4(vCol, a);
        }`,
      transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    this.lines.frustumCulled = false;
    this.lines.layers.set(1);                 // drawn in their own crisp layer (see scene.js)
    world.add(this.lines);

    // heads: a soft glow at the front of the brightest sparks (stars, not tiny sparks)
    const c = document.createElement("canvas"); c.width = c.height = 32;
    const x = c.getContext("2d"); const gr = x.createRadialGradient(16, 16, 0, 16, 16, 16);
    gr.addColorStop(0, "rgba(255,255,255,1)"); gr.addColorStop(0.3, "rgba(255,255,255,.35)"); gr.addColorStop(1, "rgba(255,255,255,0)");
    x.fillStyle = gr; x.fillRect(0, 0, 32, 32);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.NoColorSpace;
    const hg = new THREE.BufferGeometry();
    hg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(MAX * 3), 3));
    hg.setAttribute("color", new THREE.BufferAttribute(new Float32Array(MAX * 3), 3));
    hg.setDrawRange(0, 0);
    this.heads = new THREE.Points(hg, new THREE.PointsMaterial({
      size: 0.9, map: tex, vertexColors: true, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, sizeAttenuation: true,
    }));
    this.heads.frustumCulled = false;
    this.heads.layers.set(1);
    world.add(this.heads);
  }

  // a show: 1-4 shells, staggered, mixed types
  // a show: never quite the same twice
  volley() {
    const type = () => pick(["gold", "gold", "willow", "peony", "peony", "peony", "crossette"]);
    const add = (o) => this.shells.push({ wait: 0, type: type(), k: rand(0.85, 1.15), ...o });
    const r = rnd();
    if (r < 0.28) {
      add({});                                                         // one shell
    } else if (r < 0.5) {
      const t = type(), x = rand(0.35, 0.8), w = rand(0, 0.3);             // a matched pair, either side
      const z = this._depth();                                         // (same distance, mirrored)
      add({ type: t, x: this._midX(z) - x * this._halfW(z), z }); add({ type: t, x: this._midX(z) + x * this._halfW(z), z, wait: w });
    } else if (r < 0.8) {
      let w = 0;                                                       // a salvo
      for (let i = 0, n = 3 + ((rnd() * 4) | 0); i < n; i++) { add({ wait: w }); w += rand(0.35, 1.6); }
    } else if (r < 0.92) {
      let w = 0;                                                       // small ones far off
      for (let i = 0, n = 2 + ((rnd() * 3) | 0); i < n; i++) { add({ wait: w, k: rand(0.55, 0.75), z: rand(-29.6, -28.6) }); w += rand(0.6, 2.2); }
    } else {
      let w = 0;                                                       // a finale
      for (let i = 0, n = 8 + ((rnd() * 7) | 0); i < n; i++) { add({ wait: w, type: i > n - 4 ? pick(["willow", "gold"]) : type() }); w += rand(0.12, 0.55); }
    }
  }

  _spark(o) {
    if (this.p.length >= MAX) return null;
    const s = { age: 0, gen: 0, nextTrail: 0, ...o };
    this.p.push(s);
    return s;
  }

  _launch(sh) {
    // where: anywhere across the sky, some close (over the cross street), most mid, some far
    sh.z = sh.z ?? this._depth();
    sh.x = sh.x ?? this._midX(sh.z) + rand(-0.9, 0.9) * this._halfW(sh.z);
    const D = Math.hypot(sh.x - CAM.x, sh.z - CAM.z);
    // closer shells burst lower and a little smaller, so they sit in the same band of sky
    sh.y = 2; sh.vy = sh.vy ?? rand(7.3, 8.7) * Math.sqrt(Math.min(1, D / 36)); sh.vx = rand(-0.3, 0.3);
    if (D < 26) sh.k = (sh.k ?? 1) * 0.75;
    sh.up = true; sh.trailT = 0;
    this.onBoom?.(0.25 * this._loud(sh), this._pan(sh), this._delay(sh));        // the mortar's thump
  }

  _delay(sh) { return 0.4 + Math.hypot(sh.x - CAM.x, sh.z - CAM.z) / 34; }   // sound travels ~340 m/s (scene is ~1:10)
  _loud(sh) { return Math.min(1.2, 26 / Math.hypot(sh.x - CAM.x, sh.z - CAM.z)); }
  _pan(sh) { return Math.max(-0.9, Math.min(0.9, (sh.x - this._midX(sh.z)) / this._halfW(sh.z))); }
  // how far: a few close over the cross street, most in the middle distance, some far off
  _depth() { const r = rnd(); return r < 0.25 ? rand(-21, -16.5) : r < 0.75 ? rand(-26, -21.5) : rand(-29.6, -27.5); }
  // half the visible width of the sky at that depth (so shells spread to both edges of the view)
  _halfW(z) { return Math.abs(z - CAM.z) * 0.74; }
  // the middle of the view at that depth (the window looks a little to the right)
  _midX(z) { return CAM.x + Math.abs(z - CAM.z) * 0.236; }

  _burst(sh) {
    const S = SHELLS[sh.type];
    const k = sh.k ?? 1;
    const n = Math.round(rand(...S.n) * k);
    const chem = S.chem ? pick(CHEM) : null;
    const chem2 = S.chem && rnd() < 0.35 ? pick(CHEM) : chem;
    const speed = rand(...S.speed) * Math.sqrt(k);
    for (let i = 0; i < n; i++) {
      // even spread over a sphere; small speed scatter so the shell isn't a perfect ball
      const u = rnd() * 2 - 1, th = rnd() * Math.PI * 2, r = Math.sqrt(1 - u * u);
      const sp = speed * (0.86 + rnd() * 0.22);
      this._spark({
        x: sh.x, y: sh.y, z: sh.z,
        vx: r * Math.cos(th) * sp + sh.vx, vy: u * sp + sh.vy * 0.2, vz: r * Math.sin(th) * sp * 0.6,
        k: S.k * rand(0.9, 1.1), life: rand(...S.life), T0: S.T[0], T1: S.T[1],
        chem: i % 3 === 0 ? chem2 : chem, star: true, type: sh.type, size: 1,
      });
    }
    // the sky lights up for a moment
    const c = chem || blackbody(2100);
    const fl = 0.06 * this._loud(sh);
    this.flash = [Math.max(this.flash[0], c[0] * fl), Math.max(this.flash[1], c[1] * fl), Math.max(this.flash[2], c[2] * fl)];
    const delay = this._delay(sh);
    this.onBoom?.(0.85 * this._loud(sh), this._pan(sh), delay);
    if (S.trail) this.onCrackle?.(Math.round(n * 0.45 * this._loud(sh)), this._pan(sh), delay + 0.3);
  }

  // a hot spark splits into smaller, faster-cooling children (gold & willow feathering)
  _branch(s) {
    if (s.gen >= 2 || rnd() > (s.gen === 0 ? 0.35 : 0.18)) return;
    const kids = 2 + ((rnd() * 3) | 0);
    for (let i = 0; i < kids; i++) {
      const u = rnd() * 2 - 1, th = rnd() * Math.PI * 2, r = Math.sqrt(1 - u * u), sp = rand(0.6, 1.4) * Math.pow(0.8, s.gen);
      this._spark({
        x: s.x, y: s.y, z: s.z,
        vx: s.vx * 0.3 + r * Math.cos(th) * sp, vy: s.vy * 0.3 + u * sp, vz: s.vz * 0.3 + r * Math.sin(th) * sp * 0.6,
        k: s.k * 1.3, life: s.lifeKid * Math.pow(0.55, s.gen + 1) * rand(0.6, 1.3), T0: s.T0 - 120, T1: 1050,
        chem: null, star: false, gen: s.gen + 1, size: s.size * 0.55, lifeKid: s.lifeKid,
      });
    }
  }

  update(dt) {
    dt *= SLOW;                                // a slow, dreamy show
    // shells: wait, rise (shedding a gold tail), burst at the top
    const keep = [];
    for (const sh of this.shells) {
      // waiting to go up (a shell due 'now' has wait 0 and must launch too: it used to be skipped)
      if (!sh.up) { sh.wait -= dt; if (sh.wait <= 0) this._launch(sh); keep.push(sh); continue; }
      if (sh.up) {
        const e = Math.exp(-0.35 * dt), vt = -G / 0.35;
        sh.vy = vt + (sh.vy - vt) * e;
        sh.y += sh.vy * dt; sh.x += sh.vx * dt;
        sh.trailT -= dt;
        if (sh.trailT <= 0) {
          sh.trailT = 0.012;
          this._spark({ x: sh.x, y: sh.y, z: sh.z, vx: rand(-0.25, 0.25), vy: sh.vy * 0.15 - 0.5, vz: rand(-0.2, 0.2),
            k: 3.5, life: rand(0.25, 0.5), T0: 2000, T1: 1100, chem: null, star: false, gen: 2, size: 0.6 });
        }
        if (sh.vy < 2.2) this._burst(sh); else keep.push(sh);
      }
    }
    this.shells = keep;

    // sparks: exact drag + gravity, cool, shed trails, branch at death
    const live = [];
    for (const s of this.p) {
      s.age += dt;
      if (s.age >= s.life || s.y < 3.3) { if (s.age >= s.life && !s.star && s.gen < 2 && s.lifeKid) this._branch(s); continue; }
      const e = Math.exp(-s.k * dt), vt = -G / s.k;
      s.vx *= e; s.vz *= e; s.vy = vt + (s.vy - vt) * e;
      s.x += s.vx * dt; s.y += s.vy * dt; s.z += s.vz * dt;
      if (s.star) {
        const S = SHELLS[s.type];
        if (S.trail) {
          s.nextTrail -= dt;
          while (s.nextTrail <= 0) {
            s.nextTrail += 1 / S.trail;
            const tk = S.tk || 3.0;
            const kid = this._spark({
              x: s.x, y: s.y, z: s.z,
              vx: s.vx * 0.12 + rand(-0.35, 0.35), vy: s.vy * 0.12 + rand(-0.35, 0.2), vz: s.vz * 0.12 + rand(-0.3, 0.3),
              k: tk, life: rand(...S.tLife), T0: S.hot ? 2400 : s.T0 - 150, T1: 1050,
              chem: null, star: false, gen: 0, size: 0.6, lifeKid: rand(...S.tLife),
            });
            if (!kid) break;
          }
        }
      }
      live.push(s);
    }
    this.p = live;

    // draw: streak per spark, glowing head for stars
    const pos = this.segPos, col = this.segCol, wid = this.segW;
    const px = Math.max(1, this.res.y / 800);                // stroke widths scale with resolution
    const hpos = this.heads.geometry.attributes.position.array, hcol = this.heads.geometry.attributes.color.array;
    let n = 0, h = 0;
    for (const s of this.p) {
      const a = s.age / s.life;
      const T = s.T0 + (s.T1 - s.T0) * Math.pow(a, 0.8);
      let c, b;
      if (s.chem && a < 0.72) {
        c = s.chem; b = 1.1 * (a < 0.05 ? a / 0.05 : 1);               // burning its colour
      } else {
        c = blackbody(T); b = glow(T) * (s.chem ? 0.5 : 1);           // a cooling ember
      }
      b *= Math.min(1, (1 - a) * 3) * s.size;                           // dies out, doesn't pop
      // these shells are far behind the city: embers burn out well above the rooftops
      b *= Math.min(1, Math.max(0, (s.y - 3.5) / 3));
      if (s.star && rnd() < 0.04 && s.type === "crossette") b *= 2.5;  // glitter
      // dimmer overall; farther shells fainter
      const dk = 2.2 * Math.min(1.1, Math.max(0.5, 24 / Math.hypot(s.x - CAM.x, s.z - CAM.z)));
      const r = c[0] * b * dk, g = c[1] * b * dk, bl = c[2] * b * dk;
      const L = SHUTTER;
      const i6 = n * 6;
      pos[i6] = s.x - s.vx * L; pos[i6 + 1] = s.y - s.vy * L; pos[i6 + 2] = s.z - s.vz * L;
      pos[i6 + 3] = s.x; pos[i6 + 4] = s.y; pos[i6 + 5] = s.z;
      col[i6] = r * 0.15; col[i6 + 1] = g * 0.15; col[i6 + 2] = bl * 0.15;
      col[i6 + 3] = r; col[i6 + 4] = g; col[i6 + 5] = bl;
      wid[n] = (s.star ? 1.45 : 0.75 + 0.45 * s.size) * px;
      n++;
      if (h < MAX && (s.star || s.size >= 0.6)) {
        hpos[h * 3] = s.x; hpos[h * 3 + 1] = s.y; hpos[h * 3 + 2] = s.z;
        const hk = s.star ? 0.8 : 0.35; hcol[h * 3] = r * hk; hcol[h * 3 + 1] = g * hk; hcol[h * 3 + 2] = bl * hk;
        h++;
      }
    }
    for (const sh of this.shells) {        // the rising shell itself
      if (!sh.up || n >= MAX) continue;
      const i6 = n * 6, c = blackbody(2300);
      pos[i6] = sh.x; pos[i6 + 1] = sh.y - sh.vy * SHUTTER; pos[i6 + 2] = sh.z;
      pos[i6 + 3] = sh.x; pos[i6 + 4] = sh.y; pos[i6 + 5] = sh.z;
      col.set([c[0] * 0.3, c[1] * 0.3, c[2] * 0.3, c[0] * 1.6, c[1] * 1.6, c[2] * 1.6], i6);
      wid[n] = 1.2 * px;
      n++;
    }
    this.lines.geometry.instanceCount = n;
    this._pb.needsUpdate = true; this._cb.needsUpdate = true; this._wb.needsUpdate = true;
    this.heads.geometry.setDrawRange(0, h);
    this.heads.geometry.attributes.position.needsUpdate = true;
    this.heads.geometry.attributes.color.needsUpdate = true;

    this.flash = this.flash.map((v) => v * Math.pow(0.02, dt));
  }
}
