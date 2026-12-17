'use strict';
/**
 * 💰 תשלומים, שלב 2 — "שולם" (‎payments-paid.js‎, ‎payments-notify.js‎): התאמת חשבוניות לתשלומים בכרטיס הספק
 * (התאמה בכרטיס, לפי סכום, העברה אחת לכמה חשבוניות), מסמך ← GI ← שולם, "נראה ששולם", התצוגות וההודעות.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Paid = require('../../../server/priority/payments-paid');
const Notify = require('../../../server/priority/payments-notify');
const Payments = require('../../../server/priority/payments');
const Settings = require('../../../server/priority/priority-settings');
const Mailer = require('../../../server/integrations/mailer');

boot();
const TODAY = '2026-11-24';
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const L = (o) => ({ supplier: 'S1', ivnum: '', ref: '', pattern: 'העב', debit: 0, credit: 0, date: '2026-10-01', recon: -1, ...o });
const inv = (ivnum, credit, date = '2026-10-01', o = {}) => L({ ivnum, ref: ivnum, pattern: 'חסמ', credit, date, ...o });
const pay = (ref, debit, date = '2026-10-10', o = {}) => L({ ivnum: ref, ref, debit, date, ...o });

test('התאמה: בכרטיס (FRECONNUM) · לפי סכום · העברה אחת לכמה חשבוניות · תשלום שהקדים את החשבונית · מה שלא הותאם', () => {
  const { paid, left } = Paid.matchLedger([
    inv('GI1', 100, '2026-09-01', { recon: 7 }), pay('BT1', 100, '2026-09-20', { recon: 7 }),
    inv('GI2', 409045.82, '2026-10-07'), pay('BT2', 409045.82, '2026-10-05'),                 // התשלום לפני החשבונית (כמו GI26000328)
    inv('GI3', 300, '2026-10-01'), inv('GI4', 200, '2026-10-02'), inv('GI5', 50, '2026-10-03'), pay('BT3', 550, '2026-10-20'),
    inv('GI6', 999, '2026-10-01'),
    pay('BT4', 777, '2026-11-01'),
    inv('GI7', 120, '2026-10-01', { supplier: 'S2' }), pay('BT5', 120, '2026-10-02', { supplier: 'S1' })   // ספק אחר — לא
  ]);
  assert.deepEqual(paid.get('GI1'), { date: '2026-09-20', ref: 'BT1', how: 'recon' });
  assert.deepEqual(paid.get('GI2'), { date: '2026-10-05', ref: 'BT2', how: 'amount' });
  for (const g of ['GI3', 'GI4', 'GI5']) assert.equal(paid.get(g)?.ref, 'BT3', `${g} — העברה אחת שסוגרת שלוש`);
  assert.equal(paid.has('GI6'), false);
  assert.equal(paid.has('GI7'), false, 'תשלום לספק אחר');
  assert.deepEqual(left.map((d) => d.ref).sort(), ['BT4', 'BT5']);
});

test('מספר התאמה בחשבונית בלי תשלום מותאם (GI26000044 / BT26000033) — עדיין מותאם לפי סכום', () => {
  const { paid } = Paid.matchLedger([pay('BT26000033', 47200, '2026-07-19'), inv('GI26000044', 47200, '2026-07-21', { recon: 1 })]);
  assert.deepEqual(paid.get('GI26000044'), { date: '2026-07-19', ref: 'BT26000033', how: 'amount' });
});

test('חשבונית פחות זיכוי (GI26000326 = המחאה 57,348 + זיכוי 885) · המחאה דחויה — עוד לא שולם · המחאה שבוטלה — לא תשלום', () => {
  const { paid } = Paid.matchLedger([
    inv('GI26000326', 58233, '2026-10-15', { recon: 3 }), pay('CH26000122', 57348, '2026-10-15'), pay('CV26000006', 885, '2026-10-15', { recon: 4 }),
    inv('GI2', 5000, '2026-11-01'), pay('CH2', 5000, '2026-12-15'),
    inv('GI3', 7000, '2026-09-01'), pay('CH3', 7000, '2026-09-07'), pay('CH4', -7000, '2026-09-07')
  ], { today: '2026-11-24' });
  assert.deepEqual(paid.get('GI26000326'), { date: '2026-10-15', ref: 'CH26000122, CV26000006', how: 'amount' });
  assert.equal(paid.has('GI2'), false, 'המחאה ל-15.12 — עוד לא נפרעה');
  assert.equal(paid.has('GI3'), false, 'ההמחאה בוטלה');
});

test('תשלום שהקדים את החשבונית ביותר מ-60 יום — לא נחשב', () => {
  const { paid } = Paid.matchLedger([inv('GI1', 100, '2026-12-15'), pay('BT1', 100, '2026-09-01')]);
  assert.equal(paid.has('GI1'), false);
});

// ---------------------------------------------------------------- מסמך ← GI ← שולם
const row = (ref, o = {}) => {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, date: '2026-10-01', supplier: { code: 'S1', name: 'ספק' }, project: { code: 'P', name: 'פרויקט' },
    amount: 1000, total: 1000, currency: 'ש"ח', payDay: '2026-11-15', owners: o.owners ?? [], people: [], invoices: [], booknum: '1', ...o.data };
  D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at)
    VALUES (?, 1, ?, ?, ?, ?, 1000, ?, ?, ?, ?, ?, ?, ?)`, ref, company, type, docno, o.stage ?? 'open', data.payDay, data.payDay,
  JSON.stringify(o.invoices ?? []), JSON.stringify(data), '2026-10-01', '2026-10-01', '2026-10-01');
};
const get = (ref) => ({ ...D.get('SELECT stage, invoices, paid_at, payment_ref, paid_how FROM payment_items WHERE ref = ?', ref) });
const pool = async (jobs) => { for (const j of jobs) await j(); };

test('resolvePaid: יצא לחשבונית ששולמה — "שולם"; GI שלא שולם — "בחשבונית"; עוד ברשימה ובאותו סכום — "שולם" לפי סכום, בלי לצאת', async (t) => {
  D.run('DELETE FROM payment_items');
  row('a160226:receipt:GR1', { stage: 'gone' });
  row('a160226:receipt:GR2', { stage: 'gone' });
  row('a160226:partial:PC1', { stage: 'gone' });
  row('a160226:partial:PC2', { data: { total: 5000, amount: 5000 } });                     // עוד "אושרה" — שולם באותו סכום
  row('a160226:receipt:GR3');                                                                // עוד ברשימה — לא נוגעים
  Fakes.priority(t, {
    payInvoices: async () => [
      { IVNUM: 'GI10', PIVDOC_SUBFORM: [{ DOCNO: 'GR1' }, { DOCNO: 'PC1' }] },
      { IVNUM: 'GI11', PIVDOC_SUBFORM: [{ DOCNO: 'GR2' }] }
    ],
    payLedger: async () => [inv('GI10', 1500, '2026-10-05', { recon: 3 }), pay('BT9', 1500, '2026-10-20', { recon: 3 }), inv('GI11', 700), pay('BT8', 5000, '2026-10-15')]
  });
  const r = await Paid.resolvePaid(['a160226'], { today: TODAY, pool });
  // PC2 — שולם לפי סכום (עוד בלי חשבונית): גם הוא מקבל "שולם" (הוחלט 02.12.26 — מוצג לעובד כשולם)
  assert.deepEqual(r.newlyPaid.sort(), ['a160226:partial:PC1', 'a160226:partial:PC2', 'a160226:receipt:GR1']);
  assert.deepEqual(get('a160226:receipt:GR1'), { stage: 'paid', invoices: '["GI10"]', paid_at: '2026-10-20', payment_ref: 'BT9', paid_how: 'recon' });
  assert.equal(get('a160226:receipt:GR2').stage, 'invoiced');
  assert.deepEqual(get('a160226:partial:PC2'), { stage: 'open', invoices: '[]', paid_at: '2026-10-15', payment_ref: 'BT8', paid_how: 'guess' });
  assert.equal(get('a160226:receipt:GR3').stage, 'open');
  assert.equal(get('a160226:receipt:GR3').paid_how, '');
});

test('resolvePaid: קבלת סחורה בלי חשבונית ועם העברה באותו סכום — "נראה ששולם" (ישיבה 02.12.26); שורה ששולמה מהלוח (board) — לא נוגעים', async (t) => {
  D.run('DELETE FROM payment_items');
  row('a160226:receipt:GR20', { data: { amount: 2360, total: 5000 } });                    // היתרה שלא בחשבונית — 2,360
  row('a160226:receipt:GR21', { data: { amount: 777 } });
  D.run("UPDATE payment_items SET paid_at = '2026-11-02', payment_ref = 'BT50', paid_how = 'board' WHERE ref = 'a160226:receipt:GR21'");
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [pay('BT40', 2360, '2026-10-20'), pay('BT41', 777, '2026-10-21')] });
  await Paid.resolvePaid(['a160226'], { today: TODAY, pool });
  assert.deepEqual(get('a160226:receipt:GR20'), { stage: 'open', invoices: '[]', paid_at: '2026-10-20', payment_ref: 'BT40', paid_how: 'guess' });
  assert.deepEqual(get('a160226:receipt:GR21'), { stage: 'open', invoices: '[]', paid_at: '2026-11-02', payment_ref: 'BT50', paid_how: 'board' });
});

test('התצוגות: ממתין (עם "נראה ששולם") · בחשבונית · שולם — וגם אקסל עם עמודת "תשלום"', async (t) => {
  D.run('DELETE FROM payment_items');
  Payments._reset();
  const admin = user({ role: 'admin' });
  row('a160226:receipt:GR5', { stage: 'paid' });
  D.run("UPDATE payment_items SET paid_at = '2026-11-20', payment_ref = 'BT1', paid_how = 'recon', invoices = '[\"GI1\"]' WHERE ref = 'a160226:receipt:GR5'");
  row('a160226:receipt:GR6', { stage: 'invoiced', invoices: ['GI2'] });
  row('a160226:receipt:GR7', { stage: 'paid' });
  D.run("UPDATE payment_items SET paid_at = '2026-01-01' WHERE ref = 'a160226:receipt:GR7'");   // לפני 120 יום — לא מוצג
  Fakes.priority(t, { payReceipts: async () => [], payPartials: async () => [], payDeals: async () => [], priorityUsers: async () => [] });
  const paid = await Payments.report(actor(admin), { today: TODAY, view: 'paid' });
  assert.deepEqual(paid.items.map((i) => [i.docno, i.paidAt, i.paymentRef]), [['GR5', '2026-11-20', 'BT1']]);
  assert.deepEqual(paid.runs, [], 'בלי מועדים בתצוגת "שולם"');
  assert.equal(paid.viewCounts.invoiced, 1);
  const invd = await Payments.report(actor(admin), { today: TODAY, view: 'invoiced' });
  assert.deepEqual(invd.items.map((i) => [i.docno, i.invoices]), [['GR6', ['GI2']]]);
  assert.match(Payments.toXlsx(paid).toString('utf8'), /GR5/);
  assert.doesNotMatch(Payments.toXlsx(paid).toString('utf8'), /שולם 20\.11\.2026/, 'בלי עמודת "תשלום" באקסל (07.12.26)');
});

test('"הכל" (15.12.26, חשבון חלקי 7 של קידוחי מג\'ד): ממתין, בחשבונית ושולם ברשימה אחת, וליד כל שורה איפה היא; ברירת המחדל — לכל מי שאינו כספים', async (t) => {
  D.run('DELETE FROM payment_items');
  Payments._reset();
  const admin = user({ role: 'admin' });
  const pm = user({ role: 'employee' });
  D.setSetting('priority_user_map', { GiladK: pm.id });
  row('a160226:partial:PC7', { stage: 'invoiced', invoices: ['GI7'], owners: [pm.id] });
  row('a160226:partial:PC6', { stage: 'paid', owners: [pm.id] });
  D.run("UPDATE payment_items SET paid_at = '2026-11-20', payment_ref = 'CH6', paid_how = 'recon' WHERE ref = 'a160226:partial:PC6'");
  row('a160226:partial:PC9', { stage: 'invoiced', invoices: ['GI9'] });   // של מישהו אחר — לא אצלו
  const pc8 = { DOCNO: 'PC8', CURDATE: '2026-11-30T00:00:00Z', SUPNAME: '619035', CDES: 'קידוחי מאג\'ד', ORDNAME: 'CO34', BOOKNUM: '8',
    PROJDOCNO: 'PR1', PROJDES: 'פרויקט', TOTPRICE: 5000, CODE: 'ש"ח', MED_PAYCODE: '04', USERLOGIN: 'GiladK', OWNERLOGIN: 'GiladK' };
  Fakes.priority(t, { payReceipts: async () => [], payPartials: async (c) => (c === 'a160226' ? [pc8] : []), payDeals: async () => [], priorityUsers: async () => [] });

  assert.equal((await Payments.report(actor(pm), { today: TODAY, refresh: true })).view, 'pending', 'ברירת המחדל — "ממתין לתשלום" לכולם (17.12.26)');
  const r = await Payments.report(actor(pm), { today: TODAY, view: 'all' });   // "הכל" — התוצאות של החיפוש האחד
  assert.deepEqual(r.items.map((i) => [i.docno, i.stage]), [['PC8', 'pending'], ['PC7', 'invoiced'], ['PC6', 'paid']]);
  assert.deepEqual([r.viewCounts.all, r.viewCounts.pending, r.viewCounts.invoiced, r.viewCounts.paid], [3, 1, 1, 1]);
  assert.equal(r.toPayment, null, 'בלי פעולות של כספים');
  assert.deepEqual((await Payments.report(actor(pm), { today: TODAY, view: 'invoiced' })).items.map((i) => i.docno), ['PC7'], 'הלשוניות — סינון');

  const fin = await Payments.report(actor(admin), { today: TODAY });
  assert.equal(fin.view, 'pending', 'כספים / מנהל מערכת — ממתין לתשלום, כמו קודם');
  assert.equal(fin.viewCounts.all, 4);
  D.setSetting('priority_user_map', {});
});

// ---------------------------------------------------------------- הודעות
test('"שולם" (מייל לכל מסמך — ‎paidMail = instant‎): למי שהעביר, למנהל המחלקה שלו ולמי שבהגדרה למחלקה; פעם אחת; לא על תשלום מלפני ההפעלה', async (t) => {
  D.run('DELETE FROM payment_items');
  const now = new Date().toISOString();
  D.run('INSERT OR IGNORE INTO departments (name, created_at) VALUES (?, ?)', 'תכנון-בדיקה', now);
  const dept = D.get("SELECT id FROM departments WHERE name = 'תכנון-בדיקה'").id;
  const mgr = user({ role: 'manager', department_id: dept });
  D.run('UPDATE departments SET manager_user_id = ? WHERE id = ?', mgr.id, dept);
  const worker = user({ role: 'employee', department_id: dept });
  const secretary = user({ role: 'employee' });
  const stranger = user({ role: 'employee' });
  const cur = Settings.defaults();
  t.mock.method(Settings, 'defaults', () => ({ ...cur, paidCc: { [dept]: [secretary.id] }, paidMail: 'instant' }));
  const mails = [];
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (m) => { mails.push(m); return {}; });
  D.setSetting(Notify.FROM_KEY, '2026-11-01');

  row('a160226:receipt:GR8', { stage: 'paid', owners: [worker.id] });
  D.run("UPDATE payment_items SET paid_at = '2026-11-20', payment_ref = 'BT7' WHERE ref = 'a160226:receipt:GR8'");
  row('a160226:receipt:GR9', { stage: 'paid', owners: [worker.id] });
  D.run("UPDATE payment_items SET paid_at = '2026-10-01' WHERE ref = 'a160226:receipt:GR9'");   // לפני ההפעלה
  assert.deepEqual(Notify.paidRecipients([worker.id]).sort(), [worker.id, mgr.id, secretary.id].sort());
  assert.equal(await Notify.paid(['a160226:receipt:GR8', 'a160226:receipt:GR9']), 1);
  const to = mails.map((m) => m.toName).sort();
  assert.deepEqual(to, [worker.full_name, mgr.full_name, secretary.full_name].sort());
  assert.equal(to.includes(stranger.full_name), false);
  assert.match(mails[0].subject, /שולם/);
  assert.equal(await Notify.paid(['a160226:receipt:GR8']), 0, 'פעם אחת');
  D.setSetting(Notify.FROM_KEY, null);
});

test('"לא שולם ב-15": ביום הבדיקה (ה-18, או יום העבודה הבא), רק למי שהעביר, פעם אחת למועד; לא על חשבון הסבה ולא על "נראה ששולם"', async (t) => {
  D.run('DELETE FROM payment_items');
  const a = user({ role: 'employee' });
  const mails = [];
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (m) => { mails.push(m); return {}; });
  D.setSetting(Notify.FROM_KEY, '2026-11-01');
  row('a160226:receipt:GR10', { owners: [a.id], data: { payDay: '2026-12-15' } });
  row('a160226:partial:PC10', { owners: [a.id], data: { payDay: '2026-12-15', project: { code: 'X', name: 'הסבה — רחוב הרצל' } } });
  row('a160226:partial:PC11', { owners: [a.id], data: { payDay: '2026-12-15' } });
  D.run("UPDATE payment_items SET paid_how = 'guess' WHERE ref = 'a160226:partial:PC11'");
  // 18.12.26 — שישי ← הבדיקה ביום ראשון 20.12. עד אז (גם 17 — 3 ימים אחרי המועד) — כלום
  assert.equal(Notify.checkDay('2026-12-01'), '2026-12-20');
  assert.equal(Notify.checkDay('2026-11-01'), '2026-11-18');
  assert.equal(await Notify.unpaid({ today: '2026-12-17' }), 0, 'לפני יום הבדיקה');
  assert.equal(await Notify.unpaid({ today: '2026-12-18' }), 0, 'שישי — לא יום עבודה');
  assert.equal(await Notify.unpaid({ today: '2026-12-20' }), 1);
  assert.deepEqual(mails.map((m) => m.toName), [a.full_name]);
  assert.match(mails[0].subject, /לא שולם ב-15\.12\.2026/);
  assert.equal(await Notify.unpaid({ today: '2026-12-21' }), 0, 'פעם אחת למועד');
  D.run("UPDATE payment_items SET notified = '{}'");
  assert.equal(await Notify.unpaid({ today: '2026-12-26' }), 0, 'אחרי ה-25 — לא');
  D.setSetting(Notify.FROM_KEY, null);
});

test('הגדרות: "מי עוד מקבל שולם" — מחלקה קיימת ומשתמשים פעילים בלבד', () => {
  const u = user({ role: 'employee' });
  const now = new Date().toISOString();
  D.run('INSERT OR IGNORE INTO departments (name, created_at) VALUES (?, ?)', 'מזכירות-בדיקה', now);
  const dept = D.get("SELECT id FROM departments WHERE name = 'מזכירות-בדיקה'").id;
  const s = Settings.save({ defaults: { paidCc: { [dept]: [u.id] } } });
  assert.deepEqual(s.defaults.paidCc, { [dept]: [u.id] });
  assert.ok(s.departments.some((d) => d.id === dept));
  assert.throws(() => Settings.save({ defaults: { paidCc: { 999999: [u.id] } } }), /מחלקה/);
  assert.throws(() => Settings.save({ defaults: { paidCc: { [dept]: [999999] } } }), /משתמש/);
  Settings.save({ defaults: { paidCc: {} } });
});

test('confirmPaid — "נראה ששולם" ← "שולם" ביד (יוצא מממתין, נשאר גם ברענון, היוזם מקבל הודעה); להחזיר; עובד רגיל — לא (ישיבה 02.12.26)', async () => {
  D.run('DELETE FROM payment_items');
  const fin = user({ role: 'admin' });
  const someone = user({ full_name: 'עובד בלי לוח' });
  row('a160226:deal:TI90', { owners: [someone.id] });
  D.run("UPDATE payment_items SET paid_at = '2026-11-20', payment_ref = 'BT77', paid_how = 'guess' WHERE ref = 'a160226:deal:TI90'");
  D.setSetting(Notify.FROM_KEY, '2026-01-01');
  await assert.rejects(() => Payments.confirmPaid(actor(someone), 'a160226:deal:TI90'), (e) => e.status === 403);
  await Payments.confirmPaid(actor(fin), 'a160226:deal:TI90');
  assert.deepEqual(get('a160226:deal:TI90'), { stage: 'paid', invoices: '[]', paid_at: '2026-11-20', payment_ref: 'BT77', paid_how: 'manual' });
  assert.ok(JSON.parse(D.get('SELECT notified FROM payment_items WHERE ref = ?', 'a160226:deal:TI90').notified).paid, 'נשלח "שולם"');
  // פריוריטי עוד מחזירה אותו ברשימה — נשאר "שולם"
  const data = JSON.parse(D.get('SELECT data FROM payment_items WHERE ref = ?', 'a160226:deal:TI90').data);
  Payments.persist([data], new Set(['a160226:deal']));
  assert.equal(get('a160226:deal:TI90').stage, 'paid');
  await Payments.confirmPaid(actor(fin), 'a160226:deal:TI90', { undo: true });
  assert.deepEqual(get('a160226:deal:TI90'), { stage: 'open', invoices: '[]', paid_at: '', payment_ref: '', paid_how: '' });
});
