'use strict';
/**
 * 🔒 סריקת אבטחה 01.12.26: "הפגישה נדחתה ל-10" — תקלה ב-Google (או באג) נשלחה לעובד כמו שהיא, כולל תשובת ה-API הגולמית.
 * לפי CLAUDE.md: לעובד — רק מה שהוא יכול לפתור (‎MeetingError‎); הפרטים הטכניים — ליומן הבוט.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../priority/helpers');
const { BTN } = require('../../../server/whatsapp/wa-ui');
const { Meetings } = require('../../../server/meetings');

H.setup();

const DRAFT = { kind: 'calendar_move', self: true, title: 'פגישה שבועית', eventId: 'ev1' };
const RAW = 'Google החזיר 500: {"error":{"code":500,"message":"backendError internal-detail-xyz"}}';

test('"כן" להזזת פגישה — תקלה טכנית לא נשלחת לעובד, ונרשמת ביומן הבוט', async (t) => {
  H.at(t);
  const u = H.worker();
  t.mock.method(Meetings, 'moveAsk', async () => ({ text: 'להזיז את *פגישה שבועית* ל-10:00?', draft: DRAFT }));
  t.mock.method(Meetings, 'moveConfirm', async () => { throw new Error(RAW); });
  const { say } = H.chat(t, u);
  await say('הפגישה נדחתה ל 10');
  const r = await say(BTN.yes);
  assert.match(r.text, /לא הצלחתי להזיז את הפגישה/);
  assert.doesNotMatch(r.text, /Google החזיר|internal-detail-xyz|backendError/);
  const row = H.D.get("SELECT result FROM wa_log WHERE user_id = ? AND action = 'calendar_move' ORDER BY id DESC LIMIT 1", u.id);
  assert.match(row.result, /internal-detail-xyz/);
});

test('"כן" להזזת פגישה — שגיאה שהעובד יכול לפתור (MeetingError) נשלחת לו כמו שהיא', async (t) => {
  H.at(t);
  const u = H.worker();
  t.mock.method(Meetings, 'moveAsk', async () => ({ text: 'להזיז את *פגישה שבועית* ל-10:00?', draft: DRAFT }));
  t.mock.method(Meetings, 'moveConfirm', async () => { throw new Meetings.MeetingError('אינך המארגן/ת של הפגישה הזו', 403); });
  const { say } = H.chat(t, u);
  await say('הפגישה נדחתה ל 10');
  const r = await say(BTN.yes);
  assert.match(r.text, /אינך המארגן\/ת של הפגישה הזו/);
});

test('"הפגישה נדחתה" — תקלה בקריאת היומן לא נשלחת לעובד כמו שהיא', async (t) => {
  H.at(t);
  const u = H.worker();
  t.mock.method(Meetings, 'moveAsk', async () => { throw new TypeError("Cannot read properties of undefined (reading 'title')"); });
  const { say } = H.chat(t, u);
  const r = await say('הפגישה נדחתה ל 10');
  assert.doesNotMatch(r.text, /Cannot read properties|TypeError/);
});

test('"מתי הפגישה שלי עם …?" — תקלה בקריאת היומן לא נשלחת לעובד כמו שהיא, ונרשמת ביומן הבוט', async (t) => {
  H.at(t);
  const u = H.worker();
  t.mock.method(Meetings, 'whenAnswer', async () => { throw new Error(RAW); });
  const { say } = H.chat(t, u);
  const r = await say('מתי הפגישה שלי עם ידלין?');
  assert.match(r.text, /לא הצלחתי לקרוא את היומן כרגע/);
  assert.doesNotMatch(r.text, /Google החזיר|internal-detail-xyz/);
  const row = H.D.get("SELECT result FROM wa_log WHERE user_id = ? AND action = 'calendar_when' ORDER BY id DESC LIMIT 1", u.id);
  assert.match(row.result, /internal-detail-xyz/);
});
