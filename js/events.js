// Life outside the window. Your window is on the pavement of a long straight street;
// you look along it, through two + crossroads, both signal-controlled:
//
//   far crossroads   ========+========  (z = CROSS_Z)
//                          | ^ |
//   your street            | v |        cars come straight at you / drive straight away
//   near crossroads  ========+========  (z = FRONT_Z)
//                          | ^ |
//                 [window] | v |        ...and pass right beside the window: splash
//                          | | |        (cars appear from / vanish behind you)
//
// Vehicles drive routes with rounded corners and simple physics: they accelerate
// and brake smoothly, slow down BEFORE a turn according to how tight it is, keep a
// gap to the car ahead, and stop at red (or amber, if they can stop comfortably).
// Lights follow where a car points: headlights glare when it faces you, tail lights
// show as it leaves and brighten when it brakes; every light is mirrored on the wet
// road. Everything is drawn BEHIND the glass, so it blurs and refracts in the drops.
// Reaching the glass itself: sweep (oncoming glare), wash (coloured light),
// onSplash(xFrac, strength, dir), onTraffic(level, pan).
import * as THREE from "three";
import { Fireworks } from "./fireworks.js";

export const ROAD_Y = -2.6;      // the street surface
const LIGHT_Y = ROAD_Y + 0.65;   // headlight height
const LANE_IN = -1.6;            // your street: lane coming toward you
const LANE_OUT = 1.6;            //              lane going away
const FRONT_Z = -3.2;            // road in front of the window
const FRONT_LANE = { "1": -1.6, "-1": -4.8 };   // lane by direction of travel along x (3.2 apart)
const CROSS_Z = -18.5;           // crossroads ahead
const CROSS_LANE = { "1": -16.9, "-1": -20.1 };
export const CAM_X = -3.4;       // the window: on the pavement, beside the inbound lane
export const CAM_Z = 7;
const NEAR_END = 19;             // behind the window: cars start/end out of sight
const FAR_Z = -42;               // cars start/end out of sight, behind the city backdrop (z = -30)
const EDGE_X = 34;
const TURN_R = 5.5;              // corner radius: wide enough to look like a car, not a game

// physics (world units ~ metres, seconds)
const ACCEL = 1.5, DECEL = 3.2, DECEL_HARD = 5.5, LAT_ACC = 2.4, CAR_LEN = 4.3, MIN_GAP = 2.2;

// intersections: a box each car must not enter on red
const JUNCTIONS = [
  { id: "N", z: FRONT_Z, halfZ: 2.8, halfX: 3.4 },
  { id: "X", z: CROSS_Z, halfZ: 2.8, halfX: 3.4 },
];
// one signal cycle for both junctions: "A" = your street moves, "B" = the crossing roads move
const CYCLE = [
  { A: "green", B: "red", t: 9 },
  { A: "amber", B: "red", t: 2 },
  { A: "red", B: "red", t: 0.8 },
  { A: "red", B: "green", t: 5.5 },
  { A: "red", B: "amber", t: 2 },
  { A: "red", B: "red", t: 0.8 },
];   // short city cycle: your street waits ~8 s on red, the cross roads ~12 s
const CYCLE_LEN = CYCLE.reduce((a, p) => a + p.t, 0);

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

// good randomness: crypto-backed where available
const rnd = () => {
  if (globalThis.crypto?.getRandomValues) { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0] / 4294967296; }
  return Math.random();
};
const rand = (a, b) => a + rnd() * (b - a);
const pick = (arr) => arr[(rnd() * arr.length) | 0];
// distance from point (px, pz) to the segment a-b
function segDist(px, pz, ax, az, bx, bz) {
  const vx = bx - ax, vz = bz - az, L = vx * vx + vz * vz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (pz - az) * vz) / L));
  return Math.hypot(px - (ax + vx * t), pz - (az + vz * t));
}
// do two paths through a junction come within a car's width of each other?
// (for a car already inside, only the part it still has to drive counts)
function crosses(mine, theirs, u) {
  let from = 0;
  if (u) { let best = 1e9; theirs.forEach((p, k) => { const d = Math.hypot(p.x - u.pos.x, p.y - u.pos.y); if (d < best) { best = d; from = k; } }); from = Math.max(0, from - 2); }
  for (let a = 0; a < mine.length; a++) for (let b = from; b < theirs.length; b++)
    if (Math.hypot(mine[a].x - theirs[b].x, mine[a].y - theirs[b].y) < 2.3) return true;
  return false;
}
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ---- routes: polylines in the road plane (x, z) with rounded corners ---------------
function route(...pts) {
  const out = [];
  const corners = [];   // [first index, last index, side (+1 right, -1 left)]
  const push = (x, z) => { const p = new THREE.Vector2(x, z); if (!out.length || out[out.length - 1].distanceTo(p) > 1e-4) out.push(p); };
  for (let i = 0; i < pts.length - 1; i++) {
    const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
    const len = Math.hypot(bx - ax, bz - az);
    const ux = (bx - ax) / len, uz = (bz - az) / len;
    const startTrim = i > 0 ? TURN_R : 0, endTrim = i < pts.length - 2 ? TURN_R : 0;
    for (let d = startTrim; d <= len - endTrim + 1e-6; d += 0.25) push(ax + ux * d, az + uz * d);
    if (endTrim) {
      // round the corner at b with a quadratic curve, sampled finely
      const [cx, cz] = pts[i + 2];
      const l2 = Math.hypot(cx - bx, cz - bz), vx = (cx - bx) / l2, vz = (cz - bz) / l2;
      const p0 = [bx - ux * TURN_R, bz - uz * TURN_R], p2 = [bx + vx * TURN_R, bz + vz * TURN_R];
      const c0 = out.length;
      // which way: (driving direction x new direction) in the road plane; > 0 is a right turn
      const turnSide = ux * vz - uz * vx > 0 ? 1 : -1;
      for (let t = 0.02; t < 1; t += 0.02) {
        const a = (1 - t) * (1 - t), b = 2 * (1 - t) * t, c = t * t;
        push(a * p0[0] + b * bx + c * p2[0], a * p0[1] + b * bz + c * p2[1]);
      }
      corners.push([c0, out.length - 1, turnSide]);
    }
  }
  const n = out.length;
  const acc = [0];
  for (let i = 1; i < n; i++) acc.push(acc[i - 1] + out[i].distanceTo(out[i - 1]));
  // speed limit from curvature: v = sqrt(lateral acceleration / curvature)
  const vmaxCurve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const a = out[Math.max(0, i - 3)], b = out[i], c = out[Math.min(n - 1, i + 3)];
    let h1 = Math.atan2(b.y - a.y, b.x - a.x), h2 = Math.atan2(c.y - b.y, c.x - b.x);
    if (a === b) h1 = h2;          // first point: no previous segment, so no turn
    if (c === b) h2 = h1;          // last point likewise
    let dh = Math.abs(h2 - h1); if (dh > Math.PI) dh = 2 * Math.PI - dh;
    const ds = Math.max(0.05, acc[Math.min(n - 1, i + 3)] - acc[Math.max(0, i - 3)]);
    const k = dh / ds;
    vmaxCurve[i] = k > 1e-3 ? Math.sqrt(LAT_ACC / k) : 99;
  }
  // stop lines: where the route enters a junction box, by which signal group controls it
  const stops = [];
  const inBox = (p, J) => Math.abs(p.y - J.z) < J.halfZ && Math.abs(p.x) < J.halfX;
  for (const J of JUNCTIONS) {
    for (let i = 1; i < n; i++) {
      if (inBox(out[i], J) && !inBox(out[i - 1], J)) {
        let k = i; while (k < n - 1 && inBox(out[k + 1], J)) k++;
        const d = out[i].clone().sub(out[i - 1]);
        const pts = [];
        for (let m = i; m <= k; m += 2) pts.push(out[m]);
        pts.push(out[k]);
        stops.push({
          s: Math.max(0, acc[i] - CAR_LEN / 2 - 0.4),   // stop line: front bumper just short of the box
          sIn: acc[i] - CAR_LEN / 2, sOut: acc[k] + CAR_LEN / 2,
          group: Math.abs(d.y) > Math.abs(d.x) ? "A" : "B", J: J.id, pts,
        });
        break;
      }
    }
  }
  stops.sort((a, b) => a.s - b.s);
  // indicate from ~35 m before the corner (or as soon as the car appears) until it's round
  const turns = corners.map(([a, b, side]) => ({ s0: acc[a] - 35, s1: acc[b] + 1.5, side }));
  return { pts: out, acc, length: acc[n - 1], vmaxCurve, stops, turns };
}

function makeRoute(name, d) {
  switch (name) {
    // straight down your street, through both crossroads, past the window
    case "toward": return route([LANE_IN, FAR_Z], [LANE_IN, NEAR_END]);
    // from behind the window, straight out through both crossroads
    case "away": return route([LANE_OUT, NEAR_END], [LANE_OUT, FAR_Z]);
    // straight across either crossroads
    case "crossNear": return route([-d * EDGE_X, FRONT_LANE[d]], [d * EDGE_X, FRONT_LANE[d]]);
    case "crossFar": return route([-d * EDGE_X, CROSS_LANE[d]], [d * EDGE_X, CROSS_LANE[d]]);
    // turning INTO your street toward the window (then past it)
    case "nearTurnToward": return route([-d * EDGE_X, FRONT_LANE[d]], [LANE_IN, FRONT_LANE[d]], [LANE_IN, NEAR_END]);
    case "farTurnToward": return route([-d * EDGE_X, CROSS_LANE[d]], [LANE_IN, CROSS_LANE[d]], [LANE_IN, NEAR_END]);
    // from behind the window, turning off at a crossroads
    case "awayTurnNear": return route([LANE_OUT, NEAR_END], [LANE_OUT, FRONT_LANE[d]], [d * EDGE_X, FRONT_LANE[d]]);
    case "awayTurnFar": return route([LANE_OUT, NEAR_END], [LANE_OUT, CROSS_LANE[d]], [d * EDGE_X, CROSS_LANE[d]]);
    // coming toward you but turning off at the near crossroads
    case "towardTurnNear": return route([LANE_IN, FAR_Z], [LANE_IN, FRONT_LANE[d]], [d * EDGE_X, FRONT_LANE[d]]);
    // from the near crossroads, turning up the street, away
    case "nearTurnAway": return route([-d * EDGE_X, FRONT_LANE[d]], [LANE_OUT, FRONT_LANE[d]], [LANE_OUT, FAR_Z]);
  }
}

// a shuffled deck of (route, direction): fair over time, never 3 of the same in a row.
// Most traffic on your street goes straight; only some turns.
const DECK = [
  ["toward", 1], ["toward", 1], ["toward", 1],
  ["away", 1], ["away", 1], ["away", 1],
  ["crossNear", 1], ["crossNear", -1], ["crossFar", 1], ["crossFar", -1],
  ["nearTurnToward", 1], ["farTurnToward", -1],
  ["awayTurnFar", 1], ["awayTurnNear", -1],
  ["towardTurnNear", 1], ["nearTurnAway", -1],
];
// next time round the deck the turns go the other way
const flipTurns = () => { for (const c of DECK) if (!["toward", "away"].includes(c[0]) && rnd() < 0.5) c[1] = -c[1]; };

const HEAD = [2.6, 2.45, 2.15], TAIL = [1.9, 0.22, 0.16];   // HDR: headlights outshine everything else
const POLICE_RED = [1.7, 0.14, 0.12], POLICE_BLUE = [0.25, 0.45, 1.9];
const AMB_RED = [1.9, 0.12, 0.1], AMB_WHITE = [2.2, 2.2, 2.3];
const INDICATOR = [2.6, 1.25, 0.06];
const SIG = { red: [2.2, 0.12, 0.08], amber: [2.2, 1.1, 0.1], green: [0.15, 2.0, 0.9] };

export class StreetEvents {
  constructor(world, camera) {
    this.world = world;
    this.camera = camera;
    this.tex = softDot(64);
    this.vehicles = [];
    const t = performance.now() / 1000;
    this.nextCar = t + rand(5, 10);
    this.nextInbound = t + rand(2, 6);
    this.nextPolice = t + rand(25, 60);           // first one within the first minute
    this.nextAmbulance = t + rand(30, 60);
    this.nextFireworks = t + rand(15, 40);
    this.cycleOffset = rand(0, CYCLE_LEN);
    this.deck = [];
    this.recent = [];
    this._born = 0;
    this._v = new THREE.Vector3();
    this.sweep = { x: 0.5, w: 0.2, k: 0 };
    this.wash = new THREE.Color(0, 0, 0);
    this.onSplash = null;
    this.onTraffic = null;
    this._signals();
    this.fireworks = new Fireworks(world);
  }

  // ---- drawing helpers -----------------------------------------------------------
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
  _lamp(color, size) { return { s: this._sprite(color, size), r: this._sprite(color, size) }; }
  _placeLamp(L, x, y, z, opacity, size, refl = 0.32) {
    L.s.position.set(x, y, z); L.s.material.opacity = opacity; L.s.scale.setScalar(size);
    L.r.position.set(x, 2 * ROAD_Y - y + 0.25, z);
    L.r.material.opacity = Math.min(1, opacity * refl);
    L.r.scale.set(size * 0.8, size * 2.6, 1);       // wet asphalt stretches reflections down
  }
  _dropLamp(L) { this._drop(L.s); this._drop(L.r); }

  // ---- traffic signals -------------------------------------------------------------
  signal(group, now) {
    let t = (now + this.cycleOffset) % CYCLE_LEN;
    for (const p of CYCLE) { if (t < p.t) return p[group]; t -= p.t; }
    return "red";
  }
  _signals() {
    // heads at the crossroads for traffic going up your street: they face your window
    this.heads = [];
    for (const [x, z, size] of [[-3.7, CROSS_Z - 3.2, 0.55], [3.7, CROSS_Z - 3.2, 0.55], [-3.7, FRONT_Z - 3.2, 0.7], [3.7, FRONT_Z - 3.2, 0.7]]) {
      const lamps = {};
      ["red", "amber", "green"].forEach((c, i) => {
        lamps[c] = this._lamp(SIG[c], size);
        this._placeLamp(lamps[c], x, ROAD_Y + 3.45 - i * 0.36 * size / 0.55, z, 0.05, size);
      });
      this.heads.push({ group: "A", lamps, full: true });
    }
    // heads at the T in front, for the road in front: seen side-on, only their glow
    for (const x of [-4.4, 4.4]) {
      const lamps = {};
      ["red", "amber", "green"].forEach((c, i) => {
        lamps[c] = this._lamp(SIG[c], 0.7);
        this._placeLamp(lamps[c], x, ROAD_Y + 2.7 - i * 0.34, FRONT_Z + 3.0, 0.03, 0.7);
      });
      this.heads.push({ group: "B", lamps, full: false });
    }
  }
  _updateSignals(now) {
    for (const h of this.heads) {
      const state = this.signal(h.group, now);
      for (const c of ["red", "amber", "green"]) {
        const L = h.lamps[c];
        const on = c === state;
        const o = on ? (h.full ? 1 : 0.32) : (h.full ? 0.05 : 0.02);
        L.s.material.opacity += (o - L.s.material.opacity) * 0.35;   // bulbs ease on/off
        L.r.material.opacity = L.s.material.opacity * (h.full ? 0.4 : 0.6);
      }
    }
  }

  // ---- vehicles --------------------------------------------------------------------
  trigger(kind) {
    // test button: a car that passes the window (so its splash can be seen and heard), from either end
    if (kind === "car") {
      const v = this._car({ route: rnd() < 0.6 ? "toward" : "away", force: true });
      if (v) v.test = true;                                              // test car: doesn't wait at the lights
      if (v && v.name === "toward") { v.s = 14; this._locate(v); }       // already on its way: past the window in ~5 s
    }
    else if (kind === "police") this._police();
    else if (kind === "ambulance") this._ambulance();
    else if (kind === "fireworks") this._volley();
  }

  _draw() {
    // shuffled deck; reshuffle when empty; never the same (route, direction) 3 times running
    for (let tries = 0; tries < 6; tries++) {
      if (!this.deck.length) {
        flipTurns();
        this.deck = DECK.map((c) => c.slice());
        for (let i = this.deck.length - 1; i > 0; i--) { const j = (rnd() * (i + 1)) | 0; [this.deck[i], this.deck[j]] = [this.deck[j], this.deck[i]]; }
      }
      const c = this.deck.pop();
      const key = c.join(":");
      if (this.recent.length >= 2 && this.recent.every((k) => k === key)) { this.deck.unshift(c); continue; }
      this.recent = [...this.recent.slice(-1), key];
      return c;
    }
    return this.deck.pop() || DECK[0];
  }

  _clearAt(path) {
    // nobody parked on top of the start of this route
    const p = path.pts[0];
    // enough room ahead to stop from the speed a new car starts at
    return !this.vehicles.some((v) => v.pos && v.pos.distanceTo(p) < CAR_LEN + MIN_GAP + 12);
  }

  _car(opts = {}) {
    // draw routes until one has a clear start; blocked ones go to the bottom of the deck
    let name, d, path;
    for (let tries = 0; tries < 6; tries++) {
      const card = opts.route ? null : this._draw();
      [name, d] = card || [opts.route, opts.d ?? (rnd() < 0.5 ? 1 : -1)];
      path = makeRoute(name, d);
      if (opts.force || this._clearAt(path)) break;
      if (!card) return null;
      this.deck.unshift(card); this.recent.pop(); path = null;
    }
    if (!path) return null;
    const vmax = rand(5.5, 7.5);            // an unhurried evening: ~20-27 km/h
    const v = {
      path, name, s: 0, v: vmax * 0.8, vmax, police: !!opts.police, ambulance: !!opts.ambulance,
      emergency: !!(opts.police || opts.ambulance), stopI: 0, amber: {},
      heads: [this._lamp(HEAD, 1), this._lamp(HEAD, 1)],
      tails: [this._lamp(TAIL, 1), this._lamp(TAIL, 1)],
      blink: [this._lamp(INDICATOR, 0.5), this._lamp(INDICATOR, 0.5)],     // front + rear indicator, whichever side
      blinkPhase: rnd(),
      // headlights: some on main beam, most dipped; a few switch while you watch
      ...(() => {
        const high = rnd() < 0.4;
        const r = rnd();
        // a main-beam driver dips as they near you (courtesy), or someone flicks to main beam on the open street
        const sw = high ? (r < 0.45 ? { dipAt: rand(16, 34) } : r < 0.6 ? { flipAt: rand(1.5, 7) } : {})
                        : (r < 0.18 ? { flipAt: rand(1.5, 7) } : {});
        return { beam: high ? 1 : 0, beamTo: high ? 1 : 0, ...sw };
      })(),
      splashed: false, t: 0, braking: false, pos: path.pts[0].clone(), dir: new THREE.Vector2(1, 0), born: ++this._born,
    };
    if (v.police) { v.vmax *= 0.85; v.bar = [this._lamp(POLICE_RED, 1), this._lamp(POLICE_BLUE, 1)]; }
    if (v.ambulance) {
      // a van: lamps wider apart and higher; red corner beacons and a white strobe on the roof
      v.vmax *= rand(0.95, 1.1); v.wide = 0.95; v.lift = 0.15;
      v.bar = [this._lamp(AMB_RED, 1), this._lamp(AMB_RED, 1), this._lamp(AMB_WHITE, 1)];
      v.beam = v.beamTo = 1; v.dipAt = v.flipAt = null;
    }
    this.vehicles.push(v);
    return v;
  }

  _police() {
    if (this.vehicles.some((v) => v.police)) return;
    if (rnd() < 0.4) {
      // comes out from behind the window, pulls into the kerb up the street with its lights
      // going, waits, then pulls out and drives off up the street
      const v = this._car({ police: true, route: "away", force: true });
      const z = rand(-14, -9);
      v.path = route([LANE_OUT, NEAR_END], [LANE_OUT, z + 12], [4.6, z]);
      v.parkFor = rand(20, 32);
      v.leave = route([4.6, z], [LANE_OUT, z - 12], [LANE_OUT, FAR_Z]);
      v.s = 0; this._locate(v);
    } else {
      this._car({ police: true, force: true });
    }
  }

  _ambulance() {
    if (this.vehicles.some((v) => v.ambulance)) return;
    if (rnd() < 0.3) {
      // comes down the street, pulls into the kerb on your side, attends with its beacons
      // going, then pulls out and drives on past the window
      const v = this._car({ ambulance: true, route: "toward", force: true });
      const z = rand(-15, -10);
      v.path = route([LANE_IN, FAR_Z], [LANE_IN, z - 12], [-4.5, z]);
      v.parkFor = rand(25, 40);
      v.leave = route([-4.5, z], [LANE_IN, z + 12], [LANE_IN, NEAR_END]);
      v.s = 0; this._locate(v);
    } else {
      // on a call: usually straight along your street, past the window
      // always on your street (a cross-street route far off was too easy to miss)
      this._car({ ambulance: true, force: true, route: rnd() < 0.6 ? "toward" : "away" });
    }
  }

  _volley() { this.fireworks.volley(); }

  // exact position and heading at distance s along the route: interpolated between the
  // route's sample points (snapping to them made slow cars move in little jumps)
  _locate(v) {
    const P = v.path.pts, A = v.path.acc, n = P.length;
    const i = Math.min(this._index(v), n - 2);
    if (i < 0) { v.pos.copy(P[0]); return; }
    const seg = A[i + 1] - A[i] || 1, f = Math.min(1, Math.max(0, (v.s - A[i]) / seg));
    v.pos.set(P[i].x + (P[i + 1].x - P[i].x) * f, P[i].y + (P[i + 1].y - P[i].y) * f);
    // heading: blend this segment's direction into the next one's, so turns are continuous
    const dx1 = P[i + 1].x - P[i].x, dz1 = P[i + 1].y - P[i].y;
    const j = Math.min(i + 1, n - 2);
    const dx2 = P[j + 1].x - P[j].x, dz2 = P[j + 1].y - P[j].y;
    const l1 = Math.hypot(dx1, dz1) || 1, l2 = Math.hypot(dx2, dz2) || 1;
    const hx = (dx1 / l1) * (1 - f) + (dx2 / l2) * f, hz = (dz1 / l1) * (1 - f) + (dz2 / l2) * f, hl = Math.hypot(hx, hz);
    if (hl > 1e-6) v.dir.set(hx / hl, hz / hl);
  }

  _index(v) {
    const a = v.path.acc; let lo = 0, hi = a.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (a[m] <= v.s) lo = m; else hi = m - 1; }
    return lo;
  }

  // how fast this car may go right now: curves ahead, the signal, the car in front
  _targetSpeed(v, i, now) {
    const P = v.path;
    let vt = v.vmax;
    // about to park: come to a gentle stop at the end of the route
    if (v.parkFor) vt = Math.min(vt, Math.sqrt(2 * DECEL * 0.6 * Math.max(0, P.length - 0.3 - v.s)));
    // slow down before (and through) a turn, not in it
    for (let j = i; j < P.pts.length && P.acc[j] - v.s < 28; j++) {
      vt = Math.min(vt, Math.sqrt(P.vmaxCurve[j] ** 2 + 2 * DECEL * Math.max(0, P.acc[j] - v.s)));
    }
    // junctions: signal + right of way, decided before the stop line
    while (v.stopI < P.stops.length && v.s > P.stops[v.stopI].sOut) v.stopI++;
    const stop = P.stops[v.stopI];
    if (stop && v.s < stop.sIn) {
      const dist = stop.s - v.s;
      let go = true;
      if (!v.emergency && !v.test) {
        const state = this.signal(stop.group, now);
        if (state === "red") go = false;
        else if (state === "amber") {
          // decide once: stop if it can be done comfortably, otherwise go through
          if (v.amber[v.stopI] == null) v.amber[v.stopI] = dist > (v.v * v.v) / (2 * DECEL) + 0.8;
          go = !v.amber[v.stopI];
        }
      }
      const free = go;
      if (go && this._blocked(v, stop)) go = false;
      v.waitGreen = free && !go && v.v < 0.2 ? (v.waitGreen || 0) + this._dt : 0;
      if (!go) vt = Math.min(vt, dist <= 0.05 ? 0 : Math.sqrt(2 * DECEL * Math.max(0, dist - 0.05)));
      else if (v.emergency && dist < 6) vt = Math.min(vt, 4.5);          // through a red, carefully
    }
    // the car in front
    for (const u of this.vehicles) {
      if (u === v || !u.pos) continue;
      const rx = u.pos.x - v.pos.x, rz = u.pos.y - v.pos.y;
      const ahead = rx * v.dir.x + rz * v.dir.y;
      if (ahead <= 0 || ahead > 20) continue;
      const lateral = Math.abs(rx * v.dir.y - rz * v.dir.x);
      if (lateral > 1.4) continue;
      if (u.dir.x * v.dir.x + u.dir.y * v.dir.y < 0.2) continue;     // not going our way
      const gap = ahead - CAR_LEN;
      // safe distance: even if the car ahead brakes as hard as it can, I can stop in time
      vt = Math.min(vt, Math.sqrt(Math.max(0, 2 * DECEL * (gap - MIN_GAP + (u.v * u.v) / (2 * DECEL_HARD)))));
      if (gap < MIN_GAP) vt = 0;
    }
    // anything lying on the road I'm about to drive (catches merges and turns into a queue)
    const look = Math.max(6, (v.v * v.v) / (2 * DECEL) + CAR_LEN + MIN_GAP + 2);
    const P2 = v.path.pts, A2 = v.path.acc;
    for (const u of this.vehicles) {
      if (u === v || !u.pos) continue;
      if (Math.hypot(u.pos.x - v.pos.x, u.pos.y - v.pos.y) > look + CAR_LEN) continue;
      const aligned = u.dir.x * v.dir.x + u.dir.y * v.dir.y > 0.7;
      if (!aligned && !(u.born < v.born)) continue;        // crossing cars: first come goes first
      const hx = u.dir.x * CAR_LEN / 2, hz = u.dir.y * CAR_LEN / 2;
      for (let j = i + 2; j < P2.length && A2[j] - v.s <= look; j += 2) {
        if (segDist(P2[j].x, P2[j].y, u.pos.x - hx, u.pos.y - hz, u.pos.x + hx, u.pos.y + hz) < 1.6) {
          const dPath = A2[j] - v.s;
          vt = Math.min(vt, Math.sqrt(Math.max(0, 2 * DECEL * (dPath - CAR_LEN / 2 - MIN_GAP + (u.v * u.v) / (2 * DECEL_HARD)))));
          break;
        }
      }
    }
    return Math.max(0, vt);
  }

  // May v enter this junction now? Not if a car whose path crosses ours is inside it,
  // or is about to enter it sooner than we are (ties: whoever arrived first).
  _blocked(v, stop) {
    // don't block the box: only go in if there's room for me on the other side
    const exitS = stop.sOut + MIN_GAP;
    const P = v.path; let ei = P.acc.findIndex((a) => a >= exitS); if (ei < 0) ei = P.pts.length - 1;
    const exitPt = P.pts[ei], exitPrev = P.pts[Math.max(0, ei - 2)];
    let ex = exitPt.x - exitPrev.x, ez = exitPt.y - exitPrev.y; const el = Math.hypot(ex, ez) || 1; ex /= el; ez /= el;
    for (const u of this.vehicles) {
      if (u === v || u.parked != null || !u.pos || u.v >= 1.5) continue;
      // only a car standing in MY exit lane, facing my way, blocks me (not the opposite lane)
      if (u.dir.x * ex + u.dir.y * ez < 0.7) continue;
      const rx = u.pos.x - exitPt.x, rz = u.pos.y - exitPt.y;
      const along = rx * ex + rz * ez, across = Math.abs(rx * ez - rz * ex);
      if (across < 1.5 && along > -CAR_LEN && along < CAR_LEN) return true;
    }
    if (v.waitGreen > 8) return false;            // been waiting at a green a long time: ease in
    const myEta = (stop.sIn - v.s) / Math.max(v.v, 1.5);
    for (const u of this.vehicles) {
      if (u === v || u.parked != null) continue;
      const us = u.path.stops[u.stopI];
      if (!us || us.J !== stop.J || u.s > us.sOut) continue;
      const inside = u.s >= us.sIn;
      const uEta = (us.sIn - u.s) / Math.max(u.v, 1.5);
      if (!inside) {
        // a waiting car only counts if it is free to go (its light allows it)
        if (u.v < 0.3 && (us.sIn - u.s) > 1.0) continue;
        if (uEta > 3) continue;
        if (uEta > myEta || (uEta === myEta && u.born > v.born)) continue;
      }
      if (crosses(stop.pts, us.pts, inside ? u : null)) return true;
    }
    return false;
  }

  // ---- per frame -------------------------------------------------------------------
  update(dt, now) {
    if (now >= this.nextCar) {
      const got = this._car();
      this.nextCar = now + (got ? rand(14, 30) : 2.5);   // a quiet street: a car every so often
    }
    if (now >= this.nextInbound) {
      // someone is always on the way toward the window
      const got = this._car({ route: rnd() < 0.55 ? "toward" : "away" });
      this.nextInbound = now + (got ? rand(10, 22) : 2.0);
    }
    // emergency vehicles: a police car every ~1.5-3 min, an ambulance every ~2.5-5 min
    if (now >= this.nextPolice) { this._police(); this.nextPolice = now + rand(70, 150); }       // every ~1-2.5 min
    if (now >= this.nextAmbulance) { this._ambulance(); this.nextAmbulance = now + rand(90, 150); }   // every ~1.5-2.5 min
    if (now >= this.nextFireworks) { this._volley(); this.nextFireworks = now + rand(50, 110); }   // every ~1-2 min

    this._dt = dt;
    this._updateSignals(now);
    this.sweep.k *= Math.pow(0.07, dt);   // the lit spray lingers a moment as the car goes
    this.wash.multiplyScalar(Math.pow(0.002, dt));
    const cam = this.camera.position;
    let hiss = 0, hissPan = 0, hissDop = 0;

    // current position + heading of every car (for car-following)
    for (const v of this.vehicles) this._locate(v);

    const keep = [];
    for (const v of this.vehicles) {
      v.t += dt;
      const i = this._index(v);
      if (v.parked != null) {
        v.parked -= dt;
        if (v.parked <= 0) {
          if (!v.leave) { this._retire(v); continue; }
          // pull out and drive off (lights stay on: no fade at the start of this route)
          v.path = v.leave; v.leave = null; v.s = 0; v.v = 0; v.parked = null;
          v.stopI = 0; v.amber = {}; v.noFadeIn = true; v.splashed = false;
          this._locate(v);
        }
      } else {
        const vt = this._targetSpeed(v, i, now);
        const before = v.v;
        if (vt > v.v) v.v = Math.min(vt, v.v + ACCEL * dt);
        else v.v = Math.max(vt, v.v - DECEL_HARD * dt);
        v.braking = v.v < before - 0.02 || v.v < 0.3;
        v.s += v.v * dt;
        if (v.parkFor && v.s >= v.path.length - 0.3) {
          v.s = v.path.length - 0.3; v.v = 0; v.parked = v.parkFor; v.parkFor = null;    // at the kerb: stop
        }
        if (v.s >= v.path.length) { this._retire(v); continue; }
        this._locate(v);                       // draw it where it is now, not where it was
      }

      const p = v.pos;
      let dx = v.dir.x, dz = v.dir.y;
      const sx = -dz, sz = dx;
      const tx = cam.x - p.x, tz = cam.z - p.y, dist = Math.hypot(tx, tz) || 1;
      const face = (dx * tx + dz * tz) / dist;                         // +1 pointing at you
      const near = 1 / (1 + dist / 9);
      const stays = v.parked != null || v.parkFor ? 1 : 0;              // stopping at the kerb, not leaving the scene
      const edge = Math.min(1, v.s / 3 + (stays || v.noFadeIn ? 1 : 0), (v.path.length - v.s) / 3 + stays, v.t / 0.5)
        * smooth(1.0, 4.5, cam.z - p.y);                               // gone once it's beside / behind you

      // beams: main beam glares straight at you; dipped is aimed down at the road,
      // so it looks smaller and softer, while the wet road under it shines brighter
      if (v.flipAt != null && v.t > v.flipAt && edge > 0.9) { v.beamTo = 1 - v.beamTo; v.flipAt = null; }
      if (v.dipAt != null && face > 0.5 && dist < v.dipAt) { v.beamTo = 0; v.dipAt = null; }
      v.beam += Math.max(-dt * 9, Math.min(dt * 9, v.beamTo - v.beam));     // a lamp switches in ~0.1 s
      const hb = v.beam;
      const headO = (0.12 + 0.88 * Math.pow(smooth(-0.35, 1, face), 1.4)) * edge * (0.62 + 0.38 * hb);
      const headS = (0.75 + 1.7 * Math.max(0, face) * (0.3 + near)) * (0.62 + 0.38 * hb);
      const headR = 0.32 + 0.4 * (1 - hb);
      const brake = v.braking ? 0.45 : 0;
      const tailO = Math.min(1, (0.22 + 0.7 * smooth(0, 1, -face) + brake)) * edge * 0.85;
      const tailS = 0.6 + 0.5 * Math.max(0, -face) + brake * 0.6;
      for (const [k, side] of [[0, -1], [1, 1]]) {
        const wd = v.wide || 0.78, ly = LIGHT_Y + (v.lift || 0);
        const ox = sx * side * wd, oz = sz * side * wd;
        this._placeLamp(v.heads[k], p.x + dx * 1.9 + ox, ly, p.y + dz * 1.9 + oz, headO, headS, headR);
        this._placeLamp(v.tails[k], p.x - dx * 1.9 + ox, ly + 0.05 + (v.ambulance ? 0.9 : 0), p.y - dz * 1.9 + oz, tailO, tailS);
      }
      // turn indicator: blinks ~1.5 times a second on the side it's turning to
      {
        const T = v.path.turns.find((u) => v.s > u.s0 && v.s < u.s1);
        const on = T && v.parked == null && ((v.t * 1.5 + v.blinkPhase) % 1) < 0.5;
        const side = T ? T.side : 1;
        const ox = sx * side * 1.12, oz = sz * side * 1.12;   // outer corner, clear of the headlamp
        const fO = on ? (0.15 + 0.85 * smooth(-0.4, 0.8, face)) * edge : 0;
        const rO = on ? (0.15 + 0.85 * smooth(-0.4, 0.8, -face)) * edge : 0;
        this._placeLamp(v.blink[0], p.x + dx * 2.0 + ox, LIGHT_Y + 0.02, p.y + dz * 2.0 + oz, fO, 0.95 + 0.7 * near, 0.45);
        this._placeLamp(v.blink[1], p.x - dx * 2.0 + ox, LIGHT_Y + 0.08, p.y - dz * 2.0 + oz, rO, 0.85 + 0.6 * near, 0.45);
      }
      if (v.ambulance) {
        // red beacons alternate left/right quickly; the white strobe double-flashes between
        const t = v.t;
        const L = ((t * 3.2) % 1) < 0.42 ? 1 : 0, Rr = ((t * 3.2 + 0.5) % 1) < 0.42 ? 1 : 0;
        const st = (t * 1.6) % 1, W = (st < 0.06 || (st > 0.13 && st < 0.19)) ? 1 : 0;
        const r1 = L * edge, r2 = Rr * edge, w = W * edge;
        const top = LIGHT_Y + 1.75;
        this._placeLamp(v.bar[0], p.x - sx * 0.85 + dx * 1.6, top, p.y - sz * 0.85 + dz * 1.6, 0.1 + r1 * 0.9, 1.9 + 1.1 * near);
        this._placeLamp(v.bar[1], p.x + sx * 0.85 + dx * 1.6, top, p.y + sz * 0.85 + dz * 1.6, 0.1 + r2 * 0.9, 1.9 + 1.1 * near);
        this._placeLamp(v.bar[2], p.x + dx * 1.7, top + 0.05, p.y + dz * 1.7, 0.05 + w * 0.95, 2.4 + 1.4 * near);
        const reach = Math.min(1, 0.35 + near * 1.4), red = Math.max(r1, r2);
        this.wash.r = Math.max(this.wash.r, (red * 0.09 + w * 0.06) * reach);
        this.wash.g = Math.max(this.wash.g, (red * 0.006 + w * 0.06) * reach);
        this.wash.b = Math.max(this.wash.b, (red * 0.006 + w * 0.065) * reach);
      } else if (v.bar) {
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

      // headlight glare on the window when a car faces you (also while waiting at the red)
      if (face > 0.2) {
        this._v.set(p.x + dx * 1.9, LIGHT_Y, p.y + dz * 1.9).project(this.camera);
        const k = Math.pow(face, 3) * near * 1.5 * edge * (0.3 + 0.7 * hb);
        if (k > this.sweep.k) { this.sweep.k = k; this.sweep.x = this._v.x * 0.5 + 0.5; this.sweep.w = 0.08 + near * 0.3; }
      }

      // passing the window: tyre hiss, and spray thrown onto the glass
      {
        const along = cam.z - p.y, side = p.x - cam.x;
        // (behind the window the sound falls away faster: the wall is in the way, and the car is leaving)
        const closeness = Math.max(0, 1 - Math.hypot(along * (along < 0 ? 1.5 : 0.6), side) / 14) * Math.min(1, v.v / 7);
        hiss += closeness;
        hissPan += closeness * Math.max(-1, Math.min(1, side / 6));
        hissDop += closeness * v.v * face;                       // + coming toward you, - going away
        // splash as it comes alongside (inbound) or as it pulls out beside you (outbound)
        if (!v.splashed && along > -1 && along < 3.5 && Math.abs(side) < 6.5 && v.v > 2.0) {
          v.splashed = true;
          const nearLane = Math.abs(side) < 3;
          if (rnd() < (nearLane ? 0.98 : 0.8)) {
            this._v.set(p.x, ROAD_Y + 0.5, Math.min(p.y, cam.z - 3.5)).project(this.camera);
            const strength = Math.min(1.25, 0.45 + v.v / 12) * (nearLane ? 1 : 0.7) * rand(0.85, 1.1);
            const xf = Math.min(0.92, Math.max(0.08, this._v.x * 0.5 + 0.5));
            this.onSplash?.(xf, strength, Math.sign(side) || 1);
          }
        }
      }
      keep.push(v);
    }
    this.vehicles = keep;
    // doppler: ~4% pitch at the street's speeds (a little more than physics, so it can be heard)
    this.onTraffic?.(Math.min(1, hiss), hiss > 0 ? hissPan / hiss : 0, hiss > 0 ? (hissDop / hiss) * 0.006 : 0);
    this.fireworks.update(dt);
    const f = this.fireworks.flash;
    this.wash.r = Math.max(this.wash.r, f[0]); this.wash.g = Math.max(this.wash.g, f[1]); this.wash.b = Math.max(this.wash.b, f[2]);
  }

  _retire(v) {
    for (const L of [...v.heads, ...v.tails, ...v.blink, ...(v.bar || [])]) this._dropLamp(L);
  }

  // ---- fireworks (unchanged look) -------------------------------------------------
}
