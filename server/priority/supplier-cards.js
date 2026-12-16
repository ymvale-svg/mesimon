'use strict';
/**
 * 🏦 כרטיס הספק — חשבון הבנק והניכוי במקור, לאקסל של לוח התשלומים ולרשימת "מוכנות להעברה" (06.12.26, ישיבה עם הנהלת החשבונות:
 * "את פרטי חשבון הבנק — בנק, סניף, חשבון — הוא ישלוף מכרטיס הספק בפריוריטי").
 *
 * המקור — "ספקים - כספים" (‎FNCSUP‎ ← "חשבונות בנק"), שסגור ל-REST ונקרא דרך ה-Web SDK (‎PriorityReports.supplierCard‎). קריאה איטית
 * (כמה שניות לספק), ולכן **שמור במשימון** (‎priority_supplier_cards‎ — מצב פנימי, בקטלוג): האקסל נבנה מהשמור בלי לחכות; ספק שחסר
 * או ששמור יותר מ-‎STALE_DAYS‎ — נקרא ברקע אחרי רענון הלוח (‎fill‎), ומיד כשמכינים לו העברה (‎read‎).
 */
const D = require('../core').Db;
const Reports = require('../integrations').PriorityReports;

const KEY = 'priority_supplier_cards';   // { "חברה:ספק": { wtax, wtaxUntil, banks: [...], at } }
const STALE_DAYS = 14;
const FILL_MAX = 60;

const all = () => D.getSetting(KEY, {}) ?? {};
const keyOf = (company, sup) => `${company}:${sup}`;

/** הכרטיס השמור, או ‎null‎ */
function get(company, sup) {
  return all()[keyOf(company, sup)] ?? null;
}

/** חשבון הבנק לתשלום: ברירת המחדל בכרטיס, ואם אין — הראשון. ‎null‎ — אין חשבון בכרטיס */
function mainBank(card) {
  const list = card?.banks ?? [];
  return list.find((b) => b.main) ?? list[0] ?? null;
}

const stale = (c, now) => !c || !c.at || now - Date.parse(c.at) > STALE_DAYS * 86400000;

/** קורא את הכרטיס מפריוריטי ושומר. ‎null‎ — לא נקרא (אין Web SDK / תקלה / אין כרטיס) */
async function read(company, sup) {
  if (!company || !sup || !Reports.available()) return null;
  let card;
  try {
    card = await Reports.supplierCard(company, sup);
  } catch (err) {
    console.error(`[משימון] כרטיס ספק ${sup} ב-${company} — לא נקרא:`, err.message);
    return null;
  }
  if (!card) return null;
  const rec = { wtax: card.wtax, wtaxUntil: card.wtaxUntil, banks: card.banks, at: D.nowIso() };
  const map = all();
  map[keyOf(company, sup)] = rec;
  D.setSetting(KEY, map);
  return rec;
}

/**
 * ✏️ חשבון בנק שנכתב בחלון "הוראת העברה" (16.12.26) ← כרטיס הספק בפריוריטי (‎Reports.saveSupplierBank‎), ואז הכרטיס נקרא מחדש.
 * ‎{ card, added, updated }‎. תקלה — נזרקת (החלון מראה אותה; המכתב יוצא בכל זאת עם מה שנכתב).
 */
async function saveBank(company, sup, b) {
  const r = await Reports.saveSupplierBank(company, sup, b);
  const card = await read(company, sup);
  return { card, ...r };
}

let filling = null;
/** ברקע: הכרטיסים שחסרים או ישנים מתוך ‎pairs‎ (‎[{ company, sup }]‎), עד ‎max‎ בסבב. קריאה אחת בכל פעם */
function fill(pairs, { max = FILL_MAX, now = Date.now() } = {}) {
  if (filling || !Reports.available()) return filling ?? Promise.resolve(0);
  const map = all();
  const want = [...new Map((pairs ?? []).filter((p) => p.company && p.sup).map((p) => [keyOf(p.company, p.sup), p])).values()]
    .filter((p) => stale(map[keyOf(p.company, p.sup)], now)).slice(0, max);
  if (!want.length) return Promise.resolve(0);
  filling = (async () => {
    let n = 0;
    for (const p of want) if (await read(p.company, p.sup)) n += 1;
    if (n) console.log(`[משימון] כרטיסי ספק: ${n} נקראו מפריוריטי`);
    return n;
  })().finally(() => { filling = null; });
  return filling;
}

module.exports = { KEY, STALE_DAYS, get, mainBank, read, saveBank, fill };
