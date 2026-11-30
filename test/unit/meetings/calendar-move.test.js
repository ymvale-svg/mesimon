'use strict';
/**
 * 📅 רעיון מסקירה 29.11 (נבנה 30.11): "הפגישה נדחתה ל 10" — הבוט ענה "אין לי אפשרות לעדכן את היומן".
 * עכשיו: הבוט מוצא את הפגישה ביומן ושואל; "כן" — מארגן/ת: מזיזים ביומן; מארגן אחר במשימון: בקשה אליו.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
boot();
const Auth = require('../../../server/core/auth');
const Calendar = require('../../../server/meetings/calendar');
const { Gmail } = require('../../../server/integrations');
const Meetings = require('../../../server/meetings/meetings');

const NOW = '2026-11-30T06:00:00Z'; // 08:00 בישראל
function setup(t, organizerEmail) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(NOW) });
  const calls = [];
  t.mock.method(Calendar, 'isConnected', () => true);
  t.mock.method(Calendar, 'eventsForDay', async () => ({ events: [
    { id: 'ev1', calendarId: 'primary', title: 'פגישה שבועית גולן/ישראל', start: '2026-11-30T07:30:00.000Z', end: '2026-11-30T08:30:00.000Z',
      allDay: false, organizer: { email: organizerEmail, name: '' }, people: [{ email: 'golan@example.test', name: 'גולן ברזילי' }] }
  ] }));
  t.mock.method(Gmail, 'has', () => true);
  t.mock.method(Gmail, 'googleCall', async (who, url, params, opts = {}) => {
    calls.push({ url, method: opts.method ?? 'GET', body: opts.body });
    return { summary: 'פגישה שבועית גולן/ישראל', organizer: { email: organizerEmail, self: true }, status: 'confirmed',
      start: { dateTime: '2026-11-30T07:30:00.000Z' }, end: { dateTime: '2026-11-30T08:30:00.000Z' }, etag: 'e2' };
  });
  return calls;
}

test('"הפגישה נדחתה ל 10" — מארגן: שאלה, ו"כן" מזיז ביומן (שעה של הפגישה נשמרת)', async (t) => {
  const u = user({ role: 'employee', email: 'me1@example.test' });
  const actor = Auth.loadActor('user', u.id);
  const calls = setup(t, 'me1@example.test');
  const r = await Meetings.moveAsk(actor, 'הפגישה נדחתה ל 10');
  assert.match(r.text, /להזיז את \*פגישה שבועית גולן\/ישראל\*/);
  assert.match(r.text, /10:00/);
  assert.equal(r.draft.self, true);
  const done = await Meetings.moveConfirm(actor, r.draft);
  assert.match(done, /הוזזה ל-.*10:00/);
  const patch = calls.find((c) => c.method === 'PATCH');
  assert.equal(new Date(patch.body.start.dateTime).toISOString(), '2026-11-30T08:00:00.000Z');
  assert.equal(new Date(patch.body.end.dateTime).toISOString(), '2026-11-30T09:00:00.000Z');
});

test('"תזיז את הפגישה עם גולן ל-10:30" — מארגן אחר במשימון: בקשה אליו, בלי שינוי ביומן', async (t) => {
  const org = user({ role: 'employee', email: 'org1@example.test', full_name: 'מזכירות' });
  const u = user({ role: 'employee', email: 'me2@example.test' });
  const actor = Auth.loadActor('user', u.id);
  const calls = setup(t, 'org1@example.test');
  const r = await Meetings.moveAsk(actor, 'תזיז את הפגישה עם גולן ל-10:30');
  assert.equal(r.draft.self, false);
  assert.match(r.text, /אשלח ל\*מזכירות\* בקשה/);
  const done = await Meetings.moveConfirm(actor, r.draft);
  assert.match(done, /שלחתי ל\*מזכירות\* בקשה/);
  assert.equal(calls.filter((c) => c.method === 'PATCH').length, 0);
  assert.ok(D.get("SELECT 1 AS ok FROM ai_suggestions WHERE user_id = ? AND kind = 'meeting_move'", org.id));
});

test('שאלה אחרת — לא נתפסת', async (t) => {
  const u = user({ role: 'employee', email: 'me3@example.test' });
  setup(t, 'me3@example.test');
  assert.equal(await Meetings.moveAsk(Auth.loadActor('user', u.id), 'מה יש לי היום?'), null);
  assert.equal(await Meetings.moveAsk(Auth.loadActor('user', u.id), 'הפגישה הייתה טובה'), null);
});

test('בבוט: "הפגישה נדחתה ל 10" ← שאלה עם כן/לא ← "כן ✅" ← הפגישה הוזזה', async (t) => {
  const WhatsApp = require('../../../server/integrations/whatsapp');
  const Bot = require('../../../server/whatsapp/wa-bot');
  Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
  const u = user({ role: 'employee', email: 'me4@example.test', phone: '972509500001' });
  const gcalls = setup(t, 'me4@example.test');
  const wa = [];
  let seq = 0;
  t.mock.method(WhatsApp, 'call', async (ch, method, opts) => { wa.push({ method, body: opts?.body }); return method === 'sendInteractiveButtonsReply' ? { idMessage: `CM${++seq}` } : {}; });
  const say = async (text) => { wa.length = 0; await Bot._internal.handleDirect({ phone: '972509500001', chatId: '972509500001@c.us', text, id: `cm${Math.random()}` }); return wa.filter((c) => c.method !== 'sendReaction'); };
  let out = await say('הפגישה נדחתה ל 10');
  const q = out.find((c) => c.method === 'sendInteractiveButtonsReply');
  assert.ok(q, 'שאלה עם כפתורים');
  assert.match(q.body.body ?? q.body.message, /להזיז את \*פגישה שבועית גולן\/ישראל\*/);
  out = await say('כן ✅');
  assert.match(out.map((c) => c.body?.message ?? c.body?.body ?? '').join('\n'), /הוזזה ל-/);
  assert.equal(gcalls.filter((c) => c.method === 'PATCH').length, 1);
});
