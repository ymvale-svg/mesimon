'use strict';
/** 📇 ‎WaCalls‎ — מספר הטלפון של מזהה ‎…@lid‎ מאנשי הקשר של הבוט (‎getContacts‎ ← ‎newChatId‎). בלי רשת — ‎fetch‎ מזויף. */
require('../../setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const WaCalls = require('../../../server/integrations/wa-calls');

test('phoneOfLid — לפי newChatId באנשי הקשר; לא נמצא — null', async (t) => {
  if (!WaCalls.available()) return t.skip('בלי werift / opusscript');
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    urls.push(url);
    return new Response(JSON.stringify([
      { id: '972504200060@c.us', name: 'דני', type: 'user', newChatId: '1062110180299@lid' },
      { id: '120363@g.us', name: 'קבוצה', type: 'group' }
    ]), { status: 200 });
  });
  const WS = globalThis.WebSocket;
  globalThis.WebSocket = class { addEventListener() {} close() {} };
  t.after(() => { globalThis.WebSocket = WS; });
  const conn = WaCalls.connect({ api_url: 'https://api.example', instance_id: '7', api_token: 'tok' });
  t.after(() => conn.close());
  assert.equal(await conn.phoneOfLid('1062110180299@lid'), '972504200060');
  assert.equal(await conn.phoneOfLid('999@lid'), null);
  assert.match(urls[0], /\/waInstance7\/getContacts\/tok\?group=false$/);
});
