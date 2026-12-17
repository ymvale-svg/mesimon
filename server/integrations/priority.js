'use strict';
/**
 * חיבור לפריוריטי (REST / OData) — לקליטת מסמכי רכש מהבוט.
 *
 * הזדהות: Basic עם PAT — שם המשתמש הוא האסימון והסיסמה היא המילה ‎PAT‎
 * (‎PRIORITY_USER‎, ‎PRIORITY_PASSWORD‎). בלעדיהם היכולת כבויה.
 *
 * **לאן מותר לכתוב:** ‎PRIORITY_COMPANIES‎ — רשימת קודי החברות, מופרדת בפסיקים.
 * ברירת המחדל: ‎test11‎ בלבד. כל קריאה עוברת דרך ‎companyUrl()‎, שבודקת שהחברה
 * ברשימה — כך גם טעות בבוט או ב-AI אינה יכולה לכתוב לחברה אחרת.
 *
 * כל ה-PAT רואה את כל החברות ואת כל המסכים, ולכן ההגבלה לפי עובד נעשית
 * במשימון (‎server/ai/wa-actions.js‎ — מי רשאי להשתמש בפעולה), לא בפריוריטי.
 *
 * כל הקליטות נרשמות בפריוריטי על משתמש ה-API. מי באמת קלט — בדו-שיח הפנימי
 * של המסמך ובלוג הבוט.
 *
 * **מסך ההגדרות (‎server/priority/priority-settings.js‎, מ-11.11.26):** כשהוא מחובר (‎configure‎ ב-‎wiring.js‎),
 * החיבור (שרת, משתמש, סיסמה), החברות הפתוחות לכתיבה ורשימת החברות מגיעים ממנו, ולא ממשתני הסביבה.
 * בלי חיבור (בדיקות יחידה, סקריפטים) — משתני הסביבה כמו קודם.
 */

const { AsyncLocalStorage } = require('node:async_hooks');
const D = require('../core').Db;
const Sdk = require('./priority-sdk');

const DEFAULT_HOST = 'p.priority-connect.online';
const DEFAULT_INI = 'tabb2121.ini';
const TIMEOUT = 120000;

/**
 * החברות שהבוט מכיר. ‎vat‎ — הח.פ. של החברה, כפי שמופיע כנמען על מסמך ספק.
 * ‎sandbox‎ — עותק לבדיקות: כשהחברה עצמה אינה פתוחה לכתיבה והעותק כן, הבוט
 * קולט לעותק ואומר זאת במפורש.
 */
const COMPANIES = [
  // קוד ושם — מהמייל של Medatech; ח.פ. — מרשימת אגרת החברות 2026. שם זהה בשתי הרשימות, או
  // שאושר (a040626 — 04.11.26). mydot1, esah1, hatali1, isdat1, gilad1 — הוסרו (07.12.26): לא מתנהלים בהן באופן שוטף
  // ‎address / phone‎ — למכתבים (הוראת העברה, 07.12.26 — מהטופס של אשל הירדן)
  { code: 'a160226', name: 'אשל הירדן יזום ובנין', vat: '512061185', sandbox: 'test11', address: 'התעשייה 51 נשר', phone: '04-8217171' },
  { code: 'a040626', name: 'אשל הירדן 1994 בניה ופיתוח', vat: '512061193' },
  { code: 'mordot', name: 'מורדות הכרמל נכסים', vat: '513537613' },
  { code: 'raba', name: 'רבץ רכסים', vat: '516941705' },
  { code: 'kanyan1', name: 'קנין ובנין', vat: '516094893' },
  { code: 'pono1', name: 'פונוניקס', vat: '515807394' },
  { code: 'ghyar1', name: 'גשם הירדן נהריה', vat: '515869469' },
  { code: 'denia1', name: 'דניה הירוקה', vat: '514772532' },
  { code: 'mahala1', name: 'מעלה יפה נוף', vat: '511310807' },
  { code: 'elad1', name: 'אלעד סנטר', vat: '516888187' },
  { code: 'rivie1', name: 'ריביירה אשל הירדן', vat: '517038824' },
  { code: 'greha1', name: 'גשם הירדן רכסים', vat: '516477973' },
  { code: 'kedma1', name: 'קדמה נתניה מגורים', vat: '516962909' },
  { code: 'rhos1', name: 'ראש כרמל', vat: '516516184' },
  // ‎north1‎ — אינה ברשימת האגרה
  { code: 'north1', name: 'אשל הירדן פארק צפון', vat: '' },
  { code: 'test11', name: 'אשל הירדן יזום ובנין — סביבת בדיקה', vat: '', test: true }
];

/**
 * ספק ההגדרות (מסך ההגדרות). ‎{ credentials() → {host, ini, user, password}, writable() → [codes] }‎.
 * ‎null‎ — משתני הסביבה.
 */
let provider = null;
function configure(p) { provider = p ?? null; }

const credentials = () => {
  const c = provider?.credentials?.() ?? null;
  if (c) return c;
  return { host: DEFAULT_HOST, ini: DEFAULT_INI, user: process.env.PRIORITY_USER ?? '', password: process.env.PRIORITY_PASSWORD ?? '' };
};
const base = () => {
  const c = credentials();
  return `https://${c.host || DEFAULT_HOST}/odata/Priority/${c.ini || DEFAULT_INI}`;
};
const isEnabled = () => { const c = credentials(); return Boolean(c.user && c.password); };
/** פרטי החיבור (שרת, קובץ סביבה, משתמש, סיסמה) — לדוחות דרך ה-Web SDK (‎priority-reports.js‎), באותו משתמש */
const connection = () => { const c = credentials(); return { host: c.host || DEFAULT_HOST, ini: c.ini || DEFAULT_INI, user: c.user ?? '', password: c.password ?? '' }; };
/*
 * 📞 גבול כתיבה לקטע קוד (‎withWriteLimit‎) — בשיחה קולית עם הבוט, בהתחלה רק חברת ההדגמה (‎voice_call_priority_companies‎,
 * ‎wa-call.js‎): בתוך הקטע ‎allowed()‎ היא הרשימה הזו במקום הרגילה — הבוט מציע רק אותה וכותב רק אליה, גם בעבודה שממשיכה ברקע.
 */
const writeLimit = new AsyncLocalStorage();
/** ‎call‎ — הקטע הוא שיחה קולית (‎inCall()‎): זרימות מדלגות על מה שלא שייך לשיחה (למשל "מהירה / רגילה") */
const withWriteLimit = (companies, fn, { call = false } = {}) => {
  const list = Array.isArray(companies) && companies.length ? [...companies] : null;
  return list || call ? writeLimit.run({ companies: list, call }, fn) : fn();
};
const inCall = () => Boolean(writeLimit.getStore()?.call);
const allowed = () => writeLimit.getStore()?.companies ?? (provider?.writable
  ? [...provider.writable()]
  : String(process.env.PRIORITY_COMPANIES || 'test11').split(',').map((s) => s.trim()).filter(Boolean));

/**
 * רשימת החברות מתעדכנת במקום (אותו מערך שמיוצא), כדי שכל מי שמחזיק ‎COMPANIES‎ יראה את מה שנשמר במסך.
 * ‎list‎ — ‎[{code, name, vat, sandbox?, test?}]‎.
 */
function syncCompanies(list) {
  const clean = (Array.isArray(list) ? list : []).filter((c) => c?.code).map((c) => ({
    code: String(c.code), name: String(c.name || c.code), vat: String(c.vat ?? '').replace(/\D/g, ''),
    ...(c.sandbox ? { sandbox: String(c.sandbox) } : {}), ...(c.test ? { test: true } : {})
  }));
  if (!clean.length) return;
  COMPANIES.splice(0, COMPANIES.length, ...clean);
}
const companyOf = (code) => COMPANIES.find((c) => c.code === code) ?? { code, name: code, vat: '' };
const isTest = (code) => Boolean(companyOf(code).test);

/**
 * לאיזו חברה לקלוט מסמך שהנמען בו הוא ‎vat‎. מחזיר ‎{company, via}‎:
 * ‎via='direct'‎ — החברה עצמה פתוחה; ‎'sandbox'‎ — העותק לבדיקה; ‎null‎ — לא נמצאה
 * חברה מותרת.
 */
// "ובניין" = "ובנין", "בע"מ" / "בע'מ" / "בעמ" — לא חלק מהשם
const normName = (t) => String(t ?? '').replace(/בע["'״׳]?מ|ltd\.?/gi, ' ').replace(/[^\u0590-\u05FFa-z0-9 ]/gi, ' ')
  .replace(/יי/g, 'י').replace(/וו/g, 'ו').replace(/\s+/g, ' ').trim();

/**
 * החברה לפי הח.פ. של הנמען; אם אין — לפי כל מספר אחר שבמסמך (למשל "מספר חשבון משלם" בשובר עירייה,
 * או ח.פ. בכתב יד); אם אין — לפי שם הנמען, רק כשהוא מתאים לחברה אחת בדיוק.
 */
function resolveCompany(vat, { ids = [], name = '' } = {}) {
  const byVat = (v) => { const d = String(v ?? '').replace(/\D/g, ''); return d ? COMPANIES.find((x) => x.vat && x.vat === d) : null; };
  let c = byVat(vat);
  let how = c ? 'vat' : null;
  if (!c) { for (const i of ids) { c = byVat(i); if (c) { how = 'id'; break; } } }
  if (!c && normName(name).length >= 4) {
    const n = normName(name);
    // עותק הבדיקה אינו נמען של מסמך אמיתי — לא נספר
    const hits = COMPANIES.filter((x) => !x.test).filter((x) => { const m = normName(x.name); return m.length >= 4 && (n === m || n.startsWith(m + ' ') || m.startsWith(n + ' ')); });
    if (hits.length === 1) { c = hits[0]; how = 'name'; }
  }
  return resolveOpen(c, how);
}

/** החברות ששמן מתאים לטקסט (בלי עותק הבדיקה) — לתשובה בשם בשלב בחירת החברה */
function companiesByName(text) {
  const n = normName(text);
  if (n.length < 2) return [];
  return COMPANIES.filter((x) => !x.test && normName(x.name).includes(n));
}

function resolveOpen(c, how = 'vat') {
  const open = allowed();
  if (c && open.includes(c.code)) return { company: c.code, via: 'direct', matched: c, how };
  if (c && c.sandbox && open.includes(c.sandbox)) return { company: c.sandbox, via: 'sandbox', matched: c, how };
  return { company: null, via: null, matched: c ?? null, how };
}

/**
 * כתיבה — רק לחברה שב-‎PRIORITY_COMPANIES‎. קריאה — גם לחברה מוכרת שאינה פתוחה לכתיבה
 * (למשל לבדוק אם פרויקט קיים בחברה האמיתית, כשהקליטה היא לעותק הבדיקה).
 */
function companyUrl(company, method = 'GET') {
  const known = COMPANIES.some((c) => c.code === company);
  if (method === 'GET' ? !(known || allowed().includes(company)) : !allowed().includes(company)) {
    throw new Error(`החברה ${company} אינה פתוחה ${method === 'GET' ? 'לבוט' : 'לכתיבה מהבוט'} (PRIORITY_COMPANIES)`);
  }
  return `${base()}/${encodeURIComponent(company)}/`;
}

class PriorityError extends Error {}

/** הודעת השגיאה של פריוריטי — מגיעה ב-JSON רגיל או כ-XML עטוף */
function errorText(data, raw) {
  return data?.FORM?.InterfaceErrors?.text ?? data?.error?.message ?? String(raw ?? '').slice(0, 300);
}

/*
 * 📊 מונה הטרנזקציות (‎priority/priority-usage.js‎ נרשם ב-‎onUsage‎) — כמו שפריוריטי סופרת (דוח "ספירת טרנזקציות API",
 * נובמבר 2026): קריאה = כל שורה שחזרה, כולל השורות של תתי-המסכים (‎$expand‎ — ‎*_SUBFORM‎); כתיבה = פעולה (POST/PATCH/DELETE).
 * הישות — המסך שבתחילת הנתיב (‎LOGPART‎, ‎DOCUMENTS_P‎…). מאזין שנכשל לא מפיל קריאה.
 */
const usageListeners = [];
const onUsage = (fn) => { usageListeners.push(fn); };
function rowsIn(x) {
  if (Array.isArray(x)) return x.reduce((n, r) => n + rowsIn(r), 0);
  if (!x || typeof x !== 'object') return 0;
  if (Array.isArray(x.value)) return rowsIn(x.value);
  let n = 1;
  for (const [k, v] of Object.entries(x)) if (Array.isArray(v) && /_SUBFORM$/.test(k)) n += rowsIn(v);
  return n;
}
const entityOf = (path) => String(path ?? '').split(/[?(/]/)[0] || '?';
function usage(company, method, path, data) {
  if (!usageListeners.length) return;
  const write = method !== 'GET';
  const u = { company, entity: entityOf(path), reads: write ? 0 : rowsIn(data), writes: write ? 1 : 0 };
  for (const fn of usageListeners) { try { fn(u); } catch { /* מעקב בלבד */ } }
}

async function call(company, method, path, body = null, { text = false } = {}) {
  if (!isEnabled()) throw new PriorityError('החיבור לפריוריטי אינו מוגדר (מסך ההגדרות של משימון פריוריטי)');
  const c = credentials();
  const auth = Buffer.from(`${c.user}:${c.password}`).toString('base64');
  const url = companyUrl(company, method) + path;
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { authorization: `Basic ${auth}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(TIMEOUT)
    });
  } catch (err) {
    throw new PriorityError(`אין חיבור לפריוריטי: ${err.message}`);
  }
  const raw = await res.text();
  if (text && res.ok) { usage(company, method, path, null); return raw; }
  let data = null;
  try { data = raw ? JSON.parse(raw) : null; } catch { /* טקסט */ }
  if (!res.ok) {
    const err = new PriorityError(errorText(data, raw).replace(/^שורה \d+\s*-\s*/, ''));
    err.status = res.status;
    throw err;
  }
  usage(company, method, path, data);
  return data;
}

/** בדיקת חיבור: קריאה אחת, קטנה, מחברה מוכרת. זורק ‎PriorityError‎ כשאין חיבור או הזדהות */
async function ping(company) {
  await call(company, 'GET', 'SUPPLIERS?$top=1&$select=SUPNAME');
  return true;
}

const q = (s) => String(s ?? '').replace(/'/g, "''");
const enc = encodeURIComponent;
const rows = (data) => data?.value ?? [];
const strip = (o) => Object.fromEntries(Object.entries(o ?? {}).filter(([k]) => !k.startsWith('@')));
const grKey = (docno) => `DOCUMENTS_P(DOCNO='${q(docno)}',TYPE='P')`;

// ---------------------------------------------------------------------------
// קריאה
// ---------------------------------------------------------------------------

/** ספקים לפי ח.פ., ואם אין — לפי שם (עד 5). רבים בכרטיס בלי ח.פ. */
/** ספק שאינו פעיל — לפי הסטטוס, או "לא פעיל" בתחילת השם (כך מסמנים אצלנו) */
const activeSupplier = (x) => (x.STATDES ?? 'פעיל') === 'פעיל' && !/^\s*לא\s*פעיל/.test(x.SUPDES ?? '');

/**
 * ח.פ. של הספק נשמר בפריוריטי ב-‎COMPNUM‎ ("מס' חברה", מלא ברוב הכרטיסים); ‎VATNUM‎ כמעט
 * ריק. מחפשים בשניהם, גם עם אפסים מובילים ("23043854" = "023043854").
 */
async function findSuppliers(company, { vat = '', name = '' } = {}) {
  const sel = '$select=SUPNAME,SUPDES,VATNUM,COMPNUM,STATDES&$top=10';
  const digits = String(vat).replace(/\D/g, '');
  if (digits.length >= 7) {
    const forms = [...new Set([digits, digits.padStart(9, '0'), digits.replace(/^0+/, '')])];
    const filter = forms.flatMap((d) => [`COMPNUM eq '${d}'`, `VATNUM eq '${d}'`]).join(' or ');
    const byVat = rows(await call(company, 'GET', `SUPPLIERS?$filter=${enc(filter)}&${sel}`)).filter(activeSupplier);
    if (byVat.length) return { by: 'vat', list: byVat.slice(0, 5) };
    // ח.פ. בכתב יד — ספרה אחת שנקראה לא נכון (5/8, 1/7, 0/6…). מתקבל רק כשגם השם דומה
    const alts = handwritingVariants(digits.padStart(9, '0'));
    for (let i = 0; i < alts.length; i += 15) {
      const f = alts.slice(i, i + 15).map((d) => `COMPNUM eq '${d}'`).join(' or ');
      const near = rows(await call(company, 'GET', `SUPPLIERS?$filter=${enc(f)}&${sel}`)).filter(activeSupplier).filter((x) => similarName(x.SUPDES, name));
      if (near.length === 1) return { by: 'vat_fuzzy', list: near };
    }
  }
  // לפי השם: מועמדים מכמה מילים מהשם, מדורגים לפי מספר המילים המשותפות (ובונוס כשהח.פ. שלהם קרוב לזה שבמסמך —
  // ח.פ. חתוך או ספרה שנקראה לא נכון). כך "זיו מערכות לניהול בניה (מסד דרום) 1992 (zivsystems)" מוצא את
  // "זיו מערכות לניהול בניה (מסד דרום)  1992 בעמ", ולא כל ספק עם "מערכות".
  const words = [...new Set(normName(name).split(' ').filter((w) => w.length >= 3 && !/^\d+$/.test(w) && !/^(ספק|הספק|חברת|חברה)$/.test(w)))];
  const probe = [...new Set([words[0], ...[...words].sort((x, y) => y.length - x.length).slice(0, 3)].filter(Boolean))];
  const cand = new Map();
  for (const w of probe) {
    const list = rows(await call(company, 'GET', `SUPPLIERS?$filter=${enc(`contains(SUPDES,'${q(w)}')`)}&${sel.replace('$top=10', '$top=40')}`)).filter(activeSupplier);
    for (const x of list) cand.set(x.SUPNAME, x);
  }
  if (!cand.size) return { by: null, list: [] };
  const mine = new Set(words);
  const near = (a, b) => { if (!a || !b || a.length < 7 || b.length < 7) return false; let d = Math.abs(a.length - b.length); for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) d++; return d <= 2; };
  const vatD = digits.padStart(9, '0');
  const scored = [...cand.values()].map((x) => {
    const theirs = normName(x.SUPDES).split(' ').filter((w) => w.length >= 3);
    const shared = theirs.filter((w) => mine.has(w)).length;
    const vatNear = digits.length >= 7 && String(x.COMPNUM ?? '').replace(/\D/g, '').length >= 7 && near(String(x.COMPNUM).padStart(9, '0'), vatD);
    return { x, score: shared + (vatNear ? 3 : 0), shared, vatNear };
  }).filter((c) => c.shared > 0).sort((a, b) => b.score - a.score);
  if (!scored.length) return { by: null, list: [] };
  const [top, second] = scored;
  // ברור: רוב המילים משותפות (או ח.פ. קרוב), ויותר מהבא אחריו
  const clear = (top.shared >= Math.min(3, words.length) || top.vatNear) && (!second || top.score > second.score);
  // ‎weak‎ — אין ספק שמתאים לשם באמת (רק מילה משותפת או שתיים): הצעות בלבד, לא בחירה אוטומטית
  return { by: top.vatNear ? 'vat_near' : 'name', list: clear ? [top.x] : scored.slice(0, 5).map((c) => c.x), weak: !clear };
  return { by: null, list: [] };
}

const CONFUSE = { 0: '68', 1: '7', 2: '7', 3: '8', 4: '9', 5: '86', 6: '058', 7: '12', 8: '3560', 9: '4' };
function handwritingVariants(d) {
  const out = [];
  for (let i = 0; i < d.length; i++) for (const r of CONFUSE[d[i]] ?? '') out.push(d.slice(0, i) + r + d.slice(i + 1));
  return out;
}
function similarName(a, b) {
  const words = (t) => normName(t).split(' ').filter((w) => w.length >= 3);
  const B = new Set(words(b));
  return words(a).some((w) => B.has(w));
}

/** ספק לפי מספר הספק בפריוריטי */
async function supplierByCode(company, code) {
  const list = rows(await call(company, 'GET', `SUPPLIERS?$filter=${enc(`SUPNAME eq '${q(code)}'`)}&$select=SUPNAME,SUPDES,VATNUM,STATDES&$top=1`));
  return list[0] ?? null;
}

/*
 * 📇 כרטיס הספק — מייל, טלפון ואיש קשר (הוחלט 23.11.26: פתוחים לקריאה). שמות השדות לא ידועים מראש (שדות מותאמים
 * בחלק מהחברות), ולכן קוראים את כל הכרטיס ובוחרים לפי שם השדה. אנשי הקשר — מהטבלה של הכרטיס, כשהיא פתוחה. שעה במטמון.
 */
const contactCache = new Map();
const pick = (o, re) => { for (const [k, v] of Object.entries(o ?? {})) if (re.test(k) && typeof v === 'string' && v.trim()) return v.trim(); return ''; };
async function supplierContact(company, supname) {
  const k = `${company}|${supname}`;
  const hit = contactCache.get(k);
  if (hit && Date.now() - hit.at < 3600000) return hit.v;
  const card = rows(await call(company, 'GET', `SUPPLIERS?$filter=${enc(`SUPNAME eq '${q(supname)}'`)}&$top=1`))[0] ?? {};
  let people = [];
  try { people = rows(await call(company, 'GET', `SUPPLIERS('${q(supname)}')/SUPPERSONNEL_SUBFORM?$top=10`)); } catch { /* הטבלה סגורה — בלי איש קשר */ }
  const person = people.find((x) => pick(x, /^NAME$|FULLNAME|^SNAME$/i)) ?? null;
  const v = {
    email: pick(card, /^EMAIL$|MAIL/i).toLowerCase(),
    phone: pick(card, /^PHONE$|PHONENUM|^TEL/i),
    contact: person ? { name: pick(person, /^NAME$|FULLNAME|^SNAME$/i), phone: pick(person, /CELL|PHONE/i), email: pick(person, /MAIL/i).toLowerCase() } : null
  };
  contactCache.set(k, { at: Date.now(), v });
  return v;
}

/**
 * ✉️ מייל לחשבוניות בכרטיס הספק (‎EMAIL‎) — מ"סגירת חשבוניות", כשאין מייל לתזכורת (ישיבה 03.12.26: "תיקון המייל של הספק מתקן את זה
 * בכרטיס בפריוריטי"). כתיבה — רק לחברה שב-‎PRIORITY_COMPANIES‎. נבדק ב-test11 (03.12.26): ‎PATCH SUPPLIERS('…') { EMAIL }‎ נשמר בכרטיס,
 * ‎supplierContact‎ קורא אותו מיד; ריק ← ‎null‎ (כמו כרטיס בלי מייל).
 */
async function setSupplierEmail(company, supname, email) {
  await call(company, 'PATCH', `SUPPLIERS('${q(supname)}')`, { EMAIL: String(email ?? '').trim() });
  contactCache.delete(`${company}|${supname}`);
}

/** 🏬 כתובת המחסן (כתובת האתר / האספקה) — מכרטיס המחסן, כל שדות הכתובת לפי השם. ריק — אין */
async function warehouseAddress(company, code) {
  if (!code) return '';
  const w = rows(await call(company, 'GET', `WAREHOUSES?$filter=${enc(`WARHSNAME eq '${q(code)}'`)}&$top=1`))[0] ?? {};
  return Object.entries(w).filter(([key, v]) => /ADDRESS|STATE|CITY|ZIP/i.test(key) && !/CODE$|ID$/i.test(key) && typeof v === 'string' && v.trim())
    .map(([, v]) => v.trim()).join(', ');
}

/*
 * 🏗️ הבניינים של פרויקט — תתי הפרקים של הפרויקט (אין רשימת בניינים נפרדת: הבניינים מופיעים כתתי פרקים), והמשאבים שמתחת לכל אחד (הוחלט 23.11.26: "מבנה A ← בלוקים, בטון…").
 * שם הטבלה בכרטיס הפרויקט אינו ידוע מראש (שדות מותאמים לחברה), ולכן היא נמצאת לבד: מתוך ‎$metadata‎ — הטבלאות של
 * ‎DOCUMENTS_p‎, והראשונה שבשורות שלה יש תת פרק. נשמר לכל חברה (בזיכרון).
 * ‎[{ chapter, chapterDes, topics: [{ topic, topicDes }] }]‎ · ‎[]‎ — לפרויקט אין · ‎null‎ — הטבלה לא נמצאה בפריוריטי.
 */
const chapterForm = new Map();
/** שם הטבלה שנמצאה — כדי לשמור אותה במסד (‎priority-lists.js‎) ולא לחפש שוב אחרי הפעלה מחדש (החיפוש — עד 40 טבלאות) */
const chapterFormOf = (company) => chapterForm.get(company);
const setChapterForm = (company, form) => { if (form !== undefined) chapterForm.set(company, form); };
async function projectSubforms(company) {
  const c = credentials();
  const res = await fetch(`${companyUrl(company, 'GET')}$metadata`, {
    headers: { authorization: `Basic ${Buffer.from(`${c.user}:${c.password}`).toString('base64')}`, accept: 'application/xml' },
    signal: AbortSignal.timeout(TIMEOUT)
  });
  if (!res.ok) throw new PriorityError(`$metadata: ${res.status}`);
  const xml = await res.text();
  const m = xml.match(/<EntityType Name="DOCUMENTS_p"[\s\S]*?<\/EntityType>/);
  return m ? [...m[0].matchAll(/<NavigationProperty Name="([A-Z0-9_]+_SUBFORM)"/g)].map((x) => x[1]) : [];
}
const chapterKeys = (row) => {
  const keys = Object.keys(row ?? {});
  const k = (re) => keys.find((x) => re.test(x)) ?? null;
  return { chapter: k(/SUBCHAPTERNAME$/), chapterDes: k(/SUBCHAPTERDES$/), topic: k(/SUBTOPICNAME$/), topicDes: k(/SUBTOPICDES$/) };
};
async function projectChapters(company, projdocno) {
  const key = `DOCUMENTS_p('${q(projdocno)}')`;
  let form = chapterForm.get(company);
  let list = null;
  if (form === undefined) {
    form = null;
    for (const f of (await projectSubforms(company)).slice(0, 40)) {
      try {
        const r = rows(await call(company, 'GET', `${key}/${f}?$top=500`));
        if (chapterKeys(r[0]).chapter || (!r.length && /CHAPTER|BUDGET|BUD/i.test(f))) { form = f; list = r; if (r.length) break; }
      } catch { /* טבלה שלא נפתחת — הבאה */ }
    }
    chapterForm.set(company, form);
  }
  if (!form) return null;
  list ??= rows(await call(company, 'GET', `${key}/${form}?$top=500`));
  const by = new Map();
  for (const r of list) {
    const k = chapterKeys(r);
    const ch = String(r[k.chapter] ?? '').trim();
    if (!ch) continue;
    const e = by.get(ch) ?? { chapter: ch, chapterDes: String(r[k.chapterDes] ?? '').trim(), topics: [] };
    const tp = String(r[k.topic] ?? '').trim();
    if (tp && !e.topics.some((x) => x.topic === tp)) e.topics.push({ topic: tp, topicDes: String(r[k.topicDes] ?? '').trim() });
    by.set(ch, e);
  }
  return [...by.values()];
}

/**
 * GR קיים של אותו ספק עם אותו מספר תעודה. פריוריטי לא יקלוט פעמיים — גם כשה-GR
 * הקודם בוטל (ואז מחזיר שגיאה מבלבלת על "סטטוס מבוטלת"). ‎cancelReceipt‎ משנה את
 * המספר לפני הביטול, כך שזה קורה רק בביטולים שנעשו בפריוריטי עצמו.
 */
async function findReceiptByBooknum(company, supname, booknum) {
  if (!booknum) return null;
  const list = rows(await call(company, 'GET',
    `DOCUMENTS_P?$filter=${enc(`SUPNAME eq '${q(supname)}' and BOOKNUM eq '${q(String(booknum).slice(0, 20))}'`)}&$select=DOCNO,STATDES,CURDATE&$top=5`));
  return list.find((x) => x.STATDES !== 'מבוטלת') ?? list[0] ?? null;
}

/** הזמנה אחת, עם השורות והיתרות */
async function getOrder(company, ordname) {
  try {
    const h = strip(await call(company, 'GET', `PORDERS('${q(ordname)}')?$select=ORDNAME,SUPNAME,CDES,STATDES,PROJDOCNO,PROJDES,TYPECODE,TYPEDES,CURDATE,PAYCODE,PAYDES,WARHSNAME`));
    const lines = rows(await call(company, 'GET', `PORDERS('${q(ordname)}')/PORDERITEMS_SUBFORM?$select=LINE,KLINE,PARTNAME,PDES,TQUANT,TBALANCE,TUNITNAME,PRICE,PERCENT`));
    return { ...h, lines };
  } catch (err) {
    if (err.status === 404) return null;
    throw err;
  }
}

// ---------------------------------------------------------------------------
// התראה על הזמנת רכש שהפכה לסופית (‎ai/po-notify.js‎) — קריאה בלבד
// ---------------------------------------------------------------------------

/** הזמנות בסטטוס סופי, החדשות קודם */
async function finalOrders(company, statuses, top = 200) {
  const f = statuses.map((s) => `STATDES eq '${q(s)}'`).join(' or ');
  return rows(await call(company, 'GET', `PORDERS?$filter=${enc(f)}&$select=ORD,ORDNAME,STATDES,CURVERSION,CURDATE,PRDNO&$orderby=ORD desc&$top=${top}`));
}

/*
 * 🧾 רק מה שחדש או ממתין (שלב 2 בתוכנית המאוחדת, 01.12.26): להזמנות אין תאריך עדכון ב-API, אבל יש מספר פנימי עולה (‎ORD‎).
 * ‎ordersSince‎ — הזמנות (בכל סטטוס) שנפתחו אחרי ‎ord‎; ‎ordersByName‎ — הזמנות מסוימות (שעוד לא סופיות) לפי מספר.
 */
const ORDER_SEL = '$select=ORD,ORDNAME,STATDES,CURVERSION,CURDATE,PRDNO';
const ordersSince = async (company, ord) => rows(await call(company, 'GET',
  `PORDERS?$filter=${enc(`ORD gt ${Number(ord) || 0}`)}&${ORDER_SEL}&$orderby=ORD&$top=200`));
async function ordersByName(company, names) {
  const out = [];
  for (const part of chunks([...new Set(names.filter(Boolean))], SUP_CHUNK)) {
    out.push(...rows(await call(company, 'GET', `PORDERS?$filter=${enc(anyOf('ORDNAME', part))}&${ORDER_SEL}&$top=${part.length}`)));
  }
  return out;
}

/** הזמנה מלאה להתראה: כותרת, שורות עם מחירים, ואיש הקשר / כתובת האספקה */
async function orderForNotice(company, ordname) {
  const k = `PORDERS('${q(ordname)}')`;
  const h = strip(await call(company, 'GET', `${k}?$select=ORDNAME,SUPNAME,CDES,STATDES,CURDATE,PRDNO,PROJDOCNO,PROJDES,OWNERLOGIN,TYPEDES,WARHSNAME,PAYDES,QPRICE,PERCENT,DISPRICE,VAT,TOTPRICE,CODE,DETAILS,CURVERSION`));
  const lines = rows(await call(company, 'GET', `${k}/PORDERITEMS_SUBFORM?$select=LINE,PARTNAME,PDES,TQUANT,TUNITNAME,PRICE,PERCENT,QPRICE,ICODE,DUEDATE,REQDATE,PRDNO,PRDI,REMARK`));
  const ship = await call(company, 'GET', `${k}/SHIPTO_SUBFORM`).then(strip).catch(() => null);
  return { ...h, lines: lines.sort((a, b) => (a.LINE ?? 0) - (b.LINE ?? 0)), ship };
}

/** מי פתח את דרישת הרכש (‎INITUSERLOGIN‎; אם ריק — בעל הדרישה) */
async function demandInitiator(company, prdno) {
  const d = rows(await call(company, 'GET', `PURDEMANDS?$filter=${enc(`PRDNO eq '${q(prdno)}'`)}&$select=PRDNO,INITUSERLOGIN,OWNERLOGIN&$top=1`))[0];
  return d ? (d.INITUSERLOGIN || d.OWNERLOGIN || null) : null;
}

/**
 * דרישת הרכש של הזמנה — להודעה "הדרישה אושרה והועברה לספק": מי פתח (‎INITUSERLOGIN‎, ‎OWNERLOGIN‎, ובדרישה מהבוט —
 * שם המשתמש שבדו-שיח הפנימי, "נפתחה ע"י: שם (Login)"), מי אישר (‎PDUSER_SUBFORM‎ עם ‎UFLAG = Y‎ — מי שחתם בפועל),
 * והשורות — להשוואה להזמנה. ‎null‎ — לא נמצאה.
 */
async function demandForNotice(company, prdno) {
  const d = rows(await call(company, 'GET', `PURDEMANDS?$filter=${enc(`PRDNO eq '${q(prdno)}'`)}&$select=PRDNO,INITUSERLOGIN,OWNERLOGIN,STATDES`
    + '&$expand=PDUSER_SUBFORM($select=USERLOGIN,CUSERLOGIN,UFLAG),PRDITEMS_SUBFORM($select=PRDI,PARTNAME,PDES,TQUANT,TUNITNAME),INTERNALDIALOGTEXT_SUBFORM&$top=1'))[0];
  if (!d) return null;
  const dialog = String(d.INTERNALDIALOGTEXT_SUBFORM?.TEXT ?? '').replace(/<[^>]+>/g, ' ');
  return {
    PRDNO: d.PRDNO, INITUSERLOGIN: d.INITUSERLOGIN ?? null, OWNERLOGIN: d.OWNERLOGIN ?? null, STATDES: d.STATDES ?? '',
    approvers: [...new Set((d.PDUSER_SUBFORM ?? []).filter((u) => u.UFLAG === 'Y').map((u) => u.CUSERLOGIN || u.USERLOGIN).filter(Boolean))],
    dialogLogin: dialog.match(/נפתחה ע["״]י:[^(|]*\(([A-Za-z][\w.]*)\)/)?.[1] ?? '',
    lines: (d.PRDITEMS_SUBFORM ?? []).map((l) => ({ PRDI: l.PRDI, PARTNAME: l.PARTNAME, PDES: l.PDES, TQUANT: l.TQUANT, TUNITNAME: l.TUNITNAME }))
  };
}

/** מנהל הפרויקט בפריוריטי (‎MUSERLOGIN‎ במסך הפרויקטים) */
async function projectManager(company, projdocno) {
  const p = rows(await call(company, 'GET', `DOCUMENTS_p?$filter=${enc(`DOCNO eq '${q(projdocno)}'`)}&$select=DOCNO,MUSERLOGIN&$top=1`))[0];
  return p?.MUSERLOGIN || null;
}

/** משתמש פריוריטי — שם ומייל (‎USERSB‎; ‎USERS‎ סגור ל-API). נשמר לשעה */
const userCache = new Map();
async function priorityUser(company, login) {
  const key = `${company}|${login}`;
  const hit = userCache.get(key);
  if (hit && Date.now() - hit.at < 3600000) return hit.v;
  const u = rows(await call(company, 'GET', `USERSB?$filter=${enc(`USERLOGIN eq '${q(login)}'`)}&$select=USERLOGIN,SNAME,EMAIL,STATDES&$top=1`))[0];
  const v = u ? { login: u.USERLOGIN, name: u.SNAME ?? u.USERLOGIN, email: String(u.EMAIL ?? '').trim(), active: (u.STATDES ?? 'עובד פעיל') === 'עובד פעיל' } : null;
  userCache.set(key, { at: Date.now(), v });
  return v;
}

/** הזמנות מאושרות של הספק שיש בהן יתרה */
async function openOrders(company, supname) {
  const list = rows(await call(company, 'GET',
    `PORDERS?$filter=${enc(`SUPNAME eq '${q(supname)}' and STATDES eq 'אושרה'`)}&$select=ORDNAME,CURDATE,PROJDOCNO,PROJDES,TYPECODE,PAYCODE,PAYDES,WARHSNAME&$top=20&$orderby=CURDATE desc`));
  const out = [];
  for (const o of list) {
    const lines = rows(await call(company, 'GET', `PORDERS('${q(o.ORDNAME)}')/PORDERITEMS_SUBFORM?$select=LINE,KLINE,PARTNAME,PDES,TQUANT,TBALANCE,TUNITNAME,PRICE,PERCENT`))
      .filter((l) => (l.TBALANCE ?? 0) > 0);
    if (lines.length) out.push({ ...o, lines });
  }
  return out;
}

/** פריט שהתיאור שלו זהה בדיוק — עם תת הפרק שלו */
async function findPartExact(company, description) {
  const d = String(description ?? '').trim();
  if (!d) return null;
  const list = rows(await call(company, 'GET',
    `LOGPART?$filter=${enc(`PARTDES eq '${q(d)}'`)}&$select=PARTNAME,PARTDES,STATDES,BUD_SUBCHAPTERNAME,BUD_SUBCHAPTERDES,BUD_SUBTOPICNAME,BUD_SUBTOPICDES&$top=2`));
  return list.length === 1 ? list[0] : null;
}

/*
 * קידוד שורות — מק"ט, תת פרק ומשאב (‎BUD_SUBCHAPTERNAME‎, ‎BUD_SUBTOPICNAME‎). הבוט לומד מקבלות
 * הסחורה הקודמות: של אותו ספק, ואם אין — של אותו ספק בחברות האחרות (לפי ח.פ.; קטלוג הפריטים
 * משותף). אין היסטוריה — מק"ט כללי ‎000‎ עם תת הפרק והמשאב הכלליים של החברה.
 */
const LINE_SEL = 'PARTNAME,PDES,BUD_SUBCHAPTERNAME,BUD_SUBCHAPTERDES,BUD_SUBTOPICNAME,BUD_SUBTOPICDES';

/** שורות קבלות הסחורה האחרונות של הספק (בקריאה אחת, ‎$expand‎) */
async function supplierHistory(company, supname, top = 30) {
  const grs = rows(await call(company, 'GET',
    `DOCUMENTS_P?$filter=${enc(`SUPNAME eq '${q(supname)}' and STATDES ne 'מבוטלת'`)}&$select=DOCNO&$orderby=CURDATE%20desc&$top=${top}`
    + `&$expand=TRANSORDER_P_SUBFORM($select=${LINE_SEL})`));
  return grs.flatMap((g) => g.TRANSORDER_P_SUBFORM ?? []).filter((l) => l.PARTNAME);
}

/** שורות (לא 000) מ-300 קבלות הסחורה האחרונות של החברה — לאינדקס הקידוד */
/*
 * 📦 קבלות סחורה עם השורות (כל השורות, גם 000) — רק מה שנפתח אחרי ‎afterDoc‎ (המספר הפנימי ‎DOC‎, עולה); בלי ‎afterDoc‎ —
 * ה-‎top‎ האחרונות. ‎[{ DOC, DOCNO, lines }]‎ — לאינדקס השורות של קבלת הסחורה (‎priority/gr-lines.js‎, שלב 3 בתוכנית המאוחדת).
 */
async function receiptLines(company, { afterDoc = null, top = 300 } = {}) {
  const f = `STATDES ne 'מבוטלת'${afterDoc ? ` and DOC gt ${Number(afterDoc) || 0}` : ''}`;
  const grs = rows(await call(company, 'GET',
    `DOCUMENTS_P?$filter=${enc(f)}&$select=DOC,DOCNO,PROJDOCNO&$orderby=DOC%20desc&$top=${top}&$expand=TRANSORDER_P_SUBFORM($select=${LINE_SEL})`));
  return grs.map((g) => ({ DOC: Number(g.DOC) || 0, DOCNO: g.DOCNO, PROJDOCNO: g.PROJDOCNO || null, lines: (g.TRANSORDER_P_SUBFORM ?? []).map(strip) }));
}

async function recentLines(company, top = 300) {
  const grs = rows(await call(company, 'GET',
    `DOCUMENTS_P?$filter=${enc("STATDES ne 'מבוטלת'")}&$select=DOCNO&$orderby=CURDATE%20desc&$top=${top}`
    + `&$expand=TRANSORDER_P_SUBFORM($select=${LINE_SEL};$filter=${enc("PARTNAME ne '000'")})`));
  return grs.flatMap((g) => g.TRANSORDER_P_SUBFORM ?? []).filter((l) => l.PARTNAME && l.PDES);
}

/** פריטים פעילים שבתיאורם המילה ("העתקות"), עד 6 */
async function findPartsByText(company, word) {
  return rows(await call(company, 'GET', `LOGPART?$filter=${enc(`contains(PARTDES,'${q(word)}') and STATDES eq 'פעיל'`)}&$select=PARTNAME,PARTDES,STATDES,BUD_SUBCHAPTERNAME,BUD_SUBCHAPTERDES,BUD_SUBTOPICNAME,BUD_SUBTOPICDES&$top=6`));
}

/* המילים לחיפוש: הטקסט (בלי "מק"ט", "פריט"…) וההקשר; צורות כל מילה — כמו שהיא, בלי ריבוי, בלי אות שימוש */
const partWordsOf = (t) => [...new Set(String(t ?? '').replace(/["'״׳(),.:;\-/]/g, ' ').split(/\s+/).filter((w) => w.length >= 2 && !/^\d+$/.test(w)))];
const partFinals = (x) => x.replace(/נ$/, 'ן').replace(/מ$/, 'ם').replace(/צ$/, 'ץ').replace(/פ$/, 'ף').replace(/כ$/, 'ך');
const partNoPlural = (x) => (x.length >= 5 && /(ים|ות)$/.test(x) ? partFinals(x.slice(0, -2)) : x);
const partNoPrefix = (x) => (x.length >= 4 && /^[הובלמש]/.test(x) ? x.slice(1) : x);
const partForms = (w) => [...new Set([w, partNoPlural(w), partNoPrefix(w), partNoPlural(partNoPrefix(w))])].filter((x) => x.length >= 2);
const partTerms = (text, context = '') => ({
  tw: partWordsOf(text).filter((w) => !/^(מק"?ט|מקט|פריט|של|עם|את|על)$/.test(w)),
  cw: partWordsOf(context).filter((w) => w.length >= 3).slice(0, 6)
});

/**
 * דירוג פריטים מול טקסט — לפי מילים מהטקסט שמופיעות בתיאור הפריט (ההקשר — חצי משקל). טהור: גם לרשימה שכבר בידינו
 * (המק"טים החדשים — ‎pd-parts.js‎). ‎[{ p, score, full }]‎ עם ‎score > 0‎; ‎full‎ — כל מילות הטקסט נמצאו בתיאור.
 */
function rankParts(list, text, context = '') {
  const { tw, cw } = partTerms(text, context);
  const has = (des, w) => partForms(w).some((f) => des.includes(f));
  return list.map((p) => {
    const des = String(p.PARTDES ?? '');
    const hitT = tw.filter((w) => has(des, w)).length;
    const hitC = cw.filter((w) => has(des, w)).length;
    return { p, score: hitT + hitC / 2, full: tw.length > 0 && hitT === tw.length };
  }).filter((c) => c.score > 0).sort((a, b) => b.score - a.score || String(a.p.PARTDES).length - String(b.p.PARTDES).length);
}

/*
 * חיפוש מק"ט בשפה חופשית: מועמדים מכל מילה בטקסט (וגם בלי אות שימוש בתחילתה — ה, ו, ב, ל, מ, ש) ומהמילים של
 * ההקשר (תיאור השורה), ודירוג לפי ‎rankParts‎.
 */
async function searchParts(company, text, context = '') {
  const { tw, cw } = partTerms(text, context);
  const probe = [...new Set([...tw.flatMap(partForms), ...cw.map(partNoPlural)])].slice(0, 14);
  const sel = '$select=PARTNAME,PARTDES,STATDES,BUD_SUBCHAPTERNAME,BUD_SUBCHAPTERDES,BUD_SUBTOPICNAME,BUD_SUBTOPICDES&$top=30';
  const cand = new Map();
  for (const w of probe) {
    const list = await call(company, 'GET', `LOGPART?$filter=${enc(`contains(PARTDES,'${q(w)}') and STATDES eq 'פעיל'`)}&${sel}`).then(rows).catch(() => []);
    for (const x of list) cand.set(x.PARTNAME, x);
  }
  return rankParts([...cand.values()], text, context);
}

/*
 * 🆕 מק"טים שנפתחו מאז הבדיקה הקודמת — לפי המספר הפנימי של הפריט (‎PART‎, עולה עם כל פריט חדש). קריאה אחת קטנה
 * במקום חיפוש בכל הקטלוג (בדוח הטרנזקציות של נובמבר — כרטיס פריט 486,772 שורות, בעיקר מהחיפוש החוזר ב-‎pd-parts.js‎).
 * ‎after = null‎ — רק נקודת ההתחלה (המספר הגבוה היום), בלי פריטים. ‎{ last, parts }‎.
 * ‎PART‎ סגור ל-API — ‎PriorityError‎ עם ‎noPart = true‎ (המשתמש עובר לחיפוש לפי תיאור).
 */
const NEW_PARTS_TOP = 200;
async function newParts(company, after = null) {
  const sel = 'PART,PARTNAME,PARTDES,STATDES,BUD_SUBCHAPTERNAME,BUD_SUBCHAPTERDES,BUD_SUBTOPICNAME,BUD_SUBTOPICDES';
  try {
    if (after == null) {
      const top = rows(await call(company, 'GET', 'LOGPART?$select=PART&$orderby=PART%20desc&$top=1'))[0];
      return { last: Number(top?.PART) || 0, parts: [] };
    }
    const list = rows(await call(company, 'GET',
      `LOGPART?$filter=${enc(`PART gt ${Number(after) || 0}`)}&$select=${sel}&$orderby=PART&$top=${NEW_PARTS_TOP}`));
    const last = list.reduce((m, p) => Math.max(m, Number(p.PART) || 0), Number(after) || 0);
    return { last, parts: list };
  } catch (err) {
    // 400 שאינו מכסה — השאילתה עצמה נדחתה: ‎PART‎ (או המיון לפיו) לא פתוח ל-API בחברה הזו
    if (err.status === 400 && !isLimitError(err)) err.noPart = true;
    throw err;
  }
}

/** פריט לפי קוד, עם תת הפרק והמשאב שלו */
async function partByCode(company, code) {
  const list = rows(await call(company, 'GET', `LOGPART?$filter=${enc(`PARTNAME eq '${q(code)}'`)}&$select=PARTNAME,PARTDES,STATDES,BUD_SUBCHAPTERNAME,BUD_SUBCHAPTERDES,BUD_SUBTOPICNAME,BUD_SUBTOPICDES&$top=1`));
  return list[0] ?? null;
}

/**
 * תת הפרק והמשאב שבהם החברה קולטת בדרך כלל את המק"ט הכללי ‎000‎ (לפי 300 הקבלות האחרונות),
 * ואם אין — "101 כללי" / "98-10 כללי" כשהם קיימים בחברה. נשמר לשעה.
 */
/** הקידוד "כללי" — תת פרק 101 כללי, משאב 98-10 כללי (זהה בכל החברות; לא קיים בעותק הבדיקה test11) */
const GENERAL = { chapter: '101', chapterDes: 'כללי', topic: '98-10', topicDes: 'כללי' };
const generalCache = new Map();
async function generalCoding(company) {
  const hit = generalCache.get(company);
  if (hit && Date.now() - hit.at < 3600000) return hit.v;
  let v = null;
  try {
    const grs = rows(await call(company, 'GET',
      `DOCUMENTS_P?$filter=${enc("STATDES ne 'מבוטלת'")}&$select=DOCNO&$orderby=CURDATE%20desc&$top=300`
      + `&$expand=TRANSORDER_P_SUBFORM($select=${LINE_SEL};$filter=${enc("PARTNAME eq '000'")})`));
    const count = new Map();
    for (const l of grs.flatMap((g) => g.TRANSORDER_P_SUBFORM ?? [])) {
      if (!l.BUD_SUBCHAPTERNAME || !l.BUD_SUBTOPICNAME) continue;
      const k = `${l.BUD_SUBCHAPTERNAME}|${l.BUD_SUBTOPICNAME}`;
      const e = count.get(k) ?? { n: 0, l };
      e.n += 1; count.set(k, e);
    }
    const best = [...count.values()].sort((a, b) => b.n - a.n)[0]?.l;
    if (best) v = { chapter: best.BUD_SUBCHAPTERNAME, chapterDes: best.BUD_SUBCHAPTERDES ?? '', topic: best.BUD_SUBTOPICNAME, topicDes: best.BUD_SUBTOPICDES ?? '' };
  } catch (err) {
    console.error(`[משימון] קידוד כללי (${company}):`, err.message);
  }
  if (!v) {
    try {
      const p = rows(await call(company, 'GET', `LOGPART?$filter=${enc("BUD_SUBCHAPTERNAME eq '101' and BUD_SUBTOPICNAME eq '98-10'")}&$select=BUD_SUBCHAPTERDES,BUD_SUBTOPICDES&$top=1`))[0];
      if (p) v = { chapter: '101', chapterDes: p.BUD_SUBCHAPTERDES ?? 'כללי', topic: '98-10', topicDes: p.BUD_SUBTOPICDES ?? 'כללי' };
    } catch { /* בלי קידוד כללי */ }
  }
  generalCache.set(company, { at: Date.now(), v });
  return v;
}

/** תת הפרק שבו הספק נקלט בפעם האחרונה — הצעה לשורות בפריט כללי */
async function lastSubchapter(company, supname) {
  const grs = rows(await call(company, 'GET',
    `DOCUMENTS_P?$filter=${enc(`SUPNAME eq '${q(supname)}' and STATDES ne 'מבוטלת'`)}&$select=DOCNO&$orderby=CURDATE desc&$top=3`));
  for (const g of grs) {
    const l = rows(await call(company, 'GET', `${grKey(g.DOCNO)}/TRANSORDER_P_SUBFORM?$select=BUD_SUBCHAPTERNAME,BUD_SUBCHAPTERDES,BUD_SUBTOPICNAME&$top=1`))[0];
    if (l?.BUD_SUBCHAPTERNAME) return { chapter: l.BUD_SUBCHAPTERNAME, chapterDes: l.BUD_SUBCHAPTERDES ?? '', topic: l.BUD_SUBTOPICNAME ?? '' };
  }
  return null;
}

/**
 * פריוריטי דחה את תת הפרק / המשאב של השורה — בפרויקט בבקרת תקציב (‎CHECKCONV‎) תת הפרק אינו במהדורת הביצוע שלו ("יש לבחור
 * תת פרק מרשימת הבחירה"), או "יש לקשר תת פרק"
 */
/** פריוריטי חסם זמנית (מגבלת קריאות / בקשות — סקירה 29.11: "API read transactions limit exceeded") */
const isLimitError = (err) => err?.status === 429 || /transactions limit exceeded|rate limit|too many requests/i.test(String(err?.message ?? ''));
const LIMIT_TEXT = '⏳ פריוריטי חסם זמנית את הפניות מהבוט — הגענו למגבלת השימוש שלו. מה שכבר עשית שמור; נסו שוב בעוד כמה דקות.';
const isCodingError = (err) => /תת פרק|משאב/.test(String(err?.message ?? ''));

/**
 * הפרויקטים של החברה — ממסך הפרויקטים, ‎DOCUMENTS_p‎ (p קטנה; ‎DOCPROJ‎ סגור ל-API).
 * בלי המבוטלים. נשמר לשעה. אם המסך אינו זמין — מהפרויקטים שבהזמנות ובקבלות.
 */
const projectCache = new Map();
async function projects(company, { force = false } = {}) {
  const hit = projectCache.get(company);
  if (!force && hit && Date.now() - hit.at < 3600000) return hit.list;
  let list = [];
  try {
    // ‎BUD_WARHSNAME‎ — המחסן של הפרויקט; לשם נקלטת הסחורה
    list = rows(await call(company, 'GET', 'DOCUMENTS_p?$select=DOCNO,PROJDES,STATDES,BUD_WARHSNAME&$top=2000'))
      .filter((r) => r.DOCNO && r.STATDES !== 'מבוטלת')
      .map((r) => ({ code: r.DOCNO, des: r.PROJDES ?? '', warehouse: r.BUD_WARHSNAME || '' }));
  } catch (err) {
    console.error(`[משימון] מסך הפרויקטים בפריוריטי (${company}) לא זמין:`, err.message);
  }
  if (!list.length) {
    const seen = new Map();
    for (const ent of ['PORDERS', 'DOCUMENTS_P']) {
      for (const r of rows(await call(company, 'GET', `${ent}?$select=PROJDOCNO,PROJDES&$top=2000`))) {
        if (r.PROJDOCNO && !seen.has(r.PROJDOCNO)) seen.set(r.PROJDOCNO, r.PROJDES ?? '');
      }
    }
    list = [...seen].map(([code, des]) => ({ code, des }));
  }
  list.sort((a, b) => a.code.localeCompare(b.code));
  projectCache.set(company, { at: Date.now(), list });
  return list;
}

/*
 * חיפוש פרויקט בשפה חופשית — "חיפה", "49", "זה לאלעד, במגרש 49 הצפוני", "מבואות 207".
 *  • כתיב: בלי מקפים וגרשיים, אותיות סופיות כרגילות ("צפון" ~ "הצפוני"); "יי"/"וו" כפולים כאחד ("נהרייה" = "נהריה", "קריית" = "קרית"),
 *    ו"יוקנעם" = "יקנעם".
 *  • אותיות שימוש: "באלעד", "לחיפה", "הצפוני", "ובמגרש" — המילה גם בלעדיהן.
 *  • מילה תואמת כשהיא תחילת מילה בשם, או חלק ממנה (מ-3 אותיות), או שמילה בשם היא
 *    תחילתה ("הצפוני" ← "צפון"). מספר — רק מספר שלם ("207" לא תואם "2070").
 *  • מילות קישור ("זה", "של", "במגרש", "פרויקט") — מדולגות.
 * מה שהקוד לא מוצא כך — ה-AI מתאים מול הרשימה (‎skills/goods-receipt.md‎, ‎project‎).
 */
const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
const normWord = (w) => String(w).replace(/["'`״׳]/g, '').replace(/[ךםןףץ]/g, (c) => FINALS[c])
  .replace(/יי/g, 'י').replace(/וו/g, 'ו').replace(/^יוק/, 'יק').toLowerCase();
const wordsOf = (s) => String(s ?? '').split(/[\s,.\-–/()!?:;]+/).map(normWord).filter(Boolean);
const PROJECT_STOP = new Set(['פרויקט', 'הפרויקט', 'בפרויקט', 'לפרויקט', 'מגרש', 'במגרש', 'למגרש', 'המגרש', 'אתר', 'באתר', 'לאתר',
  'של', 'שלי', 'זה', 'זו', 'הוא', 'היא', 'את', 'אל', 'על', 'עם', 'עבור', 'בשביל', 'לי', 'כן', 'לא', 'בע', 'מ', 'בעמ', 'אני', 'חושב', 'נראה', 'כנראה']);
/** המילה, ובלי אותיות שימוש בתחילתה ("באלעד" ← "אלעד", "ובמגרש" ← "מגרש") */
function variants(q) {
  const out = [q];
  const two = q.match(/^(וב|ול|ומ|וה|וכ|של|מה|לה|בה|כש|שב|של)(.{2,})$/);
  if (two) out.push(two[2]);
  const one = q.match(/^[בלמהוכש](.{2,})$/);
  if (one) out.push(one[1]);
  return out;
}
function wordMatches(q, w) {
  if (/^\d+$/.test(q)) return w === q;
  return w.startsWith(q) || (q.length >= 3 && w.includes(q)) || (w.length >= 3 && !/^\d+$/.test(w) && q.startsWith(w));
}
const queryWords = (text) => wordsOf(text).filter((q) => (q.length >= 2 || /^\d+$/.test(q)) && !PROJECT_STOP.has(q));
/**
 * @param {Array<{code, des}>} list
 * @param {string} text
 * @param {{all?: boolean}} [opts]  ‎all‎ — כל המילים חייבות להתאים (העובד כתב שם); אחרת — לפי כמה התאימו (רמז מהמסמך)
 */
function matchProjects(list, text, { all = false } = {}) {
  const qs = queryWords(text);
  if (!qs.length) return [];
  return list.map((p) => {
    const ws = wordsOf(`${p.des} ${p.alias ?? ''}`);
    const hits = qs.filter((q) => variants(q).some((v) => ws.some((w) => wordMatches(v, w)))).length;
    return { ...p, score: hits };
  }).filter((p) => (all ? p.score === qs.length : p.score > 0))
    .sort((a, b) => b.score - a.score || a.des.localeCompare(b.des, 'he'));
}

/** ה-GR כפי שנשמר — כותרת, שורות, נספחים, דו-שיח פנימי */
async function readReceipt(company, docno) {
  const k = grKey(docno);
  const h = strip(await call(company, 'GET', `${k}?$select=DOCNO,CURDATE,SUPNAME,CDES,BOOKNUM,PROJDOCNO,PROJDES,TOWARHSNAME,TOWARHSDES,STATDES,DETAILS,QPRICE,PERCENT,DISPRICE,VAT,TOTPRICE,MED_MXPAYCODE,MED_MXPAYDES`));
  const lines = rows(await call(company, 'GET', `${k}/TRANSORDER_P_SUBFORM?$select=KLINE,PARTNAME,PDES,TQUANT,TUNITNAME,PRICE,PERCENT,QPRICE,ORDNAME,OLINE,BUD_SUBCHAPTERNAME,BUD_SUBCHAPTERDES,BUD_SUBTOPICNAME`))
    .sort((a, b) => a.KLINE - b.KLINE);
  const files = rows(await call(company, 'GET', `${k}/EXTFILES_SUBFORM?$select=EXTFILENUM,EXTFILEDES,SUFFIX`));
  return { ...h, lines, files };
}

// ---------------------------------------------------------------------------
// כתיבה — קבלת סחורה
// ---------------------------------------------------------------------------

/*
 * תנאי תשלום (‎MED_MXPAYCODE‎ ב-GR). מסך תנאי התשלום (‎PAY‎) סגור ל-API, ולכן הרשימה
 * כאן — הקודים שבשימוש בהזמנות, בספקים ובקבלות הסחורה, זהים בכל החברות שנבדקו
 * (a160226, test11, elad1). ברירת המחדל: ‎04‎ = שוטף + 45. פריוריטי דוחה קוד שאינו קיים.
 */
const PAY_TERMS = [
  { code: '01', name: 'שוטף', days: 0 },
  { code: '02', name: 'ש15', days: 15 },
  { code: '03', name: 'ש30', days: 30 },
  { code: '04', name: 'ש45', days: 45 },
  { code: '05', name: 'ש60', days: 60 },
  { code: '08', name: 'ש75', days: 75 },
  { code: '06', name: 'ש90', days: 90 }
];
const DEFAULT_PAY = '04';
const payTerm = (code) => PAY_TERMS.find((p) => p.code === code) ?? null;
const payLabel = (code) => { const p = payTerm(code); return !p ? code : p.days ? `שוטף + ${p.days}` : 'שוטף'; };
/**
 * תנאי התשלום שבטקסט: "שוטף 60", "שוטף+30", "ש60", "שוטף פלוס 90", "שוטף" לבד.
 * ‎null‎ — לא נאמר תנאי תשלום. ‎{ unknown: 75 }‎ — נאמר מספר ימים שאין לו קוד.
 */
/**
 * מועד התשלום — מתאריך החשבונית: "שוטף" = סוף החודש של התאריך; "שוטף + N" = סוף החודש ועוד N ימים.
 * ‎YYYY-MM-DD‎, או ריק כשאין תאריך או קוד.
 */
function dueDate(code, docDate) {
  const p = payTerm(code);
  const m = String(docDate ?? '').match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!p || !m) return '';
  const eom = new Date(Date.UTC(Number(m[1]), Number(m[2]), 0));        // היום האחרון בחודש
  eom.setUTCDate(eom.getUTCDate() + p.days);
  return eom.toISOString().slice(0, 10);
}

function payFromText(text) {
  const t = String(text ?? '').replace(/["'״׳]/g, '');
  // "לשוטף 15", "בשוטף 30" — אות שימוש לפני "שוטף" (יומן 17.12.26: "לתקן את התשלום לשוטף 15" לא זוהה בטיוטא)
  const m = t.match(/(?:^|[\s,])(?:[לבו]?שוטף|ש)\s*(?:\+|פלוס)?\s*(\d{1,3})(?!\d)/);
  if (m) {
    const days = Number(m[1]);
    const p = PAY_TERMS.find((x) => x.days === days);
    return p ? p : { unknown: days };
  }
  if (/(?:^|[\s,])[לבו]?שוטף(?:$|[\s,.!])/.test(t)) return payTerm('01');
  return null;
}

/**
 * מסך המחסנים (‎WAREHOUSES‎) — הרשימה של החברה, בלי הלא-פעילים. ‎project‎ — הפרויקט שהמחסן משויך
 * אליו (‎DOCNO‎). נשמר לשעה. ‎null‎ — המסך לא זמין (אז לא מסננים לפיו).
 */
const warehouseCache = new Map();
async function warehouses(company) {
  const hit = warehouseCache.get(company);
  if (hit && Date.now() - hit.at < 3600000) return hit.list;
  let list = null;
  try {
    list = rows(await call(company, 'GET', 'WAREHOUSES?$select=WARHSNAME,WARHSDES,DOCNO,PROJDES,INACTIVE&$top=2000'))
      .filter((r) => r.WARHSNAME && !r.INACTIVE)
      .map((r) => ({ code: r.WARHSNAME, name: r.WARHSDES ?? '', project: r.DOCNO || '', projectDes: r.PROJDES ?? '' }));
    warehouseCache.set(company, { at: Date.now(), list });
  } catch (err) {
    console.error(`[משימון] מסך המחסנים בפריוריטי (${company}) לא זמין:`, err.message);
  }
  return list;
}

/** המחסן קיים ופעיל בחברה (כשמסך המחסנים לא זמין — מניחים שכן) */
async function warehouseExists(company, code) {
  const list = await warehouses(company);
  return !list || list.some((w) => w.code === code);
}

/** מחסן ברירת המחדל של החברה: ‎Main‎ אם קיים, אחרת המחסן היחיד שאינו של פרויקט */
/** ‎main‎ — המחסן הראשי מההגדרות ("מחסן, כשלפרויקט אין"; ‎priority-settings.js‎) */
async function defaultWarehouse(company, main = 'Main') {
  const list = await warehouses(company);
  if (!list || list.some((w) => w.code === main)) return main;
  const free = list.filter((w) => !w.project);
  return (free.length === 1 ? free[0] : list.length === 1 ? list[0] : null)?.code ?? main;
}

/**
 * המחסנים של הפרויקט: קודם מסך המחסנים — המחסנים ששויכו לפרויקט (‎WAREHOUSES.DOCNO‎); כשאין —
 * המחסנים שאליהם נקלטו בפועל קבלות של הפרויקט, רק כאלה שקיימים במסך המחסנים.
 * ‎[{ code, name, n, linked }]‎; ‎n‎ — מספר הקבלות שנקלטו אליו בפרויקט.
 */
async function projectWarehouses(company, project) {
  if (!project) return [];
  const [list, used] = await Promise.all([
    warehouses(company),
    call(company, 'GET', `DOCUMENTS_P?$filter=${enc(`PROJDOCNO eq '${q(project)}' and STATDES ne 'מבוטלת'`)}&$select=TOWARHSNAME,TOWARHSDES&$orderby=CURDATE%20desc&$top=200`)
      .then(rows).catch(() => [])
  ]);
  const count = new Map();
  for (const r of used) if (r.TOWARHSNAME) count.set(r.TOWARHSNAME, (count.get(r.TOWARHSNAME) ?? 0) + 1);
  const linked = (list ?? []).filter((w) => w.project === project);
  if (linked.length) {
    return linked.map((w) => ({ code: w.code, name: w.name, n: count.get(w.code) ?? 0, linked: true })).sort((a, b) => b.n - a.n);
  }
  const m = new Map();
  for (const r of used) {
    if (!r.TOWARHSNAME || (list && !list.some((w) => w.code === r.TOWARHSNAME))) continue;
    const e = m.get(r.TOWARHSNAME) ?? { code: r.TOWARHSNAME, name: r.TOWARHSDES || list?.find((w) => w.code === r.TOWARHSNAME)?.name || '', n: 0, linked: false };
    e.n += 1;
    m.set(r.TOWARHSNAME, e);
  }
  return [...m.values()].sort((a, b) => b.n - a.n);
}

/*
 * המחסן כשאין לפרויקט מחסן משויך ואין קבלות קודמות: מחסן הפרויקט שבמסך הפרויקטים
 * (‎BUD_WARHSNAME‎) — רק אם הוא קיים במסך המחסנים (בדניה הירוקה "01" אינו קיים); אחרת מחסן
 * ברירת המחדל של החברה (‎Main‎).
 */
async function warehouseOf(company, project, main = 'Main') {
  try {
    const opts = await projectWarehouses(company, project);
    if (opts.length) return opts[0].code;
    const pw = project && (await projects(company)).find((x) => x.code === project)?.warehouse;
    if (pw && await warehouseExists(company, pw)) return pw;
    return await defaultWarehouse(company, main);
  } catch (err) {
    console.error(`[משימון] מחסן לפרויקט ${project} (${company}):`, err.message);
    return main;
  }
}

/*
 * קודי מס בקבלת סחורה (‎TAXCODE‎; מסך המסים סגור ל-API — הרשימה מהמסך בפריוריטי):
 *   000 פטור ממע"מ · 002 מע"מ תשומות (ברירת המחדל) · 003 מע"מ תשומות לנכסים ·
 *   006 מע"מ נקבע ידנית · 007 מע"מ בשיעור 0.
 * אגרה, ארנונה, שכר דירה, עוסק פטור — ‎000‎.
 */
const TAX_CODES = { '000': 'פטור ממע"מ', '002': 'מע"מ תשומות', '003': 'מע"מ תשומות לנכסים', '006': 'מע"מ נקבע ידנית', '007': 'מע"מ בשיעור 0' };
const NO_VAT_CODE = '000';

/** GR טיוטא. ‎project‎ — כשיש הזמנה, הפרויקט שלה. ‎warehouse‎ — המחסן של הפרויקט */
async function createReceipt(company, { supname, booknum, date, project, warehouse = 'Main', payCode = DEFAULT_PAY }) {
  const body = { SUPNAME: supname, TOWARHSNAME: warehouse, MED_MXPAYCODE: payCode };
  if (booknum) body.BOOKNUM = String(booknum).slice(0, 20);
  if (date) body.CURDATE = `${date}T00:00:00Z`;
  if (project) body.PROJDOCNO = project;
  const r = await call(company, 'POST', 'DOCUMENTS_P', body);
  return r.DOCNO;
}

/**
 * שורה מהזמנה: ‎DOCPORDI_SUBFORM‎ של ה-GR מציג את כל השורות הפתוחות של הספק;
 * סימון (‎FLAG=Y‎) יוצר שורת GR מקושרת (מחיר, תת פרק ופרויקט מההזמנה), בכמות 0.
 * אחר כך — הכמות שהתקבלה בפועל.
 */
async function addOrderLine(company, docno, { ordname, line, qty }) {
  const k = grKey(docno);
  const open = rows(await call(company, 'GET', `${k}/DOCPORDI_SUBFORM`));
  const target = open.find((x) => x.ORDNAME === ordname && Number(x.LINE) === Number(line));
  if (!target) throw new PriorityError(`שורה ${line} בהזמנה ${ordname} אינה פתוחה לקבלה`);
  const before = new Set(rows(await call(company, 'GET', `${k}/TRANSORDER_P_SUBFORM?$select=KLINE`)).map((x) => x.KLINE));
  await call(company, 'PATCH', `${k}/DOCPORDI_SUBFORM(KLINE=${target.KLINE},ORD=${target.ORD})`, { FLAG: 'Y' });
  const created = rows(await call(company, 'GET', `${k}/TRANSORDER_P_SUBFORM?$select=KLINE,ORDNAME,OLINE`))
    .find((x) => !before.has(x.KLINE) && x.ORDNAME === ordname);
  if (!created) throw new PriorityError(`שורה ${line} בהזמנה ${ordname} לא נמשכה ל-GR`);
  await call(company, 'PATCH', `${k}/TRANSORDER_P_SUBFORM(KLINE=${created.KLINE},TYPE='P')`, { TQUANT: qty });
  return created.KLINE;
}

/** שורה בלי הזמנה — פריט (או ‎000‎ כללי עם תיאור הספק) */
async function addFreeLine(company, docno, { part = '000', description, qty, price, discount = 0, chapter, topic }) {
  const body = { PARTNAME: part, TQUANT: qty, PRICE: price };
  if (part === '000' && description) body.PDES = String(description).slice(0, 48);
  if (discount) body.PERCENT = discount;
  if (chapter) body.BUD_SUBCHAPTERNAME = chapter;
  if (topic) body.BUD_SUBTOPICNAME = topic;
  const r = await call(company, 'POST', `${grKey(docno)}/TRANSORDER_P_SUBFORM`, body);
  return r.KLINE;
}

/** תיאור שורה (‎PDES‎) — במק"ט הכללי 000 */
const setLineDes = (company, docno, kline, des) =>
  call(company, 'PATCH', `${grKey(docno)}/TRANSORDER_P_SUBFORM(KLINE=${Number(kline)},TYPE='P')`, { PDES: String(des).slice(0, 48) });

const setLineQty = (company, docno, kline, qty) =>
  call(company, 'PATCH', `${grKey(docno)}/TRANSORDER_P_SUBFORM(KLINE=${Number(kline)},TYPE='P')`, { TQUANT: qty });

const setHeader = (company, docno, fields) => call(company, 'PATCH', grKey(docno), fields);

/** נספח — תמונה או PDF, כ-data URI */
async function attach(company, docno, { buf, mime, description }) {
  const uri = `data:${mime || 'image/jpeg'};base64,${buf.toString('base64')}`;
  const r = await call(company, 'POST', `${grKey(docno)}/EXTFILES_SUBFORM`, { EXTFILEDES: String(description ?? '').slice(0, 80), EXTFILENAME: uri });
  return r?.EXTFILENUM ?? null;
}

/** מחיקת נספח מה-GR (ביטול נספח שצורף בטעות) */
const deleteAttachment = (company, docno, num) => call(company, 'DELETE', `${grKey(docno)}/EXTFILES_SUBFORM(EXTFILENUM=${Number(num)})`);

/** דו-שיח פנימי — מי קיבל, ממה, ומה תוקן. מחליף את הטקסט הקיים */
async function setDialog(company, docno, lines) {
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const TEXT = lines.filter(Boolean).map((l) => `<p>${esc(l)}</p>`).join('');
  const k = `${grKey(docno)}/INTERNALDIALOGTEXT_SUBFORM`;
  try {
    await call(company, 'POST', k, { TEXT });
  } catch (err) {
    await call(company, 'PATCH', k, { TEXT });
  }
}

/** הדו-שיח הפנימי כשורות טקסט */
async function readDialog(company, docno) {
  let d;
  try { d = await call(company, 'GET', `${grKey(docno)}/INTERNALDIALOGTEXT_SUBFORM`); } catch (err) { if (err.status === 404) return []; throw err; }
  const ent = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' };
  return String(d?.TEXT ?? '').replace(/<style[\s\S]*?<\/style>/gi, '').split(/<\/p>|<br\s*\/?>/i)
    .map((x) => x.replace(/<[^>]+>/g, '').replace(/&[a-z#0-9]+;/gi, (e) => ent[e] ?? e).trim()).filter(Boolean);
}

/** הופך את ה-GR לסופי. אם פריוריטי דורש פעולה מהממשק — השגיאה עולה כמו שהיא */
const finalizeReceipt = (company, docno) => call(company, 'PATCH', grKey(docno), { STATDES: 'סופית' });

/**
 * ביטול טיוטא שלא אושרה. חשוב: שורה מהזמנה מורידה את היתרה בהזמנה כבר בטיוטא,
 * ולכן טיוטא נטושה חייבת להתבטל. פריוריטי אינו מוחק תעודה ואינו מבטל תעודה
 * עם שורות — קודם השורות, אחר כך הסטטוס.
 */
/** מחיקת כל השורות של טיוטא — לבנייה מחדש של השורות באותו GR */
async function deleteLines(company, docno) {
  const k = grKey(docno);
  for (const l of rows(await call(company, 'GET', `${k}/TRANSORDER_P_SUBFORM?$select=KLINE`))) {
    await call(company, 'DELETE', `${k}/TRANSORDER_P_SUBFORM(KLINE=${l.KLINE},TYPE='P')`);
  }
}

/** הסטטוס של ה-GR בפריוריטי ("טיוטא", "סופית", "מבוטלת"); ‎null‎ — לא נמצא */
async function receiptStatus(company, docno) {
  try {
    return (await call(company, 'GET', `${grKey(docno)}?$select=STATDES`))?.STATDES ?? null;
  } catch (err) {
    if (/404|not found|לא נמצא/i.test(err.message)) return null;
    throw err;
  }
}

/**
 * ביטול — רק טיוטא. GR שכבר אושר במחשב (סופית) או בוטל — לא נוגעים בו: ‎{ skipped: status }‎.
 */
async function cancelReceipt(company, docno) {
  const k = grKey(docno);
  const status = await receiptStatus(company, docno);
  if (status !== 'טיוטא') return { skipped: status ?? 'לא נמצא' };
  for (const l of rows(await call(company, 'GET', `${k}/TRANSORDER_P_SUBFORM?$select=KLINE`))) {
    await call(company, 'DELETE', `${k}/TRANSORDER_P_SUBFORM(KLINE=${l.KLINE},TYPE='P')`);
  }
  // מספר התעודה מתפנה — אחרת פריוריטי לא יקלוט את אותה תעודה שוב. אחרי ביטול אי אפשר לעדכן
  const h = await call(company, 'GET', `${k}?$select=BOOKNUM`);
  if (h?.BOOKNUM && !String(h.BOOKNUM).endsWith('~X')) {
    await call(company, 'PATCH', k, { BOOKNUM: `${String(h.BOOKNUM).slice(0, 18)}~X` }).catch(() => {});
  }
  await call(company, 'PATCH', k, { STATDES: 'מבוטלת' });
}

// ---------------------------------------------------------------------------
// דרישת רכש (‎PURDEMANDS‎) — האפיון: "אפיון — סריקת מסמכי רכש לפריוריטי.md", "דרישת רכש"
// ---------------------------------------------------------------------------

const pdKey = (prdno) => `PURDEMANDS('${q(prdno)}')`;
/** סוג הזמנה בדרישה: ‎02‎ רכש אתרי (ברירת המחדל), ‎01‎ רכש משרדי */
const PD_TYPES = { '02': 'רכש אתרי', '01': 'רכש משרדי' };

/** דרישת רכש טיוטא. ‎date‎ — ‎YYYY-MM-DD‎ */
async function createDemand(company, { date, project, warehouse, details = '', ordType = '02', owner = null, approvalCode = null }) {
  const body = { PORDTYPECODE: ordType };
  if (approvalCode) body.CODENAME = approvalCode;
  if (owner) body.OWNERLOGIN = owner;
  if (date) body.CURDATE = `${date}T00:00:00Z`;
  if (project) body.PROJDOCNO = project;
  if (warehouse) body.WARHSNAME = warehouse;
  if (details) body.DETAILS = String(details).slice(0, 24);
  const r = await call(company, 'POST', 'PURDEMANDS', body);
  return r.PRDNO;
}

/** שורה בדרישה: פריט מהקטלוג, או ‎000‎ עם תיאור — ותת פרק ומשאב (חובה בפריוריטי: "יש לקשר תת פרק") */
async function addDemandLine(company, prdno, { part = '000', description, qty, dueDate = null, chapter, topic }) {
  const body = { PARTNAME: part, TQUANT: qty };
  if (part === '000' && description) body.PDES = String(description).slice(0, 48);
  if (chapter) body.BUD_SUBCHAPTERNAME = chapter;
  if (topic) body.BUD_SUBTOPICNAME = topic;
  if (dueDate) body.DUEDATE = `${dueDate}T00:00:00Z`;
  const r = await call(company, 'POST', `${pdKey(prdno)}/PRDITEMS_SUBFORM`, body);
  return r.KLINE;
}

const setDemand = (company, prdno, fields) => call(company, 'PATCH', pdKey(prdno), fields);

/**
 * העברה ל"מחכה לאישור" — פריוריטי ממלא את רשימת המאשרים לפי רשימת מאשרים שמתאימה לתעודה.
 * אין רשימה מתאימה (למשל בעותק הבדיקה test11) — השגיאה עולה, והדרישה נשארת טיוטא.
 */
const submitDemand = (company, prdno) => call(company, 'PATCH', pdKey(prdno), { STATDES: 'מחכה לאישור' });
const isNoApproversError = (err) => /רשימת מאשרים|רשימת המאשרים/.test(String(err?.message ?? ''));

const PD_SEL = 'PRDNO,CURDATE,STATDES,PROJDOCNO,PROJDES,WARHSNAME,OWNERLOGIN,INITUSERLOGIN,USERLOGIN,CODENAME,CODEDES,PORDTYPECODE,DETAILS';
const PDUSER_SEL = 'USERLOGIN,POSITIONDES,UFLAG,NEXTUSERLOGIN,ALTUSERLOGIN,CUSERLOGIN,UDATE';

/** הדרישה עם השורות והמאשרים */
async function readDemand(company, prdno) {
  return call(company, 'GET', `${pdKey(prdno)}?$select=${PD_SEL}&$expand=PDUSER_SUBFORM($select=${PDUSER_SEL}),`
    + 'PRDITEMS_SUBFORM($select=KLINE,PARTNAME,PDES,TQUANT,TUNITNAME,DUEDATE,BUD_SUBCHAPTERNAME,BUD_SUBCHAPTERDES,BUD_SUBTOPICNAME,BUD_SUBTOPICDES)');
}

/** הפרויקטים של הדרישות האחרונות בחברה, הנפוץ קודם — להצעה בכפתורים */
async function recentDemandProjects(company, top = 80) {
  const list = rows(await call(company, 'GET', `PURDEMANDS?$filter=${enc("STATDES ne 'מבוטלת'")}&$select=PROJDOCNO&$orderby=CURDATE%20desc&$top=${top}`));
  const n = new Map();
  for (const r of list) if (r.PROJDOCNO) n.set(r.PROJDOCNO, (n.get(r.PROJDOCNO) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1]).map(([code]) => code);
}

/**
 * רשימות המאשרים שבשימוש בדרישות החברה (‎CODENAME‎ / ‎CODEDES‎ — למשל 13 "דרישות רכש אתרי", 14 "דרישות רכש בדק").
 * מסך רשימות המאשרים סגור ל-API, ולכן מהדרישות הקודמות. הנפוצה קודם. נשמר לשעה.
 */
const codesCache = new Map();
async function demandCodes(company) {
  const hit = codesCache.get(company);
  if (hit && Date.now() - hit.at < 3600000) return hit.list;
  const list = rows(await call(company, 'GET', `PURDEMANDS?$filter=${enc("CODENAME ne ''")}&$select=CODENAME,CODEDES&$orderby=CURDATE%20desc&$top=300`));
  const m = new Map();
  for (const r of list) if (r.CODENAME) m.set(r.CODENAME, { code: r.CODENAME, des: r.CODEDES ?? r.CODENAME, n: (m.get(r.CODENAME)?.n ?? 0) + 1 });
  const out = [...m.values()].sort((a, b) => b.n - a.n);
  codesCache.set(company, { at: Date.now(), list: out });
  return out;
}

/** כל הדרישות שמחכות לאישור בחברה, עם המאשרים ומספר השורות */
async function waitingDemands(company) {
  // בלי שורות הדרישה (‎PRDITEMS‎ — 26K שורות בנובמבר, רק בשביל "3 פריטים" בהודעה): את המספר קוראים רק כשהודעה יוצאת (‎demandItems‎)
  return rows(await call(company, 'GET', `PURDEMANDS?$filter=${enc("STATDES eq 'מחכה לאישור'")}&$select=${PD_SEL}`
    + `&$expand=PDUSER_SUBFORM($select=${PDUSER_SEL})&$top=200`));
}

/** כמה שורות בדרישה — רק כשהודעה לחותם באמת יוצאת (‎priority-approvals.js‎) */
async function demandItems(company, prdno) {
  return rows(await call(company, 'GET', `${pdKey(prdno)}/PRDITEMS_SUBFORM?$select=KLINE`)).length;
}

/**
 * החותם הבא: ‎USERLOGIN‎ בכותרת (פריוריטי מציב בו את המאשר הבא כשהסבב מתחיל), ואם ריק —
 * המאשר הראשון ברשימת המאשרים שעוד לא אישר. ‎null‎ — לא ידוע (דרישה שמחכה בלי רשימת מאשרים).
 */
function nextSigner(d) {
  if (d?.USERLOGIN) return d.USERLOGIN;
  const open = (d?.PDUSER_SUBFORM ?? []).find((u) => u.UFLAG !== 'Y' && u.USERLOGIN);
  return open?.NEXTUSERLOGIN || open?.USERLOGIN || null;
}

/** ביטול טיוטא (גם עם שורות). דרישה שכבר אינה טיוטא — לא נוגעים: ‎{ skipped }‎ */
async function cancelDemand(company, prdno) {
  const d = await call(company, 'GET', `${pdKey(prdno)}?$select=STATDES`).catch(() => null);
  if (!d) return { skipped: 'לא נמצא' };
  if (d.STATDES !== 'טיוטא') return { skipped: d.STATDES };
  await call(company, 'PATCH', pdKey(prdno), { STATDES: 'מבוטלת' });
  return {};
}

/** דו-שיח פנימי של הדרישה */
async function setDemandDialog(company, prdno, lines) {
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const TEXT = lines.filter(Boolean).map((l) => `<p>${esc(l)}</p>`).join('');
  const k = `${pdKey(prdno)}/INTERNALDIALOGTEXT_SUBFORM`;
  try { await call(company, 'POST', k, { TEXT }); } catch { await call(company, 'PATCH', k, { TEXT }); }
}

/**
 * הוספה לדו-שיח הפנימי של הדרישה (בלי למחוק את מה שכבר כתוב) — להחזרה לבדיקה ולתיקון.
 * דו-שיח ריק — פריוריטי מחזיר 404, ואז זה הטקסט הראשון.
 */
async function appendDemandDialog(company, prdno, lines) {
  const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));
  const k = `${pdKey(prdno)}/INTERNALDIALOGTEXT_SUBFORM`;
  let prev = '';
  try { prev = String((await call(company, 'GET', k))?.TEXT ?? '').replace(/<style[\s\S]*?<\/style>/gi, ''); } catch (err) { if (err.status !== 404) throw err; }
  const TEXT = `${prev}${lines.filter(Boolean).map((l) => `<p>${esc(l)}</p>`).join('')}`;
  try { await call(company, 'PATCH', k, { TEXT }); } catch { await call(company, 'POST', k, { TEXT }); }
}

/** שורה בדרישה — עדכון (כמות, תיאור בפריט כללי) ומחיקה. ‎kline‎ — מספר השורה בדרישה */
const setDemandLine = (company, prdno, kline, fields) => call(company, 'PATCH', `${pdKey(prdno)}/PRDITEMS_SUBFORM(KLINE=${Number(kline)})`, fields);
const deleteDemandLine = (company, prdno, kline) => call(company, 'DELETE', `${pdKey(prdno)}/PRDITEMS_SUBFORM(KLINE=${Number(kline)})`);

/**
 * החזרה לבדיקה חוזרת: "פתיחה חוזרת" — כך עושה הרכש בפריוריטי (PD26000053, 15.11.26). מטיוטא פריוריטי חוסם
 * ("מגבלות שהוגדרו בתהליך העבודה"); השגיאה עולה כמו שהיא.
 */
const REOPEN_STATUS = 'פתיחה חוזרת';
const reopenDemand = (company, prdno) => call(company, 'PATCH', pdKey(prdno), { STATDES: REOPEN_STATUS });

/**
 * מי מוסמך להוציא הזמנות רכש — לפי פריוריטי. מסכי ההרשאות (‎EXECUSERPRIV‎, ‎MODULEUSERPRIV‎, ‎PRIVUSERS‎ ועוד) סגורים
 * ל-API, ולכן: מי שפתח הזמנת רכש (‎PORDERS.OWNERLOGIN‎) בשנה האחרונה, בכל החברות. נשמר ל-6 שעות.
 */
let buyersCache = null;
async function purchaseOrderOwners(companies) {
  if (buyersCache && Date.now() - buyersCache.at < 6 * 3600000) return buyersCache.set;
  const since = new Date(Date.now() - 365 * 86400000).toISOString().slice(0, 10);
  const set = new Set();
  for (const c of companies) {
    try {
      for (const r of rows(await call(c, 'GET', `PORDERS?$filter=${enc(`CURDATE ge ${since}T00:00:00Z and STATDES ne 'מבוטלת'`)}&$select=OWNERLOGIN&$top=2000`))) {
        if (r.OWNERLOGIN) set.add(r.OWNERLOGIN);
      }
    } catch { /* חברה בלי גישה להזמנות — מדלגים */ }
  }
  buyersCache = { at: Date.now(), set };
  return set;
}

/** נספח לדרישה — הצילום של הרשימה */
async function attachDemand(company, prdno, { buf, mime, description }) {
  const uri = `data:${mime || 'image/jpeg'};base64,${buf.toString('base64')}`;
  const r = await call(company, 'POST', `${pdKey(prdno)}/EXTFILES_SUBFORM`, { EXTFILEDES: String(description ?? '').slice(0, 80), EXTFILENAME: uri });
  return r?.EXTFILENUM ?? null;
}

/**
 * משתמשי פריוריטי (מסך ‎USERSB‎ — פתוח ל-API; ‎USERS‎ סגור): שם משתמש ("Eladh", "MatanR"), שם בעברית, מייל
 * וטלפון. המשתמשים משותפים לכל החברות, ולכן נקרא מהחברה הראשונה שאפשר. נשמר ל-6 שעות.
 */
let usersCache = null;
/**
 * 💰 רשימת משתמשי פריוריטי — ליום, ונשמרת במסד (‎priority_users_cache‎, 02.12.26): הסבב של "ממתין לאישורך" צריך אותה כל
 * 10 דקות, והמטמון בזיכרון בלבד נמחק בכל הפעלה מחדש של השרת (כל פריסה) — ‎USERSB‎ ~700 שורות ביום. משתמש חדש מופיע עד למחרת
 */
const USERS_KEY = 'priority_users_cache';
const USERS_TTL = 24 * 3600000;
// רק השדות שבשימוש — הרשימה נשמרת במסד (צמצום מידע: בלי הטלפון הנייד של העובדים)
const USER_FIELDS = ['USERLOGIN', 'SNAME', 'FIRSTNAME', 'FAMILYNAME', 'EMAIL', 'STATDES', 'POSITIONDES'];
const userFields = (u) => Object.fromEntries(USER_FIELDS.filter((k) => u[k] !== undefined).map((k) => [k, u[k]]));
async function priorityUsers() {
  if (!usersCache) {
    const saved = D.getSetting(USERS_KEY, null);
    if (saved?.at && Array.isArray(saved.list) && saved.list.length) {
      usersCache = { at: Date.parse(saved.at), list: saved.list.map(userFields) };
      // מטמון מלפני 03.12.26 — עם הטלפון הנייד: נשמר מחדש בלעדיו
      if (saved.list.some((u) => 'CELLPHONE' in u)) D.setSetting(USERS_KEY, { at: saved.at, list: usersCache.list });
    }
  }
  if (usersCache && Date.now() - usersCache.at < USERS_TTL) return usersCache.list;
  const from = [...new Set([...allowed(), ...COMPANIES.filter((c) => !c.test).map((c) => c.code)])];
  let list = null, last = null;
  for (const c of from) {
    try {
      list = rows(await call(c, 'GET', `USERSB?$select=${USER_FIELDS.join(',')}&$top=2000`));
      break;
    } catch (err) { last = err; }
  }
  if (!list) throw last ?? new PriorityError('מסך המשתמשים אינו זמין');
  usersCache = { at: Date.now(), list: list.filter((u) => u.USERLOGIN).map(userFields) };
  D.setSetting(USERS_KEY, { at: new Date(usersCache.at).toISOString(), list: usersCache.list });
  return usersCache.list;
}

/**
 * צירופי תת פרק ומשאב שבשימוש בחברה — מקטלוג הפריטים (מסכי תתי הפרקים והמשאבים סגורים ל-API).
 * ‎[{ chapter, chapterDes, topic, topicDes, n }]‎ לפי מספר הפריטים. נשמר ל-12 שעות.
 */
const pairsCache = new Map();
async function budgetPairs(company) {
  const hit = pairsCache.get(company);
  if (hit && Date.now() - hit.at < 12 * 3600000) return hit.list;
  const m = new Map();
  const PAGE = 2000;
  for (let skip = 0; skip < 40000; skip += PAGE) {
    const page = rows(await call(company, 'GET', `LOGPART?$filter=${enc("STATDES eq 'פעיל'")}`
      + `&$select=PARTNAME,BUD_SUBCHAPTERNAME,BUD_SUBCHAPTERDES,BUD_SUBTOPICNAME,BUD_SUBTOPICDES&$top=${PAGE}&$skip=${skip}`));
    for (const p of page) {
      if (!p.BUD_SUBCHAPTERNAME || !p.BUD_SUBTOPICNAME) continue;
      const k = `${p.BUD_SUBCHAPTERNAME}|${p.BUD_SUBTOPICNAME}`;
      const e = m.get(k) ?? { chapter: p.BUD_SUBCHAPTERNAME, chapterDes: p.BUD_SUBCHAPTERDES ?? '', topic: p.BUD_SUBTOPICNAME, topicDes: p.BUD_SUBTOPICDES ?? '', n: 0 };
      e.n += 1;
      m.set(k, e);
    }
    if (page.length < PAGE) break;
  }
  const list = [...m.values()].sort((a, b) => b.n - a.n);
  pairsCache.set(company, { at: Date.now(), list });
  return list;
}

/**
 * 🛒 ספקים לפנייה להצעת מחיר (‎ai/rfq.js‎) — לפי מילה בשם הספק ("ברזל", "חשמל", "כלי עבודה").
 * המייל והטלפון מכרטיס הספק; אם השדות האלה לא פתוחים ל-API — בלעדיהם (ואז המייל מהאלפון / מהמיילים).
 * לבדוק מול פריוריטי אמיתי: שמות השדות ‎EMAIL‎ / ‎PHONE‎ ב-‎SUPPLIERS‎.
 */
async function suppliersByWords(company, words) {
  const out = new Map();
  for (const w of words.filter((x) => String(x).length >= 3).slice(0, 4)) {
    const f = `$filter=${enc(`contains(SUPDES,'${q(w)}')`)}&$top=15`;
    let list;
    try {
      list = rows(await call(company, 'GET', `SUPPLIERS?${f}&$select=SUPNAME,SUPDES,STATDES,EMAIL,PHONE`));
    } catch {
      try { list = rows(await call(company, 'GET', `SUPPLIERS?${f}&$select=SUPNAME,SUPDES,STATDES`)); } catch { list = []; }
    }
    // ‎contains‎ מוצא גם בתוך מילה ("כלי" ב"אדריכלים") — רק מילה שמתחילה במילת החיפוש (אחרי ו/ה/ב/ל/מ/ש)
    const word = new RegExp(`(^|[\\s,.()\\-"'׳])[והבלמש]?${String(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`);
    for (const x of list.filter(activeSupplier).filter((y) => word.test(String(y.SUPDES ?? '')))) out.set(x.SUPNAME, { code: x.SUPNAME, name: String(x.SUPDES ?? '').trim(), email: String(x.EMAIL ?? '').trim().toLowerCase(), phone: String(x.PHONE ?? '').trim() });
  }
  return [...out.values()];
}

/**
 * 🗂 שאלות על נתונים (‎ai/agents.js‎, הסוכן "רכש ופריוריטי") — קריאה בלבד: הזמנות מאושרות של פרויקט, עם
 * השורות, תאריך האספקה (‎DUEDATE‎) והיתרה שעוד לא התקבלה. ‎item‎ — מילה מתיאור הפריט, לסינון.
 */
async function ordersByProject(company, projdocno, { item = '', top = 25 } = {}) {
  const list = rows(await call(company, 'GET',
    `PORDERS?$filter=${enc(`PROJDOCNO eq '${q(projdocno)}' and STATDES eq 'אושרה'`)}&$select=ORDNAME,SUPNAME,CDES,CURDATE,PROJDOCNO,PROJDES&$top=${top}&$orderby=CURDATE desc`));
  const out = [];
  const word = String(item ?? '').trim();
  for (const o of list) {
    const lines = rows(await call(company, 'GET', `PORDERS('${q(o.ORDNAME)}')/PORDERITEMS_SUBFORM?$select=LINE,PARTNAME,PDES,TQUANT,TBALANCE,TUNITNAME,PRICE,DUEDATE`))
      .filter((l) => (l.TBALANCE ?? 0) > 0 && (!word || String(l.PDES ?? '').includes(word)));
    if (lines.length) out.push({ ...o, lines });
  }
  return out;
}

// ---------------------------------------------------------------------------
// 🏷️ מחירוני ספקים ו"מוצרים לספק" (‎po-pricelist.js‎; נבדק ב-test11 וב-a160226, 22.11.26)
//   ‎SUPPRICELIST‎ — מחירון (מפתח: ‎SUPPLNAME‎ + ‎SUPPLDATE‎), ‎SPARTPRICE_SUBFORM‎ — הפריטים (מפתח: ‎PART‎ + ‎QUANT‎),
//   ‎MEDR_PROJPRICELIST_SUBFORM‎ — "פרויקטים למחירון" (ריק = מחירון כללי). ‎SUPPLIERS/SUPPART_SUBFORM‎ — מוצרים לספק
//   (פריוריטי מקבל אותו פריט פעמיים — בודקים לפני שמוסיפים).
// ---------------------------------------------------------------------------

const priceListKey = (name, date) => `SUPPRICELIST(SUPPLNAME='${q(name)}',SUPPLDATE=${String(date).replace(/\.\d+Z$/, 'Z')})`;

/** מחירוני הספק שלא בוטלו: ‎[{ name, des, date, code, projects: [DOCNO], parts: Set }]‎ */
async function supplierPriceLists(company, supname) {
  const f = enc(`SUPNAME eq '${q(supname)}'`);
  const list = rows(await call(company, 'GET', `SUPPRICELIST?$filter=${f}&$select=SUPPLNAME,SUPPLDES,SUPPLDATE,EXPIRYDATE,CODE,MEDR_CANCEL`
    + '&$expand=MEDR_PROJPRICELIST_SUBFORM($select=DOCNO,PROJDES),SPARTPRICE_SUBFORM($select=PARTNAME,QUANT,PRICE)&$top=50'));
  const now = Date.now();
  return list
    .filter((l) => !l.MEDR_CANCEL && !(l.EXPIRYDATE && Date.parse(l.EXPIRYDATE) < now))
    .map((l) => ({
      name: l.SUPPLNAME, des: l.SUPPLDES ?? '', date: l.SUPPLDATE, code: l.CODE ?? '',
      projects: (l.MEDR_PROJPRICELIST_SUBFORM ?? []).map((p) => p.DOCNO).filter(Boolean),
      projectNames: (l.MEDR_PROJPRICELIST_SUBFORM ?? []).map((p) => p.PROJDES).filter(Boolean),
      parts: new Set((l.SPARTPRICE_SUBFORM ?? []).map((x) => x.PARTNAME))
    }));
}

/** פריט למחירון. מחזיר ‎{ PART, QUANT }‎ — המפתח למחיקה */
async function addPriceListItem(company, list, { part, price, quant = 1 }) {
  const r = await call(company, 'POST', `${priceListKey(list.name, list.date)}/SPARTPRICE_SUBFORM`, { PARTNAME: part, QUANT: quant, PRICE: price });
  return { PART: r?.PART ?? null, QUANT: r?.QUANT ?? quant };
}

const deletePriceListItem = (company, list, { PART, QUANT = 1 }) =>
  call(company, 'DELETE', `${priceListKey(list.name, list.date)}/SPARTPRICE_SUBFORM(QUANT=${Number(QUANT)},PART=${Number(PART)})`);

/**
 * 🏷️ פתיחת מחירון לספק (מהמסך "פריטים למחירון", הוחלט 06.12.26 — עד אז רק הודענו). מחירון כללי, בלי פרויקטים, מהיום.
 * נבדק ב-test11 (06.12.26): פריוריטי **לא** ממספר מחירון לבד ("חסר קוד מחירון ספק"). ‎SUPPLNAME‎ — עד 8 תווים, ‎SUPPLDES‎ — עד 16.
 * הקוד: קוד הספק (כמו ‎0004‎ / ‎0004-1‎ ב-a160226); תפוס או ארוך מ-8 — ‎-1‎, ‎-2‎… על 8 התווים האחרונים שנכנסים.
 * מחזיר ‎{ name, date }‎ — המפתח של המחירון.
 */
const PL_NAME_MAX = 8;
const PL_DES_MAX = 16;
function priceListNames(supname, taken) {
  const code = String(supname ?? '').trim();
  const out = [];
  if (code && code.length <= PL_NAME_MAX) out.push(code);
  for (let i = 1; i <= 9; i++) {
    const tail = `-${i}`;
    const base = (code.length + tail.length <= PL_NAME_MAX ? code : code.slice(-(PL_NAME_MAX - tail.length))).trim();
    out.push(`${base}${tail}`);
  }
  return out.filter((n) => n && !taken.has(n));
}
async function openPriceList(company, { supname, des = '', code = '' }) {
  const today = `${new Date().toISOString().slice(0, 10)}T00:00:00Z`;
  const taken = new Set(rows(await call(company, 'GET', 'SUPPRICELIST?$select=SUPPLNAME&$top=5000')).map((l) => l.SUPPLNAME));
  const name = priceListNames(supname, taken)[0];
  if (!name) throw new PriorityError(`אין קוד פנוי למחירון של ${supname}`);
  const body = { SUPPLNAME: name, SUPNAME: supname, SUPPLDATE: today, ...(des ? { SUPPLDES: String(des).trim().slice(0, PL_DES_MAX) } : {}), ...(code ? { CODE: code } : {}) };
  const r = await call(company, 'POST', 'SUPPRICELIST', body);
  return { name: r?.SUPPLNAME ?? name, date: r?.SUPPLDATE ?? today };
}

/**
 * 🏷️ סריקה לאחור (06.12.26): הזמנות בסטטוס סופי מתאריך, של משתמש אחד בפריוריטי (‎OWNERLOGIN‎ — מי שהפיקה את ההזמנה).
 * ‎[{ ORDNAME, CURVERSION, CURDATE }]‎ — הישנה קודם.
 */
async function ordersOfOwner(company, { since, owner, statuses, top = 1000 }) {
  const st = (statuses ?? []).length ? ` and (${statuses.map((x) => `STATDES eq '${q(x)}'`).join(' or ')})` : '';
  const f = `CURDATE ge ${String(since).slice(0, 10)}T00:00:00Z and OWNERLOGIN eq '${q(owner)}'${st}`;
  return rows(await call(company, 'GET', `PORDERS?$filter=${enc(f)}&$select=ORDNAME,CURVERSION,CURDATE,SUPNAME&$orderby=CURDATE&$top=${top}`));
}

/** המק"טים ב"מוצרים לספק" */
async function supplierParts(company, supname) {
  return rows(await call(company, 'GET', `SUPPLIERS('${q(supname)}')/SUPPART_SUBFORM?$select=PARTNAME,KLINE&$top=2000`));
}

// ---------------------------------------------------------------------------
// קריאה — מה שמחכה לתשלום (‎priority/payments.js‎; האפיון: "אפיון — רשימת תשלומים ל-15.md")
// ---------------------------------------------------------------------------

/*
 * שלושת המסמכים שמובילים לתשלום, בסטטוס שנקבע (24.11.26). קריאה בלבד.
 *   קבלת סחורה — ‎DOCUMENTS_P‎, ‎סופית‎, ועוד לא כולה בחשבונית (‎IVALL ≠ Y‎), עם השורות (‎IVNUM‎ — השורה כבר בחשבונית).
 *   חשבון חלקי — ‎MED_DOCUMENTS_P‎ (PC, מתוך חוזה), ‎אושרה‎.
 *   חשבון עסקה — ‎DINVOICES‎, ‎מאושרת‎. אין בו קוד תנאי תשלום ב-API — פריוריטי מחשב ‎PAYDATE‎.
 */
// חשבון חלקי — מ"אושרה" והלאה: אושרה, סופית, שולם (10.12.26 — "כל החשבונות החלקיים מאושרה וצפונה צריכים להיות במערכת"; הסטטוס
// בפריוריטי אינו הוכחת תשלום — רק תשלום או חשבונית ספק סוגרים, ‎payments-paid.js‎)
const PAY_STATUS = Object.freeze({ receipt: 'סופית', partial: 'אושרה', deal: 'מאושרת' });
const PARTIAL_STATUSES = Object.freeze(['אושרה', 'סופית', 'שולם']);
const PAY_TOP = 5000;

// ‎docno‎ — מסמך אחד בלבד (כשהדוח מפריוריטי הראה שהוא חדש או השתנה — ‎priority/payments-reports.js‎)
const oneDoc = (field, docno) => (docno ? ` and ${field} eq '${q(docno)}'` : '');

const payReceipts = async (company, docno = null) => rows(await call(company, 'GET',
  `DOCUMENTS_P?$filter=${enc(`STATDES eq '${PAY_STATUS.receipt}' and IVALL ne 'Y'${oneDoc('DOCNO', docno)}`)}`
  + '&$select=DOCNO,CURDATE,UDATE,SUPNAME,CDES,BOOKNUM,IVBOODNUM,PROJDOCNO,PROJDES,QPRICE,PERCENT,DISPRICE,VAT,TOTPRICE,CODE,MED_MXPAYCODE,USERLOGIN,OWNERLOGIN,DETAILS'
  + `&$expand=TRANSORDER_P_SUBFORM($select=KLINE,QPRICE,IVNUM)&$top=${PAY_TOP}`)).map(strip);

const payPartials = async (company, docno = null) => rows(await call(company, 'GET',
  `MED_DOCUMENTS_P?$filter=${enc(`(${PARTIAL_STATUSES.map((x) => `STATDES eq '${x}'`).join(' or ')})${oneDoc('DOCNO', docno)}`)}`
  + `&$select=DOCNO,CURDATE,UDATE,SUPNAME,CDES,ORDNAME,BOOKNUM,PROJDOCNO,PROJDES,DISPRICE,TOTPRICE,CODE,MED_PAYCODE,USERLOGIN,OWNERLOGIN,DETAILS&$top=${PAY_TOP}`)).map(strip);

const payDeals = async (company) => rows(await call(company, 'GET',
  `DINVOICES?$filter=${enc(`STATDES eq '${PAY_STATUS.deal}'`)}`
  + `&$select=IVNUM,IVDATE,TYPEDDATE,SUPNAME,SUPDES,BOOKNUM,PROJDOCNO,PROJDES,DISPRICE,TOTPRICE,CODE,PAYDATE,OWNERLOGIN,DETAILS&$top=${PAY_TOP}`)).map(strip);

/**
 * 🧾 חשבוניות ספק פתוחות ללוח (07.12.26, הנהלת החשבונות: "חשבוניות ספק שטרם בוצע עליהן BT — יופיעו בלוח, כי צריך לסגור אותן").
 * הרשימה עצמה — מהדוח "חשבוניות פתוחות" (‎SUPNOTRECON‎); כאן הכותרות של החשבוניות האלה (סופיות, לא מבוטלות) והמסמכים שבהן
 * (‎PIVDOC_SUBFORM‎ — GR / PC), בקבוצות של 20. קריאה בלבד.
 */
async function payOpenInvoices(company, ivnums) {
  const list = [...new Set((ivnums ?? []).map(String).filter(Boolean))];
  const out = [];
  for (let i = 0; i < list.length; i += 20) {
    const part = list.slice(i, i + 20);
    out.push(...rows(await call(company, 'GET', `PINVOICES?$filter=${enc(`FINAL eq 'Y' and (${part.map((x) => `IVNUM eq '${q(x)}'`).join(' or ')})`)}`
      + '&$select=IVNUM,IVDATE,TYPEDDATE,SUPNAME,SUPDES,BOOKNUM,PROJDOCNO,PROJDES,DISPRICE,TOTPRICE,CODE,PAYDATE,OWNERLOGIN,STATDES'
      + '&$expand=PIVDOC_SUBFORM($select=DOCNO)')).map(strip));
  }
  return out.filter((r) => !/מבוטל/.test(r.STATDES ?? ''));
}

/**
 * 📥 תאריך הקליטה בפריוריטי (16.12.26) למסמכים שכבר בלוח מלפני שהשדה נוסף — בקבוצות של 20, קריאה בלבד.
 * קבלה / חשבון חלקי — ‎UDATE‎ (מתי נקלט / עודכן לאחרונה); חשבון עסקה / חשבונית ספק — ‎TYPEDDATE‎ (תאריך ההקלדה).
 * ‎Map(docno → 'YYYY-MM-DDTHH:MM…')‎.
 */
const ENTERED_SRC = {
  receipt: ['DOCUMENTS_P', 'DOCNO', 'UDATE'], partial: ['MED_DOCUMENTS_P', 'DOCNO', 'UDATE'],
  deal: ['DINVOICES', 'IVNUM', 'TYPEDDATE'], invoice: ['PINVOICES', 'IVNUM', 'TYPEDDATE']
};
async function payEntered(company, type, docnos) {
  const src = ENTERED_SRC[type];
  const out = new Map();
  if (!src) return out;
  const [entity, key, field] = src;
  const list = [...new Set((docnos ?? []).map(String).filter(Boolean))];
  for (let i = 0; i < list.length; i += 20) {
    const part = list.slice(i, i + 20);
    const got = rows(await call(company, 'GET', `${entity}?$filter=${enc(part.map((x) => `${key} eq '${q(x)}'`).join(' or '))}&$select=${key},${field}`));
    for (const r of got) if (r[field]) out.set(String(r[key]), String(r[field]));
  }
  return out;
}

/**
 * "פרטים" (‎DETAILS‎) — קבלת סחורה: שם עובד משימון שקלט ומספר התעודה (‎goods-receipt.js‎, ‎receiverDetails‎); חשבון חלקי ועסקה —
 * טקסט חופשי (16.12.26, נבדק בקריאה: השדה קיים בשני המסכים). למסמך שכבר בלוח בלי השדה. ‎Map(docno → details)‎
 */
async function payDetails(company, type, docnos) {
  const out = new Map();
  const src = ENTERED_SRC[type];
  if (!src || type === 'invoice') return out;
  const [entity, key] = src;
  const list = [...new Set((docnos ?? []).map(String).filter(Boolean))];
  for (let i = 0; i < list.length; i += 20) {
    const part = list.slice(i, i + 20);
    const got = rows(await call(company, 'GET', `${entity}?$filter=${enc(part.map((x) => `${key} eq '${q(x)}'`).join(' or '))}&$select=${key},DETAILS`));
    for (const r of got) out.set(String(r[key]), String(r.DETAILS ?? ''));
  }
  return out;
}

/*
 * שלב 2 — "שולם" (‎payments-paid.js‎; "אפיון — מעקב אישורים ותשלומים.md" סעיף 5, נבדק 24.11.26):
 *   מסמך ← GI (‎PINVOICES‎ — חשבונית ספק מרכזת; ‎PIVDOC_SUBFORM‎ — המסמכים שבה: GR, PC) ← תשלום.
 *   התשלום — שורת חובה בכרטיס הספק (‎ACCOUNTS_PAYABLE‎ / ‎ACCFNCITEMS_SUBFORM‎): העברה (‎העב‎, BT…), פקודה (‎פ‎) ועוד.
 *   חשבונית ותשלום שהותאמו בכרטיס — אותו ‎FRECONNUM‎ (חיובי). קריאה אחת לחברה מחזירה את כל הכרטיסים.
 */
/*
 * 💰 רק הספקים שיש להם מה לבדוק (‎suppliers‎ — קודי ספק; כרטיס הספק = ‎ACCNAME‎ = הקוד), בקבוצות של ‎SUP_CHUNK‎. היה:
 * כל כרטיסי הספקים (עד 5,000) עם 400 יום של תנועות, כל שעה — 416K שורות תנועה ו-286K כרטיסים בדוח של נובמבר.
 * ‎suppliers = null‎ — כולם (כמו קודם).
 */
const SUP_CHUNK = 15;
const chunks = (xs, n) => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const anyOf = (field, values) => `(${values.map((v) => `${field} eq '${q(v)}'`).join(' or ')})`;
async function bySuppliers(suppliers, read) {
  if (suppliers == null) return read(null);
  const out = [];
  for (const part of chunks([...new Set(suppliers.filter(Boolean))], SUP_CHUNK)) out.push(...await read(part));
  return out;
}

/**
 * חשבוניות הספק (‎GI‎) מ-‎since‎ (תאריך החשבונית), עם המסמכים שבהן. ‎typedSince‎ — רק מה שהוקלד מאז (‎TYPEDDATE‎; נבדק ב-a160226
 * 03.12.26 — הסינון עובד): לרענון היומי, במקום כל החשבוניות מהמסמך הישן ביותר בכל יום מחדש (‎payments-paid.js‎)
 */
const payInvoices = async (company, since, suppliers = null, { typedSince = null } = {}) => bySuppliers(suppliers, async (sups) => rows(await call(company, 'GET',
  `PINVOICES?$filter=${enc(`STATDES eq 'סופית' and IVDATE ge ${since}T00:00:00Z${typedSince ? ` and TYPEDDATE ge ${typedSince}T00:00:00Z` : ''}${sups ? ` and ${anyOf('SUPNAME', sups)}` : ''}`)}`
  + `&$select=IVNUM,IVDATE,SUPNAME,TOTPRICE,PAYDATE&$expand=PIVDOC_SUBFORM($select=DOCNO)&$top=${PAY_TOP}`)).map(strip));

/** שורות כרטיסי הספקים מ-‎since‎: ‎[{ supplier, ivnum, ref, pattern, debit, credit, date, recon }]‎. ‎suppliers‎ — רק הכרטיסים האלה */
async function payLedger(company, since, suppliers = null) {
  const accs = await bySuppliers(suppliers, async (sups) => rows(await call(company, 'GET',
    `ACCOUNTS_PAYABLE?${sups ? `$filter=${enc(anyOf('ACCNAME', sups))}&` : ''}$select=ACCNAME&$expand=ACCFNCITEMS_SUBFORM($select=IVNUM,FNCIREF1,FNCNUM,FNCPATNAME,DEBIT,CREDIT,FNCDATE,CURDATE,FRECONNUM;`
    + `$filter=CURDATE ge ${since}T00:00:00Z)&$top=${PAY_TOP}`)));
  const out = [];
  for (const a of accs) {
    for (const l of a.ACCFNCITEMS_SUBFORM ?? []) {
      const iv = [l.IVNUM, l.FNCIREF1].find((x) => x && x !== '0') ?? '';
      out.push({ supplier: a.ACCNAME, ivnum: iv, ref: iv || String(l.FNCNUM ?? ''), pattern: l.FNCPATNAME ?? '',
        debit: Number(l.DEBIT) || 0, credit: Number(l.CREDIT) || 0, date: String(l.FNCDATE ?? l.CURDATE ?? '').slice(0, 10), recon: Number(l.FRECONNUM) || 0 });
    }
  }
  return out;
}

/**
 * 🔁 הוראות קבע וחיובים ישירים (16.12.26): כל שורת "הת" (התאמת בנק) בכרטיסי הספקים שנקלטה מ-‎since‎ — **גם מה שכבר הותאם
 * לחשבונית**. קריאה אחת לחברה (נבדק ב-a160226: נובמבר — 71 שורות, 37 ספקים). ‎IVNUM‎ — האסמכתא בבנק (אותה ‎REF‎ שבדף הבנק).
 * ‎[{ supplier, supdes, ref, bankRef, amount, date, entered, details }]‎ — ‎date‎: תאריך החיוב, ‎entered‎: מתי נקלט.
 */
async function standingPayments(company, since) {
  const accs = rows(await call(company, 'GET',
    `ACCOUNTS_PAYABLE?$select=ACCNAME,ACCDES&$expand=ACCFNCITEMS_SUBFORM($select=IVNUM,FNCNUM,FNCPATNAME,DEBIT,CREDIT,FNCDATE,CURDATE,DETAILS;`
    + `$filter=${enc(`FNCPATNAME eq 'הת' and CURDATE ge ${since}T00:00:00Z`)})&$top=${PAY_TOP}`));
  const out = [];
  for (const a of accs) {
    for (const l of a.ACCFNCITEMS_SUBFORM ?? []) {
      const amount = (Number(l.DEBIT) || 0) - (Number(l.CREDIT) || 0);
      if (!l.FNCNUM || !amount) continue;
      out.push({ supplier: a.ACCNAME, supdes: a.ACCDES ?? '', ref: String(l.FNCNUM), bankRef: String(l.IVNUM ?? '').trim(), amount,
        date: String(l.FNCDATE ?? l.CURDATE ?? '').slice(0, 10), entered: String(l.CURDATE ?? '').slice(0, 10), details: String(l.DETAILS ?? '').trim() });
    }
  }
  return out;
}

/**
 * איפה עומד מסמך שיצא מהרשימה — לשלב של החוב (עבר לחשבונית, בוטל, שולם). ‎null‎ — לא נמצא.
 * ‎{ status, invoiced }‎: ‎invoiced‎ — כולו בחשבונית (‎IVALL = Y‎).
 */
async function payDocStatus(company, type, docno) {
  const path = {
    receipt: `DOCUMENTS_P?$filter=${enc(`DOCNO eq '${q(docno)}'`)}&$select=STATDES,IVALL&$top=1`,
    partial: `MED_DOCUMENTS_P?$filter=${enc(`DOCNO eq '${q(docno)}'`)}&$select=STATDES,IVALL&$top=1`,
    deal: `DINVOICES?$filter=${enc(`IVNUM eq '${q(docno)}'`)}&$select=STATDES&$top=1`,
    invoice: `PINVOICES?$filter=${enc(`IVNUM eq '${q(docno)}'`)}&$select=STATDES&$top=1`
  }[type];
  if (!path) return null;
  const r = rows(await call(company, 'GET', path))[0];
  return r ? { status: r.STATDES ?? '', invoiced: r.IVALL === 'Y' } : null;
}

/**
 * 🧾 המק"טים של מסמך בלוח — ל"פרטי העברה" בהוראת העברה (16.12.26): ‎[{ part, des }]‎ לפי סדר השורות, בלי כפולים ובלי שורה בלי תיאור.
 * קבלת סחורה — ‎TRANSORDER_P_SUBFORM‎; חשבון חלקי — ‎MED_TRANSORDER_P_SUBFORM‎ (נבדק ב-a160226: "פרק", "עכבון"…);
 * חשבון עסקה — ‎DINVOICEITEMS_SUBFORM‎; חשבונית ספק — ‎PINVOICEITEMS_SUBFORM‎. קריאה בלבד.
 */
async function payDocParts(company, type, docno) {
  const path = {
    receipt: `DOCUMENTS_P(DOCNO='${q(docno)}',TYPE='P')/TRANSORDER_P_SUBFORM`,
    partial: `MED_DOCUMENTS_P(DOCNO='${q(docno)}',TYPE='P')/MED_TRANSORDER_P_SUBFORM`,
    deal: `DINVOICES(IVNUM='${q(docno)}',DEBIT='D',IVTYPE='D')/DINVOICEITEMS_SUBFORM`,
    invoice: `${pivKey(docno)}/PINVOICEITEMS_SUBFORM`
  }[type];
  if (!path || !docno) return [];
  const seen = new Set();
  const out = [];
  for (const l of rows(await call(company, 'GET', `${path}?$select=PARTNAME,PDES&$top=200`))) {
    const des = String(l.PDES ?? '').trim();
    const k = `${l.PARTNAME ?? ''}|${des}`;
    if (!des || seen.has(k)) continue;
    seen.add(k);
    out.push({ part: String(l.PARTNAME ?? ''), des });
  }
  return out;
}

/**
 * 🗂 הספקים לאינדקס: מספר, שם, ח.פ. (‎COMPNUM‎ — "מס' חברה"; ‎VATNUM‎ כמעט תמיד ריק) והמספר הפנימי (‎SUP‎, עולה — ממוין ומסונן;
 * נבדק 01.12.26). ‎afterSup‎ — רק ספקים שנפתחו אחרי. הדוח "רשימת ספקים" (‎SUPPLIERS‎, Web SDK) — בלי ח.פ., ולכן מה-API.
 */
/** הח.פ. של ספק אחד (שורה אחת) — לספק שאינו בדוח של אינדקס הספקים (חדש, עוד לא שולם השנה). ‎{ SUPNAME, SUPDES, COMPNUM, VATNUM }‎ או ‎null‎ */
async function supplierVat(company, supname) {
  return rows(await call(company, 'GET', `SUPPLIERS?$filter=${enc(`SUPNAME eq '${q(supname)}'`)}&$select=SUPNAME,SUPDES,COMPNUM,VATNUM&$top=1`)).map(strip)[0] ?? null;
}

async function suppliersIndex(company, afterSup = 0) {
  const f = Number(afterSup) > 0 ? `&$filter=${enc(`SUP gt ${Number(afterSup)}`)}` : '';
  return rows(await call(company, 'GET', `SUPPLIERS?$select=SUPNAME,SUPDES,COMPNUM,VATNUM,SUP${f}&$orderby=SUP&$top=10000`)).map(strip);
}

// ---------------------------------------------------------------------------
// 🧾 "לחשבונית ספק" — מלוח התשלומים (נבדק ב-test11, 01.12.26; "אפיון — מעקב אישורים ותשלומים.md" סעיף 9). כתיבה —
// רק לחברה שב-‎PRIORITY_COMPANIES‎ (‎companyUrl‎). טיוטא זמנית אי אפשר לבטל או למחוק דרך ה-API ("מחיקת חשבונית זמנית" במסך).
// ---------------------------------------------------------------------------
const pivKey = (ivnum) => `PINVOICES(IVNUM='${q(ivnum)}',DEBIT='D',IVTYPE='P')`;

/**
 * חשבונית ספק בטיוטא. ‎booknum‎ — מספר החשבונית של הספק; ‎date‎ — תאריך החשבונית (של חשבונית המס, לא היום); ‎details‎ — "פרטים"
 * ("ח-ן <ספק>"); ‎owner‎ — שם המשתמש בפריוריטי של מי שלחץ (בלי — משתמש ה-API). נבדק ב-test11, 02.12.26. ‎{ IVNUM }‎
 */
async function createSupplierInvoice(company, { supname, booknum, date, details = '', owner = '' }) {
  const body = { SUPNAME: supname, BOOKNUM: String(booknum).slice(0, 20), IVDATE: `${String(date).slice(0, 10)}T00:00:00Z` };
  if (details) body.DETAILS = String(details).slice(0, 48);
  const r = await call(company, 'POST', 'PINVOICES', body);
  if (!r?.IVNUM) throw new PriorityError('פריוריטי לא החזירה מספר חשבונית');
  // הבעלים — מי שלחץ (לא נכשל בגללו: משתמש שלא קיים בחברה — נשאר משתמש ה-API)
  if (owner) await call(company, 'PATCH', pivKey(r.IVNUM), { OWNERLOGIN: owner }).catch(() => null);
  return { IVNUM: r.IVNUM };
}

/** חשבון הוצאה לכל שורות החשבונית (נבדק ב-test11). ‎{ lines }‎ — כמה שורות עודכנו */
async function setInvoiceAccount(company, ivnum, acc) {
  const lines = rows(await call(company, 'GET', `${pivKey(ivnum)}/PINVOICEITEMS_SUBFORM?$select=KLINE`));
  for (const l of lines) await call(company, 'PATCH', `${pivKey(ivnum)}/PINVOICEITEMS_SUBFORM(${Number(l.KLINE)})`, { ACCNAME: acc });
  return { lines: lines.length };
}

/**
 * חשבון ההוצאה מהפעם הקודמת של הספק: החשבוניות הסופיות האחרונות שלו ← חשבון בשורה; אין בשורות (חשבונית שנמשכה מתעודה — פריוריטי
 * שמה את החשבון רק בפקודת היומן) ← שורת ההוצאה בפקודת היומן (לא הספק, לא מע"מ). ‎{ acc, des, from }‎ או ‎null‎. כמה שורות — רק בלחיצה.
 */
async function lastExpenseAccount(company, supname) {
  const ivs = rows(await call(company, 'GET', `PINVOICES?$filter=${enc(`SUPNAME eq '${q(supname)}' and STATDES eq 'סופית'`)}&$orderby=IVDATE desc&$top=3`
    + '&$select=IVNUM,FNCNUM&$expand=PINVOICEITEMS_SUBFORM($select=ACCNAME,ACCDES,PARTNAME,DOCNO,BUD_DOCNO,BUD_PROJDES)'));
  for (const iv of ivs) {
    const l = (iv.PINVOICEITEMS_SUBFORM ?? []).find((x) => x.ACCNAME);
    // ‎part‎ / ‎project‎ — הפריט והפרויקט של שורה בלי תעודה (חשבונית שירות — הוראת קבע; ‎unbilled.js‎). בשורה כזו פריוריטי מחייבת
    // פרויקט (‎BUD_DOCNO‎ — בכל 86 שורות השירות ב-a160226, 10–12.26, רק הוא; בלי תת פרק)
    const free = (iv.PINVOICEITEMS_SUBFORM ?? []).find((x) => x.PARTNAME && !x.DOCNO);
    // 📥 אין שורה כזו (רק תעודות שנמשכו) — הפרויקט מכל שורה (17.12.26, test11: בלי פרויקט פריוריטי סירבה לשורה — "יש לקשר פרויקט")
    const proj = free?.BUD_DOCNO ? free : (iv.PINVOICEITEMS_SUBFORM ?? []).find((x) => x.BUD_DOCNO);
    if (l) return { acc: l.ACCNAME, des: l.ACCDES ?? '', from: iv.IVNUM, part: free?.PARTNAME ?? '', project: proj?.BUD_DOCNO ?? '', projectDes: proj?.BUD_PROJDES ?? '' };
  }
  const iv = ivs.find((x) => x.FNCNUM);
  if (!iv) return null;
  const t = rows(await call(company, 'GET', `FNCTRANS?$filter=${enc(`FNCNUM eq '${q(iv.FNCNUM)}'`)}&$select=FNCNUM&$expand=FNCITEMS_SUBFORM($select=ACCNAME,ACCDES,DEBIT1)&$top=1`))[0];
  const l = (t?.FNCITEMS_SUBFORM ?? []).find((x) => x.ACCNAME && x.ACCNAME !== supname && Number(x.DEBIT1) > 0 && !/מע["'״׳]?מ/.test(x.ACCDES ?? ''));
  return l ? { acc: l.ACCNAME, des: l.ACCDES ?? '', from: iv.IVNUM } : null;
}

/**
 * שורה בחשבונית בלי תעודה — חשבונית שירות (הוראת קבע, חיוב ישיר; סעיף 15, 10.12.26): פריט (‎PARTNAME‎; ‎000‎ — "מוצר כללי", כמו
 * שהנהלת החשבונות פותחת ביד), כמות 1, מחיר לפני מע"מ, וחשבון ההוצאה.
 */
async function addInvoiceLine(company, ivnum, { part = '000', price, acc = '', project = '' }) {
  const body = { PARTNAME: String(part || '000'), TQUANT: 1, PRICE: Math.round(Number(price) * 100) / 100 };
  // פריוריטי מחייבת פרויקט בשורה ("יש לקשר פרויקט" — נבדק ב-test11, 10.12.26)
  if (project) body.BUD_DOCNO = String(project);
  if (acc) body.ACCNAME = String(acc);
  return call(company, 'POST', `${pivKey(ivnum)}/PINVOICEITEMS_SUBFORM`, body);
}

/** משיכת תעודה (קבלת סחורה / חשבון חלקי) לחשבונית — כמו "משיכת תעודות" במסך */
const pullToInvoice = (company, ivnum, docno) => call(company, 'POST', `${pivKey(ivnum)}/PIVDOC_SUBFORM`, { DOCNO: docno });

/** קובץ לנספחים של חשבונית ספק (נבדק ב-test11, 01.12.26 — נוסף, ונמחק) */
async function attachToInvoice(company, ivnum, { buf, mime, description }) {
  const uri = `data:${mime || 'application/pdf'};base64,${buf.toString('base64')}`;
  const r = await call(company, 'POST', `${pivKey(ivnum)}/EXTFILES_SUBFORM`, { EXTFILEDES: String(description ?? '').slice(0, 80), EXTFILENAME: uri });
  return r?.EXTFILENUM ?? null;
}

/** חשבוניות ספק קיימות של הספק עם אותו מספר חשבונית (‎BOOKNUM‎) — לבדיקת כפילות: ‎[{ IVNUM, STATDES, IVDATE }]‎ */
async function supplierInvoicesByBooknum(company, supname, booknum) {
  const f = enc(`SUPNAME eq '${q(supname)}' and BOOKNUM eq '${q(String(booknum).slice(0, 20))}'`);
  return rows(await call(company, 'GET', `PINVOICES?$filter=${f}&$select=IVNUM,STATDES,IVDATE&$top=5`)).map(strip);
}

/** מספר ההקצאה של רשות המסים (‎SDINUMIT‎; נבדק ב-test11, 02.12.26 — נכתב בטיוטא) */
const setInvoiceAllocation = (company, ivnum, allocation) => call(company, 'PATCH', pivKey(ivnum), { SDINUMIT: String(allocation).slice(0, 30) });

/** "תשלומים לחשבונית" (‎PFNCITEMS2_SUBFORM‎): התנועות הפתוחות בכרטיס הספק — ‎[{ IVNUM, SUM, PAYFLAG, FNCPATNAME, FNCTRANS, KLINE }]‎ */
async function invoicePayments(company, ivnum) {
  return rows(await call(company, 'GET', `${pivKey(ivnum)}/PFNCITEMS2_SUBFORM?$select=IVNUM,FNCNUM,SUM,PAYFLAG,FNCPATNAME,FNCTRANS,KLINE`)).map(strip);
}

/** סימון תשלום (BT / CH) כמשולם לחשבונית — כמו סימון בשורה במסך (נבדק ב-test11, 02.12.26: ‎PAYFLAG = Y‎, והוסר) */
const linkInvoicePayment = (company, ivnum, fnctrans, kline) => call(company, 'PATCH', `${pivKey(ivnum)}/PFNCITEMS2_SUBFORM(FNCTRANS=${Number(fnctrans)},KLINE=${Number(kline)})`, { PAYFLAG: 'Y' });

/** מצב חשבונית ספק: ‎{ IVNUM, STATDES, TOTPRICE, docs: [DOCNO] }‎ או ‎null‎ (לא קיימת) */
async function supplierInvoice(company, ivnum) {
  const r = await call(company, 'GET', `${pivKey(ivnum)}?$select=IVNUM,STATDES,TOTPRICE&$expand=PIVDOC_SUBFORM($select=DOCNO)`).catch((e) => { if (e.status === 404) return null; throw e; });
  return r ? { IVNUM: r.IVNUM, STATDES: r.STATDES ?? '', TOTPRICE: Number(r.TOTPRICE) || 0, docs: (r.PIVDOC_SUBFORM ?? []).map((x) => x.DOCNO) } : null;
}

// ---------------------------------------------------------------------------
// 💸 תשלום מלוח התשלומים — העברה בנקאית (‎QINVOICES‎, תבנית ‎העב‎, ‎BT…‎) או המחאה (‎HINVOICES‎, תבנית ‎תשצ‎, ‎CH…‎), בטיוטא.
// נבדק ב-test11 (02.12.26): ‎SUPNAME‎ + ‎QPRICE‎ + ‎CASHNAME‎ (חובה — "חסר חש. בנק/אשראי") ← טיוטא ‎T…‎ על משתמש ה-API; בלי
// שיוך חשבוניות (אין עדיין חשבונית — משייכים במסך כשתגיע). מחיקה דרך ה-API — לא ("מחיקת העברה בנקאית זמנית" במסך).
// מסך החשבונות (‎CASH‎ / ‎CASH_BANKS‎) סגור ל-API — חשבונות הבנק מהתשלומים האחרונים. בסגירה המספר מתחלף (‎T…‎ ← ‎BT…‎);
// ‎IV‎ — המזהה הפנימי, קבוע.
// ---------------------------------------------------------------------------
const PAY_FORMS = Object.freeze({ bt: { form: 'QINVOICES', type: 'Q' }, ch: { form: 'HINVOICES', type: 'H' } });
const payForm = (kind) => { const f = PAY_FORMS[kind]; if (!f) throw new PriorityError(`סוג תשלום לא מוכר: ${kind}`); return f; };

/** חשבונות הבנק של התשלומים האחרונים בחברה, הנפוץ ראשון: ‎[{ cashname, des, n }]‎ */
async function paymentBanks(company, kind) {
  const { form } = payForm(kind);
  const list = rows(await call(company, 'GET', `${form}?$select=CASHNAME,CASHDES&$orderby=IV desc&$top=80`));
  const m = new Map();
  for (const r of list) {
    if (!r.CASHNAME) continue;
    const x = m.get(r.CASHNAME) ?? { cashname: r.CASHNAME, des: r.CASHDES ?? '', n: 0 };
    x.n += 1;
    m.set(r.CASHNAME, x);
  }
  return [...m.values()].sort((a, b) => b.n - a.n);
}

/** תשלום לספק בטיוטא. ‎checknum‎ — מספר ההמחאה (‎BOOKNUM‎). ‎{ IVNUM, IV }‎ */
/**
 * טיוטת תשלום (העברה / המחאה) בלי שיוך לחשבונית. אחרי היצירה (נבדק ב-test11, 03.12.26):
 *   • ‎TOTPRICE‎ = הסכום ← פריוריטי מחשבת את **הניכוי במקור** לפי כרטיס הספק (‎WTAX‎) ואת **הנטו לתשלום** (‎AFTERWTAX‎) — כמו בתשלום
 *     שמשויך לחשבונית (בלי זה: ‎TOTPRICE = 0‎, ניכוי 0). שוורץ, 30%: 1,000 ← ניכוי 300, נטו 700.
 *   • ‎OWNERLOGIN‎ — מי שלחץ (לא "API VPLANS"); משתמש שלא קיים בחברה — נשאר משתמש ה-API, לא נכשל.
 *   • **יש כבר חשבונית ספק** (‎pick(rows)‎ — מה לסמן מתוך "סימון חשבוניות לתשלום", ‎HFNCITEMS2_SUBFORM‎): מסמנים אותה (‎PAYFLAG = Y‎)
 *     ← פריוריטי מושכת ממנה את הסכום, מחשבת ניכוי ונטו, ומתאימה בכרטיס (נבדק ב-test11, 03.12.26: GI26000004 ← 2,872, ניכוי 861.60,
 *     נטו 2,010.40). לא סומן כלום — ‎TOTPRICE‎ כמו למעלה.
 * ‎{ IVNUM, IV, wtax, net, amount, marked }‎ — ‎wtax / net‎: ‎null‎ כשהחישוב לא עבר; ‎marked‎ — החשבוניות שסומנו.
 */
async function createPayment(company, kind, { supname, amount, cashname, date, payDate, details, checknum, owner = '', pick = null }) {
  const { form, type } = payForm(kind);
  const body = { SUPNAME: supname, QPRICE: Math.round(Number(amount) * 100) / 100, CASHNAME: cashname, IVDATE: `${String(date).slice(0, 10)}T00:00:00Z` };
  if (payDate) body.PAYDATE = `${String(payDate).slice(0, 10)}T00:00:00Z`;
  if (details) body.DETAILS = String(details).slice(0, 48);
  if (kind === 'ch' && checknum) body.BOOKNUM = String(checknum).slice(0, 20);
  const r = await call(company, 'POST', form, body);
  if (!r?.IVNUM) throw new PriorityError('פריוריטי לא החזירה מספר תשלום');
  const key = `${form}(IVNUM='${q(r.IVNUM)}',DEBIT='D',IVTYPE='${type}')`;
  const marked = [];
  if (typeof pick === 'function') {
    try {
      const open = rows(await call(company, 'GET', `${key}/HFNCITEMS2_SUBFORM?$select=IVNUM,SUM,IVBALANCE,PAYFLAG,DETAILS,FNCTRANS,KLINE`)).map(strip);
      for (const x of pick(open) ?? []) {
        await call(company, 'PATCH', `${key}/HFNCITEMS2_SUBFORM(FNCTRANS=${Number(x.FNCTRANS)},KLINE=${Number(x.KLINE)})`, { PAYFLAG: 'Y' });
        marked.push(x.IVNUM);
      }
    } catch (err) { console.error(`[משימון] תשלום ${r.IVNUM} — סימון החשבונית לתשלום נכשל:`, err.message); }
  }
  let w = null;
  try {
    w = marked.length
      ? await call(company, 'GET', `${key}?$select=QPRICE,TOTPRICE,WTAX,AFTERWTAX`)
      : await call(company, 'PATCH', key, { TOTPRICE: body.QPRICE });
  } catch (err) { console.error(`[משימון] תשלום ${r.IVNUM} — הניכוי במקור לא חושב:`, err.message); }
  if (owner) await call(company, 'PATCH', key, { OWNERLOGIN: owner }).catch(() => null);
  const num = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
  return { IVNUM: r.IVNUM, IV: Number(r.IV) || null, wtax: num(w?.WTAX), net: num(w?.AFTERWTAX), amount: num(w?.TOTPRICE) ?? body.QPRICE, marked };
}

/** מצב תשלום לפי המזהה הפנימי: ‎{ IVNUM, STATDES, final, date, amount }‎ או ‎null‎ (נמחק) */
async function paymentDoc(company, kind, iv) {
  const { form } = payForm(kind);
  const r = rows(await call(company, 'GET', `${form}?$filter=${enc(`IV eq ${Number(iv)}`)}&$select=IVNUM,STATDES,FINAL,IVDATE,PAYDATE,QPRICE&$top=1`))[0];
  return r ? { IVNUM: r.IVNUM, STATDES: r.STATDES ?? '', final: r.FINAL === 'Y', date: String(r.PAYDATE || r.IVDATE || '').slice(0, 10), amount: Number(r.QPRICE) || 0 } : null;
}

/**
 * 🏦 טיוטת תשלום שהוכנה מהלוח — לרשימת "מוכנות להעברה" (06.12.26): הסכום, הניכוי במקור, הנטו, וחשבון הבנק של הספק שפריוריטי
 * שתלה בתשלום (‎BANKCODE / BRANCH / PAYACCOUNT‎ — מחשבון ברירת המחדל בכרטיס; ריק כשאין בכרטיס). ‎null‎ — נמחקה במסך.
 */
async function paymentDraft(company, kind, iv) {
  const { form } = payForm(kind);
  const r = rows(await call(company, 'GET', `${form}?$filter=${enc(`IV eq ${Number(iv)}`)}&$select=IVNUM,FINAL,STATDES,IVDATE,PAYDATE,QPRICE,TOTPRICE,WTAX,AFTERWTAX,CASHNAME,CASHDES,DETAILS,BANKCODE,BRANCH,PAYACCOUNT&$top=1`))[0];
  if (!r) return null;
  const n = (v) => (v === undefined || v === null || v === '' ? null : Number(v));
  return {
    IVNUM: r.IVNUM, final: r.FINAL === 'Y', status: r.STATDES ?? '', date: String(r.IVDATE ?? '').slice(0, 10), payDate: String(r.PAYDATE ?? '').slice(0, 10),
    amount: n(r.TOTPRICE) || n(r.QPRICE), wtax: n(r.WTAX), net: n(r.AFTERWTAX), cashname: r.CASHNAME ?? '', cashdes: r.CASHDES ?? '', details: r.DETAILS ?? '',
    bank: { code: r.BANKCODE ?? '', branch: r.BRANCH ?? '', account: r.PAYACCOUNT ?? '' }
  };
}

/**
 * תאריך התשלום בטיוטא, לפני הסגירה לפקודה (‎IVDATE‎ + ‎PAYDATE‎). נבדק ב-test11 (06.12.26): **פריוריטי לא סוגרת העברה בתאריך עתידי**
 * ("חורג מהתאריך המקסימלי לרישום פקודות יומן" — ‎TransMaxDays‎) — לכן סוגרים ביום שבו ההעברה יוצאת, בתאריך של אותו יום.
 */
async function setPaymentDate(company, kind, ivnum, date) {
  const { form, type } = payForm(kind);
  const d = `${String(date).slice(0, 10)}T00:00:00Z`;
  await call(company, 'PATCH', `${form}(IVNUM='${q(ivnum)}',DEBIT='D',IVTYPE='${type}')`, { IVDATE: d, PAYDATE: d });
}

/**
 * מה שהספק צריך לדעת על תשלום (לפי המספר שלו, ‎BT…‎ / ‎CH…‎): ‎{ booknum, cashname, cashdes }‎ או ‎null‎. ‎BOOKNUM‎ — האסמכתא של התשלום:
 * בהעברה — אסמכתת ההעברה, בהמחאה — מספר ההמחאה. ‎CASHDES‎ — החשבון שממנו שולם.
 */
async function paymentRefInfo(company, kind, ivnum) {
  const { form } = payForm(kind);
  const r = rows(await call(company, 'GET', `${form}?$filter=${enc(`IVNUM eq '${q(ivnum)}'`)}&$select=IVNUM,BOOKNUM,CASHNAME,CASHDES&$top=1`))[0];
  return r ? { booknum: r.BOOKNUM ?? '', cashname: r.CASHNAME ?? '', cashdes: r.CASHDES ?? '' } : null;
}

/*
 * 📎 הנספחים של מסמך (‎EXTFILES_SUBFORM‎), עם התוכן — לחבילת ההעברות לבנק המלווה (‎transfer-package.js‎, 07.12.26). נבדק ב-raba:
 * ‎EXTFILENAME‎ מגיע כ-‎data:<mime>;base64,…‎ (התוכן המלא) — בקבלת סחורה, בחשבון חלקי, בחשבונית ספק ובהעברה. ערך שאינו ‎data:‎
 * (קישור לשרת הקבצים) — ‎data: null‎, ומופיע ברשימה בלי התוכן. קריאה בלבד.
 */
const FILE_KEYS = Object.freeze({
  receipt: (no) => grKey(no),
  partial: (no) => `MED_DOCUMENTS_P(DOCNO='${q(no)}',TYPE='P')`,
  deal: (no) => `DINVOICES(IVNUM='${q(no)}',DEBIT='D',IVTYPE='D')`,
  invoice: (no) => pivKey(no),
  bt: (no) => `QINVOICES(IVNUM='${q(no)}',DEBIT='D',IVTYPE='Q')`,
  ch: (no) => `HINVOICES(IVNUM='${q(no)}',DEBIT='D',IVTYPE='H')`
});

/**
 * 📅 "תאריך לתשלום" (17.12.26; עובד/ת ביקש/ה ב-03.12.26 — "פקודת תשלום ל-15.12") — התאריך שהכספים קבעו בלוח התשלומים,
 * נכתב למסמך בפריוריטי **רק אחרי אישור מפורש** (‎priority/planned-pay-date.js‎). כתיבה — רק לחברה שב-‎PRIORITY_COMPANIES‎ (‎call‎ חוסם).
 * ⚠️ **טרם נבדק ב-test11.** השדה — ‎PAYDATE‎ ("תאריך תשלום"), שהלוח כבר קורא בחשבון עסקה (‎DINVOICES‎) ובחשבונית ספק (‎PINVOICES‎).
 * בקבלת סחורה (‎DOCUMENTS_P‎) ובחשבון חלקי (‎MED_DOCUMENTS_P‎) לא ידוע שדה כזה — לא כותבים (התאריך נשמר רק במשימון).
 * לבדוק ב-test11 לפני שימוש: ‎PATCH‎ על מסמך מאושר / סופי, וקריאה חזרה. שדה אחר — משנים רק כאן.
 */
const PLANNED_PAY_DATE_FIELD = 'PAYDATE';
const PLANNED_PAY_DATE_TYPES = Object.freeze(['deal', 'invoice']);
/** ‎date‎ — ‎YYYY-MM-DD‎. מחזיר את התאריך שנקרא חזרה מפריוריטי (‎YYYY-MM-DD‎, או ‎''‎) */
async function setPlannedPayDate(company, type, docno, date) {
  if (!PLANNED_PAY_DATE_TYPES.includes(type)) throw new PriorityError(`אין במסמך מסוג ${type} שדה "תאריך לתשלום" בפריוריטי`);
  const key = FILE_KEYS[type](docno);
  await call(company, 'PATCH', key, { [PLANNED_PAY_DATE_FIELD]: `${String(date).slice(0, 10)}T00:00:00Z` });
  const r = await call(company, 'GET', `${key}?$select=${PLANNED_PAY_DATE_FIELD}`);
  return String(r?.[PLANNED_PAY_DATE_FIELD] ?? '').slice(0, 10);
}

/** ‎[{ num, des, suffix, mime, data: Buffer | null }]‎ — לפי סדר הנספחים במסמך */
async function docFiles(company, kind, docno) {
  const key = FILE_KEYS[kind];
  if (!key) throw new PriorityError(`סוג מסמך לא מוכר לנספחים: ${kind}`);
  return rows(await call(company, 'GET', `${key(docno)}/EXTFILES_SUBFORM`))
    .sort((a, b) => Number(a.EXTFILENUM) - Number(b.EXTFILENUM))
    .map((r) => {
      const m = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/s.exec(String(r.EXTFILENAME ?? ''));
      return { num: Number(r.EXTFILENUM) || 0, des: r.EXTFILEDES ?? '', suffix: String(r.SUFFIX ?? '').toLowerCase(), mime: m?.[1] ?? '', data: m ? Buffer.from(m[2], 'base64') : null };
    });
}

/**
 * ✍️ קובץ לנספחים של מסמך לפי הסוג (‎FILE_KEYS‎: קבלת סחורה, חשבון חלקי, חשבונית ספק …) — הוראת העברה חתומה (‎transfer-sign.js‎, 07.12.26).
 * כתיבה — רק לחברה פתוחה לכתיבה (‎call‎ חוסם). מחזיר את מספר הנספח.
 * נבדק ב-test11 (07.12.26, חשבון חלקי ‎PC260000020‎ סופי): נוסף, נקרא חזרה זהה, ונמחק. התיאור (‎EXTFILEDES‎) — עד 32 תווים: ארוך יותר
 * פריוריטי קוצץ **מההתחלה** ("בדיקה — …" נשמר "יקה — …"). במסמך מבוטל — הצירוף נשמר, אבל אי אפשר למחוק אותו.
 */
const EXTFILEDES_MAX = 32;
async function attachFile(company, kind, docno, { buf, mime, description }) {
  const key = FILE_KEYS[kind];
  if (!key) throw new PriorityError(`סוג מסמך לא מוכר לנספחים: ${kind}`);
  const uri = `data:${mime || 'application/pdf'};base64,${buf.toString('base64')}`;
  const r = await call(company, 'POST', `${key(docno)}/EXTFILES_SUBFORM`, { EXTFILEDES: String(description ?? '').slice(0, EXTFILEDES_MAX), EXTFILENAME: uri });
  return r?.EXTFILENUM ?? null;
}

/** פריט ל"מוצרים לספק". מחזיר ‎{ KLINE }‎ — המפתח למחיקה */
async function addSupplierPart(company, supname, part) {
  const r = await call(company, 'POST', `SUPPLIERS('${q(supname)}')/SUPPART_SUBFORM`, { PARTNAME: part });
  return { KLINE: r?.KLINE ?? null };
}

const deleteSupplierPart = (company, supname, kline) => call(company, 'DELETE', `SUPPLIERS('${q(supname)}')/SUPPART_SUBFORM(KLINE=${Number(kline)})`);

// ---------------------------------------------------------------------------
// ✍️ "ממתין לאישורך" — כל מסך שיש בו סבב מאשרים (server/priority/priority-waiting.js)
// ---------------------------------------------------------------------------

/** שדות לתצוגה — נבחרים רק מה שקיים במסך */
const WAIT_FIELDS = ['STATDES', 'NEXTSIGNUSERLOGIN', 'USERLOGIN', 'CDES', 'SUPDES', 'CUSTDES', 'PROJDES', 'PROJDOCNO', 'DISPRICE', 'QPRICE', 'TOTPRICE',
  'CURDATE', 'IVDATE', 'OWNERLOGIN', 'CODEDES', 'TYPEDES'];
const APPROVER_FIELDS = ['USERLOGIN', 'ALTUSERLOGIN', 'UFLAG', 'UDATE'];
/**
 * שדות בכותרת שמשתנים כשמישהו מאשר — לזיהוי "השתנה" בסבב בלי לקרוא את רשימת המאשרים (01.12.26). נבדק ב-a160226: בהזמנה
 * ובחוזה ‎USERLOGIN‎ הוא החותם הנוכחי; בחשבון חלקי — ‎MED_USERLOGIN‎ ו-‎UDATE‎; בחשבון עסקה — ‎NEXTSIGNUSERLOGIN‎ (כבר בשדות)
 */
const HEAD_MARKS = ['UDATE', 'UFLAG', 'MED_USERLOGIN', 'MED_UDATE'];

/**
 * מסכים עם סבב מאשרים, מתוך רשימת המסכים של פריוריטי (‎$metadata‎ — XML). טהור, לבדיקות.
 * מסך נכנס כשיש בו סטטוס (‎STATDES‎), מפתח, ובנוסף רשימת מאשרים (תת-מסך עם ‎USERLOGIN‎ ו-‎UFLAG‎)
 * או שדה "החותם הבא" (‎NEXTSIGNUSERLOGIN‎). ‎[{ screen, key, approvers, approverFields, fields }]‎
 */
function parseApprovalScreens(xml) {
  const src = String(xml ?? '');
  const sets = new Set([...src.matchAll(/<EntitySet Name="([^"]+)"/g)].map((m) => m[1]));
  const types = new Map([...src.matchAll(/<EntityType Name="([^"]+)"[^>]*>([\s\S]*?)<\/EntityType>/g)].map((m) => [m[1], m[2]]));
  const props = (body) => [...String(body ?? '').matchAll(/<Property Name="([^"]+)"/g)].map((m) => m[1]);
  const out = [];
  for (const name of sets) {
    const body = types.get(name);
    if (!body) continue;
    const own = props(body);
    const key = [...body.matchAll(/<PropertyRef Name="([^"]+)"/g)].map((m) => m[1])[0];
    if (!own.includes('STATDES') || !key) continue;
    let approvers = null, approverFields = [];
    for (const nav of body.matchAll(/<NavigationProperty Name="([^"]+)" Type="([^"]+)"/g)) {
      const t = nav[2].replace(/^Collection\(|\)$/g, '').split('.').pop();
      const sub = props(types.get(t));
      if (sub.includes('USERLOGIN') && sub.includes('UFLAG')) { approvers = nav[1]; approverFields = APPROVER_FIELDS.filter((f) => sub.includes(f)); break; }
    }
    if (!approvers && !own.includes('NEXTSIGNUSERLOGIN')) continue;
    out.push({
      screen: name, key, approvers, approverFields,
      fields: WAIT_FIELDS.filter((f) => own.includes(f) && f !== key),
      marks: HEAD_MARKS.filter((f) => own.includes(f) && f !== key)
    });
  }
  return out.sort((a, b) => a.screen.localeCompare(b.screen));
}

/** כל המסכים עם סבב מאשרים בסביבה (המסכים משותפים לכל החברות — נקרא מחברה אחת) */
async function approvalScreens(company) {
  return parseApprovalScreens(await call(company, 'GET', '$metadata', null, { text: true }));
}

/** "המסך סגור ל-API" — מנהל פריוריטי צריך לפתוח אותו */
const isBlockedScreen = (err) => /לא ניתן להפעיל API/.test(String(err?.message ?? ''));

function waitQuery(s, filter, top, { approvers = true } = {}) {
  const sel = [s.key, ...s.fields, ...(s.marks ?? [])].join(',');
  const exp = s.approvers && approvers ? `&$expand=${s.approvers}($select=${s.approverFields.join(',')})` : '';
  return `${s.screen}?$filter=${enc(filter)}&$select=${sel}${exp}&$top=${top}`;
}

/**
 * מסמך אחד עם יומן הסטטוסים שלו (‎DOCTODOLISTLOG_SUBFORM‎ — מי שינה את הסטטוס ומתי; קיים בכל מסכי האישורים, נבדק 01.12.26).
 * ל"ששלחתי לאישור": מי אישר / מי דחה. בדרישה ובהזמנה פריוריטי מרוקנת את רשימת המאשרים כשדוחים — רק ביומן רואים מי.
 * מסך בלי יומן — המסמך בלעדיו. ‎null‎ — לא נמצא.
 */
async function docHistory(company, s, docno) {
  const log = 'DOCTODOLISTLOG_SUBFORM($select=UDATE,STATDES,USERLOGIN)';
  const q1 = waitQuery(s, `${s.key} eq '${q(docno)}'`, 1);
  const withLog = s.approvers ? q1.replace(`&$expand=${s.approvers}(`, `&$expand=${log},${s.approvers}(`) : `${q1}&$expand=${log}`;
  try {
    return rows(await call(company, 'GET', withLog)).map(strip)[0] ?? null;
  } catch (err) {
    if (/navigation property/i.test(String(err?.message ?? ''))) return rows(await call(company, 'GET', q1)).map(strip)[0] ?? null;
    throw err;
  }
}

/** המסמכים שממתינים לאישור במסך אחד (כל סטטוס שיש בו "לאישור"). ‎s‎ — מ-‎approvalScreens‎ */
async function waitingDocs(company, s) {
  return rows(await call(company, 'GET', waitQuery(s, "contains(STATDES,'לאישור')", 500))).map(strip);
}

/**
 * 💰 רק הכותרות של הממתינים — בלי רשימת המאשרים (שורה אחת למסמך במכסה, במקום שורה ועוד שורה לכל מאשר). לסבב: מסמך שהכותרת
 * שלו לא השתנתה — נשאר כמו שנשמר; חדש או השתנה — נקרא לבד, עם המאשרים (‎waitingDoc‎)
 */
async function waitingHeads(company, s) {
  return rows(await call(company, 'GET', waitQuery(s, "contains(STATDES,'לאישור')", 500, { approvers: false }))).map(strip);
}

/** מסמך אחד, בכל סטטוס — לבדיקה אחרי שהעובד חזר מפריוריטי. ‎null‎ — לא נמצא */
async function waitingDoc(company, s, docno) {
  return rows(await call(company, 'GET', waitQuery(s, `${s.key} eq '${q(docno)}'`, 1))).map(strip)[0] ?? null;
}

/**
 * קישור שפותח את המסמך המסוים, בחברה ובמסך שלו (נבדק בלחיצה 24.11.26). הדף ‎openmail.htm‎ של פריוריטי
 * מחליט לבד: התוכנה המותקנת, פריוריטי בדפדפן, או האפליקציה בטלפון.
 */
function docLink(company, screen, docno) {
  const c = credentials();
  const ini = c.ini || DEFAULT_INI;
  const v = /^[\w.\-/]+$/.test(String(docno)) ? String(docno) : enc(String(docno));
  const t = c.tenant || tenantOf(ini);
  return `https://${c.host || DEFAULT_HOST}/webui/openmail.htm?${t ? `tenant=${t}&` : ''}priority:priform@${screen}:${v}:${company}:${ini}:1`;
}

/**
 * הסביבה בענן של פריוריטי (‎tabb2121.ini‎ ← ‎B2121‎ — פריוריטי בדפדפן: ‎/webui/B2121/‎). בלי התוסף של פריוריטי בדפדפן,
 * ‎openmail.htm‎ מעביר ל-‎/webui/<tenant>/‎ — בלי ‎tenant‎ הוא מעביר לשורש השרת, ושם 404 (קרה לגולן, 24.11.26).
 */
function tenantOf(ini) {
  const m = /^tab(\w+)\.ini$/i.exec(String(ini ?? '').trim());
  return m ? m[1].toUpperCase() : '';
}

// ---------------------------------------------------------------------------
// 🔎 "מה קרה עם המסמך שלי?" (server/priority/my-docs.js) — קריאה בלבד
// ---------------------------------------------------------------------------

/**
 * דרישות הרכש שהעובד פתח (‎INITUSERLOGIN‎ — מי שפתח; לא הבעלים, שהוא בדרך כלל "לטיפול" — הוחלט 26.11.26),
 * מ-‎since‎ (‎YYYY-MM-DD‎). החדשה קודם
 */
async function myDemands(company, logins, since) {
  const who = logins.filter(Boolean).map((l) => `INITUSERLOGIN eq '${q(l)}'`);
  if (!who.length) return [];
  const f = `(${who.join(' or ')}) and CURDATE ge ${since}T00:00:00Z`;
  return rows(await call(company, 'GET', `PURDEMANDS?$filter=${enc(f)}&$select=${PD_SEL}`
    + `&$expand=PDUSER_SUBFORM($select=${PDUSER_SEL}),PRDITEMS_SUBFORM($select=PDES)&$orderby=CURDATE%20desc&$top=40`)).map(strip);
}

/**
 * הזמנות הרכש של פרויקט מ-‎since‎ (‎YYYY-MM-DD‎), עם השורות — לשאלה "הוזמנה מכולה למגרש 50?" ולהזמנות של דרישה.
 * החדשה קודם. נבדק 26.11.26: כ-30 הזמנות לפרויקט בשנה, שנייה וחצי.
 */
async function projectOrders(company, projdocno, since) {
  const f = `PROJDOCNO eq '${q(projdocno)}' and CURDATE ge ${since}T00:00:00Z`;
  return rows(await call(company, 'GET', `PORDERS?$filter=${enc(f)}&$select=ORDNAME,STATDES,CURDATE,CDES,PRDNO,PROJDOCNO,PROJDES`
    + '&$expand=PORDERITEMS_SUBFORM($select=PDES,TQUANT,TUNITNAME,DUEDATE,PRDNO)&$orderby=CURDATE%20desc&$top=300')).map(strip);
}

/**
 * דרישות הרכש של פרויקט מ-‎since‎ (‎YYYY-MM-DD‎), עם השורות — לשאלה "היה הזמנה של פחים?" (גם מה שעוד בדרישה, 16.12.26).
 * החדשה קודם.
 */
async function projectDemands(company, projdocno, since) {
  const f = `PROJDOCNO eq '${q(projdocno)}' and CURDATE ge ${since}T00:00:00Z`;
  return rows(await call(company, 'GET', `PURDEMANDS?$filter=${enc(f)}&$select=${PD_SEL}`
    + `&$expand=PDUSER_SUBFORM($select=${PDUSER_SEL}),PRDITEMS_SUBFORM($select=PDES,TQUANT,TUNITNAME,DUEDATE)&$orderby=CURDATE%20desc&$top=150`)).map(strip);
}

/**
 * ההזמנות שנפתחו מדרישה. מדרישה אחת יכולות להיפתח כמה הזמנות (‎PD26000056‎ → שתיים); הזמנה מכמה דרישות — אין.
 * מספר הדרישה רשום לפעמים רק בשורות ההזמנה (‎PO26000138‎ ← ‎PD26000066‎, נבדק 26.11.26), ופריוריטי לא מסנן לפי שורות
 * (‎any()‎ — לא נתמך). לכן, כשידוע הפרויקט — כל הזמנות הפרויקט מתאריך הדרישה, ובודקים כותרת ושורות; אחרת — רק כותרת.
 */
async function ordersOfDemand(company, prdno, { project = '', since = '' } = {}) {
  if (project && since) {
    return (await projectOrders(company, project, since))
      .filter((o) => o.PRDNO === prdno || (o.PORDERITEMS_SUBFORM ?? []).some((l) => l.PRDNO === prdno))
      .sort((a, b) => String(a.CURDATE ?? '').localeCompare(String(b.CURDATE ?? '')));
  }
  return rows(await call(company, 'GET', `PORDERS?$filter=${enc(`PRDNO eq '${q(prdno)}'`)}&$select=ORDNAME,STATDES,CDES,CURDATE&$orderby=CURDATE&$top=10`)).map(strip);
}

/** מסמכים ממסך עם סבב מאשרים (‎s‎ — מ-‎approvalScreens‎), בכל סטטוס, לפי ‎filter‎ — למשל החוזים של העובד */
// ---------------------------------------------------------------------------
// הדפסה רשמית — דרך ה-Web SDK (‎priority-sdk.js‎). ה-REST לא יודע להדפיס.
// ---------------------------------------------------------------------------

/** הדפסה = קריאה: מותרת לכל חברה מוכרת, כמו ‎GET‎ */
function sdkCreds(company) {
  if (!isEnabled()) throw new PriorityError('החיבור לפריוריטי אינו מוגדר (מסך ההגדרות של משימון פריוריטי)');
  companyUrl(company, 'GET');
  const c = credentials();
  return { host: c.host || DEFAULT_HOST, ini: c.ini || DEFAULT_INI, user: c.user, password: c.password };
}

/**
 * הזמנת רכש כפי שפריוריטי מדפיס אותה ("הדפסת הזמנת רכש", ‎WWWSHOWPORDER‎), כ-PDF — ההזמנה שהספק מקבל.
 * @returns {Promise<Buffer>}
 */
function printOrder(company, ordname) {
  return Sdk.printPdf(sdkCreds(company), { company, form: 'PORDERS', key: 'ORDNAME', docno: ordname, procedure: 'WWWSHOWPORDER' });
}

async function screenDocs(company, s, filter, top = 30) {
  return rows(await call(company, 'GET', waitQuery(s, filter, top))).map(strip);
}

module.exports = {
  standingPayments, withWriteLimit, inCall,
  connection, onUsage, _rowsIn: rowsIn, _entityOf: entityOf,
  newParts, rankParts,
  myDemands, ordersOfDemand, projectOrders, projectDemands, screenDocs,
  suppliersByWords, ordersByProject, supplierContact, setSupplierEmail, warehouseAddress, projectChapters, chapterFormOf, setChapterForm,
  COMPANIES, DEFAULT_HOST, DEFAULT_INI, configure, syncCompanies, ping, isEnabled, allowed, companyOf, isTest, resolveCompany, companiesByName, PriorityError,
  GENERAL, NO_VAT_CODE, TAX_CODES, PAY_TERMS, DEFAULT_PAY, payTerm, payLabel, payFromText, dueDate, projectWarehouses, warehouses, warehouseExists, defaultWarehouse, supplierHistory, recentLines, partByCode, findPartsByText, searchParts, generalCoding, warehouseOf, findSuppliers, supplierByCode, findReceiptByBooknum, getOrder, openOrders, findPartExact, lastSubchapter, projects, matchProjects, readReceipt,
  receiptLines, finalOrders, ordersSince, ordersByName, orderForNotice, demandInitiator, demandForNotice, projectManager, priorityUser,
  readDialog, createReceipt, addOrderLine, addFreeLine, setLineQty, setLineDes, setHeader, attach, deleteAttachment, setDialog, finalizeReceipt, cancelReceipt, receiptStatus, deleteLines,
  PD_TYPES, demandCodes, recentDemandProjects, createDemand, addDemandLine, setDemand, submitDemand, isNoApproversError, readDemand, waitingDemands, demandItems, nextSigner, cancelDemand, setDemandDialog, appendDemandDialog, setDemandLine, deleteDemandLine, reopenDemand, REOPEN_STATUS, purchaseOrderOwners, attachDemand, priorityUsers, budgetPairs, isCodingError, isLimitError, LIMIT_TEXT,
  PLANNED_PAY_DATE_FIELD, PLANNED_PAY_DATE_TYPES, setPlannedPayDate,
  PAY_STATUS, PARTIAL_STATUSES, payReceipts, payPartials, payDeals, payOpenInvoices, payEntered, payDetails, payDocStatus, payDocParts, payInvoices, payLedger,
  createSupplierInvoice, pullToInvoice, addInvoiceLine, supplierInvoice, attachToInvoice, setInvoiceAccount, lastExpenseAccount, suppliersIndex, supplierVat,
  paymentBanks, createPayment, paymentDoc, paymentDraft, setPaymentDate, paymentRefInfo, docFiles, attachFile, FILE_KEYS, PAY_FORMS, supplierInvoicesByBooknum, setInvoiceAllocation, invoicePayments, linkInvoicePayment,
  supplierPriceLists, addPriceListItem, deletePriceListItem, supplierParts, addSupplierPart, deleteSupplierPart, openPriceList, ordersOfOwner, priceListNames,
  parseApprovalScreens, approvalScreens, isBlockedScreen, waitingDocs, waitingHeads, waitingDoc, docHistory, docLink, tenantOf,
  printOrder,
  _call: call
};
