'use strict';
/**
 * 🚗 פיצול חשבונית ריכוז (פנגו, כביש 6, כביש 6 צפון, מנהרות הכרמל) לפי עובד — החלק הטהור, בלי רשת ובלי מסד.
 * התוכנית: "תוכנית — יומן תחלופת רכבים ופיצול חשבוניות רכב (17.12.26).md", סעיף 3.
 *
 * הקלט: שורות הפירוט (רכב, תאריך, סכום לפני מע"מ), חיובים שאינם של רכב, והתשובות של תפעול 360 "מי החזיק ברכב" לכל זוג
 * (רכב, תאריך). הפלט: לכל עובד — לפני מע"מ, מע"מ וסה"כ; "לא משויך" (אין תשובה), "לבדיקה" (לא חד-משמעי), "כללי".
 * בלי תאריכים ובלי פירוט נסיעות בתוצאה.
 */
const Plates = require('./plates');
const Vat = require('./vat');

const keyOf = (plate, date) => `${Plates.normalize(plate) ?? String(plate)}|${String(date ?? '').slice(0, 10)}`;
const cents = (n) => Math.round(Number(n) * 100);
const fromCents = (c) => c / 100;

/** הזוגות (רכב, תאריך) לשאלה לתפעול 360 — כל זוג פעם אחת */
function pairsOf(lines) {
  const seen = new Map();
  for (const l of lines) {
    const plate = Plates.normalize(l.plate);
    if (!plate) continue;
    const k = keyOf(plate, l.date);
    if (!seen.has(k)) seen.set(k, { plate, date: String(l.date ?? '').slice(0, 10), time: l.time || '' });
  }
  return [...seen.values()];
}

/**
 * ‎lines‎ — ‎[{ plate, date, net }]‎; ‎fees‎ — ‎[{ desc, net }]‎; ‎answers‎ — ‎{ "<plate>|<date>": { status: 'ok'|'ambiguous'|'none',
 * employee: { id, name, code, left }, basis, candidates: [...] } }‎; ‎choices‎ — מה שהמשתמש בחר ב"לבדיקה":
 * ‎{ "<plate>|<date>": "<employee id>" | "half" }‎; ‎totalNet‎ — הסכום שבחשבונית (לבדיקה), אם ידוע.
 */
function split({ lines = [], fees = [], answers = {}, choices = {}, totalNet = null }) {
  const people = new Map(); // id → { id, name, code, left, plates:Set, net(c), vat(c) }
  const unassigned = new Map(); // plate → { plate, net, vat, count, from, to }
  const check = new Map(); // key → { key, plate, date, net, vat, count, candidates }
  const bad = []; // שורות בלי מספר רישוי תקין

  const add = (emp, plate, netC, vatC) => {
    const id = String(emp.id);
    if (!people.has(id)) people.set(id, { id, name: emp.name || '', code: emp.code || '', left: Boolean(emp.left), plates: new Set(), net: 0, vat: 0 });
    const p = people.get(id);
    p.plates.add(Plates.format(plate));
    p.net += netC; p.vat += vatC;
  };

  for (const l of lines) {
    const plate = Plates.normalize(l.plate);
    const netC = cents(l.net);
    const vatC = Math.round(netC * Vat.rateOn(l.date));
    if (!plate) { bad.push({ plate: String(l.plate ?? ''), net: netC, vat: vatC }); continue; }
    const k = keyOf(plate, l.date);
    const a = answers[k] ?? { status: 'none' };
    const choice = choices[k];
    if (a.status === 'ok' && a.employee) { add(a.employee, plate, netC, vatC); continue; }
    if (a.status === 'ambiguous' && choice) {
      const cands = a.candidates ?? [];
      if (choice === 'half' && cands.length >= 2) {
        // חצי-חצי: אגורה עודפת לראשון
        const n = cands.length;
        cands.forEach((c, i) => {
          const part = Math.floor(netC / n) + (i < netC % n ? 1 : 0);
          const vpart = Math.floor(vatC / n) + (i < vatC % n ? 1 : 0);
          add(c, plate, part, vpart);
        });
        continue;
      }
      const picked = cands.find((c) => String(c.id) === String(choice));
      if (picked) { add(picked, plate, netC, vatC); continue; }
    }
    if (a.status === 'ambiguous') {
      if (!check.has(k)) check.set(k, { key: k, plate: Plates.format(plate), date: k.split('|')[1], net: 0, vat: 0, count: 0, candidates: a.candidates ?? [] });
      const c = check.get(k); c.net += netC; c.vat += vatC; c.count += 1;
      continue;
    }
    if (!unassigned.has(plate)) unassigned.set(plate, { plate: Plates.format(plate), raw: plate, net: 0, vat: 0, count: 0, from: '', to: '' });
    const u = unassigned.get(plate);
    const d = String(l.date ?? '').slice(0, 10);
    u.net += netC; u.vat += vatC; u.count += 1;
    if (d && (!u.from || d < u.from)) u.from = d;
    if (d && (!u.to || d > u.to)) u.to = d;
  }

  const general = fees.map((f) => {
    const netC = cents(f.net);
    const vatC = Math.round(netC * Vat.rateOn(f.date));
    return { desc: String(f.desc ?? 'חיוב כללי'), net: netC, vat: vatC };
  });
  for (const b of bad) general.push({ desc: `שורה בלי מספר רכב תקין${b.plate ? ` (${b.plate})` : ''}`, net: b.net, vat: b.vat });

  const employees = [...people.values()].sort((a, b) => a.name.localeCompare(b.name, 'he'));
  const all = [...employees, ...unassigned.values(), ...check.values(), ...general];
  let netSum = all.reduce((s, r) => s + r.net, 0);

  // סכום החשבונית: פער של אגורות (עיגול לכל שורה) נוסף לשורה הגדולה; פער גדול יותר — לא נוגעים, ומסמנים
  let sumOk = null;
  if (totalNet !== null && totalNet !== undefined && Number.isFinite(Number(totalNet)) && Number(totalNet) > 0) {
    const diff = cents(totalNet) - netSum;
    if (diff !== 0 && Math.abs(diff) <= Math.max(5, lines.length) && all.length) {
      const big = all.reduce((m, r) => (r.net > m.net ? r : m), all[0]);
      big.net += diff;
      netSum += diff;
    }
    sumOk = cents(totalNet) === netSum;
  }

  const out = (r) => ({ ...r, net: fromCents(r.net), vat: fromCents(r.vat), gross: fromCents(r.net + r.vat) });
  const vatSum = all.reduce((s, r) => s + r.vat, 0);
  return {
    employees: employees.map((p) => out({ ...p, plates: [...p.plates] })),
    unassigned: [...unassigned.values()].map(out),
    check: [...check.values()].map(out),
    general: general.map(out),
    totals: { net: fromCents(netSum), vat: fromCents(vatSum), gross: fromCents(netSum + vatSum) },
    sumOk,
    ready: unassigned.size === 0 && check.size === 0
  };
}

/** שורות לאקסל: עובד, מספר עובד, רכבים, לפני מע"מ, מע"מ, סה"כ — ובסוף לא משויך / לבדיקה / כללי */
function sheetRows(result, head = {}) {
  const rows = [];
  if (head.supplier) rows.push([`${head.supplier} · חשבונית ${head.number ?? ''} · תקופה ${head.period ?? ''}`]);
  rows.push(['עובד', 'מספר עובד', 'רכב', 'לפני מע"מ', 'מע"מ', 'סה"כ']);
  for (const e of result.employees) rows.push([e.name, e.code, e.plates.join(', '), e.net, e.vat, e.gross]);
  for (const u of result.unassigned) rows.push(['לא משויך', '', u.plate, u.net, u.vat, u.gross]);
  for (const c of result.check) rows.push(['לבדיקה', '', c.plate, c.net, c.vat, c.gross]);
  for (const g of result.general) rows.push([g.desc, '', '', g.net, g.vat, g.gross]);
  rows.push(['סה"כ', '', '', result.totals.net, result.totals.vat, result.totals.gross]);
  return rows;
}

module.exports = { split, pairsOf, keyOf, sheetRows };
