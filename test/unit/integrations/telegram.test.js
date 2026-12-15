'use strict';
/**
 * ✈️ טלגרם — חשבון המשתמש של הבוט (‎server/integrations/telegram.js‎), מול ספרייה מזויפת (בלי רשת):
 * התחברות בשלבים (קוד, סיסמה), שמירת מפתח ההתחברות מוצפן, שליחה, והאזנה — עם המתנה לסוף העריכות של תשובה שנכתבת בהדרגה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const Telegram = require('../../../server/integrations/telegram');

boot();

/** ספרייה מזויפת: לקוח שמקליט מה נשלח, ומאפשר לירות אירועים (‎fire‎) */
function fakeLib({ needPassword = false, authorized = true } = {}) {
  const state = { sent: [], files: [], handlers: [], started: null, clients: [] };
  class StringSession { constructor(s) { this.s = s; } save() { return this.s || 'SESSION-STRING'; } }
  class NewMessage { constructor(o) { this.kind = 'new'; this.o = o; } }
  class EditedMessage { constructor(o) { this.kind = 'edit'; this.o = o; } }
  class CustomFile { constructor(name, size, p, buffer) { Object.assign(this, { name, size, buffer }); } }
  class TelegramClient {
    constructor(session) { this.session = session; state.clients.push(this); }
    setLogLevel() {}
    async connect() {}
    async disconnect() { this.disconnected = true; }
    async checkAuthorization() { return authorized; }
    // כמו הספרייה: קוד שגוי ← ‎onError‎; ‎false‎ — שואלים שוב, ‎true‎ — עוצרים. קוד שפג — שגיאה
    async start(p) {
      state.started = p;
      for (;;) {
        const code = await p.phoneCode(true);
        if (code === '12345') break;
        if (code === '00000') throw Object.assign(new Error('PHONE_CODE_EXPIRED'), { errorMessage: 'PHONE_CODE_EXPIRED' });
        if (await p.onError(Object.assign(new Error('PHONE_CODE_INVALID'), { errorMessage: 'PHONE_CODE_INVALID' }))) throw new Error('AUTH_USER_CANCEL');
      }
      if (needPassword) {
        for (;;) {
          if ((await p.password()) === 'pw') break;
          if (await p.onError(Object.assign(new Error('PASSWORD_HASH_INVALID'), { errorMessage: 'PASSWORD_HASH_INVALID' }))) throw new Error('AUTH_USER_CANCEL');
        }
      }
    }
    async sendMessage(peer, o) { state.sent.push({ peer, ...o }); return { id: 100 + state.sent.length }; }
    async sendFile(peer, o) { state.files.push({ peer, ...o }); return { id: 200 + state.files.length }; }
    async getEntity() { return { id: 777 }; }
    addEventHandler(fn, ev) { state.handlers.push({ fn, kind: ev.kind, client: this }); }
    removeEventHandler(fn) { state.handlers = state.handlers.filter((h) => h.fn !== fn); }
    async downloadMedia() { return Buffer.from('IMG'); }
  }
  const fire = (kind, message) => { for (const h of state.handlers.filter((x) => x.kind === kind)) h.fn({ message }); };
  return { lib: { TelegramClient, StringSession, NewMessage, EditedMessage, CustomFile }, state, fire };
}

function setup(t, opts) {
  Telegram._internal.reset();
  const fake = fakeLib(opts);
  Telegram._internal.setLib(fake.lib);
  process.env.TELEGRAM_API_ID = '123';
  process.env.TELEGRAM_API_HASH = 'abc';
  D.setSetting(Telegram.SESSION_KEY, '');
  t.after(() => {
    Telegram._internal.reset();
    delete process.env.TELEGRAM_API_ID;
    delete process.env.TELEGRAM_API_HASH;
    Telegram._internal.cfg.SETTLE_MS = 4000;
  });
  return fake;
}
const tick = () => new Promise((r) => setTimeout(r, 5));
const msg = (id, text, extra = {}) => ({ id, message: text, senderId: 777, out: false, replyTo: null, media: null, ...extra });

test('בלי מפתחות — לא זמין, ולא מנסה להתחבר', async (t) => {
  setup(t);
  delete process.env.TELEGRAM_API_ID;
  assert.equal(Telegram.available(), false);
  assert.equal(await Telegram.connect(), null);
  await assert.rejects(Telegram.beginLogin('+972501234567'), /לא מוגדר/);
});

test('התחברות: מספר ← "נשלח קוד" ← קוד ← מחובר, ומפתח ההתחברות נשמר מוצפן', async (t) => {
  const fake = setup(t);
  const r = await Telegram.beginLogin('+972501234567');
  assert.deepEqual(r, { step: 'code', viaApp: true });
  assert.equal(fake.state.started.phoneNumber, '+972501234567');
  assert.equal(Telegram.loginStep(), 'code');
  assert.deepEqual(await Telegram.submitCode('12 345'), { step: 'done' }, 'רווחים בקוד לא מפריעים');
  const stored = D.getSetting(Telegram.SESSION_KEY, '');
  assert.ok(stored && !stored.includes('SESSION-STRING'), 'נשמר מוצפן');
  assert.equal(Telegram.configured(), true);
  assert.equal(Telegram.status().connected, true);
});

test('התחברות עם אימות דו-שלבי — קוד ← "סיסמה" ← מחובר', async (t) => {
  setup(t, { needPassword: true });
  await Telegram.beginLogin('+972501234567');
  assert.deepEqual(await Telegram.submitCode('12345'), { step: 'password' });
  assert.deepEqual(await Telegram.submitPassword('pw'), { step: 'done' });
  assert.equal(Telegram.configured(), true);
});

test('קוד שגוי — "שגוי, נסו שוב" (טלגרם שואל שוב), והקוד הנכון מחבר', async (t) => {
  setup(t);
  await Telegram.beginLogin('+972501234567');
  assert.deepEqual(await Telegram.submitCode('99999'), { step: 'code', invalid: true });
  assert.deepEqual(await Telegram.submitCode('12345'), { step: 'done' });
  assert.equal(Telegram.configured(), true);
});

test('קוד שפג — שגיאה, וההתחברות נסגרת', async (t) => {
  setup(t);
  await Telegram.beginLogin('+972501234567');
  await assert.rejects(Telegram.submitCode('00000'), /PHONE_CODE_EXPIRED/);
  assert.equal(Telegram.loginStep(), null);
  await assert.rejects(Telegram.submitCode('12345'), /אין קוד שמחכה/);
});

test('סיסמה שגויה — שואלים שוב', async (t) => {
  setup(t, { needPassword: true });
  await Telegram.beginLogin('+972501234567');
  await Telegram.submitCode('12345');
  assert.deepEqual(await Telegram.submitPassword('x'), { step: 'password', invalid: true });
  assert.deepEqual(await Telegram.submitPassword('pw'), { step: 'done' });
});

test('ביטול התחברות באמצע — אין התחברות פעילה, ולא נשמר כלום', async (t) => {
  setup(t, { needPassword: true });
  await Telegram.beginLogin('+972501234567');
  await Telegram.submitCode('12345');
  await Telegram.cancelLogin();
  assert.equal(Telegram.loginStep(), null);
  assert.equal(Telegram.configured(), false);
});

test('שליחה — טקסט עם ציטוט, וקובץ מתוך הזיכרון; מחזיר את מזהה ההודעה', async (t) => {
  const fake = setup(t);
  await Telegram.beginLogin('+972501234567');
  await Telegram.submitCode('12345');
  assert.equal(await Telegram.sendText('@instinct', 'שלום', { replyTo: '55' }), '101');
  assert.deepEqual(fake.state.sent[0], { peer: '@instinct', message: 'שלום', replyTo: 55 });
  assert.equal(await Telegram.sendFile('@instinct', { buf: Buffer.from('PDF'), name: 'a.pdf', caption: 'תתקן' }), '201');
  const f = fake.state.files[0];
  assert.equal(f.file.name, 'a.pdf');
  assert.equal(f.caption, 'תתקן');
  assert.equal(f.forceDocument, true);
});

test('האזנה — רק מהשולח, ותשובה שנכתבת בהדרגה עוברת פעם אחת, בגרסה האחרונה', async (t) => {
  const fake = setup(t);
  Telegram._internal.cfg.SETTLE_MS = 30;
  await Telegram.beginLogin('+972501234567');
  await Telegram.submitCode('12345');
  const got = [];
  Telegram.listen('@instinct', async (m) => got.push(m));
  await tick();
  fake.fire('new', msg(9, 'מקליד…', { replyTo: { replyToMsgId: 101 } }));
  fake.fire('edit', msg(9, 'פריז היא', { replyTo: { replyToMsgId: 101 } }));
  fake.fire('edit', msg(9, 'פריז היא הבירה של צרפת.', { replyTo: { replyToMsgId: 101 } }));
  fake.fire('new', msg(10, 'לא ממנו', { senderId: 555 }));
  fake.fire('new', msg(11, 'שלנו', { out: true }));
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(got.length, 1);
  assert.deepEqual(got[0], { id: '9', text: 'פריז היא הבירה של צרפת.', replyTo: { id: '101', button: false }, file: null });
  // עריכה מאוחרת של הודעה שכבר עברה — לא נשלחת שוב
  fake.fire('edit', msg(9, 'פריז.'));
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(got.length, 1);
});

test('האזנה — תמונה מטלגרם יורדת ומגיעה עם התוכן', async (t) => {
  const fake = setup(t);
  Telegram._internal.cfg.SETTLE_MS = 0;
  await Telegram.beginLogin('+972501234567');
  await Telegram.submitCode('12345');
  const got = [];
  Telegram.listen('@instinct', async (m) => got.push(m));
  await tick();
  fake.fire('new', msg(12, 'הנה', { media: {}, photo: {} }));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(got[0].file.name, 'photo-12.jpg');
  assert.equal(got[0].file.mime, 'image/jpeg');
  assert.equal(got[0].file.buf.toString(), 'IMG');
});

test('🔒 האזנה שבוטלה (היעד הוחלף) — הודעות מהיעד הקודם לא עוברות יותר', async (t) => {
  const fake = setup(t);
  Telegram._internal.cfg.SETTLE_MS = 0;
  await Telegram.beginLogin('+972501234567');
  await Telegram.submitCode('12345');
  const got = [];
  const unlisten = Telegram.listen('@old', async (m) => got.push(m));
  await tick();
  unlisten();
  fake.fire('new', msg(20, 'מהיעד הקודם'));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(got.length, 0);
  assert.equal(fake.state.handlers.length, 0, 'ה-handlers הוסרו מהחיבור');
});

test('🔒 התחברות מחדש — החיבור הקודם מנותק, והודעה עוברת פעם אחת', async (t) => {
  const fake = setup(t);
  Telegram._internal.cfg.SETTLE_MS = 0;
  await Telegram.beginLogin('+972501234567');
  await Telegram.submitCode('12345');
  const got = [];
  Telegram.listen('@instinct', async (m) => got.push(m));
  await tick();
  const first = fake.state.clients.at(-1);
  await Telegram.beginLogin('+972501234567');
  await Telegram.submitCode('12345');
  await tick();
  assert.equal(first.disconnected, true);
  fake.fire('new', msg(21, 'פעם אחת'));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(got.length, 1);
});
