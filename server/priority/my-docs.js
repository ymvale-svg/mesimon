'use strict';
/**
 * 🔎 "מה קרה עם המסמך שלי?" — עובד שואל בבוט על מסמך ששלח לפריוריטי, והבוט עונה קודם *כן* / *לא*, ואז הפרטים.
 *
 * התוכנית: "תוכנית — סטטוס אישור ותשלום בבוט.md" (26.11.26). הוחלט עם ישראל: גם חוזה (אושר? כמה שולם ממנו),
 * גם חשבון עסקה, ומנהל מחלקה שואל גם על מסמכים של העובדים שלו ("שולמה הקבלה של יוסי?").
 *
 *   "שולמה קבלת הסחורה שעשיתי לברזל הצפון?"   → ✅ כן, שולם 15.11.26 (העברה BT…)
 *   "אושרה דרישת הרכש על הפטישים?"           → ⏳ עוד לא אושרה — מחכה לאלעד מ-24.11
 *   "כמה שולם מהחוזה בהגפן?"                  → 💰 שולמו ₪… (3 חשבונות חלקיים)
 *
 * **כמעט בלי פריוריטי** — מה שכבר נאסף במשימון:
 *   • ‎priority_docs‎ — מה שהעובד קלט / פתח בבוט (קבלת סחורה, דרישת רכש), השלב, ותקציר הפריטים (‎note‎).
 *   • ‎payment_items‎ — רשימת התשלומים ל-15 (‎payments.js‎, ‎payments-paid.js‎): מועד, בחשבונית, שולם (תאריך, העברה), "נראה ששולם".
 *   • ‎priority_waiting‎ — כל מה שמחכה לאישור, והחותם הבא (‎priority-waiting.js‎).
 * ופנייה לפריוריטי (קריאה בלבד) רק כשחסר: דרישה שלא נפתחה בבוט, האם דרישה אושרה והפכה להזמנה, סטטוס וסכום של חוזה.
 *
 * **מי רואה מה** — כמו במסך התשלומים: כל עובד — את שלו; מנהל מחלקה — גם של העובדים שלו (‎Access.teamOf‎);
 * הנהלה ומחלקת כספים (‎Access.can(actor, 'payments')‎) — הכל. "שלי" / "שעשיתי" — רק של השואל.
 * 🏗️ **עובד פרויקט** (‎project-scope.js‎, 16.12.26) — כל המסמכים והתשלומים של הפרויקטים שלו, ורק שלהם (גם של אחרים בפרויקט);
 * ההזמנות והדרישות — רק בפרויקטים שלו, ובלי שם פרויקט — בפרויקטים שלו.
 *
 * אין כאן וואטסאפ: ‎request‎ / ‎answer‎ מחזירים ‎{ text, buttons, draft, result }‎ — הבוט שולח (‎wa-flows.js‎).
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;
const Settings = require('./priority-settings');
const Access = require('./priority-access');
const Approvals = require('./priority-approvals');
const Waiting = require('./priority-waiting');
const Payments = require('./payments');
const ProjectScope = require('./project-scope');
const PriorityPrefs = require('./priority-prefs');

const ORG = 1;
const KIND = 'my_docs';
const LOOK_DAYS = 365;
const DEMAND_DAYS = 180;
const PARALLEL = 4;
const MAX_OPTIONS = 3;
const MAX_LOGINS = 40;      // עובדי המחלקה שבודקים בפריוריטי (דרישות, חוזים)
const LOGIN_CHUNK = 8;     // שמות משתמש בקריאה אחת
const ILS = 'ש"ח';
const DAY = 86400000;

/** סוגי המסמכים. ‎f‎ — נקבה ("אושרה") / זכר ("אושר"). ‎short‎ — לכפתור */
const KINDS = Object.freeze({
  receipt: { label: 'קבלת סחורה', short: 'קבלה', icon: '📦', f: true },
  demand: { label: 'דרישת רכש', short: 'דרישה', icon: '🛒', f: true },
  partial: { label: 'חשבון חלקי', short: 'חלקי', icon: '🧾', f: false },
  contract: { label: 'חוזה', short: 'חוזה', icon: '📑', f: false },
  deal: { label: 'חשבון עסקה', short: 'עסקה', icon: '💼', f: false },
  order: { label: 'הזמנת רכש', short: 'הזמנה', icon: '🧾', f: true }
});
/** המסך בפריוריטי ← הסוג */
const SCREEN_KIND = { PURDEMANDS: 'demand', MED_PORDERS: 'contract', MED_DOCUMENTS_P: 'partial', DINVOICES: 'deal' };

// ---------------------------------------------------------------------------
// הבנת השאלה
// ---------------------------------------------------------------------------

const HE = '\\u0590-\\u05FF';
/** מילה שלמה בעברית, עם אות שימוש לפניה (ה, ו, ש, כש) */
const heWord = (alts) => new RegExp(`(?<![${HE}])(?:[הוש]|כש)?(?:${alts})(?![${HE}])`);
const PAID = heWord('שולם|שולמה|שולמו|ישולם|ישולמו|תשולם|משולם|משולמת|תשלום|שילמו|שילמנו|ישלמו');
const APPROVED = heWord('אושר|אושרה|אושרו|מאושר|מאושרת|נחתם|נחתמה|אישרו');
const WHERE = /הפכ(?:ה|ו)\s+להזמנ|נפתח(?:ה|ו)?\s+(?:ממנה\s+|ממנו\s+)?הזמנ|יש\s+(?:כבר\s+)?הזמנ|איפה\s+(?:עומד|עומדת|זה|נמצא|נמצאת)|מה\s+(?:המצב|קורה|קרה)\s+(?:עם|של)|מה\s+עם\s+ה|סטטוס|התקדמ/;
/** "נפתחה חשבונית ספק על הקבלה?", "יש עליה חשבונית?" (16.12.26) */
const INVOICE_Q = /(?<![\u0590-\u05FF])(?:נפתח|נפתחה|נפתחו|נקלט|נקלטה|נקלטו|נרשמה|הוכנסה|יש|קיימת|הגיעה|פתחו|קלטו)\s+(?:\S+\s+){0,3}?(?:ה)?חשבוני(?:ת|ות)|(?:ה)?חשבוני(?:ת|ות)\s+(?:\S+\s+){0,2}?(?:נפתח|נפתחה|נקלט|נקלטה|קיימת)(?![\u0590-\u05FF])/;
const HOW_MUCH = /כמה\s+(?:כבר\s+)?(?:שולם|שולמו|שילמו|שילמנו|נשאר|יצא)/;
/** בקשה אחרת שמזכירה תשלום ("שלח מייל לספק שהתשלום…") — לא כאן */
const COMMAND = /^\P{L}*(?:שלח|תשלח|תשלחי|שלחי|כתוב|תכתוב|תכתבי|נסח|תנסח|תזכיר|תזכירי|תפתח|תפתחי|פתח|צור|תיצור|תעביר|העבר)(?:\s|$)/u;
// "תכלי משימה לבדוק מה קורה עם ההזמנה" — בקשה לפתוח משימה (גם כשהתמלול שיבש את הפועל), לא שאלה על מצב ההזמנה (סקירה 30.11)
const TASK_CMD = /^\P{L}*(?:\S+\s+){0,2}(?:משימה|מסימה)\s+(?:ל|על|ש)/u;
/** "התשלומים שלי" — סיכום (גם הכפתור) */
const MINE_LIST = /^\P{L}*(?:מה\s+(?:עם\s+)?)?(?:ה)?תשלומים\s+שלי/u;
/** "מה ממתין לאישורי?", "מה אני צריך לאשר?" — מה שאני החותם הבא בו או המחליף (‎PriorityWaiting.forUser‎, 02.12.26) */
const WAIT_ME = /(?:ממתי[נן]|מחכ)\S*\s+(?:ל)?(?:אישור|חתימה)\S*\s+(?:שלי|ממני)|(?:ממתי[נן]|מחכ)\S*\s+(?:ל)?(?:אישורי|חתימתי|אישורך|חתימתך)(?![\u0590-\u05FF])|(?:מה|איזה|אילו)\s+(?:אני\s+|עליי\s+|יש\s+לי\s+)?(?:צרי(?:ך|כה|כים)\s+)?(?:לאשר|לחתום)/;
/** "מה שלחתי לאישור (וטרם אושר)?" — מה ששלחתי: ממתין (אצל מי), אושר / נדחה (מי ומתי) */
const SENT_Q = /(?<![\u0590-\u05FF])(?:ש)?(?:שלחתי|העברתי|הגשתי)\s+(?:\S+\s+){0,2}?(?:ל)?(?:אישור|חתימה)/;
const NOT_YET = /טרם|עוד\s+לא|לא\s+(?:אושר|נחתם)|ממתינ|מחכ|תקוע/;
/** "שלי" / "שעשיתי" — רק של השואל */
const MINE_ONLY = new RegExp(`(?<![${HE}])(?:ש)?(?:עשיתי|שלחתי|פתחתי|העברתי|קלטתי|הגשתי)(?![${HE}])|(?<![${HE}])שלי(?![${HE}])`);

const KIND_RE = {
  receipt: new RegExp(`קבל(?:ת|ות)\\s*(?:ה)?סחור|(?<![${HE}])(?:[הלבמשו]{0,2})קבל(?:ה|ות)(?![${HE}])|תעוד(?:ה|ת|ות)\\s*(?:ה)?משלוח|GR\\s*\\d`, 'i'),
  demand: /דריש(?:ה|ת|ות)/,
  partial: /חלקי|PC\s*\d/i,
  contract: new RegExp(`(?<![${HE}])(?:[הלבמשו]{0,2})חוז(?:ה|ים|י)(?![${HE}])|CO\\s*\\d`, 'i'),
  deal: new RegExp(`עסק(?:ה|ת)(?![${HE}])`),
  order: new RegExp(`(?<![${HE}])(?:[הלבמשו]{0,2})הזמנ(?:ה|ת|ות)(?![${HE}])|PO\\s*\\d`, 'i')
};
/** "הוזמן?" — שאלה על הזמנה בשפה חופשית: "הוזמנה מכולה למגרש 50?" (26.11.26) */
const ORDERED = heWord('הוזמן|הוזמנה|הוזמנו|הזמינו|הזמנו|הזמנתם');
/** "היה הזמנה של פחים שחורים", "יש כבר הזמנה לשקיות?" — גם זו שאלת "הוזמן?" (16.12.26, סרטון מאלעד) */
const ORDER_Q = /(?<![\u0590-\u05FF])(?:ה|ו)?(?:היה|היתה|הייתה|יש|נעשתה|נפתחה|עשו|עשינו|פתחו|פתחנו)\s+(?:כבר\s+|פעם\s+)?(?:\S+\s+)?הזמנ(?:ה|ת|ות)(?![\u0590-\u05FF])/;
/** המחאות / צ'קים / העברה בנקאית — תשלום (16.12.26) */
const CHECK = /(?<![\u0590-\u05FF])(?:[הוש]|כש)?(?:המחא(?:ה|ות|ת)|צ['׳]?ק(?:ים)?|שיק(?:ים)?)(?![\u0590-\u05FF])|העבר(?:ה|ות)\s+(?:ה)?בנקאי/;
/** מילים שאינן הפריט ("6 מטר") */
const UNITS = new Set(['מטר', 'מטרים', 'מר', 'יח', 'יחידות', 'קוב', 'טון', 'ליטר', 'סמ', 'ממ', 'קג', 'למגרש', 'מגרש', 'בפרויקט', 'לפרויקט', 'פרויקט', 'לאתר', 'באתר']);
const INVOICE_WORD = new RegExp(`(?<![${HE}])(?:[הוש]|כש)?חשבוני(?:ת|ות)(?![${HE}])`);
// "התשלום" (ם סופית) — גם (יומן 17.12.26: "האם התשלום לשלמה רכב בוצע?" קיבל את התפריט שלוש פעמים)
const ANY_DOC = new RegExp(`חשבוני(?:ת|ות)|(?<![${HE}])(?:[הוש]|כש|ל)?תשלו(?:ם|מ)`);
const DOCNO = /(?:^|[^A-Za-z])([A-Za-z]{1,3})?\s*(\d{4,})/;

const STOP = new Set(('של על את עם אם מה מתי איפה האם כבר עוד לא כן זה זו הוא היא שלי שלו שלה לי לו אני אנחנו הזה הזאת '
  + 'ששלחתי שלחתי שעשיתי עשיתי שפתחתי פתחתי שהעברתי העברתי שקלטתי קלטתי שהגשתי הגשתי רכש סחורה הסחורה משלוח '
  + 'חשבון החשבון חשבונית החשבונית חשבוניות המצב קורה קרה עומד עומדת נמצא נמצאת סטטוס ומתי מתי וכמה כמה נשאר יצא בכלל יש אין '
  + 'הפכה הפכו נפתחה נפתח נפתחו ממנה ממנו האם ספק עליה עליו נקלטה '
  + 'קבלת תעודת תשלומים חוזים דרישות חשבונות מגיע מגיעה מגיעים יגיע תגיע יגיעו הגיע הגיעה הגיעו היה היתה הייתה פעם עשו עשינו פתחו פתחנו פתוחה פתוחות פתוח האחרונה האחרונות אחרונה '
  + 'תגיד תגידי תבדוק תבדקי בדוק תראה תראי רוצה לדעת בבקשה היום אתמול בפריוריטי פריוריטי לתשלום ישולם כבר ואם או גם רק בלבד משהו '
  // פעלים ומילות הקשר שאינם שם של פריט או ספק (סקירה 17.12.26: "האם ההזמנה שהוצאתי לחיפה ביצאה?")
  + 'האחרון שהכנסתי הכנסתי בוצע בוצעה בוצעו התבצע התבצעה שהוצאתי הוצאתי הוצאנו שהוצאנו יצאה שיצאה יצאו נשלחה נשלח שנשלחה '
  + 'התכוונתי הכוונה כוונתי בנושא לגבי').split(' '));

const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
const norm = (s) => String(s ?? '').replace(/["'`״׳\-]/g, '').replace(/[ךםןףץ]/g, (c) => FINALS[c]).toLowerCase();
const STOP_N = new Set([...STOP].map(norm));
/** המילה, ובלי אותיות שימוש בתחילתה ("לברזל" ← "ברזל", "שבהגפן" ← "הגפן") */
function variants(w) {
  const out = [w];
  let x = w;
  for (let i = 0; i < 2 && x.length > 3 && 'הלבשומכ'.includes(x[0]); i++) { x = x.slice(1); out.push(x); }
  return out;
}
const isStop = (w) => variants(w).some((v) => STOP.has(v) || STOP_N.has(norm(v))) || PAID.test(w) || ORDERED.test(w) || APPROVED.test(w) || CHECK.test(w)
  || Object.values(KIND_RE).some((re) => re.test(w));


// ---------------------------------------------------------------------------
// 📅 תאריך בשאלה (סקירה 15.12.26): "הזמנה מאתמול", "אתמול בלבד", "השבוע", "מ-14.12", "ב-14.12"
// ---------------------------------------------------------------------------

const israelToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });
const addDays = (iso, n) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * DAY).toISOString().slice(0, 10);
const dm = (iso) => `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}`;
/** "14.12" — בשנה של היום; תאריך שעוד לא הגיע — בשנה שעברה */
function dayOf(d, m, y, today) {
  let year = y ? Number(y.length === 2 ? `20${y}` : y) : Number(today.slice(0, 4));
  const iso = (yy) => `${yy}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  if (!y && iso(year) > today) year -= 1;
  const out = iso(year);
  return Number(m) >= 1 && Number(m) <= 12 && Number(d) >= 1 && Number(d) <= 31 ? out : '';
}
const ONLY = '(?:רק\\s+)?';
const ONLY_END = '(?:\\s+(?:בלבד|רק))?';
const DATE_RULES = [
  // מתאריך: "מ-14.12", "מה-14.12", "מתאריך 14.12", "החל מ-14.12"
  { re: /(?:החל\s+)?(?:מתאריך\s+|מה?-?\s?)(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?/, at: (m, today) => { const d = dayOf(m[1], m[2], m[3], today); return d && { from: d, to: today }; } },
  // ביום: "ב-14.12", "בתאריך 14.12", "14.12" לבד
  { re: /(?:בתאריך\s+|ב-?\s?|(?<![\d.]))(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?![\d.])/, at: (m, today) => { const d = dayOf(m[1], m[2], m[3], today); return d && { from: d, to: d }; } },
  { re: new RegExp(`${ONLY}(?:של\\s+)?אתמול\\s+(?:בלבד|רק)|רק\\s+(?:של\\s+)?(?:מ)?אתמול`), at: (m, today) => ({ from: addDays(today, -1), to: addDays(today, -1) }) },
  { re: /(?<![֐-׿])מאתמול(?![֐-׿])/, at: (m, today) => ({ from: addDays(today, -1), to: today }) },
  { re: /(?<![֐-׿])(?:של\s+)?אתמול(?![֐-׿])/, at: (m, today) => ({ from: addDays(today, -1), to: addDays(today, -1) }) },
  { re: new RegExp(`${ONLY}(?:מהיום|של\\s+היום|היום\\s+בלבד|רק\\s+היום)${ONLY_END}`), at: (m, today) => ({ from: today, to: today }) },
  { re: /(?<![֐-׿])(?:מ)?השבוע(?![֐-׿])/, at: (m, today) => ({ from: addDays(today, -new Date(`${today}T12:00:00Z`).getUTCDay()), to: today }) }
];

/** ‎{ from, to, label, rest }‎ — הטווח מהשאלה (‎null‎ אם אין), והשאלה בלי מילות התאריך */
function dateRange(text, today = israelToday()) {
  const t = String(text ?? '');
  for (const rule of DATE_RULES) {
    const m = t.match(rule.re);
    const r = m && rule.at(m, today);
    if (!r) continue;
    const label = r.from === r.to ? `מ-${dm(r.from)}` : `מ-${dm(r.from)} ועד היום`;
    return { ...r, label, rest: (t.slice(0, m.index) + ' ' + t.slice(m.index + m[0].length)).replace(/\s+/g, ' ').trim() };
  }
  return { from: '', to: '', label: '', rest: t };
}
const inRange = (q, iso) => !q.from || (Boolean(iso) && iso >= q.from && iso <= (q.to || '9999'));

/**
 * ‎{ kinds, number, words, personWord, wants: { paid, approved, invoice }, howMuch, mineOnly }‎ — טהור, לבדיקות.
 * ‎kinds‎ ריק — כל הסוגים ("חשבונית", מספר מסמך).
 */
function parse(text, { today } = {}) {
  const full = String(text ?? '');
  const range = dateRange(full, today || israelToday());
  const t = range.rest;
  let kinds = Object.keys(KIND_RE).filter((k) => KIND_RE[k].test(t));
  if (kinds.includes('partial')) kinds = kinds.filter((k) => k !== 'contract');   // "החשבון החלקי של החוזה" — החשבון
  if ((ORDERED.test(t) || ORDER_Q.test(t)) && !kinds.includes('order')) kinds.push('order');
  if (kinds.includes('order') && kinds.length > 1) kinds = kinds.filter((k) => k !== 'order');   // "הדרישה הפכה להזמנה?" — הדרישה
  const m = t.match(DOCNO);
  const number = m ? m[2] : '';
  const personWord = (t.match(new RegExp(`(?<![${HE}])של\\s+([${HE}]{2,})`, 'g')) ?? [])
    .map((x) => x.replace(/^של\s+/, '')).find((w) => !STOP.has(w) && !isStop(w)) ?? '';
  const words = t.replace(new RegExp(CHECK.source, 'g'), ' ').replace(/[^֐-׿a-zA-Z0-9\s]/g, ' ').split(/\s+/)
    .filter((w) => w.length >= 2 && !/^\d+$/.test(w) && !/^[A-Za-z]{1,3}$/.test(w) && !isStop(w)).map(norm);
  const wantsPaid = PAID.test(t) || HOW_MUCH.test(t) || CHECK.test(t);
  /*
   * 🧾 "החשבונית של …" בלי סוג מסמך אחר (17.12.26, ישראל: "הביא קבלה במקום חשבונית"): חשבונית ספק נפתחת על קבלת סחורה,
   * חשבון חלקי או חשבון עסקה — מחפשים רק בהם (לא דרישות והזמנות), והתשובה היא על החשבונית: נפתחה? מה המספר?
   */
  const invoiceWord = INVOICE_WORD.test(t) && !kinds.length && !wantsPaid;
  if (invoiceWord) kinds = ['receipt', 'partial', 'deal'];
  return {
    kinds, number, words, personWord: norm(personWord),
    wants: { paid: wantsPaid, approved: APPROVED.test(t) || (!wantsPaid && WHERE.test(t)), invoice: INVOICE_Q.test(t) || invoiceWord },
    howMuch: HOW_MUCH.test(t), mineOnly: MINE_ONLY.test(t), text: t,
    from: range.from, to: range.to, dateLabel: range.label
  };
}

/** האם זו שאלה על מצב מסמך — אישור / תשלום / "איפה עומד" + סוג מסמך או מספר. "התשלומים שלי" — גם */
function isRequest(text) {
  const t = String(text ?? '').trim();
  if (!t || t.length > 300) return false;
  if (MINE_LIST.test(t)) return true;
  if (TASK_CMD.test(t)) return false;
  if (WAIT_ME.test(t) || SENT_Q.test(t)) return true;
  if (COMMAND.test(t)) return false;
  if (ORDERED.test(t) || ORDER_Q.test(t)) return true;
  // "האם שולם ליזרוביץ?" — שאלת תשלום לספק, גם בלי שם של מסמך (סקירה 17.12.26: הלכה לסיכום "היום")
  if (PAID_TO.test(t)) return true;
  const status = PAID.test(t) || APPROVED.test(t) || WHERE.test(t) || HOW_MUCH.test(t) || INVOICE_Q.test(t);
  return status && isDocWord(t);
}

const PAID_TO = new RegExp(`(?<![${HE}])(?:שולם|שולמה|שולמו|שילמו|שילמנו|שילמתם)\\s+ל(?:[${HE}]{2,}|\\s)`);
const isDocWord = (t) => Object.values(KIND_RE).some((re) => re.test(t)) || ANY_DOC.test(t) || CHECK.test(t) || /[A-Za-z]{2,3}\s*\d{4,}/.test(t);

/**
 * 🚦 שער פריוריטי בבוט (16.12.26, ישראל: "כל ההטיות של דרישות רכש, הזמנות, תשלומים, חשבוניות, המחאות — בודק בפריוריטי ולא
 * הולך לעוזר"): מילה של מסמך בפריוריטי, בכל הטיה, ואינה פקודה אחרת (מייל, משימה, תזכורת). פתיחת דרישה / קבלת סחורה —
 * כבר נתפסה לפני כן בבוט (‎PurchaseDemand.opens‎, ‎GoodsReceipt‎). טהור.
 */
function isTopic(text) {
  const t = String(text ?? '').trim();
  if (!t || t.length > 300 || TASK_CMD.test(t) || COMMAND.test(t) || DESIGN.test(t)) return false;
  return isRequest(t) || isDocWord(t);
}
/** "לעצב הזמנה לאירוע" — הזמנה שאינה הזמנת רכש (לאינסטינקט) */
const DESIGN = /עצב|מעוצב|פלאייר|מודע(?:ה|ת)|(?:הזמנ(?:ה|ות))\s+(?:ל|של\s+)(?:ה)?(?:חתונה|בר\s*מצו|בת\s*מצו|ברית|אירוע|יום\s*הולדת|מסיבה|כנס|פגישה|ישיבה)/;

/*
 * ➕ הודעת המשך ("ושקיות זבל", "וגם חותמות למנהלים") עד 10 דקות אחרי שאלת "הוזמן?" — אותה שאלה, עם הפריט החדש
 * ובאותו פרויקט (16.12.26: העובד שלח שלוש הודעות, ושתיים מהן הלכו לעוזר).
 */
const FOLLOW_MS = 10 * 60 * 1000;
const lastOrderAsk = new Map();
const FOLLOW = /^\P{L}*(?:וגם\s+|גם\s+|ו(?=[\u0590-\u05FF]{2}))(.+)$/u;
function continuation(userId, text) {
  const t = String(text ?? '').trim();
  const last = lastOrderAsk.get(Number(userId));
  if (!last || Date.now() - last.at > FOLLOW_MS) return null;
  const m = t.match(FOLLOW);
  if (!m || t.split(/\s+/).length > 6 || /[?？]/.test(t) || isTopic(t)) return null;
  return `היה הזמנה של ${m[1].trim()}${last.project ? ` ב${last.project}` : ''}`;
}

// ---------------------------------------------------------------------------
// עזרים
// ---------------------------------------------------------------------------

const json = (s, fb) => { try { return JSON.parse(s); } catch { return fb; } };
const isoDay = (v) => { const m = String(v ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? m[0] : ''; };
const dmy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(2, 4)}` : '');
const money = (n, cur = ILS) => {
  const v = Number(n ?? 0).toLocaleString('he-IL', { maximumFractionDigits: 2 });
  return !cur || cur === ILS ? `₪${v}` : `${v} ${cur}`;
};
const realCompanies = () => Settings.companies().filter((c) => !c.test).map((c) => c.code);
const companyName = (code) => Settings.companies().find((c) => c.code === code)?.name ?? code;
const userName = (id) => D.get('SELECT full_name FROM users WHERE id = ?', id)?.full_name ?? '';
const appRoot = () => String(D.getSetting('public_url', '') || process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');

/** תקציר הפריטים לשמירה במסמך (‎priority_docs.note‎) — "פטישים, מסמרים 5 ס"מ ועוד 2" */
function itemsNote(items) {
  const names = (Array.isArray(items) ? items : []).map((x) => String(x?.description ?? x?.des ?? x?.PDES ?? '').trim()).filter(Boolean);
  if (!names.length) return '';
  const head = names.slice(0, 3).join(', ');
  return (names.length > 3 ? `${head} ועוד ${names.length - 3}` : head).slice(0, 300);
}

/** סטטוס בפריוריטי ← מצב האישור */
function approvalOf(status) {
  const st = String(status ?? '');
  if (!st) return 'unknown';
  if (/מבוטל|דחי|נדח/.test(st)) return 'cancelled';
  if (/לאישור/.test(st)) return 'waiting';
  if (/טיוט|פתיחה חוזרת/.test(st)) return 'draft';
  return 'approved';
}

async function pool(items, fn, n = PARALLEL) {
  const queue = [...items];
  const out = [];
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) out.push(await fn(queue.shift()));
  }));
  return out;
}

let prUsers = null;
async function priorityUsers() {
  if (!prUsers || Date.now() - prUsers.at > 3600000) prUsers = { at: Date.now(), list: await Priority.priorityUsers().catch(() => []) };
  return prUsers.list;
}
async function nameOfLogin(login) {
  if (!login) return '';
  const u = (await Approvals.mesimonUserFor(login).catch(() => null))?.user;
  if (u?.full_name) return u.full_name;
  return (await priorityUsers()).find((x) => String(x.USERLOGIN).toLowerCase() === String(login).toLowerCase())?.SNAME || login;
}

// ---------------------------------------------------------------------------
// מי — של מי המסמכים שמחפשים בהם
// ---------------------------------------------------------------------------

/**
 * ‎{ all, ids, person }‎: ‎all‎ — הכל (הנהלה / כספים, בלי "שלי" ובלי שם); ‎ids‎ — העובדים שהמסמכים שלהם; ‎person‎ — מי שנשאל עליו בשמו.
 */
function scopeOf(actor, q) {
  const me = Number(actor.id);
  const finance = Access.can(actor, 'payments');
  const team = Access.teamOf(me);
  if (q.mineOnly && !q.personWord) return { all: false, ids: new Set([me]), person: null };
  if (q.noAll) return { all: false, ids: new Set([me, ...team]), person: null };
  if (q.personWord) {
    const pool = finance ? D.all("SELECT id, full_name FROM users WHERE status = 'active' AND role <> 'vendor' AND id <> ?", me)
      : [...team].map((id) => ({ id, full_name: userName(id) }));
    const hit = pool.filter((u) => {
      const parts = norm(u.full_name).split(/\s+/);
      return parts[0] === q.personWord || parts.includes(q.personWord);
    });
    // עובד מחוץ לצוות שנמצא רק בזכות הרשאת הכספים — רק בחברות של השואל במטריצה (כמו בענף הכללי)
    if (hit.length === 1) {
      const viaFinance = finance && !team.has(Number(hit[0].id));
      return { all: false, ids: new Set([hit[0].id]), person: hit[0], companies: viaFinance ? new Set(Access.paymentCompanies(actor, realCompanies())) : null };
    }
  }
  // 🏗️ עובד פרויקט — כל מה שבפרויקטים שלו (של כל העובדים בהם), ורק בחברות של הפרויקטים (16.12.26)
  const proj = ProjectScope.of(actor);
  if (!proj.all && !finance) {
    return { all: true, proj, companies: new Set(ProjectScope.companies(proj, Access.filterCompanies(actor, realCompanies()))), ids: new Set([me, ...team]), person: null };
  }
  // הנהלה וכספים — הכל, בחברות שלהם לפי המטריצה של משימון פריוריטי (כמו במסך התשלומים)
  return { all: finance, companies: finance ? new Set(Access.paymentCompanies(actor, realCompanies())) : null, ids: new Set([me, ...team]), person: null };
}

/** שמות המשתמש בפריוריטי של העובדים — ‎[{ id, login }]‎ — לדרישות שנפתחו ישר בפריוריטי, לחוזים ול"ממתין לאישור" */
async function loginPairs(ids) {
  const out = [];
  for (const id of [...ids].slice(0, MAX_LOGINS)) {
    const login = await Approvals.priorityLoginFor({ id }).catch(() => null);
    if (login) out.push({ id: Number(id), login });
  }
  return out;
}
const loginsOf = async (ids) => (await loginPairs(ids)).map((p) => p.login);

// ---------------------------------------------------------------------------
// איסוף — כל המסמכים של העובדים, מכל המקורות, למבנה אחד
// ---------------------------------------------------------------------------

/**
 * מסמך: ‎{ key, kind, company, docno, about, project, note, date, owners, approval: { state, status, signer, since, orders },
 *   pay: { state, payDay, paidAt, paymentRef, invoices, amount, currency, terms } | null, contract }‎
 */
function blank(kind, company, docno) {
  return { key: `${company}:${docno}`, kind, company, docno: String(docno), about: '', project: '', note: '', date: '', owners: [],
    approval: { state: 'unknown', status: '', signer: '', since: '', orders: [] }, pay: null, contract: '' };
}

function payOf(row, d, run) {
  const base = { payDay: row.pay_day || d.payDay || '', paidAt: row.paid_at || '', paymentRef: row.payment_ref || '',
    invoices: json(row.invoices, []), amount: Number(row.amount ?? d.amount ?? 0), currency: d.currency || ILS, terms: d.terms || '',
    stage: row.stage || '', paidHow: row.paid_how || '', seen: isoDay(row.last_seen),
    // 🔒 הגיע אחרי שהרשימה ל-15 נסגרה — עבר ל-15 הבא
    closedRun: d.closedRun || '' };
  if (row.stage === 'paid') return { ...base, state: 'paid', how: row.paid_how || '' };
  // לפי סכום, חד-משמעי — "שולם" (08.12.26: לא "נראה ששולם"); לא חד-משמעי / הצעה — בבדיקה בהנהלת החשבונות
  if (row.stage === 'open' && row.paid_how === 'guess') return json(row.paid_info, {}).ambiguous ? { ...base, state: 'guess' } : { ...base, state: 'paid', how: 'guess' };
  if (row.stage === 'open' && row.paid_how === 'board') return { ...base, state: 'paid', how: 'board' };   // תשלום מהלוח שנסגר — עוד בלי חשבונית
  if (row.stage === 'invoiced') return { ...base, state: 'invoiced' };
  if (row.stage === 'cancelled') return { ...base, state: 'cancelled' };
  if (row.stage === 'gone') return { ...base, state: 'gone' };
  const b = Payments.bucketOf(base.payDay, run);
  return { ...base, state: b === 'late' ? 'late' : b === 'none' ? 'none' : 'scheduled' };
}

async function gather(actor, q, { today } = {}) {
  const scope = scopeOf(actor, q);
  const docs = new Map();
  const put = (it) => {
    const old = docs.get(it.key);
    if (!old) { docs.set(it.key, it); return it; }
    // אותו מסמך משני מקורות — משלימים
    old.about ||= it.about; old.project ||= it.project; old.note ||= it.note; old.date ||= it.date; old.contract ||= it.contract;
    old.projectCode ||= it.projectCode; old.since ||= it.since; old.score ??= it.score;
    old.owners = [...new Set([...old.owners, ...it.owners])];
    if (it.pay && !old.pay) old.pay = it.pay;
    if (old.approval.state === 'unknown' || it.approval.state === 'waiting') old.approval = { ...old.approval, ...it.approval };
    return old;
  };
  const inCompany = (c) => !scope.companies || scope.companies.has(c);
  const mine = (owners, company) => inCompany(company) && (scope.all || owners.some((o) => scope.ids.has(Number(o))));
  const since = new Date(Date.now() - LOOK_DAYS * DAY).toISOString();

  // 1. מה שנקלט / נפתח בבוט
  const botRows = D.all(`SELECT * FROM priority_docs WHERE org_id = ? AND docno <> '' AND company <> '' AND doc IN ('receipt','demand') AND created_at >= ?`, ORG, since)
    .filter((r) => mine([r.user_id], r.company));
  const botKeys = new Set(botRows.map((r) => `${r.company}:${r.docno}`));
  for (const r of botRows) {
    const it = blank(r.doc, r.company, r.docno);
    it.about = r.supplier; it.note = r.note; it.date = isoDay(r.created_at); it.owners = [r.user_id];
    const st = { draft: 'draft', waiting: 'waiting', cancelled: 'cancelled', rejected: 'cancelled', done: r.doc === 'receipt' ? 'final' : 'unknown' }[r.stage] ?? 'unknown';
    it.approval.state = st;
    put(it);
  }

  // 2. רשימת התשלומים — קבלת סחורה, חשבון חלקי, חשבון עסקה
  const run = Payments.nextRun(today);
  for (const row of D.all('SELECT * FROM payment_items WHERE org_id = ?', ORG)) {
    const d = json(row.data, null);
    if (!d?.ref) continue;
    const owners = d.owners ?? [];
    if (!mine(owners, row.company) && !botKeys.has(`${row.company}:${row.docno}`)) continue;
    const it = blank(row.type, row.company, row.docno);
    it.about = d.supplier?.name || d.supplier?.code || ''; it.project = d.project?.name || ''; it.projectCode = d.project?.code || ''; it.date = d.date || '';
    it.owners = owners; it.contract = d.contract || '';
    it.pay = payOf(row, d, run);
    // ברשימת התשלומים = כבר אושר / סופי (קבלה סופית, חלקי "אושרה" והלאה, עסקה "מאושרת")
    it.approval.state = row.stage === 'cancelled' ? 'cancelled' : row.type === 'receipt' ? 'final' : 'approved';
    put(it);
  }

  // 3. חוזים — מהחשבונות החלקיים שלהם (‎contract‎); וכשנשאלים על חוזה — גם מפריוריטי (למטה)
  for (const it of [...docs.values()].filter((x) => x.kind === 'partial' && x.contract)) {
    const c = blank('contract', it.company, it.contract);
    c.about = it.about; c.project = it.project; c.owners = it.owners;
    put(c);
  }

  const live = { errors: [] };
  // 3א. "הוזמן?" — הזמנות הפרויקט מפריוריטי, לפי הפריט (לפני "ממתין לאישור" — כדי לקבל ממנו את החותם)
  if (q.kinds.includes('order')) await liveOrders(actor, q, put, live);

  // 4. מה שמחכה לאישור — החותם הבא. מסמך של העובד (לפי מה שכבר נאסף, או הבעלים בפריוריטי)
  const ownerNames = new Set();
  if (!scope.all) {
    const logins = await loginsOf(scope.ids);
    const users = await priorityUsers();
    for (const l of logins) {
      const u = users.find((x) => String(x.USERLOGIN).toLowerCase() === l.toLowerCase());
      if (u?.SNAME) ownerNames.add(u.SNAME);
      ownerNames.add(l);
    }
  }
  for (const w of D.all('SELECT * FROM priority_waiting WHERE org_id = ?', ORG)) {
    const kind = SCREEN_KIND[w.screen];
    const key = `${w.company}:${w.docno}`;
    if (!kind && !docs.has(key)) continue;
    if (!inCompany(w.company)) continue;
    if (!docs.has(key) && !(scope.all || ownerNames.has(w.owner))) continue;
    const it = blank(docs.get(key)?.kind ?? kind, w.company, w.docno);
    it.about = w.party || ''; it.project = w.project || ''; it.projectCode = w.project_code || ''; it.date = isoDay(w.since);
    it.approval = { state: 'waiting', status: w.status, signer: w.signer_user_id ? userName(w.signer_user_id) : '', signerLogin: w.signer || '', since: isoDay(w.since), orders: [] };
    if (w.amount != null && !docs.get(key)?.pay) it.amountHint = Number(w.amount);
    put(it);
  }

  if (q.kinds.includes('contract')) await liveContracts(scope, q, put, live);
  // 5. דרישות שנפתחו ישר בפריוריטי (לא בבוט)
  if (q.kinds.includes('demand')) await liveDemands(scope, put, live);
  if (q.kinds.includes('demand') && scope.proj) await projectDemandDocs(scope, put, live);

  // 🏗️ עובד פרויקט — רק מה שבפרויקטים שלו (ומה שהוא עצמו שלח)
  const me = Number(actor.id);
  const list = [...docs.values()].filter((d) => !scope.proj || d.owners.some((o) => Number(o) === me)
    || ProjectScope.has(scope.proj, d.company, d.projectCode, d.project));
  return { scope, docs: list, errors: live.errors, live };
}

const chunks = (xs, n) => { const out = []; for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n)); return out; };

/** דרישות של העובד מפריוריטי (‎INITUSERLOGIN‎ / ‎OWNERLOGIN‎), בכל החברות */
async function liveDemands(scope, put, live) {
  if ((scope.all && !scope.proj) || !Priority.isEnabled()) return;
  const pairs = await loginPairs(scope.ids);
  if (!pairs.length) return;
  const idOf = (login) => pairs.find((p) => p.login.toLowerCase() === String(login ?? '').toLowerCase())?.id;
  const since = new Date(Date.now() - DEMAND_DAYS * DAY).toISOString().slice(0, 10);
  const jobs = realCompanies().filter((c) => !scope.companies || scope.companies.has(c)).flatMap((c) => chunks(pairs.map((p) => p.login), LOGIN_CHUNK).map((logins) => ({ c, logins })));
  await pool(jobs, async ({ c, logins }) => {
    let list = [];
    try { list = await Priority.myDemands(c, logins, since); } catch (err) { live.errors.push(`${c}: ${err.message}`); return; }
    for (const d of list) {
      const it = blank('demand', c, d.PRDNO);
      it.project = d.PROJDES || ''; it.about = d.PROJDES || ''; it.date = isoDay(d.CURDATE);
      it.note = itemsNote(d.PRDITEMS_SUBFORM);
      it.projectCode = d.PROJDOCNO || ''; it.since = isoDay(d.CURDATE);
      const state = approvalOf(d.STATDES);
      it.approval = { state, status: d.STATDES || '', signerLogin: state === 'waiting' ? (Priority.nextSigner(d) || '') : '', signer: '', since: '', orders: [] };
      it.owners = [idOf(d.INITUSERLOGIN)].filter(Boolean);
      put(it);
    }
  });
}

/** 🏗️ עובד פרויקט — הדרישות של הפרויקטים שלו מפריוריטי, של כל מי שפתח אותן (16.12.26) */
async function projectDemandDocs(scope, put, live) {
  if (!Priority.isEnabled()) return;
  const since = new Date(Date.now() - DEMAND_DAYS * DAY).toISOString().slice(0, 10);
  const projects = scope.proj.projects.filter((p) => !scope.companies || scope.companies.has(p.company)).slice(0, 8);
  await pool(projects, async (p) => {
    let list = [];
    try { list = await Priority.projectDemands(p.company, p.code, since); } catch (err) { live.errors.push(`${p.company}: ${err.message}`); return; }
    for (const d of list) {
      const it = blank('demand', p.company, d.PRDNO);
      it.project = d.PROJDES || p.name; it.about = d.PROJDES || p.name; it.date = isoDay(d.CURDATE);
      it.note = itemsNote(d.PRDITEMS_SUBFORM); it.projectCode = d.PROJDOCNO || p.code; it.since = it.date;
      const state = approvalOf(d.STATDES);
      it.approval = { state, status: d.STATDES || '', signerLogin: state === 'waiting' ? (Priority.nextSigner(d) || '') : '', signer: '', since: '', orders: [] };
      put(it);
    }
  });
}

/**
 * חוזים מפריוריטי (מסך החוזים, קריאה בלבד) — מה שהעובד או המחלקה שלו פתחו (הבעלים / המשתמש בחוזה).
 * הנהלה וכספים — רק לפי מספר ("החוזה CO…"); החוזים מהחשבונות החלקיים ו"ממתין לאישורך" — כבר נאספו.
 */
async function liveContracts(scope, q, put, live) {
  const s = Waiting.screenSpec('MED_PORDERS');
  if (!s || !Priority.isEnabled()) return;
  const lc = (x) => String(x ?? '').toLowerCase();
  const esc = (v) => String(v).replace(/'/g, "''");
  const fields = ['OWNERLOGIN', 'USERLOGIN'].filter((f) => s.fields.includes(f));
  const logins = scope.all ? [] : await loginsOf(scope.ids);
  const mineDoc = (d) => scope.all || fields.some((f) => logins.some((l) => lc(l) === lc(d[f])));
  let filters = [];
  if (q.number) filters = [`contains(${s.key},'${esc(q.number)}')`];
  else if (logins.length && fields.length) filters = chunks(logins, LOGIN_CHUNK).map((ls) => ls.flatMap((l) => fields.map((f) => `${f} eq '${esc(l)}'`)).join(' or '));
  if (!filters.length) return;
  const companies = realCompanies().filter((c) => !scope.companies || scope.companies.has(c));
  await pool(companies.flatMap((c) => filters.map((filter) => ({ c, filter }))), async ({ c, filter }) => {
    let list = [];
    try { list = await Priority.screenDocs(c, s, filter, 50); } catch (err) { if (!Priority.isBlockedScreen(err)) live.errors.push(`${c}: ${err.message}`); return; }
    for (const d of list.filter(mineDoc)) {
      const it = blank('contract', c, d[s.key]);
      it.about = d.CDES || d.SUPDES || ''; it.project = d.PROJDES || ''; it.date = isoDay(d.CURDATE);
      it.total = Number(d.TOTPRICE ?? d.QPRICE ?? 0) || null;
      const state = approvalOf(d.STATDES);
      const g = state === 'waiting' ? Waiting.signerOf(d, s) : {};
      it.approval = { state, status: d.STATDES || '', signerLogin: g.signer || '', signer: '', since: isoDay(g.since), orders: [] };
      it.owners = [];
      put(it);
    }
  });
}

/** מי מחפש בהזמנות: מי שיש לו פריוריטי בבוט (מסמך כלשהו במטריצה), הנהלה וכספים, מנהלי מערכת */
const mayOrders = (actor) => Access.of(actor).docs.length > 0;
const stems = (w) => [...new Set(variants(w).flatMap((v) => (v.length >= 4 ? [v, v.slice(0, -1)] : [v])))];
/** רבים ← יחיד: "שקיות" ← "שקית", "פחים" ← "פח" (מנורמל: ם ← מ) */
const singular = (v) => (v.length >= 4 && v.endsWith('ות') ? [v.slice(0, -2) + 'ת', v.slice(0, -2)] : v.length >= 3 && v.endsWith('ימ') ? [v.slice(0, -2)] : []);
/** האם מילה מהשאלה מופיעה בתיאור הפריט. מילה קצרה (2 אותיות, "פח") — רק כמילה שלמה, לא בתוך "פחית" */
function hits(pdes, w) {
  const words = norm(pdes).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const h = norm(pdes);
  return [...new Set([...stems(w), ...variants(w).flatMap(singular)])].some((v) => (v.length <= 2
    ? words.some((x) => x === v || x === `${v}ימ` || variants(x).includes(v))
    : h.includes(v)));
}
const ORDER_DAYS = 365;

/**
 * "הוזמנה מכולה 6 מטר למגרש 50?" — הפרויקט מהשאלה (בכל החברות, ההתאמה הטובה ביותר), ובהזמנות שלו בשנה האחרונה —
 * השורות שמתאימות לפריט. בלי פריט — ההזמנות האחרונות של הפרויקט. מבוטלת / נדחתה — לא.
 */
async function liveOrders(actor, q, put, live) {
  if (!mayOrders(actor)) { live.ordersDenied = true; return; }
  if (!Priority.isEnabled()) return;
  // 🏗️ עובד פרויקט — רק הפרויקטים שלו (‎project-scope.js‎, 16.12.26)
  const scope = ProjectScope.of(actor);
  // הפרויקט — רק מהמילים של השאלה (בלי "האם", "הוזמן", "מטר") ומהמספרים ("50"); מספר שמופיע בשם — קודם (‎כרמיאל ≠ מגרש 50‎)
  // הזמנה לפי מספר ("מתי מגיע הברזל מ-PO26000123?") — ההזמנה עצמה, בחברות שבהיקף
  const po = String(q.text).match(/PO\s*\d{6,}/i)?.[0]?.replace(/\s+/g, '').toUpperCase();
  if (po) {
    for (const c of ProjectScope.companies(scope, Access.filterCompanies(actor, realCompanies()))) {
      const o = await Priority.orderForNotice(c, po).catch(() => null);
      if (!o?.ORDNAME) continue;
      if (!ProjectScope.has(scope, c, o.PROJDOCNO, o.PROJDES)) { live.outOfScope = [o.PROJDES || o.PROJDOCNO || po]; return; }
      const it = blank('order', c, o.ORDNAME);
      it.about = o.CDES || ''; it.project = o.PROJDES || ''; it.date = isoDay(o.CURDATE); it.score = 0;
      it.note = (o.lines ?? []).slice(0, 4).map((l) => `${l.PDES} ${Number(l.TQUANT ?? 0).toLocaleString('he-IL')} ${l.TUNITNAME ?? ''}`.trim()
        + (isoDay(l.DUEDATE) ? ` · אספקה ${dmy(isoDay(l.DUEDATE))}` : '')).join(' | ');
      it.approval = { state: approvalOf(o.STATDES), status: o.STATDES || '', signer: '', signerLogin: '', since: '', orders: [] };
      put(it);
      live.projects = [o.PROJDES || o.PROJDOCNO || ''].filter(Boolean); live.itemWords = []; live.byNumber = po;
      return;
    }
  }
  const nums = String(q.text).match(/\d{2,}/g) ?? [];
  const ptext = [...q.words.filter((w) => !UNITS.has(w)), ...nums].join(' ');
  const found = [];
  // רק בחברות שהעובד מורשה בהן במטריצה, ושבהיקף שלו
  const cos = ProjectScope.companies(scope, Access.filterCompanies(actor, realCompanies()));
  const allCos = Access.filterCompanies(actor, realCompanies());
  await pool(allCos, async (c) => {
    const list = await Priority.projects(c).catch(() => []);
    for (const p of Priority.matchProjects(list, ptext)) {
      const numHits = nums.filter((n) => new RegExp(`(^|\\D)${n}(\\D|$)`).test(p.des)).length;
      found.push({ c, p, rank: numHits * 100 + p.score, ok: cos.includes(c) && ProjectScope.has(scope, c, p.code, p.des) });
    }
  });
  const inside = found.filter((x) => x.ok);
  const best = Math.max(0, ...inside.map((x) => x.rank));
  let projects = inside.filter((x) => x.rank === best).slice(0, 4);
  // פרויקט שנאמר במפורש (המספר שלו בשאלה) ואינו שלו — לא מחפשים בו, ולא מחליפים אותו בפרויקט אחר
  const outside = found.filter((x) => !x.ok && x.rank >= 100 && x.rank > best);
  if (outside.length) { live.outOfScope = [...new Set(outside.map((x) => x.p.des))].slice(0, 2); return; }
  if (!projects.length) {
    if (!scope.all) {
      // בלי שם פרויקט — הפרויקטים שלו
      projects = scope.projects.filter((p) => cos.includes(p.company)).slice(0, 6).map((p) => ({ c: p.company, p: { code: p.code, des: p.name || p.code } }));
      live.defaulted = 'scope';
    } else {
      // מטה — הבחירה האחרונה שלו (דרישת רכש / קבלת סחורה)
      const c = PriorityPrefs.lastCompany(actor.id);
      const last = c && cos.includes(c) ? PriorityPrefs.of(actor.id, c)?.project : null;
      if (last?.code) { projects = [{ c, p: { code: last.code, des: last.des || last.code } }]; live.defaulted = 'last'; }
    }
  }
  if (!projects.length) { live.needProject = true; return; }
  live.projects = [...new Set(projects.map((x) => x.p.des))];
  live.dateLabel = q.dateLabel;
  const inProject = (w) => live.defaulted ? false : projects.some((x) => stems(w).some((v) => norm(x.p.des).includes(v)));
  const itemWords = q.words.filter((w) => !UNITS.has(w) && !inProject(w));
  live.itemWords = itemWords;
  const since = new Date(Date.now() - ORDER_DAYS * DAY).toISOString().slice(0, 10);
  const scoreOf = (lines) => {
    const scored = lines.map((l) => ({ l, n: itemWords.filter((w) => hits(l.PDES, w)).length }));
    return { scored, score: itemWords.length ? Math.max(0, ...scored.map((x) => x.n)) : 0 };
  };
  const lineText = (l) => `${l.PDES} ${Number(l.TQUANT ?? 0).toLocaleString('he-IL')} ${l.TUNITNAME ?? ''}`.trim()
    + (isoDay(l.DUEDATE) ? ` · אספקה ${dmy(isoDay(l.DUEDATE))}` : '');
  await pool(projects, async ({ c, p }) => {
    let orders = [];
    try { orders = await Priority.projectOrders(c, p.code, since); } catch (err) { live.errors.push(`${c}: ${err.message}`); return; }
    for (const o of orders.filter((x) => approvalOf(x.STATDES) !== 'cancelled' && inRange(q, isoDay(x.CURDATE)))) {
      const { scored, score } = scoreOf(o.PORDERITEMS_SUBFORM ?? []);
      if (itemWords.length && !score) continue;
      // "משאבת בטון" — רק ההזמנות עם הכי הרבה מילים מהפריט (לא כל הזמנת בטון)
      const shown = (itemWords.length ? scored.filter((x) => x.n === score).map((x) => x.l) : (o.PORDERITEMS_SUBFORM ?? [])).slice(0, 2);
      const it = blank('order', c, o.ORDNAME);
      it.about = o.CDES || ''; it.project = o.PROJDES || p.des; it.date = isoDay(o.CURDATE); it.score = score;
      it.note = shown.map(lineText).join(' | ');
      it.approval = { state: approvalOf(o.STATDES), status: o.STATDES || '', signer: '', signerLogin: '', since: '', orders: [] };
      put(it);
    }
  });
  // 🛒 גם בדרישות הרכש של הפרויקט — "שקיות זבל — בדרישה PD…, טיוטא" (16.12.26). רק כשיש פריט
  const demandKeys = [];
  if (itemWords.length) {
    const dsince = new Date(Date.now() - DEMAND_DAYS * DAY).toISOString().slice(0, 10);
    await pool(projects, async ({ c, p }) => {
      let list = [];
      try { list = await Priority.projectDemands(c, p.code, dsince); } catch (err) { live.errors.push(`${c}: ${err.message}`); return; }
      for (const d of list.filter((x) => approvalOf(x.STATDES) !== 'cancelled' && inRange(q, isoDay(x.CURDATE)))) {
        const { scored, score } = scoreOf(d.PRDITEMS_SUBFORM ?? []);
        if (!score) continue;
        demandKeys.push(`${c}:${d.PRDNO}`);
        const it = blank('demand', c, d.PRDNO);
        it.project = d.PROJDES || p.des; it.about = d.PROJDES || p.des; it.date = isoDay(d.CURDATE); it.since = it.date;
        it.projectCode = d.PROJDOCNO || p.code; it.score = score; it.lineHit = true;
        it.note = scored.filter((x) => x.n === score).slice(0, 2).map((x) => lineText(x.l)).join(' | ');
        const state = approvalOf(d.STATDES);
        it.approval = { state, status: d.STATDES || '', signerLogin: state === 'waiting' ? (Priority.nextSigner(d) || '') : '', signer: '', since: '', orders: [] };
        put(it);
      }
    });
  }
  // 🛒 + הדרישות שנפתחו בבוט (סקירה 15.12.26) — גם בלי פריט; דרישה שכבר נמצאה בפריוריטי — לא פעמיים
  const fromPriority = new Set(demandKeys);
  botDemands(q, projects, itemWords, put, (c, no) => fromPriority.has(`${c}:${no}`));
}

/**
 * 🛒 דרישות רכש שנפתחו בבוט בפרויקטים שנמצאו — של כל עובד (מי שרואה את הזמנות הפרויקט רואה גם את הדרישות שלו):
 * "איפה ההזמנה שהמהנדס הוציא אתמול בבוט?" (סקירה 15.12.26). הפרויקט נשמר בדרישה (‎priority_docs.supplier‎ — שם הפרויקט).
 */
function botDemands(q, projects, itemWords, put, seen = () => false) {
  const since = new Date(Date.now() - ORDER_DAYS * DAY).toISOString();
  const rows = D.all("SELECT * FROM priority_docs WHERE org_id = ? AND doc = 'demand' AND docno <> '' AND company <> '' AND created_at >= ? ORDER BY created_at DESC", ORG, since);
  for (const r of rows) {
    const p = projects.find((x) => x.c === r.company && norm(x.p.des) === norm(r.supplier));
    if (!p || !inRange(q, isoDay(r.created_at)) || seen(r.company, r.docno)) continue;
    if (itemWords.length && !itemWords.some((w) => stems(w).some((v) => norm(r.note).includes(v)))) continue;
    if (r.stage === 'cancelled' || r.stage === 'rejected') continue;
    const it = blank('demand', r.company, r.docno);
    it.about = 'דרישת רכש'; it.project = r.supplier; it.note = r.note; it.date = isoDay(r.created_at); it.owners = [r.user_id];
    it.projectCode = p.p.code;
    it.approval.state = { draft: 'draft', waiting: 'waiting' }[r.stage] ?? 'unknown';
    put(it).viaBot = true;
  }
}

/** השלמה מפריוריטי למסמכים שנבחרו (עד 3): דרישה — אושרה? הפכה להזמנה? · שם החותם */
async function enrich(list) {
  await pool(list, async (it) => {
    try {
      if (it.kind === 'demand' && Priority.isEnabled() && (!it.projectCode || (['unknown', 'draft', 'waiting'].includes(it.approval.state) && !it.approval.signer))) {
        const d = await Priority.readDemand(it.company, it.docno);
        if (d) {
          const state = approvalOf(d.STATDES);
          if (!(it.approval.state === 'waiting' && it.approval.signer)) {
            it.approval = { ...it.approval, state, status: d.STATDES || '', signerLogin: state === 'waiting' ? (Priority.nextSigner(d) || '') : '' };
          }
          if (!it.note) it.note = itemsNote(d.PRDITEMS_SUBFORM);
          if (!it.project) it.project = d.PROJDES || '';
          it.projectCode = d.PROJDOCNO || ''; it.since = isoDay(d.CURDATE);
        }
      }
      // מדרישה אחת — כמה הזמנות; מספר הדרישה לפעמים רק בשורות ההזמנה (‎ordersOfDemand‎)
      if (it.kind === 'demand' && it.approval.state === 'approved' && Priority.isEnabled()) {
        it.approval.orders = (await Priority.ordersOfDemand(it.company, it.docno, { project: it.projectCode, since: it.since }))
          .filter((o) => approvalOf(o.STATDES) !== 'cancelled');
      }
    } catch (err) { it.liveError = err.message; }
    if (!it.approval.signer && it.approval.signerLogin) it.approval.signer = await nameOfLogin(it.approval.signerLogin);
  });
  return list;
}

// ---------------------------------------------------------------------------
// התאמה לשאלה
// ---------------------------------------------------------------------------

const hay = (it) => norm([it.about, it.project, it.note, it.docno, it.contract, companyName(it.company)].join(' '));

/** המסמכים שמתאימים לשאלה, הכי מתאים והחדש קודם */
function match(docs, q) {
  let list = q.kinds.length ? docs.filter((d) => q.kinds.includes(d.kind)) : docs.filter((d) => d.kind !== 'contract');
  if (q.number) return list.filter((d) => d.docno.replace(/\D/g, '').includes(q.number) || d.docno.replace(/\D/g, '').endsWith(q.number.slice(-6)));
  if (q.words.length) {
    list = list.map((d) => {
      const h = hay(d);
      return { d, score: q.words.filter((w) => variants(w).some((v) => v.length >= 2 && h.includes(v))).length };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score || String(b.d.date).localeCompare(String(a.d.date))).map((x) => x.d);
    return list;
  }
  return list.sort((a, b) => String(b.date).localeCompare(String(a.date)));
}

// ---------------------------------------------------------------------------
// התשובה
// ---------------------------------------------------------------------------

const gender = (it, m, f) => (KINDS[it.kind]?.f ? f : m);

/** סכומי החוזה: מה שולם ומה ממתין, מהחשבונות החלקיים שלו */
function contractMoney(it) {
  // מי שרואה את החוזה רואה כמה שולם ממנו — כל החשבונות החלקיים שלו, גם של עובדים אחרים
  const run = Payments.nextRun();
  const parts = D.all("SELECT * FROM payment_items WHERE org_id = ? AND company = ? AND type = 'partial'", ORG, it.company)
    .map((row) => ({ row, d: json(row.data, null) })).filter((x) => x.d?.contract === it.docno).map((x) => payOf(x.row, x.d, run));
  const sum = (xs) => xs.reduce((s, p) => s + (p.amount || 0), 0);
  const paid = parts.filter((p) => p.state === 'paid');
  const open = parts.filter((p) => !['paid', 'cancelled'].includes(p.state));
  const next = open.map((p) => p.payDay).filter(Boolean).sort()[0] ?? '';
  return { count: parts.length, paidCount: paid.length, paid: sum(paid), open: sum(open), next };
}

function headline(it, q, docs) {
  const a = it.approval.state;
  if (it.kind === 'contract' && (q.wants.paid || q.howMuch)) {
    const m = contractMoney(it);
    return m.paidCount ? `💰 *שולמו ${money(m.paid)}* מהחוזה (${m.paidCount} ${m.paidCount === 1 ? 'חשבון חלקי' : 'חשבונות חלקיים'})`
      : '❌ *עוד לא שולם* מהחוזה';
  }
  if (q.wants.invoice && it.kind === 'receipt') {
    const inv = invoiceOf(it);
    if (inv === 'none') return '❌ *לא* — עוד לא נפתחה עליה חשבונית ספק';
    if (inv === 'partial') return '🟡 *בחלקה* — על חלק מהשורות כבר נפתחה חשבונית ספק, על השאר עוד לא';
    if (inv === 'yes') return '✅ *כן* — נפתחה עליה חשבונית ספק';
    if (a === 'waiting' || a === 'draft') return `❌ *לא* — הקבלה עוד ${a === 'draft' ? 'טיוטא' : 'מחכה לאישור'}, ועוד אין עליה חשבונית ספק`;
    if (a === 'cancelled') return '🗑️ *בוטלה*';
  }
  if (q.wants.paid) {
    const p = it.pay;
    if (!p) {
      if (a === 'waiting') return `❌ *עוד לא* — ${gender(it, 'הוא', 'היא')} עוד מחכה לאישור`;
      if (a === 'draft') return '❌ *עוד לא* — עדיין טיוטא בפריוריטי';
      if (a === 'cancelled') return `🗑️ ${gender(it, 'בוטל', 'בוטלה')}`;
      return '❌ *עוד לא שולם* — ועוד לא ברשימת התשלומים';
    }
    return {
      paid: '✅ *כן, שולם*', guess: '💡 *בבדיקה* — נמצא תשלום באותו סכום, הנהלת החשבונות מאשרת', late: '⚠️ *עוד לא שולם* — וזה באיחור',
      cancelled: `🗑️ ${gender(it, 'בוטל', 'בוטלה')}`
    }[p.state] ?? '❌ *עוד לא שולם*';
  }
  if (a === 'waiting') return `⏳ *עוד לא ${gender(it, 'אושר', 'אושרה')}*`;
  if (a === 'approved') return `✅ *כן, ${gender(it, 'אושר', 'אושרה')}*`;
  if (a === 'final') return '✅ *כן* — הקבלה סופית בפריוריטי';
  if (a === 'draft') return '📝 *עוד לא* — עדיין טיוטא בפריוריטי';
  if (a === 'cancelled') return `🗑️ *${gender(it, 'בוטל', 'בוטלה')}*`;
  return '';
}

/**
 * חשבונית ספק על קבלת סחורה (16.12.26): ברשימת התשלומים נמצאות רק שורות הקבלה **שעוד לא בחשבונית** (‎payments.js‎),
 * ומספרי החשבוניות של מה שכבר בחשבונית — ב-‎invoices‎. ‎none‎ / ‎partial‎ / ‎yes‎, או ‎''‎ — לא ידוע.
 */
function invoiceOf(it) {
  const p = it.pay;
  if (it.kind !== 'receipt' || !p) return '';
  if (p.stage === 'open') return p.invoices.length ? 'partial' : 'none';
  if (p.stage === 'invoiced' || (p.stage === 'paid' && p.paidHow !== 'manual')) return 'yes';
  return '';
}

function invoiceLine(it) {
  const inv = invoiceOf(it);
  const when = it.pay?.seen ? ` (לפי פריוריטי, נבדק ${dmy(it.pay.seen)})` : '';
  if (inv === 'none') return `🧾 עוד לא נפתחה עליה חשבונית ספק${when}`;
  if (inv === 'partial') return `🧾 חלק מהשורות כבר בחשבונית ${it.pay.invoices.join(', ')} — על השאר עוד לא נפתחה חשבונית ספק${when}`;
  return '';
}

function payLine(p) {
  if (!p) return '';
  const amt = p.amount ? ` · ${money(p.amount, p.currency)}` : '';
  switch (p.state) {
    case 'paid': return `💰 שולם ב-*${dmy(p.paidAt) || '—'}*${p.paymentRef ? ` (${p.paymentRef})` : ''}${amt}${p.how === 'amount' ? ' — זוהה לפי סכום' : p.how === 'board' || p.how === 'guess' ? ' — עוד בלי חשבונית מס' : ''}`;
    case 'guess': return `💡 נמצא תשלום באותו סכום ב-${dmy(p.paidAt)}${p.paymentRef ? ` (${p.paymentRef})` : ''}${amt} — בבדיקה בהנהלת החשבונות`;
    case 'invoiced': return `🧾 בחשבונית ${p.invoices.join(', ') || 'ספק'}${p.payDay ? ` · ישולם ב-*${dmy(p.payDay)}*` : ''}${amt}`;
    case 'scheduled': return `📅 ישולם ב-*${dmy(p.payDay)}*${amt}${p.terms ? ` (${p.terms})` : ''}${p.closedRun ? ` — הרשימה ל-${dmy(p.closedRun)} כבר נסגרה` : ''}`;
    case 'late': return `⚠️ היה אמור להיות משולם ב-${dmy(p.payDay)}${amt}. כדאי לבדוק עם הנהלת החשבונות`;
    case 'none': return `ℹ️ אין לו תנאי תשלום בפריוריטי, אז מועד התשלום לא ידוע${amt}. כדאי לבדוק עם הנהלת החשבונות`;
    case 'gone': return `ℹ️ יצא מרשימת התשלומים — עוד לא ברור אם עבר לחשבונית או בוטל${amt}`;
    case 'cancelled': return '🗑️ בוטל בפריוריטי';
    default: return '';
  }
}

/** תשובה מלאה על מסמך אחד */
function render(it, q, docs, actorId) {
  const k = KINDS[it.kind];
  const about = [it.about, it.project && it.project !== it.about ? it.project : ''].filter(Boolean).join(' · ');
  const lines = [headline(it, q, docs).trim(), `${k.icon} *${k.label} ${it.docno}*${about ? ` — ${about}` : ''}`];
  if (it.note) lines.push(`📝 ${it.note}`);
  const owner = it.owners.length && !it.owners.map(Number).includes(Number(actorId)) ? userName(it.owners[0]) : '';
  lines.push(`🏢 ${companyName(it.company)}${owner ? ` · של ${owner}` : ''}`);
  const a = it.approval;
  if (a.state === 'waiting') lines.push(`⏳ מחכה לאישור${a.signer ? ` של *${a.signer}*` : ''}${a.since ? ` מ-${dmy(a.since)}` : ''}`);
  else if (a.state === 'draft') lines.push('📝 עדיין טיוטא — עוד לא עבר לאישור');
  if (a.orders?.length) {
    // מדרישה אחת יכולות להיפתח כמה הזמנות (לספקים שונים)
    if (a.orders.length > 1) lines.push(`🧾 נפתחו ממנה ${a.orders.length} הזמנות:`);
    for (const o of a.orders.slice(0, 5)) lines.push(`${a.orders.length > 1 ? '• ' : '🧾 הפכה להזמנה '}*${o.ORDNAME}*${o.CDES ? ` לספק ${o.CDES}` : ''}${o.STATDES ? ` (${o.STATDES})` : ''}`);
  }
  else if (it.kind === 'demand' && a.state === 'approved') lines.push('🧾 עוד לא נפתחה ממנה הזמנה לספק');
  if (it.kind === 'contract') {
    const m = contractMoney(it);
    if (a.status && a.state !== 'waiting') lines.push(`📑 סטטוס בפריוריטי: ${a.status}`);
    if (m.count) {
      lines.push(m.paidCount ? `💰 שולם מהחוזה עד היום: *${money(m.paid)}*${it.total ? ` מתוך ${money(it.total)}` : ''} (${m.paidCount}/${m.count} חשבונות חלקיים)`
        : `💰 עוד לא שולם מהחוזה${it.total ? ` (סכום החוזה ${money(it.total)})` : ''}`);
      if (m.open) lines.push(`📅 ממתין לתשלום: ${money(m.open)}${m.next ? ` · הקרוב ב-*${dmy(m.next)}*` : ''}`);
    } else lines.push('💰 עוד אין חשבונות חלקיים מהחוזה ברשימת התשלומים');
  } else {
    const pl = payLine(it.pay);
    if (pl) lines.push(pl);
    else if (q.wants.paid && ['final', 'approved'].includes(a.state)) lines.push('ℹ️ עוד לא נכנס לרשימת התשלומים ל-15. אם עבר זמן — כדאי לבדוק עם הנהלת החשבונות');
    lines.push(invoiceLine(it));
  }
  if (it.liveError) lines.push('ℹ️ לא הצלחתי לבדוק בפריוריטי את המצב העדכני — זה המצב האחרון שידוע לי');
  return lines.filter(Boolean).join('\n');
}

const optionLabel = (it) => `${KINDS[it.kind].short} ${it.docno}`.slice(0, 20);
const brief = (it) => {
  const about = [it.about, it.note].filter(Boolean).join(' · ');
  return `• ${KINDS[it.kind].icon} ${KINDS[it.kind].label} ${it.docno}${about ? ` — ${about}` : ''}${it.date ? ` (${dmy(it.date)})` : ''}`;
};
const kindWords = (q) => (q.kinds.length === 1 ? KINDS[q.kinds[0]].label : 'מסמך');
const MINE_BTN = 'התשלומים שלי 💰';

/** כמה מסמכים מתאימים — שואלים על איזה, בכפתורים (עד 3). ‎draft‎ שומר אותם */
function choose(list, q, { intro } = {}) {
  const top = list.slice(0, MAX_OPTIONS);
  const lines = [intro ?? `מצאתי ${list.length} — על ${q.kinds.length === 1 && KINDS[q.kinds[0]].f ? 'איזו' : 'איזה'}?`, ...top.map(brief)];
  if (list.length > MAX_OPTIONS) lines.push(`יש עוד ${list.length - MAX_OPTIONS}. אפשר לכתוב ספק, פרויקט או מספר.`);
  return {
    text: lines.join('\n'),
    buttons: top.map(optionLabel),
    draft: { kind: KIND, q, options: top },
    result: `${list.length} מסמכים — בחירה`
  };
}

/** "התשלומים שלי" — מה שעוד ממתין, לפי המועד, ומה ששולם בחודש האחרון */
async function mineSummary(actor, { today } = {}) {
  const q = { ...parse(''), noAll: true, wants: { paid: true, approved: false } };
  const { docs } = await gather(actor, q, { today });
  const withPay = docs.filter((d) => d.pay && d.kind !== 'contract');
  const open = withPay.filter((d) => ['scheduled', 'late', 'none', 'invoiced', 'guess'].includes(d.pay.state))
    .sort((a, b) => (a.pay.payDay || '9999').localeCompare(b.pay.payDay || '9999'));
  const monthAgo = new Date(Date.now() - 30 * DAY).toISOString().slice(0, 10);
  const paid = withPay.filter((d) => d.pay.state === 'paid' && d.pay.paidAt >= monthAgo);
  if (!open.length && !paid.length) return { text: 'אין כרגע מסמכים שלך שמחכים לתשלום, ולא שולם לך כלום בחודש האחרון.', buttons: [], result: 'התשלומים שלי — ריק' };
  const state = (d) => ({ late: '⚠️ באיחור', none: 'בלי מועד', invoiced: `בחשבונית · ${dmy(d.pay.payDay)}`, guess: '💡 בבדיקה' }[d.pay.state] ?? dmy(d.pay.payDay));
  const lines = [`💰 *התשלומים שלך*${open.length ? ` — ${open.length} ממתינים` : ''}`];
  for (const d of open.slice(0, 8)) lines.push(`• ${KINDS[d.kind].label} ${d.docno} · ${d.about} · ${money(d.pay.amount, d.pay.currency)} — ${state(d)}`);
  if (open.length > 8) lines.push(`ועוד ${open.length - 8}…`);
  if (paid.length) lines.push(`✅ שולמו בחודש האחרון: ${paid.length} (${money(paid.reduce((s, d) => s + d.pay.amount, 0))})`);
  if (appRoot()) lines.push(`כל הרשימה: ${appRoot()}/priority/payments`);
  return { text: lines.join('\n'), buttons: [], result: `התשלומים שלי: ${open.length} ממתינים, ${paid.length} שולמו` };
}

/**
 * שאלה מהעובד. ‎null‎ — לא שאלה כזו. אחרת ‎{ text, buttons, draft?, result, errors? }‎.
 * ‎actor‎ — ‎{ type: 'user', id, role }‎.
 */
// 📅 "אתמול בלבד" מיד אחרי תשובה — אותה שאלה, בטווח החדש (סקירה 15.12.26)
const REFINE_MS = 15 * 60 * 1000;
const lastAsk = new Map();
const FILLER = /(?<![\u0590-\u05FF])(?:רק|בלבד|את|ה|של|תציג|תראה|תסנן|לי|אז|ו?תודה|זה|הזמנות|ההזמנות|מסמכים|המסמכים)(?![\u0590-\u05FF])/g;
function isRefine(userId, text) {
  const t = String(text ?? '').trim();
  const last = lastAsk.get(Number(userId));
  if (!t || t.length > 60 || !last || Date.now() - last.at > REFINE_MS) return false;
  const r = dateRange(t);
  if (!r.from) return false;
  return !r.rest.replace(FILLER, ' ').replace(/[^\u0590-\u05FFa-zA-Z0-9]/g, '').trim();
}

/*
 * ↩️ תיקון של השאלה הקודמת תוך רבע שעה (סקירה 17.12.26): "הכוונה למבואות?", "לא, התכוונתי לאלעד 50",
 * "התכוונתי ל הרם רועי" — אותה שאלה (הזמנה / תשלום) על מה שתוקן. ‎null‎ — לא תיקון, או שאין שאלה קודמת.
 */
const CORRECT = /^\P{L}*(?:לא[,.\s]+)?(?:התכוונתי|התכוונו|הכוונה|כוונתי|קיוונתי)\s*(?:(?:ל|ב)[-\s]?)?(.+?)[?？.!\s]*$/u;
function correction(userId, text) {
  const t = String(text ?? '').trim();
  const last = lastAsk.get(Number(userId));
  if (!t || t.length > 80 || !last || Date.now() - last.at > REFINE_MS) return null;
  const m = t.match(CORRECT);
  if (!m || !m[1].trim()) return null;
  const rest = m[1].trim().replace(/^(?:ל|ב)\s+/, '');
  const q = parse(last.text);
  if (q.kinds.includes('order')) return `האם יש הזמנה ב${rest}`;
  if (q.wants.paid) return `האם שולם ל${rest}`;
  return `${last.text.replace(/[?？]+\s*$/, '')} ${rest}`;
}

async function request(actor, text, opts = {}) {
  const t = String(text ?? '').trim();
  if (actor?.type === 'user' && !isRequest(t) && isRefine(actor.id, t)) {
    text = `${dateRange(lastAsk.get(Number(actor.id)).text, opts.today || israelToday()).rest} ${t}`;
  }
  const r = await requestInner(actor, text, opts);
  alertErrors(r?.errors);
  return r;
}

// ---------------------------------------------------------------------------
// ✍️ ממתין לאישורי · 📤 ששלחתי לאישור — מהטבלאות של "ממתין לאישורך" (‎priority-waiting.js‎), בלי פנייה לפריוריטי
// ---------------------------------------------------------------------------

const SHOW_MAX = 10;
const asOf = (at) => (at ? ` (נכון ל-${new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit' }).format(new Date(at))})` : '');
const screenLink = () => (appRoot() ? `כל הפרטים והקישור לכל מסמך: ${appRoot()}/priority` : '');
const ago = (days) => (days >= 1 ? ` · ${days === 1 ? 'יום' : `${days} ימים`}` : ' · מהיום');
// 🏗️ בפרויקט שהוא מנהל — מי הכין (03.12.26)
const what = (c) => [`${c.type} *${c.docno}*`, c.party, c.project, Number.isFinite(Number(c.amount)) && c.amount ? money(c.amount) : '',
  c.viaProject ? `📁 הכין: ${c.owner || 'מישהו אחר'}` : ''].filter(Boolean).join(' · ');
const more = (n) => (n > SHOW_MAX ? [`ועוד ${n - SHOW_MAX}…`] : []);

/** "מה ממתין לאישורי?" — כחותם הבא או כמחליף. הוותיק קודם */
async function waitingForMe(actor) {
  const { items, at } = await Waiting.forUser(actor.id);
  const mine = items.filter((c) => c.role === 'sign' || c.role === 'alt');
  if (!mine.length) return { text: `✅ אין כרגע שום דבר שממתין לאישור שלך בפריוריטי${asOf(at)}.`, buttons: [], result: 'ממתין לאישורי — ריק' };
  const lines = [`✍️ *ממתינים לאישור שלך — ${mine.length}*${asOf(at)}`];
  for (const c of mine.slice(0, SHOW_MAX)) {
    lines.push(`• ${c.level === 'late' ? '🔴 ' : c.level === 'warn' ? '🟠 ' : ''}${what(c)}${ago(c.days)}${c.altFor ? ` (במקום ${c.altFor})` : ''}`);
  }
  lines.push(...more(mine.length), '', 'האישור עצמו — בפריוריטי.', screenLink());
  return { text: lines.filter((l, i, a) => l || a[i - 1]).join('\n').trim(), buttons: [], result: `ממתין לאישורי: ${mine.length}` };
}

/** "מה שלחתי לאישור?" — ממתין (אצל מי, כמה זמן) · אושר (מי, מתי, ומתי ישולם) · נדחה (מי, מתי). ‎onlyOpen‎ — "וטרם אושר" */
async function sentByMe(actor, { onlyOpen = false } = {}) {
  const { items, at } = await Waiting.forUser(actor.id);
  const sent = items.filter((c) => c.role === 'sent');
  const open = sent.filter((c) => c.state === 'wait');
  const ok = onlyOpen ? [] : sent.filter((c) => c.state === 'ok');
  const bad = onlyOpen ? [] : sent.filter((c) => c.state === 'bad');
  if (!open.length && !ok.length && !bad.length) {
    return { text: onlyOpen ? `✅ כל מה ששלחת לאישור כבר טופל — אין מסמך שלך שמחכה לאישור${asOf(at)}.` : `לא מצאתי מסמכים ששלחת לאישור לאחרונה${asOf(at)}.`, buttons: [], result: 'ששלחתי לאישור — ריק' };
  }
  const lines = [];
  if (open.length) {
    lines.push(`⏳ *עוד לא אושרו — ${open.length}*${asOf(at)}`);
    for (const c of open.slice(0, SHOW_MAX)) lines.push(`• ${what(c)} — מחכה ל*${c.waitingFor || 'החותם הבא'}*${ago(c.days)}`);
    lines.push(...more(open.length));
  } else if (onlyOpen) lines.push(`✅ אין מסמך שלך שמחכה לאישור${asOf(at)}.`);
  const payText = (p) => (!p ? '' : p.stage === 'invoiced' ? ' · בחשבונית' : p.payDay ? ` · ישולם ב-${dmy(p.payDay)}` : '');
  if (ok.length) {
    lines.push('', `✅ *אושרו — ${ok.length}*`);
    for (const c of ok.slice(0, SHOW_MAX)) lines.push(`• ${what(c)} — ${c.decidedBy ? `אישר ${c.decidedBy}` : 'אושר'}${c.decidedAt ? ` ב-${dmy(isoDay(c.decidedAt))}` : ''}${payText(c.pay)}`);
    lines.push(...more(ok.length));
  }
  if (bad.length) {
    lines.push('', `❌ *נדחו — ${bad.length}*`);
    for (const c of bad.slice(0, SHOW_MAX)) lines.push(`• ${what(c)} — ${c.decidedBy ? `דחה ${c.decidedBy}` : 'נדחה'}${c.decidedAt ? ` ב-${dmy(isoDay(c.decidedAt))}` : ''}${c.docStatus ? ` (${c.docStatus})` : ''}`);
    lines.push(...more(bad.length));
  }
  const link = screenLink();
  if (link) lines.push('', link);
  return { text: lines.join('\n').trim(), buttons: [], result: `ששלחתי לאישור: ${open.length} ממתינים, ${ok.length} אושרו, ${bad.length} נדחו` };
}

async function requestInner(actor, text, { today, topic = false } = {}) {
  const t = String(text ?? '').trim();
  if (actor?.type !== 'user' || !(isRequest(t) || (topic && isTopic(t)))) return null;
  if (MINE_LIST.test(t)) return mineSummary(actor, { today });
  if (WAIT_ME.test(t)) return waitingForMe(actor);
  if (SENT_Q.test(t)) return sentByMe(actor, { onlyOpen: NOT_YET.test(t) });
  let q = parse(t, { today });
  lastAsk.set(Number(actor.id), { text: t, at: Date.now() });
  const gathered = await gather(actor, q, { today });
  const { scope, errors, live } = gathered;
  // 📅 "מאתמול", "מ-14.12" — רק מסמכים מהטווח (בשאלה על מספר מסמך — לא מסננים)
  const docs = q.from && !q.number ? gathered.docs.filter((d) => d.kind === 'order' || d.viaBot || d.lineHit || inRange(q, d.date)) : gathered.docs;
  if (q.kinds.includes('order')) {
    lastOrderAsk.set(Number(actor.id), { at: Date.now(), project: live.defaulted ? '' : (live.projects?.length === 1 ? live.projects[0] : '') });
    return { ...(await ordersAnswer(docs, live)), errors };
  }
  // "של יוסי" — השם אינו מילת חיפוש
  if (scope.person) q = { ...q, words: q.words.filter((w) => w !== q.personWord) };
  const list = match(docs, q);
  const who = scope.person ? ` של ${scope.person.full_name}` : q.mineOnly || scope.ids.size === 1 ? ' שלך' : '';
  if (!list.length) {
    const recent = match(docs, { ...q, words: [], number: '' }).slice(0, MAX_OPTIONS);
    const what = `${kindWords(q)}${who}${q.number ? ` מספר ${q.number}` : q.words.length ? ` שמתאים ל"${q.words.join(' ')}"` : ''}`;
    if (recent.length && (q.words.length || q.number)) {
      return { ...choose(recent, q, { intro: `לא מצאתי ${what}. אלה האחרונים:` }), result: `לא נמצא — ${recent.length} אחרונים`, errors };
    }
    return {
      text: `לא מצאתי ${what}.\nאם הוא נפתח בפריוריטי בשם של מישהו אחר — הוא לא משויך אליך.`,
      buttons: [], result: `לא נמצא: ${q.kinds.join(',') || 'כל הסוגים'} ${q.number || q.words.join(' ')}`.trim(), errors
    };
  }
  if (list.length > 1) return { ...choose(list, q), errors };
  const [it] = await enrich(list.slice(0, 1));
  return { text: render(it, q, docs, actor.id), buttons: it.pay ? [MINE_BTN] : [], result: `${it.kind} ${it.docno}: ${it.approval.state}/${it.pay?.state ?? '-'}`, errors };
}

const ORDER_SHOWN = 5;
/** "הוזמן?" — כן / לא, ואז ההזמנות שנמצאו (עד 5): ספק, השורות, הסטטוס, ואצל מי מחכה */
async function ordersAnswer(docs, live) {
  if (live.ordersDenied) return { text: 'חיפוש בהזמנות הרכש פתוח רק למי שעובד עם פריוריטי בבוט. אם צריך — פנו למנהל המערכת.', buttons: [], result: 'הזמנות — אין הרשאה' };
  if (live.outOfScope) {
    return { text: `🔒 אין לך גישה ל${live.outOfScope.join(' / ')} — אפשר לבדוק רק בפרויקטים שלך.\nאם צריך גישה — פנו למנהל המערכת.`, buttons: [], result: `הזמנות — פרויקט מחוץ להיקף: ${live.outOfScope.join(', ')}` };
  }
  if (live.needProject) return { text: 'לאיזה פרויקט? כתבו את שם הפרויקט או המגרש, למשל "הוזמנה מכולה למגרש 50?"', buttons: [], result: 'הזמנות — בלי פרויקט' };
  const fin = (w) => w.replace(/[כמנפצ]$/, (c) => ({ 'כ': 'ך', 'מ': 'ם', 'נ': 'ן', 'פ': 'ף', 'צ': 'ץ' })[c]);
  const what = live.byNumber ? `הזמנה ${live.byNumber}` : live.itemWords?.length ? `"${live.itemWords.map(fin).join(' ')}"` : 'הזמנות';
  const where = (live.projects ?? []).join(', ') + (live.dateLabel ? ` ${live.dateLabel}` : '');
  // בלי שם פרויקט — אומרים איפה חיפשנו
  const whereNote = live.defaulted === 'scope' ? ' (הפרויקטים שלך)' : live.defaulted === 'last' ? ' (הבחירה האחרונה שלך — לפרויקט אחר כתבו את שמו)' : '';
  const top = Math.max(0, ...docs.filter((d) => d.kind === 'order').map((d) => d.score ?? 0));
  const orders = docs.filter((d) => d.kind === 'order' && (d.score ?? 0) === top)
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const dtop = Math.max(0, ...docs.filter((d) => d.lineHit).map((d) => d.score ?? 0));
  const demands = docs.filter((d) => d.lineHit && (d.score ?? 0) === dtop && (!orders.length || dtop >= top))
    .sort((a, b) => String(b.date).localeCompare(String(a.date)));
  const botDocs = docs.filter((d) => d.kind === 'demand' && d.viaBot).sort((a, b) => String(b.date).localeCompare(String(a.date)));
  if (!orders.length && !demands.length && !botDocs.length) {
    return { text: `❌ *לא מצאתי הזמנה* של ${what} ב${where}${whereNote}${live.dateLabel ? '' : ' בשנה האחרונה'} — וגם לא בדרישות הרכש.`, buttons: [], result: `הזמנות — לא נמצא: ${what} / ${where}` };
  }
  await enrich([...orders.slice(0, ORDER_SHOWN), ...demands.slice(0, ORDER_SHOWN), ...botDocs.slice(0, ORDER_SHOWN)]);
  const st = orders.map((o) => o.approval.state);
  const head = !orders.length ? '🛒 *עוד לא הוזמן — יש דרישת רכש*'
    : st.includes('approved') ? '✅ *כן, הוזמן*'
      : st.includes('waiting') ? '⏳ *יש הזמנה — עוד לא אושרה*' : '📝 *יש טיוטת הזמנה — עוד לא אושרה*';
  const lines = [`${head} — ${what} ב${where}${whereNote}`];
  for (const o of orders.slice(0, ORDER_SHOWN)) {
    const a = o.approval;
    const status = a.state === 'waiting' ? `מחכה לאישור${a.signer ? ` של ${a.signer}` : ''}` : a.status;
    lines.push(`🧾 *${o.docno}* · ${o.about} · ${status}${o.date ? ` · ${dmy(o.date)}` : ''}`);
    if (o.note) lines.push(`   ${o.note}`);
  }
  if (orders.length > ORDER_SHOWN) lines.push(`ועוד ${orders.length - ORDER_SHOWN} הזמנות.`);
  if (demands.length) {
    for (const d of demands.slice(0, 3)) if (!d.approval.signer && d.approval.signerLogin) d.approval.signer = await nameOfLogin(d.approval.signerLogin);
    if (orders.length) lines.push('', '🛒 *בדרישות הרכש:*');
    for (const d of demands.slice(0, 3)) {
      const a = d.approval;
      const status = a.state === 'draft' ? 'טיוטא — עוד לא נשלחה לאישור' : a.state === 'waiting' ? `מחכה לאישור${a.signer ? ` של ${a.signer}` : ''}` : a.status;
      lines.push(`🛒 *${d.docno}* · ${status}${d.date ? ` · ${dmy(d.date)}` : ''}`);
      if (d.note) lines.push(`   ${d.note}`);
    }
  }
  if (botDocs.length) lines.push('', `🛒 *דרישות רכש שנפתחו בבוט — ${botDocs.length}*`);
  for (const d of botDocs.slice(0, ORDER_SHOWN)) {
    const a = d.approval;
    const status = a.orders?.length ? `הפכה להזמנה ${a.orders.map((o) => o.ORDNAME).join(', ')}`
      : a.state === 'waiting' ? `מחכה לאישור${a.signer ? ` של ${a.signer}` : ''}`
        : a.state === 'draft' ? 'טיוטא — עוד לא נשלחה לאישור' : a.status || (a.state === 'approved' ? 'אושרה' : 'בטיפול');
    const by = d.owners.length ? userName(d.owners[0]) : '';
    lines.push(`📝 *${d.docno}* · דרישת רכש${by ? ` · פתח/ה בבוט: ${by}` : ''} · ${status}${d.date ? ` · ${dmy(d.date)}` : ''}`);
    if (d.note) lines.push(`   ${d.note}`);
  }
  return { text: lines.join('\n'), buttons: [], result: `הזמנות: ${orders.length}, דרישות: ${demands.length}, דרישות מהבוט: ${botDocs.length} (${what} / ${where})` };
}

/**
 * תשובה לשאלה "על איזה?" — כפתור, מספר המסמך, או מילה שמצמצמת ("של ברזל"). ‎null‎ — לא תשובה לשאלה הזו.
 */
async function answer(actor, draft, text, { today } = {}) {
  if (draft?.kind !== KIND || !Array.isArray(draft.options)) return null;
  const t = String(text ?? '').trim();
  const n = norm(t);
  const digits = n.replace(/\D/g, '');
  const sameNo = (o) => { const d = o.docno.replace(/\D/g, ''); return digits.length >= 2 && (d === digits || (digits.length >= 4 && d.includes(digits))); };
  let pick = draft.options.find((o) => norm(optionLabel(o)) === n || norm(o.docno) === n || sameNo(o));
  if (!pick && !isRequest(t)) {
    const words = n.split(/\s+/).filter((w) => w.length >= 2 && !isStop(w));
    const hits = words.length ? draft.options.filter((o) => words.some((w) => variants(w).some((v) => hay(o).includes(v)))) : [];
    if (hits.length === 1) [pick] = hits;
  }
  if (!pick) return null;
  // המצב העדכני — לא מה שנשמר בשאלה
  const { docs } = await gather(actor, { ...draft.q, number: '', words: [] }, { today });
  const it = docs.find((d) => d.key === pick.key && d.kind === pick.kind) ?? pick;
  await enrich([it]);
  return { text: render(it, draft.q, docs, actor.id), buttons: it.pay ? [MINE_BTN] : [], result: `${it.kind} ${it.docno}: ${it.approval.state}/${it.pay?.state ?? '-'}` };
}

const ALERT_KEY = 'my_docs_alert_at';
const ALERT_GAP = 6 * 3600000;
/** קריאה מפריוריטי נכשלה — לעובד לא (הוא מקבל את מה שידוע), למנהלי המערכת — פעם ב-6 שעות */
function alertErrors(errors) {
  if (!errors?.length) return;
  const last = Number(D.getSetting(ALERT_KEY, 0)) || 0;
  if (Date.now() - last < ALERT_GAP) return;
  D.setSetting(ALERT_KEY, Date.now());
  Approvals.alertAdmins('"מה קרה עם המסמך שלי" — קריאה מפריוריטי נכשלה', `העובד קיבל את המצב האחרון שידוע במשימון. הפרטים: ${errors.slice(0, 3).join(' | ')}`.slice(0, 600));
}

const _reset = () => { prUsers = null; lastAsk.clear(); lastOrderAsk.clear(); };

module.exports = { WAIT_ME, SENT_Q, KIND, KINDS, MINE_BTN, isRequest, isTopic, continuation, correction, isRefine, dateRange, parse, request, answer, itemsNote, approvalOf, match, gather, render, _reset };
