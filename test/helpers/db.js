'use strict';
/**
 * מסד נתונים לבדיקה: הקובץ הזמני שהוגדר ב-test/setup.js, אחרי bootstrap.
 * ‎fresh()‎ מוחק את נתוני הבדיקה הקודמת (משתמשים, משימות…) ומשאיר הגדרות וכללים מובנים.
 */
// קובץ שרץ לבד (‎node --test <קובץ>‎, בלי ‎--require ./test/setup.js‎) — ההגנות נטענות כאן, לפני מסד הנתונים,
// אחרת הבדיקה כותבת ל-data/ האמיתי ומשאירה מצב לריצה הבאה. עם ‎--require‎ — אותו מודול, נטען פעם אחת.
require('../setup');
const crypto = require('node:crypto');
const D = require('../../server/core/db');

let booted = false;
function boot() {
  if (!booted) {
    D.bootstrap();
    // ⚡ הבדיקות הקיימות — התהליך הרגיל של קבלת סחורה ודרישת רכש (בלי "מהירה / רגילה?"). המצב המהיר נבדק ב-*-fast.service.test.js
    D.setSetting('priority_fast_mode', false);
    booted = true;
  }
  return D;
}

let seq = 0;
let emailSeq = 0;
/**
 * כתובת מייל ייחודית לבדיקה — מונה + מזהה אקראי, לא ‎Date.now()‎: שתי קריאות באותה אלפית שנייה (או בזמן מזויף)
 * נתנו אותה כתובת ו-‎UNIQUE constraint failed: users.email‎.
 */
function uniqueEmail(prefix = 'user', domain = 'test.local') {
  emailSeq += 1;
  return `${prefix}-${emailSeq}-${crypto.randomUUID().slice(0, 8)}@${domain}`;
}

/** משתמש לבדיקה. ‎role‎: admin / manager / member … */
function user(overrides = {}) {
  boot();
  seq += 1;
  const now = new Date().toISOString();
  const row = {
    full_name: `משתמש ${seq}`,
    email: uniqueEmail(`user${seq}`),
    role: 'member',
    ...overrides
  };
  const cols = D.all('PRAGMA table_info(users)').map((c) => c.name);
  const data = { created_at: now, ...row };
  if (cols.includes('password_hash') && data.password_hash === undefined) data.password_hash = 'x';
  const keys = Object.keys(data).filter((k) => cols.includes(k));
  const info = D.run(`INSERT INTO users (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, ...keys.map((k) => data[k]));
  return D.get('SELECT * FROM users WHERE id = ?', Number(info.lastInsertRowid));
}

module.exports = { boot, user, uniqueEmail, D };
