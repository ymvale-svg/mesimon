'use strict';
/**
 * 👥 רשימת משתמשי פריוריטי — ליום, ונשמרת במסד (02.12.26): הפעלה מחדש של השרת לא קוראת אותה שוב.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const Priority = require('../../../server/integrations/priority');

boot();

test('משתמשי פריוריטי: נשמרים במסד, והפעלה מחדש (מטמון ריק בזיכרון) לוקחת מהמסד — בלי קריאה; אחרי יום — קריאה', async (t) => {
  const fresh = () => { delete require.cache[require.resolve('../../../server/integrations/priority')]; return require('../../../server/integrations/priority'); };
  let reads = 0;
  t.mock.method(globalThis, 'fetch', async () => { reads += 1; return new Response(JSON.stringify({ value: [{ USERLOGIN: 'GolanB', SNAME: 'גולן' }, { USERLOGIN: '', SNAME: 'ריק' }] }), { status: 200, headers: { 'content-type': 'application/json' } }); });
  D.setSetting('priority_users_cache', null);
  let P = fresh();
  P.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'API', password: 'PAT' }), writable: () => ['test11'] });
  t.after(() => { P.configure(null); fresh(); });
  assert.deepEqual((await P.priorityUsers()).map((u) => u.USERLOGIN), ['GolanB']);
  assert.equal(reads, 1);
  P = fresh();                                                  // "הפעלה מחדש"
  P.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'API', password: 'PAT' }), writable: () => ['test11'] });
  assert.deepEqual((await P.priorityUsers()).map((u) => u.USERLOGIN), ['GolanB']);
  assert.equal(reads, 1, 'מהמסד');
  D.setSetting('priority_users_cache', { ...D.getSetting('priority_users_cache'), at: new Date(Date.now() - 25 * 3600000).toISOString() });
  P = fresh();
  P.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'API', password: 'PAT' }), writable: () => ['test11'] });
  await P.priorityUsers();
  assert.equal(reads, 2, 'עבר יום — קוראים שוב');
});
