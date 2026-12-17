'use strict';
/**
 * "שלח מייל לעמל" — 3 נמענים אפשריים (יומן 17.12.26, שיחה קולית): הבוט הציג רשימה ממוספרת "השיבו במספר", העובד לא ענה
 * במספר והבוט חזר על אותה שאלה. לפי CLAUDE.md — בחירה בכפתורים: עד 3 נמענים — כפתור לכל אחד, והכיתוב הוא התשובה.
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

boot();
D.setSetting('wa_actions', {});

const BOOK = [
  { type: 'external', name: 'סאלח חדד', organization: 'עמל - עאנס', email: 'saleh@x.test' },
  { type: 'external', name: 'עלי מנסור', organization: 'עמל - הרצל 97', email: 'ali@x.test' },
  { type: 'external', name: 'שיימה נסאר', organization: 'עמל - מזכירות', email: 'sh@x.test' },
  { type: 'external', name: 'דנה רון', organization: 'א', email: 'd1@x.test' },
  { type: 'external', name: 'דנה רון', organization: 'ב', email: 'd2@x.test' }
];
Bot.init({
  createTask: () => 9001, listProjectsFor: () => [], newTaskProjects: () => [], assignableUserIds: () => [], assignBlockReason: () => '', taskTemplates: () => [],
  tasks: { myTasks: () => [], myOpen: () => [], projectTasks: () => [], canSee: () => true, complete: () => {}, comment: () => {} },
  mail: { searchContacts: (actor, name) => BOOK.filter((c) => name && `${c.name} ${c.organization}`.includes(String(name).trim())) }
});

function world(t, recipient, org = '') {
  Fakes.claude(t, () => ({ intent: 'send_email', ready: true, recipient_name: recipient, recipient_org: org, recipient_email: '', request: 'לעדכן על הפגישה', contact_source: 'any', reply: '' }));
  t.mock.method(AiTasks, 'mailContext', async () => '');
  t.mock.method(AiTasks, 'draftInitial', async () => ({ title: 'עדכון', goal: '', success_criteria: '', subject: 'פגישה', body: 'עדכון על הפגישה.', suggestions: [], notes: '', cc_names: [], reply_thread: 0 }));
  t.mock.method(MailThread, 'recentThreads', async () => []);
  t.mock.method(Gmail, 'canSend', () => true);
  t.mock.method(Gmail, 'signatureInfo', async () => ({ state: 'ok' }));
  const u = user({ role: 'employee' });
  return { u, actor: Auth.loadActor('user', u.id) };
}
const fresh = (u) => ({ ...Bot._internal.chatOf(u.id), draft: null, awaiting: false });

test('3 נמענים — כפתור לכל אחד (בלי "השיבו במספר"), ולחיצה על הכפתור פותחת טיוטה אליו', async (t) => {
  const { u, actor } = world(t, 'עמל');
  const r = await Bot._internal.converse(u, actor, 'שלח מייל לעמל', fresh(u));
  assert.equal(r.next?.draft?.kind, 'email_pick', r.reply);
  assert.deepEqual(r.buttons, ['סאלח חדד', 'עלי מנסור', 'שיימה נסאר']);
  assert.doesNotMatch(r.reply, /השיבו במספר/);
  const r2 = await Bot._internal.converse(u, actor, 'עלי מנסור', { ...Bot._internal.chatOf(u.id), ...r.next });
  assert.equal(r2.next?.draft?.kind, 'email', r2.reply);
  assert.equal(r2.next.draft.contact.email, 'ali@x.test');
});

test('שני נמענים באותו שם — הכפתור עם החברה', async (t) => {
  const { u, actor } = world(t, 'דנה רון');
  const r = await Bot._internal.converse(u, actor, 'שלח מייל לדנה רון', fresh(u));
  assert.equal(r.buttons?.length, 2, r.reply);
  assert.notEqual(r.buttons[0], r.buttons[1]);
  const r2 = await Bot._internal.converse(u, actor, r.buttons[1], { ...Bot._internal.chatOf(u.id), ...r.next });
  assert.equal(r2.next?.draft?.contact?.email, 'd2@x.test', r2.reply);
});
