// The room. Looking out through a rain-covered window at a city at night.
//
// Pipeline, every frame:
//   1. world  -> sharp target   the city, traffic and the sitters' lights (three.js)
//   2. sharp  -> blurred target  separable gaussian at quarter resolution
//   3. rain simulation updates the water map + mist (raindrops.js, 2D canvas)
//   4. composite to screen       outside drops: blurred city behind fogged glass;
//                                inside drops: the sharp city refracted (and flipped)
//                                through each drop, lit by the lamp in the room.
//
// Colour: we work directly in display colours (no colour management), so the
// palette in docs/ART-DIRECTION.md is exactly what lands on screen.
// Warm = people (sitter lights) and the lamp. Everything else is cool.
import * as THREE from "three";
import { CONFIG } from "./config.js";
import { Raindrops } from "./raindrops.js";
import { StreetEvents, ROAD_Y, CAM_X, CAM_Z } from "./events.js";
import { LAMPS, LAMP_H, LAMP_COLOR } from "./lamps.js";

THREE.ColorManagement.enabled = false;

const NIGHT = 0x0b1020;

function softDot(size = 64, hardness = 0) {
  const c = document.createElement("canvas"); c.width = c.height = size;
  const g = c.getContext("2d");
  const grad = g.createRadialGradient(size / 2, size / 2, size * 0.02 + hardness * size * 0.2, size / 2, size / 2, size / 2);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.25, "rgba(255,255,255,0.55)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad; g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

function liteAuto() {
  if (CONFIG.liteMode === "on") return true;
  if (CONFIG.liteMode === "off") return false;
  const coarse = matchMedia("(pointer: coarse)").matches;
  const lowMem = (navigator.deviceMemory || 8) <= 4;
  return coarse || lowMem;
}

const FS_VERT = /* glsl */`
varying vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }`;

// 4x4-ish box downsample (kills aliasing from the fine window grid before blurring).
const DOWN_FRAG = /* glsl */`
uniform sampler2D tex; uniform vec2 texel; varying vec2 vUv;
void main() {
  vec3 c = vec3(0.0);
  for (int y = -1; y <= 2; y++) for (int x = -1; x <= 2; x++)
    c += texture2D(tex, vUv + (vec2(float(x), float(y)) - 0.5) * texel).rgb;
  gl_FragColor = vec4(c / 16.0, 1.0);
}`;

// Linear-sampled 9-tap gaussian.
const BLUR_FRAG = /* glsl */`
uniform sampler2D tex; uniform vec2 dir; varying vec2 vUv;
void main() {
  vec3 c = texture2D(tex, vUv).rgb * 0.2270270270;
  c += texture2D(tex, vUv + dir * 1.3846153846).rgb * 0.3162162162;
  c += texture2D(tex, vUv - dir * 1.3846153846).rgb * 0.3162162162;
  c += texture2D(tex, vUv + dir * 3.2307692308).rgb * 0.0702702703;
  c += texture2D(tex, vUv - dir * 3.2307692308).rgb * 0.0702702703;
  gl_FragColor = vec4(c, 1.0);
}`;

const COMPOSITE_FRAG = /* glsl */`
uniform sampler2D tSharp, tBlur, tWater, tMist;
uniform vec2 res;
uniform float time, bright, lamp, refr, dbg, focus;
uniform vec3 sweep;   // car glare across the window: x (uv), width, strength
uniform vec3 wash;    // coloured light on the glass (police lights, fireworks)
uniform vec2 lampPos;
varying vec2 vUv;

float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }

void main() {
  vec2 uv = vUv;
  float aspect = res.x / res.y;

  vec4 w = texture2D(tWater, uv);
  float a = clamp(w.a * 20.0 - 5.0, 0.0, 1.0);          // crisp drop edges
  vec2 n = (w.rg - 0.5) * 2.0; n.y = -n.y;               // canvas y-down -> uv y-up
  float th = w.b;

  // the world through a drop: refracted far enough that it flips, like a lens
  vec2 off = n * refr * (0.55 + th * 0.45) / res;
  vec3 seen = texture2D(tSharp, uv - off).rgb;
  seen = mix(seen, texture2D(tBlur, uv - off).rgb, 0.18);
  seen *= 1.12;

  // light on the drop: the lamp in the room (warm), the sky outside (cool)
  vec3 N = normalize(vec3(n * 1.35, 1.0));
  vec2 toLamp = lampPos - uv; toLamp.x *= aspect;
  vec3 L = normalize(vec3(toLamp, 0.42));
  float lampFall = 1.0 / (1.0 + dot(toLamp, toLamp) * 3.5);
  float specLamp = pow(max(dot(N, normalize(L + vec3(0.0, 0.0, 1.0))), 0.0), 60.0) * lampFall * lamp * smoothstep(0.25, 0.7, th);
  float specSky = pow(max(dot(N, normalize(vec3(0.25, 0.75, 0.6) + vec3(0.0, 0.0, 1.0))), 0.0), 220.0) * smoothstep(0.35, 0.8, th);
  float rim = smoothstep(0.5, 1.0, length(n));
  seen = seen * (1.0 - rim * 0.5)
       + vec3(1.0, 0.85, 0.62) * specLamp * 1.25
       + vec3(0.62, 0.72, 0.92) * specSky * 0.18;

  // the glass between drops: blurred city behind a breath of mist
  // (when something is happening outside, your eyes focus through the glass onto the street)
  vec3 blurT = texture2D(tBlur, uv).rgb;
  vec3 blur = mix(blurT, mix(texture2D(tSharp, uv).rgb, blurT, 0.22), focus);
  float mist = texture2D(tMist, uv).a;
  vec3 fog = vec3(0.06, 0.072, 0.11);
  vec3 glass = mix(blur, blur * 0.7 + fog, mist * 0.42 * (1.0 - focus * 0.35));

  // light from outside reaching the glass: a soft coloured wash on the fog...
  glass += wash * (0.55 + mist * 0.9);
  seen += wash * 0.6;
  // ...and a passing car's glare sweeping across, catching every drop in its path
  float band = exp(-pow((uv.x - sweep.x) / max(sweep.y, 0.01), 2.0)) * sweep.z;
  glass += vec3(1.0, 0.95, 0.86) * band * (0.05 + mist * 0.10);
  seen += vec3(1.0, 0.95, 0.86) * band * (0.25 + pow(max(dot(N, normalize(vec3((sweep.x - uv.x) * 2.0, -0.4, 0.8))), 0.0), 18.0) * 1.6);

  vec3 col = mix(glass, seen, a);

  // soft bloom from the lights behind the glass
  col += blurT * (0.16 + bright * 0.26);

  // the lamp inside the room, in front of the glass
  vec2 lp = uv - lampPos; lp.x *= aspect;
  float d2 = dot(lp, lp);
  col += vec3(1.0, 0.851, 0.627) * (exp(-d2 * 14.0) * 0.42 + exp(-d2 * 2.6) * 0.16) * lamp;
  // its faint reflection on the glass
  vec2 rp = uv - vec2(lampPos.x + 0.06, lampPos.y + 0.05); rp.x *= aspect;
  col += vec3(1.0, 0.85, 0.63) * exp(-dot(rp, rp) * 60.0) * 0.05 * lamp * (1.0 - a);

  // the long minute: the whole room brightens together
  col *= 1.0 + bright * 0.38;

  // vignette + film grain
  vec2 q = uv - 0.5; q.x *= aspect * 0.78;
  col *= 1.0 - smoothstep(0.32, 1.02, length(q)) * 0.62;
  col += (hash(uv * res + fract(time * 0.37) * 91.0) - 0.5) * 0.014;

  if (dbg > 0.5 && dbg < 1.5) col = texture2D(tSharp, uv).rgb;
  if (dbg > 1.5 && dbg < 2.5) col = texture2D(tBlur, uv).rgb;
  if (dbg > 2.5) col = vec3(texture2D(tMist, uv).a);
  gl_FragColor = vec4(max(col, 0.0), 1.0);
}`;

// The city: sky, two layers of buildings with lit windows, all procedural.
const CITY_VERT = /* glsl */`
varying vec2 vP;
void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;

const CITY_FRAG = /* glsl */`
uniform float time;
varying vec2 vP;
float h1(float x) { return fract(sin(x * 127.1) * 43758.5453); }
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }

// returns rgb, alpha = 1 inside a building
vec4 skyline(vec2 p, float colW, float baseH, float varH, float seed, vec3 body, float winScale, float litChance) {
  float c = floor(p.x / colW);
  float hh = baseH + h1(c + seed) * varH;
  // occasional tall tower
  hh += step(0.86, h1(c * 1.7 + seed)) * varH * 0.9;
  if (p.y > hh) return vec4(0.0);
  vec3 col = body;
  // windows: every building has its own floor height, offset and density
  float bs = h1(c * 3.1 + seed);
  vec2 cell = vec2(colW / floor(3.0 + h1(c + seed * 3.0) * 5.0), 0.34 + bs * 0.32) * winScale;
  vec2 q = p - vec2(c * colW, h1(c * 5.3 + seed) * cell.y);
  vec2 id = floor(q / cell) + vec2(c * 31.0, 0.0);
  vec2 f = fract(q / cell);
  float inWin = smoothstep(0.18, 0.3, f.x) * smoothstep(0.82, 0.7, f.x) * smoothstep(0.24, 0.36, f.y) * smoothstep(0.8, 0.68, f.y);
  float epoch = floor(time / 47.0 + h2(id + seed) * 9.0);        // windows switch rarely
  float density = litChance * (0.35 + 1.3 * h1(c * 7.7 + seed)); // some buildings asleep, some busy
  float lit = step(1.0 - density, h2(id * 1.31 + epoch + seed));
  float hue = h2(id + 7.0);
  vec3 winCol = hue < 0.6 ? vec3(0.62, 0.74, 1.0) : (hue < 0.88 ? vec3(0.50, 0.86, 0.84) : vec3(0.88, 0.90, 1.0));
  float topFade = smoothstep(hh, hh - 0.4, p.y);
  col += winCol * inWin * lit * (0.25 + 0.75 * h2(id + 3.0)) * 1.0 * topFade;
  // rooftop beacons
  float beacon = step(0.9, h1(c * 2.3 + seed)) * smoothstep(0.18, 0.0, length(vec2(fract(p.x / colW) - 0.5, (p.y - hh) * 1.4)));
  col += vec3(0.95, 0.35, 0.32) * beacon * (0.55 + 0.45 * sin(time * 1.3 + c));
  return vec4(col, 1.0);
}

void main() {
  vec2 p = vP;
  // sky: overcast, lit from below by the city
  vec3 col = mix(vec3(0.030, 0.042, 0.085), vec3(0.070, 0.082, 0.140), smoothstep(14.0, -2.0, p.y));
  col += vec3(0.10, 0.07, 0.10) * exp(-pow((p.y + 1.0) / 5.0, 2.0)) * 0.55;
  // slow clouds
  float cl = h2(floor(vec2(p.x * 0.08 + time * 0.004, p.y * 0.25)));
  col += vec3(0.02, 0.025, 0.04) * cl * smoothstep(0.0, 12.0, p.y);

  vec4 far = skyline(p + vec2(3.0, 0.0), 1.9, -1.5, 6.5, 11.0, vec3(0.06, 0.07, 0.12), 0.7, 0.16);
  col = mix(col, far.rgb, far.a * 0.92);
  vec4 near = skyline(p + vec2(0.0, 2.0), 3.1, -4.0, 6.0, 3.0, vec3(0.018, 0.022, 0.04), 1.0, 0.12);
  col = mix(col, near.rgb, near.a);
  // haze where the street is
  col += vec3(0.06, 0.07, 0.10) * smoothstep(-6.0, -12.0, p.y);
  gl_FragColor = vec4(col, 1.0);
}`;


// ---- the street you look down -----------------------------------------------------
const WORLD_VERT = /* glsl */`
varying vec3 vW;
void main() { vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`;

// light pools under the street lamps (shared by road, pavements and walls)
const LAMP_GLSL = /* glsl */`
uniform vec4 lamps[${LAMPS.length}];   // head x, z, strength, -
vec3 lampPool(vec3 p, float spread) {
  float k = 0.0;
  for (int i = 0; i < ${LAMPS.length}; i++) {
    vec3 d = p - vec3(lamps[i].x, ${(ROAD_Y + LAMP_H).toFixed(2)}, lamps[i].y);
    // mostly by distance along the ground (walls: height counts a little)
    float r2 = d.x * d.x + d.z * d.z + d.y * d.y * 0.04;
    float q = 1.0 / (1.0 + r2 / spread);
    k += lamps[i].z * q * sqrt(q);
  }
  return vec3(${LAMP_COLOR.join(", ")}) * max(k, 0.0);
}`;
const lampUniform = () => ({ lamps: { value: LAMPS.map((l) => new THREE.Vector4(l.x, l.z, l.k, 0)) } });

// wet asphalt: dark, a faint centre line, sheen toward the distance (it mirrors the sky)
const ROAD_FRAG = /* glsl */`
varying vec3 vW;
${LAMP_GLSL}
float h(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
void main() {
  vec3 col = vec3(0.020, 0.024, 0.036) + h(floor(vW.xz * 7.0)) * 0.006;
  float far = smoothstep(-2.0, -28.0, vW.z);
  col += vec3(0.035, 0.042, 0.065) * far;                         // sky in the wet road
  // dashed centre line down your street, and the stop line at the crossroads
  // (dashes between the two crossroads and from the near one past the window)
  float dash = step(abs(vW.x), 0.07) * step(0.5, fract(vW.z * 0.22));
  float onStreet = dash * (step(vW.z, -6.4) * step(-15.2, vW.z) + step(vW.z, 22.0) * step(-0.2, vW.z));
  // stop lines, each across its own lane, before each crossroads
  float stopLine = (step(abs(vW.z + 24.6), 0.12) + step(abs(vW.z + 9.3), 0.12)) * step(-3.2, vW.x) * step(vW.x, 0.0)
                 + (step(abs(vW.z + 12.4), 0.12) + step(abs(vW.z - 2.9), 0.12)) * step(0.0, vW.x) * step(vW.x, 3.2)
                 + step(abs(vW.x + 6.7), 0.12) * (step(-3.2, vW.z) * step(vW.z, 0.0) + step(-18.5, vW.z) * step(vW.z, -15.3))
                 + step(abs(vW.x - 6.7), 0.12) * (step(-6.4, vW.z) * step(vW.z, -3.2) + step(-21.7, vW.z) * step(vW.z, -18.5));
  // zebra crossings: across your street at each side of both crossroads, and across the cross streets
  float barsX = step(0.5, fract(vW.x * 1.0 + 0.25)) * step(abs(vW.x), 3.1);
  float zAcross = step(-8.9, vW.z) * step(vW.z, -6.3) + step(-0.1, vW.z) * step(vW.z, 2.5)
                + step(-24.1, vW.z) * step(vW.z, -21.5) + step(-15.5, vW.z) * step(vW.z, -12.9);
  float barsZ = step(0.5, fract(vW.z * 1.0 + 0.25)) * step(3.6, abs(vW.x)) * step(abs(vW.x), 6.2)
              * (step(-6.3, vW.z) * step(vW.z, -0.1) + step(-21.6, vW.z) * step(vW.z, -15.4));
  float zebra = barsX * zAcross + barsZ;
  col += vec3(0.032, 0.033, 0.034) * zebra * (1.0 - far * 0.5);   // worn paint on a wet road at night
  // pools of lamplight (wet asphalt: tight and glossy) — paint shows up inside them
  vec3 pool = lampPool(vW, 9.0);
  col += pool * (0.075 + 0.12 * zebra);
  col += vec3(0.10, 0.10, 0.09) * (onStreet + stopLine) * (1.0 - far * 0.6);
  gl_FragColor = vec4(col, 1.0);
}`;

// wet paving slabs: a little lighter than the road, joints between slabs, sheen in the distance
const PAVE_FRAG = /* glsl */`
varying vec3 vW;
${LAMP_GLSL}
float h(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
void main() {
  vec2 g = vW.xz / vec2(0.9, 0.9);
  vec2 f = fract(g);
  float joint = 1.0 - step(0.04, f.x) * step(0.04, f.y);
  vec3 col = vec3(0.030, 0.034, 0.046) + h(floor(g)) * 0.008 - joint * 0.012;
  float far = smoothstep(-2.0, -28.0, vW.z);
  col += vec3(0.03, 0.036, 0.055) * far;
  // kerb edge catches the light
  col += vec3(0.03) * step(abs(abs(vW.x) - 3.25), 0.06);
  // lamplight on wet slabs: broad and bright, darker in the joints
  col += lampPool(vW, 7.0) * 0.13 * (1.0 - joint * 0.5);
  gl_FragColor = vec4(col, 1.0);
}`;

// building fronts lining the street: storeys of windows, some lit, shop glow at ground level
const FACADE_FRAG = /* glsl */`
uniform float time, side;
varying vec3 vW;
${LAMP_GLSL}
float h1(float x) { return fract(sin(x * 127.1) * 43758.5453); }
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  float y = vW.y - (${ROAD_Y.toFixed(2)});
  // buildings of different widths and heights along the street
  float b = floor((vW.z + 40.0) / 3.7 + side * 11.0);
  float top = 7.0 + h1(b * 1.3 + side) * 9.0;
  if (y > top) discard;
  vec3 col = vec3(0.016, 0.020, 0.034) + h1(b * 3.1) * 0.012;
  if (y > 0.2 && y < 2.0) {
    // ground floor: shop fronts, most lit (warm and cool), a few dark; a frame between panes
    float lit = step(0.28, h1(b * 5.7 + side));
    float hs = h1(b * 2.2);
    vec3 shop = hs < 0.35 ? vec3(0.26, 0.38, 0.46) : hs < 0.7 ? vec3(0.46, 0.38, 0.27) : vec3(0.36, 0.36, 0.40);
    float pane = smoothstep(0.03, 0.08, fract((vW.z + 40.0) / 3.7 * 2.0)) * smoothstep(0.97, 0.92, fract((vW.z + 40.0) / 3.7 * 2.0));
    col += shop * lit * pane * 0.95 * smoothstep(0.25, 0.5, y) * smoothstep(2.0, 1.75, y);
  } else if (y > 2.4) {
    vec2 cell = vec2(1.15, 1.5);
    vec2 g = vec2(vW.z, y - 2.4) / cell;
    vec2 id = floor(g) + vec2(b * 17.0, side * 5.0), f = fract(g);
    float win = smoothstep(0.18, 0.28, f.x) * smoothstep(0.82, 0.72, f.x) * smoothstep(0.22, 0.32, f.y) * smoothstep(0.8, 0.7, f.y);
    float epoch = floor(time / 53.0 + h2(id) * 7.0);
    float lit = step(0.8, h2(id * 1.7 + epoch));
    vec3 wc = h2(id + 3.0) < 0.7 ? vec3(0.55, 0.66, 0.92) : vec3(0.45, 0.80, 0.78);
    col += wc * win * lit * (0.25 + 0.6 * h2(id + 9.0));
  }
  col += lampPool(vW, 5.0) * 0.09 * smoothstep(8.0, 1.0, y);   // lamps wash the walls
  gl_FragColor = vec4(col, 1.0);
}`;

export class RainScene {
  constructor(canvas) {
    this.lite = liteAuto();
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true, powerPreference: "high-performance" });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, this.lite ? 1.25 : 2));
    this.renderer.autoClear = true;

    this.world = new THREE.Scene();
    this.world.background = new THREE.Color(NIGHT);
    this.camera = new THREE.PerspectiveCamera(55, 1, 0.1, 80);
    this.camera.position.set(CAM_X, 0.4, CAM_Z);

    this.t0 = performance.now();
    this.brighten = 0;
    this.rainSoft = 0;
    this.lights = new Map();
    this.myLight = null;

    this._buildWorld();
    this._buildPost();
    this._resize();
    addEventListener("resize", () => this._resize());
  }

  _buildWorld() {
    // city backdrop
    // writes depth so traffic starting behind it (out of sight) is hidden until it comes into view
    this.cityMat = new THREE.ShaderMaterial({ vertexShader: CITY_VERT, fragmentShader: CITY_FRAG, uniforms: { time: { value: 0 } } });
    const city = new THREE.Mesh(new THREE.PlaneGeometry(110, 60), this.cityMat);
    city.position.set(0, 3, -30);
    city.renderOrder = -3;
    this.world.add(city);

    // your street: the road, and the buildings either side of it
    this.facadeMats = [];
    const road = new THREE.Mesh(new THREE.PlaneGeometry(90, 52), new THREE.ShaderMaterial({ vertexShader: WORLD_VERT, fragmentShader: ROAD_FRAG, uniforms: lampUniform(), depthWrite: false }));
    road.rotation.x = -Math.PI / 2;
    road.position.set(0, ROAD_Y, -4);
    road.renderOrder = -2;
    this.world.add(road);
    // pavements either side (raised by a kerb), broken by the cross streets
    const paveMat = new THREE.ShaderMaterial({ vertexShader: WORLD_VERT, fragmentShader: PAVE_FRAG, uniforms: lampUniform() });
    const kerbMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.05, 0.055, 0.07) });
    for (const side of [-1, 1]) {
      for (const [z0, z1] of [[22, 0], [-6.4, -15.3], [-21.7, -30]]) {
        const pave = new THREE.Mesh(new THREE.PlaneGeometry(2.8, z0 - z1), paveMat);
        pave.rotation.x = -Math.PI / 2;
        pave.position.set(side * 4.6, ROAD_Y + 0.14, (z0 + z1) / 2);
        pave.renderOrder = -2;
        this.world.add(pave);
        const kerb = new THREE.Mesh(new THREE.PlaneGeometry(z0 - z1, 0.14), kerbMat);
        kerb.rotation.y = side * -Math.PI / 2;
        kerb.position.set(side * 3.2, ROAD_Y + 0.07, (z0 + z1) / 2);
        this.world.add(kerb);
      }
    }
    for (const side of [-1, 1]) {
      // two runs of buildings per side, broken by the crossroads
      // (on the far side of the street they continue past the window; your own wall is on the near side)
      for (const [z0, z1] of (side > 0 ? [[22, -0.4], [-7.0, -15.9], [-21.1, -30]] : [[-7.0, -15.9], [-21.1, -30]])) {
        const mat = new THREE.ShaderMaterial({ vertexShader: WORLD_VERT, fragmentShader: FACADE_FRAG, uniforms: { time: { value: 0 }, side: { value: side }, ...lampUniform() } });
        this.facadeMats.push(mat);
        const len = z0 - z1, f = new THREE.Mesh(new THREE.PlaneGeometry(len, 20), mat);
        f.rotation.y = side * -Math.PI / 2;      // facing the street
        f.position.set(side * 6.0, ROAD_Y + 10, (z0 + z1) / 2);
        this.world.add(f);
      }
    }

    const dot = softDot(64);

    // the street: you look straight down it. Lamps recede along both sides,
    // each mirrored on the wet road; a few shop signs. Traffic is in events.js.
    const pts = [];   // [x, y, z, r, g, b]
    const LAMP = [0.6, 0.7, 0.9];
    // street lamps: a glowing head on a dark pole (the poles are silhouettes too)
    const poleMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.012, 0.014, 0.02) });
    for (const L of LAMPS) {
      const y = ROAD_Y + LAMP_H;
      pts.push([L.x, y, L.z, LAMP[0], LAMP[1], LAMP[2]]);
      pts.push([L.x, 2 * ROAD_Y - y + 0.9, L.z, LAMP[0] * 0.35, LAMP[1] * 0.35, LAMP[2] * 0.35]);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.07, LAMP_H + 0.1, 6), poleMat);
      pole.position.set(L.px, ROAD_Y + 0.14 + LAMP_H / 2, L.z);
      const arm = new THREE.Mesh(new THREE.BoxGeometry(Math.abs(L.px - L.x) + 0.2, 0.06, 0.08), poleMat);
      arm.position.set((L.px + L.x) / 2, y + 0.12, L.z);
      this.world.add(pole, arm);
    }
    // lamps along the crossroads ahead and the road in front
    for (let x = -26; x <= 26; x += 5.5) {
      if (Math.abs(x) < 4) continue;
      pts.push([x, ROAD_Y + 4.6, -18.5, LAMP[0] * 0.8, LAMP[1] * 0.8, LAMP[2] * 0.8]);
      pts.push([x, 2 * ROAD_Y - (ROAD_Y + 4.6) + 0.9, -18.5, LAMP[0] * 0.28, LAMP[1] * 0.28, LAMP[2] * 0.28]);
    }
    // shop signs on the buildings either side
    for (let i = 0; i < (this.lite ? 10 : 18); i++) {
      const side = Math.random() < 0.5 ? -1 : 1;
      const c = Math.random() < 0.5 ? [0.3, 0.75, 0.72] : [0.35, 0.45, 0.95];
      const k = 0.5 + Math.random() * 0.4;
      pts.push([side * 5.85, ROAD_Y + 2.2 + Math.random() * 3, -5.5 - Math.random() * 10.5 - (Math.random() < 0.5 ? 0 : 15), c[0] * k, c[1] * k, c[2] * k]);
    }
    const pos = new Float32Array(pts.length * 3), col = new Float32Array(pts.length * 3);
    pts.forEach((p, i) => { pos.set(p.slice(0, 3), i * 3); col.set(p.slice(3), i * 3); });
    this.traffic = [];
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    g.setAttribute("color", new THREE.BufferAttribute(col, 3));
    this.street = new THREE.Points(g, new THREE.PointsMaterial({
      size: 1.0, map: dot, vertexColors: true, transparent: true, depthWrite: false,
      blending: THREE.AdditiveBlending, sizeAttenuation: true,
    }));
    this.world.add(this.street);

    // life outside: cars, police lights, fireworks
    this.events = new StreetEvents(this.world, this.camera);
    this.onSplash = null;   // audio hook, set by main
    this.events.onSplash = (xFrac, strength, dir) => {
      this.rain.splash(xFrac, strength, dir);
      // the passing car's own lights catch the spray as it lands
      const sw = this.events.sweep;
      sw.x = xFrac; sw.w = 0.24; sw.k = Math.max(sw.k, 1.1 * strength);
      this.onSplash?.(xFrac, strength);
    };

    // the sitters
    this.lightTex = softDot(128);
  }

  _buildPost() {
    const rtOpts = { depthBuffer: false, magFilter: THREE.LinearFilter, minFilter: THREE.LinearFilter, type: THREE.HalfFloatType };
    this.rtSharp = new THREE.WebGLRenderTarget(4, 4, { ...rtOpts, depthBuffer: true });
    this.rtA = new THREE.WebGLRenderTarget(4, 4, rtOpts);
    this.rtB = new THREE.WebGLRenderTarget(4, 4, rtOpts);

    this.quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.quadScene = new THREE.Scene();
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);

    this.downMat = new THREE.ShaderMaterial({ vertexShader: FS_VERT, fragmentShader: DOWN_FRAG, uniforms: { tex: { value: null }, texel: { value: new THREE.Vector2() } }, depthTest: false, depthWrite: false });
    this.blurMat = new THREE.ShaderMaterial({ vertexShader: FS_VERT, fragmentShader: BLUR_FRAG, uniforms: { tex: { value: null }, dir: { value: new THREE.Vector2() } }, depthTest: false, depthWrite: false });

    this.rain = new Raindrops(400, 300, { lite: this.lite });
    const tex = (c) => { const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; t.premultiplyAlpha = false; return t; };
    this.waterTex = tex(this.rain.water);
    this.mistTex = tex(this.rain.mist);

    this.compMat = new THREE.ShaderMaterial({
      vertexShader: FS_VERT, fragmentShader: COMPOSITE_FRAG, depthTest: false, depthWrite: false,
      uniforms: {
        tSharp: { value: this.rtSharp.texture }, tBlur: { value: this.rtB.texture },
        tWater: { value: this.waterTex }, tMist: { value: this.mistTex },
        res: { value: new THREE.Vector2(1, 1) }, time: { value: 0 }, bright: { value: 0 },
        lamp: { value: 1 }, refr: { value: 300 }, dbg: { value: 0 }, focus: { value: 0.2 },
        sweep: { value: new THREE.Vector3(0.5, 0.2, 0) }, wash: { value: new THREE.Vector3(0, 0, 0) }, lampPos: { value: new THREE.Vector2(0.1, 0.1) },
      },
    });
  }

  // ---- sitters -------------------------------------------------------------
  addLight(key, x, y, z, mine = false) {
    if (this.lights.has(key)) return;
    const mat = new THREE.SpriteMaterial({
      map: this.lightTex, color: new THREE.Color(mine ? 0xffc27a : 0xffb35c),
      transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending,
    });
    const s = new THREE.Sprite(mat);
    s.position.set(x, y, z);
    const base = mine ? 0.95 : 0.38 + Math.random() * 0.14;
    s.scale.setScalar(base);
    this.world.add(s);
    this.lights.set(key, { sprite: s, phase: Math.random() * Math.PI * 2, speed: 0.25 + Math.random() * 0.35, born: performance.now(), out: false, base, stillAt: performance.now(), mine, y0: y, x0: x });
    if (mine) this.myLight = key;
  }
  // stillness grows by itself from here; the server only tells us once
  setLightStill(key, ms) { const L = this.lights.get(key); if (L) L.stillAt = performance.now() - ms; }
  removeLight(key, instant = false) {
    const L = this.lights.get(key);
    if (!L) return;
    if (instant) { this.world.remove(L.sprite); L.sprite.material.dispose(); this.lights.delete(key); }
    else L.out = true;
  }
  addMyLight() {
    if (this.myLight && this.lights.has(this.myLight)) this.removeLight(this.myLight, true);
    const x = (Math.random() - 0.5) * 2.6, y = -0.35 + Math.random() * 0.6;
    this.addLight("me", x, y, 3.1, true);
  }
  myLightOut() { if (this.myLight) this.removeLight(this.myLight); this.myLight = null; }

  setBrighten(v) { this.brighten = v; }
  setRainSoft(v) { this.rainSoft = v; }

  // ---- frame ---------------------------------------------------------------
  tick() {
    const now = performance.now();
    const dt = Math.min((now - (this._last || now)) / 1000, 0.05);
    this._last = now;
    const t = (now - this.t0) / 1000;
    const r = this.renderer;

    // the room breathes so you don't have to
    this.camera.position.x = CAM_X + Math.sin(t * 0.11) * 0.3;
    this.camera.position.y = 0.4 + Math.sin(t * 0.07) * 0.18;
    this.camera.lookAt(CAM_X + 2.6, 0, -4);    // a little toward the middle of the street

    this.cityMat.uniforms.time.value = t;
    for (const m of this.facadeMats) m.uniforms.time.value = t;

    // traffic drifts
    const p = this.street.geometry.attributes.position.array;
    for (let i = 0; i < this.traffic.length; i++) {
      const v = this.traffic[i]; if (!v) continue;
      p[i * 3] += v * dt;
      if (p[i * 3] > 36) p[i * 3] = -36; else if (p[i * 3] < -36) p[i * 3] = 36;
    }
    this.street.geometry.attributes.position.needsUpdate = true;

    // sitters: elders glow brighter (by how long they've been still)
    for (const [key, L] of this.lights) {
      const s = L.sprite;
      s.position.y = L.y0 + Math.sin(t * L.speed + L.phase) * 0.05 + (L.fall || 0);
      s.position.x = L.x0 + Math.cos(t * L.speed * 0.6 + L.phase) * 0.04;
      const age = (now - L.born) / 1000;
      const elder = Math.min((now - L.stillAt) / 600000, 1);
      let target = Math.min(age / 2.5, 1) * (0.42 + elder * 0.58);
      if (L.mine) target *= 0.88 + 0.12 * Math.sin(t * 0.9);
      target *= 1 + this.brighten * 0.9;
      let scale = L.base * (1 + elder * 0.25) * (1 + this.brighten * 0.6);
      if (L.out) {
        L.outT = (L.outT || 0) + dt;
        target = Math.max(0, 1 - L.outT / 1.4) * 0.6;
        L.fall = -L.outT * L.outT * 0.35;
        scale *= 1 - Math.min(L.outT / 1.4, 1) * 0.4;
        if (L.outT > 1.6) { this.world.remove(s); s.material.dispose(); this.lights.delete(key); continue; }
      }
      s.scale.setScalar(scale);
      s.material.opacity += (target - s.material.opacity) * Math.min(dt * 3, 1);
    }

    // life outside the window
    this.events.update(dt, now / 1000);
    const cuE = this.compMat.uniforms;
    cuE.sweep.value.set(this.events.sweep.x, this.events.sweep.w, this.events.sweep.k);
    cuE.wash.value.set(this.events.wash.r, this.events.wash.g, this.events.wash.b);

    // 1. world
    r.setRenderTarget(this.rtSharp);
    r.render(this.world, this.camera);

    // 2. downsample, then blur (two widening passes)
    this.quad.material = this.downMat;
    this.downMat.uniforms.tex.value = this.rtSharp.texture;
    this.downMat.uniforms.texel.value.set(1 / this.rtSharp.width, 1 / this.rtSharp.height);
    r.setRenderTarget(this.rtB); r.render(this.quadScene, this.quadCam);
    this.quad.material = this.blurMat;
    const u = this.blurMat.uniforms;
    const bw = this.rtA.width, bh = this.rtA.height;
    const pass = (src, dst, dx, dy) => { u.tex.value = src.texture; u.dir.value.set(dx / bw, dy / bh); r.setRenderTarget(dst); r.render(this.quadScene, this.quadCam); };
    pass(this.rtB, this.rtA, 1.8, 0); pass(this.rtA, this.rtB, 0, 1.8);
    pass(this.rtB, this.rtA, 3.2, 0); pass(this.rtA, this.rtB, 0, 3.2);

    // 3. rain
    this.rain.rate = 1 - this.rainSoft * 0.55;
    this.rain.update(dt);
    this.waterTex.needsUpdate = true;
    this.mistTex.needsUpdate = true;

    // 4. composite
    const cu = this.compMat.uniforms;
    cu.time.value = t;
    cu.bright.value = this.brighten;
    // focus: soft by default; sharpens (over a couple of seconds) while someone is out there in view
    let watch = 0;
    for (const p of this.events.people.list) {
      this._fv = this._fv || new THREE.Vector3();
      this._fv.set(p.x, ROAD_Y + 1, p.z).project(this.camera);
      if (Math.abs(this._fv.x) < 1.05 && Math.abs(this._fv.y) < 1.1 && this._fv.z < 1) watch = 1;
    }
    const fT = 0.2 + 0.6 * watch;
    cu.focus.value += (fT - cu.focus.value) * Math.min(1, dt * (fT > cu.focus.value ? 0.9 : 0.35));
    cu.lamp.value = 0.92 + Math.sin(t * 3.1) * 0.03 + Math.sin(t * 7.7) * 0.02 + this.brighten * 0.15;
    this.quad.material = this.compMat;
    r.setRenderTarget(null);
    r.render(this.quadScene, this.quadCam);
  }

  snapshot() { this.tick(); return this.renderer.domElement; }

  _resize() {
    const w = innerWidth, h = innerHeight;
    this.renderer.setSize(w, h, false);
    const pr = this.renderer.getPixelRatio();
    const W = Math.round(w * pr), H = Math.round(h * pr);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    const sharpK = this.lite ? 0.6 : 0.8;
    this.rtSharp.setSize(Math.round(W * sharpK), Math.round(H * sharpK));
    this.rtA.setSize(Math.max(2, Math.round(W / 4)), Math.max(2, Math.round(H / 4)));
    this.rtB.setSize(Math.max(2, Math.round(W / 4)), Math.max(2, Math.round(H / 4)));
    // the glass simulation runs at reduced resolution; drops are smooth anyway
    const simK = this.lite ? 0.38 : 0.5;
    const simW = Math.min(1280, Math.round(w * simK)), simH = Math.round(simW * h / w);
    this.rain.resize(simW, simH);
    this.waterTex.dispose(); this.mistTex.dispose();
    const tex = (c) => { const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; t.premultiplyAlpha = false; return t; };
    this.waterTex = tex(this.rain.water); this.mistTex = tex(this.rain.mist);
    const cu = this.compMat.uniforms;
    cu.tWater.value = this.waterTex; cu.tMist.value = this.mistTex;
    cu.res.value.set(W, H);
    cu.refr.value = H * 0.26;
    cu.lampPos.value.set(w < h ? 0.06 : 0.09, 0.1);
  }
}
