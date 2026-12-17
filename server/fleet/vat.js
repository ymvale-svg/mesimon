'use strict';
/**
 * מע"מ לפי תאריך החיוב — לא הגדרה: השיעור נקבע בחוק, וחשבונית יכולה לחצות שינוי שיעור.
 * 66% מע"מ מוכר לא מחושב כאן — פריוריטי מחשבת לפי החשבון.
 */
const RATES = [
  { from: '2025-01-01', rate: 0.18 },
  { from: '2015-10-01', rate: 0.17 }
];

/** השיעור ביום ‎date‎ (YYYY-MM-DD). בלי תאריך — השיעור של היום */
function rateOn(date) {
  const d = /^\d{4}-\d{2}-\d{2}/.test(String(date ?? '')) ? String(date).slice(0, 10) : new Date().toISOString().slice(0, 10);
  return (RATES.find((r) => d >= r.from) ?? RATES[RATES.length - 1]).rate;
}

const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

/** סכום כולל מע"מ ← לפני מע"מ, לפי התאריך */
const netOf = (gross, date) => round2(Number(gross) / (1 + rateOn(date)));

module.exports = { rateOn, netOf, round2, RATES };
