'use strict';
/**
 * מייל לעצמי (סקירה 3.12.26): עובד העביר לבוט הודעה מספק, ואמר "שלח לי בבקשה הודעה זו למייל שלי". הבוט ניסח את ההודעה
 * מחדש ("שלום רב, … אודה לקבלת…"), הוסיף "ℹ️ הנמען הוא גם השולח — נראה שההודעה תישלח לעצמך, כדאי לבדוק", והציע
 * "💡 מההתכתבות האחרונה — אולי להוסיף" נושאים שלא קשורים. העובד ויתר.
 * עכשיו: מייל לעצמי — בלי הערת "לעצמך" ובלי הצעות מההתכתבות; ועם הודעות מועברות — הגוף הוא ההודעה כמו שהיא.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Auth = require('../../../server/core/auth');
const { Gmail } = require('../../../server/integrations');
const AiTasks = require('../../../server/tasks/ai-tasks');
const MailThread = require('../../../server/mail/mail-thread');
const WaMail = require('../../../server/whatsapp/wa-mail');
const { withForwards } = require('../../../server/whatsapp/wa-private');
const { emailText } = require('../../../server/whatsapp/wa-base');

boot();

// מייל ייחודי לכל משתמש: ‎Date.now()‎ לבד חוזר על עצמו כששתי בדיקות רצות באותה מילישנייה (UNIQUE על users.email)
let mailSeq = 0;
const uniqueMail = (name) => { mailSeq += 1; return `${name}-${mailSeq}-${Date.now()}@corp.test`; };

const FORWARDED = 'היי, כדי שנוכל להתקדם אשמח לקבל: תחילת עבודה, מיקום, מנופים.';

function world(t) {
  const calls = { context: 0 };
  t.mock.method(AiTasks, 'mailContext', async () => { calls.context += 1; return 'התכתבות קודמת'; });
  t.mock.method(AiTasks, 'draftInitial', async () => ({
    title: 'פרטים נדרשים', goal: '', success_criteria: '', subject: 'פרטים נדרשים לגבי האתרים',
    body: 'שלום רב,\nאודה לקבלת הפרטים הבאים: תחילת עבודה, מיקום, מנופים.\nתודה רבה.',
    suggestions: ['להזכיר שאלה ישנה של ספק אחר', 'להזכיר דוח סיור'],
    notes: 'הנמען שנבחר הוא גם השולח — נראה שההודעה תישלח לעצמך. כדאי לבדוק לפני השליחה.',
    cc_names: [], reply_thread: 0
  }));
  t.mock.method(MailThread, 'recentThreads', async () => []);
  t.mock.method(Gmail, 'canSend', () => true);
  t.mock.method(Gmail, 'signatureInfo', async () => ({ state: 'ok' }));
  const u = user({ role: 'employee', full_name: 'טנגיז בדיקה', email: uniqueMail('self') });
  const actor = Auth.loadActor('user', u.id);
  const me = { type: 'user', id: u.id, name: u.full_name, email: u.email };
  return { u, actor, me, calls };
}

test('באג: מייל לעצמי — בלי "נראה שההודעה תישלח לעצמך" ובלי הצעות מההתכתבות', async (t) => {
  const { actor, me, calls } = world(t);
  const p = await WaMail.draftEmail(actor, me, 'תשלח לי למייל תזכורת לבדוק את ההצעה');
  assert.deepEqual(p.suggestions, []);
  assert.equal(p.notes, '');
  assert.equal(calls.context, 0, 'בלי לקרוא את ההתכתבות עם עצמי');
  const text = emailText(p);
  assert.doesNotMatch(text, /לעצמך|מההתכתבות האחרונה/);
});

test('באג: הודעה מועברת + "שלח לי בבקשה הודעה זו למייל שלי" — הגוף הוא ההודעה כמו שהיא', async (t) => {
  const { actor, me } = world(t);
  const instruction = withForwards([{ kind: 'forward', text: FORWARDED }], 'שלח לי בבקשה הודעה זו למייל שלי.');
  const p = await WaMail.draftEmail(actor, me, instruction);
  assert.equal(p.draft.body, FORWARDED);
  assert.equal(p.draft.subject, 'פרטים נדרשים לגבי האתרים');
  assert.deepEqual(p.suggestions, []);
});

test('כמה הודעות מועברות לעצמי — כולן, אחת אחרי השנייה', async (t) => {
  const { actor, me } = world(t);
  const instruction = withForwards([{ kind: 'forward', text: 'הודעה ראשונה' }, { kind: 'forward', text: 'הודעה שנייה' }], 'תעביר לי את זה למייל');
  const p = await WaMail.draftEmail(actor, me, instruction);
  assert.equal(p.draft.body, 'הודעה ראשונה\n\nהודעה שנייה');
});

test('מייל לאדם אחר — ההצעות וההערות נשארות, והנוסח של ה-AI', async (t) => {
  const { actor } = world(t);
  const other = user({ role: 'employee', full_name: 'אחר בדיקה', email: uniqueMail('other') });
  const instruction = withForwards([{ kind: 'forward', text: FORWARDED }], 'תשלח את זה לאחר');
  const p = await WaMail.draftEmail(actor, { type: 'user', id: other.id, name: other.full_name, email: other.email }, instruction);
  assert.equal(p.suggestions.length, 2);
  assert.match(p.notes, /לעצמך/);
  assert.match(p.draft.body, /^שלום רב/);
});
