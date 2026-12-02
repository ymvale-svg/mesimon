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
 *   • משיכה שנכשלה אחרי שהחשבונית נוצרה — הטיוטא נשארת (אי אפשר למחוק דרך ה-API), וחוזרים עם הקישור אליה ועם הסיבה.
 *     הנספח נכשל — החשבונית בכל זאת נפתחת, עם הודעה.
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;
const Access = require('./priority-access');
const MailInvoices = require('./mail-invoices');
const SupplierPayments = require('./supplier-payments');
const SupplierIndex = require('./supplier-index');
const Approvals = require('./priority-approvals');
const D2 = require('../core');
const Mailer = require('../integrations').Mailer;

const ORG = 1;
const MAP = 'payments_to_invoice';   // { ref: { company, ivnum, docno, at, by } } — מצב פנימי (בקטלוג)
const TYPES = new Set(['receipt']);   // שלב ראשון

class ToInvoiceError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); }
}

/**
 * מי רואה את הכפתור: **מי שרואה את לוח התשלומים המלא** — כמו ‎report‎ ב-‎payments.js‎ (‎Access.can(actor, 'payments')‎): מנהל מערכת,
 * הנהלה (‎executive‎) ומחלקת כספים / הנהלת חשבונות. (באג 02.12.26: היה רק מנהל או מחלקה בשם "כספים" — ומשתמש הנהלת
 * החשבונות, שרואה את הלוח המלא כהנהלה, לא ראה את הכפתור.) מי שרואה רק את מה שיזם, או את המחלקה שלו — לא.
 */
const allowed = (actor) => Boolean(actor && actor.type === 'user' && (Access.isAdmin(actor) || Access.isFinance(actor.id) || Access.can(actor, 'payments')));
/** אילו שורות: קבלות סחורה (בינתיים) */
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
  const sup = row.it.supplier;
  const mails = MailInvoices.candidates(row.company, sup.code, rows, first);
  const best = mails[0]?.strength === 'strong' ? mails[0] : null;
  const pre = new Set(best ? best.refs : []);
  pre.add(row.ref);
  // חשבון ההוצאה מהפעם הקודמת של הספק — כמה שורות מפריוריטי, רק בלחיצה; לא זמין — בלי הצעה
  const expense = await Priority.lastExpenseAccount(row.company, sup.code).catch(() => null);
  // התשלומים של הספק (העברות והמחאות, מהדוח היומי) — לפי הסכום שבוחרים בחלון
  const since = new Date(Date.now() - 180 * 86400000).toISOString().slice(0, 10);
  const payments = D.all('SELECT ref, kind, check_no, gross, net, wtax, pay_date FROM supplier_payments WHERE company = ? AND supname = ? AND pay_date >= ? ORDER BY pay_date DESC LIMIT 40',
    row.company, sup.code, since);
  return {
    supplier: { code: sup.code, name: sup.name ?? '' }, company: row.company,
    receipts: rows.map((r) => ({ ...r, checked: pre.has(r.ref) })),
    mails: mails.map((m) => ({ ...m, file: `/api/priority/payments/mail-invoice/${m.id}/file?ref=${encodeURIComponent(row.ref)}` })),
    mailId: best?.id ?? null,
    booknum: best?.number || '', suggest: row.it.booknum ?? '', date: best?.date || '',
    details: detailsOf(sup.name || sup.code),
    expense, payments, tol: SupplierPayments.TOL, allocationFrom: ALLOCATION_FROM,
    twins: twinsOf(row)
  };
}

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
async function create(actor, ref, { refs, booknum, mailId, date, details, account } = {}) {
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
  D.setSetting(MAP, map);
  for (const d of docs) {
    try {
      await Priority.pullToInvoice(row.company, ivnum, d.docno);
    } catch (err) {
      throw new ToInvoiceError(`נוצרה טיוטא ${ivnum}, אבל משיכת ${d.docno} נכשלה: ${err.message}. אפשר להשלים במסך בפריוריטי.`, { status: 502, link, ivnum });
    }
  }
  // חשבון ההוצאה (מהפעם הקודמת, או מה שנבחר בחלון) — לכל השורות
  let warning = '';
  const acc = String(account ?? '').trim();
  if (acc) {
    try { await Priority.setInvoiceAccount(row.company, ivnum, acc); }
    catch (err) { warning = `חשבון ההוצאה ${acc} לא נרשם (${err.message}) — לבחור במסך. `; }
  }
  // 📎 קובץ החשבונית מהמייל — לנספחים
  let attached = false;
  if (mail) {
    MailInvoices.link(mail.id, row.ref);
    try {
      const f = await MailInvoices.file(mail.id);
      if (f) { await Priority.attachToInvoice(row.company, ivnum, { buf: f.buf, mime: f.mime, description: `חשבונית ${bn} (מהמייל)` }); attached = true; }
    } catch (err) {
      warning += `הקובץ מהמייל לא צורף לנספחים (${err.message}) — אפשר לצרף במסך.`;
    }
  }
  console.log(`[משימון] חשבונית ספק: ${docs.map((d) => d.docno).join(', ')} ← ${ivnum}${mail ? ` (מהמייל ${bn}${attached ? ', בנספחים' : ''})` : ''} (משתמש ${actor.id})`);
  return { ivnum, link, existing: false, attached, warning, docs: docs.map((d) => d.docno) };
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
  const row = rowOf(ref);
  check(actor, row);
  const m = MailInvoices.forRow(id, row.company, row.it.supplier.code, siblings(row).map((r) => r.ref));
  return m ? MailInvoices.file(m.id) : null;
}

module.exports = { allowed, supports, options, create, mailFile, draftsFor, siblings, returnToInitiator, detailsOf, twinsOf, ToInvoiceError, MAP, ALLOCATION_FROM };
