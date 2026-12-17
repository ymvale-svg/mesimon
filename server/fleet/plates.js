'use strict';
/**
 * 🚗 מספרי רישוי. "12-345-67", "1234567" ו-"12 345 67" הם אותו רכב: שומרים ומשווים רק ספרות (7 או 8).
 * התוכנית: "תוכנית — יומן תחלופת רכבים ופיצול חשבוניות רכב (17.12.26).md".
 */

/** ספרות בלבד, 7 או 8. אחרת — ‎null‎ */
function normalize(plate) {
  const d = String(plate ?? '').replace(/\D/g, '');
  return d.length === 7 || d.length === 8 ? d : null;
}

/** תצוגה: 7 ספרות ← 12-345-67, 8 ספרות ← 123-45-678 */
function format(plate) {
  const d = normalize(plate);
  if (!d) return String(plate ?? '');
  return d.length === 7 ? `${d.slice(0, 2)}-${d.slice(2, 5)}-${d.slice(5)}` : `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`;
}

/** האם התא נראה כמו מספר רישוי (עם מקפים / רווחים, בלי אותיות) */
const looksLike = (v) => /^[\d\s-]+$/.test(String(v ?? '').trim()) && normalize(v) !== null;

module.exports = { normalize, format, looksLike };
