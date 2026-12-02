'use strict';
/**
 * 🧾 "לחשבונית ספק" בלוח התשלומים (‎server/priority/to-invoice.js‎; "אפיון — מעקב אישורים ותשלומים.md" סעיף 9):
 * מי רשאי, אילו שורות, יצירת הטיוטא ומשיכת התעודה, לא פעמיים, ומה קורה כשהמשיכה נכשלת.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const T = require('../../../server/priority/to-invoice');

boot();
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const admin = user({ full_name: 'מנהל', role: 'admin' });
const finDept = Number(D.run("INSERT INTO departments (name, created_at) VALUES (?, ?)", `הנהלת חשבונות ${Date.now()}`, D.nowIso()).lastInsertRowid);
const fin = user({ full_name: 'רבקה מהנה"ח' });
D.run('UPDATE users SET department_id = ? WHERE id = ?', finDept, fin.id);
const plain = user({ full_name: 'עובד רגיל' });

function item(ref, o = {}) {
  const [company, type, docno] = ref.split(':');
  const data = { ref, company, type, docno, supplier: { code: '601997', name: 'דאר אלביאן' }, project: { code: '', name: '' }, amount: 1.18, ...o.data };
  D.run(`INSERT OR REPLACE INTO payment_items (ref, org_id, company, type, docno, stage, amount, data, first_seen, last_seen, stage_at)
    VALUES (?,1,?,?,?,?,?,?,?,?,?)`, ref, company, type, docno, o.stage ?? 'open', 1.18, JSON.stringify(data), D.nowIso(), D.nowIso(), D.nowIso());
}
const reset = () => { D.run('DELETE FROM payment_items'); D.setSetting(T.MAP, {}); };

test('allowed — כל מי שרואה את לוח התשלומים המלא, גם הנהלה בלי מחלקה בשם "כספים" (באג 02.12.26: משתמש הנהלת החשבונות לא ראה את הכפתור)', () => {
  const exec = user({ full_name: 'הנהלת חשבונות — הנהלה', role: 'executive' });
  assert.equal(T.allowed(actor(exec)), true);
});

test('allowed — מחלקת כספים / הנהלת חשבונות ומנהל מערכת; עובד אחר — לא', () => {
  assert.equal(T.allowed(actor(admin)), true);
  assert.equal(T.allowed(actor(fin)), true);
  assert.equal(T.allowed(actor(plain)), false);
  assert.equal(T.allowed(null), false);
});

test('supports — בינתיים רק קבלות סחורה', () => {
  assert.equal(T.supports('receipt'), true);
  assert.equal(T.supports('partial'), false);
  assert.equal(T.supports('deal'), false);
});

test('create — מספר החשבונית מהחלון: טיוטת חשבונית לספק של המסמך, הקבלה נמשכת; הקישור לחשבונית', async (t) => {
  reset();
  item('test11:receipt:GR26000047', { data: { booknum: 'RL117457' } });
  const p = Fakes.priority(t, {}, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T12' }) } });
  const r = await T.create(actor(fin), 'test11:receipt:GR26000047', { booknum: 'INV-5541' });
  assert.equal(r.ivnum, 'T12');
  assert.equal(r.existing, false);
  assert.match(r.link, /priform@PINVOICES:T12:test11:/);
  const [co, args] = p.wrote('createSupplierInvoice')[0].args;
  assert.equal(co, 'test11');
  assert.equal(args.supname, '601997');
  assert.equal(args.booknum, 'INV-5541');
  assert.match(args.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(p.wrote('pullToInvoice')[0].args, ['test11', 'T12', 'GR26000047']);
  assert.equal(D.getSetting(T.MAP, {})['test11:receipt:GR26000047'].ivnum, 'T12');
});

test('create — קבלה שכבר מקושרת לחשבונית בפריוריטי (IVBOODNUM): פותחים אותה, בלי ליצור', async (t) => {
  reset();
  item('test11:receipt:GR6', { data: { linkedInvoice: 'GI26000005' } });
  const p = Fakes.priority(t, {});
  const r = await T.create(actor(fin), 'test11:receipt:GR6');
  assert.deepEqual({ ivnum: r.ivnum, existing: r.existing }, { ivnum: 'GI26000005', existing: true });
  assert.match(r.link, /PINVOICES:GI26000005/);
  assert.equal(p.writes.length, 0);
});

test('create — לחיצה שנייה: החשבונית עוד קיימת ומושכת את התעודה — אותה, בלי ליצור', async (t) => {
  reset();
  item('test11:receipt:GR1');
  D.setSetting(T.MAP, { 'test11:receipt:GR1': { company: 'test11', ivnum: 'T12', docno: 'GR1' } });
  const p = Fakes.priority(t, { supplierInvoice: async () => ({ IVNUM: 'T12', STATDES: 'טיוטא', docs: ['GR1'] }) });
  const r = await T.create(actor(admin), 'test11:receipt:GR1');
  assert.deepEqual({ ivnum: r.ivnum, existing: r.existing }, { ivnum: 'T12', existing: true });
  assert.equal(p.writes.length, 0);
});

test('create — החשבונית הקודמת נמחקה במסך (או שהתעודה הוסרה ממנה): יוצרים חדשה', async (t) => {
  reset();
  item('test11:receipt:GR2');
  D.setSetting(T.MAP, { 'test11:receipt:GR2': { company: 'test11', ivnum: 'T12', docno: 'GR2' } });
  const p = Fakes.priority(t, { supplierInvoice: async () => ({ IVNUM: 'T12', docs: [] }) }, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T13' }) } });
  const r = await T.create(actor(admin), 'test11:receipt:GR2', { booknum: '9' });
  assert.equal(r.ivnum, 'T13');
  assert.equal(p.wrote('pullToInvoice').length, 1);
});

test('create — המשיכה נכשלה: הטיוטא נשמרת, והשגיאה מחזירה את הקישור אליה', async (t) => {
  reset();
  item('test11:receipt:GR3');
  Fakes.priority(t, {}, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T14' }), pullToInvoice: async () => { throw new Error('התעודה אינה מיועדת לחיוב'); } } });
  await assert.rejects(() => T.create(actor(fin), 'test11:receipt:GR3', { booknum: '1' }), (err) => {
    assert.ok(err instanceof T.ToInvoiceError);
    assert.match(err.message, /נוצרה טיוטא T14, אבל משיכת GR3 נכשלה: התעודה אינה מיועדת לחיוב/);
    assert.match(err.link, /PINVOICES:T14/);
    return true;
  });
  assert.equal(D.getSetting(T.MAP, {})['test11:receipt:GR3'].ivnum, 'T14', 'נשמרת — לא ליצור עוד אחת');
});

test('create — חסימות: עובד רגיל, שורה שלא קיימת, חשבון חלקי, מסמך שכבר לא ממתין', async (t) => {
  reset();
  item('test11:receipt:GR4');
  item('test11:partial:PC1');
  item('test11:receipt:GR5', { stage: 'invoiced' });
  const p = Fakes.priority(t, {});
  const st = (fn) => fn().then(() => 0, (e) => e.status);
  assert.equal(await st(() => T.create(actor(plain), 'test11:receipt:GR4')), 403);
  assert.equal(await st(() => T.create(actor(fin), 'test11:receipt:NOPE')), 404);
  assert.equal(await st(() => T.create(actor(fin), 'test11:partial:PC1')), 400);
  assert.equal(await st(() => T.create(actor(fin), 'test11:receipt:GR5')), 409);
  assert.equal(p.writes.length, 0, 'שום כתיבה לפריוריטי');
});

test('draftsFor — הטיוטאות שנוצרו, עם הקישור', () => {
  reset();
  D.setSetting(T.MAP, { 'test11:receipt:GR9': { company: 'test11', ivnum: 'T20', docno: 'GR9' } });
  const d = T.draftsFor(['test11:receipt:GR9', 'test11:receipt:X']);
  assert.deepEqual(Object.keys(d), ['test11:receipt:GR9']);
  assert.equal(d['test11:receipt:GR9'].ivnum, 'T20');
});

test('create — אין מספר חשבונית במסמך: מבקשים אותו (428, האסמכתא כהצעה), ובלי לכתוב כלום; עם המספר מהחלון — נוצרת', async (t) => {
  reset();
  item('test11:receipt:GR7', { data: { booknum: '88412' } });
  const p = Fakes.priority(t, {}, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T30' }) } });
  await assert.rejects(() => T.create(actor(fin), 'test11:receipt:GR7'), (err) => {
    assert.equal(err.status, 428);
    assert.equal(err.need, 'booknum');
    assert.equal(err.suggest, '88412');
    return true;
  });
  assert.equal(p.writes.length, 0, 'לא נכתב כלום לפני שיש מספר');
  const r = await T.create(actor(fin), 'test11:receipt:GR7', { booknum: ' 7781 ' });
  assert.equal(r.ivnum, 'T30');
  assert.equal(p.wrote('createSupplierInvoice')[0].args[1].booknum, '7781');
});


test('fromReceipt — "מס\' חשבונית" של הקבלה (IVBOODNUM, קישור לחשבונית קיימת) נשמר כ-linkedInvoice', () => {
  const Payments = require('../../../server/priority/payments');
  assert.equal(Payments.fromReceipt({ DOCNO: 'GR1', CURDATE: '2026-10-01T00:00:00Z', IVBOODNUM: ' 5541 ', TRANSORDER_P_SUBFORM: [] }, 'a160226').linkedInvoice, '5541');
  assert.equal(Payments.fromReceipt({ DOCNO: 'GR2', CURDATE: '2026-10-01T00:00:00Z', TRANSORDER_P_SUBFORM: [] }, 'a160226').linkedInvoice, '');
});

// ---------------------------------------------------------------- ישיבה 02.12.26: סריקה, הקצאה, כפילות, שיוך תשלום
const Scan = require('../../../server/priority/invoice-scan');
const PDF = Buffer.from('%PDF-1.4 test').toString('base64');

test('scan — ה-AI קורא מספר והקצאה; כפילות בפריוריטי מוצגת; הקובץ נשמר לאותו ספק בלבד', async (t) => {
  reset(); Scan._reset();
  item('test11:receipt:GR40');
  Fakes.claude(t, () => ({ is_invoice: true, supplier_vat: '', doc_number: 'INV-77', allocation: '123-456-789', total: 1.18, doc_date: '2026-12-01' }));
  Fakes.priority(t, { supplierInvoicesByBooknum: async (c, sup, bn) => (bn === 'INV-77' ? [{ IVNUM: 'GI26000100', STATDES: 'סופית' }] : []) });
  const s = await T.scan(actor(fin), 'test11:receipt:GR40', { name: 'a.pdf', mime: 'application/pdf', data: PDF });
  assert.equal(s.number, 'INV-77');
  assert.equal(s.allocation, '123456789');
  assert.equal(s.duplicates[0].ivnum, 'GI26000100');
  assert.ok(Scan.fileOf(s.token, 'test11', '601997'));
  assert.equal(Scan.fileOf(s.token, 'test11', 'OTHER'), null);
  await assert.rejects(() => T.scan(actor(plain), 'test11:receipt:GR40', { name: 'a.pdf', mime: 'application/pdf', data: PDF }), (e) => e.status === 403);
  await assert.rejects(() => T.scan(actor(fin), 'test11:receipt:GR40', { name: 'a.txt', mime: 'text/plain', data: PDF }), (e) => e.status === 400);
});

test('create — כפילות: חשבונית ספק עם אותו מספר לאותו ספק — עוצרים (409, קישור), בלי לכתוב; force — נפתחת', async (t) => {
  reset();
  item('test11:receipt:GR41');
  const p = Fakes.priority(t, { supplierInvoicesByBooknum: async () => [{ IVNUM: 'GI26000100', STATDES: 'סופית' }] }, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T41' }) } });
  await assert.rejects(() => T.create(actor(fin), 'test11:receipt:GR41', { booknum: '77' }), (e) => {
    assert.equal(e.status, 409);
    assert.match(e.duplicate.link, /PINVOICES:GI26000100/);
    return true;
  });
  assert.equal(p.writes.length, 0);
  const r = await T.create(actor(fin), 'test11:receipt:GR41', { booknum: '77', force: true });
  assert.equal(r.ivnum, 'T41');
});

test('create — הסריקה לנספחים, מספר ההקצאה, ושיוך התשלום שכבר יצא (BT) ב"תשלומים לחשבונית"', async (t) => {
  reset(); Scan._reset();
  item('test11:receipt:GR42');
  D.setSetting('payments_to_payment', { 'test11:receipt:GR42': { company: 'test11', kind: 'bt', iv: 5, ivnum: 'BT26000500', amount: 1.18, final: true } });
  Fakes.claude(t, () => ({ is_invoice: true, supplier_vat: '', doc_number: 'INV-9', allocation: '987654321', total: 1.18, doc_date: '' }));
  const p = Fakes.priority(t, {
    supplierInvoicesByBooknum: async () => [],
    invoicePayments: async () => [{ IVNUM: 'BT26000500', FNCTRANS: 21, KLINE: 3 }, { IVNUM: 'GI1', FNCTRANS: 20, KLINE: 1 }]
  }, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T42' }) } });
  const o = await T.options(actor(fin), 'test11:receipt:GR42');
  assert.deepEqual(o.payments.map((x) => [x.ivnum, x.checked]), [['BT26000500', true]]);
  const s = await T.scan(actor(fin), 'test11:receipt:GR42', { name: 'a.pdf', mime: 'application/pdf', data: PDF });
  const r = await T.create(actor(fin), 'test11:receipt:GR42', { booknum: s.number, allocation: s.allocation, scanToken: s.token, payments: ['BT26000500', 'BT-NOPE'] });
  assert.equal(r.attached, true);
  assert.equal(r.allocated, true);
  assert.deepEqual(r.linked, ['BT26000500']);
  assert.match(r.warning, /BT-NOPE/);
  assert.deepEqual(p.wrote('setInvoiceAllocation')[0].args, ['test11', 'T42', '987654321']);
  assert.deepEqual(p.wrote('linkInvoicePayment')[0].args, ['test11', 'T42', 21, 3]);
  assert.match(p.wrote('attachToInvoice')[0].args[2].description, /סריקה/);
});

test('create — סריקה שפגה: עוצרים לפני כל כתיבה', async (t) => {
  reset(); Scan._reset();
  item('test11:receipt:GR43');
  const p = Fakes.priority(t, { supplierInvoicesByBooknum: async () => [] });
  await assert.rejects(() => T.create(actor(fin), 'test11:receipt:GR43', { booknum: '1', scanToken: 'nope' }), (e) => e.status === 410);
  assert.equal(p.writes.length, 0);
});
