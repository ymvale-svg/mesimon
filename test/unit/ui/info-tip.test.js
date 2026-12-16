'use strict';
/**
 * ⓘ הסבר באייקון (‎public/priority/info-tip.js‎, 16.12.26 — "בכל המקומות שיש הסבר נוסף — ⓘ במקום מלל ארוך").
 * פסקת הסבר מוחלפת ב-ⓘ; אזהרה, שורת סטטוס קצרה, טקסט עם כפתור / קישור ו-‎data-keep‎ — נשארים גלויים.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const IT = require('../../../public/priority/info-tip');

const ROOT = path.join(__dirname, '..', '..', '..');
const js = fs.readFileSync(path.join(ROOT, 'public/priority/priority.js'), 'utf8');
const long = 'כל תשלום שיצא ועדיין אין עליו חשבונית ספק — מהלוח, וגם הוראות קבע, העברות והמחאות בלי מסמך.';

test('הסבר ארוך — ⓘ; קצר (סטטוס) — נשאר; data-info — תמיד ⓘ', () => {
  assert.equal(IT.collapsible({ text: long }), true);
  assert.equal(IT.collapsible({ text: 'כולל מע״מ. עודכן 17:51.' }), false);
  assert.equal(IT.collapsible({ text: 'קצר', optIn: true }), true);
  assert.equal(IT.collapsible({ text: '   ', optIn: true }), false);
});

test('נשארים גלויים: אזהרה, טקסט עם כפתור / קישור / אייקון, data-keep', () => {
  assert.equal(IT.collapsible({ text: long, warn: true }), false);
  assert.equal(IT.collapsible({ text: long, live: true }), false);
  assert.equal(IT.collapsible({ text: long, keep: true, optIn: true }), false);
});

test('המסכים: הפתיח, התיאור של חלונית והערות — אוטומטית; אזהרות שנראות כהערה — data-keep', () => {
  for (const sel of ['.chain-h p.muted', '.panel-h > p', 'p.hint', '[data-info]']) assert.ok(IT.AUTO.includes(sel), sel);
  assert.match(js, /<p class="hint" data-keep>מוגדר היום:/);
  assert.match(js, /<p class="hint" data-keep>\$\{v\.noSigner\.length\}/);
  const html = fs.readFileSync(path.join(ROOT, 'public/priority/index.html'), 'utf8');
  assert.ok(html.includes('<script src="/priority/info-tip.js"></script>'));
});
