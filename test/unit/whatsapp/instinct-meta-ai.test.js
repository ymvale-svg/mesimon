'use strict';
/**
 * 🤖 העוזר הכללי דרך Meta AI (11.12.26 — אינסטינקט יוצא מוואטסאפ): Meta AI לא עונה בבועת ציטוט, ולכן בקשה אחת
 * בכל פעם — הבאה בתור יוצאת רק כשהקודמת נענתה, פג זמנה או נכשלה. כך כל תשובה מגיעה לעובד שביקש.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');
const Instinct = require('../../../server/whatsapp/instinct');
const WaActions = require('../../../server/whatsapp/wa-actions');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});

const META = '13135550002';
const META_CHAT = `${META}@c.us`;
let seq = 0;
const say = (phone, text) => Bot._internal.handleDirect({ phone, chatId: `${phone}@c.us`, text, id: `m${++seq}` });
const fromMeta = (text) => Instinct.receive({ phone: META, chatId: META_CHAT, text, id: `meta${++seq}`, replyTo: { id: '', button: false } });
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };

let phoneSeq = 0;
function person() {
  const u = user({ full_name: `מטא ${++phoneSeq}`, role: 'admin', phone: `9725072${String(phoneSeq).padStart(5, '0')}` });
  D.setSetting('instinct_users', [...WaActions.instinctPilot(), u.id]);
  return u;
}

function setup(t, settings = {}) {
  Instinct._internal.reset();
  D.run('DELETE FROM instinct_requests');
  D.setSetting('instinct_provider', settings.provider ?? null);
  D.setSetting('instinct_phone', '');
  Instinct._internal.cfg.HOLD_MS = 0;
  t.after(() => { Instinct._internal.reset(); Instinct._internal.cfg.HOLD_MS = 15 * 1000; });
  t.mock.method(console, 'error', () => {});
  Fakes.claude(t, () => ({ intent: 'instinct', request: '', ready: true, reply: '' }));
  return Fakes.whatsapp(t);
}
const toMeta = (wa) => wa.calls.filter((c) => c.body?.chatId === META_CHAT);
const toUser = (wa, u) => wa.calls.filter((c) => c.method !== 'sendReaction' && c.body?.chatId === `${u.phone}@c.us`);

test('ברירת המחדל — Meta AI: המספר שלו, ובקשה יוצאת אליו', async (t) => {
  const wa = setup(t);
  assert.equal(Instinct.phone(), META);
  assert.equal(Instinct.name(), 'Meta AI');
  assert.equal(Instinct.isInstinct(META), true);
  const u = person();
  await say(u.phone, 'אינסטינקט, תחפש לי מתכון לעוגת גבינה');
  await settle();
  assert.equal(toMeta(wa).length, 1);
  assert.match(toMeta(wa)[0].body.message, /מתכון לעוגת גבינה/);
});

test('instinct_provider = instinct — חוזרים לאינסטינקט (המספר הישן)', (t) => {
  setup(t, { provider: 'instinct' });
  assert.equal(Instinct.phone(), Instinct.DEFAULT_PHONE);
  assert.equal(Instinct.name(), 'אינסטינקט');
});

test('שני עובדים במקביל — השני מחכה בתור, וכל תשובה (בלי ציטוט) מגיעה למי שביקש', async (t) => {
  const wa = setup(t);
  const a = person();
  const b = person();
  await say(a.phone, 'אינסטינקט, מה הקישור הזה עושה? https://example.com');
  await say(b.phone, 'אינסטינקט, תמיר 5 מייל לקילומטרים');
  await settle();
  assert.equal(toMeta(wa).length, 1, 'רק הבקשה הראשונה יצאה');
  assert.equal(D.get("SELECT status FROM instinct_requests WHERE user_id = ?", b.id).status, 'queued');

  await fromMeta('זה אתר דוגמה');
  await settle();
  assert.deepEqual(toUser(wa, a).map((c) => c.body.message), ['זה אתר דוגמה']);
  assert.equal(toMeta(wa).length, 2, 'אחרי התשובה — הבקשה של השני יוצאת');
  assert.match(toMeta(wa)[1].body.message, /5 מייל/);

  await fromMeta('5 מייל = 8.05 ק"מ');
  await settle();
  assert.deepEqual(toUser(wa, b).map((c) => c.body.message), ['5 מייל = 8.05 ק"מ']);
  assert.deepEqual(toUser(wa, a).map((c) => c.body.message), ['זה אתר דוגמה'], 'הראשון לא קיבל את התשובה של השני');
});

test('בקשה שפג זמנה משחררת את התור', async (t) => {
  const wa = setup(t);
  const a = person();
  const b = person();
  await say(a.phone, 'אינסטינקט, תעצב לי תמונה');
  await say(b.phone, 'אינסטינקט, מה השעה בניו יורק?');
  await settle();
  assert.equal(toMeta(wa).length, 1);
  const first = D.get("SELECT id FROM instinct_requests WHERE user_id = ?", a.id).id;
  await Instinct._internal.expire(first);
  await settle();
  assert.equal(toMeta(wa).length, 2, 'הבקשה הבאה יצאה');
  assert.match(toMeta(wa)[1].body.message, /ניו יורק/);
});

test('אינסטינקט (עונה בציטוט) — בלי תור: שתי בקשות יוצאות מיד', async (t) => {
  const wa = setup(t, { provider: 'instinct' });
  const a = person();
  const b = person();
  await say(a.phone, 'אינסטינקט, מתכון לעוגה');
  await say(b.phone, 'אינסטינקט, תמיר 5 מייל לקילומטרים');
  await settle();
  assert.equal(wa.calls.filter((c) => c.body?.chatId === `${Instinct.DEFAULT_PHONE}@c.us`).length, 2);
});

// ---------------------------------------------------------------------------
// 🤝 Meta AI — ספק שסומכים עליו (ישראל 11.12.26): בלי ניקוי פרטים, בלי חסימת קבצים, בלי חסימת הודעות יזומות
// ---------------------------------------------------------------------------

test('Meta AI — הטקסט יוצא כמו שהוא, עם טלפון ומייל', async (t) => {
  const wa = setup(t);
  const u = person();
  await say(u.phone, 'אינסטינקט, תנסח הודעה לדני 054-1234567 dan@x.co.il');
  await settle();
  assert.match(toMeta(wa)[0].body.message, /054-1234567/);
  assert.match(toMeta(wa)[0].body.message, /dan@x\.co\.il/);
});

test('Meta AI — קובץ יוצא בלי בדיקת פרטים מזהים', async (t) => {
  const wa = setup(t);
  const Speech = require('../../../server/integrations/speech');
  t.mock.method(Speech, 'download', async () => ({ buf: Buffer.alloc(20000, 1), mime: 'image/jpeg' }));
  const u = person();
  Instinct.request(u, 'תעצב לי את התמונה', { file: { url: 'https://x/id.jpg', mime: 'image/jpeg', name: 'id.jpg' } });
  await settle();
  const out = toMeta(wa);
  assert.equal(out.length, 1);
  assert.equal(out[0].method, 'sendFileByUrl');
});

test('Meta AI — הודעה יזומה: לעובד של הבקשה שה-AI זיהה, גם כשהוא לא האחרון', async (t) => {
  const wa = setup(t);
  const a = person();
  const b = person();
  for (const [u, text] of [[a, 'טיסה לאילת'], [b, 'מתכון לעוגה']]) {
    D.run("INSERT INTO instinct_requests (user_id, kind, status, text, user_chat_id, created_at, answered_at) VALUES (?, 'request', 'answered', ?, ?, ?, ?)",
      u.id, text, `${u.phone}@c.us`, D.nowIso(), D.nowIso());
  }
  const flight = D.get('SELECT id FROM instinct_requests WHERE user_id = ?', a.id).id;
  Fakes.claude(t, () => ({ request_id: flight, asks_for_info: true, reason: 'על הטיסה' }));
  await fromMeta('הטיסה יוצאת מחר בבוקר — לשריין?');
  await settle();
  assert.deepEqual(toUser(wa, a).map((c) => c.body.message), ['הטיסה יוצאת מחר בבוקר — לשריין?'], 'לא נחסם גם כשסווג כ"מבקש מידע"');
  assert.equal(toUser(wa, b).length, 0);
});

test('Meta AI — הודעה יזומה שה-AI לא שייך: לעובד האחרון שביקש, בלי התראה למנהלים', async (t) => {
  const wa = setup(t);
  const a = person();
  const b = person();
  for (const u of [a, b]) {
    D.run("INSERT INTO instinct_requests (user_id, kind, status, text, user_chat_id, created_at, answered_at) VALUES (?, 'request', 'answered', 'בקשה', ?, ?, ?)",
      u.id, `${u.phone}@c.us`, D.nowIso(), D.nowIso());
  }
  Fakes.claude(t, () => ({ request_id: 0, asks_for_info: false, reason: '' }));
  await fromMeta('עוד משהו?');
  await settle();
  assert.deepEqual(toUser(wa, b).map((c) => c.body.message), ['עוד משהו?']);
  assert.equal(toUser(wa, a).length, 0, 'בלי התראה');
});
