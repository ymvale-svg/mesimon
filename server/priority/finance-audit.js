'use strict';
/**
 * 🧾 יומן הפעולות הכספיות בלוח התשלומים (#376): פתיחת טיוטת תשלום (העברה / המחאה), "שולם" ביד והחזרה לממתין, חשבונית ספק,
 * שינוי חשבון בנק בכרטיס ספק (‎transfer-letter.js‎), "תאריך לתשלום" שנכתב לפריוריטי,
 * וייצוא הלוח לאקסל — שורה בטבלה ‎finance_audit‎ על כל פעולה, גם כשנכשלה (‎status = error:<קוד>‎).
 * בלי פרטי חשבון בנק מלאים: החשבון — 4 הספרות האחרונות בלבד; הספק — הקוד. רק מנהלי מערכת רואים (‎/api/priority/finance-log‎).
 */
const D = require('../core').Db;

const ORG = 1;
const ACTIONS = Object.freeze(['payment-draft', 'mark-paid', 'unmark-paid', 'supplier-invoice', 'export-xlsx', 'close-run', 'reopen-run', 'supplier-bank', 'move-pay-day', 'move-grant', 'pay-date-priority']);

/** מיסוך חשבון: רק 4 התווים האחרונים ("…2742"); קצר מזה — כולו מוסתר */
const mask = (v) => { const s = String(v ?? '').trim(); return !s ? '' : s.length > 4 ? `…${s.slice(-4)}` : '…'; };
const num = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 100) / 100);

/**
 * רישום פעולה. ‎{ actor, action, company, ref, doc, amount, supplier, account, error }‎ — ‎error‎ (שגיאה שנזרקה) ← ‎error:<status>‎.
 * לעולם לא זורק: תקלה ביומן לא עוצרת את הפעולה (נרשמת בלוג השרת).
 */
function record({ actor, action, company = '', ref = '', doc = '', amount = null, supplier = '', account = '', error = null } = {}) {
  try {
    if (!ACTIONS.includes(action)) throw new Error(`פעולה לא מוכרת: ${action}`);
    const status = error ? `error:${error.status ?? 500}` : 'ok';
    D.run(`INSERT INTO finance_audit (org_id, at, user_id, user_name, company, action, ref, doc, amount, supplier, account, status, error)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, ORG, D.nowIso(), actor?.id ?? null, String(actor?.name ?? ''), String(company ?? ''), action,
      String(ref ?? '').slice(0, 500), String(doc ?? '').slice(0, 100), num(amount), String(supplier ?? '').slice(0, 50), mask(account),
      status, error ? String(error.message ?? error).slice(0, 300) : '');
  } catch (err) {
    console.error('[משימון] יומן פעולות כספיות — הרישום נכשל:', err.message);
  }
}

/** השורות האחרונות (החדשות קודם) — למסך ההגדרות */
function list({ limit = 200 } = {}) {
  const n = Math.min(1000, Math.max(1, Number(limit) || 200));
  return D.all(`SELECT id, at, user_id AS userId, user_name AS userName, company, action, ref, doc, amount, supplier, account, status, error
    FROM finance_audit WHERE org_id = ? ORDER BY id DESC LIMIT ?`, ORG, n);
}

module.exports = { record, list, mask, ACTIONS };
