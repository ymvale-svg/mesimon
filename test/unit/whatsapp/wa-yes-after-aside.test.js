'use strict';
/**
 * סקירה לילית 1.12.26: טיוטת משימה חיכתה ל"כן". העובד כתב בינתיים משהו שאין לו פעולה ("תתאם ביומן"), והבוט ענה
 * "אין לי אפשרות… אפשר לפתוח את המשימה (השב *כן*)". העובד ענה "כן" — וקיבל שוב את הטיוטה עם "לפתוח? השיבו כן",
 * בלי שנפתחה משימה: התשובה בלי הפעולה הורידה את "מחכה ל'כן'".
 * עכשיו: תשובה בלי פעולה שמזמינה "כן" — הטיוטה נשארת מחכה, ו"כן" פותח אותה.
 * ("תתאם ביומן" עצמו כבר פעולה — היומן מצטרף לטיוטה, ‎wa-task-calendar.test.js‎; כאן — בקשה אחרת בלי פעולה.)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Auth = require('../../../server/core/auth');
const Bot = require('../../../server/whatsapp/wa-bot');

boot();
D.setSetting('wa_actions', {});
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
const draft = { kind: 'task', title: 'לתאם פגישה אצל הלקוח', summary: '', assignee_user_id: 0, due_date: '', priority: 'normal', project_id: 0, checklist: [], template_id: 0, warnings: [] };

function setup(t, aside) {
  const calls = Fakes.claude(t, () => ({ intent: 'other', reply: aside })).calls;
  const u = user({ role: 'employee' });
  const actor = Auth.loadActor('user', u.id);
  const state = { ...Bot._internal.chatOf(u.id), greetedOn: today(), draft, awaiting: true };
  return { u, actor, state, calls };
}

test('תשובה בלי פעולה שאומרת "השב כן" — הטיוטה עדיין מחכה, ו"כן" פותח אותה', async (t) => {
  const { u, actor, state, calls } = setup(t, 'אין לי אפשרות להזמין מונית. אפשר לפתוח את המשימה (השב *כן*).');
  const aside = await Bot._internal.converse(u, actor, 'תזמין לי מונית ללקוח', state, { dry: true });
  assert.match(aside.reply, /השב \*כן\*/);
  assert.equal(aside.next.draft?.title, draft.title);
  assert.equal(aside.next.awaiting, true, 'הטיוטה צריכה להמשיך לחכות ל"כן"');
  const n = calls.length;
  const yes = await Bot._internal.converse(u, actor, 'כן', aside.next, { dry: true });
  assert.equal(calls.length, n, '"כן" הוא אישור — בלי לשאול שוב את ה-AI');
  assert.doesNotMatch(yes.reply, /לפתוח\? השיבו/);
  assert.equal(yes.next.draft, null);
});

test('תשובה בלי פעולה שלא מזמינה "כן" — לא נעשית אישור של הטיוטה', async (t) => {
  const { u, actor, state } = setup(t, 'מחר צפוי מזג אוויר נאה.');
  const aside = await Bot._internal.converse(u, actor, 'מה מזג האוויר מחר?', state, { dry: true });
  assert.notEqual(aside.next.awaiting, true);
});
