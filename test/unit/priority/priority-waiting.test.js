'use strict';
/**
 * ✍️ "ממתין לאישורך" — גילוי המסכים עם מאשרים, החותם הבא, הסבב, מה כל עובד רואה, החזרה מפריוריטי ומסך המנהלים.
 * האפיון: "אפיון — מסך אישורים במשימון פריוריטי.md". פריוריטי — זיוף בלבד.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Priority = require('../../../server/integrations/priority');
const W = require('../../../server/priority/priority-waiting');

boot();

const META = `<?xml version="1.0"?><edmx:Edmx><edmx:DataServices><Schema Namespace="Priority.OData">
<EntityType Name="PORDERS"><Key><PropertyRef Name="ORDNAME"/></Key><Property Name="ORDNAME" Type="Edm.String"/><Property Name="STATDES" Type="Edm.String"/>
  <Property Name="CDES" Type="Edm.String"/><Property Name="DISPRICE" Type="Edm.Decimal"/><Property Name="CURDATE" Type="Edm.DateTimeOffset"/><Property Name="OWNERLOGIN" Type="Edm.String"/>
  <Property Name="USERLOGIN" Type="Edm.String"/><NavigationProperty Name="PORDERITEMS_SUBFORM" Type="Collection(Priority.OData.PORDERITEMS)"/>
  <NavigationProperty Name="PORDERUSER_SUBFORM" Type="Collection(Priority.OData.PORDERUSER)"/></EntityType>
<EntityType Name="PORDERITEMS"><Key><PropertyRef Name="KLINE"/></Key><Property Name="KLINE" Type="Edm.Int64"/><Property Name="PARTNAME" Type="Edm.String"/></EntityType>
<EntityType Name="PORDERUSER"><Key><PropertyRef Name="USERLOGIN"/></Key><Property Name="USERLOGIN" Type="Edm.String"/><Property Name="ALTUSERLOGIN" Type="Edm.String"/>
  <Property Name="UFLAG" Type="Edm.String"/><Property Name="UDATE" Type="Edm.DateTimeOffset"/></EntityType>
<EntityType Name="DINVOICES"><Key><PropertyRef Name="IVNUM"/><PropertyRef Name="DEBIT"/></Key><Property Name="IVNUM" Type="Edm.String"/><Property Name="STATDES" Type="Edm.String"/>
  <Property Name="NEXTSIGNUSERLOGIN" Type="Edm.String"/><Property Name="SUPDES" Type="Edm.String"/></EntityType>
<EntityType Name="SUPPLIERS"><Key><PropertyRef Name="SUPNAME"/></Key><Property Name="SUPNAME" Type="Edm.String"/><Property Name="STATDES" Type="Edm.String"/></EntityType>
<EntityType Name="NOAPI"><Key><PropertyRef Name="DOCNO"/></Key><Property Name="DOCNO" Type="Edm.String"/><Property Name="STATDES" Type="Edm.String"/>
  <NavigationProperty Name="NOAPIUSER_SUBFORM" Type="Collection(Priority.OData.PORDERUSER)"/></EntityType>
<EntityContainer Name="C"><EntitySet Name="PORDERS" EntityType="Priority.OData.PORDERS"/><EntitySet Name="DINVOICES" EntityType="Priority.OData.DINVOICES"/>
  <EntitySet Name="SUPPLIERS" EntityType="Priority.OData.SUPPLIERS"/><EntitySet Name="NOAPI" EntityType="Priority.OData.NOAPI"/></EntityContainer>
</Schema></edmx:DataServices></edmx:Edmx>`;

const PR_USERS = [
  { USERLOGIN: 'GolanB', SNAME: 'גולן ב', EMAIL: 'golan@corp.test', STATDES: 'עובד פעיל' },
  { USERLOGIN: 'GiladK', SNAME: 'גלעד כ', EMAIL: 'gilad@corp.test', STATDES: 'עובד פעיל' },
  { USERLOGIN: 'Ghost', SNAME: 'רוח', EMAIL: 'ghost@nowhere.test', STATDES: 'עובד פעיל' },
  { USERLOGIN: 'RonitL', SNAME: 'רונית ל', EMAIL: 'ronit@corp.test', STATDES: 'עובד פעיל' }
];
const golan = user({ full_name: 'גולן ב', email: 'golan@corp.test', status: 'active' });
const gilad = user({ full_name: 'גלעד כ', email: 'gilad@corp.test', status: 'active' });
const other = user({ full_name: 'מישהו אחר', email: 'other@corp.test', status: 'active' });

const PO = (no, approvers, extra = {}) => ({ ORDNAME: no, STATDES: 'מחכה לאישור', CDES: 'ספק', DISPRICE: 1000, CURDATE: '2026-11-01T00:00:00Z', OWNERLOGIN: 'RonitL', PORDERUSER_SUBFORM: approvers, ...extra });

function reset() {
  D.run('DELETE FROM priority_waiting');
  for (const k of ['priority_waiting_found', 'priority_waiting_state', 'priority_waiting_types', 'priority_user_map']) D.setSetting(k, null);
}

/** זיוף פריוריטי: ‎docs[screen]‎ — מה שממתין בחברה הראשונה; ‎blocked‎ — מסכים סגורים ל-API */
function world(t, { docs = {}, blocked = ['NOAPI'], meta = META, history = {} } = {}) {
  const first = require('../../../server/priority/priority-settings').companies().find((c) => !c.test).code;
  const blockErr = () => Object.assign(new Error('לא ניתן להפעיל API למסך זה.'), { status: 400 });
  const calls = [];
  const pr = Fakes.priority(t, {
    approvalScreens: async () => Priority.parseApprovalScreens(meta),
    waitingDoc: async (c, s, no) => {
      if (blocked.includes(s.screen)) throw blockErr();
      if (no !== '__probe__') calls.push(['one', c, s.screen, no]);
      return (docs[s.screen] ?? []).find((d) => d[s.key] === no) ?? null;
    },
    waitingDocs: async (c, s) => {
      if (blocked.includes(s.screen)) throw blockErr();
      calls.push(['full', c, s.screen]);
      return c === first ? (docs[s.screen] ?? []) : [];
    },
    // הכותרות בלבד — בלי רשימת המאשרים
    waitingHeads: async (c, s) => {
      if (blocked.includes(s.screen)) throw blockErr();
      calls.push(['heads', c, s.screen]);
      return (c === first ? (docs[s.screen] ?? []) : []).map((d) => Object.fromEntries(Object.entries(d).filter(([k]) => k !== s.approvers)));
    },
    // 📤 ששלחתי: המסמך עם יומן הסטטוסים, כשיצא מההמתנה
    docHistory: async (c, s, no) => history[no] ?? null,
    priorityUsers: async () => PR_USERS
  });
  return { pr, first, docs, calls };
}

test('parseApprovalScreens — רק מסך עם סטטוס ומאשרים (או "החותם הבא"), עם המפתח והשדות שקיימים', () => {
  const l = Priority.parseApprovalScreens(META);
  assert.deepEqual(l.map((s) => s.screen), ['DINVOICES', 'NOAPI', 'PORDERS']);
  const po = l.find((s) => s.screen === 'PORDERS');
  assert.equal(po.key, 'ORDNAME');
  assert.equal(po.approvers, 'PORDERUSER_SUBFORM');
  assert.deepEqual(po.approverFields, ['USERLOGIN', 'ALTUSERLOGIN', 'UFLAG', 'UDATE']);
  assert.ok(po.fields.includes('CDES') && !po.fields.includes('SUPDES') && !po.fields.includes('ORDNAME'));
  const iv = l.find((s) => s.screen === 'DINVOICES');
  assert.equal(iv.approvers, null);
  assert.equal(iv.key, 'IVNUM');
});

test('docLink — המסך, המספר, החברה והסביבה בענן (tenant) בקישור של פריוריטי', () => {
  assert.equal(Priority.tenantOf('tabb2121.ini'), 'B2121');
  assert.equal(Priority.tenantOf('weird'), '');
  const link = Priority.docLink('a160226', 'MED_DOCUMENTS_P', 'PC260000236');
  assert.match(link, /^https:\/\/[^/]+\/webui\/openmail\.htm\?tenant=B2121&priority:priform@MED_DOCUMENTS_P:PC260000236:a160226:tabb2121\.ini:1$/);
});

test('docLink — בלי התוסף של פריוריטי, הדף של פריוריטי מעביר ל-/webui/B2121/ ולא לשורש (באג 404, 24.11.26)', () => {
  // הלוגיקה של openmail.htm בפריוריטי (OpenMail, בלי התוסף) — כפי שהיא בשרת
  const loc = Priority.docLink('a160226', 'MED_PORDERS', 'CO260000121');
  const i = loc.indexOf('?');
  const url = loc.slice(0, i);
  let par = loc.slice(i + 1);
  const m = /tenant=(.*?)&/.exec(par);
  const tenant = m ? m[1] : '';
  par = par.replace(/\+priority:/, 'priority:').replace(m ? m[0] : '', '');
  let noExt = par.replace('#', '&_disableplugin=1&_execute=');
  if (noExt === par) noExt = par.replace('@', '&_disableplugin=1&_execute=');
  const out = url.split('webui/openmail.htm')[0] + (tenant ? `webui/${tenant}/` : '') + '?' + noExt;
  assert.match(out, /^https:\/\/[^/]+\/webui\/B2121\/\?priority:priform&_disableplugin=1&_execute=MED_PORDERS:CO260000121:a160226:tabb2121\.ini:1$/);
});

test('signerOf — "החותם הבא", אחר כך הראשון שלא אישר; USERLOGIN בכותרת רק במסך בלי רשימה', () => {
  const s = { approvers: 'L' };
  assert.equal(W.signerOf({ NEXTSIGNUSERLOGIN: 'A', L: [{ USERLOGIN: 'B' }] }, s).signer, 'A');
  const g = W.signerOf({ USERLOGIN: 'AlexP', CURDATE: '2026-10-01', L: [{ USERLOGIN: 'X', UFLAG: 'Y', UDATE: '2026-11-02' }, { USERLOGIN: 'GolanB', ALTUSERLOGIN: 'GiladK' }, { USERLOGIN: 'Z' }] }, s);
  assert.deepEqual(g, { signer: 'GolanB', alt: 'GiladK', since: '2026-11-02' });
  // חשבון חלקי: USERLOGIN בכותרת אינו החותם — כשאין מאשר פתוח, אין חותם
  assert.equal(W.signerOf({ USERLOGIN: 'AlexP', L: [] }, s).signer, null);
  assert.equal(W.signerOf({ USERLOGIN: 'Solo', CURDATE: '2026-10-01' }, { approvers: null }).signer, 'Solo');
  assert.equal(W.signerOf({ USERLOGIN: 'Solo', CURDATE: '2026-10-01' }, { approvers: null }).since, '2026-10-01');
});

test('סבב: החותם רואה, המחליף רואה "כמחליף של", אחר — לא; הוותיק קודם; הקישור נבנה', async (t) => {
  reset();
  world(t, { docs: {
    PORDERS: [PO('PO1', [{ USERLOGIN: 'GolanB', ALTUSERLOGIN: 'GiladK' }]), PO('PO2', [{ USERLOGIN: 'GolanB' }], { CURDATE: '2026-09-01T00:00:00Z' })],
    DINVOICES: [{ IVNUM: 'T18', STATDES: 'מחכה לאישור', NEXTSIGNUSERLOGIN: 'GiladK', SUPDES: 'רז בר' }]
  } });
  await W.sweep({ force: true });
  const g = await W.forUser(golan.id);
  assert.deepEqual(g.items.map((x) => x.docno), ['PO2', 'PO1']);
  assert.equal(g.items[0].type, 'הזמנת רכש');
  assert.equal(g.items[0].owner, 'רונית ל');
  assert.equal(g.items[0].amount, 1000);
  assert.equal(g.items[0].level, 'late');
  assert.equal(g.items[0].altFor, null);
  assert.match(g.items[0].link, /priform@PORDERS:PO2:/);
  const k = await W.forUser(gilad.id);
  assert.deepEqual(k.items.map((x) => [x.docno, x.type, x.altFor]).sort(), [['PO1', 'הזמנת רכש', 'גולן ב'], ['T18', 'חשבון עסקה', null]]);
  assert.equal((await W.forUser(other.id)).items.length, 0);
  assert.ok(g.at);
});

test('סבב: מסמך שאושר בינתיים — יוצא; מסך שכובה — יוצא; מסך סגור ל-API — לא נקרא', async (t) => {
  reset();
  const w = world(t, { docs: { PORDERS: [PO('PO1', [{ USERLOGIN: 'GolanB' }]), PO('PO2', [{ USERLOGIN: 'GolanB' }])] } });
  await W.sweep({ force: true });
  assert.equal((await W.forUser(golan.id)).items.length, 2);
  w.docs.PORDERS = [w.docs.PORDERS[1]];
  await W.sweep({ force: true });
  assert.deepEqual((await W.forUser(golan.id)).items.map((x) => x.docno), ['PO2']);
  W.setType('PORDERS', { on: false });
  assert.equal((await W.forUser(golan.id)).items.length, 0);
  await W.sweep({ force: true });
  assert.equal((await W.forUser(golan.id)).items.length, 0);
  const v = await W.adminView();
  assert.equal(v.types.find((x) => x.screen === 'NOAPI').status, 'blocked');
  assert.equal(v.types.find((x) => x.screen === 'PORDERS').on, false);
});

test('סבב: לא רץ פעמיים בתוך 10 דקות (בלי force)', async (t) => {
  reset();
  world(t, { docs: { PORDERS: [PO('PO1', [{ USERLOGIN: 'GolanB' }])] } });
  assert.ok(await W.sweep());
  assert.equal(await W.sweep(), null);
});

test('גילוי: מסך חדש עם מאשרים — מופיע מיד בשם "מסמך לאישור", מסומן "חדש", והמנהלים מקבלים התראה', async (t) => {
  reset();
  const admin = user({ full_name: 'מנהל', email: 'admin-w@corp.test', role: 'admin', status: 'active' });
  world(t, { docs: { PORDERS: [PO('PO1', [{ USERLOGIN: 'GolanB' }])] } });
  await W.discover({ force: true });
  t.mock.restoreAll();
  const meta2 = META.replace('<EntityContainer Name="C">', `<EntityType Name="FRAMES"><Key><PropertyRef Name="FNO"/></Key><Property Name="FNO" Type="Edm.String"/><Property Name="STATDES" Type="Edm.String"/>
    <Property Name="CODEDES" Type="Edm.String"/><NavigationProperty Name="FRAMEUSER_SUBFORM" Type="Collection(Priority.OData.PORDERUSER)"/></EntityType><EntityContainer Name="C">`)
    .replace('</EntityContainer>', '<EntitySet Name="FRAMES" EntityType="Priority.OData.FRAMES"/></EntityContainer>');
  world(t, { meta: meta2, docs: { FRAMES: [{ FNO: 'FO4', STATDES: 'ממתינה לאישור', CODEDES: '', FRAMEUSER_SUBFORM: [{ USERLOGIN: 'GolanB' }] }] } });
  await W.discover({ force: true });
  await W.sweep({ force: true });
  const f = (await W.forUser(golan.id)).items.find((x) => x.docno === 'FO4');
  assert.equal(f.type, W.FALLBACK_NAME);
  assert.equal(f.isNew, true);
  const n = D.all("SELECT title FROM notifications WHERE target_id = ? AND title LIKE '%FRAMES%'", admin.id);
  assert.equal(n.length, 1);
  W.setType('FRAMES', { name: 'הזמנת מסגרת' });
  assert.equal((await W.forUser(golan.id)).items.find((x) => x.docno === 'FO4').type, 'הזמנת מסגרת');
});

test('לא מקושר — ברשימת המנהלים; אחרי קישור הוא רואה מיד', async (t) => {
  reset();
  world(t, { docs: { PORDERS: [PO('PO9', [{ USERLOGIN: 'Ghost' }]), PO('PO10', [])] } });
  await W.sweep({ force: true });
  const v = await W.adminView();
  assert.deepEqual(v.unmapped.map((u) => [u.login, u.name, u.count]), [['Ghost', 'רוח', 1]]);
  assert.deepEqual(v.noSigner.map((d) => d.docno), ['PO10']);
  W.mapUser('Ghost', other.id);
  assert.deepEqual((await W.forUser(other.id)).items.map((x) => x.docno), ['PO9']);
  assert.equal((await W.adminView()).unmapped.length, 0);
  assert.throws(() => W.mapUser('Ghost', 999999), /משתמש משימון פעיל/);
});

test('חזרה מפריוריטי: אושר ועבר לחותם הבא — יוצא, עם השם של הבא; עוד אצלו — נשאר', async (t) => {
  reset();
  const w = world(t, { docs: { PORDERS: [PO('PO1', [{ USERLOGIN: 'GolanB' }, { USERLOGIN: 'GiladK' }])] } });
  await W.sweep({ force: true });
  const id = (await W.forUser(golan.id)).items[0].id;
  assert.equal((await W.check(golan.id, id)).gone, false);
  assert.equal((await W.check(other.id, id)).gone, true, 'מסמך של אחר — לא נחשף');
  w.docs.PORDERS = [PO('PO1', [{ USERLOGIN: 'GolanB', UFLAG: 'Y', UDATE: '2026-11-20' }, { USERLOGIN: 'GiladK' }])];
  assert.deepEqual(await W.check(golan.id, id), { gone: true, docno: 'PO1', status: 'מחכה לאישור', next: 'גלעד כ' });
  assert.equal((await W.forUser(golan.id)).items.length, 0);
});

test('בלי חיבור לפריוריטי — אין סבב, ורשימה ריקה', async (t) => {
  reset();
  Fakes.priority(t, {}, { enabled: false });
  assert.equal(await W.sweep({ force: true }), null);
  assert.deepEqual((await W.forUser(golan.id)).items, []);
});

test('ששלחתי לאישור: מי שפתח (OWNERLOGIN, או בבוט — לפי השרשרת) רואה את מה שממתין לאחרים, עם אצל מי; גם מלפני משימון', async (t) => {
  reset();
  const ronit = user({ full_name: 'רונית ל', email: 'ronit@corp.test', status: 'active' });
  const now = new Date().toISOString();
  D.run("DELETE FROM priority_docs WHERE docno = 'PO7'");
  D.run(`INSERT INTO priority_docs (org_id, user_id, doc, source, stage, docno, company, created_at, updated_at)
    VALUES (1, ?, 'demand', 'whatsapp', 'waiting', 'PO7', ?, ?, ?)`, other.id, require('../../../server/priority/priority-settings').companies().find((c) => !c.test).code, now, now);
  world(t, { docs: { PORDERS: [
    PO('PO5', [{ USERLOGIN: 'GolanB' }], { CURDATE: '2025-01-01T00:00:00Z' }),           // נשלח לפני משימון — RonitL פתחה
    PO('PO6', [{ USERLOGIN: 'RonitL' }]),                                                   // RonitL פתחה וגם חותמת — אצלה "הכל"
    PO('PO7', [{ USERLOGIN: 'GiladK' }], { OWNERLOGIN: 'API VPLANS' }),                    // נפתח בבוט ע"י "מישהו אחר"
    PO('PO8', [], { OWNERLOGIN: 'API VPLANS' }),                                            // בבוט, לא ידוע מי — לאף אחד
    PO('PO9', [{ USERLOGIN: 'GolanB' }], { OWNERLOGIN: 'רונית ל' })                         // בחוזים: השם בעברית במקום שם המשתמש
  ] } });
  await W.sweep({ force: true });
  const r = await W.forUser(ronit.id);
  assert.deepEqual(r.items.map((x) => [x.docno, x.role, x.waitingFor]).sort(), [['PO5', 'sent', 'גולן ב'], ['PO6', 'sign', null], ['PO9', 'sent', 'גולן ב']]);
  const o = await W.forUser(other.id);
  assert.deepEqual(o.items.map((x) => [x.docno, x.role, x.waitingFor, x.owner]), [['PO7', 'sent', 'גלעד כ', 'מישהו אחר']]);
  assert.deepEqual((await W.forUser(golan.id)).items.map((x) => [x.docno, x.role]).sort(), [['PO5', 'sign'], ['PO9', 'sign']]);
  // חזרה מפריוריטי על מה ששלחתי — עוד ממתין: נשאר
  const id = r.items.find((x) => x.docno === 'PO5').id;
  assert.equal((await W.check(ronit.id, id)).gone, false);
});

/** "API read transactions limit exceeded" — בנק הטרנזקציות של פריוריטי נגמר (סוף נובמבר 2026) */
const limitErr = () => Object.assign(new Error('API read transactions limit exceeded'), { status: 429 });

test('באג (01.12.26): בנק הטרנזקציות נגמר בזמן הגילוי — המסכים לא מסומנים "תקלה", והרשימה לא מתרוקנת', async (t) => {
  reset();
  const w = world(t, { docs: { PORDERS: [PO('PO1', [{ USERLOGIN: 'GolanB' }])] } });
  await W.sweep({ force: true });
  assert.deepEqual((await W.forUser(golan.id)).items.map((x) => x.docno), ['PO1']);
  // הבנק נגמר: כל קריאה למסך נדחית; רשימת המסכים ($metadata) עוד עונה
  t.mock.restoreAll();
  Fakes.priority(t, {
    approvalScreens: async () => Priority.parseApprovalScreens(META),
    waitingDoc: async () => { throw limitErr(); },
    waitingDocs: async () => { throw limitErr(); },
    priorityUsers: async () => { throw limitErr(); }
  });
  await W.discover({ force: true });
  await W.sweep({ force: true });
  assert.deepEqual((await W.forUser(golan.id)).items.map((x) => x.docno), ['PO1'], 'מה שהיה — נשאר');
  assert.equal((await W.adminView()).types.find((x) => x.screen === 'PORDERS').status, 'ok');
  // הבנק התחדש — הסבב הבא מעדכן כרגיל
  t.mock.restoreAll();
  w.docs.PORDERS = [PO('PO2', [{ USERLOGIN: 'GolanB' }])];
  world(t, { docs: w.docs });
  await W.sweep({ force: true });
  assert.deepEqual((await W.forUser(golan.id)).items.map((x) => x.docno), ['PO2']);
});

test('באג (01.12.26): מסך שסומן "תקלה" — נבדק שוב אחרי שעה, לא אחרי יום', async (t) => {
  reset();
  Fakes.priority(t, {
    approvalScreens: async () => Priority.parseApprovalScreens(META),
    waitingDoc: async (c, s) => { if (s.screen === 'PORDERS') throw new Error('תקלה זמנית בשרת'); return null; },
    waitingDocs: async () => [],
    priorityUsers: async () => PR_USERS
  });
  await W.discover({ force: true });
  assert.equal((await W.adminView()).types.find((x) => x.screen === 'PORDERS').status, 'error');
  const f = D.getSetting('priority_waiting_found', null);
  D.setSetting('priority_waiting_found', { ...f, at: new Date(Date.now() - 61 * 60000).toISOString() });
  t.mock.restoreAll();
  world(t, { docs: { PORDERS: [PO('PO3', [{ USERLOGIN: 'GolanB' }])] } });
  await W.sweep({ force: true });
  assert.deepEqual((await W.forUser(golan.id)).items.map((x) => x.docno), ['PO3']);
});

test('באג (01.12.26): רשימת המשתמשים של פריוריטי לא נקראת — לא דורסים את הקישור לעובדים', async (t) => {
  reset();
  const w = world(t, { docs: { PORDERS: [PO('PO1', [{ USERLOGIN: 'GolanB' }])] } });
  await W.sweep({ force: true });
  t.mock.restoreAll();
  Fakes.priority(t, {
    approvalScreens: async () => Priority.parseApprovalScreens(META),
    waitingDoc: async () => null,
    waitingDocs: async (c, s) => (w.docs[s.screen] ?? []),
    priorityUsers: async () => { throw limitErr(); }
  });
  await W.sweep({ force: true });
  assert.deepEqual((await W.forUser(golan.id)).items.map((x) => x.docno), ['PO1']);
});

// ---------------------------------------------------------------- 💰 רק מה שחדש או השתנה (01.12.26)

test('💰 סבב: אחרי קריאה מלאה — רק הכותרות; מסמך שלא השתנה לא נקרא שוב, חדש או שאושר בו — נקרא לבד עם המאשרים', async (t) => {
  reset();
  const docs = { PORDERS: [
    PO('PO1', [{ USERLOGIN: 'GolanB', UFLAG: null }], { USERLOGIN: 'GolanB' }),
    PO('PO2', [{ USERLOGIN: 'GolanB', UFLAG: 'Y', UDATE: '2026-11-20T10:00:00Z' }, { USERLOGIN: 'GiladK', UFLAG: null }], { USERLOGIN: 'GolanB' })
  ] };
  const { first, calls } = world(t, { docs });
  await W.sweep({ force: true });
  assert.ok(calls.some((c) => c[0] === 'full' && c[2] === 'PORDERS'), 'הסבב הראשון — מלא');
  assert.equal(D.get('SELECT COUNT(*) AS n FROM priority_waiting').n, 2);

  calls.length = 0;
  await W.sweep({ force: true });
  assert.deepEqual(calls.filter((c) => c[1] === first && c[2] === 'PORDERS'), [['heads', first, 'PORDERS']], 'שום דבר לא השתנה — רק הכותרות');

  // גולן אישר ב-PO1 (בהזמנה ‎USERLOGIN‎ בכותרת הוא החותם הנוכחי), ונכנס PO3
  docs.PORDERS[0] = PO('PO1', [{ USERLOGIN: 'GolanB', UFLAG: 'Y', UDATE: '2026-12-01T09:00:00Z' }, { USERLOGIN: 'GiladK', UFLAG: null }], { USERLOGIN: 'GiladK' });
  docs.PORDERS.push(PO('PO3', [{ USERLOGIN: 'GolanB', UFLAG: null }], { USERLOGIN: 'GolanB' }));
  calls.length = 0;
  await W.sweep({ force: true });
  assert.deepEqual(calls.filter((c) => c[1] === first && c[2] === 'PORDERS').map((c) => c.slice(0, 1).concat(c.slice(3))), [['heads'], ['one', 'PO1'], ['one', 'PO3']]);
  assert.deepEqual((await W.forUser(golan.id)).items.filter((i) => i.role === 'sign').map((i) => i.docno), ['PO3'], 'PO1 כבר לא אצלו');
  assert.deepEqual((await W.forUser(gilad.id)).items.filter((i) => i.role === 'sign').map((i) => i.docno).sort(), ['PO1', 'PO2'], 'PO1 עבר לגלעד; PO2 — כמו שנשמר');

  // PO2 אושר סופית — יצא מהכותרות, נמחק בלי קריאה
  docs.PORDERS.splice(1, 1);
  calls.length = 0;
  await W.sweep({ force: true });
  assert.deepEqual(calls.filter((c) => c[1] === first && c[2] === 'PORDERS').map((c) => c[0]), ['heads']);
  assert.deepEqual((await W.forUser(gilad.id)).items.map((i) => i.docno), ['PO1']);
});

test('💰 סבב: פעם בשעה — קריאה מלאה, גם בלי שינוי בכותרת (ליתר ביטחון)', async (t) => {
  reset();
  const docs = { PORDERS: [PO('PO1', [{ USERLOGIN: 'GolanB', UFLAG: null }], { USERLOGIN: 'GolanB' })] };
  const { first, calls } = world(t, { docs });
  await W.sweep({ force: true });
  // הקריאה המלאה האחרונה — לפני יותר משעה
  const st = D.getSetting('priority_waiting_state', {});
  D.setSetting('priority_waiting_state', { ...st, full: Object.fromEntries(Object.keys(st.full).map((k) => [k, new Date(Date.now() - W.FULL_EVERY - 1000).toISOString()])) });
  calls.length = 0;
  await W.sweep({ force: true });
  assert.deepEqual(calls.filter((c) => c[1] === first && c[2] === 'PORDERS').map((c) => c[0]), ['full']);
});

test('💰 סבב: הרבה מסמכים השתנו (למשל אחרי העדכון, בלי טביעת אצבע שמורה) — קריאה מלאה אחת, לא אחד-אחד', async (t) => {
  reset();
  const docs = { PORDERS: Array.from({ length: W.MAX_SINGLE + 1 }, (_, i) => PO(`PO${i}`, [{ USERLOGIN: 'GolanB', UFLAG: null }], { USERLOGIN: 'GolanB' })) };
  const { first, calls } = world(t, { docs });
  await W.sweep({ force: true });
  D.run('UPDATE priority_waiting SET head = NULL');
  calls.length = 0;
  await W.sweep({ force: true });
  assert.deepEqual(calls.filter((c) => c[1] === first && c[2] === 'PORDERS').map((c) => c[0]), ['heads', 'full']);
  assert.equal(D.get('SELECT COUNT(*) AS n FROM priority_waiting WHERE head IS NOT NULL').n, W.MAX_SINGLE + 1);
});

test('💰 מסך בלי רשימת מאשרים (רק "החותם הבא") — הכותרת היא הכול: תמיד הקריאה הרגילה, בלי כותרות', async (t) => {
  reset();
  const docs = { DINVOICES: [{ IVNUM: 'T1', STATDES: 'ממתין לאישור', NEXTSIGNUSERLOGIN: 'GolanB', SUPDES: 'ספק' }] };
  const { first, calls } = world(t, { docs });
  await W.sweep({ force: true });
  await W.sweep({ force: true });
  assert.deepEqual(calls.filter((c) => c[1] === first && c[2] === 'DINVOICES').map((c) => c[0]), ['full', 'full']);
});

test('💰 הכותרת נקראת בלי המאשרים, ועם השדות שמשתנים באישור (‎marks‎ — רק מה שקיים במסך)', async (t) => {
  const meta = META.replace('<Property Name="USERLOGIN" Type="Edm.String"/><NavigationProperty Name="PORDERITEMS_SUBFORM"',
    '<Property Name="USERLOGIN" Type="Edm.String"/><Property Name="UDATE" Type="Edm.DateTimeOffset"/><NavigationProperty Name="PORDERITEMS_SUBFORM"');
  const po = Priority.parseApprovalScreens(meta).find((s) => s.screen === 'PORDERS');
  assert.deepEqual(po.marks, ['UDATE']);
  const urls = [];
  t.mock.method(globalThis, 'fetch', async (url) => { urls.push(decodeURIComponent(String(url))); return new Response(JSON.stringify({ value: [] }), { status: 200, headers: { 'content-type': 'application/json' } }); });
  t.after(() => Priority.configure(null));
  Priority.configure({ credentials: () => ({ host: 'prio.test', ini: 'x.ini', user: 'API', password: 'PAT' }) });
  await Priority.waitingHeads('test11', po);
  await Priority.waitingDocs('test11', po);
  assert.ok(urls[0].includes('$select=ORDNAME,') && urls[0].includes(',UDATE') && !urls[0].includes('$expand'), urls[0]);
  assert.ok(urls[1].includes(',UDATE') && urls[1].includes('$expand=PORDERUSER_SUBFORM'), urls[1]);
});


// ---------------------------------------------------------------- 📤 ששלחתי — ההיסטוריה (01.12.26)

test('decisionOf — אושר / נדחה (מי ומתי מיומן הסטטוסים), בוטל, חזר להמתנה', () => {
  const log = (...xs) => xs.map(([UDATE, STATDES, USERLOGIN]) => ({ UDATE, STATDES, USERLOGIN }));
  // דרישה / הזמנה שנדחתה: רשימת המאשרים ריקה — מי דחה רק ביומן
  assert.deepEqual(W.decisionOf({ STATDES: 'נדחתה', DOCTODOLISTLOG_SUBFORM: log(['2026-11-19T13:27:00Z', 'מחכה לאישור', 'Hani'], ['2026-11-29T15:11:00Z', 'נדחתה', 'ShikmaB'], ['2026-11-19T12:35:00Z', 'טיוטא', 'Hani']) }),
    { status: 'bad', docStatus: 'נדחתה', at: '2026-11-29T15:11:00Z', by: 'ShikmaB' });
  // אושרה ואחר כך נשלחה לספק — מי אישר: השינוי שאחרי ההמתנה
  assert.deepEqual(W.decisionOf({ STATDES: 'נשלחה לספק', DOCTODOLISTLOG_SUBFORM: log(['2026-12-01T08:00:00Z', 'מחכה לאישור', 'Hani'], ['2026-12-02T09:00:00Z', 'אושרה', 'GiladK'], ['2026-12-02T10:00:00Z', 'נשלחה לספק', 'Hani']) }),
    { status: 'ok', docStatus: 'נשלחה לספק', at: '2026-12-02T09:00:00Z', by: 'GiladK' });
  assert.equal(W.decisionOf({ STATDES: 'מבוטלת' }).status, 'gone');
  assert.equal(W.decisionOf({ STATDES: 'טיוטא' }).status, 'gone');
  assert.equal(W.decisionOf({ STATDES: 'מחכה לאישור' }).status, 'back');
  assert.equal(W.decisionOf(null).status, 'gone');
  assert.equal(W.decisionOf({ STATDES: 'אושרה' }).by, null, 'בלי יומן — לא ידוע מי');
});

const thisMonth = () => new Date().toISOString();
const lastMonth = () => new Date(Date.now() - 40 * 86400000).toISOString();

test('ששלחתי: מסמך שיצא מההמתנה — נבדק פעם אחת; נדחה ומי דחה, אושר ומי אישר; גם מה שעוד ממתין', async (t) => {
  reset();
  D.run('DELETE FROM priority_sent');
  const ronit = user({ full_name: 'רונית ל', email: 'ronit2@corp.test', status: 'active' });
  D.setSetting('priority_user_map', { RonitL: ronit.id });
  const mine = (no, extra = {}) => PO(no, [{ USERLOGIN: 'GolanB' }], { OWNERLOGIN: 'RonitL', ...extra });
  const history = {};
  const w = world(t, { docs: { PORDERS: [mine('PO-A'), mine('PO-B'), mine('PO-C')] }, history });
  await W.sweep({ force: true });
  assert.deepEqual((await W.forUser(ronit.id)).items.map((x) => [x.docno, x.state]).sort(), [['PO-A', 'wait'], ['PO-B', 'wait'], ['PO-C', 'wait']]);
  // PO-A נדחתה, PO-B אושרה; PO-C עוד ממתינה
  history['PO-A'] = { ORDNAME: 'PO-A', STATDES: 'נדחתה', DOCTODOLISTLOG_SUBFORM: [{ UDATE: thisMonth(), STATDES: 'נדחתה', USERLOGIN: 'GolanB' }] };
  history['PO-B'] = { ORDNAME: 'PO-B', STATDES: 'אושרה', DOCTODOLISTLOG_SUBFORM: [{ UDATE: '2026-01-01T00:00:00Z', STATDES: 'מחכה לאישור', USERLOGIN: 'RonitL' }, { UDATE: thisMonth(), STATDES: 'אושרה', USERLOGIN: 'GiladK' }] };
  w.docs.PORDERS = [mine('PO-C')];
  D.setSetting('priority_waiting_state', { ...D.getSetting('priority_waiting_state', {}), full: {} });   // קריאה מלאה
  await W.sweep({ force: true });
  const r = (await W.forUser(ronit.id)).items;
  const by = Object.fromEntries(r.map((x) => [x.docno, x]));
  assert.equal(by['PO-C'].state, 'wait');
  assert.equal(by['PO-A'].state, 'bad');
  assert.equal(by['PO-A'].decidedBy, 'גולן ב');
  assert.equal(by['PO-B'].state, 'ok');
  assert.equal(by['PO-B'].decidedBy, 'גלעד כ');
  assert.ok(by['PO-A'].id < 0, 'מההיסטוריה — בלי בדיקה כשחוזרים מפריוריטי');
  assert.equal(D.all("SELECT * FROM priority_sent WHERE status = 'left'").length, 0, 'כל מה שיצא — נבדק');
  // סבב נוסף — לא קורא שוב את מה שכבר הוכרע
  let reads = 0;
  t.mock.restoreAll();
  world(t, { docs: { PORDERS: [mine('PO-C')] }, history: new Proxy(history, { get: (o, k) => { reads += 1; return o[k]; } }) });
  await W.sweep({ force: true });
  assert.equal(reads, 0);
  D.setSetting('priority_user_map', {});
});

test('ששלחתי: אושר — חשבון חלקי עד שמשולם; הזמנה וחוזה — עד סוף החודש שבו אושרו; נדחה — רק החודש', () => {
  reset();
  D.run('DELETE FROM priority_sent');
  D.run("DELETE FROM payment_items WHERE ref LIKE 'X1:%'");
  const ronit = user({ full_name: 'רונית ל', email: 'ronit3@corp.test', status: 'active' });
  const row = (screen, docno, status, decided) => D.run(`INSERT INTO priority_sent (org_id, company, screen, docno, owner_user_id, status, decided_at, decided_by, created_at, updated_at)
    VALUES (1, 'X1', ?, ?, ?, ?, ?, 'GolanB', ?, ?)`, screen, docno, ronit.id, status, decided, decided, decided);
  row('PORDERS', 'PO-NOW', 'ok', thisMonth());
  row('PORDERS', 'PO-OLD', 'ok', lastMonth());
  row('MED_PORDERS', 'CO-OLD', 'ok', lastMonth());
  row('MED_DOCUMENTS_P', 'PC-OPEN', 'ok', lastMonth());
  row('MED_DOCUMENTS_P', 'PC-PAID', 'ok', thisMonth());
  row('DINVOICES', 'T-NONE', 'ok', lastMonth());
  row('PORDERS', 'PO-REJ-NOW', 'bad', thisMonth());
  row('PORDERS', 'PO-REJ-OLD', 'bad', lastMonth());
  const pay = (ref, stage, payDay = '2026-12-15') => D.run(`INSERT INTO payment_items (ref, org_id, company, type, docno, stage, amount, pay_day, first_pay_day, invoices, data, first_seen, last_seen, stage_at)
    VALUES (?, 1, 'X1', ?, ?, ?, 0, ?, ?, '[]', '{}', ?, ?, ?)`, ref, ref.split(':')[1], ref.split(':')[2], stage, payDay, payDay, thisMonth(), thisMonth(), thisMonth());
  pay('X1:partial:PC-OPEN', 'open');
  pay('X1:partial:PC-PAID', 'paid');
  return W.forUser(ronit.id).then(({ items }) => {
    const got = Object.fromEntries(items.map((x) => [x.docno, x]));
    assert.deepEqual(Object.keys(got).sort(), ['PC-OPEN', 'PO-NOW', 'PO-REJ-NOW', 'T-NONE'].sort());
    assert.deepEqual(got['PC-OPEN'].pay, { stage: 'open', payDay: '2026-12-15' });
    assert.deepEqual(got['T-NONE'].pay, { stage: 'none', payDay: '' });
    assert.equal(got['PO-NOW'].pay, null);
  });
});

test('ששלחתי: מגבלת קריאות בזמן הבדיקה — נשאר "יצא", ונבדק בסבב הבא', async (t) => {
  reset();
  D.run('DELETE FROM priority_sent');
  const ronit = user({ full_name: 'רונית ל', email: 'ronit4@corp.test', status: 'active' });
  D.setSetting('priority_user_map', { RonitL: ronit.id });
  const w = world(t, { docs: { PORDERS: [PO('PO-L', [{ USERLOGIN: 'GolanB' }], { OWNERLOGIN: 'RonitL' })] } });
  await W.sweep({ force: true });
  t.mock.restoreAll();
  w.docs.PORDERS = [];
  const pr = world(t, { docs: w.docs });
  t.mock.method(Priority, 'docHistory', async () => { throw limitErr(); });
  D.setSetting('priority_waiting_state', { ...D.getSetting('priority_waiting_state', {}), full: {} });
  await W.sweep({ force: true });
  assert.equal(D.get("SELECT status FROM priority_sent WHERE docno = 'PO-L'").status, 'left');
  D.setSetting('priority_user_map', {});
  void pr;
});


test('הזמנת מסגרת (03.12.26): מסך סגור ל-API נבדק שוב אחרי 6 שעות — כשנפתח, נכנס בשם "הזמנת מסגרת"', async (t) => {
  reset();
  const meta = META.replace('<EntityContainer Name="C">', `<EntityType Name="PDEAL"><Key><PropertyRef Name="DEALNAME"/></Key><Property Name="DEALNAME" Type="Edm.String"/>
    <Property Name="STATDES" Type="Edm.String"/><Property Name="SUPDES" Type="Edm.String"/><NavigationProperty Name="PDEALUSER_SUBFORM" Type="Collection(Priority.OData.PORDERUSER)"/></EntityType><EntityContainer Name="C">`)
    .replace('</EntityContainer>', '<EntitySet Name="PDEAL" EntityType="Priority.OData.PDEAL"/></EntityContainer>');
  world(t, { meta, blocked: ['NOAPI', 'PDEAL'], docs: {} });
  await W.discover({ force: true });
  assert.equal((await W.adminView()).types.find((x) => x.screen === 'PDEAL').status, 'blocked');
  // 5 שעות — עוד לא נבדק שוב
  const f = D.getSetting('priority_waiting_found', null);
  D.setSetting('priority_waiting_found', { ...f, at: new Date(Date.now() - 5 * 3600000).toISOString() });
  t.mock.restoreAll();
  world(t, { meta, blocked: ['NOAPI'], docs: { PDEAL: [{ DEALNAME: 'PL26000004', STATDES: 'מחכה לאישור', SUPDES: 'רדימיקס', PDEALUSER_SUBFORM: [{ USERLOGIN: 'GolanB' }] }] } });
  await W.sweep({ force: true });
  assert.equal((await W.forUser(golan.id)).items.length, 0);
  // מנהל פריוריטי פתח את המסך; עברו 6 שעות — נבדק שוב ונכנס
  D.setSetting('priority_waiting_found', { ...D.getSetting('priority_waiting_found', null), at: new Date(Date.now() - 6.1 * 3600000).toISOString() });
  await W.sweep({ force: true });
  const it = (await W.forUser(golan.id)).items.find((x) => x.docno === 'PL26000004');
  assert.equal(it.type, 'הזמנת מסגרת');
  assert.equal(it.isNew, false, 'סוג מוכר — לא "חדש"');
});

test('"בדוק עכשיו" (03.12.26): מסך שנפתח בפריוריטי נכנס מיד, בלי לחכות 6 שעות', async (t) => {
  reset();
  const meta = META.replace('<EntityContainer Name="C">', `<EntityType Name="PDEAL"><Key><PropertyRef Name="DEALNAME"/></Key><Property Name="DEALNAME" Type="Edm.String"/>
    <Property Name="STATDES" Type="Edm.String"/><NavigationProperty Name="PDEALUSER_SUBFORM" Type="Collection(Priority.OData.PORDERUSER)"/></EntityType><EntityContainer Name="C">`)
    .replace('</EntityContainer>', '<EntitySet Name="PDEAL" EntityType="Priority.OData.PDEAL"/></EntityContainer>');
  world(t, { meta, blocked: ['NOAPI', 'PDEAL'] });
  await W.discover({ force: true });
  t.mock.restoreAll();
  world(t, { meta, blocked: ['NOAPI'], docs: { PDEAL: [{ DEALNAME: 'BP26000004', STATDES: 'מחכה לאישור', PDEALUSER_SUBFORM: [{ USERLOGIN: 'GolanB' }] }] } });
  const v = await W.recheck();
  assert.equal(v.types.find((x) => x.screen === 'PDEAL').status, 'ok');
  assert.deepEqual((await W.forUser(golan.id)).items.map((x) => [x.docno, x.type]), [['BP26000004', 'הזמנת מסגרת']]);
});
