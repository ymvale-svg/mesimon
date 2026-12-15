'use strict';
/**
 * 📎 "תקרא את הקובץ ותסכם לי" — הקובץ המצורף נקרא (סקירה 8.12.26): עובד ביקש בבוט מייל עם "תקציב אדריכלות",
 * ו"תיכנס למייל הזה, שם יש קובץ". הבוט מצא את המייל ואת הקובץ (xlsx), אבל ענה "תוכן הקובץ לא הגיע אליי":
 * שלב התכנון (מודל מהיר) החליט ‎needs_documents: false‎, ולכן הקבצים לא נקראו בכלל.
 * עכשיו בקשה מפורשת לקרוא / לסכם קובץ קוראת את הקבצים — בלי קשר להחלטת התכנון.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, uniqueEmail } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Gmail = require('../../../server/integrations/gmail');
const Xlsx = require('../../../server/core/xlsx-write');
const MailAsk = require('../../../server/mail/mail-ask');

boot();

/** מייל RFC 822 עם קובץ אקסל מצורף */
function rawMail(xlsx) {
  const b = 'BOUNDARY42';
  return Buffer.from([
    'From: Shani <shani@corp.test>',
    'To: Eddie <eddie@corp.test>',
    'Subject: =?UTF-8?B?' + Buffer.from('תקציב אדריכלות').toString('base64') + '?=',
    'Date: Tue, 01 Dec 2026 09:00:00 +0200',
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${b}"`,
    '',
    `--${b}`,
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from('מצ"ב תקציב אדריכלות לפי שלבי החוזה').toString('base64'),
    `--${b}`,
    'Content-Type: application/vnd.openxmlformats-officedocument.spreadsheetml.sheet; name="budget.xlsx"',
    'Content-Disposition: attachment; filename="budget.xlsx"',
    'Content-Transfer-Encoding: base64',
    '',
    xlsx.toString('base64'),
    `--${b}--`,
    ''
  ].join('\r\n'));
}

function setup(t) {
  const u = user({ role: 'employee', full_name: 'אדי מייל', email: uniqueEmail('eddie-ask', 'corp.test') });
  const xlsx = Xlsx.build([['שלב', 'אחוז'], ['תכנון מוקדם', '15'], ['היתר בנייה', '25']], { sheetName: 'תקציב' });
  t.mock.method(Gmail, 'boxesOf', () => [u.id]);
  t.mock.method(Gmail, 'labels', async () => []);
  t.mock.method(Gmail, 'search', async () => ['m1']);
  t.mock.method(Gmail, 'raw', async () => ({ id: 'm1', threadId: 't1', labels: [], internalDate: new Date('2026-12-01T07:00:00Z'), raw: rawMail(xlsx) }));
  return u;
}

function fakeAi(t) {
  const answers = [];
  Fakes.claude(t, (opts) => {
    if (opts.schema?.properties?.needs_documents) return { gmail_queries: ['תקציב אדריכלות'], memory_query: 'תקציב אדריכלות', needs_documents: false };
    answers.push(opts.content);
    return { found: true, answer: 'סיכום', sources: [] };
  });
  return answers;
}

const sheetSeen = (content) => content.some((b) => b.type === 'text' && /מסמך מצורף: budget\.xlsx/.test(b.text) && /היתר בנייה/.test(b.text));

test('באג: "תיכנס למייל … שם יש קובץ, תקרא ותסכם" — קובץ האקסל המצורף נקרא, גם כשהתכנון אמר שלא צריך מסמכים', async (t) => {
  const u = setup(t);
  const answers = fakeAi(t);
  await MailAsk.ask(u, 'יש מייל משני בשם תקציב אדריכלות, תיכנס למייל הזה, שם יש קובץ. תקרא אותו ותסכם לי');
  assert.equal(answers.length, 1);
  assert.ok(sheetSeen(answers[0]), 'תוכן הגיליון נשלח לתשובה');
});

test('שאלה שלא מבקשת קובץ — בלי קבצים (כמו קודם, לפי התכנון)', async (t) => {
  const u = setup(t);
  const answers = fakeAi(t);
  await MailAsk.ask(u, 'מתי שני שלחה לי את המייל על האדריכלות?');
  assert.equal(answers.length, 1);
  assert.ok(!sheetSeen(answers[0]));
});

test('wantsDocuments — בקשות מפורשות לקובץ; לא שאלה כללית', () => {
  const w = MailAsk._internal.wantsDocuments;
  for (const q of ['תקרא את הקובץ ותסכם לי אותו', 'תסכם לי את האקסל ששני שלחה', 'מה כתוב בקובץ המצורף?', 'תפתח את ה-PDF של ההצעה', 'מה יש בחוזה שצורף']) assert.equal(w(q), true, q);
  for (const q of ['מתי שני שלחה לי את המייל?', 'מי הספק של הבטון?', 'תענה לגולן']) assert.equal(w(q), false, q);
});
