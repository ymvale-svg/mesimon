'use strict';
/**
 * ☀️ מייל הבוקר — "תשלומים ששולמו" (‎payments-digest.js‎, הוחלט 17.12.26): במקום מייל לכל מסמך — מייל אחד לכל נמען, טבלה ואקסל.
 * הנמענים: מי שיזם, מנהל המחלקה, ‎paidCc‎ ומנהלי הפרויקט לפי המחלקות. ההתראה במשימון — מיד, אחת לכל תשלום. המחאה: "הופקה" /
 * "נפרעה" (לפי דפי הבנק), ושורה "נפרעה" במייל שאחרי. ביום עבודה, משעת סיכום הבוקר, אחרי ש"שולם" רץ היום, פעם אחת ביום.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Settings = require('../../../server/priority/priority-settings');
const Projects = require('../../../server/priority/project-depts');
const Notify = require('../../../server/priority/payments-notify');
const Digest = require('../../../server/priority/payments-digest');
const Mailer = require('../../../server/integrations/mailer');

boot();
const CO = () => Settings.companies().find((c) => !c.test).code;
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const TODAY = '2026-12-17';   // חמישי

const exec = user({ role: 'executive' });
const golan = user({ full_name: 'גולן בוקר', role: 'manager' });
const tangiz = user({ full_name: 'טנגיז בוקר', role: 'manager' });
const matan = user({ full_name: 'מתן בוקר', role: 'manager' });
const planMgr = user({ full_name: 'מנהלת תכנון בוקר', role: 'manager' });
const ruth = user({ full_name: 'רות בוקר', role: 'employee' });
const avi = user({ full_name: 'אבי בוקר', role: 'employee' });
const stranger = user({ full_name: 'זר בוקר', role: 'employee' });

function dept(name, manager, parent = null) {
  D.run('INSERT OR IGNORE INTO departments (name, created_at) VALUES (?, ?)', name, D.nowIso());
  const id = D.get('SELECT id FROM departments WHERE name = ?', name).id;
  D.run('UPDATE departments SET parent_id = ?, manager_user_id = ? WHERE id = ?', parent, manager?.id ?? null, id);
  return id;
}

function pay(ref, o = {}) {
  D.run(`INSERT OR REPLACE INTO supplier_payments (company, ref, supname, kind, check_no, gross, wtax, net, pay_date, updated_at, cleared, cleared_on)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, CO(), ref, '601', o.kind ?? 'BT', o.check ?? '', o.gross ?? 1000, o.wtax ?? 0, o.net ?? o.gross ?? 1000,
  o.date ?? '2026-12-16', D.nowIso(), o.cleared ?? null, o.clearedOn ?? '');
}
function doc(docno, payRef, o = {}) {
  const data = { ref: `${CO()}:receipt:${docno}`, company: CO(), type: o.type ?? 'receipt', docno, supplier: { code: '601', name: o.sup ?? 'אפקון' },
    project: { code: o.proj ?? 'P207', name: o.projName ?? 'מבואות 207' }, owners: o.owners ?? [], initiatorName: o.initiator ?? '',
    currency: 'ש"ח', amount: o.amount ?? 1000, total: o.amount ?? 1000, payDay: '2026-12-15' };
  D.run(`INSERT OR REPLACE INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at, paid_at, payment_ref, paid_how, paid_info)
    VALUES (?,1,?,?,?,'paid',?,?,?,'[]',?,?,?,?,?,?,?,?)`, data.ref, CO(), data.type, docno, data.amount, data.payDay, data.payDay, JSON.stringify(data),
  D.nowIso(), D.nowIso(), D.nowIso(), o.paidAt ?? '2026-12-16', payRef, o.how ?? 'recon', JSON.stringify(o.info ?? {}));
  return data.ref;
}
const notified = (ref) => JSON.parse(D.get('SELECT notified FROM payment_items WHERE ref = ?', ref).notified || '{}');

function reset(t) {
  for (const x of ['supplier_payments', 'standing_payments', 'bank_debits', 'payment_items', 'priority_projects']) D.run(`DELETE FROM ${x}`);
  // הנהלה › ביצוע (גולן) › אתר חיפה (טנגיז) › מבואות 207 (מתן). 208 — ישירות תחת אתר חיפה
  const exe = dept('ביצוע (בוקר)', golan);
  const haifa = dept('אתר חיפה (בוקר)', tangiz, exe);
  const d207 = dept('מבואות 207 (בוקר)', matan, haifa);
  const plan = dept('תכנון (בוקר)', planMgr);
  D.run('UPDATE users SET department_id = ? WHERE id IN (?, ?)', plan, ruth.id, avi.id);
  Projects.set(actor(exec), { company: CO(), code: 'P207', name: 'מבואות 207', departmentId: d207 });
  Projects.set(actor(exec), { company: CO(), code: 'P208', name: 'מבואות 208', departmentId: haifa });
  D.setSetting(Notify.FROM_KEY, '2026-01-01');
  D.setSetting(Digest.LAST_KEY, null);
  D.setSetting(Digest.PAID_DAY_KEY, null);
  const cur = Settings.defaults();
  t.mock.method(Settings, 'defaults', () => ({ ...cur, paidCc: {}, paidMail: 'digest' }));
  const mails = [];
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (m) => { mails.push(m); return {}; });
  return mails;
}

/** רות — העברה ל-207 (אסמכתא בבנק) והמחאה שנפרעה ל-207; אבי — המחאה שהופקה ל-208 */
function seed() {
  pay('BT1', { gross: 1180 });
  D.run('INSERT INTO bank_debits (company, account, bank_name, line_date, details, amount, ref, check_no) VALUES (?,?,?,?,?,?,?,?)', CO(), '91012742', 'הבינלאומי', '2026-12-16', 'העברה', 1180, '5550123', '');
  pay('CH2', { kind: 'CH', check: '1001', gross: 2360 });
  pay('CH3', { kind: 'CH', check: '1002', gross: 590, cleared: 1, clearedOn: '2026-12-16' });
  return [
    doc('GR1', 'BT1', { owners: [ruth.id], initiator: 'רות בוקר', amount: 1180 }),
    doc('GR2', 'CH2', { owners: [avi.id], initiator: 'אבי בוקר', proj: 'P208', projName: 'מבואות 208', amount: 2360 }),
    doc('GR3', 'CH3', { owners: [ruth.id], initiator: 'רות בוקר', amount: 590, sup: 'בטון ירושלים' })
  ];
}
const notes = (u) => D.all("SELECT title FROM notifications WHERE target_type = 'user' AND target_id = ? AND title LIKE '%שולם%'", u.id).length;

test('"שולם" במצב מייל בוקר: אין מייל מיד — התור, והתראה במשימון אחת לכל תשלום לכל נמען (גם מנהלי הפרויקט)', async (t) => {
  const mails = reset(t);
  const refs = seed();
  const before = notes(golan);
  assert.equal(await Notify.paid(refs), 3);
  assert.equal(mails.length, 0, 'אין מייל לכל מסמך');
  for (const r of refs) assert.equal(notified(r).digest, null, 'בתור למייל הבוקר');
  assert.equal(notes(golan) - before, 3, 'גולן (ביצוע) — התראה לכל אחד מ-3 התשלומים');
  assert.deepEqual(Notify.recipients(JSON.parse(D.get('SELECT data FROM payment_items WHERE ref = ?', refs[0]).data), { company: CO() }).sort(),
    [ruth.id, planMgr.id, matan.id, tangiz.id, golan.id].sort(), 'יוזם, מנהל המחלקה, ומנהלי הפרויקט במעלה העץ');
  assert.equal(await Notify.paid(refs), 0, 'פעם אחת');
});

test('מייל הבוקר: מייל אחד לכל נמען, כל תשלום פעם אחת, לפי ההיקף; ממוין לפי יוזם ואז פרויקט; אקסל מצורף; לא יוצא פעמיים', async (t) => {
  const mails = reset(t);
  const refs = seed();
  await Notify.paid(refs);
  const r = await Digest.send({ today: TODAY });
  assert.deepEqual([r.rows, r.cleared], [3, 0]);
  const to = (u) => mails.filter((m) => m.toName === u.full_name);
  for (const u of [ruth, avi, planMgr, matan, tangiz, golan]) assert.equal(to(u).length, 1, `${u.full_name} — מייל אחד`);
  assert.equal(to(stranger).length, 0);
  const rows = (u) => (to(u)[0].text.match(/₪/g) ?? []).length - 1;   // שורה לכל תשלום + הנושא
  assert.equal(rows(ruth), 2, 'רות — שני התשלומים שיזמה');
  assert.equal(rows(avi), 1);
  assert.equal(rows(matan), 2, 'מתן — רק 207');
  assert.equal(rows(tangiz), 3, 'טנגיז — 207 ו-208');
  assert.equal(rows(golan), 3, 'גולן — כל מה שמתחת לביצוע');
  assert.equal(rows(planMgr), 3, 'מנהלת התכנון — כל מה שהמחלקה יזמה');

  const m = to(tangiz)[0];
  assert.match(m.subject, /תשלומים ששולמו — 17\.12\.2026 · 3 תשלומים · ₪4,130\.00/);
  assert.match(m.text, /העברה · אסמכתא 5550123/);
  assert.match(m.text, /המחאה 1001 — הופקה/);
  assert.match(m.text, /המחאה 1002 — נפרעה 16\.12\.2026/);
  const order = ['אבי בוקר', 'רות בוקר · מבואות 207'].map((x) => m.text.indexOf(x));
  assert.ok(order[0] > 0 && order[0] < order[1], 'לפי יוזם');
  assert.equal(m.attachments.length, 1);
  assert.match(m.attachments[0].fileName, /^תשלומים ששולמו 17\.12\.2026\.xlsx$/);
  assert.equal(m.attachments[0].buf.subarray(0, 2).toString(), 'PK', 'קובץ אקסל');
  assert.match(m.html, /dir="rtl"/);

  for (const ref of refs) assert.equal(notified(ref).digest, TODAY);
  mails.length = 0;
  assert.deepEqual(await Digest.send({ today: '2026-12-20' }), { sent: 0, rows: 0, cleared: 0 }, 'כבר נשלח — לא שוב');
});

test('המחאה שהופקה ונפרעה אחר כך — שורה "נפרעה" במייל הבוקר שאחרי, פעם אחת', async (t) => {
  const mails = reset(t);
  const refs = seed();
  await Notify.paid(refs);
  await Digest.send({ today: TODAY });
  mails.length = 0;
  D.run("UPDATE supplier_payments SET cleared = 1, cleared_on = '2026-12-19' WHERE ref = 'CH2'");
  const r = await Digest.send({ today: '2026-12-20' });
  assert.deepEqual([r.rows, r.cleared], [0, 1]);
  const m = mails.find((x) => x.toName === avi.full_name);
  assert.match(m.subject, /המחאות שנפרעו/);
  assert.match(m.text, /המחאה 1001 — נפרעה 19\.12\.2026/);
  assert.equal(mails.some((x) => x.toName === matan.full_name), false, '208 — לא של מתן');
  mails.length = 0;
  assert.equal((await Digest.send({ today: '2026-12-21' })).cleared, 0, 'פעם אחת');
  assert.equal(mails.length, 0);
});

test('מייל שנכשל לנמען אחד — רק הוא מקבל שוב מחר; האחרים לא מקבלים פעמיים', async (t) => {
  const mails = reset(t);
  const refs = seed();
  await Notify.paid(refs);
  let fail = true;
  Mailer.send.mock.mockImplementation(async (m) => { if (fail && m.toName === golan.full_name) throw new Error('SMTP'); mails.push(m); return {}; });
  t.mock.method(console, 'error', () => {});
  await Digest.send({ today: TODAY });
  assert.equal(mails.some((m) => m.toName === golan.full_name), false);
  assert.equal(notified(refs[0]).digest, null, 'עוד בתור — בשביל גולן');
  fail = false;
  mails.length = 0;
  await Digest.send({ today: '2026-12-20' });
  assert.deepEqual(mails.map((m) => m.toName), [golan.full_name]);
  assert.equal((mails[0].text.match(/₪/g) ?? []).length - 1, 3);
  assert.equal(notified(refs[0]).digest, '2026-12-20');
});

test('הסבב: יום עבודה, משעת סיכום הבוקר, אחרי ש"שולם" רץ היום (או מ-12:00), פעם אחת ביום; "מייל לכל תשלום" — לא רץ', async (t) => {
  const mails = reset(t);
  await Notify.paid(seed());
  const at = (date, time) => new Date(`${date}T${time}:00+02:00`);
  D.setSetting('digest_morning', '08:15');
  assert.equal((await Digest.tick({ now: at('2026-12-18', '09:00') })).why, 'weekend', 'שישי');
  assert.equal((await Digest.tick({ now: at(TODAY, '08:00') })).why, 'early');
  assert.equal((await Digest.tick({ now: at(TODAY, '09:00') })).why, 'waiting', '"שולם" עוד לא רץ היום');
  D.setSetting(Digest.PAID_DAY_KEY, TODAY);
  const r = await Digest.tick({ now: at(TODAY, '09:00') });
  assert.equal(r.ran, true);
  assert.ok(mails.length >= 6);
  assert.equal((await Digest.tick({ now: at(TODAY, '10:00') })).why, 'done', 'פעם אחת ביום');
  // יום אחר, "שולם" לא רץ — ב-12:00 יוצאים עם מה שיש
  assert.equal((await Digest.tick({ now: at('2026-12-20', '11:50') })).why, 'waiting');
  assert.equal((await Digest.tick({ now: at('2026-12-20', '12:05') })).ran, true);
  const cur = Settings.defaults();
  t.mock.method(Settings, 'defaults', () => ({ ...cur, paidMail: 'instant' }));
  assert.equal((await Digest.tick({ now: at('2026-12-21', '09:00') })).why, 'instant');
});

test('"לא שולם ב-15" במצב מייל בוקר — מייל אחד ליוזם עם כל המסמכים שלו', async (t) => {
  const mails = reset(t);
  const open = (docno) => {
    const ref = doc(docno, '', { owners: [ruth.id], initiator: 'רות בוקר' });
    D.run("UPDATE payment_items SET stage = 'open', paid_at = '', payment_ref = '', pay_day = '2026-12-15' WHERE ref = ?", ref);
  };
  open('GR21');
  open('GR22');
  assert.equal(await Notify.unpaid({ today: '2026-12-20' }), 2);
  assert.deepEqual(mails.map((m) => m.toName), [ruth.full_name], 'מייל אחד');
  assert.match(mails[0].subject, /לא שולם ב-15\.12\.2026: 2 מסמכים/);
  assert.match(mails[0].text, /GR21/);
  assert.match(mails[0].text, /GR22/);
});

test('הגדרות: "שולם" במייל — מייל בוקר / מייל לכל תשלום בלבד', () => {
  assert.equal(Settings.save({ defaults: { paidMail: 'instant' } }).defaults.paidMail, 'instant');
  assert.throws(() => Settings.save({ defaults: { paidMail: 'weekly' } }), /מייל בוקר/);
  assert.equal(Settings.save({ defaults: { paidMail: 'digest' } }).defaults.paidMail, 'digest');
});
