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

test('options — הסכום, אחוז הניכוי וחשבון הספק מהכרטיס, חשבונות הבנק שלנו (האחרון שנבחר ראשון); רק לכספים', async (t) => {
  D.run('DELETE FROM payment_items');
  D.setSetting(ToPayment.MAP, {});
  row('raba:receipt:GR1');
  D.setSetting(SupplierCards.KEY, { 'raba:601308': { wtax: 6, banks: [{ bank: '11', bankName: 'דיסקונט', branch: '58', account: '133584', main: true }], at: D.nowIso() } });
  Fakes.priority(t, { paymentBanks: async () => [{ cashname: '924332039', des: 'לאומי 24332039 שוטף', n: 3 }, { cashname: '91012742', des: 'הבינלאומי 12742', n: 1 }] });
  D.setUserPref(admin.id, ToPayment.PREF, { raba: { bt: '91012742' } });
  await assert.rejects(() => L.options(actor(plain), 'raba:receipt:GR1'), (e) => e.status === 403);
  const o = await L.options(actor(admin), 'raba:receipt:GR1');
  assert.equal(o.approved, 20000);
  assert.equal(o.pct, 6);
  assert.deepEqual([o.supplierBank.bank, o.supplierBank.branch, o.supplierBank.account], ['11', '58', '133584']);
  assert.equal(o.banks.cashname, '91012742');
  assert.equal(o.details, 'העברה לשוורץ אדריכלים');
});

test('build — PDF של עמוד אחד; סכום חסר / אחוז לא תקין — 400', async () => {
  D.run('DELETE FROM payment_items');
  row('raba:receipt:GR1');
  await assert.rejects(() => L.build(actor(admin), { ref: 'raba:receipt:GR1', approved: 0 }), (e) => e.status === 400);
  await assert.rejects(() => L.build(actor(admin), { ref: 'raba:receipt:GR1', approved: 100, pct: 150 }), (e) => e.status === 400);
  await assert.rejects(() => L.build(actor(admin), { ref: 'raba:receipt:GR9', approved: 100 }), (e) => e.status === 404);
  const r = await L.build(actor(admin), { ref: 'raba:receipt:GR1', approved: 20000, pct: 6, cashname: '91012742', cashdes: 'הבינלאומי 12742', date: '2026-12-15',
    supplierBank: { bank: '11', branch: '58', account: '133584' } });
  assert.deepEqual([r.wtax, r.net], [1200, 18800]);
  const doc = await K.L().PDFDocument.load(r.buf);
  assert.equal(doc.getPageCount(), 1);
  assert.match(r.fileName, /15\.12\.2026/);
  if (process.env.LETTER_OUT) require('node:fs').writeFileSync(process.env.LETTER_OUT, r.buf);
});
