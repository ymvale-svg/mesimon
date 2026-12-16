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
  assert.deepEqual(r, { IVNUM: 'T11', IV: 42, wtax: 300, net: 700, amount: 1000, marked: [] });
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
  assert.deepEqual(r, { IVNUM: 'T5', IV: 43, wtax: 0, net: 1000, amount: 1000, marked: [] });
  assert.match(calls[1].url, /HINVOICES\(IVNUM='T5',DEBIT='D',IVTYPE='H'\)$/);
  calls.length = 0;
  await Priority.createPayment('test11', 'ch', { supname: '600003', amount: 1000, cashname: '909090', date: '2026-12-03' });
  assert.equal(calls.filter((c) => c.body?.OWNERLOGIN).length, 0);
});

test('יש חשבונית לסמן: "סימון חשבוניות לתשלום" ← ‎PAYFLAG=Y‎ על מה ש-‎pick‎ בחר; הסכום, הניכוי והנטו — מפריוריטי, בלי ‎TOTPRICE‎', async (t) => {
  const open = [
    { IVNUM: 'GI26000004', SUM: 2872, IVBALANCE: 2872, PAYFLAG: 'N', DETAILS: 'חש. לתעודה GR26000001', FNCTRANS: 20, KLINE: 1 },
    { IVNUM: 'GI26000009', SUM: 500, IVBALANCE: 500, PAYFLAG: 'N', DETAILS: '', FNCTRANS: 31, KLINE: 1 }
  ];
  const calls = api(t, (c) => {
    if (c.method === 'POST') return json({ IVNUM: 'T12', IV: 44 });
    if (c.method === 'GET' && /HFNCITEMS2_SUBFORM/.test(c.url)) return json({ value: open });
    if (c.method === 'GET') return json({ QPRICE: 2872, TOTPRICE: 2872, WTAX: 861.6, AFTERWTAX: 2010.4 });
    return json({});
  });
  const seen = [];
  const r = await Priority.createPayment('test11', 'bt', { supname: '601308', amount: 1000, cashname: '91012742', date: '2026-12-03',
    pick: (rows) => { seen.push(...rows.map((x) => x.IVNUM)); return rows.filter((x) => x.IVNUM === 'GI26000004'); } });
  assert.deepEqual(seen, ['GI26000004', 'GI26000009']);
  assert.deepEqual(r, { IVNUM: 'T12', IV: 44, wtax: 861.6, net: 2010.4, amount: 2872, marked: ['GI26000004'] });
  const patch = calls.find((c) => c.method === 'PATCH');
  assert.match(patch.url, /QINVOICES\(IVNUM='T12',DEBIT='D',IVTYPE='Q'\)\/HFNCITEMS2_SUBFORM\(FNCTRANS=20,KLINE=1\)$/);
  assert.deepEqual(patch.body, { PAYFLAG: 'Y' });
  assert.equal(calls.filter((c) => c.body?.TOTPRICE).length, 0, 'החשבונית קובעת את הסכום');
});

test('‎pick‎ לא בחר כלום — ‎TOTPRICE‎ כרגיל; קריאת הרשימה נכשלה — התשלום נוצר', async (t) => {
  const calls = api(t, (c) => {
    if (c.method === 'POST') return json({ IVNUM: 'T13', IV: 45 });
    if (/HFNCITEMS2_SUBFORM/.test(c.url)) return json({ error: { message: 'boom' } }, 500);
    return json({ TOTPRICE: 1000, WTAX: 0, AFTERWTAX: 1000 });
  });
  const r = await Priority.createPayment('test11', 'bt', { supname: '601308', amount: 1000, cashname: '91012742', date: '2026-12-03', pick: () => [] });
  assert.deepEqual(r.marked, []);
  assert.equal(r.net, 1000);
  assert.equal(calls.filter((c) => c.body?.TOTPRICE === 1000).length, 1);
});

test('docFiles — הנספחים עם התוכן (‎data:‎ ← Buffer) לפי הסדר; המפתח לכל סוג מסמך; קישור שאינו ‎data:‎ — בלי תוכן; סוג לא מוכר — שגיאה', async (t) => {
  const calls = api(t, () => json({ value: [
    { EXTFILENUM: 2, EXTFILEDES: 'תעודה', SUFFIX: 'PNG', EXTFILENAME: `data:image/png;base64,${Buffer.from('png!').toString('base64')}` },
    { EXTFILENUM: 1, EXTFILEDES: 'חשבונית', SUFFIX: 'pdf', EXTFILENAME: `data:application/pdf;base64,${Buffer.from('%PDF-1.4').toString('base64')}` },
    { EXTFILENUM: 3, EXTFILEDES: 'קישור', SUFFIX: 'xlsx', EXTFILENAME: '../../system/mail/x.xlsx' }
  ] }));
  const r = await Priority.docFiles('raba', 'receipt', 'GR26000051');
  assert.match(calls[0].url, /\/raba\/DOCUMENTS_P\(DOCNO='GR26000051',TYPE='P'\)\/EXTFILES_SUBFORM$/);
  assert.deepEqual(r.map((f) => [f.num, f.des, f.suffix, f.mime]), [[1, 'חשבונית', 'pdf', 'application/pdf'], [2, 'תעודה', 'png', 'image/png'], [3, 'קישור', 'xlsx', '']]);
  assert.equal(r[0].data.toString(), '%PDF-1.4');
  assert.equal(r[2].data, null);
  for (const [kind, re] of [['partial', /MED_DOCUMENTS_P\(DOCNO='PC1',TYPE='P'\)/], ['deal', /DINVOICES\(IVNUM='PC1',DEBIT='D',IVTYPE='D'\)/],
    ['invoice', /PINVOICES\(IVNUM='PC1',DEBIT='D',IVTYPE='P'\)/], ['bt', /QINVOICES\(IVNUM='PC1',DEBIT='D',IVTYPE='Q'\)/], ['ch', /HINVOICES\(IVNUM='PC1',DEBIT='D',IVTYPE='H'\)/]]) {
    calls.length = 0;
    await Priority.docFiles('raba', kind, 'PC1');
    assert.match(calls[0].url, re, kind);
  }
  await assert.rejects(() => Priority.docFiles('raba', 'nope', 'X'), /לא מוכר/);
});

test('attachFile — לנספחים של המסמך לפי הסוג (חשבון חלקי — נבדק ב-test11); תיאור עד 32 תווים (פריוריטי קוצץ מההתחלה); סוג לא מוכר — שגיאה', async (t) => {
  const calls = api(t, () => json({ EXTFILENUM: 4 }));
  const num = await Priority.attachFile('test11', 'partial', 'PC260000020', { buf: Buffer.from('%PDF-1.4'), mime: 'application/pdf', description: 'הוראת העברה חתומה — תיאור ארוך מאוד שחורג מהמותר' });
  assert.equal(num, 4);
  assert.match(calls[0].url, /\/test11\/MED_DOCUMENTS_P\(DOCNO='PC260000020',TYPE='P'\)\/EXTFILES_SUBFORM$/);
  assert.equal(calls[0].body.EXTFILEDES.length, 32);
  assert.ok(calls[0].body.EXTFILEDES.startsWith('הוראת העברה חתומה'));
  assert.match(calls[0].body.EXTFILENAME, /^data:application\/pdf;base64,/);
  await assert.rejects(() => Priority.attachFile('test11', 'nope', 'X', { buf: Buffer.from('x') }), /לא מוכר/);
});

test('📋 חשבונות חלקיים ללוח (10.12.26): מ"אושרה" והלאה — אושרה, סופית ושולם', async (t) => {
  const calls = api(t, () => json({ value: [] }));
  await Priority.payPartials('test11');
  assert.match(calls[0].url, /MED_DOCUMENTS_P\?\$filter=\(STATDES eq 'אושרה' or STATDES eq 'סופית' or STATDES eq 'שולם'\)&/);
  await Priority.payPartials('test11', 'PC1');
  assert.match(calls[1].url, /\(STATDES eq 'אושרה' or STATDES eq 'סופית' or STATDES eq 'שולם'\) and DOCNO eq 'PC1'/);
});
