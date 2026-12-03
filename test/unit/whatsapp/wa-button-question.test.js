'use strict';
/**
 * ❓ בבוט: לחיצה על כפתור של שאלה ישנה לא מאשרת בטעות את מה שפתוח עכשיו, ושאלה יזומה שנדחקה חוזרת.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const WhatsApp = require('../../../server/integrations/whatsapp');
const Bot = require('../../../server/whatsapp/wa-bot');
const Q = require('../../../server/whatsapp/wa-questions');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});

let seq = 0;
function fake(t) {
  const calls = [];
  t.mock.method(WhatsApp, 'call', async (ch, method, opts) => { calls.push({ method, body: opts?.body }); return method === 'sendInteractiveButtonsReply' ? { idMessage: `BOT${++seq}` } : {}; });
  return { calls, texts: (phone) => calls.filter((c) => c.method !== 'sendReaction' && c.body?.chatId === `${phone}@c.us`).map((c) => c.body.message ?? c.body.body) };
}
const press = (phone, text, replyTo) => Bot._internal.handleDirect({ phone, chatId: `${phone}@c.us`, text, id: `bq${++seq}`, button: true, replyTo: { id: replyTo, button: true } });

test('sendButtons עם ‎q‎ — ההודעה נרשמת לפי המזהה שוואטסאפ החזיר', async (t) => {
  fake(t);
  const u = user({ phone: '972509100001', role: 'employee' });
  await Bot.sendButtons('972509100001@c.us', 'לפתוח משימה?', ['כן ✅', 'לא ❌'], { owner: 'chat', draft: { kind: 'mail_task', suggestionIds: [1] }, awaiting: true });
  const q = Q.find(u.id, `BOT${seq}`);
  assert.equal(q.owner, 'chat');
  assert.equal(q.draft.kind, 'mail_task');
});

test('"כן ✅" על שאלה שכבר לא פתוחה — "השאלה כבר לא פתוחה", והטיוטה הנוכחית לא נגעה', async (t) => {
  const { texts } = fake(t);
  const u = user({ phone: '972509100002', role: 'employee' });
  const current = { kind: 'complete', taskId: 77, title: 'תור לספר' };
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), draft: current, awaiting: true });
  Q.record(u.id, 'OLD1', { owner: 'chat', draft: { kind: 'mail_task', suggestionIds: [9] }, awaiting: true });
  await press('972509100002', 'כן ✅', 'OLD1');
  assert.deepEqual(texts('972509100002'), [Q.CLOSED_TEXT]);
  const st = Bot._internal.chatOf(u.id);
  assert.equal(st.draft.taskId, 77, 'המשימה לא נסגרה בטעות');
  assert.equal(st.awaiting, true);
});

/** "זכרת?" על מייל — שאלה יזומה שחוזרת כשנדחקה (עד 03.12.26 נבדק על הצעת קבלת סחורה מחשבונית במייל, שהוסרה) */
function remind(u, title) {
  const id = Number(D.run(
    "INSERT INTO ai_suggestions (user_id, kind, status, gmail_id, from_name, from_email, subject, data, created_at) VALUES (?, 'task', 'pending', ?, 'x', 'x@test.local', ?, ?, ?)",
    u.id, `gr-${title}`, title, JSON.stringify({ title }), D.nowIso()).lastInsertRowid);
  return { kind: 'mail_remind', suggestionId: id, title, gmailId: `gr-${title}` };
}

test('שאלה יזומה שנדחקה ("זכרת?") — חוזרת, נענית, ומה שהיה פתוח קודם חוזר', async (t) => {
  const { texts } = fake(t);
  const u = user({ phone: '972509100003', role: 'employee' });
  const current = { kind: 'complete', taskId: 78, title: 'לשלם לספק' };
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), draft: current, awaiting: true });
  Q.record(u.id, 'OFFER1', { owner: 'chat', draft: remind(u, 'דוח רבעוני'), awaiting: true });
  await press('972509100003', 'טיפלתי ✅', 'OFFER1');
  assert.match(texts('972509100003')[0], /סימנתי שטופל/);
  const st = Bot._internal.chatOf(u.id);
  assert.equal(st.draft.taskId, 78, 'השאלה על המשימה חזרה להיות הפתוחה');
  assert.equal(st.awaiting, true);
  assert.equal(Q.find(u.id, 'OFFER1').answered, true);
  await press('972509100003', 'טיפלתי ✅', 'OFFER1');
  assert.equal(texts('972509100003').at(-1), Q.CLOSED_TEXT, 'לחיצה שנייה על אותה שאלה — כבר נענתה');
});

test('לחיצה על השאלה הפתוחה עכשיו — כרגיל', async (t) => {
  const { texts } = fake(t);
  const u = user({ phone: '972509100004', role: 'employee' });
  const offer = remind(u, 'חוזה שכירות');
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), draft: offer, awaiting: true });
  Q.record(u.id, 'OFFER2', { owner: 'chat', draft: offer, awaiting: true });
  await press('972509100004', 'טיפלתי ✅', 'OFFER2');
  assert.match(texts('972509100004').at(-1), /סימנתי שטופל/);
  assert.equal(Bot.readLog({}).find((r) => r.userId === u.id).action, 'mail_deadline');
  assert.equal(Bot._internal.chatOf(u.id).draft, null);
});

test('"התעלם" ואז "טיפלתי" על אותה שאלה — שינוי דעה: התשובה החדשה נקלטת', async (t) => {
  const { texts } = fake(t);
  const u = user({ phone: '972509100005', role: 'employee' });
  const offer = remind(u, 'הצעת מחיר');
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), draft: offer, awaiting: true });
  Q.record(u.id, 'OFFER3', { owner: 'chat', draft: offer, awaiting: true });
  await press('972509100005', 'התעלם 🙈', 'OFFER3');
  await press('972509100005', 'טיפלתי ✅', 'OFFER3');
  assert.ok(!texts('972509100005').includes(Q.CLOSED_TEXT), 'לא "השאלה כבר לא פתוחה"');
  const newest = Bot.readLog({}).find((r) => r.userId === u.id); // היומן — החדשה ראשונה
  assert.match(newest.result, /טופל: הצעת מחיר/);
});

test('התראה על מייל שנדחקה על ידי התראה חדשה — "לא ❌" עליה עונה לה, והחדשה נשארת פתוחה', async (t) => {
  fake(t);
  const u = user({ phone: '972509100006', role: 'employee' });
  const sug = (subject) => Number(D.run(
    "INSERT INTO ai_suggestions (user_id, kind, status, gmail_id, from_name, from_email, subject, data, created_at) VALUES (?, 'task', 'pending', ?, 'x', 'x@test.local', ?, '{}', ?)",
    u.id, `g-${subject}`, subject, D.nowIso()).lastInsertRowid);
  const older = { kind: 'mail_task', alert: true, suggestionIds: [sug('ישן')], title: 'ישן', subject: 'ישן' };
  const newer = { kind: 'mail_task', alert: true, suggestionIds: [sug('חדש')], title: 'חדש', subject: 'חדש' };
  Q.record(u.id, 'ALERT_OLD', { owner: 'chat', draft: older, awaiting: true });
  Q.record(u.id, 'ALERT_NEW', { owner: 'chat', draft: newer, awaiting: true });
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), draft: newer, awaiting: true });
  await press('972509100006', 'לא ❌', 'ALERT_OLD');
  assert.notEqual(D.get('SELECT status FROM ai_suggestions WHERE id = ?', older.suggestionIds[0]).status, 'pending', 'הישנה טופלה');
  assert.equal(D.get('SELECT status FROM ai_suggestions WHERE id = ?', newer.suggestionIds[0]).status, 'pending', 'החדשה לא נגעה');
  assert.equal(Bot._internal.chatOf(u.id).draft.subject, 'חדש', 'החדשה חזרה להיות הפתוחה');
  await press('972509100006', 'לא ❌', 'ALERT_OLD');
  assert.match(Bot.readLog({}).find((r) => r.userId === u.id).result, /כבר לא פתוחה/);
});

// סקירה לילית 12.11: "התעלם 🙈" על "לשלוח תזכורת?" שנדחקה — נענה "השאלה כבר לא פתוחה" (פעמיים, אצל שני עובדים)
test('"התעלם 🙈" על תזכורת למייל ששלחת, שנדחקה — חוזרת ונענית, ומה שהיה פתוח נשאר', async (t) => {
  const { texts, calls } = fake(t);
  const u = user({ phone: '972509100011', role: 'employee' });
  const fid = D.run("INSERT INTO sent_followups (user_id, gmail_id, thread_id, to_email, subject, sent_at, nudge, status, created_at) VALUES (?, 'g1', 't1', 'x@example.test', 'נושא', ?, 'תזכורת', 'asked', ?)", u.id, D.nowIso(), D.nowIso()).lastInsertRowid;
  const current = { kind: 'complete', taskId: 79, title: 'משימה אחרת' };
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), draft: current, awaiting: true });
  Q.record(u.id, 'FU1', { owner: 'chat', draft: { kind: 'sent_followup', followupId: fid }, awaiting: true });
  await press('972509100011', 'התעלם 🙈', 'FU1');
  assert.deepEqual(texts('972509100011'), [], '"בסדר, לא…" קצר — רק 👌');
  assert.equal(calls.find((c) => c.method === 'sendReaction')?.body?.reaction, '👌');
  assert.equal(D.get('SELECT status FROM sent_followups WHERE id = ?', fid).status, 'ignored');
  assert.equal(Bot._internal.chatOf(u.id).draft.taskId, 79);
});

test('"לשלוח תזכורת ✅" על תזכורת שכבר טופלה — לא נשלחת פעמיים', async (t) => {
  const { texts, calls } = fake(t);
  const u = user({ phone: '972509100012', role: 'employee' });
  const fid = D.run("INSERT INTO sent_followups (user_id, gmail_id, thread_id, to_email, subject, sent_at, nudge, status, created_at) VALUES (?, 'g2', 't2', 'y@example.test', 'נושא', ?, 'תזכורת', 'sent', ?)", u.id, D.nowIso(), D.nowIso()).lastInsertRowid;
  Q.record(u.id, 'FU2', { owner: 'chat', draft: { kind: 'sent_followup', followupId: fid }, awaiting: true });
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), draft: { kind: 'complete', taskId: 80, title: 'x' }, awaiting: true });
  await press('972509100012', 'לשלוח תזכורת ✅', 'FU2');
  assert.match(texts('972509100012')[0], /כבר נשלחה/);
  assert.equal(calls.filter((c) => /gmail/i.test(c.method)).length, 0);
});

// סקירה לילית 12.11: "לא ❌" על טיוטת תשובה למייל שכבר לא פתוחה — נענה "השאלה כבר לא פתוחה" (פעמיים ברצף)
test('"לא ❌" על שאלה שכבר לא פתוחה — "בסדר, לא שלחתי ולא שיניתי כלום", ולא "השאלה כבר לא פתוחה"', async (t) => {
  const { texts } = fake(t);
  const u = user({ phone: '972509100013', role: 'employee' });
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), draft: { kind: 'complete', taskId: 81, title: 'x' }, awaiting: true });
  Q.record(u.id, 'MR1', { owner: 'chat', draft: { kind: 'mail_reply', reply: { to: 'z@example.test', subject: 's', body: 'b' } }, awaiting: true });
  await press('972509100013', 'לא ❌', 'MR1');
  assert.deepEqual(texts('972509100013'), [Q.CLOSED_NO_TEXT]);
  assert.equal(Bot._internal.chatOf(u.id).draft.taskId, 81, 'מה שפתוח עכשיו לא נגע');
});
