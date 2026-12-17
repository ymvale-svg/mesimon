'use strict';
/**
 * 💰 כללי "שולם" (הוחלט 02.12.26, "אפיון — מעקב אישורים ותשלומים.md" סעיף 5): תשלום באותו סכום עד חצי שקל — ירוק; ריטיינר אחד
 * מול אחד לפי התאריך; המחאה כמו העברה, ונפרעה / טרם נפרעה לפי "משיכת שק" בדפי הבנק; שיוך לא חד-משמעי — התראה להנהלת החשבונות;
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

test('‎guessPaid‎: סובלנות עיגול ₪2 — כן, יותר — לא; מול הסכום לתשלום (ניכוי במקור); לא תשלום שקדם ביותר מ-3 ימים (06.12.26)', () => {
  const { paid, ambiguous } = Paid.guessPaid({
    items: [it('A', 25213.85, '2026-11-01'), it('B', 2000, '2026-11-01'), it('C', 3000, '2026-11-01'), it('D', 4000, '2026-11-10')],
    payments: [p('BT1', 25212.67, '2026-11-05'), p('BT2', 2002.1, '2026-11-05'), p('BT3', 3300, '2026-11-05', { net: 2999.7 }), p('BT4', 4000, '2026-11-06')]
  });
  assert.equal(paid.get('A')?.ref, 'BT1', '₪1.18 — עיגול (נורה יזמות, 06.12.26)');
  assert.equal(paid.has('B'), false, '₪2.10 — לא');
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

test('‎guessPaid‎: העברה אחת לכמה מסמכים — סכום של 2–4 מסמכים של הספק (עד ₪2), כולם "שולם" באותה העברה (עובדיה כהן גד, 06.12.26)', () => {
  const one = Paid.guessPaid({
    items: [it('GR231', 8850, '2026-10-01'), it('GR232', 1726.08, '2026-10-02'), it('GR233', 500, '2026-10-03')],
    payments: [p('BT268', 10576.08, '2026-10-19')]
  });
  assert.equal(one.paid.get('GR231')?.ref, 'BT268');
  assert.equal(one.paid.get('GR232')?.ref, 'BT268');
  assert.equal(one.paid.has('GR233'), false);
  assert.deepEqual(one.paid.get('GR231').group, ['GR231', 'GR232']);
  assert.equal(one.paid.get('GR231').ambiguous, false);
  assert.deepEqual(one.ambiguous, []);
  // סכום מדויק למסמך אחד — אחד מול אחד קודם (לא צירוף)
  const exact = Paid.guessPaid({ items: [it('X', 1000, '2026-10-01'), it('Y', 400, '2026-10-01'), it('Z', 600, '2026-10-01')], payments: [p('BT1', 1000, '2026-10-10')] });
  assert.equal(exact.paid.get('X')?.ref, 'BT1');
  assert.equal(exact.paid.has('Y'), false);
  // שני צירופים אפשריים — לא חד-משמעי
  const two = Paid.guessPaid({ items: [it('A', 300, '2026-10-01'), it('B', 700, '2026-10-01'), it('C', 400, '2026-10-01'), it('D', 600, '2026-10-01')], payments: [p('BT9', 1000, '2026-10-10')] });
  assert.equal(two.ambiguous.length, 1);
  assert.equal([...two.paid.values()][0].ambiguous, true);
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
  { const S = require('../../../server/priority/priority-settings'); const cur = S.defaults(); t.mock.method(S, 'defaults', () => ({ ...cur, paidMail: 'instant' })); }   // מייל לכל מסמך (המצב הקודם) — בודקים את נוסח ההודעה
  D.setSetting(Notify.FROM_KEY, '2026-01-01');
  row('a160226:receipt:GR6', { owners: [emp.id] });
  D.run(`UPDATE payment_items SET paid_how = 'guess', paid_at = '2026-11-03', payment_ref = 'BT1', paid_info = '{"kind":"BT","ambiguous":false}' WHERE ref = 'a160226:receipt:GR6'`);
  assert.equal(await Notify.paid(['a160226:receipt:GR6']), 1);
  assert.match(mails[0].text, /BT1 \(עוד בלי חשבונית מס\)/);
  D.setSetting(Notify.FROM_KEY, null);
});

test('הסינון "שולם וטרם יצאה חשבונית ספק" — בוטל (03.12.26): זה הלשונית "סגירת חשבוניות"', () => {
  const base = { type: 'receipt', company: 'a', project: { code: '' }, supplier: { name: 'x', code: 'x' } };
  const items = [{ ...base, ref: '1', paidHow: 'guess', invoices: [] }, { ...base, ref: '6', paidHow: '', invoices: [] }];
  assert.equal(Payments.filterItems(items, { noinv: true }).length, 2);
});

test('"המחאה נפרעה" (07.12.26): לפי "משיכת שק" בדפי הבנק — מכל החשבונות, לפי המספר; עד שנקראו — לא ידוע; גם בשורה ששויכה', async (t) => {
  D.run('DELETE FROM supplier_payments'); D.run('DELETE FROM bank_checks');
  D.setSetting(SupplierPayments.STATE, {});
  sp('CH26000001', 100, '2026-11-01', { check: '31545' });
  sp('CH26000002', 200, '2026-11-02', { check: '31546' });
  sp('CH26000003', 300, '2026-11-02', { check: '31547' });
  sp('BT3', 300, '2026-11-03');
  SupplierPayments.applyCleared('a160226');
  assert.deepEqual(D.all("SELECT cleared FROM supplier_payments").map((r) => r.cleared), [null, null, null, null], 'דפי הבנק עוד לא נקראו — לא ידוע');
  // שורה בלוח ששויכה ל-CH26000001 כשעוד לא נפרעה
  D.run('DELETE FROM payment_items');
  row('a160226:receipt:GR90');
  D.run("UPDATE payment_items SET stage = 'paid', paid_how = 'manual', payment_ref = 'CH26000001', paid_info = ? WHERE ref = 'a160226:receipt:GR90'", JSON.stringify({ kind: 'CH', check: '31545', cleared: false, linked: true }));
  const calls = [];
  // 🏦 (16.12.26) כל שורות החובה בקריאה אחת — ההמחאות מתוכן (‎check‎), והשאר נשמרות ל"שולם"
  t.mock.method(Reports, 'bankLines', async (c, from) => { calls.push(from); return [
    { check: '31545', date: '2026-11-19', amount: 100, account: '91012742', details: 'משיכת שק 31545', ref: '0031545' },
    { check: '0031547', date: '2026-11-25', amount: 300, account: '9106212043', details: 'משיכת שק', ref: '0031547' },
    { check: '', date: '2026-11-17', amount: 300, account: '91012742', details: 'העברה מהחשבון', ref: '0099400' }
  ]; });
  assert.equal(await SupplierPayments.syncBank('a160226', '2026-12-07T08:00:00Z'), 2);
  SupplierPayments.applyCleared('a160226');
  assert.deepEqual(calls, ['2026-01-01'], 'בפעם הראשונה — מתחילת החלון');
  const c = Object.fromEntries(D.all('SELECT ref, cleared, cleared_on FROM supplier_payments').map((r) => [r.ref, [r.cleared, r.cleared_on]]));
  assert.deepEqual(c, { CH26000001: [1, '2026-11-19'], CH26000002: [0, ''], CH26000003: [1, '2026-11-25'], BT3: [null, ''] });
  assert.deepEqual(info('a160226:receipt:GR90'), { kind: 'CH', check: '31545', cleared: true, linked: true, clearedOn: '2026-11-19' });
  await SupplierPayments.syncBank('a160226', '2026-12-08T08:00:00Z');
  assert.equal(calls[1], '2026-11-30', 'אחר כך — מהקריאה האחרונה, שבוע אחורה');
});

test('הגדרות: "חשבון צ\'קים לפירעון" הוסר (07.12.26) — לא נשמר ולא מוחזר', () => {
  const admin = user({ role: 'admin' });
  const cur = Settings.forDisplay();
  Settings.save({ companies: cur.companies.map((c) => ({ ...c, checksAccount: '405017' })) }, { by: admin.id });
  assert.equal('checksAccount' in Settings.companies()[0], false);
});

test('סדר העדיפויות: הוראת תשלום (מהלוח) ← חשבוניות ← העברה לפי סכום — תשלום של הוראה לא נתפס לשורה אחרת באותו סכום (06.12.26)', async (t) => {
  D.run('DELETE FROM payment_items');
  D.run('DELETE FROM supplier_payments');
  row('a160226:receipt:GR50', { data: { amount: 5000 } });
  row('a160226:receipt:GR51', { data: { amount: 5000, date: '2026-09-01' } });
  D.run("UPDATE payment_items SET paid_how = 'board', paid_at = '2026-10-20', payment_ref = 'BT500' WHERE ref = 'a160226:receipt:GR50'");
  sp('BT500', 5000, '2026-10-20');
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [] });
  await Paid.resolvePaid(['a160226'], { today: TODAY, pool });
  assert.equal(D.get("SELECT paid_how FROM payment_items WHERE ref = 'a160226:receipt:GR50'").paid_how, 'board', 'ההוראה נשארת');
  assert.equal(D.get("SELECT paid_how FROM payment_items WHERE ref = 'a160226:receipt:GR51'").paid_how, '', 'ה-BT של ההוראה — לא לשורה אחרת');
  // בסבב היומי — ההוראות (‎ToPayment.track‎) לפני "שולם" לפי סכום
  const src = require('fs').readFileSync(require.resolve('../../../server/priority/payments.js'), 'utf8');
  const body = src.slice(src.indexOf('async function stage2Now'));
  assert.ok(body.indexOf('ToPayment.track()') < body.indexOf('Paid.resolvePaid('), 'track לפני resolvePaid');
});

test('🔗 שיוך רטרואקטיבי: הוראת תשלום (השורה) ← העברה שכבר יצאה — "שולם" בה, יוצא מהממתין; התשלומים של הספק עם "תואם" ו"משויך ל-"; רק כספים (06.12.26)', async () => {
  D.run('DELETE FROM payment_items');
  D.run('DELETE FROM supplier_payments');
  const fin = user({ role: 'admin' });
  const someone = user({ full_name: 'עובד' });
  row('a160226:receipt:GR60', { data: { amount: 1180 } });
  row('a160226:receipt:GR61', { data: { amount: 900 } });
  D.run("UPDATE payment_items SET paid_how = 'guess', paid_at = '2026-10-05', payment_ref = 'BT1' WHERE ref = 'a160226:receipt:GR61'");
  sp('BT1', 900, '2026-10-05');
  sp('BT2', 1180, '2026-10-12');
  sp('CH3', 1181.5, '2026-10-14', { check: '777' });
  sp('BT9', 1180, '2026-10-12', { sup: 'OTHER' });
  const act = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
  assert.throws(() => Payments.linkOptions(act(someone), 'a160226:receipt:GR60'), (e) => e.status === 403);
  // 🔒 משויך לחשבונית ספק — סטטוס סופי: לא מוצע, ואי אפשר לשייך אליו (06.12.26)
  sp('BT4', 1180, '2026-10-13');
  D.run("UPDATE supplier_payments SET invoiced = 1 WHERE ref = 'BT4'");
  sp('BT5', 1180, '2026-10-13');
  row('a160226:receipt:GR62', { stage: 'paid', data: { amount: 1180 } });
  D.run("UPDATE payment_items SET paid_how = 'recon', payment_ref = 'BT5' WHERE ref = 'a160226:receipt:GR62'");
  const o = Payments.linkOptions(act(fin), 'a160226:receipt:GR60');
  assert.deepEqual(o.payments.map((x) => [x.ref, x.match]), [['BT2', true], ['CH3', true], ['BT1', false]], 'רק של הספק, רק מה שלא בחשבונית ספק, התואמים קודם');
  await assert.rejects(() => Payments.linkPayment(act(fin), 'a160226:receipt:GR60', 'BT4'), (e) => e.status === 409);
  await assert.rejects(() => Payments.linkPayment(act(fin), 'a160226:receipt:GR60', 'BT5'), (e) => e.status === 409);
  assert.deepEqual(o.payments.find((x) => x.ref === 'BT1').takenBy, ['GR61']);
  await assert.rejects(() => Payments.linkPayment(act(fin), 'a160226:receipt:GR60', 'BT9'), (e) => e.status === 404, 'תשלום של ספק אחר');
  const r = await Payments.linkPayment(act(fin), 'a160226:receipt:GR60', 'CH3');
  assert.deepEqual(r, { ref: 'a160226:receipt:GR60', stage: 'paid', paymentRef: 'CH3', paidAt: '2026-10-14' });
  assert.deepEqual(info('a160226:receipt:GR60'), { kind: 'CH', check: '777', cleared: null, linked: true });
  // לתקן: "נראה ששולם" שגוי ← תשלום אחר
  await Payments.linkPayment(act(fin), 'a160226:receipt:GR61', 'BT2');
  assert.equal(D.get("SELECT payment_ref FROM payment_items WHERE ref = 'a160226:receipt:GR61'").payment_ref, 'BT2');
  // יוצא מ"ממתין לתשלום" מיד — גם כשהרשימה בזיכרון עוד מהרענון הקודם
  Payments._reset();
  const items = [JSON.parse(D.get("SELECT data FROM payment_items WHERE ref = 'a160226:receipt:GR60'").data)];
  D.run("UPDATE payment_items SET stage = 'open', paid_how = '', paid_at = '', payment_ref = '' WHERE ref = 'a160226:receipt:GR61'");
  items.push(JSON.parse(D.get("SELECT data FROM payment_items WHERE ref = 'a160226:receipt:GR61'").data));
  D.run("UPDATE payment_items SET last_seen = ?", new Date().toISOString());
  const rep = await Payments.report(act(fin), { today: TODAY });
  assert.deepEqual(rep.items.map((i) => i.docno), ['GR61']);
});

test('resolvePaid (06.12.26): העברה מתחילת השנה באותו סכום — "שולם"; תשלום שכבר משויך לחשבונית ספק (‎invoiced‎) — לא נתפס לקבלה', async (t) => {
  D.run('DELETE FROM payment_items');
  D.run('DELETE FROM supplier_payments');
  row('a160226:receipt:GR80', { data: { amount: 3540, date: '2026-01-20' } });
  row('a160226:receipt:GR81', { data: { amount: 7080, date: '2026-02-01' } });
  sp('BT26000015', 3540, '2026-02-15');
  sp('BT26000030', 7080, '2026-03-15');
  D.run("UPDATE supplier_payments SET invoiced = 1 WHERE ref = 'BT26000030'");   // שילם חשבונית ספק אחרת
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [] });
  await Paid.resolvePaid(['a160226'], { today: TODAY, pool });
  assert.deepEqual({ ...D.get("SELECT paid_how, payment_ref, paid_at FROM payment_items WHERE ref = 'a160226:receipt:GR80'") }, { paid_how: 'guess', payment_ref: 'BT26000015', paid_at: '2026-02-15' });
  assert.equal(D.get("SELECT paid_how FROM payment_items WHERE ref = 'a160226:receipt:GR81'").paid_how, '');
});
