'use strict';
/**
 * 🧾 יומן הפעולות הכספיות בלוח התשלומים (‎server/priority/finance-audit.js‎, #376): כל פעולה נרשמת בטבלה ‎finance_audit‎ —
 * טיוטת תשלום, "שולם" ביד והחזרה, חשבונית ספק (הייצוא לאקסל — ב-‎test/api/priority.test.js‎) — גם כשנכשלה, עם הקוד.
 * החשבון — ממוסך; היומן לא ניתן לעריכה ולמחיקה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const FA = require('../../../server/priority/finance-audit');
const ToPayment = require('../../../server/priority/to-payment');
const ToInvoice = require('../../../server/priority/to-invoice');
const Payments = require('../../../server/priority/payments');
const Notify = require('../../../server/priority/payments-notify');
const Approvals = require('../../../server/priority/priority-approvals');

boot();
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const admin = user({ full_name: 'מנהלת כספים', role: 'admin' });
const plain = user({ full_name: 'עובד בלי לוח' });

function item(ref, o = {}) {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, supplier: { code: '601308', name: 'שוורץ אדריכלים' }, project: { code: '', name: '' }, amount: o.amount ?? 1000, date: '2026-11-01' };
  D.run(`INSERT OR REPLACE INTO payment_items (ref, org_id, company, type, docno, stage, amount, payment_ref, paid_how, data, first_seen, last_seen, stage_at)
    VALUES (?,1,?,?,?,?,?,?,?,?,?,?,?)`, ref, company, type, docno, o.stage ?? 'open', data.amount, o.paymentRef ?? '', o.paidHow ?? '', JSON.stringify(data), D.nowIso(), D.nowIso(), D.nowIso());
}
const reset = () => { D.run('DELETE FROM payment_items'); D.setSetting(ToPayment.MAP, {}); D.setSetting(ToInvoice.MAP, {}); };
const last = () => D.get('SELECT * FROM finance_audit ORDER BY id DESC LIMIT 1');
const count = () => D.get('SELECT COUNT(*) AS c FROM finance_audit').c;
const banks = { paymentBanks: async () => [{ cashname: '91012742', des: 'בינלאומי שוטף', n: 9 }] };

test('mask — רק 4 התווים האחרונים של החשבון', () => {
  assert.equal(FA.mask('91012742'), '…2742');
  assert.equal(FA.mask('12'), '…');
  assert.equal(FA.mask(''), '');
});

test('payment-draft — טיוטת תשלום שנפתחה: מי, חברה, השורות, המסמך, הסכום, הספק והחשבון ממוסך', async (t) => {
  reset();
  item('test11:receipt:GR1', { amount: 1180 });
  Fakes.priority(t, banks, { writes: { createPayment: async () => ({ IVNUM: 'T10', IV: 36 }) } });
  t.mock.method(Approvals, 'priorityLoginFor', async () => null);
  await ToPayment.create(actor(admin), 'test11:receipt:GR1', { kind: 'bt', cashname: '91012742' });
  const r = last();
  assert.deepEqual({ action: r.action, user_id: r.user_id, user_name: r.user_name, company: r.company, ref: r.ref, doc: r.doc, amount: r.amount, supplier: r.supplier, account: r.account, status: r.status },
    { action: 'payment-draft', user_id: admin.id, user_name: 'מנהלת כספים', company: 'test11', ref: 'test11:receipt:GR1', doc: 'T10', amount: 1180, supplier: '601308', account: '…2742', status: 'ok' });
  assert.doesNotMatch(JSON.stringify(r), /91012742/, 'מספר החשבון המלא לא נשמר');
  // כבר נפתח — לא נרשם שוב
  const n = count();
  const again = await ToPayment.create(actor(admin), 'test11:receipt:GR1', { kind: 'bt', cashname: '91012742' });
  assert.equal(again.existing, true);
  assert.equal(count(), n);
});

test('payment-draft — נכשל: פריוריטי סירבה (502) ועובד בלי הרשאה (403) נרשמים; חסר חשבון (428, החלון שואל) — לא', async (t) => {
  reset();
  item('test11:receipt:GR2', { amount: 500 });
  Fakes.priority(t, banks, { writes: { createPayment: async () => { throw new Error('אין הרשאה למסך'); } } });
  t.mock.method(Approvals, 'priorityLoginFor', async () => null);
  await assert.rejects(() => ToPayment.create(actor(admin), 'test11:receipt:GR2', { kind: 'bt', cashname: '91012742' }));
  assert.deepEqual([last().action, last().status, last().amount], ['payment-draft', 'error:502', 500]);
  assert.match(last().error, /אין הרשאה למסך/);
  await assert.rejects(() => ToPayment.create(actor(plain), 'test11:receipt:GR2', { kind: 'bt', cashname: '91012742' }));
  assert.deepEqual([last().user_id, last().status], [plain.id, 'error:403']);
  const n = count();
  await assert.rejects(() => ToPayment.create(actor(admin), 'test11:receipt:GR2', { kind: 'bt' }), (e) => e.status === 428);
  assert.equal(count(), n);
});

test('supplier-invoice — חשבונית שנוצרה, וגם כשהמשיכה נכשלה (עם מספר הטיוטא)', async (t) => {
  reset();
  item('test11:receipt:GR3', { amount: 2000 });
  Fakes.priority(t, {}, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T12' }) } });
  await ToInvoice.create(actor(admin), 'test11:receipt:GR3', { date: '2026-11-20', booknum: '55' });
  assert.deepEqual([last().action, last().doc, last().amount, last().supplier, last().status], ['supplier-invoice', 'T12', 2000, '601308', 'ok']);
  item('test11:receipt:GR4', { amount: 300 });
  Fakes.priority(t, {}, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T14' }), pullToInvoice: async () => { throw new Error('התעודה אינה מיועדת לחיוב'); } } });
  await assert.rejects(() => ToInvoice.create(actor(admin), 'test11:receipt:GR4', { date: '2026-11-20', booknum: '56' }));
  assert.deepEqual([last().action, last().doc, last().amount, last().status], ['supplier-invoice', 'T14', 300, 'error:502']);
});

test('mark-paid / unmark-paid — "שולם" ביד והחזרה נרשמים; ניסיון שנדחה — עם הקוד', async (t) => {
  reset();
  t.mock.method(Notify, 'paid', async () => {});
  item('test11:deal:TI9', { amount: 750, paymentRef: 'BT77' });
  await assert.rejects(() => Payments.confirmPaid(actor(plain), 'test11:deal:TI9'), (e) => e.status === 403);
  assert.deepEqual([last().action, last().status, last().user_id], ['mark-paid', 'error:403', plain.id]);
  await Payments.confirmPaid(actor(admin), 'test11:deal:TI9');
  assert.deepEqual([last().action, last().ref, last().doc, last().amount, last().supplier, last().status], ['mark-paid', 'test11:deal:TI9', 'BT77', 750, '601308', 'ok']);
  await Payments.confirmPaid(actor(admin), 'test11:deal:TI9', { undo: true });
  assert.deepEqual([last().action, last().status], ['unmark-paid', 'ok']);
  await assert.rejects(() => Payments.confirmPaid(actor(admin), 'test11:deal:TI9', { undo: true }), (e) => e.status === 409);
  assert.deepEqual([last().action, last().status], ['unmark-paid', 'error:409']);
});

test('היומן — רק מוסיפים: עריכה ומחיקה נחסמות ב-DB; list — החדש קודם', () => {
  FA.record({ actor: actor(admin), action: 'export-xlsx', ref: 'view=pending' });
  assert.throws(() => D.run("UPDATE finance_audit SET status = 'ok'"), /אינו ניתן לעריכה/);
  assert.throws(() => D.run('DELETE FROM finance_audit'), /אינו ניתן למחיקה/);
  const items = FA.list({ limit: 2 });
  assert.equal(items.length, 2);
  assert.equal(items[0].action, 'export-xlsx');
  assert.ok(items[0].id > items[1].id);
  // פעולה לא מוכרת — לא נרשמת ולא זורקת
  const n = count();
  FA.record({ actor: actor(admin), action: 'something' });
  assert.equal(count(), n);
});
