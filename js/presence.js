// Presence client. Talks the room protocol (v2, compact) to the FastAPI server
// (server/presence_server.py). The Cloudflare worker/ still speaks v1 and is
// updated when that path is revived.
//
// Client → server
//   {t:"hello", tz, visitor}          once per connection
//   {t:"ping", still, state}          every CONFIG.pingEveryMs
//   {t:"sit", still?}                 enter (or resume after a reconnect)
//   {t:"out", still}                  the light goes out
// Server → client
//   {t:"hello", id, light:{x,y,z}, s:{a:[[id,x,y,z,ageMs]...], ...counts}}   full room, once
//   {t:"u", a?:[[id,x,y,z,ageMs]...], r?:[id...], ...counts?}               only what changed
//   counts: n sitting, o lights out today, lt/lp longest today ms/place, rc record ms, lm long minute
//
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
  // onState(room)               counts changed: {now, outToday, longestTodayMs, longestTodayTz, recordMs, longMinute}
  // onLights(add, remove, reset) lights changed; add rows are [id, x, y, z, ageMs]
  constructor(url, tz, onState, onOffline, pingEveryMs = 2000, onLights = () => {}) {
    this.url = url; this.tz = tz;
    this.onState = onState; this.onOffline = onOffline; this.onLights = onLights;
    this.pingEveryMs = pingEveryMs;
    this.id = null; this.light = null;
    this.state = "out"; this.still = 0; // not sitting until the visitor enters
    this.room = { now: 0, outToday: 0, longestTodayMs: 0, longestTodayTz: "", recordMs: 0, longMinute: { active: false } };
    this.online = false;
    this._backoff = 1000;
    this._connect();
  }
  _connect() {
    let ws;
    try { ws = new WebSocket(this.url); } catch { return this._retry(); }
    this.ws = ws;
    ws.onopen = () => {
      this.online = true;
      ws.send(JSON.stringify({ t: "hello", tz: this.tz, visitor: visitorId() }));
      // reconnected mid-sit: carry on as the same sit
      if (this.state === "sit") ws.send(JSON.stringify({ t: "sit", still: this.still }));
      this._pump = setInterval(() => this._send({ t: "ping", still: Math.round(this.still), state: this.state }), this.pingEveryMs);
    };
    ws.onmessage = (m) => {
      let msg; try { msg = JSON.parse(m.data); } catch { return; }
      if (msg.t === "hello") { this.id = msg.id; this.light = msg.light; this._busy = null; this._backoff = 1000; this.onOffline(false); this._apply(msg.s || {}, true); }
      else if (msg.t === "busy") this._busy = msg.why;   // room full, or too many from this network
      else if (msg.t === "u") this._apply(msg, false);
      else if (msg.t === "you") this.onYou?.(msg);   // the server's verdict on my sit: {ms, during, pct}
    };
    ws.onclose = () => this._drop();
    ws.onerror = () => { try { ws.close(); } catch {} };
  }
  _apply(m, reset) {
    if (reset || m.a || m.r) this.onLights(m.a || [], m.r || [], reset);
    if ("n" in m) {
      const r = this.room;
      r.now = m.n; r.outToday = m.o; r.longestTodayMs = m.lt; r.longestTodayTz = m.lp; r.recordMs = m.rc;
      r.longMinute = { active: !!m.lm };
      this.onState(r);
    }
  }
  _drop() {
    if (this._pump) clearInterval(this._pump);
    this.online = false;
    this._retry();
  }
  _retry() {
    this.online = false;
    // offline badge says why: "full" (room at capacity), "busy" (this network), or true (lost connection)
    this.onOffline(this._busy || true);
    // a full room: wait longer, and spread retries out so everyone doesn't knock at once
    const wait = this._busy ? 20000 + Math.random() * 40000 : this._backoff;
    setTimeout(() => this._connect(), wait);
    if (!this._busy) this._backoff = Math.min(this._backoff * 2, 15000);
  }
  _send(o) { if (this.online && this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(o)); }
  setStill(ms) { this.still = ms; }
  markOut() { this.state = "out"; this._send({ t: "out", still: Math.round(this.still) }); }
  sitAgain() { this.state = "sit"; this.still = 0; this._send({ t: "sit" }); }
}
