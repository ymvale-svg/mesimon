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

test('משתמשי פריוריטי: הטלפון הנייד לא נקרא ולא נשמר במסד (צמצום מידע, 03.12.26)', async (t) => {
  const fresh = () => { delete require.cache[require.resolve('../../../server/integrations/priority')]; return require('../../../server/integrations/priority'); };
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => { urls.push(String(url)); return new Response(JSON.stringify({ value: [{ USERLOGIN: 'GolanB', SNAME: 'גולן', CELLPHONE: '050-0000000' }] }), { status: 200, headers: { 'content-type': 'application/json' } }); });
  const conf = (P) => P.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'API', password: 'PAT' }), writable: () => ['test11'] });
  D.setSetting('priority_users_cache', null);
  let P = fresh(); conf(P);
  t.after(() => { P.configure(null); fresh(); });
  const list = await P.priorityUsers();
  assert.ok(urls.length && urls.every((u) => !/CELLPHONE/.test(decodeURIComponent(u))), 'לא מבקשים את הטלפון');
  // הנתיב נבנה באמת (07.12.26): בלי '${…}' מילולי, ורק השדות שברשימה
  const sel = new URL(urls[0]).searchParams.get('$select');
  assert.equal(sel, 'USERLOGIN,SNAME,FIRSTNAME,FAMILYNAME,EMAIL,STATDES,POSITIONDES');
  assert.equal(new URL(urls[0]).searchParams.get('$top'), '2000');
  assert.equal(list[0].CELLPHONE, undefined);
  assert.equal(D.getSetting('priority_users_cache').list[0].CELLPHONE, undefined);
  // מטמון ישן במסד, מלפני התיקון — הטלפון יורד בטעינה ובמסד
  D.setSetting('priority_users_cache', { at: new Date().toISOString(), list: [{ USERLOGIN: 'GolanB', SNAME: 'גולן', CELLPHONE: '050-0000000' }] });
  P = fresh(); conf(P);
  assert.equal((await P.priorityUsers())[0].CELLPHONE, undefined);
  assert.equal(D.getSetting('priority_users_cache').list[0].CELLPHONE, undefined, 'נוקה גם במסד');
  assert.equal(D.getSetting('priority_users_cache').list[0].SNAME, 'גולן');
});
