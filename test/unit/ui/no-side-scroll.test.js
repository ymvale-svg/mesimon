'use strict';
/**
 * ↔️ (16.12.26) "אני לא רוצה לראות שום מסך שצריך לגלול אותו שמאלה וימינה":
 * טקסט בטבלאות יורד שורה (הכלל של ‎.pay-t‎ הפסיד לכלל הכללי ‎table.t td { nowrap }‎ והטבלה נשפכה לרוחב),
 * לוח התשלומים — כרטיסים עד 1080 פיקסלים, הלשוניות נשברות לשורה, ומטריצת ההרשאות בלי רוחב מינימלי.
 * ובאריחים של "ממתין לתשלום" — "כל המועדים", לא "הכל" (התבלבל עם הלשונית "הכל").
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const PUB = path.join(__dirname, '..', '..', '..', 'public');
const css = fs.readFileSync(path.join(PUB, 'priority', 'priority.css'), 'utf8');
const js = fs.readFileSync(path.join(PUB, 'priority', 'priority.js'), 'utf8');

test('טבלאות בפריוריטי: התוכן יורד שורה', () => {
  assert.match(css, /table\.t th, table\.t td \{[^}]*white-space: normal;/);
  assert.doesNotMatch(css, /table\.t th, table\.t td \{[^}]*white-space: nowrap/);
});

test('לוח התשלומים: כרטיסים עד 1080, עמודות ממורכזות רק מעל', () => {
  assert.match(css, /@media \(max-width: 1080px\) \{\s*\/\* הטבלה הופכת לכרטיסים/);
  assert.match(css, /@media \(min-width: 1081px\) \{\s*table\.t\.pay-t th/);
});

test('לשוניות הסינון נשברות לשורה, מטריצת ההרשאות בלי רוחב מינימלי', () => {
  assert.match(css, /^\.seg \{[^}]*flex-wrap: wrap;/m);
  assert.doesNotMatch(css, /^\.seg \{[^}]*overflow-x/m);
  assert.doesNotMatch(css, /\.mtx \{[^}]*min-width: \d/);
});

test('פסי לשוניות בפריוריטי לא נגללים לרוחב (התפריט, ההגדרות בטלפון, האישורים)', () => {
  assert.deepEqual(css.match(/^.*overflow-x: auto.*$/gm), ['.scroll { overflow-x: auto; }'], 'רק רשת ביטחון לטבלה — כל פס אחר עובר שורה');
  assert.match(css, /\.set-rail \{[^}]*flex-wrap: wrap;/);
  assert.match(css, /\.appr \.seg \{[^}]*flex-wrap: wrap;/);
});

test('האריח "כל המועדים" (לא "הכל") עם הסבר בריחוף', () => {
  assert.match(js, /kpiBody\('', 'mute', 'כל המועדים'\)/);
  assert.match(js, /data-b="" aria-pressed="[^"]*" title="כל מה שממתין לתשלום/);
});
