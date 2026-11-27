// The stage: one WebGL renderer, two rooms (rain on glass, northern lights).
// Keeps the list of sitters itself so either room can be shown at any moment
// with the same people in it. The room that's not showing doesn't render.
import * as THREE from "three";
import { RainScene, liteAuto } from "./scene.js";
import { AuroraScene } from "./aurora.js";

export const ROOMS = {
  rain: { title: "rain on glass", make: (r) => new RainScene(r) },
  aurora: { title: "northern lights", make: (r) => new AuroraScene(r) },
};

export class Stage {
  constructor(canvas, roomName = "rain") {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, liteAuto() ? 1.25 : 2));
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.rooms = {};
    this.people = new Map();  // key -> {x, y, z, mine, still}
    this.brighten = 0; this.soft = 0;
    this.name = ROOMS[roomName] ? roomName : "rain";
    this.active = this._room(this.name);
    addEventListener("resize", () => {
      this.renderer.setSize(innerWidth, innerHeight, false);
      for (const r of Object.values(this.rooms)) r.resize();
    });
  }

  _room(name) {
    if (!this.rooms[name]) {
      const room = ROOMS[name].make(this.renderer);
      // bring the new room up to date with everyone already here
      for (const [key, p] of this.people) {
        room.addLight(key, p.x, p.y, p.z, p.mine);
        room.setLightStill(key, p.still);
      }
      this.rooms[name] = room;
    }
    return this.rooms[name];
  }

  // switch rooms with a short fade through black
  setRoom(name) {
    if (!ROOMS[name] || name === this.name) return;
    this.name = name;
    clearTimeout(this._fade);
    this.canvas.style.transition = "opacity .5s ease";
    this.canvas.style.opacity = "0";
    this._fade = setTimeout(() => {
      this.active = this._room(name);
      this.active.setBrighten(this.brighten); this.active.setRainSoft(this.soft);
      this.canvas.style.opacity = "1";
    }, 500);
  }

  // ---- sitters, forwarded to every room that exists ------------------------
  addLight(key, x, y, z, mine = false) {
    this.people.set(key, { x, y, z, mine, still: 0 });
    for (const r of Object.values(this.rooms)) r.addLight(key, x, y, z, mine);
  }
  setLightStill(key, ms) {
    const p = this.people.get(key); if (p) p.still = ms;
    for (const r of Object.values(this.rooms)) r.setLightStill(key, ms);
  }
  removeLight(key) {
    this.people.delete(key);
    // the showing room lets the light fall; hidden rooms just drop it
    for (const r of Object.values(this.rooms)) r.removeLight(key, r !== this.active);
  }
  addMyLight() {
    const x = (Math.random() - 0.5) * 2.6, y = -0.35 + Math.random() * 0.6;
    this.people.set("me", { x, y, z: 3.1, mine: true, still: 0 });
    for (const r of Object.values(this.rooms)) r.addMyLight(x, y);
  }
  myLightOut() {
    this.people.delete("me");
    for (const r of Object.values(this.rooms)) { if (r === this.active) r.myLightOut(); else { r.removeLight("me", true); r.myLight = null; } }
  }
  setBrighten(v) { this.brighten = v; this.active.setBrighten(v); }
  setRainSoft(v) { this.soft = v; this.active.setRainSoft(v); }

  tick() { this.active.tick(); }
  snapshot() { this.tick(); return this.renderer.domElement; }
}
