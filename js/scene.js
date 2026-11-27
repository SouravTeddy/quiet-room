// Rain-on-a-window night scene. The atmosphere IS the product: wallpaper-grade
// or don't ship it. Layers, far to near:
//   1. bokeh city lights (defocused colored dots, slow twinkle)
//   2. rain on glass (two point systems: fine mist + heavy streaks)
//   3. warm lamp glow, bottom left, gentle flicker
//   4. the sitters: soft amber lights drifting at parallax depths
//   5. autonomous camera sway (the scene moves so the user doesn't have to)
// Your own light is slightly larger and closer. Light-out = dim + fall.
// Long minute = every light blooms and exposure rises for 60s.
import * as THREE from "three";
import { CONFIG } from "./config.js";

function dotTexture(inner = "rgba(255,255,255,1)", outer = "rgba(255,255,255,0)") {
  const c = document.createElement("canvas"); c.width = c.height = 64;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(32, 32, 2, 32, 32, 30);
  grad.addColorStop(0, inner); grad.addColorStop(1, outer);
  g.fillStyle = grad; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.needsUpdate = true; return t;
}

export class RainScene {
  constructor(canvas) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0b1020);
    this.scene.fog = new THREE.Fog(0x0b1020, 6, 26);
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.1, 60);
    this.camera.position.set(0, 0.4, 7);
    this.lite = CONFIG.liteMode === "on";
    this._build();
    this._resize();
    addEventListener("resize", () => this._resize());
    this.t0 = performance.now();
    this.brighten = 0; // 0..1 during the long minute
    this.rainSoft = 0; // milestone: rain softens
  }

  _build() {
    const soft = dotTexture("rgba(255,255,255,1)", "rgba(255,255,255,0)");

    // 1. bokeh city
    const cityN = this.lite ? 60 : 140;
    const cityPos = new Float32Array(cityN * 3);
    const cityCol = new Float32Array(cityN * 3);
    const palette = [new THREE.Color(0xffb35c), new THREE.Color(0x5f7bd9), new THREE.Color(0xd97b6c), new THREE.Color(0x7bd9c2)];
    for (let i = 0; i < cityN; i++) {
      cityPos[i * 3] = (Math.random() - 0.5) * 34;
      cityPos[i * 3 + 1] = (Math.random() - 0.35) * 12;
      cityPos[i * 3 + 2] = -16 - Math.random() * 8;
      const col = palette[(Math.random() * palette.length) | 0].clone().multiplyScalar(0.5 + Math.random() * 0.5);
      cityCol.set([col.r, col.g, col.b], i * 3);
    }
    const cityGeo = new THREE.BufferGeometry();
    cityGeo.setAttribute("position", new THREE.BufferAttribute(cityPos, 3));
    cityGeo.setAttribute("color", new THREE.BufferAttribute(cityCol, 3));
    this.city = new THREE.Points(cityGeo, new THREE.PointsMaterial({
      size: 1.5, map: soft, vertexColors: true, transparent: true, opacity: 0.55,
      depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: true,
    }));
    this.scene.add(this.city);

    // 2. rain: mist (small, fast) + streaks (elongated via scale)
    const mistN = this.lite ? 900 : 2600;
    this.mist = this._rainPoints(mistN, 0.045, 0.35, soft);
    const streakN = this.lite ? 60 : 160;
    this.streaks = this._rainPoints(streakN, 0.16, 0.8, soft);
    this.scene.add(this.mist, this.streaks);

    // 3. lamp glow
    const lampTex = dotTexture("rgba(255,217,160,0.9)", "rgba(255,217,160,0)");
    this.lamp = new THREE.Sprite(new THREE.SpriteMaterial({ map: lampTex, transparent: true, opacity: 0.8, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.lamp.position.set(-3.4, -2.1, -1.5);
    this.lamp.scale.setScalar(5.5);
    this.scene.add(this.lamp);

    // 4. sitter lights (instanced sprites are overkill at <=150; use sprites)
    this.lightTex = dotTexture("rgba(255,179,92,0.95)", "rgba(255,179,92,0)");
    this.lights = new Map(); // key -> {sprite, phase, speed, out}
    this.myLight = null;
  }

  _rainPoints(n, size, opacity, tex) {
    const pos = new Float32Array(n * 3);
    const vel = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      pos[i * 3] = (Math.random() - 0.5) * 18;
      pos[i * 3 + 1] = Math.random() * 12 - 3;
      pos[i * 3 + 2] = -2 - Math.random() * 6;
      vel[i] = 2.4 + Math.random() * 3.2;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(geo, new THREE.PointsMaterial({
      size, map: tex, transparent: true, opacity, color: 0x8fa3c7,
      depthWrite: false, sizeAttenuation: true,
    }));
    pts.userData.vel = vel;
    return pts;
  }

  _stepRain(pts, dt, wind = 0.4) {
    const p = pts.geometry.attributes.position.array;
    const v = pts.userData.vel;
    for (let i = 0; i < v.length; i++) {
      p[i * 3 + 1] -= v[i] * dt;
      p[i * 3] += wind * dt * Math.sin(i);
      if (p[i * 3 + 1] < -3.2) { p[i * 3 + 1] = 9 + Math.random() * 3; p[i * 3] = (Math.random() - 0.5) * 18; }
    }
    pts.geometry.attributes.position.needsUpdate = true;
  }

  addLight(key, x, y, z, mine = false) {
    if (this.lights.has(key)) return;
    const mat = new THREE.SpriteMaterial({ map: this.lightTex, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending });
    const s = new THREE.Sprite(mat);
    s.position.set(x, y, z);
    s.scale.setScalar(mine ? 1.1 : 0.6 + Math.random() * 0.25);
    this.scene.add(s);
    this.lights.set(key, { sprite: s, phase: Math.random() * Math.PI * 2, speed: 0.3 + Math.random() * 0.5, born: performance.now(), out: false, base: s.scale.x });
    if (mine) this.myLight = key;
  }
  removeLight(key, instant = false) {
    const L = this.lights.get(key);
    if (!L) return;
    if (instant) { this.scene.remove(L.sprite); this.lights.delete(key); }
    else L.out = true; // dims and falls over ~1.4s, then removed in tick
  }
  myLightOut() { if (this.myLight) this.removeLight(this.myLight); }

  setBrighten(v) { this.brighten = v; }
  setRainSoft(v) { this.rainSoft = v; }

  tick() {
    const now = performance.now();
    const dt = Math.min((now - (this._last || now)) / 1000, 0.05);
    this._last = now;
    const t = (now - this.t0) / 1000;

    // autonomous sway: the room breathes even when nobody moves
    this.camera.position.x = Math.sin(t * 0.11) * 0.35;
    this.camera.position.y = 0.4 + Math.sin(t * 0.07) * 0.18;
    this.camera.lookAt(0, 0, -4);

    const rainSpeed = 1 - this.rainSoft * 0.55;
    this._stepRain(this.mist, dt * rainSpeed);
    this._stepRain(this.streaks, dt * rainSpeed, 0.9);
    this.streaks.material.opacity = 0.8 * rainSpeed;

    this.city.rotation.y = Math.sin(t * 0.02) * 0.02;
    this.lamp.material.opacity = 0.72 + Math.sin(t * 3.1) * 0.03 + Math.sin(t * 7.7) * 0.02 + this.brighten * 0.2;

    for (const [key, L] of this.lights) {
      const s = L.sprite;
      s.position.y += Math.sin(t * L.speed + L.phase) * 0.0009;
      s.position.x += Math.cos(t * L.speed * 0.6 + L.phase) * 0.0006;
      const age = (now - L.born) / 1000;
      let target = Math.min(age / 2.5, 1) * (0.55 + Math.min(age / 600, 1) * 0.45); // elders glow brighter
      target *= 1 + this.brighten * 1.6;
      if (L.out) {
        L.outT = (L.outT || 0) + dt;
        target = Math.max(0, 1 - L.outT / 1.4) * 0.5;
        s.position.y -= dt * 0.5;
        if (L.outT > 1.5) { this.scene.remove(s); this.lights.delete(key); continue; }
      }
      s.material.opacity += (target - s.material.opacity) * Math.min(dt * 3, 1);
    }

    this.renderer.toneMappingExposure = 1 + this.brighten * 0.9;
    this.renderer.render(this.scene, this.camera);
  }

  snapshot() { this.tick(); return this.renderer.domElement; }

  _resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }
}
