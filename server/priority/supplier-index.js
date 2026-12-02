'use strict';
/**
 * 🗂 אינדקס הספקים — מספר ספק ← ח.פ., לכל חברה (הוחלט 01.12.26; "אפיון — מעקב אישורים ותשלומים.md" סעיף 9).
 *
 * למה: חשבונית שמגיעה במייל מזוהה לפי הח.פ. של הספק, ובלוח התשלומים יש רק מספר ספק. האינדקס מחבר ביניהם — בלי לפנות לפריוריטי
 * בכל פעם. נשמר במסד (‎priority_suppliers‎).
 *
 * **מדוח, לא מהמסך** (תוקן 02.12.26 — כדי לא לצרוך את מכסת הטרנזקציות): "ניכוי מס במקור (למילוי 0856 ב')" (‎WTAX3‎, Web SDK —
 * לא נספר) נותן לכל ספק ששולם בשנה **"מס. זהות/תיק"** = הח.פ. בכרטיס (‎COMPNUM‎; נבדק 02.12.26 ב-a160226: 600101, 601679,
 * 601704 — זהים; 231 ספקים ב-2026). פעם ביום — השנה הנוכחית; בפעם הראשונה — גם הקודמת.
 * ספק שאינו בדוח (חדש, עוד לא שולם השנה) — **שורה אחת** מה-API (‎ensure‎), רק כשצריך אותו (לחיצה על "חשבונית ספק").
 * הדוחות "רשימת ספקים", "ספקים פעילים", "חשבונות ספקים", "פרטי ספק", "מע"מ תשומות" — בלי ח.פ. (נבדק 02.12.26).
 *
 * ח.פ. — רק ספרות, 9 ספרות עם אפסים מובילים (‎normVat‎), כדי ש-"51-024267-0" ו-"510242670" יהיו אותו ח.פ.
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;
const Reports = require('../integrations').PriorityReports;
const Settings = require('./priority-settings');

const DAY = 24 * 60 * 60 * 1000;
const STATE = 'priority_suppliers_sync';   // { [company]: iso } — מצב פנימי (בקטלוג)

/** ח.פ. אחיד: ספרות בלבד, 9 ספרות. פחות מ-5 ספרות — לא ח.פ. */
function normVat(v) {
  const d = String(v ?? '').replace(/\D/g, '');
  if (d.length < 5) return '';
  return d.length < 9 ? d.padStart(9, '0') : d;
}

const upsert = (company, supname, des, vat, now) => D.run(`INSERT INTO priority_suppliers (company, supname, des, vat, sup, updated_at) VALUES (?,?,?,?,0,?)
  ON CONFLICT(company, supname) DO UPDATE SET des = CASE WHEN excluded.des <> '' THEN excluded.des ELSE des END, vat = excluded.vat, updated_at = excluded.updated_at`,
company, String(supname), String(des ?? '').slice(0, 200), vat, now);

/** השורות של הדוח ← ‎[{ supname, des, vat }]‎ (בלי ח.פ. — לא נכנס) */
function parse(html) {
  return Reports.table(html, ['מס. זהות/תיק', 'שם ספק', 'ספק']).rows
    .map((r) => ({ supname: String(r['ספק'] ?? '').trim(), des: String(r['שם ספק'] ?? '').trim(), vat: normVat(r['מס. זהות/תיק']) }))
    .filter((x) => /^\w/.test(x.supname) && x.vat);
}

/** חברה אחת: הדוח של השנה (ובפעם הראשונה — גם של הקודמת) ← האינדקס. ‎{ company, count, years }‎ */
async function syncCompany(company, now = D.nowIso()) {
  const year = Number(String(now).slice(0, 4));
  const first = !D.get('SELECT 1 AS x FROM priority_suppliers WHERE company = ? LIMIT 1', company);
  const years = first ? [year - 1, year] : [year];
  let count = 0;
  for (const y of years) {
    const { html } = await Reports.run(company, 'WTAX3', { fields: { 'שנה': String(y) } });
    for (const x of parse(html)) { upsert(company, x.supname, x.des, x.vat, now); count += 1; }
  }
  D.setSetting(STATE, { ...(D.getSetting(STATE, {}) ?? {}), [company]: now });
  return { company, count, years };
}

/** ספק שאינו באינדקס (לא שולם בשנה) — שורה אחת מה-API, ונשמר. הח.פ. או ‎''‎ */
async function ensure(company, supname) {
  const have = vatOf(company, supname);
  if (have) return have;
  const r = await Priority.supplierVat(company, supname).catch(() => null);
  const vat = normVat(r?.COMPNUM) || normVat(r?.VATNUM);
  if (vat) upsert(company, supname, r?.SUPDES ?? '', vat, D.nowIso());
  return vat;
}

/** כל החברות האמיתיות — מה שלא עודכן ביום האחרון (‎force‎ — כולן). ‎[{ company, added, full } | { company, error }]‎ */
async function sync({ force = false, now = D.nowIso() } = {}) {
  if (!Reports.available()) return [];
  const state = D.getSetting(STATE, {}) ?? {};
  const out = [];
  for (const c of Settings.companies().filter((x) => !x.test).map((x) => x.code)) {
    if (!force && state[c] && Date.parse(now) - Date.parse(state[c]) < DAY) continue;
    try { out.push(await syncCompany(c, now)); } catch (err) { out.push({ company: c, error: err.message }); }
  }
  return out;
}

/** הח.פ. של ספק בחברה. ‎''‎ — לא ידוע */
const vatOf = (company, supname) => D.get('SELECT vat FROM priority_suppliers WHERE company = ? AND supname = ?', String(company ?? ''), String(supname ?? ''))?.vat ?? '';

/** הספקים עם הח.פ. הזה (בכל החברות, או בחברה אחת). ‎[{ company, supname, des }]‎ */
function byVat(vat, company = null) {
  const v = normVat(vat);
  if (!v) return [];
  return company
    ? D.all('SELECT company, supname, des FROM priority_suppliers WHERE vat = ? AND company = ?', v, company)
    : D.all('SELECT company, supname, des FROM priority_suppliers WHERE vat = ?', v);
}

module.exports = { normVat, parse, syncCompany, ensure, sync, vatOf, byVat, STATE };
