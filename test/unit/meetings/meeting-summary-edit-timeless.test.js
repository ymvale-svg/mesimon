'use strict';
/**
 * ✏️ תיקון סיכום של פגישת Timeless / Zoom מהבוט (1.12.26, המשך לתיקון הסיכום של הקלטה מוואטסאפ):
 *   • הסיכום של Timeless — הנוסח המתוקן נשמר (‎summary_edit‎) וגובר עליו בכל מקום: בבוט, במייל למשתתפים, בתדריך.
 *   • הסיכום המובנה (‎meeting_digests‎) — כשאין סיכום של Timeless (פגישת Zoom).
 *   • רק מי שקבע את הפגישה — הסיכום משותף לכל המשתתפים. משתתף אחר מקבל הסבר למי לפנות.
 *   • הקלטה מוואטסאפ שעלתה ל-Timeless — גם הסיכום של Timeless מתוקן (הוא מה שנשלח במייל).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Auth = require('../../../server/core/auth');
const Store = require('../../../server/meetings/timeless-store');
const SummaryEdit = require('../../../server/meetings/meeting-summary-edit');
const Bot = require('../../../server/whatsapp/wa-bot');

boot();
D.setSetting('wa_actions', {});
Bot.init({
  createTask: () => 9001, listProjectsFor: () => [], newTaskProjects: () => [], assignableUserIds: () => [], assignBlockReason: () => '', taskTemplates: () => [],
  tasks: { myTasks: () => [], myOpen: () => [], projectTasks: () => [], canSee: () => true, complete: () => {}, comment: () => {} },
  mail: {}
});

const MD = '## סיכום\n- נקודה ראשונה\n- משרד ציון הוציא חוות דעת\n- נקודה שלישית';
const FIXED = '## סיכום\n- נקודה ראשונה\n- משרד ארנון הוציא חוות דעת\n- נקודה שלישית';

let seq = 0;
function timeless({ organizer = 'me', mailed = false } = {}) {
  seq += 1;
  const me = user({ role: 'employee', full_name: `מנהל טיים${seq}`, email: `tl-me${seq}@corp.test` });
  const other = user({ role: 'employee', full_name: `משתתף טיים${seq}`, email: `tl-o${seq}@corp.test` });
  const id = `tl-edit-${seq}-${Date.now()}`;
  const start = new Date(Date.now() - 2 * 3600000).toISOString();
  const end = new Date(Date.now() - 3600000).toISOString();
  D.run("INSERT INTO timeless_meetings (id, title, status, start_at, end_at, duration_min, participants, emails, doc_refs, documents, synced_at) VALUES (?,?,'completed',?,?,60,'[]',?,'[]',?,?)",
    id, `ישיבת כפר ${seq}`, start, end, JSON.stringify([me.email, other.email]), JSON.stringify([{ markdown: MD }]), D.nowIso());
  for (const u of [me, other]) {
    D.run("INSERT INTO meeting_followups (source, ref, user_id, title, start_at, end_at, data, sent_at) VALUES ('timeless',?,?,?,?,?,'{}',?)", id, u.id, `ישיבת כפר ${seq}`, start, end, D.nowIso());
  }
  const orgId = organizer === 'me' ? me.id : other.id;
  D.run("INSERT INTO meeting_summary_auto (ref, title, start_at, organizer_id, org_ids, external, mailed, created_at) VALUES (?,?,?,?,?,'[]',?,?)",
    id, `ישיבת כפר ${seq}`, start, orgId, JSON.stringify([me.id, other.id]), JSON.stringify(mailed ? [me.id, other.id] : []), D.nowIso());
  return { me, other, id, actor: Auth.loadActor('user', me.id), otherActor: Auth.loadActor('user', other.id) };
}

const fresh = (u) => ({ ...Bot._internal.chatOf(u.id), draft: null, awaiting: false });
function fakeAi(t) {
  return Fakes.claude(t, (opts) => {
    if (opts.feature === 'meetings.summary_edit' && opts.schema?.properties?.text) {
      return { understood: true, text: FIXED, changes: [{ before: 'משרד ציון הוציא חוות דעת', after: 'משרד ארנון הוציא חוות דעת' }] };
    }
    if (opts.feature === 'meetings.summary_edit') {
      return { understood: true, summary: ['נקודה 1', 'משרד ארנון'], decisions: [], tasks: [] };
    }
    if (opts.feature === 'meetings.timeless') return {};
    return { intent: 'other', reply: 'אין לי אפשרות' };
  });
}

test('Timeless: "בבולט השני, זה לא משרד ציון אלא ארנון" — לפני ← אחרי, ו"כן" שומר את הנוסח המתוקן לכולם', async (t) => {
  fakeAi(t);
  const { me, actor, id } = timeless({ mailed: true });
  const r = await Bot._internal.converse(me, actor, 'בבולט השני, זה לא משרד ציון אלא ארנון', fresh(me));
  assert.equal(r.next.draft?.kind, 'meeting_summary_edit', r.reply);
  assert.equal(r.next.draft.source, 'timeless');
  assert.match(r.reply, /~משרד ציון הוציא חוות דעת~/);
  assert.match(r.reply, /כל המשתתפים יראו/);
  assert.equal(Store.stored(id).summary, MD, 'עוד לא נשמר');
  const r2 = await Bot._internal.converse(me, actor, 'כן', { ...fresh(me), draft: r.next.draft, awaiting: true });
  assert.match(r2.reply, /הסיכום עודכן/);
  assert.match(r2.reply, /משרד ארנון/);
  assert.match(r2.reply, /כבר נשלח למשתתפים/, 'המייל האוטומטי כבר יצא — מציעים לשלוח את המתוקן');
  assert.equal(Store.stored(id).summary, FIXED, 'הנוסח המתוקן — הסיכום מעכשיו (גם במייל ובתדריך)');
});

test('Timeless: משתתף שלא קבע את הפגישה — לא מתקן, ומקבל למי לפנות', async (t) => {
  fakeAi(t);
  const { other, otherActor, id, me } = timeless({ organizer: 'me' });
  const r = await Bot._internal.converse(other, otherActor, 'בבולט השני, זה לא משרד ציון', fresh(other));
  assert.match(r.reply, /רק מי שקבע את הפגישה/);
  assert.match(r.reply, new RegExp(me.full_name));
  assert.notEqual(r.next?.draft?.kind, 'meeting_summary_edit');
  assert.equal(Store.stored(id).summary, MD);
});

test('Timeless: "תשלח לי שוב את הסיכום" — כל משתתף מקבל את הסיכום הנוכחי', async (t) => {
  fakeAi(t);
  const { other, otherActor } = timeless();
  const r = await Bot._internal.converse(other, otherActor, 'תשלח לי שוב את הסיכום', fresh(other));
  assert.match(r.reply, /סיכום הפגישה/);
  assert.match(r.reply, /משרד ציון/);
});

test('Timeless: סיכום מתוקן שהודבק (רוב המילים מהסיכום) — מחליף, באישור', async (t) => {
  fakeAi(t);
  const { me, actor, id } = timeless();
  const pasted = ['סיכום', '• נקודה ראשונה בסיכום של הפגישה', '• משרד ארנון הוציא חוות דעת על הסיכום', '• נקודה שלישית בסיכום', '• נקודה ראשונה שלישית סיכום ארנון חוות דעת הוציא משרד',
    '• נקודה ראשונה ושלישית — משרד ארנון, חוות דעת, סיכום'].join('\n');
  const r = await Bot._internal.converse(me, actor, pasted, fresh(me));
  assert.equal(r.next.draft?.kind, 'meeting_summary_edit', r.reply);
  assert.match(r.reply, /להחליף את הסיכום/);
  await Bot._internal.converse(me, actor, 'כן', { ...fresh(me), draft: r.next.draft, awaiting: true });
  assert.equal(Store.stored(id).summary, pasted.trim());
});

test('setSummaryEdit — הנוסח המתוקן גובר על הסיכום של Timeless; ריק — חזרה למקורי', () => {
  const { id } = timeless();
  Store.setSummaryEdit(id, FIXED);
  assert.equal(Store.stored(id).summary, FIXED);
  Store.setSummaryEdit(id, '');
  assert.equal(Store.stored(id).summary, MD);
});

test('Zoom בלי סיכום של Timeless: הסיכום המובנה מתוקן — רק בעל הפגישה', async (t) => {
  fakeAi(t);
  seq += 1;
  const me = user({ role: 'employee', full_name: `בעל זום${seq}`, email: `zm${seq}@corp.test` });
  const start = new Date(Date.now() - 2 * 3600000).toISOString();
  const meetingId = Number(D.run(`INSERT INTO meetings (created_by, owner_id, via_user_id, calendar_id, google_event_id, title, start_at, end_at, attendees, status, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,'[]','scheduled',?,?)`, me.id, me.id, me.id, 'primary', `ev-zm${seq}`, `זום ${seq}`, start, start, D.nowIso(), D.nowIso()).lastInsertRowid);
  D.run("INSERT INTO meeting_followups (source, ref, user_id, title, start_at, end_at, data, sent_at) VALUES ('zoom',?,?,?,?,?,?,?)",
    String(meetingId), me.id, `זום ${seq}`, start, start, JSON.stringify({ meetingId }), D.nowIso());
  D.run("INSERT OR REPLACE INTO meeting_digests (source, ref, data, created_at) VALUES ('zoom',?,?,?)", String(meetingId),
    JSON.stringify({ summary: ['נקודה 1', 'משרד ציון'], decisions: [], items: [] }), D.nowIso());
  const actor = Auth.loadActor('user', me.id);
  const tg = SummaryEdit.target(me.id);
  assert.equal(tg.source, 'zoom');
  assert.equal(tg.canEdit, true);
  const r = await Bot._internal.converse(me, actor, 'בנקודה 2 בסיכום — זה לא משרד ציון אלא ארנון', fresh(me));
  assert.equal(r.next.draft?.kind, 'meeting_summary_edit', r.reply);
  await Bot._internal.converse(me, actor, 'כן', { ...fresh(me), draft: r.next.draft, awaiting: true });
  const dig = JSON.parse(D.get("SELECT data FROM meeting_digests WHERE source = 'zoom' AND ref = ?", String(meetingId)).data);
  assert.deepEqual(dig.summary, ['נקודה 1', 'משרד ארנון']);
});

test('הקלטה מוואטסאפ שעלתה ל-Timeless — התיקון חל גם על הסיכום של Timeless (מה שנשלח במייל)', async (t) => {
  fakeAi(t);
  seq += 1;
  const me = user({ role: 'employee', full_name: `שולח טיים${seq}`, email: `wtl${seq}@corp.test` });
  const tlId = `tl-wa-${seq}-${Date.now()}`;
  D.run("INSERT INTO timeless_meetings (id, title, status, start_at, end_at, duration_min, participants, emails, doc_refs, documents, synced_at) VALUES (?,?,'completed',?,?,60,'[]','[]','[]',?,?)",
    tlId, 'הקלטה', D.nowIso(), D.nowIso(), JSON.stringify([{ markdown: MD }]), D.nowIso());
  const created = new Date(Date.now() - 20 * 60000).toISOString();
  const meeting = { source: 'free', ref: '', title: 'פגישה: כפר', start: null, end: null, taskId: null, people: [] };
  const dig = { summary: ['נקודה 1', 'משרד ציון'], decisions: [], items: [] };
  const audioId = Number(D.run(
    "INSERT INTO meeting_audio (user_id, stored_name, filename, mime, size, status, meeting, digest, timeless_id, created_at) VALUES (?,?,?,?,?, 'ready', ?, ?, ?, ?)",
    me.id, `wtl${seq}.ogg`, 'a.ogg', 'audio/ogg', 1, JSON.stringify(meeting), JSON.stringify(dig), tlId, created
  ).lastInsertRowid);
  D.run("INSERT INTO meeting_followups (source, ref, user_id, title, start_at, end_at, data, sent_at) VALUES ('wa',?,?,?,?,?,?,?)",
    String(audioId), me.id, meeting.title, created, created, JSON.stringify({ audioId }), created);
  const actor = Auth.loadActor('user', me.id);
  const r = await Bot._internal.converse(me, actor, 'בבולט השני, זה לא משרד ציון אלא ארנון', fresh(me));
  assert.equal(r.next.draft?.kind, 'meeting_summary_edit', r.reply);
  await Bot._internal.converse(me, actor, 'כן', { ...fresh(me), draft: r.next.draft, awaiting: true });
  assert.equal(Store.stored(tlId).summary, FIXED);
  assert.deepEqual(JSON.parse(D.get('SELECT digest FROM meeting_audio WHERE id = ?', audioId).digest).summary, ['נקודה 1', 'משרד ארנון']);
});
