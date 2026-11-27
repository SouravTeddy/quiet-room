// The Quiet Room - Cloudflare Worker + Durable Object flavor (viral-scale path).
// Same wire protocol as server/presence_server.py. Deploy:
//   npm i -g wrangler && wrangler login && wrangler deploy
// Then point the frontend CONFIG.wsUrl at wss://<your-worker>.workers.dev/ws
// (or route the worker on your domain and keep same-origin).
import { QuietRoom } from "./room.js";
export { QuietRoom };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket")
        return new Response("expected websocket", { status: 426 });
      // one global room. For spikes, shard: idFromName("room-" + (hash % N))
      // and have clients join their shard; aggregate stats in a second DO.
      const id = env.ROOM.idFromName("global");
      return env.ROOM.get(id).fetch(request);
    }
    if (url.pathname === "/api/stats") {
      const id = env.ROOM.idFromName("global");
      return env.ROOM.get(id).fetch(new Request(new URL("/stats", url), request));
    }
    return new Response("quiet room presence worker", { status: 200 });
  },
};
