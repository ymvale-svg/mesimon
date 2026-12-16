'use strict';
/**
 * 🔤 גופן המסמכים — דוד (16.12.26: "בכל המסמכים שיוצאים מהמערכת, תשתמש בפונט דוד המצורף"). בשני מחוללי ה-PDF: ‎Pdf‎ (הזמנה,
 * קבלה) ו-‎PdfKit‎ (הוראת העברה, החבילה, מילוי טפסים, חותמת הקבלה). לדוד המצורף אין מודגש — מודגש מלאכותי (קו מתאר), עד
 * שמניחים ‎David-Bold.ttf‎.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const zlib = require('node:zlib');
const { Pdf, docFonts } = require('../../../server/core/pdf');
const K = require('../../../server/core/pdf-kit');

const streams = (buf) => {
  const s = buf.toString('latin1');
  const out = [];
  const re = /\/FlateDecode \/Length (\d+) >>\nstream\n/g;
  let m;
  while ((m = re.exec(s))) { try { out.push(zlib.inflateSync(buf.subarray(m.index + m[0].length, m.index + m[0].length + Number(m[1]))).toString('latin1')); } catch { /* */ } }
  return out.join('\n');
};

test('docFonts — דוד; בלי קובץ מודגש — מודגש מלאכותי; יש ‎David-Bold.ttf‎ — הוא', (t) => {
  assert.deepEqual(docFonts(), { regular: { file: 'David-Regular.ttf' }, bold: { file: 'David-Regular.ttf', fake: true } });
  const real = fs.existsSync;
  t.mock.method(fs, 'existsSync', (p) => (String(p).endsWith('David-Bold.ttf') ? true : real(p)));
  assert.deepEqual(docFonts().bold, { file: 'David-Bold.ttf' });
});

test('Pdf — הגופן המוטמע הוא דוד; מודגש — קו מתאר (‎2 Tr‎) בתוך ‎q … Q‎, רגיל — בלי', () => {
  const pdf = new Pdf();
  pdf.text('שלום', 500, 100);
  pdf.text('מודגש', 500, 130, { font: 'bold' });
  const buf = pdf.toBuffer({ title: 'בדיקה' });
  const s = buf.toString('latin1');
  assert.match(s, /\/BaseFont \/MSMR\+David-Regular/);
  assert.doesNotMatch(s, /Liberation/);
  const ops = streams(buf).split('\n').filter((l) => l.includes(' Tj '));
  assert.equal(ops.length, 2);
  assert.doesNotMatch(ops[0], /Tr/, 'רגיל — בלי קו מתאר');
  assert.match(ops[1], /^q .* RG [\d.]+ w 2 Tr BT .* ET Q$/, 'מודגש — מתאר, ומוחזר אחריו');
});

test('PdfKit.fonts — דוד; המודגש מסומן ‎fakeBold‎ ונכתב עם מתאר', async () => {
  const { PDFDocument } = K.L();
  const doc = await PDFDocument.create();
  const f = await K.fonts(doc);
  assert.match(f.regular.name, /David/);
  assert.equal(f.bold.fakeBold, true);
  assert.ok(!f.regular.fakeBold);
  const page = doc.addPage();
  const ops = [];
  const push = page.pushOperators.bind(page);
  page.pushOperators = (...o) => { ops.push(...o.map(String)); return push(...o); };
  K.text(page, 'מודגש 12', { x: 500, y: 700, size: 14, font: f.bold });
  K.text(page, 'רגיל', { x: 500, y: 650, size: 14, font: f.regular });
  const text = ops.join('\n');
  assert.equal((text.match(/2 Tr/g) ?? []).length, 2, 'שני הקטעים המודגשים (עברית ומספר) — עם מתאר');
});

test('הוראת העברה — בגופן המסמכים (דוד)', async () => {
  const L = require('../../../server/priority/transfer-letter');
  const doc = await K.L().PDFDocument.create();
  const f = await L.letterFonts(doc);
  assert.match(f.regular.name, /^David/);
  assert.equal(f.bold.fakeBold, true);
});
