'use strict';
/**
 * 📞 שיחה קולית — הדמיה בדפדפן (‎api-call.js‎) מול השרת האמיתי. הזרימה עצמה — ‎test/unit/whatsapp/wa-call.test.js‎.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Server = require('./server');

let srv;
let cookie;
before(async () => {
  srv = await Server.start();
  cookie = await srv.login(Server.ADMIN.email, Server.ADMIN.password);
});
after(async () => { await srv?.stop(); });

test('בלי התחברות — אין גישה', async () => {
  assert.equal((await srv.api('POST', '/api/call/start', { body: {} })).status, 401);
  assert.equal((await srv.api('POST', '/api/call/tts', { body: { text: 'שלום' } })).status, 401);
});

test('מנהל המערכת הראשי בלי טלפון בפרופיל — הסבר מה חסר', async () => {
  const r = await srv.api('POST', '/api/call/start', { cookie, body: {} });
  assert.equal(r.status, 400, r.text);
  assert.match(r.json.error, /אין טלפון בפרופיל/);
});

test('שיחה שלא קיימת — 404', async () => {
  const r = await srv.api('GET', '/api/call/nope/pending', { cookie });
  assert.equal(r.status, 404);
});

test('הקראה בלי מפתח בשרת — 204 (הדפדפן מקריא בעצמו)', async () => {
  const r = await srv.api('POST', '/api/call/tts', { cookie, body: { text: 'שלום' } });
  assert.equal(r.status, 204);
});

test('המסך /call.html — מוגש', async () => {
  const r = await srv.api('GET', '/call.html');
  assert.equal(r.status, 200);
  assert.match(r.text, /שיחה עם הבוט/);
});

test('📞 כפתור השפורפרת — ‎actor.voiceCall‎ למי שהשיחה פתוחה לו (ברירת מחדל: מנהל המערכת הראשי)', async () => {
  const r = await srv.api('GET', '/api/bootstrap', { cookie });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.actor.voiceCall, true);
});

test('⚡ הקראה בזרם (GET) — בלי מפתח בשרת: 204, והדפדפן מקריא בעצמו; בלי התחברות — 401', async () => {
  assert.equal((await srv.api('GET', '/api/call/tts?text=%D7%A9%D7%9C%D7%95%D7%9D')).status, 401);
  assert.equal((await srv.api('GET', '/api/call/tts?text=%D7%A9%D7%9C%D7%95%D7%9D', { cookie })).status, 204);
});

test('🎙️ שיחה בזמן אמת — בלי התחברות 401; שיחה שלא קיימת 404', async () => {
  assert.equal((await srv.api('POST', '/api/call/realtime', { body: { callId: 'x' } })).status, 401);
  assert.equal((await srv.api('POST', '/api/call/realtime', { cookie, body: { callId: 'nope' } })).status, 404);
  assert.equal((await srv.api('POST', '/api/call/nope/bot', { cookie, body: { text: 'שלום' } })).status, 404);
  assert.equal((await srv.api('POST', '/api/call/nope/voice', { cookie, body: { speed: 'faster' } })).status, 404);
});

test('🎙️ שיחה בזמן אמת — בלי מפתח בשרת: 204 (השיחה הרגילה); ‎ask_bot‎ מחזיר את הבוט; ‎set_voice‎ נשמר', async () => {
  const me = (await srv.api('GET', '/api/bootstrap', { cookie })).json.actor;
  const p = await srv.api('PATCH', `/api/admin/users/${me.id}`, { cookie, body: { phone: '0504300001' } });
  assert.equal(p.status, 200, p.text);
  // קישור "ביקשת שאתקשר" למייל שלא קיים / לא שלו — השיחה הרגילה
  const other = await srv.api('POST', '/api/call/start', { cookie, body: { about: 'reply-999' } });
  assert.equal(other.status, 200, other.text);
  assert.match(other.json.text, /^(?:בוקר טוב|צהריים טובים|ערב טוב), במה אפשר לעזור היום\?$/);
  const start = await srv.api('POST', '/api/call/start', { cookie, body: {} });
  assert.equal(start.status, 200, start.text);
  const { callId } = start.json;
  assert.equal((await srv.api('POST', '/api/call/realtime', { cookie, body: { callId } })).status, 204);
  const bot = await srv.api('POST', `/api/call/${callId}/bot`, { cookie, body: { text: 'המשימות שלי' } });
  assert.equal(bot.status, 200, bot.text);
  assert.ok(bot.json.lines.length > 0);
  // באג (ישראל, 17.12.26: "הוא אמר פעמיים"): מהמשפט השני — התשובה נכנסה גם ל"ברקע", והמודל אמר אותה שוב
  const bot2 = await srv.api('POST', `/api/call/${callId}/bot`, { cookie, body: { text: 'המשימות שלי' } });
  assert.ok(bot2.json.lines.length > 0);
  const pend = await srv.api('GET', `/api/call/${callId}/pending`, { cookie });
  assert.deepEqual(pend.json.lines, [], 'מה שחזר לכלי — לא נאמר שוב מ"ברקע"');
  const v = await srv.api('POST', `/api/call/${callId}/voice`, { cookie, body: { speed: 'faster', gender: 'hack' } });
  assert.equal(v.status, 200);
  assert.equal(v.json.voice.speed, 1.3);
  assert.equal(v.json.voice.gender, '', 'ערך לא מוכר — לא נשמר');
  const no = await srv.api('POST', `/api/call/${callId}/may-end`, { cookie, body: { said: 'קולר מים 20 ליטר' } });
  assert.equal(no.json.ok, false, 'לא נפרד — לא מנתקים');
  assert.equal((await srv.api('POST', `/api/call/${callId}/may-end`, { cookie, body: { said: 'זהו, תודה' } })).json.ok, true);
  assert.equal((await srv.api('POST', `/api/call/${callId}/end`, { cookie, body: { reason: 'העובד נפרד' } })).status, 200);
});

test('🩺 מצב השיחות בשרת — למי שהשיחה פתוחה לו: ספריות, הקראה, זמן אמת (בלי סודות); בלי התחברות — 401', async () => {
  assert.equal((await srv.api('GET', '/api/call/line')).status, 401);
  const r = await srv.api('GET', '/api/call/line', { cookie });
  assert.equal(r.status, 200, r.text);
  assert.equal(typeof r.json.line.libs, 'boolean', JSON.stringify(r.json));
  assert.equal(r.json.line.tts, false, 'בבדיקה — בלי מפתח');
  assert.equal(r.json.realtime.key, false);
  assert.equal(r.json.review.github, false);
  assert.doesNotMatch(r.text, /sk-|ghp_|token/i);
});
