'use strict';
/**
 * 📦 חבילת העברות לבנק המלווה / לשותפים (ישיבה עם הנהלת החשבונות, 07.12.26; "אפיון — רשימת תשלומים ל-15.md").
 *
 * "הבנק המלווה רוצה נספחים — לראות על מה התשלום." **לחברה אחת ולמועד תשלום אחד** (למשל כל ההעברות ל-15.12 ברבץ) — קובץ PDF אחד:
 *   1. **דף ריכוז** — כל ההעברות בטבלה, כמו באקסל: ספק, מסמכים, לפני מע"מ, כולל מע"מ, ניכוי, נטו, בנק / סניף / חשבון, מצב.
 *   2. לכל העברה — **דף חוצץ** "העברה מספר N" עם הפרטים שלה (אותם שדות), המסמכים, ורשימת הנספחים;
 *   3. ומיד אחריו **כל הנספחים מפריוריטי** (מקור האמת): של כל מסמך שהיא משלמת (קבלת סחורה / חשבון חלקי / חשבון עסקה), של החשבוניות
 *      שלו (GI), ושל התשלום עצמו (BT / CH). PDF — כל הדפים; תמונה — דף משלה; סוג אחר — ברשימה בדף החוצץ, בלי התוכן.
 *
 * אילו העברות: מה שהוכן בכפתור "תשלום" בלוח (‎ToPayment.made‎) — טיוטא או שכבר נסגרה לפקודה — ושאחד המסמכים שלה במועד הזה.
 * קריאה בלבד מפריוריטי (‎Priority.docFiles‎). מי: כמו "מוכנות להעברה" (‎ToPayment.allowed‎).
 */
const D = require('../core').Db;
const K = require('../core').PdfKit;
const Priority = require('../integrations').Priority;
const ToPayment = require('./to-payment');
const Batch = require('./transfer-batch');
const Letter = require('./transfer-letter');
const SupplierCards = require('./supplier-cards');

const ORG = 1;
const MAX_BYTES = 80 * 1024 * 1024;   // שמירה מקובץ ענק — מעבר לזה הנספחים נרשמים ולא נכללים
const DOC_LABEL = Object.freeze({ receipt: 'קבלת סחורה', partial: 'חשבון חלקי', deal: 'חשבון עסקה', invoice: 'חשבונית ספק', bt: 'העברה בנקאית', ch: 'המחאה' });

class PackageError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); }
}

const parse = (t, dflt) => { try { return JSON.parse(t) ?? dflt; } catch { return dflt; } };
const money = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const dmy = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('.') : '');
const round2 = (v) => Math.round(Number(v) * 100) / 100;

function check(actor) {
  if (!ToPayment.allowed(actor)) throw new PackageError('רק מחלקת כספים, ההנהלה ומנהל המערכת מורידים את חבילת ההעברות', { status: 403 });
}

/** המועד של כל מסמך בתשלום (‎payment_items.pay_day‎) והחשבוניות שלו */
const itemOf = (ref) => D.get('SELECT type, docno, pay_day, invoices FROM payment_items WHERE org_id = ? AND ref = ?', ORG, ref);

/** כל התשלומים שהוכנו מהלוח, עם המועדים שלהם */
function groups() {
  return Batch.drafts({ all: true }).map((g) => ({ ...g, days: [...new Set(g.refs.map((r) => itemOf(r)?.pay_day).filter(Boolean))] }));
}

/** מה אפשר להוריד: ‎[{ company, companyName, day, count }]‎ — המועד הקרוב ראשון */
function options(actor) {
  check(actor);
  const m = new Map();
  for (const g of groups()) {
    for (const day of g.days) {
      const k = `${g.d.company}|${day}`;
      if (!m.has(k)) m.set(k, { company: g.d.company, companyName: Batch.companyName(g.d.company), day, count: 0 });
      m.get(k).count += 1;
    }
  }
  return [...m.values()].sort((a, b) => a.day.localeCompare(b.day) || a.companyName.localeCompare(b.companyName, 'he'));
}

/** ההעברות של חברה למועד, כשורות של "מוכנות להעברה" */
function transfers(company, day) {
  return groups().filter((g) => g.d.company === company && g.days.includes(day)).map((g) => ({ ...Batch.rowOf(g), refs: g.refs }))
    .sort((a, b) => String(a.supplier.name || a.supplier.code).localeCompare(String(b.supplier.name || b.supplier.code), 'he'));
}

/** סוג הקובץ לפי התוכן (לא לפי הסיומת) */
function sniff(buf) {
  if (!buf?.length) return '';
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  if (buf[0] === 0x89 && buf.subarray(1, 4).toString('latin1') === 'PNG') return 'png';
  return '';
}

/**
 * הנספחים של העברה אחת, לפי הסדר: כל מסמך ← החשבוניות שלו ← התשלום. ‎[{ source, label, des, suffix, data, kind, note }]‎.
 * מסמך שלא נקרא — שורה עם ‎note‎ (החבילה ממשיכה).
 */
async function filesOf(company, row) {
  const sources = [];
  const seen = new Set();
  const add = (kind, docno) => { const k = `${kind}:${docno}`; if (docno && !seen.has(k)) { seen.add(k); sources.push({ kind, docno }); } };
  for (const ref of row.refs) {
    const it = itemOf(ref);
    const [, type, docno] = ref.split(':');
    add(it?.type ?? type, it?.docno ?? docno);
    for (const iv of parse(it?.invoices, [])) add('invoice', iv);
  }
  if (row.ivnum) add(row.kind, row.ivnum);
  const out = [];
  for (const s of sources) {
    const label = `${DOC_LABEL[s.kind] ?? s.kind} ${s.docno}`;
    try {
      const files = await Priority.docFiles(company, s.kind, s.docno);
      for (const f of files) out.push({ source: s.docno, label, des: f.des, suffix: f.suffix, data: f.data, kind: sniff(f.data), note: '' });
    } catch (err) {
      console.error(`[משימון] חבילת העברות — נספחים של ${s.docno}:`, err.message);
      out.push({ source: s.docno, label, des: '', suffix: '', data: null, kind: '', note: 'הנספחים לא נקראו מפריוריטי' });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// ציור
// ---------------------------------------------------------------------------

const A4 = [595.28, 841.89];
const LAND = [841.89, 595.28];
const M = 36;
const GRAY = '#666666';
const LINE = '#d9dde3';
const HEAD_BG = '#eef2f7';

/** שורת טבלה מימין לשמאל: ‎cols‎ — ‎[{ w, align }]‎ */
function rowCells(page, cells, cols, { right, y, size, font, color }) {
  let x = right;
  cells.forEach((v, i) => {
    const c = cols[i];
    const pad = 4;
    const str = fit(font, String(v ?? ''), size, c.w - pad * 2);
    if (c.align === 'left') K.text(page, str, { x: x - c.w + pad, y, size, font, color, align: 'left' });
    else K.text(page, str, { x: x - pad, y, size, font, color, align: 'right' });
    x -= c.w;
  });
}

/** חיתוך טקסט לרוחב (עם …) */
function fit(font, s, size, max) {
  const clean = K.clean(font, s);
  if (K.width(font, K.visual(clean), size) <= max) return clean;
  let t = clean;
  while (t.length > 1 && K.width(font, K.visual(`${t}…`), size) > max) t = t.slice(0, -1);
  return `${t}…`;
}

const bankText = (x) => (x.bank ? `${x.bank.bank}${x.bank.bankName ? ` ${x.bank.bankName}` : ''}` : (x.bankKnown ? 'אין חשבון בכרטיס' : 'לא נקרא'));
const stateText = (x) => (x.final ? `נסגרה ${x.ivnum}${x.paidAt ? ` · ${dmy(x.paidAt)}` : ''}` : `טיוטא ${x.ivnum ?? ''}`.trim());

/** דף הריכוז (לרוחב): כותרת, סה"כ, וטבלת ההעברות. כמה דפים כשצריך */
function summary(doc, f, { companyName, day, items }) {
  const cols = [
    { w: 22, h: '#' }, { w: 124, h: 'ספק' }, { w: 104, h: 'מסמכים' }, { w: 66, h: 'לפני מע"מ', align: 'left' }, { w: 66, h: 'כולל מע"מ', align: 'left' },
    { w: 56, h: 'ניכוי', align: 'left' }, { w: 66, h: 'נטו לתשלום', align: 'left' }, { w: 70, h: 'בנק' }, { w: 34, h: 'סניף', align: 'left' },
    { w: 64, h: 'חשבון', align: 'left' }, { w: 98, h: 'מצב' }
  ];
  const right = LAND[0] - M;
  const tableW = cols.reduce((a, c) => a + c.w, 0);
  const rowH = 17;
  let page = doc.addPage(LAND);
  let y = LAND[1] - M - 8;
  K.text(page, `העברות לתשלום ל-${dmy(day)} — ${companyName}`, { x: right, y, size: 18, font: f.bold });
  y -= 20;
  const sum = (k) => round2(items.reduce((a, x) => a + (Number(x[k]) || 0), 0));
  K.text(page, `${items.length} העברות · כולל מע"מ ${money(sum('total'))} · ניכוי במקור ${money(sum('wtax'))} · נטו לתשלום ${money(sum('net'))} ש"ח`, { x: right, y, size: 10.5, font: f.regular, color: GRAY });
  y -= 13;
  K.text(page, `הופק ממשימון ${dmy(new Date().toISOString())}. אחרי הטבלה — לכל העברה דף חוצץ וכל הנספחים שלה מפריוריטי.`, { x: right, y, size: 9, font: f.regular, color: GRAY });
  y -= 22;
  const header = () => {
    page.drawRectangle({ x: right - tableW, y: y - 5, width: tableW, height: rowH, color: K.color(HEAD_BG) });
    rowCells(page, cols.map((c) => c.h), cols, { right, y, size: 9, font: f.bold });
    y -= rowH;
  };
  header();
  items.forEach((x, i) => {
    if (y < M + rowH * 2) { page = doc.addPage(LAND); y = LAND[1] - M - 8; header(); }
    rowCells(page, [i + 1, x.supplier.name || x.supplier.code, x.docs.map((d) => d.docno).join(', '), money(x.beforeVat), money(x.total), money(x.wtax), money(x.net),
      bankText(x), x.bank?.branch ?? '', x.bank?.account ?? '', stateText(x)], cols, { right, y, size: 8.5, font: f.regular });
    page.drawLine({ start: { x: right - tableW, y: y - 5 }, end: { x: right, y: y - 5 }, thickness: 0.5, color: K.color(LINE) });
    y -= rowH;
  });
  page.drawRectangle({ x: right - tableW, y: y - 5, width: tableW, height: rowH, color: K.color(HEAD_BG) });
  rowCells(page, ['', 'סה"כ', `${items.length} העברות`, money(sum('beforeVat')), money(sum('total')), money(sum('wtax')), money(sum('net')), '', '', '', ''], cols, { right, y, size: 9, font: f.bold });
}

/**
 * דף חוצץ — **מכתב ההעברה לבנק** (‎transfer-letter.js‎ — אותו מכתב כמו כפתור "הוראת העברה" בלוח), ובראשו "העברה מספר N";
 * אחרי פרוט התשלום: הפרטים, המסמכים ורשימת הנספחים שבאים אחריו בקובץ; ובסוף — החתימות.
 */
async function divider(doc, f, { n, of, company, day, x, files }) {
  const ours = Letter.ourAccount(x.cashdes, x.cashname);
  const pct = x.wtaxPercent ?? (x.wtax && x.total ? Math.round((x.wtax / x.total) * 1000) / 10 : 0);
  const r = await Letter.draw(doc, f, {
    band: { title: `העברה מספר ${n}`, sub: `מתוך ${of} · תשלום ל-${dmy(day)}` },
    company, bank: ours.bank, ourAccount: ours.account, date: x.final && x.paidAt ? x.paidAt : day,
    approved: x.total, pct, wtax: x.wtax ?? 0, net: x.net ?? x.total, supplier: { name: x.supplier.name || x.supplier.code, code: x.supplier.code },
    supplierBank: x.bank, preparedBy: x.by, kind: x.kind
  });
  let { page, y } = r;
  const { T, right, left } = r;
  const num = (k) => T(k, { page, x: right + 4, y, font: f.bold, align: 'left' });
  num('3');
  T(r.fit(`פרטים: ${x.details || ''}`, 11.5, right - left - 18), { page, x: right - 18, y });
  y -= 16;
  T(r.fit(`${x.kindLabel || 'העברה'} בפריוריטי: ${stateText(x)} · לפני מע"מ ${money(x.beforeVat)} ש"ח`, 10, right - left - 18), { page, x: right - 18, y, size: 10, color: GRAY });
  y -= 24;
  num('4');
  T('המסמכים בתשלום, ואחרי הדף הזה — הנספחים שלהם מפריוריטי:', { page, x: right - 18, y });
  y -= 17;
  for (const d of x.docs) {
    T(`${DOC_LABEL[d.type] ?? d.type} ${d.docno}`, { page, x: right - 30, y, size: 10 });
    T(`${money(d.amount)} ש"ח`, { page, x: left + 200, y, size: 10, align: 'left' });
    y -= 14;
  }
  y -= 4;
  const room = 36 + 130;   // מקום לחתימות
  if (!files.length) { T('אין נספחים בפריוריטי למסמכים של ההעברה הזו', { page, x: right - 30, y, size: 10, color: GRAY }); r.sign(page); return; }
  let signed = false;
  for (const z of files) {
    if (y < room && !signed) {
      r.sign(page); signed = true;
      page = doc.addPage(Letter.A4); y = Letter.A4[1] - 46;
      T(`העברה מספר ${n} — המשך רשימת הנספחים`, { page, x: right, y, font: f.bold }); y -= 22;
    }
    if (y < 50) { page = doc.addPage(Letter.A4); y = Letter.A4[1] - 46; }
    const what = z.note || (z.included ? (z.pages ? `${z.pages} עמ'` : '') : `לא נכלל בקובץ${z.suffix ? ` (${z.suffix})` : ''}`);
    T(r.fit(`${z.label}${z.des ? ` — ${z.des}` : ''}`, 9.5, 330), { page, x: right - 30, y, size: 9.5, color: z.included ? '#1a1a1a' : '#a33333' });
    T(what, { page, x: left, y, size: 9, color: GRAY, align: 'left' });
    y -= 13;
  }
  if (!signed) r.sign(page);
}

/** פס קטן בתחתית כל דף של נספח: לאיזו העברה ולאיזה מסמך הוא שייך */
function tag(page, f, str) {
  const { width } = page.getSize();
  K.text(page, str, { x: width - 10, y: 6, size: 7, font: f.regular, color: '#888888' });
}

/** נספח אחד — נפתח מראש (כדי שהרשימה בדף החוצץ תגיד מה באמת בקובץ). ‎{ pages, add(doc) }‎ או ‎null‎ — לא נפתח */
async function open(doc, z) {
  if (z.kind === 'pdf') {
    const src = await K.L().PDFDocument.load(z.data, { ignoreEncryption: true, updateMetadata: false });
    const n = src.getPageCount();
    return n ? { pages: n, add: async () => doc.copyPages(src, src.getPageIndices()).then((ps) => ps.map((p) => doc.addPage(p))) } : null;
  }
  if (z.kind === 'jpg' || z.kind === 'png') {
    const img = await K.image(doc, z.data);
    if (!img) return null;
    return {
      pages: 1,
      add: async () => {
        const page = doc.addPage(A4);
        const sc = Math.min((A4[0] - M * 2) / img.width, (A4[1] - M * 2) / img.height, 1.5);
        const w = img.width * sc;
        const h = img.height * sc;
        page.drawImage(img, { x: (A4[0] - w) / 2, y: A4[1] - M - h, width: w, height: h });
        return [page];
      }
    };
  }
  return null;
}

/**
 * למכתב: מאיזה חשבון שלנו (‎CASHDES‎ — "לאומי 24332039 שוטף"), והסכום / הניכוי / הנטו כפי שהם עכשיו בפריוריטי (קריאה אחת לתשלום);
 * אחוז הניכוי — מכרטיס הספק. נכשל — נשאר מה שנשמר בהכנה.
 */
async function fresh(company, x) {
  const card = SupplierCards.get(company, x.supplier.code);
  if (card?.wtax !== null && card?.wtax !== undefined && card.wtax !== '') x.wtaxPercent = Number(card.wtax);
  const iv = ToPayment.made()[x.refs[0]]?.iv;
  try {
    const doc = iv ? await Priority.paymentDraft(company, x.kind, iv) : null;
    if (!doc) return;
    x.cashdes = doc.cashdes;
    x.cashname = doc.cashname || x.cashname;
    if (doc.amount) x.total = doc.amount;
    if (doc.wtax !== null) x.wtax = doc.wtax;
    if (doc.net !== null) x.net = doc.net;
    if (!x.bank && doc.bank?.account) x.bank = { bank: doc.bank.code, bankName: '', branch: doc.bank.branch, account: doc.bank.account };
  } catch (err) {
    console.error(`[משימון] חבילת העברות — ${x.ivnum}:`, err.message);
  }
}

/**
 * החבילה: ‎{ buf, fileName, count, files, skipped }‎. ‎company‎ — קוד החברה; ‎day‎ — מועד התשלום (‎YYYY-MM-DD‎, בדרך כלל ה-15).
 */
async function build(actor, { company, day } = {}) {
  check(actor);
  const c = String(company ?? '').trim();
  const dd = String(day ?? '').slice(0, 10);
  if (!c || !/^\d{4}-\d{2}-\d{2}$/.test(dd)) throw new PackageError('בוחרים חברה ומועד תשלום', { status: 400 });
  const items = transfers(c, dd);
  const companyName = Batch.companyName(c);
  if (!items.length) throw new PackageError(`אין העברות שהוכנו מהלוח ל-${dmy(dd)} ב${companyName}`, { status: 404 });

  const doc = await K.L().PDFDocument.create();
  doc.setTitle(`העברות ל-${dmy(dd)} — ${companyName}`);
  const f = await K.fonts(doc);
  for (const x of items) await fresh(c, x);   // הריכוז והמכתבים — מאותם נתונים
  summary(doc, f, { companyName, day: dd, items });

  let bytes = 0;
  let included = 0;
  let skipped = 0;
  for (const [i, x] of items.entries()) {
    const files = await filesOf(c, x);
    for (const z of files) {
      z.included = false;
      if (!z.data || !z.kind) continue;
      if (bytes + z.data.length > MAX_BYTES) { z.note = 'לא נכלל — הקובץ גדול מדי'; continue; }
      try {
        z.opened = await open(doc, z);
      } catch (err) {
        console.error(`[משימון] חבילת העברות — ${z.source} (${z.des}):`, err.message);
      }
      if (!z.opened) { z.note = 'לא נכלל — הקובץ לא נפתח'; continue; }
      bytes += z.data.length;
      z.included = true;
      z.pages = z.opened.pages;
    }
    await divider(doc, f, { n: i + 1, of: items.length, company: Letter.companyOf(c), day: dd, x, files });
    for (const z of files.filter((q) => q.included)) {
      for (const p of await z.opened.add()) tag(p, f, `העברה ${i + 1} · ${x.supplier.name || x.supplier.code} · ${z.source}`);
    }
    const scratch = files;
    included += scratch.filter((z) => z.included).length;
    skipped += scratch.filter((z) => !z.included).length;
  }
  const buf = Buffer.from(await doc.save());
  console.log(`[משימון] חבילת העברות ${c} ${dd}: ${items.length} העברות, ${included} נספחים, ${skipped} לא נכללו (משתמש ${actor.id})`);
  return { buf, fileName: `העברות-${companyName}-${dmy(dd)}.pdf`, count: items.length, files: included, skipped };
}

module.exports = { options, transfers, build, PackageError, DOC_LABEL, _sniff: sniff };
