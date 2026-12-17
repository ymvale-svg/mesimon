'use strict';
/**
 * ☀️ מייל הבוקר — "התשלומים ששולמו" (הוחלט 17.12.26, ישראל; "תוכנית - מייל בוקר תשלומים ששולמו 17.12.26.md").
 *
 * במקום מייל "שולם" לכל מסמך (הצפה — מנהל מחלקה קיבל מייל על כל תשלום של כל עובד) — **מייל אחד לכל נמען, כל בוקר**:
 *   • **מה:** כל מה שזוהה כ"שולם" מאז מייל הבוקר הקודם (‎payments-notify.js‎ ‎paid‎ מכניס לתור: ‎notified.digest = null‎). ביום
 *     ראשון ואחרי חג — כל מה שהצטבר. אין כלום — אין מייל.
 *   • **למי:** מי שיזם, מנהל המחלקה שלו, ‎paidCc‎, ומנהלי הפרויקט — לפי המחלקות במשימון (‎Notify.recipients‎). מנהל מקבל **טבלה
 *     אחת** עם כל מה שקרה אצלו, ממוינת לפי יוזם ואחר כך לפי פרויקט. כל תשלום — פעם אחת, גם כשהוא גם היוזם וגם המנהל.
 *   • **הטבלה:** ספק · יוזם · פרויקט · חברה · מסמך · סכום · תאריך התשלום · איך שולם. **ואקסל מצורף** — אותן שורות, ועוד מספר
 *     התשלום, ניכוי במקור והאסמכתא בבנק.
 *   • **איך שולם:** העברה — עם האסמכתא בבנק כשהיא כבר בדף הבנק; **המחאה — "הופקה"** (יש ‎CH‎ בפריוריטי) **או "נפרעה" ותאריך**
 *     (לפי דפי הבנק); הוראת קבע. המחאה שהופקה ונפרעה אחר כך — שורה נוספת "נפרעה" במייל הבוקר שאחרי (פעם אחת, ‎notified.cleared‎).
 *   • **מתי:** ביום עבודה (א׳–ה׳), משעת "סיכום הבוקר" (‎digest_morning‎), **אחרי** ש"שולם" רץ היום (‎payments_paid_day‎ —
 *     ‎payments.js‎). לא רץ עד ‎LATEST‎ — יוצא עם מה שיש. פעם אחת ביום (‎payments_digest_last‎).
 *   • **ההתראה במשימון** — לא כאן: יוצאת מיד, אחת לכל תשלום (‎Notify.paid‎). על המייל הזה — אין התראה נוספת.
 *   • מייל שנכשל לנמען — המסמכים נשארים בתור **רק בשבילו** (‎notified.digestTo‎), ויוצאים אליו בבוקר הבא.
 * ‎paidMail = 'instant'‎ (הגדרות משימון פריוריטי) — המודול לא עושה כלום.
 */
const D = require('../core').Db;
const T = require('../core').MailTemplates;
const Xlsx = require('../core').XlsxWrite;
const W = require('../core').Workdays;
const Mailer = require('../integrations').Mailer;
const Settings = require('./priority-settings');
const Notify = require('./payments-notify');
const PaidList = require('./paid-list');

const ORG = 1;
const LAST_KEY = 'payments_digest_last';
const PAID_DAY_KEY = 'payments_paid_day';
const LATEST = '12:00';           // "שולם" לא רץ עד אז — יוצאים עם מה שיש בתור
const CLEARED_DAYS = 90;          // המחאה שנפרעה — עד 90 יום אחרי שנשלחה במייל הבוקר
const EVERY_MS = 10 * 60 * 1000;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const json = (s, fb) => { try { return JSON.parse(s); } catch { return fb; } };
const clean = (v) => String(v ?? '').trim();
const round2 = (v) => Math.round(v * 100) / 100;
const dmy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '');
const money = (n) => `₪${Number(n ?? 0).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const companyName = (c) => Settings.companies().find((x) => x.code === c)?.name ?? c;
const appRoot = () => String(D.getSetting('public_url', '') || process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
const hm = (date = new Date()) => { const p = W.ilParts(date); return `${String(p.hour).padStart(2, '0')}:${String(p.minute).padStart(2, '0')}`; };
const he = (a, b) => String(a ?? '').localeCompare(String(b ?? ''), 'he');

/** החברה ששילמה: שולם מחשבון אשל (‎via‎ / ‎payer‎) — אשל; אחרת — החברה של המסמך (כמו ‎paid-list.js‎) */
const payerOf = (row) => { const i = json(row.paid_info, {}); return i.via || i.payer || row.company; };
const isDay = (v) => /^\d{4}-\d{2}-\d{2}/.test(String(v ?? ''));

/** סוג התשלום לפי המספר, כשהוא לא נמצא בדוח התשלומים (BT… / CH…) */
const kindOfRef = (ref) => (/^BT/i.test(ref) ? 'BT' : /^CH/i.test(ref) ? 'CH' : /^ST/i.test(ref) ? 'ST' : '');

/**
 * "איך שולם" לתשלום אחד: העברה · אסמכתא · המחאה 31492 — הופקה / נפרעה 16.12.2026 · הוראת קבע. ‎p‎ — מ-‎PaidList.allPayments‎,
 * או ‎null‎ (לא בדוח — לפי המספר).
 */
function howOf(p, ref) {
  const kind = p?.kind ?? kindOfRef(ref);
  if (kind === 'CH') {
    const no = p?.checkNo ? ` ${p.checkNo}` : '';
    return `המחאה${no} — ${p?.cleared ? `נפרעה${p.clearedOn ? ` ${dmy(p.clearedOn)}` : ''}` : 'הופקה'}`;
  }
  if (kind === 'BT') return `העברה${p?.bank?.ref ? ` · אסמכתא ${p.bank.ref}` : ''}`;
  if (kind === 'ST') return `הוראת קבע${p?.bank?.ref ? ` · אסמכתא ${p.bank.ref}` : ''}`;
  return ref ? `תשלום ${ref}` : 'שולם';
}

/** הערה לשורה: עוד בלי חשבונית מס / אושר ביד / שולם מחשבון אשל */
function noteOf(row) {
  const info = json(row.paid_info, {});
  if (row.paid_how === 'guess' || row.paid_how === 'board' || info.near) return 'עוד בלי חשבונית מס';
  if (row.paid_how === 'payer' || info.payer || info.via) return 'מחשבון אשל הירדן — להחזיר לאשל';
  return '';
}

/** השורה לטבלה מתוך מסמך ששולם. ‎pays‎ — ‎Map('חברה:מספר תשלום' → תשלום)‎ */
function lineOf(row, pays) {
  const d = json(row.data, {});
  const payer = payerOf(row);
  const refs = clean(row.payment_ref).split(',').map(clean).filter(Boolean);
  const found = refs.map((ref) => ({ ref, p: pays.get(`${payer}:${ref}`) ?? null }));
  const note = noteOf(row);
  return {
    ref: row.ref, company: row.company, payer,
    supplier: clean(d.supplier?.name) || clean(d.supplier?.code),
    initiator: clean(d.initiatorName) || clean(d.initiator),
    project: clean(d.project?.name) || clean(d.project?.code),
    companyName: companyName(row.company) + (payer !== row.company ? ` (שולם מחשבון ${companyName(payer)})` : ''),
    doc: `${Notify.TYPE_LABEL[d.type] ?? d.type ?? ''} ${d.docno ?? ''}`.trim(),
    amount: round2(Number(d.amount ?? 0)),
    paidAt: clean(row.paid_at).slice(0, 10),
    how: [found.length ? found.map(({ ref, p }) => howOf(p, ref)).join(' + ') : howOf(null, ''), note].filter(Boolean).join(' · '),
    payRefs: refs.join(', '),
    wtax: round2(found.reduce((s, { p }) => s + Number(p?.wtax ?? 0), 0)),
    bankRef: found.map(({ p }) => p?.bank?.ref).filter(Boolean).join(', '),
    cheques: found.filter(({ ref, p }) => (p?.kind ?? kindOfRef(ref)) === 'CH'),
    _d: d, _row: row
  };
}

/** מיון הטבלה: לפי יוזם, אחר כך פרויקט, אחר כך ספק (17.12.26) */
const byInitiator = (a, b) => he(a.initiator, b.initiator) || he(a.project, b.project) || he(a.supplier, b.supplier) || he(a.doc, b.doc);

/**
 * מה נכנס למייל הבוקר: ‎{ paid: [שורה], cleared: [שורה] }‎. ‎paid‎ — מה שבתור (‎notified.digest === null‎). ‎cleared‎ — המחאה
 * שכבר נשלחה ב"הופקה" ועכשיו נפרעה (עוד לא ‎notified.cleared‎).
 */
function collect({ today = W.todayIL() } = {}) {
  const rows = D.all("SELECT * FROM payment_items WHERE org_id = ? AND notified LIKE '%\"digest\"%'", ORG);
  const paidRows = [];
  const clearRows = [];
  const since = W.addDays(today, -CLEARED_DAYS);
  for (const r of rows) {
    const n = json(r.notified, {});
    if (!('digest' in n) || n.paid === 'old') continue;
    if (n.digest === null) paidRows.push(r);
    else if (isDay(n.digest) && !n.cleared && n.digest >= since) clearRows.push(r);
  }
  if (!paidRows.length && !clearRows.length) return { paid: [], cleared: [] };
  const pays = new Map(PaidList.allPayments().map((p) => [`${p.company}:${p.ref}`, p]));
  const paid = paidRows.map((r) => lineOf(r, pays));
  const cleared = clearRows.map((r) => lineOf(r, pays))
    .filter((l) => l.cheques.length && l.cheques.every(({ p }) => p?.cleared))
    .map((l) => ({ ...l, how: l.cheques.map(({ ref, p }) => howOf(p, ref)).join(' + ') }));
  return { paid, cleared };
}

const TH = 'style="text-align:right;padding:7px 8px;border-bottom:2px solid #cbd5e1;color:#475569;font-size:13px;white-space:nowrap;"';
const TD = 'style="text-align:right;padding:7px 8px;border-bottom:1px solid #e2e8f0;font-size:13px;vertical-align:top;"';
const HEAD = ['ספק', 'יוזם', 'פרויקט', 'חברה', 'מסמך', 'סכום', 'תאריך התשלום', 'איך שולם'];
const cellsOf = (l) => [l.supplier, l.initiator || '—', l.project || '—', l.companyName, l.doc, money(l.amount), dmy(l.paidAt) || '—', l.how];

function htmlTable(lines, { total = true } = {}) {
  const sum = round2(lines.reduce((s, l) => s + l.amount, 0));
  return `<table role="presentation" dir="rtl" style="border-collapse:collapse;width:100%;">
    <tr>${HEAD.map((h) => `<th ${TH}>${T.escape(h)}</th>`).join('')}</tr>
    ${lines.map((l) => `<tr>${cellsOf(l).map((v, i) => `<td ${TD}${i === 5 ? ' dir="ltr"' : ''}>${T.escape(v)}</td>`).join('')}</tr>`).join('')}
    ${total ? `<tr><td ${TD}><b>סה"כ</b></td><td ${TD} colspan="4"><b>${lines.length} תשלומים</b></td><td ${TD} dir="ltr"><b>${T.escape(money(sum))}</b></td><td ${TD} colspan="2"></td></tr>` : ''}
  </table>`;
}

const XHEAD = ['ספק', 'יוזם', 'פרויקט', 'חברה', 'מסמך', 'סכום', 'תאריך התשלום', 'איך שולם', 'מספר תשלום', 'ניכוי במקור', 'אסמכתא בבנק'];
const XWIDTHS = [30, 18, 26, 26, 22, 14, 13, 36, 22, 13, 16];

/** האקסל: גיליון "שולמו" (סה"כ בנוסחה), וגיליון "המחאות שנפרעו" כשיש */
function xlsx(paid, cleared) {
  const sheet = (name, lines, total) => {
    const data = lines.map((l) => [l.supplier, l.initiator || '—', l.project || '—', l.companyName, l.doc, { n: l.amount }, dmy(l.paidAt), l.how, l.payRefs,
      l.wtax ? { n: l.wtax } : '', l.bankRef]);
    const rows = [XHEAD, ...data];
    const bold = [];
    if (total) {
      const last = data.length + 1;
      const t = new Array(XHEAD.length).fill('');
      t[0] = 'סה"כ';
      t[1] = `${lines.length} תשלומים`;
      t[5] = { f: `SUM(${Xlsx.colLetter(5)}2:${Xlsx.colLetter(5)}${last})`, v: round2(lines.reduce((s, l) => s + l.amount, 0)) };
      rows.push([], t);
      bold.push(rows.length - 1);
    }
    return { name, rows, widths: XWIDTHS, bold };
  };
  return Xlsx.buildBook([
    ...(paid.length ? [sheet('שולמו', paid, true)] : []),
    ...(cleared.length ? [sheet('המחאות שנפרעו', cleared, false)] : [])
  ]);
}

/** המייל לנמען אחד: ‎{ subject, html, text, attachments }‎ */
function mailFor(name, paid, cleared, today) {
  const sum = round2(paid.reduce((s, l) => s + l.amount, 0));
  const subject = paid.length
    ? `💰 תשלומים ששולמו — ${dmy(today)} · ${paid.length} ${paid.length === 1 ? 'תשלום' : 'תשלומים'} · ${money(sum)}`
    : `🏦 המחאות שנפרעו — ${dmy(today)} · ${cleared.length}`;
  const first = String(name ?? '').split(/\s+/)[0];
  const intro = paid.length ? 'אלה התשלומים שיצאו מאז העדכון הקודם — שלך, של המחלקה ושל הפרויקטים שלך.' : '';
  const link = appRoot() ? `${appRoot()}/priority/payments` : '';
  const html = T.shell({
    title: subject, width: 920,
    bodyHtml: `<p style="margin:0 0 6px;">${first ? `בוקר טוב ${T.escape(first)},` : 'בוקר טוב,'}</p>
      ${intro ? `<p style="margin:0 0 14px;">${T.escape(intro)}</p>` : ''}
      ${paid.length ? htmlTable(paid) : ''}
      ${cleared.length ? `<p style="margin:22px 0 8px;font-weight:700;">🏦 המחאות שנפרעו</p>${htmlTable(cleared, { total: false })}` : ''}
      <p style="margin:14px 0 0;color:#64748b;font-size:13px;">📎 מצורף קובץ אקסל עם אותן שורות.</p>
      ${link ? T.button(link, 'לכל התשלומים במשימון') : ''}`,
    footerHtml: 'משימון — תשלומים. מייל אחד בבוקר, לפי פריוריטי ודפי הבנק.'
  });
  const text = [subject, intro, ...paid.map((l) => cellsOf(l).join(' · ')), ...(cleared.length ? ['', 'המחאות שנפרעו:', ...cleared.map((l) => cellsOf(l).join(' · '))] : []), link]
    .filter((x) => x !== undefined).join('\n');
  return { subject, html, text, attachments: [{ buf: xlsx(paid, cleared), fileName: `תשלומים ששולמו ${dmy(today)}.xlsx`, mime: XLSX_MIME }] };
}

/** מסמן מסמך: ‎patch(n) → n‎ */
const patch = (ref, fn) => {
  const r = D.get('SELECT notified FROM payment_items WHERE ref = ? AND org_id = ?', ref, ORG);
  if (r) D.run('UPDATE payment_items SET notified = ? WHERE ref = ? AND org_id = ?', JSON.stringify(fn(json(r.notified, {}))), ref, ORG);
};

/**
 * שולח את מייל הבוקר עכשיו (בלי לבדוק את השעה). ‎{ sent: מיילים, rows: מסמכים ששולמו, cleared: המחאות שנפרעו }‎.
 */
async function send({ today = W.todayIL() } = {}) {
  const { paid, cleared } = collect({ today });
  const out = { sent: 0, rows: paid.length, cleared: cleared.length };
  if (!paid.length && !cleared.length) return out;
  // נמען ← השורות שלו. מסמך שכבר יצא לנמען (מייל קודם נכשל רק לאחר) — לא שוב
  const per = new Map();
  const want = new Map();   // ref → נמענים
  const add = (uid, l, kind) => { if (!per.has(uid)) per.set(uid, { paid: [], cleared: [] }); per.get(uid)[kind].push(l); };
  for (const l of paid) {
    const done = new Set((json(l._row.notified, {}).digestTo ?? []).map(Number));
    const to = Notify.recipients(l._d, l._row).filter((id) => !done.has(Number(id)));
    want.set(l.ref, to);
    for (const id of to) add(id, l, 'paid');
  }
  for (const l of cleared) for (const id of Notify.recipients(l._d, l._row)) add(id, l, 'cleared');

  const ok = new Map();   // ref → נמענים שקיבלו
  const failed = new Set();
  for (const [uid, lists] of per) {
    const u = Notify.activeUser(uid);
    let delivered = true;
    if (u?.email && Mailer.isEnabled()) {
      const m = mailFor(u.full_name, lists.paid.sort(byInitiator), lists.cleared.sort(byInitiator), today);
      try {
        await Mailer.send({ to: u.email, toName: u.full_name, subject: m.subject, html: m.html, text: m.text, attachments: m.attachments });
        out.sent += 1;
      } catch (err) {
        delivered = false;
        failed.add(Number(uid));
        console.error(`[משימון] מייל הבוקר — תשלומים — ל${u.full_name}:`, err.message);
      }
    }
    // בלי מייל / לא פעיל / המייל כבוי — אין מה לחכות לו
    if (delivered) for (const l of lists.paid) { if (!ok.has(l.ref)) ok.set(l.ref, []); ok.get(l.ref).push(Number(uid)); }
  }
  for (const l of paid) {
    patch(l.ref, (n) => {
      const to = [...new Set([...(n.digestTo ?? []), ...(ok.get(l.ref) ?? [])])];
      const all = (want.get(l.ref) ?? []).every((id) => to.includes(Number(id)));
      const clearedNow = l.cheques.length && l.cheques.every(({ p }) => p?.cleared);
      return all ? { ...n, digest: today, digestTo: undefined, cleared: clearedNow || !l.cheques.length ? today : n.cleared } : { ...n, digestTo: to };
    });
  }
  // המחאה שנפרעה — פעם אחת (גם כשהמייל לאחד הנמענים נכשל — זו רק תוספת)
  for (const l of cleared) patch(l.ref, (n) => ({ ...n, cleared: today }));
  if (failed.size) console.error(`[משימון] מייל הבוקר — תשלומים: ${failed.size} נמענים לא קיבלו — ינסו שוב מחר`);
  return out;
}

/**
 * הסבב: ביום עבודה (א׳–ה׳), משעת סיכום הבוקר, אחרי ש"שולם" רץ היום (או מ-‎LATEST‎), פעם אחת ביום. ‎{ ran, ...send }‎.
 * ‎force‎ — בלי בדיקת יום ושעה (לבדיקות ולהפעלה ידנית).
 */
async function tick({ now = new Date(), force = false } = {}) {
  if (Notify.mode() !== 'digest') return { ran: false, why: 'instant' };
  const today = W.ilParts(now).date;
  if (!force) {
    const wd = W.weekdayOf(today);
    if (wd === 5 || wd === 6) return { ran: false, why: 'weekend' };
    const at = hm(now);
    if (at < String(D.getSetting('digest_morning', '08:15') ?? '08:15')) return { ran: false, why: 'early' };
    if (D.getSetting(LAST_KEY, null) === today) return { ran: false, why: 'done' };
    if (D.getSetting(PAID_DAY_KEY, null) !== today && at < LATEST) return { ran: false, why: 'waiting' };
  }
  D.setSetting(LAST_KEY, today);
  return { ran: true, ...(await send({ today })) };
}

let timer = null;
function start() {
  if (timer) return;
  const run = () => tick().catch((err) => console.error('[משימון] מייל הבוקר — תשלומים:', err.message));
  timer = setInterval(run, EVERY_MS);
  timer.unref?.();
  setTimeout(run, 90 * 1000).unref?.();
}

module.exports = { tick, send, collect, mailFor, howOf, lineOf, byInitiator, start, LAST_KEY, PAID_DAY_KEY, LATEST };
