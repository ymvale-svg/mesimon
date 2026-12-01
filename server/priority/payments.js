'use strict';
/**
 * 💰 רשימת התשלומים ל-15 — כל מה שמחכה לתשלום, משלושת המסמכים, ברשימה אחת (‎/priority/payments‎).
 *
 * האפיון: "אפיון — רשימת תשלומים ל-15.md" (הוחלט 24.11.26). כל החברות משלמות ב-15 בחודש. שלושה מסמכים מובילים לתשלום:
 *   קבלת סחורה (סופית, ורק השורות שעוד לא בחשבונית) · חשבון חלקי (אושרה) · חשבון עסקה (מאושרת).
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
const Paid = require('./payments-paid');
const Notify = require('./payments-notify');
const FromReports = require('./payments-reports');
const Ports = require('../core').Ports;

const ORG = 1;
const TTL_MS = 30 * 60 * 1000;
const MIN_REFRESH_MS = 30 * 1000;
const PARALLEL = 4;
const RESOLVE_MAX = 40;
const ILS = 'ש"ח';

const TYPES = Object.freeze([
  { key: 'receipt', label: 'קבלת סחורה' },
  { key: 'partial', label: 'חשבון חלקי' },
  { key: 'deal', label: 'חשבון עסקה' }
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
  if (billed.length) {
    const net = open.reduce((s, l) => s + num(l.QPRICE), 0) * (1 - num(r.PERCENT) / 100);
    const vatRate = num(r.DISPRICE) ? num(r.VAT) / num(r.DISPRICE) : 0;
    amount = round2(net * (1 + vatRate));
  }
  const date = isoDay(r.CURDATE);
  const due = Priority.dueDate(r.MED_MXPAYCODE, date);
  return {
    ...base(company, 'receipt', r.DOCNO, r), date, payCode: r.MED_MXPAYCODE ?? '', terms: r.MED_MXPAYCODE ? Priority.payLabel(r.MED_MXPAYCODE) : '',
    due, payDay: payDay(due), amount, total: num(r.TOTPRICE),
    invoices: [...new Set(billed.map((l) => l.IVNUM))], partialInvoiced: billed.length > 0,
    initiator: r.USERLOGIN ?? '', people: logins(r.USERLOGIN, r.OWNERLOGIN)
  };
}

/** חשבון חלקי (PC): נספר מתאריך החשבון (24.11.26) */
function fromPartial(r, company) {
  const date = isoDay(r.CURDATE);
  const due = Priority.dueDate(r.MED_PAYCODE, date);
  return {
    ...base(company, 'partial', r.DOCNO, r), contract: r.ORDNAME ?? '', date, payCode: r.MED_PAYCODE ?? '',
    terms: r.MED_PAYCODE ? Priority.payLabel(r.MED_PAYCODE) : '', due, payDay: payDay(due),
    amount: num(r.TOTPRICE), total: num(r.TOTPRICE), initiator: r.USERLOGIN ?? r.OWNERLOGIN ?? '', people: logins(r.USERLOGIN, r.OWNERLOGIN)
  };
}

/** חשבון עסקה: אין קוד תנאי תשלום ב-API — מועד התשלום של פריוריטי (‎PAYDATE‎) */
function fromDeal(r, company) {
  const due = isoDay(r.PAYDATE);
  return {
    ...base(company, 'deal', r.IVNUM, r), date: isoDay(r.IVDATE), payCode: '', terms: '', due, payDay: payDay(due),
    amount: num(r.TOTPRICE), total: num(r.TOTPRICE), initiator: r.OWNERLOGIN ?? '', people: logins(r.OWNERLOGIN)
  };
}

/*
 * ‎read‎ — הקריאה המלאה מה-API. ‎report‎ / ‎one‎ — מהדוח של פריוריטי, ומה-API רק מסמך שחדש או השתנה (‎payments-reports.js‎,
 * 01.12.26). חשבונות עסקה — רק מה-API (אין עדיין דוח מתאים).
 */
const firstOf = (p) => p.then((list) => list[0] ?? null);
const SOURCES = {
  receipt: { read: (c) => Priority.payReceipts(c), toItem: fromReceipt, report: FromReports.receipts, one: (c, docno) => firstOf(Priority.payReceipts(c, docno)) },
  partial: { read: (c) => Priority.payPartials(c), toItem: fromPartial, report: FromReports.partials, one: (c, docno) => firstOf(Priority.payPartials(c, docno)) },
  deal: { read: (c) => Priority.payDeals(c), toItem: fromDeal }
};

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

/** שומר את מה שנקרא; חוב פתוח שלא חזר (בחברה ובסוג שנקראו בהצלחה) — יצא מהרשימה (‎gone‎) */
function persist(items, read, now = D.nowIso()) {
  const seen = new Set();
  for (const it of items) {
    seen.add(it.ref);
    const row = D.get('SELECT stage FROM payment_items WHERE ref = ?', it.ref);
    const data = JSON.stringify(it);
    const invoices = JSON.stringify(it.invoices ?? []);
    if (!row) {
      D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at)
             VALUES (?,?,?,?,?, 'open', ?,?,?,?,?,?,?,?)`, it.ref, ORG, it.company, it.type, it.docno, it.amount, it.payDay, it.payDay, invoices, data, now, now, now);
    } else {
      D.run(`UPDATE payment_items SET stage = 'open', amount = ?, pay_day = ?, invoices = ?, data = ?, last_seen = ?,
             stage_at = CASE WHEN stage = 'open' THEN stage_at ELSE ? END WHERE ref = ?`, it.amount, it.payDay, invoices, data, now, now, it.ref);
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
  if (type === 'partial') return st.status === 'שולם' ? 'paid' : st.status === 'סופית' ? 'invoiced' : null;
  if (type === 'deal') return st.status === 'סופית' ? 'invoiced' : null;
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
  for (const i of items) {
    i.owners = [...new Set([...(bot.get(`${i.company}:${i.docno}`) ?? []), ...i.people.map((p) => byLogin.get(p.toLowerCase())).filter(Boolean)])];
  }
}

/**
 * שלב 2 — "שולם" (‎payments-paid.js‎): פעם ביום (כרטיסי הספקים — הקריאה הכבדה), ואחריו ההודעות (‎payments-notify.js‎):
 * "שולם" — למי שיזם, למנהל המחלקה ולמי שבהגדרה; "לא שולם ב-15" — רק למי שיזם. תקלה כאן לא עוצרת את הרשימה.
 */
const PAID_EVERY_MS = 24 * 60 * 60 * 1000;
let paidRanAt = 0;
let stage2Running = null;
function stage2(opts) {
  if (!stage2Running) stage2Running = stage2Now(opts).finally(() => { stage2Running = null; });
  return stage2Running;
}
async function stage2Now({ force = false } = {}) {
  try {
    if (force || Date.now() - paidRanAt >= PAID_EVERY_MS) {
      paidRanAt = Date.now();
      const r = await Paid.resolvePaid(realCompanies(), { today: todayIL(), pool });
      if (r.errors.length) console.error('[משימון] תשלומים — "שולם" לא נקרא:', r.errors.map((e) => `${e.company}: ${e.message}`).join('; '));
      if (r.newlyPaid.length) await Notify.paid(r.newlyPaid);
    }
    await Notify.unpaid({ today: todayIL() });
  } catch (err) {
    console.error('[משימון] תשלומים — שלב 2 נכשל:', err.message);
  }
}

async function refreshNow() {
  if (!Priority.isEnabled()) return { at: Date.now(), items: [], errors: [{ company: '', type: '', message: 'החיבור לפריוריטי אינו מוגדר' }] };
  const { items, errors, read } = await collect(realCompanies());
  try {
    await attachOwners(items);
    // שם היוזם — כבר ברענון, כדי שפתיחת המסך לא תפנה לפריוריטי
    const name = await initiatorNames(items);
    for (const i of items) i.initiatorName = name(i);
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
    loading = refreshNow().then((r) => { cache = r; void stage2(); return r; }).finally(() => { loading = null; });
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

const refreshing = () => Boolean(loading);

const _reset = () => { cache = null; loading = null; paidRanAt = 0; };

/**
 * האם לעובד יש משהו שמחכה לתשלום — לקישור "התשלומים שלי" בתפריט. מהיר (בלי פריוריטי): מהזיכרון, ואם אין — מהמסד.
 */
function hasMine(userId) {
  const id = Number(userId);
  if (!id) return false;
  // מנהל מחלקה — גם מה שהעובדים שלו העבירו
  const ids = [id, ...Access.teamOf(id)];
  if (cache) return cache.items.some((i) => i.owners?.some((o) => ids.includes(o)));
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
  const tick = () => { if (Priority.isEnabled() && dueToday()) reload(); };
  timer = setInterval(tick, EVERY_MS);
  timer.unref?.();
  setTimeout(tick, 60 * 1000).unref?.();
}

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
  return (it) => byDoc.get(`${it.company}:${it.docno}`) ?? users.get(String(it.initiator).toLowerCase())
    ?? (/^API\b/i.test(it.initiator) ? 'הבוט' : it.initiator);
}

const clean = (v) => String(v ?? '').trim();
/** הסינון של המסך (גם לייצוא) — כל מה שאינו מועד; המועד — בנפרד, כדי לספור לכל מועד */
function filterItems(items, f = {}) {
  const sup = clean(f.supplier).toLowerCase();
  return items.filter((it) => (!f.type || it.type === f.type)
    && (!f.company || it.company === f.company)
    && (!f.project || it.project.code === f.project)
    && (!sup || it.supplier.name.toLowerCase().includes(sup) || it.supplier.code.toLowerCase() === sup)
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

/** התצוגות: ממתין לתשלום (הרשימה מפריוריטי) · בחשבונית (יצא מהרשימה, עוד לא שולם) · שולם (120 הימים האחרונים) */
const VIEWS = ['pending', 'invoiced', 'paid'];
const PAID_DAYS = 120;
const json = (s, fb) => { try { return JSON.parse(s); } catch { return fb; } };
const stageInfo = (r) => {
  const x = { invoices: json(r.invoices, []), paidAt: r.paid_at || '', paymentRef: r.payment_ref || '', paidHow: r.paid_how || '' };
  // שולם בהעברה · המחאה הופקה (לפירעון) · המחאה נפרעה (הוחלט 25.11.26)
  const st = Paid.payStatus(x, todayIL());
  return { ...x, payKind: st.kind, payLabel: st.label };
};

/** ממתין לתשלום — ועם "נראה ששולם" (תשלום באותו סכום, ‎guess‎), מהמסד */
function withGuess(items) {
  const g = new Map(D.all("SELECT ref, paid_at, payment_ref, paid_how, invoices FROM payment_items WHERE org_id = ? AND stage = 'open' AND paid_how = 'guess'", ORG).map((r) => [r.ref, r]));
  return items.map((it) => (g.has(it.ref) ? { ...it, ...stageInfo(g.get(it.ref)), invoices: it.invoices } : it));
}

/** בחשבונית / שולם — מהמסד (מה שכבר יצא מהרשימה של פריוריטי) */
function fromStage(view, today) {
  const since = new Date(Date.parse(`${today}T00:00:00Z`) - PAID_DAYS * 86400000).toISOString().slice(0, 10);
  const rows = view === 'paid'
    ? D.all("SELECT * FROM payment_items WHERE org_id = ? AND stage = 'paid' AND (paid_at = '' OR paid_at >= ?)", ORG, since)
    : D.all("SELECT * FROM payment_items WHERE org_id = ? AND stage = 'invoiced'", ORG);
  return rows.map((r) => { const d = json(r.data, null); return d && d.ref ? { ...d, ...stageInfo(r) } : null; }).filter(Boolean);
}

/**
 * הדוח. ‎all‎ — הנהלה ומחלקת כספים (כל החברות), או מי שסומן במטריצה (החברות שלו). ‎team‎ — מנהל מחלקה: מה שהוא והעובדים שלו יזמו.
 * ‎mine‎ — כל עובד אחר: מה שהוא יזם. בכולם אפשר "רק מה שיזמתי".
 * ‎f‎: ‎{ bucket, type, company, project, supplier, mine, refresh }‎.
 */
async function report(actor, f = {}) {
  const all = Access.can(actor, 'payments');
  const team = all ? new Set() : Access.teamOf(actor.id);   // מנהל מחלקה — מה שהעובדים שלו יזמו
  const data = await load({ force: Boolean(f.refresh) });
  const mine = mineOf(actor);
  const run = nextRun(f.today);
  const allowedCos = Access.paymentCompanies(actor, realCompanies());   // מחלקת כספים — כל החברות
  const view = VIEWS.includes(f.view) ? f.view : 'pending';
  const base = (v) => (v === 'pending' ? withGuess(data.items) : fromStage(v, f.today ?? todayIL()));
  const visible = (list) => {
    const xs = list.map((it) => ({ ...it, bucket: bucketOf(it.payDay, run), mine: mine.is(it), initiatorName: it.initiatorName || it.initiator }));
    return all ? xs.filter((it) => allowedCos.includes(it.company)) : xs.filter((it) => it.mine || it.owners?.some((o) => team.has(o)));
  };
  // כמה בכל תצוגה — לכפתורים "ממתין לתשלום / בחשבונית / שולם"
  const byView = Object.fromEntries(VIEWS.map((v) => [v, visible(base(v))]));
  const viewCounts = Object.fromEntries(VIEWS.map((v) => [v, filterItems(byView[v], f).length]));
  let items = byView[view];

  const facets = {
    companies: [...new Set(items.map((i) => i.company))],
    projects: [...new Map(items.filter((i) => i.project.code).map((i) => [i.project.code, i.project])).values()].sort((a, b) => a.name.localeCompare(b.name, 'he'))
  };
  const filtered = filterItems(items, f);
  // המועדים: באיחור, כל חודש שיש בו תשלום (ולפחות שלושת הקרובים), חסר תנאי תשלום
  const runs = view !== 'pending' ? [] : [...new Set([0, 1, 2].map((n) => addRuns(run, n)).concat(filtered.map((i) => i.bucket).filter((b) => /^\d{4}-/.test(b))))].sort();
  const keys = view !== 'pending' ? [] : ['late', ...runs, 'none'];
  const byBucket = Object.fromEntries(keys.map((b) => [b, totals(filtered.filter((i) => i.bucket === b)).all]));
  // ‎next‎ — ה-15 הקרוב (ברירת המחדל של המסך)
  const bucket = view !== 'pending' ? '' : f.bucket === 'next' ? run : f.bucket || '';
  const shown = bucket ? filtered.filter((i) => i.bucket === bucket) : filtered;
  if (view === 'paid') shown.sort((a, b) => (b.paidAt || '').localeCompare(a.paidAt || '') || a.docno.localeCompare(b.docno));
  else shown.sort((a, b) => (a.payDay || '9999').localeCompare(b.payDay || '9999') || a.supplier.name.localeCompare(b.supplier.name, 'he') || a.docno.localeCompare(b.docno));
  return {
    scope: all ? 'all' : team.size ? 'team' : 'mine', view, viewCounts, today: f.today ?? todayIL(), run, runs, bucket,
    at: new Date(data.at).toISOString(), refreshing: refreshing(), types: TYPES, facets, byBucket, totals: totals(shown), items: shown,
    errors: all ? data.errors : []
  };
}

// ---------------------------------------------------------------------------
// לפי ספק — 6 חודשים אחורה (הוחלט 25.11.26): כל החשבוניות של הספק — שולמה (במה ומתי) / פתוחה / באיחור — וכל התשלומים שיצאו לו.
// בתוכנית החיסכון בטרנזקציות (01.12.26): שולמה / פתוחה והעברות — **מהדוחות** (‎SUPNOTRECON‎, ‎QINVOICES2‎ — לא נספרים
// במכסה; בזיכרון 30 דקות לחברה). מה-API רק מה שאין בדוחות, ורק לספק הזה: רשימת החשבוניות שלו (‎PINVOICES‎), ואת כרטיס
// הספק — רק כשיש חשבונית שנסגרה בלי העברה (המחאה, פקודה). התוצאה בזיכרון 30 דקות. הדוחות לא זמינים — הכל מה-API, לספק הזה.
// ---------------------------------------------------------------------------

const HISTORY_MONTHS = 6;
const HISTORY_TTL_MS = 30 * 60 * 1000;
const forbidden = (msg) => Object.assign(new Error(msg), { status: 403 });
const reportCache = new Map();    // company → { at, open, transfers }
const historyCache = new Map();   // company:supplier → { at, value }

/** מי רואה "לפי ספק": מי שרואה את כל התשלומים (הנהלה, כספים, מורשה) — בחברות שלו */
function supplierAccess(actor, company) {
  if (!Access.can(actor, 'payments')) throw forbidden('לפי ספק — למחלקת הכספים ולהנהלה');
  if (!Access.paymentCompanies(actor, realCompanies()).includes(company)) throw forbidden('החברה אינה פתוחה לך');
}

async function suppliers(actor, { company, q: text }) {
  supplierAccess(actor, company);
  return (await Priority.paySuppliers(company, text)).map((s) => ({ code: s.SUPNAME, name: s.SUPDES ?? '', active: (s.STATDES ?? 'פעיל') === 'פעיל' }));
}

/** החשבוניות הפתוחות וההעברות של החברה — מהדוחות, 30 דקות בזיכרון. ‎null‎ — הדוחות לא זמינים */
async function companyReports(company) {
  const hit = reportCache.get(company);
  if (hit && Date.now() - hit.at < HISTORY_TTL_MS) return hit;
  if (!(Settings.defaults().paymentsFromReports !== false && FromReports.available())) return null;
  try {
    const v = { at: Date.now(), open: await FromReports.openInvoices(company), transfers: await FromReports.transfers(company) };
    reportCache.set(company, v);
    return v;
  } catch (err) {
    console.error(`[משימון] לפי ספק — הדוחות ל-${company} נכשלו, מה-API:`, err.message);
    return null;
  }
}

async function supplierHistory(actor, { company, supplier, today = todayIL(), months = HISTORY_MONTHS, fresh = false }) {
  supplierAccess(actor, company);
  if (!supplier) throw Object.assign(new Error('לא נבחר ספק'), { status: 400 });
  const ck = `${company}:${supplier}`;
  const hit = historyCache.get(ck);
  if (!fresh && hit && Date.now() - hit.at < HISTORY_TTL_MS) return hit.value;
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() - months);
  const since = d.toISOString().slice(0, 10);
  const early = new Date(d.getTime() - Paid.EARLY_DAYS * 86400000).toISOString().slice(0, 10);   // תשלום שהקדים חשבונית
  const [gis, info, rep] = await Promise.all([
    Priority.payInvoices(company, since, [supplier]),
    Priority.supplierByCode(company, supplier).catch(() => null),
    companyReports(company)
  ]);
  const list = gis.filter((g) => !/^CV/i.test(g.IVNUM ?? ''));   // חשבונית זיכוי — לא חשבונית לתשלום
  const paid = new Map();
  let ledger = null;
  let payments = [];
  if (rep) {
    const mine = rep.transfers.filter((t) => t.supplier === supplier);
    const m = Paid.matchReports({ open: rep.open, transfers: mine, invoices: list.map((g) => g.IVNUM), supplierOf: () => supplier });
    for (const [iv, p] of m.paid) paid.set(iv, p);
    payments = mine.filter((t) => t.date >= since);
    // נסגרה בלי העברה (המחאה, פקודה) — רק אז כרטיס הספק מה-API, רק לספק הזה
    if (m.ask.length) ledger = await Priority.payLedger(company, early, [supplier]);
  } else {
    ledger = await Priority.payLedger(company, early, [supplier]);
  }
  if (ledger) {
    const viaApi = Paid.matchLedger(ledger, { today });
    for (const [iv, p] of viaApi.paid) if (!paid.has(iv) && !rep?.open.has(iv)) paid.set(iv, p);
    const seen = new Set(payments.map((p) => p.ref));
    for (const l of ledger) {
      if (l.debit > 0 && ['transfer', 'cheque'].includes(Paid.kindOf(l)) && l.date >= since && !seen.has(l.ref)) {
        payments.push({ ref: l.ref, date: l.date, amount: l.debit });
        seen.add(l.ref);
      }
    }
  }
  const closes = new Map();
  for (const [iv, p] of paid) for (const r of p.ref.split(', ')) closes.set(r, [...(closes.get(r) ?? []), iv]);
  const invoices = list.map((g) => {
    const p = paid.get(g.IVNUM);
    const st = p ? Paid.payStatus({ paidAt: p.date, paymentRef: p.ref }, today) : { kind: '', label: '' };
    const payDay = isoDay(g.PAYDATE);
    return {
      ivnum: g.IVNUM, date: isoDay(g.IVDATE), amount: num(g.TOTPRICE), payDay, docs: (g.PIVDOC_SUBFORM ?? []).map((x) => x.DOCNO).filter(Boolean),
      paid: Boolean(p), paidAt: p?.date ?? '', paymentRef: p?.ref ?? '', paidHow: p?.how ?? '', payKind: st.kind, payLabel: st.label,
      late: !p && Boolean(payDay) && payDay < today
    };
  }).sort((a, b) => b.date.localeCompare(a.date));
  const pays = payments.map((p) => {
    const st = Paid.payStatus({ paidAt: p.date, paymentRef: p.ref }, today);
    return { ref: p.ref, date: p.date, amount: num(p.amount), payKind: st.kind, payLabel: st.label, invoices: closes.get(p.ref) ?? [] };
  }).sort((a, b) => b.date.localeCompare(a.date));
  const sum = (xs) => round2(xs.reduce((s, x) => s + x.amount, 0));
  const value = {
    company, supplier: { code: supplier, name: info?.SUPDES ?? '' }, since, today, fromReports: Boolean(rep), at: new Date().toISOString(),
    invoices, payments: pays,
    totals: { open: sum(invoices.filter((i) => !i.paid)), openCount: invoices.filter((i) => !i.paid).length, paid: sum(invoices.filter((i) => i.paid)), payments: sum(pays) }
  };
  historyCache.set(ck, { at: Date.now(), value });
  return value;
}

// ---------------------------------------------------------------------------
// ייצוא לאקסל
// ---------------------------------------------------------------------------

const dmy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '');
const typeLabel = (k) => TYPES.find((t) => t.key === k)?.label ?? k;

const HEAD = ['מועד התשלום', 'סוג', 'חברה', 'ספק', 'מספר', 'אסמכתא', 'תאריך', 'תנאי תשלום', 'סכום', 'מטבע', 'פרויקט', 'יוזם', 'הערה', 'תשלום'];
const WIDTHS = [13, 13, 22, 28, 14, 12, 11, 12, 13, 7, 26, 16, 34, 30];
/** עמודת "תשלום": שולם / נראה ששולם / בחשבונית / ממתין */
function payText(i) {
  if (i.paidHow === 'guess') return `נראה ששולם — ${i.payLabel} (לפי סכום)`;
  if (i.paidAt || i.paymentRef) return `${i.payLabel}${i.paidHow === 'amount' ? ' (לפי סכום)' : ''}`;
  if (i.invoices?.length && !i.partialInvoiced) return `בחשבונית ${i.invoices.join(', ')}`;
  return 'ממתין';
}

/**
 * אקסל: גיליון "הכל", ועוד גיליון לכל חברה (הוחלט 24.11.26 — "לפי חברה"). בסוף כל גיליון — סה"כ, ובגיליון "הכל" גם סה"כ לכל חברה.
 */
function toXlsx(r) {
  const company = (c) => Settings.companies().find((x) => x.code === c)?.name ?? c;
  const row = (i) => [dmy(i.payDay) || 'חסר תנאי תשלום', typeLabel(i.type), company(i.company), i.supplier.name || i.supplier.code, i.docno, i.booknum,
    dmy(i.date), i.terms, i.amount.toFixed(2), i.currency, i.project.name, i.initiatorName,
    i.partialInvoiced ? `רק מה שעוד לא בחשבונית (${i.invoices.join(', ')})` : i.contract ? `חוזה ${i.contract}` : '', payText(i)];
  const money = (t) => [t.ils.toFixed(2), ILS, Object.entries(t.other).map(([c, v]) => `+ ${v.toFixed(2)} ${c}`).join(' ')];
  const sheet = (name, items, extra = []) => {
    const t = totals(items);
    const rows = [HEAD, ...items.map(row), [], ['סה"כ', '', '', `${t.all.count} מסמכים`, '', '', '', '', ...money(t.all)]];
    const bold = [rows.length - 1];
    for (const e of extra) { rows.push(e); bold.push(rows.length - 1); }
    return { name, rows, widths: WIDTHS, bold };
  };
  const cos = totals(r.items).companies;
  const perCompany = cos.length > 1 ? cos.map((c) => ['', '', company(c.company), `${c.count} מסמכים`, '', '', '', '', ...money(c)]) : [];
  return Xlsx.buildBook([
    sheet('הכל', r.items, perCompany.length ? [[], ['לפי חברה'], ...perCompany] : []),
    ...(cos.length > 1 ? cos.map((c) => sheet(company(c.company), r.items.filter((i) => i.company === c.company))) : [])
  ]);
}

module.exports = {
  TYPES, STAGES, SOURCES, RESOLVERS,
  payDay, addRuns, nextRun, bucketOf, todayIL,
  dueToday, fromReceipt, fromPartial, fromDeal, collect, persist, resolve, stageFromStatus, load, report, filterItems, totals, toXlsx,
  attachOwners, hasMine, start, reload, stage2, VIEWS, suppliers, supplierHistory,
  _reset
};
