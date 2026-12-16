'use strict';
/**
 * 🔽 סינון עמודות בכל הטבלאות (‎public/priority/col-filter.js‎, 15.12.26): הערך של תא, חיפוש חופשי, הורדת ערכים מהרשימה,
 * והרשימה עצמה. ובדף: הקובץ נטען, ויש לו עיצוב.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const CF = require('../../../public/priority/col-filter');

test('הערך של תא — השורה הראשונה שלו; תא ריק — "(ריק)"', () => {
  assert.equal(CF.valueOf('  קידוחי מאג\'ד  \nאסמכתא 7'), 'קידוחי מאג\'ד');
  assert.equal(CF.valueOf('\n\n'), CF.EMPTY);
  assert.equal(CF.valueOf(undefined), CF.EMPTY);
});

test('סינון: חיפוש חופשי בכל התא (גם בשורות הקטנות) · ערכים שהורדו · שניהם יחד', () => {
  const cell = 'בחשבונית · לא שולם\nGI26000322';
  assert.equal(CF.match(cell, null), true);
  assert.equal(CF.match(cell, { q: 'gi2600', out: [] }), true, 'בלי תלות באותיות גדולות');
  assert.equal(CF.match(cell, { q: 'שולם 20', out: [] }), false);
  assert.equal(CF.match(cell, { q: '', out: ['בחשבונית · לא שולם'] }), false);
  assert.equal(CF.match('ממתין לתשלום', { q: '', out: ['בחשבונית · לא שולם'] }), true);
  assert.equal(CF.match('', { q: '', out: [CF.EMPTY] }), false, 'אפשר להוריד את הריקים');
  assert.equal(CF.active({ q: '  ', out: [] }), false);
  assert.equal(CF.active({ q: '', out: ['x'] }), true);
});

test('הרשימה: כל ערך פעם אחת עם הכמות, לפי הא"ב ומספרים לפי הגודל, ריק בסוף', () => {
  assert.deepEqual(CF.distinct(['ב', 'א', '', 'ב', 'פרויקט 10', 'פרויקט 9']).map((v) => [v.value, v.count]),
    [['א', 1], ['ב', 2], ['פרויקט 9', 1], ['פרויקט 10', 1], [CF.EMPTY, 1]]);
});

test('בדף: נטען אחרי priority.js, לכל table.t, ועם עיצוב (כפתור, חלונית, שורה מוסתרת)', () => {
  const dir = path.join(__dirname, '../../../public/priority');
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  assert.ok(html.indexOf('/priority/col-filter.js') > html.indexOf('/priority/priority.js'));
  const js = fs.readFileSync(path.join(dir, 'col-filter.js'), 'utf8');
  assert.match(js, /querySelectorAll\('table\.t'\)/);
  assert.match(js, /new MutationObserver/, 'גם טבלה שנבנתה מחדש אחרי רענון');
  const css = fs.readFileSync(path.join(dir, 'priority.css'), 'utf8');
  for (const c of ['.cf-hide', '.cf-btn', '.cf-pop']) assert.ok(css.includes(c), c);
});

test('מיון (16.12.26): מספרים לפי הגודל, תאריכים לפי הזמן, טקסט לפי הא"ב, ריק תמיד בסוף', () => {
  const sort = (xs, dir) => [...xs].sort((a, b) => CF.compare(a, b, dir));
  assert.deepEqual(sort(['₪1,200.00', '₪95.50', '', '₪10,000.00\nהיתרה'], 'asc'), ['₪95.50', '₪1,200.00', '₪10,000.00\nהיתרה', '']);
  assert.deepEqual(sort(['₪1,200.00', '₪95.50', '', '₪10,000.00'], 'desc'), ['₪10,000.00', '₪1,200.00', '₪95.50', '']);
  assert.deepEqual(sort(['15.01.27', '15.12.26', '01.02.26'], 'asc'), ['01.02.26', '15.12.26', '15.01.27']);
  assert.deepEqual(sort(['ב', 'פרויקט 10', 'א', 'פרויקט 9'], 'asc'), ['א', 'ב', 'פרויקט 9', 'פרויקט 10']);
  assert.deepEqual(CF.sortKey('15.12.26 נקלט'), { n: 20261215 });
  assert.equal(CF.sortKey(''), null);
});

test('מיון בלחיצה על הכותרת: עולה ← יורד ← בלי; עמודה אחרת — מתחילה בעולה', () => {
  assert.deepEqual(CF.nextSort(undefined, 2), { col: 2, dir: 'asc' });
  assert.deepEqual(CF.nextSort({ col: 2, dir: 'asc' }, 2), { col: 2, dir: 'desc' });
  assert.equal(CF.nextSort({ col: 2, dir: 'desc' }, 2), null);
  assert.deepEqual(CF.nextSort({ col: 2, dir: 'desc' }, 5), { col: 5, dir: 'asc' });
});

test('מיון בדף: לחיצה על הכותרת (גם במקלדת), בלי כפתורי מיון בחלונית, והסדר משתנה רק כשצריך', () => {
  const js = fs.readFileSync(path.join(__dirname, '../../../public/priority/col-filter.js'), 'utf8');
  assert.match(js, /closest\('th\.cf-sortable'\)/);
  assert.match(js, /e\.key !== 'Enter'/);
  assert.ok(!js.includes('cf-sort"'), 'כפתורי המיון עדיין בחלונית');
  assert.match(js, /if \(next\.some\(\(r, i\) => r !== rows\[i\]\)\) tb\.append/);
  assert.match(js, /aria-sort/);
});

test('כותרות קבועות (16.12.26): שורת הכותרות נצמדת מתחת לפס העליון בכל הטבלאות; טבלה רחבה — בתוך המסגרת שלה', () => {
  const js = fs.readFileSync(path.join(__dirname, '../../../public/priority/col-filter.js'), 'utf8');
  assert.match(js, /head\.classList\.add\('cf-head'\)/);
  assert.match(js, /setProperty\('--top-h'/);
  assert.match(js, /classList\.toggle\('cf-fit', !wide\)/);
  const css = fs.readFileSync(path.join(__dirname, '../../../public/priority/priority.css'), 'utf8');
  assert.match(css, /table\.t tr\.cf-head > th \{ position: sticky; top: var\(--top-h, 0px\)/);
  assert.match(css, /\.scroll\.cf-box:not\(\.cf-fit\) \{ overflow: auto; max-height:/);
  // מסגרת עם overflow: hidden מבטלת את ההצמדה — clip במקומו
  assert.match(css, /\.appr \{[^}]*overflow: clip;/);
});
