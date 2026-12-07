'use strict';
/**
 * ⏳ משימון הראשי (06.12.26): "טוען" — בכל מקום אותו אלמנט גרפי כמו במשימון פריוריטי (Loader של Kokonut UI ב-21st.dev).
 * ‎UI.spinner()‎ — טבעת עם הכיתוב "טוען…"; ‎.spinner-sm‎ — הטבעת בקטן בתוך שורה; ושורת "טוען …" לא נשארת טקסט בלבד.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUB = path.join(__dirname, '..', '..', '..', 'public');
const read = (f) => fs.readFileSync(path.join(PUB, f), 'utf8');
const css = read('css/styles.css');

test('UI.spinner — טבעת מסתובבת עם "טוען…"', () => {
  const ui = read('js/ui.js');
  assert.match(ui, /const spinner = \(text = 'טוען…'\) => el\('div\.loader', \{ role: 'status'/);
  assert.match(ui, /const loaderRing = \(\) => el\('span\.loader-ring'/);
  for (const sel of ['.loader-ring i:nth-child(4)', '@keyframes ld-spin', '.loader-t']) assert.ok(css.includes(sel), sel);
  assert.doesNotMatch(css, /^\.spinner \{/m, 'העיגול הישן הוסר');
  assert.match(css, /^\.spinner-sm \{[^}]*conic-gradient/m, 'הקטן — גם הוא טבעת');
});

test('אין שורת "טוען…" בלי האלמנט הגרפי', () => {
  const files = ['js/app.js', 'js/ui.js', 'js/spotlight.js', ...fs.readdirSync(path.join(PUB, 'js', 'views')).map((f) => `js/views/${f}`)];
  for (const f of files) {
    for (const line of read(f).split('\n').filter((l) => !/loaderRing|spinner-sm/.test(l))) {
      const m = line.match(/\{ text: '(טוען[^']*)' \}/);
      if (m) assert.fail(`${f}: "${m[1]}" — טקסט בלי טבעת`);
    }
    assert.doesNotMatch(read(f), /el\('div\.spinner'\)/, f);
  }
  // הסיור (spotlight) מחכה שהמסך יסיים לטעון — לפי האלמנט החדש
  assert.match(read('js/spotlight.js'), /document\.querySelector\('\.loader'\)/);
});
