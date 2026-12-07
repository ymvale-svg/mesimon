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

/** ההמחאות שעוד לא נפרעו: מספרי ‎CH…‎ שבדוח "תנועות לא מותאמות" של החשבון */
const openChecks = (html) => new Set(String(html ?? '').match(/\bCH\d{6,}\b/g) ?? []);

/**
 * "המחאה נפרעה" (הוחלט 02.12.26): כשההמחאה יוצאת — לחובת הספק ולזכות "צ'קים לפירעון"; כשנפרעת בבנק — לחובת "צ'קים לפירעון".
 * המחאה שעוד לא הותאמה בחשבון (בדוח "תנועות לא מותאמות", ‎ACCNOTRECON_CURR‎) — טרם נפרעה; אחרת — נפרעה. החשבון — לכל חברה
 * בהגדרות (‎checksAccount‎; ב-a160226 ההמחאות נרשמות ישר לבנק 405017 — שם, לא מותאמת = טרם נפרעה). בלי חשבון — לא ידוע.
 */
async function syncCleared(company, account, now = D.nowIso()) {
  if (!account) return null;
  const { html } = await Reports.run(company, 'ACCNOTRECON_CURR', { fields: { 'עד תאריך': iso(now), 'חשבון': account } });
  const open = openChecks(html);
  D.run("UPDATE supplier_payments SET cleared = CASE WHEN ref IN (SELECT value FROM json_each(?)) THEN 0 ELSE 1 END WHERE company = ? AND kind = 'CH'", JSON.stringify([...open]), company);
  return open.size;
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
  const account = Settings.companies().find((c) => c.code === company)?.checksAccount || '';
  let open = null;
  try { open = await syncCleared(company, account, now); } catch (err) { console.error(`[משימון] המחאות לפירעון — ${company}:`, err.message); }
  const st = D.getSetting(STATE, {}) ?? {};
  // ‎from‎ — מאיזה יום נקרא (כשהחלון מתרחב — נקרא מחדש מיד, לא מחכים ליום הבא)
  D.setSetting(STATE, { ...st, [company]: now, from: { ...(st.from ?? {}), [company]: from } });
  return { company, count: list.length, ...(open == null ? {} : { openChecks: open }) };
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
  return D.all('SELECT ref, kind, check_no, gross, net, wtax, pay_date, cleared FROM supplier_payments WHERE company = ? AND supname = ? AND pay_date >= ? ORDER BY pay_date DESC',
    company, String(supname ?? ''), since)
    .filter((p) => Math.abs(p.gross - a) <= TOL || Math.abs(p.net - a) <= TOL);
}

module.exports = { parse, openChecks, syncCleared, syncCompany, sync, matching, windowFrom, FROM, TOL, STATE };
