'use strict';
/**
 * 🔎 סקירה 17.12.26: "האם שולם ליזרוביץ?", "האם התשלום להרים רועי על קיסריה בוצע" — ההודעה הראשונה של היום, והתשובה הייתה
 * סיכום "היום" (או התפריט) במקום בדיקה בפריוריטי. שאלה על תשלום — תמיד לפריוריטי (שער פריוריטי), גם כהודעה ראשונה ביום.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');
const MyDocs = require('../../../server/priority/my-docs');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });

let seq = 0;
const say = (phone, text) => Bot._internal.handleDirect({ phone, chatId: `${phone}@c.us`, text, id: `pq${++seq}` });

for (const [i, q] of ['האם שולם ליזרוביץ?', 'האם התשלום להרים רועי על קיסריה בוצע', 'האם התשלום האחרון שהכנסתי ליאללה דיגיטל שולמה?'].entries()) {
  test(`"${q}" כהודעה ראשונה ביום — לפריוריטי, לא סיכום "היום"`, async (t) => {
    Fakes.whatsapp(t);
    Fakes.priority(t, { priorityUsers: async () => [] });
    Fakes.claude(t, () => ({ intent: 'today', reply: '', ready: false }));
    MyDocs._reset();
    const u = user({ full_name: `עובדת כספים ${i}`, phone: `97250781110${i}`, role: 'admin' });
    await say(u.phone, q);
    const row = D.get("SELECT * FROM wa_log WHERE user_id = ? AND channel = 'private' ORDER BY id DESC LIMIT 1", u.id);
    assert.equal(row.action, 'doc_status', `${q} → ${row.action}: ${row.result}`);
  });
}

test('"הכוונה למבואות?" אחרי תשובה על הזמנה — אותה שאלה על הפרויקט שתוקן, לא התפריט', async (t) => {
  Fakes.whatsapp(t);
  Fakes.priority(t, { priorityUsers: async () => [] });
  Fakes.claude(t, () => ({ intent: 'menu', reply: '', ready: false }));
  MyDocs._reset();
  const u = user({ full_name: 'מנהל פרויקט', phone: '972507811109', role: 'admin' });
  await say(u.phone, 'האם ההזמנה שהוצאתי לחיפה ביצאה?');
  await say(u.phone, 'הכוונה למבואות?');
  const row = D.get("SELECT * FROM wa_log WHERE user_id = ? AND channel = 'private' ORDER BY id DESC LIMIT 1", u.id);
  assert.equal(row.action, 'doc_status', `${row.action}: ${row.result}`);
  assert.match(row.result, /המשך: "האם יש הזמנה במבואות"/);
});
