'use strict';
/**
 * 💰 תשלומים, שלב 2 — "שולם": לכל מסמך שהועבר לתשלום (קבלת סחורה, חשבון חלקי, חשבון עסקה), האם שולם, מתי ובאיזו העברה.
 *
 * האפיונים: "אפיון — רשימת תשלומים ל-15.md" (החלטות לשלב 2) ו"אפיון — מעקב אישורים ותשלומים.md" (סעיף 5). הוחלט 24.11.26:
 *   • השרשרת: מסמך ← GI (חשבונית ספק מרכזת) ← תשלום. (07.12.26: GI שעוד לא שולם — גם שורה בממתין לתשלום, ‎payments.js‎ ‎dropCovered‎.)
 *   • אין תשלום חלקי. העברה אחת יכולה לסגור כמה חשבוניות — כל אחת מהן "שולם".
 *
 * המקור: כרטיס הספק (‎Priority.payLedger‎ — קריאה אחת לחברה). חשבונית = שורת זכות; תשלום = שורת חובה (העברה, פקודה…).
 *   1. **התאמה בכרטיס** — אותו ‎FRECONNUM‎ (חיובי) לחשבונית ולתשלום: שולם (‎how = recon‎).
 *   2. **בלי התאמה — לפי סכום:** תשלום לאותו ספק באותו סכום, או בסכום של כמה חשבוניות שלו (עד 4) (‎how = amount‎).
 *      תשלום יכול להקדים את החשבונית (חשבון חלקי משולם, ואחר כך מגיעה החשבונית) — עד 60 יום.
 *   3. מסמך שעוד ברשימה (לא הפך לחשבונית) ויש תשלום לאותו ספק באותו סכום — **"שולם"** (‎how = guess‎; ‎guessPaid‎). לא יוצא
 *      מהרשימה של פריוריטי (החשבונית עוד לא הגיעה — זה עניין של הנהלת החשבונות), אבל **מוצג לעובד כשולם, בירוק** (הוחלט 02.12.26):
 *        • סכום — עד חצי שקל לכאן או לכאן, מול הסכום הכולל או הסכום לתשלום (ניכוי במקור);
 *        • **המחאה כמו העברה** — התשלומים מהדוח "תשלומים לספקים — פירוט" (‎SUPPAYMENT2‎, ‎supplier_payments‎) ומ"העברות בנקאיות";
 *        • **ריטיינר** (אותו ספק, אותו סכום, כמה מסמכים וכמה תשלומים) — אחד מול אחד לפי התאריך;
 *        • **לא חד-משמעי** (מספר המסמכים שונה ממספר התשלומים) — השיוך לפי התאריך מוצע, וההנהלת החשבונות מקבלת התראה (‎ambiguous‎).
 *
 *   4. **לפי הוראת ההעברה** (07.12.26; ‎orderPaid‎) — לפני 3, לשורה שהופקה לה הוראת העברה (‎transfer-sign.js‎; התאריך — כשנחתמה,
 *      ועד אז — כשנשלחה לחתימה; הסכום — גם הנטו שבהוראה). שורה בלי הוראה — כמו קודם (3):
 *        • תשלום לאותו ספק באותו סכום **עד 10 ימים אחרי המועד** — **"שולם"** (08.12.26: "זה לא נראה ששולם, זה שולם"): השורה יוצאת
 *          מ"ממתין לתשלום" (‎stage = paid‎, ‎paid_how = manual‎ + ‎order‎ — כמו שיוך ביד, ואפשר "להחזיר לממתין"), ומי שיזם (ומנהל המחלקה)
 *          מקבל "שולם — ההעברה בוצעה";
 *        • אין — **חודש אחורה** (אולי שולם מוקדם) — **הצעה** לבדיקה (לא "שולם" עד שמאשרים);
 *        • אין בחברה עצמה (כל חברה חוץ מאשל) — **באשל** (‎PAYER‎): לפעמים משלמים מחשבון אשל ומתקזזים אחר כך. אותו ספק לפי ח.פ.
 *          (‎priority_suppliers‎), אותו סכום, אותם חלונות ← "שולם מאשל" / הצעה. אשל עצמה — קודם (תשלום של שורה של אשל לא מוצע לאחרת).
 *
 * מסמך יוצא מהרשימה של פריוריטי ← "בחשבונית" ← "שולם" כשכל החשבוניות שלו שולמו. קריאה בלבד.
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;
const Settings = require('./priority-settings');
const FromReports = require('./payments-reports');
const SupplierIndex = require('./supplier-index');

const ORG = 1;
const TOL = 0.05;
const LOOKBACK_DAYS = 400;
const EARLY_DAYS = 60;
const MAX_SUBSET = 4;
const SUBSET_POOL = 12;
// 💰 כרטיס ספק שנבדק ולא השתנה בו כלום — לא נקרא שוב (02.12.26: ‎ACCFNCITEMS‎ ~4,000 שורות ביום, אותם ספקים כל יום)
const LEDGER_KEY = 'payment_ledger_skip';     // ‎{ 'חברה:ספק': { key, at } }‎
const LEDGER_RECHECK_DAYS = 7;
// 💰 חשבוניות הספק — בכל יום רק מה שהוקלד לאחרונה; כל החשבוניות — פעם בשבוע, ולספק חדש ברשימה (03.12.26: ‎PINVOICES‎ +
// ‎PIVDOC‎ ~3,400 שורות ביום — אותן חשבוניות של אותם ספקים, מהמסמך הישן ביותר פחות 60 יום, כל יום)
const INVOICES_KEY = 'payment_invoices_seen'; // ‎{ חברה: { full, last, sups } }‎
const INVOICES_FULL_DAYS = 7;
const INVOICES_BACK_DAYS = 14;                // חשבונית שהוקלדה כטיוטה והפכה לסופית מאוחר יותר — עד שבועיים

const near = (a, b) => Math.abs(a - b) <= TOL;
// "שולם" לפי סכום, למסמך שעוד בלי חשבונית — סובלנות עיגול של ₪2 (היה חצי שקל; 06.12.26: נורה יזמות ₪25,213.85 מול ₪25,212.67)
const GUESS_TOL = 2;
const VAT = 0.18;   // מע"מ מ-1.1.2025 — רק כשאין לחשבון החלקי סכום לפני מע"מ
const nearG = (a, b) => Math.abs(Number(a) - Number(b)) <= GUESS_TOL;
// תשלום עד 3 ימים לפני תאריך המסמך עוד נחשב (תשלום מקדים)
const GUESS_EARLY_DAYS = 3;
// 📅 לפי הוראת ההעברה (07.12.26): עד 10 ימים אחרי — ודאי; חודש אחורה — הצעה
const ORDER_AFTER_DAYS = 10;
const ORDER_BEFORE_DAYS = 30;
// ✅ "שולם" לפי סכום ותאריך (10.12.26): תשלום עד 10 ימים אחרי תאריך המסמך, ואין מאחוריו מסמך פתוח או תשלום לא מותאם של הספק —
//    זה התשלום שלו: יוצא מ"ממתין לתשלום" ל"שולם" ול"סגירת חשבוניות" (‎nearPaid‎)
const NEAR_AFTER_DAYS = 10;
// 🏦 החברה שמשלמת לפעמים בשביל האחרות (ומתקזזת אחר כך) — אשל הירדן יזום ובנין
const PAYER = 'a160226';
/*
 * 🏢 "שולם מחשבון אשל" (09.12.26): אשל משלמת לפעמים לספק בשביל חברה אחרת, ואחר כך מתחשבנים ("להחזיר לאשל"). הוראת תשלום (קבלת
 * סחורה, חשבון חלקי, חשבון עסקה) בחברה אחרת, שאין לה בחברה שלה תשלום (BT / CH) או חשבונית ספק, ובאשל העברה / המחאה לאותו ספק
 * (לפי הח.פ.) באותו סכום — **נסגרת: "שולם"** (‎paid_how = payer‎, ‎paid_info.payer‎), בדיוק כמו תשלום ודאי. התשלום של אשל — **רק
 * אחרי** תאריך המסמך ("איך יכול להיות שהוראת העברה שולמה קודם?"), ועד ‎PAYER_LATE_DAYS‎ אחרי מועד התשלום (ה-15). לא חד-משמעי —
 * לא נסגר; אפשר לשייך ביד ("שיוך לתשלום" מציע גם את התשלומים של אשל).
 */
const PAYER_LATE_DAYS = 10;
/** ❌ "לא זה" (10.12.26): ‎{ [ref]: [payment_ref…] }‎ — תשלום שהכספים דחו לשורה; לא יוצע לה שוב */
const NOT_THIS = 'payments_not_this';
/** ❌ לרשום "לא זה": התשלומים ‎refs‎ לא יוצעו לשורה ‎ref‎ */
function notThis(ref, refs) {
  const map = D.getSetting(NOT_THIS, {}) ?? {};
  map[ref] = [...new Set([...(map[ref] ?? []), ...refs])];
  D.setSetting(NOT_THIS, map);
}
const rejected = (ref, payRef) => ((D.getSetting(NOT_THIS, {}) ?? {})[ref] ?? []).some((x) => String(payRef).split(', ').includes(x));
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
 * 📅 "שולם" לפי הוראת ההעברה (טהור; 07.12.26). ‎items‎ — ‎[{ ref, supplier, amount, beforeVat, due, orderNet }]‎ (‎due‎ — תאריך
 * ההוראה; בלי ‎due‎ — לא כאן); ‎payments‎ — כמו ב-‎guessPaid‎. לאותו ספק, באותו סכום (עד ₪2, הכולל / לתשלום / לפני מע"מ / הנטו בהוראה):
 *   1. תשלום **מהמועד ועד 10 ימים אחריו** — ודאי, הקרוב למועד. קודם לכל המסמכים, כדי שהצעה לא "תתפוס" תשלום ודאי של מסמך אחר;
 *   2. אין — תשלום **עד חודש לפני המועד** — הצעה (‎suggest‎, ‎ambiguous‎): מוצג "לבדיקה", לא "שולם", ובלי הודעה ליוזם.
 * ‎{ paid: Map(ref → { date, ref, kind, check_no, cleared, ambiguous, suggest, options }), rest: [מסמכים שלא נמצא להם] }‎.
 */
function orderPaid({ items, payments }) {
  const paid = new Map();
  const used = new Set();
  const hits = (p, a) => a > 0 && (nearG(p.gross, a) || nearG(p.net, a));
  const fits = (it, p) => p.supplier === it.supplier && (hits(p, Number(it.amount)) || hits(p, Number(it.beforeVat) || 0) || hits(p, Number(it.orderNet) || 0));
  const list = items.filter((it) => /^\d{4}-\d{2}-\d{2}$/.test(String(it.due ?? '')) && Number(it.amount) > 0)
    .sort((a, b) => a.due.localeCompare(b.due) || String(a.ref).localeCompare(String(b.ref)));
  const dist = (p, due) => Math.abs(Date.parse(p.date) - Date.parse(due));
  const take = (it, p, suggest) => {
    used.add(p.ref);
    const exVat = !hits(p, Number(it.amount)) && !hits(p, Number(it.orderNet) || 0);
    paid.set(it.ref, { date: p.date, ref: p.ref, kind: p.kind || '', check_no: p.check_no || '', cleared: p.cleared ?? null, ...(p.cleared_on ? { clearedOn: p.cleared_on } : {}),
      ambiguous: suggest, ...(suggest ? { suggest: true } : { order: true }), options: suggest ? [p.ref] : [], ...(exVat ? { exVat: true } : {}) });
  };
  const pass = (from, to, suggest) => {
    for (const it of list) {
      if (paid.has(it.ref)) continue;
      const lo = addDays(it.due, from);
      const hi = addDays(it.due, to);
      const p = payments.filter((x) => !used.has(x.ref) && x.date >= lo && x.date <= hi && fits(it, x)).sort((a, b) => dist(a, it.due) - dist(b, it.due) || String(a.ref).localeCompare(String(b.ref)))[0];
      if (p) take(it, p, suggest);
    }
  };
  pass(0, ORDER_AFTER_DAYS, false);
  pass(-ORDER_BEFORE_DAYS, -1, true);
  return { paid, rest: items.filter((it) => !paid.has(it.ref)) };
}

/**
 * הוראת ההעברה של השורה (האחרונה שלא בוטלה / נדחתה): ‎{ due, net }‎ — התאריך (נחתמה; עוד לא — נשלחה לחתימה) והנטו להעברה.
 * אין — ‎null‎
 */
function orderOf(r) {
  const o = D.get("SELECT net, created_at, done_at, status FROM transfer_signs WHERE ref = ? AND status IN ('approved', 'pending') ORDER BY id DESC LIMIT 1", r.ref);
  if (!o) return null;
  const due = String((o.status === 'approved' && o.done_at) || o.created_at || '').slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(due) ? { due, net: Number(o.net) || 0 } : null;
}

/**
 * 🏦 שולם מאשל (07.12.26): מסמכים של חברות אחרות שלא נמצא להם תשלום — אותו ספק באשל (לפי ח.פ.; אין — לפי השם), התשלומים של אשל
 * שעוד לא משויכים (לא לחשבונית ספק ולא לשורה של אשל בלוח), ואותם חלונות (‎orderPaid‎). ‎cross‎ — ‎[{ company, row, item }]‎.
 * מחזיר ‎Map(ref → match)‎ (עם ‎via‎).
 */
function payerPaid(cross) {
  const out = new Map();
  if (!cross.length) return out;
  const taken = new Set();
  // תפוס: שורה של אשל, או שורה של חברה אחרת שכבר שולמה מאשל
  for (const ref of payerTaken()) taken.add(ref);
  const sups = D.all('SELECT supname, des, vat FROM priority_suppliers WHERE company = ?', PAYER);
  const byVat = new Map(sups.filter((x) => x.vat).map((x) => [x.vat, x.supname]));
  const byName = new Map(sups.filter((x) => x.des).map((x) => [x.des.trim(), x.supname]));
  const items = [];
  for (const { company, row, item } of cross) {
    const own = D.get('SELECT des, vat FROM priority_suppliers WHERE company = ? AND supname = ?', company, item.supplier);
    const name = String(own?.des || parse(row.data, {}).supplier?.name || '').trim();
    const sup = (own?.vat && byVat.get(own.vat)) || (name && byName.get(name)) || '';
    if (sup) items.push({ ...item, supplier: sup });
  }
  if (!items.length) return out;
  const want = new Set(items.map((x) => x.supplier));
  const payments = D.all('SELECT ref, supname, kind, check_no, gross, net, pay_date, cleared, cleared_on FROM supplier_payments WHERE company = ? AND invoiced = 0', PAYER)
    .filter((p) => !taken.has(p.ref) && want.has(p.supname))
    .map((p) => ({ ref: p.ref, supplier: p.supname, date: p.pay_date, gross: p.gross, net: p.net, kind: p.kind, check_no: p.check_no, cleared: p.cleared, cleared_on: p.cleared_on }));
  for (const [ref, m] of orderPaid({ items, payments }).paid) out.set(ref, { ...m, via: PAYER });
  return out;
}

/**
 * "שולם" לפי סכום — למסמכים שעוד בלי חשבונית (טהור). ‎items‎ — ‎[{ ref, supplier, amount, date }]‎; ‎payments‎ —
 * ‎[{ ref, supplier, date, gross, net, kind, check_no }]‎ (העברות והמחאות שעוד לא נקשרו לחשבונית).
 * לכל ספק — המסמכים בסכום דומה (עד חצי שקל) הם קבוצה, והתשלומים בסכום הזה (הכולל או לתשלום) — המועמדים. אחד מול אחד, לפי
 * התאריך: המסמך המוקדם — התשלום המוקדם (מתאריך המסמך פחות 3 ימים). כמה מסמכים וכמה תשלומים במספר שווה (ריטיינר) — ודאי;
 * מספר שונה (שתי העברות למסמך אחד, או מסמך שני בלי תשלום) — השיוך מוצע ו"לא חד-משמעי".
 * ‎{ paid: Map(ref → { date, ref, kind, check_no, ambiguous, options }), ambiguous: [{ supplier, amount, items, payments, pairs }] }‎.
 */
function guessPaid({ items, payments, early = GUESS_EARLY_DAYS, late = null }) {
  // ‎late‎ — עד כמה ימים אחרי מועד התשלום של המסמך (‎payDay‎, ואם אין — התאריך) התשלום עוד נחשב; ‎null‎ — בלי גבול
  const until = (it) => (late === null ? '9999-12-31' : addDays(String(it.payDay || it.date || '9999-12-31').slice(0, 10), late));
  const paid = new Map();
  const ambiguous = [];
  const used = new Set();
  const bySup = new Map();
  for (const it of items) { if (!bySup.has(it.supplier)) bySup.set(it.supplier, []); bySup.get(it.supplier).push(it); }
  for (const [sup, list] of bySup) {
    const its = [...list].sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.ref).localeCompare(String(b.ref)));
    const pays = payments.filter((p) => p.supplier === sup).sort((a, b) => String(a.date).localeCompare(String(b.date)) || String(a.ref).localeCompare(String(b.ref)));
    const groups = [];
    for (const it of its) {
      if (!(Number(it.amount) > 0)) continue;
      const g = groups.find((x) => nearG(x.amount, it.amount));
      if (g) g.items.push(it); else groups.push({ amount: Number(it.amount), beforeVat: Number(it.beforeVat) || 0, items: [it] });
    }
    for (const g of groups) {
      const from = addDays(String(g.items[0].date || '0000-01-01').slice(0, 10), -early);
      const hits = (p, a) => a > 0 && (nearG(p.gross, a) || nearG(p.net, a));
      const exVat = (p) => !hits(p, g.amount) && hits(p, g.beforeVat);   // שולם בלי מע"מ
      const last = g.items.map(until).sort().pop();
      const cands = pays.filter((p) => !used.has(p.ref) && p.date >= from && p.date <= last && (hits(p, g.amount) || hits(p, g.beforeVat)));
      if (!cands.length) continue;
      const pairs = [];
      for (const it of g.items) {
        const p = cands.find((c) => !used.has(c.ref) && c.date >= addDays(String(it.date || '0000-01-01').slice(0, 10), -early) && c.date <= until(it));
        if (!p) continue;
        used.add(p.ref);
        pairs.push([it.ref, p.ref]);
        paid.set(it.ref, { date: p.date, ref: p.ref, kind: p.kind || '', check_no: p.check_no || '', cleared: p.cleared ?? null, ...(p.cleared_on ? { clearedOn: p.cleared_on } : {}), ambiguous: false, options: [], ...(exVat(p) ? { exVat: true } : {}) });
      }
      if (cands.length !== g.items.length) {
        const options = cands.map((c) => c.ref);
        for (const [ref] of pairs) Object.assign(paid.get(ref), { ambiguous: true, options });
        ambiguous.push({ supplier: sup, amount: g.amount, items: g.items.map((x) => x.ref), payments: options, pairs });
      }
    }
    // 🔗 העברה אחת לכמה מסמכים (06.12.26): תשלום שלא נקשר, שסכומו = סכום של 2–4 מסמכים של הספק שעוד לא שולמו (עד ₪2) —
    //    כולם "שולם" באותו תשלום. יותר מצירוף אחד — לא חד-משמעי (השיוך הראשון מוצע, הנהלת החשבונות מקבלת התראה)
    for (const p of pays) {
      if (used.has(p.ref)) continue;
      const free = its.filter((it) => !paid.has(it.ref) && Number(it.amount) > 0 && p.date >= addDays(String(it.date || '0000-01-01').slice(0, 10), -early) && p.date <= until(it));
      const found = [p.gross, p.net].filter((a, k, xs) => a > 0 && xs.indexOf(a) === k).flatMap((a) => itemsFor(free, a));
      if (!found.length) continue;
      const pick = found[0];
      const sure = found.every((f) => f.map((x) => x.ref).join() === pick.map((x) => x.ref).join());
      used.add(p.ref);
      const group = pick.map((x) => x.ref);
      for (const it of pick) paid.set(it.ref, { date: p.date, ref: p.ref, kind: p.kind || '', check_no: p.check_no || '', cleared: p.cleared ?? null, ...(p.cleared_on ? { clearedOn: p.cleared_on } : {}), ambiguous: !sure, options: sure ? [] : [p.ref], group });
      if (!sure) ambiguous.push({ supplier: sup, amount: Number(p.gross) || 0, items: group, payments: [p.ref], pairs: group.map((r) => [r, p.ref]) });
    }
  }
  return { paid, ambiguous };
}

/**
 * ✅ "שולם" לפי סכום ותאריך (טהור; 10.12.26 — "קבלת סחורה ב-15.10, ו-4 ימים אחר כך שולם — זה התשלום שלו"). מתוך מה ש-‎guessPaid‎ מצא
 * (‎paid‎), שיוך אחד מול אחד (לא "לבדיקה", לא תשלום אחד לכמה מסמכים) הוא ודאי כש:
 *   • התשלום מיום המסמך ועד ‎NEAR_AFTER_DAYS‎ אחריו;
 *   • אין מאחוריו מסמך פתוח של הספק — מסמך מוקדם יותר שלא נמצא לו תשלום (אולי התשלום הזה שלו, של החודש הקודם);
 *   • אין מאחוריו תשלום לא מותאם של הספק — תשלום שלא שויך לאף מסמך, מחודש לפני המסמך ועד התשלום (אולי הוא התשלום של המסמך).
 * ‎items‎ / ‎payments‎ — כמו ב-‎guessPaid‎ (כל המסמכים הפתוחים של החברה, וכל התשלומים שלא נקשרו). מחזיר ‎Set‎ של ‎ref‎.
 */
function nearPaid({ items, payments, paid }) {
  const out = new Set();
  const usedPays = new Set([...paid.values()].flatMap((m) => String(m.ref).split(', ')));
  const day = (it) => String(it.date || '').slice(0, 10);
  for (const it of items) {
    const m = paid.get(it.ref);
    if (!m || m.ambiguous || m.suggest || m.group || m.order || !/^\d{4}-\d{2}-\d{2}$/.test(day(it))) continue;
    if (!(m.date >= day(it) && m.date <= addDays(day(it), NEAR_AFTER_DAYS))) continue;
    const openBehind = items.some((x) => x.ref !== it.ref && x.supplier === it.supplier && Number(x.amount) > 0 && !paid.has(x.ref) && day(x) && day(x) < day(it));
    if (openBehind) continue;
    const from = addDays(day(it), -ORDER_BEFORE_DAYS);
    const payBehind = payments.some((p) => p.supplier === it.supplier && p.ref !== m.ref && !usedPays.has(p.ref) && p.date >= from && p.date <= m.date);
    if (!payBehind) out.add(it.ref);
  }
  return out;
}

/** הצירופים (2–4 מסמכים, עד שניים) שסכומם ‎amount‎ (עד ₪2) — לתשלום אחד על כמה מסמכים */
function itemsFor(items, amount) {
  const pool = items.slice(0, SUBSET_POOL);
  const out = [];
  const pick = [];
  const walk = (start, sum) => {
    if (out.length >= 2) return;
    if (pick.length >= 2 && nearG(sum, amount)) { out.push([...pick]); return; }
    if (pick.length === MAX_SUBSET || sum > amount + GUESS_TOL) return;
    for (let i = start; i < pool.length; i++) { pick.push(pool[i]); walk(i + 1, sum + Number(pool[i].amount)); pick.pop(); }
  };
  walk(0, 0);
  return out;
}

/**
 * 🔒 כל שעה (06.12.26: "בדוח ההעברות — לרענן כל שעה, זה קריאה אחת"): הדוח "העברות בנקאיות" (‎QINVOICES2‎, Web SDK) ← ההעברות
 * שכבר משויכות לחשבונית ספק יוצאות מרשימת השיוך. קריאה בלבד; חברה שנכשלה — לא עוצרת את האחרות. ‎{ [company]: n | error }‎
 */
async function refreshInvoiced(companies) {
  const out = {};
  if (!reportsOn()) return out;
  for (const c of companies) {
    try {
      const refs = (await FromReports.transfers(c)).filter((x) => /^[A-Z]{2}\d/.test(x.ivnum ?? '')).map((x) => x.ref);
      markInvoiced(c, refs);
      out[c] = uniq(refs).length;
    } catch (err) { out[c] = { error: err.message }; console.error(`[משימון] העברות ← חשבוניות — ${c}:`, err.message); }
  }
  return out;
}

/** 🔒 התשלומים האלה משויכים לחשבונית ספק — ‎invoiced = 1‎ (לא חוזר ל-0) */
function markInvoiced(company, refs) {
  const list = uniq(refs);
  if (list.length) D.run('UPDATE supplier_payments SET invoiced = 1 WHERE company = ? AND ref IN (SELECT value FROM json_each(?))', company, JSON.stringify(list));
}

/** הקוד של התשלום לפי הקידומת: ‎BT‎ — העברה, ‎CH‎ — המחאה */
const kindOf = (ref) => (/^CH/i.test(ref) ? 'CH' : /^BT/i.test(ref) ? 'BT' : '');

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

/**
 * איך לקרוא את חשבוניות הספק של חברה (טהור). ‎seen‎ — מה נקרא קודם (‎{ full, last, sups }‎). ‎{ full: [ספקים], recent: [ספקים],
 * typedSince, next }‎: ‎full‎ — כל החשבוניות (פעם בשבוע, או ספק שעוד לא נקרא); ‎recent‎ — רק מה שהוקלד מאז ‎typedSince‎.
 */
function invoicesPlan({ suppliers, seen, today }) {
  const fullDue = !seen?.full || addDays(seen.full, INVOICES_FULL_DAYS) <= today;
  if (fullDue) return { full: suppliers, recent: [], typedSince: null, next: { full: today, last: today, sups: [...suppliers] } };
  const known = new Set(seen.sups ?? []);
  const full = suppliers.filter((s) => !known.has(s));
  const recent = suppliers.filter((s) => known.has(s));
  const typedSince = addDays(seen.last ?? seen.full, -INVOICES_BACK_DAYS);
  return { full, recent, typedSince, next: { full: seen.full, last: today, sups: [...suppliers] } };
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
  const ambiguous = [];
  const cross = [];
  const rest = [];   // 🏢 בלי תשלום בחברה עצמה — לבדיקה באשל ("שולם מחשבון אשל", ‎otherPayer‎)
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
        // 🔒 העברה שמשויכת בדוח לחשבונית ספק — "משויך לחשבונית" (סטטוס סופי; לא מוצע לשיוך ביד, 06.12.26)
        markInvoiced(company, trs.filter((x) => /^[A-Z]{2}\d/.test(x.ivnum ?? '')).map((x) => x.ref));
        const need = scopeOf(list.filter((r) => !parse(r.invoices, []).length), { today, floor });
        invoices = [];
        if (need.suppliers.length) {
          const plan = invoicesPlan({ suppliers: need.suppliers, seen: (D.getSetting(INVOICES_KEY, {}) ?? {})[company], today });
          if (plan.full.length) invoices.push(...await Priority.payInvoices(company, need.since, plan.full));
          if (plan.recent.length) invoices.push(...await Priority.payInvoices(company, need.since, plan.recent, { typedSince: plan.typedSince }));
          D.setSetting(INVOICES_KEY, { ...(D.getSetting(INVOICES_KEY, {}) ?? {}), [company]: plan.next });
        }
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
    // ההתאמה בכרטיס / בדוחות — התשלומים שסגרו חשבונית ספק (גם המחאות)
    markInvoiced(company, [...paid.values()].flatMap((p) => String(p.ref).split(', ')));
    const spare = [...left];
    const open3 = [];
    const now = D.nowIso();
    for (const r of list) {
      const data = parse(r.data, {});
      const gis = uniq([...(gisOf.get(r.docno) ?? []), ...parse(r.invoices, [])]).sort();
      const pays = gis.map((g) => paid.get(g));
      const allPaid = gis.length && pays.every(Boolean);
      // חשבון חלקי (10.12.26) — עוד ברשימה של פריוריטי גם כשהוא בחשבונית ("סופית" / "שולם"): החשבונית שולמה — "שולם"; עוד לא — "בחשבונית"
      if ((r.stage !== 'open' || r.type === 'partial') && allPaid) {
        const how = pays.some((p) => p.how === 'amount') ? 'amount' : 'recon';
        D.run(`UPDATE payment_items SET stage = 'paid', invoices = ?, paid_at = ?, payment_ref = ?, paid_how = ?, stage_at = ? WHERE ref = ?`,
          JSON.stringify(gis), maxDate(pays.map((p) => p.date)), uniq(pays.flatMap((p) => p.ref.split(', '))).join(', '), how, now, r.ref);
        if (r.stage !== 'paid') newlyPaid.push(r.ref);
        continue;
      }
      if (gis.length && JSON.stringify(gis) !== JSON.stringify(parse(r.invoices, []).sort())) {
        D.run('UPDATE payment_items SET invoices = ? WHERE ref = ?', JSON.stringify(gis), r.ref);
      }
      if ((r.stage === 'gone' || (r.stage === 'open' && r.type === 'partial')) && gis.length) D.run("UPDATE payment_items SET stage = 'invoiced', stage_at = ? WHERE ref = ?", now, r.ref);
      // 3. עוד ברשימה, בלי חשבונית — תשלום באותו סכום: "נראה ששולם" (לא יוצא מהרשימה)
      //    גם קבלת סחורה (ישיבה 02.12.26: "ישווה בין סכומי ההעברות לסכומי הקבלות, גם אם לא נפתחה חשבונית") — לפי היתרה שלא בחשבונית.
      //    תשלום שנפתח מהלוח (‎board‎) — ודאי, לא נוגעים
      if (r.stage === 'open' && !gis.length && r.paid_how !== 'board' && r.paid_how !== 'manual') {
        const amount = Number(r.type === 'receipt' ? data.amount ?? r.amount : data.total ?? r.amount) || 0;
        // חשבון חלקי משולם לא פעם בלי מע"מ (עד חשבונית המס) — גם הסכום שלפני המע"מ (דוחובני, 03.12.26). שורה ישנה בלי השדה — לפי 18%
        const beforeVat = r.type === 'partial' && amount > 0 ? Number(data.beforeVat) || Math.round((amount / (1 + VAT)) * 100) / 100 : 0;
        const order = orderOf(r);
        open3.push({ row: r, item: { ref: r.ref, supplier: data.supplier?.code ?? '', amount, beforeVat, date: String(data.date || today).slice(0, 10), payDay: String(r.pay_day || data.payDay || '').slice(0, 10), ...(order ? { due: order.due, orderNet: order.net } : {}) } });
      }
    }
    // 3. "שולם" לפי סכום (‎guessPaid‎): התשלומים שלא נקשרו לחשבונית — מהדוח "תשלומים לספקים" (העברות והמחאות) ומההעברות /
    //    הכרטיס. בלי תשלום שכבר סגר חשבונית אחרת (שלב 1–2, או שורה ששולמה)
    const taken = new Set([...paid.values()].flatMap((p) => String(p.ref).split(', ')));
    for (const x of D.all("SELECT payment_ref FROM payment_items WHERE org_id = ? AND company = ? AND payment_ref <> '' AND paid_how <> 'guess'", ORG, company)) {
      for (const ref of x.payment_ref.split(', ')) taken.add(ref);
    }
    const sups = new Set(open3.map((x) => x.item.supplier));
    const byRef = new Map();
    for (const d of spare) if (!taken.has(d.ref) && sups.has(d.supplier)) byRef.set(d.ref, { ref: d.ref, supplier: d.supplier, date: d.date, gross: d.debit, net: d.debit, kind: kindOf(d.ref), check_no: '' });
    // 🔒 תשלום שכבר משויך לחשבונית ספק (‎invoiced‎) — שילם חשבונית אחרת, לא מסמך שעוד בלי חשבונית (06.12.26: התשלומים מתחילת 2026 —
    //    בלי זה העברה ישנה של חשבונית שנסגרה הייתה "נתפסת" לקבלה באותו סכום)
    for (const p of D.all('SELECT ref, supname, kind, check_no, gross, net, pay_date, cleared, cleared_on FROM supplier_payments WHERE company = ? AND invoiced = 0', company)) {
      if (taken.has(p.ref) || !sups.has(p.supname)) continue;
      byRef.set(p.ref, { ref: p.ref, supplier: p.supname, date: p.pay_date, gross: p.gross, net: p.net, kind: p.kind, check_no: p.check_no, cleared: p.cleared, cleared_on: p.cleared_on });
    }
    // 📅 קודם לפי הוראת ההעברה (עד 10 ימים אחרי — ודאי; חודש אחורה — הצעה), אחר כך לפי סכום (‎guessPaid‎) — מה שנשאר
    const all = [...byRef.values()];
    const o = orderPaid({ items: open3.map((x) => x.item), payments: all });
    const usedO = new Set([...o.paid.values()].map((x) => x.ref));
    const g = guessPaid({ items: o.rest, payments: all.filter((x) => !usedO.has(x.ref)) });
    for (const [ref, m] of o.paid) g.paid.set(ref, m);
    // ✅ לפי סכום ותאריך — ודאי (‎nearPaid‎); שורה שהוחזרה ביד לממתין מאותו תשלום (‎undone‎) — נשארת "נראה ששולם"
    const undone = new Map(open3.map(({ row: r }) => [r.ref, parse(r.paid_info, {})?.undone ?? []]));
    for (const ref of nearPaid({ items: open3.map((x) => x.item), payments: all, paid: g.paid })) {
      const m = g.paid.get(ref);
      if (!undone.get(ref).includes(m.ref)) m.near = true;
    }
    for (const { row: r, item } of open3) {
      const p = g.paid.get(r.ref);
      if (p) writeGuess(r, p, newlyPaid);
      else {
        if (r.paid_how === 'guess') D.run("UPDATE payment_items SET paid_at = '', payment_ref = '', paid_how = '', paid_info = '{}' WHERE ref = ?", r.ref);
        // 🏦 לא נמצא בחברה עצמה — אולי שולם מאשל (אחרי כל החברות — כדי שהשורות של אשל יהיו קודמות)
        if (company !== PAYER && item.due) cross.push({ company, row: r, item });
      }
    }
    for (const a of g.ambiguous) ambiguous.push({ company, ...a });
    // 🏢 מה שלא נמצא לו תשלום בחברה עצמה — אולי אשל שילמה: "שולם מחשבון אשל" (אחרי כל החברות, ואחרי "לפי הוראת ההעברה" מאשל)
    if (company !== PAYER) for (const x of open3) if (!g.paid.has(x.row.ref)) rest.push({ company, item: x.item });
  }));
  const viaPayer = payerPaid(cross);
  for (const { row: r } of cross) { const p = viaPayer.get(r.ref); if (p) writeGuess(r, p, newlyPaid); }
  const restBy = new Map();
  for (const { company, item } of rest) {
    if (viaPayer.has(item.ref)) continue;
    if (!restBy.has(company)) restBy.set(company, []);
    restBy.get(company).push(item);
  }
  for (const [company, items] of restBy) newlyPaid.push(...otherPayer(company, items));
  return { newlyPaid, errors, ambiguous };
}

/** תשלומים של אשל שכבר נתפסו: לשורה של אשל בלוח, או לשורה של חברה אחרת ("שולם מחשבון אשל", אוטומטי או ביד) */
function payerTaken() {
  const taken = new Set();
  for (const x of D.all("SELECT payment_ref FROM payment_items WHERE org_id = ? AND payment_ref <> '' AND (company = ? OR paid_how = 'payer' OR paid_info LIKE ? OR paid_info LIKE ?)", ORG, PAYER, `%"payer":"${PAYER}"%`, `%"via":"${PAYER}"%`)) {
    for (const ref of x.payment_ref.split(', ')) taken.add(ref);
  }
  return taken;
}

/** התשלומים של אשל לספק של ‎company‎ (לפי הח.פ.), שלא משויכים לחשבונית ספק ולא נתפסו — ‎[{ ref, supname, kind, check_no, gross, net, pay_date, cleared, cleared_on }]‎ */
function payerPayments(company, supname, { taken = payerTaken() } = {}) {
  const vat = SupplierIndex.vatOf(company, supname);
  if (!vat || company === PAYER) return [];
  return SupplierIndex.byVat(vat, PAYER).flatMap((s) => D.all('SELECT ref, supname, kind, check_no, gross, net, pay_date, cleared, cleared_on FROM supplier_payments WHERE company = ? AND supname = ? AND invoiced = 0', PAYER, s.supname))
    .filter((p) => !taken.has(p.ref));
}

/**
 * 🏢 "שולם מחשבון אשל" לחברה אחת: ‎items‎ — המסמכים שאין להם תשלום בחברה עצמה. אותם כללים כמו ‎guessPaid‎ (סכום עד ₪2, ריטיינר,
 * כמה מסמכים בתשלום אחד), רק שהתשלום — מתאריך המסמך ועד ‎PAYER_LATE_DAYS‎ אחרי מועד התשלום. חד-משמעי — "שולם" (‎payer‎).
 * מחזיר את השורות שנסגרו (להודעת "שולם").
 */
function otherPayer(company, items) {
  const taken = payerTaken();
  const its = [];
  const bySup = new Map();
  for (const it of items) {
    const vat = SupplierIndex.vatOf(company, it.supplier);
    if (!vat) continue;
    its.push({ ...it, supplier: vat });
    if (!bySup.has(vat)) bySup.set(vat, it.supplier);
  }
  const pays = [...bySup].flatMap(([vat, sup]) => payerPayments(company, sup, { taken }).map((p) => ({ ref: p.ref, supplier: vat, date: p.pay_date, gross: p.gross, net: p.net, kind: p.kind, check_no: p.check_no, cleared: p.cleared, cleared_on: p.cleared_on })));
  if (!its.length || !pays.length) return [];
  const { paid } = guessPaid({ items: its, payments: pays, early: 0, late: PAYER_LATE_DAYS });
  const now = D.nowIso();
  const closed = [];
  for (const [ref, p] of paid) {
    if (rejected(ref, p.ref)) continue;   // ❌ "לא זה"
    if (p.ambiguous) {
      // לא חד-משמעי (10.12.26) — לא נסגר: הצעה להנהלת החשבונות ("שולם" / "לא זה"), כמו ההצעה לפי הוראת ההעברה
      const info = JSON.stringify({ kind: p.kind, check: p.check_no, cleared: p.kind === 'CH' && p.cleared != null ? Boolean(p.cleared) : null, ambiguous: true, suggest: true, options: p.options ?? [], via: PAYER, ...(p.exVat ? { exVat: true } : {}), ...(p.group ? { group: p.group } : {}) });
      D.run("UPDATE payment_items SET paid_how = 'guess', paid_at = ?, payment_ref = ?, paid_info = ? WHERE ref = ? AND stage = 'open' AND paid_how IN ('', 'guess')", p.date, p.ref, info, ref);
      continue;
    }
    const info = JSON.stringify({ kind: p.kind, check: p.check_no, cleared: p.kind === 'CH' && p.cleared != null ? Boolean(p.cleared) : null, ...(p.kind === 'CH' && p.clearedOn ? { clearedOn: p.clearedOn } : {}), payer: PAYER, ...(p.exVat ? { exVat: true } : {}), ...(p.group ? { group: p.group } : {}) });
    D.run("UPDATE payment_items SET stage = 'paid', paid_how = 'payer', paid_at = ?, payment_ref = ?, paid_info = ?, stage_at = ? WHERE ref = ? AND stage = 'open'", p.date, p.ref, info, now, ref);
    closed.push(ref);
  }
  return closed;
}

/**
 * "שולם" ← השורה. לפי הוראת ההעברה (‎order‎) — "שולם" (‎stage = paid‎, ‎manual‎ + ‎order‎); לפי סכום / הצעה — ‎paid_how = guess‎.
 * "שולם" ליוזם — כשהשיוך ודאי וחדש
 */
function writeGuess(r, p, newlyPaid) {
  if (rejected(r.ref, p.ref)) {   // ❌ "לא זה" — כמו שלא נמצא
    if (r.paid_how === 'guess') D.run("UPDATE payment_items SET paid_at = '', payment_ref = '', paid_how = '', paid_info = '{}' WHERE ref = ?", r.ref);
    return;
  }
  const undone = parse(r.paid_info, {})?.undone;
  if (p.order || p.near) {
    const info = JSON.stringify({ kind: p.kind, check: p.check_no, cleared: p.kind === 'CH' && p.cleared != null ? Boolean(p.cleared) : null, ...(p.kind === 'CH' && p.clearedOn ? { clearedOn: p.clearedOn } : {}), ...(p.order ? { order: true } : { near: true }), ...(p.exVat ? { exVat: true } : {}), ...(p.via ? { via: p.via } : {}) });
    D.run("UPDATE payment_items SET stage = 'paid', paid_how = 'manual', paid_at = ?, payment_ref = ?, paid_info = ?, stage_at = ? WHERE ref = ?", p.date, p.ref, info, D.nowIso(), r.ref);
    newlyPaid.push(r.ref);
    return;
  }
  const info = JSON.stringify({ kind: p.kind, check: p.check_no, cleared: p.kind === 'CH' && p.cleared != null ? Boolean(p.cleared) : null, ...(p.kind === 'CH' && p.clearedOn ? { clearedOn: p.clearedOn } : {}), ambiguous: p.ambiguous, options: p.options, ...(p.exVat ? { exVat: true } : {}), ...(p.group ? { group: p.group } : {}), ...(p.suggest ? { suggest: true } : {}), ...(p.via ? { via: p.via } : {}), ...(undone?.length ? { undone } : {}) });
  D.run("UPDATE payment_items SET paid_at = ?, payment_ref = ?, paid_how = 'guess', paid_info = ? WHERE ref = ?", p.date, p.ref, info, r.ref);
  const was = parse(r.paid_info, {}) ?? {};
  if (!p.ambiguous && (r.paid_how !== 'guess' || r.payment_ref !== p.ref || (was.via || '') !== (p.via || '') || was.ambiguous)) newlyPaid.push(r.ref);
}

module.exports = { NOT_THIS, notThis, PAYER_LATE_DAYS, otherPayer, payerPayments, payerTaken, orderPaid, nearPaid, NEAR_AFTER_DAYS, payerPaid, orderOf, PAYER, ORDER_AFTER_DAYS, ORDER_BEFORE_DAYS, refreshInvoiced, INVOICES_KEY, invoicesPlan, LEDGER_KEY, LEDGER_RECHECK_DAYS, ledgerPlan, matchLedger, matchReports, guessPaid, subsetFor, resolvePaid, scopeOf, LOOKBACK_DAYS, EARLY_DAYS, GUESS_TOL };
