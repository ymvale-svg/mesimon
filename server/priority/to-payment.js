'use strict';
/**
 * 💸 "תשלום" — כפתור בלוח התשלומים: העברה בנקאית (BT) או המחאה (CH) **לפני שיש חשבונית ספק** (ישיבה 02.12.26; "אפיון — מעקב אישורים
 * ותשלומים.md" סעיף 10).
 *
 * הרקע: פריוריטי בנויה "לפי הספר" — חשבונית מס ← תשלום. אצלנו הרבה פעמים להפך (יועצים, עורכי דין, בעלי מקצועות חופשיים — על בסיס
 * מזומן): קודם מעבירים, ואחר כך הספק מוציא חשבונית מס. אפשר להקים BT / CH בלי לשייך אותם (מאשרת הנהלת החשבונות, 02.12.26) —
 * והשיוך לחשבונית נעשה במסך כשהיא מגיעה. **הלוח הוא הטריגר:** במקום ערימת דפים, העברה, וחזרה לפריוריטי לתעד — מתחילים מהשורה.
 *
 * מי: כמו "חשבונית ספק" — מי שרואה את לוח התשלומים המלא (‎ToInvoice.allowed‎). כל סוגי השורות (קבלה, חשבון חלקי, חשבון עסקה).
 *
 * **הלחיצה פותחת חלון** (‎options‎):
 *   • **מה משלמים** — השורות הפתוחות של אותו ספק באותה חברה (כמה מסמכים בתשלום אחד), זו שנלחצה מסומנת; הסכום = סך מה שסומן (ניתן
 *     לשינוי). לשורה שיש לה חשבונית מהמייל — סימון "יש חשבונית": עדיף לפתוח קודם חשבונית ספק.
 *   • **מאיזה חשבון** — חשבונות הבנק מהתשלומים האחרונים בחברה (מסך החשבונות סגור ל-API); ברירת המחדל — הבחירה האחרונה של העובד
 *     באותה חברה ולאותו סוג, ואם אין — הנפוץ.
 *   • המחאה — גם מספר ההמחאה (לא חובה), ותאריך הפירעון.
 * **"פתיחה בפריוריטי"** (‎create‎) ← טיוטת תשלום בחברה של המסמכים ← הקישור נפתח בלשונית חדשה, והעובד סוגר שם לפקודה.
 * **לא משייכים חשבוניות** — אין עדיין (השיוך — "סימון תשלומים לחשבונית", כשהחשבונית מגיעה). בטיוטא (הנהלת החשבונות, 03.12.26):
 *   • **פרטים** — "העברה ל<שם הספק>" / "צ'ק ל<שם הספק>", כמו שרושמים ביד;
 *   • **בעלים** — מי שלחץ (שם המשתמש שלו בפריוריטי), לא "API VPLANS";
 *   • **נטו לתשלום** — הסכום הכולל, פחות **ניכוי במקור** לפי האחוז בכרטיס הספק: פריוריטי מחשבת (‎Priority.createPayment‎), והחלון
 *     מראה כמה ניכוי וכמה נטו.
 *   • **יש כבר חשבונית ספק על המסמך** — מסומנת ב"סימון חשבוניות לתשלום" (‎invoicePick‎), ופריוריטי מושכת ממנה את הסכום, הניכוי
 *     וההתאמה בכרטיס — כמו כשסוגרים ביד.
 *
 *   • **לא פעמיים:** התשלום נשמר לכל שורה (‎payments_to_payment‎) ומוצג בה ("💸 העברה T12"). לחיצה שנייה — אותו תשלום.
 *     נמחק במסך — אפשר חדש.
 *   • **"שולם" בוודאות** (‎track‎, בבדיקת "שולם" היומית): תשלום שנפתח מהלוח ונסגר בפריוריטי (‎FINAL = Y‎, מספר ‎BT…‎ / ‎CH…‎) — השורות
 *     שלו מסומנות "שולם" (‎paid_how = board‎) והיוזם מקבל הודעה, גם בלי חשבונית. כשהחשבונית תגיע ותשויך — ממשיך כרגיל ל"בחשבונית".
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;
const ToInvoice = require('./to-invoice');
const MailInvoices = require('./mail-invoices');
const Approvals = require('./priority-approvals');
const SupplierCards = require('./supplier-cards');
const FinanceAudit = require('./finance-audit');

const ORG = 1;
const MAP = 'payments_to_payment';   // { ref: { company, kind, iv, ivnum, amount, cashname, at, by, final, paidAt } } — מצב פנימי (בקטלוג)
const PREF = 'paymentPrefs';        // user_prefs: { [company]: { bt: cashname, ch: cashname } }
const KINDS = Object.freeze({ bt: { label: 'העברה בנקאית', form: 'QINVOICES' }, ch: { label: 'המחאה', form: 'HINVOICES' } });

class ToPaymentError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); }
}

const allowed = ToInvoice.allowed;
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const parse = (t) => { try { return JSON.parse(t) ?? {}; } catch { return {}; } };
const round2 = (v) => Math.round(Number(v) * 100) / 100;
const linkOf = (d) => Priority.docLink(d.company, KINDS[d.kind]?.form ?? 'QINVOICES', d.ivnum);

const payments = () => D.getSetting(MAP, {}) ?? {};
/** התשלומים שנפתחו מהלוח — לתצוגה בשורה: ‎{ ref: { kind, label, ivnum, link, final } }‎ */
function paymentsFor(refs) {
  const all = payments();
  const out = {};
  for (const ref of refs) {
    const d = all[ref];
    if (d) out[ref] = { kind: d.kind, label: KINDS[d.kind]?.label ?? '', ivnum: d.ivnum, link: linkOf(d), final: Boolean(d.final) };
  }
  return out;
}

function rowOf(ref) {
  const row = D.get('SELECT ref, company, type, docno, stage, data FROM payment_items WHERE org_id = ? AND ref = ?', ORG, String(ref ?? ''));
  return row ? { ...row, it: parse(row.data) } : null;
}

function check(actor, row) {
  if (!allowed(actor)) throw new ToPaymentError('רק מחלקת כספים ומנהל המערכת יכולים לפתוח תשלום מהלוח', { status: 403 });
  if (!row) throw new ToPaymentError('השורה לא נמצאה בלוח התשלומים — לרענן את הלוח', { status: 404 });
  if (row.stage !== 'open') throw new ToPaymentError(`${row.docno} כבר לא ממתין לתשלום — לרענן את הלוח`, { status: 409 });
  if (!row.it?.supplier?.code) throw new ToPaymentError('חסר הספק של המסמך — לרענן את הלוח', { status: 409 });
}

/** השורות הפתוחות של אותו ספק באותה חברה (כל הסוגים), שעוד אין להן תשלום מהלוח. זו שנלחצה — ראשונה */
function siblings(row) {
  const made = payments();
  return D.all("SELECT ref, company, type, docno, stage, data FROM payment_items WHERE org_id = ? AND company = ? AND stage = 'open'", ORG, row.company)
    .map((r) => ({ ...r, it: parse(r.data) }))
    .filter((r) => r.it?.supplier?.code === row.it.supplier.code && (!made[r.ref] || r.ref === row.ref))
    .map((r) => ({ ref: r.ref, type: r.type, docno: r.docno, booknum: r.it.booknum ?? '', amount: Number(r.it.amount) || 0, date: r.it.date ?? '', payDay: r.it.payDay ?? '', currency: r.it.currency ?? '', linked: Boolean(r.it.linkedInvoice) }))
    .sort((a, b) => (a.ref === row.ref ? -1 : b.ref === row.ref ? 1 : String(a.date).localeCompare(String(b.date))));
}

/** כבר נפתח תשלום לשורה, והוא עוד קיים בפריוריטי — ‎{ ivnum, link, kind }‎ או ‎null‎ */
async function existingOf(row) {
  const prev = payments()[row.ref];
  if (!prev) return null;
  const doc = prev.iv ? await Priority.paymentDoc(row.company, prev.kind, prev.iv).catch(() => undefined) : undefined;
  if (doc === null) return null;   // נמחק במסך — אפשר חדש
  const d = doc ? { ...prev, ivnum: doc.IVNUM } : prev;
  return { ivnum: d.ivnum, kind: d.kind, label: KINDS[d.kind]?.label ?? '', link: linkOf(d), final: Boolean(doc?.final ?? prev.final) };
}

const prefOf = (userId, company) => (D.userPrefs(userId)?.[PREF] ?? {})[company] ?? {};
function remember(userId, company, kind, cashname) {
  const all = D.userPrefs(userId)?.[PREF] ?? {};
  all[company] = { ...(all[company] ?? {}), [kind]: cashname };
  D.setUserPref(userId, PREF, all);
}

/** החשבונות לבחירה: מהתשלומים האחרונים בחברה, וברירת המחדל — האחרון של העובד (גם אם לא ברשימה) */
async function banks(actor, company, kind) {
  let list = [];
  try { list = await Priority.paymentBanks(company, kind); } catch (err) { console.error(`[משימון] תשלום מהלוח — חשבונות הבנק ב-${company}:`, err.message); }
  const last = prefOf(actor.id, company)[kind] ?? '';
  if (last && !list.some((b) => b.cashname === last)) list.unshift({ cashname: last, des: '', n: 0 });
  return { list: list.map(({ cashname, des }) => ({ cashname, des })), cashname: last || list[0]?.cashname || '', last: Boolean(last) };
}

/** לאילו שורות יש כבר חשבונית מס (מהמייל, לפי הח.פ.) — רמז: עדיף חשבונית ספק קודם */
function withInvoices(row, rows) {
  const has = new Set();
  try {
    for (const m of MailInvoices.candidates(row.company, row.it.supplier.code, rows, rows[0])) if (m.strength === 'strong') for (const r of m.refs) has.add(r);
  } catch { /* רמז בלבד */ }
  return has;
}

/**
 * החלון: ‎{ existing }‎ — כבר נפתח תשלום; אחרת ‎{ supplier, company, kinds, kind, docs, banks: { bt, ch }, date }‎.
 * ‎kind‎ — מה שנבחר בתפריט בשורה (‎bt‎ / ‎ch‎).
 */
async function options(actor, ref, kind = 'bt') {
  const row = rowOf(ref);
  check(actor, row);
  const existing = await existingOf(row);
  if (existing) return { existing };
  const rows = siblings(row);
  const inv = withInvoices(row, rows);
  const [bt, ch] = await Promise.all([banks(actor, row.company, 'bt'), banks(actor, row.company, 'ch')]);
  return {
    supplier: { code: row.it.supplier.code, name: row.it.supplier.name ?? '' }, company: row.company,
    kinds: Object.entries(KINDS).map(([k, v]) => ({ key: k, label: v.label })), kind: KINDS[kind] ? kind : 'bt',
    docs: rows.map(({ linked, ...r }) => ({ ...r, checked: r.ref === row.ref, invoice: linked || inv.has(r.ref) })),
    banks: { bt, ch }, date: today()
  };
}

/**
 * אילו חשבוניות לסמן ב"סימון חשבוניות לתשלום" (טהור). ‎open‎ — השורות של הספק בטיוטת התשלום (‎{ IVNUM, SUM, DETAILS, … }‎);
 * ‎docs‎ — המסמכים שמשלמים (‎{ docno, amount, invoices }‎ — החשבוניות הידועות שלו). חשבונית (סכום חיובי) נבחרת כשהיא:
 *   1. ידועה למסמך (נקשרה אליו בפריוריטי, "מס' חשבונית" בקבלה, או נפתחה מהלוח);
 *   2. או מפנה אליו בפרטים ("חש. לתעודה GR26000001" — כך פריוריטי רושמת חשבונית שנמשכה מתעודה);
 *   3. או — רק כשאין אחרת — **החשבונית היחידה** של הספק בסכום המסמך (עד ₪1).
 * תשלומים (‎SUM‎ שלילי — העברה / המחאה קודמת) — לא.
 */
function invoicePick(open, docs) {
  const inv = (open ?? []).filter((x) => Number(x.SUM) > 0 && x.IVNUM);
  const known = new Set(docs.flatMap((d) => d.invoices ?? []).filter(Boolean));
  const out = new Map();
  for (const x of inv) if (known.has(x.IVNUM) || docs.some((d) => d.docno && String(x.DETAILS ?? '').includes(d.docno))) out.set(x.IVNUM, x);
  for (const d of docs) {
    const mine = (x) => (d.invoices ?? []).includes(x.IVNUM) || Boolean(d.docno && String(x.DETAILS ?? '').includes(d.docno));
    if ([...out.values()].some(mine)) continue;
    const same = inv.filter((x) => !out.has(x.IVNUM) && Math.abs(Number(x.SUM) - Number(d.amount)) <= 1);
    if (same.length === 1) out.set(same[0].IVNUM, same[0]);
  }
  return [...out.values()];
}

/** החשבוניות הידועות של שורה בלוח: שנקשרו אליה בפריוריטי, "מס' חשבונית" בקבלה, וטיוטא שנפתחה מהלוח */
function knownInvoices(ref) {
  const row = rowOf(ref);
  const it = row?.it ?? {};
  const fromRow = D.get('SELECT invoices FROM payment_items WHERE ref = ?', String(ref))?.invoices;
  const ivs = [...(Array.isArray(it.invoices) ? it.invoices : []), ...(() => { try { return JSON.parse(fromRow ?? '[]'); } catch { return []; } })(), it.linkedInvoice];
  const draft = ToInvoice.draftsFor([ref])[ref];
  if (draft?.ivnum) ivs.push(draft.ivnum);
  return [...new Set(ivs.filter(Boolean).map(String))];
}

/** הפרטים בפריוריטי — כמו שהנהלת החשבונות רושמת ביד: "העברה ל<ספק>" / "צ'ק ל<ספק>" (עד 48 תווים) */
const detailsOf = (kind, supplier) => `${kind === 'ch' ? "צ'ק ל" : 'העברה ל'}${String(supplier ?? '').trim()}`.slice(0, 48);

/**
 * יצירה: ‎{ kind, refs, amount, cashname, payDate, checknum }‎ ← טיוטת תשלום בפריוריטי. ‎{ ivnum, link, kind, existing, docs, amount }‎.
 * זורק ‎ToPaymentError‎ (‎status‎; ‎need: 'cashname'‎ כשחסר חשבון).
 */
async function create(actor, ref, opts = {}) {
  // 🧾 יומן הפעולות הכספיות (#376): כל טיוטא שנפתחה, וגם ניסיון שנכשל (חוץ מ-428 — החלון מבקש עוד פרט)
  const row = rowOf(ref);
  const refs = [...new Set([String(ref ?? ''), ...(Array.isArray(opts.refs) ? opts.refs.map(String) : [])])];
  const base = { actor, action: 'payment-draft', company: row?.company ?? '', ref: refs.join(','), supplier: row?.it?.supplier?.code ?? '', account: opts.cashname };
  try {
    const r = await createDraft(actor, ref, opts);
    if (!r.existing) FinanceAudit.record({ ...base, doc: r.ivnum, amount: r.amount });
    return r;
  } catch (err) {
    if (err.status !== 428) FinanceAudit.record({ ...base, amount: opts.amount ?? row?.it?.amount, error: err });
    throw err;
  }
}
async function createDraft(actor, ref, { kind = 'bt', refs, amount, cashname, payDate, checknum } = {}) {
  const row = rowOf(ref);
  check(actor, row);
  if (!KINDS[kind]) throw new ToPaymentError('העברה בנקאית או המחאה?', { status: 400 });
  const existing = await existingOf(row);
  if (existing) return { ...existing, existing: true };

  const allowedRefs = new Map(siblings(row).map((r) => [r.ref, r]));
  const want = [...new Set([row.ref, ...(Array.isArray(refs) ? refs.map(String) : [])])];
  const bad = want.filter((r) => !allowedRefs.has(r));
  if (bad.length) throw new ToPaymentError(`אפשר לשלם יחד רק מסמכים פתוחים של אותו ספק באותה חברה (${bad.map((r) => r.split(':').pop()).join(', ')})`, { status: 400 });
  const docs = want.map((r) => allowedRefs.get(r));
  const sum = round2(docs.reduce((a, d) => a + d.amount, 0));
  const total = amount === undefined || amount === null || amount === '' ? sum : round2(amount);
  if (!(total > 0)) throw new ToPaymentError('הסכום לתשלום חייב להיות גדול מאפס', { status: 400 });
  const cash = String(cashname ?? '').trim();
  if (!cash) throw new ToPaymentError('מאיזה חשבון בנק?', { status: 428, need: 'cashname' });
  const pd = /^\d{4}-\d{2}-\d{2}$/.test(String(payDate ?? '')) ? payDate : today();

  const owner = await Approvals.priorityLoginFor({ id: actor.id }).catch(() => null);
  let doc;
  try {
    doc = await Priority.createPayment(row.company, kind, {
      supname: row.it.supplier.code, amount: total, cashname: cash, date: today(), payDate: pd,
      details: detailsOf(kind, row.it.supplier.name || row.it.supplier.code), checknum, owner: owner || '',
      pick: (open) => invoicePick(open, docs.map((d) => ({ docno: d.docno, amount: d.amount, invoices: knownInvoices(d.ref) })))
    });
  } catch (err) {
    throw new ToPaymentError(`פריוריטי לא פתחה את ${KINDS[kind].label === 'המחאה' ? 'ההמחאה' : 'ההעברה'}: ${err.message}`, { status: 502 });
  }
  const wtax = doc.wtax ?? null;
  const net = doc.net ?? null;
  const marked = doc.marked ?? [];
  // סומנה חשבונית — הסכום של פריוריטי (מהחשבונית), לא מה שהוקלד
  const paidAmount = marked.length && doc.amount ? round2(doc.amount) : total;
  const rec = { company: row.company, kind, iv: doc.IV, ivnum: doc.IVNUM, amount: paidAmount, wtax, net, marked, cashname: cash, at: D.nowIso(), by: actor.id, final: false };
  const map = payments();
  for (const d of docs) map[d.ref] = rec;
  D.setSetting(MAP, map);
  remember(actor.id, row.company, kind, cash);
  // 🏦 כרטיס הספק (בנק, ניכוי) — לרשימת "מוכנות להעברה" ולאקסל; ברקע, לא מעכב
  void SupplierCards.read(row.company, row.it.supplier.code);
  console.log(`[משימון] תשלום מהלוח: ${KINDS[kind].label} ${doc.IVNUM} ₪${total} ← ${docs.map((d) => d.docno).join(', ')} (משתמש ${actor.id})`);
  return { ivnum: doc.IVNUM, link: linkOf(rec), kind, label: KINDS[kind].label, existing: false, docs: docs.map((d) => d.docno), amount: paidAmount, sum, wtax, net, marked };
}

/**
 * 🔎 מה קרה לתשלומים שנפתחו מהלוח (פעם ביום, עם "שולם"): קריאה אחת לכל תשלום שעוד לא נסגר. נסגר (‎FINAL‎) — השורות שלו "שולם"
 * (‎paid_how = board‎, ודאי — אנחנו פתחנו אותו בשבילן); נמחק במסך — יוצא מהמעקב. מחזיר את השורות שעכשיו שולמו (להודעה).
 */
async function track() {
  const map = payments();
  const byDoc = new Map();
  for (const [ref, d] of Object.entries(map)) {
    if (d.final || !d.iv) continue;
    const k = `${d.company}:${d.kind}:${d.iv}`;
    if (!byDoc.has(k)) byDoc.set(k, d);
  }
  const newlyPaid = [];
  for (const d of byDoc.values()) {
    let doc;
    try { doc = await Priority.paymentDoc(d.company, d.kind, d.iv); } catch (err) { console.error('[משימון] תשלום מהלוח — מעקב:', err.message); continue; }
    newlyPaid.push(...settle(d, doc));
  }
  return newlyPaid;
}

/**
 * מה שפריוריטי אומרת על תשלום שנפתח מהלוח (‎doc‎ — מ-‎paymentDoc‎) ← המעקב: נמחק — יוצא; המספר התחלף / נסגר — נשמר; נסגר — השורות
 * שלו "שולם" (‎paid_how = board‎). מחזיר את השורות שעכשיו שולמו (להודעה). גם ל"הפיכה לפקודה" (‎transfer-batch.js‎).
 */
function settle(d, doc) {
  const map = payments();
  const refs = Object.keys(map).filter((r) => map[r].company === d.company && map[r].kind === d.kind && map[r].iv === d.iv);
  if (!refs.length) return [];
  if (doc === null) { for (const r of refs) delete map[r]; D.setSetting(MAP, map); return []; }
  if (doc.IVNUM !== map[refs[0]].ivnum || doc.final !== Boolean(map[refs[0]].final)) {
    for (const r of refs) map[r] = { ...map[r], ivnum: doc.IVNUM, final: doc.final, paidAt: doc.final ? doc.date : '' };
    D.setSetting(MAP, map);
  }
  if (!doc.final) return [];
  const newlyPaid = [];
  for (const r of refs) {
    const res = D.run("UPDATE payment_items SET paid_at = ?, payment_ref = ?, paid_how = 'board' WHERE ref = ? AND stage = 'open'", doc.date, doc.IVNUM, r);
    if (res.changes) newlyPaid.push(r);
  }
  return newlyPaid;
}

/** כל התשלומים שנפתחו מהלוח: ‎{ ref: { company, kind, iv, ivnum, amount, wtax, net, cashname, at, by, final } }‎ */
const made = () => payments();
/** שומר את המעקב אחרי ששונה (‎transfer-batch.js‎) */
const saveMade = (map) => D.setSetting(MAP, map);

module.exports = { allowed, options, create, track, settle, made, saveMade, linkOf, paymentsFor, siblings, detailsOf, invoicePick, ToPaymentError, MAP, PREF, KINDS };
