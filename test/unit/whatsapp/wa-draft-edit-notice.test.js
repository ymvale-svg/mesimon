'use strict';
/**
 * תיקון של טיוטת משימה — לא "בקשה חדשה" (באג 2.12.26, מהסקירה הלילית): טיוטה "תיאום סיור עם לקוח" ← "משרד שוטף יעד היום"
 * (פרויקט ויעד לאותה טיוטה). הבוט ענה "ℹ️ טיוטת המשימה … לא נפתחה — עברתי לבקשה החדשה" — ומיד אחריו אותה טיוטה, מעודכנת.
 * עכשיו: מילה של שדה בטיוטה (יעד, פרויקט, אחראי, עדיפות) — תיקון; וגם כשהסיווג טעה, טיוטה חדשה באותה כותרת — בלי ההודעה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});
Bot.init({
  createTask: () => 9001, listProjectsFor: () => [], newTaskProjects: () => [], assignableUserIds: () => [], assignBlockReason: () => '', taskTemplates: () => [],
  tasks: { myTasks: () => [], myOpen: () => [], projectTasks: () => [], canSee: () => true, complete: () => {}, comment: () => {} },
  mail: {}
});

let seq = 0;
const say = (phone, text) => Bot._internal.handleDirect({ phone, chatId: `${phone}@c.us`, text, id: `den${++seq}` });
const draft = { title: 'תיאום סיור עם לקוח', summary: '', assignee_user_id: 0, due_date: '', priority: 'normal', project_id: 0, project_suggested: false, checklist: [], template_id: 0 };
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });

// הסיווג "האם על הטיוטה?" טועה ואומר "לא"; ה-AI מחזיר את אותה טיוטה, מעודכנת
const ai = (t) => Fakes.claude(t, (opts) => (opts.schema?.properties?.same_topic
  ? { same_topic: false }
  : { intent: 'create_task', ready: true, reply: '', draft }));

async function withDraft(t, phone) {
  const wa = Fakes.whatsapp(t);
  ai(t);
  const u = user({ phone, role: 'employee' });
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), greetedOn: today() });
  await say(u.phone, 'פתח משימה תיאום סיור עם לקוח');
  assert.match(wa.texts().join('\n'), /תיאום סיור עם לקוח/);
  wa.clear();
  return { wa, u };
}

test('"משרד שוטף יעד היום" על טיוטת משימה — תיקון, בלי "עברתי לבקשה החדשה"', async (t) => {
  const { wa, u } = await withDraft(t, '972507410001');
  await say(u.phone, 'משרד שוטף יעד היום');
  const txt = wa.texts().join('\n');
  assert.match(txt, /תיאום סיור עם לקוח/);
  assert.doesNotMatch(txt, /עברתי לבקשה החדשה/);
});

test('הסיווג טעה, וה-AI החזיר את אותה טיוטה — בלי "לא נפתחה — עברתי לבקשה החדשה"', async (t) => {
  const { wa, u } = await withDraft(t, '972507410002');
  await say(u.phone, 'זה קשור לסיור של יום שלישי בבוקר עם מנהל העבודה');
  assert.doesNotMatch(wa.texts().join('\n'), /עברתי לבקשה החדשה/);
});

test('בקשה חדשה באמת (טיוטה אחרת) — ההודעה נשארת', async (t) => {
  const wa = Fakes.whatsapp(t);
  let n = 0;
  Fakes.claude(t, (opts) => (opts.schema?.properties?.same_topic
    ? { same_topic: false }
    : { intent: 'create_task', ready: true, reply: '', draft: { ...draft, title: ++n === 1 ? 'תיאום סיור עם לקוח' : 'להזמין מנוף' } }));
  const u = user({ phone: '972507410003', role: 'employee' });
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), greetedOn: today() });
  await say(u.phone, 'פתח משימה תיאום סיור עם לקוח');
  wa.clear();
  await say(u.phone, 'תפתח משימה להזמין מנוף לאתר');
  assert.match(wa.texts().join('\n'), /עברתי לבקשה החדשה/);
});
