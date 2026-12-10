'use strict';
/**
 * 🧾 תשלומים בלי חשבונית ספק (‎server/priority/unbilled.js‎; "אפיון — מעקב אישורים ותשלומים.md" סעיף 15, 10.12.26): מהדוח "חשבוניות
 * פתוחות" — הוראות קבע ("הת"), העברות ("העב") והמחאות ("תשצ") שלא הותאמו, וחשבוניות ספק פתוחות ("רק לשייך"). ובמסך "סגירת חשבוניות".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const Reports = require('../../../server/integrations/priority-reports');
const Settings = require('../../../server/priority/priority-settings');
const U = require('../../../server/priority/unbilled');
const C = require('../../../server/priority/invoice-closing');

boot();
const CO = 'a160226';
const H = ['מזהה מובנה', 'תנועת היומן', 'פרטים', 'אסמכתא 2', 'אסמכתא 1', 'סוג תנועה', 'מט.', 'הפרש', 'סכום התשלום', 'סכום החשבונית', 'תאריך ערך', 'ת. חשבונית', 'חשבונית', 'סוג חש.'];
const tr = (cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
const line = (o) => tr(['', o.fnc ?? '', o.det ?? '', o.a2 ?? '', o.a1 ?? '', o.kind, 'ש"ח', o.left, o.pay ?? '', o.inv ?? '', o.date ?? '01/11/26', o.ivdate ?? '01/11/26', o.iv ?? '', '']);
// במבנה של הדוח האמיתי (נבדק 10.12.26 ב-a160226) — הנתונים מומצאים
const HTML = `<table>
<tr><td>חשבוניות פתוחות</td></tr>
<tr>${H.map((h) => `<th>${h}</th>`).join('')}</tr>
<tr><td colspan="14">חשבון: 600000, תאור חשבון: הוצאות לשלם ספקים</td></tr>
${line({ fnc: '25000510', kind: 'יפ', left: '446,387.68', inv: '446,387.68', date: '31/12/25' })}
<tr><td colspan="14">חשבון: 601265, תאור חשבון: איתוראן איתור ושליטה בע"מ</td></tr>
${line({ fnc: '26005925', kind: 'פ', left: '-33.43', pay: '33.43' })}
${line({ fnc: '26006774', kind: 'הת', left: '-74.01', pay: '74.01', det: 'איתוראן', date: '28/06/26' })}
${line({ fnc: '26002190', kind: 'הת', left: '-74.01', pay: '74.01', det: 'איתוראן', date: '28/11/26' })}
<tr><td colspan="14">חשבון: 613534, תאור חשבון: מידטק בע"מ</td></tr>
${line({ fnc: '26008000', kind: 'הת', left: '-5,812.00', pay: '5,812.00', date: '01/11/26' })}
${line({ fnc: '26008033', kind: 'העב', a1: 'BT26000377', left: '-5,812.00', pay: '5,812.00', date: '17/11/26' })}
${line({ fnc: '26008034', kind: 'העב', a1: 'BT26000377', left: '-100.00', pay: '100.00', date: '17/11/26' })}
${line({ fnc: '26008100', kind: 'חסמ', a1: 'GI26000539', a2: '9911', iv: 'GI26000539', left: '5,812.00', inv: '5,812.00', ivdate: '25/10/26' })}
<tr><td colspan="14">חשבון: 601603, תאור חשבון: צחר סטון</td></tr>
${line({ fnc: '26001965', kind: 'תשצ', a1: 'CH26000124', a2: '31519', left: '-1,770.00', pay: '1,770.00', date: '15/10/26' })}
${line({ fnc: '26001966', kind: 'תשצ', a1: 'CH26000125', a2: '31520', left: '-500.00', pay: '500.00', date: '15/03/25' })}
</table>`;

const reset = () => { D.run('DELETE FROM unbilled_payments'); D.run('DELETE FROM supplier_payments'); D.run('DELETE FROM payment_items'); D.setSetting(U.STATE, {}); };

test('parse — "הת" / "העב" / "תשצ" עם יתרה פתוחה; "פ" ו"יפ" — לא; אותה העברה בכמה שורות — אחת; חשבונית ספק פתוחה — GI', () => {
  const { payments, invoices } = U.parse(HTML);
  assert.deepEqual(payments.map((p) => [p.kind, p.ref, p.supname, p.amount]), [
    ['ST', '26006774', '601265', 74.01], ['ST', '26002190', '601265', 74.01], ['ST', '26008000', '613534', 5812],
    ['BT', 'BT26000377', '613534', 5912], ['CH', 'CH26000124', '601603', 1770], ['CH', 'CH26000125', '601603', 500]
  ]);
  const st = payments[0];
  assert.equal(st.supdes, 'איתוראן איתור ושליטה בע"מ');
  assert.equal(st.pay_date, '2026-06-28');
  assert.equal(payments[4].check_no, '31519', 'מספר ההמחאה');
  assert.deepEqual(invoices.map((x) => [x.ref, x.supname, x.amount, x.check_no, x.pay_date]), [['GI26000539', '613534', 5812, '9911', '2026-10-25']]);
});

test('sync — רק חברות אמיתיות, פעם ביום, ורק מתחילת החלון (המחאה מ-2025 — לא)', async (t) => {
  reset();
  const runs = [];
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => { runs.push([c, name]); return { html: HTML, empty: false }; });
  t.mock.method(Settings, 'companies', () => [{ code: CO }, { code: 'test11', test: true }]);
  const [r] = await U.sync({ now: '2026-12-10T08:00:00Z' });
  assert.deepEqual(r, { company: CO, payments: 5, invoices: 1 });
  assert.deepEqual(runs, [[CO, 'SUPNOTRECON']]);
  assert.equal(D.get("SELECT COUNT(*) n FROM unbilled_payments WHERE ref = 'CH26000125'").n, 0);
  await U.sync({ now: '2026-12-10T12:00:00Z' });
  assert.equal(runs.length, 1, 'באותו יום — לא שוב');
});

test('rows — הוראת קבע עם חשבונית פתוחה באותו סכום ("רק לשייך") ועם העברה באותו סכום ("לבדיקה"); מה שכבר בשורה של מסמך — לא פעמיים', async (t) => {
  reset();
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async () => ({ html: HTML, empty: false }));
  t.mock.method(Settings, 'companies', () => [{ code: CO }]);
  await U.sync({ now: '2026-12-10T08:00:00Z' });
  const list = U.rows([CO], { skip: new Set(['CH26000124']), link: (c, iv) => `L:${iv}` });
  assert.deepEqual(list.map((x) => x.docno).sort(), ['26002190', '26006774', '26008000', 'BT26000377']);
  const mid = list.find((x) => x.docno === '26008000');
  assert.equal(mid.ref, `pay:${CO}:ST:26008000:613534`);
  assert.deepEqual(mid.existing, [{ ivnum: 'GI26000539', booknum: '9911', amount: 5812, date: '2026-10-25', link: 'L:GI26000539' }]);
  assert.deepEqual(mid.twins, [], 'ההעברה היא 5,912 — לא אותו סכום');
  // העברה באותו סכום בדוח היומי (גם אם כבר הותאמה) — "לבדיקה"
  D.run("INSERT INTO supplier_payments (company, ref, supname, kind, gross, net, pay_date, updated_at) VALUES (?, 'BT26000400', '613534', 'BT', 5812, 5812, '2026-11-20', '')", CO);
  assert.deepEqual(U.rows([CO]).find((x) => x.docno === '26008000').twins, ['BT26000400']);
  assert.deepEqual(U.rows(['other']), [], 'חברה שאסור לראות');
  assert.equal(U.byRef(mid.ref).amount, 5812);
  assert.equal(U.byRef(`pay:${CO}:GI:GI26000539:613534`), null, 'חשבונית — לא תשלום');
  U.done(mid.ref);
  assert.equal(U.byRef(mid.ref), null);
});

test('🔗 סגירת חשבוניות — התשלומים בלי חשבונית במסך, בלי תזכורת לספק; תשלום של מסמך מהלוח — רק בשורת המסמך', async (t) => {
  reset();
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async () => ({ html: HTML, empty: false }));
  t.mock.method(Settings, 'companies', () => [{ code: CO }]);
  await U.sync({ now: '2026-12-10T08:00:00Z' });
  const data = { ref: `${CO}:receipt:GR1`, company: CO, type: 'receipt', docno: 'GR1', supplier: { code: '601603', name: 'צחר סטון' }, amount: 1770, date: '2026-10-01' };
  D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, data, first_seen, last_seen, stage_at, paid_at, payment_ref, paid_how, invoices)
    VALUES (?,1,?,?,?,'paid',1770,'2026-10-15',?,'x','x','x','2026-10-15','CH26000124','manual','[]')`, data.ref, CO, 'receipt', 'GR1', JSON.stringify(data));
  const rows = C.rows([CO], '2026-12-10');
  assert.deepEqual(rows.filter((x) => x.paymentRef === 'CH26000124').map((x) => x.ref), [data.ref]);
  const st = rows.find((x) => x.docno === '26006774');
  assert.equal(st.unbilled, true);
  assert.equal(st.payKind, 'ST');
  assert.equal(st.nag.on, false);
  assert.equal(st.days, 165);
});
