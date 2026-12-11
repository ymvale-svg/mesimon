'use strict';
/**
 * ערכת עזר מינימלית ל-HTTP — נתב, קריאת גוף הבקשה, עוגיות, הגשת קבצים סטטיים.
 * מחליפה תלות ב-Express; אין שום חבילה חיצונית בפרויקט.
 */
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  // מניפסט האפליקציה. בלי הסוג הנכון הוא מוגש כזרם בתים, וכלי בדיקה
  // וכלי אריזת ה-APK אינם מזהים אותו כמניפסט.
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  // robots.txt ומפת האתר — מנועי חיפוש מצפים לסוג הנכון
  '.txt': 'text/plain; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  // הקלטת קול. בלי הסוג הנכון הקובץ מוגש כזרם בתים, והדפדפן מוריד אותו
  // במקום לנגן — כלומר הודעה קולית שאי אפשר לשמוע בלי לצאת מהמערכת
  '.wav': 'audio/wav',
  // סרטוני "מה חדש"
  '.mp4': 'video/mp4',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8'
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

const badRequest = (msg) => new HttpError(400, msg);
const unauthorized = (msg = 'נדרשת התחברות מחדש') => new HttpError(401, msg);
const forbidden = (msg = 'אין לך הרשאה לבצע פעולה זו') => new HttpError(403, msg);
const notFound = (msg = 'הפריט המבוקש לא נמצא') => new HttpError(404, msg);

/** פענוח קידוד אחוזים בנתיב; קידוד שבור (‎%E0%A4%A‎) הוא 400 ולא חריגה כללית שהופכת ל-500 */
function decodePath(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    throw badRequest('כתובת לא תקינה');
  }
}

class Router {
  constructor() {
    this.routes = [];
  }

  add(method, pattern, handler) {
    const keys = [];
    const regex = new RegExp(
      '^' +
        pattern
          .split('/')
          .map((seg) => {
            if (seg.startsWith(':')) {
              keys.push(seg.slice(1));
              return '([^/]+)';
            }
            return seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
          })
          .join('/') +
        '$'
    );
    this.routes.push({ method, regex, keys, handler });
    return this;
  }

  get(p, h) { return this.add('GET', p, h); }
  post(p, h) { return this.add('POST', p, h); }
  put(p, h) { return this.add('PUT', p, h); }
  patch(p, h) { return this.add('PATCH', p, h); }
  delete(p, h) { return this.add('DELETE', p, h); }

  match(method, pathname) {
    for (const route of this.routes) {
      if (route.method !== method) continue;
      const m = route.regex.exec(pathname);
      if (!m) continue;
      const params = {};
      route.keys.forEach((key, i) => {
        params[key] = decodePath(m[i + 1]);
      });
      return { handler: route.handler, params };
    }
    return null;
  }
}

function parseCookies(req) {
  const header = req.headers.cookie;
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const raw = part.slice(idx + 1).trim();
    // עוגייה אחת בקידוד שבור לא מפילה את כל הבקשה — נשמרת כמו שהיא
    let value = raw;
    try { value = decodeURIComponent(raw); } catch { /* קידוד שבור */ }
    out[part.slice(0, idx).trim()] = value;
  }
  return out;
}

const MAX_BODY = 60 * 1024 * 1024; // 60MB — קבצים מועלים כ-base64 בתוך JSON

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new HttpError(413, 'הקובץ גדול מדי'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const buf = await readBody(req);
  if (!buf.length) return {};
  let data;
  try {
    data = JSON.parse(buf.toString('utf8'));
  } catch {
    throw badRequest('גוף הבקשה אינו JSON תקין');
  }
  // ‎null‎, מספר או מחרוזת — כל נקודות הקצה מצפות לאובייקט; בלי זה הן קורסות ב-500
  if (data === null || typeof data !== 'object') throw badRequest('גוף הבקשה אינו JSON תקין');
  return data;
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload ?? null), 'utf8');
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'strict-transport-security': 'max-age=31536000'
  });
  res.end(body);
}

function sendText(res, status, text, contentType = 'text/plain; charset=utf-8', extraHeaders = {}) {
  const body = Buffer.from(text, 'utf8');
  res.writeHead(status, { 'content-type': contentType, 'content-length': body.length, ...extraHeaders });
  res.end(body);
}

// כותרות הגנה לכל קובץ סטטי (כולל מעטפת האפליקציה ומסך הכניסה): מניעת הטמעה באתר זר
// (clickjacking), ניחוש סוג תוכן, וחיבור HTTPS בלבד.
const SECURITY_HEADERS = {
  'x-frame-options': 'DENY',
  'content-security-policy': "frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'strict-transport-security': 'max-age=31536000'
};

/**
 * ‎req‎ — לבקשות טווח (‎Range‎). ספארי, וכל דפדפן באייפון, אינו מנגן סרטון
 * משרת שאינו עונה עליהן ב-206: הוא מבקש קודם שני בתים, ובלי תשובה חלקית
 * הסרטון פשוט לא מתחיל.
 */
function serveStatic(res, rootDir, urlPath, req = null) {
  const clean = decodePath(urlPath.split('?')[0]);
  const rel = clean === '/' ? 'index.html' : clean.replace(/^\/+/, '');
  const target = path.resolve(rootDir, rel);
  const rootResolved = path.resolve(rootDir);
  // ‎rootResolved + path.sep‎ — אחרת תיקייה שכנה כמו ‎public-secret‎ עוברת את הבדיקה
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
    res.writeHead(403).end();
    return true;
  }
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) return false;

  const ext = path.extname(target).toLowerCase();
  const stat = fs.statSync(target);
  const headers = {
    'content-type': MIME[ext] ?? 'application/octet-stream',
    'cache-control': 'no-cache',
    'accept-ranges': 'bytes',
    ...SECURITY_HEADERS
  };
  const range = /^bytes=(\d*)-(\d*)$/.exec(String(req?.headers?.range ?? ''));
  if (range && (range[1] || range[2])) {
    // ‎bytes=-500‎ — 500 הבתים האחרונים; ‎bytes=100-‎ — מ-100 עד הסוף
    const start = range[1] ? Number(range[1]) : Math.max(0, stat.size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
    if (start > end || start >= stat.size) {
      res.writeHead(416, { 'content-range': `bytes */${stat.size}`, ...SECURITY_HEADERS }).end();
      return true;
    }
    res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${stat.size}`, 'content-length': end - start + 1 });
    fs.createReadStream(target, { start, end }).pipe(res);
    return true;
  }
  res.writeHead(200, { ...headers, 'content-length': stat.size });
  fs.createReadStream(target).pipe(res);
  return true;
}

/**
 * 🛡️ קובץ ממקור חיצוני (קובץ מצורף ממייל): הסוג שהשולח הצהיר לא קובע איך הדפדפן מציג אותו. PDF ותמונה רגילה —
 * נפתחים בדפדפן; כל סוג אחר (HTML, SVG, XML…) — הורדה כ-octet-stream, כי אחרת סקריפט בקובץ רץ באתר בשם העובד.
 * תמיד ‎nosniff‎; בהורדה גם ‎sandbox‎ (לא ב-PDF — כרום לא מציג PDF בדף עם sandbox). ‎f = { buf, mime, name }‎
 */
const SAFE_INLINE = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp']);
function sendUntrustedFile(res, f) {
  const type = String(f?.mime ?? '').split(';')[0].trim().toLowerCase();
  const inline = SAFE_INLINE.has(type);
  res.writeHead(200, {
    'content-type': inline ? type : 'application/octet-stream',
    'content-length': f.buf.length,
    'content-disposition': `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name ?? 'file')}`,
    'cache-control': 'private, no-cache',
    'x-content-type-options': 'nosniff',
    'content-security-policy': inline ? "frame-ancestors 'self'" : "sandbox; default-src 'none'; frame-ancestors 'none'"
  });
  res.end(f.buf);
}

function parseUrl(req) {
  return new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
}

module.exports = {
  Router, HttpError, MIME,
  badRequest, unauthorized, forbidden, notFound,
  parseCookies, readBody, readJson,
  sendJson, sendText, sendUntrustedFile, serveStatic, parseUrl
};
