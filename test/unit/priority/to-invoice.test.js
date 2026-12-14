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

test('supports — קבלות סחורה וחשבונות חלקיים; חשבון עסקה — לא (קישור למסך)', () => {
  assert.equal(T.supports('receipt'), true);
  assert.equal(T.supports('partial'), true);
  assert.equal(T.supports('deal'), false);
});

test('create — מספר החשבונית מהחלון: טיוטת חשבונית לספק של המסמך, הקבלה נמשכת; הקישור לחשבונית', async (t) => {
  reset();
  item('test11:receipt:GR26000047', { data: { booknum: 'RL117457' } });
  const p = Fakes.priority(t, {}, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T12' }) } });
  const r = await T.create(actor(fin), 'test11:receipt:GR26000047', { date: '2026-11-20', booknum: 'INV-5541' });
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
  const r = await T.create(actor(fin), 'test11:receipt:GR6', { date: '2026-11-20' });
  assert.deepEqual({ ivnum: r.ivnum, existing: r.existing }, { ivnum: 'GI26000005', existing: true });
  assert.match(r.link, /PINVOICES:GI26000005/);
  assert.equal(p.writes.length, 0);
});

test('create — לחיצה שנייה: החשבונית עוד קיימת ומושכת את התעודה — אותה, בלי ליצור', async (t) => {
  reset();
  item('test11:receipt:GR1');
  D.setSetting(T.MAP, { 'test11:receipt:GR1': { company: 'test11', ivnum: 'T12', docno: 'GR1' } });
  const p = Fakes.priority(t, { supplierInvoice: async () => ({ IVNUM: 'T12', STATDES: 'טיוטא', docs: ['GR1'] }) });
  const r = await T.create(actor(admin), 'test11:receipt:GR1', { date: '2026-11-20' });
  assert.deepEqual({ ivnum: r.ivnum, existing: r.existing }, { ivnum: 'T12', existing: true });
  assert.equal(p.writes.length, 0);
});

test('create — החשבונית הקודמת נמחקה במסך (או שהתעודה הוסרה ממנה): יוצרים חדשה', async (t) => {
  reset();
  item('test11:receipt:GR2');
  D.setSetting(T.MAP, { 'test11:receipt:GR2': { company: 'test11', ivnum: 'T12', docno: 'GR2' } });
  const p = Fakes.priority(t, { supplierInvoice: async () => ({ IVNUM: 'T12', docs: [] }) }, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T13' }) } });
  const r = await T.create(actor(admin), 'test11:receipt:GR2', { date: '2026-11-20', booknum: '9' });
  assert.equal(r.ivnum, 'T13');
  assert.equal(p.wrote('pullToInvoice').length, 1);
});

test('create — המשיכה נכשלה: הטיוטא נשמרת, והשגיאה מחזירה את הקישור אליה', async (t) => {
  reset();
  item('test11:receipt:GR3');
  Fakes.priority(t, {}, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T14' }), pullToInvoice: async () => { throw new Error('התעודה אינה מיועדת לחיוב'); } } });
  await assert.rejects(() => T.create(actor(fin), 'test11:receipt:GR3', { date: '2026-11-20', booknum: '1' }), (err) => {
    assert.ok(err instanceof T.ToInvoiceError);
    assert.match(err.message, /נוצרה טיוטא T14, אבל משיכת GR3 נכשלה: התעודה אינה מיועדת לחיוב/);
    assert.match(err.link, /PINVOICES:T14/);
    return true;
  });
  assert.equal(D.getSetting(T.MAP, {})['test11:receipt:GR3'].ivnum, 'T14', 'נשמרת — לא ליצור עוד אחת');
});

test('create — חסימות: עובד רגיל, שורה שלא קיימת, חשבון עסקה, מסמך שכבר לא ממתין', async (t) => {
  reset();
  item('test11:receipt:GR4');
  item('test11:deal:TI1');
  item('test11:receipt:GR5', { stage: 'invoiced' });
  const p = Fakes.priority(t, {});
  const st = (fn) => fn().then(() => 0, (e) => e.status);
  assert.equal(await st(() => T.create(actor(plain), 'test11:receipt:GR4', { date: '2026-11-20' })), 403);
  assert.equal(await st(() => T.create(actor(fin), 'test11:receipt:NOPE', { date: '2026-11-20' })), 404);
  assert.equal(await st(() => T.create(actor(fin), 'test11:deal:TI1', { date: '2026-11-20' })), 400);
  assert.equal(await st(() => T.create(actor(fin), 'test11:receipt:GR5', { date: '2026-11-20' })), 409);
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
  await assert.rejects(() => T.create(actor(fin), 'test11:receipt:GR7', { date: '2026-11-20' }), (err) => {
    assert.equal(err.status, 428);
    assert.equal(err.need, 'booknum');
    assert.equal(err.suggest, '88412');
    return true;
  });
  assert.equal(p.writes.length, 0, 'לא נכתב כלום לפני שיש מספר');
  const r = await T.create(actor(fin), 'test11:receipt:GR7', { date: '2026-11-20', booknum: ' 7781 ' });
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
  await assert.rejects(() => T.create(actor(fin), 'test11:receipt:GR41', { booknum: '77', date: '2026-12-01' }), (e) => {
    assert.equal(e.status, 409);
    assert.match(e.duplicate.link, /PINVOICES:GI26000100/);
    return true;
  });
  assert.equal(p.writes.length, 0);
  const r = await T.create(actor(fin), 'test11:receipt:GR41', { booknum: '77', date: '2026-12-01', force: true });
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
  assert.deepEqual(o.linkable.map((x) => [x.ivnum, x.checked]), [['BT26000500', true]]);
  const s = await T.scan(actor(fin), 'test11:receipt:GR42', { name: 'a.pdf', mime: 'application/pdf', data: PDF });
  const r = await T.create(actor(fin), 'test11:receipt:GR42', { booknum: s.number, date: '2026-12-01', allocation: s.allocation, scanToken: s.token, payments: ['BT26000500', 'BT-NOPE'] });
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
  await assert.rejects(() => T.create(actor(fin), 'test11:receipt:GR43', { booknum: '1', date: '2026-12-01', scanToken: 'nope' }), (e) => e.status === 410);
  assert.equal(p.writes.length, 0);
});

// ---------------------------------------------------------------- 02.12.26: תאריך, בעלים, פרטים, חשבון הוצאה, תשלומים, שני כרטיסים, החזרה לקולט
const Priority = require('../../../server/integrations/priority');
const Approvals = require('../../../server/priority/priority-approvals');
function open(ref, data = {}) {
  const [company, type, docno] = ref.split(':');
  D.run(`INSERT OR REPLACE INTO payment_items (ref, org_id, company, type, docno, stage, amount, data, first_seen, last_seen, stage_at) VALUES (?,1,?,?,?,'open',?,?,?,?,?)`,
    ref, company, type, docno, data.amount ?? 1, JSON.stringify({ supplier: { code: '601997', name: 'דאר אלביאן בע"מ' }, ...data }), D.nowIso(), D.nowIso(), D.nowIso());
}

test('create — בלי תאריך חשבונית: מבקשים אותו (428), ולא כותבים כלום', async (t) => {
  reset();
  open('test11:receipt:GR1');
  const p = Fakes.priority(t, {});
  await assert.rejects(() => T.create(actor(fin), 'test11:receipt:GR1', { booknum: '5' }), (e) => e.status === 428 && e.need === 'date');
  assert.equal(p.writes.length, 0);
});

test('create — הבעלים בפריוריטי: מי שלחץ; "פרטים": ח-ן + הספק (או מה שנכתב בחלון); חשבון ההוצאה — לכל השורות', async (t) => {
  reset();
  open('test11:receipt:GR1');
  t.mock.method(Approvals, 'priorityLoginFor', async () => 'RivkaA');
  const p = Fakes.priority(t, {}, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T70' }) } });
  await T.create(actor(fin), 'test11:receipt:GR1', { date: '2026-11-20', booknum: '9', account: '1171501' });
  const a = p.wrote('createSupplierInvoice')[0].args[1];
  assert.deepEqual({ owner: a.owner, details: a.details, date: a.date }, { owner: 'RivkaA', details: 'ח-ן דאר אלביאן בע"מ', date: '2026-11-20' });
  assert.deepEqual(p.wrote('setInvoiceAccount')[0].args, ['test11', 'T70', '1171501']);
  reset(); open('test11:receipt:GR2');
  await T.create(actor(fin), 'test11:receipt:GR2', { date: '2026-11-20', booknum: '10', details: 'ח-ן דאר אלביאן — נופית' });
  assert.equal(p.wrote('createSupplierInvoice')[1].args[1].details, 'ח-ן דאר אלביאן — נופית');
  assert.equal(p.wrote('setInvoiceAccount').length, 1, 'בלי חשבון — לא נוגעים בשורות');
});

test('options — חשבון ההוצאה מהפעם הקודמת, התשלומים של הספק (העברות והמחאות), "פרטים" ותאריך', async (t) => {
  reset();
  open('test11:receipt:GR1', { amount: 590 });
  D.run('DELETE FROM supplier_payments');
  D.run(`INSERT INTO supplier_payments (company, ref, supname, kind, check_no, gross, wtax, net, pay_date, updated_at) VALUES ('test11','CH26000088','601997','CH','31404',590,0,590,?,?)`, new Date().toISOString().slice(0, 10), D.nowIso());
  Fakes.priority(t, { lastExpenseAccount: async () => ({ acc: '1171501', des: 'יוקנעם-אדריכל', from: 'GI26000328' }) });
  const o = await T.options(actor(fin), 'test11:receipt:GR1');
  assert.equal(o.expense.acc, '1171501');
  assert.deepEqual(o.payments.map((x) => [x.ref, x.kind]), [['CH26000088', 'CH']]);
  assert.equal(o.details, 'ח-ן דאר אלביאן בע"מ');
  assert.equal(o.tol, 2, 'סובלנות עיגול ₪2 (06.12.26)');
  assert.equal(o.allocationFrom, 5000);
});

test('twinsOf — ספק עם כרטיס נוסף (ח.פ. אחר) שיש לו חשבונית במייל: אזהרה', () => {
  reset();
  D.run('DELETE FROM priority_suppliers'); D.run('DELETE FROM mail_goods_docs');
  const add = (sup, des, vat) => D.run('INSERT INTO priority_suppliers (company, supname, des, vat, sup, updated_at) VALUES (?,?,?,?,1,?)', 'test11', sup, des, vat, D.nowIso());
  add('601997', 'רועי הרם-עורך דין(חברה)', '515000001');
  add('620001', 'רועי הרם עו"ד', '032000002');
  add('620002', 'רועי כהן', '032000003');
  open('test11:receipt:GR1', { supplier: { code: '601997', name: 'רועי הרם-עורך דין(חברה)' } });
  D.run(`INSERT INTO mail_goods_docs (user_id, gmail_id, kind, filename, status, created_at, vat) VALUES (?, 'g', 'invoice', 'f', 'pending', ?, '32000002')`, admin.id, D.nowIso());
  const tw = T.twinsOf({ company: 'test11', it: { supplier: { code: '601997', name: 'רועי הרם-עורך דין(חברה)' } } });
  assert.deepEqual(tw.map((x) => x.supname), ['620001']);
  assert.equal(tw[0].mails, 1);
});

test('returnToInitiator — הודעה לעובדים שהעבירו את הקבלה לתשלום', async () => {
  reset();
  const emp = user({ full_name: 'קולטת באתר' });
  open('test11:receipt:GR1', { owners: [emp.id] });
  const r = await T.returnToInitiator(actor(fin), 'test11:receipt:GR1', 'הקבלה על כרטיס החברה — החשבונית של עו"ד');
  assert.deepEqual(r.to, ['קולטת באתר']);
  const n = D.get("SELECT title, body FROM notifications WHERE target_id = ? ORDER BY id DESC LIMIT 1", emp.id);
  assert.match(n.title, /לתיקון: GR1/);
  assert.match(n.body, /כרטיס החברה/);
  open('test11:receipt:GR2');
  await assert.rejects(() => T.returnToInitiator(actor(fin), 'test11:receipt:GR2'), (e) => e.status === 404);
});

test('linkable — תשלום מהדוח היומי (SUPPAYMENT2) בסכום הקבלה — מוצע ומסומן לשיוך; שניים באותו סכום — לא מסומן מראש', async (t) => {
  reset();
  item('test11:receipt:GR50');
  D.run('DELETE FROM supplier_payments');
  const add = (ref) => D.run(`INSERT INTO supplier_payments (company, ref, supname, kind, gross, net, pay_date, updated_at) VALUES ('test11', ?, '601997', 'BT', 1.18, 1.18, ?, ?)`, ref, new Date().toISOString().slice(0, 10), D.nowIso());
  add('BT26000900');
  Fakes.priority(t, {});
  let o = await T.options(actor(fin), 'test11:receipt:GR50');
  assert.deepEqual(o.linkable.map((x) => [x.ivnum, x.source, x.checked]), [['BT26000900', 'report', true]]);
  add('BT26000901');
  o = await T.options(actor(fin), 'test11:receipt:GR50');
  assert.deepEqual(o.linkable.map((x) => x.checked), [false, false]);
});

test('create — עם מספר הקצאה: נרשם, ואחריו "קבלת/אימות הקצאה" (Web SDK); מה שפריוריטי ענתה חוזר לחלון', async (t) => {
  reset(); Scan._reset();
  item('test11:receipt:GR60');
  const Reports = require('../../../server/integrations/priority-reports');
  t.mock.method(Reports, 'available', () => true);
  const calls = [];
  t.mock.method(Reports, 'activate', async (...a) => { calls.push(a); return { messages: [{ type: 'error', text: 'מספר ההקצאה אינו תקין' }] }; });
  Fakes.priority(t, { supplierInvoicesByBooknum: async () => [] }, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T60' }) } });
  const r = await T.create(actor(fin), 'test11:receipt:GR60', { booknum: '5', date: '2026-12-01', allocation: '123456789' });
  assert.deepEqual(calls[0], ['test11', 'PINVOICES', 'IVNUM', 'T60', 'GETCONFNUMPUR']);
  assert.deepEqual(r.verify, { ok: false, text: 'מספר ההקצאה אינו תקין' });
  // בלי מספר הקצאה — לא מפעילים
  item('test11:receipt:GR61');
  await T.create(actor(fin), 'test11:receipt:GR61', { booknum: '6', date: '2026-12-01' });
  assert.equal(calls.length, 1);
});


// ---------------------------------------------------------------- 02.12.26: חשבון חלקי, הצעות סגירה, חשבון עסקה
test('create — חשבון חלקי: נמשך לחשבונית כמו קבלה; קבלה וחשבון חלקי של אותו ספק — באותה חשבונית', async (t) => {
  reset();
  item('test11:partial:PC70');
  item('test11:receipt:GR70');
  const p = Fakes.priority(t, { supplierInvoicesByBooknum: async () => [] }, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T70' }) } });
  const o = await T.options(actor(fin), 'test11:partial:PC70');
  assert.deepEqual(o.receipts.map((r) => [r.docno, r.type]), [['PC70', 'partial'], ['GR70', 'receipt']]);
  const r = await T.create(actor(fin), 'test11:partial:PC70', { booknum: '7', date: '2026-12-01', refs: ['test11:receipt:GR70'] });
  assert.deepEqual(p.wrote('pullToInvoice').map((w) => w.args[2]), ['PC70', 'GR70']);
  assert.deepEqual(r.docs, ['PC70', 'GR70']);
});

test('create — מסמך שסומן "שולם" ביד (החשבונית עוד לא הגיעה) — אפשר לפתוח לו חשבונית; ששולם בחשבונית — לא', async (t) => {
  reset();
  D.run('DELETE FROM supplier_payments');
  item('test11:receipt:GR71', { stage: 'paid' });
  D.run("UPDATE payment_items SET paid_how = 'manual', payment_ref = 'BT26000077' WHERE ref = 'test11:receipt:GR71'");
  item('test11:receipt:GR72', { stage: 'paid' });
  D.run("UPDATE payment_items SET paid_how = 'recon' WHERE ref = 'test11:receipt:GR72'");
  Fakes.priority(t, { supplierInvoicesByBooknum: async () => [] }, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T71' }) } });
  const o = await T.options(actor(fin), 'test11:receipt:GR71');
  assert.deepEqual(o.linkable.map((x) => [x.ivnum, x.source, x.checked]), [['BT26000077', 'manual', true]]);
  await assert.rejects(() => T.options(actor(fin), 'test11:receipt:GR72'), (e) => e.status === 409);
});

test('suggestions — מסמך ששולם + חשבונית מהמייל של אותו ח.פ. באותו סכום ← הצעה (החשבונית, המסמכים, התשלום); בלי תשלום / בלי חשבונית — לא', () => {
  reset();
  D.run('DELETE FROM mail_goods_docs'); D.run('DELETE FROM priority_suppliers');
  D.run("INSERT INTO priority_suppliers (company, supname, des, vat, sup, updated_at) VALUES ('test11', '601997', 'דאר אלביאן', '512345678', 1, ?)", D.nowIso());
  item('test11:receipt:GR80', { data: { amount: 1180, booknum: 'X1' } });
  D.run("UPDATE payment_items SET paid_how = 'guess', payment_ref = 'BT26000800', paid_at = '2026-11-20' WHERE ref = 'test11:receipt:GR80'");
  item('test11:receipt:GR81', { data: { amount: 500 } });                 // לא שולם — לא הצעה
  const u = user({ full_name: 'תיבה' });
  D.run(`INSERT INTO mail_goods_docs (user_id, gmail_id, kind, filename, status, created_at, vat, doc_number, total, doc_date, refs)
    VALUES (?, 'g1', 'invoice', 'inv.pdf', 'pending', ?, '512345678', 'INV-80', 1180, '2026-11-25', '[]')`, u.id, D.nowIso());
  const s = T.suggestions();
  assert.equal(s.length, 1);
  assert.equal(s[0].invoice.number, 'INV-80');
  assert.deepEqual(s[0].docs.map((d) => d.docno), ['GR80']);
  assert.deepEqual(s[0].payments, ['BT26000800']);
  assert.equal(s[0].invoice.file, `/api/priority/payments/mail-invoice/${s[0].invoice.id}/file?ref=${encodeURIComponent(s[0].docs[0].ref)}`, 'הקובץ נפתח רק עם השורה (‎mailFile‎)');
  D.run("UPDATE payment_items SET paid_how = '', payment_ref = '' WHERE ref = 'test11:receipt:GR80'");
  assert.deepEqual(T.suggestions(), [], 'בלי תשלום — זה המסלול הרגיל, לא סגירה');
});

test('dealLink — חשבון עסקה נפתח במסך שלו בפריוריטי', () => {
  assert.match(T.dealLink('test11', 'VP26000003'), /priform@DINVOICES:VP26000003:test11:/);
});

// ---------------------------------------------------------------------------
// 🧾 תשלום בלי חשבונית (‎unbilled.js‎; סעיף 15, 10.12.26) — הוראת קבע / העברה / המחאה
// ---------------------------------------------------------------------------
const U = require('../../../server/priority/unbilled');
function unbilled(o) {
  D.run(`INSERT OR REPLACE INTO unbilled_payments (company, kind, ref, supname, supdes, amount, pay_date, details, check_no, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, o.company ?? 'test11', o.kind, o.ref, o.supname ?? '601997', o.supdes ?? 'דאר אלביאן', o.amount, o.date ?? '2026-11-01', '', o.check_no ?? '', D.nowIso());
  return U.refOf({ company: o.company ?? 'test11', kind: o.kind, ref: o.ref, supname: o.supname ?? '601997' });
}

test('תשלום בלי חשבונית — options: בלי מסמך שנלחץ, הקבלות של הספק לבחירה (לא מסומנות), התשלום עצמו מסומן לשיוך; חשבונית פתוחה באותו סכום — "רק לשייך"', async (t) => {
  reset(); D.run('DELETE FROM unbilled_payments');
  item('test11:receipt:GR77');
  const ref = unbilled({ kind: 'ST', ref: '26008000', amount: 5812 });
  unbilled({ kind: 'GI', ref: 'GI26000539', amount: 5812, check_no: '9911' });
  Fakes.priority(t, { lastExpenseAccount: async () => ({ acc: '405017', des: 'תקשורת', from: 'GI1', part: '000' }) });
  const o = await T.options(actor(fin), ref);
  assert.deepEqual(o.receipts.map((r) => [r.docno, r.checked]), [['GR77', false]]);
  assert.deepEqual(o.linkable.map((x) => [x.ivnum, x.checked, x.kind]), [['26008000', true, 'st']]);
  assert.match(o.linkable[0].label, /הוראת קבע/);
  assert.deepEqual(o.payment.existing.map((x) => [x.ivnum, x.booknum]), [['GI26000539', '9911']]);
  assert.equal(o.expense.part, '000');
});

test('תשלום בלי חשבונית — create בלי קבלות: חשבונית עם שורה אחת (הפריט, לפני מע"מ, חשבון ההוצאה), הוראת הקבע מסומנת לפי תנועת היומן, ויוצא מהרשימה', async (t) => {
  reset(); D.run('DELETE FROM unbilled_payments');
  const ref = unbilled({ kind: 'ST', ref: '26008000', amount: 118 });
  const p = Fakes.priority(t, {
    supplierInvoicesByBooknum: async () => [],
    invoicePayments: async () => [{ IVNUM: '0', FNCNUM: '26008000', FNCTRANS: 8597, KLINE: 2, PAYFLAG: null }, { IVNUM: 'BT1', FNCNUM: '26000001', FNCTRANS: 1, KLINE: 1 }]
  }, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T90' }) } });
  const r = await T.create(actor(fin), ref, { booknum: 'B-1', date: '2026-11-02', account: '405017', part: 'B932000', project: 'PR26000019', payments: ['26008000'] });
  assert.equal(r.ivnum, 'T90');
  assert.deepEqual(r.docs, []);
  assert.equal(p.wrote('pullToInvoice').length, 0);
  assert.deepEqual(p.wrote('addInvoiceLine')[0].args, ['test11', 'T90', { part: 'B932000', price: 100, acc: '405017', project: 'PR26000019' }]);
  assert.deepEqual(p.wrote('linkInvoicePayment')[0].args, ['test11', 'T90', 8597, 2]);
  assert.deepEqual(r.linked, ['26008000']);
  assert.equal(U.byRef(ref), null, 'שויך — יוצא מסגירת חשבוניות');
  assert.equal(D.getSetting(T.MAP, {})[ref].ivnum, 'T90');
});

test('תשלום בלי חשבונית — create עם קבלה שנבחרה: נמשכת, בלי שורה נוספת; העברה מסומנת לפי המספר', async (t) => {
  reset(); D.run('DELETE FROM unbilled_payments');
  item('test11:receipt:GR78');
  const ref = unbilled({ kind: 'BT', ref: 'BT26000377', amount: 1.18 });
  const p = Fakes.priority(t, {
    supplierInvoicesByBooknum: async () => [],
    invoicePayments: async () => [{ IVNUM: 'BT26000377', FNCNUM: '26008033', FNCTRANS: 50, KLINE: 1 }]
  }, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T91' }) } });
  const r = await T.create(actor(fin), ref, { refs: ['test11:receipt:GR78'], booknum: 'B-2', date: '2026-11-02', payments: ['BT26000377'] });
  assert.deepEqual(r.docs, ['GR78']);
  assert.equal(p.wrote('addInvoiceLine').length, 0);
  assert.deepEqual(p.wrote('linkInvoicePayment')[0].args, ['test11', 'T91', 50, 1]);
});

test('תשלום בלי חשבונית — "רק לשייך" לחשבונית ספק פתוחה באותו סכום; חשבונית אחרת — לא', async (t) => {
  reset(); D.run('DELETE FROM unbilled_payments');
  const ref = unbilled({ kind: 'ST', ref: '26008000', amount: 5812 });
  unbilled({ kind: 'GI', ref: 'GI26000539', amount: 5812 });
  unbilled({ kind: 'GI', ref: 'GI26000600', amount: 99 });
  const p = Fakes.priority(t, { invoicePayments: async () => [{ IVNUM: '0', FNCNUM: '26008000', FNCTRANS: 8597, KLINE: 2 }] });
  await assert.rejects(T.linkExisting(actor(fin), ref, 'GI26000600'), (e) => e.status === 409);
  await assert.rejects(T.linkExisting(actor(plain), ref, 'GI26000539'), (e) => e.status === 403);
  const r = await T.linkExisting(actor(fin), ref, 'GI26000539');
  assert.equal(r.ivnum, 'GI26000539');
  assert.deepEqual(p.wrote('linkInvoicePayment')[0].args, ['test11', 'GI26000539', 8597, 2]);
  assert.equal(U.byRef(ref), null);
});
