'use strict';
/**
 * 📑 רשימות של פרויקט מאקסל — תתי הפרקים (האזורים) והמשאבים שמותרים בדרישת רכש בבוט (הוחלט 10.12.26, עם ישראל).
 *
 * לכל פרויקט בכל חברה אפשר לגרור אקסל במסך "🏗️ פרויקטים ומנהלים" במשימון פריוריטי. באקסל שתי לשוניות:
 *   • "תתי פרקים" — האזורים בפרויקט (קוד, תיאור).
 *   • "משאבים"   — המשאבים שמותרים בפרויקט (קוד, תיאור).
 * האקסל הוא **מקור האמת היחיד** לדרישת רכש בבוט בפרויקט הזה:
 *   • יש תתי פרקים — הבוט שואל "לאיזה אזור?" רק מתוכם (במקום הכרטיס / רשימת מרכזי הרווח), ואי אפשר לבחור אחר.
 *   • יש משאבים — במק"ט שיש לו כמה משאבים אפשריים, הבוט מציע רק משאבים מהרשימה (של המקצוע של הפריט). משאב אחד — בלי שאלה.
 *   • לשונית ריקה (או בלי אקסל) — כמו קודם: הכל מפריוריטי. כך פרויקט "שלא מעניין" לא צריך כלום.
 * הקודים נבדקים מול רשימת מרכזי הרווח של החברה (‎PriorityLists.coding‎): קוד שלא נמצא — אזהרה בהעלאה (הוא נשמר, כי
 * הרשימה בפריוריטי אולי עוד לא התעדכנה). קוד שנקרא כמספר ("1" במקום "01") — מתוקן לפי הרשימה. תיאור חסר — מהרשימה.
 * נשמר במסד: ‎priority_project_lists:<חברה>:<פרויקט>‎.
 */
const D = require('../core').Db;
const Sheet = require('../core').Spreadsheet;
const Xlsx = require('../core').XlsxWrite;
const Lists = require('./priority-lists');

const PREFIX = 'priority_project_lists:';
const keyOf = (company, project) => `priority_project_lists:${company}:${project}`;

class ListError extends Error {}

const clean = (x) => String(x ?? '').replace(/\s+/g, ' ').trim();
const norm = (x) => clean(x).replace(/["'״׳]/g, '').toLowerCase();

/** הלשונית לפי השם: משאבים / תתי פרקים (גם "אזורים") */
const kindOfSheet = (name) => (/משאב/.test(name) ? 'resources' : /תת|פרק|אזור/.test(name) ? 'chapters' : null);

/**
 * שורות הלשונית ← ‎[{ code, des }]‎. עמודות לפי הכותרת ("קוד" / "תת פרק" / "משאב", ו"תיאור" / "שם"); אין כותרת —
 * A הקוד, B התיאור. שורה בלי קוד ובלי תיאור — מדלגים.
 */
function rowsOf(rows) {
  const isHead = (r) => r.some((c) => /^(קוד|תיאור|שם|תת פרק|משאב)/.test(clean(c)));
  const h = rows.findIndex(isHead);
  let ci = 0, di = 1;
  if (h >= 0) {
    const head = rows[h].map(clean);
    const code = head.findIndex((c) => /^קוד/.test(c));
    const des = head.findIndex((c) => /^(תיאור|שם)/.test(c));
    ci = code >= 0 ? code : head.findIndex((c) => /^(תת פרק|משאב)/.test(c));
    if (ci < 0) ci = 0;
    di = des >= 0 ? des : ci === 0 ? 1 : 0;
  }
  return rows.slice(h + 1).map((r) => ({ code: clean(r[ci]), des: clean(r[di]) })).filter((x) => x.code || x.des);
}

/** קוד מול הרשימה של החברה: כמו שהוא, עם 0 בהתחלה ("1" ← "01"), ואחרת לפי התיאור */
function resolve(x, known) {
  if (!known?.length) return x.code ? { code: x.code, des: x.des, unknown: false } : null;
  const hit = known.find((k) => k.code === x.code)
    ?? (/^\d$/.test(x.code) ? known.find((k) => k.code === `0${x.code}`) : null)
    ?? (!x.code && x.des ? known.find((k) => norm(k.des) === norm(x.des)) : null);
  if (hit) return { code: hit.code, des: x.des || hit.des, unknown: false };
  return x.code ? { code: x.code, des: x.des, unknown: true } : null;
}

/**
 * קריאת האקסל ← ‎{ chapters: [{ chapter, chapterDes }], resources: [{ topic, topicDes }], warnings }‎.
 * ‎coding‎ — תתי הפרקים והמשאבים של החברה (לבדיקה ולהשלמת תיאורים); ‎null‎ — בלי בדיקה.
 */
function parse(buffer, { coding = null } = {}) {
  let sheets;
  try { sheets = Sheet.parseXlsxSheets(buffer); } catch (err) { throw new ListError(`לא הצלחתי לקרוא את הקובץ: ${err.message}. צריך קובץ xlsx.`); }
  const by = { chapters: null, resources: null };
  for (const sh of sheets) { const k = kindOfSheet(sh.name); if (k && !by[k]) by[k] = sh; }
  if (!by.chapters && !by.resources) throw new ListError('באקסל צריכות להיות לשוניות "תתי פרקים" ו-"משאבים" (אפשר להוריד תבנית).');
  const knownCh = coding ? coding.map((c) => ({ code: c.chapter, des: c.chapterDes ?? '' })) : null;
  const knownRes = coding ? coding.flatMap((c) => (c.topics ?? []).map((t) => ({ code: t.topic, des: t.topicDes ?? '' }))) : null;
  const warnings = [];
  const take = (sh, known, label) => {
    const seen = new Set();
    const out = [];
    for (const x of rowsOf(sh?.rows ?? [])) {
      const r = resolve(x, known);
      if (!r) { warnings.push(`${label}: "${x.des}" — לא נמצא קוד, השורה לא נקלטה`); continue; }
      if (seen.has(r.code)) continue;
      seen.add(r.code);
      if (r.unknown) warnings.push(`${label}: ${r.code}${r.des ? ` ${r.des}` : ''} — לא נמצא בפריוריטי (נשמר)`);
      out.push(r);
    }
    return out;
  };
  const chapters = take(by.chapters, knownCh, 'תת פרק').map((x) => ({ chapter: x.code, chapterDes: x.des }));
  const resources = take(by.resources, knownRes, 'משאב').map((x) => ({ topic: x.code, topicDes: x.des }));
  return { chapters, resources, warnings };
}

/** הרשימות של הפרויקט ‎{ chapters, resources, file, at, by }‎ — ‎null‎ כשלא הועלה אקסל */
const get = (company, project) => (company && project ? D.getSetting(keyOf(company, project), null) : null);
/** תתי הפרקים מהאקסל — ‎[]‎ = אין רשימה (הכל מפריוריטי) */
const chaptersOf = (company, project) => get(company, project)?.chapters ?? [];
/** המשאבים מהאקסל — ‎[]‎ = אין רשימה (הכל מפריוריטי) */
const resourcesOf = (company, project) => get(company, project)?.resources ?? [];

/** העלאה: קורא, בודק מול פריוריטי ושומר. ‎{ chapters, resources, warnings, file, at, by }‎ */
async function upload(company, project, buffer, { file = '', by = '' } = {}) {
  if (!company || !project) throw new ListError('חסרים חברה ופרויקט');
  if (!buffer?.length) throw new ListError('הקובץ ריק');
  if (buffer.length > 5 * 1024 * 1024) throw new ListError('הקובץ גדול מדי (עד 5MB)');
  const coding = await Lists.coding(company).catch(() => null);
  const r = parse(buffer, { coding });
  const v = { chapters: r.chapters, resources: r.resources, file: clean(file).slice(0, 120), at: new Date().toISOString(), by };
  D.setSetting(keyOf(company, project), v);
  return { ...v, warnings: r.warnings };
}

/** מחיקת הרשימות — הפרויקט חוזר להכל מפריוריטי */
function clear(company, project) {
  D.run('DELETE FROM settings WHERE key = ?', keyOf(company, project));
  return { chapters: [], resources: [] };
}

/** לכל הפרויקטים שהועלה להם אקסל: ‎Map<"חברה:פרויקט", { chapters, resources, file, at, by }>‎ (מספרים, לא הרשימות) */
function summary() {
  const out = new Map();
  for (const r of D.all(`SELECT key FROM settings WHERE key LIKE '${PREFIX}%'`)) {
    const [company, ...rest] = r.key.slice(PREFIX.length).split(':');
    const project = rest.join(':');
    const v = get(company, project);
    if (v) out.set(`${company}:${project}`, { chapters: v.chapters?.length ?? 0, resources: v.resources?.length ?? 0, file: v.file ?? '', at: v.at ?? null, by: v.by ?? '' });
  }
  return out;
}

const HELP = [
  ['איך זה עובד'],
  ['האקסל הזה הוא מקור האמת היחיד לדרישת רכש בבוט בפרויקט הזה.'],
  ['לשונית "תתי פרקים" — האזורים בפרויקט. הבוט ישאל "לאיזה אזור?" רק מתוכם.'],
  ['לשונית "משאבים" — המשאבים שמותרים בפרויקט. במק"ט שיש לו כמה משאבים — הבוט יציע רק מהרשימה.'],
  ['לשונית ריקה — הכל מפריוריטי, כמו היום.'],
  ['מוחקים את השורות שלא רלוונטיות לפרויקט, שומרים, וגוררים את הקובץ לשורת הפרויקט במסך "פרויקטים ומנהלים".'],
  ['הקוד חייב להיות בדיוק כמו בפריוריטי (למשל 01, 02-60, A120). התיאור — לנוחות.']
];

/**
 * תבנית לפרויקט: מה שכבר הועלה; אחרת — האזורים שהבוט מציע היום, וכל המשאבים של החברה (מוחקים את מה שלא רלוונטי).
 */
async function template(company, project) {
  const cur = get(company, project);
  let chapters = cur?.chapters ?? null;
  let resources = cur?.resources ?? null;
  if (!chapters || !resources) {
    const coding = await Lists.coding(company).catch(() => null);
    if (!chapters) chapters = (await Lists.areas(company, project).catch(() => ({ list: [] }))).list ?? [];
    if (!resources) resources = (coding ?? []).flatMap((c) => c.topics ?? []);
  }
  const widths = [16, 44];
  return Xlsx.buildBook([
    { name: 'תתי פרקים', rows: [['קוד', 'תיאור'], ...chapters.map((c) => [c.chapter, c.chapterDes ?? ''])], widths },
    { name: 'משאבים', rows: [['קוד', 'תיאור'], ...resources.map((t) => [t.topic, t.topicDes ?? ''])], widths },
    { name: 'הסבר', rows: HELP, widths: [110] }
  ]);
}

module.exports = { parse, rowsOf, get, chaptersOf, resourcesOf, upload, clear, summary, template, ListError, PREFIX };
