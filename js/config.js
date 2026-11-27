// All tunables and copy in one place.
export const CONFIG = {
  // Presence server websocket. Same origin by default: the FastAPI server
  // serves this static site AND /ws. Override for a separate host.
  wsUrl: (location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws",

  // The daily shared moment. 15:30 UTC = 21:00 IST = 11:00 US ET.
  longMinuteUtc: { hour: 15, minute: 30 },

  graceMs: 2500,          // stillness grace after entering (lets the tap/click pass)
  pingEveryMs: 2000,      // presence heartbeat
  maxLights: 150,         // render cap for stranger lights
  liteMode: "auto",       // "auto" | "on" | "off" — reduced resolution/particles

  // Final build by default. The test bar (sound, stillness detection, long-minute
  // preview, track) only appears with ?test=1 in the address.
  testing: new URLSearchParams(location.search).get("test") === "1",

  // Credit in the bottom-right corner (arrival screen and end card only).
  credit: {
    name: "Sourav",
    x: "https://x.com/Sourav_Teddy",
    linkedin: "https://www.linkedin.com/in/sourav-biswas93/",
  },

  hudLineMs: 9000,        // the serif line fades after this, leaving the room
};

const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

export const COPY = {
  arrive: (n) => `${plural(n, "person is", "people are")} here. don't do anything.`,
  arriveSolo: "you are the first light in the room. don't do anything.",
  counter: (sitting, out) => `${sitting.toLocaleString()} sitting · ${plural(out, "light", "lights")} out today`,
  longestToday: (ms, where) => ms > 0 ? `longest today ${fmt(ms)}${where ? ` · ${where.toLowerCase()}` : ""}` : "",
  hereNow: (n) => n > 0 ? `${plural(n, "light", "lights")} in the room right now` : "the room is empty. be the first light.",
  offline: (why) => why === "full" ? "the room is full right now · sitting alone, honestly · we'll keep trying"
    : why === "busy" ? "too many lights from your network · sitting alone, honestly"
    : "offline · sitting alone, honestly",
  endEyebrow: "your light went out",
  endLine: (ms, n) => n > 1 ? `you were still for ${fmt(ms)}, with ${plural(n - 1, "stranger", "strangers")}.` : `you were still for ${fmt(ms)}.`,
  // from the server's count (null when offline: then we say nothing rather than guess)
  endStats: (during, pct) => [
    during == null ? null : during === 0 ? "no other light went out while you sat" : `${plural(during, "light", "lights")} went out while you sat`,
    pct == null ? null : `stiller than ${pct}% of today's sits`,
  ].filter(Boolean),
  cardPct: (pct) => `stiller than ${pct}% of today's sits`,
  shareText: (ms, n, pct) =>
    `I sat still for ${fmt(ms)}${n > 0 ? ` with ${plural(n, "stranger", "strangers")}` : ""} in the quiet room.${pct != null ? ` Stiller than ${pct}% of today's sits.` : ""}`,
  siteUrl: () => location.origin,
};

export function fmt(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60), r = s % 60;
  if (m >= 60) { const h = Math.floor(m / 60); return `${h}h ${String(m % 60).padStart(2, "0")}m`; }
  return `${m}:${String(r).padStart(2, "0")}`;
}
