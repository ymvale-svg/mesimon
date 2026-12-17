'use strict';
/**
 * להזיז תשלום לחודש (16.12.26): "להזיז ל-15.12 שכבר עבר" — לא. תמיד 8 חודשים מה-15 הקרוב;
 * אחרי ה-15 של החודש — מה-15 של החודש הבא.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const js = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'public/priority/priority.js'), 'utf8');
const line = (name) => js.split('\n').find((l) => l.trim().startsWith(`const ${name} = `)).trim();
// eslint-disable-next-line no-new-func
const move15s = new Function(`${line('run15')}\n${js.slice(js.indexOf('const move15s = '), js.indexOf('};', js.indexOf('const move15s = ')) + 2)}\nreturn move15s;`)();

test('הזזת תשלום: אחרי ה-15 — מה-15 הבא, 8 חודשים (16.12.26 ← 15.01.27 עד 15.08.27)', () => {
  const m = move15s(new Date(2026, 11, 16));
  assert.equal(m.length, 8);
  assert.equal(m[0], '2027-01-15');
  assert.equal(m[7], '2027-08-15');
});

test('הזזת תשלום: עד ה-15 (כולל) — ה-15 של החודש הזה ראשון', () => {
  assert.deepEqual(move15s(new Date(2026, 11, 15)).slice(0, 2), ['2026-12-15', '2027-01-15']);
  assert.equal(move15s(new Date(2026, 11, 1))[7], '2027-07-15');
});

test('הזזת תשלום: החלונית לוקחת את החודשים מ-move15s, לא מה-15 הקודם', () => {
  const open = js.slice(js.indexOf('const openMove'), js.indexOf('const openLink'));
  assert.match(open, /const months = move15s\(\)(\.filter\(|;)/);
  assert.ok(!/run15\([^)]*-1\)/.test(open), 'עדיין מציע את ה-15 הקודם');
});
