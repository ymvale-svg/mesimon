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
 *   • הפורמט זהה בכל החברות — רק הלוגו משתנה: מה שהועלה בהגדרות פריוריטי לחברה; אין — מה שנשמר בבוט ("לוגו <שם החברה>"); אין — שם בלבד.
 *   • הגופן — David (‎David Libre‎, רישיון OFL — הגרסה החופשית של David), כמו בטופס.
 *   • הבנק שלנו והחשבון — מחשבון הבנק שבוחרים (‎CASHDES‎: "לאומי 24332039 שוטף"); ברירת המחדל — האחרון שנבחר בחברה (כמו "העברה").
 *   • חשבון הספק — מכרטיס הספק בפריוריטי (מקור האמת), נקרא מחדש בכל פתיחה. אין בכרטיס — כותבים בחלון, ו"שמירה בכרטיס" שומרת
 *     אותו בכרטיס הספק בפריוריטי (16.12.26). IBAN — רק כשמסמנים "הוספת IBAN" (וגם הוא נשמר בכרטיס).
 *   • "לידי" — נכתב פעם אחת לכל חשבון שלנו, ונזכר (‎transfer_attn‎). "פרטי העברה" (סעיף 4) — תיאור המק"ט הראשון במסמך, מק"ט אחר
 *     מהרשימה או טקסט חופשי; מופיעים גם בנושא ההודעה למורשי החתימה.
 */
const fs = require('node:fs');
const path = require('node:path');
const D = require('../core').Db;
const K = require('../core').PdfKit;
const Priority = require('../integrations').Priority;
const Settings = require('./priority-settings');
const ToPayment = require('./to-payment');
const SupplierCards = require('./supplier-cards');
const CompanyData = require('./company-data');
const FinanceAudit = require('./finance-audit');
const Reports = require('../integrations').PriorityReports;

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

/**
 * הלוגו של החברה: מה שהועלה בהגדרות פריוריטי לחברה (‎Settings.logoOf‎); אין — מה שנשמר בבוט ("לוגו <שם החברה>", לפי השם).
 * אין גם שם — ‎null‎ (בלי ברירת המחדל של המודעות: מכתב של חברה אחרת)
 */
function logoFor(companyName, code = null) {
  const own = code ? Settings.logoOf(code) : null;
  if (own) return own.buf;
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

/**
 * ‎{ code, name, legal, vat, logo, address, phone }‎. ‎name‎ — השם הקצר מההגדרות (לתצוגה); ‎legal‎ — השם המלא, והח.פ., הכתובת
 * והטלפון — מפריוריטי ("פרטי חברה", ‎CompanyData‎ — 16.12.26: "תקרא את השם המלא מפריוריטי"); לא נקראו — מההגדרות (והשם + "בע"מ").
 */
function companyOf(code) {
  const c = Settings.companies().find((x) => x.code === code) ?? { code, name: code, vat: '' };
  const p = CompanyData.get(code) ?? {};
  const name = c.name || code;
  const legal = p.name || `${name}${/בע"?מ/.test(name) ? '' : ' בע"מ'}`;
  return { code, name, legal, vat: p.vat || c.vat || '', logo: logoFor(c.name, code), address: CompanyData.addressOf(p) || c.address || '', phone: p.phone || c.phone || '' };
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

const BOX = '#d9d9d9';

/**
 * המכתב — בדיוק בפורמט הטופס של אשל הירדן (07.12.26), זהה בכל החברות: לוגו, שם החברה וח.פ.; לכבוד / בנק / תאריך / לידי; הנדון: העברה בנקאית;
 * 1. הסכום, במילים, החשבון שלנו, חשבון הספק (לחן / בנק / סניף / ע"ש / IBAN); 2. פרוט לרישום בהנה"ח; 3. סוג הפעולה
 * ("עותק למשרדנו" שבטופס — הוסר); 4. פרטי העברה; הכין/ה, חתימות (מורשי החתימה ומנהל/ת הכספים; בלעדיהם — מנכ"ל ויו"ר); בתחתית — הכתובת והטלפון.
 * פקס — לא רלוונטי.
 * ‎d‎: ‎{ company: { name, vat, logo, address, phone }, bank, ourAccount, attn, date, approved, pct, wtax, net, supplier: { name, code },
 * supplierBank: { bank, bankName, branch, account, iban }, details, kind, preparedBy }‎
 */
async function draw(doc, f, d) {
  const page = doc.addPage(A4);
  const right = A4[0] - M - 14;
  const left = M + 14;
  const mid = A4[0] / 2;
  const T = (str, o) => K.text(page, String(str ?? ''), { size: 11.5, font: f.regular, color: INK, ...o });
  const U = (str, o) => {
    const w = T(str, o);
    const x0 = o.align === 'left' ? o.x : o.align === 'center' ? o.x - w / 2 : o.x - w;
    page.drawLine({ start: { x: x0, y: o.y - 2.5 }, end: { x: x0 + w, y: o.y - 2.5 }, thickness: 0.7, color: K.color(INK) });
    return w;
  };
  const line = (x1, x2, yy) => page.drawLine({ start: { x: x1, y: yy - 3 }, end: { x: x2, y: yy - 3 }, thickness: 0.6, color: K.color(INK) });
  /** תיבה אפורה שקצה הימני שלה ב-‎xr‎; מחזיר את הקצה השמאלי */
  const box = (xr, yy, w, str, o = {}) => {
    page.drawRectangle({ x: xr - w, y: yy - 5, width: w, height: 17, color: K.color(BOX) });
    const s = fit(o.font ?? f.regular, str ?? '', o.size ?? 11.5, w - 8);
    if (s) T(s, { x: xr - w / 2, y: yy, align: 'center', ...o });
    return xr - w;
  };
  /** תווית ואחריה (משמאל) תיבה; מחזיר את הקצה השמאלי של התיבה */
  const field = (xr, yy, label, w, str, o) => box(xr - T(label, { x: xr, y: yy }) - 6, yy, w, str, o);
  const company = d.company ?? {};
  const legal = company.legal || `${company.name ?? ''}${/בע"?מ/.test(company.name ?? '') ? '' : ' בע"מ'}`;

  let y = A4[1] - M;
  // ראש: לוגו, שם החברה, ח.פ.
  const img = company.logo ? await K.image(doc, company.logo) : null;
  if (img) {
    const h = 90;
    const w = Math.min(320, (img.width / img.height) * h);
    const hh = (w / img.width) * img.height;
    page.drawImage(img, { x: mid - w / 2, y: y - hh, width: w, height: hh });
    y -= hh + 34;
  } else {
    // 🏷️ (16.12.26) עם לוגו — בלי השם והח.פ. בבולד מתחתיו: נראו כמו חותמת של החברה ("החתימה מתחת ללוגו — לא במקום").
    // השם — בשורת החשבון שלנו ("ע"ש … בע"מ"). בלי לוגו — השם והח.פ. בראש
    y -= 6;
    T(fit(f.bold, company.name ? legal : '', 15, right - left), { x: mid, y, size: 15, font: f.bold, align: 'center' });
    y -= 16;
    if (company.vat) T(`ח.פ. ${company.vat}`, { x: mid, y, size: 11, font: f.bold, align: 'center' });
    y -= 34;
  }

  // לכבוד
  U('לכבוד', { x: right, y });
  y -= 20;
  T(`בנק: ${d.bank || ''}`, { x: right, y, font: f.bold });
  T(`תאריך: ${dmy(d.date)}`, { x: left + 40, y, align: 'left' });
  y -= 20;
  // ‎attn‎ — נכתב פעם אחת לכל חשבון שלנו, ונזכר (‎rememberAttn‎). אין — בלי השורה בכלל: בלי "לידי:" ובלי קו (16.12.26)
  if (d.attn) {
    const lw = T('לידי:', { x: right, y });
    T(fit(f.regular, d.attn, 11.5, 200), { x: right - lw - 8, y, font: f.bold });
    line(right - lw - 210, right - lw - 6, y);
    y -= 22;
  }
  T('א.ג.נ.,', { x: right, y });
  y -= 28;
  U(`הנדון: ${d.kind === 'ch' ? 'המחאה' : 'העברה בנקאית'}`, { x: mid, y, size: 13, font: f.bold, align: 'center' });
  y -= 30;

  const ind = right - 20;
  let n = 0;
  const num = (yy) => { n += 1; T(`.${n}`, { x: right, y: yy, font: f.bold }); };

  // 1. הסכום והחשבונות
  num(y);
  const xs = field(ind, y, 'נא להעביר סך של:', 120, money(d.net), { font: f.bold });
  T('ש"ח', { x: xs - 6, y });
  y -= 22;
  const xw = ind - T('במילים:', { x: ind, y }) - 6;
  box(xw, y, xw - left, `${inWords(d.net)}`);
  y -= 22;
  T(fit(f.regular, `מח-ן מס' ${d.ourAccount || ''} המנוהל בסניפכם ע"ש ${legal}`, 11.5, ind - left), { x: ind, y });
  y -= 22;
  const sb = d.supplierBank ?? null;
  let x = field(ind, y, 'לחן מספר:', 110, sb?.account ?? '', { font: f.bold });
  x = field(x - 14, y, 'בנק:', 46, sb?.bank ?? '', { font: f.bold });
  field(x - 14, y, 'סניף', 56, sb?.branch ?? '', { font: f.bold });
  y -= 22;
  const xn = ind - T('ע"ש', { x: ind, y }) - 6;
  box(xn, y, xn - left, d.supplier?.name ?? '', { font: f.bold });
  // IBAN (16.12.26) — רק כשסומן בחלון ("הוספת IBAN"); ברירת המחדל — מספר החשבון לבד, בלי שורת IBAN
  if (sb?.iban) {
    y -= 22;
    const xi = ind - T('IBAN:', { x: ind, y }) - 6;
    box(xi, y, 230, sb.iban.replace(/(.{4})(?=.)/g, '$1 '), { font: f.bold });
  }
  if (!sb?.account) { y -= 16; T('חשבון הבנק של הספק חסר — להשלים בחלון או בכרטיס הספק בפריוריטי', { x: ind, y, size: 9.5, color: '#a33333' }); }
  y -= 30;

  // 2. פרוט לרישום בהנה"ח (סעיף "עותק למשרדנו" שבטופס — הוסר, 07.12.26)
  num(y);
  U('פרוט התשלום לצורך רישום בהנה"ח:', { x: ind, y });
  y -= 24;
  const col = ind - 110;
  for (const [k, v, bold] of [['מאושר לתשלום', d.approved], ['ניכוי במקור', d.wtax], ['סה"כ להעברה', d.net, true]]) {
    T(k, { x: ind, y, font: bold ? f.bold : f.regular });
    const xb = box(col, y, 110, money(v ?? 0), { font: bold ? f.bold : f.regular });
    T('₪', { x: xb - 6, y });
    if (k === 'ניכוי במקור') field(xb - 40, y, 'אחוז', 46, d.pct ? `${d.pct}%` : '0%');
    y -= 24;
  }
  y -= 8;

  // 3. סוג הפעולה
  num(y);
  box(ind, y, 110, d.kind === 'ch' ? 'המחאה' : 'העברה', { font: f.bold });
  y -= 30;

  // 4. פרטי העברה (16.12.26) — מה שבחלון: תיאור המק"ט הראשון במסמך, מק"ט אחר מהרשימה או טקסט חופשי
  if (d.details) {
    num(y);
    const xd = ind - T('פרטי העברה:', { x: ind, y, font: f.bold }) - 8;
    T(fit(f.regular, d.details, 11.5, xd - left), { x: xd, y });
    y -= 30;
  }
  y -= 10;

  // הכין/ה וחתימות
  const pw = T('הכין/ה', { x: right, y });
  if (d.preparedBy) U(d.preparedBy, { x: right - pw - 10, y });
  else line(right - pw - 130, right - pw - 8, y);
  // חתימות: מורשי החתימה של החברה (בהגדרות), או מנכ"ל ויו"ר. חתם — החתימה מעל הקו, השם והתאריך מתחת
  const signers = d.signers?.length ? d.signers : [{ title: 'מנכ"ל' }, { title: 'יו"ר' }];
  // החתימה מעל הקו, והחותמת (אם יש) עליה
  const per = Math.min(3, signers.length);
  const slot = (right - left) / per;
  const lineW = Math.min(150, slot - 20);
  let ys = Math.min(y - 70, M + 120);
  for (let i = 0; i < signers.length; i += 1) {
    const s = signers[i];
    if (i && i % per === 0) ys -= 80;
    const cx = right - slot * (i % per) - slot / 2;
    // ✍️ חותמת החברה — מתחת לחתימה (חותמים על החותמת) (בסוף סבב החתימות: ‎transfer-sign.js‎ בוחר על מי)
    if (s.stamp) {
      const st = await K.image(doc, s.stamp).catch(() => null);
      if (st) {
        const w = Math.min(lineW * 0.85, 125);
        const h = (w / st.width) * st.height;
        page.drawImage(st, { x: cx - w / 2 + 10, y: ys + 4, width: w, height: h, opacity: 0.92 });
      }
    } else if (s.stampText) {
      // אין תמונת חותמת בהגדרות — חותמת מהשם וח.פ. של החברה, על החתימה
      const ink = '#1f3f8f';
      const w = Math.min(lineW, 150);
      const by = ys + 6;
      page.drawRectangle({ x: cx - w / 2, y: by, width: w, height: 34, borderColor: K.color(ink), borderWidth: 1.2, borderOpacity: 0.85 });
      T(fit(f.bold, s.stampText.name, 11, w - 8), { x: cx, y: by + 20, size: 11, font: f.bold, align: 'center', color: ink });
      if (s.stampText.vat) T(`ח.פ. ${s.stampText.vat}`, { x: cx, y: by + 7, size: 9.5, font: f.bold, align: 'center', color: ink });
    }
    if (s.sig) {
      const im = await K.image(doc, s.sig).catch(() => null);
      if (im) {
        const h = Math.min(44, (lineW / im.width) * im.height);
        const w = (h / im.height) * im.width;
        page.drawImage(im, { x: cx - w / 2, y: ys + 2, width: w, height: h });
      }
    }
    page.drawLine({ start: { x: cx - lineW / 2, y: ys }, end: { x: cx + lineW / 2, y: ys }, thickness: 0.7, color: K.color(INK) });
    // תפקיד כפול ("סמנכ"ל כספים ומשנה למנכ"ל", 10.12.26) — השני בשורה מתחת
    const roles = titleLines(s.title || s.name || '');
    roles.forEach((ln, k) => T(fit(f.regular, ln, 10.5, lineW + 10), { x: cx, y: ys - 14 - k * 13, size: 10.5, align: 'center' }));
    if (s.sig && s.name) T(fit(f.regular, `${s.name}${s.at ? ` · ${dmy(s.at)}` : ''}`, 9, lineW), { x: cx, y: ys - 26 - (roles.length - 1) * 13, size: 9, color: GRAY, align: 'center' });
  }

  // תחתית (16.12.26): השם המלא והח.פ. | הכתובת והטלפון
  const who = [company.name ? legal : '', company.vat ? `ח.פ. ${company.vat}` : ''].filter(Boolean).join(' ');
  const where = [company.address ? `כתובתנו: ${company.address}` : '', company.phone ? `טל: ${company.phone}` : ''].filter(Boolean).join('   ');
  const foot = [who, where].filter(Boolean);
  if (foot.length) {
    page.drawLine({ start: { x: left, y: M + 22 }, end: { x: right, y: M + 22 }, thickness: 0.5, color: K.color(GRAY) });
    T(fit(f.regular, foot.join('  |  '), 10, right - left), { x: mid, y: M + 8, size: 10, color: GRAY, align: 'center' });
  }
  return { page, y, sections: n };
}

/** התפקיד בקו החתימה: תפקיד כפול (" ו…" — "סמנכ"ל כספים ומשנה למנכ"ל") — בשתי שורות, השני מתחת */
function titleLines(title) {
  const m = /^(.+?)\s+(ו\S.*)$/.exec(String(title ?? '').trim());
  return m ? [m[1], m[2]] : [String(title ?? '')];
}

/** גופן David (‎David Libre‎) */
const letterFonts = (doc) => K.fonts(doc);   // גופן המסמכים — דוד (16.12.26)

/** המכתב לבד — ‎Buffer‎ */
async function pdf(d) {
  const doc = await K.L().PDFDocument.create();
  doc.setTitle(`הוראת העברה — ${d.supplier?.name ?? ''}`);
  await draw(doc, await letterFonts(doc), d);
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
async function supplierBankOf(company, code, now = Date.now()) {
  let card = null;
  let fresh = false;
  if (code) {
    // ⚡ (10.12.26) נקרא בדקות האחרונות (פתיחה קודמת, או המילוי ברקע של הלוח) — בלי לחכות שוב ל-Web SDK
    const kept = SupplierCards.get(company, code);
    if (kept?.at && now - Date.parse(kept.at) < CARD_FRESH_MS) return { bank: SupplierCards.mainBank(kept) ?? null, card: kept, at: kept.at, fresh: false };
    card = await SupplierCards.read(company, code).catch(() => null);
    fresh = Boolean(card);
    if (!card) card = kept;
  }
  return { bank: SupplierCards.mainBank(card) ?? null, card, at: card?.at ?? '', fresh };
}

/** כרטיס שנקרא לפני פחות מזה — לא נקרא שוב בפתיחת החלון */
const CARD_FRESH_MS = 10 * 60 * 1000;
/** החשבונות של החברה שמהם יוצאות העברות — כמעט לא משתנים: שמורים בזיכרון חצי שעה (‎{ [company]: { list, at } }‎) */
const BANKS_MS = 30 * 60 * 1000;
const banksMemo = new Map();
async function companyBanks(company, now = Date.now()) {
  const m = banksMemo.get(company);
  if (m && now - m.at < BANKS_MS) return m.list;
  const list = await Priority.paymentBanks(company, 'bt');
  if (list?.length) banksMemo.set(company, { list, at: now });
  return list ?? [];
}

const NO_BANK = 'אין חשבון בנק בכרטיס הספק בפריוריטי — לכתוב בחלון (בנק, סניף, חשבון) ולשמור בכרטיס, או לעדכן בכרטיס הספק.';

// ---------------------------------------------------------------------------
// ✉️ "לידי" — לכל חשבון שלנו (16.12.26: "כתיבה של פעם אחת בשיוך לחשבון בנק — ברירת מחדל לפעמים הבאות")
// ---------------------------------------------------------------------------

const ATTN_KEY = 'transfer_attn';   // { "חברה:חשבון": "שם" }
const attnAll = () => D.getSetting(ATTN_KEY, {}) ?? {};
/** ‎{ [cashname]: שם }‎ — של החברה */
function attnOf(company) {
  const out = {};
  for (const [k, v] of Object.entries(attnAll())) if (k.startsWith(`${company}:`)) out[k.slice(company.length + 1)] = v;
  return out;
}
function rememberAttn(company, cashname, attn) {
  if (!cashname) return;
  const map = attnAll();
  const k = `${company}:${cashname}`;
  const v = String(attn ?? '').trim().slice(0, 60);
  if ((map[k] ?? '') === v) return;
  if (v) map[k] = v; else delete map[k];
  D.setSetting(ATTN_KEY, map);
}

const digits = (v) => String(v ?? '').replace(/\D/g, '');
const ibanOf = (v) => String(v ?? '').replace(/\s+/g, '').toUpperCase();
/** IBAN תקין: שתי אותיות, ספרות ביקורת (מודולו 97) ועוד 11–30 תווים; ישראלי — ‎IL‎ ו-23 תווים */
function validIban(v) {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(v) || (v.startsWith('IL') && v.length !== 23)) return false;
  let r = 0;
  for (const ch of `${v.slice(4)}${v.slice(0, 4)}`) for (const d of String(parseInt(ch, 36))) r = (r * 10 + Number(d)) % 97;
  return r === 1;
}

/** 🧾 המק"טים של המסמך (‎Priority.payDocParts‎) — ל"פרטי העברה"; תקלה — רשימה ריקה */
async function partsOf(row) {
  try { return await Priority.payDocParts(row.company, row.type, row.docno); } catch (err) {
    console.error(`[משימון] הוראת העברה — המק"טים של ${row.docno}:`, err.message);
    return [];
  }
}
/** ברירת המחדל ל"פרטי העברה": תיאור המק"ט הראשון במסמך; אין — "העברה ל<ספק>" */
const detailsDefault = (parts, sup) => String(parts[0]?.des ?? '').slice(0, 120) || ToPayment.detailsOf('bt', sup.name || sup.code);

/**
 * החלון: ‎{ company, supplier, approved, pct, supplierBank, bankFrom, blocked, banks: { list, cashname, asked }, date, details, preparedBy }‎.
 * ‎banks‎ — החשבונות של החברה שמהם יוצאות העברות; ברירת המחדל — האחרון שנבחר בחברה. כשיש יותר מאחד ועוד לא נבחר — ‎asked‎ (לבחור).
 */
async function options(actor, ref) {
  const row = rowOf(ref);
  check(actor, row);
  const sup = row.it.supplier ?? {};
  CompanyData.ensure(row.company);   // 🏢 ברקע — שהמכתב יצא עם השם המלא מפריוריטי בלי לחכות
  // ⚡ שתי הקריאות לפריוריטי במקביל (עד 10.12.26 — אחת אחרי השנייה)
  const [sb, list, parts] = await Promise.all([
    supplierBankOf(row.company, sup.code),
    companyBanks(row.company).catch((err) => { console.error(`[משימון] הוראת העברה — חשבונות הבנק ב-${row.company}:`, err.message); return []; }),
    partsOf(row)
  ]);
  const last = prefOf(actor.id, row.company).bt ?? '';
  const draft = ToPayment.made()[row.ref];
  const chosen = draft?.cashname || last;
  const pct = sb.card?.wtax === null || sb.card?.wtax === undefined || sb.card?.wtax === '' ? 0 : Number(sb.card.wtax);
  return {
    ref: row.ref, company: row.company, companyName: companyOf(row.company).name, supplier: { code: sup.code ?? '', name: sup.name ?? '' }, docno: row.docno,
    approved: round2(draft?.amount ?? row.it.amount ?? 0), pct,
    // ✏️ (16.12.26) אין חשבון בכרטיס — לא חוסם: כותבים בחלון, ו"שמירה בכרטיס" (‎canSaveBank‎ — חברה פתוחה לכתיבה) שומרת בפריוריטי
    supplierBank: sb.bank, bankFrom: sb.card ? { at: sb.at, fresh: sb.fresh } : null, missing: sb.bank?.account ? '' : NO_BANK, blocked: '',
    canSaveBank: Boolean(sup.code) && Priority.allowed().includes(row.company) && Reports.available(),
    banks: { list: list.map(({ cashname, des }) => ({ cashname, des })), cashname: chosen || (list.length === 1 ? list[0].cashname : ''), asked: !chosen && list.length > 1 },
    attn: attnOf(row.company), parts,
    date: today(), details: detailsDefault(parts, sup), preparedBy: actor.name ?? ''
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
async function prepare(actor, b = {}) {
  const row = rowOf(b.ref);
  check(actor, row);
  const approved = Number(b.approved);
  if (!(approved > 0)) throw new LetterError('הסכום המאושר לתשלום חסר', { status: 400 });
  const pct = Number(b.pct) || 0;
  if (pct < 0 || pct > 100) throw new LetterError('אחוז הניכוי לא תקין', { status: 400 });
  if (!b.cashname) throw new LetterError('לבחור מאיזה בנק יוצאת ההעברה', { status: 400 });
  const sup = row.it.supplier ?? {};
  const card = SupplierCards.get(row.company, sup.code) ?? await SupplierCards.read(row.company, sup.code).catch(() => null);
  // החשבון מהכרטיס; אין בכרטיס — מה שנכתב בחלון (‎b.supplierBank‎, 16.12.26)
  const typed = { bank: digits(b.supplierBank?.bank), branch: digits(b.supplierBank?.branch), account: digits(b.supplierBank?.account) };
  const sb = SupplierCards.mainBank(card)?.account ? SupplierCards.mainBank(card) : typed.account ? typed : null;
  if (!sb?.account) throw new LetterError(NO_BANK, { status: 409 });
  if (!sb.bank || !sb.branch) throw new LetterError('חסרים בנק או סניף בחשבון של הספק', { status: 400 });
  // IBAN — רק כשסומן; מה שנכתב, ובלי — מהכרטיס
  const useIban = Boolean(b.useIban || ibanOf(b.iban));
  const iban = useIban ? ibanOf(b.iban) || ibanOf(sb.iban) : '';
  if (useIban && !validIban(iban)) throw new LetterError('ה-IBAN לא תקין (בישראל: IL ועוד 21 ספרות)', { status: 400 });
  const date = /^\d{4}-\d{2}-\d{2}$/.test(String(b.date ?? '')) ? b.date : today();
  const ours = ourAccount(b.cashdes, b.cashname);
  const m = calc(approved, pct);
  const d = {
    bank: ours.bank, ourAccount: ours.account, attn: String(b.attn ?? '').trim().slice(0, 60), date, ...m,
    supplier: { name: sup.name || sup.code, code: sup.code },
    supplierBank: { bank: sb.bank, bankName: sb.bankName ?? '', branch: sb.branch, account: sb.account, iban },
    details: String(b.details ?? '').trim().slice(0, 120), preparedBy: String(b.preparedBy ?? actor.name ?? '').slice(0, 40), kind: 'bt'
  };
  rememberBank(actor.id, row.company, b.cashname);
  rememberAttn(row.company, b.cashname, d.attn);
  return { row, d, m, fileName: `הוראת העברה — ${sup.name || sup.code} — ${dmy(date)}.pdf` };
}

/**
 * ✏️ "שמירה בכרטיס הספק" מהחלון (16.12.26): ‎b = { ref, bank, branch, account, iban }‎ ← חשבונות הבנק בכרטיס הספק בפריוריטי.
 * ‎{ supplierBank, added, updated }‎ — החשבון כפי שנקרא מחדש מהכרטיס.
 */
async function saveSupplierBank(actor, b = {}) {
  // 🧾 שינוי חשבון בנק של ספק — ביומן הפעולות הכספיות, גם כשנכשל (החשבון ממוסך)
  const audit = { actor, action: 'supplier-bank', company: '', supplier: '', ref: String(b?.ref ?? ''), account: digits(b?.account) };
  try {
    const r = await saveSupplierBankNow(actor, b, audit);
    FinanceAudit.record({ ...audit, doc: r.added ? 'נוסף' : r.updated ? 'עודכן' : 'כבר היה' });
    return r;
  } catch (err) {
    FinanceAudit.record({ ...audit, error: err });
    throw err;
  }
}

async function saveSupplierBankNow(actor, b, audit) {
  const row = rowOf(b.ref);
  audit.company = row?.company ?? '';
  audit.supplier = row?.it?.supplier?.code ?? '';
  check(actor, row);
  const sup = row.it.supplier ?? {};
  if (!sup.code) throw new LetterError('לשורה אין קוד ספק', { status: 400 });
  const x = { bank: digits(b.bank), branch: digits(b.branch), account: digits(b.account), iban: ibanOf(b.iban) };
  if (!x.bank || !x.branch || !x.account) throw new LetterError('למלא בנק, סניף ומספר חשבון', { status: 400 });
  if (x.iban && !validIban(x.iban)) throw new LetterError('ה-IBAN לא תקין (בישראל: IL ועוד 21 ספרות)', { status: 400 });
  if (!Priority.allowed().includes(row.company)) throw new LetterError('החברה אינה פתוחה לכתיבה בפריוריטי — מעדכנים בכרטיס הספק', { status: 409 });
  let r;
  try { r = await SupplierCards.saveBank(row.company, sup.code, x); } catch (err) {
    console.error(`[משימון] הוראת העברה — שמירת חשבון בכרטיס ${sup.code} ב-${row.company}:`, err.message);
    throw new LetterError(`לא נשמר בכרטיס הספק בפריוריטי: ${err.message}`, { status: 502 });
  }
  const saved = (r.card?.banks ?? []).find((y) => y.account === x.account) ?? SupplierCards.mainBank(r.card) ?? x;
  console.log(`[משימון] הוראת העברה — חשבון בנק ${r.added ? 'נוסף' : r.updated ? 'עודכן' : 'כבר היה'} בכרטיס ${sup.code} ב-${row.company} (משתמש ${actor.id})`);
  return { supplierBank: saved, added: r.added, updated: r.updated };
}

/** המכתב מנתונים שנשמרו (‎prepare‎) — עם הלוגו והפרטים העדכניים של החברה, והחתימות (‎signers: [{ title, name, sig, at }]‎) */
async function render(company, d, signers = null) {
  await CompanyData.ensure(company);
  return pdf({ ...d, company: companyOf(company), ...(signers ? { signers } : {}) });
}

async function build(actor, b = {}) {
  const { row, d, m, fileName } = await prepare(actor, b);
  const buf = await render(row.company, d, defaultSigners(row.company));
  console.log(`[משימון] הוראת העברה — ${row.ref}: ${m.net} (משתמש ${actor.id})`);
  return { buf, fileName, ...m };
}

/** קווי החתימה לפי מורשי החתימה של החברה (בלי חתימות) — ‎null‎ כשלא הוגדרו (מנכ"ל ויו"ר) */
function defaultSigners(company) {
  const c = Settings.companies().find((x) => x.code === company);
  if (!c?.signers?.length) return null;
  const fin = financeManager();
  return [...c.signers.map((x) => ({ title: x.title || D.get('SELECT full_name FROM users WHERE id = ?', x.userId)?.full_name || '' })),
    ...(fin && !c.signers.some((x) => !x.ext && Number(x.userId) === fin.id) ? [{ title: FINANCE_TITLE }] : [])];
}

/**
 * 💰 מנהל/ת מחלקת הכספים (10.12.26: "לכל הוראת תשלום צריכה להיות חתימה של מנהל מחלקת כספים — לא חוסמת"): המנהל/ת של המחלקה
 * "כספים" (המחלקה הפעילה ששמה כולל "כספים"; כמה — העליונה). ‎{ id, name }‎ או ‎null‎
 */
const FINANCE_TITLE = 'מנהל/ת מחלקת כספים';
function financeManager() {
  const r = D.get(`SELECT u.id, u.full_name FROM departments d JOIN users u ON u.id = d.manager_user_id
    WHERE d.status = 'active' AND d.name LIKE '%כספים%' AND u.status = 'active' ORDER BY (d.parent_id IS NULL) DESC, d.id LIMIT 1`);
  return r ? { id: r.id, name: r.full_name } : null;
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

module.exports = { prepare, render, saveSupplierBank, attnOf, ATTN_KEY, detailsDefault, validIban, defaultSigners, financeManager, FINANCE_TITLE, titleLines, dmy, money, rowOf, letterFonts, missingBanks, inWords, ourAccount, calc, companyOf, logoFor, draw, pdf, options, build, supplierBankOf, companyBanks, CARD_FRESH_MS, _clearBanks: () => banksMemo.clear(), LetterError, NO_BANK, A4 };
