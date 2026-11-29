// Bootstrap. Wires scene + stillness + presence + session.
// Entry: one tap (also unlocks audio). After that, any input ends the sit.
import { CONFIG } from "./config.js";
import { RainScene } from "./scene.js";
import { Stillness } from "./stillness.js";
import { Presence } from "./presence.js";
import { RainAudio, MIX_KEYS } from "./rain_audio.js";
import { Hud } from "./hud.js";
import { Session } from "./session.js";

const canvas = document.getElementById("scene");
const scene = new RainScene(canvas);
const audio = new RainAudio();
const hud = new Hud();

// render behind the entry screen so the room is already alive on arrival;
// once the session starts it owns rendering (sitting loop, then post-out idle).
let preEnter = true;
(function idle() { if (!preEnter) return; scene.tick(); requestAnimationFrame(idle); })();

let session;
const stillness = new Stillness(CONFIG.graceMs, () => session && session.out());

const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "";
const presence = new Presence(
  CONFIG.wsUrl, tz,
  (state) => {
    hud.tick(state);
    session && session.setServerState(state);
  },
  (offline) => hud.offline(offline),
  CONFIG.pingEveryMs,
  (add, remove, reset) => onLights(add, remove, reset)
);

// lights: the server sends each one once (id, position, age); we age them locally
const seen = new Set();
function onLights(add, remove, reset) {
  if (reset) {
    const keep = new Set(add.map((row) => String(row[0])));
    for (const key of [...seen]) if (!keep.has(key)) { seen.delete(key); scene.removeLight(key, true); }
  }
  for (const id of remove) { const key = String(id); if (seen.delete(key)) scene.removeLight(key); }
  for (const [id, x, y, z, ageMs] of add) {
    const key = String(id);
    if (id === presence.id) continue;          // my own light is drawn in the foreground by the scene
    if (!seen.has(key)) { seen.add(key); scene.addLight(key, x, y, z, false); }
    scene.setLightStill(key, ageMs || 0);
  }
}

session = new Session({ scene, audio, hud, presence });
session.onRearm(() => stillness.arm());

// street sounds follow the traffic outside
scene.onSplash = (xFrac, strength) => audio.splash(strength, (xFrac - 0.5) * 1.6);   // returns when its peak lands
scene.events.onTraffic = (level, pan, doppler) => audio.traffic(level, pan, doppler);
scene.events.fireworks.onBoom = (strength, pan, delay) => audio.boom(strength, pan, delay);
scene.events.fireworks.onCrackle = (count, pan, delay) => audio.crackle(count, pan, delay);

// ---- sound button (arrival screen and end card) -------------------------------
const soundCtl = document.getElementById("soundCtl");
const soundBtn = document.getElementById("soundBtn");
const paintSoundBtn = () => {
  const on = !audio.muted;
  soundBtn.setAttribute("aria-pressed", String(on));
  soundBtn.setAttribute("aria-label", on ? "sound on. tap to turn sound off" : "sound off. tap to turn sound on");
  // can't read the device volume, so when sound is on we just remind people to turn it up
  soundCtl.classList.toggle("hint", on && !document.body.classList.contains("sitting"));
  window.__paintTestSound?.();
};
soundBtn.addEventListener("click", () => { audio.setMuted(!audio.muted); paintSoundBtn(); });
setTimeout(paintSoundBtn, 3200);   // the hint arrives after the arrival text has settled
new MutationObserver(paintSoundBtn).observe(document.body, { attributes: true, attributeFilter: ["class"] });

// ---- credit -----------------------------------------------------------------
{
  const c = CONFIG.credit || {};
  document.getElementById("creditName").textContent = `by ${(c.name || "").toLowerCase()}`;
  for (const [id, url] of [["creditX", c.x], ["creditIn", c.linkedin]]) {
    const a = document.getElementById(id);
    if (url && /^https:\/\//.test(url)) { a.href = url; a.hidden = false; }
  }
}

const enterEl = document.getElementById("enter");
document.getElementById("enterBtn").addEventListener("click", () => {
  enterEl.classList.add("gone");
  preEnter = false;
  session.enter();
  stillness.arm();
}, { once: true });

// ---- test build bar -------------------------------------------------------
if (CONFIG.testing) {
  window.__qr = { scene, session, audio, stillness }; // handle for debugging in the console
  document.body.classList.add("testing");
  const bar = document.getElementById("devbar");
  bar.hidden = false;
  // inputs aimed at the bar (and the "m" shortcut) never end a sit
  stillness.ignore = (e) => (e.target && e.target.closest && e.target.closest("#devbar, #mixer")) || (e.type === "keydown" && e.key && e.key.toLowerCase() === "m");

  // mixer: one slider per sound, 0-300% of the designed level (remembered between visits)
  {
    const NAMES = { music: "music", rain: "rain", road: "cars", splash: "splash", fireworks: "fireworks" };
    const panel = document.getElementById("mixer"), rows = document.getElementById("mixRows"), out = document.getElementById("mixOut");
    const btn = document.getElementById("devMix");
    const fmt = (v) => `${Math.round(v * 100)}% · ${v > 0 ? (20 * Math.log10(v) >= 0 ? "+" : "") + (20 * Math.log10(v)).toFixed(1) + " dB" : "off"}`;
    const sliders = {};
    for (const k of MIX_KEYS) {
      const row = document.createElement("label"); row.className = "mixRow";
      const name = document.createElement("span"); name.textContent = NAMES[k];
      const r = document.createElement("input"); r.type = "range"; r.min = "0"; r.max = "300"; r.step = "1"; r.value = String(Math.round(audio.mix[k] * 100));
      const val = document.createElement("span"); val.className = "mixVal"; val.textContent = fmt(audio.mix[k]);
      r.addEventListener("input", () => { const v = Number(r.value) / 100; audio.setMix(k, v); val.textContent = fmt(v); out.textContent = ""; });
      row.append(name, r, val); rows.append(row); sliders[k] = { r, val };
    }
    btn.addEventListener("click", () => { panel.hidden = !panel.hidden; btn.setAttribute("aria-pressed", String(!panel.hidden)); });
    document.getElementById("mixReset").addEventListener("click", () => {
      for (const k of MIX_KEYS) { audio.setMix(k, 1); sliders[k].r.value = "100"; sliders[k].val.textContent = fmt(1); }
      out.textContent = "reset";
    });
    document.getElementById("mixCopy").addEventListener("click", async () => {
      const text = MIX_KEYS.map((k) => `${NAMES[k]} ${Math.round(audio.mix[k] * 100)}%`).join(", ");
      try { await navigator.clipboard.writeText(text); out.textContent = "copied"; } catch { out.textContent = text; }
    });
  }

  const soundBtn = document.getElementById("devSound");
  const paintSound = () => { soundBtn.textContent = audio.muted ? "sound off" : "sound on"; soundBtn.setAttribute("aria-pressed", String(!audio.muted)); };
  const toggleSound = () => { audio.setMuted(!audio.muted); paintSound(); paintSoundBtn(); };
  window.__paintTestSound = paintSound;
  soundBtn.addEventListener("click", toggleSound);
  addEventListener("keydown", (e) => { if (e.key.toLowerCase() === "m" && !e.repeat) toggleSound(); });
  paintSound();

  const stillBtn = document.getElementById("devStill");
  // test page: start with detection off so the mouse can move freely to the buttons
  stillness.enabled = false;
  stillBtn.textContent = "stillness off";
  stillBtn.setAttribute("aria-pressed", "false");
  stillBtn.addEventListener("click", () => {
    stillness.enabled = !stillness.enabled;
    stillBtn.textContent = stillness.enabled ? "stillness on" : "stillness off";
    stillBtn.setAttribute("aria-pressed", String(stillness.enabled));
  });

  document.getElementById("devMinute").addEventListener("click", () => session.previewLongMinute());

  // current track; click for the next random one
  const trackBtn = document.getElementById("devTrack");
  audio.onTrack = (t) => { trackBtn.textContent = `♪ ${t.title}`; };
  trackBtn.addEventListener("click", () => audio.nextTrack());

  // life outside the window, on demand
  for (const [id, kind] of [["devCar", "car"], ["devPolice", "police"], ["devAmbulance", "ambulance"], ["devFireworks", "fireworks"]])
    document.getElementById(id).addEventListener("click", () => scene.events.trigger(kind));
}
