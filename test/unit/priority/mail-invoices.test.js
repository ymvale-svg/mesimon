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

test('syncCompany — בפעם הראשונה הכל; אחר כך רק ספקים חדשים (אחרי ה-SUP הגדול)', async (t) => {
  reset();
  const asked = [];
  t.mock.method(Priority, 'suppliersIndex', async (c, after) => {
    asked.push(after);
    return after ? [{ SUPNAME: '611047', SUPDES: 'חדש', COMPNUM: '515000001', SUP: 4416 }]
      : [{ SUPNAME: '601997', SUPDES: 'דאר אלביאן', COMPNUM: '51-024267-0', SUP: 10 }, { SUPNAME: '611046', SUPDES: 'כלמוביל', COMPNUM: null, VATNUM: '510242671', SUP: 4415 }];
  });
  assert.deepEqual(await SI.syncCompany('a160226', NOW), { company: 'a160226', added: 2, full: true });
  assert.equal(SI.vatOf('a160226', '601997'), '510242670');
  assert.equal(SI.vatOf('a160226', '611046'), '510242671', 'בלי COMPNUM — VATNUM');
  assert.deepEqual(await SI.syncCompany('a160226', NOW), { company: 'a160226', added: 1, full: false });
  assert.deepEqual(asked, [0, 4415]);
  assert.deepEqual(SI.byVat('510242670').map((x) => x.supname), ['601997']);
});

test('sync — כל החברות האמיתיות, פעם ביום; חברה שנכשלה — לא עוצרת את השאר', async (t) => {
  reset();
  t.mock.method(Priority, 'isEnabled', () => true);
  t.mock.method(Settings, 'companies', () => [{ code: 'a160226' }, { code: 'elad1' }, { code: 'test11', test: true }]);
  t.mock.method(Priority, 'suppliersIndex', async (c) => { if (c === 'elad1') throw new Error('down'); return []; });
  const r = await SI.sync({ now: NOW });
  assert.deepEqual(r.map((x) => x.company), ['a160226', 'elad1']);
  assert.equal(r[1].error, 'down');
  const again = await SI.sync({ now: '2026-12-02T12:00:00.000Z' });
  assert.deepEqual(again.map((x) => x.company), ['elad1'], 'מה שנכשל — שוב; מה שהצליח היום — לא');
});

test('match — לפי הח.פ.: מפנה לאסמכתא / אותו סכום — ודאי; חשבונית אחת לשורה', () => {
  reset();
  sup('a160226', '601997', '510242670');
  const byRef = mail({ vat: '510242670', number: '5541', total: 999, refs: ['RL-117457'] });
  const byAmount = mail({ vat: '510242670', number: '5542', total: 12450.6 });
  mail({ vat: '999999999', number: 'X', total: 590 });
  const m = MI.match([row('a160226:receipt:GR1', { booknum: 'RL117457', amount: 590 }), row('a160226:receipt:GR2', { booknum: '88412', amount: 12450.6 }), row('a160226:receipt:GR3', { booknum: '1', amount: 7 })], NOW);
  assert.deepEqual({ id: m['a160226:receipt:GR1'].id, s: m['a160226:receipt:GR1'].strength }, { id: byRef, s: 'strong' });
  assert.deepEqual({ id: m['a160226:receipt:GR2'].id, n: m['a160226:receipt:GR2'].number }, { id: byAmount, n: '5542' });
  assert.equal(m['a160226:receipt:GR3'], undefined, 'אין חשבונית שמתאימה — ולא ח.פ. של ספק אחר');
});

test('match — חשבונית אחת וספק עם שורה אחת: "סביר"; כמה שורות בלי סימן — לא משייכים', () => {
  reset();
  sup('a160226', '601997', '510242670');
  mail({ vat: '510242670', number: '77', total: 100 });
  assert.equal(MI.match([row('a160226:receipt:GR1', { amount: 5 })], NOW)['a160226:receipt:GR1'].strength, 'likely');
  assert.deepEqual(MI.match([row('a160226:receipt:GR1', { amount: 5 }), row('a160226:partial:PC1', { amount: 6 })], NOW), {});
});

test('match — חשבונית שכבר שויכה לשורה נשארת איתה, ולא מוצעת לאחרת; ישנה מחצי שנה — לא', () => {
  reset();
  sup('a160226', '601997', '510242670');
  const id = mail({ vat: '510242670', number: '5541', total: 590 });
  MI.link(id, 'a160226:receipt:GR9');
  mail({ vat: '510242670', number: 'OLD', total: 590, at: '2026-01-01T00:00:00.000Z' });
  const m = MI.match([row('a160226:receipt:GR1', { amount: 590 }), row('a160226:receipt:GR9', { amount: 1 })], NOW);
  assert.equal(m['a160226:receipt:GR9'].id, id);
  assert.equal(m['a160226:receipt:GR1'], undefined);
});

test('to-invoice — עם חשבונית מהמייל: המספר ממנה, בלי חלון; אחרי היצירה — משויכת לשורה', async (t) => {
  reset();
  sup('test11', '601997', '510242670');
  const id = mail({ vat: '510242670', number: '5541', total: 1.18 });
  D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, data, first_seen, last_seen, stage_at) VALUES (?,1,'test11','receipt','GR1','open',1.18,?,?,?,?)`,
    'test11:receipt:GR1', JSON.stringify({ supplier: { code: '601997' }, booknum: '88412' }), NOW, NOW, NOW);
  const p = Fakes.priority(t, {}, { writes: { createSupplierInvoice: async () => ({ IVNUM: 'T40' }) } });
  const r = await T.create(actor(admin), 'test11:receipt:GR1', { mailId: id });
  assert.equal(r.ivnum, 'T40');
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
  await assert.rejects(() => T.create(actor(admin), 'test11:receipt:GR2', { mailId: other }), (e) => e.status === 428);
});
