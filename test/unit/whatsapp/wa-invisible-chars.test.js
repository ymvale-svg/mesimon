'use strict';
/**
 * סקירה 15.12.26: טקסט שהועתק מאנשי הקשר בוואטסאפ מגיע עם סימני כיוון בלתי נראים (‎U+2066…U+2069‎, ‎U+200E‎…), והפקודה
 * לא זוהתה. מכאן — הסימנים יורדים מכל הודעה פרטית לפני הניתוב, לא רק בזרימה אחת.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');
const { stripInvisible } = require('../../../server/whatsapp/wa-base');

boot();
D.setSetting('wa_actions', {});

test('stripInvisible — מוריד סימני כיוון ורווחים באפס רוחב, ולא נוגע בשאר', () => {
  assert.equal(stripInvisible('⁦תפסיק‏ לכתוב​ לי⁩ טיפים﻿'), 'תפסיק לכתוב לי טיפים');
  assert.equal(stripInvisible('קוד 12345'), 'קוד 12345');
  assert.equal(stripInvisible(null), '');
});

test('פקודה עם סימני כיוון בלתי נראים — מזוהה כמו בלעדיהם', async (t) => {
  Fakes.claude(t, () => ({ intent: 'other', ready: true, reply: 'לא הבנתי' }));
  const u = user({ full_name: 'בלתי נראה', role: 'employee' });
  const r = await Bot._internal.converse(u, { id: u.id, type: 'user', role: 'employee', orgId: 1 }, '⁦תפסיק לכתוב לי טיפים⁩', {});
  assert.equal(r.action, 'tips');
});
