// Rain on glass: a 2D simulation that paints a "water map" every frame.
// Our own implementation of the technique popularised by Codrops' RainEffect
// and SardineFish's raindrop-fx (drops, trails, merging, droplets, mist).
//
// Water map encoding (read by the composite shader in scene.js):
//   R = surface normal x (0.5 = flat), G = surface normal y (canvas y-down),
//   B = drop thickness, A = coverage (thresholded in the shader, so
//   overlapping drops melt together like metaballs).
//
// The simulation runs in a virtual space that is always 900 units tall, so
// sizes and speeds look the same on every screen; it is drawn scaled.

const V_H = 900;
const SPRITE = 64;
const VARIANTS = 12;

const rand = (a, b) => a + Math.random() * (b - a);
const randPow = (a, b, p) => a + Math.pow(Math.random(), p) * (b - a); // small-biased
const chance = (c) => Math.random() <= c;

export class Raindrops {
  constructor(width, height, { lite = false } = {}) {
    this.lite = lite;
    this.opts = {
      minR: 9, maxR: lite ? 30 : 34,
      maxDrops: lite ? 420 : 900,
      rainChance: 0.32, rainLimit: 3,
      dropletsRate: lite ? 7 : 11,
      dropletsSize: [2.2, 4.6],
      trailRate: 1, trailScale: [0.22, 0.48],
      collisionRadius: 0.65, collisionRadiusIncrease: 0.01,
      mistRate: 0.0016,          // how fast the glass fogs back up
      clearRadius: 0.95,         // mist wiped by a moving drop (× r)
      dropletClearRadius: 0.45,  // droplets wiped by a moving drop (× r)
    };
    this.rate = 1;               // milestone: rain softens (0.45)
    this.drops = [];
    this.dropletsCounter = 0;
    this.water = document.createElement("canvas");
    this.droplets = document.createElement("canvas");
    this.mist = document.createElement("canvas");
    this._sprites();
    this.resize(width, height);
  }

  resize(width, height) {
    this.w = Math.max(2, Math.round(width));
    this.h = Math.max(2, Math.round(height));
    this.s = this.h / V_H;            // virtual -> canvas pixels
    this.vw = this.w / this.s;        // virtual width
    this.area = Math.sqrt((this.vw * V_H) / (1024 * 768));
    for (const c of [this.water, this.droplets, this.mist]) { c.width = this.w; c.height = this.h; }
    this.wctx = this.water.getContext("2d");
    this.dctx = this.droplets.getContext("2d");
    this.mctx = this.mist.getContext("2d");
    this.drops = [];
    // the glass starts fogged and already wet
    this.mctx.fillStyle = "rgba(255,255,255,0.62)";
    this.mctx.fillRect(0, 0, this.w, this.h);
    for (let i = 0; i < 260; i++) this.update(1 / 60, false);
    this._draw();
  }

  // Pre-rendered drop sprites: one per thickness level.
  _sprites() {
    this.sprites = [];
    for (let v = 0; v < VARIANTS; v++) {
      const c = document.createElement("canvas");
      c.width = c.height = SPRITE;
      const g = c.getContext("2d");
      const img = g.createImageData(SPRITE, SPRITE);
      const thick = 0.25 + 0.75 * (v / (VARIANTS - 1));
      for (let y = 0; y < SPRITE; y++) {
        for (let x = 0; x < SPRITE; x++) {
          const dx = (x + 0.5) / SPRITE * 2 - 1;
          // drops on glass are a touch heavier at the bottom
          const dyRaw = (y + 0.5) / SPRITE * 2 - 1;
          const dy = dyRaw > 0 ? dyRaw * 0.92 : dyRaw * 1.06;
          const d = Math.sqrt(dx * dx + dy * dy);
          const i = (y * SPRITE + x) * 4;
          if (d >= 1) { img.data[i + 3] = 0; continue; }
          const z = Math.sqrt(1 - d * d);
          img.data[i] = 128 + dx * 127;
          img.data[i + 1] = 128 + dy * 127;
          img.data[i + 2] = Math.round(z * thick * 255);
          img.data[i + 3] = Math.round(Math.min(1, (1 - d) * 2.3) * 255);
        }
      }
      g.putImageData(img, 0, 0);
      this.sprites.push(c);
    }
    // round brush used to wipe droplets and mist
    this.brush = document.createElement("canvas");
    this.brush.width = this.brush.height = 128;
    const b = this.brush.getContext("2d");
    const grd = b.createRadialGradient(64, 64, 40, 64, 64, 64);
    grd.addColorStop(0, "rgba(0,0,0,1)"); grd.addColorStop(1, "rgba(0,0,0,0)");
    b.fillStyle = grd; b.beginPath(); b.arc(64, 64, 64, 0, Math.PI * 2); b.fill();
  }

  _newDrop(o) {
    const d = {
      x: 0, y: 0, r: 0, spreadX: 0, spreadY: 0, momentum: 0, momentumX: 0,
      lastSpawn: 0, nextSpawn: 0, parent: null, isNew: true, killed: false, shrink: 0,
      ...o,
    };
    this.drops.push(d);
    return d;
  }

  _spawnRain(ts) {
    const o = this.opts;
    let n = 0;
    const cap = o.maxDrops * this.area;
    while (chance(o.rainChance * this.rate * ts * this.area) && n < o.rainLimit && this.drops.length < cap) {
      n++;
      const r = randPow(o.minR, o.maxR, 3);
      this._newDrop({
        x: rand(0, this.vw), y: rand(-0.1 * V_H, 0.95 * V_H), r,
        momentum: 1 + (r - o.minR) * 0.1 + rand(0, 2),
        spreadX: 1.5, spreadY: 1.5,
      });
    }
  }

  _spawnDroplets(ts) {
    const o = this.opts;
    this.dropletsCounter += o.dropletsRate * this.rate * ts * this.area;
    const g = this.dctx;
    g.globalCompositeOperation = "source-over";
    while (this.dropletsCounter >= 1) {
      this.dropletsCounter--;
      const r = randPow(o.dropletsSize[0], o.dropletsSize[1], 2);
      const x = rand(0, this.vw), y = rand(0, V_H);
      const spr = this.sprites[1 + ((Math.random() * 3) | 0)];
      const size = r * 2 * this.s;
      g.drawImage(spr, (x - r) * this.s, (y - r) * this.s, size, size);
    }
  }

  _fogUp(ts) {
    const g = this.mctx;
    g.globalCompositeOperation = "source-over";
    g.fillStyle = `rgba(255,255,255,${this.opts.mistRate * ts})`;
    g.fillRect(0, 0, this.w, this.h);
  }

  _wipe(d) {
    const s = this.s;
    const rd = d.r * this.opts.dropletClearRadius * s;
    this.dctx.globalCompositeOperation = "destination-out";
    this.dctx.drawImage(this.brush, d.x * s - rd, d.y * s - rd, rd * 2, rd * 2);
    const rm = d.r * this.opts.clearRadius * s;
    this.mctx.globalCompositeOperation = "destination-out";
    this.mctx.globalAlpha = 0.5;
    this.mctx.drawImage(this.brush, d.x * s - rm, d.y * s - rm * 1.2, rm * 2, rm * 2.4);
    this.mctx.globalAlpha = 1;
  }

  // Spray from a car passing close. Real spray isn't one instant blob: a tyre throws
  // a fan of water up off the road, and as the car goes by that fan sweeps along
  // the glass for a fraction of a second. So a splash is a short *burst*:
  //  - its front travels across the glass in the car's direction
  //  - water lands as a fan: densest and heaviest low down, thinning with height,
  //    and lower toward the edges of the fan
  //  - fine mist (hundreds of tiny beads), medium drops that land at an angle and
  //    squash sideways before settling, and at the bottom a sheet of big drops
  //    that melt together and run straight down in rivulets
  //  - where the sheet hits, it rinses the fog off the glass, so for a while that
  //    part of the window is clearer, cut through with running streaks
  splash(xFrac = 0.5, strength = 1, dir = 1) {
    if (!this.bursts) this.bursts = [];
    if (this.bursts.length > 4) return;
    const k = Math.min(1.3, strength) * rand(0.75, 1.2);
    // no two splashes alike: each one is 1-3 plumes (front wheel, rear wheel, a
    // puddle), every plume with its own spot, timing, reach, lean and water mix
    const plumes = Math.random() < 0.25 ? 1 : Math.random() < 0.7 ? 2 : 3;
    const puddle = Math.random() < 0.35;                 // hit a puddle: much more water, a real sheet
    let delay = 0;
    for (let i = 0; i < plumes; i++) {
      const main = i === 0;
      const pk = k * (main ? 1 : rand(0.35, 0.85)) * (puddle && main ? 1.35 : 1);
      this.bursts.push({
        cx: (xFrac + rand(-0.08, 0.08) + (main ? 0 : dir * rand(0.05, 0.2))) * this.vw,
        dir: dir || 1, k: pk, wait: delay,
        t: 0, dur: rand(0.2, 0.5) * (0.8 + 0.3 * pk),
        width: this.vw * rand(0.2, 0.5) * (0.7 + 0.3 * pk),
        height: rand(0.3, 0.75) * (0.65 + 0.35 * pk),
        lean: rand(-0.35, 0.35) + dir * rand(0, 0.25),     // the fan tilts with the throw
        tight: rand(0.25, 0.85),                           // narrow jet ... broad fan
        sheet: (puddle && main) ? rand(0.22, 0.34) : rand(0.06, 0.2),
        coarse: rand(0.6, 1.4),                            // mostly fine ... mostly big drops
        budget: Math.round((this.lite ? 150 : 300) * pk * rand(0.6, 1.3)),
        mist: Math.round((this.lite ? 900 : 2200) * pk * rand(0.4, 1.4)),
        clumps: Array.from({ length: 2 + ((Math.random() * 4) | 0) }, () => [rand(-1, 1), rand(0.3, 1)]),
      });
      delay += rand(0.06, 0.22);
    }
  }

  // where across the fan a bit of water lands: clumpy (water leaves a tyre in
  // ropes and sheets, not evenly), narrow or broad depending on the plume
  _across(b) {
    if (Math.random() < 0.6) {
      const [c, w] = b.clumps[(Math.random() * b.clumps.length) | 0];
      return Math.max(-1, Math.min(1, c + (Math.random() * 2 - 1) * 0.25 * w));
    }
    return (Math.random() * 2 - 1) * (0.4 + 0.6 * b.tight);
  }

  _burst(b, ts, dt) {
    const o = this.opts;
    if (b.wait > 0) { b.wait -= dt; return false; }
    const p0 = b.t / b.dur;
    b.t += dt;
    const p1 = Math.min(1, b.t / b.dur);
    // the spray swells as the wheel comes alongside, then falls away: sin² over the pass
    const share = (p) => (p - Math.sin(2 * Math.PI * p) / (2 * Math.PI));   // ∫ sin²(πp)·2 dp, 0..1
    const frac = share(p1) - share(p0);
    const front = b.cx + b.dir * (p1 - 0.45) * b.width;
    const drops = Math.round(b.budget * frac + (Math.random() < (b.budget * frac) % 1 ? 1 : 0));
    const mist = Math.round(b.mist * frac);
    const s = this.s;

    // fine mist: tiny beads everywhere the fan reaches
    const g = this.dctx;
    g.globalCompositeOperation = "source-over";
    for (let i = 0; i < mist; i++) {
      const u = this._across(b);                               // position across the fan
      const x = front + u * b.width * 0.35 - b.dir * Math.random() * b.width * 0.15;
      const reach = b.height * (1 - 0.55 * u * u) * (1 + b.lean * u);
      const y = V_H * (1.0 - Math.pow(Math.random(), 1.8) * reach);
      const r = randPow(1.1, 4.2 * b.coarse, 2.0);
      const spr = this.sprites[1 + ((Math.random() * 4) | 0)];
      g.drawImage(spr, (x - r) * s, (y - r) * s, r * 2 * s, r * 2 * s);
    }

    // drops: medium ones land at an angle and squash sideways; low ones form a sheet
    for (let i = 0; i < drops; i++) {
      const u = this._across(b);
      const reach = b.height * (1 - 0.5 * u * u) * (1 + b.lean * u);
      const h = Math.pow(Math.random(), 1.6) * reach;           // 0 = bottom of the glass
      const x = front + u * b.width * 0.3;
      const y = V_H * (0.985 - h);
      const low = h < b.sheet;
      // heavier water lower down (more of it, bigger drops)
      const r = low ? rand(o.minR * 0.9, o.maxR * 1.05) : randPow(o.minR * 0.45, o.maxR * 0.85, 2.6 / b.coarse) * (1 - h * 0.6);
      this._newDrop({
        x, y, r,
        // the sheet runs at once; higher drops mostly stick, some slide
        momentum: low ? (Math.random() < 0.5 ? rand(0.6, 2.2) : 0) : (Math.random() < 0.15 ? rand(0.3, 1.5) : 0),
        momentumX: b.dir * rand(0.5, 3.0) * (1 - h),          // still carrying the car's direction
        spreadX: rand(0.3, 1.1) * (1 - h * 0.5),                 // splat: squashed flat on impact
        spreadY: rand(0.1, 0.6),
        // freshly landed spray sits as a dense film for a moment (overlapping drops
        // melt together in the shader) before it gathers into bigger drops
        hold: rand(0.8, 3.0),
      });
    }

    // the sheet rinses the fog off the lower glass as it lands
    const mx = this.mctx;
    mx.globalCompositeOperation = "destination-out";
    mx.globalAlpha = Math.min(1, 0.55 * frac * 4) * b.k;
    const bw = b.width * 0.55 * s, bh = V_H * b.height * 0.75 * s;
    mx.drawImage(this.brush, front * s - bw / 2, (V_H * 1.05) * s - bh, bw, bh * 1.4);
    mx.globalAlpha = 1;
    return p1 >= 1;
  }

  update(dt, draw = true) {
    const o = this.opts;
    const ts = Math.min(dt * 60, 1.5);
    this._fogUp(ts);
    this._spawnDroplets(ts);
    this._spawnRain(ts);
    if (this.bursts?.length) this.bursts = this.bursts.filter((b) => !this._burst(b, ts, dt));

    // spatial grid for merging
    const cell = o.maxR * 2;
    const grid = new Map();
    const key = (cx, cy) => cx * 4096 + cy;
    for (const d of this.drops) {
      if (d.killed) continue;
      const k = key(Math.floor(d.x / cell), Math.floor(d.y / cell));
      let arr = grid.get(k); if (!arr) grid.set(k, arr = []);
      arr.push(d);
    }

    const born = [];
    for (const d of this.drops) {
      if (d.killed) continue;

      // gravity: bigger drops are more likely to start sliding
      if (chance((d.r - o.minR) * (0.1 / (o.maxR - o.minR)) * ts)) d.momentum += rand(0, (d.r / o.maxR) * 4);
      // small resting drops slowly evaporate
      if (d.r <= o.minR && !(d.hold > 0) && chance(0.05 * ts)) d.shrink += 0.004;
      d.r -= d.shrink * ts;
      if (d.r <= 0) { d.killed = true; continue; }

      // big moving drops leave a trail of small ones
      d.lastSpawn += d.momentum * ts * o.trailRate;
      if (d.lastSpawn > d.nextSpawn && d.r > o.minR * 1.2) {
        born.push({
          x: d.x + rand(-d.r, d.r) * 0.1, y: d.y - d.r * 0.01,
          r: d.r * rand(o.trailScale[0], o.trailScale[1]),
          spreadY: d.momentum * 0.1, parent: d,
        });
        d.r *= Math.pow(0.97, ts);
        d.lastSpawn = 0;
        d.nextSpawn = rand(o.minR, o.maxR) - d.momentum * 2 * o.trailRate + (o.maxR - d.r);
      }

      d.spreadX *= Math.pow(0.4, ts);
      d.spreadY *= Math.pow(0.7, ts);

      const moved = d.momentum > 0;
      if (moved) {
        d.y += d.momentum * ts * 0.9;
        d.x += d.momentumX * ts;
        if (d.y > V_H + d.r) { d.killed = true; continue; }
      }

      if (moved || d.isNew) {
        const cx = Math.floor(d.x / cell), cy = Math.floor(d.y / cell);
        for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gy = cy - 1; gy <= cy + 1; gy++) {
          const arr = grid.get(key(gx, gy)); if (!arr) continue;
          for (const d2 of arr) {
            if (d2 === d || d2.killed || d.killed) continue;
            if (d.r <= d2.r) continue;
            if (d.parent === d2 || d2.parent === d) continue;
            if (d.hold > 0 && d2.hold > 0) continue;
            const dx = d2.x - d.x, dy = d2.y - d.y;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist < (d.r + d2.r) * (o.collisionRadius + d.momentum * o.collisionRadiusIncrease * ts)) {
              d.r = Math.min(o.maxR * 1.15, Math.sqrt(d.r * d.r + d2.r * d2.r * 0.8));
              d.momentumX += dx * 0.1;
              d.spreadX = 0; d.spreadY = 0;
              d.momentum = Math.max(d2.momentum, Math.min(40, d.momentum + d.r * 0.05 + 1));
              d2.killed = true;
            }
          }
        }
      }

      d.momentum -= Math.max(1, o.minR * 0.5 - d.momentum) * 0.1 * ts;
      if (d.momentum < 0) d.momentum = 0;
      d.momentumX *= Math.pow(0.7, ts);
      d.isNew = false;
      if (d.hold > 0) { d.hold -= dt; if (d.hold <= 0) d.isNew = true; }   // then let it gather

      if (moved) this._wipe(d);
    }

    for (const b of born) this._newDrop(b);
    this.drops = this.drops.filter((d) => !d.killed);
    if (draw) this._draw();
  }

  _draw() {
    const g = this.wctx, s = this.s, o = this.opts;
    g.globalCompositeOperation = "source-over";
    g.clearRect(0, 0, this.w, this.h);
    g.drawImage(this.droplets, 0, 0);
    for (const d of this.drops) {
      let t = Math.max(0, Math.min(1, ((d.r - o.minR) / (o.maxR - o.minR)) * 0.9));
      t /= ((d.spreadX + d.spreadY) * 0.5 + 1);
      const spr = this.sprites[Math.min(VARIANTS - 1, Math.round(t * (VARIANTS - 1)))];
      const w = d.r * 2 * (d.spreadX + 1) * s;
      const h = d.r * 2 * 1.12 * (d.spreadY + 1) * s;
      g.drawImage(spr, d.x * s - w / 2, d.y * s - h / 2, w, h);
    }
  }
}
