'use strict';
/** 📑 רשימות פרויקט מאקסל (‎server/priority/project-lists.js‎, 10.12.26) — קריאת הקובץ, בדיקה מול פריוריטי, תבנית */
const test = require('node:test');
const assert = require('node:assert/strict');
const L = require('../../../server/priority/project-lists');
const Xlsx = require('../../../server/core/xlsx-write');
const Sheet = require('../../../server/core/spreadsheet');

const CODING = [
  { chapter: '01', chapterDes: 'עבודות עפר', topics: [{ topic: '01-20', topicDes: 'מצעים' }] },
  { chapter: 'S0', chapterDes: 'מבנה A', topics: [] },
  { chapter: '20', chapterDes: 'שלד', topics: [{ topic: '20-10', topicDes: 'בטון' }, { topic: '20-30', topicDes: 'תבניות' }] }
];

test('קורא את שתי הלשוניות לפי השם, בכל סדר', () => {
  const buf = Xlsx.buildBook([
    { name: 'משאבים', rows: [['קוד משאב', 'תיאור'], ['20-10', 'בטון'], ['20-30', '']] },
    { name: 'הסבר', rows: [['לא רלוונטי']] },
    { name: 'תתי פרקים', rows: [['קוד', 'תיאור'], ['S0', 'מבנה A'], ['1', '']] }
  ]);
  assert.deepEqual(Sheet.parseXlsxSheets(buf).map((s) => s.name), ['משאבים', 'הסבר', 'תתי פרקים']);
  const r = L.parse(buf, { coding: CODING });
  assert.deepEqual(r.chapters, [{ chapter: 'S0', chapterDes: 'מבנה A' }, { chapter: '01', chapterDes: 'עבודות עפר' }], '"1" ← "01", תיאור מהרשימה');
  assert.deepEqual(r.resources, [{ topic: '20-10', topicDes: 'בטון' }, { topic: '20-30', topicDes: 'תבניות' }]);
  assert.deepEqual(r.warnings, []);
});

test('קוד שלא בפריוריטי — נשמר עם אזהרה; שורה בלי קוד — לפי התיאור; כפילות — פעם אחת', () => {
  const buf = Xlsx.buildBook([
    { name: 'תתי פרקים', rows: [['קוד', 'תיאור'], ['X9', 'חדש'], ['', 'שלד'], ['20', 'שלד'], ['', 'אין כזה']] },
    { name: 'משאבים', rows: [['קוד', 'תיאור']] }
  ]);
  const r = L.parse(buf, { coding: CODING });
  assert.deepEqual(r.chapters.map((c) => c.chapter), ['X9', '20']);
  assert.equal(r.resources.length, 0, 'לשונית ריקה — אין רשימה');
  assert.equal(r.warnings.length, 2);
  assert.match(r.warnings[0], /X9 חדש — לא נמצא בפריוריטי/);
  assert.match(r.warnings[1], /"אין כזה" — לא נמצא קוד/);
});

test('בלי כותרת — A הקוד ו-B התיאור; אין הלשוניות — שגיאה ברורה; קובץ שאינו xlsx — שגיאה', () => {
  assert.deepEqual(L.rowsOf([['20-10', 'בטון']]), [{ code: '20-10', des: 'בטון' }]);
  assert.deepEqual(L.rowsOf([['תיאור', 'קוד'], ['בטון', '20-10']]), [{ code: '20-10', des: 'בטון' }]);
  assert.throws(() => L.parse(Xlsx.buildBook([{ name: 'גיליון1', rows: [['a']] }])), /תתי פרקים.*משאבים/);
  assert.throws(() => L.parse(Buffer.from('not a file')), L.ListError);
});
