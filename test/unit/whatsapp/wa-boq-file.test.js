'use strict';
/**
 * 📐 כתב כמויות עם קובץ בוואטסאפ (29.11.26): הקובץ שנשלח עם הבקשה, או ממש לפניה, מגיע לסוכנים
 * יחד עם השאלה. בלי קובץ — הניתוב הרגיל.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');
const WhatsApp = require('../../../server/integrations/whatsapp');
const { Agents } = require('../../../server/agents');
const { BOQ_REQUEST } = require('../../../server/whatsapp/wa-flows');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});

let seq = 0;
let phoneSeq = 0;
const say = (phone, text, extra = {}) => Bot._internal.handleDirect({ phone, chatId: `${phone}@c.us`, text, id: `boq${++seq}`, ...extra });
const today = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
const PDF = { kind: 'documentMessage', file: { url: 'https://x/cohen-bid.pdf', mime: 'application/pdf', name: 'הצעה כהן.pdf' } };
const ANSWER = { icon: '📐', title: 'כתבי כמויות', text: 'ההצעה של כהן: 146,920 ₪ כולל מע"מ. טעות חשבון אחת בבטון — 1,000 ₪ לטובת הקבלן.', sources: ['🧮 מחשבון'] };

function setup(t) {
  const wa = Fakes.whatsapp(t);
  Fakes.claude(t, () => ({ intent: 'other', ready: true, reply: 'לא הבנתי' }));
  const downloads = [];
  t.mock.method(WhatsApp, 'download', async (url) => { downloads.push(url); return Buffer.from('%PDF-1.4 fake'); });
  const asked = [];
  t.mock.method(Agents, 'ask', async (u, actor, q, opts) => { asked.push({ q, opts }); return { merged: false, agent: ANSWER, failed: [] }; });
  const u = user({ phone: `9725074100${String(++phoneSeq).padStart(2, '0')}`, role: 'employee' });
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), greetedOn: today() });
  return { wa, u, downloads, asked };
}

test('PDF עם הכיתוב "תבדוק את כתב הכמויות" — הסוכנים מקבלים את הקובץ, והתשובה חוזרת', async (t) => {
  const { wa, u, downloads, asked } = setup(t);
  await say(u.phone, 'תבדוק את כתב הכמויות של כהן', PDF);
  assert.deepEqual(downloads, ['https://x/cohen-bid.pdf']);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].q, 'תבדוק את כתב הכמויות של כהן');
  assert.equal(asked[0].opts.channel, 'whatsapp');
  assert.deepEqual(asked[0].opts.attachments.map((a) => [a.filename, a.mime, a.data.toString()]),
    [['הצעה כהן.pdf', 'application/pdf', '%PDF-1.4 fake']]);
  assert.match(wa.texts().join('\n'), /146,920/);
});

test('הקובץ קודם, הבקשה אחריו — גם עובד, והקובץ לא נשלח פעמיים', async (t) => {
  const { wa, u, asked } = setup(t);
  await say(u.phone, '', PDF);
  await say(u.phone, 'תשווה את הצעת המחיר של הקבלן לחוזה');
  assert.match(wa.texts()[0], /מה לעשות איתו/);
  assert.doesNotMatch(wa.texts()[0], /קבלת סחורה/);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].opts.attachments.length, 1);
  await say(u.phone, 'ועכשיו חשבון חלקי');
  assert.equal(asked.length, 1, 'הקובץ נצרך — בלי קובץ השאלה ממשיכה לניתוב הרגיל');
});

test('הקובץ קודם, ואחריו הכפתור "בדיקת כתב כמויות 📐"', async (t) => {
  const { wa, u, asked } = setup(t);
  await say(u.phone, '', PDF);
  assert.deepEqual(wa.buttons(), ['בדיקת כתב כמויות 📐']);
  await say(u.phone, 'בדיקת כתב כמויות 📐', { button: true });
  assert.equal(asked.length, 1);
  assert.equal(asked[0].opts.attachments[0].filename, 'הצעה כהן.pdf');
});

test('בלי קובץ — לא נוגע (הניתוב הרגיל)', async (t) => {
  const { asked, downloads } = setup(t);
  const u = user({ phone: '972507410099', role: 'employee' });
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), greetedOn: today() });
  await say(u.phone, 'מה זה כתב כמויות?');
  assert.equal(downloads.length, 0);
  assert.ok(asked.every((a) => !a.opts.attachments?.length));
});

test('הורדה נכשלה — הודעה קצרה לעובד, בלי פרטים טכניים', async (t) => {
  const { wa, u, asked } = setup(t);
  t.mock.method(WhatsApp, 'download', async () => { throw new Error('הורדת הקובץ נכשלה (410)'); });
  await say(u.phone, 'תבדוק את כתב הכמויות', PDF);
  assert.equal(asked.length, 0);
  assert.match(wa.texts().join('\n'), /שלחו אותו שוב/);
  assert.doesNotMatch(wa.texts().join('\n'), /410/);
});

test('מה נחשב בקשה על כתב כמויות', () => {
  for (const s of ['תבדוק את כתב הכמויות', 'כתבי כמויות', 'הצעת המחיר של הקבלן', 'השוואת הצעות', 'חשבון חלקי מספר 3', 'check this BOQ']) {
    assert.ok(BOQ_REQUEST.test(s), s);
  }
  for (const s of ['תבדוק את החשבונית', 'כמה כמויות ברזל הזמנו', 'הצעת מחיר לספק']) assert.ok(!BOQ_REQUEST.test(s), s);
});
