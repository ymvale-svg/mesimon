'use strict';
/** 📇 ‎WaCalls‎ — מספר הטלפון של מזהה ‎…@lid‎ מאנשי הקשר של הבוט (‎getContacts‎ ← ‎newChatId‎). בלי רשת — ‎fetch‎ מזויף. */
require('../../setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const WaCalls = require('../../../server/integrations/wa-calls');

test('phoneOfLid — לפי newChatId באנשי הקשר; לא נמצא — null', async (t) => {
  if (!WaCalls.available()) return t.skip('בלי werift / opusscript');
  WaCalls.resetLidCache();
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

/** חיבור עם ‎fetch‎ מזויף: ‎routes(method, body)‎ ← תשובה */
function connWith(t, routes) {
  WaCalls.resetLidCache();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const method = String(url).match(/waInstance\d+\/(\w+)\//)[1];
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ method, body });
    const r = routes(method, body);
    return r === undefined ? new Response('', { status: 500 }) : new Response(JSON.stringify(r), { status: 200 });
  });
  const WS = globalThis.WebSocket;
  globalThis.WebSocket = class { addEventListener() {} close() {} };
  t.after(() => { globalThis.WebSocket = WS; });
  const conn = WaCalls.connect({ api_url: 'https://api.example', instance_id: '7', api_token: 'tok' });
  t.after(() => conn.close());
  return { conn, calls };
}

test('phoneOfLid — לא באנשי הקשר: checkWhatsapp על ה-lid מחזיר את המספר (באג 17.12.26)', async (t) => {
  if (!WaCalls.available()) return t.skip('בלי werift / opusscript');
  const { conn, calls } = connWith(t, (m, b) => m === 'getContacts' ? [] :
    m === 'checkWhatsapp' && b.chatId === '157621122236544@lid' ? { existsWhatsapp: true, chatId: b.chatId, phoneNumber: '[972501234567@c.us]' } : undefined);
  assert.equal(await conn.phoneOfLid('157621122236544@lid'), '972501234567');
  assert.ok(calls.some((c) => c.method === 'checkWhatsapp' && c.body.chatId === '157621122236544@lid'));
});

test('phoneOfLid — המספר מוסתר: לפי ה-lid של מספרי העובדים; נשמר במטמון', async (t) => {
  if (!WaCalls.available()) return t.skip('בלי werift / opusscript');
  const lids = { '972501111111@c.us': '111@lid', '972502222222@c.us': '157621122236544@lid' };
  const { conn, calls } = connWith(t, (m, b) => m === 'getContacts' ? [] :
    m === 'checkWhatsapp' ? (/@lid$/.test(b.chatId) ? { existsWhatsapp: true, chatId: b.chatId, phoneNumber: '' } : { existsWhatsapp: true, chatId: lids[b.chatId] ?? '' }) : undefined);
  assert.equal(await conn.phoneOfLid('157621122236544@lid', ['972501111111', '0502222222'.replace(/^0/, '972')]), '972502222222');
  const n = calls.filter((c) => c.method === 'checkWhatsapp' && /@c\.us$/.test(c.body.chatId)).length;
  assert.equal(n, 2);
  // פעם שנייה — מהמטמון, בלי לבדוק שוב את המספרים
  assert.equal(await conn.phoneOfLid('157621122236544@lid', ['972501111111', '972502222222']), '972502222222');
  assert.equal(calls.filter((c) => c.method === 'checkWhatsapp' && /@c\.us$/.test(c.body.chatId)).length, n);
  assert.equal(await conn.phoneOfLid('999@lid', ['972501111111']), null);
});

test('warmLids — ממלא מראש, והזיהוי אחר כך בלי לבדוק מספרים', async (t) => {
  if (!WaCalls.available()) return t.skip('בלי werift / opusscript');
  const { conn, calls } = connWith(t, (m, b) => m === 'getContacts' ? [] :
    m === 'checkWhatsapp' ? (/@lid$/.test(b.chatId) ? { phoneNumber: '' } : { chatId: '555@lid' }) : undefined);
  await conn.warmLids(['972503333333']);
  const before = calls.length;
  assert.equal(await conn.phoneOfLid('555@lid', ['972503333333']), '972503333333');
  assert.equal(calls.filter((c, i) => i >= before && /@c\.us$/.test(c.body?.chatId ?? '')).length, 0);
});

test('pacer — לפי השעון; קול מהתור — עד 4 חבילות מראש, שקט — רק עד השעון; תקיעה ארוכה — בלי פרץ, וחותמת הזמן קופצת', () => {
  const pace = WaCalls.pacer();
  assert.deepEqual(pace(1000, 0), { real: 0, silence: 1, skip: 0 });
  assert.deepEqual(pace(1010, 0), { real: 0, silence: 0, skip: 0 });
  // יש קול בתור — שולחים מראש (עד 4 לפני השעון), שתקיעה קצרה לא תהיה חור אצל המקבל
  assert.deepEqual(pace(1025, 10), { real: 5, silence: 0, skip: 0 });
  assert.deepEqual(pace(1030, 5), { real: 0, silence: 0, skip: 0 }, 'כבר 4 לפני השעון');
  // השרת נתקע 100ms — הקול כבר אצל המקבל; ממשיכים בלי פער
  assert.deepEqual(pace(1130, 5), { real: 5, silence: 0, skip: 0 });
  // תקיעה של שנייה — לא פרץ: ממשיכים מעכשיו, והפער (בחבילות) עובר לחותמת הזמן
  const r = pace(2200, 0);
  assert.equal(r.real + r.silence, 1);
  assert.ok(r.skip > 40);
  assert.deepEqual(pace(2220, 0), { real: 0, silence: 1, skip: 0 });
});

test('jitter — זרם שמתחיל מחכה ל-3 חבילות; התרוקן באמצע — מחכה שוב (ונספר); בסוף הזרם — מה שיש', () => {
  const j = WaCalls.jitter();
  j.streaming();
  assert.equal(j.available(1), 0);
  assert.equal(j.available(2), 0);
  assert.equal(j.available(3), 3);
  j.after(0);
  assert.equal(j.underruns(), 1);
  assert.equal(j.available(1), 0, 'התרוקן באמצע — מחכה שוב');
  j.end();
  assert.equal(j.available(1), 1, 'סוף הזרם — לא מחכים');
  j.after(0);
  assert.equal(j.underruns(), 1, 'בסוף הזרם — זה לא חוסר');
});

test('fadeOut — 5ms דועכים לשקט, בלי נקישה', () => {
  const f = Buffer.alloc(WaCalls.FRAME * 2);
  for (let i = 0; i < WaCalls.FRAME; i++) f.writeInt16LE(10000, i * 2);
  const o = WaCalls.fadeOut(f);
  assert.equal(o.readInt16LE(0), 10000);
  assert.ok(o.readInt16LE(220 * 2) < 1000);
  assert.equal(o.readInt16LE(240 * 2), 0);
  assert.equal(o.readInt16LE((WaCalls.FRAME - 1) * 2), 0);
});

test('framer — חבילות של 20ms בדיוק; חתיכה קטנה מחכה לבאה ולא מרופדת בשקט; flush — השארית', () => {
  const f = WaCalls.framer(8);
  assert.equal(f.push(Buffer.alloc(5, 1)).length, 0);
  const two = f.push(Buffer.alloc(13, 2));
  assert.equal(two.length, 2);
  assert.deepEqual([...two[0]], [1, 1, 1, 1, 1, 2, 2, 2]);
  const rest = f.flush();
  assert.equal(rest.length, 1, '18 בתים = שתי חבילות של 8, ו-2 שארית — חבילה אחת מרופדת');
  assert.deepEqual([...rest[0]], [2, 2, 0, 0, 0, 0, 0, 0]);
  assert.equal(f.flush().length, 0);
});
