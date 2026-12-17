'use strict';
/**
 * 🚗 "מי החזיק ברכב" — שאלה אחת לתפעול 360 לכל הזוגות (רכב, תאריך) של חשבונית.
 * התוכנית, סעיף 2. אין במשימון עותק של היומן: שואלים ברגע הפיצול, ושומרים עם הפיצול רק את התשובות.
 *
 * מול המערכת הישנה של תפעול 360 (הגשר, עד שמודול צי הרכב של v2 עולה):
 *   1. ‎vehicle_assignments‎ (יומן הרכבים — ‎docs/specs/vehicle-assignments-log.md‎ בריפו ‎tiful360‎) — לפי התאריך;
 *   2. אין עדיין יומן שם (המשאב לא מוכר) — המחזיק **הנוכחי** (‎assets.current_owner_id‎, ‎employee_vehicles‎), עם סימון
 *      ‎basis: 'current'‎, כי לחיוב ישן זו אולי לא התשובה. המסך מראה את זה.
 * כש-v2 עולה מתחלף רק ‎fetchAnswers‎ (שאילתה אחת ‎vehicles.holders‎ שם), והפיצול לא משתנה.
 */
const Tiful360 = require('../integrations').Tiful360;
const Plates = require('./plates');
const { keyOf } = require('./invoice-split');

/** מספר רישוי ← הצורות שבהן הוא עשוי להיות שמור שם (ספרות, עם מקפים) — לסינון ‎in‎ */
const variants = (plates) => [...new Set(plates.flatMap((p) => [p, Plates.format(p)]))];

const empOf = (e) => (e ? {
  id: String(e.id), name: String(e.full_name ?? '').trim(), code: String(e.employee_code ?? '').trim(),
  left: e.status === 'inactive' || e.status === 'terminated' || Boolean(e.end_date && e.end_date < new Date().toISOString().slice(0, 10))
} : null);

/**
 * החלק הטהור: ‎pairs‎ (‎[{ plate, date }]‎) + שיוכים (‎[{ license_plate, employee_id, start_date, end_date, status, kind }]‎) + עובדים לפי id
 * ← ‎{ "<plate>|<date>": { status, employee, candidates, basis } }‎. יום מסירה (שני שיוכים בתוקף) — "לא חד-משמעי".
 */
function resolve(pairs, assignments, employees, basis = 'log') {
  const byPlate = new Map();
  for (const a of assignments) {
    if (a.status === 'void') continue;
    const p = Plates.normalize(a.license_plate);
    if (!p) continue;
    if (!byPlate.has(p)) byPlate.set(p, []);
    byPlate.get(p).push(a);
  }
  const out = {};
  for (const { plate, date } of pairs) {
    const list = byPlate.get(plate) ?? [];
    const valid = basis === 'current' ? list : list.filter((a) => (!date || String(a.start_date ?? '') <= date) && (!date || !a.end_date || String(a.end_date) >= date));
    const people = [...new Map(valid.map((a) => [String(a.employee_id), employees.get(String(a.employee_id))]).filter(([, e]) => e)).values()];
    const k = keyOf(plate, date);
    if (people.length === 1) out[k] = { status: 'ok', employee: people[0], basis: basis === 'current' ? 'current' : (valid[0].kind || 'log') };
    else if (people.length > 1) out[k] = { status: 'ambiguous', candidates: people, basis };
    else out[k] = { status: 'none', basis };
  }
  return out;
}

async function employeesById(ids) {
  const uniq = [...new Set(ids.map(String).filter(Boolean))];
  if (!uniq.length) return new Map();
  const rows = [];
  for (let i = 0; i < uniq.length; i += 100) rows.push(...await Tiful360.listAll('employees', [{ column: 'id', op: 'in', value: uniq.slice(i, i + 100) }]));
  return new Map(rows.map((e) => [String(e.id), empOf(e)]));
}

/** התשובות לכל הזוגות. ‎{ answers, basis: 'log'|'current', at }‎. זורק ‎Tiful360Error‎ */
async function fetchAnswers(pairs) {
  const plates = [...new Set(pairs.map((p) => p.plate))];
  if (!plates.length) return { answers: {}, basis: 'log', at: new Date().toISOString() };
  try {
    const rows = [];
    for (let i = 0; i < plates.length; i += 50) {
      rows.push(...await Tiful360.listAll('vehicle_assignments', [{ column: 'license_plate', op: 'in', value: variants(plates.slice(i, i + 50)) }]));
    }
    const emps = await employeesById(rows.map((r) => r.employee_id));
    return { answers: resolve(pairs, rows, emps, 'log'), basis: 'log', at: new Date().toISOString() };
  } catch (err) {
    if (!err.unknownResource) throw err;
  }
  // הגשר עוד לא קיים בתפעול 360 — המחזיק הנוכחי
  const current = [];
  for (let i = 0; i < plates.length; i += 50) {
    const v = variants(plates.slice(i, i + 50));
    const assets = await Tiful360.listAll('assets', [{ column: 'license_plate', op: 'in', value: v }]);
    current.push(...assets.filter((a) => a.current_owner_id).map((a) => ({ license_plate: a.license_plate, employee_id: a.current_owner_id })));
    const priv = await Tiful360.listAll('employee_vehicles', [{ column: 'license_plate', op: 'in', value: v }]);
    current.push(...priv.map((x) => ({ license_plate: x.license_plate, employee_id: x.employee_id })));
  }
  const emps = await employeesById(current.map((r) => r.employee_id));
  return { answers: resolve(pairs, current, emps, 'current'), basis: 'current', at: new Date().toISOString() };
}

/** עובדים פעילים לבחירה בחלון "שייך" */
async function searchEmployees(q) {
  const rows = await Tiful360.openApi('list', 'employees', { search: String(q ?? '').slice(0, 60), limit: 20, filters: [{ column: 'status', op: 'eq', value: 'active' }] });
  return (rows.rows ?? []).map(empOf);
}

const KINDS = ['permanent', 'temporary', 'replacement', 'private'];

/**
 * "שייך" מתוך הפיצול ← שורה ביומן הרכבים של תפעול 360. הרכב חייב להיות רשום שם (נכס או רכב פרטי).
 * ‎{ plate, employeeId, from, to, kind, note }‎. זורק ‎Tiful360Error‎ / ‎Error‎ עם ‎status‎.
 */
async function assign({ plate, employeeId, from, to, kind = 'temporary', note = '' }) {
  const p = Plates.normalize(plate);
  if (!p) throw Object.assign(new Error('מספר רכב לא תקין'), { status: 400 });
  if (!employeeId) throw Object.assign(new Error('צריך לבחור עובד'), { status: 400 });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(from ?? ''))) throw Object.assign(new Error('תאריך התחלה לא תקין'), { status: 400 });
  if (to && (!/^\d{4}-\d{2}-\d{2}$/.test(String(to)) || to < from)) throw Object.assign(new Error('תאריך הסיום לא תקין'), { status: 400 });
  const v = variants([p]);
  const data = { license_plate: p, employee_id: String(employeeId), kind: KINDS.includes(kind) ? kind : 'temporary', start_date: from, end_date: to || null, notes: String(note).slice(0, 200) };
  if (kind === 'private') {
    const priv = (await Tiful360.listAll('employee_vehicles', [{ column: 'license_plate', op: 'in', value: v }]))[0];
    if (!priv) throw Object.assign(new Error('הרכב הפרטי לא רשום בתפעול 360 — להוסיף אותו בכרטיס העובד שם'), { status: 409 });
    data.employee_vehicle_id = priv.id;
  } else {
    const asset = (await Tiful360.listAll('assets', [{ column: 'license_plate', op: 'in', value: v }]))[0];
    if (!asset) throw Object.assign(new Error(`הרכב ${Plates.format(p)} לא רשום בתפעול 360 — לפתוח אותו שם כנכס, ואז לשייך`), { status: 409 });
    data.asset_id = asset.id;
  }
  return Tiful360.createRow('vehicle_assignments', data);
}

module.exports = { resolve, fetchAnswers, searchEmployees, assign, KINDS };
