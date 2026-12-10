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
  // אין חשבון בכרטיס — לא מפיקים
  D.setSetting(SupplierCards.KEY, { 'raba:601308': { wtax: 6, banks: [], at: D.nowIso() } });
  o = await L.options(actor(admin), 'raba:receipt:GR1');
  assert.match(o.blocked, /אין חשבון בנק בכרטיס הספק/);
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
  const body = { ref: 'raba:receipt:GR1', approved: 20000, pct: 6, cashname: '91012742', cashdes: 'הבינלאומי 12742', date: '2026-12-15', supplierBank: { account: '999' } };
  await assert.rejects(() => L.build(actor(admin), body), (e) => e.status === 409);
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
  assert.ok(noLogo.includes('אשל הירדן'), 'בלי לוגו — השם בראש');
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
  assert.ok(a.includes('לידי:') && a.includes('מחלקת העברות') && a.includes('IBAN:') && a.includes('IL620108000000099999999'));
  const b = await drawn(empty.d);
  assert.ok(!b.includes('לידי:') && !b.includes('IBAN:'), 'ריקים — לא במכתב');
});
