'use strict';
/**
 * 📎 חשבונית מהמייל ← שורה בלוח התשלומים לפי הח.פ. (‎supplier-index.js‎, ‎mail-invoices.js‎, ‎to-invoice.js‎;
 * "אפיון — מעקב אישורים ותשלומים.md" סעיף 9): אינדקס הספקים (פעם אחת הכל, אחר כך רק חדשים), השיוך, ו"חשבונית ספק" בלי חלון.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Priority = require('../../../server/integrations/priority');
const Settings = require('../../../server/priority/priority-settings');
const SI = require('../../../server/priority/supplier-index');
const MI = require('../../../server/priority/mail-invoices');
const T = require('../../../server/priority/to-invoice');

boot();
const NOW = '2026-12-02T08:00:00.000Z';
const admin = user({ full_name: 'מנהל', role: 'admin' });
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });

function sup(company, supname, vat, n = 1) {
  D.run('INSERT OR REPLACE INTO priority_suppliers (company, supname, des, vat, sup, updated_at) VALUES (?,?,?,?,?,?)', company, supname, `ספק ${supname}`, vat, n, NOW);
}
function mail(o) {
  const r = D.run(`INSERT INTO mail_goods_docs (user_id, gmail_id, kind, filename, status, created_at, vat, doc_number, total, doc_date, refs)
    VALUES (?,?, 'invoice', ?, 'pending', ?, ?,?,?,?,?)`, admin.id, `g${Math.random()}`, o.file ?? 'inv.pdf', o.at ?? NOW, o.vat, o.number ?? '', o.total ?? null, o.date ?? '', JSON.stringify(o.refs ?? []));
  return Number(r.lastInsertRowid);
}
const row = (ref, o = {}) => { const [company, type, docno] = ref.split(':'); return { ref, company, type, docno, supplier: { code: o.sup ?? '601997' }, booknum: o.booknum ?? '', amount: o.amount ?? 0 }; };
const reset = () => { D.run('DELETE FROM priority_suppliers'); D.run('DELETE FROM mail_goods_docs'); D.run('DELETE FROM payment_items'); D.setSetting(T.MAP, {}); D.setSetting(SI.STATE, {}); };

test('normVat — ספרות בלבד, 9 ספרות; קצר מדי — ריק', () => {
  assert.equal(SI.normVat('51-024267-0'), '510242670');
  assert.equal(SI.normVat('12345678'), '012345678');
  assert.equal(SI.normVat('123'), '');
  assert.equal(SI.normVat(null), '');
});

const Reports = require('../../../server/integrations/priority-reports');
const WTAX3 = (rows) => `<table><tr><td>משרד שומה</td><td>עיר</td><td>שם ספק</td><td>מס. זהות/תיק</td><td>ספק</td></tr>
${rows.map(([sup, id, name]) => `<tr><td></td><td>נשר</td><td>${name}</td><td>${id}</td><td>${sup}</td></tr>`).join('')}</table>`;

test('syncCompany — מהדוח 0856 (לא נספר במכסה): בפעם הראשונה השנה והקודמת, אחר כך רק השנה', async (t) => {
  reset();
  const years = [];
  t.mock.method(Reports, 'run', async (c, name, { fields }) => {
    assert.equal(name, 'WTAX3');
    years.push(fields['שנה']);
    return { html: WTAX3([['601997', '51-024267-0', 'דאר אלביאן'], ['611046', '', 'בלי ח.פ.']]) };
  });
  const r = await SI.syncCompany('a160226', NOW);
  assert.deepEqual({ count: r.count, years: r.years }, { count: 2, years: [2025, 2026] });
  assert.equal(SI.vatOf('a160226', '601997'), '510242670');
  assert.equal(SI.vatOf('a160226', '611046'), '', 'בלי ח.פ. — לא נכנס');
  await SI.syncCompany('a160226', NOW);
  assert.deepEqual(years, ['2025', '2026', '2026']);
  assert.deepEqual(SI.byVat('510242670').map((x) => x.supname), ['601997']);
});

test('ensure — ספק שאינו בדוח: שורה אחת מה-API, ונשמר; יש — בלי פנייה', async (t) => {
  reset();
  const calls = [];
  t.mock.method(Priority, 'supplierVat', async (c, s) => { calls.push(s); return { SUPNAME: s, SUPDES: 'חדש', COMPNUM: '515000001' }; });
  assert.equal(await SI.ensure('a160226', '620001'), '515000001');
  assert.equal(await SI.ensure('a160226', '620001'), '515000001');
  assert.deepEqual(calls, ['620001'], 'פעם אחת בלבד');
});

test('sync — כל החברות האמיתיות, פעם ביום; חברה שנכשלה — לא עוצרת את השאר', async (t) => {
  reset();
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Settings, 'companies', () => [{ code: 'a160226' }, { code: 'elad1' }, { code: 'test11', test: true }]);
  t.mock.method(Reports, 'run', async (c) => { if (c === 'elad1') throw new Error('down'); return { html: WTAX3([]) }; });
  const r = await SI.sync({ now: NOW });
  assert.deepEqual(r.map((x) => x.company), ['a160226', 'elad1']);
  assert.equal(r[1].error, 'down');
  const again = await SI.sync({ now: '2026-12-02T12:00:00.000Z' });
  assert.deepEqual(again.map((x) => x.company), ['elad1'], 'מה שנכשל — שוב; מה שהצליח היום — לא');
});

const rc = (ref, booknum, amount) => ({ ref, docno: ref.split(':').pop(), booknum, amount });

test('candidates — לפי הח.פ. בלבד, הטובה ראשונה: מפנה לאסמכתאות — מכסה את הקבלות האלה', () => {
  reset();
  sup('a160226', '601997', '510242670');
  const rows = [rc('a160226:receipt:GR1', 'RL1', 590), rc('a160226:receipt:GR2', 'RL2', 300), rc('a160226:receipt:GR3', 'RL3', 10)];
  const weak = mail({ vat: '510242670', number: '9', total: 5 });
  const two = mail({ vat: '510242670', number: '5541', total: 890, refs: ['RL-1', 'RL 2'] });
  mail({ vat: '999999999', number: 'X', total: 590 });
  const c = MI.candidates('a160226', '601997', rows, rows[0], NOW);
  assert.deepEqual(c.map((m) => m.id), [two, weak]);
  assert.deepEqual(c[0].refs, ['a160226:receipt:GR1', 'a160226:receipt:GR2'], 'חשבונית אחת על שתי קבלות');
  assert.equal(c[0].strength, 'strong');
  assert.equal(c[1].strength, 'maybe');
});

test('coverOf — אותו סכום כמו הקבלה שנלחצה, או כמו כל הקבלות הפתוחות של הספק', () => {
  const rows = [rc('r1', '', 100), rc('r2', '', 50.5)];
  assert.deepEqual(MI.coverOf({ total: 100.4, refs: '[]' }, rows, rows[0]), { refs: ['r1'], score: 2 });
  assert.deepEqual(MI.coverOf({ total: 150.5, refs: '[]' }, rows, rows[0]), { refs: ['r1', 'r2'], score: 2 });
  assert.deepEqual(MI.coverOf({ total: 7, refs: '[]' }, rows, rows[0]), { refs: ['r1'], score: 0 });
});

test('candidates — שכבר שויכה לשורה אחרת: לא מוצעת; ישנה מחצי שנה — לא; ספק בלי ח.פ. — כלום', () => {
  reset();
  sup('a160226', '601997', '510242670');
  const id = mail({ vat: '510242670', number: '5541', total: 590 });
  MI.link(id, 'a160226:receipt:GR9');
  mail({ vat: '510242670', number: 'OLD', total: 590, at: '2026-01-01T00:00:00.000Z' });
  assert.deepEqual(MI.candidates('a160226', '601997', [rc('a160226:receipt:GR1', '', 590)], null, NOW), []);
  assert.equal(MI.candidates('a160226', '601997', [rc('a160226:receipt:GR9', '', 590)], null, NOW)[0].id, id, 'של השורה עצמה — כן');
  assert.deepEqual(MI.candidates('a160226', 'NOPE', [], null, NOW), []);
});

test('to-invoice — עם חשבונית מהמייל: המספר ממנה, בלי חלון; אחרי היצירה — משויכת לשורה', async (t) => {
  reset();
  sup('test11', '601997', '510242670');
  const id = mail({ vat: '510242670', number: '5541', total: 1.18 });
  D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, data, first_seen, last_seen, stage_at) VALUES (?,1,'test11','receipt','GR1','open',1.18,?,?,?,?)`,
    'test11:receipt:GR1', JSON.stringify({ supplier: { code: '601997' }, booknum: '88412' }), NOW, NOW, NOW);
  t.mock.method(MI, 'file', async () => ({ buf: Buffer.from('%PDF'), mime: 'application/pdf', name: 'inv.pdf' }));
  const p = Fakes.priority(t, {}, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T40' }) } });
  const r = await T.create(actor(admin), 'test11:receipt:GR1', { date: '2026-11-20', mailId: id });
  assert.equal(r.ivnum, 'T40');
  assert.equal(r.attached, true, 'הקובץ מהמייל בנספחים');
  assert.equal(p.wrote('attachToInvoice')[0].args[1], 'T40');
  assert.equal(p.wrote('createSupplierInvoice')[0].args[1].booknum, '5541');
  assert.equal(D.get('SELECT linked_ref FROM mail_goods_docs WHERE id = ?', id).linked_ref, 'test11:receipt:GR1');
});

test('to-invoice — חשבונית מהמייל של ספק אחר (ח.פ. אחר): לא נלקחת — מבקשים מספר', async (t) => {
  reset();
  sup('test11', '601997', '510242670');
  const other = mail({ vat: '999999999', number: 'X1' });
  D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, data, first_seen, last_seen, stage_at) VALUES (?,1,'test11','receipt','GR2','open',1,?,?,?,?)`,
    'test11:receipt:GR2', JSON.stringify({ supplier: { code: '601997' } }), NOW, NOW, NOW);
  Fakes.priority(t, {});
  await assert.rejects(() => T.create(actor(admin), 'test11:receipt:GR2', { date: '2026-11-20', mailId: other }), (e) => e.status === 428);
});

function pi(ref, data) {
  const [company, type, docno] = ref.split(':');
  D.run(`INSERT OR REPLACE INTO payment_items (ref, org_id, company, type, docno, stage, amount, data, first_seen, last_seen, stage_at) VALUES (?,1,?,?,?,'open',?,?,?,?,?)`,
    ref, company, type, docno, data.amount ?? 1, JSON.stringify({ supplier: { code: '601997', name: 'דאר אלביאן' }, ...data }), NOW, NOW, NOW);
}

test('options — החלון: הקבלות הפתוחות של אותו ספק באותה חברה (זו שנלחצה ראשונה), החשבונית מהמייל הטובה, והקבלות שהיא מכסה מסומנות', async (t) => {
  reset();
  sup('test11', '601997', '510242670');
  pi('test11:receipt:GR1', { booknum: 'RL1', amount: 590, date: '2026-10-02' });
  pi('test11:receipt:GR2', { booknum: 'RL2', amount: 300, date: '2026-10-01' });
  pi('test11:receipt:GR3', { booknum: 'RL3', amount: 10, date: '2026-10-03' });
  pi('test11:receipt:GR4', { booknum: 'RL4', amount: 1, supplier: { code: 'OTHER' } });
  pi('elad1:receipt:GR5', { booknum: 'RL5', amount: 1 });
  const id = mail({ vat: '510242670', number: '5541', total: 890, refs: ['RL1', 'RL2'] });
  Fakes.priority(t, {});
  const o = await T.options(actor(admin), 'test11:receipt:GR1');
  assert.deepEqual(o.receipts.map((r) => [r.docno, r.checked]), [['GR1', true], ['GR2', true], ['GR3', false]]);
  assert.equal(o.mailId, id);
  assert.equal(o.booknum, '5541');
  assert.match(o.mails[0].file, new RegExp(`/mail-invoice/${id}/file`));
});

test('create — כמה קבלות לחשבונית אחת: כולן נמשכות, וכולן מסומנות עם אותה טיוטא', async (t) => {
  reset();
  pi('test11:receipt:GR1', { amount: 590 });
  pi('test11:receipt:GR2', { amount: 300 });
  const p = Fakes.priority(t, {}, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T50' }) } });
  const r = await T.create(actor(admin), 'test11:receipt:GR1', { date: '2026-11-20', refs: ['test11:receipt:GR2'], booknum: '77' });
  assert.deepEqual(r.docs, ['GR1', 'GR2']);
  assert.deepEqual(p.wrote('pullToInvoice').map((w) => w.args[2]), ['GR1', 'GR2']);
  assert.equal(p.wrote('createSupplierInvoice').length, 1);
  const map = D.getSetting(T.MAP, {});
  assert.equal(map['test11:receipt:GR1'].ivnum, 'T50');
  assert.equal(map['test11:receipt:GR2'].ivnum, 'T50');
});

test('create — קבלה של ספק אחר או של חברה אחרת: לא משייכים, ולא כותבים כלום', async (t) => {
  reset();
  pi('test11:receipt:GR1', { amount: 1 });
  pi('test11:receipt:GR4', { amount: 1, supplier: { code: 'OTHER' } });
  pi('elad1:receipt:GR5', { amount: 1 });
  const p = Fakes.priority(t, {});
  await assert.rejects(() => T.create(actor(admin), 'test11:receipt:GR1', { date: '2026-11-20', refs: ['test11:receipt:GR4', 'elad1:receipt:GR5'], booknum: '1' }), (e) => e.status === 400 && /GR4, GR5/.test(e.message));
  assert.equal(p.writes.length, 0);
});

test('create — הנספח נכשל: החשבונית בכל זאת נוצרת, עם אזהרה', async (t) => {
  reset();
  sup('test11', '601997', '510242670');
  pi('test11:receipt:GR1', { amount: 1 });
  const id = mail({ vat: '510242670', number: '88', total: 1 });
  t.mock.method(MI, 'file', async () => { throw new Error('Gmail לא זמין'); });
  Fakes.priority(t, {}, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T60' }) } });
  const r = await T.create(actor(admin), 'test11:receipt:GR1', { date: '2026-11-20', mailId: id });
  assert.equal(r.ivnum, 'T60');
  assert.equal(r.attached, false);
  assert.match(r.warning, /לא צורף לנספחים \(Gmail לא זמין\)/);
});

test('mailFile — קובץ של חשבונית מהמייל רק לשורה שנפתחה: אותו ח.פ.; לפי מזהה בלבד, ספק אחר או בלי שורה — לא', async (t) => {
  reset();
  sup('test11', '601997', '510242670');
  pi('test11:receipt:GR1', { amount: 1 });
  pi('test11:receipt:GR9', { amount: 1, supplier: { code: 'OTHER' } });
  const ok = mail({ vat: '510242670', number: '1' });
  const foreign = mail({ vat: '999999999', number: '2' });
  t.mock.method(MI, 'file', async (id) => ({ id, buf: Buffer.from('x'), name: 'inv.pdf', mime: 'application/pdf' }));
  Fakes.priority(t, {});
  assert.equal((await T.mailFile(actor(admin), 'test11:receipt:GR1', ok)).id, ok);
  assert.equal(await T.mailFile(actor(admin), 'test11:receipt:GR1', foreign), null, 'ח.פ. אחר — לא מגישים');
  assert.equal(await T.mailFile(actor(admin), 'test11:receipt:GR9', ok), null, 'שורה של ספק אחר — לא מגישים');
  await assert.rejects(() => T.mailFile(actor(admin), '', ok), (e) => e.status === 404, 'בלי שורה — לא מגישים');
  const worker = user({ full_name: 'עובד', role: 'member' });
  await assert.rejects(() => T.mailFile(actor(worker), 'test11:receipt:GR1', ok), (e) => e.status === 403);
  assert.equal(MI.file.mock.callCount(), 1);
});

test('options — הקישור לקובץ מהמייל כולל את השורה (ref)', async (t) => {
  reset();
  sup('test11', '601997', '510242670');
  pi('test11:receipt:GR1', { amount: 1 });
  const id = mail({ vat: '510242670', number: '1', total: 1 });
  Fakes.priority(t, {});
  const o = await T.options(actor(admin), 'test11:receipt:GR1');
  assert.equal(o.mails[0].file, `/api/priority/payments/mail-invoice/${id}/file?ref=${encodeURIComponent('test11:receipt:GR1')}`);
});
