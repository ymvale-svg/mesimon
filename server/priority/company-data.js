'use strict';
/**
 * 🏢 פרטי החברה מפריוריטי (16.12.26: "תקרא את השם המלא מפריוריטי") — השם המלא, הח.פ., הכתובת והטלפון, לתחתית ולראש של
 * "הוראת העברה". המקור — "פרטי חברה" (‎COMPDATA‎, דרך ה-Web SDK: ‎PriorityReports.companyData‎). שמור במשימון
 * (‎priority_company_data‎ — מצב פנימי, בקטלוג) ונקרא מחדש כשעברו ‎STALE_DAYS‎; לא נקרא — מה שבהגדרות פריוריטי במשימון.
 */
const D = require('../core').Db;
const Reports = require('../integrations').PriorityReports;

const KEY = 'priority_company_data';   // { "<חברה>": { name, vat, address, city, zip, phone, at } }
const STALE_DAYS = 7;

const all = () => D.getSetting(KEY, {}) ?? {};

/** השמור, או ‎null‎ */
function get(company) {
  return all()[company] ?? null;
}

const stale = (c, now) => !c?.at || now - Date.parse(c.at) > STALE_DAYS * 86400000;

/** קורא מפריוריטי ושומר. ‎null‎ — לא נקרא (אין Web SDK / תקלה) */
async function read(company) {
  if (!company || !Reports.available()) return null;
  let r;
  try {
    r = await Reports.companyData(company);
  } catch (err) {
    console.error(`[משימון] פרטי החברה ${company} — לא נקראו מפריוריטי:`, err.message);
    return null;
  }
  if (!r?.name) return null;
  const rec = { name: r.name, vat: r.vat ?? '', address: r.address ?? '', city: r.city ?? '', zip: r.zip ?? '', phone: r.phone ?? '', at: D.nowIso() };
  const map = all();
  map[company] = rec;
  D.setSetting(KEY, map);
  return rec;
}

/** השמור כשהוא טרי; אחרת — קורא (ונכשל — השמור, גם אם ישן) */
async function ensure(company, now = Date.now()) {
  const kept = get(company);
  if (!stale(kept, now)) return kept;
  return (await read(company)) ?? kept;
}

/** "רחוב התעשייה 51, נשר" */
const addressOf = (c) => [c?.address, c?.city].map((x) => String(x ?? '').trim()).filter(Boolean)
  .filter((x, i, a) => i === 0 || !a[0].includes(x)).join(', ');

module.exports = { KEY, STALE_DAYS, get, read, ensure, addressOf };
