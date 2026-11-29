'use strict';
/**
 * 🔐 יומן הכתיבות לפריוריטי והתראה על חסימה ("תוכנית — אבטחת הגישה לפריוריטי.md", שלב 4):
 * כל כתיבה נרשמת (עובד, חברה, מסך, פעולה, מסמך, תוצאה); חסימה במשימון וסירוב של פריוריטי ← התראה למנהלים, פעם בשעה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('../../helpers/db');
const Priority = require('../../../server/integrations/priority');
const Writes = require('../../../server/integrations/priority-writes');
const AiUsage = require('../../../server/integrations/ai-usage');

const D = H.boot();

function setup(t, reply = () => ({})) {
  const prev = process.env.PRIORITY_COMPANIES;
  process.env.PRIORITY_USER = 'TOKEN123';
  process.env.PRIORITY_PASSWORD = 'PAT';
  process.env.PRIORITY_COMPANIES = 'test11';
  t.after(() => {
    delete process.env.PRIORITY_USER;
    delete process.env.PRIORITY_PASSWORD;
    process.env.PRIORITY_COMPANIES = prev;
  });
  D.run('DELETE FROM priority_writes');
  D.run("DELETE FROM notifications WHERE title LIKE '🔐 פריוריטי%'");
  Writes._reset();
  t.mock.method(console, 'error', () => {});
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: String(url), method: init?.method });
    const r = await reply(String(url), init);
    if (r instanceof Response) return r;
    return new Response(JSON.stringify(r), { status: 200 });
  });
  return calls;
}

const rows = () => D.all('SELECT * FROM priority_writes ORDER BY id');
const alerts = () => D.all("SELECT * FROM notifications WHERE title LIKE '🔐 פריוריטי%' ORDER BY id");

test('מספר המסמך והפעולה — מהנתיב, מהשדות ומהתשובה', () => {
  assert.equal(Writes.docnoOf("DOCUMENTS_P(DOCNO='GR25001',TYPE='P')/TRANSORDER_P_SUBFORM(KLINE=1,TYPE='P')"), 'GR25001');
  assert.equal(Writes.docnoOf("PURDEMANDS('PD9')"), 'PD9');
  assert.equal(Writes.docnoOf("SUPPLIERS('O''Neil')/SUPPART_SUBFORM"), "O'Neil");
  assert.equal(Writes.docnoOf('PURDEMANDS', { PRDNO: 'PD10' }), 'PD10');
  assert.equal(Writes.docnoOf('DOCUMENTS_P', null), '');
  assert.equal(Writes.actionOf('PATCH', '', { STATDES: 'סופית' }), 'סטטוס: סופית');
  assert.equal(Writes.actionOf('POST', '', {}), 'יצירת מסמך');
  assert.equal(Writes.actionOf('POST', 'EXTFILES_SUBFORM', {}), 'הוספה: קובץ מצורף');
  assert.equal(Writes.actionOf('DELETE', 'PRDITEMS_SUBFORM'), 'מחיקה: שורה');
});

test('כתיבה שהצליחה — שורה ביומן, עם העובד מההקשר של הבקשה', async (t) => {
  setup(t, (url, init) => (init.method === 'POST' ? { DOCNO: 'GR777' } : {}));
  const u = H.user({ full_name: 'יוסי קולט', role: 'employee', status: 'active' });
  await AiUsage.forUser(u.id, async () => {
    await Priority.finalizeReceipt('test11', 'GR123');
    await Priority._call('test11', 'POST', 'DOCUMENTS_P', { SUPNAME: '1' });
  });
  const r = rows();
  assert.equal(r.length, 2);
  assert.deepEqual([r[0].user_id, r[0].company, r[0].screen, r[0].method, r[0].docno, r[0].action, r[0].outcome],
    [u.id, 'test11', 'DOCUMENTS_P', 'PATCH', 'GR123', 'סטטוס: סופית', 'ok']);
  assert.deepEqual([r[1].docno, r[1].action], ['GR777', 'יצירת מסמך']);
  assert.equal(alerts().length, 0, 'כתיבה רגילה — בלי התראה');
});

test('קריאה רגילה — לא נרשמת ביומן', async (t) => {
  setup(t, () => ({ value: [] }));
  await Priority._call('test11', 'GET', 'SUPPLIERS?$top=1');
  assert.equal(rows().length, 0);
});

test('בלי הקשר של עובד (עבודת רקע) — נרשם כרקע (0)', async (t) => {
  setup(t);
  await Priority.setDemand('test11', 'PD1', { DETAILS: 'x' });
  assert.equal(rows()[0].user_id, 0);
});

test('כתיבה שמפת המסכים חסמה — נרשמת כחסומה, והמנהלים מקבלים התראה (פעם בשעה)', async (t) => {
  const calls = setup(t);
  const admin = H.user({ role: 'admin', status: 'active' });
  const emp = H.user({ role: 'employee', status: 'active' });
  await assert.rejects(Priority._call('test11', 'PATCH', "PORDERS('PO1')", { STATDES: 'מבוטלת' }), /הכתיבה נחסמה/);
  await assert.rejects(Priority._call('test11', 'PATCH', "PORDERS('PO2')", { STATDES: 'מבוטלת' }), /הכתיבה נחסמה/);
  assert.equal(calls.length, 0, 'הפנייה לא יצאה');
  const r = rows();
  assert.deepEqual(r.map((x) => [x.outcome, x.screen, x.docno]), [['blocked', 'PORDERS', 'PO1'], ['blocked', 'PORDERS', 'PO2']]);
  const a = alerts();
  assert.ok(a.some((x) => x.target_id === admin.id), 'מנהל מערכת קיבל התראה');
  assert.ok(!a.some((x) => x.target_id === emp.id), 'עובד לא מקבל');
  assert.equal(a.filter((x) => x.target_id === admin.id).length, 1, 'אותה חסימה — התראה אחת בשעה');
  assert.match(a[0].title, /PORDERS/);
});

test('קריאה ממסך שאינו במפה — התראה, בלי שורה ביומן', async (t) => {
  setup(t);
  const admin = H.user({ role: 'superadmin', status: 'active' });
  await assert.rejects(Priority._call('test11', 'GET', 'CUSTOMERS'), /אין גישה/);
  assert.equal(rows().length, 0);
  assert.ok(alerts().some((x) => x.target_id === admin.id && /CUSTOMERS/.test(x.title)));
});

test('כתיבה לחברה שאינה פתוחה — נרשמת כחסומה', async (t) => {
  const calls = setup(t);
  await assert.rejects(Priority.setHeader('a160226', 'GR1', { DETAILS: 'x' }), /אינה פתוחה לכתיבה/);
  assert.equal(calls.length, 0);
  assert.deepEqual(rows().map((x) => [x.company, x.outcome]), [['a160226', 'blocked']]);
});

test('פריוריטי ענה "אין הרשאה" (403) — נרשם כסירוב, והמנהלים מקבלים התראה', async (t) => {
  setup(t, () => new Response(JSON.stringify({ error: { message: 'אין הרשאה' } }), { status: 403 }));
  const admin = H.user({ role: 'admin', status: 'active' });
  await assert.rejects(Priority.submitDemand('test11', 'PD5'), (err) => err.status === 403);
  assert.deepEqual(rows().map((x) => [x.outcome, x.docno]), [['refused', 'PD5']]);
  assert.match(rows()[0].error, /^403/);
  assert.ok(alerts().some((x) => x.target_id === admin.id && /אין הרשאה למסך PURDEMANDS/.test(x.title)));
});

test('שגיאה אחרת של פריוריטי — נרשמת כשגיאה, בלי התראה', async (t) => {
  setup(t, () => new Response(JSON.stringify({ FORM: { InterfaceErrors: { text: 'שורה 1 - אין תקציב' } } }), { status: 400 }));
  H.user({ role: 'admin', status: 'active' });
  await assert.rejects(Priority.setDemandLine('test11', 'PD5', 1, { TQUANT: 2 }), /אין תקציב/);
  assert.deepEqual(rows().map((x) => x.outcome), ['error']);
  assert.equal(alerts().length, 0);
});

test('list — לחדשות קודם, סינון לפי חברה, עובד ומספר מסמך', async (t) => {
  setup(t);
  const a = H.user({ full_name: 'אבי', role: 'employee', status: 'active' });
  await AiUsage.forUser(a.id, () => Priority.setHeader('test11', 'GR1', { DETAILS: 'x' }));
  await Priority.setDemand('test11', 'PD2', { DETAILS: 'y' });
  await assert.rejects(Priority.setHeader('mordot', 'GR3', { DETAILS: 'z' }));
  const all = Writes.list();
  assert.deepEqual(all.map((x) => x.docno), ['GR3', 'PD2', 'GR1']);
  assert.equal(all[2].user.name, 'אבי');
  assert.equal(all[1].user, null);
  assert.equal(all[0].outcomeLabel, 'נחסם במשימון');
  assert.equal(all[2].screenLabel, 'קבלת סחורה');
  assert.deepEqual(Writes.list({ company: 'mordot' }).map((x) => x.docno), ['GR3']);
  assert.deepEqual(Writes.list({ userId: a.id }).map((x) => x.docno), ['GR1']);
  assert.deepEqual(Writes.list({ userId: 0 }).map((x) => x.docno), ['GR3', 'PD2']);
  assert.deepEqual(Writes.list({ q: 'PD' }).map((x) => x.docno), ['PD2']);
});

test('יומן שנכשל לא עוצר את הכתיבה', async (t) => {
  setup(t);
  t.mock.method(D, 'run', () => { throw new Error('disk full'); });
  await Priority.setHeader('test11', 'GR1', { DETAILS: 'x' });
});
