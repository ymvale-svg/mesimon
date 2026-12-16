'use strict';
/**
 * סגירת חשבוניות (16.12.26 — "שהכל יופיע בתוך מסך אחד, בלי להזיז את הטבלה ימינה ושמאלה"):
 * - אייקונים במקום כיתובים: "רק לשייך" — כפתור אייקון של קישור; חשבונית במייל — אייקון חשבונית גדול והמספר;
 *   הסוג — הו"ק (הוראת קבע) / העברה / המחאה עם אייקון; התזכורת לספק — כפתור אייקון.
 * - הטבלה יורדת שורה ולא נגללת לרוחב (‎table.t.pay-t td‎ גובר על ‎table.t td { nowrap }‎).
 * - גלילה למטה לא מביאה לדף ריק: תווית נסתרת (‎.sr-only‎) בתוך ‎.scroll‎ נשארת בתוך המסגרת.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..', '..');
const js = fs.readFileSync(path.join(ROOT, 'public/priority/priority.js'), 'utf8');
const css = fs.readFileSync(path.join(ROOT, 'public/priority/priority.css'), 'utf8');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const ui = (k) => `[${k}]`;
const dm = (d) => d || '';
const grab = (re, name) => { const m = js.match(re)?.[0]; assert.ok(m, `${name} לא נמצאה`); return m; };

const unbilledCell = new Function('esc', 'ui', `${grab(/const unbilledCell = \(i\) => .*;/, 'unbilledCell')} return unbilledCell;`)(esc, ui);
const mailCell = new Function('esc', 'ui', `${grab(/const mailCell = \(i\) => \(i\.mailInvoice[\s\S]*?: '<span class="muted small">—<\/span>'\);/, 'mailCell')} return mailCell;`)(esc, ui);
const nagCell = new Function('esc', 'ui', 'dm', `${grab(/const nagCell = \(i\) => \{[\s\S]*?\n {4}\};/, 'nagCell')} return nagCell;`)(esc, ui, dm);
const kinds = new Function('esc', 'ui', `${grab(/const PAY_KIND = [\s\S]*?const kindPill = .*;/, 'kindPill')} return kindPill;`)(esc, ui);

test('"רק לשייך" — כפתור אייקון של קישור (בלי כיתוב), ההסבר בריחוף; החשבונית הקיימת — אייקון ומספר', () => {
  const html = unbilledCell({ ref: 'R1', existing: [{ ivnum: 'GI26000171' }] });
  assert.match(html, /<button type="button" class="pay-ico pay-link-ex" data-ref="R1" data-iv="GI26000171" title="רק לשייך[^"]*" aria-label="רק לשייך ל-GI26000171">\[link\]<\/button>/);
  assert.doesNotMatch(html, /<span>רק לשייך<\/span>/);
  assert.match(html, /\[invoice\]<span class="ltr-inline">GI26000171<\/span>/);
});

test('חשבונית במייל — כפתור אחד: אייקון חשבונית גדול והמספר (בלי "יש חשבונית — סוגרת")', () => {
  const html = mailCell({ mailInvoice: { id: 7, number: '01/54189' } });
  assert.match(html, /class="pay-mail-go pay-mail-big" data-mail="7"/);
  assert.match(html, /\[invoice\]<span class="ltr-inline">01\/54189<\/span><\/button>$/);
  assert.doesNotMatch(html, /סוגרת<\/span>/);
  assert.equal(mailCell({}), '<span class="muted small">—</span>');
});

test('הסוג: הוראת קבע ← הו"ק, העברה, המחאה — עם אייקון; "בלי חשבונית" בריחוף', () => {
  assert.match(kinds({ payKind: 'ST' }), /title="הוראת קבע בלי חשבונית">\[standing\]<span>הו״ק<\/span>/);
  assert.match(kinds({ payKind: 'BT' }), /\[transfer\]<span>העברה<\/span>/);
  assert.match(kinds({ payKind: 'CH' }), /\[cheque\]<span>המחאה<\/span>/);
  assert.ok(/standing: '<path/.test(js), 'אייקון הוראת הקבע מוגדר ב-UI');
});

test('תזכורת לספק — כפתור אייקון (מייל / הוספת מייל), בלי כיתוב', () => {
  const send = nagCell({ supplier: { name: 'ספק' }, nag: { on: true, key: 'k', count: 0, next: '20.12.26' } });
  assert.match(send, /class="pay-ico pay-nag" data-key="k" data-a="send"[^>]*>\[mail\]<\/button>/);
  assert.doesNotMatch(send, /<span>לשלוח תזכורת<\/span>/);
  const missing = nagCell({ supplier: { name: 'ספק' }, nag: { on: true, key: 'k', missing: true } });
  assert.match(missing, /class="pay-ico pay-nag-mail"[^>]*>\[plus\]<\/button>/);
});

test('CSS: הטבלה יורדת שורה (גובר על nowrap), ו-.sr-only לא בורח מהמסגרת הגוללת', () => {
  assert.match(css, /table\.t\.pay-t td \{[^}]*white-space: normal/);
  assert.match(css, /\.scroll, \.sticky-wrap \{ position: relative; \}/);
  assert.match(css, /@media \(max-width: 1279px\) \{\s*\.pay-close-wrap/, 'האינבויס בצד מ-1280 פיקסלים');
});

// 📏 (16.12.26) החלק העליון קצר: הסיכום בשורה אחת; שם קצר לחברה; הפרויקט מתחת לספק (בלי עמודה)
const shortName = new Function(`${grab(/const shortName = \(name, all\) => \{[\s\S]*?\n {2}\};/, 'shortName')} return shortName;`)();

test('שם קצר לחברה — המילים הראשונות שמבדילות אותה', () => {
  const all = ['אשל הירדן יזום ובניין', 'גשם הירדן נהריה', 'אשל הירדן נכסים'];
  assert.equal(shortName('גשם הירדן נהריה', all), 'גשם');
  assert.equal(shortName('אשל הירדן יזום ובניין', all), 'אשל הירדן יזום');
  assert.equal(shortName('אשל', ['אשל']), 'אשל');
});

test('סגירת חשבוניות: בלי עמודת פרויקט (מתחת לספק), החברה בשם קצר, הסיכום בשורה אחת עם מצב התזכורות', () => {
  assert.doesNotMatch(grab(/const COLS = \[.*\];/, 'COLS'), /'project'/);
  const row = grab(/const closingRow = \(i\) => `[\s\S]*?<\/tr>`;/, 'closingRow');
  assert.match(row, /pay-proj" title="פרויקט">\$\{ui\('building'\)\}/);
  assert.match(row, /<td data-label="חברה" title="\$\{esc\(company\(i\.company\)\)\}">\$\{esc\(coShort\(i\.company\)\)\}<\/td>/);
  assert.match(js, /<div class="pay-strip">/);
  assert.doesNotMatch(js, /class="pay-stats/);
  assert.match(js, /תזכורות לספקים: <b>\$\{c\.enabled \? 'פעילות' : 'כבויות'\}<\/b><span data-info>/);
});
