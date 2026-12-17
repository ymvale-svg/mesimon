'use strict';
/**
 * 🎨 משימון פריוריטי — כללי הנגישות והעיצוב שנקבעו בבדיקת ui-ux-pro-max / ui-styling (11.11.26), שלא יישברו:
 * מתגים ותיבות סימון עם תפקיד ושם בעברית, אזור הגרירה נגיש מהמקלדת, הודעות סטטוס שמוקראות,
 * בלי אימוג'י כאייקונים, ואישור לפני מחיקה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const DIR = path.join(__dirname, '..', '..', '..', 'public', 'priority');
const js = fs.readFileSync(path.join(DIR, 'priority.js'), 'utf8');
const css = fs.readFileSync(path.join(DIR, 'priority.css'), 'utf8');
const html = fs.readFileSync(path.join(DIR, 'index.html'), 'utf8');

test('מתגים: role="switch" + aria-checked, ושם בעברית לכל מתג', () => {
  assert.match(js, /class="tg" role="switch" aria-checked=/);
  assert.match(js, /write: 'כתיבה'/);
  assert.doesNotMatch(js, /class="tg"[^>]*aria-pressed/);
});

test('מטריצת ההרשאות: role="checkbox" + aria-checked, והמקלדת נשארת במקום אחרי ציור מחדש', () => {
  assert.match(js, /class="ck" role="checkbox" aria-checked=/);
  assert.match(js, /querySelector\(keep\)\?\.focus\(\)/);
});

test('אזור הגרירה הוא כפתור (נגיש מהמקלדת) ופותח בחירת קובץ, עם מצב "מעלה…"', () => {
  assert.match(js, /<button type="button" class="drop" id="drop"/);
  assert.match(js, /\$\('#file-in'\)\.click\(\)/);
  assert.match(js, /aria-busy/);
});

test('הודעת סטטוס נשארת ב-DOM עם role="status"; התוכן הראשי אינו אזור חי', () => {
  assert.match(html, /id="toast" role="status" aria-live="polite"/);
  assert.doesNotMatch(html, /<main[^>]*aria-live/);
  const toast = js.slice(js.indexOf('function toast('), js.indexOf('function toast(') + 400);
  assert.doesNotMatch(toast, /\.hidden = /, 'הודעה מוסתרת לא תמיד מוקראת');
});

test('בלי אימוג׳י כאייקונים בממשק — SVG בלבד', () => {
  const ui = js.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
  assert.doesNotMatch(ui, /[\u{1F100}-\u{1FAFF}\u{2600}-\u{26FF}✉⤓✕]/u);
});

test('מחיקה מהתור — לחיצה שנייה לאישור', () => {
  assert.match(js, /confirmDel/);
  assert.match(js, /'למחוק\?'/);
});

test('ניגודיות: אדום במצב בהיר #b91c1c (4.5:1 מול הרקע שלו), וכרטיס כבוי בלי שקיפות', () => {
  assert.match(css, /--bad: #b91c1c/);
  assert.doesNotMatch(css, /\.tile\.off\s*\{[^}]*opacity/);
});

test('כותרות קפואות: מטריצת ההרשאות וטבלת החברות גוללות במסגרת, ושורת הכותרות נשארת', () => {
  assert.match(js, /class="scroll sticky-wrap"[^>]*><table class="mtx"/);
  assert.match(js, /class="scroll sticky-wrap"[^>]*><table class="t" id="co"/);
  assert.match(css, /\.sticky-wrap \{[^}]*max-height[^}]*overflow: auto/);
  assert.match(css, /\.sticky-wrap th \{[^}]*position: sticky; top: 0/);
});

test('"המערכת קוראת": בועה עם נקודות, השלב, רשימת השלבים, פס התקדמות וקו סריקה — ובלי תנועה למי שביקש פחות תנועה', () => {
  assert.match(js, /BUSY = \{\s*read: \[/);
  assert.match(js, /class="msg bot busy" id="busy-bubble"/);
  assert.match(js, /classList\.toggle\('scanning'/);
  assert.match(css, /\.preview\.scanning::after \{[^}]*animation: scan/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{\s*\.typing i, \.busy-bar span::after, \.preview\.scanning::after \{ animation: none; \}/);
});

test('✍️ ממתין לאישורך: אין ממתינים — האזור לא מצויר בכלל; יש — מעל האריחים, עם קישור בלשונית חדשה', () => {
  const w = js.slice(js.indexOf('const Waiting = (() => {'), js.indexOf('return { mount };'));
  assert.match(w, /if \(!items\.length && !alt\.length && !sent\.length\) \{ box\.innerHTML = ''; return; \}/);
  assert.match(css, /#waiting:empty \{ display: none; \}/);
  const home = js.slice(js.indexOf('async function home()'), js.indexOf('const Waiting = (() => {'));
  assert.ok(home.indexOf('<div id="waiting"></div>') < home.indexOf('<div class="tiles">'), 'האזור מעל האריחים');
  assert.match(w, /target="_blank" rel="noopener"\$\{w\.id > 0 \? ` data-open=/);
  assert.match(w, /visibilitychange/);
  assert.match(css, /@media \(max-width: 760px\) \{\n  \.appr-wide \{ display: none; \}/, 'בטלפון — כרטיסים');
});

test('הלוגו המשותף: משימון | פריוריטי בכותרת, וסמל לשונית משלו', () => {
  assert.match(html, /class="brand-mesimon" src="\/icons\/icon-192\.png"/);
  assert.match(html, /class="brand-prio"><img src="\/priority\/priority-mark\.svg"/);
  assert.match(html, /rel="icon" href="\/priority\/logo\.svg"/);
  for (const f of ['priority-mark.svg', 'logo.svg']) assert.match(fs.readFileSync(path.join(DIR, f), 'utf8'), /<svg[^>]*viewBox/);
});

test('טאבים עם אייקון; מה שלא נכנס עובר שורה — בלי גלילה לרוחב (16.12.26)', () => {
  assert.match(js, /\$\{ic\}<span>\$\{label\}<\/span><\/a>/);
  assert.match(css, /\.tabs \{[^}]*flex-wrap: wrap;/);
  assert.doesNotMatch(css, /\.tabs \{[^}]*overflow-x/);
});

test('כפתור שהוא קישור (ייצוא לאקסל) נראה ככפתור — בלי קו תחתון וכחול', () => {
  assert.match(css, /\.btn \{[^}]*color: var\(--text\); text-decoration: none/);
  assert.match(js, /\$\{ui\('download'\)\}<span>ייצוא לאקסל/);
  assert.match(js, /\$\{ui\('refresh'\)\}<span>רענון מפריוריטי/);
});

test('תשלומים בטלפון: הטבלה הופכת לכרטיסים, והאריחים בשתי עמודות', () => {
  assert.match(js, /<table class="t pay-t"><thead>/);
  for (const l of ['ישולם ב-', 'סוג', 'ספק', 'סכום', 'פרויקט', 'יוזם']) assert.match(js, new RegExp(`data-label="${l}"`));
  // 🧭 הלשוניות (17.12.26): ממתין לתשלום · שולם · התאמות ספקים · מוכנות להעברה — בלי "בחשבונית" (16.12.26) ובלי "הכל"
  assert.match(js, /pending: 'ממתין לתשלום', paid: 'שולם', \.\.\./);
  assert.doesNotMatch(js, /pending: 'ממתין לתשלום', invoiced: 'בחשבונית'/, 'בלי הלשונית "בחשבונית" (16.12.26)');
  assert.match(js, /נראה ששולם/);
  const mob = css.slice(css.indexOf('/* האריחים: טרם שולם'));
  assert.match(mob, /\.pay-kpis \{ grid-template-columns: 1fr 1fr; \}/);
  assert.match(mob, /\.kpi-run \{ grid-column: 1 \/ -1;/);
  assert.match(mob, /\.pay-t thead \{[^}]*position: absolute/);
  assert.match(mob, /table\.t\.pay-t td \{[^}]*border: 0/);
});

test('תשלומים: כל שורה — שולם (ירוק, עם התאריך) או לא שולם (פס אדום בצד, בלי רקע — 02.12.26)', () => {
  const pay = js.slice(js.indexOf('async function payments('), js.indexOf('// ---------------------------------------------------------------- 📊'));
  // תשלום באותו סכום לאותו ספק (עד חצי שקל) — שולם, בירוק, גם לפני שיש חשבונית (הוחלט 02.12.26)
  // הצעה (תשלום עד חודש לפני הוראת ההעברה, 07.12.26) — עוד לא "שולם"
  assert.match(pay, /const isPaid = \(i\) => vw\(i\) === 'paid' \|\| \(Boolean\(i\.paidAt\) && !i\.paySuggest\)/);
  // "הכל" (15.12.26) — כל שורה לפי המקום שלה
  assert.match(pay, /const vw = \(i\) => \(r\.view === 'all' \? i\.stage : r\.view\)/);
  assert.match(pay, /if \(i\.paidHow === 'guess'\) return `<span class="pill p-ok"/);
  assert.match(pay, /עוד בלי חשבונית ספק/);
  assert.match(pay, /<tr class="\$\{isPaid\(i\) \? 'pay-paid' : 'pay-unpaid'\}">/);
  assert.match(pay, /שולם \$\{dm\(i\.paidAt\)\}/);
  assert.match(pay, /לא שולם/);
  assert.match(css, /\.pay-t tr\.pay-paid td \{[^}]*background: var\(--ok-bg\)/);
  assert.match(css, /\.pay-t tr\.pay-unpaid td:first-child \{ box-shadow: inset -3px 0 0 var\(--bad\); \}/);
  assert.doesNotMatch(css, /tr\.pay-unpaid( td)? \{[^}]*background/, 'לא שולם — בלי רקע');
  // בטלפון השורה היא כרטיס — הצבע על הכרטיס כולו
  const mob = css.slice(css.indexOf('/* האריחים: טרם שולם'));
  assert.match(mob, /\.pay-t tr\.pay-paid \{[^}]*background: var\(--ok-bg\)/);
  assert.match(mob, /\.pay-t tr\.pay-unpaid \{ box-shadow: inset -3px 0 0 var\(--bad\)/);
});

test('🧭 תשלומים — ארגון מחדש (17.12.26, ישראל: "מלא לשוניות… לא פרקטי"): ארבע לשוניות, חיפוש אחד בהכל, בלי הפס הכל · שולם · המחאה · העברה', () => {
  const pay = js.slice(js.indexOf('async function payments('), js.indexOf('// ---------------------------------------------------------------- 📊'));
  // הלשוניות — אותן בכל המסך (גם ב"מוכנות להעברה"); "סגירת חשבוניות" → "התאמות ספקים"; "הכל" — לא לשונית
  assert.match(js, /const payLabels = \(r\) => \(\{ pending: 'ממתין לתשלום', paid: 'שולם', \.\.\.\(r\?\.viewCounts && 'closing' in r\.viewCounts \? \{ closing: 'התאמות ספקים' \}/);
  assert.match(js, /transfers: 'מוכנות להעברה'/);
  assert.doesNotMatch(js, /all: 'הכל', pending:/, '"הכל" — לא לשונית');
  assert.doesNotMatch(js, /closing: 'סגירת חשבוניות'/);
  assert.match(js, /const views = payTabs\('transfers'\)/, 'אותן לשוניות ב"מוכנות להעברה"');
  assert.match(js, /if \(k === 'paid'\) Object\.assign\(payFilter, \{ view: 'pending', bucket: 'paid' \}\)/, '"שולם" — לשונית');
  // הפס השני (אמצעי התשלום) — בוטל
  assert.doesNotMatch(pay, /class="seg pay-st"|stBtn|payState/);
  assert.match(pay, /const shown = r\.items;/);
  // 🔎 החיפוש האחד: שדה אחד, בכל השלבים ("הכל" בשרת) וגם בתשלומים שיצאו לספק; שדה "ספק" נפרד — אין
  assert.match(pay, /<input data-q type="search"/);
  assert.match(pay, /if \(searching\) \{ q\.set\('view', 'all'\); q\.delete\('bucket'\); \}/);
  assert.match(pay, /\/api\/priority\/payments\/paid\?\$\{new URLSearchParams\(\{ q: payFilter\.supplier\.trim\(\) \}\)\}/);
  assert.match(pay, /\$\{searching \? paidBoard\(pd, company, opt, true\) : ''\}/);
  assert.doesNotMatch(pay, /data-f="supplier"/);
  // אמצעי התשלום בשורה — נשאר (אייקון ומילה)
  assert.match(pay, /const kindOf = \(i\) => i\.payKind \|\| \(\/\^CH\/i\.test\(i\.paymentRef\) \? 'CH' : \/\^BT\/i\.test\(i\.paymentRef\) \? 'BT' : ''\)/);
  assert.match(pay, /ללא מע״מ/);
  assert.match(pay, /shown\.map\(\(i\) => `<tr class=/);
  assert.match(js, /role="radio" class="seg-o pay-v"/);
  assert.match(css, /\.seg-o\[aria-checked="true"\] \{[^}]*box-shadow/);
  assert.match(css, /\.pay-q input \{/);
});

test('תשלומים — שלושה אריחים: טרם שולם · לתשלום ב-15 (כפתור אחד — כל לחיצה עליו ה-15 הבא, בלי חצים) · הכל; "חסר תנאי תשלום" — פס אזהרה לכספים בלבד (03.12.26)', () => {
  const pay = js.slice(js.indexOf('async function payments('), js.indexOf('// ---------------------------------------------------------------- 📊'));
  assert.match(pay, /class="kpi" data-b="unpaid"/);
  assert.match(pay, /kpiBody\('unpaid', 'bad', 'עבר המועד'\)/, '17.12.26 — היה "טרם שולם"');
  assert.match(pay, /לתשלום ב-/);
  assert.match(pay, /class="kpi" data-b=""/);
  // לחיצה על ה-15 הנבחר — ה-15 הבא, ובסוף חוזר לראשון
  assert.match(pay, /\(ri \+ 1\) % runs\.length/);
  // לחיצה על הכפתור עצמו — בלי חצים (06.12.26); הנקודות — איפה אני
  assert.match(pay, /class="kpi kpi-run" data-run=/);
  assert.doesNotMatch(pay, /kpi-step/);
  assert.match(pay, /class="kpi-dots"/);
  assert.doesNotMatch(pay, /data-b="late"/, '"באיחור" הוחלף ב"טרם שולם"');
  // הפס "בלי תנאי תשלום" הוסר — מיותר (10.12.26)
  assert.doesNotMatch(pay, /pay-warn|בלי תנאי תשלום/);
  assert.match(css, /\.pay-kpis \{[^}]*grid-template-columns/);
  assert.match(css, /\.kpi\[aria-pressed="true"\] \{/);
  assert.doesNotMatch(css, /\.pay-warn/);
  assert.match(css, /prefers-reduced-motion: reduce\) \{ \.seg-o, \.kpi/);
});

test('תשלומים — המועד: בלי "באיחור" / "לא שולם" מתחתיו; לכספים — התאריך כפתור שמזיז לחודש אחר, ו"שיוך לתשלום" שכבר יצא (06.12.26)', () => {
  const pay = js.slice(js.indexOf('async function payments('), js.indexOf('// ---------------------------------------------------------------- 📊'));
  const dayCell = pay.slice(pay.indexOf('const dayCell'), pay.indexOf('const firstCol'));
  assert.doesNotMatch(dayCell, /באיחור|לא שולם/);
  assert.doesNotMatch(pay, /<span class="pill p-bad">באיחור<\/span>/);
  assert.match(dayCell, /movable\(i\) \? `<button type="button" class="pay-date num" data-ref=/);
  // בלי "נדחה / הוקדם מ-…" מתחת לתאריך (06.12.26) — המקורי רק בחלונית
  assert.doesNotMatch(dayCell, /נדחה|הוקדם|pay-moved/);
  assert.match(dayCell, /data-orig="\$\{esc\(i\.movedFrom \|\| ''\)\}"/);
  // החלונית: 8 חודשים מה-15 הקרוב; חזרה למקור; ‎POST /move‎ (‎movePayDay‎ — מי העביר ומתי, לכולם)
  assert.match(pay, /const months = move15s\(\);/); // 8 חודשים מה-15 הקרוב, לא מועד שעבר (16.12.26)
  // 👔 מנהל מחלקה (17.12.26) — מזיז לשני הכיוונים, אבל לא מועד שקבעו הכספים (מנעול עם הסבר)
  assert.match(pay, /const finSet = \(i\) => r\.canMove === 'dept' && Boolean\(i\.moved\) && !i\.moved\.mgr;/);
  assert.match(dayCell, /את המועד קבעה מחלקת הכספים/);
  // 🙋 מנהל מחלקה מרשה לעובד — כפתור ורשימה עם תיבות סימון (‎POST /movers‎)
  assert.match(pay, /closeBar \+ moversBar \+ kpis/);
  assert.match(pay, /api\('POST', '\/api\/priority\/payments\/movers', \{ userId: Number\(cb\.dataset\.u\), on: cb\.checked \}\)/);
  assert.doesNotMatch(pay, /class="pay-move small"/, 'במקום הרשימה הנפתחת — לחיצה על התאריך');
  assert.match(pay, /חזרה למועד המקורי/);
  assert.match(pay, /api\('POST', '\/api\/priority\/payments\/move', \{ ref: b\.dataset\.ref, to: m\.dataset\.m \}\)/);
  // שיוך לתשלום — לכספים, גם "שיוך אחר" ל"נראה ששולם"
  // מתחת למועד — כפתורי אייקון בלבד, כמו שאר הלוח (16.12.26); ההסבר בריחוף
  assert.match(pay, /icoBtn\('ghost pay-link', 'link', i\.paidHow === 'guess' \? 'לא התשלום הזה\? לשייך לתשלום אחר שיצא' : 'שיוך לתשלום שכבר יצא/);
  assert.match(pay, /icoBtn\('pay-confirm ok', 'check', 'שולם בוודאות/);
  assert.doesNotMatch(pay, /<span>שיוך לתשלום<\/span>|<span>שיוך אחר<\/span>/);
  assert.match(pay, /api\('POST', '\/api\/priority\/payments\/link', \{ ref: b\.dataset\.ref, payment: x\.dataset\.p, payer: x\.dataset\.payer \|\| '' \}\)/);
  // 🏢 גם התשלומים של אשל (09.12.26) — עם הסמל של אשל; "שולם מחשבון אשל" בלשונית "שולם"
  assert.match(pay, /o\.fromPayer/);
  assert.match(pay, /\/img\/eshel-mark\.svg/);
  // ❌ "לא זה" (10.12.26) — להצעה; ‎POST …/not-this‎
  assert.match(pay, /pay-notthis/);
  assert.match(pay, /\/api\/priority\/payments\/not-this/);
  // 💡 הצעה — לא עמוס (16.12.26): תווית אחת (סמל + תאריך) ושלושה כפתורי אייקון בלי טקסט, ההסבר בריחוף
  const sug = pay.slice(pay.indexOf('const sugActs'), pay.indexOf('\n', pay.indexOf('const sugActs')));
  assert.equal((sug.match(/icoBtn\(/g) || []).length, 3);
  assert.match(pay, /const icoBtn = [^\n]*class="pay-ico \$\{cls\}"[^\n]*aria-label="\$\{label\}">\$\{ui\(icon\)\}<\/button>/);
  // באותה שורה עם התאריך / עם ההצעה — לא בשורה נפרדת מתחת (16.12.26: "פרופורציונלי, לא בשתי שורות")
  assert.match(pay, /\$\{dayCell\(i, dayActs\(i\)\)\}/);
  assert.match(pay, /<div class="pay-dayrow">\$\{movable\(i\) \? `<button type="button" class="pay-date num"[\s\S]*?\$\{tail\}<\/div>/);
  assert.match(pay, /<div class="pay-dayrow">\$\{payCell\(i\)\}\$\{r\.canConfirm \? sugActs\(i\) : ''\}<\/div>/);
  assert.match(css, /\.pay-dayrow \{[^}]*display: flex[^}]*align-items: center/);
  assert.match(css, /\.pay-ico \{[^}]*width: 24px; height: 24px/);
  assert.match(js, /const UI = \{[\s\S]*?\n    link: '/); // לכפתור השיוך היה ‎ui('link')‎ בלי אייקון
  assert.match(pay, /class="pill p-warn pay-sug" title="\$\{tip\}"/);
  assert.match(pay, /כבר משויך ל-/);
  // נסגרת ב-Esc ובלחיצה בחוץ
  assert.match(pay, /ev\.key === 'Escape'/);
  assert.match(css, /\.pay-pop \{[^}]*position: absolute/);
  assert.match(css, /\.pay-months \{[^}]*grid-template-columns: repeat\(4, 1fr\)/);
});

test('שם קובץ בעברית ואנגלית נקרא כמו שנכתב: "תעודת משלוח 881.jpg" (לא "jpg.881")', () => {
  const src = js.slice(js.indexOf('const LTR_TAIL'), js.indexOf('const fname'));
  const LTR_TAIL = eval(src.replace(/^const LTR_TAIL = /, '').replace(/;\s*$/, ''));
  const f = (n) => n.replace(LTR_TAIL, '$1<bdi dir="ltr">$2</bdi>');
  assert.equal(f('תעודת משלוח 881.jpg'), 'תעודת משלוח <bdi dir="ltr">881.jpg</bdi>');
  assert.equal(f('inv5521.pdf'), '<bdi dir="ltr">inv5521.pdf</bdi>');
  assert.equal(f('קבלת סחורה: תעודת משלוח 881.jpg'), 'קבלת סחורה: תעודת משלוח <bdi dir="ltr">881.jpg</bdi>');
  assert.equal(f('תעודה.pdf'), 'תעודה.pdf', 'שם עברי עם סיומת — בלי בידוד');
  for (const use of ['${fname(x.filename)}', '${fname(m.filename)}', '${fname(n.filename)}', 'fname(f.caption || f.name)']) assert.ok(js.includes(use), use);
  assert.match(js, /const fmtWa = \(t\) => esc\(t\)\.replace\(LTR_TAIL/);
});

test('עבודה על מסמך: כפתורי התור בשורה מתחת לשם (השם לא נחתך), ושורות המסמך — כרטיסים בטלפון', () => {
  assert.match(css, /\.qcard \{[^}]*flex-wrap: wrap/);
  assert.match(css, /\.qmain \{ flex-basis: 100%; \}/);
  assert.match(css, /table\.t\.lines tr \{ display: grid/);
});

test('הגדרות: פס שמירה עם רקע, בלי ריק מתחת לטבלה קצרה, וכפתור "חברה" עם אייקון', () => {
  assert.match(js, /class="row-actions savebar"/);
  assert.doesNotMatch(js, /style="position:sticky/);
  assert.match(css, /\.savebar \{[^}]*position: sticky; bottom: 0/);
  assert.doesNotMatch(css, /\.sticky-wrap \{[^}]*min-height/);
  assert.match(js, /id="co-add">\$\{ui\('plus'\)\}/);
});

test('✍️ ממתין לאישורך: "הכל" והמונה — רק מה שהעובד חותם בו; כמחליף — רק בכפתור "כמחליף"', () => {
  const w = js.slice(js.indexOf('const Waiting = (() => {'), js.indexOf('return { mount };'));
  assert.match(w, /const items = data\.items\.filter\(\(w\) => \(w\.role \?\? \(w\.altFor \? 'alt' : 'sign'\)\) === 'sign'\);/);
  assert.match(w, /const shown = isSent \? sentShown : filter === ALT \? alt : items\.filter/);
  // המונה של "ממתין לאישורי" — רק מה שהעובד חותם בו (בלשונית, מאז 01.12.26)
  assert.match(w, /tabBtn\('mine', 'ממתין לאישורי', items\.length\)/);
  assert.match(w, /data-f="\$\{ALT\}"[^>]*>כמחליף <b/);
});

test('✍️ ממתין לאישורך: "ששלחתי לאישור" — כפתור סינון נפרד, לא במונה ולא ב"הכל", עם אצל מי', () => {
  const w = js.slice(js.indexOf('const Waiting = (() => {'), js.indexOf('return { mount };'));
  assert.match(w, /const sent = data\.items\.filter\(\(w\) => w\.role === 'sent'\);/);
  assert.match(w, /const isSent = tab === 'sent';/);
  // שתי לשוניות שוות (הוחלט 01.12.26): ממתין לאישורי · שלחתי לאישור, כל אחת עם המונה שלה
  assert.match(w, /tabBtn\('mine', 'ממתין לאישורי', items\.length\)\}\$\{tabBtn\('sent', 'שלחתי לאישור', sent\.length\)/);
  assert.match(w, /role="tab" class="seg-t" data-t=/);
  assert.doesNotMatch(w, /chip-sent/);
  assert.match(w, /ממתין ל<b>\$\{esc\(w\.waitingFor\)\}<\/b>/);
});

test('📤 ששלחתי לאישור (01.12.26): מצב בצבע — ממתין / אושר / נדחה, סינון לפי מצב, ומי אישר או דחה', () => {
  const w = js.slice(js.indexOf('const Waiting = (() => {'), js.indexOf('return { mount };'));
  assert.match(w, /const STATE = \{ wait: \['ממתין', 'p-warn'\], ok: \['אושר', 'p-ok'\], bad: \['נדחה', 'p-bad'\] \};/);
  assert.match(w, /sbtn\('ok', 'אושר', 'p-ok'\)/);
  assert.match(w, /נדחה ב-\$\{esc\(dmy\(w\.decidedAt\)\)\}\$\{who\}/);
  assert.match(w, /const ORDER = \{ wait: 0, bad: 1, ok: 2 \};/);
  assert.match(css, /tr\.st-bad td:first-child \{ box-shadow: inset -4px 0 0 var\(--bad\); \}/);
  // אושר — בלי "פתיחה בפריוריטי"; ממתין ונדחה — עם
  assert.match(w, /const openBtn = \(w, compact = false\) => \(w\.role === 'sent' && stateOf\(w\) === 'ok' \? '' :/);
});

test('לוח התשלומים — לכל רוחב המסך, והטבלה בלי גלילה לרוחב (באג 02.12.26: הכפתור "חשבונית ספק" הוסתר)', () => {
  assert.match(js, /async function payments\(refresh = false\) \{\n\s+main\.classList\.add\('full'\)/, 'המסך מקבל את כל הרוחב');
  assert.match(js, /main\.classList\.remove\('wide', 'full'\)/, 'ובמסך אחר — חוזר לרוחב הרגיל');
  assert.match(css, /\.main\.full \{ max-width: none; \}/);
  assert.match(css, /\.pay-t td \{[^}]*white-space: normal;[^}]*min-width: 0;/, 'טקסט ארוך יורד שורה ולא מרחיב');
  assert.match(css, /\.pay-t td\.pay-inv \{[^}]*white-space: nowrap;/, 'הכפתור לא נשבר');
});

test('🎨 סבב עיצוב 02.12.26: אייקונים בכפתורים, פריוריטי רך בטבלה, ובטלפון בלי "·" על הכפתורים', () => {
  // כפתור אייקון בלבד — תמיד עם שם (aria-label או טקסט לקוראי מסך) ו-title
  assert.match(js, /class="btn small icon-only" id="appr-refresh" aria-label="רענון" title="רענון">\$\{ui\('refresh'\)\}/);
  assert.match(js, /title="פתיחה בפריוריטי"' : ''\}>/);
  assert.match(js, /<span class="sr-only">\$\{compact \? 'פתיחה בפריוריטי' : ''\}/);
  // אייקון ואחריו כיתוב (חשבונית במייל — האייקון והמספר, 16.12.26)
  for (const k of ['invoice', 'undo']) assert.match(js, new RegExp(`\\$\\{ui\\('${k}'\\)\\}<span[ >]`), k);
  // העברה / המחאה בשורה — אייקון בלבד (10.12.26), ראו הבדיקה בסוף הקובץ
  assert.doesNotMatch(js, /שולם ✓/, 'סימן ✓ כתו — SVG');
  // החלפת הכיתוב בזמן טעינה — רק ב-span, האייקון נשאר
  assert.match(js, /goLabel\.textContent = 'רגע…'/);
  // הצבעים של פריוריטי — טוקנים, גם במצב לילה; בלי hex גולמי בלוגו
  assert.match(css, /--prio: #5bcefb;[^}]*--prio-ink:/);
  assert.match(css, /prefers-color-scheme: dark\) \{\s*:root \{[^}]*--prio:/);
  assert.match(css, /\.brand-prio \{[^}]*color: var\(--prio-name\)/);
  assert.match(css, /\.pay-t \.btn\.prio, \.appr-t \.btn\.prio/);
  // המונה בצ'יפ הנבחר נקרא
  assert.match(css, /\.chip\[aria-pressed="true"\] \.cnt \{ color: inherit/);
  // באג בטלפון: "· העברה" והכפתורים עולים זה על זה
  assert.match(css, /table\.t\.pay-t td \.btn\.small::before \{ content: none; \}/);
  assert.match(css, /table\.t\.pay-t td \.btn\.small \{ display: inline-flex/);
});

test('🎨 מחירונים (02.12.26): שם הפריט הוא תווית לתיבה, מונה נבחרים בכפתור, אייקונים, והמטבע בכותרת', () => {
  const pl = js.slice(js.indexOf('async function pricelist()'), js.indexOf('// ---------------------------------------------------------------- 💰'));
  assert.match(pl, /<label class="pl-item" for="pl-\$\{o\.id\}-\$\{it\.n\}">/, 'לחיצה על השם מסמנת');
  assert.match(pl, /class="pl-n cnt num"/);
  assert.match(pl, /const pickN = \(\) =>/);
  assert.match(pl, /\$\{ui\('x'\)\}<span>לא להוסיף<\/span>/);
  assert.match(pl, /\$\{ui\('undo'\)\}<span>ביטול<\/span>/);
  assert.match(pl, /btn\.querySelector\('span'\)\.textContent = 'ללחוץ שוב לביטול'/, 'האייקון נשאר');
  assert.match(pl, /מחיר נטו \(\$\{esc\(o\.currency\)\}\)/);
  assert.match(css, /\.pl-offer tr:has\(\.pl-pick:not\(:checked\)\) \.pl-item/, 'פריט שלא נבחר — מעומעם');
  assert.match(css, /input\[type="checkbox"\] \{ accent-color: var\(--brand\); \}/);
});

test('🎨 הגדרות (02.12.26): כותרת למסך, אייקון לכל אזור, אייקונים בכפתורים, הסרה באייקון עם שם, ויומן מתי · מי · מה', () => {
  const st = js.slice(js.indexOf('  async function settings() {'), js.indexOf('// ---------------------------------------------------------------- הרשאות'));
  assert.match(st, /<h1>הגדרות פריוריטי<\/h1>/);
  assert.equal((st.match(/<h2 class="sec-h"><span class="sec-ic">\$\{ui\('/g) ?? []).length, 11, 'אייקון לכל אחד מ-11 האזורים (03.12.26 — נוספו 📎 תיבת החשבוניות ו"סגירת חשבוניות — תזכורות לספקים"; 07.12.26 — ✍️ מורשי חתימה; 10.12.26 — 🧾 יומן פעולות כספיות, #376)');
  assert.match(js, /\['finance-log', 'יומן פעולות כספיות', 'history'\]/, '🧾 בכרטסת, תחת "מעקב"');
  assert.match(st, /data-set="finance-log"/);
  assert.match(js, /api\('GET', '\/api\/priority\/finance-log'\)/);
  for (const k of ['chart', 'plug', 'building', 'cart', 'users', 'sliders', 'history', 'save']) assert.match(js, new RegExp(`^    ${k}: '`, 'm'), k);
  assert.match(st, /id="c-test">\$\{ui\('plug'\)\}<span>בדיקת חיבור<\/span>/);
  assert.match(st, /id="save">\$\{ui\('save'\)\}<span>שמירה<\/span>/);
  assert.match(st, /class="btn small icon-only" data-cc-del="[^"]*" aria-label="להסיר: /, 'הסרה באייקון — עם שם');
  assert.doesNotMatch(st, /style="min-width/, 'בלי עיצוב בתוך ה-HTML');
  assert.match(st, /<li><time class="num">/);
  assert.match(css, /ul\.log li \{ display: grid;/);
});

test('🎨 הרשאות, סוגי אישורים ומסך העבודה (02.12.26): כותרת למסך, אייקונים, ✓ כ-SVG, והסבר ניטרלי', () => {
  const ac = js.slice(js.indexOf('  async function access() {'), js.indexOf('  render();\n})();'));
  assert.match(ac, /<h1>הרשאות<\/h1>/);
  assert.match(ac, /<span class="sec-ic">\$\{ui\('shield'\)\}<\/span>/);
  assert.match(ac, /id="save" disabled>\$\{ui\('save'\)\}<span>שמירה<\/span>/);
  assert.doesNotMatch(ac, />✓<\/button>/, 'תיבת ההרשאה — SVG, לא התו ✓');
  const aa = js.slice(js.indexOf('  async function approvals() {'), js.indexOf('  async function access() {'));
  assert.match(aa, /<h1>סוגי אישורים<\/h1>/);
  assert.equal((aa.match(/<h2 class="sec-h"><span class="sec-ic">/g) ?? []).length, 2);
  assert.match(aa, /data-map="\$\{i\}">\$\{ui\('check'\)\}<span>שמירה<\/span>/);
  const ws = js.slice(js.indexOf('  async function workspace(d) {'), js.indexOf('// ---------------------------------------------------------------- 🏷️'));
  assert.match(ws, /\$\{ui\('play'\)\}<span>להתחיל כאן<\/span>/);
  assert.match(ws, /\$\{ui\('x'\)\}<span>לא רלוונטי<\/span>/);
  assert.match(ws, /\$\{ui\('ext'\)\}<span>פתיחה בחלון<\/span>/);
  assert.match(ws, /class="ctx-note ctx-hint"/, 'ההסבר — לא גלולה ירוקה של "תקין"');
  assert.match(js, /play: '<path d="M17 4v16L4 12z"\/>'/, 'מימין לשמאל — קדימה פונה שמאלה');
});

test('"בדוק עכשיו" בלשונית סוגי אישורים (03.12.26) — גילוי מחדש וסבב, למנהלים', () => {
  assert.match(js, /id="wt-recheck">\$\{ui\('refresh'\)\}<span>בדוק עכשיו<\/span>/);
  assert.match(js, /api\('POST', '\/api\/priority\/waiting\/recheck'\)/);
});

test('⚙️ ברירות מחדל לקליטה (07.12.26): שדות עריכה שנשלחים בשמירה; הפריט הכללי נשאר לקריאה', () => {
  for (const id of ['d-pay', 'd-wh', 'd-chap', 'd-topic', 'd-pd', 'd-final', 'd-vat', 'd-ttl']) {
    assert.match(js, new RegExp(`<label for="${id}">`), `תווית ל-${id}`);
    assert.match(js, new RegExp(`\\$\\('#${id}'\\)\\.value`), `${id} נשלח בשמירה`);
  }
  assert.doesNotMatch(js, /כרגע לקריאה בלבד/);
  assert.match(js, /הפריט הכללי קבוע/);
});

test('✍️ החותמת — בטבלת החברות ליד הלוגו (07.12.26): סריקה ← PNG שקוף בדפדפן (stamp.js) לפני ההעלאה; כמה קבצים — לפי שם הקובץ', () => {
  const st = js.slice(js.indexOf('  async function settings() {'), js.indexOf('// ---------------------------------------------------------------- הרשאות'));
  assert.match(st, /<th[^>]*>לוגו<\/th><th[^>]*>חותמת<\/th>/);
  assert.match(st, /imgCell\('logo', c, i\)[\s\S]{0,80}imgCell\('stamp', c, i\)/);
  assert.match(st, /kind === 'stamp' \? await window\.Stamp\.fromFile\(file\)/);
  assert.match(st, /id="co-stamps"[^>]*multiple/);
  assert.doesNotMatch(st, /data-stamp=/, 'לא באזור מורשי החתימה');
  assert.match(fs.readFileSync(path.join(DIR, 'index.html'), 'utf8'), /<script src="\/priority\/stamp\.js"><\/script>\s*<script src="\/priority\/logo\.js"><\/script>\s*<script src="\/priority\/priority\.js">/);
});

test('כל מסכי פריוריטי — לכל רוחב המסך (07.12.26), גם ההגדרות', () => {
  assert.match(css, /^\.main \{ max-width: none;/m, 'בלי תקרת רוחב');
  assert.match(css, /\.main\.wide-set \{ max-width: none; \}/, 'ההגדרות — לכל הרוחב');
});

test('לוגו / חותמת בטבלת החברות — אריח בגודל קבוע (07.12.26): גרירה או לחיצה מעלים / מחליפים; בפינה — בגודל מלא והסרה', () => {
  const st = js.slice(js.indexOf('  async function settings() {'), js.indexOf('// ---------------------------------------------------------------- הרשאות'));
  assert.match(st, /<div class="co-drop\$\{src \? ' has' : ''\}" data-drop="\$\{kind\}:\$\{i\}">/);
  assert.match(st, /<label class="co-pick"[^>]*>\$\{src \? `<img src="\$\{src\}"/, 'לחיצה על התמונה — בחירת קובץ');
  assert.match(st, /<input type="file" class="sr-only"/, 'נגיש במקלדת (לא hidden)');
  assert.match(st, /<a class="co-act" href="\$\{src\}" target="_blank"/);
  assert.match(st, /class="co-act" data-img-del=/);
  assert.doesNotMatch(st, /'החלפה'/, 'בלי כפתור "החלפה" נפרד');
  assert.match(st, /addEventListener\('drop'[\s\S]{0,200}uploadImage\(z\.dataset\.drop, f\)/, 'גרירה');
  assert.match(css, /\.co-drop \{[^}]*width: 132px; height: 52px;/, 'גודל קבוע — תמונה צרה לא נעלמת');
  assert.match(css, /\.co-pick img \{[^}]*object-fit: contain;/);
  assert.match(css, /\.co-drop:hover \.co-acts, \.co-drop:focus-within \.co-acts \{ opacity: 1; \}/);
});

test('🖼 הלוגו ממלא את הריבוע ואת ראש המכתב (07.12.26): השוליים הריקים נחתכים בהעלאה (logo.js), ולוגו ישן — פעם אחת כשנכנסים להגדרות', () => {
  const st = js.slice(js.indexOf('  async function settings() {'), js.indexOf('// ---------------------------------------------------------------- הרשאות'));
  assert.match(st, /: \(await window\.Logo\.fromFile\(file\)\)\.data/, 'העלאה — דרך החיתוך');
  assert.match(st, /window\.Logo\.fromBlob\(blob\)[\s\S]{0,80}if \(!r\.trimmed\) continue;[\s\S]{0,120}api\('PUT', `\/api\/priority\/settings\/logo\//, 'לוגו ישן — נחתך ונשמר רק כשיש מה לחתוך');
});

test('✍️ מורשי חתימה (07.12.26): "מורשה חתימה נוסף (מחוץ למשימון)" — שם, טלפון, מייל ותפקיד; "כולם — במקביל"', () => {
  const st = js.slice(js.indexOf('  async function settings() {'), js.indexOf('// ---------------------------------------------------------------- הרשאות'));
  assert.match(st, /data-sg-add-ext="\$\{i\}"[^>]*>\$\{ui\('plus'\)\}<span>מורשה חתימה נוסף \(מחוץ למשימון\)<\/span>/);
  assert.match(st, /<span class="sg-tag">מורשה חתימה נוסף<\/span><input type="text" data-sg="\$\{i\}:\$\{j\}:name"/);
  assert.match(st, /data-sg="\$\{i\}:\$\{j\}:phone"[\s\S]{0,200}data-sg="\$\{i\}:\$\{j\}:email"/);
  assert.match(st, /\{ ext: true, name: '', phone: '', email: '', title: '' \}/);
  assert.match(st, />כולם — במקביל<\/option>/);
  assert.doesNotMatch(st, /לפי הסדר/);
});

test('לוח התשלומים (10.12.26): העברה / המחאה / הוראת העברה — אייקונים בלבד; חשבונית ספק — P בעיגול, ירוק בלי תשלום מקושר, אדום אחרת', () => {
  const go = js.slice(js.indexOf('const payGoCell'), js.indexOf('const payGoCell') + 900);
  assert.match(go, /class="btn small icon-only prio pay-pay-go" data-kind="bt"[^>]*aria-label="העברה בנקאית \(BT\)">\$\{ui\('transfer'\)\}<\/button>/);
  assert.match(go, /class="btn small icon-only prio pay-pay-go" data-kind="ch"[^>]*aria-label="המחאה \(CH\)">\$\{ui\('cheque'\)\}<\/button>/);
  assert.match(js, /class="btn small icon-only pay-letter-go \$\{cls\}"[^`]*aria-label="\$\{t\}">\$\{ui\('page'\)\}<\/button>/);
  assert.match(js, /const prioP = \(ok\) => `<span class="prio-p \$\{ok \? 'pp-ok' : 'pp-bad'\}"/);
  assert.match(js, /const prioPaid = \(i\) => Boolean\(r\.toPayment\?\.made\?\.\[i\.ref\] \|\| i\.paymentRef\)/);
  assert.match(js, /prioP\(!prioPaid\(i\)\)/, 'יש חשבונית: ירוק רק כשלא קושר תשלום');
  assert.match(js, /pay-inv-go" title="[^"]*">\$\{prioP\(false\)\}<span class="sr-only">חשבונית ספק<\/span>/, 'אין חשבונית — אדום');
  assert.match(js, /const PRIO_MARK = '<svg viewBox="18 -2 226 270"><path fill="#5BCEFB"[^']*fill="#3B35E3"[^']*fill="#A040FA"/, 'הסמל של פריוריטי בצבעיו, לא האות P (15.12.26)');
  assert.match(js, /aria-hidden="true">\$\{PRIO_MARK\}<\/span>/);
  assert.match(css, /\.prio-p\.pp-ok \{ border-color: var\(--ok\); \}/);
  assert.match(css, /\.prio-p \{[^}]*background: #fff;/, 'רקע לבן');
  assert.match(css, /\.prio-p \{[^}]*border: 7\.5px solid/, 'טבעת עבה — פי 3 מ-2.5px (15.12.26)');
  assert.match(css, /\.prio-p\.pp-bad \{ border-color: var\(--bad\); \}/);
});

test('🔒 סגירת הרשימה ל-15: כפתור לכספים בממתין לתשלום, אישור לפני, פתיחה מחדש, וסימון "נדחה" בשורה', () => {
  assert.match(js, /class="btn small pay-run-close"/);
  assert.match(js, /class="btn small ghost pay-run-open"/);
  assert.match(js, /!rc && !r\.canConfirm/, 'בלי הרשאה ובלי סגירה — כלום');
  assert.match(js, /api\('POST', '\/api\/priority\/payments\/close-run', \{ reopen \}\)/);
  assert.match(js, /if \(!confirm\(reopen \?/);
  assert.match(js, /class="pay-late-lock" title="הגיע אחרי שהרשימה ל-\$\{dmy15\(i\.closedRun\)\} נסגרה/);
  assert.match(css, /\.pay-closed \{/);
});

test('🔒 סגירת הרשימה — באג (16.12.26, בדפדפן): המנעול חסר ב-UI ("undefined" על המסך), והלחיצה לא עשתה כלום (המאזין היה על ‎.pay-body‎)', () => {
  const uiIcons = js.slice(js.indexOf('const UI = {'), js.indexOf('};', js.indexOf('const UI = {')));
  assert.match(uiIcons, /\n    lock: '/, 'ui(\'lock\') — מ-UI');
  for (const m of js.matchAll(/ui\('([a-zA-Z]+)'\)/g)) assert.ok(uiIcons.includes(`\n    ${m[1]}: '`), `אייקון חסר ב-UI: ${m[1]}`);
  assert.match(js, /main\.querySelector\('\.pay-closed'\)\?\.addEventListener\('click'/);
});

test('✅ "שולם" — לשונית (17.12.26; 16.12.26 — אריח רביעי): העמודות שביקש ישראל, חודש וסינון, אקסל; החיפוש — האחד בראש המסך', () => {
  const pay = js.slice(js.indexOf('async function payments('), js.indexOf('// ---------------------------------------------------------------- 📊'));
  const board = js.slice(js.indexOf('function paidBoard('), js.indexOf('async function payments('));
  assert.doesNotMatch(pay, /kpi-paid/, 'בלי האריח');
  assert.match(pay, /\/api\/priority\/payments\/paid\?\$\{paidQ\(\)\}/);
  assert.match(js, /if \(urlView === 'paid'\) Object\.assign\(payFilter, \{ view: 'pending', bucket: 'paid' \}\)/);
  const cols = ['ספק', 'פרויקט', 'יוזם', 'תאריך תשלום', 'סכום לפני מע״מ', 'סכום אחרי מע״מ', 'איך שולם'];
  const head = board.slice(board.indexOf('<table class="t pay-t paid-t">'));
  let at = -1;
  for (const c of cols) { const i = head.indexOf(`<th scope="col">${c}</th>`); assert.ok(i > at, c); at = i; }
  assert.match(board, /class="paid-mh"/);
  assert.match(board, /'<span class="muted">—<\/span>'/);
  assert.match(board, /p\.cleared === true \? 'p-ok' : p\.cleared === false \? 'p-bad'/);
  assert.match(board, /title="העברה — חשבון הבנק והאסמכתא"/);
  assert.match(js, /\/api\/priority\/payments\/paid\/detail\?key=/);
  assert.doesNotMatch(board, /data-p="q"/, 'בלי שדה חיפוש משלו — החיפוש האחד');
  for (const f of ['month', 'project', 'initiator']) assert.match(board, new RegExp(`<select data-p="${f}">`));
  assert.match(pay, /\/api\/priority\/payments\/paid\?\$\{paidQ\(\)\}&format=xlsx/);
});
