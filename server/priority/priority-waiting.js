'use strict';
/**
 * ✍️ "ממתין לאישורך" — כל מה שמחכה לחתימה של העובד בפריוריטי, בכל המסכים ובכל החברות.
 *
 * האפיון: "אפיון — מסך אישורים במשימון פריוריטי.md". משימון מראה ומפנה; האישור — בפריוריטי.
 *
 *   • **גילוי — פעם ביום** (‎discover‎): רשימת המסכים של פריוריטי (‎$metadata‎) ← כל מסך עם סטטוס ורשימת מאשרים
 *     או "החותם הבא". מסך חדש נכנס מיד (הוחלט 24.11.26) — מנהלי המערכת מקבלים התראה לתת לו שם או לכבות.
 *     מסך סגור ל-API — התראה פעם אחת: לבקש ממנהל פריוריטי לפתוח.
 *   • **סבב — כל 10 דקות** (‎sweep‎): בכל חברה ובכל מסך פעיל — המסמכים בסטטוס "…לאישור", והחותם הבא לפי כלל אחד
 *     (‎signerOf‎). נשמר בטבלה ‎priority_waiting‎; מסמך שלא חזר — נמחק. המסך קורא מהטבלה, מיד.
 *     💰 רק מה שחדש או השתנה (01.12.26, ‎readScreen‎): בסבב — רק הכותרות; מסמך שהכותרת שלו כמו שנשמרה (‎head‎) — נשאר;
 *     חדש או השתנה — נקרא לבד, עם המאשרים. פעם בשעה (‎FULL_EVERY‎) — קריאה מלאה, ליתר ביטחון.
 *   • **העובד** (‎forUser‎): מה שהוא החותם הבא בו, המחליף של החותם, ומה שהוא שלח לאישור (‎role‎). הוותיק קודם.
 *     "ששלחתי לאישור" (26.11.26) — מי שפתח את המסמך: ‎OWNERLOGIN‎, ואם המסמך נפתח בבוט (בפריוריטי — משתמש ה-API) —
 *     העובד שפתח אותו (‎priority_docs‎). מפריוריטי, ולכן גם אחורה — כל מה שממתין עכשיו, בלי קשר למתי נשלח.
 *   • **חזרה מפריוריטי** (‎check‎): בדיקה של מסמך אחד — אושר / עבר הלאה ← יוצא מהרשימה.
 *   • **📤 ששלחתי — ההיסטוריה** (01.12.26, טבלה ‎priority_sent‎): מסמך שעובד שלח ויצא מרשימת הממתינים — נשמר, ובאותו סבב
 *     נקרא פעם אחת עם יומן הסטטוסים (‎Priority.docHistory‎): אושר / נדחה, מתי ומי (‎decisionOf‎). מוצג (הוחלט 01.12.26):
 *     🟠 ממתין — מהטבלה של הממתינים; 🟢 אושר — חשבון חלקי וחשבון עסקה עד שמשולמים (‎payment_items‎), השאר עד סוף החודש
 *     שבו אושרו; 🔴 נדחה — עד סוף החודש, עם מי דחה (סיבה — אין שדה בפריוריטי).
 *
 * קריאה בלבד מפריוריטי — שום כתיבה, ולכן בכל החברות האמיתיות.
 */
const D = require('../core').Db;
const Ports = require('../core').Ports;
const workHours = () => !Ports.has('waBot') || Ports.get('waBot').workHours();
const Priority = require('../integrations').Priority;
const Settings = require('./priority-settings');
const Approvals = require('./priority-approvals');
const Projects = require('./project-depts');

const ORG = 1;
const TYPES_KEY = 'priority_waiting_types';
const FOUND_KEY = 'priority_waiting_found';
// גרסת השדות שנקראים מכל מסך. עלתה — גילוי מחדש מיד, לא מחר (3 — קוד הפרויקט, ‎PROJDOCNO‎, 03.12.26)
const FIELDS_V = 3;
const STATE_KEY = 'priority_waiting_state';
const EVERY = 10 * 60 * 1000;
const DISCOVER_EVERY = 24 * 60 * 60 * 1000;
// מסך שסומן "תקלה" — נבדק שוב אחרי שעה, לא אחרי יום (באג 01.12.26: אחרי שבנק הטרנזקציות נגמר, הרשימה נשארה ריקה יום שלם)
const ERROR_RETRY = 60 * 60 * 1000;
// מסך שסגור ל-API — נבדק שוב כל 6 שעות: כשמנהל פריוריטי פותח אותו, הוא נכנס באותו יום (03.12.26 — הזמנות מסגרת, PDEAL)
const BLOCKED_RETRY = 6 * 60 * 60 * 1000;
const REFRESH_GAP = 60 * 1000;
const NEW_DAYS = 7;
const WARN_DAYS = 3;
const LATE_DAYS = 7;
const DAY = 86400000;
const PARALLEL = 4;
// 💰 קריאה מלאה (עם רשימת המאשרים) — פעם בשעה לכל חברה ומסך; בין לבין — רק הכותרות, ומסמך חדש או שהשתנה נקרא לבד (01.12.26)
const FULL_EVERY = 60 * 60 * 1000;
// יותר מזה השתנו מאז הסבב הקודם — קריאה מלאה אחת זולה מקריאות בודדות
const MAX_SINGLE = 10;
// 📤 ששלחתי — כמה מסמכים שיצאו מההמתנה נבדקים בכל סבב (קריאה אחת לכל אחד); ושמירה
const RESOLVE_MAX = 30;
const SENT_KEEP_DAYS = 200;
/** מסמכים שמשולמים ישירות — "אושר" נשאר עד שמשולם; המפתח במסך התשלומים (‎payment_items.ref = חברה:סוג:מספר‎) */
const PAID_TYPE = Object.freeze({ MED_DOCUMENTS_P: 'partial', DINVOICES: 'deal' });

/** הסוגים המוכרים — שם בעברית ואייקון. כל מסך אחר עם מאשרים נכנס לבד, והמנהל נותן לו שם */
const KNOWN = Object.freeze({
  PURDEMANDS: { name: 'דרישת רכש', icon: 'demand' },
  PORDERS: { name: 'הזמנת רכש', icon: 'order' },
  MED_PORDERS: { name: 'חוזה', icon: 'contract' },
  MED_DOCUMENTS_P: { name: 'חשבון חלקי', icon: 'partial' },
  DINVOICES: { name: 'חשבון עסקה', icon: 'deal' },
  // הזמנת מסגרת לרכש (תוקף, יתרה, חשבוניות מולה, רשימת מאשרים) — סגור ל-API עד שמנהל פריוריטי פותח (03.12.26)
  PDEAL: { name: 'הזמנת מסגרת', icon: 'order' },
  YINVOICES: { name: 'חשבונית ספק', icon: 'invoice' },
  PINVOICES: { name: 'חשבונית ספק מרכזת', icon: 'invoice' }
});
const FALLBACK_NAME = 'מסמך לאישור';

const parse = (v, d) => (v && typeof v === 'object' ? v : d);
const found = () => parse(D.getSetting(FOUND_KEY, null), null);
const state = () => parse(D.getSetting(STATE_KEY, null), {});
const typeSettings = () => parse(D.getSetting(TYPES_KEY, {}), {});
const companies = () => Settings.companies().filter((c) => !c.test);

/** הסוג של מסך: שם (מהמנהל / מוכר / ריק), אייקון, דלוק */
function typeOf(screen) {
  const t = typeSettings()[screen] ?? {};
  return { name: String(t.name ?? '').trim() || KNOWN[screen]?.name || '', icon: KNOWN[screen]?.icon ?? 'doc', on: t.on !== false };
}

/**
 * החותם הבא — כלל אחד לכל המסכים (נבדק 24.11.26 על כל המסמכים הממתינים בחמשת הסוגים):
 * שדה "החותם הבא" אם יש; אחרת — הראשון ברשימת המאשרים שעוד לא אישר; ובמסך בלי רשימת מאשרים — ‎USERLOGIN‎.
 * (בחשבון חלקי ‎USERLOGIN‎ בכותרת אינו החותם — לכן הוא רק למסך בלי רשימה.)
 * ‎alt‎ — המחליף של החותם (מהרשימה). ‎since‎ — האישור האחרון, ואם אין — תאריך המסמך.
 */
function signerOf(doc, s) {
  const list = s.approvers ? (Array.isArray(doc?.[s.approvers]) ? doc[s.approvers] : []) : [];
  const open = list.find((u) => u.UFLAG !== 'Y' && u.USERLOGIN);
  const signer = doc?.NEXTSIGNUSERLOGIN || open?.USERLOGIN || (!s.approvers ? doc?.USERLOGIN : null) || null;
  const row = signer ? list.find((u) => u.USERLOGIN === signer && u.UFLAG !== 'Y') : null;
  const alt = row?.ALTUSERLOGIN && row.ALTUSERLOGIN !== signer ? row.ALTUSERLOGIN : null;
  const approved = list.filter((u) => u.UFLAG === 'Y' && u.UDATE).map((u) => String(u.UDATE)).sort().at(-1);
  return { signer, alt, since: approved || doc?.CURDATE || doc?.IVDATE || null };
}

// ---------------------------------------------------------------- גילוי

async function discover({ force = false } = {}) {
  const prev = found();
  const age = prev?.at ? Date.now() - Date.parse(prev.at) : Infinity;
  const hasErrors = (prev?.screens ?? []).some((s) => s.status === 'error');
  const hasBlocked = (prev?.screens ?? []).some((s) => s.status === 'blocked');
  if (!force && prev?.v === FIELDS_V && age < DISCOVER_EVERY && !(hasErrors && age >= ERROR_RETRY) && !(hasBlocked && age >= BLOCKED_RETRY)) return prev;
  const cos = companies();
  if (!cos.length || !Priority.isEnabled()) return prev;
  let list;
  try {
    list = await Priority.approvalScreens(cos[0].code);
  } catch (err) {
    console.error('[משימון] ממתין לאישורך — רשימת המסכים:', err.message);
    return prev;
  }
  const now = D.nowIso();
  const before = new Map((prev?.screens ?? []).map((x) => [x.screen, x]));
  const screens = [];
  for (const s of list) {
    let status = 'ok', error = '';
    try {
      await Priority.waitingDoc(cos[0].code, s, '__probe__');
    } catch (err) {
      // 🚫 בנק הטרנזקציות נגמר / מגבלת קריאות — זה לא המסך. עוצרים בלי לשמור: מה שנמצא קודם נשאר (באג 01.12.26)
      if (Priority.isLimitError(err)) {
        console.error('[משימון] ממתין לאישורך — הגילוי נעצר, פריוריטי חוסם קריאות:', err.message);
        return prev;
      }
      status = Priority.isBlockedScreen(err) ? 'blocked' : 'error';
      error = String(err.message ?? '').slice(0, 200);
    }
    // הגילוי הראשון — נקודת ההתחלה, לא "חדש"
    const firstSeen = before.get(s.screen)?.firstSeen ?? (prev ? now : null);
    screens.push({ ...s, status, error, firstSeen });
  }
  const next = { at: now, v: FIELDS_V, screens };
  D.setSetting(FOUND_KEY, next);
  if (prev) {
    const fresh = screens.filter((s) => s.status === 'ok' && !before.has(s.screen) && !KNOWN[s.screen]);
    if (fresh.length) {
      Approvals.alertAdmins(`נמצא בפריוריטי סוג חדש עם מאשרים: ${fresh.map((s) => s.screen).join(', ')}`, [
        'מסמכים שממתינים לאישור במסך הזה מופיעים מעכשיו לחותמים ב"ממתין לאישורך", בשם "מסמך לאישור".',
        'לתת לו שם בעברית, או לכבות: משימון פריוריטי ← הגדרות ← סוגי אישורים.'
      ].join('\n'));
    }
  }
  const blocked = screens.filter((s) => s.status === 'blocked' && before.get(s.screen)?.status !== 'blocked');
  if (blocked.length) {
    Approvals.alertAdmins(`מסכים עם מאשרים בפריוריטי שסגורים למשימון: ${blocked.map((s) => s.screen).join(', ')}`, [
      'במסכים האלה יש סבב מאשרים, אבל פריוריטי לא נותן למשימון לקרוא אותם ("לא ניתן להפעיל API למסך זה").',
      'אם צריך אחד מהם ב"ממתין לאישורך" — לבקש ממנהל פריוריטי לפתוח אותו ל-API. אחרי שייפתח הוא ייכנס לבד, למחרת.'
    ].join('\n'));
  }
  return next;
}

/** המסכים שהסבב קורא: נמצאו, פתוחים ל-API, ולא כובו */
const activeScreens = () => (found()?.screens ?? []).filter((s) => s.status === 'ok' && typeOf(s.screen).on);

// ---------------------------------------------------------------- סבב

/** הסכום לפני מע"מ, אם יש במסך */
function amountOf(d) {
  for (const k of ['DISPRICE', 'QPRICE', 'TOTPRICE']) if (d?.[k] !== null && d?.[k] !== undefined && Number.isFinite(Number(d[k]))) return Number(d[k]);
  return null;
}

async function pool(items, n, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(n, queue.length) }, async () => {
    while (queue.length) await fn(queue.shift());
  }));
}

const UPSERT = `INSERT INTO priority_waiting (org_id, company, screen, docno, status, signer, signer_user_id, alt, alt_user_id, subtype, party, project, amount, owner,
  owner_login, owner_user_id, since, first_seen, seen_at, head, project_code)
  VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(org_id, company, screen, docno) DO UPDATE SET status = excluded.status, signer = excluded.signer, signer_user_id = excluded.signer_user_id,
    alt = excluded.alt, alt_user_id = excluded.alt_user_id, subtype = excluded.subtype, party = excluded.party, project = excluded.project,
    amount = excluded.amount, owner = excluded.owner, owner_login = excluded.owner_login, owner_user_id = excluded.owner_user_id,
    since = excluded.since, seen_at = excluded.seen_at, head = excluded.head, project_code = excluded.project_code`;

/** "טביעת האצבע" של הכותרת — כל השדות שנקראו בלי רשימת המאשרים. השתנתה — מישהו אישר, או שהמסמך תוקן */
function headOf(d, s) {
  return JSON.stringify([...s.fields, ...(s.marks ?? [])].map((f) => d?.[f] ?? null));
}

/**
 * המסמכים הממתינים במסך אחד, בחברה אחת — לשמירה. ‎{ docs, unchanged, mode }‎: ‎docs‎ — לשמור (עם המאשרים); ‎unchanged‎ —
 * מספרי מסמכים שהכותרת שלהם כמו שנשמרה (נשארים כמו שהם). ‎mode‎: ‎full‎ / ‎heads‎.
 */
async function readScreen(c, s, { lastFull, nowMs }) {
  const full = () => Priority.waitingDocs(c.code, s).then((docs) => ({ docs, unchanged: [], mode: 'full' }));
  // מסך בלי רשימת מאשרים — הכותרת היא הכול; ושעה עברה — קריאה מלאה, ליתר ביטחון
  if (!s.approvers || !lastFull || nowMs - lastFull >= FULL_EVERY) return full();
  const stored = new Map(D.all('SELECT docno, head FROM priority_waiting WHERE org_id = ? AND company = ? AND screen = ?', ORG, c.code, s.screen)
    .map((r) => [r.docno, r.head]));
  const heads = await Priority.waitingHeads(c.code, s);
  const unchanged = [];
  const changed = [];
  for (const h of heads) {
    const docno = String(h[s.key] ?? '').trim();
    if (!docno) continue;
    if (stored.has(docno) && stored.get(docno) === headOf(h, s)) unchanged.push(docno);
    else changed.push(docno);
  }
  if (changed.length > MAX_SINGLE) return full();
  const docs = [];
  for (const docno of changed) {
    const d = await Priority.waitingDoc(c.code, s, docno);
    if (d && /לאישור/.test(String(d.STATDES ?? ''))) docs.push(d);
  }
  return { docs, unchanged, mode: 'heads' };
}

async function runSweep() {
  await discover();
  const screens = activeScreens();
  const cos = companies();
  const ids = new Map();
  const userId = async (login) => {
    if (!login) return null;
    if (!ids.has(login)) ids.set(login, (await Approvals.mesimonUserFor(login).catch(() => ({ user: null }))).user?.id ?? null);
    return ids.get(login);
  };
  // בלי רשימת המשתמשים אי אפשר לקשר חותם לעובד — עוצרים, ולא דורסים את הקישור שכבר יש (באג 01.12.26: בנק הטרנזקציות נגמר)
  let prUsers;
  try {
    prUsers = await Priority.priorityUsers();
  } catch (err) {
    const stopped = { at: D.nowIso(), full: state().full ?? {}, errors: [`משתמשי פריוריטי: ${String(err.message).slice(0, 160)}`] };
    D.setSetting(STATE_KEY, stopped);
    console.error('[משימון] ממתין לאישורך — הסבב נעצר, רשימת המשתמשים לא נקראה:', err.message);
    return stopped;
  }
  const nameOf = (login) => prUsers.find((u) => u.USERLOGIN === login)?.SNAME || login || '';
  // מסמך שנפתח בבוט — בפריוריטי הבעלים הוא משתמש ה-API; מי באמת פתח — בשרשרת (‎priority_docs‎)
  const bot = new Map(D.all("SELECT company, docno, user_id, full_name FROM priority_docs pd JOIN users u ON u.id = pd.user_id WHERE pd.org_id = ? AND pd.docno <> '' ORDER BY pd.id", ORG)
    .map((r) => [`${r.company}:${r.docno}`, r]));
  const isApi = (login) => /^api\b/i.test(String(login ?? '').trim());
  const now = D.nowIso();
  const nowMs = Date.parse(now);
  const errors = [];
  const fulls = { ...(state().full ?? {}) };
  const reads = { full: 0, heads: 0, one: 0 };
  const jobs = cos.flatMap((c) => screens.map((s) => ({ c, s })));
  let limited = false;
  await pool(jobs, PARALLEL, async ({ c, s }) => {
    if (limited) return;
    let docs, unchanged, mode;
    const fk = `${c.code}:${s.screen}`;
    try {
      ({ docs, unchanged, mode } = await readScreen(c, s, { lastFull: Date.parse(fulls[fk] ?? '') || 0, nowMs }));
    } catch (err) {
      // 🚫 מגבלת קריאות — שאר הקריאות ייכשלו גם הן; מה שכבר בטבלה נשאר כמו שהוא
      if (Priority.isLimitError(err)) { limited = true; errors.push(`פריוריטי חוסם קריאות: ${String(err.message).slice(0, 120)}`); return; }
      if (!Priority.isBlockedScreen(err)) errors.push(`${c.code}/${s.screen}: ${String(err.message).slice(0, 160)}`);
      return;
    }
    if (mode === 'full') { fulls[fk] = now; reads.full += 1; } else { reads.heads += 1; reads.one += docs.length; }
    const keep = [...unchanged];
    if (unchanged.length) {
      D.run(`UPDATE priority_waiting SET seen_at = ? WHERE org_id = ? AND company = ? AND screen = ? AND docno IN (${unchanged.map(() => '?').join(',')})`,
        now, ORG, c.code, s.screen, ...unchanged);
    }
    for (const d of docs) {
      const docno = String(d[s.key] ?? '').trim();
      if (!docno) continue;
      const g = signerOf(d, s);
      const b = bot.get(`${c.code}:${docno}`);
      // בחלק מהמסכים (חוזים) ‎OWNERLOGIN‎ הוא השם בעברית ("חנה (חני) גנוט") ולא שם המשתמש — מתרגמים לפי השם
      const rawOwner = String(d.OWNERLOGIN ?? '').trim();
      const ownerLogin = (rawOwner && !prUsers.some((u) => u.USERLOGIN === rawOwner) ? prUsers.find((u) => u.SNAME === rawOwner)?.USERLOGIN : null) || rawOwner || null;
      const ownerId = b?.user_id ?? (ownerLogin && !isApi(ownerLogin) ? await userId(ownerLogin) : null);
      D.run(UPSERT, ORG, c.code, s.screen, docno, String(d.STATDES ?? ''), g.signer, await userId(g.signer), g.alt, await userId(g.alt),
        String(d.CODEDES || d.TYPEDES || '').slice(0, 80), String(d.CDES || d.SUPDES || d.CUSTDES || '').slice(0, 120), String(d.PROJDES ?? '').slice(0, 120),
        amountOf(d),
        b?.full_name ?? nameOf(ownerLogin), ownerLogin, ownerId, g.since, now, now, headOf(d, s), String(d.PROJDOCNO ?? '').trim().slice(0, 40));
      keep.push(docno);
    }
    const marks = keep.map(() => '?').join(',');
    // 📤 מה שעובד שלח ויצא עכשיו מההמתנה — להיסטוריה, ונבדק בסוף הסבב (אושר / נדחה / בוטל). גם מסמך בפרויקט שמשויך
    // למחלקה — מנהל הפרויקט רואה אותו (03.12.26), גם כשמי שהכין אותו אינו משתמש משימון
    for (const left of D.all(`SELECT * FROM priority_waiting WHERE org_id = ? AND company = ? AND screen = ?${keep.length ? ` AND docno NOT IN (${marks})` : ''}`,
      ORG, c.code, s.screen, ...keep)) {
      if (!left.owner_user_id && !Projects.isLinked(left.company, left.project_code, left.project)) continue;
      D.run(SENT_LEFT, ORG, left.company, left.screen, left.docno, left.owner_user_id, left.subtype, left.party, left.project, left.amount, left.signer, left.first_seen, now, now,
        left.project_code ?? '', left.owner ?? '');
    }
    D.run(`DELETE FROM priority_waiting WHERE org_id = ? AND company = ? AND screen = ?${keep.length ? ` AND docno NOT IN (${marks})` : ''}`, ORG, c.code, s.screen, ...keep);
  });
  // מסך שכובה, או שכבר אינו ברשימה — השורות שלו יוצאות
  // מסך שכובה, נסגר ל-API או כבר אינו ברשימה — השורות שלו יוצאות. מסך ב"תקלה" — נשאר עם מה שהיה (נבדק שוב אחרי שעה)
  const keepScreens = (found()?.screens ?? []).filter((s) => s.status !== 'blocked' && typeOf(s.screen).on).map((s) => s.screen);
  if (found()) D.run(`DELETE FROM priority_waiting WHERE org_id = ?${keepScreens.length ? ` AND screen NOT IN (${keepScreens.map(() => '?').join(',')})` : ''}`, ORG, ...keepScreens);
  if (!limited) await resolveSent(now).catch((err) => errors.push(`ששלחתי: ${String(err.message).slice(0, 160)}`));
  const next = { at: now, full: fulls, reads, errors: errors.slice(0, 20) };
  D.setSetting(STATE_KEY, next);
  if (reads.heads) console.log(`[משימון] ממתין לאישורך — קריאה מלאה: ${reads.full}, כותרות בלבד: ${reads.heads}, מסמכים שהשתנו: ${reads.one}`);
  if (errors.length) console.error(`[משימון] ממתין לאישורך — ${errors.length} קריאות נכשלו:`, errors.slice(0, 3).join(' | '));
  return next;
}

// ---------------------------------------------------------------- 📤 ששלחתי — ההיסטוריה

const SENT_LEFT = `INSERT INTO priority_sent (org_id, company, screen, docno, owner_user_id, status, subtype, party, project, amount, last_signer, sent_at, created_at, updated_at,
  project_code, owner)
  VALUES (?,?,?,?,?, 'left', ?,?,?,?,?,?,?,?,?,?)
  ON CONFLICT(org_id, company, screen, docno) DO UPDATE SET owner_user_id = excluded.owner_user_id, status = 'left', subtype = excluded.subtype,
    project_code = excluded.project_code, owner = excluded.owner,
    party = excluded.party, project = excluded.project, amount = excluded.amount, last_signer = excluded.last_signer,
    sent_at = COALESCE(priority_sent.sent_at, excluded.sent_at), decided_at = NULL, decided_by = NULL, updated_at = excluded.updated_at`;

/**
 * מה קרה למסמך שיצא מההמתנה — מהסטטוס שלו ומיומן הסטטוסים. טהור, לבדיקות. ‎{ status, docStatus, at, by }‎:
 * ‎ok‎ אושר · ‎bad‎ נדחה · ‎gone‎ בוטל / חזר לטיוטא / לא נמצא · ‎back‎ חזר להמתנה. ‎at‎ / ‎by‎ — השינוי שאחרי ההמתנה האחרונה ביומן
 * (מי אישר / מי דחה); אין יומן — ‎null‎.
 */
function decisionOf(d) {
  if (!d) return { status: 'gone', docStatus: '', at: null, by: null };
  const st = String(d.STATDES ?? '');
  if (/לאישור/.test(st)) return { status: 'back', docStatus: st, at: null, by: null };
  const log = (Array.isArray(d.DOCTODOLISTLOG_SUBFORM) ? d.DOCTODOLISTLOG_SUBFORM : []).filter((x) => x?.UDATE)
    .sort((a, b) => String(a.UDATE).localeCompare(String(b.UDATE)));
  const lastWait = log.map((x) => /לאישור/.test(String(x.STATDES ?? ''))).lastIndexOf(true);
  const step = (lastWait >= 0 ? log[lastWait + 1] : null) ?? log.at(-1) ?? null;
  const at = step?.UDATE ?? null;
  const by = step?.USERLOGIN ?? null;
  if (/נדח|דחי/.test(st)) return { status: 'bad', docStatus: st, at, by };
  if (/מבוטל|טיוט|פתיחה\s*חוזרת/.test(st)) return { status: 'gone', docStatus: st, at, by };
  return { status: 'ok', docStatus: st, at, by };
}

/** המסמכים שיצאו מההמתנה ועוד לא נבדקו — עד ‎RESOLVE_MAX‎ בכל סבב. מגבלת קריאות — עוצרים (ננסה בסבב הבא) */
async function resolveSent(now) {
  const screens = new Map((found()?.screens ?? []).map((s) => [s.screen, s]));
  for (const r of D.all("SELECT * FROM priority_sent WHERE org_id = ? AND status = 'left' ORDER BY updated_at LIMIT ?", ORG, RESOLVE_MAX)) {
    const s = screens.get(r.screen);
    let d = null;
    if (s) {
      try {
        d = await Priority.docHistory(r.company, s, r.docno);
      } catch (err) {
        if (Priority.isLimitError(err)) return;
        continue;
      }
    }
    const v = decisionOf(d);
    D.run('UPDATE priority_sent SET status = ?, doc_status = ?, decided_at = ?, decided_by = ?, updated_at = ? WHERE id = ?',
      v.status, v.docStatus, v.at ?? (v.status === 'ok' || v.status === 'bad' ? now : null), v.by, now, r.id);
  }
  D.run('DELETE FROM priority_sent WHERE org_id = ? AND updated_at < ?', ORG, new Date(Date.now() - SENT_KEEP_DAYS * DAY).toISOString());
}

const monthIL = (iso) => (iso ? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit' }).format(new Date(iso)) : '');

/**
 * מה שהעובד שלח ושכבר הוכרע — לתצוגה (הוחלט 01.12.26): נדחה — עד סוף החודש; אושר — חשבון חלקי וחשבון עסקה עד שמשולמים,
 * השאר עד סוף החודש שבו אושרו. מסמך שחזר להמתנה — רק מהטבלה של הממתינים.
 */
function sentHistory(userId, names, waitingKeys, proj = Projects.of(userId)) {
  const thisMonth = monthIL(new Date().toISOString());
  const out = [];
  const list = proj.size ? D.all("SELECT * FROM priority_sent WHERE org_id = ? AND status IN ('ok','bad')", ORG)
    .filter((h) => Number(h.owner_user_id) === Number(userId) || proj.has(h.company, h.project_code, h.project))
    : D.all("SELECT * FROM priority_sent WHERE org_id = ? AND owner_user_id = ? AND status IN ('ok','bad')", ORG, userId);
  for (const h of list) {
    if (waitingKeys.has(`${h.company}:${h.screen}:${h.docno}`)) continue;
    const decidedMonth = monthIL(h.decided_at ?? h.updated_at);
    let pay = null;
    if (h.status === 'ok' && PAID_TYPE[h.screen]) {
      const p = D.get('SELECT stage, pay_day FROM payment_items WHERE ref = ?', `${h.company}:${PAID_TYPE[h.screen]}:${h.docno}`);
      if (p?.stage === 'paid' || p?.stage === 'cancelled') continue;
      pay = { stage: p?.stage ?? 'none', payDay: p?.pay_day ?? '' };
    } else if (decidedMonth !== thisMonth) continue;
    const t = typeOf(h.screen);
    out.push({
      id: -h.id, screen: h.screen, type: t.name || h.subtype || FALLBACK_NAME, icon: t.icon, isNew: false,
      docno: h.docno, company: h.company, companyName: names.get(h.company) ?? h.company, project: h.project, party: h.party, amount: h.amount,
      owner: h.owner ?? '', since: h.sent_at, days: daysSince(h.decided_at), level: '', role: 'sent', state: h.status,
      viaProject: Number(h.owner_user_id) !== Number(userId),
      decidedAt: h.decided_at, decidedBy: h.decided_by ?? '', docStatus: h.doc_status, pay, altFor: null, waitingFor: null,
      link: Priority.docLink(h.company, h.screen, h.docno)
    });
  }
  return out;
}

let running = null;
/** סבב: פעם ב-10 דקות לכל היותר (‎force‎ — עכשיו). סבב שכבר רץ — מחכים לו */
async function sweep({ force = false } = {}) {
  if (!Priority.isEnabled()) return null;
  // 💰 ברקע — רק בשעות העבודה: כל סבב קורא כל מסך אישורים בכל חברה, עם המאשרים (דוח הטרנזקציות, 30.11.26).
  // "רענון" במסך (‎force‎) — תמיד
  if (!force && !workHours()) return null;
  if (running) return running;
  const at = state().at;
  if (!force && at && Date.now() - Date.parse(at) < EVERY) return null;
  running = runSweep().finally(() => { running = null; });
  return running;
}

// ---------------------------------------------------------------- העובד

const daysSince = (iso) => {
  const t = Date.parse(iso ?? '');
  return Number.isFinite(t) ? Math.max(0, Math.floor((Date.now() - t) / DAY)) : 0;
};

function card(r, userId, names) {
  const t = typeOf(r.screen);
  const f = (found()?.screens ?? []).find((s) => s.screen === r.screen);
  const days = daysSince(r.since);
  const me = Number(userId);
  const role = Number(r.signer_user_id) === me ? 'sign' : Number(r.alt_user_id) === me ? 'alt' : 'sent';
  return {
    id: r.id,
    screen: r.screen,
    type: t.name || r.subtype || FALLBACK_NAME,
    icon: t.icon,
    isNew: Boolean(!KNOWN[r.screen] && f?.firstSeen && Date.now() - Date.parse(f.firstSeen) < NEW_DAYS * DAY),
    docno: r.docno,
    company: r.company,
    companyName: names.get(r.company) ?? r.company,
    project: r.project,
    party: r.party,
    amount: r.amount,
    owner: r.owner,
    since: r.since,
    days,
    level: days >= LATE_DAYS ? 'late' : days >= WARN_DAYS ? 'warn' : '',
    role,
    // 📤 ששלחתי: מה שבטבלה של הממתינים — תמיד "ממתין"
    state: role === 'sent' ? 'wait' : null,
    altFor: role === 'alt' ? (r.signer ?? '') : null,
    // 🏗️ בפרויקט שהוא מנהל — מישהו אחר הכין (‎owner‎ — מי)
    viaProject: role === 'sent' && Number(r.owner_user_id) !== me,
    // "ששלחתי לאישור" — אצל מי זה עכשיו
    waitingFor: role === 'sent' ? (r.signer ?? '') : null,
    link: Priority.docLink(r.company, r.screen, r.docno)
  };
}

/** האם העובד רואה את המסמך: החותם, המחליף, מי ששלח — או מנהל הפרויקט שלו (‎project-depts.js‎) */
function mayView(r, userId, proj = Projects.of(userId)) {
  const me = Number(userId);
  return Number(r.signer_user_id) === me || Number(r.alt_user_id) === me || Number(r.owner_user_id) === me || proj.has(r.company, r.project_code, r.project);
}

/** מה שממתין לעובד — כחותם הבא, כמחליף, ומה ששלח לאישור (וכל מה שממתין בפרויקטים שהוא מנהל) (‎role‎: sign / alt / sent). הוותיק קודם. ‎{ items, at }‎ */
async function forUser(userId) {
  const proj = Projects.of(userId);
  const rows = D.all('SELECT * FROM priority_waiting WHERE org_id = ?', ORG).filter((r) => mayView(r, userId, proj));
  const names = new Map(Settings.companies().map((c) => [c.code, c.name]));
  const cards = rows.map((r) => card(r, userId, names));
  const history = sentHistory(userId, names, new Set(rows.map((r) => `${r.company}:${r.screen}:${r.docno}`)), proj);
  const prUsers = cards.some((c) => c.role !== 'sign') || history.length ? await Priority.priorityUsers().catch(() => []) : [];
  const nameOf = (login) => prUsers.find((u) => u.USERLOGIN === login)?.SNAME || login;
  const items = [...cards.map((c) => (c.role === 'alt' ? { ...c, altFor: nameOf(c.altFor) }
    : c.role === 'sent' ? { ...c, waitingFor: c.waitingFor ? nameOf(c.waitingFor) : '' } : c)),
  ...history.map((h) => ({ ...h, decidedBy: h.decidedBy ? nameOf(h.decidedBy) : '' }))];
  items.sort((a, b) => (b.days - a.days) || String(a.since ?? '').localeCompare(String(b.since ?? '')) || a.docno.localeCompare(b.docno));
  return { items, at: state().at ?? null };
}

const lastRefresh = new Map();
/** "רענון" — סבב עכשיו (פעם בדקה לכל עובד), ואז הרשימה */
async function refresh(userId) {
  const last = lastRefresh.get(userId) ?? 0;
  if (Date.now() - last >= REFRESH_GAP) {
    lastRefresh.set(userId, Date.now());
    await sweep({ force: true });
  }
  return forUser(userId);
}

/**
 * העובד חזר מפריוריטי — בדיקה של המסמך שפתח. כבר לא ממתין לו ← יוצא מהטבלה.
 * ‎{ gone, docno, status, next }‎ — ‎next‎: השם של החותם הבא, אם עוד ממתין (אצל מישהו אחר).
 */
async function check(userId, id) {
  const found1 = D.get('SELECT * FROM priority_waiting WHERE id = ? AND org_id = ?', Number(id), ORG);
  const r = found1 && mayView(found1, userId) ? found1 : null;
  if (!r) return { gone: true, docno: '', status: '', next: '' };
  const sentOnly = Number(r.signer_user_id) !== Number(userId) && Number(r.alt_user_id) !== Number(userId);
  const s = (found()?.screens ?? []).find((x) => x.screen === r.screen);
  if (!s) return { gone: false, docno: r.docno, status: r.status, next: '' };
  const doc = await Priority.waitingDoc(r.company, s, r.docno);
  const waiting = doc && /לאישור/.test(String(doc.STATDES ?? ''));
  const g = waiting ? signerOf(doc, s) : { signer: null, alt: null };
  // ששלחתי — יוצא רק כשכבר אינו ממתין (חותם אחר — הסבב הבא יעדכן אצל מי)
  if (waiting && (sentOnly || (g.signer === r.signer && g.alt === r.alt))) return { gone: false, docno: r.docno, status: doc.STATDES, next: '' };
  D.run('DELETE FROM priority_waiting WHERE id = ?', r.id);
  let next = '';
  if (waiting && g.signer) {
    const list = await Priority.priorityUsers().catch(() => []);
    next = list.find((u) => u.USERLOGIN === g.signer)?.SNAME || g.signer;
  }
  return { gone: true, docno: r.docno, status: String(doc?.STATDES ?? ''), next };
}

// ---------------------------------------------------------------- מנהלי המערכת

/** סוגי האישורים, חותמים שלא מקושרים, ומסמכים בלי חותם */
async function adminView() {
  const f = found();
  const counts = new Map(D.all('SELECT screen, COUNT(*) AS n FROM priority_waiting WHERE org_id = ? GROUP BY screen', ORG).map((r) => [r.screen, r.n]));
  const types = (f?.screens ?? []).map((s) => {
    const t = typeOf(s.screen);
    return {
      screen: s.screen, name: t.name, suggested: KNOWN[s.screen]?.name ?? '', on: t.on, status: s.status, error: s.error,
      known: Boolean(KNOWN[s.screen]), isNew: Boolean(!KNOWN[s.screen] && s.firstSeen && Date.now() - Date.parse(s.firstSeen) < NEW_DAYS * DAY),
      count: counts.get(s.screen) ?? 0
    };
  }).sort((a, b) => (a.status === 'ok' ? 0 : 1) - (b.status === 'ok' ? 0 : 1) || (b.known - a.known) || b.count - a.count || a.screen.localeCompare(b.screen));
  const prUsers = await Priority.priorityUsers().catch(() => []);
  const unmapped = D.all(`SELECT signer AS login, COUNT(*) AS n FROM priority_waiting WHERE org_id = ? AND signer IS NOT NULL AND signer_user_id IS NULL
    GROUP BY signer ORDER BY n DESC`, ORG).map((r) => {
    const pr = prUsers.find((u) => u.USERLOGIN === r.login);
    return { login: r.login, name: pr?.SNAME ?? '', email: pr?.EMAIL ?? '', count: r.n };
  });
  const noSigner = D.all('SELECT company, screen, docno FROM priority_waiting WHERE org_id = ? AND signer IS NULL ORDER BY company, docno LIMIT 50', ORG);
  const users = D.all("SELECT id, full_name AS name FROM users WHERE status = 'active' AND role <> 'vendor' ORDER BY full_name");
  return { types, unmapped, noSigner, users, discoveredAt: f?.at ?? null, sweptAt: state().at ?? null, errors: state().errors ?? [] };
}

/** "בדוק עכשיו" (מנהלי מערכת): גילוי מחדש של כל המסכים וסבב — ומה שהמסך של המנהלים מציג */
async function recheck() {
  await discover({ force: true });
  await sweep({ force: true });
  return adminView();
}

/** שם בעברית / דלוק או כבוי לסוג. מסך שכובה — השורות שלו יוצאות מיד */
function setType(screen, { name, on } = {}) {
  if (!(found()?.screens ?? []).some((s) => s.screen === screen)) throw Object.assign(new Error('אין סוג כזה'), { status: 404 });
  const all = typeSettings();
  const cur = all[screen] ?? {};
  const next = { ...cur };
  if (name !== undefined) next.name = String(name ?? '').trim().slice(0, 40);
  if (on !== undefined) next.on = Boolean(on);
  D.setSetting(TYPES_KEY, { ...all, [screen]: next });
  if (next.on === false) D.run('DELETE FROM priority_waiting WHERE org_id = ? AND screen = ?', ORG, screen);
  return typeOf(screen);
}

/** קישור חותם בפריוריטי למשתמש משימון (‎priority_user_map‎) — והשורות שלו מתעדכנות מיד */
function mapUser(login, userId) {
  const l = String(login ?? '').trim();
  const u = D.get("SELECT id FROM users WHERE id = ? AND status = 'active'", Number(userId));
  if (!l || !u) throw Object.assign(new Error('צריך חותם ומשתמש משימון פעיל'), { status: 400 });
  D.setSetting('priority_user_map', { ...(D.getSetting('priority_user_map', {}) ?? {}), [l]: u.id });
  D.run('UPDATE priority_waiting SET signer_user_id = ? WHERE org_id = ? AND signer = ?', u.id, ORG, l);
  D.run('UPDATE priority_waiting SET alt_user_id = ? WHERE org_id = ? AND alt = ?', u.id, ORG, l);
  return { login: l, userId: u.id };
}

let timer = null;
function start() {
  if (timer) clearInterval(timer);
  const tick = () => sweep().catch((err) => console.error('[משימון] ממתין לאישורך — סבב:', err.message));
  timer = setInterval(tick, 2 * 60 * 1000);
  timer.unref?.();
  setTimeout(tick, 45000).unref?.();
}

/** ההגדרה של מסך אחד (מפתח, שדות, רשימת מאשרים) — מהגילוי האחרון. ‎null‎ — לא נמצא או כבוי */
const screenSpec = (screen) => activeScreens().find((s) => s.screen === screen) ?? null;

module.exports = {
  FULL_EVERY, MAX_SINGLE,
  KNOWN, FALLBACK_NAME, WARN_DAYS, LATE_DAYS, screenSpec,
  signerOf, headOf, decisionOf, PAID_TYPE, discover, recheck, sweep, forUser, refresh, check, adminView, setType, mapUser, start, typeOf
};
