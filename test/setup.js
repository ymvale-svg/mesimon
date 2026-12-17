'use strict';
/**
 * נטען לפני כל קובץ בדיקה (‎node --test --require ./test/setup.js‎). כל קובץ רץ בתהליך נפרד, ולכן:
 *   • מסד נתונים ותיקיית קבצים זמניים וחדשים לכל קובץ — לא נוגעים ב-data/ האמיתי.
 *   • בלי מפתחות לשירותים חיצוניים — אף זרימה לא "מופעלת" בטעות.
 *   • חסימת רשת: כל פנייה החוצה (לא localhost) נכשלת מיד. בדיקה שצריכה שירות חיצוני מקבלת זיוף מ-test/fakes.
 */
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const https = require('node:https');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mesimon-test-'));
process.env.DATA_DIR = path.join(tmp, 'data');
process.env.UPLOADS_DIR = path.join(tmp, 'uploads');
process.env.TZ = process.env.TZ || 'UTC';
process.env.MESIMON_TEST = '1';

// מפתחות שמפעילים חיבורים חיצוניים — לעולם לא בבדיקה
const SECRET_VARS = [
  'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GITHUB_TOKEN', 'GOOGLE_SPEECH_API_KEY', 'RUNPOD_API_KEY', 'RUNPOD_ENDPOINT_ID',
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_LOGIN_CLIENT_ID', 'GOOGLE_LOGIN_CLIENT_SECRET',
  'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM', 'SMTP_FROM_NAME', 'SMTP_REPLY_TO',
  'PRIORITY_USER', 'PRIORITY_PASSWORD', 'PO_NOTIFY_COMPANIES', 'TIMELESS_ACCESS_TOKEN',
  'ZOOM_ACCOUNT_ID', 'ZOOM_CLIENT_ID', 'ZOOM_CLIENT_SECRET', 'ZOOM2_ACCOUNT_ID', 'ZOOM2_CLIENT_ID', 'ZOOM2_CLIENT_SECRET',
  'TIFUL360_INBOUND_KEY', 'TIFUL360_API_URL', 'TIFUL360_API_KEY', 'BOT_REVIEW_KEY', 'RENDER',
  'ADMIN_EMAIL', 'ADMIN_PASSWORD', 'ADMIN_NAME', 'PUBLIC_URL', 'TELEGRAM_API_ID', 'TELEGRAM_API_HASH'
];
for (const k of SECRET_VARS) delete process.env[k];
// אף חברה אמיתית של פריוריטי לא פתוחה לכתיבה — גם לא test11. ערך ריק לא מספיק: ‎priority.allowed()‎ נופל אז ל-test11.
// (דרישת רכש מקבלת גם ערך שאינו קוד חברה — לכן ההגנה האמיתית היא הרשת החסומה כאן והזיופים ב-test/fakes.)
process.env.PRIORITY_COMPANIES = '__none__';
process.env.MAIL_MEMORY_OFF = '1';
// הדוחות מפריוריטי (‎integrations/priority-reports.js‎) — בלי הספרייה האמיתית: היא נתקעת על הרשת החסומה עד תקרת הזמן.
// בדיקה של הדוחות מזריקה ספרייה מזויפת (‎_setSdk‎)
process.env.MESIMON_WEB_SDK_OFF = '1';
// טלגרם (‎integrations/telegram.js‎) — בלי הספרייה האמיתית. בדיקה מזריקה ספרייה מזויפת (‎_internal.setLib‎)
process.env.MESIMON_TELEGRAM_OFF = '1';

const LOCAL = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const blocked = (host) => new Error(`בדיקה ניסתה לפנות לרשת (${host}). השתמשו בזיוף מ-test/fakes.`);
const hostOf = (target) => {
  try {
    if (target instanceof URL) return target.hostname;
    if (typeof target === 'string') return new URL(target).hostname;
    if (target && typeof target === 'object') return target.hostname || target.host || 'localhost';
  } catch { /* כתובת לא תקינה */ }
  return String(target);
};

const realFetch = globalThis.fetch;
globalThis.fetch = async function guardedFetch(input, init) {
  const host = hostOf(input instanceof Request ? input.url : input);
  if (!LOCAL.has(host)) throw blocked(host);
  return realFetch(input, init);
};

for (const mod of [http, https]) {
  for (const fn of ['request', 'get']) {
    const real = mod[fn];
    mod[fn] = function guarded(target, ...rest) {
      const host = hostOf(target).replace(/:\d+$/, '');
      if (!LOCAL.has(host)) throw blocked(host);
      return real.call(this, target, ...rest);
    };
  }
}

// טיימרים קבועים של השרת (ניקוי סשנים, רענון אסימונים…) לא מחזיקים את תהליך הבדיקה בחיים.
// במקום ‎--test-force-exit‎, שקוטע את הדיווח ומעלים בדיקות מהספירה.
// 📤 הדפסות של הקוד (‎console.log / info / debug‎) — ל-stderr, לא ל-stdout. ב-‎node --test‎ כל קובץ רץ בתהליך בן,
// והתוצאות שלו עוברות לתהליך הראשי בזרם בינארי על ה-stdout, מעורב בכל מה שמודפס שם. ב-Node 22 המפענח של הזרם
// שביר: שורת טקסט שמגיעה באותו מקטע מיד אחרי הודעה בינארית מפוענחת כהודעה, והקובץ כולו נכשל ב-
// "Unable to deserialize cloned data due to invalid or unsupported version" (instinct-meta-ai.test.js, 17.12.26 —
// אחרי "בוט הוואטסאפ חובר מחדש"; קורה רק בעומס של הריצה המלאה. ב-Node 24 תוקן). stderr נקרא כטקסט בלבד.
// על האובייקט ‎console‎ עצמו — כך ‎t.mock.method(console, 'log')‎ ממשיך לעבוד.
if (process.env.NODE_TEST_CONTEXT === 'child-v8') {
  const toStderr = new console.Console({ stdout: process.stderr, stderr: process.stderr });
  for (const fn of ['log', 'info', 'debug', 'dir', 'table']) console[fn] = toStderr[fn].bind(toStderr);
}

const realSetInterval = globalThis.setInterval;
globalThis.setInterval = function unrefInterval(...args) {
  const t = realSetInterval.apply(this, args);
  t?.unref?.();
  return t;
};
