'use strict';
/**
 * 🎥 "תן לי הקלטת פגישה מיום חמישי בשעה 11 בזום על אלעד" (סקירה 8.12.26): הבוט ענה "לא מצאתי הקלטה מ-03.12" —
 * החיפוש בדק רק הקלטות Zoom ששמורות בחשבונות ה-Zoom של משימון, ולא פגישות Zoom שהוקלטו ב-Timeless (פגישה ביומן עם
 * קישור Zoom שלא נקבעה ממשימון). וגם: פגישת Zoom ממשימון שהעובד הוזמן אליה בכתובת העבודה שלו לא נחשבה שלו.
 * עכשיו: גם פגישות Timeless שהעובד רואה (ההרשאה של Timeless), וגם ההזמנה לכתובת העבודה. "לא מצאתי" — עם הסבר מה נבדק.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Auth = require('../../../server/core/auth');
const Zoom = require('../../../server/integrations/zoom');
const Store = require('../../../server/meetings/timeless-store');
const WaMenu = require('../../../server/whatsapp/wa-menu');

boot();
D.setSetting('public_url', 'https://mesimon.test');

const tlMeeting = (id, title, start) => ({ id, title, start, end: start, durationMinutes: 60, participants: ['ישראל וייל', 'אמיר רון'], audioId: null, status: 'completed' });

test('פגישת Zoom שהוקלטה ב-Timeless נמצאת לפי היום ולפי הנושא', async (t) => {
  const me = user({ role: 'employee', full_name: 'אמיר הקלטות', email: 'amir-rec@corp.test' });
  const actor = Auth.loadActor('user', me.id);
  t.mock.method(Zoom, 'recordingsFor', async () => ({ all: false, hosts: 0, recordings: [], errors: [] }));
  const calls = [];
  t.mock.method(Store, 'list', async (userId, from, to) => {
    calls.push({ userId, from, to });
    return [tlMeeting('tl-elad-1', 'ZOOM - מגרש 540 פרויקט אלעד', '2026-12-03T09:00:00.000Z')];
  });
  const r = await WaMenu.recordingReply(actor, 'אלעד', '2026-12-03');
  assert.equal(r.found, true, r.text);
  assert.match(r.text, /מגרש 540 פרויקט אלעד/);
  assert.match(r.text, /\?rec=tl-elad-1/);
  assert.deepEqual(calls[0], { userId: me.id, from: '2026-12-03', to: '2026-12-03' });
  const r2 = await WaMenu.recordingReply(actor, '', '2026-12-03');
  assert.equal(r2.found, true, 'גם בלי נושא — כל ההקלטות של היום');
});

test('אותה פגישה גם ב-Zoom וגם ב-Timeless — מוצגת פעם אחת (עם הווידאו של Zoom)', async (t) => {
  const me = user({ role: 'employee', full_name: 'אמיר כפול', email: 'amir-dup@corp.test' });
  const actor = Auth.loadActor('user', me.id);
  t.mock.method(Zoom, 'recordingsFor', async () => ({
    all: false, hosts: 1, errors: [],
    recordings: [{ uuid: 'u1', meetingId: '9', topic: 'פרויקט אלעד', start: '2026-12-03T09:01:00.000Z', minutes: 55, host: { name: '', email: '' }, files: [{ id: 'f1', kind: 'video', ready: true }], meeting: null }]
  }));
  t.mock.method(Store, 'list', async () => [tlMeeting('tl-elad-2', 'פרויקט אלעד', '2026-12-03T09:00:00.000Z')]);
  const r = await WaMenu.recordingReply(actor, 'אלעד', '2026-12-03');
  assert.equal(r.found, true);
  assert.doesNotMatch(r.text, /מצאתי 2/);
  assert.match(r.text, /api\/zoom\/recordings\/file/);
});

test('לא נמצא — התשובה אומרת מה נבדק', async (t) => {
  const me = user({ role: 'employee', full_name: 'אמיר ריק', email: 'amir-none@corp.test' });
  const actor = Auth.loadActor('user', me.id);
  t.mock.method(Zoom, 'recordingsFor', async () => ({ all: false, hosts: 0, recordings: [], errors: [] }));
  t.mock.method(Store, 'list', async () => []);
  const r = await WaMenu.recordingReply(actor, '', '2026-12-03');
  assert.equal(r.found, false);
  assert.match(r.text, /שקבעת או שהוזמנת/);
  assert.match(r.text, /Timeless/);
});

test('פגישת Zoom ממשימון שהעובד הוזמן אליה בכתובת העבודה — שלו', () => {
  const me = user({ role: 'employee', full_name: 'אמיר עבודה', email: 'amir-private@corp.test', work_email: 'amir-work@corp.test' });
  const actor = Auth.loadActor('user', me.id);
  const other = user({ role: 'employee', full_name: 'מארגן זום', email: 'org-zoom@corp.test' });
  D.run(`INSERT INTO meetings (created_by, owner_id, via_user_id, calendar_id, google_event_id, title, start_at, end_at, attendees, status, created_at, updated_at, zoom_meeting_id, zoom_user_id)
    VALUES (?,?,?,?,?,?,?,?,?,'scheduled',?,?,?,?)`, other.id, other.id, other.id, 'primary', 'ev-workmail', 'אלעד', D.nowIso(), D.nowIso(),
  JSON.stringify([{ email: 'amir-work@corp.test', name: 'אמיר' }]), D.nowIso(), D.nowIso(), '777001', 'zu-1');
  const scope = Zoom.recordingScope(actor);
  assert.ok(scope.meetingIds.has('777001'));
});
