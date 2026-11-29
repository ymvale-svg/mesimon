'use strict';
/**
 * ה-Web SDK של פריוריטי (‎server/integrations/priority-sdk.js‎): התחליפים לתלויות של הספרייה, שלבי הפעולה,
 * ובעיקר כלל הבטיחות — פעולה רק על השורה של המסמך המבוקש. בלי רשת: ‎fetch‎ ומסכים מזויפים.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Sdk = require('../../../server/integrations/priority-sdk');
const Priority = require('../../../server/integrations/priority');

// ---------------------------------------------------------------------------
// ‎FetchXhr‎ — ה-XMLHttpRequest שהספרייה מקבלת
// ---------------------------------------------------------------------------

const xhrDone = (x) => new Promise((resolve) => { x.onreadystatechange = () => x.readyState === 4 && resolve(); });

test('FetchXhr: שולח דרך fetch עם השיטה, הכותרות והגוף, ומחזיר status ו-responseText', async (t) => {
  let seen = null;
  t.mock.method(globalThis, 'fetch', async (url, init) => { seen = { url, ...init }; return new Response('<LoginResult>ok</LoginResult>', { status: 200 }); });
  const x = new Sdk._FetchXhr();
  x.open('POST', 'https://p.example/wcf/service.svc');
  x.setRequestHeader('Content-Type', 'text/plain; charset=utf-8');
  const done = xhrDone(x);
  x.send('<Login/>');
  await done;
  assert.equal(seen.url, 'https://p.example/wcf/service.svc');
  assert.equal(seen.method, 'POST');
  assert.equal(seen.body, '<Login/>');
  assert.equal(seen.headers['Content-Type'], 'text/plain; charset=utf-8');
  assert.equal(x.readyState, 4);
  assert.equal(x.status, 200);
  assert.equal(x.responseText, '<LoginResult>ok</LoginResult>');
});

test('FetchXhr: תקלת רשת — status 0 (הספרייה מתרגמת ל"תקלת תקשורת"), ולא זריקה', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('ECONNRESET'); });
  const x = new Sdk._FetchXhr();
  x.open('POST', 'https://p.example/x.svc');
  const done = xhrDone(x);
  x.send('');
  await done;
  assert.equal(x.readyState, 4);
  assert.equal(x.status, 0);
});

test('הספרייה נטענת מ-server/vendor עם התחליפים — בלי xhr2 / base-64 / moment-timezone, ובלי פנייה לרשת', () => {
  const P = Sdk._load();
  for (const fn of ['login', 'formStart', 'procStart']) assert.equal(typeof P[fn], 'function', fn);
});

test('הכתובת של ה-SDK מסתיימת ב-.svc — אחרת הספרייה מוסיפה /wcf/wcf/Service.svc, שאינו קיים אצלנו', () => {
  assert.equal(Sdk.sdkUrl('p.priority-connect.online'), 'https://p.priority-connect.online/wcf/service.svc');
});

// ---------------------------------------------------------------------------
// כלל הבטיחות: השורה הפעילה היא המסמך המבוקש
// ---------------------------------------------------------------------------

function fakeForm(rows) {
  const calls = [];
  return {
    calls,
    name: 'DOCUMENTS_P',
    setSearchFilter: async (f) => { calls.push(['filter', f.QueryValues[0].fromval]); },
    getRows: async () => ({ DOCUMENTS_P: rows }),
    setActiveRow: async (n) => { calls.push(['active', n]); }
  };
}

test('openRow: מסנן לפי המספר ומפעיל את השורה שבה המספר הזה בדיוק', async () => {
  const f = fakeForm({ 1: { DOCNO: 'GR26000019' }, 2: { DOCNO: 'GR26000082' } });
  const row = await Sdk._openRow(f, 'DOCNO', 'GR26000082');
  assert.equal(row.DOCNO, 'GR26000082');
  assert.deepEqual(f.calls, [['filter', 'GR26000082'], ['active', 2]]);
});

test('openRow: המסך החזיר מסמך אחר (כמו אחרי saveRow ב-29.11.26) — זורק, ולא מפעיל אף שורה', async () => {
  const f = fakeForm({ 1: { DOCNO: 'GR26000019' } });
  await assert.rejects(Sdk._openRow(f, 'DOCNO', 'GR26000082'), /GR26000082 לא נמצא/);
  assert.ok(!f.calls.some((c) => c[0] === 'active'));
});

// ---------------------------------------------------------------------------
// שלבי הפעולה
// ---------------------------------------------------------------------------

/** פעולה מזויפת: ‎steps‎ — השלבים לפי הסדר; כל קריאה של ‎proc‎ נרשמת ומקדמת לשלב הבא */
function fakeProc(steps) {
  const calls = [];
  let i = 0;
  const next = (name) => async (...a) => { calls.push([name, ...a]); return { ...steps[++i], proc }; };
  const proc = { documentOptions: next('documentOptions'), reportOptions: next('reportOptions'), continueProc: next('continueProc'), message: next('message'), cancel: async () => { calls.push(['cancel']); } };
  return { first: { ...steps[0], proc }, calls };
}

const FORMATS = [{ title: 'Self Service', format: -5, selected: 0 }, { title: 'עם תאור מוצר מורחב', format: -1, selected: 1 }, { title: 'רגילה', format: -3, selected: 0 }];

test('הדפסה: documentOptions (ברירת המחדל של פריוריטי, PDF) ← displayUrl ← end — מחזיר את הקבצים', async () => {
  const { first, calls } = fakeProc([
    { type: 'documentOptions', formats: FORMATS, pdf: 0 },
    { type: 'displayUrl', Urls: [{ url: 'https://p/x.pdf', datauri: 'data:application/pdf;base64,JVBERg==' }] },
    { type: 'end' }
  ]);
  const urls = await Sdk._drive(first);
  assert.deepEqual(calls[0], ['documentOptions', 1, -1, 1], 'הפורמט המסומן, ו-PDF (לא HTML)');
  assert.equal(urls.length, 1);
  const file = await Sdk._fileOf(urls[0]);
  assert.equal(file.mime, 'application/pdf');
  assert.equal(file.buf.toString(), '%PDF');
});

test('הדפסה: פורמט לפי שם ("רגילה")', () => {
  assert.equal(Sdk._pickFormat(FORMATS, 'רגילה'), -3);
  assert.equal(Sdk._pickFormat(FORMATS), -1);
  assert.equal(Sdk._pickFormat([]), -1);
});

test('שאלת אישור באמצע פעולה — בלי confirm לא מאשרים: מבטלים את הפעולה וזורקים', async () => {
  const { first, calls } = fakeProc([{ type: 'message', messagetype: 'warning', message: 'פעולה זו תגרום למחיקה. להמשיך?' }, { type: 'end' }]);
  await assert.rejects(Sdk._drive(first), /ביקשה אישור: פעולה זו תגרום למחיקה/);
  assert.deepEqual(calls, [['cancel']]);
});

test('שלב שדורש קלט (inputFields) — עוצרים ולא ממשיכים בעיוורון', async () => {
  const { first, calls } = fakeProc([{ type: 'inputFields' }]);
  await assert.rejects(Sdk._drive(first), /שדורש קלט \(inputFields\)/);
  assert.deepEqual(calls, [['cancel']]);
});

// ---------------------------------------------------------------------------
// ‎Priority.printReceipt‎ — השמירה על החברות לפני כל פנייה
// ---------------------------------------------------------------------------

test('printReceipt: בלי חיבור מוגדר — שגיאה ברורה, בלי לטעון את הספרייה ובלי רשת', async () => {
  assert.throws(() => Priority.printReceipt('test11', 'GR26000019'), /החיבור לפריוריטי אינו מוגדר/);
});

test('printReceipt: חברה שהבוט לא מכיר — נחסם לפני כל פנייה', async (t) => {
  t.mock.method(Priority, 'isEnabled', () => true);
  process.env.PRIORITY_USER = 'u'; process.env.PRIORITY_PASSWORD = 'p';
  t.after(() => { delete process.env.PRIORITY_USER; delete process.env.PRIORITY_PASSWORD; });
  assert.throws(() => Priority.printReceipt('nosuch1', 'GR1'), /nosuch1 אינה פתוחה לבוט/);
});
