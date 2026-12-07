'use strict';
/**
 * 📅 סקירה 30.11: "מתי הפגישה שלי עם ידלין?" — הבוט חיפש במייל וענה "אין לי גישה ליומן". עכשיו — מהיומן.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user } = require('../../helpers/db');
boot();
const Auth = require('../../../server/core/auth');
const Calendar = require('../../../server/meetings/calendar');
const { Gmail } = require('../../../server/integrations');
const Meetings = require('../../../server/meetings/meetings');

function setup(t, items) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-30T12:00:00Z') });
  t.mock.method(Calendar, 'isConnected', () => true);
  const calls = [];
  t.mock.method(Gmail, 'googleCall', async (who, url, params) => { calls.push({ url, params }); return { items }; });
  return calls;
}

test('"מתי הפגישה שלי עם ידלין?" — הפגישה הקרובה מהיומן, לפי שם המשתתף', async (t) => {
  const u = user({ role: 'employee', email: 'w1@example.test' });
  const calls = setup(t, [
    { summary: 'BI — בקרת פרויקטים', start: { dateTime: '2026-11-17T08:00:00Z' }, end: { dateTime: '2026-11-17T09:00:00Z' }, attendees: [{ email: 'e@example.test', displayName: 'אדי ידלין' }] },
    { summary: 'אפיון רכש', start: { dateTime: '2026-12-03T10:00:00Z' }, end: { dateTime: '2026-12-03T11:00:00Z' }, attendees: [{ email: 'e@example.test', displayName: 'אדי ידלין' }] },
    { summary: 'משהו אחר', start: { dateTime: '2026-12-04T10:00:00Z' }, end: { dateTime: '2026-12-04T11:00:00Z' }, attendees: [] }
  ]);
  const r = await Meetings.whenAnswer(Auth.loadActor('user', u.id), 'מתי הפגישה שלי עם ידלין?');
  assert.match(r.text, /הפגישה עם ידלין/);
  assert.match(r.text, /אפיון רכש/);
  assert.doesNotMatch(r.text, /משהו אחר|BI/);
  assert.match(calls[0].url, /calendars\/primary\/events/);
});

test('בלי פגישה קרובה — האחרונה; בלי שום פגישה — אומר שלא מצא', async (t) => {
  const u = user({ role: 'employee', email: 'w2@example.test' });
  setup(t, [{ summary: 'פגישה עם גולן', start: { dateTime: '2026-11-20T08:00:00Z' }, end: { dateTime: '2026-11-20T09:00:00Z' } }]);
  const actor = Auth.loadActor('user', u.id);
  assert.match((await Meetings.whenAnswer(actor, 'מתי אני נפגש עם גולן')).text, /אין ביומן פגישה קרובה.*\n.*פגישה עם גולן/);
  assert.match((await Meetings.whenAnswer(actor, 'מתי הפגישה עם דני?')).text, /לא מצאתי ביומן פגישה עם "דני"/);
});

test('שאלה אחרת — לא נתפסת', async (t) => {
  const u = user({ role: 'employee', email: 'w3@example.test' });
  setup(t, []);
  assert.equal(await Meetings.whenAnswer(Auth.loadActor('user', u.id), 'מתי שולמה החשבונית?'), null);
});
