'use strict';
/**
 * ✕ על הצעה מקבוצת וואטסאפ ← ✅ על ההודעה בקבוצה (הוחלט 29.11.26).
 * "ביטול" בהודעה הקופצת ← ה-✅ יורד.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Scan = require('../../../server/mail/mail-scan');
const Ports = require('../../../server/core/ports');

boot();

function fakeBot(t) {
  const calls = [];
  const undo = Ports.provide('waBot', {
    markDone: (...args) => calls.push(['done', ...args]),
    unmarkDone: (...args) => calls.push(['undone', ...args])
  });
  t.after(undo);
  return calls;
}

let seq = 0;
function suggestion(userId, { header = `wa:MSG${++seq}`, data = {}, kind = 'task', status = 'pending' } = {}) {
  const full = { source: 'whatsapp', title: 'לשלוח לחן מייל', groupName: 'תזכורות', chatId: '123@g.us', ...data };
  const info = D.run(
    `INSERT INTO ai_suggestions (user_id, kind, status, gmail_id, header_id, from_name, from_email, subject, data, created_at, decided_at)
     VALUES (?, ?, ?, '', ?, 'מלכה', '', ?, ?, ?, ?)`,
    userId, kind, status, header, full.title, JSON.stringify(full), D.nowIso(), status === 'pending' ? null : D.nowIso()
  );
  return Number(info.lastInsertRowid);
}
const actorOf = (u) => ({ id: u.id, name: u.full_name });

test('✕ על הצעה מקבוצה — ✅ על ההודעה בקבוצה', (t) => {
  const calls = fakeBot(t);
  const u = user();
  const id = suggestion(u.id, { header: 'wa:ABC' });
  Scan.reject(id, actorOf(u));
  assert.equal(calls.length, 1);
  const [what, msgId, chatId, opts] = calls[0];
  assert.equal(what, 'done');
  assert.equal(msgId, 'ABC');
  assert.equal(chatId, '123@g.us');
  assert.equal(opts.reason, 'rejected');
  assert.equal(opts.by.id, u.id);
});

test('✕ על הצעה ממייל או מהוואטסאפ האישי — שום דבר לא נשלח לקבוצה', (t) => {
  const calls = fakeBot(t);
  const u = user();
  Scan.reject(suggestion(u.id, { header: '<m1@mail>', data: { source: 'email', chatId: undefined } }), actorOf(u));
  Scan.reject(suggestion(u.id, { header: 'wap:972500000000:X1', data: { personal: true, chatPhone: '972500000000' } }), actorOf(u));
  assert.deepEqual(calls, []);
});

test('כמה הצעות מאותה הודעה — ✅ רק כשהאחרונה נדחתה', (t) => {
  const calls = fakeBot(t);
  const u = user();
  const a = suggestion(u.id, { header: 'wa:TWO' });
  const b = suggestion(u.id, { header: 'wa:TWO', data: { title: 'משימה שנייה' } });
  Scan.reject(a, actorOf(u));
  assert.deepEqual(calls, [], 'עוד הצעה ממתינה');
  Scan.reject(b, actorOf(u));
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], 'TWO');
});

test('הודעה שכבר נפתחה ממנה משימה — לא שולחים ✅ שוב', (t) => {
  const calls = fakeBot(t);
  const u = user();
  suggestion(u.id, { header: 'wa:APP', status: 'approved' });
  Scan.reject(suggestion(u.id, { header: 'wa:APP' }), actorOf(u));
  assert.deepEqual(calls, []);
});

test('"ביטול" אחרי ✕ — ה-✅ יורד מההודעה', (t) => {
  const calls = fakeBot(t);
  const u = user();
  const id = suggestion(u.id, { header: 'wa:UNDO' });
  Scan.reject(id, actorOf(u));
  Scan.restore(id, actorOf(u));
  assert.deepEqual(calls.map((c) => [c[0], c[1]]), [['done', 'UNDO'], ['undone', 'UNDO']]);
  assert.equal(D.get('SELECT status FROM ai_suggestions WHERE id = ?', id).status, 'pending');
});

test('"ביטול" כשההודעה כבר אושרה אצל מישהו אחר — ה-✅ נשאר', (t) => {
  const calls = fakeBot(t);
  const u = user();
  const other = user();
  const id = suggestion(u.id, { header: 'wa:KEEP' });
  Scan.reject(id, actorOf(u));
  suggestion(other.id, { header: 'wa:KEEP', status: 'approved' });
  calls.length = 0;
  Scan.restore(id, actorOf(u));
  assert.deepEqual(calls, []);
});
