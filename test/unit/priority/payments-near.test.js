'use strict';
/**
 * ✅ "שולם" לפי סכום ותאריך (10.12.26, ‎server/priority/payments-paid.js‎ — ‎nearPaid‎): קבלת סחורה ב-15.10 ותשלום באותו סכום
 * ב-19.10 — זה התשלום שלה, כשאין מאחוריה מסמך פתוח או תשלום לא מותאם של הספק. השורה יוצאת מ"ממתין לתשלום" (לא בתשלומים של
 * ה-15 הבא): לכספים — ב"סגירת חשבוניות", ליוזם — ב"שולם".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Paid = require('../../../server/priority/payments-paid');
const Payments = require('../../../server/priority/payments');
const Closing = require('../../../server/priority/invoice-closing');

boot();
const admin = user({ full_name: 'מנהלת חשבונות', role: 'admin' });
const TODAY = '2026-12-10';
const pool = async (jobs) => { for (const j of jobs) await j(); };
const it = (ref, amount, date) => ({ ref, supplier: 'S1', amount, beforeVat: 0, date });
const p = (ref, gross, date) => ({ ref, supplier: 'S1', date, gross, net: gross, kind: 'BT', check_no: '' });
const near = (items, payments) => Paid.nearPaid({ items, payments, paid: Paid.guessPaid({ items, payments }).paid });

test('‎nearPaid‎: תשלום 4 ימים אחרי המסמך — ודאי; 11 ימים — לא; לפני המסמך — לא', () => {
  assert.deepEqual([...near([it('A', 4897, '2026-10-15')], [p('BT1', 4897, '2026-10-19')])], ['A']);
  assert.deepEqual([...near([it('A', 4897, '2026-10-15')], [p('BT1', 4897, '2026-10-26')])], []);
  assert.deepEqual([...near([it('A', 4897, '2026-10-15')], [p('BT1', 4897, '2026-10-13')])], []);
});

test('‎nearPaid‎: מסמך פתוח מאחוריו (מוקדם, בלי תשלום) — לא ודאי', () => {
  assert.deepEqual([...near([it('OLD', 900, '2026-09-20'), it('A', 4897, '2026-10-15')], [p('BT1', 4897, '2026-10-19')])], []);
  // המסמך המוקדם שולם — לא מפריע
  assert.deepEqual([...near([it('OLD', 900, '2026-09-20'), it('A', 4897, '2026-10-15')], [p('BT0', 900, '2026-09-22'), p('BT1', 4897, '2026-10-19')])].sort(), ['A', 'OLD']);
});

test('‎nearPaid‎: תשלום לא מותאם מאחוריו (מחודש לפני המסמך) — לא ודאי; ישן יותר — לא מפריע', () => {
  assert.deepEqual([...near([it('A', 4897, '2026-10-15')], [p('BT0', 1234, '2026-10-01'), p('BT1', 4897, '2026-10-19')])], []);
  assert.deepEqual([...near([it('A', 4897, '2026-10-15')], [p('BT0', 1234, '2026-08-01'), p('BT1', 4897, '2026-10-19')])], ['A']);
});

// ---------------------------------------------------------------- resolvePaid ← "שולם" + סגירת חשבוניות
const row = (ref, amount, date) => {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, date, supplier: { code: 'S1', name: 'ספק' }, project: { code: 'P', name: 'פרויקט' },
    amount, total: amount, currency: 'ש"ח', payDay: '2026-12-15', owners: [], people: [], invoices: [], booknum: '1' };
  D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at)
    VALUES (?, 1, ?, ?, ?, 'open', ?, ?, ?, '[]', ?, ?, ?, ?)`, ref, company, type, docno, amount, data.payDay, data.payDay, JSON.stringify(data), date, date, date);
};
const sp = (ref, gross, date) => D.run(`INSERT OR REPLACE INTO supplier_payments (company, ref, supname, kind, check_no, gross, wtax, net, pay_date, updated_at)
  VALUES ('raba', ?, 'S1', 'BT', '', ?, 0, ?, ?, ?)`, ref, gross, gross, date, TODAY);
const get = (ref) => D.get('SELECT stage, paid_how, payment_ref, paid_at, paid_info FROM payment_items WHERE ref = ?', ref);
const clean = () => { for (const t of ['payment_items', 'supplier_payments', 'transfer_signs']) D.run(`DELETE FROM ${t}`); };

test('resolvePaid: קבלה 15.10 ותשלום 19.10 — "שולם" (יוצא מממתין), בסגירת חשבוניות, והיוזם מקבל "שולם"; "להחזיר לממתין" — לא חוזר לבד', async (t) => {
  clean();
  row('raba:receipt:GR26000264', 4897, '2026-10-15');
  sp('BT26000248', 4897, '2026-10-19');
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [] });
  const r = await Paid.resolvePaid(['raba'], { today: TODAY, pool });
  const g = get('raba:receipt:GR26000264');
  assert.equal(g.stage, 'paid');
  assert.equal(g.paid_how, 'manual');
  assert.equal(g.payment_ref, 'BT26000248');
  assert.equal(g.paid_at, '2026-10-19');
  assert.equal(JSON.parse(g.paid_info).near, true);
  assert.deepEqual(r.newlyPaid, ['raba:receipt:GR26000264']);
  assert.deepEqual(Closing.paidRows().map((x) => x.ref), ['raba:receipt:GR26000264'], 'בסגירת חשבוניות');

  await Payments.confirmPaid({ type: 'user', id: admin.id, role: admin.role, name: admin.full_name }, 'raba:receipt:GR26000264', { undo: true });
  await Paid.resolvePaid(['raba'], { today: TODAY, pool });
  const back = get('raba:receipt:GR26000264');
  assert.equal(back.stage, 'open', 'הוחזר ביד — לא נסגר שוב אוטומטית');
  assert.equal(back.paid_how, 'guess');
});

test('resolvePaid: מסמך פתוח מוקדם של אותו ספק — נשאר "נראה ששולם" בממתין', async (t) => {
  clean();
  row('raba:receipt:GR1', 900, '2026-09-20');
  row('raba:receipt:GR2', 4897, '2026-10-15');
  sp('BT2', 4897, '2026-10-19');
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [] });
  await Paid.resolvePaid(['raba'], { today: TODAY, pool });
  assert.equal(get('raba:receipt:GR2').stage, 'open');
  assert.equal(get('raba:receipt:GR2').paid_how, 'guess');
});
