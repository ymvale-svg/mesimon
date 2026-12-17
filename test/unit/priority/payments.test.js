'use strict';
/**
 * 💰 רשימת התשלומים ל-15 (‎server/priority/payments.js‎; "אפיון — רשימת תשלומים ל-15.md"):
 * חישוב ה-15, שלושת המסמכים במבנה אחד (קבלה שחויבה בחלקה — רק היתרה), מי רואה מה, סינון וסכומים,
 * ומעקב אחרי חוב שיצא מהרשימה (מוכן לשלב 2 — "שולם").
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Payments = require('../../../server/priority/payments');
const Access = require('../../../server/priority/priority-access');
const Docs = require('../../../server/priority/priority-docs');

boot();
const TODAY = '2026-11-24';          // ה-15 הקרוב: 15.12.26
const actor = (u) => ({ type: 'user', id: u.id, role: u.role, name: u.full_name });
const reset = () => { Payments._reset(); D.run('DELETE FROM payment_items'); };
/** השעון ביום של הבדיקה — "נקלט" (‎first_seen‎) נקבע מהשעון האמיתי, ומסמך ישן שנקלט "היום" היה עובר ל-15 הבא */
const clock = (t, day = TODAY) => t.mock.timers.enable({ apis: ['Date'], now: new Date(`${day}T08:00:00Z`) });

// ---------------------------------------------------------------- מסמכים מזויפים
const gr = (docno, o = {}) => ({
  DOCNO: docno, CURDATE: '2026-10-06T00:00:00Z', SUPNAME: '601709', CDES: 'אפקון', BOOKNUM: '77', PROJDOCNO: 'PR1', PROJDES: 'יוקנעם',
  QPRICE: 1000, PERCENT: 0, DISPRICE: 1000, VAT: 180, TOTPRICE: 1180, CODE: 'ש"ח', MED_MXPAYCODE: '04', USERLOGIN: 'RavivK', OWNERLOGIN: 'RavivK',
  TRANSORDER_P_SUBFORM: [{ KLINE: 1, QPRICE: 1000, IVNUM: null }], ...o
});
const pc = (docno, o = {}) => ({ DOCNO: docno, CURDATE: '2026-10-31T00:00:00Z', SUPNAME: '619027', CDES: 'קום אדריכלים', ORDNAME: 'CO1',
  BOOKNUM: '5', PROJDOCNO: 'PR2', PROJDES: 'ביאליק', TOTPRICE: 6619.8, CODE: 'ש"ח', MED_PAYCODE: '05', USERLOGIN: 'GiladK', OWNERLOGIN: 'RavivK', ...o });
const deal = (ivnum, o = {}) => ({ IVNUM: ivnum, IVDATE: '2026-08-20T00:00:00Z', SUPNAME: '617066', SUPDES: 'עו"ד פולק', BOOKNUM: '1012',
  PROJDOCNO: 'PR2', PROJDES: 'ביאליק', TOTPRICE: 1888, CODE: 'ש"ח', PAYDATE: '2026-10-15T00:00:00Z', OWNERLOGIN: 'RavivK', ...o });

/** פריוריטי מזויף: ‎data[company] = { receipt: [...], partial: [...], deal: [...] }‎; ‎fail‎ — חברות שהקריאה מהן נכשלת */
function fake(t, data, { fail = [], status = {} } = {}) {
  const of = (k) => async (c) => { if (fail.includes(c)) throw new Error('אין חיבור'); return data[c]?.[k] ?? []; };
  return Fakes.priority(t, {
    payReceipts: of('receipt'), payPartials: of('partial'), payDeals: of('deal'),
    payDocStatus: async (c, type, docno) => status[`${c}:${type}:${docno}`] ?? null,
    priorityUsers: async () => [{ USERLOGIN: 'RavivK', SNAME: 'רביב ק' }, { USERLOGIN: 'GiladK', SNAME: 'גלעד ק' }]
  });
}

// ---------------------------------------------------------------- חישוב ה-15
test('מועד התשלום: ה-15 הראשון אחרי סוף החודש + ימי התנאי (הטבלה מהאפיון, מסמך מאוקטובר)', () => {
  const P = require('../../../server/integrations/priority');
  const day = (code) => Payments.payDay(P.dueDate(code, '2026-10-06'));
  assert.equal(day('01'), '2026-11-15', 'שוטף: 31.10 ← 15.11');
  assert.equal(day('03'), '2026-12-15', 'שוטף + 30: 30.11 ← 15.12');
  assert.equal(day('04'), '2026-12-15', 'שוטף + 45: 15.12 בדיוק');
  assert.equal(day('05'), '2027-01-15', 'שוטף + 60: 30.12 ← 15.01, מעבר שנה');
  assert.equal(Payments.payDay(P.dueDate('02', '2026-02-10')), '2026-03-15', 'פברואר: 28.02 + 15 = 15.03');
  assert.equal(Payments.payDay('2026-12-16'), '2027-01-15');
  assert.equal(Payments.payDay(''), '');
});

test('המועד הקרוב והחלוקה: באיחור · כל חודש לחוד · חסר תנאי', () => {
  assert.equal(Payments.nextRun('2026-11-24'), '2026-12-15');
  assert.equal(Payments.nextRun('2026-12-15'), '2026-12-15', 'ב-15 עצמו — היום');
  const run = '2026-12-15';
  assert.equal(Payments.bucketOf('2026-11-15', run), 'late');
  assert.equal(Payments.bucketOf('2026-12-15', run), '2026-12-15');
  assert.equal(Payments.bucketOf('2027-06-15', run), '2027-06-15', 'כל חודש — בלי גבול');
  assert.equal(Payments.bucketOf('', run), 'none');
});

// ---------------------------------------------------------------- המבנה האחיד
test('קבלת סחורה: בלי חשבונית — כל הסכום; חלק בחשבונית — רק השורות הפתוחות (אחרי הנחה, עם מע״מ); הכל בחשבונית — לא נכנסת', () => {
  const full = Payments.fromReceipt(gr('GR1'), 'a160226');
  assert.equal(full.ref, 'a160226:receipt:GR1');
  assert.equal(full.amount, 1180);
  assert.equal(full.payDay, '2026-12-15', 'שוטף + 45 מ-06.10');
  assert.equal(full.partialInvoiced, false);

  // GR26000218 מהאפיון: ביקור טכנאי 500 בלי חשבונית; מטענים ומשלוח ב-GI26000322
  const part = Payments.fromReceipt(gr('GR26000218', {
    QPRICE: 10350, DISPRICE: 10350, VAT: 1863, TOTPRICE: 12213,
    TRANSORDER_P_SUBFORM: [{ KLINE: 1, QPRICE: 500, IVNUM: null }, { KLINE: 2, QPRICE: 9500, IVNUM: 'GI26000322' }, { KLINE: 3, QPRICE: 350, IVNUM: 'GI26000322' }]
  }), 'a160226');
  assert.equal(part.amount, 590, '500 + 18% מע״מ');
  assert.equal(part.total, 12213);
  assert.deepEqual(part.invoices, ['GI26000322']);
  assert.equal(part.partialInvoiced, true);

  const disc = Payments.fromReceipt(gr('GR2', { PERCENT: 10, DISPRICE: 900, VAT: 162,
    TRANSORDER_P_SUBFORM: [{ QPRICE: 400, IVNUM: null }, { QPRICE: 600, IVNUM: 'GI1' }] }), 'a160226');
  assert.equal(disc.amount, 424.8, '400 − 10% = 360, + 18%');

  assert.equal(Payments.fromReceipt(gr('GR3', { TRANSORDER_P_SUBFORM: [{ QPRICE: 1000, IVNUM: 'GI2' }] }), 'a160226'), null);
});

test('חשבון חלקי — מתאריך החשבון ולפי התנאי; חשבון עסקה — לפי PAYDATE של פריוריטי; בלי תנאי — בלי מועד', () => {
  const p = Payments.fromPartial(pc('PC1'), 'a160226');
  assert.equal(p.payDay, '2027-01-15', 'שוטף + 60 מ-31.10');
  assert.equal(p.contract, 'CO1');
  assert.deepEqual(p.people, ['GiladK', 'RavivK']);
  const d = Payments.fromDeal(deal('T13'), 'a160226');
  assert.equal(d.payDay, '2026-10-15');
  assert.equal(d.supplier.name, 'עו"ד פולק');
  assert.equal(Payments.fromPartial(pc('PC2', { MED_PAYCODE: null }), 'a160226').payDay, '');
});

// ---------------------------------------------------------------- מי רואה מה
test('סימון "תשלומים" במטריצה לא נותן כלום (01.12.26) — רק הנהלה וכספים רואים הכל; עובד אחר — רק מה שיזם (בפריוריטי או דרך הבוט)', async (t) => {
  reset();
  fake(t, {
    a160226: { receipt: [gr('GR10'), gr('GR11', { USERLOGIN: 'API VPLANS', OWNERLOGIN: 'API VPLANS' })], partial: [pc('PC10')], deal: [deal('T10')] },
    elad1: { receipt: [gr('GR20', { USERLOGIN: 'Other', OWNERLOGIN: 'Other' }), gr('GR21', { USERLOGIN: 'API VPLANS', OWNERLOGIN: 'API VPLANS' })] }
  });
  const admin = user({ role: 'admin' });
  const acct = user({ role: 'employee' });
  Access.save([{ id: acct.id, docs: ['payments'], companies: ['elad1'] }]);
  const raviv = user({ role: 'employee' });
  D.setSetting('priority_user_map', { RavivK: raviv.id });
  const botUser = user({ role: 'employee' });
  Docs.upload(botUser, { doc: 'receipt', filename: 'x.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4\n').toString('base64') });
  D.run("UPDATE priority_docs SET docno = 'GR11', company = 'a160226' WHERE user_id = ?", botUser.id);

  const all = await Payments.report(actor(admin), { today: TODAY });
  assert.equal(all.scope, 'all');
  assert.deepEqual(all.items.map((i) => i.docno).sort(), ['GR10', 'GR11', 'GR20', 'GR21', 'PC10', 'T10']);
  assert.equal(all.items.find((i) => i.docno === 'GR21').initiatorName, 'הבוט', 'נקלט בבוט לפני שהשרשרת רשמה מי');
  assert.equal(all.items.find((i) => i.docno === 'GR11').initiatorName, botUser.full_name, 'נפתח בבוט — שם העובד, לא משתמש ה-API');
  assert.equal(all.items.find((i) => i.docno === 'GR10').initiatorName, 'רביב ק');
  assert.equal(all.items.find((i) => i.docno === 'GR20').initiatorName, 'Other', 'לא מוכר — שם המשתמש בפריוריטי');

  const a = await Payments.report(actor(acct), { today: TODAY });
  assert.equal(a.scope, 'mine', 'סומן במטריצה — כמו כל עובד');
  assert.deepEqual(a.items, []);
  assert.equal(Access.can(actor(acct), 'payments'), false);
  assert.deepEqual(Access.paymentCompanies(actor(acct), ['a160226', 'elad1']), []);
  Access.save([]);

  const r = await Payments.report(actor(raviv), { today: TODAY });
  assert.equal(r.scope, 'mine');
  assert.deepEqual(r.items.map((i) => i.docno).sort(), ['GR10', 'PC10', 'T10'], 'יוזם או בעלים בפריוריטי');
  const b = await Payments.report(actor(botUser), { today: TODAY });
  assert.deepEqual(b.items.map((i) => i.docno), ['GR11'], 'מה שקלט בבוט');
  assert.deepEqual(b.errors, [], 'פרטים טכניים — רק למורשה');
  D.setSetting('priority_user_map', {});
});

test('סינון, מועדים וסכומים: לכל מועד מספר ושקלים; מטבע זר — בנפרד; לפי ספק', async (t) => {
  reset();
  clock(t);
  fake(t, { a160226: {
    receipt: [gr('GR30'), gr('GR31', { CURDATE: '2026-09-01T00:00:00Z' }), gr('GR32', { CODE: '$', TOTPRICE: 100 }), gr('GR33', { MED_MXPAYCODE: '06', CURDATE: '2026-11-20T00:00:00Z' })],
    partial: [pc('PC30'), pc('PC31', { MED_PAYCODE: null })]
  } });
  const admin = user({ role: 'admin' });
  const r = await Payments.report(actor(admin), { today: TODAY });
  assert.deepEqual(r.runs, ['2026-12-15', '2027-01-15', '2027-02-15', '2027-03-15'], 'שלושת הקרובים, ועוד כל חודש שיש בו תשלום');
  const far = await Payments.report(actor(admin), { today: '2026-09-20' });
  assert.ok(far.runs.includes('2027-01-15'), 'חודש רחוק שיש בו תשלום — מופיע');
  assert.equal(r.byBucket['2026-12-15'].count, 2, 'GR30 ו-GR32');
  assert.equal(r.byBucket['2026-12-15'].ils, 1180);
  assert.deepEqual(r.byBucket['2026-12-15'].other, { $: 100 });
  assert.equal(r.byBucket.late.count, 1, 'GR31 — 15.11 עבר');
  assert.equal(r.byBucket['2027-01-15'].count, 1);
  assert.equal(r.byBucket.none.count, 1, 'חסר תנאי תשלום');
  assert.equal(r.items.length, 6, 'בלי מועד — הכל');
  assert.equal(r.byBucket['2027-03-15'].count, 1, 'שוטף + 90 מ-20.11 — 15.03');

  const r0 = await Payments.report(actor(admin), { today: TODAY, bucket: 'next' });
  assert.equal(r0.bucket, '2026-12-15', 'next — ה-15 הקרוב');
  assert.deepEqual(r0.items.map((i) => i.docno).sort(), ['GR30', 'GR32']);
  assert.equal(r0.totals.suppliers[0].supplier, 'אפקון');
  const onlyPc = await Payments.report(actor(admin), { today: TODAY, type: 'partial' });
  assert.equal(onlyPc.byBucket['2026-12-15'].count, 0, 'הספירה לכל מועד — לפי שאר הסינונים');
  assert.equal(onlyPc.items.length, 2);
  assert.equal((await Payments.report(actor(admin), { today: TODAY, supplier: 'קום' })).items.length, 2);
  assert.equal((await Payments.report(actor(admin), { today: TODAY, project: 'PR1' })).items.length, 4);
  assert.equal(r.items[0].docno, 'GR31', 'מסודר לפי מועד');
});

test('"טרם שולם" (‎bucket = unpaid‎, עודכן 06.12.26): רק מה שהמועד שלו עבר ולא נמצא לו תשלום; עתידי, חסר תנאי ושולם (גם לפי סכום) — לא', async (t) => {
  reset();
  clock(t);
  fake(t, { a160226: { receipt: [gr('GR40'), gr('GR41', { CURDATE: '2026-09-01T00:00:00Z' }), gr('GR42', { CURDATE: '2026-09-01T00:00:00Z' }), gr('GR43', { MED_MXPAYCODE: null })] } });
  const admin = user({ role: 'admin' });
  await Payments.report(actor(admin), { today: TODAY });
  D.run("UPDATE payment_items SET paid_at = '2026-11-15', payment_ref = 'BT9', paid_how = 'guess' WHERE docno = 'GR42'");
  const r = await Payments.report(actor(admin), { today: TODAY, bucket: 'unpaid' });
  assert.equal(r.bucket, 'unpaid');
  assert.deepEqual(r.items.map((i) => i.docno), ['GR41'], 'רק באיחור; עתידי (GR40), חסר תנאי (GR43) וששולם (GR42) — לא');
  assert.equal(r.byBucket.unpaid.count, 1);
  assert.equal(r.byBucket.unpaid.ils, 1180);
});

// ---------------------------------------------------------------- מעקב — מוכן לשלב 2
test('חוב שיצא מהרשימה: נשמר, והשלב מתעדכן לפי פריוריטי (חשבונית / בוטל / שולם); חזר — פתוח שוב', async (t) => {
  reset();
  clock(t);
  const admin = user({ role: 'admin' });
  const data = { a160226: { receipt: [gr('GR40'), gr('GR41')], partial: [pc('PC40'), pc('PC41')], deal: [deal('T40')] } };
  fake(t, data);
  await Payments.report(actor(admin), { today: TODAY });
  const stage = (ref) => D.get('SELECT stage FROM payment_items WHERE ref = ?', ref)?.stage;
  assert.equal(stage('a160226:receipt:GR40'), 'open');
  assert.equal(D.get("SELECT first_pay_day FROM payment_items WHERE ref = 'a160226:receipt:GR40'").first_pay_day, '2026-12-15');

  t.mock.restoreAll();
  fake(t, { a160226: { receipt: [gr('GR41')], partial: [], deal: [] } }, { status: {
    'a160226:receipt:GR40': { status: 'סופית', invoiced: true },
    'a160226:partial:PC40': { status: 'שולם', invoiced: false },
    'a160226:partial:PC41': { status: 'מבוטלת', invoiced: false }
  } });
  await Payments.reload();
  await Payments.report(actor(admin), { today: TODAY });
  assert.equal(stage('a160226:receipt:GR40'), 'invoiced');
  assert.equal(stage('a160226:partial:PC40'), 'gone', 'חשבון חלקי "שולם" בפריוריטי — לא הוכחה (10.12.26); רק תשלום או חשבונית סוגרים');
  assert.equal(stage('a160226:partial:PC41'), 'cancelled');
  assert.equal(stage('a160226:deal:T40'), 'gone', 'לא ידוע עדיין לאן — נשאר לבדיקה');

  t.mock.restoreAll();
  fake(t, { a160226: { receipt: [gr('GR40'), gr('GR41')] } });
  await Payments.reload();
  await Payments.report(actor(admin), { today: TODAY });
  assert.equal(stage('a160226:receipt:GR40'), 'open', 'חזר לרשימה');
});

test('חברה שהקריאה ממנה נכשלה: המסמכים שלה לא "יוצאים", והתקלה מדווחת רק למורשה', async (t) => {
  reset();
  const admin = user({ role: 'admin' });
  fake(t, { elad1: { receipt: [gr('GR50')] } });
  await Payments.report(actor(admin), { today: TODAY });
  t.mock.restoreAll();
  fake(t, {}, { fail: ['elad1'] });
  await Payments.reload();
  const r = await Payments.report(actor(admin), { today: TODAY });
  assert.ok(r.errors.some((e) => e.company === 'elad1'));
  assert.equal(D.get("SELECT stage FROM payment_items WHERE ref = 'elad1:receipt:GR50'").stage, 'open');
});

test('נתונים נשמרים בזיכרון; רענון קורא מחדש', async (t) => {
  reset();
  let calls = 0;
  Fakes.priority(t, { payReceipts: async () => { calls += 1; return []; }, payPartials: async () => [], payDeals: async () => [], priorityUsers: async () => [] });
  const admin = user({ role: 'admin' });
  await Payments.report(actor(admin), { today: TODAY });
  const first = calls;
  await Payments.report(actor(admin), { today: TODAY });
  assert.equal(calls, first, 'מהזיכרון');
  await Payments.report(actor(admin), { today: TODAY, refresh: true });
  assert.equal(calls, first, 'רענון — לא יותר מפעם ב-30 שניות');
});

test('ייצוא לאקסל — גיליון "הכל" וגיליון לכל חברה, עם סה"כ', async (t) => {
  reset();
  fake(t, { a160226: { receipt: [gr('GR60')] }, elad1: { receipt: [gr('GR61', { TOTPRICE: 500 })] } });
  const r = await Payments.report(actor(user({ role: 'admin' })), { today: TODAY });
  assert.deepEqual(r.totals.companies.map((c) => [c.company, c.ils]), [['a160226', 1180], ['elad1', 500]]);
  const buf = Payments.toXlsx(r);
  assert.equal(buf.subarray(0, 2).toString(), 'PK');
  const text = buf.toString('utf8');
  assert.match(text, /GR60/);
  assert.equal((text.match(/worksheets\/sheet\d\.xml/g) ?? []).length > 0, true);
  assert.match(text, /sheet3\.xml/, 'הכל + שתי חברות');
  assert.match(text, /<f>SUM\(I2:I3\)<\/f><v>1680<\/v>/, 'סה"כ בגיליון הכל — נוסחה, עם הערך');
  assert.match(text, /לפי חברה/);
});

test('📊 אקסל "שמתנהג כמו אקסל" (07.12.26): סכומים כמספרים, סה"כ בנוסחאות, בלי תנאי תשלום / מטבע / תשלום', async (t) => {
  reset();
  fake(t, { a160226: { receipt: [gr('GR90'), gr('GR91', { TOTPRICE: 500 })] }, elad1: { receipt: [gr('GR92', { TOTPRICE: 200 })] } });
  const r = await Payments.report(actor(user({ role: 'admin' })), { today: TODAY });
  const S = require('../../../server/core/spreadsheet');
  const sheet1 = S.readZip(Payments.toXlsx(r), (n) => n === 'xl/worksheets/sheet1.xml').get('xl/worksheets/sheet1.xml').toString('utf8');
  const head = S.parseXlsx(Payments.toXlsx(r))[0];
  for (const gone of ['תנאי תשלום', 'מטבע', 'תשלום']) assert.ok(!head.includes(gone), gone);
  for (const kept of ['מספר', 'פרויקט', 'יוזם', 'הערה', 'כולל מע"מ']) assert.ok(head.includes(kept), kept);
  const col = String.fromCharCode(65 + head.indexOf('כולל מע"מ'));
  assert.match(sheet1, new RegExp(`<c r="${col}2" s="2"><v>\\d+(\\.\\d+)?</v></c>`), 'מספר אמיתי, לא טקסט');
  assert.match(sheet1, new RegExp(`<f>SUM\\(${col}2:${col}4\\)</f><v>1880</v>`), 'סה"כ — ‎SUM‎ על השורות');
  assert.match(sheet1, /<f>COUNTA\(D2:D4\)&amp;&quot; מסמכים&quot;<\/f>/);
  assert.match(sheet1, new RegExp(`<f>SUMIF\\(C2:C4,&quot;[^&]+&quot;,${col}2:${col}4\\)</f>`), 'סה"כ לכל חברה — ‎SUMIF‎');
});

test('💵 אקסל (06.12.26): לפני מע"מ, כולל מע"מ, ניכוי במקור, נטו לתשלום, בנק / סניף / חשבון מכרטיס הספק, ופרטים', async (t) => {
  reset();
  const Cards = require('../../../server/priority/supplier-cards');
  D.setSetting(Cards.KEY, { 'a160226:601709': { wtax: 5, wtaxUntil: '', banks: [{ bank: '12', bankName: 'הפועלים', branch: '736', account: '595558', main: true }], at: D.nowIso() } });
  t.after(() => D.setSetting(Cards.KEY, {}));
  fake(t, { a160226: { receipt: [gr('GR80'), gr('GR81', { TRANSORDER_P_SUBFORM: [{ KLINE: 1, QPRICE: 600, IVNUM: null }, { KLINE: 2, QPRICE: 400, IVNUM: 'GI1' }] })], deal: [deal('TI82', { SUPNAME: '9', DISPRICE: 1600 })] } });
  const r = await Payments.report(actor(user({ role: 'admin' })), { today: TODAY, bucket: '' });
  const byDoc = Object.fromEntries(r.items.map((i) => [i.docno, i]));
  assert.equal(byDoc.GR80.beforeVat, 1000);
  assert.equal(byDoc.GR81.beforeVat, 600, 'קבלה שחויבה בחלקה — רק מה שעוד פתוח');
  assert.equal(byDoc.TI82.beforeVat, 1600);
  const m = Payments.moneyOf(byDoc.GR80, { today: TODAY });
  assert.deepEqual([m.beforeVat, m.total, m.wtax, m.net, m.wtaxFrom], [1000, 1180, 50, 1130, 'card'], 'ניכוי 5% מהסכום לפני מע"מ');
  assert.deepEqual(m.bank, { bank: '12', bankName: 'הפועלים', branch: '736', account: '595558', main: true });
  const noCard = Payments.moneyOf(byDoc.TI82, { today: TODAY });
  assert.deepEqual([noCard.wtax, noCard.net, noCard.bank, noCard.card], [null, null, null, false]);
  const fromDraft = Payments.moneyOf(byDoc.GR80, { today: TODAY, made: { wtax: 59, net: 1121 }, alone: true });
  assert.deepEqual([fromDraft.wtax, fromDraft.net, fromDraft.wtaxFrom], [59, 1121, 'draft']);
  const old = Payments.moneyOf({ ...byDoc.GR80, beforeVat: undefined }, { today: TODAY });
  assert.deepEqual([old.beforeVat, old.vatGuess], [1000, true], 'מסמך שנשמר לפני השדה — חלקי 1.18');
  const text = Payments.toXlsx(r, { banks: true }).toString('utf8');
  for (const s of ['ניכוי במקור', 'נטו לתשלום', 'סניף', '595558', '<v>1130</v>', 'העברה לאפקון', 'כרטיס הספק עוד לא נקרא']) assert.ok(text.includes(s), s);
  // 🔒 אבטחה (08.12.26): מי שלא בכספים (עובד, מנהל מחלקה או פרויקט — רואה רק את השורות שלו) — האקסל בלי פרטי הבנק של הספק
  const safe = Payments.toXlsx(r).toString('utf8');
  assert.ok(!safe.includes('595558'), 'בלי ‎banks‎ — אין מספר חשבון');
  assert.ok(!safe.includes('736'), 'בלי ‎banks‎ — אין סניף');
  assert.ok(safe.includes('<v>1130</v>') && safe.includes('סניף'), 'שאר העמודות — כרגיל');
});

test('"תשלומים" הוא דוח — אי אפשר להעלות אליו מסמך', () => {
  const u = user({ role: 'admin' });
  assert.throws(() => Docs.upload(u, { doc: 'payments', filename: 'x.pdf', mime: 'application/pdf', data: 'JVBERg==' }), /סוג מסמך לא מוכר/);
});

test('מחלקת כספים / הנהלת חשבונות (וגם תת-מחלקה): כל התשלומים בכל החברות — גם כשבמטריצה סומנו חברות אחרות', async (t) => {
  reset();
  fake(t, { a160226: { receipt: [gr('GR70', { USERLOGIN: 'X', OWNERLOGIN: 'X' })] }, elad1: { receipt: [gr('GR71', { USERLOGIN: 'X', OWNERLOGIN: 'X' })] } });
  const now = new Date().toISOString();
  const dept = (name, parent = null) => {
    D.run('INSERT OR IGNORE INTO departments (name, created_at) VALUES (?, ?)', name, now);
    const id = D.get('SELECT id FROM departments WHERE name = ?', name).id;
    if (parent) D.run('UPDATE departments SET parent_id = ? WHERE id = ?', parent, id);
    return id;
  };
  const fin = dept('כספים');
  const acct = dept('הנהלת חשבונות', fin);
  const eng = dept('הנדסה וביצוע');
  const a = user({ role: 'employee', department_id: fin });
  const b = user({ role: 'employee', department_id: acct });
  const c = user({ role: 'employee', department: 'הנה"ח' });
  const e = user({ role: 'employee', department_id: eng });
  Access.save([{ id: b.id, docs: ['receipt'], companies: ['elad1'] }]);

  for (const u of [a, b, c]) {
    assert.equal(Access.isFinance(u), true, u.full_name);
    const r = await Payments.report(actor(u), { today: TODAY });
    assert.equal(r.scope, 'all');
    assert.deepEqual(r.items.map((i) => i.docno).sort(), ['GR70', 'GR71'], 'כל החברות');
  }
  assert.equal(Access.matrix().users.find((x) => x.id === b.id).finance, true, 'במטריצה — מסומן ונעול');
  assert.equal(Access.isFinance(e), false);
  const r = await Payments.report(actor(e), { today: TODAY });
  assert.equal(r.scope, 'mine');
  assert.deepEqual(r.items, [], 'עובד הנדסה — רק מה שיזם');
});

test('מי שהעביר לתשלום — רואה את שלו בלי הרשאה, וגם קישור בתפריט (hasMine), עד שזה יוצא מהרשימה', async (t) => {
  reset();
  const yossi = user({ role: 'employee' });
  const botUser = user({ role: 'employee' });
  const other = user({ role: 'employee' });
  D.setSetting('priority_user_map', { YossiP: yossi.id });
  Docs.upload(botUser, { doc: 'receipt', filename: 'x.pdf', mime: 'application/pdf', data: Buffer.from('%PDF-1.4\n').toString('base64') });
  D.run("UPDATE priority_docs SET docno = 'GR81', company = 'a160226' WHERE user_id = ?", botUser.id);
  fake(t, { a160226: {
    receipt: [gr('GR80', { USERLOGIN: 'YossiP', OWNERLOGIN: 'YossiP' }), gr('GR81', { USERLOGIN: 'API VPLANS', OWNERLOGIN: 'API VPLANS' })],
    partial: [pc('PC80', { USERLOGIN: 'Someone', OWNERLOGIN: 'yossip' })]
  } });
  const admin = user({ role: 'admin' });
  const all = await Payments.report(actor(admin), { today: TODAY });
  assert.deepEqual(all.items.find((i) => i.docno === 'GR80').owners, [yossi.id]);
  assert.deepEqual(all.items.find((i) => i.docno === 'GR81').owners, [botUser.id], 'נקלט בבוט');

  const y = await Payments.report(actor(yossi), { today: TODAY });
  assert.equal(y.scope, 'mine');
  assert.deepEqual(y.items.map((i) => i.docno).sort(), ['GR80', 'PC80'], 'יוזם או בעלים — בלי הרשאה');
  assert.equal(Payments.hasMine(yossi.id), true);
  assert.equal(Payments.hasMine(botUser.id), true);
  assert.equal(Payments.hasMine(other.id), false);
  Payments._reset();
  assert.equal(Payments.hasMine(yossi.id), true, 'גם בלי זיכרון — מהמסד');
  D.run("UPDATE payment_items SET stage = 'invoiced' WHERE docno IN ('GR80', 'PC80')");
  assert.equal(Payments.hasMine(yossi.id), false, 'מה שכבר לא מחכה — לא מקפיץ קישור');
  D.setSetting('priority_user_map', {});
});

test('מי רואה מה: עובד — שלו; מנהל מחלקה — שלו ושל העובדים במחלקות שלו (גם תת-מחלקה); הנהלה — הכל', async (t) => {
  reset();
  const now = new Date().toISOString();
  const dept = (name, parent = null) => {
    D.run('INSERT OR IGNORE INTO departments (name, created_at) VALUES (?, ?)', name, now);
    const id = D.get('SELECT id FROM departments WHERE name = ?', name).id;
    if (parent) D.run('UPDATE departments SET parent_id = ? WHERE id = ?', parent, id);
    return id;
  };
  const eng = dept('ביצוע-בדיקה');
  const site = dept('אתר-בדיקה', eng);
  const other = dept('שיווק-בדיקה');
  const boss = user({ role: 'manager', department_id: eng });
  D.run('UPDATE departments SET manager_user_id = ? WHERE id = ?', boss.id, eng);
  const w1 = user({ role: 'employee', department_id: eng });
  const w2 = user({ role: 'employee', department_id: site });
  const out = user({ role: 'employee', department_id: other });
  const exec = user({ role: 'executive', department_id: other });
  D.setSetting('priority_user_map', { Boss: boss.id, W1: w1.id, W2: w2.id, Out: out.id });
  const g = (no, who) => gr(no, { USERLOGIN: who, OWNERLOGIN: who });
  fake(t, { a160226: { receipt: [g('GR90', 'Boss'), g('GR91', 'W1'), g('GR92', 'W2'), g('GR93', 'Out'), g('GR94', 'Nobody')] } });

  const docs = async (u, f = {}) => { const r = await Payments.report(actor(u), { today: TODAY, ...f }); return [r.scope, r.items.map((i) => i.docno).sort()]; };
  assert.deepEqual(await docs(w1), ['mine', ['GR91']]);
  assert.deepEqual(await docs(out), ['mine', ['GR93']]);
  assert.deepEqual(await docs(boss), ['team', ['GR90', 'GR91', 'GR92']], 'מנהל — גם תת-המחלקה');
  assert.deepEqual(await docs(boss, { mine: true }), ['team', ['GR90']], 'רק מה שיזמתי');
  assert.deepEqual(await docs(exec), ['all', ['GR90', 'GR91', 'GR92', 'GR93', 'GR94']], 'הנהלה — הכל');
  assert.equal(Access.of(exec).docs.includes('payments'), true);
  const fin = user({ role: 'employee', department_id: dept('כספים-בדיקה') });
  assert.deepEqual(await docs(fin), ['all', ['GR90', 'GR91', 'GR92', 'GR93', 'GR94']], 'מחלקת כספים — הכל');

  // גם הסטטוס ("שולם") — לפי אותה חלוקה
  D.run("UPDATE payment_items SET stage = 'paid', paid_at = ?, payment_ref = 'BT1' WHERE docno IN ('GR92', 'GR93')", TODAY);
  assert.deepEqual(await docs(w2, { view: 'paid' }), ['mine', ['GR92']]);
  assert.deepEqual(await docs(w1, { view: 'paid' }), ['mine', []], 'עובד — לא רואה ששולם לעובד אחר');
  assert.deepEqual(await docs(boss, { view: 'paid' }), ['team', ['GR92']], 'מנהל — רק המחלקה שלו');
  assert.deepEqual(await docs(fin, { view: 'paid' }), ['all', ['GR92', 'GR93']]);
  D.run("UPDATE payment_items SET stage = 'open', paid_at = '', payment_ref = '' WHERE docno IN ('GR92', 'GR93')");
  Payments._reset();

  assert.equal(Payments.hasMine(boss.id), true);
  D.run("UPDATE payment_items SET stage = 'invoiced' WHERE docno = 'GR90'");
  Payments._reset();
  assert.equal(Payments.hasMine(boss.id), true, 'מהמסד — עדיין יש של העובדים');
  D.run("UPDATE payment_items SET stage = 'invoiced' WHERE docno IN ('GR91', 'GR92')");
  assert.equal(Payments.hasMine(boss.id), false);
  D.setSetting('priority_user_map', {});
});

test('מנהל רואה לפי מסך המחלקות בלבד — לא לפי המחלקה בתיק העובד (06.12.26: מנהל אתר חיפה ראה את כל החברה)', async (t) => {
  reset();
  const now = new Date().toISOString();
  const dept = (name, parent = null) => {
    D.run('INSERT OR IGNORE INTO departments (name, created_at) VALUES (?, ?)', name, now);
    const id = D.get('SELECT id FROM departments WHERE name = ?', name).id;
    if (parent) D.run('UPDATE departments SET parent_id = ? WHERE id = ?', parent, id);
    return id;
  };
  // ביצוע (גולן) ← אתר חיפה (טנגיז) ← 207 (מתן);  ביצוע ← רכסים
  const exec = dept('ביצוע-עץ');
  const haifa = dept('אתר חיפה-עץ', exec);
  const p207 = dept('207-עץ', haifa);
  const rechasim = dept('רכסים-עץ', exec);
  const golan = user({ role: 'manager', department_id: exec });
  const tengiz = user({ role: 'manager', department_id: exec });   // בתיק העובד — "ביצוע", אבל רשום כמנהל רק של אתר חיפה
  const matan = user({ role: 'manager', department_id: p207 });
  const w207 = user({ role: 'employee', department_id: p207 });
  const wHaifa = user({ role: 'employee', department_id: haifa });
  const wRech = user({ role: 'employee', department_id: rechasim });
  D.run('UPDATE departments SET manager_user_id = ? WHERE id = ?', golan.id, exec);
  D.run('UPDATE departments SET manager_user_id = ? WHERE id = ?', tengiz.id, haifa);
  D.run('UPDATE departments SET manager_user_id = ? WHERE id = ?', matan.id, p207);
  D.setSetting('priority_user_map', { Tengiz: tengiz.id, Matan: matan.id, W207: w207.id, WHaifa: wHaifa.id, WRech: wRech.id });
  const g = (no, who) => gr(no, { USERLOGIN: who, OWNERLOGIN: who });
  fake(t, { a160226: { receipt: [g('GR70', 'W207'), g('GR71', 'WHaifa'), g('GR72', 'WRech'), g('GR73', 'Matan'), g('GR74', 'Tengiz')] } });
  const docs = async (u) => { const r = await Payments.report(actor(u), { today: TODAY }); return [r.scope, r.items.map((i) => i.docno).sort()]; };
  assert.deepEqual(await docs(golan), ['team', ['GR70', 'GR71', 'GR72', 'GR73', 'GR74']], 'גולן — כל ביצוע');
  assert.deepEqual(await docs(tengiz), ['team', ['GR70', 'GR71', 'GR73', 'GR74']], 'טנגיז — חיפה ו-207, לא רכסים');
  assert.deepEqual(await docs(matan), ['team', ['GR70', 'GR73']], 'מתן — רק 207');
  assert.deepEqual(await docs(w207), ['mine', ['GR70']], 'עובד — רק שלו');
  assert.equal(Payments.hasMine(tengiz.id), true);
  D.setSetting('priority_user_map', {});
});

test('לא קוראים מפריוריטי בכל כניסה: אחרי הפעלה מחדש — מהמסד מיד; ישן מ-10 דקות — מוצג ומתרענן ברקע; "רענון" — מחכה', async (t) => {
  reset();
  let calls = 0;
  let rows = [gr('GR95')];
  Fakes.priority(t, { payReceipts: async (c) => { calls += 1; return c === 'a160226' ? rows : []; }, payPartials: async () => [], payDeals: async () => [], priorityUsers: async () => [] });
  const admin = user({ role: 'admin' });
  await Payments.report(actor(admin), { today: TODAY });            // פעם ראשונה אי פעם — מחכים
  const first = calls;
  assert.ok(first > 0);

  Payments._reset();                                                 // "הפעלה מחדש של השרת"
  rows = [gr('GR95'), gr('GR96')];
  const cold = await Payments.report(actor(admin), { today: TODAY });
  assert.equal(calls, first, 'מהמסד — בלי פריוריטי');
  assert.deepEqual(cold.items.map((i) => i.docno), ['GR95']);
  assert.equal(cold.refreshing, false);

  D.run("UPDATE payment_items SET last_seen = '2026-01-01T00:00:00.000Z'");   // ישן
  Payments._reset();
  const stale = await Payments.report(actor(admin), { today: TODAY });
  assert.deepEqual(stale.items.map((i) => i.docno), ['GR95'], 'מוצג מה שהיה — מיד');
  assert.equal(stale.refreshing, true, 'והרענון רץ ברקע');
  await Payments.reload();
  const fresh = await Payments.report(actor(admin), { today: TODAY });
  assert.deepEqual(fresh.items.map((i) => i.docno).sort(), ['GR95', 'GR96']);
  assert.equal(fresh.refreshing, false);
});

// ---------------------------------------------------------------- 🧾 חשבונית ספק פתוחה (07.12.26)
test('חשבונית ספק פתוחה: הסכום — מה שנשאר לשלם; המועד — PAYDATE; היא עצמה ב-invoices', () => {
  const i = Payments.fromInvoice({ IVNUM: 'GI26000057', IVDATE: '2026-11-20T00:00:00Z', SUPNAME: '600999', CDES: 'G.I.T', BOOKNUM: '881',
    DISPRICE: 1000, TOTPRICE: 1180, PAYDATE: '2026-12-10T00:00:00Z', OWNERLOGIN: 'YafitL', left: 729, PIVDOC_SUBFORM: [{ DOCNO: 'GR26000047' }] }, 'raba');
  assert.equal(i.ref, 'raba:invoice:GI26000057');
  assert.equal(i.amount, 729);
  assert.equal(i.payDay, '2026-12-15');
  assert.deepEqual(i.invoices, ['GI26000057']);
  assert.deepEqual(i.docs, ['GR26000047']);
  assert.equal(Payments.stageFromStatus('invoice', { status: 'סופית' }), 'paid', 'יצאה מהפתוחות — שולמה');
  assert.equal(Payments.stageFromStatus('invoice', { status: 'מבוטלת' }), 'cancelled');
});

test('dropCovered (07.12.26): חשבונית ספק פתוחה — תמיד שורה, גם כשהקבלה שלה בלוח או "בחשבונית"; חוץ מחשבון חלקי / עסקה שעדיין ברשימה', () => {
  const items = [
    { type: 'receipt', company: 'raba', docno: 'GR1', invoices: ['GI1'], partialInvoiced: true },   // קבלה חלקית — רק מה שלא בחשבונית
    { type: 'invoice', company: 'raba', docno: 'GI1', docs: ['GR1'] },            // השורות שכבר בחשבונית — לא נעלמות
    { type: 'invoice', company: 'raba', docno: 'GI2', docs: ['GR9'] },            // GR9 כבר "בחשבונית" — ה-GI הוא החוב
    { type: 'partial', company: 'raba', docno: 'PC3', invoices: ['GI3'] },
    { type: 'invoice', company: 'raba', docno: 'GI3', docs: [] },                 // החשבון החלקי עוד ברשימה — הסכום כבר שם
    { type: 'deal', company: 'raba', docno: 'IV4', invoices: [] },
    { type: 'invoice', company: 'raba', docno: 'GI4', docs: ['IV4'] },            // כנ"ל — חשבון עסקה
    { type: 'invoice', company: 'mordot', docno: 'GI5', docs: ['PC3'] }           // חברה אחרת
  ];
  assert.deepEqual(Payments.dropCovered(items).map((i) => i.docno), ['GR1', 'GI1', 'GI2', 'PC3', 'IV4', 'GI5']);
});

test('inheritFromDocs: ה-GI יורש מהקבלה שבלוח את מי שיזם ואת הפרויקט — העובד ממשיך לראות את שלו', () => {
  const gr = { ref: 'raba:receipt:GR9', docno: 'GR9', owners: [7], people: ['MOSHE'], initiator: 'MOSHE', initiatorName: 'משה', project: { code: 'P1', name: 'נשר מגורים' } };
  const items = [
    { type: 'invoice', company: 'raba', docno: 'GI2', docs: ['GR9'], owners: [3], people: ['YAFIT'], initiator: 'YAFIT', project: { code: '', name: '' } },
    { type: 'invoice', company: 'raba', docno: 'GI8', docs: ['GR77'], owners: [], people: [], initiator: 'YAFIT', project: { code: '', name: '' } }
  ];
  Payments.inheritFromDocs(items, [{ company: 'raba', docno: 'GR9', invoices: '["GI2"]', data: JSON.stringify(gr) }]);
  assert.deepEqual(items[0].owners, [3, 7]);
  assert.equal(items[0].initiator, 'MOSHE');
  assert.equal(items[0].initiatorName, 'משה');
  assert.deepEqual(items[0].project, gr.project);
  assert.deepEqual(items[0].fromDocs, ['GR9']);
  assert.equal(items[1].initiator, 'YAFIT', 'בלי מסמך בלוח — כמו שהיא');
});

test('🧾 קבלה שהפכה ל-GI ועוד לא שולמה — בממתין לתשלום (07.12.26), אצל מי שיזם; לא פעמיים ("בחשבונית" / "שולם")', async (t) => {
  reset();
  const raviv = user({ role: 'employee' });
  D.setSetting('priority_user_map', { RavivK: raviv.id });
  const FromReports = require('../../../server/priority/payments-reports');
  const Settings = require('../../../server/priority/priority-settings');
  t.mock.method(Settings, 'defaults', () => ({ paymentsFromReports: false }));
  t.mock.method(FromReports, 'available', () => true);
  let open = new Map();
  const A = (c, v, empty) => (c === 'a160226' ? v : empty);
  t.mock.method(FromReports, 'openInvoices', async (c) => A(c, open, new Map()));
  let receipts = [gr('GR61'), gr('GR62', { TRANSORDER_P_SUBFORM: [{ KLINE: 1, QPRICE: 600, IVNUM: 'GI72' }, { KLINE: 2, QPRICE: 400, IVNUM: null }] })];
  let heads = [];
  Fakes.priority(t, {
    payReceipts: async (c) => A(c, receipts, []), payPartials: async () => [], payDeals: async () => [],
    payOpenInvoices: async (c) => A(c, heads, []),
    payDocStatus: async (c, type, docno) => (docno === 'GR61' ? { status: 'סופית', invoiced: true } : null),
    priorityUsers: async () => [{ USERLOGIN: 'RavivK', SNAME: 'רביב ק' }]
  });
  const gi = (iv, docs, total) => ({ IVNUM: iv, IVDATE: '2026-11-10T00:00:00Z', SUPNAME: '601709', CDES: 'אפקון', TOTPRICE: total, DISPRICE: total / 1.18,
    PAYDATE: '2026-12-31T00:00:00Z', OWNERLOGIN: 'YafitL', PIVDOC_SUBFORM: docs.map((d) => ({ DOCNO: d })) });
  const view = async (u, v = 'pending') => (await Payments.report(actor(u), { today: TODAY, view: v, refresh: true })).items.map((i) => [i.docno, i.amount]).sort();

  // לפני: שתי הקבלות בלוח (GR62 — רק השורה שעוד לא בחשבונית)
  heads = [gi('GI72', ['GR62'], 708)];
  open = new Map([['GI72', { left: 708, total: 708 }]]);
  assert.deepEqual(await view(raviv), [['GI72', 708], ['GR61', 1180], ['GR62', 472]], 'קבלה חלקית — גם ה-GI של השורות שבחשבונית');

  // GR61 נכנסה כולה ל-GI71, שעוד לא שולמה
  receipts = receipts.filter((r) => r.DOCNO !== 'GR61');
  heads = [gi('GI71', ['GR61'], 1180), gi('GI72', ['GR62'], 708)];
  open = new Map([['GI71', { left: 1180, total: 1180 }], ['GI72', { left: 708, total: 708 }]]);
  await Payments.reload();                             // GR61 יצאה מהרשימה ← "בחשבונית"
  assert.equal(D.get("SELECT stage FROM payment_items WHERE docno = 'GR61'").stage, 'invoiced');
  const pending = await Payments.report(actor(raviv), { today: TODAY });
  assert.deepEqual(pending.items.map((i) => [i.docno, i.amount]).sort(), [['GI71', 1180], ['GI72', 708], ['GR62', 472]]);
  const g71 = pending.items.find((i) => i.docno === 'GI71');
  assert.equal(g71.initiator, 'RavivK', 'יורש את מי שיזם את הקבלה');
  assert.deepEqual(g71.project, { code: 'PR1', name: 'יוקנעם' });
  assert.deepEqual(await view(raviv, 'invoiced'), [], 'GR61 לא מופיעה גם ב"בחשבונית" — החוב הוא ה-GI');

  // שולם: GI71 יצאה מהפתוחות — ב"שולם" פעם אחת בלבד (דרך הקבלה)
  D.run("UPDATE payment_items SET stage = 'paid', paid_at = ? WHERE docno IN ('GR61', 'GI71')", TODAY);
  heads = [gi('GI72', ['GR62'], 708)];
  open = new Map([['GI72', { left: 708, total: 708 }]]);
  await Payments.reload();
  assert.deepEqual(await view(raviv, 'paid'), [['GR61', 1180]]);
  D.setSetting('priority_user_map', {});
});

test('collect — חשבוניות פתוחות רק כשהדוח זמין; בלי הדוח — לא נקרא ולא תקלה', async (t) => {
  Fakes.priority(t, { payReceipts: async () => [], payPartials: async () => [], payDeals: async () => [],
    payOpenInvoices: async () => [{ IVNUM: 'GI7', IVDATE: '2026-11-01T00:00:00Z', SUPNAME: '1', CDES: 'ספק', TOTPRICE: 500, PAYDATE: '2026-11-30T00:00:00Z' }] });
  const FromReports = require('../../../server/priority/payments-reports');
  t.mock.method(FromReports, 'available', () => false);
  let r = await Payments.collect(['raba']);
  assert.equal(r.errors.length, 0);
  assert.ok(!r.read.has('raba:invoice'));
  t.mock.method(FromReports, 'available', () => true);
  t.mock.method(FromReports, 'openInvoices', async () => new Map([['GI7', { left: 500, total: 500 }], ['OB1', { left: 9, total: 9 }]]));
  const Settings = require('../../../server/priority/priority-settings');
  t.mock.method(Settings, 'defaults', () => ({ paymentsFromReports: false }));
  r = await Payments.collect(['raba']);
  assert.deepEqual(r.items.filter((i) => i.type === 'invoice').map((i) => [i.docno, i.amount]), [['GI7', 500]]);
  assert.ok(r.read.has('raba:invoice'));
});

test('רשימת הפרויקטים בסינון — כל פרויקט שיש בלוח: אותו קוד בשתי חברות, ופרויקט בלי קוד (15.12.26)', async (t) => {
  reset();
  fake(t, {
    a160226: { receipt: [gr('GR70', { PROJDOCNO: 'PR26000001', PROJDES: 'אלעד סנטר מגרש 49' }), gr('GR71', { PROJDOCNO: '', PROJDES: 'מטה- כללי' })] },
    elad1: { receipt: [gr('GR72', { PROJDOCNO: 'PR26000001', PROJDES: 'מבואות דרומיים מגרש 207' })] }
  });
  const admin = user({ role: 'admin' });
  const r = await Payments.report(actor(admin), { today: TODAY });
  assert.deepEqual(r.facets.projects.map((p) => p.name).sort(), ['אלעד סנטר מגרש 49', 'מבואות דרומיים מגרש 207', 'מטה- כללי'].sort());
  const keyOf = (name) => r.facets.projects.find((p) => p.name === name).key;
  const only = async (name) => (await Payments.report(actor(admin), { today: TODAY, project: keyOf(name) })).items.map((i) => i.docno);
  assert.deepEqual(await only('מבואות דרומיים מגרש 207'), ['GR72'], 'אותו קוד בחברה אחרת — לא נכנס');
  assert.deepEqual(await only('מטה- כללי'), ['GR71']);
  assert.equal((await Payments.report(actor(admin), { today: TODAY, project: 'PR26000001' })).items.length, 2, 'קוד לבד (קישור ישן) — עדיין עובד');
});

// ---------------------------------------------------------------- 📥 נקלט אחרי ה-15 שלו (16.12.26)
test('מסמך שנקלט אחרי ה-15 שלו עובר ל-15 הבא אחרי יום הקליטה; מה שכבר היה בלוח — לא זז', () => {
  reset();
  const read = new Set(['a160226:receipt']);
  // GR26000472: תאריך 25.11 + שוטף ← 30.11 ← 15.12; נקלט ב-16.12
  const it = Payments.fromReceipt(gr('GR26000472', { CURDATE: '2026-11-25T00:00:00Z', MED_MXPAYCODE: '01' }), 'a160226');
  assert.equal(it.payDay, '2026-12-15');
  Payments.persist([it], read, '2026-12-16T08:00:00.000Z');
  let row = D.get("SELECT pay_day, data FROM payment_items WHERE ref = 'a160226:receipt:GR26000472'");
  assert.equal(row.pay_day, '2027-01-15');
  assert.deepEqual((({ payDay, calcDay, lateEntry }) => ({ payDay, calcDay, lateEntry }))(JSON.parse(row.data)),
    { payDay: '2027-01-15', calcDay: '2026-12-15', lateEntry: '2026-12-16' });
  // רענון למחרת (מהשמור — עם ‎calcDay‎): נשאר 15.01, לא עובר שוב
  Payments.persist([JSON.parse(row.data)], read, '2026-12-17T08:00:00.000Z');
  row = D.get("SELECT pay_day FROM payment_items WHERE ref = 'a160226:receipt:GR26000472'");
  assert.equal(row.pay_day, '2027-01-15');
  // נקלט ביום ה-15 עצמו — עוד בתשלום של אותו יום
  const same = Payments.fromReceipt(gr('GR2', { CURDATE: '2026-11-25T00:00:00Z', MED_MXPAYCODE: '01' }), 'a160226');
  Payments.persist([same], read, '2026-12-15T08:00:00.000Z');
  assert.equal(D.get("SELECT pay_day FROM payment_items WHERE ref = 'a160226:receipt:GR2'").pay_day, '2026-12-15');
});

test('נקלט באיחור — רק מסמכים שנראו לראשונה מיום הכלל, ולא חשבונית ספק', () => {
  assert.equal(Payments.lateEntryDay('receipt', '2026-11-15', '2026-12-01T08:00:00.000Z'), '2026-11-15', 'היה בלוח לפני הכלל — באמת באיחור');
  assert.equal(Payments.lateEntryDay('invoice', '2026-12-15', '2026-12-20T08:00:00.000Z'), '2026-12-15');
  assert.equal(Payments.lateEntryDay('partial', '2026-12-15', '2027-01-20T08:00:00.000Z'), '2027-02-15');
  assert.equal(Payments.lateEntryDay('deal', '', '2026-12-20T08:00:00.000Z'), '', 'בלי תנאי תשלום — נשאר בלי');
  // 23:30 ב-15 שעון ישראל (21:30 UTC) — עוד ה-15
  assert.equal(Payments.lateEntryDay('receipt', '2026-12-15', '2026-12-15T21:30:00.000Z'), '2026-12-15');
});

test('🔎 החיפוש האחד (17.12.26): ספק (שם / מספר), מסמך, חשבונית ספק, מספר תשלום או סכום (עד ₪1); כמה מילים — כולן', () => {
  const it = (docno, extra = {}) => ({ docno, supplier: { name: 'אבי מלול בע"מ', code: '619035' }, amount: 11210, beforeVat: 9500, invoices: [], ...extra });
  const items = [it('GR1'), it('PC2', { supplier: { name: 'חסון', code: '7001' }, amount: 89, beforeVat: 75.43, invoices: ['GI26000007'], paymentRef: 'BT26000248' })];
  const q = (s) => Payments.filterItems(items, { supplier: s }).map((i) => i.docno);
  assert.deepEqual(q('מלול'), ['GR1']);
  assert.deepEqual(q('619035'), ['GR1']);
  assert.deepEqual(q('gr1'), ['GR1'], 'מספר מסמך, בלי תלות באותיות גדולות');
  assert.deepEqual(q('GI26000007'), ['PC2'], 'חשבונית ספק');
  assert.deepEqual(q('BT26000248'), ['PC2'], 'מספר תשלום');
  assert.deepEqual(q('11,210'), ['GR1'], 'סכום אחרי מע"מ');
  assert.deepEqual(q('9500.5'), ['GR1'], 'סכום לפני מע"מ, עד ₪1');
  assert.deepEqual(q('אבי מלול'), ['GR1'], 'כמה מילים — כולן');
  assert.deepEqual(q('אבי חסון'), []);
});
