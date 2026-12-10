'use strict';
/**
 * 🧩 קריאה לכלי שדלפה כטקסט (סקירה לילית 9.12.26): עובד ביקש מ"העוזר" לנסח סעיף לחוזה, והתשובה שקיבל בוואטסאפ הייתה
 * '<invoke name="search_my_memory"> <parameter name="query">…</parameter> </invoke>' — המודל כתב את הקריאה לכלי כמלל,
 * בסבב שבו כבר לא היו לו כלים (הסבב האחרון), ו-‎withTools‎ החזיר את זה כתשובה.
 * עכשיו: מלל כזה לא חוזר לעולם. מה שנשאר אחרי שמוציאים אותו — התשובה; לא נשאר כלום — סבב נוסף בלי כלים, עם בקשה לענות במלל.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
require('../../../server/core').Db.bootstrap();
const Claude = require('../../../server/integrations/claude');

function withKey(t) {
  const prev = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_API_KEY = 'sk-ant-test';
  t.after(() => { if (prev === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = prev; });
}

const LEAK = '<invoke name="search_my_memory">\n<parameter name="query">סעיף התארגנות חוזה תשלום</parameter>\n</invoke>';
const reply = (content, stop = 'end_turn') => new Response(JSON.stringify({ model: 'claude-opus-5-5', content, stop_reason: stop, usage: { input_tokens: 10, output_tokens: 5 } }), { status: 200 });
const tools = [{ name: 'search_my_memory', description: 'm', input_schema: { type: 'object', properties: {} } }];

test('באג: הסבב האחרון (בלי כלים) — המודל כותב קריאה לכלי כמלל; זה לא חוזר כתשובה, וסבב נוסף מביא את הנוסח', async (t) => {
  withKey(t);
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body);
    bodies.push(body);
    if (bodies.length === 1) return reply([{ type: 'tool_use', id: 't1', name: 'search_my_memory', input: { query: 'x' } }], 'tool_use');
    if (bodies.length === 2) return reply([{ type: 'text', text: LEAK }]);
    return reply([{ type: 'text', text: 'הנוסח: סך ההתארגנות ישולם בשני תשלומים שווים.' }]);
  });
  const r = await Claude.withTools({ feature: 'agents.ask', system: 's', content: [{ type: 'text', text: 'תנסח סעיף' }], tools, onTool: async () => 'אין', maxTurns: 1 });
  assert.doesNotMatch(r.text, /<invoke|<parameter/);
  assert.match(r.text, /הנוסח: סך ההתארגנות/);
  assert.equal(bodies.length, 3, 'סבב נוסף אחד');
  assert.equal(bodies[2].tools, undefined, 'הסבב הנוסף — בלי כלים');
});

test('בסבב האחרון — המודל יודע שאין יותר כלים (שורה בהודעה עם התוצאות)', async (t) => {
  withKey(t);
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    bodies.push(JSON.parse(init.body));
    return bodies.length === 1
      ? reply([{ type: 'tool_use', id: 't1', name: 'search_my_memory', input: {} }], 'tool_use')
      : reply([{ type: 'text', text: 'תשובה' }]);
  });
  await Claude.withTools({ feature: 'agents.ask', system: 's', content: [{ type: 'text', text: 'q' }], tools, onTool: async () => 'ok', maxTurns: 1 });
  const lastUser = bodies[1].messages.at(-1);
  assert.ok(lastUser.content.some((b) => b.type === 'text' && /בלי כלים|אין עוד כלים/.test(b.text)), JSON.stringify(lastUser.content));
});

test('מלל לפני הקריאה הדולפת — נשאר; הקריאה עצמה יורדת, בלי סבב נוסף', async (t) => {
  withKey(t);
  let n = 0;
  t.mock.method(globalThis, 'fetch', async () => { n++; return reply([{ type: 'text', text: `הנה הנוסח המוצע לסעיף.\n${LEAK}` }]); });
  const r = await Claude.withTools({ feature: 'agents.ask', system: 's', content: [{ type: 'text', text: 'q' }], tools, onTool: async () => 'ok' });
  assert.equal(r.text, 'הנה הנוסח המוצע לסעיף.');
  assert.equal(n, 1);
});

test('דולף גם בסבב הנוסף — שגיאה (העובד מקבל הודעת תקלה רגילה), לא המלל הדולף', async (t) => {
  withKey(t);
  t.mock.method(globalThis, 'fetch', async () => reply([{ type: 'text', text: LEAK }]));
  await assert.rejects(Claude.withTools({ feature: 'agents.ask', system: 's', content: [{ type: 'text', text: 'q' }], tools, onTool: async () => 'ok' }), /לא החזיר תשובה/);
});

test('תשובה רגילה — בלי שינוי', async (t) => {
  withKey(t);
  t.mock.method(globalThis, 'fetch', async () => reply([{ type: 'text', text: 'שער הדולר: 3.7 (מקור: בנק ישראל)' }]));
  const r = await Claude.withTools({ feature: 'agents.ask', system: 's', content: [{ type: 'text', text: 'q' }], tools, onTool: async () => 'ok' });
  assert.equal(r.text, 'שער הדולר: 3.7 (מקור: בנק ישראל)');
});
