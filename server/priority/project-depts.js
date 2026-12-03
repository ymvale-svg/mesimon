'use strict';
/**
 * 🏗️ פרויקטים ומנהלים — כל פרויקט בפריוריטי משויך למחלקה בעץ המחלקות של משימון (הוחלט 03.12.26, עם ישראל).
 *
 * מנהל המחלקה, **וכל מנהל מעליה בעץ**, הוא מנהל הפרויקט: הוא רואה את מסמכי הפרויקט גם כשמישהו אחר הכין אותם
 * (אלכס מכין חוזים וחשבונות חלקיים לטנגיז):
 *   • "שלחתי לאישור" (‎priority-waiting.js‎) — מה שממתין למישהו אחר, ומה שאושר / נדחה.
 *   • מסך התשלומים (‎payments.js‎) — השורות של הפרויקט.
 * "ממתין לאישורי" לא משתנה — רק מה שמחכה לחתימה שלו. ואין הודעות בוואטסאפ למנהל הפרויקט (הוחלט 03.12.26).
 *
 *   הנהלה › ביצוע › אתר חיפה (טנגיז) › מבואות דרומיים 207 (מתן)
 *   פרויקט 207 ← "מבואות דרומיים 207": מתן וטנגיז. פרויקט ← "אתר חיפה": טנגיז.
 *
 * השיוך — במסך "🏗️ פרויקטים" במשימון פריוריטי (מנהלי מערכת), טבלה ‎priority_projects‎. מנהל המחלקה — מעץ המחלקות,
 * לא מוגדר כאן. מסמך שאין בו קוד פרויקט — לפי שם הפרויקט.
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;
const Settings = require('./priority-settings');

const ORG = 1;

const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
/** שם להשוואה: בלי סימנים, בלי אותיות סופיות, רווח אחד */
const norm = (s) => String(s ?? '').replace(/["'`״׳]/g, '').replace(/[ךםןףץ]/g, (c) => FINALS[c]).replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase();
const key = (company, code) => `${company}:${code}`;
const nameKey = (company, name) => `${company}:${norm(name)}`;

/** כל השיוכים */
const rows = () => D.all('SELECT * FROM priority_projects WHERE org_id = ? AND department_id IS NOT NULL', ORG);

/** המנהלים של המחלקה ושל כל המחלקות שמעליה (הקרוב קודם) */
function managersOfDept(deptId) {
  const out = [];
  const seen = new Set();
  for (let cur = deptId; cur && !seen.has(cur);) {
    seen.add(cur);
    const d = D.get('SELECT manager_user_id, parent_id FROM departments WHERE id = ?', cur);
    if (!d) break;
    if (d.manager_user_id && !out.includes(d.manager_user_id)) out.push(d.manager_user_id);
    cur = d.parent_id;
  }
  return out;
}

/**
 * הפרויקטים שהעובד מנהל: המחלקות שהוא המנהל שלהן, ותתי-המחלקות. ‎{ has(company, code, name), size }‎ —
 * לפי קוד הפרויקט, ובלעדיו — לפי השם.
 */
function of(userId) {
  const id = Number(userId) || 0;
  const depts = new Set(D.all("SELECT id FROM departments WHERE manager_user_id = ? AND status = 'active'", id).flatMap((d) => D.departmentSubtree(d.id)));
  const codes = new Set();
  const names = new Set();
  if (depts.size) {
    for (const r of rows()) {
      if (!depts.has(r.department_id)) continue;
      codes.add(key(r.company, r.code));
      if (norm(r.name)) names.add(nameKey(r.company, r.name));
    }
  }
  return {
    size: codes.size,
    has: (company, code, name) => Boolean(codes.size) && (code ? codes.has(key(company, code)) : Boolean(norm(name)) && names.has(nameKey(company, name)))
  };
}

/** האם הפרויקט משויך למחלקה כלשהי — רק אז שווה לעקוב אחרי המסמך שלו ("שלחתי לאישור" — ההיסטוריה) */
function isLinked(company, code, name) {
  if (code) return Boolean(D.get('SELECT 1 FROM priority_projects WHERE org_id = ? AND company = ? AND code = ? AND department_id IS NOT NULL', ORG, company, code));
  if (!norm(name)) return false;
  return rows().some((r) => r.company === company && norm(r.name) === norm(name));
}

/** מנהלי הפרויקט (מזהי משתמשים) — המחלקה שלו וכל מה שמעליה */
function managersOf(company, code, name = '') {
  const r = code ? D.get('SELECT department_id FROM priority_projects WHERE org_id = ? AND company = ? AND code = ?', ORG, company, code)
    : rows().find((x) => x.company === company && norm(x.name) && norm(x.name) === norm(name));
  return r?.department_id ? managersOfDept(r.department_id) : [];
}

// ---------------------------------------------------------------- הצעה לפי השם

const isNum = (w) => /\d/.test(w);
const words = (s) => norm(s).split(' ').filter((w) => w.length >= 2 || isNum(w));

/**
 * המחלקה שהשם שלה מתאים לפרויקט. טהור, לבדיקות. ‎depts‎ — ‎[{ id, name, parentId }]‎.
 *  • כל המילים של שם המחלקה בשם הפרויקט ("מבואות דרומיים 207" ← "מבואות דרומיים 207 - שלב א") — היא; הארוכה קודם.
 *  • אותן מילים ומספר אחר ("מבואות דרומיים 210", ויש מחלקות 207 ו-208) — מחלקת האם שלהן ("אתר חיפה").
 * ‎null‎ — אין הצעה.
 */
function suggest(projectName, depts) {
  const p = new Set(words(projectName));
  if (!p.size) return null;
  let best = null;
  for (const d of depts) {
    const w = words(d.name);
    if (!w.length || !w.some((x) => !isNum(x))) continue;
    if (w.every((x) => p.has(x)) && (!best || w.length > best.n)) best = { id: d.id, n: w.length };
  }
  if (best) return best.id;
  // אותן מילים, מספר אחר — מחלקת האם (אם לכל המחלקות האלה אותה אם)
  const parents = new Set();
  for (const d of depts) {
    const w = words(d.name);
    const text = w.filter((x) => !isNum(x));
    if (!text.length || !w.some(isNum) || ![...p].some(isNum)) continue;
    if (text.every((x) => p.has(x)) && d.parentId) parents.add(d.parentId);
  }
  return parents.size === 1 ? [...parents][0] : null;
}

// ---------------------------------------------------------------- מסך המנהלים

const userName = (id) => (id ? D.get('SELECT full_name FROM users WHERE id = ?', id)?.full_name ?? '' : '');

/**
 * כל הפרויקטים בפריוריטי, בכל החברות, עם המחלקה, מי רואה, וכמה ממתינים. רשימת הפרויקטים — מהזיכרון של פריוריטי (שעה),
 * בלי קריאות נוספות. פרויקט ששויך ולא חזר מפריוריטי (בוטל) — נשאר ברשימה, כדי שאפשר יהיה להסיר.
 */
async function adminView() {
  const cos = Settings.companies().filter((c) => !c.test);
  const depts = D.all("SELECT id, name, parent_id, manager_user_id FROM departments WHERE status = 'active'")
    .map((d) => ({ id: d.id, name: d.name, parentId: d.parent_id, path: D.departmentPath(d.id), manager: userName(d.manager_user_id) }))
    .sort((a, b) => a.path.localeCompare(b.path, 'he'));
  const stored = new Map(D.all('SELECT * FROM priority_projects WHERE org_id = ?', ORG).map((r) => [key(r.company, r.code), r]));
  const waiting = new Map();
  for (const r of D.all('SELECT company, project_code, project, COUNT(*) AS n FROM priority_waiting WHERE org_id = ? GROUP BY company, project_code, project', ORG)) {
    const k = r.project_code ? key(r.company, r.project_code) : nameKey(r.company, r.project);
    waiting.set(k, (waiting.get(k) ?? 0) + r.n);
  }
  const errors = [];
  const projects = [];
  const seen = new Set();
  for (const c of cos) {
    let list = [];
    try { list = Priority.isEnabled() ? await Priority.projects(c.code) : []; } catch (err) { errors.push({ company: c.code, message: String(err.message).slice(0, 160) }); }
    for (const p of list) {
      seen.add(key(c.code, p.code));
      projects.push({ company: c.code, code: p.code, name: p.des ?? '' });
    }
  }
  for (const r of stored.values()) if (!seen.has(key(r.company, r.code))) projects.push({ company: r.company, code: r.code, name: r.name, gone: true });
  const names = new Map(cos.map((c) => [c.code, c.name]));
  const out = projects.map((p) => {
    const s = stored.get(key(p.company, p.code));
    const deptId = s?.department_id ?? null;
    return {
      ...p, companyName: names.get(p.company) ?? p.company, departmentId: deptId,
      managers: deptId ? managersOfDept(deptId).map(userName).filter(Boolean) : [],
      suggested: deptId ? null : suggest(p.name, depts),
      waiting: (waiting.get(key(p.company, p.code)) ?? 0) + (waiting.get(nameKey(p.company, p.name)) ?? 0)
    };
  }).sort((a, b) => (a.companyName.localeCompare(b.companyName, 'he')) || a.name.localeCompare(b.name, 'he') || a.code.localeCompare(b.code));
  return { projects: out, departments: depts, companies: cos.map((c) => ({ code: c.code, name: c.name })), errors };
}

/** שיוך פרויקט למחלקה (‎departmentId = null‎ — הסרה). ‎{ company, code, departmentId, managers }‎ */
function set(actor, { company, code, name, departmentId } = {}) {
  const co = String(company ?? '').trim();
  const pc = String(code ?? '').trim();
  if (!co || !pc) throw Object.assign(new Error('צריך חברה וקוד פרויקט'), { status: 400 });
  if (!Settings.companies().some((c) => c.code === co)) throw Object.assign(new Error('אין חברה כזו'), { status: 400 });
  const dept = departmentId === null || departmentId === undefined || departmentId === '' ? null : Number(departmentId);
  if (dept !== null && !D.get("SELECT 1 FROM departments WHERE id = ? AND status = 'active'", dept)) throw Object.assign(new Error('המחלקה לא נמצאה'), { status: 400 });
  const prev = D.get('SELECT name FROM priority_projects WHERE org_id = ? AND company = ? AND code = ?', ORG, co, pc);
  D.run(`INSERT INTO priority_projects (org_id, company, code, name, department_id, updated_at, updated_by) VALUES (?,?,?,?,?,?,?)
    ON CONFLICT(org_id, company, code) DO UPDATE SET name = excluded.name, department_id = excluded.department_id, updated_at = excluded.updated_at, updated_by = excluded.updated_by`,
  ORG, co, pc, String(name ?? prev?.name ?? '').trim().slice(0, 120), dept, D.nowIso(), actor?.id ?? null);
  return { company: co, code: pc, departmentId: dept, managers: dept ? managersOfDept(dept).map(userName).filter(Boolean) : [] };
}

module.exports = { of, isLinked, managersOf, suggest, adminView, set, norm };
