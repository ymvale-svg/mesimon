'use strict';
/** 🗣 בן השיח (‎flow-converse.js‎): זיהוי שמות מכל הקטלוגים, ובדיקת הפעולות של ה-AI מול הקטלוג */
const test = require('node:test');
const assert = require('node:assert/strict');
require('../../helpers/db');
const Fakes = require('../../fakes');
const Claude = require('../../../server/integrations/claude');
const Converse = require('../../../server/priority/flow-converse');

const CATS = {
  project: [{ id: 'PR1', name: 'אלעד 49 צפון' }, { id: 'PR2', name: 'נהריה מגרש 12' }, { id: 'PR3', name: 'מבואות דרומיים מגרש 207' }],
  building: [{ id: '10', name: 'מגדל A' }, { id: '11', name: 'מגדל B' }, { id: '12', name: 'חניון' }],
  supplier: [{ id: '600123', name: 'מלטות אבי בע"מ' }, { id: '600200', name: 'חומרי בניין כהן' }]
};
const act = (type, o = {}) => ({ type, field: '', id: '', ids: [], text: '', ...o });

test('entityHits: שם של פרויקט, גם עם אות בראש המילה ("לנהריה")', () => {
  for (const text of ['נהריה', 'זה לנהריה', 'בנהריה']) {
    const hits = Converse.entityHits(text, CATS);
    assert.equal(hits[0]?.field, 'project', text);
    assert.equal(hits[0]?.id, 'PR2', text);
  }
});

test('entityHits: שם מלא ← החזק ביותר; קוד מדויק; מילה ומספר מהשם', () => {
  assert.deepEqual(Converse.entityHits('מגדל A', CATS).map((h) => [h.field, h.id, h.score])[0], ['building', '10', 3]);
  assert.equal(Converse.entityHits('PR1', CATS)[0].id, 'PR1');
  assert.equal(Converse.entityHits('נהריה 12', CATS)[0].score, 2);
  assert.equal(Converse.entityHits('חניון', CATS)[0].field, 'building');
});

test('entityHits: ספק לפי מילה מהשם ("מהמלטה של אבי" ← מלטות אבי)', () => {
  const hits = Converse.entityHits('זה מהמלטה של אבי', CATS);
  assert.ok(hits.some((h) => h.field === 'supplier' && h.id === '600123'));
});

test('entityHits: מילה כללית או מילת קישור — לא התאמה', () => {
  assert.deepEqual(Converse.entityHits('של', CATS), []);
  assert.deepEqual(Converse.entityHits('מגרש', CATS), []);
  assert.deepEqual(Converse.entityHits('10 שקי מלט', CATS), []);
});

test('turn: מזהה שלא בקטלוג נזרק; שדה שאינו מותר נזרק; אפשרות אחת ב-candidates ← confirm', async (t) => {
  Fakes.claude(t, () => ({
    say: 'בסדר',
    actions: [
      act('set', { field: 'project', id: 'PR999' }),
      act('set', { field: 'company', id: 'x' }),
      act('set', { field: 'project', id: 'PR2' }),
      act('candidates', { field: 'building', ids: ['10', '99'], text: 'מגדל A?' }),
      act('items', { text: '' }),
      act('nonsense')
    ]
  }));
  const r = await Converse.turn({ flow: 'purchase_demand', step: 'items', text: 'נהריה', catalogs: CATS, fields: ['project', 'building'] });
  assert.deepEqual(r.actions, [
    { type: 'set', field: 'project', id: 'PR2', text: '' },
    { type: 'confirm', field: 'building', id: '10', text: 'מגדל A?' }
  ]);
  assert.equal(r.say, 'בסדר');
});

test('turn: ה-AI מקבל את השאלה, המצב, ההתאמות והקטלוגים', async (t) => {
  const fake = Fakes.claude(t, () => ({ say: '', actions: [act('chat')] }));
  await Converse.turn({ flow: 'goods_receipt', step: 'supplier', asked: 'איזה ספק?', text: 'מהמלטה של אבי', state: { project: 'PR1' }, catalogs: CATS, log: [{ who: 'bot', text: 'שלום' }], notes: ['כלל'] });
  const input = JSON.parse(fake.calls[0].opts.content[0].text);
  assert.equal(input.task, 'converse');
  assert.equal(input.flow, 'goods_receipt');
  assert.equal(input.asked, 'איזה ספק?');
  assert.deepEqual(input.state, { project: 'PR1' });
  assert.ok(input.hits.some((h) => h.id === '600123'));
  assert.equal(input.catalogs.supplier.length, 2);
  assert.deepEqual(input.notes, ['כלל']);
  assert.equal(fake.calls[0].opts.feature, 'priority.converse');
});

test('turn: קטלוג גדול נשלח חלקי — ההתאמות קודם', async (t) => {
  const big = Array.from({ length: 200 }, (_, i) => ({ id: `P${i}`, name: `פרויקט מספר ${i} עיר${i}` }));
  big.push({ id: 'PX', name: 'קריית שמונה' });
  const fake = Fakes.claude(t, () => ({ say: 'x', actions: [] }));
  await Converse.turn({ flow: 'purchase_demand', step: 'project', text: 'קריית שמונה', catalogs: { project: big } });
  const sent = JSON.parse(fake.calls[0].opts.content[0].text).catalogs.project;
  assert.ok(sent.length < 40);
  assert.equal(sent[0].id, 'PX');
});

test('turn: בלי AI / תקלה / תשובה ריקה ← null (הזרימה ממשיכה כמו קודם)', async (t) => {
  t.mock.method(Claude, 'isEnabled', () => false);
  assert.equal(await Converse.turn({ text: 'נהריה', catalogs: CATS }), null);
  t.mock.restoreAll();
  Fakes.claude(t, () => { throw new Error('נפל'); });
  assert.equal(await Converse.turn({ text: 'נהריה', catalogs: CATS }), null);
  t.mock.restoreAll();
  Fakes.claude(t, () => ({ say: '', actions: [act('set', { field: 'project', id: 'nope' })] }));
  assert.equal(await Converse.turn({ text: 'נהריה', catalogs: CATS }), null);
});

test('remember: יומן קצר של השיחה, עד 8 שורות', () => {
  const s = {};
  for (let i = 0; i < 12; i++) Converse.remember(s, i % 2 ? 'bot' : 'user', `הודעה ${i}`);
  assert.equal(s.talkLog.length, 8);
  assert.equal(s.talkLog.at(-1).text, 'הודעה 11');
  assert.equal(Converse.withSay('', 'שאלה'), 'שאלה');
  assert.equal(Converse.withSay('הסבר', 'שאלה'), 'הסבר\n\nשאלה');
});
