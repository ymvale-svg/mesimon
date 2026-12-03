'use strict';
/**
 * 💰 רשימת התשלומים מהדוחות (‎priority/payments-reports.js‎, 01.12.26): הדוח נותן את הרשימה וטביעת אצבע לכל מסמך, ומה-API
 * נקרא **רק** מסמך שחדש או שהשתנה. ושהדוח שנכשל מחזיר לקריאה המלאה מה-API.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Reports = require('../../../server/integrations/priority-reports');
const FromReports = require('../../../server/priority/payments-reports');
const Payments = require('../../../server/priority/payments');
const { RECEIPTS, PARTIALS } = require('../../fakes/priority-reports');

boot();
const clean = () => { D.run('DELETE FROM payment_items'); D.setSetting(FromReports.SKIP_KEY, {}); };
const stored = (company, type, docno, data) => D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at)
  VALUES (?, 1, ?, ?, ?, 'open', 100, '2026-12-15', '2026-12-15', '[]', ?, '2026-11-01', '2026-11-01', '2026-11-01')`,
`${company}:${type}:${docno}`, company, type, docno, JSON.stringify({ ref: `${company}:${type}:${docno}`, company, type, docno, amount: 100, ...data }));

/** דוח מזויף: ‎Map(docno → { key })‎ — מה שהדוח של פריוריטי "מראה" עכשיו */
const reportOf = (entries) => async () => new Map(entries.map(([docno, key]) => [docno, { key }]));
/** קריאה מזויפת של מסמך בודד מה-API — נרשמת */
function api(map = {}) {
  const calls = [];
  return { calls, fetchOne: async (c, docno) => { calls.push(docno); return map[docno] ?? null; } };
}
const toItem = (raw, company) => ({ ref: `${company}:receipt:${raw.DOCNO}`, company, type: 'receipt', docno: raw.DOCNO, amount: raw.TOTPRICE });

test('הדוח של הקבלות: מסמך = כל השורות שלו, רק "קבלות סחורה מספק", וטביעת אצבע = מספר השורות וסכומן', async (t) => {
  t.mock.method(Reports, 'run', async (company, name, { fields }) => {
    assert.equal(name, 'DOC_DEBIT_S');
    assert.equal(fields['רק בסטטוס סופי?'], 'Y');
    assert.equal(fields['מתאריך'], '2015-01-01', 'לא רק מתחילת השנה');
    return { html: RECEIPTS, empty: false };
  });
  const r = await FromReports.receipts('a160226');
  assert.deepEqual([...r.keys()], ['GR26000001', 'GR26000002'], 'ממחסן ערובה — לא');
  assert.deepEqual(r.get('GR26000001'), { lines: 2, sum: 1349.5, date: '2026-10-26', supplier: '600001', key: '2:1349.50' });
});

test('הדוח של החשבונות החלקיים: שורה בלי פרויקט — העמודות במקום; טביעת אצבע = סכום ותאריך', async (t) => {
  t.mock.method(Reports, 'run', async () => ({ html: PARTIALS, empty: false }));
  const r = await FromReports.partials('a160226');
  assert.deepEqual([...r.keys()], ['PC260000001', 'PC260000002']);
  assert.deepEqual(r.get('PC260000002'), { key: '205176.03:2026-09-30', amount: 205176.03, date: '2026-09-30', supplier: '604120' });
});

test('🎯 רק מה שחדש או השתנה נקרא מה-API: שמור ולא השתנה — מהשמור; חדש / השתנה — קריאה של המסמך הזה בלבד', async () => {
  clean();
  stored('a', 'receipt', 'GR1', { reportKey: '2:100.00' });     // לא השתנה
  stored('a', 'receipt', 'GR2', { reportKey: '1:50.00' });      // השתנה — שורה חויבה
  const { calls, fetchOne } = api({ GR2: { DOCNO: 'GR2', TOTPRICE: 30 }, GR3: { DOCNO: 'GR3', TOTPRICE: 70 } });
  const r = await FromReports.collect('a', 'receipt', { report: reportOf([['GR1', '2:100.00'], ['GR2', '1:30.00'], ['GR3', '1:70.00']]), fetchOne, toItem });
  assert.deepEqual(calls.sort(), ['GR2', 'GR3'], 'GR1 — בלי קריאה');
  assert.deepEqual(r.stats, { report: 3, kept: 1, fetched: 2, skipped: 0 });
  assert.deepEqual(r.items.map((i) => [i.docno, i.amount, i.reportKey]).sort(), [['GR1', 100, '2:100.00'], ['GR2', 30, '1:30.00'], ['GR3', 70, '1:70.00']]);
});

test('מעבר לדוחות: מסמך שנשמר מקריאה מלאה (בלי טביעת אצבע) — מאומץ בלי קריאה', async () => {
  clean();
  stored('a', 'receipt', 'GR1', {});
  const { calls, fetchOne } = api();
  const r = await FromReports.collect('a', 'receipt', { report: reportOf([['GR1', '1:10.00']]), fetchOne, toItem });
  assert.deepEqual(calls, []);
  assert.equal(r.items[0].reportKey, '1:10.00');
});

test('מסמך בדוח שלא עומד בתנאי (חשבון חלקי שעוד לא "אושרה") — נזכר; באותו יום לא נקרא שוב, ולמחרת — כן (אולי אושר)', async () => {
  clean();
  const { calls, fetchOne } = api();                              // ה-API: לא עומד בתנאי (‎null‎)
  const report = reportOf([['PC1', '500.00:2026-11-01']]);
  const hour = 3600000;
  const t0 = Date.parse('2026-12-01T07:30:00Z');                  // הרענון של הבוקר
  await FromReports.collect('a', 'partial', { report, fetchOne, toItem, now: t0 });
  await FromReports.collect('a', 'partial', { report, fetchOne, toItem, now: t0 + 5 * hour });
  assert.deepEqual(calls, ['PC1'], 'כניסה למסך באותו יום — לא שוב');
  await FromReports.collect('a', 'partial', { report: reportOf([['PC1', '600.00:2026-11-01']]), fetchOne, toItem, now: t0 + 6 * hour });
  assert.deepEqual(calls, ['PC1', 'PC1'], 'הסכום השתנה — מיד');
  // הרענון של הבוקר למחרת — גם אם הגיע מעט לפני שעברו 24 שעות
  await FromReports.collect('a', 'partial', { report: reportOf([['PC1', '600.00:2026-11-01']]), fetchOne, toItem, now: t0 + 6 * hour + 22 * hour });
  assert.equal(calls.length, 3, 'למחרת — שוב: חשבון שאושר נכנס לרשימה תוך יום, לא תוך 3 ימים');
});

test('הזיכרון של "לא עומד בתנאי" — לכל חברה וסוג בנפרד; מסמך שיצא מהדוח נשכח', async () => {
  clean();
  const { fetchOne } = api();
  await FromReports.collect('a', 'partial', { report: reportOf([['PC1', 'k']]), fetchOne, toItem, now: 1 });
  await FromReports.collect('b', 'partial', { report: reportOf([['PC9', 'k']]), fetchOne, toItem, now: 1 });
  assert.deepEqual(Object.keys(D.getSetting(FromReports.SKIP_KEY, {})).sort(), ['a:partial:PC1', 'b:partial:PC9']);
  await FromReports.collect('a', 'partial', { report: reportOf([]), fetchOne, toItem, now: 2 });
  assert.deepEqual(Object.keys(D.getSetting(FromReports.SKIP_KEY, {})), ['b:partial:PC9']);
});

test('רשימת התשלומים: קבלות וחשבונות חלקיים מהדוח; עסקאות — מה-API; הדוח נכשל — הקריאה המלאה מה-API', async (t) => {
  clean();
  const reads = [];
  Fakes.priority(t, {
    payReceipts: async (c, docno) => { reads.push(['receipts', c, docno ?? 'ALL']); return []; },
    payPartials: async (c, docno) => { reads.push(['partials', c, docno ?? 'ALL']); return []; },
    payDeals: async (c) => { reads.push(['deals', c, 'ALL']); return []; }
  });
  t.mock.method(FromReports, 'available', () => true);
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => {
    if (name === 'MEDR_PPCNOINVOICE') throw new Error('תקלה בדוח');
    return { html: RECEIPTS, empty: false };
  });
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  await Payments.collect(['a160226']);
  assert.deepEqual(reads.sort(), [
    ['deals', 'a160226', 'ALL'],                                   // עסקאות — תמיד מה-API
    ['partials', 'a160226', 'ALL'],                                // הדוח נכשל — הקריאה המלאה
    ['receipts', 'a160226', 'GR26000001'], ['receipts', 'a160226', 'GR26000002']   // מהדוח: רק החדשים, אחד-אחד
  ]);
});
