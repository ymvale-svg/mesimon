'use strict';
/**
 * ❓ כפתור שזוכר את השאלה: רישום, זיהוי ההודעה שעליה לחצו, והחלטה (פתוחה / להחזיר / סגורה / חופשי).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('../../helpers/db');
const Q = require('../../../server/whatsapp/wa-questions');

boot();
let uid = 9100;

test('draftKey — בלי askedAt ובלי תלות בסדר המפתחות, גם בתוך אובייקטים', () => {
  assert.equal(Q.draftKey({ kind: 'mail_task', x: { b: 2, a: 1 }, askedAt: '1' }), Q.draftKey({ x: { a: 1, b: 2 }, kind: 'mail_task', askedAt: '2' }));
  assert.notEqual(Q.draftKey({ kind: 'mail_task', id: 1 }), Q.draftKey({ kind: 'mail_task', id: 2 }));
  assert.equal(Q.draftKey(null), '');
});

test('🌙 "להעביר למחר" על סיכום הערב שנדחק (מייל לאישור באמצע) — חוזר; מחר כבר לא (סקירה 1.12.26)', () => {
  const evening = { kind: 'day_evening', taskIds: [1, 2], to: '2026-12-02' };
  const q = { owner: 'chat', awaiting: true, draft: evening, key: Q.draftKey(evening), answered: false };
  assert.equal(Q.decide(q, null, { text: 'להעביר למחר ✅', today: '2026-12-01' }), 'restore', 'נדחק ועוד לא נענה — מחזירים');
  assert.equal(Q.decide(q, { kind: 'plain_mail' }, { text: 'להעביר למחר ✅', today: '2026-12-01' }), 'restore');
  assert.equal(Q.decide({ ...q, answered: true, answer: 'להעביר למחר ✅' }, null, { text: 'להעביר למחר ✅', today: '2026-12-01' }), 'closed', 'כבר הועבר — לא פעמיים');
  assert.equal(Q.decide(q, null, { text: 'להעביר למחר ✅', today: '2026-12-03' }), 'closed', 'אחרי היום שאליו מעבירים — כבר לא בתוקף');
});

test('🌙 באג (סקירה 3.12.26): "להעביר למחר" על סיכום הערב של אתמול, בבוקר של היום שאליו מעבירים — עובד', () => {
  const evening = { kind: 'day_evening', taskIds: [1, 2], to: '2026-12-03' };
  const q = { owner: 'chat', awaiting: true, draft: evening, key: Q.draftKey(evening), answered: false };
  assert.equal(Q.decide(q, null, { text: 'להעביר למחר ✅', today: '2026-12-03' }), 'restore', 'ביום שאליו מעבירים — עוד אפשר (המשימות עוברות להיום)');
  assert.equal(Q.decide(q, null, { text: 'להעביר למחר ✅', today: '2026-12-04' }), 'closed');
});

test('🌙 סיכום ערב שעבר — ההודעה מסבירה של איזה יום הוא היה, ולא רק "לא פתוחה"', () => {
  const q = { owner: 'chat', awaiting: true, draft: { kind: 'day_evening', taskIds: [1], to: '2026-12-03' }, answered: false };
  const text = Q.closedText(q, { text: 'להעביר למחר ✅', today: '2026-12-04' });
  assert.doesNotMatch(text, /כבר לא פתוחה/);
  assert.match(text, /סיכום הערב/);
  assert.match(text, /להעביר למחר/);
  assert.equal(Q.closedText(q, { text: 'לא', today: '2026-12-04' }), Q.CLOSED_NO_TEXT, '"לא" — כמו תמיד');
  assert.equal(Q.closedText({ owner: 'chat', draft: { kind: 'mail_task' } }, { text: 'כן' }), Q.CLOSED_TEXT, 'שאלה אחרת — כמו תמיד');
});

test('record / find / markAnswered — עד 15 אחרונות לעובד, ופג אחרי יומיים', () => {
  const u = ++uid;
  const t0 = Date.now();
  for (let i = 0; i < 17; i++) Q.record(u, `m${i}`, { owner: 'chat', draft: { kind: 'x', i }, awaiting: true }, t0 + i);
  assert.equal(Q.find(u, 'm0'), null);
  assert.equal(Q.find(u, 'm16').draft.i, 16);
  Q.markAnswered(u, 'm16');
  assert.equal(Q.find(u, 'm16').answered, true);
  Q.record(u, 'late', { owner: 'chat' }, t0 + 3 * 24 * 3600 * 1000);
  assert.equal(Q.find(u, 'm16'), null, 'ישנות מיומיים — יורדות ברישום הבא');
});

test('decide — פתוחה / להחזיר (יזומה שנדחקה) / סגורה / חופשי', () => {
  const offer = { kind: 'mail_remind', suggestionId: 5, title: 'x' };
  const mailTask = { kind: 'mail_task', suggestionIds: [3] };
  const q = (draft, extra = {}) => ({ owner: 'chat', awaiting: true, draft, key: Q.draftKey(draft), answered: false, ...extra });
  assert.equal(Q.decide(q(mailTask), { ...mailTask, askedAt: 'x' }), 'current');
  assert.equal(Q.decide(q(offer), { kind: 'email' }), 'restore');
  assert.equal(Q.decide(q(offer, { answered: true }), { kind: 'email' }), 'closed');
  assert.equal(Q.decide(q(mailTask), { kind: 'email' }), 'closed', '"כן" על משימה מהמייל — לא מאשר טיוטת מייל אחרת');
  assert.equal(Q.decide(q(mailTask), null), 'closed');
  assert.equal(Q.decide({ owner: 'chat', awaiting: false, draft: { kind: 'menu' } }, { kind: 'email' }), 'free', 'תפריט — תמיד עובד');
  assert.equal(Q.decide({ owner: 'goods_receipt', awaiting: true, draft: null }, null), 'free');
});

test('replyToOf — מזהה ההודעה מכל צורת כפתור, וציטוט', () => {
  assert.deepEqual(Q.replyToOf({ typeMessage: 'interactiveButtonsResponse', interactiveButtonsResponse: { stanzaId: 'ABC', selectedButtonText: 'כן ✅' } }), { id: 'ABC', button: true });
  assert.deepEqual(Q.replyToOf({ buttonsResponseMessage: { stanzaId: 'B1', selectedButtonId: '1' } }), { id: 'B1', button: true });
  assert.deepEqual(Q.replyToOf({ templateButtonReplyMessage: { stanzaId: 'T1', selectedId: '1' } }), { id: 'T1', button: true });
  assert.deepEqual(Q.replyToOf({ textMessageData: { textMessage: 'לבטל' }, quotedMessage: { stanzaId: 'Q9', textMessage: 'x' } }), { id: 'Q9', button: false });
  assert.deepEqual(Q.replyToOf({ textMessageData: { textMessage: 'שלום' } }), { id: '', button: false });
});

test('decide — שינוי דעה על שאלה יזומה: כפתור אחר על אותה שאלה מחזיר אותה; אותו כפתור — סגורה', () => {
  const offer = { kind: 'mail_remind', suggestionId: 5, title: 'x' };
  const q = { owner: 'chat', awaiting: true, draft: offer, key: Q.draftKey(offer), answered: true, answer: 'התעלם 🙈' };
  assert.equal(Q.decide(q, null, { text: 'טיפלתי ✅' }), 'restore');
  assert.equal(Q.decide(q, null, { text: 'התעלם 🙈' }), 'closed');
});

test('decide — התראה על מייל שנדחקה: חוזרת כל עוד המייל לא טופל במסד', () => {
  const alert = { kind: 'mail_reply', alert: true, suggestionIds: [11, 12] };
  const q = { owner: 'chat', awaiting: true, draft: alert, key: Q.draftKey(alert), answered: false };
  assert.equal(Q.decide(q, { kind: 'mail_task', alert: true, suggestionIds: [13] }, { alertOpen: () => true }), 'restore');
  assert.equal(Q.decide(q, null, { alertOpen: () => false }), 'closed', 'כבר נענתה — לא שולחים פעמיים');
  assert.equal(Q.decide({ ...q, draft: { kind: 'email' }, key: Q.draftKey({ kind: 'email' }) }, null, { alertOpen: () => true }), 'closed', 'טיוטת מייל רגילה — לא מוחזרת');
});

// סקירה 9.12.26: "📬 מייל לענות" ← טיוטת תשובה ("כן, לשלוח ✅") ← "☀️ מה יש לי היום" (הטיוטה נדחקה) ← "כן, לשלוח ✅" על הטיוטה
// נענה "השאלה הזו כבר לא פתוחה", והתשובה לא יצאה. הצעת תשובה למייל בתוקף שעתיים — כל עוד ההצעה עוד ממתינה, הכפתור מחזיר אותה.
test('📬 טיוטת תשובה למייל (מהמעבר על המיילים) שנדחקה ב"היום" — "כן" עליה חוזר, בתוך שעתיים ועד שנענתה', () => {
  const now = Date.parse('2026-12-09T06:17:00Z');
  const draft = { kind: 'mail_reply', reply: { to: 'x', subject: 's', body: 'b' }, suggestionIds: [41], walk: true, buttons: ['כן ✅', 'לא ❌'], offeredAt: '2026-12-09T06:17:00.000Z' };
  // הטיוטה נדחקה — סומנה "נענתה" כשהשיחה עברה ל"היום" (‎markAnsweredKey‎)
  const q = { id: 'm1', at: now, owner: 'chat', draft, key: Q.draftKey(draft), awaiting: true, answered: true, answer: '' };
  assert.equal(Q.decide(q, null, { text: 'כן, לשלוח ✅', alertOpen: () => true, now: now + 60000 }), 'restore');
  assert.equal(Q.decide(q, null, { text: 'כן, לשלוח ✅', alertOpen: () => false, now: now + 60000 }), 'closed', 'ההצעה כבר טופלה (נשלחה) — לא שולחים פעמיים');
  assert.equal(Q.decide(q, null, { text: 'כן, לשלוח ✅', alertOpen: () => true, now: now + 3 * 60 * 60 * 1000 }), 'closed', 'אחרי שעתיים — לא');
  // טיוטת תשובה בלי הצעה במסד — אין איך לבדוק שלא נשלחה — לא מוחזרת
  const bare = { kind: 'mail_reply', reply: { to: 'x' }, offeredAt: draft.offeredAt };
  assert.equal(Q.decide({ ...q, draft: bare, key: Q.draftKey(bare) }, null, { alertOpen: () => true, now: now + 60000 }), 'closed');
});
