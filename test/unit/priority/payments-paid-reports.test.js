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
  assert.deepEqual([...m.paid.entries()], [['GI26000001', { date: '2026-11-02', ref: 'BT26000010', how: 'recon', kind: 'transfer' }]]);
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
  const r = await Paid.resolvePaid(['a'], { today: TODAY, pool });
  assert.deepEqual(r.newlyPaid, ['a:receipt:GR1']);
  assert.deepEqual({ ...D.get("SELECT stage, paid_at, payment_ref FROM payment_items WHERE ref = 'a:receipt:GR1'") }, { stage: 'paid', paid_at: '2026-11-02', payment_ref: 'BT26000010' });
  assert.deepEqual(calls, [['ledger', ['600009']]], 'הקישור לחשבונית — כבר ידוע; כרטיס — רק של 600009');
  // הדוח נכשל — כמו קודם: החשבוניות והכרטיסים של כל הספקים מה-API
  fail = true;
  calls.length = 0;
  await Paid.resolvePaid(['a'], { today: TODAY, pool });
  assert.deepEqual(calls.map((c) => c[0]).sort(), ['invoices', 'ledger']);
});
