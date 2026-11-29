// Bootstrap. Wires scene + stillness + presence + session.
// Entry: one tap (also unlocks audio). After that, any input ends the sit.
import { CONFIG } from "./config.js";
import { RainScene } from "./scene.js";
import { Stillness } from "./stillness.js";
import { Presence } from "./presence.js";
import { RainAudio } from "./rain_audio.js";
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
scene.onSplash = (xFrac, strength) => audio.splash(strength, (xFrac - 0.5) * 1.6);
scene.events.onTraffic = (level, pan) => audio.traffic(level, pan);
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
  stillness.ignore = (e) => (e.target && e.target.closest && e.target.closest("#devbar")) || (e.type === "keydown" && e.key && e.key.toLowerCase() === "m");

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
  for (const [id, kind] of [["devCar", "car"], ["devPolice", "police"], ["devAmbulance", "ambulance"], ["devWalker", "walker"], ["devLeaver", "leaver"], ["devRunner", "runner"], ["devWaiter", "waiter"], ["devPair", "pair"], ["devFamily", "family"], ["devAcross", "across"], ["devFireworks", "fireworks"]])
    document.getElementById(id).addEventListener("click", () => scene.events.trigger(kind));
}
