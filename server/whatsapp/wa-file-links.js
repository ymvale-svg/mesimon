'use strict';
/**
 * 📄 קישור זמני לקובץ שהבוט שולח (17.12.26). מאז 9.12 כל העלאה לשרת ה-media של Green API (‎sendFileByUpload‎) נתקעה על
 * זמן קצוב — גם אחרי שלושה ניסיונות ותיקון כתובת השרת (יומן: ~12 קבצי קבלת סחורה בשבוע שלא הגיעו). עכשיו הקובץ מוגש
 * מהשרת שלנו בקישור חד-פעמי לרבע שעה, ו-Green API מוריד אותו בעצמו (‎sendFileByUrl‎, דרך שרת ה-API שההודעות עוברות בו).
 *
 *   GET /api/public/wa-file/<token> — הקובץ, בלי התחברות; הקישור אקראי (192 ביט), פג אחרי ‎TTL_MS‎, ונמחק אחרי ‎MAX_GETS‎.
 */
const crypto = require('node:crypto');

const TTL_MS = 15 * 60 * 1000;
const MAX_GETS = 3;          // Green API לפעמים מוריד פעמיים (בדיקת סוג, הורדה)
const MAX_FILES = 50;
const links = new Map();     // token → { buf, fileName, mime, exp, gets }

function purge(now = Date.now()) {
  for (const [k, v] of links) if (v.exp <= now || v.gets >= MAX_GETS) links.delete(k);
  while (links.size > MAX_FILES) links.delete(links.keys().next().value);
}

/** קובץ ‎{ buf, fileName, mime }‎ ← ‎token‎ */
function put(file) {
  purge();
  const token = crypto.randomBytes(24).toString('base64url');
  links.set(token, { buf: file.buf, fileName: file.fileName || 'file', mime: file.mime || 'application/octet-stream', exp: Date.now() + TTL_MS, gets: 0 });
  return token;
}

function get(token) {
  purge();
  const f = links.get(String(token ?? ''));
  if (!f) return null;
  f.gets += 1;
  return f;
}

/** הכתובת המלאה — ‎root‎ הוא הכתובת הציבורית של משימון. הסיומת — כדי ש-Green API יזהה את סוג הקובץ */
function urlOf(root, token, fileName = '') {
  const ext = (/\.([a-z0-9]{1,5})$/i.exec(String(fileName)) ?? [])[1] ?? 'bin';
  return `${root}/api/public/wa-file/${token}/file.${ext.toLowerCase()}`;
}

function register(router) {
  router.get('/api/public/wa-file/:token/:name', async (req, res, ctx) => {
    const f = get(ctx.params.token);
    if (!f) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': f.mime, 'Content-Length': f.buf.length, 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' });
    res.end(f.buf);
  });
}

module.exports = { put, get, urlOf, register, _internal: { links, TTL_MS, MAX_GETS } };
