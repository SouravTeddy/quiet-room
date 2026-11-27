// Durable Object holding the global room. Hibernation-safe: sockets are stored
// via state.acceptWebSocket, state lives in storage, the 2s tick runs on alarm.
const LONG_MINUTE_UTC = { h: 15, m: 30 };   // 15:30 UTC = 21:00 IST
const TICK_MS = 2000;
const LIGHT_SAMPLE = 150;

export class QuietRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
    this.stats = { outToday: 0, longestTodayMs: 0, longestTodayTz: "", recordMs: 0, hoursTotal: 0, day: this._today() };
    this.state.blockConcurrencyWhile(async () => {
      const s = await this.state.storage.get("stats");
      if (s) this.stats = { ...this.stats, ...s };
      await this._ensureAlarm();
    });
  }

  _today() { return new Date().toISOString().slice(0, 10); }

  async _ensureAlarm() {
    const a = await this.state.storage.getAlarm();
    if (a === null) await this.state.storage.setAlarm(Date.now() + TICK_MS);
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/stats") {
      return new Response(JSON.stringify(this._frame()), { headers: { "content-type": "application/json" } });
    }
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    const meta = {
      id: crypto.randomUUID().slice(0, 12),
      x: (Math.random() * 12 - 6), y: -1 + Math.random() * 4, z: -4 + Math.random() * 6,
      still: 0, state: "sit", tz: "",
    };
    this.state.acceptWebSocket(server, [meta.id]);
    server.serializeAttachment(meta);
    server.send(JSON.stringify({ t: "hello", id: meta.id, light: { x: meta.x, y: meta.y, z: meta.z }, state: this._frame() }));
    await this._ensureAlarm();
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    const meta = ws.deserializeAttachment() || {};
    if (msg.t === "hello") meta.tz = String(msg.tz || "").slice(0, 64);
    else if (msg.t === "ping") {
      meta.still = Math.max(0, Math.min(Number(msg.still) || 0, 24 * 3600e3));
      meta.state = msg.state === "sit" ? "sit" : "out";
    } else if (msg.t === "out") {
      if (meta.state === "sit") { this.stats.outToday++; this._record(meta.still, meta.tz); }
      meta.state = "out";
    } else if (msg.t === "sit") { meta.state = "sit"; meta.still = 0; }
    ws.serializeAttachment(meta);
  }

  async webSocketClose(ws) {
    const meta = ws.deserializeAttachment() || {};
    if (meta.state === "sit") { this.stats.outToday++; this._record(meta.still, meta.tz); }
    await this.state.storage.put("stats", this.stats);
  }
  async webSocketError(ws) { try { ws.close(); } catch {} }

  _record(still, tz) {
    if (still > this.stats.longestTodayMs) {
      this.stats.longestTodayMs = Math.floor(still);
      this.stats.longestTodayTz = (tz || "").split("/").pop().replace("_", " ");
    }
    if (still > this.stats.recordMs) this.stats.recordMs = Math.floor(still);
  }

  _frame() {
    const metas = this.state.getWebSockets().map(ws => ws.deserializeAttachment() || {});
    const sitting = metas.filter(m => m.state === "sit").sort((a, b) => b.still - a.still);
    const now = new Date();
    return {
      t: "state",
      now: sitting.length,
      outToday: this.stats.outToday,
      lights: sitting.slice(0, LIGHT_SAMPLE).map(m => [+m.x.toFixed(2), +m.y.toFixed(2), +m.z.toFixed(2), Math.floor(m.still)]),
      longestTodayMs: this.stats.longestTodayMs,
      longestTodayTz: this.stats.longestTodayTz,
      recordMs: this.stats.recordMs,
      hoursTotal: +this.stats.hoursTotal.toFixed(3),
      longMinute: {
        active: now.getUTCHours() === LONG_MINUTE_UTC.h && now.getUTCMinutes() === LONG_MINUTE_UTC.m,
        atUtc: `${String(LONG_MINUTE_UTC.h).padStart(2, "0")}:${String(LONG_MINUTE_UTC.m).padStart(2, "0")}Z`,
      },
    };
  }

  async alarm() {
    // daily rollover
    if (this._today() !== this.stats.day) {
      this.stats.day = this._today();
      this.stats.outToday = 0;
      this.stats.longestTodayMs = 0;
      this.stats.longestTodayTz = "";
    }
    const sitting = this.state.getWebSockets().filter(ws => (ws.deserializeAttachment() || {}).state === "sit");
    this.stats.hoursTotal += sitting.length * TICK_MS / 3.6e6;
    const frame = JSON.stringify(this._frame());
    for (const ws of this.state.getWebSockets()) {
      try { ws.send(frame); } catch {}
    }
    await this.state.storage.put("stats", this.stats);
    await this.state.storage.setAlarm(Date.now() + TICK_MS);
  }
}
