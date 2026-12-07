'use strict';
/**
 * 🏦 "מוכנות להעברה" (‎server/priority/transfer-batch.js‎, 06.12.26): הטיוטות שהוכנו מהלוח ועוד לא נסגרו — הרשימה, הכסף (לפני / כולל
 * מע"מ, ניכוי, נטו), חשבון הבנק, האקסל, ו"הפיכה לפקודה" (סגירה בפריוריטי בתאריך שנבחר, לא עתידי).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Priority = require('../../../server/integrations/priority');
const Reports = require('../../../server/integrations/priority-reports');
const ToPayment = require('../../../server/priority/to-payment');
const Notify = require('../../../server/priority/payments-notify');
const SupplierCards = require('../../../server/priority/supplier-cards');
const B = require('../../../server/priority/transfer-batch');

boot();
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const admin = user({ full_name: 'מנהלת החשבונות', role: 'admin' });
const plain = user({ full_name: 'עובד בלי לוח' });

function item(ref, o = {}) {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, supplier: { code: o.sup ?? '601308', name: o.supName ?? 'שוורץ אדריכלים' }, project: { code: '', name: '' }, amount: o.amount ?? 1180, currency: 'ש"ח', ...(o.beforeVat !== undefined ? { beforeVat: o.beforeVat } : {}) };
  D.run(`INSERT OR REPLACE INTO payment_items (ref, org_id, company, type, docno, stage, amount, data, first_seen, last_seen, stage_at)
    VALUES (?,1,?,?,?,'open',?,?,?,?,?)`, ref, company, type, docno, data.amount, JSON.stringify(data), D.nowIso(), D.nowIso(), D.nowIso());
}
const draft = (o = {}) => ({ company: 'test11', kind: 'bt', iv: 45, ivnum: 'T12', amount: 1180, wtax: 300, net: 880, cashname: '91012742', at: '2026-12-06T08:00:00Z', by: admin.id, final: false, ...o });
function reset() {
  D.run('DELETE FROM payment_items');
  D.setSetting(ToPayment.MAP, {});
  D.setSetting(SupplierCards.KEY, {});
}
const TODAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());

test('list — רק לכספים / מנהל; טיוטא אחת לכמה מסמכים — שורה אחת; לפני מע"מ, ניכוי ונטו; הבנק מכרטיס הספק', () => {
  reset();
  item('test11:receipt:GR1', { amount: 1180, beforeVat: 1000 });
  item('test11:partial:PC2', { amount: 590 });   // בלי לפני מע"מ — חלקי 1.18
  item('test11:receipt:GR3', { sup: '700', supName: 'ספק אחר' });
  D.setSetting(ToPayment.MAP, {
    'test11:receipt:GR1': draft({ amount: 1770 }), 'test11:partial:PC2': draft({ amount: 1770 }),
    'test11:receipt:GR3': draft({ iv: 50, ivnum: 'T13', final: true })   // כבר נסגרה — לא ברשימה
  });
  D.setSetting(SupplierCards.KEY, { 'test11:601308': { wtax: 30, banks: [{ bank: '12', bankName: 'הפועלים', branch: '736', account: '595558', main: true }], at: D.nowIso() } });
  assert.throws(() => B.list(actor(plain)), (e) => e.status === 403);
  const r = B.list(actor(admin));
  assert.equal(r.items.length, 1);
  const x = r.items[0];
  assert.deepEqual(x.docs.map((d) => d.docno), ['GR1', 'PC2']);
  assert.equal(x.total, 1770);
  assert.equal(x.beforeVat, 1500);
  assert.deepEqual([x.wtax, x.net], [300, 880], 'מה שפריוריטי חישבה בטיוטא');
  assert.deepEqual(x.bank, { bank: '12', bankName: 'הפועלים', branch: '736', account: '595558' });
  assert.equal(x.details, 'העברה לשוורץ אדריכלים');
  assert.equal(x.by, 'מנהלת החשבונות');
  assert.equal(r.totals.net, 880);
});

test('toXlsx — ספק, לפני / כולל מע"מ, ניכוי, נטו, בנק, סניף, חשבון ופרטים', () => {
  reset();
  item('test11:receipt:GR1', { beforeVat: 1000 });
  D.setSetting(ToPayment.MAP, { 'test11:receipt:GR1': draft({ bank: { code: '20', branch: '523', account: '239605' } }) });
  const buf = B.toXlsx(B.list(actor(admin)));
  assert.equal(buf.subarray(0, 2).toString(), 'PK');
  const text = buf.toString('utf8');
  for (const s of ['לפני מע"מ', 'ניכוי במקור', 'נטו לתשלום', 'סניף', '1000.00', '1180.00', '880.00', '239605', '523', 'העברה לשוורץ אדריכלים']) assert.ok(text.includes(s.replace(/"/g, '&quot;')) || text.includes(s), s);
});

test('close — תאריך עתידי נדחה (פריוריטי לא סוגרת); בלי סימון — שגיאה', async () => {
  reset();
  await assert.rejects(() => B.close(actor(admin), ['test11:bt:45'], { date: '2099-01-15' }), /עתידי/);
  await assert.rejects(() => B.close(actor(admin), [], {}), /לא סומנה/);
  await assert.rejects(() => B.close(actor(plain), ['x'], {}), (e) => e.status === 403);
});

test('close — מעדכן את התאריך, סוגר בפריוריטי (CLOSEQIV), המסמכים "שולם" וההודעה נשלחת; מה שנכשל — נשאר עם הסיבה', async (t) => {
  reset();
  item('test11:receipt:GR1');
  item('test11:receipt:GR2', { sup: '700', supName: 'ספק ב' });
  D.setSetting(ToPayment.MAP, { 'test11:receipt:GR1': draft(), 'test11:receipt:GR2': draft({ iv: 46, ivnum: 'T14' }) });
  const closed = new Set();
  const p = Fakes.priority(t, {
    paymentDraft: async (c, kind, iv) => ({ IVNUM: iv === 45 ? 'T12' : 'T14', final: false, date: '2026-12-01', payDate: '2026-12-01', amount: 1180, wtax: 300, net: 880, bank: {} }),
    paymentDoc: async (c, kind, iv) => (closed.has(iv) ? { IVNUM: 'BT26000004', final: true, date: '2026-12-03', amount: 1180 } : { IVNUM: iv === 45 ? 'T12' : 'T14', final: false, date: '2026-12-03' })
  });
  t.mock.method(Priority, 'allowed', () => ['test11']);
  t.mock.method(Reports, 'available', () => true);
  const acts = [];
  t.mock.method(Reports, 'activate', async (company, form, field, value, ename) => {
    acts.push([company, form, value, ename]);
    if (value === 'T12') { closed.add(45); return { messages: [{ type: 'information', text: 'ההעברה הבנקאית נסגרה בהצלחה.' }] }; }
    return { messages: [{ type: 'error', text: 'חסר חשבון בנק לספק' }] };
  });
  const sent = [];
  t.mock.method(Notify, 'paid', async (refs) => { sent.push(...refs); });

  const r = await B.close(actor(admin), ['test11:bt:45', 'test11:bt:46'], { date: '2026-12-03' });
  assert.deepEqual(p.wrote('setPaymentDate').map((w) => w.args), [['test11', 'bt', 'T12', '2026-12-03'], ['test11', 'bt', 'T14', '2026-12-03']]);
  assert.deepEqual(acts.map((a) => a[3]), ['CLOSEQIV', 'CLOSEQIV']);
  assert.deepEqual([r.closed, r.failed], [1, 1]);
  assert.equal(r.results.find((x) => x.key === 'test11:bt:45').ivnum, 'BT26000004');
  assert.match(r.results.find((x) => x.key === 'test11:bt:46').error, /חסר חשבון בנק/);
  const row = D.get("SELECT paid_at, payment_ref, paid_how FROM payment_items WHERE ref = 'test11:receipt:GR1'");
  assert.deepEqual({ ...row }, { paid_at: '2026-12-03', payment_ref: 'BT26000004', paid_how: 'board' });
  assert.deepEqual(sent, ['test11:receipt:GR1']);
  assert.deepEqual(r.list.items.map((x) => [x.ivnum, x.error]), [['T14', 'חסר חשבון בנק לספק']], 'רק מה שנכשל נשאר, עם הסיבה');
});

test('close — חברה שאינה פתוחה לכתיבה: לא נוגעים בפריוריטי', async (t) => {
  reset();
  item('a160226:receipt:GR1');
  D.setSetting(ToPayment.MAP, { 'a160226:receipt:GR1': draft({ company: 'a160226' }) });
  const p = Fakes.priority(t, {});
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'activate', async () => { throw new Error('לא אמור לרוץ'); });
  const r = await B.close(actor(admin), ['a160226:bt:45'], { date: TODAY });
  assert.equal(r.failed, 1);
  assert.match(r.results[0].error, /אינה פתוחה לכתיבה/);
  assert.equal(p.writes.length, 0);
});

test('close — תאריך זהה לטיוטא: בלי לעדכן תאריך; טיוטא שכבר נסגרה במסך — "שולם" בלי לסגור שוב', async (t) => {
  reset();
  item('test11:receipt:GR1');
  item('test11:receipt:GR2', { sup: '700' });
  D.setSetting(ToPayment.MAP, { 'test11:receipt:GR1': draft(), 'test11:receipt:GR2': draft({ iv: 46, ivnum: 'T14' }) });
  let doneOnce = false;
  const p = Fakes.priority(t, {
    paymentDraft: async (c, k, iv) => (iv === 46 ? { IVNUM: 'BT9', final: true, date: TODAY, payDate: TODAY, bank: {} } : { IVNUM: 'T12', final: false, date: TODAY, payDate: TODAY, bank: {} }),
    paymentDoc: async () => (doneOnce ? { IVNUM: 'BT10', final: true, date: TODAY } : null)
  });
  t.mock.method(Priority, 'allowed', () => ['test11']);
  t.mock.method(Reports, 'available', () => true);
  const acts = [];
  t.mock.method(Reports, 'activate', async (c, f, k, v) => { acts.push(v); doneOnce = true; return { messages: [] }; });
  t.mock.method(Notify, 'paid', async () => {});
  const r = await B.close(actor(admin), ['test11:bt:45', 'test11:bt:46'], {});
  assert.equal(r.closed, 2);
  assert.deepEqual(acts, ['T12'], 'רק הטיוטא שעוד פתוחה');
  assert.equal(p.wrote('setPaymentDate').length, 0);
  assert.equal(B.list(actor(admin)).items.length, 0);
});

test('refresh — הסכומים והבנק מהטיוטא; נמחקה במסך — יוצאת מהרשימה', async (t) => {
  reset();
  item('test11:receipt:GR1');
  item('test11:receipt:GR2', { sup: '700' });
  D.setSetting(ToPayment.MAP, { 'test11:receipt:GR1': draft({ wtax: null, net: null }), 'test11:receipt:GR2': draft({ iv: 46, ivnum: 'T14' }) });
  Fakes.priority(t, {
    paymentDraft: async (c, k, iv) => (iv === 46 ? null : { IVNUM: 'T12', final: false, date: TODAY, payDate: TODAY, amount: 1180, wtax: 354, net: 826, cashname: '91012742', details: 'העברה לשוורץ', bank: { code: '12', branch: '45', account: '45678' } })
  });
  t.mock.method(Notify, 'paid', async () => {});
  const r = await B.refresh(actor(admin));
  assert.equal(r.items.length, 1);
  assert.deepEqual([r.items[0].wtax, r.items[0].net], [354, 826]);
  assert.deepEqual(r.items[0].bank, { bank: '12', bankName: '', branch: '45', account: '45678' });
  assert.equal(ToPayment.made()['test11:receipt:GR2'], undefined);
});
