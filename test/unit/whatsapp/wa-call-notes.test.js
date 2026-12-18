'use strict';
/** 📞 התראת "שיחה נכנסת" (‎incomingCall‎) — המספר של המתקשר לשיחה שהגיעה עם מזהה ‎…@lid‎ (באג 17.12.26) */
require('../../setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('../../helpers/db');
const WhatsApp = require('../../../server/integrations/whatsapp');
const Base = require('../../../server/whatsapp/wa-base');
const Bot = require('../../../server/whatsapp/wa-bot');

test('callerOf — לפי מזהה השיחה; התראה מאוחרת מגיעה בזמן ההמתנה; כל התראה פעם אחת', async () => {
  Base.noteIncomingCall({ id: 'A', from: '972501111111@c.us', status: 'offer' });
  Base.noteIncomingCall({ id: 'B', from: '972502222222@c.us', status: 'pickUp' }); // לא ‎offer‎ — לא נרשם
  assert.equal(await Base.callerOf('A', { waitMs: 0 }), '972501111111');
  assert.equal(await Base.callerOf('A', { waitMs: 0 }), null);
  setTimeout(() => Base.noteIncomingCall({ id: 'C', from: '972503333333@c.us', status: 'offer' }), 50);
  assert.equal(await Base.callerOf('X', { waitMs: 1000, step: 10 }), '972503333333');
  Base.noteIncomingCall({ id: 'D', from: '123@lid', status: 'offer' }); // בלי מספר — לא עוזר
  assert.equal(await Base.callerOf('D', { waitMs: 0 }), null);
});

test('ensureCallNotes — כבויות: מדליק רק את incomingCallWebhook; דלוקות: לא נוגע', async (t) => {
  boot();
  Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
  let on = 'no'; const calls = [];
  t.mock.method(WhatsApp, 'call', async (ch, method, opts) => {
    calls.push({ method, body: opts?.body });
    if (method === 'getSettings') return { incomingCallWebhook: on };
    if (method === 'setSettings') { on = opts.body.incomingCallWebhook; return { saveSettings: true }; }
    return {};
  });
  assert.equal(await Base.ensureCallNotes(), 'turned-on');
  assert.deepEqual(calls.find((c) => c.method === 'setSettings').body, { incomingCallWebhook: 'yes' });
  assert.equal(await Base.ensureCallNotes(), 'on');
  assert.equal(calls.filter((c) => c.method === 'setSettings').length, 1);
});

test('🔒 callerOf — התראה ישנה של שיחה אחרת לא מזהה מתקשר חדש (התחזות לעובד בשיחה עם LID)', async () => {
  // עובד התקשר, והשיחה שלו זוהתה ישירות (‎@c.us‎) — ההתראה שלו "נוצלה"
  Base.noteIncomingCall({ id: 'E', from: '972504444444@c.us', status: 'offer' });
  Base.consumeCallNote('972504444444');
  assert.equal(await Base.callerOf('Y', { waitMs: 0 }), null);
  // התראה שהגיעה הרבה לפני השיחה (שיחה אחרת) — לא נלקחת כשאין התאמה במזהה
  Base.noteIncomingCall({ id: 'F', from: '972505555555@c.us', status: 'offer', at: Date.now() - 60 * 1000 });
  assert.equal(await Base.callerOf('Z', { waitMs: 0 }), null);
  // במזהה — כן
  assert.equal(await Base.callerOf('F', { waitMs: 0 }), '972505555555');
  // שתי התראות טריות בלי התאמה במזהה — לא ברור מי — לא מנחשים
  Base.noteIncomingCall({ id: 'G', from: '972506666666@c.us', status: 'offer' });
  Base.noteIncomingCall({ id: 'H', from: '972507777777@c.us', status: 'offer' });
  assert.equal(await Base.callerOf('W', { waitMs: 0 }), null);
  assert.equal(await Base.callerOf('G', { waitMs: 0 }), '972506666666');
  assert.equal(await Base.callerOf('H', { waitMs: 0 }), '972507777777');
});
