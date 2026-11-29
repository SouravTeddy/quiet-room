// People on the street, seen only as silhouettes through the wet glass.
//
// The motion is procedural, built from ideas in three MIT/Apache 2D rigging projects
// (our own code; none of their files are used):
//  - open-bone (UXCentury): its walk cycle keys the feet, not the legs. A foot is planted
//    and moves backwards linearly at exactly the body's speed (no sliding), then swings
//    forward on an eased arc; heel strike / toe off; the hips bob twice per stride; the
//    knees come from two-bone IK.
//  - rigby2d (jaisurya-dev-art): physics constraints are damped springs with inertia,
//    "part of the animated movement is left behind". Used here for coat hems and umbrellas.
//  - idle-web-animation (broening): idle as layered small motions (breath, weight shift).
//
// Figures are 3D (so they read correctly walking toward you, away, or across), drawn as
// near-black shapes that write depth: they block the headlights and lamps behind them,
// so they show up as silhouettes against light, and are lit on the side facing you only
// when a car's lights come from your side. Each has a mirror image in the wet road.
import * as THREE from "three";
import { LAMPS, LAMP_H } from "./lamps.js";

const ROAD_Y = -2.6, KERB = 0.14, SIDE_Y = ROAD_Y + KERB;
const CURB_X = 3.2;
// the two cross streets (z ranges) — no pavement there
const CROSS_STREETS = [[-6.4, 0.0], [-21.7, -15.3]];
export const WALK_X = 4.55;          // the walking line on each pavement

const rnd = () => Math.random();
const rand = (a, b) => a + rnd() * (b - a);
const smooth = (t) => t * t * (3 - 2 * t);
const onPavement = (x, z) => Math.abs(x) > CURB_X && !CROSS_STREETS.some(([a, b]) => z > a && z < b);
export const groundY = (x, z) => (onPavement(x, z) ? SIDE_Y : ROAD_Y);

const BASE = new THREE.Color(0.007, 0.008, 0.013);
const LIT = new THREE.Color(1.0, 0.92, 0.8);

// ---- one person ----------------------------------------------------------------------
class Figure {
  constructor(world, opts) {
    this.H = opts.height ?? rand(1.58, 1.9);
    const H = this.H;
    this.L = {
      thigh: 0.245 * H, shin: 0.25 * H, ankle: 0.04 * H, torso: 0.3 * H, neck: 0.075 * H,
      head: 0.064 * H, shoulder: 0.115 * H * (opts.broad ?? rand(0.9, 1.1)), hip: 0.052 * H,
      upper: 0.17 * H, fore: 0.19 * H,
    };
    this.mat = new THREE.MeshBasicMaterial({ color: BASE.clone(), side: THREE.DoubleSide });
    // the reflection: wet asphalt mirrors only part of it
    this.rmat = new THREE.MeshBasicMaterial({ color: BASE.clone(), side: THREE.DoubleSide, transparent: true, opacity: 0.2, depthWrite: false });
    // shadow on the ground, cast by the strongest light near them (a lamp or a car's beams)
    this.smat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0, depthWrite: false });
    this.shadow = new THREE.Group();
    world.add(this.shadow);
    this.group = new THREE.Group();
    this.mirror = new THREE.Group();
    this.mirror.scale.y = -1.35;                              // the wet road reflects them, smeared downward
    world.add(this.group, this.mirror);
    this.parts = {};
    const cap = (name, r, len, sx = 1, sz = 1) => {
      const g = new THREE.CapsuleGeometry(r, Math.max(0.001, len - 2 * r), 4, 8);
      g.scale(sx, 1, sz);
      this._part(name, g);
    };
    const L = this.L;
    cap("torso", 0.075 * H, L.torso + 0.02 * H, 1.45, 0.8);
    this._part("head", new THREE.SphereGeometry(L.head, 10, 8).scale(0.92, 1.1, 1));
    cap("neck", 0.03 * H, L.neck);
    for (const s of ["L", "R"]) {
      cap("thigh" + s, 0.042 * H, L.thigh);
      cap("shin" + s, 0.032 * H, L.shin);
      this._part("foot" + s, new THREE.BoxGeometry(0.055 * H, 0.035 * H, 0.14 * H).translate(0, 0, 0.035 * H));
      cap("upper" + s, 0.028 * H, L.upper);
      cap("fore" + s, 0.024 * H, L.fore);
    }
    this.coat = opts.coat ?? rnd() < 0.45;
    if (this.coat) this._part("coat", new THREE.CylinderGeometry(0.1 * H, 0.15 * H, 0.27 * H, 10, 1, true).translate(0, -0.135 * H, 0).scale(1, 1, 0.75));
    this.umbrella = opts.umbrella ?? rnd() < 0.4;
    if (this.umbrella) {
      this._part("pole", new THREE.CylinderGeometry(0.008, 0.008, 0.85, 4).translate(0, 0.425, 0));
      this._part("canopy", new THREE.ConeGeometry(0.52, 0.22, 12, 1, true).translate(0, -0.11, 0));
    }
    this.hood = !this.umbrella && rnd() < 0.35;
    if (this.hood) this._part("hood", new THREE.SphereGeometry(L.head * 1.25, 10, 8, 0, Math.PI * 2, 0, Math.PI * 0.62).scale(1, 1.1, 1.15));
    // spring state (rigby2d-style): coat hem and umbrella lag behind the body
    this.spr = { coat: { o: 0, v: 0 }, umb: { o: 0, v: 0 }, umbS: { o: 0, v: 0 } };
    this._q = new THREE.Quaternion(); this._up = new THREE.Vector3(0, 1, 0);
  }
  _part(name, geo) {
    const m = new THREE.Mesh(geo, this.mat), r = new THREE.Mesh(geo, this.rmat);
    const sh = new THREE.Mesh(geo, this.smat);
    sh.matrixAutoUpdate = false; sh.renderOrder = -1;
    this.group.add(m); this.mirror.add(r); this.shadow.add(sh);
    this.parts[name] = [m, r, sh];
  }
  // orient a capsule part from joint a to joint b
  _seg(name, a, b) {
    const [m, r] = this.parts[name];
    const d = new THREE.Vector3().subVectors(b, a); const len = d.length() || 1;
    m.position.addVectors(a, b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(this._up, d.divideScalar(len));
    this._mirror(m, r);
  }
  _place(name, pos, quat) {
    const [m, r] = this.parts[name];
    m.position.copy(pos); m.quaternion.copy(quat);
    this._mirror(m, r);
  }
  _mirror(m, r) {
    // reflection about the ground under the figure: y -> 2*g - y (the group is scaled -1 in y)
    // world y = -1.35 * local y  =>  mirrored about the ground g and stretched 1.35x downward
    r.position.set(m.position.x, (m.position.y - this.g) - this.g / 1.35, m.position.z);
    r.quaternion.copy(m.quaternion);
  }
  dispose(world) {
    world.remove(this.group, this.mirror, this.shadow);
    this.smat.dispose();
    for (const [m] of Object.values(this.parts)) m.geometry.dispose();
    this.mat.dispose(); this.rmat.dispose();
  }
}

// spring with inertia (rigby2d's physics constraint, 1D): returns the lagging offset
function spring(s, target, kick, dt, k = 38, damp = 5.5) {
  s.v += (-(s.o - target) * k - s.v * damp + kick) * dt;
  s.o += s.v * dt;
  return s.o;
}

// two-bone IK (law of cosines): knee/elbow position bending toward `bend`
function ik(a, end, l1, l2, bend) {
  const d = new THREE.Vector3().subVectors(end, a);
  let dist = d.length();
  const max = l1 + l2 - 1e-3;
  if (dist > max) { d.multiplyScalar(max / dist); end = a.clone().add(d); dist = max; }
  const dir = d.clone().normalize();
  const cosA = Math.min(1, Math.max(-1, (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist)));
  const sinA = Math.sqrt(1 - cosA * cosA);
  const perp = bend.clone().sub(dir.clone().multiplyScalar(bend.dot(dir))).normalize();
  return { joint: a.clone().add(dir.multiplyScalar(cosA * l1)).add(perp.multiplyScalar(sinA * l1)), end };
}

// ---- a person moving through the street ------------------------------------------------
export class People {
  constructor(world, events) {
    this.world = world;
    this.events = events;
    this.list = [];
    this._v = new THREE.Vector3();
  }

  // ---- what people do (test scenarios; the story is built from these) ----
  // waypoints: [x, z, crossing?]; a crossing = { group } — wait for that signal (and a gap)
  spawn(kind) {
    const S = WALK_X;
    if (kind === "walker") {
      // steps out of a doorway far up the street, walks toward the window and right past it
      const z0 = rand(-14, -9);
      return this._add({ mode: "walk", path: [[-6.0, z0], [-S, z0 + 1.2], [-S, -6.6], [-S, 0.2, { group: "A" }], [-S, 24]] });
    }
    if (kind === "runner") {
      // a jogger from behind the window, straight up the left pavement, through both crossroads
      return this._add({ mode: "run", umbrella: false, coat: false, path: [[-S, 22], [-S, 0.2], [-S, -6.6, { group: "A", run: true }], [-S, -15.1], [-S, -21.9, { group: "A", run: true }], [-S, -29.5]] });
    }
    if (kind === "crosser") {
      // comes along the far pavement, waits at the zebra in front of the window, crosses
      return this._add({ mode: "walk", path: [[6.0, 6.5], [S, 5.5], [S, 1.2], [-S, 1.2, { group: "B" }], [-S, 4], [-6.0, 4.8]] });
    }
    if (kind === "dash") {
      // jaywalker: waits for a gap and runs across in front of the oncoming traffic
      const z = rand(-13, -10);
      return this._add({ mode: "walk", umbrella: false, path: [[6.0, z - 1.5], [S, z], [-S, z, { gap: true, run: true }], [-6.0, z + 1.4]] });
    }
  }

  _add(o) {
    const f = new Figure(this.world, o);
    const [x, z] = o.path[0];
    const p = {
      f, path: o.path, i: 1, x, z, v: 0, mode: o.mode, phase: rnd(), t: 0,
      vWalk: rand(1.2, 1.55) * f.H / 1.75, vRun: rand(3.2, 4.2),
      heading: Math.atan2(o.path[1][0] - x, o.path[1][1] - z), turnRate: 0, acc: 0,
      waiting: 0, done: false, breath: rnd() * 10, look: 0,
    };
    p.runNow = o.mode === "run";
    this.list.push(p);
    return p;
  }

  // positions of anyone standing in the road (cars yield to them)
  onRoad() { return this.list.filter((p) => !onPavement(p.x, p.z)); }

  // may this person step off the kerb now?
  _mayCross(p, node, now) {
    const E = this.events;
    const from = p.path[p.i - 1], to = p.path[p.i];
    const len = Math.hypot(to[0] - from[0], to[1] - from[1]);
    const speed = node.run ? p.vRun : p.vWalk;
    const need = len / speed + 0.8;
    if (node.group) {
      // walk while the traffic you cross is held: crossing parallel to group A means group B must be red
      // (and stay red long enough to get over)
      const other = node.group === "A" ? "B" : "A";
      const { state, left } = E.phase(other, now);
      if (state !== "red" || left < need) return false;
    }
    // look both ways: nothing moving will reach my crossing line before I'm over it
    for (const v of E.vehicles) {
      if (!v.pos || v.parked != null) continue;
      // closest approach of the car's path to the crossing segment, along its heading
      const ax = from[0], az = from[1], bx = to[0], bz = to[1];
      const ex = bx - ax, ez = bz - az, L2 = ex * ex + ez * ez;
      // time for the car to reach the crossing line (straight-line estimate along its heading)
      const nx = -ez, nz = ex;                                   // normal of the crossing line
      const dist = ((ax - v.pos.x) * nx + (az - v.pos.y) * nz) / Math.sqrt(L2);
      const closing = (v.dir.x * nx + v.dir.y * nz);
      const along = ((v.pos.x - ax) * ex + (v.pos.y - az) * ez) / L2;
      if (along < -0.3 || along > 1.3) continue;
      if (Math.abs(dist) < 3.5) return false;                   // a car is on the crossing right now
      if (closing * dist <= 0) continue;                         // moving away
      const eta = Math.abs(dist) / Math.max(0.5, v.v * Math.abs(closing));
      if (node.group ? (v.v > 3 && eta < need) : eta < need + 2.5) return false;
    }
    return true;
  }

  update(dt, now) {
    const keep = [];
    for (const p of this.list) {
      this._move(p, dt, now);
      this._pose(p, dt, now);
      this._light(p);
      this._shadow(p);
      if (p.done) p.f.dispose(this.world); else keep.push(p);
    }
    this.list = keep;
  }

  _move(p, dt, now) {
    p.t += dt;
    const tgt = p.path[p.i];
    if (!tgt) { p.done = true; return; }
    const node = tgt[2];
    let dx = tgt[0] - p.x, dz = tgt[1] - p.z;
    let dist = Math.hypot(dx, dz);
    // at the kerb before a crossing: stop and wait for the signal / a gap
    let vt = p.runNow ? p.vRun : p.vWalk;
    if (node && !p.crossing) {
      if (this._mayCross(p, node, now)) { p.crossing = true; p.runNow = !!node.run || p.mode === "run"; vt = p.runNow ? p.vRun : p.vWalk; }
      else { vt = 0; p.waiting += dt; }
    }
    if (!node || p.crossing) p.waiting = 0;
    // don't walk into the person in front
    for (const q of this.list) {
      if (q === p) continue;
      const rx = q.x - p.x, rz = q.z - p.z, ahead = rx * Math.sin(p.heading) + rz * Math.cos(p.heading);
      if (ahead > 0 && ahead < 1.6 && Math.abs(rx * Math.cos(p.heading) - rz * Math.sin(p.heading)) < 0.6) vt = Math.min(vt, Math.max(0, q.v * 0.9));
    }
    // ease speed (people speed up and slow down over a step or two)
    const a = p.runNow ? 3.2 : 1.4;
    const prev = p.v;
    p.v += Math.max(-a * 1.6 * dt, Math.min(a * dt, vt - p.v));
    p.acc = (p.v - prev) / Math.max(dt, 1e-3);
    // steer smoothly toward the waypoint (no snapping)
    if (dist > 0.05) {
      const want = Math.atan2(dx, dz);
      let dh = want - p.heading; while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI;
      const rate = Math.min(1, dt * (p.v > 0.2 ? 5 : 2.5));
      p.heading += dh * rate;
    }
    const step = p.v * dt;
    p.x += Math.sin(p.heading) * step; p.z += Math.cos(p.heading) * step;
    if (dist < Math.max(0.25, step * 1.5)) {
      p.i++; p.crossing = false;
      if (!node?.run && p.mode !== "run") p.runNow = false;
      if (p.i >= p.path.length) p.done = true;
    }
  }

  _pose(p, dt, now) {
    const f = p.f, L = f.L, H = f.H;
    const fwd = new THREE.Vector3(Math.sin(p.heading), 0, Math.cos(p.heading));
    const side = new THREE.Vector3(fwd.z, 0, -fwd.x);
    const up = new THREE.Vector3(0, 1, 0);
    const v = p.v;
    // how much of a run this is (blends walk -> run gait)
    const run = Math.min(1, Math.max(0, (v - 2.0) / 1.2));
    const beta = 0.62 - 0.26 * run;                               // share of the cycle a foot is on the ground
    const cadence = (1.0 + 0.55 * Math.min(v, 1.6)) * (1 - run) + (2.6 + 0.1 * v) * run;   // steps per second
    const fq = Math.max(0.25, cadence / 2);                       // strides per second
    if (v > 0.03) p.phase = (p.phase + fq * dt) % 1;
    else p.phase += (Math.round(p.phase * 2) / 2 - p.phase) * Math.min(1, dt * 3);   // settle feet together
    const S = v * beta / fq;                                      // distance the body covers while a foot is planted
    const lift = (0.06 + 0.12 * run) * H;

    const base = new THREE.Vector3(p.x, 0, p.z);
    f.g = groundY(p.x, p.z);
    // feet (open-bone walkFeet: linear stance, eased swing, heel strike / toe off)
    // A planted foot is pinned to the ground where it landed until it lifts (zero sliding,
    // even when speeding up, slowing down or turning); a swinging foot travels on an eased
    // arc from where it lifted to where it will land: under the body half a stride ahead.
    const feet = [];
    if (!p.feet) p.feet = {};
    for (const [s, off, sideSign] of [["L", 0, -1], ["R", 0.5, 1]]) {
      const ph = (p.phase + off) % 1;
      const st = p.feet[s] || (p.feet[s] = { planted: true, at: null, from: null });
      const home = base.clone().addScaledVector(side, sideSign * L.hip * 1.05);
      let pos, pitch = 0;
      if (ph < beta || v < 0.03) {
        if (!st.planted || !st.at) {
          st.planted = true;
          // landing: where the swing was heading (or, stopping mid-step, right where the foot is)
          st.at = st.cur && ph >= beta ? new THREE.Vector3(st.cur.x, 0, st.cur.z)
                : st.land ? st.land.clone() : home.clone().addScaledVector(fwd, S / 2 - (ph / beta) * S);
        }
        pos = st.at.clone();
        if (v >= 0.03) pitch = ph < 0.08 ? (1 - ph / 0.08) * 0.25 : ph > beta - 0.12 ? -((ph - beta + 0.12) / 0.12) * 0.45 : 0;
      } else {
        const q = (ph - beta) / (1 - beta);
        if (st.planted) { st.planted = false; st.from = (st.at || home).clone(); }
        const tLeft = (1 - ph) / fq;                                // until this foot lands
        st.land = home.clone().addScaledVector(fwd, v * tLeft + S / 2);
        const e = smooth(q);
        pos = st.from.clone().lerp(st.land, e);
        pos.y = lift * Math.sin(Math.PI * q) * Math.min(1, v / 0.6);
        st.cur = pos.clone();
        pitch = -0.45 * (1 - q) + 0.25 * q;
      }
      // a foot can't be left further behind than the leg reaches: it takes a step
      // (rare: a sudden speed-up) keep it within reach by dragging it the least possible amount
      if (st.planted) {
        const reach = (L.thigh + L.shin) * 0.85, hx = st.at.x - home.x, hz = st.at.z - home.z, d = Math.hypot(hx, hz);
        if (d > reach) { st.at.x = home.x + hx * reach / d; st.at.z = home.z + hz * reach / d; pos = st.at.clone(); }
      }
      const g = groundY(pos.x, pos.z);
      pos.y = g + L.ankle + (st.planted ? 0 : pos.y);
      feet.push({ s, pos, pitch, sideSign });
    }
    // hips: inverted-pendulum bob (walk: high mid-stance; run: high in flight), and low enough for IK
    const leg = L.thigh + L.shin;
    const gAvg = (feet[0].pos.y + feet[1].pos.y) / 2 - L.ankle;
    const bobPhase = run > 0.5 ? (beta + 0.5) / 2 : beta / 2;
    const bob = (0.012 + 0.025 * run) * H * Math.cos(4 * Math.PI * (p.phase - bobPhase)) * Math.min(1, v / 0.8);
    // idle: breathing and slow weight shift (idle-web-animation's layered motions)
    p.breath += dt;
    const idle = Math.max(0, 1 - v / 0.3);
    const sway = idle * 0.012 * H * Math.sin(p.breath * 0.55);
    let hipY = gAvg + L.ankle + leg * (0.965 - 0.07 * run) + bob;
    const hip = base.clone().addScaledVector(side, sway); hip.y = hipY;
    for (const ft of feet) {
      const hp = hip.clone().addScaledVector(side, ft.sideSign * L.hip);
      const dh = Math.hypot(ft.pos.x - hp.x, ft.pos.z - hp.z);
      const maxY = ft.pos.y + Math.sqrt(Math.max(0, (leg * 0.998) ** 2 - dh * dh));
      if (hip.y > maxY) hip.y = maxY;
    }
    // torso: lean into speed and acceleration, counter-twist the shoulders
    const lean = 0.05 + 0.16 * run + Math.max(-0.08, Math.min(0.12, p.acc * 0.04));
    const twist = (0.1 + 0.08 * run) * Math.sin(2 * Math.PI * p.phase) * Math.min(1, v / 0.8);
    const spineDir = up.clone().multiplyScalar(Math.cos(lean)).addScaledVector(fwd, Math.sin(lean)).normalize();
    const breathe = 1 + idle * 0.012 * Math.sin(p.breath * 1.6);
    const neck = hip.clone().addScaledVector(spineDir, L.torso * breathe);
    const head = neck.clone().addScaledVector(spineDir, L.neck + L.head * 0.8);
    // waiting at the kerb: glance toward the traffic now and then
    const look = p.waiting > 0.5 ? Math.sin(p.breath * 0.7) * 0.06 * H : 0;
    head.addScaledVector(side, look * 0.3);
    const shoulderAxis = side.clone().applyAxisAngle(up, twist);
    const torsoMid = hip.clone().lerp(neck, 0.5);
    const tq = new THREE.Quaternion().setFromUnitVectors(up, spineDir);
    tq.premultiply(new THREE.Quaternion().setFromAxisAngle(spineDir, Math.atan2(fwd.x, fwd.z) + twist * 0.5));
    f._place("torso", torsoMid, tq);
    f._seg("neck", neck, neck.clone().addScaledVector(spineDir, L.neck));
    f._place("head", head, tq);
    if (f.hood) f._place("hood", head.clone().addScaledVector(fwd, -0.01 * H), tq);

    // legs (two-bone IK, knees bend forward)
    for (const ft of feet) {
      const hp = hip.clone().addScaledVector(side, ft.sideSign * L.hip);
      const { joint: knee, end: ankle } = ik(hp, ft.pos, L.thigh, L.shin, fwd.clone().add(up.clone().multiplyScalar(0.1)));
      f._seg("thigh" + ft.s, hp, knee);
      f._seg("shin" + ft.s, knee, ankle);
      const fq2 = new THREE.Quaternion().setFromAxisAngle(up, Math.atan2(fwd.x, fwd.z));
      fq2.multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), ft.pitch));
      f._place("foot" + ft.s, ankle.clone().add(new THREE.Vector3(0, -L.ankle * 0.55, 0)), fq2);
    }
    // arms: swing opposite to the legs; bent elbows when running
    const swingA = (0.32 + 0.5 * run) * Math.min(1, v / 0.9);
    for (const [s, sideSign, off] of [["L", -1, 0.5], ["R", 1, 0]]) {
      const sh = neck.clone().addScaledVector(spineDir, -0.035 * H).addScaledVector(shoulderAxis, sideSign * L.shoulder);
      const holding = f.umbrella && s === "R";
      let ang = holding ? 0.55 : Math.sin(2 * Math.PI * (p.phase + off)) * swingA;
      const elbowBend = holding ? 1.7 : 0.2 + 1.25 * run + 0.15 * Math.max(0, Math.sin(2 * Math.PI * (p.phase + off)));
      const down = up.clone().negate();
      const upperDir = down.clone().applyAxisAngle(side, -ang).addScaledVector(side, sideSign * 0.08).normalize();
      const elbow = sh.clone().addScaledVector(upperDir, L.upper);
      const foreDir = down.clone().applyAxisAngle(side, -(ang + elbowBend)).normalize();
      const hand = elbow.clone().addScaledVector(foreDir, L.fore);
      f._seg("upper" + s, sh, elbow);
      f._seg("fore" + s, elbow, hand);
      if (holding) {
        // umbrella: held up, tilted into the walk; it lags and bounces with each step (spring)
        const kick = -p.acc * 1.2 + bob * 40;
        const tilt = spring(f.spr.umb, -0.12 - 0.05 * v, kick, dt, 30, 4.5);
        const roll = spring(f.spr.umbS, 0, Math.sin(2 * Math.PI * p.phase) * v * 1.5, dt, 25, 4);
        const q = new THREE.Quaternion().setFromAxisAngle(side, tilt).multiply(new THREE.Quaternion().setFromAxisAngle(fwd, roll));
        const poleUp = up.clone().applyQuaternion(q);
        f._place("pole", hand, q);
        f._place("canopy", hand.clone().addScaledVector(poleUp, 0.85).addScaledVector(side, -sideSign * 0.0), q);
      }
    }
    // coat hem: hangs from the waist, lags behind the legs and flares with speed
    if (f.coat) {
      const kick = -p.acc * 2 + Math.sin(4 * Math.PI * p.phase) * v * 2.5;
      const sw = spring(f.spr.coat, -0.08 * v, kick, dt, 45, 6);
      const waist = hip.clone().addScaledVector(spineDir, 0.06 * H);
      const q = new THREE.Quaternion().setFromAxisAngle(side, -sw).multiply(new THREE.Quaternion().setFromAxisAngle(up, Math.atan2(fwd.x, fwd.z)));
      f._place("coat", waist, q);
    }
  }

  // strongest light on this person: a lamp overhead, or a car's beams
  _keyLight(p) {
    let best = { I: 0 };
    for (const L of LAMPS) {
      const d2 = (p.x - L.x) ** 2 + (p.z - L.z) ** 2;
      const I = L.k / (1 + d2 / 7);
      if (I > best.I) best = { I, x: L.x, y: ROAD_Y + LAMP_H, z: L.z, lamp: true };
    }
    for (const v of this.events.vehicles) {
      if (!v.pos) continue;
      const hx = v.pos.x + v.dir.x * 1.9, hz = v.pos.y + v.dir.y * 1.9;
      const rx = p.x - hx, rz = p.z - hz, d = Math.hypot(rx, rz) || 1;
      if (d > 30) continue;
      const cone = (v.dir.x * rx + v.dir.y * rz) / d;
      if (cone < 0.82) continue;
      const I = (0.7 + 0.8 * (v.beam ?? 1)) * ((cone - 0.82) / 0.18) / (1 + (d * d) / 60) * 1.6;
      // headlights are low: lift the virtual source so the whole body projects onto the ground
      if (I > best.I) best = { I, x: hx, y: p.f.g + 2.7, z: hz, lamp: false };
    }
    return best;
  }

  _shadow(p) {
    const f = p.f, K = this._keyLight(p);
    p.key = K;
    f.smat.opacity = Math.min(K.lamp ? 0.65 : 0.5, K.I * 0.95);
    // paving slabs barely mirror; wet asphalt does, faintly
    f.rmat.opacity = f.g > ROAD_Y + 0.05 ? 0.07 : 0.2;
    f.shadow.visible = f.smat.opacity > 0.02;
    if (!f.shadow.visible) return;
    // planar projection of every part onto the ground from the light (point light)
    const g = f.g + 0.012, lx = K.x, ly = K.y, lz = K.z, dot = ly - g;
    const S = (this._S = this._S || new THREE.Matrix4());
    S.set(dot, -lx, 0, lx * g,
          0, dot - ly, 0, ly * g,
          0, -lz, dot, lz * g,
          0, -1, 0, dot + g);
    for (const [m, , sh] of Object.values(f.parts)) {
      m.updateMatrix();
      sh.matrix.multiplyMatrices(S, m.matrix);
      sh.matrixWorldNeedsUpdate = true;
    }
  }

  // light on the side facing you: only from cars whose beams come from your side
  _light(p) {
    const cam = this.events.camera.position;
    let L = 0;
    const tx = p.x - cam.x, tz = p.z - cam.z, tl = Math.hypot(tx, tz) || 1;
    for (const v of this.events.vehicles) {
      if (!v.pos) continue;
      const rx = p.x - v.pos.x, rz = p.z - v.pos.y, d = Math.hypot(rx, rz) || 1;
      if (d > 32) continue;
      const cone = (v.dir.x * rx + v.dir.y * rz) / d;           // inside the beam?
      if (cone < 0.8) continue;
      const facing = (rx * tx + rz * tz) / (d * tl);           // light and your eye on the same side
      if (facing <= 0) continue;
      const beam = 0.6 + 0.6 * (v.beam ?? 1);
      L += beam * ((cone - 0.8) / 0.2) * facing / (1 + (d * d) / 70);
    }
    // street lamps overhead catch heads, shoulders and umbrella tops
    for (const lp of LAMPS) L += 0.35 * lp.k / (1 + ((p.x - lp.x) ** 2 + (p.z - lp.z) ** 2) / 5);
    L += 0.03;
    p.f.mat.color.copy(BASE).lerp(LIT, Math.min(0.16, L * 0.1));   // a touch of light, still a silhouette
  }
}
