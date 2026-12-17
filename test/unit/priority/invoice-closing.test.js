'use strict';
/**
 * 🔗 סגירת חשבוניות (‎server/priority/invoice-closing.js‎; ישיבה 03.12.26 — "אפיון — מעקב אישורים ותשלומים.md" סעיף 14):
 * תשלום ודאי שאין עליו חשבונית ספק, תזכורת לספק מה-25 כל יומיים עד שהחשבונית מגיעה, "להוסיף מייל" לכרטיס הספק, ולהעביר שורה ל-15 אחר.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Settings = require('../../../server/priority/priority-settings');
const Gmail = require('../../../server/integrations/gmail');
const Mailer = require('../../../server/integrations/mailer');
const C = require('../../../server/priority/invoice-closing');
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
  t.mock.method(Settings, 'defaults', () => ({ ...cur, invoiceNag: { ...Settings.DEFAULTS.invoiceNag, enabled: true, mailbox: 'invoice@example.co.il', ...o } }));
}
const reset = () => {
  for (const tb of ['payment_items', 'mail_goods_docs', 'priority_suppliers']) D.run(`DELETE FROM ${tb}`);
  for (const k of [C.NAG, 'payments_to_invoice', 'payments_to_payment', Payments.MOVED, Payments.MOVERS, Payments.CLOSED]) D.setSetting(k, {});
  Payments._reset();
};
/** שליחה במייל — נרשמת, לא יוצאת */
function smtp(t) {
  const sent = [];
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (m) => { sent.push(m); return {}; });
  return sent;
}

test('rows — תשלום ודאי (מהלוח / "שולם" ביד) בלי חשבונית ספק, ו"נראה ששולם" כהצעה (06.12.26); לא שולם / יש חשבונית — לא', () => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'board', paidAt: '2026-11-15', paymentRef: 'BT26000370', info: { kind: 'BT' } });
  item(`${CO}:partial:PC2`, { paidHow: 'board', paidAt: '2026-11-16', paymentRef: 'BT26000371' });
  item(`${CO}:receipt:GR7`, { paidHow: 'guess', paidAt: '2026-11-15', paymentRef: 'BT9' });                  // נראה ששולם — הצעה
  item(`${CO}:deal:TI3`, { stage: 'paid', paidHow: 'manual', paidAt: '2026-11-20' });
  item(`${CO}:receipt:GR4`);                                                                  // לא שולם
  item(`${CO}:receipt:GR5`, { stage: 'paid', paidHow: 'recon', paidAt: '2026-11-15', invoices: ['GI1'] });   // שולם עם חשבונית
  item(`${CO}:receipt:GR6`, { paidHow: 'board', paidAt: '2026-11-15', data: { linkedInvoice: 'GI9' } });     // מקושר לחשבונית
  const r = C.rows(null, '2026-12-03');
  assert.deepEqual(r.map((x) => x.docno), ['GR1', 'GR7', 'PC2', 'TI3']);
  assert.deepEqual(r.map((x) => Boolean(x.proposal)), [false, true, false, false]);
  assert.equal(r[1].nag.on, false, 'הצעה — בלי תזכורת לספק עד האישור');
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

test('nagMessage — תאריך, סכום, פרויקט, מאיזה חשבון שולם, וחתימה עם שם החברה; בהעברה בלי מספר אסמכתא, בהמחאה — מס\' ההמחאה', () => {
  const it = { company: CO, type: 'receipt', booknum: '4417', supplier: { code: '1', name: 'שוורץ' }, paidAt: '2026-12-15', amount: 4720,
    project: { name: 'אלעד סנטר' }, paymentRef: 'BT26000414', payKind: 'BT', chequeNum: '88123', bank: 'בנק לאומי 123456 (101)' };
  const m = C.nagMessage([it], { mailbox: 'invoice@example.co.il' });
  assert.match(m.subject, /טרם התקבלה חשבונית מס/);
  assert.match(m.text, /15\.12\.2026/);
  assert.match(m.text, /4,720\.00/);
  assert.match(m.text, /אלעד סנטר/);
  assert.match(m.text, /שולם מחשבון: בנק לאומי 123456 \(101\)/);
  assert.doesNotMatch(m.text, /BT26000414|4417|88123|אסמכת|תעודת משלוח/, 'בהעברה — בלי שום מספר אסמכתא ובלי מספר התשלום שלנו');
  assert.match(m.text, /invoice@example\.co\.il/);
  assert.match(m.text, /הנהלת החשבונות\n\S/, 'שם החברה בחתימה');
  const ch = { ...it, payKind: 'CH', chequeNum: '31578' };
  assert.match(C.nagMessage([ch]).text, /מס' ההמחאה: 31578/);
  const both = C.nagMessage([it, ch]);
  assert.match(both.html, /מס&#39;? ההמחאה|מס' ההמחאה/, 'בטבלה — עמודת ההמחאה כשיש המחאה');
  assert.doesNotMatch(both.text, /88123/);
  assert.doesNotMatch(C.nagMessage([it, it]).html, /ההמחאה/, 'רק העברות — בלי העמודה');
  assert.match(C.nagMessage([it, { ...it }], { count: 2 }).subject, /^תזכורת 3:/);
});

test('sendNag — מאיזה חשבון שולם: מה-BT בפריוריטי, לפי המספר שלו; בלי מספר אסמכתא', async (t) => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'board', paidAt: '2026-12-15' });
  D.setSetting('payments_to_payment', { [`${CO}:receipt:GR1`]: { company: CO, kind: 'bt', ivnum: 'BT1', cashname: '101', final: true } });
  const sent = smtp(t);
  const asked = [];
  Fakes.priority(t, { supplierContact: async () => ({ email: 'a@b.co.il' }),
    paymentRefInfo: async (co, kind, ivnum) => { asked.push([kind, ivnum]); return { booknum: '88123', cashname: '101', cashdes: 'בנק לאומי 123456' }; } });
  await C.nagAction(actor(admin), `${CO}:601308`, { action: 'send' });
  assert.deepEqual(asked, [['bt', 'BT1']]);
  assert.doesNotMatch(sent[0].text, /88123|אסמכת/);
  assert.match(sent[0].text, /שולם מחשבון: בנק לאומי 123456 \(101\)/);
});

test('sendNag — המחאה: מס\' ההמחאה מפריוריטי', async (t) => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'board', paidAt: '2026-12-15' });
  D.setSetting('payments_to_payment', { [`${CO}:receipt:GR1`]: { company: CO, kind: 'ch', ivnum: 'CH1', final: true } });
  const sent = smtp(t);
  Fakes.priority(t, { supplierContact: async () => ({ email: 'a@b.co.il' }),
    paymentRefInfo: async () => ({ booknum: '31578', cashname: '624202612', cashdes: 'שקל"פ בינלאומי 12/26' }) });
  await C.nagAction(actor(admin), `${CO}:601308`, { action: 'send' });
  assert.match(sent[0].text, /מס' ההמחאה: 31578/);
  assert.match(sent[0].text, /שולם מחשבון: שקל"פ בינלאומי 12\/26 \(624202612\)/);
});

test('sendNag — התשלום לא נמצא בפריוריטי: החשבון לפי הקוד שנשמר מהלוח', async (t) => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'board', paidAt: '2026-12-15' });
  D.setSetting('payments_to_payment', { [`${CO}:receipt:GR1`]: { company: CO, kind: 'bt', ivnum: 'BT1', cashname: '101', final: true } });
  const sent = smtp(t);
  Fakes.priority(t, { supplierContact: async () => ({ email: 'a@b.co.il' }), paymentRefInfo: async () => null,
    paymentBanks: async () => [{ cashname: '101', des: 'בנק לאומי 123456' }] });
  await C.nagAction(actor(admin), `${CO}:601308`, { action: 'send' });
  assert.match(sent[0].text, /שולם מחשבון: בנק לאומי 123456 \(101\)/);
});

test('nagRound — כבוי ← כלום; פעיל: מה-25, מייל אחד לספק עם כל התשלומים, "השב" לאינבויס, ושוב רק אחרי יומיים', async (t) => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'board', paidAt: '2026-12-15', paymentRef: 'BT1' });
  item(`${CO}:receipt:GR2`, { paidHow: 'board', paidAt: '2026-12-14', paymentRef: 'BT2' });
  item(`${CO}:receipt:GR3`, { paidHow: 'board', paidAt: '2026-12-15', sup: '999', supName: 'ספק אחר' });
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
  item(`${CO}:receipt:GR1`, { paidHow: 'board', paidAt: '2026-12-15', amount: 1180 });
  item(`${CO}:receipt:GR2`, { paidHow: 'board', paidAt: '2026-12-15', amount: 500, sup: '777' });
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
  item(`${CO}:receipt:GR1`, { paidHow: 'board', paidAt: '2026-12-15' });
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
  item(`${CO}:receipt:GR1`, { paidHow: 'board', paidAt: '2026-12-15' });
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

test('nagAction — רק כספים; "לשלוח" גם כשהאוטומטי כבוי; "להוסיף מייל" ← בכרטיס הספק בפריוריטי', async (t) => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'board', paidAt: '2026-12-15' });
  const sent = smtp(t);
  const pr = Fakes.priority(t, { supplierContact: async () => ({ email: '' }) });
  const key = `${CO}:601308`;
  await assert.rejects(C.nagAction(actor(plain), key, { action: 'send' }), (e) => e.status === 403);
  await assert.rejects(C.nagAction(actor(admin), key, { action: 'send' }), /אין מייל בכרטיס הספק/);
  assert.equal(C.rows(null, '2026-12-27')[0].nag.missing, true);
  await assert.rejects(C.nagAction(actor(admin), key, { action: 'email', email: 'לא מייל' }), /לא תקינה/);
  const e = await C.nagAction(actor(admin), key, { action: 'email', email: 'Billing@Schwartz.co.il' });
  assert.equal(e.saved, 'priority');
  assert.deepEqual(pr.wrote('setSupplierEmail')[0].args, [CO, '601308', 'billing@schwartz.co.il']);
  assert.equal(C.rows(null, '2026-12-27')[0].nag.missing, false);
  assert.equal('to' in C.rows(null, '2026-12-27')[0].nag, false, 'בלי כתובת המייל בשורה');
  const r = await C.nagAction(actor(admin), key, { action: 'send' });
  assert.equal(r.count, 1);
  assert.equal(sent[0].to, 'billing@schwartz.co.il');
  await C.nagAction(actor(admin), key, { action: 'stop' });
  nagCfg(t, { everyDays: 1 });
  assert.equal(await C.nagRound({ today: '2026-12-29' }), 0, 'הופסק — לא שולחים');
  await C.nagAction(actor(admin), key, { action: 'resume' });
  assert.equal(await C.nagRound({ today: '2026-12-29' }), 1);
});

test('nagAction "להוסיף מייל" — פריוריטי סירבה (חברה לא פתוחה לכתיבה) ← נשמר רק במשימון, עם אזהרה', async (t) => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'board', paidAt: '2026-12-15' });
  const sent = smtp(t);
  Fakes.priority(t, { supplierContact: async () => ({ email: '' }) }, { writes: { setSupplierEmail: async () => { throw new Error('החברה אינה פתוחה לכתיבה'); } } });
  const e = await C.nagAction(actor(admin), `${CO}:601308`, { action: 'email', email: 'a@b.co.il' });
  assert.equal(e.saved, 'local');
  assert.match(e.warning, /רק במשימון/);
  await C.nagAction(actor(admin), `${CO}:601308`, { action: 'send' });
  assert.equal(sent[0].to, 'a@b.co.il');
});

test('nagAction "להוסיף מייל" — רק לספק שברשימת סגירת החשבוניות; כרטיס ספק אחר בפריוריטי לא משתנה', async (t) => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'board', paidAt: '2026-12-15' });
  const pr = Fakes.priority(t, { supplierContact: async () => ({ email: '' }) });
  for (const key of [`${CO}:999999`, `${CO}:601308') /x`, `other:601308`, '']) {
    await assert.rejects(C.nagAction(actor(admin), key, { action: 'email', email: 'a@b.co.il' }), (e) => e.status === 404, key);
  }
  assert.equal(pr.wrote('setSupplierEmail').length, 0);
  assert.equal((await C.nagAction(actor(admin), `${CO}:601308`, { action: 'email', email: 'a@b.co.il' })).saved, 'priority');
});

test('"בוקר טוב — סגירת חשבוניות" — בוטל: אין סיכום, אין הגדרה', () => {
  assert.equal(C.digest, undefined);
  assert.equal('closingDigest' in Settings.DEFAULTS, false);
  const src = require('fs').readFileSync(require.resolve('../../../server/priority/payments.js'), 'utf8');
  assert.doesNotMatch(src, /Closing\.digest/);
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
  const it = { ref: `${CO}:receipt:GR1`, company: CO, type: 'receipt', docno: 'GR1', amount: 1180, currency: 'ש"ח', payDay: '2027-01-15', invoices: [], supplier: { code: '601308', name: 'שוורץ' }, project: { code: 'P1', name: 'אלעד סנטר' } };
  Payments.persist([it], new Set([`${CO}:receipt`]));
  assert.equal(it.payDay, '2026-12-15');
  assert.equal(it.movedFrom, '2027-01-15');
  assert.equal(D.get('SELECT pay_day FROM payment_items WHERE ref = ?', `${CO}:receipt:GR1`).pay_day, '2026-12-15');
  // בלוח: מי העביר ומתי — לכולם
  Fakes.priority(t, {});
  const rp = await Payments.report(actor(admin), { view: 'pending', bucket: '', today: '2026-12-03' });
  const row = rp.items.find((i) => i.ref === `${CO}:receipt:GR1`);
  assert.equal(row.moved?.by, 'מנהלת חשבונות');
  assert.equal(row.moved?.from, '2027-01-15');
  const back = await Payments.movePayDay(actor(admin), `${CO}:receipt:GR1`, '');
  assert.deepEqual(back, { ref: `${CO}:receipt:GR1`, payDay: '2027-01-15', movedFrom: '' });
  assert.deepEqual(D.getSetting(Payments.MOVED, {}), {});
});

test('👔 movePayDay — מנהל מחלקה: לדחות ולהקדים, רק של המחלקה שלו, רק כשהרשימה ל-15 הקרוב פתוחה, ולא מועד שקבעו הכספים', async (t) => {
  reset();
  Fakes.priority(t, {});
  const TODAY = '2027-01-08';           // ה-15 הקרוב: 15.01.27
  const boss = user({ full_name: 'מנהל מחלקה' });
  const worker = user({ full_name: 'עובד במחלקה' });
  const other = user({ full_name: 'עובד אחר' });
  const dep = Number(D.run("INSERT INTO departments (name, manager_user_id, status, created_at) VALUES (?, ?, 'active', ?)", `ביצוע-${boss.id}`, boss.id, D.nowIso()).lastInsertRowid);
  D.run('UPDATE users SET department_id = ? WHERE id = ?', dep, worker.id);
  item(`${CO}:receipt:GR1`, { payDay: '2027-02-15', data: { owners: [worker.id] } });
  item(`${CO}:receipt:GR2`, { payDay: '2027-01-15', data: { owners: [other.id] } });
  const ref = `${CO}:receipt:GR1`;
  // עובד רגיל — לא
  await assert.rejects(Payments.movePayDay(actor(worker), ref, '2027-03-15', { today: TODAY }), (e) => e.status === 403);
  // לא של המחלקה שלו — לא
  await assert.rejects(Payments.movePayDay(actor(boss), `${CO}:receipt:GR2`, '2027-02-15', { today: TODAY }), /המחלקה שלך/);
  // מועד שעבר — לא
  await assert.rejects(Payments.movePayDay(actor(boss), ref, '2026-12-15', { today: TODAY }), /ל-15 הקרוב או אחריו/);
  // להקדים — כן, ונרשם ביומן
  const r = await Payments.movePayDay(actor(boss), ref, '2027-01-15', { today: TODAY });
  assert.deepEqual(r, { ref, payDay: '2027-01-15', movedFrom: '2027-02-15' });
  assert.equal(D.getSetting(Payments.MOVED, {})[ref].mgr, true);
  assert.equal(D.get("SELECT ref FROM finance_audit WHERE action = 'move-pay-day' ORDER BY id DESC LIMIT 1")?.ref, ref);
  // לדחות — כן
  assert.equal((await Payments.movePayDay(actor(boss), ref, '2027-04-15', { today: TODAY })).payDay, '2027-04-15');
  // בלוח: למנהל — 'dept'; לעובד — כלום; לכספים — 'all'
  assert.equal((await Payments.report(actor(boss), { view: 'pending', bucket: '', today: TODAY })).canMove, 'dept');
  assert.equal((await Payments.report(actor(worker), { view: 'pending', bucket: '', today: TODAY })).canMove, '');
  assert.equal((await Payments.report(actor(admin), { view: 'pending', bucket: '', today: TODAY })).canMove, 'all');
  // חזרה למועד המקורי — מותר
  assert.equal((await Payments.movePayDay(actor(boss), ref, '', { today: TODAY })).payDay, '2027-02-15');
  // הכספים קבעו מועד — המנהל לא נוגע בו (לא מקדים, לא דוחה, לא מחזיר)
  await Payments.movePayDay(actor(admin), ref, '2027-03-15', { today: TODAY });
  await assert.rejects(Payments.movePayDay(actor(boss), ref, '2027-01-15', { today: TODAY }), /מחלקת הכספים/);
  await assert.rejects(Payments.movePayDay(actor(boss), ref, '2027-05-15', { today: TODAY }), /מחלקת הכספים/);
  await assert.rejects(Payments.movePayDay(actor(boss), ref, '', { today: TODAY }), /מחלקת הכספים/);
  await Payments.movePayDay(actor(admin), ref, '', { today: TODAY });
  // הכספים סגרו את הרשימה ל-15 — המנהל כבר לא מזיז, והכפתור נעלם
  await Payments.closeRun(actor(admin), { today: TODAY });
  await assert.rejects(Payments.movePayDay(actor(boss), ref, '2027-03-15', { today: TODAY }), /נסגרה/);
  assert.equal((await Payments.report(actor(boss), { view: 'pending', bucket: '', today: TODAY })).canMove, '');
  // הכספים — עדיין כן
  assert.equal((await Payments.movePayDay(actor(admin), ref, '2027-03-15', { today: TODAY })).payDay, '2027-03-15');
});

test('🙋 מנהל מחלקה מרשה לעובד במחלקה להזיז תשלומים: רואה ומזיז את כל המחלקה, באותם כללים; ביטול, ועובד שעבר מחלקה — בלי הרשאה', async (t) => {
  reset();
  Fakes.priority(t, {});
  const TODAY = '2027-01-08';
  const boss = user({ full_name: 'מנהלת מחלקה' });
  const sec = user({ full_name: 'מזכירה' });
  const mate = user({ full_name: 'עובד באותה מחלקה' });
  const stranger = user({ full_name: 'עובד ממחלקה אחרת' });
  const dep = Number(D.run("INSERT INTO departments (name, manager_user_id, status, created_at) VALUES (?, ?, 'active', ?)", `רכש-${boss.id}`, boss.id, D.nowIso()).lastInsertRowid);
  D.run('UPDATE users SET department_id = ? WHERE id IN (?, ?)', dep, sec.id, mate.id);
  item(`${CO}:receipt:S1`, { payDay: '2027-02-15', data: { owners: [sec.id] } });
  item(`${CO}:receipt:S2`, { payDay: '2027-02-15', data: { owners: [mate.id] } });
  const mine = `${CO}:receipt:S1`;
  // לפני ההרשאה — לא
  await assert.rejects(Payments.movePayDay(actor(sec), mine, '2027-03-15', { today: TODAY }), (e) => e.status === 403);
  assert.equal((await Payments.report(actor(sec), { view: 'pending', bucket: '', today: TODAY })).canMove, '');
  // רק מנהל, ורק לעובד שלו
  assert.throws(() => Payments.setMover(actor(mate), sec.id, true), (e) => e.status === 403);
  assert.throws(() => Payments.setMover(actor(boss), stranger.id, true), /לא במחלקה שלך/);
  assert.deepEqual(Payments.setMover(actor(boss), sec.id, true), { id: sec.id, on: true });
  assert.equal(D.get("SELECT doc FROM finance_audit WHERE action = 'move-grant' ORDER BY id DESC LIMIT 1")?.doc, 'on');
  // למנהלת — הרשימה ומי מסומן; לעובד — לא
  const team = Payments.movers(actor(boss)).team;
  assert.deepEqual(team.map((u) => [u.name, u.on]).sort(), [['מזכירה', true], ['עובד באותה מחלקה', false]]);
  assert.equal(Payments.movers(actor(sec)), null);
  // עכשיו — מזיזה את שלה, לשני הכיוונים
  assert.equal((await Payments.report(actor(sec), { view: 'pending', bucket: '', today: TODAY })).canMove, 'dept');
  assert.equal((await Payments.movePayDay(actor(sec), mine, '2027-01-15', { today: TODAY })).payDay, '2027-01-15');
  assert.equal((await Payments.movePayDay(actor(sec), mine, '2027-03-15', { today: TODAY })).payDay, '2027-03-15');
  // גם של עובד אחר במחלקה, ושל המנהלת — רואה ומזיזה; לא של מחלקה אחרת
  item(`${CO}:receipt:S3`, { payDay: '2027-02-15', data: { owners: [boss.id] } });
  item(`${CO}:receipt:S4`, { payDay: '2027-02-15', data: { owners: [stranger.id] } });
  Payments._reset();   // הלוח נטען מחדש מהמסד
  const seen = (await Payments.report(actor(sec), { view: 'pending', bucket: '', today: TODAY })).items.map((i) => i.docno).sort();
  assert.deepEqual(seen, ['S1', 'S2', 'S3']);
  assert.equal(Payments.hasMine(sec.id), true);
  assert.equal((await Payments.movePayDay(actor(sec), `${CO}:receipt:S2`, '2027-03-15', { today: TODAY })).payDay, '2027-03-15');
  assert.equal((await Payments.movePayDay(actor(sec), `${CO}:receipt:S3`, '2027-03-15', { today: TODAY })).payDay, '2027-03-15');
  await assert.rejects(Payments.movePayDay(actor(sec), `${CO}:receipt:S4`, '2027-03-15', { today: TODAY }), /המחלקה שלך/);
  // מועד שקבעו הכספים — לא
  await Payments.movePayDay(actor(admin), mine, '2027-04-15', { today: TODAY });
  await assert.rejects(Payments.movePayDay(actor(sec), mine, '2027-05-15', { today: TODAY }), /מחלקת הכספים/);
  await Payments.movePayDay(actor(admin), mine, '', { today: TODAY });
  // עברה מחלקה — ההרשאה כבר לא בתוקף
  D.run('UPDATE users SET department_id = NULL WHERE id = ?', sec.id);
  await assert.rejects(Payments.movePayDay(actor(sec), mine, '2027-03-15', { today: TODAY }), (e) => e.status === 403);
  D.run('UPDATE users SET department_id = ? WHERE id = ?', dep, sec.id);
  // ביטול
  Payments.setMover(actor(boss), sec.id, false);
  await assert.rejects(Payments.movePayDay(actor(sec), mine, '2027-03-15', { today: TODAY }), (e) => e.status === 403);
  // בלי ההרשאה — שוב רואה רק את שלה
  const after = (await Payments.report(actor(sec), { view: 'pending', bucket: '', today: TODAY })).items.map((i) => i.docno);
  assert.deepEqual(after, ['S1']);
  assert.deepEqual(D.getSetting(Payments.MOVERS, {}), {});
});

test('🔒 סגירת הרשימה ל-15: מה שכבר בה נשאר; כל מסמך שמגיע אחר כך (גם באיחור) — ל-15 הבא; GI על קבלה שהייתה בה, והעברה ידנית — לא נדחים', async (t) => {
  reset();
  Fakes.priority(t, {});
  const TODAY = '2027-01-08';           // ה-15 הקרוב: 15.01.27
  const NOW = '2027-01-08T10:00:00.000Z';
  item(`${CO}:receipt:GR1`, { payDay: '2027-01-15' });
  item(`${CO}:partial:PC1`, { payDay: '2026-12-15' });          // באיחור — גם הוא ברשימה
  item(`${CO}:receipt:GR9`, { payDay: '2027-02-15' });          // כבר בחודש הבא — לא ברשימה
  // בלוח מלפני הכלל "נקלט אחרי ה-15 שלו" (‎LATE_ENTRY_FROM‎) — המועד שלהם כמו שהוא
  D.run("UPDATE payment_items SET first_seen = '2026-12-01T08:00:00.000Z'");
  await assert.rejects(Payments.closeRun(actor(plain), { today: TODAY }), (e) => e.status === 403);
  const c = await Payments.closeRun(actor(admin), { today: TODAY });
  assert.deepEqual(c, { run: '2027-01-15', count: 2 });
  await assert.rejects(Payments.closeRun(actor(admin), { today: TODAY }), (e) => e.status === 409);

  const it = (type, docno, payDay, o = {}) => ({ ref: `${CO}:${type}:${docno}`, company: CO, type, docno, amount: 500, currency: 'ש"ח', payDay, invoices: [], supplier: { code: '601308', name: 'שוורץ' }, project: { code: 'P1', name: 'אלעד סנטר' }, ...o });
  const items = [
    it('receipt', 'GR1', '2027-01-15'),                         // היה ברשימה — נשאר
    it('partial', 'PC1', '2026-12-15'),                         // היה ברשימה (באיחור) — נשאר
    it('receipt', 'GR2', '2027-01-15'),                         // חדש — נדחה
    it('partial', 'PC2', '2026-11-15'),                         // חדש ובאיחור ("נקלט אחרי ה-15 שלו" ← 15.01) — נדחה גם הוא
    it('deal', 'T5', '2027-03-15'),                             // חדש, אחרי ה-15 שנסגר — לא נוגעים
    it('invoice', 'GI7', '2027-01-15', { docs: ['GR1'] }),      // חשבונית ספק על קבלה שהייתה ברשימה — נשארת
    it('receipt', 'GR3', '2027-01-15')                          // חדש, והכספים החזירו אותו ביד
  ];
  item(`${CO}:receipt:GR3`, { payDay: '2027-02-15' });
  D.run("UPDATE payment_items SET first_seen = '2026-12-01T08:00:00.000Z' WHERE docno = 'GR3'");
  await Payments.movePayDay(actor(admin), `${CO}:receipt:GR3`, '2027-01-15');
  Payments.persist(items, new Set([`${CO}:receipt`, `${CO}:partial`, `${CO}:deal`, `${CO}:invoice`]), NOW);
  const day = (docno) => items.find((i) => i.docno === docno).payDay;
  assert.equal(day('GR1'), '2027-01-15');
  assert.equal(day('PC1'), '2026-12-15');
  assert.equal(day('GR2'), '2027-02-15');
  assert.equal(items.find((i) => i.docno === 'GR2').closedRun, '2027-01-15');
  assert.equal(day('PC2'), '2027-02-15');
  assert.equal(day('T5'), '2027-03-15');
  assert.equal(day('GI7'), '2027-01-15');
  assert.equal(day('GR3'), '2027-01-15', 'העברה ידנית גוברת');
  assert.equal(D.get('SELECT pay_day FROM payment_items WHERE ref = ?', `${CO}:receipt:GR2`).pay_day, '2027-02-15', 'במסד — לבוט ולהתראות');

  // במסך: הרשימה סגורה, מי ומתי, כמה נדחו; עובד — רק שהיא סגורה
  Payments._reset();
  const rp = await Payments.report(actor(admin), { view: 'pending', bucket: '', today: TODAY });
  assert.deepEqual({ ...rp.runClose, at: '' }, { run: '2027-01-15', at: '', by: 'מנהלת חשבונות', deferred: 2 });
  assert.equal(rp.items.find((i) => i.docno === 'GR2').bucket, '2027-02-15');
  const rw = await Payments.report(actor(plain), { view: 'pending', bucket: '', today: TODAY });
  assert.deepEqual(rw.runClose, { run: '2027-01-15' });

  // פתיחה מחדש — מה שנדחה חוזר למועד המחושב
  await assert.rejects(Payments.reopenRun(actor(plain), { today: TODAY }), (e) => e.status === 403);
  const o = await Payments.reopenRun(actor(admin), { today: TODAY });
  assert.deepEqual(o, { run: '2027-01-15', back: 2 });
  assert.equal(D.get('SELECT pay_day FROM payment_items WHERE ref = ?', `${CO}:receipt:GR2`).pay_day, '2027-01-15');
  assert.equal(JSON.parse(D.get('SELECT data FROM payment_items WHERE ref = ?', `${CO}:partial:PC2`).data).closedRun, undefined);
  await assert.rejects(Payments.reopenRun(actor(admin), { today: TODAY }), (e) => e.status === 409);
  // ביומן הפעולות הכספיות
  const log = D.all("SELECT action, doc FROM finance_audit WHERE action IN ('close-run', 'reopen-run') ORDER BY id");
  assert.deepEqual(log.slice(-2).map((x) => ({ ...x })), [{ action: 'close-run', doc: '2027-01-15' }, { action: 'reopen-run', doc: '2027-01-15' }]);
});

test('🔒 הסגירה חלה רק על אותו 15 — אחריו נגמרת לבד', async (t) => {
  reset();
  Fakes.priority(t, {});
  item(`${CO}:receipt:GR1`, { payDay: '2027-01-15' });
  await Payments.closeRun(actor(admin), { today: '2027-01-08' });
  const it = { ref: `${CO}:receipt:GR2`, company: CO, type: 'receipt', docno: 'GR2', amount: 1, currency: 'ש"ח', payDay: '2027-01-15', invoices: [], supplier: { code: 'S' }, project: {} };
  Payments.persist([it], new Set(), '2027-01-15T08:00:00.000Z');
  assert.equal(it.payDay, '2027-02-15', 'ב-15 עצמו — עוד סגורה');
  const { closedRun, deferredFrom, ...fresh } = it;
  const late = { ...fresh, ref: `${CO}:receipt:GR3`, docno: 'GR3', payDay: '2027-01-15' };
  Payments.persist([late], new Set(), '2027-01-16T08:00:00.000Z');
  assert.equal(late.payDay, '2027-02-15', 'נקלט אחרי ה-15 שלו — לפי הכלל ההוא');
  assert.equal(late.closedRun, undefined, 'אחרי ה-15 — לא בגלל הסגירה');
  assert.equal(Payments.closeInfo('2027-01-16'), null);
});

test('report — "סגירת חשבוניות" רק לכספים, בלי כפילות עם "ממתין לתשלום"; אחרים — התצוגה הרגילה', async (t) => {
  reset();
  item(`${CO}:receipt:GR1`, { paidHow: 'board', paidAt: '2026-11-15' });
  Fakes.priority(t, {});
  const a = await Payments.report(actor(admin), { view: 'closing', today: '2026-12-03' });
  assert.equal(a.view, 'closing');
  assert.deepEqual(a.items.map((i) => i.docno), ['GR1']);
  assert.equal(a.viewCounts.closing, 1);
  assert.equal(a.closing.enabled, false);
  assert.equal(a.toInvoice?.closing, undefined, 'אין פאנל "הצעות סגירה"');
  const pend = await Payments.report(actor(admin), { view: 'pending', bucket: '', today: '2026-12-03' });
  assert.equal(pend.items.some((i) => i.docno === 'GR1'), false, 'לכספים — רק בסגירת חשבוניות');
  const p = await Payments.report(actor(plain), { view: 'closing', today: '2026-12-03' });
  assert.equal(p.view, 'pending', 'ברירת המחדל — "ממתין לתשלום" לכולם (17.12.26; "הכל" — רק החיפוש)');
  assert.equal('closing' in p.viewCounts, false);
});

test('הגדרות — תזכורות לספקים: כבוי כברירת מחדל; הפעלה בלי כתובת אינבויס — לא; ערכים מחוץ לטווח — מתוקנים', () => {
  boot();
  assert.equal(Settings.DEFAULTS.invoiceNag.enabled, false);
  assert.throws(() => Settings.save({ defaults: { invoiceNag: { enabled: true, mailbox: '' } } }), /כתובת האינבויס/);
  assert.throws(() => Settings.save({ defaults: { invoiceNag: { mailbox: 'לא כתובת' } } }), /לא תקינה/);
  const s = Settings.save({ defaults: { invoiceNag: { enabled: true, mailbox: 'Invoice@Example.co.il', day: 40, everyDays: 0, maxTimes: 5 } } });
  assert.deepEqual(s.defaults.invoiceNag, { enabled: true, mailbox: 'invoice@example.co.il', senderUserId: null, day: 28, everyDays: 2, maxTimes: 5 });
  Settings.save({ defaults: { invoiceNag: { enabled: false } } });
});

test('💡 הצעות סגירה (06.12.26): תשלום באותו סכום (‎guess‎) — הצעה ב"סגירת חשבוניות" וגם "שולם" בלוח (לא ב"טרם שולם"); "שולם" מאשר — נשאר בסגירה, כבר לא הצעה', async (t) => {
  reset();
  item(`${CO}:receipt:GR20`, { paidHow: 'guess', paidAt: '2026-03-10', paymentRef: 'CH26000020', info: { kind: 'CH', ambiguous: false } });
  item(`${CO}:receipt:GR21`, { paidHow: 'guess', paidAt: '2026-03-11', paymentRef: 'BT26000021', info: { ambiguous: true }, data: { linkedInvoice: 'GI5' } });  // מקושר לחשבונית — לא
  item(`${CO}:receipt:GR22`, { payDay: '2026-11-15' });                                                                      // טרם שולם (המועד עבר)
  item(`${CO}:receipt:GR23`);                                                                                                  // מועד עתידי — לא ב"טרם שולם"
  Fakes.priority(t, {});
  const c = await Payments.report(actor(admin), { view: 'closing', today: '2026-12-03' });
  assert.deepEqual(c.items.map((i) => [i.docno, i.proposal, i.payKind]), [['GR20', true, 'CH']]);
  const pend = await Payments.report(actor(admin), { view: 'pending', bucket: 'unpaid', today: '2026-12-03' });
  assert.deepEqual(pend.items.map((i) => i.docno), ['GR22'], '"טרם שולם" — רק מה שלא נמצא לו תשלום');
  assert.equal(pend.byBucket.unpaid.count, 1);
  await Payments.confirmPaid(actor(admin), `${CO}:receipt:GR20`);
  const after = await Payments.report(actor(admin), { view: 'closing', today: '2026-12-03' });
  assert.deepEqual(after.items.map((i) => [i.docno, Boolean(i.proposal), i.paymentRef, i.paidAt]), [['GR20', false, 'CH26000020', '2026-03-10']]);
  assert.equal(C.proposalRows().length, 0);
});

test('סגירת חשבוניות — הקישור לחשבונית מהמייל כולל את השורה, והקובץ נפתח גם לשורה ששולמה ("שולם" ביד); ספק אחר — לא', async (t) => {
  reset();
  const ToInvoice = require('../../../server/priority/to-invoice');
  const MI = require('../../../server/priority/mail-invoices');
  D.run('INSERT OR REPLACE INTO priority_suppliers (company, supname, des, vat, sup, updated_at) VALUES (?,?,?,?,?,?)', CO, '601308', 'שוורץ', '510242670', 1, D.nowIso());
  item(`${CO}:receipt:GR1`, { stage: 'paid', paidHow: 'manual', paidAt: '2026-12-15', amount: 1180 });
  item(`${CO}:receipt:GR2`, { paidHow: 'board', paidAt: '2026-12-15', amount: 500, sup: '777' });
  mail({ vat: '51-024267-0', number: '7001', total: 1180, date: '2026-12-20' });
  const hit = C.rows(null, '2026-12-27').find((x) => x.docno === 'GR1').mailInvoice;
  assert.equal(hit.file, `/api/priority/payments/mail-invoice/${hit.id}/file?ref=${encodeURIComponent(`${CO}:receipt:GR1`)}`);
  t.mock.method(MI, 'file', async (id) => ({ id, buf: Buffer.from('x'), name: 'inv.pdf' }));
  assert.equal((await ToInvoice.mailFile(actor(admin), `${CO}:receipt:GR1`, hit.id)).id, hit.id);
  assert.equal(await ToInvoice.mailFile(actor(admin), `${CO}:receipt:GR2`, hit.id), null, 'שורה של ספק אחר — לא מגישים');
  await assert.rejects(() => ToInvoice.mailFile(actor(plain), `${CO}:receipt:GR1`, hit.id), (e) => e.status === 403);
});
