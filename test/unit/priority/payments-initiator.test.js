'use strict';
/**
 * 👤 היוזם במסך התשלומים (16.12.26): קבלה שנקלטה ממשימון — בפריוריטי היוזם הוא משתמש ה-API ("API VPLANS"), ובשדה "פרטים"
 * משימון כותב את שם העובד ואת מספר התעודה ("איציק הנדל 504231"). היוזם — השם בלי המספר. בחשבון חלקי ועסקה — אותו דבר,
 * אבל רק כששם הוא שם של עובד במשימון ("פרטים" שם הוא טקסט חופשי).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Payments = require('../../../server/priority/payments');

boot();

test('השם מ"פרטים": בלי מספר התעודה; בלי שם — null', () => {
  assert.equal(Payments.nameFromDetails('איציק הנדל 504231'), 'איציק הנדל');
  assert.equal(Payments.nameFromDetails('  רביב   כהן  INV-77 '), 'רביב כהן');
  assert.equal(Payments.nameFromDetails('504231'), null);
  assert.equal(Payments.nameFromDetails(''), null);
  assert.equal(Payments.nameFromDetails(undefined), null);
});

test('קבלה, חשבון חלקי ועסקה: "פרטים" נקרא מפריוריטי', () => {
  const gr = Payments.fromReceipt({ DOCNO: 'GR1', CURDATE: '2026-12-09T00:00:00Z', USERLOGIN: 'API VPLANS', DETAILS: 'איציק הנדל 504231', TOTPRICE: 1, TRANSORDER_P_SUBFORM: [] }, 'a160226');
  assert.equal(gr.details, 'איציק הנדל 504231');
  assert.equal(Payments.fromPartial({ DOCNO: 'PC1', CURDATE: '2026-12-09T00:00:00Z', USERLOGIN: 'API VPLANS', DETAILS: 'רביב כהן 12' }, 'a160226').details, 'רביב כהן 12');
  assert.equal(Payments.fromDeal({ IVNUM: 'PV1', IVDATE: '2026-12-09T00:00:00Z', OWNERLOGIN: 'API VPLANS', DETAILS: 'רביב כהן' }, 'a160226').details, 'רביב כהן');
  const pr = require('node:fs').readFileSync(require('node:path').join(__dirname, '../../../server/integrations/priority.js'), 'utf8');
  assert.match(pr, /MED_PAYCODE,USERLOGIN,OWNERLOGIN,DETAILS&/);
  assert.match(pr, /PAYDATE,OWNERLOGIN,DETAILS&\$top/);
});

test('חשבון חלקי ועסקה של API VPLANS: השם מ"פרטים" רק כשהוא עובד במשימון', async (t) => {
  const u = user({ full_name: 'רביב כהן' });
  Fakes.priority(t, { priorityUsers: async () => [] });
  const name = await Payments.initiatorNames([]);
  assert.equal(name({ company: 'c', type: 'partial', docno: 'PC1', initiator: 'API VPLANS', details: 'רביב כהן 77' }), 'רביב כהן');
  assert.equal(name({ company: 'c', type: 'deal', docno: 'PV1', initiator: 'API VPLANS', details: 'רביב כהן' }), 'רביב כהן');
  assert.equal(name({ company: 'c', type: 'partial', docno: 'PC2', initiator: 'API VPLANS', details: 'חשבון הסבה , לא לתשלום' }), 'הבוט');
  const items = [{ company: 'c', type: 'deal', docno: 'PV1', initiator: 'API VPLANS', details: 'רביב כהן', people: ['API VPLANS'] },
    { company: 'c', type: 'partial', docno: 'PC2', initiator: 'API VPLANS', details: 'חשבון הסבה', people: ['API VPLANS'] }];
  await Payments.attachOwners(items);
  assert.deepEqual(items.map((i) => i.owners), [[u.id], []]);
  D.run('DELETE FROM users WHERE id = ?', u.id);
});

test('יוזם API VPLANS — השם מ"פרטים"; בלעדיו "הבוט"; משתמש רגיל — שמו בפריוריטי', async (t) => {
  Fakes.priority(t, { priorityUsers: async () => [{ USERLOGIN: 'API VPLANS', SNAME: 'API VPLANS' }, { USERLOGIN: 'RavivK', SNAME: 'רביב ק' }] });
  const name = await Payments.initiatorNames([]);
  assert.equal(name({ company: 'c', type: 'receipt', docno: 'GR1', initiator: 'API VPLANS', details: 'איציק הנדל 504231' }), 'איציק הנדל');
  assert.equal(name({ company: 'c', type: 'receipt', docno: 'GR2', initiator: 'API VPLANS', details: '' }), 'הבוט');
  assert.equal(name({ company: 'c', type: 'receipt', docno: 'GR3', initiator: 'RavivK', details: 'משהו 1' }), 'רביב ק');
});

test('מסמך שכבר בלוח בלי "פרטים" — נקרא פעם אחת לחברה וסוג, רק של משתמש ה-API', async (t) => {
  const calls = [];
  Fakes.priority(t, { payDetails: async (c, type, docnos) => { calls.push([c, type, docnos]); return new Map([['GR1', 'איציק הנדל 504231']]); } });
  const items = [
    { company: 'a', type: 'receipt', docno: 'GR1', initiator: 'API VPLANS' },
    { company: 'a', type: 'receipt', docno: 'GR2', initiator: 'RavivK' },
    { company: 'a', type: 'receipt', docno: 'GR3', initiator: 'API VPLANS', details: 'כבר יש 1' },
    { company: 'a', type: 'partial', docno: 'PC1', initiator: 'API VPLANS' },
    { company: 'a', type: 'deal', docno: 'PV1', initiator: 'API VPLANS' },
    { company: 'a', type: 'invoice', docno: 'GI1', initiator: 'API VPLANS' }
  ];
  await Payments.fillDetails(items);
  assert.deepEqual(calls, [['a', 'receipt', ['GR1']], ['a', 'partial', ['PC1']], ['a', 'deal', ['PV1']]]);
  assert.equal(items[0].details, 'איציק הנדל 504231');
});

test('העובד ששמו ב"פרטים" — בעלים של הקבלה ("שלך")', async (t) => {
  const u = user({ full_name: 'איציק הנדל' });
  Fakes.priority(t, {});
  const items = [{ company: 'a', type: 'receipt', docno: 'GR9', initiator: 'API VPLANS', details: 'איציק הנדל 504231', people: ['API VPLANS'] }];
  await Payments.attachOwners(items);
  assert.deepEqual(items[0].owners, [u.id]);
  D.run('DELETE FROM users WHERE id = ?', u.id);
});
