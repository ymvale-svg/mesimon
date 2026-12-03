'use strict';
/**
 * 💰 כללי "שולם" (הוחלט 02.12.26, "אפיון — מעקב אישורים ותשלומים.md" סעיף 5): תשלום באותו סכום עד חצי שקל — ירוק; ריטיינר אחד
 * מול אחד לפי התאריך; המחאה כמו העברה, ונפרעה / טרם נפרעה לפי "צ'קים לפירעון"; שיוך לא חד-משמעי — התראה להנהלת החשבונות;
 * הסינון "שולם וטרם יצאה חשבונית ספק"; "לא שולם" — ביום הבדיקה, ה-18.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Paid = require('../../../server/priority/payments-paid');
const Notify = require('../../../server/priority/payments-notify');
const Payments = require('../../../server/priority/payments');
const SupplierPayments = require('../../../server/priority/supplier-payments');
const Settings = require('../../../server/priority/priority-settings');
const Reports = require('../../../server/integrations/priority-reports');
const Mailer = require('../../../server/integrations/mailer');

boot();
const TODAY = '2026-12-02';
const pool = async (jobs) => { for (const j of jobs) await j(); };
const it = (ref, amount, date, supplier = 'S1') => ({ ref, supplier, amount, date });
const p = (ref, gross, date, o = {}) => ({ ref, supplier: 'S1', date, gross, net: gross, kind: ref.slice(0, 2), check_no: '', ...o });

test('‎guessPaid‎: עד חצי שקל — כן, יותר — לא; מול הסכום לתשלום (ניכוי במקור); לא תשלום שקדם ביותר מ-3 ימים', () => {
  const { paid, ambiguous } = Paid.guessPaid({
    items: [it('A', 1000, '2026-11-01'), it('B', 2000, '2026-11-01'), it('C', 3000, '2026-11-01'), it('D', 4000, '2026-11-10')],
    payments: [p('BT1', 1000.5, '2026-11-05'), p('BT2', 2000.6, '2026-11-05'), p('BT3', 3300, '2026-11-05', { net: 2999.7 }), p('BT4', 4000, '2026-11-06')]
  });
  assert.equal(paid.get('A')?.ref, 'BT1', 'חצי שקל');
  assert.equal(paid.has('B'), false, '60 אגורות — לא');
  assert.equal(paid.get('C')?.ref, 'BT3', 'הסכום לתשלום (אחרי ניכוי)');
  assert.equal(paid.has('D'), false, 'התשלום 4 ימים לפני המסמך');
  assert.deepEqual(ambiguous, []);
});

test('‎guessPaid‎: חשבון חלקי ששולם בלי מע"מ — המחאה בסכום שלפני המע"מ היא "שולם" (דוחובני, PC260000238 ← CH26000155, 03.12.26)', () => {
  const pc = { ref: 'PC1', supplier: '604120', amount: 242107.72, beforeVat: 205176.03, date: '2026-09-30' };
  const { paid } = Paid.guessPaid({ items: [pc], payments: [p('CH26000155', 205176, '2026-11-15', { supplier: '604120', check_no: '31550' })] });
  assert.equal(paid.get('PC1')?.ref, 'CH26000155');
  assert.equal(paid.get('PC1')?.exVat, true, 'מסומן — שולם בלי מע"מ');
  const none = Paid.guessPaid({ items: [{ ...pc, beforeVat: 0 }], payments: [p('CH1', 205176, '2026-11-15', { supplier: '604120' })] });
  assert.equal(none.paid.has('PC1'), false, 'בלי סכום לפני מע"מ — רק מול הסכום הכולל');
});

test('‎guessPaid‎: ריטיינר — 4 מסמכים ו-4 תשלומים באותו סכום, אחד מול אחד לפי התאריך, ודאי', () => {
  const items = ['2026-08-01', '2026-09-01', '2026-10-01', '2026-11-01'].map((d, i) => it(`R${i + 1}`, 5000, d));
  const payments = ['2026-11-12', '2026-08-15', '2026-10-14', '2026-09-13'].map((d, i) => p(`BT${i + 1}`, 5000, d));
  const { paid, ambiguous } = Paid.guessPaid({ items, payments });
  assert.deepEqual(items.map((x) => paid.get(x.ref).ref), ['BT2', 'BT4', 'BT3', 'BT1']);
  assert.ok([...paid.values()].every((x) => !x.ambiguous));
  assert.deepEqual(ambiguous, []);
});

test('‎guessPaid‎: שתי העברות למסמך אחד / מסמך שני בלי תשלום — השיוך לפי התאריך מוצע, ו"לא חד-משמעי"', () => {
  const two = Paid.guessPaid({ items: [it('A', 700, '2026-11-01')], payments: [p('BT1', 700, '2026-11-03'), p('CH2', 700, '2026-11-20', { check_no: '31404' })] });
  assert.deepEqual(two.paid.get('A'), { date: '2026-11-03', ref: 'BT1', kind: 'BT', check_no: '', cleared: null, ambiguous: true, options: ['BT1', 'CH2'] });
  assert.deepEqual(two.ambiguous, [{ supplier: 'S1', amount: 700, items: ['A'], payments: ['BT1', 'CH2'], pairs: [['A', 'BT1']] }]);
  const one = Paid.guessPaid({ items: [it('A', 700, '2026-10-01'), it('B', 700, '2026-11-01')], payments: [p('BT1', 700, '2026-11-03')] });
  assert.equal(one.paid.get('A')?.ref, 'BT1', 'המוקדם למוקדם');
  assert.equal(one.paid.has('B'), false);
  assert.deepEqual(one.ambiguous[0].items, ['A', 'B']);
});

// ---------------------------------------------------------------- resolvePaid + הדוח "תשלומים לספקים" (העברות והמחאות)
const row = (ref, o = {}) => {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, date: '2026-10-01', supplier: { code: 'S1', name: 'ספק' }, project: { code: 'P', name: 'פרויקט' },
    amount: 1000, total: 1000, currency: 'ש"ח', payDay: '2026-11-15', owners: o.owners ?? [], people: [], invoices: [], booknum: '1', ...o.data };
  D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at)
    VALUES (?, 1, ?, ?, ?, ?, 1000, ?, ?, ?, ?, ?, ?, ?)`, ref, company, type, docno, o.stage ?? 'open', data.payDay, data.payDay,
  JSON.stringify(o.invoices ?? []), JSON.stringify(data), '2026-10-01', '2026-10-01', '2026-10-01');
};
const sp = (ref, gross, date, o = {}) => D.run(`INSERT OR REPLACE INTO supplier_payments (company, ref, supname, kind, check_no, gross, wtax, net, pay_date, updated_at, cleared)
  VALUES ('a160226', ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`, ref, o.sup ?? 'S1', ref.slice(0, 2), o.check ?? '', gross, o.net ?? gross, date, TODAY, o.cleared ?? null);
const info = (ref) => JSON.parse(D.get('SELECT paid_info FROM payment_items WHERE ref = ?', ref).paid_info);

test('resolvePaid: המחאה מהדוח "תשלומים לספקים" — שולם, עם מספר ההמחאה ו"טרם נפרעה"; תשלום שכבר סגר שורה אחרת — לא שוב', async (t) => {
  D.run('DELETE FROM payment_items');
  D.run('DELETE FROM supplier_payments');
  row('a160226:receipt:GR1', { data: { amount: 2360 } });
  row('a160226:receipt:GR2', { data: { amount: 999 } });
  row('a160226:receipt:GR3', { stage: 'paid' });
  D.run("UPDATE payment_items SET payment_ref = 'BT7', paid_how = 'recon' WHERE ref = 'a160226:receipt:GR3'");
  sp('CH26000011', 2360.3, '2026-10-20', { check: '31414', cleared: 0 });
  sp('BT7', 999, '2026-10-21');                                              // כבר סגר את GR3
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [] });
  const r = await Paid.resolvePaid(['a160226'], { today: TODAY, pool });
  const g = D.get("SELECT paid_how, payment_ref FROM payment_items WHERE ref = 'a160226:receipt:GR1'");
  assert.deepEqual({ ...g }, { paid_how: 'guess', payment_ref: 'CH26000011' });
  assert.deepEqual(info('a160226:receipt:GR1'), { kind: 'CH', check: '31414', cleared: false, ambiguous: false, options: [] });
  assert.equal(D.get("SELECT paid_how FROM payment_items WHERE ref = 'a160226:receipt:GR2'").paid_how, '');
  assert.deepEqual(r.newlyPaid, ['a160226:receipt:GR1']);
  assert.deepEqual(r.ambiguous, []);
});

test('resolvePaid: חשבון חלקי ששולם בהמחאה בלי מע"מ — "שולם", ומסומן; שורה ישנה בלי הסכום שלפני מע"מ — לפי 18%', async (t) => {
  D.run('DELETE FROM payment_items');
  D.run('DELETE FROM supplier_payments');
  row('a160226:partial:PC260000238', { data: { amount: 242107.72, total: 242107.72, date: '2026-09-30', supplier: { code: '604120', name: 'דוחובני' } } });
  sp('CH26000155', 205176, '2026-11-15', { sup: '604120', check: '31550', cleared: 1 });
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [] });
  await Paid.resolvePaid(['a160226'], { today: TODAY, pool });
  const g = D.get("SELECT paid_how, payment_ref, paid_at FROM payment_items WHERE ref = 'a160226:partial:PC260000238'");
  assert.deepEqual({ ...g }, { paid_how: 'guess', payment_ref: 'CH26000155', paid_at: '2026-11-15' });
  assert.deepEqual(info('a160226:partial:PC260000238'), { kind: 'CH', check: '31550', cleared: true, ambiguous: false, options: [], exVat: true });
});

test('לא חד-משמעי: התראה להנהלת החשבונות עם ההצעה, פעם אחת; לעובד — בלי "שולם" עד שיוכרע', async (t) => {
  D.run('DELETE FROM payment_items');
  D.run('DELETE FROM supplier_payments');
  const fin = user({ role: 'employee', department: 'כספים' });
  const emp = user({ role: 'employee' });
  const mails = [];
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (m) => { mails.push(m); return {}; });
  D.setSetting(Notify.FROM_KEY, '2026-01-01');
  row('a160226:receipt:GR5', { owners: [emp.id], data: { amount: 700, date: '2026-11-01' } });
  sp('BT1', 700, '2026-11-03');
  sp('BT2', 700, '2026-11-20');
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [] });
  const r = await Paid.resolvePaid(['a160226'], { today: TODAY, pool });
  assert.deepEqual(r.newlyPaid, [], 'לא חד-משמעי — בלי "שולם" לעובד');
  assert.equal(info('a160226:receipt:GR5').ambiguous, true);
  assert.equal(await Notify.ambiguous(r.ambiguous), 1);
  assert.deepEqual(mails.map((m) => m.toName), [fin.full_name], 'רק להנהלת החשבונות');
  assert.match(mails[0].subject, /2 תשלומים ל-1 מסמכים/);
  assert.match(mails[0].text, /הצעה — קבלת סחורה GR5: BT1/);
  assert.equal(await Notify.ambiguous(r.ambiguous), 0, 'אותו מצב — פעם אחת');
  assert.equal(await Notify.paid(['a160226:receipt:GR5']), 0);
  D.setSetting(Notify.FROM_KEY, null);
});

test('"שולם" לפי סכום (חד-משמעי) — הודעת "שולם" לעובד, "עוד בלי חשבונית מס"', async (t) => {
  D.run('DELETE FROM payment_items');
  const emp = user({ role: 'employee' });
  const mails = [];
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (m) => { mails.push(m); return {}; });
  D.setSetting(Notify.FROM_KEY, '2026-01-01');
  row('a160226:receipt:GR6', { owners: [emp.id] });
  D.run(`UPDATE payment_items SET paid_how = 'guess', paid_at = '2026-11-03', payment_ref = 'BT1', paid_info = '{"kind":"BT","ambiguous":false}' WHERE ref = 'a160226:receipt:GR6'`);
  assert.equal(await Notify.paid(['a160226:receipt:GR6']), 1);
  assert.match(mails[0].text, /BT1 \(עוד בלי חשבונית מס\)/);
  D.setSetting(Notify.FROM_KEY, null);
});

test('הסינון "שולם וטרם יצאה חשבונית ספק" (לכספים): לפי סכום, מהלוח, ביד — בלי חשבונית', () => {
  const base = { type: 'receipt', company: 'a', project: { code: '' }, supplier: { name: 'x', code: 'x' } };
  const items = [
    { ...base, ref: '1', paidHow: 'guess', invoices: [] }, { ...base, ref: '2', paidHow: 'board', invoices: [] },
    { ...base, ref: '3', paidHow: 'manual', invoices: [] }, { ...base, ref: '4', paidHow: 'manual', invoices: ['GI1'] },
    { ...base, ref: '5', paidHow: 'recon', invoices: ['GI2'] }, { ...base, ref: '6', paidHow: '', invoices: [] }
  ];
  assert.deepEqual(Payments.filterItems(items, { noinv: true }).map((i) => i.ref), ['1', '2', '3']);
  assert.equal(Payments.filterItems(items, {}).length, 6);
});

test('"המחאה נפרעה": ‎ACCNOTRECON_CURR‎ על החשבון שבהגדרות — המחאה שעוד בו טרם נפרעה; בלי חשבון — לא ידוע', async (t) => {
  D.run('DELETE FROM supplier_payments');
  sp('CH26000001', 100, '2026-11-01');
  sp('CH26000002', 200, '2026-11-02');
  sp('BT3', 300, '2026-11-03');
  const runs = [];
  t.mock.method(Reports, 'run', async (c, name, o) => { runs.push([name, o.fields]); return { html: '<td>31414 CH26000001 הת 100.00</td>', empty: false }; });
  assert.equal(await SupplierPayments.syncCleared('a160226', '', TODAY), null, 'בלי חשבון — לא מריצים');
  assert.equal(runs.length, 0);
  assert.equal(await SupplierPayments.syncCleared('a160226', '405017', '2026-12-02T08:00:00Z'), 1);
  assert.deepEqual(runs, [['ACCNOTRECON_CURR', { 'עד תאריך': '2026-12-02', 'חשבון': '405017' }]]);
  const c = Object.fromEntries(D.all('SELECT ref, cleared FROM supplier_payments').map((r) => [r.ref, r.cleared]));
  assert.deepEqual(c, { CH26000001: 0, CH26000002: 1, BT3: null });
  assert.deepEqual([...SupplierPayments.openChecks('CH26000011 x CH26000161 BT26000001')], ['CH26000011', 'CH26000161']);
});

test('הגדרות: "חשבון צ\'קים לפירעון" לכל חברה — נשמר ומוחזר', () => {
  const admin = user({ role: 'admin' });
  const cur = Settings.forDisplay();
  const companies = cur.companies.map((c, i) => ({ ...c, checksAccount: i === 0 ? '405017' : '' }));
  Settings.save({ companies }, { by: admin.id });
  assert.equal(Settings.companies()[0].checksAccount, '405017');
  assert.equal(Settings.companies()[1]?.checksAccount ?? '', '');
});
