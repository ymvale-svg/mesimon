'use strict';
/**
 * 🧾 "לחשבונית ספק" — כפתור בלוח התשלומים (הוחלט 01.12.26; "אפיון — מעקב אישורים ותשלומים.md" סעיף 9).
 *
 * מי: רק מחלקת כספים / הנהלת חשבונות (‎PriorityAccess.isFinance‎) ומנהל מערכת. לחיצה ליד שורה ← משימון יוצר בפריוריטי, בחברה
 * של המסמך, **חשבונית ספק בטיוטא** ומושך לתוכה את התעודה (כמו "משיכת תעודות" במסך) ← מחזיר קישור שפותח את החשבונית בפריוריטי,
 * והעובד משלים שם ומשייך את התשלום.
 *
 *   • **שלב ראשון — קבלות סחורה** (נבדק ב-test11). חשבון חלקי וחשבון עסקה — אחרי בדיקה (חשבון חלקי צריך מאשר ב-test11;
 *     חשבון עסקה — לברר איך הוא הופך לחשבונית).
 *   • **לא פעמיים:** החשבונית שנוצרה לכל שורה נשמרת (‎payments_to_invoice‎). לחיצה שנייה — אם היא עוד קיימת ומושכת את התעודה,
 *     מחזירים אותה; נמחקה במסך, או שהתעודה הוסרה ממנה — יוצרים חדשה.
 *   • **בלי הקלדה** (הוחלט 01.12.26): כפתור אחד, והכל נמשך מהתעודה. פריוריטי מחייבת "מספר חשבונית" (‎BOOKNUM‎) ותאריך כבר ביצירה
 *     (נבדק ב-test11: "חסר מספר חשבונית", "חסר תאריך") — לכן ממלאים זמנית את האסמכתא של התעודה (ואם אין — מספר התעודה) ואת
 *     התאריך של היום, והעובד מתקן במסך בפריוריטי. מספר שכבר קיים לספק — ניסיון שני עם מספר התעודה.
 *   • המשיכה נכשלה אחרי שהחשבונית נוצרה — הטיוטא נשארת (אי אפשר למחוק דרך ה-API), וחוזרים עם הקישור אליה ועם הסיבה.
 *   • חשבון הוצאה — עוד לא: בחשבונית שנמשכה מתעודה פריוריטי שמה את החשבון לבד בפקודת היומן (נבדק). לברר אם צריך הצעה.
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;
const Access = require('./priority-access');

const ORG = 1;
const MAP = 'payments_to_invoice';   // { ref: { company, ivnum, docno, at, by } } — מצב פנימי (בקטלוג)
const TYPES = new Set(['receipt']);   // שלב ראשון

class ToInvoiceError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); }
}

/** מי רואה את הכפתור: מחלקת כספים / הנהלת חשבונות, ומנהל מערכת */
const allowed = (actor) => Boolean(actor && actor.type === 'user' && (Access.isAdmin(actor) || Access.isFinance(actor.id)));
/** אילו שורות: קבלות סחורה (בינתיים) */
const supports = (type) => TYPES.has(type);

const drafts = () => D.getSetting(MAP, {}) ?? {};
/** החשבוניות שנוצרו מהלוח — לתצוגה ליד השורה: ‎{ ref: { ivnum, link } }‎ */
function draftsFor(refs) {
  const all = drafts();
  const out = {};
  for (const ref of refs) {
    const d = all[ref];
    if (d) out[ref] = { ivnum: d.ivnum, link: Priority.docLink(d.company, 'PINVOICES', d.ivnum) };
  }
  return out;
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());

/**
 * יצירת חשבונית ספק לשורה ‎ref‎ (‎חברה:סוג:מספר‎). ‎{ ivnum, link, existing }‎.
 * זורק ‎ToInvoiceError‎ עם הודעה לעובד (‎status‎ ל-HTTP; ‎link‎ כשנוצרה טיוטא והמשיכה נכשלה).
 */
async function create(actor, ref) {
  if (!allowed(actor)) throw new ToInvoiceError('רק מחלקת כספים ומנהל המערכת יכולים ליצור חשבונית ספק מהלוח', { status: 403 });
  const row = D.get("SELECT ref, company, type, docno, stage, data FROM payment_items WHERE org_id = ? AND ref = ?", ORG, String(ref ?? ''));
  if (!row) throw new ToInvoiceError('השורה לא נמצאה בלוח התשלומים — לרענן את הלוח', { status: 404 });
  if (!supports(row.type)) throw new ToInvoiceError('בינתיים — רק קבלות סחורה. חשבון חלקי וחשבון עסקה — בקרוב', { status: 400 });
  if (row.stage !== 'open') throw new ToInvoiceError('המסמך כבר לא ממתין לחשבונית (עבר לחשבונית או בוטל) — לרענן את הלוח', { status: 409 });
  let it;
  try { it = JSON.parse(row.data); } catch { it = {}; }
  const supname = it?.supplier?.code;
  if (!supname) throw new ToInvoiceError('חסר הספק של המסמך — לרענן את הלוח', { status: 409 });

  // כבר נוצרה — אם היא עוד שם ומושכת את התעודה, אותה
  const prev = drafts()[row.ref];
  if (prev) {
    const iv = await Priority.supplierInvoice(row.company, prev.ivnum).catch(() => null);
    if (iv && iv.docs.includes(row.docno)) return { ivnum: iv.IVNUM, link: Priority.docLink(row.company, 'PINVOICES', iv.IVNUM), existing: true };
  }

  // מספר החשבונית — זמני, מהתעודה (פריוריטי מחייבת); העובד מתקן במסך
  const tries = [...new Set([String(it.booknum ?? '').trim(), row.docno].filter(Boolean))];
  let ivnum;
  let last = null;
  for (const bn of tries) {
    try {
      ({ IVNUM: ivnum } = await Priority.createSupplierInvoice(row.company, { supname, booknum: bn, date: today() }));
      break;
    } catch (err) { last = err; }
  }
  if (!ivnum) throw new ToInvoiceError(`פריוריטי לא יצרה את החשבונית: ${last?.message ?? 'שגיאה'}`, { status: 502 });
  const link = Priority.docLink(row.company, 'PINVOICES', ivnum);
  D.setSetting(MAP, { ...drafts(), [row.ref]: { company: row.company, ivnum, docno: row.docno, at: D.nowIso(), by: actor.id } });
  try {
    await Priority.pullToInvoice(row.company, ivnum, row.docno);
  } catch (err) {
    throw new ToInvoiceError(`נוצרה טיוטא ${ivnum}, אבל משיכת ${row.docno} נכשלה: ${err.message}. אפשר להשלים במסך בפריוריטי.`, { status: 502, link, ivnum });
  }
  console.log(`[משימון] לחשבונית ספק: ${row.ref} ← ${ivnum} (משתמש ${actor.id})`);
  return { ivnum, link, existing: false };
}

module.exports = { allowed, supports, create, draftsFor, ToInvoiceError, MAP };
