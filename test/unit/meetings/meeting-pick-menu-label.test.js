'use strict';
/**
 * 🎙 "לאיזו פגישה?" ← לחיצה על כפתור מהתפריט / מ"היום" (סקירה 6.12.26): "☀️ מה יש לי היום" מהודעה קודמת נקלט
 * כנושא, וההקלטה שויכה ל"פגישה: ☀ מה יש לי היום". כיתוב של כפתור שהבוט שולח אינו שם של פגישה — הבוט שואל שוב.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
require('../../helpers/db').boot();
const MeetingAudio = require('../../../server/meetings/meeting-audio');
const WaUi = require('../../../server/whatsapp/wa-ui');

const draft = { kind: 'meeting_audio_pick', audioId: 1, options: [], more: [] };

test('כפתורי התפריט הראשי ו"היום" — לא נושא של פגישה', () => {
  for (const s of ['☀️ מה יש לי היום', '☀ מה יש לי היום', '🗂 פריוריטי', '📋 המשימות שלי', 'עוד אפשרויות ⬇️', '📬 3 מיילים לענות', '📬 מייל לענות']) {
    assert.equal(MeetingAudio.resolvePick(draft, s), null, s);
    assert.equal(WaUi.isBotLabel(s), true, s);
  }
});

test('נושא רגיל — עדיין פגישה חדשה', () => {
  assert.equal(MeetingAudio.resolvePick(draft, 'פגישה באתר הגפן').meeting.title, 'פגישה באתר הגפן');
  assert.equal(WaUi.isBotLabel('ישיבת צוות שבועית'), false);
  assert.equal(WaUi.isBotLabel('מה יש לנו בפרויקט'), false);
});
