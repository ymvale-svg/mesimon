'use strict';
/** 🎙️ שיחת וואטסאפ בזמן אמת — השמע של וואטסאפ ↔ המודל, והכלים (באג 17.12.26: "אין זרימת דיבור"). בלי רשת — הכל מזויף. */
require('../../setup');
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const Realtime = require('../../../server/integrations/realtime');
const Claude = require('../../../server/integrations/claude');
const WaCall = require('../../../server/whatsapp/wa-call');
const Rt = require('../../../server/whatsapp/voice-line-rt');

boot();

/** מודל מזויף: מה שנשלח אליו (‎sent‎), ו-‎emit(ev)‎ — אירוע ממנו */
function fakeModel(t, { enabled = true } = {}) {
  const env = { sent: [], played: [], stops: 0, ended: [], sessions: 0 };
  t.mock.method(Realtime, 'isEnabled', () => enabled);
  t.mock.method(Realtime, 'clientSecret', async () => { env.sessions++; return { secret: 'ek', model: 'm' }; });
  t.mock.method(Realtime, 'connect', async (s, h) => {
    env.h = h;
    return { send: (o) => env.sent.push(o), close: () => { env.closed = (env.closed ?? 0) + 1; } };
  });
  t.mock.method(WaCall, 'realtimeSession', () => ({ instructions: 'x' }));
  t.mock.method(WaCall, 'heard', () => {});
  t.mock.method(Claude, 'forUser', (id, fn) => fn());
  D.setSetting('voice_call_realtime', true);
  const c = {
    call: { user: { id: 1 }, voice: { gender: 'female' }, speak: null },
    audio: { play: async (pcm) => { env.played.push(pcm.length); }, flush: () => { env.flushed = (env.flushed ?? 0) + 1; }, stop: () => { env.stops++; }, playing: () => false },
    ended: false
  };
  env.emit = (ev) => env.h.onEvent(ev);
  env.wait = () => new Promise((r) => setTimeout(r, 30));
  return { c, env };
}
const ofType = (env, type) => env.sent.filter((o) => o.type === type);

test('כבוי / בלי מפתח — false (הקו ממשיך בדרך הישנה)', async (t) => {
  const { c } = fakeModel(t, { enabled: false });
  assert.equal(await Rt.start(c, 'שלום'), false);
  assert.equal(c.rt, undefined);
});

test('פתיחה נאמרת; שמע מהעובד נשלח כל 100ms ב-24kHz; שמע מהמודל מושמע ב-48kHz', async (t) => {
  const { c, env } = fakeModel(t);
  assert.equal(await Rt.start(c, 'שלום, במה אפשר לעזור?'), true);
  assert.match(ofType(env, 'response.create')[0].response.instructions, /שלום, במה אפשר לעזור\?/);
  const frame = Buffer.alloc(960 * 2);
  for (let i = 0; i < 4; i++) Rt.feed(c, frame);
  assert.equal(ofType(env, 'input_audio_buffer.append').length, 0);
  Rt.feed(c, frame);
  const app = ofType(env, 'input_audio_buffer.append');
  assert.equal(app.length, 1);
  assert.equal(Buffer.from(app[0].audio, 'base64').length, 4800);
  env.emit({ type: 'response.created' });
  env.emit({ type: 'response.output_audio.delta', delta: Buffer.alloc(480).toString('base64') });
  await env.wait();
  // 240 דגימות ← 239 זוגות עכשיו; האחרונה מחכה לחתיכה הבאה (בלי "מדרגה" בין חתיכות), ונשלחת בסוף התשובה
  assert.deepEqual(env.played, [956]);
  env.emit({ type: 'response.output_audio.done' });
  await env.wait();
  assert.deepEqual(env.played, [956, 4]);
  assert.equal(env.flushed, 1);
});

test('מדברים על הקול — שותק מיד', async (t) => {
  const { c, env } = fakeModel(t);
  await Rt.start(c, 'שלום');
  env.emit({ type: 'input_audio_buffer.speech_started' });
  await env.wait();
  assert.equal(env.stops, 1);
});

test('נקטע — מה שעוד מגיע מהתשובה שנקטעה לא מושמע (קטעי מילים); התשובה הבאה — כן', async (t) => {
  const { c, env } = fakeModel(t);
  await Rt.start(c, 'שלום');
  const pcm = Buffer.alloc(1920).toString('base64');
  env.emit({ type: 'response.created', response: { id: 'r1' } });
  env.emit({ type: 'response.output_audio.delta', response_id: 'r1', delta: pcm });
  await env.wait();
  const n = env.played.length;
  env.emit({ type: 'input_audio_buffer.speech_started' });
  env.emit({ type: 'response.output_audio.delta', response_id: 'r1', delta: pcm });
  env.emit({ type: 'response.done', response: { id: 'r1' } });
  await env.wait();
  assert.equal(env.played.length, n, 'מהתשובה שנקטעה — כלום');
  env.emit({ type: 'response.created', response: { id: 'r2' } });
  env.emit({ type: 'response.output_audio.delta', response_id: 'r2', delta: pcm });
  await env.wait();
  assert.equal(env.played.length, n + 1);
});

test('ask_bot — לבוט התמלול המדויק; התשובה חוזרת לכלי, והמודל ממשיך לדבר', async (t) => {
  const { c, env } = fakeModel(t);
  const asked = [];
  t.mock.method(WaCall, 'botTurn', async (call, text, heard) => { asked.push({ text, heard }); return [{ text: 'איזה פרויקט?', kind: 'prompt', options: ['מבואות חיפה'] }]; });
  await Rt.start(c, 'שלום');
  env.emit({ type: 'response.created' });
  env.emit({ type: 'response.done' });
  env.emit({ type: 'input_audio_buffer.speech_stopped' });
  env.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'דרישת רכש' });
  env.emit({ type: 'response.function_call_arguments.done', name: 'ask_bot', call_id: 'k1', arguments: JSON.stringify({ text: 'דרישת רקש' }) });
  await env.wait();
  assert.deepEqual(asked, [{ text: 'דרישת רקש', heard: 'דרישת רכש' }]);
  const out = ofType(env, 'conversation.item.create').find((o) => o.item.type === 'function_call_output');
  assert.equal(out.item.call_id, 'k1');
  const o = JSON.parse(out.item.output);
  assert.equal(o.say, 'איזה פרויקט?');
  assert.deepEqual(o.options, ['מבואות חיפה']);
  assert.match(o.note, /לא בוצע/);
  assert.equal(ofType(env, 'response.create').length, 2);
  // מה שהבוט אומר ברקע אחר כך — המודל אומר אותו
  c.call.speak('הקובץ נשלח אליך בוואטסאפ');
  assert.match(ofType(env, 'conversation.item.create').at(-1).item.content[0].text, /הקובץ נשלח/);
});

test('end_call — רק אחרי פרידה במילים, ומנתק כשהפרידה נאמרה', async (t) => {
  const { c, env } = fakeModel(t);
  await Rt.start(c, 'שלום', { onEnd: (r) => env.ended.push(r) });
  env.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'רגע, עוד משהו' });
  env.emit({ type: 'response.function_call_arguments.done', name: 'end_call', call_id: 'e1', arguments: '{}' });
  await env.wait();
  assert.equal(JSON.parse(ofType(env, 'conversation.item.create').at(-1).item.output).ok, false);
  env.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'זהו, תודה' });
  env.emit({ type: 'response.function_call_arguments.done', name: 'end_call', call_id: 'e2', arguments: '{}' });
  await env.wait();
  env.emit({ type: 'response.done' });
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(env.ended, ['העובד נפרד']);
});

test('החיבור למודל נפל — מתחבר מחדש וממשיך', async (t) => {
  const { c, env } = fakeModel(t);
  await Rt.start(c, 'שלום', { onEnd: (r) => env.ended.push(r) });
  env.h.onClose(1006);
  await env.wait();
  assert.equal(env.sessions, 2);
  assert.match(ofType(env, 'response.create').at(-1).response.instructions, /נפל לי החיבור/);
  assert.deepEqual(env.ended, []);
  Rt.stop(c);
});

test('תור תשובות — בזמן שתשובה רצה, בקשה חדשה מחכה ל-response.done (אחרת OpenAI דוחה והתשובה נעלמת)', async (t) => {
  const { c, env } = fakeModel(t);
  await Rt.start(c, 'שלום');
  env.emit({ type: 'response.created' });
  c.call.speak('הקובץ הגיע');
  assert.equal(ofType(env, 'response.create').length, 1, 'הפתיחה עוד רצה — ממתין');
  env.emit({ type: 'response.done' });
  await env.wait();
  assert.equal(ofType(env, 'response.create').length, 2);
  // ליתר ביטחון: OpenAI דחה — חוזר לתור ויוצא אחרי התשובה הבאה
  env.emit({ type: 'error', error: { code: 'conversation_already_has_active_response' } });
  env.emit({ type: 'response.done' });
  await env.wait();
  assert.equal(ofType(env, 'response.create').length, 3);
});

test('🤫 בוט שעובד לאט — "רגע, אני בודקת…" בקול האישה (תשובה מחוץ לשיחה); הבוט מהיר — בלי', async (t) => {
  const { c, env } = fakeModel(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let release;
  t.mock.method(WaCall, 'botTurn', () => new Promise((r) => { release = () => r([{ text: 'מצאתי', kind: 'reply' }]); }));
  await Rt.start(c, 'שלום');
  env.emit({ type: 'response.created' });
  env.emit({ type: 'response.done' });
  env.emit({ type: 'response.function_call_arguments.done', name: 'ask_bot', call_id: 'k9', arguments: JSON.stringify({ text: 'מה יש לי היום' }) });
  t.mock.timers.tick(1000);   // ההמתנה לתמלול
  for (let i = 0; i < 6; i++) await Promise.resolve();   // ועוד התור של הכלים
  const before = ofType(env, 'response.create').length;
  t.mock.timers.tick(Rt.FILLER_AT[0]);
  const filler = ofType(env, 'response.create').slice(before);
  assert.equal(filler.length, 1);
  assert.equal(filler[0].response.conversation, 'none');
  assert.match(filler[0].response.instructions, /רגע, אני בודקת/);
  // הבוט סיים בזמן שמשפט ההמתנה רץ — התשובה מחכה לו
  env.emit({ type: 'response.created' });
  release();
  for (let i = 0; i < 10; i++) await Promise.resolve();
  t.mock.timers.reset();
  await env.wait();
  assert.ok(ofType(env, 'conversation.item.create').some((o) => o.item.type === 'function_call_output' && o.item.call_id === 'k9'));
  const n = ofType(env, 'response.create').length;
  env.emit({ type: 'response.done' });
  await env.wait();
  assert.equal(ofType(env, 'response.create').length, n + 1, 'התשובה של הבוט — אחרי משפט ההמתנה');
});

test('upsampler — רציף בין חתיכות (בלי מדרגה), והשארית בסוף', () => {
  const up = Rt.upsampler();
  const s = (arr) => { const b = Buffer.alloc(arr.length * 2); arr.forEach((v, i) => b.writeInt16LE(v, i * 2)); return b; };
  const read = (b) => Array.from({ length: b.length / 2 }, (_, i) => b.readInt16LE(i * 2));
  const out = [...read(up.push(s([0, 100]))), ...read(up.push(s([200]))), ...read(up.flush())];
  assert.deepEqual(out, [0, 50, 100, 150, 200, 200]);
});

test('מייל והצעות מתחילים במקביל ומחזירים שאלות נפרדות; כן כללי אינו מאשר שתי טיוטות', async (t) => {
  const { c, env } = fakeModel(t);
  const started = [];
  const fulfill = new Map();
  t.mock.method(WaCall, 'workTurn', (call, work, text) => {
    started.push([work.id, text]);
    work.state = { history: [] };
    return new Promise((resolve) => fulfill.set(work.id, resolve));
  });
  await Rt.start(c, 'שלום');
  const invoke = (name, call_id, args) => env.emit({ type: 'response.function_call_arguments.done', name, call_id, arguments: JSON.stringify(args) });
  invoke('start_work', 'mail', { kind: 'mail', label: 'המייל לאלכס', text: 'שלח מייל לאלכס', recipient: 'אלכס' });
  invoke('start_work', 'quotes', { kind: 'quotes', label: 'ההצעות לפטישון', text: 'בדוק ארבע הצעות לפטישון' });
  await env.wait();
  assert.deepEqual(started, [['1', 'שלח מייל לאלכס'], ['2', 'בדוק ארבע הצעות לפטישון']]);
  const output = (id) => JSON.parse(ofType(env, 'conversation.item.create').find((x) => x.item.call_id === id).item.output);
  assert.equal(output('mail').status, 'accepted');
  assert.equal(output('quotes').status, 'accepted');
  fulfill.get('2')({ text: 'לפנות לספקים?', draft: { kind: 'rfq' } });
  fulfill.get('1')({ text: 'לשלוח לאלכס?', draft: { kind: 'email' } });
  await env.wait();
  env.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'כן' });
  invoke('continue_work', 'ambiguous', { id: '1' });
  await env.wait();
  assert.match(output('ambiguous').error, /כמה שאלות/);
  assert.equal(started.length, 2);
  env.emit({ type: 'conversation.item.input_audio_transcription.completed', transcript: 'כן, המייל לאלכס' });
  invoke('continue_work', 'approve-mail', { id: '1' });
  await env.wait();
  assert.deepEqual(started.at(-1), ['1', 'כן, המייל לאלכס']);
  fulfill.get('1')({ text: 'המייל נשלח' });
  await env.wait();
  assert.equal(c.work.jobs.get('2').result.draft.kind, 'rfq');
});

test('עבודה שמסתיימת אחרי הניתוק שולחת את התוצאה לוואטסאפ', async (t) => {
  const { c, env } = fakeModel(t);
  let resolve;
  t.mock.method(WaCall, 'workTurn', () => new Promise((r) => { resolve = r; }));
  const sent = [];
  t.mock.method(WaCall, 'workToChat', async (call, work, result) => { sent.push([work.label, result.text]); });
  await Rt.start(c, 'שלום');
  env.emit({ type: 'response.function_call_arguments.done', name: 'start_work', call_id: 'search', arguments: JSON.stringify({ kind: 'research', label: 'שמות לפטישון', text: 'חפש שמות מקצועיים לפטישון' }) });
  await env.wait();
  c.ended = true;
  Rt.stop(c);
  resolve({ text: 'פטישון SDS פלוס' });
  await env.wait();
  assert.deepEqual(sent, [['שמות לפטישון', 'פטישון SDS פלוס']]);
});
