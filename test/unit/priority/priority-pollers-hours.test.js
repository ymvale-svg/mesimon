'use strict';
/**
 * 💰 הקריאות מפריוריטי ברקע (דוח הטרנזקציות של נובמבר, 30.11.26): התראות הזמנות רכש, "ממתין לאישורך" ואישורי דרישות —
 * רק בשעות העבודה (היו כל 10 דקות, 24/7). וצירופי תת פרק ומשאב מקטלוג הפריטים — נשמרים במסד לשבוע.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Ports = require('../../../server/core').Ports;
const WaBot = require('../../../server/whatsapp/wa-bot');
const PoNotify = require('../../../server/priority/po-notify');
const Waiting = require('../../../server/priority/priority-waiting');
const Approvals = require('../../../server/priority/priority-approvals');
const PurchaseDemand = require('../../../server/priority/purchase-demand');
const Settings = require('../../../server/priority/priority-settings');
const WaActions = require('../../../server/whatsapp/wa-actions');

boot();

/** כל קריאה לפריוריטי נרשמת; ‎reads‎ — מה שחוזר */
function priority(t, reads = {}) {
  const calls = [];
  const wrap = (name, fn) => async (...a) => { calls.push(name); return fn(...a); };
  Fakes.priority(t, Object.fromEntries(['finalOrders', 'approvalScreens', 'waitingDocs', 'priorityUsers', 'waitingDemands', 'budgetPairs']
    .map((n) => [n, wrap(n, reads[n] ?? (async () => []))])));
  return calls;
}
function hours(t, open) {
  t.mock.method(WaBot, 'workHours', () => open);
  t.after(Ports.provide('waBot', { workHours: () => open }));
}

test('התראות הזמנות רכש — מחוץ לשעות העבודה אין סבב; בשעות העבודה — יש', async (t) => {
  t.mock.method(Settings, 'poNotifyCompanies', () => ['test11']);
  t.mock.method(WaActions, 'byKey', () => ({ enabled: true }));
  t.mock.method(console, 'error', () => {});
  const calls = priority(t);
  hours(t, false);
  await PoNotify.tick();
  assert.deepEqual(calls, []);
  t.mock.method(WaBot, 'workHours', () => true);
  await PoNotify.tick();
  assert.ok(calls.includes('finalOrders'), 'בשעות העבודה — קורא את ההזמנות');
});

test('"ממתין לאישורך" — מחוץ לשעות העבודה אין סבב ברקע; "רענון" (‎force‎) — כן', async (t) => {
  hours(t, false);
  D.setSetting('priority_waiting_state', {});
  const calls = priority(t);
  assert.equal(await Waiting.sweep(), null);
  assert.deepEqual(calls, []);
  await Waiting.sweep({ force: true });
  assert.ok(calls.length > 0, 'רענון ידני — פונה לפריוריטי');
});

test('אישורי דרישות — מחוץ לשעות העבודה אין סבב; בשעות העבודה — יש', async (t) => {
  t.mock.method(Settings, 'pdNotifyCompanies', () => ['test11']);
  const calls = priority(t);
  hours(t, false);
  assert.deepEqual(await Approvals.sweep(async () => true), []);
  assert.deepEqual(calls, []);
  t.after(Ports.provide('waBot', { workHours: () => true }));
  await Approvals.sweep(async () => true, { force: true });
  assert.deepEqual(calls, ['waitingDemands'], 'בשעות העבודה — קורא את הדרישות');
});

test('צירופי תת פרק ומשאב — נשמרים במסד לשבוע: הקטלוג נסרק פעם אחת, גם אחרי הפעלה מחדש', async (t) => {
  D.run("DELETE FROM settings WHERE key = 'priority_budget_pairs:test11'");
  const PAIRS = [{ chapter: '20', chapterDes: 'שלד', topic: '20-10', topicDes: 'בטון', n: 5 }];
  const calls = priority(t, { budgetPairs: async () => PAIRS });
  assert.deepEqual(await PurchaseDemand._budgetPairsOf('test11'), PAIRS);
  assert.deepEqual(await PurchaseDemand._budgetPairsOf('test11'), PAIRS);
  assert.deepEqual(calls, ['budgetPairs'], 'פעם אחת');
  // ישן משבוע — נסרק שוב
  D.setSetting('priority_budget_pairs:test11', { at: '2026-01-01T00:00:00Z', list: PAIRS });
  await PurchaseDemand._budgetPairsOf('test11');
  assert.deepEqual(calls, ['budgetPairs', 'budgetPairs']);
});

test('צירופים: פריוריטי חסמה (מכסה) — מה שנשמר, גם אם ישן', async (t) => {
  const OLD = [{ chapter: '30', chapterDes: 'חשמל', topic: '30-10', topicDes: 'כבלים', n: 1 }];
  D.setSetting('priority_budget_pairs:test11', { at: '2026-01-01T00:00:00Z', list: OLD });
  priority(t, { budgetPairs: async () => { throw new Error('API read transactions limit exceeded'); } });
  assert.deepEqual(await PurchaseDemand._budgetPairsOf('test11'), OLD);
});
