'use strict';
/**
 * 🚗 פיצול חשבונית רכב לפי עובד — החלק הטהור: מספרי רישוי, מע"מ, הפיצול (עיגול, חצי-חצי, לבדיקה, לא משויך, כללי),
 * ו"מי החזיק ברכב" מתוך היומן. "תוכנית — יומן תחלופת רכבים ופיצול חשבוניות רכב (17.12.26).md".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { Plates, Vat, InvoiceSplit, VehicleHolders } = require('../../../server/fleet');

test('מספר רישוי: 7 או 8 ספרות, בכל כתיב; עיצוב לפי האורך', () => {
  assert.equal(Plates.normalize('12-345-67'), '1234567');
  assert.equal(Plates.normalize(' 123 45 678 '), '12345678');
  assert.equal(Plates.normalize('12345'), null);
  assert.equal(Plates.normalize(''), null);
  assert.equal(Plates.format('1234567'), '12-345-67');
  assert.equal(Plates.format('12345678'), '123-45-678');
});

test('מע"מ לפי יום החיוב: 17% עד 2024, 18% מ-2025', () => {
  assert.equal(Vat.rateOn('2024-12-31'), 0.17);
  assert.equal(Vat.rateOn('2025-01-01'), 0.18);
  assert.equal(Vat.netOf(118, '2026-03-01'), 100);
  assert.equal(Vat.netOf(117, '2024-06-01'), 100);
});

const emp = (id, name) => ({ id, name, code: `E${id}`, left: false });
const A = { id: '1', name: 'אבי כהן', code: 'E1', left: false };
const B = { id: '2', name: 'בני לוי', code: 'E2', left: false };

test('פיצול: סכום לכל עובד לפני מע"מ, בלי תאריכים; רכב בלי תשובה — "לא משויך" עם טווח', () => {
  const lines = [
    { plate: '1234567', date: '2026-11-03', net: 10 },
    { plate: '1234567', date: '2026-11-04', net: 5.5 },
    { plate: '7654321', date: '2026-11-05', net: 20 },
    { plate: '1111111', date: '2026-11-02', net: 3 },
    { plate: '1111111', date: '2026-11-20', net: 4 }
  ];
  const answers = {
    '1234567|2026-11-03': { status: 'ok', employee: A },
    '1234567|2026-11-04': { status: 'ok', employee: A },
    '7654321|2026-11-05': { status: 'ok', employee: B }
  };
  const r = InvoiceSplit.split({ lines, answers, fees: [{ desc: 'דמי מנוי', net: 2 }], totalNet: 44.5 });
  assert.deepEqual(r.employees.map((e) => [e.name, e.net, e.plates]), [['אבי כהן', 15.5, ['12-345-67']], ['בני לוי', 20, ['76-543-21']]]);
  assert.equal(r.employees[0].vat, 2.79);
  assert.equal(r.unassigned.length, 1);
  assert.deepEqual([r.unassigned[0].plate, r.unassigned[0].net, r.unassigned[0].from, r.unassigned[0].to, r.unassigned[0].count], ['11-111-11', 7, '2026-11-02', '2026-11-20', 2]);
  assert.equal(r.general[0].net, 2);
  assert.equal(r.totals.net, 44.5);
  assert.equal(r.sumOk, true);
  assert.equal(r.ready, false);
  assert.ok(!('date' in r.employees[0]), 'אין תאריך בשורת עובד');
});

test('פער של אגורות מול סכום החשבונית — לשורה הגדולה; פער גדול — מסומן ולא מתוקן', () => {
  const lines = [{ plate: '1234567', date: '2026-11-03', net: 10 }, { plate: '7654321', date: '2026-11-03', net: 3 }];
  const answers = { '1234567|2026-11-03': { status: 'ok', employee: A }, '7654321|2026-11-03': { status: 'ok', employee: B } };
  const r = InvoiceSplit.split({ lines, answers, totalNet: 13.02 });
  assert.equal(r.sumOk, true);
  assert.equal(r.employees.find((e) => e.id === '1').net, 10.02);
  const far = InvoiceSplit.split({ lines, answers, totalNet: 20 });
  assert.equal(far.sumOk, false);
  assert.equal(far.totals.net, 13);
});

test('יום החלפה: "לבדיקה" עד שבוחרים; בחירה בעובד או חצי-חצי (אגורה עודפת לראשון)', () => {
  const lines = [{ plate: '1234567', date: '2026-11-10', net: 10.01 }];
  const k = InvoiceSplit.keyOf('12-345-67', '2026-11-10');
  const answers = { [k]: { status: 'ambiguous', candidates: [A, B] } };
  const open = InvoiceSplit.split({ lines, answers });
  assert.equal(open.check.length, 1);
  assert.equal(open.check[0].key, k);
  assert.equal(open.ready, false);
  const picked = InvoiceSplit.split({ lines, answers, choices: { [k]: '2' } });
  assert.deepEqual(picked.employees.map((e) => [e.name, e.net]), [['בני לוי', 10.01]]);
  assert.equal(picked.ready, true);
  const half = InvoiceSplit.split({ lines, answers, choices: { [k]: 'half' } });
  assert.deepEqual(half.employees.map((e) => [e.id, e.net]).sort(), [['1', 5.01], ['2', 5]]);
  assert.equal(half.totals.net, 10.01);
});

test('שורה בלי מספר רכב תקין — ל"כללי", לא נעלמת', () => {
  const r = InvoiceSplit.split({ lines: [{ plate: 'abc', date: '2026-11-01', net: 4 }] });
  assert.equal(r.general.length, 1);
  assert.match(r.general[0].desc, /abc/);
  assert.equal(r.totals.net, 4);
});

test('זוגות לשאלה: כל (רכב, תאריך) פעם אחת', () => {
  const pairs = InvoiceSplit.pairsOf([
    { plate: '12-345-67', date: '2026-11-01' }, { plate: '1234567', date: '2026-11-01' }, { plate: '1234567', date: '2026-11-02' }, { plate: 'x', date: '2026-11-02' }
  ]);
  assert.deepEqual(pairs.map((p) => `${p.plate}|${p.date}`), ['1234567|2026-11-01', '1234567|2026-11-02']);
});

test('אקסל לפי עובד: עובדים, לא משויך, לבדיקה, כללי וסה"כ', () => {
  const r = InvoiceSplit.split({ lines: [{ plate: '1234567', date: '2026-11-01', net: 10 }], answers: { '1234567|2026-11-01': { status: 'ok', employee: A } } });
  const rows = InvoiceSplit.sheetRows(r, { supplier: 'פנגו', number: '55', period: '11/2026' });
  assert.match(rows[0][0], /פנגו · חשבונית 55/);
  assert.deepEqual(rows[2], ['אבי כהן', 'E1', '12-345-67', 10, 1.8, 11.8]);
  assert.deepEqual(rows.at(-1), ['סה"כ', '', '', 10, 1.8, 11.8]);
});

test('מי החזיק ברכב: לפי התאריך ביומן; יום מסירה — לא חד-משמעי; שורה מבוטלת לא נספרת', () => {
  const pairs = [{ plate: '1234567', date: '2026-11-05' }, { plate: '1234567', date: '2026-11-10' }, { plate: '1234567', date: '2026-11-20' }, { plate: '9999999', date: '2026-11-05' }];
  const log = [
    { license_plate: '12-345-67', employee_id: 1, start_date: '2026-01-01', end_date: '2026-11-10', kind: 'permanent' },
    { license_plate: '1234567', employee_id: 2, start_date: '2026-11-10', end_date: null, kind: 'permanent' },
    { license_plate: '1234567', employee_id: 3, start_date: '2026-11-01', end_date: '2026-11-30', status: 'void' }
  ];
  const emps = new Map([['1', emp('1', 'אבי')], ['2', emp('2', 'בני')], ['3', emp('3', 'גדי')]]);
  const a = VehicleHolders.resolve(pairs, log, emps, 'log');
  assert.equal(a['1234567|2026-11-05'].status, 'ok');
  assert.equal(a['1234567|2026-11-05'].employee.name, 'אבי');
  assert.equal(a['1234567|2026-11-10'].status, 'ambiguous');
  assert.deepEqual(a['1234567|2026-11-10'].candidates.map((c) => c.name), ['אבי', 'בני']);
  assert.equal(a['1234567|2026-11-20'].employee.name, 'בני');
  assert.equal(a['9999999|2026-11-05'].status, 'none');
});
