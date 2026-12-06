'use strict';
/**
 * יומן הבוט (06.12.26): כל רשומה בשורה אחת (הטקסט נחתך בקצה), ולחיצה על השורה פותחת את השיחה המלאה —
 * ההודעה, תשובת הבוט כולה והתוצאה. משימה שנפתחה — בכפתור בתוך החלון.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('יומן הבוט: לחיצה על שורה פותחת את השיחה המלאה', () => {
  const js = read('public/js/views/admin.js');
  const row = js.slice(js.indexOf('function logRow('), js.indexOf("el('div.wa-filters.mb'"));
  assert.match(row, /onclick: \(\) => openEntry\(e\)/);
  assert.ok(!row.includes('.slice(0, 220)'), 'התשובה לא נחתכת בקוד — רק בתצוגה');
  const open = js.slice(js.indexOf('function openEntry('), js.indexOf('function logRow('));
  assert.match(open, /block\('🤖 תשובת הבוט', e\.reply\)/, 'התשובה המלאה לא מוצגת');
  assert.match(open, /block\('💬 ההודעה'/);
  assert.match(open, /TaskCardView\.open\(e\.taskId\)/, 'אין דרך לפתוח את המשימה');
});

test('יומן הבוט: כל תא בשורה אחת', () => {
  const css = read('public/css/styles.css');
  assert.match(css, /\.wa-log-line \{[^}]*white-space: nowrap;[^}]*text-overflow: ellipsis;/);
});
