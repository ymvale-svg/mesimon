'use strict';
/**
 * 🏢 פרטי החברה מפריוריטי (16.12.26: "תקרא את השם המלא מפריוריטי") — נשמרים, נקראים מחדש כשישנים, ובהוראת העברה: השם המלא,
 * הח.פ., הכתובת והטלפון מפריוריטי; לא נקראו — מההגדרות.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const Reports = require('../../../server/integrations').PriorityReports;
const CompanyData = require('../../../server/priority/company-data');
const L = require('../../../server/priority/transfer-letter');

boot();
const PRIO = { name: 'אשל הירדן יזום ובנין בע"מ', vat: '512061185', address: 'רחוב התעשייה 51', city: 'נשר', zip: '3660102', phone: '04-8217171' };

test('ensure — נקרא מפריוריטי ונשמר; טרי — לא נקרא שוב; ישן — נקרא; תקלה — השמור', async (t) => {
  D.setSetting(CompanyData.KEY, {});
  let reads = 0;
  let fail = false;
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'companyData', async () => { reads += 1; if (fail) throw new Error('נפל'); return PRIO; });
  assert.equal((await CompanyData.ensure('a160226')).name, PRIO.name);
  assert.equal((await CompanyData.ensure('a160226')).vat, '512061185');
  assert.equal(reads, 1, 'טרי — מהשמור');
  const later = Date.now() + (CompanyData.STALE_DAYS + 1) * 86400000;
  fail = true;
  t.mock.method(console, 'error', () => {});
  assert.equal((await CompanyData.ensure('a160226', later)).name, PRIO.name, 'תקלה — השמור');
  assert.equal(reads, 2, 'ישן — נקרא שוב');
});

test('companyOf — השם המלא, הח.פ., הכתובת והטלפון מפריוריטי; לא נקראו — מההגדרות (והשם + בע"מ)', () => {
  D.setSetting(CompanyData.KEY, {});
  const before = L.companyOf('zz1');
  assert.equal(before.legal, `${before.name} בע"מ`);
  D.setSetting(CompanyData.KEY, { zz1: { ...PRIO, at: D.nowIso() } });
  const c = L.companyOf('zz1');
  assert.equal(c.legal, 'אשל הירדן יזום ובנין בע"מ');
  assert.equal(c.vat, '512061185');
  assert.equal(c.address, 'רחוב התעשייה 51, נשר');
  assert.equal(c.phone, '04-8217171');
  assert.equal(CompanyData.addressOf({ address: 'התעשייה 51 נשר', city: 'נשר' }), 'התעשייה 51 נשר', 'העיר כבר בכתובת — לא פעמיים');
});

test('render — קורא את פרטי החברה לפני הציור (כשאין שמורים)', async (t) => {
  D.setSetting(CompanyData.KEY, {});
  let reads = 0;
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'companyData', async () => { reads += 1; return PRIO; });
  const buf = await L.render('zz2', { bank: 'הבינלאומי', ourAccount: '1', date: '2026-12-16', ...L.calc(100, 0), supplier: { name: 'ספק' }, supplierBank: { bank: '12', branch: '1', account: '2' } });
  assert.equal(reads, 1);
  assert.ok(buf.length > 1000);
  assert.equal(CompanyData.get('zz2').name, PRIO.name);
});
