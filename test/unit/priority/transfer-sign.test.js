'use strict';
/**
 * ✍️ הוראת העברה לחתימה (‎server/priority/transfer-sign.js‎, 07.12.26): קישור לכל מורשה חתימה (וואטסאפ / מייל), כולם במקביל או הראשון
 * שחותם; בסוף — מייל "מאושרת" עם ה-PDF החתום לקבלת ההוראה ולמי ששלח, ומקבלת סחורה / חשבון חלקי / חשבונית ספק — גם לנספחים בפריוריטי.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const K = require('../../../server/core').PdfKit;
const Ports = require('../../../server/core').Ports;
const Mailer = require('../../../server/integrations').Mailer;
const SupplierCards = require('../../../server/priority/supplier-cards');
const Settings = require('../../../server/priority/priority-settings');
const S = require('../../../server/priority/transfer-sign');

boot();
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const admin = user({ full_name: 'שרית', role: 'admin', email: 'sarit@example.com' });
const ceo = user({ full_name: 'גלעד', email: 'gilad@example.com', phone: '972500000001' });
const cfo = user({ full_name: 'דנה', email: 'dana@example.com', phone: '' });
const books = user({ full_name: 'מנהלת החשבונות', email: 'books@example.com' });
const PNG = `data:image/png;base64,${'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='}`;

function row(ref) {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, supplier: { code: '601308', name: 'שוורץ אדריכלים' }, amount: 20000, project: { name: 'נשר מגורים' } };
  D.run(`INSERT OR REPLACE INTO payment_items (ref, org_id, company, type, docno, stage, amount, data, first_seen, last_seen, stage_at)
    VALUES (?,1,?,?,?,'open',?,?,?,?,?)`, ref, company, type, docno, data.amount, JSON.stringify(data), D.nowIso(), D.nowIso(), D.nowIso());
}

function setup(t, { mode = 'all', notify = books.id, signers = [[ceo.id, 'מנכ"ל'], [cfo.id, 'סמנכ"ל כספים']], reads = {} } = {}) {
  D.run('DELETE FROM payment_items');
  D.run('DELETE FROM transfer_signs');
  D.run('DELETE FROM settings WHERE key LIKE ?', 'priority_settings%');
  D.setSetting('public_url', 'https://app.example.com');
  row('raba:receipt:GR1');
  D.setSetting(SupplierCards.KEY, { 'raba:601308': { wtax: 6, banks: [{ bank: '11', branch: '58', account: '133584', main: true }], at: D.nowIso() } });
  Settings.save({ companies: Settings.companies().map((c) => (c.code === 'raba' ? { ...c, signers: signers.map(([userId, title]) => ({ userId, title })), signMode: mode, signNotify: notify } : c)) });
  const wa = [];
  const mails = [];
  t.after(Ports.provide('waBot', { sendText: async (chatId, text) => { wa.push({ chatId, text }); return 'id1'; }, log: () => {} }));
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (m) => { mails.push(m); });
  const pr = Fakes.priority(t, { syncCompanies: () => {}, configure: () => {}, ...reads }, { writes: { attachFile: async () => 7 } });
  return { wa, mails, pr };
}
const body = { ref: 'raba:receipt:GR1', approved: 20000, pct: 6, cashname: '91012742', cashdes: 'הבינלאומי 12742', date: '2026-12-15', details: 'תשלום שלב 2' };
test('הנושא לחתימה (16.12.26): עם פרטי העברה — "לחתימתך בגין …"; בלעדיהם — כמו קודם', () => {
  assert.equal(S.askSubject({ supplier: 'ש.שלמה', letter: { details: 'אלומיניום' } }), 'הוראת העברה לחתימתך בגין אלומיניום — ש.שלמה');
  assert.equal(S.askSubject({ supplier: 'ש.שלמה', letter: { details: ' ' } }), 'הוראת העברה לשם ש.שלמה — לחתימתך');
});
const tokenOf = (i) => JSON.parse(D.get('SELECT signers FROM transfer_signs ORDER BY id DESC LIMIT 1').signers)[i].token;

test('כולם — במקביל (07.12.26): קישור לכולם יחד (וואטסאפ ומייל); כל אחד חותם בזמן שלו, ורק כשכולם חתמו — מייל "<החברה> - הוראת העברה ל… מאושרת" עם PDF מאוחד, ולנספחים', async (t) => {
  const { wa, mails, pr } = setup(t);
  const st = await S.start(actor(admin), { ...body, channel: 'both' });
  assert.equal(st.status, 'pending');
  assert.deepEqual(st.signers.map((s) => s.state), ['sent', 'sent'], 'לשניהם יחד');
  assert.equal(wa.length, 1, 'לשנייה אין טלפון');
  assert.equal(wa[0].chatId, '972500000001@c.us');
  // (16.12.26) פרטי העברה — בנושא, בוואטסאפ ובמייל
  assert.match(wa[0].text, /הוראת העברה לחתימתך בגין תשלום שלב 2 — שוורץ אדריכלים/);
  assert.match(wa[0].text, /https:\/\/app\.example\.com\/sign\.html\?t=[0-9a-f]{36}/);
  assert.deepEqual(mails.map((m) => m.to).sort(), ['dana@example.com', 'gilad@example.com']);
  assert.equal(mails[0].subject, 'הוראת העברה לחתימתך בגין תשלום שלב 2 — שוורץ אדריכלים');

  // מה החותם רואה: למי, איך, כמה, למה — ושניהם יכולים לחתום כבר עכשיו
  const v = S.view(tokenOf(0));
  assert.equal(v.can, 'sign');
  assert.deepEqual([v.supplier, v.supplierBank.account, v.net, v.wtax, v.doc.type, v.doc.docno, v.doc.project, v.doc.details], ['שוורץ אדריכלים', '133584', 18800, 1200, 'קבלת סחורה', 'GR1', 'נשר מגורים', 'תשלום שלב 2']);
  assert.equal(S.view(tokenOf(1)).can, 'sign');
  await assert.rejects(() => S.sign(tokenOf(0), { image: 'data:image/png;base64,aGVsbG8=' }), (e) => e.status === 400);

  // השנייה חותמת קודם — לא נשלח כלום, ממתינים לראשון
  mails.length = 0;
  const after1 = await S.sign(tokenOf(1), { image: PNG });
  assert.equal(after1.can, 'done');
  assert.equal(after1.status, 'pending');
  assert.equal(mails.length, 0, 'עוד לא כולם חתמו');
  assert.equal(pr.wrote('attachFile').length, 0);
  await assert.rejects(() => S.sign(tokenOf(1), { image: PNG }), (e) => e.status === 409, 'פעמיים — לא');

  await S.sign(tokenOf(0), { image: PNG });
  const done = S.statusOf('raba:receipt:GR1');
  assert.equal(done.status, 'approved');
  assert.deepEqual(done.signers.map((s) => s.state), ['signed', 'signed']);
  assert.deepEqual(mails.map((m) => m.to), ['sarit@example.com', 'books@example.com'], 'מי ששלח — ראשון; ומקבלת ההוראה');
  assert.equal(mails[0].subject, 'רבץ רכסים - הוראת העברה לשוורץ אדריכלים מאושרת');
  const pdf = mails[0].attachments[0];
  assert.equal(pdf.mime, 'application/pdf');
  assert.equal((await K.L().PDFDocument.load(pdf.buf)).getPageCount(), 1);
  const att = pr.wrote('attachFile');
  assert.equal(att.length, 1);
  assert.deepEqual(att[0].args.slice(0, 3), ['raba', 'receipt', 'GR1']);
  assert.deepEqual(done.attached, { ok: true, num: 7 });
  assert.equal(S.view(tokenOf(0)).can, 'closed');
});

test('כולם — במקביל: שניים חותמים באותו רגע — שתי החתימות נשמרות, וה-PDF המאוחד יוצא פעם אחת', async (t) => {
  const { mails, pr } = setup(t, { notify: null });
  await S.start(actor(admin), body);
  mails.length = 0;
  await Promise.all([S.sign(tokenOf(0), { image: PNG }), S.sign(tokenOf(1), { image: PNG })]);
  const done = S.statusOf('raba:receipt:GR1');
  assert.equal(done.status, 'approved');
  assert.deepEqual(done.signers.map((s) => s.state), ['signed', 'signed']);
  assert.equal(mails.length, 1, 'מייל "מאושרת" אחד — למי ששלח');
  assert.equal(pr.wrote('attachFile').length, 1);
});

test('מורשה חתימה נוסף מחוץ למשימון: נשמר בהגדרות (שם + טלפון / מייל), מקבל קישור כמו כולם, ושמו מתחת לחתימה', async (t) => {
  const { wa, mails } = setup(t, { notify: null });
  Settings.save({ companies: Settings.companies().map((c) => (c.code === 'raba' ? { ...c, signers: [{ userId: ceo.id, title: 'מנכ"ל' }, { ext: true, name: 'אלכס כהן', phone: '052-1234567', email: 'Alex@Example.com', title: 'דירקטור' }] } : c)) });
  const saved = Settings.companies().find((c) => c.code === 'raba').signers[1];
  assert.deepEqual(saved, { ext: true, name: 'אלכס כהן', phone: '052-1234567', email: 'alex@example.com', title: 'דירקטור' });
  const st = await S.start(actor(admin), { ...body, channel: 'both' });
  assert.deepEqual(st.signers.map((s) => [s.name, s.title, s.state]), [['גלעד', 'מנכ"ל', 'sent'], ['אלכס כהן', 'דירקטור', 'sent']]);
  assert.deepEqual(wa.map((w) => w.chatId).sort(), ['972500000001@c.us', '972521234567@c.us'], 'הטלפון — לפורמט של וואטסאפ');
  assert.ok(mails.some((m) => m.to === 'alex@example.com' && m.toName === 'אלכס כהן'));
  assert.equal(S.view(tokenOf(1)).you.name, 'אלכס כהן');
  await S.sign(tokenOf(1), { image: PNG });
  await S.sign(tokenOf(0), { image: PNG });
  assert.equal(S.statusOf('raba:receipt:GR1').status, 'approved');
});

test('מורשה חתימה נוסף — בלי שם, בלי טלפון ומייל, או מספר לא תקין: לא נשמר', () => {
  const put = (x) => () => Settings.save({ companies: Settings.companies().map((c) => (c.code === 'raba' ? { ...c, signers: [{ ext: true, ...x }] } : c)) });
  assert.throws(put({ phone: '0521234567' }), /חסר שם/);
  assert.throws(put({ name: 'אלכס' }), /חסר טלפון \(וואטסאפ\) או מייל/);
  assert.throws(put({ name: 'אלכס', phone: '12' }), /הטלפון אינו תקין/);
  assert.throws(put({ name: 'אלכס', email: 'alex@' }), /המייל אינה תקינה/);
});

test('אחד מהם: נשלח לכולם, הראשון שחותם סוגר — והשאר "לא נדרש"', async (t) => {
  const { wa, mails } = setup(t, { mode: 'any', notify: null });
  const st = await S.start(actor(admin), { ...body, channel: 'wa' });
  assert.deepEqual(st.signers.map((s) => s.state), ['sent', 'sent']);
  assert.equal(wa.length, 1);
  assert.equal(mails.length, 1, 'וואטסאפ בלבד — ולמי שאין לו וואטסאפ, מייל');
  mails.length = 0;
  await S.sign(tokenOf(1), { image: PNG });
  const done = S.statusOf('raba:receipt:GR1');
  assert.equal(done.status, 'approved');
  assert.deepEqual(done.signers.map((s) => s.state), ['skipped', 'signed']);
  assert.deepEqual(mails.map((m) => m.to), ['sarit@example.com'], 'אין מקבלת בהגדרות — מי ששלח');
  assert.equal(S.view(tokenOf(0)), null, 'הקישור של מי שלא חתם — כבר לא בתוקף');
});

test('לא לאשר: נסגר, ומי ששלח מקבל את הסיבה; בקשה חדשה לאותה שורה מבטלת את הקודמת', async (t) => {
  const { mails } = setup(t);
  await S.start(actor(admin), body);
  const first = tokenOf(0);
  await S.start(actor(admin), body);
  assert.equal(S.view(first), null, 'הקודמת בוטלה — הקישור שלה לא בתוקף');
  assert.equal(D.get("SELECT COUNT(*) n FROM transfer_signs WHERE status = 'cancelled'").n, 1);
  mails.length = 0;
  const v = await S.reject(tokenOf(0), { reason: 'הסכום לא תואם לחשבון' });
  assert.equal(v.status, 'rejected');
  assert.match(mails[0].subject, /לא אושרה/);
  assert.match(mails[0].text, /הסכום לא תואם לחשבון/);
  assert.equal(mails[0].to, 'sarit@example.com');
  // 🔒 אבטחה (08.12.26): כמו בסוף סבב שאושר — הקישורים של שאר החותמים נסגרים (בלי פרטי הבנק ובלי ה-PDF דרכם); מי שדחה — רואה "לא אושרה"
  assert.equal(S.view(tokenOf(1)), null, 'הקישור של חותם אחר — כבר לא בתוקף');
  assert.equal(await S.pdfOf(tokenOf(1)), null, 'גם ה-PDF');
  assert.equal(S.view(tokenOf(0)).can, 'closed');
});

test('🚦 statusesOf (10.12.26) — לצבע הכפתור בשורה: נשלחה — pending (אדום), אושרה — approved (ירוק), לפי הבקשה האחרונה; שורה בלי בקשה — לא ברשימה', async (t) => {
  setup(t, { mode: 'any', notify: null });
  row('raba:receipt:GR2');
  assert.deepEqual(S.statusesOf(['raba:receipt:GR1', 'raba:receipt:GR2']), {});
  await S.start(actor(admin), { ...body, channel: 'mail' });
  assert.deepEqual(S.statusesOf(['raba:receipt:GR1', 'raba:receipt:GR2']), { 'raba:receipt:GR1': 'pending' });
  await S.sign(tokenOf(0), { image: PNG });
  assert.deepEqual(S.statusesOf(['raba:receipt:GR1']), { 'raba:receipt:GR1': 'approved' });
  // בקשה חדשה אחרי שאושרה — הקובעת היא האחרונה
  await S.start(actor(admin), { ...body, channel: 'mail' });
  assert.deepEqual(S.statusesOf(['raba:receipt:GR1']), { 'raba:receipt:GR1': 'pending' });
  assert.deepEqual(S.statusesOf([]), {});
});

test('✅ signedPdf (10.12.26) — הכפתור הירוק: ה-PDF החתום של ההוראה שאושרה; ממתינה / אין — null', async (t) => {
  setup(t, { mode: 'any', notify: null });
  assert.equal(await S.signedPdf('raba:receipt:GR1'), null);
  await S.start(actor(admin), { ...body, channel: 'mail' });
  assert.equal(await S.signedPdf('raba:receipt:GR1'), null, 'ממתינה — עוד אין חתום');
  await S.sign(tokenOf(0), { image: PNG });
  const f = await S.signedPdf('raba:receipt:GR1');
  assert.equal(f.buf.subarray(0, 4).toString(), '%PDF');
  assert.match(f.fileName, /^הוראת העברה חתומה — שוורץ אדריכלים — 15\.12\.2026\.pdf$/);
  assert.equal((await K.L().PDFDocument.load(f.buf)).getPageCount(), 1);
});

test('בלי מורשי חתימה לחברה / בלי כתובת האתר — לא שולחים; ביטול מהלוח', async (t) => {
  setup(t, { signers: [] });
  await assert.rejects(() => S.start(actor(admin), body), (e) => e.status === 409 && /מורשי חתימה/.test(e.message));
  setup(t);
  D.setSetting('public_url', '');
  await assert.rejects(() => S.start(actor(admin), body), (e) => e.status === 409 && /public_url/.test(e.message));
  D.setSetting('public_url', 'https://app.example.com');
  const st = await S.start(actor(admin), body);
  assert.equal(S.cancel(actor(admin), st.id).status, 'cancelled');
  assert.throws(() => S.cancel(actor(admin), st.id), (e) => e.status === 409);
});

test('צירוף לפריוריטי נכשל — המייל יוצא בכל זאת, והשגיאה נשמרת; חשבון עסקה — לא מצורף', async (t) => {
  const { mails } = setup(t, { mode: 'any' });
  t.mock.method(require('../../../server/integrations').Priority, 'attachFile', async () => { throw new Error('החברה אינה פתוחה לכתיבה'); });
  await S.start(actor(admin), body);
  mails.length = 0;
  await S.sign(tokenOf(0), { image: PNG });
  assert.equal(mails.length, 2);
  assert.deepEqual(S.statusOf(body.ref).attached, { ok: false, error: 'החברה אינה פתוחה לכתיבה' });
  row('raba:deal:D1');
  await S.start(actor(admin), { ...body, ref: 'raba:deal:D1' });
  await S.sign(tokenOf(0), { image: PNG });
  assert.equal(S.statusOf('raba:deal:D1').attached, null);
});

test('הגדרות: מורשה חתימה לא פעיל או כפול — נדחה', () => {
  D.run('DELETE FROM settings WHERE key LIKE ?', 'priority_settings%');
  const set = (signers, extra = {}) => Settings.save({ companies: Settings.companies().map((c) => (c.code === 'raba' ? { ...c, signers, ...extra } : c)) });
  assert.throws(() => set([{ userId: 99999, title: 'x' }]), /אינו פעיל/);
  assert.throws(() => set([{ userId: ceo.id }, { userId: ceo.id }]), /פעמיים/);
  set([{ userId: ceo.id, title: 'מנכ"ל' }, { userId: null }], { signMode: 'weird' });
  const c = Settings.companies().find((x) => x.code === 'raba');
  assert.deepEqual(c.signers, [{ userId: ceo.id, title: 'מנכ"ל' }]);
  assert.equal(c.signMode, 'all');
  assert.ok(Settings.history()[0].changes.some((x) => /raba: מורשי חתימה עודכנו/.test(x)));
});

test('✍️ החותמת — על חתימת המנכ"ל (מרגע שחתם; לא הסמנכ"ל); אין מנכ"ל — בסוף: "אחד מהם" — על החותם, "כולם" — על הראשון שחתם', () => {
  const r = (mode, status, signers) => ({ mode, status, signers: signers.map(([title, state, optional]) => ({ title, state, optional })) });
  // 10.12.26: "היא אמורה להיות על החתימה הידנית של המנכ"ל" — גם לפני שהסבב הסתיים
  assert.equal(S.stampAt(r('all', 'pending', [['מנכ"ל', 'signed'], ['סמנכ"ל כספים', 'sent']])), 0, 'המנכ"ל חתם — החותמת עליו');
  assert.equal(S.stampAt(r('all', 'pending', [['סמנכ"ל כספים', 'signed'], ['מנכ"ל', 'sent']])), -1, 'המנכ"ל עוד לא חתם');
  assert.equal(S.stampAt(r('all', 'approved', [['מנהל/ת מחלקת כספים', 'signed', true], ['דירקטור', 'signed']])), 1, 'לא על הכספים (לא חוסם/ת)');
  assert.equal(S.stampAt(r('all', 'rejected', [['מנכ"ל', 'signed'], ['סמנכ"ל כספים', 'rejected']])), -1);
  assert.equal(S.stampAt(r('all', 'approved', [['סמנכ"ל כספים', 'signed'], ['מנכ"ל', 'signed']])), 1);
  assert.equal(S.stampAt(r('all', 'approved', [['סמנכ״ל כספים', 'signed'], ['מנכ״ל', 'signed']])), 1, 'גם בגרשיים עבריים');
  assert.equal(S.stampAt(r('any', 'approved', [['מנכ"ל', 'skipped'], ['סמנכ"ל כספים', 'signed']])), 1, 'אחד מהם — על מי שחתם');
  assert.equal(S.stampAt(r('all', 'approved', [['דירקטור', 'signed'], ['סמנכ"ל כספים', 'signed']])), 0);
  // ✍️ (16.12.26) גם על חתימת היו"ר
  assert.deepEqual(S.stampsAt(r('all', 'approved', [['יו"ר', 'signed'], ['מנכ"ל', 'signed']])), [0, 1]);
  assert.deepEqual(S.stampsAt(r('all', 'approved', [['יו״ר הדירקטוריון', 'signed'], ['דירקטור', 'signed']])), [0]);
  assert.deepEqual(S.stampsAt(r('any', 'approved', [['יו"ר', 'skipped'], ['מנכ"ל', 'signed']])), [1], 'אחד מהם — רק על מי שחתם');
  assert.deepEqual(S.stampsAt(r('all', 'pending', [['יו"ר', 'signed'], ['מנכ"ל', 'sent']])), [0], 'כמו המנכ"ל — מרגע שחתם');
  assert.deepEqual(S.stampsAt(r('all', 'pending', [['יו"ר', 'sent'], ['מנכ"ל', 'sent']])), []);
  assert.equal(S.isChair('סגן יו"ר'), false);
  assert.equal(S.isChair('יושב ראש'), true);
  assert.equal(S.isChair('יועץ'), false);
  assert.equal(S.isCeo('סמנכ"ל כספים'), false);
  assert.equal(S.isCeo('מנכ"ל'), true);
  assert.equal(S.isCeo('מנהל כללי'), true);
  // 10.12.26: "סמנכ"ל כספים ומשנה למנכ"ל" — לא המנכ"ל (החותמת לא עליו)
  assert.equal(S.isCeo('סמנכ"ל כספים ומשנה למנכ"ל'), false);
  assert.equal(S.isCeo('משנה למנכ"ל'), false);
  assert.equal(S.isCeo('סגן מנכ"ל'), false);
  assert.equal(S.stampAt(r('all', 'approved', [['סמנכ"ל כספים ומשנה למנכ"ל', 'signed'], ['מנכ"ל', 'signed']])), 1);
});

test('✍️ ה-PDF החתום עם החותמת של החברה (מההגדרות) — על חתימת המנכ"ל', async (t) => {
  const { mails } = setup(t);
  const stamp = Buffer.from(PNG.split(',')[1], 'base64');
  Settings.setStamp('raba', stamp);
  t.after(() => Settings.clearStamp('raba'));
  const Letter = require('../../../server/priority/transfer-letter');
  const seen = [];
  const orig = Letter.render;
  t.mock.method(Letter, 'render', async (company, d, signers) => { seen.push(signers); return orig(company, d, signers); });
  await S.start(actor(admin), body);
  await S.sign(tokenOf(0), { image: PNG });
  await S.sign(tokenOf(1), { image: PNG });
  const last = seen[seen.length - 1];
  assert.ok(last[0].stamp?.equals(stamp), 'על המנכ"ל');
  assert.equal(last[1].stamp, null);
  assert.equal(mails.filter((m) => m.attachments?.length && /מאושרת/.test(m.subject)).length, 2);
});

// 💰 10.12.26: "לכל הוראת תשלום כזו צריכה להיות חתימה של מנהל מחלקת כספים (לא חוסמת העברה)"
let finN = 0;
function financeDept(t) {
  finN += 1;
  const fin = user({ full_name: 'רחל', email: `rachel${finN}@example.com`, phone: '' });
  const id = Number(D.run("INSERT INTO departments (name, manager_user_id, status, created_at) VALUES ('כספים', ?, 'active', ?)", fin.id, D.nowIso()).lastInsertRowid);
  t.after(() => D.run('DELETE FROM departments WHERE id = ?', id));
  return fin;
}

test('💰 מנהל/ת מחלקת הכספים — מקבל/ת קישור בכל הוראה, לא חוסם/ת: מאושרת כשמורשי החתימה חתמו, והכספים חותמים גם אחרי', async (t) => {
  const { mails } = setup(t);
  const fin = financeDept(t);
  const st = await S.start(actor(admin), body);
  assert.deepEqual(st.signers.map((s) => [s.name, s.title, s.state, s.optional]),
    [['גלעד', 'מנכ"ל', 'sent', false], ['דנה', 'סמנכ"ל כספים', 'sent', false], ['רחל', 'מנהל/ת מחלקת כספים', 'sent', true]]);
  assert.ok(mails.some((m) => m.to === fin.email), 'הקישור נשלח לכספים');
  await S.sign(tokenOf(2), { image: PNG });
  assert.equal(S.statusOf(body.ref).status, 'pending', 'הכספים לבד — לא מאשרים');
  await S.sign(tokenOf(0), { image: PNG });
  await S.sign(tokenOf(1), { image: PNG });
  assert.equal(S.statusOf(body.ref).status, 'approved');
});

test('💰 הכספים חותמים אחרי שההוראה אושרה — החתימה נכנסת ל-PDF החתום; "לא לאשר" של הכספים לא סוגר', async (t) => {
  setup(t);
  financeDept(t);
  await S.start(actor(admin), body);
  await S.sign(tokenOf(0), { image: PNG });
  await S.sign(tokenOf(1), { image: PNG });
  assert.equal(S.statusOf(body.ref).status, 'approved', 'בלי הכספים');
  assert.equal(S.view(tokenOf(2)).can, 'sign', 'הקישור של הכספים פתוח');
  const Letter = require('../../../server/priority/transfer-letter');
  const seen = [];
  const orig = Letter.render;
  t.mock.method(Letter, 'render', async (company, d, signers) => { seen.push(signers); return orig(company, d, signers); });
  await S.sign(tokenOf(2), { image: PNG });
  await S.signedPdf(body.ref);
  assert.ok(seen.at(-1)[2].sig, 'החתימה של הכספים ב-PDF');
  assert.equal(S.statusOf(body.ref).status, 'approved');
  // הוראה נוספת: הכספים דוחים — ההוראה ממשיכה
  await S.start(actor(admin), body);
  await S.reject(tokenOf(2), { reason: 'חסרה חשבונית' });
  assert.equal(S.statusOf(body.ref).status, 'pending', 'לא חוסם');
  await S.sign(tokenOf(0), { image: PNG });
  await S.sign(tokenOf(1), { image: PNG });
  assert.equal(S.statusOf(body.ref).status, 'approved');
});

test('💰 מנהל/ת הכספים שכבר מורשה חתימה — לא פעמיים', async (t) => {
  setup(t, { signers: [[ceo.id, 'מנכ"ל']] });
  const fin = financeDept(t);
  Settings.save({ companies: Settings.companies().map((c) => (c.code === 'raba' ? { ...c, signers: [{ userId: ceo.id, title: 'מנכ"ל' }, { userId: fin.id, title: 'מנהלת כספים' }] } : c)) });
  const st = await S.start(actor(admin), body);
  assert.deepEqual(st.signers.map((s) => s.name), ['גלעד', 'רחל']);
  assert.ok(st.signers.every((s) => !s.optional));
});

// 📎 10.12.26: "בשליחת הטופס לחותם יתווספו גם כנספחים כל הנספחים שיש בתעודה"
test('📎 החותם רואה (ומקבל במייל) את המכתב ואחריו את הנספחים של המסמך מפריוריטי; ה-PDF החתום הסופי — המכתב לבד', async (t) => {
  const img = Buffer.from(PNG.split(',')[1], 'base64');
  const asked = [];
  const { mails } = setup(t, { reads: { docFiles: async (company, kind, docno) => { asked.push([company, kind, docno]); return [{ num: 1, des: 'תעודת משלוח', suffix: 'png', mime: 'image/png', data: img }]; } } });
  await S.start(actor(admin), { ...body, channel: 'mail' });
  assert.deepEqual(asked, [['raba', 'receipt', 'GR1']], 'נקרא פעם אחת לכל החותמים');
  const pages = async (buf) => (await K.L().PDFDocument.load(buf)).getPageCount();
  const toSigner = mails.find((m) => m.to === 'gilad@example.com');
  assert.equal(await pages(toSigner.attachments[0].buf), 2, 'המכתב + הנספח');
  assert.equal(await pages((await S.pdfOf(tokenOf(0))).buf), 2);
  await S.sign(tokenOf(0), { image: PNG });
  await S.sign(tokenOf(1), { image: PNG });
  assert.equal(await pages((await S.signedPdf(body.ref)).buf), 1, 'החתום — בלי הנספחים (הוא עצמו נכנס לנספחים בפריוריטי)');
});

test('📎 הנספחים לא נקראו מפריוריטי — המכתב לבד, והשליחה לא נעצרת', async (t) => {
  const { mails } = setup(t, { reads: { docFiles: async () => { throw new Error('timeout'); } } });
  const st = await S.start(actor(admin), { ...body, channel: 'mail' });
  assert.deepEqual(st.signers.map((s) => s.state), ['sent', 'sent']);
  assert.equal((await K.L().PDFDocument.load(mails[0].attachments[0].buf)).getPageCount(), 1);
});
