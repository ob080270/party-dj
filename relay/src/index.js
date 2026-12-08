// AI-DJ relay v2: пульт (remote) -> команды -> аудиостанция (station); станция -> статус -> пульты;
// гости (guest) -> заказы песен -> очередь заказов -> станция и пульты.
// Ключи ROOM_KEY (станция, пульт) и GUEST_KEY (гости) — секреты Cloudflare
// (npx wrangler secret put ROOM_KEY / GUEST_KEY), не в коде.
import { DurableObject } from "cloudflare:workers";

const TEXT = { "content-type": "text/plain; charset=utf-8", "access-control-allow-origin": "*" };

// Правила заказов (решения пользователя 08.12)
// повторный заказ той же песни — не раньше чем через 30 мин (this.repeatMs)
const AGE_LIMIT = 2;                     // заявка, прождавшая 2 песни, идёт следующей
const QUEUE_MAX = 12;                    // потолок очереди (решение 02.12)
const NAME_MAX = 30;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/") return new Response("AI-DJ relay v2 ok", { headers: TEXT });
    if (url.pathname !== "/ws") return new Response("Not found", { status: 404, headers: TEXT });
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426, headers: TEXT });
    const role = url.searchParams.get("role");
    const key = url.searchParams.get("key");
    if (role === "station" || role === "remote") {
      if (!env.ROOM_KEY || key !== env.ROOM_KEY) return new Response("Forbidden", { status: 403, headers: TEXT });
    } else if (role === "guest") {
      if (!env.GUEST_KEY || key !== env.GUEST_KEY) return new Response("Forbidden", { status: 403, headers: TEXT });
    } else {
      return new Response("Bad role", { status: 400, headers: TEXT });
    }
    const room = (url.searchParams.get("room") || "party").slice(0, 40);
    const stub = env.ROOM.get(env.ROOM.idFromName(room));
    return stub.fetch(request);
  },
};

function cleanName(s) {
  return String(s || "").replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
}
function nameKey(s) {
  return cleanName(s).toLowerCase().replace(/ё/g, "е");
}

export class PartyRoom extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // "ping" -> "pong" без пробуждения объекта: телефоны так проверяют, жива ли связь
    this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    this.repeatMs = (Number(env.REPEAT_BLOCK_MIN) || 30) * 60000; // для тестов можно задать в .dev.vars
    this.st = null; // состояние заказов, загружается из хранилища при первом обращении
  }

  // ---------- состояние заказов ----------
  async load() {
    if (this.st) return this.st;
    const s = (await this.ctx.storage.get("orders")) || {};
    this.st = {
      guests: s.guests || {},       // guestId -> { name, at }
      orderable: s.orderable || {}, // file -> { title, lastPlayed }
      queue: s.queue || [],         // [{ file, title, group, at, by: [guestId...] }]
      seq: s.seq || 0,              // номер текущей песни на станции (растёт с каждой песней)
      danceBlock: !!s.danceBlock,   // сейчас танцевальный блок (заказы ждут)
      enabled: s.enabled !== false, // заказы включены (администратор может выключить)
    };
    return this.st;
  }
  async save() {
    await this.ctx.storage.put("orders", this.st);
  }

  sortedQueue() {
    const st = this.st;
    return st.queue.slice().sort((a, b) => {
      const agedA = st.seq - a.group >= AGE_LIMIT ? 1 : 0;
      const agedB = st.seq - b.group >= AGE_LIMIT ? 1 : 0;
      if (agedA !== agedB) return agedB - agedA;     // прождавшие 2 песни — вперёд
      if (a.group !== b.group) return a.group - b.group; // раньше поданные группы — раньше
      if (a.by.length !== b.by.length) return b.by.length - a.by.length; // внутри группы — по голосам
      return a.at - b.at;                             // при равенстве — по времени
    });
  }

  publicState() {
    const st = this.st, now = Date.now();
    const q = this.sortedQueue().map((r) => ({
      file: r.file, title: r.title, votes: r.by.length,
      names: r.by.map((id) => (st.guests[id] || {}).name || "гость"),
    }));
    const inQueue = new Set(st.queue.map((r) => r.file));
    const list = Object.keys(st.orderable).map((file) => {
      const o = st.orderable[file];
      const left = o.lastPlayed ? Math.max(0, this.repeatMs - (now - o.lastPlayed)) : 0;
      return { file, title: o.title, recentMin: left ? Math.ceil(left / 60000) : 0, queued: inQueue.has(file) };
    }).sort((a, b) => a.title.localeCompare(b.title, "ru"));
    return { type: "orders", queue: q, orderable: list, danceBlock: st.danceBlock, enabled: st.enabled, at: now };
  }

  // активная заявка гостя — заявка, которую он подал сам (первым) и которая ещё не прозвучала
  activeOf(guestId) {
    return this.st.queue.find((r) => r.by[0] === guestId) || null;
  }

  sendGuestState(ws) {
    const { guestId } = ws.deserializeAttachment() || {};
    const pub = this.publicState();
    if (guestId) {
      const mine = this.activeOf(guestId);
      pub.me = {
        guestId, name: (this.st.guests[guestId] || {}).name || "",
        active: mine ? mine.file : null,
        voted: this.st.queue.filter((r) => r.by.includes(guestId)).map((r) => r.file),
      };
    }
    try { ws.send(JSON.stringify(pub)); } catch (e) { /* закрыт */ }
  }

  pushOrders() {
    const pub = JSON.stringify(this.publicState());
    for (const tag of ["station", "remote"]) {
      for (const w of this.ctx.getWebSockets(tag)) { try { w.send(pub); } catch (e) {} }
    }
    for (const w of this.ctx.getWebSockets("guest")) this.sendGuestState(w);
  }

  // ---------- соединения ----------
  async fetch(request) {
    const role = new URL(request.url).searchParams.get("role");
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server, [role]);
    server.serializeAttachment({ role, since: Date.now() });
    await this.load();

    if (role === "remote") {
      const lastStatus = (await this.ctx.storage.get("lastStatus")) || null;
      server.send(JSON.stringify({ type: "hello", stationOnline: this.online("station") > 0, lastStatus }));
      server.send(JSON.stringify(this.publicState()));
    } else if (role === "station") {
      server.send(JSON.stringify({ type: "hello", remotes: this.online("remote") }));
      server.send(JSON.stringify(this.publicState()));
      this.broadcast("remote", { type: "presence", stationOnline: true });
    } else {
      server.send(JSON.stringify({ type: "hello", stationOnline: this.online("station") > 0 }));
      this.sendGuestState(server);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  online(tag, except) {
    return this.ctx.getWebSockets(tag).filter((w) => w !== except).length;
  }

  broadcast(tag, obj) {
    const s = JSON.stringify(obj);
    for (const ws of this.ctx.getWebSockets(tag)) {
      try { ws.send(s); } catch (e) { /* сокет уже закрыт */ }
    }
  }

  reply(ws, obj) {
    try { ws.send(JSON.stringify(obj)); } catch (e) {}
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== "string" || message.length > 60000) return;
    let msg;
    try { msg = JSON.parse(message); } catch (e) { return; }
    const att = ws.deserializeAttachment() || {};
    const role = att.role;

    if (role === "remote" && msg.type === "cmd") {
      const cmd = String(msg.cmd || "").slice(0, 40);
      // команды заказов выполняет сам посредник
      if (cmd === "ordersEnable" || cmd === "ordersDrop" || cmd === "ordersReset") {
        await this.load();
        if (cmd === "ordersEnable") this.st.enabled = !!(msg.args && msg.args.on);
        if (cmd === "ordersDrop") { const f = msg.args && msg.args.file; this.st.queue = this.st.queue.filter((r) => r.file !== f); }
        if (cmd === "ordersReset") { this.st.queue = []; this.st.orderable = {}; this.st.guests = {}; this.st.seq = 0; this.st.danceBlock = false; }
        await this.save();
        this.pushOrders();
        this.reply(ws, { type: "ack", id: msg.id || null, delivered: 1 });
        return;
      }
      const out = { type: "cmd", cmd, id: msg.id || null, args: msg.args ?? null, at: Date.now() };
      this.broadcast("station", out);
      this.reply(ws, { type: "ack", id: out.id, delivered: this.online("station") });
      return;
    }

    if (role === "station") {
      if (msg.type === "status" || msg.type === "result") {
        const out = { ...msg, at: Date.now() };
        if (msg.type === "status") await this.ctx.storage.put("lastStatus", out);
        this.broadcast("remote", out);
        return;
      }
      if (msg.type === "track") {
        // станция начала новую песню: { seq, file, title, ord (песня _Ord), order (это заказ), dance (танцевальный блок) }
        await this.load();
        const st = this.st;
        st.seq = Math.max(st.seq, Number(msg.seq) || st.seq + 1);
        st.danceBlock = !!msg.dance;
        if (msg.order && msg.file) {
          const r = st.queue.find((x) => x.file === msg.file);
          st.queue = st.queue.filter((x) => x.file !== msg.file);
          if (r) this.broadcast("remote", { type: "orderPlaying", file: msg.file, names: r.by.map((id) => (st.guests[id] || {}).name || "гость") });
        }
        await this.save();
        this.pushOrders();
        return;
      }
      if (msg.type === "played") {
        // песня _Ord доиграла (или прозвучала значимую часть) — становится доступной для заказа
        await this.load();
        if (msg.file) {
          this.st.orderable[msg.file] = { title: cleanName(msg.title || msg.file).slice(0, 80) || msg.file, lastPlayed: Date.now() };
          await this.save();
          this.pushOrders();
        }
        return;
      }
      return;
    }

    if (role === "guest") {
      await this.load();
      const st = this.st;
      if (msg.type === "join") {
        // { guestId?, name, confirm? }
        const name = cleanName(msg.name);
        let id = typeof msg.guestId === "string" ? msg.guestId.slice(0, 40) : "";
        if (id && st.guests[id]) {
          att.guestId = id; ws.serializeAttachment(att);
          this.reply(ws, { type: "joined", guestId: id, name: st.guests[id].name, restored: true });
          this.sendGuestState(ws);
          return;
        }
        if (!name) { this.reply(ws, { type: "error", code: "noName" }); return; }
        const existing = Object.keys(st.guests).find((g) => nameKey(st.guests[g].name) === nameKey(name));
        if (existing && !msg.confirm) {
          this.reply(ws, { type: "nameExists", name: st.guests[existing].name });
          return;
        }
        if (existing && msg.confirm === "same") {
          att.guestId = existing; ws.serializeAttachment(att);
          this.reply(ws, { type: "joined", guestId: existing, name: st.guests[existing].name, restored: true });
          this.sendGuestState(ws);
          return;
        }
        // новый гость (или другой человек с тем же именем — тогда имя с номером)
        let finalName = name;
        if (existing) {
          let n = 2;
          while (Object.values(st.guests).some((g) => nameKey(g.name) === nameKey(name + " " + n))) n++;
          finalName = name + " " + n;
        }
        id = id || ("g" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8));
        st.guests[id] = { name: finalName, at: Date.now() };
        await this.save();
        att.guestId = id; ws.serializeAttachment(att);
        this.reply(ws, { type: "joined", guestId: id, name: finalName, restored: false });
        this.broadcast("remote", { type: "guestJoined", name: finalName });
        this.sendGuestState(ws);
        return;
      }

      const guestId = att.guestId;
      if (!guestId || !st.guests[guestId]) { this.reply(ws, { type: "error", code: "notJoined" }); return; }

      if (msg.type === "order" || msg.type === "vote") {
        const file = String(msg.file || "");
        if (!st.enabled) { this.reply(ws, { type: "error", code: "disabled" }); return; }
        const existingReq = st.queue.find((r) => r.file === file);
        if (existingReq) {
          // песня уже заказана — это голос «+1», в лимит не входит
          if (!existingReq.by.includes(guestId)) existingReq.by.push(guestId);
          await this.save();
          this.reply(ws, { type: "ok", code: "voted", file });
          this.pushOrders();
          return;
        }
        if (msg.type === "vote") { this.reply(ws, { type: "error", code: "notInQueue" }); return; }
        const o = st.orderable[file];
        if (!o) { this.reply(ws, { type: "error", code: "notOrderable" }); return; }
        if (o.lastPlayed && Date.now() - o.lastPlayed < this.repeatMs) {
          this.reply(ws, { type: "error", code: "recent", minutes: Math.ceil((this.repeatMs - (Date.now() - o.lastPlayed)) / 60000) });
          return;
        }
        if (this.activeOf(guestId)) { this.reply(ws, { type: "error", code: "limit" }); return; }
        if (st.queue.length >= QUEUE_MAX) { this.reply(ws, { type: "error", code: "full" }); return; }
        st.queue.push({ file, title: o.title, group: st.seq, at: Date.now(), by: [guestId] });
        await this.save();
        this.reply(ws, { type: "ok", code: "ordered", file });
        this.broadcast("remote", { type: "guestOrdered", name: st.guests[guestId].name, title: o.title });
        this.pushOrders();
        return;
      }

      if (msg.type === "unvote") {
        const file = String(msg.file || "");
        const r = st.queue.find((x) => x.file === file);
        if (r) {
          r.by = r.by.filter((g) => g !== guestId);
          if (!r.by.length) st.queue = st.queue.filter((x) => x !== r);
          await this.save();
          this.pushOrders();
        }
        return;
      }

      if (msg.type === "get") { this.sendGuestState(ws); return; }
    }
  }

  async webSocketClose(ws, code, reason) {
    const { role } = ws.deserializeAttachment() || {};
    try { ws.close(code, reason); } catch (e) { /* уже закрыт */ }
    if (role === "station" && this.online("station", ws) === 0) {
      this.broadcast("remote", { type: "presence", stationOnline: false });
      this.broadcast("guest", { type: "presence", stationOnline: false });
    }
  }

  async webSocketError(ws) {
    return this.webSocketClose(ws, 1011, "error");
  }
}
