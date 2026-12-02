'use strict';
/**
 * 🧾 "חשבונית ספק" — כפתור בלוח התשלומים (הוחלט 01–02.12.26; "אפיון — מעקב אישורים ותשלומים.md" סעיף 9).
 *
 * מי: רק מחלקת כספים / הנהלת חשבונות (‎PriorityAccess.isFinance‎) ומנהל מערכת. בינתיים — קבלות סחורה (חשבון חלקי — אחרי בדיקה).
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
 *   • משיכה שנכשלה אחרי שהחשבונית נוצרה — הטיוטא נשארת (אי אפשר למחוק דרך ה-API), וחוזרים עם הקישור אליה ועם הסיבה.
 *     הנספח נכשל — החשבונית בכל זאת נפתחת, עם הודעה.
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;
const Access = require('./priority-access');
const MailInvoices = require('./mail-invoices');

const ORG = 1;
const MAP = 'payments_to_invoice';   // { ref: { company, ivnum, docno, at, by } } — מצב פנימי (בקטלוג)
const TYPES = new Set(['receipt']);   // שלב ראשון

class ToInvoiceError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); }
}

/** מי רואה את הכפתור: מחלקת כספים / הנהלת חשבונות, ומנהל מערכת */
const allowed = (actor) => Boolean(actor && actor.type === 'user' && (Access.isAdmin(actor) || Access.isFinance(actor.id)));
/** אילו שורות: קבלות סחורה (בינתיים) */
const supports = (type) => TYPES.has(type);

const drafts = () => D.getSetting(MAP, {}) ?? {};
/** החשבוניות שנוצרו מהלוח — לתצוגה ליד השורה: ‎{ ref: { ivnum, link } }‎ */
function draftsFor(refs) {
  const all = drafts();
  const out = {};
  for (const ref of refs) {
    const d = all[ref];
    if (d) out[ref] = { ivnum: d.ivnum, link: Priority.docLink(d.company, 'PINVOICES', d.ivnum) };
  }
  return out;
}

const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const parse = (t) => { try { return JSON.parse(t) ?? {}; } catch { return {}; } };

/** שורה מהלוח עם הנתונים שלה. ‎null‎ — לא קיימת */
function rowOf(ref) {
  const row = D.get('SELECT ref, company, type, docno, stage, data FROM payment_items WHERE org_id = ? AND ref = ?', ORG, String(ref ?? ''));
  return row ? { ...row, it: parse(row.data) } : null;
}

/** בדיקות לפני הכל — זורק עם הודעה לעובד */
function check(actor, row) {
  if (!allowed(actor)) throw new ToInvoiceError('רק מחלקת כספים ומנהל המערכת יכולים ליצור חשבונית ספק מהלוח', { status: 403 });
  if (!row) throw new ToInvoiceError('השורה לא נמצאה בלוח התשלומים — לרענן את הלוח', { status: 404 });
  if (!supports(row.type)) throw new ToInvoiceError('בינתיים — רק קבלות סחורה. חשבון חלקי וחשבון עסקה — בקרוב', { status: 400 });
  if (row.stage !== 'open') throw new ToInvoiceError(`${row.docno} כבר לא ממתין לחשבונית (עבר לחשבונית או בוטל) — לרענן את הלוח`, { status: 409 });
  if (!row.it?.supplier?.code) throw new ToInvoiceError('חסר הספק של המסמך — לרענן את הלוח', { status: 409 });
}

/** הקבלות הפתוחות של אותו ספק באותה חברה (לשיוך כמה קבלות לחשבונית אחת), שעוד אין להן טיוטא. זו שנלחצה — ראשונה */
function siblings(row) {
  const made = drafts();
  return D.all("SELECT ref, company, type, docno, stage, data FROM payment_items WHERE org_id = ? AND company = ? AND stage = 'open'", ORG, row.company)
    .map((r) => ({ ...r, it: parse(r.data) }))
    .filter((r) => supports(r.type) && r.it?.supplier?.code === row.it.supplier.code && !r.it.linkedInvoice && (!made[r.ref] || r.ref === row.ref))
    .map((r) => ({ ref: r.ref, docno: r.docno, booknum: r.it.booknum ?? '', amount: Number(r.it.amount) || 0, date: r.it.date ?? '', currency: r.it.currency ?? '' }))
    .sort((a, b) => (a.ref === row.ref ? -1 : b.ref === row.ref ? 1 : String(a.date).localeCompare(String(b.date))));
}

/** כבר יש חשבונית לשורה (טיוטא שעוד מושכת אותה, או קישור בפריוריטי) — ‎{ ivnum, link }‎ או ‎null‎ */
async function existingOf(row) {
  if (row.it.linkedInvoice) return { ivnum: row.it.linkedInvoice, link: Priority.docLink(row.company, 'PINVOICES', row.it.linkedInvoice) };
  const prev = drafts()[row.ref];
  if (!prev) return null;
  const iv = await Priority.supplierInvoice(row.company, prev.ivnum).catch(() => null);
  return iv && iv.docs.includes(row.docno) ? { ivnum: iv.IVNUM, link: Priority.docLink(row.company, 'PINVOICES', iv.IVNUM) } : null;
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
  const first = rows.find((r) => r.ref === row.ref);
  const mails = MailInvoices.candidates(row.company, row.it.supplier.code, rows, first);
  const best = mails[0]?.strength === 'strong' ? mails[0] : null;
  const pre = new Set(best ? best.refs : []);
  pre.add(row.ref);
  return {
    supplier: { code: row.it.supplier.code, name: row.it.supplier.name ?? '' }, company: row.company,
    receipts: rows.map((r) => ({ ...r, checked: pre.has(r.ref) })),
    mails: mails.map((m) => ({ ...m, file: `/api/priority/payments/mail-invoice/${m.id}/file?ref=${encodeURIComponent(row.ref)}` })),
    mailId: best?.id ?? null,
    booknum: best?.number || '', suggest: row.it.booknum ?? ''
  };
}

/**
 * יצירה: ‎{ refs, booknum, mailId }‎ — הקבלות לשייך (תמיד כולל ‎ref‎), מספר החשבונית (או מהחשבונית מהמייל), והחשבונית מהמייל
 * (לנספחים). ‎{ ivnum, link, existing, attached, warning, docs }‎. זורק ‎ToInvoiceError‎ (‎status‎; ‎need: 'booknum'‎ כשחסר מספר;
 * ‎link‎ כשנוצרה טיוטא והמשיכה נכשלה).
 */
async function create(actor, ref, { refs, booknum, mailId } = {}) {
  const row = rowOf(ref);
  check(actor, row);
  const existing = await existingOf(row);
  if (existing) return { ...existing, existing: true };

  // הקבלות: זו שנלחצה, ועוד קבלות פתוחות של אותו ספק באותה חברה בלבד
  const allowedRefs = new Map(siblings(row).map((r) => [r.ref, r]));
  const want = [...new Set([row.ref, ...(Array.isArray(refs) ? refs.map(String) : [])])];
  const bad = want.filter((r) => !allowedRefs.has(r));
  if (bad.length) throw new ToInvoiceError(`אפשר לשייך רק קבלות פתוחות של אותו ספק באותה חברה (${bad.map((r) => r.split(':').pop()).join(', ')})`, { status: 400 });
  const docs = want.map((r) => allowedRefs.get(r));

  const mail = mailId ? MailInvoices.forRow(mailId, row.company, row.it.supplier.code, want) : null;
  const bn = String(booknum ?? '').trim() || String(mail?.doc_number ?? '').trim();
  if (!bn) throw new ToInvoiceError('מה מספר החשבונית של הספק?', { status: 428, need: 'booknum', suggest: String(row.it.booknum ?? '').trim() });

  let ivnum;
  try {
    ({ IVNUM: ivnum } = await Priority.createSupplierInvoice(row.company, { supname: row.it.supplier.code, booknum: bn, date: today() }));
  } catch (err) {
    throw new ToInvoiceError(`פריוריטי לא יצרה את החשבונית: ${err.message}`, { status: 502 });
  }
  const link = Priority.docLink(row.company, 'PINVOICES', ivnum);
  const map = drafts();
  for (const d of docs) map[d.ref] = { company: row.company, ivnum, docno: d.docno, at: D.nowIso(), by: actor.id };
  D.setSetting(MAP, map);
  for (const d of docs) {
    try {
      await Priority.pullToInvoice(row.company, ivnum, d.docno);
    } catch (err) {
      throw new ToInvoiceError(`נוצרה טיוטא ${ivnum}, אבל משיכת ${d.docno} נכשלה: ${err.message}. אפשר להשלים במסך בפריוריטי.`, { status: 502, link, ivnum });
    }
  }
  // 📎 קובץ החשבונית מהמייל — לנספחים
  let attached = false;
  let warning = '';
  if (mail) {
    MailInvoices.link(mail.id, row.ref);
    try {
      const f = await MailInvoices.file(mail.id);
      if (f) { await Priority.attachToInvoice(row.company, ivnum, { buf: f.buf, mime: f.mime, description: `חשבונית ${bn} (מהמייל)` }); attached = true; }
    } catch (err) {
      warning = `הקובץ מהמייל לא צורף לנספחים (${err.message}) — אפשר לצרף במסך.`;
    }
  }
  console.log(`[משימון] חשבונית ספק: ${docs.map((d) => d.docno).join(', ')} ← ${ivnum}${mail ? ` (מהמייל ${bn}${attached ? ', בנספחים' : ''})` : ''} (משתמש ${actor.id})`);
  return { ivnum, link, existing: false, attached, warning, docs: docs.map((d) => d.docno) };
}

/**
 * הקובץ של חשבונית מהמייל — רק לשורה שנפתחה בלוח: אותו ח.פ. כמו הספק של השורה, ולא חשבונית שכבר שויכה לקבלה אחרת.
 * כך אי אפשר לפתוח לפי מזהה בלבד קבצים מתיבות הדואר של עובדים אחרים. ‎null‎ — לא מתאימה.
 */
async function mailFile(actor, ref, id) {
  const row = rowOf(ref);
  check(actor, row);
  const m = MailInvoices.forRow(id, row.company, row.it.supplier.code, siblings(row).map((r) => r.ref));
  return m ? MailInvoices.file(m.id) : null;
}

module.exports = { allowed, supports, options, create, mailFile, draftsFor, siblings, ToInvoiceError, MAP };
