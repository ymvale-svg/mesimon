'use strict';
/**
 * 🎥 "תוציא סיכום ישיבה" / "ישיבה שסיימנו לפני כמה דקות בעניין קרית אתא" (סקירה 16.12.26): הבוט ענה "מצאתי 77 הקלטות",
 * ואחר כך "לא מצאתי הקלטה" על פגישה שהסתיימה לפני כמה דקות — ההקלטה עוד לא הגיעה מ-Zoom. "ישיבה שהתחילה ב-18:00" חיפשה
 * ביומן פגישה עם "ישיבה".
 * עכשיו: בלי נושא — שלוש האחרונות, בלי "מצאתי 77"; פגישה של היום שהסתיימה זה עתה ואין לה הקלטה — "ההקלטה עוד לא הגיעה";
 * "ישיבה" / "פגישה" / "זום" לבד אינן מילת חיפוש ביומן.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user } = require('../../helpers/db');
const Auth = require('../../../server/core/auth');
const Zoom = require('../../../server/integrations/zoom');
const Store = require('../../../server/meetings/timeless-store');
const Calendar = require('../../../server/meetings/calendar');
const CalendarChat = require('../../../server/meetings/calendar-chat');
const WaMenu = require('../../../server/whatsapp/wa-menu');

boot();

const MIN = 60 * 1000;
const ilDay = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(ms));
const rec = (i, start) => ({ uuid: `u${i}`, meetingId: `${i}`, topic: `פגישה ${i}`, start, minutes: 30, host: { name: '', email: '' }, files: [{ id: `f${i}`, kind: 'video', ready: true }], meeting: null });
const ev = (title, startMs, endMs, extra = {}) => ({ id: `ev-${title}`, title, start: new Date(startMs).toISOString(), end: new Date(endMs).toISOString(), allDay: false, zoomLink: 'https://zoom.us/j/1', people: [], organizer: {}, ...extra });

test('"סיכום ישיבה" בלי נושא — שלוש ההקלטות האחרונות, בלי "מצאתי 77"', async (t) => {
  const actor = Auth.loadActor('user', user({ role: 'employee', full_name: 'גלעד אחרונות', email: 'gilad-last@corp.test' }).id);
  const now = Date.now();
  t.mock.method(Zoom, 'recordingsFor', async () => ({ all: false, hosts: 1, errors: [], recordings: Array.from({ length: 9 }, (_, i) => rec(i, new Date(now - (i + 1) * 86400000).toISOString())) }));
  t.mock.method(Store, 'list', async () => []);
  t.mock.method(Calendar, 'eventsForDay', async () => ({ connected: true, events: [] }));
  const r = await WaMenu.recordingReply(actor, '', '');
  assert.equal(r.found, true);
  assert.doesNotMatch(r.text, /מצאתי 9/);
  assert.match(r.text, /ההקלטות האחרונות/);
  assert.equal((r.text.match(/🎥/g) ?? []).length, 3);
});

test('פגישה של היום שהסתיימה לפני כמה דקות ואין לה הקלטה — "ההקלטה עוד לא הגיעה מ-Zoom", לא "לא מצאתי"', async (t) => {
  const actor = Auth.loadActor('user', user({ role: 'employee', full_name: 'גלעד עכשיו', email: 'gilad-now@corp.test' }).id);
  const now = Date.now();
  t.mock.method(Zoom, 'recordingsFor', async () => ({ all: false, hosts: 1, errors: [], recordings: [] }));
  t.mock.method(Store, 'list', async () => []);
  t.mock.method(Calendar, 'eventsForDay', async () => ({ connected: true, events: [ev('ישיבת תכנון קרית אתא', now - 50 * MIN, now - 8 * MIN)] }));
  const r = await WaMenu.recordingReply(actor, 'קרית אתא', ilDay(now));
  assert.doesNotMatch(r.text, /לא מצאתי הקלטה/);
  assert.match(r.text, /ישיבת תכנון קרית אתא/);
  assert.match(r.text, /עוד לא הגיעה/);
});

test('"זום" / "ישיבה" לבד, בלי הקלטה עדיין — הפגישה האחרונה של היום שהסתיימה', async (t) => {
  const actor = Auth.loadActor('user', user({ role: 'employee', full_name: 'גלעד זום', email: 'gilad-zoom@corp.test' }).id);
  const now = Date.now();
  t.mock.method(Zoom, 'recordingsFor', async () => ({ all: false, hosts: 1, errors: [], recordings: [] }));
  t.mock.method(Store, 'list', async () => []);
  t.mock.method(Calendar, 'eventsForDay', async () => ({ connected: true, events: [ev('סטטוס שבועי', now - 40 * MIN, now - 5 * MIN)] }));
  for (const q of ['זום', 'ישיבה']) {
    const r = await WaMenu.recordingReply(actor, q, ilDay(now));
    assert.match(r.text, /סטטוס שבועי/, q);
    assert.match(r.text, /עוד לא הגיעה/, q);
  }
});

test('בלי פגישה שהסתיימה היום — "לא מצאתי" כמו קודם', async (t) => {
  const actor = Auth.loadActor('user', user({ role: 'employee', full_name: 'גלעד ריק', email: 'gilad-none@corp.test' }).id);
  t.mock.method(Zoom, 'recordingsFor', async () => ({ all: false, hosts: 1, errors: [], recordings: [] }));
  t.mock.method(Store, 'list', async () => []);
  t.mock.method(Calendar, 'eventsForDay', async () => ({ connected: true, events: [] }));
  const r = await WaMenu.recordingReply(actor, 'קרית אתא', ilDay(Date.now()));
  assert.equal(r.found, false);
  assert.match(r.text, /לא מצאתי הקלטה/);
});

test('ביומן: "ישיבה" / "פגישה" / "זום" לבד אינן מילת חיפוש', () => {
  const { matcher } = CalendarChat._internal;
  const e = ev('סטטוס בדק', Date.now(), Date.now());
  for (const q of ['ישיבה', 'הישיבה', 'פגישה', 'זום', 'ישיבת זום']) assert.equal(matcher(q)(e), true, q);
  assert.equal(matcher('ישיבה קרית אתא')(e), false);
});
