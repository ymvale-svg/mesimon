'use strict';
/**
 * 🏗️ היקף הפרויקטים של עובד — מה הוא רואה בפריוריטי מהבוט (הוחלט 16.12.26, עם ישראל).
 *
 *   • **עובד פרויקט** (המחלקה שלו, או מחלקה מעליה, משויכת לפרויקט במסך "🏗️ פרויקטים ומנהלים") — רק הפרויקטים של
 *     המחלקה שלו ושל כל מה שמתחתיה: דרישות, הזמנות, קבלות סחורה, חשבוניות ותשלומים (שולם? מתי?) — של כל הפרויקט,
 *     לא רק מה שהוא שלח. דרישת רכש — רק לפרויקטים האלה. **החברות נגזרות מהפרויקט**: פרויקט שקיים בשתי חברות
 *     (אשל הירדן לביצוע + חברת הפרויקט) — שתיהן; אתר חיפה — רק אשל הירדן.
 *   • **מנהל** של מחלקה ("ביצוע") — כל הפרויקטים שמתחת למחלקות שהוא מנהל.
 *   • **עובד מטה** (תפעול, הנהלה, כספים — אין פרויקט מתחתיו ואין פרויקט מעליו), מנהלי מערכת והנהלה — הכל.
 *   • עובד בלי מחלקה — כמו מטה (הכל), ומנהלי המערכת מקבלים התראה פעם אחת (‎noDept‎) כדי לשייך אותו.
 *
 * ‎{ all: true, why }‎ או ‎{ all: false, projects: [{ company, code, name }], companies: [...], why }‎. טהור מול המסד.
 */
const D = require('../core').Db;
const { norm } = require('./project-depts');

const ORG = 1;
const ADMIN_ROLES = ['superadmin', 'admin'];

const linked = () => D.all('SELECT company, code, name, department_id FROM priority_projects WHERE org_id = ? AND department_id IS NOT NULL', ORG);

/** המחלקה וההורים שלה, מהקרוב לרחוק */
function ancestors(deptId) {
  const out = [];
  const seen = new Set();
  for (let cur = deptId; cur && !seen.has(cur);) {
    seen.add(cur);
    out.push(cur);
    cur = D.get('SELECT parent_id FROM departments WHERE id = ?', cur)?.parent_id ?? null;
  }
  return out;
}

/**
 * הפרויקטים של מחלקה: מה שמשויך לה ולכל מה שמתחתיה. אין — המחלקה הקרובה מעליה שמשויך לה פרויקט ישירות
 * ("אלעד › מחסן" ← הפרויקטים של "אלעד"). גם אין — ‎null‎ (מחלקת מטה).
 */
function projectsOfDept(deptId, rows) {
  const sub = new Set(D.departmentSubtree(deptId));
  const below = rows.filter((r) => sub.has(r.department_id));
  if (below.length) return below;
  for (const a of ancestors(deptId).slice(1)) {
    if (rows.some((r) => r.department_id === a)) {
      const s = new Set(D.departmentSubtree(a));
      return rows.filter((r) => s.has(r.department_id));
    }
  }
  return null;
}

function of(user) {
  const id = typeof user === 'object' ? Number(user?.id) : Number(user);
  const u = id ? D.get('SELECT id, role, department_id FROM users WHERE id = ?', id) : null;
  if (!u) return { all: false, projects: [], companies: [], why: 'unknown' };
  if (ADMIN_ROLES.includes(u.role) || u.role === 'executive') return { all: true, why: 'management' };
  const rows = linked();
  const depts = new Set([
    ...(u.department_id ? [u.department_id] : []),
    ...D.all("SELECT id FROM departments WHERE manager_user_id = ? AND status = 'active'", id).map((d) => d.id)
  ]);
  if (!depts.size) return { all: true, why: 'noDept', noDept: true };
  const found = new Map();
  let staff = true;
  for (const d of depts) {
    const list = projectsOfDept(d, rows);
    if (!list) continue;
    staff = false;
    for (const r of list) found.set(`${r.company}:${r.code}`, { company: r.company, code: r.code, name: r.name });
  }
  if (staff) return { all: true, why: 'staff' };
  const projects = [...found.values()];
  return { all: false, projects, companies: [...new Set(projects.map((p) => p.company))], why: 'project' };
}

/** האם הפרויקט (לפי קוד, ובלעדיו — לפי השם) בהיקף */
function has(scope, company, code, name = '') {
  if (!scope || scope.all) return true;
  return scope.projects.some((p) => p.company === company && (code ? p.code === code : Boolean(norm(name)) && norm(p.name) === norm(name)));
}

/** רשימת פרויקטים מפריוריטי (‎[{ code, des }]‎) של חברה — רק מה שבהיקף */
function filter(scope, company, list) {
  if (!scope || scope.all) return list;
  return (list ?? []).filter((p) => has(scope, company, p.code ?? p.PROJDOCNO, p.des ?? p.name ?? p.PROJDES));
}

/** החברות שבהיקף, מתוך הרשימה */
function companies(scope, codes) {
  if (!scope || scope.all) return codes;
  return codes.filter((c) => scope.companies.includes(c));
}

/** "אלעד סנטר מגרש 50, …" — לתשובות ("בדקתי בפרויקטים שלך: …") */
function label(scope, max = 3) {
  if (!scope || scope.all) return '';
  const names = [...new Set(scope.projects.map((p) => p.name || p.code))];
  return names.length > max ? `${names.slice(0, max).join(', ')} ועוד ${names.length - max}` : names.join(', ');
}

module.exports = { of, has, filter, companies, label };
