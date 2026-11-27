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
  liteMode: "auto",       // "auto" | "on" | "off" — reduced particles/shaders
};

export const COPY = {
  arrive: (n) => `${n.toLocaleString()} ${n === 1 ? "person is" : "people are"} here. don't do anything.`,
  arriveSolo: "you are the first light in the room. don't do anything.",
  counter: (sitting, out) => `${sitting.toLocaleString()} sitting · ${out.toLocaleString()} lights out today`,
  longestToday: (ms, where) => ms > 0 ? `today's longest sit: ${fmt(ms)}${where ? ` · ${where}` : ""}` : "",
  endLine: (ms) => `you lasted ${fmt(ms)}.`,
  endStats: (out, pct) => `${out.toLocaleString()} lights went out while you sat.\ncalmer than ${pct}% of today's visitors.`,
  shareText: (ms, n, pct) =>
    `I sat still for ${fmt(ms)} with ${n.toLocaleString()} strangers. My light stayed on. Calmer than ${pct}% of everyone today.`,
  siteUrl: () => location.origin,
};

export function fmt(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(s / 60), r = s % 60;
  if (m >= 60) { const h = Math.floor(m / 60); return `${h}h ${String(m % 60).padStart(2, "0")}m`; }
  return `${m}:${String(r).padStart(2, "0")}`;
}
