'use strict';
/**
 * 👥 עובד לפי שם, כמו שנאמר בקול (17.12.26, ישראל: "ביקשתי ממנה להתקשר לאלכס אופמן… והיא לא הבינה אותי").
 *
 * התמלול כותב שמות פרטיים איך שהוא שומע: "אופמן" / "הופמן" / "עופמן" / "אופמאן". לכן ההשוואה היא על "שלד" של המילה —
 * בלי אותיות שהן כמעט תנועה (א ה ע ו י), אותיות סופיות כרגילות, וצמדים שנשמעים אותו דבר (כ ח ק · ת ט · ס ש · ב ו·ו),
 * ועוד אות אחת שונה מותרת (מרחק עריכה 1) כשהשלד 3 אותיות ומעלה. רק עובדים פעילים, לא ספקים (‎orgUsers‎).
 */
const { orgUsers } = require('./wa-base');

const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
const SOUNDS = { 'ח': 'כ', 'ק': 'כ', 'ט': 'ת', 'ש': 'ס', 'שׂ': 'ס' };
/** מילים שאינן חלק מהשם ("תתקשרי לאלכס אופמן עכשיו בבקשה") */
const FILLER = new Set(['עכשיו', 'בבקשה', 'מיד', 'דחוף', 'שלנו', 'מהמשרד', 'מהעבודה', 'העובד', 'העובדת', 'את', 'אל', 'עם', 'של']);

/** השלד של מילה בעברית (או אותיות לטיניות קטנות) */
function skeleton(word) {
  let w = String(word ?? '').normalize('NFKC').replace(/[\u0591-\u05C7'"׳״`-]/g, '').toLowerCase();
  w = w.replace(/[ךםןףץ]/g, (c) => FINALS[c]);
  w = w.replace(/[חקטש]/g, (c) => SOUNDS[c]);
  w = w.replace(/[אהעוי]/g, '');
  w = w.replace(/[aeiouyh]/g, '');
  return w;
}

function lev(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m || !n) return m + n;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

const words = (s) => String(s ?? '').replace(/[^\p{L}\p{N}\s'"׳״-]/gu, ' ').split(/\s+/).filter(Boolean);

/**
 * כמה מילה מהבקשה מתאימה למילה מהשם: 3 — בדיוק; 2 — אותו שלד (באורך 2 לפחות: "תייב" = "טייב", "רן" = "רון");
 * 1 — שלד עם אות אחת שונה (באורך 3 לפחות); 0 — לא. שמות קצרים ("שי", "יוסי", "אסי") — השלד שלהם אות אחת, אז רק בדיוק
 * (ביקורת 17.12.26: "שי" חייג ליוסי).
 */
function wordScore(q, name) {
  if (q === name) return 3;
  const a = skeleton(q), b = skeleton(name);
  if (!a || !b) return 0;
  if (a === b && a.length >= 2) return 2;
  return Math.min(a.length, b.length) >= 3 && lev(a, b) <= 1 ? 1 : 0;
}

/**
 * העובדים שמתאימים לשם — הכי מתאימים קודם. כל מילה בבקשה צריכה להתאים למילה אחרת בשם ("אלכס" — כל מי ששמו אלכס;
 * "אלכס אופמן" — רק אלכס אופמן). ‎exclude‎ — מי שביקש. ‎[{ id, full_name, phone, department, score }]‎
 */
function find(name, { exclude = null, users = null } = {}) {
  const q = words(name).filter((w) => !FILLER.has(w));
  if (!q.length) return [];
  const list = (users ?? orgUsers()).filter((u) => u.id !== exclude);
  const scored = [];
  for (const u of list) {
    const parts = words(u.full_name);
    if (!parts.length) continue;
    const used = new Set();
    let score = 0;
    let weakest = 3;
    let all = true;
    for (const w of q) {
      let best = 0, at = -1;
      parts.forEach((p, i) => { if (used.has(i)) return; const s = wordScore(w, p); if (s > best) { best = s; at = i; } });
      if (!best) { all = false; break; }
      used.add(at);
      score += best;
      weakest = Math.min(weakest, best);
    }
    if (all) scored.push({ ...u, score, sure: weakest >= 2 });
  }
  scored.sort((a, b) => b.score - a.score || String(a.full_name).localeCompare(String(b.full_name), 'he'));
  // רק הדרגה הגבוהה: "אלכס אופמן" לא מחזיר גם את "אלכס הופמן" כשיש אופמן מדויק. ‎sure‎ — כל מילה בדיוק או באותו
  // שלד ("הופמן" = "אופמן"); אות שונה באחת המילים — מאשרים לפני שמחייגים
  const top = scored[0]?.score;
  return scored.filter((u) => u.score === top);
}

/** כמו ‎find‎, בכמה ניסוחים של אותו שם (התמלול המדויק, והניסוח של המודל) — הראשון שמצא */
function findAny(names, opts = {}) {
  for (const n of names) {
    const r = find(n, opts);
    if (r.length) return r;
  }
  return [];
}

module.exports = { find, findAny, skeleton, lev };
