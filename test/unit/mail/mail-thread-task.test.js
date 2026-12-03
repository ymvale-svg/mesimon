'use strict';
/**
 * 📧 מייל נוסף באותו שרשור של משימה שנפתחה ממייל — מעדכן את המשימה לבד (בקשה של עובדת, 29.11.26: "אם יצרתי משימה
 * ממייל — אפשר שאם יש מיילים על אותו שרשור שזה יעדכן את המשימה לבד?").
 *
 * הסימן — כותרות השרשור (‎In-Reply-To‎ / ‎References‎) מצביעות על המייל שממנו נפתחה המשימה, שצורף אליה, או שכבר נכנס
 * אליה כך. המייל נכנס כהערה (בלי AI ובלי אישור), פעם אחת בלבד, ולא נולדת ממנו הצעת משימה חדשה. משימה סגורה או
 * שהעובד לא רואה — לא מתעדכנת.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Gmail = require('../../../server/integrations').Gmail;
const MailScan = require('../../../server/mail/mail-scan');
const TaskSync = require('../../../server/tasks/task-sync');

boot();

let visible = () => true;
TaskSync.setHooks({
  canSee: (actor, task) => visible(actor, task),
  comment: (actor, task, body, files = []) => ({
    commentId: Number(D.run('INSERT INTO comments (task_id, author_type, author_id, body, internal, created_at) VALUES (?, ?, ?, ?, 1, ?)',
      task.id, 'user', actor.id, body, D.nowIso()).lastInsertRowid),
    saved: files.length,
    skipped: []
  })
});

let seq = 0;
const RUN = Date.now().toString(36);
function raw({ id, inReplyTo = '', references = '', from = 'חני כהנא <hani@tabu.example>', text = 'התשריט נשלח למדידות, נעדכן השבוע.', attach = false }) {
  const head = [`From: ${from}`, 'To: me@org.test', 'Subject: Re: תשריטי בית משותף', `Message-ID: <${id}>`, 'Date: Mon, 30 Nov 2026 08:00:00 +0000', 'MIME-Version: 1.0',
    inReplyTo ? `In-Reply-To: <${inReplyTo}>` : null, references ? `References: ${references.split(' ').map((r) => `<${r}>`).join(' ')}` : null].filter(Boolean);
  if (!attach) return Buffer.from([...head, 'Content-Type: text/plain; charset=utf-8', '', text].join('\r\n'));
  return Buffer.from([...head, 'Content-Type: multipart/mixed; boundary="XX"', '',
    '--XX', 'Content-Type: text/plain; charset=utf-8', '', text,
    '--XX', 'Content-Type: application/pdf; name="tashrit.pdf"', 'Content-Disposition: attachment; filename="tashrit.pdf"', 'Content-Transfer-Encoding: base64', '', Buffer.from('%PDF-1.4 x').toString('base64'),
    '--XX--', ''].join('\r\n'));
}

function task(u, { status = 'new', sourceRef = '' } = {}) {
  return Number(D.run(
    `INSERT INTO tasks (title, board_id, assignee_type, assignee_id, status, priority, created_at, created_by, status_changed_at, source, source_ref)
     VALUES ('לבדוק התקדמות התשריטים מול טאבו פלוס', 1, 'user', ?, ?, 'normal', ?, ?, ?, ?, ?)`,
    u.id, status, D.nowIso(), u.id, D.nowIso(), sourceRef ? 'email' : '', sourceRef
  ).lastInsertRowid);
}

/** סריקה של מייל אחד בתיבה של ‎u‎. ה-AI של הסריקה מחזיר משימה — כדי לבדוק שהיא לא מוצעת כשהמייל בשרשור */
function scanner(t, u, analysis = { for_me: true, reply_expected: false, tasks: [{ title: 'לעקוב אחרי התשריט', summary: 'חני כתבה שהתשריט נשלח' }] }) {
  Fakes.claude(t, (opts) => (opts.feature === 'mail.scan' ? analysis : { matches: [] }));
  t.mock.method(Gmail, 'emailsOf', () => []);
  const mock = t.mock.method(Gmail, 'raw', async () => ({ raw: Buffer.from(''), internalDate: new Date() }));
  return (opts) => {
    mock.mock.mockImplementation(async () => ({ raw: raw(opts), internalDate: new Date() }));
    return MailScan._internal.processMessage(u, { box: 0, email: u.email }, `g-${opts.id}`);
  };
}

const comments = (taskId) => D.all('SELECT body FROM comments WHERE task_id = ? ORDER BY id', taskId).map((r) => r.body);
const taskSuggestions = (u) => D.all("SELECT * FROM ai_suggestions WHERE user_id = ? AND kind = 'task'", u.id);

test('תשובה בשרשור של המייל שממנו נפתחה המשימה — נכנסת כהערה, בלי הצעת משימה חדשה', async (t) => {
  const u = user({ email: `naama${++seq}-${RUN}@org.test`, role: 'employee' });
  const id = task(u, { sourceRef: `<orig${seq}@x>` });
  const scan = scanner(t, u);
  const outcome = await scan({ id: `r${seq}@x`, inReplyTo: `orig${seq}@x`, references: `orig${seq}@x`, attach: true });
  assert.equal(outcome, 'task_thread');
  const [body] = comments(id);
  assert.match(body, /התשריט נשלח למדידות/);
  assert.match(body, /חני כהנא/);
  assert.equal(taskSuggestions(u).length, 0, 'לא נולדת הצעת משימה חדשה מאותו עניין');
  const row = D.get("SELECT * FROM ai_suggestions WHERE kind = 'task_thread' AND task_id = ?", id);
  assert.equal(row.status, 'applied');
  assert.equal(row.header_id, `<r${seq}@x>`);
});

test('אותו מייל פעם שנייה (סריקה חוזרת, או בתיבה של עמית) — לא נכנס שוב', async (t) => {
  const u = user({ email: `naama${++seq}-${RUN}@org.test`, role: 'employee' });
  const colleague = user({ email: `col${seq}-${RUN}@org.test`, role: 'employee' });
  const id = task(u, { sourceRef: `<orig${seq}@x>` });
  const mail = { id: `r${seq}@x`, inReplyTo: `orig${seq}@x` };
  await scanner(t, u)(mail);
  await scanner(t, u)(mail);
  await scanner(t, colleague)(mail);
  assert.equal(comments(id).length, 1);
});

test('תשובה לתשובה — גם כשהכותרות מצביעות רק על מייל שכבר נכנס למשימה', async (t) => {
  const u = user({ email: `naama${++seq}-${RUN}@org.test`, role: 'employee' });
  const id = task(u, { sourceRef: `<orig${seq}@x>` });
  const scan = scanner(t, u);
  await scan({ id: `r1-${seq}@x`, inReplyTo: `orig${seq}@x` });
  await scan({ id: `r2-${seq}@x`, inReplyTo: `r1-${seq}@x`, text: 'המודד יגיע ביום רביעי.' });
  assert.equal(comments(id).length, 2);
  assert.match(comments(id)[1], /המודד יגיע/);
});

test('מייל שצורף למשימה קיימת ("הצטרף/י") — גם התשובות עליו נכנסות אליה', async (t) => {
  const u = user({ email: `naama${++seq}-${RUN}@org.test`, role: 'employee' });
  const id = task(u);
  D.run(`INSERT INTO ai_suggestions (user_id, kind, status, task_id, gmail_id, header_id, from_name, from_email, subject, data, received_at, created_at)
         VALUES (?, 'duplicate', 'joined', ?, 'gj', ?, 'חני', 'hani@tabu.example', 'תשריט', '{}', ?, ?)`, u.id, id, `<j${seq}@x>`, D.nowIso(), D.nowIso());
  await scanner(t, u)({ id: `r${seq}@x`, inReplyTo: `j${seq}@x` });
  assert.equal(comments(id).length, 1);
});

test('משימה סגורה — לא מתעדכנת, והמייל נבדק כרגיל', async (t) => {
  const u = user({ email: `naama${++seq}-${RUN}@org.test`, role: 'employee' });
  const id = task(u, { status: 'done', sourceRef: `<orig${seq}@x>` });
  const outcome = await scanner(t, u)({ id: `r${seq}@x`, inReplyTo: `orig${seq}@x` });
  assert.notEqual(outcome, 'task_thread');
  assert.equal(comments(id).length, 0);
  assert.equal(taskSuggestions(u).length, 1, 'הבקשה במייל מוצעת כמשימה, כמו כל מייל');
});

test('משימה שהעובד לא רואה — לא מתעדכנת מהתיבה שלו', async (t) => {
  const u = user({ email: `naama${++seq}-${RUN}@org.test`, role: 'employee' });
  const other = user({ email: `other${seq}-${RUN}@org.test`, role: 'employee' });
  const id = task(other, { sourceRef: `<orig${seq}@x>` });
  visible = (actor) => actor.id !== u.id;
  t.after(() => { visible = () => true; });
  await scanner(t, u)({ id: `r${seq}@x`, inReplyTo: `orig${seq}@x` });
  assert.equal(comments(id).length, 0);
});

test('מייל שלא בשרשור של משימה — ללא שינוי', async (t) => {
  const u = user({ email: `naama${++seq}-${RUN}@org.test`, role: 'employee' });
  const id = task(u, { sourceRef: `<orig${seq}@x>` });
  const outcome = await scanner(t, u)({ id: `n${seq}@x`, inReplyTo: `elsewhere${seq}@x` });
  assert.notEqual(outcome, 'task_thread');
  assert.equal(comments(id).length, 0);
});

test('הקישור "המייל ↗" בכרטיס — נשאר למייל שממנו נפתחה המשימה, לא למייל האחרון בשרשור', async (t) => {
  const u = user({ email: `naama${++seq}-${RUN}@org.test`, role: 'employee' });
  const id = task(u, { sourceRef: `<orig${seq}@x>` });
  D.run('UPDATE tasks SET source_user_id = ? WHERE id = ?', u.id, id);
  D.run(`INSERT INTO ai_suggestions (user_id, kind, status, task_id, gmail_id, header_id, from_name, from_email, subject, data, received_at, created_at, box)
         VALUES (?, 'task', 'approved', ?, 'g-orig', ?, 'חני', 'hani@tabu.example', 'תשריט', '{}', ?, ?, 0)`, u.id, id, `<orig${seq}@x>`, D.nowIso(), D.nowIso());
  await scanner(t, u)({ id: `r${seq}@x`, inReplyTo: `orig${seq}@x` });
  assert.equal(comments(id).length, 1);
  t.mock.method(Gmail, 'connectionOf', () => ({ email: u.email }));
  assert.match(MailScan.sourceLink(D.get('SELECT * FROM tasks WHERE id = ?', id), u.id), /g-orig/);
});
