'use strict';
/**
 * 🔐 "קבלת סחורה" ממי שמורשה לדרישת רכש אבל לא לקבלת סחורה (סקירה 13.12.26): הבקשה נפלה ל-AI הכללי, שהמציא הוראות —
 * "כתבו 'קבלת סחורה' עם פרטי הספק…", "שלחו שוב בהודעה אחת…", "פנו לתמיכה" — ושום דבר לא נפתח, שלוש פעמים.
 * עכשיו — תשובה ברורה בלי AI, והבקשה עוברת למנהל המערכת בבוט, בשם העובד (כמו דרישת רכש בלי הרשאה).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
// דרישת רכש — לכולם; קבלת סחורה — רק למנהלים
D.setSetting('wa_actions', { goods_receipt: { enabled: true, audience: 'managers' }, purchase_demand: { enabled: true, audience: 'all' } });

let seq = 0;
const say = (phone, text) => Bot._internal.handleDirect({ phone, chatId: `${phone}@c.us`, text, id: `grd${++seq}` });
const to = (wa, chatId) => wa.calls.filter((c) => c.body?.chatId === chatId).map((c) => c.body?.message ?? '').filter(Boolean);
const tick = () => new Promise((r) => setImmediate(r));
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
const admin = user({ full_name: 'מנהל המערכת', role: 'admin', phone: '972507710000' });

test('"קבלת סחורה" בלי הרשאה לקבלת סחורה — תשובה ברורה בלי AI, ומנהל המערכת מקבל את הבקשה', async (t) => {
  const wa = Fakes.whatsapp(t);
  const ai = Fakes.claude(t, () => ({ intent: 'other', reply: 'מה התקבל? כתבו קבלת סחורה עם פרטי הספק והפריטים בהודעה אחת', ready: false }));
  const u = user({ full_name: 'אלכס העובד', phone: '972507710001', role: 'employee' });
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), greetedOn: today() });
  await say(u.phone, 'קבלת סחורה');
  await tick();
  const toWorker = to(wa, `${u.phone}@c.us`).join('\n');
  assert.match(toWorker, /קבלת סחורה מהבוט לא פתוחה אצלך/);
  assert.doesNotMatch(toWorker, /פרטי הספק והפריטים/);
  assert.equal(ai.calls.filter((c) => c.kind === 'json').length, 0, 'בלי AI');
  const toAdmin = to(wa, `${admin.phone}@c.us`).join('\n');
  assert.match(toAdmin, /אלכס העובד/);
  assert.match(toAdmin, /קבלת סחורה/);
  // גם עם פרטים בהודעה — אותה תשובה; למנהל — פעם ביום
  await say(u.phone, 'קבלת סחורה מספק ברזל, 3 טון ברזל');
  await tick();
  assert.match(to(wa, `${u.phone}@c.us`).at(-1), /קבלת סחורה מהבוט לא פתוחה אצלך/);
  assert.equal(to(wa, `${admin.phone}@c.us`).length, 1);
});

test('שאלה על קבלת סחורה ("קיבלנו סחורה מהספק?") — לא נחסמת כבקשה', async (t) => {
  const wa = Fakes.whatsapp(t);
  Fakes.claude(t, () => ({ intent: 'other', reply: 'בודק', ready: false }));
  const u = user({ full_name: 'עובדת שואלת', phone: '972507710002', role: 'employee' });
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), greetedOn: today() });
  await say(u.phone, 'מה הסטטוס של קבלת הסחורה מאתמול?');
  await tick();
  assert.doesNotMatch(to(wa, `${u.phone}@c.us`).join('\n'), /לא פתוחה אצלך/);
});

test('מנהל (מורשה) — "קבלת סחורה" פותח קליטה כרגיל, בלי הודעת הרשאה', async (t) => {
  const wa = Fakes.whatsapp(t);
  Fakes.claude(t, () => ({ intent: 'other', reply: '', ready: false }));
  const m = user({ full_name: 'מנהל אתר', phone: '972507710003', role: 'manager' });
  Bot._internal.saveChat(m.id, { ...Bot._internal.chatOf(m.id), greetedOn: today() });
  await say(m.phone, 'קבלת סחורה');
  const all = to(wa, `${m.phone}@c.us`).join('\n');
  // נכנס לזרימת קבלת הסחורה (בבדיקות אין חיבור לפריוריטי — היא עונה על זה), לא להודעת ההרשאה
  assert.doesNotMatch(all, /לא פתוחה אצלך/);
  assert.match(all, /פריוריטי/);
});
