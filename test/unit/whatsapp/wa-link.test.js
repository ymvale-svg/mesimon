'use strict';
/**
 * 📵 הבוט לא מחובר לוואטסאפ — מייל למנהלי המערכת: ניתוק מיד, תקלה אחרת אחרי 10 דקות,
 * תזכורת כל 6 שעות, ומייל אחד כשהבוט חוזר.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const WhatsApp = require('../../../server/integrations/whatsapp');
const Mailer = require('../../../server/integrations/mailer');
const Bot = require('../../../server/whatsapp/wa-bot');
const L = require('../../../server/whatsapp/wa-link');

boot();
const MIN = 60 * 1000;
const T0 = Date.parse('2026-12-06T08:00:00Z');
const reset = () => D.setSetting(L.KEY, null);

test('ניתוק (notAuthorized) — התראה מיד, עם מה לעשות', () => {
  reset();
  const a = L.note('notAuthorized', T0);
  assert.match(a.subject, /לא מחובר/);
  assert.match(a.text, /נותק מוואטסאפ/);
  assert.match(a.text, /הצגת QR לקישור/);
  assert.match(a.text, /מכשירים מקושרים/);
  assert.equal(L.isDown(), true);
  assert.equal(L.note('notAuthorized', T0 + 30 * MIN), null, 'אותה תקלה — בלי התראה חוזרת מיד');
});

test('תקלה אחרת (Green API לא עונה) — רק אם היא נמשכת 10 דקות', () => {
  reset();
  assert.equal(L.note('error', T0), null);
  assert.equal(L.note('error', T0 + 5 * MIN), null);
  assert.equal(L.isDown(), false, 'עוד לא דווח');
  const a = L.note('error', T0 + 10 * MIN);
  assert.match(a.text, /Green API/);
  assert.equal(L.isDown(), true);
});

test('תקלה רגעית שחלפה לפני 10 דקות — בלי שום מייל', () => {
  reset();
  assert.equal(L.note('sleepMode', T0), null);
  assert.equal(L.note('authorized', T0 + 4 * MIN), null);
  assert.equal(L.note('sleepMode', T0 + 20 * MIN), null, 'הספירה מתחילה מחדש');
});

test('"starting" / "unknown" אינם תקלה ואינם חזרה', () => {
  reset();
  L.note('notAuthorized', T0);
  assert.equal(L.note('starting', T0 + MIN), null);
  assert.equal(L.note('unknown', T0 + 2 * MIN), null);
  assert.equal(L.isDown(), true);
});

test('תזכורת כל 6 שעות, ומייל אחד כשהבוט חוזר', () => {
  reset();
  L.note('notAuthorized', T0);
  assert.equal(L.note('notAuthorized', T0 + 5 * 60 * MIN), null);
  const again = L.note('notAuthorized', T0 + 6 * 60 * MIN);
  assert.match(again.subject, /עדיין לא מחובר/);
  assert.match(again.text, /זה נמשך מ-/);
  const back = L.note('authorized', T0 + 6 * 60 * MIN + 30 * MIN);
  assert.match(back.subject, /חזר לפעול/);
  assert.match(back.text, /כ-7 שעות/);
  assert.equal(L.isDown(), false);
  assert.equal(L.note('authorized', T0 + 7 * 60 * MIN), null, 'מחובר בלי תקלה — שקט');
});

test('מצב שהחמיר לניתוק בזמן תקלה — התראה מיד', () => {
  reset();
  L.note('error', T0);
  L.note('error', T0 + 10 * MIN);
  const a = L.note('notAuthorized', T0 + 20 * MIN);
  assert.ok(a);
  assert.match(a.text, /הצגת QR/);
});

test('deliver — מייל לכל מנהל פעיל עם כתובת, והתראה במשימון', async (t) => {
  t.mock.method(console, 'error', () => {});
  const admin = user({ role: 'admin', status: 'active' });
  const member = user({ role: 'member', status: 'active' });
  const sent = [];
  const n = await L.deliver({ subject: '⚠️ בדיקה', text: 'שורה\n_הערה_' }, { send: async (m) => { sent.push(m); }, mailOn: () => true });
  assert.ok(n >= 1);
  const mine = sent.find((m) => m.to === admin.email);
  assert.ok(mine, 'המנהל קיבל מייל');
  assert.equal(mine.subject, '⚠️ בדיקה');
  assert.equal(mine.text, 'שורה\nהערה');
  assert.match(mine.html, /dir="rtl"/);
  assert.equal(mine.urgent, true);
  assert.equal(sent.some((m) => m.to === member.email), false, 'עובד רגיל — לא');
  assert.ok(D.get("SELECT id FROM notifications WHERE target_id = ? AND title = '⚠️ בדיקה'", admin.id), 'גם התראה במשימון');
});

test('הסבב: בודק את Green API פעם ב-5 דקות ושולח מייל כשהבוט מנותק', async (t) => {
  reset();
  t.mock.method(console, 'error', () => {});
  Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
  D.setSetting('wa_bot_enabled', true);
  const admin = user({ role: 'superadmin', status: 'active' });
  const calls = [];
  t.mock.method(WhatsApp, 'call', async (ch, method) => { calls.push(method); return { stateInstance: 'notAuthorized' }; });
  const mails = [];
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (m) => { mails.push(m); });
  const now = Date.now() + 24 * 60 * MIN;
  await Bot._internal.linkTick(now);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual([...new Set(calls)], ['getStateInstance'], 'בדיקה בלבד — בלי setSettings');
  assert.equal(calls.length, 2, 'בדיקה, ובדיקה חוזרת לפני שהמייל יוצא');
  assert.ok(mails.some((m) => m.to === admin.email && /לא מחובר/.test(m.subject)));
  await Bot._internal.linkTick(now + MIN);
  assert.equal(calls.length, 2, 'לא לפני 5 דקות');
});

test('הבוט כבוי בהגדרות — לא בודקים ולא מתריעים', async (t) => {
  reset();
  D.setSetting('wa_bot_enabled', false);
  t.after(() => D.setSetting('wa_bot_enabled', true));
  const calls = [];
  t.mock.method(WhatsApp, 'call', async (ch, method) => { calls.push(method); return { stateInstance: 'notAuthorized' }; });
  await Bot._internal.linkTick(Date.now() + 100 * 24 * 60 * MIN);
  assert.equal(calls.length, 0);
  assert.equal(L.isDown(), false);
});

// 🔁 בודקים שוב רגע לפני ששולחים (סקירה 33: ניתוק של כמה דקות ← מייל "לא מחובר" שעה וחצי אחר כך, כשהבוט כבר היה מחובר)
test('לפני התראה ראשונה — בודקים שוב; הבוט כבר מחובר — בלי מייל, ובלי "חזר לפעול" אחר כך', async () => {
  reset();
  const a = L.note('notAuthorized', T0);
  assert.ok(a);
  assert.equal(await L.confirm(a, async () => 'authorized', T0 + MIN), null);
  assert.equal(L.isDown(), false, 'לא נשלחה התראה — אין תקלה פתוחה');
  assert.equal(L.note('authorized', T0 + 2 * MIN), null, 'בלי "חזר לפעול" על משהו שלא דווח');
});

test('לפני תזכורת — בודקים שוב; הבוט כבר מחובר — במקום התזכורת: "חזר לפעול"', async () => {
  reset();
  L.note('notAuthorized', T0);
  const again = L.note('notAuthorized', T0 + 6 * 60 * MIN);
  const r = await L.confirm(again, async () => 'authorized', T0 + 6 * 60 * MIN);
  assert.match(r.subject, /חזר לפעול/);
  assert.equal(L.isDown(), false);
});

test('הבדיקה החוזרת עדיין מראה תקלה (או נכשלה) — ההתראה יוצאת כמו שהיא', async () => {
  reset();
  const a = L.note('notAuthorized', T0);
  assert.equal(await L.confirm(a, async () => 'notAuthorized', T0), a);
  reset();
  const b = L.note('notAuthorized', T0);
  assert.equal(await L.confirm(b, async () => { throw new Error('timeout'); }, T0), b);
  assert.equal(L.isDown(), true);
});

test('תקלה שלא נראתה שוב זמן רב — הספירה של 10 הדקות מתחילה מחדש', () => {
  reset();
  assert.equal(L.note('error', T0), null);
  // שעה וחצי בלי תצפית (לא "מחובר" ולא תקלה) — רגע תקלה אחד לא מספיק להתראה
  assert.equal(L.note('error', T0 + 90 * MIN), null);
  assert.equal(L.isDown(), false);
  assert.ok(L.note('error', T0 + 100 * MIN), 'נמשכת 10 דקות מהתצפית החדשה — התראה');
});

test('הסבב: ניתוק רגעי שכבר חלף בבדיקה החוזרת — בלי מייל', async (t) => {
  reset();
  t.mock.method(console, 'error', () => {});
  Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
  D.setSetting('wa_bot_enabled', true);
  user({ role: 'superadmin', status: 'active' });
  const states = ['notAuthorized', 'authorized'];
  t.mock.method(WhatsApp, 'call', async () => ({ stateInstance: states.shift() ?? 'authorized' }));
  const mails = [];
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (m) => { mails.push(m); });
  await Bot._internal.linkTick(Date.now() + 200 * 24 * 60 * MIN);
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
  assert.equal(mails.length, 0);
  assert.equal(L.isDown(), false);
});
