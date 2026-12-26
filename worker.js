import { DurableObject } from "cloudflare:workers";
const LOBBIES = ["Lobby-1", "Lobby-2", "Lobby-3", "Lobby-4"], MAX = 8;

export class Room extends DurableObject {
  count() { return this.ctx.getWebSockets().length; }
  fetch() {
    if (this.count() >= MAX) return new Response("Full", { status: 429 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(crypto.randomUUID().slice(0, 8));
    return new Response(null, { status: 101, webSocket: client });
  }
  send(from, data) {
    for (const ws of this.ctx.getWebSockets())
      if (ws !== from) try { ws.send(JSON.stringify(data)); } catch {}
  }
  webSocketMessage(ws, msg) {
    if (typeof msg !== "string" || msg.length > 1000) return;
    try { this.send(ws, { ...JSON.parse(msg), id: ws.deserializeAttachment(), gone: false }); } catch {}
  }
  webSocketClose(ws) { this.send(ws, { id: ws.deserializeAttachment(), gone: true }); try { ws.close(); } catch {} }
  webSocketError(ws) { this.webSocketClose(ws); }
}

export class Board extends DurableObject {
  async fetch(req) {
    let top = (await this.ctx.storage.get("top")) || [];
    if (req.method === "POST") {
      const raw = await req.text();
      if (raw.length > 300) return new Response("Too big", { status: 413 });
      let r; try { r = JSON.parse(raw); } catch { return new Response("Bad", { status: 400 }); }
      const name = String(r?.name || "").replace(/[^\w \-]/g, "").trim().slice(0, 16);
      if (!name || !Number.isInteger(r.score) || r.score <= 0 || r.score > 1e6 || !(r.time > 20 && r.time < 3600) || ![0, 1].includes(r.car)) return new Response("Bad", { status: 400 });
      const old = top.find((e) => e.name === name);
      if (!old || r.score > old.score) {
        top = top.filter((e) => e !== old).concat({ name, score: r.score, time: r.time, car: r.car });
        top = top.sort((a, b) => b.score - a.score).slice(0, 20);
        await this.ctx.storage.put("top", top);
      }
    }
    return Response.json(top);
  }
}

export default {
  async fetch(req, env) {
    const path = new URL(req.url).pathname;
    const room = (name) => env.ROOMS.get(env.ROOMS.idFromName(name));
    if (path === "/api/scores") {
      // one board per daily track; yesterday is allowed for runs that cross midnight UTC
      const days = [0, 1].map((k) => new Date(Date.now() - k * 864e5).toISOString().slice(0, 10));
      const d = new URL(req.url).searchParams.get("d") || days[0];
      if (!days.includes(d)) return new Response("Old track", { status: 400 });
      const t = new URL(req.url).searchParams.get("t") || "daily";
      if (!["daily", "hairpin", "sweeper", "plunge"].includes(t)) return new Response("No such track", { status: 400 });
      return env.BOARD.get(env.BOARD.idFromName(t === "daily" ? "daily-" + d : "track-" + t)).fetch(req);
    }
    if (path === "/api/lobbies") {
      const n = await Promise.all(LOBBIES.map((l) => room(l).count()));
      return Response.json(Object.fromEntries(LOBBIES.map((l, i) => [l, n[i]])));
    }
    const m = path.match(/^\/api\/room\/([\w%-]{1,40})$/);
    if (m && req.headers.get("Upgrade") === "websocket") return room(m[1]).fetch(req);
    return env.ASSETS.fetch(req);
  },
};
