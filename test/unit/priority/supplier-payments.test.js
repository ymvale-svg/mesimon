'use strict';
/**
 * 💸 תשלומים לספקים מהדוח "תשלומים לספקים — פירוט" (‎server/priority/supplier-payments.js‎): העברות וגם המחאות, ניכוי במקור,
 * המחאה שבוטלה, והתשלומים בסכום (עד חצי שקל).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const SP = require('../../../server/priority/supplier-payments');

boot();
// כמו בדוח האמיתי (נבדק 01.12.26): כותרת, קבוצת ספק, שורות תשלום, וסיכום
const HTML = `<table>
<tr><td>מטבע</td><td>סכום כולל</td><td>ניכוי במקור</td><td>סכום לתשלום</td><td>ת.תשלום</td><td>מס. צ'ק/שובר</td><td>אמצעי תשלום</td><td>מספר התשלום</td><td>תאריך תעודה</td></tr>
<tr><td>מטבע: ש"ח</td></tr>
<tr><td>מס' ספק: 600101, שם ספק: לבנת סולושנס בע״מ</td></tr>
<tr><td>ש"ח</td><td>11,800.00</td><td>0.00</td><td>11,800.00</td><td>17/11/26</td><td></td><td>העברה בנקאית</td><td>BT26000360</td><td>17/11/26</td></tr>
<tr><td>ש"ח</td><td>11,800.00</td><td>0.00</td><td>11,800.00</td><td>סה"כ למס' ספק: 600101</td></tr>
<tr><td>מס' ספק: 601003, שם ספק: אלון גלזר</td></tr>
<tr><td>ש"ח</td><td>1.00</td><td>0.00</td><td>1.00</td><td>14/07/26</td><td>31404</td><td>המחאה</td><td>CH26000001</td><td>14/07/26</td></tr>
<tr><td>ש"ח</td><td>-1.00</td><td>0.00</td><td>-1.00</td><td>14/07/26</td><td>31404</td><td>המחאה</td><td>CH26000002</td><td>14/07/26</td></tr>
<tr><td>ש"ח</td><td>4,720.00</td><td>236.00</td><td>4,484.00</td><td>17/11/26</td><td>31500</td><td>המחאה</td><td>CH26000130</td><td>17/11/26</td></tr>
</table>`;

test('parse — העברות והמחאות, הספק מהקבוצה, ניכוי במקור; המחאה שבוטלה (שורה שלילית) — שתיהן יוצאות', () => {
  const l = SP.parse(HTML);
  assert.deepEqual(l.map((p) => [p.ref, p.supname, p.kind]), [['BT26000360', '600101', 'BT'], ['CH26000130', '601003', 'CH']]);
  assert.deepEqual({ gross: l[1].gross, wtax: l[1].wtax, net: l[1].net, date: l[1].pay_date, check: l[1].check_no }, { gross: 4720, wtax: 236, net: 4484, date: '2026-11-17', check: '31500' });
});

test('matching — לפי הסכום הכולל או הסכום לתשלום, סובלנות עיגול ₪2 (06.12.26)', () => {
  D.run('DELETE FROM supplier_payments');
  for (const p of SP.parse(HTML)) D.run(`INSERT INTO supplier_payments (company, ref, supname, kind, check_no, gross, wtax, net, pay_date, updated_at) VALUES ('a160226',?,?,?,?,?,?,?,?,?)`, p.ref, p.supname, p.kind, p.check_no, p.gross, p.wtax, p.net, p.pay_date, D.nowIso());
  assert.deepEqual(SP.matching('a160226', '601003', 4720.4).map((p) => p.ref), ['CH26000130'], 'הסכום הכולל — החשבונית לפני ניכוי במקור');
  assert.deepEqual(SP.matching('a160226', '601003', 4484).map((p) => p.ref), ['CH26000130']);
  assert.deepEqual(SP.matching('a160226', '601003', 4721.8).map((p) => p.ref), ['CH26000130'], '₪1.80 — עיגול');
  assert.deepEqual(SP.matching('a160226', '601003', 4722.1), []);
  assert.deepEqual(SP.matching('a160226', '600101', 0), []);
});

test('syncCompany — "משויך לחשבונית ספק" (‎invoiced‎) נשמר כשהדוח נקרא מחדש (סטטוס סופי, 06.12.26)', async (t) => {
  D.run('DELETE FROM supplier_payments');
  t.mock.method(require('../../../server/integrations/priority-reports'), 'run', async () => ({ html: HTML, empty: false }));
  await SP.syncCompany('a160226', '2026-12-01T10:00:00Z');
  D.run("UPDATE supplier_payments SET invoiced = 1 WHERE ref = 'CH26000130'");
  await SP.syncCompany('a160226', '2026-12-02T10:00:00Z');
  assert.deepEqual(D.all("SELECT ref, invoiced FROM supplier_payments ORDER BY ref").map((x) => [x.ref, x.invoiced]), [['BT26000360', 0], ['CH26000130', 1]]);
});

test('📅 החלון — מתחילת 2026 (06.12.26): הדוח נקרא מ-01.01.26; קריאה ישנה (חצי שנה) — נקראת מחדש מיד, בלי לחכות ליום הבא', async (t) => {
  assert.equal(SP.windowFrom('2026-12-06T10:00:00Z'), '2026-01-01');
  assert.equal(SP.windowFrom('2026-03-01T10:00:00Z'), '2025-09-02', 'חצי שנה אחורה — כשהיא מוקדמת יותר');
  D.run('DELETE FROM supplier_payments');
  const Reports = require('../../../server/integrations/priority-reports');
  const runs = [];
  t.mock.method(Reports, 'run', async (c, name, o) => { runs.push([c, name, o.fields['מתאריך']]); return { html: HTML, empty: false }; });
  t.mock.method(Reports, 'available', () => true);
  const Settings = require('../../../server/priority/priority-settings');
  t.mock.method(Settings, 'companies', () => [{ code: 'a160226' }]);
  t.mock.method(Reports, 'bankChecks', async () => []);
  // נקרא היום, אבל מחצי שנה אחורה (לפני השינוי) — נקרא שוב
  D.setSetting(SP.STATE, { a160226: '2026-12-06T08:00:00Z' });
  await SP.sync({ now: '2026-12-06T10:00:00Z' });
  assert.deepEqual(runs, [['a160226', 'SUPPAYMENT2', '2026-01-01']]);
  assert.equal(D.getSetting(SP.STATE, {}).from.a160226, '2026-01-01');
  // עכשיו מכוסה — לא שוב באותו יום
  await SP.sync({ now: '2026-12-06T11:00:00Z' });
  assert.equal(runs.length, 1);
});
