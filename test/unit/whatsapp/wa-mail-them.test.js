'use strict';
/**
 * "כתוב להם …" אחרי מייל לכמה אנשים (סקירה 2.12.26): ה-AI הבין ש"להם" = מי שהיו במייל, אבל שני השמות הגיעו
 * כנמען אחד ("אמיר, רנה") — והבוט ענה "לא מצאתי את 'אמיר, רנה' באנשי הקשר". עכשיו: כמה שמות שמופרדים בפסיק
 * (או ב-ו') — הראשון נמען, השאר בהעתק, כשכל אחד מהם נמצא בדיוק פעם אחת.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Auth = require('../../../server/core/auth');
const { Gmail } = require('../../../server/integrations');
const AiTasks = require('../../../server/tasks/ai-tasks');
const MailThread = require('../../../server/mail/mail-thread');
const Bot = require('../../../server/whatsapp/wa-bot');
const WaMail = require('../../../server/whatsapp/wa-mail');

boot();
D.setSetting('wa_actions', {});

const BOOK = [
  { type: 'external', name: 'אמיר רוני', email: 'amir@x.test' },
  { type: 'external', name: 'רנה צבר', email: 'rena@x.test' },
  { type: 'external', name: 'דנה רון', email: 'dana@x.test' },
  { type: 'external', name: 'דנה כהן', email: 'dana2@x.test' }
];
Bot.init({
  createTask: () => 9001, listProjectsFor: () => [], newTaskProjects: () => [], assignableUserIds: () => [], assignBlockReason: () => '', taskTemplates: () => [],
  tasks: { myTasks: () => [], myOpen: () => [], projectTasks: () => [], canSee: () => true, complete: () => {}, comment: () => {} },
  mail: { searchContacts: (actor, name) => BOOK.filter((c) => name && c.name.includes(String(name).trim())) }
});

function world(t, recipient) {
  Fakes.claude(t, () => ({ intent: 'send_email', ready: true, recipient_name: recipient, recipient_org: '', recipient_email: '', request: 'אם יש בעיה — שיעדכנו', contact_source: 'any', reply: '' }));
  t.mock.method(AiTasks, 'mailContext', async () => '');
  t.mock.method(AiTasks, 'draftInitial', async () => ({ title: 'עדכון', goal: '', success_criteria: '', subject: 'שינוי שעה', body: 'אם יש בעיה — עדכנו בבקשה.', suggestions: [], notes: '', cc_names: [], reply_thread: 0 }));
  t.mock.method(MailThread, 'recentThreads', async () => []);
  t.mock.method(Gmail, 'canSend', () => true);
  t.mock.method(Gmail, 'signatureInfo', async () => ({ state: 'ok' }));
  const u = user({ role: 'employee' });
  return { u, actor: Auth.loadActor('user', u.id) };
}

const fresh = (u) => ({ ...Bot._internal.chatOf(u.id), draft: null, awaiting: false });

test('באג: "כתוב להם…" — "אמיר רוני, רנה צבר" כנמען אחד: טיוטה לאמיר, ורנה בהעתק', async (t) => {
  const { u, actor } = world(t, 'אמיר רוני, רנה צבר');
  const r = await Bot._internal.converse(u, actor, 'כתוב להם שאם יש בעיה שיעדכנו בבקשה', fresh(u));
  assert.equal(r.next?.draft?.kind, 'email', r.reply);
  assert.equal(r.next.draft.contact.email, 'amir@x.test');
  assert.deepEqual(r.next.draft.cc.map((c) => c.email), ['rena@x.test']);
  assert.doesNotMatch(r.reply, /לא מצאתי/);
});

test('"אמיר רוני ורנה צבר" — גם ב-ו\'', async (t) => {
  const { u, actor } = world(t, 'אמיר רוני ורנה צבר');
  const r = await Bot._internal.converse(u, actor, 'כתוב להם שיעדכנו', fresh(u));
  assert.equal(r.next?.draft?.contact?.email, 'amir@x.test', r.reply);
  assert.deepEqual(r.next.draft.cc.map((c) => c.email), ['rena@x.test']);
});

test('אחד השמות לא חד-משמעי ("דנה") — לא מנחשים: נשאר "לא מצאתי"', async (t) => {
  const { u, actor } = world(t, 'אמיר רוני, דנה');
  const r = await Bot._internal.converse(u, actor, 'כתוב להם', fresh(u));
  assert.notEqual(r.next?.draft?.kind, 'email');
});

test('splitNames — פסיק, ו\'; שם שמתחיל ב-ו\' לא מתפצל לבד', () => {
  assert.deepEqual(WaMail.splitNames('אמיר רוני, רנה צבר'), ['אמיר רוני', 'רנה צבר']);
  assert.deepEqual(WaMail.splitNames('אמיר רוני ורנה צבר'), ['אמיר רוני', 'רנה צבר']);
  assert.deepEqual(WaMail.splitNames('ולד לוקץ\''), ['ולד לוקץ\'']);
});
