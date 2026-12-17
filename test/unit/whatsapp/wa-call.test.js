'use strict';
/**
 * 📞 שיחה קולית (‎wa-call.js‎): כל משפט עובר בניתוב של הבוט, ומה שהיה נשלח לעובד — נאמר. וואטסאפ מזויף, בלי AI.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user: rawUser, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');
const Base = require('../../../server/whatsapp/wa-base');
const Call = require('../../../server/whatsapp/wa-call');
const { BTN } = require('../../../server/whatsapp/wa-ui');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});
D.setSetting('voice_call_users', '*');
const user = (o = {}) => rawUser({ full_name: 'דני כהן', role: 'employee', ...o });

test('מספר לא מוכר — הסבר לשיחה, בלי לפתוח אותה, ונרשם ביומן', (t) => {
  Fakes.whatsapp(t);
  const r = Call.open('0507777777');
  assert.equal(r.ok, false);
  assert.match(r.text, /לא רשום במשימון/);
  assert.ok(Bot.readLog({}).some((x) => x.action === 'voice_call' && x.status === 'denied'));
});

test('מי יכול להתקשר — ריק = מנהל המערכת הראשי בלבד; רשימת מיילים; *', (t) => {
  Fakes.whatsapp(t);
  const emp = user({ phone: '972504100020', email: 'emp@x.co' });
  const boss = user({ phone: '972504100021', role: 'superadmin', email: 'boss@x.co' });
  D.setSetting('voice_call_users', '');
  assert.equal(Call.allowed(emp), false);
  assert.equal(Call.allowed(boss), true);
  const r = Call.open('0504100020');
  assert.equal(r.ok, false);
  assert.match(r.text, /עוד בניסיון/);
  D.setSetting('voice_call_users', 'EMP@x.co, other@x.co');
  assert.equal(Call.allowed(emp), true);
  assert.equal(Call.allowed(boss), false);
  D.setSetting('voice_call_users', '*');
  assert.equal(Call.allowed(emp), true);
  // באג: "כל העובדים" נכתב במילים (כמו בהסבר) — ונחסמו כולם
  for (const words of ['כל העובדים', 'כולם', ' כל העובדים ']) {
    D.setSetting('voice_call_users', words);
    assert.equal(Call.allowed(emp), true, words);
    assert.equal(Call.allowed(boss), true, words);
  }
  D.setSetting('voice_call_users', '*');
});

test('פתיחה — ברכה בשם, והשיחה פעילה', (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504100001' });
  const r = Call.open('050-4100001');
  assert.equal(r.ok, true);
  assert.match(r.text, /^(?:בוקר טוב|צהריים טובים|ערב טוב), במה אפשר לעזור היום\?$/);
  assert.ok(Call.active().includes(r.call));
  return Call.end(r.call);
});

test('משפט — התשובה נאמרת (בלי אימוג\'י), לא נשלחת בוואטסאפ, ואחריה "מה עוד?"', async (t) => {
  const wa = Fakes.whatsapp(t);
  user({ phone: '972504100002' });
  const { call } = Call.open('0504100002');
  const spoken = [];
  const out = await Call.hear(call, 'המשימות שלי', (text, kind) => spoken.push({ text, kind }));
  assert.deepEqual(out, [{ text: 'אין לך משימות פתוחות.', kind: 'reply' }, { text: Call.MORE, kind: 'prompt' }]);
  assert.deepEqual(spoken, out, 'נאמר תוך כדי, לא רק בסוף');
  assert.deepEqual(wa.texts(), []);
  assert.deepEqual(wa.reactions(), []);
  await Call.end(call);
  assert.deepEqual(wa.texts(), [], 'לא בוצע כלום — בלי סיכום');
});

test('כפתורים ← שאלה מדוברת, ו"כן" בדיבור עונה כמו לחיצה', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504100003' });
  const { call } = Call.open('0504100003');
  const out = [];
  const sink = { chatId: call.chatId, ended: false };
  // הבוט שואל עם כפתורים — כאילו מתוך זרימה
  call.buttons = [];
  await Base.withCall({ ...sink, say: (m, b) => { out.push(require('../../../server/whatsapp/voice-speech').toSpeech(m, b).text); call.buttons = b; }, progress() {}, file() {} },
    () => Base.sendButtons(call.chatId, 'לשלוח לדני את ההצעה?', [BTN.yes, BTN.no]));
  assert.deepEqual(out, ['לשלוח לדני את ההצעה?']);
  // התשובה בדיבור מגיעה לניתוב ככיתוב הכפתור
  const seen = [];
  t.mock.method(Bot, 'handleDirect', async (msg) => { seen.push(msg); });
  await Call.hear(call, 'כן, תשלח');
  assert.equal(seen[0].text, BTN.yes);
  assert.equal(seen[0].call, true);
  assert.deepEqual(call.buttons, [], 'הכפתורים נענו');
  await Call.end(call);
});

test('תוך כדי עבודה — משפט התקדמות מיד, פעם אחת לכל שלב; ✅ בסוף — לא נאמר', async (t) => {
  const wa = Fakes.whatsapp(t);
  user({ phone: '972504100004' });
  const { call } = Call.open('0504100004');
  t.mock.method(Bot, 'handleDirect', async (msg) => {
    const ref = { chatId: msg.chatId, id: msg.id };
    await Base.react(ref, '👀');
    await Base.react(ref, '📤');
    await Base.react(ref, '📤');
    await Base.sendText(msg.chatId, '✅ המייל נשלח לדני כהן, עם הקובץ "הצעת מחיר".');
    await Base.react(ref, '✅');
  });
  const out = await Call.hear(call, 'תשלח מייל לדני עם הקובץ מיוסי');
  assert.deepEqual(out.map((x) => x.text), ['רגע, בודק…', 'שולח…', 'המייל נשלח לדני כהן, עם הקובץ "הצעת מחיר".', Call.MORE]);
  assert.deepEqual(wa.calls, [], 'שום דבר לא יצא בוואטסאפ בזמן השיחה');
  // הסיכום — בוואטסאפ, אחרי הניתוק
  await Call.end(call);
  assert.equal(wa.texts().length, 1);
  assert.match(wa.texts()[0], /בשיחה עם הבוט/);
  assert.match(wa.texts()[0], /✅ המייל נשלח לדני כהן/);
});

test('הודעה לעובד אחר בזמן השיחה — יוצאת בוואטסאפ כרגיל', async (t) => {
  const wa = Fakes.whatsapp(t);
  user({ phone: '972504100005' });
  const { call } = Call.open('0504100005');
  t.mock.method(Bot, 'handleDirect', async (msg) => {
    await Base.sendText('972509990000@c.us', 'שויכה אליך משימה');
    await Base.sendText(msg.chatId, '✅ המשימה נפתחה ושויכה לשושנה');
  });
  const out = await Call.hear(call, 'תפתח משימה לשושנה');
  assert.equal(out[0].text, 'המשימה נפתחה ושויכה לשושנה.');
  assert.equal(wa.calls.length, 1);
  assert.equal(wa.calls[0].body.chatId, '972509990000@c.us');
  await Call.end(call);
});

test('עבודה ברקע שמסתיימת אחרי הניתוק — לוואטסאפ, לא לשיחה', async (t) => {
  const wa = Fakes.whatsapp(t);
  user({ phone: '972504100006' });
  const { call } = Call.open('0504100006');
  let later;
  t.mock.method(Bot, 'handleDirect', async (msg) => {
    later = () => Base.sendText(msg.chatId, 'הדוח מוכן');
    await Base.sendText(msg.chatId, 'מכין את הדוח, זה ייקח רגע.');
  });
  const spoken = [];
  await Call.hear(call, 'תכין לי דוח', (text) => spoken.push(text));
  await Call.end(call);
  await later();
  assert.ok(!spoken.includes('הדוח מוכן.'));
  assert.deepEqual(wa.texts(), ['הדוח מוכן']);
});

test('תשובה ארוכה — העיקר נאמר, ושום דבר לא נשלח לוואטסאפ (הצ\'אט מקבל רק מה שבוצע)', async (t) => {
  const wa = Fakes.whatsapp(t);
  user({ phone: '972504100007' });
  const { call } = Call.open('0504100007');
  const long = Array.from({ length: 20 }, (_, i) => `משימה ${i + 1} בפרויקט הגפן — לבדוק את ההצעה`).join('\n');
  t.mock.method(Bot, 'handleDirect', async (msg) => { await Base.sendText(msg.chatId, long); });
  const out = await Call.hear(call, 'מה פתוח בפרויקט הגפן');
  await new Promise((r) => setImmediate(r));
  assert.match(out[0].text, /ויש עוד\.$/);
  assert.deepEqual(wa.texts(), []);
  await Call.end(call);
});

test('קובץ מהבוט — יוצא בוואטסאפ, ובשיחה נאמר שנשלח', async (t) => {
  const wa = Fakes.whatsapp(t);
  user({ phone: '972504100008' });
  const { call } = Call.open('0504100008');
  t.mock.method(Bot, 'handleDirect', async (msg) => {
    await Bot._internal.sendFiles(msg.chatId, [{ fileName: 'קבלת סחורה 123.pdf', buf: Buffer.from('x'), mime: 'application/pdf' }]);
  });
  const out = await Call.hear(call, 'תשלח לי את הקבלה');
  assert.equal(out[0].text, 'שלחתי לך בוואטסאפ את הקובץ קבלת סחורה 123.');
  assert.equal(wa.calls.filter((c) => c.method === 'sendFile').length, 1);
  await Call.end(call);
});

test('לא נשמע כלום — מבקש לחזור, בלי לפנות לבוט', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504100009' });
  const { call } = Call.open('0504100009');
  const seen = [];
  t.mock.method(Bot, 'handleDirect', async (msg) => { seen.push(msg); });
  const out = await Call.hear(call, '  ');
  assert.equal(out[0].text, 'לא שמעתי. אפשר לחזור על זה?');
  assert.equal(seen.length, 0);
  await Call.end(call);
});

// ---------------------------------------------------------------------------
// 🤖 השיחה אנושית — ‎voice-host.js‎ (‎Fakes.claude‎)

test('"למה אתה לא מבין אותי?" — תשובה אנושית מיד, בלי לעבור בבוט', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504100030' });
  const { call } = Call.open('0504100030');
  const ai = Fakes.claude(t, (opts) => (opts.content[0].text.startsWith('משימה: front')
    ? { route: 'host', text: '', reply: 'סליחה על אי ההבנה, אני רק בוט. בוא נעשה את זה לאט — לאיזה פרויקט הדרישה?', end: false }
    : { spoken: '' }));
  const seen = [];
  t.mock.method(Bot, 'handleDirect', async (msg) => { seen.push(msg); });
  const out = await Call.hear(call, 'למה אתה לא מבין אותי?');
  assert.equal(seen.length, 0);
  assert.deepEqual(out, [{ text: 'סליחה על אי ההבנה, אני רק בוט. בוא נעשה את זה לאט — לאיזה פרויקט הדרישה?', kind: 'reply' }]);
  assert.equal(ai.calls[0].opts.feature, 'bot.call');
  assert.match(ai.calls[0].opts.content[0].text, /העובד אמר עכשיו:\n<<<\nלמה אתה לא מבין אותי\?/);
  await Call.end(call);
});

test('מעורב — התנצלות קצרה, והתוכן לבוט; תשובת הבוט מנוסחת לדיבור', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504100031' });
  const { call } = Call.open('0504100031');
  Fakes.claude(t, (opts) => (opts.content[0].text.startsWith('משימה: front')
    ? { route: 'bot', text: 'פרויקט הגפן', reply: 'סליחה, הבנתי עכשיו.', end: false }
    : { spoken: 'מצאתי את הגפן. מה להזמין?' }));
  const seen = [];
  t.mock.method(Bot, 'handleDirect', async (msg) => { seen.push(msg); await Base.sendButtons(msg.chatId, '📁 *פרויקט:* הגפן\nמה להזמין? כתבו פריט וכמות.', ['פרויקט אחר']); });
  const out = await Call.hear(call, 'אמרתי לך כבר, פרויקט הגפן!');
  assert.equal(seen[0].text, 'פרויקט הגפן');
  assert.deepEqual(out.map((x) => x.text), ['סליחה, הבנתי עכשיו.', 'מצאתי את הגפן. מה להזמין?']);
  await Call.end(call);
});

test('"זהו, תודה" — פרידה, ובלי "מה עוד?"', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504100032' });
  const { call } = Call.open('0504100032');
  Fakes.claude(t, () => ({ route: 'host', text: '', reply: 'בשמחה, יום טוב!', end: true }));
  const out = await Call.hear(call, 'זהו, תודה');
  assert.deepEqual(out.map((x) => x.text), ['בשמחה, יום טוב!']);
  assert.equal(call.hangup, true);
  await Call.end(call);
});

test('תשובה לכפתור ("כן") — ישר לבוט, בלי לשאול את ה-AI מה זה', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504100033' });
  const { call } = Call.open('0504100033');
  const ai = Fakes.claude(t, () => ({ spoken: 'שלחתי. ' }));
  call.buttons = [BTN.yes, BTN.no];
  t.mock.method(Bot, 'handleDirect', async () => {});
  await Call.hear(call, 'כן');
  assert.ok(!ai.calls.some((c) => c.opts.content[0].text.startsWith('משימה: front')));
  await Call.end(call);
});

test('ה-AI נכשל — לא נתקעים: לבוט כמו שזה, והתשובה בכללים', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504100034' });
  const { call } = Call.open('0504100034');
  Fakes.claude(t, () => { throw new Error('overloaded'); });
  t.mock.method(console, 'error', () => {});
  t.mock.method(Bot, 'handleDirect', async (msg) => { await Base.sendText(msg.chatId, '✅ *נשלח*'); });
  const out = await Call.hear(call, 'תשלח לדני');
  assert.deepEqual(out.map((x) => x.text), ['נשלח.', Call.MORE]);
  await Call.end(call);
});

// ---------------------------------------------------------------------------
// 📎 מה שהעובד שולח בוואטסאפ בזמן השיחה — לשיחה

test('הודעה בוואטסאפ בזמן השיחה — התשובה נאמרת בשיחה, לא נכתבת', async (t) => {
  const wa = Fakes.whatsapp(t);
  user({ phone: '972504100040' });
  const spoken = [];
  const { call } = Call.open('0504100040', { speak: (text) => spoken.push(text) });
  // מגיעה מהצ׳אט, בניתוב הרגיל של הבוט
  await Bot._internal.handleDirect({ phone: '972504100040', chatId: '972504100040@c.us', text: 'המשימות שלי', id: 'w-40' });
  assert.deepEqual(spoken, ['אין לך משימות פתוחות.']);
  assert.deepEqual(wa.texts(), []);
  await Call.end(call);
  // אחרי השיחה — שוב בוואטסאפ
  await Bot._internal.handleDirect({ phone: '972504100040', chatId: '972504100040@c.us', text: 'המשימות שלי', id: 'w-41' });
  assert.deepEqual(wa.texts(), ['אין לך משימות פתוחות 🎉']);
});

test('קובץ בוואטסאפ בזמן השיחה — "קיבלתי, רגע אני מסתכל", ומה שהבוט קרא נאמר', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504100041' });
  const spoken = [];
  const { call } = Call.open('0504100041', { speak: (text, kind) => spoken.push({ text, kind }) });
  const seen = [];
  t.mock.method(Bot, 'handleDirect', async (msg) => {
    seen.push(msg);
    await Base.react({ chatId: msg.chatId, id: msg.id }, '🧐');
    await Base.sendButtons(msg.chatId, '📄 זו קבלה של *אלומיניום הצפון* מ-10/08/2026, 3 שורות. לקלוט כקבלת סחורה?', [BTN.yes, BTN.no]);
  });
  const file = { name: 'קבלה.pdf', mime: 'application/pdf', url: 'http://x/1' };
  await Bot._internal.handleDirect({ phone: '972504100041', chatId: '972504100041@c.us', file, kind: 'documentMessage', id: 'w-42' });
  assert.equal(seen.length, 1);
  assert.equal(seen[0].call, true);
  assert.equal(seen[0].file, file);
  assert.deepEqual(spoken.map((x) => x.text), ['קיבלתי את הקובץ, רגע אני מסתכל…', 'קורא את המסמך…', 'זו קבלה של אלומיניום הצפון מ-10/08/2026, 3 שורות. לקלוט כקבלת סחורה?']);
  assert.deepEqual(call.buttons, [BTN.yes, BTN.no], '"כן" בקול יענה על השאלה הזו');
  await Call.end(call);
});

// ---------------------------------------------------------------------------
// 🗂 פריוריטי בשיחה — בהתחלה רק חברת ההדגמה (‎voice_call_priority_companies‎)

test('בשיחה הבוט פתוח בפריוריטי רק לחברת ההדגמה (test11); בוואטסאפ — בלי שינוי', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504100050' });
  const Priority = require('../../../server/integrations/priority');
  const outside = Priority.allowed();
  const { call } = Call.open('0504100050');
  const seen = [];
  t.mock.method(Bot, 'handleDirect', async () => {
    seen.push(Priority.allowed());
    // גם עבודה שממשיכה אחרי התשובה
    await new Promise((r) => setTimeout(() => { seen.push(Priority.allowed()); r(); }, 1));
  });
  await Call.hear(call, 'קבלת סחורה');
  assert.deepEqual(seen, [['test11'], ['test11']]);
  assert.deepEqual(Priority.allowed(), outside, 'מחוץ לשיחה — הרשימה הרגילה');
  D.setSetting('voice_call_priority_companies', 'test11, a160226');
  t.after(() => D.setSetting('voice_call_priority_companies', 'test11'));
  await Call.hear(call, 'דרישת רכש');
  assert.deepEqual(seen.at(-1), ['test11', 'a160226']);
  await Call.end(call);
});

// ---------------------------------------------------------------------------
// 🧠 סוכן חכם (17.12.26, ישראל: "איטי", "נכנס ללופ עם דרישה מהירה", "תשנה את הקול שלך")

test('בשיחה — בלי הצעת "דרישה מהירה / רגילה": תמיד הרגילה; בוואטסאפ — בלי שינוי', (t) => {
  const Priority = require('../../../server/integrations/priority');
  const FastMode = require('../../../server/priority/fast-mode');
  t.mock.method(FastMode, 'enabled', () => true);
  const u = user({ phone: '972504100060' });
  const outside = FastMode.needsOffer(u.id, 'demand');
  const inside = Priority.withWriteLimit(['test11'], () => [FastMode.needsOffer(u.id, 'demand'), FastMode.on(u.id, 'demand')], { call: true });
  assert.deepEqual(inside, [false, false]);
  assert.equal(Priority.inCall(), false);
  assert.equal(typeof outside, 'boolean');
});

test('"תדבר מהר יותר" / "קול של אישה" — הקול של השיחה משתנה, בלי לעבור בבוט', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504100061' });
  const { call } = Call.open('0504100061');
  assert.equal(call.voice.speed, 1.15, 'ברירת המחדל — קצב של אנשים, לא איטי');
  Fakes.claude(t, () => ({ route: 'host', text: '', reply: 'בסדר, מדבר מהר יותר.', end: false, voice: { speed: 'faster', gender: 'female', style: '', pause: '' } }));
  const seen = [];
  t.mock.method(Bot, 'handleDirect', async (msg) => { seen.push(msg); });
  const out = await Call.hear(call, 'תדבר יותר מהר ובקול של אישה');
  assert.equal(seen.length, 0);
  assert.equal(out[0].text, 'בסדר, מדבר מהר יותר.');
  assert.deepEqual(call.voice, { speed: 1.3, gender: 'female', style: '', pause: 1, address: '' });
  await Call.end(call);
});

test('applyVoice — גבולות המהירות, ו-normal מחזיר לברירת המחדל', () => {
  const VoiceHost = require('../../../server/whatsapp/voice-host');
  let v = VoiceHost.applyVoice();
  for (let i = 0; i < 10; i++) v = VoiceHost.applyVoice(v, { speed: 'faster' });
  assert.equal(v.speed, 1.6);
  for (let i = 0; i < 20; i++) v = VoiceHost.applyVoice(v, { speed: 'slower' });
  assert.equal(v.speed, 0.8);
  assert.equal(VoiceHost.applyVoice(v, { speed: 'normal' }).speed, 1.15);
});

test('שאלת תפריט של הבוט — ה-AI עונה לבד (עד פעמיים); אישור — לעולם לא', async (t) => {
  const VoiceHost = require('../../../server/whatsapp/voice-host');
  assert.equal(VoiceHost.safeAnswer('רגילה', ['מהירה ⚡', 'רגילה']), 'רגילה');
  assert.equal(VoiceHost.safeAnswer(BTN.yes, [BTN.yes, BTN.no]), '', 'כן — של העובד');
  assert.equal(VoiceHost.safeAnswer('משהו אחר', ['א', 'ב']), '', 'לא אחד הכפתורים');

  Fakes.whatsapp(t);
  user({ phone: '972504100062' });
  const { call } = Call.open('0504100062');
  Fakes.claude(t, (opts) => (opts.content[0].text.startsWith('משימה: front')
    ? { route: 'bot', text: 'דרישת רכש', reply: '', end: false, voice: { speed: '', gender: '', style: '' } }
    : { spoken: '', answer: 'בכל פעם' }));
  const seen = [];
  t.mock.method(Bot, 'handleDirect', async (msg) => {
    seen.push(msg.text);
    await Base.sendButtons(msg.chatId, 'איך להציג את זה?\nאפשר לבחור.', ['בכל פעם', 'אף פעם']);
  });
  await Call.hear(call, 'תפתח דרישת רכש');
  assert.deepEqual(seen, ['תפתח דרישת רכש', 'בכל פעם', 'בכל פעם'], 'ענה לבד פעמיים ואז עצר — לא לופ');
  await Call.end(call);
});

test('⚡ בקשת עבודה ברורה — ישר לבוט, בלי AI לפני; תשובת כן / לא קצרה — בכללים, בלי AI אחרי', async (t) => {
  const VoiceHost = require('../../../server/whatsapp/voice-host');
  assert.equal(VoiceHost.direct('דרישת רכש 15 פטישים'), true);
  assert.equal(VoiceHost.direct('למה אתה לא מבין? אמרתי דרישת רכש'), false, 'דיבור על השיחה — דרך ה-AI');
  assert.equal(VoiceHost.direct('מה שלומך'), false);
  Fakes.whatsapp(t);
  user({ phone: '972504100063' });
  const { call } = Call.open('0504100063');
  const ai = Fakes.claude(t, () => ({ spoken: 'x', answer: '' }));
  t.mock.method(Bot, 'handleDirect', async (msg) => { await Base.sendButtons(msg.chatId, '📦 לשלוח את הדרישה לאישור?', [BTN.yes, BTN.no]); });
  const out = await Call.hear(call, 'תשלח את הדרישה');
  assert.equal(ai.calls.length, 0, 'בלי AI בכלל');
  assert.match(out[0].text, /לשלוח את הדרישה לאישור\?/);
  await Call.end(call);
});

test('"תן לי זמן לסיים" — מחכה יותר לסוף משפט, ונזכר בשיחה הבאה (17.12.26)', async (t) => {
  Fakes.whatsapp(t);
  const u = user({ phone: '972504100064' });
  let { call } = Call.open('0504100064');
  assert.equal(call.voice.pause, 1, 'ברירת המחדל — שנייה, כמו בין אנשים');
  Fakes.claude(t, () => ({ route: 'host', text: '', reply: 'בסדר, אחכה לך יותר.', end: false, voice: { speed: '', gender: '', style: '', pause: 'longer' } }));
  await Call.hear(call, 'תן לי זמן לסיים את המשפט');
  assert.equal(call.voice.pause, 1.6);
  await Call.end(call);
  ({ call } = Call.open('0504100064'));
  assert.equal(call.voice.pause, 1.6, 'נזכר מהשיחה הקודמת');
  assert.equal(D.userPrefs(u.id).callVoice.pause, 1.6);
  await Call.end(call);
});

test('🔁 ניתוק וחזרה — אותה פתיחה; השיחה הקודמת רק בהקשר של ה-AI, כדי לשאול "על המייל או על הדרישה?" (17.12.26)', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504100065' });
  let { call } = Call.open('0504100065');
  t.mock.method(Bot, 'handleDirect', async (msg) => { await Base.sendText(msg.chatId, '✅ *נשלח*'); });
  await Call.hear(call, 'תשלח את הדרישה');
  await Call.end(call);
  const r = Call.open('0504100065');
  call = r.call;
  assert.match(r.text, /^(?:בוקר טוב|צהריים טובים|ערב טוב), במה אפשר לעזור היום\?$/);
  const ai = Fakes.claude(t, () => ({ route: 'host', text: '', reply: 'על המייל או על דרישת הרכש?', end: false, voice: { speed: '', gender: '', style: '', pause: '', address: '' } }));
  const out = await Call.hear(call, 'לגבי מה שדיברנו קודם');
  assert.equal(out[0].text, 'על המייל או על דרישת הרכש?');
  const prompt = ai.calls[0].opts.content[0].text;
  assert.match(prompt, /— שיחה קודמת, לפני \d+ דקות —/);
  assert.match(prompt, /העובד: תשלח את הדרישה/);
  assert.match(prompt, /פנייה לעובד: לא ידוע — ניסוח ניטרלי/);
  await Call.end(call);
});

test('פנייה בלשון נקבה — רק כשהעובדת ביקשה / דיברה כך, ונשמר לשיחה הבאה (לא לפי השם)', async (t) => {
  Fakes.whatsapp(t);
  user({ phone: '972504100066', full_name: 'רונית לוי' });
  let { call } = Call.open('0504100066');
  assert.equal(call.voice.address, '', 'לא מנחשים לפי השם');
  Fakes.claude(t, () => ({ route: 'host', text: '', reply: 'בטח.', end: false, voice: { speed: '', gender: '', style: '', pause: '', address: 'female' } }));
  await Call.hear(call, 'תדבר אליי בלשון נקבה');
  await Call.end(call);
  ({ call } = Call.open('0504100066'));
  assert.equal(call.voice.address, 'female');
  await Call.end(call);
});
