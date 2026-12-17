'use strict';
/**
 * ⚡ קבלת סחורה מהירה ("תוכנית — קבלת סחורה ודרישת רכש מהירות.md", 15.12.26), מקצה לקצה מול זיופים:
 * בפעם הראשונה — "מהירה / רגילה"; טיוטא אחת לפני הכתיבה ("פתח טיוטה"), שינוי בשפה חופשית בשני השלבים,
 * הטיוטא בפריוריטי בלי PDF, נספח בלי שאלה, "סיום" ← סופית. ספק שלא נמצא — עוצר.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const Prefs = require('../../../server/priority/priority-prefs');
const FastMode = require('../../../server/priority/fast-mode');
const { BTN } = require('../../../server/whatsapp/wa-ui');

H.setup();

const PROJECTS = [{ code: 'PR1', des: 'אלעד 49 צפון' }, { code: 'PR2', des: 'נהריה מגרש 12' }];
const WAREHOUSES = [{ code: 'W1', name: 'מחסן אלעד' }, { code: 'W2', name: 'מחסן נהריה' }, { code: 'Main', name: 'ראשי' }];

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

function priority(t, { suppliers = [{ SUPNAME: 'S100', SUPDES: 'בטון הצפון' }], reads = {}, writes = {} } = {}) {
  const state = { status: 'טיוטא', head: null };
  const pr = H.Fakes.priority(t, {
    findSuppliers: async () => ({ list: suppliers, by: 'name', weak: false }),
    findReceiptByBooknum: async () => null,
    openOrders: async () => [],
    getOrder: async () => null,
    findPartExact: async (c, des) => ({ PARTNAME: 'B-30', PARTDES: des, BUD_SUBCHAPTERNAME: '20', BUD_SUBCHAPTERDES: 'שלד', BUD_SUBTOPICNAME: '20-10', BUD_SUBTOPICDES: 'בטון' }),
    supplierHistory: async () => [], recentLines: async () => [], receiptLines: async () => [], generalCoding: async () => null, partByCode: async () => null,
    projectChapters: async () => null,
    projects: async () => PROJECTS,
    projectWarehouses: async (c, code) => WAREHOUSES.filter((w) => w.code === (code === 'PR1' ? 'W1' : 'W2')),
    warehouseExists: async (c, code) => WAREHOUSES.some((w) => w.code === code),
    warehouses: async () => WAREHOUSES, warehouseOf: async () => 'Main', defaultWarehouse: async () => 'Main',
    receiptStatus: async () => state.status, readDialog: async () => [],
    readReceipt: async (c, docno) => ({
      DOCNO: docno, CDES: 'בטון הצפון', SUPNAME: 'S100', BOOKNUM: '5501', CURDATE: '2026-11-09', STATDES: state.status,
      PROJDOCNO: state.head?.project ?? '', PROJDES: '', TOWARHSNAME: state.head?.warehouse ?? '', MED_MXPAYCODE: '04',
      DISPRICE: 1000, VAT: 180, TOTPRICE: 1180, lines: [{ KLINE: 1, PARTNAME: 'B-30', PDES: 'בטון ב-30', TQUANT: 5, PRICE: 200, QPRICE: 1000 }], files: []
    }),
    ...reads
  }, {
    writes: {
      createReceipt: async (c, head) => { state.head = head; return 'GR26000123'; },
      finalizeReceipt: async () => { state.status = 'סופית'; return {}; },
      cancelReceipt: async () => { state.status = 'מבוטלת'; return {}; },
      attach: async () => 7,
      ...(typeof writes === 'function' ? writes(state) : writes)
    }
  });
  return { ...pr, state };
}

const ai = (t, d = doc()) => H.claude(t, {
  extract: () => d,
  project: () => ({ codes: [], question: '', unrelated: false }),
  reply: () => ({ action: 'unrelated' })
});

function fastOn(t) {
  H.D.setSetting('priority_fast_mode', true);
  t.after(() => H.D.setSetting('priority_fast_mode', false));
}

test('⚡ פעם ראשונה: "מהירה / רגילה?" לפני הקריאה; "מהירה" ← טיוטא אחת, בלי כתיבה; "פתח טיוטה" ← GR בלי PDF; שינוי על הטיוטא; נספח בלי שאלה; "סיום" ← סופית', async (t) => {
  H.companies(t, 'test11');
  fastOn(t);
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: PROJECTS[0], warehouse: 'W1' });
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);

  let r = await say('קבלת סחורה', { file: H.photo() });
  assert.match(r.text, /קבלת סחורה מהירה/);
  H.assertButtons(r.buttons, [FastMode.BTN_FAST, FastMode.BTN_REGULAR]);
  assert.equal(pr.writes.length, 0);

  r = await say(FastMode.BTN_FAST);
  assert.match(r.text, /מעכשיו קבלת סחורה תהיה \*מהירה\*/);
  assert.match(r.text, /טיוטא לבדיקה\* \(עוד לא נכתב בפריוריטי\)/);
  assert.match(r.text, /בטון הצפון/);
  assert.match(r.text, /אלעד 49 צפון/, 'הפרויקט — הבחירה האחרונה, בלי לשאול');
  assert.match(r.text, /\*1\.\* בטון ב-30\n {3}5 קוב × /);
  assert.match(r.text, /B-30/);
  assert.match(r.text, /✅ תואם למסמך/);
  H.assertButtons(r.buttons, [FastMode.BTN_OPEN, BTN.cancel]);
  assert.equal(pr.writes.length, 0, 'עד "פתח טיוטה" — כלום בפריוריטי');
  assert.equal(FastMode.choice(u.id, 'gr'), true, 'הבחירה נשמרה');

  r = await say('טוב, בוא נחזור לקבלת סחורה שהתחלנו');
  assert.match(r.text, /ממשיכים בקבלת הסחורה/);
  assert.match(r.text, /בטון הצפון/);
  assert.equal(pr.writes.length, 0);

  // שינוי בטיוטא לבדיקה — טיוטא חדשה, עדיין בלי כתיבה
  r = await say('שורה 1 כמות 4');
  assert.match(r.text, /בטון ב-30: 5 ← 4/);
  assert.match(r.text, /4 קוב × /);
  assert.equal(pr.writes.length, 0);

  r = await say(FastMode.BTN_OPEN);
  assert.match(r.text, /קבלת סחורה GR26000123\* — טיוטא בפריוריטי/);
  assert.equal(r.files.length, 0, 'בלי PDF');
  H.assertButtons(r.buttons, [BTN.done, BTN.cancel]);
  assert.equal(pr.wrote('createReceipt').length, 1);
  assert.equal(pr.wrote('addFreeLine')[0].args[2].qty, 4);

  // שינוי על הטיוטא שכבר בפריוריטי — השורות נכתבות מחדש באותו GR
  r = await say('שורה 1 כמות 3');
  assert.match(r.text, /GR26000123\* — טיוטא בפריוריטי/);
  assert.match(r.text, /3 קוב × /);
  assert.equal(pr.wrote('createReceipt').length, 1, 'לא נפתח GR חדש');
  assert.equal(pr.wrote('deleteLines').length, 1);
  assert.equal(pr.wrote('addFreeLine').at(-1).args[2].qty, 3);

  // צילום אחרי שנפתחה הטיוטא — נספח, בלי לשאול
  const attached = pr.wrote('attach').length;
  r = await say('', { file: H.photo('goods.jpg') });
  assert.match(r.text, /צורף ל-GR26000123/);
  assert.equal(pr.wrote('attach').length, attached + 1);

  r = await say(BTN.done);
  assert.match(r.text, /GR26000123\* נקלטה כסופית/);
  assert.deepEqual(pr.wrote('finalizeReceipt').map((w) => w.args), [['test11', 'GR26000123']]);
});

test('⚡ "רגילה" בפעם הראשונה — התהליך הרגיל, ונשמר; "קבלת סחורה מהירה" — מחליף', async (t) => {
  H.companies(t, 'test11');
  fastOn(t);
  const u = H.worker();
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  let r = await say('קבלת סחורה', { file: H.photo() });
  H.assertButtons(r.buttons, [FastMode.BTN_FAST, FastMode.BTN_REGULAR]);
  r = await say(FastMode.BTN_REGULAR);
  assert.match(r.text, /בתהליך \*הרגיל\*/);
  assert.match(r.text, /קבלת סחורה\* — תעודת משלוח 5501/, 'אישור הכותרת — כמו תמיד');
  assert.equal(FastMode.choice(u.id, 'gr'), false);
  await say(BTN.cancel);
  r = await say('קבלת סחורה מהירה');
  assert.match(r.text, /מעכשיו קבלת סחורה תהיה \*מהירה\*/);
  assert.equal(FastMode.choice(u.id, 'gr'), true);
});

test('⚡ "רגילה" באמצע הטיוטא לבדיקה — חוזרים לתהליך הרגיל מאותה נקודה (נספחים)', async (t) => {
  H.companies(t, 'test11');
  fastOn(t);
  const u = H.worker();
  FastMode.set(u.id, 'gr', true);
  Prefs.remember(u.id, { company: 'test11', project: PROJECTS[0], warehouse: 'W1' });
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  let r = await say('קבלת סחורה', { file: H.photo() });
  assert.match(r.text, /טיוטא לבדיקה/);
  r = await say('אני רוצה קבלת סחורה רגילה');
  assert.match(r.text, /בתהליך \*הרגיל\*/);
  assert.match(r.text, /נספחים/);
  H.assertButtons(r.buttons, [BTN.done]);
  assert.equal(FastMode.choice(u.id, 'gr'), false);
  assert.equal(pr.writes.length, 0);
});

test('⚡ ספק שלא נמצא — עוצר (חובה): "ספק חדש — לרכש", בלי טיוטא', async (t) => {
  H.companies(t, 'test11');
  fastOn(t);
  const u = H.worker();
  FastMode.set(u.id, 'gr', true);
  const pr = priority(t, { suppliers: [] });
  ai(t);
  const { say } = H.chat(t, u);
  const r = await say('קבלת סחורה', { file: H.photo() });
  assert.match(r.text, /לא מצאתי בפריוריטי את הספק/);
  assert.ok(r.buttons.some((b) => /ספק חדש/.test(b)), `כפתור "ספק חדש": ${JSON.stringify(r.buttons)}`);
  assert.doesNotMatch(r.text, /טיוטא לבדיקה/);
  assert.equal(pr.writes.length, 0);
});

test('⚡ ההגדרה כבויה — אין שאלה, התהליך הרגיל', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  const r = await say('קבלת סחורה', { file: H.photo() });
  assert.match(r.text, /קבלת סחורה\* — תעודת משלוח 5501/);
  assert.doesNotMatch(r.text, /מהירה/);
});

test('⚡ פרויקט אחר על הטיוטא: קודם מוחקים את השורות, אחר כך הכותרת (פריוריטי לא מחליף פרויקט בתעודה עם שורות — test11, 15.12.26)', async (t) => {
  H.companies(t, 'test11');
  fastOn(t);
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: PROJECTS[0], warehouse: 'W1' });
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(FastMode.BTN_FAST);
  await say(FastMode.BTN_OPEN);
  const from = pr.writes.length;
  const r = await say('פרויקט נהריה');
  const names = pr.writes.slice(from).map((w) => w.name);
  assert.ok(names.indexOf('deleteLines') >= 0 && names.indexOf('deleteLines') < names.findIndex((n, i) => n === 'setHeader' && pr.writes[from + i].args[2].PROJDOCNO), `הסדר: ${names.join(', ')}`);
  assert.ok(pr.wrote('setHeader').some((w) => w.args[2].PROJDOCNO === 'PR2'));
  assert.match(r.text, /נהריה מגרש 12/);
});

test('⚡ הפרויקט נדחה בפריוריטי — הטיוטא מציגה את הפרויקט שבפריוריטי, לא את השינוי', async (t) => {
  H.companies(t, 'test11');
  fastOn(t);
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: PROJECTS[0], warehouse: 'W1' });
  const pr = priority(t);
  const Priority = require('../../../server/integrations/priority');
  const orig = Priority.setHeader;
  t.mock.method(Priority, 'setHeader', async (c, docno, f) => { if (f.PROJDOCNO) throw new Error('לא ניתן לרשום פרויקט לתעודה עם פירוט'); return orig(c, docno, f); });
  ai(t);
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(FastMode.BTN_FAST);
  await say(FastMode.BTN_OPEN);
  const r = await say('פרויקט נהריה');
  assert.match(r.text, /הפרויקט לא עודכן בטיוטא — הטיוטא נשארה כמו שהייתה/);
  assert.match(r.text, /📁 פרויקט: \*אלעד 49 צפון\*/);
  assert.doesNotMatch(r.text, /📁 פרויקט: \*נהריה/);
  assert.ok(pr.wrote('createReceipt').length === 1);
});

test('🏬 פרויקט בלי מחסנים ידועים — לא המחסן האחרון של העובד (של פרויקט אחר), אלא מחסן הפרויקט (GR26000464, a160226 15.12.26)', async (t) => {
  H.companies(t, 'test11');
  fastOn(t);
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: PROJECTS[0], warehouse: 'W1' });
  const pr = priority(t, { reads: {
    projectWarehouses: async (c, code) => (code === 'PR1' ? [WAREHOUSES[0]] : []),
    warehouseOf: async (c, code) => (code === 'PR2' ? 'W2' : 'Main')
  } });
  ai(t);
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(FastMode.BTN_FAST);
  await say('פרויקט נהריה');
  await say(FastMode.BTN_OPEN);
  const [head] = pr.wrote('createReceipt');
  assert.equal(head.args[1].project, 'PR2');
  assert.equal(head.args[1].warehouse, 'W2', 'לא W1 — המחסן של אלעד היה מעביר את הקבלה לפרויקט אלעד');
});

test('📁 הפרויקט קובע, לא המחסן: פריוריטי העביר את הקבלה לפרויקט של המחסן — הבוט מחזיר את הפרויקט שנבחר, לפני השורות (15.12.26)', async (t) => {
  H.companies(t, 'test11');
  fastOn(t);
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: PROJECTS[0], warehouse: 'W1' });
  // כמו בפריוריטי: נפתח על מחסן W2 (של PR2) ועובר ל-PR2; מחסן W2 מעביר ל-PR2; פרויקט בלי שורות — מתקבל
  const pr = priority(t, { writes: (state) => ({
    createReceipt: async (c, head) => { state.head = { ...head, warehouse: 'W2', project: 'PR2' }; return 'GR26000123'; },
    setHeader: async (c, docno, f) => {
      if (f.TOWARHSNAME) { state.head.warehouse = f.TOWARHSNAME; if (f.TOWARHSNAME === 'W2') state.head.project = 'PR2'; }
      if (f.PROJDOCNO) state.head.project = f.PROJDOCNO;
      return {};
    }
  }) });
  ai(t);
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(FastMode.BTN_FAST);
  const r = await say(FastMode.BTN_OPEN);
  assert.equal(pr.state.head.project, 'PR1', 'הפרויקט שנבחר — לא של המחסן');
  const order = pr.writes.map((w) => w.name).filter((n) => /setHeader|addLine/.test(n));
  const fix = pr.writes.findIndex((w) => w.name === 'setHeader' && w.args[2]?.PROJDOCNO === 'PR1');
  assert.ok(fix >= 0, `הפרויקט הוחזר: ${order}`);
  assert.ok(!pr.writes.slice(0, fix).some((w) => w.name === 'addLine'), 'לפני השורות');
  assert.match(r.text, /📁 פרויקט: \*אלעד 49 צפון\* \(PR1\)/);
  assert.doesNotMatch(r.text, /לא הצלחתי לתקן/);
});

test('📁 הפרויקט לא חזר גם אחרי התיקון — הטיוטא מציגה את מה שבפריוריטי, עם אזהרה', async (t) => {
  H.companies(t, 'test11');
  fastOn(t);
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: PROJECTS[0], warehouse: 'W1' });
  priority(t, { reads: {
    readReceipt: async (c, docno) => ({
      DOCNO: docno, CDES: 'בטון הצפון', SUPNAME: 'S100', BOOKNUM: '5501', CURDATE: '2026-11-09', STATDES: 'טיוטא',
      PROJDOCNO: 'PR2', PROJDES: 'נהריה מגרש 12', TOWARHSNAME: 'W2', TOWARHSDES: 'מחסן נהריה', MED_MXPAYCODE: '04',
      DISPRICE: 1000, VAT: 180, TOTPRICE: 1180, lines: [{ KLINE: 1, PARTNAME: 'B-30', PDES: 'בטון ב-30', TQUANT: 5, PRICE: 200, QPRICE: 1000 }], files: []
    })
  } });
  ai(t);
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(FastMode.BTN_FAST);
  const r = await say(FastMode.BTN_OPEN);
  assert.match(r.text, /הקבלה נרשמה בפריוריטי על פרויקט \*נהריה מגרש 12\* \(PR2\) ולא על \*אלעד 49 צפון\* \(PR1\), ולא הצלחתי לתקן/);
  assert.match(r.text, /📁 פרויקט: \*נהריה מגרש 12\* \(PR2\)/);
});

/*
 * 📍 באג (סקירה 15.12.26): בטיוטא המהירה "פרויקט כללי", "איזור בפרויקט כללי" ו"אזור בפרויקט כללי" נקראו כחיפוש מק"ט
 * ("לא מצאתי מק"ט שמתאים בדיוק ל…") — "כללי" מכיל "כל", והמילה "כללי" — מק"ט כללי. האזור נשאר "בדק", והקבלה נסגרה עליו.
 */
function fixedArea(t) {
  const Reports = require('../../../server/integrations/priority-reports');
  const row = (des, code) => `<tr><td></td><td></td><td>${des}</td><td>${code}</td></tr>`;
  const html = '<table><tr><th>תאור עץ מרכזי רווח</th><th>קוד עץ מרכזי רווח</th><th>תאור מרכז רווח</th><th>מרכז רווח</th></tr>'
    + '<tr><td>חתך: 3</td></tr>' + row('שלד', '20') + row('כללי', '101') + row('בדק', '200') + row('מבנה A', 'S0')
    + '<tr><td>חתך: 4</td></tr>' + row('בטון', '20-10') + row('אינסטלציה', '200-07') + '</table>';
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => { if (name === 'PROFITCENTERS') return { html, empty: false }; throw new Error('לא בבדיקה'); });
  t.mock.method(console, 'error', () => {});
  const gl = (ch, tp) => ({ PARTNAME: 'X-1', PDES: 'פריט', BUD_SUBCHAPTERNAME: ch, BUD_SUBTOPICNAME: tp });
  return { projectChapters: async () => null,
    receiptLines: async () => [{ DOC: 1, DOCNO: 'GR1', PROJDOCNO: 'PR1', lines: [gl('200', '200-07'), gl('200', '200-07')] }] };
}

for (const words of ['אזור בפרויקט כללי', 'איזור בפרויקט כללי', 'אזור כללי']) {
  test(`📍 ⚡ "${words}" בטיוטא לבדיקה — משנה את האזור, לא חיפוש מק"ט`, async (t) => {
    H.companies(t, 'test11');
    fastOn(t);
    const u = H.worker();
    Prefs.remember(u.id, { company: 'test11', project: PROJECTS[0], warehouse: 'W1' });
    FastMode.set(u.id, 'gr', true);
    const pr = priority(t, { reads: fixedArea(t) });
    ai(t);
    const { say } = H.chat(t, u);
    let r = await say('קבלת סחורה', { file: H.photo() });
    assert.match(r.text, /אזור בפרויקט: \*בדק\* \(200\)/);
    r = await say(words);
    assert.doesNotMatch(r.text, /לא מצאתי מק"ט/);
    assert.match(r.text, /אזור בפרויקט: \*כללי\* \(101\)/);
    r = await say(FastMode.BTN_OPEN);
    assert.equal(pr.wrote('addFreeLine')[0].args[2].chapter, '101');
  });
}

test('📍 ⚡ "פרויקט נהריה" ו"אזור כללי" אחרי "פתח טיוטה" — על הטיוטא בפריוריטי, לא חיפוש מק"ט', async (t) => {
  H.companies(t, 'test11');
  fastOn(t);
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: PROJECTS[0], warehouse: 'W1' });
  FastMode.set(u.id, 'gr', true);
  const pr = priority(t, { reads: fixedArea(t) });
  ai(t);
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(FastMode.BTN_OPEN);
  let r = await say('איזור בפרויקט כללי');
  assert.doesNotMatch(r.text, /לא מצאתי מק"ט/);
  assert.match(r.text, /GR26000123\* — טיוטא בפריוריטי/);
  assert.match(r.text, /אזור בפרויקט: \*כללי\* \(101\)/);
  assert.equal(pr.wrote('addFreeLine').at(-1).args[2].chapter, '101');
  r = await say('פרויקט כללי');
  assert.doesNotMatch(r.text, /לא מצאתי מק"ט/);
});
