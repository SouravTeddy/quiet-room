// The second room: northern lights over a still lake.
//
// Pipeline, every frame:
//   1. sky shader -> sharp target   stars, aurora curtains, mountains, and the lake
//                                   mirroring all of it (computed per pixel)
//   2. lanterns   -> sharp target   the sitters: warm lanterns over the water,
//                                   each with a rippling reflection
//   3. sharp -> blurred target      soft bloom
//   4. composite to screen          bloom, exposure, vignette, grain
//
// Aurora technique (our own implementation, after studying CrazyGL's
// hero-aurora-borealis and shader-effects-inc's Aurora): two curtain sheets
// marched through a short depth range; value-noise fbm stretched hard along x
// gives the vertical rays, a slow "snake" warp bends the curtains, and colour
// comes from height in the curtain (green at the base, cyan, violet at the top).
// Warm = people only. The aurora, sky and lake are all cool.
import * as THREE from "three";
import { softDot, liteAuto, FS_VERT, BLUR_FRAG, DOWN_FRAG } from "./scene.js";

const WATER_Y = -1.75;

const SKY_FRAG = /* glsl */`
uniform float time, horizon, aspect, bright, calm, steps;
uniform vec2 sway, res;
varying vec2 vUv;

float h21(vec2 p) { p = fract(p * vec2(443.897, 441.423)); p += dot(p, p.yx + 19.19); return fract((p.x + p.y) * p.x); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), u.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), u.x), u.y);
}
float fbm(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = p * 2.03 + vec2(1.7, 9.2); a *= 0.5; } return s; }
float fbm3(vec2 p) { float a = 0.5, s = 0.0; for (int i = 0; i < 3; i++) { s += a * vnoise(p); p = p * 2.07 + vec2(5.3, 1.1); a *= 0.5; } return s; }

const vec3 C_LOW  = vec3(0.10, 0.94, 0.62);
const vec3 C_MID  = vec3(0.36, 0.95, 1.00);
const vec3 C_HIGH = vec3(0.79, 0.55, 1.00);

// q.x: across the sky (aspect-scaled), q.y: height above the horizon.
vec4 aurora(vec2 q, float t, float n) {
  vec3 acc = vec3(0.0); float T = 1.0;
  float dt = 0.8 / n;
  float j = h21(gl_FragCoord.xy) * dt * 0.6;   // fixed per-pixel jitter hides step banding without sparkle
  for (int i = 0; i < 12; i++) {
    if (float(i) >= n) break;
    float z = 0.8 + float(i) * dt + j;
    for (int k = 0; k < 2; k++) {
      float fk = float(k);
      vec2 p = vec2(q.x * z + sway.x * z * 0.12 + fk * 0.37, q.y);
      float arc = 0.07 * sin(p.x * 1.1 + t * 0.07 + fk * 2.1) + 0.04 * sin(p.x * 2.3 - t * 0.05);
      float ceilY = 0.47 - fk * 0.08 + arc;
      float baseY = 0.07 + fk * 0.05 + arc * 0.6;
      if (p.y > ceilY + 0.08 || p.y < baseY - 0.05) continue;
      float snake = (fbm3(vec2(p.y * 1.5 + z * 0.6 + fk * 3.0, t * 0.25 + fk)) - 0.5) * 0.8;
      float x = p.x - snake;
      float nz = fbm(vec2(x * 16.0 + t * 0.12, p.y * 1.3 - t * 0.18 + fk * 5.0));
      float streak = pow(smoothstep(0.45, 0.95, nz), 1.6);
      float vert = smoothstep(ceilY + 0.06, ceilY - 0.10, p.y) * smoothstep(baseY - 0.03, baseY + 0.16, p.y);
      float d = streak * vert * (k == 0 ? 1.0 : 0.8);
      float h = clamp((p.y - baseY) / (ceilY - baseY), 0.0, 1.0);
      vec3 c = mix(C_LOW, C_MID, smoothstep(0.25, 0.7, h));
      c = mix(c, C_HIGH, smoothstep(0.62, 1.0, h));
      acc += c * d * dt * T * 5.0;
      T *= exp(-d * dt * 1.3);
    }
  }
  return vec4(acc, T);
}

// Sky above the horizon: gradient, airglow, stars, aurora, two mountain ranges.
vec3 sky(vec2 uv, float n, float starAmt) {
  float y = uv.y - horizon;
  vec2 q = vec2((uv.x - 0.5) * aspect, y);
  vec3 col = mix(vec3(0.030, 0.052, 0.118), vec3(0.006, 0.010, 0.034), smoothstep(0.0, 0.7, y));
  col += vec3(0.04, 0.14, 0.11) * exp(-y * 9.0) * 0.55;          // green airglow
  if (starAmt > 0.0) {
    vec2 cell = floor(uv * res / 1.7);
    float s = step(0.9972, h21(cell));
    float tw = 0.55 + 0.45 * sin(time * (0.4 + h21(cell + 3.0) * 1.6) + h21(cell + 7.0) * 6.283);
    col += vec3(0.88, 0.93, 1.0) * s * tw * smoothstep(0.02, 0.25, y) * (0.35 + 0.65 * h21(cell + 11.0)) * starAmt;
  }
  vec4 a = aurora(q, time * (1.0 - calm * 0.4), n);
  col = col * mix(1.0, a.w, 0.5) + a.rgb * (0.6 + bright * 0.28);
  // mountains: a hazy far range and a dark near one, faintly lit by the aurora
  float xm = q.x + sway.x * 0.05;
  float far = 0.035 + 0.055 * fbm3(vec2(xm * 1.3, 3.0)) + 0.012 * vnoise(vec2(xm * 9.0, 1.0));
  float near = 0.010 + 0.05 * pow(fbm3(vec2(xm * 0.75 + 4.0, 9.0)), 1.6) + 0.006 * vnoise(vec2(xm * 14.0, 2.0));
  vec3 glow = a.rgb * 0.06 + vec3(0.0, 0.012, 0.01);
  if (y < far) col = mix(col, vec3(0.028, 0.045, 0.085) + glow, 0.94);
  if (y < near) col = vec3(0.016, 0.024, 0.046) + glow * 0.5;
  return col;
}

void main() {
  vec2 uv = vUv;
  vec3 col;
  if (uv.y >= horizon) {
    col = sky(uv, steps, 1.0);
  } else {
    // the lake: a mirror of the sky, broken by slow ripples that grow toward you
    float d = horizon - uv.y;
    float w = (fbm3(vec2(uv.x * aspect * 14.0, d * 26.0 / (d + 0.06) - time * 0.3)) - 0.5) * (0.004 + d * 0.05);
    vec2 m = vec2(uv.x + w, horizon + d * 0.94 + w * 0.6);
    vec3 refl = sky(m, max(4.0, floor(steps * 0.6)), 0.6);
    float fres = mix(0.78, 0.34, smoothstep(0.0, 0.45, d));
    col = refl * fres * vec3(0.84, 0.95, 1.0) + vec3(0.004, 0.008, 0.016);
    // thin sheen lines on the water
    float sheen = pow(vnoise(vec2(uv.x * aspect * 2.5 + time * 0.02, d * 160.0 / (d + 0.08))), 8.0);
    col += vec3(0.05, 0.12, 0.11) * sheen * smoothstep(0.0, 0.05, d) * 0.6;
  }
  gl_FragColor = vec4(col, 1.0);
}`;

const COMP_FRAG = /* glsl */`
uniform sampler2D tSharp, tBlur;
uniform vec2 res; uniform float time, bright;
varying vec2 vUv;
float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  vec2 uv = vUv;
  vec3 col = texture2D(tSharp, uv).rgb;
  vec3 b = texture2D(tBlur, uv).rgb;
  col += b * (0.28 + bright * 0.2);
  col *= 1.0 + bright * 0.12;
  col = col / (1.0 + max(col - 0.85, 0.0) * 0.9);   // soft shoulder: highlights roll off, never clip
  vec2 q = uv - 0.5; q.x *= res.x / res.y * 0.78;
  col *= 1.0 - smoothstep(0.34, 1.05, length(q)) * 0.55;
  col += (hash(uv * res + fract(time * 0.37) * 91.0) - 0.5) * 0.012;
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}`;

export class AuroraScene {
  constructor(renderer) {
    this.lite = liteAuto();
    this.renderer = renderer;
    this.t0 = performance.now();
    this.brighten = 0;
    this.calm = 0;
    this.lights = new Map();
    this.myLight = null;

    this.camera = new THREE.PerspectiveCamera(55, 1, 0.1, 120);
    this.camera.position.set(0, 0.4, 7);
    this.world = new THREE.Scene();   // lanterns only; the sky is drawn by a shader first
    this.lightTex = softDot(128);

    const rt = { depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, type: THREE.HalfFloatType };
    this.rtSharp = new THREE.WebGLRenderTarget(4, 4, { ...rt, depthBuffer: true });
    this.rtA = new THREE.WebGLRenderTarget(4, 4, rt);
    this.rtB = new THREE.WebGLRenderTarget(4, 4, rt);
    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quadScene = new THREE.Scene();
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    const mat = (frag, uniforms) => new THREE.ShaderMaterial({ vertexShader: FS_VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false });
    this.skyMat = mat(SKY_FRAG, {
      time: { value: 0 }, horizon: { value: 0.4 }, aspect: { value: 1 }, bright: { value: 0 }, calm: { value: 0 },
      steps: { value: this.lite ? 7 : 12 }, sway: { value: new THREE.Vector2() }, res: { value: new THREE.Vector2(1, 1) },
    });
    this.downMat = mat(DOWN_FRAG, { tex: { value: null }, texel: { value: new THREE.Vector2() } });
    this.blurMat = mat(BLUR_FRAG, { tex: { value: null }, dir: { value: new THREE.Vector2() } });
    this.compMat = mat(COMP_FRAG, {
      tSharp: { value: this.rtSharp.texture }, tBlur: { value: this.rtB.texture },
      res: { value: new THREE.Vector2(1, 1) }, time: { value: 0 }, bright: { value: 0 },
    });
    this._v = new THREE.Vector3();
    this.resize();
  }

  // ---- sitters: lanterns over the lake --------------------------------------
  addLight(key, x, y, z, mine = false) {
    if (this.lights.has(key)) return;
    const make = (op) => new THREE.Sprite(new THREE.SpriteMaterial({
      map: this.lightTex, color: new THREE.Color(mine ? 0xffc27a : 0xffb35c),
      transparent: true, opacity: op, depthWrite: false, blending: THREE.AdditiveBlending,
    }));
    const s = make(0), refl = make(0);
    const base = mine ? 0.95 : 0.38 + Math.random() * 0.14;
    // keep every lantern above the water
    const ly = Math.max(y, WATER_Y + 0.55);
    s.position.set(x, ly, z);
    this.world.add(s, refl);
    this.lights.set(key, { sprite: s, refl, phase: Math.random() * Math.PI * 2, speed: 0.25 + Math.random() * 0.35, born: performance.now(), out: false, base, still: 0, mine, x0: x, y0: ly });
    if (mine) this.myLight = key;
  }
  setLightStill(key, ms) { const L = this.lights.get(key); if (L) L.still = ms; }
  removeLight(key, instant = false) {
    const L = this.lights.get(key);
    if (!L) return;
    if (instant) this._drop(key, L); else L.out = true;
  }
  _drop(key, L) {
    this.world.remove(L.sprite, L.refl);
    L.sprite.material.dispose(); L.refl.material.dispose();
    this.lights.delete(key);
  }
  addMyLight(x, y) {
    if (this.myLight && this.lights.has(this.myLight)) this.removeLight(this.myLight, true);
    this.addLight("me", x, y, 3.1, true);
  }
  myLightOut() { if (this.myLight) this.removeLight(this.myLight); this.myLight = null; }
  setBrighten(v) { this.brighten = v; }
  setRainSoft(v) { this.calm = v; }   // milestone: the sky slows down

  tick() {
    const now = performance.now();
    const dt = Math.min((now - (this._last || now)) / 1000, 0.05);
    this._last = now;
    const t = (now - this.t0) / 1000;
    const r = this.renderer;

    // look a little up: more sky
    this.camera.position.x = Math.sin(t * 0.11) * 0.35;
    this.camera.position.y = 0.4 + Math.sin(t * 0.07) * 0.18;
    this.camera.lookAt(0, 1.5, -4);
    this.camera.updateMatrixWorld();
    // where the water meets the sky on screen, so the lake matches the lanterns
    this._v.set(this.camera.position.x, this.camera.position.y, this.camera.position.z - 1000).project(this.camera);
    const su = this.skyMat.uniforms;
    su.horizon.value = this._v.y * 0.5 + 0.5;
    su.time.value = t;
    su.bright.value = this.brighten;
    su.calm.value = this.calm;
    su.sway.value.set(this.camera.position.x, this.camera.position.y - 0.4);

    for (const [key, L] of this.lights) {
      const s = L.sprite;
      const bob = Math.sin(t * L.speed + L.phase) * 0.05;
      s.position.x = L.x0 + Math.cos(t * L.speed * 0.6 + L.phase) * 0.04;
      s.position.y = L.y0 + bob + (L.fall || 0);
      const age = (now - L.born) / 1000;
      const elder = Math.min(L.still / 600000, 1);
      let target = Math.min(age / 2.5, 1) * (0.42 + elder * 0.58);
      if (L.mine) target *= 0.88 + 0.12 * Math.sin(t * 0.9);
      target *= 1 + this.brighten * 0.4;
      let scale = L.base * (1 + elder * 0.25) * (1 + this.brighten * 0.3);
      if (L.out) {
        // the lantern sinks into the lake and goes out
        L.outT = (L.outT || 0) + dt;
        target = Math.max(0, 1 - L.outT / 1.4) * 0.6;
        L.fall = -L.outT * L.outT * 0.6;
        scale *= 1 - Math.min(L.outT / 1.4, 1) * 0.4;
        if (L.outT > 1.6) { this._drop(key, L); continue; }
      }
      s.scale.setScalar(scale);
      s.material.opacity += (target - s.material.opacity) * Math.min(dt * 3, 1);
      // reflection: mirrored across the water, stretched and shimmering
      const h = s.position.y - WATER_Y;
      L.refl.position.set(s.position.x + Math.sin(t * 1.3 + L.phase) * 0.03, WATER_Y - h, s.position.z);
      L.refl.scale.set(scale * 0.9, scale * 1.9, 1);
      L.refl.material.opacity = s.material.opacity * 0.42 * (h > 0 ? 1 : 0);
    }

    // 1-2. sky + lake, then lanterns on top
    r.setRenderTarget(this.rtSharp);
    this.quad.material = this.skyMat;
    r.render(this.quadScene, this.quadCam);
    const ac = r.autoClear; r.autoClear = false;
    r.clearDepth();
    r.render(this.world, this.camera);
    r.autoClear = ac;

    // 3. bloom
    this.quad.material = this.downMat;
    this.downMat.uniforms.tex.value = this.rtSharp.texture;
    this.downMat.uniforms.texel.value.set(1 / this.rtSharp.width, 1 / this.rtSharp.height);
    r.setRenderTarget(this.rtB); r.render(this.quadScene, this.quadCam);
    this.quad.material = this.blurMat;
    const u = this.blurMat.uniforms, bw = this.rtA.width, bh = this.rtA.height;
    const pass = (src, dst, dx, dy) => { u.tex.value = src.texture; u.dir.value.set(dx / bw, dy / bh); r.setRenderTarget(dst); r.render(this.quadScene, this.quadCam); };
    pass(this.rtB, this.rtA, 1.8, 0); pass(this.rtA, this.rtB, 0, 1.8);
    pass(this.rtB, this.rtA, 3.2, 0); pass(this.rtA, this.rtB, 0, 3.2);

    // 4. composite
    const cu = this.compMat.uniforms;
    cu.time.value = t; cu.bright.value = this.brighten;
    this.quad.material = this.compMat;
    r.setRenderTarget(null);
    r.render(this.quadScene, this.quadCam);
  }

  resize() {
    const w = innerWidth, h = innerHeight;
    const pr = this.renderer.getPixelRatio();
    const W = Math.round(w * pr), H = Math.round(h * pr);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const k = this.lite ? 0.5 : 0.7;   // the sky is soft; it doesn't need full resolution
    this.rtSharp.setSize(Math.round(W * k), Math.round(H * k));
    this.rtA.setSize(Math.max(2, Math.round(W / 4)), Math.max(2, Math.round(H / 4)));
    this.rtB.setSize(Math.max(2, Math.round(W / 4)), Math.max(2, Math.round(H / 4)));
    this.skyMat.uniforms.aspect.value = w / h;
    this.skyMat.uniforms.res.value.set(this.rtSharp.width, this.rtSharp.height);
    this.compMat.uniforms.res.value.set(W, H);
  }
}
