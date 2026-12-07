'use strict';
/**
 * 🏦 "מוכנות להעברה" — לוח התשלומים, לשונית לכספים (ישיבה עם הנהלת החשבונות, 06.12.26; "אפיון — רשימת תשלומים ל-15.md").
 *
 * הבעיה: העברה מכספי הליווי (למשל רבץ רכסים) יוצאת רק כשהבנק המלווה מאשר — לא ידוע מתי. העברה שנסגרת בפריוריטי בתאריך היעד
 * נרשמת בכרטסת כאילו שולמה, וזה לא נכון; ופריוריטי בכלל לא סוגרת העברה בתאריך עתידי (נבדק ב-test11: ‎TransMaxDays‎).
 *
 * הפתרון — **להכין עכשיו, לסגור ביום שבו ההעברה יוצאת:**
 *   1. **הכנה** — כפתור "תשלום" בשורה (‎to-payment.js‎) פותח **טיוטת** העברה / המחאה בפריוריטי. טיוטא לא נרשמת בכרטסת.
 *   2. **הרשימה** (‎list‎) — כל הטיוטות שהוכנו מהלוח ועוד לא נסגרו, מכל החברות: ספק, לפני מע"מ, כולל מע"מ, ניכוי במקור, נטו לתשלום,
 *      בנק / סניף / חשבון (מכרטיס הספק), פרטים, מאיזה חשבון. **אקסל** (‎toXlsx‎) — לבנק המלווה / לקובץ ההעברות.
 *      "רענון מפריוריטי" (‎refresh‎) — הסכומים והניכוי מהטיוטא עצמה, וכרטיסי הספקים מחדש.
 *   3. **"הפיכה לפקודה"** (‎close‎) — מסמנים (או "סמן הכל"), ובלחיצה אחת: לכל טיוטא — התאריך של היום (או שנבחר, לא עתידי) ← "סגירת
 *      העברה בנקאית" / "סגירת המחאה" בפריוריטי (‎CLOSEQIV‎ / ‎CLOSEHIV‎) ← המסמכים שלה "שולם", והיוזם מקבל הודעה.
 *      אחת אחרי השנייה; מה שנכשל — נשאר ברשימה עם הסיבה. רק בחברה שפתוחה לכתיבה (‎PRIORITY_COMPANIES‎).
 * מי: כמו "תשלום" — כספים / הנהלת חשבונות, הנהלה, מנהל מערכת (‎ToPayment.allowed‎).
 */
const D = require('../core').Db;
const Xlsx = require('../core').XlsxWrite;
const Priority = require('../integrations').Priority;
const Reports = require('../integrations').PriorityReports;
const Settings = require('./priority-settings');
const ToPayment = require('./to-payment');
const SupplierCards = require('./supplier-cards');
const Notify = require('./payments-notify');

const ORG = 1;
const CLOSE = Object.freeze({ bt: { form: 'QINVOICES', action: 'CLOSEQIV' }, ch: { form: 'HINVOICES', action: 'CLOSEHIV' } });
const VAT = 0.18;

class BatchError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); }
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const round2 = (v) => Math.round(Number(v) * 100) / 100;
const parse = (t) => { try { return JSON.parse(t) ?? {}; } catch { return {}; } };
const keyOf = (d) => `${d.company}:${d.kind}:${d.iv}`;
const nameOf = (id) => (id ? D.get('SELECT full_name FROM users WHERE id = ?', id)?.full_name ?? '' : '');
const companyName = (c) => Settings.companies().find((x) => x.code === c)?.name ?? c;

function check(actor) {
  if (!ToPayment.allowed(actor)) throw new BatchError('רק מחלקת כספים, ההנהלה ומנהל המערכת רואים את ההעברות המוכנות', { status: 403 });
}

/**
 * הטיוטות שהוכנו מהלוח ועוד לא נסגרו — לפי התשלום (כמה שורות בתשלום אחד — רשומה אחת). ‎all‎ — גם מה שכבר נסגר לפקודה
 * (לחבילה לבנק המלווה, ‎transfer-package.js‎).
 */
function drafts({ all = false } = {}) {
  const groups = new Map();
  for (const [ref, d] of Object.entries(ToPayment.made())) {
    if ((d.final && !all) || !d.iv) continue;
    const k = keyOf(d);
    if (!groups.has(k)) groups.set(k, { d, refs: [] });
    groups.get(k).refs.push(ref);
  }
  return [...groups.values()];
}

/** שורה ברשימה: הטיוטא, המסמכים שהיא משלמת, והכסף */
function rowOf({ d, refs }) {
  const docs = refs.map((ref) => {
    const r = D.get('SELECT type, docno, data FROM payment_items WHERE org_id = ? AND ref = ?', ORG, ref);
    const it = r ? parse(r.data) : {};
    return { ref, type: r?.type ?? ref.split(':')[1], docno: r?.docno ?? ref.split(':').pop(), amount: Number(it.amount) || 0, beforeVat: it.beforeVat ?? null, supplier: it.supplier ?? {}, currency: it.currency ?? '' };
  });
  const supplier = docs.find((x) => x.supplier?.code)?.supplier ?? { code: d.supname ?? '', name: '' };
  const total = round2(d.amount ?? docs.reduce((a, x) => a + x.amount, 0));
  // לפני מע"מ: סך המסמכים, באותו יחס לסכום ששולם (סכום שהוקלד ביד / נמשך מחשבונית); מסמך בלי השדה — חלקי 1.18
  const docsTotal = docs.reduce((a, x) => a + x.amount, 0);
  const docsBefore = docs.reduce((a, x) => a + (x.beforeVat === null || x.beforeVat === undefined ? x.amount / (1 + VAT) : Number(x.beforeVat)), 0);
  const beforeVat = docsTotal > 0 ? round2(docsBefore * (total / docsTotal)) : null;
  const card = SupplierCards.get(d.company, supplier.code);
  const fromCard = SupplierCards.mainBank(card);
  const bank = d.bank?.account ? { bank: d.bank.code, bankName: fromCard?.bank === d.bank.code ? fromCard.bankName : '', branch: d.bank.branch, account: d.bank.account } : fromCard;
  const wtax = d.wtax === null || d.wtax === undefined ? null : round2(d.wtax);
  return {
    key: keyOf(d), company: d.company, companyName: companyName(d.company), kind: d.kind, kindLabel: ToPayment.KINDS[d.kind]?.label ?? '',
    ivnum: d.ivnum, link: ToPayment.linkOf(d), supplier, docs: docs.map(({ supplier: _s, ...x }) => x),
    beforeVat, total, wtax, net: d.net === null || d.net === undefined ? (wtax === null ? null : round2(total - wtax)) : round2(d.net),
    bank: bank ? { bank: bank.bank, bankName: bank.bankName ?? '', branch: bank.branch, account: bank.account } : null, bankKnown: Boolean(card || d.bank?.account),
    details: d.details || ToPayment.detailsOf(d.kind, supplier.name || supplier.code), cashname: d.cashname ?? '', checknum: d.checknum ?? '',
    by: nameOf(d.by), at: d.at ?? '', final: Boolean(d.final), paidAt: d.paidAt ?? '', writable: Priority.allowed().includes(d.company), error: d.closeError ?? ''
  };
}

/** הרשימה: ‎{ items, totals: { count, total, wtax, net }, today, canClose }‎ */
function list(actor) {
  check(actor);
  const items = drafts().map(rowOf).sort((a, b) => a.companyName.localeCompare(b.companyName, 'he') || String(a.supplier.name).localeCompare(String(b.supplier.name), 'he'));
  const sum = (k) => round2(items.reduce((a, x) => a + (Number(x[k]) || 0), 0));
  return { items, totals: { count: items.length, total: sum('total'), wtax: sum('wtax'), net: sum('net') }, today: today(), canClose: Reports.available() };
}

/** שומר על כל השורות של תשלום (‎payments_to_payment‎) */
function patch(d, extra) {
  const map = ToPayment.made();
  for (const [ref, x] of Object.entries(map)) if (keyOf(x) === keyOf(d)) map[ref] = { ...x, ...extra };
  ToPayment.saveMade(map);
}

/**
 * "רענון מפריוריטי": לכל טיוטא — הסכום, הניכוי, הנטו וחשבון הבנק מהטיוטא עצמה (קריאה אחת לטיוטא); נמחקה / נסגרה במסך — יוצאת
 * מהרשימה (וסגורה — "שולם"); וכרטיסי הספקים מחדש.
 */
async function refresh(actor) {
  check(actor);
  const paid = [];
  for (const { d } of drafts()) {
    let doc;
    try { doc = await Priority.paymentDraft(d.company, d.kind, d.iv); } catch (err) { console.error(`[משימון] מוכנות להעברה — ${d.ivnum}:`, err.message); continue; }
    if (!doc || doc.final) { paid.push(...ToPayment.settle(d, doc && { IVNUM: doc.IVNUM, final: true, date: doc.payDate || doc.date })); continue; }
    patch(d, { ivnum: doc.IVNUM, amount: doc.amount ?? d.amount, wtax: doc.wtax, net: doc.net, cashname: doc.cashname || d.cashname, details: doc.details, bank: doc.bank });
  }
  const seen = new Set();
  for (const { d, refs } of drafts()) {
    const sup = D.get('SELECT data FROM payment_items WHERE ref = ?', refs[0]);
    const code = parse(sup?.data).supplier?.code;
    if (code && !seen.has(`${d.company}:${code}`)) { seen.add(`${d.company}:${code}`); await SupplierCards.read(d.company, code); }
  }
  if (paid.length) await Notify.paid(paid).catch((err) => console.error('[משימון] מוכנות להעברה — הודעת "שולם":', err.message));
  return list(actor);
}

/**
 * "הפיכה לפקודה": ‎keys‎ — הטיוטות שסומנו (‎חברה:סוג:IV‎), ‎date‎ — תאריך ההעברה (ברירת מחדל: היום; לא עתידי — פריוריטי מסרבת).
 * ‎{ results: [{ key, ok, ivnum, error }], closed, failed, list }‎. אחת אחרי השנייה; תקלה באחת לא עוצרת את האחרות.
 */
async function close(actor, keys, { date } = {}) {
  check(actor);
  const day = date ? String(date).slice(0, 10) : today();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new BatchError('תאריך ההעברה לא תקין', { status: 400 });
  if (day > today()) throw new BatchError('פריוריטי לא סוגרת העברה בתאריך עתידי — סוגרים ביום שבו ההעברה יוצאת', { status: 400 });
  const want = new Set((Array.isArray(keys) ? keys : []).map(String));
  if (!want.size) throw new BatchError('לא סומנה אף העברה', { status: 400 });
  if (!Reports.available()) throw new BatchError('הסגירה בפריוריטי אינה זמינה כרגע (ה-Web SDK) — אפשר לסגור ידנית במסך', { status: 503 });
  const results = [];
  const paid = [];
  for (const g of drafts().filter((x) => want.has(keyOf(x.d)))) {
    const { d } = g;
    const res = { key: keyOf(d), ivnum: d.ivnum, ok: false, error: '' };
    try {
      if (!Priority.allowed().includes(d.company)) throw new Error(`החברה ${companyName(d.company)} אינה פתוחה לכתיבה ממשימון`);
      const doc = await Priority.paymentDraft(d.company, d.kind, d.iv);
      if (!doc) throw new Error('הטיוטא נמחקה בפריוריטי');
      if (!doc.final) {
        if (doc.date !== day || doc.payDate !== day) await Priority.setPaymentDate(d.company, d.kind, doc.IVNUM, day);
        const { messages } = await Reports.activate(d.company, CLOSE[d.kind].form, 'IVNUM', doc.IVNUM, CLOSE[d.kind].action);
        const after = await Priority.paymentDoc(d.company, d.kind, d.iv);
        if (!after?.final) throw new Error(messages.filter((m) => m.type === 'error' || m.type === 'warning').map((m) => m.text).join(' ') || 'פריוריטי לא סגרה את התשלום');
        paid.push(...ToPayment.settle(d, after));
        res.ivnum = after.IVNUM;
      } else {
        paid.push(...ToPayment.settle(d, { IVNUM: doc.IVNUM, final: true, date: doc.payDate || doc.date }));
        res.ivnum = doc.IVNUM;
      }
      res.ok = true;
    } catch (err) {
      res.error = String(err.message ?? err).slice(0, 300);
      patch(d, { closeError: res.error });
    }
    results.push(res);
  }
  console.log(`[משימון] מוכנות להעברה — הפיכה לפקודה (${day}): ${results.filter((r) => r.ok).length} נסגרו, ${results.filter((r) => !r.ok).length} נכשלו (משתמש ${actor.id})`);
  if (paid.length) await Notify.paid(paid).catch((err) => console.error('[משימון] מוכנות להעברה — הודעת "שולם":', err.message));
  return { results, closed: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, date: day, list: list(actor) };
}

const HEAD = ['חברה', 'ספק', 'מס\' ספק', 'מסמכים', 'לפני מע"מ', 'כולל מע"מ', 'ניכוי במקור', 'נטו לתשלום', 'בנק', 'סניף', 'חשבון', 'פרטים', 'סוג', 'טיוטא', 'מחשבון', 'הוכן ע"י'];
const WIDTHS = [22, 28, 10, 26, 13, 13, 12, 13, 14, 8, 12, 30, 12, 10, 12, 16];
const fix = (v) => (v === null || v === undefined ? '' : Number(v).toFixed(2));

/** אקסל: גיליון לכל חברה (אם יש יותר מאחת — גם "הכל"), עם סה"כ */
function toXlsx(r) {
  const row = (x) => [x.companyName, x.supplier.name || x.supplier.code, x.supplier.code, x.docs.map((d) => d.docno).join(', '), fix(x.beforeVat), fix(x.total), fix(x.wtax), fix(x.net),
    x.bank ? `${x.bank.bank}${x.bank.bankName ? ` ${x.bank.bankName}` : ''}` : (x.bankKnown ? 'אין חשבון בכרטיס' : 'לא נקרא'), x.bank?.branch ?? '', x.bank?.account ?? '',
    x.details, x.kindLabel, x.ivnum, x.cashname, x.by];
  const sheet = (name, items) => {
    const sum = (k) => fix(round2(items.reduce((a, x) => a + (Number(x[k]) || 0), 0)));
    const rows = [HEAD, ...items.map(row), [], ['סה"כ', `${items.length} העברות`, '', '', sum('beforeVat'), sum('total'), sum('wtax'), sum('net')]];
    return { name, rows, widths: WIDTHS, bold: [rows.length - 1] };
  };
  const cos = [...new Set(r.items.map((x) => x.company))];
  return Xlsx.buildBook([
    ...(cos.length > 1 ? [sheet('הכל', r.items)] : []),
    ...cos.map((c) => sheet(companyName(c), r.items.filter((x) => x.company === c)))
  ].concat(r.items.length ? [] : [sheet('מוכנות להעברה', [])]));
}

module.exports = { list, refresh, close, toXlsx, drafts, rowOf, keyOf, companyName, BatchError, CLOSE };
