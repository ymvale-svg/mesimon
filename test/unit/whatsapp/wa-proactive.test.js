'use strict';
/**
 * 🕗 הודעות יזומות (הוחלט 11.11.26):
 *   • רק בימי העבודה של העובד, 08:15–17:00; סיכום סוף היום ב-17:00 הוא האחרון.
 *   • הצעה לקבלת סחורה שלא נענתה — לא חוזרת ("אם הוא יתעלם, אז הוא יתעלם").
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Bot = require('../../../server/whatsapp/wa-bot');
const MailActions = require('../../../server/mail/mail-actions');

boot();
const X = Bot._internal;
// נובמבר — ישראל ב-UTC+2. 11.11.26 — יום ד׳; 13.11.26 — יום ו׳
const il = (ymd, hhmm) => new Date(`${ymd}T${hhmm}:00+02:00`);

test('workHours — 08:15 עד 17:00 בלבד', () => {
  assert.equal(Bot.workHours(null, { date: il('2026-11-11', '08:10') }), false);
  assert.equal(Bot.workHours(null, { date: il('2026-11-11', '08:15') }), true);
  assert.equal(Bot.workHours(null, { date: il('2026-11-11', '16:59') }), true);
  assert.equal(Bot.workHours(null, { date: il('2026-11-11', '17:00') }), false);
  assert.equal(Bot.workHours(null, { date: il('2026-11-11', '21:00') }), false);
});

test('workHours — סיכום סוף היום: עד חצי שעה אחרי 17:00, לא יותר', () => {
  assert.equal(Bot.workHours(null, { graceMin: 30, date: il('2026-11-11', '17:05') }), true);
  assert.equal(Bot.workHours(null, { graceMin: 30, date: il('2026-11-11', '17:30') }), false);
});

test('workHours — לא ביום שאינו יום עבודה של העובד', () => {
  const u = user();
  assert.equal(Bot.workHours(u.id, { date: il('2026-11-11', '10:00') }), true);
  assert.equal(Bot.workHours(u.id, { date: il('2026-11-13', '10:00') }), false, 'שישי');
});

test('workHours — השעות ניתנות לשינוי בהגדרה', (t) => {
  D.setSetting('wa_proactive_hours', '09:00-16:00');
  t.after(() => D.setSetting('wa_proactive_hours', '08:15-17:00'));
  assert.equal(Bot.workHours(null, { date: il('2026-11-11', '08:30') }), false);
  assert.equal(Bot.workHours(null, { date: il('2026-11-11', '15:59') }), true);
});

test('📄 חשבונית שהגיעה במייל — הבוט לא מציע קבלת סחורה (הוסר 03.12.26); היא נשארת למשימון פריוריטי', async () => {
  const u = user();
  D.run(
    `INSERT INTO mail_goods_docs (user_id, gmail_id, box, kind, filename, mime, supplier, from_name, from_email, subject, status, created_at)
     VALUES (?, 'never-offer', 0, 'invoice', 'inv.pdf', 'application/pdf', 'ספק', 'ספק', 's@x.co', 'חשבונית', 'pending', ?)`,
    u.id, D.nowIso()
  );
  assert.equal(await MailActions.nextQuestion(u.id, { goods: true, deadline: false, followup: false, form: false }), null);
  assert.equal(D.get("SELECT status FROM mail_goods_docs WHERE user_id = ? AND gmail_id = 'never-offer'", u.id).status, 'pending');
  assert.equal(require('../../../server/whatsapp/wa-actions').byKey('goods_offer'), null, 'אין פעולה כזו בהגדרות הבוט');
});

test('📦 מי פתח אי פעם קבלת סחורה בפריוריטי', () => {
  const GR = require('../../../server/priority').GoodsReceipt;
  const never = user();
  const old = user();
  const fresh = user();
  assert.equal(GR.everOpened(never.id), false);
  // מלפני הרישום — מיומן הבוט
  D.run(`INSERT INTO wa_log (at, channel, user_id, action, result, status) VALUES (?, 'private', ?, 'goods_receipt', 'GR סופי GR2600123', 'ok')`, D.nowIso(), old.id);
  D.run(`INSERT INTO wa_log (at, channel, user_id, action, result, status) VALUES (?, 'private', ?, 'goods_receipt', 'קבלת סחורה — לא מורשה', 'ok')`, D.nowIso(), never.id);
  assert.equal(GR.everOpened(old.id), true);
  assert.equal(GR.everOpened(never.id), false, 'ניסה ולא פתח — לא נחשב');
  GR.markOpened(fresh.id);
  assert.equal(GR.everOpened(fresh.id), true);
});

test('staleQuestion — שאלת פרטים בפנייה לספקים: לא פגה אחרי חצי שעה; שאלת אישור — כן', () => {
  const { staleQuestion } = require('../../../server/whatsapp/wa-proactive');
  const askedAt = new Date(Date.now() - 33 * 60 * 1000).toISOString();
  assert.equal(staleQuestion(1, { draft: { kind: 'rfq', step: 'details', rfqId: 1, askedAt } }, 'גנרטור 200 אמפר'), false);
  assert.equal(staleQuestion(1, { draft: { kind: 'rfq', step: 'review', rfqId: 1, askedAt } }, 'גנרטור 200 אמפר'), true);
  const old = new Date(Date.now() - 4 * 60 * 60 * 1000).toISOString();
  assert.equal(staleQuestion(1, { draft: { kind: 'rfq', step: 'details', rfqId: 1, askedAt: old } }, 'גנרטור'), true, 'אחרי 3 שעות — פגה');
});
