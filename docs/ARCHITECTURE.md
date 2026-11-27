# The Quiet Room — Tech & Architecture Plan

## Pieces

```
browser (static frontend)  <—— wss ——>  presence server  <—— REST (optional) ——>  Supabase
 index.html + js/*                    FastAPI flavor (server/)  OR  Worker flavor (worker/)
```

- **Frontend**: single static page, ES modules, no build step. `three` via import map
  (CDN-pinned; vendor locally if you want offline dev). Mirrors the Elara pattern
  (single HTML/JS/CSS app; GSAP/Lottie/canvas-confetti already in your vocabulary).
- **Presence server (primary)**: FastAPI + uvicorn, one process serves static files,
  `/ws` (room protocol), `/api/stats`, `/og`. Deploys to Railway exactly like Elara's
  backend (`Procfile` included).
- **Presence server (scale flavor)**: Cloudflare Worker + one Durable Object
  (`worker/`), same wire protocol. This is the viral-spike path: Durable Objects give
  you hibernation, automatic fan-out, and near-zero idle cost. Switch by changing
  `CONFIG.wsUrl` (or route the worker on your domain for same-origin).
- **Persistence (optional)**: Supabase via REST only, like Elara. Table:
  ```sql
  create table quiet_stats (id int primary key, record_ms bigint default 0, hours_total float8 default 0);
  insert into quiet_stats (id) values (1);
  ```
  Set `SUPABASE_URL` + `SUPABASE_KEY` env vars. Without them the room runs in-memory
  (records reset on redeploy — acceptable for v1).

## The room protocol (both backends, byte-identical)

Client → server
| message | when | fields |
|---|---|---|
| `hello` | on connect | `tz` (IANA timezone, used for "a stranger in Osaka") |
| `ping`  | every 2 s while connected | `still` (ms), `state`: `"sit"` or `"out"` |
| `out`   | once, when the light goes out | `still` (final ms) |
| `sit`   | re-enter after a summary | — |

Server → client
| message | when | fields |
|---|---|---|
| `hello` | on accept | `id`, `light: {x,y,z}` (server-assigned position), `state` (full frame) |
| `state` | every 2 s (tick) | see below |

`state` frame:
```json
{ "t":"state", "now": 137, "outToday": 18442,
  "lights": [[x,y,z,stillMs], ... up to 150, longest-sitting first],
  "longestTodayMs": 2832000, "longestTodayTz": "Osaka",
  "recordMs": 6214000, "hoursTotal": 412.7,
  "longMinute": { "active": false, "atUtc": "15:30Z" } }
```

## Why it's shaped this way

- **Coarse presence**: clients send 2 s heartbeats; the server broadcasts *counts plus
  a 150-light sample*, never full state. Fan-out cost is flat whether 50 or 50,000
  people are in the room. This is the single most important scaling decision.
- **Elders glow brighter**: the sample sorts by stillness descending, so the lights
  you see are the people who have sat longest. That's the emotional core of the room.
- **Server owns light positions**: assigned on join, stable per connection, so every
  client renders the same constellation.
- **Records are server-side** (`out` and disconnect both count a light-out and check
  the daily/all-time records), so a closed laptop can't lie about the record book.

## Session lifecycle (frontend)

1. Arrival: scene renders behind the entry veil; one tap `enter the quiet` (also
   unlocks WebAudio). A local light spawns immediately; the server-assigned position
   replaces it on `hello`.
2. Sitting: `Stillness` arms after a 2.5 s grace; any mousemove/pointer/touch/wheel/
   keydown/tab-hide/blur ends the sit (sub-pixel mouse jitter ignored). Timer runs
   locally; heartbeats carry it to the server.
3. Out: client sends `out`, light dims and falls over 1.4 s, chime plays, summary
   screen after the fall: duration, "N lights went out while you sat", percentile.
4. Percentile: analytic model `p = 1 − exp(−t/75s)` (median sit ≈ 75 s) capped 1–99.
   Swap for real quantiles later by sending them in the state frame.
5. Sit again: new light, timer reset, `sit` message.

## The long minute

Configured once (`LONG_MINUTE_UTC` = 15:30 UTC = 21:00 IST = 11:00 ET). Both backends
compute `active` from wall-clock UTC each tick; the frontend eases `brighten` 0→1
across the minute (exposure ramp + light bloom + a soft chord). No scheduler needed —
it's derived state, which means zero cron jobs and zero drift.

## Failure modes

| failure | behavior |
|---|---|
| WS drops mid-sit | Local timer keeps running; reconnect with backoff (1→15 s); honest "offline" badge. Nothing faked. |
| DO hibernation (Worker) | Stats in storage, sockets hibernate, 2 s alarm tick resumes. Handled by the platform. |
| Server redeploy (Railway) | All sockets drop; clients reconnect into a fresh room; in-memory records reset unless Supabase is set. Brief and visible. |
| Viral spike | FastAPI flavor: Railway autoscale won't shard websockets — switch `CONFIG.wsUrl` to the Worker. Worker flavor: shard `idFromName("room-"+i)` if one DO gets hot; add an aggregator DO for global stats. |
| Low-end phone | `CONFIG.liteMode`: drops rain particle counts ~65% and skips streak opacity animation. `auto` picks via devicePixelRatio/memory heuristics (wire your own check). |
| Supabase down | Persistence is best-effort; the room never blocks on it. |

## Cost

- Railway flavor: one small instance (~$5/mo) + Supabase free tier.
- Worker flavor: free tier until real concurrency; a loud week costs tens of dollars.
- Domain ~$12/yr. Total v1 burn: near zero.

## What's deliberately not here

No accounts, no names, no chat, no streaks, no push. The purity is the product.
Analytics, if you want them: GoatCounter (library name only), one pageview event.
