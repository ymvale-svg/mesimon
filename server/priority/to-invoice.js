'use strict';
/**
 * 🧾 "חשבונית ספק" — כפתור בלוח התשלומים (הוחלט 01–02.12.26; "אפיון — מעקב אישורים ותשלומים.md" סעיף 9).
 *
 * מי: מי שרואה את לוח התשלומים המלא (כספים / הנהלת חשבונות, הנהלה, מנהל מערכת). בינתיים — קבלות סחורה.
 *
 * **הלחיצה פותחת חלון** (‎options‎) — ורק בו ההצעות:
 *   • **חשבוניות מהמייל של הספק**, לפי הח.פ. (‎mail-invoices.js‎) — הטובה ראשונה; צפייה בקובץ.
 *   • **קבלות לשייך** — כל הקבלות הפתוחות של אותו ספק באותה חברה; **חשבונית אחת על כמה קבלות** (הוחלט 02.12.26). מסומנות מראש:
 *     זו שנלחצה, ומה שהחשבונית מהמייל מכסה (לפי התעודות שבה או הסכום).
 *   • **מספר החשבונית** — מהחשבונית מהמייל; אין — העובד מקליד (האסמכתא כהצעה). פריוריטי מחייבת אותו ביצירה (נבדק ב-test11).
 * **"פתיחה בפריוריטי"** (‎create‎) ← חשבונית ספק **בטיוטא** בחברה של הקבלות ← משיכת כל הקבלות שסומנו ← **קובץ החשבונית מהמייל
 * בנספחים** (‎EXTFILES_SUBFORM‎, נבדק ב-test11) ← הקישור נפתח בלשונית חדשה, והעובד משלים שם ומשייך את התשלום.
 *
 *   • **לא פעמיים:** הטיוטא נשמרת לכל קבלה שבה (‎payments_to_invoice‎) ומוצגת בשורה ("פתיחה בפריוריטי · T12"). לחיצה שנייה — אם היא
 *     עוד מושכת את הקבלה, אותה; נמחקה במסך — חדשה.
 *   • **קבלה שכבר מקושרת לחשבונית בפריוריטי** (‎IVBOODNUM‎ — קישור לחשבונית קיימת, לא טקסט חופשי; נבדק 01.12.26) — אותה.
 *   • **סריקה שנגררת לחלון** (‎invoice-scan.js‎, 02.12.26) — ה-AI קורא מספר, **מספר הקצאה**, סכום ותאריך; הקובץ לנספחים.
 *   • **מספר ההקצאה** — מהסריקה / מהמייל / הקלדה ← ‎SDINUMIT‎ בחשבונית (נבדק ב-test11). האימות מול רשות המסים ("אימות הקצאה
 *     לחשבונית רכש") — בפעולות במסך; עוד לא דרך ה-API.
 *   • **כפילות:** לפני היצירה — חשבונית ספק קיימת לאותו ספק עם אותו מספר (קריאה אחת) ← עוצרים עם קישור אליה (‎status 409‎,
 *     ‎duplicate‎); "לפתוח בכל זאת" — ‎force‎.
 *   • **תשלומים לשייך** (ישיבה 02.12.26 — "החשבונית באמצע, משויכת גם ל-GR וגם ל-BT"): תשלום שכבר יצא לקבלות האלה — מהלוח
 *     (‎to-payment.js‎) או "נראה ששולם" (לפי סכום) — מוצע, ובפתיחה מסומן ב"תשלומים לחשבונית" (‎PFNCITEMS2_SUBFORM.PAYFLAG‎,
 *     נבדק ב-test11). תשלום שעוד טיוטא — אי אפשר; נאמר לעובד.
 *   • משיכה שנכשלה אחרי שהחשבונית נוצרה — הטיוטא נשארת (אי אפשר למחוק דרך ה-API), וחוזרים עם הקישור אליה ועם הסיבה.
 *     הנספח נכשל — החשבונית בכל זאת נפתחת, עם הודעה.
 *   • **מתשלום בלי חשבונית** (‎type: 'payment'‎, ‎unbilled.js‎; סעיף 15, 10.12.26) — הוראת קבע / העברה / המחאה שאין עליה חשבונית ספק:
 *     אותו חלון, בלי מסמך שנלחץ. הקבלות של הספק — לבחירה (מה שהחשבונית מהמייל מכסה — מסומן); לא נבחרה אף אחת — **שורה אחת**
 *     (הפריט וחשבון ההוצאה מהחשבונית הקודמת של הספק, הסכום לפני מע"מ — מהמייל / מהסריקה, או התשלום חלקי 1.18). התשלום עצמו
 *     מסומן ב"תשלומים לחשבונית" (הוראת קבע — לפי תנועת היומן, ‎FNCNUM‎). **לא נוצר שום תשלום** (856).
 *   • **מהאינבויס, בלי שורה** (‎type: 'mail'‎, ‎ref = mail:<id>‎; "תוכנית — חשבונית ספק מהאינבויס בלי תשלום (17.12.26).md"): חשבונית מס
 *     מתיבת האינבויס ← חשבונית ספק מרכזת בטיוטא, עם שורה אחת (חשבון ההוצאה, הפריט והפרויקט — מהחשבונית הקודמת של הספק), הקובץ
 *     בנספחים וההקצאה — **בלי שום שיוך לתשלום**: ההתאמה בסוף (בהתאמות ספקים — "רק לשייך", או בהתאמות בנק / אשראי).
 *     רק חשבונית מס (‎tax_invoice‎ מהסריקה): חשבון תקופתי / עסקה — סירוב. הספק — לפי הח.פ., בחברות שמותר לראות.
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;
const Reports = require('../integrations').PriorityReports;
const Access = require('./priority-access');
const MailInvoices = require('./mail-invoices');
const Scan = require('./invoice-scan');
const SupplierPayments = require('./supplier-payments');
const Unbilled = require('./unbilled');
const SupplierIndex = require('./supplier-index');
const Approvals = require('./priority-approvals');
const FinanceAudit = require('./finance-audit');
const D2 = require('../core');
const Mailer = require('../integrations').Mailer;
const Gmail = require('../integrations').Gmail;
const Settings = require('./priority-settings');

const ORG = 1;
const MAP = 'payments_to_invoice';   // { ref: { company, ivnum, docno, at, by } } — מצב פנימי (בקטלוג)
const TYPES = new Set(['receipt', 'partial']);   // קבלות סחורה וחשבונות חלקיים (מאושרים) — משיכה ל-PIVDOC; חשבון עסקה — לא (ראו ‎dealLink‎)
const PAY_MAP = 'payments_to_payment';   // התשלומים שנפתחו מהלוח (‎to-payment.js‎ — לא מייבאים אותו: הוא נשען על הקובץ הזה)

class ToInvoiceError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); }
}

/**
 * מי רואה את הכפתור: **מי שרואה את לוח התשלומים המלא** — כמו ‎report‎ ב-‎payments.js‎ (‎Access.can(actor, 'payments')‎): מנהל מערכת,
 * הנהלה (‎executive‎) ומחלקת כספים / הנהלת חשבונות. (באג 02.12.26: היה רק מנהל או מחלקה בשם "כספים" — ומשתמש הנהלת
 * החשבונות, שרואה את הלוח המלא כהנהלה, לא ראה את הכפתור.) מי שרואה רק את מה שיזם, או את המחלקה שלו — לא.
 */
const allowed = (actor) => Boolean(actor && actor.type === 'user' && (Access.isAdmin(actor) || Access.isFinance(actor.id) || Access.can(actor, 'payments')));
/** אילו שורות: קבלות סחורה וחשבונות חלקיים (02.12.26). חשבון עסקה — המשיכה חסומה בהגדרת סוג התנועה; קישור למסך */
const supports = (type) => TYPES.has(type);

const drafts = () => D.getSetting(MAP, {}) ?? {};
/** החשבוניות שנוצרו מהלוח — לתצוגה ליד השורה: ‎{ ref: { ivnum, link } }‎ */
function draftsFor(refs) {
  const all = drafts();
  const out = {};
  for (const ref of refs) {
    const d = all[ref];
    if (d) out[ref] = { ivnum: d.ivnum, link: Priority.docLink(d.company, 'PINVOICES', d.ivnum), by: d.byName ?? '', at: d.at ?? '' };
  }
  return out;
}

const parse = (t) => { try { return JSON.parse(t) ?? {}; } catch { return {}; } };

/** שורה מהלוח עם הנתונים שלה. ‎null‎ — לא קיימת. תשלום בלי חשבונית (‎pay:…‎) — מ-‎unbilled_payments‎, באותו מבנה */
function rowOf(ref) {
  if (Unbilled.isRef(ref)) {
    const p = Unbilled.byRef(ref);
    return p ? { ref: String(ref), company: p.company, type: 'payment', docno: p.ref, stage: 'open', paid_how: '',
      it: { supplier: { code: p.supname, name: p.supdes || p.supname }, amount: p.amount, booknum: '', date: p.pay_date,
        payment: { kind: p.kind, ref: p.ref, amount: p.amount, date: p.pay_date, checkNo: p.check_no, details: p.details } } } : null;
  }
  const row = D.get('SELECT ref, company, type, docno, stage, paid_how, data FROM payment_items WHERE org_id = ? AND ref = ?', ORG, String(ref ?? ''));
  return row ? { ...row, it: parse(row.data) } : null;
}

/** בדיקות לפני הכל — זורק עם הודעה לעובד */
function check(actor, row) {
  if (!allowed(actor)) throw new ToInvoiceError('רק מחלקת כספים ומנהל המערכת יכולים ליצור חשבונית ספק מהלוח', { status: 403 });
  if (!row) throw new ToInvoiceError('השורה לא נמצאה בלוח התשלומים — לרענן את הלוח', { status: 404 });
  if (!supports(row.type) && !free(row)) throw new ToInvoiceError('חשבון עסקה — המשיכה לחשבונית ספק עוד לא זמינה מהלוח; לפתוח אותו בפריוריטי', { status: 400 });
  if (!free(row) && !waiting(row)) throw new ToInvoiceError(`${row.docno} כבר לא ממתין לחשבונית (עבר לחשבונית או בוטל) — לרענן את הלוח`, { status: 409 });
  if (!row.it?.supplier?.code) throw new ToInvoiceError('חסר הספק של המסמך — לרענן את הלוח', { status: 409 });
}

/** שורה בלי מסמך למשוך: תשלום בלי חשבונית, או חשבונית מהאינבויס */
const free = (row) => row.type === 'payment' || row.type === 'mail';

/** מחכה לחשבונית: פתוח, או סומן "שולם" ביד (‎manual‎ — שולם, והחשבונית עוד לא הגיעה) */
const waiting = (r) => r.stage === 'open' || (r.stage === 'paid' && r.paid_how === 'manual');

/** הקבלות הפתוחות של אותו ספק באותה חברה (לשיוך כמה קבלות לחשבונית אחת), שעוד אין להן טיוטא. זו שנלחצה — ראשונה */
function siblings(row) {
  const made = drafts();
  return D.all("SELECT ref, company, type, docno, stage, paid_how, data FROM payment_items WHERE org_id = ? AND company = ? AND stage IN ('open', 'paid')", ORG, row.company)
    .filter(waiting)
    .map((r) => ({ ...r, it: parse(r.data) }))
    .filter((r) => supports(r.type) && r.it?.supplier?.code === row.it.supplier.code && !r.it.linkedInvoice && (!made[r.ref] || r.ref === row.ref))
    .map((r) => ({ ref: r.ref, type: r.type, docno: r.docno, booknum: r.it.booknum ?? '', amount: Number(r.it.amount) || 0, date: r.it.date ?? '', currency: r.it.currency ?? '' }))
    .sort((a, b) => (a.ref === row.ref ? -1 : b.ref === row.ref ? 1 : String(a.date).localeCompare(String(b.date))));
}

/** כבר יש חשבונית לשורה (טיוטא שעוד מושכת אותה, או קישור בפריוריטי) — ‎{ ivnum, link }‎ או ‎null‎ */
async function existingOf(row) {
  if (row.it.linkedInvoice) return { ivnum: row.it.linkedInvoice, link: Priority.docLink(row.company, 'PINVOICES', row.it.linkedInvoice) };
  const prev = drafts()[row.ref];
  if (!prev) return null;
  const iv = await Priority.supplierInvoice(row.company, prev.ivnum).catch(() => null);
  // תשלום בלי חשבונית / חשבונית מהאינבויס — הטיוטא עצמה (אין מסמך שהיא מושכת)
  if (free(row)) return iv ? { ivnum: iv.IVNUM, link: Priority.docLink(row.company, 'PINVOICES', iv.IVNUM) } : null;
  return iv && iv.docs.includes(row.docno) ? { ivnum: iv.IVNUM, link: Priority.docLink(row.company, 'PINVOICES', iv.IVNUM) } : null;
}

/**
 * התשלומים שכבר יצאו לקבלות של הספק, לשיוך לחשבונית: מהלוח (‎board‎) ו"נראה ששולם" (‎guess‎). ‎[{ ivnum, refs, amount, source,
 * final }]‎ — ‎final: false‎ — עוד טיוטא בפריוריטי (אי אפשר לשייך).
 */
function paymentsOf(rows) {
  const map = D.getSetting(PAY_MAP, {}) ?? {};
  const out = new Map();
  const add = (ivnum, ref, o) => {
    if (!ivnum) return;
    const x = out.get(ivnum) ?? { ivnum, refs: [], amount: 0, ...o };
    if (!x.refs.includes(ref)) x.refs.push(ref);
    out.set(ivnum, x);
  };
  for (const r of rows) {
    const b = map[r.ref];
    if (b) add(b.ivnum, r.ref, { amount: Number(b.amount) || 0, source: 'board', kind: b.kind, final: Boolean(b.final) });
    const g = D.get("SELECT payment_ref, paid_how FROM payment_items WHERE ref = ? AND paid_how IN ('guess', 'manual')", r.ref);
    for (const p of String(g?.payment_ref ?? '').split(',').map((x) => x.trim()).filter(Boolean)) add(p, r.ref, { amount: r.amount, source: g.paid_how, final: true });
  }
  return [...out.values()];
}

/**
 * כל מה שאפשר לסמן ב"תשלומים לחשבונית" בפתיחה: מהלוח ו"נראה ששולם" (‎paymentsOf‎), ועוד תשלום מהדוח היומי (‎supplier_payments‎) בסכום
 * של הקבלות שסומנו מראש (ברוטו או נטו אחרי ניכוי, עד ‎TOL‎) — מסומן מראש רק כשהוא היחיד בסכום הזה.
 */
function linkableOf(rows, pre, reported = []) {
  const list = paymentsOf(rows).map((p) => ({ ...p, checked: p.final && p.refs.some((r) => pre.has(r)) }));
  const target = rows.filter((r) => pre.has(r.ref)).reduce((a, r) => a + r.amount, 0);
  const tol = SupplierPayments.TOL;
  const hits = reported.filter((p) => !list.some((x) => x.ivnum === p.ref) && (Math.abs(p.gross - target) <= tol || Math.abs(p.net - target) <= tol));
  for (const p of hits) list.push({ ivnum: p.ref, refs: [], amount: p.gross, source: 'report', kind: p.kind === 'CH' ? 'ch' : 'bt', final: true, date: p.pay_date, checked: hits.length === 1 && !list.some((x) => x.checked) });
  return list;
}

/**
 * מה מציגים בחלון אחרי הלחיצה: ‎{ existing }‎ — כבר יש חשבונית; אחרת ‎{ supplier, company, receipts, mails, mailId, booknum, suggest }‎ —
 * הקבלות הפתוחות של הספק (‎checked‎ — מסומנות מראש), החשבוניות מהמייל (הטובה ראשונה), ומספר מוצע.
 */
async function options(actor, ref) {
  const row = rowOf(ref);
  check(actor, row);
  const existing = await existingOf(row);
  if (existing) return { existing };
  const rows = siblings(row);
  const pay = row.type === 'payment' ? row.it.payment : null;
  // תשלום בלי חשבונית: ה"ראשונה" — התשלום עצמו (חשבונית מהמייל בסכום שלו), והקבלות של הספק — לבחירה
  const first = pay ? { ref: row.ref, booknum: '', amount: pay.amount } : rows.find((r) => r.ref === row.ref);
  const sup = row.it.supplier;
  // הספק באינדקס (מהדוח היומי); חדש שעוד לא שולם השנה — שורה אחת מה-API
  await SupplierIndex.ensure(row.company, sup.code);
  const mails = MailInvoices.candidates(row.company, sup.code, pay ? [first, ...rows] : rows, first);
  const best = mails[0]?.strength === 'strong' ? mails[0] : null;
  const pre = new Set(best ? best.refs : []);
  if (!pay) pre.add(row.ref);
  // חשבון ההוצאה מהפעם הקודמת של הספק — כמה שורות מפריוריטי, רק בלחיצה; לא זמין — בלי הצעה
  const expense = await Priority.lastExpenseAccount(row.company, sup.code).catch(() => null);
  // התשלומים של הספק (העברות והמחאות, מהדוח היומי) — לפי הסכום שבוחרים בחלון
  // מתחילת החלון של הדוח (מתחילת 2026 — ‎SupplierPayments.windowFrom‎)
  const since = SupplierPayments.windowFrom();
  const payments = D.all('SELECT ref, kind, check_no, gross, net, wtax, pay_date FROM supplier_payments WHERE company = ? AND supname = ? AND pay_date >= ? ORDER BY pay_date DESC LIMIT 40',
    row.company, sup.code, since);
  return {
    supplier: { code: sup.code, name: sup.name ?? '' }, company: row.company,
    receipts: rows.map((r) => ({ ...r, checked: pre.has(r.ref) })),
    mails: mails.map((m) => ({ ...m, file: `/api/priority/payments/mail-invoice/${m.id}/file?ref=${encodeURIComponent(row.ref)}` })),
    mailId: best?.id ?? null,
    booknum: best?.number || '', suggest: row.it.booknum ?? '', date: best?.date || '', allocation: best?.allocation || '',
    details: detailsOf(sup.name || sup.code),
    expense, payments, tol: SupplierPayments.TOL, allocationFrom: ALLOCATION_FROM,
    twins: twinsOf(row),
    // 💸 לסימון ב"תשלומים לחשבונית" בפתיחה: מהלוח / "נראה ששולם", ומהדוח — בסכום של הקבלות שסומנו. תשלום בלי חשבונית — הוא עצמו
    linkable: pay ? [payLinkable(pay)] : linkableOf(rows, pre, payments),
    payment: pay ? { ...pay, existing: Unbilled.openInvoicesFor(row.company, sup.code, pay.amount).map((x) => ({ ...x, link: Priority.docLink(row.company, 'PINVOICES', x.ivnum) })) } : null
  };
}

/** התשלום של השורה, לסימון ב"תשלומים לחשבונית": העברה / המחאה — לפי המספר; הוראת קבע — לפי תנועת היומן (‎FNCNUM‎) */
const payLinkable = (pay) => ({ ivnum: pay.ref, refs: [], amount: pay.amount, source: 'unbilled', kind: pay.kind.toLowerCase(), final: true, date: pay.date, checked: true,
  label: pay.kind === 'ST' ? `הוראת קבע · תנועה ${pay.ref}` : pay.ref });

/** מחיר לפני מע"מ לשורה (תשלום בלי קבלות): מהמייל / מהסריקה, אחרת הסכום חלקי ‎1 + VAT‎ */
const VAT = 0.18;
const netOf = (gross) => Math.round((Number(gross) / (1 + VAT)) * 100) / 100;

/** "פרטים" — אצלכם תמיד "ח-ן" ושם הספק (הוחלט 02.12.26); אפשר להוסיף מילה במסך */
const detailsOf = (name) => `ח-ן ${String(name ?? '').trim()}`.slice(0, 48);

/** מספר הקצאה ("חשבונית ישראל") — חובה מחשבונית של 5,000 ₪ לפני מע"מ (02.12.26) */
const ALLOCATION_FROM = 5000;

const STOP = new Set(['בעמ', 'בע', 'מ', 'ושות', 'בעמ.', 'חברה', 'בעמ,']);
const wordsOf = (n) => String(n ?? '').replace(/["'״׳()\-–,./]/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w));
/**
 * ספק עם עוד כרטיס (המקרה של רועי הרם — חברה ועו"ד): כרטיסים אחרים באותה חברה ששתי המילים הראשונות בשם שלהם זהות, עם ח.פ. אחר,
 * ויש להם חשבונית במייל. הקבלה אולי על הכרטיס הלא נכון. ‎[{ supname, des, mails }]‎
 */
function twinsOf(row) {
  const mine = wordsOf(row.it.supplier.name).slice(0, 2).join(' ');
  if (mine.split(' ').length < 2) return [];
  const vat = D.get('SELECT vat FROM priority_suppliers WHERE company = ? AND supname = ?', row.company, row.it.supplier.code)?.vat ?? '';
  const since = new Date(Date.now() - 180 * 86400000).toISOString();
  return D.all('SELECT supname, des, vat FROM priority_suppliers WHERE company = ? AND supname <> ?', row.company, row.it.supplier.code)
    .filter((x) => wordsOf(x.des).slice(0, 2).join(' ') === mine && x.vat && x.vat !== vat)
    .map((x) => ({ supname: x.supname, des: x.des,
      mails: D.all("SELECT vat FROM mail_goods_docs WHERE kind = 'invoice' AND vat <> '' AND created_at >= ?", since).filter((m) => SupplierIndex.normVat(m.vat) === x.vat).length }))
    .filter((x) => x.mails > 0);
}

/**
 * יצירה: ‎{ refs, booknum, mailId }‎ — הקבלות לשייך (תמיד כולל ‎ref‎), מספר החשבונית (או מהחשבונית מהמייל), והחשבונית מהמייל
 * (לנספחים). ‎{ ivnum, link, existing, attached, warning, docs }‎. זורק ‎ToInvoiceError‎ (‎status‎; ‎need: 'booknum'‎ כשחסר מספר;
 * ‎link‎ כשנוצרה טיוטא והמשיכה נכשלה).
 */
async function create(actor, ref, opts = {}) {
  // 🧾 יומן הפעולות הכספיות (#376): כל חשבונית שנוצרה, וגם ניסיון שנכשל (חוץ מ-428 — החלון מבקש עוד פרט)
  const row = rowOf(ref);
  const refs = [...new Set([String(ref ?? ''), ...(Array.isArray(opts.refs) ? opts.refs.map(String) : [])])];
  const base = { actor, action: 'supplier-invoice', company: row?.company ?? '', ref: refs.join(','), supplier: row?.it?.supplier?.code ?? '' };
  const amountOf = () => refs.reduce((a, r) => a + (Number(rowOf(r)?.it?.amount) || 0), 0);
  try {
    const r = await createInvoice(actor, ref, opts);
    if (!r.existing) FinanceAudit.record({ ...base, doc: r.ivnum, amount: amountOf() });
    return r;
  } catch (err) {
    if (err.status !== 428) FinanceAudit.record({ ...base, doc: err.ivnum ?? '', amount: amountOf(), error: err });
    throw err;
  }
}
async function createInvoice(actor, ref, { refs, booknum, mailId, date, details, account, scanToken, allocation, payments, force, net, part, project } = {}, row = rowOf(ref)) {
  check(actor, row);
  const fromMail = row.type === 'mail';
  const existing = await existingOf(row);
  if (existing) return { ...existing, existing: true };

  // הקבלות: זו שנלחצה, ועוד קבלות פתוחות של אותו ספק באותה חברה בלבד
  const allowedRefs = new Map(siblings(row).map((r) => [r.ref, r]));
  const pay = row.type === 'payment' ? row.it.payment : null;
  const want = fromMail ? [] : [...new Set([...(pay ? [] : [row.ref]), ...(Array.isArray(refs) ? refs.map(String) : [])])];
  const bad = want.filter((r) => !allowedRefs.has(r));
  if (bad.length) throw new ToInvoiceError(`אפשר לשייך רק קבלות פתוחות של אותו ספק באותה חברה (${bad.map((r) => r.split(':').pop()).join(', ')})`, { status: 400 });
  const docs = want.map((r) => allowedRefs.get(r));

  if (mailId) await SupplierIndex.ensure(row.company, row.it.supplier.code);
  const mail = mailId ? MailInvoices.forRow(mailId, row.company, row.it.supplier.code, [row.ref, ...want]) : null;
  const bn = String(booknum ?? '').trim() || String(mail?.doc_number ?? '').trim();
  if (!bn) throw new ToInvoiceError('מה מספר החשבונית של הספק?', { status: 428, need: 'booknum', suggest: String(row.it.booknum ?? '').trim() });
  const scanned = scanToken ? Scan.fileOf(scanToken, row.company, row.it.supplier.code) : null;
  if (scanToken && !scanned) throw new ToInvoiceError('הסריקה פגה (עברה שעה) — לגרור אותה שוב', { status: 410 });
  const alloc = String(allocation ?? '').replace(/\D/g, '') || String(mail?.allocation ?? '').replace(/\D/g, '');

  // 🔁 כפילות — אותו ספק, אותו מספר חשבונית
  if (!force) {
    const dup = await Priority.supplierInvoicesByBooknum(row.company, row.it.supplier.code, bn).catch(() => []);
    if (dup.length) {
      const d = dup[0];
      throw new ToInvoiceError(`כבר יש חשבונית ספק ${d.IVNUM} עם המספר ${bn} לספק הזה (${d.STATDES ?? ''})`, { status: 409, duplicate: { ivnum: d.IVNUM, link: Priority.docLink(row.company, 'PINVOICES', d.IVNUM) } });
    }
  }

  // תאריך החשבונית — של חשבונית המס (מהחלון, או מהמייל); לא היום (הוחלט 02.12.26). אין — מבקשים
  const ivdate = /^\d{4}-\d{2}-\d{2}$/.test(String(date ?? '')) ? date : (mail?.doc_date || '');
  if (!ivdate) throw new ToInvoiceError('מה תאריך החשבונית?', { status: 428, need: 'date' });
  // הבעלים בפריוריטי — מי שלחץ, לא משתמש ה-API ("API VPLANS" בלבל — 02.12.26)
  const owner = await Approvals.priorityLoginFor({ id: actor.id }).catch(() => null);
  let ivnum;
  try {
    ({ IVNUM: ivnum } = await Priority.createSupplierInvoice(row.company, {
      supname: row.it.supplier.code, booknum: bn, date: ivdate, details: String(details ?? '').trim() || detailsOf(row.it.supplier.name || row.it.supplier.code), owner
    }));
  } catch (err) {
    throw new ToInvoiceError(`פריוריטי לא יצרה את החשבונית: ${err.message}`, { status: 502 });
  }
  const link = Priority.docLink(row.company, 'PINVOICES', ivnum);
  const map = drafts();
  for (const d of docs) map[d.ref] = { company: row.company, ivnum, docno: d.docno, at: D.nowIso(), by: actor.id, byName: actor.name ?? '' };
  if (pay || fromMail) map[row.ref] = { company: row.company, ivnum, docno: row.docno, at: D.nowIso(), by: actor.id, byName: actor.name ?? '' };
  D.setSetting(MAP, map);
  for (const d of docs) {
    try {
      await Priority.pullToInvoice(row.company, ivnum, d.docno);
    } catch (err) {
      throw new ToInvoiceError(`נוצרה טיוטא ${ivnum}, אבל משיכת ${d.docno} נכשלה: ${err.message}. אפשר להשלים במסך בפריוריטי.`, { status: 502, link, ivnum });
    }
  }
  // חשבון ההוצאה (מהפעם הקודמת, או מה שנבחר בחלון) — לכל השורות
  const warnings = [];
  const acc = String(account ?? '').trim();
  // 🧾 תשלום בלי קבלות / חשבונית מהאינבויס — שורה אחת (חשבונית שירות): הפריט מהחשבונית הקודמת של הספק, המחיר לפני מע"מ
  if ((pay || fromMail) && !docs.length) {
    const price = Number(net) > 0 ? Number(net) : Number(mail?.net) > 0 ? Number(mail.net) : netOf(Number(mail?.total) > 0 ? mail.total : (pay?.amount ?? row.it.amount));
    try { await Priority.addInvoiceLine(row.company, ivnum, { part: String(part ?? '').trim() || '000', price, acc, project: String(project ?? '').trim() }); }
    catch (err) { warnings.push(`השורה בחשבונית לא נוספה (${err.message}) — להוסיף במסך.`); }
  }
  if (acc) {
    try { await Priority.setInvoiceAccount(row.company, ivnum, acc); }
    catch (err) { warnings.push(`חשבון ההוצאה ${acc} לא נרשם (${err.message}) — לבחור במסך.`); }
  }
  // 📎 קובץ החשבונית — מהסריקה שנגררה, או מהמייל — לנספחים
  let attached = false;
  if (mail) MailInvoices.link(mail.id, row.ref);
  if (scanned || mail) {
    try {
      const f = scanned ?? await MailInvoices.file(mail.id);
      if (f) { await Priority.attachToInvoice(row.company, ivnum, { buf: f.buf, mime: f.mime, description: `חשבונית ${bn} (${scanned ? 'סריקה' : 'מהמייל'})` }); attached = true; }
    } catch (err) {
      warnings.push(`הקובץ לא צורף לנספחים (${err.message}) — אפשר לצרף במסך.`);
    }
  }
  // 🔢 מספר ההקצאה
  let allocated = false;
  let verify = null;
  if (alloc) {
    try { await Priority.setInvoiceAllocation(row.company, ivnum, alloc); allocated = true; } catch (err) { warnings.push(`מספר ההקצאה לא נרשם (${err.message}) — להקליד במסך.`); }
    // ✔️ "קבלת/אימות הקצאה לחשבונית רכש" — הפעולה מהמסך, דרך ה-Web SDK (02.12.26). מה שפריוריטי ענתה — לעובד
    if (allocated) verify = await verifyAllocation(row.company, ivnum);
  }
  // 💸 תשלומים שכבר יצאו — מסומנים ב"תשלומים לחשבונית"
  const linked = [];
  // 📥 מהאינבויס — לעולם לא (ההתאמה לתשלום בסוף, בנפרד)
  const want2 = fromMail ? [] : [...new Set((Array.isArray(payments) ? payments : []).map(String).filter(Boolean))];
  if (want2.length) {
    try {
      const open = await Priority.invoicePayments(row.company, ivnum);
      for (const p of want2) {
        // העברה / המחאה — לפי המספר (‎IVNUM‎); הוראת קבע — לפי תנועת היומן (‎FNCNUM‎)
        const line = open.find((x) => x.PAYFLAG !== 'Y' && (x.IVNUM === p || (pay?.kind === 'ST' && x.FNCNUM === p)));
        if (!line) { warnings.push(`${p} לא נמצא בתשלומים הפתוחים של הספק (אולי עוד טיוטא, או כבר משויך) — לשייך במסך.`); continue; }
        await Priority.linkInvoicePayment(row.company, ivnum, line.FNCTRANS, line.KLINE);
        linked.push(p);
      }
    } catch (err) {
      warnings.push(`שיוך התשלום נכשל (${err.message}) — לשייך במסך.`);
    }
  }
  // התשלום שויך — יוצא מ"סגירת חשבוניות" (בסנכרון הבא הוא כבר לא בדוח)
  if (pay && linked.includes(pay.ref)) Unbilled.done(row.ref);
  const warning = warnings.join(' ');
  console.log(`[משימון] חשבונית ספק: ${docs.map((d) => d.docno).join(', ')} ← ${ivnum}${mail ? ` (מהמייל ${bn})` : scanned ? ` (סריקה ${bn})` : ''}${attached ? ', בנספחים' : ''}${allocated ? ', הקצאה' : ''}${linked.length ? `, תשלומים ${linked.join(', ')}` : ''} (משתמש ${actor.id})`);
  return { ivnum, link, existing: false, attached, allocated, verify, linked, warning, docs: docs.map((d) => d.docno) };
}

// ---------------------------------------------------------------------------
// 📥 מהאינבויס, בלי שורה בלוח (17.12.26) — חשבונית מס ← חשבונית ספק מרכזת, בלי שיוך לתשלום
// ---------------------------------------------------------------------------

const MAIL_PREFIX = 'mail:';
const realCompanies = () => Settings.companies().filter((c) => !c.test).map((c) => c.code);

/**
 * השורה ה"וירטואלית" של חשבונית מהאינבויס: ‎{ ref: mail:<id>, company, type: 'mail', it }‎. ‎pick‎ — ‎{ company, supname }‎ כשלח.פ. כמה ספקים.
 * זורק: לא מהאינבויס (404) · לא חשבונית מס (400) · אין ספק עם הח.פ. (404) · כמה ספקים (428, ‎need: 'supplier'‎, ‎suppliers‎).
 */
function mailRowOf(actor, id, pick = {}) {
  if (!allowed(actor)) throw new ToInvoiceError('רק מחלקת כספים ומנהל המערכת יכולים ליצור חשבונית ספק', { status: 403 });
  const m = D.get(`SELECT m.id, m.vat, m.doc_number, m.total, m.net, m.doc_date, m.allocation, m.tax_invoice, m.linked_ref FROM mail_goods_docs m
    JOIN mail_accounts a ON a.id = m.box AND a.purpose = ? WHERE m.id = ? AND m.kind = 'invoice'`, Gmail.INVOICES ?? 'invoices', Number(id));
  if (!m) throw new ToInvoiceError('החשבונית לא נמצאה באינבויס', { status: 404 });
  if (m.tax_invoice === 0) throw new ToInvoiceError('זה לא חשבונית מס (חשבון תקופתי / חשבון עסקה) — אין מה לקזז. מחכים לחשבונית המס מהספק', { status: 400 });
  const cos = Access.paymentCompanies(actor, realCompanies());
  const names = new Map(Settings.companies().map((c) => [c.code, c.name ?? c.code]));
  const all = SupplierIndex.byVat(m.vat).filter((x) => cos.includes(x.company)).map((x) => ({ ...x, companyName: names.get(x.company) ?? x.company }));
  const sups = pick.company && pick.supname ? all.filter((x) => x.company === pick.company && x.supname === pick.supname) : all;
  if (!sups.length) throw new ToInvoiceError(all.length ? 'הספק שנבחר לא מתאים לח.פ. של החשבונית' : 'לא מצאנו ספק בפריוריטי עם הח.פ. של החשבונית — לבדוק את הח.פ. בכרטיס הספק', { status: 404 });
  if (sups.length > 1) throw new ToInvoiceError('לח.פ. הזה יש ספק בכמה חברות — באיזו לפתוח?', { status: 428, need: 'supplier', suppliers: sups });
  const s = sups[0];
  return { ref: `${MAIL_PREFIX}${m.id}`, company: s.company, companyName: s.companyName, type: 'mail', docno: '', stage: 'open', paid_how: '', mail: m,
    it: { supplier: { code: s.supname, name: s.des || s.supname }, amount: Number(m.total) || 0, booknum: m.doc_number ?? '' } };
}

/** החלון: ‎{ existing }‎ — כבר נפתחה; אחרת הנתונים מהמייל וחשבון ההוצאה / הפריט / הפרויקט מהחשבונית הקודמת של הספק */
async function mailOptions(actor, id, pick = {}) {
  const row = mailRowOf(actor, id, pick);
  const existing = await existingOf(row);
  if (existing) return { existing };
  const m = row.mail;
  const expense = await Priority.lastExpenseAccount(row.company, row.it.supplier.code).catch(() => null);
  return {
    supplier: row.it.supplier, company: row.company, companyName: row.companyName, mailId: m.id,
    booknum: m.doc_number ?? '', date: m.doc_date ?? '', allocation: m.allocation ?? '', total: m.total, net: m.net,
    details: detailsOf(row.it.supplier.name), expense, allocationFrom: ALLOCATION_FROM, taxInvoice: m.tax_invoice === 1,
    file: `/api/priority/payments/closing/inbox/${m.id}/file`
  };
}

/**
 * יצירה מהאינבויס: ‎{ company, supname, booknum, date, net, account, part, project, allocation, details, force }‎. חשבון ההוצאה, הפריט
 * והפרויקט — מה שנשלח, ואם לא — מהחשבונית הקודמת של הספק (הוחלט 17.12.26: "לקחת מהחשבונית הקודמת"). בלי שום שיוך לתשלום.
 */
async function createFromMail(actor, id, opts = {}) {
  const row = mailRowOf(actor, id, { company: opts.company, supname: opts.supname });
  const base = { actor, action: 'supplier-invoice', company: row.company, ref: row.ref, supplier: row.it.supplier.code };
  try {
    let { account, part, project } = opts;
    if (!account || !part || !project) {
      const prev = await Priority.lastExpenseAccount(row.company, row.it.supplier.code).catch(() => null);
      account = account || prev?.acc || '';
      part = part || prev?.part || '';
      project = project || prev?.project || '';
    }
    const r = await createInvoice(actor, row.ref, { ...opts, refs: [], payments: [], mailId: row.mail.id, account, part, project }, row);
    if (!r.existing) FinanceAudit.record({ ...base, doc: r.ivnum, amount: row.it.amount });
    return r;
  } catch (err) {
    if (err.status !== 428) FinanceAudit.record({ ...base, doc: err.ivnum ?? '', amount: row.it.amount, error: err });
    throw err;
  }
}

/**
 * 🔗 "יש כבר חשבונית" — תשלום בלי חשבונית, וחשבונית ספק פתוחה של אותו ספק באותו סכום (‎Unbilled.openInvoicesFor‎): בלי לפתוח חדשה, רק
 * מסמנים את התשלום ב"תשלומים לחשבונית" שלה. ‎{ ivnum, link, linked }‎
 */
async function linkExisting(actor, ref, ivnum) {
  const row = rowOf(ref);
  check(actor, row);
  if (row.type !== 'payment') throw new ToInvoiceError('רק לתשלום בלי חשבונית', { status: 400 });
  const pay = row.it.payment;
  const iv = Unbilled.openInvoicesFor(row.company, row.it.supplier.code, pay.amount).find((x) => x.ivnum === String(ivnum ?? ''));
  if (!iv) throw new ToInvoiceError(`${ivnum} כבר לא פתוחה לספק הזה באותו סכום — לרענן`, { status: 409 });
  const link = Priority.docLink(row.company, 'PINVOICES', iv.ivnum);
  let open;
  try { open = await Priority.invoicePayments(row.company, iv.ivnum); } catch (err) { throw new ToInvoiceError(`פריוריטי לא ענתה (${err.message}) — לשייך במסך`, { status: 502, link }); }
  const line = open.find((x) => x.PAYFLAG !== 'Y' && (x.IVNUM === pay.ref || (pay.kind === 'ST' && x.FNCNUM === pay.ref)));
  if (!line) throw new ToInvoiceError(`${pay.ref} לא נמצא בתשלומים של ${iv.ivnum} — לשייך במסך`, { status: 409, link });
  try { await Priority.linkInvoicePayment(row.company, iv.ivnum, line.FNCTRANS, line.KLINE); } catch (err) { throw new ToInvoiceError(`השיוך נכשל (${err.message}) — לשייך במסך`, { status: 502, link }); }
  Unbilled.done(row.ref);
  console.log(`[משימון] סגירת חשבוניות: ${pay.ref} ← ${iv.ivnum} (שיוך לחשבונית קיימת, משתמש ${actor.id})`);
  return { ivnum: iv.ivnum, link, linked: [pay.ref] };
}

/**
 * ✔️ אימות מספר ההקצאה מול רשות המסים — הפעולה "קבלת/אימות הקצאה לחשבונית רכש" (‎GETCONFNUMPUR‎) על החשבונית, דרך ה-Web SDK.
 * ‎{ ok, text }‎: ‎ok‎ — ‎false‎ כשפריוריטי ענתה בשגיאה / אזהרה, ‎null‎ כשלא ידוע (לא ענתה, או ה-SDK לא זמין — לאמת במסך).
 */
async function verifyAllocation(company, ivnum) {
  if (!Reports.available()) return { ok: null, text: 'אימות ההקצאה — במסך (פעולות ← "קבלת/אימות הקצאה לחשבונית רכש").' };
  try {
    const { messages } = await Reports.activate(company, 'PINVOICES', 'IVNUM', ivnum, 'GETCONFNUMPUR');
    const bad = messages.find((m) => /error|warning/i.test(m.type));
    const text = messages.map((m) => m.text).filter(Boolean).join(' ');
    return { ok: bad ? false : text ? true : null, text: text || 'הבקשה לאימות ההקצאה נשלחה — התוצאה בחשבונית במסך.' };
  } catch (err) {
    console.error('[משימון] אימות הקצאה:', err.message);
    return { ok: null, text: `אימות ההקצאה לא רץ (${err.message}) — לאמת במסך.` };
  }
}

/**
 * 🔗 **הצעות סגירה** (ישיבה 02.12.26 — "מסך שיציע סגירות"; לכספים ולהנהלת החשבונות): המסלול ההפוך — שילמו קודם, ועכשיו הגיעה
 * חשבונית מס במייל. לכל ספק שיש לו מסמך ששולם (מהלוח, "נראה ששולם", או "שולם" ביד) ועדיין בלי חשבונית ספק, וחשבונית מהמייל
 * של אותו ח.פ. שמתאימה **בוודאות** (אסמכתא / סכום) — הצעה: החשבונית, המסמכים שהיא מכסה, והתשלום. הלחיצה פותחת את חלון "חשבונית
 * ספק" כמו תמיד (שם הבדיקה בעיניים, ומה שמסומן נרשם) — אחת-אחת, בלי שום כתיבה מכאן. בלי פנייה לפריוריטי.
 * ‎[{ ref, company, supplier, invoice: { id, number, total, date, file }, docs: [{ ref, type, docno, amount }], payments: [ivnum] }]‎
 */
function suggestions() {
  const made = drafts();
  const paid = D.all(`SELECT ref, company, type, docno, stage, paid_how, data FROM payment_items WHERE org_id = ?
    AND ((stage = 'open' AND paid_how IN ('guess', 'board')) OR (stage = 'paid' AND paid_how = 'manual'))`, ORG)
    .map((r) => ({ ...r, it: parse(r.data) }))
    .filter((r) => supports(r.type) && r.it?.supplier?.code && !r.it.linkedInvoice && !made[r.ref]);
  const seen = new Set();
  const out = [];
  for (const row of paid) {
    const key = `${row.company}:${row.it.supplier.code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const rows = siblings(row);
    const mails = MailInvoices.candidates(row.company, row.it.supplier.code, rows, rows[0]).filter((m) => m.strength === 'strong');
    for (const m of mails) {
      const cover = new Set(m.refs);
      const docs = rows.filter((r) => cover.has(r.ref));
      const pays = paymentsOf(docs).filter((p) => p.final);
      if (!docs.length || !pays.length) continue;
      out.push({ ref: docs[0].ref, company: row.company, supplier: { code: row.it.supplier.code, name: row.it.supplier.name ?? '' },
        invoice: { id: m.id, number: m.number, total: m.total, date: m.date, file: `/api/priority/payments/mail-invoice/${m.id}/file?ref=${encodeURIComponent(docs[0].ref)}` },
        docs: docs.map((d) => ({ ref: d.ref, type: d.type, docno: d.docno, amount: d.amount })), payments: pays.map((p) => p.ivnum) });
    }
  }
  return out.sort((a, b) => String(b.invoice.date).localeCompare(String(a.invoice.date)));
}

/** חשבון עסקה — המסך שלו בפריוריטי (המשיכה לחשבונית ספק — שם, עד שתיפתח מהלוח) */
const dealLink = (company, docno) => Priority.docLink(company, 'DINVOICES', docno);

/** 📄 סריקה שנגררה לחלון — קוראים אותה לשורה (‎invoice-scan.js‎) */
async function scan(actor, ref, file) {
  const row = rowOf(ref);
  check(actor, row);
  try { return await Scan.scan(row, file, actor.id); } catch (err) {
    if (err instanceof Scan.ScanError) throw new ToInvoiceError(err.message, { status: err.status });
    throw err;
  }
}

/**
 * "להחזיר לקולט" — הקבלה נקלטה על כרטיס ספק לא נכון (או טעות אחרת): הודעה במשימון ובמייל לעובדים שהעבירו אותה לתשלום (‎owners‎).
 * ‎{ to: [שמות] }‎
 */
async function returnToInitiator(actor, ref, note = '') {
  const row = rowOf(ref);
  check(actor, row);
  const ids = [...new Set((row.it.owners ?? []).map(Number).filter(Boolean))];
  if (!ids.length) throw new ToInvoiceError('לא ידוע מי קלט את המסמך — להעביר לו ידנית', { status: 404 });
  const subject = `↩️ לתיקון: ${row.docno} — ${row.it.supplier.name || row.it.supplier.code}`;
  const text = [`${actor.name ?? 'הנהלת החשבונות'} החזיר/ה לתיקון את ${row.docno} (${row.it.supplier.name || row.it.supplier.code}).`,
    String(note ?? '').trim() || 'הקבלה נקלטה כנראה על כרטיס ספק לא נכון — החשבונית והתשלום על כרטיס אחר. לתקן בפריוריטי.'].join('\n');
  const to = [];
  for (const id of ids) {
    const u = D.get("SELECT id, full_name, email FROM users WHERE id = ? AND status = 'active'", id);
    if (!u) continue;
    D.notify({ targetType: 'user', targetId: u.id, kind: 'ai', title: subject, body: text });
    if (Mailer.isEnabled() && u.email) {
      try { await Mailer.send({ to: u.email, toName: u.full_name, subject, text, html: D2.MailTemplates.shell({ title: subject, bodyHtml: text.split('\n').map((l) => `<p>${D2.MailTemplates.escape(l)}</p>`).join('') }) }); }
      catch (err) { console.error(`[משימון] החזרה לקולט — מייל ל${u.full_name}:`, err.message); }
    }
    to.push(u.full_name);
  }
  return { to };
}

/**
 * הקובץ של חשבונית מהמייל — רק לשורה שנפתחה בלוח: אותו ח.פ. כמו הספק של השורה, ולא חשבונית שכבר שויכה לקבלה אחרת.
 * כך אי אפשר לפתוח לפי מזהה בלבד קבצים מתיבות הדואר של עובדים אחרים. ‎null‎ — לא מתאימה.
 */
async function mailFile(actor, ref, id) {
  if (!allowed(actor)) throw new ToInvoiceError('רק מחלקת כספים ומנהל המערכת', { status: 403 });
  const row = rowOf(ref);
  if (!row?.it?.supplier?.code) throw new ToInvoiceError('השורה לא נמצאה בלוח התשלומים — לרענן את הלוח', { status: 404 });
  // גם שורה ששולמה (סגירת חשבוניות, ‎invoice-closing.js‎) — הבדיקה היא הספק (ח.פ.), לא השלב
  const m = MailInvoices.forRow(id, row.company, row.it.supplier.code, [row.ref, ...siblings(row).map((r) => r.ref)]);
  return m ? MailInvoices.file(m.id) : null;
}

module.exports = { allowed, supports, options, create, mailOptions, createFromMail, mailRowOf, linkExisting, mailFile, scan, verifyAllocation, suggestions, dealLink, waiting, draftsFor, siblings, paymentsOf, linkableOf, returnToInitiator, detailsOf, twinsOf, ToInvoiceError, MAP, ALLOCATION_FROM };
