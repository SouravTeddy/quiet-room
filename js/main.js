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
    syncLights(state);
  },
  (offline) => hud.offline(offline),
  CONFIG.pingEveryMs
);

// reconcile server light list with rendered lights
const seen = new Set();
function syncLights(state) {
  if (!state.lights) return;
  const nowKeys = new Set();
  state.lights.forEach((l, i) => {
    const [x, y, z] = l;
    const key = `${x.toFixed(2)},${y.toFixed(2)},${z.toFixed(2)}`;
    nowKeys.add(key);
    if (!seen.has(key)) { seen.add(key); scene.addLight(key, x, y, z, false); }
  });
  for (const key of [...seen]) if (!nowKeys.has(key)) { seen.delete(key); scene.removeLight(key); }
}

session = new Session({ scene, audio, hud, presence });
session.onRearm(() => stillness.arm());

// my own light joins locally on enter; server light replaces on hello
const enterEl = document.getElementById("enter");
document.getElementById("enterBtn").addEventListener("click", () => {
  enterEl.classList.add("gone");
  preEnter = false;
  const my = presence.light ?? { x: (Math.random() - 0.5) * 3, y: -0.6, z: 2.5 };
  scene.addLight("me", my.x, my.y, my.z, true);
  session.enter();
  stillness.arm();
}, { once: true });
