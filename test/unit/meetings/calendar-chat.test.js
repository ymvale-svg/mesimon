'use strict';
/**
 * 🗓️ היומן בשפה חופשית (01.12.26): חיפוש אחורה וקדימה, קביעה וביטול — תמיד אחרי אישור.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
boot();
const Fakes = require('../../fakes');
const Auth = require('../../../server/core/auth');
const Calendar = require('../../../server/meetings/calendar');
const { Gmail } = require('../../../server/integrations');
const CalendarChat = require('../../../server/meetings/calendar-chat');

const NOW = '2026-12-01T08:00:00Z'; // יום שלישי, 10:00 בישראל
const P = (x) => ({ intent: 'find', query: '', from_date: '', to_date: '', time: '', direction: 'any', title: '', people: [], minutes: 0, location_type: 'none', location: '', ...x });
const ev = (id, summary, start, end, extra = {}) => ({ id, summary, status: 'confirmed', start: { dateTime: start }, end: { dateTime: end }, ...extra });

function setup(t, { items = [], understand = [] } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(NOW) });
  t.mock.method(Calendar, 'isConnected', () => true);
  t.mock.method(Gmail, 'has', () => true);
  const calls = [];
  t.mock.method(Gmail, 'googleCall', async (who, url, params = {}, opts = {}) => {
    const method = opts.method ?? 'GET';
    calls.push({ url, params, method, body: opts.body });
    if (method === 'POST') return { id: 'new-ev', etag: 'e1' };
    if (method === 'GET' && /\/events\/[^/?]+$/.test(url)) return items.find((e) => url.endsWith(`/events/${e.id}`)) ?? {};
    if (method === 'GET') {
      const from = Date.parse(params.timeMin);
      const to = Date.parse(params.timeMax);
      return { items: items.filter((e) => Date.parse(e.end.dateTime ?? e.end.date) > from && Date.parse(e.start.dateTime ?? e.start.date) < to) };
    }
    return {};
  });
  const answers = [...understand];
  const ai = Fakes.claude(t, (opts) => (opts.feature === 'meetings.calendar_chat' ? P(answers.length > 1 ? answers.shift() : answers[0]) : {}));
  return { calls, ai };
}
const actorOf = (u) => Auth.loadActor('user', u.id);

test('"מתי נפגשתי לאחרונה עם גולן?" — מהחדש לישן, רק עם גולן', async (t) => {
  const u = user({ role: 'employee', email: 'cc1@example.test' });
  const golan = [{ email: 'golan@example.test', displayName: 'גולן ברזילי' }];
  setup(t, {
    items: [
      ev('a', 'סטטוס פרויקט', '2026-10-05T07:00:00Z', '2026-10-05T08:00:00Z', { attendees: golan }),
      ev('b', 'סיור באתר', '2026-11-20T07:00:00Z', '2026-11-20T08:00:00Z', { attendees: golan }),
      ev('c', 'משהו אחר', '2026-11-25T07:00:00Z', '2026-11-25T08:00:00Z')
    ],
    understand: [{ intent: 'find', query: 'גולן', direction: 'past' }]
  });
  const r = await CalendarChat.answer(actorOf(u), 'מתי נפגשתי לאחרונה עם גולן?');
  assert.match(r.text, /הפגישות האחרונות עם גולן/);
  assert.ok(r.text.indexOf('סיור באתר') < r.text.indexOf('סטטוס פרויקט'), 'החדשה קודם');
  assert.doesNotMatch(r.text, /משהו אחר/);
});

test('"מה יש לי ביום חמישי?" — הפגישות של היום, בלי סטטוס "משרד"', async (t) => {
  const u = user({ role: 'employee', email: 'cc2@example.test' });
  setup(t, {
    items: [
      ev('s', 'במשרד', '2026-12-03T06:00:00Z', '2026-12-03T15:00:00Z'),
      ev('m', 'ישיבת הנהלה', '2026-12-03T09:00:00Z', '2026-12-03T10:00:00Z'),
      ev('x', 'מחר', '2026-12-02T09:00:00Z', '2026-12-02T10:00:00Z')
    ],
    understand: [{ intent: 'find', from_date: '2026-12-03', to_date: '2026-12-03' }]
  });
  const r = await CalendarChat.answer(actorOf(u), 'מה יש לי ביומן ביום חמישי?');
  assert.match(r.text, /ישיבת הנהלה/);
  assert.doesNotMatch(r.text, /במשרד|\*מחר\*/);
});

test('קביעה: עובד לפי שם, התנגשות ביומן — לאישור; "כן ✅" קובע עם הזמנות', async (t) => {
  const dani = user({ role: 'employee', email: 'dani-cc@example.test', full_name: 'דני כהנא' });
  const u = user({ role: 'employee', email: 'cc3@example.test' });
  const { calls } = setup(t, {
    items: [ev('busy', 'שיחה עם ספק', '2026-12-02T08:00:00Z', '2026-12-02T08:30:00Z')],
    understand: [{ intent: 'create', from_date: '2026-12-02', time: '10:00', people: ['דני כהנא'], minutes: 30, title: 'תיאום פרויקט' }]
  });
  const actor = actorOf(u);
  const r = await CalendarChat.answer(actor, 'תקבע לי פגישה מחר ב-10 עם דני כהנא על תיאום פרויקט');
  assert.match(r.text, /לקבוע ביומן\?/);
  assert.match(r.text, /\*תיאום פרויקט\*/);
  assert.match(r.text, /10:00/);
  assert.match(r.text, /דני כהנא — יקבלו הזמנה/);
  assert.match(r.text, /כבר יש ביומן: \*שיחה עם ספק\*/);
  assert.deepEqual(r.buttons, ['כן ✅', 'לא ❌']);
  const done = await CalendarChat.reply(actor, r.draft, 'כן ✅');
  assert.match(done.text, /נקבע ביומן: \*תיאום פרויקט\*/);
  const post = calls.find((c) => c.method === 'POST');
  assert.equal(post.params.sendUpdates, 'all');
  assert.deepEqual(post.body.attendees.map((a) => a.email), [dani.email]);
  assert.equal(new Date(post.body.start.dateTime).toISOString(), '2026-12-02T08:00:00.000Z');
  assert.ok(D.get("SELECT 1 AS ok FROM meetings WHERE google_event_id = 'new-ev' AND owner_id = ?", u.id));
});

test('קביעה בלי שעה — הבוט שואל, והתשובה בשפה חופשית משלימה', async (t) => {
  const u = user({ role: 'employee', email: 'cc4@example.test' });
  const { ai } = setup(t, {
    understand: [
      { intent: 'create', from_date: '2026-12-02', query: 'רזבר' },
      { intent: 'create', from_date: '2026-12-02', time: '11:00', query: 'רזבר', location_type: 'zoom' }
    ]
  });
  const actor = actorOf(u);
  const r = await CalendarChat.answer(actor, 'תכניס לי ליומן פגישה מחר עם רזבר בזום');
  assert.match(r.text, /באיזו שעה/);
  assert.equal(r.draft.step, 'when');
  const r2 = await CalendarChat.reply(actor, r.draft, 'ב-11');
  assert.match(r2.text, /11:00/);
  assert.match(r2.text, /📍 Zoom/);
  assert.match(ai.calls.at(-1).opts.content[0].text, /המועד: ב-11/);
  assert.match((await CalendarChat.reply(actor, r2.draft, 'לא ❌')).text, /לא קבעתי/);
});

test('ביטול כמארגן: שאלה עם "כן, לבטל 🗑️" — ורק אז נמחק, עם הודעה למשתתפים', async (t) => {
  const u = user({ role: 'employee', email: 'cc5@example.test' });
  const { calls } = setup(t, {
    items: [ev('g1', 'פגישה עם גולן', '2026-12-02T07:00:00Z', '2026-12-02T08:00:00Z',
      { organizer: { email: 'cc5@example.test', self: true }, attendees: [{ email: 'golan@example.test', displayName: 'גולן' }] })],
    understand: [{ intent: 'cancel', query: 'גולן' }]
  });
  const actor = actorOf(u);
  const r = await CalendarChat.answer(actor, 'תבטל את הפגישה עם גולן');
  assert.match(r.text, /לבטל את \*פגישה עם גולן\*/);
  assert.deepEqual(r.buttons, ['כן, לבטל 🗑️', 'לא ❌']);
  assert.equal(calls.filter((c) => c.method === 'DELETE').length, 0, 'לא נמחק לפני אישור');
  const done = await CalendarChat.reply(actor, r.draft, 'כן, לבטל 🗑️');
  assert.match(done.text, /בוטלה/);
  const del = calls.find((c) => c.method === 'DELETE');
  assert.match(del.url, /\/events\/g1$/);
  assert.equal(del.params.sendUpdates, 'all');
});

test('ביטול כמוזמן — מסומן "לא מגיע", בלי מחיקה', async (t) => {
  const u = user({ role: 'employee', email: 'cc6@example.test' });
  const { calls } = setup(t, {
    items: [ev('o1', 'ועדת היגוי', '2026-12-02T07:00:00Z', '2026-12-02T08:00:00Z',
      { organizer: { email: 'boss@example.test', displayName: 'המנכ"ל' }, attendees: [{ email: 'boss@example.test', organizer: true, responseStatus: 'accepted' }, { email: 'cc6@example.test', self: true, responseStatus: 'accepted' }] })],
    understand: [{ intent: 'cancel', query: 'ועדת היגוי' }]
  });
  const actor = actorOf(u);
  const r = await CalendarChat.answer(actor, 'תבטל לי את ועדת היגוי בפגישות');
  assert.match(r.text, /לא המארגן/);
  const done = await CalendarChat.reply(actor, r.draft, 'כן, לבטל 🗑️');
  assert.match(done.text, /אינך מגיע/);
  assert.equal(calls.filter((c) => c.method === 'DELETE').length, 0);
  const patch = calls.find((c) => c.method === 'PATCH');
  assert.equal(patch.body.attendees.find((a) => a.self).responseStatus, 'declined');
  assert.equal(patch.body.attendees.find((a) => a.organizer).responseStatus, 'accepted');
});

test('ביטול — כמה פגישות מתאימות: כפתורים לבחירה, ואחר כך אישור', async (t) => {
  const u = user({ role: 'employee', email: 'cc7@example.test' });
  const mine = { organizer: { email: 'cc7@example.test', self: true } };
  setup(t, {
    items: [
      ev('r1', 'רזבר — אפיון', '2026-12-02T07:00:00Z', '2026-12-02T08:00:00Z', mine),
      ev('r2', 'רזבר — מעקב', '2026-12-09T07:00:00Z', '2026-12-09T08:00:00Z', mine)
    ],
    understand: [{ intent: 'cancel', query: 'רזבר' }]
  });
  const actor = actorOf(u);
  const r = await CalendarChat.answer(actor, 'תבטל את הפגישה עם רזבר');
  assert.match(r.text, /איזו פגישה לבטל/);
  assert.equal(r.buttons.length, 2);
  const r2 = await CalendarChat.reply(actor, r.draft, r.buttons[1]);
  assert.match(r2.text, /לבטל את \*רזבר — מעקב\*/);
  assert.equal(r2.draft.event.id, 'r2');
});

test('לא נתפס: משימה, מייל, "מי משתתף", ובלי מילה על היומן', () => {
  for (const t of ['תפתח משימה לקבוע פגישה עם דני', 'תשלח לדני מייל על הפגישה', 'מי משתתף בפגישה?', 'מה המצב עם ההזמנה?', 'סיכום הפגישה']) {
    assert.equal(CalendarChat.isAbout(t), false, t);
  }
  assert.equal(CalendarChat.isAbout('מה יש לי ביומן מחר?'), true);
  assert.equal(CalendarChat.hasExplicitTime('תקבע לי פגישה עם דני מחר ב-10'), true);
  assert.equal(CalendarChat.hasExplicitTime('תקבע לי פגישה עם דני בשבוע הבא'), false);
});

test('בבוט: "תקבע לי פגישה עם דני מחר ב-10" — ישר ליומן (לא תיאום במייל), ו"כן ✅" קובע', async (t) => {
  const WhatsApp = require('../../../server/integrations/whatsapp');
  const Bot = require('../../../server/whatsapp/wa-bot');
  Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
  user({ role: 'employee', email: 'dani2-cc@example.test', full_name: 'דני ברק' });
  user({ role: 'employee', email: 'cc8@example.test', phone: '972509500088' });
  const { calls } = setup(t, { understand: [{ intent: 'create', from_date: '2026-12-02', time: '10:00', people: ['דני ברק'] }] });
  const wa = [];
  let seq = 0;
  t.mock.method(WhatsApp, 'call', async (ch, method, opts) => { wa.push({ method, body: opts?.body }); return { idMessage: `CC${++seq}` }; });
  const say = async (text) => { wa.length = 0; await Bot._internal.handleDirect({ phone: '972509500088', chatId: '972509500088@c.us', text, id: `cc${Math.random()}` }); return wa.filter((c) => c.method !== 'sendReaction'); };
  let out = await say('תקבע לי פגישה עם דני ברק מחר ב-10');
  const q = out.find((c) => c.method === 'sendInteractiveButtonsReply');
  assert.ok(q, 'שאלה עם כפתורים');
  assert.match(q.body.body ?? q.body.message, /לקבוע ביומן\?/);
  out = await say('כן ✅');
  assert.match(out.map((c) => c.body?.message ?? c.body?.body ?? '').join('\n'), /נקבע ביומן/);
  assert.equal(calls.filter((c) => c.method === 'POST').length, 1);
});

test('"מה יש לי מחר?" / "ביום חמישי" / "ב-4.12" — היום מהיומן, בלי AI; "היום" ו"השבוע" — לא כאן', () => {
  const { dayOf } = CalendarChat._internal;
  assert.equal(dayOf('מה יש לי מחר?', '2026-12-01'), '2026-12-02');
  assert.equal(dayOf('מה יש לי מחרתיים', '2026-12-01'), '2026-12-03');
  assert.equal(dayOf('מה יש לי ביום חמישי?', '2026-12-01'), '2026-12-03');
  assert.equal(dayOf('מה יש לי ביום שלישי', '2026-12-01'), '2026-12-08', 'יום בשבוע — הקרוב שעוד לא היה');
  assert.equal(dayOf('מה יש לי ב-4.12?', '2026-12-01'), '2026-12-04');
  assert.equal(dayOf('מה יש לי ב-3.1', '2026-12-01'), '2027-01-03');
  assert.equal(dayOf('מה יש לי היום?', '2026-12-01'), null);
  assert.equal(dayOf('מה יש לי השבוע?', '2026-12-01'), null);
});

test('בבוט: "מה יש לי מחר?" — הפגישות של מחר מהיומן (ולא רשימת המשימות)', async (t) => {
  const WhatsApp = require('../../../server/integrations/whatsapp');
  const Bot = require('../../../server/whatsapp/wa-bot');
  Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
  user({ role: 'employee', email: 'cc9@example.test', phone: '972509500099' });
  const { ai } = setup(t, { items: [ev('t1', 'סיור באתר הגפן', '2026-12-02T07:00:00Z', '2026-12-02T08:00:00Z'), ev('t2', 'היום', '2026-12-01T12:00:00Z', '2026-12-01T13:00:00Z')] });
  const wa = [];
  t.mock.method(WhatsApp, 'call', async (ch, method, opts) => { wa.push({ method, body: opts?.body }); return { idMessage: 'x' }; });
  await Bot._internal.handleDirect({ phone: '972509500099', chatId: '972509500099@c.us', text: 'מה יש לי מחר?', id: `cc${Math.random()}` });
  const text = wa.filter((c) => c.method !== 'sendReaction').map((c) => c.body?.message ?? c.body?.body ?? '').join('\n');
  assert.match(text, /סיור באתר הגפן/);
  assert.doesNotMatch(text, /\*היום\*/);
  assert.equal(ai.calls.filter((c) => c.opts.feature === 'meetings.calendar_chat').length, 0, 'בלי AI');
});

test('קביעה נכשלה ב-Google: לעובד הודעה כללית, בלי השגיאה הגולמית; הפרטים נשמרים ביומן (result)', async (t) => {
  const u = user({ role: 'employee', email: 'cc-err@example.test' });
  setup(t, { understand: [{ intent: 'create', from_date: '2026-12-02', time: '10:00', minutes: 30, title: 'בדיקה' }] });
  const actor = actorOf(u);
  const r = await CalendarChat.answer(actor, 'תקבע לי פגישה מחר ב-10 על בדיקה');
  Gmail.googleCall.mock.mockImplementation(async () => { throw new Error('Google החזיר 500: {"error":{"code":500,"message":"backendError"}}'); });
  const done = await CalendarChat.reply(actor, r.draft, 'כן ✅');
  assert.equal(done.error, true);
  assert.match(done.text, /לא הצלחתי לקבוע את הפגישה/);
  assert.doesNotMatch(done.text, /Google|backendError|500/);
  assert.match(done.result, /backendError/);
});

test('cleanTitle — בלי תווי bidi גולמיים בקוד המקור', () => {
  const src = require('node:fs').readFileSync(require.resolve('../../../server/meetings/calendar-chat'), 'utf8');
  assert.doesNotMatch(src, /[‪-‮⁦-⁩]/);
});
