'use strict';
/**
 * ⚡ דרישת רכש מהירה ("תוכנית — קבלת סחורה ודרישת רכש מהירות.md", 15.12.26): "מהירה / רגילה" בפעם הראשונה,
 * טיוטא אחת לבדיקה לפני הכתיבה ("פתח טיוטה"), הטיוטא בפריוריטי בלי PDF, שינוי בשתיהן, "סיום" ← לאישור;
 * פריטים בלי מק"ט — "לשלוח לרכש לבנייה" / "להמשיך בלי הפריטים" (גם נשלחים לרכש, וגם הדרישה ממשיכה).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const FastMode = require('../../../server/priority/fast-mode');
const Settings = require('../../../server/priority/priority-settings');
const Mailer = require('../../../server/integrations/mailer');
const Call = require('../../../server/whatsapp/wa-call');
const { BTN } = require('../../../server/whatsapp/wa-ui');
const { D } = require('../../helpers/db');

H.setup();

const PROJECTS = [{ code: 'PR1', des: 'אלעד 49 צפון' }, { code: 'PR2', des: 'נהריה מגרש 12' }];
const WAREHOUSES = [{ code: 'W1', name: 'מחסן אלעד' }, { code: 'W2', name: 'מחסן נהריה' }];
const CODES = [{ code: '01', des: 'דרישות רכש אתרי' }, { code: '02', des: 'דרישות רכש בדק' }];
const part = (code, des) => ({ PARTNAME: code, PARTDES: des, STATDES: 'פעיל', BUD_SUBCHAPTERNAME: '20', BUD_SUBCHAPTERDES: 'שלד', BUD_SUBTOPICNAME: '20-10', BUD_SUBTOPICDES: 'בטון' });
const CEMENT = part('M-1', 'שק מלט');
const B30 = part('C-30', 'בטון ב-30');
const B40 = part('C-40', 'בטון ב-40');

let phoneSeq = 0;
const worker = () => { phoneSeq += 1; return H.worker({ phone: `97258${String(4000000 + phoneSeq)}` }); };

function priority(t) {
  let kline = 0;
  return H.Fakes.priority(t, {
    projects: async () => PROJECTS,
    recentDemandProjects: async () => [],
    demandCodes: async () => CODES,
    warehouses: async () => WAREHOUSES,
    projectWarehouses: async (c, code) => (code === 'PR1' ? [WAREHOUSES[0]] : [WAREHOUSES[1]]),
    warehouseOf: async () => 'W1',
    findPartExact: async (c, des) => (des === 'שק מלט' ? CEMENT : null),
    searchParts: async (c, des) => (/בטון/.test(des) ? [B30, B40].map((p) => ({ p, score: 1 })) : []),
    budgetPairs: async () => [{ chapter: '20', chapterDes: 'שלד', topic: '20-10', topicDes: 'בטון' }],
    generalCoding: async () => ({ chapter: '101', chapterDes: 'כללי', topic: '98-10', topicDes: 'כללי' }),
    partByCode: async () => null,
    priorityUsers: async () => [],
    readDemand: async (c, prdno) => ({ PRDNO: prdno })
  }, { writes: { createDemand: async () => 'PRD26000007', addDemandLine: async () => { kline += 1; return kline; } } });
}

function ai(t) {
  return H.claude(t, {
    null: () => ({ answer: 'בטון מוכן לתקרה, דרגת חוזק ב-30.' }),
    edit: () => ({ action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }, { description: 'בטון', qty: 5, unit: 'קוב', note: 'לתקרה' }], updates: [], removes: [], question: '' }),
    match: (input) => ({
      results: input.items.map((it) => (it.description === 'בטון'
        ? { line: it.line, kind: 'close', codes: ['C-30', 'C-40'], chapter: '20', topic: '20-10', why: 'כמה סוגי בטון' }
        : { line: it.line, kind: 'exact', codes: [it.candidates[0]?.code ?? ''], chapter: '20', topic: '20-10', why: '' }))
    })
  });
}

function buyer(t) {
  t.mock.method(Settings, 'defaults', () => ({ ...Settings.DEFAULTS, buyerName: 'רותי רכש', buyerEmail: 'ruti@example.com' }));
  t.mock.method(Mailer, 'isEnabled', () => true);
  const sent = [];
  t.mock.method(Mailer, 'send', async (m) => { sent.push(m); return {}; });
  return sent;
}

/** פעם ראשונה: "מהירה / רגילה?" ← מהירה ← פרויקט ← רשימת מאשרים ← הפריטים */
async function toItemsFast(say) {
  let r = await say('דרישת רכש');
  assert.match(r.text, /דרישת רכש מהירה/);
  H.assertButtons(r.buttons, [FastMode.BTN_FAST, FastMode.BTN_REGULAR]);
  r = await say(FastMode.BTN_FAST);
  assert.match(r.text, /מעכשיו דרישת רכש תהיה \*מהירה\*/);
  assert.match(r.text, /לאיזה פרויקט/);
  r = await say('אלעד 49 צפון');
  r = await say('אתרי');
  assert.match(r.text, /מה צריך\?/);
  return r;
}

test('⚡ דרישה מהירה: טיוטא לבדיקה בלי כתיבה ← "פתח טיוטה" ← טיוטא בפריוריטי בלי PDF ← שינוי מעדכן אותה ← צילום מצורף ← "סיום" ← לאישור', async (t) => {
  D.setSetting('priority_fast_mode', true);
  H.companies(t, 'test11');
  const u = worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItemsFast(say);

  let r = await say('10 שקי מלט, 5 קוב בטון לתקרה');
  assert.match(r.text, /התכוונת ל/, 'אין ברירת מחדל לבחירת מק"ט — שואלים');
  r = await say('בטון ב-30');
  assert.match(r.text, /דרישת רכש — טיוטא לבדיקה\* \(עוד לא נכתב בפריוריטי\)/);
  assert.match(r.text, /שק מלט — 10 שק\n {3}✅ M-1/);
  assert.match(r.text, /⚡ מצב מהיר/);
  H.assertButtons(r.buttons, [FastMode.BTN_OPEN, BTN.cancel]);
  assert.equal(pr.writes.length, 0, 'לפני "פתח טיוטה" — שום דבר לא נכתב');

  r = await say('שורה 1 כמות 12');
  assert.match(r.text, /שק מלט — 12 שק/);
  assert.match(r.text, /טיוטא לבדיקה/);
  assert.equal(pr.writes.length, 0);

  r = await say(FastMode.BTN_OPEN);
  assert.match(r.text, /דרישת רכש PRD26000007\* — נפתחה בפריוריטי כ\*טיוטא\*/);
  assert.deepEqual(r.files ?? [], [], 'בלי PDF');
  H.assertButtons(r.buttons, [BTN.done, BTN.cancel]);
  assert.equal(pr.wrote('createDemand').length, 1);
  assert.deepEqual(pr.wrote('addDemandLine').map((w) => [w.args[2].part, w.args[2].qty]), [['M-1', 12], ['C-30', 5]]);
  assert.equal(pr.wrote('submitDemand').length, 0, 'טיוטא — עוד לא לאישור');

  // שינוי על הטיוטא — השורות נכתבות מחדש באותה דרישה, בלי דרישה חדשה
  r = await say('שורה 2 כמות 7');
  assert.match(r.text, /PRD26000007\* — נפתחה בפריוריטי/);
  assert.match(r.text, /בטון — 7 קוב/);
  assert.equal(pr.wrote('createDemand').length, 1, 'אותה טיוטא');
  assert.deepEqual(pr.wrote('deleteDemandLine').map((w) => w.args[2]), [1, 2]);
  assert.deepEqual(pr.wrote('addDemandLine').slice(2).map((w) => [w.args[2].part, w.args[2].qty]), [['M-1', 12], ['C-30', 7]]);

  // צילום אחרי שהטיוטא נפתחה — מצורף בלי לשאול
  r = await say('', { file: H.photo() });
  assert.match(r.text, /📎 צורף לדרישה PRD26000007/);
  assert.equal(pr.wrote('attachDemand').length, 1);

  r = await say('סיום');
  assert.match(r.text, /PRD26000007\* נפתחה ועברה \*לאישור\*/);
  assert.deepEqual(pr.wrote('submitDemand').map((w) => w.args), [['test11', 'PRD26000007']]);
  assert.equal(pr.wrote('cancelDemand').length, 0);
});

test('⚡ פריטים בלי מק"ט: "להמשיך בלי הפריטים" — נשלחים לרכש לבנייה במקביל, והדרישה נפתחת בלעדיהם', async (t) => {
  D.setSetting('priority_fast_mode', true);
  H.companies(t, 'test11');
  const u = worker();
  const pr = priority(t);
  ai(t);
  const sent = buyer(t);
  const { say } = H.chat(t, u);
  await toItemsFast(say);

  const { call } = Call.open(u.phone, { outgoing: true });
  t.after(() => Call.end(call));
  const work = { id: '1', label: 'שם מקצועי לבטון', kind: 'research', userId: u.id, chatId: call.chatId };
  const result = await Call.workTurn(call, work, 'חפש ברשת שם מקצועי לבטון לתקרה');
  assert.match(result.text, /דרגת חוזק ב-30/);
  assert.equal(pr.writes.length, 0);
  const resumed = await Call.botTurn(call, 'דרישת רכש', 'טוב, בוא נחזור לדרישת רכש שהתחלנו');
  assert.match(resumed.map((line) => line.text).join(' '), /ממשיכים בדרישת הרכש|מה צריך/);
  await Call.botTurn(call, '10 שקי מלט, 5 קוב בטון לתקרה');
  await Call.end(call);
  let r = await say('שלח לבנייה לרכש 🆕');
  assert.match(r.text, /טיוטא לבדיקה/);
  assert.match(r.text, /ישנם פריטים בלי מק"ט — נא לבחור/);
  H.assertButtons(r.buttons, ['לשלוח לרכש לבנייה 📨', 'להמשיך בלי הפריטים', BTN.cancel]);
  assert.equal(sent.length, 0, 'לא נשלח לפני הבחירה');
  assert.equal(pr.writes.length, 0);

  r = await say('👍');
  assert.match(r.text, /ישנם פריטים בלי מק"ט/, 'אין ברירת מחדל — שואלים שוב');
  assert.equal(pr.writes.length, 0);

  r = await say('להמשיך בלי הפריטים');
  assert.equal(sent.length, 1, 'החסרים — לרכש לבנייה');
  assert.match(sent[0].text, /בטון — 5 קוב/);
  assert.match(r.text, /"בטון" נשלח ל\*רותי רכש\* \(רכש\) לבנייה — הדרישה ממשיכה בלעדיהם/);
  assert.match(r.text, /PRD26000007\* — נפתחה בפריוריטי כ\*טיוטא\*/);
  assert.deepEqual(pr.wrote('addDemandLine').map((w) => w.args[2].part), ['M-1'], 'רק המזוהה, בלי 000');

  r = await say(BTN.done);
  assert.match(r.text, /נפתחה ועברה \*לאישור\*/);
  const rec = D.get('SELECT * FROM pd_part_requests WHERE user_id = ?', u.id);
  assert.equal(rec.mode, 'partial');
  assert.equal(rec.prdno, 'PRD26000007');
});

test('⚡ פריטים בלי מק"ט: "לשלוח לרכש לבנייה" — הדרישה מחכה לרכש, ושום דבר לא נכתב', async (t) => {
  D.setSetting('priority_fast_mode', true);
  H.companies(t, 'test11');
  const u = worker();
  const pr = priority(t);
  ai(t);
  const sent = buyer(t);
  const { say } = H.chat(t, u);
  await toItemsFast(say);
  await say('10 שקי מלט, 5 קוב בטון לתקרה');
  await say('שלח לבנייה לרכש 🆕');
  const r = await say('לשלוח לרכש לבנייה 📨');
  assert.equal(sent.length, 1);
  assert.match(r.text, /הדרישה נשמרה ומחכה לרכש/);
  assert.equal(pr.writes.length, 0);
});

test('⚡ ביטול טיוטא שנכתבה — רק אחרי "כן, לבטל"; "רגילה" — חוזרים לתהליך הרגיל', async (t) => {
  D.setSetting('priority_fast_mode', true);
  H.companies(t, 'test11');
  const u = worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItemsFast(say);
  await say('10 שקי מלט, 5 קוב בטון לתקרה');
  await say('בטון ב-30');
  await say(FastMode.BTN_OPEN);

  let r = await say(BTN.cancel);
  assert.match(r.text, /לבטל את דרישת הרכש \*PRD26000007\*/);
  H.assertButtons(r.buttons, [BTN.confirmCancel, BTN.backToDraft]);
  assert.equal(pr.wrote('cancelDemand').length, 0);
  r = await say(BTN.confirmCancel);
  assert.match(r.text, /בוטלה בפריוריטי/);
  assert.deepEqual(pr.wrote('cancelDemand').map((w) => w.args), [['test11', 'PRD26000007']]);

  // "אני רוצה דרישת רכש רגילה" — נשמר, והדרישה הבאה בתהליך הרגיל
  r = await say('אני רוצה דרישת רכש רגילה');
  assert.match(r.text, /בתהליך \*הרגיל\*/);
  assert.equal(FastMode.choice(u.id, 'pd'), false);
  await say('10 שקי מלט, 5 קוב בטון לתקרה');
  r = await say('בטון ב-30');
  assert.doesNotMatch(r.text, /טיוטא לבדיקה/);
  H.assertButtons(r.buttons, [BTN.done, 'פרויקט אחר', BTN.cancel]);
});

test('⚡ רגילה בפעם הראשונה — בלי טיוטא לבדיקה; ההגדרה כבויה — אין הצעה', async (t) => {
  D.setSetting('priority_fast_mode', true);
  H.companies(t, 'test11');
  const u = worker();
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  let r = await say('דרישת רכש');
  r = await say(FastMode.BTN_REGULAR);
  assert.match(r.text, /בתהליך \*הרגיל\*/);
  assert.match(r.text, /לאיזה פרויקט/);
  assert.equal(FastMode.choice(u.id, 'pd'), false);

  D.setSetting('priority_fast_mode', false);
  const u2 = worker();
  const c2 = H.chat(t, u2);
  r = await c2.say('דרישת רכש');
  assert.doesNotMatch(r.text, /מהירה/);
  assert.match(r.text, /לאיזה פרויקט/);
});

test('⚡ פרויקט אחר על הטיוטא: קודם מוחקים את השורות, אחר כך הכותרת, ואז השורות מחדש (פריוריטי לא מחליף פרויקט בדרישה עם שורות — test11, 15.12.26)', async (t) => {
  D.setSetting('priority_fast_mode', true);
  H.companies(t, 'test11');
  const u = worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItemsFast(say);
  await say('10 שקי מלט, 5 קוב בטון לתקרה');
  await say('בטון ב-30');
  await say(FastMode.BTN_OPEN);
  const r = await say('פרויקט נהריה');
  assert.match(r.text, /פרויקט: \*נהריה מגרש 12\* \(PR2\)/);
  const order = pr.writes.map((w) => w.name).slice(pr.writes.findIndex((w) => w.name === 'deleteDemandLine'));
  assert.deepEqual(order, ['deleteDemandLine', 'deleteDemandLine', 'setDemand', 'addDemandLine', 'addDemandLine']);
  assert.deepEqual(pr.wrote('setDemand')[0].args[2], { PROJDOCNO: 'PR2', WARHSNAME: 'W2' });
});

test('⚡ הכותרת נדחתה בפריוריטי — הטיוטא מציגה את מה שבפריוריטי (הפרויקט הקודם), והשורות נכתבות מחדש', async (t) => {
  D.setSetting('priority_fast_mode', true);
  H.companies(t, 'test11');
  const u = worker();
  const pr = H.Fakes.priority(t, {
    projects: async () => PROJECTS, recentDemandProjects: async () => [], demandCodes: async () => CODES, warehouses: async () => WAREHOUSES,
    projectWarehouses: async (c, code) => (code === 'PR1' ? [WAREHOUSES[0]] : [WAREHOUSES[1]]), warehouseOf: async () => 'W1',
    findPartExact: async (c, des) => (des === 'שק מלט' ? CEMENT : null), searchParts: async (c, des) => (/בטון/.test(des) ? [B30, B40].map((p) => ({ p, score: 1 })) : []),
    budgetPairs: async () => [{ chapter: '20', chapterDes: 'שלד', topic: '20-10', topicDes: 'בטון' }],
    generalCoding: async () => ({ chapter: '101', chapterDes: 'כללי', topic: '98-10', topicDes: 'כללי' }), partByCode: async () => null, priorityUsers: async () => []
  }, { writes: { createDemand: async () => 'PRD26000007', setDemand: async () => { throw new Error('לא ניתן לרשום/לעדכן פרויקט'); } } });
  ai(t);
  const { say } = H.chat(t, u);
  await toItemsFast(say);
  await say('10 שקי מלט, 5 קוב בטון לתקרה');
  await say('בטון ב-30');
  await say(FastMode.BTN_OPEN);
  const r = await say('פרויקט נהריה');
  assert.match(r.text, /השינוי בכותרת .* לא נקלט בפריוריטי — הטיוטא נשארה כמו שהייתה/);
  assert.match(r.text, /📁 פרויקט: \*אלעד 49 צפון\* \(PR1\)/);
  assert.doesNotMatch(r.text, /📁 פרויקט: \*נהריה/);
  assert.equal(pr.wrote('addDemandLine').length, 4, 'השורות — מחדש');
});
