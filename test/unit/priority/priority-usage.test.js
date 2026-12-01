'use strict';
/**
 * 📊 צריכת הטרנזקציות של פריוריטי (‎priority-usage.js‎): המונה (שורות שחזרו, כולל תתי-מסכים; כתיבה = פעולה), החודש
 * המצטבר (מתאפס ב-1 לחודש), הצפי, ומי צורך; והתראה למנהלי המערכת — פעם אחת לכל מדרגה (85%, 100%) בחודש.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Priority = require('../../../server/integrations/priority');
const Usage = require('../../../server/priority/priority-usage');
const Settings = require('../../../server/priority/priority-settings');
const Approvals = require('../../../server/priority/priority-approvals');

boot();
const at = (iso) => new Date(iso);
const clean = () => { D.run('DELETE FROM priority_usage'); D.setSetting('priority_usage_alerted', {}); Usage._reset(); };
function quota(t, { readQuota = 1000, writeQuota = 100, alertPct = 85 } = {}) {
  t.mock.method(Settings, 'defaults', () => ({ ...Settings.DEFAULTS, readQuota, writeQuota, alertPct }));
}

test('ספירה כמו של פריוריטי: כל שורה שחזרה, כולל שורות תתי-המסכים; הישות — המסך שבתחילת הנתיב', () => {
  assert.equal(Priority._rowsIn({ value: [{ A: 1 }, { A: 2 }] }), 2);
  assert.equal(Priority._rowsIn({ value: [{ DOCNO: 'GR1', TRANSORDER_P_SUBFORM: [{}, {}, {}] }, { DOCNO: 'GR2', TRANSORDER_P_SUBFORM: [] }] }), 5);
  assert.equal(Priority._rowsIn({ ORDNAME: 'PO1' }), 1, 'ישות אחת');
  assert.equal(Priority._rowsIn({ value: [] }), 0);
  assert.equal(Priority._entityOf("LOGPART?$filter=x"), 'LOGPART');
  assert.equal(Priority._entityOf("PORDERS('PO1')/PORDERITEMS_SUBFORM"), 'PORDERS');
  assert.equal(Priority._entityOf('SUPPLIERS/SUPPART_SUBFORM'), 'SUPPLIERS');
});

test('כל תשובה מפריוריטי נרשמת: קריאה — השורות, כתיבה — אחת', async (t) => {
  clean();
  Usage.init();
  const prev = process.env.PRIORITY_COMPANIES;
  process.env.PRIORITY_COMPANIES = 'test11';                       // כתיבה — רק לחברה פתוחה
  t.after(() => { process.env.PRIORITY_COMPANIES = prev; });
  t.after(() => Priority.configure(null));
  Priority.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'u', password: 'p' }) });
  t.mock.method(globalThis, 'fetch', async (url, init) => new Response(JSON.stringify(init.method === 'GET'
    ? { value: [{ DOCNO: 'GR1', TRANSORDER_P_SUBFORM: [{}, {}] }] } : { DOCNO: 'GR9' })));
  await Priority.recentLines('test11', 1);
  await Priority.createReceipt('test11', { supname: 'S1', booknum: '1', date: '2026-11-30', project: 'P' }).catch(() => {});
  const rows = D.all('SELECT entity, reads, writes FROM priority_usage ORDER BY entity');
  assert.deepEqual(rows.map((r) => ({ ...r })), [{ entity: 'DOCUMENTS_P', reads: 3, writes: 1 }]);
});

test('החודש: מצטבר לפי יום, מתאפס ב-1 לחודש, ומי צורך הכי הרבה קודם', (t) => {
  clean();
  quota(t);
  Usage.record({ company: 'a', entity: 'LOGPART', reads: 100 }, at('2026-10-31T10:00:00Z'));    // חודש קודם — לא נספר
  Usage.record({ company: 'a', entity: 'LOGPART', reads: 200 }, at('2026-11-01T08:00:00Z'));
  Usage.record({ company: 'b', entity: 'PORDERS', reads: 50, writes: 0 }, at('2026-11-01T09:00:00Z'));
  Usage.record({ company: 'a', entity: 'DOCUMENTS_P', writes: 3 }, at('2026-11-03T09:00:00Z'));
  const m = Usage.month({ now: at('2026-11-03T12:00:00Z') });
  assert.equal(m.month, '2026-11');
  assert.equal(m.daysInMonth, 30);
  assert.deepEqual(m.days.map((d) => [d.day, d.reads, d.cumReads, d.cumWrites]), [
    ['2026-11-01', 250, 250, 0], ['2026-11-02', 0, 250, 0], ['2026-11-03', 0, 250, 3]
  ]);
  assert.deepEqual(m.totals, { reads: 250, writes: 3 });
  assert.equal(m.pct.reads, 25);
  assert.deepEqual(m.entities[0], { key: 'LOGPART', reads: 200, writes: 0 });
  // צפי: ממוצע הימים שהסתיימו (1–2: 125 ליום) × 27 הימים שנשארו
  assert.equal(m.projection.reads, 250 + 125 * 27);
  // חודש שהסתיים — עד סופו, בלי צפי
  const oct = Usage.month({ month: '2026-10', now: at('2026-11-03T12:00:00Z') });
  assert.equal(oct.days.length, 31);
  assert.equal(oct.totals.reads, 100);
  assert.equal(oct.today, null);
});

test('התראה: ב-85% — פעם אחת; ב-100% — פעם נוספת; בחודש הבא — שוב מההתחלה', (t) => {
  clean();
  quota(t);
  const alerts = [];
  t.mock.method(Approvals, 'alertAdmins', (title, body) => alerts.push({ title, body }));
  const now = at('2026-11-20T10:00:00Z');
  Usage.record({ company: 'a', entity: 'LOGPART', reads: 800 }, now);
  assert.deepEqual(Usage.check(now), [], '80% — עוד לא');
  Usage.record({ company: 'a', entity: 'LOGPART', reads: 60 }, now);
  assert.deepEqual(Usage.check(now), [{ kind: 'reads', level: 85 }]);
  assert.match(alerts[0].title, /86% ממכסת הקריאות של פריוריטי/);
  assert.match(alerts[0].body, /860 מתוך 1,000/);
  assert.deepEqual(Usage.check(now), [], 'אותה מדרגה — לא שוב');
  Usage.record({ company: 'a', entity: 'LOGPART', reads: 200 }, now);
  assert.deepEqual(Usage.check(now), [{ kind: 'reads', level: 100 }]);
  assert.match(alerts[1].title, /מכסת הקריאות של פריוריטי נגמרה/);
  // חודש חדש — המונה מתאפס, וגם ההתראות. הרישום עצמו בודק (לכל היותר כל 5 דקות) — ההתראה יוצאת בלי שמישהו יבקש
  const dec = at('2026-12-02T10:00:00Z');
  Usage.record({ company: 'a', entity: 'LOGPART', reads: 900 }, dec);
  assert.equal(alerts.length, 3);
  assert.match(alerts[2].title, /90% ממכסת הקריאות/);
  assert.match(alerts[2].body, /\(2026-12\)/);
  assert.deepEqual(Usage.check(dec), [], 'כבר נשלחה');
});

test('התראה על כתיבות — לפי מכסת הכתיבות, בנפרד', (t) => {
  clean();
  quota(t, { writeQuota: 10 });
  const alerts = [];
  t.mock.method(Approvals, 'alertAdmins', (title) => alerts.push(title));
  const now = at('2026-11-20T10:00:00Z');
  Usage.record({ company: 'a', entity: 'DOCUMENTS_P', writes: 9 }, now);    // הרישום בודק בעצמו
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /90% ממכסת הכתיבות/);
});

test('ההגדרות: מכסות ואחוז ההתראה נשמרים, עם בדיקת ערכים', () => {
  const admin = user({ role: 'admin' });
  const by = { id: admin.id, name: admin.full_name };
  const cur = Settings.forDisplay();
  const base = { connection: { host: cur.connection.host, ini: cur.connection.ini, user: cur.connection.user }, companies: cur.companies };
  Settings.save({ ...base, defaults: { readQuota: '2,500,000', writeQuota: 40000, alertPct: 90 } }, { by });
  assert.equal(Settings.defaults().readQuota, 2500000);
  assert.equal(Settings.defaults().writeQuota, 40000);
  assert.equal(Settings.defaults().alertPct, 90);
  assert.throws(() => Settings.save({ ...base, defaults: { readQuota: 0 } }, { by }), /מכסת הקריאות/);
  Settings.save({ ...base, defaults: { alertPct: 120 } }, { by });
  assert.equal(Settings.defaults().alertPct, 99, 'לכל היותר 99');
});
