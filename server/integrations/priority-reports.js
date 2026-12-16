'use strict';
/**
 * 📄 דוחות מפריוריטי דרך ה-Web SDK — **בלי מכסת הטרנזקציות**.
 *
 * למה (01.12.26, "תוכנית — חיסכון בטרנזקציות פריוריטי.md"): קריאה דרך ה-REST API (‎priority.js‎) — וגם קריאת מסך דרך
 * ה-Web SDK — נספרת במכסת הטרנזקציות החודשית, שורה-שורה. **הרצת דוח** (תוכנית שמפיקה דוח) דרך ה-Web SDK לא נספרת: נבדק
 * ב-01.12.26 עם הדוח "ספירת טרנזקציות API" (‎RESTUSE‎) לפני ואחרי — המונה לא זז. לכן רשימות גדולות (קבלות שלא חויבו,
 * חשבונות חלקיים בלי חשבונית) נקראות מדוח, וה-API רק לשורה שחדשה או שהשתנתה (‎priority/payments-reports.js‎).
 *
 * החיבור: אותו משתמש API (‎Priority.connection()‎). בענן של פריוריטי השירות ב-‎/wcf/service.svc‎ (לא ב-‎/wcf/wcf/Service.svc‎
 * שהספרייה מניחה) — כתובת שמסתיימת ב-‎.svc‎ הספרייה לוקחת כמו שהיא. בלי ‎appid‎ / ‎appkey‎ — עובד (נבדק).
 *
 * הספרייה (‎priority-web-sdk‎) — **אופציונלית**: בלעדיה (מחשב מקומי בלי ‎npm install‎) ‎available()‎ שקר, והקוראים חוזרים ל-API.
 *
 * 🔒 רק דוחות מהרשימה ‎REPORTS‎ — ה-Web SDK מריץ גם תוכניות שמעדכנות נתונים ("סגירת חשבוניות", "מחיקת…"). דוח חדש — מוסיפים
 * לרשימה אחרי שבדקו שהוא דוח קריאה בלבד. שדות הקלט — תמיד במפורש: פריוריטי זוכרת את הערכים מההרצה הקודמת של המשתמש.
 */
const Priority = require('./priority');

/** הדוחות המותרים: השם הפנימי ← הסוג (‎P‎ — תוכנית שמפיקה דוח, ‎R‎ — דוח) */
const REPORTS = Object.freeze({
  DOC_DEBIT_S: 'P',          // סחורה שנתקבלה וטרם חויבה
  MEDR_PPCNOINVOICE: 'P',    // חשבונות חלקיים ללא חשבונית
  NOINVDINV: 'R',            // חשבוניות עסקה ללא חשבוניות רכש
  SUPNOTRECON: 'R',          // חשבוניות פתוחות (ספקים) — "שולם"
  QINVOICES2: 'P',           // העברות בנקאיות — דו"ח מפורט — "שולם": מתי ובאיזו העברה
  WTAX3: 'P',                // ניכוי מס במקור (למילוי 0856 ב') — "מס. זהות/תיק" (ח.פ.) לכל ספק ששולם בשנה — אינדקס הספקים (02.12.26)
  SUPPAYMENT2: 'P',          // תשלומים לספקים — פירוט: העברות (BT) וגם המחאות (CH), סכום כולל, ניכוי במקור (נבדק 01.12.26)
  RESTUSE: 'P',              // ספירת טרנזקציות API
  PROJLIST: 'R',             // רשימת פרויקטים — בלי המבוטלים (נבדק 01.12.26: a160226 — 38, בלי 2 המבוטלים)
  PROFITCENTERS: 'R'         // רשימת מרכזי רווח — חתך 3: תתי פרקים, חתך 4: משאבים (נבדק 01.12.26: a160226 — 124 / 277)
});

const TIMEOUT_MS = 3 * 60 * 1000;
const SESSION_MS = 6 * 60 * 60 * 1000;
const MAX_STEPS = 20;
// "דו"ח ריק" / "אף רשומה לא עמדה בתנאי" — דוח בלי שורות, לא תקלה
const EMPTY = /ריק|אף רשומה/;

let sdk;
function loadSdk() {
  if (sdk === undefined) {
    // ‎MESIMON_WEB_SDK_OFF‎ — כבוי בכוונה (בבדיקות; או בשרת, אם צריך לחזור ל-API בלי לפרוס מחדש)
    if (process.env.MESIMON_WEB_SDK_OFF) sdk = null;
    else try { sdk = require('priority-web-sdk'); } catch { sdk = null; }
  }
  return sdk;
}

/** אפשר להריץ דוחות: יש חיבור לפריוריטי, והספרייה מותקנת */
const available = () => Priority.isEnabled() && Boolean(loadSdk());

class ReportError extends Error {}
const errorOf = (e) => (e instanceof Error ? e : new ReportError(String(e?.message ?? e?.text ?? JSON.stringify(e ?? '')).slice(0, 300)));

// התחברות אחת לכל התהליך (הספרייה שומרת אותה בעצמה); מתחברים שוב כשהפרטים השתנו, אחרי ‎SESSION_MS‎, או אחרי תקלה
let session = null;   // ‎{ key, at }‎
async function ensureLogin(company) {
  const c = Priority.connection();
  const key = `${c.host}|${c.ini}|${c.user}|${c.password}`;
  if (session?.key === key && Date.now() - session.at < SESSION_MS) return;
  await loadSdk().login({
    url: `https://${c.host}/wcf/service.svc`, tabulaini: c.ini, language: 1, profile: { company },
    appname: 'mesimon', username: c.user, password: c.password, devicename: 'mesimon', appid: '', appkey: ''
  });
  session = { key, at: Date.now() };
}

// הרצה אחת בכל פעם — לספרייה יש מצב אחד לכל התהליך
let chain = Promise.resolve();
function serial(fn) {
  const p = chain.then(fn, fn);
  chain = p.catch(() => {});
  return p;
}

function withTimeout(p, ms, what) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new ReportError(`${what}: עבר הזמן`)), ms); t.unref?.(); })]).finally(() => clearTimeout(t));
}

/** תוכן הדוח מתוך ‎datauri‎ (‎data:text/html;base64,…‎). הכתובת (‎url‎) דורשת התחברות של דפדפן — לא משתמשים בה */
function fromDataUri(uri) {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(String(uri ?? ''));
  if (!m) return null;
  return (m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]))).toString('utf8').replace(/^﻿/, '');
}

/**
 * הרצת דוח. ‎fields‎ — ערכי שדות הקלט **לפי הכותרת** (‎{ 'מתאריך': '2015-01-01' }‎); שדה שלא נמסר — ריק.
 * ‎{ html, empty }‎ — ‎empty‎: פריוריטי אמרה שאין שורות.
 */
async function runNow(company, name, { fields = {} } = {}) {
  const type = REPORTS[name];
  if (!type) throw new ReportError(`הדוח ${name} אינו ברשימת הדוחות המותרים`);
  await ensureLogin(company);
  let d = await loadSdk().procStart(name, type, null, company);
  let html = null;
  for (let i = 0; i < MAX_STEPS && d; i++) {
    const p = d.proc;
    if (d.type === 'inputFields') {
      const list = d.input?.EditFields ?? d.EditFields ?? [];
      d = await p.inputFields(1, { EditFields: list.map((x) => ({ field: x.field, op: 0, value: String(fields[String(x.title ?? '').trim()] ?? ''), op2: 0, value2: '' })) });
    } else if (d.type === 'inputOptions') {
      const opts = d.input?.Options ?? d.Options ?? [];
      d = await p.inputOptions(1, (opts.find((o) => o.selected) ?? opts[0])?.id ?? 1);
    } else if (d.type === 'message') {
      const text = String(d.message ?? '');
      if (d.messagetype === 'error') {
        await p.cancel?.().catch(() => {});
        if (EMPTY.test(text)) return { html: '', empty: true };
        throw new ReportError(`${name}: ${text}`.slice(0, 300));
      }
      d = await p.message(1);
    } else if (d.type === 'reportOptions') {
      const fmts = d.formats ?? d.Formats ?? [];
      d = await p.reportOptions(1, (fmts.find?.((x) => x.selected) ?? fmts[0])?.format ?? -1);
    } else if (d.type === 'displayUrl') {
      html = fromDataUri((d.Urls ?? d.urls ?? [])[0]?.datauri) ?? html;
      d = await p.continueProc();
    } else if (d.type === 'end') {
      break;
    } else {
      d = await p.continueProc();
    }
  }
  if (html == null) throw new ReportError(`${name}: הדוח לא חזר`);
  return { html, empty: false };
}

/** הרצת דוח — אחת בכל פעם, עם תקרת זמן. תקלה — ההתחברות הבאה מחדש */
function run(company, name, opts = {}) {
  if (!available()) return Promise.reject(new ReportError('הדוחות מפריוריטי אינם זמינים (אין חיבור או שהספרייה לא מותקנת)'));
  return serial(() => withTimeout(runNow(company, name, opts), TIMEOUT_MS, name).catch((e) => { session = null; throw errorOf(e); }));
}

// ---------------------------------------------------------------------------
// ⚙️ פעולה ממסך ("הפעלות" — כמו בחירה מרשימת הפעולות במסך), על שורה אחת (02.12.26)
// ---------------------------------------------------------------------------

/**
 * הפעולות המותרות — "מסך:פעולה" ← התשובה לשאלת אפשרויות (‎inputOptions‎, מספר האפשרות). רשימה סגורה: פעולה מוסיפים רק אחרי
 * שנבדקה ב-test11. רשימת הפעולות של מסך — ‎form.activations‎ (נבדק: "חשבוניות ספק מרכזות", "חשבוניות עסקה מספק" ועוד).
 */
const ACTIONS = Object.freeze({
  // "קבלת/אימות הקצאה לחשבונית רכש" — שואלת "לקבל פירוט לחשבונית" (1 = לא). נבדק ב-test11 על טיוטא עם ‎SDINUMIT‎ (02.12.26)
  'PINVOICES:GETCONFNUMPUR': { option: 1 },
  // "סגירת העברה בנקאית" / "סגירת המחאה" — טיוטא ← פקודה (‎T…‎ ← ‎BT…‎ / ‎CH…‎). נבדק ב-test11 (06.12.26): בלי שאלות, "ההעברה הבנקאית
  // נסגרה בהצלחה"; תאריך עתידי — נדחה (‎TransMaxDays‎). "מוכנות להעברה" (‎priority/transfer-batch.js‎)
  'QINVOICES:CLOSEQIV': {},
  'HINVOICES:CLOSEHIV': {}
});

async function activateNow(company, formName, keyField, keyValue, ename) {
  const spec = ACTIONS[`${formName}:${ename}`];
  await ensureLogin(company);
  const messages = [];
  const onMsg = (m) => { if (m?.message) messages.push({ type: m.type ?? '', text: String(m.message).trim() }); };
  const form = await loadSdk().formStart(formName, onMsg, () => {}, company, 1);
  try {
    await form.setSearchFilter({ or: 0, ignorecase: 1, QueryValues: [{ field: keyField, fromval: String(keyValue), op: '=', sort: 0, isdesc: 0 }] });
    const rows = await form.getRows(1);
    if (!rows?.[formName]?.[1]) throw new ReportError(`${keyValue} לא נמצא ב${formName}`);
    await form.setActiveRow(1);
    let d = await form.activateStart(ename, 'P');
    for (let i = 0; i < MAX_STEPS && d && d.type !== 'end'; i++) {
      const p = d.proc;
      if (d.type === 'message') {
        messages.push({ type: d.messagetype ?? '', text: String(d.message ?? '').trim() });
        if (d.messagetype === 'error') { await p.cancel?.().catch(() => {}); break; }
        d = await p.message(1);
      } else if (d.type === 'inputOptions') {
        d = await p.inputOptions(1, spec.option ?? 1);
      } else {
        d = await p.continueProc();
      }
    }
    await form.activateEnd?.().catch(() => {});
  } finally {
    await form.endCurrentForm?.().catch(() => {});
  }
  return { messages };
}

/**
 * הפעלת פעולה ממסך על שורה (‎keyField = keyValue‎). רק מ-‎ACTIONS‎, ורק בחברה שפתוחה לכתיבה (‎PRIORITY_COMPANIES‎) — פעולה יכולה
 * לשנות נתונים. ‎{ messages: [{ type, text }] }‎ — מה שפריוריטי ענתה (מידע / אזהרה / שגיאה).
 */
function activate(company, formName, keyField, keyValue, ename) {
  if (!ACTIONS[`${formName}:${ename}`]) return Promise.reject(new ReportError(`הפעולה ${ename} אינה ברשימת הפעולות המותרות`));
  if (!Priority.allowed().includes(company)) return Promise.reject(new ReportError(`החברה ${company} אינה פתוחה לכתיבה`));
  if (!available()) return Promise.reject(new ReportError('ה-Web SDK של פריוריטי אינו זמין'));
  return serial(() => withTimeout(activateNow(company, formName, keyField, keyValue, ename), TIMEOUT_MS, ename).catch((e) => { session = null; throw errorOf(e); }));
}

// ---------------------------------------------------------------------------
// 🏦 דפי הבנק — "משיכת שק" (07.12.26): המחאה שנפרעה
// ---------------------------------------------------------------------------

/**
 * מסכי הבנק סגורים ל-API ("לא ניתן להפעיל API למסך זה"), אבל נפתחים ב-Web SDK — **לקריאה בלבד**: אין כאן ‎setFieldValue‎ / ‎saveRow‎.
 * דפי הבנק (‎BANKPAGES‎) נטענים מבזק זהב, לכל חשבון בנק; בשורות (‎BANKLINES‎) המחאה שנפרעה — "משיכת שק 31492", והאסמכתא (‎REF‎)
 * — מספר ההמחאה (‎0031492‎). נבדק ב-a160226, 07.12.26: 28 המחאות (CH) מ-01.10 — 20 נמצאו בבנק, באותו סכום.
 * קריאת מסך נספרת במכסת הטרנזקציות — לכן מסננים בפריוריטי: דפים מ-‎from‎, ובכל דף רק השורות "משיכת ש…".
 */
const CHECK_LINE = /משיכת\s*(?:שק|שיק|צ['׳]?ק)/;
/** מספר ההמחאה — מהאסמכתא, ובלעדיה מהתיאור; בלי אפסים מובילים. ‎''‎ — לא שורת המחאה */
function checkOfLine(l) {
  if (!CHECK_LINE.test(String(l?.DETAILS ?? ''))) return '';
  const n = String(l.REF ?? '').replace(/\D/g, '') || (/(\d{3,})/.exec(String(l.DETAILS))?.[1] ?? '');
  return n.replace(/^0+/, '');
}

/** כל השורות של מסך (‎getRows‎ מחזיר קבוצה; ממשיכים עד שאין שורות חדשות) — ‎[[מספר שורה, שורה]]‎ */
async function allRows(form, name) {
  const out = new Map();
  for (let from = 1; from < 100000;) {
    const got = Object.entries((await form.getRows(from))?.[name] ?? {}).filter(([k]) => !out.has(k));
    if (!got.length) break;
    for (const [k, v] of got) out.set(k, v);
    from += got.length;
  }
  return [...out];
}

async function bankChecksNow(company, from) {
  await ensureLogin(company);
  const page = await loadSdk().formStart('BANKPAGES', () => {}, () => {}, company, 0);
  const out = [];
  try {
    await page.setSearchFilter({ or: 0, ignorecase: 1, QueryValues: [{ field: 'CURDATE', fromval: from, op: '>=', sort: 1, isdesc: 0 }] });
    for (const [i, p] of await allRows(page, 'BANKPAGES')) {
      await page.setActiveRow(Number(i));
      const lines = await page.startSubForm('BANKLINES', () => {}, () => {});
      try {
        await lines.setSearchFilter({ or: 0, ignorecase: 1, QueryValues: [{ field: 'DETAILS', fromval: 'משיכת ש*', op: '=', sort: 0, isdesc: 0 }] });
        for (const [, l] of await allRows(lines, 'BANKLINES')) {
          const check = checkOfLine(l);
          if (check) out.push({ check, date: String(l.CURDATE || p.CURDATE || '').slice(0, 10), amount: number(l.DEBIT), account: String(p.CASHNAME ?? '') });
        }
      } finally { await lines.endCurrentForm?.().catch(() => {}); }
    }
  } finally { await page.endCurrentForm?.().catch(() => {}); }
  return out;
}

/**
 * 🏦 כל שורות החובה בדפי הבנק (16.12.26 — "יש לך אסמכתא מהבנק, מדפי הבנק"): העברות ("העברה מהחשבון" / "העברה לבנק אחר"),
 * הוראות קבע, המחאות שנפרעו ועמלות — לכל שורה התאריך, התיאור, הסכום והאסמכתא בבנק. נבדק ב-a160226 (16.12.26): כל העברה
 * היא שורה משלה בסכום שלה (האסמכתא — קוד הפעולה בבנק, משותפת לכל ההעברות של היום); הוראת קבע — האסמכתא היא זו שבכרטיס הספק.
 * מסונן בפריוריטי: דפים מ-‎from‎, ובכל דף רק שורות חובה (‎DEBIT > 0‎). קריאה בלבד.
 * ‎[{ date, details, amount, ref, account, bankName, check }]‎ — ‎check‎: מספר ההמחאה בשורת "משיכת שק" (אחרת ריק).
 */
async function bankLinesNow(company, from) {
  await ensureLogin(company);
  const page = await loadSdk().formStart('BANKPAGES', () => {}, () => {}, company, 0);
  const out = [];
  try {
    await page.setSearchFilter({ or: 0, ignorecase: 1, QueryValues: [{ field: 'CURDATE', fromval: from, op: '>=', sort: 1, isdesc: 0 }] });
    for (const [i, p] of await allRows(page, 'BANKPAGES')) {
      await page.setActiveRow(Number(i));
      const lines = await page.startSubForm('BANKLINES', () => {}, () => {});
      try {
        await lines.setSearchFilter({ or: 0, ignorecase: 1, QueryValues: [{ field: 'DEBIT', fromval: '0', op: '>', sort: 0, isdesc: 0 }] });
        for (const [, l] of await allRows(lines, 'BANKLINES')) {
          const amount = number(l.DEBIT);
          if (!(amount > 0)) continue;
          out.push({ date: String(l.CURDATE || p.CURDATE || '').slice(0, 10), details: String(l.DETAILS ?? '').trim(), amount, ref: String(l.REF ?? '').trim(),
            account: String(p.CASHNAME ?? ''), bankName: String(p.BANKNAME ?? '').trim(), check: checkOfLine(l) });
        }
      } finally { await lines.endCurrentForm?.().catch(() => {}); }
    }
  } finally { await page.endCurrentForm?.().catch(() => {}); }
  return out;
}

/** כל שורות החובה בדפי הבנק של החברה מ-‎from‎ (‎YYYY-MM-DD‎) — ‎bankLinesNow‎ */
function bankLines(company, from) {
  if (!available()) return Promise.reject(new ReportError('ה-Web SDK של פריוריטי אינו זמין'));
  return serial(() => withTimeout(bankLinesNow(company, String(from)), 3 * TIMEOUT_MS, 'דפי הבנק').catch((e) => { session = null; throw errorOf(e); }));
}

/** ההמחאות שנפרעו בכל חשבונות הבנק של החברה, מדפי הבנק מ-‎from‎ (‎YYYY-MM-DD‎). ‎[{ check, date, amount, account }]‎ */
function bankChecks(company, from) {
  if (!available()) return Promise.reject(new ReportError('ה-Web SDK של פריוריטי אינו זמין'));
  return serial(() => withTimeout(bankChecksNow(company, String(from)), 2 * TIMEOUT_MS, 'דפי הבנק').catch((e) => { session = null; throw errorOf(e); }));
}

// ---------------------------------------------------------------------------
// 🏦 כרטיס ספק — הכספים (‎FNCSUP‎): חשבונות הבנק והניכוי במקור. קריאה (06.12.26), והוספת חשבון בנק (16.12.26)
// ---------------------------------------------------------------------------

/*
 * המסך "ספקים - כספים" סגור ל-REST ("לא ניתן להפעיל API למסך זה") — וגם תת-המסך "חשבונות בנק" (‎ACCOUNTBANK‎). דרך ה-Web SDK הוא
 * נקרא (נבדק ב-a160226, 06.12.26: 603117 ← הפועלים 12, סניף 736, חשבון 595558, ברירת מחדל). קריאה בלבד — בלי ‎activate‎.
 */
async function supplierCardNow(company, supname) {
  await ensureLogin(company);
  const form = await loadSdk().formStart('FNCSUP', () => {}, () => {}, company, 1);
  try {
    await form.setSearchFilter({ or: 0, ignorecase: 1, QueryValues: [{ field: 'SUPNAME', fromval: String(supname), op: '=', sort: 0, isdesc: 0 }] });
    const row = (await form.getRows(1))?.FNCSUP?.[1];
    if (!row) return null;
    await form.setActiveRow(1);
    let banks = [];
    const sub = await form.startSubForm('ACCOUNTBANK', () => {}, () => {});
    try {
      banks = Object.values((await sub.getRows(1))?.ACCOUNTBANK ?? {}).map((b) => ({
        bank: String(b.BANKCODE ?? ''), bankName: String(b.BANKNAME ?? ''), branch: String(b.BRANCH ?? ''), account: String(b.PAYACCOUNT ?? ''),
        iban: String(b.IBAN ?? '').replace(/\s+/g, ''), main: b.DEFAULTFLAG === 'Y'
      })).filter((b) => b.account);
    } finally {
      await sub.endCurrentForm?.().catch(() => {});
    }
    return { supname: String(supname), wtax: Number(row.WTAXPERCENT) || 0, wtaxUntil: String(row.WTAXEDATE ?? '').slice(0, 10), banks };
  } finally {
    await form.endCurrentForm?.().catch(() => {});
  }
}

/** הכרטיס של ספק: ‎{ supname, wtax (%), wtaxUntil, banks: [{ bank, bankName, branch, account, iban, main }] }‎, או ‎null‎ — אין כזה */
function supplierCard(company, supname) {
  if (!available()) return Promise.reject(new ReportError('ה-Web SDK של פריוריטי אינו זמין'));
  return serial(() => withTimeout(supplierCardNow(company, supname), TIMEOUT_MS, 'FNCSUP').catch((e) => { session = null; throw errorOf(e); }));
}

/*
 * ✏️ חשבון בנק לכרטיס הספק (16.12.26 — מהחלון "הוראת העברה": "אין חשבון בכרטיס — לכתוב בחלון, ו'שמירה' שומרת בכרטיס הספק").
 * הכתיבה היחידה במסך הזה: שורה ב"חשבונות בנק" (‎ACCOUNTBANK‎). כבר יש שורה עם אותו חשבון (ובנק) — רק ה-IBAN שלה מתעדכן; אחרת —
 * שורה חדשה, ברירת מחדל כשאין אחרת. רק לחברה שפתוחה לכתיבה (‎PRIORITY_COMPANIES‎).
 */
async function setField(form, field, value) {
  if (value === undefined || value === null || value === '') return;
  await form.fieldUpdate(field, String(value));
}

async function saveSupplierBankNow(company, supname, b) {
  await ensureLogin(company);
  const msgs = [];
  const form = await loadSdk().formStart('FNCSUP', () => {}, () => {}, company, 1);
  try {
    await form.setSearchFilter({ or: 0, ignorecase: 1, QueryValues: [{ field: 'SUPNAME', fromval: String(supname), op: '=', sort: 0, isdesc: 0 }] });
    const row = (await form.getRows(1))?.FNCSUP?.[1];
    if (!row || String(row.SUPNAME) !== String(supname)) throw new ReportError(`הספק ${supname} לא נמצא בספקים - כספים`);
    await form.setActiveRow(1);
    // ⚠️ אזהרה (נבדק ב-test11, 16.12.26: "בנק 12, סניף 600, מספר חשבון 999111 אינו עומד בבדיקה חוקיות") — מחכה לתשובה, ובלעדיה
    // השמירה נתקעת. **לא מאשרים** אזהרה: עוצרים, והעובד רואה מה פריוריטי אמרה. הודעת מידע — מאשרים
    let sub = null;
    let warned = '';
    const onMsg = (m) => {
      const text = String(m?.message ?? '').trim();
      if (text) msgs.push(text);
      if (m?.type === 'warning') { warned = warned || text; sub?.warningConfirm(0); } else if (m?.type === 'information') sub?.infoMsgConfirm();
    };
    sub = await form.startSubForm('ACCOUNTBANK', onMsg, () => {});
    const save = async () => {
      try { await sub.saveRow(0); } catch (e) { throw new ReportError(String(warned || e?.message || msgs.at(-1) || 'השמירה נכשלה').slice(0, 300)); }
      if (warned) throw new ReportError(warned.slice(0, 300));
    };
    try {
      const rows = Object.entries((await sub.getRows(1))?.ACCOUNTBANK ?? {});
      const same = rows.find(([, x]) => String(x.PAYACCOUNT ?? '') === b.account && (!b.bank || String(x.BANKCODE ?? '') === b.bank));
      if (same) {
        if (!b.iban || String(same[1].IBAN ?? '').replace(/\s+/g, '') === b.iban) return { added: false, updated: false };
        await sub.setActiveRow(Number(same[0]));
        await setField(sub, 'IBAN', b.iban);
        await save();
        return { added: false, updated: true };
      }
      await sub.newRow();
      await setField(sub, 'BANKCODE', b.bank);
      await setField(sub, 'BRANCH', b.branch);
      await setField(sub, 'PAYACCOUNT', b.account);
      await setField(sub, 'IBAN', b.iban);
      if (!rows.length) await setField(sub, 'DEFAULTFLAG', 'Y');
      await save();
      return { added: true, updated: false };
    } catch (e) {
      await sub.undo?.().catch(() => {});
      throw e instanceof ReportError ? e : new ReportError(String(e?.message ?? msgs.at(-1) ?? e).slice(0, 300));
    } finally {
      await sub.endCurrentForm?.().catch(() => {});
    }
  } finally {
    await form.endCurrentForm?.().catch(() => {});
  }
}

/**
 * שומר חשבון בנק בכרטיס הספק: ‎b = { bank, branch, account, iban }‎ (ספרות; IBAN — אותיות וספרות). ‎{ added, updated }‎.
 */
function saveSupplierBank(company, supname, b = {}) {
  const clean = { bank: digits(b.bank), branch: digits(b.branch), account: digits(b.account), iban: String(b.iban ?? '').replace(/\s+/g, '').toUpperCase() };
  if (!clean.account) return Promise.reject(new ReportError('חסר מספר חשבון'));
  if (!Priority.allowed().includes(company)) return Promise.reject(new ReportError(`החברה ${company} אינה פתוחה לכתיבה`));
  if (!available()) return Promise.reject(new ReportError('ה-Web SDK של פריוריטי אינו זמין'));
  return serial(() => withTimeout(saveSupplierBankNow(company, String(supname), clean), TIMEOUT_MS, 'FNCSUP').catch((e) => { session = null; throw errorOf(e); }));
}
const digits = (v) => String(v ?? '').replace(/\D/g, '');

/*
 * 🏢 פרטי החברה (‎COMPDATA‎ — "פרטי חברה"; סגור ל-REST) — השם המלא, הח.פ., הכתובת והטלפון, לתחתית "הוראת העברה" (16.12.26:
 * "תקרא את השם המלא מפריוריטי"). נבדק ב-a160226: ‎COMPDES‎ "אשל הירדן יזום ובנין בע"מ", ‎WTAXNUM‎ 512061185 (הח.פ.; ‎VATNUM‎ —
 * מספר העוסק המורשה, אחר), ‎ADDRESS‎ "רחוב התעשייה 51", ‎STATE‎ "נשר", ‎PHONE‎. קריאה בלבד.
 */
async function companyDataNow(company) {
  await ensureLogin(company);
  const form = await loadSdk().formStart('COMPDATA', () => {}, () => {}, company, 1);
  try {
    const r = (await form.getRows(1))?.COMPDATA?.[1];
    if (!r) return null;
    const s = (v) => String(v ?? '').trim();
    return { name: s(r.COMPDES), vat: s(r.WTAXNUM) || s(r.VATNUM), address: s(r.ADDRESS), city: s(r.STATE), zip: s(r.ZIP), phone: s(r.PHONE), email: s(r.EMAIL) };
  } finally {
    await form.endCurrentForm?.().catch(() => {});
  }
}

/** ‎{ name, vat, address, city, zip, phone, email }‎ של החברה, או ‎null‎ */
function companyData(company) {
  if (!available()) return Promise.reject(new ReportError('ה-Web SDK של פריוריטי אינו זמין'));
  return serial(() => withTimeout(companyDataNow(company), TIMEOUT_MS, 'COMPDATA').catch((e) => { session = null; throw errorOf(e); }));
}

// ---------------------------------------------------------------------------
// פענוח — טבלת הדוח (‎HTML‎) לשורות
// ---------------------------------------------------------------------------

const decode = (s) => String(s ?? '').replace(/<[^>]+>/g, '').replace(/&nbsp;|&#160;/gi, ' ').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&amp;/g, '&').replace(/ /g, ' ').trim();
const cellsOf = (tr) => [...tr.matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map((m) => decode(m[1]));

/**
 * הטבלה של הדוח: שורת הכותרת היא הראשונה שמכילה את כל ‎expect‎ (כותרות עמודות). אחריה — כל שורה באותו מספר תאים היא
 * רשומה (‎{ [כותרת]: ערך }‎), ושורה של תא אחד היא כותרת קבוצה (למשל "מס' ספק: 601211, ספק: …") — האחרונה ב-‎_group‎,
 * וכולן לפי הקידומת שלהן (עד ה-‎:‎ הראשון) ב-‎_groups‎ — כשיש כמה רמות ("מספר תשלום: BT…" ומתחתיה "חשבון ספק: …").
 */
function table(html, expect = []) {
  const trs = [...String(html ?? '').matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((m) => cellsOf(m[1]));
  const h = trs.findIndex((c) => expect.every((e) => c.includes(e)));
  if (h < 0) return { header: null, rows: [] };
  const header = trs[h];
  const rows = [];
  let group = '';
  const groups = {};
  for (const c of trs.slice(h + 1)) {
    const filled = c.filter(Boolean);
    if (filled.length === 1 && c.length !== header.length) {
      group = filled[0];
      groups[group.split(':')[0].trim()] = group;
      continue;
    }
    if (c.length !== header.length) continue;
    rows.push({ ...Object.fromEntries(header.map((k, i) => [k, c[i]])), _group: group, _groups: { ...groups } });
  }
  return { header, rows };
}

/** ‎'3,848.30'‎ ← 3848.3 */
const number = (s) => { const n = Number(String(s ?? '').replace(/[,\s₪]/g, '')); return Number.isFinite(n) ? n : 0; };
/** ‎'26/10/26'‎ / ‎'26/10/2026'‎ ← ‎'2026-10-26'‎ */
function isoDate(s) {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/.exec(String(s ?? '').trim());
  if (!m) return '';
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
}

module.exports = { REPORTS, ACTIONS, available, run, activate, bankChecks, bankLines, checkOfLine, supplierCard, saveSupplierBank, companyData, table, number, isoDate, ReportError, _setSdk: (s) => { sdk = s; session = null; }, _fromDataUri: fromDataUri };
