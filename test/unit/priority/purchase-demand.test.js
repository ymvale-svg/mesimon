'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const Priority = require('../../../server/integrations/priority');
const UI = require('../../../server/whatsapp/wa-ui');
const PD = require('../../../server/priority/purchase-demand');

boot();
let next = 8000;
const uid = () => { next += 1; return next; };
const put = (userId, s) => D.setSetting(`purchase_demand:${userId}`, s);

/** "היום" = 10.11.2026 */
const fixNow = (t) => t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-10T10:00:00Z') });

test('isTrigger / opens', () => {
  for (const t of ['דרישת רכש', 'צריך דרישת  רכש לאתר', 'דרישות רכש']) assert.ok(PD.isTrigger(t) && PD.opens(t), t);
  for (const t of ['קבלת סחורה', 'רכש', '', null]) assert.ok(!PD.isTrigger(t), String(t));
});

test('isTrigger — "דרישת רכס" מהתמלול (סקירה 19.11) פותח דרישה; "רכס" בלי "דרישה" — לא', () => {
  for (const t of ['בוקר טוב, אני רוצה לעשות דרישת רכס.', 'דרישת רכס לאתר', '🎙 דרישות רכס']) assert.ok(PD.isTrigger(t) && PD.opens(t), t);
  // "דרישת רכסים" — דרישה לאתר רכסים (הוחלט 20.11: "דרישה" לפני = רכש)
  assert.ok(PD.isTrigger('דרישת רכסים'));
  for (const t of ['פגישה ברכס', 'רכסים']) assert.ok(!PD.isTrigger(t), t);
});

// סקירה 9.12.26: "דרשת רכש" נענה "כתוב 'דרישת רכש' עם הפריטים" — העובד הקליד שוב את כל הבקשה. שגיאת הקלדה ליד "רכש" — פותחת
test('isTrigger — שגיאות הקלדה ליד "רכש" ("דרשת רכש", "דריש רכש", "דרישת ר כש", "דרישת רכשת") פותחות דרישה', () => {
  for (const t of ['דרשת רכש', 'דרשת רכש 3 קוב דיקט', 'אני רוצה לעשות דרשת רכש', 'דריש רכש', 'דרישה רכש', 'דרישת ר כש', 'דרישת רכשת', 'תפתח לי דרשת רכש לאתר'])
    assert.ok(PD.isTrigger(t) && PD.opens(t), t);
  // "דרשת" בלי "רכש" — מילה רגילה ("דרשת ממנו?"), לא דרישה
  for (const t of ['דרשת ממנו לשלם?', 'מה דרשת מהספק', 'הוא דרש רכב'])
    assert.ok(!PD.opens(t), t);
});

test('afterTrigger — אחרי "דרשת רכש" נשארים רק הפריטים', () => {
  assert.equal(PD._afterTrigger('דרשת רכש 3 קוב דיקט').trim(), '3 קוב דיקט');
  assert.equal(PD._afterTrigger('אני רוצה לעשות דרשת רכש: 5 שקי מלט').replace(/^[\s:]+/, ''), '5 שקי מלט');
  assert.equal(PD._afterTrigger('דרישת רכשת 2 משאבות').trim(), '2 משאבות');
});

test('isTrigger — "דרישה" בתחילת הבקשה היא דרישת רכש (הוחלט 20.11); באמצע משפט או בשאלה — לא', () => {
  for (const t of ['דרישה', 'דרישת מלט 10 שקים', 'בוקר טוב, אני רוצה לעשות דרישה', 'תפתח לי דרישה', 'אני צריך דרישה לאתר אלעד', '🎙 דרישה: 5 קוב בטון', 'עוד דרישה'])
    assert.ok(PD.isTrigger(t) && PD.opens(t), t);
  for (const t of ['יש דרישה של העירייה לתקן את המדרכה', 'מה הדרישות הפתוחות?', 'דרישות פתוחות?', 'תפתח לי משימה לבדוק את הדרישה', 'הדרישה של אלעד אושרה'])
    assert.ok(!PD.opens(t), t);
});

test('parseDate — היום, מחר, מחרתיים', (t) => {
  fixNow(t);
  assert.equal(PD._parseDate('היום'), '2026-11-10');
  assert.equal(PD._parseDate('מחר'), '2026-11-11');
  assert.equal(PD._parseDate('תאריך מחרתיים'), '2026-11-12');
});

test('parseDate — יום וחודש, השנה הנוכחית', (t) => {
  fixNow(t);
  assert.equal(PD._parseDate('12.11'), '2026-11-12');
  assert.equal(PD._parseDate('תאריך 1/12'), '2026-12-01');
  assert.equal(PD._parseDate('20-10'), '2026-10-20');
});

test('parseDate — עם שנה', (t) => {
  fixNow(t);
  assert.equal(PD._parseDate('12/11/26'), '2026-11-12');
  assert.equal(PD._parseDate('1.1.2027'), '2027-01-01');
  assert.equal(PD._parseDate('5.9.2026'), '2026-09-05');
});

test('parseDate — בלי שנה ועבר לפני יותר מחודש: השנה הבאה', (t) => {
  fixNow(t);
  assert.equal(PD._parseDate('5.9'), '2027-09-05');
  assert.equal(PD._parseDate('2.1'), '2027-01-02');
});

test('parseDate — לא תאריך: null', (t) => {
  fixNow(t);
  for (const x of ['13.13', '0.5', '32.1', 'בלי תאריך', '', null]) assert.equal(PD._parseDate(x), null, String(x));
});

test('parseDate — יום שאינו קיים בחודש: null', (t) => {
  fixNow(t);
  assert.equal(PD._parseDate('31.02'), null);
  assert.equal(PD._parseDate('31.4.2027'), null);
});

test('labels / sameLabel — אותם עזרים כמו ב-wa-ui', () => {
  assert.equal(PD._label, UI.label);
  assert.equal(PD._labels, UI.labels);
  assert.equal(PD._sameLabel, UI.sameLabel);
});

test('active / pending', () => {
  const u = uid();
  assert.equal(PD.active(u), false);
  put(u, { step: 'items', at: Date.now() });
  assert.equal(PD.active(u), true);
  assert.equal(PD.pending(u), true);
  put(u, { step: 'items', at: Date.now(), paused: true });
  assert.equal(PD.active(u), false);
  assert.equal(PD.pending(u), true);
  put(u, { step: 'items', at: Date.now() - 25 * 60 * 60 * 1000 });
  assert.equal(PD.pending(u), false);
});

test('abandon — עם פריטים: הודעה, והדרישה יורדת', () => {
  const u = uid();
  put(u, { step: 'list', at: Date.now(), items: [{ n: 1 }] });
  assert.match(PD.abandon({ id: u }), /דרישת הרכש שהתחלת לא נשלחה/);
  assert.equal(PD._load(u), null);
});

test('abandon — דרישה עם פריטים שפגה (15 דקות בלי תשובה): לא נמחקת בשקט — נשמרת, ו"דרישת רכש" ממשיך', () => {
  // מהסקירה של 18.11: עובד הקליד 5 פריטים, ענה על שאלת הבחירה אחרי 20 דקות — והדרישה ירדה בלי מילה
  const u = uid();
  put(u, { step: 'pick', at: Date.now() - 20 * 60 * 1000, items: [{ n: 1 }, { n: 2 }, { n: 3 }] });
  const note = PD.abandon({ id: u });
  assert.match(note, /דרישת הרכש שהתחלת \(3 פריטים\) שמורה/);
  assert.match(note, /דרישת רכש/);
  assert.equal(PD._load(u)?.paused, true, 'נשמרת, מושהית');
  assert.equal(PD._load(u)?.items.length, 3);
  // ההודעה הבאה בנושא אחר — כמו כל דרישה מושהית: יורדת, עם הודעה
  assert.match(PD.abandon({ id: u }), /דרישת הרכש שהתחלת לא נשלחה/);
  assert.equal(PD._load(u), null);
});

test('abandon — דרישה בלי פריטים שפגה: יורדת בשקט, כמו קודם', () => {
  const u = uid();
  put(u, { step: 'items', at: Date.now() - 20 * 60 * 1000, items: [] });
  assert.equal(PD.abandon({ id: u }), '');
  assert.equal(PD._load(u), null);
});

test('abandon — בלי פריטים או בלי דרישה: בלי הודעה', () => {
  const u = uid();
  put(u, { step: 'items', at: Date.now(), items: [] });
  assert.equal(PD.abandon({ id: u }), '');
  assert.equal(PD._load(u), null);
  assert.equal(PD.abandon({ id: uid() }), '');
});

// ---------------------------------------------------------------------------
// התאמת פריטים לקטלוג (בלי AI)
// ---------------------------------------------------------------------------

const part = (code, des, statdes = 'פעיל') => ({ PARTNAME: code, PARTDES: des, STATDES: statdes, BUD_SUBCHAPTERNAME: '200', BUD_SUBCHAPTERDES: 'שלד', BUD_SUBTOPICNAME: '30-10', BUD_SUBTOPICDES: 'חומרים' });
function mockCatalog(t, { exact = {}, search = {}, general = { chapter: '101', chapterDes: 'כללי', topic: '98-10', topicDes: 'כללי' } } = {}) {
  t.mock.method(Priority, 'findPartExact', async (c, d) => exact[d] ?? null);
  t.mock.method(Priority, 'searchParts', async (c, d) => (search[d] ?? []).map((p) => ({ p, score: 1 })));
  t.mock.method(Priority, 'budgetPairs', async () => []);
  return t.mock.method(Priority, 'generalCoding', async () => general);
}

test('resolveItems — זהה בקטלוג: משויך', async (t) => {
  mockCatalog(t, { exact: { 'מלט אפור': part('M-1', 'מלט אפור') } });
  const items = [{ n: 1, description: 'מלט אפור', qty: 3 }];
  await PD._resolveItems({ company: 'test11' }, items);
  assert.equal(items[0].status, 'ok');
  assert.equal(items[0].part.code, 'M-1');
  assert.equal(items[0].part.why, 'תיאור זהה בקטלוג');
  assert.equal(items[0].candidates, undefined);
  assert.equal(items[0].exactHit, undefined);
});

test('resolveItems — קרובים: שואלים, עד 3', async (t) => {
  mockCatalog(t, { search: { 'בלוק': [part('B-1', 'בלוק 20'), part('B-2', 'בלוק 10'), part('B-3', 'בלוק 15'), part('B-4', 'בלוק 7')] } });
  const items = [{ n: 1, description: 'בלוק', qty: 100 }];
  await PD._resolveItems({ company: 'test11' }, items);
  assert.equal(items[0].status, 'ask');
  assert.deepEqual(items[0].options.map((o) => o.code), ['B-1', 'B-2', 'B-3']);
});

test('resolveItems — המק"ט הכללי 000 לעולם אינו מוצע ואינו משויך (09.12.26)', async (t) => {
  mockCatalog(t, { exact: { 'מוצר כללי': part('000', 'מוצר כללי') }, search: { 'מוצר כללי': [part('000', 'מוצר כללי'), part('G-1', 'מוצר ניקוי')], 'מוצר': [part('000', 'מוצר כללי')] } });
  const items = [{ n: 1, description: 'מוצר כללי', qty: 1 }, { n: 2, description: 'מוצר', qty: 1 }];
  await PD._resolveItems({ company: 'test11' }, items);
  assert.equal(items[0].status, 'ask');
  assert.deepEqual(items[0].options.map((o) => o.code), ['G-1']);
  assert.deepEqual(items[0].alts.map((o) => o.code), ['G-1']);
  assert.equal(items[1].status, 'general', 'רק 000 נמצא — לבנייה ברכש');
  assert.deepEqual(items[1].alts, []);
});

test('resolveItems — פריט זהה לא פעיל אינו משויך', async (t) => {
  mockCatalog(t, { exact: { 'ברז': part('X-1', 'ברז', 'לא פעיל') }, search: { 'ברז': [part('X-1', 'ברז', 'לא פעיל')] } });
  const items = [{ n: 1, description: 'ברז', qty: 1 }];
  await PD._resolveItems({ company: 'test11' }, items);
  assert.equal(items[0].status, 'general');
});

test('resolveItems — מועמד לא פעיל מהחיפוש אינו מוצע', async (t) => {
  mockCatalog(t, { search: { 'ברז': [part('X-1', 'ברז ישן', 'לא פעיל'), part('X-2', 'ברז פרח')] } });
  const items = [{ n: 1, description: 'ברז', qty: 1 }];
  await PD._resolveItems({ company: 'test11' }, items);
  assert.equal(items[0].status, 'ask');
  assert.deepEqual(items[0].options.map((o) => o.code), ['X-2']);
});

test('resolveItems — לא בקטלוג: מק"ט כללי בקידוד הכללי', async (t) => {
  mockCatalog(t);
  const items = [{ n: 1, description: 'משהו', qty: 1 }];
  await PD._resolveItems({ company: 'test11' }, items);
  assert.equal(items[0].status, 'general');
  assert.deepEqual({ ...items[0].part }, { code: '000', des: 'מוצר כללי', chapter: '101', chapterDes: 'כללי', topic: '98-10', topicDes: 'כללי', why: 'לא נמצא בקטלוג' });
  assert.equal(items[0].options, null);
});

test('resolveItems — אין קידוד כללי בחברה: GENERAL', async (t) => {
  mockCatalog(t, { general: null });
  const items = [{ n: 1, description: 'משהו', qty: 1 }];
  await PD._resolveItems({ company: 'test11' }, items);
  assert.equal(items[0].part.chapter, Priority.GENERAL.chapter);
  assert.equal(items[0].part.topic, Priority.GENERAL.topic);
});

test('resolveItems — פריוריטי לא זמין: מק"ט כללי', async (t) => {
  for (const fn of ['findPartExact', 'searchParts', 'budgetPairs', 'generalCoding']) t.mock.method(Priority, fn, async () => { throw new Error('down'); });
  const items = [{ n: 1, description: 'משהו', qty: 1 }];
  await PD._resolveItems({ company: 'test11' }, items);
  assert.equal(items[0].status, 'general');
  assert.equal(items[0].part.code, '000');
});

test('resolveItems — AI מוחלף: "זהה" לפי הקוד, ותת פרק מהזוגות', async (t) => {
  const Claude = require('../../../server/integrations/claude');
  mockCatalog(t, { search: { 'צבע לבן': [part('C-1', 'צבע סופרקריל לבן'), part('C-2', 'צבע שמן')] , 'שונות': [] } });
  t.mock.method(Priority, 'budgetPairs', async () => [{ chapter: '400', chapterDes: 'גמר', topic: '50-1', topicDes: 'צבע' }]);
  t.mock.method(Claude, 'isEnabled', () => true);
  t.mock.method(PD._ai, 'match', async () => ({ results: [
    { line: 1, kind: 'exact', codes: ['C-1'], chapter: '', topic: '', why: 'אותו צבע' },
    { line: 2, kind: 'none', codes: [], chapter: '400', topic: '50-1', why: 'לא בקטלוג' }
  ] }));
  const items = [{ n: 1, description: 'צבע לבן', qty: 2 }, { n: 2, description: 'שונות', qty: 1 }];
  await PD._resolveItems({ company: 'test11' }, items);
  assert.equal(items[0].status, 'ok');
  assert.equal(items[0].part.code, 'C-1');
  assert.equal(items[0].part.why, 'אותו צבע');
  assert.equal(items[1].status, 'general');
  assert.equal(items[1].part.chapter, '400');
  assert.equal(items[1].part.topicDes, 'צבע');
});

test('resolveItems — רשימה ריקה: בלי פניות', async (t) => {
  const g = mockCatalog(t);
  await PD._resolveItems({ company: 'test11' }, []);
  assert.equal(g.mock.callCount(), 0);
});

test('לרכש רק בתיאור מדויק — בלי AI: מילה אחת ("פטיש") לא מדויקת, "פטיש 5 ק"ג" כן', async (t) => {
  mockCatalog(t);
  const items = [{ n: 1, description: 'פטיש', qty: 2 }, { n: 2, description: 'פטיש 5 ק"ג', qty: 1 }];
  await PD._resolveItems({ company: 'test11' }, items);
  assert.deepEqual(items.map((x) => [x.status, x.vague]), [['general', true], ['general', false]]);
  assert.match(items[0].vagueQ, /איזה פטיש\?/);
  // בתיקון דרישה שהוחזרה — לא בודקים (שם עדיין מק"ט כללי)
  const edit = [{ n: 1, description: 'פטיש', qty: 2 }];
  await PD._resolveItems({ company: 'test11', editOf: 'PD1' }, edit);
  assert.equal(edit[0].vague, undefined);
});

test('signerNote — העובד יודע אם החותם הבא קיבל הודעה', () => {
  const n = PD._signerNote;
  assert.equal(n({ signer: null }, ''), '');
  assert.match(n({ signer: 'Eladh', sent: true }, 'אלעד'), /אלעד\* — קיבל הודעה בוואטסאפ/);
  assert.match(n({ signer: 'Eladh', later: true }, 'אלעד'), /בשעות הפעילות/);
  assert.match(n({ signer: 'Eladh', why: 'הבוט לא שלח' }, 'אלעד'), /ינסה שוב/);
  assert.match(n({ signer: 'Eladh', why: 'אין טלפון בפרופיל' }, 'אלעד'), /לא קיבל הודעה.*מנהל המערכת עודכן/);
  assert.match(n({ signer: 'Eladh', why: 'לא נמצא במשימון' }, 'Eladh'), /לא קיבל הודעה/);
});
