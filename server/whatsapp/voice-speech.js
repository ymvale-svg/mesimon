'use strict';
/**
 * 📞 תשובות הבוט בדיבור — "אפיון — שיחה קולית עם הבוט.md".
 *
 * הבוט כותב לוואטסאפ: אימוג'י, *הדגשה*, רשימות, קישורים וכפתורים. בשיחה קולית כל אלה הופכים למשפט שאפשר להגיד:
 *   • ‎toSpeech‎ — הטקסט לדיבור: בלי עיצוב ואימוג'י, כפתורים ← שאלה ("אפשר לומר: חדרה, עפולה, או פרויקט אחר"),
 *     ותשובה ארוכה ← ההתחלה, ו"את הפרטים המלאים שלחתי לך בוואטסאפ" (‎full: true‎ — מי שקורא שולח את המלא).
 *   • ‎progressLine‎ — האימוג'י שהבוט שם על ההודעה תוך כדי עבודה (👀 מחפש, 📤 שולח…) ← משפט שנאמר מיד, כדי שלא
 *     יהיה שקט על הקו בזמן שהפעולה רצה.
 *   • ‎answerFor‎ — מה שהעובד אמר ← הכיתוב של הכפתור שהוא התכוון אליו ("כן" ← "כן ✅", "השנייה" ← הכפתור השני),
 *     כדי שהתשובה תגיע לזרימה בדיוק כמו לחיצה.
 * טהור — בלי מסד ובלי רשת.
 */
const WaUi = require('./wa-ui');

/** תשובה מעל זה — ההתחלה בדיבור, והמלא בוואטסאפ */
const MAX_SPOKEN = 320;
const CUT_AT = 220;

/*
 * האימוג'י של הבוט (‎wa-base.js‎, "אימוג'י על ההודעה של העובד") ← מה נאמר בשיחה. מה שלא כאן (✍️ מתמלל, ✅ בוצע,
 * ⚠️, 👌) — לא נאמר: התשובה עצמה תגיד את זה מיד.
 */
const PROGRESS = Object.freeze({
  '🤔': 'רגע, אני חושב…',
  '👀': 'רגע, בודק…',
  '🧐': 'קורא את המסמך…',
  '📝': 'מנסח…',
  '📅': 'בודק ביומן…',
  '📤': 'שולח…',
  '⏳': 'זה ייקח רגע, אני על זה…',
  '🔊': 'רגע…'
});

const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u{FE0F}\u{200D}\u{20E3}]/gu;
const URL = /https?:\/\/\S+/g;

const stripEmoji = (s) => String(s ?? '').replace(EMOJI, '').replace(/[ \t]{2,}/g, ' ').trim();

/** משפט: שורה שלא נגמרת בסימן פיסוק מקבלת נקודה, כדי שההקראה תעצור בין שורות */
const sentence = (line) => (/[.!?:,…]$/.test(line) ? line : `${line}.`);

/** הטקסט עצמו — בלי עיצוב וואטסאפ, אימוג'י, קישורים ו"🎙 שמעתי" (בשיחה העובד שומע את עצמו) */
function plain(text) {
  const lines = String(text ?? '')
    .replace(/^\s*🎙\s*\*?שמעתי:?\*?\s*"[^"\n]*"\s*$/m, '')
    .replace(URL, '')
    .replace(/[*_~`]/g, '')
    .split('\n')
    .map((l) => stripEmoji(l.replace(/^\s*(?:[•▫️◽▪️·-]|\d+[.)])\s+/u, '')).replace(/^[:\-–|]+\s*/, '').replace(/\(\s*\)/g, '').trim())
    .filter((l) => l && /[\p{L}\p{N}]/u.test(l));
  return lines.map(sentence).join(' ').replace(/\s+([.,!?:])/g, '$1').replace(/\.{2,}/g, '.').trim();
}

const YES_CORE = /^(כן|מאשר|מאשרת|אישור)/;
const NO_CORE = /^לא$/;
const CANCEL_CORE = /^(ביטול|כן,? לבטל)/;

/** הכפתורים ← משפט: כן / לא ← "לאשר?" (אם הטקסט לא כבר שואל); אפשרויות ← "אפשר לומר: א, ב, או ג" */
function buttonsLine(spoken, buttons) {
  const cores = (buttons ?? []).map((b) => stripEmoji(b).replace(/…$/, '')).filter(Boolean);
  if (!cores.length) return '';
  const confirmOnly = cores.every((c) => YES_CORE.test(c) || NO_CORE.test(c) || CANCEL_CORE.test(c));
  if (confirmOnly) return /\?\s*$/.test(spoken) ? '' : 'לאשר?';
  const list = cores.length === 1 ? cores[0] : `${cores.slice(0, -1).join(', ')}, או ${cores[cores.length - 1]}`;
  return `אפשר לומר: ${list}.`;
}

/** חיתוך בגבול משפט, לפני ‎CUT_AT‎ */
function cut(text) {
  const parts = text.match(/[^.!?]+[.!?]+\s*/g) ?? [text];
  let out = '';
  for (const p of parts) {
    if ((out + p).length > CUT_AT && out) break;
    out += p;
  }
  return out.length > CUT_AT ? `${out.slice(0, CUT_AT).replace(/\s+\S*$/, '')}…` : out.trim();
}

/**
 * ‎{ text, full }‎ — מה לומר. ‎full‎ — התשובה קוצרה: את המלאה יש לשלוח בוואטסאפ.
 * @param {string} text  התשובה כפי שהייתה נשלחת לוואטסאפ
 * @param {string[]} [buttons]
 */
function toSpeech(text, buttons = []) {
  let spoken = plain(text);
  let full = false;
  if (spoken.length > MAX_SPOKEN) {
    // ארוך — העיקר בלבד; לא שולחים את המלא לוואטסאפ: הצ'אט מקבל רק מה שבוצע (17.12.26, ישראל: "הבוט לא חייב לשקף את השיחה")
    spoken = `${cut(spoken)} ויש עוד.`;
  }
  const ask = buttonsLine(spoken, buttons);
  return { text: [spoken, ask].filter(Boolean).join(' ').trim(), full };
}

/** משפט ההתקדמות לאימוג'י, או ‎''‎ */
const progressLine = (emoji) => PROGRESS[String(emoji ?? '').replace(/\u{FE0F}/gu, '')] ?? '';

const ORDINAL = [/^(?:ה)?(?:ראשונ[הו]?|אחת|אחד|1)$/, /^(?:ה)?(?:שני(?:יה|ה)?|שתיים|2)$/, /^(?:ה)?(?:שלישי(?:ת)?|שלוש|3)$/];

/**
 * מה שנאמר ← הכיתוב של הכפתור שהעובד התכוון אליו, או מה שנאמר כמו שהוא (שפה חופשית — הזרימה מבינה לבד).
 * @param {string} said  התמלול
 * @param {string[]} buttons  הכפתורים של השאלה האחרונה
 */
function answerFor(said, buttons = []) {
  const raw = String(said ?? '').trim();
  if (!buttons?.length || !raw) return raw;
  const s = stripEmoji(raw).replace(/[.,!?"׳״']/g, ' ').replace(/\s+/g, ' ').trim();
  const cores = buttons.map((b) => stripEmoji(b).replace(/…$/, '').replace(/[.,!?]/g, ' ').replace(/\s+/g, ' ').trim());
  // בדיוק הכיתוב ("פרויקט אחר", "חדרה")
  const exact = cores.findIndex((c) => c && c === s);
  if (exact >= 0) return buttons[exact];
  // "האפשרות השנייה", "השני"
  const ord = s.replace(/^(?:את\s+)?(?:ה?אפשרות\s+|ה?כפתור\s+)?/, '');
  const at = ORDINAL.findIndex((re) => re.test(ord));
  if (at >= 0 && at < buttons.length) return buttons[at];
  // כן / לא / ביטול — לכפתור מהסוג הזה, כשיש כזה
  const pick = (re) => { const i = cores.findIndex((c) => re.test(c)); return i >= 0 ? buttons[i] : null; };
  if (WaUi.CANCEL.test(s)) return pick(CANCEL_CORE) ?? raw;
  if (WaUi.NO.test(s)) return pick(NO_CORE) ?? raw;
  if (WaUi.YES.test(s) || /^(בטח|קדימה|בסדר|תשלח|שלח|תעשה|לך על זה)(\s|$)/.test(s)) return pick(YES_CORE) ?? raw;
  return raw;
}

module.exports = { toSpeech, progressLine, answerFor, plain, PROGRESS, MAX_SPOKEN };
