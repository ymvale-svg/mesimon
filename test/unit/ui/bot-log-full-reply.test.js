'use strict';
/**
 * יומן הבוט (06.12.26): תשובה ארוכה של הבוט מקוצרת בטבלה, ו"הצג הכל" פותח את ההודעה כולה —
 * בלי לפתוח את המשימה של השורה. היומן שומר את התשובה עד גודל הודעת וואטסאפ (4096).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('יומן הבוט: כפתור "הצג הכל" לתשובה ארוכה, שלא פותח את המשימה', () => {
  const js = read('public/js/views/admin.js');
  const fn = js.slice(js.indexOf('function replyCell('), js.indexOf('function logRow('));
  assert.ok(fn.length > 0, 'אין replyCell');
  assert.match(fn, /הצג הכל/);
  assert.match(fn, /ev\.stopPropagation\(\)/, 'הלחיצה תפתח את המשימה של השורה');
  assert.match(fn, /`🤖 \$\{reply\}`/, 'הטקסט המלא לא מוצג');
  assert.match(js, /e\.reply \? replyCell\(e\.reply\)/);
});
