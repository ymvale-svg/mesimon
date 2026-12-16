'use strict';
/**
 * ✍️ דף החתימה על הוראת העברה (16.12.26 — "החתימות יוצאות חתוכות"): הקווים נשמרים כנקודות, והתמונה שנשלחת
 * היא סביב הדיו — כולל מה שיצא מהמסגרת — ולא צילום של המסגרת.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sign = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'public', 'sign.html'), 'utf8');
const src = sign.match(/function inkBox\([\s\S]*?\n {2}\}/)?.[0];
// eslint-disable-next-line no-new-func
const inkBox = new Function(`${src}; return inkBox;`)();

test('גבולות הדיו כוללים קווים שיצאו מהמסגרת (קואורדינטות שליליות), עם עובי הקו ושוליים', () => {
  const b = inkBox([[[10, 150], [200, -40]], [[250, 20]]], 2, 5);
  assert.deepEqual(b, { x: 4, y: -46, w: 252, h: 202 });
});

test('בלי קווים — אין גבולות (ואין חתימה לשלוח)', () => {
  assert.equal(inkBox([]), null);
});

test('נשלחת התמונה סביב הדיו, לא צילום הקנבס; ושינוי גודל מצייר מחדש מהנקודות', () => {
  assert.ok(src);
  assert.doesNotMatch(sign, /image: c\.toDataURL/);
  assert.match(sign, /image: image\(\)/);
  assert.match(sign, /ResizeObserver\(fit\)/);
  assert.match(sign, /pointercancel/);
});
