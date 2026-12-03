'use strict';
/**
 * 💸 ‎Priority.createPayment‎ — טיוטת העברה / המחאה מהלוח (נבדק ב-test11, 03.12.26): אחרי היצירה ‎TOTPRICE‎ = הסכום, כדי שפריוריטי
 * תחשב ניכוי במקור לפי כרטיס הספק (‎WTAX‎, ‎AFTERWTAX‎ — הנטו); ‎OWNERLOGIN‎ — מי שלחץ. בעלים שנכשל — לא מפיל.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Priority = require('../../../server/integrations/priority');

function api(t, respond) {
  t.after(() => Priority.configure(null));
  Priority.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'u', password: 'p' }), writable: () => ['test11'] });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const c = { url: decodeURIComponent(String(url)), method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body) : null };
    calls.push(c);
    return respond(c);
  });
  return calls;
}
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });

test('העברה: יצירה ← ‎TOTPRICE‎ (ניכוי במקור ונטו) ← בעלים; המפתח — ‎IVNUM, DEBIT, IVTYPE‎', async (t) => {
  const calls = api(t, (c) => {
    if (c.method === 'POST') return json({ IVNUM: 'T11', IV: 42, QPRICE: 1000, TOTPRICE: 0, WTAX: 0, WTAXPERCENT: 30 });
    if (c.body?.TOTPRICE) return json({ IVNUM: 'T11', QPRICE: 1000, TOTPRICE: 1000, WTAX: 300, AFTERWTAX: 700 });
    return json({ IVNUM: 'T11', OWNERLOGIN: 'SaritE' });
  });
  const r = await Priority.createPayment('test11', 'bt', { supname: '601308', amount: 1000, cashname: '91012742', date: '2026-12-03', details: 'העברה לשוורץ', owner: 'SaritE' });
  assert.deepEqual(r, { IVNUM: 'T11', IV: 42, wtax: 300, net: 700 });
  assert.equal(calls[0].method, 'POST');
  assert.match(calls[0].url, /\/test11\/QINVOICES$/);
  assert.equal(calls[0].body.DETAILS, 'העברה לשוורץ');
  assert.equal(calls[1].method, 'PATCH');
  assert.match(calls[1].url, /QINVOICES\(IVNUM='T11',DEBIT='D',IVTYPE='Q'\)$/);
  assert.deepEqual(calls[1].body, { TOTPRICE: 1000 });
  assert.deepEqual(calls[2].body, { OWNERLOGIN: 'SaritE' });
});

test('המחאה: ‎HINVOICES‎ עם ‎IVTYPE=H‎; הבעלים נכשל (משתמש לא קיים בחברה) — התשלום נוצר; בלי בעלים — בלי קריאה', async (t) => {
  const calls = api(t, (c) => {
    if (c.method === 'POST') return json({ IVNUM: 'T5', IV: 43 });
    if (c.body?.OWNERLOGIN) return json({ error: { message: 'משתמש לא קיים' } }, 400);
    return json({ IVNUM: 'T5', WTAX: 0, AFTERWTAX: 1000 });
  });
  const r = await Priority.createPayment('test11', 'ch', { supname: '600003', amount: 1000, cashname: '909090', date: '2026-12-03', owner: 'Nobody' });
  assert.deepEqual(r, { IVNUM: 'T5', IV: 43, wtax: 0, net: 1000 });
  assert.match(calls[1].url, /HINVOICES\(IVNUM='T5',DEBIT='D',IVTYPE='H'\)$/);
  calls.length = 0;
  await Priority.createPayment('test11', 'ch', { supname: '600003', amount: 1000, cashname: '909090', date: '2026-12-03' });
  assert.equal(calls.filter((c) => c.body?.OWNERLOGIN).length, 0);
});
