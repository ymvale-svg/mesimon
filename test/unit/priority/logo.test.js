'use strict';
/**
 * 🖼 לוגו ← חיתוך השוליים הריקים (‎public/priority/logo.js‎, 07.12.26): כדי שימלא את הריבוע בהגדרות ואת ראש המכתב.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Logo = require('../../../public/priority/logo');

/** תמונה ‎w×h‎ ברקע ‎bg‎ (לבן אטום / שקוף), ועליה מלבן כהה */
function img(w, h, { bg = [255, 255, 255, 255], rect = null, specks = [] } = {}) {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let p = 0; p < d.length; p += 4) d.set(bg, p);
  const ink = (x0, y0, x1, y1) => { for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) d.set([30, 60, 120, 255], (y * w + x) * 4); };
  if (rect) ink(...rect);
  for (const [x, y] of specks) ink(x, y, x + 1, y + 1);
  return d;
}

test('box: הלוגו קטן באמצע שוליים לבנים רחבים ← המלבן שלו, עם שוליים דקים', () => {
  const b = Logo.box(img(1000, 600, { rect: [400, 250, 600, 330] }), 1000, 600);
  // הלוגו: x 400–599, y 250–329; שוליים 3% מ-200 = 6
  assert.deepEqual(b, { x: 394, y: 244, width: 212, height: 92 });
  assert.equal(Logo.worth(b, 1000, 600), true);
});

test('box: רקע שקוף נחשב ריק, כמו לבן', () => {
  const b = Logo.box(img(300, 300, { bg: [0, 0, 0, 0], rect: [100, 100, 200, 150] }), 300, 300);
  assert.equal(b.x, 97); assert.equal(b.width, 106);
});

test('box: לבן "מלוכלך" של JPG ונקודה בודדת של לכלוך לא מרחיבים את המלבן', () => {
  const b = Logo.box(img(1000, 1000, { bg: [240, 242, 238, 255], rect: [300, 300, 700, 500], specks: [[5, 5], [990, 990]] }), 1000, 1000);
  assert.ok(b.x > 250 && b.y > 250 && b.x + b.width < 750 && b.y + b.height < 550, JSON.stringify(b));
});

test('בלי שוליים לחתוך — לא חותכים; תמונה ריקה ← null', () => {
  const b = Logo.box(img(200, 100, { rect: [1, 1, 199, 99] }), 200, 100);
  assert.equal(Logo.worth(b, 200, 100), false);
  assert.equal(Logo.box(img(50, 50), 50, 50), null);
});
