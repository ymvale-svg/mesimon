'use strict';
/**
 * 🔎 למה "טרם שולם" (‎Paid.whyUnpaid‎, 09.12.26): תשלום בחברה אחרת · לפני תאריך המסמך · כבר שויך · משויך לחשבונית · בסכום אחר · אין.
 * ו"רענון מפריוריטי" ביד — מריץ גם את "שולם" מחדש (היה: פעם ביום בלבד).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { boot, D } = require('../../helpers/db');
const Paid = require('../../../server/priority/payments-paid');

boot();
const TODAY = '2026-12-09';
const row = (ref, amount, o = {}) => {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, date: o.date ?? '2026-10-01', supplier: { code: o.sup ?? 'S1', name: 'ספק' }, project: { code: 'P', name: 'פ' },
    amount, total: amount, currency: 'ש"ח', payDay: '2026-11-15', owners: [], people: [], invoices: [] };
  D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at, payment_ref, paid_how)
    VALUES (?, 1, ?, ?, ?, 'open', ?, ?, ?, '[]', ?, ?, ?, ?, ?, ?)`, ref, company, type, docno, amount, data.payDay, data.payDay, JSON.stringify(data), TODAY, TODAY, TODAY, o.payRef ?? '', o.payRef ? 'manual' : '');
  return D.get('SELECT * FROM payment_items WHERE ref = ?', ref);
};
const sp = (company, ref, gross, date, sup = 'S1', invoiced = 0) => D.run(`INSERT OR REPLACE INTO supplier_payments (company, ref, supname, kind, check_no, gross, wtax, net, pay_date, updated_at, invoiced)
  VALUES (?, ?, ?, ?, '', ?, 0, ?, ?, ?, ?)`, company, ref, sup, ref.slice(0, 2), gross, gross, date, TODAY, invoiced);
const supIdx = (company, supname, vat) => D.run('INSERT OR REPLACE INTO priority_suppliers (company, supname, des, vat, sup, updated_at) VALUES (?, ?, ?, ?, 0, ?)', company, supname, 'ספק', vat, TODAY);
const clean = () => { for (const t of ['payment_items', 'supplier_payments', 'priority_suppliers']) D.run(`DELETE FROM ${t}`); };
const why = (r) => Paid.whyUnpaid([r]).get(r.ref);

test('whyUnpaid: תשלום באותו סכום מחברה אחרת (אותו ח.פ.) — "other", עם שם החברה', () => {
  clean();
  const r = row('raba:receipt:GR1', 5000, { sup: '700100' });
  supIdx('raba', '700100', '512345678');
  supIdx('a160226', '600555', '512345678');
  sp('a160226', 'BT26000901', 5000, '2026-10-20', '600555');
  const w = why(r);
  assert.equal(w.code, 'other');
  assert.match(w.text, /מאשל הירדן יזום ובנין: BT26000901 \(20\.10\)/);
  assert.equal(w.payments[0].company, 'a160226');
});

test('whyUnpaid: לפני תאריך המסמך — "early"; כבר שויך לשורה אחרת — "taken"; משויך לחשבונית — "invoiced"; מתאים — "found"', () => {
  clean();
  const a = row('raba:receipt:GR2', 1000, { date: '2026-10-10' });
  sp('raba', 'BT1', 1000, '2026-09-01');
  assert.equal(why(a).code, 'early');
  clean();
  row('raba:receipt:GR9', 1000, { payRef: 'BT2' });
  const b = row('raba:receipt:GR3', 1000);
  sp('raba', 'BT2', 1000, '2026-10-15');
  assert.equal(why(b).code, 'taken');
  assert.match(why(b).text, /GR9/);
  clean();
  const c = row('raba:receipt:GR4', 1000);
  sp('raba', 'BT3', 1000, '2026-10-15', 'S1', 1);
  assert.equal(why(c).code, 'invoiced');
  clean();
  const d = row('raba:receipt:GR5', 1000);
  sp('raba', 'BT4', 1000, '2026-10-15');
  assert.equal(why(d).code, 'found');
});

test('whyUnpaid: תשלומים לספק בסכום אחר — "amount"; בלי תשלום בכלל — "none"', () => {
  clean();
  const a = row('raba:receipt:GR6', 1000);
  sp('raba', 'BT5', 2500, '2026-10-15');
  assert.equal(why(a).code, 'amount');
  assert.match(why(a).text, /₪2,500/);
  clean();
  const b = row('raba:receipt:GR7', 1000);
  assert.equal(why(b).code, 'none');
});

test('"רענון מפריוריטי" ביד מריץ גם את "שולם" ואת התשלומים מהדוח מחדש (לא רק פעם ביום)', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../../server/priority/payments.js'), 'utf8');
  assert.match(src, /reload\(\{ force: true \}\)/);
  assert.match(src, /void stage2\(\{ force \}\)/);
  assert.match(src, /SupplierPayments\.sync\(\{ force: forced \}\)/);
});
