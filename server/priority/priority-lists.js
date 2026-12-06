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
 *  - **תתי הפרקים והמשאבים של החברה — מהדוח "רשימת מרכזי רווח"** (‎PROFITCENTERS‎, גם הוא בלי מכסה): חתך 3 — תתי
 *    הפרקים ("01 עבודות עפר"), חתך 4 — המשאבים ("01-20 מצעים"); משאב שייך לתת הפרק שהקוד שלו הוא התחילית עד ה-"-"
 *    ("A120-020" ← "A120"). אלה בדיוק הקודים שנכתבים בשורת הדרישה. נבדק 01.12.26 ב-a160226: 124 תתי פרקים, 277 משאבים.
 *  - **תתי הפרקים של פרויקט** — מכרטיס הפרויקט ב-API, כשיש בו טבלה כזו (ב-test11 וב-a160226 אין). שם הטבלה בכרטיס נמצא פעם אחת ונשמר כאן (‎form‎) — בלי לחפש שוב
 *    אחרי הפעלה מחדש (החיפוש עובר על עד 40 טבלאות, וכל שורה שחוזרת נספרת).
 *  - **חסר:** העובד כתב שם שאין ברשימה (פרויקט חדש, תת פרק חדש) ← ‎fresh*‎ מביא מיד מפריוריטי (לכל היותר פעם בדקה),
 *    ומחפשים שוב.
 */
const D = require('../core').Db;
const Ports = require('../core').Ports;
const Priority = require('../integrations').Priority;
const Reports = require('../integrations').PriorityReports;
const GrLines = require('./gr-lines');

const workHours = () => !Ports.has('waBot') || Ports.get('waBot').workHours();
const REFRESH_MS = 24 * 3600000;
const MISS_GAP_MS = 60000;
const PREFIX = 'priority_lists:';
const keyOf = (company) => `priority_lists:${company}`;
const PROJECTS = '__projects__';
const CODING = '__coding__';

const read = (company) => D.getSetting(keyOf(company), null) ?? { chapters: {} };
const entryOf = (company, k) => (k === PROJECTS ? read(company).projects : k === CODING ? read(company).coding : read(company).chapters?.[k]) ?? null;

function put(company, k, list) {
  const s = read(company);
  const prev = k === PROJECTS ? s.projects : k === CODING ? s.coding : s.chapters?.[k];
  const now = Date.now();
  const same = prev && JSON.stringify(prev.list) === JSON.stringify(list);
  const e = { list, at: now, changed: same ? prev.changed : now };
  if (k === PROJECTS) s.projects = e;
  else if (k === CODING) s.coding = e;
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
/*
 * 📍 תתי הפרקים הם היום **אזור בפרויקט** — אליו מיועדת הדרישה או קבלת הסחורה (01.12.26): "S0 מבנה A", "P1 חניון משותף",
 * "M1 מסחרי B1", "B1 ביסוס". ברשימת מרכזי הרווח (חתך 3) יש גם תתי פרקים ישנים לפי מקצוע ("01 עבודות עפר", "02 עבודות בטון")
 * — מתחתם המשאבים (חתך 4, "02-60"). בשורה: תת הפרק — האזור, המשאב — של המקצוע של הפריט (נבדק בשורות אמיתיות ב-a160226:
 * "B1 / 02-60 לוח קלקר", "1000 / 02-72 קרש עץ"). האזורים: קוד שמתחיל באות ואין מתחתיו משאבים, ותתי הפרקים הכלליים.
 * שמות האזורים בפריוריטי עוד מתעדכנים — הרשימה מתעדכנת פעם ביום.
 */
// 📍 אזור: קוד באות (P1, B1, A150), תת פרק של שלוש ספרות ומעלה (100, 150, 200 בדק, 1000 — אזור, לא מקצוע; 06.12.26), או "כללי".
// מקצוע — ספרה או שתיים ("06 נגרות", "20 שלד")
function areasOf(coding) {
  return (coding ?? []).filter((c) => (/^[A-Za-z]/.test(c.chapter) && !(c.topics ?? []).length) || /^\d{3,}$/.test(c.chapter) || /כללי/.test(c.chapterDes ?? ''))
    .map((c) => ({ chapter: c.chapter, chapterDes: c.chapterDes, topics: [] }));
}
/** האזורים שמתאימים לטקסט ("חניון" ← "חניון משותף", "חניון למבנה") */
function matchAreas(list, text) {
  const norm = (x) => String(x ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  const n = norm(text).replace(/^(בניין|מבנה|תת פרק|אזור)\s+(?=\S)/, (m) => (/^(בניין|מבנה)/.test(m) ? m : ''));
  if (n.length < 2) return [];
  const words = n.split(' ').filter((w) => w.length >= 2);
  return (list ?? []).filter((b) => { const d = norm(b.chapterDes || b.chapter); return d.includes(n) || (words.length > 1 && words.every((w) => d.includes(w))); });
}

const projectsFetcher = (company) => async () => (await projectsFromReport(company)) ?? Priority.projects(company, { force: true });

/**
 * תתי הפרקים והמשאבים של החברה מהדוח "רשימת מרכזי רווח" ‎[{ chapter, chapterDes, topics: [{ topic, topicDes }] }]‎,
 * לפי הקוד. ‎null‎ — הדוח לא זמין או נכשל (ואז הבוט לא שואל על תת פרק, כמו קודם — בלי קריאה כבדה מה-API).
 */
async function codingFromReport(company) {
  if (!Reports.available()) return null;
  const { html, empty } = await Reports.run(company, 'PROFITCENTERS', { fields: { 'מרכז רווח': '*' } });
  if (empty) return [];
  const { header, rows } = Reports.table(html, ['מרכז רווח', 'תאור מרכז רווח']);
  if (!header) return null;
  const cut = (r) => String(r._groups?.['חתך'] ?? r._group ?? '').replace(/^.*:/, '').trim();
  const chapters = new Map();
  for (const r of rows.filter((x) => cut(x) === '3' && x['מרכז רווח'])) {
    chapters.set(r['מרכז רווח'], { chapter: r['מרכז רווח'], chapterDes: r['תאור מרכז רווח'] ?? '', topics: [] });
  }
  for (const r of rows.filter((x) => cut(x) === '4' && x['מרכז רווח'])) {
    const ch = chapters.get(r['מרכז רווח'].split('-')[0]);
    if (ch && r['מרכז רווח'].includes('-')) ch.topics.push({ topic: r['מרכז רווח'], topicDes: r['תאור מרכז רווח'] ?? '' });
  }
  const byCode = (a, b) => a.localeCompare(b, 'en', { numeric: true });
  for (const ch of chapters.values()) ch.topics.sort((a, b) => byCode(a.topic, b.topic));
  return [...chapters.values()].sort((a, b) => byCode(a.chapter, b.chapter));
}
const codingFetcher = (company) => async () => {
  const list = await codingFromReport(company);
  if (list === null) throw new Error('הדוח "רשימת מרכזי רווח" אינו זמין');
  return list;
};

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
  /** תתי הפרקים והמשאבים של החברה (מרכזי רווח, חתך 3 ו-4); ‎null‎ — הדוח לא זמין */
  coding: (company) => get(company, CODING, codingFetcher(company)).catch((err) => {
    console.error(`[משימון] תתי הפרקים והמשאבים מהדוח "רשימת מרכזי רווח" (${company}):`, err.message);
    return null;
  }),
  /**
   * האזורים בפרויקט (תתי הפרקים) — מכרטיס הפרויקט כשיש בו טבלה כזו (‎from: 'card'‎), ואחרת האזורים מרשימת מרכזי הרווח
   * (‎from: 'coding'‎). ‎{ list, from }‎ — רשימה ריקה: אין (ואז לא שואלים).
   */
  areas: async (company, project) => {
    const card = project ? await get(company, project, chaptersFetcher(company, project)).catch((err) => {
      console.error(`[משימון] תתי הפרקים בכרטיס הפרויקט (${company} ${project}):`, err.message);
      return null;
    }) : null;
    if (card?.length) return { list: card, from: 'card' };
    const coding = await module.exports.coding(company);
    return { list: areasOf(coding), from: coding ? 'coding' : null, none: card === null && coding === null };
  },
  /**
   * 📍 מה עושים עם תת הפרק בפרויקט הזה (03.12.26) — לפי השורות של הקבלות שלו (‎gr-lines.js‎, בלי קריאה נוספת):
   *  - ‎ask‎ — הפרויקט עובד לפי אזורים (יש בשורות שלו אזור), או שיש לו תתי פרקים בכרטיס: שואלים. ‎used‎ — האזורים שבשימוש
   *    בפרויקט, הנפוץ קודם (הם הכפתורים), ו-‎list‎ — הם, ואחריהם שאר האזורים (לכתיבה במילים).
   *  - ‎fixed‎ — הפרויקט לא עובד לפי אזורים ("200 בדק", "150 מטה", "101 כללי"): לא שואלים; ‎fixed‎ — תת הפרק הנפוץ בשורות
   *    שלו, ו-‎list‎ — כל תתי הפרקים (לשינוי, "תת פרק …"). תת פרק של מקצוע ("06", "20") אינו נחשב — שואלים.
   *  - ‎none‎ — אין קבלות לפרויקט (פרויקט חדש): לא שואלים, והשורות על הקידוד של הפריט — כמו קודם.
   */
  projectAreas: async (company, project) => {
    const { list, from, none } = await module.exports.areas(company, project);
    if (from === 'card') return { mode: 'ask', list, used: [], from };
    if (!list.length) return { mode: 'none', list: [], used: [], from, none };
    const hist = await GrLines.projectChapters(company, project);
    // אזורים בשימוש — באות בלבד ("200 בדק" לבד — פרויקט בלי אזורים: תת פרק קבוע, למטה)
    const area = (ch) => list.find((a) => a.chapter === ch && /^[A-Za-z]/.test(a.chapter) && !/כללי/.test(a.chapterDes ?? ''));
    const used = hist.filter((h) => area(h.chapter)).map((h) => h.chapter);
    if (used.length) return { mode: 'ask', list: [...used.map(area), ...list.filter((a) => !used.includes(a.chapter))], used, from };
    // 🔨 תת פרק של מקצוע ("06 נגרות אומן", "20 שלד" — קוד של ספרה או שתיים) בקבלות — הקידוד הישן לפי מקצוע, לא סימן
    // שהפרויקט לא עובד לפי אזורים (PR26000019, 06.12.26): לא קובעים לפיו תת פרק קבוע. רק "200 בדק", "150 מטה" וכדומה
    const general = hist.filter((h) => !/^\d{1,2}$/.test(h.chapter));
    if (hist.length && !general.length) return { mode: 'ask', list, used: [], from };
    if (general.length) {
      const coding = module.exports.cachedCoding(company) ?? [];
      const top = general[0];
      // המשאב — מכרטיס הפריט (06.12.26), לכן בלי המשאבים של תת הפרק
      const c = coding.find((x) => x.chapter === top.chapter);
      const fixed = { chapter: top.chapter, chapterDes: c?.chapterDes ?? top.chapterDes ?? '', topics: [] };
      return { mode: 'fixed', fixed, list: list.some((a) => a.chapter === fixed.chapter) ? list : [fixed, ...list], used: [], from };
    }
    return { mode: 'none', list, used: [], from };
  },
  areasOf,
  matchAreas,
  /** תתי הפרקים והמשאבים כפי שנשמרו (בלי פנייה) — ‎null‎ כשעוד לא נקראו */
  cachedCoding: (company) => entryOf(company, CODING)?.list ?? null,
  /** מתי נבדקה ומתי השתנתה הרשימה לאחרונה — ‎{ at, changed }‎ או ‎null‎ */
  info: (company, project = null) => { const e = entryOf(company, project ?? PROJECTS); return e ? { at: e.at, changed: e.changed } : null; },
  PREFIX,
  REFRESH_MS,
  MISS_GAP_MS,
  /** לבדיקות: מוחק את כל הרשימות השמורות */
  _reset: () => { inflight.clear(); D.run(`DELETE FROM settings WHERE key LIKE '${PREFIX}%'`); }
};
