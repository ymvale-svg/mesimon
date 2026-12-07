'use strict';
/**
 * שיפורי ממשק 29.11.26 (סריקת הממשק השבועית):
 * - "ממתין לאישורך": אחרי לחיצה על שבב סינון המסך מצויר מחדש — המיקוד חוזר לשבב שנלחץ (כמו במסך התשלומים),
 *   ולא נופל ל-<body> אצל מי שעובד במקלדת או בקורא מסך.
 * - סמל כפתור ה-Today — מ-var(--warn), כדי שיקבל את הגוון של מצב הלילה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUB = path.join(__dirname, '..', '..', '..', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');

test('ממתין לאישורך: המיקוד חוזר לשבב הסינון אחרי הציור מחדש', () => {
  const js = read('priority/priority.js');
  const line = js.split('\n').find((l) => l.includes('filter = f.dataset.f'));
  assert.ok(line, 'אין טיפול בלחיצה על שבב');
  assert.match(line, /draw\(\);\s*box\.querySelector\(`\[data-f="\$\{CSS\.escape\(filter\)\}"\]`\)\?\.focus\(\)/);
});

test('סמל כפתור ה-Today — מהמשתנה --warn, לא צבע קבוע', () => {
  const css = read('css/styles.css');
  assert.match(css, /\.today-btn \.li \{ color: var\(--warn\); \}/);
  assert.ok(!css.includes('.today-btn .li { color: #'), 'צבע קבוע לא מתחלף במצב הלילה');
});
