'use strict';
/**
 * 💰 רשימת התשלומים מדוחות של פריוריטי — **רק מה שחדש או השתנה נקרא מה-API** (הוחלט 01.12.26).
 *
 * עד היום כל רענון קרא מה-API את **כל** הקבלות הסופיות שלא חויבו (עם השורות) ואת כל החשבונות החלקיים המאושרים — שורה-שורה
 * במכסת הטרנזקציות. עכשיו:
 *   1. הדוח מפריוריטי (Web SDK — **לא נספר במכסה**, ‎integrations/priority-reports.js‎) נותן את רשימת המסמכים ו"טביעת אצבע"
 *      לכל אחד (קבלה: מספר השורות שלא חויבו וסכומן; חשבון חלקי: הסכום והתאריך).
 *   2. מסמך שכבר שמור (‎payment_items‎, פתוח) עם אותה טביעת אצבע — **משתמשים במה שנשמר**, בלי שום קריאה.
 *   3. חדש, או שטביעת האצבע השתנתה (שורה חויבה, סכום תוקן) — **קוראים מה-API רק אותו** (‎Priority.payReceipts(c, docno)‎).
 *   4. מסמך שבדוח אבל לא עומד בתנאי הרשימה (חשבון חלקי שעוד לא "אושרה") — נזכר (‎payment_report_skip‎) ונבדק שוב רק כשטביעת
 *      האצבע משתנה, או אחרי ‎RECHECK_HOURS‎ — כלומר ברענון של הבוקר למחרת: חשבון חלקי שאושר היום נכנס לרשימה תוך יום.
 *   5. מסמך שלא בדוח — לא חוזר, ו-‎persist‎ מסמן "יצא מהרשימה", כמו קודם.
 * הדוח נכשל או לא זמין — הקורא חוזר לקריאה המלאה מה-API (‎payments.js‎, ‎collect‎).
 *
 * חשבונות עסקה — עדיין מה-API: הדוח ‎NOINVDINV‎ ("חשבוניות עסקה ללא חשבוניות רכש") יצא ריק בבדיקה, ולא ברור שהוא אותה רשימה.
 */
const D = require('../core').Db;
const Reports = require('../integrations').PriorityReports;

const ORG = 1;
const SKIP_KEY = 'payment_report_skip';    // ‎{ ref: { key, at } }‎ — מסמכים שבדוח ולא ברשימה
// פעם ביום (02.12.26; היה 3 ימים — חשבון חלקי שאושר בלי שינוי בסכום נכנס לרשימה באיחור של עד 3 ימים). 20 ולא 24 —
// הרענון של הבוקר למחרת מגיע לפעמים מעט לפני שעברו 24 שעות. אלה מעט מסמכים (בדוח ועוד לא אושרו) — כמה שורות ביום
const RECHECK_HOURS = 20;
const FROM = '2015-01-01';                 // הדוח מתחיל כברירת מחדל בתחילת השנה — מסמך ישן יותר היה נעלם

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const code = (group) => /מס' ספק:\s*([^,\s]+)/.exec(group ?? '')?.[1] ?? '';

/**
 * קבלות סחורה שלא חויבו — ‎DOC_DEBIT_S‎ ("סחורה שנתקבלה וטרם חויבה"), רק בסטטוס סופי, כל הספקים.
 * ‎Map(docno → { key, lines, sum, date, supplier })‎. ‎key‎ — מספר השורות שלא חויבו וסכומן.
 */
async function receipts(company) {
  const { html } = await Reports.run(company, 'DOC_DEBIT_S', {
    fields: { 'מתאריך': FROM, 'עד תאריך': today(), 'מחיר': 'מחיר ספק', 'רק בסטטוס סופי?': 'Y', 'לפי דגם?': '', 'מטבע': 'שקלים', "מס' ספק": '*' }
  });
  const out = new Map();
  for (const r of Reports.table(html, ["מס' תעודה", 'סוג תעודה', 'מחיר בשקלים']).rows) {
    if (r['סוג תעודה'] !== 'קבלות סחורה מספק' || !r["מס' תעודה"]) continue;
    const d = out.get(r["מס' תעודה"]) ?? { lines: 0, sum: 0, date: Reports.isoDate(r['תאריך']), supplier: code(r._group) };
    d.lines += 1;
    d.sum += Reports.number(r['מחיר בשקלים']);
    out.set(r["מס' תעודה"], d);
  }
  for (const d of out.values()) d.key = `${d.lines}:${d.sum.toFixed(2)}`;
  return out;
}

/**
 * חשבונות חלקיים בלי חשבונית — ‎MEDR_PPCNOINVOICE‎ (כל הסטטוסים — הסינון ל"אושרה" בקריאה מה-API).
 * ‎Map(docno → { key, amount, date, supplier })‎. ‎key‎ — הסכום (בלי מע"מ) והתאריך.
 */
async function partials(company) {
  const { html } = await Reports.run(company, 'MEDR_PPCNOINVOICE', { fields: {} });
  const out = new Map();
  for (const r of Reports.table(html, ['חשבון חלקי', 'סכום ללא מע"מ', "מס' ספק"]).rows) {
    const docno = r['חשבון חלקי'];
    if (!docno) continue;
    const amount = Reports.number(r['סכום ללא מע"מ']);
    const date = Reports.isoDate(r['תאריך החשבון']);
    out.set(docno, { key: `${amount.toFixed(2)}:${date}`, amount, date, supplier: r["מס' ספק"] ?? '' });
  }
  return out;
}

// ---------------------------------------------------------------------------
// "שולם" (‎payments-paid.js‎) — מדוחות, בלי כרטיסי הספקים מה-API (שלב 1 בתוכנית המאוחדת, 01.12.26)
// ---------------------------------------------------------------------------

/**
 * חשבוניות הספקים שעוד לא שולמו — ‎SUPNOTRECON‎ ("חשבוניות פתוחות", כל החשבונות): מספר החשבונית (‎GI…‎ וכו') ← היתרה
 * שנשארה (‎הפרש‎). חשבונית שיצאה מהדוח — הותאמה בכרטיס, כלומר שולמה. ‎Map(ivnum → { left, total })‎.
 */
async function openInvoices(company) {
  const { html } = await Reports.run(company, 'SUPNOTRECON', { fields: { 'חשבון': '*', 'תאריך חשבונית': '' } });
  const out = new Map();
  for (const r of Reports.table(html, ['חשבונית', 'הפרש', 'סכום החשבונית']).rows) {
    const iv = r['חשבונית'];
    const left = Reports.number(r['הפרש']);
    if (!iv || !left) continue;
    const prev = out.get(iv);
    out.set(iv, { left: (prev?.left ?? 0) + left, total: Reports.number(r['סכום החשבונית']) });
  }
  return out;
}

/**
 * העברות בנקאיות — ‎QINVOICES2‎ ("העברות בנקאיות — דו"ח מפורט"): לכל שורת תשלום — מספר ההעברה (‎BT…‎), תאריך התשלום, הספק,
 * החשבונית שהיא משלמת (‎מספר חשבונית פנימי‎ — ריק כשההעברה לא נקשרה לחשבונית) והסכום.
 * ‎[{ ref, date, supplier, ivnum, amount }]‎.
 */
async function transfers(company) {
  const { html } = await Reports.run(company, 'QINVOICES2', { fields: { 'מספר תשלום': '*' } });
  const out = [];
  for (const r of Reports.table(html, ['מספר חשבונית פנימי', 'סכום התשלום']).rows) {
    const pay = r._groups?.['מספר תשלום'] ?? '';
    const ref = /מספר תשלום:\s*([^,\s]+)/.exec(pay)?.[1] ?? '';
    if (!ref) continue;
    out.push({
      ref,
      // ‎ת. התשלום‎ — מתי יצא בפועל; בלעדיו ‎תאריך‎ (של המסמך)
      date: Reports.isoDate(/ת\. התשלום:\s*([\d/]+)/.exec(pay)?.[1] ?? /תאריך:\s*([\d/]+)/.exec(pay)?.[1] ?? ''),
      supplier: /חשבון ספק:\s*([^,\s]+)/.exec(r._groups?.['חשבון ספק'] ?? '')?.[1] ?? '',
      ivnum: r['מספר חשבונית פנימי'] ?? '',
      amount: Reports.number(r['סכום התשלום'])
    });
  }
  return out;
}

/**
 * הרשימה של חברה וסוג מתוך הדוח. ‎fetchOne(docno)‎ — המסמך הגולמי מה-API (‎null‎ — לא עומד בתנאי); ‎toItem(raw)‎ — כמו בקריאה
 * המלאה. ‎{ items, stats: { report, kept, fetched, skipped } }‎.
 */
async function collect(company, type, { report, fetchOne, toItem, now = Date.now() }) {
  const rep = await report(company);
  const stored = new Map(D.all("SELECT docno, data FROM payment_items WHERE org_id = ? AND company = ? AND type = ? AND stage = 'open'", ORG, company, type)
    .map((r) => { try { return [r.docno, JSON.parse(r.data)]; } catch { return [r.docno, null]; } }).filter(([, d]) => d));
  const prefix = `${company}:${type}:`;
  // רק החלק של החברה והסוג האלה — כמה איסופים רצים במקביל (‎payments.js‎, ‎pool‎), וכל אחד כותב רק את שלו
  const skip = Object.fromEntries(Object.entries(D.getSetting(SKIP_KEY, {}) ?? {}).filter(([ref]) => ref.startsWith(prefix)));
  const items = [];
  const stats = { report: rep.size, kept: 0, fetched: 0, skipped: 0 };
  for (const [docno, info] of rep) {
    const ref = `${company}:${type}:${docno}`;
    const s = stored.get(docno);
    // שמור, ולא השתנה. בלי טביעת אצבע (נשמר לפני הדוחות, מקריאה מלאה) — מאמצים את הנוכחית בלי קריאה
    if (s && (s.reportKey == null || s.reportKey === info.key)) {
      items.push({ ...s, reportKey: info.key });
      stats.kept += 1;
      continue;
    }
    const sk = skip[ref];
    if (!s && sk && sk.key === info.key && now - sk.at < RECHECK_HOURS * 3600000) { stats.skipped += 1; continue; }
    const raw = await fetchOne(company, docno);
    stats.fetched += 1;
    const it = raw ? toItem(raw, company) : null;
    if (it && it.docno) {
      items.push({ ...it, reportKey: info.key });
      delete skip[ref];
    } else {
      skip[ref] = { key: info.key, at: now };
    }
  }
  // מה שכבר לא בדוח — לא צריך לזכור. הקריאה והכתיבה ברצף אחד (בלי ‎await‎ ביניהן) — לא דורסים איסוף מקביל
  for (const ref of Object.keys(skip)) if (!rep.has(ref.slice(prefix.length))) delete skip[ref];
  const others = Object.entries(D.getSetting(SKIP_KEY, {}) ?? {}).filter(([ref]) => !ref.startsWith(prefix));
  D.setSetting(SKIP_KEY, { ...Object.fromEntries(others), ...skip });
  return { items, stats };
}

module.exports = { receipts, partials, openInvoices, transfers, collect, available: () => Reports.available(), SKIP_KEY, RECHECK_HOURS };
