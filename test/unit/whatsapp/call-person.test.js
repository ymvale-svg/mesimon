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
});

test('parseCallPerson — מה נחשב בקשה להתקשר לעובד, ומה לא', () => {
  const P = Flows.parseCallPerson;
  assert.deepEqual(P('תתקשרי לאלכס אופמן'), { name: 'אלכס אופמן', message: '' });
  assert.deepEqual(P('תחייג לאלכס ותגיד לו שהפגישה נדחתה'), { name: 'אלכס', message: 'הפגישה נדחתה' });
  assert.deepEqual(P('אפשר להתקשר לרונית?'), { name: 'רונית', message: '' });
  assert.deepEqual(P('אני צריך לדבר עם יצחק טייב'), { name: 'יצחק טייב', message: '' });
  assert.deepEqual(P('תשיגי לי את רונית'), null, '"לי" — זה העובד עצמו');
  assert.equal(P('תתקשרי אליי כשאיציק עונה'), null, 'זה "תתקשר אליי כש…" (‎flowCallMe‎)');
  assert.equal(P('תתקשר לי'), null);
  assert.equal(P('תתקשר לדני מחר בבוקר'), null, 'עם זמן — תזכורת / משימה');
  assert.equal(P('להתקשר לדני'), null, 'בלי "אפשר" — זו כותרת למשימה');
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
  assert.match(dialed[0].intro, /^שלום אלכס, כאן הבוט של משימון\. ישראל ישראלי ביקש שתחזור אליו, וביקש למסור: המשאית בדרך\.$/);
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
});
