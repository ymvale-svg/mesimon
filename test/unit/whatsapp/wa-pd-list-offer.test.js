'use strict';
/**
 * 🛒 16.12.26 (נחמן, מורשה לדרישת רכש): רשימה ממוספרת בלי "דרישת רכש" נענתה מה-AI "שלח בהודעה אחת שמתחילה ב'דרישת רכש'",
 * ו"דריכת רכש" (אות שגויה) לא זוהה — וה-AI ענה "זה עדיין לא פתוח לך בבוט". עכשיו: אות שגויה ב"דרישת" פותחת דרישה,
 * ולמורשה — רשימת פריטים / תשובה על דרישת רכש מקבלת הצעה קבועה עם כפתור "דרישת רכש 🛒", בלי ניחוש של ה-AI.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');
const PurchaseDemand = require('../../../server/priority/purchase-demand');
const Paths = require('../../../server/core/paths');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', { purchase_demand: { enabled: true, audience: 'managers' } });

let seq = 0;
const say = (phone, text) => Bot._internal.handleDirect({ phone, chatId: `${phone}@c.us`, text, id: `pdl${++seq}` });
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
const greeted = (u) => Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), greetedOn: today() });
const LIST = '1. קרש 5/10 קוב 1\n2. דיקט 2.5/61\n3. מסמרים 6\n4. מסמרים 10\n5. סיליקון שקוף נגד גשם\n6. כבל חשמל לאור למכולה';

test('אות אחת שגויה ב"דרישת" לפני "רכש" — פותח דרישה', () => {
  for (const t of ['דריכת רכש', `דריכת רכש\n${LIST}`, 'דרישט רכש', 'אני רוצה דריכת רכש', 'דרישת רכש 🛒']) assert.ok(PurchaseDemand.isTrigger(t), t);
  for (const t of ['בריכת שחייה', 'פרישת רכב', 'דריכת רגל']) assert.ok(!PurchaseDemand.isTrigger(t), t);
});

test('מורשה שולח רשימת פריטים בלי "דרישת רכש" — הצעה עם כפתור, לא ההוראה של ה-AI', async (t) => {
  const wa = Fakes.whatsapp(t);
  Fakes.claude(t, () => ({ intent: 'other', reply: "כדי שזה ייפתח כדרישת רכש, שלח אותם בהודעה אחת שמתחילה ב'דרישת רכש'", ready: false }));
  const u = user({ full_name: 'עובד מורשה', phone: '972507810001', role: 'manager' });
  greeted(u);
  await say(u.phone, LIST);
  const all = wa.texts().join('\n');
  assert.match(all, /לפתוח דרישת רכש עם הפריטים האלה/);
  assert.doesNotMatch(all, /שמתחילה ב/);
  assert.ok(wa.buttons().flat().some((b) => JSON.stringify(b).includes('דרישת רכש 🛒')));
  // הכפתור פותח דרישה, וההודעה נרשמה כך שהפריטים ייכנסו אליה (‎chatItems‎)
  assert.ok(PurchaseDemand.opens('דרישת רכש 🛒'));
  const row = D.get("SELECT * FROM wa_log WHERE user_id = ? AND channel = 'private' ORDER BY id DESC LIMIT 1", u.id);
  assert.equal(row.action, 'other');
  assert.match(row.reply, /דרישת רכש/);
  assert.match(row.text, /קרש/);
});

test('מורשה, וה-AI ענה על דרישת רכש ("לא פתוח לך") — ההצעה במקום, לא "אין הרשאה"', async (t) => {
  const wa = Fakes.whatsapp(t);
  Fakes.claude(t, () => ({ intent: 'other', reply: 'נראה שדרישת הרכש לא נפתחה אצלך, כנראה כי זה עדיין לא פתוח לך בבוט.', ready: false }));
  const u = user({ full_name: 'עובד מורשה 2', phone: '972507810002', role: 'manager' });
  greeted(u);
  await say(u.phone, 'אוקיי, ומה עכשיו');
  const all = wa.texts().join('\n');
  assert.match(all, /לפתוח דרישת רכש/);
  assert.doesNotMatch(all, /לא פתוח לך/);
});

test('רשימת מטלות בלי כמויות — לא הצעה לדרישת רכש', async (t) => {
  const wa = Fakes.whatsapp(t);
  Fakes.claude(t, () => ({ intent: 'other', reply: 'אין לי פעולה לזה.', ready: false }));
  const u = user({ full_name: 'עובד מורשה 3', phone: '972507810003', role: 'manager' });
  greeted(u);
  await say(u.phone, '1. להתקשר לדני\n2. לשלוח מייל לספק');
  assert.deepEqual(wa.texts(), ['אין לי פעולה לזה.']);
});

test('לא מורשה — רשימת פריטים: בלי הצעה לדרישת רכש; "אין הרשאה" וכפתור לשלוח לרכש (סקירה 16.12.26)', async (t) => {
  const wa = Fakes.whatsapp(t);
  Fakes.claude(t, () => ({ intent: 'other', reply: 'קיבלתי.', ready: false }));
  const u = user({ full_name: 'עובד', phone: '972507810004', role: 'employee' });
  greeted(u);
  await say(u.phone, LIST);
  assert.ok(!wa.buttons().includes('דרישת רכש 🛒'), 'בלי הצעה לדרישת רכש');
  assert.deepEqual(wa.buttons(), ['לשלוח לרכש ✅']);
});

test('ההנחיה ל-AI: "אין הרשאה" רק כשהפעולה לא ברשימה של הכותב', () => {
  const skill = fs.readFileSync(Paths.skill('whatsapp-chat.md'), 'utf8');
  assert.match(skill, /ההרשאה — רק לפי "הפעולות שמופעלות לכותב"/);
  assert.doesNotMatch(skill, /אם בקשה כזו הגיעה אליך — כנראה שהיא לא פתוחה לעובד/);
});

test('שאלה על דרישה קיימת — תשובת ה-AI נשארת, בלי הצעה', async (t) => {
  const wa = Fakes.whatsapp(t);
  Fakes.claude(t, () => ({ intent: 'other', reply: 'דרישת הרכש האחרונה שלך מחכה לאישור של המנהל.', ready: false }));
  const u = user({ full_name: 'עובד מורשה 5', phone: '972507810005', role: 'manager' });
  greeted(u);
  await say(u.phone, 'אוקיי, ומה עכשיו');
  assert.deepEqual(wa.texts(), ['דרישת הרכש האחרונה שלך מחכה לאישור של המנהל.']);
});

test('ה-AI היה מסווג את רשימת הפריטים כמשימות — ההצעה לדרישת רכש קודמת, בלי AI ובלי טיוטת משימות', async (t) => {
  const wa = Fakes.whatsapp(t);
  const ai = Fakes.claude(t, () => ({ intent: 'create_task', ready: true, reply: '', draft: { title: '' }, tasks: LIST.split('\n').map((l) => ({ title: l.replace(/^\d+\.\s*/, '') })) }));
  const u = user({ full_name: 'עובד מורשה 6', phone: '972507810006', role: 'manager' });
  greeted(u);
  await say(u.phone, LIST);
  const all = wa.texts().join('\n');
  assert.match(all, /לפתוח דרישת רכש עם הפריטים האלה/);
  assert.doesNotMatch(all, /משימות/);
  assert.equal(ai.calls.filter((c) => c.kind === 'json').length, 0, 'בלי AI');
  assert.notEqual(Bot._internal.chatOf(u.id).draft?.kind, 'task_batch');
});

test('"תפתח משימות:" עם רשימה עם מספרים — נשאר משימות (לא הצעה לדרישת רכש)', async (t) => {
  const wa = Fakes.whatsapp(t);
  Fakes.claude(t, () => ({ intent: 'other', reply: 'אין לי פעולה לזה.', ready: false }));
  const u = user({ full_name: 'עובד מורשה 7', phone: '972507810007', role: 'manager' });
  greeted(u);
  await say(u.phone, 'תפתח משימות:\n1. לבדוק 3 הצעות מחיר\n2. להזמין 2 מנופים');
  assert.doesNotMatch(wa.texts().join('\n'), /לפתוח דרישת רכש/);
});

test('רשימת מוצרים בלי כמויות — ה-AI מסווג "purchase_list" לפי ההקשר, והבוט מציע דרישת רכש (לא משימה)', async (t) => {
  const wa = Fakes.whatsapp(t);
  const ai = Fakes.claude(t, () => ({ intent: 'purchase_list', ready: false, reply: '' }));
  const u = user({ full_name: 'עובד מורשה 8', phone: '972507810008', role: 'manager' });
  greeted(u);
  await say(u.phone, 'סיליקון שקוף נגד גשם\nכבל חשמל לאור למכולה\nדבק פלסטי');
  assert.equal(ai.calls.filter((c) => c.kind === 'json').length, 1, 'ה-AI מבין את ההקשר');
  assert.match(wa.texts().join('\n'), /לפתוח דרישת רכש עם הפריטים האלה/);
  assert.ok(wa.buttons().flat().some((b) => JSON.stringify(b).includes('דרישת רכש 🛒')));
});

test('"purchase_list" ממי שלא מורשה — תשובת ה-AI, בלי הצעה לדרישת רכש', async (t) => {
  const wa = Fakes.whatsapp(t);
  Fakes.claude(t, () => ({ intent: 'purchase_list', ready: false, reply: 'דרישת רכש לא פתוחה אצלך בבוט — מנהל המערכת יכול לפתוח גישה.' }));
  const u = user({ full_name: 'עובד 9', phone: '972507810009', role: 'employee' });
  greeted(u);
  await say(u.phone, 'סיליקון שקוף\nכבל חשמל');
  const all = wa.texts().join('\n');
  assert.doesNotMatch(all, /לפתוח דרישת רכש עם/);
  assert.match(all, /מנהל המערכת/);
});

test('ההנחיה ל-AI מגדירה את "purchase_list"', () => {
  const skill = fs.readFileSync(Paths.skill('whatsapp-chat.md'), 'utf8');
  assert.match(skill, /`purchase_list`/);
});
