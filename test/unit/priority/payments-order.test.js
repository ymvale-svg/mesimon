'use strict';
/**
 * 📅 "שולם" לפי הוראת ההעברה (07.12.26, ‎server/priority/payments-paid.js‎ — ‎orderPaid‎, ‎payerPaid‎):
 *   • תשלום לאותו ספק באותו סכום עד 10 ימים אחרי תאריך ההוראה — "שולם" (ודאי);
 *   • אין — חודש אחורה — הצעה לבדיקה (לא "שולם", בלי הודעה ליוזם);
 *   • אין בחברה עצמה — באשל (אותו ספק לפי ח.פ.) — "שולם מאשל".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Paid = require('../../../server/priority/payments-paid');
const Payments = require('../../../server/priority/payments');

boot();
const TODAY = '2026-12-07';
const pool = async (jobs) => { for (const j of jobs) await j(); };
const it = (ref, amount, due, o = {}) => ({ ref, supplier: 'S1', amount, beforeVat: 0, date: '2026-09-01', due, ...o });
const p = (ref, gross, date, o = {}) => ({ ref, supplier: 'S1', date, gross, net: gross, kind: ref.slice(0, 2), check_no: '', ...o });

test('‎orderPaid‎: עד 10 ימים אחרי ההוראה — ודאי; 11 ימים — לא; חודש אחורה — הצעה; יותר מחודש — לא', () => {
  const { paid, rest } = Paid.orderPaid({
    items: [it('A', 1000, '2026-11-20'), it('B', 2000, '2026-11-20'), it('C', 3000, '2026-11-20'), it('D', 4000, '2026-11-20')],
    payments: [p('BT1', 1000, '2026-11-30'), p('BT2', 2000, '2026-12-01'), p('BT3', 3000, '2026-10-25'), p('BT4', 4000, '2026-10-19')]
  });
  assert.equal(paid.get('A')?.ref, 'BT1', '10 ימים אחרי — ודאי');
  assert.equal(paid.get('A').ambiguous, false);
  assert.equal(paid.has('B'), false, '11 ימים אחרי — לא כאן');
  assert.equal(paid.get('C')?.ref, 'BT3', '26 ימים לפני — הצעה');
  assert.equal(paid.get('C').suggest, true);
  assert.equal(paid.get('C').ambiguous, true, 'הצעה — לבדיקה, בלי הודעה ליוזם');
  assert.equal(paid.has('D'), false, '32 ימים לפני — לא');
  assert.deepEqual(rest.map((x) => x.ref), ['B', 'D']);
});

test('‎orderPaid‎: אחד מול אחד — ודאי קודם להצעה; הקרוב לתאריך; הנטו שבהוראה (אחרי ניכוי) נחשב; בלי הוראה — לא כאן', () => {
  // שתי הוראות לאותו ספק ובאותו סכום: התשלום של 25.11 ודאי ל-X (אחרי 20.11), ולא הצעה ל-Y (לפני 01.12)
  const two = Paid.orderPaid({ items: [it('Y', 500, '2026-12-01'), it('X', 500, '2026-11-20')], payments: [p('BT1', 500, '2026-11-25'), p('BT2', 500, '2026-12-03')] });
  assert.equal(two.paid.get('X')?.ref, 'BT1');
  assert.equal(two.paid.get('Y')?.ref, 'BT2');
  assert.equal(two.paid.get('Y').ambiguous, false);
  const near = Paid.orderPaid({ items: [it('A', 700, '2026-11-20')], payments: [p('BT9', 700, '2026-11-29'), p('BT8', 700, '2026-11-21')] });
  assert.equal(near.paid.get('A')?.ref, 'BT8', 'הקרוב לתאריך ההוראה');
  const net = Paid.orderPaid({ items: [it('N', 11800, '2026-11-20', { orderNet: 11300 })], payments: [p('BT5', 11300, '2026-11-22', { net: 11300 })] });
  assert.equal(net.paid.get('N')?.ref, 'BT5', 'הנטו להעברה מההוראה');
  assert.equal(net.paid.get('N').exVat, undefined);
  const none = Paid.orderPaid({ items: [it('Z', 700, '')], payments: [p('BT1', 700, '2026-11-21')] });
  assert.equal(none.paid.size, 0);
  assert.deepEqual(none.rest.map((x) => x.ref), ['Z']);
});

// ---------------------------------------------------------------- resolvePaid: הוראה ← תשלום בחברה, ובאשל
const row = (ref, amount, o = {}) => {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, date: '2026-09-01', supplier: { code: o.sup ?? 'S1', name: o.supName ?? 'ספק' }, project: { code: 'P', name: 'פרויקט' },
    amount, total: amount, currency: 'ש"ח', payDay: '2026-12-15', owners: [], people: [], invoices: [], booknum: '1' };
  D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at)
    VALUES (?, 1, ?, ?, ?, 'open', ?, ?, ?, '[]', ?, ?, ?, ?)`, ref, company, type, docno, amount, data.payDay, data.payDay, JSON.stringify(data), '2026-09-01', '2026-09-01', '2026-09-01');
};
const order = (ref, net, at, status = 'approved') => {
  const [company] = ref.split(':');
  D.run(`INSERT INTO transfer_signs (org_id, ref, company, net, status, created_at, done_at) VALUES (1, ?, ?, ?, ?, ?, ?)`, ref, company, net, status, `${at}T08:00:00.000Z`, status === 'approved' ? `${at}T09:00:00.000Z` : null);
};
const sp = (company, ref, gross, date, sup = 'S1') => D.run(`INSERT OR REPLACE INTO supplier_payments (company, ref, supname, kind, check_no, gross, wtax, net, pay_date, updated_at)
  VALUES (?, ?, ?, ?, '', ?, 0, ?, ?, ?)`, company, ref, sup, ref.slice(0, 2), gross, gross, date, TODAY);
const supIdx = (company, supname, vat, des = 'ספק') => D.run(`INSERT OR REPLACE INTO priority_suppliers (company, supname, des, vat, sup, updated_at) VALUES (?, ?, ?, ?, 0, ?)`, company, supname, des, vat, TODAY);
const get = (ref) => { const r = D.get('SELECT stage, paid_how, payment_ref, paid_at, paid_info FROM payment_items WHERE ref = ?', ref); return { stage: r.stage, how: r.paid_how, pay: r.payment_ref, at: r.paid_at, info: JSON.parse(r.paid_info || '{}') }; };
const clean = () => { for (const t of ['payment_items', 'supplier_payments', 'transfer_signs', 'priority_suppliers']) D.run(`DELETE FROM ${t}`); };

test('resolvePaid: הוראת העברה ברבץ — אין תשלום ברבץ; באשל (אותו ח.פ., קוד ספק אחר) העברה 3 ימים אחרי — "שולם מאשל", והיוזם מקבל "שולם"', async (t) => {
  clean();
  row('raba:receipt:GR1', 19375.6, { sup: '700100' });
  order('raba:receipt:GR1', 19375.6, '2026-12-01');
  supIdx('raba', '700100', '512345678');
  supIdx('a160226', '600555', '512345678');
  sp('a160226', 'BT26000900', 19375.6, '2026-12-04', '600555');
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [] });
  const r = await Paid.resolvePaid(['raba', 'a160226'], { today: TODAY, pool });
  const g = get('raba:receipt:GR1');
  assert.equal(g.stage, 'paid', 'שולם — לא "נראה ששולם" (08.12.26)');
  assert.equal(g.how, 'manual');
  assert.equal(g.pay, 'BT26000900');
  assert.equal(g.at, '2026-12-04');
  assert.equal(g.info.via, 'a160226');
  assert.equal(g.info.order, true);
  assert.deepEqual(r.newlyPaid, ['raba:receipt:GR1']);
  // ריצה נוספת — אותה העברה של אשל לא נתפסת לשורה אחרת של רבץ באותו סכום
  row('raba:receipt:GR1b', 19375.6, { sup: '700100' });
  order('raba:receipt:GR1b', 19375.6, '2026-12-02');
  await Paid.resolvePaid(['raba', 'a160226'], { today: TODAY, pool });
  assert.equal(get('raba:receipt:GR1b').how, '');
  assert.equal(get('raba:receipt:GR1').pay, 'BT26000900');
});

test('resolvePaid: התשלום ברבץ עצמו — קודם לאשל; תשלום של אשל שכבר שויך לשורה של אשל — לא מוצע לרבץ', async (t) => {
  clean();
  row('raba:receipt:GR2', 5000);
  order('raba:receipt:GR2', 5000, '2026-12-01');
  sp('raba', 'BT26000050', 5000, '2026-12-02');
  supIdx('raba', 'S1', '511111111');
  supIdx('a160226', 'S9', '511111111');
  sp('a160226', 'BT26000777', 5000, '2026-12-02', 'S9');
  row('raba:receipt:GR3', 8000);
  order('raba:receipt:GR3', 8000, '2026-12-01');
  row('a160226:receipt:GR4', 8000, { sup: 'S9' });
  sp('a160226', 'BT26000888', 8000, '2026-12-03', 'S9');
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [] });
  await Paid.resolvePaid(['raba', 'a160226'], { today: TODAY, pool });
  assert.equal(get('raba:receipt:GR2').pay, 'BT26000050', 'הוראה ברבץ — קודם ברבץ');
  assert.equal(get('raba:receipt:GR2').info.via, undefined);
  assert.equal(get('a160226:receipt:GR4').pay, 'BT26000888', 'אשל — קודם לשורה של אשל');
  assert.equal(get('raba:receipt:GR3').how, '', 'התשלום של אשל כבר שויך — אין שולם לרבץ');
});

test('resolvePaid: תשלום עד חודש לפני ההוראה — הצעה (לא "שולם", בלי הודעה); בתצוגה — "הצעה", ונספר כ"לא שולם"', async (t) => {
  clean();
  row('raba:receipt:GR5', 1200);
  order('raba:receipt:GR5', 1200, '2026-12-01');
  sp('raba', 'BT26000060', 1200, '2026-11-10');
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [] });
  const r = await Paid.resolvePaid(['raba'], { today: TODAY, pool });
  const g = get('raba:receipt:GR5');
  assert.equal(g.pay, 'BT26000060');
  assert.equal(g.info.suggest, true);
  assert.equal(g.info.ambiguous, true);
  assert.deepEqual(r.newlyPaid, [], 'הצעה — בלי "שולם" ליוזם');
});

// 09.12.26 ("שולם מחשבון אשל"): גם שורה בלי הוראת העברה נבדקת באשל — מתאריך המסמך ועד 10 ימים אחרי ה-15 (היה: לא נבדקת)
test('resolvePaid: שורה בלי הוראת העברה — נבדקת באשל ("שולם מחשבון אשל", ‎otherPayer‎)', async (t) => {
  clean();
  row('raba:receipt:GR6', 3300, { sup: '700100' });
  supIdx('raba', '700100', '512345678');
  supIdx('a160226', '600555', '512345678');
  sp('a160226', 'BT26000901', 3300, '2026-12-04', '600555');
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [] });
  await Paid.resolvePaid(['raba', 'a160226'], { today: TODAY, pool });
  assert.equal(get('raba:receipt:GR6').how, 'payer');
});

test('payText (אקסל): הצעה — "הצעה … לבדיקה"; שולם מאשל — "מאשל הירדן"', () => {
  const base = { paidHow: 'guess', paidAt: '2026-12-04', paymentRef: 'BT26000900' };
  assert.match(Payments.payText({ ...base, paySuggest: true }), /^הצעה: שולם 04\.12\.2026 \(BT26000900\) — לפני הוראת ההעברה, לבדיקה$/);
  assert.match(Payments.payText({ ...base, payVia: 'a160226', payViaName: 'אשל הירדן יזום ובנין' }), /\(BT26000900 — מאשל הירדן יזום ובנין\)/);
});

test('שולם לפי הוראת העברה: מי שיזם (ומנהל המחלקה) מקבל "שולם — ההעברה בוצעה", עם "מחשבון אשל"', async (t) => {
  clean();
  const { user } = require('../../helpers/db');
  const Mailer = require('../../../server/integrations/mailer');
  const Notify = require('../../../server/priority/payments-notify');
  const emp = user({ role: 'employee' });
  row('raba:receipt:GR7', 4200, { sup: '700100' });
  const d = JSON.parse(D.get("SELECT data FROM payment_items WHERE ref = 'raba:receipt:GR7'").data);
  D.run("UPDATE payment_items SET data = ? WHERE ref = 'raba:receipt:GR7'", JSON.stringify({ ...d, owners: [emp.id] }));
  order('raba:receipt:GR7', 4200, '2026-12-01');
  supIdx('raba', '700100', '512345678');
  supIdx('a160226', '600555', '512345678');
  sp('a160226', 'BT26000950', 4200, '2026-12-03', '600555');
  const mails = [];
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (m) => { mails.push(m); });
  { const S = require('../../../server/priority/priority-settings'); const cur = S.defaults(); t.mock.method(S, 'defaults', () => ({ ...cur, paidMail: 'instant' })); }   // מייל לכל מסמך (המצב הקודם) — בודקים את נוסח ההודעה
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [] });
  const r = await Paid.resolvePaid(['raba', 'a160226'], { today: TODAY, pool });
  D.setSetting(Notify.FROM_KEY, '2026-01-01');
  await Notify.paid(r.newlyPaid);
  D.setSetting(Notify.FROM_KEY, null);
  const mine = mails.filter((m) => m.to === emp.email);
  assert.equal(mine.length, 1);
  assert.match(mine[0].subject, /^💰 שולם:/);
  assert.match(mine[0].text, /ההעברה בוצעה, לפי הוראת ההעברה — מחשבון אשל הירדן יזום ובנין/);
  assert.doesNotMatch(mine[0].text, /נראה ששולם/);
});
