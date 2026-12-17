'use strict';
/**
 * 📞 הקו (‎wa-call-line.js‎): שיחת וואטסאפ נכנסת לבוט — מענה, ברכה, משפט ← תמלול ← הבוט ← הקראה, דחייה, ניתוק.
 * Green API, ההקראה והתמלול מזויפים; הבוט עצמו — אמיתי.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user: rawUser, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');
const Line = require('../../../server/whatsapp/wa-call-line');
const Base = require('../../../server/whatsapp/wa-base');
const Rt = require('../../../server/whatsapp/voice-line-rt');
const WaCalls = require('../../../server/integrations/wa-calls');
const Tts = require('../../../server/integrations/tts');
const Speech = require('../../../server/integrations/speech');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});
D.setSetting('voice_call_users', '*');
const user = (o = {}) => rawUser({ full_name: 'דני כהן', role: 'employee', ...o });
const tick = () => new Promise((r) => setTimeout(r, 5));
const waitFor = async (fn, ms = 2000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await tick(); } };

const FRAME = 960;
const tone = (amp) => { const b = Buffer.alloc(FRAME * 2); for (let i = 0; i < FRAME; i++) b.writeInt16LE(Math.round(amp * Math.sin(2 * Math.PI * 300 * i / 48000)), i * 2); return b; };

/** Green API מזויף: מה שנעשה (‎ops‎), מה שהושמע (‎played‎), והמטפלים של הקו (‎h‎) */
function fakeLine(t, { transcripts = [] } = {}) {
  const ops = []; const played = []; const spoken = []; const env = { h: null, onPcm: null };
  t.mock.method(WaCalls, 'available', () => true);
  t.mock.method(Tts, 'isEnabled', () => true);
  t.mock.method(Speech, 'isEnabled', () => true);
  t.mock.method(Tts, 'speakPcm', async (text) => { spoken.push(text); return { pcm: Buffer.alloc(480), rate: 24000 }; });
  t.mock.method(Speech, 'transcribeDetailed', async (buf, mime, opts) => { ops.push({ op: 'transcribe', mime, order: opts.order }); return { text: transcripts.shift() ?? '' }; });
  t.mock.method(WaCalls, 'connect', (ch, h) => {
    env.h = h;
    return {
      accept: async () => ops.push({ op: 'accept' }),
      dial: async (chatId) => { ops.push({ op: 'dial', chatId }); return { callId: 'out1' }; },
      phoneOfLid: async (wid, candidates) => { env.candidates = candidates; return (env.lids ?? {})[wid] ?? null; },
      warmLids: async (candidates) => { env.warmed = candidates; },
      reject: async () => ops.push({ op: 'reject' }),
      hangUp: async () => ops.push({ op: 'hangUp' }),
      startAudio: async ({ onPcm }) => { env.onPcm = onPcm; return { play: async (pcm) => { played.push(pcm.length); }, stop: () => ops.push({ op: 'stop' }), playing: () => false, stats: () => env.stats ?? null }; },
      connected: () => true, refused: () => '', close: () => ops.push({ op: 'close' }), state: () => null
    };
  });
  D.setSetting('wa_calls_enabled', true);
  Line._internal.timing.callerWait = 300;
  Line._internal.timing.next = 20;
  Line.check();
  t.after(() => { Line.stop(); D.setSetting('wa_calls_enabled', false); });
  /** העובד אומר משפט: 600ms דיבור ואז 1.2 שניות שקט (סוף משפט — אחרי שנייה) */
  env.talk = () => { for (let i = 0; i < 30; i++) env.onPcm(tone(50)); for (let i = 0; i < 30; i++) env.onPcm(tone(6000)); for (let i = 0; i < 60; i++) env.onPcm(tone(50)); };
  return { ops, played, spoken, env };
}

test('כבוי בהגדרה — לא מתחבר לשיחות בכלל', (t) => {
  let connected = 0;
  t.mock.method(WaCalls, 'available', () => true);
  t.mock.method(Tts, 'isEnabled', () => true);
  t.mock.method(WaCalls, 'connect', () => { connected++; return {}; });
  D.setSetting('wa_calls_enabled', false);
  Line.check();
  assert.equal(connected, 0);
  assert.equal(Line.status().connected, false);
});

test('שיחה נכנסת מעובד: עונה, אומר שלום, מקשיב — ומה שנאמר עובר בבוט ונאמר בחזרה', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200001' });
  const L = fakeLine(t, { transcripts: ['המשימות שלי'] });
  L.env.h.onIncoming({ id: 'c1', wid: '972504200001@c.us', name: 'דני' });
  await waitFor(() => L.spoken.length >= 1);
  assert.deepEqual(L.ops.slice(0, 1), [{ op: 'accept' }]);
  assert.match(L.spoken[0], /^(?:בוקר טוב|צהריים טובים|ערב טוב), במה אפשר לעזור היום\?$/);
  L.env.talk();
  await waitFor(() => L.spoken.length >= 3);
  const tr = L.ops.find((o) => o.op === 'transcribe');
  assert.equal(tr.mime, 'audio/wav');
  assert.equal(tr.order[0], 'openai', 'בשיחה — קודם הספק המהיר');
  assert.deepEqual(L.spoken.slice(1), ['אין לך משימות פתוחות.', 'מה עוד?']);
  await waitFor(() => L.played.length >= 3);
  assert.equal(L.played[0], 960, 'ההקראה (24kHz) הוכפלה ל-48kHz');
  L.env.h.onEnd('hangup');
  await waitFor(() => Line.status().inCall === false);
  assert.ok(Bot.readLog({}).some((r) => r.action === 'voice_call' && /נותקה \(hangup\)/.test(r.result)));
});

test('מספר לא רשום — דחייה, בלי לענות', async (t) => {
  Fakes.whatsapp(t);
  const L = fakeLine(t);
  L.env.h.onIncoming({ id: 'c2', wid: '972507770000@c.us', name: 'זר' });
  await waitFor(() => L.ops.length > 0);
  assert.deepEqual(L.ops, [{ op: 'reject' }]);
  assert.equal(L.spoken.length, 0);
});

test('📇 מתקשר עם מזהה LID שנמצא באנשי הקשר — עונה כמו למספר (באג: "למה הוואטסאפ לא עונה?")', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200060' });
  const L = fakeLine(t);
  L.env.lids = { '1062110180299@lid': '972504200060' };
  L.env.h.onIncoming({ id: 'c9', wid: '1062110180299@lid', name: '' });
  await waitFor(() => L.spoken.length >= 1);
  assert.deepEqual(L.ops.slice(0, 1), [{ op: 'accept' }]);
  assert.match(L.spoken[0], /^(?:בוקר טוב|צהריים טובים|ערב טוב), במה אפשר לעזור היום\?$/);
  L.env.h.onEnd('hangup');
  await waitFor(() => !Line._internal.current());
});

test('📇 זיהוי LID — מקבל את מספרי מי שרשאי להתקשר, וממלא אותם מראש בחיבור', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200061' });
  const L = fakeLine(t);
  assert.ok(L.env.warmed.includes('972504200061'));
  L.env.h.onIncoming({ id: 'c10', wid: '157621122236544@lid', name: '' });
  await waitFor(() => L.ops.length > 0);
  assert.ok(L.env.candidates.includes('972504200061'));
});

test('📞 LID שלא זוהה — המספר מהתראת "שיחה נכנסת" של Green API (באג 17.12.26)', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200062' });
  const L = fakeLine(t);
  Base.noteIncomingCall({ id: 'c11', from: '972504200062@c.us', status: 'offer' });
  L.env.h.onIncoming({ id: 'c11', wid: '92303897169952@lid', name: '' });
  await waitFor(() => L.spoken.length >= 1);
  assert.deepEqual(L.ops.slice(0, 1), [{ op: 'accept' }]);
  L.env.h.onEnd('hangup');
  await waitFor(() => !Line._internal.current());
});

test('🎙️ בזמן אמת כשאפשר — הפתיחה למודל, השמע של העובד אליו, בלי הקראה ובלי תמלול (באג 17.12.26: "אין זרימת דיבור")', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200063' });
  const fed = []; const started = [];
  t.mock.method(Rt, 'start', async (c, text, opts) => { started.push(text); c.rt = { fake: true }; c.onEndRt = opts.onEnd; return true; });
  t.mock.method(Rt, 'feed', (c, f) => fed.push(f.length));
  const L = fakeLine(t);
  L.env.h.onIncoming({ id: 'c12', wid: '972504200063@c.us', name: '' });
  await waitFor(() => started.length === 1);
  assert.match(started[0], /^(?:בוקר טוב|צהריים טובים|ערב טוב), במה אפשר לעזור היום\?$/);
  L.env.talk();
  assert.ok(fed.length > 0);
  assert.equal(L.spoken.length, 0);
  assert.ok(!L.ops.some((o) => o.op === 'transcribe'));
  // המודל סיים (העובד נפרד) — הקו מנתק
  Line._internal.current().onEndRt('העובד נפרד');
  await waitFor(() => L.ops.some((o) => o.op === 'hangUp'));
  await waitFor(() => !Line._internal.current());
});

test('מזהה LID שלא נמצא באנשי הקשר — דחייה, ונרשם ביומן', async (t) => {
  Fakes.whatsapp(t);
  const L = fakeLine(t);
  L.env.h.onIncoming({ id: 'c3', wid: '1062110180230@lid', name: '?' });
  await waitFor(() => L.ops.length > 0);
  assert.deepEqual(L.ops, [{ op: 'reject' }]);
  assert.ok(Bot.readLog({}).some((r) => r.action === 'voice_call' && /LID/.test(r.result)));
});

test('לא ברשימת "מי יכול להתקשר" — דחייה', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200004' });
  D.setSetting('voice_call_users', '');
  t.after(() => D.setSetting('voice_call_users', '*'));
  const L = fakeLine(t);
  L.env.h.onIncoming({ id: 'c4', wid: '972504200004@c.us' });
  await waitFor(() => L.ops.length > 0);
  assert.deepEqual(L.ops, [{ op: 'reject' }]);
});

test('לא נשמע דיבור (התמלול ריק) — "לא שמעתי טוב", בלי לפנות לבוט', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200005' });
  const L = fakeLine(t, { transcripts: [''] });
  L.env.h.onIncoming({ id: 'c5', wid: '972504200005@c.us' });
  await waitFor(() => L.spoken.length >= 1);
  // משפט ארוך (מעל שנייה) שלא תומלל
  for (let i = 0; i < 80; i++) L.env.onPcm(tone(6000));
  for (let i = 0; i < 60; i++) L.env.onPcm(tone(50));
  await waitFor(() => L.spoken.length >= 2);
  assert.equal(L.spoken[1], 'סליחה, לא שמעתי טוב. אפשר לחזור על זה?');
  L.env.h.onEnd('hangup');
  await waitFor(() => !Line.status().inCall);
});

test('מספר הטלפון מהמזהה: ‎@c.us‎ / ‎@s.whatsapp.net‎ — כן; LID — לא', () => {
  assert.equal(Line.phoneOf('972501234567@c.us'), '972501234567');
  assert.equal(Line.phoneOf('972501234567@s.whatsapp.net'), '972501234567');
  assert.equal(Line.phoneOf('1062110180230@lid'), null);
});

test('📞 שיחה יוצאת ("תתקשר אליי כשהוא עונה"): מחייג, ומשהעובד עונה — אומר את ההודעה; שיחה נוספת בזמן שיחה — לתור, ויוצאת כשהקו מתפנה', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200050' });
  const L = fakeLine(t, { transcripts: ['תודה, זהו'] });
  assert.equal(await Line.dialOut('972504200050', 'איציק ענה על המייל "הצעה". הוא כתב: מאשר. רוצה לענות לו?'), true);
  assert.deepEqual(L.ops.filter((o) => o.op === 'dial'), [{ op: 'dial', chatId: '972504200050@c.us' }]);
  assert.equal(L.spoken.length, 0, 'עוד לא ענה — שקט');
  user({ phone: '972504200052' });
  assert.equal(await Line.dialOut('972504200052', 'עוד'), 'queued', 'הקו תפוס — לתור');
  L.env.h.onState({ state: 'on-call' });
  await waitFor(() => L.spoken.length >= 1);
  assert.equal(L.spoken[0], 'איציק ענה על המייל "הצעה". הוא כתב: מאשר. רוצה לענות לו?');
  L.env.h.onEnd('hangup');
  // הקו התפנה — השיחה מהתור יוצאת
  await waitFor(() => L.ops.filter((o) => o.op === 'dial').length === 2);
  assert.deepEqual(L.ops.filter((o) => o.op === 'dial').at(-1), { op: 'dial', chatId: '972504200052@c.us' });
  assert.equal(Line._internal.queue.length, 0);
  L.env.h.onEnd('no-answer');
  await waitFor(() => !Line._internal.current());
});

test('📵 הקו תפוס — מי שמתקשר נדחה, מקבל "אחזור אליך", ונכנס לתור: כשהקו מתפנה הבוט חוזר אליו (ישראל: "שהבוט יחזור אליו כשהקו יתפנה")', async (t) => {
  const wa = Fakes.whatsapp(t);
  user({ phone: '972504200070' });
  user({ full_name: 'רותי לוי', phone: '972504200071' });
  const L = fakeLine(t);
  L.env.h.onIncoming({ id: 'a1', wid: '972504200070@c.us', name: '' });
  await waitFor(() => Boolean(Line._internal.current()));
  L.env.h.onIncoming({ id: 'a2', wid: '972504200071@c.us', name: '' });
  await waitFor(() => Bot.readLog({}).some((r) => r.action === 'voice_call' && /הקו תפוס בשיחה אחרת — אחזור אליו/.test(r.result ?? '')));
  assert.ok(L.ops.some((o) => o.op === 'reject'));
  assert.equal(Line._internal.current().call.phone, '972504200070', 'השיחה הראשונה ממשיכה');
  const toRuti = wa.calls.filter((c) => c.body?.chatId === '972504200071@c.us').at(-1);
  assert.match(toRuti.body.message, /אחזור אליך ברגע שהקו יתפנה/);
  assert.doesNotMatch(toRuti.body.message, /call\.html/, 'בלי קישור לאפליקציה');
  assert.equal(Line._internal.queue.length, 1);
  // גם בהתראת "שיחה נכנסת" — רק פעם אחת בדקה, ולא נכנס לתור פעמיים
  assert.equal(await Line._internal.busy('972504200071'), false);
  assert.equal(Line._internal.queue.length, 1);
  // הקו התפנה — הבוט חוזר לרותי, ופותח ב"חוזרת אליך"
  L.env.h.onEnd('hangup');
  await waitFor(() => L.ops.filter((o) => o.op === 'dial').length === 1);
  assert.deepEqual(L.ops.find((o) => o.op === 'dial'), { op: 'dial', chatId: '972504200071@c.us' });
  const said = L.spoken.length;
  L.env.h.onState({ state: 'on-call' });
  await waitFor(() => L.spoken.length > said);
  assert.match(L.spoken.at(-1), /^שלום רותי, כאן הבוט של משימון — חוזרת אליך, ניסית להתקשר קודם\. במה אפשר לעזור\?$/);
  L.env.h.onEnd('hangup');
  await waitFor(() => !Line._internal.current());
});

test('📵 בתור לחזרה, והתקשר בעצמו כשהקו פנוי — יוצא מהתור; לא הצלחתי לחזור — מקבל הודעה', async (t) => {
  const wa = Fakes.whatsapp(t);
  user({ phone: '972504200072' });
  user({ phone: '972504200073' });
  const L = fakeLine(t);
  L.env.h.onIncoming({ id: 'b1', wid: '972504200072@c.us', name: '' });
  await waitFor(() => Boolean(Line._internal.current()));
  assert.equal(await Line._internal.busy('972504200073'), true);
  assert.equal(Line._internal.queue.length, 1);
  // הקו נסגר לפני שהתפנה — מי שחיכה לחזרה יודע
  Line.stop();
  await waitFor(() => wa.calls.some((c) => c.body?.chatId === '972504200073@c.us' && /לא הצלחתי לחזור אליך/.test(c.body.message ?? '')));
  assert.equal(Line._internal.queue.length, 0);
  await waitFor(() => !Line._internal.current(), 1000);   // השיחה שבאמצע נגמרת עם הקו — לא נשאר "תפוס"
  void L;
});

test('📞 שיחה יוצאת לעובד ("תתקשרי לאלכס") — גם כשהוא לא ברשימת "מי יכול להתקשר"; מספר שאינו של עובד / הקו כבוי — לא מחייג', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200051' });
  D.setSetting('voice_call_users', 'someone@else.co');
  t.after(() => D.setSetting('voice_call_users', '*'));
  const L = fakeLine(t);
  assert.equal(await Line.dialOut('972504200059', 'שלום'), false, 'לא עובד במשימון');
  assert.equal(L.ops.filter((o) => o.op === 'dial').length, 0);
  assert.equal(await Line.dialOut('972504200051', 'שלום'), true, 'עובד — מחייגים, גם בלי הרשאה להתקשר לבוט');
  assert.deepEqual(L.ops.filter((o) => o.op === 'dial'), [{ op: 'dial', chatId: '972504200051@c.us' }]);
  L.env.h.onEnd('no-answer');
  await waitFor(() => !Line._internal.current());
  Line.stop();
  D.setSetting('voice_call_users', '*');
  assert.equal(await Line.dialOut('972504200051', 'שלום'), false, 'אין קו');
});

test('📞 שיחה בתור שלא יצאה (הקו נסגר / עבר הזמן) — מי שביקש מקבל הודעה, לא נעלמת בשקט', async (t) => {
  const wa = Fakes.whatsapp(t);
  const asker = user({ full_name: 'משה ביקש', phone: '972504200060' });
  user({ phone: '972504200061' });
  user({ phone: '972504200062' });
  const L = fakeLine(t);
  assert.equal(await Line.dialOut('972504200061', 'ראשונה'), true);
  assert.equal(await Line.dialOut('972504200062', 'שנייה', { requesterId: asker.id, about: 'אלכס אופמן' }), 'queued');
  Line.stop();
  await waitFor(() => wa.calls.some((c) => c.body?.chatId === '972504200060@c.us' && /לא הצלחתי להתקשר ל\*אלכס אופמן\*/.test(c.body.message ?? '')));
  assert.equal(Line._internal.queue.length, 0);
  void L;
});

test('🩺 סיכום השיחה ביומן — כמה השרת נתקע, כמה חיכה לקול, כמה חבילות אבדו (ישראל: "הקו קטוע")', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200080' });
  const L = fakeLine(t);
  L.env.stats = { loopP99: 12, loopMax: 180, underruns: 3, skipped: 0, lostIn: 4 };
  L.env.h.onIncoming({ id: 's1', wid: '972504200080@c.us', name: '' });
  await waitFor(() => Boolean(Line._internal.current()?.audio));
  L.env.h.onEnd('hangup');
  await waitFor(() => !Line._internal.current());
  const row = Bot.readLog({}).find((r) => r.action === 'voice_call' && /נותקה/.test(r.result ?? '') && /180ms/.test(r.result ?? ''));
  assert.ok(row, 'יש סיכום');
  assert.match(row.result, /השרת נתקע עד 180ms \(p99 12ms\) · חיכה לקול מהמודל 3 פעמים · 4 חבילות מהעובד אבדו/);
});

test('📣 שיחה יוצאת עם ‎report‎ — "ענה" כשעונה, ובסוף כמה זמן ומה נאמר; לא ענה — "לא ענה" עם הסיבה', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200090' });
  user({ phone: '972504200091' });
  const L = fakeLine(t, { transcripts: [] });
  const got = [];
  assert.equal(await Line.dialOut('972504200090', 'שלום', { report: (r) => got.push(r) }), true);
  L.env.h.onState({ state: 'on-call' });
  await waitFor(() => got.length === 1);
  assert.deepEqual(got[0], { stage: 'answered' });
  Line._internal.current().call.log.push({ who: 'user', text: 'בסדר, אחזור אליו', at: Date.now() });
  L.env.h.onEnd('hangup');
  await waitFor(() => got.length === 2);
  assert.equal(got[1].stage, 'ended');
  assert.equal(got[1].answered, true);
  assert.deepEqual(got[1].said, ['בסדר, אחזור אליו']);
  // לא ענה — נגמרה לפני שענה
  await waitFor(() => !Line._internal.current());
  const got2 = [];
  assert.equal(await Line.dialOut('972504200091', 'שלום', { report: (r) => got2.push(r) }), true);
  L.env.h.onEnd('declined');
  await waitFor(() => got2.length === 1);
  assert.deepEqual(got2[0], { stage: 'ended', answered: false, cause: 'declined' });
});
