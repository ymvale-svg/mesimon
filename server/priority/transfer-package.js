'use strict';
/**
 * 📦 ייצוא עם נספחים — לבנק המלווה, לשותפים, לכל מי שצריך (ישיבה עם הנהלת החשבונות, 07.12.26; "אפיון — רשימת תשלומים ל-15.md").
 *
 * "הבנק המלווה רוצה נספחים — לראות על מה התשלום." **מהלוח, לפי הסינון שעל המסך** (למשל ה-15 הקרוב, חברה אחת) — קובץ PDF אחד:
 *   1. **הטבלה** (לרוחב) — אותן עמודות כמו "ייצוא לאקסל": מועד, סוג, חברה, ספק, מסמך, לפני מע"מ, כולל מע"מ, ניכוי, נטו, בנק / סניף /
 *      חשבון (מכרטיס הספק), תשלום.
 *   2. לכל שורה — **דף חוצץ** "העברה מספר N": הספק, המסמך, הסכומים, הבנק, הפרטים, התשלום, ורשימת הנספחים.
 *   3. ומיד אחריו **כל הסריקות מפריוריטי** (מקור האמת): של המסמך (קבלת סחורה / חשבון חלקי / חשבון עסקה / חשבונית ספק), של החשבוניות
 *      שלו (GI), ושל התשלום (BT / CH) — כשיש. PDF — כל הדפים; תמונה — דף משלה; סוג אחר — רק ברשימה בדף החוצץ.
 *
 * קריאה בלבד מפריוריטי (‎Priority.docFiles‎). מי: כמו "תשלום" בלוח (‎ToPayment.allowed‎ — כספים, הנהלה, מנהל מערכת).
 * ("הוראת העברה" — המכתב לבנק — היא דבר אחר: כפתור בשורה, ‎transfer-letter.js‎.)
 */
const K = require('../core').PdfKit;
const Priority = require('../integrations').Priority;
const Settings = require('./priority-settings');
const ToPayment = require('./to-payment');
const Payments = require('./payments');

const MAX_BYTES = 80 * 1024 * 1024;   // שמירה מקובץ ענק — מעבר לזה הנספחים נרשמים ולא נכללים
const MAX_ROWS = 300;
const PARALLEL = 4;
const DOC_LABEL = Object.freeze({ receipt: 'קבלת סחורה', partial: 'חשבון חלקי', deal: 'חשבון עסקה', invoice: 'חשבונית ספק', bt: 'העברה בנקאית', ch: 'המחאה' });

class PackageError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); }
}

const money = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const dmy = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('.') : '');
const round2 = (v) => Math.round(Number(v) * 100) / 100;
const companyName = (c) => Settings.companies().find((x) => x.code === c)?.name ?? c;
const payKind = (ref) => (/^CH/i.test(ref) ? 'ch' : /^BT/i.test(ref) ? 'bt' : '');

/** סוג הקובץ לפי התוכן (לא לפי הסיומת) */
function sniff(buf) {
  if (!buf?.length) return '';
  if (buf.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
  if (buf[0] === 0x89 && buf.subarray(1, 4).toString('latin1') === 'PNG') return 'png';
  return '';
}

/** מאיפה הנספחים של שורה: המסמך ← החשבוניות שלו ← התשלום (שנפתח מהלוח, או שנמצא ששולם בו) */
function sourcesOf(i, made) {
  const out = [];
  const seen = new Set();
  const add = (kind, docno) => { const k = `${kind}:${docno}`; if (kind && docno && !seen.has(k)) { seen.add(k); out.push({ kind, docno }); } };
  add(i.type, i.docno);
  for (const iv of i.invoices ?? []) add('invoice', iv);
  const d = made[i.ref];
  if (d?.ivnum) add(d.kind, d.ivnum);
  for (const ref of String(i.paymentRef ?? '').split(/[,\s]+/)) add(payKind(ref), ref);
  return out;
}

/** הנספחים של שורה: ‎[{ source, label, des, suffix, data, kind, note }]‎. מסמך שלא נקרא — שורה עם ‎note‎ (הקובץ ממשיך) */
async function filesOf(company, sources) {
  const out = [];
  for (const s of sources) {
    const label = `${DOC_LABEL[s.kind] ?? s.kind} ${s.docno}`;
    try {
      for (const f of await Priority.docFiles(company, s.kind, s.docno)) out.push({ source: s.docno, label, des: f.des, suffix: f.suffix, data: f.data, kind: sniff(f.data), note: '' });
    } catch (err) {
      console.error(`[משימון] ייצוא עם נספחים — ${s.docno}:`, err.message);
      out.push({ source: s.docno, label, des: '', suffix: '', data: null, kind: '', note: 'הנספחים לא נקראו מפריוריטי' });
    }
  }
  return out;
}

/** עד ‎n‎ במקביל, בסדר המקורי */
async function pool(tasks, n = PARALLEL) {
  const out = new Array(tasks.length);
  let k = 0;
  const worker = async () => { while (k < tasks.length) { const j = k++; out[j] = await tasks[j](); } };
  await Promise.all(Array.from({ length: Math.min(n, tasks.length) }, worker));
  return out;
}

// ---------------------------------------------------------------------------
// ציור
// ---------------------------------------------------------------------------

const A4 = [595.28, 841.89];
const LAND = [841.89, 595.28];
const M = 30;
const GRAY = '#666666';
const LINE = '#d9dde3';
const HEAD_BG = '#eef2f7';

function fit(font, s, size, max) {
  const clean = K.clean(font, s);
  if (K.width(font, K.visual(clean), size) <= max) return clean;
  let t = clean;
  while (t.length > 1 && K.width(font, K.visual(`${t}…`), size) > max) t = t.slice(0, -1);
  return `${t}…`;
}

/** שורת טבלה מימין לשמאל: ‎cols‎ — ‎[{ w, align }]‎ */
function rowCells(page, cells, cols, { right, y, size, font, color }) {
  let x = right;
  cells.forEach((v, i) => {
    const c = cols[i];
    const str = fit(font, String(v ?? ''), size, c.w - 6);
    if (c.align === 'left') K.text(page, str, { x: x - c.w + 3, y, size, font, color, align: 'left' });
    else K.text(page, str, { x: x - 3, y, size, font, color, align: 'right' });
    x -= c.w;
  });
}

const bankText = (m) => (m.bank ? `${m.bank.bank}${m.bank.bankName ? ` ${m.bank.bankName}` : ''}` : (m.card ? 'אין בכרטיס' : 'לא נקרא'));

/** הטבלה (לרוחב) — העמודות של האקסל. כמה דפים כשצריך */
function summary(doc, f, { title, rows }) {
  const cols = [
    { w: 20, h: '#' }, { w: 54, h: 'מועד' }, { w: 58, h: 'סוג' }, { w: 70, h: 'חברה' }, { w: 94, h: 'ספק' }, { w: 70, h: 'מסמך' },
    { w: 56, h: 'לפני מע"מ', align: 'left' }, { w: 56, h: 'כולל מע"מ', align: 'left' }, { w: 46, h: 'ניכוי', align: 'left' }, { w: 56, h: 'נטו', align: 'left' },
    { w: 52, h: 'בנק' }, { w: 30, h: 'סניף', align: 'left' }, { w: 54, h: 'חשבון', align: 'left' }, { w: 96, h: 'תשלום' }
  ];
  const right = LAND[0] - M;
  const tableW = cols.reduce((a, c) => a + c.w, 0);
  const rowH = 16;
  let page = doc.addPage(LAND);
  let y = LAND[1] - M - 8;
  K.text(page, title, { x: right, y, size: 17, font: f.bold });
  y -= 19;
  // ניכוי / נטו לא ידועים בשורה אחת (כרטיס הספק לא נקרא) — בלי סה"כ, כדי לא להציג סכום חלקי כאילו הוא הכל
  const sum = (k) => (rows.some((r) => r.m[k] === null || r.m[k] === undefined) ? null : round2(rows.reduce((a, r) => a + (Number(r.m[k]) || 0), 0)));
  const part = (label, k) => (sum(k) === null ? '' : ` · ${label} ${money(sum(k))}`);
  K.text(page, `${rows.length} שורות · כולל מע"מ ${money(sum('total'))}${part('ניכוי במקור', 'wtax')}${part('נטו', 'net')} ש"ח`, { x: right, y, size: 10, font: f.regular, color: GRAY });
  y -= 13;
  K.text(page, `הופק ממשימון ${dmy(new Date().toISOString())}, מלוח התשלומים לפי הסינון. אחרי הטבלה — לכל שורה דף חוצץ וכל הסריקות שלה מפריוריטי.`, { x: right, y, size: 8.5, font: f.regular, color: GRAY });
  y -= 20;
  const header = () => {
    page.drawRectangle({ x: right - tableW, y: y - 5, width: tableW, height: rowH, color: K.color(HEAD_BG) });
    rowCells(page, cols.map((c) => c.h), cols, { right, y, size: 8.5, font: f.bold });
    y -= rowH;
  };
  header();
  rows.forEach((r, n) => {
    if (y < M + rowH * 2) { page = doc.addPage(LAND); y = LAND[1] - M - 8; header(); }
    const { i, m } = r;
    rowCells(page, [n + 1, dmy(i.payDay), Payments.typeLabel(i.type), companyName(i.company), i.supplier.name || i.supplier.code, i.docno, money(m.beforeVat), money(m.total),
      money(m.wtax), money(m.net), bankText(m), m.bank?.branch ?? '', m.bank?.account ?? '', Payments.payText(i)], cols, { right, y, size: 8, font: f.regular });
    page.drawLine({ start: { x: right - tableW, y: y - 5 }, end: { x: right, y: y - 5 }, thickness: 0.5, color: K.color(LINE) });
    y -= rowH;
  });
  page.drawRectangle({ x: right - tableW, y: y - 5, width: tableW, height: rowH, color: K.color(HEAD_BG) });
  rowCells(page, ['', '', '', '', 'סה"כ', `${rows.length} שורות`, money(sum('beforeVat')), money(sum('total')), money(sum('wtax')), money(sum('net')), '', '', '', ''], cols, { right, y, size: 8.5, font: f.bold });
}

/** דף חוצץ: "העברה מספר N", הפרטים (כמו בשורה באקסל) ורשימת הנספחים שבאים אחריו */
function divider(doc, f, { n, of, i, m, files }) {
  let page = doc.addPage(A4);
  const right = A4[0] - 40;
  const left = 40;
  let y = A4[1] - 40;
  K.roundRect(page, { x: left - 4, y: y - 52, width: right - left + 8, height: 66, radius: 10, color: '#1f4e79' });
  K.text(page, `העברה מספר ${n}`, { x: right - 12, y: y - 18, size: 24, font: f.bold, color: '#ffffff' });
  K.text(page, `מתוך ${of} · ${companyName(i.company)}${i.payDay ? ` · תשלום ל-${dmy(i.payDay)}` : ''}`, { x: right - 12, y: y - 40, size: 11, font: f.regular, color: '#dce6f2' });
  y -= 86;
  const fields = [
    ['ספק', `${i.supplier.name || ''}${i.supplier.code ? ` (${i.supplier.code})` : ''}`],
    ['מסמך', `${Payments.typeLabel(i.type)} ${i.docno}${i.booknum ? ` · אסמכתא ${i.booknum}` : ''}`],
    ['תאריך המסמך', dmy(i.date)], ['פרויקט', i.project?.name ?? ''],
    ['לפני מע"מ', money(m.beforeVat)], ['כולל מע"מ', money(m.total)],
    ['ניכוי במקור', m.wtax === null ? 'לא ידוע (כרטיס הספק לא נקרא)' : `${money(m.wtax)}${m.wtaxPercent ? ` (${m.wtaxPercent}%)` : ''}`], ['נטו לתשלום', money(m.net)],
    ['בנק', m.bank ? `${m.bank.bank}${m.bank.bankName ? ` ${m.bank.bankName}` : ''}` : (m.card ? 'אין חשבון בנק בכרטיס הספק' : 'כרטיס הספק לא נקרא')],
    ['סניף', m.bank?.branch ?? ''], ['חשבון', m.bank?.account ?? ''],
    ['פרטים', ToPayment.detailsOf('bt', i.supplier.name || i.supplier.code)], ['תשלום', Payments.payText(i)], ['יוזם', i.initiatorName ?? '']
  ];
  for (const [k, v] of fields) {
    K.text(page, k, { x: right, y, size: 10.5, font: f.bold, color: GRAY });
    K.text(page, fit(f.regular, String(v ?? ''), 11.5, 370), { x: right - 120, y, size: 11.5, font: k === 'נטו לתשלום' ? f.bold : f.regular });
    page.drawLine({ start: { x: left, y: y - 6 }, end: { x: right, y: y - 6 }, thickness: 0.4, color: K.color(LINE) });
    y -= 21;
  }
  y -= 14;
  K.text(page, `הסריקות מפריוריטי (${files.filter((z) => z.included).length} בקובץ, אחרי הדף הזה)`, { x: right, y, size: 12.5, font: f.bold });
  y -= 18;
  if (!files.length) { K.text(page, 'אין סריקות בפריוריטי למסמך הזה', { x: right, y, size: 10.5, font: f.regular, color: GRAY }); return; }
  for (const z of files) {
    if (y < 44) { page = doc.addPage(A4); y = A4[1] - 50; }
    const what = z.note || (z.included ? `${z.pages} עמ'` : `לא נכלל בקובץ${z.suffix ? ` (${z.suffix})` : ''}`);
    K.text(page, fit(f.regular, `${z.label}${z.des ? ` — ${z.des}` : ''}`, 10, 380), { x: right, y, size: 10, font: f.regular, color: z.included ? '#1a1a1a' : '#a33333' });
    K.text(page, what, { x: left, y, size: 9.5, font: f.regular, color: GRAY, align: 'left' });
    y -= 14;
  }
}

/** פס קטן בתחתית כל דף של נספח: לאיזו העברה ולאיזה מסמך הוא שייך */
function tag(page, f, str) {
  const { width } = page.getSize();
  K.text(page, str, { x: width - 10, y: 6, size: 7, font: f.regular, color: '#888888' });
}

/** נספח — נפתח מראש (כדי שהרשימה בדף החוצץ תגיד מה באמת בקובץ). ‎{ pages, add() }‎ או ‎null‎ */
async function open(doc, z) {
  if (z.kind === 'pdf') {
    const src = await K.L().PDFDocument.load(z.data, { ignoreEncryption: true, updateMetadata: false });
    const n = src.getPageCount();
    return n ? { pages: n, add: async () => (await doc.copyPages(src, src.getPageIndices())).map((p) => doc.addPage(p)) } : null;
  }
  if (z.kind === 'jpg' || z.kind === 'png') {
    const img = await K.image(doc, z.data);
    if (!img) return null;
    return {
      pages: 1,
      add: async () => {
        const page = doc.addPage(A4);
        const sc = Math.min((A4[0] - 60) / img.width, (A4[1] - 60) / img.height, 1.5);
        const w = img.width * sc;
        const h = img.height * sc;
        page.drawImage(img, { x: (A4[0] - w) / 2, y: A4[1] - 30 - h, width: w, height: h });
        return [page];
      }
    };
  }
  return null;
}

/**
 * ה-PDF מהשורות שבלוח לפי הסינון (‎f‎ — כמו ‎Payments.report‎: ‎bucket, type, company, project, supplier, mine, view‎).
 * ‎{ buf, fileName, count, files, skipped }‎.
 */
async function build(actor, f = {}) {
  if (!ToPayment.allowed(actor)) throw new PackageError('הייצוא עם הנספחים — למחלקת כספים, להנהלה ולמנהל המערכת', { status: 403 });
  const r = await Payments.report(actor, { ...f, refresh: false });
  const items = r.items ?? [];
  if (!items.length) throw new PackageError('אין שורות בלוח לפי הסינון הזה', { status: 404 });
  if (items.length > MAX_ROWS) throw new PackageError(`יותר מדי שורות (${items.length}) — לסנן (מועד, חברה) עד ${MAX_ROWS}`, { status: 400 });
  const moneyRow = Payments.moneyRows();
  const made = ToPayment.made();
  const rows = items.map((i) => ({ i, m: moneyRow(i) }));
  // הסריקות — קודם כולן (עד ‎PARALLEL‎ במקביל), ואז הציור לפי הסדר
  const all = await pool(rows.map((x) => () => filesOf(x.i.company, sourcesOf(x.i, made))));

  const cos = [...new Set(items.map((i) => i.company))];
  const days = [...new Set(items.map((i) => i.payDay).filter(Boolean))].sort();
  const title = `תשלומים${days.length === 1 ? ` ל-${dmy(days[0])}` : ''}${cos.length === 1 ? ` — ${companyName(cos[0])}` : ''}`;
  const doc = await K.L().PDFDocument.create();
  doc.setTitle(title);
  const fonts = await K.fonts(doc);
  summary(doc, fonts, { title, rows });

  let bytes = 0;
  let included = 0;
  let skipped = 0;
  for (const [n, x] of rows.entries()) {
    const files = all[n];
    for (const z of files) {
      z.included = false;
      if (!z.data || !z.kind) continue;
      if (bytes + z.data.length > MAX_BYTES) { z.note = 'לא נכלל — הקובץ כבר גדול מדי'; continue; }
      try { z.opened = await open(doc, z); } catch (err) { console.error(`[משימון] ייצוא עם נספחים — ${z.source} (${z.des}):`, err.message); }
      if (!z.opened) { z.note = 'לא נכלל — הקובץ לא נפתח'; continue; }
      bytes += z.data.length;
      z.included = true;
      z.pages = z.opened.pages;
    }
    divider(doc, fonts, { n: n + 1, of: rows.length, ...x, files });
    for (const z of files.filter((q) => q.included)) {
      for (const p of await z.opened.add()) tag(p, fonts, `העברה ${n + 1} · ${x.i.supplier.name || x.i.supplier.code} · ${z.source}`);
    }
    included += files.filter((z) => z.included).length;
    skipped += files.filter((z) => !z.included).length;
  }
  const buf = Buffer.from(await doc.save());
  console.log(`[משימון] ייצוא עם נספחים: ${rows.length} שורות, ${included} סריקות, ${skipped} לא נכללו (משתמש ${actor.id})`);
  return { buf, fileName: `${title} — עם נספחים.pdf`, count: rows.length, files: included, skipped };
}

module.exports = { build, sourcesOf, filesOf, open, sniff, PackageError, DOC_LABEL, MAX_ROWS, _sniff: sniff };
