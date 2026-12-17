'use strict';
/**
 * ✅ "שולם" בלוח התשלומים (16.12.26, ישראל): **כל תשלום שיצא לספק**, ולא רק מה שהתחיל במסמך בלוח: העברות והמחאות (מהדוח
 * "תשלומים לספקים — פירוט", ‎supplier_payments‎, מתחילת 2026) והוראות קבע — **כל** "הת" בכרטיסי הספקים, גם מה שכבר הותאם
 * לחשבונית (‎standing_payments‎).
 *   • **האסמכתא בבנק** — מדפי הבנק (‎bank_debits‎): כל העברה והוראת קבע מוצמדת לשורת החובה שלה (אותו סכום, עד 3 ימים לפני
 *     ו-10 אחרי; הוראת קבע — קודם לפי האסמכתא שבכרטיס הספק). המחאה — נפרעה / טרם נפרעה (‎bank_checks‎).
 * החליף את הלשונית "שולם" (120 יום, רשימה של מסמכים) — עכשיו אריח רביעי בלוח, ליד "טרם שולם · לתשלום ב-15 · הכל".
 *
 *   • **חלוקה לחודשים — לפי תאריך התשלום בפועל.** האריח — החודש הנוכחי (אין בו — האחרון שיש), לחיצה — חודש אחורה.
 *   • **חיפוש** (ספק, מספר תשלום, מספר צ'ק, מספר מסמך, סכום) — **על כל החודשים**, והתוצאה מחולקת לחודשים.
 *   • **סינון** — חברה, פרויקט, יוזם, אמצעי תשלום.
 *   • **פרויקט, יוזם וסכום לפני מע"מ** — מהמסמכים בלוח ששויכו לתשלום (‎payment_items.payment_ref‎). אין מסמך (הוראת קבע, העברה
 *     בלי מסמך) — "—". לפני מע"מ — לפי היחס במסמכים (תשלום עם ניכוי במקור — לפי הסכום הכולל), לא מנחשים 18%.
 *   • **מי רואה** — אותה חלוקה של הלוח (‎Payments.viewer‎): הנהלה וכספים — הכל; מנהל פרויקט — הפרויקטים של המחלקות שמתחתיו
 *     (מנהל "ביצוע" — כל האתרים, מנהל אתר — רק שלו); מנהל מחלקה — מה שהמחלקה יזמה; עובד — מה שיזם. תשלום בלי מסמך משויך — רק
 *     הנהלה וכספים (אין דרך לדעת של מי הוא).
 *   • **פרטי ההעברה** (חשבון הבנק של הספק, הוראת ההעברה החתומה) — רק למי שמורשה לתשלומים (‎ToPayment.allowed‎).
 *     גם מהשורה בדף הבנק — חשבון החברה, שם הבנק והתיאור: לשאר רק התאריך והאסמכתא (‎bankFor‎).
 *
 * קריאה בלבד — מהמסד; הנתונים נקראים פעם ביום עם הרענון של הלוח.
 */
const D = require('../core').Db;
const Xlsx = require('../core').XlsxWrite;
const Settings = require('./priority-settings');
const Payments = require('./payments');
const ToPayment = require('./to-payment');
const SupplierPayments = require('./supplier-payments');
const SupplierCards = require('./supplier-cards');

const ORG = 1;
const ILS = 'ש"ח';
const VAT = 0.18;
const KIND_LABEL = { BT: 'העברה', CH: 'המחאה', ST: 'הוראת קבע' };   // הוראת קבע — כל "הת" בכרטיס הספק (גם חיוב ישיר)
const TYPE_LABEL = { receipt: 'קבלת סחורה', partial: 'חשבון חלקי', deal: 'חשבון עסקה', invoice: 'חשבונית ספק' };

const round2 = (v) => Math.round(v * 100) / 100;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const json = (s, fb) => { try { return JSON.parse(s); } catch { return fb; } };
const clean = (v) => String(v ?? '').trim();
const uniq = (xs) => [...new Set(xs.filter(Boolean))];
const companyName = (c) => Settings.companies().find((x) => x.code === c)?.name ?? c;
const todayIL = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' });

/** המסמכים בלוח ששולמו בכל תשלום: ‎Map('חברה המשלמת:מספר תשלום' → [מסמך])‎. הצעה ("נראה ששולם — לבדיקה") — לא */
function docsByPayment() {
  const out = new Map();
  for (const r of D.all("SELECT ref, company, type, docno, stage, payment_ref, paid_info, data FROM payment_items WHERE org_id = ? AND payment_ref <> '' AND stage <> 'cancelled'", ORG)) {
    const info = json(r.paid_info, {});
    if (info.suggest) continue;
    const d = json(r.data, {});
    const payer = info.via || info.payer || r.company;   // 🏦 שולם מחשבון אשל — התשלום בחברה המשלמת
    const doc = {
      ref: r.ref, company: r.company, type: r.type, docno: r.docno, booknum: clean(d.booknum),
      project: d.project ?? {}, owners: d.owners ?? [], initiator: d.initiator ?? '', initiatorName: d.initiatorName || d.initiator || '',
      supplier: d.supplier ?? {}, currency: d.currency || ILS, total: num(d.total ?? d.amount), amount: num(d.amount),
      beforeVat: d.beforeVat === undefined || d.beforeVat === null || d.beforeVat === '' ? null : num(d.beforeVat)
    };
    for (const p of String(r.payment_ref).split(',').map(clean).filter(Boolean)) {
      const k = `${payer}:${p}`;
      if (!out.has(k)) out.set(k, []);
      if (!out.get(k).some((x) => x.ref === doc.ref)) out.get(k).push(doc);
    }
  }
  return out;
}

/** לפני מע"מ — לפי היחס במסמכים (בשקלים). בלי מסמך — ‎null‎ ("—") */
function beforeVatOf(gross, docs) {
  const ils = docs.filter((d) => d.currency === ILS && d.amount);
  if (!ils.length || !gross) return null;
  const tot = ils.reduce((s, d) => s + d.amount, 0);
  const bv = ils.reduce((s, d) => s + (d.beforeVat !== null && d.total ? d.beforeVat * (d.amount / d.total) : d.amount / (1 + VAT)), 0);
  return tot ? round2(gross * (bv / tot)) : null;
}

/**
 * 🏦 השורה בדף הבנק של כל תשלום (העברה / הוראת קבע): אותו סכום (מה שיצא בפועל — אחרי הניכוי), מ-3 ימים לפני ועד 10 אחרי;
 * הוראת קבע — קודם שורה עם אותה אסמכתא. כל שורה בבנק — לתשלום אחד (הקרוב בתאריך קודם). ‎(p) → שורה | null‎
 */
const BANK_BEFORE = 3;
const BANK_AFTER = 10;
const dayN = (d) => Date.parse(`${d}T12:00:00Z`) / 86400000;
const refKey = (r) => String(r ?? '').replace(/\D/g, '').replace(/^0+/, '');
function bankMatcher(payments) {
  const lines = D.all("SELECT rowid AS id, company, account, bank_name, line_date, details, amount, ref FROM bank_debits WHERE check_no = ''");
  if (!lines.length) return () => null;
  const byAmt = new Map();
  for (const l of lines) { const k = `${l.company}:${round2(l.amount).toFixed(2)}`; if (!byAmt.has(k)) byAmt.set(k, []); byAmt.get(k).push(l); }
  const used = new Set();
  const out = new Map();
  const want = payments.filter((p) => p.kind === 'BT' || p.kind === 'ST').map((p) => ({ p, amt: round2(num(p.net) || num(p.gross)) }));
  // הוראות קבע עם אסמכתא — קודם (הן הכי ודאיות), אחר כך לפי התאריך
  want.sort((a, b) => (b.p.kind === 'ST' && b.p.bank_ref ? 1 : 0) - (a.p.kind === 'ST' && a.p.bank_ref ? 1 : 0) || a.p.pay_date.localeCompare(b.p.pay_date));
  for (const { p, amt } of want) {
    const cands = (byAmt.get(`${p.company}:${amt.toFixed(2)}`) ?? []).filter((l) => !used.has(l.id) && dayN(l.line_date) - dayN(p.pay_date) >= -BANK_BEFORE && dayN(l.line_date) - dayN(p.pay_date) <= BANK_AFTER);
    if (!cands.length) continue;
    const rk = p.kind === 'ST' ? refKey(p.bank_ref) : '';
    cands.sort((a, b) => (rk ? (refKey(b.ref) === rk) - (refKey(a.ref) === rk) : 0) || Math.abs(dayN(a.line_date) - dayN(p.pay_date)) - Math.abs(dayN(b.line_date) - dayN(p.pay_date)));
    used.add(cands[0].id);
    out.set(`${p.company}:${p.kind}:${p.ref}`, cands[0]);
  }
  return (p) => out.get(`${p.company}:${p.kind}:${p.ref}`) ?? null;
}

/** כל התשלומים (לפני הרשאות): ‎[{ key, company, ref, kind, checkNo, cleared, clearedOn, date, month, supplier, gross, wtax, net, beforeVat, docs, projects, initiators }]‎ */
function allPayments() {
  const names = new Map(D.all('SELECT company, supname, des FROM priority_suppliers').map((r) => [`${r.company}:${r.supname}`, r.des]));
  const byPay = docsByPayment();
  const from = SupplierPayments.FROM;
  const rows = [
    ...D.all('SELECT company, ref, supname, kind, check_no, gross, wtax, net, pay_date, cleared, cleared_on FROM supplier_payments WHERE pay_date >= ?', from)
      .map((p) => ({ ...p, supdes: '' })),
    // 🔁 הוראות קבע — כל "הת" בכרטיסי הספקים, גם מה שכבר הותאם לחשבונית (16.12.26)
    ...D.all('SELECT company, ref, supname, supdes, amount, pay_date, bank_ref FROM standing_payments WHERE pay_date >= ?', from)
      .map((p) => ({ ...p, kind: 'ST', check_no: '', gross: p.amount, wtax: 0, net: p.amount, cleared: null, cleared_on: '' }))
  ];
  const bank = bankMatcher(rows);
  return rows.filter((p) => p.pay_date && num(p.gross) > 0).map((p) => {
    const docs = byPay.get(`${p.company}:${p.ref}`) ?? [];
    const bl = bank(p);
    const supName = names.get(`${p.company}:${p.supname}`) || clean(p.supdes) || docs.find((d) => d.supplier?.name)?.supplier.name || p.supname;
    return {
      key: `${p.company}:${p.kind}:${p.ref}`, company: p.company, companyName: companyName(p.company), ref: p.ref, kind: p.kind, kindLabel: KIND_LABEL[p.kind] ?? p.kind,
      checkNo: p.kind === 'CH' ? clean(p.check_no) : '', cleared: p.kind === 'CH' && p.cleared !== null && p.cleared !== undefined ? Boolean(p.cleared) : null, clearedOn: p.cleared_on || '',
      date: p.pay_date, month: p.pay_date.slice(0, 7), supplier: { code: p.supname, name: supName },
      gross: round2(num(p.gross)), wtax: round2(num(p.wtax)), net: round2(num(p.net) || num(p.gross)), beforeVat: beforeVatOf(num(p.gross), docs),
      bank: bl ? { date: bl.line_date, ref: bl.ref, account: bl.account, bankName: bl.bank_name, details: bl.details } : null,
      docs: docs.map((d) => ({ ref: d.ref, company: d.company, type: d.type, typeLabel: TYPE_LABEL[d.type] ?? d.type, docno: d.docno, booknum: d.booknum, project: clean(d.project?.name) || clean(d.project?.code), initiator: d.initiatorName })),
      projects: uniq(docs.map((d) => clean(d.project?.name) || clean(d.project?.code))), initiators: uniq(docs.map((d) => d.initiatorName)),
      _docs: docs
    };
  });
}

/** מה העובד רואה: הנהלה וכספים — כל תשלום בחברות שלהם; כל השאר — רק תשלום ששילם מסמך שהם רואים בלוח */
function visibleTo(actor, list) {
  const v = Payments.viewer(actor);
  return list.filter((p) => (v.all ? v.companies.includes(p.company) || p._docs.some((d) => v.companies.includes(d.company)) : p._docs.some(v.sees)));
}

const digits = (s) => String(s ?? '').replace(/[^\d.]/g, '');
/** החיפוש: כל מילה צריכה להופיע — בספק, במספר התשלום / הצ'ק, במסמך, בפרויקט, ביוזם; מספר — גם סכום (עד ₪1) */
function matches(p, q) {
  const words = clean(q).toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = [p.supplier.name, p.supplier.code, p.ref, p.checkNo, p.bank?.ref ?? '', p.companyName, p.kindLabel, ...p.projects, ...p.initiators,
    ...p.docs.flatMap((d) => [d.docno, d.booknum])].join(' ').toLowerCase();
  return words.every((w) => {
    if (hay.includes(w)) return true;
    const n = Number(digits(w).replace(/,/g, ''));
    return /\d/.test(w) && n > 0 && [p.gross, p.net, p.beforeVat].some((a) => a !== null && Math.abs(a - n) <= 1);
  });
}

const sum = (xs) => ({ count: xs.length, ils: round2(xs.reduce((s, p) => s + p.gross, 0)) });

/** שורת הבנק לפי ההרשאה: מורשה לתשלומים — הכל; אחר — רק מתי יצא מהבנק והאסמכתא (בלי חשבון החברה ותיאור השורה) */
const bankFor = (b, full) => (!b || full ? b : { date: b.date, ref: b.ref });

/**
 * "שולם": ‎f‎ — ‎{ month: 'YYYY-MM' | 'all', q, company, project, initiator, kind, today }‎. חיפוש (‎q‎) — על כל החודשים.
 * ‎{ month, months: [{ month, count, ils }], items, groups: [{ month, count, ils }], totals, facets, bank }‎
 */
function report(actor, f = {}) {
  const today = f.today ?? todayIL();
  const seen = visibleTo(actor, allPayments());
  const facets = {
    companies: uniq(seen.map((p) => p.company)).map((c) => ({ code: c, name: companyName(c) })),
    projects: uniq(seen.flatMap((p) => p.projects)).sort((a, b) => a.localeCompare(b, 'he')),
    initiators: uniq(seen.flatMap((p) => p.initiators)).sort((a, b) => a.localeCompare(b, 'he')),
    kinds: uniq(seen.map((p) => p.kind)).map((k) => ({ key: k, label: KIND_LABEL[k] ?? k }))
  };
  const filtered = seen.filter((p) => (!f.company || p.company === f.company)
    && (!f.project || p.projects.includes(f.project))
    && (!f.initiator || p.initiators.includes(f.initiator))
    && (!f.kind || p.kind === f.kind));
  const monthList = uniq(filtered.map((p) => p.month)).sort().reverse();
  const months = monthList.map((m) => ({ month: m, ...sum(filtered.filter((p) => p.month === m)) }));
  const cur = today.slice(0, 7);
  const dflt = monthList.includes(cur) ? cur : monthList.find((m) => m <= cur) ?? monthList[0] ?? cur;
  const q = clean(f.q);
  // חיפוש — כל החודשים; "all" — כל החודשים; אחרת — החודש שנבחר (ברירת המחדל: הנוכחי / האחרון שיש)
  const month = q || f.month === 'all' ? 'all' : /^\d{4}-\d{2}$/.test(f.month ?? '') ? f.month : dflt;
  const items = filtered.filter((p) => (month === 'all' || p.month === month) && matches(p, q))
    .sort((a, b) => b.date.localeCompare(a.date) || a.supplier.name.localeCompare(b.supplier.name, 'he') || a.ref.localeCompare(b.ref));
  const groups = uniq(items.map((p) => p.month)).map((m) => ({ month: m, ...sum(items.filter((p) => p.month === m)) }));
  const full = ToPayment.allowed(actor);
  return {
    month, defaultMonth: dflt, q, months, groups, totals: sum(items), facets, bank: full,
    items: items.map(({ _docs, ...p }) => ({ ...p, bank: bankFor(p.bank, full) }))
  };
}

/** לאריח בלוח: החודש של ברירת המחדל — סכום ומספר התשלומים, והחודשים (ללחיצה אחורה) */
function tile(actor, f = {}) {
  const r = report(actor, { ...f, q: '', month: '' });
  return { month: r.month, months: r.months.map((m) => m.month), ...(r.months.find((m) => m.month === r.month) ?? { count: 0, ils: 0 }) };
}

/**
 * 🏦 פרטי התשלום (לחיצה על האייקון): העברה — חשבון הבנק שאליו יצאה (מהוראת ההעברה החתומה; אין — מכרטיס הספק) והאסמכתא;
 * המחאה — מספר הצ'ק ונפרעה / טרם נפרעה (ומתי). חשבון בנק — רק למורשי תשלומים. ‎null‎ — לא נמצא / לא רואה.
 */
async function detail(actor, key) {
  const p = visibleTo(actor, allPayments()).find((x) => x.key === key);
  if (!p) return null;
  const out = { key: p.key, kind: p.kind, kindLabel: p.kindLabel, ref: p.ref, date: p.date, checkNo: p.checkNo, cleared: p.cleared, clearedOn: p.clearedOn,
    supplier: p.supplier, companyName: p.companyName, gross: p.gross, wtax: p.wtax, net: p.net, bankLine: bankFor(p.bank, ToPayment.allowed(actor)), bank: null, bankFrom: '', letter: null, canBank: ToPayment.allowed(actor) };
  if (p.kind !== 'BT' || !ToPayment.allowed(actor)) return out;
  // הוראת ההעברה (החתומה האחרונה) של אחד המסמכים ששולמו בתשלום הזה
  const refs = p._docs.map((d) => d.ref);
  const sign = refs.length ? D.get(`SELECT id, ref, status, letter, done_at FROM transfer_signs WHERE ref IN (${refs.map(() => '?').join(',')}) ORDER BY (status = 'approved') DESC, id DESC LIMIT 1`, ...refs) : null;
  const letter = sign ? json(sign.letter, {}) : null;
  if (sign) out.letter = { ref: sign.ref, status: sign.status, signed: sign.status === 'approved', at: sign.done_at || '' };
  const lb = letter?.supplierBank;
  if (lb?.account) { out.bank = { bank: lb.bank, bankName: lb.bankName ?? '', branch: lb.branch, account: lb.account, iban: lb.iban ?? '' }; out.bankFrom = 'letter'; return out; }
  const card = SupplierCards.get(p.company, p.supplier.code) ?? await SupplierCards.read(p.company, p.supplier.code).catch(() => null);
  const b = SupplierCards.mainBank(card);
  if (b) { out.bank = { bank: b.bank, bankName: b.bankName ?? '', branch: b.branch, account: b.account, iban: b.iban ?? '' }; out.bankFrom = 'card'; }
  return out;
}

const dmy = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '');
const MONTHS = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
const monthLabel = (m) => (m && m !== 'all' ? `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}` : 'כל החודשים');

/** איך שולם — טקסט (גם לאקסל): "העברה" · "המחאה 31492 — נפרעה 20.11.2026" / "טרם נפרעה" · "הוראת קבע" */
function howText(p) {
  if (p.kind !== 'CH') return p.kindLabel;
  const st = p.cleared === true ? `נפרעה${p.clearedOn ? ` ${dmy(p.clearedOn)}` : ''}` : p.cleared === false ? 'טרם נפרעה' : '';
  return [`המחאה${p.checkNo ? ` ${p.checkNo}` : ''}`, st].filter(Boolean).join(' — ');
}

// הספק — העמודה הראשונה (הימנית בגיליון מימין לשמאל), כמו במסך
const HEAD = ['ספק', 'פרויקט', 'יוזם', 'תאריך תשלום', 'חודש', 'סכום לפני מע"מ', 'סכום אחרי מע"מ', 'ניכוי במקור', 'לתשלום', 'איך שולם', 'מספר תשלום', 'חברה', 'מסמכים', 'יצא מהבנק', 'אסמכתא בבנק', 'חשבון הבנק'];
const WIDTHS = [30, 24, 18, 13, 14, 16, 16, 13, 14, 28, 16, 20, 40, 12, 14, 14];
const MONEY = [5, 6, 7, 8];

/** אקסל — מה שמוצג (החודש / תוצאות החיפוש), סה"כ בנוסחה, וגיליון לכל חודש כשיש כמה */
function toXlsx(r) {
  const row = (p) => [p.supplier.name, p.projects.join(', ') || '—', p.initiators.join(', ') || '—', dmy(p.date), monthLabel(p.month),
    p.beforeVat === null ? '—' : { n: p.beforeVat }, { n: p.gross }, { n: p.wtax }, { n: p.net }, howText(p), p.ref, p.companyName,
    p.docs.map((d) => `${d.typeLabel} ${d.docno}`).join(', '), p.bank ? dmy(p.bank.date) : '', p.bank?.ref ?? '', p.bank ? [p.bank.bankName, p.bank.account].filter(Boolean).join(' ') : ''];
  const sheet = (name, items) => {
    const data = items.map(row);
    const last = data.length + 1;
    const total = new Array(HEAD.length).fill('');
    total[0] = 'סה"כ';
    total[1] = `${items.length} תשלומים`;
    for (const c of MONEY) {
      const v = round2(data.reduce((a, x) => a + (typeof x[c] === 'object' ? x[c].n : 0), 0));
      total[c] = last < 2 ? { n: 0 } : { f: `SUM(${Xlsx.colLetter(c)}2:${Xlsx.colLetter(c)}${last})`, v };
    }
    const rows = [HEAD, ...data, [], total];
    return { name, rows, widths: WIDTHS, bold: [rows.length - 1] };
  };
  const months = r.groups.map((g) => g.month);
  return Xlsx.buildBook([
    sheet(r.month === 'all' ? 'הכל' : monthLabel(r.month), r.items),
    ...(months.length > 1 ? months.map((m) => sheet(monthLabel(m), r.items.filter((p) => p.month === m))) : [])
  ]);
}

module.exports = { report, tile, detail, toXlsx, howText, monthLabel, beforeVatOf, allPayments, KIND_LABEL };
