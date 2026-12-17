'use strict';
/**
 * 🚗 השאלה לתפעול 360 (‎open-api‎, ‎fetch‎ מזויף): יומן הרכבים לפי תאריך; כשהיומן עוד לא קיים שם — המחזיק הנוכחי,
 * מסומן ‎basis: 'current'‎; "שייך" כותב שורה ליומן; בלי הגדרות — שגיאה ברורה, בלי פנייה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { VehicleHolders } = require('../../../server/fleet');
const { Tiful360 } = require('../../../server/integrations');

function setup(t, handler) {
  process.env.TIFUL360_OPEN_API_URL = 'https://tiful.example/functions/v1/open-api';
  process.env.TIFUL360_OPEN_API_KEY = 'k';
  process.env.TIFUL360_COMPANY_ID = 'c1';
  t.after(() => { for (const k of ['TIFUL360_OPEN_API_URL', 'TIFUL360_OPEN_API_KEY', 'TIFUL360_COMPANY_ID']) delete process.env[k]; });
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const b = JSON.parse(init.body);
    sent.push({ url, auth: init.headers.authorization, ...b });
    const [status, body] = handler(b);
    return new Response(JSON.stringify(body), { status });
  });
  return sent;
}
const EMPS = [{ id: 'e1', full_name: 'אבי כהן', employee_code: '101', status: 'active' }, { id: 'e2', full_name: 'בני לוי', employee_code: '102', status: 'active' }];
const pick = (b) => b.filters?.find((f) => f.column === 'id')?.value ?? [];

test('יומן הרכבים: שאלה אחת לכל הרכבים, תשובה לפי תאריך, עובד לפי id', async (t) => {
  const sent = setup(t, (b) => {
    if (b.resource === 'vehicle_assignments') return [200, { ok: true, rows: [{ license_plate: '12-345-67', employee_id: 'e1', start_date: '2026-01-01', end_date: null, kind: 'permanent' }] }];
    if (b.resource === 'employees') return [200, { ok: true, rows: EMPS.filter((e) => pick(b).includes(e.id)) }];
    return [400, { ok: false, error: 'x' }];
  });
  const r = await VehicleHolders.fetchAnswers([{ plate: '1234567', date: '2026-11-05' }]);
  assert.equal(r.basis, 'log');
  assert.equal(r.answers['1234567|2026-11-05'].employee.name, 'אבי כהן');
  assert.equal(sent[0].auth, 'Bearer k');
  assert.equal(sent[0].company_id, 'c1');
  assert.deepEqual(sent[0].filters[0], { column: 'license_plate', op: 'in', value: ['1234567', '12-345-67'] });
});

test('היומן עוד לא קיים בתפעול 360 — המחזיק הנוכחי, ‎basis: current‎', async (t) => {
  setup(t, (b) => {
    if (b.resource === 'vehicle_assignments') return [400, { ok: false, error: 'החלק "vehicle_assignments" אינו מוכר' }];
    if (b.resource === 'assets') return [200, { ok: true, rows: [{ id: 'a1', license_plate: '1234567', current_owner_id: 'e2' }] }];
    if (b.resource === 'employee_vehicles') return [200, { ok: true, rows: [] }];
    if (b.resource === 'employees') return [200, { ok: true, rows: EMPS.filter((e) => pick(b).includes(e.id)) }];
    return [400, { ok: false, error: 'x' }];
  });
  const r = await VehicleHolders.fetchAnswers([{ plate: '1234567', date: '2025-03-01' }]);
  assert.equal(r.basis, 'current');
  assert.equal(r.answers['1234567|2025-03-01'].employee.name, 'בני לוי');
});

test('שגיאה אחרת מתפעול 360 — לא נופלים בשקט ל"נוכחי"; מפתח שגוי — 502', async (t) => {
  setup(t, () => [401, { ok: false, error: 'מפתח לא תקין' }]);
  await assert.rejects(VehicleHolders.fetchAnswers([{ plate: '1234567', date: '2026-11-05' }]), (e) => e instanceof Tiful360.Tiful360Error && e.status === 502 && !e.unknownResource);
});

test('דפים של 200 עד שנגמר', async (t) => {
  const sent = setup(t, (b) => [200, { ok: true, rows: Array.from({ length: b.offset === 0 ? 200 : 3 }, (_, i) => ({ i })) }]);
  const rows = await Tiful360.listAll('assets');
  assert.equal(rows.length, 203);
  assert.deepEqual(sent.map((s) => s.offset), [0, 200]);
});

test('"שייך": מוצא את הנכס לפי מספר הרכב וכותב שורה ליומן; רכב לא רשום — 409', async (t) => {
  const sent = setup(t, (b) => {
    if (b.resource === 'assets') return [200, { ok: true, rows: b.filters[0].value.includes('1234567') ? [{ id: 'a1', license_plate: '1234567' }] : [] }];
    if (b.action === 'create') return [200, { ok: true, row: { id: 'va1' } }];
    return [400, { ok: false, error: 'x' }];
  });
  await VehicleHolders.assign({ plate: '12-345-67', employeeId: 'e1', from: '2026-11-01', to: '2026-11-30', kind: 'temporary', note: 'משימון' });
  const c = sent.find((s) => s.action === 'create');
  assert.equal(c.resource, 'vehicle_assignments');
  assert.deepEqual({ ...c.data, notes: undefined }, { license_plate: '1234567', employee_id: 'e1', kind: 'temporary', start_date: '2026-11-01', end_date: '2026-11-30', asset_id: 'a1', notes: undefined });
  await assert.rejects(VehicleHolders.assign({ plate: '7654321', employeeId: 'e1', from: '2026-11-01' }), (e) => e.status === 409);
  await assert.rejects(VehicleHolders.assign({ plate: '7654321', employeeId: 'e1', from: '2026-11-05', to: '2026-11-01' }), (e) => e.status === 400);
});

test('בלי הגדרות החיבור — 503, בלי פנייה', async (t) => {
  const calls = t.mock.method(globalThis, 'fetch', async () => new Response('{}'));
  assert.equal(Tiful360.vehiclesEnabled(), false);
  await assert.rejects(Tiful360.openApi('list', 'assets'), (e) => e.status === 503);
  assert.equal(calls.mock.callCount(), 0);
});
