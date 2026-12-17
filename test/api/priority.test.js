'use strict';
/**
 * 🗂 משימון פריוריטי מקצה לקצה: המסך הנפרד (‎/priority‎), ‎/api/priority/*‎ — מי נכנס, הגדרות בלי סיסמה בתשובה,
 * ומטריצת ההרשאות. השרת האמיתי, בלי פנייה לפריוריטי (הרשת חסומה).
 */
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Server = require('./server');

let srv;
let admin;
let emp;
let empId;
const worker = { name: 'עובד שטח', email: 'field@test.local', password: 'Field-Pass-1' };

before(async () => {
  srv = await Server.start();
  admin = await srv.login(Server.ADMIN.email, Server.ADMIN.password);
  const r = await srv.api('POST', '/api/admin/users', { cookie: admin, body: { ...worker, role: 'employee', invite: false } });
  assert.equal(r.status, 201, r.text);
  empId = r.json.userId;
  emp = await srv.login(worker.email, worker.password);
});
after(async () => { await srv?.stop(); });

const as = (cookie) => (method, path, body) => srv.api(method, path, { cookie, body });

test('המסך הנפרד מוגש ב-/priority ובכל נתיב תחתיו', async () => {
  for (const p of ['/priority', '/priority/', '/priority/settings']) {
    const r = await srv.api('GET', p);
    assert.equal(r.status, 200, p);
    assert.match(r.text, /משימון פריוריטי/);
    assert.match(r.text, /\/priority\/priority\.js/);
  }
  assert.equal((await srv.api('GET', '/priority/priority.js')).status, 200);
});

test('בלי התחברות — 401', async () => {
  assert.equal((await srv.api('GET', '/api/priority/me')).status, 401);
});

test('עובד: רואה את עצמו, לא נכנס להגדרות ולהרשאות', async () => {
  const me = await as(emp)('GET', '/api/priority/me');
  assert.equal(me.status, 200);
  assert.equal(me.json.admin, false);
  assert.equal(me.json.docs.length, 7);
  assert.equal(me.json.docs.find((d) => d.key === 'payments').report, true, '💰 תשלומים — דוח, לא מסמך לקליטה');
  assert.equal(me.json.payments, 'mine', 'בלי הרשאה — רק מה שהוא יזם');
  for (const [m, p] of [['GET', '/api/priority/settings'], ['PUT', '/api/priority/settings'], ['GET', '/api/priority/access'], ['PUT', '/api/priority/access'], ['GET', '/api/priority/log'], ['POST', '/api/priority/settings/test'], ['GET', '/api/priority/usage']]) {
    assert.equal((await as(emp)(m, p, m === 'GET' ? undefined : {})).status, 403, `${m} ${p}`);
  }
});

test('מנהל: שומר חיבור — הסיסמה לא חוזרת לעולם', async () => {
  const r = await as(admin)('PUT', '/api/priority/settings', { connection: { user: 'PAT-123', password: 'Very-Secret-9' } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.connection.hasPassword, true);
  assert.equal(r.text.includes('Very-Secret-9'), false);
  const g = await as(admin)('GET', '/api/priority/settings');
  assert.equal(g.text.includes('Very-Secret-9'), false);
  assert.equal(g.json.connection.user, 'PAT-123');
  assert.equal(g.json.testLock, true);
  const log = await as(admin)('GET', '/api/priority/log');
  assert.ok(log.json.items[0].changes.some((c) => c.includes('סיסמה')));
  assert.equal(log.text.includes('Very-Secret-9'), false);
});

test('📊 צריכת טרנזקציות: מנהל — החודש, המכסות ואחוז ההתראה; חודש לא תקין — החודש הנוכחי', async () => {
  const r = await as(admin)('GET', '/api/priority/usage');
  assert.equal(r.status, 200);
  assert.match(r.json.month, /^\d{4}-\d{2}$/);
  assert.ok(Array.isArray(r.json.days));
  assert.deepEqual(r.json.quota, { reads: 2000000, writes: 50000 });
  assert.equal(r.json.alertPct, 85);
  const prev = await as(admin)('GET', '/api/priority/usage?month=2026-10');
  assert.equal(prev.json.month, '2026-10');
  assert.equal(prev.json.days.length, 31);
  assert.equal((await as(admin)('GET', '/api/priority/usage?month=oops')).json.month, r.json.month);
});

test('🖼 לוגו לחברה: עובד — 403; מנהל מעלה, רואה, ומסיר; קובץ שאינו תמונה — 400', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  for (const m of ['GET', 'PUT', 'DELETE']) assert.equal((await as(emp)(m, '/api/priority/settings/logo/raba', m === 'PUT' ? { data: png } : undefined)).status, 403, m);
  assert.equal((await as(admin)('GET', '/api/priority/settings/logo/raba')).status, 404);
  assert.equal((await as(admin)('PUT', '/api/priority/settings/logo/raba', { data: 'data:text/plain;base64,aGVsbG8=' })).status, 400);
  const up = await as(admin)('PUT', '/api/priority/settings/logo/raba', { data: png });
  assert.equal(up.status, 200, up.text);
  assert.match(up.json.companies.find((c) => c.code === 'raba').logo, /\.png$/);
  const img = await as(admin)('GET', '/api/priority/settings/logo/raba');
  assert.equal(img.status, 200);
  assert.equal((await as(admin)('DELETE', '/api/priority/settings/logo/raba')).status, 200);
  assert.equal((await as(admin)('GET', '/api/priority/settings/logo/raba')).status, 404);
});

test('✍️ חותמת לחברה: עובד — 403; מנהל מעלה PNG, רואה ומסיר; JPG — 400', async () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  assert.equal((await as(emp)('PUT', '/api/priority/settings/stamp/raba', { data: png })).status, 403);
  assert.equal((await as(admin)('PUT', '/api/priority/settings/stamp/raba', { data: 'data:image/jpeg;base64,/9j/4AAQ' })).status, 400);
  const up = await as(admin)('PUT', '/api/priority/settings/stamp/raba', { data: png });
  assert.equal(up.status, 200, up.text);
  assert.match(up.json.companies.find((c) => c.code === 'raba').stamp, /^stamp-raba-/);
  assert.equal((await as(admin)('GET', '/api/priority/settings/stamp/raba')).status, 200);
  assert.equal((await as(admin)('DELETE', '/api/priority/settings/stamp/raba')).status, 200);
  assert.equal((await as(admin)('GET', '/api/priority/settings/stamp/raba')).status, 404);
});

test('מנהל: חברה לא תקינה — 400', async () => {
  const r = await as(admin)('PUT', '/api/priority/settings', { companies: [{ code: 'bad code' }] });
  assert.equal(r.status, 400);
});

test('בדיקת חיבור בסביבת בדיקות — נכשלת בשקט (אין רשת), לא קורסת', async () => {
  const r = await as(admin)('POST', '/api/priority/settings/test', {});
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, false);
});

test('מנהל: מטריצת ההרשאות — מסמך וחברות לעובד', async () => {
  const m = await as(admin)('GET', '/api/priority/access');
  assert.equal(m.status, 200);
  assert.ok(m.json.users.some((u) => u.id === empId));
  const s = await as(admin)('PUT', '/api/priority/access', { rows: [{ id: empId, docs: ['receipt'], companies: ['elad1'] }] });
  assert.equal(s.status, 200, s.text);
  assert.ok(s.json.changes.length);
  const me = await as(emp)('GET', '/api/priority/me');
  assert.deepEqual(me.json.docs.filter((d) => d.allowed).map((d) => d.key), ['receipt']);
  assert.deepEqual(me.json.companies.map((c) => c.code), ['elad1']);
  assert.equal(me.json.allCompanies, false);
  assert.equal((await as(admin)('PUT', '/api/priority/access', { rows: [{ id: 999999, docs: [] }] })).status, 400);
});

test('גרירה ותור מקצה לקצה: העלאה, רשימה, הקובץ עצמו, הוצאה — ורק למסמך שמורשים לו', async () => {
  const pdf = Buffer.from('%PDF-1.4\n%api\n');
  const up = await as(emp)('POST', '/api/priority/docs', { doc: 'receipt', filename: 'תעודה.pdf', mime: 'application/pdf', data: pdf.toString('base64') });
  assert.equal(up.status, 201, up.text);
  const list = await as(emp)('GET', '/api/priority/docs?doc=receipt');
  assert.equal(list.json.items[0].id, up.json.doc.id);
  assert.equal(list.json.counts.receipt, 1);
  const f = await srv.api('GET', `/api/priority/docs/${up.json.doc.id}/file`, { cookie: emp });
  assert.equal(f.status, 200);
  assert.equal(f.headers.get('content-type'), 'application/pdf');
  assert.equal(f.text, pdf.toString('utf8'));
  assert.equal((await srv.api('GET', `/api/priority/docs/${up.json.doc.id}/file`, { cookie: admin })).status, 404, 'רק של העובד');
  assert.equal((await as(emp)('POST', '/api/priority/docs', { doc: 'invoice', filename: 'x.pdf', data: pdf.toString('base64') })).status, 403);
  assert.equal((await as(emp)('POST', '/api/priority/docs', { doc: 'receipt', filename: 'x.exe', mime: 'application/x-msdownload', data: 'TVo=' })).status, 400);
  assert.equal((await as(emp)('DELETE', `/api/priority/docs/${up.json.doc.id}`)).status, 200);
  assert.equal((await as(emp)('GET', '/api/priority/docs?doc=receipt')).json.items.length, 0);
});

test('טור המיילים: ריק כשאין מה שזוהה, ומייל לא קיים — 404', async () => {
  const r = await as(emp)('GET', '/api/priority/inbox');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.items, []);
  assert.equal((await as(emp)('POST', '/api/priority/inbox/999999/take', { doc: 'receipt' })).status, 404);
  assert.equal((await as(emp)('POST', '/api/priority/inbox/999999/dismiss', {})).status, 404);
});

test('💰 תשלומים ל-15: עובד — רק שלו ובלי פרטים טכניים; מנהל — הכל, והתקלה; אקסל; בלי התחברות — 401', async () => {
  const w = await as(emp)('GET', '/api/priority/payments');
  assert.equal(w.status, 200, w.text);
  assert.equal(w.json.scope, 'mine');
  assert.deepEqual(w.json.errors, []);
  assert.equal(w.json.view, 'pending', 'ברירת המחדל — "ממתין לתשלום" לכולם (17.12.26; "הכל" — רק תוצאות החיפוש)');
  assert.ok((await as(emp)('GET', '/api/priority/payments?view=pending')).json.runs.length >= 3, 'לפחות שלושת ה-15 הקרובים');
  const a = await as(admin)('GET', '/api/priority/payments?bucket=next&type=receipt');
  assert.equal(a.json.scope, 'all');
  assert.ok(a.json.errors.length > 0, 'בבדיקות אין חיבור לפריוריטי — המנהל רואה את התקלה');
  const x = await srv.api('GET', '/api/priority/payments?format=xlsx', { cookie: admin });
  assert.equal(x.status, 200);
  assert.match(x.headers.get('content-type'), /spreadsheetml/);
  assert.equal((await srv.api('GET', '/api/priority/payments')).status, 401);
});

test('✅ "שולם" (16.12.26): האריח בממתין לתשלום, הלוח, האקסל, ופרטי תשלום שלא קיים — 404; בלי התחברות — 401', async () => {
  const p = await as(admin)('GET', '/api/priority/payments?view=pending');
  assert.ok(p.json.paidTile, 'האריח — רק בממתין לתשלום');
  assert.deepEqual(Object.keys(p.json.paidTile).sort(), ['count', 'ils', 'month', 'months']);
  assert.equal((await as(admin)('GET', '/api/priority/payments?view=all')).json.paidTile, undefined);
  const w = await as(emp)('GET', '/api/priority/payments/paid?q=אפקון');
  assert.equal(w.status, 200, w.text);
  assert.deepEqual([w.json.month, w.json.items, w.json.bank], ['all', [], false], 'עובד בלי מסמכים — לא רואה תשלומים, ובלי פרטי בנק');
  assert.equal((await as(admin)('GET', '/api/priority/payments/paid')).json.bank, true);
  const x = await srv.api('GET', '/api/priority/payments/paid?month=all&format=xlsx', { cookie: admin });
  assert.equal(x.status, 200);
  assert.match(x.headers.get('content-type'), /spreadsheetml/);
  assert.equal((await as(admin)('GET', '/api/priority/payments/paid/detail?key=x:BT:none')).status, 404);
  assert.equal((await srv.api('GET', '/api/priority/payments/paid')).status, 401);
});

test('🧾 יומן הפעולות הכספיות: ייצוא הלוח לאקסל נרשם; רק מנהלי מערכת רואים (#376)', async () => {
  const x = await srv.api('GET', '/api/priority/payments?format=xlsx&company=a160226', { cookie: admin });
  assert.equal(x.status, 200);
  assert.equal((await as(emp)('GET', '/api/priority/finance-log')).status, 403);
  assert.equal((await srv.api('GET', '/api/priority/finance-log')).status, 401);
  const r = await as(admin)('GET', '/api/priority/finance-log');
  assert.equal(r.status, 200, r.text);
  const e = r.json.items.find((i) => i.action === 'export-xlsx');
  assert.ok(e, 'הייצוא ביומן');
  assert.deepEqual([e.company, e.status, e.userName.length > 0], ['a160226', 'ok', true]);
  assert.match(e.ref, /view=pending/);
});

test('🏦 מוכנות להעברה: עובד — 403; מנהל — רשימה ואקסל; הפיכה לפקודה בלי סימון — 400', async () => {
  assert.equal((await as(emp)('GET', '/api/priority/payments/transfers')).status, 403);
  const a = await as(admin)('GET', '/api/priority/payments/transfers');
  assert.equal(a.status, 200, a.text);
  assert.ok(Array.isArray(a.json.items));
  const x = await srv.api('GET', '/api/priority/payments/transfers?format=xlsx', { cookie: admin });
  assert.equal(x.status, 200);
  assert.match(x.headers.get('content-type'), /spreadsheetml/);
  assert.equal((await as(admin)('POST', '/api/priority/payments/transfers/close', { keys: [] })).status, 400);
  assert.equal((await as(emp)('POST', '/api/priority/payments/transfers/close', { keys: ['x'] })).status, 403);
});

test('✉️ הוראת העברה: עובד — 403; שורה לא קיימת — 404', async () => {
  assert.equal((await as(emp)('GET', '/api/priority/payments/letter?ref=raba:receipt:X')).status, 403);
  assert.equal((await as(admin)('GET', '/api/priority/payments/letter?ref=raba:receipt:X')).status, 404);
  assert.equal((await as(admin)('POST', '/api/priority/payments/letter', { ref: 'raba:receipt:X', approved: 100 })).status, 404);
});

test('📦 ייצוא עם נספחים / ספקים בלי חשבון בנק: עובד — 403', async () => {
  assert.equal((await as(emp)('GET', '/api/priority/payments?format=pdf')).status, 403);
  assert.equal((await as(emp)('GET', '/api/priority/payments/missing-banks')).status, 403);
  const m = await as(admin)('GET', '/api/priority/payments/missing-banks');
  assert.equal(m.status, 200, m.text);
  assert.ok(Array.isArray(m.json.suppliers));
});

test('מסך השרשרת הוסר (24.11.26) — אין נקודת קצה', async () => {
  assert.notEqual((await as(admin)('GET', '/api/priority/chain')).status, 200);
});

test('עבודה מתוך המסך: מצב ריק, בלי הרשאה — 403, פעולה שלא עובדת מהמסך — 400, מסמך לא קיים — 404', async () => {
  const s = await as(emp)('GET', '/api/priority/desk/receipt');
  assert.equal(s.status, 200, s.text);
  assert.equal(s.json.active, false);
  assert.equal((await as(emp)('GET', '/api/priority/desk/demand')).status, 403);
  assert.equal((await as(emp)('GET', '/api/priority/desk/invoice')).status, 400);
  assert.equal((await as(emp)('POST', '/api/priority/desk/start', { id: 999999 })).status, 404);
  assert.equal((await as(emp)('GET', '/api/priority/desk/file/1-x.pdf')).status, 404);
});

test('נספחים ועמודים: בלי קליטה פתוחה — 400; עמוד למסמך לא קיים — 404', async () => {
  const pdf = Buffer.from('%PDF-1.4\n%p\n').toString('base64');
  assert.equal((await as(emp)('POST', '/api/priority/desk/receipt/file', { filename: 'a.pdf', mime: 'application/pdf', data: pdf })).status, 400);
  assert.equal((await as(emp)('POST', '/api/priority/docs/999999/pages', { filename: 'a.pdf', mime: 'application/pdf', data: pdf })).status, 404);
  const up = await as(emp)('POST', '/api/priority/docs', { doc: 'receipt', filename: 'a.pdf', mime: 'application/pdf', data: pdf });
  const p = await as(emp)('POST', `/api/priority/docs/${up.json.doc.id}/pages`, { filename: 'b.pdf', mime: 'application/pdf', data: pdf });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.json.doc.pages, 1);
});

test('קישור "משימון פריוריטי" בתפריט: מנהל — כן; עובד בלי הרשאה לאף מסמך — לא', async () => {
  const b = await as(admin)('GET', '/api/bootstrap');
  assert.equal(b.json.actor.priority, true);
  await as(admin)('PUT', '/api/priority/access', { rows: [{ id: empId, docs: [], companies: null }] });
  assert.equal((await as(emp)('GET', '/api/bootstrap')).json.actor.priority, false);
  assert.equal((await as(emp)('GET', '/api/bootstrap')).json.actor.payments, false, 'לא העביר לתשלום כלום — בלי "התשלומים שלי"');
  await as(admin)('PUT', '/api/priority/access', { rows: [{ id: empId, docs: ['receipt'], companies: ['elad1'] }] });
  assert.equal((await as(emp)('GET', '/api/bootstrap')).json.actor.priority, true);
});

test('💬 מק"טים לבנייה: דף התשובה של הרכש מוגש בלי התחברות; אסימון לא תקין — 404, ובלי לחשוף כלום', async () => {
  const page = await srv.api('GET', '/parts.html?t=abc');
  assert.equal(page.status, 200);
  assert.match(page.text, /מק"טים לבנייה/);
  assert.equal((await srv.api('GET', '/api/priority/parts/abc')).status, 404);
  assert.equal((await srv.api('GET', `/api/priority/parts/${'0'.repeat(36)}`)).status, 404);
  const p = await srv.api('POST', `/api/priority/parts/${'0'.repeat(36)}`, { body: { n: 1, code: 'X-1' } });
  assert.equal(p.status, 404);
});

test('✍️ הוראת העברה לחתימה: הדף מוגש בלי התחברות; אסימון לא תקין — 404; שליחה וביטול — רק לכספים', async () => {
  const page = await srv.api('GET', '/sign.html?t=abc');
  assert.equal(page.status, 200);
  assert.match(page.text, /הוראת העברה לחתימה/);
  for (const p of ['abc', '0'.repeat(36), `${'0'.repeat(36)}/pdf`]) assert.equal((await srv.api('GET', `/api/priority/sign/${p}`)).status, 404, p);
  assert.equal((await srv.api('POST', `/api/priority/sign/${'0'.repeat(36)}`, { body: { image: 'x' } })).status, 404);
  assert.equal((await srv.api('POST', `/api/priority/sign/${'0'.repeat(36)}/reject`, { body: {} })).status, 404);
  assert.equal((await as(emp)('POST', '/api/priority/payments/letter/sign', { ref: 'raba:receipt:X', approved: 100 })).status, 403);
  assert.equal((await as(emp)('DELETE', '/api/priority/payments/letter/sign/1')).status, 403);
  assert.equal((await as(admin)('POST', '/api/priority/payments/letter/sign', { ref: 'raba:receipt:X', approved: 100 })).status, 404);
  assert.equal((await as(admin)('DELETE', '/api/priority/payments/letter/sign/99999')).status, 404);
  // 🚦 (10.12.26) מצב ההוראות — לעדכון הכפתור בלוח בלי רענון; ✅ ה-PDF החתום — רק לכספים, ובלי הוראה מאושרת — 404
  assert.equal((await as(emp)('POST', '/api/priority/payments/letters', { refs: ['raba:receipt:X'] })).status, 403);
  const st = await as(admin)('POST', '/api/priority/payments/letters', { refs: ['raba:receipt:X'] });
  assert.equal(st.status, 200);
  assert.deepEqual(st.json.letters, {});
  assert.deepEqual((await as(admin)('POST', '/api/priority/payments/letters', {})).json.letters, {});
  assert.equal((await as(emp)('GET', '/api/priority/payments/letter/signed?ref=raba:receipt:X')).status, 403);
  assert.equal((await as(admin)('GET', '/api/priority/payments/letter/signed?ref=raba:receipt:X')).status, 404);
});

test('🏷️ פריטים למחירון: עובד — 403 ו-me.pricelist ריק; מנהל מערכת — רואה; מנהלת הרכש — רואה', async () => {
  const me = await as(emp)('GET', '/api/priority/me');
  assert.equal(me.json.pricelist, null);
  assert.equal((await as(emp)('GET', '/api/priority/pricelist')).status, 403);
  assert.equal((await as(emp)('POST', '/api/priority/pricelist/1', { action: 'decline' })).status, 403);
  assert.equal((await as(emp)('POST', '/api/priority/pricelist/backfill', { since: '2026-10-01' })).status, 403);
  assert.equal((await as(emp)('POST', '/api/priority/pricelist/open-list', { company: 'x', supname: 'y' })).status, 403);
  const a = await as(admin)('GET', '/api/priority/pricelist');
  assert.equal(a.status, 200, a.text);
  assert.ok(Array.isArray(a.json.open) && Array.isArray(a.json.recent));
  assert.ok(Array.isArray(a.json.noListSuppliers) && a.json.backfill && a.json.backfill.since);
  assert.equal((await as(admin)('POST', '/api/priority/pricelist/backfill', { since: 'אתמול' })).status, 400);
  assert.equal((await as(admin)('POST', '/api/priority/pricelist/999999', { action: 'decline' })).status, 404);
  // העובד נבחר כ"מנהלת הרכש" במסך ההגדרות — מקבל את פריטים למחירון
  const s = await as(admin)('PUT', '/api/priority/settings', { defaults: { buyerUserId: empId } });
  assert.equal(s.status, 200, s.text);
  assert.equal((await as(emp)('GET', '/api/priority/pricelist')).status, 200);
  assert.equal(typeof (await as(emp)('GET', '/api/priority/me')).json.pricelist, 'number');
  await as(admin)('PUT', '/api/priority/settings', { defaults: { buyerUserId: null } });
});

test('✍️ ממתין לאישורך: עובד מקבל רק את שלו (ריק כשאין), ומסך סוגי האישורים — רק למנהלים', async () => {
  const w = await as(emp)('GET', '/api/priority/waiting');
  assert.equal(w.status, 200, w.text);
  assert.deepEqual(w.json.items, []);
  for (const [m, p] of [['GET', '/api/priority/waiting/admin'], ['PUT', '/api/priority/waiting/types/PORDERS'], ['POST', '/api/priority/waiting/map'], ['POST', '/api/priority/waiting/recheck']]) {
    assert.equal((await as(emp)(m, p, m === 'GET' ? undefined : {})).status, 403, `${m} ${p}`);
  }
  const a = await as(admin)('GET', '/api/priority/waiting/admin');
  assert.equal(a.status, 200, a.text);
  assert.ok(Array.isArray(a.json.types) && Array.isArray(a.json.unmapped));
  assert.equal((await as(admin)('PUT', '/api/priority/waiting/types/NOPE', { on: false })).status, 404);
  assert.equal((await as(admin)('POST', '/api/priority/waiting/map', { login: '', userId: 0 })).status, 400);
  assert.equal((await srv.api('GET', '/api/priority/waiting')).status, 401);
});

test('🏗️ פרויקטים ומנהלים — רק למנהלי מערכת; שיוך למחלקה שלא קיימת — 400', async () => {
  assert.equal((await as(emp)('GET', '/api/priority/projects')).status, 403);
  assert.equal((await as(emp)('PUT', '/api/priority/projects', { company: 'x', code: 'P1', departmentId: null })).status, 403);
  const a = await as(admin)('GET', '/api/priority/projects');
  assert.equal(a.status, 200, a.text);
  assert.ok(Array.isArray(a.json.projects) && Array.isArray(a.json.departments));
  assert.equal((await as(admin)('PUT', '/api/priority/projects', { company: '', code: '' })).status, 400);
  assert.equal((await srv.api('GET', '/api/priority/projects')).status, 401);
});

test('📑 רשימות פרויקט מאקסל — רק מנהלי מערכת; העלאה, תבנית להורדה, הסרה; קובץ לא תקין — 400', async () => {
  const url = '/api/priority/projects/lists/test11/PR1';
  const xlsx = require('../../server/core/xlsx-write').buildBook([
    { name: 'תתי פרקים', rows: [['קוד', 'תיאור'], ['S0', 'מבנה A']] },
    { name: 'משאבים', rows: [['קוד', 'תיאור'], ['20-10', 'בטון'], ['20-30', 'תבניות']] }
  ]);
  const data = xlsx.toString('base64');
  assert.equal((await as(emp)('PUT', url, { data })).status, 403);
  assert.equal((await as(emp)('GET', url)).status, 403);
  const up = await as(admin)('PUT', url, { data, file: 'pr1.xlsx' });
  assert.equal(up.status, 200, up.text);
  assert.equal(up.json.chapters, 1);
  assert.equal(up.json.resources, 2);
  const v = await as(admin)('GET', '/api/priority/projects');
  assert.equal(v.status, 200, v.text);
  const t = await as(admin)('GET', url);
  assert.equal(t.status, 200);
  assert.match(t.headers.get('content-type'), /spreadsheetml/);
  assert.equal((await as(admin)('PUT', url, { data: Buffer.from('xx').toString('base64') })).status, 400);
  assert.equal((await as(admin)('DELETE', url)).status, 200);
  assert.equal(require('../../server/priority/project-lists').get('test11', 'PR1'), null);
});

test('🧾 סגירת חשבוניות — האינבויס בצד המסך ו"רק לשייך": רק כספים ומנהל המערכת; תשלום שלא קיים — 404', async () => {
  const a = await as(admin)('GET', '/api/priority/payments/closing/inbox');
  assert.equal(a.status, 200, a.text);
  assert.ok(Array.isArray(a.json.items));
  assert.equal((await as(emp)('GET', '/api/priority/payments/closing/inbox')).status, 403);
  assert.equal((await as(emp)('POST', '/api/priority/payments/to-invoice/link-existing', { ref: 'pay:a160226:ST:1:600001', ivnum: 'GI1' })).status, 403);
  assert.equal((await as(admin)('POST', '/api/priority/payments/to-invoice/link-existing', { ref: 'pay:a160226:ST:1:600001', ivnum: 'GI1' })).status, 404);
  assert.equal((await as(admin)('GET', '/api/priority/payments/closing/inbox/999999/file')).status, 404);
});
