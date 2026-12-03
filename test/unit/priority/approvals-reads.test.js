'use strict';
/**
 * 💰 אישורי דרישות (שלב 4 בתוכנית המאוחדת): הסבב קורא דרישות ומאשרים **בלי שורות הדרישה** (‎PRDITEMS‎ — 26K שורות
 * בנובמבר, רק בשביל "3 פריטים" בהודעה). את מספר הפריטים קוראים רק כשהודעה לחותם באמת יוצאת.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const Priority = require('../../../server/integrations/priority');
const Approvals = require('../../../server/priority/priority-approvals');

function api(t, respond) {
  t.after(() => Priority.configure(null));
  Priority.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'u', password: 'p' }) });
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => { urls.push(decodeURIComponent(String(url))); return new Response(JSON.stringify(respond(String(url)))); });
  return urls;
}

test('הדרישות שמחכות לאישור — עם המאשרים, בלי שורות הדרישה', async (t) => {
  const urls = api(t, () => ({ value: [] }));
  await Priority.waitingDemands('test11');
  assert.match(urls[0], /PDUSER_SUBFORM/);
  assert.doesNotMatch(urls[0], /PRDITEMS_SUBFORM/);
});

test('מספר הפריטים — קריאה של הדרישה הזו בלבד, ונכנס להודעה', async (t) => {
  const urls = api(t, () => ({ value: [{ KLINE: 1 }, { KLINE: 2 }, { KLINE: 3 }] }));
  assert.equal(await Priority.demandItems('test11', 'PD26000001'), 3);
  assert.match(urls[0], /PURDEMANDS\('PD26000001'\)\/PRDITEMS_SUBFORM\?\$select=KLINE$/);
  assert.match(Approvals.messageFor('test11', { PRDNO: 'PD26000001', items: 3 }, 'דני'), /3 פריטים/);
});
