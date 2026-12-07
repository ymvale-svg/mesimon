'use strict';
/**
 * 🆕 מק"טים לבנייה — רק מה שנפתח מאז הסבב הקודם (דוח הטרנזקציות של פריוריטי, 30.11.26: כרטיס פריט 486,772 שורות
 * בחודש, בעיקר מחיפוש חוזר בכל הקטלוג לכל פריט חסר, כל 5 דקות, 24/7).
 *
 * הסבב: קריאה אחת לחברה (‎Priority.newParts‎) וההתאמה אצלנו — בלי ‎searchParts‎ לכל פריט; רק בשעות העבודה;
 * ‎PART‎ סגור ל-API — חיפוש לפי תיאור, לכל היותר פעם בשעה; מכסה נגמרה — החברה מושהית; "נפתח" מהרכש — גם חיפוש.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { D } = require('../../helpers/db');
const Ports = require('../../../server/core').Ports;
const Priority = require('../../../server/integrations').Priority;
const Parts = require('../../../server/priority/pd-parts');

H.setup();

const part = (code, des) => ({ PARTNAME: code, PARTDES: des, STATDES: 'פעיל', BUD_SUBCHAPTERNAME: '30', BUD_SUBCHAPTERDES: 'חשמל', BUD_SUBTOPICNAME: '30-10', BUD_SUBTOPICDES: 'כבלים' });
const item = (n, description) => ({ n, description, qty: 1, unit: "יח'", known: [], built: null });

let phoneSeq = 0;
function openRequest(missing, company = 'test11') {
  phoneSeq += 1;
  const u = H.worker({ phone: `97259${String(5000000 + phoneSeq)}` });
  D.run("UPDATE pd_part_requests SET status = 'expired' WHERE status = 'open'");
  const id = Number(D.run("INSERT INTO pd_part_requests (user_id, company, header, items, missing, mode, status, created_at) VALUES (?, ?, ?, ?, ?, 'wait', 'open', ?)",
    u.id, company, JSON.stringify({ project: { code: 'PR1', des: 'אלעד 49 צפון' } }), JSON.stringify(missing.map((m) => ({ ...m, status: 'general' }))), JSON.stringify(missing), D.nowIso()).lastInsertRowid);
  return { u, id };
}

/** שעות העבודה — דרך השקע של הבוט */
function hours(t, open = true) {
  t.after(Ports.provide('waBot', { workHours: () => open }));
}

/** נקודת המשך קיימת לחברה — כדי שהסבב לא יתחיל ב"הפעלה ראשונה" (שמחפשת פעם אחת לפי תיאור) */
function marked(t, company = 'test11', value = 100) {
  const prev = D.getSetting(Parts._marks.MARKS, {});
  D.setSetting(Parts._marks.MARKS, { ...prev, [company]: value });
  Parts._marks.pausedUntil.clear();
  Parts._marks.searchedAt.clear();
  t.after(() => D.setSetting(Parts._marks.MARKS, prev));
}

test('סבב רגיל: קריאה אחת לחברה — בלי חיפוש בקטלוג לכל פריט, גם כשיש הרבה פריטים חסרים', async (t) => {
  H.at(t);
  hours(t);
  marked(t);
  let searched = 0;
  const newParts = H.Fakes.newParts(() => []);
  H.Fakes.priority(t, { newParts, searchParts: async () => { searched += 1; return []; }, findPartExact: async () => { searched += 1; return null; } });
  H.chat(t, H.worker());
  openRequest([item(1, 'כבל N2XY 5X10'), item(2, 'צינור קוברה 50'), item(3, 'ברגים 8 מ"מ'), item(4, 'דבק פלסטי')]);

  await Parts.tick();
  await Parts.tick();
  assert.equal(newParts.calls, 2, 'קריאה אחת לחברה בכל סבב');
  assert.equal(searched, 0, 'אין חיפוש בקטלוג לכל פריט');
});

test('מק"ט שנפתח — מזוהה מתוך החדשים בלבד, והעובד מקבל הודעה', async (t) => {
  H.at(t);
  hours(t);
  marked(t);
  let catalog = [];
  H.Fakes.priority(t, { newParts: H.Fakes.newParts(() => catalog), searchParts: async () => [], findPartExact: async () => null });
  const { wa } = H.chat(t, H.worker());
  const { id } = openRequest([item(1, 'כבל נחושת N2XY 5X10')]);

  await Parts.tick();
  catalog = [part('90-10-0051', 'כבל נחושת ירוק N2XY 5X10 Synergy'), part('70-20-0007', 'צינור קוברה 50')];
  wa.clear();
  assert.deepEqual(await Parts.tick(), { checked: 1, told: 1 });
  assert.equal(Parts._row(id).missing[0].built.code, '90-10-0051');
  assert.match(wa.texts().join('\n'), /\(90-10-0051\)/);
});

test('מחוץ לשעות העבודה — אין שום קריאה לפריוריטי', async (t) => {
  H.at(t);
  hours(t, false);
  marked(t);
  const newParts = H.Fakes.newParts(() => []);
  H.Fakes.priority(t, { newParts });
  openRequest([item(1, 'כבל N2XY 5X10')]);
  assert.deepEqual(await Parts.tick(), { checked: 0, told: 0 });
  assert.equal(newParts.calls, 0);
});

test('‎PART‎ סגור ל-API — עוברים לחיפוש לפי תיאור, ולכל היותר פעם בשעה לבקשה', async (t) => {
  H.at(t);
  hours(t);
  marked(t);
  let searched = 0;
  H.Fakes.priority(t, {
    newParts: async () => { throw Object.assign(new Error('There is no column named PART'), { status: 400, noPart: true }); },
    searchParts: async () => { searched += 1; return []; },
    findPartExact: async () => null
  });
  t.mock.method(console, 'error', () => {});
  openRequest([item(1, 'כבל N2XY 5X10')]);

  await Parts.tick();
  assert.equal(D.getSetting(Parts._marks.MARKS, {}).test11, 'search');
  await Parts.tick();                              // עכשיו במצב חיפוש — חיפוש אחד
  await Parts.tick();                              // אותה שעה — לא שוב
  assert.equal(searched, 1);
});

test('מכסת הטרנזקציות נגמרה — החברה מושהית, והסבבים הבאים לא פונים לפריוריטי', async (t) => {
  H.at(t);
  hours(t);
  marked(t);
  let calls = 0;
  H.Fakes.priority(t, { newParts: async () => { calls += 1; throw Object.assign(new Error('API read transactions limit exceeded'), { status: 400 }); } });
  t.mock.method(console, 'error', () => {});
  openRequest([item(1, 'כבל N2XY 5X10')]);

  await Parts.tick();
  await Parts.tick();
  await Parts.tick();
  assert.equal(calls, 1, 'אחרי הדחייה — מושהה');
  assert.equal(D.getSetting(Parts._marks.MARKS, {}).test11, 100, 'לא עובר למצב חיפוש בגלל מכסה');
});

test('הפעלה ראשונה לחברה: נקודת התחלה, וחיפוש אחד לפי תיאור (מה שנפתח לפני ההפעלה)', async (t) => {
  H.at(t);
  hours(t);
  const prev = D.getSetting(Parts._marks.MARKS, {});
  D.setSetting(Parts._marks.MARKS, {});
  Parts._marks.pausedUntil.clear();
  Parts._marks.searchedAt.clear();
  t.after(() => D.setSetting(Parts._marks.MARKS, prev));
  let searched = 0;
  const built = part('90-10-0051', 'כבל נחושת N2XY 5X10');
  H.Fakes.priority(t, {
    newParts: async (c, after) => { assert.equal(after, null); return { last: 777, parts: [] }; },
    findPartExact: async () => { searched += 1; return built; },
    searchParts: async () => []
  });
  H.chat(t, H.worker());
  const { id } = openRequest([item(1, 'כבל נחושת N2XY 5X10')]);
  await Parts.tick();
  assert.equal(D.getSetting(Parts._marks.MARKS, {}).test11, 777);
  assert.equal(searched, 1);
  assert.equal(Parts._row(id).missing[0].built.code, '90-10-0051');
});

test('‎rankParts‎ — דירוג טהור, כמו בחיפוש', () => {
  const list = [part('A', 'צינור קוברה 50'), part('B', 'כבל נחושת N2XY 5X10 Synergy'), part('C', 'ברגים')];
  const r = Priority.rankParts(list, 'כבל N2XY 5X10');
  assert.equal(r[0].p.PARTNAME, 'B');
  assert.equal(r[0].full, true);
  assert.equal(r.length, 1);
});
