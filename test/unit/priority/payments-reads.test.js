'use strict';
/**
 * 💰 רשימת התשלומים — כמה קוראים מפריוריטי (דוח הטרנזקציות של נובמבר, 30.11.26: 63% מהקריאות). רענון ברקע פעם ביום
 * בבוקר של יום עבודה; "שולם" — רק הספקים של המסמכים הפתוחים, ומהמסמך הישן שבהם (לא כל הכרטיסים, 400 יום אחורה).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Ports = require('../../../server/core').Ports;
const Priority = require('../../../server/integrations/priority');
const Paid = require('../../../server/priority/payments-paid');
const Payments = require('../../../server/priority/payments');

boot();
const TODAY = '2026-11-30';
const pool = async (jobs) => { for (const j of jobs) await j(); };
const item = (ref, supplier, date, stage = 'open') => {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, date, supplier: { code: supplier, name: supplier }, amount: 100, total: 100, owners: [], people: [], invoices: [] };
  D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at)
    VALUES (?, 1, ?, ?, ?, ?, 100, '2026-12-15', '2026-12-15', '[]', ?, ?, ?, ?)`, ref, company, type, docno, stage, JSON.stringify(data), date, date, date);
};

test('‎scopeOf‎: הספקים (בלי כפילויות) ומהמסמך הישן פחות 60 יום; לא לפני 400 יום', () => {
  const r = (supplier, date) => ({ data: JSON.stringify({ supplier: { code: supplier }, date }) });
  const floor = '2025-10-26';
  assert.deepEqual(Paid.scopeOf([r('S2', '2026-10-10'), r('S1', '2026-09-01'), r('S2', '2026-11-01')], { today: TODAY, floor }),
    { suppliers: ['S1', 'S2'], since: '2026-07-03' });
  assert.equal(Paid.scopeOf([r('S1', '2024-01-01')], { today: TODAY, floor }).since, floor, 'מסמך ישן מאוד — לא לפני 400 יום');
  assert.equal(Paid.scopeOf([r('S1', '')], { today: TODAY, floor }).since, floor, 'בלי תאריך — 400 יום');
});

test('"שולם": רק הספקים של המסמכים, מהתאריך שלהם; חברה בלי מה לבדוק — אין קריאה', async (t) => {
  D.run('DELETE FROM payment_items');
  item('a160226:receipt:GR1', 'S1', '2026-10-01', 'gone');
  item('a160226:partial:PC1', 'S2', '2026-11-01');
  item('a160226:receipt:GR9', 'S3', '2026-11-01', 'cancelled');           // לא נבדק — גם לא נקרא
  const calls = [];
  Fakes.priority(t, {
    payInvoices: async (c, since, sups) => { calls.push(['inv', c, since, sups]); return []; },
    payLedger: async (c, since, sups) => { calls.push(['ledger', c, since, sups]); return []; }
  });
  await Paid.resolvePaid(['a160226', 'north1'], { today: TODAY, pool });
  assert.deepEqual(calls.sort(), [
    ['inv', 'a160226', '2026-08-02', ['S1', 'S2']],
    ['ledger', 'a160226', '2026-08-02', ['S1', 'S2']]
  ]);
});

test('‎payLedger‎ / ‎payInvoices‎ עם ספקים — סינון לפי הספקים, בקבוצות של 15; בלי — כמו קודם', async (t) => {
  t.after(() => Priority.configure(null));
  Priority.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'u', password: 'p' }) });
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => { urls.push(decodeURIComponent(String(url))); return new Response(JSON.stringify({ value: [{ ACCNAME: 'S1', ACCFNCITEMS_SUBFORM: [] }] })); });
  const sups = Array.from({ length: 20 }, (_, i) => `S${i + 1}`);

  await Priority.payLedger('a160226', '2026-08-02', sups);
  assert.equal(urls.length, 2, '20 ספקים — 2 קריאות');
  assert.match(urls[0], /ACCOUNTS_PAYABLE\?\$filter=\(ACCNAME eq 'S1' or .* or ACCNAME eq 'S15'\)&/);
  assert.match(urls[1], /\(ACCNAME eq 'S16' or .* or ACCNAME eq 'S20'\)/);
  assert.match(urls[0], /CURDATE ge 2026-08-02/);

  urls.length = 0;
  await Priority.payInvoices('a160226', '2026-08-02', ['S1']);
  assert.match(urls[0], /PINVOICES\?\$filter=STATDES eq 'סופית' and IVDATE ge 2026-08-02T00:00:00Z and \(SUPNAME eq 'S1'\)&/);

  urls.length = 0;
  await Priority.payLedger('a160226', '2026-08-02');
  assert.doesNotMatch(urls[0], /ACCNAME eq/, 'בלי רשימה — כל הכרטיסים');
});

test('רענון ברקע — רק בשעות העבודה, ופעם ביום', (t) => {
  D.run('DELETE FROM payment_items');
  Payments._reset();
  let open = false;
  t.after(Ports.provide('waBot', { workHours: () => open }));
  assert.equal(Payments.dueToday(), false, 'מחוץ לשעות העבודה — לא');
  open = true;
  assert.equal(Payments.dueToday(), true, 'עוד לא נקרא אף פעם — כן');
  item('a160226:receipt:GR1', 'S1', D.nowIso());                           // נקרא היום (‎last_seen‎)
  Payments._reset();
  assert.equal(Payments.dueToday(), false, 'כבר נקרא היום — לא');
  D.run("UPDATE payment_items SET last_seen = '2026-01-01T08:00:00Z'");
  Payments._reset();
  assert.equal(Payments.dueToday(), true, 'נקרא ביום אחר — כן');
});
