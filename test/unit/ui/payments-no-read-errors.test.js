'use strict';
/**
 * מסך התשלומים (07.12.26): תקלת קריאה מפריוריטי ("לא נקרא מפריוריטי: …") אינה מוצגת על המסך — העובד לא יכול
 * לפתור אותה. היא נרשמת ביומן השרת (‎payments.js‎ — "תשלומים — קריאה נכשלה").
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('תשלומים: אין פס אזהרה על חברות שלא נקראו מפריוריטי', () => {
  const js = read('public/priority/priority.js');
  assert.ok(!js.includes('לא נקרא מפריוריטי'), 'האזהרה עדיין על המסך');
  assert.ok(!js.includes('r.errors'), 'המסך עדיין מציג את התקלות');
});

test('תשלומים: התקלה נשארת ביומן השרת', () => {
  assert.match(read('server/priority/payments.js'), /תשלומים — קריאה נכשלה/);
});
