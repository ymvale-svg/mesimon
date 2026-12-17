'use strict';
/** ⚡ הקראה בזרם (‎Tts.speakStream‎): הבייטים עוברים כמו שהם מגיעים, עם הקול של השיחה. בלי רשת — ‎fetch‎ מזויף. */
const test = require('node:test');
const assert = require('node:assert/strict');
const Tts = require('../../../server/integrations/tts');

test('speakStream — זרם MP3 מ-OpenAI, עם המהירות והקול שהעובד ביקש', async (t) => {
  process.env.OPENAI_API_KEY = 'sk-test';
  t.after(() => { delete process.env.OPENAI_API_KEY; });
  let sent = null;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent = JSON.parse(init.body);
    return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2])); c.enqueue(new Uint8Array([3])); c.close(); } }), { status: 200 });
  });
  const a = await Tts.speakStream('שלום', { speed: 1.3, gender: 'female' });
  assert.equal(a.mime, 'audio/mpeg');
  const chunks = [];
  for await (const c of a.stream) chunks.push(...c);
  assert.deepEqual(chunks, [1, 2, 3]);
  assert.equal(sent.speed, 1.3);
  assert.equal(sent.voice, 'coral');
  assert.equal(sent.response_format, 'mp3');
});

test('speakStream — בלי מפתח / בלי טקסט / שגיאה מהשירות: זורק (הדפדפן מקריא במקום)', async (t) => {
  await assert.rejects(Tts.speakStream('שלום'), /OPENAI_API_KEY/);
  process.env.OPENAI_API_KEY = 'sk-test';
  t.after(() => { delete process.env.OPENAI_API_KEY; });
  await assert.rejects(Tts.speakStream('  '), /אין מה להקריא/);
  t.mock.method(globalThis, 'fetch', async () => new Response('nope', { status: 500 }));
  await assert.rejects(Tts.speakStream('שלום'), /500/);
});
