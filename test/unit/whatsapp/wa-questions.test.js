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
  assert.equal(Q.decide(q, null, { text: 'להעביר למחר ✅', today: '2026-12-02' }), 'closed', 'ביום שאליו העבירו — כבר לא בתוקף');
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
