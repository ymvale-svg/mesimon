'use strict';
/**
 * 📎 חשבונית מהמייל ← שורה בלוח התשלומים, לפי הח.פ. (הוחלט 01.12.26; "אפיון — מעקב אישורים ותשלומים.md" סעיף 9).
 *
 * חשבונית שמגיעה במייל נקראת בסריקת המייל (‎mail-actions.js‎ — ח.פ., מספר, סכום, תאריך, תעודות משלוח / הזמנות שהיא מפנה אליהן;
 * באותו ניתוח, בלי קריאה נוספת ל-AI). כאן — לכל קבלת סחורה / חשבון חלקי שממתינים בלוח: מספר הספק ← ח.פ. (‎supplier-index.js‎)
 * ← החשבוניות מהמייל של אותו ח.פ. ← הטובה ביותר:
 *   • **ודאי** (‎strong‎) — החשבונית מפנה לאסמכתא של הקבלה, או שמספר החשבונית הוא האסמכתא, או שהסכום זהה (עד ₪1);
 *   • **סביר** (‎likely‎) — לספק יש חשבונית אחת בלבד במייל ושורה אחת בלבד בלוח.
 * חשבונית אחת — לשורה אחת (הטובה ביותר). בלי שום פנייה לפריוריטי — הכל מהשמור.
 * בשורה מופיע "📎 חשבונית 5541" (קישור לקובץ), ו"חשבונית ספק" לוקח ממנה את מספר החשבונית — בלי חלון.
 */
const D = require('../core').Db;
const MailActions = require('../mail').MailActions;
const SupplierIndex = require('./supplier-index');

const DAYS = 180;
const TYPES = new Set(['receipt', 'partial']);
const key = (v) => String(v ?? '').replace(/[\s\-/.]/g, '').toUpperCase();
const parse = (t, f) => { try { return JSON.parse(t); } catch { return f; } };

/** החשבוניות מהמייל של ח.פ. אחד, שעוד לא שויכו (או ששויכו לשורה הזו) */
function mailsOf(vat, now) {
  const since = new Date(Date.parse(now) - DAYS * 86400000).toISOString();
  return D.all(`SELECT id, vat, doc_number, total, doc_date, refs, filename, linked_ref, created_at FROM mail_goods_docs
    WHERE kind = 'invoice' AND vat <> '' AND created_at >= ? ORDER BY created_at DESC`, since)
    .filter((m) => SupplierIndex.normVat(m.vat) === vat);
}

/** כמה החשבונית מתאימה לשורה: 3 — מפנה לאסמכתא / המספר הוא האסמכתא; 2 — אותו סכום; 0 — רק אותו ספק */
function scoreOf(m, it) {
  const bk = key(it.booknum);
  if (bk && (key(m.doc_number) === bk || parse(m.refs, []).some((r) => key(r) === bk))) return 3;
  if (Number(m.total) > 0 && Math.abs(Number(m.total) - Number(it.amount)) <= 1) return 2;
  return 0;
}

/**
 * השיוך לשורות. ‎items‎ — שורות הלוח (‎{ ref, company, type, supplier: { code }, booknum, amount }‎).
 * ‎{ [ref]: { id, number, total, date, strength } }‎
 */
function match(items, now = D.nowIso()) {
  const open = items.filter((it) => TYPES.has(it.type) && it.supplier?.code);
  const byVat = new Map();
  for (const it of open) {
    const vat = SupplierIndex.vatOf(it.company, it.supplier.code);
    if (!vat) continue;
    if (!byVat.has(vat)) byVat.set(vat, []);
    byVat.get(vat).push(it);
  }
  const out = {};
  for (const [vat, rows] of byVat) {
    const mails = mailsOf(vat, now).filter((m) => !m.linked_ref || rows.some((r) => r.ref === m.linked_ref));
    if (!mails.length) continue;
    // שויכה כבר (נוצרה ממנה חשבונית) — נשארת עם השורה שלה
    const pairs = [];
    for (const m of mails) for (const it of rows) {
      const s = m.linked_ref ? (m.linked_ref === it.ref ? 9 : -1) : scoreOf(m, it);
      if (s >= 0) pairs.push({ m, it, s });
    }
    pairs.sort((a, b) => b.s - a.s || String(b.m.created_at).localeCompare(String(a.m.created_at)));
    const usedM = new Set();
    const usedR = new Set();
    for (const { m, it, s } of pairs) {
      if (usedM.has(m.id) || usedR.has(it.ref)) continue;
      const lone = mails.length === 1 && rows.length === 1;
      if (s < 2 && !lone) continue;
      usedM.add(m.id); usedR.add(it.ref);
      out[it.ref] = { id: m.id, number: m.doc_number, total: m.total, date: m.doc_date, strength: s >= 2 ? 'strong' : 'likely' };
    }
  }
  return out;
}

/** חשבונית מהמייל לשורה: קיימת, חשבונית, ואותו ח.פ. כמו הספק של השורה. ‎null‎ — לא מתאימה */
function forRow(id, it) {
  const m = D.get("SELECT id, vat, doc_number, total, filename, linked_ref FROM mail_goods_docs WHERE id = ? AND kind = 'invoice'", Number(id));
  if (!m) return null;
  const vat = SupplierIndex.vatOf(it.company, it.supplier?.code);
  if (!vat || SupplierIndex.normVat(m.vat) !== vat) return null;
  if (m.linked_ref && m.linked_ref !== it.ref) return null;
  return m;
}

/** נוצרה ממנה חשבונית — לא תוצע לשורה אחרת */
const link = (id, ref) => D.run('UPDATE mail_goods_docs SET linked_ref = ? WHERE id = ?', ref, Number(id));

/** הקובץ, מ-Gmail — לצפייה מהלוח */
async function file(id) {
  const m = D.get("SELECT * FROM mail_goods_docs WHERE id = ? AND kind = 'invoice'", Number(id));
  if (!m) return null;
  return MailActions.goodsFile(m);
}

module.exports = { match, forRow, link, file, scoreOf, DAYS };
