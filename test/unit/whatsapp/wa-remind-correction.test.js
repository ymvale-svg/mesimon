'use strict';
/**
 * סקירה לילית 17.12.26: "תזכיר אותי לטפל בכל מיני הוראות קבע" ← תזכורת למחר 08:30, ומיד אחריה "לא תזכיר היום" —
 * נרשמה תזכורת *חדשה* בשם "לא תזכיר היום". הכוונה: להזכיר היום, לא מחר.
 * עכשיו: תיקון קצר של המועד מיד אחרי שנרשמה תזכורת — משנה (או מבטל) את אותה תזכורת, ולא נרשמת תזכורת חדשה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Auth = require('../../../server/core/auth');
const W = require('../../../server/core').Workdays;
const Bot = require('../../../server/whatsapp/wa-bot');
const Reminders = require('../../../server/whatsapp/reminders');
const Fakes = require('../../fakes');

boot();
D.setSetting('bot_pilot', false);
D.setSetting('wa_actions', {});

const HOUR = 60 * 60 * 1000;
const ilDay = (iso) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(iso));
const ilHour = (iso) => new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(iso));

/** תזכורת שהבוט רשם עכשיו — למחר ב-08:30 */
async function setTomorrow(t, u, actor) {
  Fakes.claude(t, () => ({ text: 'לטפל בכל מיני הוראות קבע', date: '', time: '', place: '', on: '' }));
  const r = await Bot._internal.converse(u, actor, 'תזכיר אותי לטפל בכל מיני הוראות קבע', Bot._internal.chatOf(u.id));
  assert.equal(r.action, 'reminders');
  const row = D.get('SELECT * FROM reminders WHERE user_id = ?', u.id);
  assert.equal(ilDay(row.due_at), W.addDays(W.todayIL(), 1));
  return row;
}

test('"לא תזכיר היום" מיד אחרי תזכורת למחר — אותה תזכורת עוברת להיום, ולא נרשמת תזכורת חדשה', async (t) => {
  const u = user({ role: 'employee' });
  const actor = Auth.loadActor('user', u.id);
  const row = await setTomorrow(t, u, actor);
  Fakes.claude(t, () => { throw new Error('לא אמור לפנות ל-AI על תיקון מועד'); });
  const r = await Bot._internal.converse(u, actor, 'לא תזכיר היום', Bot._internal.chatOf(u.id));
  assert.equal(r.action, 'reminders');
  const all = D.all("SELECT * FROM reminders WHERE user_id = ? AND status = 'active'", u.id);
  assert.equal(all.length, 1, 'לא נרשמה תזכורת חדשה');
  assert.equal(all[0].id, row.id);
  assert.equal(all[0].text, 'לטפל בכל מיני הוראות קבע');
  assert.ok(!all.some((x) => /תזכיר/.test(x.text)), 'משפט התיקון לא נשמר כתזכורת');
  const due = new Date(all[0].due_at).getTime();
  assert.ok(due > Date.now() && due <= Date.now() + 2 * HOUR, 'היום, בקרוב');
  assert.match(r.reply, /היום|⏰/);
  assert.ok(r.reply.includes(ilHour(all[0].due_at)), 'התשובה אומרת את השעה');
});

test('"בעוד שעה" / "ב-14:00" / "תבטל" מיד אחרי תזכורת — משנים או מבטלים אותה', async (t) => {
  const u = user({ role: 'employee' });
  const actor = Auth.loadActor('user', u.id);
  const row = await setTomorrow(t, u, actor);
  Fakes.claude(t, () => { throw new Error('לא אמור לפנות ל-AI'); });

  await Bot._internal.converse(u, actor, 'בעוד שעה', Bot._internal.chatOf(u.id));
  let r = D.get('SELECT * FROM reminders WHERE id = ?', row.id);
  assert.ok(Math.abs(new Date(r.due_at).getTime() - (Date.now() + HOUR)) < 5 * 60000);

  await Bot._internal.converse(u, actor, 'לא, מחר ב-14:00', Bot._internal.chatOf(u.id));
  r = D.get('SELECT * FROM reminders WHERE id = ?', row.id);
  assert.equal(ilDay(r.due_at), W.addDays(W.todayIL(), 1));
  assert.equal(ilHour(r.due_at), '14:00');

  const out = await Bot._internal.converse(u, actor, 'תבטל', Bot._internal.chatOf(u.id));
  assert.equal(D.get('SELECT status FROM reminders WHERE id = ?', row.id).status, 'cancelled');
  assert.match(out.reply, /ביטלתי/);
  assert.equal(D.get('SELECT COUNT(*) AS n FROM reminders WHERE user_id = ?', u.id).n, 1);
});

test('תזכורת חדשה עם נושא — עדיין תזכורת חדשה; ותיקון אחרי יותר מ-10 דקות — לא נוגע בישנה', async (t) => {
  assert.equal(Reminders.isCorrection('תזכיר לי היום להתקשר לאבי'), false);
  assert.equal(Reminders.isCorrection('לא תזכיר היום'), true);
  assert.equal(Reminders.isCorrection('לא מחר'), true);
  const u = user({ role: 'employee' });
  const actor = Auth.loadActor('user', u.id);
  const row = await setTomorrow(t, u, actor);
  D.run('UPDATE reminders SET created_at = ? WHERE id = ?', new Date(Date.now() - 30 * 60000).toISOString(), row.id);
  assert.equal(Reminders.correct(u.id, 'לא תזכיר היום'), null);
});
