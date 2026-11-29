'use strict';
/**
 * 🔐 יומן הכתיבות לפריוריטי, והתראה כשגישה נחסמת ("תוכנית — אבטחת הגישה לפריוריטי.md", שלב 4).
 *
 * ‎call()‎ ב-‎priority.js‎ מדווח לכאן:
 *   • כל כתיבה (‎POST‎ / ‎PATCH‎ / ‎DELETE‎) — שורה ב-‎priority_writes‎: מתי, איזה עובד, חברה, מסך, פעולה, מספר מסמך, ומה יצא.
 *     העובד — מההקשר של הבקשה (‎AiUsage.forUser‎: הבוט, האתר וסריקת המייל כבר רצים בו). בלי הקשר — ‎0‎ (רקע).
 *   • חסימה — מפת המסכים עצרה פנייה (גם קריאה), או שפריוריטי ענה "אין הרשאה" (401 / 403) ← התראה למנהלי המערכת.
 *     אותה חסימה (חברה + פעולה + מסך) — פעם בשעה, כדי לא להציף.
 * לעולם לא זורק: יומן ובקרה בלבד, לא עוצר את הכתיבה עצמה.
 */
const D = require('../core').Db;
const AiUsage = require('./ai-usage');

const KEEP_DAYS = 365;
const ALERT_EVERY = 60 * 60 * 1000;
const PRUNE_EVERY = 24 * 60 * 60 * 1000;

const SCREEN_LABEL = Object.freeze({
  DOCUMENTS_P: 'קבלת סחורה', PURDEMANDS: 'דרישת רכש', SUPPRICELIST: 'מחירון ספק', SUPPLIERS: 'ספקים',
  // מסכים לקריאה בלבד — מופיעים ביומן רק כשכתיבה אליהם נחסמה
  PORDERS: 'הזמנות רכש', LOGPART: 'מק"טים', WAREHOUSES: 'מחסנים', USERSB: 'משתמשים', DOCUMENTS_p: 'פרויקטים',
  MED_DOCUMENTS_P: 'חשבון חלקי', DINVOICES: 'חשבון עסקה', PINVOICES: 'חשבונית ספק', ACCOUNTS_PAYABLE: 'כרטיסי ספקים'
});
const PART_LABEL = Object.freeze({
  TRANSORDER_P_SUBFORM: 'שורה', PRDITEMS_SUBFORM: 'שורה', DOCPORDI_SUBFORM: 'שורה מהזמנה', EXTFILES_SUBFORM: 'קובץ מצורף',
  INTERNALDIALOGTEXT_SUBFORM: 'דו-שיח', SPARTPRICE_SUBFORM: 'מחיר', SUPPART_SUBFORM: 'מוצר לספק'
});
const OUTCOME_LABEL = Object.freeze({ ok: 'בוצע', blocked: 'נחסם במשימון', refused: 'פריוריטי סירב', error: 'שגיאה' });

/** מספר המסמך מהנתיב (‎PURDEMANDS('PD1')‎, ‎DOCUMENTS_P(DOCNO='GR1',TYPE='P')‎), ובמסמך חדש — מהתשובה */
function docnoOf(path, result) {
  const m = /^\w+\((?:\w+=)?'((?:[^']|'')*)'/.exec(String(path ?? ''));
  if (m) return m[1].replace(/''/g, "'");
  return String(result?.DOCNO ?? result?.PRDNO ?? '');
}

/** "מה נעשה" — בעברית, מהפעולה, מהחלק ומהשדות */
function actionOf(method, part, body) {
  if (body && typeof body === 'object' && body.STATDES) return `סטטוס: ${body.STATDES}`;
  const what = part ? (PART_LABEL[part] ?? part) : '';
  if (method === 'POST') return what ? `הוספה: ${what}` : 'יצירת מסמך';
  if (method === 'PATCH') return what ? `עדכון: ${what}` : 'עדכון המסמך';
  if (method === 'DELETE') return what ? `מחיקה: ${what}` : 'מחיקת המסמך';
  return method;
}

let lastPrune = 0;
function prune() {
  if (Date.now() - lastPrune < PRUNE_EVERY) return;
  lastPrune = Date.now();
  D.run('DELETE FROM priority_writes WHERE at < ?', new Date(Date.now() - KEEP_DAYS * 86400000).toISOString());
}

const alerted = new Map();
/** התראה למנהלי המערכת על חסימה — אותה חסימה פעם בשעה */
function alertAdmins({ company, method, screen, part, why }) {
  const key = `${company}|${method}|${screen}|${part}|${why}`;
  if (Date.now() - (alerted.get(key) ?? 0) < ALERT_EVERY) return;
  alerted.set(key, Date.now());
  const where = part ? `${screen}/${part}` : screen;
  const title = why === 'blocked'
    ? `🔐 פריוריטי: משימון חסם פנייה למסך ${where}`
    : `🔐 פריוריטי: אין הרשאה למסך ${where}`;
  const body = why === 'blocked'
    ? `פעולה ${method} בחברה ${company} — המסך או הפעולה אינם ברשימת המסכים של משימון, והפנייה לא יצאה. `
      + 'זה סימן לשינוי קוד לא מתוכנן או לבאג. אם המסך דרוש — להוסיף אותו ל-SCREENS (ולהרשאות משתמש ה-API בפריוריטי).'
    : `פעולה ${method} בחברה ${company} — פריוריטי ענה שאין הרשאה. כנראה חסרה הרשאה למסך הזה למשתמש ה-API בפריוריטי.`;
  for (const u of D.all("SELECT id FROM users WHERE status = 'active' AND role IN ('superadmin','admin')")) {
    D.notify({ targetType: 'user', targetId: u.id, kind: 'ai', title, body });
  }
}

/**
 * דיווח מ-‎call()‎. ‎outcome‎: ‎ok‎ · ‎blocked‎ · ‎refused‎ · ‎error‎. קריאה (‎GET‎) — רק כשנחסמה / סורבה (התראה, בלי שורה ביומן).
 * @param {{ company: string, method: string, screen: string, part?: string, path: string, body?: any, result?: any, outcome: string, error?: string }} r
 */
function record({ company, method, screen, part = '', path, body = null, result = null, outcome, error = '' }) {
  try {
    if (outcome === 'blocked' || outcome === 'refused') alertAdmins({ company, method, screen, part, why: outcome });
    if (method === 'GET') return;
    D.run(
      `INSERT INTO priority_writes (at, user_id, company, screen, part, method, docno, action, outcome, error)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      new Date().toISOString(), Number(AiUsage.currentUser()) || 0, String(company ?? ''), String(screen ?? ''), String(part ?? ''),
      method, docnoOf(path, result), actionOf(method, part, body), outcome, String(error ?? '').slice(0, 300)
    );
    prune();
  } catch (err) {
    console.error('[משימון] יומן הכתיבות לפריוריטי:', err.message);
  }
}

/**
 * הכתיבות — לחדשות קודם. ‎days‎ — כמה ימים אחורה (1–365); ‎company‎, ‎userId‎ — סינון; ‎q‎ — מספר מסמך (חלקי).
 * ‎[{ id, at, user: {id, name} | null, company, screen, screenLabel, part, method, docno, action, outcome, outcomeLabel, error }]‎
 */
function list({ days = 7, company = '', userId = null, q = '', limit = 500 } = {}) {
  const d = Math.min(Math.max(Number(days) || 7, 1), KEEP_DAYS);
  const where = ['w.at >= ?'];
  const args = [new Date(Date.now() - d * 86400000).toISOString()];
  if (company) { where.push('w.company = ?'); args.push(String(company)); }
  if (userId !== null && userId !== '' && userId !== undefined) { where.push('w.user_id = ?'); args.push(Number(userId)); }
  if (q) { where.push('w.docno LIKE ?'); args.push(`%${String(q).replace(/[%_]/g, '')}%`); }
  const rows = D.all(
    `SELECT w.*, u.full_name AS user_name FROM priority_writes w LEFT JOIN users u ON u.id = w.user_id
     WHERE ${where.join(' AND ')} ORDER BY w.at DESC, w.id DESC LIMIT ?`,
    ...args, Math.min(Number(limit) || 500, 2000)
  );
  return rows.map((r) => ({
    id: r.id, at: r.at, user: r.user_id ? { id: r.user_id, name: r.user_name ?? `משתמש ${r.user_id}` } : null,
    company: r.company, screen: r.screen, screenLabel: SCREEN_LABEL[r.screen] ?? r.screen, part: r.part, method: r.method,
    docno: r.docno, action: r.action, outcome: r.outcome, outcomeLabel: OUTCOME_LABEL[r.outcome] ?? r.outcome, error: r.error
  }));
}

/** לבדיקות — מאפס את זיכרון ההתראות */
const _reset = () => { alerted.clear(); lastPrune = 0; };

module.exports = { record, list, docnoOf, actionOf, OUTCOME_LABEL, _reset };
