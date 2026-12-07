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

// ---------------------------------------------------------------------------
// סכום במילים — כמו במכתב ההעברה לבנק ("שמונה עשר אלף ושמונה מאות ש"ח")
// ---------------------------------------------------------------------------

const ONES_F = ['', 'אחת', 'שתיים', 'שלוש', 'ארבע', 'חמש', 'שש', 'שבע', 'שמונה', 'תשע'];
const TEENS_F = ['עשר', 'אחת עשרה', 'שתים עשרה', 'שלוש עשרה', 'ארבע עשרה', 'חמש עשרה', 'שש עשרה', 'שבע עשרה', 'שמונה עשרה', 'תשע עשרה'];
const ONES_M = ['', 'אחד', 'שניים', 'שלושה', 'ארבעה', 'חמישה', 'שישה', 'שבעה', 'שמונה', 'תשעה'];
const TEENS_M = ['עשרה', 'אחד עשר', 'שנים עשר', 'שלושה עשר', 'ארבעה עשר', 'חמישה עשר', 'שישה עשר', 'שבעה עשר', 'שמונה עשר', 'תשעה עשר'];
const TENS = ['', '', 'עשרים', 'שלושים', 'ארבעים', 'חמישים', 'שישים', 'שבעים', 'שמונים', 'תשעים'];
const HUNDREDS = ['', 'מאה', 'מאתיים', 'שלוש מאות', 'ארבע מאות', 'חמש מאות', 'שש מאות', 'שבע מאות', 'שמונה מאות', 'תשע מאות'];
const THOUSANDS = ['', 'אלף', 'אלפיים', 'שלושת אלפים', 'ארבעת אלפים', 'חמשת אלפים', 'ששת אלפים', 'שבעת אלפים', 'שמונת אלפים', 'תשעת אלפים', 'עשרת אלפים'];
const joinVav = (parts) => (parts.length > 1 ? [...parts.slice(0, -1), `ו${parts[parts.length - 1]}`] : parts).join(' ');

/** 0–999 ← החלקים (בלי ה-ו); ‎male‎ — זכר (למספר האלפים: "שמונה עשר אלף") */
function partsUnder1000(n, male = false) {
  const [ones, teens] = male ? [ONES_M, TEENS_M] : [ONES_F, TEENS_F];
  const out = [];
  if (Math.floor(n / 100)) out.push(HUNDREDS[Math.floor(n / 100)]);
  const r = n % 100;
  if (r >= 10 && r < 20) out.push(teens[r - 10]);
  else {
    if (Math.floor(r / 10)) out.push(TENS[Math.floor(r / 10)]);
    if (r % 10) out.push(ones[r % 10]);
  }
  return out;
}

/** סכום בשקלים במילים: ‎18800‎ ← "שמונה עשר אלף ושמונה מאות ש"ח"; עם אגורות — "… ש"ח ו-45 אג'" */
function inWords(amount) {
  const v = Math.round(Math.abs(Number(amount) || 0) * 100);
  let n = Math.floor(v / 100);
  const ag = v % 100;
  if (!n) return ag ? `${ag} אג'` : 'אפס ש"ח';
  const parts = [];
  const mil = Math.floor(n / 1e6);
  if (mil) parts.push(mil === 1 ? 'מיליון' : `${joinVav(partsUnder1000(mil, true))} מיליון`);
  n %= 1e6;
  const th = Math.floor(n / 1000);
  if (th) parts.push(th <= 10 ? THOUSANDS[th] : `${joinVav(partsUnder1000(th, true))} אלף`);
  parts.push(...partsUnder1000(n % 1000));
  return `${joinVav(parts)} ש"ח${ag ? ` ו-${ag} אג'` : ''}`;
}

/** "לאומי 24332039 שוטף" (‎CASHDES‎) ← ‎{ bank: 'לאומי', account: '24332039' }‎ — החשבון שלנו, שממנו יוצאת ההעברה */
function ourAccount(cashdes, cashname) {
  const s = String(cashdes ?? '').trim();
  const m = /(\d{4,})/.exec(s);
  return { bank: m ? s.slice(0, m.index).trim() : s, account: m?.[1] ?? String(cashname ?? '') };
}

/**
 * דף חוצץ — **מכתב ההעברה לבנק**, כמו שהנהלת החשבונות מכינה היום (הדוגמה מ-07.12.26): "לכבוד בנק …, הנדון: העברה בנקאית — נא להעביר
 * סך של … (במילים), מח-ן מס' … לחן מספר … בנק … סניף … ע"ש …", פרוט לרישום בהנה"ח (מאושר לתשלום, ניכוי במקור ואחוז, סה"כ
 * להעברה), הכינה, וחתימות. ובראשו "העברה מספר N"; בסופו המסמכים והנספחים שאחריו בקובץ.
 */
function divider(doc, f, { n, of, companyName, day, x, files }) {
  let page = doc.addPage(A4);
  const right = A4[0] - M - 10;
  const left = M + 10;
  const mid = A4[0] / 2;
  const T = (str, o) => K.text(page, str, { size: 11.5, font: f.regular, ...o });
  const U = (str, o) => { const w = T(str, o); const x0 = (o.align === 'left' ? o.x : o.align === 'center' ? o.x - w / 2 : o.x - w); page.drawLine({ start: { x: x0, y: o.y - 2.5 }, end: { x: x0 + w, y: o.y - 2.5 }, thickness: 0.7, color: K.color('#1a1a1a') }); return w; };
  let y = A4[1] - M;

  // "העברה מספר N"
  K.roundRect(page, { x: M, y: y - 30, width: A4[0] - M * 2, height: 34, radius: 8, color: '#1f4e79' });
  T(`העברה מספר ${n}`, { x: right, y: y - 19, size: 16, font: f.bold, color: '#ffffff' });
  T(`מתוך ${of} · תשלום ל-${dmy(day)}`, { x: left, y: y - 18, size: 10, color: '#dce6f2', align: 'left' });
  y -= 70;

  const ours = ourAccount(x.cashdes, x.cashname);
  T(companyName, { x: mid, y, size: 18, font: f.bold, align: 'center' });
  y -= 40;
  U('לכבוד', { x: right, y });
  y -= 20;
  T(`בנק: ${ours.bank}`, { x: right, y });
  T(`תאריך:  ${dmy(x.final && x.paidAt ? x.paidAt : day)}`, { x: left + 150, y, align: 'left' });
  y -= 20;
  T('א.ג.נ.,', { x: right, y });
  y -= 28;
  U(`הנדון: ${x.kind === 'ch' ? 'המחאה' : 'העברה בנקאית'}`, { x: mid, y, size: 13, font: f.bold, align: 'center' });
  y -= 30;

  const num = (k, yy) => T(k, { x: right + 4, y: yy, font: f.bold, align: 'left' });
  num('1', y);
  T('נא להעביר סך של:', { x: right - 18, y });
  U(`${money(x.net ?? x.total)} ש"ח`, { x: right - 160, y, font: f.bold });
  y -= 18;
  T('במילים:', { x: right - 18, y });
  U(fit(f.regular, inWords(x.net ?? x.total), 11.5, 360), { x: right - 160, y });
  y -= 24;
  T(fit(f.regular, `מח-ן מס' ${ours.account} המנוהל בסניפכם ע"ש ${companyName}`, 11.5, right - left - 18), { x: right - 18, y });
  y -= 24;
  T('לחן מספר:', { x: right - 18, y });
  T(x.bank?.account || '—', { x: right - 160, y, font: f.bold });
  T(`בנק: ${x.bank ? `${x.bank.bank}${x.bank.bankName ? ` (${x.bank.bankName})` : ''}` : '—'}`, { x: right - 260, y });
  T(`סניף: ${x.bank?.branch || '—'}`, { x: left + 70, y, align: 'left' });
  y -= 20;
  T('ע"ש:', { x: right - 18, y });
  T(fit(f.bold, `${x.supplier.name || ''}${x.supplier.code ? ` (ספק ${x.supplier.code})` : ''}`, 11.5, 340), { x: right - 160, y, font: f.bold });
  if (!x.bank) { y -= 16; T('חשבון הבנק של הספק לא נמצא בכרטיס הספק בפריוריטי — להשלים לפני השליחה', { x: right - 18, y, size: 9.5, color: '#a33333' }); }
  y -= 30;

  num('2', y);
  T('פרוט התשלום לצורך רישום בהנה"ח:', { x: right - 18, y });
  y -= 22;
  const pct = x.wtaxPercent ?? (x.wtax && x.total ? Math.round((x.wtax / x.total) * 1000) / 10 : null);
  for (const [k, v, extra] of [['מאושר לתשלום:', x.total], ['ניכוי במקור:', x.wtax, pct === null ? '' : `אחוז ${pct}%`], ['סה"כ להעברה:', x.net ?? x.total]]) {
    T(k, { x: right - 40, y });
    U(`${money(v ?? 0)} ש"ח`, { x: right - 160, y, font: k.startsWith('סה') ? f.bold : f.regular });
    if (extra) T(extra, { x: right - 260, y });
    y -= 20;
  }
  T(`לפני מע"מ: ${money(x.beforeVat)} ש"ח`, { x: right - 40, y, size: 10, color: GRAY });
  y -= 28;

  num('3', y);
  T(fit(f.regular, `פרטים: ${x.details || ''}`, 11.5, right - left - 18), { x: right - 18, y });
  y -= 18;
  T(fit(f.regular, `${x.kindLabel || 'העברה'} בפריוריטי: ${stateText(x)}`, 10.5, right - left - 18), { x: right - 18, y, size: 10.5, color: GRAY });
  y -= 26;

  num('4', y);
  T('המסמכים בתשלום, ואחרי הדף הזה — הנספחים שלהם מפריוריטי:', { x: right - 18, y });
  y -= 18;
  for (const d of x.docs) {
    T(`${DOC_LABEL[d.type] ?? d.type} ${d.docno}`, { x: right - 30, y, size: 10 });
    T(`${money(d.amount)} ש"ח`, { x: left + 200, y, size: 10, align: 'left' });
    y -= 14;
  }
  y -= 4;
  const sign = () => {
    const yy = M + 70;
    T('הכינה', { x: left + 230, y: yy + 40, size: 10.5 });
    U(x.by || '', { x: left + 150, y: yy + 40, size: 10.5 });
    for (const [lx, label] of [[right - 140, 'מנכ"ל'], [left + 20, 'סנכ"ל כספים']]) {
      page.drawLine({ start: { x: lx, y: yy }, end: { x: lx + 140, y: yy }, thickness: 0.7, color: K.color('#1a1a1a') });
      T(label, { x: lx + 70, y: yy - 14, size: 10.5, align: 'center' });
    }
  };
  const room = M + 130;   // מקום לחתימות
  if (!files.length) { T('אין נספחים בפריוריטי למסמכים של ההעברה הזו', { x: right - 30, y, size: 10, color: GRAY }); sign(); return; }
  let signed = false;
  for (const z of files) {
    if (y < room && !signed) { sign(); signed = true; page = doc.addPage(A4); y = A4[1] - M - 10; T(`העברה מספר ${n} — המשך רשימת הנספחים`, { x: right, y, font: f.bold }); y -= 22; }
    if (y < M + 14) { page = doc.addPage(A4); y = A4[1] - M - 10; }
    const what = z.note || (z.included ? (z.pages ? `${z.pages} עמ'` : '') : `לא נכלל בקובץ${z.suffix ? ` (${z.suffix})` : ''}`);
    T(fit(f.regular, `${z.label}${z.des ? ` — ${z.des}` : ''}`, 9.5, 330), { x: right - 30, y, size: 9.5, color: z.included ? '#1a1a1a' : '#a33333' });
    T(what, { x: left, y, size: 9, color: GRAY, align: 'left' });
    y -= 13;
  }
  if (!signed) sign();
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
    divider(doc, f, { n: i + 1, of: items.length, companyName, day: dd, x, files });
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

module.exports = { options, transfers, build, inWords, PackageError, DOC_LABEL, _sniff: sniff, _ourAccount: ourAccount };
