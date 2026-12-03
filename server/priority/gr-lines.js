'use strict';
/**
 * 📦 אינדקס שורות הקבלות לקבלת הסחורה — במסד, ורק קבלות חדשות נקראות (שלב 3 בתוכנית המאוחדת, 01.12.26).
 *
 * קבלת הסחורה מנחשת מק"ט ותת פרק לשורה לפי שורות דומות מקבלות קודמות (‎goods-receipt.js‎, ‎indexOf‎ / ‎similarLines‎), ואת
 * הקידוד ה"כללי" (פריט 000) — לפי הנפוץ בקבלות האחרונות. עד היום: 300 הקבלות האחרונות עם השורות, לכל חברה, כל 12 שעות ברקע
 * (24/7), ועוד קריאה נפרדת של 300 קבלות לקידוד הכללי — בזיכרון בלבד, כך שכל הפעלה מחדש של השרת קראה הכול שוב. בנובמבר: קבלות
 * סחורה 220K ושורותיהן 325K. הדוח המקביל בפריוריטי ("קבלת סחורה מספקים", ‎TRANSPARTSUP‎) בלי תת פרק ומשאב — לכן מה-API, אבל:
 *   • נשמר במסד (‎gr_lines:<חברה>‎): ‎{ at, last, docs: [{ DOC, DOCNO, lines }] }‎ — עד ‎KEEP‎ קבלות, החדשות קודם.
 *   • ריענון (לכל היותר כל ‎TTL‎) — **רק קבלות עם ‎DOC‎ אחרי האחרונה שנשמרה**; בפעם הראשונה — ה-‎KEEP‎ האחרונות.
 *   • הקידוד הכללי — מאותן שורות, בלי קריאה נוספת.
 *   • לכל קבלה גם הפרויקט (‎PROJDOCNO‎, 03.12.26) — מאיזה תת פרק עובד הפרויקט (‎projectChapters‎): אזורים, "200 בדק",
 *     "150 מטה". אינדקס ישן בלי הפרויקט (‎proj‎ חסר) — נקרא פעם אחת מחדש.
 * תקלה — הקריאה הישנה (‎Priority.recentLines‎ / ‎generalCoding‎), כדי שקבלת הסחורה לא תיפגע.
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;

const KEEP = 300;
const TTL = 12 * 60 * 60 * 1000;
const key = (company) => `gr_lines:${company}`;

const load = (company) => D.getSetting(key(company), null);

/** האינדקס של החברה — מהמסד, ומרוענן (קבלות חדשות בלבד) אם ישן מ-‎TTL‎. ‎force‎ — לרענן עכשיו */
async function docsOf(company, { force = false, now = Date.now() } = {}) {
  const saved = load(company);
  // אינדקס מלפני שנשמר בו הפרויקט — נקרא פעם אחת מחדש
  const cur = saved?.proj ? saved : null;
  if (cur && !force && now - Date.parse(cur.at) < TTL) return cur.docs;
  const fresh = await Priority.receiptLines(company, cur ? { afterDoc: cur.last } : { top: KEEP });
  const docs = [...fresh, ...(cur?.docs ?? [])].sort((a, b) => b.DOC - a.DOC).slice(0, KEEP);
  const last = Math.max(cur?.last ?? 0, ...fresh.map((d) => d.DOC));
  D.setSetting(key(company), { at: new Date(now).toISOString(), last, docs, proj: true });
  return docs;
}

/** השורות עם מק"ט (בלי 000) — במקום ‎Priority.recentLines‎ */
async function recent(company) {
  try {
    return (await docsOf(company)).flatMap((d) => d.lines).filter((l) => l.PARTNAME && l.PARTNAME !== '000' && l.PDES);
  } catch (err) {
    console.error(`[משימון] אינדקס שורות (${company}) — הקריאה הישנה:`, err.message);
    return Priority.recentLines(company);
  }
}

/** הקידוד הכללי — תת הפרק והמשאב הנפוצים בשורות 000 של הקבלות האחרונות; אין — ‎Priority.generalCoding‎ (וגם בתקלה) */
async function generalCoding(company) {
  try {
    const count = new Map();
    for (const l of (await docsOf(company)).flatMap((d) => d.lines)) {
      if (l.PARTNAME !== '000' || !l.BUD_SUBCHAPTERNAME || !l.BUD_SUBTOPICNAME) continue;
      const k = `${l.BUD_SUBCHAPTERNAME}|${l.BUD_SUBTOPICNAME}`;
      const e = count.get(k) ?? { n: 0, l };
      e.n += 1;
      count.set(k, e);
    }
    const best = [...count.values()].sort((a, b) => b.n - a.n)[0]?.l;
    if (best) return { chapter: best.BUD_SUBCHAPTERNAME, chapterDes: best.BUD_SUBCHAPTERDES ?? '', topic: best.BUD_SUBTOPICNAME, topicDes: best.BUD_SUBTOPICDES ?? '' };
  } catch (err) {
    console.error(`[משימון] קידוד כללי (${company}) — הקריאה הישנה:`, err.message);
  }
  return Priority.generalCoding(company);
}

/**
 * 📍 תתי הפרקים שבשורות הקבלות של הפרויקט, הנפוץ קודם: ‎[{ chapter, chapterDes, n }]‎. ריק — אין קבלות לפרויקט באינדקס.
 * תקלה — ריק (ואז הבוט מתנהג כמו בפרויקט חדש).
 */
async function projectChapters(company, project) {
  if (!project) return [];
  try {
    const count = new Map();
    for (const l of (await docsOf(company)).filter((d) => d.PROJDOCNO === project).flatMap((d) => d.lines)) {
      const ch = String(l.BUD_SUBCHAPTERNAME ?? '').trim();
      if (!ch) continue;
      const e = count.get(ch) ?? { chapter: ch, chapterDes: l.BUD_SUBCHAPTERDES ?? '', n: 0 };
      e.n += 1;
      count.set(ch, e);
    }
    return [...count.values()].sort((a, b) => b.n - a.n);
  } catch (err) {
    console.error(`[משימון] תתי הפרקים של הפרויקט (${company} ${project}):`, err.message);
    return [];
  }
}

/** ישן — צריך ריענון (לרענון ברקע, ‎goods-receipt.js‎ ‎warmIndex‎) */
const stale = (company, now = Date.now()) => { const c = load(company); return !c || now - Date.parse(c.at) >= TTL; };

module.exports = { docsOf, recent, generalCoding, projectChapters, stale, KEEP, TTL };
