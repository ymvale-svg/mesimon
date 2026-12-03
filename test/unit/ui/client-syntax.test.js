'use strict';
/**
 * באג (02.12.26): גרש בתוך מחרוזת בגרשיים בודדים ('נפרעה', צ'קים) ב-priority.js — שגיאת תחביר, והמסך כולו נתקע על "טוען…".
 * כל קובץ JS שהדפדפן טוען חייב לעבור ניתוח תחבירי.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const PUB = path.join(__dirname, '..', '..', '..', 'public');
const files = fs.readdirSync(PUB, { recursive: true }).filter((f) => f.endsWith('.js') && !String(f).includes('node_modules'));

test('כל קבצי ה-JS של הדפדפן — בלי שגיאת תחביר', () => {
  assert.ok(files.length > 3);
  for (const f of files) {
    assert.doesNotThrow(() => new vm.Script(fs.readFileSync(path.join(PUB, f), 'utf8'), { filename: f }), f);
  }
});
