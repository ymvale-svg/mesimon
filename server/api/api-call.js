'use strict';
/**
 * 📞 שיחה קולית עם הבוט — הדמיה בדפדפן (‎public/call.html‎), "אפיון — שיחה קולית עם הבוט.md".
 *
 *   POST /api/call/start          — שיחה חדשה מהטלפון שבפרופיל של מי שמחובר ← ‎{ callId, text, tts }‎
 *   (‎/api/call/start‎ עם ‎{ about: 'reply-<id>' }‎ — מהקישור "ביקשת שאתקשר": השיחה נפתחת בהקראת התשובה למייל)
 *   POST /api/call/:id/say        — משפט מתומלל ‎{ text }‎ ← שורות NDJSON תוך כדי (‎{ text, kind }‎), ובסוף ‎{ done, hangup }‎
 *   GET  /api/call/:id/pending    — מה שהבוט אמר ברקע אחרי שהתור נגמר ("שלחתי") ← ‎{ lines }‎
 *   GET  /api/call/line           — 🩺 מצב השיחות בשרת (ספריות, הקראה, תמלול, חיבור ל-Green API, זמן אמת, GitHub) — כן / לא
 *   POST /api/call/:id/end        — ניתוק (סיכום בוואטסאפ)
 *   POST /api/call/tts            — ‎{ text, callId }‎ ← MP3 בקול של השיחה (204 — אין הקראה בשרת; הדפדפן מקריא בעצמו)
 *   GET  /api/call/tts?text&callId — אותו דבר, בזרם (מתחיל לנגן מהבייטים הראשונים)
 *   POST /api/call/realtime       — 🎙️ ‎{ callId }‎ ← מפתח זמני לשיחה בזמן אמת (OpenAI Realtime) ‎{ secret, model }‎; 204 — השיחה הרגילה
 *   POST /api/call/:id/bot        — 🎙️ הכלי ‎ask_bot‎: ‎{ text, heard }‎ (‎heard‎ — התמלול המדויק, קודם) ← ‎{ lines, hangup }‎ (מה שהבוט כתב, נקי)
 *   POST /api/call/:id/heard      — 🎓 ‎{ who: user|voice, text }‎ — לתמליל הלימוד (‎voice-review.js‎)
 *   POST /api/call/:id/may-end    — 🎙️ הכלי ‎end_call‎: ‎{ said }‎ ← ‎{ ok }‎ (רק כשהעובד נפרד במילים)
 *   POST /api/call/:id/voice      — 🎙️ הכלי ‎set_voice‎: ‎{ speed, gender, pause, address }‎ ← ‎{ voice }‎
 *
 * רק מי שברשימת "מי יכול להתקשר" (‎voice_call_users‎ — ריק = מנהל המערכת הראשי בלבד), ורק כעצמו. הבוט עושה
 * הכול כמו בוואטסאפ — שום דבר לא "מדומה": מייל נשלח, דרישה נכתבת (עם אותם אישורים).
 */
const { Readable } = require('node:stream');
const D = require('../core').Db;
const WaCall = require('../whatsapp').WaCall;
const WaCallLine = require('../whatsapp').WaCallLine;
const GitHub = require('../integrations').GitHub;
const Claude = require('../integrations').Claude;
const Tts = require('../integrations').Tts;
const Realtime = require('../integrations').Realtime;
const ReplyWatch = require('../mail').ReplyWatch;
const { badRequest, forbidden, notFound, readJson, sendJson } = require('../core').HttpKit;

const IDLE_MS = 10 * 60 * 1000;
const live = new Map(); // ‎callId‎ → ‎{ call, pending, lastAt }‎

function sweep(now = Date.now()) {
  for (const [id, x] of live) {
    if (now - x.lastAt > IDLE_MS || x.call.ended) { live.delete(id); void WaCall.end(x.call); }
  }
}

function register(router) {
  const caller = (ctx) => {
    const actor = ctx.requireActor();
    if (actor.type !== 'user') throw forbidden();
    if (!WaCall.allowed({ id: actor.id })) throw forbidden('השיחה הקולית עוד בניסיון, ועדיין לא פתוחה עבורך');
    return actor;
  };
  const mine = (ctx) => {
    const actor = caller(ctx);
    const x = live.get(String(ctx.params.id));
    if (!x || x.call.user.id !== actor.id) throw notFound('השיחה הסתיימה');
    x.lastAt = Date.now();
    return x;
  };

  /*
   * 🩺 מצב השיחות בשרת (למי שהשיחה פתוחה לו): הקו בוואטסאפ (הגדרה, ספריות ‎werift‎/‎opusscript‎, הקראה, תמלול, חיבור ל-Green
   * API), שיחה בזמן אמת, והמפתח ל-PR של הלקחים. בלי סודות — רק כן / לא.
   */
  router.get('/api/call/line', async (req, res, ctx) => {
    caller(ctx);
    sendJson(res, 200, {
      line: WaCallLine.status(),
      realtime: { enabled: Boolean(D.getSetting('voice_call_realtime', true)), key: Realtime.isEnabled(), model: Realtime.model() },
      review: { enabled: Boolean(D.getSetting('voice_call_review', true)), github: GitHub.isEnabled(String(D.getSetting('voice_review_repo', '') ?? '')) }
    });
  });

  router.post('/api/call/start', async (req, res, ctx) => {
    const actor = caller(ctx);
    sweep();
    // שיחה קודמת שלא נותקה — מסתיימת
    for (const [id, x] of live) if (x.call.user.id === actor.id) { live.delete(id); await WaCall.end(x.call); }
    const phone = D.get('SELECT phone FROM users WHERE id = ?', actor.id)?.phone;
    if (!phone) throw badRequest('אין טלפון בפרופיל שלך — הבוט מזהה אותך לפיו. הוסיפו אותו בפרופיל ונסו שוב.');
    const r = WaCall.open(phone);
    if (!r.ok) throw forbidden(r.text);
    // 📞 נפתחה מהקישור "ביקשת שאתקשר" — מתחילים בהקראת התשובה למייל (‎ReplyWatch.announcement‎)
    const b = await readJson(req).catch(() => ({}));
    const m = /^reply-(\d+)$/.exec(String(b?.about ?? ''));
    const intro = m ? ReplyWatch.announcement(actor.id, m[1]) : null;
    if (intro) { r.text = intro; WaCall.intro(r.call, intro); }
    const pending = [];
    live.set(r.call.id, { call: r.call, pending, lastAt: Date.now() });
    sendJson(res, 200, { callId: r.call.id, text: r.text, tts: Tts.isEnabled(), voice: r.call.voice });
  });

  router.post('/api/call/:id/say', async (req, res, ctx) => {
    const x = mine(ctx);
    const b = await readJson(req);
    res.writeHead(200, { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
    const write = (o) => { try { res.write(`${JSON.stringify(o)}\n`); } catch { /* הדפדפן ניתק */ } };
    // מה שנאמר ברקע לפני המשפט הזה — קודם
    for (const l of x.pending.splice(0)) write(l);
    // 🎙 קטיעה: הדפדפן שולח משפט חדש בזמן שהקודם עוד בעבודה — משפט אחד בכל פעם, לפי הסדר (הקודם מסתיים, ומה שיצא ממנו לא נאמר)
    const prev = x.chain ?? Promise.resolve();
    let release;
    x.chain = new Promise((r) => { release = r; });
    await prev;
    try {
      await Claude.forUser(x.call.user.id, () => WaCall.hear(x.call, String(b.text ?? '').slice(0, 2000), (text, kind) => write({ text, kind, voice: x.call.voice })));
    } finally {
      release();
      // מכאן — עבודה שממשיכה ברקע מחכה לשליפה (‎/pending‎)
      x.call.speak = (text, kind) => x.pending.push({ text, kind, voice: x.call.voice });
      write({ done: true, hangup: Boolean(x.call.hangup) });
      res.end();
    }
  });

  router.get('/api/call/:id/pending', async (req, res, ctx) => {
    const x = mine(ctx);
    sendJson(res, 200, { lines: x.pending.splice(0) });
  });

  router.post('/api/call/:id/end', async (req, res, ctx) => {
    const x = mine(ctx);
    const b = await readJson(req).catch(() => ({}));
    live.delete(x.call.id);
    await WaCall.end(x.call, { reason: String(b?.reason ?? '') });
    sendJson(res, 200, { ok: true });
  });

  /*
   * 🎙️ שיחה בזמן אמת: מפתח זמני לשיחה אחת, עם ההנחיות, הקול והכלים של העובד. 204 — אין (כבוי / בלי מפתח / תקלה):
   * הדפדפן ממשיך בשיחה הרגילה.
   */
  router.post('/api/call/realtime', async (req, res, ctx) => {
    const actor = caller(ctx);
    const b = await readJson(req);
    const x = live.get(String(b.callId ?? ''));
    if (!x || x.call.user.id !== actor.id) throw notFound('השיחה הסתיימה');
    if (!D.getSetting('voice_call_realtime', true) || !Realtime.isEnabled()) { res.writeHead(204); res.end(); return; }
    try {
      const r = await Realtime.clientSecret(WaCall.realtimeSession(x.call));
      x.realtime = true;
      sendJson(res, 200, { secret: r.secret, model: r.model, expiresAt: r.expiresAt });
    } catch (err) {
      console.error('[משימון] 🎙️ שיחה בזמן אמת לא נפתחה — השיחה הרגילה:', err.message);
      res.writeHead(204); res.end();
    }
  });

  // 🎙️ ‎ask_bot‎ — המודל מעביר לבוט את מה שהעובד אמר; משפט אחד בכל פעם, לפי הסדר
  router.post('/api/call/:id/bot', async (req, res, ctx) => {
    const x = mine(ctx);
    const b = await readJson(req);
    const prev = x.chain ?? Promise.resolve();
    let release;
    x.chain = new Promise((r) => { release = r; });
    await prev;
    try {
      // מה שהבוט אומר בתור — חוזר לכלי בלבד (לא גם ל"ברקע": אחרת המודל אומר אותו פעמיים — באג 17.12.26)
      x.call.speak = null;
      const lines = await Claude.forUser(x.call.user.id, () => WaCall.botTurn(x.call, String(b.text ?? '').slice(0, 2000), String(b.heard ?? '').slice(0, 2000)));
      // מה שימשיך ברקע — לשליפה (‎/pending‎)
      x.call.speak = (text, kind) => x.pending.push({ text, kind, voice: x.call.voice });
      sendJson(res, 200, { lines, hangup: Boolean(x.call.hangup) });
    } finally { release(); }
  });

  // 🎙️ מה שנאמר בשיחה בזמן אמת (העובד / הקול) — לתמליל הלימוד
  router.post('/api/call/:id/heard', async (req, res, ctx) => {
    const x = mine(ctx);
    const b = await readJson(req);
    WaCall.heard(x.call, String(b.who ?? ''), String(b.text ?? '').slice(0, 600));
    sendJson(res, 200, { ok: true });
  });

  // 🎙️ ‎end_call‎ — מותר רק כשהעובד נפרד במילים (‎WaCall.mayEnd‎); אחרת ממשיכים
  router.post('/api/call/:id/may-end', async (req, res, ctx) => {
    mine(ctx);
    const b = await readJson(req);
    sendJson(res, 200, { ok: WaCall.mayEnd(b.said) });
  });

  // 🎙️ ‎set_voice‎ — הקול והקצב שהעובד ביקש (נשמר לשיחות הבאות)
  router.post('/api/call/:id/voice', async (req, res, ctx) => {
    const x = mine(ctx);
    const b = await readJson(req);
    const pick = (k, ok) => (ok.includes(b[k]) ? b[k] : '');
    const voice = WaCall.setVoice(x.call, { speed: pick('speed', ['slower', 'faster', 'normal']), gender: pick('gender', ['female', 'male']), pause: pick('pause', ['longer', 'shorter', 'normal']), address: pick('address', ['female', 'male']) });
    sendJson(res, 200, { voice });
  });

  // ⚡ הקראה בזרם — ‎<audio src>‎ מתחיל לנגן מהבייטים הראשונים (המשפט הראשון של כל תשובה)
  router.get('/api/call/tts', async (req, res, ctx) => {
    const actor = caller(ctx);
    const q = new URL(req.url, 'http://x').searchParams;
    if (!Tts.isEnabled()) { res.writeHead(204); res.end(); return; }
    try {
      const live1 = live.get(String(q.get('callId') ?? ''));
      const a = await Tts.speakStream(String(q.get('text') ?? '').slice(0, 1500), live1 && live1.call.user.id === actor.id ? live1.call.voice : {});
      res.writeHead(200, { 'content-type': a.mime, 'cache-control': 'no-store' });
      Readable.fromWeb(a.stream).on('error', () => res.end()).pipe(res);
    } catch (err) {
      console.error('[משימון] 📞 הקראה בזרם נכשלה — הדפדפן יקריא:', err.message);
      res.writeHead(204); res.end();
    }
  });

  router.post('/api/call/tts', async (req, res, ctx) => {
    caller(ctx);
    const b = await readJson(req);
    if (!Tts.isEnabled()) { res.writeHead(204); res.end(); return; }
    try {
      // הקול של השיחה ("תדבר מהר יותר", "קול של אישה")
      const live1 = live.get(String(b.callId ?? ''));
      const a = await Tts.speak(String(b.text ?? ''), live1 && live1.call.user.id === ctx.requireActor().id ? live1.call.voice : {});
      res.writeHead(200, { 'content-type': a.mime, 'cache-control': 'no-store', 'content-length': a.buf.length });
      res.end(a.buf);
    } catch (err) {
      console.error('[משימון] 📞 הקראה נכשלה — הדפדפן יקריא:', err.message);
      res.writeHead(204); res.end();
    }
  });
}

module.exports = { register, _live: live, _sweep: sweep };
