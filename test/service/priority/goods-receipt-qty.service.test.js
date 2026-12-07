'use strict';
/**
 * קבלת סחורה — תיקון כמות בשלב "זה מה שהתקבל בפועל?" (סקירה 6.12.26): ליד שורה בתעודה נכתב מספר ביד, והבוט שאל
 * "20 או 2?". העובדת כתבה "קפה עלית 8", "8", "כמות 8" — ושש הודעות הבוט שאל שוב "20 או 2?". מספר שהעובד כתב גובר:
 *   • מספר לבד / "כמות 8" — הכמות של השורה שהבוט שאל עליה;
 *   • "<שם פריט> <מספר>" — הכמות של השורה שהשם שלה מתאים.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { BTN } = require('../../../server/whatsapp/wa-ui');

H.setup();

const line = (description, qty, extra = {}) => ({ description, supplier_code: '', qty, unit: 'יח\'', unit_price: 10, discount_pct: 0, line_total: qty * 10, handwritten: '', unclear: false, options: [], ...extra });
const doc = () => ({
  doc_type: 'delivery_note', doc_label: 'תעודת משלוח', recipient_name: 'אשל הירדן יזום ובנין', recipient_vat: '512061185', other_ids: [],
  supplier_name: 'ציוד משרדי', supplier_vat: '', doc_number: '7701', po_number: '', supplier_order_ref: '',
  date: '2026-12-06', doc_date: '2026-12-06', delivery_place: '', project_hint: '', purchase_type: 'site',
  lines: [line('חב כפיות פלסטיק', 5), line('קפה עלית 100 ג', 20, { handwritten: 'נכתב ביד 8', unclear: true, options: [20, 2] })],
  totals: { subtotal: 250, doc_discount_pct: 0, doc_discount: 0, before_vat: 250, vat: 45, total: 295 }, warnings: []
});

function setup(t) {
  H.companies(t, 'test11');
  const u = H.worker();
  H.Fakes.priority(t, {
    findSuppliers: async () => ({ list: [{ SUPNAME: 'S200', SUPDES: 'ציוד משרדי' }], by: 'name' }),
    findReceiptByBooknum: async () => null, openOrders: async () => [], getOrder: async () => null,
    supplierHistory: async () => [], recentLines: async () => []
  });
  const asked = [];
  // ה-AI של "מה לתקן בשורות" — כמו ביומן: שואל שוב "20 או 2?" על כל דבר
  H.claude(t, {
    extract: () => doc(),
    reply: (input) => { asked.push(input); return { action: 'clarify', question: 'בשורה 2 (קפה עלית) — 20 או 2?' }; }
  });
  return { ...H.chat(t, u), asked };
}

async function toLines(say) {
  await say('קבלת סחורה', { file: H.photo() });
  await say(BTN.yes);
  const r = await say('בלי הזמנה ❌');
  assert.match(r.text, /זה מה שהתקבל בפועל/);
  return r;
}

for (const answer of ['8', 'כמות 8']) {
  test(`"${answer}" כשהבוט שאל על שורה לא ברורה — זו הכמות שלה, גם כשאינה אחת האפשרויות`, async (t) => {
    const { say } = setup(t);
    await toLines(say);
    const r = await say(answer);
    assert.match(r.text, /קפה עלית 100 ג[\s\S]{0,40}התקבל: \*8\*/);
    assert.doesNotMatch(r.text, /20 או 2/);
    // והשורה כבר לא פתוחה: "כן" ממשיך לשלב הבא
    const r2 = await say(BTN.yes);
    assert.doesNotMatch(r2.text, /קודם שורה/);
  });
}

test('"קפה עלית 8" — הכמות של השורה שהשם שלה מתאים, בלי לשאול', async (t) => {
  const { say, asked } = setup(t);
  await toLines(say);
  const r = await say('קפה עלית 8');
  assert.match(r.text, /קפה עלית 100 ג[\s\S]{0,40}התקבל: \*8\*/);
  assert.doesNotMatch(r.text, /20 או 2/);
  assert.equal(asked.length, 0, 'בלי AI');
});

test('"כפיות 7" — שורה ברורה, בשם — משנה רק אותה', async (t) => {
  const { say } = setup(t);
  await toLines(say);
  const r = await say('כפיות 7');
  assert.match(r.text, /חב כפיות פלסטיק[\s\S]{0,40}התקבל: \*7\*/);
});
