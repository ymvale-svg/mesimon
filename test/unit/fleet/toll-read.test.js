'use strict';
/**
 * 📄 קריאת חשבונית רכב מאקסל / CSV (בלי AI): זיהוי עמודות לפי כותרת או לפי התוכן, תאריכים, סכומים, ספק, ומע"מ.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { TollRead } = require('../../../server/fleet');

test('תאריך מתא: כל הכתיבים, ומספר סידורי של אקסל', () => {
  assert.equal(TollRead.dateOf('05/11/2026'), '2026-11-05');
  assert.equal(TollRead.dateOf('5.11.26'), '2026-11-05');
  assert.equal(TollRead.dateOf('2026-11-05 14:30'), '2026-11-05');
  assert.equal(TollRead.dateOf('45658'), '2025-01-01');
  assert.equal(TollRead.dateOf('32/13/2026'), '');
  assert.equal(TollRead.dateOf('שלום'), '');
});

test('סכום מתא: שקלים, פסיקים ומינוס', () => {
  assert.equal(TollRead.amountOf('₪1,234.50'), 1234.5);
  assert.equal(TollRead.amountOf('12.30-'), -12.3);
  assert.equal(TollRead.amountOf('(5)'), -5);
  assert.equal(TollRead.amountOf(''), null);
});

test('ספק לפי שם או כותרת', () => {
  assert.equal(TollRead.supplierOf('Pango_11-2026.xlsx'), 'פנגו');
  assert.equal(TollRead.supplierOf('חשבונית כביש 6 צפון'), 'כביש 6 צפון');
  assert.equal(TollRead.supplierOf('דרך ארץ — כביש 6'), 'כביש 6');
  assert.equal(TollRead.supplierOf('מנהרות הכרמל'), 'מנהרות הכרמל');
  assert.equal(TollRead.supplierOf('משהו אחר'), '');
});

const csv = (rows) => ({ name: 'pango.csv', mime: 'text/csv', data: Buffer.from(rows.map((r) => r.join(',')).join('\n')).toString('base64') });

test('CSV עם כותרת וסכום כולל מע"מ ← לפני מע"מ; שורת סיכום לא נספרת', async () => {
  const inv = await TollRead.read(csv([
    ['מספר רכב', 'תאריך', 'שעה', 'סכום'],
    ['12-345-67', '03/11/2026', '08:10', '11.80'],
    ['7654321', '04/11/2026', '17:00', '23.60'],
    ['סה"כ', '', '', '35.40']
  ]));
  assert.equal(inv.supplier, 'פנגו');
  assert.equal(inv.source, 'sheet');
  assert.deepEqual(inv.lines.map((l) => [l.plate, l.date, l.net]), [['1234567', '2026-11-03', 10], ['7654321', '2026-11-04', 20]]);
  assert.equal(inv.period, '11/2026');
});

test('CSV עם עמודה "לפני מע"מ" — הסכום כמו שהוא', async () => {
  const inv = await TollRead.read(csv([['רישוי', 'תאריך', 'לפני מעמ', 'כולל מעמ'], ['1234567', '2026-11-03', '10', '11.8']]));
  assert.equal(inv.lines[0].net, 10);
});

test('CSV בלי כותרת — לפי התוכן', async () => {
  const inv = await TollRead.read(csv([['1234567', '03/11/2026', '11.80'], ['7654321', '04/11/2026', '23.60']]));
  assert.deepEqual(inv.lines.map((l) => l.net), [10, 20]);
});

test('קובץ בלי עמודת רכב — שגיאה שהעובד מבין; סוג לא נתמך — שגיאה', async () => {
  await assert.rejects(TollRead.read(csv([['שם', 'עיר'], ['א', 'ב']])), (e) => e instanceof TollRead.ReadError && e.status === 400);
  await assert.rejects(TollRead.read({ name: 'a.txt', mime: 'text/plain', data: Buffer.from('x').toString('base64') }), /רק PDF/);
  await assert.rejects(TollRead.read({ name: 'a.csv', mime: 'text/csv', data: '' }), /ריק/);
});
