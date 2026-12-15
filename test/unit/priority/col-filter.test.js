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
