'use strict';
/**
 * 📅 "תאריך לתשלום" בלוח התשלומים (17.12.26; עובד/ת ביקש/ה ב-03.12.26 — "פקודת תשלום ל-15.12"; "אפיון — רשימת תשלומים ל-15.md").
 *
 *   • **קובעים במשימון** (‎set‎) — הכספים ומנהל המערכת (‎ToInvoice.allowed‎, לפי ‎PriorityAccess‎), כמו "להזיז ל-15 אחר". נשמר
 *     (‎payments_planned_pay_date‎) ומוצג בעמודת המועד **במקום המועד המחושב**; השורה עוברת ל-15 של התאריך (‎bucketOf‎ ב-‎payments.js‎).
 *     ריק — חזרה למועד המחושב.
 *   • **לפריוריטי — רק אחרי אישור מפורש** (‎writeToPriority‎ עם ‎confirm: true‎; בלי — שגיאה עם השאלה). רק לחברה שב-‎PRIORITY_COMPANIES‎,
 *     ורק בחשבון עסקה ובחשבונית ספק (‎Priority.PLANNED_PAY_DATE_TYPES‎ — השדה טרם נבדק ב-test11, ‎integrations/priority.js‎).
 *     קבלת סחורה / חשבון חלקי — נשאר במשימון בלבד. נרשם ביומן הפעולות הכספיות.
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;
const ToInvoice = require('./to-invoice');
const FinanceAudit = require('./finance-audit');

const ORG = 1;
const KEY = 'payments_planned_pay_date';   // { ref: { date, by, at, written: { date, at, by } } } — מצב פנימי (בקטלוג)

const map = () => D.getSetting(KEY, {}) ?? {};
const httpErr = (status, message, extra = {}) => Object.assign(new Error(message), { status }, extra);
const dmy = (d) => d.split('-').reverse().join('.');
/** תאריך אמיתי ‎YYYY-MM-DD‎ */
const validDay = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** אפשר לכתוב לפריוריטי את סוג המסמך הזה, בחברה הזו */
const writable = (company, type) => Priority.PLANNED_PAY_DATE_TYPES.includes(type) && Priority.allowed().includes(company);

function rowOf(actor, ref) {
  if (!ToInvoice.allowed(actor)) throw httpErr(403, 'רק מחלקת כספים / הנהלת החשבונות ומנהל המערכת');
  const row = D.get('SELECT ref, company, type, docno, stage FROM payment_items WHERE org_id = ? AND ref = ?', ORG, String(ref ?? ''));
  if (!row) throw httpErr(404, 'השורה לא נמצאה — לרענן את הלוח');
  if (row.stage !== 'open') throw httpErr(409, 'השורה כבר לא ממתינה לתשלום — לרענן את הלוח');
  return row;
}

/** קובע (או מנקה — ‎date‎ ריק) את התאריך במשימון בלבד. ‎{ ref, date, writable }‎ */
function set(actor, ref, date = '') {
  const row = rowOf(actor, ref);
  const d = String(date ?? '').trim();
  if (d && !validDay(d)) throw httpErr(400, 'תאריך לא תקין');
  const all = map();
  if (!d) delete all[row.ref];
  else all[row.ref] = { date: d, by: actor.id, at: D.nowIso() };
  D.setSetting(KEY, all);
  console.log(`[משימון] תשלומים: ${row.ref} — תאריך לתשלום ${d || 'נמחק'} (משתמש ${actor.id})`);
  return { ref: row.ref, date: d, writable: Boolean(d) && writable(row.company, row.type) };
}

/**
 * כותב לפריוריטי את התאריך שנקבע. ‎confirm‎ חייב להיות ‎true‎ — אחרת 428 עם השאלה (‎question‎), ושום דבר לא נכתב.
 * ‎{ ref, date, written }‎ — ‎written‎: מה שנקרא חזרה מפריוריטי.
 */
async function writeToPriority(actor, ref, { confirm = false } = {}) {
  const row = rowOf(actor, ref);
  const cur = map()[row.ref];
  if (!cur?.date) throw httpErr(409, 'לא נקבע תאריך לתשלום לשורה הזו');
  if (!Priority.PLANNED_PAY_DATE_TYPES.includes(row.type)) throw httpErr(409, 'במסמך מהסוג הזה אין בפריוריטי שדה לתאריך התשלום — התאריך נשמר במשימון בלבד');
  if (!Priority.allowed().includes(row.company)) throw httpErr(409, `החברה ${row.company} לא פתוחה לכתיבה ממשימון — התאריך נשמר במשימון בלבד`);
  if (confirm !== true) throw httpErr(428, 'צריך אישור', { question: `לכתוב בפריוריטי תאריך לתשלום ${dmy(cur.date)} ב-${row.docno}?` });
  const audit = { actor, action: 'pay-date-priority', company: row.company, ref: row.ref, doc: row.docno };
  let written;
  try {
    written = await Priority.setPlannedPayDate(row.company, row.type, row.docno, cur.date);
  } catch (err) {
    FinanceAudit.record({ ...audit, error: err });
    console.error(`[משימון] תשלומים: ${row.ref} — כתיבת תאריך לתשלום לפריוריטי נכשלה:`, err.message);
    throw httpErr(502, `פריוריטי לא קיבלה את התאריך (הוא נשמר במשימון): ${err.message}`);
  }
  FinanceAudit.record(audit);
  const all = map();
  if (all[row.ref]) { all[row.ref].written = { date: written || cur.date, at: D.nowIso(), by: actor.id }; D.setSetting(KEY, all); }
  console.log(`[משימון] תשלומים: ${row.ref} — תאריך לתשלום ${cur.date} נכתב לפריוריטי (משתמש ${actor.id})`);
  return { ref: row.ref, date: cur.date, written: written || cur.date };
}

/** לתצוגה בלוח: ‎{ plannedPay, plannedPayWritable, plannedPayInPriority }‎ לשורה, או ‎null‎ */
function forItem(it, all = map()) {
  const p = all[it.ref];
  if (!p?.date) return null;
  return { plannedPay: p.date, plannedPayWritable: writable(it.company, it.type), plannedPayInPriority: p.written?.date === p.date };
}

module.exports = { set, writeToPriority, forItem, map, KEY };
