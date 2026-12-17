'use strict';
/**
 * 💰 תשלומים, שלב 2 — ההודעות (הוחלט 24.11.26, "אפיון — מעקב אישורים ותשלומים.md" סעיף 5):
 *   • **שולם** — למי שהעביר לתשלום, למנהל המחלקה שלו, ולמי שבהגדרה "מי עוד מקבל 'שולם' ממחלקה" (‎paidCc‎ בהגדרות
 *     משימון פריוריטי — למשל המזכירות מקבלת את כל ה"שולם" של מחלקת התכנון). מייל והתראה במשימון.
 *   • **לא שולם ב-15** — רק למי שהעביר לתשלום. **פעם בחודש, ב-18** (ואם אינו יום עבודה — יום העבודה הבא; הוחלט 01.12.26),
 *     פעם אחת לכל מסמך ולכל מועד. לא על חשבונות הסבה. תשלום עד ה-17 (3 ימים אחרי המועד) — סגור, בלי הודעה.
 *   • **שיוך לא חד-משמעי** (‎ambiguous‎) — להנהלת החשבונות: כמה תשלומים באותו סכום לאותו ספק, והשיוך שמוצע לפי התאריך.
 *     **לא נשלח יותר במייל (ישיבה 03.12.26 — "ההתראה הזאת מיותרת"):** מוצג ב"סגירת חשבוניות" (‎invoice-closing.js‎) ובסיכום הבוקר.
 * רק על מה שקרה מהיום שבו ההודעות הופעלו (‎payments_notify_from‎) — לא מציפים על תשלומים ישנים.
 * "שולם" לפי סכום (עוד בלי חשבונית, ‎guess‎) — נשלח כמו "שולם" (הוחלט 02.12.26: מוצג לעובד כשולם); לא חד-משמעי — לא.
 *
 * ☀️ **מייל בוקר מרוכז (הוחלט 17.12.26, ישראל; "תוכנית - מייל בוקר תשלומים ששולמו 17.12.26.md"):** ברירת המחדל (‎paidMail = 'digest'‎
 * בהגדרות משימון פריוריטי). "שולם" **לא שולח מייל לכל מסמך** — המסמך נכנס לתור (‎notified.digest = null‎), וכל בוקר יוצא מייל אחד
 * לכל נמען עם טבלה ואקסל (‎payments-digest.js‎). **ההתראה במשימון — נשארת, אחת לכל תשלום, מיד.** הנמענים — מי שיזם, מנהל המחלקה,
 * ‎paidCc‎, **ומנהלי הפרויקט** (המחלקה שהפרויקט משויך אליה וכל מה שמעליה — ‎project-depts.js‎ ‎managersOf‎, לא רשימת שמות).
 * "לא שולם ב-15" — מייל אחד לכל יוזם עם כל המסמכים שלו. ‎paidMail = 'instant'‎ — ההתנהגות הקודמת (מייל לכל מסמך).
 */
const D = require('../core').Db;
const T = require('../core').MailTemplates;
const Mailer = require('../integrations').Mailer;
const Settings = require('./priority-settings');
const Access = require('./priority-access');
const ProjectDepts = require('./project-depts');

const ORG = 1;
const FROM_KEY = 'payments_notify_from';
const TYPE_LABEL = { receipt: 'קבלת סחורה', partial: 'חשבון חלקי', deal: 'חשבון עסקה', invoice: 'חשבונית ספק' };
const json = (s, fb) => { try { return JSON.parse(s); } catch { return fb; } };
const dmy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '');
const money = (n) => `₪${Number(n ?? 0).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const appRoot = () => String(D.getSetting('public_url', '') || process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');

/** מאיזה יום שולחים — נקבע בפעם הראשונה */
function notifyFrom() {
  let v = D.getSetting(FROM_KEY, null);
  if (!v) { v = D.nowIso().slice(0, 10); D.setSetting(FROM_KEY, v); }
  return v;
}

/** חשבון הסבה — לא שולחים "לא שולם". לפי המילה "הסבה" בפרויקט, בספק או בחוזה (לבדוק מול פריוריטי — שאלה פתוחה באפיון) */
const isConversion = (d) => /הסבה/.test([d.project?.name, d.supplier?.name, d.contract].filter(Boolean).join(' '));

/** מי מקבל "שולם": מי שהעביר, מנהל המחלקה שלו, ומי שבהגדרה למחלקה שלו */
function paidRecipients(owners) {
  const cc = Settings.defaults().paidCc ?? {};
  const out = new Set(owners);
  for (const id of owners) {
    const dept = D.get('SELECT department_id FROM users WHERE id = ?', id)?.department_id;
    if (!dept) continue;
    const mgr = D.get('SELECT manager_user_id FROM departments WHERE id = ?', dept)?.manager_user_id;
    if (mgr) out.add(mgr);
    for (const x of cc[dept] ?? []) out.add(Number(x));
  }
  return [...out];
}

/** ☀️ מצב ההודעות: ‎'digest'‎ — מייל בוקר מרוכז (ברירת המחדל, 17.12.26); ‎'instant'‎ — מייל לכל מסמך (כמו קודם) */
const mode = () => (Settings.defaults().paidMail === 'instant' ? 'instant' : 'digest');

/**
 * מי מקבל "שולם" במייל הבוקר: מי שיזם, מנהל המחלקה שלו, ‎paidCc‎ — **ומנהלי הפרויקט** (17.12.26): מנהל המחלקה שהפרויקט משויך
 * אליה במסך "🏗️ פרויקטים ומנהלים", וכל מנהל מעליה בעץ המחלקות. ‎row‎ — שורת ‎payment_items‎ (החברה של המסמך).
 */
function recipients(d, row = {}) {
  const out = new Set(paidRecipients(d.owners ?? []));
  const company = row.company || d.company;
  for (const id of ProjectDepts.managersOf(company, d.project?.code ?? '', d.project?.name ?? '')) out.add(Number(id));
  return [...out];
}

/** משתמש שאפשר לשלוח לו (פעיל, לא ספק) */
const activeUser = (id) => D.get("SELECT id, full_name, email FROM users WHERE id = ? AND status = 'active' AND role <> 'vendor'", id);

/** התראה במשימון בלבד (בלי מייל) — "שולם" במצב מייל הבוקר */
function inApp(userIds, m) {
  for (const id of userIds) {
    const u = activeUser(id);
    if (u) D.notify({ targetType: 'user', targetId: u.id, kind: 'ai', title: m.subject, body: m.text.slice(0, 1500) });
  }
}

/** שולם לפי הוראת ההעברה (08.12.26) — "(ההעברה בוצעה, לפי הוראת ההעברה)", ומאיזו חברה כששולם מחשבון אחר (אשל) */
function orderNote(row) {
  const via = json(row.paid_info, {}).via;
  const name = via ? Settings.companies().find((c) => c.code === via)?.name ?? via : '';
  return ` (ההעברה בוצעה, לפי הוראת ההעברה${name ? ` — מחשבון ${name}` : ''})`;
}

function message(kind, d, row) {
  const doc = `${TYPE_LABEL[d.type] ?? d.type} ${d.docno}`;
  const sup = d.supplier?.name || d.supplier?.code || '';
  const company = Settings.companies().find((c) => c.code === d.company)?.name ?? d.company;
  const subject = kind === 'paid' ? `💰 שולם: ${sup} — ${doc}` : `⏳ לא שולם ב-${dmy(d.payDay)}: ${sup} — ${doc}`;
  const lines = [
    ['חברה', company], ['ספק', sup], ['מסמך', `${doc}${d.booknum ? ` (אסמכתא ${d.booknum})` : ''}`], ['סכום', money(d.amount)],
    ...(kind === 'paid'
      ? [['שולם', `${dmy(row.paid_at) || '—'}${row.payment_ref ? ` · ${row.payment_ref}` : ''}${row.paid_how === 'amount' ? ' (זוהה לפי סכום)' : row.paid_how === 'board' || row.paid_how === 'guess' ? ' (עוד בלי חשבונית מס)' : json(row.paid_info, {}).order ? orderNote(row) : row.paid_how === 'payer' || /"(payer|via)":/.test(row.paid_info ?? '') ? ' (מחשבון אשל הירדן — להחזיר לאשל)' : row.paid_how === 'manual' ? (json(row.paid_info, {}).order ? orderNote(row) : json(row.paid_info, {}).near ? ' (עוד בלי חשבונית מס)' : ' (אושר בהנהלת החשבונות)') : ''}`]]
      : [['מועד התשלום', dmy(d.payDay)]]),
    ['פרויקט', d.project?.name ?? ''], ['יוזם', d.initiatorName || d.initiator || '']
  ].filter(([, v]) => v);
  const intro = kind === 'paid' ? 'התשלום יצא.' : 'המסמך היה אמור להיות משולם ב-15 ועדיין מחכה. כדאי לבדוק עם הנהלת החשבונות.';
  const link = appRoot() ? `${appRoot()}/priority/payments` : '';
  const html = T.shell({
    title: subject,
    bodyHtml: `<p style="margin:0 0 14px;font-weight:700;font-size:17px;">${T.escape(subject)}</p><p style="margin:0 0 12px;">${T.escape(intro)}</p>
      <table role="presentation" cellpadding="6" style="border-collapse:collapse;font-size:14px;">${lines.map(([k, v]) => `<tr><td style="color:#475569">${T.escape(k)}</td><td><b>${T.escape(v)}</b></td></tr>`).join('')}</table>
      ${link ? T.button(link, 'לתשלומים במשימון') : ''}`,
    footerHtml: 'משימון — תשלומים. ההודעה נשלחת אוטומטית לפי פריוריטי.'
  });
  const text = [subject, intro, ...lines.map(([k, v]) => `${k}: ${v}`), link].filter(Boolean).join('\n');
  return { subject, html, text };
}

async function send(userIds, m) {
  for (const id of userIds) {
    const u = activeUser(id);
    if (!u) continue;
    D.notify({ targetType: 'user', targetId: u.id, kind: 'ai', title: m.subject, body: m.text.slice(0, 1500) });
    if (Mailer.isEnabled() && u.email) {
      try { await Mailer.send({ to: u.email, toName: u.full_name, subject: m.subject, html: m.html, text: m.text }); } catch (err) {
        console.error(`[משימון] תשלומים — מייל ל${u.full_name}:`, err.message);
      }
    }
  }
}

const mark = (ref, n) => D.run('UPDATE payment_items SET notified = ? WHERE ref = ?', JSON.stringify(n), ref);

/**
 * "שולם" — על מה שעבר עכשיו ל"שולם" (‎refs‎), וגם על תשלום מהלוח שנסגר (‎paid_how = board‎). פעם אחת למסמך. מחזיר כמה מסמכים
 * נשלחו (מייל בוקר: נכנסו לתור — עם התראה במשימון לכל נמען, עכשיו).
 */
async function paid(refs) {
  const from = notifyFrom();
  const digest = mode() === 'digest';
  let sent = 0;
  for (const ref of refs) {
    const row = D.get('SELECT * FROM payment_items WHERE ref = ? AND org_id = ?', ref, ORG);
    // board — תשלום מהלוח שנסגר; guess — תשלום באותו סכום (חד-משמעי). שניהם עוד בלי חשבונית
    if (!row || (row.stage !== 'paid' && row.paid_how !== 'board' && !(row.paid_how === 'guess' && !json(row.paid_info, {}).ambiguous))) continue;
    const n = json(row.notified, {});
    if (n.paid) continue;
    const d = json(row.data, {});
    n.paid = !row.paid_at || row.paid_at >= from ? D.nowIso() : 'old';   // תשלום מלפני שההודעות הופעלו — בלי הודעה
    if (n.paid !== 'old') {
      if (digest) {
        // ☀️ מייל הבוקר (‎payments-digest.js‎) — התור; ההתראה במשימון — עכשיו, אחת לתשלום
        const to = recipients(d, row);
        n.digest = null;
        if (to.length) { inApp(to, message('paid', d, row)); sent += 1; }
      } else {
        const to = paidRecipients(d.owners ?? []);
        if (to.length) { await send(to, message('paid', d, row)); sent += 1; }
      }
    }
    mark(ref, n);
  }
  return sent;
}

/** יום הבדיקה של החודש: ה-18, ואם הוא שישי או שבת — יום ראשון שאחריו */
function checkDay(month) {
  const d = new Date(`${String(month).slice(0, 7)}-18T12:00:00Z`);
  while (d.getUTCDay() === 5 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
const LAST_DAY = 25;   // השרת לא רץ ביום הבדיקה — עוד עד ה-25, ואחר כך כבר לא רלוונטי

/** "לא שולם ב-15" — ביום הבדיקה (‎checkDay‎), למי שהעביר, על מה שהיה אמור לצאת ב-15 של החודש ועדיין ברשימה */
async function unpaid({ today }) {
  const day = Number(String(today).slice(8, 10));
  if (today < checkDay(today) || day > LAST_DAY) return 0;
  const run = `${String(today).slice(0, 8)}15`;
  if (run < notifyFrom()) return 0;
  let sent = 0;
  const digest = mode() === 'digest';
  const byOwner = new Map();   // ☀️ מייל אחד ליוזם (17.12.26): ‎userId → [{ d, row }]‎
  const rows = D.all("SELECT * FROM payment_items WHERE org_id = ? AND stage = 'open' AND pay_day = ? AND paid_how NOT IN ('guess', 'board')", ORG, run);
  for (const row of rows) {
    const n = json(row.notified, {});
    if (n.unpaid === run) continue;
    const d = json(row.data, {});
    n.unpaid = run;
    if (!isConversion(d) && (d.owners ?? []).length) {
      if (digest) {
        for (const o of d.owners) { if (!byOwner.has(o)) byOwner.set(o, []); byOwner.get(o).push({ d, row }); }
      } else await send(d.owners, message('unpaid', d, row));
      sent += 1;
    }
    mark(row.ref, n);
  }
  for (const [owner, list] of byOwner) await send([owner], unpaidMessage(list, run));
  return sent;
}

/** ⏳ "לא שולם ב-15" — מייל אחד ליוזם, טבלה של כל המסמכים שלו שעוד מחכים (17.12.26) */
function unpaidMessage(list, run) {
  const coName = (c) => Settings.companies().find((x) => x.code === c)?.name ?? c;
  const total = list.reduce((s, { d }) => s + Number(d.amount ?? 0), 0);
  const subject = `⏳ לא שולם ב-${dmy(run)}: ${list.length === 1 ? `${list[0].d.supplier?.name || list[0].d.supplier?.code || ''} — ${TYPE_LABEL[list[0].d.type] ?? list[0].d.type} ${list[0].d.docno}` : `${list.length} מסמכים · ${money(total)}`}`;
  const intro = `${list.length === 1 ? 'המסמך היה אמור להיות משולם' : 'המסמכים האלה היו אמורים להיות משולמים'} ב-15 ועדיין ${list.length === 1 ? 'מחכה' : 'מחכים'}. כדאי לבדוק עם הנהלת החשבונות.`;
  const head = ['ספק', 'פרויקט', 'חברה', 'מסמך', 'סכום'];
  const cells = list.map(({ d }) => [d.supplier?.name || d.supplier?.code || '', d.project?.name ?? '', coName(d.company),
    `${TYPE_LABEL[d.type] ?? d.type} ${d.docno}${d.booknum ? ` (אסמכתא ${d.booknum})` : ''}`, money(d.amount)]);
  const link = appRoot() ? `${appRoot()}/priority/payments` : '';
  const th = 'style="text-align:right;padding:6px 8px;border-bottom:2px solid #cbd5e1;color:#475569;font-size:13px;"';
  const td = 'style="text-align:right;padding:6px 8px;border-bottom:1px solid #e2e8f0;font-size:13px;"';
  const html = T.shell({
    title: subject, width: 760,
    bodyHtml: `<p style="margin:0 0 14px;font-weight:700;font-size:17px;">${T.escape(subject)}</p><p style="margin:0 0 12px;">${T.escape(intro)}</p>
      <table role="presentation" dir="rtl" style="border-collapse:collapse;width:100%;"><tr>${head.map((h) => `<th ${th}>${T.escape(h)}</th>`).join('')}</tr>
      ${cells.map((r) => `<tr>${r.map((v) => `<td ${td}>${T.escape(v)}</td>`).join('')}</tr>`).join('')}</table>
      ${link ? T.button(link, 'לתשלומים במשימון') : ''}`,
    footerHtml: 'משימון — תשלומים. ההודעה נשלחת אוטומטית לפי פריוריטי.'
  });
  const text = [subject, intro, ...cells.map((r) => r.filter(Boolean).join(' · ')), link].filter(Boolean).join('\n');
  return { subject, html, text };
}

/** מי בהנהלת החשבונות / מחלקת הכספים — לפי המחלקה בתיק העובד */
const financeUsers = () => D.all("SELECT id FROM users WHERE status = 'active' AND role <> 'vendor'").map((u) => u.id).filter((id) => Access.isFinance(id));

/**
 * שיוך לא חד-משמעי (‎resolvePaid → ambiguous‎) — התראה להנהלת החשבונות, עם ההצעה: "יש X תשלומים באותו סכום לספק, ככה שייכנו
 * לפי התאריך — לבדוק ולסגור". פעם אחת לכל מצב (אותם מסמכים ואותם תשלומים). מחזיר כמה נשלחו.
 */
async function ambiguous(list = []) {
  let sent = 0;
  const to = financeUsers();
  for (const a of list) {
    const key = `${[...a.items].sort().join(',')}|${[...a.payments].sort().join(',')}`;
    const rows = a.items.map((ref) => D.get('SELECT * FROM payment_items WHERE ref = ? AND org_id = ?', ref, ORG)).filter(Boolean);
    if (!rows.length || rows.every((r) => json(r.notified, {}).amb === key)) continue;
    const d0 = json(rows[0].data, {});
    const sup = d0.supplier?.name || a.supplier;
    const company = Settings.companies().find((c) => c.code === a.company)?.name ?? a.company;
    const docOf = (ref) => { const r = rows.find((x) => x.ref === ref); const d = json(r?.data, {}); return `${TYPE_LABEL[d.type] ?? ''} ${d.docno ?? ref}`.trim(); };
    const subject = `🔎 תשלום לבדיקה: ${sup} — ${a.payments.length} תשלומים ל-${a.items.length} מסמכים באותו סכום`;
    const pairs = a.pairs.map(([doc, pay]) => [docOf(doc), pay]);
    const lines = [['חברה', company], ['ספק', sup], ['סכום', money(a.amount)], ['המסמכים', a.items.map(docOf).join(', ')], ['התשלומים', a.payments.join(', ')],
      ...pairs.map(([doc, pay]) => [`הצעה — ${doc}`, pay])];
    const intro = 'יש כמה תשלומים באותו סכום לאותו ספק, והמספר שלהם שונה ממספר המסמכים. שייכנו לפי התאריך (המוקדם למוקדם) — לבדוק ולסגור בפריוריטי.';
    const link = appRoot() ? `${appRoot()}/priority/payments` : '';
    const html = T.shell({
      title: subject,
      bodyHtml: `<p style="margin:0 0 14px;font-weight:700;font-size:17px;">${T.escape(subject)}</p><p style="margin:0 0 12px;">${T.escape(intro)}</p>
        <table role="presentation" cellpadding="6" style="border-collapse:collapse;font-size:14px;">${lines.map(([k, v]) => `<tr><td style="color:#475569">${T.escape(k)}</td><td><b>${T.escape(v)}</b></td></tr>`).join('')}</table>
        ${link ? T.button(link, 'ללוח התשלומים') : ''}`,
      footerHtml: 'משימון — תשלומים. ההתראה נשלחת אוטומטית לפי פריוריטי.'
    });
    const text = [subject, intro, ...lines.map(([k, v]) => `${k}: ${v}`), link].filter(Boolean).join('\n');
    if (to.length) { await send(to, { subject, html, text }); sent += 1; }
    for (const r of rows) mark(r.ref, { ...json(r.notified, {}), amb: key });
  }
  return sent;
}

module.exports = { paid, unpaid, ambiguous, send, inApp, mode, recipients, checkDay, paidRecipients, isConversion, message, financeUsers, activeUser, TYPE_LABEL, FROM_KEY };
