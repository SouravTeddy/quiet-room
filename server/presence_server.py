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

ROOT = Path(__file__).resolve().parent.parent  # project root (serves index.html)

LONG_MINUTE_UTC = (15, 30)          # hour, minute UTC; 15:30 UTC = 21:00 IST
TICK_SECONDS = 2.0
LIGHT_SAMPLE = 150                  # max lights broadcast per state frame

SUPABASE_URL = os.environ.get("SUPABASE_URL")      # optional persistence
SUPABASE_KEY = os.environ.get("SUPABASE_KEY")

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
        self._load()

    @staticmethod
    def _today():
        return datetime.now(timezone.utc).date().isoformat()

    def _load(self):
        if not (SUPABASE_URL and SUPABASE_KEY):
            return
        try:
            req = urlreq.Request(
                f"{SUPABASE_URL}/rest/v1/quiet_stats?id=eq.1&select=*",
                headers={"apikey": SUPABASE_KEY, "Authorization": f"Bearer {SUPABASE_KEY}"},
            )
            with urlreq.urlopen(req, timeout=5) as r:
                rows = json.loads(r.read())
            if rows:
                self.record_ms = rows[0].get("record_ms", 0)
                self.hours_total = rows[0].get("hours_total", 0.0)
        except Exception:
            pass  # persistence is best-effort; the room works without it

    def _save(self):
        if not (SUPABASE_URL and SUPABASE_KEY):
            return
        try:
            body = json.dumps({"id": 1, "record_ms": self.record_ms,
                               "hours_total": round(self.hours_total, 4)}).encode()
            req = urlreq.Request(
                f"{SUPABASE_URL}/rest/v1/quiet_stats", data=body, method="POST",
                headers={"apikey": SUPABASE_KEY, "Authorization": f"Bearer {SUPABASE_KEY}",
                         "Content-Type": "application/json", "Prefer": "resolution=merge-duplicates"},
            )
            urlreq.urlopen(req, timeout=5).close()
        except Exception:
            pass

    def _rollover_if_new_day(self):
        if self._today() != self._day:
            self._day = self._today()
            self.out_today = 0
            self.longest_today_ms = 0
            self.longest_today_tz = ""
            self._save()

    def _long_minute_active(self):
        now = datetime.now(timezone.utc)
        h, m = LONG_MINUTE_UTC
        return now.hour == h and now.minute == m

    def state_frame(self):
        sitting = [c for c in self.clients.values() if c["state"] == "sit"]
        sitting.sort(key=lambda c: -c["still"])          # elders first
        lights = [[round(c["x"], 2), round(c["y"], 2), round(c["z"], 2), int(c["still"])]
                  for c in sitting[:LIGHT_SAMPLE]]
        h, m = LONG_MINUTE_UTC
        return {
            "t": "state",
            "now": len(sitting),
            "outToday": self.out_today,
            "lights": lights,
            "longestTodayMs": self.longest_today_ms,
            "longestTodayTz": self.longest_today_tz,
            "recordMs": self.record_ms,
            "hoursTotal": round(self.hours_total, 3),
            "longMinute": {"active": self._long_minute_active(), "atUtc": f"{h:02d}:{m:02d}Z"},
        }

    async def broadcast_loop(self):
        while True:
            await asyncio.sleep(TICK_SECONDS)
            self._rollover_if_new_day()
            sitting_now = sum(1 for c in self.clients.values() if c["state"] == "sit")
            self.hours_total += sitting_now * TICK_SECONDS / 3600.0
            if not self.clients:
                continue
            frame = json.dumps(self.state_frame())
            dead = []
            for ws in list(self.clients):
                try:
                    await ws.send_text(frame)
                except Exception:
                    dead.append(ws)
            for ws in dead:
                self.clients.pop(ws, None)

    def join(self, ws):
        client = {
            "id": uuid.uuid4().hex[:12],
            # elliptical field of lights: foreground low, background higher
            "x": (uuid.uuid4().int % 1200 - 600) / 100.0,   # -6..6
            "y": -1.0 + (uuid.uuid4().int % 400) / 100.0,   # -1..3
            "z": -4.0 + (uuid.uuid4().int % 600) / 100.0,   # -4..2
            "still": 0, "state": "sit", "tz": "", "last_seen": time.time(),
        }
        self.clients[ws] = client
        return client

    def leave(self, ws, count_as_out=True):
        c = self.clients.pop(ws, None)
        if c and count_as_out and c["state"] == "sit":
            self.out_today += 1
            self._record(c["still"], c["tz"])

    def _record(self, still_ms, tz):
        if still_ms > self.longest_today_ms:
            self.longest_today_ms = int(still_ms)
            self.longest_today_tz = (tz or "").split("/")[-1].replace("_", " ")
        if still_ms > self.record_ms:
            self.record_ms = int(still_ms)
            self._save()


room = Room()


@app.on_event("startup")
async def startup():
    room._task = asyncio.create_task(room.broadcast_loop())


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await ws.accept()
    client = room.join(ws)
    await ws.send_text(json.dumps({
        "t": "hello", "id": client["id"],
        "light": {"x": client["x"], "y": client["y"], "z": client["z"]},
        "state": room.state_frame(),
    }))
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
            elif t == "ping":
                client["still"] = max(0, min(float(msg.get("still", 0)), 24 * 3600e3))
                client["state"] = "sit" if msg.get("state") == "sit" else "out"
                client["last_seen"] = time.time()
            elif t == "out":
                client["state"] = "out"
                room.out_today += 1
                room._record(client["still"], client["tz"])
            elif t == "sit":
                client["state"] = "sit"
                client["still"] = 0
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
