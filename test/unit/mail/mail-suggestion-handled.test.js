'use strict';
/**
 * הערה של עובדת (25.11): "לפעמים רושם לי 'ההצעה כבר טופלה' ולא נותן לי ליצור את המשימה". ההודעה לא אמרה מה קרה.
 * עכשיו: הצעה שדולגה או נדחתה — אפשר ליצור ממנה משימה (העובדת פתחה אותה שוב בכוונה); הצעה שכבר נפתחה ממנה משימה
 * (ידנית, לבד או בבוט) או שצורפה למשימה — ההודעה אומרת לאיזו משימה, ולא נפתחת משימה כפולה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const MailScan = require('../../../server/mail/mail-scan');

boot();
MailScan.init({
  createTask: (actor, body) => Number(D.run(
    "INSERT INTO tasks (title, board_id, assignee_type, assignee_id, status, priority, created_at, created_by, status_changed_at) VALUES (?, 1, 'user', ?, 'new', 'normal', ?, ?, ?)",
    body.title, actor.id, D.nowIso(), actor.id, D.nowIso()).lastInsertRowid)
});

function suggestion(u, status = 'pending', taskId = null) {
  return Number(D.run(
    `INSERT INTO ai_suggestions (user_id, kind, status, task_id, gmail_id, header_id, from_name, from_email, subject, data, received_at, created_at)
     VALUES (?, 'task', ?, ?, ?, ?, 'מורן', 'm@example.test', 'פרוטוקולים', ?, ?, ?)`,
    u.id, status, taskId, `g${Math.random()}`, `h${Math.random()}`, JSON.stringify({ title: 'לטפל בפרוטוקולים', people: [], checklist: [] }), D.nowIso(), D.nowIso()
  ).lastInsertRowid);
}

test('הצעה שדולגה / נדחתה — "יצירת המשימה" יוצרת משימה', () => {
  const u = user({ role: 'employee' });
  for (const st of ['skipped', 'rejected']) {
    const id = suggestion(u, st);
    const taskId = MailScan.approve(id, u, {});
    assert.ok(taskId, st);
    assert.equal(D.get('SELECT status FROM ai_suggestions WHERE id = ?', id).status, 'approved', st);
  }
});

test('הצעה שכבר נפתחה ממנה משימה — ההודעה אומרת איזו, בלי משימה כפולה', () => {
  const u = user({ role: 'employee' });
  const t = Number(D.run("INSERT INTO tasks (title, board_id, assignee_type, assignee_id, status, priority, created_at, created_by, status_changed_at) VALUES ('לטפל בפרוטוקולים', 1, 'user', ?, 'new', 'normal', ?, ?, ?)",
    u.id, D.nowIso(), u.id, D.nowIso()).lastInsertRowid);
  const before = D.get('SELECT COUNT(*) AS n FROM tasks').n;
  for (const st of ['approved', 'auto', 'joined']) {
    const id = suggestion(u, st, t);
    assert.throws(() => MailScan.approve(id, u, {}), (err) => new RegExp(`#${t}`).test(err.message) && /לטפל בפרוטוקולים/.test(err.message), st);
  }
  assert.equal(D.get('SELECT COUNT(*) AS n FROM tasks').n, before);
});

/*
 * המשך (29.11): הצעה מהממתינות (לא "מייל שאני בוחר/ת") — העובדת פתחה את המייל ב-Gmail ("המייל ↗") או ענתה עליו
 * בזמן שהדיאלוג פתוח, והבדיקה "כבר נקרא / כבר נענה" (‎dropAnswered‎) סימנה את ההצעה ‎read‎ / ‎replied‎. היא עדיין
 * רוצה את המשימה — "יצירת המשימה" יוצרת אותה.
 */
test('הצעה שירדה כי המייל נקרא / נענה בינתיים — "יצירת המשימה" יוצרת משימה', () => {
  const u = user({ role: 'employee' });
  for (const st of ['read', 'replied']) {
    const id = suggestion(u, st);
    const taskId = MailScan.approve(id, u, {});
    assert.ok(taskId, st);
    assert.equal(D.get('SELECT status FROM ai_suggestions WHERE id = ?', id).status, 'approved', st);
  }
});

/*
 * "הפוך למשימת AI" מהצעה (‎api-ai.js‎ → ‎MailScan.reopenable‎ / ‎markConverted‎) — אותו כלל כמו "יצירת המשימה":
 * הצעה שדולגה, נדחתה, נקראה או נענתה בינתיים — נפתחת; שכבר נפתחה ממנה משימה — ההודעה אומרת איזו.
 */
test('"הפוך למשימת AI" — הצעה שנקראה / נענתה / דולגה בינתיים נפתחת ומסומנת', () => {
  const u = user({ role: 'employee' });
  for (const st of ['pending', 'skipped', 'rejected', 'read', 'replied']) {
    const id = suggestion(u, st);
    assert.equal(MailScan.reopenable(MailScan.suggestionById(id)), true, st);
    const t = Number(D.run("INSERT INTO tasks (title, board_id, assignee_type, assignee_id, status, priority, created_at, created_by, status_changed_at) VALUES ('ai', 1, 'user', ?, 'new', 'normal', ?, ?, ?)",
      u.id, D.nowIso(), u.id, D.nowIso()).lastInsertRowid);
    assert.ok(MailScan.markConverted(id, u.id, t), st);
    const row = D.get('SELECT status, task_id FROM ai_suggestions WHERE id = ?', id);
    assert.deepEqual([row.status, row.task_id], ['approved', t], st);
  }
});

test('"הפוך למשימת AI" — הצעה שכבר נפתחה ממנה משימה: לא נפתחת שוב, וההודעה אומרת איזו', () => {
  const u = user({ role: 'employee' });
  const t = Number(D.run("INSERT INTO tasks (title, board_id, assignee_type, assignee_id, status, priority, created_at, created_by, status_changed_at) VALUES ('לטפל בפרוטוקולים', 1, 'user', ?, 'new', 'normal', ?, ?, ?)",
    u.id, D.nowIso(), u.id, D.nowIso()).lastInsertRowid);
  const id = suggestion(u, 'approved', t);
  const sug = MailScan.suggestionById(id);
  assert.equal(MailScan.reopenable(sug), false);
  assert.match(MailScan.handledText(sug), new RegExp(`#${t}`));
  assert.equal(MailScan.markConverted(id, u.id, t + 1), null);
  assert.equal(D.get('SELECT task_id FROM ai_suggestions WHERE id = ?', id).task_id, t);
});
