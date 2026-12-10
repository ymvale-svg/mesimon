'use strict';
/**
 * ✏️ תיקון סיכום של הקלטת פגישה מהבוט (סקירה 1.12.26): עובד שלח הקלטה, קיבל סיכום, וניסה לתקן אותו —
 *   "בבולט השישי, זה לא משרד X…" ← הבוט הציע הערה למשימה; "תשלח לי שוב את הסיכום עם התיקון" ← "אין לי אפשרות";
 *   סיכום מתוקן שהודבק ← "למי לשלוח?"; "זה שייך לדיון בנושא …" ← "אין לי אפשרות לשנות את השיוך".
 * עכשיו: התיקון משנה את הסיכום עצמו (באישור), הסיכום שהודבק מחליף אותו, "תשלח לי שוב" מחזיר את הגרסה המעודכנת,
 * ו"לשלוח למשתתפים" שולח את הגרסה המעודכנת. רק מי ששלח את ההקלטה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Auth = require('../../../server/core/auth');
const MeetingAudio = require('../../../server/meetings/meeting-audio');
const Bot = require('../../../server/whatsapp/wa-bot');
const WaMeeting = require('../../../server/whatsapp/wa-meeting');

boot();
D.setSetting('wa_actions', {});
const comments = [];
Bot.init({
  createTask: () => 9001,
  listProjectsFor: () => [],
  newTaskProjects: () => [],
  assignableUserIds: () => [],
  assignBlockReason: () => '',
  taskTemplates: () => [],
  tasks: { myTasks: () => [], myOpen: () => [], projectTasks: () => [], canSee: () => true, complete: () => {}, comment: (a, id, text) => comments.push({ id, text }) },
  mail: {}
});

const SUMMARY = ['נקודה 1', 'נקודה 2', 'נקודה 3', 'נקודה 4', 'נקודה 5', 'משרד ציון הוציא חוות דעת', 'נקודה 7'];

let seq = 0;
function setup({ title = 'פגישה: כפר גמלאים', free = true, minutesAgo = 20 } = {}) {
  seq += 1;
  const me = user({ role: 'employee', full_name: `גלעד סיכום${seq}`, email: `sum${seq}@corp.test` });
  const created = new Date(Date.now() - minutesAgo * 60000).toISOString();
  const meeting = { source: free ? 'free' : 'mesimon', ref: free ? '' : '5', title, start: null, end: null, taskId: null, people: [] };
  const taskId = Number(D.run("INSERT INTO tasks (title, board_id, status, archived, sens, created_at, status_changed_at) VALUES (?,?,'new',0,0,?,?)",
    `🎥 ${title} · 1.12 16:14`, D.internalBoard().id, D.nowIso(), D.nowIso()).lastInsertRowid);
  const dig = { summary: [...SUMMARY], decisions: ['לבקש חוות דעת'], items: [{ task: 'לבדוק את המכרז', owner_name: '', owner_email: '', due: '' }] };
  const audioId = Number(D.run(
    "INSERT INTO meeting_audio (user_id, stored_name, filename, mime, size, status, meeting, task_id, digest, created_at) VALUES (?,?,?,?,?, 'ready', ?, ?, ?, ?)",
    me.id, `se${seq}.ogg`, 'a.ogg', 'audio/ogg', 1, JSON.stringify(meeting), taskId, JSON.stringify(dig), created
  ).lastInsertRowid);
  D.run("INSERT INTO meeting_followups (source, ref, user_id, title, start_at, end_at, data, sent_at) VALUES ('wa',?,?,?,?,?,?,?)",
    String(audioId), me.id, title, created, created, JSON.stringify({ taskId, audioId }), created);
  D.run('INSERT OR REPLACE INTO meeting_digests (source, ref, data, created_at) VALUES (?,?,?,?)', 'wa', String(audioId), JSON.stringify(dig), created);
  return { me, audioId, taskId, actor: Auth.loadActor('user', me.id) };
}

const fresh = (me) => ({ ...Bot._internal.chatOf(me.id), draft: null, awaiting: false });
const digestOf = (audioId) => JSON.parse(D.get('SELECT digest FROM meeting_audio WHERE id = ?', audioId).digest);
const cachedOf = (audioId) => JSON.parse(D.get("SELECT data FROM meeting_digests WHERE source = 'wa' AND ref = ?", String(audioId)).data);

// ה-AI: תיקון הסיכום — מחליף את הבולט השישי; כל קריאה אחרת (הבנת בקשה) — "אין לי אפשרות"
function fakeAi(t) {
  return Fakes.claude(t, (opts) => (opts.feature === 'meetings.summary_edit'
    ? { understood: true, summary: SUMMARY.map((s, i) => (i === 5 ? 'הבנק ידרוש חוות דעת משפטית; משרד ארנון הוציא חוו"ד דומה' : s)), decisions: ['לבקש חוות דעת'], tasks: ['לבדוק את המכרז'] }
    : { intent: 'other', reply: 'אין לי אפשרות לשנות את הסיכום.' }));
}

test('"בבולט השישי, זה לא משרד ציון…" — מציג לפני ← אחרי, ו"כן" שומר את הסיכום המתוקן', async (t) => {
  const ai = fakeAi(t);
  comments.length = 0;
  const { me, actor, audioId, taskId } = setup();
  const r = await Bot._internal.converse(me, actor, 'בבולט השישי, זה לא משרד ציון, צריך לציין שארנון הוציאו חוו"ד', fresh(me));
  assert.equal(r.next.draft?.kind, 'meeting_summary_edit', r.reply);
  assert.match(r.reply, /משרד ציון הוציא חוות דעת/);
  assert.match(r.reply, /הבנק ידרוש/);
  assert.match(r.reply, /לעדכן את הסיכום/);
  assert.ok(ai.calls.some((c) => c.opts.feature === 'meetings.summary_edit'));
  // עוד לא נשמר
  assert.equal(digestOf(audioId).summary[5], 'משרד ציון הוציא חוות דעת');

  const r2 = await Bot._internal.converse(me, actor, 'כן', { ...fresh(me), draft: r.next.draft, awaiting: true });
  assert.match(r2.reply, /הסיכום עודכן/);
  assert.match(r2.reply, /הבנק ידרוש/);
  assert.equal(digestOf(audioId).summary[5], 'הבנק ידרוש חוות דעת משפטית; משרד ארנון הוציא חוו"ד דומה');
  assert.equal(cachedOf(audioId).summary[5], digestOf(audioId).summary[5], 'גם הסיכום שנשלח למשתתפים');
  assert.equal(r2.next.draft?.kind, 'meeting_audio_tasks', 'אחרי העדכון — אפשר לשלוח למשתתפים');
  assert.ok(comments.some((c) => c.id === taskId && /הסיכום עודכן/.test(c.text)), 'הערה במשימת הפגישה');
});

test('"תתקן כך: …" אחרי תיקון — חל על הטיוטה; "לא" לא משנה כלום', async (t) => {
  fakeAi(t);
  const { me, actor, audioId } = setup();
  const r = await Bot._internal.converse(me, actor, 'בבולט השישי זה לא משרד ציון', fresh(me));
  const r2 = await Bot._internal.converse(me, actor, 'תתקן כך: הבנק ידרוש חוות דעת', { ...fresh(me), draft: r.next.draft, awaiting: true });
  assert.equal(r2.next.draft?.kind, 'meeting_summary_edit', r2.reply);
  const r3 = await Bot._internal.converse(me, actor, 'לא', { ...fresh(me), draft: r2.next.draft, awaiting: true });
  assert.match(r3.reply, /לא השתנה/);
  assert.equal(digestOf(audioId).summary[5], 'משרד ציון הוציא חוות דעת');
});

test('"תשלח לי שוב את ההודעה עם כל הסיכום עם התיקון" — כשתיקון מחכה: נשמר ונשלח הסיכום המעודכן', async (t) => {
  fakeAi(t);
  const { me, actor, audioId } = setup();
  const r = await Bot._internal.converse(me, actor, 'בבולט השישי, זה לא משרד ציון', fresh(me));
  const r2 = await Bot._internal.converse(me, actor, 'תשלח לי שוב את ההודעה עם כל הסיכום עם התיקון שביקשתי', { ...fresh(me), draft: r.next.draft, awaiting: true });
  assert.match(r2.reply, /הבנק ידרוש/);
  assert.match(r2.reply, /על מה דיברו/);
  assert.equal(digestOf(audioId).summary[5], 'הבנק ידרוש חוות דעת משפטית; משרד ארנון הוציא חוו"ד דומה');
});

test('"תשלח לי שוב את הסיכום" בלי תיקון — הסיכום הנוכחי, עם הכפתורים', async (t) => {
  fakeAi(t);
  const { me, actor } = setup();
  const r = await Bot._internal.converse(me, actor, 'תשלח לי שוב את הסיכום', fresh(me));
  assert.match(r.reply, /על מה דיברו/);
  assert.match(r.reply, /משרד ציון הוציא/);
  assert.equal(r.next.draft?.kind, 'meeting_audio_tasks');
});

test('סיכום מתוקן שהודבק — מחליף את הסיכום (באישור), ולא נפתח מייל', async (t) => {
  fakeAi(t);
  const { me, actor, audioId } = setup();
  const pasted = [
    'סיכום פגישה בעניין כפר הגמלאים',
    'השתתפו - רועי, מיכאל, גלעד ובני',
    '*על מה דיברו:*',
    '* מיכאל בדק את חוברת המכרז: אין בה מגבלה על מכירת הדירות.',
    '* חובה לעמוד בחוק הדיור המוגן.',
    '*הוחלט:*',
    '✔ להזמין חוות דעת משפטית'
  ].join('\n');
  const r = await Bot._internal.converse(me, actor, pasted, fresh(me));
  assert.equal(r.next.draft?.kind, 'meeting_summary_edit', r.reply);
  assert.match(r.reply, /להחליף את הסיכום/);
  await Bot._internal.converse(me, actor, 'כן', { ...fresh(me), draft: r.next.draft, awaiting: true });
  const dig = digestOf(audioId);
  assert.deepEqual(dig.summary, ['מיכאל בדק את חוברת המכרז: אין בה מגבלה על מכירת הדירות.', 'חובה לעמוד בחוק הדיור המוגן.']);
  assert.deepEqual(dig.decisions, ['להזמין חוות דעת משפטית']);
  assert.equal(dig.items.length, 1, 'המשימות לא נגעו');
});

test('parsePasted — רק מבנה של סיכום; טקסט רגיל — null', () => {
  assert.equal(MeetingAudio.parsePasted('תשלח לגולן מייל על הפגישה'), null);
  const p = MeetingAudio.parsePasted('*על מה דיברו:*\n• א\n• ב\n\n*הוחלט:*\n✔ ג\n\n*משימות לפי משתתף (1):*\n1. ד');
  assert.deepEqual(p, { summary: ['א', 'ב'], decisions: ['ג'] });
});

test('אחרי הסיכום נשלח למשתתפים — מציעים לשלוח להם את הגרסה המתוקנת', async (t) => {
  fakeAi(t);
  const { me, actor, audioId } = setup();
  D.run("UPDATE meeting_followups SET data = json_set(data, '$.sharedAt', ?) WHERE source = 'wa' AND ref = ?", D.nowIso(), String(audioId));
  const r = await Bot._internal.converse(me, actor, 'בבולט השישי זה לא משרד ציון', fresh(me));
  const r2 = await Bot._internal.converse(me, actor, 'כן', { ...fresh(me), draft: r.next.draft, awaiting: true });
  assert.match(r2.reply, /כבר נשלח למשתתפים/);
});

test('בלי סיכום מהיממה האחרונה — "בבולט השישי…" לא נתפס כתיקון סיכום', async (t) => {
  fakeAi(t);
  const { me, actor } = setup({ minutesAgo: 60 * 30 });
  D.run("UPDATE meeting_followups SET sent_at = ? WHERE user_id = ?", new Date(Date.now() - 30 * 3600000).toISOString(), me.id);
  const r = await Bot._internal.converse(me, actor, 'בבולט השישי, זה לא משרד ציון', fresh(me));
  assert.notEqual(r.next?.draft?.kind, 'meeting_summary_edit');
});

test('"זה שייך לדיון בנושא …" אחרי שיוך חופשי — הפגישה מקבלת את השם הנכון', async (t) => {
  fakeAi(t);
  const { me, actor, audioId, taskId } = setup({ title: 'פגישה: תשלח פרוטוקול במייל', minutesAgo: 5 });
  const r = await Bot._internal.converse(me, actor, 'זה שייך לדיון בנושא כפר גמלאים יוקנעם', fresh(me));
  assert.match(r.reply, /שויכה/, r.reply);
  const m = JSON.parse(D.get('SELECT meeting FROM meeting_audio WHERE id = ?', audioId).meeting);
  assert.match(m.title, /כפר גמלאים יוקנעם/);
  assert.match(D.get('SELECT title FROM tasks WHERE id = ?', taskId).title, /כפר גמלאים יוקנעם/);
});

test('parseRelink — "זה שייך לדיון…" רק עם loose; "המשימה שייכת לפרויקט" — לא', () => {
  assert.deepEqual(WaMeeting.parseRelink('זה שייך לדיון בנושא כפר גמלאים'), { target: 'דיון בנושא כפר גמלאים', loose: true });
  assert.equal(WaMeeting.parseRelink('המשימה שייכת לפרויקט מטה'), null);
});

test('"זה שייך ל…" על פגישה מהיומן, או אחרי יותר משעה — לא משנה את השיוך', async (t) => {
  fakeAi(t);
  const { me, actor, audioId } = setup({ title: 'ישיבת צוות', free: false, minutesAgo: 5 });
  await Bot._internal.converse(me, actor, 'זה שייך לדיון בנושא אחר', fresh(me));
  assert.equal(JSON.parse(D.get('SELECT meeting FROM meeting_audio WHERE id = ?', audioId).meeting).title, 'ישיבת צוות');
});

test('הערה למשימת הפגישה שחיכתה ל"כן", ואז "תשלח לי שוב את הסיכום עם התיקון" — ההערה הופכת לתיקון בסיכום', async (t) => {
  const ai = fakeAi(t);
  const { me, actor, taskId } = setup();
  const draft = { kind: 'comment', taskId, title: '🎥 פגישה', text: 'תיקון לבולט השישי: זה לא משרד ציון' };
  const r = await Bot._internal.converse(me, actor, 'תשלח לי שוב את ההודעה עם כל הסיכום עם התיקון שביקשתי', { ...fresh(me), draft, awaiting: true });
  assert.equal(r.next.draft?.kind, 'meeting_summary_edit', r.reply);
  assert.ok(ai.calls.some((c) => c.opts.feature === 'meetings.summary_edit' && /זה לא משרד ציון/.test(c.opts.content[0].text)));
});

test('באמצע טיוטה אחרת (מייל) — "תתקן …" לא נתפס כתיקון סיכום', async (t) => {
  fakeAi(t);
  const { me, actor } = setup();
  const out = () => assert.fail('לא אמור לענות');
  const r = await WaMeeting.meetingSummaryEdit(actor, 'תתקן את השעה ל-13', { ...fresh(me), draft: { kind: 'email' }, awaiting: true }, { dry: false, out });
  assert.equal(r, null);
});

// באג 6.12.26 (סקירה לילית): תשובה בציטוט על הודעת הסיכום — "שייך לפגישה שבועית (בתגובה ל: "…על מה דיברו…")" — נקלטה
// כ"סיכום שהודבק", ו"תשייך את הסיכום לפגישה השבועית" לא מצא את "פגישה שבועית …" ביומן
const QUOTED = 'שייך לפגישה שבועית\n(בתגובה ל: "🎥 *פגישה: כפר גמלאים* — ההקלטה במשימון ✅\n\n*על מה דיברו:*\n• נקודה 1\n• נקודה 2")';

test('באג: תשובה בציטוט על הסיכום — הציטוט אינו "סיכום שהודבק"', async (t) => {
  fakeAi(t);
  const { me, actor } = setup();
  const out = () => assert.fail('לא אמור לענות — זו בקשת שיוך, לא תיקון סיכום');
  const r = await WaMeeting.meetingSummaryEdit(actor, QUOTED, fresh(me), { dry: false, out });
  assert.equal(r, null);
});

test('באג: "שייך לפגישה שבועית" בציטוט — שיוך מחדש לפגישה מהיומן; "תשייך את הסיכום לפגישה השבועית" — מוצאת אותה', async (t) => {
  fakeAi(t);
  for (const text of [QUOTED, 'תשייך את הסיכום לפגישה השבועית']) {
    const { me, actor, audioId } = setup();
    const start = new Date(Date.now() - 60 * 60000).toISOString();
    D.run(`INSERT INTO meetings (created_by, owner_id, via_user_id, calendar_id, google_event_id, title, start_at, end_at, attendees, status, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?,'[]','scheduled',?,?)`, me.id, me.id, me.id, 'primary', `ev-sq${audioId}`, 'פגישה שבועית גולן/ישראל', start, start, D.nowIso(), D.nowIso());
    const r = await Bot._internal.converse(me, actor, text, fresh(me));
    assert.notEqual(r.next?.draft?.kind, 'meeting_summary_edit', `${text}\n${r.reply}`);
    assert.match(r.reply, /שויכה/, `${text}\n${r.reply}`);
    assert.equal(JSON.parse(D.get('SELECT meeting FROM meeting_audio WHERE id = ?', audioId).meeting).title, 'פגישה שבועית גולן/ישראל');
  }
});

test('parseRelink — "את הסיכום" / "את זה" אינם חלק משם הפגישה, והציטוט לא נכנס ליעד', () => {
  assert.deepEqual(WaMeeting.parseRelink('תשייך את הסיכום לפגישה השבועית'), { target: 'השבועית' });
  assert.deepEqual(WaMeeting.parseRelink('תשייך את זה לפגישה שבועית'), { target: 'שבועית' });
  assert.deepEqual(WaMeeting.parseRelink(QUOTED), { target: 'שבועית' });
});
