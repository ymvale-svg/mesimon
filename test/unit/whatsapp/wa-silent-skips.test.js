'use strict';
/**
 * 🔇 הודעות שהבוט לא ענה עליהן בכלל (סקירה 6.12.26):
 *   • אחרי ניתוק — הודעות ישנות לא מבוצעות (נכון), אבל העובד לא קיבל שום סימן. עכשיו: הודעה אחת לעובד,
 *     "היה ניתוק קצר, וההודעות ששלחת מ-<שעה> לא טופלו — אם עדיין צריך, כתבו שוב". לא אחת לכל הודעה.
 *   • סרטון — הבוט לא יודע לקרוא: תשובה קצרה אחת, גם לרצף של כמה סרטונים, והתשובה נרשמת ביומן.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Base = require('../../../server/whatsapp/wa-base');
const Bot = require('../../../server/whatsapp/wa-bot');
const WhatsApp = require('../../../server/integrations/whatsapp');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});
D.setSetting('wa_hours', '');
D.setSetting('wa_shabbat', false);

let seq = 0;
function worker() {
  seq += 1;
  const u = user({ role: 'employee', full_name: `עובד שקט${seq}`, phone: `97250733${String(1000 + seq)}`, status: 'active' });
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), greetedOn: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }) });
  return u;
}

/** התור של Green API: כל קריאה ל-‎receiveNotification‎ מחזירה את ההודעה הבאה; השאר נרשם */
function queue(t, notes) {
  const sent = [];
  let i = 0;
  t.mock.method(WhatsApp, 'call', async (ch, method, opts = {}) => {
    if (method === 'receiveNotification') { const n = notes[i++]; return n ? { receiptId: 100 + i, body: n } : {}; }
    if (/^send/.test(method)) sent.push({ method, body: opts.body });
    return { idMessage: `m${sent.length}` };
  });
  return sent;
}
const textMsg = (u, text, ts) => ({ typeWebhook: 'incomingMessageReceived', timestamp: ts, idMessage: `in${++seq}`,
  senderData: { chatId: `${u.phone}@c.us`, senderName: u.full_name }, messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: text } } });
const flush = () => new Promise((r) => setTimeout(r, 20));

test('אחרי ניתוק: 4 הודעות ישנות — לא מבוצעות, והעובד מקבל הודעה אחת עם השעה של הראשונה', async (t) => {
  Base.setState('authorized');
  const u = worker();
  const old = Math.floor(Date.now() / 1000) - 3 * 3600;
  const sent = queue(t, [0, 1, 2, 3].map((k) => textMsg(u, `בקשה ${k}`, old + k * 60)));
  for (let k = 0; k < 4; k++) {
    const r = await Bot._internal.receiveOne(Base.channel(), 0);
    assert.equal(r.direct, null, 'הודעה ישנה לא מבוצעת');
  }
  await flush();
  const notes = sent.filter((s) => s.body?.chatId === `${u.phone}@c.us`).map((s) => s.body.message ?? '');
  assert.equal(notes.length, 1, `הודעה אחת בלבד: ${JSON.stringify(notes)}`);
  assert.match(notes[0], /היה ניתוק קצר/);
  const hhmm = new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(old * 1000));
  assert.match(notes[0], new RegExp(hhmm));
  assert.match(notes[0], /כתבו שוב/);
});

test('אחרי ניתוק: מחוץ לשעות הפעילות — ההודעה לתור, לא עכשיו', async (t) => {
  Base.setState('authorized');
  const u = worker();
  D.setSetting('wa_hours', '00:00-00:01');
  t.after(() => D.setSetting('wa_hours', ''));
  const sent = queue(t, [textMsg(u, 'בקשה', Math.floor(Date.now() / 1000) - 3600)]);
  await Bot._internal.receiveOne(Base.channel(), 0);
  await flush();
  assert.equal(sent.filter((s) => s.body?.chatId === `${u.phone}@c.us`).length, 0);
  assert.ok(D.get("SELECT 1 AS x FROM wa_outbox WHERE user_id = ? AND text LIKE '%היה ניתוק קצר%'", u.id));
});

test('סרטון — תשובה אחת ("לא יכול לפתוח סרטון"), גם לשני סרטונים ברצף, והתשובה ביומן', async (t) => {
  const wa = Fakes.whatsapp(t);
  const u = worker();
  for (let k = 0; k < 2; k++) await Bot._internal.handleDirect({ phone: u.phone, chatId: `${u.phone}@c.us`, text: '', kind: 'videoMessage', id: `v${++seq}` });
  const replies = wa.texts().filter((x) => /סרטון/.test(x));
  assert.equal(replies.length, 1, JSON.stringify(wa.texts()));
  const row = D.get("SELECT reply FROM wa_log WHERE user_id = ? AND result = 'לא טקסט' ORDER BY id LIMIT 1", u.id);
  assert.match(row.reply, /סרטון/);
});
