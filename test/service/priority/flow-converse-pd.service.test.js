'use strict';
/**
 * 🗣 בן השיח בדרישת רכש ("תוכנית — בוט שמבין שפה חופשית בזרימות.md"): כשהמזהה הקשיח לא מבין, ה-AI מקבל את כל הידע
 * ועונה בשפה רגילה — לא "לא מצאתי", ולא אותה שאלה שוב. ה-AI ופריוריטי מזויפים.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { BTN } = require('../../../server/whatsapp/wa-ui');

H.setup();

const PROJECTS = [{ code: 'PR1', des: 'אלעד 49 צפון' }, { code: 'PR2', des: 'נהריה מגרש 12' }];
const WAREHOUSES = [{ code: 'W1', name: 'מחסן אלעד' }, { code: 'W2', name: 'מחסן נהריה' }];
const CODES = [{ code: '01', des: 'דרישות רכש אתרי' }, { code: '02', des: 'דרישות רכש בדק' }];
const CEMENT = { PARTNAME: 'M-1', PARTDES: 'שק מלט', STATDES: 'פעיל', BUD_SUBCHAPTERNAME: '20', BUD_SUBCHAPTERDES: 'שלד', BUD_SUBTOPICNAME: '20-10', BUD_SUBTOPICDES: 'בטון' };

function priority(t) {
  return H.Fakes.priority(t, {
    projects: async () => PROJECTS,
    recentDemandProjects: async () => [],
    demandCodes: async () => CODES,
    warehouses: async () => WAREHOUSES,
    projectWarehouses: async (c, code) => (code === 'PR1' ? [WAREHOUSES[0]] : [WAREHOUSES[1]]),
    warehouseOf: async () => 'W1',
    findPartExact: async (c, des) => (des === 'שק מלט' ? CEMENT : null),
    searchParts: async () => [],
    budgetPairs: async () => [{ chapter: '20', chapterDes: 'שלד', topic: '20-10', topicDes: 'בטון' }],
    generalCoding: async () => ({ chapter: '101', chapterDes: 'כללי', topic: '98-10', topicDes: 'כללי' }),
    partByCode: async () => null,
    priorityUsers: async () => []
  }, { writes: { createDemand: async () => 'PRD26000007' } });
}

/** ‎converse(input)‎ — התשובה של בן השיח; שאר המשימות — כמו בבדיקות של דרישת הרכש */
function ai(t, converse) {
  const asked = [];
  const fake = H.claude(t, {
    converse: (input) => { asked.push(input); return converse(input); },
    project: () => ({ codes: [], question: '', unrelated: false }),
    edit: (input) => ({ action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }], updates: [], removes: [], question: '', guess: { description: '', qty: 0, unit: '', note: '' }, input }),
    match: (input) => ({ results: input.items.map((it) => ({ line: it.line, kind: 'exact', codes: [it.candidates[0]?.code ?? ''], chapter: '20', topic: '20-10', why: '' })) })
  });
  return { asked, fake };
}
const act = (type, o = {}) => ({ type, field: '', id: '', ids: [], text: '', ...o });

/** מההתחלה עד "מה צריך?" (פרויקט אלעד, רשימת מאשרים אתרי) */
async function toItems(say) {
  await say('דרישת רכש');
  await say('אלעד 49 צפון');
  const r = await say('אתרי');
  assert.match(r.text, /מה צריך\?/);
  return r;
}

test('"נהריה" בשלב הפריטים: בן השיח מזהה שזה פרויקט, שואל אם להעביר, ולא מוסיף פריט', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  const { asked } = ai(t, (input) => {
    assert.equal(input.step, 'items');
    assert.match(input.asked, /מה צריך\?/, 'השאלה שנשאלה — המקורית');
    assert.ok(input.hits.some((h) => h.field === 'project' && h.id === 'PR2'), 'הקוד כבר מצא שנהריה הוא פרויקט');
    assert.ok(!input.hits.some((h) => h.id === 'PR1'));
    assert.equal(input.state.project, 'אלעד 49 צפון (PR1)');
    assert.ok(input.catalogs.project.some((p) => p.id === 'PR2'));
    return { say: 'נהריה זה פרויקט, לא פריט 🙂', actions: [act('confirm', { field: 'project', id: 'PR2', text: 'להעביר את הדרישה לנהריה מגרש 12?' })] };
  });
  const { say } = H.chat(t, u);
  await toItems(say);

  let r = await say('נהריה');
  assert.equal(asked.length, 1);
  assert.match(r.text, /נהריה זה פרויקט, לא פריט 🙂\n\nלהעביר את הדרישה לנהריה מגרש 12\?/);
  assert.doesNotMatch(r.text, /לא הבנתי|לא מצאתי/);
  H.assertButtons(r.buttons, [BTN.yes, BTN.no]);

  r = await say(BTN.yes);
  assert.match(r.text, /📁 פרויקט: \*נהריה מגרש 12\* \(PR2\)/);
  assert.match(r.text, /מה צריך\?/, 'חוזרים לשלב הפריטים');
  assert.doesNotMatch(r.text, /נהריה — 1/, 'נהריה לא נקלט כפריט');
});

test('"לא" לשאלה של בן השיח — שום דבר לא משתנה, והשאלה שהייתה פתוחה חוזרת', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, () => ({ say: 'נהריה זה פרויקט 🙂', actions: [act('confirm', { field: 'project', id: 'PR2', text: 'להעביר לנהריה?' })] }));
  const { say } = H.chat(t, u);
  await toItems(say);
  await say('נהריה');
  const r = await say(BTN.no);
  assert.match(r.text, /בסדר, לא שיניתי/);
  assert.match(r.text, /מה צריך\?/);
  assert.match(r.text, /פרויקט: \*אלעד 49 צפון\*/);
});

test('פריטים בשאלת הפרויקט: נרשמים, הבוט שואל שוב על הפרויקט במשפט רגיל, והפריטים נכנסים כשמגיעים לרשימה', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, (input) => {
    assert.equal(input.step, 'project');
    return { say: 'רשמתי את הפריטים 👍', actions: [act('items', { text: '10 שקי מלט' })] };
  });
  const { say } = H.chat(t, u);
  let r = await say('דרישת רכש');
  assert.match(r.text, /לאיזה פרויקט/);
  r = await say('אני צריך 10 שקי מלט דחוף לאתר מחר בבוקר');
  assert.match(r.text, /^רשמתי את הפריטים 👍\n\n📁 \*לאיזה פרויקט\?\*/);
  assert.doesNotMatch(r.text, /לא מצאתי/);
  await say('אלעד 49 צפון');
  r = await say('אתרי');
  assert.match(r.text, /מהבקשה שלך: "10 שקי מלט"/);
  assert.match(r.text, /שק מלט — 10 שק/);
});

test('"לא, זה לנהריה" בשאלת רשימת המאשרים — הפרויקט משתנה, והזרימה ממשיכה', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, (input) => {
    assert.equal(input.step, 'code');
    return { say: '', actions: [act('set', { field: 'project', id: 'PR2' })] };
  });
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  let r = await say('אלעד 49 צפון');
  assert.match(r.text, /איזו דרישה\?/);
  r = await say('רגע, בעצם זה בכלל לפרויקט בנהריה');
  assert.match(r.text, /📁 פרויקט: \*נהריה מגרש 12\* \(PR2\)/);
  assert.match(r.text, /איזו דרישה\?/, 'רשימת המאשרים עוד לא נבחרה — השאלה הבאה');
});

test('שאלה של העובד ("למה אתה שואל?") — הסבר, והשאלה המקורית; לא "לא מצאתי"', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, () => ({ say: 'רשימת המאשרים קובעת מי מאשר את הדרישה.', actions: [act('chat')] }));
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  await say('אלעד 49 צפון');
  const r = await say('למה צריך את זה');
  assert.match(r.text, /^רשימת המאשרים קובעת מי מאשר את הדרישה\.\n\n📁 פרויקט: \*אלעד 49 צפון\* \(PR1\)\n\n📋 \*איזו דרישה\?\*/);
  assert.doesNotMatch(r.text, /לא מצאתי/);
  H.assertButtons(r.buttons, ['אתרי', 'בדק']);
  // ‎lastPrompt‎ — השאלה המקורית (בלי ההסבר), כדי שההסבר לא יצטבר
  const r2 = await say('אתרי');
  assert.match(r2.text, /מה צריך\?/);
});

test('מזהה שלא בקטלוג נזרק — ה-AI לא יכול להמציא פרויקט; בלי תשובה — ההתנהגות הקודמת', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, () => ({ say: '', actions: [act('set', { field: 'project', id: 'PR999' })] }));
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  const r = await say('חיפה');
  assert.match(r.text, /לא מצאתי פרויקט כזה/);
  assert.doesNotMatch(r.text, /PR999/);
});

test('"אמשיך מחר" — הדרישה מושהית ונשמרת, ו"דרישת רכש" ממשיך מאותה שאלה', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  let n = 0;
  ai(t, () => (++n === 1 ? { say: 'בסדר, שמרתי. כתבו *דרישת רכש* כשתרצו להמשיך.', actions: [act('pause')] } : { say: '', actions: [] }));
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  await say('אלעד 49 צפון');
  let r = await say('אני אמשיך עם זה מחר בבוקר כשאגיע לאתר');
  assert.match(r.text, /בסדר, שמרתי/);
  r = await say('דרישת רכש');
  assert.match(r.text, /איזו דרישה\?/, 'אותה דרישה, מאותה שאלה');
  assert.doesNotMatch(r.text, /לאיזה פרויקט/);
});

test('"רגע, טעיתי" — שלב אחורה, כמו 👎', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, () => ({ say: '', actions: [act('back')] }));
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  await say('אלעד 49 צפון');
  const r = await say('רגע טעיתי');
  assert.match(r.text, /חזרתי שלב אחד אחורה/);
  assert.match(r.text, /לאיזה פרויקט/);
});

test('"זהו, תשלח" מבן השיח לא שולח לפריוריטי — מציג את הסיכום עם "סיום"', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  let converse = () => ({ say: '', actions: [] });
  ai(t, (input) => converse(input));
  const { say } = H.chat(t, u);
  await toItems(say);
  let r = await say('10 שקי מלט');
  assert.match(r.text, /שק מלט — 10 שק/);
  converse = () => ({ say: 'מעולה.', actions: [act('done')] });
  // ה-AI של הפריטים לא הבין ("לא הבנתי") ← בן השיח
  t.mock.method(require('../../../server/integrations').Claude, 'json', async (opts) => {
    const { task, input } = H.taskOf(opts);
    if (task === 'converse') return converse(input);
    return { action: 'unclear', adds: [], updates: [], removes: [], question: '', guess: { description: '', qty: 0, unit: '', note: '' } };
  });
  r = await say('נראה לי שזה הכל בינתיים');
  assert.match(r.text, /^מעולה\./);
  assert.match(r.text, /דרישת רכש — 1 פריטים|דרישת רכש — פריט אחד|שק מלט — 10 שק/);
  assert.ok(r.buttons.includes(BTN.done));
  assert.equal(pr.wrote('createDemand').length, 0, 'שום דבר לא נכתב');
});

test('בן השיח לא זמין (תקלה) — הבוט עונה כמו קודם', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, () => { throw new Error('שירות לא זמין'); });
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  const r = await say('חיפה');
  assert.match(r.text, /לא מצאתי פרויקט כזה/);
});

// ---------------------------------------------------------------------------
// 🛟 רשת הביטחון · 🔘 כפתורים · 🏷️ כינויים (15.12.26)
// ---------------------------------------------------------------------------

test('🛟 שלוש פעמים בלי התקדמות באותו שלב — לא שואלים שוב: הצעה לצאת, ו"↩️ שלב אחורה" חוזר', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, () => { throw new Error('שירות לא זמין'); });
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  await say('אלעד 49 צפון');
  let r = await say('קקקק');
  assert.match(r.text, /איזו דרישה\?/);
  r = await say('ללל');
  assert.match(r.text, /איזו דרישה\?/);
  r = await say('ממממ');
  assert.match(r.text, /לא מצליח להבין, ולא רוצה לשאול אותך שוב ושוב/);
  assert.match(r.text, /איזו דרישה\?/, 'השאלה עצמה — כדי שאפשר לענות');
  H.assertButtons(r.buttons, ['↩️ שלב אחורה', BTN.cancel]);
  r = await say('↩️ שלב אחורה');
  assert.match(r.text, /חזרתי שלב אחד אחורה/);
});

test('🛟 התקדמות מאפסת את הספירה; גם הסבר של בן השיח (בלי פעולה) נספר', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, () => ({ say: 'רשימת המאשרים קובעת מי מאשר.', actions: [act('chat')] }));
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  await say('אלעד 49 צפון');
  await say('מה זה בכלל');
  await say('לא הבנתי אותך');
  let r = await say('אתרי');                   // התקדמות
  assert.match(r.text, /מה צריך\?/);
  await say('דרישת רכש');
  r = await say('מה זה');
  assert.doesNotMatch(r.text, /לא מצליח להבין/);
  r = await say('עוד פעם מה');
  assert.doesNotMatch(r.text, /לא מצליח להבין/);
  r = await say('ומה עכשיו');
  assert.match(r.text, /לא מצליח להבין/);
});

test('🔘 "תבחר את השני" — בן השיח לוחץ על כפתור של השאלה, והשלב ממשיך כאילו נלחץ', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t, (input) => {
    assert.deepEqual(input.catalogs.option.map((o) => o.id), ['אתרי', 'בדק'], 'הכפתורים של השאלה — קטלוג');
    return { say: '', actions: [act('set', { field: 'option', id: 'בדק' })] };
  });
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  await say('אלעד 49 צפון');
  const r = await say('תבחר את השני');
  assert.match(r.text, /מה צריך\?/);
  assert.match(r.text, /דרישות רכש בדק/);
});

test('🔘 בן השיח לא לוחץ "סיום" — הכפתור לא בקטלוג, ומזהה כזה נזרק', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  let seen = null;
  ai(t, (input) => { seen = input; return { say: '', actions: [act('set', { field: 'option', id: BTN.done })] }; });
  const { say } = H.chat(t, u);
  await toItems(say);
  await say('10 שקי מלט');
  t.mock.method(require('../../../server/integrations').Claude, 'json', async (opts) => {
    const { task, input } = H.taskOf(opts);
    if (task === 'converse') { seen = input; return { say: '', actions: [act('set', { field: 'option', id: BTN.done })] }; }
    return { action: 'unclear', adds: [], updates: [], removes: [], question: '', guess: { description: '', qty: 0, unit: '', note: '' } };
  });
  await say('נו תסגור את זה כבר');
  assert.ok(!(seen.catalogs.option ?? []).some((o) => o.id === BTN.done));
  assert.equal(pr.wrote('createDemand').length, 0);
});

test('🏷️ כינוי: "הבניין של משה" אושר פעם אחת — בפעם הבאה הפרויקט נבחר בלי AI', async (t) => {
  H.companies(t, 'test11');
  const priorityFake = priority(t);
  const { asked } = ai(t, () => ({ say: '', actions: [act('confirm', { field: 'project', id: 'PR2', text: 'נהריה מגרש 12?' })] }));
  const a = H.chat(t, H.worker());
  await a.say('דרישת רכש');
  let r = await a.say('הבניין של משה');
  assert.match(r.text, /נהריה מגרש 12\?/);
  r = await a.say(BTN.yes);
  assert.match(r.text, /פרויקט: \*נהריה מגרש 12\*/);
  assert.equal(asked.length, 1);

  // עובד אחר, אותה חברה — בלי קריאה ל-AI
  const b = H.chat(t, H.worker());
  await b.say('דרישת רכש');
  r = await b.say('הבניין של משה');
  assert.equal(asked.length, 1, 'הכינוי זוהה בלי AI');
  assert.match(r.text, /פרויקט: \*נהריה מגרש 12\* \(PR2\)/);
  assert.ok(priorityFake);
});

test('🏷️ כינוי שמשנה פרויקט שכבר נקבע — שאלה קודם; "לא" מוחק אותו', async (t) => {
  H.companies(t, 'test11');
  priority(t);
  const Converse = require('../../../server/priority/flow-converse');
  Converse.learn('test11', 'project', 'המגדל של דוד', 'PR2', 'נהריה מגרש 12');
  const { asked } = ai(t, () => ({ say: '', actions: [] }));
  const { say } = H.chat(t, H.worker());
  await toItems(say);
  let r = await say('המגדל של דוד');
  assert.equal(asked.length, 0);
  assert.match(r.text, /📁 פרויקט: \*נהריה מגרש 12\*\?/);
  H.assertButtons(r.buttons, [BTN.yes, BTN.no]);
  r = await say(BTN.no);
  assert.match(r.text, /לא שיניתי/);
  assert.equal(Converse.aliasesOf('test11').project?.['המגדל של דוד'], undefined, 'הכינוי נמחק');
});
