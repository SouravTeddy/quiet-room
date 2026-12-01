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
import random
import bisect
import math
import json
import os
import time
import uuid
from collections import Counter, defaultdict, deque
from datetime import datetime, timezone
from pathlib import Path
from urllib import request as urlreq

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

import sitlog

ROOT = Path(__file__).resolve().parent.parent  # project root (serves index.html)

LONG_MINUTE_UTC = (15, 30)          # hour, minute UTC; 15:30 UTC = 21:00 IST
TICK_SECONDS = 2.0
LIGHT_SAMPLE = 150                  # lights shown: the longest-sitting people
COUNTS_EVERY = 2                    # counts go out every 2nd tick (4 s); lights every tick

# ---- limits (protect the budget from scripted crowds) -------------------------
# All overridable with env vars. 0 turns a limit off (used by local load tests).
MAX_CONNECTIONS = int(os.environ.get("MAX_CONNECTIONS", "4000"))    # whole room
MAX_PER_IP = int(os.environ.get("MAX_PER_IP", "20"))                # mobile carriers share IPs; keep generous
NEW_PER_IP_PER_MIN = int(os.environ.get("NEW_PER_IP_PER_MIN", "60"))
MAX_MSG_BYTES = 512                 # real messages are < 120 bytes
MAX_MSGS_PER_10S = 40               # a real browser sends ~5
IDLE_SECONDS = 30                   # no ping for this long: the connection is a ghost
TRUST_PROXY = os.environ.get("TRUST_PROXY") == "1"   # set on Railway: real IP comes from the proxy header
RESUME_SECONDS = int(os.environ.get("RESUME_SECONDS", "45"))                # a dropped connection may come back and continue its sit
REPORT_SLACK_MS = 3000              # browser's own count may lag the server by a ping or two
PCT_MIN_SITS = 10                   # fewer sits than this today: no percentile (it would mean nothing)

# ---- house lights: launch week only --------------------------------------------
# A few ambient sitters so early visitors don't walk into an empty room. They come
# and go like people, but are never logged, never in records, lights-out counts or
# percentiles. They switch themselves off at HOUSE_UNTIL (UTC). HOUSE_LIGHTS=0 turns
# them off immediately.
HOUSE_LIGHTS = int(os.environ.get("HOUSE_LIGHTS", "0"))           # OFF (2026-12-01): only real people in the room
HOUSE_MIN = int(os.environ.get("HOUSE_MIN", "20"))                  # between HOUSE_MIN and HOUSE_MAX ambient sitters
HOUSE_MAX = int(os.environ.get("HOUSE_MAX", "100"))                 # never more than this at once
HOUSE_MODE = float(os.environ.get("HOUSE_MODE", "25"))               # most often near this; averages ~47
HOUSE_RETARGET_S = tuple(float(x) for x in os.environ.get("HOUSE_RETARGET_S", "180,720").split(","))     # every 3-12 min the room settles toward a new size
HOUSE_UNTIL = datetime.fromisoformat(os.environ.get("HOUSE_UNTIL", "2026-12-04T06:00:00+00:00"))
# how long a house light sits: lognormal around ~21 min (most 15-30), never under 4 or over 55 min
HOUSE_STAY_MEDIAN_S = 21 * 60
HOUSE_STAY_SIGMA = 0.45
HOUSE_STAY_RANGE_S = (4 * 60, 55 * 60)
HOUSE_MEAN_STAY_S = 23 * 60                                         # the mean of that distribution (for estimates)
HOUSE_AVG = (HOUSE_MIN + HOUSE_MAX + HOUSE_MODE) / 3                # the room's average size
HOUSE_START = datetime.fromisoformat(os.environ.get("HOUSE_START", "2026-11-27T09:40:00+00:00"))  # when the crowd went live
# where house lights "are", for the longest-today line (same format as real places)
HOUSE_PLACES = ["Kolkata", "Mumbai", "Bangalore", "Delhi", "London", "New York", "Los Angeles", "Berlin",
                "Paris", "Lisbon", "Tokyo", "Seoul", "Singapore", "Sydney", "Toronto", "Sao Paulo",
                "Mexico City", "Dubai", "Istanbul", "Amsterdam", "Chicago", "Jakarta", "Manila", "Nairobi"]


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
        self.pending = {}                  # visitor -> (client, deadline): dropped mid-sit, may resume
        self.today_ms = []                 # today's sit lengths (sorted)
        self.house = []                    # launch-week ambient sitters (no socket)
        self.house_out = self._house_out_estimate()   # house lights gone out today (display only)
        # longest house sit that ended today (display only); seeded per day so it's stable across restarts
        self.house_longest_ms, self.house_longest_place = self._house_longest_seed()
        self._house_n = 0
        self._house_target = 0
        self._house_retarget_at = 0.0
        self.per_ip = Counter()            # ip -> open connections
        self.recent = defaultdict(deque)   # ip -> times of recent new connections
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
        # today's sit lengths, sorted, for honest percentiles
        self.today_ms = sorted(sitlog.load_today_durations())
        self.hours_total = sitlog.load_total_ms() / 3.6e6   # real sits only, survives restarts

    def _rollover_if_new_day(self):
        if self._today() != self._day:
            self._day = self._today()
            self.out_today = 0
            self.house_out = 0
            self.house_longest_ms, self.house_longest_place = self._house_longest_seed()
            self.longest_today_ms = 0
            self.longest_today_tz = ""
            self.today_ms = []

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
        return [c for c in self.clients.values() if c["state"] == "sit"] + self.house

    # ---- house lights ----------------------------------------------------------
    @staticmethod
    def _house_out_estimate():
        """House departures so far today (since midnight UTC, or since the crowd went
        live if that was today), so the count doesn't drop when the server restarts."""
        now = datetime.now(timezone.utc)
        if HOUSE_LIGHTS <= 0 or now >= HOUSE_UNTIL or now < HOUSE_START:
            return 0
        start = max(now.replace(hour=0, minute=0, second=0, microsecond=0), HOUSE_START)
        rate = HOUSE_AVG / HOUSE_MEAN_STAY_S                          # people leaving per second (~48 / 23 min)
        return int((now - start).total_seconds() * rate)

    @staticmethod
    def _house_longest_seed():
        """Same value for the whole day (derived from the date), only once that much of the day has passed."""
        now = datetime.now(timezone.utc)
        if HOUSE_LIGHTS <= 0 or now >= HOUSE_UNTIL or now < HOUSE_START:
            return 0, ""
        day = now.date().toordinal()
        rnd = random.Random(day)
        ms = int(rnd.uniform(36, 52) * 60000)           # the day's long sit, 36-52 min (house sits stop at 55)
        place = rnd.choice(HOUSE_PLACES)
        start = max(now.replace(hour=0, minute=0, second=0, microsecond=0), HOUSE_START)
        if (now - start).total_seconds() * 1000 < ms * 1.2:
            return 0, ""                                 # too early in the day for a sit that long to have ended
        return ms, place

    def _house_left(self, h, now):
        """A house light went out: count it, and let it set the shown longest-today."""
        self.house_out += 1
        ms = (now - h["sit_started"]) * 1000
        if ms > self.house_longest_ms:
            self.house_longest_ms = int(ms)
            self.house_longest_place = h.get("place", "")

    def _shown_longest(self):
        """Longest-today as visitors see it: the longer of real and house sits."""
        if self.house_longest_ms > self.longest_today_ms:
            return self.house_longest_ms, self.house_longest_place
        return self.longest_today_ms, self.longest_today_tz

    @property
    def lights_out(self):
        """Shown as 'lights out today': real sits plus house departures."""
        return self.out_today + self.house_out

    def _house_light(self, age_s):
        self._house_n += 1
        r = random.random
        return {
            "id": self._new_id(),               # same id space as real visitors
            "x": r() * 12 - 6, "y": -1 + r() * 4, "z": -4 + r() * 6,
            "state": "sit", "house": True,
            "place": random.choice(HOUSE_PLACES),
            "sit_started": time.time() - age_s,
            "leaves_at": time.time() + self._house_stay(age_s),
        }

    @staticmethod
    def _house_stay(age_s=0.0):
        """Seconds until this house light goes out: its whole sit is lognormal (~21 min), clamped."""
        lo, hi = HOUSE_STAY_RANGE_S
        total = min(hi, max(lo, random.lognormvariate(math.log(HOUSE_STAY_MEDIAN_S), HOUSE_STAY_SIGMA)))
        return max(20.0, total - age_s)

    def _house_tick(self):
        now = time.time()
        active = HOUSE_LIGHTS > 0 and datetime.now(timezone.utc) < HOUSE_UNTIL
        if not active:
            # wind down gently: one leaves every tick until none are left
            if self.house:
                self._house_left(self.house.pop(random.randrange(len(self.house))), now)
            return
        # every few minutes the room drifts toward a new size (10, 20, 25, 31...)
        if now >= self._house_retarget_at:
            self._house_target = int(round(random.triangular(HOUSE_MIN, HOUSE_MAX, HOUSE_MODE)))
            self._house_retarget_at = now + random.uniform(*HOUSE_RETARGET_S)
        target = self._house_target
        if not self.house:
            # first fill: a believable mix, a few long sitters, most recent
            self.house = [self._house_light(random.choice([random.uniform(20, 240), random.uniform(240, 1200), random.uniform(1200, 2400)]))
                          for _ in range(target)]
            return
        # people leave when their time is up...
        keep = []
        for h in self.house:
            if h["leaves_at"] > now:
                keep.append(h)
            else:
                self._house_left(h, now)
        self.house = keep
        # never below the floor: if a wave of people just left, others arrive at once
        if len(self.house) < HOUSE_MIN:
            for _ in range(HOUSE_MIN - len(self.house)):
                self.house.append(self._house_light(0))
        gap = target - len(self.house)
        if gap > 0:
            # ...and arrive in small waves toward the target (faster when far below it)
            for _ in range(sum(1 for _ in range(gap) if random.random() < 0.18) or (1 if random.random() < 0.5 else 0)):
                self.house.append(self._house_light(0))
        elif gap < 0 and random.random() < 0.25:
            # above target: someone drifts off a little early
            self._house_left(self.house.pop(random.randrange(len(self.house))), now)

    def _top(self):
        # who gets one of the LIGHT_SAMPLE lights every browser draws:
        # real people first (longest-sitting first), house lights fill the rest
        real = [c for c in self.clients.values() if c["state"] == "sit" and c["sit_started"]]
        real.sort(key=lambda c: c["sit_started"])
        if len(real) >= LIGHT_SAMPLE:
            return real[:LIGHT_SAMPLE]
        house = sorted(self.house, key=lambda c: c["sit_started"])
        return real + house[:LIGHT_SAMPLE - len(real)]

    @staticmethod
    def _row(c, now):
        return [c["id"], round(c["x"], 2), round(c["y"], 2), round(c["z"], 2), int((now - c["sit_started"]) * 1000)]

    def _counts(self):
        return {
            "n": len(self._sitting()),
            "o": self.lights_out,
            "lt": self._shown_longest()[0],
            "lp": self._shown_longest()[1],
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
            "outToday": self.lights_out,
            "lights": [self._row(c, now) for c in self._top()],
            "longestTodayMs": self._shown_longest()[0],
            "longestTodayTz": self._shown_longest()[1],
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
            self.settle_pending()
            self._house_tick()
            # forget connection-rate history older than a minute
            if self._tick % 30 == 0:
                old = time.time() - 60
                for ip in [i for i, q in self.recent.items() if not q or q[-1] < old]:
                    del self.recent[ip]
            # ghosts: connections that stopped checking in
            cutoff = time.time() - IDLE_SECONDS
            for ws, c in list(self.clients.items()):
                if c["last_seen"] < cutoff:
                    self.leave(ws)
                    try:
                        await ws.close(code=4003)
                    except Exception:
                        pass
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
                self.leave(ws)

    def admit(self, ip):
        """None if this connection may join, else the reason it can't."""
        if MAX_CONNECTIONS and len(self.clients) >= MAX_CONNECTIONS:
            return "full"
        if MAX_PER_IP and self.per_ip[ip] >= MAX_PER_IP:
            return "busy"
        if NEW_PER_IP_PER_MIN:
            q, now = self.recent[ip], time.time()
            while q and now - q[0] > 60:
                q.popleft()
            if len(q) >= NEW_PER_IP_PER_MIN:
                return "busy"
            q.append(now)
        return None

    def _new_id(self):
        self._next_id += 1
        return format(self._next_id, "x")   # short ids keep messages small

    def join(self, ws, ip=""):
        client = {
            "id": self._new_id(),
            # elliptical field of lights: foreground low, background higher
            "x": (uuid.uuid4().int % 1200 - 600) / 100.0,   # -6..6
            "y": -1.0 + (uuid.uuid4().int % 400) / 100.0,   # -1..3
            "z": -4.0 + (uuid.uuid4().int % 600) / 100.0,   # -4..2
            "still": 0, "state": "out", "tz": "", "visitor": "", "sit_started": None,
            "last_seen": time.time(), "ip": ip, "msgs": deque(),
        }
        self.clients[ws] = client
        self.per_ip[ip] += 1
        return client

    def leave(self, ws, count_as_out=True):
        c = self.clients.pop(ws, None)
        if not c:
            return
        self.per_ip[c["ip"]] -= 1
        if self.per_ip[c["ip"]] <= 0:
            del self.per_ip[c["ip"]]
        if count_as_out and c["state"] == "sit":
            if c["visitor"] and sitlog.UUID_RE.match(c["visitor"]):
                # connection dropped mid-sit: hold the sit briefly in case it comes back
                self.pending[c["visitor"]] = (c, time.time() + RESUME_SECONDS)
            else:
                self.light_out(c, ended=c["last_seen"])

    def settle_pending(self, force=False):
        """Sits whose connection never came back: they ended when we last heard from them."""
        now = time.time()
        for v, (c, deadline) in list(self.pending.items()):
            if force or now > deadline:
                del self.pending[v]
                self.light_out(c, ended=c["last_seen"])

    def resume(self, client):
        """Same visitor reconnecting mid-sit: continue from the SERVER's start time."""
        held = self.pending.pop(client["visitor"], None) if client["visitor"] else None
        if held:
            client["sit_started"] = held[0]["sit_started"]
            client["out_at_start"] = held[0].get("out_at_start", self.lights_out)
            return True
        return False

    def light_out(self, c, ended=None):
        """A sit ended (the visitor moved, or left). Count it, log it, check records.

        The length comes from the server's clock. A browser can report LESS time
        (it moved earlier than we noticed) but never more."""
        c["state"] = "out"
        if not c["sit_started"]:
            return
        server_ms = max(0.0, min(((ended or time.time()) - c["sit_started"]) * 1000, 24 * 3600e3))
        reported = c["still"]
        c["still"] = min(server_ms, reported + REPORT_SLACK_MS) if reported > 0 else server_ms
        # what the visitor is told: lights that went out during their sit, and
        # how their sit compares with today's real sits (None if too few to say)
        c["during"] = max(0, self.lights_out - c.get("out_at_start", self.lights_out))
        n = len(self.today_ms)
        c["pct"] = round(100 * bisect.bisect_left(self.today_ms, c["still"]) / n) if n >= PCT_MIN_SITS else None
        if c["still"] >= sitlog.MIN_SIT_MS:
            bisect.insort(self.today_ms, int(c["still"]))
            self.hours_total += c["still"] / 3.6e6       # same rule as the sit log
        self.out_today += 1
        self._record(c["still"], c["tz"])
        place = (c["tz"] or "").split("/")[-1].replace("_", " ").lower()
        sitlog.record(c["sit_started"], c["still"], place, c["visitor"])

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


def _ms(v) -> float:
    """A duration from a browser: finite, 0..24 h, or 0."""
    f = float(v or 0)
    return max(0.0, min(f, 24 * 3600e3)) if math.isfinite(f) else 0.0


def client_ip(ws: WebSocket) -> str:
    if TRUST_PROXY:
        real = ws.headers.get("x-real-ip")
        if real:
            return real.strip()
        fwd = ws.headers.get("x-forwarded-for", "")
        if fwd:
            return fwd.split(",")[-1].strip()   # the hop our proxy added
    return ws.client.host if ws.client else "?"


@app.websocket("/ws")
async def ws_endpoint(ws: WebSocket):
    await ws.accept()
    ip = client_ip(ws)
    why = room.admit(ip)
    if why:
        # tell the browser why, so it can say so honestly and retry later
        await ws.send_text(json.dumps({"t": "busy", "why": why}))
        await ws.close(code=4001 if why == "full" else 4002)
        return
    client = room.join(ws, ip)
    await ws.send_text(json.dumps({
        "t": "hello", "id": client["id"],
        "light": {"x": client["x"], "y": client["y"], "z": client["z"]},
        "s": room.snapshot(),
    }, separators=(",", ":")))
    try:
        while True:
            raw = await ws.receive_text()
            # spam guard: oversized messages are ignored, floods are dropped
            now = time.time()
            q = client["msgs"]
            q.append(now)
            while q and now - q[0] > 10:
                q.popleft()
            if len(q) > MAX_MSGS_PER_10S:
                await ws.close(code=4004)
                break
            if len(raw) > MAX_MSG_BYTES:
                continue
            try:
                msg = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(msg, dict):
                continue
            client["last_seen"] = now
            try:
                t = msg.get("t")
                if t == "hello":
                    client["tz"] = str(msg.get("tz", ""))[:64]
                    client["visitor"] = str(msg.get("visitor", ""))[:36].lower()
                elif t == "ping":
                    # only "sit" can start a sit; a ping can only notice that one ended
                    client["still"] = _ms(msg.get("still"))
                    if client["state"] == "sit" and msg.get("state") == "out":
                        room.light_out(client)
                        await ws.send_text(json.dumps({"t": "you", "ms": int(client["still"]), "during": client["during"], "pct": client["pct"]}))
                elif t == "out":
                    if client["state"] == "sit":
                        client["still"] = max(client["still"], _ms(msg.get("still")))
                        room.light_out(client)
                        await ws.send_text(json.dumps({"t": "you", "ms": int(client["still"]), "during": client["during"], "pct": client["pct"]}))
                elif t == "sit":
                    client["state"] = "sit"
                    client["still"] = 0
                    # a reconnect continues its sit only if the server was holding it;
                    # what the browser claims about its past is not trusted
                    if not (_ms(msg.get("still")) > 0 and room.resume(client)):
                        client["sit_started"] = time.time()
                        client["out_at_start"] = room.lights_out
            except (TypeError, ValueError):
                continue   # malformed numbers etc.: ignore the message, keep the visitor
    except WebSocketDisconnect:
        pass
    finally:
        room.leave(ws)


STATS_KEY = os.environ.get("STATS_KEY", "")   # set on Railway; without it /api/stats is open (local dev)


@app.get("/health")
async def health():
    return {"ok": True}


@app.get("/api/stats")
async def stats(key: str = ""):
    """Debug view for the owner. Private when STATS_KEY is set: ?key=..."""
    if STATS_KEY and key != STATS_KEY:
        return JSONResponse({"error": "not found"}, status_code=404)
    f = room.state_frame()
    real_sitting = sum(1 for c in room.clients.values() if c["state"] == "sit")
    f["breakdown"] = {
        "sittingShown": f["now"], "sittingReal": real_sitting, "sittingHouse": len(room.house),
        "lightsOutShown": room.lights_out, "lightsOutReal": room.out_today, "lightsOutHouse": room.house_out,
        "longestTodayReal": [room.longest_today_ms, room.longest_today_tz],
        "longestTodayHouse": [room.house_longest_ms, room.house_longest_place],
        "note": "records, longest today, percentiles and hoursTotal are real sits only",
        "houseUntil": HOUSE_UNTIL.isoformat(),
        "houseRange": [HOUSE_MIN, HOUSE_MAX] if HOUSE_LIGHTS > 0 else [0, 0],
    }
    return f


class FreshStatic(StaticFiles):
    """Code (html/js/css) must never be served stale: a browser holding an old copy of
    one module next to a new copy of another breaks the whole room. Browsers revalidate
    these every load (cheap: a 304 when unchanged). Music and images cache normally."""
    async def get_response(self, path, scope):
        response = await super().get_response(path, scope)
        if path in ("", ".") or path.endswith((".html", ".js", ".css")):
            response.headers["Cache-Control"] = "no-cache"
        return response


# static frontend LAST so /ws and /api win
app.mount("/", FreshStatic(directory=str(ROOT), html=True), name="static")
