'use strict';
/**
 * 📅 מסקירה 01.12.26: בתיאום פגישה (3 מועדים לאישור) העובדת כתבה "תקבע ליום רביעי, 9.12 בשעה 12:15, ותכתב שלום …,
 * בהמשך לשיחתנו קבעתי פגישה" — המועד כבר סוכם בטלפון. הבוט לא הבין, רק חזר על מה שנכתב, ולא נקבעה פגישה.
 * עכשיו: מועד שנכתב בטקסט (תאריך, ושעה אם נאמרה) — שאלת אישור "לקבוע ולשלוח הזמנה?", והנוסח שנכתב נכנס להזמנה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
boot();
const Auth = require('../../../server/core/auth');
const Meetings = require('../../../server/meetings/meetings');
const MeetCoord = require('../../../server/meetings/meeting-coord');

const NOW = '2026-12-01T05:00:00Z'; // 07:00 בישראל
// 2.12, 9.12, 16.12 בשעה 12:15 (שעון חורף: UTC+2)
const SLOTS = ['2026-12-02T10:15:00.000Z', '2026-12-09T10:15:00.000Z', '2026-12-16T10:15:00.000Z'].map((start) => ({ start }));

function setup(t) {
  const u = user({ role: 'employee' });
  t.mock.timers.enable({ apis: ['Date'], now: new Date(NOW) });
  const actor = Auth.loadActor('user', u.id);
  const id = Number(D.run(
    `INSERT INTO meet_coord (user_id, status, contact, prefs, slots, source, created_at) VALUES (?, 'review', ?, ?, ?, 'bot', ?)`,
    u.id, JSON.stringify({ name: 'ארז יועץ', email: 'erez@example.test', type: 'external' }),
    JSON.stringify({ topic: 'ייעוץ אקוסטיקה', minutes: 30, location_type: 'unspecified' }), JSON.stringify(SLOTS), D.nowIso()
  ).lastInsertRowid);
  return { actor, d: { kind: 'meet_coord', step: 'review', coordId: id }, id };
}

test('"תקבע ל-9.12 בשעה 12:15, ותכתב …" — שאלת אישור על המועד הזה, ו"כן" קובע עם הנוסח', async (t) => {
  const { actor, d, id } = setup(t);
  const r = await MeetCoord.answer(actor, d, 'תקבע ליום רביעי, 9.12 בשעה 12:15, ותכתב שלום ארז, בהמשך לשיחתנו קבעתי פגישה בנושא ייעוץ אקוסטיקה');
  assert.ok(r, 'הבקשה הובנה');
  assert.equal(r.draft.step, 'confirm_pick');
  assert.equal(r.draft.start, SLOTS[1].start);
  assert.match(r.text, /9\.12/);
  assert.match(r.text, /בהמשך לשיחתנו/);
  assert.ok(r.awaiting);

  const yes = await MeetCoord.answer(actor, r.draft, 'כן');
  assert.equal(yes.book, true);
  assert.equal(yes.start, SLOTS[1].start);

  t.mock.method(Meetings, 'availability', async () => ({ rows: [{ userId: actor.id, busy: [] }] }));
  let input = null;
  t.mock.method(Meetings, 'create', async (_a, inp) => { input = inp; return { meeting: { id: 1 } }; });
  const done = await MeetCoord.book(actor, id, yes.start);
  assert.match(done, /נקבע/);
  assert.match(input.notes, /בהמשך לשיחתנו קבעתי פגישה/);
});

test('"קבע ל-16.12" — תאריך בלי שעה — המועד מהרשימה; "לא" חוזר לרשימה', async (t) => {
  const { actor, d } = setup(t);
  const r = await MeetCoord.answer(actor, d, 'קבע ל-16.12');
  assert.equal(r.draft.step, 'confirm_pick');
  assert.equal(r.draft.start, SLOTS[2].start);
  const back = await MeetCoord.answer(actor, r.draft, 'לא');
  assert.equal(back.draft.step, 'review');
  assert.ok(back.awaiting);
});

test('"רק בבוקר" עדיין משנה את ההעדפה ולא נקרא כמועד', async (t) => {
  const { actor, d } = setup(t);
  t.mock.method(Meetings, 'suggest', async () => ({ slots: [] }));
  const r = await MeetCoord.answer(actor, d, 'רק בבוקר');
  assert.notEqual(r?.draft?.step, 'confirm_pick');
});
