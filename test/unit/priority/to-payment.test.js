'use strict';
/**
 * 💸 "תשלום" בלוח התשלומים (‎server/priority/to-payment.js‎; "אפיון — מעקב אישורים ותשלומים.md" סעיף 10): העברה בנקאית / המחאה
 * בטיוטא לפני שיש חשבונית — מי רשאי, כמה מסמכים בתשלום אחד, חשבון הבנק (האחרון של העובד), לא פעמיים, ו"שולם" כשנסגר.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const T = require('../../../server/priority/to-payment');
const Notify = require('../../../server/priority/payments-notify');
const Approvals = require('../../../server/priority/priority-approvals');

boot();
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const admin = user({ full_name: 'מנהל תשלומים', role: 'admin' });
const plain = user({ full_name: 'עובד בלי לוח' });

function item(ref, o = {}) {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, supplier: { code: o.sup ?? '601308', name: 'שוורץ אדריכלים' }, project: { code: '', name: '' }, amount: o.amount ?? 1000, date: o.date ?? '2026-11-01', ...o.data };
  D.run(`INSERT OR REPLACE INTO payment_items (ref, org_id, company, type, docno, stage, amount, data, first_seen, last_seen, stage_at)
    VALUES (?,1,?,?,?,?,?,?,?,?,?)`, ref, company, type, docno, o.stage ?? 'open', data.amount, JSON.stringify(data), D.nowIso(), D.nowIso(), D.nowIso());
}
const reset = () => { D.run('DELETE FROM payment_items'); D.setSetting(T.MAP, {}); D.setUserPref(admin.id, T.PREF, null); };
const banks = { paymentBanks: async (c, kind) => (kind === 'bt' ? [{ cashname: '91012742', des: 'בינלאומי שוטף', n: 9 }, { cashname: '91017553', des: 'בינלאומי 17553', n: 2 }] : [{ cashname: '624202611', des: 'שקל"פ 11/26', n: 3 }]) };

test('options — המסמכים הפתוחים של אותו ספק באותה חברה (כל הסוגים), זה שנלחץ ראשון ומסומן; ספק אחר / חברה אחרת — לא', async (t) => {
  reset();
  item('test11:receipt:GR1', { amount: 1180 });
  item('test11:partial:PC2', { amount: 5000, date: '2026-10-01' });
  item('test11:deal:TI3', { amount: 300 });
  item('test11:receipt:GR9', { sup: '999' });
  item('a160226:receipt:GR8');
  Fakes.priority(t, banks);
  const o = await T.options(actor(admin), 'test11:receipt:GR1', 'ch');
  assert.equal(o.kind, 'ch');
  assert.deepEqual(o.docs.map((d) => d.docno), ['GR1', 'PC2', 'TI3']);
  assert.deepEqual(o.docs.map((d) => d.checked), [true, false, false]);
  assert.equal(o.banks.bt.cashname, '91012742', 'אין בחירה קודמת — הנפוץ');
  assert.equal(o.banks.ch.cashname, '624202611');
});

test('create — העברה בנקאית בטיוטא: הספק, סך המסמכים שסומנו, החשבון, והמסמכים בפרטים; בלי שיוך חשבונית', async (t) => {
  reset();
  item('test11:receipt:GR1', { amount: 1180 });
  item('test11:partial:PC2', { amount: 5000 });
  const p = Fakes.priority(t, banks, { writes: { createPayment: async () => ({ IVNUM: 'T10', IV: 36, wtax: 1854, net: 4326 }) } });
  t.mock.method(Approvals, 'priorityLoginFor', async () => 'RivkaA');
  const r = await T.create(actor(admin), 'test11:receipt:GR1', { kind: 'bt', refs: ['test11:partial:PC2'], cashname: '91017553', payDate: '2026-12-15' });
  assert.equal(r.ivnum, 'T10');
  assert.equal(r.amount, 6180);
  assert.match(r.link, /priform@QINVOICES:T10:test11:/);
  const [co, kind, args] = p.wrote('createPayment')[0].args;
  assert.deepEqual([co, kind], ['test11', 'bt']);
  assert.equal(args.supname, '601308');
  assert.equal(args.amount, 6180);
  assert.equal(args.cashname, '91017553');
  assert.equal(args.payDate, '2026-12-15');
  // הנהלת החשבונות, 03.12.26: "העברה ל<ספק>", הבעלים — מי שלחץ, והניכוי במקור — מה שפריוריטי חישבה
  assert.equal(args.details, 'העברה לשוורץ אדריכלים');
  assert.equal(args.owner, 'RivkaA');
  assert.equal(r.wtax, 1854);
  assert.equal(r.net, 4326);
  assert.equal(p.writes.length, 1, 'רק התשלום — שום שיוך');
  const map = D.getSetting(T.MAP, {});
  assert.equal(map['test11:receipt:GR1'].iv, 36);
  assert.equal(map['test11:partial:PC2'].ivnum, 'T10');
  // הבחירה נזכרת — ברירת המחדל בפעם הבאה
  item('test11:receipt:GR5');
  const o = await T.options(actor(admin), 'test11:receipt:GR5');
  assert.equal(o.banks.bt.cashname, '91017553');
  assert.deepEqual(o.docs.map((d) => d.docno), ['GR5'], 'מה שכבר שולם מהלוח — לא מוצע שוב');
});

test('create — המחאה: מספר ההמחאה, והקישור למסך ההמחאות; סכום שהוקלד גובר על הסך', async (t) => {
  reset();
  item('test11:deal:TI3', { amount: 300 });
  const p = Fakes.priority(t, banks, { writes: { createPayment: async () => ({ IVNUM: 'T4', IV: 7 }) } });
  t.mock.method(Approvals, 'priorityLoginFor', async () => null);
  const r = await T.create(actor(admin), 'test11:deal:TI3', { kind: 'ch', amount: 250.5, cashname: '624202611', checknum: '31574' });
  assert.match(r.link, /HINVOICES:T4/);
  const args = p.wrote('createPayment')[0].args[2];
  assert.equal(args.amount, 250.5);
  assert.equal(args.checknum, '31574');
  assert.match(args.details, /^צ'ק ל/);
  assert.equal(args.owner, '', 'אין משתמש בפריוריטי — נשאר משתמש ה-API');
  assert.equal(r.wtax, null);
});

test('create — חסימות: עובד בלי הלוח, מסמך של ספק אחר, בלי חשבון, סכום אפס, מסמך שכבר לא ממתין — בלי לכתוב', async (t) => {
  reset();
  item('test11:receipt:GR1');
  item('test11:receipt:GR9', { sup: '999' });
  item('test11:receipt:GR7', { stage: 'invoiced' });
  const p = Fakes.priority(t, banks);
  const st = (fn) => fn().then(() => 0, (e) => e.status);
  assert.equal(await st(() => T.create(actor(plain), 'test11:receipt:GR1', { cashname: 'x' })), 403);
  assert.equal(await st(() => T.create(actor(admin), 'test11:receipt:GR1', { cashname: 'x', refs: ['test11:receipt:GR9'] })), 400);
  assert.equal(await st(() => T.create(actor(admin), 'test11:receipt:GR1', {})), 428);
  assert.equal(await st(() => T.create(actor(admin), 'test11:receipt:GR1', { cashname: 'x', amount: 0 })), 400);
  assert.equal(await st(() => T.create(actor(admin), 'test11:receipt:GR7', { cashname: 'x' })), 409);
  assert.equal(p.writes.length, 0);
});

test('create — לחיצה שנייה: התשלום עוד קיים — אותו; נמחק במסך — חדש', async (t) => {
  reset();
  item('test11:receipt:GR1');
  D.setSetting(T.MAP, { 'test11:receipt:GR1': { company: 'test11', kind: 'bt', iv: 36, ivnum: 'T10' } });
  let exists = true;
  const p = Fakes.priority(t, { ...banks, paymentDoc: async () => (exists ? { IVNUM: 'T10', final: false } : null) }, { writes: { createPayment: async () => ({ IVNUM: 'T11', IV: 37 }) } });
  const r1 = await T.create(actor(admin), 'test11:receipt:GR1', { cashname: '91012742' });
  assert.deepEqual([r1.ivnum, r1.existing], ['T10', true]);
  assert.equal(p.writes.length, 0);
  exists = false;
  const r2 = await T.create(actor(admin), 'test11:receipt:GR1', { cashname: '91012742' });
  assert.equal(r2.ivnum, 'T11');
});

test('track — תשלום מהלוח שנסגר בפריוריטי: השורות "שולם" (board, עם המספר החדש), והיוזם מקבל הודעה פעם אחת', async (t) => {
  reset();
  item('test11:receipt:GR1', { data: { owners: [admin.id] } });
  item('test11:partial:PC2', { data: { owners: [admin.id] } });
  const rec = { company: 'test11', kind: 'bt', iv: 36, ivnum: 'T10', final: false };
  D.setSetting(T.MAP, { 'test11:receipt:GR1': rec, 'test11:partial:PC2': rec });
  let calls = 0;
  Fakes.priority(t, { paymentDoc: async () => { calls += 1; return { IVNUM: 'BT26000431', final: true, date: '2026-12-03' }; } });
  const paid = await T.track();
  assert.equal(calls, 1, 'קריאה אחת לתשלום, לא לשורה');
  assert.deepEqual(paid.sort(), ['test11:partial:PC2', 'test11:receipt:GR1']);
  const row = D.get('SELECT stage, paid_at, payment_ref, paid_how FROM payment_items WHERE ref = ?', 'test11:receipt:GR1');
  assert.deepEqual({ ...row }, { stage: 'open', paid_at: '2026-12-03', payment_ref: 'BT26000431', paid_how: 'board' });
  assert.equal(T.paymentsFor(['test11:receipt:GR1'])['test11:receipt:GR1'].ivnum, 'BT26000431');
  assert.deepEqual(await T.track(), [], 'נסגר — לא קוראים שוב');
  // ההודעה: "שולם" גם בלי חשבונית, פעם אחת
  D.setSetting(Notify.FROM_KEY, '2026-01-01');
  assert.equal(await Notify.paid(paid), 2);
  assert.equal(await Notify.paid(paid), 0);
});

test('track — תשלום שנמחק במסך יוצא מהמעקב; טיוטא — נשארת', async (t) => {
  reset();
  item('test11:receipt:GR1');
  item('test11:receipt:GR2');
  D.setSetting(T.MAP, { 'test11:receipt:GR1': { company: 'test11', kind: 'bt', iv: 1, ivnum: 'T1' }, 'test11:receipt:GR2': { company: 'test11', kind: 'ch', iv: 2, ivnum: 'T2' } });
  Fakes.priority(t, { paymentDoc: async (c, kind, iv) => (iv === 1 ? null : { IVNUM: 'T2', final: false }) });
  assert.deepEqual(await T.track(), []);
  assert.deepEqual(Object.keys(D.getSetting(T.MAP, {})), ['test11:receipt:GR2']);
});

test('detailsOf — "העברה ל<ספק>" / "צ\'ק ל<ספק>", עד 48 תווים', () => {
  assert.equal(T.detailsOf('bt', 'יאללה דיגיטל'), 'העברה ליאללה דיגיטל');
  assert.equal(T.detailsOf('ch', 'שוורץ בסנוסוף'), "צ'ק לשוורץ בסנוסוף");
  assert.ok(T.detailsOf('bt', 'א'.repeat(80)).length <= 48);
});

test('invoicePick — חשבונית ידועה למסמך, או "חש. לתעודה <המסמך>"; אחרת — היחידה בסכום המסמך; תשלומים (סכום שלילי) — לא', () => {
  const open = [
    { IVNUM: 'GI1', SUM: 2872, DETAILS: 'חש. לתעודה GR26000001' },
    { IVNUM: 'GI2', SUM: 1000, DETAILS: 'ח-ן שוורץ' },
    { IVNUM: 'GI3', SUM: 1000.4, DETAILS: '' },
    { IVNUM: 'GI4', SUM: 640, DETAILS: '' },
    { IVNUM: 'BT9', SUM: -640, DETAILS: 'העברה' }
  ];
  const ids = (docs) => T.invoicePick(open, docs).map((x) => x.IVNUM);
  assert.deepEqual(ids([{ docno: 'GR26000001', amount: 2872, invoices: [] }]), ['GI1'], 'הפנייה בפרטים');
  assert.deepEqual(ids([{ docno: 'PC5', amount: 9, invoices: ['GI2'] }]), ['GI2'], 'ידועה (מהלוח / מס\' חשבונית)');
  assert.deepEqual(ids([{ docno: 'GR7', amount: 640, invoices: [] }]), ['GI4'], 'היחידה בסכום');
  assert.deepEqual(ids([{ docno: 'GR8', amount: 1000, invoices: [] }]), [], 'שתיים בסכום — לא מנחשים');
  assert.deepEqual(ids([{ docno: 'GR8', amount: 5, invoices: [] }]), [], 'אין התאמה — כלום');
  assert.deepEqual(ids([{ docno: 'GR26000001', amount: 2872, invoices: [] }, { docno: 'GR7', amount: 640, invoices: [] }]), ['GI1', 'GI4'], 'כמה מסמכים');
  assert.deepEqual(T.invoicePick([], [{ docno: '', amount: 1, invoices: [] }]), []);
});

test('create — יש חשבונית על המסמך: ‎pick‎ מקבל את החשבוניות הידועות (מהשורה ומהקבלה), והסכום — של פריוריטי', async (t) => {
  reset();
  item('test11:receipt:GR26000001', { amount: 2872, data: { linkedInvoice: 'GI26000004' } });
  let picked = null;
  const p = Fakes.priority(t, banks, { writes: { createPayment: async (c, k, args) => {
    picked = args.pick([{ IVNUM: 'GI26000004', SUM: 2872, DETAILS: '' }, { IVNUM: 'GI26000005', SUM: 2872, DETAILS: '' }]).map((x) => x.IVNUM);
    return { IVNUM: 'T12', IV: 44, wtax: 861.6, net: 2010.4, amount: 2872, marked: picked };
  } } });
  t.mock.method(Approvals, 'priorityLoginFor', async () => null);
  const r = await T.create(actor(admin), 'test11:receipt:GR26000001', { kind: 'bt', amount: 2800, cashname: '91012742' });
  assert.deepEqual(picked, ['GI26000004'], 'הידועה — לא האחרת באותו סכום');
  assert.deepEqual(r.marked, ['GI26000004']);
  assert.equal(r.amount, 2872, 'הסכום מהחשבונית, לא מה שהוקלד');
  assert.equal(r.net, 2010.4);
  assert.equal(D.getSetting(T.MAP, {})['test11:receipt:GR26000001'].amount, 2872);
  assert.equal(p.wrote('createPayment').length, 1);
});
