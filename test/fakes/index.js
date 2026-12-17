'use strict';
/**
 * זיופים לשירותים החיצוניים — לבדיקות של זרימה שלמה (תחום אחד מול "העולם").
 * כל זיוף מוחלף דרך ‎t.mock.method‎ על אובייקט המודול שב-‎server/integrations/‎, ולכן מוחזר אוטומטית בסוף הבדיקה.
 *
 *   const wa = Fakes.whatsapp(t);            // כל מה שהבוט "שלח": wa.texts(), wa.buttons(), wa.last()
 *   Fakes.claude(t, (opts) => ({ … }));      // תשובת ה-AI לכל קריאה (‎json‎ / ‎withTools‎)
 *   const pr = Fakes.priority(t, { getOrder: async () => ({ … }) });  // קריאות; כל כתיבה נרשמת ב-pr.writes
 */
require('../setup'); // ההגנות (רשת חסומה, מסד זמני) גם לקובץ שרץ לבד — ראו test/helpers/db.js
const WhatsApp = require('../../server/integrations/whatsapp');
const Claude = require('../../server/integrations/claude');
const Priority = require('../../server/integrations/priority');

let waSeq = 0;
/** וואטסאפ: כל ‎call‎ נרשם ומחזיר הצלחה (עם מזהה הודעה ייחודי — ‎id‎). ‎opts.fail‎ — שיטות שייכשלו (למשל כפתורים) */
function whatsapp(t, { fail = [] } = {}) {
  const calls = [];
  t.mock.method(WhatsApp, 'call', async (channel, method, opts = {}) => {
    const id = `fake-${++waSeq}`;
    calls.push({ method, body: opts.body ?? null, id });
    if (fail.includes(method)) throw new Error(`${method} נכשל (זיוף)`);
    return { idMessage: id };
  });
  t.mock.method(WhatsApp, 'sendFile', async (...args) => { calls.push({ method: 'sendFile', body: args }); return { idMessage: 'fake-file' }; });
  const out = () => calls.filter((c) => c.method !== 'sendReaction');
  return {
    calls,
    /** הודעות טקסט וכפתורים — הטקסט בלבד */
    texts: () => out().map((c) => c.body?.message ?? c.body?.body ?? '').filter(Boolean),
    /** הכיתובים של הכפתורים בהודעה האחרונה שהיו בה כפתורים */
    buttons: () => (out().filter((c) => c.method === 'sendInteractiveButtonsReply').at(-1)?.body.buttons ?? []).map((b) => b.buttonText),
    reactions: () => calls.filter((c) => c.method === 'sendReaction').map((c) => c.body?.reaction),
    last: () => out().at(-1),
    clear: () => { calls.length = 0; }
  };
}

/** Claude: מופעל, וכל קריאה עוברת ב-‎responder(opts, kind)‎. ‎calls‎ — מה נשאל */
function claude(t, responder = () => ({})) {
  const calls = [];
  t.mock.method(Claude, 'isEnabled', () => true);
  t.mock.method(Claude, 'json', async (opts) => { calls.push({ kind: 'json', opts }); return responder(opts, 'json'); });
  t.mock.method(Claude, 'withTools', async (opts) => { calls.push({ kind: 'tools', opts }); return responder(opts, 'tools'); });
  return { calls };
}

/** פונקציות של פריוריטי שכותבות. בזיוף הן נרשמות ולא מגיעות לשום מקום */
const WRITES = ['createReceipt', 'addOrderLine', 'addFreeLine', 'setLineQty', 'setLineDes', 'setHeader', 'attach', 'deleteAttachment',
  'setDialog', 'finalizeReceipt', 'cancelReceipt', 'deleteLines', 'createDemand', 'addDemandLine', 'setDemand', 'submitDemand',
  'cancelDemand', 'setDemandDialog', 'attachDemand', 'appendDemandDialog', 'setDemandLine', 'deleteDemandLine', 'reopenDemand',
  'addPriceListItem', 'deletePriceListItem', 'openPriceList', 'addSupplierPart', 'deleteSupplierPart', 'createSupplierInvoice', 'pullToInvoice', 'addInvoiceLine', 'attachToInvoice', 'attachFile', 'setInvoiceAccount', 'createPayment', 'setPaymentDate', 'setPlannedPayDate', 'setInvoiceAllocation', 'linkInvoicePayment', 'setSupplierEmail'];

/**
 * פריוריטי: ‎reads‎ — מימושים לקריאות; ‎writes‎ — מימושים לכתיבות (ברירת מחדל: נרשם ומחזיר ‎{}‎).
 * כל פונקציה אחרת שנקראת ולא זויפה — זורקת, כדי שבדיקה לא תסתמך בטעות על התנהגות אמיתית.
 */
/** לא פונות לרשת — נשארות אמיתיות (סינכרוניות) */
const LOCAL = new Set(['isEnabled', 'inCall', 'withWriteLimit']);
function priority(t, reads = {}, { writes = {}, enabled = true } = {}) {
  const log = [];
  // הרשימות השמורות מפריוריטי (‎priority-lists.js‎) — כל בדיקה מתחילה בלעדיהן, ורואה את הזיוף שלה
  require('../../server/priority/priority-lists')._reset();
  // אינדקס שורות הקבלות (‎gr-lines.js‎) — גם הוא נשמר במסד; כל בדיקה מתחילה בלעדיו
  require('../../server/core').Db.run("DELETE FROM settings WHERE key LIKE 'gr_lines:%'");
  t.mock.method(Priority, 'isEnabled', () => enabled);
  for (const name of Object.keys(Priority)) {
    if (typeof Priority[name] !== 'function' || LOCAL.has(name) || /^[A-Z]/.test(name)) continue;
    if (reads[name]) t.mock.method(Priority, name, async (...a) => reads[name](...a));
    else if (WRITES.includes(name)) {
      t.mock.method(Priority, name, async (...a) => { log.push({ name, args: a }); return writes[name] ? writes[name](...a) : {}; });
    } else if (['allowed', 'companyOf', 'isTest', 'resolveCompany', 'companiesByName', 'payTerm', 'payLabel', 'payFromText', 'dueDate',
      'nextSigner', 'rankParts', 'priceListNames', 'isNoApproversError', 'isCodingError', 'isLimitError', 'matchProjects', 'parseApprovalScreens', 'isBlockedScreen', 'docLink', 'tenantOf', 'chapterFormOf', 'setChapterForm'].includes(name)) {
      continue; // עזרים טהורים — האמיתיים
    } else {
      t.mock.method(Priority, name, async () => { throw new Error(`פריוריטי.${name} לא זויף בבדיקה`); });
    }
  }
  return { writes: log, wrote: (name) => log.filter((w) => w.name === name) };
}

/**
 * 🆕 ‎Priority.newParts‎ מקטלוג מזויף: ‎catalog()‎ — הפריטים בקטלוג עכשיו (כרטיסי ‎LOGPART‎). כל קריאה מחזירה מה שנוסף
 * לקטלוג מאז הקריאה הקודמת; הראשונה (‎after = null‎ — נקודת ההתחלה) — כלום. ‎calls‎ — כמה פעמים נקרא.
 */
function newParts(catalog) {
  const seen = new Set();
  const fn = async (company, after) => {
    fn.calls += 1;
    const now = catalog();
    const fresh = after == null ? [] : now.filter((p) => !seen.has(p.PARTNAME));
    for (const p of now) seen.add(p.PARTNAME);
    return { last: (Number(after) || 0) + 1, parts: fresh };
  };
  fn.calls = 0;
  return fn;
}

module.exports = { whatsapp, claude, priority, newParts, WRITES };
