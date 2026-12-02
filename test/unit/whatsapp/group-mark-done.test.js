'use strict';
/** ‎markDone‎ / ‎unmarkDone‎ — התגובה על ההודעה בקבוצה, והיומן (הוחלט 29.11.26) */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Secrets = require('../../../server/core').Secrets;
const Base = require('../../../server/whatsapp/wa-base');

boot();

/** בוט "מחובר" (החיבור עצמו מזויף ב-‎Fakes.whatsapp‎) */
function connected(t) {
  const prev = D.get('SELECT * FROM wa_bot WHERE id = 1');
  t.mock.method(D, 'get', ((orig) => (sql, ...args) => (/FROM wa_bot WHERE id = 1/.test(sql)
    ? { ...(prev ?? {}), id: 1, api_url: 'https://x.test', instance_id: '1', api_token: Secrets.encrypt('t') }
    : orig.call(D, sql, ...args)))(D.get));
}
const lastLog = (after) => D.all('SELECT action, result, status FROM wa_log WHERE id > ? ORDER BY id', after).at(-1);
const maxLog = () => D.get('SELECT COALESCE(MAX(id), 0) AS n FROM wa_log').n;

test('markDone עם reason=rejected — ✅ על ההודעה, ובשורת היומן "בוצע / לא צריך"', async (t) => {
  connected(t);
  const wa = Fakes.whatsapp(t);
  const before = maxLog();
  await Base.markDone('M1', 'g1@g.us', { title: 'לשלוח מייל', by: { id: 1, name: 'שושנה' }, groupName: 'תזכורות', reason: 'rejected' });
  assert.deepEqual(wa.calls.map((c) => c.body), [{ chatId: 'g1@g.us', idMessage: 'M1', reaction: '✅' }]);
  const row = lastLog(before);
  assert.equal(row.action, 'rejected');
  assert.match(row.result, /בוצע \/ לא צריך \(שושנה\): לשלוח מייל · ✅ על ההודעה/);
});

test('unmarkDone — התגובה יורדת (ריקה)', async (t) => {
  connected(t);
  const wa = Fakes.whatsapp(t);
  const before = maxLog();
  await Base.unmarkDone('M2', 'g1@g.us', { title: 'x', by: { id: 1, name: 'שושנה' } });
  assert.deepEqual(wa.calls.map((c) => c.body), [{ chatId: 'g1@g.us', idMessage: 'M2', reaction: '' }]);
  assert.equal(lastLog(before).action, 'restored');
});

test('וואטסאפ נופל — לא זורק, והתקלה ביומן', async (t) => {
  connected(t);
  Fakes.whatsapp(t, { fail: ['sendReaction'] });
  const before = maxLog();
  await Base.markDone('M3', 'g1@g.us', { title: 'y', reason: 'rejected' });
  const row = lastLog(before);
  assert.equal(row.status, 'error');
  assert.match(row.result, /ה-✅ נכשל/);
});
