'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const C = require('../../../server/agents/calculators');

const boq = (input) => C.run('calc_boq', input);
const types = (r) => r.issues.map((i) => i.type);

test('כתב כמויות — סכום לשורה, לפרק, ומע"מ 18%', () => {
  const r = boq({ lines: [
    { code: '02.01.0010', description: 'בטון ב-30 ביסודות', unit: 'מ"ק', qty: 45, unit_price: 1250 },
    { code: '01.01.0010', description: 'חפירה', unit: 'מ"ק', qty: 300, unit_price: 42.5 },
    { code: '02.02.0020', description: 'ברזל זיון', unit: 'טון', qty: 4.2, unit_price: 5800 },
  ] });
  assert.equal(r.lines[0].total, 56250);
  assert.equal(r.lines[2].total, 24360);
  assert.equal(r.totals.subtotal, 93360);
  assert.equal(r.totals.vat, 16804.8);
  assert.equal(r.totals.total_with_vat, 110164.8);
  assert.deepEqual(r.chapters.map((c) => [c.chapter, c.lines, c.total]), [['01', 1, 12750], ['02', 2, 80610]]);
  assert.deepEqual(r.issues, []);
});

test('כתב כמויות — הנחה, בלתי צפוי, הצמדה ואז מע"מ', () => {
  const r = boq({
    lines: [{ code: '10.01.0010', unit: 'מ"ר', qty: 100, unit_price: 200 }],
    discount_pct: 5, contingency_pct: 10, base_index: 120, current_index: 126, vat_rate: 0.17,
  });
  assert.equal(r.totals.subtotal, 20000);
  assert.equal(r.totals.discount, -1000);
  assert.equal(r.totals.after_discount, 19000);
  assert.equal(r.totals.contingency, 1900);
  assert.equal(r.totals.indexation, 1045); // 20,900 × 5%
  assert.equal(r.totals.before_vat, 21945);
  assert.equal(r.totals.vat, 3730.65);
});

test('בדיקת הצעה — טעות חשבון מדווחת, עיגול לא', () => {
  const r = boq({ lines: [
    { code: '09.01.0010', unit: 'מ"ר', qty: 10, unit_price: 1200, total: 12500 },
    { code: '09.01.0020', unit: 'מ"ר', qty: 3, unit_price: 33.33, total: 100 },
  ] });
  assert.deepEqual(types(r), ['arithmetic']);
  assert.match(r.issues[0].note, /12500.*12000.*500/);
  assert.equal(r.totals.subtotal, 12099.99); // הסכום הנכון, לא מה שכתוב
});

test('בדיקת הצעה — סעיף כפול, יחידה, כמות 0, קומפלט, מחיר חסר', () => {
  const r = boq({ lines: [
    { code: '00.01.0010', unit: 'קומפלט', qty: 2, unit_price: 100 },
    { code: '00.01.0010', unit: 'ארגז', qty: 0, unit_price: 5 },
    { code: '04.01.0010', qty: 5 },
  ] });
  assert.deepEqual(types(r).sort(),
    ['duplicate_code', 'lump_sum_qty', 'missing_price', 'missing_unit', 'unknown_unit', 'zero_qty']);
  assert.equal(r.lines[0].unit, "קומפ'");
});

test('יחידות — כתיבים חלופיים מתנרמלים', () => {
  const r = boq({ lines: ['מק', 'מ״ר', 'מטר', 'יח', 'ק"ג', 'm3'].map((unit, i) => ({ code: `01.01.00${i}0`, unit, qty: 1, unit_price: 1 })) });
  assert.deepEqual(r.lines.map((l) => l.unit), ['מ"ק', 'מ"ר', 'מ"א', "יח'", 'ק"ג', 'מ"ק']);
  assert.deepEqual(r.issues, []);
});

test('חשבון חלקי — מה בוצע, אחוז מהחוזה, וחריגה; בלי בלתי צפוי', () => {
  const r = boq({
    contingency_pct: 10,
    lines: [
      { code: '02.01.0010', unit: 'מ"ק', qty: 10, unit_price: 1000, executed_qty: 12 },
      { code: '05.01.0010', unit: 'מ"ר', qty: 100, unit_price: 50, executed_qty: 40 },
    ],
  });
  assert.equal(r.lines[0].executed_pct, 120);
  assert.equal(r.executed.subtotal, 14000);
  assert.equal(r.executed.contingency, 0);
  assert.equal(r.executed.pct_of_contract, 93.3);
  assert.deepEqual(types(r), ['overrun']);
  assert.equal(r.chapters.find((c) => c.chapter === '05').executed_total, 2000);
});

test('פרק — מהשדה chapter, או "ללא פרק"; הרבה שורות — בלי פירוט', () => {
  const r = boq({ lines: [{ chapter: 'פיתוח', unit: 'מ"א', qty: 1, unit_price: 1 }, { unit: 'מ"א', qty: 1, unit_price: 1 }] });
  assert.deepEqual(r.chapters.map((c) => c.chapter).sort(), ['ללא פרק', 'פיתוח'].sort());
  const many = boq({ lines: Array.from({ length: 200 }, (_, i) => ({ code: `01.01.${i}`, unit: 'מ"א', qty: 1, unit_price: 1 })) });
  assert.equal(many.lines, undefined);
  assert.match(many.lines_note, /200 שורות/);
});

test('קלט לא תקין', () => {
  assert.throws(() => boq({}), /lines/);
  assert.throws(() => boq({ lines: [] }), /lines/);
  assert.throws(() => boq({ lines: [{ unit: 'מ"ר' }] }), /חסר שדה חובה: qty/);
  assert.throws(() => boq({ lines: [{ qty: 1, price: 3 }] }), /שדה לא מוכר: price/);
  assert.throws(() => boq({ lines: [{ qty: 1 }], base_index: 100 }), /base_index וגם current_index/);
  assert.throws(() => boq({ lines: [{ qty: 1 }], vat: 0.18 }), /שדה לא מוכר: vat/);
});

test('הסוכן boq — רשום ב-agents.json עם המחשבון, ויש לו סקיל וקובצי עזר', () => {
  const root = path.join(__dirname, '../../../server/ai');
  const def = JSON.parse(fs.readFileSync(path.join(root, 'agents.json'), 'utf8')).agents.boq;
  assert.ok(def, 'אין סוכן boq');
  assert.deepEqual(def.calc, ['calc_boq']);
  const skill = fs.readFileSync(path.join(root, 'agents/boq/SKILL.md'), 'utf8');
  for (const ref of skill.match(/references\/[\w-]+\.md/g)) {
    assert.ok(fs.existsSync(path.join(root, 'agents/boq', ref)), ref);
  }
});
