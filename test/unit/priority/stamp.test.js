'use strict';
/**
 * ✍️ סריקה של חותמת ← PNG שקוף (‎public/priority/stamp.js‎, 07.12.26): רקע שקוף, דיו אחיד, חיתוך לטקסט, ולכלוך של הסורק יורד.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Stamp = require('../../../public/priority/stamp');

/** דף לבן עם "אותיות" (מלבנים) בשתי שורות, ולכלוך: קו ארוך, נקודה, פס עבה מימין לשורה השנייה */
function page() {
  const w = 400; const h = 200;
  const d = new Uint8ClampedArray(w * h * 4).fill(255);
  const ink = (x0, y0, x1, y1, v = 10) => { for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) { const p = (y * w + x) * 4; d[p] = d[p + 1] = d[p + 2] = v; } };
  for (let i = 0; i < 8; i += 1) ink(60 + i * 30, 40, 60 + i * 30 + 14, 70);   // שורה 1
  for (let i = 0; i < 6; i += 1) ink(90 + i * 30, 90, 90 + i * 30 + 14, 118);  // שורה 2 (ח.פ.)
  ink(10, 160, 390, 163);   // קו של הסורק
  ink(30, 20, 33, 23);      // נקודה
  ink(300, 92, 380, 130);   // פס עבה מימין לשורה השנייה
  return { d, w, h };
}
const alphaAt = (r, x, y) => r.data[(y * r.width + x) * 4 + 3];

test('clean: הרקע שקוף, הדיו אחיד, חותך לטקסט — והקו, הנקודה והפס יורדים', () => {
  const { d, w, h } = page();
  const r = Stamp.clean(d, w, h);
  // הטקסט: x 60–284, y 40–118 (ועוד שוליים של 10)
  assert.ok(r.width >= 224 && r.width <= 250, `רוחב ${r.width}`);
  assert.ok(r.height >= 78 && r.height <= 100, `גובה ${r.height}`);
  assert.equal(alphaAt(r, 0, 0), 0, 'פינה — שקופה');
  assert.ok(alphaAt(r, 10 + 5, 10 + 5) > 200, 'אות — אטומה');
  assert.deepEqual([...r.data.slice((15 * r.width + 15) * 4, (15 * r.width + 15) * 4 + 3)], [20, 24, 40], 'דיו בצבע אחיד');
  let lastRow = 0;
  for (let y = 0; y < r.height; y += 1) for (let x = 0; x < r.width; x += 1) if (alphaAt(r, x, y)) lastRow = y;
  assert.ok(lastRow < r.height - 5, 'הקו בתחתית — לא נכנס');
});

test('clean: חותמת שכבר שקופה — כמעט אותו דבר (אפשר להעלות PNG מוכן)', () => {
  const { d, w, h } = page();
  const once = Stamp.clean(d, w, h);
  const twice = Stamp.clean(once.data, once.width, once.height);
  assert.ok(Math.abs(twice.width - once.width) <= 22 && Math.abs(twice.height - once.height) <= 22);
});

test('clean: דף ריק — null', () => {
  assert.equal(Stamp.clean(new Uint8ClampedArray(50 * 50 * 4).fill(255), 50, 50), null);
});
