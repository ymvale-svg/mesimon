'use strict';
/** 📞 השמע של שיחה (‎voice-audio.js‎): זיהוי תחילת וסוף משפט, המרות קצב, WAV. */
const test = require('node:test');
const assert = require('node:assert/strict');
const A = require('../../../server/whatsapp/voice-audio');

const FRAME = 960;
const tone = (amp) => { const b = Buffer.alloc(FRAME * 2); for (let i = 0; i < FRAME; i++) b.writeInt16LE(Math.round(amp * Math.sin(2 * Math.PI * 300 * i / 48000)), i * 2); return b; };
const quiet = () => tone(50);
const feed = (ep, f, ms) => { for (let i = 0; i < ms / 20; i++) ep.feed(f()); };

test('משפט: דיבור ואז 650ms שקט ← משפט אחד, עם מה שלפני ההתחלה', () => {
  const got = []; let started = 0;
  const ep = new A.Endpointer({ onUtterance: (p) => got.push(p), onSpeech: () => started++ });
  feed(ep, quiet, 1000);
  feed(ep, () => tone(5000), 1000);
  assert.equal(started, 1);
  assert.equal(got.length, 0, 'עוד מדבר');
  feed(ep, quiet, 900);
  assert.equal(got.length, 1);
  const ms = got[0].length / 2 / 48;
  assert.ok(ms >= 1000 + 650 && ms <= 1000 + 650 + 400, `אורך המשפט ${ms}ms`);
});

test('שיעול קצר — לא משפט', () => {
  const got = [];
  const ep = new A.Endpointer({ onUtterance: (p) => got.push(p) });
  feed(ep, quiet, 500);
  feed(ep, () => tone(5000), 200);
  feed(ep, quiet, 1000);
  assert.equal(got.length, 0);
});

test('רעש רקע קבוע — הסף עולה, ורעש לבד אינו דיבור', () => {
  const got = [];
  const ep = new A.Endpointer({ onUtterance: (p) => got.push(p), minLevel: 300 });
  feed(ep, () => tone(250), 3000);
  assert.equal(got.length, 0);
  assert.ok(ep.threshold > 300);
});

test('דיבור רצוף ארוך — נחתך ב-maxMs', () => {
  const got = [];
  const ep = new A.Endpointer({ onUtterance: (p) => got.push(p), maxMs: 2000 });
  feed(ep, () => tone(5000), 4500);
  assert.equal(got.length, 2);
});

test('המרות: ×2 ו-÷3 שומרים על האורך הנכון; WAV עם כותרת תקינה', () => {
  const pcm = Buffer.alloc(480 * 2);
  assert.equal(A.up2(pcm).length, 960 * 2);
  assert.equal(A.down3(Buffer.alloc(960 * 2)).length, 320 * 2);
  const w = A.wav(Buffer.alloc(100), 16000);
  assert.equal(w.toString('ascii', 0, 4), 'RIFF');
  assert.equal(w.readUInt32LE(24), 16000);
  assert.equal(w.length, 144);
});

test('🎚 קטיעה רק בדיבור קרוב ורציף: קול רחוק ברקע או "אהה" קצר — לא קוטעים את הבוט (17.12.26)', () => {
  let started = 0;
  const ep = new A.Endpointer({ onUtterance: () => {}, onSpeech: () => started++ });
  feed(ep, quiet, 1000);
  feed(ep, () => tone(1100), 1500);     // מישהו מדבר מאחור — מעל הסף, אבל לא קרוב
  assert.equal(started, 0, 'קול רחוק');
  feed(ep, quiet, 1000);
  feed(ep, () => tone(5000), 300);      // "אהה"
  assert.equal(started, 0, 'קצר מדי');
  feed(ep, quiet, 1000);
  feed(ep, () => tone(5000), 700);      // העובד מדבר לטלפון
  assert.equal(started, 1);
});
