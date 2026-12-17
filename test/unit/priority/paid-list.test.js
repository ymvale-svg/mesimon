'use strict';
/**
 * ✅ "שולם" בלוח התשלומים (‎server/priority/paid-list.js‎, 16.12.26): כל תשלום שיצא לספק (העברות, המחאות, הוראות קבע) — לפי חודש
 * התשלום, חיפוש על כל החודשים, סינון לפי פרויקט ויוזם, פרויקט / יוזם / לפני מע"מ מהמסמכים בלוח ("—" כשאין), ומי רואה מה:
 * הנהלה — הכל; מנהל "אתר חיפה" — כל הפרויקטים שמתחתיו; מנהל 207 — רק 207; עובד — מה שיזם; תשלום בלי מסמך — רק הנהלה וכספים.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Settings = require('../../../server/priority/priority-settings');
const Projects = require('../../../server/priority/project-depts');
const Payments = require('../../../server/priority/payments');
const PaidList = require('../../../server/priority/paid-list');
const Xlsx = require('../../../server/core/xlsx-write');

boot();
const CO = () => Settings.companies().find((c) => !c.test).code;
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const TODAY = '2026-12-16';

const exec = user({ role: 'executive' });
const tangiz = user({ full_name: 'טנגיז ש', role: 'manager' });
const matan = user({ full_name: 'מתן ש', role: 'manager' });
const worker = user({ full_name: 'עובד ש', role: 'employee' });
const other = user({ full_name: 'אחר ש', role: 'employee' });

function dept(name, manager, parent = null) {
  D.run('INSERT OR IGNORE INTO departments (name, created_at) VALUES (?, ?)', name, D.nowIso());
  const id = D.get('SELECT id FROM departments WHERE name = ?', name).id;
  D.run('UPDATE departments SET parent_id = ?, manager_user_id = ? WHERE id = ?', parent, manager?.id ?? null, id);
  return id;
}

function pay(ref, o = {}) {
  D.run(`INSERT OR REPLACE INTO supplier_payments (company, ref, supname, kind, check_no, gross, wtax, net, pay_date, updated_at, cleared, cleared_on)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, o.company ?? CO(), ref, o.sup ?? '601', o.kind ?? 'BT', o.check ?? '', o.gross ?? 1180, o.wtax ?? 0, o.net ?? o.gross ?? 1180,
  o.date ?? '2026-12-14', D.nowIso(), o.cleared ?? null, o.clearedOn ?? '');
}
function doc(docno, payRef, o = {}) {
  const data = { ref: `${CO()}:receipt:${docno}`, company: CO(), type: o.type ?? 'receipt', docno, booknum: '77', supplier: { code: o.sup ?? '601', name: 'אפקון' },
    project: { code: o.proj ?? 'P207', name: o.projName ?? 'מבואות 207' }, owners: o.owners ?? [], initiator: 'X', initiatorName: o.initiator ?? 'רביב',
    currency: 'ש"ח', amount: o.amount ?? 1180, total: o.amount ?? 1180, beforeVat: o.beforeVat ?? 1000 };
  D.run(`INSERT OR REPLACE INTO payment_items (ref, org_id, company, type, docno, stage, amount, data, first_seen, last_seen, stage_at, paid_at, payment_ref, paid_how, paid_info)
    VALUES (?,1,?,?,?,'paid',?,?,?,?,?,?,?,?,?)`, data.ref, CO(), data.type, docno, data.amount, JSON.stringify(data), D.nowIso(), D.nowIso(), D.nowIso(),
  '2026-12-14', payRef, o.how ?? 'recon', JSON.stringify(o.info ?? {}));
}

/** הוראת קבע ("הת" בכרטיס הספק) — גם כשכבר הותאמה לחשבונית */
function standing(ref, sup, amount, date, bankRef = '') {
  D.run(`INSERT INTO standing_payments (company, ref, supname, supdes, amount, pay_date, entry_date, bank_ref, details, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)`,
    CO(), ref, sup, 'חברת החשמל', amount, date, date, bankRef, 'חח"י הוראת קבע', D.nowIso());
}
function bankLine(date, amount, ref, details = 'העברה מהחשבון') {
  D.run('INSERT INTO bank_debits (company, account, bank_name, line_date, details, amount, ref, check_no) VALUES (?,?,?,?,?,?,?,?)', CO(), '91012742', 'הבינלאומי', date, details, amount, ref, '');
}

function reset() {
  for (const t of ['supplier_payments', 'standing_payments', 'bank_debits', 'payment_items', 'priority_projects', 'priority_suppliers', 'transfer_signs']) D.run(`DELETE FROM ${t}`);
  D.run('INSERT INTO priority_suppliers (company, supname, des, updated_at) VALUES (?,?,?,?)', CO(), '601', 'אפקון בקרה', D.nowIso());
  D.run('INSERT INTO priority_suppliers (company, supname, des, updated_at) VALUES (?,?,?,?)', CO(), '700', 'חברת החשמל', D.nowIso());
  const haifa = dept('אתר חיפה (שולם)', tangiz);
  const d207 = dept('מבואות 207 (שולם)', matan, haifa);
  const d208 = dept('מבואות 208 (שולם)', null, haifa);
  Projects.set(actor(exec), { company: CO(), code: 'P207', name: 'מבואות 207', departmentId: d207 });
  Projects.set(actor(exec), { company: CO(), code: 'P208', name: 'מבואות 208', departmentId: d208 });
  Payments._reset();
}

/** הנתונים: דצמבר — BT1 (207, של העובד), BT2 (208), הוראת קבע (בלי מסמך); נובמבר — המחאה (207); ספטמבר — BT9 (אפקון, 208) */
function seed() {
  reset();
  pay('BT1', { gross: 1180, date: '2026-12-14' });
  doc('GR1', 'BT1', { owners: [worker.id], initiator: 'עובד ש' });
  pay('BT2', { gross: 2360, date: '2026-12-10' });
  doc('GR2', 'BT2', { proj: 'P208', projName: 'מבואות 208', amount: 2360, beforeVat: 2000, initiator: 'גלעד' });
  standing('J55', '700', 830.5, '2026-12-02', '0028746');
  pay('CH5', { kind: 'CH', check: '31492', gross: 5900, date: '2026-11-20', cleared: 1, clearedOn: '2026-11-25' });
  doc('PC5', 'CH5', { type: 'partial', amount: 5900, beforeVat: 5000, initiator: 'עובד ש', owners: [worker.id] });
  pay('BT9', { gross: 590, date: '2026-09-03' });
  doc('GR9', 'BT9', { proj: 'P208', projName: 'מבואות 208', amount: 590, beforeVat: 500 });
}

const refs = (r) => r.items.map((p) => p.ref);

test('הנהלה: החודש הנוכחי כברירת מחדל, כל סוגי התשלום (גם הוראת קבע), מהחדש לישן; החודשים עם סכום', () => {
  seed();
  const r = PaidList.report(actor(exec), { today: TODAY });
  assert.equal(r.month, '2026-12');
  assert.deepEqual(refs(r), ['BT1', 'BT2', 'J55']);
  assert.deepEqual(r.months.map((m) => [m.month, m.count, m.ils]), [['2026-12', 3, 4370.5], ['2026-11', 1, 5900], ['2026-09', 1, 590]]);
  const st = r.items.find((p) => p.ref === 'J55');
  assert.equal(st.kind, 'ST');
  assert.equal(st.supplier.name, 'חברת החשמל');
  assert.deepEqual([st.projects, st.initiators, st.beforeVat], [[], [], null], 'בלי מסמך — "—" (לא מנחשים מע"מ)');
  const bt = r.items.find((p) => p.ref === 'BT1');
  assert.deepEqual([bt.supplier.name, bt.projects, bt.initiators, bt.beforeVat, bt.gross], ['אפקון בקרה', ['מבואות 207'], ['עובד ש'], 1000, 1180]);
});

test('חודש בלי תשלומים (תחילת החודש) — האריח מראה את האחרון שיש; חודש אחר לפי בחירה', () => {
  seed();
  assert.equal(PaidList.report(actor(exec), { today: '2027-01-02' }).month, '2026-12');
  const nov = PaidList.report(actor(exec), { today: TODAY, month: '2026-11' });
  assert.deepEqual(refs(nov), ['CH5']);
  const ch = nov.items[0];
  assert.deepEqual([ch.checkNo, ch.cleared, ch.clearedOn], ['31492', true, '2026-11-25']);
  assert.equal(PaidList.howText(ch), 'המחאה 31492 — נפרעה 25.11.2026');
  assert.equal(PaidList.howText({ ...ch, cleared: false }), 'המחאה 31492 — טרם נפרעה');
  const t = PaidList.tile(actor(exec), { today: TODAY });
  assert.deepEqual([t.month, t.count, t.ils, t.months], ['2026-12', 3, 4370.5, ['2026-12', '2026-11', '2026-09']]);
});

test('חיפוש — על כל החודשים: לפי ספק, מספר צ\'ק, מספר מסמך וסכום; התוצאה מחולקת לחודשים', () => {
  seed();
  const r = PaidList.report(actor(exec), { today: TODAY, q: 'אפקון' });
  assert.equal(r.month, 'all');
  assert.deepEqual(refs(r), ['BT1', 'BT2', 'CH5', 'BT9'], 'כל החודשים, לא רק דצמבר');
  assert.deepEqual(r.groups.map((g) => [g.month, g.count]), [['2026-12', 2], ['2026-11', 1], ['2026-09', 1]]);
  assert.deepEqual(refs(PaidList.report(actor(exec), { today: TODAY, q: '31492' })), ['CH5']);
  assert.deepEqual(refs(PaidList.report(actor(exec), { today: TODAY, q: 'GR9' })), ['BT9']);
  assert.deepEqual(refs(PaidList.report(actor(exec), { today: TODAY, q: '2,360' })), ['BT2'], 'סכום');
  assert.deepEqual(refs(PaidList.report(actor(exec), { today: TODAY, q: 'אפקון 208' })), ['BT2', 'BT9'], 'כמה מילים — כולן');
});

test('סינון לפי פרויקט ויוזם (גם עם חיפוש); הרשימות לסינון — ממה שהעובד רואה', () => {
  seed();
  const r = PaidList.report(actor(exec), { today: TODAY, month: 'all', project: 'מבואות 208' });
  assert.deepEqual(refs(r), ['BT2', 'BT9']);
  assert.deepEqual(refs(PaidList.report(actor(exec), { today: TODAY, q: 'אפקון', initiator: 'עובד ש' })), ['BT1', 'CH5']);
  assert.deepEqual(r.facets.projects, ['מבואות 207', 'מבואות 208']);
  assert.deepEqual(refs(PaidList.report(actor(exec), { today: TODAY, month: 'all', kind: 'ST' })), ['J55']);
});

test('מי רואה: מנהל האתר — כל הפרויקטים שמתחתיו; מנהל 207 — רק 207; עובד — מה שיזם; אחר — כלום; בלי מסמך — רק הנהלה', () => {
  seed();
  const all = (u) => refs(PaidList.report(actor(u), { today: TODAY, month: 'all' }));
  assert.deepEqual(all(exec), ['BT1', 'BT2', 'J55', 'CH5', 'BT9']);
  assert.deepEqual(all(tangiz), ['BT1', 'BT2', 'CH5', 'BT9'], 'אתר חיפה — 207 ו-208, בלי הוראת הקבע');
  assert.deepEqual(all(matan), ['BT1', 'CH5'], '207 בלבד');
  assert.deepEqual(all(worker), ['BT1', 'CH5'], 'מה שהעובד יזם');
  assert.deepEqual(all(other), []);
  assert.deepEqual(PaidList.report(actor(matan), { today: TODAY, q: 'אפקון' }).items.map((p) => p.ref), ['BT1', 'CH5'], 'החיפוש לא עוקף את ההרשאות');
  assert.deepEqual(PaidList.report(actor(matan), { today: TODAY }).facets.projects, ['מבואות 207'], 'גם רשימת הפרויקטים לסינון');
});

test('לפני מע"מ לפי היחס במסמכים — גם תשלום אחד לכמה מסמכים; "הצעה" (לבדיקה) לא משייכת', () => {
  seed();
  pay('BT3', { gross: 3540, date: '2026-12-15' });
  doc('GR31', 'BT3', { amount: 1180, beforeVat: 1000 });
  doc('GR32', 'BT3', { amount: 2360, beforeVat: 2000 });
  pay('BT4', { gross: 1180, date: '2026-12-15' });
  doc('GR41', 'BT4', { how: 'guess', info: { suggest: true } });
  const r = PaidList.report(actor(exec), { today: TODAY });
  const b3 = r.items.find((p) => p.ref === 'BT3');
  assert.equal(b3.beforeVat, 3000);
  assert.deepEqual(b3.docs.map((d) => d.docno), ['GR31', 'GR32']);
  assert.deepEqual(r.items.find((p) => p.ref === 'BT4').docs, []);
  assert.equal(PaidList.beforeVatOf(1180, []), null);
});

test('פרטי תשלום: העברה — חשבון הבנק מהוראת ההעברה (רק למורשי תשלומים); עובד — בלי חשבון; תשלום שלא רואים — לא נמצא', async () => {
  seed();
  D.run(`INSERT INTO transfer_signs (ref, company, supplier, net, mode, status, letter, info, signers, result, created_at, done_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, `${CO()}:receipt:GR1`, CO(), 'אפקון', 1180, 'all', 'approved',
  JSON.stringify({ supplierBank: { bank: '12', bankName: 'הפועלים', branch: '600', account: '123456' } }), '{}', '[]', '{}', D.nowIso(), '2026-12-13');
  const key = `${CO()}:BT:BT1`;
  const d = await PaidList.detail(actor(exec), key);
  assert.deepEqual([d.bank.bank, d.bank.branch, d.bank.account, d.bankFrom, d.letter.signed], ['12', '600', '123456', 'letter', true]);
  const w = await PaidList.detail(actor(worker), key);
  assert.equal(w.bank, null, 'עובד — בלי פרטי הבנק');
  assert.equal(w.ref, 'BT1');
  assert.equal(await PaidList.detail(actor(other), key), null);
});

test('אקסל: העמודות שביקש ישראל, "—" בלי מסמך, וסה"כ בנוסחה; גיליון לכל חודש כשיש כמה', () => {
  seed();
  const seen = [];
  const orig = Xlsx.buildBook;
  Xlsx.buildBook = (sheets) => { seen.push(...sheets); return Buffer.from('x'); };
  try {
    PaidList.toXlsx(PaidList.report(actor(exec), { today: TODAY }));
    assert.equal(seen.length, 1);
    assert.deepEqual(seen[0].rows[0].slice(0, 7), ['ספק', 'פרויקט', 'יוזם', 'תאריך תשלום', 'חודש', 'סכום לפני מע"מ', 'סכום אחרי מע"מ'], 'הספק ראשון — הימני');
    const st = seen[0].rows.find((x) => x[10] === 'J55');
    assert.deepEqual([st[0], st[1], st[2], st[5], st[9]], ['חברת החשמל', '—', '—', '—', 'הוראת קבע']);
    assert.match(seen[0].rows.at(-1)[6].f, /^SUM\(G2:G4\)$/);
    seen.length = 0;
    PaidList.toXlsx(PaidList.report(actor(exec), { today: TODAY, q: 'אפקון' }));
    assert.deepEqual(seen.map((s) => s.name), ['הכל', 'דצמבר 2026', 'נובמבר 2026', 'ספטמבר 2026']);
  } finally { Xlsx.buildBook = orig; }
});

test('🏦 האסמכתא בבנק (16.12.26): העברה — שורת החובה באותו סכום (נטו) סמוך לתאריך; הוראת קבע — לפי האסמכתא שבכרטיס; כל שורה — לתשלום אחד', async () => {
  seed();
  bankLine('2026-12-16', 1180, '0099400');             // BT1 (14.12) — יומיים אחרי
  bankLine('2026-12-01', 830.5, '0011111', 'אחר');     // אותו סכום, אסמכתא אחרת
  bankLine('2026-12-02', 830.5, '0028746', 'חברת החשמל');
  bankLine('2026-11-01', 2360, '0099400');            // BT2 (10.12) — רחוק מדי
  const r = PaidList.report(actor(exec), { today: TODAY });
  const by = Object.fromEntries(r.items.map((p) => [p.ref, p.bank && [p.bank.date, p.bank.ref, p.bank.account]]));
  assert.deepEqual(by.BT1, ['2026-12-16', '0099400', '91012742']);
  assert.deepEqual(by.J55, ['2026-12-02', '0028746', '91012742'], 'הוראת קבע — לפי האסמכתא, לא הראשונה באותו סכום');
  assert.equal(by.BT2, null, 'שורה מלפני חודש — לא');
  assert.deepEqual(PaidList.report(actor(exec), { today: TODAY, q: '0028746' }).items.map((p) => p.ref), ['J55'], 'חיפוש גם לפי האסמכתא בבנק');
  const d = await PaidList.detail(actor(worker), `${CO()}:BT:BT1`);
  assert.equal(d.bankLine.ref, '0099400', 'האסמכתא בבנק — גם לעובד (בלי פרטי החשבון של הספק)');
});

test('🔒 שורת הבנק לעובד שאינו מורשה לתשלומים: רק התאריך והאסמכתא — בלי חשבון החברה, שם הבנק ותיאור השורה (גם באקסל)', async () => {
  seed();
  bankLine('2026-12-16', 1180, '0099400', 'העברה לאפקון');
  const w = PaidList.report(actor(worker), { today: TODAY }).items.find((p) => p.ref === 'BT1');
  assert.deepEqual(w.bank, { date: '2026-12-16', ref: '0099400' });
  const d = await PaidList.detail(actor(worker), `${CO()}:BT:BT1`);
  assert.deepEqual(d.bankLine, { date: '2026-12-16', ref: '0099400' });
  const e = PaidList.report(actor(exec), { today: TODAY }).items.find((p) => p.ref === 'BT1');
  assert.deepEqual([e.bank.account, e.bank.details], ['91012742', 'העברה לאפקון'], 'מורשה תשלומים — הכל');
  const seen = [];
  const orig = Xlsx.buildBook;
  Xlsx.buildBook = (sheets) => { seen.push(...sheets); return Buffer.from('x'); };
  try { PaidList.toXlsx(PaidList.report(actor(worker), { today: TODAY })); } finally { Xlsx.buildBook = orig; }
  assert.ok(!JSON.stringify(seen).includes('91012742'), 'חשבון החברה לא באקסל של עובד');
});

test('🔁 הוראות קבע — גם מה שכבר הותאם לחשבונית: ‎syncStanding‎ קורא את כל "הת" מכרטיסי הספקים; אחר כך — 10 ימים אחורה', async (t) => {
  reset();
  const SP = require('../../../server/priority/supplier-payments');
  const Priority = require('../../../server/integrations/priority');
  const calls = [];
  t.mock.method(Priority, 'standingPayments', async (c, from) => { calls.push(from); return [
    { supplier: '602041', supdes: 'בזק בינלאומי', ref: '26007209', bankRef: '0028746', amount: 389.4, date: '2026-11-01', entered: '2026-11-01', details: 'בזק בינלאומי ב' },
    { supplier: '602010', supdes: 'בזק', ref: '26008014', bankRef: '0000703', amount: 1208.46, date: '2026-11-15', entered: '2026-11-15', details: 'בזק-הוראות קבע' }
  ]; });
  D.setSetting(SP.STATE, {});
  assert.equal(await SP.syncStanding(CO(), '2026-12-16T08:00:00Z'), 2);
  await SP.syncStanding(CO(), '2026-12-17T08:00:00Z');
  assert.deepEqual(calls, ['2026-01-01', '2026-12-06']);
  const r = PaidList.report(actor(exec), { today: TODAY, month: '2026-11' });
  assert.deepEqual(r.items.map((p) => [p.ref, p.kind, p.supplier.name, p.gross]), [['26008014', 'ST', 'בזק', 1208.46], ['26007209', 'ST', 'בזק בינלאומי', 389.4]]);
});
