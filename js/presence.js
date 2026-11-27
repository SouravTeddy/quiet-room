// Presence client. Talks the room protocol to either backend flavor:
//   FastAPI (server/presence_server.py, local + Railway) or Cloudflare DO (worker/).
// Protocol
//   C→S {t:"hello", tz} once
//   C→S {t:"ping", still: ms, state:"sit"|"out"} every CONFIG.pingEveryMs
//   C→S {t:"out", still: ms} once when the light goes out
//   C→S {t:"sit"} to re-enter as a new light
//   S→C {t:"hello", id, light:{x,y,z}, state:{...}}
//   S→C {t:"state", now, outToday, lights:[[x,y,z,stillMs]...], longestTodayMs,
//         longestTodayTz, recordMs, hoursTotal, longMinute:{active, atUtc}}
// On disconnect: auto-reconnect with backoff; the local session keeps running
// and an honest "offline" badge shows. Nothing is faked.
// Anonymous visitor id: random, kept in this browser only, used for "visitors per day".
function visitorId() {
  try {
    let v = localStorage.getItem("qr-visitor");
    if (!v) { v = crypto.randomUUID(); localStorage.setItem("qr-visitor", v); }
    return v;
  } catch { return ""; }
}

export class Presence {
  constructor(url, tz, onState, onOffline, pingEveryMs = 2000) {
    this.url = url; this.tz = tz;
    this.onState = onState; this.onOffline = onOffline;
    this.pingEveryMs = pingEveryMs;
    this.id = null; this.light = null;
    this.state = "out"; this.still = 0; // not sitting until the visitor enters
    this.online = false;
    this._backoff = 1000;
    this._connect();
  }
  _connect() {
    let ws;
    try { ws = new WebSocket(this.url); } catch { return this._retry(); }
    this.ws = ws;
    ws.onopen = () => {
      this.online = true; this._backoff = 1000; this.onOffline(false);
      ws.send(JSON.stringify({ t: "hello", tz: this.tz, visitor: visitorId() }));
      this._pump = setInterval(() => this._send({ t: "ping", still: this.still, state: this.state }), this.pingEveryMs);
    };
    ws.onmessage = (m) => {
      let msg; try { msg = JSON.parse(m.data); } catch { return; }
      if (msg.t === "hello") { this.id = msg.id; this.light = msg.light; if (msg.state) this.onState(msg.state); }
      else if (msg.t === "state") this.onState(msg);
    };
    ws.onclose = () => this._drop();
    ws.onerror = () => { try { ws.close(); } catch {} };
  }
  _drop() {
    if (this._pump) clearInterval(this._pump);
    if (this.online) { this.online = false; this.onOffline(true); }
    this._retry();
  }
  _retry() {
    this.online = false; this.onOffline(true);
    setTimeout(() => this._connect(), this._backoff);
    this._backoff = Math.min(this._backoff * 2, 15000);
  }
  _send(o) { if (this.online && this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
  setStill(ms) { this.still = ms; }
  markOut() { this.state = "out"; this._send({ t: "out", still: this.still }); }
  sitAgain() { this.state = "sit"; this._send({ t: "sit" }); }
}
