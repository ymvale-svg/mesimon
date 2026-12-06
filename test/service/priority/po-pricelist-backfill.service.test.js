'use strict';
/**
 * 🏷️ פריטים למחירון — מישיבת הרכש (06.12.26): סריקה לאחור של ההזמנות של מנהלת הרכש מתאריך, פתיחת מחירון לספק בלי מחירון,
 * מייל בוקר, והצעה שהשאלה עליה בבוט פגה — נשארת במסך. פריוריטי, וואטסאפ והדואר מזויפים.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { setup, worker, at, chat, Fakes, D } = require('./helpers');
const Settings = require('../../../server/priority/priority-settings');
const Mailer = require('../../../server/integrations').Mailer;
const PL = require('../../../server/priority/po-pricelist');

setup();

let seqNo = 0;
const po = (o = {}) => ({
  ORDNAME: `PO27${String(++seqNo).padStart(6, '0')}${Math.floor(Math.random() * 1000)}`, SUPNAME: 'S-1', CDES: 'טובול', PROJDOCNO: 'PR7', PROJDES: 'אלעד',
  CODE: 'ש"ח', CURVERSION: 1, CURDATE: '2026-10-12T00:00:00Z', OWNERLOGIN: 'shikma',
  lines: [
    { LINE: 1, PARTNAME: 'A-1', PDES: 'צינור PVC 110', TUNITNAME: 'מטר', PRICE: 32.5, PERCENT: 0 },
    { LINE: 2, PARTNAME: 'B-2', PDES: 'זווית PVC', TUNITNAME: "יח'", PRICE: 10, PERCENT: 0 }
  ],
  ...o
});
const GENERAL = (parts = []) => [{ name: '0003', des: 'כללי', date: '2026-08-01T00:00:00Z', code: 'ש"ח', projects: [], projectNames: [], parts: new Set(parts) }];

function world(t, { lists = () => GENERAL(), orders = [], mapped = true, reads = {}, writes = {} } = {}) {
  const buyer = worker({ role: 'manager', full_name: 'שקמה רכש', email: `buyer-${process.hrtime.bigint()}@test.local` });
  at(t);
  D.setSetting('wa_actions', { ...D.getSetting('wa_actions', {}), po_pricelist: { enabled: true, audience: 'all', examples: [] } });
  D.setSetting('po_pricelist_backfill', null);
  D.setSetting('po_pricelist_morning_last', '');
  D.setSetting('priority_user_map', mapped ? { shikma: buyer.id } : {});
  t.mock.method(Settings, 'defaults', () => ({ ...Settings.DEFAULTS, buyerUserId: buyer.id }));
  t.mock.method(Settings, 'writable', () => ['test11']);
  const byName = new Map(orders.map((o) => [o.ORDNAME, o]));
  const asked = [];
  const pr = Fakes.priority(t, {
    supplierPriceLists: async (c, sup) => lists(sup),
    supplierParts: async () => [],
    priorityUsers: async () => [],
    ordersOfOwner: async (c, q) => { asked.push(q); return orders.map((o) => ({ ORDNAME: o.ORDNAME, CURVERSION: o.CURVERSION, CURDATE: o.CURDATE })); },
    orderForNotice: async (c, name) => byName.get(name) ?? null,
    ...reads
  }, { writes: { addPriceListItem: async () => ({ PART: 1, QUANT: 1 }), addSupplierPart: async () => ({ KLINE: 1 }), ...writes } });
  return { buyer, pr, asked, byName };
}

/** הסריקה רצה ברקע — מחכים שתסתיים */
async function settle() {
  for (let i = 0; i < 200 && PL.backfillStatus().running && !PL.backfillStatus().error; i++) await new Promise((r) => setImmediate(r));
}

const rowOf = (ordname) => D.get('SELECT * FROM po_pricelist_offers WHERE ordname = ?', ordname);

test('🔙 סריקה לאחור: רק ההזמנות של מנהלת הרכש מהתאריך; ההצעות במסך, ובלי הודעה בבוט', async (t) => {
  const a = po();
  const b = po({ SUPNAME: 'S-2', CDES: 'פרישמן', CURDATE: '2026-11-01T00:00:00Z' });
  const inList = po({ lines: [{ LINE: 1, PARTNAME: 'K-9', PDES: 'בלוק', PRICE: 5, PERCENT: 0 }] });
  const { buyer, asked } = world(t, { orders: [a, b, inList], lists: () => GENERAL(['K-9']) });
  const c = chat(t, buyer);
  const st = await PL.startBackfill(buyer.id, { since: '2026-10-01' });
  assert.equal(st.running, true);
  await settle();
  assert.deepEqual(asked.map((q) => [q.since, q.owner]), [['2026-10-01', 'shikma']], 'רק של המשתמש שלה בפריוריטי');
  const done = PL.backfillStatus();
  assert.deepEqual([done.running, done.total, done.done, done.found], [false, 3, 3, 2]);
  assert.deepEqual(c.wa.texts(), [], 'מהסריקה לאחור — לא הודעה לכל הזמנה');
  const open = PL.forScreen(buyer.id).open;
  const mine = open.filter((o) => [a.ORDNAME, b.ORDNAME].includes(o.ordname));
  assert.equal(mine.length, 2);
  assert.deepEqual(mine.map((o) => [o.source, o.owner]), [['backfill', 'shikma'], ['backfill', 'shikma']]);
  assert.equal(mine.find((o) => o.ordname === b.ORDNAME).poDate, '2026-11-01');
  assert.equal(rowOf(inList.ORDNAME).status, 'none', 'הכל כבר במחירון — לא מוצע');
  // הסבב של הבוט (‎flush‎) לא שולח את מה שנמצא בסריקה לאחור
  await PL.flush();
  assert.deepEqual(c.wa.texts(), []);
});

test('🔙 סריקה לאחור — הזמנה שכבר נבדקה לא נקראת שוב; מנהלת רכש שלא נמצאה בפריוריטי — 409; עובד אחר — 403', async (t) => {
  const a = po();
  const { buyer, pr } = world(t, { orders: [a], mapped: false });
  await assert.rejects(PL.startBackfill(buyer.id, { since: '2026-10-01' }), (e) => e.status === 409 && /לא מצאתי את המשתמש/.test(e.message));
  D.setSetting('priority_user_map', { shikma: buyer.id });
  await assert.rejects(PL.startBackfill(buyer.id, { since: '2027-01-01' }), (e) => e.status === 400, 'תאריך עתידי');
  const other = worker({ email: `o-${process.hrtime.bigint()}@test.local` });
  await assert.rejects(PL.startBackfill(other.id, {}), (e) => e.status === 403);
  await PL.offer('test11', a);
  await PL.startBackfill(buyer.id, { since: '2026-10-01' });
  await settle();
  assert.equal(PL.backfillStatus().total, 0, 'כבר יש לה הצעה');
  assert.equal(pr.writes.length, 0);
});

test('📒 ספק בלי מחירון: מופיע פעם אחת במסך עם כל ההזמנות; "לפתוח מחירון" ← נפתח בפריוריטי, וההזמנות מוצעות (בלי הודעה בבוט)', async (t) => {
  let opened = null;
  const a = po({ SUPNAME: 'S-NEW', CDES: 'רדימיקס' });
  const b = po({ SUPNAME: 'S-NEW', CDES: 'רדימיקס' });
  const { buyer, pr } = world(t, {
    orders: [a, b],
    lists: (sup) => (sup === 'S-NEW' && opened ? [{ ...opened, des: 'רדימיקס', code: 'ש"ח', projects: [], projectNames: [], parts: new Set() }] : sup === 'S-NEW' ? [] : GENERAL()),
    writes: { openPriceList: async (c, q) => { opened = { name: 'S-NEW', date: '2026-11-10T00:00:00Z' }; return opened; } }
  });
  const c = chat(t, buyer);
  await PL.offer('test11', a);
  await PL.offer('test11', b);
  assert.equal(c.wa.texts().filter((x) => /אין מחירון/.test(x)).length, 1, 'הודעה אחת לספק');
  c.wa.clear();
  const sup = PL.forScreen(buyer.id).noListSuppliers.find((g) => g.supname === 'S-NEW');
  assert.deepEqual([sup.orders.length, sup.items, sup.supplier], [2, 2, 'רדימיקס'], 'גם ההזמנה השנייה — במסך');
  const r = await PL.openList(buyer.id, { company: 'test11', supname: 'S-NEW' });
  assert.match(r.text, /נפתח מחירון S-NEW לספק רדימיקס\. 2 הזמנות עם 4 פריטים/);
  assert.deepEqual(pr.wrote('openPriceList').map((w) => [w.args[0], w.args[1].supname, w.args[1].des]), [['test11', 'S-NEW', 'רדימיקס']]);
  const scr = PL.forScreen(buyer.id);
  assert.equal(scr.noListSuppliers.find((g) => g.supname === 'S-NEW'), undefined);
  assert.deepEqual(scr.open.filter((o) => o.supname === 'S-NEW').map((o) => [o.status, o.list?.name]), [['pending', 'S-NEW'], ['pending', 'S-NEW']]);
  await PL.flush();
  assert.deepEqual(c.wa.texts().filter((x) => /רדימיקס/.test(x)), [], 'אחרי פתיחה מהמסך — לא הודעה לכל הזמנה');
  await assert.rejects(PL.openList(buyer.id, { company: 'test11', supname: 'S-NEW' }), (e) => e.status === 404);
});

test('📒 לספק כבר נפתח מחירון בפריוריטי (בינתיים) — לא פותחים שוב, רק מציעים', async (t) => {
  let has = false;
  const a = po({ SUPNAME: 'S-MID' });
  const { buyer, pr } = world(t, { orders: [a], lists: (sup) => (sup === 'S-MID' && !has ? [] : GENERAL()) });
  chat(t, buyer);
  await PL.offer('test11', a);
  has = true;
  const r = await PL.openList(buyer.id, { company: 'test11', supname: 'S-MID' });
  assert.match(r.text, /כבר יש מחירון \(0003\)/);
  assert.equal(pr.wrote('openPriceList').length, 0);
});

test('⏳ השאלה בבוט פגה — ההצעה נשארת במסך ואפשר להוסיף ממנו', async (t) => {
  const a = po();
  const { buyer, pr } = world(t, { orders: [a] });
  chat(t, buyer);
  const b = await PL.offer('test11', a);
  D.run("UPDATE po_pricelist_offers SET created_at = '2026-11-01T00:00:00Z' WHERE id = ?", b.id);
  await PL.flush();
  assert.equal(rowOf(a.ORDNAME).status, 'expired');
  const o = PL.forScreen(buyer.id).open.find((x) => x.id === b.id);
  assert.ok(o, 'עדיין במסך');
  const r = await PL.act(buyer.id, b.id, { action: 'write', items: [{ n: 1, pick: true }, { n: 2, pick: false }] });
  assert.match(r.text, /נוסף פריט אחד/);
  assert.equal(pr.wrote('addPriceListItem').length, 1);
});

test('☀️ מייל בוקר: ביום עבודה משעת סיכום הבוקר, פעם ביום — כמה ספקים וכמה פריטים, וספקים בלי מחירון', async (t) => {
  const a = po({ SUPNAME: 'S-MAIL', CDES: 'טובול מייל' });
  const n = po({ SUPNAME: 'S-NOLIST-M', CDES: 'פרישמן בלי מחירון' });
  const { buyer } = world(t, { orders: [a, n], lists: (sup) => (sup === 'S-NOLIST-M' ? [] : GENERAL()) });
  chat(t, buyer);
  const sent = [];
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (m) => { sent.push(m); return 'id'; });
  D.setSetting('public_url', 'https://mesimon.example');
  t.after(() => D.setSetting('public_url', ''));
  await PL.offer('test11', a);
  await PL.offer('test11', n);
  const r = await PL.morning();
  assert.equal(r.sent, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, D.get('SELECT email FROM users WHERE id = ?', buyer.id).email);
  assert.match(sent[0].subject, /בוקר טוב — .*ספק.* עם פריטים להוספה למחירון/);
  assert.match(sent[0].text, /^בוקר טוב שקמה, יש /);
  assert.match(sent[0].text, /• טובול מייל — 2 פריטים \(הזמנה אחת\)/);
  assert.match(sent[0].text, /בלי מחירון: .*פרישמן בלי מחירון/);
  assert.match(sent[0].text, /https:\/\/mesimon\.example\/priority\/pricelist/);
  assert.equal((await PL.morning()).reason, 'sent_today');
  assert.equal(sent.length, 1);
});

test('☀️ מייל בוקר — לא לפני השעה, לא בשבת, ובלי מה להוסיף — בלי מייל', async (t) => {
  const { buyer } = world(t);
  chat(t, buyer);
  const sent = [];
  t.mock.method(Mailer, 'isEnabled', () => true);
  t.mock.method(Mailer, 'send', async (m) => { sent.push(m); });
  t.mock.timers.setTime(Date.parse('2026-11-10T05:00:00Z')); // 07:00 בישראל
  assert.equal((await PL.morning()).reason, 'early');
  t.mock.timers.setTime(Date.parse('2026-11-14T09:00:00Z')); // שבת
  assert.equal((await PL.morning()).reason, 'not_workday');
  // אין הצעות פתוחות
  D.run("UPDATE po_pricelist_offers SET status = 'declined' WHERE status IN ('pending','asked','expired','no_list','no_list_sent')");
  t.mock.timers.setTime(Date.parse('2026-11-15T08:00:00Z')); // ראשון, 10:00
  assert.equal((await PL.morning()).reason, 'nothing');
  assert.equal(sent.length, 0);
});
