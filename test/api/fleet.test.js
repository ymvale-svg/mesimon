'use strict';
/**
 * 🚗 חשבוניות רכב מקצה לקצה: השרת האמיתי מול "תפעול 360" מקומי (שרת ‎open-api‎ מזויף עם יומן רכבים).
 * מי רואה (הנהלה / מנהלי מערכת / כספים — לא עובד), העלאת CSV ← פיצול לפי עובד, "בחר" ביום החלפה, "שייך" רכב
 * לא משויך (נכתב ליומן בתפעול 360), אקסל, וחשבונית שכבר פוצלה.
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const Server = require('./server');

let srv; let admin; let emp; let tiful;
const worker = { name: 'עובד רכב', email: 'car-worker@test.local', password: 'Car-Pass-123' };
const EMPS = [{ id: 'e1', full_name: 'אבי כהן', employee_code: '101', status: 'active' }, { id: 'e2', full_name: 'בני לוי', employee_code: '102', status: 'active' }];
const ASSETS = [{ id: 'a1', license_plate: '12-345-67', current_owner_id: 'e2' }, { id: 'a2', license_plate: '1111111', current_owner_id: null }];
const LOG = [
  { license_plate: '12-345-67', employee_id: 'e1', start_date: '2026-01-01', end_date: '2026-11-10', kind: 'permanent' },
  { license_plate: '1234567', employee_id: 'e2', start_date: '2026-11-10', end_date: null, kind: 'permanent' }
];
const created = [];

const inF = (b, col) => b.filters?.find((f) => f.column === col)?.value ?? [];
before(async () => {
  tiful = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const b = JSON.parse(body || '{}');
      let out = { ok: false, error: 'לא ידוע' };
      if (req.headers.authorization !== 'Bearer open-key' || b.company_id !== 'co-1') out = { ok: false, error: 'אין הרשאה' };
      else if (b.action === 'create' && b.resource === 'vehicle_assignments') { created.push(b.data); LOG.push({ ...b.data }); out = { ok: true, row: { id: `va${created.length}` } }; }
      else if (b.resource === 'vehicle_assignments') out = { ok: true, rows: LOG.filter((r) => inF(b, 'license_plate').includes(r.license_plate)) };
      else if (b.resource === 'assets') out = { ok: true, rows: ASSETS.filter((r) => inF(b, 'license_plate').includes(r.license_plate)) };
      else if (b.resource === 'employees') out = { ok: true, rows: b.search ? EMPS.filter((e) => e.full_name.includes(b.search)) : EMPS.filter((e) => inF(b, 'id').includes(e.id)) };
      res.writeHead(out.ok ? 200 : 400, { 'content-type': 'application/json' });
      res.end(JSON.stringify(out));
    });
  });
  await new Promise((r) => tiful.listen(0, '127.0.0.1', r));
  srv = await Server.start({
    env: { TIFUL360_OPEN_API_URL: `http://127.0.0.1:${tiful.address().port}/functions/v1/open-api`, TIFUL360_OPEN_API_KEY: 'open-key', TIFUL360_COMPANY_ID: 'co-1' }
  });
  admin = await srv.login(Server.ADMIN.email, Server.ADMIN.password);
  const r = await srv.api('POST', '/api/admin/users', { cookie: admin, body: { ...worker, role: 'employee', invite: false } });
  assert.equal(r.status, 201, r.text);
  emp = await srv.login(worker.email, worker.password);
});
after(async () => {
  await srv?.stop();
  await new Promise((r) => tiful?.close(r));
});

const as = (cookie) => (method, path, body) => srv.api(method, path, { cookie, body });
const csvFile = (name, rows) => ({ name, mime: 'text/csv', data: Buffer.from(rows.map((r) => r.join(',')).join('\n')).toString('base64') });

test('עובד לא רואה חשבוניות רכב (403, בלי לשונית); מנהל מערכת — כן', async () => {
  assert.equal((await as(emp)('GET', '/api/priority/me')).json.vehicles, false);
  assert.equal((await as(emp)('GET', '/api/fleet/splits')).status, 403);
  assert.equal((await as(emp)('POST', '/api/fleet/splits', csvFile('x.csv', [['רכב', 'תאריך', 'סכום']]))).status, 403);
  assert.equal((await srv.api('GET', '/api/fleet/splits')).status, 401);
  assert.equal((await as(admin)('GET', '/api/priority/me')).json.vehicles, true);
  const l = await as(admin)('GET', '/api/fleet/splits');
  assert.equal(l.status, 200);
  assert.equal(l.json.connected, true);
});

test('העלאה ← פיצול לפי עובד; יום החלפה — בחר; לא משויך — שייך; אקסל', async () => {
  const up = await as(admin)('POST', '/api/fleet/splits', csvFile('Pango 11-2026.csv', [
    ['מספר רכב', 'תאריך', 'שעה', 'סכום'],
    ['12-345-67', '03/11/2026', '08:00', '11.80'],
    ['1234567', '10/11/2026', '12:00', '23.60'],
    ['1234567', '20/11/2026', '09:00', '5.90'],
    ['11-111-11', '05/11/2026', '07:30', '2.36']
  ]));
  assert.equal(up.status, 201, up.text);
  const s = up.json.split;
  assert.equal(s.supplier, 'פנגו');
  assert.equal(s.basis, 'log');
  assert.equal(s.status, 'open');
  assert.deepEqual(s.result.employees.map((e) => [e.name, e.net]), [['אבי כהן', 10], ['בני לוי', 5]]);
  assert.equal(s.result.check.length, 1);
  assert.equal(s.result.unassigned[0].plate, '11-111-11');
  assert.equal(s.result.totals.net, 37);
  assert.ok(!JSON.stringify(s).includes('08:00'), 'שעות לא נשמרות');

  // בחר: יום ההחלפה ← אבי
  const ch = await as(admin)('POST', `/api/fleet/splits/${s.id}/choose`, { key: s.result.check[0].key, choice: 'e1' });
  assert.equal(ch.status, 200, ch.text);
  assert.equal(ch.json.result.employees.find((e) => e.name === 'אבי כהן').net, 30);
  assert.equal((await as(admin)('POST', `/api/fleet/splits/${s.id}/choose`, { key: s.result.check[0].key, choice: 'zzz' })).status, 400);

  // חיפוש עובד ו"שייך"
  const emps = await as(admin)('GET', '/api/fleet/employees?q=' + encodeURIComponent('בני'));
  assert.deepEqual(emps.json.employees.map((e) => e.name), ['בני לוי']);
  const asg = await as(admin)('POST', `/api/fleet/splits/${s.id}/assign`, { plate: '1111111', employeeId: 'e2', from: '2026-11-01', to: '2026-11-30', kind: 'temporary' });
  assert.equal(asg.status, 200, asg.text);
  assert.equal(created.length, 1);
  assert.equal(created[0].asset_id, 'a2');
  assert.equal(asg.json.status, 'ready');
  assert.equal(asg.json.result.employees.find((e) => e.name === 'בני לוי').net, 7);

  const x = await as(admin)('GET', `/api/fleet/splits/${s.id}/xlsx`);
  assert.equal(x.status, 200);
  assert.match(x.headers.get('content-type'), /spreadsheetml/);
  assert.equal((await as(emp)('GET', `/api/fleet/splits/${s.id}`)).status, 403);
  assert.equal((await as(admin)('GET', '/api/fleet/splits/99999')).status, 404);
});

test('קובץ לא מתאים — שגיאה שהמשתמש מבין (400)', async () => {
  const r = await as(admin)('POST', '/api/fleet/splits', csvFile('a.csv', [['שם', 'עיר'], ['א', 'ב']]));
  assert.equal(r.status, 400);
  assert.match(r.json.error, /מספר רכב/);
});
