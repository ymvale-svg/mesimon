'use strict';
/**
 * 🎨 משימון פריוריטי (06.12.26, לפי רכיבים מ-21st.dev): "טוען…" — טבעת מסתובבת ולא שורת טקסט;
 * בכותרת — גלולת משתמש וכפתור חזרה למשימון במקום "שם · קישור"; ובמסך הפרויקטים — לשוניות עם מונה,
 * חברות לפי כמות הפרויקטים, וחברות בלי פרויקטים מוסתרות מאחורי "+ N בלי פרויקטים".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUB = path.join(__dirname, '..', '..', '..', 'public', 'priority');
const js = fs.readFileSync(path.join(PUB, 'priority.js'), 'utf8');
const css = fs.readFileSync(path.join(PUB, 'priority.css'), 'utf8');
const html = fs.readFileSync(path.join(PUB, 'index.html'), 'utf8');

test('"טוען…" — אלמנט גרפי בכל מקום', () => {
  assert.doesNotMatch(js, /<p class="muted[^"]*">טוען…<\/p>/);
  assert.doesNotMatch(html, /<p class="muted[^"]*">טוען…<\/p>/);
  assert.match(html, /class="loader"[\s\S]*class="loader-ring"/);
  assert.match(js, /const loading = /);
  for (const sel of ['.loader-ring i:nth-child(4)', '@keyframes ld-spin', '.loader.sm']) assert.ok(css.includes(sel), sel);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.loader-ring/);
});

test('הכותרת — גלולת משתמש וכפתור חזרה למשימון', () => {
  assert.doesNotMatch(js, /· <a href="\/" class="back-link">משימון<\/a>/);
  assert.match(js, /userChip\(me\.name\)/);
  assert.match(js, /class="back-btn"/);
  const initials = eval(js.match(/const initials = (.*);/)[1]);
  assert.equal(initials('ישראל וייל'), 'יו');
  assert.equal(initials('  דנה  '), 'ד');
  assert.equal(initials(null), '');
});

test('סינון הפרויקטים — לשוניות, חברות לפי כמות, ריקות מוסתרות', () => {
  assert.match(js, /class="pf-tabs"/);
  assert.match(js, /\.sort\(\(a, b\) => b\.n - a\.n/);
  assert.match(js, /data-pmore="1">\+ \$\{empty\.length\} בלי פרויקטים/);
  for (const sel of ['.pf-tab[aria-pressed="true"]', '.pf-chip[aria-pressed="true"]', '.pf-search', '.pf-more']) assert.ok(css.includes(sel), sel);
});
