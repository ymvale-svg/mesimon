'use strict';
/**
 * 📅 עותק ‎.ics‎ של פגישה שנקבעה — לבעל היומן, כדי שתופיע גם ב-Outlook (עובד/ת דיווח/ה ב-30.11.2026
 * שפגישה שנקבעה ממשימה לא מופיעה ביומן Outlook). בלי רשת: ‎Gmail.googleCall‎ ו-‎Mailer.send‎ מוחלפים.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { user, D } = require('../../helpers/db');
const { Gmail, Mailer } = require('../../../server/integrations');
const { Meetings, MeetingIcs } = require('../../../server/meetings');

const row = (over = {}) => ({
  id: 7, title: 'סקירה, שלב ב; עם ספק', notes: 'שורה 1\nשורה 2', location_type: 'place', location: 'המשרד',
  start_at: '2026-12-20T08:00:00.000Z', end_at: '2026-12-20T08:30:00.000Z', ...over
});

function fakes(t) {
  const sent = [];
  const google = [];
  t.mock.method(Gmail, 'has', () => true);
  t.mock.method(Gmail, 'googleCall', async (userId, url, query, opts) => {
    google.push({ url, query, opts });
    return { id: 'ev77', iCalUID: 'ev77@google.com', etag: '"1"' };
  });
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (msg) => { sent.push(msg); return '<id@x>'; });
  return { sent, google };
}

const tick = () => new Promise((r) => setImmediate(r));

test('ics: אותו UID של Google, זמנים ב-UTC, בריחה של תווים, PUBLISH בלי מארגן', () => {
  const ics = MeetingIcs.buildIcs(row(), { id: 'ev1', iCalUID: 'abc@google.com' }, { now: Date.parse('2026-12-17T10:00:00Z') });
  const unfolded = ics.replace(/\r\n /g, '');
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/);
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.match(unfolded, /\r\nMETHOD:PUBLISH\r\n/);
  assert.match(unfolded, /\r\nUID:abc@google\.com\r\n/);
  assert.match(unfolded, /\r\nDTSTART:20261220T080000Z\r\n/);
  assert.match(unfolded, /\r\nDTEND:20261220T083000Z\r\n/);
  assert.match(unfolded, /\r\nSUMMARY:סקירה\\, שלב ב\\; עם ספק\r\n/);
  assert.match(unfolded, /\r\nDESCRIPTION:שורה 1\\nשורה 2\r\n/);
  assert.match(unfolded, /\r\nLOCATION:המשרד\r\n/);
  assert.doesNotMatch(ics, /ORGANIZER|ATTENDEE/);
});

test('ics: שורה ארוכה בעברית מקופלת ל-75 בתים בלי לחתוך אות', () => {
  const ics = MeetingIcs.buildIcs(row({ title: 'פגישה '.repeat(40) }), { iCalUID: 'u@google.com' });
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line) <= 75, line);
  assert.ok(!ics.includes('\uFFFD'));
  assert.ok(ics.replace(/\r\n /g, '').includes(`SUMMARY:${'פגישה '.repeat(40)}`));
});

test('כבוי כברירת מחדל: קביעת פגישה לא שולחת מייל', async (t) => {
  const me = user({ email: 'ics-off@eshel.test' });
  const actor = { type: 'user', id: me.id, role: 'member', email: me.email, name: me.full_name };
  const { sent, google } = fakes(t);
  assert.equal(D.DEFAULT_SETTINGS.meeting_outlook_ics, false);
  D.setSetting('meeting_outlook_ics', false);
  await Meetings.create(actor, { ownerId: me.id, title: 'ישיבה', start: new Date(Date.now() + 86400000).toISOString(), minutes: 30, attendees: [{ email: 'guest@x.co' }] });
  await tick();
  assert.equal(google.length, 1);
  assert.equal(sent.length, 0);
});

test('דלוק: בעל היומן מקבל קובץ הזמנה אחד; המוזמנים — רק מ-Google', async (t) => {
  const me = user({ email: 'ics-on@eshel.test', full_name: 'בעל היומן' });
  const actor = { type: 'user', id: me.id, role: 'member', email: me.email, name: me.full_name };
  const { sent, google } = fakes(t);
  D.setSetting('meeting_outlook_ics', true);
  t.after(() => D.setSetting('meeting_outlook_ics', false));
  await Meetings.create(actor, {
    ownerId: me.id, title: 'ישיבת צוות', start: new Date(Date.now() + 86400000).toISOString(), minutes: 45,
    // בעל היומן ברשימה — לא נכנס כמוזמן ולא מקבל הזמנה כפולה מ-Google
    attendees: [{ email: 'guest@x.co' }, { email: 'ICS-ON@eshel.test' }]
  });
  await tick();
  assert.equal(google[0].query.sendUpdates, 'all');
  assert.deepEqual(google[0].opts.body.attendees.map((a) => a.email), ['guest@x.co']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'ics-on@eshel.test');
  assert.match(sent[0].subject, /Outlook/);
  const [file] = sent[0].attachments;
  assert.equal(file.fileName, 'meeting.ics');
  assert.match(file.mime, /^text\/calendar/);
  const ics = file.buf.toString('utf8').replace(/\r\n /g, '');
  assert.match(ics, /\r\nUID:ev77@google\.com\r\n/);
  assert.match(ics, /\r\nSUMMARY:ישיבת צוות\r\n/);
});

test('דלוק, והשליחה נכשלה — הפגישה נקבעה בכל זאת', async (t) => {
  const me = user({ email: 'ics-fail@eshel.test' });
  const actor = { type: 'user', id: me.id, role: 'member', email: me.email, name: me.full_name };
  fakes(t);
  Mailer.send.mock.mockImplementation(async () => { throw new Error('SMTP down'); });
  t.mock.method(console, 'error', () => {});
  D.setSetting('meeting_outlook_ics', true);
  t.after(() => D.setSetting('meeting_outlook_ics', false));
  const r = await Meetings.create(actor, { ownerId: me.id, title: 'ישיבה', start: new Date(Date.now() + 86400000).toISOString(), minutes: 30 });
  await tick();
  assert.equal(r.meeting.status, 'scheduled');
  assert.equal(D.get('SELECT google_event_id FROM meetings WHERE id = ?', r.meeting.id).google_event_id, 'ev77');
});

test('בלי דואר במערכת — לא שולחים', async (t) => {
  t.mock.method(Mailer, 'isEnabled', () => false);
  D.setSetting('meeting_outlook_ics', true);
  t.after(() => D.setSetting('meeting_outlook_ics', false));
  const send = t.mock.fn(async () => {});
  assert.equal(await MeetingIcs.sendOwnerCopy(row(), { iCalUID: 'u@google.com' }, { email: 'a@eshel.test' }, { send }), false);
  assert.equal(send.mock.callCount(), 0);
});
