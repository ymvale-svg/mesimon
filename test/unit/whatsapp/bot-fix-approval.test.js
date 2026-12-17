'use strict';
/**
 * 🛠 תיקון אוטומטי של שיחה שנתקעה (17.12.26): הסוקר שולח בעיה + תיקון, הבוט מעביר למנהל המערכת עם *כן* / *לא*.
 * "כן" — מאושר (הסוקר ממזג בסבב הבא); "לא" — נדחה. הסוקר רק מדווח מוזג / נכשל, ורק על מה שאושר. בלי רשת.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Auth = require('../../../server/core/auth');
const WhatsApp = require('../../../server/integrations/whatsapp');
const Bot = require('../../../server/whatsapp/wa-bot');
const Review = require('../../../server/whatsapp/bot-review');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});
let seq = 0;

function setup(t) {
  D.setSetting('bot_fixes', []);
  D.run("UPDATE users SET status = 'inactive' WHERE role = 'superadmin'");
  const admin = user({ role: 'superadmin', full_name: `מנהל תיקונים ${++seq}`, phone: `97250770000${seq}` });
  const calls = [];
  t.mock.method(WhatsApp, 'call', async (ch, method, opts) => { calls.push({ method, body: opts?.body }); return { idMessage: `F${seq}` }; });
  return { admin, calls, actor: Auth.loadActor('user', admin.id) };
}

const FIX = { title: 'קובץ אבד אחרי "לא"', problem: 'העובד דחה קבלת סחורה, והבקשה על הקובץ לא קיבלה אותו', example: 'פרק לי את המחירון לאקסל', fix: 'הקובץ נשאר לבקשה הבאה', tests: '2839 בדיקות עברו', branch: 'claude/autofix-1' };

test('הצעה — נשלחת למנהל המערכת בבוט עם הבעיה, התיקון וכפתורי כן / לא', async (t) => {
  const { admin, calls } = setup(t);
  const r = await Review.proposeFix(FIX);
  assert.equal(r.sent, 1);
  const msg = calls.find((c) => c.method === 'sendInteractiveButtonsReply');
  assert.equal(msg.body.chatId, `${admin.phone}@c.us`);
  assert.match(msg.body.body, /תיקון לבוט #1 — לאישור/);
  assert.match(msg.body.body, /הבעיה:.*דחה קבלת סחורה/);
  assert.match(msg.body.body, /התיקון:.*לבקשה הבאה/);
  assert.equal(Bot._internal.chatOf(admin.id).draft.kind, 'bot_fix');
  assert.equal(Review.listBotFixes('pending').fixes.length, 1);
});

test('"כן ✅" — מאושר; הסוקר מסמן מוזג, והמאשר מקבל הודעה', async (t) => {
  const { admin, calls, actor } = setup(t);
  await Review.proposeFix(FIX);
  const r = await Bot._internal.converse(admin, actor, 'כן ✅', Bot._internal.chatOf(admin.id));
  assert.match(r.reply, /תיקון #1 אושר/);
  assert.equal(Review.botFix(1).status, 'approved');
  assert.equal(Review.listBotFixes('approved').fixes.length, 1);
  calls.length = 0;
  Review.setBotFix(1, 'merged', { note: 'abc123' });
  assert.equal(Review.botFix(1).status, 'merged');
});

test('"לא ❌" — נדחה, ולא מאושר אחר כך', async (t) => {
  const { admin, actor } = setup(t);
  await Review.proposeFix(FIX);
  const r = await Bot._internal.converse(admin, actor, 'לא ❌', Bot._internal.chatOf(admin.id));
  assert.match(r.reply, /נדחה/);
  assert.equal(Review.botFix(1).status, 'rejected');
});

test('ענף שאינו claude/… — נדחה; בלי בעיה או תיקון — נדחה', async (t) => {
  setup(t);
  await assert.rejects(() => Review.proposeFix({ ...FIX, branch: 'main' }), /ענף/);
  await assert.rejects(() => Review.proposeFix({ ...FIX, fix: '' }), /חסרים/);
});

test('🔐 רק מנהל מערכת מאשר: עובד שענה "כן" על תיקון — לא מאושר', async (t) => {
  setup(t);
  await Review.proposeFix(FIX);
  const worker = user({ role: 'employee', full_name: `עובד ${++seq}`, phone: `97250660000${seq}` });
  const actor = Auth.loadActor('user', worker.id);
  Bot._internal.saveChat(worker.id, { ...Bot._internal.chatOf(worker.id), draft: { kind: 'bot_fix', id: 1 }, awaiting: true });
  const r = await Bot._internal.converse(worker, actor, 'כן ✅', Bot._internal.chatOf(worker.id));
  assert.match(r.reply, /רק מנהל מערכת/);
  assert.equal(Review.botFix(1).status, 'pending');
});

// 🛠 מיזוג מיד עם האישור (17.12.26, "המיזוג לא קורה לבד") — GitHub מזויף
const GitHub = require('../../../server/integrations/github');

test('"כן" עם GitHub מוגדר — ממזג מיד אחרי שהבדיקות בענף עברו, והמאשר מקבל "מוזג"', async (t) => {
  const { admin, calls, actor } = setup(t);
  D.setSetting('bot_fix_repo', 'acme/repo');
  t.mock.method(GitHub, 'isEnabled', () => true);
  const states = ['pending', 'success'];
  const merged = [];
  t.mock.method(GitHub, 'branchChecks', async () => states.shift());
  t.mock.method(GitHub, 'mergeBranch', async (repo, head) => { merged.push([repo, head]); return 'abcdef1234567'; });
  const autoMerge = Review.autoMerge;
  const started = [];
  t.mock.method(Review, 'autoMerge', async (id) => { started.push(id); });  // ברקע בבוט — כאן רק נרשם, וקוראים ישירות
  await Review.proposeFix(FIX);
  const r = await Bot._internal.converse(admin, actor, 'כן ✅', Bot._internal.chatOf(admin.id));
  assert.match(r.reply, /ממזג עכשיו/);
  assert.deepEqual(started, [1], 'האישור מפעיל את המיזוג');
  calls.length = 0;
  assert.equal(await autoMerge(1, { wait: async () => {} }), 'merged');
  assert.deepEqual(merged, [['acme/repo', 'claude/autofix-1']]);
  assert.equal(Review.botFix(1).status, 'merged');
  assert.equal(Review.botFix(1).note, 'abcdef12');
  assert.ok(calls.some((c) => /תיקון #1 מוזג/.test(JSON.stringify(c.body))));
});

test('מיזוג מיד: בדיקות שנכשלו — "לא מוזג"; התנגשות — נשאר מאושר לסוקר; בלי GitHub — כלום', async (t) => {
  setup(t);
  D.setSetting('bot_fix_repo', 'acme/repo');
  await Review.proposeFix(FIX);
  Review.setBotFix(1, 'approved', { by: { id: 1, name: 'א' } });
  assert.equal(await Review.autoMerge(1), 'off', 'בלי GITHUB_TOKEN');
  t.mock.method(GitHub, 'isEnabled', () => true);
  t.mock.method(GitHub, 'branchChecks', async () => 'success');
  t.mock.method(GitHub, 'mergeBranch', async () => { throw new Error('GitHub POST /repos/acme/repo/merges החזיר 409: conflict'); });
  assert.equal(await Review.autoMerge(1, { wait: async () => {} }), 'later');
  assert.equal(Review.botFix(1).status, 'approved');
  GitHub.branchChecks.mock.mockImplementation(async () => 'failure');
  assert.equal(await Review.autoMerge(1, { wait: async () => {} }), 'failed');
  assert.equal(Review.botFix(1).status, 'failed');
  assert.equal(await Review.autoMerge(1), 'done', 'כבר לא מאושר');
});
