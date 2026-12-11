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
