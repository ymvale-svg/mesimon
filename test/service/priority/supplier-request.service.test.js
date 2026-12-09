'use strict';
/**
 * 🆕 קבלת סחורה מספק שאינו בפריוריטי (09.12.26): "ספק חדש — לרכש" ← האישורים (ניהול חשבון, ניהול ספרים) ← מייל לרכש
 * עם החשבונית והאישורים (מה שחסר — מסומן) ← הספק נפתח בפריוריטי ← הקליטה ממשיכה לבד, והעובד מקבל הודעה בוואטסאפ ובמייל.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const H = require('./helpers');
const { BTN } = require('../../../server/whatsapp/wa-ui');
const GR = require('../../../server/priority/goods-receipt');
const SupReq = require('../../../server/priority/supplier-request');
const Settings = require('../../../server/priority/priority-settings');
const Mailer = require('../../../server/integrations/mailer');
const { D } = require('../../helpers/db');

H.setup();

const NEW_SUP = 'ספק חדש — לרכש 🆕';
const SEND = 'שלח לרכש 📨';

let vatSeq = 0;
function doc(o = {}) {
  return {
    doc_type: 'invoice', doc_label: 'חשבונית מס', recipient_name: 'אשל הירדן יזום ובנין', recipient_vat: '512061185', other_ids: [],
    supplier_name: 'תעשיות פלדה לבניין', supplier_vat: '', doc_number: '8801', po_number: '', supplier_order_ref: '',
    date: '2026-12-08', doc_date: '2026-12-08', delivery_place: '', project_hint: '', purchase_type: 'site',
    lines: [{ description: 'ברזל 12', supplier_code: '', qty: 10, unit: 'טון', unit_price: 100, discount_pct: 0, line_total: 1000, handwritten: '', unclear: false, options: [] }],
    totals: { subtotal: 1000, doc_discount_pct: 0, doc_discount: 0, before_vat: 1000, vat: 180, total: 1180 }, warnings: [],
    ...o
  };
}
const newVat = () => { vatSeq += 1; return String(514000000 + vatSeq); };

/**
 * פריוריטי: ‎world.suppliers‎ — מה ש-‎findSuppliers‎ מחזיר עכשיו (משתנה כשהרכש "פותח" ספק). ‎world.calls‎ — כמה חיפושים.
 */
function setup(t, { found = { list: [], by: null }, vat = newVat(), name } = {}) {
  H.at(t);
  H.companies(t, 'test11');
  D.run('DELETE FROM supplier_requests');
  const world = { suppliers: found, calls: 0 };
  H.Fakes.priority(t, {
    findSuppliers: async () => { world.calls += 1; return world.suppliers; },
    supplierByCode: async () => null,
    findReceiptByBooknum: async () => null, openOrders: async () => [], getOrder: async () => null,
    supplierHistory: async () => [], recentLines: async () => []
  });
  H.claude(t, { extract: () => doc({ supplier_vat: vat, ...(name ? { supplier_name: name } : {}) }) });
  t.mock.method(Settings, 'defaults', () => ({ ...Settings.DEFAULTS, buyerName: 'רותי רכש', buyerEmail: 'ruti@example.com' }));
  t.mock.method(Mailer, 'isEnabled', () => true);
  const mails = [];
  t.mock.method(Mailer, 'send', async (m) => { mails.push(m); return {}; });
  return { world, mails, vat };
}
/** הסבב של קבלת הסחורה, עם ‎ask‎ מזויף (בשעות הפעילות — יוצא) */
async function sweep({ later = false } = {}) {
  const asked = [];
  const sent = [];
  await GR.sweep((userId, text) => { sent.push({ userId, text }); return true; },
    { force: true, ask: async (userId, text, buttons, q) => { if (later) return 'later'; asked.push({ userId, text, buttons, q }); return true; } });
  return { asked, sent };
}
const sure = (code = '601999', name = 'תעשיות פלדה לבניין בע"מ') => ({ list: [{ SUPNAME: code, SUPDES: name }], by: 'vat' });
const age = (id, ms) => D.run('UPDATE supplier_requests SET created_at = ?, checked_at = NULL WHERE id = ?', new Date(Date.now() - ms).toISOString(), id);

test('אין ספק בפריוריטי — "ספק חדש — לרכש" ← האישורים ← מייל לרכש עם החשבונית והאישורים; הקליטה יורדת מהשיחה', async (t) => {
  const { mails, vat } = setup(t);
  const u = H.worker();
  const { say } = H.chat(t, u);

  let r = await say('קבלת סחורה', { file: H.photo() });
  assert.match(r.text, /לא מצאתי בפריוריטי את הספק \*תעשיות פלדה לבניין\*/);
  assert.match(r.text, /כנראה אין ספק חתום/);
  H.assertButtons(r.buttons, [NEW_SUP, BTN.cancel]);

  r = await say(NEW_SUP);
  assert.match(r.text, /פתיחת ספק חדש: תעשיות פלדה לבניין\* \(ח\.פ\. \d+\)/);
  assert.match(r.text, /אישור ניהול חשבון/);
  assert.match(r.text, /אישור ניהול ספרים/);
  H.assertButtons(r.buttons, [SEND, BTN.cancel]);

  r = await say('', { file: H.photo('bank.jpg') });
  assert.match(r.text, /קיבלתי: \*אישור ניהול חשבון\*/);
  assert.match(r.text, /עוד חסר: \*אישור ניהול ספרים\*/);
  r = await say('', { file: H.photo('books.jpg') });
  assert.match(r.text, /קיבלתי: \*אישור ניהול ספרים\*/);
  assert.match(r.text, /יש את שניהם/);

  r = await say(SEND);
  assert.match(r.text, /נשלחה לרותי רכש \(רכש\) בקשה לפתוח את הספק \*תעשיות פלדה לבניין\*.*עם האישורים/);
  assert.match(r.text, /כשהספק ייפתח בפריוריטי אודיע לך כאן ובמייל/);
  assert.equal(mails.length, 1);
  const m = mails[0];
  assert.equal(m.to, 'ruti@example.com');
  assert.match(m.subject, /פתיחת ספק: תעשיות פלדה לבניין — .*\(test11\)/);
  assert.match(m.text, new RegExp(`ח\\.פ\\.: 0*${vat}`));
  assert.match(m.text, /✅ אישור ניהול חשבון — מצורף/);
  assert.match(m.text, /✅ אישור ניהול ספרים — מצורף/);
  assert.equal(m.attachments.length, 3, 'החשבונית ושני האישורים');
  assert.deepEqual(m.attachments.map((a) => a.fileName.replace(/\.\w+$/, '')), ['מסמך ראשי', 'אישור ניהול חשבון', 'אישור ניהול ספרים']);

  assert.equal(GR.active(u.id), false, 'הקליטה ירדה מהשיחה');
  const [row] = SupReq.pendingOf(u.id);
  assert.equal(row.company, 'test11');
  assert.deepEqual(row.docs, ['account', 'books']);
  assert.equal(row.state.step, 'supplier');
  assert.equal(row.state.files.length, 1);
  assert.ok(require('node:fs').existsSync(row.state.files[0].path), 'המסמך נשאר בדיסק להמשך');
});

test('בלי אישורים — הבקשה יוצאת בכל זאת, ומה שחסר מסומן במייל', async (t) => {
  const { mails } = setup(t);
  const u = H.worker();
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say('ספק חדש');
  const r = await say('אין לי');
  assert.match(r.text, /בלי אישור ניהול חשבון ואישור ניהול ספרים \(הרכש יבקש מהספק\)/);
  assert.match(mails[0].text, /❌ אישור ניהול חשבון — חסר, נא לבקש מהספק/);
  assert.match(mails[0].text, /❌ אישור ניהול ספרים — חסר/);
  assert.equal(mails[0].attachments.length, 1);
});

test('"זה ניהול ספרים" — מתקן את סוג הקובץ האחרון', async (t) => {
  const { mails } = setup(t);
  const u = H.worker();
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(NEW_SUP);
  await say('', { file: H.photo('x.jpg') });
  let r = await say('זה ניהול ספרים');
  assert.match(r.text, /הקובץ האחרון הוא \*אישור ניהול ספרים\*/);
  assert.match(r.text, /עוד חסר: \*אישור ניהול חשבון\*/);
  r = await say('👍');
  assert.match(mails[0].text, /✅ אישור ניהול ספרים — מצורף/);
  assert.match(mails[0].text, /❌ אישור ניהול חשבון/);
});

test('ספקים דומים (כמו בצילום) — שני הקרובים ככפתורים, והשלישי "ספק חדש — לרכש"', async (t) => {
  setup(t, { found: { by: 'name', weak: true, list: [
    { SUPNAME: '610162', SUPDES: 'ים תעשיות ואביזרים לבניין' }, { SUPNAME: '619006', SUPDES: 'נוימן תעשיות פלדה לבניה בע"מ' },
    { SUPNAME: '601259', SUPDES: 'אקרשטיין תעשיות בע"מ' }] } });
  const u = H.worker();
  const { say } = H.chat(t, u);
  let r = await say('קבלת סחורה', { file: H.photo() });
  assert.match(r.text, /אין ביניהם — \*ספק חדש — לרכש\* 🆕/);
  assert.equal(r.buttons.length, 3);
  assert.equal(r.buttons[2], NEW_SUP);
  r = await say(NEW_SUP);
  assert.match(r.text, /פתיחת ספק חדש/, 'לא נבחר הספק השלישי ברשימה');
});

test('בקשה לאותו ספק כבר נשלחה (עובד אחר) — מצטרפים, בלי מייל נוסף לרכש', async (t) => {
  const { mails } = setup(t, { vat: '514777777' });
  const a = H.worker();
  const b = H.worker();
  const A = H.chat(t, a);
  await A.say('קבלת סחורה', { file: H.photo() });
  await A.say(NEW_SUP);
  await A.say(SEND);
  assert.equal(mails.length, 1);

  const B = H.chat(t, b);
  let r = await B.say('קבלת סחורה', { file: H.photo('b.jpg') });
  assert.match(r.text, /כבר נשלחה לרכש בקשה לפתוח את הספק הזה/);
  r = await B.say(NEW_SUP);
  assert.match(r.text, /כבר נשלחה לרכש בקשה.*צירפתי אליה את הקבלה הזו/);
  assert.equal(mails.length, 1, 'בלי מייל שני');
  assert.equal(SupReq.pendingOf(b.id).length, 1, 'גם העובד השני יקבל הודעה');
});

test('הרכש פתח את הספק — הקליטה ממשיכה לבד: שאלת הכותרת עם הספק החדש, בוואטסאפ ובמייל', async (t) => {
  const { world, mails } = setup(t);
  const u = H.worker();
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(NEW_SUP);
  await say(SEND);

  // עוד לא נפתח
  let s = await sweep();
  assert.equal(s.asked.length, 0);
  assert.equal(world.calls, 2, 'חיפוש אחד (ועוד אחד בקליטה)');
  // בתוך השעה — לא בודקים שוב
  s = await sweep();
  assert.equal(world.calls, 2);

  world.suppliers = sure();
  D.run('UPDATE supplier_requests SET checked_at = NULL');
  s = await sweep();
  assert.equal(s.asked.length, 1);
  const q = s.asked[0];
  assert.equal(q.userId, u.id);
  assert.match(q.text, /הרכש פתח את הספק תעשיות פלדה לבניין בע"מ\* \(601999\) — ממשיכים בקבלת הסחורה של חשבונית 8801/);
  assert.match(q.text, /ספק: \*תעשיות פלדה לבניין בע"מ\* \(601999\) — נפתח ע"י הרכש לבקשתך/);
  assert.equal(q.buttons[0], BTN.yes);
  assert.equal(q.q.owner, 'goods_receipt');
  assert.ok(mails.some((m) => m.to === u.email && /נפתח ספק: תעשיות פלדה לבניין בע"מ/.test(m.subject)), 'מייל לעובד');
  assert.equal(SupReq.pendingOf(u.id).length, 0);
  assert.equal(D.get('SELECT status FROM supplier_requests').status, 'resumed');

  // העובד עונה — ממשיכים מהשלב הבא
  const r = await say(BTN.yes);
  assert.doesNotMatch(r.text, /פתיחת ספק|לא מצאתי/);
  assert.equal(GR.active(u.id), true);
  // בפעם הבאה — אותו שם במסמך נבחר לבד
  assert.equal((await sweep()).asked.length, 0, 'לא ממשיכים פעמיים');
});

test('הספק נפתח כשהעובד באמצע קבלת סחורה אחרת — הודעה, וממשיכים רק אחרי שסיים', async (t) => {
  const { world } = setup(t);
  const u = H.worker();
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(NEW_SUP);
  await say(SEND);
  await say('קבלת סחורה', { file: H.photo('other.jpg') });   // קליטה אחרת פתוחה

  world.suppliers = sure();
  let s = await sweep();
  assert.equal(s.asked.length, 0);
  assert.equal(s.sent.length, 1);
  assert.match(s.sent[0].text, /כשתסיימו את קבלת הסחורה הנוכחית — אמשיך את זו של חשבונית 8801/);
  s = await sweep();
  assert.equal(s.sent.length, 0, 'ההודעה — פעם אחת');

  await say(BTN.cancel);
  s = await sweep();
  assert.equal(s.asked.length, 1);
  assert.match(s.asked[0].text, /ממשיכים בקבלת הסחורה/);
});

test('מחוץ לשעות הפעילות — לא ממשיכים, ומנסים שוב בסבב הבא', async (t) => {
  const { world } = setup(t);
  const u = H.worker();
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(NEW_SUP);
  await say(SEND);
  world.suppliers = sure();
  await sweep({ later: true });
  assert.equal(GR.active(u.id), false);
  assert.equal(D.get('SELECT status FROM supplier_requests').status, 'opened');
  const s = await sweep();
  assert.equal(s.asked.length, 1);
});

test('נפתח ספק שרק דומה — "זה הוא?"; "ספק חדש — לרכש" ← חוזרים לחכות, בלי מייל נוסף', async (t) => {
  const { world, mails } = setup(t, { vat: '' });
  const u = H.worker();
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(NEW_SUP);
  await say(SEND);
  assert.equal(mails.length, 1);

  world.suppliers = { by: 'name', weak: true, list: [{ SUPNAME: '602000', SUPDES: 'פלדה לבניין מערב' }] };
  let s = await sweep();
  assert.equal(s.asked.length, 1);
  assert.match(s.asked[0].text, /נפתח ספק שדומה ל-\*תעשיות פלדה לבניין\*.*זה הוא\?/);
  assert.deepEqual(s.asked[0].buttons.at(-1), NEW_SUP);

  let r = await say(NEW_SUP);
  assert.match(r.text, /הבקשה לרכש לפתוח את \*תעשיות פלדה לבניין\* עדיין פתוחה/);
  assert.equal(mails.length, 1);
  const row = D.get('SELECT * FROM supplier_requests');
  assert.equal(row.status, 'pending');
  assert.deepEqual(JSON.parse(row.skip), ['602000'], 'לא יוצע שוב');

  // אותו ספק בסבב הבא — לא מוצע שוב
  D.run('UPDATE supplier_requests SET checked_at = NULL');
  s = await sweep();
  assert.equal(s.asked.length, 0);

  // הספק האמיתי נפתח (בלי ח.פ. — לפי שם, התאמה ברורה)
  world.suppliers = { by: 'name', list: [{ SUPNAME: '602001', SUPDES: 'תעשיות פלדה לבניין' }] };
  D.run('UPDATE supplier_requests SET checked_at = NULL');
  s = await sweep();
  assert.equal(s.asked.length, 1);
  assert.match(s.asked[0].text, /הרכש פתח את הספק תעשיות פלדה לבניין\* \(602001\)/);
  r = await say(BTN.yes);
  assert.equal(GR.active(u.id), true);
});

test('"זה הוא" — בחירה בספק שהוצע ממשיכה, והבקשה נסגרת', async (t) => {
  const { world } = setup(t, { vat: '' });
  const u = H.worker();
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(NEW_SUP);
  await say(SEND);
  world.suppliers = { by: 'name', weak: true, list: [{ SUPNAME: '602000', SUPDES: 'פלדה לבניין מערב' }] };
  const s = await sweep();
  const r = await say(s.asked[0].buttons[0]);
  assert.match(r.text, /ספק: \*פלדה לבניין מערב\* \(602000\)/);
  assert.equal(D.get('SELECT status FROM supplier_requests').status, 'resumed');
});

test('תזכורת לרכש אחרי יומיים (פעם אחת), ואחרי חודש — הבקשה פגה והעובד מקבל הודעה', async (t) => {
  const { mails } = setup(t);
  const u = H.worker();
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(NEW_SUP);
  await say(SEND);
  const row = D.get('SELECT * FROM supplier_requests');
  const file = JSON.parse(row.state).files[0].path;

  age(row.id, SupReq.REMIND_AFTER + 1000);
  await sweep();
  assert.equal(mails.length, 2);
  assert.match(mails[1].subject, /^⏳ תזכורת: פתיחת ספק/);
  await sweep();
  assert.equal(mails.length, 2, 'תזכורת אחת');

  age(row.id, SupReq.EXPIRE_AFTER + 1000);
  const s = await sweep();
  assert.match(s.sent.at(-1).text, /לא נפתח בפריוריטי חודש/);
  assert.equal(D.get('SELECT status FROM supplier_requests').status, 'expired');
  assert.equal(require('node:fs').existsSync(file), false, 'הקבצים נמחקו');
});

test('ביטול באמצע איסוף האישורים — לא נשלח כלום, והקבצים נמחקים', async (t) => {
  const { mails } = setup(t);
  const u = H.worker();
  const { say } = H.chat(t, u);
  await say('קבלת סחורה', { file: H.photo() });
  await say(NEW_SUP);
  await say('', { file: H.photo('bank.jpg') });
  const path = GR._load(u.id).supDocs[0].path;
  await say(BTN.cancel);
  assert.equal(mails.length, 0);
  assert.equal(D.get('SELECT COUNT(*) AS n FROM supplier_requests').n, 0);
  assert.equal(require('node:fs').existsSync(path), false);
});
