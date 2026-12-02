'use strict';
/**
 * 📅 סקירה 2.12.26: "דחה את הפגישה של 10 בחצי שעה" — לא נתפס כהזזת פגישה (רק "ל-10:30"), וה-AI הכללי ענה
 * "מעביר ליומן… ל-10:30?" ואחרי "כן" — "סבבה, כשהפגישה זזה ביומן…", בלי שום הזזה.
 * עכשיו: הזזה יחסית ("בחצי שעה", "בשעה", "ב-15 דקות", "להקדים ב…"), ופגישה לפי השעה שלה ("הפגישה של 10").
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user } = require('../../helpers/db');
boot();
const Auth = require('../../../server/core/auth');
const Calendar = require('../../../server/meetings/calendar');
const { Gmail } = require('../../../server/integrations');
const Meetings = require('../../../server/meetings/meetings');

const NOW = '2026-12-02T05:00:00Z'; // 07:00 בישראל
function setup(t, email) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(NOW) });
  const calls = [];
  t.mock.method(Calendar, 'isConnected', () => true);
  t.mock.method(Calendar, 'eventsForDay', async () => ({ events: [
    // 09:00 ו-10:00 בישראל
    { id: 'ev9', calendarId: 'primary', title: 'ישיבת בוקר', start: '2026-12-02T07:00:00.000Z', end: '2026-12-02T07:30:00.000Z', allDay: false, organizer: { email }, people: [] },
    { id: 'ev10', calendarId: 'primary', title: 'התנעה ושיווק', start: '2026-12-02T08:00:00.000Z', end: '2026-12-02T09:00:00.000Z', allDay: false, organizer: { email }, people: [] }
  ] }));
  t.mock.method(Gmail, 'has', () => true);
  t.mock.method(Gmail, 'googleCall', async (who, url, params, opts = {}) => {
    calls.push({ url, method: opts.method ?? 'GET', body: opts.body });
    return { summary: 'התנעה ושיווק', organizer: { email, self: true }, status: 'confirmed',
      start: { dateTime: '2026-12-02T08:00:00.000Z' }, end: { dateTime: '2026-12-02T09:00:00.000Z' }, etag: 'e2' };
  });
  return calls;
}

test('"דחה את הפגישה של 10 בחצי שעה." — הפגישה של 10:00 (לא הראשונה), ל-10:30, ו"כן" מזיז', async (t) => {
  const u = user({ role: 'employee', email: 'rel1@example.test' });
  const actor = Auth.loadActor('user', u.id);
  const calls = setup(t, 'rel1@example.test');
  const r = await Meetings.moveAsk(actor, 'דחה את הפגישה של 10 בחצי שעה.');
  assert.ok(r?.draft, r?.text);
  assert.equal(r.draft.eventId, 'ev10');
  assert.equal(r.draft.to.start, '2026-12-02T08:30:00.000Z');
  assert.equal(r.draft.to.end, '2026-12-02T09:30:00.000Z');
  await Meetings.moveConfirm(actor, r.draft);
  const patch = calls.find((c) => c.method === 'PATCH');
  assert.equal(new Date(patch.body.start.dateTime).toISOString(), '2026-12-02T08:30:00.000Z');
});

test('ניסוחים: "תקדים … ברבע שעה", "הפגישה של 9 נדחתה ב-15 דקות", "תזיז את הפגישה של 10 ל-11", "תדחה את הפגישה בשעה"', async (t) => {
  const u = user({ role: 'employee', email: 'rel2@example.test' });
  const actor = Auth.loadActor('user', u.id);
  setup(t, 'rel2@example.test');
  let r = await Meetings.moveAsk(actor, 'תקדים את הפגישה של 10 ברבע שעה');
  assert.equal(r.draft.eventId, 'ev10');
  assert.equal(r.draft.to.start, '2026-12-02T07:45:00.000Z');
  r = await Meetings.moveAsk(actor, 'הפגישה של 9 נדחתה ב-15 דקות');
  assert.equal(r.draft.eventId, 'ev9');
  assert.equal(r.draft.to.start, '2026-12-02T07:15:00.000Z');
  r = await Meetings.moveAsk(actor, 'תזיז את הפגישה של 10 ל-11');
  assert.equal(r.draft.eventId, 'ev10');
  assert.equal(r.draft.to.start, '2026-12-02T09:00:00.000Z');
  r = await Meetings.moveAsk(actor, 'תדחה את הפגישה בשעה');
  assert.equal(r.draft.eventId, 'ev9', 'בלי שם ובלי שעה — הפגישה הבאה');
  assert.equal(r.draft.to.start, '2026-12-02T08:00:00.000Z');
});

test('"הפגישה של 11" כשאין פגישה ב-11 — אומר שלא מצא, לא מזיז פגישה אחרת', async (t) => {
  const u = user({ role: 'employee', email: 'rel3@example.test' });
  setup(t, 'rel3@example.test');
  const r = await Meetings.moveAsk(Auth.loadActor('user', u.id), 'דחה את הפגישה של 11 בחצי שעה');
  assert.equal(r.draft, undefined);
  assert.match(r.text, /11:00/);
});
