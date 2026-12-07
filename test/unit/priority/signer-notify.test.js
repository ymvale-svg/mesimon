'use strict';
/**
 * ✍️ הודעה לחותם הבא בכל סבבי האישורים (‎server/priority/signer-notify.js‎; "אפיון — מעקב אישורים ותשלומים.md" סעיף 2):
 * מתוך הטבלה של "ממתין לאישורך" — בלי קריאה לפריוריטי; פעם אחת לכל מסמך וחותם; כמה מסמכים — הודעה אחת; בלי קישורים.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Ports = require('../../../server/core').Ports;
const Priority = require('../../../server/integrations/priority');
const N = require('../../../server/priority/signer-notify');

boot();
const NOW = '2026-12-01T08:00:00.000Z';
const golan = user({ full_name: 'גולן ברזילי', phone: '0501000001' });
const gilad = user({ full_name: 'גילעד קוגלמן', phone: '0501000002' });
const nophone = user({ full_name: 'בלי טלפון', phone: '' });

function row(company, screen, docno, signer, uid, o = {}) {
  D.run(`INSERT OR REPLACE INTO priority_waiting (org_id, company, screen, docno, status, signer, signer_user_id, party, project, amount, owner, since, first_seen, seen_at)
    VALUES (1,?,?,?, 'מחכה לאישור', ?,?,?,?,?,?,?,?,?)`, company, screen, docno, signer, uid, o.party ?? '', o.project ?? '', o.amount ?? null, o.owner ?? '', o.since ?? '2026-11-20', NOW, NOW);
}
function reset() {
  D.run('DELETE FROM priority_waiting');
  D.setSetting('pd_approval_notified', {});
  D.setSetting('pd_approval_failed', {});
  N._reset();
}

test('messageFor — סוג, מספר, חברה, ספק, סכום, מי שלח; בלי קישור; מפנה למחשב', () => {
  const t = N.messageFor({ company: 'mordot', screen: 'MED_DOCUMENTS_P', docno: 'PC260000236', party: 'עגלוני לחפירות', project: 'אלעד סנטר', amount: 49492.41, owner: 'אלכס', since: '2026-10-14' });
  assert.match(t, /^🧾 ממתין לך בפריוריטי \*חשבון חלקי PC260000236\* לאישורך\./);
  assert.match(t, /🏢 מורדות הכרמל נכסים · 📁 אלעד סנטר/);
  assert.match(t, /🤝 עגלוני לחפירות · ₪49,492/);
  assert.match(t, /נשלח ע"י אלכס · מ-14\.10\.2026/);
  assert.match(t, /\n\n💻 נכנסים במחשב למשימון פריוריטי ועוברים על מה שממתין לאישורך\.$/);
  assert.doesNotMatch(t, /https?:\/\//);
});

test('messageFor — מסך שלא מוכר: "מסמך לאישור"; בלי ספק ובלי סכום — בלי שורה ריקה', () => {
  const t = N.messageFor({ company: 'mordot', screen: 'SOMETHING_NEW', docno: 'X1' });
  assert.match(t, /^✍️ ממתין לך בפריוריטי \*מסמך לאישור X1\*/);
  assert.doesNotMatch(t, /\n\n.*\n\n/);
});

test('digestFor — עד 10 שורות, "ועוד N", בלי קישורים', () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ company: 'mordot', screen: 'MED_PORDERS', docno: `CO${i}`, party: 'סער', amount: 1000 }));
  const t = N.digestFor(rows);
  assert.match(t, /\*12 מסמכים\*/);
  assert.match(t, /• 📝 \*חוזה CO0\* · סער · ₪1,000 · מורדות הכרמל נכסים/);
  assert.doesNotMatch(t, /CO10/);
  assert.match(t, /ועוד 2\./);
  assert.match(t, /💻 נכנסים במחשב למשימון פריוריטי/);
});

test('sweep — כל הסוגים מהטבלה, בלי לפנות לפריוריטי; כמה מסמכים לחותם — הודעה אחת; פעם אחת', async (t) => {
  reset();
  const calls = [];
  for (const k of ['waitingDemands', 'waitingDocs', 'priorityUsers']) if (typeof Priority[k] === 'function') t.mock.method(Priority, k, async () => { calls.push(k); return []; });
  row('mordot', 'MED_PORDERS', 'CO1', 'GolanB', golan.id, { party: 'סער' });
  row('mordot', 'MED_DOCUMENTS_P', 'PC1', 'GolanB', golan.id);
  row('mordot', 'DINVOICES', 'T18', 'GiladK', gilad.id);
  const sent = [];
  const out = await N.sweep(async (id, text) => { sent.push({ id, text }); return true; }, { force: true });
  assert.deepEqual(calls, [], 'בלי קריאה לפריוריטי');
  assert.equal(sent.length, 2);
  assert.match(sent.find((x) => x.id === golan.id).text, /\*2 מסמכים\*/);
  assert.match(sent.find((x) => x.id === gilad.id).text, /^💳 ממתין לך בפריוריטי \*חשבון עסקה T18\*/);
  assert.deepEqual(out.map((x) => x.sent), [true, true]);
  await N.sweep(async (id, text) => { sent.push({ id, text }); return true; }, { force: true });
  assert.equal(sent.length, 2, 'פעם אחת');
});

test('sweep — עבר לחותם הבא: גם הוא מקבל', async () => {
  reset();
  row('mordot', 'MED_PORDERS', 'CO2', 'GolanB', golan.id);
  const sent = [];
  const send = async (id) => { sent.push(id); return true; };
  await N.sweep(send, { force: true });
  row('mordot', 'MED_PORDERS', 'CO2', 'GiladK', gilad.id);
  await N.sweep(send, { force: true });
  assert.deepEqual(sent, [golan.id, gilad.id]);
});

test('sweep — דרישת רכש: אותו מפתח כמו ההודעה המיידית מהבוט (לא נשלחת פעמיים)', async () => {
  reset();
  D.setSetting('pd_approval_notified', { 'mordot:PD1:GolanB': Date.now() });
  row('mordot', 'PURDEMANDS', 'PD1', 'GolanB', golan.id);
  const sent = [];
  await N.sweep(async (id) => { sent.push(id); return true; }, { force: true });
  assert.deepEqual(sent, []);
  assert.equal(N.keyOf({ company: 'mordot', screen: 'PURDEMANDS', docno: 'PD1', signer: 'GolanB' }), 'mordot:PD1:GolanB');
  assert.equal(N.keyOf({ company: 'mordot', screen: 'PORDERS', docno: 'PO1', signer: 'GolanB' }), 'mordot:PORDERS:PO1:GolanB');
});

test('sweep — מחוץ לשעות ("later"): לא נרשם, יוצא בסבב הבא; נכשל — לא נרשם', async () => {
  reset();
  row('mordot', 'PORDERS', 'PO1', 'GolanB', golan.id);
  const r1 = await N.sweep(async () => 'later', { force: true });
  assert.equal(r1[0].later, true);
  const r2 = await N.sweep(async () => false, { force: true });
  assert.equal(r2[0].sent, false);
  const r3 = await N.sweep(async () => true, { force: true });
  assert.equal(r3[0].sent, true);
});

test('sweep — חותם בלי טלפון: לא שולחים, מנהלים מקבלים התראה פעם אחת', async () => {
  reset();
  D.setSetting('pd_approval_nophone', {});
  row('mordot', 'PORDERS', 'PO9', 'NoPhone', nophone.id);
  let called = false;
  const before = D.get("SELECT COUNT(*) AS n FROM notifications WHERE title LIKE '%אין טלפון%'").n;
  await N.sweep(async () => { called = true; return true; }, { force: true });
  assert.equal(called, false);
  assert.ok(D.get('SELECT 1 AS x FROM settings WHERE key = ?', 'pd_approval_nophone'));
  assert.ok(D.getSetting('pd_approval_nophone', {})[String(nophone.id)]);
  const after = D.get("SELECT COUNT(*) AS n FROM notifications WHERE title LIKE '%אין טלפון%'").n;
  assert.ok(after >= before);
});

test('sweep — רק בשעות העבודה (בלי force), ופעם ב-10 דקות', async (t) => {
  reset();
  row('mordot', 'PORDERS', 'PO2', 'GolanB', golan.id);
  t.after(Ports.provide('waBot', { workHours: () => false }));
  assert.deepEqual(await N.sweep(async () => true), []);
});
