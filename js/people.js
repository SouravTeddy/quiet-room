// People outside the window, seen as silhouettes.
//
// Motion (unchanged from the first version): procedural gait after open-bone's walk keys
// (planted feet pinned to the ground, eased swing arcs, heel strike / toe off, hip bob,
// two-bone IK knees), counter-swinging arms, lean into speed, idle breathing (after
// idle-web-animation), coat hems and umbrellas on damped springs (after rigby2d).
//
// Look: what makes a silhouette read as a real person is its outline: proportions,
// limbs that taper (thigh -> knee -> calf -> ankle), sloped shoulders, a neck, a head
// with a jaw, hair, and above all clothing: coats, hoods, hats, umbrellas, bags. So each
// body part is a turned profile (not a capsule), bodies differ (build, height, sex), and
// every person gets their own outfit. They are near-black, and lit only by what really
// lights them at night: car headlights. A beam from your side lights the side facing you;
// a beam from behind them outlines them with a bright rim (the classic headlight silhouette).
import * as THREE from "three";

const ROAD_Y = -2.6;
export const groundY = () => ROAD_Y;
const LIGHT_Y = ROAD_Y + 0.65;

const rnd = () => Math.random();
const rand = (a, b) => a + rnd() * (b - a);
const pick = (a) => a[(rnd() * a.length) | 0];
const smooth = (t) => t * t * (3 - 2 * t);

// ---- one smooth body ---------------------------------------------------------------------
// Each person is drawn as ONE surface: a signed-distance body ray-marched inside a box that
// follows them. Limbs are tapered round cones, the trunk and head are ellipsoids, and every
// piece melts into its neighbours with a smooth minimum, so joints, shoulders and hips flow
// like a real body instead of meeting like mannequin parts. Clothing is part of the same
// surface: a coat is a flared cone the legs blend into, a hood swells the head, long hair
// falls down the back. The hit point writes depth, so they hide the lights behind them.
const MAXP = 30;
const BODY_VERT = /* glsl */`
out vec3 vW;
void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;
const BODY_FRAG = /* glsl */`
precision highp float;
in vec3 vW;
out vec4 outColor;
uniform vec4 pa[${MAXP}]; uniform vec4 pb[${MAXP}]; uniform vec4 pq[${MAXP}]; uniform vec2 pt[${MAXP}];
uniform int count;
uniform vec3 camPos; uniform vec3 base;
uniform vec4 lp[4]; uniform vec3 ld[4]; uniform vec3 lc[4];
uniform float mirror, ground, stretch, alpha;
uniform mat4 vp; uniform float pixel;

vec3 qinv(vec4 q, vec3 v) { vec3 u = -q.xyz; vec3 t = 2.0 * cross(u, v); return v + q.w * t + cross(u, t); }
float smin(float a, float b, float k) { if (k <= 0.0) return min(a, b); float h = max(k - abs(a - b), 0.0) / k; return min(a, b) - h * h * k * 0.25; }
float sdEll(vec3 p, vec3 r) { float k0 = length(p / r); float k1 = length(p / (r * r)); return k0 * (k0 - 1.0) / max(k1, 1e-5); }
float sdRC(vec3 p, vec3 a, vec3 b, float r1, float r2) {
  vec3 ba = b - a; float l2 = dot(ba, ba); float rr = r1 - r2; float a2 = l2 - rr * rr; float il2 = 1.0 / l2;
  vec3 q = p - a; float y = dot(q, ba); float z = y - l2;
  vec3 xv = q * l2 - ba * y; float x2 = dot(xv, xv); float y2 = y * y * l2; float z2 = z * z * l2;
  float k = sign(rr) * rr * rr * x2;
  if (sign(z) * a2 * z2 > k) return sqrt(x2 + z2) * il2 - r2;
  if (sign(y) * a2 * y2 < k) return sqrt(x2 + y2) * il2 - r1;
  return (sqrt(x2 * a2 * il2) + y * rr) * il2 - r1;
}
float prim(int i, vec3 p) {
  float t = pt[i].x;
  if (t < 0.5) return sdRC(p, pa[i].xyz, pb[i].xyz, pa[i].w, pb[i].w);                 // limb
  vec3 l = qinv(pq[i], p - pa[i].xyz);
  if (t < 1.5) return sdEll(l, pb[i].xyz);                                             // ellipsoid
  if (t < 2.5) {                                                                       // umbrella dome (thin shell, top half)
    float d = abs(sdEll(l, pb[i].xyz)) - 0.006;
    return max(d, -l.y);
  }
  // flared cone hanging down (coat / skirt), shallower front-to-back
  float sq = pb[i].z; vec3 m = vec3(l.x, l.y, l.z / sq);
  return sdRC(m, vec3(0.0), vec3(0.0, -pb[i].x, 0.0), pa[i].w, pb[i].y) * sq;
}
float body(vec3 p) {
  float d = 1e5;
  for (int i = 0; i < ${MAXP}; i++) { if (i >= count) break; d = smin(d, prim(i, p), pt[i].y); }
  return d;
}
vec3 toBody(vec3 p) { return mirror > 0.5 ? vec3(p.x, ground + (ground - p.y) / stretch, p.z) : p; }
void main() {
  vec3 ro = camPos, rd = normalize(vW - camPos);
  float t = length(vW - camPos), tEnd = t + 4.5;
  float step = mirror > 0.5 ? 0.6 : 0.95;
  bool hit = false; vec3 p;
  float dmin = 1e5; vec3 pm = ro;                          // closest the ray came to the body
  for (int i = 0; i < 90; i++) {
    p = ro + rd * t;
    float d = body(toBody(p));
    float px = t * pixel;                                   // one screen pixel at this distance
    if (d / px < dmin) { dmin = d / px; pm = p; }
    if (d < 0.0006 * t + 0.0008) { hit = true; break; }
    t += max(d * step, 0.0015);
    if (t > tEnd) break;
  }
  if (mirror > 0.5) { if (!hit || p.y > ground) discard; outColor = vec4(base * 0.6, alpha); return; }
  if (!hit) {
    // outside the body: a feathered edge (a soft, out-of-focus outline) and, when a light is
    // behind them, a glow spilling around them through the wet air
    float halo = 0.0; vec3 hc = vec3(0.0);
    for (int i = 0; i < 4; i++) {
      vec3 Lv = lp[i].xyz - pm; float d = length(Lv); vec3 L = Lv / max(d, 1e-3);
      float cone = smoothstep(0.72, 0.95, dot(-L, normalize(ld[i])));
      float a = lp[i].w * cone / (1.0 + d * d / 45.0) * smoothstep(0.1, 0.9, dot(L, rd));
      halo += a; hc += lc[i] * a;
    }
    float aBody = clamp(1.0 - dmin / 5.0, 0.0, 1.0); aBody *= aBody;
    float aHalo = clamp(halo * 0.3, 0.0, 0.5) * exp(-dmin / 9.0) * smoothstep(22.0, 12.0, dmin);
    float a = aBody + aHalo;
    if (a < 0.01) discard;
    vec3 c = (base * aBody + (hc / max(halo, 1e-4)) * aHalo) / a;
    outColor = vec4(c, min(a, 1.0));
    return;
  }
  vec4 clip = vp * vec4(p, 1.0);
  gl_FragDepth = (clip.z / clip.w) * 0.5 + 0.5;
  // normal from the distance field
  vec2 e = vec2(0.004, -0.004);
  vec3 N = normalize(e.xyy * body(p + e.xyy) + e.yyx * body(p + e.yyx) + e.yxy * body(p + e.yxy) + e.xxx * body(p + e.xxx));
  vec3 V = -rd;
  float fabric = 1.0;
  for (int i = 0; i < ${MAXP}; i++) { if (i >= count) break; if (pt[i].x > 1.5 && pt[i].x < 2.5 && prim(i, p) < 0.01) fabric = 0.18; }
  vec3 col = base + vec3(0.010, 0.013, 0.022) * max(N.y, 0.0);
  for (int i = 0; i < 4; i++) {
    vec3 Lv = lp[i].xyz - p; float d = length(Lv); vec3 L = Lv / max(d, 1e-3);
    float cone = smoothstep(0.72, 0.95, dot(-L, normalize(ld[i])));
    float att = lp[i].w * cone / (1.0 + d * d / 45.0);
    float diff = max(dot(N, L), 0.0);
    float edge = smoothstep(0.4, 1.0, 1.0 - clamp(dot(N, V), 0.0, 1.0));
    float behind = smoothstep(0.2, 0.85, dot(L, -V));
    col += lc[i] * att * fabric * (diff * 0.16 * (1.0 - behind) + edge * behind * 0.6);
  }
  // a faint cool sheen from the city sky on the outline, so they never vanish completely
  col += vec3(0.035, 0.045, 0.07) * pow(1.0 - clamp(dot(N, V), 0.0, 1.0), 2.0);
  outColor = vec4(col, 1.0);
}`;

class Figure {
  constructor(world, o) {
    const child = (this.child = !!o.child);
    const fem = o.fem ?? rnd() < 0.5;
    this.fem = fem;
    this.H = o.height ?? (child ? rand(1.0, 1.3) : fem ? rand(1.58, 1.72) : rand(1.72, 1.88));
    const H = this.H;
    const build = (this.build = o.build ?? (child ? 0.95 : rand(0.95, 1.1)));
    this.L = {
      thigh: 0.245 * H, shin: 0.25 * H, ankle: 0.04 * H, torso: 0.3 * H, neck: 0.07 * H,
      head: (child ? 0.064 : 0.05) * H, shoulder: (child ? 0.1 : fem ? 0.1 : 0.12) * H * Math.sqrt(build), hip: (fem ? 0.056 : 0.052) * H,
      upper: 0.17 * H, fore: 0.155 * H,
    };
    // outfit
    // only what reads in a silhouette: a coat or a dress, an umbrella, a bag, long hair or a hood
    this.coat = o.coat ?? (!child && rnd() < (fem ? 0.4 : 0.5));
    this.skirt = !this.coat && fem && !child && (o.skirt ?? rnd() < 0.45);
    this.umbrella = o.umbrella ?? rnd() < (child ? 0.2 : 0.45);
    this.hood = !this.umbrella && (o.hood ?? rnd() < (child ? 0.5 : 0.25));
    this.hat = null;
    this.hair = this.hood ? "short" : (o.hair ?? (fem && rnd() < 0.6 ? "long" : "short"));
    this.backpack = o.backpack ?? (child ? rnd() < 0.5 : !this.coat && rnd() < 0.2);
    this.bag = !this.backpack && !child && (o.bag ?? rnd() < 0.35);
    this.coatLen = rand(0.26, 0.33) * H; this.skirtLen = rand(0.16, 0.24) * H;
    this.canopyR = rand(0.48, 0.58);

    const uniforms = () => ({
      pa: { value: Array.from({ length: MAXP }, () => new THREE.Vector4()) },
      pb: { value: Array.from({ length: MAXP }, () => new THREE.Vector4()) },
      pq: { value: Array.from({ length: MAXP }, () => new THREE.Vector4(0, 0, 0, 1)) },
      pt: { value: Array.from({ length: MAXP }, () => new THREE.Vector2()) },
      count: { value: 0 },
      camPos: { value: new THREE.Vector3() }, base: { value: new THREE.Color(0.006, 0.007, 0.011) },
      lp: { value: [0, 1, 2, 3].map(() => new THREE.Vector4(0, 0, 0, 0)) },
      ld: { value: [0, 1, 2, 3].map(() => new THREE.Vector3(0, 0, 1)) },
      lc: { value: [0, 1, 2, 3].map(() => new THREE.Vector3(1, 0.95, 0.85)) },
      mirror: { value: 0 }, ground: { value: ROAD_Y }, stretch: { value: 1.35 }, alpha: { value: 0.22 },
      vp: { value: new THREE.Matrix4() }, pixel: { value: 0.0013 },
    });
    this.mat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: BODY_VERT, fragmentShader: BODY_FRAG, uniforms: uniforms(), side: THREE.FrontSide, transparent: true });
    const ru = uniforms(); ru.mirror.value = 1;
    this.rmat = new THREE.ShaderMaterial({ glslVersion: THREE.GLSL3, vertexShader: BODY_VERT, fragmentShader: BODY_FRAG, uniforms: ru, transparent: true, depthWrite: false });
    // the reflection shares the body's primitives
    for (const k of ["pa", "pb", "pq", "pt", "count", "camPos", "base"]) this.rmat.uniforms[k] = this.mat.uniforms[k];
    const box = new THREE.BoxGeometry(1, 1, 1);
    this.box = new THREE.Mesh(box, this.mat);
    this.rbox = new THREE.Mesh(box, this.rmat);
    this.box.frustumCulled = this.rbox.frustumCulled = false;
    world.add(this.box, this.rbox);
    this.parts = {};                 // names in use (for the pose code's checks)
    this.spr = { coat: { o: 0, v: 0 }, umb: { o: 0, v: 0 }, umbS: { o: 0, v: 0 }, hair: { o: 0, v: 0 }, pack: { o: 0, v: 0 } };
    this.feetAt = {};
    this._q = new THREE.Quaternion(); this._v = new THREE.Vector3();
    this.begin();
  }

  // ---- primitives, rebuilt every frame by the pose code ----
  begin() { this.n = 0; this.min = new THREE.Vector3(1e9, 1e9, 1e9); this.max = new THREE.Vector3(-1e9, -1e9, -1e9); }
  _grow(p, r) { this.min.min(this._v.set(p.x - r, p.y - r, p.z - r)); this.max.max(this._v.set(p.x + r, p.y + r, p.z + r)); }
  _push(type, k, a4, b4, q) {
    if (this.n >= MAXP) return;
    const u = this.mat.uniforms, i = this.n++;
    u.pa.value[i].copy(a4); u.pb.value[i].copy(b4);
    if (q) u.pq.value[i].set(q.x, q.y, q.z, q.w); else u.pq.value[i].set(0, 0, 0, 1);
    u.pt.value[i].set(type, k);
  }
  limb(a, b, r1, r2, k) {
    const H = this.H;
    this._push(0, k * H, new THREE.Vector4(a.x, a.y, a.z, r1 * H), new THREE.Vector4(b.x, b.y, b.z, r2 * H));
    this._grow(a, r1 * H); this._grow(b, r2 * H);
  }
  ell(c, q, rx, ry, rz, k, off) {
    const H = this.H, p = c.clone(); if (off) p.add(off.clone().applyQuaternion(q));
    this._push(1, k * H, new THREE.Vector4(p.x, p.y, p.z, 0), new THREE.Vector4(rx * H, ry * H, rz * H, 0), q);
    this._grow(p, Math.max(rx, ry, rz) * H);
  }
  dome(c, q, R, h) {
    this._push(2, 0, new THREE.Vector4(c.x, c.y, c.z, 0), new THREE.Vector4(R, h, R, 0), q);
    this._grow(c, R + 0.02); this._grow(c.clone().add(new THREE.Vector3(0, h, 0).applyQuaternion(q)), R);
  }
  hang(c, q, len, r1, r2, squash, k) {
    const H = this.H;
    this._push(3, k * H, new THREE.Vector4(c.x, c.y, c.z, r1 * H), new THREE.Vector4(len, r2 * H, squash, 0), q);
    this._grow(c, r2 * H); this._grow(c.clone().add(new THREE.Vector3(0, -len, 0).applyQuaternion(q)), r2 * H + 0.02);
  }
  // fit the boxes around the body (and its reflection below the ground) for this frame
  end(camera) {
    const u = this.mat.uniforms;
    u.count.value = this.n;
    // room around the body for the soft edge and the glow (~24 pixels at their distance)
    const cx = (this.min.x + this.max.x) / 2, cz = (this.min.z + this.max.z) / 2;
    const dist = Math.hypot(cx - camera.position.x, cz - camera.position.z);
    const pad = Math.max(0.05, dist * 2 * Math.tan((camera.fov * Math.PI) / 360) / Math.max(200, innerHeight) * 26);
    const mn = this.min.clone().addScalar(-pad), mx = this.max.clone().addScalar(pad);
    this.box.position.copy(mn).add(mx).multiplyScalar(0.5);
    this.box.scale.copy(mx).sub(mn);
    // reflection: mirrored about the ground, stretched downward
    const g = this.g, st = 1.35;
    const rTop = g, rBot = g - (mx.y - g) * st;
    this.rbox.position.set(this.box.position.x, (rTop + rBot) / 2, this.box.position.z);
    this.rbox.scale.set(this.box.scale.x, Math.max(0.01, rTop - rBot), this.box.scale.z);
    this.rmat.uniforms.ground.value = g;
    camera.updateMatrixWorld();
    u.vp.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    u.camPos.value.copy(camera.position);
    u.pixel.value = 2 * Math.tan((camera.fov * Math.PI) / 360) / Math.max(200, innerHeight);
  }

  // ---- the pose code talks to the figure through these two ----
  // a limb along the bone a -> b
  _seg(name, a, b) {
    const H = this.H, bk = this.build;
    if (name.startsWith("thigh")) this.limb(a, b, 0.064 * bk, 0.041 * bk, 0.03);
    else if (name.startsWith("shin")) {
      const calf = a.clone().lerp(b, 0.3);
      this.limb(a, calf, 0.041 * bk, 0.043 * bk, 0.015);
      this.limb(calf, b, 0.043 * bk, this.skirt ? 0.019 : 0.023, 0.02);
    } else if (name.startsWith("upper")) this.limb(a, b, 0.031 * bk, 0.025 * bk, 0.014);
    else if (name.startsWith("fore")) this.limb(a, b, 0.025 * bk, 0.017 * bk, 0.01);
    else if (name.startsWith("hand")) this.limb(a, a.clone().lerp(b, 0.85), 0.019, 0.013, 0.01);
    else if (name === "neck") this.limb(a, b, 0.032, 0.029, 0.03);
    else if (name === "pole") this.limb(a, b, 0.004, 0.004, 0);
  }
  // a shaped piece at pos, turned by quat (local +z = the way they face)
  _place(name, pos, quat, offset) {
    const V3 = (x, y, z) => new THREE.Vector3(x * this.H, y * this.H, z * this.H);
    const bk = this.build, f = this.fem, H = this.H;
    switch (name) {
      case "torso": {
        // pelvis and ribcage, melted together: wide and shallow
        this.ell(pos, quat, (f ? 0.1 : 0.088) * bk, 0.078, 0.068 * bk, 0.04, V3(0, -0.095, 0));
        this.ell(pos, quat, (f ? 0.09 : 0.104) * bk, 0.1, (f ? 0.064 : 0.068) * bk, 0.05, V3(0, 0.05, 0));
        if (this.backpack) this.ell(pos, quat, 0.095, 0.125, 0.05, 0.012, V3(0, 0.04, -0.105 * bk));
        // a bag on a shoulder strap, hanging at the hip
        if (this.bag) this.ell(pos, quat, 0.03, 0.075, 0.085, 0.01, V3(-0.125 * bk, -0.15, 0.0));
        break;
      }
      case "shL": case "shR": this.ell(pos, quat, 0.032 * bk, 0.028, 0.032 * bk, 0.028); break;
      case "head": {
        const hs = this.child ? 1.28 : 1;
        this.ell(pos, quat, 0.045 * hs, 0.058 * hs, 0.053 * hs, 0.025);
        this._headwear(pos, quat, V3);
        break;
      }
      case "footL": case "footR": {
        const heel = pos.clone().add(V3(0, 0, -0.025).applyQuaternion(quat)), toe = pos.clone().add(V3(0, -0.008, f && this.skirt ? 0.095 : 0.11).applyQuaternion(quat));
        this.limb(heel, toe, 0.031, 0.025, 0.02);
        this.feetAt[name] = pos.clone();
        break;
      }
      case "coat": {
        if (this.coat) this.hang(pos, quat, this.coatLen, 0.098 * bk, 0.128 * bk, 0.62, 0.03);
        else if (this.skirt) this.hang(pos, quat, this.skirtLen, 0.092, 0.118, 0.68, 0.025);
        break;
      }
      case "canopy": {
        // the dome: its top at the tip of the pole
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(quat);
        this.dome(pos.clone().addScaledVector(up, -0.2), quat, this.canopyR, 0.2);
        break;
      }
    }
  }
  _headwear(pos, quat, V3) {
    const hair = this.hair;
    if (this.hood) {
      this.ell(pos, quat, 0.06, 0.068, 0.066, 0.02, V3(0, 0.006, -0.012));
      this.limb(pos.clone().add(V3(0, -0.02, -0.045).applyQuaternion(quat)), pos.clone().add(V3(0, -0.085, -0.06).applyQuaternion(quat)), 0.05, 0.055, 0.03);
      return;
    }
    if (this.hat === "beanie") this.ell(pos, quat, 0.047, 0.047, 0.052, 0.01, V3(0, 0.028, -0.004));
    else if (this.hat === "cap") { this.ell(pos, quat, 0.046, 0.034, 0.05, 0.01, V3(0, 0.03, 0)); this.ell(pos, quat, 0.034, 0.004, 0.035, 0.004, V3(0, 0.02, 0.055)); }
    else if (this.hat === "brim") { this.ell(pos, quat, 0.044, 0.04, 0.048, 0.006, V3(0, 0.055, 0)); this.ell(pos, quat, 0.1, 0.004, 0.1, 0.004, V3(0, 0.032, 0)); }
    if (!this.hat || this.hat === "brim") this.ell(pos, quat, 0.046, 0.057, 0.053, 0.006, V3(0, 0.006, -0.006));
    if (hair === "long") this.limb(pos.clone().add(V3(0, 0.0, -0.03).applyQuaternion(quat)), pos.clone().add(V3(0, -0.16, -0.05).applyQuaternion(quat)), 0.045, 0.035, 0.02);
    if (hair === "bob") this.ell(pos, quat, 0.052, 0.046, 0.054, 0.01, V3(0, -0.01, -0.008));
    if (hair === "bun") this.ell(pos, quat, 0.022, 0.022, 0.022, 0.006, V3(0, 0.034, -0.05));
    if (hair === "pony") this.limb(pos.clone().add(V3(0, 0.01, -0.05).applyQuaternion(quat)), pos.clone().add(V3(0, -0.085, -0.075).applyQuaternion(quat)), 0.018, 0.008, 0.008);
  }
  dispose(world) {
    world.remove(this.box, this.rbox);
    this.box.geometry.dispose(); this.mat.dispose(); this.rmat.dispose();
  }
}

function spring(s, target, kick, dt, k = 38, damp = 5.5) {
  s.v += (-(s.o - target) * k - s.v * damp + kick) * dt;
  s.o += s.v * dt;
  return s.o;
}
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

// ---- people near the window ---------------------------------------------------------------
// The window looks out over the left pavement (x ~ -4.6): people pass within a step or two of
// it, and the cars on the inbound lane light them from behind as they come toward you.
const NEAR = -4.6, FAR_SIDE = 4.6;

export class People {
  constructor(world, events) {
    this.world = world;
    this.events = events;
    this.list = [];
  }

  // waypoints: [x, z, node?]; node = { wait: seconds } — stand there that long
  spawn(kind) {
    if (kind === "walker") {
      // steps out of a doorway up the street, walks toward you and right past the window
      const z0 = rand(-12, -8);
      return this._add({ mode: "walk", path: [[-6.2, z0], [NEAR, z0 + 1.0], [NEAR + rand(-0.2, 0.3), 1], [NEAR, 26]] });
    }
    if (kind === "leaver") {
      // from right beside the window, walking away up the street, into a doorway
      const z1 = rand(-12, -8);
      return this._add({ mode: "walk", path: [[NEAR, 16], [NEAR + rand(-0.2, 0.3), 2], [NEAR, z1 + 1], [-6.2, z1]] });
    }
    if (kind === "runner") {
      return this._add({ mode: "run", umbrella: false, coat: false, skirt: false, hat: rnd() < 0.5 ? "cap" : null, path: [[NEAR + 0.3, 24], [NEAR + 0.3, -26]] });
    }
    if (kind === "waiter") {
      // walks up and waits just outside the window under an umbrella, then goes back the way they came
      const z0 = rand(-12, -9), zw = rand(0.5, 2.5);
      return this._add({ mode: "walk", umbrella: true, path: [[-6.2, z0], [NEAR, z0 + 1], [NEAR + 0.2, zw], [NEAR + 0.25, zw + 0.3, { wait: rand(10, 18) }], [NEAR, z0 + 1], [-6.2, z0]] });
    }
    if (kind === "pair") {
      // two people walking together toward the window
      const z0 = rand(-12, -9), fem = rnd() < 0.5;
      const a = this._add({ mode: "walk", fem, path: [[-6.2, z0], [NEAR - 0.35, z0 + 1], [NEAR - 0.35, 26]] });
      const b = this._add({ mode: "walk", fem: !fem, umbrella: a.f.umbrella ? false : undefined, path: [[-6.2, z0 - 0.7], [NEAR + 0.35, z0 + 0.4], [NEAR + 0.35, 26]] });
      b.vWalk = a.vWalk; return a;
    }
    if (kind === "family") {
      // a parent and a child walking slowly toward the window, the child on the inside
      const z0 = rand(-12, -9);
      const a = this._add({ mode: "walk", umbrella: rnd() < 0.6, path: [[-6.2, z0], [NEAR - 0.3, z0 + 1], [NEAR - 0.3, 26]] });
      const b = this._add({ mode: "walk", child: true, umbrella: false, path: [[-6.2, z0 - 0.6], [NEAR + 0.3, z0 + 0.5], [NEAR + 0.3, 26]] });
      a.vWalk = b.vWalk = Math.min(a.vWalk, 0.9); return a;
    }
    if (kind === "across") {
      // on the far pavement, walking past opposite the window
      return this._add({ mode: "walk", path: [[FAR_SIDE, -14], [FAR_SIDE, 26]] });
    }
  }

  _add(o) {
    const f = new Figure(this.world, o);
    const [x, z] = o.path[0];
    const p = {
      f, path: o.path, i: 1, x, z, v: 0, mode: o.mode, phase: rnd(), t: 0,
      vWalk: rand(0.95, 1.2) * Math.sqrt(f.H / 1.75), vRun: rand(2.8, 3.4),
      heading: Math.atan2(o.path[1][0] - x, o.path[1][1] - z), turnRate: 0, acc: 0,
      waiting: 0, done: false, breath: rnd() * 10, look: 0,
    };
    p.runNow = o.mode === "run";
    this.list.push(p);
    return p;
  }

  // a "wait" node: stand there for that long
  _mayCross(p, node) { return p.waiting >= (node.wait || 0); }

  update(dt, now) {
    const keep = [];
    for (const p of this.list) {
      this._move(p, dt, now);
      this._pose(p, dt, now);
      this._light(p);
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
    f.begin();
    const fwd = new THREE.Vector3(Math.sin(p.heading), 0, Math.cos(p.heading));
    const side = new THREE.Vector3(fwd.z, 0, -fwd.x);
    const up = new THREE.Vector3(0, 1, 0);
    const v = p.v;
    // how much of a run this is (blends walk -> run gait)
    const run = Math.min(1, Math.max(0, (v - 2.0) / 1.2));
    const beta = 0.62 - 0.26 * run;                               // share of the cycle a foot is on the ground
    const cadence = (1.55 + 0.3 * Math.min(v, 1.6)) * Math.sqrt(1.75 / H) * (1 - run) + (2.6 + 0.1 * v) * run;   // steps per second (short steps, no lunging)
    const fq = Math.max(0.25, cadence / 2);                       // strides per second
    if (v > 0.03) p.phase = (p.phase + fq * dt) % 1;
    else p.phase += (Math.round(p.phase * 2) / 2 - p.phase) * Math.min(1, dt * 3);   // settle feet together
    const S = v * beta / fq;                                      // distance the body covers while a foot is planted
    const lift = (0.032 + 0.1 * run) * H;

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
    // the ground under them (not the lifted foot: that made the whole body hop with every step)
    const gAvg = f.g;
    const bobPhase = run > 0.5 ? (beta + 0.5) / 2 : beta / 2;
    const bob = (0.0 + 0.026 * run) * H * Math.cos(4 * Math.PI * (p.phase - bobPhase)) * Math.min(1, v / 0.8);
    // idle: breathing and slow weight shift (idle-web-animation's layered motions)
    p.breath += dt;
    const idle = Math.max(0, 1 - v / 0.3);
    const sway = idle * 0.012 * H * Math.sin(p.breath * 0.55);
    let hipY = gAvg + L.ankle + leg * (0.925 - 0.05 * run) + bob;
    const hip = base.clone().addScaledVector(side, sway); hip.y = hipY;
    for (const ft of feet) {
      const hp = hip.clone().addScaledVector(side, ft.sideSign * L.hip);
      const dh = Math.hypot(ft.pos.x - hp.x, ft.pos.z - hp.z);
      const maxY = ft.pos.y + Math.sqrt(Math.max(0, (leg * 0.998) ** 2 - dh * dh));
      if (hip.y > maxY) hip.y = maxY;
    }
    p.hipY = hip.y;
    // torso: lean into speed and acceleration, counter-twist the shoulders
    const lean = 0.035 + 0.14 * run + Math.max(-0.08, Math.min(0.12, p.acc * 0.04));
    const twist = (0.045 + 0.06 * run) * Math.sin(2 * Math.PI * p.phase) * Math.min(1, v / 0.8);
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
    // the rest of the head moves with it (local +z is the way they face)
    const V3 = (x, y, z) => new THREE.Vector3(x * H, y * H, z * H);
    f._place("jaw", head, tq, V3(0, -0.024, 0.01));
    f._place("nose", head, tq, V3(0, -0.003, 0.047));
    f._place("hair", head, tq); f._place("hat", head, tq); f._place("brim", head, tq);
    f._place("hairB", head, tq, f.hair === "bun" ? V3(0, 0.026, -0.05) : f.hair === "pony" ? V3(0, 0.004, -0.056) : f.hair === "bob" ? V3(0, -0.004, -0.01) : V3(0, -0.01, -0.04));
    f._place("pack", torsoMid, tq, V3(0, 0.035, -0.11));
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
    const swingA = (0.19 + 0.45 * run) * Math.min(1, v / 0.9);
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
      f._place("sh" + s, sh, tq);
      f._seg("hand" + s, hand, hand.clone().addScaledVector(foreDir, 0.1 * H));
      if (holding) {
        // umbrella: held up, tilted into the walk; it lags and bounces with each step (spring)
        const kick = -p.acc * 1.2 + bob * 40;
        const tilt = spring(f.spr.umb, -0.12 - 0.05 * v, kick, dt, 30, 4.5);
        const roll = spring(f.spr.umbS, 0, Math.sin(2 * Math.PI * p.phase) * v * 1.5, dt, 25, 4);
        const q = new THREE.Quaternion().setFromAxisAngle(side, tilt).multiply(new THREE.Quaternion().setFromAxisAngle(fwd, roll));
        const poleUp = up.clone().applyQuaternion(q);
        f._seg("pole", hand, hand.clone().addScaledVector(poleUp, 0.85));
        f._place("canopy", hand.clone().addScaledVector(poleUp, 0.85).addScaledVector(side, -sideSign * 0.0), q);
        f._place("tip", hand.clone().addScaledVector(poleUp, 0.85), q);
      }
    }
    // coat hem: hangs from the waist, lags behind the legs and flares with speed
    if (f.coat || f.skirt) {
      const kick = -p.acc * 2 + Math.sin(4 * Math.PI * p.phase) * v * 2.5;
      const sw = spring(f.spr.coat, -0.08 * v, kick, dt, 45, 6);
      const waist = hip.clone().addScaledVector(spineDir, 0.06 * H);
      const q = new THREE.Quaternion().setFromAxisAngle(side, -sw).multiply(new THREE.Quaternion().setFromAxisAngle(up, Math.atan2(fwd.x, fwd.z)));
      f._place("coat", waist, q);
    }
    f.end(this.events.camera);
  }

  // the car lights that reach this person (up to 4, strongest first)
  _light(p) {
    const u = p.f.mat.uniforms;
    u.camPos.value.copy(this.events.camera.position);
    const L = [];
    const H = p.f.H, cy = ROAD_Y + H * 0.6;
    for (const v of this.events.vehicles) {
      if (!v.pos) continue;
      const hb = v.beam ?? 1;
      // headlights (one light at the middle of the pair)
      const hx = v.pos.x + v.dir.x * 2.0, hz = v.pos.y + v.dir.y * 2.0;
      const d = Math.hypot(p.x - hx, p.z - hz);
      if (d < 40) {
        const I = (hb > 0.5 ? 2.6 : 1.6) * (0.75 + 0.25 * hb);
        L.push({ k: I / (1 + d * d / 45), x: hx, y: LIGHT_Y + (v.lift || 0), z: hz, dx: v.dir.x, dy: -0.04 - 0.05 * (1 - hb), dz: v.dir.y, c: [1.0, 0.94, 0.84], I });
      }
      // tail lights: a faint red rim from a car just ahead of them
      const tx = v.pos.x - v.dir.x * 2.0, tz = v.pos.y - v.dir.y * 2.0, dt2 = Math.hypot(p.x - tx, p.z - tz);
      if (dt2 < 12) L.push({ k: 0.5 / (1 + dt2 * dt2 / 10), x: tx, y: LIGHT_Y + 0.05, z: tz, dx: -v.dir.x, dy: 0, dz: -v.dir.y, c: [1.0, 0.08, 0.05], I: (v.braking ? 0.9 : 0.4) });
    }
    L.sort((a, b) => b.k - a.k);
    for (let i = 0; i < 4; i++) {
      const l = L[i];
      if (!l) { u.lp.value[i].w = 0; continue; }
      u.lp.value[i].set(l.x, l.y, l.z, l.I);
      u.ld.value[i].set(l.dx, l.dy, l.dz);
      u.lc.value[i].set(...l.c);
    }
  }
}
