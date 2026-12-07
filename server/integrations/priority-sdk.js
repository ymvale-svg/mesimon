'use strict';
/**
 * ה-Web SDK של פריוריטי — עבודה מול המסכים כמו משתמש: פתיחת מסך, סינון, הפעלת פעולה (Procedure) מהתפריט.
 * מה שה-REST (‎priority.js‎) לא יודע: בעיקר **הדפסה רשמית** של מסמך ל-PDF.
 *
 * נבדק 29.11.26 ("אפיון — סריקת מסמכי רכש לפריוריטי.md", "הדפסה ל-PDF"):
 *  • הכתובת: ‎https://<שרת>/wcf/service.svc‎ — כתובת שמסתיימת ב-‎.svc‎ (בלי זה הספרייה פונה ל-‎/wcf/wcf/Service.svc‎, שאינו קיים אצלנו).
 *  • אותו משתמש API וסיסמה של ה-REST; בלי ‎appid‎ / ‎appkey‎.
 *  • עובד גם כשה-REST חסום ב-"API read transactions limit exceeded".
 *
 * הספרייה (‎server/vendor/priority-web-sdk.js‎, ‎priority-web-sdk‎ 3.0.39) נטענת רק בשימוש הראשון, עם תחליפים משלנו
 * לשלוש התלויות שלה: ‎xhr2‎ ← ‎FetchXhr‎ (כל הפניות דרך ‎fetch‎, כמו שאר החיבור לפריוריטי — ובבדיקות הרשת חסומה),
 * ‎base-64‎ ← ‎Buffer‎, ‎moment-timezone‎ ← ‎Intl‎.
 *
 * הספרייה מחזיקה מצב גלובלי אחד (התחברות, מסך פתוח) — לכן כל פעולה רצה בתור, אחת אחרי השנייה.
 *
 * **כלל בטיחות:** לפני כל פעולה על מסמך — מסננים לפי המספר שלו ומוודאים שהשורה הפעילה היא המסמך הזה (‎openRow‎).
 * בבדיקה הראשונה, אחרי ‎saveRow‎ השורה הפעילה חזרה למסמך אחר, והפעולה הופעלה עליו.
 */
const fs = require('node:fs');
const path = require('node:path');
const { Paths } = require('../core');

const TIMEOUT = 120000;
const VENDOR = path.join(Paths.SERVER, 'vendor', 'priority-web-sdk.js');

class SdkError extends Error {}

// ---------------------------------------------------------------------------
// התחליפים לתלויות של הספרייה
// ---------------------------------------------------------------------------

/** ‎XMLHttpRequest‎ מינימלי מעל ‎fetch‎ — מה שהספרייה משתמשת בו: ‎open / setRequestHeader / send / onreadystatechange / status / responseText‎ */
class FetchXhr {
  constructor() {
    this.readyState = 0;
    this.status = 0;
    this.statusText = '';
    this.responseText = '';
    this.withCredentials = false;
    this.onreadystatechange = null;
    this._headers = {};
    this._resHeaders = null;
    this._ctrl = null;
  }

  open(method, url) { this._method = method; this._url = url; this.readyState = 1; }
  setRequestHeader(k, v) { this._headers[k] = v; }
  getResponseHeader(k) { return this._resHeaders?.get(k) ?? null; }
  getAllResponseHeaders() { return this._resHeaders ? [...this._resHeaders].map(([k, v]) => `${k}: ${v}`).join('\r\n') : ''; }
  abort() { this._ctrl?.abort(); }

  send(body) {
    this._ctrl = new AbortController();
    const timer = setTimeout(() => this._ctrl.abort(), TIMEOUT);
    timer.unref?.();
    const done = () => { clearTimeout(timer); this.readyState = 4; this.onreadystatechange?.(); };
    fetch(this._url, { method: this._method, headers: this._headers, body: body ?? undefined, signal: this._ctrl.signal })
      .then(async (res) => {
        this.status = res.status;
        this.statusText = res.statusText;
        this._resHeaders = res.headers;
        this.responseText = await res.text();
        done();
      })
      .catch((err) => {
        // ‎status = 0‎ — הספרייה מתרגמת ל"תקלת תקשורת"
        this.status = 0;
        this.statusText = String(err?.message ?? err);
        done();
      });
  }
}

const base64 = {
  encode: (s) => Buffer.from(String(s), 'latin1').toString('base64'),
  decode: (s) => Buffer.from(String(s), 'base64').toString('latin1')
};

/** רק מה שהספרייה שואלת: ‎moment.tz.guess()‎ ו-‎moment.tz(name).utcOffset()‎ (בדקות) */
function tzOffset(name) {
  const now = new Date();
  const local = new Date(now.toLocaleString('en-US', { timeZone: name }));
  const utc = new Date(now.toLocaleString('en-US', { timeZone: 'UTC' }));
  return Math.round((local - utc) / 60000);
}
const moment = { tz: Object.assign((name) => ({ utcOffset: () => tzOffset(name) }), { guess: () => Intl.DateTimeFormat().resolvedOptions().timeZone }) };

const SHIMS = { 'base-64': base64, xhr2: FetchXhr, 'moment-timezone': moment };

let lib = null;
/** טעינת הספרייה עם התחליפים (פעם אחת). ‎https‎ — מוחלף בריק: אצלנו אין לה שימוש בו */
function load() {
  if (lib) return lib;
  const src = fs.readFileSync(VENDOR, 'utf8');
  const mod = { exports: {} };
  const shimRequire = (name) => {
    if (name in SHIMS) return SHIMS[name];
    throw new Error(`no ${name}`); // ‎https‎ — הספרייה עוטפת ב-try
  };
  FetchXhr.nodejsSet = () => {};
  // eslint-disable-next-line no-new-func
  new Function('require', 'module', 'exports', 'global', src)(shimRequire, mod, mod.exports, globalThis);
  lib = mod.exports;
  return lib;
}

// ---------------------------------------------------------------------------
// תור, התחברות
// ---------------------------------------------------------------------------

let chain = Promise.resolve();
/** כל עבודה מול הספרייה — אחת אחרי השנייה */
function queued(fn) {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

const sdkUrl = (host) => `https://${host}/wcf/service.svc`;
/** שגיאה של הספרייה: ‎{ type, code, message }‎ — לטקסט */
const errText = (e) => String(e?.message ?? e ?? '').replace(/^@@@/, '').trim().slice(0, 300) || 'שגיאה לא ידועה';

let session = null; // ‎{ key }‎ — עם מה התחברנו
async function login(creds, company) {
  const key = `${creds.host}|${creds.ini}|${creds.user}`;
  if (session?.key === key) return;
  const P = load();
  try {
    await P.login({ username: creds.user, password: creds.password, url: sdkUrl(creds.host), tabulaini: creds.ini, language: 1, company, appname: 'mesimon', devicename: 'mesimon' });
  } catch (e) {
    throw new SdkError(`אין חיבור ל-Web SDK של פריוריטי: ${errText(e)}`);
  }
  session = { key };
}

/**
 * עבודה מול מסך: התחברות (פעם אחת), ‎fn(P)‎. נכשל — מתחברים מחדש ומנסים פעם נוספת (החיבור פג אחרי זמן).
 * @param {{host, ini, user, password}} creds
 */
function withSdk(creds, company, fn) {
  return queued(async () => {
    for (let attempt = 0; ; attempt++) {
      await login(creds, company);
      try {
        return await fn(load());
      } catch (e) {
        if (e instanceof SdkError || attempt) throw e instanceof SdkError ? e : new SdkError(errText(e));
        session = null;
      }
    }
  });
}

// ---------------------------------------------------------------------------
// מסמך → פעולה → PDF
// ---------------------------------------------------------------------------

/**
 * מסנן את המסך למסמך אחד ומוודא שהשורה הפעילה היא הוא. מחזיר את השורה.
 * @param form   מסך פתוח (‎P.formStart‎)
 * @param {string} key  שדה המפתח (‎DOCNO‎ / ‎ORDNAME‎)
 */
async function openRow(form, key, value) {
  await form.setSearchFilter({ or: 0, ignorecase: 0, QueryValues: [{ field: key, fromval: value, op: '=', sort: 0, isdesc: 0 }] });
  const rows = (await form.getRows(1))?.[form.name] ?? {};
  const hit = Object.entries(rows).find(([, r]) => r?.[key] === value);
  if (!hit) throw new SdkError(`${value} לא נמצא במסך ${form.name}`);
  await form.setActiveRow(Number(hit[0]));
  return hit[1];
}

/** הפורמט להדפסה: לפי שם (‎preferred‎ — חלק מהכותרת), אחרת המסומן בפריוריטי, אחרת הראשון */
function pickFormat(formats = [], preferred = '') {
  const byName = preferred ? formats.find((f) => String(f.title ?? '').includes(preferred)) : null;
  return (byName ?? formats.find((f) => f.selected) ?? formats[0])?.format ?? -1;
}

/**
 * מריץ את שלבי הפעולה עד הסוף ומחזיר את הקבצים שהציגה (‎displayUrl‎).
 * הדפסה: ‎documentOptions‎ (פורמט, PDF) ← ‎displayUrl‎ ← ‎end‎. הודעת אישור (‎message‎) — רק כש-‎confirm‎.
 * שלב שדורש קלט (‎inputFields‎ וכו') — עוצרים: אין לנו מה למלא, ולא ממשיכים בעיוורון.
 */
async function drive(step, { format = '', confirm = false } = {}) {
  const urls = [];
  for (let i = 0; i < 12 && step && step.type !== 'end'; i++) {
    const p = step.proc;
    switch (step.type) {
      case 'documentOptions': step = await p.documentOptions(1, pickFormat(step.formats, format), 1); break;
      case 'reportOptions': step = await p.reportOptions(1, pickFormat(step.formats, format)); break;
      case 'displayUrl': urls.push(...(step.Urls ?? [])); step = await p.continueProc(); break;
      case 'message':
        if (!confirm && step.messagetype !== 'information') { await p.cancel?.(); throw new SdkError(`הפעולה ביקשה אישור: ${step.message}`); }
        step = await p.message(1); break;
      default:
        await p.cancel?.();
        throw new SdkError(`הפעולה עצרה בשלב שדורש קלט (${step.type})`);
    }
  }
  return urls;
}

/** הקובץ מתוך ‎displayUrl‎: מה-‎datauri‎ (בלי פנייה נוספת), או מהכתובת */
async function fileOf(u) {
  if (u?.datauri) {
    const [head, data] = u.datauri.split(',');
    return { buf: Buffer.from(data ?? '', /;base64/.test(head) ? 'base64' : 'utf8'), mime: head.replace(/^data:|;.*$/g, '') };
  }
  const res = await fetch(u.url, { signal: AbortSignal.timeout(TIMEOUT) });
  if (!res.ok) throw new SdkError(`הקובץ מפריוריטי לא ירד (${res.status})`);
  return { buf: Buffer.from(await res.arrayBuffer()), mime: (res.headers.get('content-type') ?? '').replace(/;.*$/, '') };
}

/**
 * הדפסה רשמית של מסמך ל-PDF — כמו "הדפסה" מהתפריט בפריוריטי.
 * @param {{host, ini, user, password}} creds
 * @param {{company, form, key?, docno, procedure, format?}} o  ‎format‎ — חלק משם הפורמט ("רגילה"); בלי — ברירת המחדל של פריוריטי
 * @returns {Promise<Buffer>}
 */
function printPdf(creds, { company, form, key = 'DOCNO', docno, procedure, format = '' }) {
  return withSdk(creds, company, async (P) => {
    const f = await P.formStart(form, null, null, company, 0);
    try {
      await openRow(f, key, docno);
      const urls = await drive(await f.activateStart(procedure, 'P'), { format });
      for (const u of urls) {
        const file = await fileOf(u);
        if (file.mime === 'application/pdf' || file.buf.subarray(0, 4).toString() === '%PDF') return file.buf;
      }
      throw new SdkError(`ההדפסה של ${docno} לא החזירה PDF`);
    } finally {
      await f.endCurrentForm().catch(() => {});
    }
  });
}

module.exports = { printPdf, SdkError, sdkUrl, _FetchXhr: FetchXhr, _openRow: openRow, _pickFormat: pickFormat, _drive: drive, _fileOf: fileOf, _load: load, _reset: () => { session = null; } };
