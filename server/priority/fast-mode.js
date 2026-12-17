'use strict';
/**
 * ⚡ קבלת סחורה ודרישת רכש מהירות — "תוכנית — קבלת סחורה ודרישת רכש מהירות.md" (הוחלט 15.12.26).
 *
 * המצב המהיר: הבוט לא עוצר בכל מקום שיש לו ברירת מחדל, מציג **טיוטא אחת** לפני שנכתב משהו בפריוריטי
 * ("פתח טיוטה ✅"), ואחריה את הטיוטא כפי שנפתחה בפריוריטי, בלי PDF ("סיום 🏁" — סופית / לאישור).
 *
 * הבחירה — לכל עובד ולכל זרימה (‎user_prefs.priorityFast = { gr, pd }‎): בפעם הראשונה שעובד מתחיל קבלת סחורה
 * או דרישת רכש — "מהירה ⚡ / רגילה". מכאן זה המצב שלו; "רגילה" / "מהירה" בשפה חופשית — מחליף (ונשמר).
 * הגדרת המערכת ‎priority_fast_mode‎ (דלוקה כברירת מחדל): כבויה — אין הצעה ואין מצב מהיר.
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;
const { normalize } = require('../whatsapp').WaUi;

const PREF = 'priorityFast';
const FLOWS = ['gr', 'pd'];
const BTN_FAST = 'מהירה ⚡';
const BTN_REGULAR = 'רגילה';
const BUTTONS = Object.freeze([BTN_FAST, BTN_REGULAR]);
/** פתיחת הטיוטא בפריוריטי — הכפתור של התצוגה המקדימה */
const BTN_OPEN = 'פתח טיוטה ✅';
const OPEN = /^(?:פתח|פתחי|תפתח|לפתוח|פתיחת)\s*(?:את\s*)?(?:ה)?(?:טיוטה|טיוטא)?\s*[✅!.]*$/u;

const NAME = { gr: 'קבלת סחורה', pd: 'דרישת רכש' };

function enabled() {
  const v = D.getSetting('priority_fast_mode', true);
  return v !== false && v !== 'false' && v !== 0 && v !== '0';
}

function prefs(userId) {
  try { const p = D.userPrefs(userId)?.[PREF]; return p && typeof p === 'object' ? p : {}; } catch { return {}; }
}

/** ‎true‎ מהירה · ‎false‎ רגילה · ‎null‎ — עוד לא בחר */
function choice(userId, flow) {
  const v = prefs(userId)[flow];
  return typeof v === 'boolean' ? v : null;
}

function set(userId, flow, fast) {
  if (!userId || !FLOWS.includes(flow)) return;
  try { D.setUserPref(userId, PREF, { ...prefs(userId), [flow]: Boolean(fast) }); } catch (err) { console.error('[משימון] מצב מהיר:', err.message); }
}

/*
 * 📞 בשיחה קולית (‎Priority.inCall()‎) — תמיד הרגילה, ובלי לשאול: שאלה אחת בכל פעם מתאימה לשיחה, וטיוטא שלמה בהקראה לא
 * (ביקש ישראל 17.12.26: "הקריא לי את ההודעה על דרישה מהירה — זה לא רלוונטי פה"). הבחירה של העובד בוואטסאפ לא משתנה.
 */
/** המצב המהיר פועל לעובד בזרימה הזו */
const on = (userId, flow) => enabled() && !Priority.inCall() && choice(userId, flow) === true;
/** צריך לשאול "מהירה / רגילה" — פעם ראשונה */
const needsOffer = (userId, flow) => Boolean(userId) && enabled() && !Priority.inCall() && choice(userId, flow) === null;

function offerText(flow) {
  return flow === 'gr'
    ? ['⚡ *חדש: קבלת סחורה מהירה*', 'שולחים צילום של כל הקבלה, ואני מציג את הכל בטיוטא אחת — ספק, הזמנה, שורות, פרויקט ואזור.',
      'מה לשנות — כותבים במילים שלכם. *פתח טיוטה* — נכתב לפריוריטי, ו*סיום* — סופית. בלי שאלות באמצע (רק כשבאמת חסר משהו).',
      '', '*רוצה לנסות?* (אפשר לחזור בכל רגע)'].join('\n')
    : ['⚡ *חדש: דרישת רכש מהירה*', 'שולחים רשימה (צילום, הקלטה או הקלדה), ואני מציג את הכל בטיוטא אחת — פרויקט, אזור, מק"טים.',
      'מה לשנות — כותבים במילים שלכם. *פתח טיוטה* — נכתב לפריוריטי, ו*סיום* — עוברת לאישור. בלי שאלות באמצע (רק כשבאמת חסר משהו).',
      '', '*רוצה לנסות?* (אפשר לחזור בכל רגע)'].join('\n');
}

/** תשובה ל"רוצה לנסות?": ‎'fast'‎ / ‎'regular'‎ / ‎null‎ */
function answer(text) {
  const t = normalize(text);
  if (!t) return null;
  if (/^מהיר/.test(t) || /^⚡/.test(t) || /^(כן|בטח|יאללה|נסה|ננסה|רוצה|אשמח|סבבה|👍|✅)([\s,.!]|$)/.test(t)) return 'fast';
  if (/^רגיל/.test(t) || /^(לא|לא תודה|אל|👎|❌)([\s,.!]|$)/.test(t)) return 'regular';
  return switchCmd(t);
}

/**
 * מעבר בשפה חופשית, בכל רגע: "אני רוצה דרישת רכש רגילה", "בתהליך הרגיל", "לא מהיר", "רגילה" ← ‎'regular'‎;
 * "מהירה", "במצב מהיר" ← ‎'fast'‎. "מלט רגיל" (פריט) — לא.
 */
const FLOW_WORD = '(?:קבלת\\s*סחורה|קבלה|דרישת\\s*רכש|דרישה)';
const REGULAR = new RegExp(`(?:לא\\s+מהיר|(?:תהליך|מסלול|מצב|דרך|באופן)\\s+(?:ה)?רגיל|${FLOW_WORD}\\s+(?:ה)?רגילה?(?:\\s|$|[.!])|^(?:ה)?רגיל(?:ה)?(?:\\s*בבקשה)?\\s*[.!]*$|^(?:תחזיר|תחזירי|חזרה|לחזור|תעביר)\\s+(?:אותי\\s+)?(?:ל|אל\\s+)(?:ה)?רגיל)`, 'u');
const FAST = new RegExp(`(?:(?:תהליך|מסלול|מצב)\\s+(?:ה)?מהיר|${FLOW_WORD}\\s+(?:ה)?מהירה?(?:\\s|$|[.!])|^(?:ה)?מהיר(?:ה)?(?:\\s*בבקשה)?\\s*[.!⚡]*$|^⚡$)`, 'u');
function switchCmd(text) {
  const t = normalize(text);
  if (!t || t.length > 80) return null;
  if (REGULAR.test(t)) return 'regular';
  if (FAST.test(t)) return 'fast';
  return null;
}

function chosenText(flow, mode) {
  return mode === 'fast'
    ? `⚡ מעכשיו ${NAME[flow]} תהיה *מהירה*. אם תרצה את התהליך הרגיל — פשוט כתוב לי ("${NAME[flow]} רגילה").`
    : `👍 ${NAME[flow]} — בתהליך *הרגיל*. לנסות את המהירה — כתוב "מהירה".`;
}

/** השורה הקטנה בסוף כל טיוטא במצב המהיר */
const FOOTER = '_⚡ מצב מהיר · לתהליך הרגיל — כתבו *רגילה*_';

module.exports = { enabled, choice, set, on, needsOffer, offerText, answer, switchCmd, chosenText, FOOTER, BUTTONS, BTN_FAST, BTN_REGULAR, BTN_OPEN, OPEN, PREF };
