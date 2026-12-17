'use strict';
/**
 * 🎙️ שיחה בזמן אמת (OpenAI Realtime): ההגדרות לשיחה (‎VoiceHost.realtimeSession‎), הכלי ‎ask_bot‎ (‎WaCall.botTurn‎ — הטקסט
 * של הבוט, נקי, בלי שכבת ה-AI של הדיבור) ו-‎set_voice‎. ‎"אפיון — שיחה קולית עם הבוט.md"‎.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user: rawUser, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');
const Call = require('../../../server/whatsapp/wa-call');
const VoiceHost = require('../../../server/whatsapp/voice-host');
const { Gmail, Mailer } = require('../../../server/integrations');
const { chatSkill } = require('../../../server/whatsapp/wa-base');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});
D.setSetting('voice_call_users', '*');
const user = (o = {}) => rawUser({ full_name: 'דני כהן', role: 'employee', ...o });

test('realtimeSession — הנחיות מהסקיל, קול וקצב של העובד, זיהוי סוף משפט לפי ההשהיה, והכלים', () => {
  const s = VoiceHost.realtimeSession({ voice: { speed: 1.6, gender: 'female', pause: 2.2, address: 'female' } });
  assert.match(s.instructions, /ask_bot/);
  assert.match(s.instructions, /לשון נקבה/);
  assert.equal(s.audio.output.voice, 'marin');
  assert.equal(s.audio.output.speed, 1.5, 'OpenAI — עד 1.5');
  assert.equal(s.audio.input.turn_detection.type, 'semantic_vad');
  assert.equal(s.audio.input.turn_detection.eagerness, 'low');
  assert.equal(s.audio.input.transcription.language, 'he');
  assert.deepEqual(s.tools.map((x) => x.name), ['ask_bot', 'set_voice', 'end_call']);
  assert.doesNotMatch(s.instructions, /## עכשיו[\s\S]*## שיחה קודמת/, 'בלי שיחה קודמת — בלי הסעיף');
});

test('eagerness — שנייה כברירת מחדל: high (בלי רווחים ארוכים); ארוך — medium / low', () => {
  assert.equal(VoiceHost.eagerness(1), 'high');
  assert.equal(VoiceHost.eagerness(1.2), 'high');
  assert.equal(VoiceHost.eagerness(0.6), 'high');
  assert.equal(VoiceHost.eagerness(1.6), 'medium');
  assert.equal(VoiceHost.eagerness(3), 'low');
  assert.equal(VoiceHost.realtimeSession().audio.output.voice, 'cedar', 'ברירת מחדל — קול גבר');
});

test('realtimeSession — שיחה קודמת (תוך שעתיים) נכנסת להנחיות כהקשר', () => {
  const s = VoiceHost.realtimeSession({ recent: [{ who: 'note', text: '— שיחה קודמת —' }, { who: 'user', text: 'תשלח מייל לדני' }, { who: 'bot', text: 'נשלח' }] });
  assert.match(s.instructions, /## עכשיו[\s\S]*## שיחה קודמת/);
  assert.match(s.instructions, /תשלח מייל לדני/);
});

test('botTurn — מה שהבוט כתב, נקי (בלי "מה עוד?", בלי AI לדיבור), ולא נשלח בוואטסאפ', async (t) => {
  const wa = Fakes.whatsapp(t);
  user({ phone: '972504200001' });
  const { call } = Call.open('0504200001');
  const lines = await Call.botTurn(call, 'המשימות שלי');
  assert.deepEqual(lines, [{ text: 'אין לך משימות פתוחות.', kind: 'bot' }]);
  assert.deepEqual(wa.texts(), []);
  assert.ok(call.recent.some((x) => x.who === 'user' && x.text === 'המשימות שלי'), 'נזכר להמשך (שיחה שנותקה)');
  await Call.end(call);
});

test('botTurn — שאלה עם כפתורים: האפשרויות בנפרד (‎options‎ — השאלה של עכשיו)', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200002' });
  const { call } = Call.open('0504200002');
  const lines = await Call.botTurn(call, 'היי');
  assert.ok(lines.some((l) => l.options?.length >= 2), JSON.stringify(lines));
  assert.ok(lines.every((l) => !/אפשרויות:/.test(l.text)), 'האפשרויות — בנפרד, לא בטקסט');
  await Call.end(call);
});

test('botTurn — משפט ריק / שיחה שהסתיימה: כלום', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200003' });
  const { call } = Call.open('0504200003');
  assert.deepEqual(await Call.botTurn(call, '   '), []);
  await Call.end(call);
  assert.deepEqual(await Call.botTurn(call, 'המשימות שלי'), []);
});

test('setVoice — מהר יותר ונקבה, נשמר לשיחה הבאה', async (t) => {
  Fakes.whatsapp(t);
  const u = user({ phone: '972504200004' });
  const { call } = Call.open('0504200004');
  const v = Call.setVoice(call, { speed: 'faster', gender: 'female', pause: 'longer', address: '' });
  assert.equal(v.speed, 1.3);
  assert.equal(v.gender, 'female');
  assert.equal(v.pause, 1.6);
  assert.deepEqual(D.userPrefs(u.id).callVoice, v);
  await Call.end(call);
  const again = Call.open('0504200004');
  assert.equal(again.call.voice.gender, 'female');
  assert.equal(Call.realtimeSession(again.call).audio.output.voice, 'marin');
  await Call.end(again.call);
});

test('mayEnd — ניתוק רק כשהעובד נפרד במילים (באג: "הוא ניתק ככה באמצע")', () => {
  for (const s of ['זהו, תודה', 'ביי', 'סיימתי', 'תודה רבה, יום טוב', 'אפשר לנתק', 'זה הכל']) assert.equal(Call.mayEnd(s), true, s);
  for (const s of ['', 'קולר מים 20 ליטר', 'אולי רצים לידה', 'כן', 'Culer es ein liter', 'זהות הספק']) assert.equal(Call.mayEnd(s), false, s);
});

test('botTurn — 🎧 התמלול המדויק קודם לניסוח של המודל (באג: "אמרתי את זה בצורה מאוד ברורה")', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200005' });
  const { call } = Call.open('0504200005');
  const lines = await Call.botTurn(call, 'משהו שהמודל שמע לא נכון', 'המשימות שלי');   // מילים שהעובד לא אמר — לא איחוד
  assert.deepEqual(lines, [{ text: 'אין לך משימות פתוחות.', kind: 'bot' }]);
  assert.ok(call.recent.some((x) => x.who === 'user' && x.text === 'המשימות שלי'));
  await Call.end(call);
});

test('end — הסיבה לניתוק נכתבת ביומן', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200006' });
  const { call } = Call.open('0504200006');
  await Call.end(call, { reason: 'החיבור ל-OpenAI נפל ולא חזר' });
  assert.ok(Bot.readLog({}).some((x) => x.action === 'voice_call' && /החיבור ל-OpenAI נפל/.test(x.result ?? '')));
});

test('realtimeSession — קול אישה: על עצמה בלשון נקבה; קול גבר — בלשון זכר', () => {
  assert.match(VoiceHost.realtimeSession({ voice: { gender: 'female' } }).instructions, /הקול שלך: קול אישה — על עצמך בלשון נקבה/);
  assert.match(VoiceHost.realtimeSession({ voice: { gender: 'male' } }).instructions, /הקול שלך: קול גבר/);
});

test('botTurn — ✅ ← ‎kind: done‎ (רק אז "נשלח"); הצעה "לשלוח לרכש?" — ‎bot‎, לא בוצע (באג: "אמר ששלח לפני ששלח")', async (t) => {
  Fakes.whatsapp(t);
  const Base = require('../../../server/whatsapp/wa-base');
  user({ phone: '972504200007' });
  const { call } = Call.open('0504200007');
  t.mock.method(Bot, 'handleDirect', async (msg) => {
    await Base.sendText(msg.chatId, 'לקולר מים אין מק"ט. לשלוח לרכש לבנות מק"ט?');
    await Base.sendText(msg.chatId, '✅ הדרישה נשלחה לרכש');
  });
  const lines = await Call.botTurn(call, 'כן');
  assert.deepEqual(lines.map((l) => l.kind), ['bot', 'done'], JSON.stringify(lines));
  assert.match(lines[1].text, /הדרישה נשלחה לרכש/);
  assert.deepEqual(call.done, ['הדרישה נשלחה לרכש']);
  await Call.end(call);
});

test('ההנחיות — העיקרון "הקול, לא המחבר": אומרים את מה שהבוט ענה, "נשלח" רק מ-done, בגוף ראשון, לא מנתקים מעצמך', () => {
  const s = VoiceHost.realtimeSession().instructions;
  assert.match(s, /אתה הקול, לא המחבר/);
  assert.match(s, /רק מה שב-`done`/);
  assert.match(s, /לא "הבוט לא מצא"/);
  assert.match(s, /לעולם\s+לא מנתקים מעצמך/);
});

test('botTurn — טיוטא שמזכירה בחירה עתידית: ‎options‎ הם הכפתורים של עכשיו בלבד (באג: "הולך לי ישר לרק המזוהים")', async (t) => {
  Fakes.whatsapp(t);
  const Base = require('../../../server/whatsapp/wa-base');
  user({ phone: '972504200008' });
  const { call } = Call.open('0504200008');
  t.mock.method(Bot, 'handleDirect', async (msg) => {
    await Base.sendButtons(msg.chatId, '🛒 *דרישת רכש — 1 פריט*\n1. פטיש — 5\n🆕 פריט אחד לא נמצא בקטלוג. ב*סיום* תבחרו: רק המזוהים, או לחכות.', ['סיום 🏁', 'פרויקט אחר', 'ביטול 🗑️']);
  });
  const lines = await Call.botTurn(call, 'דרישת רכש למבואות חיפה חמישה פטישים');
  assert.equal(lines.length, 1, JSON.stringify(lines));
  assert.deepEqual(lines[0].options, ['סיום', 'פרויקט אחר', 'ביטול']);
  assert.match(lines[0].text, /פטיש/);
  await Call.end(call);
});

test('realtimeSession — התמלול בלי רמז מילים (בשקט הרמז "נשמע" ונשלח לבוט)', () => {
  assert.equal(VoiceHost.realtimeSession().audio.input.transcription.prompt, undefined);
});

test('pickSaid — המודל איחד את מה שנאמר קודם: הניסוח שלו; רק שמע אחרת: התמלול (באג: "למה הוא חזר איתי להתחלה?")', () => {
  const earlier = ['מבואות חיפה, אני צריך שם חמש פטישים'];
  assert.equal(Call.pickSaid('דרישת רכש למבואות חיפה, חמישה פטישים', 'כן, תשקפי לי קודם כל מה את פותחת', earlier), 'דרישת רכש למבואות חיפה, חמישה פטישים');
  assert.equal(Call.pickSaid('משהו שהמודל שמע לא נכון', 'המשימות שלי', earlier), 'המשימות שלי', 'מילים שלא נאמרו — לא איחוד: התמלול');
  assert.equal(Call.pickSaid('קולר מאיים עשרים ליטר', 'קולר מים 20 ליטר'), 'קולר מים 20 ליטר');
  assert.equal(Call.pickSaid('כן', 'כן'), 'כן');
  assert.equal(Call.pickSaid('', 'רק המזוהים'), 'רק המזוהים');
  assert.equal(Call.pickSaid('המשימות שלי', ''), 'המשימות שלי');
});

test('botTurn — המודל איחד את הבקשה מקודם: לבוט עובר הניסוח המאוחד, לא רק "כן, תשקפי"', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504200009' });
  const { call } = Call.open('0504200009');
  const got = [];
  t.mock.method(Bot, 'handleDirect', async (msg) => { got.push(msg.text); });
  Call.heard(call, 'user', 'מבואות חיפה, אני צריך שם חמש פטישים');
  Call.heard(call, 'user', 'כן, תשקפי לי קודם כל מה את פותחת');
  await Call.botTurn(call, 'דרישת רכש למבואות חיפה, חמישה פטישים', 'כן, תשקפי לי קודם כל מה את פותחת');
  assert.deepEqual(got, ['דרישת רכש למבואות חיפה, חמישה פטישים']);
  await Call.end(call);
});

test('כללי השיחה המשותפים נטענים בבוט, בקול ובזמן אמת מאותו סקיל', () => {
  for (const mode of ['text', 'call', 'realtime']) {
    assert.match(chatSkill(mode), /אישור לפעולה שדורשת אישור מגיע מהעובד בלבד/);
  }
  const live = VoiceHost.realtimeSession({ parallel: true });
  assert.match(live.instructions, /מק״ט נבדק בקטלוג/);
  assert.ok(live.tools.some((tool) => tool.name === 'start_work'));
  assert.ok(!VoiceHost.realtimeSession().tools.some((tool) => tool.name === 'start_work'));
});

test('בקשה קולית לחזור לדרישת רכש מועברת כפקודת המשך', () => {
  assert.equal(Call.pickSaid('דרישת רכש', 'טוב, עכשיו בוא נחזור לדרישת רכש שהתחלנו'), 'טוב, עכשיו בוא נחזור לדרישת רכש שהתחלנו');
  assert.equal(Call.pickSaid('דרישת רכש', 'נחזור לדרישת רכש ונוסיף עשרה פטישים'), 'נחזור לדרישת רכש ונוסיף עשרה פטישים');
});

test('מייל קולי מעביר את הצרופה של השולחת מאתמול רק אחרי אישור', async (t) => {
  const u = user({ phone: '972504200061', role: 'admin' });
  const settings = D.getSetting('wa_actions', {});
  const on = { enabled: true, audience: 'all' };
  D.setSetting('wa_actions', { ...settings, send_email: on, mail_ask: on });
  const hooks = Bot._internal.hooks;
  const previousMail = hooks.mail;
  hooks.mail = { searchContacts: () => [{ name: 'אלכס אופמן', email: 'alex@example.test', type: 'user' }] };
  const { call } = Call.open(u.phone);
  t.after(async () => {
    hooks.mail = previousMail;
    D.setSetting('wa_actions', settings);
    await Call.end(call);
  });
  const who = { userId: u.id, box: 0 };
  t.mock.method(Gmail, 'canSend', () => true);
  t.mock.method(Gmail, 'boxesOf', () => [who]);
  t.mock.method(Gmail, 'search', async () => ['yesterday', 'today', 'other']);
  t.mock.method(Gmail, 'messageFull', async (box, id) => ({
    internalDate: String(Date.now() - (id === 'today' ? 0 : 86400000)),
    payload: {
      headers: [{ name: 'From', value: id === 'other' ? 'אורית <orit@example.test>' : 'לינור <linor@example.test>' }],
      parts: [{ filename: `${id}.xlsx`, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', body: { attachmentId: id, size: 300 } }]
    }
  }));
  t.mock.method(Gmail, 'attachment', async (box, id, part) => {
    assert.equal(id, 'yesterday');
    assert.equal(part, 'yesterday');
    return Buffer.from('spreadsheet');
  });
  t.mock.method(Gmail, 'connectionOf', () => ({ email: 'me@example.test' }));
  t.mock.method(Gmail, 'signed', async (who, body) => body);
  const sent = [];
  t.mock.method(Mailer, 'buildMessage', (m) => { sent.push(m); return { raw: 'message' }; });
  t.mock.method(Gmail, 'send', async () => ({}));
  const work = { kind: 'mail', recipient: 'אלכס אופמן', attachment: { recipient: 'אלכס אופמן', sender: 'לינור', day: 'yesterday' }, chatId: call.chatId };
  const ready = await Call.workTurn(call, work, 'שלח לאלכס במייל את הקובץ שקיבלתי אתמול מלינור');
  assert.match(ready.text, /אלכס אופמן.*yesterday\.xlsx/);
  assert.equal(sent.length, 0);
  const result = await Call.workTurn(call, work, 'כן');
  assert.match(result.text, /נשלח לאלכס אופמן/);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'alex@example.test');
  assert.equal(sent[0].attachments[0].fileName, 'yesterday.xlsx');
  assert.equal(Bot._internal.chatOf(u.id).draft, null);
});
