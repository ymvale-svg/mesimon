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
  D.setSetting('instinct_provider', settings.provider ?? 'meta_ai');
  D.setSetting('instinct_phone', '');
  Instinct._internal.cfg.HOLD_MS = 0;
  t.after(() => { Instinct._internal.reset(); Instinct._internal.cfg.HOLD_MS = 15 * 1000; });
  t.mock.method(console, 'error', () => {});
  Fakes.claude(t, () => ({ intent: 'instinct', request: '', ready: true, reply: '' }));
  return Fakes.whatsapp(t);
}
const toMeta = (wa) => wa.calls.filter((c) => c.body?.chatId === META_CHAT);
const toUser = (wa, u) => wa.calls.filter((c) => c.method !== 'sendReaction' && c.body?.chatId === `${u.phone}@c.us`);

test('ברירת המחדל — אינסטינקט (Meta AI לא נגיש דרך Green API, 13.12.26)', (t) => {
  setup(t);
  D.setSetting('instinct_provider', null);
  assert.equal(Instinct.name(), 'אינסטינקט');
  assert.equal(Instinct.phone(), Instinct.DEFAULT_PHONE);
});

test('instinct_provider = meta_ai — המספר שלו, ובקשה יוצאת אליו', async (t) => {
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

test('Meta AI — הודעה יזומה שה-AI לא שייך: לעובד שביקש לפני 3 ימים (שבוע אחורה), לא למי שביקש לפני 8', async (t) => {
  const wa = setup(t);
  const a = person();
  const b = person();
  const ago = (days) => new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
  for (const [u, days] of [[a, 8], [b, 3]]) {
    D.run("INSERT INTO instinct_requests (user_id, kind, status, text, user_chat_id, created_at, answered_at) VALUES (?, 'request', 'answered', 'בקשה', ?, ?, ?)",
      u.id, `${u.phone}@c.us`, ago(days), ago(days));
  }
  Fakes.claude(t, () => ({ request_id: 0, asks_for_info: false, reason: '' }));
  await fromMeta('הטיסה מחר עדיין רלוונטית?');
  await settle();
  assert.deepEqual(toUser(wa, b).map((c) => c.body.message), ['הטיסה מחר עדיין רלוונטית?']);
  assert.equal(toUser(wa, a).length, 0);
});

// ---------------------------------------------------------------------------
// 🔁 מקצה לקצה דרך התור של Green API (‎receiveOne‎ ← ‎dispatch‎): העובד כותב, הבקשה יוצאת ל-Meta AI, והתשובה
// חוזרת לעובד — גם כש-Meta AI מופיע כצ'אט של בוט (‎…@bot‎), לא כמספר
// ---------------------------------------------------------------------------

const Base = require('../../../server/whatsapp/wa-base');
const WhatsApp = require('../../../server/integrations/whatsapp');

function greenApi(t) {
  const notes = [];
  const sent = [];
  t.mock.method(WhatsApp, 'call', async (ch, method, opts = {}) => {
    if (method === 'receiveNotification') { const n = notes.shift(); return n ? { receiptId: ++seq, body: n } : {}; }
    if (/^send/.test(method)) sent.push({ method, body: opts.body });
    return { idMessage: `out${sent.length}` };
  });
  /** הודעה אחת מהתור, ומחכים (עד 2 שניות) שתצא הודעה חדשה — בלי תלות בעומס של הריצה המלאה */
  const pump = async () => {
    const before = sent.length;
    const r = await Bot._internal.receiveOne(Base.channel(), 0);
    if (r.direct) Bot._internal.dispatch(r.direct);
    for (let i = 0; i < 100 && sent.filter((s) => s.method !== 'sendReaction').length <= before - sent.slice(0, before).filter((s) => s.method === 'sendReaction').length; i++) {
      await new Promise((res) => setTimeout(res, 20));
    }
    await settle();
  };
  return { notes, sent, pump };
}
const incoming = (chat, text) => ({ typeWebhook: 'incomingMessageReceived', timestamp: Math.floor(Date.now() / 1000), idMessage: `g${++seq}`,
  senderData: { chatId: chat, senderName: '' }, messageData: { typeMessage: 'textMessage', textMessageData: { textMessage: text } } });

for (const metaChat of [META_CHAT, '867051314767696@bot']) {
  test(`מקצה לקצה — Meta AI עונה מ-${metaChat}, והתשובה מגיעה לעובד`, async (t) => {
    setup(t);
    D.setSetting('wa_hours', '');
    D.setSetting('wa_shabbat', false);
    Base.setState('authorized');
    const g = greenApi(t);
    const u = person();
    g.notes.push(incoming(`${u.phone}@c.us`, 'אינסטינקט, מה הבירה של צרפת?'));
    await g.pump();
    const out = g.sent.filter((s) => s.body?.chatId === META_CHAT);
    assert.equal(out.length, 1, 'הבקשה יצאה ל-Meta AI');
    assert.match(out[0].body.message, /הבירה של צרפת/);

    g.notes.push(incoming(metaChat, 'הבירה של צרפת היא פריז.'));
    await g.pump();
    const toU = g.sent.filter((s) => s.body?.chatId === `${u.phone}@c.us` && s.method !== 'sendReaction').map((s) => s.body.message);
    assert.deepEqual(toU, ['הבירה של צרפת היא פריז.']);
    assert.equal(D.get('SELECT status FROM instinct_requests WHERE user_id = ?', u.id).status, 'answered');
  });
}

test('instinct_chat_id — הבקשה יוצאת לצ\'אט שבהגדרה (Meta AI כצ\'אט של בוט)', async (t) => {
  const wa = setup(t);
  D.setSetting('instinct_chat_id', '867051314767696@bot');
  t.after(() => D.setSetting('instinct_chat_id', ''));
  const u = person();
  await say(u.phone, 'אינסטינקט, מה השעה בטוקיו?');
  await settle();
  assert.equal(wa.calls.filter((c) => c.body?.chatId === '867051314767696@bot').length, 1);
});

test('@bot כשהספק הוא אינסטינקט — לא מזוהה כעוזר', (t) => {
  setup(t, { provider: 'instinct' });
  assert.equal(Instinct.isAssistantChat('867051314767696@bot'), false);
  assert.equal(Instinct.isAssistantChat(`${Instinct.DEFAULT_PHONE}@c.us`), true);
});

// ---------------------------------------------------------------------------
// 🧹 Meta AI זוכר את השיחה (11.12.26, צילום: "רוצה שנמשיך עם נושא השכר?") — בקשה חדשה מבקשת להתעלם מהקודם
// ---------------------------------------------------------------------------

test('Meta AI — בקשה חדשה יוצאת עם "בקשה חדשה, לא קשורה לשיחה הקודמת"; המשך — עם ההקשר, בלי השורה', async (t) => {
  const wa = setup(t);
  const a = person();
  const b = person();
  await say(a.phone, 'אינסטינקט, תנסח הודעה למנכ"ל על השכר');
  await settle();
  assert.ok(toMeta(wa)[0].body.message.startsWith(Instinct.FRESH));
  await fromMeta('הנה נוסח. רוצה שאשנה משהו?');
  await settle();
  // המשך של אותו עובד — עם ההקשר, בלי "בקשה חדשה"
  await say(a.phone, 'אינסטינקט, תקצר את זה');
  await settle();
  assert.match(toMeta(wa)[1].body.message, /בהמשך לבקשה הקודמת/);
  assert.doesNotMatch(toMeta(wa)[1].body.message, /לא קשורה לשיחה הקודמת/);
  await fromMeta('קיצרתי');
  await settle();
  assert.equal(toUser(wa, a).at(-1).body.message, 'קיצרתי');
  assert.equal(D.get("SELECT status FROM instinct_requests WHERE text LIKE 'בהמשך%'").status, 'answered', 'התשובה שייכת לבקשת ההמשך, לא לקודמת');
  // עובד אחר — בקשה חדשה
  await say(b.phone, 'אינסטינקט, מה מספר הטלפון שלך?');
  await settle();
  assert.ok(toMeta(wa)[2].body.message.startsWith(Instinct.FRESH));
});

test('אינסטינקט — בלי השורה (כמו קודם)', async (t) => {
  setup(t, { provider: 'instinct' });
  const wa = Fakes.whatsapp(t);
  const u = person();
  await say(u.phone, 'אינסטינקט, מתכון לעוגה');
  await settle();
  const out = wa.calls.filter((c) => c.body?.chatId === `${Instinct.DEFAULT_PHONE}@c.us`);
  assert.doesNotMatch(out[0].body.message, /לא קשורה לשיחה הקודמת/);
});

// ---------------------------------------------------------------------------
// 🔒 אבטחה 16.12.26: ספק בלי ציטוט — בקשה של עובד א' פגה, התור משתחרר והבקשה של עובד ב' יוצאת. התשובה המאוחרת
// לבקשה של א' (בלי ציטוט) לא נמסרת אוטומטית ל-ב' — עוברת לסיווג; לא שויכה — נחסמת, והמנהלים מקבלים התראה.
// ---------------------------------------------------------------------------

test('תשובה מאוחרת לבקשה שפגה לא מגיעה לעובד הבא בתור (Meta AI)', async (t) => {
  const wa = setup(t);
  const a = person();
  const b = person();
  await say(a.phone, 'אינסטינקט, מתי הטיסה שלי ליפן?');
  await say(b.phone, 'אינסטינקט, מה השעה בניו יורק?');
  await settle();
  const first = D.get("SELECT id FROM instinct_requests WHERE user_id = ?", a.id).id;
  await Instinct._internal.expire(first);
  await settle();
  assert.equal(toMeta(wa).length, 2, 'הבקשה של ב׳ יצאה');
  const before = toUser(wa, b).length;
  await fromMeta('הטיסה שלך ליפן יוצאת מחר ב-10:00');
  await settle();
  // ‏ב׳ גם מנהל מערכת בבדיקה — מקבל רק את ההתראה למנהלים (🤖 ⚠️), לא את התשובה עצמה
  const got = toUser(wa, b).slice(before).map((c) => c.body?.message ?? '');
  assert.ok(!got.some((m) => /ליפן/.test(m) && !m.startsWith('🤖')), 'התשובה של א׳ לא הגיעה ל-ב׳');
  assert.ok(got.some((m) => m.startsWith('🤖') && /פג זמנה/.test(m)), 'המנהלים קיבלו התראה');
});

test('תשובה מאוחרת שה-AI שייך לבקשה שפגה — לעובד שביקש; התשובה של ב׳ — ל-ב׳', async (t) => {
  const wa = setup(t);
  const a = person();
  const b = person();
  await say(a.phone, 'אינסטינקט, מתי הטיסה שלי ליפן?');
  await say(b.phone, 'אינסטינקט, מה השעה בניו יורק?');
  await settle();
  const first = D.get("SELECT id FROM instinct_requests WHERE user_id = ?", a.id).id;
  const second = D.get("SELECT id FROM instinct_requests WHERE user_id = ?", b.id).id;
  await Instinct._internal.expire(first);
  await settle();
  Fakes.claude(t, (opts) => {
    const msg = String(opts.content?.[0]?.text ?? '').split('ההודעה מהעוזר')[1] ?? '';
    if (/ליפן/.test(msg)) return { request_id: first, asks_for_info: false, reason: 'הטיסה' };
    if (/ניו יורק/.test(msg)) return { request_id: second, asks_for_info: false, reason: 'השעה' };
    return { intent: 'instinct', request: '', ready: true, reply: '' };
  });
  await fromMeta('הטיסה שלך ליפן יוצאת מחר ב-10:00');
  await settle();
  await fromMeta('בניו יורק עכשיו 17:00');
  await settle();
  const msgs = (u) => toUser(wa, u).map((c) => c.body?.message ?? '');
  assert.ok(msgs(a).some((m) => /ליפן/.test(m)), 'א׳ קיבל את התשובה שלו');
  assert.ok(!msgs(b).some((m) => /ליפן/.test(m)), 'ב׳ לא קיבל את התשובה של א׳');
  assert.ok(msgs(b).some((m) => /ניו יורק עכשיו/.test(m)), 'ב׳ קיבל את התשובה שלו');
  assert.ok(!msgs(a).some((m) => /ניו יורק עכשיו/.test(m)));
});
