'use strict';
/** ההגנות של test/setup.js — אם אחת מהן נשברת, בדיקות עלולות לפנות לשירות אמיתי */
const test = require('node:test');
const assert = require('node:assert/strict');
const https = require('node:https');
const os = require('node:os');

test('מסד הנתונים בתיקייה זמנית', () => {
  assert.ok(process.env.DATA_DIR.startsWith(os.tmpdir()));
  const D = require('../../server/core/db');
  assert.ok(D.DB_PATH.startsWith(os.tmpdir()));
});

test('fetch החוצה חסום', async () => {
  await assert.rejects(fetch('https://api.anthropic.com/v1/messages'), /לרשת/);
  await assert.rejects(fetch('https://p.priority-connect.online/odata'), /לרשת/);
});

test('https.request החוצה חסום', () => {
  assert.throws(() => https.request('https://graph.facebook.com/v1'), /לרשת/);
  assert.throws(() => https.request({ hostname: 'gmail.googleapis.com', path: '/' }), /לרשת/);
});

test('אין מפתחות לשירותים חיצוניים, ואין חברה פתוחה לכתיבה בפריוריטי', () => {
  for (const k of ['ANTHROPIC_API_KEY', 'PRIORITY_USER', 'PRIORITY_PASSWORD', 'SMTP_HOST', 'GOOGLE_CLIENT_ID']) {
    assert.equal(process.env[k], undefined, k);
  }
  const Priority = require('../../server/integrations/priority');
  assert.deepEqual(Priority.allowed(), ['__none__']);
  assert.ok(!Priority.allowed().includes('test11'));
});

test('קובץ בדיקה שרץ לבד (בלי ‎--require ./test/setup.js‎) — עזרי הבדיקות טוענים את ההגנות, ולא נוגעים ב-data/ האמיתי', () => {
  const { execFileSync } = require('node:child_process');
  const path = require('node:path');
  const root = path.join(__dirname, '..', '..');
  const env = { ...process.env };
  delete env.DATA_DIR; delete env.UPLOADS_DIR; delete env.PRIORITY_COMPANIES; delete env.NODE_OPTIONS;
  // תהליך רגיל, לא קובץ בדיקה של ‎node --test‎ — ההדפסה שלו נשארת ב-stdout
  delete env.NODE_TEST_CONTEXT;
  for (const helper of ['./test/helpers/db', './test/fakes']) {
    const out = execFileSync(process.execPath, ['-e',
      `require(${JSON.stringify(helper)}); const D = require('./server/core/db'); ` +
      'console.log(JSON.stringify({ db: D.DB_PATH, companies: process.env.PRIORITY_COMPANIES }))'], { cwd: root, env, encoding: 'utf8' });
    const r = JSON.parse(out.trim().split('\n').pop());
    assert.ok(r.db.startsWith(os.tmpdir()), `${helper}: ${r.db}`);
    assert.equal(r.companies, '__none__', helper);
  }
});

test('הדפסות (console.log / info) — ל-stderr, לא ל-stdout: ב-Node 22 טקסט ב-stdout שובר את דיווח התוצאות לתהליך הראשי', () => {
  // ‎node --test‎ מריץ כל קובץ בתהליך בן ומעביר את התוצאות בזרם בינארי על ה-stdout. טקסט שמתערב בו ("בוט הוואטסאפ
  // חובר מחדש") הפיל את instinct-meta-ai.test.js בריצה המלאה: "Unable to deserialize cloned data" (17.12.26)
  assert.equal(process.env.NODE_TEST_CONTEXT, 'child-v8', 'הבדיקה רצה כקובץ של node --test');
  const out = [];
  const err = [];
  const realOut = process.stdout.write;
  const realErr = process.stderr.write;
  // החלפה סינכרונית ושחזור מיד — הדיווח של ‎node --test‎ כותב ל-stdout, ואסור לבלוע ממנו
  process.stdout.write = (chunk) => { out.push(String(chunk)); return true; };
  process.stderr.write = (chunk) => { err.push(String(chunk)); return true; };
  try {
    console.log('הודעה מהשרת');
    console.info('עוד הודעה');
  } finally {
    process.stdout.write = realOut;
    process.stderr.write = realErr;
  }
  assert.deepEqual(out, []);
  assert.match(err.join(''), /הודעה מהשרת[\s\S]*עוד הודעה/);
});

test('t.mock.method(console, \'log\') — עדיין תופס את ההדפסה', (t) => {
  const seen = [];
  t.mock.method(console, 'log', (...a) => { seen.push(a.join(' ')); });
  console.log('נתפס');
  assert.deepEqual(seen, ['נתפס']);
});
