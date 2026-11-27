"""
The Quiet Room - presence server (FastAPI flavor).

One process serves the static frontend AND the /ws room protocol, matching the
Elara pattern (FastAPI on Railway, single app). State is in-memory by default;
optionally persists records to Supabase via REST (same pattern as Elara).

Run local:   pip install fastapi "uvicorn[standard]" websockets
             uvicorn presence_server:app --host 0.0.0.0 --port 8000
             open http://localhost:8000
Deploy:      Railway -> start command: uvicorn presence_server:app --host 0.0.0.0 --port $PORT
             Point your domain at it. WSS is automatic behind Railway's TLS.

Protocol: see docs/ARCHITECTURE.md (same as the Cloudflare Worker flavor).
"""
import asyncio
import json
import os
import time
import uuid
from datetime import datetime, timezone
from pathlib import Path
from urllib import request as urlreq

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, PlainTextResponse
from fastapi.staticfiles import StaticFiles

import sitlog

ROOT = Path(__file__).resolve().parent.parent  # project root (serves index.html)

LONG_MINUTE_UTC = (15, 30)          # hour, minute UTC; 15:30 UTC = 21:00 IST
TICK_SECONDS = 2.0
LIGHT_SAMPLE = 150                  # lights shown: the longest-sitting people
COUNTS_EVERY = 2                    # counts go out every 2nd tick (4 s); lights every tick


app = FastAPI()


class Room:
    """One global room. For a viral spike, shard by scene+index; see ARCHITECTURE.md."""

    def __init__(self):
        self.clients = {}           # ws -> dict(id, x, y, z, still, state, last_seen, tz)
        self.out_today = 0
        self.longest_today_ms = 0
        self.longest_today_tz = ""
        self.record_ms = 0
        self.hours_total = 0.0
        self._day = self._today()
        self._task = None
        self._next_id = 0
        self.shown = {}             # id -> client: the lights every browser currently has
        self._tick = 0
        self._last_counts = None
        self._load()

    @staticmethod
    def _today():
        return datetime.now(timezone.utc).date().isoformat()

    def _load(self):
        # record book survives restarts when the Supabase sit log is on
        rec = sitlog.load_records()
        self.record_ms = rec.get("record_ms", 0)
        self.longest_today_ms = rec.get("longest_today_ms", 0)
        self.longest_today_tz = rec.get("longest_today_tz", "")
        self.out_today = rec.get("out_today", 0)

    def _rollover_if_new_day(self):
        if self._today() != self._day:
            self._day = self._today()
            self.out_today = 0
            self.longest_today_ms = 0
            self.longest_today_tz = ""

    def _long_minute_active(self):
        now = datetime.now(timezone.utc)
        h, m = LONG_MINUTE_UTC
        return now.hour == h and now.minute == m

    # ---- what browsers receive ---------------------------------------------
    # Protocol (v2, small on purpose; bandwidth is the main running cost):
    #   hello  {t:"hello", id, light:{x,y,z}, s:{...snapshot}}       once, on connect
    #   update {t:"u", a:[[id,x,y,z,ageMs]...], r:[id...], ...counts}  every tick, only what changed
    # A light's position and age are sent once, when it appears; each browser
    # ages it locally. Counts ride along every COUNTS_EVERY ticks when they change.
    def _sitting(self):
        return [c for c in self.clients.values() if c["state"] == "sit"]

    def _top(self):
        # the longest-sitting people (earliest start first)
        s = [c for c in self._sitting() if c["sit_started"]]
        s.sort(key=lambda c: c["sit_started"])
        return s[:LIGHT_SAMPLE]

    @staticmethod
    def _row(c, now):
        return [c["id"], round(c["x"], 2), round(c["y"], 2), round(c["z"], 2), int((now - c["sit_started"]) * 1000)]

    def _counts(self):
        return {
            "n": len(self._sitting()),
            "o": self.out_today,
            "lt": self.longest_today_ms,
            "lp": self.longest_today_tz,
            "rc": self.record_ms,
            "lm": 1 if self._long_minute_active() else 0,
        }

    def snapshot(self):
        now = time.time()
        return {"a": [self._row(c, now) for c in self.shown.values()], **self._counts()}

    def state_frame(self):
        """Readable full state, for /api/stats only (browsers get the compact protocol)."""
        h, m = LONG_MINUTE_UTC
        now = time.time()
        return {
            "now": len(self._sitting()),
            "outToday": self.out_today,
            "lights": [self._row(c, now) for c in self._top()],
            "longestTodayMs": self.longest_today_ms,
            "longestTodayTz": self.longest_today_tz,
            "recordMs": self.record_ms,
            "hoursTotal": round(self.hours_total, 3),
            "longMinute": {"active": self._long_minute_active(), "atUtc": f"{h:02d}:{m:02d}Z"},
        }

    def _update(self):
        """What changed since last tick, or None."""
        self._tick += 1
        now = time.time()
        top = {c["id"]: c for c in self._top()}
        add = [self._row(c, now) for i, c in top.items() if i not in self.shown]
        rm = [i for i in self.shown if i not in top]
        self.shown = top
        msg = {}
        if add: msg["a"] = add
        if rm: msg["r"] = rm
        if self._tick % COUNTS_EVERY == 0:
            counts = self._counts()
            if counts != self._last_counts:
                msg.update(counts)
                self._last_counts = counts
        if not msg:
            return None
        msg["t"] = "u"
        return msg

    async def broadcast_loop(self):
        while True:
            await asyncio.sleep(TICK_SECONDS)
            self._rollover_if_new_day()
            self.hours_total += len(self._sitting()) * TICK_SECONDS / 3600.0
            msg = self._update()
            if not msg or not self.clients:
                continue
            frame = json.dumps(msg, separators=(",", ":"))
            dead = []
            for ws in list(self.clients):
                try:
                    await ws.send_text(frame)
                except Exception:
                    dead.append(ws)
            for ws in dead:
                self.clients.pop(ws, None)

    def _new_id(self):
        self._next_id += 1
        return format(self._next_id, "x")   # short ids keep messages small

    def join(self, ws):
        client = {
            "id": self._new_id(),
            # elliptical field of lights: foreground low, background higher
            "x": (uuid.uuid4().int % 1200 - 600) / 100.0,   # -6..6
            "y": -1.0 + (uuid.uuid4().int % 400) / 100.0,   # -1..3
            "z": -4.0 + (uuid.uuid4().int % 600) / 100.0,   # -4..2
            "still": 0, "state": "out", "tz": "", "visitor": "", "sit_started": None,
            "last_seen": time.time(),
        }
        self.clients[ws] = client
        return client

    def leave(self, ws, count_as_out=True):
        c = self.clients.pop(ws, None)
        if c and count_as_out and c["state"] == "sit":
            self.light_out(c)

    def light_out(self, c):
        """A sit ended (the visitor moved, or left). Count it, log it, check records."""
        c["state"] = "out"
        self.out_today += 1
        self._record(c["still"], c["tz"])
        place = (c["tz"] or "").split("/")[-1].replace("_", " ").lower()
        sitlog.record(c["sit_started"] or (time.time() - c["still"] / 1000), c["still"], place, c["visitor"])

    def _record(self, still_ms, tz):
        if still_ms > self.longest_today_ms:
            self.longest_today_ms = int(still_ms)
            self.longest_today_tz = (tz or "").split("/")[-1].replace("_", " ")
        if still_ms > self.record_ms:
            self.record_ms = int(still_ms)


room = Room()


@app.on_event("startup")
async def startup():
    sitlog.start()
    room._task = asyncio.create_task(room.broadcast_loop())


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await ws.accept()
    client = room.join(ws)
    await ws.send_text(json.dumps({
        "t": "hello", "id": client["id"],
        "light": {"x": client["x"], "y": client["y"], "z": client["z"]},
        "s": room.snapshot(),
    }, separators=(",", ":")))
    try:
        while True:
            raw = await ws.receive_text()
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            t = msg.get("t")
            if t == "hello":
                client["tz"] = str(msg.get("tz", ""))[:64]
                client["visitor"] = str(msg.get("visitor", ""))[:36].lower()
            elif t == "ping":
                client["still"] = max(0, min(float(msg.get("still", 0)), 24 * 3600e3))
                client["state"] = "sit" if msg.get("state") == "sit" else "out"
                client["last_seen"] = time.time()
            elif t == "out":
                if client["state"] == "sit":
                    client["still"] = max(client["still"], min(float(msg.get("still", 0) or 0), 24 * 3600e3))
                    room.light_out(client)
            elif t == "sit":
                resume = max(0.0, min(float(msg.get("still", 0) or 0), 24 * 3600e3))
                client["state"] = "sit"
                client["still"] = resume
                client["sit_started"] = time.time() - resume / 1000
    except WebSocketDisconnect:
        pass
    finally:
        room.leave(ws)


@app.get("/api/stats")
async def stats():
    return room.state_frame()


@app.get("/og")
async def og(d: int = 0, n: int = 0, p: int = 0):
    # SVG share card for link previews. X/Twitter cards prefer PNG; for that,
    # render PNG with satori + @resvg/resvg-wasm (library names only, fetch
    # them yourself) in the Worker flavor, or swap this for a static og.png.
    mins, secs = divmod(d // 1000, 60)
    svg = f"""<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630">
<rect width="1200" height="630" fill="#0b1020"/>
<circle cx="980" cy="140" r="60" fill="#ffb35c" opacity="0.9"/>
<circle cx="180" cy="200" r="8" fill="#ffb35c" opacity="0.7"/>
<circle cx="320" cy="120" r="6" fill="#ffb35c" opacity="0.5"/>
<circle cx="700" cy="90" r="7" fill="#ffb35c" opacity="0.6"/>
<text x="72" y="430" font-family="Georgia, serif" font-style="italic" font-size="84" fill="#ffd9a0">{mins}:{secs:02d}</text>
<text x="74" y="490" font-family="Georgia, serif" font-style="italic" font-size="34" fill="#e8e4da">still, with {n} strangers</text>
<text x="74" y="545" font-family="Menlo, monospace" font-size="24" fill="#8a94b0">calmer than {p}% of today's visitors</text>
</svg>"""
    return PlainTextResponse(svg, media_type="image/svg+xml")


# static frontend LAST so /ws, /api, /og win
app.mount("/", StaticFiles(directory=str(ROOT), html=True), name="static")
