// Bootstrap. Wires scene + stillness + presence + session.
// Entry: one tap (also unlocks audio). After that, any input ends the sit.
import { CONFIG } from "./config.js";
import { Stage, ROOMS } from "./stage.js";
import { Stillness } from "./stillness.js";
import { Presence } from "./presence.js";
import { RainAudio } from "./rain_audio.js";
import { Hud } from "./hud.js";
import { Session } from "./session.js";

const canvas = document.getElementById("scene");
const savedRoom = localStorage.getItem("qr-room");
const scene = new Stage(canvas, ROOMS[savedRoom] ? savedRoom : "rain");
const audio = new RainAudio(scene.name);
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
    syncLights(state);
  },
  (offline) => hud.offline(offline),
  CONFIG.pingEveryMs
);

// reconcile server light list with rendered lights
const seen = new Set();
const keyOf = (x, y, z) => `${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`;
function syncLights(state) {
  if (!state.lights) return;
  // my own light is drawn in the foreground by the scene; skip the server's copy of it
  const mine = presence.light ? keyOf(presence.light.x, presence.light.y, presence.light.z) : null;
  const nowKeys = new Set();
  for (const [x, y, z, still] of state.lights) {
    const key = keyOf(x, y, z);
    if (key === mine) continue;
    nowKeys.add(key);
    if (!seen.has(key)) { seen.add(key); scene.addLight(key, x, y, z, false); }
    scene.setLightStill(key, still || 0);
  }
  for (const key of [...seen]) if (!nowKeys.has(key)) { seen.delete(key); scene.removeLight(key); }
}

session = new Session({ scene, audio, hud, presence });
session.onRearm(() => stillness.arm());

// ---- choosing a room (before sitting, and on the end card) ----------------
const roomBtns = [...document.querySelectorAll(".room")];
const paintRooms = () => roomBtns.forEach((b) => b.setAttribute("aria-checked", String(b.dataset.room === scene.name)));
roomBtns.forEach((b) => b.addEventListener("click", () => {
  scene.setRoom(b.dataset.room);
  audio.setRoom(b.dataset.room);
  localStorage.setItem("qr-room", b.dataset.room);
  paintRooms();
}));
paintRooms();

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
  const toggleSound = () => { audio.setMuted(!audio.muted); paintSound(); };
  soundBtn.addEventListener("click", toggleSound);
  addEventListener("keydown", (e) => { if (e.key.toLowerCase() === "m" && !e.repeat) toggleSound(); });
  paintSound();

  const stillBtn = document.getElementById("devStill");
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
}
