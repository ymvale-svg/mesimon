'use strict';
/**
 * 📦 ייצוא עם נספחים (‎server/priority/transfer-package.js‎, 07.12.26): מהלוח לפי הסינון — PDF: הטבלה (עמודות האקסל), ולכל שורה
 * דף חוצץ "העברה מספר N" ואחריו כל הסריקות מפריוריטי (המסמך, החשבוניות שלו, התשלום). PDF — כל הדפים, תמונה — דף, אחר — רק ברשימה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const K = require('../../../server/core').PdfKit;
const Payments = require('../../../server/priority/payments');
const ToPayment = require('../../../server/priority/to-payment');
const P = require('../../../server/priority/transfer-package');

boot();
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const admin = user({ full_name: 'מנהלת החשבונות', role: 'admin' });
const plain = user({ full_name: 'עובד בלי לוח' });

const item = (ref, o = {}) => {
  const [company, type, docno] = ref.split(':');
  return { ref, company, type, docno, supplier: { code: o.sup ?? '601308', name: o.supName ?? 'שוורץ אדריכלים' }, project: { name: 'הפסגה' }, amount: 1180, beforeVat: 1000,
    currency: 'ש"ח', payDay: '2026-12-15', date: '2026-11-01', invoices: o.invoices ?? [], paymentRef: o.paymentRef ?? '', paidAt: o.paidAt ?? '', initiatorName: 'רביב' };
};
async function pdfOf(pages) {
  const doc = await K.L().PDFDocument.create();
  for (let i = 0; i < pages; i += 1) doc.addPage([300, 300]);
  return Buffer.from(await doc.save());
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('sourcesOf — המסמך ← החשבוניות שלו ← התשלום שנפתח מהלוח / שנמצא ששולם בו; בלי כפילויות', () => {
  const made = { 'raba:receipt:GR1': { kind: 'bt', ivnum: 'T12' } };
  assert.deepEqual(P.sourcesOf(item('raba:receipt:GR1', { invoices: ['GI7', 'GI7'], paymentRef: 'BT26000085, CH9' }), made).map((s) => `${s.kind}:${s.docno}`),
    ['receipt:GR1', 'invoice:GI7', 'bt:T12', 'bt:BT26000085', 'ch:CH9']);
  assert.deepEqual(P.sourcesOf(item('raba:invoice:GI57'), {}).map((s) => `${s.kind}:${s.docno}`), ['invoice:GI57']);
});

test('build — מהלוח לפי הסינון: טבלה, חוצץ לכל שורה ואחריו הסריקות; קובץ שלא נפתח / סוג אחר — רק ברשימה; רק לכספים', async (t) => {
  D.setSetting(ToPayment.MAP, {});
  const two = await pdfOf(2);
  const one = await pdfOf(1);
  let filters = null;
  t.mock.method(Payments, 'report', async (a, f) => { filters = f; return { items: [item('raba:receipt:GR1', { invoices: ['GI7'] }), item('raba:receipt:GR2', { sup: '700', supName: 'ספק ב', paymentRef: 'BT26000085' })] }; });
  const asked = [];
  Fakes.priority(t, {
    docFiles: async (c, kind, no) => {
      asked.push(`${kind}:${no}`);
      if (no === 'GR1') return [{ num: 1, des: 'תעודת משלוח', suffix: 'pdf', data: two }, { num: 2, des: 'צילום', suffix: 'png', data: PNG }, { num: 3, des: 'גיליון', suffix: 'xlsx', data: Buffer.from('PK..') }];
      if (no === 'GI7') return [{ num: 1, des: 'חשבונית', suffix: 'pdf', data: one }];
      if (no === 'GR2') return [{ num: 1, des: 'פגום', suffix: 'pdf', data: Buffer.from('%PDF-broken') }];
      if (no === 'BT26000085') throw new Error('timeout');
      return [];
    }
  });
  await assert.rejects(() => P.build(actor(plain), {}), (e) => e.status === 403);
  const r = await P.build(actor(admin), { bucket: '2026-12-15', company: 'raba' });
  assert.equal(filters.bucket, '2026-12-15');
  assert.equal(r.count, 2);
  assert.deepEqual(asked.sort(), ['bt:BT26000085', 'invoice:GI7', 'receipt:GR1', 'receipt:GR2']);
  assert.equal(r.files, 3, 'שני דפי PDF + תמונה + חשבונית');
  assert.equal(r.skipped, 3, 'אקסל, PDF פגום, והתשלום שלא נקרא');
  assert.match(r.fileName, /15\.12\.2026 — רבץ רכסים — עם נספחים/);
  const doc = await K.L().PDFDocument.load(r.buf);
  assert.equal(doc.getPageCount(), 7, 'טבלה + חוצץ + 2 + 1 + 1 + חוצץ');
  const [w, h] = [doc.getPages()[0].getSize().width, doc.getPages()[0].getSize().height];
  assert.ok(w > h, 'הטבלה — לרוחב');
  if (process.env.PKG_OUT) require('node:fs').writeFileSync(process.env.PKG_OUT, r.buf);
});

test('build — אין שורות — 404', async (t) => {
  t.mock.method(Payments, 'report', async () => ({ items: [] }));
  await assert.rejects(() => P.build(actor(admin), {}), (e) => e.status === 404);
});

test('_sniff — לפי התוכן ולא לפי הסיומת', () => {
  assert.equal(P._sniff(Buffer.from('%PDF-1.7')), 'pdf');
  assert.equal(P._sniff(PNG), 'png');
  assert.equal(P._sniff(Buffer.from([0xff, 0xd8, 0xff])), 'jpg');
  assert.equal(P._sniff(Buffer.from('PK')), '');
});
