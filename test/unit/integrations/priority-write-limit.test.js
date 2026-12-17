'use strict';
/**
 * 📞 גבול כתיבה לפריוריטי לקטע קוד (‎Priority.withWriteLimit‎) — בשיחה קולית רק חברת ההדגמה, בלי לגעת בוואטסאפ.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('../../helpers/db');
const Priority = require('../../../server/integrations/priority');

boot();

test('בתוך הגבול — allowed() היא רשימת הגבול; מחוץ לו — הרשימה הרגילה', async () => {
  const before = Priority.allowed();
  await Priority.withWriteLimit(['test11'], async () => {
    assert.deepEqual(Priority.allowed(), ['test11']);
    // גם אחרי await, ובעבודה שממשיכה ברקע
    await new Promise((r) => setTimeout(r, 1));
    assert.deepEqual(Priority.allowed(), ['test11']);
    await new Promise((r) => setTimeout(() => { assert.deepEqual(Priority.allowed(), ['test11']); r(); }, 1));
  });
  assert.deepEqual(Priority.allowed(), before);
});

test('רשימה ריקה — בלי גבול', () => {
  const before = Priority.allowed();
  Priority.withWriteLimit([], () => assert.deepEqual(Priority.allowed(), before));
});
