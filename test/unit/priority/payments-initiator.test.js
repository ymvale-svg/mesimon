'use strict';
/**
 * 👤 היוזם במסך התשלומים (16.12.26): קבלה שנקלטה ממשימון — בפריוריטי היוזם הוא משתמש ה-API ("API VPLANS"), ובשדה "פרטים"
 * משימון כותב את שם העובד ואת מספר התעודה ("איציק הנדל 504231"). היוזם — השם בלי המספר.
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

test('קבלה: "פרטים" נקרא מפריוריטי', () => {
  const gr = Payments.fromReceipt({ DOCNO: 'GR1', CURDATE: '2026-12-09T00:00:00Z', USERLOGIN: 'API VPLANS', DETAILS: 'איציק הנדל 504231', TOTPRICE: 1, TRANSORDER_P_SUBFORM: [] }, 'a160226');
  assert.equal(gr.details, 'איציק הנדל 504231');
});

test('יוזם API VPLANS — השם מ"פרטים"; בלעדיו "הבוט"; משתמש רגיל — שמו בפריוריטי', async (t) => {
  Fakes.priority(t, { priorityUsers: async () => [{ USERLOGIN: 'API VPLANS', SNAME: 'API VPLANS' }, { USERLOGIN: 'RavivK', SNAME: 'רביב ק' }] });
  const name = await Payments.initiatorNames([]);
  assert.equal(name({ company: 'c', docno: 'GR1', initiator: 'API VPLANS', details: 'איציק הנדל 504231' }), 'איציק הנדל');
  assert.equal(name({ company: 'c', docno: 'GR2', initiator: 'API VPLANS', details: '' }), 'הבוט');
  assert.equal(name({ company: 'c', docno: 'GR3', initiator: 'RavivK', details: 'משהו 1' }), 'רביב ק');
});

test('קבלה שכבר בלוח בלי "פרטים" — נקראת פעם אחת לחברה, רק של משתמש ה-API', async (t) => {
  const calls = [];
  Fakes.priority(t, { payDetails: async (c, docnos) => { calls.push([c, docnos]); return new Map([['GR1', 'איציק הנדל 504231']]); } });
  const items = [
    { company: 'a', type: 'receipt', docno: 'GR1', initiator: 'API VPLANS' },
    { company: 'a', type: 'receipt', docno: 'GR2', initiator: 'RavivK' },
    { company: 'a', type: 'receipt', docno: 'GR3', initiator: 'API VPLANS', details: 'כבר יש 1' },
    { company: 'a', type: 'partial', docno: 'PC1', initiator: 'API VPLANS' }
  ];
  await Payments.fillDetails(items);
  assert.deepEqual(calls, [['a', ['GR1']]]);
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
