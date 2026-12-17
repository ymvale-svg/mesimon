'use strict';
/** 🎙️ ‎Realtime.clientSecret‎ — מפתח זמני לשיחה אחת; המפתח הקבוע לא יוצא מהשרת. בלי רשת — ‎fetch‎ מזויף. */
const test = require('node:test');
const assert = require('node:assert/strict');
const Realtime = require('../../../server/integrations/realtime');

test('clientSecret — שולח את הגדרות השיחה, ומחזיר רק את המפתח הזמני', async (t) => {
  process.env.OPENAI_API_KEY = 'sk-test';
  t.after(() => { delete process.env.OPENAI_API_KEY; });
  let sent = null;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent = { url, body: JSON.parse(init.body), auth: init.headers.authorization };
    return Response.json({ value: 'ek_123', expires_at: 1900000000 });
  });
  const r = await Realtime.clientSecret({ instructions: 'שלום', audio: { output: { voice: 'marin' } } });
  assert.deepEqual(r, { secret: 'ek_123', model: 'gpt-realtime', expiresAt: 1900000000 });
  assert.match(sent.url, /\/v1\/realtime\/client_secrets$/);
  assert.equal(sent.auth, 'Bearer sk-test');
  assert.equal(sent.body.session.type, 'realtime');
  assert.equal(sent.body.session.model, 'gpt-realtime');
  assert.equal(sent.body.session.instructions, 'שלום');
  assert.equal(sent.body.expires_after.seconds, 600);
});

test('clientSecret — בלי מפתח / שגיאה מהשירות / בלי מפתח בתשובה: זורק (הדפדפן עובר לשיחה הרגילה)', async (t) => {
  assert.equal(Realtime.isEnabled(), false);
  await assert.rejects(Realtime.clientSecret({}), /OPENAI_API_KEY/);
  process.env.OPENAI_API_KEY = 'sk-test';
  t.after(() => { delete process.env.OPENAI_API_KEY; });
  t.mock.method(globalThis, 'fetch', async () => new Response('bad', { status: 400 }));
  await assert.rejects(Realtime.clientSecret({}), /400/);
  t.mock.restoreAll();
  t.mock.method(globalThis, 'fetch', async () => Response.json({}));
  await assert.rejects(Realtime.clientSecret({}), /לא החזיר מפתח/);
});
