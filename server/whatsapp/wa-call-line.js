'use strict';
/**
 * 📞 הקו: מתקשרים לבוט בוואטסאפ, והוא עונה ומדבר — "אפיון — שיחה קולית עם הבוט.md".
 *
 * השכבה העליונה (מעל ‎wa-call‎). שיחה נכנסת למספר של הבוט (Green API, ‎integrations/wa-calls.js‎):
 *   1. מי מתקשר — לפי המספר. לא רשום / לא ברשימת "מי יכול להתקשר" (‎voice_call_users‎) — דחייה, ונרשם ביומן.
 *   2. עונים, מעלים שמע, והבוט אומר שלום.
 *   3. מה שהעובד אומר — ‎Endpointer‎ (‎voice-audio.js‎) מזהה סוף משפט ← תמלול (‎Speech‎, קודם הספק המהיר) ←
 *      ‎WaCall.hear‎ (אותו בוט בדיוק) ← כל משפט שהבוט אומר ← הקראה (‎Tts.speakPcm‎) ← לתוך השיחה.
 *   4. מדברים על הבוט באמצע — הוא שותק ומקשיב (‎onSpeech‎ ← ‎stop‎).
 *   ★ כשאפשר (‎voice_call_realtime‎ + מפתח OpenAI) — 2–4 בזמן אמת: ‎voice-line-rt.js‎ (כמו מסך השיחה).
 *   5. "זהו, תודה" — פרידה וניתוק; ניתוק מהצד של העובד — סיכום בוואטסאפ (‎WaCall.end‎).
 * שיחה אחת בכל רגע (כך Green API עובד: ‎state‎ אחד ל-Instance) — שיחה שנייה בזמן שיחה נדחית.
 *
 * דלוק רק כשההגדרה ‎wa_calls_enabled‎ דלוקה, הספריות מותקנות (‎WaCalls.available‎) וההקראה מוגדרת (‎Tts‎).
 * ‎start‎ בודק כל 30 שניות — הדלקה / כיבוי בהגדרות נכנסים לתוקף בלי הפעלה מחדש.
 */
const D = require('../core').Db;
const WaCalls = require('../integrations').WaCalls;
const Tts = require('../integrations').Tts;
const Speech = require('../integrations').Speech;
const Claude = require('../integrations').Claude;
const { channel, log, callerOf, consumeCallNote, ensureCallNotes, onCallNote, sendText, userByPhone, firstName } = require('./wa-base');
const WaCall = require('./wa-call');
const Audio = require('./voice-audio');
const Rt = require('./voice-line-rt');

const CHECK_MS = 30000;
const CALL_ORDER = ['openai', 'google', 'ivrit'];
const NOT_HEARD = 'סליחה, לא שמעתי טוב. אפשר לחזור על זה?';

let line = null;      // ‎{ conn, key }‎ — החיבור לשיחות של הבוט
let current = null;   // השיחה שעכשיו
let timer = null;
let lastRefused = '';

const enabled = () => Boolean(D.getSetting('wa_calls_enabled', false));
const keyOf = (ch) => `${ch.api_url}|${ch.instance_id}`;

/** מצב הקו — למסך הבוט */
function status() {
  return {
    enabled: enabled(), libs: WaCalls.available(), tts: Tts.isEnabled(), speech: Speech.isEnabled(),
    connected: Boolean(line?.conn.connected()), refused: line?.conn.refused() || lastRefused, inCall: Boolean(current)
  };
}

/** מתחבר / מתנתק לפי ההגדרה. נקרא ב-‎start‎ וכל 30 שניות */
function check() {
  const ch = channel();
  const want = enabled() && ch && WaCalls.available() && Tts.isEnabled() && Speech.isEnabled();
  if (!want || (line && line.key !== keyOf(ch))) {
    if (line) { line.conn.close(); line = null; }
    if (!want) return;
  }
  if (line) {
    // השרת סירב (אין Calls ב-Instance) — לא מתעקשים; ננסה שוב בבדיקה הבאה
    if (line.conn.refused()) { lastRefused = line.conn.refused(); line.conn.close(); line = null; }
    return;
  }
  try {
    const conn = WaCalls.connect(ch, {
      onIncoming: (info) => void incoming(conn, info).catch((err) => console.error('[משימון] 📞 שיחה נכנסת:', err.message)),
      onEnd: (cause) => void finish(cause),
      // 📞 שיחה יוצאת — העובד ענה
      onState: (s) => { if (s?.state === 'on-call') current?.onAnswered?.(); },
      onRefused: (reason) => {
        lastRefused = reason;
        console.error('[משימון] 📞 Green API סירב לחיבור השיחות:', reason);
      }
    });
    line = { conn, key: keyOf(ch) };
    // ה-‎lid‎ של העובדים מראש — כדי שהזיהוי בשיחה הראשונה יהיה מיידי
    void conn.warmLids?.(callers());
    // התראות "שיחה נכנסת" (בהן המספר של המתקשר) — דולקות ב-Instance
    void ensureCallNotes().catch(() => {});
  } catch (err) {
    console.error('[משימון] 📞 החיבור לשיחות נכשל:', err.message);
  }
}

let offNote = null;
function start() {
  if (timer) return;
  offNote ??= onCallNote(({ phone }) => { if (current && phone !== current.call.phone) void busy(phone); });
  // 🩺 ביומן של השרת (Render ← Logs): האם אפשר לשיחות וואטסאפ בכלל
  const s = status();
  console.log(`[משימון] 📞 שיחות וואטסאפ: ספריות ${s.libs ? 'מותקנות' : 'חסרות (werift / opusscript)'} · הקראה ${s.tts ? 'כן' : 'לא'} · תמלול ${s.speech ? 'כן' : 'לא'} · ${s.enabled ? 'דלוק' : 'כבוי בהגדרות'}`);
  check();
  timer = setInterval(check, CHECK_MS);
  timer.unref?.();
}

function stop() {
  clearInterval(timer); timer = null;
  offNote?.(); offNote = null;
  // הקו נסגר — מי שחיכה בתור יודע
  for (const item of queue.splice(0)) void dropped(item, 'קו השיחות נסגר');
  // שיחה שהייתה באמצע — נגמרת עם הקו (אחרת הקו נשאר "תפוס" גם אחרי שעולה מחדש, וכל שיחה נכנסת לתור לתמיד)
  if (current) { current.audio?.stop(); void finish('line-closed').catch(() => {}); }
  if (line) { line.conn.close(); line = null; }
}

/** מספרי הטלפון של מי שרשאי להתקשר — לזיהוי מתקשר שמגיע עם מזהה ‎…@lid‎ (‎WaCalls.phoneOfLid‎) */
function callers() {
  return D.all("SELECT id, phone FROM users WHERE status = 'active' AND role <> 'vendor' AND phone IS NOT NULL AND phone <> ''")
    .filter((u) => WaCall.allowed(u)).map((u) => u.phone);
}

/** מספר הטלפון מהמזהה של וואטסאפ (‎972…@c.us‎ / ‎@s.whatsapp.net‎). LID (‎…@lid‎) — אין מספר */
const phoneOf = (wid) => (/@(c\.us|s\.whatsapp\.net)$/.test(String(wid ?? '')) || /^\d+$/.test(String(wid ?? '')) ? String(wid).replace(/@.*$/, '') : null);

async function incoming(conn, info) {
  // 📵 הקו תפוס (מספר אחד = שיחה אחת) — דוחים, ומי שהתקשר נכנס לתור: הבוט חוזר אליו כשהקו מתפנה
  if (current) {
    await conn.reject().catch(() => {});
    const busyPhone = phoneOf(info?.wid) ?? (/@lid$/.test(String(info?.wid ?? '')) ? await conn.phoneOfLid?.(String(info.wid), callers()).catch(() => null) : null);
    if (busyPhone) { consumeCallNote(busyPhone); await busy(busyPhone); }
    return;
  }
  // וואטסאפ שולח לפעמים מזהה פנימי (‎…@lid‎) במקום מספר — מאנשי הקשר של הבוט (באג 17.12.26: "למה הוואטסאפ לא עונה?")
  // ואם לא — מהתראת "שיחה נכנסת" של Green API, שבה המספר (‎callerOf‎; באג 17.12.26: גם ‎checkWhatsapp‎ לא החזיר)
  const lid = /@lid$/.test(String(info?.wid ?? ''));
  const phone = phoneOf(info?.wid) ?? (lid ? (await conn.phoneOfLid?.(String(info.wid), callers()).catch(() => null)) ?? (await callerOf(info?.id, { waitMs: timing.callerWait })) : null);
  if (phone) consumeCallNote(phone);
  if (!phone) {
    log({ channel: 'private', chatId: String(info?.wid ?? ''), who: info?.name || String(info?.wid ?? ''), text: '[📞 שיחה בוואטסאפ]', action: 'voice_call', status: 'denied', result: 'המספר לא ידוע (מזהה LID — לא באנשי הקשר, Green API לא החזיר מספר, לא של עובד שרשאי להתקשר, ולא הגיעה התראת "שיחה נכנסת" עם מספר) — נדחתה' });
    await conn.reject().catch(() => {});
    return;
  }
  let c = null;
  const r = WaCall.open(phone, { speak: (text) => c && say(c, text) });
  if (!r.ok) { await conn.reject().catch(() => {}); return; }
  c = { call: r.call, conn, audio: null, speech: [], speaking: false, heard: [], working: false, ended: false };
  c.ep = endpointerOf(c);
  current = c;
  // התקשר בעצמו — כבר לא צריך לחזור אליו
  unqueue(r.call.phone, (x) => x.callback);
  try {
    await conn.accept();
    c.audio = await conn.startAudio({ onPcm: (f) => (c.rt ? Rt.feed(c, f) : c.ep.feed(f)) });
  } catch (err) {
    console.error('[משימון] 📞 לא הצלחתי לענות לשיחה:', err.message);
    log({ channel: 'private', chatId: r.call.chatId, userId: r.call.user.id, who: r.call.user.full_name, text: '[📞 שיחה בוואטסאפ]', action: 'voice_call', status: 'error', result: `המענה נכשל: ${err.message}`.slice(0, 300) });
    await conn.hangUp().catch(() => {});
    await finish('answer-failed');
    return;
  }
  await begin(c, r.text);
}

/**
 * 🎙️ השיחה מתחילה: בזמן אמת (‎voice-line-rt.js‎ — קול רציף, נקטע כשמדברים עליו, ממשיך את השיחה) כשאפשר; אחרת — הדרך
 * הישנה (סוף משפט ← תמלול ← בוט ← הקראה). באג 17.12.26, ישראל: "אין זרימת דיבור… לא ממשיך מעבר מה אפשר לעזור היום".
 */
async function begin(c, text) {
  const rt = await Rt.start(c, text, {
    onEnd: (reason) => void (async () => {
      if (current !== c) return;
      await c.conn.hangUp().catch(() => {});
      await finish(reason === 'realtime-lost' ? 'realtime-lost' : 'bot-hangup');
    })()
  });
  if (!rt) say(c, text);
}

/*
 * 📞 שיחה יוצאת (17.12.26, ישראל: "תתקשרי אליי כשהוא עונה, ותקריאי לי את המייל"): הבוט מחייג לעובד בוואטסאפ
 * (‎callsDial‎), ומשהעובד עונה — אומר את ‎intro‎ (למשל התשובה למייל), והשיחה ממשיכה כרגיל. לא ענה תוך ‎RING_MS‎ — מנתק.
 * ‎true‎ — החיוג יצא; ‎'queued'‎ — הקו תפוס, בתור (‎next‎); ‎false‎ — אין קו (כבוי / אין ספריות / העובד לא ברשימה) — מי
 * שקרא נשאר עם ההודעה.
 */
const RING_MS = 45000;
/** כמה מחכים להתראת "שיחה נכנסת" (עם המספר) — היא מגיעה בתור של הבוט, תוך שניות */
const timing = { callerWait: 12000, next: 3000 };
async function dialOut(phone, intro, { requesterId = null, about = '', report = null } = {}) {
  const conn = line?.conn;
  if (!conn?.connected()) return false;
  // מי שמקבל את השיחה — עובד פעיל עם טלפון (לא צריך להיות ברשימת "מי יכול להתקשר": הבוט מתקשר אליו)
  if (!userByPhone(String(phone ?? ''))) return false;
  // הקו תפוס — לתור; מתקשרים כשהוא מתפנה
  if (current) { enqueue(String(phone), intro, { requesterId, about, report }); return 'queued'; }
  let c = null;
  const r = WaCall.open(phone, { speak: (text) => c && say(c, text), outgoing: true });
  if (!r.ok) return false;
  if (intro) WaCall.intro(r.call, intro);
  c = { call: r.call, conn, audio: null, speech: [], speaking: false, heard: [], working: false, ended: false, outgoing: true };
  c.ep = endpointerOf(c);
  current = c;
  const answered = new Promise((resolve) => { c.onAnswered = resolve; });
  try {
    await conn.dial(r.call.chatId);
    c.audio = await conn.startAudio({ onPcm: (f) => (c.rt ? Rt.feed(c, f) : c.ep.feed(f)) });
  } catch (err) {
    console.error('[משימון] 📞 חיוג יוצא נכשל:', err.message);
    log({ channel: 'private', chatId: r.call.chatId, userId: r.call.user.id, who: r.call.user.full_name, text: '[📞 שיחה יוצאת]', action: 'voice_call', status: 'error', result: `החיוג נכשל: ${err.message}`.slice(0, 300) });
    await conn.hangUp().catch(() => {});
    await finish('dial-failed');
    return false;
  }
  // 📣 מי שביקש את השיחה ("תתקשרי לאלכס") יודע מה קרה: ענה / לא ענה / מה נאמר (ישראל, 17.12.26: "איך יודעים אם בוצעה
  // השיחה ואם הוא ענה?") — רק מכאן, אחרי שהחיוג יצא (חיוג שנכשל — מי שקרא כבר יודע מ-‎false‎)
  c.report = report;
  const ring = setTimeout(() => { if (current === c && !c.answered) void conn.hangUp().catch(() => {}).then(() => finish('no-answer')); }, RING_MS);
  ring.unref?.();
  void answered.then(() => {
    c.answered = true; c.answeredAt = Date.now(); clearTimeout(ring);
    if (c.ended) return;
    tell(c, { stage: 'answered' });
    void begin(c, intro || r.text);
  });
  return true;
}

// ---------------------------------------------------------------------------
// 📵 קו אחד (17.12.26, ישראל: "נשארים עם מספר אחד… מי שמתקשר — מפנה אותו לשיחה כמו דרך האפליקציה, ככה זה לא תופס
// מספר. וכשהבוט צריך להתקשר — תור, אחד אחרי השני")

/**
 * מי שהתקשר כשהקו תפוס — נכנס לתור, והבוט חוזר אליו כשהקו מתפנה (ישראל, 17.12.26: "שהבוט יחזור אליו כשהקו יתפנה").
 * הודעה קצרה בוואטסאפ שיידע. רק למי שרשאי להתקשר; פעם אחת בדקה למספר (וואטסאפ מנסה שוב, וגם התראת "שיחה נכנסת").
 * כבר בתור (גם בבקשה של עובד אחר: "תתקשרי לאלכס") — לא נכנס פעמיים.
 */
const BUSY_EVERY_MS = 60 * 1000;
const busySent = new Map();
async function busy(phone) {
  const n = String(phone ?? '').replace(/\D/g, '');
  if (!n || (current && current.call.phone === n)) return false;
  if (Date.now() - (busySent.get(n) ?? 0) < BUSY_EVERY_MS) return false;
  const user = userByPhone(n);
  if (!user || !WaCall.allowed(user)) return false;
  busySent.set(n, Date.now());
  const queued = queue.some((x) => x.phone === n);
  if (!queued) {
    const bot = D.userPrefs(user.id)?.callVoice?.gender === 'male' ? 'חוזר' : 'חוזרת';
    queue.push({ phone: n, intro: `שלום ${firstName(user.full_name)}, כאן הבוט של משימון — ${bot} אליך, ניסית להתקשר קודם. במה אפשר לעזור?`, requesterId: null, about: '', callback: true, at: Date.now() });
  }
  log({ channel: 'private', chatId: `${n}@c.us`, userId: user.id, who: user.full_name, text: '[📞 שיחה בוואטסאפ]', action: 'voice_call', status: 'ok', result: `הקו תפוס בשיחה אחרת — אחזור אליו כשיתפנה (בתור: ${queue.length})` });
  await sendText(`${n}@c.us`, '📞 אני באמצע שיחה אחרת כרגע — אחזור אליך ברגע שהקו יתפנה.').catch((err) => console.error('[משימון] 📞 הודעת "הקו תפוס" נכשלה:', err.message));
  return true;
}

/** שיחות יוצאות שמחכות לקו — אחת אחרי השנייה. אחת לכל עובד (האחרונה גוברת); אחרי 30 דקות — כבר לא רלוונטי */
const QUEUE_MS = 30 * 60 * 1000;
const queue = [];
function enqueue(phone, intro, { requesterId = null, about = '', report = null } = {}) {
  const i = queue.findIndex((x) => x.phone === phone);
  if (i >= 0) queue.splice(i, 1);
  queue.push({ phone, intro, requesterId, about, report, at: Date.now() });
  log({ channel: 'private', chatId: `${phone}@c.us`, text: '[📞 שיחה יוצאת]', action: 'voice_call', status: 'ok', result: `הקו תפוס — בתור (${queue.length})` });
}
/** מוציא מהתור את השיחות למספר הזה (שעונות על ‎which‎) */
function unqueue(phone, which = () => true) {
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].phone === phone && which(queue[i])) queue.splice(i, 1);
}
/** הקו התפנה — השיחה הבאה בתור. שיחה שפג תוקפה / שלא יצאה — מי שביקש אותה יודע (ולא נעלמת בשקט) */
async function next() {
  while (queue.length && !current) {
    const item = queue.shift();
    const expired = Date.now() - item.at > QUEUE_MS;
    if (!expired && await dialOut(item.phone, item.intro, { requesterId: item.requesterId, about: item.about, report: item.report })) return;
    await dropped(item, expired ? 'עברו יותר מ-30 דקות והקו לא התפנה' : 'החיוג לא יצא');
  }
}
async function dropped(item, why) {
  log({ channel: 'private', chatId: `${item.phone}@c.us`, text: '[📞 שיחה יוצאת]', action: 'voice_call', status: 'error', result: `ירדה מהתור: ${why}` });
  // חזרה למי שהתקשר — הוא עצמו יודע שלא חזרתי
  if (item.callback) {
    await sendText(`${item.phone}@c.us`, `📞 לא הצלחתי לחזור אליך — ${why}. אפשר להתקשר שוב, או לכתוב לי כאן.`).catch(() => null);
    return;
  }
  if (item.report) { tell({ report: item.report }, { stage: 'ended', answered: false, cause: 'dropped', why }); return; }
  const who = item.requesterId ? D.get("SELECT phone FROM users WHERE id = ? AND status = 'active'", item.requesterId) : null;
  if (!who?.phone || who.phone === item.phone) return;
  await sendText(`${who.phone}@c.us`, `📞 לא הצלחתי להתקשר${item.about ? ` ל*${item.about}*` : ''} — ${why}. אפשר לבקש שוב, או שאשלח הודעה לחזור אליך.`).catch(() => null);
}

// ---------------------------------------------------------------------------
// מה שהעובד אומר

/** זיהוי המשפטים — נוצר עם השיחה, לפני שהשמע עולה (‎onPcm‎ מגיע מיד) */
function endpointerOf(c) {
  return new Audio.Endpointer({
    // כמה שקט עד סוף משפט — לפי מה שהעובד ביקש (‎call.voice.pause‎, נשמר בין שיחות)
    endMs: Math.round((c.call?.voice?.pause ?? 1) * 1000),
    // מדברים על הבוט — הוא שותק (וממשיך להקשיב)
    onSpeech: () => { if (c.speaking) { c.speech.length = 0; c.audio?.stop(); } },
    onUtterance: (pcm) => { c.heard.push(pcm); void work(c); if (c.call?.voice?.pause) c.ep.endMs = Math.round(c.call.voice.pause * 1000); }
  });
}

async function work(c) {
  if (c.working || c.ended) return;
  c.working = true;
  try {
    while (c.heard.length && !c.ended) {
      const pcm = c.heard.shift();
      let text = '';
      try {
        const t = await Speech.transcribeDetailed(Audio.wav(Audio.down3(pcm), 16000), 'audio/wav', { order: CALL_ORDER });
        text = t.text;
      } catch (err) {
        console.error('[משימון] 📞 תמלול בשיחה נכשל:', err.message);
      }
      if (!text.trim()) { if (pcm.length > 48000 * 2) say(c, NOT_HEARD); continue; }
      await Claude.forUser(c.call.user.id, () => WaCall.hear(c.call, text, (line) => say(c, line)));
      if (c.call.hangup) { await drained(c); await c.conn.hangUp().catch(() => {}); await finish('bot-hangup'); return; }
    }
  } finally {
    c.working = false;
  }
}

// ---------------------------------------------------------------------------
// מה שהבוט אומר — תור: ההקראה של המשפט הבא נטענת בזמן שהנוכחי מושמע

function say(c, text) {
  if (c.ended || !text) return;
  c.speech.push({ text, pcm: Tts.speakPcm(text, c.call.voice).then((a) => Audio.up2(a.pcm)).catch((err) => { console.error('[משימון] 📞 הקראה נכשלה:', err.message); return null; }) });
  if (!c.speaking) void speakAll(c);
}

async function speakAll(c) {
  c.speaking = true;
  try {
    while (c.speech.length && !c.ended) {
      const item = c.speech.shift();
      const pcm = await item.pcm;
      if (pcm && !c.ended && c.audio) await c.audio.play(pcm);
    }
  } finally {
    c.speaking = false;
    c.drainedWaiters?.splice(0).forEach((w) => w());
  }
}

function drained(c) {
  if (!c.speaking && !c.speech.length) return Promise.resolve();
  return new Promise((r) => { (c.drainedWaiters ??= []).push(r); });
}

/**
 * 🩺 איכות השמע בשיחה — לסיכום ביומן (ישראל, 17.12.26: "הקו קטוע, הוא לא ברור"): כמה השרת נתקע, כמה פעמים חיכינו לקול
 * מהמודל, כמה חבילות אבדו בדרך אלינו. ריק כשאין נתונים.
 */
function audioNote(c) {
  let s = null;
  try { s = c.audio?.stats?.(); } catch { s = null; }
  if (!s) return '';
  const parts = [];
  if (s.loopMax !== null) parts.push(`השרת נתקע עד ${s.loopMax}ms (p99 ${s.loopP99}ms)`);
  if (s.underruns) parts.push(`חיכה לקול מהמודל ${s.underruns} פעמים`);
  if (s.skipped) parts.push(`דילג ${s.skipped * 20}ms`);
  if (s.lostIn) parts.push(`${s.lostIn} חבילות מהעובד אבדו`);
  return parts.length ? ` · 🩺 ${parts.join(' · ')}` : '';
}

/** לדווח למי שביקש את השיחה (‎report‎ מ-‎wa-flows‎); תקלה בדיווח — לא מפילה את הקו */
function tell(c, outcome) {
  if (!c.report) return;
  void Promise.resolve().then(() => c.report(outcome)).catch((err) => console.error('[משימון] 📞 דיווח על שיחה יוצאת:', err.message));
}

async function finish(cause) {
  const c = current;
  if (!c || c.ended) return;
  c.ended = true;
  current = null;
  Rt.stop(c);
  if (c.outgoing) {
    const said = (c.call.log ?? []).filter((x) => x.who === 'user' && x.text).map((x) => x.text);
    tell(c, c.answeredAt ? { stage: 'ended', answered: true, seconds: Math.round((Date.now() - c.answeredAt) / 1000), said } : { stage: 'ended', answered: false, cause });
  }
  c.speech.length = 0;
  c.heard.length = 0;
  log({ channel: 'private', chatId: c.call.chatId, userId: c.call.user.id, who: c.call.user.full_name, text: '[📞 שיחה בוואטסאפ]', action: 'voice_call', status: 'ok', result: `נותקה (${cause})${audioNote(c)}` });
  await WaCall.end(c.call);
  // 📞 שיחות יוצאות שחיכו לקו — הבאה בתור (רגע אחרי, שוואטסאפ יסגור את הקודמת)
  if (queue.length) { const t = setTimeout(() => void next().catch((err) => console.error('[משימון] 📞 התור:', err.message)), timing.next); t.unref?.(); }
}

module.exports = { start, stop, check, status, phoneOf, dialOut, _internal: { timing, queue, busy, next, incoming, finish, work, current: () => current, endpointerOf } };
