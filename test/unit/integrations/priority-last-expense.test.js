'use strict';
/**
 * 🧾 ‎Priority.lastExpenseAccount‎ — חשבון ההוצאה, הפריט והפרויקט מהחשבונית הקודמת של הספק (לשורה של חשבונית שירות). נמצא ב-test11
 * (17.12.26, T18 מהאינבויס): כשבחשבונית הקודמת יש רק שורות של תעודות (קבלה שנמשכה) — לא נלקח פרויקט, ופריוריטי סירבה לשורה
 * ("יש לקשר פרויקט"). עכשיו — פרויקט משורה בלי תעודה, ואם אין — מכל שורה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Priority = require('../../../server/integrations/priority');

function api(t, ivs) {
  t.after(() => Priority.configure(null));
  Priority.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'u', password: 'p' }), writable: () => [] });
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ value: ivs }), { status: 200 }));
}

test('שורת שירות (בלי תעודה) — הפריט והפרויקט שלה', async (t) => {
  api(t, [{ IVNUM: 'GI1', PINVOICEITEMS_SUBFORM: [{ ACCNAME: '350004', ACCDES: 'טלפונים', PARTNAME: '000', DOCNO: null, BUD_DOCNO: 'PR1', BUD_PROJDES: 'משרד' }] }]);
  const r = await Priority.lastExpenseAccount('test11', '602010');
  assert.deepEqual([r.acc, r.part, r.project], ['350004', '000', 'PR1']);
});

test('רק שורות של תעודות — הפרויקט מהן (בלי פריט: הפריט של התעודה אינו פריט שירות)', async (t) => {
  api(t, [{ IVNUM: 'GI26000001', PINVOICEITEMS_SUBFORM: [{ ACCNAME: '300007', ACCDES: 'פרסום', PARTNAME: 'B900700', DOCNO: 'GR26000001', BUD_DOCNO: 'PR26000005', BUD_PROJDES: 'מגדל העמק' }] }]);
  const r = await Priority.lastExpenseAccount('test11', '200036');
  assert.deepEqual([r.acc, r.part, r.project, r.projectDes], ['300007', '', 'PR26000005', 'מגדל העמק']);
});
