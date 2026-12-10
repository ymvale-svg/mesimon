'use strict';
/**
 * 💡 אישור הצעה מהבוט ("למשימה ✅" במעבר על "היום", "אשר א") — יעד שכבר עבר הופך להיום (סקירה 10.12.26).
 * באג: הצעה מקבוצת וואטסאפ עם יעד של לפני תשעה ימים אושרה במעבר בבוקר, והמשימה נפתחה עם היעד הישן — כבר באיחור.
 * הצעה בלי יעד נפתחה להיום כבר קודם; עכשיו גם יעד שעבר. יעד עתידי — נשאר.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const MailScan = require('../../../server/mail/mail-scan');
const WaMail = require('../../../server/whatsapp/wa-mail');

boot();
D.setSetting('wa_actions', {});

const ymd = (days) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date(Date.now() + days * 86400000));

function sug(u, dueDate) {
  const at = new Date().toISOString();
  return Number(D.run(
    `INSERT INTO ai_suggestions (user_id, kind, status, gmail_id, header_id, from_name, from_email, subject, data, received_at, created_at)
     VALUES (?, 'task', 'pending', ?, ?, ?, ?, ?, ?, ?, ?)`,
    u.id, `pd${Math.random()}`, `<pd${Math.random()}@x>`, 'קבוצת תזכורות', '', 'לקבוע זום עם היועצים',
    JSON.stringify({ title: 'לקבוע זום עם היועצים', summary: 'מהקבוצה', dueDate }), at, at
  ).lastInsertRowid);
}

async function approveWith(t, dueDate) {
  const u = user({ role: 'employee', full_name: 'מלכה בדיקה' });
  const actor = { type: 'user', id: u.id, role: u.role, name: u.full_name };
  const id = sug(u, dueDate);
  const seen = [];
  t.mock.method(MailScan, 'approve', async (sid, a, edits) => { seen.push(edits); return 9001; });
  const out = (reply, next, log) => ({ reply, next, log });
  const r = await WaMail.suggestionDecision(actor, { approve: true, letters: ['א'] }, { suggestions: [id] }, { dry: false, out });
  return { edits: seen[0], reply: r.reply };
}

test('באג: יעד שכבר עבר — המשימה נפתחת להיום, וההודעה לא מציגה את התאריך הישן', async (t) => {
  const { edits, reply } = await approveWith(t, ymd(-9));
  assert.equal(edits.dueDate, ymd(0));
  assert.doesNotMatch(reply, /📅/);
});

test('יעד עתידי — נשאר כמו שהוא', async (t) => {
  const { edits, reply } = await approveWith(t, ymd(3));
  assert.equal(edits.dueDate, ymd(3));
  assert.match(reply, /📅/);
});

test('בלי יעד — להיום, כמו קודם', async (t) => {
  const { edits } = await approveWith(t, '');
  assert.equal(edits.dueDate, ymd(0));
});
