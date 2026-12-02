'use strict';
/**
 * 🗂 אינדקס הספקים — מספר ספק ← ח.פ., לכל חברה (הוחלט 01.12.26; "אפיון — מעקב אישורים ותשלומים.md" סעיף 9).
 *
 * למה: חשבונית שמגיעה במייל מזוהה לפי הח.פ. של הספק, ובלוח התשלומים יש רק מספר ספק. האינדקס מחבר ביניהם — **בלי לפנות
 * לפריוריטי בכל פעם**. הוא נשמר במסד (‎priority_suppliers‎):
 *   • **פעם אחת במלואו** לכל חברה — כל הספקים (בערך 1,800 בחברה הגדולה).
 *   • **אחר כך — רק ספקים חדשים**: המספר הפנימי (‎SUP‎) עולה, וקוראים רק מה שאחרי הגדול שנשמר. פעם ביום, בשעות העבודה.
 * הדוח "רשימת ספקים" (Web SDK, לא נספר במכסה) — בלי ח.פ. (נבדק 01.12.26), ולכן מה-API: כ-1,800 שורות פעם אחת לחברה, ואחר כך
 * כמעט כלום.
 *
 * ח.פ. — רק ספרות, 9 ספרות עם אפסים מובילים (‎normVat‎), כדי ש-"51-024267-0" ו-"510242670" יהיו אותו ח.פ.
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;
const Settings = require('./priority-settings');

const DAY = 24 * 60 * 60 * 1000;
const STATE = 'priority_suppliers_sync';   // { [company]: iso } — מצב פנימי (בקטלוג)

/** ח.פ. אחיד: ספרות בלבד, 9 ספרות. פחות מ-5 ספרות — לא ח.פ. */
function normVat(v) {
  const d = String(v ?? '').replace(/\D/g, '');
  if (d.length < 5) return '';
  return d.length < 9 ? d.padStart(9, '0') : d;
}

/** קריאה מפריוריטי לחברה אחת: אין עדיין ספקים — הכל; יש — רק החדשים. ‎{ company, added, full }‎ */
async function syncCompany(company, now = D.nowIso()) {
  const max = D.get('SELECT MAX(sup) AS m FROM priority_suppliers WHERE company = ?', company)?.m ?? 0;
  const list = await Priority.suppliersIndex(company, max);
  for (const r of list) {
    D.run(`INSERT INTO priority_suppliers (company, supname, des, vat, sup, updated_at) VALUES (?,?,?,?,?,?)
      ON CONFLICT(company, supname) DO UPDATE SET des = excluded.des, vat = excluded.vat, sup = excluded.sup, updated_at = excluded.updated_at`,
    company, String(r.SUPNAME), String(r.SUPDES ?? '').slice(0, 200), normVat(r.COMPNUM) || normVat(r.VATNUM), Number(r.SUP) || 0, now);
  }
  D.setSetting(STATE, { ...(D.getSetting(STATE, {}) ?? {}), [company]: now });
  return { company, added: list.length, full: !max };
}

/** כל החברות האמיתיות — מה שלא עודכן ביום האחרון (‎force‎ — כולן). ‎[{ company, added, full } | { company, error }]‎ */
async function sync({ force = false, now = D.nowIso() } = {}) {
  if (!Priority.isEnabled()) return [];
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

module.exports = { normVat, syncCompany, sync, vatOf, byVat, STATE };
