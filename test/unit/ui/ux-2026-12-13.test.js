'use strict';
/**
 * 🎨 בדיקת ממשק שבועית (13.12.26):
 * - כרטיסי תיבת החשבוניות והחברות בהגדרות — טוקנים קיימים (--border / --surface), כדי שיעבדו גם במצב כהה.
 * - "העלאת חותמות — כמה קבצים" — שדה הקובץ נגיש במקלדת (sr-only ולא hidden), עם מסגרת פוקוס.
 * - דף החתימה — הודעת המצב (#msg) מוקראת לקורא מסך.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUB = path.join(__dirname, '..', '..', '..', 'public');
const js = fs.readFileSync(path.join(PUB, 'priority', 'priority.js'), 'utf8');
const css = fs.readFileSync(path.join(PUB, 'priority', 'priority.css'), 'utf8');
const sign = fs.readFileSync(path.join(PUB, 'sign.html'), 'utf8');

test('אין טוקנים שלא מוגדרים (--line / --card) ב-priority.css', () => {
  assert.doesNotMatch(css, /var\(--line\b/);
  assert.doesNotMatch(css, /var\(--card\b/);
});

test('העלאת חותמות — שדה הקובץ נגיש במקלדת', () => {
  const m = js.match(/<input type="file" id="co-stamps"[^>]*>/);
  assert.ok(m);
  assert.doesNotMatch(m[0], /\shidden[\s>]/);
  assert.match(m[0], /class="sr-only"/);
  assert.match(css, /\.co-stamps-btn:focus-within/);
});

test('דף החתימה — #msg הוא אזור חי', () => {
  assert.match(sign, /<span id="msg"[^>]*role="status"[^>]*aria-live="polite"/);
});
