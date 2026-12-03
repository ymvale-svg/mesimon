'use strict';
/**
 * 🔗 סגירת חשבוניות (‎server/priority/invoice-closing.js‎; ישיבה 03.12.26 — "אפיון — מעקב אישורים ותשלומים.md" סעיף 13):
 * מה ששולם ועוד אין לו חשבונית ספק, תזכורת לספק מה-25 כל יומיים עד שהחשבונית מגיעה, "בוקר טוב" לכספים, ולהעביר שורה ל-15 אחר.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Settings = require('../../../server/priority/priority-settings');
const Gmail = require('../../../server/integrations/gmail');
const Mailer = require('../../../server/integrations/mailer');
const C = require('../../../server/priority/invoice-closing');
const Notify = require('../../../server/priority/payments-notify');
const Payments = require('../../../server/priority/payments');
const SI = require('../../../server/priority/supplier-index');

boot();
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const admin = user({ full_name: 'מנהלת חשבונות', role: 'admin' });
const plain = user({ full_name: 'עובד' });
const CO = 'a160226';

function item(ref, o = {}) {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, supplier: { code: o.sup ?? '601308', name: o.supName ?? 'שוורץ אדריכלים' }, project: { code: 'P1', name: 'אלעד סנטר' },
    amount: o.amount ?? 1180, currency: 'ש"ח', date: '2026-11-01', booknum: o.booknum ?? '', payDay: o.payDay ?? '2026-12-15', ...o.data };
  D.run(`INSERT OR REPLACE INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, data, first_seen, last_seen, stage_at, paid_at, payment_ref, paid_how, paid_info, invoices)
    VALUES (?,1,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, ref, company, type, docno, o.stage ?? 'open', data.amount, data.payDay, JSON.stringify(data), D.nowIso(), D.nowIso(), D.nowIso(),
  o.paidAt ?? '', o.paymentRef ?? '', o.paidHow ?? '', JSON.stringify(o.info ?? {}), JSON.stringify(o.invoices ?? []));
}
function mail(o) {
  D.run(`INSERT INTO mail_goods_docs (user_id, gmail_id, kind, filename, status, created_at, vat, doc_number, total, doc_date, refs)
    VALUES (?,?, 'invoice', 'inv.pdf', 'pending', ?, ?,?,?,?,?)`, admin.id, `g${Math.random()}`, D.nowIso(), o.vat, o.number ?? '', o.total ?? null, o.date ?? '', JSON.stringify(o.refs ?? []));
}
function nagCfg(t, o = {}) {
  const cur = Settings.defaults();
  t.mock.method(Settings, 'defaults', () => ({ ...cur, invoiceNag: { ...Settings.DEFAULTS.invoiceNag, enabled: true, mailbox: 'invoice@example.co.il', ...o }, closingDigest: true }));
}
const reset = () => {
  for (const tb of ['payment_items', 'mail_goods_docs', 'priority_suppliers']) D.run(`DELETE FROM ${tb}`);
  for (const k of [C.NAG, C.DIGEST, 'payments_to_invoice', 'payments_to_payment', Payments.MOVED]) D.setSetting(k, k === C.DIGEST ? '' : {});
  Payments._reset();
};
/** שליחה במייל — נרשמת, לא יוצאת */
function smtp(t) {
  const sent = [];
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (m) => { sent.push(m); return {}; });
  return sent;
}

test('rows — רק מה ששולם (לפי סכום / מהלוח / ביד) ואין לו חשבונית ספק; לא שולם / יש חשבונית — לא', () => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'guess', paidAt: '2026-11-15', paymentRef: 'BT26000370', info: { kind: 'BT' } });
  item(`${CO}:partial:PC2`, { paidHow: 'board', paidAt: '2026-11-16', paymentRef: 'BT26000371' });
  item(`${CO}:deal:TI3`, { stage: 'paid', paidHow: 'manual', paidAt: '2026-11-20' });
  item(`${CO}:receipt:GR4`);                                                                  // לא שולם
  item(`${CO}:receipt:GR5`, { stage: 'paid', paidHow: 'recon', paidAt: '2026-11-15', invoices: ['GI1'] });   // שולם עם חשבונית
  item(`${CO}:receipt:GR6`, { paidHow: 'guess', paidAt: '2026-11-15', data: { linkedInvoice: 'GI9' } });     // מקושר לחשבונית
  const r = C.rows(null, '2026-12-03');
  assert.deepEqual(r.map((x) => x.docno), ['GR1', 'PC2', 'TI3']);
  assert.equal(r[0].days, 18);
  assert.equal(r[0].payKind, 'BT');
  assert.equal(r[0].nag.on, true);
  assert.deepEqual(C.rows(['other'], '2026-12-03'), [], 'חברה שאינה מורשית — לא');
});

test('nagStart — ה-25 הראשון לפחות שבוע אחרי התשלום', () => {
  assert.equal(C.nagStart('2026-12-15'), '2026-12-25');
  assert.equal(C.nagStart('2026-12-20'), '2027-01-25');
  assert.equal(C.nagStart('2026-11-30', 25), '2026-12-25');
  assert.equal(C.nagStart(''), '');
});

test('nagMessage — התאריך, הסכום, הפרויקט, האסמכתא, ובקשה לשלוח לאינבויס', () => {
  const it = { company: CO, supplier: { code: '1', name: 'שוורץ' }, paidAt: '2026-12-15', amount: 4720, project: { name: 'אלעד סנטר' }, paymentRef: 'BT26000414', payKind: 'BT' };
  const m = C.nagMessage([it], { mailbox: 'invoice@example.co.il' });
  assert.match(m.subject, /טרם התקבלה חשבונית מס/);
  assert.match(m.text, /15\.12\.2026/);
  assert.match(m.text, /4,720\.00/);
  assert.match(m.text, /אלעד סנטר/);
  assert.match(m.text, /BT26000414/);
  assert.match(m.text, /invoice@example\.co\.il/);
  assert.match(C.nagMessage([it, { ...it, paymentRef: 'CH1', payKind: 'CH' }], { count: 2 }).subject, /^תזכורת 3:/);
});

test('nagRound — כבוי ← כלום; פעיל: מה-25, מייל אחד לספק עם כל התשלומים, "השב" לאינבויס, ושוב רק אחרי יומיים', async (t) => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'guess', paidAt: '2026-12-15', paymentRef: 'BT1' });
  item(`${CO}:receipt:GR2`, { paidHow: 'board', paidAt: '2026-12-14', paymentRef: 'BT2' });
  item(`${CO}:receipt:GR3`, { paidHow: 'guess', paidAt: '2026-12-15', sup: '999', supName: 'ספק אחר' });
  const sent = smtp(t);
  Fakes.priority(t, { supplierContact: async (c, sup) => ({ email: sup === '999' ? '' : 'office@schwartz.co.il', contact: null }) });
  assert.equal(await C.nagRound({ today: '2026-12-27' }), 0, 'כבוי — לא שולחים');
  nagCfg(t);
  assert.equal(await C.nagRound({ today: '2026-12-24' }), 0, 'לפני ה-25');
  assert.equal(await C.nagRound({ today: '2026-12-25' }), 0, 'שישי — לא יום עבודה');
  assert.equal(await C.nagRound({ today: '2026-12-27' }), 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'office@schwartz.co.il');
  assert.equal(sent[0].replyTo, 'invoice@example.co.il');
  assert.match(sent[0].text, /2 תשלומים/);
  const st = D.getSetting(C.NAG, {});
  assert.equal(st[`${CO}:601308`].count, 1);
  assert.equal(st[`${CO}:999`].missing, true, 'אין מייל בכרטיס — מסומן, לא נשלח');
  assert.equal(await C.nagRound({ today: '2026-12-28' }), 0, 'יום אחרי — לא');
  assert.equal(await C.nagRound({ today: '2026-12-29' }), 1, 'יומיים אחרי — שוב');
  assert.match(sent[1].subject, /^תזכורת 2:/);
});

test('nagRound — החשבונית הגיעה במייל (אותו ח.פ., אותו סכום) ← מפסיקים; נפתחה טיוטא ← מפסיקים', async (t) => {
  reset();
  D.run('INSERT OR REPLACE INTO priority_suppliers (company, supname, des, vat, sup, updated_at) VALUES (?,?,?,?,?,?)', CO, '601308', 'שוורץ', '510242670', 1, D.nowIso());
  item(`${CO}:receipt:GR1`, { paidHow: 'guess', paidAt: '2026-12-15', amount: 1180 });
  item(`${CO}:receipt:GR2`, { paidHow: 'guess', paidAt: '2026-12-15', amount: 500, sup: '777' });
  D.setSetting('payments_to_invoice', { [`${CO}:receipt:GR2`]: { company: CO, ivnum: 'T12' } });
  mail({ vat: '51-024267-0', number: '7001', total: 1180, date: '2026-12-20' });
  const sent = smtp(t);
  Fakes.priority(t, { supplierContact: async () => ({ email: 'x@y.co.il' }) });
  nagCfg(t);
  const r = C.rows(null, '2026-12-27');
  assert.equal(r.find((x) => x.docno === 'GR1').mailInvoice.number, '7001', 'הצעת סגירה בשורה');
  assert.equal(r.find((x) => x.docno === 'GR1').nag.on, false);
  assert.equal(r.find((x) => x.docno === 'GR2').draft.ivnum, 'T12');
  assert.equal(await C.nagRound({ today: '2026-12-27' }), 0);
  assert.equal(sent.length, 0);
  assert.equal(SI.normVat('51-024267-0'), '510242670');
});

test('nagRound — מקסימום פעמים ← הופסק ("לטפל ביד"), לא שולחים עוד', async (t) => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'guess', paidAt: '2026-12-15' });
  const sent = smtp(t);
  Fakes.priority(t, { supplierContact: async () => ({ email: 'a@b.co.il' }) });
  nagCfg(t, { maxTimes: 2, everyDays: 1 });
  await C.nagRound({ today: '2026-12-27' });
  await C.nagRound({ today: '2026-12-28' });
  await C.nagRound({ today: '2026-12-29' });
  assert.equal(sent.length, 2);
  assert.equal(D.getSetting(C.NAG, {})[`${CO}:601308`].stopped, 'max');
  assert.equal(C.rows(null, '2026-12-29')[0].nag.stopped, 'max');
});

test('nagRound — מתיבת האינבויס כשהיא מחוברת למשימון (Gmail), באותו שרשור', async (t) => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'guess', paidAt: '2026-12-15' });
  const box = user({ full_name: 'אינבויס' });
  D.run("INSERT OR REPLACE INTO mail_connections (user_id, email, scope, state, created_at) VALUES (?, 'invoice@example.co.il', 'x', 'ok', ?)", box.id, D.nowIso());
  t.mock.method(Gmail, 'canSend', () => true);
  const out = [];
  t.mock.method(Gmail, 'send', async (who, raw, o) => { out.push({ who, raw, o }); return { threadId: 'th1' }; });
  Fakes.priority(t, { supplierContact: async () => ({ email: 'a@b.co.il' }) });
  nagCfg(t, { everyDays: 1 });
  await C.nagRound({ today: '2026-12-27' });
  await C.nagRound({ today: '2026-12-28' });
  assert.equal(out.length, 2);
  assert.equal(out[0].who, box.id);
  assert.match(out[0].raw, /From: .*invoice@example\.co\.il/);
  assert.equal(out[1].o.threadId, 'th1');
  D.run('DELETE FROM mail_connections WHERE user_id = ?', box.id);
});

test('nagAction — רק כספים; "לשלוח עכשיו" גם כשהאוטומטי כבוי; להפסיק; מייל אחר לספק', async (t) => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'guess', paidAt: '2026-12-15' });
  const sent = smtp(t);
  Fakes.priority(t, { supplierContact: async () => ({ email: '' }) });
  const key = `${CO}:601308`;
  await assert.rejects(C.nagAction(actor(plain), key, { action: 'send' }), (e) => e.status === 403);
  await assert.rejects(C.nagAction(actor(admin), key, { action: 'send' }), /אין מייל לספק/);
  await assert.rejects(C.nagAction(actor(admin), key, { action: 'email', email: 'לא מייל' }), /לא תקינה/);
  await C.nagAction(actor(admin), key, { action: 'email', email: 'Billing@Schwartz.co.il' });
  const r = await C.nagAction(actor(admin), key, { action: 'send' });
  assert.equal(r.to, 'billing@schwartz.co.il');
  assert.equal(sent.length, 1);
  await C.nagAction(actor(admin), key, { action: 'stop' });
  nagCfg(t, { everyDays: 1 });
  assert.equal(await C.nagRound({ today: '2026-12-29' }), 0, 'הופסק ביד — לא שולחים');
  await C.nagAction(actor(admin), key, { action: 'resume' });
  assert.equal(await C.nagRound({ today: '2026-12-29' }), 1);
});

test('digest — לכספים, פעם ביום, בימי עבודה; לפני ה-16 רק כשיש הצעות סגירה', async (t) => {
  reset();
  const fin = user({ full_name: 'הנהלת חשבונות' });
  t.mock.method(Notify, 'financeUsers', () => [fin.id]);
  const sent = smtp(t);
  item(`${CO}:receipt:GR1`, { paidHow: 'guess', paidAt: '2026-11-15', info: { ambiguous: true } });
  assert.equal(await C.digest({ today: '2026-12-03' }), false, 'לפני ה-16 ואין הצעות');
  D.setSetting(C.DIGEST, '');
  assert.equal(await C.digest({ today: '2026-12-18' }), false, 'שישי');
  assert.equal(await C.digest({ today: '2026-12-17' }), true);
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /סגירת חשבוניות: 1 תשלומים/);
  assert.match(sent[0].text, /שיוך לבדיקה/);
  assert.equal(await C.digest({ today: '2026-12-17' }), false, 'פעם ביום');
});

test('"תשלום לבדיקה" (כמה תשלומים באותו סכום) — לא נשלח יותר במייל מהשלב השני', () => {
  const src = require('fs').readFileSync(require.resolve('../../../server/priority/payments.js'), 'utf8');
  assert.doesNotMatch(src, /Notify\.ambiguous\(/);
});

test('movePayDay — רק כספים; ל-15 אחר, נשמר גם ברענון; ריק — חזרה למועד המחושב', async (t) => {
  reset();
  item(`${CO}:receipt:GR1`, { payDay: '2027-01-15' });
  await assert.rejects(Payments.movePayDay(actor(plain), `${CO}:receipt:GR1`, '2026-12-15'), (e) => e.status === 403);
  await assert.rejects(Payments.movePayDay(actor(admin), `${CO}:receipt:GR1`, '2026-12-14'), /רק ה-15/);
  const r = await Payments.movePayDay(actor(admin), `${CO}:receipt:GR1`, '2026-12-15');
  assert.deepEqual(r, { ref: `${CO}:receipt:GR1`, payDay: '2026-12-15', movedFrom: '2027-01-15' });
  assert.equal(D.get('SELECT pay_day FROM payment_items WHERE ref = ?', `${CO}:receipt:GR1`).pay_day, '2026-12-15');
  // רענון מפריוריטי מחשב שוב 15.01 — ההעברה גוברת
  const it = { ref: `${CO}:receipt:GR1`, company: CO, type: 'receipt', docno: 'GR1', amount: 1180, payDay: '2027-01-15', invoices: [] };
  Payments.persist([it], new Set([`${CO}:receipt`]));
  assert.equal(it.payDay, '2026-12-15');
  assert.equal(it.movedFrom, '2027-01-15');
  assert.equal(D.get('SELECT pay_day FROM payment_items WHERE ref = ?', `${CO}:receipt:GR1`).pay_day, '2026-12-15');
  const back = await Payments.movePayDay(actor(admin), `${CO}:receipt:GR1`, '');
  assert.deepEqual(back, { ref: `${CO}:receipt:GR1`, payDay: '2027-01-15', movedFrom: '' });
  assert.deepEqual(D.getSetting(Payments.MOVED, {}), {});
});

test('report — "סגירת חשבוניות" רק לכספים; אחרים — התצוגה הרגילה', async (t) => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'guess', paidAt: '2026-11-15' });
  Fakes.priority(t, {});
  const a = await Payments.report(actor(admin), { view: 'closing', today: '2026-12-03' });
  assert.equal(a.view, 'closing');
  assert.deepEqual(a.items.map((i) => i.docno), ['GR1']);
  assert.equal(a.viewCounts.closing, 1);
  assert.equal(a.closing.enabled, false);
  const p = await Payments.report(actor(plain), { view: 'closing', today: '2026-12-03' });
  assert.equal(p.view, 'pending');
  assert.equal('closing' in p.viewCounts, false);
});

test('הגדרות — תזכורות לספקים: כבוי כברירת מחדל; הפעלה בלי כתובת אינבויס — לא; ערכים מחוץ לטווח — מתוקנים', () => {
  boot();
  assert.equal(Settings.DEFAULTS.invoiceNag.enabled, false);
  assert.throws(() => Settings.save({ defaults: { invoiceNag: { enabled: true, mailbox: '' } } }), /כתובת האינבויס/);
  assert.throws(() => Settings.save({ defaults: { invoiceNag: { mailbox: 'לא כתובת' } } }), /לא תקינה/);
  const s = Settings.save({ defaults: { invoiceNag: { enabled: true, mailbox: 'Invoice@Example.co.il', day: 40, everyDays: 0, maxTimes: 5 }, closingDigest: false } });
  assert.deepEqual(s.defaults.invoiceNag, { enabled: true, mailbox: 'invoice@example.co.il', senderUserId: null, day: 28, everyDays: 2, maxTimes: 5 });
  assert.equal(s.defaults.closingDigest, false);
  Settings.save({ defaults: { invoiceNag: { enabled: false }, closingDigest: true } });
});
