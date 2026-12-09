'use strict';
/**
 * 🔗 הקלטת פגישה מוואטסאפ ששויכה לפגישה הלא נכונה (29.11.26):
 *   • באג: לחיצה על "📤 לשלוח למשתתפים" (כפתור מהודעה קודמת) כשהבוט שאל "לאיזו פגישה?" — נקלטה כנושא,
 *     וההקלטה נשמרה כ"פגישה: 📤 לשלוח למשתתפים".
 *   • שיוך מחדש — מהבוט ("ההקלטה האחרונה שייכת להזמנות מסגרת", "לשייך לפגישה אחרת") ומהמסך (🔗 בכרטיס).
 *     משתנים: הפגישה של ההקלטה, שם משימת הפגישה, הנושא ב"סיכום הפגישה", והכרטיס של Timeless במסך.
 *   • רק מי ששלח את ההקלטה, או מנהל מערכת.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, uniqueEmail, D } = require('../../helpers/db');
const Auth = require('../../../server/core/auth');
const MeetingAudio = require('../../../server/meetings/meeting-audio');
const Store = require('../../../server/meetings/timeless-store');
const WaMeeting = require('../../../server/whatsapp/wa-meeting');
const Bot = require('../../../server/whatsapp/wa-bot');

boot();

let seq = 0;
function setup({ timeless = false } = {}) {
  seq += 1;
  const me = user({ role: 'employee', full_name: `ישראל רלינק${seq}`, email: `relink${seq}@corp.test` });
  const dani = user({ role: 'employee', full_name: `דני רלינקי${seq}`, email: `dani-rl${seq}@corp.test` });
  const created = new Date(Date.now() - 30 * 60000).toISOString();
  const wrong = { source: 'free', ref: '', title: 'פגישה: 📤 לשלוח למשתתפים', start: null, end: null, taskId: null, people: [] };
  const taskId = Number(D.run("INSERT INTO tasks (title, board_id, status, archived, sens, created_at, status_changed_at) VALUES (?,?,'new',0,0,?,?)",
    '🎥 פגישה: 📤 לשלוח למשתתפים · 29.11 11:07', D.internalBoard().id, D.nowIso(), D.nowIso()).lastInsertRowid);
  const tlId = timeless ? `tl-relink-${seq}-${Date.now()}` : null;
  const audioId = Number(D.run(
    "INSERT INTO meeting_audio (user_id, stored_name, filename, mime, size, status, meeting, task_id, timeless_id, created_at) VALUES (?,?,?,?,?, 'ready', ?, ?, ?, ?)",
    me.id, `rl${seq}.ogg`, 'a.ogg', 'audio/ogg', 1, JSON.stringify(wrong), taskId, tlId, created
  ).lastInsertRowid);
  D.run("INSERT INTO meeting_followups (source, ref, user_id, title, start_at, end_at, data, sent_at) VALUES ('wa',?,?,?,?,?,?,?)",
    String(audioId), me.id, wrong.title, created, created, JSON.stringify({ taskId, audioId }), D.nowIso());
  // פגישת משימון בשעה של ההקלטה — "הזמנות מסגרת"
  const start = new Date(Date.now() - 90 * 60000).toISOString();
  const end = new Date(Date.now() - 35 * 60000).toISOString();
  const meetingId = Number(D.run(`INSERT INTO meetings (created_by, owner_id, via_user_id, calendar_id, google_event_id, title, start_at, end_at, attendees, status, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,'scheduled',?,?)`, me.id, me.id, me.id, 'primary', `ev-rl${seq}`, `הזמנות מסגרת ${seq}`, start, end,
  JSON.stringify([{ email: dani.email, name: dani.full_name }]), D.nowIso(), D.nowIso()).lastInsertRowid);
  if (tlId) {
    D.run("INSERT INTO timeless_meetings (id, title, status, start_at, end_at, duration_min, participants, emails, doc_refs, synced_at) VALUES (?,?,'completed',?,?,58,?,?,'[]',?)",
      tlId, wrong.title, start, end, JSON.stringify(['zoom@x.test']), JSON.stringify([me.email]), D.nowIso());
  }
  return { me, dani, audioId, taskId, meetingId, tlId, title: `הזמנות מסגרת ${seq}`, actor: Auth.loadActor('user', me.id) };
}

test('באג: כפתור מהודעה קודמת ("📤 לשלוח למשתתפים") כשהבוט שואל "לאיזו פגישה?" — לא נושא של פגישה', () => {
  const draft = { kind: 'meeting_audio_pick', audioId: 1, options: [], more: [] };
  for (const s of ['📤 לשלוח למשתתפים', '✏️ לשנות אחראי', 'כן ✅', 'לפתוח משימות ✅']) assert.equal(MeetingAudio.resolvePick(draft, s), null, s);
  assert.equal(MeetingAudio.resolvePick(draft, 'פגישה באתר הגפן').meeting.title, 'פגישה באתר הגפן');
});

test('באג 1.12.26: הוראה ("תשלח פרוטוקול במייל") כשהבוט שואל "לאיזו פגישה?" — לא נושא של פגישה, שואלים שוב', () => {
  const draft = { kind: 'meeting_audio_pick', audioId: 1, options: [], more: [] };
  for (const s of ['תשלח פרוטוקול במייל', 'שלח את הסיכום לכולם', 'תעביר סיכום במייל למשתתפים', 'תסכם לי את הפגישה']) {
    const r = MeetingAudio.resolvePick(draft, s);
    assert.ok(r && !r.meeting && r.ask, s);
  }
  // נושא אמיתי — עדיין פגישה חדשה
  for (const s of ['דיון בנושא כפר גמלאים עם רועי ומיכאל', 'פגישת תיאום שליחת פרוטוקולים', 'ישיבת תכנון']) {
    assert.ok(MeetingAudio.resolvePick(draft, s)?.meeting, s);
  }
});

test('parseRelink — "ההקלטה האחרונה שייכת להזמנות מסגרת?", "לשייך לפגישה אחרת"; לא: "לאיזו פגישה שייכת המשימה?"', () => {
  const p = WaMeeting.parseRelink;
  assert.deepEqual(p('את ההקלטה האחרונה, שייכת להזמנות מסגרת?'), { target: 'הזמנות מסגרת' });
  assert.deepEqual(p('לשייך לפגישה אחרת'), { target: '' });
  assert.deepEqual(p('תשייך את ההקלטה לפגישת הזמנות מסגרת'), { target: 'הזמנות מסגרת' });
  assert.deepEqual(p('שיוך ההקלטה'), { target: '' });
  for (const s of ['לאיזו פגישה שייכת המשימה?', 'הקלטת פגישה', 'מה השעה']) assert.equal(p(s), null, s);
});

test('relink — הפגישה, שם משימת הפגישה והנושא ב"סיכום הפגישה" מתעדכנים', async () => {
  const { actor, audioId, taskId, meetingId, title, dani } = setup();
  const opts = await MeetingAudio.relinkOptions(actor, audioId);
  const hit = opts.options.find((o) => o.source === 'mesimon' && o.ref === String(meetingId));
  assert.ok(hit, 'הפגישה מהשעה של ההקלטה ברשימה');
  const r = MeetingAudio.relink(actor, audioId, hit);
  assert.equal(r.title, title);
  assert.equal(r.before, 'פגישה: 📤 לשלוח למשתתפים');
  const m = JSON.parse(D.get('SELECT meeting FROM meeting_audio WHERE id = ?', audioId).meeting);
  assert.equal(m.title, title);
  assert.ok(m.people.some((p) => p.email === dani.email));
  assert.match(D.get('SELECT title FROM tasks WHERE id = ?', taskId).title, new RegExp(`^🎥 פגישה: ${title} · `));
  assert.equal(D.get("SELECT title FROM meeting_followups WHERE source = 'wa' AND ref = ?", String(audioId)).title, title);
  assert.ok(D.get("SELECT 1 AS x FROM audit_log WHERE task_id = ? AND details LIKE '%שויכה מחדש%'", taskId));
});

test('relink — רק מי ששלח את ההקלטה, או מנהל מערכת', () => {
  const { audioId } = setup();
  const other = Auth.loadActor('user', user({ role: 'employee', full_name: 'אחר רלינק', email: uniqueEmail('other-rl', 'corp.test') }).id);
  assert.equal(MeetingAudio.relink(other, audioId, MeetingAudio.freeMeeting('רכש')), null);
  const admin = Auth.loadActor('user', user({ role: 'admin', full_name: 'מנהל רלינק', email: uniqueEmail('admin-rl', 'corp.test') }).id);
  assert.equal(MeetingAudio.relink(admin, audioId, MeetingAudio.freeMeeting('רכש')).title, 'פגישה: רכש');
});

test('Timeless: בכרטיס — הנושא והמשתתפים מהפגישה ששויכה, ומי ששויך רואה את ההקלטה', () => {
  const { actor, audioId, tlId, dani } = setup({ timeless: true });
  const shape = Store._internal.shape;
  assert.equal(shape(D.get('SELECT * FROM timeless_meetings WHERE id = ?', tlId)).audioId, audioId);
  MeetingAudio.relink(actor, audioId, MeetingAudio.freeMeeting(`הזמנות מסגרת עם ${dani.full_name}`));
  const row = D.get('SELECT * FROM timeless_meetings WHERE id = ?', tlId);
  const m = shape(row);
  assert.equal(m.title, 'פגישה: הזמנות מסגרת');
  assert.ok(m.participants.some((p) => p.includes(dani.full_name)));
  assert.ok(JSON.parse(row.emails).includes(dani.email));
});

test('אבטחה: שיוך מחדש — מי שהיה רק בפגישה הקודמת כבר לא רואה את ההקלטה', () => {
  const { actor, audioId, tlId, me, dani } = setup({ timeless: true });
  // שויכה קודם (בטעות) לפגישה עם עובד אחר — הוא קיבל גישה
  const stranger = user({ role: 'employee', full_name: `זר רלינק${seq}`, email: `stranger-rl${seq}@corp.test` });
  MeetingAudio.relink(actor, audioId, MeetingAudio.freeMeeting(`תקציב עם ${stranger.full_name}`));
  assert.ok(JSON.parse(D.get('SELECT emails FROM timeless_meetings WHERE id = ?', tlId).emails).includes(stranger.email));
  // שיוך מחדש לפגישה הנכונה — הגישה שלו יורדת; השולח, המשתתף החדש ומשתתפי Timeless נשארים
  MeetingAudio.relink(actor, audioId, MeetingAudio.freeMeeting(`הזמנות מסגרת עם ${dani.full_name}`));
  const emails = JSON.parse(D.get('SELECT emails FROM timeless_meetings WHERE id = ?', tlId).emails);
  assert.ok(!emails.includes(stranger.email));
  assert.ok(emails.includes(dani.email));
  assert.ok(emails.includes(me.email));
  assert.ok(emails.includes('zoom@x.test'));
});

test('בבוט: "ההקלטה האחרונה שייכת להזמנות מסגרת" — משויכת מיד לפגישה מהיומן / ממשימון', async () => {
  const { me, actor, audioId, title } = setup();
  const state = { ...Bot._internal.chatOf(me.id), draft: null, awaiting: false };
  const r = await Bot._internal.converse(me, actor, `את ההקלטה האחרונה, שייכת ל${title}?`, state);
  assert.match(r.reply, /🔗 ההקלטה שויכה ל\*הזמנות מסגרת/);
  assert.equal(JSON.parse(D.get('SELECT meeting FROM meeting_audio WHERE id = ?', audioId).meeting).title, title);
});

test('בבוט: "לשייך לפגישה אחרת" — שאלה עם כפתורים, והתשובה משייכת', async () => {
  const { me, actor, audioId, title } = setup();
  const state = { ...Bot._internal.chatOf(me.id), draft: null, awaiting: false };
  const r = await Bot._internal.converse(me, actor, 'לשייך את ההקלטה לפגישה אחרת', state);
  assert.match(r.reply, /לאיזו פגישה לשייך את ההקלטה/);
  assert.equal(r.next.draft.kind, 'meeting_audio_relink');
  const label = r.next.draft.options.find((o) => o.title === title)?.label;
  assert.ok(label, 'הפגישה בכפתור');
  assert.ok(r.buttons.includes(label));
  const r2 = await Bot._internal.converse(me, actor, label, { ...state, draft: r.next.draft, awaiting: true });
  assert.match(r2.reply, /שויכה ל\*הזמנות מסגרת/);
  assert.equal(JSON.parse(D.get('SELECT meeting FROM meeting_audio WHERE id = ?', audioId).meeting).title, title);
});

test('בבוט: שם שלא ביומן — כפתור "פגישה: …" עם מה שנכתב', async () => {
  const { me, actor, audioId } = setup();
  const state = { ...Bot._internal.chatOf(me.id), draft: null, awaiting: false };
  const r = await Bot._internal.converse(me, actor, 'ההקלטה שייכת לישיבת תקציב רבעונית', state);
  assert.match(r.reply, /לא מצאתי ביומן פגישה בשם "ישיבת תקציב רבעונית"/);
  const free = r.next.draft.free.label;
  assert.ok(r.buttons.includes(free));
  const r2 = await Bot._internal.converse(me, actor, free, { ...state, draft: r.next.draft, awaiting: true });
  assert.match(r2.reply, /שויכה ל\*פגישה: ישיבת תקציב רבעונית\*/);
  assert.equal(JSON.parse(D.get('SELECT meeting FROM meeting_audio WHERE id = ?', audioId).meeting).title, 'פגישה: ישיבת תקציב רבעונית');
});
