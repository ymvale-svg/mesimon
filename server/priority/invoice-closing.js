'use strict';
/**
 * 🔗 סגירת חשבוניות — ישיבה 03.12.26 ("אפיון — מעקב אישורים ותשלומים.md" סעיף 13).
 *
 * "השילוש הקדוש": קבלת סחורה / חשבון חלקי / חשבון עסקה ← תשלום (BT / CH) ← **חשבונית ספק**. הרבה תשלומים יוצאים לפני שיש חשבונית מס
 * (על בסיס מזומן, "חשבון עסקה" אצלנו), ואחר כך אף אחד לא מביא את החשבונית. לוח התשלומים — לשלם; **המסך הזה — לסגור**.
 *
 *   • **מה בו** (‎rows‎): כל מסמך ששולם ואין לו חשבונית ספק — שולם מהלוח (‎board‎), "נראה ששולם" לפי סכום (‎guess‎), או "שולם" ביד
 *     (‎manual‎). לכל שורה: התשלום (מתי, איזה), כמה ימים עברו, **חשבונית מהמייל** של אותו ח.פ. שמתאימה (‎MailInvoices‎ — "הצעת סגירה"),
 *     טיוטת חשבונית ספק שכבר נפתחה, ומצב התזכורת לספק. בלי שום פנייה לפריוריטי.
 *   • **תזכורת לספק** (‎nagRound‎, "לנדנד"): מסמך ששולם ועד ה-25 לחודש (‎invoiceNag.day‎) אין לו חשבונית — מייל לספק: "בוצעה העברה
 *     בתאריך … על סך … בגין פרויקט …, אסמכתא …; טרם התקבלה חשבונית מס — נא לשלוח לכתובת האינבויס". **מתיבת האינבויס** (‎mailbox‎ —
 *     תיבת Gmail מחוברת במשימון), ואם אינה מחוברת — מתיבת העובד שבהגדרה עם "השב" לאינבויס, ואחרת משרת הדואר. **כל יומיים** (‎everyDays‎),
 *     בימי עבודה, עד שהחשבונית מגיעה: נקשרה בפריוריטי / נפתחה לה טיוטא מהלוח / **הגיעה חשבונית מהמייל של אותו ח.פ. שמתאימה** — ואז
 *     מפסיקים לבד. מייל אחד לספק (כל התשלומים שלו באותה חברה), באותו שרשור. אחרי ‎maxTimes‎ — מפסיקים, ומופיע בסיכום הבוקר "לטפל ביד".
 *     **כבוי עד שמנהל המערכת מפעיל** (הגדרות משימון פריוריטי) — זה מייל החוצה, לספקים. "לשלוח עכשיו" מהמסך — גם כשהאוטומטי כבוי.
 *   • **בוקר טוב — סגירת חשבוניות** (‎digest‎): לכספים / הנהלת החשבונות, בימי עבודה — כשיש הצעות סגירה, ומה-16 בחודש כשיש בכלל
 *     מה לסגור. פעם ביום.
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
const Notify = require('./payments-notify');

const ORG = 1;
const NAG = 'payments_invoice_nag';        // { "חברה:ספק": { count, last, sent: [יום], to, threadId, stopped, stoppedBy, missing } } — מצב פנימי
const DIGEST = 'payments_closing_digest';  // היום האחרון שבו נשלח "בוקר טוב — סגירת חשבוניות" — מצב פנימי
const PAY_MAP = 'payments_to_payment';     // התשלומים שנפתחו מהלוח (‎to-payment.js‎ — לא מייבאים אותו: הוא נשען על ‎to-invoice‎)
const INV_MAP = 'payments_to_invoice';     // טיוטות חשבונית ספק מהלוח (‎to-invoice.js‎)
const GRACE_DAYS = 7;                      // תשלום מ-20 בחודש — לא מנדנדים כבר ב-25 שלו, אלא ב-25 של החודש הבא
const DIGEST_FROM_DAY = 16;                // "במיוחד אחרי ה-15"

class ClosingError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); }
}

const json = (s, fb) => { try { return JSON.parse(s) ?? fb; } catch { return fb; } };
const dmy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '');
const money = (n) => `₪${Number(n ?? 0).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const todayIL = () => W.todayIL();
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000);
const isWorkday = (day) => W.weekdayOf(day) !== 5 && W.weekdayOf(day) !== 6;
const appRoot = () => String(D.getSetting('public_url', '') || process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
const companyName = (code) => Settings.companies().find((c) => c.code === code)?.name ?? code;
const validEmail = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(e ?? '').trim());

/** ההגדרות (‎invoiceNag‎ בהגדרות משימון פריוריטי), עם ברירות המחדל */
function config() {
  const d = Settings.defaults() ?? {};
  return { ...Settings.DEFAULTS.invoiceNag, ...(d.invoiceNag ?? {}), digest: d.closingDigest !== false };
}

const states = () => D.getSetting(NAG, {}) ?? {};
const saveState = (key, s) => { const all = states(); if (s) all[key] = s; else delete all[key]; D.setSetting(NAG, all); };

// ---------------------------------------------------------------------------
// השורות
// ---------------------------------------------------------------------------

/**
 * כל מה ששולם ועוד אין לו חשבונית ספק — מהמסד (‎payment_items‎), בלי פריוריטי. ‎companies‎ — החברות שמותר לראות (ריק — כולן).
 */
function paidRows(companies = null) {
  const drafts = D.getSetting(INV_MAP, {}) ?? {};
  const board = D.getSetting(PAY_MAP, {}) ?? {};
  return D.all(`SELECT * FROM payment_items WHERE org_id = ?
    AND ((stage = 'open' AND paid_how IN ('guess', 'board')) OR (stage = 'paid' AND paid_how = 'manual'))`, ORG)
    .map((r) => ({ r, it: json(r.data, null) }))
    .filter(({ r, it }) => it?.ref && it.supplier?.code && !it.linkedInvoice && !json(r.invoices, []).length && (!companies || companies.includes(r.company)))
    .map(({ r, it }) => {
      const info = json(r.paid_info, {});
      const b = board[r.ref];
      return {
        ...it, ref: r.ref, stage: r.stage, paidAt: r.paid_at || '', paymentRef: r.payment_ref || b?.ivnum || '', paidHow: r.paid_how,
        payKind: info.kind || (b?.kind === 'ch' ? 'CH' : b?.kind === 'bt' ? 'BT' : ''), ambiguous: Boolean(info.ambiguous), payOptions: info.options ?? [],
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
    for (const ref of m.refs) out[ref] ??= { id: m.id, number: m.number, total: m.total, date: m.date, file: `/api/priority/payments/mail-invoice/${m.id}/file` };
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

/** המצב של התזכורת לקבוצה (ספק בחברה), לתצוגה: ‎{ key, count, last, next, stopped, to, missing }‎ */
function nagView(key, due, cfg, today) {
  const s = states()[key] ?? {};
  let next = '';
  if (!s.stopped && due.length) {
    const start = due.map((it) => nagStart(it.paidAt, cfg.day)).filter(Boolean).sort()[0] ?? '';
    next = s.last ? W.addDays(s.last, cfg.everyDays) : start;
    if (next && next < today) next = today;
    while (next && !isWorkday(next)) next = W.addDays(next, 1);
  }
  return { key, count: s.count ?? 0, last: s.last ?? '', next: cfg.enabled ? next : '', stopped: s.stopped ?? '', to: s.email || s.to || '', fixed: Boolean(s.email), missing: Boolean(s.missing) };
}

/**
 * השורות למסך "סגירת חשבוניות", מסודרות מהתשלום הישן לחדש. ‎{ items, nag }‎ — ‎nag‎: ההגדרות (פעיל, מאיזו תיבה, מתי).
 */
function rows(companies = null, today = todayIL()) {
  const cfg = config();
  const all = paidRows(companies);
  const items = [];
  for (const [key, list] of groups(all)) {
    const hits = mailHits(list);
    const due = list.filter((it) => !hits[it.ref] && !it.draft);
    const nag = nagView(key, due, cfg, today);
    for (const it of list) {
      items.push({ ...it, days: it.paidAt ? Math.max(0, daysBetween(it.paidAt, today)) : null, mailInvoice: hits[it.ref] ?? null, nag: { ...nag, on: due.includes(it) } });
    }
  }
  items.sort((a, b) => (a.paidAt || '9999').localeCompare(b.paidAt || '9999') || a.supplier.name.localeCompare(b.supplier.name, 'he'));
  return items;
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

/** המייל לספק — כל התשלומים שלו באותה חברה שעוד אין להם חשבונית */
function nagMessage(list, { count = 0, mailbox = '' } = {}) {
  const it0 = list[0];
  const company = companyName(it0.company);
  const total = list.reduce((s, it) => s + (Number(it.amount) || 0), 0);
  const subject = `${count ? `תזכורת ${count + 1}: ` : ''}טרם התקבלה חשבונית מס על תשלום — ${company}`;
  const rowsOf = list.map((it) => [dmy(it.paidAt) || '—', KIND_LABEL[it.payKind] ?? 'תשלום', it.paymentRef || '—', money(it.amount), it.project?.name || '', it.booknum || '']);
  const head = ['תאריך התשלום', 'אמצעי', 'אסמכתא', 'סכום', 'פרויקט', 'המסמך שלכם'];
  const where = mailbox ? `נא לשלוח את חשבונית המס לכתובת ${mailbox} (אפשר בתשובה למייל הזה).` : 'נא לשלוח את חשבונית המס בתשובה למייל הזה.';
  const intro = list.length === 1
    ? `בוצע אליכם תשלום מ${company} בתאריך ${dmy(it0.paidAt) || '—'} על סך ${money(it0.amount)}${it0.project?.name ? ` בגין פרויקט ${it0.project.name}` : ''}${it0.paymentRef ? ` (אסמכתא ${it0.paymentRef})` : ''}, וטרם התקבלה בגינו חשבונית מס.`
    : `בוצעו אליכם ${list.length} תשלומים מ${company}, בסך ${money(total)}, וטרם התקבלה בגינם חשבונית מס:`;
  const table = list.length === 1 ? '' : `<table role="presentation" cellpadding="6" style="border-collapse:collapse;font-size:14px;margin:0 0 12px;">
      <tr>${head.map((h) => `<th style="text-align:right;color:#475569;border-bottom:1px solid #e2e8f0">${T.escape(h)}</th>`).join('')}</tr>
      ${rowsOf.map((r) => `<tr>${r.map((v) => `<td style="border-bottom:1px solid #f1f5f9">${T.escape(v)}</td>`).join('')}</tr>`).join('')}</table>`;
  const html = T.shell({
    title: subject,
    bodyHtml: `<p style="margin:0 0 12px;">שלום רב,</p><p style="margin:0 0 12px;">${T.escape(intro)}</p>${table}
      <p style="margin:0 0 12px;font-weight:700;">${T.escape(where)}</p><p style="margin:0;">בתודה,<br>הנהלת החשבונות — ${T.escape(company)}</p>`,
    footerHtml: ''
  });
  const text = ['שלום רב,', intro, ...(list.length === 1 ? [] : rowsOf.map((r) => r.filter(Boolean).join(' · '))), where, `בתודה,\nהנהלת החשבונות — ${company}`].join('\n\n');
  return { subject, html, text };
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
  if (!to) { saveState(key, { ...s, missing: true }); return { sent: false, error: 'אין מייל לספק בכרטיס בפריוריטי — להוסיף כאן' }; }
  const from = senderOf(cfg);
  if (!from) return { sent: false, error: 'אין מאיפה לשלוח: תיבת האינבויס לא מחוברת למשימון, ואין שרת דואר' };
  const m = nagMessage(list, { count: s.count ?? 0, mailbox: cfg.mailbox });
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
 * פעולה מהמסך על התזכורת של ספק: ‎send‎ — עכשיו (גם כשהאוטומטי כבוי), ‎stop‎ / ‎resume‎ — להפסיק / לחדש, ‎email‎ — כתובת אחרת לספק.
 */
async function nagAction(actor, key, { action, email } = {}) {
  guard(actor);
  const k = String(key ?? '');
  const list = dueGroups().get(k);
  const s = { ...(states()[k] ?? {}) };
  if (action === 'email') {
    const e = String(email ?? '').trim().toLowerCase();
    if (e && !validEmail(e)) throw new ClosingError(`כתובת מייל לא תקינה: "${e}"`, { status: 400 });
    saveState(k, { ...s, email: e, missing: false });
    return { key: k, to: e };
  }
  if (action === 'stop' || action === 'resume') {
    saveState(k, action === 'stop' ? { ...s, stopped: 'manual', stoppedBy: actor.id } : { ...s, stopped: '', stoppedBy: null, count: s.stopped === 'max' ? 0 : s.count ?? 0 });
    return { key: k, stopped: action === 'stop' };
  }
  if (action !== 'send') throw new ClosingError('פעולה לא מוכרת', { status: 400 });
  if (!list?.length) throw new ClosingError('אין לספק הזה תשלום שמחכה לחשבונית — לרענן את המסך', { status: 404 });
  const r = await sendNag(k, list, { by: actor.id });
  if (!r.sent) throw new ClosingError(r.error, { status: 409 });
  return { key: k, ...r };
}

// ---------------------------------------------------------------------------
// ☀️ בוקר טוב — סגירת חשבוניות
// ---------------------------------------------------------------------------

/** הסיכום לכספים: ‎{ subject, html, text }‎, או ‎null‎ — אין מה לשלוח היום */
function digestMessage(today = todayIL()) {
  const items = rows(null, today);
  const suggestions = ToInvoice.suggestions();
  const day = Number(today.slice(8, 10));
  if (!suggestions.length && !(day >= DIGEST_FROM_DAY && items.length)) return null;
  const old = items.filter((it) => (it.days ?? 0) >= 30);
  const stuck = [...new Map(items.filter((it) => it.nag.stopped === 'max').map((it) => [it.nag.key, it])).values()];
  const noMail = [...new Map(items.filter((it) => it.nag.missing).map((it) => [it.nag.key, it])).values()];
  const amb = items.filter((it) => it.ambiguous);
  const subject = `☀️ סגירת חשבוניות: ${items.length} תשלומים בלי חשבונית ספק${suggestions.length ? ` · ${suggestions.length} הצעות סגירה` : ''}`;
  const lines = [
    ['שולם ועוד בלי חשבונית ספק', `${items.length} (${money(items.reduce((s, it) => s + (Number(it.amount) || 0), 0))})`],
    ['מהם יותר מ-30 יום', String(old.length)],
    ['הצעות סגירה — חשבונית הגיעה במייל', String(suggestions.length)],
    ['שיוך לבדיקה (כמה תשלומים באותו סכום)', String(amb.length)],
    ['ספקים שלא עונים לתזכורות', stuck.map((it) => it.supplier.name || it.supplier.code).join(', ')],
    ['ספקים בלי מייל לתזכורת', noMail.map((it) => it.supplier.name || it.supplier.code).join(', ')]
  ].filter(([, v]) => v && v !== '0');
  const link = appRoot() ? `${appRoot()}/priority/payments?view=closing` : '';
  const intro = 'מה מחכה היום לסגירה: לקשר חשבונית ספק לתשלום שכבר יצא, ולסגור מה שהגיע במייל.';
  const html = T.shell({
    title: subject,
    bodyHtml: `<p style="margin:0 0 14px;font-weight:700;font-size:17px;">${T.escape(subject)}</p><p style="margin:0 0 12px;">${T.escape(intro)}</p>
      <table role="presentation" cellpadding="6" style="border-collapse:collapse;font-size:14px;">${lines.map(([k, v]) => `<tr><td style="color:#475569">${T.escape(k)}</td><td><b>${T.escape(v)}</b></td></tr>`).join('')}</table>
      ${link ? T.button(link, 'לסגירת חשבוניות') : ''}`,
    footerHtml: 'משימון — סגירת חשבוניות. נשלח בימי עבודה כשיש מה לסגור.'
  });
  const text = [subject, intro, ...lines.map(([k, v]) => `${k}: ${v}`), link].filter(Boolean).join('\n');
  return { subject, html, text };
}

/** פעם ביום, בימי עבודה, לכספים / הנהלת החשבונות. מחזיר ‎true‎ כשנשלח */
async function digest({ today = todayIL() } = {}) {
  if (!config().digest || !isWorkday(today) || D.getSetting(DIGEST, '') === today) return false;
  const m = digestMessage(today);
  D.setSetting(DIGEST, today);
  if (!m) return false;
  const to = Notify.financeUsers();
  if (!to.length) return false;
  await Notify.send(to, m);
  return true;
}

module.exports = { rows, paidRows, nagInfo, nagStart, nagMessage, nagRound, nagAction, senderOf, digest, digestMessage, allowed, ClosingError, NAG, DIGEST };
