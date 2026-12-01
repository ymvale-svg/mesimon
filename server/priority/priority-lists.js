'use strict';
/**
 * 📋 הרשימות מפריוריטי — הפרויקטים של כל חברה, ולכל פרויקט תתי הפרקים והמשאבים שמתחתם.
 *
 * הוחלט 01.12.26: "את הרשימות לוקחים פעם אחת, ומעדכנים רק כשיש חדש". הרשימות נשמרות במסד (‎priority_lists:<חברה>‎),
 * כך שגם אחרי הפעלה מחדש של השרת הבוט לא פונה שוב לפריוריטי בכל שאלה:
 *  - **קריאה:** מה שנשמר, מיד. אין עדיין — פעם אחת מפריוריטי, ונשמר.
 *  - **עדכון:** ברקע, לכל היותר פעם ב-6 שעות (העובד לא מחכה). הרשימה מוחלפת רק כשמשהו השתנה (חדש, נמחק, שם אחר);
 *    ‎changed‎ — מתי השתנתה לאחרונה.
 *  - **חסר:** העובד כתב שם שאין ברשימה (פרויקט חדש, תת פרק חדש) ← ‎fresh*‎ מביא מיד מפריוריטי (לכל היותר פעם בדקה),
 *    ומחפשים שוב.
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;

const REFRESH_MS = 6 * 3600000;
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
  if (Date.now() - (e.at ?? 0) >= REFRESH_MS) {
    fetchNow(company, k, fetcher).catch((err) => console.error(`[משימון] עדכון הרשימה מפריוריטי (${company} ${k}):`, err.message));
  }
  return e.list;
}

async function fresh(company, k, fetcher) {
  const e = entryOf(company, k);
  if (e && Date.now() - (e.at ?? 0) < MISS_GAP_MS) return e.list;
  return fetchNow(company, k, fetcher);
}

const projectsFetcher = (company) => () => Priority.projects(company, { force: true });
const chaptersFetcher = (company, project) => () => Priority.projectChapters(company, project);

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
