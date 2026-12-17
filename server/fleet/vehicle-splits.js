'use strict';
/**
 * 🚗 הפיצולים: מעלים חשבונית ← קוראים ← שואלים את תפעול 360 ← מחשבים ← שומרים. אחר כך: "בחר" (לבדיקה), "שייך" (לא משויך),
 * "שאל שוב" ואקסל. התוכנית, סעיף 3.
 */
const D = require('../core').Db;
const Xlsx = require('../core').XlsxWrite;
const TollRead = require('./toll-read');
const Holders = require('./vehicle-holders');
const Split = require('./invoice-split');

const parse = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };
const nameOf = (id) => (id ? D.get('SELECT full_name FROM users WHERE id = ?', id)?.full_name ?? '' : '');

function shape(row) {
  if (!row) return null;
  return {
    id: row.id, supplier: row.supplier, number: row.invoice_no, period: row.period, fileName: row.file_name, source: row.source,
    totalNet: row.total_net, basis: row.basis, answeredAt: row.answered_at, status: row.status,
    lineCount: parse(row.lines_json, []).length,
    result: parse(row.result_json, {}), choices: parse(row.choices_json, {}),
    by: nameOf(row.created_by), createdAt: row.created_at, updatedAt: row.updated_at
  };
}

function compute(row, answers, choices) {
  return Split.split({ lines: parse(row.lines_json, []), fees: parse(row.fees_json, []), answers, choices, totalNet: row.total_net });
}

function save(id, patch) {
  const cols = Object.keys(patch);
  D.run(`UPDATE vehicle_splits SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`, ...cols.map((c) => patch[c]), D.nowIso(), id);
}

/** אותה חשבונית (ספק + מספר) שכבר פוצלה. ‎null‎ — אין */
const duplicateOf = (supplier, number) => (supplier && number
  ? shape(D.get('SELECT * FROM vehicle_splits WHERE supplier = ? AND invoice_no = ? ORDER BY id DESC LIMIT 1', supplier, number))
  : null);

/**
 * חשבונית חדשה. ‎{ split }‎, או ‎{ duplicate }‎ כשהחשבונית כבר פוצלה (אלא אם ‎force‎). זורק ‎ReadError‎ / ‎Tiful360Error‎.
 */
async function create(actor, file, { force = false } = {}) {
  const inv = await TollRead.read(file, actor.id);
  const dup = duplicateOf(inv.supplier, inv.number);
  if (dup && !force) return { duplicate: dup };
  const pairs = Split.pairsOf(inv.lines);
  const { answers, basis, at } = await Holders.fetchAnswers(pairs);
  // בלי שעה: רק רכב, תאריך וסכום נשמרים
  const lines = inv.lines.map((l) => ({ plate: l.plate, date: l.date, net: l.net }));
  const now = D.nowIso();
  const res = D.run(
    `INSERT INTO vehicle_splits (supplier, invoice_no, period, file_name, source, total_net, lines_json, fees_json, answers_json, basis, answered_at, created_by, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    inv.supplier, inv.number, inv.period, String(file.name ?? '').slice(0, 120), inv.source, inv.totalNet,
    JSON.stringify(lines), JSON.stringify(inv.fees), JSON.stringify(answers), basis, at, actor.id, now, now);
  const id = Number(res.lastInsertRowid);
  const row = D.get('SELECT * FROM vehicle_splits WHERE id = ?', id);
  const result = compute(row, answers, {});
  save(id, { result_json: JSON.stringify(result), status: result.ready ? 'ready' : 'open' });
  return { split: get(id) };
}

const get = (id) => shape(D.get('SELECT * FROM vehicle_splits WHERE id = ?', Number(id)));

const list = (limit = 30) => D.all('SELECT * FROM vehicle_splits ORDER BY id DESC LIMIT ?', limit).map((r) => {
  const s = shape(r);
  delete s.choices;
  return s;
});

function rowOr404(id) {
  const row = D.get('SELECT * FROM vehicle_splits WHERE id = ?', Number(id));
  if (!row) throw Object.assign(new Error('הפיצול לא נמצא'), { status: 404 });
  return row;
}

function recompute(row, answers, choices) {
  const result = compute(row, answers, choices);
  save(row.id, { answers_json: JSON.stringify(answers), choices_json: JSON.stringify(choices), result_json: JSON.stringify(result), status: result.ready ? 'ready' : 'open' });
  return get(row.id);
}

/** "בחר" בשורה לבדיקה: ‎key‎ = "<plate>|<date>", ‎choice‎ = id של אחד המועמדים, או "half" */
function choose(id, key, choice) {
  const row = rowOr404(id);
  const answers = parse(row.answers_json, {});
  const a = answers[key];
  if (!a || a.status !== 'ambiguous') throw Object.assign(new Error('השורה הזאת לא מחכה לבחירה'), { status: 400 });
  if (choice !== 'half' && !(a.candidates ?? []).some((c) => String(c.id) === String(choice))) throw Object.assign(new Error('הבחירה אינה אחד המועמדים'), { status: 400 });
  const choices = { ...parse(row.choices_json, {}), [key]: String(choice) };
  return recompute(row, answers, choices);
}

/** שואל שוב את תפעול 360 (אחרי שיוך שם, או כשהתשובה ישנה) */
async function refresh(id) {
  const row = rowOr404(id);
  const pairs = Split.pairsOf(parse(row.lines_json, []));
  const { answers, basis, at } = await Holders.fetchAnswers(pairs);
  save(row.id, { basis, answered_at: at });
  return recompute(D.get('SELECT * FROM vehicle_splits WHERE id = ?', row.id), answers, parse(row.choices_json, {}));
}

/** "שייך" רכב לא משויך ← יומן הרכבים בתפעול 360 ← שואל שוב */
async function assign(id, actor, { plate, employeeId, from, to, kind }) {
  const row = rowOr404(id);
  await Holders.assign({ plate, employeeId, from, to, kind, note: `משימון · ${row.supplier} ${row.invoice_no} · ${actor.name}` });
  return refresh(row.id);
}

/** הקובץ לאקסל: ‎{ file, name }‎ */
function xlsx(id) {
  const row = rowOr404(id);
  const s = shape(row);
  const rows = Split.sheetRows(s.result, { supplier: s.supplier, number: s.number, period: s.period });
  const file = Xlsx.build(rows, { sheetName: 'לפי עובד', widths: [26, 12, 24, 14, 12, 14] });
  return { file, name: `${s.supplier || 'חשבונית רכב'} ${s.number || s.id} לפי עובד.xlsx` };
}

module.exports = { create, get, list, choose, refresh, assign, xlsx, duplicateOf };
