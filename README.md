# the quiet room

A room full of strangers doing nothing, together. One rule: don't touch anything.

You appear as a dim light in a rainy window at night. So does everyone else.
Move your mouse, press a key, switch tabs — your light goes out. Last longer,
glow brighter. Once a day, every light brightens together for one long minute.

## Run it locally (2 minutes)

```bash
cd server
pip install -r requirements.txt
uvicorn presence_server:app --host 0.0.0.0 --port 8000
# open http://localhost:8000 — open a second browser window to see another light
```

No build step. The frontend is static HTML/JS/CSS (the Elara pattern) with `three`
from a pinned CDN import map. To vendor it instead: `npm i three@0.180.0` and point
the import map at `./node_modules/three/build/three.module.js`.

## Deploy (Railway, same as Elara)

1. New Railway project from this repo (or push `server/` only and serve the statics
   from it — it already does).
2. Start command is in `server/Procfile`: `uvicorn presence_server:app --host 0.0.0.0 --port $PORT`
3. Point your domain. WSS is automatic behind Railway TLS.

## Optional persistence (Supabase, same as Elara)

```sql
create table quiet_stats (id int primary key, record_ms bigint default 0, hours_total float8 default 0);
insert into quiet_stats (id) values (1);
```
Set `SUPABASE_URL` and `SUPABASE_KEY` env vars on Railway. Without them everything
works, records just reset on redeploy.

## Viral-scale path (Cloudflare)

`worker/` is the same protocol as a Worker + Durable Object:
```bash
cd worker && npm i -g wrangler && wrangler login && wrangler deploy
```
Then set `CONFIG.wsUrl` in `js/config.js` to `wss://<worker>.workers.dev/ws`.
Use this the day it pops; the Railway flavor is for launch week.

## Libraries to fetch yourself (names only, per your ask)
- `three` (0.180.0) — the scene. Already wired via CDN import map.
- `fastapi`, `uvicorn[standard]`, `websockets` — presence server (in requirements.txt).
- Optional: `gsap` (UI easing polish), `canvas-confetti` (long-minute moment),
  `satori` + `@resvg/resvg-wasm` (server-rendered PNG OG cards; SVG stub included).

## Tuning
Everything lives in `js/config.js` (copy, timings, the long-minute time) and
`server/presence_server.py` (`LONG_MINUTE_UTC`, tick, sample size).

## Status
- Server: protocol-tested (join/ping/out/sit-again/stats/OG/static) — all passing.
- Frontend: module-graph verified (esbuild bundle, zero errors). WebGL rendering
  untested in CI — open it in a browser; the scene is the part you'll art-direct anyway.
