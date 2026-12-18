'use strict';
/**
 * בוט הוואטסאפ — החיבור לוואטסאפ, שליחה וכפתורים, מי זה, היומן ושעות הפעילות, ועזרים משותפים לכל הזרימות.
 * פוצל מ-‎wa-bot.js‎ (11.11.26). מייבא רק מהשכבות שמתחתיו: —.
 */
const fs = require('node:fs');
const { AsyncLocalStorage } = require('node:async_hooks');
const Paths = require('../core').Paths;
const D = require('../core').Db;
const Claude = require('../integrations').Claude;
const WhatsApp = require('../integrations').Whatsapp;
const FileLinks = require('./wa-file-links');
const Secrets = require('../core').Secrets;
const Auth = require('../core').Auth;
const Workdays = require('../core').Workdays;
const Gmail = require('../integrations').Gmail;
const Speech = require('../integrations').Speech;
const WaActions = require('./wa-actions');
const WaQuestions = require('./wa-questions');
const WaUi = require('./wa-ui');


const GROUP_SKILL = Paths.skill('whatsapp-group-to-tasks.md');

const CHAT_SKILL = Paths.skill('whatsapp-chat.md');
function chatSkill(channelName) {
  const [shared, ...sections] = fs.readFileSync(CHAT_SKILL, 'utf8').split(/^<!-- channel:(text|call|realtime) -->[ \t]*$/m);
  const section = sections.findIndex((name, i) => i % 2 === 0 && name === channelName);
  if (section < 0) throw new Error(`חסר סעיף ${channelName} בסקיל השיחה`);
  return `${shared.trim()}\n\n${sections[section + 1].trim()}`;
}

const TZ = 'Asia/Jerusalem';

const DAY = 24 * 60 * 60 * 1000;

const KEEP_DAYS = 7;          // כמה זמן נשמרות הודעות קבוצה

const BACKLOG_DAYS = 3;       // בקשירת קבוצה: מנתחים רק את מה שנכתב בימים האחרונים

const CONTEXT_MESSAGES = 15;  // הודעות קודמות שנשלחות להקשר

const BATCH_MAX = 40;         // הודעות חדשות בניתוח אחד

const HISTORY_TURNS = 8;      // שורות שיחה פרטית שנשמרות להקשר


const parseJson = (text, fallback) => { try { return JSON.parse(text); } catch { return fallback; } };


/**
 * פעולות שתלויות ב-api.js — מוזרקות משם. ‎tasks‎: רשימות, סגירה והערה עם
 * הרשאות העובד. ‎mail‎: חיפוש נמען ופתיחת משימת AI — אותן פונקציות של האשף.
 */
const hooks = { createTask: null, listProjectsFor: null, newTaskProjects: null, assignableUserIds: null, assignBlockReason: null, taskTemplates: null, tasks: null, mail: null, files: null };


// ---------------------------------------------------------------------------
// החיבור
// ---------------------------------------------------------------------------

const botRow = () => D.get('SELECT * FROM wa_bot WHERE id = 1');


/** החיבור עם האסימון מפוענח — לשימוש בשרת בלבד */
function channel() {
  const row = botRow();
  if (!row?.instance_id || !row.api_token) return null;
  const token = Secrets.decrypt(row.api_token);
  return token ? { ...row, api_token: token } : null;
}


const isConfigured = () => Boolean(channel());


/** תצוגה ללקוח — בלי האסימון */
function publicStatus() {
  const row = botRow();
  return {
    enabled: Boolean(D.getSetting('wa_bot_enabled', true)),
    ai: Claude.isEnabled(),
    // תמלול הודעות קוליות: הספקים המוגדרים לפי הסדר, ומצב ההשוואה
    speech: Speech.providers(),
    speechCompare: Boolean(D.getSetting('speech_compare', false)),
    connection: row ? {
      apiUrl: row.api_url,
      instanceId: row.instance_id,
      phone: row.phone,
      state: row.state,
      checkedAt: row.checked_at,
      hasToken: Boolean(row.api_token)
    } : null
  };
}


function save({ apiUrl, instanceId, apiToken, phone }) {
  const existing = botRow();
  const token = apiToken ? Secrets.encrypt(String(apiToken).trim()) : existing?.api_token ?? '';
  D.run(
    `INSERT INTO wa_bot (id, api_url, instance_id, api_token, phone, state, created_at)
     VALUES (1, ?, ?, ?, ?, 'unknown', ?)
     ON CONFLICT(id) DO UPDATE SET
       api_url = excluded.api_url, instance_id = excluded.instance_id, api_token = excluded.api_token,
       phone = excluded.phone, state = 'unknown'`,
    String(apiUrl || WhatsApp.DEFAULT_API_URL).trim(),
    String(instanceId ?? '').trim(),
    token,
    WhatsApp.normalizePhone(phone) ?? '',
    D.nowIso()
  );
}


const remove = () => D.run('DELETE FROM wa_bot WHERE id = 1');


/*
 * 🔌 חיבור מחדש — בלי גל הודעות (הוחלט 06.12.26, ישראל: "אם מחברים אותו הוא לא מוציא הודעות רטרואקטיבית, רק קדימה").
 * כשהטלפון של הבוט לא מקושר, Green API מקבל כל ‎sendMessage‎ (ומחזיר מזהה, כאילו נשלחה) ושומר אותה בתור — וברגע
 * שמחברים מחדש הכול יוצא בבת אחת, ווואטסאפ עלול לחסום את המספר. לכן:
 *   • לא מקושר (‎NOT_LINKED‎) — לא שולחים בכלל (‎sendText‎ / ‎sendButtons‎ נכשלים), והסבב היזום לא רץ.
 *   • ברגע החיבור מחדש — מנקים את התור של Green API (‎clearMessagesQueue‎) ואת ‎wa_outbox‎ (מה שנדחה לשעות העבודה).
 *   • הודעה נכנסת ישנה (‎STALE_INCOMING_MS‎) — לא נענית: מה שכתבו לבוט כשהיה מנותק לא מקבל תשובה באיחור.
 */
const NOT_LINKED = new Set(['notAuthorized', 'blocked', 'sleepMode', 'starting', 'yellowCard']);
const STALE_INCOMING_MS = 10 * 60 * 1000;
const NOT_LINKED_ERROR = 'הבוט לא מחובר לוואטסאפ — ההודעה לא נשלחה (ולא נשמרה לשליחה בחיבור)';
const isLinked = () => !NOT_LINKED.has(botRow()?.state ?? 'unknown');

/** החיבור חזר — מה שהצטבר בזמן הניתוק לא יוצא */
function onRelink() {
  const now = D.nowIso();
  D.setSetting('wa_bot_linked_at', now);
  const dropped = D.run('DELETE FROM wa_outbox WHERE created_at <= ?', now).changes;
  console.log(`[משימון] בוט הוואטסאפ חובר מחדש — התור נוקה${dropped ? ` (${dropped} הודעות שנדחו לא יישלחו)` : ''}`);
  const ch = channel();
  if (ch) {
    void Promise.resolve().then(() => WhatsApp.call(ch, 'clearMessagesQueue'))
      .catch((err) => console.error('[משימון] ניקוי תור ההודעות של הבוט נכשל:', err.message));
  }
}

function setState(state) {
  const prev = botRow()?.state ?? 'unknown';
  D.run('UPDATE wa_bot SET state = ?, checked_at = ? WHERE id = 1', state, D.nowIso());
  if (state === 'authorized' && prev !== 'authorized') onRelink();
}

/** הודעה נכנסת שנכתבה לפני יותר מ-‎STALE_INCOMING_MS‎ (בזמן ניתוק) — לא עונים עליה. ‎ts‎ — שניות, כמו ב-Green API */
const staleIncoming = (ts, now = Date.now()) => Boolean(ts) && now - Number(ts) * 1000 > STALE_INCOMING_MS;

/** מצב החיבור מ-Green API, בשקט: תקלת רשת לא משנה את המצב (גם השליחה תיכשל אז — ולא תיכנס לתור) */
async function refreshState(ch = channel()) {
  if (!ch) return;
  try {
    const state = (await WhatsApp.call(ch, 'getStateInstance'))?.stateInstance;
    if (state) setState(state);
  } catch { /* נשאר המצב האחרון */ }
}


/** ‎configure: false‎ — בדיקה בלבד (הבדיקה התקופתית של הסבב), בלי להגדיר מחדש את ה-Instance */
async function checkState({ configure = true } = {}) {
  const ch = channel();
  if (!ch) return { state: 'not_configured' };
  try {
    const state = (await WhatsApp.call(ch, 'getStateInstance'))?.stateInstance ?? 'unknown';
    setState(state);
    if (state === 'authorized' && configure) {
      // הודעות נכנסות, ו-👁 סטטוס של מה שהבוט שלח (נמסרה / נקראה — ‎wa-reads.js‎). בלי ההודעות היוצאות עצמן — הבוט יודע מה כתב.
      // 📞 "שיחה נכנסת" — המספר של מתקשר שהגיע עם ‎…@lid‎ (‎callerOf‎)
      await WhatsApp.call(ch, 'setSettings', { http: 'POST', body: { incomingWebhook: 'yes', incomingCallWebhook: 'yes', outgoingWebhook: 'yes', outgoingMessageWebhook: 'no', outgoingAPIMessageWebhook: 'no' } })
        .catch((err) => console.error('[משימון] הגדרת בוט הוואטסאפ נכשלה:', err.message));
    }
    return { state };
  } catch (err) {
    setState('error');
    return { state: 'error', error: err.message };
  }
}


/** קוד QR לקישור הטלפון של הבוט, כמו בוואטסאפ ווב */
async function qr() {
  const ch = channel();
  if (!ch) throw new Error('הבוט אינו מוגדר');
  const out = await WhatsApp.call(ch, 'qr');
  if (out?.type === 'alreadyLogged') return { linked: true };
  if (out?.type === 'qrCode') return { image: `data:image/png;base64,${out.message}` };
  throw new Error(out?.message || 'לא התקבל קוד QR');
}


/**
 * 📝 Markdown ← עיצוב וואטסאפ (סקירה 16.12.26: תשובות העוזר הגיעו עם "**PO…**", "- " ו-"## …" — "לא כאילו זה באנגלית").
 * ‎**x**‎ / ‎__x__‎ ← ‎*x*‎ · כותרת ‎#‎ ← ‎*כותרת*‎ · שורה שמתחילה ב-‎- ‎ / ‎* ‎ ← "• " · ‎[טקסט](קישור)‎ ← "טקסט קישור" ·
 * יותר משתי שורות ריקות ← אחת. עיצוב וואטסאפ קיים (כוכבית אחת), קישורים וטקסט רגיל — כמו שהם; פעמיים = פעם אחת.
 */
function waFormat(text) {
  if (typeof text !== 'string' || !text) return text;
  return text
    .replace(/\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, '$1 $2')
    .replace(/^[ \t]*#{1,6}[ \t]+(.+?)[ \t]*#*[ \t]*$/gm, (m, h) => `*${h.replace(/^\*+|\*+$/g, '')}*`)
    .replace(/\*\*(?=\S)([^*\n]+?)\*\*/g, '*$1*')
    .replace(/(^|[\s(])__(?=\S)([^_\n]+?)__(?=$|[\s.,:;!?)])/gm, '$1*$2*')
    .replace(/^([ \t]*)[-*][ \t]+(?=\S)/gm, '$1• ')
    .replace(/\n{4,}/g, '\n\n');
}

/*
 * 📞 שיחה קולית (‎wa-call.js‎) — מה שהבוט היה שולח לעובד שבשיחה הולך לשיחה ולא לוואטסאפ: טקסט וכפתורים ← ‎say‎,
 * אימוג'י על ההודעה ("👀 מחפש", "📤 שולח") ← ‎progress‎ (נאמר מיד), קובץ ← ‎file‎ (הוא עצמו יוצא בוואטסאפ).
 * רק לעובד שבשיחה (‎chatId‎) — הודעה לעובד אחר (משימה ששויכה אליו, התראה למנהל) יוצאת בוואטסאפ כרגיל.
 * נגמרה השיחה (‎ended‎) — מה שעוד רץ ברקע חוזר לוואטסאפ.
 */
const callScope = new AsyncLocalStorage();
const callFor = (chatId) => { const c = callScope.getStore(); return c && !c.ended && chatId && c.chatId === chatId ? c : null; };
/** מריץ את ‎fn‎ כשכל מה שנשלח לעובד שבשיחה הולך ל-‎sink‎ (‎{ chatId, ended, say, progress, file }‎) */
const withCall = (sink, fn) => callScope.run(sink, fn);
/*
 * 📎 בזמן שיחה העובד שולח בוואטסאפ קובץ או הודעה ("קח את המסמך שאני מעלה עכשיו") — היא נכנסת לשיחה: ‎wa-call‎ רושם
 * כאן מי בשיחה, והניתוב (‎WaBot.handleDirect‎) מעביר אליו את ההודעה, כדי שהתשובה תיאמר ולא תיכתב.
 */
const callRunners = new Map(); // ‎chatId‎ → ‎(msg) => Promise‎
const registerCall = (chatId, run) => { callRunners.set(chatId, run); return () => { if (callRunners.get(chatId) === run) callRunners.delete(chatId); }; };
const callRunner = (chatId) => callRunners.get(chatId) ?? null;
/** מתוך שיחה — שליחה אמיתית לוואטסאפ (התשובה המלאה כשבדיבור נאמרה רק ההתחלה, סיכום השיחה) */
const outsideCall = (fn) => callScope.exit(fn);

/** מחזיר את מזהה ההודעה (👁 ‎wa-reads.js‎), או ‎null‎. ‎q‎ — שאלה בלי כפתורים (‎{ owner, draft, awaiting }‎): נרשמת כמו הודעה עם כפתורים, כדי ש-👍 עליה יגיע אליה */
async function sendText(chatId, message, q = null) {
  const call = callFor(chatId);
  if (call) return call.say(waFormat(message), null, q);
  const ch = channel();
  if (!ch) return null;
  if (!isLinked()) throw new Error(NOT_LINKED_ERROR);
  message = waFormat(message);
  const sent = await WhatsApp.call(ch, 'sendMessage', { http: 'POST', body: { chatId, message } });
  if (q && sent?.idMessage) {
    const u = userByPhone(String(chatId).replace(/@c\.us$/, ''));
    if (u) WaQuestions.record(u.id, sent.idMessage, q);
  }
  return sent?.idMessage ?? null;
}


/*
 * הודעה עם כפתורי תשובה (Green API ‎sendInteractiveButtonsReply‎: עד 3 כפתורים, כיתוב קצר). הכיתוב של הכפתור הוא
 * התשובה שהבוט מבין, ולכן גם לחיצה שחוזרת כטקסט עובדת. נכשל — ניסיון שני מיד (תקלה רגעית בשירות לא מעלימה את
 * הכפתורים); נכשל שוב — טקסט רגיל, ולא מנסים ‎BUTTONS_OFF_MS‎ (היה שעה — וכל הבוט נשאר בלי כפתורים, 13.12.26).
 * גוף ארוך מ-1000 תווים — הטקסט לבד, והכפתורים בהודעה קצרה אחריו.
 */
const BUTTONS_OFF_MS = 10 * 60 * 1000;
let buttonsOffUntil = 0;

/**
 * ‎q‎ — מי שואל ועל מה (‎{ owner, draft, awaiting }‎): ההודעה נרשמת לפי המזהה שוואטסאפ מחזיר, כדי שלחיצה
 * עליה תגיע לשאלה הזו גם אם בינתיים נפתח משהו אחר (‎wa-questions.js‎)
 */
async function sendButtons(chatId, message, buttons, q = null) {
  const call = callFor(chatId);
  if (call) return call.say(waFormat(message), buttons?.length ? buttons.slice(0, 3) : null, q);
  const ch = channel();
  if (!ch) return null;
  if (!isLinked()) throw new Error(NOT_LINKED_ERROR);
  if (!buttons?.length) return sendText(chatId, message);
  message = waFormat(message);
  // הכפתורים כבויים (נכשלו לאחרונה) — הטקסט, והאפשרויות כשורות, כדי שלא יאבדו
  if (Date.now() < buttonsOffUntil) return sendText(chatId, `${message}\n\n${buttons.slice(0, 3).map((b) => `▫️ ${b}`).join('\n')}`);
  let body = message;
  if (String(message).length > 1000) { await sendText(chatId, message); body = '👇'; }
  const send = () => WhatsApp.call(ch, 'sendInteractiveButtonsReply', { http: 'POST', body: {
    chatId, body,
    buttons: buttons.slice(0, 3).map((t, i) => ({ buttonId: String(i + 1), buttonText: String(t).slice(0, 20) }))
  } });
  try {
    const sent = await send().catch((err) => {
      console.error('[משימון] כפתורים בוואטסאפ נכשלו, ניסיון שני:', err.message);
      return send();
    });
    if (q && sent?.idMessage) {
      const u = userByPhone(String(chatId).replace(/@c\.us$/, ''));
      if (u) WaQuestions.record(u.id, sent.idMessage, q);
    }
    return sent?.idMessage ?? null;
  } catch (err) {
    console.error('[משימון] כפתורים בוואטסאפ לא נשלחו, נשלח טקסט:', err.message);
    buttonsOffUntil = Date.now() + BUTTONS_OFF_MS;
    return sendText(chatId, `${body !== '👇' ? `${message}\n\n` : ''}${buttons.slice(0, 3).map((b) => `▫️ ${b}`).join('\n')}`);
  }
}


/** הכיתוב של כפתור שנלחץ — בכל צורה שהשירות מחזיר (‎buttonsResponseMessage‎, ‎templateButtonReplyMessage‎, ‎interactiveButtons…‎) */
function buttonReplyText(m) {
  for (const [k, v] of Object.entries(m ?? {})) {
    if (!/button|interactive/i.test(k) || !v || typeof v !== 'object') continue;
    for (const f of ['selectedButtonText', 'selectedDisplayText', 'buttonText', 'selectedText', 'titleText', 'title', 'text']) {
      if (typeof v[f] === 'string' && v[f].trim()) return v[f].trim();
    }
  }
  return '';
}


/**
 * ✅ על ההודעה בקבוצה שהפכה למשימה — סימן לכולם שהבקשה נקלטה, בלי לכתוב
 * בקבוצה. ניסיון בלבד: תגובה שנכשלה אינה מבטלת את המשימה.
 */
/*
 * 😀 אימוג'י על ההודעה של העובד במקום הודעות "רגע…" (הוחלט 10.11.26, ישראל):
 *   ✍️ מתמלל · 🤔 חושב · 👀 מחפש · 🧐 קורא מסמך · 📝 מנסח · 📅 ביומן · 📤 שולח · ⏳ עבודה ארוכה ברקע
 *   📥 קיבלתי (מועברות) · ✅ בוצע · 👌 "לא" / "התעלם" · ⚠️ תקלה (ואז גם טקסט קצר)
 * אימוג'י אחד בכל רגע — מתחלף לפי השלב; כשהתשובה מגיעה הוא יורד, או מתחלף ל-✅ כשבוצעה פעולה.
 * ניסיון בלבד: תגובה שנכשלה לא עוצרת כלום.
 */
const currentMsg = new Map(); // ‎userId‎ → ‎{ chatId, id }‎ — ההודעה האחרונה של העובד, שעליה מגיבים
/** ‎userId‎ → ‎{ reaction, replyTo }‎ — האם ההודעה שבטיפול היא תגובה (Reaction) על שאלה: 👎 כתגובה = לא, 👎 כהודעה = שלב אחורה; ‎replyTo‎ — מזהה ההודעה שצוטטה */
const incoming = new Map();

const reacted = new Map();    // ‎messageId‎ → האימוג'י שעליה עכשיו (בלי "להסיר" כשאין מה להסיר)

async function react(ref, emoji) {
  const call = callFor(ref?.chatId);
  if (call) { if (emoji) call.progress(emoji); return; }
  const ch = channel();
  if (!ch || !ref?.id || !ref?.chatId || /^(bot-|mail-goods-|sim)/.test(String(ref.id))) return;
  if ((reacted.get(ref.id) ?? '') === emoji) return;
  if (emoji) reacted.set(ref.id, emoji); else reacted.delete(ref.id);
  if (reacted.size > 500) reacted.delete(reacted.keys().next().value);
  try {
    await WhatsApp.call(ch, 'sendReaction', { http: 'POST', body: { chatId: ref.chatId, idMessage: ref.id, reaction: emoji } });
  } catch { /* רק סימון */ }
}

const reactNow = (userId, emoji) => { void react(currentMsg.get(userId), emoji); };

/** האימוג'י בסוף עבודה ברקע: ✅ כשבוצעה פעולה, ⚠️ בתקלה, אחרת יורד */
const doneEmoji = (text, error = false) => (error ? '⚠️' : /^\s*✅/.test(String(text ?? '')) ? '✅' : '');


/**
 * ✅ על ההודעה בקבוצה: המשימה נפתחה (אישור), או ‎reason: 'rejected'‎ — העובד סימן ✕
 * ("בוצע / לא צריך") על ההצעה במשימון.
 */
async function markDone(messageId, chatId = null, { taskId = null, title = '', by = null, groupName = '', reason = 'approved' } = {}) {
  const chat = chatId ?? D.get('SELECT chat_id FROM wa_messages WHERE message_id = ?', messageId)?.chat_id;
  const entry = { channel: 'group', chatId: chat ?? '', chatName: groupName, userId: by?.id ?? null, who: by?.name ?? '', action: reason, taskId };
  const what = reason === 'rejected' ? `סומנה כבוצע / לא צריך${by?.name ? ` (${by.name})` : ''}: ${title}` : `אושרה ונפתחה: ${title}`;
  const ch = channel();
  if (!ch || !messageId || !chat) {
    log({ ...entry, result: what });
    return;
  }
  try {
    await WhatsApp.call(ch, 'sendReaction', { http: 'POST', body: { chatId: chat, idMessage: messageId, reaction: '✅' } });
    reacted.set(messageId, '✅');
    log({ ...entry, result: `${what} · ✅ על ההודעה` });
  } catch (err) {
    console.error('[משימון] סימון ✅ בקבוצה נכשל:', err.message);
    log({ ...entry, status: 'error', result: `${what} · ה-✅ נכשל: ${err.message}` });
  }
}

/** "ביטול" של ✕ במשימון — ה-✅ יורד מההודעה בקבוצה */
async function unmarkDone(messageId, chatId = null, { title = '', by = null, groupName = '' } = {}) {
  const chat = chatId ?? D.get('SELECT chat_id FROM wa_messages WHERE message_id = ?', messageId)?.chat_id;
  const entry = { channel: 'group', chatId: chat ?? '', chatName: groupName, userId: by?.id ?? null, who: by?.name ?? '', action: 'restored' };
  const ch = channel();
  if (!ch || !messageId || !chat) return;
  try {
    await WhatsApp.call(ch, 'sendReaction', { http: 'POST', body: { chatId: chat, idMessage: messageId, reaction: '' } });
    reacted.delete(messageId);
    log({ ...entry, result: `הדחייה בוטלה, ההצעה חזרה לממתינות: ${title} · ה-✅ הוסר` });
  } catch (err) {
    console.error('[משימון] הסרת ✅ בקבוצה נכשלה:', err.message);
    log({ ...entry, status: 'error', result: `הדחייה בוטלה: ${title} · הסרת ה-✅ נכשלה: ${err.message}` });
  }
}


// ---------------------------------------------------------------------------
// מי זה
// ---------------------------------------------------------------------------

const orgUsers = () => D.all(
  `SELECT u.id, u.full_name, u.phone, d.name AS department FROM users u
     LEFT JOIN departments d ON d.id = u.department_id
    WHERE u.status = 'active' AND u.role <> 'vendor' ORDER BY u.full_name`
);


const PARTICIPANTS_TTL = 6 * 60 * 60 * 1000;


/** מספרי חברי הקבוצה, מ-Green API — נשמרים לכמה שעות. ‎null‎ כשאין דרך לדעת */
async function participantsOf(group) {
  const fresh = group.participants_at && Date.now() - new Date(group.participants_at).getTime() < PARTICIPANTS_TTL;
  if (fresh) return parseJson(group.participants, null);
  const ch = channel();
  try {
    const out = ch ? await WhatsApp.call(ch, 'getGroupData', { http: 'POST', body: { groupId: group.chat_id } }) : null;
    const phones = (out?.participants ?? []).map((p) => String(p.id ?? '').replace(/@c\.us$/, '')).filter(Boolean);
    if (!phones.length) throw new Error('לא התקבלה רשימת משתתפים');
    D.run('UPDATE wa_groups SET participants = ?, participants_at = ? WHERE chat_id = ?', JSON.stringify(phones), D.nowIso(), group.chat_id);
    return phones;
  } catch (err) {
    console.error(`[משימון] רשימת המשתתפים של "${group.name}" לא נטענה:`, err.message);
    // הרשימה הקודמת עדיפה על כלום, גם אם ישנה
    return group.participants_at ? parseJson(group.participants, null) : null;
  }
}


/**
 * מי יכול לקבל הצעה מהקבוצה: רק עובד שהטלפון שלו רשום במשימון ושחבר בקבוצה.
 * בקשה לאדם שאינו כאן אינה משימה במשימון. רשימת החברים לא ידועה — אין למי:
 * אחרת הצעה (ותובנה) מהקבוצה הייתה מגיעה גם למי שאינו חבר בה.
 */
async function candidatesOf(group) {
  const members = await participantsOf(group);
  if (!members) return [];
  return orgUsers().filter((u) => u.phone && members.includes(u.phone));
}


/*
 * 📞 התראת "שיחה נכנסת" של Green API (‎incomingCall‎, מהתור — ‎receiveOne‎ ב-‎wa-bot.js‎): בה המספר של המתקשר (‎from: '9725…@c.us'‎)
 * גם כשחיבור השיחות קיבל רק מזהה ‎…@lid‎ (באג 17.12.26 — ‎lid@92303897169952‎ נדחה). ‎wa-call-line‎ מחכה לה (‎callerOf‎).
 */
const CALL_NOTE_MS = 90 * 1000;
const callNotes = [];
function noteIncomingCall({ id, from, status, at = Date.now() } = {}) {
  if (status && status !== 'offer') return;
  const m = String(from ?? '').match(/^(\d{9,16})@(?:c\.us|s\.whatsapp\.net)$/);
  if (!m) return;
  callNotes.push({ id: String(id ?? ''), phone: m[1], at, used: false });
  while (callNotes.length && Date.now() - callNotes[0].at > CALL_NOTE_MS) callNotes.shift();
  // 📵 הקו תפוס — מי שמתקשר נכנס לתור והבוט חוזר אליו כשהקו מתפנה (‎wa-call-line‎ נרשם; כאן רק מודיעים)
  for (const fn of callNoteHooks) { try { fn({ id: String(id ?? ''), phone: m[1] }); } catch (err) { console.error('[משימון] 📞 התראת שיחה:', err.message); } }
}
const callNoteHooks = [];
/** נרשם להתראות "שיחה נכנסת" (מספר המתקשר) — ‎wa-call-line‎, בשביל "הקו תפוס" */
const onCallNote = (fn) => { callNoteHooks.push(fn); return () => { const i = callNoteHooks.indexOf(fn); if (i >= 0) callNoteHooks.splice(i, 1); }; };
/** מדליק ב-Instance את התראות "שיחה נכנסת" אם כבויות (נקרא כשקו השיחות מתחבר). ‎'on' | 'turned-on' | null‎ */
async function ensureCallNotes() {
  const ch = channel();
  if (!ch) return null;
  const st = await WhatsApp.call(ch, 'getSettings', { http: 'GET' }).catch(() => null);
  if (!st) return null;
  if (st.incomingCallWebhook === 'yes') return 'on';
  const r = await WhatsApp.call(ch, 'setSettings', { http: 'POST', body: { incomingCallWebhook: 'yes' } })
    .catch((err) => { console.error('[משימון] 📞 הדלקת התראות השיחות נכשלה:', err.message); return null; });
  if (r) console.log('[משימון] 📞 הודלקו ב-Green API התראות "שיחה נכנסת" — לזיהוי מתקשרים עם מזהה LID');
  return r ? 'turned-on' : null;
}

/**
 * המספר של השיחה ‎id‎ — מחכה עד ‎waitMs‎ להתראה. ‎'9725…' | null‎
 * בלי התאמה במזהה: רק התראה אחת שהגיעה סביב תחילת השיחה הזו (‎CALL_NOTE_SKEW_MS‎). התראה ישנה (של שיחה אחרת),
 * או שתיים בבת אחת — לא מנחשים: אחרת מתקשר עם מספר חסוי נפתח כעובד שהתקשר קודם (אבטחה, 18.12.26).
 */
const CALL_NOTE_SKEW_MS = 5 * 1000;
async function callerOf(id, { waitMs = 12000, step = 250 } = {}) {
  const start = Date.now();
  const until = start + waitMs;
  for (;;) {
    const fresh = callNotes.filter((n) => !n.used && Date.now() - n.at <= CALL_NOTE_MS);
    const byId = fresh.find((n) => id && n.id === String(id));
    const near = fresh.filter((n) => n.at >= start - CALL_NOTE_SKEW_MS);
    const hit = byId ?? (near.length === 1 ? near[0] : null);
    if (hit) { hit.used = true; return hit.phone; }
    if (Date.now() >= until) return null;
    await new Promise((r) => setTimeout(r, step));
  }
}

/** שיחה שזוהתה בלי ההתראה (מספר / אנשי קשר) או שנדחתה — ההתראות שלה "נוצלו", שלא ישמשו לשיחה אחרת */
function consumeCallNote(phone) {
  const n = WhatsApp.normalizePhone(phone) || String(phone ?? '');
  for (const x of callNotes) if (!x.used && (x.phone === n || x.phone === String(phone ?? ''))) x.used = true;
}

/** עובד לפי מספר וואטסאפ (‎972…‎) — הטלפון בפרופיל נשמר מנורמל */
function userByPhone(phone) {
  const n = WhatsApp.normalizePhone(phone);
  return n ? D.get("SELECT id, full_name FROM users WHERE phone = ? AND status = 'active' AND role <> 'vendor'", n) ?? null : null;
}


/** תיוג בקבוצה מגיע כ-‎@972541234567‎ — מוחלף בשם העובד כשהמספר מוכר */
function resolveMentions(text) {
  return String(text).replace(/@(\d{9,15})/g, (all, digits) => {
    const u = userByPhone(digits);
    return u ? `@${u.full_name}` : all;
  });
}


// ---------------------------------------------------------------------------
// קליטה
// ---------------------------------------------------------------------------

/** הקובץ האחרון שהעובד שלח ולא נקלט — ל"קבלת סחורה" שנכתבת אחריו (עד 15 דקות) */
const recentFiles = new Map();


// ---------------------------------------------------------------------------
// קבוצה → הצעות משימה
// ---------------------------------------------------------------------------

function localDate(date = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'long'
  }).formatToParts(date).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}`, weekday: p.weekday };
}

/**
 * ברכה לפי השעה (ישראל, 17.12.26): 01:00–12:00 "בוקר טוב", 12:00–17:00 "צהריים טובים", 17:00–01:00 "ערב טוב".
 */
function timeGreeting(date = new Date()) {
  const h = Number(localDate(date).time.slice(0, 2));
  return h >= 1 && h < 12 ? 'בוקר טוב' : h >= 12 && h < 17 ? 'צהריים טובים' : 'ערב טוב';
}



// ---------------------------------------------------------------------------
// יומן ושעות פעילות
// ---------------------------------------------------------------------------

const LOG_DAYS = 90;


/** שורה ביומן הבוט. יומן שנכשל אינו עוצר את הבוט */
function log(entry) {
  try {
    D.run(
      `INSERT INTO wa_log (at, channel, chat_id, chat_name, user_id, who, text, action, result, status, task_id, reply, forwarded)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      D.nowIso(), entry.channel, entry.chatId ?? '', String(entry.chatName ?? '').slice(0, 200), entry.userId ?? null,
      String(entry.who ?? '').slice(0, 120), String(entry.text ?? '').slice(0, 1000), entry.action ?? '',
      String(entry.result ?? '').slice(0, 1000), entry.status ?? 'ok', entry.taskId ?? null,
      String(entry.reply ?? '').slice(0, 4096), entry.forwarded ? 1 : 0
    );
  } catch (err) {
    console.error('[משימון] יומן הבוט:', err.message);
  }
}


function readLog({ channel = '', status = '', userId = 0, chatId = '', q = '', before = 0, limit = 100 } = {}) {
  const where = ['1=1'];
  const params = [];
  if (channel) { where.push('l.channel = ?'); params.push(channel); }
  if (status) { where.push('l.status = ?'); params.push(status); }
  if (userId) { where.push('l.user_id = ?'); params.push(Number(userId)); }
  if (chatId) { where.push('l.chat_id = ?'); params.push(chatId); }
  if (q) { where.push('(l.text LIKE ? OR l.result LIKE ? OR l.who LIKE ?)'); params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (before) { where.push('l.id < ?'); params.push(Number(before)); }
  return D.all(
    `SELECT l.* FROM wa_log l WHERE ${where.join(' AND ')} ORDER BY l.id DESC LIMIT ?`,
    ...params, Math.min(200, Number(limit) || 100)
  ).map((r) => ({
    id: r.id, at: r.at, channel: r.channel, chatId: r.chat_id, chatName: r.chat_name, userId: r.user_id,
    who: r.who, text: r.text, action: r.action, result: r.result, status: r.status, taskId: r.task_id,
    reply: r.reply ?? '', forwarded: Boolean(r.forwarded)
  }));
}


/** סיכום היום למסך הניהול */
function todayStats() {
  const since = new Date(Date.now() - DAY).toISOString();
  const count = (sql, ...p) => D.get(`SELECT COUNT(*) c FROM wa_log WHERE at >= ? AND ${sql}`, since, ...p).c;
  return {
    privateMessages: count("channel = 'private'"),
    tasksOpened: count("action IN ('create_task', 'approved') AND status = 'ok' AND task_id IS NOT NULL"),
    suggestions: count("channel = 'group' AND action = 'group_task'"),
    unclear: count("status IN ('unclear', 'error')")
  };
}


/**
 * האם הבוט שולח עכשיו. בשבת (מערב שישי עד מוצאי שבת) ומחוץ לשעות שנקבעו —
 * לא. הודעות פרטיות שמגיעות אז נשמרות ונענות כשהחלון נפתח.
 */
function inHours(date = new Date()) {
  const t = localDate(date);
  if (D.getSetting('wa_shabbat', true)) {
    if (t.weekday === 'Friday' && t.time >= '15:00') return false;
    if (t.weekday === 'Saturday' && t.time < '20:30') return false;
  }
  const m = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(String(D.getSetting('wa_hours', '') ?? '').trim());
  if (!m) return true;
  const [, from, to] = m;
  return from <= to ? t.time >= from && t.time < to : t.time >= from || t.time < to;
}


/*
 * 🕗 הודעות יזומות — רק בשעות העבודה (הוחלט 11.11.26, ישראל: "תרכז את כל ההודעות היזומות רק לשעות העבודה, 8–5.
 * 8:15 ההודעה הראשונה של הבוקר, 5 ההודעה האחרונה — מה נשאר לך למחר — וזהו"):
 *   • בימי העבודה של העובד (‎Workdays.isWorkDay‎), 08:15–17:00 (‎wa_proactive_hours‎). הראשונה — סיכום הבוקר
 *     ב-08:15; האחרונה — סיכום סוף היום ב-17:00 (לו בלבד ‎DIGEST_GRACE_MIN‎ דקות, שלא ייפול בין שני סבבים).
 *   • מחוץ להן — שום הצעה, תזכורת או הודעה על מייל. הודעה שחייבת להגיע ("קיבלת משימה") — נשמרת לבוקר.
 *   • חוץ מזה: תשובה למי שפנה לבוט, תשובה שהוא ביקש וחיכה לה (‎deliver‎), ותזכורת שהוא ביקש בעצמו בשעה שקבע.
 */
const PROACTIVE_HOURS = '08:15-17:00';

const DIGEST_GRACE_MIN = 30;

const plusMin = (hhmm, n) => { const [h, m] = hhmm.split(':').map(Number); const t = Math.min(h * 60 + m + n, 24 * 60 - 1); return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };


/** אפשר לשלוח עכשיו הודעה יזומה? ‎userId‎ — גם יום העבודה שלו; ‎graceMin‎ — לסיכום סוף היום */
function workHours(userId = null, { graceMin = 0, date = new Date() } = {}) {
  if (!inHours(date)) return false;
  const t = localDate(date);
  const m = /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(String(D.getSetting('wa_proactive_hours', PROACTIVE_HOURS) || PROACTIVE_HOURS).trim())
    ?? /^(\d{2}:\d{2})-(\d{2}:\d{2})$/.exec(PROACTIVE_HOURS);
  if (!(t.time >= m[1] && t.time < plusMin(m[2], graceMin))) return false;
  if (userId == null) return true;
  try { return Workdays.isWorkDay(userId, t.date); } catch { return true; }
}

const firstName = (name) => String(name ?? '').trim().split(/\s+/)[0] ?? '';


const LETTERS = ['א', 'ב', 'ג', 'ד', 'ה'];


const usableClosure = (c) => Boolean(c && !c.dismissed && ['contact', 'assign', 'self'].includes(c.kind));


/** הצעה עם אנשים נוספים, ספק, פנייה החוצה או אזהרה — רק אחרי מבט באפליקציה */
const needsLook = (d) => Boolean(d.people?.length || d.ambiguous?.length || d.warning || d.aiRequest);


/*
 * ☀️ "היום" בוואטסאפ — "מה דורש ממך היום" (הוחלט 10.11.26, ישראל: "ההצעות, התובנות, המשימות — לא יעיל, לא
 * פרודוקטיבי. לאשר א', לדחות — זה לא מעניין אותי"):
 *   • יומן — רק פגישות ואירועים של ממש (בלי "משרד", "יום ארוך": ‎Calendar.isDayStatus‎).
 *   • 🔥 רשימה אחת: משימות באיחור ולהיום, הצעות מהמייל ומהוואטסאפ, ומיילים שמחכים לתשובה (התובנות "דורש
 *     ממך") — מדורגת לפי דחיפות, 3 הראשונות בהודעה, בלי כפילויות ובלי כותרות נפרדות.
 *   • [לעבור עליהם 👉] — פריט אחר פריט, עם כפתורים שמתאימים לסוגו (‎walkText‎ / ‎walkButtons‎). בלי "אשר א".
 */
const WALK = Object.freeze({
  start: 'לעבור עליהם 👉', next: 'הבא ⏭️', done: 'סיימתי ✅', tomorrow: 'למחר ➡️',
  task: 'למשימה ✅', handle: 'לטפל 💡', ignore: 'להתעלם 🙈', reply: 'לענות ✍️', approve: 'מאשר ✅'
});


/**
 * הודעה ארוכה מדי לוואטסאפ — מתפצלת בין פסקאות, ובפסקה ארוכה מדי — בין שורות.
 * טהורה.
 */
/** בתוך תשובה — "כאן מתחילה הודעה חדשה" (למשל הודעת פתיחה ואחריה המייל הראשון). ‎splitMessage‎ מפצל לפיו */
const MSG_BREAK = '\f';

function splitMessage(text, max = 3500) {
  const t = String(text ?? '');
  if (t.includes(MSG_BREAK)) return t.split(MSG_BREAK).map((x) => x.trim()).filter(Boolean).flatMap((x) => splitMessage(x, max));
  if (t.length <= max) return [t];
  const parts = [];
  let cur = '';
  const push = (chunk, sep) => {
    if (cur && cur.length + sep.length + chunk.length > max) {
      parts.push(cur);
      cur = '';
    }
    cur = cur ? `${cur}${sep}${chunk}` : chunk;
  };
  // שורה ארוכה מהמקסימום — בחלקים משלה, נחתכת ברווח (או באמצע, כשאין רווח סביר); שום תו לא אובד
  const pushLong = (ln) => {
    if (cur) parts.push(cur);
    let rest = ln;
    while (rest.length > max) {
      let cut = rest.lastIndexOf(' ', max);
      if (cut < max / 2) cut = max;
      parts.push(rest.slice(0, cut));
      rest = rest[cut] === ' ' ? rest.slice(cut + 1) : rest.slice(cut);
    }
    cur = rest;
  };
  for (const para of t.split('\n\n')) {
    if (para.length <= max) push(para, '\n\n');
    else for (const ln of para.split('\n')) (ln.length > max ? pushLong(ln) : push(ln, '\n'));
  }
  if (cur) parts.push(cur);
  return parts;
}


// ---------------------------------------------------------------------------
// מייל לאיש קשר
// ---------------------------------------------------------------------------

const PICK_SHOWN = 8;


/**
 * עד 3 נמענים — כפתור לכל אחד (יומן 17.12.26: "השיבו במספר" נתקע בשיחה קולית). הכיתוב — השם; שמות זהים — עם החברה / המייל.
 * יותר מ-3 — ‎[]‎ (רשימה ושם מלא).
 */
function pickButtons(candidates) {
  if (candidates.length < 2 || candidates.length > 3) return [];
  const names = candidates.map((c) => c.name || c.email || '');
  const full = new Set(names).size === names.length ? names : candidates.map((c) => [c.name, c.organization || c.email].filter(Boolean).join(' · '));
  const btns = WaUi.labels(full);
  return new Set(btns).size === btns.length ? btns : [];
}

function pickText(name, candidates) {
  const shown = candidates.slice(0, PICK_SHOWN);
  const buttons = pickButtons(candidates).length > 0;
  return [
    `מצאתי ${candidates.length > PICK_SHOWN ? `${candidates.length}` : shown.length} בשם "${name}". למי מהם?`,
    ...shown.map((c, i) => `${i + 1}. ${c.name}${c.organization ? ` · ${c.organization}` : ''}${c.type === 'user' ? ' · עובד/ת בארגון' : c.email ? ` · ${c.email}` : ''}`),
    candidates.length > PICK_SHOWN ? `ועוד ${candidates.length - PICK_SHOWN} — כתבו שם מלא או את שם החברה.` : null,
    '',
    buttons ? 'בחרו בכפתור, או כתבו שם מלא.' : 'השיבו במספר, או כתבו שם מלא.'
  ].filter((l) => l !== null).join('\n');
}


/** אין חתימה ב-Gmail — שורה קצרה בטיוטה, כדי שלא יגלו את זה רק אחרי השליחה */
const NO_SIGNATURE_LINE = {
  none: '⚠️ _המייל ייצא בלי חתימה: אין חתימה ב-Gmail (חתימה ב-Outlook בלבד לא מספיקה). בינתיים יתווסף השם שלך._',
  no_read: '⚠️ _המייל ייצא בלי חתימה: חסרה הרשאת קריאה ל-Gmail — התחברו מחדש באפליקציה. בינתיים יתווסף השם שלך._'
};

const signatureLine = (p) => (p.signature ? '✍️ _+ החתימה שלך מ-Gmail_' : NO_SIGNATURE_LINE[p.noSignature] ?? null);


async function signatureFields(userId) {
  const info = await Gmail.signatureInfo(userId);
  return { signature: info.state === 'ok', noSignature: info.state === 'ok' ? null : info.state };
}


/**
 * מתחת לטיוטה מ"💡 פתרון לבעיה": להחליף ערוץ ("בוואטסאפ" / "במייל") או
 * לפנות לאחר מהחלופות ("2"). רק מה שאפשר באמת — ערוץ שלא מחובר לא מוצע.
 */
function solveAlternatives(p) {
  if (!p.solve) return '';
  const out = [];
  if (p.contact.type !== 'user') {
    if (p.channel === 'whatsapp' && p.solve.can?.email) out.push('*במייל* — אותה פנייה במייל');
    if (p.channel !== 'whatsapp' && p.solve.can?.whatsapp) out.push('*בוואטסאפ* — אותה פנייה בוואטסאפ');
  }
  (p.solve.options ?? []).forEach((o, i) => {
    if (o.contact.name === p.contact.name && (o.contact.email || o.contact.phone) === (p.contact.email || p.contact.phone)) return;
    out.push(`*${i + 1}* — לפנות ל${o.contact.name}${o.why ? ` (${o.why})` : ''} במקום`);
  });
  return out.length ? `🔀 ${out.join('\n🔀 ')}` : '';
}


function emailText(p) {
  const colleague = p.contact.type === 'user';
  const wa = p.channel === 'whatsapp';
  const lines = wa ? [
    `💬 *הודעת וואטסאפ ל${p.contact.name}* · ${p.contact.mobile || p.contact.phone}`,
    '',
    p.draft.body.slice(0, 2500)
  ] : [
    `✉️ *טיוטה ל${p.contact.name || p.contact.email}*${p.contact.email ? ` <${p.contact.email}>` : ''}${colleague ? ' · 👤 עובד/ת בארגון' : ''}`,
    `*נושא:* ${p.draft.subject}`,
    p.replyThread ? `↩️ *בהמשך לשרשור* "${p.replyThread.subject}" — לא כמייל חדש. _("מייל חדש" — אם לא)_` : null,
    '',
    p.draft.body.slice(0, 2500),
    // החתימה עצמה מ-Gmail — לא מוצגת כאן במלואה, רק שהיא תצורף (או שאין)
    colleague ? null : signatureLine(p)
  ].filter((l) => l !== null);
  if (!colleague && p.cc?.length) {
    lines.splice(1, 0, `📎 *בהעתק:* ${p.cc.map((c) => (c.name ? `${c.name} <${c.email}>` : c.email)).join(', ')}`);
  }
  // בשרשור היו עוד אנשים, והם לא בהעתק — אפשר לצרף ב"לכולם"
  const others = (!colleague && p.replyThread ? p.threadPeople ?? [] : []).filter((x) => !(p.cc ?? []).some((c) => c.email === x.email));
  if (others.length) lines.push('', `👥 בשרשור יש עוד ${others.length === 1 ? 'אחד' : others.length} (${others.slice(0, 3).map((x) => x.name || x.email).join(', ')}${others.length > 3 ? '…' : ''}) — לא בהעתק. *לכולם* — לצרף אותם.`);
  // שם להעתק שלא ברור למי הכוונה — שואלים, ולא שולחים עותק לאדם הלא נכון
  for (const a of (!colleague && p.ccAsk) || []) {
    lines.push('', a.options.length
      ? `❓ *בהעתק — למי התכוונת ב"${a.name}"?*\n${a.options.map((o, i) => `${i + 1}. ${o.name} <${o.email}>${o.org ? ` · ${o.org}` : ''}`).join('\n')}\nכתבו למשל: *בהעתק ${a.options[0].name}*`
      : `❓ *לא מצאתי את "${a.name}" באנשי הקשר* — כתבו את כתובת המייל שלו/ה לשים בהעתק, או *בלי ${a.name}*.`);
  }
  if (p.suggestions.length) {
    lines.push('', '💡 *מההתכתבות האחרונה — אולי להוסיף:*', ...p.suggestions.map((x, i) => `${i + 1}. ${x}`));
  }
  if (p.notes) lines.push('', `ℹ️ ${p.notes}`);
  const alt = solveAlternatives(p);
  if (alt) lines.push('', alt);
  lines.push('', wa
    ? `לשלוח בוואטסאפ מהמספר שלך? השיבו *כן*, כתבו מה לתקן, או *ביטול*.`
    : colleague
    ? `לשלוח במייל? השיבו *כן*. *במשימון* — במקום מייל, משימה שתשויך ל${firstName(p.contact.name) || 'עובד'} במשימון. אפשר גם לכתוב מה לתקן, או *ביטול*.`
    : `לשלוח? השיבו *כן*, כתבו מה לתקן${p.suggestions.length ? ', או "תוסיף את 1"' : ''}. *ביטול* — לא לשלוח.`);
  // 🌐 תרגום הטיוטה — "באנגלית" / "בערבית" הוא תיקון כמו כל תיקון
  if (!colleague) lines.push('_🌐 לתרגם: "באנגלית" · "בערבית"_');
  return lines.join('\n');
}


const appRoot = () => String(D.getSetting('public_url', '') || process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');

/**
 * 📄 שליחת קובץ לעובד: קודם בקישור זמני מהשרת שלנו (‎sendFileByUrl‎ — ההעלאה לשרת ה-media של Green API נתקעת מאז 9.12,
 * ‎wa-file-links.js‎), ואם זה נכשל או שאין כתובת ציבורית — בהעלאה, כמו קודם.
 */
async function sendFileTo(ch, chatId, file) {
  const root = appRoot();
  if (root && /^https:\/\//.test(root) && file?.buf) {
    try {
      const token = FileLinks.put(file);
      return await WhatsApp.call(ch, 'sendFileByUrl', { http: 'POST', body: { chatId, urlFile: FileLinks.urlOf(root, token, file.fileName), fileName: file.fileName || 'file', ...(file.caption ? { caption: file.caption } : {}) } });
    } catch (err) {
      console.error('[משימון] שליחת קובץ בקישור נכשלה — מנסה בהעלאה:', err.message);
    }
  }
  return WhatsApp.sendFile(ch, chatId, file);
}

const taskLink = (id) => {
  const root = appRoot();
  return root ? `${root}/?task=${id}` : null;
};


/** מי מקבל פנייה על מייל חדש: בוט פעיל, הפעולה מופעלת לו, טלפון, Gmail מחובר, ולא כיבה לעצמו */
function mailAlertUsers() {
  if (!D.getSetting('wa_bot_enabled', true) || !isConfigured() || !WaActions.byKey('mail_alert')?.enabled || !inHours()) return [];
  return orgUsers().filter((u) => {
    if (!u.phone || !workHours(u.id) || D.userPrefs(u.id)?.botPrefs?.mailAlert === false || !Gmail.boxesOf(u.id, 'mail').length) return false;
    const actor = Auth.loadActor('user', u.id);
    return Boolean(actor && WaActions.allowed(actor, 'mail_alert'));
  }).map((u) => u.id);
}


/*
 * מי מטפל בהודעה פרטית — ‎handleDirect‎ של ‎wa-bot.js‎, שנרשם בטעינה (‎onDirect‎).
 * כך זרימה בשכבה נמוכה (קבלת סחורה ממייל, דרישת רכש, ניסיון חוזר) מכניסה הודעה לתור של העובד בלי לייבא את הניתוב.
 */
let directHandler = () => { throw new Error('הבוט עוד לא נרשם לטיפול בהודעות (wa-bot.js)'); };
function onDirect(fn) { directHandler = fn; }

/** הודעה מדומה לתור של העובד (אחרי התשובה הנוכחית) — "קבלת סחורה" עם קובץ, "דרישת רכש …" */
function enqueueAs(userId, m) {
  const u = D.get('SELECT phone FROM users WHERE id = ?', userId);
  if (!u?.phone) return;
  const msg = { chatId: `${u.phone}@c.us`, phone: u.phone, kind: 'textMessage', forwarded: false, audio: null, file: null, id: `bot-${Date.now()}`, ...m };
  const prev = chains.get(msg.phone) ?? Promise.resolve();
  const next = prev.then(() => directHandler(msg))
    .catch((err) => console.error('[משימון] הודעה פנימית לבוט נכשלה:', err.message))
    .finally(() => { if (chains.get(msg.phone) === next) chains.delete(msg.phone); });
  chains.set(msg.phone, next);
  return next;
}


/*
 * הודעות פרטיות מטופלות מיד, בשרשרת נפרדת לכל עובד: הודעות של אותו עובד —
 * לפי הסדר; של עובדים שונים — במקביל, כך שתשובה ארוכה לאחד אינה מעכבת אחר.
 */
const chains = new Map();

/**
 * 🫥 סימני כיוון ורווחים באפס רוחב (‎U+200B…U+200F‎, ‎U+202A…U+202E‎, ‎U+2066…U+2069‎, ‎U+FEFF‎) — וואטסאפ מוסיף אותם סביב
 * מספר שהועתק מאנשי הקשר, והם שוברים את זיהוי הפקודות (סקירה 15.12.26). יורדים מכל הודעה פרטית לפני הניתוב.
 */
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const stripInvisible = (text) => String(text ?? '').replace(INVISIBLE, '');

module.exports = {
  timeGreeting, noteIncomingCall, onCallNote, callerOf, consumeCallNote, ensureCallNotes, stripInvisible, waFormat, appRoot, sendFileTo, withCall, outsideCall, callFor, registerCall, callRunner, BACKLOG_DAYS, isLinked, NOT_LINKED, refreshState, staleIncoming, BATCH_MAX, buttonReplyText, candidatesOf, chains, channel, chatSkill, checkState, CONTEXT_MESSAGES, currentMsg, incoming, DAY, DIGEST_GRACE_MIN, doneEmoji, emailText, enqueueAs, firstName, GROUP_SKILL, HISTORY_TURNS, hooks, inHours, isConfigured, KEEP_DAYS, LETTERS, localDate, log, LOG_DAYS, mailAlertUsers, markDone, MSG_BREAK, needsLook, onDirect, orgUsers, parseJson, PICK_SHOWN, pickButtons, pickText, publicStatus, qr, react, reactNow, readLog, recentFiles, remove, resolveMentions, save, sendButtons, sendText, setState, signatureFields, signatureLine, splitMessage, taskLink, todayStats, TZ, unmarkDone, usableClosure, userByPhone, WALK, workHours
};
