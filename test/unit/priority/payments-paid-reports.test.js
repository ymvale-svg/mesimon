'use strict';
/**
 * 💰 "שולם" מהדוחות (שלב 1 בתוכנית המאוחדת, 01.12.26): "חשבוניות פתוחות" (‎SUPNOTRECON‎) + "העברות בנקאיות — מפורט"
 * (‎QINVOICES2‎). חשבונית שיצאה מהפתוחות ויש לה העברה — שולם; בלי העברה — לא מסיקים, הספק נבדק בכרטיס (API).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Reports = require('../../../server/integrations/priority-reports');
const FromReports = require('../../../server/priority/payments-reports');
const Paid = require('../../../server/priority/payments-paid');
const { OPEN_INVOICES, TRANSFERS } = require('../../fakes/priority-reports');

boot();
const TODAY = '2026-12-01';
const pool = async (jobs) => { for (const j of jobs) await j(); };

test('הדוחות: חשבוניות פתוחות עם היתרה; העברות — מספר, תאריך התשלום, ספק וחשבונית', async (t) => {
  t.mock.method(Reports, 'run', async (c, name) => ({ html: name === 'SUPNOTRECON' ? OPEN_INVOICES : TRANSFERS, empty: false }));
  const open = await FromReports.openInvoices('a');
  assert.deepEqual([...open.entries()], [['GI26000002', { left: 500, total: 500 }], ['GI26000003', { left: 100, total: 1000 }]]);
  const trs = await FromReports.transfers('a');
  assert.deepEqual(trs, [
    { ref: 'BT26000010', date: '2026-11-02', supplier: '600001', ivnum: 'GI26000001', amount: 1000 },
    { ref: 'BT26000010', date: '2026-11-02', supplier: '600001', ivnum: 'GI26000004', amount: 300 },
    { ref: 'BT26000011', date: '2026-11-05', supplier: '600002', ivnum: '', amount: 5000 }
  ]);
});

test('‎matchReports‎: פתוחה — לא; יצאה + העברה — שולם; יצאה בלי העברה — לבדיקה ב-API; חלקית — לא', async (t) => {
  t.mock.method(Reports, 'run', async (c, name) => ({ html: name === 'SUPNOTRECON' ? OPEN_INVOICES : TRANSFERS, empty: false }));
  const m = Paid.matchReports({
    open: await FromReports.openInvoices('a'), transfers: await FromReports.transfers('a'),
    invoices: ['GI26000001', 'GI26000002', 'GI26000003', 'GI26000005'], supplierOf: (iv) => (iv === 'GI26000005' ? '600009' : '600001')
  });
  assert.deepEqual([...m.paid.entries()], [['GI26000001', { date: '2026-11-02', ref: 'BT26000010', how: 'recon' }]]);
  assert.deepEqual(m.ask, ['600009'], 'GI26000005 — יצאה בלי העברה');
  assert.deepEqual(m.left, [{ supplier: '600002', debit: 5000, date: '2026-11-05', ref: 'BT26000011' }], 'העברה בלי חשבונית — ל"נראה ששולם"');
});

test('העברה אחת לשבע חשבוניות (מעבר ל-4 של ההתאמה לפי סכום) — כולן שולמו', () => {
  const ivs = ['GI1', 'GI2', 'GI3', 'GI4', 'GI5', 'GI6', 'GI7'];
  const m = Paid.matchReports({ open: new Map(), transfers: ivs.map((iv) => ({ ref: 'BT9', date: '2026-11-18', supplier: 's', ivnum: iv, amount: 1416 })), invoices: ivs });
  assert.equal(m.paid.size, 7);
  assert.deepEqual(m.ask, []);
});

test('resolvePaid מהדוחות: שולם מההעברה, בלי כרטיסי ספקים; ספק בלי העברה — רק הכרטיס שלו מה-API; הדוח נכשל — הכול מה-API', async (t) => {
  D.run('DELETE FROM payment_items');
  D.setSetting(Paid.LEDGER_KEY, {});
  const row = (ref, supplier, invoices) => {
    const [company, type, docno] = ref.split(':');
    D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at)
      VALUES (?, 1, ?, ?, ?, 'invoiced', 100, '2026-11-15', '2026-11-15', ?, ?, '2026-10-01', '2026-10-01', '2026-10-01')`, ref, company, type, docno, JSON.stringify(invoices),
    JSON.stringify({ ref, company, type, docno, date: '2026-10-01', supplier: { code: supplier }, amount: 100, total: 100 }));
  };
  row('a:receipt:GR1', '600001', ['GI26000001']);       // שולם בהעברה
  row('a:receipt:GR2', '600009', ['GI26000005']);       // יצא מהפתוחות, בלי העברה
  const calls = [];
  Fakes.priority(t, {
    payInvoices: async (c, since, sups) => { calls.push(['invoices', sups]); return []; },
    payLedger: async (c, since, sups) => { calls.push(['ledger', sups]); return []; }
  });
  t.mock.method(FromReports, 'available', () => true);
  let fail = false;
  t.mock.method(Reports, 'run', async (c, name) => { if (fail) throw new Error('תקלה'); return { html: name === 'SUPNOTRECON' ? OPEN_INVOICES : TRANSFERS, empty: false }; });
  t.mock.method(console, 'error', () => {});
  D.run("DELETE FROM supplier_payments WHERE company = 'a'");
  for (const ref of ['BT26000010', 'BT26000011', 'CH26000012']) {
    D.run("INSERT INTO supplier_payments (company, ref, supname, kind, gross, net, pay_date, updated_at) VALUES ('a', ?, '600001', ?, 1, 1, '2026-11-02', '2026-11-02')", ref, ref.slice(0, 2));
  }
  const r = await Paid.resolvePaid(['a'], { today: TODAY, pool });
  // 🔒 תשלום שמשויך לחשבונית ספק (בדוח ההעברות) — מסומן, ולא יוצע לשיוך ביד (06.12.26: "סטטוס סופי")
  assert.deepEqual(D.all("SELECT ref, invoiced FROM supplier_payments WHERE company = 'a' ORDER BY ref").map((x) => [x.ref, x.invoiced]),
    [['BT26000010', 1], ['BT26000011', 0], ['CH26000012', 0]]);
  assert.deepEqual(r.newlyPaid, ['a:receipt:GR1']);
  assert.deepEqual({ ...D.get("SELECT stage, paid_at, payment_ref FROM payment_items WHERE ref = 'a:receipt:GR1'") }, { stage: 'paid', paid_at: '2026-11-02', payment_ref: 'BT26000010' });
  assert.deepEqual(calls, [['ledger', ['600009']]], 'הקישור לחשבונית — כבר ידוע; כרטיס — רק של 600009');
  // הדוח נכשל — כמו קודם: החשבוניות והכרטיסים של כל הספקים מה-API
  fail = true;
  calls.length = 0;
  await Paid.resolvePaid(['a'], { today: TODAY, pool });
  assert.deepEqual(calls.map((c) => c[0]).sort(), ['invoices', 'ledger']);
});

// ---------------------------------------------------------------- 💰 כרטיס ספק שלא השתנה — לא נקרא שוב (02.12.26)

test('‎ledgerPlan‎: נקרא — נרשם; אותן חשבוניות — לא שוב; נוספה חשבונית או עבר שבוע — שוב; ספק שיצא — נשכח', () => {
  const day = 86400000;
  const ivs = (o) => new Map(Object.entries(o));
  let p = Paid.ledgerPlan({ ask: ['s1', 's2'], askIvs: ivs({ s1: ['GI2', 'GI1'], s2: ['GI9'] }), skip: {}, prefix: 'a:', now: 0 });
  assert.deepEqual(p.read, ['s1', 's2']);
  assert.deepEqual(p.next, { 'a:s1': { key: 'GI1,GI2', at: 0 }, 'a:s2': { key: 'GI9', at: 0 } });
  const skip = p.next;
  p = Paid.ledgerPlan({ ask: ['s1', 's2'], askIvs: ivs({ s1: ['GI1', 'GI2'], s2: ['GI9', 'GI10'] }), skip, prefix: 'a:', now: day });
  assert.deepEqual(p.read, ['s2'], 's1 — אותן חשבוניות; ל-s2 נוספה חשבונית');
  assert.deepEqual(p.next['a:s1'], { key: 'GI1,GI2', at: 0 }, 'מה שלא נקרא — נשאר עם הזמן של הקריאה הקודמת');
  p = Paid.ledgerPlan({ ask: ['s1'], askIvs: ivs({ s1: ['GI1', 'GI2'] }), skip, prefix: 'a:', now: Paid.LEDGER_RECHECK_DAYS * day });
  assert.deepEqual(p.read, ['s1'], 'עבר שבוע — שוב, ליתר ביטחון');
  assert.deepEqual(Object.keys(p.next), ['a:s1'], 's2 כבר לא לבדיקה — נשכח');
});

test('resolvePaid: אותו ספק בלי העברה — הכרטיס שלו נקרא פעם אחת, לא בכל רענון; חשבונית חדשה שלו — שוב', async (t) => {
  D.run('DELETE FROM payment_items');
  D.setSetting(Paid.LEDGER_KEY, {});
  const row = (ref, supplier, invoices) => {
    const [company, type, docno] = ref.split(':');
    D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at)
      VALUES (?, 1, ?, ?, ?, 'invoiced', 100, '2026-11-15', '2026-11-15', ?, ?, '2026-10-01', '2026-10-01', '2026-10-01')`, ref, company, type, docno, JSON.stringify(invoices),
    JSON.stringify({ ref, company, type, docno, date: '2026-10-01', supplier: { code: supplier }, amount: 100, total: 100 }));
  };
  row('a:receipt:GR2', '600009', ['GI26000005']);       // יצא מהפתוחות, בלי העברה — והכרטיס לא מוצא תשלום
  const calls = [];
  Fakes.priority(t, {
    payInvoices: async () => [],
    payLedger: async (c, since, sups) => { calls.push(sups); return []; }
  });
  t.mock.method(FromReports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => ({ html: name === 'SUPNOTRECON' ? OPEN_INVOICES : TRANSFERS, empty: false }));
  const day = 86400000;
  const t0 = Date.parse('2026-12-02T06:00:00Z');
  await Paid.resolvePaid(['a'], { today: TODAY, pool, now: t0 });
  await Paid.resolvePaid(['a'], { today: TODAY, pool, now: t0 + day });
  assert.deepEqual(calls, [['600009']], 'למחרת — בלי קריאה');
  row('a:receipt:GR3', '600009', ['GI26000006']);       // עוד חשבונית של אותו ספק יצאה מהפתוחות
  await Paid.resolvePaid(['a'], { today: TODAY, pool, now: t0 + 2 * day });
  assert.deepEqual(calls, [['600009'], ['600009']]);
});

// ---------------------------------------------------------------- 💰 חשבוניות הספק — רק מה שהוקלד לאחרונה (03.12.26)

test('‎invoicesPlan‎: בפעם הראשונה ופעם בשבוע — הכול; בין לבין — רק מה שהוקלד (שבועיים אחורה); ספק חדש — הכול שלו', () => {
  let p = Paid.invoicesPlan({ suppliers: ['s1', 's2'], seen: undefined, today: '2026-12-03' });
  assert.deepEqual([p.full, p.recent, p.typedSince], [['s1', 's2'], [], null]);
  const seen = p.next;
  p = Paid.invoicesPlan({ suppliers: ['s1', 's3'], seen, today: '2026-12-04' });
  assert.deepEqual([p.full, p.recent, p.typedSince], [['s3'], ['s1'], '2026-11-19']);
  assert.deepEqual(p.next, { full: '2026-12-03', last: '2026-12-04', sups: ['s1', 's3'] });
  p = Paid.invoicesPlan({ suppliers: ['s1'], seen, today: '2026-12-10' });
  assert.deepEqual([p.full, p.recent], [['s1'], []], 'עבר שבוע — הכול');
});

test('resolvePaid: למחרת — חשבוניות הספק רק מה שהוקלד לאחרונה, לא מהמסמך הישן ביותר', async (t) => {
  D.run('DELETE FROM payment_items');
  D.setSetting(Paid.LEDGER_KEY, {});
  D.setSetting(Paid.INVOICES_KEY, {});
  D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at)
    VALUES ('a:receipt:GR9', 1, 'a', 'receipt', 'GR9', 'open', 100, '2026-12-15', '2026-12-15', '[]', ?, '2026-10-01', '2026-10-01', '2026-10-01')`,
  JSON.stringify({ ref: 'a:receipt:GR9', company: 'a', type: 'receipt', docno: 'GR9', date: '2026-10-01', supplier: { code: '600001' }, amount: 100 }));
  const calls = [];
  Fakes.priority(t, {
    payInvoices: async (c, since, sups, opts) => { calls.push([since, sups, opts?.typedSince ?? null]); return []; },
    payLedger: async () => []
  });
  t.mock.method(FromReports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => ({ html: name === 'SUPNOTRECON' ? OPEN_INVOICES : TRANSFERS, empty: false }));
  await Paid.resolvePaid(['a'], { today: '2026-12-03', pool });
  await Paid.resolvePaid(['a'], { today: '2026-12-04', pool });
  assert.deepEqual(calls, [['2026-08-02', ['600001'], null], ['2026-08-02', ['600001'], '2026-11-19']]);
});

test('🔒 כל שעה — דוח ההעברות בלבד: העברה שמשויכת לחשבונית ספק מסומנת (יוצאת מרשימת השיוך); דוח שנכשל — לא עוצר (06.12.26)', async (t) => {
  D.run("DELETE FROM supplier_payments WHERE company IN ('a', 'b')");
  for (const [c, ref] of [['a', 'BT26000010'], ['a', 'BT26000011'], ['b', 'BT26000010']]) {
    D.run("INSERT INTO supplier_payments (company, ref, supname, kind, gross, net, pay_date, updated_at) VALUES (?, ?, '600001', 'BT', 1, 1, '2026-11-02', '2026-11-02')", c, ref);
  }
  t.mock.method(FromReports, 'available', () => true);
  const names = [];
  t.mock.method(Reports, 'run', async (c, name) => { names.push(name); if (c === 'b') throw new Error('תקלה'); return { html: TRANSFERS, empty: false }; });
  t.mock.method(console, 'error', () => {});
  const r = await Paid.refreshInvoiced(['b', 'a']);
  assert.deepEqual(names, ['QINVOICES2', 'QINVOICES2'], 'רק דוח ההעברות');
  assert.equal(r.a, 1);
  assert.ok(r.b.error);
  assert.deepEqual(D.all("SELECT company, ref, invoiced FROM supplier_payments WHERE company IN ('a', 'b') ORDER BY company, ref").map((x) => [x.company, x.ref, x.invoiced]),
    [['a', 'BT26000010', 1], ['a', 'BT26000011', 0], ['b', 'BT26000010', 0]]);
  const src = require('fs').readFileSync(require.resolve('../../../server/priority/payments.js'), 'utf8');
  assert.match(src, /const INVOICED_EVERY_MS = 60 \* 60 \* 1000;/);
  assert.match(src, /Paid\.refreshInvoiced\(realCompanies\(\)\)/);
});
