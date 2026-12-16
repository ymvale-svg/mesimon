'use strict';
/**
 * 📥 מסך התשלומים (16.12.26): "עוד עמודה של תאריך קליטה בפריוריטי", "ישולם ב-" בלי "לפי תנאי התשלום…", סכום לפני מע"מ
 * ואחרי מע"מ. תאריך הקליטה — ‎UDATE‎ בקבלה / חשבון חלקי, ‎TYPEDDATE‎ בחשבון עסקה / חשבונית ספק; מסמך שכבר בלוח בלעדיו —
 * נקרא פעם אחת (‎fillEntered‎).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Fakes = require('../../fakes');
const Payments = require('../../../server/priority/payments');

test('תאריך קליטה: מהשדה של פריוריטי בכל סוג מסמך', () => {
  const gr = Payments.fromReceipt({ DOCNO: 'GR1', CURDATE: '2026-11-25T00:00:00Z', UDATE: '2026-12-16T15:02:00Z', TOTPRICE: 118, DISPRICE: 100, TRANSORDER_P_SUBFORM: [] }, 'a160226');
  assert.equal(gr.entered, '2026-12-16');
  assert.equal(gr.beforeVat, 100);
  const pc = Payments.fromPartial({ DOCNO: 'PC1', CURDATE: '2026-11-05T00:00:00Z', UDATE: '2026-12-10T09:00:00Z', TOTPRICE: 118, DISPRICE: 100 }, 'a160226');
  assert.equal(pc.entered, '2026-12-10');
  const deal = Payments.fromDeal({ IVNUM: 'PV1', IVDATE: '2026-11-26T00:00:00Z', TYPEDDATE: '2026-11-29T00:00:00Z', PAYDATE: '2026-12-09T00:00:00Z', TOTPRICE: 118, DISPRICE: 100 }, 'a160226');
  assert.equal(deal.entered, '2026-11-29');
  const gi = Payments.fromInvoice({ IVNUM: 'GI1', IVDATE: '2026-10-28T00:00:00Z', TYPEDDATE: '2026-12-07T00:00:00Z', TOTPRICE: 118, DISPRICE: 100 }, 'a160226');
  assert.equal(gi.entered, '2026-12-07');
});

test('תאריך קליטה: מסמך שכבר בלוח בלעדיו — קריאה אחת לכל חברה וסוג; תקלה לא עוצרת', async (t) => {
  const calls = [];
  Fakes.priority(t, {
    payEntered: async (c, type, docnos) => {
      calls.push([c, type, docnos]);
      if (type === 'partial') throw new Error('תקלה');
      return new Map(docnos.map((d) => [d, '2026-12-01T10:00:00Z']));
    }
  });
  t.mock.method(console, 'error', () => {});
  const items = [
    { company: 'a160226', type: 'receipt', docno: 'GR1' },
    { company: 'a160226', type: 'receipt', docno: 'GR2' },
    { company: 'a160226', type: 'receipt', docno: 'GR3', entered: '2026-11-01' },
    { company: 'a160226', type: 'partial', docno: 'PC1' }
  ];
  await Payments.fillEntered(items);
  assert.deepEqual(calls, [['a160226', 'receipt', ['GR1', 'GR2']], ['a160226', 'partial', ['PC1']]]);
  assert.deepEqual(items.map((i) => i.entered), ['2026-12-01', '2026-12-01', '2026-11-01', undefined]);
});

test('במסך: "ישולם ב-" בלי השורה מתחת, תאריך קליטה, סכום לפני מע"מ ואחרי מע"מ', () => {
  const js = fs.readFileSync(path.join(__dirname, '../../../public/priority/priority.js'), 'utf8');
  assert.ok(!js.includes('${firstCol}<div class="muted small">${PAY_DAY_HINT}</div>'), 'השורה "לפי תנאי התשלום" עדיין מתחת לכותרת');
  // תאריך הקליטה — מיד אחרי "ישולם ב-" (16.12.26)
  assert.match(js, /\$\{firstTh\}<th scope="col" title="מתי נקלט בפריוריטי">תאריך קליטה<\/th><th scope="col">סוג<\/th>/);
  assert.match(js, /\$\{first\(i\)\}<\/td>`\}\n\s*<td class="num pay-entered"/);
  assert.match(js, /<th scope="col">סכום לפני מע״מ<\/th><th scope="col">סכום אחרי מע״מ<\/th>/);
  assert.match(js, /data-label="תאריך קליטה"[^>]*>\$\{dm\(i\.entered\)\}/);
  assert.match(js, /data-label="סכום לפני מע״מ">\$\{exVatCell\(i\)\}/);
  const pr = fs.readFileSync(path.join(__dirname, '../../../server/integrations/priority.js'), 'utf8');
  assert.match(pr, /DOCNO,CURDATE,UDATE,SUPNAME/);
  assert.match(pr, /IVNUM,IVDATE,TYPEDDATE,SUPNAME/);
});

test('במסך (16.12.26): בטבלת התשלומים — הכותרת והתוכן ממורכזים (במחשב)', () => {
  const css = fs.readFileSync(path.join(__dirname, '../../../public/priority/priority.css'), 'utf8');
  assert.match(css, /@media \(min-width: 1081px\) \{\s*table\.t\.pay-t th, table\.t\.pay-t td \{ text-align: center; \}/);
});
