'use strict';
/**
 * 🆕 ‎Priority.newParts‎ — רק המק"טים שנפתחו מאז ‎after‎ (לפי ‎PART‎), בקריאה אחת קטנה. ‎PART‎ סגור ל-API — ‎noPart‎;
 * מכסת הטרנזקציות נגמרה — לא ‎noPart‎ (זו לא בעיה בשאילתה).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Priority = require('../../../server/integrations/priority');

function api(t, respond) {
  t.after(() => Priority.configure(null));
  Priority.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'u', password: 'p' }) });
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => { urls.push(decodeURIComponent(String(url))); return respond(String(url)); });
  return urls;
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('בלי נקודת המשך — רק המספר הגבוה היום (שורה אחת), בלי פריטים', async (t) => {
  const urls = api(t, () => json({ value: [{ PART: 5123 }] }));
  assert.deepEqual(await Priority.newParts('test11', null), { last: 5123, parts: [] });
  assert.equal(urls.length, 1);
  assert.match(urls[0], /LOGPART\?\$select=PART&\$orderby=PART desc&\$top=1$/);
});

test('עם נקודת המשך — רק מה שמעליה, ממוין, והנקודה החדשה', async (t) => {
  const urls = api(t, () => json({ value: [{ PART: 5124, PARTNAME: 'A' }, { PART: 5130, PARTNAME: 'B' }] }));
  const r = await Priority.newParts('test11', 5123);
  assert.equal(r.last, 5130);
  assert.deepEqual(r.parts.map((p) => p.PARTNAME), ['A', 'B']);
  assert.match(urls[0], /\$filter=PART gt 5123&/);
  assert.match(urls[0], /\$orderby=PART&\$top=200$/);
});

test('אין חדשים — הנקודה לא זזה', async (t) => {
  api(t, () => json({ value: [] }));
  assert.deepEqual(await Priority.newParts('test11', 5123), { last: 5123, parts: [] });
});

test('‎PART‎ סגור ל-API (400) — ‎noPart‎', async (t) => {
  api(t, () => json({ error: { message: "Could not find a property named 'PART'" } }, 400));
  await assert.rejects(() => Priority.newParts('test11', 1), (err) => err.noPart === true);
});

test('מכסת הטרנזקציות נגמרה (400) — לא ‎noPart‎', async (t) => {
  api(t, () => json({ error: { code: '400', message: 'API read transactions limit exceeded' } }, 400));
  await assert.rejects(() => Priority.newParts('test11', 1), (err) => !err.noPart && Priority.isLimitError(err));
});
