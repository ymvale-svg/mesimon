'use strict';
/**
 * 📄 חשבונית שנגררה לחלון "חשבונית ספק" (ישיבה 02.12.26; "אפיון — מעקב אישורים ותשלומים.md" סעיף 11).
 *
 * שלוש דרכים להביא את החשבונית: מהמייל של הספק (לפי ח.פ. — ‎mail-invoices.js‎), **סריקה שנגררת לחלון** (כאן), או הקלדה.
 * מהסריקה ה-AI קורא: ח.פ. הספק, מספר החשבונית, **מספר ההקצאה**, סכום ותאריך — ומציג אותם בחלון לפני הפתיחה (בקרה: "אני לא
 * מוכנה לקלוט חשבונית לפני שראיתי בעיניים"). לפני הפתיחה:
 *   • **כפילות** — חשבונית ספק קיימת בפריוריטי לאותו ספק עם אותו מספר (קריאה אחת), או חשבונית מהמייל שכבר שויכה.
 *   • **ספק אחר** — הח.פ. בסריקה לא של הספק של השורה: אזהרה.
 * הקובץ נשמר בזיכרון שעה (‎token‎), ובפתיחה נכנס לנספחים של החשבונית.
 */
const crypto = require('crypto');
const Claude = require('../integrations').Claude;
const Priority = require('../integrations').Priority;
const SupplierIndex = require('./supplier-index');

const TTL_MS = 60 * 60 * 1000;
const MAX_BYTES = 15 * 1024 * 1024;
const files = new Map();   // token → { buf, mime, name, company, supname, at, by }

const SCHEMA = {
  type: 'object',
  properties: {
    is_invoice: { type: 'boolean', description: 'האם זו חשבונית מס / חשבונית מס-קבלה של ספק (לא הצעת מחיר, לא תעודת משלוח, לא קבלה בלבד)' },
    supplier_vat: { type: 'string', description: 'ח.פ. / עוסק מורשה של הספק שהוציא את החשבונית — ספרות בלבד. לא מופיע — ריק' },
    doc_number: { type: 'string', description: 'מספר החשבונית כפי שמודפס. לא ידוע — ריק' },
    allocation: { type: 'string', description: 'מספר הקצאה של רשות המסים ("מספר הקצאה", "מס\' הקצאה") — ספרות בלבד. לא מופיע — ריק' },
    total: { type: 'number', description: 'הסכום לתשלום כולל מע"מ. לא ידוע — 0' },
    doc_date: { type: 'string', description: 'תאריך החשבונית, YYYY-MM-DD. לא ידוע — ריק' }
  },
  required: ['is_invoice', 'supplier_vat', 'doc_number', 'allocation', 'total', 'doc_date'],
  additionalProperties: false
};
const SYSTEM = 'אתה קורא חשבוניות ספק ישראליות עבור הנהלת החשבונות. קרא בדיוק את מה שמודפס, בלי לנחש. מספר ההקצאה מופיע בחשבוניות מעל סכום מסוים, בדרך כלל ליד "מספר הקצאה".';

class ScanError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

function prune(now = Date.now()) {
  for (const [k, f] of files) if (now - f.at > TTL_MS) files.delete(k);
}

const blockOf = (buf, mime) => (/pdf/i.test(mime)
  ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buf.toString('base64') } }
  : { type: 'image', source: { type: 'base64', media_type: /png/i.test(mime) ? 'image/png' : /webp/i.test(mime) ? 'image/webp' : 'image/jpeg', data: buf.toString('base64') } });

const digits = (v) => String(v ?? '').replace(/\D/g, '');

/**
 * קורא את הקובץ שנגרר לשורה ‎row‎ (‎{ company, it: { supplier } }‎). ‎{ token, number, allocation, total, date, isInvoice, vatOk,
 * duplicates: [{ ivnum, status, link }] }‎. זורק ‎ScanError‎.
 */
async function scan(row, { name, mime, data }, by = 0) {
  const buf = Buffer.from(String(data ?? ''), 'base64');
  if (!buf.length) throw new ScanError('הקובץ ריק');
  if (buf.length > MAX_BYTES) throw new ScanError('הקובץ גדול מדי (עד 15MB)', 413);
  const type = String(mime ?? '');
  if (!/pdf|image\/(png|jpe?g|webp)/i.test(type)) throw new ScanError('רק PDF או תמונה (JPG / PNG)');
  if (!Claude.isEnabled()) throw new ScanError('קריאת החשבונית אינה זמינה (ה-AI לא מוגדר) — להקליד את המספר', 503);
  let r;
  try {
    r = await Claude.json({ feature: 'priority.invoice_scan', userId: by, system: SYSTEM, content: [blockOf(buf, type), { type: 'text', text: 'קרא את פרטי החשבונית.' }], schema: SCHEMA, effort: 'low', live: true });
  } catch (err) {
    console.error('[משימון] קריאת חשבונית ספק:', err.message);
    throw new ScanError('לא הצלחתי לקרוא את החשבונית — להקליד את המספר', 502);
  }
  const supname = row.it.supplier.code;
  // הספק באינדקס (מהדוח היומי); חדש שעוד לא שולם השנה — שורה אחת מה-API
  const vat = await SupplierIndex.ensure(row.company, supname);
  const scanned = digits(r.supplier_vat);
  const number = String(r.doc_number ?? '').trim().slice(0, 20);
  let duplicates = [];
  if (number) {
    try {
      duplicates = (await Priority.supplierInvoicesByBooknum(row.company, supname, number))
        .map((x) => ({ ivnum: x.IVNUM, status: x.STATDES ?? '', link: Priority.docLink(row.company, 'PINVOICES', x.IVNUM) }));
    } catch (err) { console.error('[משימון] בדיקת כפילות חשבונית:', err.message); }
  }
  prune();
  const token = crypto.randomBytes(12).toString('hex');
  files.set(token, { buf, mime: type, name: String(name ?? 'invoice').slice(0, 120), company: row.company, supname, at: Date.now(), by });
  return {
    token, isInvoice: Boolean(r.is_invoice), number, allocation: digits(r.allocation).slice(0, 20),
    total: Number(r.total) > 0 ? Math.round(Number(r.total) * 100) / 100 : 0,
    date: /^\d{4}-\d{2}-\d{2}$/.test(String(r.doc_date ?? '')) ? r.doc_date : '',
    // ‎null‎ — לא ידוע (אין ח.פ. לספק באינדקס, או לא מופיע בסריקה)
    vatOk: vat && scanned ? SupplierIndex.normVat(scanned) === vat : null,
    duplicates
  };
}

/** הקובץ שנסרק — רק לאותה חברה ולאותו ספק. ‎null‎ — לא קיים / פג */
function fileOf(token, company, supname) {
  prune();
  const f = files.get(String(token ?? ''));
  return f && f.company === company && f.supname === supname ? f : null;
}

const _reset = () => files.clear();

module.exports = { scan, fileOf, ScanError, SCHEMA, _reset };
