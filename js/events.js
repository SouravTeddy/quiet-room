// Life outside the window. You look straight down a street:
//
//                 far crossroads (z = CROSS_Z): traffic crosses left/right, some turn
//                          |   |
//            your street:  | ^ |   cars recede (tail lights) / approach (headlights)
//                          | v |
//   road in front ===========+=========== (z = FRONT_Z): cars pass close, splash the glass
//                        [ window ]
//
// Every vehicle follows a route; its lights depend on where it points: headlights
// glare when it faces you and dim as it turns away, tail lights show as it leaves,
// from the side you see both. Each light is mirrored on the wet road. Everything is
// drawn BEHIND the glass, so it blurs into bokeh and refracts in every drop.
// Reaching the glass itself:
//   sweep: an oncoming car's headlight glare across the window
//   wash:  coloured light on the fogged glass (police lights, fireworks)
//   onSplash(xFrac, strength): spray from a car passing close
//   onTraffic(level, pan): tyre hiss of nearby traffic, for the audio
import * as THREE from "three";

export const ROAD_Y = -2.6;      // the street surface
const LIGHT_Y = ROAD_Y + 0.65;   // headlight height
const LANE_IN = -1.6;            // your street: lane coming toward you
const LANE_OUT = 1.6;            //              lane going away
const FRONT_Z = -3.2;            // road in front of the window
const FRONT_LANE = { "1": -2.5, "-1": -3.9 };   // lane by direction of travel along x
const CROSS_Z = -18.5;           // crossroads ahead
const CROSS_LANE = { "1": -17.8, "-1": -19.2 };
const FAR_Z = -29;               // where your street disappears into the city
const EDGE_X = 34;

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
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ---- routes: polylines in the road plane (x, z), sampled densely ------------------
function route(...pts) {
  // pts: corners; every inner corner is rounded with a quadratic curve
  const out = [];
  const R = 3.2;
  const push = (x, z) => out.push(new THREE.Vector2(x, z));
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    const startTrim = i > 0 ? R : 0, endTrim = i < pts.length - 2 ? R : 0;
    const ux = (bx - ax) / len, uz = (bz - az) / len;
    for (let d = startTrim; d <= len - endTrim; d += 0.25) push(ax + ux * d, az + uz * d);
    if (endTrim) {
      // round the corner at b
      const [cx, cz] = pts[i + 2];
      const l2 = Math.hypot(cx - bx, cz - bz), vx = (cx - bx) / l2, vz = (cz - bz) / l2;
      const p0 = [bx - ux * R, bz - uz * R], p2 = [bx + vx * R, bz + vz * R];
      for (let t = 0; t <= 1; t += 0.05) {
        const a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, c = t * t;
        push(a * p0[0] + b * bx + c * p2[0], a * p0[1] + b * bz + c * p2[1]);
      }
    }
  }
  // cumulative length, for travel by distance
  const acc = [0];
  for (let i = 1; i < out.length; i++) acc.push(acc[i - 1] + out[i].distanceTo(out[i - 1]));
  return { pts: out, acc, length: acc[acc.length - 1] };
}

function routes() {
  const d = Math.random() < 0.5 ? 1 : -1;          // direction along x for crossing roads
  return {
    // coming toward you, then turning left or right right in front of the window
    approachTurn: () => route([LANE_IN, FAR_Z], [LANE_IN, FRONT_LANE[d]], [d * EDGE_X, FRONT_LANE[d]]),
    // from the road in front, turning up your street and driving away
    turnAway: () => route([-d * EDGE_X, FRONT_LANE[d]], [LANE_OUT, FRONT_LANE[d]], [LANE_OUT, FAR_Z]),
    // straight past the window
    passFront: () => route([-d * EDGE_X, FRONT_LANE[d]], [d * EDGE_X, FRONT_LANE[d]]),
    // crossing at the crossroads ahead
    crossFar: () => route([-d * EDGE_X, CROSS_LANE[d]], [d * EDGE_X, CROSS_LANE[d]]),
    // coming from far, turning at the crossroads
    approachTurnFar: () => route([LANE_IN, FAR_Z], [LANE_IN, CROSS_LANE[d]], [d * EDGE_X, CROSS_LANE[d]]),
    // from the crossroads, turning toward you, then on past the window
    crossTurnToward: () => route([-d * EDGE_X, CROSS_LANE[d]], [LANE_IN, CROSS_LANE[d]], [LANE_IN, FRONT_LANE[d]], [d * EDGE_X, FRONT_LANE[d]]),
  };
}

const FW_COLORS = [
  [1.0, 0.78, 0.42], [1.0, 0.95, 0.88], [1.0, 0.32, 0.28],
  [0.45, 1.0, 0.55], [0.45, 0.62, 1.0], [0.95, 0.45, 1.0],
];
const FW_MAX = 3, FW_SPARKS = 170;

const HEAD = [2.6, 2.45, 2.15], TAIL = [1.9, 0.22, 0.16];   // HDR: headlights outshine everything else
const POLICE_RED = [1.7, 0.14, 0.12], POLICE_BLUE = [0.25, 0.45, 1.9];

export class StreetEvents {
  constructor(world, camera) {
    this.world = world;
    this.camera = camera;
    this.tex = softDot(64);
    this.vehicles = [];
    this.shells = [];
    const t = performance.now() / 1000;
    this.nextCar = t + rand(3, 8);
    this.nextPolice = t + rand(150, 300);
    this.nextFireworks = t + rand(200, 420);
    this._v = new THREE.Vector3();
    this.sweep = { x: 0.5, w: 0.2, k: 0 };
    this.wash = new THREE.Color(0, 0, 0);
    this.onSplash = null;
    this.onTraffic = null;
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

  // a light plus its smeared reflection on the wet road
  _lamp(color, size) {
    return { s: this._sprite(color, size), r: this._sprite(color, size) };
  }
  _placeLamp(L, x, y, z, opacity, size) {
    L.s.position.set(x, y, z); L.s.material.opacity = opacity; L.s.scale.setScalar(size);
    L.r.position.set(x, 2 * ROAD_Y - y + 0.25, z);
    L.r.material.opacity = opacity * 0.32;
    L.r.scale.set(size * 0.8, size * 2.6, 1);       // wet asphalt stretches reflections down
  }
  _dropLamp(L) { this._drop(L.s); this._drop(L.r); }

  // ---- triggers ----------------------------------------------------------------
  trigger(kind) {
    if (kind === "car") this._car();
    else if (kind === "police") this._police();
    else if (kind === "fireworks") this._volley();
  }

  _car(opts = {}) {
    const R = routes();
    const name = opts.route || pick(["approachTurn", "approachTurn", "turnAway", "passFront", "crossFar", "crossFar", "approachTurnFar", "crossTurnToward"]);
    const path = R[name]();
    const v = {
      path, name, s: 0, speed: rand(8, 12.5), police: !!opts.police,
      heads: [this._lamp(HEAD, 1), this._lamp(HEAD, 1)],
      tails: [this._lamp(TAIL, 1), this._lamp(TAIL, 1)],
      splashed: false, t: 0,
    };
    if (v.police) {
      v.speed *= 0.8;
      v.bar = [this._lamp(POLICE_RED, 1), this._lamp(POLICE_BLUE, 1)];
    }
    this.vehicles.push(v);
    return v;
  }

  _police() {
    if (this.vehicles.some((v) => v.police)) return;
    if (Math.random() < 0.45) {
      // parked at the corner of the crossroads, lights going
      const side = Math.random() < 0.5 ? -1 : 1;
      const v = this._car({ police: true, route: "crossFar" });
      const x = side * rand(4.5, 9);
      v.path = route([x - 0.01, CROSS_LANE[1]], [x, CROSS_LANE[1]]);
      v.parked = rand(20, 32);
      v.speed = 0;
    } else {
      this._car({ police: true });
    }
  }

  _volley() {
    const n = 1 + ((Math.random() * 4) | 0);
    for (let i = 0; i < n; i++) this.shells.push({ delay: i * rand(0.8, 2.6), t: 0, started: false });
  }

  // ---- fireworks (unchanged look) -------------------------------------------------
  _fireworks() {
    this.fw = [];
    for (let i = 0; i < FW_MAX; i++) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(new Float32Array(FW_SPARKS * 3), 3));
      g.setAttribute("color", new THREE.BufferAttribute(new Float32Array(FW_SPARKS * 3), 3));
      const pts = new THREE.Points(g, new THREE.PointsMaterial({
        size: 1.05, map: this.tex, vertexColors: true, transparent: true, depthWrite: false,
        blending: THREE.AdditiveBlending, sizeAttenuation: true,
      }));
      pts.visible = false;
      this.world.add(pts);
      this.fw.push({ pts, vel: new Float32Array(FW_SPARKS * 3), base: new Float32Array(FW_SPARKS * 3), life: new Float32Array(FW_SPARKS), busy: false });
    }
  }
  _launch(e) {
    e.started = true; e.t = 0;
    e.x = rand(-14, 14); e.z = rand(-28, -24);
    e.burstY = rand(4.5, 9.5); e.y = -3; e.rise = rand(1.0, 1.5);
    e.trail = this._sprite([1.0, 0.85, 0.6], 0.8, 0.9);
    e.trail.position.set(e.x, e.y, e.z);
  }
  _burst(e) {
    this._drop(e.trail); e.trail = null;
    const slot = this.fw.find((f) => !f.busy);
    if (!slot) return;
    slot.busy = true;
    const c1 = pick(FW_COLORS), c2 = Math.random() < 0.4 ? pick(FW_COLORS) : c1;
    const pos = slot.pts.geometry.attributes.position.array, col = slot.pts.geometry.attributes.color.array;
    const speed = rand(4.0, 6.2);
    for (let i = 0; i < FW_SPARKS; i++) {
      const u = Math.random() * 2 - 1, th = Math.random() * Math.PI * 2, r = Math.sqrt(1 - u * u);
      const s = speed * (0.82 + Math.random() * 0.3);
      slot.vel[i * 3] = r * Math.cos(th) * s; slot.vel[i * 3 + 1] = u * s; slot.vel[i * 3 + 2] = r * Math.sin(th) * s * 0.5;
      pos[i * 3] = e.x; pos[i * 3 + 1] = e.burstY; pos[i * 3 + 2] = e.z;
      slot.base.set(i % 3 === 0 ? c2 : c1, i * 3);
      slot.life[i] = rand(1.8, 3.2);
    }
    col.fill(0);
    slot.t = 0; slot.color = c1; slot.pts.visible = true;
    slot.pts.geometry.attributes.position.needsUpdate = true;
  }

  // ---- per frame -----------------------------------------------------------------
  update(dt, now) {
    // life goes on by itself: cars often, police sometimes, fireworks now and then
    if (now >= this.nextCar) { this._car(); this.nextCar = now + rand(6, 26); }
    if (now >= this.nextPolice) { this._police(); this.nextPolice = now + rand(180, 420); }
    if (now >= this.nextFireworks) { this._volley(); this.nextFireworks = now + rand(240, 600); }

    this.sweep.k *= Math.pow(0.03, dt);
    this.wash.multiplyScalar(Math.pow(0.002, dt));
    const cam = this.camera.position;
    let hiss = 0, hissPan = 0;

    const keep = [];
    for (const v of this.vehicles) {
      v.t += dt;
      // travel along the route (a touch slower through the corners)
      const i = this._index(v);
      const curve = this._curvature(v, i);
      v.s += v.speed * (1 - curve * 0.45) * dt;
      if (v.parked != null) v.parked -= dt;
      const done = v.parked != null ? v.parked <= 0 : v.s >= v.path.length;
      if (done) { this._retire(v); continue; }

      const j = this._index(v);
      const p = v.path.pts[j], q = v.path.pts[Math.min(j + 1, v.path.pts.length - 1)];
      let dx = q.x - p.x, dz = q.y - p.y; const dl = Math.hypot(dx, dz) || 1; dx /= dl; dz /= dl;
      if (v.parked != null) { dx = -Math.sign(p.x) || 1; dz = 0.0; }   // parked, nose toward the street
      const sx = -dz, sz = dx;
      // facing: +1 pointing at you, -1 pointing away
      const tx = cam.x - p.x, tz = cam.z - p.y, tl = Math.hypot(tx, tz) || 1;
      const face = (dx * tx + dz * tz) / tl;
      const dist = tl;
      const near = 1 / (1 + dist / 9);
      // appear/fade at the ends of the route so nothing pops
      const edge = Math.min(1, v.s / 3, (v.path.length - v.s) / 3, v.t / 0.4);

      const headO = (0.12 + 0.88 * Math.pow(smooth(-0.35, 1, face), 1.4)) * edge;
      const headS = 0.75 + 1.7 * Math.max(0, face) * (0.3 + near);
      const tailO = (0.25 + 0.75 * smooth(0, 1, -face)) * edge * 0.85;
      const tailS = 0.6 + 0.5 * Math.max(0, -face);
      for (const [k, side] of [[0, -1], [1, 1]]) {
        const ox = sx * side * 0.78, oz = sz * side * 0.78;
        this._placeLamp(v.heads[k], p.x + dx * 1.9 + ox, LIGHT_Y, p.y + dz * 1.9 + oz, headO, headS);
        this._placeLamp(v.tails[k], p.x - dx * 1.9 + ox, LIGHT_Y + 0.05, p.y - dz * 1.9 + oz, tailO, tailS);
      }
      if (v.bar) {
        // light bar: classic double flash, red-red then blue-blue
        const ph = (v.t * 2.4) % 2;
        const flash = (p0) => { const t = ph - p0; return (t > 0 && t < 0.16) || (t > 0.28 && t < 0.44) ? 1 : 0; };
        const r = flash(0) * edge, b = flash(1) * edge;
        this._placeLamp(v.bar[0], p.x - sx * 0.45, LIGHT_Y + 1.0, p.y - sz * 0.45, 0.12 + r * 0.88, 2.2 + 1.2 * near);
        this._placeLamp(v.bar[1], p.x + sx * 0.45, LIGHT_Y + 1.0, p.y + sz * 0.45, 0.12 + b * 0.88, 2.2 + 1.2 * near);
        const reach = Math.min(1, 0.35 + near * 1.4);
        this.wash.r = Math.max(this.wash.r, r * 0.085 * reach);
        this.wash.g = Math.max(this.wash.g, (r * 0.008 + b * 0.025) * reach);
        this.wash.b = Math.max(this.wash.b, b * 0.1 * reach);
      }

      // headlight glare on the window when a car faces you
      if (face > 0.2) {
        this._v.set(p.x + dx * 1.9, LIGHT_Y, p.y + dz * 1.9).project(this.camera);
        const k = Math.pow(face, 3) * near * 1.5 * edge;
        if (k > this.sweep.k) { this.sweep.k = k; this.sweep.x = this._v.x * 0.5 + 0.5; this.sweep.w = 0.08 + near * 0.3; }
      }

      // close traffic: tyre hiss, and spray on the glass as it passes right in front
      if (v.speed > 0 && Math.abs(p.y - FRONT_Z) < 1.5) {
        const closeness = Math.max(0, 1 - Math.abs(p.x - cam.x) / 14);
        hiss += closeness * (p.y > FRONT_Z ? 1 : 0.7);
        hissPan += closeness * Math.max(-1, Math.min(1, (p.x - cam.x) / 8));
        if (!v.splashed && Math.abs(p.x - cam.x) < 3.5) {
          v.splashed = true;
          if (Math.random() < 0.8) {
            this._v.set(p.x, ROAD_Y + 0.5, p.y).project(this.camera);
            const nearLane = p.y > FRONT_Z;
            this.onSplash?.(Math.min(1, Math.max(0, this._v.x * 0.5 + 0.5)), (nearLane ? 1 : 0.55) * rand(0.7, 1.1), Math.sign(dx));
          }
        }
      }
      keep.push(v);
    }
    this.vehicles = keep;
    this.onTraffic?.(Math.min(1, hiss), hiss > 0 ? hissPan / hiss : 0);

    this._updateFireworks(dt);
  }

  _index(v) {
    // binary search for the point at distance s
    const a = v.path.acc; let lo = 0, hi = a.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (a[m] <= v.s) lo = m; else hi = m - 1; }
    return lo;
  }
  _curvature(v, i) {
    const P = v.path.pts, a = P[Math.max(0, i - 4)], b = P[i], c = P[Math.min(P.length - 1, i + 4)];
    const ux = b.x - a.x, uz = b.y - a.y, wx = c.x - b.x, wz = c.y - b.y;
    const lu = Math.hypot(ux, uz) || 1, lw = Math.hypot(wx, wz) || 1;
    return Math.min(1, Math.abs((ux * wz - uz * wx) / (lu * lw)));
  }
  _retire(v) {
    for (const L of [...v.heads, ...v.tails, ...(v.bar || [])]) this._dropLamp(L);
  }

  _updateFireworks(dt) {
    const keep = [];
    for (const e of this.shells) {
      e.t += dt;
      if (!e.started) { if (e.t >= e.delay) this._launch(e); keep.push(e); continue; }
      if (e.trail) {
        const k = Math.min(1, e.t / e.rise), ease = 1 - Math.pow(1 - k, 2);
        e.trail.position.y = e.y + (e.burstY - e.y) * ease;
        e.trail.material.opacity = 0.55 + Math.random() * 0.4;
        if (k >= 1) this._burst(e); else keep.push(e);
      }
    }
    this.shells = keep;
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
        if (left < 0.7 && Math.random() < 0.35) b *= Math.random() * 1.8;
        col[i * 3] = f.base[i * 3] * b; col[i * 3 + 1] = f.base[i * 3 + 1] * b; col[i * 3 + 2] = f.base[i * 3 + 2] * b;
      }
      f.pts.geometry.attributes.position.needsUpdate = true;
      f.pts.geometry.attributes.color.needsUpdate = true;
      const flash = Math.max(0, 1 - f.t / 0.7) * 0.12;
      this.wash.r = Math.max(this.wash.r, f.color[0] * flash);
      this.wash.g = Math.max(this.wash.g, f.color[1] * flash);
      this.wash.b = Math.max(this.wash.b, f.color[2] * flash);
      if (!alive) { f.busy = false; f.pts.visible = false; }
    }
  }
}
