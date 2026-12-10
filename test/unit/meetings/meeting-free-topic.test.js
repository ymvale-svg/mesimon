'use strict';
/**
 * 🎙 "לאיזו פגישה?" — נושא בשפה חופשית (סקירה 7.12.26): "פגישה עם איציק, סטטוס משימות תפעול, השביעי לשתים עשרה"
 * שויכה ל"פגישה" בלבד — הנושא אבד, והסיכום יצא במייל עם נושא "סיכום פגישה: פגישה".
 * עכשיו "פגישה / ישיבה עם X, <נושא>[, <תאריך>]" — הנושא הוא שם הפגישה, והמשתתפים מ-X. "<נושא> עם <אנשים>" — כמו קודם.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user } = require('../../helpers/db');
const MeetingAudio = require('../../../server/meetings/meeting-audio');

boot();
const itz = user({ role: 'employee', full_name: 'איציק נושאי', email: 'itz-topic@corp.test' });

test('"פגישה עם X, <נושא>, <תאריך>" — הנושא הוא שם הפגישה, והתאריך לא נכנס לשם', () => {
  const m = MeetingAudio.freeMeeting(`פגישה עם ${itz.full_name}, סטטוס משימות תפעול, השביעי לשתים עשרה עשרים ושש.`);
  assert.equal(m.title, 'פגישה: סטטוס משימות תפעול');
  assert.deepEqual(m.people.map((p) => p.email), [itz.email]);
});

test('"ישיבה עם X, <נושא>" — גם ישיבה', () => {
  const m = MeetingAudio.freeMeeting(`ישיבה עם ${itz.full_name}, תקציב רבעוני`);
  assert.equal(m.title, 'פגישה: תקציב רבעוני');
  assert.equal(m.people.length, 1);
});

test('"פגישה עם X בנושא <נושא>" — הנושא אחרי "בנושא"', () => {
  const m = MeetingAudio.freeMeeting(`פגישה עם ${itz.full_name} בנושא הזמנות מסגרת`);
  assert.equal(m.title, 'פגישה: הזמנות מסגרת');
  assert.equal(m.people.length, 1);
});

test('הצורה הקיימת — "<נושא> עם <אנשים>", "פגישה באתר הגפן", ו"פגישה עם X" בלי נושא', () => {
  assert.equal(MeetingAudio.freeMeeting(`הזמנות מסגרת עם ${itz.full_name}`).title, 'פגישה: הזמנות מסגרת');
  assert.equal(MeetingAudio.freeMeeting('פגישה באתר הגפן').title, 'פגישה באתר הגפן');
  const bare = MeetingAudio.freeMeeting(`פגישה עם ${itz.full_name}`);
  assert.equal(bare.title, `פגישה עם ${itz.full_name}`);
  assert.equal(bare.people.length, 1);
});
