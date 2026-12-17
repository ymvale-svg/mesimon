'use strict';
/**
 * קבלת סחורה מקצה לקצה: העובד מדבר עם הבוט (‎handleDirect‎), ה-AI ופריוריטי מזויפים.
 * בודק את כללי השיחה של CLAUDE.md: כפתורים (עד 3, הכיתוב הוא התשובה), ברירות מחדל של המשתמש,
 * רמז מהמסמך גובר על ברירת המחדל, ביטול טיוטא רק אחרי "כן, לבטל 🗑️", 👍 = כן — ושאין כתיבה לחברה סגורה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const Prefs = require('../../../server/priority/priority-prefs');
const { BTN } = require('../../../server/whatsapp/wa-ui');
const GR = require('../../../server/priority/goods-receipt');

H.setup();

const PROJECTS = [
  { code: 'PR1', des: 'אלעד 49 צפון', warehouse: 'W1' },
  { code: 'PR2', des: 'נהריה מגרש 12', warehouse: 'W2' }
];
const WAREHOUSES = [{ code: 'W1', name: 'מחסן אלעד' }, { code: 'W2', name: 'מחסן נהריה' }, { code: 'Main', name: 'ראשי' }];

/** מסמך כפי שה-AI קורא אותו (‎EXTRACT_SCHEMA‎). ח.פ. הנמען — אשל הירדן יזום ובנין (a160226, עותק הבדיקה test11) */
function doc(o = {}) {
  return {
    doc_type: 'delivery_note', doc_label: 'תעודת משלוח', recipient_name: 'אשל הירדן יזום ובנין', recipient_vat: '512061185', other_ids: [],
    supplier_name: 'בטון הצפון', supplier_vat: '', doc_number: '5501', po_number: '', supplier_order_ref: '',
    date: '2026-11-09', doc_date: '2026-11-09', delivery_place: '', project_hint: '', purchase_type: 'site',
    lines: [{ description: 'בטון ב-30', supplier_code: '', qty: 5, unit: 'קוב', unit_price: 200, discount_pct: 0, line_total: 1000, handwritten: '', unclear: false, options: [] }],
    totals: { subtotal: 1000, doc_discount_pct: 0, doc_discount: 0, before_vat: 1000, vat: 180, total: 1180 },
    warnings: [],
    ...o
  };
}

/** פריוריטי מזויף: קריאות של חברה עם ספק אחד, שני פרויקטים, בלי הזמנות פתוחות. ‎status‎ — הסטטוס של ה-GR */
function priority(t, { status = 'טיוטא', reads = {}, writes = {} } = {}) {
  const state = { status, head: null };
  const pr = H.Fakes.priority(t, {
    findSuppliers: async () => ({ list: [{ SUPNAME: 'S100', SUPDES: 'בטון הצפון' }], by: 'name' }),
    findReceiptByBooknum: async () => null,
    openOrders: async () => [],
    getOrder: async () => null,
    findPartExact: async (c, des) => ({ PARTNAME: 'B-30', PARTDES: des, BUD_SUBCHAPTERNAME: '20', BUD_SUBCHAPTERDES: 'שלד', BUD_SUBTOPICNAME: '20-10', BUD_SUBTOPICDES: 'בטון' }),
    supplierHistory: async () => [],
    recentLines: async () => [],
    generalCoding: async () => null,
    partByCode: async () => null,
    projects: async () => PROJECTS,
    projectWarehouses: async (c, code) => WAREHOUSES.filter((w) => w.code === PROJECTS.find((p) => p.code === code)?.warehouse),
    warehouseExists: async (c, code) => WAREHOUSES.some((w) => w.code === code),
    warehouses: async () => WAREHOUSES,
    warehouseOf: async () => 'Main',
    defaultWarehouse: async () => 'Main',
    receiptStatus: async () => state.status,
    readDialog: async () => [],
    readReceipt: async (c, docno) => {
      const p = PROJECTS.find((x) => x.code === state.head?.project);
      return {
        DOCNO: docno, CDES: 'בטון הצפון', SUPNAME: 'S100', BOOKNUM: '5501', CURDATE: '2026-11-09', STATDES: state.status,
        PROJDOCNO: p?.code ?? '', PROJDES: p?.des ?? '', TOWARHSNAME: state.head?.warehouse ?? '', MED_MXPAYCODE: '04',
        DISPRICE: 1000, VAT: 180, TOTPRICE: 1180,
        lines: [{ KLINE: 1, PARTNAME: 'B-30', PDES: 'בטון ב-30', TQUANT: 5, TUNITNAME: 'קוב', PRICE: 200, QPRICE: 1000 }],
        files: [{ EXTFILENUM: 1 }]
      };
    },
    ...reads
  }, {
    writes: {
      createReceipt: async (c, head) => { state.head = head; return 'GR26000123'; },
      finalizeReceipt: async () => { state.status = 'סופית'; return {}; },
      cancelReceipt: async () => { state.status = 'מבוטלת'; return {}; },
      ...writes
    }
  });
  return { ...pr, state };
}

/** ה-AI: קריאת המסמך — ‎d‎; פרויקט בשפה חופשית — לא מוצא */
const ai = (t, d) => H.claude(t, {
  extract: () => d,
  project: () => ({ codes: [], question: '', unrelated: false })
});

/** מהצילום ועד שאלת הפרויקט (או מה שבא אחריה), דרך כל הכפתורים — כל כפתור נלחץ בכיתוב שלו */
async function toProject(say, file = H.photo()) {
  let r = await say('קבלת סחורה', { file });
  assert.match(r.text, /קבלת סחורה\* — תעודת משלוח 5501/);
  assert.match(r.text, /סביבת בדיקה/);
  assert.match(r.text, /בטון הצפון/);
  H.assertButtons(r.buttons, [BTN.yes, 'ללא מע"מ', BTN.cancel]);

  r = await say('👍');                        // 👍 = כן
  assert.match(r.text, /אין הזמנות פתוחות/);
  H.assertButtons(r.buttons, ['בלי הזמנה ❌', BTN.cancel]);

  r = await say('בלי הזמנה ❌');
  assert.match(r.text, /זה מה שהתקבל בפועל/);
  H.assertButtons(r.buttons, [BTN.yes, BTN.cancel]);

  r = await say(BTN.yes);
  assert.match(r.text, /מק"ט, תת פרק ומשאב/);
  assert.match(r.text, /B-30/);
  H.assertButtons(r.buttons, [BTN.yes, 'כללי']);

  return say(BTN.yes);
}

test('קבלת סחורה מלאה בכפתורים: כל שאלה עם עד 3 כפתורים, כל כפתור מובן, טיוטא ← "מאשר ✅" ← סופית', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);

  // אין ברירת מחדל ואין רמז במסמך — שואלים, בכפתורים עם שמות הפרויקטים
  let r = await toProject(say);
  assert.match(r.text, /לאיזה פרויקט לשייך/);
  H.assertButtons(r.buttons, ['אלעד 49 צפון', 'נהריה מגרש 12']);
  assert.equal(pr.writes.length, 0, 'עד הנספחים — שום דבר לא נכתב בפריוריטי');

  r = await say('נהריה מגרש 12');
  assert.match(r.text, /מחסן: \*מחסן נהריה\* \(W2\)/);
  assert.match(r.text, /נספחים/);
  H.assertButtons(r.buttons, [BTN.done]);

  r = await say(BTN.done);
  assert.match(r.text, /קבלת סחורה GR26000123\* — טיוטא לבדיקה/);
  H.assertButtons(r.buttons, [BTN.approve, BTN.cancel]);
  assert.equal(r.files.length, 1, 'ה-PDF לבדיקה נשלח');
  assert.ok(r.last.method === 'sendInteractiveButtonsReply', 'השאלה "מאשר?" היא ההודעה האחרונה');

  // מה נכתב — רק לעותק הבדיקה, עם מה שנבחר
  assert.ok(pr.writes.every((w) => w.args[0] === 'test11'), 'כל הכתיבות ל-test11');
  const [head] = pr.wrote('createReceipt');
  assert.deepEqual(head.args[1], { supname: 'S100', booknum: '5501', date: '2026-11-09', project: 'PR2', warehouse: 'W2', payCode: '04' });
  const [line] = pr.wrote('addFreeLine');
  assert.deepEqual(line.args.slice(1), ['GR26000123', { part: 'B-30', qty: 5, price: 200, discount: 0, chapter: '20', topic: '20-10' }]);
  assert.equal(pr.wrote('attach').length, 1, 'צילום המסמך — נספח');
  assert.equal(pr.wrote('setDialog').length, 1, 'דו-שיח פנימי');
  assert.equal(pr.wrote('finalizeReceipt').length, 0, 'עוד לא סופית');
  assert.equal(pr.wrote('cancelReceipt').length, 0);

  // "מאשר" — שאלת אישור לפני סגירה (אחרי הסגירה אי אפשר לבטל מהבוט), ורק אחריה סופית
  r = await say(BTN.approve);
  assert.match(r.text, /להפוך את \*GR26000123\* לסופית\?/);
  H.assertButtons(r.buttons, [BTN.confirmFinal, BTN.backToDraft]);
  assert.equal(pr.wrote('finalizeReceipt').length, 0, 'עוד לא נסגרה — מחכה לאישור');
  r = await say(BTN.confirmFinal);
  assert.match(r.text, /קבלת סחורה GR26000123\* נקלטה כסופית/);
  assert.deepEqual(pr.wrote('finalizeReceipt').map((w) => w.args), [['test11', 'GR26000123']]);
  assert.equal(pr.wrote('cancelReceipt').length, 0);

  // הבחירה נשמרה — ברירת המחדל לפעם הבאה
  assert.equal(Prefs.of(u.id, 'test11').project.code, 'PR2');
  assert.equal(Prefs.warehouseFor(u.id, 'test11', 'PR2'), 'W2');
});

test('📍 קבלה בלי הזמנה — "לאיזה אזור בפרויקט?" (תת פרק, מרשימת מרכזי הרווח): השורה על תת הפרק של האזור, המשאב — של הפריט', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const Reports = require('../../../server/integrations/priority-reports');
  const row = (des, code) => `<tr><td></td><td></td><td>${des}</td><td>${code}</td></tr>`;
  const html = '<table><tr><th>תאור עץ מרכזי רווח</th><th>קוד עץ מרכזי רווח</th><th>תאור מרכז רווח</th><th>מרכז רווח</th></tr>'
    + '<tr><td>חתך: 3</td></tr>' + row('שלד', '20') + row('מבנה A', 'S0') + row('מבנה B', 'S11') + row('חניון משותף', 'P1') + row('כללי', '101')
    + '<tr><td>חתך: 4</td></tr>' + row('בטון', '20-10') + '</table>';
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => { if (name === 'PROFITCENTERS') return { html, empty: false }; throw new Error('לא בבדיקה'); });
  t.mock.method(console, 'error', () => {});
  // בקבלות של PR2 — אזורים (S0, P1): הפרויקט עובד לפי אזורים
  const gl = (ch) => ({ PARTNAME: 'X-1', PDES: 'פריט', BUD_SUBCHAPTERNAME: ch, BUD_SUBTOPICNAME: '20-10' });
  const pr = priority(t, { reads: { projectChapters: async () => null,
    receiptLines: async () => [{ DOC: 1, DOCNO: 'GR1', PROJDOCNO: 'PR2', lines: [gl('S0'), gl('S0'), gl('P1')] }] } });
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  let r = await say('נהריה מגרש 12');
  assert.match(r.text, /לאיזה אזור בפרויקט שייכת הסחורה\?\* \(תת פרק\)/);
  assert.match(r.text, /• מבנה A \(S0\)\n• חניון משותף \(P1\)\n• כללי \(101\)\n• מבנה B \(S11\)/, 'רק האזורים (של הפרויקט קודם) — בלי "20 שלד"');
  assert.doesNotMatch(r.text, /• שלד/);
  H.assertButtons(r.buttons, ['מבנה A', 'חניון משותף', 'כללי'], 'האזורים שבשימוש בפרויקט — ראשונים');
  assert.equal(pr.writes.length, 0);
  r = await say('חניון');
  assert.match(r.text, /📍 אזור בפרויקט: \*חניון משותף\* \(P1\)/);
  assert.match(r.text, /נספחים/);
  r = await say(BTN.done);
  assert.match(r.text, /📍 אזור בפרויקט: חניון משותף \(P1\)/);
  const [line] = pr.wrote('addFreeLine');
  assert.deepEqual(line.args[2], { part: 'B-30', qty: 5, price: 200, discount: 0, chapter: 'P1', topic: '20-10' });
  // האזור נזכר לפרויקט — משותף עם דרישת הרכש
  assert.equal(Prefs.of(u.id, 'test11').buildings.PR2, 'P1');
});

test('📍 באג (סקירה 6.12.26): לחיצה על כפתור של אזור ("חניון משותף") בוחרת אותו; "מחסן" בשאלת האזור — רשימת המחסנים, ואז חוזרים לאזור', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const Reports = require('../../../server/integrations/priority-reports');
  const row = (des, code) => `<tr><td></td><td></td><td>${des}</td><td>${code}</td></tr>`;
  const html = '<table><tr><th>תאור עץ מרכזי רווח</th><th>קוד עץ מרכזי רווח</th><th>תאור מרכז רווח</th><th>מרכז רווח</th></tr>'
    + '<tr><td>חתך: 3</td></tr>' + row('מבנה A', 'S0') + row('חניון משותף', 'P1') + row('כללי', '101') + '</table>';
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => { if (name === 'PROFITCENTERS') return { html, empty: false }; throw new Error('לא בבדיקה'); });
  t.mock.method(console, 'error', () => {});
  const gl = (ch) => ({ PARTNAME: 'X-1', PDES: 'פריט', BUD_SUBCHAPTERNAME: ch, BUD_SUBTOPICNAME: '20-10' });
  const pr = priority(t, { reads: { projectChapters: async () => null,
    receiptLines: async () => [{ DOC: 1, DOCNO: 'GR1', PROJDOCNO: 'PR2', lines: [gl('S0'), gl('P1')] }] } });
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  let r = await say('נהריה מגרש 12');
  assert.match(r.text, /לאיזה אזור בפרויקט/);
  assert.ok(r.buttons.includes('חניון משותף'), r.buttons.join(','));
  // "מחסן" — רשימת המחסנים, לא שם של אזור
  r = await say('מחסן');
  assert.doesNotMatch(r.text, /לא מצאתי אזור/);
  assert.match(r.text, /לאיזה מחסן/);
  r = await say('ראשי');
  assert.match(r.text, /המחסן שונה ל\*ראשי\*/);
  assert.match(r.text, /לאיזה אזור בפרויקט/, 'אחרי המחסן — חוזרים לשאלת האזור');
  // הכפתור עצמו — בדיוק הכיתוב
  r = await say('חניון משותף');
  assert.doesNotMatch(r.text, /לא מצאתי אזור/);
  assert.match(r.text, /📍 אזור בפרויקט: \*חניון משותף\* \(P1\)/);
  r = await say(BTN.done);
  const [line] = pr.wrote('addFreeLine');
  assert.equal(line.args[2].chapter, 'P1');
  assert.equal(pr.wrote('createReceipt')[0].args[1].warehouse, 'Main');
});

test('📍 קבלה בלי הזמנה בפרויקט שלא עובד לפי אזורים ("200 בדק"): בלי שאלה — תת הפרק שלו, בטיוטא; "תת פרק …" משנה', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const Reports = require('../../../server/integrations/priority-reports');
  const row = (des, code) => `<tr><td></td><td></td><td>${des}</td><td>${code}</td></tr>`;
  const html = '<table><tr><th>תאור עץ מרכזי רווח</th><th>קוד עץ מרכזי רווח</th><th>תאור מרכז רווח</th><th>מרכז רווח</th></tr>'
    + '<tr><td>חתך: 3</td></tr>' + row('שלד', '20') + row('כללי', '101') + row('בדק', '200') + row('מבנה A', 'S0')
    + '<tr><td>חתך: 4</td></tr>' + row('בטון', '20-10') + row('אינסטלציה', '200-07') + '</table>';
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => { if (name === 'PROFITCENTERS') return { html, empty: false }; throw new Error('לא בבדיקה'); });
  t.mock.method(console, 'error', () => {});
  const gl = (ch, tp) => ({ PARTNAME: 'X-1', PDES: 'פריט', BUD_SUBCHAPTERNAME: ch, BUD_SUBTOPICNAME: tp });
  const pr = priority(t, { reads: { projectChapters: async () => null,
    receiptLines: async () => [{ DOC: 1, DOCNO: 'GR1', PROJDOCNO: 'PR2', lines: [gl('200', '200-07'), gl('200', '200-07')] }] } });
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  let r = await say('נהריה מגרש 12');
  assert.doesNotMatch(r.text, /לאיזה אזור/);
  assert.match(r.text, /נספחים/);
  r = await say('תת פרק כללי');
  assert.match(r.text, /📍 אזור בפרויקט: \*כללי\* \(101\)/);
  r = await say('תת פרק בדק');
  r = await say(BTN.done);
  assert.match(r.text, /📍 אזור בפרויקט: בדק \(200\)/);
  assert.equal(pr.wrote('addFreeLine')[0].args[2].chapter, '200');
});

test('📍 קבלה בלי הזמנה, תת הפרק לפי הפרויקט — מוצג בטיוטא "כמו בקבלות של הפרויקט"', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const Reports = require('../../../server/integrations/priority-reports');
  const row = (des, code) => `<tr><td></td><td></td><td>${des}</td><td>${code}</td></tr>`;
  const html = '<table><tr><th>תאור עץ מרכזי רווח</th><th>קוד עץ מרכזי רווח</th><th>תאור מרכז רווח</th><th>מרכז רווח</th></tr>'
    + '<tr><td>חתך: 3</td></tr>' + row('כללי', '101') + row('מטה', '150') + row('מבנה A', 'S0') + '<tr><td>חתך: 4</td></tr>' + row('הנהלה', '150-10') + '</table>';
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => { if (name === 'PROFITCENTERS') return { html, empty: false }; throw new Error('לא בבדיקה'); });
  t.mock.method(console, 'error', () => {});
  const pr = priority(t, { reads: { projectChapters: async () => null,
    receiptLines: async () => [{ DOC: 1, DOCNO: 'GR1', PROJDOCNO: 'PR2', lines: [{ PARTNAME: 'X', PDES: 'x', BUD_SUBCHAPTERNAME: '150', BUD_SUBTOPICNAME: '150-10' }] }] } });
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  await say('נהריה מגרש 12');
  const r = await say(BTN.done);
  assert.match(r.text, /📍 תת פרק: מטה \(150\) — כמו בקבלות של הפרויקט/);
  assert.equal(pr.wrote('addFreeLine')[0].args[2].chapter, '150');
});

test('📍 אין אזורים (הדוח ריק) — קבלה בלי הזמנה בלי שאלת אזור, כמו קודם', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const Reports = require('../../../server/integrations/priority-reports');
  const run = t.mock.method(Reports, 'run', async (c, name) => { if (name === 'PROFITCENTERS') return { html: '', empty: true }; throw new Error('לא בבדיקה'); });
  t.mock.method(console, 'error', () => {});
  t.mock.method(Reports, 'available', () => true);
  priority(t, { reads: { projectChapters: async () => null } });
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  const r = await say('נהריה מגרש 12');
  assert.match(r.text, /נספחים/, 'אין אזורים — כמו קודם');
  assert.ok(run.mock.calls.some((c) => c.arguments[1] === 'PROFITCENTERS'));
});

test('👍 על הטיוטא = מאשר, ו-👍 על "להפוך לסופית?" = כן: ה-GR הופך לסופי', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  await say('אלעד 49 צפון');
  await say('סיום');
  let r = await say('👍');
  assert.match(r.text, /לסופית\?/);
  assert.equal(pr.wrote('finalizeReceipt').length, 0);
  r = await say('👍');
  assert.match(r.text, /נקלטה כסופית/);
  assert.equal(pr.wrote('finalizeReceipt').length, 1);
});

test('ברירת מחדל: הפרויקט והמחסן האחרונים — מוצגים ("הבחירה האחרונה שלך") והשיחה לא עוצרת', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);

  const r = await toProject(say);
  assert.match(r.text, /פרויקט: \*אלעד 49 צפון\* \(PR1\) — הבחירה האחרונה שלך/);
  assert.match(r.text, /מחסן: \*מחסן אלעד\* \(W1\) — הבחירה האחרונה שלך/);
  assert.match(r.text, /נספחים/, 'ממשיכים ישר לנספחים, בלי שאלת פרויקט');
  H.assertButtons(r.buttons, [BTN.done]);

  await say(BTN.done);
  const [head] = pr.wrote('createReceipt');
  assert.equal(head.args[1].project, 'PR1');
  assert.equal(head.args[1].warehouse, 'W1');
});

test('המסמך גובר: רמז (עיר) שמתאים לפרויקט אחר — מוצע לאישור, ו"כן ✅" משייך אליו', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  const pr = priority(t);
  ai(t, doc({ project_hint: 'נהריה' }));
  const { say } = H.chat(t, u);

  let r = await toProject(say);
  assert.match(r.text, /לפי המסמך \(נהריה\): \*נהריה מגרש 12\* \(PR2\)\?/);
  assert.match(r.text, /בפעם האחרונה: אלעד 49 צפון/);
  H.assertButtons(r.buttons, [BTN.yes, BTN.no]);

  r = await say(BTN.yes);
  assert.match(r.text, /מחסן נהריה/);
  assert.match(r.text, /נספחים/);
  await say(BTN.done);
  assert.equal(pr.wrote('createReceipt')[0].args[1].project, 'PR2');
});

test('המסמך גובר: "לא ❌" להצעה מהמסמך — שואלים לאיזה פרויקט, ולא נופלים לברירת המחדל בשקט', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  const pr = priority(t);
  ai(t, doc({ project_hint: 'נהריה' }));
  const { say } = H.chat(t, u);

  await toProject(say);
  const r = await say(BTN.no);
  assert.match(r.text, /לאיזה פרויקט, אם כך/);
  assert.equal(pr.writes.length, 0);
});

test('אחרי "לא ❌" להצעה מהמסמך — הפרויקטים של החברה (2) מוצעים בכפתורים', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  const pr = priority(t);
  ai(t, doc({ project_hint: 'נהריה' }));
  const { say } = H.chat(t, u);
  await toProject(say);
  let r = await say(BTN.no);
  assert.match(r.text, /לאיזה פרויקט, אם כך/);
  // הבחירה האחרונה מוצעת; הפרויקט שנדחה (נהריה) — לא
  H.assertButtons(r.buttons, ['אלעד 49 צפון']);
  r = await say('אלעד 49 צפון');
  assert.match(r.text, /נספחים/);
  await say(BTN.done);
  assert.equal(pr.wrote('createReceipt')[0].args[1].project, 'PR1');
});

test('המסמך גובר: רמז שמתאים לבחירה האחרונה — היא נקבעת בלי לעצור', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR2', des: 'נהריה מגרש 12' }, warehouse: 'W2' });
  priority(t);
  ai(t, doc({ delivery_place: 'נהריה' }));
  const { say } = H.chat(t, u);

  const r = await toProject(say);
  assert.match(r.text, /נהריה מגרש 12\* \(PR2\) — הבחירה האחרונה שלך/);
  H.assertButtons(r.buttons, [BTN.done]);
});

test('המסמך גובר: רמז שלא מתאים לאף פרויקט — הבחירה האחרונה מוצעת לאישור, לא נקבעת לבד', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  const pr = priority(t);
  ai(t, doc({ project_hint: 'באר שבע' }));
  const { say } = H.chat(t, u);

  let r = await toProject(say);
  assert.match(r.text, /במסמך: באר שבע — לא מצאתי פרויקט שמתאים/);
  assert.match(r.text, /אלעד 49 צפון\* \(PR1\), הבחירה האחרונה שלך\?/);
  H.assertButtons(r.buttons, [BTN.yes, BTN.no]);

  r = await say('👍');                         // 👍 = כן
  assert.match(r.text, /נספחים/);
  await say(BTN.done);
  assert.equal(pr.wrote('createReceipt')[0].args[1].project, 'PR1');
});

test('ברירת המחדל נלמדת: קבלה שנייה של אותו עובד לא שואלת שוב על הפרויקט', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);

  let r = await toProject(say);
  assert.match(r.text, /לאיזה פרויקט לשייך/);
  await say('אלעד 49 צפון');
  await say(BTN.done);
  await say(BTN.approve);
  await say(BTN.confirmFinal);

  r = await toProject(say);
  assert.match(r.text, /אלעד 49 צפון\* \(PR1\) — הבחירה האחרונה שלך/);
  H.assertButtons(r.buttons, [BTN.done]);
  assert.equal(pr.wrote('createReceipt').length, 1, 'הקבלה השנייה עוד לא נכתבה');
});

test('ביטול טיוטא: 👎 שואל "כן, לבטל 🗑️" — ורק הכפתור הזה מבטל בפריוריטי', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  await say('אלעד 49 צפון');
  await say(BTN.done);
  assert.equal(pr.wrote('createReceipt').length, 1);

  let r = await say('👎');
  assert.match(r.text, /לבטל את הטיוטא \*GR26000123\*/);
  H.assertButtons(r.buttons, [BTN.confirmCancel, 'חזרה לטיוטא']);
  assert.equal(pr.wrote('cancelReceipt').length, 0, 'עדיין לא בוטל');

  r = await say(BTN.confirmCancel);
  assert.match(r.text, /הטיוטא GR26000123 בוטלה בפריוריטי/);
  assert.deepEqual(pr.wrote('cancelReceipt').map((w) => w.args), [['test11', 'GR26000123']]);
  assert.equal(pr.wrote('finalizeReceipt').length, 0);
  assert.deepEqual(r.buttons, [], 'הקליטה נסגרה — בלי כפתורים');
});

test('ביטול טיוטא: 👎 כתגובה (Reaction) גם הוא שואל קודם, ו"חזרה לטיוטא" לא מבטל', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  await say('אלעד 49 צפון');
  await say(BTN.done);

  let r = await say('👎', { reaction: true });
  H.assertButtons(r.buttons, [BTN.confirmCancel, 'חזרה לטיוטא']);

  r = await say('חזרה לטיוטא');
  assert.match(r.text, /GR26000123\* — טיוטא לבדיקה/);
  H.assertButtons(r.buttons, [BTN.approve, BTN.cancel]);
  assert.equal(pr.wrote('cancelReceipt').length, 0);
  assert.equal(pr.wrote('finalizeReceipt').length, 0, '"חזרה" אינה אישור');
});

test('ביטול טיוטא: "ביטול 🗑️" בבדיקת הטיוטא — שואל "כן, לבטל 🗑️" לפני cancelReceipt', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  await say('אלעד 49 צפון');
  await say(BTN.done);

  let r = await say(BTN.cancel);
  assert.match(r.text, /לבטל את הטיוטא \*GR26000123\*/);
  assert.equal(pr.wrote('cancelReceipt').length, 0, 'לא מבטלים לפני אישור');
  H.assertButtons(r.buttons, [BTN.confirmCancel, 'חזרה לטיוטא']);

  r = await say(BTN.confirmCancel);
  assert.match(r.text, /הטיוטא GR26000123 בוטלה בפריוריטי/);
  assert.deepEqual(pr.wrote('cancelReceipt').map((w) => w.args), [['test11', 'GR26000123']]);
});

test('ביטול טיוטא: "ביטול" ואז "חזרה לטיוטא" — לא מבטל', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  await say('אלעד 49 צפון');
  await say(BTN.done);

  await say('ביטול');
  const r = await say('חזרה לטיוטא');
  assert.match(r.text, /GR26000123\* — טיוטא לבדיקה/);
  assert.match(r.text, /\*ביטול\* 👎 — מבטל את הטיוטא \(אחרי שאלת אישור\)/);
  H.assertButtons(r.buttons, [BTN.approve, BTN.cancel]);
  assert.equal(pr.wrote('cancelReceipt').length, 0);
});

test('ביטול לפני הטיוטא — אין מה לבטל בפריוריטי: נסגר בלי שום כתיבה', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  const r = await say(BTN.cancel);
  assert.match(r.text, /קבלת הסחורה בוטלה\./);
  assert.equal(pr.writes.length, 0);
});

test('👎 כהודעה נפרדת לפני הטיוטא — שלב אחד אחורה, עם הכפתורים של השאלה הקודמת', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(BTN.yes);                           // ← "יש מספר הזמנה?"
  await say('בלי הזמנה ❌');                     // ← "זה מה שהתקבל בפועל?"
  const back = await say('👎');
  assert.match(back.text, /חזרתי שלב אחד אחורה/);
  assert.match(back.text, /אין הזמנות פתוחות/);
  H.assertButtons(back.buttons, ['בלי הזמנה ❌', BTN.cancel]);
  assert.equal(pr.writes.length, 0);
});

test('תנאי תשלום אחרי אישור הכותרת ("תעשה שוטף" בשאלת ההזמנה) — מתעדכנים, והשאלה נשארת', async (t) => {
  // מהסקירה של 17.11: העובד אישר את הכותרת, ובשאלת ההזמנה כתב "תעשה שוטף". הבוט חזר על השאלה, 👎 לא החזיר לכותרת,
  // והעובד ביטל ושלח את המסמך מחדש רק כדי לשנות את תנאי התשלום
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  let r = await say(BTN.yes);                   // ← "יש מספר הזמנה?"
  assert.match(r.text, /אין הזמנות פתוחות/);
  r = await say('תעשה שוטף');
  assert.match(r.text, /תנאי התשלום עודכנו: \*שוטף\*/);
  assert.match(r.text, /אין הזמנות פתוחות/, 'שאלת ההזמנה חוזרת');
  H.assertButtons(r.buttons, ['בלי הזמנה ❌', BTN.cancel]);
  r = await say('בלי הזמנה ❌');
  assert.match(r.text, /זה מה שהתקבל בפועל/);
  r = await say('שוטף 60');                     // גם בשלב השורות
  assert.match(r.text, /תנאי התשלום עודכנו: \*שוטף \+ 60\*/);
  assert.match(r.text, /זה מה שהתקבל בפועל/);
  r = await say(BTN.yes);
  r = await say(BTN.yes);
  r = await say('נהריה מגרש 12');
  r = await say(BTN.done);
  assert.match(r.text, /טיוטא לבדיקה/);
  assert.equal(pr.state.head.payCode, require('../../../server/integrations/priority').payFromText('שוטף 60').code);
});

test('הערה לדו-שיח בעוד ניסוחים: "להכניס הערה ש…", "לציין בהערות …", "תכתבי בדו"ח שיח …"', async (t) => {
  // מסקירה 05.11 (PR #112, הועבר לנתיב החדש ב-19.11): "להכניס הערה ש…" לא נרשם כהערה
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(BTN.yes);                           // ← "יש מספר הזמנה?"
  for (const [said, note] of [['להכניס הערה שהסחורה הגיעה רטובה', 'שהסחורה הגיעה רטובה'], ['לציין בהערות שחסר משטח', 'שחסר משטח'], ['תכתבי בדו"ח שיח: נהג איחר', 'נהג איחר']]) {
    const r = await say(said);
    assert.match(r.text, /📝 נרשם בדו-שיח הפנימי/, said);
    assert.match(r.text, new RegExp(note), said);
    assert.match(r.text, /אין הזמנות פתוחות/, 'השאלה הפתוחה חוזרת');
  }
});

test('תעודה של ספק אחר באמצע קליטה — "קבלה נפרדת ⏭️": נכנסת לתור, הנוכחית ממשיכה, ואחרי הסופית — עוברים אליה (סקירה 22.11)', async (t) => {
  // עובד שלח 13 תעודות של ספקים שונים אחת אחרי השנייה; "קבלה חדשה" ביטלה את הנוכחית, אז בחר "צרף כנספח" — וכולן
  // נצמדו לקבלה אחת. עכשיו יש "קבלה נפרדת" — לתור, בלי לבטל
  H.at(t);
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  let extracted = 0;
  H.claude(t, {
    extract: () => (++extracted === 1 ? doc() : doc({ supplier_name: 'בטון הצפון', doc_number: '7702' })),
    project: () => ({ codes: [], question: '', unrelated: false }),
    classify: () => ({ kind: 'new', doc_type: 'delivery_note', doc_number: '7702', supplier_name: 'ספק אחר' })
  });
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  let r = await say(BTN.yes);                                  // ← "יש מספר הזמנה?"
  r = await say('', { file: H.photo() });
  assert.match(r.text, /זה נראה כמו מסמך חדש: תעודת משלוח 7702/);
  H.assertButtons(r.buttons, ['צרף כנספח', 'קבלה נפרדת ⏭️', 'להתעלם ❌']);
  r = await say('קבלה נפרדת ⏭️');
  assert.match(r.text, /📥 .*בתור/);
  assert.match(r.text, /אין הזמנות פתוחות/, 'הנוכחית ממשיכה מאותה שאלה');
  assert.equal(pr.writes.filter((w) => w.fn === 'cancelReceipt').length, 0, 'שום דבר לא בוטל');
  // עד הסופית — ואז עוברים לתעודה שבתור
  await say('בלי הזמנה ❌');
  await say(BTN.yes);
  await say(BTN.yes);
  await say('נהריה מגרש 12');
  await say(BTN.done);
  await say(BTN.approve);
  r = await say('כן, לסגור ✅');
  assert.match(r.text, /נקלטה כסופית/);
  assert.match(r.text, /עובר למסמך הבא/);
  assert.match(r.text, /7702/);
});

test('👎 כתגובה (Reaction) = לא: בשאלת "יש מספר הזמנה?" — בלי הזמנה', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(BTN.yes);
  const r = await say('👎', { reaction: true });
  assert.match(r.text, /ללא הזמנה/);
  assert.match(r.text, /זה מה שהתקבל בפועל/);
  H.assertButtons(r.buttons, [BTN.yes, BTN.cancel]);
});

// ---------------------------------------------------------------------------
// בטיחות: אין כתיבה לחברה שאינה ב-PRIORITY_COMPANIES
// ---------------------------------------------------------------------------

test('בטיחות: המסמך מופנה לחברה שאינה פתוחה — הודעה ברורה לעובד, ואף פונקציית כתיבה לא נקראת', async (t) => {
  // ברירת המחדל של הבדיקות: '__none__' — גם test11 (עותק הבדיקה של a160226) סגור
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);

  const r = await say('קבלת סחורה', { file: H.photo() });
  assert.match(r.text, /מופנה ל\*אשל הירדן יזום ובנין\* \(a160226\), שעדיין לא פתוחה לקליטה מהבוט/);
  assert.doesNotMatch(r.text, /PRIORITY_COMPANIES/, 'בלי פרטים טכניים לעובד');
  assert.deepEqual(r.buttons, []);
  assert.deepEqual(pr.writes, []);
  // השיחה נסגרה — "כן" אחר כך לא ממשיך לשום קליטה (הוא הולך לבוט הרגיל)
  t.mock.method(console, 'error', () => {});
  await say('כן');
  assert.deepEqual(pr.writes, []);
});

test('בטיחות: חברה אמיתית פתוחה ועותק הבדיקה סגור — לא נקלט לעותק, ולא לחברה האחרת', async (t) => {
  H.companies(t, 'elad1');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);

  const r = await say('קבלת סחורה', { file: H.photo() });
  assert.match(r.text, /a160226\), שעדיין לא פתוחה לקליטה מהבוט/);
  assert.deepEqual(pr.writes, []);
});

test('בטיחות: החברה נסגרה (PRIORITY_COMPANIES) בין הקריאה לקליטה — "סיום" לא מנסה לכתוב, והעובד מקבל הסבר', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  await say('אלעד 49 צפון');
  process.env.PRIORITY_COMPANIES = 'elad1';
  let r = await say(BTN.done);
  assert.deepEqual(pr.writes, []);
  assert.match(r.text, /\(test11\) עדיין לא פתוחה לקליטה מהבוט/);
  assert.doesNotMatch(r.text, /PRIORITY_COMPANIES|מחסן/, 'בלי פרטים טכניים, ובלי לשאול על מחסן');
  H.assertButtons(r.buttons, [BTN.done]);
  // נפתחה שוב — "סיום" כותב
  process.env.PRIORITY_COMPANIES = 'test11';
  r = await say(BTN.done);
  assert.equal(pr.wrote('createReceipt').length, 1);
  assert.match(r.text, /טיוטא לבדיקה/);
});

test('עריכה ישירה בטבלה: "שורה 1 כמות 3" בטיוטא — הכמות מתעדכנת בפריוריטי, בלי AI', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());                                  // אין מטפל למשימה "reply" — קריאה ל-AI תכשיל את הבדיקה
  const { say } = H.chat(t, u);
  await toProject(say);
  await say('נהריה מגרש 12');
  let r = await say(BTN.done);
  assert.match(r.text, /GR26000123\* — טיוטא לבדיקה/);

  r = await say('שורה 1 כמות 3');
  const [q] = pr.wrote('setLineQty');
  assert.deepEqual(q.args.slice(1), ['GR26000123', 1, 3], 'הכמות נכתבה לשורה 1 בטיוטא');
  H.assertButtons(r.buttons, [BTN.approve, BTN.cancel]);
});

test('נספח (כמו מהמסך): "נספח" + תמונה בשלב הנספחים — מצורף בלי סיווג AI, ו"סיום" פותח טיוטא עם שניהם', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());                                  // אין מטפל ל-"classify" — סיווג יכשיל את הבדיקה
  const { say } = H.chat(t, u);
  await toProject(say);
  let r = await say('נהריה מגרש 12');
  assert.match(r.text, /נספחים/);
  r = await say('נספח', { file: H.photo() });
  assert.doesNotMatch(r.text, /מסמך חדש/);
  r = await say(BTN.done);
  assert.match(r.text, /GR26000123\* — טיוטא לבדיקה/);
  assert.equal(pr.wrote('attach').length, 2, 'המסמך והנספח צורפו לטיוטא');
});

test('🏷️ סופית — מספר ה-GR נכתב על המסמך (במקום הריק שבצד שמאל), נשמר כנספח ב-GR ונשלח לעובד', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc({ blank_area: { x: 0.04, y: 0.04, w: 0.4, h: 0.15 } }));
  const { say } = H.chat(t, u);
  await toProject(say, { buf: require('../../helpers/png').png(), mime: 'image/png', name: 'תעודה.png' });
  await say('נהריה מגרש 12');
  await say(BTN.done);
  await say(BTN.approve);
  const r = await say(BTN.confirmFinal);
  assert.match(r.text, /נקלטה כסופית/);
  assert.match(r.text, /מספר ה-GR נכתב על ה/);
  const att = pr.wrote('attach').map((w) => w.args[2]);
  const st = att.find((a) => /עם מספר ה-GR/.test(a.description));
  assert.ok(st, 'החותמת צורפה ל-GR');
  assert.equal(st.mime, 'application/pdf');
  // ‎sendFile(channel, chatId, file)‎ — הקובץ החתום נשלח לעובד בוואטסאפ
  assert.ok(r.files.some((c) => /GR26000123/.test(c.body[2]?.fileName ?? '')), 'נשלחה לעובד');
});

test('🏷️ החותמת לא הצליחה (קובץ שאי אפשר לקרוא) — הקבלה סופית כרגיל, בלי חותמת', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  await say('נהריה מגרש 12');
  await say(BTN.done);
  await say(BTN.approve);
  const r = await say(BTN.confirmFinal);
  assert.match(r.text, /נקלטה כסופית/);
  assert.doesNotMatch(r.text, /מספר ה-GR נכתב/);
  assert.equal(pr.wrote('attach').filter((w) => /עם מספר ה-GR/.test(w.args[2].description)).length, 0);
});

// ---------------------------------------------------------------------------
// 🔒 תשובה מאוחרת או על הודעה אחרת לא הופכת קבלה לסופית (#171)
// ---------------------------------------------------------------------------

const Q = require('../../../server/whatsapp/wa-questions');

/** מהצילום עד "להפוך לסופית?" */
async function toConfirmFinal(say) {
  await toProject(say);
  await say('אלעד 49 צפון');
  await say('סיום');
  const r = await say('👍');
  assert.match(r.text, /לסופית\?/);
  return r;
}

/** המצב השמור "התיישן": ‎min‎ דקות בלי תנועה (וגם שאלת "סופית?" נשאלה אז) */
function age(u, min) {
  const k = `goods_receipt:${u.id}`;
  const s = H.D.getSetting(k);
  const at = Date.now() - min * 60 * 1000;
  H.D.setSetting(k, { ...s, at, ...(s.confirmFinal ? { confirmFinalAt: at } : {}) });
}

test('🔒 👍 כתגובה על הודעה אחרת (לא על "להפוך לסופית?") — לא סוגר; על השאלה עצמה — סוגר', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toConfirmFinal(say);

  let r = await say('👍', { reaction: true, on: 'some-other-message' });
  assert.match(r.text, /על הודעה אחרת/);
  assert.equal(pr.wrote('finalizeReceipt').length, 0, '👍 על הודעה אחרת אינו תשובה');

  r = await say('👍', { reaction: true });
  assert.match(r.text, /נקלטה כסופית/);
  assert.equal(pr.wrote('finalizeReceipt').length, 1);
});

test('🔒 הכפתורים נרשמים עם מספר ה-GR — "כן ✅" ישן של קבלה אחרת: "השאלה כבר לא פתוחה", ולא נסגר', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  const asked = await toConfirmFinal(say);
  assert.equal(Q.find(u.id, asked.questionId).draft.doc, 'GR26000123');

  Q.record(u.id, 'OLD-GR-BTN', { owner: 'goods_receipt', draft: { doc: 'GR25000999' } });
  let r = await say(BTN.confirmFinal, { press: 'OLD-GR-BTN' });
  assert.deepEqual(r.texts, [Q.CLOSED_TEXT]);
  assert.equal(pr.wrote('finalizeReceipt').length, 0);

  r = await say(BTN.confirmFinal, { press: asked.questionId });
  assert.match(r.text, /נקלטה כסופית/);
  assert.equal(pr.wrote('finalizeReceipt').length, 1);
});

test('⏳ "להפוך לסופית?" לפני 20 דקות — 👍 לא סוגר: הטיוטא מוצגת שוב, ושואלים מחדש', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toConfirmFinal(say);
  age(u, 20);

  let r = await say('👍', { reaction: true });
  assert.match(r.text, /עבר זמן/);
  assert.match(r.text, /GR26000123\* — טיוטא לבדיקה/);
  H.assertButtons(r.buttons, [BTN.approve, BTN.cancel]);
  assert.equal(pr.wrote('finalizeReceipt').length, 0, 'תשובה מאוחרת אינה אישור סופי');

  r = await say('👍');
  assert.match(r.text, /לסופית\?/);
  assert.equal(pr.wrote('finalizeReceipt').length, 0);
  r = await say('👍');
  assert.match(r.text, /נקלטה כסופית/);
  assert.equal(pr.wrote('finalizeReceipt').length, 1);
});

// ---------------------------------------------------------------------------
// 🆕 מק"טים לבנייה (‎pd-parts.js‎): שורה בלי מק"ט ← "לשלוח למנהלת הרכש?" ← מייל; הקליטה ממשיכה על 000
// ---------------------------------------------------------------------------

const Settings = require('../../../server/priority/priority-settings');
const Mailer = require('../../../server/integrations/mailer');
const Parts = require('../../../server/priority/pd-parts');
const { D } = require('../../helpers/db');

let grPhone = 0;
const grWorker = () => { grPhone += 1; return H.worker({ phone: `97259${String(4000000 + grPhone)}` }); };
function buyer(t) {
  t.mock.method(Settings, 'defaults', () => ({ ...Settings.DEFAULTS, buyerName: 'רותי רכש', buyerEmail: 'ruti@example.com' }));
  t.mock.method(Mailer, 'isEnabled', () => true);
  const sent = [];
  t.mock.method(Mailer, 'send', async (m) => { sent.push(m); return {}; });
  return sent;
}
/** עד שאלת המק"טים, כשאין לבטון מק"ט בקטלוג (מק"ט כללי 000) */
async function toParts(say) {
  await say('קבלת סחורה', { file: H.photo() });
  await say('👍');
  await say('בלי הזמנה ❌');
  const r = await say(BTN.yes);
  assert.match(r.text, /000/);
  return say(BTN.yes);
}
const noPart = { findPartExact: async () => null, searchParts: async () => [] };

/** מהשאלה "לאיזה פרויקט" — עד "נקלטה כסופית" */
async function toFinal(say) {
  let r = await say('נהריה מגרש 12');
  for (let i = 0; i < 8 && !/נקלטה כסופית/.test(r.text); i++) {
    const btn = r.buttons.includes(BTN.confirmFinal) ? BTN.confirmFinal : r.buttons.includes(BTN.approve) ? BTN.approve
      : r.buttons.includes(BTN.done) ? BTN.done : r.buttons.includes(BTN.yes) ? BTN.yes : r.buttons[0];
    r = await say(btn);
  }
  return r;
}

test('פער 4 (25.11.26): קבלה בלי הזמנה עם 000 — בלי שאלה לעובד; כשהקבלה סופית — לרכש אוטומטית, והמק"ט שנבנה מודיע', async (t) => {
  H.at(t);                                      // שעות העבודה — ההודעות לעובד יוצאות מיד
  H.companies(t, 'test11');
  const u = grWorker();
  let built = false;
  const NEW = { PARTNAME: 'B-31', PARTDES: 'בטון ב-30 מובא', STATDES: 'פעיל', BUD_SUBCHAPTERNAME: '20', BUD_SUBCHAPTERDES: 'שלד', BUD_SUBTOPICNAME: '20-10', BUD_SUBTOPICDES: 'בטון' };
  const pr = priority(t, { reads: {
    findPartExact: async () => null,
    searchParts: async () => (built ? [{ p: NEW, score: 2, full: true }] : []),
    newParts: H.Fakes.newParts(() => (built ? [NEW] : []))
  } });
  ai(t, doc());
  const sent = buyer(t);
  const { say, wa } = H.chat(t, u);

  let r = await toParts(say);
  assert.doesNotMatch(r.text, /לשלוח ל.* לבניית מק"טים\?/, 'בלי שאלה');
  assert.match(r.text, /לאיזה פרויקט לשייך/);
  assert.equal(sent.length, 0, 'עוד לא — רק כשהקבלה סופית');

  r = await toFinal(say);
  assert.match(r.text, /נקלטה כסופית/);
  assert.equal(pr.wrote('addFreeLine')[0].args[2].part, '000', 'הקבלה נקלטת על 000 — לא מחכים לרכש');
  assert.match(r.text, /שורה אחת נקלטה על מק"ט כללי — עבר לרותי רכש \(רכש\) לבניית מק"ט/);
  const mail = sent.find((m) => /מק"טים נדרשים לבנייה/.test(m.subject));
  assert.ok(mail);
  assert.match(mail.text, /קבלת סחורה מבוט משימון/);
  assert.match(mail.text, /1\. בטון ב-30 — 5 קוב/);

  // הרכש בנה — רק הודעה, בלי שאלה על בנייה מחדש
  D.run("UPDATE pd_part_requests SET status = 'expired' WHERE user_id != ?", u.id);
  built = true;
  wa.clear();
  assert.deepEqual(await Parts.tick(), { checked: 1, told: 1 });
  const note = wa.texts().join('\n');
  assert.match(note, /בטון ב-30 — 5 קוב ← \*בטון ב-30 מובא\* \(B-31\)/);
  assert.doesNotMatch(note, /לבנות/);
});

test('פער 4: אגרה / שכר טרחה על 000 — לא נשלחת לבניית מק"ט; בלי מנהלת רכש — כלום', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = grWorker();
  priority(t, { reads: noPart });
  ai(t, doc({ lines: [{ ...doc().lines[0], description: 'אגרת שילוט שנתית' }] }));
  const sent = buyer(t);
  const { say } = H.chat(t, u);
  await toParts(say);
  const r = await toFinal(say);
  assert.match(r.text, /נקלטה כסופית/);
  assert.doesNotMatch(r.text, /לבניית מק"ט/);
  assert.equal(sent.filter((m) => /מק"טים נדרשים לבנייה/.test(m.subject)).length, 0);
});

test('מק"טים לבנייה בקבלת סחורה: בלי מנהלת רכש מוגדרת — ישר לפרויקט, כמו קודם', async (t) => {
  H.companies(t, 'test11');
  const u = grWorker();
  priority(t, { reads: noPart });
  ai(t, doc());
  const { say } = H.chat(t, u);
  const r = await toParts(say);
  assert.doesNotMatch(r.text, /לבניית מק"טים/);
  assert.match(r.text, /לאיזה פרויקט לשייך/);
});

// ---------------------------------------------------------------------------
// 📣 לרכש מקבלת סחורה (18.11.26): שורה שלא בהזמנה — נקלטת ומסומנת; תעודה בלי מספר הזמנה — לדוח השבועי
// ---------------------------------------------------------------------------

const BuyerNotices = require('../../../server/priority/buyer-notices');
const PO = { ORDNAME: 'PO26000050', CURDATE: '2026-11-01', PROJDOCNO: 'PR1', PROJDES: 'אלעד 49 צפון', PAYCODE: '04', WARHSNAME: 'W1',
  lines: [{ LINE: 1, KLINE: 1, PARTNAME: 'B-30', PDES: 'בטון ב-30', TQUANT: 50, TBALANCE: 45, TUNITNAME: 'קוב', PRICE: 200, PERCENT: 0 }] };
const WAIT_LINE = { description: 'המתנה במשאבה — שעתיים', supplier_code: '', qty: 2, unit: 'שעה', unit_price: 300, discount_pct: 0, line_total: 600, handwritten: '', unclear: false, options: [] };

/** מהצילום עד "נקלטה כסופית", מול ההזמנה PO26000050 (שורה 1 — בהזמנה, שורה 2 "המתנה" — לא) */
async function toFinalWithOrder(t, { poNumber = '', reads = {}, writes = {} } = {}) {
  H.at(t);
  H.companies(t, 'test11');
  const u = grWorker();
  const pr = priority(t, { writes, reads: { openOrders: async () => [PO], getOrder: async (c, n) => (n === PO.ORDNAME ? { ...PO, SUPNAME: 'S100', STATDES: 'אושרה' } : null), ...reads } });
  H.claude(t, {
    extract: () => doc({ po_number: poNumber, lines: [doc().lines[0], WAIT_LINE] }),
    project: () => ({ codes: [], question: '', unrelated: false }),
    match: () => ({ best_order: PO.ORDNAME, matches: [{ doc_line: 1, order: PO.ORDNAME, line: 1, confidence: 'high' }] })
  });
  const sent = buyer(t);
  const { say } = H.chat(t, u);
  let r = await say('קבלת סחורה', { file: H.photo() });
  r = await say('👍');
  assert.match(r.text, /לפי הזמנה \*PO26000050\*/);
  assert.match(r.text, /המתנה במשאבה — שעתיים\n {3}התקבל: \*2\* שעה\n {3}⚠️ לא בהזמנה — יסומן לרכש/);
  const steps = [];
  for (let i = 0; i < 8 && !/נקלטה כסופית/.test(r.text); i++) {
    const btn = r.buttons.includes(BTN.confirmFinal) ? BTN.confirmFinal : r.buttons.includes(BTN.approve) ? BTN.approve
      : r.buttons.includes(BTN.done) ? BTN.done : r.buttons.includes(BTN.yes) ? BTN.yes : r.buttons[0];
    steps.push(btn);
    r = await say(btn);
  }
  assert.match(r.text, /נקלטה כסופית/, `השלבים: ${steps.join(' → ')}`);
  return { u, pr, sent, r };
}

test('שורה שלא בהזמנה: נקלטת, מסומנת בדו-שיח, וכשהקבלה סופית — מייל לרכש שמחליט; העובד יודע', async (t) => {
  const { u, pr, sent, r } = await toFinalWithOrder(t, { poNumber: 'PO26000050' });
  assert.match(r.text, /שורה אחת לא בהזמנה — סומנה לרכש, והרכש מחליט אם לקבל/);
  // נקלטה (לא נעצרה)
  assert.equal(pr.wrote('addOrderLine').length, 1);
  assert.equal(pr.wrote('addFreeLine').length, 1);
  const dialog = pr.wrote('setDialog').at(-1).args[2].join('\n');
  assert.match(dialog, /שורה 2 \(המתנה במשאבה — שעתיים\) — לא בהזמנה PO26000050; לבדיקת הרכש/);
  const mail = sent.find((m) => /לא בהזמנה/.test(m.subject));
  assert.ok(mail, 'מייל לרכש');
  assert.equal(mail.to, 'ruti@example.com');
  assert.match(mail.subject, /שורה שלא בהזמנה — GR26000123 · בטון הצפון/);
  assert.match(mail.text, /1\. המתנה במשאבה — שעתיים — 2 שעה × 300\.00/);
  assert.match(mail.text, /נקלטה ע"י: /);
  assert.doesNotMatch(mail.text, /בטון ב-30 — 5/, 'רק מה שלא בהזמנה');
  // מספר ההזמנה הופיע בתעודה — לא לדוח
  assert.equal(D.get('SELECT COUNT(*) n FROM gr_no_po WHERE user_id = ?', u.id).n, 0);
});

test('תעודה בלי מספר הזמנה, שנקלטה מול הזמנה — נרשמת לדוח השבועי; ביום ראשון בבוקר — דוח אחד לרכש, לפי ספק', async (t) => {
  const { u, sent } = await toFinalWithOrder(t, { poNumber: '' });
  const row = D.get('SELECT * FROM gr_no_po WHERE user_id = ?', u.id);
  assert.ok(row);
  assert.deepEqual([row.supname, row.booknum, row.docno, row.ordname, row.reported_at], ['S100', '5501', 'GR26000123', 'PO26000050', null]);
  D.run('UPDATE gr_no_po SET reported_at = ? WHERE user_id != ? AND reported_at IS NULL', D.nowIso(), u.id);
  D.setSetting('gr_no_po_report_last', '');
  const before = sent.length;

  t.mock.timers.setTime(new Date('2026-11-10T08:00:00Z').getTime());   // שלישי — לא יום הדוח
  assert.deepEqual(await BuyerNotices.weekly(), { sent: false, rows: 0 });
  t.mock.timers.setTime(new Date('2026-11-15T05:00:00Z').getTime());   // ראשון 07:00 — לפני סיכום הבוקר
  assert.deepEqual(await BuyerNotices.weekly(), { sent: false, rows: 0 });
  t.mock.timers.setTime(new Date('2026-11-15T07:00:00Z').getTime());   // ראשון 09:00
  assert.deepEqual(await BuyerNotices.weekly(), { sent: true, rows: 1 });
  const rep = sent.slice(before).find((m) => /בלי מספר הזמנה/.test(m.subject));
  assert.ok(rep);
  assert.match(rep.text, /בטון הצפון \(S100, test11\) — 1/);
  assert.match(rep.text, /תעודה 5501 · .* · GR26000123 · הזמנה PO26000050/);
  assert.ok(D.get('SELECT reported_at FROM gr_no_po WHERE id = ?', row.id).reported_at);
  assert.deepEqual(await BuyerNotices.weekly(), { sent: false, rows: 0 }, 'פעם אחת ביום ראשון');
});

test('קבלה בלי הזמנה — לא נרשמת לדוח, ובלי סימון "לא בהזמנה"', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = grWorker();
  priority(t);
  ai(t, doc());
  buyer(t);
  const { say } = H.chat(t, u);
  const r = await toProject(say);
  assert.doesNotMatch(r.text, /לא בהזמנה/);
  await say('נהריה מגרש 12');
  await say(BTN.done);
  await say(BTN.approve);
  const fin = await say(BTN.confirmFinal);
  assert.match(fin.text, /נקלטה כסופית/);
  assert.doesNotMatch(fin.text, /לא בהזמנה/);
  assert.equal(D.get('SELECT COUNT(*) n FROM gr_no_po WHERE user_id = ?', u.id).n, 0);
});

// ---------------------------------------------------------------------------
// 📧 חוסר / פגם מול התעודה — מייל לספק, עותק לרכש (23.11.26)
// ---------------------------------------------------------------------------

/** קבלה בלי הזמנה, בטון 5 קוב בתעודה — "קיבלתי רק 3" — עד "נקלטה כסופית" ושאלת החוסר */
async function toShortage(t, { supplierEmail = 'orders@beton.example' } = {}) {
  H.at(t);
  H.companies(t, 'test11');
  const u = grWorker();
  const pr = priority(t, { reads: { supplierContact: async () => ({ email: supplierEmail, phone: '04-1234567', contact: null }) } });
  H.claude(t, {
    extract: () => doc(),
    project: () => ({ codes: [], question: '', unrelated: false }),
    reply: () => ({ action: 'update', renames: [], updates: [{ line: 1, qty: 3 }], adds: [], note: '2 קוב חזרו — סדוק', question: '', answer: '' })
  });
  const sent = buyer(t);
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say('👍');
  await say('בלי הזמנה ❌');
  let r = await say('קיבלתי רק 3 קוב, 2 חזרו סדוקים');
  assert.match(r.text, /בטון ב-30/);
  for (let i = 0; i < 8 && !/נקלטה כסופית/.test(r.text); i++) {
    const btn = r.buttons.includes(BTN.confirmFinal) ? BTN.confirmFinal : r.buttons.includes(BTN.approve) ? BTN.approve
      : r.buttons.includes(BTN.done) ? BTN.done : r.buttons.includes(BTN.yes) ? BTN.yes : r.buttons[0] ?? 'נהריה מגרש 12';
    r = await say(btn);
  }
  assert.match(r.text, /נקלטה כסופית/);
  return { u, pr, sent, r, say };
}

test('📧 חוסר מול התעודה: אחרי "סופית" — "לשלוח לספק ולרכש?" ← כן: מייל לספק, עותק לרכש, עם הקבלה והתמונות', async (t) => {
  const { sent, r, say } = await toShortage(t);
  assert.match(r.text, /חוסר \/ פגם מול התעודה:\*\n• בטון ב-30 — בתעודה 5, התקבל 3/);
  assert.match(r.text, /לשלוח לספק ולרכש\?/);
  H.assertButtons(r.buttons, [BTN.yes, BTN.no]);
  const before = sent.length;

  const a = await say(BTN.yes);
  assert.match(a.text, /נשלח לספק \(orders@beton\.example\), עם עותק לרכש/);
  const m = sent.slice(before).find((x) => /חוסר \/ פגם/.test(x.subject));
  assert.ok(m, 'המייל יצא');
  assert.equal(m.to, 'orders@beton.example');
  assert.deepEqual(m.cc, ['ruti@example.com']);
  assert.match(m.subject, /בטון הצפון · תעודה 5501 · GR26000123/);
  assert.match(m.text, /1\. בטון ב-30 — בתעודה 5, התקבל בפועל 3 קוב \(חסר 2\)/);
  assert.deepEqual(m.attachments.map((f) => f.fileName), ['GR26000123.pdf', 'תמונה 1.jpg']);
});

test('📧 חוסר — אין מייל לספק בכרטיס: נשלח לרכש כנמענת ראשית, והעובד יודע', async (t) => {
  const { sent, say } = await toShortage(t, { supplierEmail: '' });
  const before = sent.length;
  const a = await say(BTN.yes);
  assert.match(a.text, /אין מייל לספק בכרטיס בפריוריטי — נשלח לרכש \(ruti@example\.com\)/);
  const m = sent.slice(before).find((x) => /חוסר \/ פגם/.test(x.subject));
  assert.equal(m.to, 'ruti@example.com');
  assert.deepEqual(m.cc, []);
});

test('📧 חוסר — "לא": שום מייל לא יוצא; בלי חוסר — בלי שאלה', async (t) => {
  const { sent, say } = await toShortage(t);
  const before = sent.length;
  const a = await say(BTN.no);
  assert.match(a.text, /לא נשלח/);
  assert.equal(sent.slice(before).filter((x) => /חוסר/.test(x.subject)).length, 0);
});

// רעיון מסקירה 24.11 (נבנה 24.11): המק"ט "כמו בקליטות קודמות" נדחה בפריוריטי לפרויקט (תת הפרק לא במהדורת התכנון),
// והשורה נקלטה על 000 — 4 פעמים ברצף, כל פעם עם תקלה. עכשיו: הדחייה נזכרת לפי חברה ופרויקט, ובקליטה הבאה — ישר
// לקידוד שעבד, בלי לנסות שוב ובלי תקלה.
test('מק"ט שנדחה בפרויקט — בקליטה הבאה לאותו פרויקט נקלט ישר על הקידוד שעבד, בלי ניסיון ובלי תקלה', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const tries = [];
  const pr = priority(t, { writes: { addFreeLine: async (c, docno, line) => {
    tries.push(line.part);
    if (line.part === 'B-30') throw Object.assign(new Error('קודתת פרק 20: יש לבחור תת פרק מרשימת הבחירה'), { status: 400 });
    return {};
  } } });
  ai(t, doc());
  const { say } = H.chat(t, u);

  // קליטה ראשונה: B-30 נדחה ← 000 (כמו היום)
  await toProject(say);
  await say('נהריה מגרש 12');
  let r = await say(BTN.done);
  assert.match(r.text, /GR26000123\* — טיוטא לבדיקה/);
  assert.deepEqual(tries, ['B-30', '000']);
  await say(BTN.approve);
  await say(BTN.confirmFinal);

  // קליטה שנייה לאותו פרויקט (ברירת המחדל): ישר 000, בלי לנסות את B-30
  tries.length = 0;
  await toProject(say);
  r = await say(BTN.done);
  assert.match(r.text, /טיוטא לבדיקה/);
  assert.deepEqual(tries, ['000'], 'בלי ניסיון נוסף של המק"ט שנדחה');
  // לדו-שיח הפנימי (כמו כל הערת קליטה) — שהנהלת החשבונות תדע למה 000
  assert.match(JSON.stringify(pr.wrote('setDialog').at(-1).args), /B-30 לא פתוח בפרויקט הזה/);
  const line = pr.wrote('addFreeLine').at(-1).args[2];
  assert.equal(line.part, '000');
});

test('פער 3 (25.11.26): קבלה מול הזמנה — שורה שלא בהזמנה ובלי מק"ט לא נקלטת על 000, ועוברת לרכש', async (t) => {
  // "המתנה במשאבה" — אין לה מק"ט בקטלוג (רק הבטון)
  const { pr, sent, r } = await toFinalWithOrder(t, { poNumber: 'PO26000050', reads: { findPartExact: async (c, des) => (/בטון/.test(des) ? { PARTNAME: 'B-30', PARTDES: des, BUD_SUBCHAPTERNAME: '20', BUD_SUBTOPICNAME: '20-10' } : null) } });
  assert.equal(pr.wrote('addFreeLine').length, 0, 'אין שורת 000 בקבלה מול הזמנה');
  assert.equal(pr.wrote('addOrderLine').length, 1);
  assert.match(r.text, /שורה אחת לא בהזמנה ובלי מק"ט — לא נקלטה ועברה לרכש/);
  const mail = sent.find((m) => /לא בהזמנה/.test(m.subject));
  assert.match(mail.text, /לא נקלטו — אין להן מק"ט/);
  assert.match(mail.text, /המתנה במשאבה — שעתיים — 2 שעה × 300\.00 — לא נקלטה \(בלי מק"ט\)/);
});

test('פער 5 (25.11.26): קבלה מול הזמנה — שורה עם מק"ט שפריוריטי דחה לא חוזרת ל-000', async (t) => {
  const { pr, r } = await toFinalWithOrder(t, { poNumber: 'PO26000050', writes: { addFreeLine: async () => { throw new Error('יש לקשר תת פרק'); } } });
  const written = pr.wrote('addFreeLine').map((w) => w.args[2].part);
  assert.ok(!written.includes('000'), `לא ניסה 000: ${written.join(', ')}`);
  assert.match(r.text, /לא בהזמנה/);
});

test('פער 6 (25.11.26): מק"ט שהרכש בנה לפריט מספק — הקבלה הבאה של אותו פריט נקלטת עליו, לא על 000', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = grWorker();
  const NEW = { PARTNAME: 'B-31', PARTDES: 'בטון ב-30 מובא', STATDES: 'פעיל', BUD_SUBCHAPTERNAME: '20', BUD_SUBCHAPTERDES: 'שלד', BUD_SUBTOPICNAME: '20-10', BUD_SUBTOPICDES: 'בטון' };
  priority(t, { reads: { findPartExact: async () => null, searchParts: async () => [], partByCode: async (c, code) => (code === 'B-31' ? NEW : null) } });
  ai(t, doc());
  buyer(t);
  // הרכש בנה בעבר את B-31 ל"בטון ב30" מהספק S100 (בכתיב קצת אחר)
  // (מהסבב — המק"ט נמצא בקטלוג: חל אוטומטית, גם אחרי #312)
  Parts._remember({ company: 'test11', header: { supcode: 'S100' } }, { description: 'בטון ב30', built: { code: 'B-31' } }, { source: 'tick' });
  assert.equal(Parts.aliasOf('test11', 'S100', 'בטון ב-30'), 'B-31');
  assert.equal(Parts.aliasOf('test11', 'S999', 'בטון ב-30'), null, 'ספק אחר — לא');
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say('👍');
  await say('בלי הזמנה ❌');
  const r = await say(BTN.yes);
  assert.match(r.text, /B-31/);
  assert.match(r.text, /המק"ט שהרכש בנה לפריט הזה/);
  assert.doesNotMatch(r.text, /← 000/);
});

// 🔒 סריקת אבטחה 10.12.26 (#312): הקישור לרכש פתוח בלי התחברות. מק"ט שנקבע משם נשמר כ"ספק + תיאור ← מק"ט" ונקלט לבד בכל
// קבלה הבאה — מי שמחזיק בקישור קבע את הקידוד של קבלות עתידיות. עכשיו: הבוט מציע אותו לעובד, ורק אחרי "כן" הוא קבוע.
const B31 = { PARTNAME: 'B-31', PARTDES: 'בטון ב-30 מובא', STATDES: 'פעיל', BUD_SUBCHAPTERNAME: '20', BUD_SUBCHAPTERDES: 'שלד', BUD_SUBTOPICNAME: '20-10', BUD_SUBTOPICDES: 'בטון' };
async function linkAlias(t) {
  H.at(t);
  H.companies(t, 'test11');
  H.D.run('DELETE FROM part_aliases');
  const u = grWorker();
  const pr = priority(t, { reads: { findPartExact: async () => null, searchParts: async () => [], partByCode: async (c, code) => (code === 'B-31' ? B31 : null) } });
  ai(t, doc());
  buyer(t);
  // תשובה בקישור לרכש (‎POST /api/priority/parts/:token‎) — "המק"ט כבר קיים: B-31"
  const token = require('node:crypto').randomBytes(18).toString('hex');
  H.D.run('INSERT INTO pd_part_requests (user_id, company, header, items, missing, mode, sent_to, token, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    u.id, 'test11', JSON.stringify({ supcode: 'S100' }), '[]', JSON.stringify([{ n: 1, description: 'בטון ב30', qty: 5, unit: 'קוב' }]), 'receipt', 'ruti@example.com', token, H.D.nowIso());
  await Parts.buyerAnswer(token, { n: 1, code: 'B-31' });
  const row = H.D.get('SELECT partname, source, saved_by, confirmed_at FROM part_aliases');
  assert.deepEqual({ ...row }, { partname: 'B-31', source: 'link', saved_by: 'ruti@example.com', confirmed_at: null });
  assert.equal(Parts.aliasOf('test11', 'S100', 'בטון ב-30'), null, 'מהקישור — לא חל לבד');
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say('👍');
  await say('בלי הזמנה ❌');
  const r = await say(BTN.yes);
  assert.match(r.text, /בפעם הקודמת הרכש קבע מק"ט \*B-31/);
  H.assertButtons(r.buttons, [BTN.yes, BTN.no]);
  return { u, pr, say };
}

test('🔒 #312: מק"ט מתשובת הרכש בקישור — לא נקלט לבד; "לא" — ממשיכים כאילו אין', async (t) => {
  const { say } = await linkAlias(t);
  const r = await say(BTN.no);
  assert.match(r.text, /מק"ט, תת פרק ומשאב/);
  assert.doesNotMatch(r.text, /B-31/);
  assert.equal(Parts.aliasOf('test11', 'S100', 'בטון ב-30'), null, 'עדיין לא קבוע');
});

test('🔒 #312: מק"ט מתשובת הרכש בקישור — "כן" 👍: נקלט עליו, ומעכשיו קבוע (בלי שאלה)', async (t) => {
  const { u, say } = await linkAlias(t);
  let r = await say('👍');
  assert.match(r.text, /B-31/);
  assert.match(r.text, /המק"ט שהרכש קבע — אישרת/);
  const row = H.D.get('SELECT confirmed_by, confirmed_at FROM part_aliases');
  assert.equal(row.confirmed_by, u.id);
  assert.ok(row.confirmed_at);
  assert.equal(Parts.aliasOf('test11', 'S100', 'בטון ב-30'), 'B-31');
  await say(BTN.cancel);
  // קבלה הבאה — ישר על B-31
  await say('קבלת סחורה', { file: H.photo('b.jpg') });
  await say('👍');
  await say('בלי הזמנה ❌');
  r = await say(BTN.yes);
  assert.doesNotMatch(r.text, /בפעם הקודמת הרכש קבע/);
  assert.match(r.text, /המק"ט שהרכש בנה לפריט הזה/);
});

test('🔒 #312: כינוי מלפני השינוי (‎legacy‎) — כמו קישור, דורש אישור', () => {
  H.D.run('DELETE FROM part_aliases');
  H.D.run("INSERT INTO part_aliases (company, supname, des_key, partname, created_at) VALUES ('test11', 'S100', ?, 'B-31', ?)", Parts.desKey('בטון ב30'), H.D.nowIso());
  assert.equal(H.D.get('SELECT source FROM part_aliases').source, 'legacy');
  assert.equal(Parts.aliasOf('test11', 'S100', 'בטון ב30'), null);
  assert.equal(Parts.aliasToConfirm('test11', 'S100', 'בטון ב30'), 'B-31');
});

// סקירה לילית 25.11: במסמך "חברת החשמל לישראל", בפריוריטי "חברת חשמל לישראל" — בכל אחד מ-12 המסמכים הבוט לא
// מצא, והעובדת כתבה את השם מחדש. עכשיו: הבחירה נזכרת לפי החברה והשם שבמסמך, ובפעם הבאה — הספק נבחר לבד.
test('ספק שנבחר ידנית לשם שבמסמך — בפעם הבאה, באותה חברה, נבחר לבד ("כמו בפעם הקודמת")', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t, { reads: {
    findSuppliers: async (c, { name }) => (name === 'חברת החשמל לישראל'
      ? { list: [{ SUPNAME: 'S9', SUPDES: 'אן.טי.אס.איי' }], by: 'name', weak: true }
      : { list: [{ SUPNAME: 'S100', SUPDES: 'חברת חשמל לישראל' }], by: 'name' })
  } });
  ai(t, doc({ supplier_name: 'חברת החשמל לישראל' }));
  const { say } = H.chat(t, u);

  let r = await say('קבלת סחורה', { file: H.photo() });
  assert.match(r.text, /לא מצאתי בפריוריטי ספק בשם \*חברת החשמל לישראל\*/);
  r = await say('חברת חשמל לישראל');
  assert.match(r.text, /ספק: \*חברת חשמל לישראל\* \(S100\) — נבחר ע"י המקבל/);
  await say(BTN.cancel);

  // מסמך נוסף מאותו ספק — בלי שאלה
  r = await say('קבלת סחורה', { file: H.photo('b.jpg') });
  assert.doesNotMatch(r.text, /לא מצאתי בפריוריטי ספק/);
  assert.match(r.text, /ספק: \*חברת חשמל לישראל\* \(S100\) — כמו בפעם הקודמת/);
});

// סקירה לילית 14.12: בשאלת הספק העובדת לחצה "קבלת סחורה" (כיתוב מהודעה קודמת) — הבוט חיפש ספק בשם "קבלת סחורה"
// ("לא מצאתי ספק בשם 'קבלת סחורה'… ספק חדש — לרכש"). כיתוב של כפתור או שם הזרימה אינו שם ספק: הבוט חוזר על השאלה.
test('שאלת הספק: "קבלת סחורה" / כפתור של הבוט — לא חיפוש ספק; הבוט מחכה לשם הספק', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const asked = [];
  priority(t, { reads: {
    findSuppliers: async (c, { name }) => {
      asked.push(name);
      return name === 'מעבדות הצפון בעמ'
        ? { list: [{ SUPNAME: 'S9', SUPDES: 'אן.טי.אס.איי' }], by: 'name', weak: true }
        : { list: [{ SUPNAME: 'S100', SUPDES: 'מעבדות הצפון' }], by: 'name' };
    }
  } });
  ai(t, doc({ supplier_name: 'מעבדות הצפון בעמ' }));
  const { say } = H.chat(t, u);

  let r = await say('קבלת סחורה', { file: H.photo('label.jpg') });
  assert.match(r.text, /לא מצאתי בפריוריטי ספק/);
  asked.length = 0;
  // ("דרישת רכש" באמצע — בקשה חדשה ולגיטימית, לא כאן)
  for (const label of ['קבלת סחורה', '📦 קבלת סחורה', '☀️ מה יש לי היום']) {
    r = await say(label);
    assert.doesNotMatch(r.text, /לא מצאתי ספק בשם/, label);
    assert.match(r.text, /מחכה לשם הספק/, label);
  }
  assert.deepEqual(asked, [], 'לא חיפש ספק בשם של כפתור');
  // שם ספק אמיתי — עדיין עובד
  r = await say('מעבדות הצפון');
  assert.match(r.text, /ספק: \*מעבדות הצפון\* \(S100\) — נבחר ע"י המקבל/);
});

// רעיון מסקירה 25.11 (נבנה 26.11): "כן, לסגור ✅" על שאלה מאתמול (GR שעוד טיוטא) — "השאלה כבר לא פתוחה", ו"לסגור תעודת
// קבלת סחורה" פתח קליטה חדשה; הטיוטא נשארה פתוחה. עכשיו: הבוט שואל שוב על אותה תעודה, ו"כן" סוגר אותה.
test('"כן, לסגור" על GR ישן שעדיין טיוטא — הבוט שואל שוב "להפוך את GR… לסופית?", ו"כן" סוגר', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t, { reads: { receiptStatus: async (c, docno) => (docno === 'GR26000337' ? 'טיוטא' : null) } });
  ai(t, doc());
  const { say } = H.chat(t, u);
  // שאלה ישנה על GR אחר (לא זו שבשיחה) — כמו לחיצה על כפתור מאתמול
  const Q = require('../../../server/whatsapp/wa-questions');
  Q.record(u.id, 'OLDGR', { owner: 'goods_receipt', draft: { doc: 'GR26000337' } });
  let r = await say(BTN.confirmFinal, { press: 'OLDGR' });
  assert.match(r.text, /GR26000337\* עדיין טיוטא/);
  assert.match(r.text, /להפוך אותה לסופית\?/);
  H.assertButtons(r.buttons, [BTN.confirmFinal, BTN.no]);
  assert.equal(pr.wrote('finalizeReceipt').length, 0, 'עוד לא — רק שאלה');
  r = await say(BTN.confirmFinal);
  assert.match(r.text, /GR26000337\* נקלטה כסופית/);
  assert.deepEqual(pr.wrote('finalizeReceipt').map((w) => w.args), [['test11', 'GR26000337']]);
});

// 🔒 סריקת אבטחה 01.12.26: מספרי GR רצים בנפרד בכל חברה. "כן, לסגור" על שאלה ישנה חיפש את המספר בכל החברות הפתוחות
// לכתיבה ולקח את הראשונה שנמצאה — טיוטא באותו מספר בחברה אחרת הייתה נסגרת במקומה. עכשיו: רק בחברה של השאלה, ושמה בשאלה.
test('"כן, לסגור" על GR ישן — נבדק ונסגר רק בחברה שעליה נשאלה השאלה, גם כשבחברה אחרת יש טיוטא באותו מספר', async (t) => {
  H.companies(t, 'raba,test11');
  const u = H.worker();
  const pr = priority(t, { reads: { receiptStatus: async () => 'טיוטא' } });
  ai(t, doc());
  const { say } = H.chat(t, u);
  const Q = require('../../../server/whatsapp/wa-questions');
  Q.record(u.id, 'OLDGR2', { owner: 'goods_receipt', draft: { doc: 'GR26000338', company: 'test11' } });
  let r = await say(BTN.confirmFinal, { press: 'OLDGR2' });
  assert.match(r.text, /GR26000338\* עדיין טיוטא/);
  assert.match(r.text, /סביבת בדיקה/, 'שם החברה מופיע בשאלה');
  r = await say(BTN.confirmFinal);
  assert.deepEqual(pr.wrote('finalizeReceipt').map((w) => w.args), [['test11', 'GR26000338']]);
});

test('"כן, לסגור" על GR ישן משאלה בלי חברה (לפני התיקון) — לא נסגר כשהמספר קיים ביותר מחברה אחת', async (t) => {
  H.companies(t, 'raba,test11');
  const u = H.worker();
  const pr = priority(t, { reads: { receiptStatus: async () => 'טיוטא' } });
  ai(t, doc());
  const { say } = H.chat(t, u);
  const Q = require('../../../server/whatsapp/wa-questions');
  Q.record(u.id, 'OLDGR3', { owner: 'goods_receipt', draft: { doc: 'GR26000339' } });
  const r = await say(BTN.confirmFinal, { press: 'OLDGR3' });
  assert.doesNotMatch(r.text, /להפוך אותה לסופית/);
  assert.equal(pr.wrote('finalizeReceipt').length, 0);
});

test('באג (סקירה 2.12): שם פרויקט לבד בשלב הנספחים ("נהריה") — הפרויקט משתנה, ולא "שלחו נספח"', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);

  let r = await toProject(say);
  assert.match(r.text, /הבחירה האחרונה שלך/);
  r = await say('נהריה');
  assert.doesNotMatch(r.text, /שלחו נספח, או/);
  assert.match(r.text, /נהריה מגרש 12\* \(PR2\)/);
  assert.match(r.text, /נספחים/, 'נשארים בשלב הנספחים');

  await say(BTN.done);
  const [head] = pr.wrote('createReceipt');
  assert.equal(head.args[1].project, 'PR2');
  assert.equal(head.args[1].warehouse, 'W2', 'המחסן נבחר מחדש לפי הפרויקט');
});

test('שלב הנספחים: מילה שאינה פרויקט ("תודה") — כמו קודם, "שלחו נספח, או סיום"', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  const r = await say('תודה');
  assert.match(r.text, /שלחו נספח, או/);
});

test('באג (סקירה 2.12): "פרויקט נהריה" בטיוטא — לא "רשמתי": מוסבר שאי אפשר לשנות פרויקט בטיוטא מהבוט', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  priority(t);
  H.claude(t, {
    extract: () => doc(),
    project: () => ({ codes: [], question: '', unrelated: false }),
    reply: () => ({ action: 'none', question: 'רשמתי את הפרויקט. לאשר?' })
  });
  const { say } = H.chat(t, u);
  await toProject(say);
  let r = await say(BTN.done);
  assert.match(r.text, /טיוטא/);
  r = await say('פרויקט נהריה');
  assert.doesNotMatch(r.text, /רשמתי/);
  assert.match(r.text, /אלעד 49 צפון/);
  assert.match(r.text, /ביטול/);
});


/** ברירות המחדל לקליטה כאילו נשמרו במסך — ישר להגדרה, בלי ‎Settings.save‎ (שמחבר מחדש את פריוריטי המזויף) */
const setDefaults = (d) => H.D.setSetting(Settings._key(Settings.DEFAULT_ORG), { ...Settings._raw(), defaults: { ...Settings.defaults(), ...d } });

test('⚙️ ברירות המחדל לקליטה מהמסך (07.12.26): תנאי התשלום מההגדרות נכתבים לקבלה, והטיוטא מתבטלת אחרי השעות שנקבעו', async (t) => {
  H.companies(t, 'test11');
  setDefaults({ payCode: '03', draftTtlHours: 2 });
  t.after(() => H.D.run('DELETE FROM settings WHERE key LIKE ?', 'priority_settings%'));
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  await say('אלעד 49 צפון');
  await say(BTN.done);
  assert.equal(pr.wrote('createReceipt')[0].args[1].payCode, '03');

  // שלוש שעות בלי אישור — יותר מ-2 שנקבעו: מתבטלת, וההודעה אומרת כמה שעות
  const key = `goods_receipt:${u.id}`;
  H.D.setSetting(key, { ...H.D.getSetting(key), at: Date.now() - 3 * 3600 * 1000 });
  const sent = [];
  await GR.sweep(async (id, text) => { sent.push(text); }, { force: true });
  assert.deepEqual(pr.wrote('cancelReceipt').map((w) => w.args), [['test11', 'GR26000123']]);
  assert.match(sent.join('\n'), /יותר מ-2 שעות, ובוטלה/);
});

// ---------------------------------------------------------------------------
// סקירה 14.12.26 (טנגיז): באמצע שיחה עם העוזר הכללי על צילום מסך של פריוריטי — צילום עם הכיתוב "איך מוסיפים שורה בקבלת
// סחורה בפריוריטי" פתח קבלת סחורה ("לקלוט אותו בכל זאת?"), וצילום נוסף עם "איך עושים את זה?" נקלט כנספח ועדכן את
// שורות הקבלה לפי המסך. שאלה בכיתוב — לא קבלת סחורה; צילום מסך של מערכת — לא מציעים לקלוט.

test('📷 צילום עם כיתוב שאלה ("איך מוסיפים שורה בקבלת סחורה…") באמצע שיחה עם העוזר הכללי — לעוזר, לא לקבלת סחורה', async (t) => {
  H.companies(t, 'test11');
  const Instinct = require('../../../server/whatsapp/instinct');
  const asked = [];
  t.mock.method(Instinct, 'allowed', () => true);
  t.mock.method(Instinct, 'inConversation', () => true);
  t.mock.method(Instinct, 'openQuestion', () => null);
  t.mock.method(Instinct, 'request', (user, text, opts) => { asked.push({ text, file: opts?.file }); return { done: Promise.resolve() }; });
  const u = H.worker();
  priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  const r = await say('איך מוסיפים שורה בקבלת סחורה בפריוריטי', { file: H.photo('מסך.jpg') });
  assert.doesNotMatch(r.text, /קבלת סחורה\*|לקלוט אותו/);
  assert.equal(asked.length, 1, 'השאלה והצילום הגיעו לעוזר הכללי');
  assert.ok(asked[0].file);
  assert.equal(GR.active(u.id, true), false, 'לא נפתחה קבלת סחורה');
});

test('📱 המסווג אומר "מסך … בפריוריטי" (צילום מסך של מערכת) — לא "לקלוט בכל זאת?": אומרים שזה צילום מסך, והקליטה נסגרת', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, doc({ doc_type: 'other', doc_label: 'מסך קבלת סחורה מספק בפריוריטי', supplier_name: '', doc_number: '', lines: [] }));
  const { say } = H.chat(t, u);
  const r = await say('קבלת סחורה', { file: H.photo() });
  assert.doesNotMatch(r.text, /לקלוט אותו בכל זאת/);
  assert.match(r.text, /צילום מסך/);
  assert.equal(GR.active(u.id, true), false, 'הקליטה לא ממתינה ל"כן"');
});

test('❓ באמצע קבלת סחורה — צילום עם כיתוב שאלה לא נקלט כנספח ולא מעדכן שורות: שואלים מה לעשות', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  let classified = 0;
  H.claude(t, {
    extract: () => doc(),
    project: () => ({ codes: [], question: '', unrelated: false }),
    classify: () => { classified += 1; return { kind: 'attachment' }; }
  });
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(BTN.yes);                                  // ← "יש מספר הזמנה?"
  const r = await say('רוצה להוסיף שורה במקום המסומן — איך עושים את זה?', { file: H.photo('מסך.jpg') });
  assert.equal(classified, 0, 'לא סווג כנספח');
  assert.doesNotMatch(r.text, /בנספח יש רשימה|צורף/);
  assert.match(r.text, /שאלה/);
  H.assertButtons(r.buttons, ['צרף כנספח', 'קבלה נפרדת ⏭️', 'להתעלם ❌']);
});

// 🧾 חשבונית זיכוי של ספק (סקירה 3.12.26): העובד כתב "חשבון זיכוי", הבוט שאל "מה הכוונה?", והזיכוי נקלט כקבלה רגילה
const financeNotes = (f) => require('../../../server/core').Db.all("SELECT * FROM notifications WHERE target_type = 'user' AND target_id = ? AND title LIKE '%זיכוי%'", f.id);

test('🧾 "חשבון זיכוי" על המסמך הנוכחי — "חשבונית זיכוי?" בכפתורים; "כן ✅" — לא נקלט בפריוריטי, עובר לכספים', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const fin = H.worker({ department: 'כספים' });
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  let r = await say('חשבון זיכוי');
  assert.match(r.text, /חשבונית זיכוי\?/);
  assert.doesNotMatch(r.text, /מה הכוונה/);
  H.assertButtons(r.buttons, [BTN.yes, BTN.no]);
  r = await say(BTN.yes);
  assert.match(r.text, /לא נקלטת כקבלת סחורה/);
  assert.match(r.text, /כספים/);
  assert.equal(pr.writes.length, 0, 'שום דבר לא נכתב בפריוריטי');
  assert.equal(financeNotes(fin).length, 1, 'מחלקת הכספים קיבלה התראה');
});

test('🧾 מסמך שנקרא כחשבונית זיכוי (סכום במינוס) — שואלים; "לא ❌" — ממשיכים כקבלה רגילה', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, doc({ doc_type: 'invoice', doc_label: 'חשבונית מס זיכוי', lines: [{ description: 'בטון ב-30', supplier_code: '', qty: -5, unit: 'קוב', unit_price: 200, discount_pct: 0, line_total: -1000, handwritten: '', unclear: false, options: [] }],
    totals: { subtotal: -1000, doc_discount_pct: 0, doc_discount: 0, before_vat: -1000, vat: -180, total: -1180 } }));
  const { say } = H.chat(t, u);
  let r = await say('קבלת סחורה', { file: H.photo() });
  assert.match(r.text, /חשבונית זיכוי\?/);
  H.assertButtons(r.buttons, [BTN.yes, BTN.no]);
  r = await say(BTN.no);
  assert.match(r.text, /קבלת סחורה\* — חשבונית 5501/);
});

test('🧾 "חשבון זיכוי" אחרי "קבלה נפרדת ⏭️" — המסמך שבתור עובר לכספים מיד, והנוכחית ממשיכה מאותה שאלה', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = H.worker();
  const fin = H.worker({ department: 'כספים' });
  const pr = priority(t);
  let extracted = 0;
  H.claude(t, {
    extract: () => (++extracted === 1 ? doc() : doc({ doc_number: '7702' })),
    project: () => ({ codes: [], question: '', unrelated: false }),
    classify: () => ({ kind: 'new', doc_type: 'invoice', doc_number: '7702', supplier_name: 'בטון הצפון' })
  });
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(BTN.yes);                                  // ← "יש מספר הזמנה?"
  await say('', { file: H.photo() });
  await say('קבלה נפרדת ⏭️');
  const r = await say('חשבון זיכוי');
  assert.match(r.text, /זיכוי/);
  assert.match(r.text, /כספים/);
  assert.match(r.text, /אין הזמנות פתוחות/, 'חוזרים לשאלה שחיכתה');
  assert.equal(financeNotes(fin).length, 1);
  assert.equal(pr.writes.length, 0);
});

test('📎 באג (סקירה 6.12.26, GR26000412): פריוריטי דוחה שורה כשאין עדיין תעודה בנספחים — המסמך מצורף לפני השורות, וכל השורות נקלטות', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  t.mock.method(console, 'error', () => {});
  let attached = false;
  const rule = 'חובה לצרף תעודת משלוח חתומה על ידך, אחרתהחשבונית לא תשולם.';
  const pr = priority(t, { writes: {
    attach: async () => { attached = true; return {}; },
    addFreeLine: async () => { if (!attached) throw new Error(rule); return {}; }
  } });
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  await say('נהריה מגרש 12');
  const r = await say(BTN.done);
  assert.doesNotMatch(r.text, /לא נקלטה/);
  const names = pr.writes.map((w) => w.name);
  assert.ok(names.indexOf('attach') < names.indexOf('addFreeLine'), `הנספח לפני השורות: ${names.join(', ')}`);
});

test('⚠️ כל השורות נדחו מאותה סיבה בפריוריטי — משפט אחד לעובד עם הסיבה, ולא "שורה N לא נקלטה" לכל שורה', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  t.mock.method(console, 'error', () => {});
  const rule = 'חובה לצרף תעודת משלוח חתומה על ידך, אחרתהחשבונית לא תשולם.';
  const two = doc({ lines: [doc().lines[0], { ...doc().lines[0], description: 'בטון ב-40' }],
    totals: { subtotal: 2000, doc_discount_pct: 0, doc_discount: 0, before_vat: 2000, vat: 360, total: 2360 } });
  // מק"ט משלו — שלא ייזכר מבדיקה קודמת כמק"ט שנדחה בפרויקט (‎rejectedPart‎)
  priority(t, { reads: { findPartExact: async (c, des) => ({ PARTNAME: 'B-77', PARTDES: des, BUD_SUBCHAPTERNAME: '20', BUD_SUBCHAPTERDES: 'שלד', BUD_SUBTOPICNAME: '20-10', BUD_SUBTOPICDES: 'בטון' }) },
    writes: { addFreeLine: async () => { throw new Error(rule); } } });
  ai(t, two);
  const { say } = H.chat(t, u);
  let r = await say('קבלת סחורה', { file: H.photo() });
  r = await say('👍');
  r = await say('בלי הזמנה ❌');
  r = await say(BTN.yes);
  assert.match(r.text, /B-77/);
  r = await say(BTN.yes);
  await say('נהריה מגרש 12');
  r = await say(BTN.done);
  assert.doesNotMatch(r.text, /שורה \d .*לא נקלטה/);
  assert.match(r.text, /2 השורות לא נקלטו/);
  assert.match(r.text, /חובה לצרף תעודת משלוח חתומה/);
});

// 🛠 יומן 17.12.26: בטיוטא — "לתקן את התשלום לשוטף 15. תאריך תשלום 15.1.27" נענה "אני יכול לתקן כאן רק את שורות הטבלה"
test('טיוטא: "לתקן את התשלום לשוטף 15" — תנאי התשלום מתעדכנים בטיוטא בפריוריטי', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t, doc());
  const { say } = H.chat(t, u);
  await toProject(say);
  await say('נהריה מגרש 12');
  let r = await say(BTN.done);
  assert.match(r.text, /טיוטא לבדיקה/);
  r = await say('לתקן את התשלום לשוטף 15. תאריך תשלום 15.1.27');
  assert.doesNotMatch(r.text, /רק את שורות הטבלה/);
  const w = pr.wrote('setHeader').find((x) => x.args?.[2]?.MED_MXPAYCODE);
  assert.ok(w, `setHeader עם תנאי תשלום: ${JSON.stringify(pr.writes.map((x) => x.name))}`);
  assert.equal(w.args[2].MED_MXPAYCODE, '02');
});
