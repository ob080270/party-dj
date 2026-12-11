// AI-DJ relay v3.2: пульт (remote) -> команды -> аудиостанция (station); станция -> статус -> пульты;
// гости (guest) -> заказы песен -> очередь заказов -> станция и пульты;
// гости -> приветствия: (языковая модель для ников) + ElevenLabs -> аудио на станцию.
// Секреты Cloudflare (не в коде): ROOM_KEY, GUEST_KEY, ELEVENLABS_KEY, OPENAI_KEY, ANTHROPIC_KEY.
import { DurableObject } from "cloudflare:workers";
import { key, classifyName, greetingText, tts, writeDialog } from "./greet.js";

const TEXT = { "content-type": "text/plain; charset=utf-8", "access-control-allow-origin": "*" };

// Правила заказов (решения пользователя 08.12)
// повторный заказ той же песни — не раньше чем через 30 мин (this.repeatMs)
const AGE_LIMIT = 2;                     // заявка, прождавшая 2 песни, идёт следующей
const QUEUE_MAX = 12;                    // потолок очереди (решение 02.12)
const NAME_MAX = 30;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/") return new Response("AI-DJ relay v3.2 ok", { headers: TEXT });
    if (url.pathname !== "/ws") return new Response("Not found", { status: 404, headers: TEXT });
    if (request.headers.get("Upgrade") !== "websocket") return new Response("Expected WebSocket", { status: 426, headers: TEXT });
    const role = url.searchParams.get("role");
    const k = (url.searchParams.get("key") || "").trim();
    if (role === "station" || role === "remote") {
      if (!key(env.ROOM_KEY) || k !== key(env.ROOM_KEY)) return new Response("Forbidden", { status: 403, headers: TEXT });
    } else if (role === "guest") {
      if (!key(env.GUEST_KEY) || k !== key(env.GUEST_KEY)) return new Response("Forbidden", { status: 403, headers: TEXT });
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
// название песни: до 80 знаков (имена гостей — до 30)
function cleanTitle(s) {
  return String(s || "").replace(/\s+/g, " ").trim().slice(0, 80);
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
      greetQ: s.greetQ || [],       // [{ id: guestId, at, status: "pending"|"sent", sentAt }]
      greetOn: s.greetOn !== false, // приветствия включены
      greetN: s.greetN || 0,        // счётчик для чередования ведущих и шаблонов
      greetErr: s.greetErr || "",   // последняя ошибка приветствий (для пульта)
      greetInfo: s.greetInfo || "", // последняя удачная генерация (модель, настройки)
      voiceN: s.voiceN || 0,        // чередование Алекс/Мия для UA/RU
      recentJokes: s.recentJokes || [], // последние шутки вечера — модель не повторяет их образы
      now: s.now || null,           // v3.2: что звучит сейчас { title, at } — показывается гостям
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
    return { type: "orders", queue: q, orderable: list, danceBlock: st.danceBlock, enabled: st.enabled, now: st.now, at: now };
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

  // ---------- приветствия ----------
  greetState() {
    const st = this.st;
    const pending = st.greetQ.map((q) => {
      const g = st.guests[q.id] || {};
      return { name: g.name || "?", lang: g.lang || "ru", kind: g.kind || "?", status: q.status };
    });
    return { type: "greetState", on: st.greetOn, pending, error: st.greetErr, info: st.greetInfo, guests: Object.keys(st.guests).length, at: Date.now() };
  }
  pushGreetState() { const g = this.greetState(); this.broadcast("remote", g); this.broadcast("station", g); }

  // language model decides: ordinary name / nickname with a joke / skip
  async prepareGuest(id) {
    await this.load();
    const g = this.st.guests[id];
    if (!g) return;
    const res = await classifyName(this.env, g.greetName || g.name, g.lang || "ru", g.voice, this.st.recentJokes);
    await this.load();
    const g2 = this.st.guests[id];
    if (!g2) return;
    g2.kind = res.kind; g2.joke = res.joke || ""; g2.by = res.by;
    if (g2.joke) this.st.recentJokes = this.st.recentJokes.concat(g2.joke).slice(-12);
    if (res.kind === "skip") this.st.greetQ = this.st.greetQ.filter((q) => q.id !== id);
    if (res.errors && res.errors.length && (key(this.env.OPENAI_KEY) || key(this.env.ANTHROPIC_KEY))) this.st.greetErr = "Модель: " + res.errors.join("; ");
    await this.save();
    this.pushGreetState();
  }

  // build clips for guests of one language group -> [{ text, b64, voice, ids }]
  // one clip per (language, host): Alex's guests get Claude's jokes, Mia's guests — OpenAI's
  async makeClips(list) {
    const st = this.st, clips = [];
    const order = [["ua", "alex"], ["ua", "mia"], ["ru", "alex"], ["ru", "mia"], ["de", "mia"], ["de", "alex"]];
    for (const [lang, voice] of order) {
      const group = list.filter((x) => (x.lang || "ru") === lang && (x.voice || (lang === "de" ? "mia" : "alex")) === voice);
      if (!group.length) continue;
      const n = st.greetN++;
      const text = greetingText(group.map((g) => ({ name: g.name, joke: g.joke })), lang, n);
      const a = await tts(this.env, text, voice, lang);
      clips.push({ text, b64: a.b64, voice, lang, ids: group.map((g) => g.id), names: group.map((g) => g.name) });
      st.greetInfo = `${a.model}, ${a.settings}`;
      if (clips.length >= 4) break;
    }
    return clips;
  }

  async serveGreeting(ws, reqId) {
    await this.load();
    const st = this.st, now = Date.now();
    // a batch that the station never confirmed goes back to the queue after 5 min
    st.greetQ.forEach((q) => { if (q.status === "sent" && now - (q.sentAt || 0) > 300000) q.status = "pending"; });
    if (!st.greetOn) { this.reply(ws, { type: "greet", reqId, clips: [], reason: "off" }); return; }
    // wait for the language model (nickname check) — up to 25 s after registration; no rush, quality first
    const ready = (q) => { const g = st.guests[q.id]; return g && (g.kind || now - (g.at || q.at || 0) > 35000); };
    const batch = st.greetQ.filter((q) => q.status === "pending" && ready(q)).slice(0, 8);
    if (!batch.length) { this.reply(ws, { type: "greet", reqId, clips: [] }); return; }
    batch.forEach((q) => { q.status = "sent"; q.sentAt = now; });
    await this.save();
    const list = batch.map((q) => { const g = st.guests[q.id]; return { id: q.id, name: g.greetName || g.name, lang: g.lang, voice: g.voice, joke: g.kind === "nick" ? g.joke : "" }; });
    try {
      const clips = await this.makeClips(list);
      st.greetErr = "";
      await this.save();
      this.reply(ws, { type: "greet", reqId, clips });
    } catch (e) {
      batch.forEach((q) => { q.status = "pending"; });
      st.greetErr = String(e.message || e);
      await this.save();
      this.reply(ws, { type: "greet", reqId, clips: [], error: st.greetErr });
    }
    this.pushGreetState();
  }

  async testGreeting(name, lang, voice) {
    await this.load();
    const res = await classifyName(this.env, name, lang, voice, this.st.recentJokes);
    if (res.joke) { await this.load(); this.st.recentJokes = this.st.recentJokes.concat(res.joke).slice(-12); }
    try {
      const clips = await this.makeClips([{ id: "test", name, lang, voice, joke: res.kind === "nick" ? res.joke : "" }]);
      this.st.greetErr = res.errors && res.errors.length && (key(this.env.OPENAI_KEY) || key(this.env.ANTHROPIC_KEY)) ? "Модель: " + res.errors.join("; ") : "";
      await this.save();
      this.broadcast("station", { type: "greet", reqId: "test", test: true, clips, kind: res.kind, by: res.by });
      this.broadcast("remote", { type: "greetTestResult", ok: true, kind: res.kind, by: res.by, voice, note: (res.errors || []).join("; "), text: clips.map((c) => c.text).join(" | ") });
    } catch (e) {
      this.st.greetErr = String(e.message || e);
      await this.save();
      this.broadcast("remote", { type: "greetTestResult", ok: false, error: this.st.greetErr });
    }
    this.pushGreetState();
  }

  // ---------- объявления: записка продюсера -> диалог Алекса и Мии -> голос -> станция ----------
  async annDraft(a) {
    const note = String(a.note || "").trim().slice(0, 600);
    const langs = ["ru+de", "ua+de", "ru", "ua", "de"].includes(a.langs) ? a.langs : "ru+de";
    const who = ["both", "alex", "mia"].includes(a.who) ? a.who : "both";
    const id = String(a.id || "").slice(0, 40);
    if (!note) { this.broadcast("remote", { type: "annDraft", id, ok: false, error: "пустая записка" }); return; }
    const res = await writeDialog(this.env, note, langs, who, String(a.prev || "").slice(0, 1500));
    if (!res.lines.length) { this.broadcast("remote", { type: "annDraft", id, ok: false, error: "модель не ответила: " + res.errors.join("; ") }); return; }
    this.broadcast("remote", { type: "annDraft", id, ok: true, lines: res.lines, by: res.by, note: res.errors.join("; ") });
  }

  async annSay(a) {
    const id = String(a.id || "").slice(0, 40);
    const lines = (Array.isArray(a.lines) ? a.lines : []).slice(0, 8)
      .map((l) => ({ who: l && l.who === "alex" ? "alex" : "mia", lang: l && ["ru", "ua", "de"].includes(l.lang) ? l.lang : "ru", text: String((l && l.text) || "").trim().slice(0, 300) }))
      .filter((l) => l.text);
    const state = (o) => this.broadcast("remote", { type: "annState", id, ...o });
    if (!lines.length) { state({ state: "error", error: "нет реплик" }); return; }
    if (!this.online("station")) { state({ state: "error", error: "аудиостанция не на связи" }); return; }
    try {
      // озвучка по две реплики параллельно (у ElevenLabs Starter ограничено число одновременных запросов)
      const clips = new Array(lines.length);
      let info = "";
      for (let i = 0; i < lines.length; i += 2) {
        const part = lines.slice(i, i + 2);
        const res = await Promise.all(part.map((l) => tts(this.env, l.text, l.who, l.lang)));
        res.forEach((r, k) => { const l = part[k]; clips[i + k] = { b64: r.b64, voice: l.who, lang: l.lang, text: l.text }; info = `${r.model}, ${r.settings}`; });
      }
      this.broadcast("station", { type: "announce", id, clips });
      state({ state: "sent", info });
    } catch (e) {
      state({ state: "error", error: String(e.message || e) });
    }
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
      server.send(JSON.stringify(this.greetState()));
    } else if (role === "station") {
      server.send(JSON.stringify({ type: "hello", remotes: this.online("remote") }));
      server.send(JSON.stringify(this.publicState()));
      server.send(JSON.stringify(this.greetState()));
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
      if (cmd === "greetEnable" || cmd === "greetClear" || cmd === "greetTest") {
        await this.load();
        if (cmd === "greetEnable") this.st.greetOn = !!(msg.args && msg.args.on);
        if (cmd === "greetClear") this.st.greetQ = [];
        await this.save();
        this.pushGreetState();
        this.reply(ws, { type: "ack", id: msg.id || null, delivered: 1 });
        if (cmd === "greetTest") {
          const a = msg.args || {};
          const name = cleanName(a.name) || "Оксана", lang = ["ru", "ua", "de"].includes(a.lang) ? a.lang : "ru";
          const voice = a.voice === "alex" || a.voice === "mia" ? a.voice : (lang === "de" ? "mia" : "alex");
          const job = this.testGreeting(name, lang, voice);
          if (this.ctx.waitUntil) this.ctx.waitUntil(job);
        }
        return;
      }
      if (cmd === "annDraft" || cmd === "annSay") {
        this.reply(ws, { type: "ack", id: msg.id || null, delivered: 1 });
        const a = msg.args || {};
        if (cmd === "annSay") this.broadcast("remote", { type: "annState", id: String(a.id || "").slice(0, 40), state: "tts" });
        const job = cmd === "annDraft" ? this.annDraft(a) : this.annSay(a);
        if (this.ctx.waitUntil) this.ctx.waitUntil(job);
        return;
      }
      if (cmd === "ordersEnable" || cmd === "ordersDrop" || cmd === "ordersReset") {
        await this.load();
        if (cmd === "ordersEnable") this.st.enabled = !!(msg.args && msg.args.on);
        if (cmd === "ordersDrop") { const f = msg.args && msg.args.file; this.st.queue = this.st.queue.filter((r) => r.file !== f); }
        if (cmd === "ordersReset") { this.st.queue = []; this.st.orderable = {}; this.st.guests = {}; this.st.seq = 0; this.st.danceBlock = false; this.st.greetQ = []; this.st.greetErr = ""; this.st.recentJokes = []; }
        await this.save();
        this.pushOrders();
        this.pushGreetState();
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
      if (msg.type === "annEvent") { // станция: объявление ждёт / звучит / прозвучало
        this.broadcast("remote", { type: "annState", id: String(msg.id || "").slice(0, 40), state: String(msg.state || "").slice(0, 20), error: msg.error ? String(msg.error).slice(0, 200) : undefined });
        return;
      }
      if (msg.type === "greetReq") {
        const job = this.serveGreeting(ws, String(msg.reqId || ""));
        if (this.ctx.waitUntil) this.ctx.waitUntil(job);
        return;
      }
      if (msg.type === "greetDone") {
        await this.load();
        const ids = Array.isArray(msg.ids) ? msg.ids : [];
        this.st.greetQ = this.st.greetQ.filter((q) => !ids.includes(q.id));
        ids.forEach((id) => { if (this.st.guests[id]) this.st.guests[id].greeted = Date.now(); });
        await this.save();
        this.pushGreetState();
        return;
      }
      if (msg.type === "track") {
        // станция начала новую песню: { seq, file, title, ord (песня _Ord), order (это заказ), dance (танцевальный блок) }
        await this.load();
        const st = this.st;
        st.seq = Math.max(st.seq, Number(msg.seq) || st.seq + 1);
        st.danceBlock = !!msg.dance;
        // «сейчас звучит» для гостей (трек-диалоги …_Intro не показываем)
        st.now = msg.file && !/_intro/i.test(msg.file) ? { title: cleanTitle(msg.title || String(msg.file).replace(/\.[^.]+$/, "")) || "", at: Date.now() } : null;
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
          this.st.orderable[msg.file] = { title: cleanTitle(msg.title || msg.file) || msg.file, lastPlayed: Date.now() };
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
        // { guestId?, name, lang?, confirm? }
        const name = cleanName(msg.name);
        const lang = ["ru", "ua", "de"].includes(msg.lang) ? msg.lang : "ru";
        let id = typeof msg.guestId === "string" ? msg.guestId.slice(0, 40) : "";
        if (id && st.guests[id]) {
          if (["ru", "ua", "de"].includes(msg.lang)) { st.guests[id].lang = msg.lang; await this.save(); }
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
        // who greets this guest: Mia speaks German; UA/RU guests alternate between Alex and Mia
        const voice = lang === "de" ? "mia" : ((st.voiceN = (st.voiceN || 0) + 1) % 2 ? "alex" : "mia");
        st.guests[id] = { name: finalName, greetName: name, lang, voice, at: Date.now() };
        st.greetQ.push({ id, at: Date.now(), status: "pending" });
        await this.save();
        att.guestId = id; ws.serializeAttachment(att);
        this.reply(ws, { type: "joined", guestId: id, name: finalName, restored: false });
        this.broadcast("remote", { type: "guestJoined", name: finalName });
        this.sendGuestState(ws);
        this.pushGreetState();
        const job = this.prepareGuest(id);
        if (this.ctx.waitUntil) this.ctx.waitUntil(job);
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
