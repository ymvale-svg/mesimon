'use strict';
/**
 * 📝📅 "משימה וגם ליומן" (סקירה 8.12.26): "תוסיף לי משימה וגם ליומן" ← הבוט שאל מה ולמתי ← הכין טיוטת משימה,
 * והיומן נשכח. ו"תתאם ביומן" על טיוטת משימה (סקירה 1.12.26) — הבוט ענה שאין לו אפשרות.
 * עכשיו: הטיוטה זוכרת את היומן, ו"כן" פותח את המשימה וגם קובע ביומן (או שואל באיזו שעה).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
boot();
const Fakes = require('../../fakes');
const Auth = require('../../../server/core/auth');
const Calendar = require('../../../server/meetings/calendar');
const { Gmail } = require('../../../server/integrations');
const Bot = require('../../../server/whatsapp/wa-bot');

D.setSetting('wa_actions', {});
const created = [];
Bot.init({
  createTask: (actor, body) => { created.push(body); return 9100 + created.length; },
  listProjectsFor: () => [], newTaskProjects: () => [], assignableUserIds: () => [], assignBlockReason: () => '', taskTemplates: () => [],
  tasks: { myTasks: () => [], myOpen: () => [], projectTasks: () => [], canSee: () => true, complete: () => {}, comment: () => {} },
  mail: {}
});

const NOW = '2026-12-15T08:00:00Z'; // יום שלישי, 10:00 בישראל
const CAL = (x) => ({ intent: 'none', query: '', from_date: '', to_date: '', time: '', direction: 'any', title: '', people: [], minutes: 0, location_type: 'none', location: '', ...x });
const DRAFT = { title: 'לבקש מגלעד לחתום על הסכמי החכירה', summary: '', assignee_user_id: 0, due_date: '2026-12-16', priority: 'normal', project_id: 0, project_suggested: false, checklist: [], template_id: 0 };

function setup(t, { chat = [], cal = CAL({}) } = {}) {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(NOW) });
  t.mock.method(Calendar, 'isConnected', () => true);
  t.mock.method(Gmail, 'has', () => true);
  const posts = [];
  t.mock.method(Gmail, 'googleCall', async (who, url, params = {}, opts = {}) => {
    if ((opts.method ?? 'GET') === 'POST') { posts.push(opts.body); return { id: `ev-${posts.length}`, etag: 'e1' }; }
    return { items: [] };
  });
  const answers = [...chat];
  Fakes.claude(t, (opts) => (opts.feature === 'meetings.calendar_chat' ? cal
    : opts.feature === 'bot.chat' ? (answers.length > 1 ? answers.shift() : answers[0]) : {}));
  created.length = 0;
  return { posts };
}

async function talk(u, lines) {
  const actor = Auth.loadActor('user', u.id);
  let state = { ...Bot._internal.chatOf(u.id), greetedOn: '2026-12-15' };
  let r;
  for (const text of lines) {
    r = await step(u, text, state);
    state = r.next;
  }
  return r;
}

/** הודעה אחת — וההיסטוריה נשמרת כמו ב-‎handleDirect‎ */
async function step(u, text, state) {
  const r = await Bot._internal.converse(u, Auth.loadActor('user', u.id), text, state);
  return { ...r, next: { history: [], ...state, ...r.next } };
}

test('"תוסיף לי משימה וגם ליומן" ← פרטים עם שעה ← "כן": המשימה נפתחת וגם נקבעת ביומן', async (t) => {
  const { posts } = setup(t, {
    chat: [
      { intent: 'create_task', ready: false, reply: 'בשמחה 🙂 מה המשימה, ולמתי לשים אותה ביומן?', draft: { ...DRAFT, title: '', due_date: '' } },
      { intent: 'create_task', ready: true, reply: '', draft: DRAFT }
    ],
    cal: CAL({ intent: 'create', from_date: '2026-12-16', time: '10:00' })
  });
  const u = user({ role: 'employee', email: 'tc1@example.test' });
  const r = await talk(u, ['תוסיף לי משימה וגם ליומן', 'לבקש מגלעד מחר ב-10 לחתום על הסכמי החכירה']);
  assert.match(r.reply, /וגם ביומן: .*10:00/);
  assert.match(r.reply, /לפתוח ולשים ביומן\?/);
  const done = await step(u, 'כן', r.next);
  assert.match(done.reply, /נפתחה משימה: לבקש מגלעד/);
  assert.match(done.reply, /נקבע ביומן: \*לבקש מגלעד/);
  assert.equal(created.length, 1);
  assert.equal(posts.length, 1);
  assert.equal(new Date(posts[0].start.dateTime).toISOString(), '2026-12-16T08:00:00.000Z');
  assert.ok(!(posts[0].attendees ?? []).length, 'זמן ביומן למשימה — בלי הזמנות');
});

test('בלי שעה — "כן" פותח את המשימה ושואל באיזו שעה; התשובה קובעת ביומן', async (t) => {
  const { posts } = setup(t, {
    chat: [{ intent: 'create_task', ready: true, reply: '', draft: DRAFT }],
    cal: CAL({ intent: 'none' })
  });
  const u = user({ role: 'employee', email: 'tc2@example.test' });
  const r = await talk(u, ['תפתח לי משימה לבקש מגלעד לחתום מחר, וגם ליומן']);
  assert.match(r.reply, /וגם ביומן — .*אחרי האישור אשאל באיזו שעה/);
  const actor = Auth.loadActor('user', u.id);
  const done = await step(u, 'כן', r.next);
  assert.match(done.reply, /נפתחה משימה/);
  assert.match(done.reply, /באיזו שעה לשים ביומן/);
  assert.equal(done.next.draft?.kind, 'calendar_new');
  // "ב-14" — היומן הרגיל ממשיך
  t.mock.method(Gmail, 'has', () => true);
  Fakes.claude(t, (opts) => (opts.feature === 'meetings.calendar_chat' ? CAL({ intent: 'create', from_date: '2026-12-16', time: '14:00', title: DRAFT.title }) : {}));
  const r3 = await step(u, 'ב-14', done.next);
  assert.match(r3.reply, /לקבוע ביומן\?/);
  const r4 = await step(u, 'כן', r3.next);
  assert.match(r4.reply, /נקבע ביומן/);
  assert.equal(posts.length, 1);
  assert.equal(created.length, 1);
});

test('"תתאם ביומן" על טיוטת משימה — היומן מצטרף לטיוטה (לא "אין לי אפשרות")', async (t) => {
  const { posts } = setup(t, {
    chat: [{ intent: 'create_task', ready: true, reply: '', draft: DRAFT }],
    cal: CAL({ intent: 'create', from_date: '2026-12-16', time: '09:30' })
  });
  const u = user({ role: 'employee', email: 'tc3@example.test' });
  const r = await talk(u, ['תפתח לי משימה לבקש מגלעד לחתום', 'תתאם ביומן מחר ב-9:30']);
  assert.match(r.reply, /📝 \*לבקש מגלעד/);
  assert.match(r.reply, /וגם ביומן: .*09:30/);
  assert.equal(r.next.draft.kind, 'task');
  const done = await step(u, 'כן ✅', r.next);
  assert.match(done.reply, /נפתחה משימה/);
  assert.match(done.reply, /נקבע ביומן/);
  assert.equal(posts.length, 1);
});

test('היומן לא מחובר — הטיוטה אומרת, ו"כן" פותח רק את המשימה', async (t) => {
  const { posts } = setup(t, { chat: [{ intent: 'create_task', ready: true, reply: '', draft: DRAFT }] });
  t.mock.method(Calendar, 'isConnected', () => false);
  const u = user({ role: 'employee', email: 'tc4@example.test' });
  const r = await talk(u, ['תפתח לי משימה לבקש מגלעד לחתום וגם ביומן']);
  assert.match(r.reply, /היומן של Google לא מחובר — אפתח רק את המשימה/);
  const done = await step(u, 'כן', r.next);
  assert.match(done.reply, /נפתחה משימה/);
  assert.doesNotMatch(done.reply, /ביומן/);
  assert.equal(posts.length, 0);
});

test('משימה רגילה — בלי יומן, כמו קודם', async (t) => {
  const { posts } = setup(t, { chat: [{ intent: 'create_task', ready: true, reply: '', draft: DRAFT }] });
  const u = user({ role: 'employee', email: 'tc5@example.test' });
  const r = await talk(u, ['תפתח לי משימה לבקש מגלעד לחתום']);
  assert.doesNotMatch(r.reply, /יומן/);
  const done = await step(u, 'כן', r.next);
  assert.match(done.reply, /נפתחה משימה/);
  assert.equal(posts.length, 0);
});
