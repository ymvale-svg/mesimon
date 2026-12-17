'use strict';
/**
 * 💰 רשימת התשלומים ל-15 — כל מה שמחכה לתשלום, משלושת המסמכים, ברשימה אחת (‎/priority/payments‎).
 *
 * האפיון: "אפיון — רשימת תשלומים ל-15.md" (הוחלט 24.11.26). כל החברות משלמות ב-15 בחודש. שלושה מסמכים מובילים לתשלום:
 *   קבלת סחורה (סופית, ורק השורות שעוד לא בחשבונית) · חשבון חלקי (אושרה, סופית, שולם — 10.12.26) · חשבון עסקה (מאושרת).
 * מועד התשלום = ה-15 הראשון שבו או אחרי המועד לפי התנאים (סוף החודש של תאריך המסמך + ימי התנאי).
 *
 * **מבנה אחד לשני השלבים** (שלב 2 — סטטוס תשלום: מי שהעביר לתשלום רואה אם שולם ומתי):
 *   קוראים (‎SOURCES‎, אחד לכל סוג) ← מבנה אחיד ("חוב", ‎ref = חברה:סוג:מספר‎) ← שמירה (‎payment_items‎)
 *   ← משלימי שלב (‎RESOLVERS‎: שלב 1 — לאן הלך מסמך שיצא מהרשימה) ← תצוגות (‎report‎ — ממתין לתשלום, "שלי").
 *   שלב 2 מוסיף משלים ("שולם") ותצוגה; הקוראים, החישוב והמסך לא משתנים. לא זורקים — מסננים בתצוגה.
 *
 * קריאה בלבד מפריוריטי. המסך נפתח מיד עם הנתונים האחרונים (מהזיכרון או מהמסד). רענון ברקע — **פעם ביום, בבוקר
 * של יום עבודה**; מי שפותח את המסך ורואה נתונים בני יותר מ-30 דקות — רענון ברקע; "רענון מפריוריטי" — מיד (לא יותר
 * מפעם ב-30 שניות). "שולם" — פעם ביום. (היה: כל 10 דקות 24/7, ו"שולם" כל שעה — 63% מטרנזקציות הקריאה של נובמבר.)
 */
const D = require('../core').Db;
const Xlsx = require('../core').XlsxWrite;
const Priority = require('../integrations').Priority;
const Settings = require('./priority-settings');
const Access = require('./priority-access');
const Approvals = require('./priority-approvals');
const Projects = require('./project-depts');
const Paid = require('./payments-paid');
const Notify = require('./payments-notify');
const FromReports = require('./payments-reports');
const ToInvoice = require('./to-invoice');
const ToPayment = require('./to-payment');
const SupplierIndex = require('./supplier-index');
const SupplierPayments = require('./supplier-payments');
const SupplierCards = require('./supplier-cards');
const Closing = require('./invoice-closing');
const FinanceAudit = require('./finance-audit');
const Unbilled = require('./unbilled');
const PlannedPayDate = require('./planned-pay-date');
const Ports = require('../core').Ports;

const ORG = 1;
// שורה שחזרה ברשימה מפריוריטי ונשארת בשלב שלה: "שולם" ביד / מחשבון אשל, וחשבון חלקי שכבר בחשבונית ספק (בחשבונית / שולם)
const KEEP = "(paid_how IN ('manual', 'payer') OR (type = 'partial' AND stage IN ('invoiced', 'paid') AND invoices <> '[]'))";
const TTL_MS = 30 * 60 * 1000;
const MIN_REFRESH_MS = 30 * 1000;
const PARALLEL = 4;
const RESOLVE_MAX = 40;
const ILS = 'ש"ח';

const TYPES = Object.freeze([
  { key: 'receipt', label: 'קבלת סחורה' },
  { key: 'partial', label: 'חשבון חלקי' },
  { key: 'deal', label: 'חשבון עסקה' },
  { key: 'invoice', label: 'חשבונית ספק' }
]);
const TYPE_KEYS = TYPES.map((t) => t.key);
/** שלבי החוב. ‎paid‎ — שלב 2 */
const STAGES = Object.freeze(['open', 'gone', 'invoiced', 'cancelled', 'paid']);

// ---------------------------------------------------------------------------
// חישוב ה-15
// ---------------------------------------------------------------------------

const isoDay = (v) => { const m = String(v ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[1]}-${m[2]}-${m[3]}` : ''; };
const ymd = (y, m) => { const d = new Date(Date.UTC(y, m, 15)); return d.toISOString().slice(0, 10); };

/** ה-15 שבו התשלום יוצא: ה-15 הראשון שבו או אחרי ‎due‎. ‎''‎ — אין מועד */
function payDay(due) {
  const d = isoDay(due);
  if (!d) return '';
  const [y, m, day] = d.split('-').map(Number);
  return day <= 15 ? ymd(y, m - 1) : ymd(y, m);
}

/** ה-15 שאחרי ‎n‎ חודשים */
function addRuns(run, n) {
  const [y, m] = run.split('-').map(Number);
  return ymd(y, m - 1 + n);
}

/** היום בישראל — ‎YYYY-MM-DD‎ */
const todayIL = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(now);

/** ה-15 הקרוב (היום, אם היום ה-15) */
const nextRun = (today = todayIL()) => payDay(today);

/**
 * לאיזה מועד שייך החוב, ביחס ל-15 הקרוב: ‎late‎ (היה צריך לצאת כבר) · ‎none‎ (אין תנאי תשלום) · או ה-15 עצמו (‎YYYY-MM-15‎) —
 * כל חודש שיש בו תשלום, בלי גבול (הוחלט 24.11.26: "כל מה שנמצא במערכת").
 */
function bucketOf(day, run) {
  if (!day) return 'none';
  if (day < run) return 'late';
  return day;
}

// ---------------------------------------------------------------------------
// קוראים — מסמך מפריוריטי ← חוב במבנה אחיד
// ---------------------------------------------------------------------------

const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const round2 = (v) => Math.round(v * 100) / 100;
const logins = (...xs) => [...new Set(xs.map((x) => String(x ?? '').trim()).filter(Boolean))];

function base(company, type, docno, r) {
  return {
    ref: `${company}:${type}:${docno}`, company, type, docno,
    supplier: { code: r.SUPNAME ?? '', name: r.CDES ?? r.SUPDES ?? '' },
    booknum: r.BOOKNUM ?? '',
    project: { code: r.PROJDOCNO ?? '', name: r.PROJDES ?? '' },
    currency: r.CODE || ILS,
    invoices: [], partialInvoiced: false
  };
}

/** קבלת סחורה: רק השורות שעוד לא בחשבונית. כולן בחשבונית (ופריוריטי עוד לא סימן) — ‎null‎ */
function fromReceipt(r, company) {
  const lines = Array.isArray(r.TRANSORDER_P_SUBFORM) ? r.TRANSORDER_P_SUBFORM : [];
  const billed = lines.filter((l) => l.IVNUM);
  const open = lines.filter((l) => !l.IVNUM);
  if (lines.length && !open.length) return null;
  let amount = num(r.TOTPRICE);
  let beforeVat = num(r.DISPRICE);
  if (billed.length) {
    const net = open.reduce((s, l) => s + num(l.QPRICE), 0) * (1 - num(r.PERCENT) / 100);
    const vatRate = num(r.DISPRICE) ? num(r.VAT) / num(r.DISPRICE) : 0;
    amount = round2(net * (1 + vatRate));
    beforeVat = round2(net);
  }
  const date = isoDay(r.CURDATE);
  const due = Priority.dueDate(r.MED_MXPAYCODE, date);
  return {
    // ‎linkedInvoice‎ — "מס' חשבונית" בקבלה (‎IVBOODNUM‎): קישור לחשבונית **שכבר קיימת בפריוריטי** (נבדק 01.12.26 — ערך שאינו
    // חשבונית קיימת נדחה). לכפתור "חשבונית ספק" — פותחים אותה ולא יוצרים חדשה (‎to-invoice.js‎)
    ...base(company, 'receipt', r.DOCNO, r), linkedInvoice: String(r.IVBOODNUM ?? '').trim(), date, payCode: r.MED_MXPAYCODE ?? '', terms: r.MED_MXPAYCODE ? Priority.payLabel(r.MED_MXPAYCODE) : '',
    due, payDay: payDay(due), amount, total: num(r.TOTPRICE), beforeVat, entered: isoDay(r.UDATE),
    invoices: [...new Set(billed.map((l) => l.IVNUM))], partialInvoiced: billed.length > 0,
    initiator: r.USERLOGIN ?? '', people: logins(r.USERLOGIN, r.OWNERLOGIN), details: String(r.DETAILS ?? '')
  };
}

/** חשבון חלקי (PC): נספר מתאריך החשבון (24.11.26) */
function fromPartial(r, company) {
  const date = isoDay(r.CURDATE);
  const due = Priority.dueDate(r.MED_PAYCODE, date);
  return {
    ...base(company, 'partial', r.DOCNO, r), contract: r.ORDNAME ?? '', date, payCode: r.MED_PAYCODE ?? '',
    terms: r.MED_PAYCODE ? Priority.payLabel(r.MED_PAYCODE) : '', due, payDay: payDay(due), entered: isoDay(r.UDATE),
    amount: num(r.TOTPRICE), total: num(r.TOTPRICE), beforeVat: num(r.DISPRICE),
    initiator: r.USERLOGIN ?? r.OWNERLOGIN ?? '', people: logins(r.USERLOGIN, r.OWNERLOGIN), details: String(r.DETAILS ?? '')
  };
}

/** חשבון עסקה: אין קוד תנאי תשלום ב-API — מועד התשלום של פריוריטי (‎PAYDATE‎) */
function fromDeal(r, company) {
  const due = isoDay(r.PAYDATE);
  return {
    ...base(company, 'deal', r.IVNUM, r), date: isoDay(r.IVDATE), entered: isoDay(r.TYPEDDATE), payCode: '', terms: '', due, payDay: payDay(due),
    amount: num(r.TOTPRICE), total: num(r.TOTPRICE), beforeVat: num(r.DISPRICE), initiator: r.OWNERLOGIN ?? '', people: logins(r.OWNERLOGIN), details: String(r.DETAILS ?? '')
  };
}

/**
 * חשבונית ספק פתוחה (07.12.26): חשבונית סופית שעוד לא שולמה (בדוח "חשבוניות פתוחות"), כשהמסמך שלה מעולם לא היה בלוח — קבלה
 * שנכנסה כולה לחשבונית לפני שהלוח ראה אותה (G.I.T, GR26000047 ← GI26000057), חשבונית בלי קבלה. הסכום — מה שנשאר לשלם.
 * ‎invoices‎ — היא עצמה (כך "תשלום" מסמן אותה לתשלום). ‎docs‎ — המסמכים שבה (לסינון מול הלוח, ‎dropCovered‎).
 */
function fromInvoice(r, company) {
  const due = isoDay(r.PAYDATE);
  const total = num(r.TOTPRICE);
  const left = r.left === undefined || r.left === null ? total : num(r.left);
  return {
    ...base(company, 'invoice', r.IVNUM, r), date: isoDay(r.IVDATE), entered: isoDay(r.TYPEDDATE), payCode: '', terms: '', due, payDay: payDay(due),
    amount: round2(left), total, beforeVat: total ? round2(num(r.DISPRICE) * (left / total)) : num(r.DISPRICE),
    invoices: [r.IVNUM], docs: (r.PIVDOC_SUBFORM ?? []).map((x) => x.DOCNO).filter(Boolean),
    initiator: r.OWNERLOGIN ?? '', people: logins(r.OWNERLOGIN)
  };
}

/** החשבוניות הפתוחות מהדוח ← הכותרות מה-API. בלי הדוח (ה-Web SDK) — לא נקרא בכלל (‎available‎), כדי שמה שכבר בלוח לא "ייצא" */
async function readOpenInvoices(company) {
  const open = await FromReports.openInvoices(company);
  const ivs = [...open.keys()].filter((iv) => /^GI/i.test(iv));
  const heads = await Priority.payOpenInvoices(company, ivs);
  return heads.map((h) => ({ ...h, left: open.get(h.IVNUM)?.left }));
}

/*
 * ‎read‎ — הקריאה המלאה מה-API. ‎report‎ / ‎one‎ — מהדוח של פריוריטי, ומה-API רק מסמך שחדש או השתנה (‎payments-reports.js‎,
 * 01.12.26). חשבונות עסקה — רק מה-API (אין עדיין דוח מתאים).
 */
const firstOf = (p) => p.then((list) => list[0] ?? null);
const SOURCES = {
  receipt: { read: (c) => Priority.payReceipts(c), toItem: fromReceipt, report: FromReports.receipts, one: (c, docno) => firstOf(Priority.payReceipts(c, docno)) },
  partial: { read: (c) => Priority.payPartials(c), toItem: fromPartial, report: FromReports.partials, one: (c, docno) => firstOf(Priority.payPartials(c, docno)) },
  deal: { read: (c) => Priority.payDeals(c), toItem: fromDeal },
  invoice: { read: readOpenInvoices, toItem: fromInvoice, available: () => FromReports.available() }
};

/**
 * 🧾 חשבונית ספק פתוחה — **תמיד שורה בממתין לתשלום** (07.12.26: "מה שלא בוצע העברה צריך להיות בלוח"). היה: חשבונית שהמסמך שלה
 * כבר בלוח (גם "בחשבונית") — לא שורה; כך קבלה שהפכה ל-GI, וגם השורות שכבר בחשבונית בקבלה חלקית, נעלמו מהממתין.
 * קבלה בלוח — רק השורות שעוד לא בחשבונית, כך שאין כפילות. החריג: חשבון חלקי / עסקה **שעדיין ברשימה** ובחשבונית — הסכום כבר בשורה שלו.
 * ‎items‎ — כל מה שנקרא עכשיו (טהור).
 */
function dropCovered(items) {
  const docs = new Set();
  const ivs = new Set();
  for (const i of items) {
    if (i.type !== 'partial' && i.type !== 'deal') continue;
    docs.add(`${i.company}:${i.docno}`);
    for (const iv of i.invoices ?? []) ivs.add(`${i.company}:${iv}`);
  }
  return items.filter((i) => i.type !== 'invoice' || !(ivs.has(`${i.company}:${i.docno}`) || (i.docs ?? []).some((d) => docs.has(`${i.company}:${d}`))));
}

/**
 * המסמכים בלוח שהחשבונית סוגרת (‎docs‎, או שהם מכירים אותה ב-‎invoices‎) — מהמסד. החשבונית יורשת מהם את מי שיזם (‎owners‎,
 * ‎initiator‎) ואת הפרויקט: כך העובד ממשיך לראות את "שלו" גם כשהקבלה הפכה ל-GI (את ה-GI קולטת הנהלת החשבונות).
 * ‎rows‎ — ‎[{ company, docno, invoices, data }]‎ (טהור).
 */
function inheritFromDocs(items, rows = D.all("SELECT company, docno, invoices, data FROM payment_items WHERE org_id = ? AND type <> 'invoice'", ORG)) {
  const byDoc = new Map();
  const byIv = new Map();
  for (const r of rows) {
    const d = json(r.data, null);
    if (!d) continue;
    byDoc.set(`${r.company}:${r.docno}`, d);
    for (const iv of json(r.invoices, [])) byIv.set(`${r.company}:${iv}`, [...(byIv.get(`${r.company}:${iv}`) ?? []), d]);
  }
  for (const i of items) {
    if (i.type !== 'invoice') continue;
    const src = [...(i.docs ?? []).map((x) => byDoc.get(`${i.company}:${x}`)), ...(byIv.get(`${i.company}:${i.docno}`) ?? [])].filter(Boolean);
    if (!src.length) continue;
    i.owners = [...new Set([...(i.owners ?? []), ...src.flatMap((d) => d.owners ?? [])])];
    i.people = [...new Set([...(i.people ?? []), ...src.flatMap((d) => d.people ?? [])])];
    const first = src.find((d) => d.initiator) ?? src[0];
    if (first.initiator) { i.initiator = first.initiator; i.initiatorName = first.initiatorName || i.initiatorName; }
    if (!i.project?.code && !i.project?.name) i.project = src.find((d) => d.project?.code || d.project?.name)?.project ?? i.project;
    i.fromDocs = [...new Set(src.map((d) => d.docno))];
  }
  return items;
}

/** מהדוח — כשהוא זמין ומופעל (הגדרות פריוריטי ← ‎paymentsFromReports‎) */
const fromReports = () => Settings.defaults().paymentsFromReports !== false && FromReports.available();

/** עד ‎n‎ משימות במקביל */
async function pool(tasks, n = PARALLEL) {
  const out = new Array(tasks.length);
  let i = 0;
  const worker = async () => { while (i < tasks.length) { const k = i++; out[k] = await tasks[k](); } };
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, worker));
  return out;
}

/** קריאה מכל החברות. ‎{ items, errors, read: Set('חברה:סוג') }‎ — ‎read‎: מה שנקרא בהצלחה (רק בו מסמך שחסר "יצא") */
async function collect(companies) {
  const viaReport = fromReports();
  const jobs = companies.flatMap((c) => TYPE_KEYS.map((t) => async () => {
    const src = SOURCES[t];
    if (src.available && !src.available()) return { c, t, skip: true };   // בלי הדוח — לא נקרא, ולא תקלה
    if (viaReport && src.report) {
      try {
        const r = await FromReports.collect(c, t, { report: src.report, fetchOne: src.one, toItem: src.toItem });
        return { c, t, items: r.items, stats: r.stats };
      } catch (err) {
        // הדוח נכשל — הקריאה המלאה מה-API, כמו קודם (ונרשם ביומן השרת)
        console.error(`[משימון] תשלומים — הדוח ל-${c}/${t} נכשל, קוראים מה-API:`, err.message);
      }
    }
    try {
      const list = await src.read(c);
      return { c, t, items: list.map((r) => src.toItem(r, c)).filter((x) => x && x.docno) };
    } catch (err) {
      return { c, t, error: err.message };
    }
  }));
  const results = await pool(jobs);
  const items = [];
  const errors = [];
  const read = new Set();
  const viaReports = { report: 0, kept: 0, fetched: 0, skipped: 0 };
  for (const r of results) {
    if (r.skip) continue;
    if (r.error) errors.push({ company: r.c, type: r.t, message: r.error });
    else { items.push(...r.items); read.add(`${r.c}:${r.t}`); }
    if (r.stats) for (const k of Object.keys(viaReports)) viaReports[k] += r.stats[k] ?? 0;
  }
  // כמה נקרא מה-API — כדי לראות שהחיסכון קורה
  if (viaReports.report) console.log(`[משימון] תשלומים מהדוחות: ${viaReports.report} מסמכים, ${viaReports.kept} מהשמור, ${viaReports.fetched} נקראו מה-API, ${viaReports.skipped} דולגו`);
  return { items, errors, read, viaReports };
}

// ---------------------------------------------------------------------------
// שמירה — ‎payment_items‎
// ---------------------------------------------------------------------------

/*
 * 📥 נקלט אחרי ה-15 שלו (16.12.26, GR26000472: תאריך 25.11 + שוטף ← 15.12, אבל נקלט בפריוריטי אחרי 15.12) — עובר ל-15 הבא
 * אחרי יום הקליטה, ולא נראה "באיחור". יום הקליטה — הפעם הראשונה שהלוח ראה את המסמך (‎first_seen‎; הרענון רץ כל יום עבודה).
 * רק מסמכים שנראו לראשונה מ-‎LATE_ENTRY_FROM‎ — מה שכבר היה בלוח לפני הכלל באמת באיחור. לא לחשבונית ספק: היא נולדת מקבלה /
 * חשבון שכבר היו בלוח, ומועד התשלום שלהם נשאר. ‎calcDay‎ — המועד לפי התנאים (לשמור עליו בין רענונים).
 */
const LATE_ENTRY_FROM = '2026-12-15';
function lateEntryDay(type, calc, firstSeen) {
  if (!calc || type === 'invoice' || !firstSeen) return calc;
  const day = todayIL(new Date(firstSeen));
  if (day < LATE_ENTRY_FROM || day <= calc) return calc;
  return nextRun(day);
}

/** שומר את מה שנקרא; חוב פתוח שלא חזר (בחברה ובסוג שנקראו בהצלחה) — יצא מהרשימה (‎gone‎) */
function persist(items, read, now = D.nowIso()) {
  const seen = new Set();
  const moved = movedMap();
  const closed = activeClose(todayIL(new Date(now)));
  for (const it of items) {
    seen.add(it.ref);
    const first = D.get('SELECT first_seen FROM payment_items WHERE ref = ?', it.ref)?.first_seen ?? now;
    const calc = it.calcDay || it.payDay;
    const late = lateEntryDay(it.type, calc, first);
    if (late !== calc) { it.calcDay = calc; it.payDay = late; it.lateEntry = todayIL(new Date(first)); } else { delete it.calcDay; delete it.lateEntry; it.payDay = calc; }
    // 📅 הכספים העבירו את השורה ל-15 אחר — המועד שלהם גובר על החישוב (גם ל"לא שולם ב-15")
    if (moved[it.ref]) { it.movedFrom = it.payDay; it.payDay = moved[it.ref].to; }
    // 🔒 הרשימה ל-15 נסגרה — מסמך שלא היה בה עובר ל-15 הבא
    else deferIfClosed(it, closed);
    const row = D.get('SELECT stage FROM payment_items WHERE ref = ?', it.ref);
    const data = JSON.stringify(it);
    const invoices = JSON.stringify(it.invoices ?? []);
    if (!row) {
      D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at)
             VALUES (?,?,?,?,?, 'open', ?,?,?,?,?,?,?,?)`, it.ref, ORG, it.company, it.type, it.docno, it.amount, it.payDay, it.payDay, invoices, data, now, now, now);
    } else {
      // סומן "שולם" ביד (‎manual‎ — ‎confirmPaid‎) או "שולם מחשבון אשל" (‎payer‎) — נשאר "שולם" גם כשפריוריטי עוד מחזירה אותו (אין עדיין חשבונית).
      // חשבון חלקי (10.12.26 — ברשימה גם "סופית" ו"שולם"): בחשבונית ספק (‎invoices‎) — נשאר בשלב שלו ("בחשבונית" / "שולם")
      // החשבוניות של חשבון חלקי — מ"שולם" (‎payments-paid.js‎); פריוריטי לא מחזירה אותן ברשימה, ולכן לא נמחקות ברענון
      D.run(`UPDATE payment_items SET stage = CASE WHEN ${KEEP} THEN stage ELSE 'open' END, amount = ?, pay_day = ?,
             invoices = CASE WHEN type = 'partial' AND ? = '[]' THEN invoices ELSE ? END, data = ?, last_seen = ?,
             stage_at = CASE WHEN stage = 'open' OR ${KEEP} THEN stage_at ELSE ? END WHERE ref = ?`, it.amount, it.payDay, invoices, invoices, data, now, now, it.ref);
    }
  }
  const open = D.all("SELECT ref, company, type FROM payment_items WHERE org_id = ? AND stage = 'open'", ORG);
  let gone = 0;
  for (const r of open) {
    if (seen.has(r.ref) || !read.has(`${r.company}:${r.type}`)) continue;
    D.run("UPDATE payment_items SET stage = 'gone', stage_at = ? WHERE ref = ?", now, r.ref);
    gone += 1;
  }
  return { gone };
}

// ---------------------------------------------------------------------------
// משלימי שלב — שלב 1: לאן הלך מסמך שיצא מהרשימה. שלב 2 יוסיף כאן "שולם".
// ---------------------------------------------------------------------------

/** השלב לפי הסטטוס בפריוריטי. ‎null‎ — עוד לא ידוע (נשאר ‎gone‎) */
function stageFromStatus(type, st) {
  if (!st) return null;
  if (/מבוטל|דחיה/.test(st.status)) return 'cancelled';
  if (type === 'receipt') return st.invoiced ? 'invoiced' : null;
  // חשבון חלקי (10.12.26): "סופית" / "שולם" בפריוריטי — עוד ברשימה, לא הוכחה; רק תשלום או חשבונית ספק סוגרים (‎payments-paid.js‎)
  if (type === 'partial') return null;
  if (type === 'deal') return st.status === 'סופית' ? 'invoiced' : null;
  // חשבונית ספק שיצאה מ"חשבוניות פתוחות" — הותאמה בכרטיס, כלומר שולמה (התאריך וההעברה — מ"שולם", ‎payments-paid.js‎)
  if (type === 'invoice') return 'paid';
  return null;
}

const RESOLVERS = [
  {
    name: 'left-the-list',
    from: 'gone',
    async run(rows, now) {
      for (const r of rows) {
        try {
          const stage = stageFromStatus(r.type, await Priority.payDocStatus(r.company, r.type, r.docno));
          if (stage) D.run('UPDATE payment_items SET stage = ?, stage_at = ? WHERE ref = ?', stage, now, r.ref);
        } catch { /* ננסה ברענון הבא */ }
      }
    }
  }
];

async function resolve(now = D.nowIso()) {
  for (const r of RESOLVERS) {
    const rows = D.all('SELECT ref, company, type, docno FROM payment_items WHERE org_id = ? AND stage = ? ORDER BY stage_at LIMIT ?', ORG, r.from, RESOLVE_MAX);
    if (rows.length) await r.run(rows, now);
  }
}

// ---------------------------------------------------------------------------
// טעינה ושמירה בזיכרון
// ---------------------------------------------------------------------------

let cache = null;        // { at, items, errors }
let loading = null;

const realCompanies = () => Settings.companies().filter((c) => !c.test).map((c) => c.code);

/**
 * לכל חוב — עובדי משימון שהעבירו אותו לתשלום (‎owners‎): לפי שם המשתמש בפריוריטי (יוזם / בעלים), ומה שנקלט בבוט בשמם.
 * כך כל עובד רואה את שלו בלי הרשאה (הוחלט 24.11.26), וגם הקישור בתפריט של משימון.
 */
async function attachOwners(items) {
  const bot = new Map();
  for (const r of D.all("SELECT company, docno, user_id FROM priority_docs WHERE org_id = ? AND docno <> ''", ORG)) {
    const k = `${r.company}:${r.docno}`;
    bot.set(k, [...(bot.get(k) ?? []), r.user_id]);
  }
  const byLogin = new Map();
  for (const l of new Set(items.flatMap((i) => i.people))) {
    const k = l.toLowerCase();
    if (byLogin.has(k) || /^api\b/.test(k)) continue;   // משתמש ה-API — הבוט; מי קלט — מ-priority_docs
    const m = await Approvals.mesimonUserFor(l).catch(() => null);
    byLogin.set(k, m?.user?.id ?? null);
  }
  // נקלט ממשימון (משתמש ה-API) — העובד ששמו ב"פרטים"
  const byName = usersByName();
  for (const i of items) {
    const named = apiInitiator(i, byName)?.userId;
    i.owners = [...new Set([...(bot.get(`${i.company}:${i.docno}`) ?? []), ...i.people.map((p) => byLogin.get(p.toLowerCase())), named].filter(Boolean))];
  }
}

/**
 * שלב 2 — "שולם" (‎payments-paid.js‎): פעם ביום (כרטיסי הספקים — הקריאה הכבדה), ואחריו ההודעות (‎payments-notify.js‎):
 * "שולם" — למי שיזם, למנהל המחלקה ולמי שבהגדרה; "לא שולם ב-15" — רק למי שיזם. תקלה כאן לא עוצרת את הרשימה.
 * ☀️ **פעם ביום — לפי היום בישראל** (17.12.26; היה 24 שעות מהריצה הקודמת, והשעה זזה מיום ליום). בסוף — ‎payments_paid_day‎ = היום,
 * ומייל הבוקר (‎payments-digest.js‎) יוצא אחריו.
 */
const PAID_DAY_KEY = 'payments_paid_day';
let paidRanDay = '';
let stage2Running = null;
function stage2(opts) {
  if (!stage2Running) stage2Running = stage2Now(opts).finally(() => { stage2Running = null; });
  return stage2Running;
}
async function stage2Now({ force = false } = {}) {
  try {
    if (force || paidRanDay !== todayIL()) {
      paidRanDay = todayIL();
      // 💸 קודם התשלומים מהדוח (העברות והמחאות; פעם ביום — כבר עודכן היום ← כלום), כדי ש"שולם" יראה גם המחאות
      await SupplierPayments.sync().catch((err) => console.error('[משימון] תשלומים לספקים:', err.message));
      // 📌 סדר העדיפויות (06.12.26): קודם הוראת התשלום (תשלום שנפתח מהלוח ונסגר בפריוריטי — ודאי, ‎to-payment.js‎), אחר כך
      //    החשבוניות (התאמה בכרטיס / בדוחות), ורק בסוף העברה לפי סכום. כך תשלום של הוראה לא "נתפס" לשורה אחרת באותו סכום
      const board = await ToPayment.track();
      if (board.length) await Notify.paid(board);
      const r = await Paid.resolvePaid(realCompanies(), { today: todayIL(), pool });
      if (r.errors.length) console.error('[משימון] תשלומים — "שולם" לא נקרא:', r.errors.map((e) => `${e.company}: ${e.message}`).join('; '));
      if (r.newlyPaid.length) await Notify.paid(r.newlyPaid);
      // 🔎 כמה תשלומים באותו סכום — בלי מייל (ישיבה 03.12.26: "ההתראה הזאת מיותרת"); מוצג ב"סגירת חשבוניות" ובסיכום הבוקר
      // 🔗 סגירת חשבוניות: תזכורות לספקים ששולמו ולא שלחו חשבונית מס (רק כשהופעל), ו"בוקר טוב" לכספים
      // 🧾 תשלומים בלי חשבונית ספק (הוראות קבע, העברות, המחאות) — מהדוח "חשבוניות פתוחות", פעם ביום (‎unbilled.js‎)
      await Unbilled.sync().catch((err) => console.error('[משימון] תשלומים בלי חשבונית:', err.message));
      await Closing.nagRound({ today: todayIL() }).catch((err) => console.error('[משימון] סגירת חשבוניות — תזכורות:', err.message));
      // ☀️ "שולם" רץ היום — מייל הבוקר יכול לצאת (‎payments-digest.js‎)
      D.setSetting(PAID_DAY_KEY, todayIL());
    }
    await Notify.unpaid({ today: todayIL() });
  } catch (err) {
    console.error('[משימון] תשלומים — שלב 2 נכשל:', err.message);
  }
}

/**
 * 📥 תאריך הקליטה (16.12.26) — מסמך שנשמר בלוח לפני שהשדה נוסף (ונשאר מהדוח בלי קריאה מה-API) — קריאה אחת לכל חברה וסוג.
 * תקלה — בלי התאריך (ביומן השרת), לא עוצרת את הרענון.
 */
async function fillEntered(items) {
  const missing = new Map();
  for (const i of items) {
    if (i.entered) continue;
    const k = `${i.company}|${i.type}`;
    if (!missing.has(k)) missing.set(k, []);
    missing.get(k).push(i);
  }
  for (const [k, list] of missing) {
    const [company, type] = k.split('|');
    try {
      const got = await Priority.payEntered(company, type, list.map((i) => i.docno));
      for (const i of list) { const d = isoDay(got.get(String(i.docno))); if (d) i.entered = d; }
    } catch (err) { console.error(`[משימון] תשלומים — תאריך קליטה ל-${company}/${type} נכשל:`, err.message); }
  }
  return items;
}

/** משתמש ה-API בפריוריטי ("API VPLANS") — המסמך נקלט מהבוט / ממשימון */
const isApiUser = (login) => /^api/i.test(String(login ?? '').trim());

/**
 * 👤 מי קלט, כשהיוזם בפריוריטי הוא משתמש ה-API (16.12.26): בשדה "פרטים" של הקבלה משימון כותב את שם העובד ואת מספר התעודה
 * ("איציק הנדל 504231") — השם בלי המספר. אין שם — ‎null‎. בחשבון חלקי ועסקה — אותו דבר, אבל שם, "פרטים" הוא טקסט חופשי
 * ("חשבון הסבה, לא לתשלום"), ולכן נחשב רק כשהוא שם של עובד במשימון (‎apiInitiator‎).
 */
function nameFromDetails(details) {
  const words = String(details ?? '').trim().split(/\s+/).filter(Boolean);
  while (words.length && /\d/.test(words[words.length - 1])) words.pop();
  const name = words.join(' ');
  return /\p{L}/u.test(name) ? name : null;
}

const DETAILS_TYPES = ['receipt', 'partial', 'deal'];
/** עובדי משימון לפי השם המלא (רווחים מנורמלים) ← ‎id‎ */
const usersByName = () => new Map(D.all("SELECT id, full_name FROM users WHERE status = 'active' AND role <> 'vendor' AND full_name <> ''")
  .map((u) => [String(u.full_name).trim().replace(/\s+/g, ' '), u.id]));

/**
 * היוזם של מסמך שמשתמש ה-API פתח, לפי "פרטים": ‎{ name, userId }‎ או ‎null‎. בקבלה — השם כמו שהוא; בחשבון חלקי ועסקה — רק שם
 * של עובד במשימון. ‎byName‎ — ‎usersByName()‎
 */
function apiInitiator(it, byName) {
  if (!isApiUser(it.initiator) || !DETAILS_TYPES.includes(it.type)) return null;
  const name = nameFromDetails(it.details);
  if (!name) return null;
  const userId = byName.get(name) ?? null;
  if (it.type !== 'receipt' && !userId) return null;
  return { name, userId };
}

/** "פרטים" למסמך של משתמש ה-API שנשמר בלוח לפני שהשדה נקרא — קריאה אחת לכל חברה וסוג. תקלה — בלי השם (ביומן השרת) */
async function fillDetails(items) {
  const missing = new Map();
  for (const i of items) {
    if (!DETAILS_TYPES.includes(i.type) || i.details !== undefined || !isApiUser(i.initiator)) continue;
    const k = `${i.company}|${i.type}`;
    if (!missing.has(k)) missing.set(k, []);
    missing.get(k).push(i);
  }
  for (const [k, list] of missing) {
    const [company, type] = k.split('|');
    try {
      const got = await Priority.payDetails(company, type, list.map((i) => i.docno));
      for (const i of list) if (got.has(String(i.docno))) i.details = got.get(String(i.docno));
    } catch (err) { console.error(`[משימון] תשלומים — "פרטים" ל-${company}/${type} נכשל:`, err.message); }
  }
  return items;
}

async function refreshNow() {
  if (!Priority.isEnabled()) return { at: Date.now(), items: [], errors: [{ company: '', type: '', message: 'החיבור לפריוריטי אינו מוגדר' }] };
  const got = await collect(realCompanies());
  const { errors, read } = got;
  const items = dropCovered(got.items);
  // חשבונית שעכשיו מכוסה ע"י מסמך בלוח — לא "יצאה מהרשימה" (זה היה נראה כמו "שולם"): נמחקת
  const kept = new Set(items.map((i) => i.ref));
  for (const i of got.items) if (!kept.has(i.ref)) D.run("DELETE FROM payment_items WHERE ref = ? AND type = 'invoice' AND stage IN ('open', 'gone')", i.ref);
  await fillEntered(items);
  await fillDetails(items);
  try {
    await attachOwners(items);
    // שם היוזם — כבר ברענון, כדי שפתיחת המסך לא תפנה לפריוריטי
    const name = await initiatorNames(items);
    for (const i of items) i.initiatorName = name(i);
    // מה שנקרא עכשיו גובר על המסד (קבלה חלקית שעוד לא נשמרה)
    inheritFromDocs(items, [...D.all("SELECT company, docno, invoices, data FROM payment_items WHERE org_id = ? AND type <> 'invoice'", ORG),
      ...items.filter((i) => i.type !== 'invoice').map((i) => ({ company: i.company, docno: i.docno, invoices: JSON.stringify(i.invoices ?? []), data: JSON.stringify(i) }))]);
  } catch (err) { console.error('[משימון] תשלומים — זיהוי העובדים נכשל:', err.message); }
  const now = D.nowIso();
  try { persist(items, read, now); await resolve(now); } catch (err) { console.error('[משימון] תשלומים — שמירה נכשלה:', err.message); }
  if (errors.length) console.error('[משימון] תשלומים — קריאה נכשלה:', errors.map((e) => `${e.company}/${e.type}: ${e.message}`).join('; '));
  return { at: Date.now(), items, errors };
}

/** הנתונים — מהזיכרון, או קריאה מחדש. ‎force‎ — רענון (לא יותר מפעם ב-30 שניות) */
/**
 * הנתונים מהפעם הקודמת — מהמסד (החובות הפתוחים ב-‎payment_items‎), בלי פנייה לפריוריטי. כך גם אחרי הפעלה מחדש של השרת
 * המסך נפתח מיד. ‎null‎ — עוד לא נקרא אף פעם.
 */
function fromDb() {
  const at = D.get('SELECT MAX(last_seen) AS at FROM payment_items WHERE org_id = ?', ORG)?.at;
  if (!at) return null;
  const items = D.all("SELECT data FROM payment_items WHERE org_id = ? AND stage = 'open'", ORG).map((r) => {
    try { return JSON.parse(r.data); } catch { return null; }
  }).filter((x) => x && x.ref);
  return { at: Date.parse(at), items, errors: [] };
}

/** קריאה מפריוריטי — אחת בכל פעם; מי שמבקש באמצע מקבל את אותה קריאה */
function reload() {
  if (!loading) {
    // הרשימה מוצגת מיד; "שולם" (כרטיסי הספקים — כבד יותר) רץ אחריה, ברקע
    loading = refreshNow().then((r) => {
      cache = r;
      void stage2();
      // 🏦 כרטיסי הספקים (בנק, ניכוי במקור) לאקסל — ברקע, רק מה שחסר או ישן
      void SupplierCards.fill(r.items.filter((i) => i.stage === undefined || i.stage === 'open').map((i) => ({ company: i.company, sup: i.supplier?.code })));
      return r;
    }).finally(() => { loading = null; });
    loading.catch((err) => console.error('[משימון] תשלומים — רענון:', err.message));
  }
  return loading;
}

/**
 * הנתונים למסך (הוחלט 24.11.26 — לא קוראים מפריוריטי בכל כניסה):
 *   • תמיד מה שיש — מהזיכרון, ואם אין (אחרי הפעלה מחדש) — מהמסד. מיד, בלי לחכות.
 *   • ישן מ-30 דקות — מוצג כמו שהוא, והרענון רץ ברקע. הסבב (‎start‎) מרענן פעם ביום, בבוקר.
 *   • ‎force‎ ("רענון מפריוריטי") — מחכים לקריאה חדשה (לא יותר מפעם ב-30 שניות).
 *   • רק בפעם הראשונה אי פעם (אין כלום במסד) — מחכים לקריאה.
 */
async function load({ force = false } = {}) {
  if (!cache) cache = fromDb();
  if (!cache) return reload();
  const age = Date.now() - cache.at;
  if (force) return age < MIN_REFRESH_MS && !loading ? cache : reload();
  if (age >= TTL_MS) reload();
  return cache;
}

/**
 * 🧾 "רענון מפריוריטי" קורא מחדש גם את הדוח "חשבוניות פתוחות" (‎unbilled.js‎) — לא רק פעם ביום (17.12.26: הוראת קבע של בזק
 * שנרשמה בבוקר לא נראתה עד למחרת). ברקע, אחד בכל פעם; עד שמסתיים — "מתעדכן מפריוריטי ברקע…" והמסך מתעדכן לבד.
 */
let unbilledRunning = null;
function refreshUnbilled() {
  if (!unbilledRunning) {
    unbilledRunning = Unbilled.sync({ force: true })
      .then((out) => { for (const r of out.filter((x) => x.error)) console.error(`[משימון] תשלומים בלי חשבונית — ${r.company}:`, r.error); return out; })
      .catch((err) => { console.error('[משימון] תשלומים בלי חשבונית:', err.message); return []; })
      .finally(() => { unbilledRunning = null; });
  }
  return unbilledRunning;
}

const refreshing = () => Boolean(loading || unbilledRunning);

const _reset = () => { cache = null; loading = null; paidRanDay = ''; };
/** לבדיקות: מחכה לשלב 2 שרץ ברקע (שלא ימשיך לתוך הבדיקה הבאה) */
const _idle = async () => { await loading?.catch(() => {}); await stage2Running?.catch(() => {}); await unbilledRunning?.catch(() => {}); };

/**
 * האם לעובד יש משהו שמחכה לתשלום — לקישור "התשלומים שלי" בתפריט. מהיר (בלי פריוריטי): מהזיכרון, ואם אין — מהמסד.
 */
function hasMine(userId) {
  const id = Number(userId);
  if (!id) return false;
  // מנהל מחלקה — גם מה שהעובדים שלו העבירו
  // 🙋 עובד שהמנהל הרשה לו להזיז תשלומים — כל המחלקה של המנהל
  const boss = delegatedBy({ type: 'user', id });
  const ids = [id, ...Access.teamOf(id), ...(boss ? [boss.id, ...Access.teamOf(boss.id)] : [])];
  // 🏗️ מנהל פרויקט — גם מה שבפרויקטים שלו (03.12.26)
  const proj = Projects.of(id);
  if (cache) return cache.items.some((i) => i.owners?.some((o) => ids.includes(o)) || proj.has(i.company, i.project?.code, i.project?.name));
  if (proj.size && D.all("SELECT company, data FROM payment_items WHERE org_id = ? AND stage = 'open'", ORG)
    .some((r) => { const p = JSON.parse(r.data || '{}').project ?? {}; return proj.has(r.company, p.code, p.name); })) return true;
  return Boolean(D.get(`SELECT 1 FROM payment_items p, json_each(p.data, '$.owners') o
    WHERE p.org_id = ? AND p.stage = 'open' AND o.value IN (${ids.map(() => '?').join(',')}) LIMIT 1`, ORG, ...ids));
}

/*
 * רענון ברקע פעם ביום — בסבב הראשון בשעות העבודה של יום שעוד לא נקרא בו. כך הקישור "התשלומים שלי" בתפריט וההודעות
 * ("שולם", "לא שולם ב-15") מתעדכנים כל בוקר, גם למי שלא נכנס למסך. מחוץ לשעות העבודה — שום קריאה.
 */
const EVERY_MS = 10 * 60 * 1000;
const workHours = () => !Ports.has('waBot') || Ports.get('waBot').workHours();
function dueToday(now = new Date()) {
  if (!workHours()) return false;
  const last = cache?.at ?? fromDb()?.at ?? 0;
  return !last || todayIL(new Date(last)) !== todayIL(now);
}
let timer = null;
function start() {
  if (timer) return;
  const tick = () => {
    if (!Priority.isEnabled() || !dueToday()) return;
    reload();
    // 🗂 אינדקס הספקים (מספר ← ח.פ.) — פעם ביום, רק ספקים חדשים; בפעם הראשונה כולם (‎supplier-index.js‎)
    SupplierIndex.sync().catch((err) => console.error('[משימון] אינדקס הספקים:', err.message));
    // 💸 תשלומים לספקים (העברות והמחאות) — מהדוח, פעם ביום (‎supplier-payments.js‎)
    SupplierPayments.sync().catch((err) => console.error('[משימון] תשלומים לספקים:', err.message));
  };
  timer = setInterval(tick, EVERY_MS);
  timer.unref?.();
  setTimeout(tick, 60 * 1000).unref?.();
  // 🔒 כל שעה, בשעות העבודה: דוח ההעברות ← מה שכבר משויך לחשבונית ספק יוצא מרשימת השיוך (קריאה אחת לחברה)
  setInterval(() => {
    if (!Priority.isEnabled() || !workHours()) return;
    Paid.refreshInvoiced(realCompanies()).catch((err) => console.error('[משימון] העברות ← חשבוניות:', err.message));
  }, INVOICED_EVERY_MS).unref?.();
}
const INVOICED_EVERY_MS = 60 * 60 * 1000;

// ---------------------------------------------------------------------------
// תצוגות
// ---------------------------------------------------------------------------

/** מה שהעובד יזם: שם המשתמש שלו בפריוריטי, ומסמכים שנפתחו בבוט בשמו (שם בפריוריטי רשום משתמש ה-API) */
/** מה שהעובד העביר לתשלום: ‎owners‎ (נקבע ברענון), ומה שקלט בבוט. בלי פנייה לפריוריטי — פתיחת המסך מיידית */
function mineOf(actor) {
  const bot = new Set(D.all("SELECT company, docno FROM priority_docs WHERE org_id = ? AND user_id = ? AND docno <> ''", ORG, actor.id)
    .map((r) => `${r.company}:${r.docno}`));
  return { is: (it) => Boolean(it.owners?.includes(actor.id)) || bot.has(`${it.company}:${it.docno}`) };
}

/** מי יזם — לתצוגה: עובד משימון (בבוט), או השם בפריוריטי */
async function initiatorNames(items) {
  const byDoc = new Map(D.all(`SELECT pd.company, pd.docno, u.full_name FROM priority_docs pd JOIN users u ON u.id = pd.user_id
    WHERE pd.org_id = ? AND pd.docno <> ''`, ORG).map((r) => [`${r.company}:${r.docno}`, r.full_name]));
  const users = new Map((await Priority.priorityUsers().catch(() => [])).map((u) => [String(u.USERLOGIN).toLowerCase(), u.SNAME || u.USERLOGIN]));
  // משתמש ה-API ("API VPLANS") — הבוט: מסמך מלפני שהשרשרת רשמה מי קלט (11.11.26)
  // משתמש ה-API — השם שמשימון כתב ב"פרטים" (בלי מספר התעודה), ורק בלעדיו "הבוט" (16.12.26)
  const byName = usersByName();
  return (it) => byDoc.get(`${it.company}:${it.docno}`)
    ?? (isApiUser(it.initiator) ? apiInitiator(it, byName)?.name ?? 'הבוט' : null)
    ?? users.get(String(it.initiator).toLowerCase()) ?? it.initiator;
}

const clean = (v) => String(v ?? '').trim();
/**
 * המפתח של פרויקט בסינון: חברה + קוד — אותו קוד יכול להיות בכמה חברות (‎PR26000001‎). בלי קוד — לפי השם.
 * עד 15.12.26 — לפי הקוד לבד: פרויקט נעלם מהרשימה כשחברה אחרת השתמשה באותו קוד, ופרויקט בלי קוד לא נכנס בכלל
 */
const projectKey = (it) => (clean(it.project?.code) ? `${it.company}:${clean(it.project.code)}` : clean(it.project?.name) ? `~${clean(it.project.name)}` : '');
/** הסינון של המסך (גם לייצוא) — כל מה שאינו מועד; המועד — בנפרד, כדי לספור לכל מועד */
/**
 * 🔎 החיפוש האחד (17.12.26): ספק (שם או מספר), מספר מסמך, חשבונית ספק, מספר תשלום, או סכום (עד ₪1). כמה מילים — כולן.
 */
function matchQ(it, q) {
  const amt = Number(q.replace(/[₪,\s]/g, ''));
  if (/^[\d.,₪\s]+$/.test(q) && amt >= 10 && [it.amount, it.beforeVat].some((v) => v !== undefined && v !== null && v !== '' && Math.abs(Number(v) - amt) <= 1)) return true;
  const hay = [it.supplier?.name, it.supplier?.code, it.docno, it.paymentRef, ...(it.invoices ?? [])].filter(Boolean).join(' ').toLowerCase();
  return q.split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}

function filterItems(items, f = {}) {
  const sup = clean(f.supplier).toLowerCase();
  return items.filter((it) => (!f.type || it.type === f.type)
    && (!f.company || it.company === f.company)
    && (!f.project || projectKey(it) === f.project || it.project?.code === f.project)   // קוד לבד — קישור ישן
    && (!sup || matchQ(it, sup))
    && (!f.mine || it.mine));
}

/** סכומים: לכל מועד (מספר ושקלים) ולכל ספק (במועד שנבחר). מטבע זר — בנפרד, לא נכנס לסה"כ בשקלים */
function totals(items) {
  const sum = (list) => {
    const ils = round2(list.filter((i) => i.currency === ILS).reduce((s, i) => s + i.amount, 0));
    const other = {};
    for (const i of list.filter((x) => x.currency !== ILS)) other[i.currency] = round2((other[i.currency] ?? 0) + i.amount);
    return { count: list.length, ils, other };
  };
  const group = (keyOf, label) => {
    const m = new Map();
    for (const i of items) { const k = keyOf(i); if (!m.has(k)) m.set(k, { ...label(i), list: [] }); m.get(k).list.push(i); }
    return [...m.values()].map(({ list, ...x }) => ({ ...x, ...sum(list) })).sort((a, b) => b.ils - a.ils);
  };
  return {
    all: sum(items),
    suppliers: group((i) => `${i.company}:${i.supplier.code}`, (i) => ({ supplier: i.supplier.name || i.supplier.code, company: i.company })),
    companies: group((i) => i.company, (i) => ({ company: i.company }))
  };
}

/**
 * התצוגות: הכל · ממתין לתשלום (הרשימה מפריוריטי) · בחשבונית (יצא מהרשימה, עוד לא שולם) · שולם (120 הימים האחרונים).
 * 🗂️ "הכל" (15.12.26, ישיבה על חשבון חלקי 7 של קידוחי מג'ד: "חיפשנו את זה שעות"): שלוש הראשונות ביחד, וליד כל שורה איפה
 *   היא (‎stage‎). ברירת המחדל לכל מי שאינו כספים — מנהל פרויקט רואה במקום אחד את כל מה שבפרויקטים שלו; החלוקה — סינון.
 */
const VIEWS = ['all', 'pending', 'invoiced', 'paid', 'closing'];
const ALL_STAGES = ['pending', 'invoiced', 'paid'];
const PAID_DAYS = 120;
const json = (s, fb) => { try { return JSON.parse(s); } catch { return fb; } };
const stageInfo = (r) => {
  const info = json(r.paid_info, {});
  return { invoices: json(r.invoices, []), paidAt: r.paid_at || '', paymentRef: r.payment_ref || '', paidHow: r.paid_how || '',
    payKind: info.kind || '', checkNo: info.check || '', checkCleared: info.cleared ?? null, checkClearedOn: info.clearedOn || '', ambiguous: Boolean(info.ambiguous), payOptions: info.options ?? [], exVat: Boolean(info.exVat), payGroup: info.group ?? [], linked: Boolean(info.linked), payer: info.payer || '',
    // 📅 הצעה (תשלום עד חודש לפני הוראת ההעברה — עוד לא "שולם") · 🏦 שולם מחברה אחרת (אשל)
    paySuggest: Boolean(info.suggest), payOrder: Boolean(info.order), payNear: Boolean(info.near), payVia: info.via || '', payViaName: info.via ? Settings.companies().find((c) => c.code === info.via)?.name ?? info.via : '' };
};

/**
 * ממתין לתשלום — ועם "נראה ששולם" (תשלום באותו סכום, ‎guess‎) או "שולם" מתשלום שנפתח מהלוח ונסגר (‎board‎ — עוד בלי חשבונית), מהמסד
 */
function withGuess(items) {
  const g = new Map(D.all("SELECT ref, paid_at, payment_ref, paid_how, paid_info, invoices FROM payment_items WHERE org_id = ? AND stage = 'open' AND paid_how IN ('guess', 'board')", ORG).map((r) => [r.ref, r]));
  // "שולם" ביד / שויך לתשלום (‎manual‎) — כבר ב"שולם", גם כשהרשימה בזיכרון עוד מהרענון הקודם (באג עד 06.12.26: נשאר בממתין עד הרענון)
  const done = new Set(D.all(`SELECT ref FROM payment_items WHERE org_id = ? AND stage IN ('invoiced', 'paid') AND ${KEEP}`, ORG).map((r) => r.ref));
  return items.filter((it) => !done.has(it.ref)).map((it) => (g.has(it.ref) ? { ...it, ...stageInfo(g.get(it.ref)), invoices: it.invoices } : it));
}
const companyName = (c) => Settings.companies().find((x) => x.code === c)?.name ?? c;

/**
 * בחשבונית / שולם — מהמסד (מה שכבר יצא מהרשימה של פריוריטי).
 * 🧾 בלי כפילות (07.12.26): "בחשבונית" — רק מסמך שהחשבונית שלו **לא** בממתין לתשלום (‎openIvs‎ — החשבוניות הפתוחות שבלוח;
 * כשהיא שם — הוא החוב, והמסמך הוא רק החוליה). "שולם" — חשבונית שמסמך בלוח כבר מייצג (‎invoices‎) לא מוצגת פעמיים.
 */
function fromStage(view, today, openIvs = new Set(), openDocs = new Set()) {
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - PAID_DAYS * 86400000).toISOString().slice(0, 10);
  const rows = view === 'paid'
    ? D.all("SELECT * FROM payment_items WHERE org_id = ? AND stage = 'paid' AND (paid_at = '' OR paid_at >= ?)", ORG, since)
    : D.all("SELECT * FROM payment_items WHERE org_id = ? AND stage = 'invoiced'", ORG);
  const list = rows.map((r) => { const d = json(r.data, null); return d && d.ref ? { ...d, ...stageInfo(r) } : null; }).filter(Boolean);
  if (view === 'paid') {
    const docs = list.filter((i) => i.type !== 'invoice');
    const known = new Set(docs.flatMap((i) => (i.invoices ?? []).map((iv) => `${i.company}:${iv}`)));
    const paidDocs = new Set(docs.map((i) => `${i.company}:${i.docno}`));
    return list.filter((i) => i.type !== 'invoice' || !(known.has(`${i.company}:${i.docno}`) || (i.docs ?? []).some((d) => paidDocs.has(`${i.company}:${d}`))));
  }
  const ivs = (i) => i.invoices ?? [];
  return list.filter((i) => !(openDocs.has(`${i.company}:${i.docno}`) || (ivs(i).length && ivs(i).every((iv) => openIvs.has(`${i.company}:${iv}`)))));
}

/**
 * הדוח. ‎all‎ — הנהלה ומחלקת כספים (כל החברות; לא נקבע במטריצה — 01.12.26). ‎team‎ — מנהל מחלקה: מה שהוא והעובדים שלו יזמו.
 * ‎mine‎ — כל עובד אחר: מה שהוא יזם. בכולם אפשר "רק מה שיזמתי".
 * ‎f‎: ‎{ bucket, type, company, project, supplier, mine, refresh }‎.
 */
/**
 * 🔒 מי רואה איזו שורה (גם ל"שולם" — ‎paid-list.js‎): הנהלה וכספים — כל החברות שמותרות להם; מנהל פרויקט — הפרויקטים של המחלקות
 * שהוא מנהל וכל מה שמתחתיהן (מנהל "ביצוע" — כל האתרים; מנהל אתר — רק שלו); מנהל מחלקה — מה שהוא והעובדים שלו יזמו; עובד — מה שיזם.
 * ‎{ all, team, mine, proj, companies, sees(item) }‎
 */
function viewer(actor) {
  const all = Access.can(actor, 'payments');
  // מנהל מחלקה — מה שהעובדים שלו יזמו. 🙋 עובד שהמנהל הרשה לו להזיז תשלומים (17.12.26) — כל המחלקה של המנהל, כמו המנהל
  const boss = all ? null : delegatedBy(actor);
  const team = all ? new Set() : new Set([...Access.teamOf(actor.id), ...(boss ? [...Access.teamOf(boss.id), boss.id] : [])]);
  const mine = mineOf(actor);
  // 🏗️ מנהל פרויקט — כל השורות של הפרויקטים שלו, גם כשמישהו אחר יזם (03.12.26)
  const proj = Projects.of(actor.id);
  const companies = Access.paymentCompanies(actor, realCompanies());   // מחלקת כספים — כל החברות
  const sees = (it) => (all ? companies.includes(it.company)
    : mine.is(it) || proj.has(it.company, it.project?.code, it.project?.name) || Boolean(it.owners?.some((o) => team.has(o))));
  return { all, team, mine, proj, companies, sees };
}

async function report(actor, f = {}) {
  const { all, team, mine, proj, companies: allowedCos } = viewer(actor);
  const data = await load({ force: Boolean(f.refresh) });
  const run = nextRun(f.today);
  // ברירת המחדל: כספים (מי שעובד מהלוח — חשבונית ספק, "שולם", תשלום) — ממתין לתשלום; כל השאר — הכל
  // 🧭 (17.12.26, ארגון מחדש) — "ממתין לתשלום" לכולם. "הכל" כבר לא לשונית: הוא התוצאות של החיפוש האחד (‎supplier‎)
  const defView = 'pending';
  let view = VIEWS.includes(f.view) ? f.view : defView;
  // 🔗 סגירת חשבוניות — רק למי שרואה את הלוח המלא (כספים / הנהלת חשבונות, הנהלה, מנהל מערכת)
  const closer = Closing.allowed(actor);
  // 🧾 רענון של מי שרואה את סגירת החשבוניות — גם "חשבוניות פתוחות" (הוראות קבע, העברות, המחאות בלי חשבונית), ברקע
  if (f.refresh && closer) void refreshUnbilled();
  const moved = movedMap();
  const planned = PlannedPayDate.map();
  // 🔗 בלי כפילות (03.12.26): לכספים — תשלום שנפתח מהלוח ונסגר (ואין חשבונית) עובר לסגירת חשבוניות, ויוצא מ"ממתין לתשלום"
  // 🧹 (17.12.26, ישראל: "בלתשלום נמצא רק מה שלא שולם") — מה שזוהה ששולם (לפי סכום ‎guess‎, או נפתח מהלוח ונסגר ‎board‎) יוצא
  //   מ"ממתין לתשלום" ומהמועדים. הוא בהתאמות ספקים (לכספים — לאשר / לשייך) ובחיפוש, עם "שולם". הצעה ("שולם?") — נשארת: לא ודאי
  const paidish = (it) => (it.paidHow === 'guess' && !it.paySuggest) || it.paidHow === 'board';
  const pendingAll = () => withGuess(data.items);
  const pending = () => pendingAll().filter((it) => !paidish(it));
  const openGi = data.items.filter((i) => i.type === 'invoice');
  const openIvs = new Set(openGi.map((i) => `${i.company}:${i.docno}`));
  const openDocs = new Set(openGi.flatMap((i) => (i.docs ?? []).map((d) => `${i.company}:${d}`)));
  const one = (v) => (v === 'pending' ? pending() : v === 'closing' ? (closer ? Closing.rows(allowedCos, f.today ?? todayIL()) : []) : fromStage(v, f.today ?? todayIL(), openIvs, openDocs));
  const base = (v) => one(v).map((it) => ({ ...it, stage: v }));   // ‎stage‎ — איפה השורה (לתצוגה "הכל")
  const names = new Map();
  const nameOf = (id) => { if (!names.has(id)) names.set(id, D.get('SELECT full_name FROM users WHERE id = ?', id)?.full_name ?? ''); return names.get(id); };
  const visible = (list) => {
    const xs = list.map((it) => {
      // 📅 הועבר ל-15 אחר בלוח (גם לפני שהרענון הבא שמר את זה)
      const mv = moved[it.ref];
      const x0 = mv && it.payDay !== mv.to ? { ...it, movedFrom: it.payDay, payDay: mv.to } : it;
      // מי העביר ומתי — לכולם ("הועבר מ-… · רבקה · 03.12")
      const x1 = mv && x0.movedFrom ? { ...x0, moved: { from: x0.movedFrom, by: nameOf(mv.by), at: String(mv.at ?? '').slice(0, 10), ...(mv.mgr ? { mgr: true } : {}) } } : x0;
      // 📅 "תאריך לתשלום" שהכספים קבעו (17.12.26) — מוצג במקום המועד המחושב, והשורה ב-15 שלו (‎planned-pay-date.js‎)
      const pp = PlannedPayDate.forItem(x1, planned);
      const x = pp ? { ...x1, ...pp } : x1;
      return { ...x, bucket: bucketOf(pp ? payDay(pp.plannedPay) : x.payDay, run), mine: mine.is(x), inProject: proj.has(x.company, x.project?.code, x.project?.name),
        initiatorName: x.initiatorName || x.initiator };
    });
    return all ? xs.filter((it) => allowedCos.includes(it.company)) : xs.filter((it) => it.mine || it.inProject || it.owners?.some((o) => team.has(o)));
  };
  // כמה בכל תצוגה — לכפתורים "ממתין לתשלום / בחשבונית / שולם"
  const views = closer ? VIEWS : VIEWS.filter((v) => v !== 'closing');
  const byStage = Object.fromEntries(views.filter((v) => v !== 'all').map((v) => [v, visible(base(v))]));
  // 🔎 "הכל" — התוצאות של החיפוש האחד (17.12.26): כל השלבים, וגם מה שזוהה ששולם ועוד בלי חשבונית — כ"שולם"
  const paidOpen = visible(pendingAll().filter(paidish).map((it) => ({ ...it, stage: 'paid' })));
  const byView = { ...byStage, all: [...byStage.pending, ...byStage.invoiced, ...paidOpen, ...byStage.paid] };
  const viewCounts = Object.fromEntries(views.map((v) => [v, filterItems(byView[v], f).length]));
  if (!views.includes(view)) view = defView;
  let items = byView[view];

  const facets = {
    companies: [...new Set(items.map((i) => i.company))],
    projects: [...new Map(items.filter(projectKey).map((i) => [projectKey(i), { key: projectKey(i), code: i.project.code ?? '', name: clean(i.project.name) || i.project.code, company: i.company }])).values()]
      .sort((a, b) => a.name.localeCompare(b.name, 'he') || a.company.localeCompare(b.company))
  };
  const filtered = filterItems(items, f);
  // המועדים: באיחור, כל חודש שיש בו תשלום (ולפחות שלושת הקרובים), חסר תנאי תשלום
  const runs = view !== 'pending' ? [] : [...new Set([0, 1, 2].map((n) => addRuns(run, n)).concat(filtered.map((i) => i.bucket).filter((b) => /^\d{4}-/.test(b))))].sort();
  const keys = view !== 'pending' ? [] : ['late', ...runs, 'none'];
  // 💰 "לתשלום" (09.12.26): מה שזוהה ששולם (לפי סכום / מהלוח — ירוק) עוד ב"ממתין" (אין חשבונית ספק), אבל לא בסכומים — לא לשלם שוב
  const toPay = (i) => view !== 'pending' || !(i.paidHow === 'guess' || i.paidHow === 'board');
  const byBucket = Object.fromEntries(keys.map((b) => [b, totals(filtered.filter((i) => i.bucket === b && toPay(i))).all]));
  // ‎unpaid‎ — "טרם שולם": המועד עבר (לפני ה-15 הקרוב) ולא נמצא לו תשלום. עודכן 06.12.26 — היה "בלי קשר למועד", וכך ₪3.5 מיליון
  //   מתוך ₪5.6 מיליון היו מסמכים שמועדם עוד לא הגיע; עתידי — ב"לתשלום ב-15", חסר תנאי — בפס האזהרה
  const unpaid = (i) => (!i.paidAt || i.paySuggest) && i.bucket === 'late';
  if (view === 'pending') byBucket.unpaid = totals(filtered.filter(unpaid)).all;
  // ‎next‎ — ה-15 הקרוב (ברירת המחדל של המסך)
  const bucket = view !== 'pending' ? '' : f.bucket === 'next' ? run : f.bucket || '';
  const shown = bucket === 'unpaid' ? filtered.filter(unpaid) : bucket ? filtered.filter((i) => i.bucket === bucket) : filtered;
  const stageRank = (i) => ALL_STAGES.indexOf(i.stage);
  if (view === 'closing') { /* מהתשלום הישן לחדש — כבר מסודר */ } else if (view === 'all') shown.sort((a, b) => stageRank(a) - stageRank(b) || (a.payDay || '9999').localeCompare(b.payDay || '9999') || a.supplier.name.localeCompare(b.supplier.name, 'he') || a.docno.localeCompare(b.docno));
  else if (view === 'paid') shown.sort((a, b) => (b.paidAt || '').localeCompare(a.paidAt || '') || a.docno.localeCompare(b.docno));
  else shown.sort((a, b) => (a.payDay || '9999').localeCompare(b.payDay || '9999') || a.supplier.name.localeCompare(b.supplier.name, 'he') || a.docno.localeCompare(b.docno));
  return {
    scope: all ? 'all' : team.size || proj.size ? 'team' : 'mine', view, viewCounts, today: f.today ?? todayIL(), run, runs, bucket,
    at: new Date(data.at).toISOString(), refreshing: refreshing(), types: TYPES, defaultView: defView, facets, byBucket, totals: totals(shown.filter(toPay)), paidOut: view === 'pending' ? totals(shown.filter((i) => !toPay(i))).all : null, items: shown,
    errors: all ? data.errors : [],
    // 🧾 "לחשבונית ספק" — רק לכספים ולמנהל המערכת; ליד כל שורה שאפשר, והטיוטא שכבר נוצרה (‎to-invoice.js‎)
    toInvoice: ToInvoice.allowed(actor) && (view === 'pending' || view === 'closing')
      ? { types: [...TYPES.map((t) => t.key).filter(ToInvoice.supports), ...(view === 'closing' ? ['payment'] : [])], drafts: ToInvoice.draftsFor(shown.map((i) => i.ref)),
        // חשבון עסקה — קישור למסך שלו. "הצעות סגירה" — בוטל (03.12.26): ההצעה בשורה של סגירת חשבוניות
        deals: Object.fromEntries(shown.filter((i) => i.type === 'deal').map((i) => [i.ref, ToInvoice.dealLink(i.company, i.docno)])),
        invoices: Object.fromEntries(shown.filter((i) => i.type === 'invoice').map((i) => [i.ref, Priority.docLink(i.company, 'PINVOICES', i.docno)])) } : null,
    // 💸 "תשלום" — העברה בנקאית / המחאה לפני החשבונית, לכל סוגי השורות; והתשלום שכבר נפתח (‎to-payment.js‎)
    // 🏦 "מוכנות להעברה" — כמה טיוטות הוכנו מהלוח ועוד לא נסגרו (הלשונית — ‎transfer-batch.js‎)
    transfers: ToPayment.allowed(actor) ? new Set(Object.values(ToPayment.made()).filter((d) => !d.final && d.iv).map((d) => `${d.company}:${d.kind}:${d.iv}`)).size : null,
    toPayment: ToPayment.allowed(actor) && view === 'pending' ? { kinds: ToPayment.KINDS, made: ToPayment.paymentsFor(shown.map((i) => i.ref)) } : null,
    // ✅ "שולם" ביד / להחזיר — לכספים ולמנהל המערכת; 📅 להעביר שורה ל-15 אחר — גם
    canConfirm: ToInvoice.allowed(actor),
    // 👔 מנהל מחלקה — להזיז תשלום של המחלקה שלו, כל עוד הרשימה ל-15 הקרוב פתוחה (‎movePayDay‎): ‎'all'‎ / ‎'dept'‎ / ‎''‎
    canMove: moveRight(actor, f.today ?? todayIL()),
    // 🙋 למנהל מחלקה — מי מהעובדים שלו מורשה להזיז תשלומים (‎setMover‎)
    movers: view === 'pending' ? movers(actor) : null,
    // 🔒 סגירת הרשימה ל-15 — המצב (לכולם, בלי מי סגר למי שלא כספים) והכפתור (רק לכספים)
    runClose: (() => { const c = closeInfo(f.today ?? todayIL(), data.items); return c && !ToInvoice.allowed(actor) ? { run: c.run } : c; })(),
    // 🔗 סגירת חשבוניות — ההגדרות של התזכורת לספקים (פעילה, מאיזו תיבה, מאיזה יום, כל כמה ימים)
    closing: closer && view === 'closing' ? Closing.nagInfo() : null
  };
}

/**
 * ✅ "שולם" ביד — מהנהלת החשבונות (ישיבה 02.12.26: "נראה ששולם — זה שולם בוודאות, איך אני מעיפה את זה מהדוח?"). שורה פתוחה ←
 * "שולם" (‎paid_how = manual‎), עם התשלום שזוהה (אם יש) ← יוצאת מ"ממתין לתשלום", והיוזם מקבל "שולם". ‎undo‎ — מחזיר לממתין.
 * מי: מי שרואה את הלוח המלא (כמו "חשבונית ספק").
 */
async function confirmPaid(actor, ref, { undo = false } = {}) {
  // 🧾 יומן הפעולות הכספיות (#376): "שולם" ביד והחזרה לממתין — גם כשנדחו
  const row = D.get('SELECT ref, company, amount, payment_ref, data FROM payment_items WHERE org_id = ? AND ref = ?', ORG, String(ref ?? ''));
  let supplier = '';
  try { supplier = JSON.parse(row?.data ?? '{}')?.supplier?.code ?? ''; } catch { /* בלי ספק */ }
  const base = { actor, action: undo ? 'unmark-paid' : 'mark-paid', company: row?.company ?? '', ref: String(ref ?? ''), doc: row?.payment_ref ?? '', amount: row?.amount ?? null, supplier };
  try {
    const r = await markPaid(actor, ref, { undo });
    FinanceAudit.record(base);
    return r;
  } catch (err) {
    FinanceAudit.record({ ...base, error: err });
    throw err;
  }
}
async function markPaid(actor, ref, { undo = false } = {}) {
  if (!ToInvoice.allowed(actor)) { const e = new Error('רק מחלקת כספים ומנהל המערכת'); e.status = 403; throw e; }
  const row = D.get('SELECT ref, stage, paid_at, payment_ref, paid_how FROM payment_items WHERE org_id = ? AND ref = ?', ORG, String(ref ?? ''));
  if (!row) { const e = new Error('השורה לא נמצאה — לרענן את הלוח'); e.status = 404; throw e; }
  if (undo) {
    if (row.paid_how !== 'manual') { const e = new Error('רק מה שסומן "שולם" ביד אפשר להחזיר'); e.status = 409; throw e; }
    // ✅ "שולם" לפי סכום ותאריך שהוחזר — התשלום הזה לא ישויך שוב אוטומטית (‎undone‎; נשאר "נראה ששולם" עד אישור)
    const was = json(D.get('SELECT paid_info FROM payment_items WHERE ref = ?', row.ref)?.paid_info, {}) ?? {};
    const undone = was.near && row.payment_ref ? [...new Set([...(was.undone ?? []), row.payment_ref])] : was.undone ?? [];
    D.run("UPDATE payment_items SET stage = 'open', paid_how = '', paid_at = '', payment_ref = '', paid_info = ?, stage_at = ? WHERE ref = ?", JSON.stringify(undone.length ? { undone } : {}), D.nowIso(), row.ref);
    console.log(`[משימון] תשלומים: ${row.ref} הוחזר לממתין (משתמש ${actor.id})`);
    return { ref: row.ref, stage: 'open' };
  }
  if (row.stage !== 'open') { const e = new Error('השורה כבר לא ממתינה לתשלום — לרענן את הלוח'); e.status = 409; throw e; }
  // הצעה שאושרה — בלי סימני ההצעה; מאיפה שולם (‎via‎ — אשל) נשאר
  const was = (() => { try { return JSON.parse(D.get('SELECT paid_info FROM payment_items WHERE ref = ?', row.ref)?.paid_info || '{}') ?? {}; } catch { return {}; } })();
  const { suggest, ambiguous, options, ...keep } = was;
  D.run("UPDATE payment_items SET stage = 'paid', paid_how = 'manual', paid_at = ?, paid_info = ?, stage_at = ? WHERE ref = ?", row.paid_at || todayIL(), JSON.stringify(keep), D.nowIso(), row.ref);
  console.log(`[משימון] תשלומים: ${row.ref} סומן "שולם" ביד${row.payment_ref ? ` (${row.payment_ref})` : ''} (משתמש ${actor.id})`);
  try { await Notify.paid([row.ref]); } catch (err) { console.error('[משימון] תשלומים — הודעת "שולם":', err.message); }
  return { ref: row.ref, stage: 'paid' };
}

/**
 * ❌ "לא זה" (10.12.26) — הצעה ("שולם לפי סכום", מאשל או לפי הוראת ההעברה) שאינה נכונה: השורה חוזרת ל"ממתין", והתשלום לא יוצע לה
 * שוב (‎payments_not_this‎). רק כספים ומנהל מערכת.
 */
function rejectGuess(actor, ref) {
  if (!ToInvoice.allowed(actor)) { const e = new Error('רק מחלקת כספים ומנהל המערכת'); e.status = 403; throw e; }
  const row = D.get('SELECT ref, stage, payment_ref, paid_how FROM payment_items WHERE org_id = ? AND ref = ?', ORG, String(ref ?? ''));
  if (!row) { const e = new Error('השורה לא נמצאה — לרענן את הלוח'); e.status = 404; throw e; }
  if (row.paid_how !== 'guess' || !row.payment_ref) { const e = new Error('אין כאן הצעה — לרענן את הלוח'); e.status = 409; throw e; }
  Paid.notThis(row.ref, row.payment_ref.split(', '));
  D.run("UPDATE payment_items SET paid_at = '', payment_ref = '', paid_how = '', paid_info = '{}' WHERE ref = ?", row.ref);
  console.log(`[משימון] תשלומים: ${row.ref} — "לא זה" (${row.payment_ref}) (משתמש ${actor.id})`);
  return { ref: row.ref };
}

/**
 * 📅 להעביר שורה ל-15 אחר — כספים (ישיבה 03.12.26): "שוטף + 45" מחושב מתאריך הקבלה, ולפעמים התשלום שייך ל-15 הקודם (או
 * שנכנס בטעות ל-15 הבא). ‎to‎ — ‎YYYY-MM-15‎; ריק — חזרה למועד המחושב. נשמר (‎payments_pay_day_moved‎) וגובר על החישוב בכל רענון,
 * גם ל"לא שולם ב-15".
 * 👔 מנהל מחלקה (17.12.26, ישראל): לדחות או להקדים (מה-15 הקרוב והלאה) שורה שהוא רואה (שלו ושל העובדים שלו), כל עוד הרשימה
 * ל-15 הקרוב לא נסגרה על ידי הכספים — אלא אם מחלקת הכספים כבר קבעה לשורה מועד במשימון (אז רק הכספים). נרשם ביומן הפעולות הכספיות.
 */
const MOVED = 'payments_pay_day_moved';
const movedMap = () => D.getSetting(MOVED, {}) ?? {};
/** מנהל מחלקה — רשום כמנהל של מחלקה כלשהי (מסך המחלקות) */
const managesDept = (actor) => Boolean(actor?.type === 'user' && D.get('SELECT 1 FROM departments WHERE manager_user_id = ? LIMIT 1', Number(actor.id) || 0));
/** הרשימה ל-15 הקרוב עוד פתוחה (הכספים לא סגרו אותה) */
const runOpen = (today = todayIL()) => activeClose(today)?.run !== nextRun(today);
/**
 * 🙋 עובד שמנהל המחלקה הרשה לו להזיז תשלומים (17.12.26, ישראל): ‎payments_movers‎ — ‎{ [userId]: { by, at } }‎. ההרשאה בתוקף רק כל עוד
 * מי שנתן אותה עדיין מנהל את המחלקה של העובד. העובד רואה ומזיז את כל התשלומים של המחלקה של המנהל (‎viewer‎), באותם כללים של המנהל.
 */
const MOVERS = 'payments_movers';
const moversMap = () => D.getSetting(MOVERS, {}) ?? {};
const asUser = (id) => ({ type: 'user', id: Number(id) });
/** המנהל שהרשה לעובד להזיז (כ-‎actor‎), או ‎null‎ */
function delegatedBy(actor) {
  if (actor?.type !== 'user') return null;
  const g = moversMap()[actor.id];
  if (!g?.by || !managesDept(asUser(g.by)) || !Access.teamOf(g.by).has(Number(actor.id))) return null;
  return asUser(g.by);
}
/** למנהל מחלקה — העובדים במחלקות שלו, ומי מהם מורשה להזיז: ‎{ team: [{ id, name, on }] }‎; לא מנהל — ‎null‎ */
function movers(actor) {
  if (!managesDept(actor)) return null;
  const all = moversMap();
  const ids = [...Access.teamOf(actor.id)];
  const team = ids.length ? D.all(`SELECT id, full_name FROM users WHERE id IN (${ids.map(() => '?').join(',')}) AND COALESCE(status, 'active') <> 'inactive'`, ...ids) : [];
  return { team: team.map((u) => ({ id: u.id, name: u.full_name, on: Boolean(all[u.id]) && Boolean(delegatedBy(asUser(u.id))) }))
    .sort((a, b) => String(a.name).localeCompare(String(b.name), 'he')) };
}
/** מנהל מחלקה מרשה / מבטל לעובד במחלקה שלו להזיז תשלומים */
function setMover(actor, userId, on) {
  const fail = (m, status) => { const e = new Error(m); e.status = status; throw e; };
  if (!managesDept(actor)) fail('רק מנהל מחלקה', 403);
  const id = Number(userId) || 0;
  if (!Access.teamOf(actor.id).has(id)) fail('העובד לא במחלקה שלך', 403);
  const all = moversMap();
  if (on) all[id] = { by: Number(actor.id), at: D.nowIso() };
  else delete all[id];
  D.setSetting(MOVERS, all);
  FinanceAudit.record({ actor, action: 'move-grant', ref: String(id), doc: on ? 'on' : 'off' });
  console.log(`[משימון] תשלומים: מנהל ${actor.id} ${on ? 'הרשה' : 'ביטל'} לעובד ${id} להזיז תשלומים`);
  return { id, on: Boolean(on) };
}
/** מי יכול להזיז: ‎'all'‎ — כספים ומנהל מערכת; ‎'dept'‎ — מנהל מחלקה ומי שהרשה לו, רק כשהרשימה פתוחה ולא במועד שקבעו הכספים; ‎''‎ — אף אחד */
function moveRight(actor, today = todayIL()) {
  if (ToInvoice.allowed(actor)) return 'all';
  return (managesDept(actor) || delegatedBy(actor)) && runOpen(today) ? 'dept' : '';
}
async function movePayDay(actor, ref, to = '', { today = todayIL() } = {}) {
  const fail = (m, status) => { const e = new Error(m); e.status = status; throw e; };
  const finance = ToInvoice.allowed(actor);
  const boss = finance ? null : managesDept(actor) ? actor : delegatedBy(actor);   // 🙋 עובד שהמנהל הרשה — בשם המנהל
  const manager = Boolean(boss);
  if (!finance && !manager) fail('רק מחלקת כספים / הנהלת החשבונות, מנהל המערכת, מנהלי מחלקות ומי שמנהל המחלקה הרשה לו', 403);
  if (manager && !runOpen(today)) fail('הרשימה ל-15 נסגרה על ידי הכספים — להזזת תשלום יש לפנות למחלקת הכספים', 403);
  const row = D.get('SELECT ref, stage, pay_day, data FROM payment_items WHERE org_id = ? AND ref = ?', ORG, String(ref ?? ''));
  if (!row) fail('השורה לא נמצאה — לרענן את הלוח', 404);
  const it = { ...json(row.data, {}), ref: row.ref };
  if (manager && (!viewer(actor).sees(it) || !viewer(boss).sees(it))) fail('אפשר להזיז רק תשלומים של המחלקה שלך', 403);
  if (row.stage !== 'open') fail('השורה כבר לא ממתינה לתשלום — לרענן את הלוח', 409);
  const target = String(to ?? '').trim();
  if (target && !/^\d{4}-(0[1-9]|1[0-2])-15$/.test(target)) fail('מועד לא תקין — רק ה-15 בחודש', 400);
  const all = movedMap();
  const calc = all[row.ref]?.from ?? (json(row.data, {}).payDay || row.pay_day);
  if (manager) {
    if (all[row.ref] && !all[row.ref].mgr) fail('את המועד קבעה מחלקת הכספים — לשינוי יש לפנות אליה', 403);
    if (target && target < nextRun(today)) fail('אפשר להזיז רק ל-15 הקרוב או אחריו', 400);
  }
  if (!target || target === calc) delete all[row.ref];
  else all[row.ref] = { to: target, from: calc, by: actor.id, at: D.nowIso(), ...(manager ? { mgr: true } : {}) };
  D.setSetting(MOVED, all);
  const day = all[row.ref]?.to ?? calc;
  const data = { ...json(row.data, {}), payDay: day };
  // 🔒 נדחה בסגירת הרשימה והכספים הזיזו ביד — ההעברה שלהם במקום הדחייה (גם חזרה ל-15 שנסגר)
  if (all[row.ref]) { data.movedFrom = calc; delete data.deferredFrom; delete data.closedRun; } else delete data.movedFrom;
  D.run('UPDATE payment_items SET pay_day = ?, data = ? WHERE ref = ?', day, JSON.stringify(data), row.ref);
  if (cache) cache.items = cache.items.map((it) => (it.ref === row.ref ? { ...it, payDay: day, movedFrom: all[row.ref] ? calc : undefined, deferredFrom: all[row.ref] ? undefined : it.deferredFrom, closedRun: all[row.ref] ? undefined : it.closedRun } : it));
  if (manager) FinanceAudit.record({ actor, action: 'move-pay-day', company: data.company ?? '', ref: row.ref, doc: data.docno ?? '', amount: data.amount ?? null, supplier: data.supplier?.code ?? '' });
  console.log(`[משימון] תשלומים: ${row.ref} הועבר ל-${day} (${manager ? 'מנהל מחלקה, ' : ''}משתמש ${actor.id})`);
  return { ref: row.ref, payDay: day, movedFrom: all[row.ref] ? calc : '' };
}

const httpErr = (status, message) => Object.assign(new Error(message), { status });

/**
 * 🔒 סגירת הרשימה ל-15 (16.12.26): המועד האחרון להעברת התשלומים ל-15 הוא בין ה-6 ל-10. אחרי שהכספים סוגרים — מה שכבר ברשימה
 * (באיחור ול-15 הקרוב) נשאר, וכל מסמך שמגיע אחר כך (קבלת סחורה, חשבון חלקי, חשבון עסקה, חשבונית ספק — גם כזה שהמועד שלו כבר
 * עבר) עובר ל-15 הבא. ‎payments_run_closed‎: ‎{ run, at, by, keys }‎ — ‎keys‎: המסמכים שהיו ברשימה ברגע הסגירה (‎חברה:מספר‎,
 * וגם החשבוניות והמסמכים שלהם — כך חשבונית ספק שנפתחה על קבלה שהייתה ברשימה לא נדחית). העברה ידנית (‎movePayDay‎) גוברת.
 * חל רק על אותו 15 — אחריו נגמר לבד. "פתיחה מחדש" — הכל חוזר למועד המחושב. רק כספים ומנהל המערכת.
 */
const CLOSED = 'payments_run_closed';
const closedSetting = () => D.getSetting(CLOSED, null);
/** הסגירה, אם היא עוד בתוקף (ה-15 שנסגר עוד לא עבר) */
function activeClose(today = todayIL()) {
  const c = closedSetting();
  return c && c.run && c.run >= nextRun(today) ? c : null;
}
const docKeys = (it) => [it.docno, ...(it.invoices ?? []), ...(it.docs ?? [])].filter(Boolean).map((d) => `${it.company}:${d}`);
/** מסמך שלא היה ברשימה ומועדו ב-15 שנסגר או לפניו — ל-15 הבא (משנה את ‎it‎) */
function deferIfClosed(it, closed) {
  if (!closed || !it.payDay || it.payDay > closed.run) return it;
  const keys = new Set(closed.keys ?? []);
  if (docKeys(it).some((k) => keys.has(k))) return it;
  it.deferredFrom = it.payDay;
  it.closedRun = closed.run;
  it.payDay = addRuns(closed.run, 1);
  return it;
}

/** מצב הסגירה למסך: ‎{ run, at, by, deferred }‎, או ‎null‎ */
function closeInfo(today = todayIL(), items = cache?.items ?? []) {
  const c = activeClose(today);
  if (!c) return null;
  const deferred = items.filter((i) => i.closedRun === c.run);
  return { run: c.run, at: String(c.at ?? ''), by: D.get('SELECT full_name FROM users WHERE id = ?', c.by)?.full_name ?? '', deferred: deferred.length };
}

/**
 * 🔒 סגירה: קודם רענון מפריוריטי (מה שאושר הבוקר — עוד נכנס), ואז רושמים מה ברשימה. ‎today‎ — לבדיקות.
 */
async function closeRun(actor, { today = todayIL() } = {}) {
  if (!ToInvoice.allowed(actor)) throw httpErr(403, 'רק מחלקת כספים ומנהל המערכת');
  const run = nextRun(today);
  const cur = activeClose(today);
  if (cur && cur.run === run) throw httpErr(409, `הרשימה ל-${run.slice(8, 10)}.${run.slice(5, 7)} כבר סגורה`);
  const data = await load({ force: true });
  const moved = movedMap();
  const inList = (data.items ?? []).filter((i) => i.payDay && (moved[i.ref]?.to ?? i.payDay) <= run);
  const keys = [...new Set(inList.flatMap(docKeys))];
  D.setSetting(CLOSED, { run, at: D.nowIso(), by: actor.id, keys });
  FinanceAudit.record({ actor, action: 'close-run', doc: run, amount: round2(inList.reduce((s, i) => s + num(i.amount), 0)) });
  console.log(`[משימון] תשלומים: הרשימה ל-${run} נסגרה — ${inList.length} מסמכים (משתמש ${actor.id})`);
  return { run, count: inList.length };
}

/** 🔓 פתיחה מחדש — מה שנדחה חוזר למועד המחושב (במסד ובזיכרון) */
async function reopenRun(actor, { today = todayIL() } = {}) {
  if (!ToInvoice.allowed(actor)) throw httpErr(403, 'רק מחלקת כספים ומנהל המערכת');
  const c = activeClose(today);
  if (!c) throw httpErr(409, 'הרשימה לא סגורה');
  D.setSetting(CLOSED, null);
  let back = 0;
  for (const r of D.all("SELECT ref, data FROM payment_items WHERE org_id = ? AND stage = 'open'", ORG)) {
    const d = json(r.data, {});
    if (!d.deferredFrom) continue;
    const day = d.deferredFrom;
    delete d.deferredFrom;
    delete d.closedRun;
    d.payDay = day;
    D.run('UPDATE payment_items SET pay_day = ?, data = ? WHERE ref = ?', day, JSON.stringify(d), r.ref);
    back += 1;
  }
  if (cache) cache.items = cache.items.map((it) => { if (!it.deferredFrom) return it; const { deferredFrom, closedRun, ...x } = it; return { ...x, payDay: deferredFrom }; });
  FinanceAudit.record({ actor, action: 'reopen-run', doc: c.run });
  console.log(`[משימון] תשלומים: הרשימה ל-${c.run} נפתחה מחדש — ${back} מסמכים חזרו (משתמש ${actor.id})`);
  return { run: c.run, back };
}


/**
 * 🔗 שיוך רטרואקטיבי — הוראת תשלום (השורה בלוח) ← העברה / המחאה שכבר יצאה (06.12.26: "אפשרות לתקן העברות"). ‎linkOptions‎ —
 * התשלומים של הספק מתחילת 2026 (‎supplier_payments‎) **שעוד לא משויכים לחשבונית ספק**, הקרובים בסכום קודם, ולכל אחד —
 * לאיזו שורה כבר שויך ביד / לפי סכום. ‎linkPayment‎ —
 * השורה "שולם" (‎paid_how = manual‎, כמו "שולם" ביד) באותו תשלום ובתאריך שלו; גובר על "נראה ששולם". אותו תשלום לכמה שורות — מותר
 * (העברה אחת לכמה מסמכים). מי: כספים ומנהל המערכת.
 */
function linkRow(actor, ref) {
  if (!ToInvoice.allowed(actor)) throw httpErr(403, 'רק מחלקת כספים ומנהל המערכת');
  const row = D.get('SELECT * FROM payment_items WHERE org_id = ? AND ref = ?', ORG, String(ref ?? ''));
  if (!row) throw httpErr(404, 'השורה לא נמצאה — לרענן את הלוח');
  return row;
}
/** התשלומים שסגרו חשבונית ספק לפי השורות בלוח (‎recon‎ / ‎amount‎) */
const closedRefs = (company) => new Set(D.all("SELECT payment_ref FROM payment_items WHERE org_id = ? AND company = ? AND paid_how IN ('recon', 'amount') AND payment_ref <> ''", ORG, company)
  .flatMap((x) => x.payment_ref.split(', ')));
function linkOptions(actor, ref) {
  const row = linkRow(actor, ref);
  const d = json(row.data, {});
  const amount = Number(row.type === 'receipt' ? d.amount ?? row.amount : d.total ?? row.amount) || 0;
  const sup = d.supplier?.code ?? '';
  const by = new Map();
  for (const x of D.all("SELECT ref, docno, payment_ref FROM payment_items WHERE org_id = ? AND company = ? AND payment_ref <> '' AND ref <> ?", ORG, row.company, row.ref)) {
    for (const p of x.payment_ref.split(', ')) { if (!by.has(p)) by.set(p, []); by.get(p).push(x.docno); }
  }
  // 🔒 רק מה שעוד לא משויך לחשבונית ספק (06.12.26): משויך — סטטוס סופי, לא מוצע ואי אפשר לתקן
  const closed = closedRefs(row.company);
  const payments = D.all('SELECT ref, kind, check_no, gross, net, pay_date FROM supplier_payments WHERE company = ? AND supname = ? AND invoiced = 0', row.company, sup)
    .filter((p) => !closed.has(p.ref))
    .map((p) => ({ ref: p.ref, kind: p.kind, checkNo: p.check_no, gross: p.gross, net: p.net, date: p.pay_date, match: Math.abs(p.gross - amount) <= SupplierPayments.TOL || Math.abs(p.net - amount) <= SupplierPayments.TOL, takenBy: by.get(p.ref) ?? [] }))
    .sort((a, b) => Number(b.match) - Number(a.match) || Math.abs(a.gross - amount) - Math.abs(b.gross - amount) || b.date.localeCompare(a.date))
    .slice(0, 30);
  // 🏢 גם התשלומים של אשל לאותו ספק (לפי הח.פ., 09.12.26) — "שולם מחשבון אשל"
  const payer = Paid.PAYER;
  const fromPayer = Paid.payerPayments(row.company, sup)
    .map((p) => ({ ref: p.ref, kind: p.kind, checkNo: p.check_no, gross: p.gross, net: p.net, date: p.pay_date, payer, payerName: companyName(payer), match: Math.abs(p.gross - amount) <= SupplierPayments.TOL || Math.abs(p.net - amount) <= SupplierPayments.TOL, takenBy: [] }))
    .sort((a, b) => Number(b.match) - Number(a.match) || Math.abs(a.gross - amount) - Math.abs(b.gross - amount) || b.date.localeCompare(a.date))
    .slice(0, 15);
  return { ref: row.ref, docno: row.docno, supplier: d.supplier ?? {}, amount, current: row.payment_ref || '', payments, fromPayer };
}
async function linkPayment(actor, ref, paymentRef, { payer = '' } = {}) {
  const row = linkRow(actor, ref);
  const d = json(row.data, {});
  // 🏢 תשלום של אשל — רק מה ש-‎payerPayments‎ מציע (אותו ח.פ., לא משויך לחשבונית ספק ולא נתפס)
  const byPayer = Boolean(payer) && payer === Paid.PAYER;
  if (payer && !byPayer) throw httpErr(400, 'חברה משלמת לא מוכרת');
  const p = byPayer
    ? (Paid.payerPayments(row.company, d.supplier?.code ?? '').some((x) => x.ref === String(paymentRef ?? '')) ? D.get('SELECT * FROM supplier_payments WHERE company = ? AND ref = ?', payer, String(paymentRef ?? '')) : null)
    : D.get('SELECT * FROM supplier_payments WHERE company = ? AND ref = ? AND supname = ?', row.company, String(paymentRef ?? ''), d.supplier?.code ?? '');
  if (!p) throw httpErr(404, byPayer ? 'התשלום של אשל לא נמצא לספק הזה, או שכבר שויך' : 'התשלום לא נמצא אצל הספק הזה');
  if (p.invoiced || (!byPayer && closedRefs(row.company).has(p.ref))) throw httpErr(409, 'התשלום כבר משויך לחשבונית ספק — סטטוס סופי');
  if (!['open', 'gone', 'invoiced'].includes(row.stage) && !['manual', 'payer'].includes(row.paid_how)) throw httpErr(409, 'השורה כבר שולמה בפריוריטי — לרענן את הלוח');
  const info = JSON.stringify({ kind: p.kind, check: p.check_no, cleared: p.kind === 'CH' && p.cleared != null ? Boolean(p.cleared) : null, ...(p.kind === 'CH' && p.cleared_on ? { clearedOn: p.cleared_on } : {}), linked: true, ...(byPayer ? { payer } : {}) });
  const was = row.stage;
  D.run("UPDATE payment_items SET stage = 'paid', paid_how = 'manual', paid_at = ?, payment_ref = ?, paid_info = ?, stage_at = ? WHERE ref = ?", p.pay_date, p.ref, info, D.nowIso(), row.ref);
  console.log(`[משימון] תשלומים: ${row.ref} שויך ל-${p.ref}${row.payment_ref && row.payment_ref !== p.ref ? ` (היה ${row.payment_ref})` : ''} (משתמש ${actor.id})`);
  if (was !== 'paid') { try { await Notify.paid([row.ref]); } catch (err) { console.error('[משימון] תשלומים — הודעת "שולם":', err.message); } }
  return { ref: row.ref, stage: 'paid', paymentRef: p.ref, paidAt: p.pay_date };
}

// ---------------------------------------------------------------------------
// ייצוא לאקסל
// ---------------------------------------------------------------------------

const dmy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '');
const typeLabel = (k) => TYPES.find((t) => t.key === k)?.label ?? k;

// בלי "תנאי תשלום", "מטבע" ו"תשלום" (07.12.26 — "תמיד זה בשקלים", "תנאי תשלום לא מעניין אותי", "תשלום — מיותר")
const HEAD = ['מועד התשלום', 'סוג', 'חברה', 'ספק', 'מספר', 'אסמכתא', 'תאריך', 'לפני מע"מ', 'כולל מע"מ', 'ניכוי במקור', 'נטו לתשלום',
  'בנק', 'סניף', 'חשבון', 'פרטים', 'פרויקט', 'יוזם', 'הערה'];
const WIDTHS = [13, 13, 22, 28, 14, 12, 11, 13, 13, 12, 13, 14, 8, 12, 30, 26, 16, 34];
const MONEY_COLS = [7, 8, 9, 10];   // לפני מע"מ, כולל מע"מ, ניכוי, נטו — מספרים, ובסה"כ נוסחת ‎SUM‎
const VAT = 0.18;

/**
 * 💵 הכסף של שורה לאקסל (06.12.26 — "לפני מע"מ, כולל מע"מ, ניכוי במקור, נטו לתשלום, ופרטי חשבון הבנק"):
 *   • **לפני מע"מ** — מהמסמך (‎beforeVat‎); מסמך שנשמר לפני שהשדה נוסף — כולל המע"מ חלקי 1.18 (‎vatGuess‎).
 *   • **ניכוי במקור** — כשהוכנה העברה למסמך הזה לבדו: מה שפריוריטי חישבה בטיוטא. אחרת — האחוז בכרטיס הספק (בתוקף), מהסכום לפני
 *     מע"מ (‎wtaxFrom‎: ‎draft‎ / ‎card‎ / ''‎).
 *   • **נטו** — כולל מע"מ פחות הניכוי. **בנק / סניף / חשבון** — חשבון ברירת המחדל בכרטיס הספק (‎SupplierCards‎, השמור).
 * ‎made‎ — התשלום שהוכן לשורה (‎payments_to_payment‎), ו-‎alone‎ — הוא משלם רק אותה.
 */
function moneyOf(i, { made = null, alone = false, today = todayIL() } = {}) {
  const total = round2(num(i.amount));
  const known = i.beforeVat !== undefined && i.beforeVat !== null && i.beforeVat !== '';
  const beforeVat = known ? round2(num(i.beforeVat)) : i.currency === ILS ? round2(total / (1 + VAT)) : null;
  const card = SupplierCards.get(i.company, i.supplier?.code);
  const bank = SupplierCards.mainBank(card);
  let wtax = null;
  let wtaxFrom = '';
  if (made && alone && made.wtax !== null && made.wtax !== undefined) { wtax = round2(made.wtax); wtaxFrom = 'draft'; }
  else if (card && card.wtax > 0 && (!card.wtaxUntil || card.wtaxUntil >= today) && beforeVat !== null) { wtax = round2(beforeVat * card.wtax / 100); wtaxFrom = 'card'; }
  else if (card) { wtax = 0; wtaxFrom = 'card'; }
  return { beforeVat, vatGuess: !known && beforeVat !== null, total, wtax, net: wtax === null ? null : round2(total - wtax), wtaxFrom, wtaxPercent: card?.wtax ?? null, bank, card: Boolean(card) };
}

const fix = (v) => (v === null || v === undefined ? '' : Number(v).toFixed(2));

/** ‎moneyOf‎ לכל שורה, עם התשלום שנפתח מהלוח (ניכוי מהטיוטא — רק כשהיא משלמת את השורה הזו לבד) — לאקסל ולחבילה עם הנספחים */
function moneyRows() {
  const made = ToPayment.made();
  const count = {};
  for (const d of Object.values(made)) { const k = `${d.company}:${d.kind}:${d.iv}`; count[k] = (count[k] ?? 0) + 1; }
  return (i) => { const d = made[i.ref]; return moneyOf(i, { made: d, alone: Boolean(d) && count[`${d.company}:${d.kind}:${d.iv}`] === 1 }); };
}

/** עמודת "תשלום": שולם / הצעה / בחשבונית / ממתין */
function payText(i) {
  if (i.paidHow === 'guess' && i.paySuggest) return `הצעה: שולם ${dmy(i.paidAt)} (${i.paymentRef}${i.payVia ? ` — מ${i.payViaName}` : ''}) — לפני הוראת ההעברה, לבדיקה`;
  if (i.paidHow === 'guess') return `שולם ${dmy(i.paidAt)} (${i.paymentRef}${i.payVia ? ` — מ${i.payViaName}` : ''}) — לפי סכום, עוד בלי חשבונית ספק${i.ambiguous ? ' — שיוך לבדיקה' : ''}`;
  if (i.paidAt || i.paymentRef) return `שולם ${dmy(i.paidAt)}${i.paymentRef ? ` (${i.paymentRef})` : ''}${i.payer && !i.payVia ? ` — מחשבון ${companyName(i.payer)}` : ''}${i.paidHow === 'amount' ? ' — לפי סכום' : i.paidHow === 'board' ? ' — עוד בלי חשבונית מס' : i.paidHow === 'manual' ? (i.payOrder ? ` — לפי הוראת העברה${i.payVia ? `, מ${i.payViaName}` : ''}` : i.payNear ? ' — לפי סכום ותאריך, עוד בלי חשבונית ספק' : ' — סומן ביד') : ''}`;
  if (i.invoices?.length && !i.partialInvoiced) return `בחשבונית ${i.invoices.join(', ')}`;
  return 'ממתין';
}

/**
 * אקסל: גיליון "הכל", ועוד גיליון לכל חברה (הוחלט 24.11.26 — "לפי חברה"). בסוף כל גיליון — סה"כ, ובגיליון "הכל" גם סה"כ לכל חברה.
 * "שיתנהג כמו אקסל" (07.12.26): הסכומים מספרים, והסה"כ נוסחאות (‎SUM‎ / ‎SUMIF‎) — מוחקים שורה והסה"כ מתעדכן.
 * מסמך במטבע זר — הסכום כטקסט עם המטבע (לא נכנס לסה"כ בשקלים). ב"ממתין" — מה שזוהה ששולם בגיליון נפרד (09.12.26).
 */
function toXlsx(r, { banks = false } = {}) {
  // 🔒 בנק / סניף / חשבון של הספק — רק כשהקורא מורשה (‎ToPayment.allowed‎: כספים, הנהלה, מנהל מערכת). עובד או מנהל מחלקה / פרויקט רואה
  //   בלוח רק את השורות שלו, אבל בלי פרטי הבנק (כמו בחבילה עם הנספחים ובהוראת ההעברה). ברירת המחדל — בלי
  const company = (c) => Settings.companies().find((x) => x.code === c)?.name ?? c;
  const moneyRow = moneyRows();
  const note = (i, m) => [
    i.partialInvoiced ? `רק מה שעוד לא בחשבונית (${i.invoices.join(', ')})` : i.contract ? `חוזה ${i.contract}` : '',
    i.currency !== ILS ? `במטבע ${i.currency} — לא בסה"כ` : '',
    m.vatGuess ? 'לפני מע"מ — מחושב (18%)' : '',
    m.wtaxFrom === 'card' && m.wtax ? `ניכוי ${m.wtaxPercent}% לפי כרטיס הספק` : m.wtaxFrom === 'draft' ? 'ניכוי — מהטיוטא בפריוריטי' : '',
    !m.card ? 'כרטיס הספק עוד לא נקרא' : !m.bank ? 'אין חשבון בנק בכרטיס הספק' : ''
  ].filter(Boolean).join(' · ');
  const row = (i) => {
    const m0 = moneyRow(i);
    const m = banks ? m0 : { ...m0, bank: null };
    const money = (v) => (v === null || v === undefined ? '' : i.currency === ILS ? { n: round2(v) } : `${fix(v)} ${i.currency}`);
    return [dmy(i.payDay) || 'חסר תנאי תשלום', typeLabel(i.type), company(i.company), i.supplier.name || i.supplier.code, i.docno, i.booknum,
      dmy(i.date), money(m.beforeVat), money(m.total), money(m.wtax), money(m.net),
      m.bank ? `${m.bank.bank}${m.bank.bankName ? ` ${m.bank.bankName}` : ''}` : '', m.bank?.branch ?? '', m.bank?.account ?? '',
      ToPayment.detailsOf('bt', i.supplier.name || i.supplier.code), i.project.name, i.initiatorName, note(i, m0)];
  };
  const quote = (s) => `"${String(s).replace(/"/g, '""')}"`;
  // ‎data‎ — השורות של הגיליון (לערך המחושב), ‎last‎ — שורת הנתונים האחרונה; ‎only‎ — שם חברה: ‎SUMIF‎ על עמודת החברה
  const totalRow = (label, data, last, only = null) => {
    const out = new Array(HEAD.length).fill('');
    out[0] = label;
    if (only !== null) out[2] = only;
    const rng = (c) => `${Xlsx.colLetter(c)}2:${Xlsx.colLetter(c)}${last}`;
    const mine = only === null ? data : data.filter((x) => x[2] === only);
    out[3] = last < 2 ? '0 מסמכים' : {
      f: only === null ? `COUNTA(${rng(3)})&" מסמכים"` : `COUNTIF(${rng(2)},${quote(only)})&" מסמכים"`,
      v: `${mine.length} מסמכים`, text: true
    };
    for (const c of MONEY_COLS) {
      const v = round2(mine.reduce((a, x) => a + (typeof x[c] === 'object' && x[c] ? x[c].n : 0), 0));
      out[c] = last < 2 ? { n: 0 } : { f: only === null ? `SUM(${rng(c)})` : `SUMIF(${rng(2)},${quote(only)},${rng(c)})`, v };
    }
    return out;
  };
  const sheet = (name, items, perCompany = false) => {
    const data = items.map(row);
    const last = data.length + 1;
    const rows = [HEAD, ...data, [], totalRow('סה"כ', data, last)];
    const bold = [rows.length - 1];
    if (perCompany) {
      rows.push([], ['לפי חברה']);
      bold.push(rows.length - 1);
      for (const c of [...new Set(data.map((x) => x[2]))]) { rows.push(totalRow('', data, last, c)); bold.push(rows.length - 1); }
    }
    return { name, rows, widths: WIDTHS, bold };
  };
  // 🔎 ממתין לתשלום (09.12.26 — טוב האימרין, רועי הרם: "כתוב שולם" ויצא לאקסל): מה שזוהה ששולם (לפי סכום / מהלוח) — לא בגיליונות
  // לתשלום ולא בסה"כ; גיליון נפרד "לבדיקה — לא לתשלום", עם הסיבה
  const pending = !r.view || r.view === 'pending';
  const held = (i) => pending && (i.paidHow === 'guess' || i.paidHow === 'board');
  const pay = r.items.filter((i) => !held(i));
  const hold = r.items.filter(held);
  const cos = totals(pay).companies;
  return Xlsx.buildBook([
    sheet('הכל', pay, cos.length > 1),
    ...(cos.length > 1 ? cos.map((c) => sheet(company(c.company), pay.filter((i) => i.company === c.company))) : []),
    ...(hold.length ? [{ name: 'לבדיקה — לא לתשלום', rows: [[...HEAD, 'למה'], ...hold.map((i) => [...row(i), payText(i)])], widths: [...WIDTHS, 50] }] : [])
  ]);
}

module.exports = {
  TYPES, STAGES, SOURCES, RESOLVERS,
  payDay, addRuns, nextRun, bucketOf, todayIL, lateEntryDay, LATE_ENTRY_FROM, fillEntered, fillDetails, nameFromDetails, initiatorNames,
  dueToday, fromReceipt, fromPartial, fromDeal, fromInvoice, readOpenInvoices, dropCovered, inheritFromDocs, fromStage, collect, persist, resolve, stageFromStatus, load, report, filterItems, totals, toXlsx, moneyOf, moneyRows, payText, typeLabel,
  attachOwners, hasMine, viewer, realCompanies, start, reload, stage2, VIEWS, confirmPaid, rejectGuess, movePayDay, MOVED, MOVERS, movers, setMover, linkOptions, linkPayment,
  closeRun, reopenRun, closeInfo, CLOSED, refreshUnbilled,
  _reset, _idle
};
