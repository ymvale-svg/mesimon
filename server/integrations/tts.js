'use strict';
/**
 * 🔊 הקראה בעברית (Text to Speech) — לשיחה הקולית עם הבוט ("אפיון — שיחה קולית עם הבוט.md").
 *
 * OpenAI (‎OPENAI_API_KEY‎ — אותו מפתח של התמלול): ‎/v1/audio/speech‎, MP3.
 *   המודל: ‎OPENAI_TTS_MODEL‎ (ברירת מחדל ‎gpt-4o-mini-tts‎) · הקול: ‎OPENAI_TTS_VOICE‎ (ברירת מחדל ‎ash‎).
 * בלי מפתח — ‎isEnabled() === false‎, והדפדפן מקריא בעצמו (‎speechSynthesis‎, איכות לפי המכשיר).
 * ‎speakPcm‎ — PCM גולמי לשיחת וואטסאפ (‎wa-calls.js‎).
 * הטקסט לא נשמר — נשלח להקראה, והשמע חוזר ישר לשיחה.
 */
const URL = 'https://api.openai.com/v1/audio/speech';
const key = () => String(process.env.OPENAI_API_KEY ?? '').trim();
const model = () => String(process.env.OPENAI_TTS_MODEL ?? '').trim() || 'gpt-4o-mini-tts';
const voice = () => String(process.env.OPENAI_TTS_VOICE ?? '').trim() || 'ash';
const MAX_CHARS = 1500;

const INSTRUCTIONS = 'דבר בעברית ישראלית טבעית, כמו מזכיר אדיב ויעיל בשיחת טלפון: בקצב של שיחה רגילה בין אנשים — שוטף ולא איטי, חם וענייני, בלי הפסקות ארוכות ובלי הדגשות מוגזמות.';
/*
 * 🔊 הקול של השיחה (‎opts‎, ‎voice-host.js‎ ‎applyVoice‎): ‎speed‎ 0.8–1.6 (ברירת מחדל 1.15 — הקצב של אנשים; 1 נשמע איטי),
 * ‎gender‎ — ‎female‎ / ‎male‎ (קול אחר), ‎style‎ — מה שהעובד ביקש ("יותר שמח"), נוסף להנחיה.
 */
const VOICES = { female: 'coral', male: 'ash' };
function body(input, opts = {}, format) {
  const speed = Math.min(1.6, Math.max(0.8, Number(opts.speed) || 1.15));
  const pace = speed >= 1.3 ? ' דבר מהר.' : speed <= 0.95 ? ' דבר לאט וברור.' : '';
  const style = opts.style ? ` ${String(opts.style).slice(0, 200)}` : '';
  return JSON.stringify({ model: model(), voice: VOICES[opts.gender] || voice(), input, speed, instructions: `${INSTRUCTIONS}${pace}${style}`, response_format: format });
}

const isEnabled = () => Boolean(key());

/** ‎{ buf, mime }‎ — MP3 של הטקסט. נכשל — זורק (מי שקורא עובר להקראה בדפדפן) */
async function speak(text, opts = {}) {
  if (!isEnabled()) throw new Error('ההקראה אינה מוגדרת (OPENAI_API_KEY)');
  const input = String(text ?? '').trim().slice(0, MAX_CHARS);
  if (!input) throw new Error('אין מה להקריא');
  const res = await fetch(URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${key()}`, 'content-type': 'application/json' },
    body: body(input, opts, 'mp3'),
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok) throw new Error(`OpenAI (הקראה) החזיר ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return { buf: Buffer.from(await res.arrayBuffer()), mime: 'audio/mpeg' };
}

/** ‎{ pcm, rate }‎ — PCM גולמי (24kHz מונו ‎Int16LE‎) לשיחת וואטסאפ, בלי פענוח MP3 */
async function speakPcm(text, opts = {}) {
  if (!isEnabled()) throw new Error('ההקראה אינה מוגדרת (OPENAI_API_KEY)');
  const input = String(text ?? '').trim().slice(0, MAX_CHARS);
  if (!input) throw new Error('אין מה להקריא');
  const res = await fetch(URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${key()}`, 'content-type': 'application/json' },
    body: body(input, opts, 'pcm'),
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok) throw new Error(`OpenAI (הקראה) החזיר ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return { pcm: Buffer.from(await res.arrayBuffer()), rate: 24000 };
}

/*
 * ⚡ ‎{ stream, mime }‎ — MP3 בזרם: הדפדפן מתחיל להשמיע מהבייטים הראשונים, בלי לחכות לקובץ כולו (17.12.26, ישראל:
 * "שיחה כמו בין אנשים — מקסימום שנייה"). ‎stream‎ — ‎ReadableStream‎ של ‎fetch‎. נכשל לפני שהתחיל — זורק.
 */
async function speakStream(text, opts = {}) {
  if (!isEnabled()) throw new Error('ההקראה אינה מוגדרת (OPENAI_API_KEY)');
  const input = String(text ?? '').trim().slice(0, MAX_CHARS);
  if (!input) throw new Error('אין מה להקריא');
  const res = await fetch(URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${key()}`, 'content-type': 'application/json' },
    body: body(input, opts, 'mp3'),
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok || !res.body) throw new Error(`OpenAI (הקראה) החזיר ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return { stream: res.body, mime: 'audio/mpeg' };
}

module.exports = { isEnabled, speak, speakPcm, speakStream };
