'use strict';
/**
 * 🏢 "שולם מחשבון אשל" (09.12.26): הוראת תשלום (קבלת סחורה, חשבון חלקי, חשבון עסקה) בחברה אחרת, בלי תשלום או חשבונית ספק בחברה
 * שלה, ובאשל העברה / המחאה לאותו ספק (לפי הח.פ.) באותו סכום — מתאריך המסמך ועד 10 ימים אחרי מועד התשלום — **נסגרת: "שולם"**
 * (‎paid_how = payer‎). לא לפני המסמך. לא חד-משמעי — לא נסגר; "שיוך לתשלום" מציע גם את התשלומים של אשל.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Paid = require('../../../server/priority/payments-paid');
const Payments = require('../../../server/priority/payments');
const Notify = require('../../../server/priority/payments-notify');
const Mailer = require('../../../server/integrations/mailer');

boot();
const TODAY = '2026-12-20';
const ESHEL = Paid.PAYER;
const OTHER = 'raba';
const pool = async (jobs) => { for (const j of jobs) await j(); };
const act = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });

// המסמך מ-15.11, מועד התשלום 15.12 — התשלום של אשל נחשב מ-15.11 עד 25.12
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
const how = (ref) => ({ ...D.get('SELECT stage, paid_how, payment_ref, paid_at FROM payment_items WHERE ref = ?', ref) });
const info = (ref) => JSON.parse(D.get('SELECT paid_info FROM payment_items WHERE ref = ?', ref).paid_info || '{}');

function reset(t) {
  for (const tb of ['payment_items', 'supplier_payments', 'priority_suppliers']) D.run(`DELETE FROM ${tb}`);
  Payments._reset();
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [], payReceipts: async () => [], payPartials: async () => [], payDeals: async () => [], priorityUsers: async () => [] });
  vat(OTHER, 'R1', '512345678');
  vat(ESHEL, 'E7', '512345678');   // אותו ספק באשל — מספר אחר, אותו ח.פ.
}

test('🏢 הוראת תשלום ברבץ, העברה מאשל אחרי המסמך באותו סכום — "שולם" מחשבון אשל, סופי; היוזם מקבל "שולם"', async (t) => {
  reset(t);
  const emp = user({ role: 'employee' });
  row(`${OTHER}:partial:PC1`, { owners: [emp.id] });
  sp(ESHEL, 'BT26000500', 'E7', 1000.8, '2026-11-25');
  const r = await Paid.resolvePaid([OTHER], { today: TODAY, pool });
  assert.deepEqual(how(`${OTHER}:partial:PC1`), { stage: 'paid', paid_how: 'payer', payment_ref: 'BT26000500', paid_at: '2026-11-25' });
  assert.equal(info(`${OTHER}:partial:PC1`).payer, ESHEL);
  assert.deepEqual(r.newlyPaid, [`${OTHER}:partial:PC1`]);
  const mails = [];
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (m) => { mails.push(m); return {}; });
  { const S = require('../../../server/priority/priority-settings'); const cur = S.defaults(); t.mock.method(S, 'defaults', () => ({ ...cur, paidMail: 'instant' })); }   // מייל לכל מסמך (המצב הקודם) — בודקים את נוסח ההודעה
  D.setSetting(Notify.FROM_KEY, '2026-01-01');
  assert.equal(await Notify.paid(r.newlyPaid), 1);
  assert.match(mails[0].text, /BT26000500 \(מחשבון אשל הירדן — להחזיר לאשל\)/);
  D.setSetting(Notify.FROM_KEY, null);
  // הרשימה מפריוריטי עוד מחזירה את המסמך (אין חשבונית ספק) — נשאר "שולם", ולא בממתין
  const rep = await Payments.report(act(user({ role: 'admin' })), { today: TODAY, bucket: '' });
  assert.equal(rep.items.some((i) => i.docno === 'PC1'), false);
  const paid = await Payments.report(act(user({ role: 'admin' })), { today: TODAY, view: 'paid' });
  assert.equal(paid.items.find((i) => i.docno === 'PC1')?.payer, ESHEL);
});

test('🏢 לא נסגר: תשלום של אשל לפני המסמך; יותר מ-10 ימים אחרי מועד התשלום; תשלום בחברה עצמה קודם; משויך לחשבונית ספק של אשל; כבר נתפס; ספק בלי ח.פ.', async (t) => {
  reset(t);
  row(`${OTHER}:receipt:GR1`, { data: { amount: 1130 } });       // אשל שילמה 30 יום לפני המסמך
  sp(ESHEL, 'BT26000601', 'E7', 1130, '2026-10-16');
  row(`${OTHER}:receipt:GR2`, { data: { amount: 2370 } });       // 11 ימים אחרי ה-15
  sp(ESHEL, 'BT26000602', 'E7', 2370, '2026-12-26');
  row(`${OTHER}:receipt:GR3`, { data: { amount: 3710 } });       // שולם בחברה עצמה
  sp(OTHER, 'BT1', 'R1', 3710, '2026-11-20');
  sp(ESHEL, 'BT26000603', 'E7', 3710, '2026-11-20');
  row(`${OTHER}:receipt:GR4`, { data: { amount: 4930 } });       // התשלום של אשל משויך לחשבונית ספק שלה
  sp(ESHEL, 'BT26000604', 'E7', 4930, '2026-11-20', { invoiced: 1 });
  row(`${OTHER}:receipt:GR5`, { data: { amount: 5390 } });       // אשל כבר שייכה את התשלום לשורה שלה
  sp(ESHEL, 'BT26000605', 'E7', 5390, '2026-11-20');
  row(`${ESHEL}:receipt:GR90`, { sup: 'E7', data: { amount: 5390 } });
  D.run(`UPDATE payment_items SET paid_how = 'manual', stage = 'paid', payment_ref = 'BT26000605', paid_at = '2026-11-20' WHERE ref = '${ESHEL}:receipt:GR90'`);
  row(`${OTHER}:receipt:GR6`, { sup: 'R9', data: { amount: 6170 } }); // אין ח.פ.
  sp(ESHEL, 'BT26000606', 'E7', 6170, '2026-11-20');
  await Paid.resolvePaid([OTHER], { today: TODAY, pool });
  for (const d of ['GR1', 'GR2', 'GR4', 'GR5', 'GR6']) assert.equal(how(`${OTHER}:receipt:${d}`).stage, 'open', d);
  assert.deepEqual([how(`${OTHER}:receipt:GR3`).paid_how, how(`${OTHER}:receipt:GR3`).payment_ref], ['manual', 'BT1'], 'בחברה עצמה — כמו היום (מ-10.12.26: עד 10 ימים אחרי המסמך — "שולם" לפי סכום ותאריך, ‎nearPaid‎)');
});

test('🏢 לא חד-משמעי (שתי העברות של אשל באותו סכום) — לא נסגר: הצעה להנהלת החשבונות (10.12.26), "שולם" — "שולם" מחשבון אשל', async (t) => {
  reset(t);
  row(`${OTHER}:receipt:GR7`);
  sp(ESHEL, 'BT26000701', 'E7', 1000, '2026-11-20');
  sp(ESHEL, 'BT26000702', 'E7', 1000, '2026-12-01');
  await Paid.resolvePaid([OTHER], { today: TODAY, pool });
  const ref = `${OTHER}:receipt:GR7`;
  assert.equal(how(ref).stage, 'open', 'לא נסגר');
  assert.equal(how(ref).paid_how, 'guess');
  assert.deepEqual([info(ref).suggest, info(ref).via], [true, ESHEL], 'הצעה, מאשל');
  const admin = user({ role: 'admin' });
  t.mock.method(Notify, 'paid', async () => {});
  await Payments.confirmPaid(act(admin), ref);
  assert.deepEqual([how(ref).stage, how(ref).paid_how], ['paid', 'manual']);
  assert.equal(info(ref).via, ESHEL, 'מחשבון אשל נשאר');
  assert.equal(info(ref).suggest, undefined, 'בלי סימני ההצעה');
});

test('❌ "לא זה" (10.12.26): ההצעה מאשל יורדת, השורה בממתין, והתשלום לא מוצע לה שוב ברענון; רק כספים', async (t) => {
  reset(t);
  D.run("DELETE FROM settings WHERE key = 'payments_not_this'");
  row(`${OTHER}:receipt:GR8`);
  sp(ESHEL, 'BT26000801', 'E7', 1000, '2026-11-20');
  sp(ESHEL, 'BT26000802', 'E7', 1000, '2026-12-01');
  await Paid.resolvePaid([OTHER], { today: TODAY, pool });
  const ref = `${OTHER}:receipt:GR8`;
  const first = how(ref).payment_ref;
  assert.ok(first);
  assert.throws(() => Payments.rejectGuess(act(user({ role: 'member' })), ref), (e) => e.status === 403);
  Payments.rejectGuess(act(user({ role: 'admin' })), ref);
  assert.deepEqual([how(ref).stage, how(ref).paid_how, how(ref).payment_ref], ['open', '', '']);
  await Paid.resolvePaid([OTHER], { today: TODAY, pool });
  assert.notEqual(how(ref).payment_ref, first, 'לא אותו תשלום שוב');
});

test('🔗 "שיוך לתשלום" מציע גם את התשלומים של אשל לאותו ספק; שיוך — "שולם" מחשבון אשל; אותו תשלום — לא מוצע לשורה אחרת', async (t) => {
  reset(t);
  const fin = user({ role: 'admin' });
  row(`${OTHER}:receipt:GR8`);
  row(`${OTHER}:receipt:GR9`);
  sp(ESHEL, 'BT26000801', 'E7', 1000, '2026-10-01');   // לפני המסמך — לא נסגר לבד, אבל אפשר לשייך ביד
  sp(ESHEL, 'BT26000802', 'E7', 999, '2026-10-01', { invoiced: 1 });
  const o = Payments.linkOptions(act(fin), `${OTHER}:receipt:GR8`);
  assert.deepEqual(o.fromPayer.map((p) => [p.ref, p.payer, p.match]), [['BT26000801', ESHEL, true]]);
  await assert.rejects(Payments.linkPayment(act(fin), `${OTHER}:receipt:GR8`, 'BT26000802', { payer: ESHEL }), (e) => e.status === 404);
  await Payments.linkPayment(act(fin), `${OTHER}:receipt:GR8`, 'BT26000801', { payer: ESHEL });
  assert.deepEqual([how(`${OTHER}:receipt:GR8`).stage, how(`${OTHER}:receipt:GR8`).payment_ref, info(`${OTHER}:receipt:GR8`).payer], ['paid', 'BT26000801', ESHEL]);
  assert.deepEqual(Payments.linkOptions(act(fin), `${OTHER}:receipt:GR9`).fromPayer, [], 'נתפס');
});

test('🧹 מה שזוהה ששולם (ירוק, 17.12.26 — היה בממתין מ-09.12.26): לא בממתין, לא במועדים ולא בסה"כ; בחיפוש ("הכל") — "שולם"', async (t) => {
  reset(t);
  row(`${OTHER}:receipt:GR20`, { data: { amount: 1000 } });
  row(`${OTHER}:receipt:GR21`, { data: { amount: 5900 } });
  D.run(`UPDATE payment_items SET paid_how = 'guess', paid_at = '2026-11-20', payment_ref = 'BT9', paid_info = '{"kind":"BT","ambiguous":false}' WHERE ref = '${OTHER}:receipt:GR21'`);
  const r = await Payments.report(act(user({ role: 'admin' })), { today: '2026-12-02', bucket: '' });
  assert.deepEqual(r.items.map((i) => i.docno), ['GR20'], 'ישראל: "בלתשלום נמצא רק מה שלא שולם"');
  assert.deepEqual([r.byBucket['2026-12-15'].count, r.byBucket['2026-12-15'].ils], [1, 1000]);
  assert.deepEqual([r.totals.all.count, r.totals.all.ils], [1, 1000]);
  assert.equal(r.paidOut.count, 0);
  const s = await Payments.report(act(user({ role: 'admin' })), { today: '2026-12-02', view: 'all', supplier: 'GR21' });
  assert.deepEqual(s.items.map((i) => [i.docno, i.stage]), [['GR21', 'paid']], 'החיפוש האחד מוצא אותה — "שולם"');
  await Payments._idle();   // הרענון ברקע — לא ממשיך לתוך הבדיקה הבאה
});

test('📋 חשבון חלקי "סופית" / "שולם" (10.12.26): נכנס ללוח; ההעברה ברבץ סוגרת אותו לפי סכום; בחשבונית ספק ששולמה — "שולם", ולא חוזר לממתין ברענון', async (t) => {
  reset(t);
  const pc = (docno, total, status) => ({ DOCNO: docno, CURDATE: '2026-11-29T00:00:00Z', SUPNAME: 'R1', CDES: 'אילה אברן', ORDNAME: 'CO260000017', STATDES: status,
    PROJDOCNO: 'PR26000008', PROJDES: 'הפסגה הירוקה', DISPRICE: Math.round(total / 1.18 * 100) / 100, TOTPRICE: total, CODE: 'ש"ח', MED_PAYCODE: '05', USERLOGIN: 'X', OWNERLOGIN: 'X' });
  const list = [pc('PC30', 15576, 'סופית'), pc('PC31', 5192, 'שולם'), pc('PC32', 7080, 'סופית')];
  Fakes.priority(t, {
    payReceipts: async () => [], payDeals: async () => [], priorityUsers: async () => [], payLedger: async () => [],
    payPartials: async (c) => (c === OTHER ? list : []),
    // PC32 — בחשבונית ספק GI9, ששולמה בכרטיס (התאמה)
    payInvoices: async (c) => (c === OTHER ? [{ IVNUM: 'GI9', SUPNAME: 'R1', PIVDOC_SUBFORM: [{ DOCNO: 'PC32' }] }] : [])
  });
  const admin = act(user({ role: 'admin' }));
  let r = await Payments.report(admin, { today: TODAY, bucket: '' });
  assert.deepEqual(r.items.map((i) => i.docno).sort(), ['PC30', 'PC31', 'PC32'], 'כולם ברשימה — גם "סופית" ו"שולם"');
  sp(OTHER, 'BT26000777', 'R1', 15576, '2026-12-01');
  await Paid.resolvePaid([OTHER], { today: TODAY, pool });
  assert.deepEqual([how(`${OTHER}:partial:PC30`).paid_how, how(`${OTHER}:partial:PC30`).payment_ref], ['manual', 'BT26000777'], 'ההעברה ברבץ — שולם לפי סכום ותאריך (‎nearPaid‎)');
  assert.equal(how(`${OTHER}:partial:PC31`).paid_how, '', '"שולם" בפריוריטי בלי תשלום — עוד ממתין');
  assert.equal(how(`${OTHER}:partial:PC32`).stage, 'invoiced', 'בחשבונית ספק שעוד לא שולמה');
  Payments._reset();
  r = await Payments.report(admin, { today: TODAY, bucket: '' });
  assert.equal(how(`${OTHER}:partial:PC32`).stage, 'invoiced', 'רענון — לא חוזר לממתין');
  assert.deepEqual(D.get(`SELECT invoices FROM payment_items WHERE ref = '${OTHER}:partial:PC32'`).invoices, '["GI9"]', 'החשבונית לא נמחקת ברענון');
  assert.deepEqual(r.items.map((i) => i.docno).sort(), ['PC31'], 'PC32 — בלשונית "בחשבונית", PC30 — "שולם"; בממתין רק PC31');
  assert.equal(how(`${OTHER}:partial:PC30`).stage, 'paid', 'PC30 — לא חוזר לממתין ברענון');
  await Payments._idle();
});
