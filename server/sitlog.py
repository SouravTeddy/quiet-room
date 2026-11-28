"""
Sit log: one row per finished sit in Supabase (table public.quiet_sits, see schema.sql).

Optional. Without SUPABASE_URL + SUPABASE_PUBLISHABLE_KEY everything here is a no-op
and the room runs exactly the same, in memory.

- Writes never block the room: rows go on a queue and a background thread
  inserts them in small batches.
- On startup the room reads its record book back (all-time longest, today's
  longest, lights out today) so a restart doesn't wipe it.
- Uses the low-privilege PUBLISHABLE key (sb_publishable_...) on the `apikey`
  header. The table lives in the Elara project; schema.sql lets this key only
  insert sits and read three columns of quiet_sits, nothing of Elara's.
  The key still stays on the server; browsers never see it.
"""
import json
import logging
import os
import queue
import re
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib import parse
from urllib import request as urlreq

log = logging.getLogger("quiet.sitlog")


def _load_dotenv():
    """Tiny .env loader for local runs (server/.env). Real env vars win."""
    p = Path(__file__).with_name(".env")
    if not p.exists():
        return
    for line in p.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_load_dotenv()
URL = re.sub(r"/rest/v1/?$", "", os.environ.get("SUPABASE_URL", "").strip().rstrip("/"))  # accept the base URL or the REST URL
KEY = os.environ.get("SUPABASE_PUBLISHABLE_KEY", "")
ENABLED = bool(URL and KEY)
TABLE = f"{URL}/rest/v1/quiet_sits"
UUID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
MIN_SIT_MS = 2500   # shorter than the entry grace: not a real sit

_q: "queue.Queue[dict]" = queue.Queue(maxsize=20000)


def _req(url, *, method="GET", body=None, headers=None, timeout=8):
    h = {"apikey": KEY, "Content-Type": "application/json"}
    if headers:
        h.update(headers)
    data = json.dumps(body).encode() if body is not None else None
    return urlreq.urlopen(urlreq.Request(url, data=data, method=method, headers=h), timeout=timeout)


def record(started_at: float, duration_ms: float, place: str, visitor: str):
    """Queue one finished sit. Cheap, never raises, never blocks."""
    if not ENABLED or duration_ms < MIN_SIT_MS:
        return
    row = {
        "started_at": datetime.fromtimestamp(started_at, timezone.utc).isoformat(),
        "duration_ms": int(min(duration_ms, 86400000)),
        "place": (place or "")[:64] or None,
        "visitor": visitor if visitor and UUID_RE.match(visitor) else None,
    }
    try:
        _q.put_nowait(row)
    except queue.Full:
        log.warning("sit log queue full; dropping a row")


def _writer():
    while True:
        batch = [_q.get()]
        # gather whatever else arrived in the next moment, up to 200 rows
        deadline = time.time() + 2.0
        while len(batch) < 200 and time.time() < deadline:
            try:
                batch.append(_q.get(timeout=max(0.0, deadline - time.time())))
            except queue.Empty:
                break
        for attempt in range(3):
            try:
                _req(TABLE, method="POST", body=batch, headers={"Prefer": "return=minimal"}).close()
                break
            except Exception as e:  # network blip or Supabase hiccup: retry, then give up
                if attempt == 2:
                    log.warning("sit log insert failed (%d rows): %s", len(batch), e)
                time.sleep(1.5 * (attempt + 1))


def start():
    if not ENABLED:
        log.info("sit log off (set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY to turn it on)")
        return
    threading.Thread(target=_writer, name="sitlog-writer", daemon=True).start()
    log.info("sit log on -> %s", TABLE)


def load_records() -> dict:
    """Record book from the table. Empty dict if off or unreachable."""
    if not ENABLED:
        return {}
    out = {}
    midnight = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    since = parse.quote(midnight.isoformat())
    try:
        with _req(f"{TABLE}?select=duration_ms&order=duration_ms.desc&limit=1") as r:
            rows = json.loads(r.read())
        out["record_ms"] = rows[0]["duration_ms"] if rows else 0
        with _req(f"{TABLE}?select=duration_ms,place&ended_at=gte.{since}&order=duration_ms.desc&limit=1") as r:
            rows = json.loads(r.read())
        out["longest_today_ms"] = rows[0]["duration_ms"] if rows else 0
        out["longest_today_tz"] = (rows[0].get("place") or "") if rows else ""
        with _req(f"{TABLE}?select=duration_ms&ended_at=gte.{since}&limit=1", headers={"Prefer": "count=exact"}) as r:
            total = r.headers.get("Content-Range", "*/0").split("/")[-1]
        out["out_today"] = int(total) if total.isdigit() else 0
        log.info("record book loaded: %s", out)
    except Exception as e:
        log.warning("couldn't load the record book (starting fresh): %s", e)
    return out


def load_today_durations(max_rows: int = 100000) -> list:
    """Today's sit lengths (ms), for percentiles. Pages through the API (1000 rows a page)."""
    if not ENABLED:
        return []
    midnight = datetime.now(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0)
    since = parse.quote(midnight.isoformat())
    out, page = [], 1000
    try:
        while len(out) < max_rows:
            url = f"{TABLE}?select=duration_ms&ended_at=gte.{since}&order=ended_at.asc&limit={page}&offset={len(out)}"
            with _req(url) as r:
                rows = json.loads(r.read())
            out.extend(int(x["duration_ms"]) for x in rows)
            if len(rows) < page:
                break
        log.info("loaded %d of today's sits for percentiles", len(out))
    except Exception as e:
        log.warning("couldn't load today's sits (percentiles start fresh): %s", e)
    return out


def load_total_ms(max_rows: int = 500000) -> int:
    """Sum of every logged sit (ms), for the all-time hours figure. Pages through the table."""
    if not ENABLED:
        return 0
    total, n, page = 0, 0, 1000
    try:
        while n < max_rows:
            with _req(f"{TABLE}?select=duration_ms&order=ended_at.asc&limit={page}&offset={n}") as r:
                rows = json.loads(r.read())
            total += sum(int(x["duration_ms"]) for x in rows)
            n += len(rows)
            if len(rows) < page:
                break
        log.info("all-time: %d sits, %.1f hours", n, total / 3.6e6)
    except Exception as e:
        log.warning("couldn't load the all-time total: %s", e)
    return total
