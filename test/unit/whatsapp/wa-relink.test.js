'use strict';
/**
 * 🔌 06.12.26: הבוט חובר מחדש והוציא מלא הודעות בבת אחת (מה שנשלח כשהיה מנותק חיכה בתור של Green API) —
 * סכנת חסימה. עכשיו: מנותק — לא שולחים; בחיבור מחדש — התור של Green API ו-‎wa_outbox‎ מתנקים;
 * הודעה נכנסת ישנה — לא נענית.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('../../helpers/db');
const D = require('../../../server/core/db');
const Fakes = require('../../fakes');
const Base = require('../../../server/whatsapp/wa-base');
const Bot = require('../../../server/whatsapp/wa-bot');
const WhatsApp = require('../../../server/integrations/whatsapp');

boot();
// 🔇 "חובר מחדש" נכתב ללוג, והניקוי של Green API רץ ברקע: פלט שיוצא אחרי שהבדיקה נגמרה משבש את הערוץ למריץ
// הבדיקות ("Unable to deserialize cloned data", לסירוגין בריצה המלאה — 07.12.26). לכן: בלי לוג, ומחכים לניקוי
console.log = () => {};
console.error = () => {};
/** הניקוי שברקע (‎clearMessagesQueue‎) — מסתיים כל עוד הזיוף של וואטסאפ פעיל */
const settle = () => new Promise((r) => setImmediate(r)).then(() => new Promise((r) => setImmediate(r)));
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });

test('מנותק — לא קוראים ל-sendMessage בכלל (שלא ייכנס לתור של Green API)', async (t) => {
  const wa = Fakes.whatsapp(t);
  Base.setState('notAuthorized');
  await assert.rejects(Base.sendText('972501111111@c.us', 'שלום'), /לא מחובר/);
  await assert.rejects(Base.sendButtons('972501111111@c.us', 'שלום', ['כן ✅']), /לא מחובר/);
  assert.equal(wa.calls.filter((c) => /^send/.test(c.method)).length, 0);
});

test('חיבור מחדש — מנקה את התור של Green API ואת ההודעות שנדחו; אחר כך שולחים רגיל', async (t) => {
  const wa = Fakes.whatsapp(t);
  Base.setState('notAuthorized');
  D.run('INSERT INTO wa_outbox (user_id, chat_id, text, created_at) VALUES (?,?,?,?)', 1, '972501111111@c.us', 'קיבלת משימה', D.nowIso());
  Base.setState('authorized');
  await settle();
  assert.ok(wa.calls.some((c) => c.method === 'clearMessagesQueue'));
  assert.equal(D.get('SELECT COUNT(*) AS n FROM wa_outbox').n, 0);
  assert.ok(await Base.sendText('972501111111@c.us', 'שלום'));
});

test('מצב לא ידוע (לפני בדיקה) — לא חוסם; מחובר שוב ושוב — לא מנקה כל פעם', async (t) => {
  const wa = Fakes.whatsapp(t);
  Base.setState('authorized');
  await settle();
  wa.clear();
  Base.setState('authorized');
  await settle();
  assert.ok(!wa.calls.some((c) => c.method === 'clearMessagesQueue'));
  Base.setState('unknown');
  assert.ok(await Base.sendText('972501111111@c.us', 'שלום'));
  Base.setState('authorized');
  await settle();                                // הניקוי של החיבור מחדש — לפני שהזיוף מוסר
});

test('הודעה נכנסת ישנה (נכתבה כשהבוט היה מנותק) — לא נענית', () => {
  const now = Date.now();
  assert.equal(Base.staleIncoming(Math.floor(now / 1000) - 30, now), false);
  assert.equal(Base.staleIncoming(Math.floor(now / 1000) - 3600, now), true);
  assert.equal(Base.staleIncoming(undefined, now), false);
});

test('וואטסאפ אישי של עובד שלא מקושר — לא שולחים', async (t) => {
  const wa = Fakes.whatsapp(t);
  t.mock.method(D, 'get', (sql, ...a) => (/user_channels/.test(sql) ? { instance_id: '1', api_token: 'x', state: 'notAuthorized' } : D.get.mock.original(sql, ...a)));
  await assert.rejects(WhatsApp.send(1, '0501111111', 'שלום'), /לא מחובר/);
  assert.equal(wa.calls.length, 0);
});
