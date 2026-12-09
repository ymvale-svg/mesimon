'use strict';
/**
 * 🏢 "שולם ע"י אשל" (09.12.26): הוראת תשלום בחברה אחרת, בלי חשבונית ספק, ובאשל תשלום לאותו ספק (לפי הח.פ.) באותו סכום —
 * **הצעה בלבד להנהלת החשבונות**: לא "שולם", בלי הודעה ליוזם, עד "שולם ✅". באקסל — לא בגיליונות לתשלום.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Paid = require('../../../server/priority/payments-paid');
const Payments = require('../../../server/priority/payments');
const S = require('../../../server/core/spreadsheet');
const Closing = require('../../../server/priority/invoice-closing');

boot();
const TODAY = '2026-12-02';
const ESHEL = Paid.PAYER;
const OTHER = 'elad1';
const pool = async (jobs) => { for (const j of jobs) await j(); };
const act = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });

const row = (ref, o = {}) => {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, date: '2026-11-15', supplier: { code: o.sup ?? 'R1', name: 'טוב האימרין' }, project: { code: 'P', name: 'פרויקט' },
    amount: 1000, total: 1000, currency: 'ש"ח', payDay: '2026-12-15', owners: o.owners ?? [], people: [], invoices: [], booknum: '1', ...o.data };
  D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at)
    VALUES (?, 1, ?, ?, ?, 'open', 1000, ?, ?, '[]', ?, ?, ?, ?)`, ref, company, type, docno, data.payDay, data.payDay, JSON.stringify(data), '2026-11-15', '2026-11-15', '2026-11-15');
};
const sp = (company, ref, sup, gross, date, o = {}) => D.run(`INSERT OR REPLACE INTO supplier_payments (company, ref, supname, kind, check_no, gross, wtax, net, pay_date, updated_at, invoiced)
  VALUES (?, ?, ?, ?, '', ?, 0, ?, ?, ?, ?)`, company, ref, sup, ref.slice(0, 2), gross, gross, date, TODAY, o.invoiced ?? 0);
const vat = (company, supname, v) => D.run(`INSERT OR REPLACE INTO priority_suppliers (company, supname, des, vat, sup, updated_at) VALUES (?, ?, '', ?, 0, ?)`, company, supname, v, TODAY);
const how = (ref) => D.get('SELECT stage, paid_how, payment_ref FROM payment_items WHERE ref = ?', ref);

function reset(t) {
  for (const tb of ['payment_items', 'supplier_payments', 'priority_suppliers']) D.run(`DELETE FROM ${tb}`);
  D.setSetting(Paid.OTHER_KEY, {});
  D.setSetting(Paid.OTHER_NO_KEY, {});
  Payments._reset();
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [], payReceipts: async () => [], payPartials: async () => [], payDeals: async () => [], priorityUsers: async () => [] });
  vat(OTHER, 'R1', '512345678');
  vat(ESHEL, 'E7', '512345678');   // אותו ספק באשל — מספר אחר, אותו ח.פ.
}

test('🏢 הוראת תשלום ברבץ + העברה מאשל 30 יום קודם, באותו סכום — הצעה בלבד: לא "שולם", בלי הודעה ליוזם', async (t) => {
  reset(t);
  row(`${OTHER}:receipt:GR1`);
  sp(ESHEL, 'BT26000500', 'E7', 1000.8, '2026-10-16');
  const r = await Paid.resolvePaid([OTHER], { today: TODAY, pool });
  assert.deepEqual({ ...how(`${OTHER}:receipt:GR1`) }, { stage: 'open', paid_how: '', payment_ref: '' }, 'לא נרשם כשולם');
  assert.deepEqual(r.newlyPaid, [], 'בלי "שולם" ליוזם');
  const op = Paid.otherPayOf(`${OTHER}:receipt:GR1`);
  assert.deepEqual([op.payer, op.ref, op.date, op.ambiguous], [ESHEL, 'BT26000500', '2026-10-16', false]);
});

test('🏢 לא מוצע: תשלום בחברה עצמה קודם; תשלום של אשל שמשויך לחשבונית ספק שלה; מוקדם מ-90 יום; ספק בלי ח.פ.; תשלום שאשל כבר שייכה לשורה שלה', async (t) => {
  reset(t);
  row(`${OTHER}:receipt:GR2`, { data: { amount: 2000 } });        // שולם בחברה עצמה
  sp(OTHER, 'BT1', 'R1', 2000, '2026-11-20');
  sp(ESHEL, 'BT26000601', 'E7', 2000, '2026-11-20');
  row(`${OTHER}:receipt:GR3`, { data: { amount: 3000 } });        // התשלום של אשל משויך לחשבונית ספק של אשל
  sp(ESHEL, 'BT26000602', 'E7', 3000, '2026-11-20', { invoiced: 1 });
  row(`${OTHER}:receipt:GR4`, { data: { amount: 4000 } });        // 120 יום לפני המסמך
  sp(ESHEL, 'BT26000603', 'E7', 4000, '2026-07-18');
  row(`${OTHER}:receipt:GR5`, { sup: 'R9', data: { amount: 5000 } }); // אין ח.פ.
  sp(ESHEL, 'BT26000604', 'E7', 5000, '2026-11-20');
  row(`${OTHER}:receipt:GR6`, { data: { amount: 6000 } });        // אשל כבר שייכה את התשלום לשורה שלה
  sp(ESHEL, 'BT26000605', 'E7', 6000, '2026-11-20');
  row(`${ESHEL}:receipt:GR90`, { sup: 'E7', data: { amount: 6000 } });
  D.run(`UPDATE payment_items SET paid_how = 'manual', stage = 'paid', payment_ref = 'BT26000605' WHERE ref = '${ESHEL}:receipt:GR90'`);
  await Paid.resolvePaid([OTHER], { today: TODAY, pool });
  assert.equal(how(`${OTHER}:receipt:GR2`).payment_ref, 'BT1', 'בחברה עצמה — כמו היום');
  assert.deepEqual(Object.keys(Paid.otherPays()), [], 'אף הצעה');
});

test('🏢 "שולם ✅" — נרשם עם התשלום של אשל ומי שילם; "לא זה" — יורד ולא מוצע שוב', async (t) => {
  reset(t);
  const fin = user({ role: 'admin' });
  row(`${OTHER}:receipt:GR10`);
  row(`${OTHER}:receipt:GR11`, { data: { amount: 1500 } });
  sp(ESHEL, 'BT26000700', 'E7', 1000, '2026-11-01');
  sp(ESHEL, 'CH26000701', 'E7', 1500, '2026-11-02');
  await Paid.resolvePaid([OTHER], { today: TODAY, pool });
  const rep = await Payments.report(act(fin), { today: TODAY, bucket: '' });
  assert.equal(rep.items.find((i) => i.docno === 'GR10')?.otherPay?.ref, 'BT26000700', 'בלוח — ממתין, עם ההצעה');

  await Payments.confirmPaid(act(fin), `${OTHER}:receipt:GR10`);
  assert.deepEqual({ ...how(`${OTHER}:receipt:GR10`) }, { stage: 'paid', paid_how: 'manual', payment_ref: 'BT26000700' });
  const info = JSON.parse(D.get(`SELECT paid_info FROM payment_items WHERE ref = '${OTHER}:receipt:GR10'`).paid_info);
  assert.equal(info.payer, ESHEL);
  assert.equal(Paid.otherPayOf(`${OTHER}:receipt:GR10`), null);

  const emp = user({ role: 'employee' });
  assert.throws(() => Payments.rejectOtherPay(act(emp), `${OTHER}:receipt:GR11`), (e) => e.status === 403);
  Payments.rejectOtherPay(act(fin), `${OTHER}:receipt:GR11`);
  await Paid.resolvePaid([OTHER], { today: TODAY, pool });
  assert.equal(Paid.otherPayOf(`${OTHER}:receipt:GR11`), null, 'אותו תשלום — לא שוב');
});

test('🔎 אקסל "ממתין": מה שזוהה ששולם / הצעה של אשל — בגיליון "לבדיקה — לא לתשלום", לא בסה"כ', async (t) => {
  reset(t);
  const base = (docno, o = {}) => ({ ref: `${OTHER}:receipt:${docno}`, company: OTHER, type: 'receipt', docno, booknum: '', date: '2026-11-15', payDay: '2026-12-15',
    supplier: { code: 'R1', name: 'ספק' }, project: { name: 'פ' }, amount: 1000, currency: 'ש"ח', invoices: [], ...o });
  const r = { view: 'pending', items: [base('GR20'), base('GR21', { paidHow: 'guess', paidAt: '2026-11-15', paymentRef: 'BT9' }),
    base('GR22', { otherPay: { payer: ESHEL, payerName: 'אשל הירדן', ref: 'BT26000800', date: '2026-11-01' } })] };
  const sheets = S.readZip(Payments.toXlsx(r), (n) => n.startsWith('xl/'));
  const s1 = sheets.get('xl/worksheets/sheet1.xml').toString('utf8');
  assert.match(s1, /GR20/);
  assert.doesNotMatch(s1, /GR21|GR22/);
  assert.match(s1, /<f>SUM\(I2:I2\)<\/f><v>1000<\/v>/, 'סה"כ — רק מה שלתשלום');
  const s2 = sheets.get('xl/worksheets/sheet2.xml').toString('utf8');
  assert.match(s2, /GR21/);
  assert.match(s2, /הצעה: שולם ע&quot;י אשל הירדן 01\.11\.2026 \(BT26000800\)/);
  assert.match(sheets.get('xl/workbook.xml').toString('utf8'), /לבדיקה — לא לתשלום/);
});

test('🏢 ההצעה — במסך "סגירת חשבוניות" (לא בלוח, 09.12.26): התשלום של אשל, מי שילם, הצעה; אחרי "לא זה" — יורדת', async (t) => {
  reset(t);
  const fin = user({ role: 'admin' });
  row(`${OTHER}:partial:PC30`);
  sp(ESHEL, 'BT26000900', 'E7', 1000, '2026-10-16');
  await Paid.resolvePaid([OTHER], { today: TODAY, pool });
  const it = Closing.rows().find((x) => x.docno === 'PC30');
  assert.deepEqual([it?.proposal, it?.paymentRef, it?.paidAt, it?.payer, it?.payerName, it?.nag.on], [true, 'BT26000900', '2026-10-16', ESHEL, 'אשל הירדן יזום ובנין', false], 'בלי תזכורת לספק');
  Payments.rejectOtherPay(act(fin), `${OTHER}:partial:PC30`);
  assert.equal(Closing.rows().some((x) => x.docno === 'PC30'), false);
});
