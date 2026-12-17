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
