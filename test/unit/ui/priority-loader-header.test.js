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

test('פריטים למחירון — כרטיס הזמנה, סינון וסריקה לאחור מעוצבים', () => {
  // כרטיס: אריח סמל, מספר ההזמנה כתג, פרטים כצ'יפים, מחיר עם מטבע, תחתית נפרדת
  for (const cls of ['class="pl-head"', 'class="pl-tile"', 'class="pl-meta"', 'class="pl-money"', 'class="pl-cur"', 'class="pl-foot"', 'class="pl-hint"']) assert.ok(js.includes(cls), cls);
  // הסינון והסריקה — שדות עם תווית מעל, מצב הסריקה כגלולה עם נקודה
  assert.match(js, /class="pl-filters" role="search"/);
  assert.match(js, /<span class="fld-in date"><input type="date" id="plf-from"/);
  assert.match(js, /<span class="fld-in date"><input type="date" id="pl-since"/);
  assert.match(js, /class="pl-bf \$\{!bf\.ran \? 'idle'/);
  // מה שהקוד של המסך קורא — לא השתנה
  for (const id of ['id="plf-n"', 'id="plf-sup"', 'id="plf-mine"', 'id="pl-bf-line"', 'class="pl-n cnt num"', 'class="pl-list"', 'pl-pick', 'pl-price']) assert.ok(js.includes(id), id);
  for (const sel of ['.pl-offer .pl-pick:checked::after', '.pl-money:focus-within', '.pl-bf.run i', '.fld-in select']) assert.ok(css.includes(sel), sel);
});

test('הגדרות — לשונית אחת, וכרטסת קבועה מימין שפותחת את החלק', () => {
  // בסרגל העליון — רק "הגדרות"; הרשאות, סוגי אישורים ופרויקטים בתוכה
  assert.doesNotMatch(js, /tabs\.push\([^)]*'\/priority\/access'/);
  assert.match(js, /const SETTINGS_ROUTES = new Set\(\['settings', 'access', 'approvals', 'projects'\]\)/);
  const nav = js.slice(js.indexOf('const SETTINGS_NAV'), js.indexOf('const pane = '));
  const keys = [...nav.matchAll(/\['([a-z/-]+)', '/g)].map((m) => m[1]);
  for (const k of ['/access', '/approvals', '/projects']) assert.ok(keys.includes(k), k);
  // כל חלק בכרטסת קיים במסך ההגדרות (data-set), ולהפך
  const sets = new Set([...js.matchAll(/data-set="([a-z-]+)"/g)].map((m) => m[1]));
  const local = keys.filter((k) => !k.startsWith('/'));
  assert.deepEqual([...sets].sort(), [...local].sort());
  // ארבעת המסכים נכתבים לתוך המסגרת
  assert.equal((js.match(/pane\(\)\.innerHTML = /g) ?? []).length >= 4, true);
  for (const sel of ['.set-rail { position: sticky;', '.set-item[aria-current="page"]', '.set-body [data-set][hidden]']) assert.ok(css.includes(sel), sel);
});

test('parts.html (קישור הרכש) — גם בו "טוען" גרפי', () => {
  const parts = fs.readFileSync(path.join(PUB, '..', 'parts.html'), 'utf8');
  assert.doesNotMatch(parts, /<p id="head" class="muted">טוען…<\/p>/);
  assert.match(parts, /<div id="head"[^>]*><div class="loader"[\s\S]*class="loader-ring"/);
  assert.ok(parts.includes('@keyframes ld-spin'));
  assert.ok(parts.includes('prefers-reduced-motion: reduce) { .loader-ring'));
});
