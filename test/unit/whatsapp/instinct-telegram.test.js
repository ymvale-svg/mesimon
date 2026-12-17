'use strict';
/**
 * ✈️ אינסטינקט בטלגרם (13.12.26): העובד כותב לבוט בוואטסאפ, הבקשה יוצאת מחשבון הטלגרם של הבוט לאינסטינקט, והתשובה
 * (בציטוט, עם קובץ) חוזרת לעובד בוואטסאפ. וגם — הפקודות של מנהל המערכת: "טלגרם התחבר", "קוד", "אינסטינקט בטלגרם @…".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');
const Instinct = require('../../../server/whatsapp/instinct');
const WaActions = require('../../../server/whatsapp/wa-actions');
const Telegram = require('../../../server/integrations/telegram');
const WhatsApp = require('../../../server/integrations/whatsapp');
const Speech = require('../../../server/integrations/speech');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});

let seq = 0;
const say = (phone, text, extra = {}) => Bot._internal.handleDirect({ phone, chatId: `${phone}@c.us`, text, id: `w${++seq}`, ...extra });
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };

let phoneSeq = 0;
function person(role = 'admin') {
  const u = user({ full_name: `טלגרם ${++phoneSeq}`, role, phone: `9725073${String(phoneSeq).padStart(5, '0')}` });
  if (role !== 'employee') D.setSetting('instinct_users', [...WaActions.instinctPilot(), u.id]);
  return u;
}

/** טלגרם מזויף: מה נשלח, והמאזין — כדי "לענות" בשם אינסטינקט */
function telegram(t, { configured = true } = {}) {
  const tg = { sent: [], files: [], handler: null, peer: null, next: 500 };
  t.mock.method(Telegram, 'configured', () => configured);
  t.mock.method(Telegram, 'sendText', async (peer, text, o = {}) => { tg.sent.push({ peer, text, replyTo: o.replyTo ?? null }); return String(++tg.next); });
  t.mock.method(Telegram, 'sendFile', async (peer, o) => { tg.files.push({ peer, ...o }); return String(++tg.next); });
  t.mock.method(Telegram, 'listen', (peer, handler, o = {}) => { tg.peer = peer; tg.handler = handler; tg.active = o.active; return () => { tg.handler = null; }; });
  tg.reply = (text, replyTo = '', file = null) => tg.handler({ id: String(++tg.next), text, replyTo: { id: replyTo, button: false }, file });
  return tg;
}

function setup(t, opts) {
  Instinct._internal.reset();
  D.run('DELETE FROM instinct_requests');
  D.setSetting('instinct_provider', 'instinct_telegram');
  D.setSetting('instinct_telegram_user', '@instinct_ai');
  t.mock.method(console, 'error', () => {});
  Fakes.claude(t, () => ({ intent: 'instinct', request: '', ready: true, reply: '', identifying: false, what: '' }));
  const wa = Fakes.whatsapp(t);
  const tg = telegram(t, opts);
  Instinct._internal.cfg.HOLD_MS = 0;
  Instinct.start();
  t.after(() => { Instinct._internal.reset(); Instinct._internal.cfg.HOLD_MS = 15 * 1000; D.setSetting('instinct_provider', null); });
  return { wa, tg };
}
const toUser = (wa, u) => wa.calls.filter((c) => c.method !== 'sendReaction' && (c.body?.chatId === `${u.phone}@c.us` || c.body?.[1] === `${u.phone}@c.us`));

test('בקשה יוצאת בטלגרם לאינסטינקט, לא בוואטסאפ; התשובה בציטוט חוזרת לעובד בוואטסאפ', async (t) => {
  const { wa, tg } = setup(t);
  assert.equal(tg.peer, '@instinct_ai', 'מאזינים לאינסטינקט בטלגרם');
  const u = person();
  await say(u.phone, 'אינסטינקט, מה הבירה של צרפת?');
  await settle();
  assert.equal(tg.sent.length, 1);
  assert.equal(tg.sent[0].peer, '@instinct_ai');
  assert.match(tg.sent[0].text, /הבירה של צרפת/);
  assert.equal(wa.calls.filter((c) => c.body?.chatId === `${Instinct.DEFAULT_PHONE}@c.us`).length, 0, 'לא יוצא בוואטסאפ');
  const row = D.get('SELECT out_id FROM instinct_requests WHERE user_id = ?', u.id);
  assert.equal(row.out_id, 'tg:501');

  await tg.reply('פריז.', '501');
  await settle();
  assert.deepEqual(toUser(wa, u).map((c) => c.body.message), ['פריז.']);
});

test('שני עובדים במקביל — בקשה אחת בכל פעם: השנייה יוצאת אחרי שהראשונה נענתה, וכל תשובה (בלי ציטוט) לעובד שלה', async (t) => {
  const { wa, tg } = setup(t);
  const a = person();
  const b = person();
  await say(a.phone, 'אינסטינקט, מתכון לעוגה');
  await say(b.phone, 'אינסטינקט, תמיר 5 מייל לקילומטרים');
  await settle();
  assert.equal(tg.sent.length, 1, 'אינסטינקט בטלגרם לא עונה בציטוט — תור');
  await tg.reply('הנה מתכון');
  await settle();
  assert.equal(tg.sent.length, 2);
  await tg.reply('8.05 ק"מ');
  await settle();
  assert.deepEqual(toUser(wa, a).map((c) => c.body.message), ['הנה מתכון']);
  assert.deepEqual(toUser(wa, b).map((c) => c.body.message), ['8.05 ק"מ']);
});

test('כל בקשה חדשה יוצאת עם "לא קשורה לשיחה הקודמת" — אינסטינקט זוכר את השיחה של כל העובדים', async (t) => {
  const { tg } = setup(t);
  const u = person();
  await say(u.phone, 'אינסטינקט, ספר לי בדיחה');
  await settle();
  assert.ok(tg.sent[0].text.startsWith(Instinct.FRESH));
  assert.match(tg.sent[0].text, /ספר לי בדיחה/);
});

// 🔒 באג 15.12.26 (צילום מסך): עובד ביקש בדיחה, קיבל אותה — ומיד אחריה הודעה של אינסטינקט על "הטיסה ליפן" ו"הצילום
// מ-Priority" של עובד אחר. טקסט בלי ציטוט אחרי תשובה אינו "המשך" אוטומטי: ה-AI מחליט, ולא שויך — לאף עובד
test('הודעה יזומה אחרי תשובה — לא נשלחת לעובד שקיבל עכשיו תשובה; שויכה לבקשה של עובד אחר — אליו', async (t) => {
  const { wa, tg } = setup(t);
  const israel = person();
  const worker = person();
  await say(israel.phone, 'אינסטינקט, מה כדאי לבדוק לפני טיסה ליפן?');
  await settle();
  await tg.reply('דרכון בתוקף, ביטוח, ויזה לא נדרשת.');
  await settle();
  const flight = D.get('SELECT id FROM instinct_requests WHERE user_id = ?', israel.id).id;
  await say(worker.phone, 'אינסטינקט, ספר לי בדיחה');
  await settle();
  await tg.reply('למה האקסל הלך לפסיכולוג? זה תלוי בתא אחר.');
  await settle();
  // ה-AI מסווג את ההודעה היזומה — שייכת לבקשה של ישראל
  Fakes.claude(t, () => ({ request_id: flight, asks_for_info: false, reason: 'הטיסה ליפן' }));
  await tg.reply('אם הטיסה ליפן מחר עדיין על הפרק, היציאה מנתב"ג?');
  await settle();
  assert.deepEqual(toUser(wa, worker).map((c) => c.body.message), ['למה האקסל הלך לפסיכולוג? זה תלוי בתא אחר.'], 'העובד קיבל רק את הבדיחה');
  assert.match(toUser(wa, israel).at(-1).body.message, /הטיסה ליפן/);
});

test('הודעה יזומה שלא שויכה לאף בקשה — לא לעובד שקיבל עכשיו תשובה, והמנהלים מקבלים התראה', async (t) => {
  const { wa, tg } = setup(t);
  const worker = person();
  await say(worker.phone, 'אינסטינקט, ספר לי בדיחה');
  await settle();
  await tg.reply('בדיחה.');
  await settle();
  Fakes.claude(t, () => ({ request_id: 0, asks_for_info: false, reason: 'לא קשור' }));
  await tg.reply('ולגבי הצילום מ-Priority: רצית לצרף את ה-PDF?');
  await settle();
  const got = toUser(wa, worker).map((c) => c.body.message);
  assert.equal(got[0], 'בדיחה.');
  assert.ok(!got.some((m) => m.startsWith('ולגבי הצילום')), 'ההודעה עצמה לא נשלחה לעובד');
  assert.ok(got.some((m) => /⚠️ אינסטינקט שלח הודעה שלא קשורה לבקשה/.test(m)), 'התראה (העובד כאן הוא גם מנהל מערכת)');
});

test('קישור או קובץ מיד אחרי התשובה — עדיין ההמשך שלה (בלי AI)', async (t) => {
  const { wa, tg } = setup(t);
  const u = person();
  await say(u.phone, 'אינסטינקט, איפה קונים כיסא משרדי?');
  await settle();
  await tg.reply('יש כמה אפשרויות טובות:');
  await settle();
  await tg.reply('https://example.com/chair');
  await settle();
  assert.deepEqual(toUser(wa, u).map((c) => c.body.message), ['יש כמה אפשרויות טובות:', 'https://example.com/chair']);
});

test('תמונה מאינסטינקט בטלגרם — עולה לוואטסאפ של העובד (מהזיכרון, לא מכתובת)', async (t) => {
  const { wa, tg } = setup(t);
  const sent = [];
  t.mock.method(WhatsApp, 'sendFile', async (ch, to, o) => { sent.push({ to, ...o }); return { idMessage: 'wf1' }; });
  const u = person();
  await say(u.phone, 'אינסטינקט, תעצב לי לוגו');
  await settle();
  await tg.reply('הנה הלוגו', '501', { buf: Buffer.from('PNG'), name: 'logo.png', mime: 'image/png' });
  await settle();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, `${u.phone}@c.us`);
  assert.equal(sent[0].fileName, 'logo.png');
  assert.equal(sent[0].caption, 'הנה הלוגו');
  assert.equal(sent[0].buf.toString(), 'PNG');
});

test('קובץ של העובד — יוצא לאינסטינקט בטלגרם מהזיכרון', async (t) => {
  const { tg } = setup(t);
  t.mock.method(Speech, 'download', async () => ({ buf: Buffer.alloc(20000, 1), mime: 'application/pdf' }));
  const u = person();
  Instinct.request(u, 'תתקן את המסמך', { file: { url: 'https://x/a.pdf', mime: 'application/pdf', name: 'a.pdf' } });
  await settle();
  assert.equal(tg.files.length, 1);
  assert.equal(tg.files[0].name, 'a.pdf');
  assert.equal(tg.files[0].buf.length, 20000);
  assert.match(tg.files[0].caption, /תתקן את המסמך/);
});

test('שאלה של אינסטינקט בסוף התשובה — התשובה הקצרה של העובד חוזרת בציטוט שלה בטלגרם', async (t) => {
  const { tg } = setup(t);
  const u = person();
  await say(u.phone, 'אינסטינקט, תכין לי הזמנה לאירוע');
  await settle();
  await tg.reply('הכנתי. להוסיף לוגו?', '501');
  await settle();
  await say(u.phone, 'כן');
  await settle();
  assert.equal(tg.sent.length, 2);
  assert.equal(tg.sent[1].text, 'כן');
  assert.equal(tg.sent[1].replyTo, '502', 'בציטוט של השאלה שלו, בלי הקידומת tg:');
});

test('טלגרם לא מחובר — העובד מקבל "לא הצלחתי", והמנהלים התראה', async (t) => {
  const { wa, tg } = setup(t, { configured: false });
  const u = person();
  await say(u.phone, 'אינסטינקט, מה השעה?');
  await settle();
  assert.equal(tg.sent.length, 0);
  assert.match(toUser(wa, u).map((c) => c.body?.message ?? '').join('\n'), /לא הצלחתי לטפל בבקשה/);
});

// ---------------------------------------------------------------------------
// פקודות של מנהל המערכת
// ---------------------------------------------------------------------------

test('"טלגרם התחבר 050…" ← "קוד 12345" — מנהל מערכת מחבר את חשבון הטלגרם של הבוט', async (t) => {
  const { wa } = setup(t);
  const calls = [];
  t.mock.method(Telegram, 'beginLogin', async (phone) => { calls.push(phone); return { step: 'code', viaApp: true }; });
  t.mock.method(Telegram, 'loginStep', () => 'code');
  t.mock.method(Telegram, 'submitCode', async (code) => { calls.push(code); return { step: 'done' }; });
  const admin = person('superadmin');
  await say(admin.phone, 'טלגרם התחבר 050-1234567');
  assert.deepEqual(calls, ['+972501234567']);
  assert.match(toUser(wa, admin).at(-1).body.message, /שלח קוד לאפליקציית טלגרם/);
  await say(admin.phone, 'קוד 12345');
  assert.deepEqual(calls, ['+972501234567', '12345']);
  assert.match(toUser(wa, admin).at(-1).body.message, /מחובר/);
});

// באג 15.12.26: וואטסאפ הוסיף סימני כיוון בלתי נראים סביב המספר — הפקודה לא זוהתה, ו-AI ענה "קיבלתי" בלי לעשות כלום
for (const [name, text, code] of [
  ['סימני כיוון סביב המספר (U+2066…U+2069)', 'טלגרם התחבר \u20660559798987\u2069', 'קוד \u206612345\u2069'],
  ['סימן כיוון לפני המספר (U+200E)', 'טלגרם התחבר \u200e0559798987', 'קוד \u200e12345'],
  ['מספר מודגש', 'טלגרם התחבר *0559798987*', 'קוד *12345*']
]) {
  test(`"טלגרם התחבר" ו"קוד" מזוהים גם עם ${name}`, async (t) => {
    const { wa } = setup(t);
    Fakes.claude(t, () => ({ intent: 'other', ready: true, reply: 'קיבלתי. כדי לבדוק אם החיבור הצליח, כתוב "טלגרם מצב".' }));
    const calls = [];
    let step = null;
    t.mock.method(Telegram, 'beginLogin', async (phone) => { calls.push(phone); step = 'code'; return { step: 'code', viaApp: true }; });
    t.mock.method(Telegram, 'loginStep', () => step);
    t.mock.method(Telegram, 'submitCode', async (c) => { calls.push(c); return { step: 'done' }; });
    const admin = person('superadmin');
    await say(admin.phone, text);
    assert.deepEqual(calls, ['+972559798987']);
    assert.match(toUser(wa, admin).at(-1).body.message, /שלח קוד/);
    await say(admin.phone, code);
    assert.deepEqual(calls, ['+972559798987', '12345']);
    assert.match(toUser(wa, admin).at(-1).body.message, /מחובר/);
  });
}

test('קוד שגוי — "הקוד שגוי, כתבו שוב"', async (t) => {
  const { wa } = setup(t);
  t.mock.method(Telegram, 'loginStep', () => 'code');
  t.mock.method(Telegram, 'submitCode', async () => ({ step: 'code', invalid: true }));
  const admin = person('superadmin');
  await say(admin.phone, 'קוד 11111');
  assert.match(toUser(wa, admin).at(-1).body.message, /הקוד שגוי/);
});

test('אימות דו-שלבי — הבוט לא מבקש סיסמה בצ\'אט: מבטל, ומסביר לכבות ולהתחבר שוב', async (t) => {
  const { wa } = setup(t);
  t.mock.method(Telegram, 'loginStep', () => 'code');
  t.mock.method(Telegram, 'submitCode', async () => ({ step: 'password' }));
  const cancel = t.mock.method(Telegram, 'cancelLogin', async () => {});
  const admin = person('superadmin');
  await say(admin.phone, 'קוד 12345');
  assert.equal(cancel.mock.callCount(), 1);
  const reply = toUser(wa, admin).at(-1).body.message;
  assert.match(reply, /אימות דו-שלבי/);
  assert.match(reply, /כיבוי/);
  assert.doesNotMatch(reply, /כתבו: \*סיסמה\*/);
});

test('"אינסטינקט בטלגרם @name" — הבקשות עוברות לטלגרם; "אינסטינקט בוואטסאפ" — חזרה', async (t) => {
  const { wa } = setup(t);
  D.setSetting('instinct_provider', 'instinct');
  const admin = person('superadmin');
  await say(admin.phone, 'אינסטינקט בטלגרם @InstinctAgent');
  assert.equal(D.getSetting('instinct_provider'), 'instinct_telegram');
  assert.equal(D.getSetting('instinct_telegram_user'), '@InstinctAgent');
  assert.match(toUser(wa, admin).at(-1).body.message, /יוצאות בטלגרם, ל-@InstinctAgent/);
  await say(admin.phone, 'אינסטינקט בוואטסאפ');
  assert.equal(D.getSetting('instinct_provider'), 'instinct');
});

// באג 15.12.26: הניקוי של סימני ההדגשה מחק גם את ה-_ שבתוך שם המשתמש — "@instinct_ai_bot" נשמר "@instinctaibot"
test('"אינסטינקט בטלגרם @name_with_underscores" — הקו התחתון נשאר; הדגשה סביב השם — יורדת', async (t) => {
  setup(t);
  const admin = person('superadmin');
  await say(admin.phone, 'אינסטינקט בטלגרם @instinct_ai_bot');
  assert.equal(D.getSetting('instinct_telegram_user'), '@instinct_ai_bot');
  await say(admin.phone, 'אינסטינקט בטלגרם _@Instinct_Agent_');
  assert.equal(D.getSetting('instinct_telegram_user'), '@Instinct_Agent');
});

test('הבדיקה התקופתית של השיחה בטלגרם — רק כשיש בקשה מהרבע שעה האחרונה', async (t) => {
  const { tg } = setup(t);
  assert.equal(typeof tg.active, 'function');
  assert.equal(tg.active(), false);
  const u = person();
  await say(u.phone, 'מה הבירה של צרפת?');
  await settle();
  assert.equal(tg.active(), true);
  D.run('UPDATE instinct_requests SET sent_at = ?', new Date(Date.now() - 20 * 60 * 1000).toISOString());
  assert.equal(tg.active(), false);
});

test('"טלגרם מצב" — מראה אם מאזינים לאינסטינקט ומתי הגיעה ממנו תשובה', async (t) => {
  const { wa } = setup(t);
  t.mock.method(Telegram, 'status', () => ({ available: true, configured: true, connected: true, login: null, live: { at: Date.now() - 30 * 1000, error: '', reconnects: 0 },
    listening: [{ peer: '@instinct_ai', ok: true, error: '', lastIn: Date.now() - 120 * 1000 }], lastIncoming: null }));
  const admin = person('superadmin');
  await say(admin.phone, 'טלגרם מצב');
  const text = toUser(wa, admin).at(-1).body.message;
  assert.match(text, /חיבור חי:\* פעיל ✅ \(נבדק לפני 30 שניות\)/);
  assert.match(text, /האזנה:\* פעילה/);
  assert.match(text, /תשובה אחרונה מאינסטינקט:\* לפני 2 דקות/);
  t.mock.method(Telegram, 'status', () => ({ available: true, configured: true, connected: true, login: null,
    listening: [{ peer: '@instinct_ai', ok: false, error: 'USERNAME_NOT_OCCUPIED', lastIn: null }], lastIncoming: null }));
  await say(admin.phone, 'טלגרם מצב');
  assert.match(toUser(wa, admin).at(-1).body.message, /האזנה:\* נכשלה — USERNAME_NOT_OCCUPIED/);
});

test('עובד — לא יכול לחבר טלגרם; "קוד …" בלי התחברות שמחכה — לא נתפס כפקודה', async (t) => {
  const { wa } = setup(t);
  const login = t.mock.method(Telegram, 'beginLogin', async () => ({ step: 'code' }));
  const emp = person('employee');
  await say(emp.phone, 'טלגרם התחבר 0501234567');
  assert.equal(login.mock.callCount(), 0);
  assert.match(toUser(wa, emp).at(-1).body.message, /רק מנהל מערכת/);
  t.mock.method(Telegram, 'loginStep', () => null);
  const submit = t.mock.method(Telegram, 'submitCode', async () => ({ step: 'done' }));
  const admin = person('superadmin');
  await say(admin.phone, 'קוד 12345');
  assert.equal(submit.mock.callCount(), 0);
});

// סקירה 15.12.26: הבוט ביקש "קוד" ואחריו הקוד; נשלח "קוד" לבד ואחר כך "39516" לבד — והבוט ביקש לשלוח שוב עם המילה "קוד"
test('התחברות מחכה לקוד — ספרות לבד ("39516") הן הקוד; בלי התחברות שמחכה — ספרות לבד אינן קוד', async (t) => {
  const { wa } = setup(t);
  Fakes.claude(t, () => ({ intent: 'other', ready: true, reply: 'כתוב קוד ואחריו הקוד' }));
  const calls = [];
  let step = 'code';
  t.mock.method(Telegram, 'loginStep', () => step);
  t.mock.method(Telegram, 'submitCode', async (c) => { calls.push(c); return { step: 'done' }; });
  const admin = person('superadmin');
  await say(admin.phone, '39516');
  assert.deepEqual(calls, ['39516']);
  assert.match(toUser(wa, admin).at(-1).body.message, /מחובר/);
  step = null;
  await say(admin.phone, '12345');
  assert.deepEqual(calls, ['39516'], 'בלי התחברות שמחכה — לא נשלח קוד');
});

test('"קוד" לבד כשהתחברות מחכה — הבוט מבקש את הספרות (ואז ספרות לבד מחברות)', async (t) => {
  const { wa } = setup(t);
  Fakes.claude(t, () => ({ intent: 'other', ready: true, reply: 'לא הבנתי' }));
  const calls = [];
  t.mock.method(Telegram, 'loginStep', () => 'code');
  t.mock.method(Telegram, 'submitCode', async (c) => { calls.push(c); return { step: 'done' }; });
  const admin = person('superadmin');
  await say(admin.phone, 'קוד');
  assert.match(toUser(wa, admin).at(-1).body.message, /שלחו את הקוד/);
  assert.deepEqual(calls, []);
});

test('התחברות מחכה לקוד — ספרות לבד מעובד שאינו מנהל ממשיכות לשאר הזרימות', async (t) => {
  setup(t);
  const calls = [];
  t.mock.method(Telegram, 'loginStep', () => 'code');
  t.mock.method(Telegram, 'submitCode', async (c) => { calls.push(c); return { step: 'done' }; });
  const emp = person('employee');
  await say(emp.phone, '39516');
  assert.deepEqual(calls, []);
  assert.doesNotMatch(D.get("SELECT result FROM wa_log WHERE user_id = ? ORDER BY id DESC LIMIT 1", emp.id)?.result ?? '', /טלגרם/);
});

test('🔒 בקשה שפגה — התשובה המאוחרת שלה (בלי ציטוט) לא מגיעה לעובד הבא בתור (אבטחה 16.12.26)', async (t) => {
  const { wa, tg } = setup(t);
  const a = person('employee');
  D.setSetting('instinct_users', [...WaActions.instinctPilot(), a.id]);
  const b = person('employee');
  D.setSetting('instinct_users', [...WaActions.instinctPilot(), a.id, b.id]);
  await say(a.phone, 'אינסטינקט, מתי הטיסה שלי ליפן?');
  await say(b.phone, 'אינסטינקט, מה הבירה של צרפת?');
  await settle();
  assert.equal(tg.sent.length, 1);
  const first = D.get('SELECT id FROM instinct_requests WHERE user_id = ?', a.id).id;
  await Instinct._internal.expire(first);
  await settle();
  assert.equal(tg.sent.length, 2, 'הבקשה של ב׳ יצאה');
  const before = toUser(wa, b).length;
  await tg.reply('הטיסה שלך ליפן יוצאת מחר ב-10:00');
  await settle();
  assert.ok(!toUser(wa, b).slice(before).some((c) => /ליפן/.test(JSON.stringify(c.body ?? ''))), 'התשובה של א׳ לא הגיעה ל-ב׳');
});
