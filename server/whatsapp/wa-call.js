'use strict';
/**
 * 📞 שיחה קולית עם הבוט — "אפיון — שיחה קולית עם הבוט.md".
 *
 * השכבה העליונה של הבוט (מעל ‎wa-bot‎): שיחה היא רצף של משפטים מתומללים, וכל משפט עובר באותו ניתוב בדיוק כמו
 * הודעה בוואטסאפ (‎WaBot.handleDirect‎) — דרישת רכש, קבלת סחורה, מייל, משימות; אותן הרשאות ואותן שאלות. ההבדל
 * רק במה שיוצא: מה שהבוט היה שולח לעובד נאמר בשיחה (‎withCall‎ ב-‎wa-base‎, ‎voice-speech.js‎):
 *   • תוך כדי עבודה — משפט התקדמות מיד ("רגע, בודק…", "שולח…"), בלי שקט על הקו;
 *   • התשובה — בדיבור; כפתורים ← "לאשר?" / "אפשר לומר: …"; תשובה ארוכה — ההתחלה, והמלאה בוואטסאפ;
 *   • אחרי תשובה שאינה שאלה — "מה עוד?";
 *   • עבודה שממשיכה ברקע ומסתיימת כשהשיחה עוד פתוחה ("שלחתי") — נאמרת בשיחה; אחרי הניתוק — בוואטסאפ.
 * בסוף — סיכום בוואטסאפ של מה שבוצע (התשובות שמתחילות ב-✅), ושורה ביומן הבוט.
 *
 * 🤖 השיחה אנושית (‎voice-host.js‎): לפני הבוט — "למה אתה לא מבין אותי?", "תחזור", "לאט", "מי אתה", "זהו, תודה" נענים
 * מיד ובמילים של בן אדם, בלי לעבור בבוט; אחרי הבוט — התשובה בדיבור טבעי, באותו תוכן בדיוק.
 *
 * מי שמחבר את השמע (טלפוניה, דפדפן) קורא ל-‎open‎ ← ‎hear‎ לכל משפט ← ‎end‎, ומקריא את מה ש-‎speak‎ מקבל.
 */
const WaBot = require('./wa-bot');
const { withCall, registerCall, userByPhone, log, sendButtons, sendText, timeGreeting } = require('./wa-base');
const VoiceSpeech = require('./voice-speech');
const VoiceHost = require('./voice-host');
const VoiceReview = require('./voice-review');
const WhatsApp = require('../integrations').Whatsapp;
const Priority = require('../integrations').Priority;
const D = require('../core').Db;

const NOT_REGISTERED = 'שלום, כאן הבוט של משימון. המספר הזה לא רשום במשימון. כדי לעבוד איתי, בקשו ממנהל המערכת להוסיף את הטלפון שלכם בפרופיל. להתראות.';
// "מה עוד?" — לא אותו משפט בכל פעם
const MORES = ['מה עוד?', 'עוד משהו?', 'במה עוד אפשר לעזור?', 'יש עוד משהו?'];
const MORE = MORES[0];
const NOT_OPEN = 'שלום, כאן הבוט של משימון. השיחה הקולית איתי עוד בניסיון, ועדיין לא פתוחה עבורך. בינתיים אפשר לכתוב לי בוואטסאפ. להתראות.';
const FAILED = 'משהו השתבש אצלי. אפשר לנסות שוב?';

const calls = new Map(); // ‎id‎ → השיחה
/** השיחה האחרונה של כל עובד — לחזרה אחרי ניתוק (‎RESUME_MS‎) */
const lastCalls = new Map();
const RESUME_MS = 2 * 60 * 60 * 1000;
let seq = 0;

const firstLine = (text) => String(text ?? '').split('\n').find((l) => l.trim())?.trim() ?? '';
const fileLabel = (name) => String(name ?? 'הקובץ').replace(/\.[a-z0-9]{2,5}$/i, '');

/**
 * 🗂 לאילו חברות בפריוריטי הבוט פתוח בשיחה — ‎voice_call_priority_companies‎ (ברירת מחדל: חברת ההדגמה ‎test11‎, ביקש ישראל
 * 17.12.26 "בהתחלה רק חברת ההדגמה"). ריק — כמו בוואטסאפ. בוואטסאפ עצמו — בלי שינוי.
 */
const callCompanies = () => String(D.getSetting('voice_call_priority_companies', 'test11') ?? '').split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean);
/** הבוט בשיחה — עם גבול הכתיבה לפריוריטי */
const asBot = (call, out, msg, quiet = false) => Priority.withWriteLimit(callCompanies(), () => withCall(sinkOf(call, out, quiet), () => WaBot.handleDirect(msg)), { call: true });
/** שאלות שה-AI ענה עליהן לבד בתור אחד — יותר מזה זו לולאה, ועוצרים */
const MAX_AUTO = 2;

/**
 * מי רשאי להתקשר (ניסיון) — ‎voice_call_users‎: ריק = מנהל המערכת הראשי בלבד · ‎*‎ = כל העובדים · או רשימת מיילים
 * @param {{id: number}} user
 */
function allowed(user) {
  const u = user?.id ? D.get("SELECT role, email FROM users WHERE id = ? AND status = 'active'", user.id) : null;
  if (!u || u.role === 'vendor') return false;
  const rule = String(D.getSetting('voice_call_users', '') ?? '').trim();
  // "כל העובדים" / "כולם" — כמו ‎*‎ (באג 17.12.26: נכתב במילים, כמו בהסבר, ונחסמו כולם — גם מי שכתב)
  if (rule === '*' || /^(?:כל העובדים|כולם|הכל|הכול|all)$/i.test(rule)) return true;
  if (!rule) return u.role === 'superadmin';
  return rule.split(/[\s,;]+/).map((x) => x.toLowerCase()).filter(Boolean).includes(String(u.email ?? '').toLowerCase());
}

/**
 * שיחה חדשה מהמספר ‎phone‎. מספר לא מוכר — ‎{ ok: false, text }‎ (להקריא ולנתק).
 * @returns {{ ok: boolean, text: string, call?: object }}
 */
function open(phone, { speak = null, outgoing = false } = {}) {
  const n = WhatsApp.normalizePhone(phone);
  const user = n ? userByPhone(n) : null;
  if (!user) {
    log({ channel: 'private', chatId: n ? `${n}@c.us` : '', who: String(phone ?? ''), text: '[📞 שיחה]', action: 'voice_call', status: 'denied', result: 'מספר לא מוכר' });
    return { ok: false, text: NOT_REGISTERED };
  }
  // 📞 שיחה יוצאת (‎outgoing‎ — הבוט מתקשר, למשל "תתקשרי לאלכס") — מי שמקבל אותה לא צריך להיות ברשימת "מי יכול להתקשר"
  if (!outgoing && !allowed(user)) {
    log({ channel: 'private', chatId: `${n}@c.us`, userId: user.id, who: user.full_name, text: '[📞 שיחה]', action: 'voice_call', status: 'denied', result: 'לא ברשימת "מי יכול להתקשר" (voice_call_users)' });
    return { ok: false, text: NOT_OPEN };
  }
  const call = {
    id: `${Date.now().toString(36)}${++seq}`, user, phone: n, chatId: `${n}@c.us`,
    buttons: [], asked: false, n: 0, turns: 0, done: [], startedAt: Date.now(), ended: false, speak: null,
    recent: [], log: [], lastBot: '', hangup: false,
    // 🔊 הקול של השיחה — "תדבר מהר יותר", "קול של אישה" משנים אותו (‎VoiceHost.applyVoice‎)
    // 🔊 הקול והקצב שהעובד ביקש בשיחה קודמת
    voice: VoiceHost.applyVoice(D.userPrefs(user.id).callVoice ?? {})
  };
  // ‎speak‎ — לאן נאמר מה שלא בתשובה למשפט (קובץ מהצ׳אט, עבודה ברקע) עד המשפט הראשון
  call.speak = speak;
  calls.set(call.id, call);
  // 📎 מה שהעובד שולח בוואטסאפ בזמן השיחה (קובץ, הודעה) — לשיחה
  call.unregister = registerCall(call.chatId, (msg) => fromChat(call, msg));
  log({ channel: 'private', chatId: call.chatId, userId: user.id, who: user.full_name, text: '[📞 שיחה]', action: 'voice_call', status: 'ok', result: 'השיחה התחילה' });
  /*
   * 🔁 חזרה אחרי ניתוק (17.12.26, ישראל: "ניתקתי, חוזר אחרי 10 דקות — שימשיך מאותו מקום"): עד 30 דקות — השיחה הקודמת
   * בהקשר של ה-AI, האפשרויות שחיכו, והשאלה הפתוחה נשאלת שוב. מה שהבוט עצמו באמצעו (דרישה פתוחה) — ממשיך ממילא.
   */
  const prev = lastCalls.get(user.id);
  lastCalls.delete(user.id);
  // תמיד אותה פתיחה קצרה; השיחה הקודמת — רק בהקשר: "לגבי מה שדיברנו קודם" ← "על המייל או על דרישת הרכש?" (17.12.26)
  // הברכה לפי השעה (ישראל, 17.12.26: בערב - ערב טוב)
  const text = `${timeGreeting()}, במה אפשר לעזור היום?`;
  if (prev && Date.now() - prev.at < RESUME_MS) {
    const min = Math.max(1, Math.round((Date.now() - prev.at) / 60000));
    call.recent = [{ who: 'note', text: `— שיחה קודמת, לפני ${min} דקות —` }, ...prev.recent.filter((x) => x.who !== 'note'), { who: 'note', text: '— השיחה עכשיו —' }];
  }
  remember(call, 'bot', text);
  return { ok: true, call, text };
}

/** השיחה עד כה — להקשר של ה-AI */
/** תמליל השיחה ללימוד (‎voice-review.js‎) — כל מה שנאמר, עד 300 שורות */
function logLine(call, who, text) {
  if (!text || !call.log) return;
  call.log.push({ who, text: String(text).slice(0, 600), at: Date.now() });
  if (call.log.length > 300) call.log.shift();
}

function remember(call, who, text, logAs = who) {
  if (!text) return;
  logLine(call, logAs, text);
  call.recent.push({ who, text: String(text).slice(0, 400) });
  if (call.recent.length > 24) call.recent.shift();
  if (who === 'bot') call.lastBot = text;
}

/** מה שנאמר בשיחה — ל-‎speak‎ של המשפט האחרון (עבודה ברקע מדברת אל השיחה כמו שהיא עכשיו) */
function emit(call, out, text, kind, quiet = false) {
  if (!text || call.ended) return;
  out.push({ text, kind });
  if (kind !== 'progress') { call.asked = /\?\s*$/.test(text); remember(call, 'bot', text); }
  try { if (!quiet) call.speak?.(text, kind); } catch (err) { console.error('[משימון] 📞 הקראה בשיחה נכשלה:', err.message); }
}

/** הבוט בשיחה הזו: מה שנשלח לעובד ← דיבור */
function sinkOf(call, out, quiet) {
  const progressed = new Set();
  return {
    chatId: call.chatId,
    get ended() { return call.ended; },
    async say(message, buttons) {
      if (buttons?.length) call.buttons = buttons;
      const id = `call-${call.id}-${++call.n}`;
      const done = /^\s*✅/.test(String(message ?? ''));
      if (done) call.done.push(firstLine(message).replace(/^\s*✅\s*/, ''));
      // 🎙️ בזמן אמת — מה שהבוט כתב, כטקסט נקי; המודל אומר אותו בקול (בלי שכבת ה-AI של ‎voice‎). ✅ ← ‎kind: 'done'‎ —
      // רק אז המודל אומר שמשהו בוצע (באג 17.12.26: "אמר שהוא שלח לרכש למרות שהוא טרם שלח")
      // הכפתורים — בנפרד (‎options‎): זו השאלה של עכשיו, לא משפט בתוך הטקסט (באג 17.12.26: מהטיוטא נבחר "ב*סיום* —
      // רק המזוהים או לחכות" כאילו זו השאלה, במקום "סיום / פרויקט אחר / ביטול")
      if (call.raw) {
        emit(call, out, VoiceSpeech.plain(message), done ? 'done' : 'bot', quiet);
        if (buttons?.length && out.length) out[out.length - 1].options = buttons.map((b) => VoiceSpeech.plain(b).replace(/[.\s]+$/, '')).filter(Boolean);
        return id;
      }
      const s = await VoiceHost.voice({ message, buttons: buttons ?? [], recent: call.recent, address: call.voice.address });
      // שאלה שלא שייכת לשיחה (תפריט, הכרזה) — ה-AI עונה עליה לבד, והעובד לא שומע אותה
      if (s.answer && (call.auto ?? 0) < MAX_AUTO) { call.autoAnswer = s.answer; call.buttons = []; call.done = call.done.filter((d) => d !== firstLine(message).replace(/^\s*✅\s*/, '')); return id; }
      emit(call, out, s.text, 'reply');
      // יש אפשרויות — זו שאלה, גם כשהמשפט לא נגמר ב-? (ובלי "מה עוד?" אחריה)
      if (buttons?.length) call.asked = true;
      return id;
    },
    progress(emoji) {
      if (call.raw) return;   // בזמן אמת — המודל עצמו אומר "רגע…" כשצריך
      const line = VoiceSpeech.progressLine(emoji);
      if (!line || progressed.has(line)) return;
      progressed.add(line);
      emit(call, out, line, 'progress');
    },
    file(f) {
      emit(call, out, `שלחתי לך בוואטסאפ את הקובץ ${fileLabel(f?.fileName)}.`, 'file', quiet);
    }
  };
}

/**
 * משפט מהעובד. מה שהבוט אומר מגיע ל-‎speak(text, kind)‎ תוך כדי (‎progress‎ / ‎reply‎ / ‎file‎ / ‎prompt‎),
 * וגם חוזר ברשימה בסוף התור.
 * @returns {Promise<Array<{text: string, kind: string}>>}
 */
async function hear(call, said, speak = null) {
  const out = [];
  if (!call || call.ended) return out;
  call.speak = speak;
  call.asked = false;
  const raw = String(said ?? '').trim();
  if (!raw) {
    emit(call, out, 'לא שמעתי. אפשר לחזור על זה?', 'reply');
    return out;
  }
  // תשובה לכפתור ("כן", "השנייה") — ישר לבוט; כל השאר — קודם ה-AI: אולי זה דיבור על השיחה עצמה
  let text = VoiceSpeech.answerFor(raw, call.buttons);
  const lastBot = call.lastBot;
  remember(call, 'user', raw);
  if (text === raw && !VoiceHost.direct(raw)) {
    const f = await VoiceHost.front({ said: raw, recent: call.recent.slice(0, -1), lastBot, address: call.voice.address });
    if (f.voice) { call.voice = VoiceHost.applyVoice(call.voice, f.voice); D.setUserPref(call.user.id, 'callVoice', call.voice); }
    if (f.route === 'host') {
      emit(call, out, f.reply, 'reply');
      if (f.end) call.hangup = true;
      return out;
    }
    if (f.reply) emit(call, out, f.reply, 'host');
    text = f.text;
  }
  call.buttons = [];
  call.turns++;
  call.auto = 0;
  try {
    await asBot(call, out, { phone: call.phone, chatId: call.chatId, id: `call-${call.id}-${++call.n}`, text, kind: 'textMessage', call: true });
    // ה-AI ענה לבוט על שאלה שלא שייכת לשיחה — ממשיכים מיד עם התשובה
    while (call.autoAnswer && !call.ended) {
      const answer = call.autoAnswer;
      call.autoAnswer = null;
      call.auto++;
      log({ channel: 'private', chatId: call.chatId, userId: call.user.id, who: call.user.full_name, text: '[📞 שיחה]', action: 'voice_call', status: 'ok', result: `ה-AI ענה לבד: "${answer}"` });
      await asBot(call, out, { phone: call.phone, chatId: call.chatId, id: `call-${call.id}-${++call.n}`, text: answer, kind: 'textMessage', call: true });
    }
  } catch (err) {
    console.error('[משימון] 📞 משפט בשיחה נכשל:', err.message);
    emit(call, out, FAILED, 'reply');
    return out;
  }
  if (!call.asked && !call.hangup) emit(call, out, MORES[(call.more = (call.more ?? -1) + 1) % MORES.length], 'prompt');
  return out;
}

/**
 * 📎 קובץ או הודעה שהעובד שלח בוואטסאפ בזמן השיחה — עוברים בבוט כמו תמיד (קבלת סחורה קוראת את המסמך, דרישת רכש מצרפת
 * נספח, "שלח את זה במייל לדני" לוקח את הקובץ האחרון), והתשובה נאמרת בשיחה. קובץ — קודם "קיבלתי, רגע אני מסתכל".
 */
async function fromChat(call, msg) {
  const out = [];
  if (call.ended) return out;
  call.asked = false;
  const file = Boolean(msg.file || msg.audio);
  if (msg.file) emit(call, out, `קיבלתי את ${/image/.test(String(msg.file.mime ?? msg.kind ?? '')) || msg.kind === 'imageMessage' ? 'התמונה' : 'הקובץ'}, רגע אני מסתכל…`, 'progress');
  remember(call, 'user', [msg.file ? `[שלח בוואטסאפ: ${msg.file.name || 'קובץ'}]` : '', msg.text ?? ''].filter(Boolean).join(' '));
  try {
    await asBot(call, out, { ...msg, call: true });
  } catch (err) {
    console.error('[משימון] 📞 הודעה מהצ׳אט בזמן שיחה נכשלה:', err.message);
    emit(call, out, FAILED, 'reply');
    return out;
  }
  if (!call.asked && !call.hangup && file) emit(call, out, 'מה לעשות עם זה?', 'prompt');
  return out;
}

// ---------------------------------------------------------------------------
// 🎙️ שיחה בזמן אמת (OpenAI Realtime): המודל שומע ומדבר, והבוט עושה את העבודה דרך הכלים
// ---------------------------------------------------------------------------

/** ההגדרות לשיחה: ההנחיות, הקול והקצב של העובד, והשיחה הקודמת (‎VoiceHost.realtimeSession‎) */
const realtimeSession = (call) => VoiceHost.realtimeSession({ voice: call.voice, recent: call.recent, lessons: VoiceReview.lessonsOf(call.user.id), greeting: timeGreeting(), parallel: call.parallel });

/** 📞 שיחה שנפתחת בהודעה (תשובה למייל שביקשו שאתקשר עליה) — הקול אומר אותה, והיא בהקשר של השיחה */
function intro(call, text) {
  remember(call, 'bot', text);
}

/** 🎙️ מה שנאמר בשיחה בזמן אמת ולא עבר בשרת — העובד (תמלול) והקול — לתמליל הלימוד */
function heard(call, who, text) {
  if (!call || call.ended || !['user', 'voice'].includes(who)) return;
  logLine(call, who, String(text ?? '').trim());
}

/**
 * ‎ask_bot‎ — מה שהעובד אמר, ישר לבוט (כמו ‎hear‎ בלי שכבת ה-AI: המודל כבר הבין). התשובה — הטקסט שהבוט כתב, נקי,
 * עם האפשרויות; המודל אומר אותה בקול. ‎{ lines: [{ text, kind }], hangup }‎.
 */
/*
 * 🎧 מה עובר לבוט: התמלול המדויק (‎heard‎) כשהמודל רק שמע אחרת את אותו משפט; הניסוח של המודל (‎text‎) כשהוא איחד בו
 * דברים שהעובד אמר קודם (באג 17.12.26: "מבואות חיפה, חמישה פטישים" ← "כן, תשקפי לי קודם" — לבוט עבר רק המשפט האחרון,
 * והוא חזר לתפריט). איחוד — לפחות 2 מילים בניסוח שאינן בתמלול האחרון, ושהעובד אמר קודם בשיחה (‎earlier‎).
 */
const tokens = (s) => String(s ?? '').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 1);
function pickSaid(text, heard, earlier = []) {
  const t = String(text ?? '').trim(), h = String(heard ?? '').trim();
  if (!h) return t;
  if (!t) return h;
  const inHeard = new Set(tokens(h));
  const before = new Set(earlier.flatMap(tokens));
  const stem = (w) => w.replace(/^[ולבהמש](?=\S{2,})/, '');
  const said = (w) => before.has(w) || [...before].some((b) => stem(b) === stem(w));
  return tokens(t).filter((w) => !inHeard.has(w) && said(w)).length >= 2 ? t : h;
}

async function botTurn(call, text, heard = '', { quiet = false, research = [] } = {}) {
  const out = [];
  if (!call || call.ended) return out;
  // 🎧 מה שהעובד אמר, מהתמלול המדויק (‎gpt-4o-transcribe‎) — קודם לניסוח של המודל, ששומע פחות טוב (באג 17.12.26,
  // ישראל: "אמרתי את זה בצורה מאוד ברורה")
  const earlier = (call.log ?? []).filter((x) => x.who === 'user' && x.text !== String(heard ?? '').trim()).slice(-6).map((x) => x.text);
  // תוצאות מהאינטרנט הן הקשר לבחירה מפורשת של העובד, והן אינן בקשה בפני עצמן.
  const pointsToResult = /(?:ת?וסיף|ת?כניס|להוסיף|להכניס|צרף)/u.test(heard)
    && /(?:^|\s)(?:זה|הזה|אלה|האלה|אלו|הראשון|השני|השלישי)(?:[.,!?\s]|$)/u.test(heard);
  const t = pickSaid(text, heard, pointsToResult ? [...earlier, ...research] : earlier);
  if (!t) return out;
  call.raw = true;
  call.asked = false;
  call.turns++;
  remember(call, 'user', t, 'to_bot');
  try {
    await asBot(call, out, { phone: call.phone, chatId: call.chatId, id: `call-${call.id}-${++call.n}`, text: t, alt: t === String(text ?? '').trim() ? String(heard ?? '').trim() : String(text ?? '').trim(), kind: 'textMessage', call: true, realtime: true }, quiet);
  } catch (err) {
    console.error('[משימון] 📞 משפט בשיחה (זמן אמת) נכשל:', err.message);
    emit(call, out, FAILED, 'bot', quiet);
  }
  return out;
}

const workTurn = (call, work, text) => Priority.withWriteLimit(callCompanies(), () => WaBot.voiceWorkTurn(call.user, work, text), { call: true });

async function workToChat(call, work, result) {
  const text = `*${work.label}*\n${result.text}`;
  if (result.draft?.kind === 'voice_attachment_choice') {
    await sendText(call.chatId, `${text}\nבשיחה הבאה אפשר לבקש להעביר שוב ולציין את שם הקובץ.`);
    return;
  }
  const question = result.draft ? { owner: 'chat', draft: { ...result.draft, voiceWorkId: `${call.id}:${work.id}` }, awaiting: true } : null;
  if (result.buttons?.length) await sendButtons(call.chatId, text, result.buttons, question);
  else await sendText(call.chatId, text, question);
}

/** ‎set_voice‎ — הקול והקצב שהעובד ביקש; נשמר לשיחות הבאות. מחזיר את ההעדפות החדשות */
function setVoice(call, v = {}) {
  call.voice = VoiceHost.applyVoice(call.voice, v);
  D.setUserPref(call.user.id, 'callVoice', call.voice);
  return call.voice;
}

/*
 * 🎙️ ‎end_call‎ — רק כשהעובד נפרד במילים (באג 17.12.26, ישראל: "הוא ניתק ככה באמצע"): המודל לא מנתק מעצמו — אחרי תקלה,
 * שקט או משפט שלא הובן.
 */
const FAREWELL = /(^|\s)(זהו|ביי|באי|להתראות|סיימתי|סיימנו|תנתק|לנתק|לסיים|סיים את השיחה|יום טוב|לילה טוב|שבוע טוב|נדבר|זה הכל|זה הכול|אין עוד|לא צריך עוד|תודה רבה|תודה)(?=$|[\s.,!?])/;
const mayEnd = (said) => FAREWELL.test(String(said ?? '').trim());

/** סוף השיחה: מה שעוד רץ ברקע — לוואטסאפ; סיכום של מה שבוצע — בוואטסאפ; שורה ביומן (עם הסיבה, כשידועה) */
async function end(call, { reason = '' } = {}) {
  if (!call || call.ended) return;
  call.ended = true;
  calls.delete(call.id);
  call.unregister?.();
  lastCalls.set(call.user.id, { at: Date.now(), recent: call.recent.filter((x) => x.who !== 'note').slice(-12) });
  // 🎓 היו סימני אי-הבנה — לומדים (ברקע; לקח אישי — כבר לשיחה הבאה)
  call.reviewed = VoiceReview.review(call, { reason });
  const sec = Math.round((Date.now() - call.startedAt) / 1000);
  log({ channel: 'private', chatId: call.chatId, userId: call.user.id, who: call.user.full_name, text: '[📞 שיחה]', action: 'voice_call', status: 'ok',
    result: `השיחה הסתיימה · ${sec} שנ׳ · ${call.turns} משפטים · ${call.done.length} פעולות${reason ? ` · ${String(reason).slice(0, 120)}` : ''}` });
  if (!call.done.length) return;
  // רק מה שבוצע — בלי היסטוריית השיחה
  await sendText(call.chatId, `📞 *בשיחה עם הבוט:*\n${call.done.map((d) => `✅ ${d}`).join('\n')}`)
    .catch((err) => console.error('[משימון] 📞 סיכום השיחה לא נשלח:', err.message));
}

const active = () => [...calls.values()];

module.exports = { open, hear, end, active, allowed, callCompanies, botTurn, workTurn, workToChat, setVoice, realtimeSession, mayEnd, heard, pickSaid, intro, NOT_REGISTERED, MORE, MORES };
