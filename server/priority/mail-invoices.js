'use strict';
/**
 * 📎 חשבוניות מהמייל לפי הח.פ. — להצעה בחלון של "חשבונית ספק" (הוחלט 01.12.26; "אפיון — מעקב אישורים ותשלומים.md" סעיף 9).
 *
 * חשבונית שמגיעה במייל נקראת בסריקת המייל (‎mail-actions.js‎ — ח.פ., מספר, סכום, תאריך, תעודות משלוח / הזמנות שהיא מפנה אליהן;
 * באותו ניתוח, בלי קריאה נוספת ל-AI). כאן — לשורה שנלחצה: מספר הספק ← ח.פ. (‎supplier-index.js‎) ← החשבוניות מהמייל של אותו
 * ח.פ. מ-180 הימים האחרונים, **הטובה ביותר ראשונה**, ולכל אחת — **אילו קבלות היא מכסה** (חשבונית אחת על כמה קבלות):
 *   • קבלה שהאסמכתא שלה מופיעה בחשבונית (תעודות משלוח / הזמנות), או שמספר החשבונית הוא האסמכתא — בתוכה;
 *   • אחרת — אם הסכום שווה לסכום הקבלה שנלחצה, או לסכום כל הקבלות הפתוחות של הספק (עד ₪1) — אלה.
 * **ההצעות מופיעות רק בחלון, אחרי לחיצה על "חשבונית ספק"** (הוחלט 02.12.26) — לא בשורה. בלי שום פנייה לפריוריטי.
 */
const D = require('../core').Db;
const MailActions = require('../mail').MailActions;
const SupplierIndex = require('./supplier-index');

const DAYS = 180;
const key = (v) => String(v ?? '').replace(/[\s\-/.]/g, '').toUpperCase();
const parse = (t, f) => { try { return JSON.parse(t); } catch { return f; } };
const near = (a, b) => Number(a) > 0 && Math.abs(Number(a) - Number(b)) <= 1;

/**
 * אילו מהקבלות החשבונית מכסה, וכמה בטוח: ‎{ refs, score }‎ — 3 לפי האסמכתא, 2 לפי הסכום, 0 — רק אותו ספק.
 * ‎rows‎ — הקבלות הפתוחות של הספק (‎{ ref, booknum, amount }‎); ‎first‎ — זו שנלחצה.
 */
function coverOf(m, rows, first) {
  const refs = new Set(parse(m.refs, []).map(key));
  const num = key(m.doc_number);
  const byRef = rows.filter((r) => key(r.booknum) && (refs.has(key(r.booknum)) || key(r.booknum) === num));
  if (byRef.length) return { refs: byRef.map((r) => r.ref), score: 3 };
  if (first && near(m.total, first.amount)) return { refs: [first.ref], score: 2 };
  const sum = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
  if (rows.length > 1 && near(m.total, sum)) return { refs: rows.map((r) => r.ref), score: 2 };
  return { refs: first ? [first.ref] : [], score: 0 };
}

/**
 * ההצעות לחלון: החשבוניות מהמייל של הספק (לפי הח.פ.), הטובה ראשונה. ‎company‎, ‎supname‎ — הספק של השורה; ‎rows‎ — הקבלות הפתוחות שלו;
 * ‎first‎ — זו שנלחצה. ‎[{ id, number, total, date, filename, refs, strength }]‎ — ‎strength‎: ‎strong‎ (אסמכתא / סכום) או ‎maybe‎.
 */
function candidates(company, supname, rows, first, now = D.nowIso()) {
  const vat = SupplierIndex.vatOf(company, supname);
  if (!vat) return [];
  const since = new Date(Date.parse(now) - DAYS * 86400000).toISOString();
  const mine = new Set(rows.map((r) => r.ref));
  return D.all(`SELECT id, vat, doc_number, total, net, allocation, doc_date, refs, filename, linked_ref, created_at FROM mail_goods_docs
    WHERE kind = 'invoice' AND vat <> '' AND created_at >= ? ORDER BY created_at DESC`, since)
    .filter((m) => SupplierIndex.normVat(m.vat) === vat && (!m.linked_ref || mine.has(m.linked_ref)))
    .map((m) => ({ m, c: coverOf(m, rows, first) }))
    .sort((a, b) => b.c.score - a.c.score || String(b.m.created_at).localeCompare(String(a.m.created_at)))
    .map(({ m, c }) => ({ id: m.id, number: m.doc_number, total: m.total, net: m.net, allocation: m.allocation, date: m.doc_date, filename: m.filename, refs: c.refs, strength: c.score >= 2 ? 'strong' : 'maybe' }));
}

/** חשבונית מהמייל לשורה: קיימת, חשבונית, ואותו ח.פ. כמו הספק. ‎null‎ — לא מתאימה */
function forRow(id, company, supname, refs = []) {
  const m = D.get("SELECT id, vat, doc_number, total, net, doc_date, filename, mime, linked_ref, allocation FROM mail_goods_docs WHERE id = ? AND kind = 'invoice'", Number(id));
  if (!m) return null;
  const vat = SupplierIndex.vatOf(company, supname);
  if (!vat || SupplierIndex.normVat(m.vat) !== vat) return null;
  if (m.linked_ref && !refs.includes(m.linked_ref)) return null;
  return m;
}

/** נוצרה ממנה חשבונית — לא תוצע לשורה אחרת */
const link = (id, ref) => D.run('UPDATE mail_goods_docs SET linked_ref = ? WHERE id = ?', ref, Number(id));

/** הקובץ, מ-Gmail — לצפייה מהחלון ולנספח בחשבונית */
async function file(id) {
  const m = D.get("SELECT * FROM mail_goods_docs WHERE id = ? AND kind = 'invoice'", Number(id));
  if (!m) return null;
  return MailActions.goodsFile(m);
}

module.exports = { candidates, coverOf, forRow, link, file, DAYS };
