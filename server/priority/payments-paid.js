'use strict';
/**
 * 💰 תשלומים, שלב 2 — "שולם": לכל מסמך שהועבר לתשלום (קבלת סחורה, חשבון חלקי, חשבון עסקה), האם שולם, מתי ובאיזו העברה.
 *
 * האפיונים: "אפיון — רשימת תשלומים ל-15.md" (החלטות לשלב 2) ו"אפיון — מעקב אישורים ותשלומים.md" (סעיף 5). הוחלט 24.11.26:
 *   • השרשרת: מסמך ← GI (חשבונית ספק מרכזת) ← תשלום. GI **לא** נכנס ללוח כשורה — רק החוליה שדרכה עוקבים.
 *   • אין תשלום חלקי. העברה אחת יכולה לסגור כמה חשבוניות — כל אחת מהן "שולם".
 *
 * המקור: כרטיס הספק (‎Priority.payLedger‎ — קריאה אחת לחברה). חשבונית = שורת זכות; תשלום = שורת חובה (העברה, פקודה…).
 *   1. **התאמה בכרטיס** — אותו ‎FRECONNUM‎ (חיובי) לחשבונית ולתשלום: שולם (‎how = recon‎).
 *   2. **בלי התאמה — לפי סכום:** תשלום לאותו ספק באותו סכום, או בסכום של כמה חשבוניות שלו (עד 4) (‎how = amount‎).
 *      תשלום יכול להקדים את החשבונית (חשבון חלקי משולם, ואחר כך מגיעה החשבונית) — עד 60 יום.
 *   3. מסמך שעוד ברשימה (לא הפך לחשבונית) ויש תשלום באותו סכום — **"נראה ששולם"** (‎how = guess‎): מסומן, לא יוצא מהרשימה,
 *      כדי שזיהוי שגוי לא יסתיר חוב.
 *
 * מסמך יוצא מהרשימה של פריוריטי ← "בחשבונית" ← "שולם" כשכל החשבוניות שלו שולמו. קריאה בלבד.
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;
const Settings = require('./priority-settings');
const FromReports = require('./payments-reports');

const ORG = 1;
const TOL = 0.05;
const LOOKBACK_DAYS = 400;
const EARLY_DAYS = 60;
const MAX_SUBSET = 4;
const SUBSET_POOL = 12;
// 💰 כרטיס ספק שנבדק ולא השתנה בו כלום — לא נקרא שוב (02.12.26: ‎ACCFNCITEMS‎ ~4,000 שורות ביום, אותם ספקים כל יום)
const LEDGER_KEY = 'payment_ledger_skip';     // ‎{ 'חברה:ספק': { key, at } }‎
const LEDGER_RECHECK_DAYS = 7;

const near = (a, b) => Math.abs(a - b) <= TOL;
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const maxDate = (xs) => xs.reduce((m, x) => (x > m ? x : m), '');
const uniq = (xs) => [...new Set(xs.filter(Boolean))];

/** כמה חשבוניות (עד ‎MAX_SUBSET‎) שסכומן ‎amount‎ — הראשונות בתאריך קודם. ‎null‎ — אין */
function subsetFor(cands, amount) {
  const pool = cands.slice(0, SUBSET_POOL);
  const pick = [];
  const walk = (start, sum) => {
    if (pick.length >= 2 && near(sum, amount)) return true;
    if (pick.length === MAX_SUBSET || sum > amount + TOL) return false;
    for (let i = start; i < pool.length; i++) {
      pick.push(pool[i]);
      if (walk(i + 1, sum + pool[i].credit)) return true;
      pick.pop();
    }
    return false;
  };
  return walk(0, 0) ? [...pick] : null;
}

/** כמה תשלומים (עד 3) שסכומם ‎amount‎ — למשל המחאה + זיכוי (חשבונית פחות חשבונית זיכוי) */
function debitsFor(debits, amount) {
  const pool = debits.slice(0, SUBSET_POOL);
  for (let i = 0; i < pool.length; i++) {
    for (let j = i + 1; j < pool.length; j++) {
      if (near(pool[i].debit + pool[j].debit, amount)) return [pool[i], pool[j]];
      for (let k = j + 1; k < pool.length; k++) if (near(pool[i].debit + pool[j].debit + pool[k].debit, amount)) return [pool[i], pool[j], pool[k]];
    }
  }
  return null;
}

/**
 * התאמת חשבוניות לתשלומים בכרטיסי הספקים (טהור). ‎lines‎ — מ-‎Priority.payLedger‎; ‎today‎ — תשלום בתאריך עתידי
 * (המחאה דחויה) עוד לא שולם. שורת חובה שלילית מבטלת תשלום באותו סכום (המחאה שבוטלה).
 * מחזיר ‎{ paid: Map(מספר חשבונית → { date, ref, how }), left: [תשלומים שלא נקשרו לשום חשבונית] }‎.
 */
function matchLedger(lines, { today = '9999-12-31' } = {}) {
  const bySup = new Map();
  for (const l of lines) { if (!bySup.has(l.supplier)) bySup.set(l.supplier, []); bySup.get(l.supplier).push(l); }
  const paid = new Map();
  const left = [];
  for (const ls of bySup.values()) {
    const credits = ls.filter((l) => l.credit > 0 && l.ivnum);
    // תשלומים: בלי מה שבוטל (שורה שלילית באותו סכום), ובלי המחאות דחויות שעוד לא נפרעו
    const debits = ls.filter((l) => l.debit > 0);
    for (const neg of ls.filter((l) => l.debit < 0)) {
      const i = debits.findIndex((d) => near(d.debit, -neg.debit));
      if (i >= 0) debits.splice(i, 1);
    }
    for (let i = debits.length - 1; i >= 0; i--) if (debits[i].date > today) debits.splice(i, 1);
    const used = new Set();
    // 1. התאמה בכרטיס
    for (const c of credits.filter((x) => x.recon > 0)) {
      const ds = debits.filter((d) => d.recon === c.recon);
      if (!ds.length) continue;
      for (const d of ds) used.add(d);
      paid.set(c.ivnum, { date: maxDate(ds.map((d) => d.date)), ref: uniq(ds.map((d) => d.ref)).join(', '), how: 'recon' });
    }
    // 2. לפי סכום — מה שלא הותאם
    // מספר התאמה בלי תשלום מותאם (למשל התאמה לשורה אחרת) — כאילו לא הותאם: ממשיך להתאמה לפי סכום
    const open = credits.filter((c) => !paid.has(c.ivnum)).sort((a, b) => a.date.localeCompare(b.date));
    const taken = new Set();
    for (const d of debits.filter((x) => !used.has(x) && !credits.some((c) => c.recon > 0 && c.recon === x.recon)).sort((a, b) => a.date.localeCompare(b.date))) {
      const cands = open.filter((c) => !taken.has(c) && c.date <= addDays(d.date, EARLY_DAYS));
      const one = cands.find((c) => near(c.credit, d.debit));
      const hit = one ? [one] : subsetFor(cands, d.debit);
      if (!hit) continue;
      used.add(d);
      for (const c of hit) { taken.add(c); paid.set(c.ivnum, { date: d.date, ref: d.ref, how: 'amount' }); }
    }
    // 3. חשבונית שנסגרה בכמה תשלומים יחד (המחאה + זיכוי)
    for (const c of open.filter((x) => !taken.has(x))) {
      const ds = debitsFor(debits.filter((d) => !used.has(d) && c.date <= addDays(d.date, EARLY_DAYS)).sort((a, b) => a.date.localeCompare(b.date)), c.credit);
      if (!ds) continue;
      for (const d of ds) used.add(d);
      taken.add(c);
      paid.set(c.ivnum, { date: maxDate(ds.map((d) => d.date)), ref: uniq(ds.map((d) => d.ref)).join(', '), how: 'amount' });
    }
    for (const d of debits) if (!used.has(d)) left.push(d);
  }
  return { paid, left };
}

const parse = (s, fb) => { try { return JSON.parse(s); } catch { return fb; } };

/**
 * "שולם" מהדוחות (טהור; שלב 1 בתוכנית המאוחדת, 01.12.26). ‎open‎ — ‎Map‎ החשבוניות הפתוחות (‎SUPNOTRECON‎);
 * ‎transfers‎ — שורות ההעברות (‎QINVOICES2‎); ‎invoices‎ — החשבוניות שבמעקב.
 *   • חשבונית בדוח הפתוחות — לא שולמה.
 *   • יצאה ממנו, ויש לה העברה — **שולם**, בתאריך ובמספר ההעברה (‎how = recon‎).
 *   • יצאה ממנו, ואין לה העברה (המחאה, קיזוז — או שעוד לא נרשמה בספרים) — **לא מסיקים**: הספק נכנס ל-‎ask‎, וההתאמה שלו
 *     נעשית מכרטיס הספק ב-API (‎matchLedger‎), רק לספקים האלה.
 * ‎{ paid, left, ask }‎ — ‎left‎: העברות שלא נקשרו לחשבונית ("נראה ששולם"); ‎ask‎ — הספקים לבדיקה ב-API.
 */
function matchReports({ open, transfers, invoices, supplierOf = () => '' }) {
  const paid = new Map();
  const ask = new Set();
  const byIv = new Map();
  for (const t of transfers) if (t.ivnum) { if (!byIv.has(t.ivnum)) byIv.set(t.ivnum, []); byIv.get(t.ivnum).push(t); }
  for (const iv of uniq(invoices)) {
    if (open.has(iv)) continue;
    const ts = byIv.get(iv);
    if (ts?.length) paid.set(iv, { date: maxDate(ts.map((t) => t.date)), ref: uniq(ts.map((t) => t.ref)).join(', '), how: 'recon' });
    else if (supplierOf(iv)) ask.add(supplierOf(iv));
  }
  const left = transfers.filter((t) => !t.ivnum || !/^[A-Z]{2}\d/.test(t.ivnum)).map((t) => ({ supplier: t.supplier, debit: t.amount, date: t.date, ref: t.ref }));
  return { paid, left, ask: [...ask] };
}

/**
 * אילו כרטיסי ספקים לקרוא מה-API (טהור). ספק נכנס ל-‎ask‎ כשחשבונית שלו יצאה מהחשבוניות הפתוחות בלי העברה בנקאית (המחאה,
 * קיזוז). אם הכרטיס שלו כבר נקרא, והחשבוניות הלא מוכרעות שלו (‎askIvs‎) הן אותן חשבוניות — ההתאמה בכרטיס כבר לא מצאה להן
 * תשלום, וקריאה נוספת תחזיר אותה תשובה. נקרא שוב רק כשנוספה חשבונית כזו, או אחרי ‎LEDGER_RECHECK_DAYS‎ (ליתר ביטחון).
 * ‎skip‎ — רק הרשומות של החברה (‎prefix‎). ‎{ read, next }‎ — ‎next‎: הרשומות החדשות של החברה (מה שנקרא — נרשם; ספק שכבר אינו
 * ב-‎ask‎ — נשכח).
 */
function ledgerPlan({ ask, askIvs, skip, prefix, now }) {
  const keyOf = (sup) => [...(askIvs.get(sup) ?? [])].sort().join(',');
  const read = ask.filter((sup) => {
    const sk = skip[`${prefix}${sup}`];
    return !(sk && sk.key === keyOf(sup) && now - sk.at < LEDGER_RECHECK_DAYS * 86400000);
  });
  const next = {};
  for (const sup of ask) next[`${prefix}${sup}`] = read.includes(sup) ? { key: keyOf(sup), at: now } : skip[`${prefix}${sup}`];
  return { read, next };
}

/** מהדוחות — כשהם זמינים ומופעלים (כמו רשימת התשלומים: ‎paymentsFromReports‎) */
const reportsOn = () => Settings.defaults().paymentsFromReports !== false && FromReports.available();

/**
 * מעדכן את השלב של כל מסמך שעוד לא נסגר. מחזיר את מה שעבר עכשיו ל"שולם" (להודעות).
 * ‎companies‎ — קודי החברות; ‎today‎ — ‎YYYY-MM-DD‎.
 */
/** מה לקרוא מפריוריטי בשביל ‎list‎ (שורות ‎payment_items‎ של חברה): קודי הספקים, ומאיזה תאריך (לא לפני ‎floor‎) */
function scopeOf(list, { today, floor }) {
  const suppliers = uniq(list.map((r) => parse(r.data, {}).supplier?.code)).sort();
  const dates = list.map((r) => String(parse(r.data, {}).date ?? '').slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  const oldest = dates.length ? addDays(dates[0], -EARLY_DAYS) : floor;
  return { suppliers, since: oldest > floor ? (oldest < today ? oldest : today) : floor };
}

async function resolvePaid(companies, { today, pool, now: nowMs = Date.now() }) {
  const rows = D.all(`SELECT * FROM payment_items WHERE org_id = ? AND (stage IN ('open', 'gone', 'invoiced') OR (stage = 'paid' AND paid_at = ''))`, ORG);
  const byCo = new Map();
  for (const r of rows) if (companies.includes(r.company)) { if (!byCo.has(r.company)) byCo.set(r.company, []); byCo.get(r.company).push(r); }
  const floor = addDays(today, -LOOKBACK_DAYS);
  const newlyPaid = [];
  const errors = [];
  await pool([...byCo.entries()].map(([company, list]) => async () => {
    // 💰 רק הספקים של המסמכים האלה, ומהמסמך הישן שבהם (פחות ‎EARLY_DAYS‎ — תשלום שהקדים את החשבונית). ההתאמה
    // ממילא רק בתוך אותו ספק (‎matchLedger‎). היה: כל הכרטיסים, 400 יום אחורה (דוח הטרנזקציות, 30.11.26)
    const { suppliers, since } = scopeOf(list, { today, floor });
    if (!suppliers.length) return;
    let invoices;
    let matched = null;
    // 📄 מהדוחות: "חשבוניות פתוחות" + "העברות בנקאיות". מה-API — רק הקישור מסמך ← חשבונית למסמכים שעוד אין להם חשבונית,
    // ורק כרטיסי הספקים שהדוחות לא הכריעו לגביהם (‎ask‎). הדוח נכשל — הכול מה-API, כמו קודם
    if (reportsOn()) {
      try {
        const open = await FromReports.openInvoices(company);
        const trs = await FromReports.transfers(company);
        const need = scopeOf(list.filter((r) => !parse(r.invoices, []).length), { today, floor });
        invoices = need.suppliers.length ? await Priority.payInvoices(company, need.since, need.suppliers) : [];
        const supOf = new Map(invoices.map((g) => [g.IVNUM, g.SUPNAME]));
        for (const r of list) for (const iv of parse(r.invoices, [])) supOf.set(iv, parse(r.data, {}).supplier?.code ?? '');
        const m = matchReports({ open, transfers: trs, invoices: [...supOf.keys()], supplierOf: (iv) => supOf.get(iv) ?? '' });
        {
          const askIvs = new Map();
          for (const [iv, sup] of supOf) {
            if (!sup || open.has(iv) || m.paid.has(iv)) continue;
            if (!askIvs.has(sup)) askIvs.set(sup, []);
            askIvs.get(sup).push(iv);
          }
          const prefix = `${company}:`;
          const skip = Object.fromEntries(Object.entries(D.getSetting(LEDGER_KEY, {}) ?? {}).filter(([k]) => k.startsWith(prefix)));
          const plan = ledgerPlan({ ask: m.ask, askIvs, skip, prefix, now: nowMs });
          if (plan.read.length) {
            const viaApi = matchLedger(await Priority.payLedger(company, since, plan.read), { today });
            for (const [iv, p] of viaApi.paid) if (!m.paid.has(iv) && !open.has(iv)) m.paid.set(iv, p);
          }
          // הקריאה והכתיבה ברצף אחד (בלי ‎await‎ ביניהן) — חברות רצות במקביל, וכל אחת כותבת רק את שלה
          const others = Object.entries(D.getSetting(LEDGER_KEY, {}) ?? {}).filter(([k]) => !k.startsWith(prefix));
          D.setSetting(LEDGER_KEY, { ...Object.fromEntries(others), ...plan.next });
        }
        matched = m;
      } catch (err) {
        console.error(`[משימון] "שולם" — הדוחות ל-${company} נכשלו, קוראים מה-API:`, err.message);
        matched = null;
      }
    }
    if (!matched) {
      let ledger;
      try {
        [invoices, ledger] = await Promise.all([Priority.payInvoices(company, since, suppliers), Priority.payLedger(company, since, suppliers)]);
      } catch (err) { errors.push({ company, message: err.message }); return; }
      matched = matchLedger(ledger, { today });
    }
    const gisOf = new Map();
    for (const g of invoices) for (const p of g.PIVDOC_SUBFORM ?? []) {
      if (!p.DOCNO) continue;
      if (!gisOf.has(p.DOCNO)) gisOf.set(p.DOCNO, new Set());
      gisOf.get(p.DOCNO).add(g.IVNUM);
    }
    const { paid, left } = matched;
    const spare = [...left];
    const now = D.nowIso();
    for (const r of list) {
      const data = parse(r.data, {});
      const gis = uniq([...(gisOf.get(r.docno) ?? []), ...parse(r.invoices, [])]).sort();
      const pays = gis.map((g) => paid.get(g));
      const allPaid = gis.length && pays.every(Boolean);
      if (r.stage !== 'open' && allPaid) {
        const how = pays.some((p) => p.how === 'amount') ? 'amount' : 'recon';
        D.run(`UPDATE payment_items SET stage = 'paid', invoices = ?, paid_at = ?, payment_ref = ?, paid_how = ?, stage_at = ? WHERE ref = ?`,
          JSON.stringify(gis), maxDate(pays.map((p) => p.date)), uniq(pays.flatMap((p) => p.ref.split(', '))).join(', '), how, now, r.ref);
        if (r.stage !== 'paid') newlyPaid.push(r.ref);
        continue;
      }
      if (gis.length && JSON.stringify(gis) !== JSON.stringify(parse(r.invoices, []).sort())) {
        D.run('UPDATE payment_items SET invoices = ? WHERE ref = ?', JSON.stringify(gis), r.ref);
      }
      if (r.stage === 'gone' && gis.length) D.run("UPDATE payment_items SET stage = 'invoiced', stage_at = ? WHERE ref = ?", now, r.ref);
      // 3. עוד ברשימה, בלי חשבונית — תשלום באותו סכום: "נראה ששולם" (לא יוצא מהרשימה)
      //    גם קבלת סחורה (ישיבה 02.12.26: "ישווה בין סכומי ההעברות לסכומי הקבלות, גם אם לא נפתחה חשבונית") — לפי היתרה שלא בחשבונית.
      //    תשלום שנפתח מהלוח (‎board‎) — ודאי, לא נוגעים
      if (r.stage === 'open' && !gis.length && r.paid_how !== 'board') {
        const amount = Number(r.type === 'receipt' ? data.amount ?? r.amount : data.total ?? r.amount) || 0;
        const i = spare.findIndex((d) => d.supplier === data.supplier?.code && near(d.debit, amount) && d.date >= addDays(data.date || today, -3));
        if (i >= 0) {
          const d = spare.splice(i, 1)[0];
          D.run("UPDATE payment_items SET paid_at = ?, payment_ref = ?, paid_how = 'guess' WHERE ref = ?", d.date, d.ref, r.ref);
        } else if (r.paid_how === 'guess') {
          D.run("UPDATE payment_items SET paid_at = '', payment_ref = '', paid_how = '' WHERE ref = ?", r.ref);
        }
      }
    }
  }));
  return { newlyPaid, errors };
}

module.exports = { LEDGER_KEY, LEDGER_RECHECK_DAYS, ledgerPlan, matchLedger, matchReports, subsetFor, resolvePaid, scopeOf, LOOKBACK_DAYS, EARLY_DAYS };
