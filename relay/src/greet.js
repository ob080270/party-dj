// Guest greetings: optional language-model line for nicknames + ElevenLabs text-to-speech.
// All keys come from Cloudflare secrets: ELEVENLABS_KEY (required for audio),
// OPENAI_KEY / ANTHROPIC_KEY (optional, used only to recognise nicknames and write a joke).

export const VOICES = {
  mia: "WrB9jxmmzupZPVyMuH2B",  // Mia_Opening
  alex: "KHy1Jme5QiHD6tHoKWq9", // Alex_Opening_Clean
};
const TTS_MODELS = ["eleven_v4", "eleven_v3", "eleven_multilingual_v2"];
const LANG_CODE = { ru: "ru", ua: "uk", de: "de" };

export const key = (v) => String(v || "").trim();

function pick(arr, n) { return arr[Math.abs(n) % arr.length]; }

// "Оксана", "Оксана и Игорь", "Оксана, Игорь и Света", "Оксана, Игорь, Света и ещё двое"
function joinNames(names, lang) {
  const and = { ru: " и ", ua: " і ", de: " und " }[lang];
  if (names.length === 1) return names[0];
  if (names.length <= 4) return names.slice(0, -1).join(", ") + and + names[names.length - 1];
  const rest = names.length - 3;
  const RU = { 1: "ещё один гость", 2: "ещё двое", 3: "ещё трое", 4: "ещё четверо" };
  const UA = { 1: "ще один гість", 2: "ще двоє", 3: "ще троє", 4: "ще четверо" };
  const more = {
    ru: RU[rest] || `ещё ${rest} гостей`,
    ua: UA[rest] || `ще ${rest} гостей`,
    de: rest === 1 ? "ein weiterer Gast" : `${rest} weitere Gäste`,
  }[lang];
  return names.slice(0, 3).join(", ") + and + more;
}

const ONE = {
  ru: [(n) => `Встречайте — ${n}! Добро пожаловать на нашу вечеринку!`,
       (n) => `К нам присоединился новый гость — ${n}! Рады видеть!`,
       (n) => `${n}, привет! Хорошо, что вы с нами!`],
  ua: [(n) => `Зустрічайте — ${n}! Ласкаво просимо на нашу вечірку!`,
       (n) => `До нас приєднався новий гість — ${n}! Раді бачити!`,
       (n) => `${n}, привіт! Як добре, що ви з нами!`],
  de: [(n) => `Herzlich willkommen, ${n}! Schön, dass du da bist!`,
       (n) => `Ein neuer Gast ist da — ${n}! Willkommen auf unserer Party!`,
       (n) => `Hallo ${n}! Toll, dass du mit uns feierst!`],
};
const MANY = {
  ru: [(n) => `Друзья, к нам присоединились ${n}! Добро пожаловать!`,
       (n) => `Нас становится больше! Встречайте: ${n}! Рады вам!`],
  ua: [(n) => `Друзі, до нас приєдналися ${n}! Ласкаво просимо!`,
       (n) => `Нас стає більше! Зустрічайте: ${n}! Раді вам!`],
  de: [(n) => `Liebe Freunde, ${n} sind jetzt bei uns! Herzlich willkommen!`,
       (n) => `Wir werden immer mehr! Willkommen, ${n}!`],
};

// guests: [{ name, joke }] of one language -> text of one clip
export function greetingText(guests, lang, n) {
  const names = guests.map((g) => g.name);
  const base = names.length === 1 ? pick(ONE[lang], n)(names[0]) : pick(MANY[lang], n)(joinNames(names, lang));
  const jokes = guests.map((g) => g.joke).filter(Boolean).slice(0, 2);
  return [base].concat(jokes).join(" ");
}

// ---------- language model: real name or a character nickname? ----------
const SYSTEM = `You help Alex and Mia, two friendly AI hosts of a Christmas and New Year party (guests speak Russian, Ukrainian and German).
A guest has just registered under a name. Decide:
- "person": an ordinary human first name or a normal short/pet form of it (Оксана, Igor, Sveta, Maxim, Lena). No joke.
- "nick": not a person's name but a character, object or playful nickname (Баба Яга, Человек-паук, Веточка сакуры, Чебурашка, Хозяин мира). Write ONE short, warm, witty sentence (max 20 words) in the requested language about this character arriving at our party. The hosts have ALREADY welcomed the guest by name right before your sentence, so do NOT start with a greeting or welcome words and do not repeat the name at the start — go straight to the joke (e.g. for Баба Яга: "Ступу можно оставить у входа — парковка для метёл и ступ сегодня бесплатная!"). Joke about the character, never about the person. Lively, not robotic. Build the joke on something specific to THIS character (its story, habits, famous details), not on generic party props: avoid garlands, Christmas tree decorations, snowflakes dancing and "the moment you walked in" openings unless the character itself is about them. No politics, no alcohol, no food.
- "skip": rude, obscene, political or about real politicians/religious leaders.
Answer with JSON only: {"kind":"person"|"nick"|"skip","joke":"..."}`;

async function withTimeout(p, ms) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error("timeout")), ms); })]).finally(() => clearTimeout(t));
}

function parseJson(text) {
  const m = String(text || "").match(/\{[\s\S]*\}/);
  if (!m) return null;
  try {
    const j = JSON.parse(m[0]);
    if (!["person", "nick", "skip"].includes(j.kind)) return null;
    return { kind: j.kind, joke: j.kind === "nick" ? String(j.joke || "").slice(0, 200) : "" };
  } catch (e) { return null; }
}

async function askOpenAI(env, user) {
  const k = key(env.OPENAI_KEY);
  if (!k) throw new Error("no OPENAI_KEY");
  const r = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${k}` },
    body: JSON.stringify({
      model: key(env.OPENAI_MODEL) || "gpt-6-luna",
      messages: [{ role: "system", content: SYSTEM }, { role: "user", content: user }],
      response_format: { type: "json_object" },
    }),
  });
  if (!r.ok) throw new Error(`OpenAI ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  return parseJson(j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content);
}

async function askClaude(env, user) {
  const k = key(env.ANTHROPIC_KEY);
  if (!k) throw new Error("no ANTHROPIC_KEY");
  const r = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": k, "anthropic-version": "2023-06-01" },
    body: JSON.stringify({
      model: key(env.ANTHROPIC_MODEL) || "claude-opus-5-5",
      max_tokens: 1024, system: SYSTEM,
      messages: [{ role: "user", content: user }],
    }),
  });
  if (!r.ok) throw new Error(`Claude ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  // newer models may put other blocks (e.g. thinking) before the text: take the text block
  const t = (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  const res = parseJson(t);
  if (!res) throw new Error(`Claude: no JSON (stop ${j.stop_reason}, blocks ${(j.content || []).map((b) => b.type).join(",")}): ${t.slice(0, 120)}`);
  return res;
}

// -> { kind, joke, by } ; never throws (falls back to "person")
// host: "alex" -> Claude first, "mia" -> OpenAI first (override with LLM_ALEX / LLM_MIA = claude|openai)
export async function classifyName(env, name, lang, host, recent) {
  if (key(env.LLM_MOCK)) { // local tests only: names with a space or "-" are treated as nicknames
    return /[\s-]/.test(name) ? { kind: "nick", joke: "(шутка про " + name + ")", by: "mock" } : { kind: "person", joke: "", by: "mock" };
  }
  let user = `Name: "${name}". Language for the joke: ${{ ru: "Russian", ua: "Ukrainian", de: "German" }[lang]}.`;
  // jokes already heard tonight: the hall remembers them, so no repeated images or sentence patterns
  if (recent && recent.length) user += `\nJokes already used tonight (do not reuse their images, objects or sentence pattern):\n- ${recent.join("\n- ")}`;
  const pref = host === "alex" ? (key(env.LLM_ALEX) || "claude") : host === "mia" ? (key(env.LLM_MIA) || "openai") : key(env.LLM_ORDER);
  const order = pref === "claude" ? [["claude", askClaude], ["openai", askOpenAI]] : [["openai", askOpenAI], ["claude", askClaude]];
  const errors = [];
  for (const [by, fn] of order) {
    try {
      const res = await withTimeout(fn(env, user), 15000);
      if (res) return { ...res, by, errors };
      errors.push(`${by}: bad answer`);
    } catch (e) { errors.push(`${by}: ${e.message}`); }
  }
  return { kind: "person", joke: "", by: "template", errors };
}

// ---------- ElevenLabs ----------
function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

// -> { b64, model } ; throws with a readable message
export async function tts(env, text, voice, lang) {
  if (key(env.TTS_MOCK)) return { b64: key(env.TTS_MOCK), model: "mock", settings: "mock" }; // local tests only
  const k = key(env.ELEVENLABS_KEY);
  if (!k) throw new Error("нет ключа ELEVENLABS_KEY");
  const models = key(env.TTS_MODEL) ? [key(env.TTS_MODEL)] : TTS_MODELS;
  let last = "";
  for (const model of models) {
    // first try the working profile (stability 25 %, similarity 90 %), then the voice's stored settings
    const variants = [{ stability: 0.25, similarity_boost: 0.9 }, null];
    for (const vs of variants) {
      const body = { text, model_id: model };
      if (model !== "eleven_multilingual_v2") body.language_code = LANG_CODE[lang] || undefined;
      if (vs) body.voice_settings = vs;
      const r = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICES[voice]}?output_format=mp3_44100_64`, {
        method: "POST",
        headers: { "content-type": "application/json", "xi-api-key": k, accept: "audio/mpeg" },
        body: JSON.stringify(body),
      });
      if (r.ok) return { b64: toBase64(await r.arrayBuffer()), model, settings: vs ? "25/90" : "голос по умолчанию" };
      last = `${model}: ${r.status} ${(await r.text()).slice(0, 160)}`;
      if (r.status === 401 || r.status === 403) throw new Error(`ElevenLabs отклонил ключ (${r.status}) — проверьте ELEVENLABS_KEY`);
      if (r.status === 429) throw new Error("ElevenLabs: слишком много запросов или закончились кредиты (429)");
    }
  }
  throw new Error(`ElevenLabs: ${last}`);
}
