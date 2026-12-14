'use strict';
/**
 * 🗣 בן השיח בקבלת סחורה ("תוכנית — בוט שמבין שפה חופשית בזרימות.md"): כשהמזהה של השלב לא מבין, ה-AI מקבל את כל
 * הידע של הקבלה (ספקים, פרויקטים, מחסנים, תנאי תשלום, השורות) ועונה בשפה רגילה. רק לפני הטיוטא; שום דבר לא נכתב.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { BTN } = require('../../../server/whatsapp/wa-ui');

H.setup();

const PROJECTS = [{ code: 'PR1', des: 'אלעד 49 צפון', warehouse: 'W1' }, { code: 'PR2', des: 'נהריה מגרש 12', warehouse: 'W2' }];
const WAREHOUSES = [{ code: 'W1', name: 'מחסן אלעד' }, { code: 'W2', name: 'מחסן נהריה' }, { code: 'Main', name: 'ראשי' }];
const SUPPLIERS = [{ SUPNAME: 'S100', SUPDES: 'בטון הצפון' }, { SUPNAME: 'S200', SUPDES: 'מלטות אבי בע"מ' }];

const doc = () => ({
  doc_type: 'delivery_note', doc_label: 'תעודת משלוח', recipient_name: 'אשל הירדן יזום ובנין', recipient_vat: '512061185', other_ids: [],
  supplier_name: 'בטון הצפון', supplier_vat: '', doc_number: '5501', po_number: '', supplier_order_ref: '',
  date: '2026-11-09', doc_date: '2026-11-09', delivery_place: '', project_hint: '', purchase_type: 'site',
  lines: [{ description: 'בטון ב-30', supplier_code: '', qty: 5, unit: 'קוב', unit_price: 200, discount_pct: 0, line_total: 1000, handwritten: '', unclear: false, options: [] }],
  totals: { subtotal: 1000, doc_discount_pct: 0, doc_discount: 0, before_vat: 1000, vat: 180, total: 1180 },
  warnings: []
});

function priority(t) {
  return H.Fakes.priority(t, {
    findSuppliers: async (c, { name }) => {
      const hit = SUPPLIERS.filter((x) => String(name ?? '').length >= 2 && x.SUPDES.includes(String(name)));
      return { list: hit.length ? hit : name === 'בטון הצפון' ? [SUPPLIERS[0]] : [], by: 'name' };
    },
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
    receiptStatus: async () => 'טיוטא',
    readDialog: async () => []
  }, { writes: { createReceipt: async () => 'GR26000123' } });
}

/** ‎converse(input)‎ — בן השיח; שאר המשימות — קריאת המסמך, פרויקט שלא נמצא, ותשובה על השורות ש"לא קשורה" */
function ai(t, converse) {
  const asked = [];
  H.claude(t, {
    extract: () => doc(),
    project: () => ({ codes: [], question: '', unrelated: false }),
    reply: () => ({ action: 'unrelated', updates: [], renames: [], adds: [], choice: '', question: '' }),
    converse: (input) => { asked.push(input); return converse(input); }
  });
  return asked;
}
const act = (type, o = {}) => ({ type, field: '', id: '', ids: [], text: '', ...o });

test('ספק אחר בשפה חופשית באישור הכותרת: בן השיח מוצא אותו בפריוריטי ושואל, "כן" ← הכותרת עם הספק החדש', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  const asked = ai(t, (input) => {
    assert.equal(input.flow, 'goods_receipt');
    assert.equal(input.step, 'header');
    assert.equal(input.state.supplier_on_document, 'בטון הצפון');
    assert.ok(input.catalogs.supplier.some((x) => x.id === 'S200'), 'הספקים מפריוריטי לפי המילים בהודעה');
    assert.ok(input.fields.includes('pay') && input.fields.includes('vat'));
    return { say: 'מלטות אבי, נכון? 🚚', actions: [act('confirm', { field: 'supplier', id: 'S200', text: 'לקלוט על *מלטות אבי בע"מ*?' })] };
  });
  const { say } = H.chat(t, u);
  let r = await say('קבלת סחורה', { file: H.photo() });
  assert.match(r.text, /בטון הצפון/);

  r = await say('זה בכלל מהמלטה של אבי');
  assert.equal(asked.length, 1);
  assert.match(r.text, /מלטות אבי, נכון\? 🚚\n\nלקלוט על \*מלטות אבי בע"מ\*\?/);
  H.assertButtons(r.buttons, [BTN.yes, BTN.no]);

  r = await say(BTN.yes);
  assert.match(r.text, /מלטות אבי בע"מ/);
  H.assertButtons(r.buttons, [BTN.yes, 'ללא מע"מ', BTN.cancel]);
  assert.equal(pr.writes.length, 0, 'שום דבר לא נכתב בפריוריטי');
});

test('"לא יודע, תמשיך בלעדיה" בשאלת ההזמנה ← בלי הזמנה, והשורות', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, (input) => {
    assert.equal(input.step, 'order');
    assert.ok(input.catalogs.order.some((x) => x.id === 'none'));
    return { say: 'בסדר, בלי הזמנה 👍', actions: [act('set', { field: 'order', id: 'none' })] };
  });
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  let r = await say('👍');
  assert.match(r.text, /אין הזמנות פתוחות/);
  r = await say('תמשיך בלעדיה');
  assert.match(r.text, /^בסדר, בלי הזמנה 👍\n\n/);
  assert.match(r.text, /זה מה שהתקבל בפועל/);
});

test('תנאי תשלום ומע"מ במשפט אחד באישור הכותרת — שני השינויים, ותשובה אחת', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, () => ({ say: 'עדכנתי ✅', actions: [act('set', { field: 'pay', id: '05' }), act('set', { field: 'vat', id: 'no' })] }));
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  const r = await say('תעשה את זה שישים יום והם פטורים');
  assert.match(r.text, /^עדכנתי ✅/);
  assert.match(r.text, /שוטף \+ 60/);
  H.assertButtons(r.buttons, [BTN.yes, 'עם מע"מ', BTN.cancel]);
});

test('"נהריה" בבדיקת השורות — בן השיח מסביר שזה פרויקט, והשאלה על השורות חוזרת (לא יוצא מהקבלה)', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, (input) => {
    assert.equal(input.step, 'lines');
    assert.ok(!input.fields.includes('project'), 'פרויקט — רק משלב הפרויקט');
    return { say: 'נהריה זה פרויקט 🙂 אקבע אותו כשנגיע לפרויקט.', actions: [act('chat')] };
  });
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say('👍');
  let r = await say('בלי הזמנה ❌');
  assert.match(r.text, /זה מה שהתקבל בפועל/);
  r = await say('נהריה');
  assert.match(r.text, /^נהריה זה פרויקט 🙂 אקבע אותו כשנגיע לפרויקט\.\n\n/);
  assert.match(r.text, /זה מה שהתקבל בפועל/);
  H.assertButtons(r.buttons, [BTN.yes, BTN.cancel]);
});

test('פרויקט בתיאור חופשי ("זה ליד הים") ← בן השיח קובע אותו, והקבלה ממשיכה למחסן', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, (input) => {
    assert.equal(input.step, 'project');
    assert.equal(input.catalogs.project.length, 2);
    return { say: '', actions: [act('set', { field: 'project', id: 'PR2' })] };
  });
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say('👍');
  await say('בלי הזמנה ❌');
  await say(BTN.yes);
  let r = await say(BTN.yes);
  assert.match(r.text, /לאיזה פרויקט לשייך/);
  r = await say('זה ליד הים');
  assert.match(r.text, /📁 הפרויקט: \*נהריה מגרש 12\* \(PR2\)/);
  assert.doesNotMatch(r.text, /לא מצאתי פרויקט/);
});

test('בן השיח לא זמין — הקבלה עונה כמו קודם', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, () => { throw new Error('שירות לא זמין'); });
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say('👍');
  const r = await say('תמשיך בלעדיה');
  assert.match(r.text, /כתבו מספר הזמנה/);
});
