'use strict';
/**
 * 🧾 "רענון מפריוריטי" קורא מחדש גם את "חשבוניות פתוחות" (17.12.26): הוראת קבע של בזק שנרשמה בבוקר לא נראתה בסגירת החשבוניות עד
 * למחרת, כי הדוח נקרא רק פעם ביום. עכשיו — רענון של מי שרואה את סגירת החשבוניות מריץ אותו מחדש (‎force‎), ברקע.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Payments = require('../../../server/priority/payments');
const Unbilled = require('../../../server/priority/unbilled');

boot();
const act = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });

function setup(t) {
  Payments._reset();
  Fakes.priority(t, { payInvoices: async () => [], payLedger: async () => [], payReceipts: async () => [], payPartials: async () => [], payDeals: async () => [], priorityUsers: async () => [] });
  const calls = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  t.mock.method(Unbilled, 'sync', async (opts = {}) => { calls.push(Boolean(opts.force)); if (opts.force) await gate; return []; });
  return { forced: () => calls.filter(Boolean).length, release };
}

test('🧾 רענון של מנהל מערכת — "חשבוניות פתוחות" נקרא מחדש (force), ברקע; בינתיים "מתעדכן"; לחיצה כפולה — קריאה אחת', async (t) => {
  const s = setup(t);
  const admin = act(user({ role: 'admin' }));
  await Payments.report(admin, { refresh: true, today: '2026-12-17' });
  const r = await Payments.report(admin, { refresh: true, today: '2026-12-17' });
  assert.equal(s.forced(), 1, 'אחת בכל פעם');
  assert.equal(r.refreshing, true, 'עד שהדוח נקרא — המסך מתעדכן לבד');
  s.release();
  await Payments._idle();
  const after = await Payments.report(admin, { today: '2026-12-17' });
  assert.equal(after.refreshing, false);
  assert.equal(s.forced(), 1, 'כניסה בלי רענון — לא קוראים מחדש');
});

test('🧾 עובד שלא רואה את סגירת החשבוניות — הרענון לא קורא את "חשבוניות פתוחות"', async (t) => {
  const s = setup(t);
  await Payments.report(act(user({ role: 'employee' })), { refresh: true, today: '2026-12-17' });
  s.release();
  await Payments._idle();
  assert.equal(s.forced(), 0);
});
