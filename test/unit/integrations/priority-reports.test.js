'use strict';
/**
 * 📄 דוחות מפריוריטי דרך ה-Web SDK (‎integrations/priority-reports.js‎): פענוח הטבלה, ההרצה מול ספרייה מזויפת (שדות לפי
 * כותרת, דוח ריק, שגיאה), ורשימת הדוחות המותרים. בלי רשת — הספרייה מוזרקת (‎_setSdk‎).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Reports = require('../../../server/integrations/priority-reports');
const Priority = require('../../../server/integrations/priority');

const { RECEIPTS } = require('../../fakes/priority-reports');

/** ספרייה מזויפת: ‎steps‎ — השלבים שהתוכנית עוברת; נרשם מה נשלח בכל שלב */
function fakeSdk(steps) {
  const log = { logins: [], started: [], inputs: [] };
  let i = 0;
  const next = () => Promise.resolve({ ...steps[i++], proc });
  const proc = {
    inputFields: (ok, r) => { log.inputs.push(r.EditFields); return next(); },
    message: () => next(), continueProc: () => next(), cancel: () => Promise.resolve({ type: 'end' }),
    inputOptions: () => next(), reportOptions: () => next()
  };
  return {
    log,
    sdk: {
      login: async (cfg) => { log.logins.push(cfg); },
      procStart: async (name, type, _p, company) => { log.started.push({ name, type, company }); i = 0; return next(); }
    }
  };
}
const html64 = (h) => `data:text/html;base64,${Buffer.from(`﻿${h}`).toString('base64')}`;
function connected(t) {
  t.after(() => { Priority.configure(null); Reports._setSdk(undefined); });
  Priority.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'API', password: 'PAT' }) });
}

test('הטבלה: שורת הכותרת לפי העמודות, רשומות בשמות העמודות, ושורת הספק כקבוצה', () => {
  const t = Reports.table(RECEIPTS, ["מס' תעודה", 'סוג תעודה']);
  assert.equal(t.rows.length, 4, 'שורות "סה"כ" — לא');
  assert.equal(t.rows[0]["מס' תעודה"], 'GR26000001');
  assert.equal(t.rows[0]._group, 'מס\' ספק: 600001, ספק: ספק א" בע"מ');
  assert.equal(t.rows[2]._group, "מס' ספק: 600002, ספק: ספק ב");
  assert.equal(Reports.number(t.rows[0]['מחיר בשקלים']), 1250.5);
  assert.equal(Reports.isoDate(t.rows[0]['תאריך']), '2026-10-26');
  assert.deepEqual(Reports.table(RECEIPTS, ['אין כזו']).rows, [], 'כותרת שלא נמצאה — אין שורות');
});

test('הרצה: התחברות בכתובת ‎/wcf/service.svc‎, השדות לפי הכותרת (שדה שלא נמסר — ריק), והדוח מתוך ‎datauri‎', async (t) => {
  connected(t);
  const { sdk, log } = fakeSdk([
    { type: 'inputFields', input: { EditFields: [{ field: 1, title: 'מתאריך', value: '2026-01-01' }, { field: 2, title: 'מחיר', value: 'שמור מקודם' }] } },
    { type: 'displayUrl', Urls: [{ url: 'https://x/y.htm', datauri: html64('<table><tr><td>ok</td></tr></table>') }] },
    { type: 'end' }
  ]);
  Reports._setSdk(sdk);
  const r = await Reports.run('test11', 'DOC_DEBIT_S', { fields: { 'מתאריך': '2015-01-01' } });
  assert.equal(r.empty, false);
  assert.match(r.html, /<td>ok<\/td>/);
  assert.equal(log.logins[0].url, 'https://prio.test/wcf/service.svc');
  assert.equal(log.logins[0].tabulaini, 'x.ini');
  assert.deepEqual(log.started, [{ name: 'DOC_DEBIT_S', type: 'P', company: 'test11' }]);
  assert.deepEqual(log.inputs[0].map((f) => [f.field, f.value]), [[1, '2015-01-01'], [2, '']], 'לא ערך שנשמר מהרצה קודמת');
});

test('"דו"ח ריק" — ‎empty‎; הודעת שגיאה אחרת — נזרקת', async (t) => {
  connected(t);
  Reports._setSdk(fakeSdk([{ type: 'message', messagetype: 'error', message: 'דו"ח ריק' }]).sdk);
  assert.deepEqual(await Reports.run('test11', 'NOINVDINV'), { html: '', empty: true });
  Reports._setSdk(fakeSdk([{ type: 'message', messagetype: 'error', message: 'אין הרשאה לתוכנית' }]).sdk);
  await assert.rejects(() => Reports.run('test11', 'NOINVDINV'), /אין הרשאה לתוכנית/);
});

test('🔒 רק דוחות מהרשימה — תוכנית אחרת (גם כזו שמעדכנת נתונים) לא רצה', async (t) => {
  connected(t);
  const { sdk, log } = fakeSdk([{ type: 'end' }]);
  Reports._setSdk(sdk);
  await assert.rejects(() => Reports.run('test11', 'CLOSEDIVS'), /אינו ברשימת הדוחות המותרים/);
  assert.deepEqual(log.started, []);
});

test('בלי הספרייה או בלי חיבור — לא זמין, וההרצה נדחית', async (t) => {
  connected(t);
  Reports._setSdk(null);
  assert.equal(Reports.available(), false);
  await assert.rejects(() => Reports.run('test11', 'DOC_DEBIT_S'), /אינם זמינים/);
  Reports._setSdk(fakeSdk([]).sdk);
  assert.equal(Reports.available(), true);
  Priority.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: '', password: '' }) });
  assert.equal(Reports.available(), false);
});


// ---------------------------------------------------------------- ⚙️ פעולה ממסך (02.12.26)
function fakeForm(steps, { found = true } = {}) {
  const log = { filters: [], active: [], started: [], options: [] };
  let i = 0;
  const next = () => Promise.resolve(steps[i] ? { ...steps[i++], proc } : { type: 'end' });
  const proc = { message: () => next(), continueProc: () => next(), cancel: async () => {}, inputOptions: (ok, id) => { log.options.push(id); return next(); } };
  const form = {
    setSearchFilter: async (f) => { log.filters.push(f); }, getRows: async () => (found ? { PINVOICES: { 1: { IVNUM: 'T1' } } } : { PINVOICES: {} }),
    setActiveRow: async (n) => { log.active.push(n); }, activateStart: async (e, type) => { log.started.push(`${e}.${type}`); return next(); },
    activateEnd: async () => {}, endCurrentForm: async () => {}
  };
  return { log, sdk: { login: async () => {}, formStart: async (name, onMsg) => { form.onMsg = onMsg; return form; } } };
}

test('activate — רק פעולה מהרשימה ובחברה פתוחה לכתיבה; השורה לפי המפתח, תשובה לשאלה, והודעות פריוריטי חוזרות', async (t) => {
  t.after(() => { Priority.configure(null); Reports._setSdk(undefined); });
  Priority.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'API', password: 'PAT' }), writable: () => ['test11'] });
  const { sdk, log } = fakeForm([{ type: 'inputOptions' }, { type: 'message', messagetype: 'information', message: 'ההקצאה אומתה' }, { type: 'end' }]);
  Reports._setSdk(sdk);
  await assert.rejects(() => Reports.activate('test11', 'PINVOICES', 'IVNUM', 'T1', 'DELCIV'), /אינה ברשימת/);
  await assert.rejects(() => Reports.activate('a160226', 'PINVOICES', 'IVNUM', 'T1', 'GETCONFNUMPUR'), /אינה פתוחה לכתיבה/);
  const r = await Reports.activate('test11', 'PINVOICES', 'IVNUM', 'T1', 'GETCONFNUMPUR');
  assert.deepEqual(r.messages, [{ type: 'information', text: 'ההקצאה אומתה' }]);
  assert.equal(log.filters[0].QueryValues[0].fromval, 'T1');
  assert.deepEqual(log.started, ['GETCONFNUMPUR.P']);
  assert.deepEqual(log.options, [1], '"לקבל פירוט" — לא');
});

test('activate — השורה לא נמצאה: שגיאה, בלי להפעיל', async (t) => {
  t.after(() => { Priority.configure(null); Reports._setSdk(undefined); });
  Priority.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'API', password: 'PAT' }), writable: () => ['test11'] });
  const { sdk, log } = fakeForm([], { found: false });
  Reports._setSdk(sdk);
  await assert.rejects(() => Reports.activate('test11', 'PINVOICES', 'IVNUM', 'NOPE', 'GETCONFNUMPUR'), /לא נמצא/);
  assert.deepEqual(log.started, []);
});

test('🏦 דפי הבנק (07.12.26): ‎BANKPAGES‎ מתאריך, בכל דף רק "משיכת ש…", מספר ההמחאה מהאסמכתא בלי אפסים, מכל החשבונות; בלי כתיבה', async (t) => {
  connected(t);
  const log = { filters: [], active: [], writes: 0 };
  const PAGES = { 1: { CASHNAME: '91012742', CURDATE: '2026-11-19' }, 2: { CASHNAME: '9106212043', CURDATE: '2026-11-20' } };
  const LINES = {
    1: { 1: { DETAILS: 'משיכת שק 31545', REF: '0031545', DEBIT: '25,795.66', CURDATE: '2026-11-19' }, 2: { DETAILS: 'עמלת העברה', REF: '1', DEBIT: '5.00' } },
    2: { 1: { DETAILS: 'משיכת שיק', REF: '', DEBIT: '100.00', CURDATE: '' } }
  };
  let active = 0;
  const form = (rows, name, sub) => ({
    setSearchFilter: async (f) => { log.filters.push([name, f.QueryValues[0].field, f.QueryValues[0].fromval]); },
    // קבוצה אחת: מ-‎from‎ ועד הסוף; אחריה — ריק
    getRows: async (from) => ({ [name]: Object.fromEntries(Object.entries(rows()).filter(([k]) => Number(k) >= from)) }),
    setActiveRow: async (i) => { active = i; log.active.push(i); },
    startSubForm: async () => sub(),
    setFieldValue: async () => { log.writes++; }, saveRow: async () => { log.writes++; },
    endCurrentForm: async () => {}
  });
  Reports._setSdk({
    login: async () => {},
    formStart: async (name) => form(() => PAGES, name, () => form(() => LINES[active], 'BANKLINES'))
  });
  const list = await Reports.bankChecks('a160226', '2026-11-01');
  assert.deepEqual(log.filters, [['BANKPAGES', 'CURDATE', '2026-11-01'], ['BANKLINES', 'DETAILS', 'משיכת ש*'], ['BANKLINES', 'DETAILS', 'משיכת ש*']]);
  assert.deepEqual(list, [{ check: '31545', date: '2026-11-19', amount: 25795.66, account: '91012742' }], 'שורה בלי מספר — לא; עמלה — לא');
  assert.equal(log.writes, 0);
  assert.equal(Reports.checkOfLine({ DETAILS: "משיכת צ'ק 777", REF: '' }), '777');
  assert.equal(Reports.checkOfLine({ DETAILS: 'שיקים מסניף 04', REF: '0001008' }), '', 'המחאה שהתקבלה — לא');
});

// ---------------------------------------------------------------- 🏦 כרטיס ספק — כספים (06.12.26)
test('supplierCard — "ספקים - כספים" לפי מספר הספק: הניכוי במקור וחשבונות הבנק (ברירת המחדל מסומנת); קריאה בלבד', async (t) => {
  t.after(() => { Priority.configure(null); Reports._setSdk(undefined); });
  Priority.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'API', password: 'PAT' }) });
  const log = { forms: [], subs: [], filters: [] };
  const sub = { getRows: async () => ({ ACCOUNTBANK: { 1: { BANKCODE: '12', BANKNAME: 'הפועלים', BRANCH: '736', PAYACCOUNT: '595558', DEFAULTFLAG: 'Y' }, 2: { BANKCODE: '20', BRANCH: '1', PAYACCOUNT: '' } } }), endCurrentForm: async () => {} };
  const form = {
    setSearchFilter: async (f) => { log.filters.push(f); }, getRows: async () => ({ FNCSUP: { 1: { SUPNAME: '603117', WTAXPERCENT: '5.00', WTAXEDATE: '2026-12-31T00:00:00Z' } } }),
    setActiveRow: async () => {}, startSubForm: async (name) => { log.subs.push(name); return sub; }, endCurrentForm: async () => {},
    activateStart: async () => { throw new Error('קריאה בלבד'); }
  };
  Reports._setSdk({ login: async () => {}, formStart: async (name) => { log.forms.push(name); return form; } });
  const c = await Reports.supplierCard('a160226', '603117');
  assert.deepEqual(log.forms, ['FNCSUP']);
  assert.deepEqual(log.subs, ['ACCOUNTBANK']);
  assert.equal(log.filters[0].QueryValues[0].fromval, '603117');
  assert.deepEqual(c, { supname: '603117', wtax: 5, wtaxUntil: '2026-12-31', banks: [{ bank: '12', bankName: 'הפועלים', branch: '736', account: '595558', main: true }] });
});

test('סגירת העברה / המחאה ברשימת הפעולות המותרות (‎CLOSEQIV‎ / ‎CLOSEHIV‎)', () => {
  assert.ok(Reports.ACTIONS['QINVOICES:CLOSEQIV']);
  assert.ok(Reports.ACTIONS['HINVOICES:CLOSEHIV']);
});
