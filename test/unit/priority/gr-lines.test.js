'use strict';
/**
 * 📦 אינדקס שורות הקבלות (‎gr-lines.js‎, שלב 3 בתוכנית המאוחדת): במסד, ורק קבלות חדשות נקראות; הקידוד הכללי מאותן שורות;
 * תקלה — הקריאה הישנה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const GrLines = require('../../../server/priority/gr-lines');

boot();
const line = (PARTNAME, PDES, ch = '20', tp = '20-10') => ({ PARTNAME, PDES, BUD_SUBCHAPTERNAME: ch, BUD_SUBCHAPTERDES: 'שלד', BUD_SUBTOPICNAME: tp, BUD_SUBTOPICDES: 'בטון' });
const H = 3600000;

test('פעם ראשונה — 300 האחרונות; אחר כך, כשישן — רק קבלות חדשות (‎DOC‎ אחרי האחרונה); בתוך 12 שעות — בלי קריאה', async (t) => {
  D.run("DELETE FROM settings WHERE key = 'gr_lines:a'");
  const calls = [];
  let fresh = [{ DOC: 10, DOCNO: 'GR10', lines: [line('C-30', 'בטון ב-30')] }, { DOC: 9, DOCNO: 'GR9', lines: [line('000', 'כללי', '101', '98-10')] }];
  Fakes.priority(t, { receiptLines: async (c, opts) => { calls.push(opts); return fresh; } });
  const t0 = Date.parse('2026-12-01T08:00:00Z');
  await GrLines.docsOf('a', { now: t0 });
  assert.deepEqual(calls, [{ top: 300 }]);
  await GrLines.docsOf('a', { now: t0 + 6 * H });
  assert.equal(calls.length, 1, 'בתוך 12 שעות — מהמסד');
  fresh = [{ DOC: 11, DOCNO: 'GR11', lines: [line('M-1', 'שק מלט')] }];
  const docs = await GrLines.docsOf('a', { now: t0 + 13 * H });
  assert.deepEqual(calls[1], { afterDoc: 10 });
  assert.deepEqual(docs.map((d) => d.DOCNO), ['GR11', 'GR10', 'GR9'], 'החדשה נוספה, הישנות נשארו');
  assert.equal(D.getSetting('gr_lines:a', null).last, 11);
});

test('השורות עם מק"ט (בלי 000), והקידוד הכללי מאותן שורות — בלי קריאה נוספת', async (t) => {
  const fake = Fakes.priority(t, {});
  D.setSetting('gr_lines:b', { at: new Date().toISOString(), last: 5, proj: true, docs: [
    { DOC: 5, DOCNO: 'GR5', lines: [line('000', 'כללי', '101', '98-10'), line('C-30', 'בטון')] },
    { DOC: 4, DOCNO: 'GR4', lines: [line('000', 'כללי', '101', '98-10'), line('000', 'אחר', '30', '30-10')] }
  ] });
  assert.deepEqual((await GrLines.recent('b')).map((l) => l.PARTNAME), ['C-30']);
  assert.deepEqual(await GrLines.generalCoding('b'), { chapter: '101', chapterDes: 'שלד', topic: '98-10', topicDes: 'בטון' });
  assert.deepEqual(fake.writes, []);
});

test('תקלה בקריאה החדשה — הקריאה הישנה, כדי שקבלת הסחורה לא תיפגע', async (t) => {
  D.run("DELETE FROM settings WHERE key = 'gr_lines:c'");
  Fakes.priority(t, {
    receiptLines: async () => { throw new Error('תקלה'); },
    recentLines: async () => [line('OLD', 'ישן')],
    generalCoding: async () => ({ chapter: '101', topic: '98-10' })
  });
  t.mock.method(console, 'error', () => {});
  assert.deepEqual((await GrLines.recent('c')).map((l) => l.PARTNAME), ['OLD']);
  assert.deepEqual(await GrLines.generalCoding('c'), { chapter: '101', topic: '98-10' });
});

test('📍 תתי הפרקים של פרויקט — מהשורות של הקבלות שלו, הנפוץ קודם; אינדקס ישן בלי הפרויקט — נקרא פעם אחת מחדש', async (t) => {
  D.setSetting('gr_lines:d', { at: new Date().toISOString(), last: 3, docs: [{ DOC: 3, DOCNO: 'GR3', lines: [line('C-30', 'בטון')] }] });
  const calls = [];
  Fakes.priority(t, { receiptLines: async (c, opts) => { calls.push(opts); return [
    { DOC: 7, DOCNO: 'GR7', PROJDOCNO: 'PR1', lines: [line('C-30', 'בטון', 'P1'), line('M-1', 'מלט', 'P1'), line('000', 'הובלה', '101', '98-10')] },
    { DOC: 6, DOCNO: 'GR6', PROJDOCNO: 'PR1', lines: [line('C-30', 'בטון', 'S0')] },
    { DOC: 5, DOCNO: 'GR5', PROJDOCNO: 'PR9', lines: [line('X-1', 'צנרת', '200', '200-07')] }
  ]; } });
  assert.deepEqual(await GrLines.projectChapters('d', 'PR1'), [
    { chapter: 'P1', chapterDes: 'שלד', n: 2 }, { chapter: '101', chapterDes: 'שלד', n: 1 }, { chapter: 'S0', chapterDes: 'שלד', n: 1 }]);
  assert.deepEqual(calls, [{ top: 300 }], 'האינדקס הישן (בלי פרויקט) — נקרא מחדש, פעם אחת');
  assert.deepEqual((await GrLines.projectChapters('d', 'PR9')).map((x) => x.chapter), ['200']);
  assert.deepEqual(await GrLines.projectChapters('d', 'PR5'), [], 'בלי קבלות — ריק');
  assert.equal(calls.length, 1);
});
