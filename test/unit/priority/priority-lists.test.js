'use strict';
/**
 * 📋 הרשימות מפריוריטי (‎priority-lists.js‎): לוקחים פעם אחת, שומרים במסד, ומעדכנים רק כשיש חדש (הוחלט 01.12.26).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Lists = require('../../../server/priority/priority-lists');

boot();

const P1 = { code: 'PR1', des: 'אלעד 49 צפון' };
const P2 = { code: 'PR2', des: 'נהריה מגרש 12' };
const settle = () => new Promise((r) => setImmediate(r));

/** פריוריטי מזויף שסופר כמה פעמים ביקשו את הרשימה */
function counted(t, initial) {
  const box = { projects: initial, chapters: [{ chapter: '210', chapterDes: 'מבנה A', topics: [{ topic: '210-10', topicDes: 'בטון' }] }], n: 0, cn: 0 };
  Fakes.priority(t, {
    projects: async () => { box.n += 1; return box.projects; },
    projectChapters: async () => { box.cn += 1; return box.chapters; }
  });
  return box;
}

test('פעם אחת מפריוריטי: הקריאה הבאה — מהשמירה, בלי פנייה', async (t) => {
  const box = counted(t, [P1]);
  assert.deepEqual(await Lists.projects('test11'), [P1]);
  assert.deepEqual(await Lists.projects('test11'), [P1]);
  assert.deepEqual(await Lists.chapters('test11', 'PR1'), box.chapters);
  assert.deepEqual(await Lists.chapters('test11', 'PR1'), box.chapters);
  assert.equal(box.n, 1);
  assert.equal(box.cn, 1);
});

test('אחרי 6 שעות — עונים מיד מהשמירה, ומעדכנים ברקע; "השתנתה" — רק כשיש חדש', async (t) => {
  const box = counted(t, [P1]);
  let now = Date.parse('2026-12-01T08:00:00Z');
  t.mock.method(Date, 'now', () => now);
  await Lists.projects('test11');
  const first = Lists.info('test11');

  now += Lists.REFRESH_MS;
  assert.deepEqual(await Lists.projects('test11'), [P1]);
  await settle();
  assert.equal(box.n, 2, 'בדיקה ברקע');
  assert.equal(Lists.info('test11').changed, first.changed, 'אותה רשימה — לא השתנתה');
  assert.equal(Lists.info('test11').at, now);

  box.projects = [P1, P2];
  now += Lists.REFRESH_MS;
  assert.deepEqual(await Lists.projects('test11'), [P1], 'העובד לא מחכה לבדיקה');
  await settle();
  assert.deepEqual(await Lists.projects('test11'), [P1, P2], 'הפרויקט החדש נכנס');
  assert.equal(Lists.info('test11').changed, now);
});

test('שם שאין ברשימה — fresh מביא מיד מפריוריטי, לכל היותר פעם בדקה', async (t) => {
  const box = counted(t, [P1]);
  let now = Date.parse('2026-12-01T08:00:00Z');
  t.mock.method(Date, 'now', () => now);
  await Lists.projects('test11');
  box.projects = [P1, P2];
  assert.deepEqual(await Lists.freshProjects('test11'), [P1], 'בתוך דקה — בלי פנייה נוספת');
  assert.equal(box.n, 1);
  now += Lists.MISS_GAP_MS;
  assert.deepEqual(await Lists.freshProjects('test11'), [P1, P2]);
  assert.equal(box.n, 2);
});

test('כמה עובדים שואלים יחד — פנייה אחת לפריוריטי', async (t) => {
  const box = counted(t, [P1]);
  const all = await Promise.all([Lists.projects('test11'), Lists.projects('test11'), Lists.projects('test11')]);
  assert.deepEqual(all, [[P1], [P1], [P1]]);
  assert.equal(box.n, 1);
});

test('פריוריטי נכשל בפעם הראשונה — הקריאה נכשלת ולא נשמר כלום; בעדכון ברקע — הרשימה השמורה נשארת', async (t) => {
  let fail = true;
  let now = Date.parse('2026-12-01T08:00:00Z');
  t.mock.method(Date, 'now', () => now);
  Fakes.priority(t, { projects: async () => { if (fail) throw new Error('timeout'); return [P1]; } });
  await assert.rejects(Lists.projects('test11'), /timeout/);
  assert.equal(Lists.info('test11'), null);
  fail = false;
  assert.deepEqual(await Lists.projects('test11'), [P1]);
  fail = true;
  now += Lists.REFRESH_MS;
  const err = t.mock.method(console, 'error', () => {});
  assert.deepEqual(await Lists.projects('test11'), [P1]);
  await settle();
  assert.deepEqual(await Lists.projects('test11'), [P1]);
  assert.ok(err.mock.calls.length >= 1);
});

// ---------------------------------------------------------------------------
// חיסכון בטרנזקציות (01.12.26): הדוח במקום ה-API, רק בשעות העבודה, ושם הטבלה נשמר
// ---------------------------------------------------------------------------
const Reports = require('../../../server/integrations/priority-reports');
const Priority = require('../../../server/integrations/priority');
const Ports = require('../../../server/core/ports');

const REPORT_HTML = '<table><tr><td>רשימת פרויקטים</td></tr>'
  + '<tr><th>מנהל הפרויקט</th><th>מספר פרויקט</th><th>תאור פרויקט</th></tr>'
  + '<tr><td>master</td><td>PR2</td><td>נהריה מגרש 12</td></tr>'
  + '<tr><td>Tamarw</td><td>PR1</td><td>אלעד 49 צפון</td></tr></table>';

test('הפרויקטים — מהדוח "רשימת פרויקטים" (לא נספר במכסה), בלי פנייה ל-API', async (t) => {
  const box = counted(t, [P1]);
  t.mock.method(Reports, 'available', () => true);
  const run = t.mock.method(Reports, 'run', async () => ({ html: REPORT_HTML, empty: false }));
  assert.deepEqual(await Lists.projects('test11'), [P1, P2]);
  assert.equal(box.n, 0, 'בלי ה-API');
  assert.deepEqual(run.mock.calls[0].arguments.slice(0, 2), ['test11', 'PROJLIST']);
  assert.deepEqual(run.mock.calls[0].arguments[2], { fields: { 'תאור פרויקט': '*' } }, 'שדה הקלט במפורש');
});

test('הדוח נכשל או לא זמין — מה-API, כמו קודם', async (t) => {
  const box = counted(t, [P1]);
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async () => { throw new Error('timeout'); });
  t.mock.method(console, 'error', () => {});
  assert.deepEqual(await Lists.projects('test11'), [P1]);
  assert.equal(box.n, 1);
});

test('עדכון ברקע — רק בשעות העבודה של הבוט', async (t) => {
  const box = counted(t, [P1]);
  let now = Date.parse('2026-12-01T08:00:00Z');
  t.mock.method(Date, 'now', () => now);
  await Lists.projects('test11');
  let hours = false;
  t.mock.method(Ports, 'has', (n) => n === 'waBot');
  t.mock.method(Ports, 'get', () => ({ workHours: () => hours }));
  now += Lists.REFRESH_MS;
  await Lists.projects('test11');
  await settle();
  assert.equal(box.n, 1, 'בלילה — בלי בדיקה');
  hours = true;
  await Lists.projects('test11');
  await settle();
  assert.equal(box.n, 2, 'בבוקר — בודקים');
});

test('שם הטבלה של תתי הפרקים — נשמר במסד, ואחרי הפעלה מחדש פריוריטי לא מחפשת אותו שוב', async (t) => {
  counted(t, [P1]);
  let mem;
  t.mock.method(Priority, 'chapterFormOf', () => mem);
  const set = t.mock.method(Priority, 'setChapterForm', (c, f) => { mem = f; });
  mem = 'BUD_SUBCH_SUBFORM';                   // נמצא בחיפוש הראשון
  await Lists.chapters('test11', 'PR1');
  mem = undefined;                              // "הפעלה מחדש" — הזיכרון ריק
  await Lists.freshChapters('test11', 'PR2');
  assert.deepEqual(set.mock.calls.at(-1).arguments, ['test11', 'BUD_SUBCH_SUBFORM']);
});
