'use strict';
/**
 * מסך התשלומים (10.12.26): שורה שמוצגת "שולם" (גם "שולם" לפי סכום שעוד לא אושר) — בלי הכפתורים העברה, המחאה
 * והוראת העברה. נשאר רק מה שכבר נפתח: הקישור לתשלום, והמכתב אם כבר נשלח לחתימה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', '..');
const js = fs.readFileSync(path.join(ROOT, 'public/priority/priority.js'), 'utf8');

// הפונקציה payGoCell מהמסך, עם זיופים למה שהיא משתמשת בו
const build = (r) => {
  const src = js.match(/const payGoCell = \(i\) => \{[\s\S]*?\n {4}\};/)?.[0];
  assert.ok(src, 'payGoCell לא נמצאה');
  const isPaid = (i) => r.view === 'paid' || (Boolean(i.paidAt) && !i.paySuggest);
  const payLink = (d) => `<a>${d.ivnum}</a>`;
  const letterBtn = () => '<button class="pay-letter-go">הוראת העברה</button>';
  const ui = () => '';
  return new Function('r', 'isPaid', 'payLink', 'letterBtn', 'ui', `${src}; return payGoCell;`)(r, isPaid, payLink, letterBtn, ui);
};

test('תשלומים: שורה שלא שולמה — העברה, המחאה והוראת העברה', () => {
  const html = build({ view: 'pending', toPayment: {} })({ ref: 'A' });
  assert.match(html, /pay-pay-go" data-kind="bt"/);
  assert.match(html, /pay-pay-go" data-kind="ch"/);
  assert.match(html, /pay-letter-go/);
});

test('תשלומים: "שולם" לפי סכום (עוד בלי חשבונית ספק) — בלי כפתורי תשלום', () => {
  const html = build({ view: 'pending', toPayment: {} })({ ref: 'A', paidAt: '2026-10-19', paidHow: 'guess' });
  assert.equal(html, '');
});

test('תשלומים: "הצעה: שולם?" (עוד לא שולם) — הכפתורים נשארים', () => {
  const html = build({ view: 'pending', toPayment: {} })({ ref: 'A', paidAt: '2026-10-19', paidHow: 'guess', paySuggest: true });
  assert.match(html, /pay-pay-go/);
});

test('תשלומים: שולם, עם תשלום שנפתח מהלוח — רק הקישור', () => {
  const html = build({ view: 'paid', toPayment: { made: { A: { kind: 'bt', ivnum: 'BT1' } } } })({ ref: 'A', paidAt: '2026-10-19' });
  assert.equal(html, '<a>BT1</a>');
});

test('תשלומים: שולם, והוראת העברה כבר נשלחה לחתימה — המכתב נשאר (להוריד את החתום)', () => {
  const html = build({ view: 'paid', toPayment: { letters: { A: 'approved' } } })({ ref: 'A', paidAt: '2026-10-19' });
  assert.doesNotMatch(html, /pay-pay-go/);
  assert.match(html, /pay-letter-go/);
});
