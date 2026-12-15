'use strict';
/**
 * 🗣 הסקירה הלילית רואה את בן השיח בזרימות: סימן לכל הודעה (‎flow‎), סיכום לכל זרימה (‎flows.byFlow‎),
 * הכינויים שנלמדו (‎flows.aliases‎), ותיקון מסוג ‎alias‎ שמוחק כינוי שגוי רק כשמנהל מסמן "טופל".
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Review = require('../../../server/whatsapp/bot-review');

boot();
const logRow = (userId, action, result, ago = 60000) => D.run(
  "INSERT INTO wa_log (at, channel, chat_id, chat_name, user_id, who, text, action, result, status, task_id, reply, forwarded) VALUES (?, 'private', '', '', ?, 'x', 'טקסט', ?, ?, 'ok', NULL, '', 0)",
  new Date(Date.now() - ago).toISOString(), userId, action, result
);

test('flowSignal — בן שיח, כינוי, נתקע, יציאה; רק בזרימות', () => {
  assert.deepEqual(Review.flowSignal('purchase_demand', 'בן שיח: תשובה'), { kind: 'converse', what: 'תשובה' });
  assert.deepEqual(Review.flowSignal('goods_receipt', 'בן שיח: כינוי — הצעה'), { kind: 'alias', what: 'הצעה' });
  assert.deepEqual(Review.flowSignal('purchase_demand', 'לא הבין 3 פעמים (שלב code) — הצעה לצאת'), { kind: 'stuck', step: 'code' });
  assert.deepEqual(Review.flowSignal('goods_receipt', 'יציאה: שלב אחורה'), { kind: 'escape_back' });
  assert.equal(Review.flowSignal('purchase_demand', 'שלב code'), null);
  assert.equal(Review.flowSignal('create_task', 'בן שיח: תשובה'), null);
});

test('exportSince — סימן בהודעה, סיכום לכל זרימה וכינויים מוסווים', () => {
  const u = user({ role: 'employee' });
  D.setSetting('flow_aliases', { a160226: { project: { 'נהריה': { id: 'P-17', n: 2, at: Date.now() } }, supplier: { 'שלום 050-1234567': { id: 'S1', n: 1, at: Date.now() - 1000 } } } });
  logRow(u.id, 'purchase_demand', 'בן שיח: תשובה', 50000);
  logRow(u.id, 'purchase_demand', 'בן שיח: כינוי — הצעה', 40000);
  logRow(u.id, 'purchase_demand', 'לא הבין 3 פעמים (שלב code) — הצעה לצאת', 30000);
  logRow(u.id, 'purchase_demand', 'יציאה: שלב אחורה', 20000);
  logRow(u.id, 'goods_receipt', 'שלב supplier', 10000);
  const out = Review.exportSince(new Date(Date.now() - 3600000).toISOString());
  const pd = out.flows.byFlow.purchase_demand;
  assert.ok(pd.turns >= 4);
  assert.ok(pd.converse >= 1 && pd.alias >= 1 && pd.stuck >= 1 && pd.escapeBack >= 1);
  assert.ok(pd.stuckSteps.code >= 1);
  assert.ok(pd.actions['תשובה'] >= 1);
  assert.ok(out.flows.byFlow.goods_receipt.turns >= 1);
  const conv = out.conversations.find((c) => c.userId === u.id);
  assert.deepEqual(conv.turns[2].flow, { kind: 'stuck', step: 'code' });
  assert.equal(conv.turns[4].flow, undefined);
  assert.deepEqual(out.flows.aliases.map((a) => a.text), ['נהריה', 'שלום [טלפון]']);
  assert.equal(out.flows.aliases[0].field, 'project');
  assert.match(out.flows.note, /flow-converse\.md/);
});

test('תיקון מסוג alias — הכינוי נמחק רק כש"טופל"', async () => {
  D.setSetting('flow_aliases', { a160226: { project: { 'נהריה': { id: 'P-17', n: 1, at: Date.now() }, 'עכו': { id: 'P-2', n: 1, at: Date.now() } } } });
  const r = await Review.sendReport({ subject: 'סקירה', summary: 'כינוי שגוי.', conversations: 1, succeeded: 0,
    fixes: [{ title: 'כינוי שגוי: נהריה', kind: 'alias', alias: { company: 'a160226', field: 'project', text: 'נהריה' } },
      { title: 'כינוי שגוי: עכו', kind: 'alias', alias: { company: 'a160226', field: 'project', text: 'עכו' } }] });
  const id = r.id ?? D.get('SELECT MAX(id) AS id FROM bot_reviews').id;
  assert.ok(Review.feedback().some((f) => f.reviewId === id && f.alias?.text === 'נהריה'));
  assert.ok(D.getSetting('flow_aliases').a160226.project['נהריה'], 'לפני החלטה — לא נמחק');
  Review.setFixStatus(id, 2, { status: 'dismissed', note: 'נכון דווקא' }, { name: 'מנהל' });
  Review.setFixStatus(id, 1, { status: 'done' }, { name: 'מנהל' });
  const left = D.getSetting('flow_aliases').a160226.project;
  assert.equal(left['נהריה'], undefined);
  assert.ok(left['עכו']);
});
