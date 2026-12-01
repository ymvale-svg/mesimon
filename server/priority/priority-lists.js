'use strict';
/**
 * 📋 הרשימות מפריוריטי — הפרויקטים של כל חברה, ולכל פרויקט תתי הפרקים והמשאבים שמתחתם.
 *
 * הוחלט 01.12.26: "את הרשימות לוקחים פעם אחת, ומעדכנים רק כשיש חדש". הרשימות נשמרות במסד (‎priority_lists:<חברה>‎),
 * כך שגם אחרי הפעלה מחדש של השרת הבוט לא פונה שוב לפריוריטי בכל שאלה:
 *  - **קריאה:** מה שנשמר, מיד. אין עדיין — פעם אחת מפריוריטי, ונשמר.
 *  - **עדכון:** ברקע, לכל היותר פעם ביום ורק בשעות העבודה (העובד לא מחכה). הרשימה מוחלפת רק כשמשהו השתנה (חדש,
 *    נמחק, שם אחר); ‎changed‎ — מתי השתנתה לאחרונה.
 *  - **הפרויקטים — מהדוח "רשימת פרויקטים"** (‎PROJLIST‎, דרך ה-Web SDK): דוח **לא נספר** במכסת הטרנזקציות ("תוכנית —
 *    חיסכון בטרנזקציות פריוריטי.md"), ובלי הפרויקטים המבוטלים. הדוח לא זמין או נכשל — מה-API, כמו קודם.
 *  - **תתי הפרקים** — מכרטיס הפרויקט ב-API (אין דוח). שם הטבלה בכרטיס נמצא פעם אחת ונשמר כאן (‎form‎) — בלי לחפש שוב
 *    אחרי הפעלה מחדש (החיפוש עובר על עד 40 טבלאות, וכל שורה שחוזרת נספרת).
 *  - **חסר:** העובד כתב שם שאין ברשימה (פרויקט חדש, תת פרק חדש) ← ‎fresh*‎ מביא מיד מפריוריטי (לכל היותר פעם בדקה),
 *    ומחפשים שוב.
 */
const D = require('../core').Db;
const Ports = require('../core').Ports;
const Priority = require('../integrations').Priority;
const Reports = require('../integrations').PriorityReports;

const workHours = () => !Ports.has('waBot') || Ports.get('waBot').workHours();
const REFRESH_MS = 24 * 3600000;
const MISS_GAP_MS = 60000;
const PREFIX = 'priority_lists:';
const keyOf = (company) => `priority_lists:${company}`;
const PROJECTS = '__projects__';

const read = (company) => D.getSetting(keyOf(company), null) ?? { chapters: {} };
const entryOf = (company, k) => (k === PROJECTS ? read(company).projects : read(company).chapters?.[k]) ?? null;

function put(company, k, list) {
  const s = read(company);
  const prev = k === PROJECTS ? s.projects : s.chapters?.[k];
  const now = Date.now();
  const same = prev && JSON.stringify(prev.list) === JSON.stringify(list);
  const e = { list, at: now, changed: same ? prev.changed : now };
  if (k === PROJECTS) s.projects = e;
  else (s.chapters ??= {})[k] = e;
  D.setSetting(keyOf(company), s);
  return e;
}

// בקשה אחת לפריוריטי לכל רשימה בכל רגע — גם כשכמה עובדים שואלים יחד
const inflight = new Map();
function fetchNow(company, k, fetcher) {
  const id = `${company}|${k}`;
  if (!inflight.has(id)) {
    inflight.set(id, (async () => {
      try { return put(company, k, await fetcher()).list; } finally { inflight.delete(id); }
    })());
  }
  return inflight.get(id);
}

async function get(company, k, fetcher) {
  const e = entryOf(company, k);
  if (!e) return fetchNow(company, k, fetcher);
  if (Date.now() - (e.at ?? 0) >= REFRESH_MS && workHours()) {
    fetchNow(company, k, fetcher).catch((err) => console.error(`[משימון] עדכון הרשימה מפריוריטי (${company} ${k}):`, err.message));
  }
  return e.list;
}

async function fresh(company, k, fetcher) {
  const e = entryOf(company, k);
  if (e && Date.now() - (e.at ?? 0) < MISS_GAP_MS) return e.list;
  return fetchNow(company, k, fetcher);
}

/** הפרויקטים מהדוח ‎[{ code, des }]‎; ‎null‎ — הדוח לא זמין או לא נקרא (ואז מה-API) */
async function projectsFromReport(company) {
  if (!Reports.available()) return null;
  try {
    const { html, empty } = await Reports.run(company, 'PROJLIST', { fields: { 'תאור פרויקט': '*' } });
    if (empty) return [];
    const { header, rows } = Reports.table(html, ['מספר פרויקט', 'תאור פרויקט']);
    if (!header) return null;
    return rows.filter((r) => r['מספר פרויקט']).map((r) => ({ code: r['מספר פרויקט'], des: r['תאור פרויקט'] ?? '' }))
      .sort((a, b) => a.code.localeCompare(b.code));
  } catch (err) {
    console.error(`[משימון] הדוח "רשימת פרויקטים" (${company}) — עוברים ל-API:`, err.message);
    return null;
  }
}
const projectsFetcher = (company) => async () => (await projectsFromReport(company)) ?? Priority.projects(company, { force: true });

/** שם הטבלה של תתי הפרקים בכרטיס הפרויקט — שמור במסד, כדי שפריוריטי לא תחפש אותה שוב */
const chaptersFetcher = (company, project) => async () => {
  const s = read(company);
  if (s.form !== undefined && Priority.chapterFormOf(company) === undefined) Priority.setChapterForm(company, s.form);
  const list = await Priority.projectChapters(company, project);
  const form = Priority.chapterFormOf(company);
  if (form !== undefined && form !== s.form) D.setSetting(keyOf(company), { ...read(company), form });
  return list;
};

module.exports = {
  /** הפרויקטים של החברה ‎[{ code, des, warehouse }]‎ */
  projects: (company) => get(company, PROJECTS, projectsFetcher(company)),
  /** פרויקט שלא נמצא ברשימה — מפריוריטי עכשיו */
  freshProjects: (company) => fresh(company, PROJECTS, projectsFetcher(company)),
  /** תתי הפרקים של הפרויקט והמשאבים שמתחתם ‎[{ chapter, chapterDes, topics }]‎ · ‎null‎ — הטבלה לא נמצאה בפריוריטי */
  chapters: (company, project) => get(company, project, chaptersFetcher(company, project)),
  /** תת פרק שלא נמצא ברשימה — מפריוריטי עכשיו */
  freshChapters: (company, project) => fresh(company, project, chaptersFetcher(company, project)),
  /** מתי נבדקה ומתי השתנתה הרשימה לאחרונה — ‎{ at, changed }‎ או ‎null‎ */
  info: (company, project = null) => { const e = entryOf(company, project ?? PROJECTS); return e ? { at: e.at, changed: e.changed } : null; },
  PREFIX,
  REFRESH_MS,
  MISS_GAP_MS,
  /** לבדיקות: מוחק את כל הרשימות השמורות */
  _reset: () => { inflight.clear(); D.run(`DELETE FROM settings WHERE key LIKE '${PREFIX}%'`); }
};
