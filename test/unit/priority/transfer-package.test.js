'use strict';
/**
 * 📦 חבילת העברות לבנק המלווה (‎server/priority/transfer-package.js‎, 07.12.26): לחברה ולמועד — PDF אחד: דף ריכוז, ולכל העברה דף
 * חוצץ ואחריו כל הנספחים מפריוריטי (המסמך, החשבוניות שלו, התשלום). PDF — כל הדפים, תמונה — דף, סוג אחר — רק ברשימה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const K = require('../../../server/core').PdfKit;
const ToPayment = require('../../../server/priority/to-payment');
const SupplierCards = require('../../../server/priority/supplier-cards');
const P = require('../../../server/priority/transfer-package');

boot();
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const admin = user({ full_name: 'מנהלת החשבונות', role: 'admin' });
const plain = user({ full_name: 'עובד בלי לוח' });

function item(ref, o = {}) {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, supplier: { code: o.sup ?? '601308', name: o.supName ?? 'שוורץ אדריכלים' }, amount: o.amount ?? 1180, beforeVat: 1000, currency: 'ש"ח' };
  D.run(`INSERT OR REPLACE INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, invoices, data, first_seen, last_seen, stage_at)
    VALUES (?,1,?,?,?,'open',?,?,?,?,?,?,?)`, ref, company, type, docno, data.amount, o.day ?? '2026-12-15', JSON.stringify(o.invoices ?? []), JSON.stringify(data), D.nowIso(), D.nowIso(), D.nowIso());
}
const pay = (o = {}) => ({ company: 'raba', kind: 'bt', iv: 45, ivnum: 'T12', amount: 1180, wtax: 300, net: 880, cashname: '91012742', at: '2026-12-06T08:00:00Z', by: admin.id, final: false, ...o });
function reset() {
  D.run('DELETE FROM payment_items');
  D.setSetting(ToPayment.MAP, {});
  D.setSetting(SupplierCards.KEY, {});
}
async function pdfOf(pages) {
  const doc = await K.L().PDFDocument.create();
  for (let i = 0; i < pages; i += 1) doc.addPage([300, 300]);
  return Buffer.from(await doc.save());
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('options — לכל חברה ומועד, כמה העברות (גם שנסגרו); רק לכספים / מנהל', () => {
  reset();
  item('raba:receipt:GR1');
  item('raba:receipt:GR2', { sup: '700' });
  item('raba:partial:PC3', { day: '2027-01-15' });
  item('elad1:receipt:GR9');
  D.setSetting(ToPayment.MAP, {
    'raba:receipt:GR1': pay(), 'raba:receipt:GR2': pay({ iv: 46, ivnum: 'BT26000085', final: true }),
    'raba:partial:PC3': pay({ iv: 47 }), 'elad1:receipt:GR9': pay({ company: 'elad1', iv: 9 })
  });
  assert.throws(() => P.options(actor(plain)), (e) => e.status === 403);
  assert.deepEqual(P.options(actor(admin)).map((o) => [o.company, o.day, o.count]), [['elad1', '2026-12-15', 1], ['raba', '2026-12-15', 2], ['raba', '2027-01-15', 1]]);
});

test('build — ריכוז, חוצץ לכל העברה ואחריו הנספחים: המסמך, החשבונית שלו, התשלום; קובץ שלא נפתח / סוג אחר — רק ברשימה', async (t) => {
  reset();
  item('raba:receipt:GR1', { invoices: ['GI7'] });
  item('raba:receipt:GR2', { sup: '700', supName: 'ספק ב' });
  item('raba:receipt:GR3', { day: '2027-01-15' });   // מועד אחר — לא בחבילה
  D.setSetting(ToPayment.MAP, {
    'raba:receipt:GR1': pay(), 'raba:receipt:GR2': pay({ iv: 46, ivnum: 'BT26000085', final: true, paidAt: '2026-12-07' }), 'raba:receipt:GR3': pay({ iv: 48 })
  });
  const two = await pdfOf(2);
  const one = await pdfOf(1);
  const asked = [];
  Fakes.priority(t, {
    docFiles: async (c, kind, no) => {
      asked.push(`${c}:${kind}:${no}`);
      if (no === 'GR1') return [{ num: 1, des: 'תעודת משלוח', suffix: 'pdf', data: two }, { num: 2, des: 'צילום', suffix: 'png', data: PNG }, { num: 3, des: 'גיליון', suffix: 'xlsx', data: Buffer.from('PK..') }];
      if (no === 'GI7') return [{ num: 1, des: 'חשבונית', suffix: 'pdf', data: one }];
      if (no === 'GR2') return [{ num: 1, des: 'פגום', suffix: 'pdf', data: Buffer.from('%PDF-broken') }];
      if (no === 'BT26000085') throw new Error('timeout');
      return [];
    },
    paymentDraft: async (c, kind, iv) => ({ IVNUM: iv === 45 ? 'T12' : 'BT26000085', final: iv !== 45, amount: 1180, wtax: 70.8, net: 1109.2, cashname: '924332039', cashdes: 'לאומי 24332039 שוטף', bank: { code: '12', branch: '736', account: '595558' } })
  });
  await assert.rejects(() => P.build(actor(plain), { company: 'raba', day: '2026-12-15' }), (e) => e.status === 403);
  await assert.rejects(() => P.build(actor(admin), { company: 'raba', day: '2026-11-15' }), (e) => e.status === 404);
  await assert.rejects(() => P.build(actor(admin), { company: 'raba', day: 'x' }), (e) => e.status === 400);
  const r = await P.build(actor(admin), { company: 'raba', day: '2026-12-15' });
  assert.equal(r.count, 2);
  assert.deepEqual(asked.sort(), ['raba:bt:BT26000085', 'raba:bt:T12', 'raba:invoice:GI7', 'raba:receipt:GR1', 'raba:receipt:GR2'].sort());
  assert.equal(r.files, 3, 'שני דפי PDF + תמונה + חשבונית');
  assert.equal(r.skipped, 3, 'אקסל, PDF פגום, ונספחי התשלום שלא נקראו');
  assert.match(r.fileName, /15\.12\.2026/);
  const doc = await K.L().PDFDocument.load(r.buf);
  // ריכוז (1) + חוצץ (1) + 2 + 1 + 1 + חוצץ (1)
  assert.equal(doc.getPageCount(), 7);
  assert.equal(doc.getPages()[0].getSize().width > doc.getPages()[0].getSize().height, true, 'הריכוז — לרוחב');
});

test('_sniff — לפי התוכן ולא לפי הסיומת', () => {
  assert.equal(P._sniff(Buffer.from('%PDF-1.7')), 'pdf');
  assert.equal(P._sniff(PNG), 'png');
  assert.equal(P._sniff(Buffer.from([0xff, 0xd8, 0xff])), 'jpg');
  assert.equal(P._sniff(Buffer.from('PK')), '');
});

test('inWords — הסכום במילים כמו במכתב לבנק', () => {
  assert.equal(P.inWords(18800), 'שמונה עשר אלף ושמונה מאות ש"ח');
  assert.equal(P.inWords(20000), 'עשרים אלף ש"ח');
  assert.equal(P.inWords(1200), 'אלף ומאתיים ש"ח');
  assert.equal(P.inWords(123), 'מאה עשרים ושלוש ש"ח');
  assert.equal(P.inWords(3015), 'שלושת אלפים וחמש עשרה ש"ח');
  assert.equal(P.inWords(21000.45), 'עשרים ואחד אלף ש"ח ו-45 אג\'');
  assert.equal(P.inWords(1250000), 'מיליון ומאתיים וחמישים אלף ש"ח');
});

test('_ourAccount — החשבון שלנו מתוך CASHDES', () => {
  assert.deepEqual(P._ourAccount('לאומי 24332039 שוטף', '924332039'), { bank: 'לאומי', account: '24332039' });
  assert.deepEqual(P._ourAccount('', '91012742'), { bank: '', account: '91012742' });
});
