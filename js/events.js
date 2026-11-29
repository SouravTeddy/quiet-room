// Life outside the window: occasional cars passing close, a police car with its
// lights going, distant fireworks. Everything is drawn into the world BEHIND the
// glass, so it is blurred into bokeh and refracted (flipped) in every drop, the
// way a real rainy window shows it. Two things also reach the glass itself:
//   sweep: a car's headlight glare passing across the window
//   wash:  coloured light on the fogged glass (police, fireworks)
import * as THREE from "three";

// soft round glow, used for every light out there
function softDot(size = 64) {
  const c = document.createElement("canvas"); c.width = c.height = size;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(size / 2, size / 2, size * 0.02, size / 2, size / 2, size / 2);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.25, "rgba(255,255,255,0.55)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

const rand = (a, b) => a + Math.random() * (b - a);
const pick = (arr) => arr[(Math.random() * arr.length) | 0];

const FW_COLORS = [
  [1.0, 0.78, 0.42],  // gold
  [1.0, 0.95, 0.88],  // white
  [1.0, 0.32, 0.28],  // red
  [0.45, 1.0, 0.55],  // green
  [0.45, 0.62, 1.0],  // blue
  [0.95, 0.45, 1.0],  // magenta
];
const FW_MAX = 3;          // bursts alive at once
const FW_SPARKS = 170;     // sparks per burst

export class StreetEvents {
  constructor(world, camera) {
    this.world = world;
    this.camera = camera;
    this.tex = softDot(64);
    this.active = [];
    this.next = performance.now() / 1000 + rand(25, 60);   // first one comes fairly soon
    this._v = new THREE.Vector3();
    this.sweep = { x: 0.5, w: 0.2, k: 0 };
    this.wash = new THREE.Color(0, 0, 0);
    this._fireworks();
  }

  _sprite(color, size, opacity = 0) {
    const s = new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.tex, color: new THREE.Color(...color), transparent: true, opacity,
      depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    s.scale.setScalar(size);
    this.world.add(s);
    return s;
  }
  _drop(s) { this.world.remove(s); s.material.dispose(); }

  // ---- fireworks: a pool of spark systems ---------------------------------------
  _fireworks() {
    this.fw = [];
    for (let i = 0; i < FW_MAX; i++) {
      const n = FW_SPARKS;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(n * 3), 3));
      const pts = new THREE.Points(g, new THREE.PointsMaterial({
        size: 1.05, map: this.tex, vertexColors: true, transparent: true, depthWrite: false,
        blending: THREE.AdditiveBlending, sizeAttenuation: true,
      }));
      pts.visible = false;
      this.world.add(pts);
      this.fw.push({ pts, vel: new Float32Array(n * 3), base: new Float32Array(n * 3), life: new Float32Array(n), busy: false });
    }
  }

  // ---- triggers ----------------------------------------------------------------
  trigger(kind) {
    if (kind === "car") this._car();
    else if (kind === "police") this._police();
    else if (kind === "fireworks") this._volley();
  }

  _car() {
    // a car passing close on the street below; sometimes the other way, tail lights showing
    const toward = Math.random() < 0.65;
    const dir = Math.random() < 0.5 ? 1 : -1;
    const z = rand(-11, -8), y = rand(-5.4, -4.9);
    const speed = rand(9, 14);
    const lights = toward
      ? [this._sprite([1.0, 0.95, 0.84], 2.6), this._sprite([1.0, 0.95, 0.84], 2.6)]
      : [this._sprite([1.0, 0.16, 0.12], 1.4), this._sprite([1.0, 0.16, 0.12], 1.4)];
    this.active.push({ kind: "car", toward, dir, z, y, speed, x: -dir * 34, lights, t: 0 });
  }

  _police() {
    if (this.active.some((e) => e.kind === "police")) return;
    const x = rand(-9, 9), z = rand(-15, -12), y = -5.6;
    const red = this._sprite([1.6, 0.14, 0.12], 2.6), blue = this._sprite([0.25, 0.45, 1.8], 2.6);
    const head = this._sprite([0.95, 0.95, 1.0], 0.9);
    red.position.set(x - 0.45, y + 0.4, z); blue.position.set(x + 0.45, y + 0.4, z); head.position.set(x + 1.1, y, z);
    this.active.push({ kind: "police", red, blue, head, t: 0, dur: rand(20, 32) });
  }

  _volley() {
    // a small volley: 1 to 4 shells over a few seconds
    const n = 1 + ((Math.random() * 4) | 0);
    for (let i = 0; i < n; i++) this.active.push({ kind: "shell", delay: i * rand(0.8, 2.6), t: 0, started: false });
  }

  _launch(e) {
    e.started = true;
    e.x = rand(-14, 14); e.z = rand(-28, -24);
    e.burstY = rand(4.5, 9.5); e.y = -3;
    e.rise = rand(1.0, 1.5);
    e.trail = this._sprite([1.0, 0.85, 0.6], 0.8, 0.9);
    e.trail.position.set(e.x, e.y, e.z);
  }

  _burst(e) {
    const slot = this.fw.find((f) => !f.busy);
    this._drop(e.trail); e.trail = null;
    if (!slot) return;
    slot.busy = true;
    const c1 = pick(FW_COLORS), c2 = Math.random() < 0.4 ? pick(FW_COLORS) : c1;
    const pos = slot.pts.geometry.attributes.position.array, col = slot.pts.geometry.attributes.color.array;
    const speed = rand(4.0, 6.2);
    for (let i = 0; i < FW_SPARKS; i++) {
      // even spread over a sphere, slightly flattened toward the viewer
      const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u);
      const s = speed * (0.82 + Math.random() * 0.3);
      slot.vel[i * 3] = r * Math.cos(th) * s; slot.vel[i * 3 + 1] = u * s; slot.vel[i * 3 + 2] = r * Math.sin(th) * s * 0.5;
      pos[i * 3] = e.x; pos[i * 3 + 1] = e.burstY; pos[i * 3 + 2] = e.z;
      const c = i % 3 === 0 ? c2 : c1;
      slot.base.set(c, i * 3);
      slot.life[i] = rand(1.8, 3.2);
    }
    col.fill(0);
    slot.t = 0; slot.color = c1;
    slot.pts.visible = true;
    slot.pts.geometry.attributes.position.needsUpdate = true;
  }

  // ---- per frame ---------------------------------------------------------------
  update(dt, now) {
    if (now >= this.next) {
      const r = Math.random();
      this.trigger(r < 0.55 ? "car" : r < 0.75 ? "police" : "fireworks");
      this.next = now + rand(60, 180);
    }
    this.sweep.k *= Math.pow(0.02, dt);       // glare fades quickly once the car is gone
    this.wash.multiplyScalar(Math.pow(0.002, dt));

    const keep = [];
    for (const e of this.active) {
      e.t += dt;
      if (e.kind === "car") {
        e.x += e.dir * e.speed * dt;
        const [a, b] = e.lights;
        const gap = e.toward ? 0.9 : 0.75;
        a.position.set(e.x - gap, e.y, e.z); b.position.set(e.x + gap, e.y, e.z);
        const near = Math.max(0, 1 - Math.abs(e.x) / 30);           // brightest as it passes
        const o = (e.toward ? 0.95 : 0.7) * Math.min(1, near * 1.6);
        a.material.opacity = b.material.opacity = o;
        if (e.toward) {
          // headlight glare sweeping across the window
          this._v.set(e.x, e.y, e.z).project(this.camera);
          this.sweep.x = this._v.x * 0.5 + 0.5;
          this.sweep.w = 0.16;
          this.sweep.k = Math.max(this.sweep.k, Math.pow(near, 2.0) * 1.1);
        }
        if (Math.abs(e.x) > 36) { this._drop(a); this._drop(b); continue; }
      } else if (e.kind === "police") {
        // classic double flash: red-red, blue-blue
        const ph = (e.t * 2.4) % 2;
        const flash = (p0) => { const p = ph - p0; return (p > 0 && p < 0.16) || (p > 0.28 && p < 0.44) ? 1 : 0; };
        const fade = Math.min(1, e.t / 1.5) * Math.min(1, (e.dur - e.t) / 2);
        const r = flash(0) * fade, b = flash(1) * fade;
        e.red.material.opacity = 0.15 + r * 0.85 * fade;
        e.blue.material.opacity = 0.15 + b * 0.85 * fade;
        e.head.material.opacity = 0.55 * fade;
        this.wash.r = Math.max(this.wash.r, r * 0.085);
        this.wash.g = Math.max(this.wash.g, r * 0.008 + b * 0.025);
        this.wash.b = Math.max(this.wash.b, b * 0.1);
        if (e.t > e.dur) { this._drop(e.red); this._drop(e.blue); this._drop(e.head); continue; }
      } else if (e.kind === "shell") {
        if (!e.started) { if (e.t >= e.delay) { e.t = 0; this._launch(e); } keep.push(e); continue; }
        if (e.trail) {
          const k = Math.min(1, e.t / e.rise), ease = 1 - Math.pow(1 - k, 2);
          e.trail.position.y = e.y + (e.burstY - e.y) * ease;
          e.trail.material.opacity = 0.55 + Math.random() * 0.4;   // flicker on the way up
          if (k >= 1) this._burst(e); else { keep.push(e); }
          continue;
        }
        continue;
      }
      keep.push(e);
    }
    this.active = keep;

    // sparks: drag, gravity, fade, and a crackle at the end
    for (const f of this.fw) {
      if (!f.busy) continue;
      f.t += dt;
      const pos = f.pts.geometry.attributes.position.array, col = f.pts.geometry.attributes.color.array;
      const drag = Math.pow(0.35, dt);
      let alive = 0;
      for (let i = 0; i < FW_SPARKS; i++) {
        const left = f.life[i] - f.t;
        if (left <= 0) { col[i * 3] = col[i * 3 + 1] = col[i * 3 + 2] = 0; continue; }
        alive++;
        f.vel[i * 3] *= drag; f.vel[i * 3 + 1] = f.vel[i * 3 + 1] * drag - 2.4 * dt; f.vel[i * 3 + 2] *= drag;
        pos[i * 3] += f.vel[i * 3] * dt; pos[i * 3 + 1] += f.vel[i * 3 + 1] * dt; pos[i * 3 + 2] += f.vel[i * 3 + 2] * dt;
        let b = 2.2 * Math.min(1, left / 0.9) * (f.t < 0.12 ? 1.8 : 1);
        if (left < 0.7 && Math.random() < 0.35) b *= Math.random() * 1.8;   // crackle
        col[i * 3] = f.base[i * 3] * b; col[i * 3 + 1] = f.base[i * 3 + 1] * b; col[i * 3 + 2] = f.base[i * 3 + 2] * b;
      }
      f.pts.geometry.attributes.position.needsUpdate = true;
      f.pts.geometry.attributes.color.needsUpdate = true;
      // the sky lights up for a moment
      const flash = Math.max(0, 1 - f.t / 0.7) * 0.12;
      this.wash.r = Math.max(this.wash.r, f.color[0] * flash);
      this.wash.g = Math.max(this.wash.g, f.color[1] * flash);
      this.wash.b = Math.max(this.wash.b, f.color[2] * flash);
      if (!alive) { f.busy = false; f.pts.visible = false; }
    }
  }
}
