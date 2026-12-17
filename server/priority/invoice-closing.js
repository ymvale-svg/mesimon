'use strict';
/**
 * 🔗 סגירת חשבוניות — ישיבה 03.12.26 ("אפיון — מעקב אישורים ותשלומים.md" סעיף 14; התכנית אושרה 03.12.26).
 *
 * קבלת סחורה / חשבון חלקי ← תשלום (BT / CH) ← **חשבונית ספק**. לוח התשלומים — לשלם; **המסך הזה — לסגור** את הפער היחיד:
 * תשלום שיצא ואין עליו חשבונית ספק. **בלי כפילות** — כל מסמך במסך אחד: עד שהתשלום ודאי — בלוח ("נראה ששולם" נשאר שם עד "שולם");
 * תשלום ודאי בלי חשבונית — כאן.
 *
 *   • **מה בו** (‎rows‎): תשלום שנפתח מהלוח ונסגר בפריוריטי (‎board‎), או "שולם" ביד (‎manual‎) — ואין חשבונית ספק.
 *     **ועוד הצעות** (06.12.26): שורה שנמצא לה תשלום באותו סכום (‎guess‎, מההעברות וההמחאות מתחילת 2026) — "שולם ✅" לאשר. לכל שורה: התשלום
 *     (המספר והתאריך), **חשבונית מהמייל** של אותו ח.פ. שמתאימה (‎MailInvoices‎ — כפתור בשורה שפותח את חלון "חשבונית ספק" מלא),
 *     טיוטא שכבר נפתחה, ומצב התזכורת לספק. בלי שום פנייה לפריוריטי. אין פאנל "הצעות סגירה" — ההצעה בשורה.
 *   • **תזכורת לספק** (‎nagRound‎): תשלום שעד ה-25 לחודש (‎invoiceNag.day‎) אין לו חשבונית — מייל לספק: התאריך, הסכום, הפרויקט,
 *     **מס' ההמחאה** (בהמחאה; בהעברה — בלי מספר אסמכתא), **מאיזה חשבון שולם**, וחתימה עם שם החברה
 *     (כפי שצריך להופיע בחשבונית). **מתיבת האינבויס** (‎mailbox‎), ואם אינה מחוברת — מתיבת העובד שבהגדרה עם "השב" לאינבויס, ואחרת
 *     משרת הדואר. **כל יומיים** (‎everyDays‎), בימי עבודה, עד שהחשבונית מגיעה (נקשרה / נפתחה טיוטא / הגיעה במייל) — ואז מפסיקים לבד.
 *     מייל אחד לספק, באותו שרשור. אחרי ‎maxTimes‎ — "לטפל ביד". **כבוי עד שמנהל המערכת מפעיל.** "לשלוח" מהשורה — גם כשכבוי.
 *   • **אין מייל בכרטיס** ← "להוסיף מייל" ← נשמר **בכרטיס הספק בפריוריטי** (‎Priority.setSupplierEmail‎); חברה שאינה פתוחה לכתיבה /
 *     פריוריטי סירבה — נשמר רק כאן, ואומרים.
 *   • "בוקר טוב — סגירת חשבוניות" — **בוטל** (03.12.26): המסך הוא הדשבורד של הכספים.
 * מי: מי שרואה את הלוח המלא (‎ToInvoice.allowed‎ — כספים / הנהלת חשבונות, הנהלה, מנהל מערכת).
 */
const D = require('../core').Db;
const T = require('../core').MailTemplates;
const W = require('../core').Workdays;
const Priority = require('../integrations').Priority;
const Mailer = require('../integrations').Mailer;
const Gmail = require('../integrations').Gmail;
const Settings = require('./priority-settings');
const ToInvoice = require('./to-invoice');
const MailInvoices = require('./mail-invoices');
const Unbilled = require('./unbilled');
const SupplierIndex = require('./supplier-index');

const ORG = 1;
const NAG = 'payments_invoice_nag';        // { "חברה:ספק": { count, last, sent: [יום], to, threadId, stopped, stoppedBy, missing } } — מצב פנימי
const PAY_MAP = 'payments_to_payment';     // התשלומים שנפתחו מהלוח (‎to-payment.js‎ — לא מייבאים אותו: הוא נשען על ‎to-invoice‎)
const INV_MAP = 'payments_to_invoice';     // טיוטות חשבונית ספק מהלוח (‎to-invoice.js‎)
const GRACE_DAYS = 7;                      // תשלום מ-20 בחודש — לא מנדנדים כבר ב-25 שלו, אלא ב-25 של החודש הבא

class ClosingError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); }
}

const json = (s, fb) => { try { return JSON.parse(s) ?? fb; } catch { return fb; } };
const dmy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '');
const money = (n) => `₪${Number(n ?? 0).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const todayIL = () => W.todayIL();
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
const isWorkday = (day) => W.weekdayOf(day) !== 5 && W.weekdayOf(day) !== 6;
const companyName = (code) => Settings.companies().find((c) => c.code === code)?.name ?? code;
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e ?? '').trim());

/** ההגדרות (‎invoiceNag‎ בהגדרות משימון פריוריטי), עם ברירות המחדל */
function config() {
  const d = Settings.defaults() ?? {};
  return { ...Settings.DEFAULTS.invoiceNag, ...(d.invoiceNag ?? {}) };
}

const states = () => D.getSetting(NAG, {}) ?? {};
const saveState = (key, s) => { const all = states(); if (s) all[key] = s; else delete all[key]; D.setSetting(NAG, all); };

// ---------------------------------------------------------------------------
// השורות
// ---------------------------------------------------------------------------

/**
 * כל תשלום ודאי שאין לו חשבונית ספק — מהמסד (‎payment_items‎), בלי פריוריטי: נפתח מהלוח ונסגר (‎board‎), או "שולם" ביד (‎manual‎).
 * "נראה ששולם" (‎guess‎) — לא כאן: נשאר בלוח עד "שולם". ‎companies‎ — החברות שמותר לראות (ריק — כולן).
 */
function paidRows(companies = null) {
  const drafts = D.getSetting(INV_MAP, {}) ?? {};
  const board = D.getSetting(PAY_MAP, {}) ?? {};
  return D.all(`SELECT * FROM payment_items WHERE org_id = ?
    AND ((stage = 'open' AND paid_how = 'board') OR (stage = 'paid' AND paid_how = 'manual'))`, ORG)
    .map((r) => ({ r, it: json(r.data, null) }))
    .filter(({ r, it }) => it?.ref && it.supplier?.code && !it.linkedInvoice && !json(r.invoices, []).length && (!companies || companies.includes(r.company)))
    .map(({ r, it }) => {
      const info = json(r.paid_info, {});
      const b = board[r.ref];
      return {
        ...it, ref: r.ref, stage: r.stage, paidAt: r.paid_at || b?.paidAt || '', paymentRef: r.payment_ref || b?.ivnum || '', paidHow: r.paid_how,
        payKind: info.kind || (b?.kind === 'ch' ? 'CH' : b?.kind === 'bt' ? 'BT' : ''), cashname: b?.cashname || '',
        draft: drafts[r.ref] ? { ivnum: drafts[r.ref].ivnum, link: Priority.docLink(r.company, 'PINVOICES', drafts[r.ref].ivnum) } : null
      };
    });
}

/**
 * 💡 הצעות סגירה (06.12.26 — "טרם שולם" מוצלב מול ההעברות וההמחאות מתחילת 2026): שורה בלוח שנמצא לה תשלום באותו סכום (‎guess‎) ואין
 * לה חשבונית ספק. בלוח היא כבר "שולם" (ירוקה, לא ב"טרם שולם"); כאן — **הצעה**: "שולם ✅" מאשר (‎confirmPaid‎ ← ‎manual‎, ונשארת כאן
 * עד החשבונית), "שיוך אחר" — לתקן. בלי תזכורת לספק עד האישור.
 */
function proposalRows(companies = null) {
  const drafts = D.getSetting(INV_MAP, {}) ?? {};
  return D.all("SELECT * FROM payment_items WHERE org_id = ? AND stage = 'open' AND paid_how = 'guess' AND payment_ref <> ''", ORG)
    .map((r) => ({ r, it: json(r.data, null) }))
    .filter(({ r, it }) => it?.ref && it.supplier?.code && !it.linkedInvoice && !json(r.invoices, []).length && (!companies || companies.includes(r.company)))
    .map(({ r, it }) => {
      const info = json(r.paid_info, {});
      return {
        ...it, ref: r.ref, stage: r.stage, paidAt: r.paid_at || '', paymentRef: r.payment_ref, paidHow: 'guess', proposal: true,
        ambiguous: Boolean(info.ambiguous), exVat: Boolean(info.exVat), payKind: info.kind || (/^CH/i.test(r.payment_ref) ? 'CH' : /^BT/i.test(r.payment_ref) ? 'BT' : ''), cashname: '',
        draft: drafts[r.ref] ? { ivnum: drafts[r.ref].ivnum, link: Priority.docLink(r.company, 'PINVOICES', drafts[r.ref].ivnum) } : null
      };
    });
}

const groupKey = (it) => `${it.company}:${it.supplier.code}`;
function groups(rows) {
  const m = new Map();
  for (const it of rows) { const k = groupKey(it); if (!m.has(k)) m.set(k, []); m.get(k).push(it); }
  return m;
}

/** חשבונית מהמייל (אותו ח.פ.) שמכסה בוודאות את השורה — ‎{ ref: mail }‎. הגיעה ← הצעת סגירה, ומפסיקים לנדנד */
function mailHits(list) {
  const out = {};
  const g = list.map((it) => ({ ref: it.ref, booknum: it.booknum ?? '', amount: Number(it.amount) || 0 }));
  for (const first of g) {
    if (out[first.ref]) continue;
    const ms = MailInvoices.candidates(list[0].company, list[0].supplier.code, g, first).filter((m) => m.strength === 'strong' && m.refs.includes(first.ref));
    const m = ms[0];
    if (!m) continue;
    const it = list.find((x) => x.ref === first.ref);
    // חשבונית ישנה מהתשלום בהרבה — כנראה של משהו אחר (חשבונית מס מגיעה אחרי התשלום, או קצת לפני)
    if (it?.paidAt && m.date && daysBetween(m.date, it.paidAt) > 60) continue;
    for (const ref of m.refs) out[ref] ??= { id: m.id, number: m.number, total: m.total, date: m.date, file: `/api/priority/payments/mail-invoice/${m.id}/file?ref=${encodeURIComponent(ref)}` };
  }
  return out;
}

/**
 * מתי מתחילים לנדנד על תשלום: ה-‎day‎ (25) הראשון שבא לפחות ‎GRACE_DAYS‎ אחרי התשלום. תשלום מה-15 ← ה-25 של אותו חודש;
 * מה-20 ← ה-25 של החודש הבא.
 */
function nagStart(paidAt, day = 25) {
  if (!/^\d{4}-\d{2}-\d{2}/.test(String(paidAt ?? ''))) return '';
  const min = W.addDays(String(paidAt).slice(0, 10), GRACE_DAYS);
  const dd = String(Math.min(28, Math.max(1, Number(day) || 25))).padStart(2, '0');
  let cand = `${min.slice(0, 8)}${dd}`;
  if (cand < min) {
    const d = new Date(`${min.slice(0, 7)}-01T12:00:00Z`);
    d.setUTCMonth(d.getUTCMonth() + 1);
    cand = `${d.toISOString().slice(0, 8)}${dd}`;
  }
  return cand;
}

/** המצב של התזכורת לקבוצה (ספק בחברה), לתצוגה: ‎{ key, count, last, next, stopped, missing }‎ */
function nagView(key, due, cfg, today) {
  const s = states()[key] ?? {};
  let next = '';
  if (!s.stopped && due.length) {
    const start = due.map((it) => nagStart(it.paidAt, cfg.day)).filter(Boolean).sort()[0] ?? '';
    next = s.last ? W.addDays(s.last, cfg.everyDays) : start;
    if (next && next < today) next = today;
    while (next && !isWorkday(next)) next = W.addDays(next, 1);
  }
  // בלי כתובת המייל — לא מציגים אותה בשורה (03.12.26)
  return { key, count: s.count ?? 0, last: s.last ?? '', next: cfg.enabled ? next : '', stopped: s.stopped ?? '', missing: Boolean(s.missing) };
}

/**
 * השורות למסך "סגירת חשבוניות", מסודרות מהתשלום הישן לחדש: תשלום ודאי בלי חשבונית, ו**הצעות** (‎proposal‎ — תשלום באותו סכום,
 * לאישור). ‎nag‎ — מצב התזכורת לספק (רק על תשלום ודאי).
 */
function rows(companies = null, today = todayIL()) {
  const cfg = config();
  const docs = [...paidRows(companies), ...proposalRows(companies)];
  // 🧾 ועוד כל תשלום בלי חשבונית ספק מהדוח (הוראות קבע, העברות, המחאות — ‎unbilled.js‎, סעיף 15); מה שכבר בשורה של מסמך — לא פעמיים
  const skip = new Set(docs.flatMap((it) => String(it.paymentRef ?? '').split(',').map((x) => x.trim()).filter(Boolean)));
  const drafts = D.getSetting(INV_MAP, {}) ?? {};
  const all = [...docs, ...Unbilled.rows(companies, { skip, drafts, link: (c, iv) => Priority.docLink(c, 'PINVOICES', iv) })];
  const items = [];
  for (const [key, list] of groups(all)) {
    const hits = mailHits(list);
    // תזכורת לספק — רק על תשלום של מסמך מהלוח (על הוראת קבע / העברה בלי מסמך — עוד לא הוחלט)
    const due = list.filter((it) => !hits[it.ref] && !it.draft && !it.proposal && !it.unbilled);
    const nag = nagView(key, due, cfg, today);
    for (const it of list) {
      items.push({ ...it, days: it.paidAt ? Math.max(0, daysBetween(it.paidAt, today)) : null, mailInvoice: hits[it.ref] ?? null, nag: { ...nag, on: due.includes(it) } });
    }
  }
  items.sort((a, b) => (a.paidAt || '9999').localeCompare(b.paidAt || '9999') || a.supplier.name.localeCompare(b.supplier.name, 'he'));
  return items;
}

const INBOX_DAYS = 90;
/**
 * 📥 צד שמאל של המסך (סעיף 15, 10.12.26): **חשבוניות המס** (17.12.26 — חשבון תקופתי / עסקה לא מוצג) מתיבת האינבויס (‎mail_accounts.purpose = 'invoices'‎) שעוד לא נפתחה מהן חשבונית
 * ספק — לגרירה לשורה. לכל אחת — הספק לפי הח.פ. (רק בחברות שמותר לראות). ‎[{ id, number, total, net, date, filename, vat, suppliers,
 * file }]‎, החדשה ראשונה. ‎companies‎ — ‎null‎: כולן.
 */
function inbox(companies = null, now = D.nowIso()) {
  const since = new Date(Date.parse(now) - INBOX_DAYS * 86400000).toISOString();
  return D.all(`SELECT m.id, m.doc_number, m.total, m.net, m.doc_date, m.filename, m.vat, m.created_at FROM mail_goods_docs m
    JOIN mail_accounts a ON a.id = m.box AND a.purpose = ?
    WHERE m.kind = 'invoice' AND m.linked_ref = '' AND (m.tax_invoice IS NULL OR m.tax_invoice = 1) AND m.created_at >= ? ORDER BY m.created_at DESC LIMIT 200`, Gmail.INVOICES ?? 'invoices', since)
    .map((m) => ({
      id: m.id, number: m.doc_number, total: m.total, net: m.net, date: m.doc_date, filename: m.filename, vat: m.vat, at: m.created_at,
      suppliers: SupplierIndex.byVat(m.vat).filter((x) => !companies || companies.includes(x.company)),
      file: `/api/priority/payments/closing/inbox/${m.id}/file`
    }));
}

/** הקובץ של חשבונית מהאינבויס — רק מתיבת האינבויס (לא מתיבות המייל של העובדים). ‎null‎ — לא משם */
async function inboxFile(id) {
  const m = D.get(`SELECT m.id FROM mail_goods_docs m JOIN mail_accounts a ON a.id = m.box AND a.purpose = ? WHERE m.id = ? AND m.kind = 'invoice'`, Gmail.INVOICES ?? 'invoices', Number(id));
  return m ? MailInvoices.file(m.id) : null;
}

/** ההגדרות לתצוגה בראש המסך */
function nagInfo() {
  const cfg = config();
  const from = senderOf(cfg);
  return { enabled: Boolean(cfg.enabled), mailbox: cfg.mailbox, day: cfg.day, everyDays: cfg.everyDays, maxTimes: cfg.maxTimes, via: from?.via ?? '', from: from?.email ?? '' };
}

// ---------------------------------------------------------------------------
// התזכורת לספק
// ---------------------------------------------------------------------------

/** תיבת Gmail מחוברת לפי הכתובת (תיבה ראשית או נוספת של עובד כלשהו) — הידית שלה, או ‎null‎ */
function boxByEmail(email) {
  const e = String(email ?? '').trim().toLowerCase();
  if (!e) return null;
  const main = D.get("SELECT c.user_id FROM mail_connections c JOIN users u ON u.id = c.user_id WHERE lower(c.email) = ? AND u.status = 'active'", e);
  if (main) return Gmail.handle(main.user_id);
  const extra = D.get("SELECT a.user_id, a.id FROM mail_accounts a JOIN users u ON u.id = a.user_id WHERE lower(a.email) = ? AND u.status = 'active'", e);
  return extra ? Gmail.handle(extra.user_id, extra.id) : null;
}

/**
 * מאיפה שולחים: ‎{ via: 'mailbox' | 'user' | 'smtp', who, email, name }‎, או ‎null‎ — אין דרך.
 * תיבת האינבויס מחוברת ← ממנה. אחרת — העובד שבהגדרה (תיבה עם הרשאת שליחה), עם "השב" לאינבויס. אחרת — שרת הדואר, עם "השב" לאינבויס.
 */
function senderOf(cfg = config()) {
  const box = boxByEmail(cfg.mailbox);
  if (box != null && Gmail.canSend(box)) return { via: 'mailbox', who: box, email: cfg.mailbox, name: '' };
  const u = cfg.senderUserId ? D.get("SELECT id, full_name FROM users WHERE id = ? AND status = 'active'", Number(cfg.senderUserId)) : null;
  const conn = u ? Gmail.connectionOf(u.id) : null;
  if (u && conn?.email && Gmail.canSend(u.id)) return { via: 'user', who: u.id, email: conn.email, name: u.full_name };
  if (Mailer.isEnabled()) return { via: 'smtp', who: null, email: '', name: '' };
  return null;
}

const KIND_LABEL = { BT: 'העברה בנקאית', CH: 'המחאה' };
/**
 * מספר ההמחאה — רק בהמחאה (‎CH‎). בהעברה (‎BT‎) — בלי מספר אסמכתא (06.12.26: עד שיתברר באיזה שדה היא; ‎BOOKNUM‎ ריק ב-BT). ‎sendNag‎ ממלא
 */
const chequeNum = (it) => (it.payKind === 'CH' ? it.chequeNum || '' : '');

/**
 * המייל לספק — כל התשלומים שלו באותה חברה שעוד אין להם חשבונית: תאריך, סכום, פרויקט, מס' ההמחאה (בהמחאה), ומאיזה חשבון שולם
 * (‎bank‎ — מהתשלום בפריוריטי, ‎sendNag‎ ממלא). בהעברה — בלי מספר אסמכתא. בלי מספר התשלום שלנו — לספק הוא לא אומר כלום. חתימה: הנהלת החשבונות + שם החברה.
 */
function nagMessage(list, { count = 0, mailbox = '' } = {}) {
  const it0 = list[0];
  const company = companyName(it0.company);
  const total = list.reduce((s, it) => s + (Number(it.amount) || 0), 0);
  const subject = `${count ? `תזכורת ${count + 1}: ` : ''}טרם התקבלה חשבונית מס על תשלום — ${company}`;
  const facts = (it) => [['תאריך', dmy(it.paidAt) || '—'], ['סכום', money(it.amount)], ['פרויקט', it.project?.name || ''],
    ["מס' ההמחאה", chequeNum(it)], ['שולם מחשבון', it.bank || '']].filter(([, v]) => v);
  const cheques = list.some((it) => chequeNum(it));
  const head = ['תאריך', 'סכום', 'פרויקט', ...(cheques ? ["מס' ההמחאה"] : []), 'שולם מחשבון'];
  const rowsOf = list.map((it) => [dmy(it.paidAt) || '—', money(it.amount), it.project?.name || '', ...(cheques ? [chequeNum(it)] : []), it.bank || '']);
  const where = mailbox ? `נא לשלוח את חשבונית המס לכתובת ${mailbox} (אפשר בתשובה למייל הזה).` : 'נא לשלוח את חשבונית המס בתשובה למייל הזה.';
  const intro = list.length === 1 ? 'בוצע אליכם תשלום, וטרם התקבלה בגינו חשבונית מס:'
    : `בוצעו אליכם ${list.length} תשלומים, בסך ${money(total)}, וטרם התקבלה בגינם חשבונית מס:`;
  const sign = ['בתודה,', 'הנהלת החשבונות', company];
  const td = 'style="border-bottom:1px solid #f1f5f9"';
  const table = list.length === 1
    ? `<table role="presentation" cellpadding="6" style="border-collapse:collapse;font-size:14px;margin:0 0 12px;">${facts(it0).map(([k, v]) => `<tr><td style="color:#475569">${T.escape(k)}</td><td><b>${T.escape(v)}</b></td></tr>`).join('')}</table>`
    : `<table role="presentation" cellpadding="6" style="border-collapse:collapse;font-size:14px;margin:0 0 12px;">
      <tr>${head.map((h) => `<th style="text-align:right;color:#475569;border-bottom:1px solid #e2e8f0">${T.escape(h)}</th>`).join('')}</tr>
      ${rowsOf.map((r) => `<tr>${r.map((v) => `<td ${td}>${T.escape(v)}</td>`).join('')}</tr>`).join('')}</table>`;
  const html = T.shell({
    title: subject,
    bodyHtml: `<p style="margin:0 0 12px;">שלום רב,</p><p style="margin:0 0 12px;">${T.escape(intro)}</p>${table}
      <p style="margin:0 0 12px;font-weight:700;">${T.escape(where)}</p><p style="margin:0;">${sign.slice(0, 2).map(T.escape).join('<br>')}<br><b>${T.escape(company)}</b></p>`,
    footerHtml: ''
  });
  const lines = list.length === 1 ? facts(it0).map(([k, v]) => `${k}: ${v}`) : rowsOf.map((r) => r.filter(Boolean).join(' · '));
  const text = ['שלום רב,', intro, lines.join('\n'), where, sign.join('\n')].join('\n\n');
  return { subject, html, text };
}

/**
 * מהתשלום בפריוריטי (לפי המספר שלו): מספר ההמחאה (רק בהמחאה), ומאיזה חשבון שולם. אין מספר או לא נמצא — החשבון לפי הקוד
 * שנשמר בפתיחה מהלוח (‎cashname‎ ← התיאור מהתשלומים האחרונים).
 */
async function withPayDocs(list) {
  const cache = new Map();
  const out = [];
  for (const it of list) {
    const kind = it.payKind === 'CH' ? 'ch' : 'bt';
    const doc = it.paymentRef ? await Priority.paymentRefInfo(it.company, kind, it.paymentRef).catch(() => null) : null;
    const cashname = doc?.cashname || it.cashname || '';
    let des = doc?.cashdes || '';
    if (!des && cashname) {
      const k = `${it.company}:${kind}`;
      if (!cache.has(k)) cache.set(k, await Priority.paymentBanks(it.company, kind).catch(() => []));
      des = cache.get(k).find((x) => x.cashname === cashname)?.des ?? '';
    }
    out.push({ ...it, chequeNum: kind === 'ch' ? doc?.booknum || '' : '', bank: cashname ? (des ? `${des} (${cashname})` : cashname) : '' });
  }
  return out;
}

/** הכתובת של הספק: מה שהוקלד במסך, ואחרת מכרטיס הספק בפריוריטי (המייל בכרטיס, או של איש הקשר) */
async function supplierEmail(it, s) {
  if (s.email) return s.email;
  const c = await Priority.supplierContact(it.company, it.supplier.code).catch(() => null);
  return [c?.email, c?.contact?.email].find(validEmail) ?? '';
}

/** שליחה אחת לקבוצה. ‎{ sent, to }‎, או ‎{ sent: false, error }‎ */
async function sendNag(key, list, { by = null, day = todayIL() } = {}) {
  const cfg = config();
  const s = { ...(states()[key] ?? {}) };
  const to = await supplierEmail(list[0], s);
  if (!to) { saveState(key, { ...s, missing: true }); return { sent: false, error: 'אין מייל בכרטיס הספק — "להוסיף מייל" בשורה' }; }
  const from = senderOf(cfg);
  if (!from) return { sent: false, error: 'אין מאיפה לשלוח: תיבת האינבויס לא מחוברת למשימון, ואין שרת דואר' };
  const m = nagMessage(await withPayDocs(list), { count: s.count ?? 0, mailbox: cfg.mailbox });
  const msg = { to, toName: list[0].supplier.name || '', subject: m.subject, html: m.html, text: m.text,
    ...(cfg.mailbox && from.via !== 'mailbox' ? { replyTo: cfg.mailbox, replyToName: 'הנהלת החשבונות' } : {}) };
  let threadId = s.threadId ?? null;
  try {
    if (from.via === 'smtp') await Mailer.send(msg);
    else {
      const out = await Gmail.send(from.who, Mailer.buildMessage({ ...msg, from: from.email, fromName: from.name || `הנהלת החשבונות — ${companyName(list[0].company)}` }).raw, { threadId });
      threadId = out?.threadId ?? threadId;
    }
  } catch (err) {
    console.error(`[משימון] סגירת חשבוניות — תזכורת ל${list[0].supplier.name}:`, err.message);
    return { sent: false, error: `השליחה נכשלה: ${err.message}` };
  }
  const count = (s.count ?? 0) + 1;
  const stopped = count >= cfg.maxTimes ? 'max' : '';
  saveState(key, { ...s, count, last: day, sent: [...(s.sent ?? []), day].slice(-30), to, threadId, missing: false, refs: list.map((it) => it.ref), ...(stopped ? { stopped } : {}), ...(by ? { lastBy: by } : {}) });
  console.log(`[משימון] סגירת חשבוניות: תזכורת ${count} ל${list[0].supplier.name} (${list.length} תשלומים)${stopped ? ' — הגיע למקסימום' : ''}`);
  return { sent: true, to, count };
}

/** הקבוצות שעוד מחכות לחשבונית — רק השורות שאין להן חשבונית מהמייל או טיוטא */
function dueGroups(companies = null) {
  const out = new Map();
  for (const [key, list] of groups(paidRows(companies))) {
    const hits = mailHits(list);
    const due = list.filter((it) => !hits[it.ref] && !it.draft);
    if (due.length) out.set(key, due);
  }
  return out;
}

/**
 * הסבב היומי (מהשלב השני של לוח התשלומים, פעם ביום): לכל ספק שהגיע זמנו — תזכורת אחת. רק כשהופעל בהגדרות, ורק בימי עבודה.
 * מחזיר כמה נשלחו.
 */
async function nagRound({ today = todayIL() } = {}) {
  const cfg = config();
  if (!cfg.enabled || !isWorkday(today)) return 0;
  let sent = 0;
  const live = dueGroups();
  // ספק שכבר הכול אצלו סגור — מנקים את המצב (אם יחזור — מתחילים מחדש)
  const all = states();
  for (const key of Object.keys(all)) if (!live.has(key)) delete all[key];
  D.setSetting(NAG, all);
  for (const [key, list] of live) {
    const s = all[key] ?? {};
    if (s.stopped) continue;
    const ready = list.filter((it) => { const st = nagStart(it.paidAt, cfg.day); return st && st <= today; });
    if (!ready.length) continue;
    if (s.last && W.addDays(s.last, cfg.everyDays) > today) continue;
    const r = await sendNag(key, ready, { day: today });
    if (r.sent) sent += 1;
  }
  return sent;
}

const allowed = (actor) => ToInvoice.allowed(actor);
function guard(actor) {
  if (!allowed(actor)) throw new ClosingError('רק מחלקת כספים / הנהלת החשבונות ומנהל המערכת', { status: 403 });
}

/**
 * פעולה מהמסך על התזכורת של ספק: ‎send‎ — עכשיו (גם כשהאוטומטי כבוי); ‎email‎ — "להוסיף מייל": נשמר **בכרטיס הספק בפריוריטי**, וגם כאן
 * (לתזכורות). פריוריטי סירבה / החברה לא פתוחה לכתיבה — רק כאן, עם ‎warning‎. ‎stop‎ / ‎resume‎ — נשארו בשרת (אין כפתור במסך).
 */
async function nagAction(actor, key, { action, email } = {}) {
  guard(actor);
  const k = String(key ?? '');
  const list = dueGroups().get(k);
  const s = { ...(states()[k] ?? {}) };
  if (action === 'email') {
    const e = String(email ?? '').trim().toLowerCase();
    if (!validEmail(e)) throw new ClosingError(`כתובת מייל לא תקינה: "${e}"`, { status: 400 });
    // רק ספק שיש לו שורה ברשימה — המפתח מגיע מהדפדפן, וכרטיס ספק אחר בפריוריטי לא נוגעים בו
    if (!groups(paidRows()).has(k)) throw new ClosingError('הספק לא נמצא ברשימה — לרענן את המסך', { status: 404 });
    const [company, supname] = [k.slice(0, k.indexOf(':')), k.slice(k.indexOf(':') + 1)];
    let warning = '';
    try { await Priority.setSupplierEmail(company, supname, e); }
    catch (err) {
      console.error(`[משימון] סגירת חשבוניות — מייל בכרטיס הספק ${supname} (${company}):`, err.message);
      warning = 'לא נשמר בכרטיס הספק בפריוריטי — נשמר רק במשימון, לתזכורות';
    }
    saveState(k, { ...s, email: e, missing: false });
    return { key: k, saved: warning ? 'local' : 'priority', ...(warning ? { warning } : {}) };
  }
  if (action === 'stop' || action === 'resume') {
    saveState(k, action === 'stop' ? { ...s, stopped: 'manual', stoppedBy: actor.id } : { ...s, stopped: '', stoppedBy: null, count: s.stopped === 'max' ? 0 : s.count ?? 0 });
    return { key: k, stopped: action === 'stop' };
  }
  if (action !== 'send') throw new ClosingError('פעולה לא מוכרת', { status: 400 });
  if (!list?.length) throw new ClosingError('אין לספק הזה תשלום שמחכה לחשבונית — לרענן את המסך', { status: 404 });
  const r = await sendNag(k, list, { by: actor.id });
  if (!r.sent) throw new ClosingError(r.error, { status: 409 });
  return { key: k, sent: true, count: r.count };
}

module.exports = { rows, inbox, inboxFile, paidRows, proposalRows, nagInfo, nagStart, nagMessage, nagRound, nagAction, senderOf, allowed, ClosingError, NAG };
