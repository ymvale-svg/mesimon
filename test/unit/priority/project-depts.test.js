'use strict';
/**
 * 🏗️ פרויקטים ומנהלים (‎server/priority/project-depts.js‎, 03.12.26): פרויקט בפריוריטי ← מחלקה בעץ. מנהל המחלקה, וכל מנהל מעליה,
 * רואה את מסמכי הפרויקט ב"שלחתי לאישור" ובמסך התשלומים — גם כשמישהו אחר הכין אותם (אלכס מכין לטנגיז).
 * "ממתין לאישורי" לא משתנה. פריוריטי — זיוף בלבד.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Priority = require('../../../server/integrations/priority');
const Settings = require('../../../server/priority/priority-settings');
const P = require('../../../server/priority/project-depts');
const W = require('../../../server/priority/priority-waiting');
const Payments = require('../../../server/priority/payments');

boot();

const CO = () => Settings.companies().find((c) => !c.test).code;
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });

// הנהלה › ביצוע › אתר חיפה (טנגיז) › מבואות דרומיים 207 (מתן) · מבואות דרומיים - 208 (מדיין)
const tangiz = user({ full_name: 'טנגיז ג', email: 'tangiz@corp.test', status: 'active', role: 'manager' });
const matan = user({ full_name: 'מתן ר', email: 'matan@corp.test', status: 'active', role: 'manager' });
const madiyn = user({ full_name: 'מדיין א', email: 'madiyn@corp.test', status: 'active', role: 'manager' });
const golan = user({ full_name: 'גולן ב', email: 'golan@corp.test', status: 'active' });
const outsider = user({ full_name: 'עובד אחר', email: 'out@corp.test', status: 'active' });

function dept(name, manager, parent = null) {
  D.run('INSERT OR IGNORE INTO departments (name, created_at) VALUES (?, ?)', name, D.nowIso());
  const id = D.get('SELECT id FROM departments WHERE name = ?', name).id;
  D.run('UPDATE departments SET parent_id = ?, manager_user_id = ? WHERE id = ?', parent, manager?.id ?? null, id);
  return id;
}
const haifa = dept('אתר חיפה (בדיקה)', tangiz);
const d207 = dept('מבואות דרומיים 207', matan, haifa);
const d208 = dept('מבואות דרומיים - 208', madiyn, haifa);

const link = (code, name, deptId) => P.set(actor(golan), { company: CO(), code, name, departmentId: deptId });

function reset() {
  D.run('DELETE FROM priority_projects');
  D.run('DELETE FROM priority_waiting');
  D.run('DELETE FROM priority_sent');
  for (const k of ['priority_waiting_found', 'priority_waiting_state', 'priority_waiting_types', 'priority_user_map']) D.setSetting(k, null);
  link('P207', 'מבואות דרומיים 207', d207);
  link('P208', 'מבואות דרומיים 208', d208);
  link('P209', 'מבואות דרומיים 209', haifa);
}

// ---------------------------------------------------------------- מי מנהל

test('מנהל המחלקה וכל מי שמעליו מנהלים את הפרויקט; מחלקה אחרת — לא', () => {
  reset();
  assert.deepEqual(P.managersOf(CO(), 'P207'), [matan.id, tangiz.id]);
  assert.deepEqual(P.managersOf(CO(), 'P209'), [tangiz.id]);
  assert.ok(P.of(tangiz.id).has(CO(), 'P207'));
  assert.ok(P.of(tangiz.id).has(CO(), 'P208'));
  assert.ok(P.of(matan.id).has(CO(), 'P207'));
  assert.ok(!P.of(matan.id).has(CO(), 'P208'));
  assert.ok(!P.of(madiyn.id).has(CO(), 'P209'), 'פרויקט של המחלקה שמעליו — לא שלו');
  assert.equal(P.of(outsider.id).size, 0);
  // מסמך בלי קוד פרויקט — לפי השם
  assert.ok(P.of(matan.id).has(CO(), '', 'מבואות דרומיים 207'));
  assert.ok(!P.of(matan.id).has('other-co', 'P207'), 'חברה אחרת — פרויקט אחר');
  // הסרת השיוך
  link('P207', 'מבואות דרומיים 207', null);
  assert.ok(!P.of(matan.id).has(CO(), 'P207'));
  assert.deepEqual(P.managersOf(CO(), 'P207'), []);
});

test('שיוך: מחלקה שלא קיימת / חברה שלא קיימת — נדחה', () => {
  assert.throws(() => P.set(actor(golan), { company: CO(), code: 'X', departmentId: 999999 }), /המחלקה לא נמצאה/);
  assert.throws(() => P.set(actor(golan), { company: 'nope', code: 'X', departmentId: d207 }), /אין חברה כזו/);
});

test('הצעה לפי השם: אותן מילים — המחלקה; אותן מילים ומספר אחר — מחלקת האם; אין התאמה — כלום', () => {
  const depts = [{ id: 1, name: 'אתר חיפה', parentId: null }, { id: 2, name: 'מבואות דרומיים 207', parentId: 1 }, { id: 3, name: 'מבואות דרומיים - 208', parentId: 1 },
    { id: 4, name: 'אתר אלעד', parentId: null }];
  assert.equal(P.suggest('מבואות דרומיים 207', depts), 2);
  assert.equal(P.suggest('מבואות דרומיים 208 שלב ב', depts), 3);
  assert.equal(P.suggest('מבואות דרומיים 210', depts), 1, 'האחים 207 ו-208 — ההורה שלהם');
  assert.equal(P.suggest('אלעד 49 אתר', depts), 4);
  assert.equal(P.suggest('יוקנעם', depts), null);
});

// ---------------------------------------------------------------- ממתין לאישור / שלחתי לאישור

const META = `<?xml version="1.0"?><edmx:Edmx><edmx:DataServices><Schema Namespace="Priority.OData">
<EntityType Name="MED_DOCUMENTS_P"><Key><PropertyRef Name="DOCNO"/></Key><Property Name="DOCNO" Type="Edm.String"/><Property Name="STATDES" Type="Edm.String"/>
  <Property Name="CDES" Type="Edm.String"/><Property Name="PROJDES" Type="Edm.String"/><Property Name="PROJDOCNO" Type="Edm.String"/><Property Name="TOTPRICE" Type="Edm.Decimal"/>
  <Property Name="CURDATE" Type="Edm.DateTimeOffset"/><Property Name="OWNERLOGIN" Type="Edm.String"/>
  <NavigationProperty Name="MED_USER_SUBFORM" Type="Collection(Priority.OData.MEDUSER)"/></EntityType>
<EntityType Name="MEDUSER"><Key><PropertyRef Name="USERLOGIN"/></Key><Property Name="USERLOGIN" Type="Edm.String"/><Property Name="ALTUSERLOGIN" Type="Edm.String"/>
  <Property Name="UFLAG" Type="Edm.String"/><Property Name="UDATE" Type="Edm.DateTimeOffset"/></EntityType>
<EntityContainer Name="C"><EntitySet Name="MED_DOCUMENTS_P" EntityType="Priority.OData.MED_DOCUMENTS_P"/></EntityContainer>
</Schema></edmx:DataServices></edmx:Edmx>`;

const PR_USERS = [
  { USERLOGIN: 'TangizG', SNAME: 'טנגיז ג', EMAIL: 'tangiz@corp.test' },
  { USERLOGIN: 'GolanB', SNAME: 'גולן ב', EMAIL: 'golan@corp.test' },
  { USERLOGIN: 'AlexP', SNAME: 'אלכס', EMAIL: 'alex@elsewhere.test' }   // אינו משתמש משימון
];
const PC = (no, project, signer, extra = {}) => ({ DOCNO: no, STATDES: 'ממתין לאישור', CDES: 'קבלן', PROJDOCNO: project, PROJDES: `פרויקט ${project}`, TOTPRICE: 1000,
  CURDATE: '2026-12-01T00:00:00Z', OWNERLOGIN: 'AlexP', MED_USER_SUBFORM: [{ USERLOGIN: signer, UFLAG: null }], ...extra });

function world(t, docs, history = {}) {
  Fakes.priority(t, {
    approvalScreens: async () => Priority.parseApprovalScreens(META),
    waitingDoc: async (c, s, no) => (c === CO() ? docs.find((d) => d.DOCNO === no) ?? null : null),
    waitingDocs: async (c) => (c === CO() ? docs : []),
    waitingHeads: async (c) => (c === CO() ? docs : []),
    docHistory: async (c, s, no) => history[no] ?? null,
    priorityUsers: async () => PR_USERS
  });
}

test('אלכס הכין חשבון חלקי ב-207: אצל מתן וטנגיז ב"שלחתי לאישור" (בפרויקט שלך · הכין: אלכס), לא אצל מדיין; ממתין לטנגיז — רק "ממתין לאישורי"', async (t) => {
  reset();
  world(t, [PC('PC1', 'P207', 'GolanB'), PC('PC2', 'P207', 'TangizG'), PC('PC3', 'P209', 'GolanB'), PC('PC4', 'P999', 'GolanB')]);
  await W.sweep({ force: true });
  assert.equal(D.get("SELECT project_code FROM priority_waiting WHERE docno = 'PC1'").project_code, 'P207');

  const m = (await W.forUser(matan.id)).items;
  assert.deepEqual(m.map((x) => [x.docno, x.role, x.viaProject, x.owner, x.waitingFor]).sort(), [
    ['PC1', 'sent', true, 'אלכס', 'גולן ב'], ['PC2', 'sent', true, 'אלכס', 'טנגיז ג']]);

  const tz = (await W.forUser(tangiz.id)).items;
  assert.deepEqual(tz.map((x) => [x.docno, x.role]).sort(), [['PC1', 'sent'], ['PC2', 'sign'], ['PC3', 'sent']], 'PC2 — רק כחותם, לא פעמיים');
  assert.equal(tz.find((x) => x.docno === 'PC2').viaProject, false);

  assert.deepEqual((await W.forUser(madiyn.id)).items, []);
  assert.deepEqual((await W.forUser(outsider.id)).items, []);
  assert.deepEqual((await W.forUser(golan.id)).items.map((x) => [x.docno, x.role]).sort(), [['PC1', 'sign'], ['PC3', 'sign'], ['PC4', 'sign']], 'החותם — כמו תמיד');

  // חזרה מפריוריטי — מנהל הפרויקט רשאי לבדוק
  const id = m.find((x) => x.docno === 'PC1').id;
  assert.equal((await W.check(matan.id, id)).gone, false);
  assert.equal((await W.check(madiyn.id, id)).gone, true, 'מי שאינו רואה — לא נוגע');
  assert.ok(D.get("SELECT 1 FROM priority_waiting WHERE docno = 'PC1'"));
});

test('אושר: גם ההיסטוריה של "שלחתי" — למנהל הפרויקט, גם כשמי שהכין אינו משתמש משימון; פרויקט לא משויך — לא נשמר', async (t) => {
  reset();
  const docs = [PC('PC1', 'P207', 'GolanB'), PC('PC9', 'P999', 'GolanB')];
  const ok = (no) => ({ DOCNO: no, STATDES: 'מאושר', DOCTODOLISTLOG_SUBFORM: [
    { UDATE: '2026-12-01T08:00:00Z', STATDES: 'ממתין לאישור', USERLOGIN: 'AlexP' }, { UDATE: new Date().toISOString(), STATDES: 'מאושר', USERLOGIN: 'GolanB' }] });
  world(t, docs, { PC1: ok('PC1'), PC9: ok('PC9') });
  await W.sweep({ force: true });
  docs.length = 0;   // אושרו — יצאו מההמתנה
  await W.sweep({ force: true });
  assert.ok(!D.get("SELECT 1 FROM priority_sent WHERE docno = 'PC9'"), 'פרויקט שלא שויך, ומי שהכין אינו משתמש — לא עוקבים');
  const h = (await W.forUser(matan.id)).items;
  assert.deepEqual(h.map((x) => [x.docno, x.role, x.state, x.viaProject, x.owner, x.decidedBy]), [['PC1', 'sent', 'ok', true, 'אלכס', 'גולן ב']]);
  assert.deepEqual((await W.forUser(tangiz.id)).items.map((x) => x.docno), ['PC1']);
  assert.deepEqual((await W.forUser(madiyn.id)).items, []);
});

// ---------------------------------------------------------------- מסך התשלומים

test('תשלומים: מנהל הפרויקט רואה את השורות של הפרויקטים שלו (inProject), גם כשמישהו אחר יזם; מחלקה אחרת — לא', async (t) => {
  reset();
  Payments._reset();
  D.run('DELETE FROM payment_items');
  const pcRow = (docno, proj) => ({ DOCNO: docno, CURDATE: '2026-10-31T00:00:00Z', SUPNAME: '1', CDES: 'קבלן', ORDNAME: 'CO1', BOOKNUM: '5',
    PROJDOCNO: proj, PROJDES: `פרויקט ${proj}`, TOTPRICE: 500, CODE: 'ש"ח', MED_PAYCODE: '05', USERLOGIN: 'AlexP', OWNERLOGIN: 'AlexP' });
  Fakes.priority(t, {
    payReceipts: async () => [], payDeals: async () => [],
    payPartials: async (c) => (c === CO() ? [pcRow('PC1', 'P207'), pcRow('PC2', 'P208'), pcRow('PC3', 'P999')] : []),
    payDocStatus: async () => null,
    priorityUsers: async () => PR_USERS
  });
  const r = await Payments.report(actor(matan), { today: '2026-11-24' });
  assert.deepEqual(r.items.map((i) => [i.docno, i.inProject, i.mine]), [['PC1', true, false]]);
  assert.equal(r.scope, 'team');
  assert.deepEqual((await Payments.report(actor(tangiz), { today: '2026-11-24' })).items.map((i) => i.docno).sort(), ['PC1', 'PC2']);
  assert.deepEqual((await Payments.report(actor(outsider), { today: '2026-11-24' })).items, []);
  assert.ok(Payments.hasMine(matan.id), 'הקישור "התשלומים שלי" בתפריט');
  assert.ok(!Payments.hasMine(outsider.id));
});

// ---------------------------------------------------------------- מסך המנהלים

test('מסך המנהלים: כל הפרויקטים מפריוריטי, המחלקה, מי רואה (הקרוב קודם), הצעה ללא משויך, וכמה ממתינים', async (t) => {
  reset();
  Fakes.priority(t, {
    projects: async (c) => (c === CO() ? [{ code: 'P207', des: 'מבואות דרומיים 207' }, { code: 'P210', des: 'מבואות דרומיים 210' }, { code: 'P300', des: 'יוקנעם' }] : [])
  });
  D.run(`INSERT INTO priority_waiting (org_id, company, screen, docno, project, project_code, first_seen, seen_at) VALUES (1, ?, 'X', 'D1', '', 'P207', ?, ?)`, CO(), D.nowIso(), D.nowIso());
  const v = await P.adminView();
  const row = (code) => v.projects.find((p) => p.code === code);
  assert.deepEqual(row('P207').managers, ['מתן ר', 'טנגיז ג']);
  assert.equal(row('P207').waiting, 1);
  assert.equal(row('P210').departmentId, null);
  assert.equal(row('P210').suggested, haifa, 'האחים 207 ו-208 — אתר חיפה');
  assert.equal(row('P300').suggested, null);
  assert.ok(row('P208').gone, 'משויך ולא חזר מפריוריטי — נשאר, מסומן');
  assert.ok(v.departments.some((d) => d.id === d207 && d.path.endsWith('› מבואות דרומיים 207') && d.manager === 'מתן ר'));
});
