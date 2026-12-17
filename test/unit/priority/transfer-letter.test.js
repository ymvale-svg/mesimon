'use strict';
/**
 * ✉️ "הוראת העברה" (‎server/priority/transfer-letter.js‎, 07.12.26): מכתב לבנק — הסכום המאושר, הניכוי לפי האחוז, הנטו, במילים;
 * הבנק והחשבון שלנו מ-‎CASHDES‎; חשבון הספק מהכרטיס; הלוגו והח.פ. של החברה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const K = require('../../../server/core').PdfKit;
const ToPayment = require('../../../server/priority/to-payment');
const SupplierCards = require('../../../server/priority/supplier-cards');
const L = require('../../../server/priority/transfer-letter');

boot();
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const admin = user({ full_name: 'שרית', role: 'admin' });
const plain = user({ full_name: 'עובד בלי לוח' });

test('calc — כמו בטופס: 20,000 · 6% ← ניכוי 1,200 ← להעברה 18,800', () => {
  assert.deepEqual(L.calc(20000, 6), { approved: 20000, pct: 6, wtax: 1200, net: 18800 });
  assert.deepEqual(L.calc(1180, 0), { approved: 1180, pct: 0, wtax: 0, net: 1180 });
  assert.deepEqual(L.calc(1000.5, 30), { approved: 1000.5, pct: 30, wtax: 300.15, net: 700.35 });
});

test('inWords — הסכום במילים', () => {
  assert.equal(L.inWords(18800), 'שמונה עשר אלף ושמונה מאות ש"ח');
  assert.equal(L.inWords(20000), 'עשרים אלף ש"ח');
  assert.equal(L.inWords(1200), 'אלף ומאתיים ש"ח');
  assert.equal(L.inWords(123), 'מאה עשרים ושלוש ש"ח');
  assert.equal(L.inWords(3015), 'שלושת אלפים וחמש עשרה ש"ח');
  assert.equal(L.inWords(21000.45), 'עשרים ואחד אלף ש"ח ו-45 אג\'');
  assert.equal(L.inWords(1250000), 'מיליון ומאתיים וחמישים אלף ש"ח');
});

test('ourAccount — הבנק והחשבון שלנו מתוך CASHDES', () => {
  assert.deepEqual(L.ourAccount('לאומי 24332039 שוטף', '924332039'), { bank: 'לאומי', account: '24332039' });
  assert.deepEqual(L.ourAccount('הבינלאומי 12742', '91012742'), { bank: 'הבינלאומי', account: '12742' });
  assert.deepEqual(L.ourAccount('', '91012742'), { bank: '', account: '91012742' });
});

test('companyOf — שם וח.פ. מההגדרות; הלוגו — מה שנשמר בבוט בשם החברה, ולא לוגו של חברה אחרת', () => {
  const c = L.companyOf('raba');
  assert.equal(c.name, 'רבץ רכסים');
  assert.equal(c.vat, '516941705');
  D.setSetting('notice_logos', [{ name: 'אשל הירדן', stored: 'none.png' }]);
  assert.equal(L.logoFor('רבץ רכסים'), null);
  D.setSetting('notice_logos', []);
});

function row(ref, o = {}) {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, supplier: { code: '601308', name: 'שוורץ אדריכלים' }, amount: o.amount ?? 20000 };
  D.run(`INSERT OR REPLACE INTO payment_items (ref, org_id, company, type, docno, stage, amount, data, first_seen, last_seen, stage_at)
    VALUES (?,1,?,?,?,'open',?,?,?,?,?)`, ref, company, type, docno, data.amount, JSON.stringify(data), D.nowIso(), D.nowIso(), D.nowIso());
}

test('options — הסכום, אחוז הניכוי והלחן מכרטיס הספק בלבד; הבנק שלנו — האחרון שנבחר; כמה חשבונות בלי בחירה — לשאול; רק לכספים', async (t) => {
  D.run('DELETE FROM payment_items');
  D.setSetting(ToPayment.MAP, {});
  row('raba:receipt:GR1');
  D.setSetting(SupplierCards.KEY, { 'raba:601308': { wtax: 6, banks: [{ bank: '11', bankName: 'דיסקונט', branch: '58', account: '133584', main: true }], at: D.nowIso() } });
  Fakes.priority(t, { paymentBanks: async () => [{ cashname: '924332039', des: 'לאומי 24332039 שוטף', n: 3 }, { cashname: '91012742', des: 'הבינלאומי 12742', n: 1 }] });
  D.setUserPref(admin.id, ToPayment.PREF, {});
  await assert.rejects(() => L.options(actor(plain), 'raba:receipt:GR1'), (e) => e.status === 403);
  let o = await L.options(actor(admin), 'raba:receipt:GR1');
  assert.equal(o.approved, 20000);
  assert.equal(o.pct, 6);
  assert.deepEqual([o.supplierBank.bank, o.supplierBank.branch, o.supplierBank.account], ['11', '58', '133584']);
  assert.equal(o.blocked, '');
  assert.equal(o.banks.asked, true, 'שני חשבונות, עוד לא נבחר — לשאול');
  assert.equal(o.banks.cashname, '');
  D.setUserPref(admin.id, ToPayment.PREF, { raba: { bt: '91012742' } });
  o = await L.options(actor(admin), 'raba:receipt:GR1');
  assert.equal(o.banks.cashname, '91012742');
  assert.equal(o.banks.asked, false);
  assert.equal(o.details, 'העברה לשוורץ אדריכלים');
  // אין חשבון בכרטיס — לא חוסם (16.12.26): כותבים בחלון
  D.setSetting(SupplierCards.KEY, { 'raba:601308': { wtax: 6, banks: [], at: D.nowIso() } });
  o = await L.options(actor(admin), 'raba:receipt:GR1');
  assert.match(o.missing, /אין חשבון בנק בכרטיס הספק/);
  assert.equal(o.blocked, '');
  assert.equal(o.canSaveBank, false, 'raba אינה פתוחה לכתיבה בבדיקות');
});

test('🧾 options (16.12.26) — "פרטי העברה": המק"טים של המסמך, וברירת המחדל — התיאור של הראשון; "לידי" לפי החשבון שלנו', async (t) => {
  D.run('DELETE FROM payment_items');
  row('raba:receipt:GR1');
  D.setSetting(SupplierCards.KEY, { 'raba:601308': { wtax: 0, banks: [{ bank: '11', branch: '58', account: '133584', main: true }], at: D.nowIso() } });
  D.setSetting(L.ATTN_KEY, { 'raba:91012742': 'נורית אופל', 'kanyan1:91012742': 'אחר' });
  const asked = [];
  Fakes.priority(t, {
    paymentBanks: async () => [{ cashname: '91012742', des: 'הבינלאומי 12742', n: 1 }],
    payDocParts: async (...a) => { asked.push(a); return [{ part: 'A1', des: 'אלומיניום — חלונות' }, { part: 'B2', des: 'זיגוג' }]; }
  });
  let o = await L.options(actor(admin), 'raba:receipt:GR1');
  assert.deepEqual(asked, [['raba', 'receipt', 'GR1']]);
  assert.deepEqual(o.parts.map((x) => x.part), ['A1', 'B2']);
  assert.equal(o.details, 'אלומיניום — חלונות');
  assert.deepEqual(o.attn, { 91012742: 'נורית אופל' }, 'רק של החברה');
  // המק"טים לא נקראו (תקלה) — "העברה ל<ספק>" כמו קודם
  Fakes.priority(t, { paymentBanks: async () => [], payDocParts: async () => { throw new Error('תקלה'); } });
  o = await L.options(actor(admin), 'raba:receipt:GR1');
  assert.deepEqual(o.parts, []);
  assert.equal(o.details, 'העברה לשוורץ אדריכלים');
});

test('⚡ options (10.12.26) — כרטיס שנקרא בדקות האחרונות לא נקרא שוב; ישן — נקרא; חשבונות הבנק של החברה — פעם אחת בחצי שעה; שתי הקריאות במקביל', async (t) => {
  D.run('DELETE FROM payment_items');
  row('raba:receipt:GR1');
  L._clearBanks();
  const Reports = require('../../../server/integrations').PriorityReports;
  let reads = 0;
  let banks = 0;
  let inFlight = 0;
  let both = false;
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'supplierCard', async () => {
    reads += 1; inFlight += 1; await new Promise((r) => setTimeout(r, 20)); both ||= inFlight > 1; inFlight -= 1;
    return { wtax: 5, banks: [{ bank: '12', branch: '1', account: '777', main: true }] };
  });
  Fakes.priority(t, { paymentBanks: async () => { banks += 1; inFlight += 1; await new Promise((r) => setTimeout(r, 20)); both ||= inFlight > 1; inFlight -= 1; return [{ cashname: '91012742', des: 'הבינלאומי 12742', n: 1 }]; } });
  const old = new Date(Date.now() - L.CARD_FRESH_MS - 60000).toISOString();
  D.setSetting(SupplierCards.KEY, { 'raba:601308': { wtax: 6, banks: [{ bank: '11', branch: '58', account: '133584', main: true }], at: old } });
  let o = await L.options(actor(admin), 'raba:receipt:GR1');
  assert.equal(reads, 1, 'ישן — נקרא מפריוריטי');
  assert.ok(both, 'כרטיס הספק וחשבונות הבנק — במקביל');
  assert.equal(o.supplierBank.account, '777');
  assert.equal(o.bankFrom.fresh, true);
  o = await L.options(actor(admin), 'raba:receipt:GR1');
  assert.equal(reads, 1, 'נקרא זה עתה — לא שוב');
  assert.equal(o.supplierBank.account, '777');
  assert.equal(banks, 1, 'חשבונות הבנק — מהזיכרון');
  L._clearBanks();
});

test('build — הלחן מהכרטיס (לא מהחלון); אין בכרטיס — 409; בלי בנק שלנו / סכום / אחוז לא תקין — 400; הבנק נזכר לפעם הבאה', async () => {
  D.run('DELETE FROM payment_items');
  row('raba:receipt:GR1');
  D.setUserPref(admin.id, ToPayment.PREF, {});
  D.setSetting(SupplierCards.KEY, { 'raba:601308': { wtax: 6, banks: [], at: D.nowIso() } });
  const body = { ref: 'raba:receipt:GR1', approved: 20000, pct: 6, cashname: '91012742', cashdes: 'הבינלאומי 12742', date: '2026-12-15' };
  await assert.rejects(() => L.build(actor(admin), body), (e) => e.status === 409);
  // (16.12.26) אין בכרטיס — מה שנכתב בחלון; חסרים בנק / סניף — 400
  await assert.rejects(() => L.build(actor(admin), { ...body, supplierBank: { account: '999' } }), (e) => e.status === 400);
  let p = await L.prepare(actor(admin), { ...body, supplierBank: { bank: '12', branch: '600', account: '999-114' } });
  assert.deepEqual(p.d.supplierBank, { bank: '12', bankName: '', branch: '600', account: '999114', iban: '' });
  // יש בכרטיס — הכרטיס גובר על מה שנשלח מהחלון
  body.supplierBank = { bank: '1', branch: '1', account: '1' };
  D.setSetting(SupplierCards.KEY, { 'raba:601308': { wtax: 6, banks: [{ bank: '11', branch: '58', account: '133584', main: true }], at: D.nowIso() } });
  await assert.rejects(() => L.build(actor(admin), { ...body, approved: 0 }), (e) => e.status === 400);
  await assert.rejects(() => L.build(actor(admin), { ...body, pct: 150 }), (e) => e.status === 400);
  await assert.rejects(() => L.build(actor(admin), { ...body, cashname: '' }), (e) => e.status === 400);
  await assert.rejects(() => L.build(actor(admin), { ...body, ref: 'raba:receipt:GR9' }), (e) => e.status === 404);
  const r = await L.build(actor(admin), body);
  assert.deepEqual([r.wtax, r.net], [1200, 18800]);
  const doc = await K.L().PDFDocument.load(r.buf);
  assert.equal(doc.getPageCount(), 1);
  assert.match(r.fileName, /15\.12\.2026/);
  assert.equal(D.userPrefs(admin.id)[ToPayment.PREF].raba.bt, '91012742');
  p = await L.prepare(actor(admin), body);
  assert.equal(p.d.supplierBank.account, '133584');
});

test('✏️ prepare (16.12.26) — IBAN רק כשסומן (ונבדק); "לידי" נזכר לחשבון שלנו; פרטי העברה', async () => {
  D.run('DELETE FROM payment_items');
  row('raba:receipt:GR1');
  D.setSetting(L.ATTN_KEY, {});
  D.setSetting(SupplierCards.KEY, { 'raba:601308': { wtax: 0, banks: [{ bank: '12', branch: '600', account: '999114', iban: 'IL530126000000000999114', main: true }], at: D.nowIso() } });
  const body = { ref: 'raba:receipt:GR1', approved: 100, cashname: '91012742', cashdes: 'הבינלאומי 12742', attn: ' נורית אופל ', details: 'אלומיניום — חלונות' };
  let p = await L.prepare(actor(admin), body);
  assert.equal(p.d.supplierBank.iban, '', 'ברירת המחדל — מספר החשבון לבד');
  assert.equal(p.d.attn, 'נורית אופל');
  assert.equal(p.d.details, 'אלומיניום — חלונות');
  assert.deepEqual(L.attnOf('raba'), { 91012742: 'נורית אופל' });
  p = await L.prepare(actor(admin), { ...body, useIban: true });
  assert.equal(p.d.supplierBank.iban, 'IL530126000000000999114', 'מהכרטיס');
  p = await L.prepare(actor(admin), { ...body, useIban: true, iban: 'gb82 west 1234 5698 7654 32' });
  assert.equal(p.d.supplierBank.iban, 'GB82WEST12345698765432');
  await assert.rejects(() => L.prepare(actor(admin), { ...body, useIban: true, iban: 'IL540126000000000999114' }), (e) => e.status === 400 && /IBAN/.test(e.message));
  assert.equal(L.validIban('IL530126000000000999114'), true);
  assert.equal(L.validIban('IL5301260000000009991'), false);
  // "לידי" שנמחק — נמחק גם מהזיכרון
  await L.prepare(actor(admin), { ...body, attn: '' });
  assert.deepEqual(L.attnOf('raba'), {});
});

test('✏️ saveSupplierBank (16.12.26) — לכרטיס הספק רק בחברה פתוחה לכתיבה; בנק, סניף וחשבון חובה; תקלה מפריוריטי — 502 עם ההודעה', async (t) => {
  D.run('DELETE FROM payment_items');
  row('test11:receipt:GR1', { company: 'test11' });
  const { PriorityReports: Reports, Priority } = require('../../../server/integrations');
  t.mock.method(Priority, 'allowed', () => ['test11']);
  const calls = [];
  t.mock.method(Reports, 'saveSupplierBank', async (...a) => { calls.push(a); return { added: true, updated: false }; });
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'supplierCard', async () => ({ wtax: 0, banks: [{ bank: '12', branch: '600', account: '999114', main: true }] }));
  await assert.rejects(() => L.saveSupplierBank(actor(plain), { ref: 'test11:receipt:GR1' }), (e) => e.status === 403);
  await assert.rejects(() => L.saveSupplierBank(actor(admin), { ref: 'test11:receipt:GR1', bank: '12', account: '999114' }), (e) => e.status === 400);
  const r = await L.saveSupplierBank(actor(admin), { ref: 'test11:receipt:GR1', bank: '12', branch: '600', account: '999114' });
  assert.deepEqual(calls, [['test11', '601308', { bank: '12', branch: '600', account: '999114', iban: '' }]]);
  assert.equal(r.added, true);
  assert.equal(r.supplierBank.account, '999114');
  assert.equal(SupplierCards.get('test11', '601308').banks[0].account, '999114', 'הכרטיס נקרא מחדש ונשמר');
  t.mock.method(Reports, 'saveSupplierBank', async () => { throw new Error('אינו עומד בבדיקה חוקיות'); });
  await assert.rejects(() => L.saveSupplierBank(actor(admin), { ref: 'test11:receipt:GR1', bank: '12', branch: '600', account: '999111' }), (e) => e.status === 502 && /בדיקה חוקיות/.test(e.message));
  // חברה שאינה פתוחה לכתיבה
  row('raba:receipt:GR1');
  await assert.rejects(() => L.saveSupplierBank(actor(admin), { ref: 'raba:receipt:GR1', bank: '12', branch: '600', account: '999114' }), (e) => e.status === 409);
});

test('🧾 saveSupplierBank — שינוי חשבון בנק בכרטיס הספק נרשם ביומן הפעולות הכספיות (גם כשנכשל), החשבון ממוסך', async (t) => {
  D.run('DELETE FROM payment_items');
  const from = D.get('SELECT COALESCE(MAX(id), 0) AS m FROM finance_audit').m;   // היומן לא ניתן למחיקה
  row('test11:receipt:GR1', { company: 'test11' });
  const { PriorityReports: Reports, Priority } = require('../../../server/integrations');
  t.mock.method(Priority, 'allowed', () => ['test11']);
  t.mock.method(Reports, 'saveSupplierBank', async () => ({ added: false, updated: true }));
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'supplierCard', async () => ({ wtax: 0, banks: [{ bank: '12', branch: '600', account: '999114', main: true }] }));
  const last = () => D.get('SELECT * FROM finance_audit ORDER BY id DESC LIMIT 1');
  await L.saveSupplierBank(actor(admin), { ref: 'test11:receipt:GR1', bank: '12', branch: '600', account: '999114' });
  let a = last();
  assert.equal(a.action, 'supplier-bank');
  assert.equal(a.company, 'test11');
  assert.equal(a.supplier, '601308');
  assert.equal(a.account, '…9114', 'רק 4 הספרות האחרונות');
  assert.equal(a.status, 'ok');
  assert.match(a.doc, /עודכן/);
  // ניסיון של מי שלא מורשה — נרשם כשגיאה
  await assert.rejects(() => L.saveSupplierBank(actor(plain), { ref: 'test11:receipt:GR1', bank: '12', branch: '600', account: '999115' }), (e) => e.status === 403);
  a = last();
  assert.equal(a.action, 'supplier-bank');
  assert.equal(a.status, 'error:403');
  assert.equal(a.account, '…9115');
  // תקלה מפריוריטי — נרשמת כשגיאה
  t.mock.method(Reports, 'saveSupplierBank', async () => { throw new Error('אינו עומד בבדיקה חוקיות'); });
  await assert.rejects(() => L.saveSupplierBank(actor(admin), { ref: 'test11:receipt:GR1', bank: '12', branch: '600', account: '999111' }), (e) => e.status === 502);
  a = last();
  assert.equal(a.status, 'error:502');
  assert.equal(a.supplier, '601308');
  assert.ok(!JSON.stringify(D.all('SELECT * FROM finance_audit WHERE id > ?', from)).includes('999111'), 'החשבון המלא לא נשמר ביומן');
});

test('missingBanks — ספקים בלוח בלי חשבון בנק בכרטיס (או שלא נקרא), הרבים ראשונים', () => {
  D.setSetting(SupplierCards.KEY, { 'raba:1': { banks: [{ bank: '12', branch: '1', account: '2', main: true }] }, 'raba:2': { banks: [] } });
  const it = (sup, amount) => ({ company: 'raba', supplier: { code: sup, name: `ספק ${sup}` }, amount });
  const r = L.missingBanks([it('1', 10), it('2', 100), it('3', 5), it('3', 5), { company: 'raba', supplier: {} }]);
  assert.deepEqual(r.map((x) => [x.code, x.rows, x.total, x.reason]), [['3', 2, 10, 'הכרטיס עוד לא נקרא'], ['2', 1, 100, 'אין חשבון בנק בכרטיס']]);
  assert.match(r[0].link, /FNCSUP/);
});

test('המכתב בפורמט הטופס, בגופן David: הסכומים, חשבון הספק, הכתובת בתחתית; בלי פקס ובלי "עותק למשרדנו"', async () => {
  const doc = await K.L().PDFDocument.create();
  const f = await L.letterFonts(doc);
  const d = { company: { name: 'אשל הירדן', vat: '511234567', address: 'התעשייה 51 נשר', phone: '04-8217171' },
    bank: 'הבינלאומי', ourAccount: '12742', date: '2026-12-07', ...L.calc(20000, 6), supplier: { name: 'שרית' },
    supplierBank: { bank: '11', branch: '58', account: '133584' }, kind: 'bt' };
  // שלושה סעיפים: הסכום והחשבונות, פרוט לרישום, סוג הפעולה — בלי "עותק למשרדנו" (הוסר 07.12.26), גם כשיש טלפון
  const r = await L.draw(doc, f, d);
  assert.equal(r.sections, 3);
  assert.equal(doc.getPageCount(), 1);
  const buf = await L.pdf(d);
  assert.equal(buf.subarray(0, 4).toString(), '%PDF');
  assert.match(f.regular.name, /David/);
  assert.match(f.bold.name, /David/);
  assert.equal('fax' in L.companyOf('a160226'), false);
});

test('🏷️ המכתב (16.12.26): עם לוגו — בלי השם והח.פ. מתחתיו (נראו כמו חותמת); "לידי"; IBAN רק כשיש; סעיף 4 "פרטי העברה"; בלי מורשים — מנכ"ל ויו"ר', async (t) => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const base = { company: { name: 'אשל הירדן יזום ובנין', vat: '512061185', logo: PNG, address: 'התעשייה 51 נשר', phone: '04-8217171' }, bank: 'הבינלאומי', ourAccount: '12742', date: '2026-12-16', ...L.calc(79500, 0),
    supplier: { name: 'ש.שלמה מכירת רכב' }, supplierBank: { bank: '10', branch: '800', account: '51480017' }, kind: 'bt' };
  const texts = [];
  const orig = K.text;
  t.mock.method(K, 'text', (page, str, o) => { texts.push(String(str)); return orig(page, str, o); });
  const drawn = async (d) => { texts.length = 0; const doc = await K.L().PDFDocument.create(); return { r: await L.draw(doc, await L.letterFonts(doc), d), all: texts.join('\n') }; };
  let { r, all } = await drawn(base);
  assert.equal(r.sections, 3, 'בלי פרטים — בלי סעיף 4');
  assert.doesNotMatch(all, /^ח\.פ\. 512061185$/m, 'עם לוגו — בלי הח.פ. מתחתיו');
  assert.doesNotMatch(all, /^אשל הירדן יזום ובנין$/m, 'עם לוגו — בלי השם מתחתיו');
  assert.match(all, /ע"ש אשל הירדן יזום ובנין בע"מ/, 'השם — בשורת החשבון שלנו');
  // תחתית: השם המלא והח.פ. | הכתובת (רווחים כפולים — מתכווצים לאחד)
  assert.match(all, /^אשל הירדן יזום ובנין בע"מ ח\.פ\. 512061185 \| כתובתנו: התעשייה 51 נשר טל: 04-8217171$/m);
  assert.doesNotMatch(all, /IBAN/);
  assert.doesNotMatch(all, /לידי/, 'בלי "לידי" — בלי השורה בכלל');
  assert.match(all, /^מנכ"ל$/m);
  assert.match(all, /^יו"ר$/m);
  assert.doesNotMatch(all, /סמנכ"ל/);
  ({ r, all } = await drawn({ ...base, attn: 'נורית אופל', details: 'אלומיניום — חלונות', supplierBank: { ...base.supplierBank, iban: 'IL530126000000000999114' } }));
  assert.equal(r.sections, 4);
  assert.match(all, /^פרטי העברה:$/m);
  assert.match(all, /^אלומיניום — חלונות$/m);
  assert.match(all, /^נורית אופל$/m);
  assert.match(all, /^לידי:$/m);
  assert.match(all, /^IL53 0126 0000 0000 0999 114$/m);
  ({ all } = await drawn({ ...base, company: { ...base.company, logo: null } }));
  assert.match(all, /^ח\.פ\. 512061185$/m, 'בלי לוגו — השם והח.פ. בראש');
});

test('הלוגו במכתב: מה שהועלה בהגדרות לחברה גובר על הלוגו מהבוט', () => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const Settings = require('../../../server/priority/priority-settings');
  Settings.setLogo('a160226', PNG);
  try { assert.ok(L.companyOf('a160226').logo.equals(PNG)); } finally { Settings.clearLogo('a160226'); }
});

// 10.12.26: "למה הוא שם את החותמת מתחת ללוגו? היא אמורה להיות על החתימה הידנית של המנכ"ל" · "הכין/ה" במקום "הכינה"
test('✍️ עם לוגו — בלי שם החברה וח.פ. מתחתיו (החותמת על חתימת המנכ"ל); בלי לוגו — השם בראש; "הכין/ה"; חותמת בלי תמונה — השם וח.פ. על החתימה', async (t) => {
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const base = { bank: 'הבינלאומי', ourAccount: '12742', date: '2026-12-07', ...L.calc(20000, 6), supplier: { name: 'שרית' },
    supplierBank: { bank: '11', branch: '58', account: '133584' }, kind: 'bt', preparedBy: 'ישראל' };
  const drawn = async (d) => {
    const out = [];
    const orig = K.text;
    const m = t.mock.method(K, 'text', (page, str, o) => { out.push(String(str)); return orig(page, str, o); });
    const doc = await K.L().PDFDocument.create();
    await L.draw(doc, await L.letterFonts(doc), d);
    m.mock.restore();
    return out;
  };
  const withLogo = await drawn({ ...base, company: { name: 'אשל הירדן', vat: '511234567', logo: PNG } });
  assert.ok(!withLogo.includes('אשל הירדן') && !withLogo.includes('ח.פ. 511234567'), 'לא מתחת ללוגו');
  assert.ok(withLogo.includes('הכין/ה') && !withLogo.includes('הכינה'));
  const noLogo = await drawn({ ...base, company: { name: 'אשל הירדן', vat: '511234567' } });
  assert.ok(noLogo.includes('אשל הירדן בע"מ'), 'בלי לוגו — השם המלא בראש');
  const full = await drawn({ ...base, company: { name: 'אשל הירדן', legal: 'אשל הירדן יזום ובנין בע"מ', vat: '512061185' } });
  assert.ok(full.includes('אשל הירדן יזום ובנין בע"מ'), 'השם המלא מפריוריטי — בראש');
  const stamped = await drawn({ ...base, company: { name: 'אשל הירדן', vat: '511234567', logo: PNG },
    signers: [{ title: 'מנכ"ל', name: 'גלעד', sig: PNG, stampText: { name: 'אשל הירדן', vat: '511234567' } }, { title: 'סמנכ"ל כספים' }] });
  assert.ok(stamped.includes('אשל הירדן') && stamped.includes('ח.פ. 511234567'), 'החותמת — על החתימה');
});

test('✍️ תפקיד כפול — "סמנכ"ל כספים ומשנה למנכ"ל": השני בשורה מתחת (10.12.26)', async (t) => {
  assert.deepEqual(L.titleLines('סמנכ"ל כספים ומשנה למנכ"ל'), ['סמנכ"ל כספים', 'ומשנה למנכ"ל']);
  assert.deepEqual(L.titleLines('מנכ"ל'), ['מנכ"ל']);
  assert.deepEqual(L.titleLines('מנהל/ת מחלקת כספים'), ['מנהל/ת מחלקת כספים']);
  const out = [];
  const orig = K.text;
  t.mock.method(K, 'text', (page, str, o) => { out.push(String(str)); return orig(page, str, o); });
  const doc = await K.L().PDFDocument.create();
  await L.draw(doc, await L.letterFonts(doc), { company: { name: 'אשל הירדן' }, bank: 'הבינלאומי', ourAccount: '1', date: '2026-12-10', ...L.calc(100, 0),
    supplier: { name: 'ספק' }, supplierBank: {}, kind: 'bt', signers: [{ title: 'מנכ"ל' }, { title: 'סמנכ"ל כספים ומשנה למנכ"ל' }] });
  assert.ok(out.includes('סמנכ"ל כספים') && out.includes('ומשנה למנכ"ל'));
});

// 10.12.26: "השדות 'לידי' ו-IBAN יהיו זמינים למילוי בדו-שיח; ללא מילוי הם לא יופיעו במסמך"
test('לידי ו-IBAN — מהחלון; ריקים — לא במכתב; IBAN לא תקין — 400; עם רווחים — מנוקה', async (t) => {
  D.run('DELETE FROM payment_items');
  row('raba:receipt:GR1');
  D.setSetting(SupplierCards.KEY, { 'raba:601308': { wtax: 6, banks: [{ bank: '11', branch: '58', account: '133584', main: true }], at: D.nowIso() } });
  const body = { ref: 'raba:receipt:GR1', approved: 20000, pct: 6, cashname: '91012742', cashdes: 'הבינלאומי 12742', date: '2026-12-15' };
  await assert.rejects(() => L.prepare(actor(admin), { ...body, iban: '12345' }), (e) => e.status === 400);
  const full = await L.prepare(actor(admin), { ...body, attn: 'מחלקת העברות', iban: 'il62 0108 0000 0009 9999 999' });
  assert.equal(full.d.attn, 'מחלקת העברות');
  assert.equal(full.d.supplierBank.iban, 'IL620108000000099999999');
  const empty = await L.prepare(actor(admin), body);
  assert.deepEqual([empty.d.attn, empty.d.supplierBank.iban], ['', '']);
  const drawn = async (d) => {
    const out = [];
    const orig = K.text;
    const m = t.mock.method(K, 'text', (page, str, o) => { out.push(String(str)); return orig(page, str, o); });
    const doc = await K.L().PDFDocument.create();
    await L.draw(doc, await L.letterFonts(doc), { ...d, company: { name: 'אשל' } });
    m.mock.restore();
    return out;
  };
  const a = await drawn(full.d);
  assert.ok(a.includes('לידי:') && a.includes('מחלקת העברות') && a.includes('IBAN:') && a.includes('IL62 0108 0000 0009 9999 999'), 'IBAN — בקבוצות של 4');
  const b = await drawn(empty.d);
  assert.ok(!b.includes('לידי:') && !b.includes('IBAN:'), 'ריקים — לא במכתב');
});
