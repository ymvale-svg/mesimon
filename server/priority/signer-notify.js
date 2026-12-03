'use strict';
/**
 * ✍️ הודעה בוואטסאפ לחותם הבא — **בכל סבבי האישורים** (הוחלט 24.11.26), מתוך הרשימה השמורה של "ממתין לאישורך".
 * האפיון: "אפיון — מעקב אישורים ותשלומים.md" סעיף 2.
 *
 * עד היום ההודעה יצאה רק על דרישת רכש, בקריאה נפרדת מפריוריטי (כל הדרישות עם המאשרים, כל 10 דקות). עכשיו היא נבנית מהטבלה
 * ‎priority_waiting‎ ש-‎priority-waiting.js‎ כבר מעדכן (רק מה שהשתנה) — **בלי שום קריאה נוספת לפריוריטי**: כל מסמך בכל מסך עם
 * מאשרים (דרישת רכש, הזמנת רכש, חוזה, חשבון חלקי, חשבון עסקה, וכל מסך שנמצא בגילוי), החותם הבא, ומי שלח.
 *
 *   • פעם אחת לכל מסמך ולכל חותם; עבר לחותם הבא — גם הוא מקבל.
 *   • כמה מסמכים חדשים לאותו חותם באותו סבב — **הודעה אחת מרוכזת** (עד 10 שורות, "ועוד N"). כך בהפעלה הראשונה מי שמצטברים
 *     אצלו מסמכים ישנים מקבל הודעה אחת ולא עשרות.
 *   • **בלי קישורים** (הוחלט 26.11.26): ההודעה מפנה למחשב — "💻 נכנסים במחשב למשימון פריוריטי ועוברים על מה שממתין לאישורך".
 *     הקישורים לפריוריטי — במסך ובמייל.
 *   • דרישת רכש — אותו מפתח "כבר קיבל" כמו ‎Approvals.notifyDemand‎ (ההודעה המיידית אחרי שליחת דרישה מהבוט), כדי שלא תצא פעמיים.
 *   • רק הודעה שיצאה נרשמת; מחוץ לשעות — ‎'later'‎, ננסה בסבב הבא. חותם בלי טלפון — מנהלי המערכת יודעים (פעם אחת לעובד);
 *     חותם שלא מקושר למשימון — כבר מופיע למנהלים ב"לא מקושרים" של מסך האישורים.
 */
const D = require('../core').Db;
const Ports = require('../core').Ports;
const Priority = require('../integrations').Priority;
const Approvals = require('./priority-approvals');
const Waiting = require('./priority-waiting');

const ORG = 1;
const NOTIFIED = 'pd_approval_notified';   // משותף עם ‎notifyDemand‎
const NO_PHONE = 'pd_approval_nophone';
const FAILED = 'pd_approval_failed';
const MAX_FAILS = 3;
const KEEP = 60 * 24 * 60 * 60 * 1000;
const EVERY = 10 * 60 * 1000;
const MAX_LINES = 10;
const workHours = () => !Ports.has('waBot') || Ports.get('waBot').workHours();

/** הסוף של כל הודעה (הוחלט 26.11.26) — בלי קישורים */
const GO = '💻 נכנסים במחשב למשימון פריוריטי ועוברים על מה שממתין לאישורך.';
const ICON = Object.freeze({ PURDEMANDS: '🛒', PORDERS: '📦', MED_PORDERS: '📝', MED_DOCUMENTS_P: '🧾', DINVOICES: '💳' });

const dmy = (iso) => (iso ? String(iso).slice(0, 10).split('-').reverse().join('.') : '');
const money = (n) => (Number(n) > 0 ? `₪${Math.round(Number(n)).toLocaleString('he-IL')}` : '');
const nameOf = (r) => Waiting.typeOf(r.screen).name || r.subtype || Waiting.FALLBACK_NAME;
const iconOf = (r) => ICON[r.screen] ?? '✍️';
const where = (company) => (Priority.isTest(company) ? `🧪 ${company} (סביבת בדיקה)` : `🏢 ${Priority.companyOf(company).name}`);
/** מפתח "כבר קיבל". דרישת רכש — כמו ב-‎notifyDemand‎ */
const keyOf = (r) => (r.screen === 'PURDEMANDS' ? `${r.company}:${r.docno}:${r.signer}` : `${r.company}:${r.screen}:${r.docno}:${r.signer}`);

/** הודעה על מסמך אחד */
function messageFor(r) {
  return [
    `${iconOf(r)} ממתין לך בפריוריטי *${nameOf(r)} ${r.docno}* לאישורך.`,
    `${where(r.company)}${r.project ? ` · 📁 ${r.project}` : ''}`,
    [r.party ? `🤝 ${r.party}` : null, money(r.amount) || null].filter(Boolean).join(' · '),
    [r.owner ? `נשלח ע"י ${r.owner}` : null, r.since ? `מ-${dmy(r.since)}` : null].filter(Boolean).join(' · ')
  ].filter(Boolean).concat('', GO).join('\n');
}

/** כמה מסמכים לאותו חותם — הודעה אחת */
function digestFor(rows) {
  const lines = rows.slice(0, MAX_LINES).map((r) => `• ${iconOf(r)} *${nameOf(r)} ${r.docno}*${[r.party, money(r.amount), Priority.isTest(r.company) ? `🧪 ${r.company}` : Priority.companyOf(r.company).name]
    .filter(Boolean).map((x) => ` · ${x}`).join('')}`);
  return [
    `✍️ ממתינים לאישורך בפריוריטי *${rows.length} מסמכים*:`,
    ...lines,
    rows.length > MAX_LINES ? `ועוד ${rows.length - MAX_LINES}.` : null,
    '',
    GO
  ].filter((x) => x !== null).join('\n');
}

function onceNoPhone(user, r) {
  const seen = D.getSetting(NO_PHONE, {}) ?? {};
  if (seen[String(user.id)]) return;
  seen[String(user.id)] = Date.now();
  D.setSetting(NO_PHONE, seen);
  Approvals.alertAdmins(`לחותם ${user.full_name} אין טלפון במשימון`, [`${nameOf(r)} ${r.docno} (${r.company}) מחכה לאישור של ${user.full_name} (${r.signer}),`,
    'אבל בפרופיל שלו במשימון אין מספר טלפון, ולכן לא נשלחה לו הודעה בוואטסאפ.',
    'לתיקון: להוסיף טלפון בפרופיל — ההודעה תצא בסבב הבא.'].join('\n'));
}

/** תוצאת שליחה אחת (על מסמך אחד או כמה): רק מה שיצא נרשם; נכשל ‎MAX_FAILS‎ פעמים — התראה למנהלים, פעם אחת */
function record(res, user, keys, docs) {
  if (res === 'later') return { sent: false, later: true };
  const fails = D.getSetting(FAILED, {}) ?? {};
  if (res === true) {
    const done = D.getSetting(NOTIFIED, {}) ?? {};
    for (const k of keys) done[k] = Date.now();
    for (const [x, at] of Object.entries(done)) if (Date.now() - at > KEEP) delete done[x];
    D.setSetting(NOTIFIED, done);
    if (keys.some((k) => fails[k])) { for (const k of keys) delete fails[k]; D.setSetting(FAILED, fails); }
    return { sent: true };
  }
  let alert = false;
  for (const k of keys) { fails[k] = (fails[k] ?? 0) + 1; if (fails[k] === MAX_FAILS) alert = true; }
  D.setSetting(FAILED, fails);
  if (alert) {
    Approvals.alertAdmins(`ההודעה לחותם ${user.full_name} לא נשלחה`, [`${docs} מחכה לאישור של ${user.full_name}.`,
      `הבוט ניסה ${MAX_FAILS} פעמים לשלוח לו הודעה בוואטסאפ, ולא הצליח (הפירוט ביומן הבוט, פעולה purchase_demand).`].join('\n'));
  }
  return { sent: false };
}

let lastRun = 0;
/**
 * סבב: כל מה שבטבלה, החותמים שעוד לא קיבלו — הודעה (אחת לכל חותם). ‎send(userId, text)‎ ← ‎true‎ / ‎'later'‎ / ‎false‎.
 * פעם ב-10 דקות לכל היותר, ורק בשעות העבודה (‎force‎ — עכשיו). ‎[{ userId, docs, sent, later }]‎
 */
async function sweep(send, { force = false } = {}) {
  if (!force && (Date.now() - lastRun < EVERY || !workHours())) return [];
  lastRun = Date.now();
  const done = D.getSetting(NOTIFIED, {}) ?? {};
  const rows = D.all(`SELECT w.company, w.screen, w.docno, w.signer, w.signer_user_id, w.subtype, w.party, w.project, w.amount, w.owner, w.since
    FROM priority_waiting w WHERE w.org_id = ? AND w.signer IS NOT NULL AND w.signer <> '' AND w.signer_user_id IS NOT NULL ORDER BY w.since, w.docno`, ORG)
    .filter((r) => Waiting.typeOf(r.screen).on && !done[keyOf(r)]);
  const byUser = new Map();
  for (const r of rows) {
    if (!byUser.has(r.signer_user_id)) byUser.set(r.signer_user_id, []);
    byUser.get(r.signer_user_id).push(r);
  }
  const out = [];
  for (const [uid, list] of byUser) {
    const user = D.get("SELECT id, full_name, phone FROM users WHERE id = ? AND status = 'active'", uid);
    if (!user) continue;
    if (!user.phone) { onceNoPhone(user, list[0]); continue; }
    try {
      const text = list.length === 1 ? messageFor(list[0]) : digestFor(list);
      const docs = list.map((r) => `${nameOf(r)} ${r.docno} (${r.company})`).join(', ');
      const res = record(await send(uid, text), user, list.map(keyOf), docs);
      out.push({ userId: uid, docs: list.map((r) => r.docno), ...res });
    } catch (err) {
      console.error(`[משימון] הודעה לחותם ${user.full_name}:`, err.message);
    }
  }
  return out;
}

const _reset = () => { lastRun = 0; };

module.exports = { sweep, messageFor, digestFor, keyOf, GO, MAX_LINES, _reset };
