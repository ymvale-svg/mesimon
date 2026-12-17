'use strict';
/**
 * 📥 חשבונית ספק מרכזת מהאינבויס, בלי שיוך לתשלום ("תוכנית — חשבונית ספק מהאינבויס בלי תשלום (17.12.26).md"; ‎to-invoice.js‎ —
 * ‎mailOptions‎ / ‎createFromMail‎): רק כספים ומנהל מערכת · חשבון ההוצאה, הפריט והפרויקט מהחשבונית הקודמת של הספק · רק חשבונית מס ·
 * אחרי הפתיחה — יוצאת מהטור · **אין שום שיוך לתשלום**.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Gmail = require('../../../server/integrations/gmail');
const Settings = require('../../../server/priority/priority-settings');
const MI = require('../../../server/priority/mail-invoices');
const MailActions = require('../../../server/mail/mail-actions');
const T = require('../../../server/priority/to-invoice');
const C = require('../../../server/priority/invoice-closing');

boot();
const act = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const admin = user({ full_name: 'מנהל', role: 'admin' });
const plain = user({ full_name: 'עובד רגיל' });
const CO = 'a160226';
const VAT = '520031931';
const NOW = D.nowIso();
const box = Number(D.run("INSERT INTO mail_accounts (user_id, email, refresh_token, scope, state, error, created_at, purpose) VALUES (?,?,'x','',?,'',?,?)",
  admin.id, `invoices-${Date.now()}@x.co.il`, 'ok', NOW, Gmail.INVOICES ?? 'invoices').lastInsertRowid);

const sup = (company, supname) => D.run('INSERT OR REPLACE INTO priority_suppliers (company, supname, des, vat, sup, updated_at) VALUES (?,?,?,?,1,?)', company, supname, 'בזק החברה הישראלית לתקשורת', VAT, NOW);
function mail(o = {}) {
  return Number(D.run(`INSERT INTO mail_goods_docs (user_id, gmail_id, box, kind, filename, status, created_at, vat, doc_number, total, net, doc_date, refs, allocation, tax_invoice)
    VALUES (?,?,?, 'invoice', 'inv.pdf', 'pending', ?, ?,?,?,?,?, '[]', ?, ?)`, admin.id, `g${Math.random()}`, box, NOW, VAT, o.number ?? '282538', o.total ?? 843.91, o.net ?? 715.18,
  o.date ?? '2026-11-25', o.allocation ?? '', o.tax === undefined ? 1 : o.tax).lastInsertRowid);
}
function setup(t, reads = {}) {
  D.run('DELETE FROM priority_suppliers'); D.run('DELETE FROM mail_goods_docs'); D.setSetting(T.MAP, {});
  sup(CO, '602010');
  t.mock.method(Settings, 'companies', () => [{ code: CO }, { code: 'b2', }, { code: 'test11', test: true }]);
  t.mock.method(MI, 'file', async () => ({ buf: Buffer.from('%PDF'), mime: 'application/pdf' }));
  return Fakes.priority(t, {
    lastExpenseAccount: async () => ({ acc: '350004', des: 'טלפונים במשרד', from: 'GI26000635', part: '000', project: 'P-OFFICE' }),
    supplierInvoicesByBooknum: async () => [], supplierInvoice: async (c, iv) => ({ IVNUM: iv, STATDES: 'טיוטא', docs: [] }),
    priorityUsers: async () => [], ...reads
  }, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T77' }) } });
}

test('📥 חשבונית מס מהאינבויס ← טיוטת חשבונית ספק מרכזת: שורה עם החשבון, הפריט והפרויקט הקודמים, הקובץ בנספחים — ובלי שום שיוך לתשלום', async (t) => {
  const p = setup(t);
  const id = mail();
  const o = await T.mailOptions(act(admin), id);
  assert.deepEqual([o.company, o.supplier.code, o.booknum, o.date, o.expense.acc], [CO, '602010', '282538', '2026-11-25', '350004']);
  const r = await T.createFromMail(act(admin), id, {});
  assert.equal(r.ivnum, 'T77');
  assert.equal(r.attached, true);
  assert.deepEqual(r.linked, []);
  const [co, args] = p.wrote('createSupplierInvoice')[0].args;
  assert.deepEqual([co, args.supname, args.booknum, args.date], [CO, '602010', '282538', '2026-11-25']);
  assert.deepEqual(p.wrote('addInvoiceLine')[0].args, [CO, 'T77', { part: '000', price: 715.18, acc: '350004', project: 'P-OFFICE' }]);
  assert.deepEqual(p.wrote('setInvoiceAccount')[0].args, [CO, 'T77', '350004']);
  assert.equal(p.wrote('attachToInvoice').length, 1);
  assert.equal(p.wrote('linkInvoicePayment').length, 0, 'אין שיוך לתשלום');
  assert.equal(p.wrote('pullToInvoice').length, 0);
  // יוצאת מהטור; לחיצה שנייה — אותה טיוטא, לא חדשה
  assert.deepEqual(C.inbox([CO]).map((m) => m.id), []);
  const again = await T.createFromMail(act(admin), id, {});
  assert.deepEqual([again.ivnum, again.existing], ['T77', true]);
  assert.equal(p.wrote('createSupplierInvoice').length, 1);
});

test('📥 רק חשבונית מס: חשבון תקופתי / עסקה — לא בטור, ופתיחה ישירה מסורבת; נסרקה לפני השדה — בטור כמו קודם', async (t) => {
  const p = setup(t);
  const bill = mail({ tax: 0 });
  const old = mail({ tax: null, number: '111' });
  assert.deepEqual(C.inbox([CO]).map((m) => m.id), [old]);
  await assert.rejects(T.createFromMail(act(admin), bill, {}), (e) => e.status === 400 && /לא חשבונית מס/.test(e.message));
  assert.equal(p.wrote('createSupplierInvoice').length, 0);
});

test('📥 רק כספים ומנהל מערכת; אותו ח.פ. בשתי חברות — שואלים באיזו (428), ועם הבחירה נפתחת שם', async (t) => {
  const p = setup(t);
  const id = mail();
  await assert.rejects(T.createFromMail(act(plain), id, {}), (e) => e.status === 403);
  sup('b2', '700100');
  await assert.rejects(T.mailOptions(act(admin), id), (e) => e.status === 428 && e.need === 'supplier' && e.suppliers.length === 2);
  const r = await T.createFromMail(act(admin), id, { company: 'b2', supname: '700100' });
  assert.equal(r.ivnum, 'T77');
  assert.equal(p.wrote('createSupplierInvoice')[0].args[0], 'b2');
});

test('📥 סריקת המייל שומרת אם זה חשבונית מס (tax_invoice)', () => {
  D.run('DELETE FROM mail_goods_docs');
  const goods = (tax) => ({ kind: 'invoice', filename: 'a.pdf', supplier: 'בזק', supplier_vat: VAT, doc_number: String(Math.random()), total: 10, doc_date: '2026-11-25', refs: [], net: 8.47, allocation: '', tax_invoice: tax });
  const meta = (g) => ({ gmailId: g, box });
  const m = { attachments: [{ filename: 'a.pdf', mime: 'application/pdf' }] };
  assert.equal(MailActions.goodsDocFrom(admin, meta('x1'), m, goods(false)), true);
  assert.equal(MailActions.goodsDocFrom(admin, meta('x2'), m, goods(true)), true);
  assert.deepEqual(D.all('SELECT tax_invoice FROM mail_goods_docs ORDER BY id').map((r) => r.tax_invoice), [0, 1]);
  assert.ok(MailActions.GOODS_SCHEMA.required.includes('tax_invoice'));
});
