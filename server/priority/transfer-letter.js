'use strict';
/**
 * ✉️ "הוראת העברה" — מכתב לבנק, דף A4 (ישיבה עם הנהלת החשבונות, 07.12.26; "אפיון — רשימת תשלומים ל-15.md").
 *
 * היום שרית ממלאת ביד טופס Word לכל העברה: הלוגו והח.פ. של החברה, "לכבוד בנק …", "הנדון: העברה בנקאית", נא להעביר סך של … (ובמילים),
 * מח-ן מס' … המנוהל בסניפכם ע"ש החברה, לחן מספר / בנק / סניף / ע"ש הספק, ופרוט לרישום בהנה"ח: מאושר לתשלום, ניכוי במקור (ואחוז),
 * סה"כ להעברה. כאן — **מחושב וממולא**: כותבים את הסכום המאושר ← הניכוי (לפי האחוז בכרטיס הספק) ← הנטו ← במילים.
 *
 * לא לכל העברה ולא לכל חברה ("אם הבנק המלווה מבצע בעצמו — לא צריך") — כפתור בשורה בלוח, לפי הצורך. גם דף החוצץ בחבילה לבנק
 * המלווה (‎transfer-package.js‎) הוא המכתב הזה.
 *   • הלוגו — מה שנשמר בבוט ("לוגו <שם החברה>", ‎notice_logos‎); אין — שם החברה בלבד.
 *   • הבנק שלנו והחשבון — מחשבון הבנק שבוחרים (‎CASHDES‎: "לאומי 24332039 שוטף"); ברירת המחדל — האחרון שנבחר בחברה (כמו "העברה").
 *   • חשבון הספק — **רק מכרטיס הספק בפריוריטי** (מקור האמת היחיד), נקרא מחדש בכל פתיחה. אין בכרטיס — לא מפיקים: מעדכנים בכרטיס.
 */
const fs = require('node:fs');
const path = require('node:path');
const D = require('../core').Db;
const K = require('../core').PdfKit;
const Priority = require('../integrations').Priority;
const Settings = require('./priority-settings');
const ToPayment = require('./to-payment');
const SupplierCards = require('./supplier-cards');

const ORG = 1;
const A4 = [595.28, 841.89];
const M = 36;
const GRAY = '#666666';
const INK = '#1a1a1a';

class LetterError extends Error {
  constructor(message, extra = {}) { super(message); Object.assign(this, extra); }
}

const round2 = (v) => Math.round(Number(v) * 100) / 100;
const money = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const dmy = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('.') : '');
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
const parse = (t) => { try { return JSON.parse(t) ?? {}; } catch { return {}; } };

// ---------------------------------------------------------------------------
// סכום במילים ("שמונה עשר אלף ושמונה מאות ש"ח")
// ---------------------------------------------------------------------------

const ONES_F = ['', 'אחת', 'שתיים', 'שלוש', 'ארבע', 'חמש', 'שש', 'שבע', 'שמונה', 'תשע'];
const TEENS_F = ['עשר', 'אחת עשרה', 'שתים עשרה', 'שלוש עשרה', 'ארבע עשרה', 'חמש עשרה', 'שש עשרה', 'שבע עשרה', 'שמונה עשרה', 'תשע עשרה'];
const ONES_M = ['', 'אחד', 'שניים', 'שלושה', 'ארבעה', 'חמישה', 'שישה', 'שבעה', 'שמונה', 'תשעה'];
const TEENS_M = ['עשרה', 'אחד עשר', 'שנים עשר', 'שלושה עשר', 'ארבעה עשר', 'חמישה עשר', 'שישה עשר', 'שבעה עשר', 'שמונה עשר', 'תשעה עשר'];
const TENS = ['', '', 'עשרים', 'שלושים', 'ארבעים', 'חמישים', 'שישים', 'שבעים', 'שמונים', 'תשעים'];
const HUNDREDS = ['', 'מאה', 'מאתיים', 'שלוש מאות', 'ארבע מאות', 'חמש מאות', 'שש מאות', 'שבע מאות', 'שמונה מאות', 'תשע מאות'];
const THOUSANDS = ['', 'אלף', 'אלפיים', 'שלושת אלפים', 'ארבעת אלפים', 'חמשת אלפים', 'ששת אלפים', 'שבעת אלפים', 'שמונת אלפים', 'תשעת אלפים', 'עשרת אלפים'];
const joinVav = (parts) => (parts.length > 1 ? [...parts.slice(0, -1), `ו${parts[parts.length - 1]}`] : parts).join(' ');

/** 0–999 ← החלקים (בלי ה-ו); ‎male‎ — זכר (מספר האלפים: "שמונה עשר אלף") */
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

/** ‎18800‎ ← "שמונה עשר אלף ושמונה מאות ש"ח"; עם אגורות — "… ש"ח ו-45 אג'" */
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

/** "לאומי 24332039 שוטף" (‎CASHDES‎) ← ‎{ bank: 'לאומי', account: '24332039' }‎ */
function ourAccount(cashdes, cashname) {
  const s = String(cashdes ?? '').trim();
  const m = /(\d{4,})/.exec(s);
  return { bank: m ? s.slice(0, m.index).trim() : s, account: m?.[1] ?? String(cashname ?? '') };
}

/** מאושר לתשלום + אחוז ניכוי ← ‎{ approved, pct, wtax, net }‎ (כמו בטופס: 20,000 · 6% ← 1,200 ← 18,800) */
function calc(approved, pct) {
  const a = round2(approved);
  const p = Number(pct) > 0 ? Number(pct) : 0;
  const wtax = round2((a * p) / 100);
  return { approved: a, pct: p, wtax, net: round2(a - wtax) };
}

// ---------------------------------------------------------------------------
// הלוגו והפרטים של החברה
// ---------------------------------------------------------------------------

const logoDir = () => path.join(D.UPLOADS_DIR, 'logos');

/** הלוגו של החברה (מה שנשמר בבוט: "לוגו <שם החברה>") — לפי השם. אין — ‎null‎ (בלי ברירת המחדל של המודעות: מכתב של חברה אחרת) */
function logoFor(companyName) {
  const name = String(companyName ?? '').trim();
  if (!name) return null;
  const words = (s) => String(s).replace(/["׳'״]/g, '').split(/\s+/).filter((w) => w.length > 1);
  const mine = words(name);
  const list = D.getSetting('notice_logos', []) ?? [];
  const hit = list.find((l) => l.name && (name.includes(l.name) || l.name.includes(name)))
    || list.find((l) => l.name && words(l.name).length && words(l.name).every((w) => mine.includes(w)));
  if (!hit) return null;
  try { return fs.readFileSync(path.join(logoDir(), hit.stored)); } catch { return null; }
}

/** ‎{ code, name, vat, logo }‎ */
function companyOf(code) {
  const c = Settings.companies().find((x) => x.code === code) ?? { code, name: code, vat: '' };
  return { code, name: c.name || code, vat: c.vat || '', logo: logoFor(c.name) };
}

// ---------------------------------------------------------------------------
// ציור
// ---------------------------------------------------------------------------

function fit(font, s, size, max) {
  const clean = K.clean(font, s);
  if (K.width(font, K.visual(clean), size) <= max) return clean;
  let t = clean;
  while (t.length > 1 && K.width(font, K.visual(`${t}…`), size) > max) t = t.slice(0, -1);
  return `${t}…`;
}

/**
 * המכתב על דף חדש. ‎d‎: ‎{ company: { name, vat, logo }, bank, ourAccount, date, approved, pct, wtax, net, supplier: { name, code },
 * supplierBank: { bank, bankName, branch, account }, kind, band }‎ — ‎band‎: פס בראש הדף ("העברה מספר 3" בחבילה).
 * מחזיר ‎{ page, y, T, right, left, sign }‎ — כדי שהחבילה תוסיף אחרי סעיף 2 (פרטים, מסמכים, נספחים) ותחתום בסוף.
 */
async function draw(doc, f, d) {
  const page = doc.addPage(A4);
  const right = A4[0] - M - 10;
  const left = M + 10;
  const mid = A4[0] / 2;
  const T = (str, o) => K.text(o.page ?? page, String(str ?? ''), { size: 11.5, font: f.regular, color: INK, ...o });
  const U = (str, o) => {
    const w = T(str, o);
    const x0 = o.align === 'left' ? o.x : o.align === 'center' ? o.x - w / 2 : o.x - w;
    (o.page ?? page).drawLine({ start: { x: x0, y: o.y - 2.5 }, end: { x: x0 + w, y: o.y - 2.5 }, thickness: 0.7, color: K.color(INK) });
    return w;
  };
  let y = A4[1] - M;
  if (d.band) {
    K.roundRect(page, { x: M, y: y - 30, width: A4[0] - M * 2, height: 34, radius: 8, color: '#1f4e79' });
    T(d.band.title, { x: right, y: y - 19, size: 16, font: f.bold, color: '#ffffff' });
    if (d.band.sub) T(d.band.sub, { x: left, y: y - 18, size: 10, color: '#dce6f2', align: 'left' });
    y -= 46;
  }
  // ראש המכתב: לוגו, שם החברה, ח.פ.
  const img = d.company.logo ? await K.image(doc, d.company.logo) : null;
  if (img) {
    const h = 80;
    const w = Math.min(300, (img.width / img.height) * h);
    page.drawImage(img, { x: mid - w / 2, y: y - h, width: w, height: (w / img.width) * img.height });
    y -= (w / img.width) * img.height + 14;
  } else y -= 8;
  T(`${d.company.name}${/בע"?מ/.test(d.company.name) ? '' : ' בע"מ'}`, { x: mid, y, size: 16, font: f.bold, align: 'center' });
  y -= 16;
  if (d.company.vat) T(`ח.פ. ${d.company.vat}`, { x: mid, y, size: 11, align: 'center' });
  y -= 34;

  U('לכבוד', { x: right, y });
  y -= 22;
  T(`בנק: ${d.bank || ''}`, { x: right, y });
  T(`תאריך:  ${dmy(d.date)}`, { x: left + 150, y, align: 'left' });
  y -= 22;
  T('א.ג.נ.,', { x: right, y });
  y -= 30;
  U(`הנדון: ${d.kind === 'ch' ? 'המחאה' : 'העברה בנקאית'}`, { x: mid, y, size: 13, font: f.bold, align: 'center' });
  y -= 32;

  const num = (k, yy) => T(k, { x: right + 4, y: yy, font: f.bold, align: 'left' });
  num('1', y);
  T('נא להעביר סך של:', { x: right - 18, y });
  U(`${money(d.net)} ש"ח`, { x: right - 160, y, font: f.bold });
  y -= 18;
  T('במילים:', { x: right - 18, y });
  U(fit(f.regular, inWords(d.net), 11.5, 360), { x: right - 160, y });
  y -= 26;
  T(fit(f.regular, `מח-ן מס' ${d.ourAccount || ''} המנוהל בסניפכם ע"ש ${d.company.name}`, 11.5, right - left - 18), { x: right - 18, y });
  y -= 26;
  const sb = d.supplierBank ?? null;
  T('לחן מספר:', { x: right - 18, y });
  U(sb?.account || '          ', { x: right - 160, y, font: f.bold });
  T(`בנק: ${sb?.bank ?? ''}${sb?.bankName ? ` (${sb.bankName})` : ''}`, { x: right - 260, y });
  T(`סניף: ${sb?.branch ?? ''}`, { x: left + 70, y, align: 'left' });
  y -= 22;
  T('ע"ש:', { x: right - 18, y });
  T(fit(f.bold, d.supplier?.name || '', 11.5, 340), { x: right - 160, y, font: f.bold });
  if (!sb?.account) { y -= 16; T('חשבון הבנק של הספק לא נמצא בכרטיס הספק בפריוריטי — להשלים לפני השליחה', { x: right - 18, y, size: 9.5, color: '#a33333' }); }
  y -= 32;

  num('2', y);
  T('פרוט התשלום לצורך רישום בהנה"ח:', { x: right - 18, y });
  y -= 24;
  for (const [k, v, extra, bold] of [['מאושר לתשלום:', d.approved], ['ניכוי במקור:', d.wtax, d.pct ? `אחוז ${d.pct}%` : ''], ['סה"כ להעברה:', d.net, '', true]]) {
    T(k, { x: right - 40, y });
    U(`${money(v ?? 0)} ש"ח`, { x: right - 160, y, font: bold ? f.bold : f.regular });
    if (extra) T(extra, { x: right - 260, y });
    y -= 22;
  }
  y -= 10;

  const sign = (pg = page) => {
    const yy = M + 70;
    T('הכינה', { page: pg, x: left + 230, y: yy + 42, size: 10.5 });
    if (d.preparedBy) U(d.preparedBy, { page: pg, x: left + 150, y: yy + 42, size: 10.5 });
    else pg.drawLine({ start: { x: left + 60, y: yy + 40 }, end: { x: left + 150, y: yy + 40 }, thickness: 0.7, color: K.color(INK) });
    for (const [lx, label] of [[right - 140, 'מנכ"ל'], [left + 20, 'סמנכ"ל כספים']]) {
      pg.drawLine({ start: { x: lx, y: yy }, end: { x: lx + 140, y: yy }, thickness: 0.7, color: K.color(INK) });
      T(label, { page: pg, x: lx + 70, y: yy - 14, size: 10.5, align: 'center' });
    }
  };
  return { page, y, T, right, left, sign, fit: (s, size, max) => fit(f.regular, s, size, max) };
}

/** המכתב לבד — ‎Buffer‎ */
async function pdf(d) {
  const doc = await K.L().PDFDocument.create();
  doc.setTitle(`הוראת העברה — ${d.supplier?.name ?? ''}`);
  const f = await K.fonts(doc);
  const r = await draw(doc, f, d);
  let { y } = r;
  if (d.details) {
    r.T('3', { x: r.right + 4, y, font: f.bold, align: 'left' });
    r.T(r.fit(`פרטים: ${d.details}`, 11.5, r.right - r.left - 18), { x: r.right - 18, y });
    y -= 22;
  }
  r.sign();
  return Buffer.from(await doc.save());
}

// ---------------------------------------------------------------------------
// מהלוח: החלון ← ה-PDF
// ---------------------------------------------------------------------------

function rowOf(ref) {
  const row = D.get('SELECT ref, company, type, docno, stage, data FROM payment_items WHERE org_id = ? AND ref = ?', ORG, String(ref ?? ''));
  return row ? { ...row, it: parse(row.data) } : null;
}

function check(actor, row) {
  if (!ToPayment.allowed(actor)) throw new LetterError('רק מחלקת כספים, ההנהלה ומנהל המערכת מכינים הוראת העברה', { status: 403 });
  if (!row) throw new LetterError('השורה לא נמצאה בלוח התשלומים — לרענן את הלוח', { status: 404 });
}

const prefOf = (userId, company) => (D.userPrefs(userId)?.[ToPayment.PREF] ?? {})[company] ?? {};

/**
 * חשבון הבנק של הספק — **רק מכרטיס הספק בפריוריטי** (מקור האמת היחיד — הוחלט 07.12.26: "כדי שלא יהיה בלבול"). נקרא מחדש
 * מפריוריטי בכל פתיחה (‎SupplierCards.read‎); נכשל — מה שנשמר. ‎{ bank, card, at, fresh }‎.
 */
async function supplierBankOf(company, code) {
  let card = null;
  let fresh = false;
  if (code) {
    card = await SupplierCards.read(company, code).catch(() => null);
    fresh = Boolean(card);
    if (!card) card = SupplierCards.get(company, code);
  }
  return { bank: SupplierCards.mainBank(card) ?? null, card, at: card?.at ?? '', fresh };
}

const NO_BANK = 'אין חשבון בנק בכרטיס הספק בפריוריטי (ספקים - כספים ← חשבונות בנק). מעדכנים בכרטיס — ואז מפיקים.';

/**
 * החלון: ‎{ company, supplier, approved, pct, supplierBank, bankFrom, blocked, banks: { list, cashname, asked }, date, details, preparedBy }‎.
 * ‎banks‎ — החשבונות של החברה שמהם יוצאות העברות; ברירת המחדל — האחרון שנבחר בחברה. כשיש יותר מאחד ועוד לא נבחר — ‎asked‎ (לבחור).
 */
async function options(actor, ref) {
  const row = rowOf(ref);
  check(actor, row);
  const sup = row.it.supplier ?? {};
  const sb = await supplierBankOf(row.company, sup.code);
  let list = [];
  try { list = await Priority.paymentBanks(row.company, 'bt'); } catch (err) { console.error(`[משימון] הוראת העברה — חשבונות הבנק ב-${row.company}:`, err.message); }
  const last = prefOf(actor.id, row.company).bt ?? '';
  const draft = ToPayment.made()[row.ref];
  const chosen = draft?.cashname || last;
  const pct = sb.card?.wtax === null || sb.card?.wtax === undefined || sb.card?.wtax === '' ? 0 : Number(sb.card.wtax);
  return {
    ref: row.ref, company: row.company, companyName: companyOf(row.company).name, supplier: { code: sup.code ?? '', name: sup.name ?? '' }, docno: row.docno,
    approved: round2(draft?.amount ?? row.it.amount ?? 0), pct,
    supplierBank: sb.bank, bankFrom: sb.card ? { at: sb.at, fresh: sb.fresh } : null, blocked: sb.bank?.account ? '' : NO_BANK,
    banks: { list: list.map(({ cashname, des }) => ({ cashname, des })), cashname: chosen || (list.length === 1 ? list[0].cashname : ''), asked: !chosen && list.length > 1 },
    date: today(), details: ToPayment.detailsOf('bt', sup.name || sup.code), preparedBy: actor.name ?? ''
  };
}

/** הבנק שנבחר — ברירת המחדל לפעם הבאה בחברה (כמו ב"העברה", ‎paymentPrefs‎) */
function rememberBank(userId, company, cashname) {
  if (!cashname) return;
  const all = D.userPrefs(userId)?.[ToPayment.PREF] ?? {};
  all[company] = { ...(all[company] ?? {}), bt: String(cashname) };
  D.setUserPref(userId, ToPayment.PREF, all);
}

/**
 * ה-PDF: ‎b‎ — מה שבחלון: ‎{ ref, approved, pct, cashname, cashdes, date, details, preparedBy }‎. חשבון הספק — מהכרטיס בלבד (לא מהחלון);
 * אין בכרטיס — 409. ‎{ buf, fileName, approved, pct, wtax, net }‎.
 */
async function build(actor, b = {}) {
  const row = rowOf(b.ref);
  check(actor, row);
  const approved = Number(b.approved);
  if (!(approved > 0)) throw new LetterError('הסכום המאושר לתשלום חסר', { status: 400 });
  const pct = Number(b.pct) || 0;
  if (pct < 0 || pct > 100) throw new LetterError('אחוז הניכוי לא תקין', { status: 400 });
  if (!b.cashname) throw new LetterError('לבחור מאיזה בנק יוצאת ההעברה', { status: 400 });
  const sup = row.it.supplier ?? {};
  const card = SupplierCards.get(row.company, sup.code) ?? await SupplierCards.read(row.company, sup.code).catch(() => null);
  const sb = SupplierCards.mainBank(card);
  if (!sb?.account) throw new LetterError(NO_BANK, { status: 409 });
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date ?? '')) ? b.date : today();
  const ours = ourAccount(b.cashdes, b.cashname);
  const m = calc(approved, pct);
  const buf = await pdf({
    company: companyOf(row.company), bank: ours.bank, ourAccount: ours.account, date, ...m,
    supplier: { name: sup.name || sup.code, code: sup.code }, supplierBank: { bank: sb.bank, bankName: sb.bankName ?? '', branch: sb.branch, account: sb.account },
    details: String(b.details ?? '').slice(0, 120), preparedBy: String(b.preparedBy ?? actor.name ?? '').slice(0, 40), kind: 'bt'
  });
  rememberBank(actor.id, row.company, b.cashname);
  console.log(`[משימון] הוראת העברה — ${row.ref}: ${m.net} (משתמש ${actor.id})`);
  return { buf, fileName: `הוראת העברה — ${sup.name || sup.code} — ${dmy(date)}.pdf`, ...m };
}

/**
 * 🏦 הספקים בלוח (לפי הסינון — בדרך כלל "ממתין לתשלום") שאין להם חשבון בנק בכרטיס, או שהכרטיס עוד לא נקרא — כדי להשלים בפריוריטי
 * ("צריך למלא את כל המחזוריים", 07.12.26). ‎items‎ — השורות של ‎Payments.report‎. הרבים ראשונים.
 * ‎[{ company, companyName, code, name, reason, rows, total, link }]‎.
 */
function missingBanks(items) {
  const m = new Map();
  for (const i of items ?? []) {
    const code = i.supplier?.code;
    if (!code) continue;
    const card = SupplierCards.get(i.company, code);
    if (SupplierCards.mainBank(card)?.account) continue;
    const k = `${i.company}:${code}`;
    if (!m.has(k)) {
      m.set(k, { company: i.company, companyName: companyOf(i.company).name, code, name: i.supplier.name ?? '', reason: card ? 'אין חשבון בנק בכרטיס' : 'הכרטיס עוד לא נקרא',
        rows: 0, total: 0, link: Priority.docLink(i.company, 'FNCSUP', code) });
    }
    const x = m.get(k);
    x.rows += 1;
    x.total = round2(x.total + (Number(i.amount) || 0));
  }
  return [...m.values()].sort((a, b) => b.rows - a.rows || b.total - a.total);
}

module.exports = { missingBanks, inWords, ourAccount, calc, companyOf, logoFor, draw, pdf, options, build, supplierBankOf, LetterError, NO_BANK, A4 };
