'use strict';
/**
 * 📄 שליחת קובץ בוואטסאפ — ניסיון חוזר (סקירה 14.12.26: ה-PDF של טיוטת קבלת הסחורה והמסמך הסופי לא נשלחו 4 פעמים,
 * זמן קצוב). תקלה רגעית (זמן קצוב, רשת, 5xx) — עוד שני ניסיונות; דחייה (4xx) — לא מנסים שוב.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const WhatsApp = require('../../../server/integrations/whatsapp');

const ch = { api_url: 'https://1103.api.green-api.com', instance_id: '1', api_token: 'tok' };
const file = { buf: Buffer.from('pdf'), fileName: 'GR-טיוטא.pdf' };
const timeout = () => Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
const ok = () => new Response(JSON.stringify({ idMessage: 'x1' }), { status: 200 });

test.beforeEach(() => { WhatsApp._retry.delays = [0, 0]; });

test('זמן קצוב פעמיים ואז הצלחה — הקובץ נשלח', async (t) => {
  let n = 0;
  t.mock.method(globalThis, 'fetch', async () => { n++; if (n < 3) throw timeout(); return ok(); });
  const r = await WhatsApp.sendFile(ch, 'c@c.us', file);
  assert.equal(n, 3);
  assert.equal(r.idMessage, 'x1');
});

test('שגיאת שרת (5xx) — ניסיון חוזר', async (t) => {
  let n = 0;
  t.mock.method(globalThis, 'fetch', async () => (++n === 1 ? new Response('busy', { status: 502 }) : ok()));
  await WhatsApp.sendFile(ch, 'c@c.us', file);
  assert.equal(n, 2);
});

test('נכשל בכל שלושת הניסיונות — זורק, ולא יותר משלושה', async (t) => {
  let n = 0;
  t.mock.method(globalThis, 'fetch', async () => { n++; throw timeout(); });
  await assert.rejects(WhatsApp.sendFile(ch, 'c@c.us', file));
  assert.equal(n, 3);
});

test('דחייה (4xx) — בלי ניסיון חוזר', async (t) => {
  let n = 0;
  t.mock.method(globalThis, 'fetch', async () => { n++; return new Response('bad file', { status: 400 }); });
  await assert.rejects(WhatsApp.sendFile(ch, 'c@c.us', file), /400/);
  assert.equal(n, 1);
});

// 🌐 סקירה 15.12.26: מאז 9.12 כל קובץ נתקע על זמן קצוב. השערה: ה-Instance עבר לכתובת בצורה החדשה (‎NNNN.api.greenapi.com‎,
// בלי מקף), והקובץ עלה לשרת ה-API ולא לשרת ה-media. שתי הצורות — לשרת ה-media; כתובת אחרת — כמו שהיא.
const urlFor = async (t, api_url) => {
  let url = '';
  t.mock.method(globalThis, 'fetch', async (u) => { url = String(u); return ok(); });
  await WhatsApp.sendFile({ ...ch, api_url }, 'c@c.us', file);
  return url.replace(/\/waInstance.*$/, '');
};

test('שרת ה-media לפי צורת הכתובת של ה-Instance', async (t) => {
  assert.equal(await urlFor(t, 'https://7105.api.greenapi.com'), 'https://7105.media.greenapi.com');
  assert.equal(await urlFor(t, 'https://7105.api.greenapi.com/'), 'https://7105.media.greenapi.com');
  assert.equal(await urlFor(t, 'https://api.greenapi.com'), 'https://media.greenapi.com');
  assert.equal(await urlFor(t, 'https://1103.api.green-api.com'), 'https://1103.media.green-api.com');
  assert.equal(await urlFor(t, 'https://api.green-api.com'), 'https://media.green-api.com');
  assert.equal(await urlFor(t, 'https://wa.example.org'), 'https://wa.example.org');
});

test('נכשל — השגיאה אומרת לאיזה שרת עלה הקובץ (בלי מזהה ובלי מפתח)', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw timeout(); });
  const err = await WhatsApp.sendFile({ ...ch, api_url: 'https://7105.api.greenapi.com' }, 'c@c.us', file).catch((e) => e);
  assert.equal(err.host, '7105.media.greenapi.com');
});
