'use strict';
/**
 * 📅 "תאריך לתשלום" בלוח התשלומים (‎server/priority/planned-pay-date.js‎; עובד/ת ביקש/ה ב-03.12.26, אושר 17.12.26 —
 * "אפיון — רשימת תשלומים ל-15.md"): נקבע במשימון ומוצג במקום המועד המחושב; לפריוריטי — רק אחרי אישור מפורש, רק לחברה
 * שפתוחה לכתיבה, ורק בחשבון עסקה / חשבונית ספק. פריוריטי — תמיד מזויפת.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Priority = require('../../../server/integrations/priority');
const Planned = require('../../../server/priority/planned-pay-date');
const Payments = require('../../../server/priority/payments');

boot();
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const admin = user({ full_name: 'מנהלת חשבונות', role: 'admin' });
const plain = user({ full_name: 'עובד' });
const CO = 'a160226';

function item(ref, o = {}) {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, supplier: { code: '601308', name: 'ספק' }, project: { code: 'P1', name: 'פרויקט' },
    amount: 1180, currency: 'ש"ח', date: '2026-11-01', payDay: o.payDay ?? '2027-01-15' };
  D.run(`INSERT OR REPLACE INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, data, first_seen, last_seen, stage_at, paid_at, payment_ref, paid_how, paid_info, invoices)
    VALUES (?,1,?,?,?,?,?,?,?,?,?,?, '', '', '', '{}', '[]')`, ref, company, type, docno, o.stage ?? 'open', data.amount, data.payDay, JSON.stringify(data), D.nowIso(), D.nowIso(), D.nowIso());
}
const reset = () => {
  D.run('DELETE FROM payment_items');
  for (const k of [Planned.KEY, Payments.MOVED, Payments.CLOSED, 'payments_to_invoice', 'payments_to_payment']) D.setSetting(k, {});
  Payments._reset();
};

test('set — רק כספים / מנהל מערכת; תאריך תקין בלבד; נשמר במשימון בלי שום כתיבה לפריוריטי; ריק — מנקה', (t) => {
  reset();
  const pr = Fakes.priority(t, {});
  item(`${CO}:deal:T1`);
  assert.throws(() => Planned.set(actor(plain), `${CO}:deal:T1`, '2026-12-15'), (e) => e.status === 403);
  assert.throws(() => Planned.set(actor(admin), `${CO}:deal:T1`, '2026-02-30'), (e) => e.status === 400);
  assert.throws(() => Planned.set(actor(admin), `${CO}:deal:T9`, '2026-12-15'), (e) => e.status === 404);
  const r = Planned.set(actor(admin), `${CO}:deal:T1`, '2026-12-15');
  assert.equal(r.date, '2026-12-15');
  assert.equal(Planned.map()[`${CO}:deal:T1`].date, '2026-12-15');
  assert.equal(pr.writes.length, 0, 'קביעה במשימון לא כותבת לפריוריטי');
  Planned.set(actor(admin), `${CO}:deal:T1`, '');
  assert.deepEqual(Planned.map(), {});
});

test('בלוח — "תאריך לתשלום" במקום המועד המחושב, והשורה עוברת ל-15 שלו; המועד המחושב נשאר', async (t) => {
  reset();
  Fakes.priority(t, {});
  item(`${CO}:receipt:GR1`, { payDay: '2027-01-15' });
  Planned.set(actor(admin), `${CO}:receipt:GR1`, '2026-12-10');
  const rp = await Payments.report(actor(admin), { view: 'pending', bucket: '', today: '2026-12-03' });
  const row = rp.items.find((i) => i.ref === `${CO}:receipt:GR1`);
  assert.equal(row.plannedPay, '2026-12-10');
  assert.equal(row.payDay, '2027-01-15');
  assert.equal(row.bucket, '2026-12-15');
  assert.equal(row.plannedPayWritable, false, 'קבלת סחורה — אין שדה ידוע בפריוריטי');
  assert.equal(row.plannedPayInPriority, false);
});

test('writeToPriority — בלי אישור מפורש: 428 עם השאלה, ושום דבר לא נכתב', async (t) => {
  reset();
  const pr = Fakes.priority(t, {});
  t.mock.method(Priority, 'allowed', () => [CO]);
  item(`${CO}:deal:T1`);
  Planned.set(actor(admin), `${CO}:deal:T1`, '2026-12-15');
  await assert.rejects(Planned.writeToPriority(actor(admin), `${CO}:deal:T1`), (e) => e.status === 428 && /15\.12\.2026/.test(e.question));
  await assert.rejects(Planned.writeToPriority(actor(admin), `${CO}:deal:T1`, { confirm: 'yes' }), (e) => e.status === 428);
  await assert.rejects(Planned.writeToPriority(actor(plain), `${CO}:deal:T1`, { confirm: true }), (e) => e.status === 403);
  assert.equal(pr.wrote('setPlannedPayDate').length, 0);
});

test('writeToPriority — עם אישור: נכתב (בזיוף), נרשם ביומן הפעולות הכספיות, ובלוח "נכתב בפריוריטי"', async (t) => {
  reset();
  const pr = Fakes.priority(t, {}, { writes: { setPlannedPayDate: async (c, type, docno, date) => date } });
  t.mock.method(Priority, 'allowed', () => [CO]);
  item(`${CO}:invoice:GI5`);
  Planned.set(actor(admin), `${CO}:invoice:GI5`, '2026-12-15');
  const r = await Planned.writeToPriority(actor(admin), `${CO}:invoice:GI5`, { confirm: true });
  assert.deepEqual(r, { ref: `${CO}:invoice:GI5`, date: '2026-12-15', written: '2026-12-15' });
  assert.deepEqual(pr.wrote('setPlannedPayDate').map((w) => w.args), [[CO, 'invoice', 'GI5', '2026-12-15']]);
  assert.deepEqual({ ...D.get("SELECT action, doc, status FROM finance_audit WHERE action = 'pay-date-priority' AND doc = 'GI5' ORDER BY id DESC") }, { action: 'pay-date-priority', doc: 'GI5', status: 'ok' });
  const rp = await Payments.report(actor(admin), { view: 'pending', bucket: '', today: '2026-12-03' });
  assert.equal(rp.items.find((i) => i.ref === `${CO}:invoice:GI5`).plannedPayInPriority, true);
});

test('writeToPriority — לא כותבים: קבלת סחורה / חשבון חלקי, חברה שלא פתוחה לכתיבה, אין תאריך; כישלון בפריוריטי — 502 ונרשם', async (t) => {
  reset();
  const pr = Fakes.priority(t, {}, { writes: { setPlannedPayDate: async () => { throw new Error('Field is read-only'); } } });
  t.mock.method(Priority, 'allowed', () => [CO]);
  for (const ref of [`${CO}:receipt:GR1`, `${CO}:partial:PC1`, `${CO}:deal:T1`, 'raba:deal:T2']) item(ref);
  for (const ref of [`${CO}:receipt:GR1`, `${CO}:partial:PC1`, 'raba:deal:T2']) Planned.set(actor(admin), ref, '2026-12-15');
  await assert.rejects(Planned.writeToPriority(actor(admin), `${CO}:receipt:GR1`, { confirm: true }), (e) => e.status === 409 && /במשימון בלבד/.test(e.message));
  await assert.rejects(Planned.writeToPriority(actor(admin), `${CO}:partial:PC1`, { confirm: true }), (e) => e.status === 409);
  await assert.rejects(Planned.writeToPriority(actor(admin), 'raba:deal:T2', { confirm: true }), (e) => e.status === 409 && /לא פתוחה לכתיבה/.test(e.message));
  await assert.rejects(Planned.writeToPriority(actor(admin), `${CO}:deal:T1`, { confirm: true }), (e) => e.status === 409 && /לא נקבע/.test(e.message));
  assert.equal(pr.wrote('setPlannedPayDate').length, 0);
  Planned.set(actor(admin), `${CO}:deal:T1`, '2026-12-15');
  await assert.rejects(Planned.writeToPriority(actor(admin), `${CO}:deal:T1`, { confirm: true }), (e) => e.status === 502);
  assert.equal(D.get("SELECT status FROM finance_audit WHERE action = 'pay-date-priority' AND doc = 'T1' ORDER BY id DESC").status, 'error:500');
  assert.equal(Planned.map()[`${CO}:deal:T1`].written, undefined);
});

test('Priority.setPlannedPayDate — שדה אחד בשם ברור; סוג בלי שדה ידוע או חברה שלא פתוחה לכתיבה — נחסם בלי פנייה', async (t) => {
  assert.equal(Priority.PLANNED_PAY_DATE_FIELD, 'PAYDATE');
  assert.deepEqual([...Priority.PLANNED_PAY_DATE_TYPES], ['deal', 'invoice']);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url) => { calls.push(String(url)); return new Response('{}', { status: 200 }); });
  await assert.rejects(Priority.setPlannedPayDate('test11', 'receipt', 'GR1', '2026-12-15'), Priority.PriorityError);
  await assert.rejects(Priority.setPlannedPayDate('a160226', 'deal', 'T1', '2026-12-15'));
  assert.equal(calls.length, 0);
});
