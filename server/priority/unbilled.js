'use strict';
/**
 * 🧾 תשלומים בלי חשבונית ספק — "אפיון — מעקב אישורים ותשלומים.md" סעיף 15 (הוחלט 10.12.26).
 *
 * עד עכשיו "סגירת חשבוניות" ראתה רק תשלום שהתחיל במסמך בלוח (קבלה / חשבון חלקי). כאן — **כל תשלום שיצא ואין עליו חשבונית ספק**:
 *   • **הוראת קבע / חיוב ישיר** — נרשמה בהתאמת הבנק ישר לכרטיס הספק (סוג תנועה "הת"; ‎ST‎). ‎ref‎ — תנועת היומן (‎FNCNUM‎).
 *   • **העברה** (‎BT‎, "העב") ו**המחאה** (‎CH‎, "תשצ") שלא הותאמו לחשבונית.
 * המקור: הדוח "חשבוניות פתוחות" (‎SUPNOTRECON‎, Web SDK — **לא נספר במכסה**) — כל שורה בכרטיס הספק שעוד לא הותאמה. תשלום פתוח =
 * "הפרש" שלילי; חשבונית פתוחה (‎GI…‎) = "הפרש" חיובי — נשמרת גם היא (‎kind = 'GI'‎): כשיש כבר חשבונית באותו סכום — "רק לשייך".
 *
 *   • **בלי ליצור תשלום** (856 — לאה, 09.12.26): רק חשבונית ספק, והתשלום הקיים מסומן בה ("תשלומים לחשבונית").
 *   • "פ" (פקודת יומן ידנית), "יפ" (יתרת פתיחה), כרטיס אשראי — לא כאן (בינתיים).
 *   • פעם ביום, עם התשלומים מהדוח (‎payments.js‎, שלב 2), מתחילת החלון (‎SupplierPayments.windowFrom‎).
 */
const D = require('../core').Db;
const Reports = require('../integrations').PriorityReports;
const Settings = require('./priority-settings');
const SupplierPayments = require('./supplier-payments');

const STATE = 'unbilled_payments_sync';   // { [company]: iso } — מצב פנימי (בקטלוג)
const DAY = 24 * 60 * 60 * 1000;
const KIND = { 'הת': 'ST', 'העב': 'BT', 'תשצ': 'CH' };
const TWIN_DAYS = 45;                     // הוראת קבע + העברה באותו סכום, עד 45 יום זו מזו — "לבדיקה" (אולי שולם פעמיים)
const PREFIX = 'pay';

const round2 = (n) => Math.round(n * 100) / 100;
const daysApart = (a, b) => Math.abs(Date.parse(`${a}T12:00:00Z`) - Date.parse(`${b}T12:00:00Z`)) / DAY;

/** השורה של התשלום במסך: ‎pay:<חברה>:<סוג>:<מספר>:<ספק>‎ */
const refOf = (p) => [PREFIX, p.company, p.kind, p.ref, p.supname].join(':');
const isRef = (ref) => String(ref ?? '').startsWith(`${PREFIX}:`);

/**
 * הדוח ← ‎{ payments, invoices }‎. תשלום: ‎{ kind, ref, supname, supdes, amount, pay_date, details, check_no }‎ (‎amount‎ — מה שעוד לא
 * הותאם); אותו תשלום בכמה שורות (הותאם בחלקו) — שורה אחת. חשבונית: אותו מבנה, ‎kind = 'GI'‎, ‎check_no‎ — מספר החשבונית של הספק.
 */
function parse(html) {
  const pays = new Map();
  const invoices = new Map();
  for (const r of Reports.table(html, ['הפרש', 'סכום התשלום', 'סוג תנועה', 'חשבונית']).rows) {
    const g = r._groups?.['חשבון'] ?? r._group ?? '';
    const supname = /חשבון:\s*([^,\s]+)/.exec(g)?.[1] ?? '';
    if (!supname) continue;
    const supdes = (/תאור חשבון:\s*(.+)$/.exec(g)?.[1] ?? '').trim();
    const left = Reports.number(r['הפרש']);
    const kind = KIND[String(r['סוג תנועה'] ?? '').trim()];
    if (kind && left < 0) {
      const a1 = String(r['אסמכתא 1'] ?? '').trim();
      const ref = kind === 'ST' || !/^(BT|CH)\d/i.test(a1) ? String(r['תנועת היומן'] ?? '').trim() : a1;
      if (!ref) continue;
      const key = `${kind}:${ref}:${supname}`;
      const p = pays.get(key) ?? { kind, ref, supname, supdes, amount: 0, pay_date: Reports.isoDate(r['תאריך ערך']), details: String(r['פרטים'] ?? '').trim(),
        check_no: kind === 'CH' ? String(r['אסמכתא 2'] ?? '').trim() : '' };
      p.amount = round2(p.amount - left);
      pays.set(key, p);
      continue;
    }
    const iv = String(r['חשבונית'] ?? '').trim();
    if (/^GI/i.test(iv) && left > 0) {
      const key = `${iv}:${supname}`;
      const x = invoices.get(key) ?? { kind: 'GI', ref: iv, supname, supdes, amount: 0, pay_date: Reports.isoDate(r['ת. חשבונית']), details: String(r['פרטים'] ?? '').trim(),
        check_no: String(r['אסמכתא 2'] ?? '').trim() };
      x.amount = round2(x.amount + left);
      invoices.set(key, x);
    }
  }
  return { payments: [...pays.values()], invoices: [...invoices.values()] };
}

/** חברה אחת: הדוח ← ‎unbilled_payments‎ (מחליף את כל מה שהיה לחברה). ‎{ company, payments, invoices }‎ */
async function syncCompany(company, now = D.nowIso()) {
  const { html } = await Reports.run(company, 'SUPNOTRECON', { fields: { 'חשבון': '*', 'תאריך חשבונית': '' } });
  const { payments, invoices } = parse(html);
  const from = SupplierPayments.windowFrom(now);
  const keep = [...payments.filter((p) => p.pay_date >= from), ...invoices];
  D.run('DELETE FROM unbilled_payments WHERE company = ?', company);
  for (const p of keep) {
    D.run(`INSERT OR REPLACE INTO unbilled_payments (company, kind, ref, supname, supdes, amount, pay_date, details, check_no, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, company, p.kind, p.ref, p.supname, p.supdes, p.amount, p.pay_date, p.details, p.check_no, now);
  }
  D.setSetting(STATE, { ...(D.getSetting(STATE, {}) ?? {}), [company]: now });
  return { company, payments: keep.length - invoices.length, invoices: invoices.length };
}

/** כל החברות האמיתיות שלא עודכנו ביום האחרון — אחת אחרי השנייה (ה-Web SDK — הרצה אחת בכל פעם) */
async function sync({ force = false, now = D.nowIso() } = {}) {
  if (!Reports.available()) return [];
  const state = D.getSetting(STATE, {}) ?? {};
  const out = [];
  for (const c of Settings.companies().filter((x) => !x.test).map((x) => x.code)) {
    if (!force && state[c] && Date.parse(now) - Date.parse(state[c]) < DAY) continue;
    try { out.push(await syncCompany(c, now)); } catch (err) { out.push({ company: c, error: err.message }); }
  }
  return out;
}

/** תשלום אחד לפי השורה שלו במסך. ‎null‎ — כבר לא פתוח (הותאם, או שהדוח עוד לא רץ) */
function byRef(ref) {
  const [pre, company, kind, num, ...sup] = String(ref ?? '').split(':');
  if (pre !== PREFIX || !company || !kind || kind === 'GI' || !num || !sup.length) return null;
  const p = D.get('SELECT * FROM unbilled_payments WHERE company = ? AND kind = ? AND ref = ? AND supname = ?', company, kind, num, sup.join(':'));
  return p ? { ...p, key: ref } : null;
}

/** חשבוניות ספק פתוחות של הספק באותו סכום (עד ‎TOL‎) — "יש כבר חשבונית, רק לשייך". ‎[{ ivnum, booknum, amount, date }]‎ */
function openInvoicesFor(company, supname, amount) {
  return D.all("SELECT ref, check_no, amount, pay_date FROM unbilled_payments WHERE company = ? AND supname = ? AND kind = 'GI'", company, supname)
    .filter((x) => Math.abs(x.amount - amount) <= SupplierPayments.TOL)
    .map((x) => ({ ivnum: x.ref, booknum: x.check_no, amount: x.amount, date: x.pay_date }));
}

/**
 * "לבדיקה" — הוראת קבע, ועוד העברה / המחאה לאותו ספק באותו סכום עד ‎TWIN_DAYS‎ ממנה (מהדוח הזה או מהתשלומים מהדוח היומי —
 * גם אם כבר הותאמה): אולי שולם פעמיים (מידטק, 11.26). ‎[ref]‎
 */
function twinsOf(p, all) {
  if (p.kind !== 'ST') return [];
  const tol = SupplierPayments.TOL;
  const near = (x) => x.pay_date && p.pay_date && daysApart(x.pay_date, p.pay_date) <= TWIN_DAYS;
  const out = new Set(all.filter((x) => x.kind !== 'ST' && x.kind !== 'GI' && x.supname === p.supname && Math.abs(x.amount - p.amount) <= tol && near(x)).map((x) => x.ref));
  for (const x of D.all('SELECT ref, gross, pay_date FROM supplier_payments WHERE company = ? AND supname = ?', p.company, p.supname)) {
    if (Math.abs(x.gross - p.amount) <= tol && near(x)) out.add(x.ref);
  }
  return [...out];
}

/**
 * השורות למסך "סגירת חשבוניות" (‎invoice-closing.js‎). ‎companies‎ — החברות שמותר לראות (‎null‎ — כולן); ‎skip‎ — מספרי תשלום שכבר
 * מוצגים בשורה של מסמך מהלוח. ‎drafts‎ — ‎{ ref: { ivnum, link } }‎ (טיוטא שכבר נפתחה מהשורה).
 */
function rows(companies = null, { skip = new Set(), drafts = {}, link = () => '' } = {}) {
  const all = D.all('SELECT * FROM unbilled_payments').filter((p) => !companies || companies.includes(p.company));
  return all.filter((p) => p.kind !== 'GI' && !skip.has(p.ref)).map((p) => {
    const ref = refOf(p);
    const d = drafts[ref];
    return {
      ref, company: p.company, type: 'payment', docno: p.ref, unbilled: true,
      supplier: { code: p.supname, name: p.supdes || p.supname }, amount: p.amount, currency: 'ש"ח', project: { code: '', name: '' }, booknum: '', date: p.pay_date,
      paidAt: p.pay_date, paymentRef: p.kind === 'ST' ? '' : p.ref, payKind: p.kind, checkNo: p.check_no, details: p.details, cashname: '',
      existing: openInvoicesFor(p.company, p.supname, p.amount).map((x) => ({ ...x, link: link(p.company, x.ivnum) })),
      twins: twinsOf({ ...p }, all.filter((x) => x.company === p.company)),
      draft: d ? { ivnum: d.ivnum, link: link(p.company, d.ivnum) } : null
    };
  });
}

/** הותאם (נפתחה חשבונית ושויך) — יוצא מהרשימה עד הסנכרון הבא (שבו כבר לא יופיע בדוח) */
function done(ref) {
  const p = byRef(ref);
  if (p) D.run('DELETE FROM unbilled_payments WHERE company = ? AND kind = ? AND ref = ? AND supname = ?', p.company, p.kind, p.ref, p.supname);
}

module.exports = { parse, syncCompany, sync, byRef, rows, refOf, isRef, openInvoicesFor, twinsOf, done, STATE, KIND, TWIN_DAYS };
