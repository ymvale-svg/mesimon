'use strict';
/**
 * 📄 קובץ מהבוט לעובד בקישור זמני (17.12.26): ההעלאה לשרת ה-media של Green API נתקעת על זמן קצוב מאז 9.12, אז הקובץ
 * מוגש מהשרת שלנו ו-Green API מוריד אותו (‎sendFileByUrl‎). נכשל — העלאה, כמו קודם. בלי רשת.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const WhatsApp = require('../../../server/integrations/whatsapp');
const Base = require('../../../server/whatsapp/wa-base');
const FileLinks = require('../../../server/whatsapp/wa-file-links');

boot();
const PDF = { buf: Buffer.from('%PDF-1.4 test'), fileName: 'GR26000472-טיוטא.pdf', mime: 'application/pdf' };
const CH = { api_url: 'https://api.green-api.com', instance_id: '1', api_token: 'tok' };

test('יש כתובת ציבורית — נשלח בקישור (בלי העלאה), והקישור מחזיר את הקובץ', async (t) => {
  D.setSetting('public_url', 'https://mesimon.test/');
  const calls = [];
  t.mock.method(WhatsApp, 'call', async (ch, method, opts) => { calls.push({ method, body: opts.body }); return { idMessage: 'X1' }; });
  const upload = t.mock.method(WhatsApp, 'sendFile', async () => ({}));
  const r = await Base.sendFileTo(CH, '972500000000@c.us', PDF);
  assert.equal(r.idMessage, 'X1');
  assert.equal(upload.mock.callCount(), 0);
  assert.equal(calls[0].method, 'sendFileByUrl');
  assert.equal(calls[0].body.fileName, PDF.fileName);
  const m = /^https:\/\/mesimon\.test\/api\/public\/wa-file\/([\w-]+)\/file\.pdf$/.exec(calls[0].body.urlFile);
  assert.ok(m, calls[0].body.urlFile);
  assert.equal(FileLinks.get(m[1]).buf.toString(), '%PDF-1.4 test');
});

test('הקישור נכשל — עוברים להעלאה', async (t) => {
  D.setSetting('public_url', 'https://mesimon.test');
  t.mock.method(console, 'error', () => {});
  t.mock.method(WhatsApp, 'call', async () => { throw new Error('400'); });
  const upload = t.mock.method(WhatsApp, 'sendFile', async () => ({ idMessage: 'U1' }));
  const r = await Base.sendFileTo(CH, '972500000000@c.us', PDF);
  assert.equal(r.idMessage, 'U1');
  assert.equal(upload.mock.callCount(), 1);
});

test('בלי כתובת ציבורית — העלאה, כמו קודם', async (t) => {
  D.setSetting('public_url', '');
  const prev = process.env.PUBLIC_URL;
  delete process.env.PUBLIC_URL;
  t.after(() => { if (prev !== undefined) process.env.PUBLIC_URL = prev; });
  const call = t.mock.method(WhatsApp, 'call', async () => ({}));
  const upload = t.mock.method(WhatsApp, 'sendFile', async () => ({ idMessage: 'U2' }));
  await Base.sendFileTo(CH, '972500000000@c.us', PDF);
  assert.equal(call.mock.callCount(), 0);
  assert.equal(upload.mock.callCount(), 1);
});

test('קישור שפג או שהורד כבר 3 פעמים — לא קיים; קישור מומצא — לא קיים', () => {
  const token = FileLinks.put(PDF);
  for (let i = 0; i < FileLinks._internal.MAX_GETS; i++) assert.ok(FileLinks.get(token));
  assert.equal(FileLinks.get(token), null);
  const t2 = FileLinks.put(PDF);
  FileLinks._internal.links.get(t2).exp = Date.now() - 1;
  assert.equal(FileLinks.get(t2), null);
  assert.equal(FileLinks.get('guess'), null);
});

test('הנתיב: 200 עם הקובץ, 404 בלי', async () => {
  const routes = {};
  FileLinks.register({ get: (path, fn) => { routes[path] = fn; } });
  const handler = routes['/api/public/wa-file/:token/:name'];
  const res = () => { const r = { head: null, body: null, writeHead(s, h) { r.head = { s, h }; }, end(b) { r.body = b; } }; return r; };
  const ok = res();
  await handler({}, ok, { params: { token: FileLinks.put(PDF), name: 'file.pdf' } });
  assert.equal(ok.head.s, 200);
  assert.equal(ok.head.h['Content-Type'], 'application/pdf');
  const no = res();
  await handler({}, no, { params: { token: 'nope', name: 'file.pdf' } });
  assert.equal(no.head.s, 404);
});
