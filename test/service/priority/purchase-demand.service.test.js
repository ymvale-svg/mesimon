'use strict';
/**
 * דרישת רכש מקצה לקצה: העובד מדבר עם הבוט (‎handleDirect‎), ה-AI ופריוריטי מזויפים.
 * בודק את כללי השיחה של CLAUDE.md: כפתורים (עד 3, הכיתוב הוא התשובה), ברירות מחדל של המשתמש שלא עוצרות,
 * 👍 = כן, 👎 כהודעה = שלב אחורה, 👎 כתגובה = לא — ושאין כתיבה לחברה שאינה ב-PRIORITY_COMPANIES.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const Prefs = require('../../../server/priority/priority-prefs');
const { BTN } = require('../../../server/whatsapp/wa-ui');

H.setup();

const PROJECTS = [{ code: 'PR1', des: 'אלעד 49 צפון' }, { code: 'PR2', des: 'נהריה מגרש 12' }];
const WAREHOUSES = [{ code: 'W1', name: 'מחסן אלעד' }, { code: 'W2', name: 'מחסן נהריה' }, { code: 'Main', name: 'ראשי' }];
const CODES = [{ code: '01', des: 'דרישות רכש אתרי' }, { code: '02', des: 'דרישות רכש בדק' }];
const part = (code, des) => ({ PARTNAME: code, PARTDES: des, STATDES: 'פעיל', BUD_SUBCHAPTERNAME: '20', BUD_SUBCHAPTERDES: 'שלד', BUD_SUBTOPICNAME: '20-10', BUD_SUBTOPICDES: 'בטון' });
const CEMENT = part('M-1', 'שק מלט');
const B30 = part('C-30', 'בטון ב-30');
const B40 = part('C-40', 'בטון ב-40');
const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());

function priority(t, reads = {}) {
  return H.Fakes.priority(t, {
    projects: async () => PROJECTS,
    recentDemandProjects: async () => [],
    demandCodes: async () => CODES,
    warehouses: async () => WAREHOUSES,
    projectWarehouses: async (c, code) => (code === 'PR1' ? [WAREHOUSES[0]] : [WAREHOUSES[1]]),
    warehouseOf: async () => 'Main',
    findPartExact: async (c, des) => (des === 'שק מלט' ? CEMENT : null),
    searchParts: async (c, des) => (/בטון/.test(des) ? [B30, B40].map((p) => ({ p, score: 1 })) : []),
    budgetPairs: async () => [{ chapter: '20', chapterDes: 'שלד', topic: '20-10', topicDes: 'בטון' }],
    generalCoding: async () => ({ chapter: '101', chapterDes: 'כללי', topic: '98-10', topicDes: 'כללי' }),
    partByCode: async () => null,
    priorityUsers: async () => [],
    readDemand: async (c, prdno) => ({ PRDNO: prdno }),
    ...reads
  }, { writes: { createDemand: async () => 'PRD26000007' } });
}

/** ה-AI: "10 שקי מלט, 5 קוב בטון" ← שני פריטים; מלט — זהה בקטלוג, בטון — שני קרובים */
function ai(t) {
  return H.claude(t, {
    edit: () => ({ action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }, { description: 'בטון', qty: 5, unit: 'קוב', note: 'לתקרה' }], updates: [], removes: [], question: '' }),
    match: (input) => ({
      results: input.items.map((it) => (it.description === 'בטון'
        ? { line: it.line, kind: 'close', codes: ['C-30', 'C-40'], chapter: '20', topic: '20-10', why: 'כמה סוגי בטון' }
        : { line: it.line, kind: 'exact', codes: [it.candidates[0]?.code ?? ''], chapter: '20', topic: '20-10', why: '' }))
    })
  });
}

/** מההתחלה (בלי ברירות מחדל) עד רשימת הפריטים — כל כפתור נלחץ בכיתוב שלו */
async function toItems(say) {
  let r = await say('דרישת רכש');
  assert.match(r.text, /לאיזה פרויקט/);
  H.assertButtons(r.buttons, ['אלעד 49 צפון', 'נהריה מגרש 12', BTN.cancel]);

  r = await say('אלעד 49 צפון');
  assert.match(r.text, /איזו דרישה\?/);
  H.assertButtons(r.buttons, ['אתרי', 'בדק']);

  r = await say('אתרי');
  assert.match(r.text, /מה צריך\?/);
  assert.match(r.text, /פרויקט: \*אלעד 49 צפון\* \(PR1\)/);
  assert.match(r.text, /מחסן: \*מחסן אלעד\* \(W1\)/);
  H.assertButtons(r.buttons, [BTN.cancel]);
  return r;
}

/** הפריטים, והבחירה ב"התכוונת ל…" — עד הסיכום */
async function toReview(say) {
  let r = await say('10 שקי מלט, 5 קוב בטון לתקרה');
  assert.match(r.text, /בטון\* — 5 קוב/);
  assert.match(r.text, /התכוונת ל/);
  H.assertButtons(r.buttons, ['בטון ב-30', 'בטון ב-40', 'שלח לבנייה לרכש 🆕']);

  r = await say('בטון ב-30');
  assert.match(r.text, /דרישת רכש — 2 פריטים/);
  assert.match(r.text, /שק מלט — 10 שק\n {3}✅ M-1/);
  assert.match(r.text, /בטון — 5 קוב _\(לתקרה\)_\n {3}✅ C-30/);
  H.assertButtons(r.buttons, [BTN.done, BTN.cancel]);
  return r;
}

test('דרישת רכש מלאה בכפתורים: פרויקט, רשימת מאשרים, פריטים, "התכוונת ל…" ← 👍 ← נפתחה ועברה לאישור', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);

  await toItems(say);
  await toReview(say);
  assert.equal(pr.writes.length, 0, 'עד "סיום" שום דבר לא נכתב בפריוריטי');

  const r = await say('👍');                    // 👍 = סיום / כן
  assert.match(r.text, /דרישת רכש PRD26000007\* נפתחה ועברה \*לאישור\*/);
  assert.deepEqual(r.buttons, []);

  assert.ok(pr.writes.every((w) => w.args[0] === 'test11'), 'כל הכתיבות ל-test11');
  const [head] = pr.wrote('createDemand');
  assert.deepEqual(head.args[1], { date: today(), project: 'PR1', warehouse: 'W1', details: `בוט: ${u.full_name}`.slice(0, 24), owner: null, approvalCode: '01', ordType: '02' });
  assert.deepEqual(pr.wrote('addDemandLine').map((w) => w.args.slice(1)), [
    ['PRD26000007', { part: 'M-1', qty: 10, chapter: '20', topic: '20-10' }],
    ['PRD26000007', { part: 'C-30', qty: 5, chapter: '20', topic: '20-10' }]
  ]);
  assert.equal(pr.wrote('setDemandDialog').length, 1);
  assert.deepEqual(pr.wrote('submitDemand').map((w) => w.args), [['test11', 'PRD26000007']]);
  assert.equal(pr.wrote('cancelDemand').length, 0);

  // הבחירה נשמרה — ברירת המחדל לפעם הבאה
  assert.equal(Prefs.lastCompany(u.id), 'test11');
  assert.equal(Prefs.of(u.id, 'test11').project.code, 'PR1');
  assert.equal(Prefs.of(u.id, 'test11').demandCode, '01');
  // מי פתח — בשביל "הדרישה שלך אושרה והועברה לספק" (בפריוריטי הדרישה רשומה על משתמש ה-API)
  assert.equal(Prefs.openerOf('test11', 'PRD26000007'), u.id);
});

test('ברירות מחדל: דרישה שנייה — הפרויקט, המחסן ורשימת המאשרים מהבחירה האחרונה, בלי לעצור (13.12.26)', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await toReview(say);
  await say(BTN.done);
  assert.equal(pr.wrote('createDemand').length, 1);

  // הפרויקט — הבחירה האחרונה, בלי שאלה (שונה 13.12.26); מוצג בשלב הפריטים, ו"פרויקט אחר" — כפתור
  let r = await say('דרישת רכש');
  assert.doesNotMatch(r.text, /לאיזה פרויקט/);
  assert.match(r.text, /📁 פרויקט: \*אלעד 49 צפון\* \(PR1\) — הבחירה האחרונה שלך \(פרויקט אחר\? כתבו "פרויקט …"\)/);
  assert.match(r.text, /מחסן: \*מחסן אלעד\* \(W1\) — הבחירה האחרונה שלך/);
  assert.match(r.text, /דרישות רכש אתרי — הבחירה האחרונה שלך/);
  assert.match(r.text, /מה צריך\?/, 'ישר לפריטים');
  assert.match(r.text, /לשנות — כתבו/);
  H.assertButtons(r.buttons, ['פרויקט אחר', BTN.cancel]);
  assert.equal(pr.wrote('createDemand').length, 1, 'הדרישה השנייה עוד לא נכתבה');
  // כפתור "פרויקט אחר" — שאלת הפרויקט, והבחירה האחרונה הכפתור הראשון
  r = await say('פרויקט אחר');
  assert.match(r.text, /לאיזה פרויקט\?/);
  assert.match(r.text, /• אלעד 49 צפון \(PR1\) ← הבחירה האחרונה שלך/);
  r = await say('נהריה מגרש 12');
  assert.match(r.text, /פרויקט: \*נהריה מגרש 12\* \(PR2\)/);
  assert.match(r.text, /מה צריך\?/);
});

test('"דרישת מלט 10 שקים" / "בוקר טוב, אני רוצה לעשות דרישה" — דרישת רכש (הוחלט 20.11: "דרישה" לפני = רכש)', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  let r = await say('דרישת מלט 10 שקים');
  assert.doesNotMatch(r.text, /לאיזה פרויקט/);
  assert.match(r.text, /נוספו 2 פריטים|נוספו/, 'הפריטים מההודעה עצמה');
  await say(BTN.cancel);
  r = await say('בוקר טוב, אני רוצה לעשות דרישה');
  assert.match(r.text, /מה צריך\?/);
});

test('"אני רוצה להתחיל דרישת רכש אחרת" — פותחת דרישה ריקה, ולא "לא הבנתי" (יומן 16.12.26)', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  priority(t);
  const edits = [];
  H.claude(t, { edit: (input) => { edits.push(input); return { action: 'none', adds: [], updates: [], removes: [], question: 'לא הבנתי — מה תרצה להתחיל אחרת?' }; } });
  const { say } = H.chat(t, u);
  for (const text of ['אני רוצה להתחיל דרישת רכש אחרת', 'תפתח לי עוד דרישת רכש חדשה בבקשה']) {
    const r = await say(text);
    assert.doesNotMatch(r.text, /לא הבנתי/, text);
    assert.match(r.text, /מה צריך\?/, text);
    await say(BTN.cancel);
  }
  assert.equal(edits.length, 0, 'מילות הפתיחה לא נשלחו כפריטים');
});

test('🗣 משפט אחד: "דרישת רכש בחברת אשל הירדן, פרויקט נהריה, 10 שקי מלט" — ה-AI מפרק, ושום דבר לא נשאל שוב (17.12.26)', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  priority(t);
  const seen = [];
  H.claude(t, {
    opening: (input) => { seen.push(input); return { company: 'אשל הירדן', project: 'נהריה', area: '', items: '10 שקי מלט' }; },
    edit: (input) => { seen.push(input); return { action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }], updates: [], removes: [], question: '' }; },
    match: (input) => ({ results: input.items.map((it) => ({ line: it.line, kind: 'exact', codes: [it.candidates[0]?.code ?? ''], chapter: '20', topic: '20-10', why: '' })) })
  });
  const { say } = H.chat(t, u);
  const r = await say('אני רוצה דרישת רכש בחברת אשל הירדן, פרויקט נהריה, 10 שקי מלט');
  assert.doesNotMatch(r.text, /לאיזה פרויקט/);
  assert.match(r.text, /נהריה מגרש 12/);
  assert.match(r.text, /שק מלט/);
  assert.equal(seen[0].task, 'opening');
  assert.deepEqual(seen[0].companies.map((c) => c.code), ['test11'], 'רק החברות הפתוחות לעובד');
  assert.equal(seen[1].text, '10 שקי מלט', 'לשלב הפריטים — רק הפריטים, בלי החברה והפרויקט');
});

test('ברירת המחדל ניתנת לשינוי בשפה חופשית: "פרויקט נהריה" ← הפרויקט והמחסן שלו, בלי שאלה נוספת', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);

  let r = await say('דרישת רכש');
  assert.match(r.text, /הבחירה האחרונה שלך/);
  r = await say('פרויקט נהריה');               // שם הפרויקט מלא במילים — בלי שאלה נוספת
  assert.match(r.text, /פרויקט: \*נהריה מגרש 12\* \(PR2\) · 🏬 מחסן: \*מחסן נהריה\* \(W2\)/);
  assert.match(r.text, /מה צריך\?/);
  H.assertButtons(r.buttons, [BTN.cancel]);
  await toReview(say);
  await say(BTN.done);
  assert.equal(pr.wrote('createDemand')[0].args[1].project, 'PR2');
  assert.equal(pr.wrote('createDemand')[0].args[1].warehouse, 'W2');
});

test('ברירת המחדל של הסביבה — רק אם היא עדיין פתוחה: חברה שנסגרה אינה נבחרת לבד', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.remember(u.id, { company: 'a160226', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);

  await toItems(say);                            // test11, ושואלים פרויקט — לא הבחירה מ-a160226
  await toReview(say);
  await say(BTN.done);
  assert.ok(pr.writes.length > 0);
  assert.ok(pr.writes.every((w) => w.args[0] === 'test11'), 'אין כתיבה ל-a160226');
});

test('כמה סביבות פתוחות: שאלת החברה בכפתורים — עד 3, והכיתוב נבחר', async (t) => {
  H.companies(t, 'test11,elad1,denia1,mordot');
  const u = H.worker();
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);

  let r = await say('דרישת רכש');
  assert.match(r.text, /באיזו חברה לפתוח את הדרישה/);
  assert.match(r.text, /או כתבו את שם החברה/);
  H.assertButtons(r.buttons);
  assert.match(r.text, /• אלעד סנטר \(elad1\)/);
  r = await say(r.buttons[1]);
  assert.match(r.text, /לאיזה פרויקט/);
  await say('אלעד 49 צפון');
  r = await say('אתרי');
  assert.match(r.text, /סביבה: \*אלעד סנטר\* \(elad1\) — \*סביבת אמת\*/);
  assert.equal(Prefs.lastCompany(u.id), null, 'הסביבה נשמרת רק כשהדרישה נשלחת');
});

test('👎 כהודעה נפרדת — שלב אחד אחורה, לשאלה הקודמת עם הכפתורים שלה', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);

  await say('דרישת רכש');
  await say('אלעד 49 צפון');                      // ← "איזו דרישה?"
  const r = await say('👎');
  assert.match(r.text, /חזרתי שלב אחד אחורה/);
  assert.match(r.text, /לאיזה פרויקט/);
  H.assertButtons(r.buttons, ['אלעד 49 צפון', 'נהריה מגרש 12', BTN.cancel]);
});

test('👎 כתגובה (Reaction) על "התכוונת ל…" = לא: הפריט לא בקטלוג — ולא נשלח על מק"ט כללי', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await say('10 שקי מלט, 5 קוב בטון לתקרה');

  // נענתה השאלה האחרונה — ישר ל"רק המזוהים" (09.12.26), בלי "סיום"
  let r = await say('👎', { reaction: true });
  assert.match(r.text, /בטון ← לא בקטלוג, יישלח לרכש לבניית מק"ט/);
  // בלי מנהלת רכש מוגדרת — רק המזוהים (החסרים למנהל המערכת), לעולם לא 000
  assert.match(r.text, /דרישה לא יוצאת עם מק"ט כללי, ועוד לא הוגדרה מנהלת רכש/);
  H.assertButtons(r.buttons, ['רק המזוהים ✅', BTN.cancel]);
  assert.deepEqual(pr.writes, []);
  r = await say('רק המזוהים ✅');
  assert.match(r.text, /נפתחה ועברה/);
  assert.match(r.text, /פריט אחד לא נשלח.*מנהל המערכת קיבל את הרשימה/);
  assert.deepEqual(pr.wrote('addDemandLine').map((w) => w.args[2].part), ['M-1']);
});

test('ביטול — לפני "סיום" אין מה לבטל בפריוריטי: נסגר בלי שום כתיבה (וגם בלי cancelDemand)', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await toReview(say);

  const r = await say(BTN.cancel);
  assert.match(r.text, /דרישת הרכש בוטלה\. לא נכתב דבר בפריוריטי/);
  assert.deepEqual(r.buttons, []);
  assert.deepEqual(pr.writes, []);
});

// ---------------------------------------------------------------------------
// בטיחות: אין כתיבה לחברה שאינה ב-PRIORITY_COMPANIES
// ---------------------------------------------------------------------------

test('בטיחות: הסביבה נסגרה באמצע הדרישה — "סיום" לא כותב כלום, והעובד מקבל הסבר', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await toReview(say);

  process.env.PRIORITY_COMPANIES = 'elad1';      // (מוחזר בסוף הבדיקה)
  const r = await say(BTN.done);
  assert.match(r.text, /הסביבה הזו אינה פתוחה לכתיבה מהבוט/);
  assert.doesNotMatch(r.text, /PRIORITY_COMPANIES/, 'בלי פרטים טכניים לעובד');
  H.assertButtons(r.buttons, [BTN.cancel]);
  assert.deepEqual(pr.writes, []);

  // 👍 שוב — עדיין לא נכתב
  await say('👍');
  assert.deepEqual(pr.writes, []);
});

test('בטיחות: בלי חיבור לפריוריטי — הודעה לעובד, בלי כתיבה', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = H.Fakes.priority(t, {}, { enabled: false });
  ai(t);
  const { say } = H.chat(t, u);
  const r = await say('דרישת רכש');
  assert.match(r.text, /החיבור לפריוריטי עוד לא הוגדר בשרת/);
  assert.deepEqual(pr.writes, []);
});

test('בטיחות: PRIORITY_COMPANIES בלי אף חברה מוכרת (ברירת המחדל של הבדיקות, ‎__none__‎) — אין סביבה לדרישה, ואין כתיבה', async (t) => {
  const u = H.worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  const r = await say('דרישת רכש');
  assert.match(r.text, /אין סביבה שפתוחה לכתיבה/);
  await say('10 שקי מלט, 5 קוב בטון לתקרה');
  await say('אף אחד ❌');
  await say(BTN.done);
  assert.deepEqual(pr.writes, []);
});

test('בטיחות: ערך ב-PRIORITY_COMPANIES שאינו קוד חברה מוכר (שגיאת הקלדה) אינו מוצע כסביבה — רק החברה המוכרת', async (t) => {
  H.companies(t, 'test11,tset11');
  const u = H.worker();
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  const r = await say('דרישת רכש');
  assert.match(r.text, /לאיזה פרויקט/, 'סביבה אחת מוכרת — נבחרת לבד, בלי לשאול על סביבה');
  assert.doesNotMatch(r.text, /tset11/);
});

test('"לא" בשאלת סוג הדרישה — הפרויקט שהוצג לא נכון: חוזרים לבחירת פרויקט, ואחריו שוב שאלת הדרישה', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);

  let r = await say('דרישת רכש');
  r = await say('אלעד 49 צפון');
  assert.match(r.text, /איזו דרישה\?/);

  r = await say('לא');
  assert.match(r.text, /לאיזה פרויקט, אם כך\?/);
  assert.doesNotMatch(r.text, /איזו דרישה\?/);

  r = await say('נהריה מגרש 12');
  assert.match(r.text, /איזו דרישה\?/, 'הפרויקט החדש — ואחריו שוב סוג הדרישה');
  r = await say('אתרי');
  assert.match(r.text, /פרויקט: \*נהריה מגרש 12\* \(PR2\)/);
  assert.deepEqual(pr.writes, []);
});

test('יומן הבוט: מה שהזרימה ענתה נשמר (הטקסט והכפתורים) — לסקירה הלילית', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  const Bot = require('../../../server/whatsapp/wa-bot');
  const row = Bot.readLog({}).find((x) => x.userId === u.id && x.action === 'purchase_demand');
  assert.ok(row, 'נרשם ביומן');
  assert.match(row.reply, /לאיזה פרויקט/);
  assert.match(row.reply, /\[אלעד 49 צפון · נהריה מגרש 12 · /);
});

test('עריכה ישירה בטבלה: "שורה 1 כמות 4" ו"שורה 2 הסרה" — הרשימה מתעדכנת בלי AI', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  let edits = 0;
  H.claude(t, {
    edit: () => { edits += 1; return { action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }, { description: 'בטון', qty: 5, unit: 'קוב', note: 'לתקרה' }], updates: [], removes: [], question: '' }; },
    match: (input) => ({ results: input.items.map((it) => (it.description === 'בטון'
      ? { line: it.line, kind: 'close', codes: ['C-30', 'C-40'], chapter: '20', topic: '20-10', why: '' }
      : { line: it.line, kind: 'exact', codes: [it.candidates[0]?.code ?? ''], chapter: '20', topic: '20-10', why: '' })) })
  });
  const { say } = H.chat(t, u);
  await toItems(say);
  await toReview(say);
  const before = edits;

  let r = await say('שורה 1 כמות 4');
  assert.match(r.text, /שק מלט — 4 שק/);
  r = await say('שורה 2 הסרה');
  assert.match(r.text, /הוסרו: שורה 2/);
  assert.doesNotMatch(r.text, /בטון — 5 קוב/);
  assert.equal(edits, before, 'לא נקרא AI לעריכה');
});

test('📋 רשימה נפתחת בשורה (09.12.26): "שורה 2 מק"ט C-40" באמצע "התכוונת ל…", חזרה ל"לבנייה" ושוב למק"ט — בלי AI; 000 אף פעם לא אפשרות', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t, { partByCode: async (c, code) => (code === '000' ? part('000', 'מוצר כללי') : null) });
  let edits = 0;
  H.claude(t, {
    edit: () => { edits += 1; return { action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }, { description: 'בטון', qty: 5, unit: 'קוב', note: 'לתקרה' }], updates: [], removes: [], question: '' }; },
    match: (input) => ({ results: input.items.map((it) => (it.description === 'בטון'
      ? { line: it.line, kind: 'close', codes: ['C-30', 'C-40'], chapter: '20', topic: '20-10', why: '' }
      : { line: it.line, kind: 'exact', codes: [it.candidates[0]?.code ?? ''], chapter: '20', topic: '20-10', why: '' })) })
  });
  const PD = require('../../../server/priority/purchase-demand');
  const { say } = H.chat(t, u);
  await toItems(say);
  let r = await say('10 שקי מלט, 5 קוב בטון לתקרה');
  assert.match(r.text, /התכוונת ל/);
  const before = edits;

  // המסך: לכל שורה — האפשרויות מהקטלוג (בלי 000), והשורה הפתוחה מסומנת
  let v = PD.view(u.id);
  assert.equal(v.choose, true);
  assert.equal(v.buildLabel, 'שלח לרכש לבנייה');
  assert.deepEqual(v.lines[1].choices.map((c) => c.code), ['C-30', 'C-40']);
  assert.equal(v.lines[1].open, true);
  assert.equal(v.lines[0].part, 'M-1');

  // בחירה מהרשימה הנפתחת — עונה על השאלה, וממשיכים לסיכום
  r = await say('שורה 2 מק"ט C-40');
  assert.match(r.text, /✅ שורה 2: בטון ← בטון ב-40 \(C-40\)/);
  assert.match(r.text, /בטון — 5 קוב _\(לתקרה\)_\n {3}✅ C-40/);
  H.assertButtons(r.buttons, [BTN.done, BTN.cancel]);

  // חזרה אחורה: לבנייה ברכש, ושוב למק"ט — האפשרויות נשמרו
  r = await say('שורה 2 לבנייה');
  assert.match(r.text, /🆕 שורה 2: בטון ← לא בקטלוג, יישלח לרכש לבניית מק"ט/);
  v = PD.view(u.id);
  assert.equal(v.lines[1].build, true);
  assert.equal(v.lines[1].part, '', 'בלי 000 במסך');
  assert.deepEqual(v.lines[1].choices.map((c) => c.code), ['C-30', 'C-40']);
  r = await say('שורה 2 מק"ט C-30');
  assert.match(r.text, /✅ C-30/);

  // 000 — לא בשום דרך
  r = await say('שורה 1 מק"ט 000');
  assert.match(r.text, /לא יוצאת עם מק"ט כללי/);
  assert.equal(PD.view(u.id).lines[0].part, 'M-1');
  r = await say('שורה 9 לבנייה');
  assert.match(r.text, /אין שורה 9/);
  assert.equal(edits, before, 'בלי AI');

  r = await say(BTN.done);
  assert.match(r.text, /נפתחה ועברה \*לאישור\*/);
  assert.deepEqual(pr.wrote('addDemandLine').map((w) => w.args[2].part), ['M-1', 'C-30']);
});

// ---------------------------------------------------------------------------
// 🔒 תשובה מאוחרת או על הודעה אחרת לא שולחת דרישת רכש (#171)
// ---------------------------------------------------------------------------

const Q = require('../../../server/whatsapp/wa-questions');

/** הדרישה "התיישנה": ‎min‎ דקות בלי תנועה */
function age(u, min) {
  const k = `purchase_demand:${u.id}`;
  H.D.setSetting(k, { ...H.D.getSetting(k), at: Date.now() - min * 60 * 1000 });
}

test('⏳ דרישה שנשארה 20 דקות בסיכום — 👍 לא שולח: הסיכום מוצג שוב, ו"סיום" אחריו שולח', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await toReview(say);
  age(u, 20);

  let r = await say('👍', { reaction: true });
  assert.match(r.text, /עבר זמן/);
  assert.match(r.text, /דרישת רכש — 2 פריטים/);
  H.assertButtons(r.buttons, [BTN.done, BTN.cancel]);
  assert.equal(pr.writes.length, 0, 'תשובה מאוחרת לא שולחת');

  r = await say(BTN.done);
  assert.match(r.text, /נפתחה ועברה \*לאישור\*/);
});

test('⏳ כפתור "סיום 🏁" שנלחץ אחרי 20 דקות — לא שולח, הסיכום מוצג שוב', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  const shown = await toReview(say);
  age(u, 20);

  const r = await say(BTN.done, { press: shown.questionId });
  assert.match(r.text, /עבר זמן/);
  assert.equal(pr.writes.length, 0);
});

test('🔒 👍 כתגובה על הודעה אחרת בסיכום — לא שולח', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await toReview(say);

  const r = await say('👍', { reaction: true, on: 'some-other-message' });
  assert.match(r.text, /על הודעה אחרת/);
  assert.equal(pr.writes.length, 0);
});

test('🔒 הכפתורים נרשמים עם מזהה הדרישה — "סיום 🏁" של דרישה אחרת: "השאלה כבר לא פתוחה", ולא נשלח', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  const shown = await toReview(say);
  assert.ok(Q.find(u.id, shown.questionId).draft?.doc, 'הכפתור נרשם עם מזהה הדרישה');

  Q.record(u.id, 'OLD-PD-BTN', { owner: 'purchase_demand', draft: { doc: 'PRD25000001' } });
  const r = await say(BTN.done, { press: 'OLD-PD-BTN' });
  assert.deepEqual(r.texts, [Q.CLOSED_TEXT]);
  assert.equal(pr.writes.length, 0);
});

// ---------------------------------------------------------------------------
// 🆕 מק"טים לבנייה (‎pd-parts.js‎): פריט בלי מק"ט ← מייל למנהלת הרכש ← "רק המזוהים" / "לחכות" ← נבנה ← בנייה מחדש
// ---------------------------------------------------------------------------

const Settings = require('../../../server/priority/priority-settings');
const Mailer = require('../../../server/integrations/mailer');
const Parts = require('../../../server/priority/pd-parts');
const Priority = require('../../../server/integrations/priority');
const { D } = require('../../helpers/db');

/** עובד עם טלפון משלו — שלא יתנגש בעובדים של בדיקות אחרות (הבוט מזהה לפי הטלפון) */
let phoneSeq = 0;
const buyerWorker = () => { phoneSeq += 1; return H.worker({ phone: `97258${String(3000000 + phoneSeq)}` }); };

/** מנהלת הרכש מוגדרת, והמייל "יוצא" (נרשם) */
function buyer(t) {
  t.mock.method(Settings, 'defaults', () => ({ ...Settings.DEFAULTS, buyerName: 'רותי רכש', buyerEmail: 'ruti@example.com' }));
  t.mock.method(Mailer, 'isEnabled', () => true);
  const sent = [];
  t.mock.method(Mailer, 'send', async (m) => { sent.push(m); return {}; });
  return sent;
}

/** עד הסיכום, כשה"בטון" לא בקטלוג ("אף אחד") */
async function toMissing(say) {
  await toItems(say);
  await say('10 שקי מלט, 5 קוב בטון לתקרה');
  return say('שלח לבנייה לרכש 🆕');
}

test('מק"טים לבנייה: "אף אחד" — בלי שאלה בטיוטא; ב"סיום" — רק המזוהים / לחכות (בלי מק"ט כללי)', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  const pr = priority(t);
  ai(t);
  const sent = buyer(t);
  const { say } = H.chat(t, u);

  // נענתה השאלה האחרונה — ישר ל"איך להמשיך?" (09.12.26), בלי לעצור בסיכום ובלי "סיום"
  let r = await toMissing(say);
  assert.match(r.text, /🆕 בטון ← לא בקטלוג, יישלח לרכש לבניית מק"ט/);
  // אונליין (פער 1, 20.11.26): הבקשה יוצאת לרכש מיד
  assert.match(r.text, /📨 נשלח ל\*רותי רכש\* \(רכש\) לבניית מק"ט: בטון/);
  assert.equal(sent.length, 1, 'המייל — מיד');
  assert.match(r.text, /\*פריט אחד לא נמצא בקטלוג:\*\n• בטון — 5 קוב/);
  assert.match(r.text, /הרשימה כבר אצל רותי רכש \(רכש\)/);
  H.assertButtons(r.buttons, ['רק המזוהים ✅', 'לחכות לרכש ⏳', BTN.cancel]);
  assert.equal(sent.length, 1, 'לא שוב');
  r = await say('👍');                          // "סיום" על השאלה — אותה שאלה
  H.assertButtons(r.buttons, ['רק המזוהים ✅', 'לחכות לרכש ⏳', BTN.cancel]);

  r = await say('עם מק"ט כללי');
  assert.match(r.text, /דרישת רכש לא יוצאת עם מק"ט כללי/);
  H.assertButtons(r.buttons, ['רק המזוהים ✅', 'לחכות לרכש ⏳', BTN.cancel]);
  assert.deepEqual(pr.writes, []);
});

test('מק"טים לבנייה: "רק המזוהים" — מייל לרכש (בלי שאלה), והדרישה יוצאת בלי החסרים', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  const pr = priority(t);
  ai(t);
  const sent = buyer(t);
  const { say } = H.chat(t, u);

  await toMissing(say);
  await say(BTN.done);
  const r = await say('רק המזוהים ✅');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'ruti@example.com');
  assert.equal(sent[0].subject, `❗ מק"טים נדרשים לבנייה בהקדם — לבקשת ${u.full_name}`);
  assert.equal(sent[0].urgent, true, 'סימן קריאה אדום: חשיבות גבוהה');
  assert.match(sent[0].html, /color:#dc2626[^>]*>❗ דחוף/);
  assert.match(sent[0].text, /להלן מק"טים נדרשים לבנייה בהקדם/);
  assert.match(sent[0].text, /1\. בטון — 5 קוב \(לתקרה\)/);
  assert.doesNotMatch(sent[0].text, /שק מלט/, 'רק מה שלא זוהה');

  assert.match(r.text, /PRD26000007\* נפתחה ועברה \*לאישור\*/);
  assert.match(r.text, /פריט אחד נשלח ל\*רותי רכש\* לבניית מק"ט/);
  assert.deepEqual(pr.wrote('addDemandLine').map((w) => w.args[2].part), ['M-1'], 'אין שורת 000');
  const rec = D.get('SELECT * FROM pd_part_requests WHERE user_id = ?', u.id);
  assert.equal(rec.mode, 'partial');
  assert.equal(rec.prdno, 'PRD26000007');
  assert.equal(rec.status, 'open');
});

test('מק"טים לבנייה: "לחכות לרכש" ← נבנה ← בבוט ובמייל "המק"טים החסרים נבנו… להמשיך?" ← כן ← כל הדרישה עם הכמויות והמק"ט ← "סיום"', async (t) => {
  H.at(t);                                      // שעות העבודה — ההודעות לעובד יוצאות מיד
  H.companies(t, 'test11');
  const u = buyerWorker();
  const B77 = part('C-77', 'בטון מובא ב-30 לתקרות');
  let built = false;
  const pr = priority(t, {
    searchParts: async (c, des) => (/בטון/.test(des) ? [B30, B40, ...(built ? [B77] : [])].map((p) => ({ p, score: 1 })) : []),
    newParts: H.Fakes.newParts(() => [B30, B40, ...(built ? [B77] : [])]),
    partByCode: async (c, code) => (code === 'C-77' ? B77 : null)
  });
  ai(t);
  const sent = buyer(t);
  const { say, wa } = H.chat(t, u);

  await toMissing(say);
  await say(BTN.done);
  let r = await say('לחכות לרכש ⏳');
  assert.match(r.text, /אצל \*רותי רכש\* \(רכש\), בבוט ובמייל: מק"ט אחד לבנייה בהקדם/);
  assert.match(r.text, /הדרישה נשמרה ומחכה לרכש/);
  assert.match(r.text, /עוד לא נכתב דבר בפריוריטי/);
  assert.deepEqual(r.buttons, []);
  assert.deepEqual(pr.writes, []);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /הדרישה ממתינה לבניית המק"טים/);

  // סבב — עוד לא נבנה: שקט (רק הבקשה של הבדיקה הזו פתוחה)
  D.run("UPDATE pd_part_requests SET status = 'expired' WHERE user_id != ?", u.id);
  wa.clear();
  assert.deepEqual(await Parts.tick(), { checked: 1, told: 0 });
  assert.equal(wa.texts().length, 0);

  // הרכש בנה כרטיס פריט בשם דומה — הודעה בבוט ובמייל
  built = true;
  assert.deepEqual(await Parts.tick(), { checked: 1, told: 1 });
  const note = wa.texts().join('\n');
  assert.match(note, /המק"טים החסרים נבנו בפריוריטי — להלן הרשימה/);
  assert.match(note, /בטון — 5 קוב ← \*בטון מובא ב-30 לתקרות\* \(C-77\)/);
  assert.match(note, /להמשיך בדרישת הרכש\? \(כל הדרישה, עם הכמויות שביקשת והמק"טים שנבנו\)/);
  const mail = sent.at(-1);
  assert.equal(mail.to, u.email);
  assert.match(mail.subject, /המק"טים החסרים נבנו/);
  assert.match(mail.text, /בטון — 5 קוב ← בטון מובא ב-30 לתקרות \(C-77\)/);
  assert.deepEqual(await Parts.tick(), { checked: 0, told: 0 }, 'שואלים פעם אחת');

  r = await say('כן, להמשיך ✅');
  assert.match(r.text, /ממשיכים בדרישת הרכש/);
  assert.match(r.text, /שק מלט — 10 שק\n {3}✅ M-1/);
  assert.match(r.text, /בטון — 5 קוב _\(לתקרה\)_\n {3}✅ C-77/);
  assert.match(r.text, /פרויקט: \*אלעד 49 צפון\* \(PR1\)/);
  H.assertButtons(r.buttons, [BTN.done, BTN.cancel]);

  r = await say(BTN.done);
  assert.match(r.text, /נפתחה ועברה \*לאישור\*/);
  assert.deepEqual(pr.wrote('addDemandLine').map((w) => [w.args[2].part, w.args[2].qty]), [['M-1', 10], ['C-77', 5]]);
  assert.equal(pr.wrote('createDemand')[0].args[1].approvalCode, '01');
});

test('מק"טים לבנייה: "לא, תודה" על "להמשיך?" — שום דבר לא נפתח, והשאלה נסגרת', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  const pr = priority(t);
  ai(t);
  buyer(t);
  const { say } = H.chat(t, u);
  const id = Number(D.run("INSERT INTO pd_part_requests (user_id, company, header, items, missing, mode, status, asked_at, created_at) VALUES (?, 'test11', '{}', '[]', ?, 'wait', 'asked', ?, ?)",
    u.id, JSON.stringify([{ n: 1, description: 'בטון', qty: 5, unit: 'קוב', known: [], built: { code: 'C-88', des: 'בטון חדש' } }]), D.nowIso(), D.nowIso()).lastInsertRowid);

  const r = await say('לא, תודה ❌');
  assert.match(r.text, /לא נפתחה דרישה/);
  assert.equal(D.get('SELECT status FROM pd_part_requests WHERE id = ?', id).status, 'done');
  assert.deepEqual(pr.writes, []);
  assert.equal(Parts.owns(u.id, 'כן'), false);
});

test('מק"טים לבנייה: המייל לרכש לא יצא — העובד יודע, נשארים בשאלה, ושום דבר לא נכתב', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  const pr = priority(t);
  ai(t);
  t.mock.method(Settings, 'defaults', () => ({ ...Settings.DEFAULTS, buyerName: 'רותי רכש', buyerEmail: 'ruti@example.com' }));
  t.mock.method(Mailer, 'isEnabled', () => false);
  const { say } = H.chat(t, u);

  await toMissing(say);
  await say(BTN.done);
  const r = await say('רק המזוהים ✅');
  assert.match(r.text, /לא הצלחתי לשלוח את הרשימה לרכש — מנהל המערכת קיבל פירוט/);
  assert.doesNotMatch(r.text, /Gmail|SMTP/, 'בלי פרטים טכניים לעובד');
  H.assertButtons(r.buttons, ['רק המזוהים ✅', 'לחכות לרכש ⏳', BTN.cancel]);
  assert.deepEqual(pr.writes, []);
  assert.equal(D.get('SELECT COUNT(*) n FROM pd_part_requests WHERE user_id = ?', u.id).n, 0);
});

test('מק"טים לבנייה: כל הפריטים לא בקטלוג — רק "לחכות לרכש" (אין מה לשלוח עכשיו)', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t);
  H.claude(t, {
    edit: () => ({ action: 'add', adds: [{ description: 'בטון', qty: 5, unit: 'קוב', note: '' }], updates: [], removes: [], question: '' }),
    match: (input) => ({ results: input.items.map((it) => ({ line: it.line, kind: 'close', codes: ['C-30'], chapter: '20', topic: '20-10', why: '' })) })
  });
  buyer(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await say('5 קוב בטון');
  let r = await say('אף אחד ❌');
  // אין מה לפתוח בפריוריטי — בלי "סיום" בסיכום (06.12.26)
  assert.doesNotMatch(r.text, /הדרישה נפתחת בפריוריטי/);
  assert.match(r.text, /אין מה לפתוח עכשיו בפריוריטי/);
  H.assertButtons(r.buttons, ['לחכות לרכש ⏳', BTN.cancel]);
  r = await say(BTN.done);                      // "סיום" שהוקלד — אותה בחירה
  H.assertButtons(r.buttons, ['לחכות לרכש ⏳', BTN.cancel]);
  r = await say('לחכות לרכש ⏳');
  assert.match(r.text, /הדרישה נשמרה ומחכה לרכש/);
  // הבחירה נשמרת גם כשהדרישה מחכה לרכש — בדרישה הבאה לא נשאל שוב על החברה והפרויקט (יומן 17.12.26)
  assert.equal(Prefs.lastCompany(u.id), 'test11');
  assert.equal(Prefs.of(u.id, 'test11')?.project?.code, 'PR1');
});

test('מק"טים לבנייה — זיהוי: רק מק"ט חדש (שלא היה בבקשה), פעיל ובשם דומה', async (t) => {
  t.mock.method(Priority, 'findPartExact', async () => null);
  t.mock.method(Priority, 'searchParts', async () => [{ p: part('OLD', 'בורג פח 8'), score: 2, full: true }, { p: part('NEW', 'בורג עץ 6'), score: 1 }]);
  assert.equal(await Parts._findBuilt('test11', { description: 'בורג פח', known: ['OLD'] }), null, 'מילה אחת מתוך שתיים — לא מספיק');
  t.mock.method(Priority, 'searchParts', async () => [{ p: part('OLD', 'בורג פח 8'), score: 2, full: true }, { p: part('NEW', 'בורג פח 10'), score: 2, full: true }]);
  assert.equal((await Parts._findBuilt('test11', { description: 'בורג פח', known: ['OLD'] })).PARTNAME, 'NEW');
  t.mock.method(Priority, 'findPartExact', async () => part('EX', 'בורג פח'));
  assert.equal((await Parts._findBuilt('test11', { description: 'בורג פח', known: ['OLD'] })).PARTNAME, 'EX', 'תיאור זהה — קודם');
});

test('מק"טים לבנייה: "רק המזוהים" ← נבנה ← "לבנות דרישה חדשה נוספת מהמק"טים שנבנו?" ← כן ← רק החסרים', async (t) => {
  H.at(t);                                      // שעות העבודה — ההודעות לעובד יוצאות מיד
  H.companies(t, 'test11');
  const u = buyerWorker();
  const B77 = part('C-77', 'בטון מובא ב-30 לתקרות');
  let built = false;
  const pr = priority(t, {
    searchParts: async (c, des) => (/בטון/.test(des) ? [B30, B40, ...(built ? [B77] : [])].map((p) => ({ p, score: 1 })) : []),
    newParts: H.Fakes.newParts(() => [B30, B40, ...(built ? [B77] : [])])
  });
  ai(t);
  buyer(t);
  const { say, wa } = H.chat(t, u);

  await toMissing(say);
  await say(BTN.done);
  let r = await say('רק המזוהים ✅');
  assert.match(r.text, /אשאל אם לבנות מהם דרישה חדשה נוספת/);
  D.run("UPDATE pd_part_requests SET status = 'expired' WHERE user_id != ?", u.id);
  built = true;
  wa.clear();
  await Parts.tick();
  const note = wa.texts().join('\n');
  assert.match(note, /לבנות דרישה חדשה נוספת מהמק"טים שנבנו, עם הכמויות שביקשת\?/);
  assert.match(note, /PRD26000007 כבר נשלחה עם הפריטים שזוהו/);
  assert.doesNotMatch(note, /להמשיך בדרישת הרכש/);

  r = await say('כן, דרישה נוספת ✅');
  assert.match(r.text, /דרישה חדשה נוספת\* מהמק"טים שנבנו \(PRD26000007 כבר נשלחה עם השאר\)/);
  assert.match(r.text, /דרישת רכש — 1 פריט/);
  assert.match(r.text, /בטון — 5 קוב _\(לתקרה\)_\n {3}✅ C-77/);
  assert.doesNotMatch(r.text, /שק מלט/);
  const before = pr.wrote('addDemandLine').length;
  await say(BTN.done);
  assert.deepEqual(pr.wrote('addDemandLine').slice(before).map((w) => [w.args[2].part, w.args[2].qty]), [['C-77', 5]]);
});

test('💬 מנהלת הרכש עונה "המק"ט כבר קיים" — העובד מקבל בבוט, ואם זה הפריט האחרון — "להמשיך בדרישה?"', async (t) => {
  H.at(t);                                      // שעות העבודה — ההודעות לעובד יוצאות מיד
  H.companies(t, 'test11');
  const u = buyerWorker();
  const pr = priority(t, { partByCode: async (c, code) => (code === 'C-30' ? B30 : null) });
  ai(t);
  const sent = buyer(t);
  D.setSetting('public_url', 'https://mesimon.example');
  t.after(() => D.setSetting('public_url', ''));
  const { say, wa } = H.chat(t, u);

  await toMissing(say);
  await say(BTN.done);
  await say('לחכות לרכש ⏳');
  const link = sent[0].text.match(/https:\/\/mesimon\.example\/parts\.html\?t=([0-9a-f]{36})/);
  assert.ok(link, 'בקישור במייל — דף התשובה');
  const token = link[1];

  const v = Parts.forBuyer(token);
  const line = v.items[0].n;
  assert.equal(line, 2, 'מספר השורה בדרישה');
  assert.equal(v.worker, u.full_name);
  assert.equal(v.open, true);
  assert.deepEqual(v.items.map((x) => [x.description, x.built]), [['בטון', null]]);

  await assert.rejects(Parts.buyerAnswer(token, { n: line, code: 'NOPE-1' }), /אין מק"ט פעיל NOPE-1/);
  await assert.rejects(Parts.buyerAnswer(token, { n: line }), /כתבו מק"ט או הערה/);
  await assert.rejects(Parts.buyerAnswer('f'.repeat(36), { n: line, code: 'C-30' }), /הקישור אינו תקין/);

  wa.clear();
  const after = await Parts.buyerAnswer(token, { n: line, code: 'c-30', note: 'זה הבטון שאנחנו מזמינים תמיד' });
  assert.deepEqual(after.items[0].built, { code: 'C-30', des: 'בטון ב-30' });
  assert.equal(after.open, false);
  const note = wa.texts().join('\n');
  assert.match(note, /רותי רכש \(רכש\)\* על "בטון":\n✅ המק"ט כבר קיים: \*בטון ב-30\* \(C-30\)\n"זה הבטון שאנחנו מזמינים תמיד"/);
  assert.match(note, /להמשיך בדרישת הרכש\?/);
  await assert.rejects(Parts.buyerAnswer(token, { n: line, note: 'עוד' }), /הבקשה כבר טופלה/);

  const r = await say('כן, להמשיך ✅');
  assert.match(r.text, /בטון — 5 קוב _\(לתקרה\)_\n {3}✅ C-30/);
  await say(BTN.done);
  assert.deepEqual(pr.wrote('addDemandLine').map((w) => w.args[2].part), ['M-1', 'C-30']);
});

test('💬 מנהלת הרכש — הערה בלבד: העובד מקבל אותה, והבקשה נשארת פתוחה', async (t) => {
  H.at(t);                                      // שעות העבודה — ההודעות לעובד יוצאות מיד
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t);
  ai(t);
  buyer(t);
  const { say, wa } = H.chat(t, u);
  await toMissing(say);
  await say(BTN.done);
  await say('לחכות לרכש ⏳');
  const { token } = D.get('SELECT token FROM pd_part_requests WHERE user_id = ?', u.id);
  const line = Parts.forBuyer(token).items[0].n;
  wa.clear();
  const v = await Parts.buyerAnswer(token, { n: line, note: 'איזה סוג בטון? ב-30 או ב-40?' });
  assert.equal(v.open, true);
  assert.equal(v.items[0].built, null);
  assert.match(wa.texts().join('\n'), /"איזה סוג בטון\? ב-30 או ב-40\?"/);
  assert.doesNotMatch(wa.texts().join('\n'), /להמשיך/);
});

// ---------------------------------------------------------------------------
// 🆕 לרכש — רק בתיאור מדויק: "פטיש" לא יוצא לבנייה, "פטיש 5 ק"ג" כן
// ---------------------------------------------------------------------------

/** ה-AI: "פטיש" — לא בקטלוג; בדיקת התיאור: בלי משקל — לא מדויק */
function hammerAi(t, seen = []) {
  return H.claude(t, {
    edit: () => ({ action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }, { description: 'פטיש', qty: 2, unit: "יח'", note: '' }], updates: [], removes: [], question: '' }),
    match: (input) => ({ results: input.items.map((it) => (it.description === 'שק מלט'
      ? { line: it.line, kind: 'exact', codes: ['M-1'], chapter: '20', topic: '20-10', why: '' }
      : { line: it.line, kind: 'none', codes: [], chapter: '20', topic: '20-10', why: 'אין פטישים בקטלוג' })) }),
    detail: (input) => { seen.push(...input.items.map((x) => x.description)); return { results: input.items.map((x) => ({ line: x.line, specific: /\d/.test(x.description), question: 'איזה פטיש? משקל וסוג — למשל "פטיש 5 ק"ג ידית עץ"' })) }; }
  });
}

test('לרכש רק בתיאור מדויק: "פטיש" ← הבוט מבקש תיאור ← "5 ק"ג" ← "פטיש 5 ק"ג" יוצא לרכש', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  const pr = priority(t);
  const seen = [];
  hammerAi(t, seen);
  const sent = buyer(t);
  const { say } = H.chat(t, u);

  await toItems(say);
  let r = await say('10 שקי מלט, 2 פטישים');
  assert.match(r.text, /🆕 \*פטיש\* — 2 יח'/);
  assert.match(r.text, /כדי שיוכלו לבנות אותו צריך תיאור מדויק/);
  assert.match(r.text, /איזה פטיש\? משקל וסוג/);
  H.assertButtons(r.buttons, ['להסיר את הפריט', BTN.cancel]);

  r = await say(BTN.done);                       // "סיום" לא עוקף
  assert.match(r.text, /קודם — תיאור מדויק ל\*פטיש\*/);

  r = await say('5 ק"ג');                        // תוספת לתיאור — השאלה האחרונה: ישר ל"איך להמשיך?" (09.12.26)
  assert.match(r.text, /✏️ פטיש 5 ק"ג/);
  assert.match(r.text, /• פטיש 5 ק"ג — 2 יח'/);
  H.assertButtons(r.buttons, ['רק המזוהים ✅', 'לחכות לרכש ⏳', BTN.cancel]);
  assert.deepEqual(seen, ['פטיש', 'פטיש 5 ק"ג']);

  await say('לחכות לרכש ⏳');
  assert.match(sent[0].text, /1\. פטיש 5 ק"ג — 2 יח'/);
  assert.doesNotMatch(sent[0].text, /1\. פטיש — /);
  assert.deepEqual(pr.writes, []);
});

test('לרכש רק בתיאור מדויק: "להסיר את הפריט" — הפריט יורד, והדרישה יוצאת עם השאר', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  const pr = priority(t);
  hammerAi(t);
  buyer(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await say('10 שקי מלט, 2 פטישים');
  let r = await say('להסיר את הפריט');
  assert.match(r.text, /הוסר: פטיש/);
  assert.match(r.text, /דרישת רכש — 1 פריט/);
  r = await say(BTN.done);
  assert.match(r.text, /נפתחה ועברה \*לאישור\*/);
  assert.deepEqual(pr.wrote('addDemandLine').map((w) => w.args[2].part), ['M-1']);
});

test('💬 מנהלת הרכש עונה בערב — ההודעה לעובד נשמרת לשעות העבודה, לא נשלחת ולא הולכת לאיבוד', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t);
  ai(t);
  buyer(t);
  const { say, wa } = H.chat(t, u);
  await toMissing(say);
  await say(BTN.done);
  await say('לחכות לרכש ⏳');
  const { token } = D.get('SELECT token FROM pd_part_requests WHERE user_id = ?', u.id);
  const line = Parts.forBuyer(token).items[0].n;
  wa.clear();
  t.mock.timers.setTime(new Date('2026-11-10T19:45:00Z').getTime()); // 21:45 בישראל
  await Parts.buyerAnswer(token, { n: line, note: 'איזה סוג בטון? ב-30 או ב-40?' });
  assert.doesNotMatch(wa.texts().join('\n'), /איזה סוג בטון/, 'בערב — לא נשלח');
  const queued = D.all('SELECT text FROM wa_outbox WHERE user_id = ?', u.id).map((r) => r.text).join('\n');
  assert.match(queued, /איזה סוג בטון\? ב-30 או ב-40\?/, 'נשמר בתור לבוקר');
});

/** פרויקט בבקרת תקציב: תת הפרק שבכרטיס הפריט (20 / 20-10) אינו במהדורת הביצוע של הפרויקט — כמו PD26000062 */
const CODING_ERR = 'קוד תת פרק 20: יש לבחור תת פרק מרשימת הבחירה. כאשר הפרויקט לבקרה, תת הפרק צריך להופיע במהדורת הביצוע העדכנית';

/** פריוריטי שדוחה את ‎rejected‎ (מק"ט ← הודעת השגיאה) ומקבל כל שורה אחרת */
function rejecting(t, rejected, reads = {}) {
  return H.Fakes.priority(t, {
    projects: async () => PROJECTS, recentDemandProjects: async () => [], demandCodes: async () => CODES, warehouses: async () => WAREHOUSES,
    projectWarehouses: async () => [WAREHOUSES[0]], warehouseOf: async () => 'Main',
    findPartExact: async (c, des) => (des === 'שק מלט' ? CEMENT : null),
    searchParts: async (c, des) => (/בטון/.test(des) ? [B30, B40].map((p) => ({ p, score: 1 })) : []),
    budgetPairs: async () => [{ chapter: '20', chapterDes: 'שלד', topic: '20-10', topicDes: 'בטון' }],
    generalCoding: async () => ({ chapter: '101', chapterDes: 'כללי', topic: '98-10', topicDes: 'כללי' }),
    partByCode: async () => null, priorityUsers: async () => [], readDemand: async (c, prdno) => ({ PRDNO: prdno }), ...reads
  }, { writes: { createDemand: async () => 'PRD26000007', addDemandLine: async (c, prdno, line) => { if (rejected[line.part]) throw new Error(rejected[line.part]); return 1; } } });
}

test('אין תקציב בפרויקט לתת הפרק של המק"ט — לא על קידוד אחר ולא על 000: טיוטא; העובד ומנהל הפרויקט בלבד (PD26000062)', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = H.worker();
  const pm = H.worker({ full_name: 'מנהל פרויקט', email: 'pm@example.com' });
  const pr = rejecting(t, { 'M-1': CODING_ERR }, {
    projectManager: async (c, proj) => (proj === 'PR1' ? 'PmLogin' : null),
    priorityUser: async (c, login) => (login === 'PmLogin' ? { login, name: 'מנהל פרויקט', email: 'PM@example.com', active: true } : null)
  });
  ai(t);
  const mails = buyer(t);
  const { say, wa } = H.chat(t, u);
  await toItems(say);
  await toReview(say);
  const before = H.D.get('SELECT COALESCE(MAX(id), 0) AS m FROM notifications').m;
  const r = await say(BTN.done);

  assert.deepEqual(pr.wrote('addDemandLine').map((w) => w.args[2]), [
    { part: 'M-1', qty: 10, chapter: '20', topic: '20-10' },
    { part: 'C-30', qty: 5, chapter: '20', topic: '20-10' }
  ], 'כל שורה פעם אחת, עם הקידוד מהכרטיס — בלי ניסיון על קידוד אחר ובלי 000');
  assert.equal(pr.wrote('submitDemand').length, 0, 'לא נשלחה לאישור');
  assert.match(r.text, /דרישת רכש PRD26000007\* נשארה \*טיוטא\* ולא נשלחה לאישור/);
  assert.match(r.text, /"שק מלט" \(M-1\): \*אין תקציב בפרויקט\* לתת פרק 20 שלד \/ 20-10 בטון/);
  assert.match(r.text, /מנהל הפרויקט \*מנהל פרויקט\* קיבל הודעה שאין תקציב/);
  assert.doesNotMatch(r.text, /רכש\) קיבלה|מנהל המערכת/);

  const toPm = wa.calls.filter((c) => String(c.body?.chatId ?? '').startsWith(pm.phone)).map((c) => c.body?.message ?? '').join('\n');
  assert.match(toPm, /אין תקציב\* — דרישת רכש של \*עובד שטח \d+\* לא נשלחה לאישור/);
  assert.match(toPm, /שק מלט — 10 שק \(M-1\): תת פרק 20 שלד \/ 20-10 בטון אינו בתקציב הפרויקט/);
  const notes = H.D.all('SELECT target_id, title FROM notifications WHERE id > ?', before);
  assert.deepEqual(notes.map((n) => n.target_id), [pm.id], 'התראה במשימון — רק למנהל הפרויקט');
  assert.equal(mails.length, 0, 'לא למנהלת הרכש');
});

test('אין תקציב, ולפרויקט אין מנהל פרויקט בפריוריטי — העובד יודע, ומנהל המערכת מקבל (הגדרה חסרה)', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  rejecting(t, { 'M-1': CODING_ERR }, { projectManager: async () => null });
  ai(t);
  const mails = buyer(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await toReview(say);
  const r = await say(BTN.done);
  assert.match(r.text, /לא מצאתי בפריוריטי את מנהל הפרויקט — מנהל המערכת קיבל פירוט/);
  assert.equal(mails.length, 0);
});

test('📝 שורה שלא נקלטה — הטיוטא נשארת פתוחה בשיחה: מתקנים כאן, והטיוטא בפריוריטי מתעדכנת — בלי דרישה חדשה (PD26000085, 16.12.26)', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = rejecting(t, { 'M-1': CODING_ERR }, { projectManager: async () => null });
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await toReview(say);
  let r = await say(BTN.done);
  assert.match(r.text, /דרישת רכש PRD26000007\* נשארה \*טיוטא\* ולא נשלחה לאישור/);
  assert.match(r.text, /"שק מלט" \(M-1\): \*אין תקציב בפרויקט\* לתת פרק 20 שלד \/ 20-10 בטון/);
  assert.match(r.text, /שורה 1 הסרה/, 'אומרים לעובד איך לתקן');
  assert.doesNotMatch(r.text, /מצב מהיר/, 'העובד בתהליך הרגיל');
  H.assertButtons(r.buttons, [BTN.done, BTN.cancel]);

  // "סיום" עם השורה שלא נקלטה — לא לאישור
  r = await say(BTN.done);
  assert.match(r.text, /קודם — לתקן או להסיר/);
  assert.equal(pr.wrote('submitDemand').length, 0);

  // תיקון — באותה טיוטא, לא דרישה חדשה
  r = await say('שורה 1 הסרה');
  assert.match(r.text, /PRD26000007\* — נפתחה בפריוריטי כ\*טיוטא\*/);
  assert.doesNotMatch(r.text, /לא נקלטה/);
  assert.equal(pr.wrote('createDemand').length, 1, 'לא נפתחה דרישה נוספת');
  r = await say(BTN.done);
  assert.match(r.text, /PRD26000007\* נפתחה ועברה \*לאישור\*/);
  assert.deepEqual(pr.wrote('submitDemand').map((w) => w.args), [['test11', 'PRD26000007']]);
  assert.equal(pr.wrote('cancelDemand').length, 0);
});

test('📝 שורה שלא נקלטה — ביטול מבטל את הטיוטא בפריוריטי (אחרי שאלה), ולא "לא נכתב דבר"', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = rejecting(t, { 'M-1': CODING_ERR }, { projectManager: async () => null });
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await toReview(say);
  await say(BTN.done);
  let r = await say(BTN.cancel);
  assert.match(r.text, /לבטל את דרישת הרכש \*PRD26000007\*/);
  assert.equal(pr.wrote('cancelDemand').length, 0);
  r = await say(BTN.confirmCancel);
  assert.match(r.text, /PRD26000007 בוטלה בפריוריטי/);
  assert.doesNotMatch(r.text, /לא נכתב דבר/);
  assert.deepEqual(pr.wrote('cancelDemand').map((w) => w.args), [['test11', 'PRD26000007']]);
});

test('שורה שנדחתה מסיבה אחרת — גם כן טיוטא בלי 000; מנהלת הרכש לא הוגדרה — מנהל המערכת', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = rejecting(t, { 'C-30': 'הפריט אינו פעיל' });
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await toReview(say);
  const r = await say(BTN.done);
  assert.equal(pr.wrote('addDemandLine').filter((w) => w.args[2].part === '000').length, 0);
  assert.equal(pr.wrote('submitDemand').length, 0);
  assert.match(r.text, /"בטון" \(C-30\): פריוריטי לא קיבל את השורה/);
  assert.match(r.text, /מנהל המערכת קיבל פירוט/);
});

// ---------------------------------------------------------------------------
// 🆕 מק"ט שנפתח בפריוריטי — הודעה לעובד לבד, בלי שמנהלת הרכש תעדכן (22.11.26)
// ---------------------------------------------------------------------------

const CABLE = { n: 1, description: 'כבל נחושת ירוק N2XY 5X10 (בתוך) - Synergy', qty: 500, unit: "יח'", known: [], built: null };
const HOSE = { n: 2, description: 'צינור קוברה 50 (חבילה=50 מטר) - אומיגה', qty: 5, unit: "יח'", known: [], built: null };
const newPart = (code, des) => ({ PARTNAME: code, PARTDES: des, STATDES: 'פעיל', BUD_SUBCHAPTERNAME: '30', BUD_SUBCHAPTERDES: 'חשמל', BUD_SUBTOPICNAME: '30-10', BUD_SUBTOPICDES: 'כבלים' });
function openRequest(u, missing) {
  D.run("UPDATE pd_part_requests SET status = 'expired' WHERE status = 'open'");
  return Number(D.run("INSERT INTO pd_part_requests (user_id, company, header, items, missing, mode, status, created_at) VALUES (?, 'test11', ?, ?, ?, 'wait', 'open', ?)",
    u.id, JSON.stringify({ project: { code: 'PR1', des: 'אלעד 49 צפון' } }), JSON.stringify(missing.map((m) => ({ ...m, status: 'general' }))), JSON.stringify(missing), D.nowIso()).lastInsertRowid);
}

// 🔒 #312 (10.12.26): מק"ט שהסבב מצא בקטלוג — כינוי ‎tick‎, וחל אוטומטית בקבלה הבאה (כמו קודם; רק תשובה מהקישור דורשת אישור)
test('🔒 #312: מק"ט שנמצא בקטלוג בסבב — נשמר כ-tick וחל בלי אישור', async (t) => {
  H.at(t);
  const u = buyerWorker();
  D.run('DELETE FROM part_aliases');
  priority(t, {
    findPartExact: async () => null,
    searchParts: async (c, des) => (des.includes('N2XY') ? [{ p: newPart('90-10-0051', 'כבל נחושת ירוק N2XY 5X10 Synergy'), score: 3, full: true }] : []),
    newParts: H.Fakes.newParts(() => [newPart('90-10-0051', 'כבל נחושת ירוק N2XY 5X10 Synergy')])
  });
  H.chat(t, u);
  const id = openRequest(u, [CABLE]);
  D.run('UPDATE pd_part_requests SET header = ? WHERE id = ?', JSON.stringify({ supcode: 'S7', project: { code: 'PR1', des: 'אלעד 49 צפון' } }), id);
  await Parts.tick();
  assert.equal(D.get('SELECT source FROM part_aliases').source, 'tick');
  assert.equal(Parts.aliasOf('test11', 'S7', CABLE.description), '90-10-0051');
  assert.equal(Parts.aliasToConfirm('test11', 'S7', CABLE.description), null);
});

test('נפתח מק"ט אחד מתוך שניים — העובד מקבל מיד "נפתחו המק"טים שלא מצאת" והרשימה; כשנפתח גם השני — "להמשיך בדרישה?"', async (t) => {
  H.at(t);                                       // בשעות העבודה — אחרת ההודעה נשמרת לבוקר
  const u = buyerWorker();
  let built = [];
  priority(t, {
    findPartExact: async () => null,
    searchParts: async (c, des) => built.filter((x) => des.includes(x.key)).map((x) => ({ p: x.p, score: 3, full: true })),
    newParts: H.Fakes.newParts(() => built.map((x) => x.p))
  });
  const { wa } = H.chat(t, u);
  const id = openRequest(u, [CABLE, HOSE]);

  built = [{ key: 'N2XY', p: newPart('90-10-0051', 'כבל נחושת ירוק N2XY 5X10 Synergy') }];
  wa.clear();
  assert.deepEqual(await Parts.tick(), { checked: 1, told: 1 });
  let note = wa.texts().join('\n');
  assert.match(note, /נפתחו בפריוריטי המק"טים שלא מצאת/);
  assert.match(note, /כבל נחושת ירוק N2XY 5X10 \(בתוך\) - Synergy — 500 יח' ← \*כבל נחושת ירוק N2XY 5X10 Synergy\* \(90-10-0051\)/);
  assert.match(note, /עוד פריט אחד בבנייה ברכש: צינור קוברה 50/);
  assert.doesNotMatch(note, /להמשיך בדרישת הרכש\?/, 'עוד לא כולם — בלי שאלה');
  assert.equal(D.get('SELECT status FROM pd_part_requests WHERE id = ?', id).status, 'open');

  wa.clear();
  assert.deepEqual(await Parts.tick(), { checked: 1, told: 0 }, 'אותו מק"ט — לא מודיעים שוב');

  built.push({ key: 'קוברה', p: newPart('70-20-0007', 'צינור קוברה 50 חבילה 50 מ\' אומיגה') });
  await Parts.tick();
  note = wa.texts().join('\n');
  assert.match(note, /המק"טים החסרים נבנו בפריוריטי — להלן הרשימה/);
  assert.match(note, /להמשיך בדרישת הרכש\?/);
  assert.equal(D.get('SELECT status FROM pd_part_requests WHERE id = ?', id).status, 'asked');
});

test('זיהוי ב-AI: הרכש ניסחה אחרת ("5*10", בלי היצרן) — ה-AI מזהה שזה אותו פריט; לא בטוח — לא מודיעים', async (t) => {
  H.at(t);                                       // בשעות העבודה — אחרת ההודעה נשמרת לבוקר
  const u = buyerWorker();
  const other = newPart('90-10-0099', 'כבל N2XY 5*16');
  const same = newPart('90-10-0052', 'כבל N2XY 5*10 ממ"ר');
  priority(t, {
    findPartExact: async () => null,
    searchParts: async () => [{ p: other, score: 2 }, { p: same, score: 2 }],
    newParts: H.Fakes.newParts(() => [other, same])
  });
  const asked = [];
  let answer = '90-10-0052';
  H.claude(t, { built: (input) => { asked.push(input); return { code: answer, why: 'אותו כבל, 5X10' }; } });
  const { wa } = H.chat(t, u);

  answer = '';                                    // לא בטוח
  const id1 = openRequest(u, [CABLE]);
  wa.clear();
  assert.deepEqual(await Parts.tick(), { checked: 1, told: 0 });
  assert.equal(wa.texts().length, 0);
  assert.equal(Parts._row(id1).missing[0].built, null, 'ה-AI לא בטוח — גם התאמת המילים לא קובעת');

  // הסבב רואה רק מה שחדש — מק"ט שה-AI לא היה בטוח בו לא חוזר לבד. "נפתח" מהרכש (‎force‎) — חיפוש לפי תיאור
  answer = '90-10-0052';
  await Parts.tick();
  assert.equal(Parts._row(id1).missing[0].built, null, 'סבב רגיל — אין מק"ט חדש מאז');
  await Parts.tick({ force: true });
  assert.equal(Parts._row(id1).missing[0].built.code, '90-10-0052');
  assert.match(wa.texts().join('\n'), /\(90-10-0052\)/);
  assert.equal(asked.at(-1).item.description, CABLE.description);
  assert.deepEqual(asked.at(-1).candidates.map((c) => c.code), ['90-10-0099', '90-10-0052']);
});

test('המייל לרכש: פותחים מק"ט חדש — אין צורך לעדכן; הדף רק למק"ט שכבר קיים', () => {
  const u = buyerWorker();
  D.setSetting('public_url', 'https://mesimon.example');
  try {
    const m = Parts._mailOf(u, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' } }, [{ n: 1, description: 'בטון', qty: 5, unit: 'קוב' }], { name: 'שקמה', email: 'x@example.com' }, { token: 'a'.repeat(36) });
    assert.match(m.text, /פותחים מק"ט חדש בפריוריטי — אין צורך לעדכן אף אחד/);
    assert.match(m.text, /רק כשהמק"ט כבר קיים, או כדי לכתוב לו הערה: https:\/\/mesimon\.example\/parts\.html\?t=a{36}/);
    assert.match(m.html, /אין צורך לעדכן אף אחד/);
  } finally { D.setSetting('public_url', ''); }
});

test('📊 המייל לרכש: אקסל מצורף מימין לשמאל — תיאור ויחידת מידה (דרישת רכש וקבלת סחורה)', () => {
  const u = buyerWorker();
  const list = [{ n: 1, description: 'בטון ב-30', qty: 5, unit: 'קוב' }, { n: 2, description: 'פטיש 500 גר\'', qty: 3 }];
  for (const source of ['demand', 'receipt']) {
    const m = Parts._mailOf(u, { company: 'test11' }, list, { name: 'שקמה', email: 'x@example.com' }, { source });
    const xl = m.attachments.find((f) => /\.xlsx$/.test(f.fileName));
    assert.ok(xl, `אקסל מצורף (${source})`);
    assert.equal(xl.mime, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const raw = xl.buf.toString('utf8');
    assert.match(raw, /rightToLeft="1"/);
    const cells = [...raw.matchAll(/<t xml:space="preserve">([^<]*)<\/t>/g)].map((x) => x[1]);
    assert.deepEqual(cells, ['תיאור', 'יחידת מידה', 'בטון ב-30', 'קוב', 'פטיש 500 גר&apos;', "יח'".replace("'", '&apos;')]);
  }
});

// ---------------------------------------------------------------------------
// 📎 מפרט כקובץ בשאלה "תיאור מדויק" (18.11.26)
// ---------------------------------------------------------------------------

test('📎 מפרט כקובץ: צילום בשאלה "תיאור מדויק" — מספיק, לא נקרא כרשימה; יוצא במייל לרכש ולדרישה כנספח', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  const pr = priority(t, { searchParts: async () => [], readDemand: async (c, prdno) => ({ PRDNO: prdno }) });
  const extractCalls = [];
  hammerAi(t);
  t.mock.method(require('../../../server/priority/purchase-demand')._ai, 'itemsFromFile', async () => { extractCalls.push(1); return { items: [], unrelated: false, question: '' }; });
  const sent = buyer(t);
  const { say } = H.chat(t, u);

  await toItems(say);
  let r = await say('10 שקי מלט, 2 פטישים');
  assert.match(r.text, /צריך תיאור מדויק/);

  r = await say('', { file: H.photo('spec.jpg') });
  assert.match(r.text, /המפרט נקלט ל\*פטיש\*/);
  assert.match(r.text, /• פטיש — 2 יח'/);
  H.assertButtons(r.buttons, ['רק המזוהים ✅', 'לחכות לרכש ⏳', BTN.cancel]);
  assert.equal(extractCalls.length, 0, 'לא נקרא כרשימת פריטים');

  r = await say('רק המזוהים ✅');
  assert.match(r.text, /נפתחה ועברה \*לאישור\*/);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /1\. פטיש — 2 יח' · .* · 📎 מפרט מצורף/);
  // הנספחים: האקסל של המק"טים לבנייה (#400), והמפרט
  assert.equal(sent[0].attachments.length, 2);
  assert.match(sent[0].attachments[0].fileName, /\.xlsx$/);
  assert.match(sent[0].attachments[1].fileName, /^מפרט 1 — פטיש\.jpg$/);
  assert.equal(sent[0].attachments[1].buf.toString(), 'fake image spec.jpg');
  // הדרישה יצאה רק עם המזוהים — המפרט שייך לפריט שמחכה לרכש, ולכן לא נספח שלה
  assert.equal(pr.wrote('attachDemand').filter((w) => /מפרט/.test(w.args[2].description)).length, 0);
  const rec = D.get('SELECT missing FROM pd_part_requests WHERE user_id = ?', u.id);
  const spec = JSON.parse(rec.missing)[0].spec;
  assert.ok(spec?.path && require('node:fs').existsSync(spec.path), 'המפרט נשמר עם הבקשה לרכש (לבנייה מחדש)');
  const v = Parts.forBuyer(D.get('SELECT token FROM pd_part_requests WHERE user_id = ?', u.id).token);
  assert.equal(v.items[0].spec, true);
});

test('📎 מפרט כקובץ: דרישה שיוצאת עם הפריט (אחרי שנבנה) — המפרט נספח בפריוריטי בשם "מפרט — …"', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  const pr = priority(t, { searchParts: async () => [] });
  hammerAi(t);
  buyer(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await say('10 שקי מלט, 2 פטישים');
  await say('', { file: H.photo('spec.pdf') });
  await say(BTN.done);
  await say('לחכות לרכש ⏳');
  const rec = D.get('SELECT id FROM pd_part_requests WHERE user_id = ?', u.id);
  // הרכש סימנה שהפריט קיים — "להמשיך" — "סיום"
  D.run("UPDATE pd_part_requests SET missing = json_set(missing, '$[0].built', json(?)), status = 'asked', asked_at = ? WHERE id = ?",
    JSON.stringify({ code: 'H-5', des: 'פטיש 5 ק"ג', chapter: '20', topic: '20-10' }), D.nowIso(), rec.id);
  let r = await say('כן, להמשיך ✅');
  assert.match(r.text, /פטיש — 2 יח'\n {3}✅ H-5/);
  r = await say(BTN.done);
  assert.match(r.text, /נפתחה ועברה/);
  const spec = pr.wrote('attachDemand').find((w) => /מפרט/.test(w.args[2].description));
  assert.ok(spec, 'המפרט צורף לדרישה');
  assert.equal(spec.args[2].description, 'מפרט — פטיש');
});

// סקירה לילית 23.11: בשאלה "איך להמשיך?" (שלב ‎parts_mode‎) העובד הוסיף פריט ("עצר מים מתכתי … K160"),
// שינה כמות ("תשנה את הכמות ל 20 יחידה") או שלח צילום — והדרישה הושהתה ("לא נשלחה — עברתי לבקשה החדשה").
// עכשיו: תיקון / תוספת / קובץ חוזרים לרשימה ומעדכנים אותה; התשובות לשאלה עצמה — כמו קודם.
test('מק"טים לבנייה: תיקון או פריט נוסף בשאלה "איך להמשיך?" — הרשימה מתעדכנת, והדרישה לא נזנחת', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  const pr = priority(t);
  let calls = 0;
  H.claude(t, {
    edit: () => {
      calls += 1;
      if (calls === 1) return { action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }, { description: 'בטון', qty: 5, unit: 'קוב', note: 'לתקרה' }], updates: [], removes: [], question: '' };
      if (calls === 2) return { action: 'edit', adds: [], updates: [{ line: 1, qty: 20 }], removes: [], question: '' };
      return { action: 'add', adds: [{ description: 'שק מלט', qty: 3, unit: 'שק', note: '' }], updates: [], removes: [], question: '' };
    },
    match: (input) => ({
      results: input.items.map((it) => (it.description === 'בטון'
        ? { line: it.line, kind: 'close', codes: ['C-30', 'C-40'], chapter: '20', topic: '20-10', why: '' }
        : { line: it.line, kind: 'exact', codes: [it.candidates[0]?.code ?? ''], chapter: '20', topic: '20-10', why: '' }))
    })
  });
  buyer(t);
  const { say } = H.chat(t, u);
  await toMissing(say);
  let r = await say(BTN.done);
  H.assertButtons(r.buttons, ['רק המזוהים ✅', 'לחכות לרכש ⏳', BTN.cancel]);

  r = await say('תשנה את הכמות של המלט ל 20 יחידה');
  assert.doesNotMatch(r.text, /לא נשלחה/);
  assert.match(r.text, /✏️ שורה 1: שק מלט — 20 שק/);
  H.assertButtons(r.buttons, [BTN.done, BTN.cancel]);

  r = await say('עוד 3 שקי מלט');
  assert.match(r.text, /➕ נוסף פריט אחד/);
  r = await say(BTN.done);
  H.assertButtons(r.buttons, ['רק המזוהים ✅', 'לחכות לרכש ⏳', BTN.cancel]);

  // "שורה 2 — 7" — עריכה ישירה, גם מהשאלה
  r = await say('שורה 2 כמות 7');
  assert.match(r.text, /בטון — 7 קוב/);
  assert.deepEqual(pr.writes, []);
});

// ---------------------------------------------------------------------------
// 📍 לאיזה חלק בפרויקט? — תתי הפרקים של הפרויקט (בניינים, חניון משותף…), המשאב מתחתיו (24.11.26)
// ---------------------------------------------------------------------------

const PARTS = [
  { chapter: '210', chapterDes: 'מבנה A', topics: [{ topic: '210-10', topicDes: 'בטון' }, { topic: '210-20', topicDes: 'שלד' }] },
  { chapter: '220', chapterDes: 'מבנה B', topics: [{ topic: '220-10', topicDes: 'בטון' }, { topic: '220-20', topicDes: 'שלד' }] },
  { chapter: '230', chapterDes: 'חניון משותף', topics: [{ topic: '230-10', topicDes: 'בטון' }, { topic: '230-20', topicDes: 'שלד' }] }
];
/** ה-AI: "שק מלט" — זהה בקטלוג (M-1, משאב "שלד" של החלק שנבחר) */
function partsAi(t, { adds = [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }], chapter = null } = {}) {
  return H.claude(t, {
    edit: () => ({ action: 'add', adds, updates: [], removes: [], question: '' }),
    match: (input) => ({ results: input.items.map((it) => {
      const ch = chapter ?? input.pairs[0]?.chapter ?? '';
      return { line: it.line, kind: 'exact', codes: ['M-1'], chapter: ch, topic: ch ? `${ch}-20` : '', why: '' };
    }) })
  });
}

test('📍 לאיזה חלק בפרויקט? — אחרי המק"ט (06.12.26); תתי הפרקים כפי שהם (גם חניון); השורות על תת הפרק והמשאב שמתחתיו; הבחירה נשמרת', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  const pr = priority(t, { projectChapters: async (c, proj) => (proj === 'PR1' ? PARTS : []) });
  partsAi(t);
  const { say } = H.chat(t, u);

  let r = await say('דרישת רכש');
  r = await say('אלעד 49 צפון');
  assert.doesNotMatch(r.text, /לאיזה חלק/, 'קודם המק"ט');
  assert.match(r.text, /איזו דרישה\?/);
  r = await say('אתרי');
  assert.match(r.text, /מה צריך\?/);
  r = await say('10 שקי מלט');
  assert.match(r.text, /לאיזה חלק בפרויקט\?/);
  assert.doesNotMatch(r.text, /לאיזה בניין/);
  assert.match(r.text, /• מבנה A \(210\)\n• מבנה B \(220\)\n• חניון משותף \(230\)/);
  assert.match(r.text, /שורה לחלק אחר — "שורה 3 — חניון"/);
  H.assertButtons(r.buttons, ['מבנה A', 'מבנה B', 'חניון משותף']);
  r = await say('חניון משותף');
  // 🧾 שני משאבים מתחת לתת הפרק (חלק בכרטיס הפרויקט, עם משאבים משלו) — העובד בוחר, וההצעה של הבוט ראשונה
  assert.match(r.text, /📍 חלק בפרויקט: \*חניון משותף\* \(230\)/);
  assert.match(r.text, /לאיזה משאב\?\* — \*שק מלט\* \(M-1\) · חניון משותף/);
  assert.match(r.text, /← ההצעה שלי/);
  assert.equal(r.buttons.length, 2);
  r = await say('שלד');
  assert.match(r.text, /✅ M-1 שק מלט · חניון משותף \/ שלד/);
  await say(BTN.done);
  assert.deepEqual(pr.wrote('addDemandLine')[0].args[2], { part: 'M-1', qty: 10, chapter: '230', topic: '230-20' });

  // הפעם הבאה — הפרויקט מהבחירה האחרונה, בלי שאלה (13.12.26); תת הפרק נשאל שוב, הבחירה האחרונה — הכפתור הראשון
  r = await say('דרישת רכש');
  assert.match(r.text, /פרויקט: \*אלעד 49 צפון\* \(PR1\) — הבחירה האחרונה שלך/);
  assert.match(r.text, /מה צריך\?/);
  r = await say('10 שקי מלט');
  assert.match(r.text, /לאיזה חלק בפרויקט\?/);
  assert.match(r.text, /• חניון משותף \(230\) ← הבחירה האחרונה שלך/);
  H.assertButtons(r.buttons, ['חניון משותף', 'מבנה A', 'מבנה B']);
  // המשאב שנבחר לשק מלט בפרויקט — נזכר (באותו שם, בתת הפרק החדש), בלי שאלה
  r = await say('מבנה A');
  assert.match(r.text, /📍 חלק בפרויקט: \*מבנה A\* \(210\)/);
  assert.doesNotMatch(r.text, /לאיזה משאב/);
  assert.match(r.text, /✅ M-1 שק מלט · מבנה A \/ שלד/);
});

test('📍 הבקשה גוברת: "דרישת רכש — 10 שקי מלט לחניון" — החלק נבחר לבד, בלי שאלה', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  Prefs.set(u.id, 'test11', 'buildings', { PR1: '210' });
  const pr = priority(t, { projectChapters: async () => PARTS });
  partsAi(t, { chapter: '230' });
  const { say } = H.chat(t, u);
  let r = await say('דרישת רכש — 10 שקי מלט לחניון');
  assert.doesNotMatch(r.text, /לאיזה פרויקט|לאיזה חלק/);
  assert.match(r.text, /לאיזה משאב\?/);
  r = await say('כן');                          // כן = ההצעה של הבוט
  assert.match(r.text, /📍 חלק בפרויקט: \*חניון משותף\* \(230\) — לפי הבקשה/);
  assert.match(r.text, /✅ M-1 שק מלט · חניון משותף \/ שלד/);
  await say(BTN.done);
  assert.equal(pr.wrote('addDemandLine')[0].args[2].chapter, '230');
});

test('📍 "שורה 2 — חניון": שורה אחת לחלק אחר, ושאר הדרישה נשארת על החלק שנבחר', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  Prefs.set(u.id, 'test11', 'buildings', { PR1: '210' });
  const pr = priority(t, { projectChapters: async () => PARTS });
  partsAi(t, { adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }, { description: 'שק מלט', qty: 4, unit: 'שק', note: '' }] });
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  let r = await say('אלעד 49 צפון');
  r = await say('מבנה A');
  assert.match(r.text, /📍 חלק בפרויקט: \*מבנה A\* \(210\)/);
  r = await say('10 שקי מלט, ועוד 4');
  assert.match(r.text, /לאיזה משאב\?/);
  r = await say('שלד');                         // שורה 2 — אותו מק"ט: אותה בחירה, בלי שאלה נוספת
  assert.doesNotMatch(r.text, /לאיזה משאב/);
  r = await say('שורה 2 — חניון');
  assert.match(r.text, /📍 שורה 2 \(שק מלט\) ← \*חניון משותף\*/);
  assert.match(r.text, /\*1\.\* שק מלט — 10 שק\n {3}✅ M-1 שק מלט · מבנה A \/ שלד/);
  assert.match(r.text, /\*2\.\* שק מלט — 4 שק\n {3}✅ M-1 שק מלט · חניון משותף \/ שלד/);
  await say(BTN.done);
  assert.deepEqual(pr.wrote('addDemandLine').map((w) => [w.args[2].chapter, w.args[2].topic]), [['210', '210-20'], ['230', '230-20']]);
  // "שורה 1 — 20" — עדיין כמות, לא חלק
});

test('🧾 הסדר (06.12.26): פרויקט מהבקשה ("לנהריה") ← מק"ט ← תת פרק ← משאב: יותר מ-3 משאבים — שם המשאב בשפה חופשית', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  const MANY = [{ chapter: '310', chapterDes: 'מבנה 1', topics: [{ topic: '310-10', topicDes: 'בטון' }, { topic: '310-20', topicDes: 'שלד' },
    { topic: '310-30', topicDes: 'חשמל' }, { topic: '310-40', topicDes: 'אינסטלציה' }] }, { chapter: '320', chapterDes: 'מבנה 2', topics: [] }];
  const pr = priority(t, { projectChapters: async (c, proj) => (proj === 'PR2' ? MANY : []) });
  partsAi(t, { chapter: '310' });
  const { say } = H.chat(t, u);
  let r = await say('דרישת רכש לנהריה');
  assert.doesNotMatch(r.text, /לאיזה פרויקט/, 'הפרויקט — מהבקשה');
  assert.match(r.text, /מה צריך\?/);
  assert.match(r.text, /פרויקט: \*נהריה מגרש 12\* \(PR2\)/);
  r = await say('10 שקי מלט');
  assert.match(r.text, /לאיזה חלק בפרויקט\?/);
  r = await say(BTN.done);                      // סיום לפני שבחר חלק — לא נשלח
  assert.match(r.text, /לאיזה חלק בפרויקט\?/);
  r = await say('מבנה 1');
  assert.match(r.text, /לאיזה משאב\?/);
  assert.match(r.text, /• אינסטלציה \(310-40\)/);
  assert.match(r.text, /או כתבו את שם המשאב/);
  assert.equal(r.buttons.length, 3);
  r = await say(BTN.done);                      // סיום לפני שבחר — לא נשלח
  assert.match(r.text, /לאיזה משאב\?/);
  r = await say('גגות');
  assert.match(r.text, /לא מצאתי משאב כזה מתחת למבנה 1/);
  r = await say('אינסטלציה');
  assert.match(r.text, /🧾 שק מלט ← \*אינסטלציה\* \(310-40\)/);
  assert.match(r.text, /✅ M-1 שק מלט · מבנה 1 \/ אינסטלציה/);
  await say(BTN.done);
  assert.deepEqual(pr.wrote('addDemandLine')[0].args[2], { part: 'M-1', qty: 10, chapter: '310', topic: '310-40' });
});

test('📋 הרשימות — פעם אחת מפריוריטי; פרויקט או תת פרק חדש שאינו ברשימה השמורה — מפריוריטי מיד, ונמצא', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  const box = { projects: [...PROJECTS], parts: [PARTS[0], PARTS[1]], pn: 0, cn: 0 };
  priority(t, { projects: async () => { box.pn += 1; return box.projects; }, projectChapters: async () => { box.cn += 1; return box.parts; } });
  partsAi(t);
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  await say('אלעד 49 צפון');
  await say(BTN.cancel);
  await say('דרישת רכש');
  let r = await say('אלעד 49 צפון');
  assert.equal(box.pn, 1, 'הפרויקטים — פעם אחת');
  assert.equal(box.cn, 1, 'תתי הפרקים — פעם אחת');
  // תת פרק חדש בפריוריטי
  box.parts = PARTS;
  t.mock.timers.tick(61000);
  await say('אתרי');
  r = await say('10 שקי מלט');
  assert.match(r.text, /לאיזה חלק בפרויקט\?/);
  r = await say('חניון משותף');
  assert.match(r.text, /📍 חלק בפרויקט: \*חניון משותף\* \(230\)/);
  assert.equal(box.cn, 2);
  await say(BTN.cancel);
  // פרויקט חדש בפריוריטי
  box.projects = [...PROJECTS, { code: 'PR3', des: 'מבואות חיפה 207' }];
  box.parts = [];
  await say('דרישת רכש');
  r = await say('מבואות חיפה 207');
  assert.match(r.text, /פרויקט: \*מבואות חיפה 207\* \(PR3\)/);
  assert.equal(box.pn, 2);
});

test('📋 אין תתי פרקים בכרטיס הפרויקט — האזורים מ"רשימת מרכזי רווח" (תת פרק = אזור בפרויקט); המשאב — מכרטיס הפריט, בלי שאלה (06.12.26)', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  const Reports = require('../../../server/integrations/priority-reports');
  const row = (des, code) => `<tr><td></td><td></td><td>${des}</td><td>${code}</td></tr>`;
  // אזורים (קוד באות, בלי משאבים) + "כללי"; תתי פרקים ישנים לפי מקצוע — עם משאבים, או בלי (21) — לא אזורים
  const chapters = [['שלד', '20'], ['מבנים יבילים', '21'], ['כללי', '101'], ['מבנה A', 'S0'], ['מבנה B', 'S11'], ['מבנה C', 'S19'],
    ['חניון משותף', 'P1'], ['חניון למבנה', 'P2'], ['מסחרי B1', 'M1'], ['מבנה משרדים', 'O2'], ['ביסוס', 'B1'], ['פיתוח', 'G1']];
  const html = '<table><tr><th>תאור עץ מרכזי רווח</th><th>קוד עץ מרכזי רווח</th><th>תאור מרכז רווח</th><th>מרכז רווח</th></tr>'
    + '<tr><td>חתך: 3</td></tr>' + chapters.map(([d, c]) => row(d, c)).join('')
    + '<tr><td>חתך: 4</td></tr>' + row('בטון', '20-10') + row('תבניות', '20-30') + '</table>';
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => {
    if (name === 'PROFITCENTERS') return { html, empty: false };
    throw new Error('לא בבדיקה');
  });
  t.mock.method(console, 'error', () => {});
  // בקבלות של PR1 — אזורים (P1, S0): הפרויקט עובד לפי אזורים
  const gl = (ch) => ({ PARTNAME: 'X-1', PDES: 'פריט', BUD_SUBCHAPTERNAME: ch, BUD_SUBTOPICNAME: '20-10' });
  const pr = priority(t, { projectChapters: async () => null,
    receiptLines: async () => [{ DOC: 2, DOCNO: 'GR2', PROJDOCNO: 'PR1', lines: [gl('S0'), gl('S0'), gl('101')] }, { DOC: 1, DOCNO: 'GR1', PROJDOCNO: 'PR1', lines: [gl('P1')] }] });
  H.claude(t, {
    edit: () => ({ action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }], updates: [], removes: [], question: '' }),
    match: (input) => ({ results: input.items.map((it) => ({ line: it.line, kind: 'exact', codes: ['M-1'], chapter: '', topic: '', why: '' })) })
  });
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  let r = await say('אלעד 49 צפון');
  assert.doesNotMatch(r.text, /לאיזה אזור/, 'קודם המק"ט');
  r = await say('10 שקי מלט');
  assert.match(r.text, /לאיזה אזור בפרויקט\?\* \(תת פרק\)/);
  assert.doesNotMatch(r.text, /• מבנה C/, '10 אזורים — לא כל הרשימה');
  assert.match(r.text, /כתבו את שם האזור במילים שלכם/);
  H.assertButtons(r.buttons, ['מבנה A', 'חניון משותף'], 'הכפתורים — האזורים שבשימוש בפרויקט, הנפוץ קודם');
  r = await say('חניון');                        // שתי התאמות — כפתורים
  assert.match(r.text, /לאיזה מהם\?/);
  H.assertButtons(r.buttons, ['חניון משותף', 'חניון למבנה']);
  r = await say('חניון משותף');
  assert.match(r.text, /📍 אזור בפרויקט: \*חניון משותף\* \(P1\)/);
  // המשאב — מכרטיס הפריט (שק מלט בקטלוג — 20-10), בלי שאלה; רק תת הפרק משתנה
  assert.doesNotMatch(r.text, /לאיזה משאב/);
  assert.match(r.text, /✅ M-1 שק מלט · חניון משותף \/ /);
  await say(BTN.done);
  assert.deepEqual(pr.wrote('addDemandLine')[0].args[2], { part: 'M-1', qty: 10, chapter: 'P1', topic: '20-10' });
  // בפעם הבאה — האזור האחרון בפרויקט הוא הכפתור הראשון
  await say('דרישת רכש');
  await say('אלעד 49 צפון');
  r = await say('10 שקי מלט');
  assert.equal(r.buttons[0], 'חניון משותף');
});

test('📍 פרויקט שלא עובד לפי אזורים (בקבלות שלו — "200 בדק"): בלי שאלה, תת הפרק שלו; פרויקט חדש — הקידוד של הפריט', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  const Reports = require('../../../server/integrations/priority-reports');
  const row = (des, code) => `<tr><td></td><td></td><td>${des}</td><td>${code}</td></tr>`;
  const html = '<table><tr><th>תאור עץ מרכזי רווח</th><th>קוד עץ מרכזי רווח</th><th>תאור מרכז רווח</th><th>מרכז רווח</th></tr>'
    + '<tr><td>חתך: 3</td></tr>' + row('שלד', '20') + row('כללי', '101') + row('בדק', '200') + row('מבנה A', 'S0') + row('חניון משותף', 'P1')
    + '<tr><td>חתך: 4</td></tr>' + row('בטון', '20-10') + row('אינסטלציה', '200-07') + row('חשמל', '200-10') + '</table>';
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => { if (name === 'PROFITCENTERS') return { html, empty: false }; throw new Error('לא בבדיקה'); });
  t.mock.method(console, 'error', () => {});
  const gl = (ch, tp) => ({ PARTNAME: 'X-1', PDES: 'פריט', BUD_SUBCHAPTERNAME: ch, BUD_SUBCHAPTERDES: '', BUD_SUBTOPICNAME: tp });
  const pr = priority(t, { projectChapters: async () => null,
    receiptLines: async () => [{ DOC: 1, DOCNO: 'GR1', PROJDOCNO: 'PR2', lines: [gl('200', '200-07'), gl('200', '200-07'), gl('101', '98-10')] }] });
  H.claude(t, {
    edit: () => ({ action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }], updates: [], removes: [], question: '' }),
    match: (input) => ({ results: input.items.map((it) => ({ line: it.line, kind: 'exact', codes: ['M-1'], chapter: '', topic: '', why: '' })) })
  });
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  let r = await say('נהריה מגרש 12');
  assert.doesNotMatch(r.text, /לאיזה אזור/);
  assert.match(r.text, /📍 תת פרק: \*בדק\* \(200\) — כמו בקבלות של הפרויקט/);
  r = await say('10 שקי מלט');
  // 200 — אזור, לא מקצוע: המשאב מכרטיס הפריט, בלי שאלה (06.12.26)
  assert.doesNotMatch(r.text, /לאיזה משאב/);
  assert.match(r.text, /✅ M-1 שק מלט · בדק \/ /);
  // לשנות — "תת פרק …"
  r = await say('תת פרק כללי');
  assert.match(r.text, /📍 תת פרק: \*כללי\* \(101\)/);
  await say('תת פרק בדק');
  await say(BTN.done);
  assert.deepEqual(pr.wrote('addDemandLine')[0].args[2], { part: 'M-1', qty: 10, chapter: '200', topic: '20-10' });

  // פרויקט בלי קבלות (חדש) — בלי שאלה, והשורה על הקידוד של הפריט, כמו קודם
  await say('דרישת רכש');
  r = await say('פרויקט אלעד 49 צפון');
  assert.doesNotMatch(r.text, /לאיזה אזור|📍/);
  r = await say('10 שקי מלט');
  assert.doesNotMatch(r.text, /לאיזה משאב/);
  await say(BTN.done);
  assert.deepEqual(pr.wrote('addDemandLine')[1].args[2], { part: 'M-1', qty: 10, chapter: '20', topic: '20-10' });
});

test('📍 פרויקט שהוחלף — השורות עוברות לתת הפרק של הפרויקט החדש, לא נשארות על הישן (PD26000085, 16.12.26)', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  const Reports = require('../../../server/integrations/priority-reports');
  const row = (des, code) => `<tr><td></td><td></td><td>${des}</td><td>${code}</td></tr>`;
  const html = '<table><tr><th>תאור עץ מרכזי רווח</th><th>קוד עץ מרכזי רווח</th><th>תאור מרכז רווח</th><th>מרכז רווח</th></tr>'
    + '<tr><td>חתך: 3</td></tr>' + row('שלד', '20') + row('כללי', '101') + row('מטה', '150') + '<tr><td>חתך: 4</td></tr>' + row('בטון', '20-10') + '</table>';
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => { if (name === 'PROFITCENTERS') return { html, empty: false }; throw new Error('לא בבדיקה'); });
  t.mock.method(console, 'error', () => {});
  const gl = (ch, tp) => ({ PARTNAME: 'X-1', PDES: 'פריט', BUD_SUBCHAPTERNAME: ch, BUD_SUBCHAPTERDES: '', BUD_SUBTOPICNAME: tp });
  const pr = priority(t, { projectChapters: async () => null,
    receiptLines: async () => [{ DOC: 1, DOCNO: 'GR1', PROJDOCNO: 'PR2', lines: [gl('150', '98-10')] }, { DOC: 2, DOCNO: 'GR2', PROJDOCNO: 'PR1', lines: [gl('101', '98-10')] }] });
  H.claude(t, {
    edit: () => ({ action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }], updates: [], removes: [], question: '' }),
    match: (input) => ({ results: input.items.map((it) => ({ line: it.line, kind: 'exact', codes: ['M-1'], chapter: '', topic: '', why: '' })) })
  });
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  await say('נהריה מגרש 12');
  let r = await say('10 שקי מלט');
  assert.match(r.text, /📍 תת פרק: \*מטה\* \(150\)/);
  assert.match(r.text, /✅ M-1 שק מלט · מטה \/ /);
  r = await say('פרויקט אלעד 49 צפון');
  assert.match(r.text, /📍 תת פרק: \*כללי\* \(101\)/);
  assert.match(r.text, /✅ M-1 שק מלט · כללי \/ /, 'השורה על תת הפרק של הפרויקט החדש');
  assert.doesNotMatch(r.text, /מטה/);
  await say(BTN.done);
  assert.deepEqual(pr.wrote('addDemandLine')[0].args[2], { part: 'M-1', qty: 10, chapter: '101', topic: '20-10' });
});

test('📁 הבקשה מתאימה לכמה פרויקטים ("לאלעד סנטר") — שאלה ביניהם, לא הבחירה האחרונה מפרויקט אחר (16.12.26)', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const projects = [{ code: 'PR1', des: 'אלעד סנטר מגרש 49 דרום' }, { code: 'PR2', des: 'אלעד סנטר מגרש 50' }, { code: 'PR3', des: 'מטה- כללי' }, { code: 'PR4', des: 'נהריה' }];
  priority(t, { projects: async () => projects });
  ai(t);
  Prefs.remember(u.id, { company: 'test11', project: projects[2], warehouse: 'Main' });
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  const { say } = H.chat(t, u);
  let r = await say('דרישת רכש, גנרטור KVA 150 לאלעד סנטר');
  assert.match(r.text, /לאיזה מהם\?/);
  assert.doesNotMatch(r.text, /פרויקט: \*מטה/);
  H.assertButtons(r.buttons, ['אלעד סנטר מגרש 49 ד…', 'אלעד סנטר מגרש 50', BTN.cancel]);
  await say('אלעד סנטר מגרש 50');
  const PD = require('../../../server/priority/purchase-demand');
  assert.equal(PD._load(u.id).project.code, 'PR2');

  // הבחירה האחרונה היא אחד מהם — היא, בלי שאלה
  await say(BTN.cancel);
  Prefs.remember(u.id, { company: 'test11', project: projects[0], warehouse: 'Main' });
  r = await say('דרישת רכש לאלעד סנטר');
  assert.doesNotMatch(r.text, /לאיזה מהם/);
  assert.equal(PD._load(u.id).project.code, 'PR1');
});

test('📍 חלק אחד בפרויקט — בלי שאלה; בלי תתי פרקים — כמו קודם', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t, { projectChapters: async (c, proj) => (proj === 'PR1' ? [PARTS[0]] : []) });
  ai(t);
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  let r = await say('אלעד 49 צפון');
  assert.doesNotMatch(r.text, /לאיזה חלק/);
  r = await say('אתרי');
  assert.match(r.text, /📍 חלק בפרויקט: \*מבנה A\* \(210\) — היחיד בפרויקט/);
  r = await say('פרויקט נהריה');
  assert.doesNotMatch(r.text, /חלק בפרויקט/);
});

test('📍 אין משאב מתאים מתחת לתת הפרק — העובד לא נתקע (הקידוד של הפריט), ומנהל המערכת מקבל התראה', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  const admin = require('../../helpers/db').user({ role: 'admin', full_name: 'מנהל' });
  const pr = priority(t, { projectChapters: async () => [{ chapter: '210', chapterDes: 'מבנה A', topics: [{ topic: '210-90', topicDes: 'חשמל' }] }] });
  H.claude(t, {
    edit: () => ({ action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }], updates: [], removes: [], question: '' }),
    match: (input) => ({ results: input.items.map((it) => ({ line: it.line, kind: 'exact', codes: ['M-1'], chapter: '', topic: '', why: '' })) })
  });
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  await say('אלעד 49 צפון');
  await say('אתרי');
  const r = await say('10 שקי מלט');
  assert.match(r.text, /✅ M-1 שק מלט · שלד \/ בטון/);
  await say(BTN.done);
  assert.deepEqual(pr.wrote('addDemandLine')[0].args[2], { part: 'M-1', qty: 10, chapter: '20', topic: '20-10' });
  const n = D.get("SELECT title, body FROM notifications WHERE target_id = ? AND title LIKE '%אין משאב מתאים%' ORDER BY id DESC", admin.id);
  assert.ok(n, 'התראה למנהל');
  assert.match(n.title, /מתחת לתת הפרק מבנה A/);
  assert.match(n.body, /פריט: שק מלט \(M-1/);
  assert.match(n.body, /המשאבים מתחת לתת הפרק: 210-90 חשמל/);
});

// סקירה לילית 24.11: דרישה שמורה (מושהית) ירדה כשהעובד ביקש להמשיך בה במילים שלו — "תשלח את זה כדרישת רכש",
// "אתה יכול להוציא את דרישת הרכש", "איך להמשיך?" ("לא נשלחה — עברתי לבקשה החדשה"). עכשיו — ממשיכים בה.
test('דרישה שמורה: "תשלח את זה כדרישת רכש" / "להוציא את הדרישה" / "איך להמשיך?" — ממשיכים בה, לא נזרקת', async (t) => {
  H.companies(t, 'test11');
  const PD = require('../../../server/priority/purchase-demand');
  for (const ask of ['תשלח את זה כדרישת רכש', 'מבחינתי אתה יכול להוציא את דרישת הרכש', 'איך להמשיך?']) {
    const u = buyerWorker();
    priority(t);
    ai(t);
    const { say } = H.chat(t, u);
    await toItems(say);
    await toReview(say);
    // הדרישה מושהית (כמו אחרי בקשה אחרת / 15 דקות)
    const s = PD._load(u.id);
    PD._pause(u.id);
    assert.equal(PD.active(u.id), false);
    assert.ok(PD.opens(ask, u.id), 'opens: ' + ask);
    assert.equal(s.items.length, 2);
    const r = await say(ask);
    assert.match(r.text, /ממשיכים בדרישת הרכש/, ask);
    assert.match(r.text, /דרישת רכש — 2 פריטים/, ask);
    assert.doesNotMatch(r.text, /לא נשלחה/, ask);
  }
});

// סקירה לילית 24.11: בשאלה "התכוונת ל…" פקודות הפכו לתיאור של הפריט — "סיים" / "תסיים הכל" / "רכישת רכש"
// (במקום "דרישת רכש") החליפו את התיאור, ו"תבטל ותבדוק לי גלגל …" נשמר כתיאור עם "תבטל ותבדוק לי".
test('"התכוונת ל…": "סיים", "תסיים הכל", "רכישת רכש" ושאלה — לא תיאור; "תבטל ותבדוק לי X" — X בלבד', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  let r = await say('10 שקי מלט, 5 קוב בטון לתקרה');
  assert.match(r.text, /התכוונת ל/);
  for (const cmd of ['סיים', 'תסיים הכל', 'רכישת רכש', 'מה לא מובן בתסיים הכל?']) {
    r = await say(cmd);
    assert.match(r.text, /קודם — \*בטון\*/, cmd);
    assert.doesNotMatch(r.text, /✏️|🆕 \*(סיים|תסיים|רכישת)/, cmd);
  }
  r = await say('תבטל ותבדוק לי בטון ב-30 מיוחד');
  assert.match(r.text, /בטון ב-30 מיוחד/);
  assert.doesNotMatch(r.text, /תבטל|תבדוק/);
});

// רעיון מסקירה 24.11 (נבנה 24.11): עובד מנה פריטים בשיחה רגילה ("3 סנני מים", "צינור 6 מ"מ 10 מטרים"), הבוט ענה
// "לפתוח דרישת רכש? כתוב 'דרישת רכש'" — ו"דרישת רכש" נפתחה ריקה. עכשיו: מה שנכתב בשעה האחרונה, שהבוט הציע עליו
// דרישת רכש (ואחרי הדרישה הקודמת), נכנס לדרישה כשהיא נפתחת, והעובד רואה מה נכנס.
test('פריטים שנמנו בשיחה רגילה לפני "דרישת רכש" — נכנסים לדרישה כשהיא נפתחת', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  const seen = [];
  H.claude(t, {
    edit: (input) => { seen.push(JSON.stringify(input)); return { action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }], updates: [], removes: [], question: '' }; },
    match: (input) => ({ results: input.items.map((it) => ({ line: it.line, kind: 'exact', codes: [it.candidates[0]?.code ?? ''], chapter: '20', topic: '20-10', why: '' })) })
  });
  const { say } = H.chat(t, u);
  // דרישה קודמת שבוטלה — מקבעת פרויקט / מחסן / סוג, ומה שנכתב לפניה לא נלקח
  await toItems(say);
  await say(BTN.cancel);
  const { D: Db } = require('../../helpers/db');
  const row = (text, reply) => Db.run("INSERT INTO wa_log (at, channel, user_id, text, action, status, reply) VALUES (?, 'private', ?, ?, 'other', 'unclear', ?)",
    new Date().toISOString(), u.id, text, reply);
  row('10 שקי מלט', 'קיבלתי 👍 לפתוח דרישת רכש? כתוב "דרישת רכש".');
  row('מה השעה?', 'עכשיו 10:00');
  let r = await say('דרישת רכש');
  assert.match(r.text, /לאיזה פרויקט/, 'קודם הפרויקט');
  // סוג הדרישה כבר זכור — אחרי הפרויקט ישר לפריטים, ומה שנכתב קודם נכנס
  r = await say('אלעד 49 צפון');
  assert.match(r.text, /הכנסתי לדרישה את מה שכתבת קודם/);
  assert.match(r.text, /שק מלט — 10 שק/);
  assert.equal(seen.length, 1);
  assert.match(seen[0], /10 שקי מלט/);
  assert.doesNotMatch(seen[0], /מה השעה/);

  // אחרי שנכנסו — "דרישת רכש" חדשה לא מכניסה אותם שוב
  await say(BTN.cancel);
  await say('דרישת רכש');
  const r2 = await say('אלעד 49 צפון');
  assert.doesNotMatch(r2.text, /הכנסתי לדרישה/);
  assert.equal(seen.length, 1);
});

test('פער 1+2 (25.11.26): פריט חסר ← הודעה מיד בבוט למנהלת הרכש; היא כותבת "נפתח" ← בדיקה מיידית ← העובד מעודכן', async (t) => {
  const u = buyerWorker();
  phoneSeq += 1;
  const ruti = H.worker({ full_name: 'רותי רכש', phone: `97258${String(3000000 + phoneSeq)}`, email: `ruti-${process.hrtime.bigint()}@test.local` });
  H.at(t);
  H.companies(t, 'test11');
  const B77 = part('C-77', 'בטון מובא ב-30 לתקרות');
  let built = false;
  priority(t, {
    searchParts: async (c, des) => (/בטון/.test(des) ? [B30, B40, ...(built ? [B77] : [])].map((p) => ({ p, score: 1 })) : []),
    newParts: H.Fakes.newParts(() => [B30, B40, ...(built ? [B77] : [])]),
    partByCode: async (c, code) => (code === 'C-77' ? B77 : null)
  });
  ai(t);
  t.mock.method(Settings, 'defaults', () => ({ ...Settings.DEFAULTS, buyerUserId: ruti.id }));
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async () => ({}));
  const { say, wa } = H.chat(t, u);

  await toMissing(say);
  const toRuti = wa.calls.filter((c) => JSON.stringify(c.body ?? '').includes(ruti.phone)).map((c) => c.body?.message ?? '').join('\n');
  assert.match(toRuti, /פותח דרישת רכש — חסר מק"ט אחד/);
  assert.match(toRuti, /1\. בטון — 5 קוב/);
  assert.match(toRuti, /כתבי כאן \*נפתח\*/);

  // רק הבקשה של הבדיקה הזו פתוחה
  D.run("UPDATE pd_part_requests SET status = 'expired' WHERE user_id != ?", u.id);
  const R = H.chat(t, ruti);
  let r = await R.say('נפתח');
  assert.match(r.text, /עוד לא מצאתי בקטלוג מק"ט חדש ל: בטון/);
  built = true;
  r = await R.say('נפתח');
  assert.match(r.text, /עובד אחד עודכן/);
  assert.match(R.wa.texts().join('\n'), /בטון — 5 קוב ← \*בטון מובא ב-30 לתקרות\* \(C-77\)/, 'העובד קיבל את ההודעה');
  // מי שאינו מנהלת הרכש — "נפתח" לא בודק כלום
  assert.equal(await Parts.builtCommand(u.id, 'נפתח'), null);
});

// ---------------------------------------------------------------------------
// סקירה 26.11.26 (מתן): צילום "אני צריך כזה" בשאלת "התכוונת ל…", ושאלת "התכוונת ל'משקוף'?" של ה-AI
// ---------------------------------------------------------------------------

const BAR = part('150-40-002', 'בר מים');
const pdLoad = (id) => require('../../../server/priority/purchase-demand')._load(id);

/** "מתקן מים" ← לא בקטלוג; הקרוב: "בר מים". ‎fromPhoto‎ — מה ה-AI "קורא" בצילום */
function waterAi(t, { fromPhoto = [{ description: 'מתקן מים', qty: 1, unit: "יח'", note: '' }], calls = {} } = {}) {
  calls.items = 0;
  return H.claude(t, {
    edit: () => ({ action: 'add', adds: [{ description: 'מתקן מים', qty: 1, unit: "יח'", note: '' }], updates: [], removes: [], question: '' }),
    items: () => { calls.items += 1; return { items: fromPhoto, unrelated: false, question: '' }; },
    match: (input) => ({ results: input.items.map((it) => ({ line: it.line, kind: 'close', codes: ['150-40-002'], chapter: '20', topic: '20-10', why: '' })) }),
    detail: (input) => ({ results: input.items.map((x) => ({ line: x.line, specific: false, question: 'איזה מתקן מים?' })) })
  });
}
const waterPriority = (t) => priority(t, { searchParts: async (c, des) => (/מים/.test(des) ? [{ p: BAR, score: 1 }] : []) });

test('צילום "אני צריך כזה" בשאלת "התכוונת ל…": מפרט לפריט ששאלנו עליו — לא פריט כפול', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  waterPriority(t);
  const calls = {};
  waterAi(t, { calls });
  const { say } = H.chat(t, u);
  await toItems(say);

  let r = await say('מתקן מים');
  assert.match(r.text, /מתקן מים\* — 1 יח'/);
  H.assertButtons(r.buttons, ['בר מים', 'שלח לבנייה לרכש 🆕']);

  r = await say('אני צריך כזה', { file: H.photo('water.jpg') });
  assert.equal(calls.items, 0, 'הצילום לא נקרא כרשימת פריטים');
  assert.match(r.text, /📎 הצילום נשמר כמפרט ל\*מתקן מים\*/);
  assert.doesNotMatch(r.text, /עוד 1 לבחירה/);
  H.assertButtons(r.buttons, ['בר מים', 'שלח לבנייה לרכש 🆕']);
  assert.equal(pdLoad(u.id).items.length, 1);

  // "שלח לבנייה" — הצילום מספיק כתיאור; לא שואלים "איזה מתקן מים?"
  r = await say('שלח לבנייה לרכש 🆕');
  assert.doesNotMatch(r.text, /תיאור מדויק/);
  assert.match(r.text, /מתקן מים — 1 יח'\n {3}🆕 לא בקטלוג — יישלח לרכש לבניית מק"ט · 📎 מפרט מצורף/);
});

test('צילום בלי כיתוב בשאלת "התכוונת ל…": אותו פריט בצילום — מפרט; רשימה של פריטים אחרים — נוספים כרגיל', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  waterPriority(t);
  const calls = {};
  const photo = [{ description: 'מתקן מים חם קר', qty: 1, unit: "יח'", note: '' }];
  waterAi(t, { calls, fromPhoto: photo });
  const { say } = H.chat(t, u);
  await toItems(say);
  await say('מתקן מים');

  let r = await say('', { file: H.photo('water.jpg') });
  assert.equal(calls.items, 1);
  assert.match(r.text, /📎 הצילום נשמר כמפרט ל\*מתקן מים\*/);
  assert.equal(pdLoad(u.id).items.length, 1);

  photo.splice(0, 1, { description: 'שק מלט', qty: 10, unit: 'שק', note: '' }, { description: 'בלוק 20', qty: 50, unit: "יח'", note: '' });
  r = await say('', { file: H.photo('list.jpg') });
  assert.match(r.text, /קראתי 2 פריטים מהצילום/);
  assert.equal(pdLoad(u.id).items.length, 3);
});

/** "משקור" ← ה-AI לא בטוח: "התכוונת ל'משקוף'?" */
function guessAi(t, seen = []) {
  return H.claude(t, {
    edit: (input) => {
      seen.push(input);
      if (input.text === 'משקור') return { action: 'unclear', adds: [], updates: [], removes: [], question: 'לא הבנתי את "משקור". התכוונת ל"משקוף"?', guess: { description: 'משקוף', qty: 1, unit: "יח'", note: '' } };
      if (/חלון/.test(input.text)) return { action: 'add', adds: [{ description: 'חלון', qty: 1, unit: "יח'", note: '' }], updates: [], removes: [], question: '', guess: { description: '', qty: 0, unit: '', note: '' } };
      return { action: 'unclear', adds: [], updates: [], removes: [], question: 'אילו פריטים?', guess: { description: '', qty: 0, unit: '', note: '' } };
    },
    match: (input) => ({ results: input.items.map((it) => ({ line: it.line, kind: 'none', codes: [], chapter: '20', topic: '20-10', why: '' })) }),
    detail: (input) => ({ results: input.items.map((x) => ({ line: x.line, specific: true, question: '' })) })
  });
}

test('"התכוונת ל\'משקוף\'?" של ה-AI: בכפתורי כן / לא, ו"כן" מוסיף את הפריט', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t, { searchParts: async () => [] });
  const seen = [];
  guessAi(t, seen);
  const { say } = H.chat(t, u);
  await toItems(say);

  let r = await say('משקור');
  assert.match(r.text, /התכוונת ל"משקוף"\?/);
  H.assertButtons(r.buttons, [BTN.yes, BTN.no, BTN.cancel]);

  const before = seen.length;
  r = await say(BTN.yes);
  assert.equal(seen.length, before, '"כן" לא חוזר ל-AI');
  assert.match(r.text, /➕ נוסף: משקוף/);
  assert.equal(pdLoad(u.id).items[0].description, 'משקוף');
});

test('"התכוונת ל\'משקוף\'?": "לא" ← מבקשים לכתוב את הפריט; תשובה חופשית — ה-AI מקבל גם את השאלה', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t, { searchParts: async () => [] });
  const seen = [];
  guessAi(t, seen);
  const { say } = H.chat(t, u);
  await toItems(say);

  await say('משקור');
  const before = seen.length;
  let r = await say('לא');
  assert.equal(seen.length, before);
  assert.match(r.text, /מה התכוונת במקום "משקור"/);
  assert.doesNotMatch(r.text, /הרשימה עדיין ריקה/);
  assert.equal((pdLoad(u.id).items ?? []).length, 0);

  await say('משקור');
  r = await say('לא, התכוונתי לחלון');
  assert.equal(seen.at(-1).asked, 'לא הבנתי את "משקור". התכוונת ל"משקוף"?');
  assert.match(r.text, /חלון/);
});

// סקירה לילית 26.11: בהקלטה, בשאלה "התכוונת ל…": "מדובר מכולת משרד 6 מטר." — התיאור נשמר עם "מדובר" ועם הנקודה
test('"התכוונת ל…": "מדובר …" — רק הפריט, בלי המילה שלפניו ובלי נקודה בסוף', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await say('10 שקי מלט, 5 קוב בטון לתקרה');
  const r = await say('מדובר בטון ב-30 מיוחד.');
  assert.match(r.text, /בטון ב-30 מיוחד — 5 קוב/);
  assert.doesNotMatch(r.text, /מדובר|מיוחד\. —/);
});

// ---------------------------------------------------------------------------
// 🌐 פריט של יצרן שלא בקטלוג ("דבק של משקור") — הבוט מחפש ברשת את המוצרים שלו ושואל איזה (29.11.26)
// ---------------------------------------------------------------------------

const GLUES = [
  { name: 'דבק אפוקסי משקור 1 ק"ג', url: 'https://maker.example/epoxy' },
  { name: 'דבק פוליאוריתן משקור PU-40', url: 'https://maker.example/pu40' },
  { name: 'דבק קרמיקה משקור 25 ק"ג', url: '' }
];

const PD = require('../../../server/priority/purchase-demand');

/** אינסטינקט בבדיקה: ‎fn(userId) → ask‎ — או ‎null‎ (כבוי, ואז Claude מיד) */
function instinct(t, fn = null) {
  const orig = PD._hooks.instinct;
  PD.setHooks({ instinct: fn });
  t.after(() => PD.setHooks({ instinct: orig }));
}

/** ה-AI: "דבק של משקור" — לא בקטלוג; בדיקת התיאור מזהה את היצרן; החיפוש ברשת — ‎products‎ (או שגיאה) */
function makerAi(t, { products = GLUES, specific = false, seen = [] } = {}) {
  instinct(t, null);
  return H.claude(t, {
    edit: () => ({ action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }, { description: 'דבק של משקור', qty: 4, unit: "יח'", note: '' }], updates: [], removes: [], question: '' }),
    match: (input) => ({ results: input.items.map((it) => (it.description === 'שק מלט'
      ? { line: it.line, kind: 'exact', codes: ['M-1'], chapter: '20', topic: '20-10', why: '' }
      : { line: it.line, kind: 'none', codes: [], chapter: '20', topic: '20-10', why: 'אין בקטלוג' })) }),
    detail: (input) => ({ results: input.items.map((x) => ({ line: x.line, specific, question: 'איזה דבק?', maker: /משקור/.test(x.description) ? 'משקור' : '' })) }),
    maker: (input, opts) => {
      seen.push({ input, opts });
      if (products instanceof Error) throw products;
      return { products };
    }
  });
}

test('🌐 "דבק של משקור" ← "איזה מהמוצרים של משקור?" בכפתורים ← הנבחר, עם הקישור, יוצא לרכש', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  const pr = priority(t);
  const seen = [];
  makerAi(t, { seen });
  const sent = buyer(t);
  const { say } = H.chat(t, u);

  await toItems(say);
  let r = await say('10 שקי מלט, 4 דבק של משקור');
  assert.match(r.text, /🌐 \*דבק של משקור\* — 4 יח'/);
  assert.match(r.text, /חיפשתי ברשת אצל \*משקור\* — איזה מהמוצרים שלהם\?/);
  assert.match(r.text, /• \*דבק קרמיקה משקור 25 ק"ג\*/, 'השלישי — בטקסט');
  assert.match(r.text, /https:\/\/maker\.example\/epoxy/);
  assert.equal(r.buttons.length, 3, 'עד 3 כפתורים');
  assert.equal(r.buttons.at(-1), 'אף אחד מאלה ❌');

  // לרשת יוצא רק היצרן והפריט — בלי העובד, החברה או הפרויקט; ועם חיפוש ברשת
  const q = JSON.stringify(seen[0].input);
  assert.doesNotMatch(q, new RegExp(u.full_name));
  assert.doesNotMatch(q, /אלעד|test11/);
  assert.equal(seen[0].opts.serverTools?.[0]?.name, 'web_search');

  r = await say(r.buttons[1]);                    // כפתור — הכיתוב הוא התשובה
  assert.match(r.text, /✅ דבק של משקור ← \*דבק פוליאוריתן משקור PU-40\*/);
  assert.match(r.text, /• דבק פוליאוריתן משקור PU-40 — 4 יח'/);
  assert.doesNotMatch(r.text, /תיאור מדויק/, 'השם המקצועי מספיק לבניית מק"ט');
  H.assertButtons(r.buttons, ['רק המזוהים ✅', 'לחכות לרכש ⏳', BTN.cancel]);

  await say('לחכות לרכש ⏳');
  assert.match(sent[0].text, /1\. דבק פוליאוריתן משקור PU-40 — 4 יח'.*🌐 משקור: https:\/\/maker\.example\/pu40/);
  assert.match(sent[0].html, /<a href="https:\/\/maker\.example\/pu40">/);
  assert.deepEqual(pr.writes, []);
});

test('🌐 "אף אחד מאלה" — הפריט נשאר כמו שנכתב (ואם הוא כללי — שואלים תיאור מדויק); השם בכתב חופשי — גם בחירה', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t);
  makerAi(t);
  buyer(t);
  const { say } = H.chat(t, u);

  await toItems(say);
  await say('10 שקי מלט, 4 דבק של משקור');
  let r = await say('אף אחד מאלה ❌');
  assert.match(r.text, /🆕 דבק של משקור ← יישלח לרכש כמו שכתבתם/);
  assert.match(r.text, /איזה דבק\?/, 'לא מדויק — עדיין צריך תיאור');
  H.assertButtons(r.buttons, ['להסיר את הפריט', BTN.cancel]);
});

test('🌐 שם המוצר בכתב חופשי (חלק ייחודי ממנו) — נבחר', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t);
  makerAi(t);
  buyer(t);
  const { say } = H.chat(t, u);

  await toItems(say);
  await say('10 שקי מלט, 4 דבק של משקור');
  const r = await say('קרמיקה');
  assert.match(r.text, /✅ דבק של משקור ← \*דבק קרמיקה משקור 25 ק"ג\*/);
  assert.match(r.text, /• דבק קרמיקה משקור 25 ק"ג — 4 יח'/);
});

test('🌐 החיפוש ברשת נכשל / לא מצא — לא עוצרים: ממשיכים כרגיל, בלי שאלת "איזה מהמוצרים"', async (t) => {
  for (const products of [new Error('web down'), []]) {
    await t.test(products instanceof Error ? 'נכשל' : 'לא מצא', async (t2) => {
      H.companies(t2, 'test11');
      const u = buyerWorker();
      priority(t2);
      makerAi(t2, { products, specific: true });
      buyer(t2);
      const { say } = H.chat(t2, u);
      await toItems(say);
      const r = await say('10 שקי מלט, 4 דבק של משקור');
      assert.doesNotMatch(r.text, /איזה מהמוצרים/);
      assert.match(r.text, /דבק של משקור — 4 יח'\n {3}🆕 לא בקטלוג — יישלח לרכש/);
    });
  }
});

test('🌐 אינסטינקט קודם (בלי קרדיטים): החיפוש ברקע, העובד ממשיך, והשאלה נשלחת אליו כשהתשובה מגיעה', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t);
  const web = [];
  makerAi(t, { seen: web });
  const asked = [];
  let answer;
  const reply = new Promise((r) => { answer = r; });
  instinct(t, (userId) => (text) => { asked.push({ userId, text }); return reply; });
  buyer(t);
  const { say, wa } = H.chat(t, u);

  await toItems(say);
  let r = await say('10 שקי מלט, 4 דבק של משקור');
  assert.match(r.text, /דבק של משקור — 4 יח'\n {3}🔎 לא בקטלוג — מחפש ברשת את המוצרים של משקור…/);
  assert.match(r.text, /אשלח את האפשרויות בעוד דקה-שתיים/);
  assert.doesNotMatch(r.text, /איזה דבק\?/, 'לא שואלים "תיאור מדויק" בזמן שמחפשים');
  H.assertButtons(r.buttons, [BTN.done, BTN.cancel]);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].userId, u.id);
  assert.match(asked[0].text, /"משקור"/);
  assert.doesNotMatch(asked[0].text, new RegExp(`${u.full_name}|אלעד|test11`));

  wa.clear();
  answer('הנה מה שמצאתי:\n1. דבק אפוקסי משקור 1 ק"ג | https://maker.example/epoxy\n2. דבק פוליאוריתן משקור PU-40 | https://maker.example/pu40\nבהצלחה!');
  await PD._makerIdle();
  assert.equal(web.length, 0, 'אינסטינקט מצא — בלי חיפוש בקרדיטים');
  const pushed = wa.calls.filter((c) => c.method !== 'sendReaction').map((c) => JSON.stringify(c)).join('\n');
  assert.match(pushed, /איזה מהמוצרים שלהם/);
  assert.match(pushed, /PU-40/);

  r = await say('PU-40');
  assert.match(r.text, /✅ דבק של משקור ← \*דבק פוליאוריתן משקור PU-40\*/);
});

test('🌐 אינסטינקט לא ענה — החיפוש של Claude ברשת (גיבוי)', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t);
  const web = [];
  makerAi(t, { seen: web });
  instinct(t, () => async () => null);
  buyer(t);
  const { say, wa } = H.chat(t, u);
  await toItems(say);
  const r = await say('10 שקי מלט, 4 דבק של משקור');
  await PD._makerIdle();
  assert.equal(web.length, 1);
  // החיפוש מהיר — השאלה יכולה לצאת עוד לפני שהתור נגמר
  assert.match([r.text, ...wa.calls.map((c) => JSON.stringify(c))].join('\n'), /איזה מהמוצרים שלהם/);
});

test('🌐 "סיום" לפני שהחיפוש חזר — לא מחכים: הפריט יוצא כמו שנכתב', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t);
  makerAi(t, { specific: true });
  instinct(t, () => () => new Promise(() => {}));
  buyer(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await say('10 שקי מלט, 4 דבק של משקור');
  const r = await say(BTN.done);
  assert.doesNotMatch(r.text, /איזה מהמוצרים/);
  assert.match(r.text, /דבק של משקור/);
  assert.match(r.text, /רק המזוהים|לחכות לרכש/);
});

test('🌐 התשובה של אינסטינקט נקראת בלי AI: "שם | קישור", או שורה עם קישור; הקדמה — לא', () => {
  assert.deepEqual(PD._parseInstinct('מצאתי:\n- דבק X | https://a.example/x\n• דבק Y: https://a.example/y.\nאין עוד.'),
    [{ name: 'דבק X', url: 'https://a.example/x' }, { name: 'דבק Y', url: 'https://a.example/y' }]);
  assert.deepEqual(PD._parseInstinct('אין'), []);
});

// סקירה לילית 29.11: פריוריטי חסם את הקריאות ("API read transactions limit exceeded") — שני עובדים קיבלו "משהו השתבש,
// נסו שוב" שוב ושוב. עכשיו: הודעה שאומרת מה קרה ומתי לנסות.
test('פריוריטי חוסם קריאות (מגבלת שימוש) — העובד יודע שזו מגבלה זמנית, לא "משהו השתבש"', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t, { projects: async () => { throw Object.assign(new Error('API read transactions limit exceeded'), { status: 429 }); } });
  ai(t);
  const { say } = H.chat(t, u);
  const r = await say('דרישת רכש');
  assert.match(r.text, /מגבלת השימוש/);
  assert.match(r.text, /בעוד כמה דקות/);
  assert.doesNotMatch(r.text, /משהו השתבש/);
});

test('🧾 פריט בלי מק"ט — לא שואלים על תת פרק ולא על משאב: נשלח ישר לרכש לבניית מק"ט (06.12.26)', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  const pr = priority(t, { projectChapters: async () => PARTS, searchParts: async () => [] });
  const sent = buyer(t);
  H.claude(t, {
    edit: () => ({ action: 'add', adds: [{ description: 'משאבת ניקוז 0.5 כ"ס', qty: 1, unit: "יח'", note: '' }], updates: [], removes: [], question: '' }),
    match: (input) => ({ results: input.items.map((it) => ({ line: it.line, kind: 'none', codes: [], chapter: '210', topic: '210-20', why: 'אין בקטלוג' })) }),
    detail: (input) => ({ results: input.items.map((x) => ({ line: x.line, specific: true, question: '' })) })
  });
  const { say } = H.chat(t, u);
  let r = await say('דרישת רכש');
  assert.match(r.text, /מה צריך\?/);
  r = await say('משאבת ניקוז 0.5 כ"ס');
  assert.doesNotMatch(r.text, /לאיזה משאב|לאיזה חלק|לאיזה אזור/);
  assert.match(r.text, /📨 נשלח ל\*רותי רכש\* \(רכש\) לבניית מק"ט: משאבת ניקוז/);
  assert.equal(sent.length, 1);
  H.assertButtons(r.buttons, ['לחכות לרכש ⏳', 'פרויקט אחר', BTN.cancel]);
  assert.deepEqual(pr.writes, []);
});

test('🧾 דרישה שנשמרה לפני התיקון — פריט בלי מק"ט שסומן "מחכה למשאב": לא נשאל, וב"סיום" לא נתקע', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  priority(t, { projectChapters: async () => PARTS, searchParts: async () => [] });
  buyer(t);
  H.claude(t, {
    edit: () => ({ action: 'add', adds: [{ description: 'משאבה טבולה 1 כ"ס למים מלוכלכים', qty: 1, unit: "יח'", note: '' }], updates: [], removes: [], question: '' }),
    match: (input) => ({ results: input.items.map((it) => ({ line: it.line, kind: 'none', codes: [], chapter: '210', topic: '210-20', why: '' })) }),
    detail: (input) => ({ results: input.items.map((x) => ({ line: x.line, specific: true, question: '' })) })
  });
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  await say('אלעד 49 צפון');
  await say('מבנה A');
  await say('משאבה טבולה 1 כ"ס למים מלוכלכים');
  // המצב השמור מלפני התיקון: הפריט בלי מק"ט, ועדיין מסומן "מחכה למשאב"
  const s = pdLoad(u.id);
  s.items[0].askTopic = true;
  D.setSetting(`purchase_demand:${u.id}`, s);
  const r = await say(BTN.done);
  assert.doesNotMatch(r.text, /לאיזה משאב/);
  assert.doesNotMatch(r.text, /שנשארו פתוחים/);
});

test('📍 הקבלות של הפרויקט על תת פרק של מקצוע ("06 נגרות אומן") — זה לא "פרויקט בלי אזורים": שואלים לאיזה אזור', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  const Reports = require('../../../server/integrations/priority-reports');
  const row = (des, code) => `<tr><td></td><td></td><td>${des}</td><td>${code}</td></tr>`;
  const html = '<table><tr><th>תאור עץ מרכזי רווח</th><th>קוד עץ מרכזי רווח</th><th>תאור מרכז רווח</th><th>מרכז רווח</th></tr>'
    + '<tr><td>חתך: 3</td></tr>' + row('נגרות אומן ומסגרות פלדה', '06') + row('בדק', '200') + row('ביסוס', 'B1') + row('חניון משותף', 'P1')
    + '<tr><td>חתך: 4</td></tr>' + row('קבלן דלתות פנים', '06-10') + row('אינסטלציה', '200-07') + '</table>';
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => { if (name === 'PROFITCENTERS') return { html, empty: false }; throw new Error('לא בבדיקה'); });
  t.mock.method(console, 'error', () => {});
  const gl = (ch, tp) => ({ PARTNAME: 'X-1', PDES: 'פריט', BUD_SUBCHAPTERNAME: ch, BUD_SUBCHAPTERDES: '', BUD_SUBTOPICNAME: tp });
  priority(t, { projectChapters: async () => null,
    receiptLines: async () => [{ DOC: 1, DOCNO: 'GR1', PROJDOCNO: 'PR2', lines: [gl('06', '06-10'), gl('06', '06-10')] }] });
  partsAi(t);
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  let r = await say('נהריה מגרש 12');
  assert.doesNotMatch(r.text, /כמו בקבלות של הפרויקט/);
  r = await say('10 שקי מלט');
  assert.match(r.text, /לאיזה אזור בפרויקט\?/);
  assert.match(r.text, /ביסוס/);
  assert.match(r.text, /חניון משותף/);
  // המשאב — מכרטיס הפריט, בלי שאלה
  r = await say('ביסוס');
  assert.doesNotMatch(r.text, /לאיזה משאב/);
  assert.match(r.text, /✅ M-1 שק מלט · ביסוס \/ /);
});

test('📍 התרחיש של 06.12.26: משאבות (לא בקטלוג) + קפה (במק"ט) בפרויקט שהקבלות שלו על "06 נגרות" — אזור לקפה, המשאב שלו, וכפתור ישן לא נקרא כמשאב', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  const Reports = require('../../../server/integrations/priority-reports');
  const row = (des, code) => `<tr><td></td><td></td><td>${des}</td><td>${code}</td></tr>`;
  const html = '<table><tr><th>תאור עץ מרכזי רווח</th><th>קוד עץ מרכזי רווח</th><th>תאור מרכז רווח</th><th>מרכז רווח</th></tr>'
    + '<tr><td>חתך: 3</td></tr>' + row('נגרות אומן ומסגרות פלדה', '06') + row('הנהלה', '150') + row('ביסוס', 'B1') + row('חניון משותף', 'P1')
    + '<tr><td>חתך: 4</td></tr>' + row('קבלן דלתות פנים', '06-10') + row('ספק ארונות מטבח', '06-11') + row('כיבוד', '150-40') + '</table>';
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => { if (name === 'PROFITCENTERS') return { html, empty: false }; throw new Error('לא בבדיקה'); });
  t.mock.method(console, 'error', () => {});
  const gl = (ch, tp) => ({ PARTNAME: 'X-1', PDES: 'פריט', BUD_SUBCHAPTERNAME: ch, BUD_SUBCHAPTERDES: '', BUD_SUBTOPICNAME: tp });
  const COFFEE = { PARTNAME: '150-40-096', PARTDES: 'קפה שחור טורקי עלית 100 גרם', STATDES: 'פעיל', BUD_SUBCHAPTERNAME: '150', BUD_SUBCHAPTERDES: 'הנהלה', BUD_SUBTOPICNAME: '150-40', BUD_SUBTOPICDES: 'כיבוד' };
  const PUMP = { PARTNAME: 'PM-1', PARTDES: 'משאבת מים 2 כ"ס', STATDES: 'פעיל', BUD_SUBCHAPTERNAME: '06', BUD_SUBCHAPTERDES: '', BUD_SUBTOPICNAME: '06-10', BUD_SUBTOPICDES: '' };
  const pr = priority(t, { projectChapters: async () => null,
    findPartExact: async (c, des) => (/קפה/.test(des) ? COFFEE : null),
    searchParts: async (c, des) => (/משאב/.test(des) ? [{ p: PUMP, score: 1 }] : []),
    receiptLines: async () => [{ DOC: 1, DOCNO: 'GR1', PROJDOCNO: 'PR2', lines: [gl('06', '06-10'), gl('06', '06-11')] }] });
  buyer(t);
  H.claude(t, {
    edit: () => ({ action: 'add', adds: [{ description: 'משאבה טבולה 1 כ"ס', qty: 2, unit: "יח'", note: '' }, { description: 'קפה שחור טורקי', qty: 20, unit: "יח'", note: '' }], updates: [], removes: [], question: '' }),
    match: (input) => ({ results: input.items.map((it) => (/קפה/.test(it.description)
      ? { line: it.line, kind: 'exact', codes: ['150-40-096'], chapter: '150', topic: '150-40', why: '' }
      : { line: it.line, kind: 'close', codes: ['PM-1'], chapter: '06', topic: '06-10', why: '' })) }),
    detail: (input) => ({ results: input.items.map((x) => ({ line: x.line, specific: true, question: '' })) })
  });
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  let r = await say('נהריה מגרש 12');
  assert.doesNotMatch(r.text, /נגרות אומן/);
  r = await say('2 משאבות טבולות 1 כ"ס, 20 קפה שחור טורקי');
  assert.match(r.text, /התכוונת ל/);                         // קודם המק"ט של המשאבה
  r = await say(BTN.done);                                     // לא שולח באמצע
  r = await say('שלח לבנייה לרכש 🆕');
  assert.match(r.text, /לאיזה אזור בפרויקט\?/);              // לקפה, שיש לו מק"ט
  assert.doesNotMatch(r.text, /נגרות אומן|לאיזה משאב/);
  r = await say('שלח לבנייה לרכש 🆕');                         // כפתור ישן — לא שם של אזור
  assert.doesNotMatch(r.text, /לא מצאתי/);
  assert.match(r.text, /שאלה קודמת/);
  assert.match(r.text, /לאיזה אזור בפרויקט\?/);
  r = await say('ביסוס');
  assert.doesNotMatch(r.text, /לאיזה משאב/);
  assert.match(r.text, /150-40-096 .* · ביסוס \/ /);
  assert.match(r.text, /🆕 לא בקטלוג — יישלח לרכש לבניית מק"ט/);
  r = await say(BTN.done);
  r = await say('רק המזוהים ✅');
  assert.deepEqual(pr.wrote('addDemandLine').map((w) => w.args[2]), [{ part: '150-40-096', qty: 20, chapter: 'B1', topic: '150-40' }]);
});


/** ברירות המחדל לקליטה כאילו נשמרו במסך — ישר להגדרה, בלי ‎Settings.save‎ (שמחבר מחדש את פריוריטי המזויף) */
const setDefaults = (d) => H.D.setSetting(Settings._key(Settings.DEFAULT_ORG), { ...Settings._raw(), defaults: { ...Settings.defaults(), ...d } });

test('⚙️ ברירות המחדל לקליטה מהמסך (07.12.26): סוג הדרישה שנבחר בהגדרות — הוא שנפתח בפריוריטי', async (t) => {
  H.companies(t, 'test11');
  setDefaults({ pdType: '01' });
  t.after(() => H.D.run('DELETE FROM settings WHERE key LIKE ?', 'priority_settings%'));
  const u = H.worker();
  const pr = priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await toReview(say);
  await say('👍');
  assert.equal(pr.wrote('createDemand')[0].args[1].ordType, '01');
});

// סקירה לילית 7.12: הבוט שאל על פריט בדרישה, והעובד ענה רק אחרי כמה שעות — "דיקט צהוב תלת שכבתי". הדרישה כבר הושהתה,
// והבוט ענה "הדרישה שמורה — כתבו דרישת רכש… מה תרצה לעשות עם 'דיקט פיני'?". עכשיו — תשובה קצרה ממשיכה את הדרישה מהשאלה.
test('דרישה שמחכה לתשובה על פריט: תשובה קצרה אחרי הפסקה — ממשיכה את הדרישה, בלי "כתבו דרישת רכש"', async (t) => {
  H.companies(t, 'test11');
  const PD = require('../../../server/priority/purchase-demand');
  for (const how of ['paused', 'expired']) {
    const u = buyerWorker();
    priority(t);
    ai(t);
    const { say } = H.chat(t, u);
    await toItems(say);
    let r = await say('10 שקי מלט, 5 קוב בטון לתקרה');
    assert.match(r.text, /התכוונת ל/);
    if (how === 'paused') PD._pause(u.id);
    else age(u, 180);
    assert.equal(PD.active(u.id), false, how);
    assert.ok(PD.opens('בטון ב-30 מיוחד', u.id), `opens (${how})`);
    // בקשה אחרת ברורה, שאלה או מילת אישור — לא תשובה לשאלה של הדרישה
    for (const other of ['תזכיר לי מחר להתקשר לדני', 'מה המשימות שלי?', 'תפתח משימה לגולן', 'כן', 'שלום']) {
      assert.equal(PD.opens(other, u.id), false, `${other} (${how})`);
    }
    r = await say('בטון ב-30 מיוחד');
    assert.match(r.text, /ממשיכים בדרישת הרכש/, how);
    assert.match(r.text, /בטון ב-30 מיוחד/, how);
    assert.doesNotMatch(r.text, /כתבו \*דרישת רכש\*/, how);
  }
});

// סקירה לילית 7.12.26 (מתן): "דיקטים" ← "התכוונת ל: דיקט טגו…" ← "לא טגו" — הבוט הפך את הפריט לפריט בשם "לא טגו",
// שלח אותו לרכש לבנייה ושאל "מה הפריט 'לא טגו'?". שלילה היא הבהרה, לא שם חדש: התיאור נשאר, והאפשרויות שנשללו יורדות.
test('"התכוונת ל…": "לא ב-30" — לא שם חדש לפריט; נשארות האפשרויות האחרות', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  let r = await say('10 שקי מלט, 5 קוב בטון לתקרה');
  assert.match(r.text, /התכוונת ל/);
  r = await say('לא ב-30');
  assert.doesNotMatch(r.text, /\*לא ב-30\*/);
  assert.match(r.text, /🔎 \*בטון\*/);
  assert.match(r.text, /בטון ב-40/);
  assert.doesNotMatch(r.text, /• \*בטון ב-30\*/);
  r = await say('בטון ב-40');
  assert.match(r.text, /בטון — 5 קוב _\(לתקרה\)_\n {3}✅ C-40/);
});

test('"התכוונת ל…": כל האפשרויות נשללו ("לא ב-30", "בלי ב-40") — התיאור המקורי עם ההבהרה יוצא לרכש', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await say('10 שקי מלט, 5 קוב בטון לתקרה');
  await say('לא ב-30');
  const r = await say('בלי ב-40');
  assert.doesNotMatch(r.text, /\*(?:לא|בלי) ב-40\*|🆕 (?:לא|בלי) ב-/);
  assert.match(r.text, /🆕 בטון — לא ב-30, ב-40 ← לא בקטלוג/);
});

/** 📑 רשימות פרויקט מאקסל (10.12.26) — החברה: אזורים S0, P1, P2 ומשאבי שלד 20-10, 20-30, 20-50 */
function excelCompany(t) {
  const Reports = require('../../../server/integrations/priority-reports');
  const row = (des, code) => `<tr><td></td><td></td><td>${des}</td><td>${code}</td></tr>`;
  const html = '<table><tr><th>תאור עץ מרכזי רווח</th><th>קוד עץ מרכזי רווח</th><th>תאור מרכז רווח</th><th>מרכז רווח</th></tr>'
    + '<tr><td>חתך: 3</td></tr>' + row('שלד', '20') + row('כללי', '101') + row('מבנה A', 'S0') + row('חניון משותף', 'P1') + row('חניון למבנה', 'P2') + row('פיתוח', 'G1')
    + '<tr><td>חתך: 4</td></tr>' + row('בטון', '20-10') + row('תבניות', '20-30') + row('ברזל', '20-50') + '</table>';
  t.mock.method(Reports, 'available', () => true);
  t.mock.method(Reports, 'run', async (c, name) => { if (name === 'PROFITCENTERS') return { html, empty: false }; throw new Error('לא בבדיקה'); });
  t.mock.method(console, 'error', () => {});
}
const excelOf = (chapters, resources) => require('../../../server/core/xlsx-write').buildBook([
  { name: 'תתי פרקים', rows: [['קוד', 'תיאור'], ...chapters] },
  { name: 'משאבים', rows: [['קוד', 'תיאור'], ...resources] }
]);

test('📑 אקסל לפרויקט — מקור האמת היחיד: האזורים והמשאבים רק מהרשימה (10.12.26)', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  excelCompany(t);
  // בקבלות של PR1 — G1: בלי האקסל הוא היה הכפתור
  const gl = (ch) => ({ PARTNAME: 'X-1', PDES: 'פריט', BUD_SUBCHAPTERNAME: ch, BUD_SUBTOPICNAME: '20-10' });
  const pr = priority(t, { projectChapters: async () => null, receiptLines: async () => [{ DOC: 1, DOCNO: 'GR1', PROJDOCNO: 'PR1', lines: [gl('G1')] }] });
  H.claude(t, {
    edit: () => ({ action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }], updates: [], removes: [], question: '' }),
    match: (input) => ({ results: input.items.map((it) => ({ line: it.line, kind: 'exact', codes: ['M-1'], chapter: '', topic: '', why: '' })) })
  });
  const ProjectLists = require('../../../server/priority/project-lists');
  const up = await ProjectLists.upload('test11', 'PR1', excelOf([['S0', ''], ['P1', 'חניון משותף']], [['20-10', 'בטון'], ['20-30', 'תבניות']]), { file: 'pr1.xlsx', by: 'ישראל' });
  assert.equal(up.chapters[0].chapterDes, 'מבנה A', 'תיאור חסר — מהרשימה של החברה');
  assert.deepEqual(up.warnings, []);

  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  await say('אלעד 49 צפון');
  let r = await say('10 שקי מלט');
  assert.match(r.text, /לאיזה אזור בפרויקט\?/);
  assert.match(r.text, /• מבנה A \(S0\)/);
  assert.doesNotMatch(r.text, /פיתוח|חניון למבנה/, 'רק מה שבאקסל');
  H.assertButtons(r.buttons, ['מבנה A', 'חניון משותף']);
  r = await say('פיתוח');
  assert.match(r.text, /לא מצאתי אזור כזה/, 'אזור שלא באקסל — אי אפשר לבחור');
  r = await say('חניון משותף');
  // שלושה משאבי שלד בחברה — באקסל שניים: השאלה רק עליהם
  assert.match(r.text, /לאיזה משאב\?\* — \*שק מלט\*/);
  assert.doesNotMatch(r.text, /ברזל/);
  H.assertButtons(r.buttons, ['בטון', 'תבניות']);
  r = await say('ברזל');
  assert.match(r.text, /לא מצאתי משאב כזה/);
  r = await say('תבניות');
  await say(BTN.done);
  assert.deepEqual(pr.wrote('addDemandLine')[0].args[2], { part: 'M-1', qty: 10, chapter: 'P1', topic: '20-30' });
});

test('📑 אקסל לפרויקט: משאב אחד מתאים — בלי שאלה; לשונית ריקה — הכל מפריוריטי; הסרה — כמו קודם', async (t) => {
  H.at(t);
  H.companies(t, 'test11');
  const u = buyerWorker();
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  excelCompany(t);
  const pr = priority(t, { projectChapters: async () => null, receiptLines: async () => [] });
  H.claude(t, {
    edit: () => ({ action: 'add', adds: [{ description: 'שק מלט', qty: 10, unit: 'שק', note: '' }], updates: [], removes: [], question: '' }),
    match: (input) => ({ results: input.items.map((it) => ({ line: it.line, kind: 'exact', codes: ['M-1'], chapter: '', topic: '', why: '' })) })
  });
  const ProjectLists = require('../../../server/priority/project-lists');
  // תת פרק אחד — בלי שאלה; משאב שלד אחד ברשימה (20-50) — הוא, גם כשבכרטיס הפריט 20-10
  await ProjectLists.upload('test11', 'PR1', excelOf([['P2', '']], [['20-50', ''], ['07-10', 'אינסטלציה']]));
  const { say } = H.chat(t, u);
  await say('דרישת רכש');
  await say('אלעד 49 צפון');
  let r = await say('10 שקי מלט');
  assert.doesNotMatch(r.text, /לאיזה אזור|לאיזה משאב/);
  await say(BTN.done);
  assert.deepEqual(pr.wrote('addDemandLine')[0].args[2], { part: 'M-1', qty: 10, chapter: 'P2', topic: '20-50' });

  // לשונית תתי פרקים ריקה — האזורים מפריוריטי (פרויקט חדש: בלי שאלה), המשאבים — עדיין מהרשימה
  await ProjectLists.upload('test11', 'PR1', excelOf([], [['20-50', '']]));
  assert.deepEqual(ProjectLists.chaptersOf('test11', 'PR1'), []);
  // הסרה — חזרה להכל
  ProjectLists.clear('test11', 'PR1');
  assert.equal(ProjectLists.get('test11', 'PR1'), null);
  await say('דרישת רכש');
  await say('אלעד 49 צפון');
  r = await say('10 שקי מלט');
  assert.doesNotMatch(r.text, /לאיזה אזור|לאיזה משאב/);
  await say(BTN.done);
  assert.deepEqual(pr.wrote('addDemandLine')[1].args[2], { part: 'M-1', qty: 10, chapter: '20', topic: '20-10' });
});

test('📁 שם הפרויקט שנשלח באמצע הפריטים — לא פריט: אותו פרויקט ← "כבר", פרויקט אחר ← מחליף (באג 13.12.26)', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  Prefs.remember(u.id, { company: 'test11', project: { code: 'PR1', des: 'אלעד 49 צפון' }, warehouse: 'W1' });
  Prefs.set(u.id, 'test11', 'demandCode', '01');
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  let r = await say('דרישת רכש');
  assert.match(r.text, /מה צריך\?/);
  r = await say('אלעד 49 צפון');
  assert.match(r.text, /📁 הפרויקט כבר \*אלעד 49 צפון\*/);
  assert.doesNotMatch(r.text, /נוספו|נוסף/);
  r = await say('נהריה מגרש 12');
  assert.match(r.text, /פרויקט: \*נהריה מגרש 12\* \(PR2\)/);
  assert.doesNotMatch(r.text, /נוספו|נוסף/);
});

// סקירה לילית 13.12.26 (מתן): בשאלה "לאיזה פרויקט?" כתב "היי" — הבוט חיפש פרויקט בשם "היי" והציע שניים לא קשורים;
// אחר כך "שלום" חמש פעמים — בכל פעם אותה הודעה ארוכה. ברכה איננה שם פרויקט: שורה קצרה שמזכירה מה מחכה, בלי חיפוש.
test('שאלת הפרויקט: "היי" / "שלום" — לא חיפוש פרויקט; ברכה חוזרת — שורה קצרה', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  let r = await say('דרישת רכש');
  assert.match(r.text, /לאיזה פרויקט/);
  r = await say('היי');
  assert.doesNotMatch(r.text, /לאיזה מהם התכוונת|לא מצאתי פרויקט/);
  assert.match(r.text, /מחכה לפרויקט/);
  H.assertButtons(r.buttons, ['אלעד 49 צפון', 'נהריה מגרש 12', BTN.cancel]);
  r = await say('שלום');
  assert.match(r.text, /אני כאן/);
  assert.ok(r.text.length < 80, `שורה קצרה: ${r.text}`);
  // אחרי הברכות — שם פרויקט עדיין נקלט
  r = await say('אלעד 49 צפון');
  assert.match(r.text, /איזו דרישה\?/);
});

// סקירה לילית 14.12.26 (שזר): בשאלה "התכוונת ל…" — "שלח את ההזמנה לכאן" הפך לשם הפריט; ושעה אחר כך, כשהדרישה חיכתה לתיאור,
// "תפסיק לכתוב לי טיפים" נבלע בתיאור (#422 — תשובה קצרה אחרי הפסקה). פקודות של הבוט ו"שלח את ההזמנה" — לא תיאור של פריט.
test('"התכוונת ל…": "שלח את ההזמנה לכאן" / "שלח את הדרישה" — כמו "סיום", לא שם הפריט', async (t) => {
  H.companies(t, 'test11');
  const u = buyerWorker();
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  let r = await say('10 שקי מלט, 5 קוב בטון לתקרה');
  assert.match(r.text, /התכוונת ל/);
  for (const cmd of ['שלח את ההזמנה לכאן', 'שלח הזמנה', 'תשלח את הדרישה']) {
    r = await say(cmd);
    assert.match(r.text, /קודם — \*בטון\*/, cmd);
    assert.doesNotMatch(r.text, /✏️|🆕 \*(?:שלח|תשלח)/, cmd);
  }
});

test('דרישה שמחכה לתשובה על פריט: "תפסיק לכתוב לי טיפים" — מכבה טיפים, לא נבלע בתיאור הפריט', async (t) => {
  H.companies(t, 'test11');
  const PD = require('../../../server/priority/purchase-demand');
  const D = require('../../../server/core').Db;
  for (const how of ['active', 'paused']) {
    const u = buyerWorker();
    priority(t);
    ai(t);
    const { say } = H.chat(t, u);
    await toItems(say);
    let r = await say('10 שקי מלט, 5 קוב בטון לתקרה');
    assert.match(r.text, /התכוונת ל/);
    if (how === 'paused') PD._pause(u.id);
    r = await say('תפסיק לכתוב לי טיפים');
    assert.match(r.text, /לא אשלח יותר טיפים/, how);
    assert.doesNotMatch(r.text, /✏️|טיפים\*/, how);
    assert.equal(D.userPrefs(u.id)?.botPrefs?.tips, false, how);
  }
});

test('🏗️ עובד אלעד — דרישה רק לפרויקט שלו: הפרויקט היחיד נבחר לבד, בלי שאלה; "פרויקט נהריה" — לא קיים בשבילו (16.12.26)', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  H.D.run('INSERT OR IGNORE INTO departments (name, created_at) VALUES (?, ?)', 'אתר אלעד (דרישה)', H.D.nowIso());
  const dept = H.D.get('SELECT id FROM departments WHERE name = ?', 'אתר אלעד (דרישה)').id;
  H.D.run('INSERT OR REPLACE INTO priority_projects (org_id, company, code, name, department_id, updated_at) VALUES (1, ?, ?, ?, ?, ?)', 'test11', 'PR1', 'אלעד 49 צפון', dept, H.D.nowIso());
  H.D.run('UPDATE users SET department_id = ? WHERE id = ?', dept, u.id);
  priority(t);
  ai(t);
  const { say } = H.chat(t, u);
  try {
    let r = await say('דרישת רכש');
    assert.doesNotMatch(r.text, /לאיזה פרויקט/, 'פרויקט אחד בהיקף — בלי שאלה');
    assert.doesNotMatch(r.text, /נהריה/);
    r = await say('אתרי');
    assert.match(r.text, /פרויקט: \*אלעד 49 צפון\* \(PR1\)/);
    r = await say('פרויקט נהריה');
    assert.doesNotMatch(r.text, /פרויקט: \*נהריה מגרש 12\*/, 'פרויקט של אתר אחר — לא נבחר');
  } finally {
    H.D.run('DELETE FROM priority_projects');
    H.D.run('UPDATE users SET department_id = NULL WHERE id = ?', u.id);
  }
});

test('📝 טיוטא שנשארה אחרי שורה שלא נקלטה — "תשנה ל…" ו"תשנה את הפרויקט של דרישת הרכש" משנים את הפרויקט שלה, בלי לאבד את הפריטים (סקירה 16.12.26)', async (t) => {
  H.companies(t, 'test11');
  const u = H.worker();
  const pr = rejecting(t, { 'M-1': CODING_ERR }, { projectManager: async () => null });
  ai(t);
  const { say } = H.chat(t, u);
  await toItems(say);
  await toReview(say);
  let r = await say(BTN.done);
  assert.match(r.text, /נשארה \*טיוטא\*/);

  // "תשנה את הפרויקט של דרישת הרכש" — שואלים לאיזה פרויקט, והטיוטא נשארת
  r = await say('תשנה את הפרויקט של דרישת רכש');
  assert.doesNotMatch(r.text, /הרשימה הנוכחית ריקה|לא הבנתי/);
  assert.match(r.text, /פרויקט/);

  // "תשנה ל<פרויקט>" — אותה טיוטא, באותם פריטים, על הפרויקט החדש
  r = await say('תשנה לאלעד 49 צפון');
  assert.match(r.text, /PRD26000007\* — נפתחה בפריוריטי כ\*טיוטא\*/);
  assert.match(r.text, /אלעד/);
  assert.match(r.text, /שק מלט/, 'הפריטים נשארו');
  assert.equal(pr.wrote('createDemand').length, 1, 'לא נפתחה דרישה נוספת');
});
