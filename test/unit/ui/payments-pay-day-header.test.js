'use strict';
/**
 * מסך התשלומים (15.12.26, בקשה מהכספים): "לא ברור לי המועד שרשום צד ימין", "יש הוצאות שלא מופיעות".
 * העמודה נקראת "ישולם ב-" עם הסבר, והמסך אומר מה נכלל ואיך מזיזים תשלום ל-15 אחר.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', '..');
const js = fs.readFileSync(path.join(ROOT, 'public/priority/priority.js'), 'utf8');

test('תשלומים: העמודה הראשונה בממתין — "ישולם ב-" עם הסבר', () => {
  assert.match(js, /pending: 'ישולם ב-'/);
  assert.match(js, /'לפי תנאי התשלום, ב-15 שאחרי'/);
  assert.match(js, /<th scope="col" title="\$\{PAY_DAY_HINT\}">/);
  assert.ok(!/pending: 'מועד'/.test(js), 'הכותרת הישנה "מועד" עדיין במסך');
});

test('תשלומים: המסך אומר מה נכלל, כולל חשבוניות ספק פתוחות, ואיך מזיזים ל-15 אחר', () => {
  assert.match(js, /מה נכלל: קבלות סחורה סופיות/);
  assert.match(js, /חשבונות חלקיים מאושרים, חשבונות עסקה מאושרים וחשבוניות ספק שעוד לא שולמו/);
  assert.match(js, /לוחצים על התאריך בשורה ומזיזים לחודש אחר/);
});
