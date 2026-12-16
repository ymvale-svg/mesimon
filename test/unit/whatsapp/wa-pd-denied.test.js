'use strict';
/**
 * 🔐 "דרישת רכש" ממי שאין לו הרשאה (סקירה 19.11, הוחלט 20.11): העובד קיבל מה-AI "דרישת רכש עוד לא זמינה אצלי כאן"
 * עם הצעה לבקש הצעות מחיר. עכשיו — תשובה ברורה, והבקשה עוברת למנהל המערכת בבוט, בשם העובד.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
// קבלת סחורה — לכולם; דרישת רכש — רק למנהלים
D.setSetting('wa_actions', { goods_receipt: { enabled: true, audience: 'all' }, purchase_demand: { enabled: true, audience: 'managers' } });

let seq = 0;
const say = (phone, text) => Bot._internal.handleDirect({ phone, chatId: `${phone}@c.us`, text, id: `pdd${++seq}` });
/** מה נשלח לשיחה מסוימת */
const to = (wa, chatId) => wa.calls.filter((c) => c.body?.chatId === chatId).map((c) => c.body?.message ?? '').filter(Boolean);
const tick = () => new Promise((r) => setImmediate(r));
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
const admin = user({ full_name: 'מנהל המערכת', role: 'admin', phone: '972507700000' });

test('"דרישת רכש" בלי הרשאה — "אין לך הרשאה", ומנהל המערכת מקבל בבוט את הבקשה בשם העובד', async (t) => {
  const wa = Fakes.whatsapp(t);
  const ai = Fakes.claude(t, () => ({ intent: 'other', reply: 'דרישת רכש עוד לא זמינה אצלי כאן.', ready: false }));
  const u = user({ full_name: 'מדיין העובד', phone: '972507700001', role: 'employee' });
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), greetedOn: today() });
  await say(u.phone, 'דרישת רכש');
  await tick();
  const toWorker = to(wa, `${u.phone}@c.us`).join('\n');
  assert.match(toWorker, /אין לך הרשאה ליצור דרישת רכש/);
  assert.match(toWorker, /מנהל המערכת/);
  assert.doesNotMatch(toWorker, /עוד לא זמינה/);
  const toAdmin = to(wa, `${admin.phone}@c.us`).join('\n');
  assert.match(toAdmin, /מדיין העובד/);
  assert.match(toAdmin, /דרישת רכש/);
  assert.equal(ai.calls.filter((c) => c.kind === 'json').length, 0, 'בלי AI');
  // פעם ביום — לא מציפים את המנהל
  await say(u.phone, 'דרישה');
  await tick();
  assert.equal(to(wa, `${admin.phone}@c.us`).length, 1);
  assert.match(to(wa, `${u.phone}@c.us`).at(-1), /אין לך הרשאה ליצור דרישת רכש/);
});

test('מנהל (מורשה) — "דרישת רכש" פותח דרישה כרגיל, בלי הודעה על הרשאה', async (t) => {
  const wa = Fakes.whatsapp(t);
  Fakes.claude(t, () => ({ intent: 'other', reply: '', ready: false }));
  const m = user({ full_name: 'מנהלת פרויקט', phone: '972507700002', role: 'manager' });
  Bot._internal.saveChat(m.id, { ...Bot._internal.chatOf(m.id), greetedOn: today() });
  await say(m.phone, 'דרישת רכש');
  assert.doesNotMatch(to(wa, `${m.phone}@c.us`).join('\n'), /אין לך הרשאה/);
});

// 🛒 סקירה 16.12.26: מנהל עבודה בלי הרשאה לדרישת רכש שלח רשימה ממוספרת. ה-AI ענה "שלח בהודעה שמתחילה ב'דרישת רכש'",
// הוא שלח ("דריכת רכש" + הרשימה) — ורק אז "לא פתוח לך". "להעביר בינתיים לרכש" הפך לטיוטת משימה אצלו.
// עכשיו: תשובה אחת ברורה מיד, כפתור "לשלוח לרכש ✅", והרשימה עוברת למנהלת הרכש (בבוט, התראה ומייל).
const LIST = '1. קרש 5/10 קוב 1\n2. דיקט 2.5/61\n3. מסמרים 6\n4. מסמרים 10';
const Settings = require('../../../server/priority').PrioritySettings;
const buyer = user({ full_name: 'מנהלת הרכש', role: 'employee', phone: '972507700050', email: 'buyer@example.com' });
const sentButtons = (wa, chatId) => wa.calls.filter((c) => c.method === 'sendInteractiveButtonsReply' && c.body?.chatId === chatId);

test('🛒 רשימת פריטים בלי הרשאה (בלי "דרישת רכש") — מיד "אין הרשאה", בלי AI ובלי "כתוב דרישת רכש", וכפתור לרכש', async (t) => {
  const wa = Fakes.whatsapp(t);
  const ai = Fakes.claude(t, () => ({ intent: 'other', reply: "שלח אותם בהודעה אחת שמתחילה ב'דרישת רכש'", ready: false }));
  const u = user({ full_name: 'מנהל העבודה', phone: '972507700011', role: 'employee' });
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), greetedOn: today() });
  await say(u.phone, LIST);
  await tick();
  const chat = `${u.phone}@c.us`;
  const all = [...to(wa, chat), ...sentButtons(wa, chat).map((c) => c.body.body)].join('\n');
  assert.match(all, /אין (?:לך )?הרשאה/);
  assert.doesNotMatch(all, /שמתחילה ב/);
  assert.equal(ai.calls.filter((c) => c.kind === 'json').length, 0, 'בלי AI');
  assert.deepEqual(sentButtons(wa, chat).at(-1)?.body.buttons.map((b) => b.buttonText), ['לשלוח לרכש ✅']);
});

test('🛒 "דריכת רכש" + רשימה בלי הרשאה ← "להעביר בינתיים לרכש" — הרשימה אצל מנהלת הרכש, לא טיוטת משימה', async (t) => {
  const wa = Fakes.whatsapp(t);
  Fakes.claude(t, () => ({ intent: 'create_task', reply: '', ready: true, draft: { title: 'להזמין חומרים' } }));
  Settings.save({ defaults: { buyerUserId: buyer.id } });
  t.after(() => Settings.save({ defaults: { buyerUserId: null } }));
  const u = user({ full_name: 'מנהל עבודה שני', phone: '972507700012', role: 'employee' });
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), greetedOn: today() });
  await say(u.phone, `דריכת רכש\n${LIST}`);
  await tick();
  const chat = `${u.phone}@c.us`;
  assert.deepEqual(sentButtons(wa, chat).at(-1)?.body.buttons.map((b) => b.buttonText), ['לשלוח לרכש ✅']);
  await say(u.phone, 'להעביר בינתיים לרכש');
  await tick();
  assert.match(to(wa, chat).at(-1), /מנהלת הרכש/);
  assert.doesNotMatch(to(wa, chat).join('\n'), /📝/, 'לא טיוטת משימה');
  const note = D.get("SELECT * FROM notifications WHERE target_type = 'user' AND target_id = ? ORDER BY id DESC LIMIT 1", buyer.id);
  assert.ok(note, 'התראה במשימון למנהלת הרכש');
  assert.match(note.body, /מנהל עבודה שני/);
  assert.match(note.body, /מסמרים 10/);
  assert.equal(D.get("SELECT COUNT(*) AS n FROM tasks WHERE created_by = ?", u.id)?.n ?? 0, 0);
});

test('🛒 כפתור "לשלוח לרכש ✅" — שולח; הודעה אחרת אחרי ההצעה — לא שולחת', async (t) => {
  const wa = Fakes.whatsapp(t);
  Fakes.claude(t, () => ({ intent: 'other', reply: 'בסדר', ready: false }));
  Settings.save({ defaults: { buyerUserId: buyer.id } });
  t.after(() => Settings.save({ defaults: { buyerUserId: null } }));
  const before = D.get("SELECT COUNT(*) AS n FROM notifications WHERE target_id = ? AND target_type = 'user'", buyer.id).n;
  const u = user({ full_name: 'מנהל עבודה שלישי', phone: '972507700013', role: 'employee' });
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), greetedOn: today() });
  await say(u.phone, LIST);
  await say(u.phone, 'מה המצב?');
  await say(u.phone, 'לשלוח לרכש ✅');
  await tick();
  assert.equal(D.get("SELECT COUNT(*) AS n FROM notifications WHERE target_id = ? AND target_type = 'user'", buyer.id).n, before, 'ההצעה פגה');
  await say(u.phone, LIST);
  await say(u.phone, 'לשלוח לרכש ✅');
  await tick();
  assert.equal(D.get("SELECT COUNT(*) AS n FROM notifications WHERE target_id = ? AND target_type = 'user'", buyer.id).n, before + 1);
});
