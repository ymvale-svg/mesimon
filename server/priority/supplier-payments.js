'use strict';
/**
 * 💸 תשלומים לספקים — מהדוח "תשלומים לספקים — פירוט" (‎SUPPAYMENT2‎), דרך ה-Web SDK: **לא נספר במכסת הטרנזקציות**.
 * האפיון: "אפיון — מעקב אישורים ותשלומים.md" סעיף 9.
 *
 * למה הדוח הזה (נבדק 01.12.26 ב-a160226, יולי–נובמבר): הוא נותן **העברות (BT) וגם המחאות (CH)** — 772 ו-328 — ולכל תשלום:
 * ספק, אמצעי תשלום, מספר, מס' צ'ק, תאריך תשלום, **סכום כולל, ניכוי במקור וסכום לתשלום**. כך גם המחאה, וגם תשלום עם ניכוי במקור
 * (הסכום הכולל = החשבונית), מזוהים. הדוח "העברות בנקאיות — דו"ח מפורט" (‎QINVOICES2‎) — העברות בלבד.
 *
 * פעם ביום (עם הרענון של הבוקר), לכל חברה, **מתחילת 2026** (‎FROM‎; 06.12.26 — "טרם שולם" מצליב מול כל ההעברות וההמחאות
 * של השנה; היה חצי שנה אחורה) — נשמר ב-‎supplier_payments‎. המחאה שבוטלה (שורה שלילית עם אותו מס' צ'ק
 * ואותו סכום) — שתיהן יוצאות. בחלון "חשבונית ספק" — התשלומים של הספק בסכום החשבונית (עד חצי שקל), כדי לדעת מה לסמן ב"סימון
 * תשלומים לחשבונית" בפריוריטי.
 */
const D = require('../core').Db;
const Reports = require('../integrations').PriorityReports;
const Priority = require('../integrations').Priority;
const Settings = require('./priority-settings');

const DAYS = 180;
// 📅 מאיזה יום קוראים את התשלומים (06.12.26): מתחילת 2026 — "טרם שולם" מוצלב מול כל ההעברות וההמחאות של השנה. אם חצי השנה
// האחרונה מתחילה לפני כן — ממנה
const FROM = '2026-01-01';
const DAY = 24 * 60 * 60 * 1000;
const TOL = 2;                         // סובלנות עיגול — ₪2 לכאן או לכאן (היה חצי שקל; 06.12.26)
const STATE = 'supplier_payments_sync';   // { [company]: iso } — מצב פנימי (בקטלוג)
const KIND = { 'העברה בנקאית': 'BT', 'המחאה': 'CH' };

const iso = (d) => new Date(d).toISOString().slice(0, 10);
/** תחילת החלון: ‎FROM‎, או חצי שנה אחורה — המוקדם */
const windowFrom = (now = D.nowIso()) => { const half = iso(Date.parse(now) - DAYS * DAY); return half < FROM ? half : FROM; };

/** השורות של הדוח ← תשלומים. המחאה שבוטלה (שלילית, אותו ספק, אותו מס' צ'ק, אותו סכום) — שתיהן יוצאות */
function parse(html) {
  const out = [];
  for (const r of Reports.table(html, ['מספר התשלום', 'סכום כולל', 'אמצעי תשלום']).rows) {
    const ref = String(r['מספר התשלום'] ?? '').trim();
    const sup = /מס' ספק:\s*([^,\s]+)/.exec(r._groups?.["מס' ספק"] ?? '')?.[1] ?? '';
    if (!ref || !sup) continue;
    out.push({
      ref, supname: sup, kind: KIND[String(r['אמצעי תשלום'] ?? '').trim()] ?? String(r['אמצעי תשלום'] ?? '').trim().slice(0, 20),
      check_no: String(r["מס. צ'ק/שובר"] ?? '').trim(), gross: Reports.number(r['סכום כולל']), wtax: Reports.number(r['ניכוי במקור']),
      net: Reports.number(r['סכום לתשלום']), pay_date: Reports.isoDate(r['ת.תשלום']) || Reports.isoDate(r['תאריך תעודה'])
    });
  }
  const cancelled = new Set();
  for (const neg of out.filter((p) => p.gross < 0)) {
    cancelled.add(neg.ref);
    const pos = out.find((p) => !cancelled.has(p.ref) && p.gross > 0 && p.supname === neg.supname && Math.abs(p.gross + neg.gross) < 0.01
      && (!neg.check_no || p.check_no === neg.check_no));
    if (pos) cancelled.add(pos.ref);
  }
  return out.filter((p) => !cancelled.has(p.ref));
}

/** מספר המחאה להשוואה: ספרות בלבד, בלי אפסים מובילים */
const checkKey = (s) => String(s ?? '').replace(/\D/g, '').replace(/^0+/, '');
const BANK_BACK_DAYS = 7;   // דפי הבנק נקראים מחדש שבוע אחורה (דף שנטען באיחור)

/**
 * "המחאה נפרעה" (07.12.26; החליף את "חשבון צ'קים לפירעון" בהגדרות): המחאה שמספרה מופיע בדפי הבנק ("משיכת שק 31492", מכל
 * חשבונות הבנק של החברה) — נפרעה, בתאריך שבבנק; אחרת — טרם נפרעה. דפי הבנק נקראים מהיום האחרון שנקרא פחות שבוע (בפעם
 * הראשונה — מתחילת החלון), ונשמרים ב-‎bank_checks‎. כל עוד לא נקראו אף פעם — לא ידוע (‎NULL‎).
 */
async function syncBank(company, now = D.nowIso()) {
  const st = D.getSetting(STATE, {}) ?? {};
  // שורות החובה עוד לא נקראו לחברה (נוסף 16.12.26) — מתחילת החלון, גם כשההמחאות כבר נקראו
  const last = D.get('SELECT 1 AS x FROM bank_debits WHERE company = ? LIMIT 1', company) ? st.bank?.[company] : null;
  const from = last ? iso(Date.parse(last) - BANK_BACK_DAYS * DAY) : windowFrom(now);
  // 🏦 (16.12.26) כל שורות החובה — לאסמכתא בבנק של כל העברה והוראת קבע ב"שולם"; ההמחאות שנפרעו — מאותה קריאה
  const lines = await Reports.bankLines(company, from);
  D.run('DELETE FROM bank_debits WHERE company = ? AND line_date >= ?', company, from);
  for (const l of lines) {
    D.run('INSERT INTO bank_debits (company, account, bank_name, line_date, details, amount, ref, check_no) VALUES (?,?,?,?,?,?,?,?)',
      company, l.account, l.bankName ?? '', l.date, l.details ?? '', l.amount, l.ref ?? '', l.check ?? '');
  }
  const list = lines.filter((l) => l.check).map((l) => ({ check: l.check, date: l.date, amount: l.amount, account: l.account }));
  for (const c of list) {
    D.run(`INSERT INTO bank_checks (company, check_no, cleared_on, amount, account) VALUES (?,?,?,?,?)
      ON CONFLICT (company, check_no, account) DO UPDATE SET cleared_on = excluded.cleared_on, amount = excluded.amount`, company, checkKey(c.check), c.date, c.amount, c.account);
  }
  const cur = D.getSetting(STATE, {}) ?? {};
  D.setSetting(STATE, { ...cur, bank: { ...(cur.bank ?? {}), [company]: now } });
  return list.length;
}

/**
 * המחאות (CH) של החברה ← נפרעה / טרם נפרעה, לפי ‎bank_checks‎; וגם בשורות של הלוח שכבר שויכו להמחאה (‎paid_info‎).
 * דפי הבנק עוד לא נקראו לחברה — לא נוגעים (לא ידוע)
 */
function applyCleared(company) {
  if (!(D.getSetting(STATE, {}) ?? {}).bank?.[company]) return;
  const bank = new Map();
  for (const b of D.all('SELECT check_no, cleared_on FROM bank_checks WHERE company = ? ORDER BY cleared_on', company)) bank.set(b.check_no, b.cleared_on);
  const byRef = new Map();
  for (const p of D.all("SELECT ref, check_no FROM supplier_payments WHERE company = ? AND kind = 'CH'", company)) {
    const on = bank.get(checkKey(p.check_no)) ?? '';
    const cleared = p.check_no && bank.has(checkKey(p.check_no)) ? 1 : 0;
    D.run('UPDATE supplier_payments SET cleared = ?, cleared_on = ? WHERE company = ? AND ref = ?', cleared, on, company, p.ref);
    byRef.set(p.ref, { cleared: Boolean(cleared), clearedOn: on });
  }
  for (const r of D.all("SELECT ref, payment_ref, paid_info FROM payment_items WHERE company = ? AND payment_ref LIKE 'CH%'", company)) {
    const c = byRef.get(r.payment_ref);
    if (!c) continue;
    let info; try { info = JSON.parse(r.paid_info || '{}'); } catch { continue; }
    if (info.kind !== 'CH' || (info.cleared === c.cleared && (info.clearedOn ?? '') === c.clearedOn)) continue;
    D.run('UPDATE payment_items SET paid_info = ? WHERE ref = ?', JSON.stringify({ ...info, cleared: c.cleared, clearedOn: c.clearedOn }), r.ref);
  }
}

/**
 * 🔁 הוראות קבע וחיובים ישירים (16.12.26): כל "הת" בכרטיסי הספקים, גם מה שכבר הותאם לחשבונית (‎Priority.standingPayments‎) ←
 * ‎standing_payments‎. בפעם הראשונה — מתחילת החלון; אחר כך — מה שנקלט מאז הקריאה האחרונה, 10 ימים אחורה (התאמה שנקלטה באיחור).
 */
const STANDING_BACK_DAYS = 10;
async function syncStanding(company, now = D.nowIso()) {
  const st = D.getSetting(STATE, {}) ?? {};
  const last = st.standing?.[company];
  const from = last ? iso(Date.parse(last) - STANDING_BACK_DAYS * DAY) : windowFrom(now);
  const list = await Priority.standingPayments(company, from);
  D.run('DELETE FROM standing_payments WHERE company = ? AND entry_date >= ?', company, from);
  for (const p of list) {
    D.run(`INSERT OR REPLACE INTO standing_payments (company, ref, supname, supdes, amount, pay_date, entry_date, bank_ref, details, updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?)`, company, p.ref, p.supplier, p.supdes ?? '', p.amount, p.date, p.entered || p.date, p.bankRef ?? '', p.details ?? '', now);
  }
  const cur = D.getSetting(STATE, {}) ?? {};
  D.setSetting(STATE, { ...cur, standing: { ...(cur.standing ?? {}), [company]: now } });
  return list.length;
}

/** חברה אחת: הדוח מתחילת החלון (‎windowFrom‎) ← ‎supplier_payments‎ (מחליף את מה שהיה בטווח). ‎{ company, count }‎ */
async function syncCompany(company, now = D.nowIso()) {
  const from = windowFrom(now);
  const { html } = await Reports.run(company, 'SUPPAYMENT2', { fields: { 'מתאריך': from, 'עד תאריך': iso(now), "מס' ספק": '*' } });
  const list = parse(html);
  // 🔒 "משויך לחשבונית ספק" — סטטוס סופי, נשמר גם כשהשורות נכתבות מחדש
  const invoiced = new Set(D.all('SELECT ref FROM supplier_payments WHERE company = ? AND invoiced = 1', company).map((x) => x.ref));
  D.run('DELETE FROM supplier_payments WHERE company = ? AND pay_date >= ?', company, from);
  for (const p of list) {
    D.run(`INSERT OR REPLACE INTO supplier_payments (company, ref, supname, kind, check_no, gross, wtax, net, pay_date, updated_at, invoiced)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, company, p.ref, p.supname, p.kind, p.check_no, p.gross, p.wtax, p.net, p.pay_date, now, invoiced.has(p.ref) ? 1 : 0);
  }
  let checks = null;
  try { checks = await syncBank(company, now); } catch (err) { console.error(`[משימון] דפי הבנק — ${company}:`, err.message); }
  try { await syncStanding(company, now); } catch (err) { console.error(`[משימון] הוראות קבע — ${company}:`, err.message); }
  applyCleared(company);
  const st = D.getSetting(STATE, {}) ?? {};
  // ‎from‎ — מאיזה יום נקרא (כשהחלון מתרחב — נקרא מחדש מיד, לא מחכים ליום הבא)
  D.setSetting(STATE, { ...st, [company]: now, from: { ...(st.from ?? {}), [company]: from } });
  return { company, count: list.length, ...(checks == null ? {} : { bankChecks: checks }) };
}

/**
 * כל החברות האמיתיות — מה שלא עודכן ביום האחרון, או שנקרא מיום מאוחר מתחילת החלון (החלון הורחב). אחת אחרי השנייה (ה-Web SDK —
 * הרצה אחת בכל פעם)
 */
async function sync({ force = false, now = D.nowIso() } = {}) {
  if (!Reports.available()) return [];
  const state = D.getSetting(STATE, {}) ?? {};
  const out = [];
  const from = windowFrom(now);
  for (const c of Settings.companies().filter((x) => !x.test).map((x) => x.code)) {
    const covered = (state.from?.[c] ?? '9999') <= from;
    if (!force && covered && state[c] && Date.parse(now) - Date.parse(state[c]) < DAY) continue;
    try { out.push(await syncCompany(c, now)); } catch (err) { out.push({ company: c, error: err.message }); }
  }
  return out;
}

/**
 * התשלומים לספק בסכום הזה (הסכום הכולל או הסכום לתשלום, עד חצי שקל), החדשים קודם. ‎[{ ref, kind, check_no, gross, net, wtax, pay_date }]‎
 */
function matching(company, supname, amount, { since = '' } = {}) {
  const a = Number(amount) || 0;
  if (!a) return [];
  return D.all('SELECT ref, kind, check_no, gross, net, wtax, pay_date, cleared, cleared_on FROM supplier_payments WHERE company = ? AND supname = ? AND pay_date >= ? ORDER BY pay_date DESC',
    company, String(supname ?? ''), since)
    .filter((p) => Math.abs(p.gross - a) <= TOL || Math.abs(p.net - a) <= TOL);
}

module.exports = { parse, checkKey, syncBank, syncStanding, applyCleared, syncCompany, sync, matching, windowFrom, FROM, TOL, STATE };
