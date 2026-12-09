'use strict';
/** עזרי מסד הנתונים לבדיקות: כתובות מייל של משתמשי בדיקה ייחודיות גם כשהזמן מזויף (UNIQUE על users.email). */
const test = require('node:test');
const assert = require('node:assert/strict');
const { user, uniqueEmail } = require('../helpers/db');

test('uniqueEmail — שונה בכל קריאה, גם באותה אלפית שנייה', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-09T10:00:00Z') });
  const a = uniqueEmail('self', 'corp.test');
  const b = uniqueEmail('self', 'corp.test');
  assert.notEqual(a, b);
  assert.match(a, /^self-.+@corp\.test$/);
});

test('user() — שני משתמשים בזמן מזויף זהה, בלי התנגשות במייל', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-09T10:00:00Z') });
  const a = user();
  const b = user();
  assert.notEqual(a.email, b.email);
});
