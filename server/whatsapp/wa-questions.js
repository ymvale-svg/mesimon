'use strict';
/**
 * ❓ כפתור שזוכר על איזו שאלה הוא עונה (הוחלט 10.11.26, המלצה #1 מהסקירות הליליות).
 *
 * עד עכשיו לחיצה על כפתור פורשה לפי "מה פתוח עכשיו": "קבלת סחורה 📦" על הצעה מהמייל נבלע בקליטה ריקה,
 * ו"כן ✅" על הודעה ישנה אישר את הטיוטה הנוכחית — גם אם היא על משהו אחר לגמרי.
 *
 * עכשיו כל הודעה עם כפתורים נרשמת (לפי המזהה שוואטסאפ נותן לה), עם מי ששאל ("chat" — השיחה הרגילה,
 * "goods_receipt", "purchase_demand") והטיוטה שעליה היא שואלת. לחיצה מגיעה עם מזהה ההודעה שעליה לחצו
 * (‎stanzaId‎), ומשם:
 *   • השאלה היא הפתוחה עכשיו — ממשיכים, ובטוח לשיחה הנכונה (לא נבלעת בקבלת סחורה / דרישת רכש).
 *   • שאלה יזומה (חשבונית מהמייל, תזכורת על מייל) שנדחקה על ידי הודעה אחרת — חוזרת להיות הפתוחה, והתשובה הולכת אליה.
 *   • שאלה שכבר נענתה או שעברה — "השאלה הזו כבר לא פתוחה", ולא מאשרים בטעות משהו אחר.
 *     "לא" / "התעלם" עליה — "בסדר, לא שיניתי כלום" (זה מה שהעובד ביקש).
 * לחיצה בלי מזהה (או על הודעה מלפני השינוי) — כמו קודם.
 */
const D = require('../core').Db;
const Workdays = require('../core').Workdays;

const KEEP = 15;                          // שאלות אחרונות לכל עובד
const TTL_MS = 2 * 24 * 60 * 60 * 1000;   // יומיים
/** שאלות יזומות שבטוח להחזיר: התשובה להן בודקת במסד אם כבר טופלו */
// ‎plain_mail‎ — "מייל מוכן לאישור" שנשלח כשהיה פתוח משהו אחר; אחרי שנענה (גם בטקסט) — ‎markAnsweredKey‎, ולא נשלח פעמיים
const RESTORABLE = new Set(['mail_remind', 'sent_followup', 'plain_mail']);
/** פעולה שאין ממנה חזרה (מייל שנשלח) — חוזרת רק כשעוד לא נענתה; "שינוי דעה" עליה היה שולח פעמיים */
const ONCE = new Set(['plain_mail']);
/** הצעת תשובה למייל בתוקף שעתיים (#171, כמו ‎MAIL_REPLY_TTL_MS‎ ב-‎wa-mail.js‎) */
const MAIL_REPLY_MS = 2 * 60 * 60 * 1000;

const keyOf = (userId) => `wa_questions:${userId}`;
const list = (userId) => { const v = D.getSetting(keyOf(userId), []); return Array.isArray(v) ? v : []; };

/** זהות הטיוטה — בלי חותמות זמן, כדי ש"השאלה" ו"הטיוטה שנשמרה" יזוהו כאותה אחת */
function draftKey(d) {
  if (!d || typeof d !== 'object') return '';
  const { askedAt, ...rest } = d;
  const sorted = (v) => (Array.isArray(v) ? v.map(sorted)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
  return JSON.stringify(sorted(rest));
}

/** הודעה עם כפתורים נשלחה: ‎id‎ — המזהה שוואטסאפ החזיר. ‎awaiting‎ — שאלת כן/לא (ולא תפריט) */
function record(userId, id, { owner = 'chat', draft = null, awaiting = false } = {}, now = Date.now()) {
  if (!userId || !id) return;
  const fresh = list(userId).filter((q) => q.id !== id && now - q.at < TTL_MS);
  D.setSetting(keyOf(userId), [...fresh, { id: String(id), at: now, owner, draft: draft ?? null, key: draftKey(draft), awaiting: Boolean(awaiting), answered: false }].slice(-KEEP));
}

const find = (userId, id) => (id ? list(userId).find((q) => q.id === String(id)) ?? null : null);
/** ההודעה האחרונה עם כפתורים של ‎owner‎ (‎null‎ — אין). תגובה (Reaction) בקבלת סחורה / דרישת רכש נחשבת תשובה רק עליה (#171) */
const latest = (userId, owner) => list(userId).filter((q) => q.owner === owner).at(-1) ?? null;

/** ‎answer‎ — הכפתור שנלחץ: לחיצה אחרת על אותה שאלה ("לא" ואז "קבלת סחורה") היא שינוי דעה, לא כפילות */
function markAnswered(userId, id, answer = '') {
  if (!userId || !id) return;
  D.setSetting(keyOf(userId), list(userId).map((q) => (q.id === String(id) ? { ...q, answered: true, answer: String(answer ?? '').trim() } : q)));
}

/** הטיוטה נסגרה (נענתה, תוקנה, בוטלה) — כל שאלה עליה כבר לא תחזור, גם אם נענתה בטקסט ולא בכפתור */
function markAnsweredKey(userId, key, answer = '') {
  if (!userId || !key) return;
  const all = list(userId);
  if (!all.some((q) => q.key === key && !q.answered)) return;
  D.setSetting(keyOf(userId), all.map((q) => (q.key === key && !q.answered ? { ...q, answered: true, answer: String(answer ?? '').trim() } : q)));
}

/**
 * מה לעשות בלחיצה על כפתור של שאלה בשיחה הרגילה:
 *   'free' — לא שאלת כן/לא (תפריט, "עוד אפשרויות") — כמו קודם
 *   'current' — זו השאלה הפתוחה עכשיו
 *   'restore' — מחזירים אותה:
 *       • שאלה יזומה (חשבונית מהמייל, תזכורת) שעוד לא נענתה — או שנענתה בכפתור אחר (שינוי דעה). התשובה בודקת במסד.
 *       • התראה על מייל ("לשלוח את התשובה?", "לפתוח משימה?") שהמייל שלה עוד לא טופל (‎alertOpen‎) —
 *         גם אם התראה אחרת הגיעה אחריה. אחרי שטופל, היא כבר לא "פתוחה" במסד — ולא נשלח פעמיים.
 *   'closed' — כבר נענתה (אותו כפתור), או שעברה ואי אפשר להחזיר
 */
function decide(q, currentDraft, { text = '', alertOpen = () => false, today = Workdays.todayIL(), now = Date.now() } = {}) {
  if (!q || q.owner !== 'chat' || !q.awaiting || !q.draft) return 'free';
  if (q.draft.voiceWorkId) {
    if (q.answered || now - q.at >= MAIL_REPLY_MS) return 'closed';
    return draftKey(currentDraft) === q.key ? 'current' : 'restore';
  }
  if (draftKey(currentDraft) === q.key) return 'current';
  // 🌙 סיכום הערב ("להעביר למחר?") שנדחק בשאלה אחרת (מייל לאישור) — חוזר כל עוד לא נענה (סקירה 1.12.26), עד סוף היום שאליו
  // מעבירים: לחיצה בבוקר על הסיכום של אמש מעבירה להיום (סקירה 3.12.26 — נענתה "כבר לא פתוחה")
  if (q.draft.kind === 'day_evening') return !q.answered && String(q.draft.to ?? '') >= String(today) ? 'restore' : 'closed';
  if (RESTORABLE.has(q.draft.kind) && (!q.answered || (!ONCE.has(q.draft.kind) && q.answer && q.answer !== String(text ?? '').trim()))) return 'restore';
  if (q.draft.alert && q.draft.suggestionIds?.length && alertOpen(q.draft)) return 'restore';
  // 📬 טיוטת תשובה למייל מהמעבר על המיילים / "זכרת?" שנדחקה ("☀️ מה יש לי היום", תפריט) — חוזרת בתוך שעתיים, כל עוד
  // ההצעה במסד עוד ממתינה (אחרי שליחה / "לא" היא כבר לא — ולא נשלח פעמיים). סקירה 9.12.26: נענתה "כבר לא פתוחה"
  if (q.draft.kind === 'mail_reply' && q.draft.suggestionIds?.length && now - (Date.parse(q.draft.offeredAt) || q.at || 0) < MAIL_REPLY_MS && alertOpen(q.draft)) return 'restore';
  return 'closed';
}

/**
 * על איזו הודעה ענו: מזהה ההודעה עם הכפתורים (בכל צורה שהשירות מחזיר), או ההודעה שצוטטה ("השב").
 * ‎{ id, button }‎ · ‎{ id: '', button: false }‎ כשאין.
 */
function replyToOf(m) {
  for (const [k, v] of Object.entries(m ?? {})) {
    if (!/button|interactive/i.test(k) || !v || typeof v !== 'object') continue;
    const id = v.stanzaId ?? v.quotedMessageId ?? v.contextInfo?.stanzaId;
    if (id) return { id: String(id), button: true };
  }
  const quoted = m?.quotedMessage?.stanzaId ?? m?.extendedTextMessageData?.stanzaId ?? m?.quotedMessage?.idMessage;
  return { id: quoted ? String(quoted) : '', button: false };
}

const CLOSED_TEXT = 'ℹ️ השאלה הזו כבר לא פתוחה, אז לא עשיתי כלום. אם עדיין צריך — כתבו לי מה לעשות.';
/** "לא" / "התעלם" / "ביטול" על שאלה שכבר לא פתוחה — זה בדיוק מה שקרה (כלום), אז עונים כך ולא "לא פתוחה" (סקירה 12.11) */
const CLOSED_NO_TEXT = 'בסדר 👍 לא שלחתי ולא שיניתי כלום.';
const fmtDay = (ymd) => {
  const d = new Date(`${ymd}T12:00:00Z`);
  return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long', day: 'numeric', month: 'numeric' }).format(d);
};

/**
 * מה עונים על לחיצה על שאלה סגורה. "לא" — "לא שיניתי כלום". סיכום ערב שעבר — של איזה יום הוא היה, ומה לכתוב אם עדיין צריך
 * (סקירה 3.12.26: "השאלה כבר לא פתוחה" לא אמר לעובדת כלום).
 */
function closedText(q, { text = '', today = Workdays.todayIL() } = {}) {
  if (isNo(text)) return CLOSED_NO_TEXT;
  if (q?.draft?.kind === 'day_evening' && !q.answered && String(q.draft.to ?? '') < String(today)) {
    const day = fmtDay(q.draft.to);
    return `ℹ️ סיכום הערב הזה הציע להעביר את המשימות ל${day || 'יום שכבר עבר'}, ולכן לא העברתי כלום. אם עדיין צריך — כתבו *להעביר למחר*.`;
  }
  return CLOSED_TEXT;
}

const isNo = (text) => /^(לא|התעלם|ביטול|בטל|עזוב|👎)(?=[\s,.!❌🙈🗑️]|$)/u.test(String(text ?? '').trim());

module.exports = { record, find, latest, markAnswered, markAnsweredKey, decide, closedText, draftKey, replyToOf, isNo, RESTORABLE, CLOSED_TEXT, CLOSED_NO_TEXT };
