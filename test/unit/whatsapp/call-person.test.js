'use strict';
/**
 * 📞 "תתקשרי לאלכס אופמן" (17.12.26, ישראל: "ביקשתי ממנה להתקשר לאלכס אופמן… והיא לא הבינה אותי") — השם כמו שנשמע
 * (‎people.js‎), והבחירה: להתקשר (‎dialOut‎ — בתור כשהקו תפוס) / הודעה לחזור / המספר. וואטסאפ — מזויף.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user: rawUser, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Ports = require('../../../server/core/ports');
const People = require('../../../server/whatsapp/people');
const Flows = require('../../../server/whatsapp/wa-flows');
const Bot = require('../../../server/whatsapp/wa-bot');
const WaCall = require('../../../server/whatsapp/wa-call');
const Base = require('../../../server/whatsapp/wa-base');
const Private = require('../../../server/whatsapp/wa-private');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});
D.setSetting('voice_call_users', '*');
const user = (o = {}) => rawUser({ role: 'employee', status: 'active', ...o });

const STAFF = [
  { id: 1, full_name: 'אלכס אופמן' }, { id: 2, full_name: 'אלכס כהן' }, { id: 3, full_name: 'רונית חזן' },
  { id: 4, full_name: 'יצחק טייב' }, { id: 5, full_name: 'Alex Ofman' }
];
const names = (r) => r.map((u) => u.full_name);

test('people — השם כמו שהתמלול שמע: "הופמן" / "עופמן" / "אופמאן" = אופמן; שם פרטי — כל מי ששמו כך', () => {
  for (const said of ['אלכס אופמן', 'אלכס הופמן', 'אלכס עופמן', 'אלכס אופמאן', 'אלקס אופמן']) {
    assert.deepEqual(names(People.find(said, { users: STAFF.slice(0, 4) })), ['אלכס אופמן'], said);
  }
  assert.deepEqual(names(People.find('אלכס', { users: STAFF.slice(0, 4) })), ['אלכס אופמן', 'אלכס כהן']);
  assert.deepEqual(names(People.find('רונית חזן', { users: STAFF })), ['רונית חזן']);
  assert.deepEqual(names(People.find('יצחק תייב', { users: STAFF })), ['יצחק טייב']);
  assert.deepEqual(names(People.find('דני', { users: STAFF })), []);
  assert.deepEqual(names(People.find('אלכס אופמן עכשיו', { users: STAFF.slice(0, 4) })), ['אלכס אופמן'], 'מילים שאינן שם');
  assert.deepEqual(names(People.find('alex ofman', { users: STAFF })), ['Alex Ofman']);
  assert.deepEqual(names(People.find('אלכס', { users: STAFF, exclude: 1 })), ['אלכס כהן'], 'לא מי שביקש');
  // שמות קצרים — השלד אות אחת, אז רק בדיוק (ביקורת: "שי" חייג ליוסי)
  const SHORT = [{ id: 11, full_name: 'יוסי לוי' }, { id: 12, full_name: 'שי מזרחי' }, { id: 13, full_name: 'רון גל' }];
  assert.deepEqual(names(People.find('שי', { users: SHORT })), ['שי מזרחי']);
  assert.deepEqual(names(People.find('יוסי', { users: SHORT })), ['יוסי לוי']);
  assert.deepEqual(names(People.find('רן', { users: SHORT })), ['רון גל'], 'בלי אותיות תנועה');
  assert.deepEqual(names(People.find('אלכס', { users: [{ id: 1, full_name: 'אלכס כהן' }, { id: 2, full_name: 'אלכז לוי' }] })), ['אלכס כהן'], 'מדויק לפני קרוב');
  assert.equal(People.find('אלכס הופמן', { users: STAFF.slice(0, 1) })[0].sure, true, 'אותו שלד — בטוח');
  assert.equal(People.find('אלכז', { users: STAFF.slice(1, 2) })[0].sure, false, 'אות שונה — לאשר');
});

test('parseCallPerson — מה נחשב בקשה להתקשר לעובד, ומה לא', () => {
  const P = (x) => { const r = Flows.parseCallPerson(x); if (!r) return r; const { loose, ...rest } = r; void loose; return rest; };
  assert.deepEqual(P('תתקשרי לאלכס אופמן'), { name: 'אלכס אופמן', message: '' });
  assert.deepEqual(P('תחייג לאלכס ותגיד לו שהפגישה נדחתה'), { name: 'אלכס', message: 'הפגישה נדחתה' });
  assert.deepEqual(P('אפשר להתקשר לרונית?'), { name: 'רונית', message: '' });
  assert.deepEqual(P('אני צריך לדבר עם יצחק טייב'), { name: 'יצחק טייב', message: '' });
  assert.deepEqual(P('תשיגי לי את רונית'), { name: 'רונית', message: '' }, '"לי את…" — מישהו אחר');
  assert.deepEqual(P('תתקשר לי לאלכס'), { name: 'אלכס', message: '' });
  assert.deepEqual(P('טוב, אז תתקשרי לאלכס עכשיו'), { name: 'אלכס', message: '' }, 'פתיחה ומילים שאינן שם');
  assert.deepEqual(P('התקשר לרונית בבקשה'), { name: 'רונית', message: '' }, 'ציווי רשמי');
  assert.deepEqual(P('חייגי לאלכס ותגידי לו'), { name: 'אלכס', message: '' });
  assert.equal(P('תתקשרי אליו'), null, 'כינוי — לא שם');
  assert.equal(P('תתקשרי לה ותגידי שאני בדרך'), null);
  assert.equal(P('תתקשרי לי עכשיו'), null);
  assert.equal(P('תתקשרי אליי כשאיציק עונה'), null, 'זה "תתקשר אליי כש…" (‎flowCallMe‎)');
  assert.equal(P('תתקשר לי'), null);
  assert.equal(P('תתקשר לדני מחר בבוקר'), null, 'עם זמן — תזכורת / משימה');
  assert.equal(Flows.parseCallPerson('להתקשר לדני').loose, true, 'בלי בקשה — אולי כותרת למשימה (בצ\'אט שואלים)');
  assert.equal(Flows.parseCallPerson('תתקשרי לדני').loose, false);
  assert.equal(P('משימה: להתקשר לדני'), null);
  assert.equal(P('סיכום שיחה עם דני'), null);
});

test('בוט: "תתקשרי לאלכס הופמן" — מחייג מיד לאלכס אופמן, למספר שלו במשימון, בלי שאלה ובלי הצעה למייל', async (t) => {
  const wa = Fakes.whatsapp(t);
  const me = user({ full_name: 'ישראל ישראלי', phone: '972504700001' });
  user({ full_name: 'אלכס אופמן', phone: '972504700002' });
  const dialed = [];
  t.after(Ports.provide('voiceLine', { dialOut: async (phone, intro) => { dialed.push({ phone, intro }); return true; } }));
  const say = async (text) => { await Bot.handleDirect({ phone: me.phone, chatId: `${me.phone}@c.us`, id: `m-${text}-${dialed.length}`, text, kind: 'textMessage' }); return wa.texts().at(-1); };
  const r = await say('תתקשרי לאלכס הופמן ותגידי לו שהמשאית בדרך');
  assert.match(r, /^📞 החיוג ל\*אלכס\* יצא\.$/);
  assert.doesNotMatch(r, /מייל/);
  assert.equal(dialed.length, 1);
  assert.equal(dialed[0].phone, '972504700002');
  assert.match(dialed[0].intro, /^שלום אלכס, כאן הבוט של משימון\. ישראל ישראלי ביקש שתחזור אליו, וביקש למסור: המשאית בדרך\. אם תרצה שאמסור משהו — פשוט תגיד\.$/);
});

test('בוט: הקו תפוס — לתור ("אתקשר ברגע שהקו יתפנה"); אין קו — הודעה לחזור / המספר בכפתורים', async (t) => {
  const wa = Fakes.whatsapp(t);
  const me = user({ full_name: 'משה לוי', phone: '972504700011' });
  const alex = user({ full_name: 'אלכסנדר גולד', phone: '972504700012' });
  let line = 'queued';
  t.after(Ports.provide('voiceLine', { dialOut: async () => line }));
  let n = 0;
  const say = async (text) => { await Bot.handleDirect({ phone: me.phone, chatId: `${me.phone}@c.us`, id: `q-${++n}`, text, kind: 'textMessage' }); return wa.texts().at(-1); };
  assert.match(await say('תחייגי לאלכסנדר גולד'), /אתקשר ל\*אלכסנדר\* ברגע שהקו יתפנה/);
  line = false;
  assert.match(await say('אני צריך לדבר עם אלכסנדר גולד'), /אין לי איך להתקשר ל\*אלכסנדר\*/);
  assert.deepEqual(wa.buttons(), [Flows.CALL_PERSON_BTN.message, Flows.CALL_PERSON_BTN.number, 'ביטול 🗑️']);
  const r = await say(Flows.CALL_PERSON_BTN.message);
  assert.match(r, /(שלחתי ל\*אלכסנדר\* לחזור אליך|מחוץ לשעות העבודה)/);
  if (/שלחתי/.test(r)) {
    const toAlex = wa.calls.filter((c) => c.body?.chatId === `${alex.phone}@c.us`).at(-1);
    assert.match(toAlex.body.message, /משה לוי\* ביקש שתחזור אליו\.\nhttps:\/\/wa\.me\/972504700011/);
  }
});

test('בוט: כמה בשם — "למי מהם?" עם השמות המלאים; לא נמצא — מבקש את השם המלא', async (t) => {
  const wa = Fakes.whatsapp(t);
  const me = user({ full_name: 'שרה כץ', phone: '972504700021' });
  user({ full_name: 'בני גבאי', phone: '972504700022' });
  user({ full_name: 'בני מזרחי', phone: '972504700023' });
  let n = 0;
  const say = async (text) => { await Bot.handleDirect({ phone: me.phone, chatId: `${me.phone}@c.us`, id: `w-${++n}`, text, kind: 'textMessage' }); return wa.texts().at(-1); };
  const dialed = [];
  t.after(Ports.provide('voiceLine', { dialOut: async (phone) => { dialed.push(phone); return true; } }));
  assert.match(await say('תתקשרי לבני'), /למי מהם\?/);
  assert.deepEqual(wa.buttons(), ['בני גבאי', 'בני מזרחי']);
  assert.match(await say('בני מזרחי'), /החיוג ל\*בני\* יצא/);
  assert.deepEqual(dialed, ['972504700023']);
  assert.match(await say('תתקשרי לבני'), /למי מהם\?/);
  assert.match(await say('ביטול'), /לא עשיתי כלום/);
  assert.match(await say('תתקשרי לזלמן שניאורסון'), /לא מצאתי עובד בשם \*זלמן שניאורסון\*/);
  // השם קרוב רק באות אחת — שואלים לפני שמחייגים
  user({ full_name: 'מנחם גרין', phone: '972504700024' });
  assert.match(await say('תתקשרי למנחם גרינר'), /^📞 להתקשר ל\*מנחם גרין\*\?$/);
  assert.deepEqual(dialed, ['972504700023'], 'עוד לא חייג');
  assert.match(await say('כן'), /החיוג ל\*מנחם\* יצא/);
  assert.deepEqual(dialed, ['972504700023', '972504700024']);
});

test('בוט: "תתקשרי לאלכס" בכל ניסוח — מחייג (באג 17.12.26: "ביקשתי שיתקשר, והוא שולח לי הצעה למייל")', async (t) => {
  Fakes.whatsapp(t);
  const me = user({ full_name: 'נועם ברק', phone: '972504700031' });
  user({ full_name: 'אלכס אופמנוב', phone: '972504700032' });
  const dialed = [];
  t.after(Ports.provide('voiceLine', { dialOut: async (phone) => { dialed.push(phone); return true; } }));
  let n = 0;
  for (const text of ['אני רוצה שתתקשרי לאלכס אופמנוב', 'אתה יכול להתקשר לאלכס אופמנוב?', 'את יכולה להתקשר לאלכס אופמנוב', 'תעשי שיחה עם אלכס אופמנוב', 'תרימי טלפון לאלכס אופמנוב', 'תתקשר לעובד אלכס אופמנוב', 'תתקשרי לאלכס אופמנוב, הוא מהעובדים של החברה', 'תוכלי להתקשר בשבילי לאלכס אופמנוב', 'תצרי קשר עם אלכס אופמנוב']) {
    const before = dialed.length;
    await Bot.handleDirect({ phone: me.phone, chatId: `${me.phone}@c.us`, id: `v-${++n}`, text, kind: 'textMessage' });
    assert.equal(dialed.length, before + 1, text);
  }
  // "להתקשר לאלכס" בצ'אט — אולי כותרת למשימה: שואלים קודם
  const wa = Fakes.whatsapp(t);
  await Bot.handleDirect({ phone: me.phone, chatId: `${me.phone}@c.us`, id: `v-${++n}`, text: 'להתקשר לאלכס אופמנוב', kind: 'textMessage' });
  assert.match(wa.texts().at(-1), /^📞 להתקשר ל\*אלכס אופמנוב\*\?$/);
});

test('בוט: "תתקשרי לאלכס" כשמחכה טיוטת תשובה למייל — מחייג, לא מתקן את המייל', async (t) => {
  const wa = Fakes.whatsapp(t);
  const me = user({ full_name: 'אורי דגן', phone: '972504700041' });
  user({ full_name: 'אלכס זילבר', phone: '972504700042' });
  const dialed = [];
  t.after(Ports.provide('voiceLine', { dialOut: async (phone) => { dialed.push(phone); return true; } }));
  Private.saveChat(me.id, { draft: { kind: 'mail_reply', reply: { to: 'a@b.co', toName: 'אלכס', subject: 'הצעה', body: 'שלום' }, offeredAt: D.nowIso() }, awaiting: true, history: [], lastList: [] });
  await Bot.handleDirect({ phone: me.phone, chatId: `${me.phone}@c.us`, id: 'mail-1', text: 'תתקשרי לאלכס זילבר', kind: 'textMessage' });
  assert.deepEqual(dialed, ['972504700042']);
  assert.match(wa.texts().at(-1), /החיוג ל\*אלכס\* יצא/);
});

test('בשיחה קולית: המודל מנסח "להתקשר לאלכס" (בלי התמלול) — מחייג מיד, בלי לשאול', async (t) => {
  Fakes.whatsapp(t);
  const me = user({ full_name: 'גיל רון', phone: '972504700051' });
  user({ full_name: 'אלכס ברנע', phone: '972504700052' });
  const dialed = [];
  t.after(Ports.provide('voiceLine', { dialOut: async (phone) => { dialed.push(phone); return true; } }));
  const r = WaCall.open(me.phone, { speak: () => {} });
  const lines = await WaCall.botTurn(r.call, 'להתקשר לאלכס ברנע', '');
  await WaCall.end(r.call);
  assert.deepEqual(dialed, ['972504700052']);
  assert.match(lines.map((l) => l.text).join(' '), /החיוג לאלכס יצא/);
});

test('ברכה לפי השעה: 01–12 בוקר טוב · 12–17 צהריים טובים · 17–01 ערב טוב', () => {
  const at = (h) => Base.timeGreeting(new Date(`2026-12-17T${String(h).padStart(2, '0')}:30:00+02:00`));
  assert.equal(at(0), 'ערב טוב');
  assert.equal(at(1), 'בוקר טוב');
  assert.equal(at(11), 'בוקר טוב');
  assert.equal(at(12), 'צהריים טובים');
  assert.equal(at(16), 'צהריים טובים');
  assert.equal(at(17), 'ערב טוב');
  assert.equal(at(22), 'ערב טוב');
});

test('📣 מה קרה עם השיחה — למי שביקש: ענה, נגמרה (כמה זמן ומה נאמר), לא ענה (כפתורים: הודעה / שוב)', async (t) => {
  const wa = Fakes.whatsapp(t);
  const me = user({ full_name: 'דנה שקד', phone: '972504700061' });
  user({ full_name: 'אלכס פלד', phone: '972504700062' });
  let report = null;
  const dialed = [];
  t.after(Ports.provide('voiceLine', { dialOut: async (phone, intro, o) => { dialed.push(phone); report = o.report; return true; } }));
  let n = 0;
  const say = async (text) => { await Bot.handleDirect({ phone: me.phone, chatId: `${me.phone}@c.us`, id: `rep-${++n}`, text, kind: 'textMessage' }); return wa.texts().at(-1); };
  assert.match(await say('תתקשרי לאלכס פלד'), /החיוג ל\*אלכס\* יצא/);
  assert.equal(typeof report, 'function');
  await report({ stage: 'answered' });
  assert.match(wa.texts().at(-1), /^📞 \*אלכס\* ענה — אני מבקשת שיחזור אליך\.$/);
  await report({ stage: 'ended', answered: true, seconds: 75, said: ['בסדר', 'אחזור אליה בעוד חצי שעה'] });
  assert.match(wa.texts().at(-1), /^📞 השיחה עם \*אלכס\* הסתיימה \(1:15\)\.\nהוא אמר: «בסדר · אחזור אליה בעוד חצי שעה»$/);
  // לא ענה — שאלה עם כפתורים, ו"להתקשר" מחייג שוב
  await report({ stage: 'ended', answered: false, cause: 'no-answer' });
  assert.match(wa.texts().at(-1), /^📞 \*אלכס\* לא ענה\. לשלוח לו הודעה לחזור אליך, או לנסות שוב\?$/);
  assert.deepEqual(wa.buttons(), [Flows.CALL_PERSON_BTN.message, Flows.CALL_PERSON_BTN.call, 'ביטול 🗑️']);
  assert.match(await say(Flows.CALL_PERSON_BTN.call), /החיוג ל\*אלכס\* יצא/);
  assert.equal(dialed.length, 2);
  await report({ stage: 'ended', answered: false, cause: 'declined' });
  assert.match(wa.texts().at(-1), /לא ענה \(דחה את השיחה\)/);
});
