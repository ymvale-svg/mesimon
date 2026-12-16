'use strict';
/**
 * 🏗️ היקף הפרויקטים של עובד (‎server/priority/project-scope.js‎, 16.12.26): עובד פרויקט — רק הפרויקטים של המחלקה שלו
 * (והחברות שלהם); מנהל — מה שמתחת למחלקות שלו; מטה, הנהלה ומנהלי מערכת — הכל.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Scope = require('../../../server/priority/project-scope');

boot();

function dept(name, parent = null, manager = null) {
  D.run('INSERT OR IGNORE INTO departments (name, created_at) VALUES (?, ?)', name, D.nowIso());
  const id = D.get('SELECT id FROM departments WHERE name = ?', name).id;
  D.run('UPDATE departments SET parent_id = ?, manager_user_id = ? WHERE id = ?', parent, manager?.id ?? null, id);
  return id;
}
const link = (company, code, name, deptId) => D.run(
  'INSERT OR REPLACE INTO priority_projects (org_id, company, code, name, department_id, updated_at) VALUES (1,?,?,?,?,?)', company, code, name, deptId, D.nowIso());

// הנהלה (ש1) › ביצוע (ש2) › אלעד (ש3) › מחסן אלעד (ש4) · › חיפה (ש5) · הנהלה › תפעול (ש6)
const boss = user({ full_name: 'מנהל ביצוע', email: 'bitzua@scope.test', status: 'active', role: 'manager' });
const top = dept('הנהלה (היקף)');
const bitzua = dept('ביצוע (היקף)', top, boss);
const elad = dept('אלעד (היקף)', bitzua);
const eladStore = dept('מחסן אלעד (היקף)', elad);
const haifa = dept('חיפה (היקף)', bitzua);
const ops = dept('תפעול (היקף)', top);

link('eshel', 'E50', 'אלעד סנטר מגרש 50', elad);
link('eladco', 'C50', 'אלעד סנטר מגרש 50', elad);
link('eshel', 'H1', 'חיפה מבואות', haifa);

const worker = (email, deptId, role = 'member') => {
  const u = user({ full_name: email, email, status: 'active', role });
  D.run('UPDATE users SET department_id = ? WHERE id = ?', deptId, u.id);
  return u;
};

test('עובד אלעד — רק אלעד, בשתי החברות', () => {
  const s = Scope.of(worker('w1@scope.test', elad));
  assert.equal(s.all, false);
  assert.deepEqual(s.projects.map((p) => p.code).sort(), ['C50', 'E50']);
  assert.deepEqual(s.companies.sort(), ['eladco', 'eshel']);
  assert.equal(Scope.has(s, 'eshel', 'E50'), true);
  assert.equal(Scope.has(s, 'eshel', 'H1'), false);
  assert.equal(Scope.has(s, 'eshel', '', 'חיפה מבואות'), false);
  assert.equal(Scope.has(s, 'eladco', '', 'אלעד סנטר מגרש 50'), true);
});

test('מחלקה מתחת לפרויקט (מחסן אלעד) — הפרויקטים של אלעד', () => {
  const s = Scope.of(worker('w2@scope.test', eladStore));
  assert.deepEqual(s.projects.map((p) => p.code).sort(), ['C50', 'E50']);
});

test('חיפה — רק אשל הירדן', () => {
  const s = Scope.of(worker('w3@scope.test', haifa));
  assert.deepEqual(s.companies, ['eshel']);
  assert.deepEqual(Scope.filter(s, 'eshel', [{ code: 'H1', des: 'חיפה מבואות' }, { code: 'E50', des: 'אלעד סנטר מגרש 50' }]).map((p) => p.code), ['H1']);
  assert.deepEqual(Scope.companies(s, ['eshel', 'eladco']), ['eshel']);
});

test('מנהל ביצוע — כל מה שמתחת לביצוע', () => {
  const s = Scope.of(boss);
  assert.equal(s.all, false);
  assert.deepEqual(s.projects.map((p) => p.code).sort(), ['C50', 'E50', 'H1']);
});

test('מטה (תפעול), בלי מחלקה, הנהלה ומנהל מערכת — הכל', () => {
  assert.equal(Scope.of(worker('w4@scope.test', ops)).all, true);
  const none = Scope.of(user({ full_name: 'בלי', email: 'w5@scope.test', status: 'active' }));
  assert.equal(none.all, true);
  assert.equal(none.noDept, true);
  assert.equal(Scope.of(worker('w6@scope.test', elad, 'executive')).all, true);
  assert.equal(Scope.of(worker('w7@scope.test', elad, 'admin')).all, true);
});

test('🔔 עובד בלי מחלקה — התראה למנהלי המערכת פעם אחת; שויך — הסימון נמחק, והורדה חוזרת תתריע שוב', () => {
  const admin = user({ full_name: 'מנהל מערכת', email: 'adm@scope.test', status: 'active', role: 'admin' });
  const u = user({ full_name: 'עובד בלי מחלקה', email: 'nodept@scope.test', status: 'active' });
  const alerts = () => D.all("SELECT title FROM notifications WHERE target_id = ? AND title LIKE '%עובד בלי מחלקה — בלי מחלקה%'", admin.id).length;
  assert.equal(Scope.of(u).noDept, true);
  assert.equal(alerts(), 1);
  Scope.of(u);
  assert.equal(alerts(), 1, 'פעם אחת בלבד');
  D.run('UPDATE users SET department_id = ? WHERE id = ?', ops, u.id);
  assert.equal(Scope.of(u).all, true, 'מטה');
  assert.equal(D.userPrefs(u.id).noDeptAlerted, undefined);
  D.run('UPDATE users SET department_id = NULL WHERE id = ?', u.id);
  Scope.of(u);
  assert.equal(alerts(), 2);
});
