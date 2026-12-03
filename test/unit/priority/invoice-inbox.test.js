'use strict';
/**
 * 📎 תיבת החשבוניות של משימון פריוריטי (‎priority/invoice-inbox.js‎, 03.12.26): משימון לא רואה אותה — רק חשבוניות לפריוריטי.
 * התיבות הרגילות לא משתנות.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Gmail = require('../../../server/integrations').Gmail;
const InvoiceInbox = require('../../../server/priority/invoice-inbox');
const MailActions = require('../../../server/mail/mail-actions');

boot();

const now = () => new Date().toISOString();
function primary(u) {
  D.run("INSERT INTO mail_connections (user_id, email, refresh_token, scope, state, error, created_at) VALUES (?,?,'x',?,'ok','',?)", u.id, u.email, Gmail.SCOPE, now());
}
function extra(u, email, purpose = '') {
  return Number(D.run("INSERT INTO mail_accounts (user_id, email, refresh_token, scope, state, error, created_at, purpose) VALUES (?,?,'x',?,'ok','',?,?)",
    u.id, email, Gmail.SCOPE, now(), purpose).lastInsertRowid);
}

let seq = 0;
const RUN = Date.now().toString(36);
function rawMail({ pdf = true } = {}) {
  const n = ++seq;
  const base = ['From: Supplier <billing@supplier.test>', 'To: invoice.me@gmail.com', `Subject: חשבונית ${n}`, `Message-ID: <inv${n}@supplier.test>`,
    'Date: Thu, 03 Dec 2026 08:00:00 +0000', 'MIME-Version: 1.0'];
  if (!pdf) return Buffer.from([...base, 'Content-Type: text/plain; charset=utf-8', '', 'Please call me tomorrow about the project.'].join('\r\n'));
  return Buffer.from([...base, 'Content-Type: multipart/mixed; boundary="XX"', '',
    '--XX', 'Content-Type: text/plain; charset=utf-8', '', 'מצורפת חשבונית. נא להתקשר אליי מחר.',
    '--XX', 'Content-Type: application/pdf; name="inv.pdf"', 'Content-Disposition: attachment; filename="inv.pdf"', 'Content-Transfer-Encoding: base64', '',
    Buffer.from('%PDF-1.4 invoice').toString('base64'), '--XX--', ''].join('\r\n'));
}
const INVOICE = { kind: 'invoice', filename: 'whatever.pdf', supplier: 'ספק בע"מ', supplier_vat: '51-234567-8', doc_number: 'INV-77', total: 1170,
  doc_date: '2026-12-01', refs: ['5501'], net: 1000, allocation: '123456789' };

test('משימון לא רואה את תיבת החשבוניות — התיבות הרגילות נשארות', () => {
  const u = user({ email: `own${++seq}-${RUN}@org.test` });
  primary(u);
  const regular = extra(u, `extra${seq}-${RUN}@org.test`);
  const inv = extra(u, `invoice${seq}-${RUN}@gmail.com`, Gmail.INVOICES);
  const boxes = Gmail.boxesOf(u.id, 'mail').map(String);
  assert.deepEqual(boxes, [String(u.id), `${u.id}:${regular}`]);
  assert.ok(!Gmail.emailsOf(u.id).includes(`invoice${seq}-${RUN}@gmail.com`));
  assert.deepEqual(Gmail.publicStatus(u.id).accounts.map((a) => a.email), [`extra${seq}-${RUN}@org.test`]);
  assert.ok(Gmail.invoiceBoxes().map(String).includes(`${u.id}:${inv}`));
});

test('אותה כתובת מחוברת גם כתיבה רגילה אצל עובד אחר — מוסתרת גם שם', () => {
  const a = user({ email: `a${++seq}-${RUN}@org.test` });
  const b = user({ email: `b${seq}-${RUN}@org.test` });
  primary(a); primary(b);
  const email = `shared${seq}-${RUN}@gmail.com`;
  extra(a, email, Gmail.INVOICES);
  extra(b, email);
  assert.deepEqual(Gmail.boxesOf(b.id, 'mail').map(String), [String(b.id)]);
});

test('מייל עם חשבונית — נרשם לפריוריטי, בלי הצעת משימה', async (t) => {
  const u = user({ email: `own${++seq}-${RUN}@org.test` });
  const box = extra(u, `invoice${seq}-${RUN}@gmail.com`, Gmail.INVOICES);
  const { calls } = Fakes.claude(t, () => INVOICE);
  t.mock.method(Gmail, 'raw', async () => ({ raw: rawMail() }));
  const who = Gmail.handle(u.id, box);
  const gm = `g${seq}`;
  assert.equal(await InvoiceInbox.processMessage(who, gm), 'invoice');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.feature, 'priority.invoice_inbox');
  const row = D.get('SELECT * FROM mail_goods_docs WHERE user_id = ? AND gmail_id = ?', u.id, gm);
  assert.equal(row.box, box);
  assert.equal(row.filename, 'inv.pdf', 'שם הקובץ האמיתי, לא מה שה-AI כתב');
  assert.equal(row.vat, '512345678');
  assert.equal(row.total, 1170);
  assert.equal(D.get('SELECT COUNT(*) AS n FROM ai_suggestions WHERE user_id = ?', u.id).n, 0);
  assert.equal(D.get('SELECT outcome FROM mail_scanned WHERE user_id = ? AND gmail_id = ?', u.id, gm).outcome, 'invoice');
});

test('מייל בלי קובץ — לא נקרא ל-AI, ונרשם כנסרק', async (t) => {
  const u = user({ email: `own${++seq}-${RUN}@org.test` });
  const box = extra(u, `invoice${seq}-${RUN}@gmail.com`, Gmail.INVOICES);
  const { calls } = Fakes.claude(t, () => INVOICE);
  t.mock.method(Gmail, 'raw', async () => ({ raw: rawMail({ pdf: false }) }));
  assert.equal(await InvoiceInbox.processMessage(Gmail.handle(u.id, box), `g${seq}`), 'skipped');
  assert.equal(calls.length, 0);
  assert.equal(D.get('SELECT COUNT(*) AS n FROM mail_goods_docs WHERE user_id = ?', u.id).n, 0);
});

test('הבוט לא מציע קבלת סחורה מתיבת החשבוניות — מתיבה רגילה כן', () => {
  const u = user({ email: `own${++seq}-${RUN}@org.test` });
  const inv = extra(u, `invoice${seq}-${RUN}@gmail.com`, Gmail.INVOICES);
  const ins = (box, gm) => D.run("INSERT INTO mail_goods_docs (user_id, gmail_id, box, kind, filename, status, created_at) VALUES (?,?,?,'invoice','a.pdf','pending',?)", u.id, gm, box, now());
  ins(inv, 'x1');
  assert.equal(MailActions._internal.nextGoods(u.id), null);
  ins(0, 'x2');
  assert.equal(MailActions._internal.nextGoods(u.id)?.gmail_id, 'x2');
});

test('ניקוי — חשבונית נשמרת 180 יום (החלון מציע מ-180 יום); תעודת משלוח — חודש', () => {
  const u = user({ email: `own${++seq}-${RUN}@org.test` });
  const ago = (days) => new Date(Date.now() - days * 86400000).toISOString();
  const ins = (kind, gm, days) => D.run("INSERT INTO mail_goods_docs (user_id, gmail_id, box, kind, filename, status, created_at) VALUES (?,?,0,?,'a.pdf','pending',?)", u.id, gm, kind, ago(days));
  ins('invoice', 'p1', 120);
  ins('invoice', 'p2', 200);
  ins('delivery_note', 'p3', 40);
  ins('delivery_note', 'p4', 10);
  MailActions.prune();
  assert.deepEqual(D.all('SELECT gmail_id FROM mail_goods_docs WHERE user_id = ? ORDER BY gmail_id', u.id).map((r) => r.gmail_id), ['p1', 'p4']);
});

test('מסך ההגדרות — תיבה נוספת קיימת הופכת לתיבת חשבוניות', () => {
  const u = user({ email: `own${++seq}-${RUN}@org.test`, full_name: 'מנהלת' });
  primary(u);
  const box = extra(u, `invoice${seq}-${RUN}@gmail.com`);
  assert.ok(InvoiceInbox.status().others.some((o) => o.id === box));
  assert.equal(InvoiceInbox.mark(box), true);
  assert.equal(InvoiceInbox.mark(box), false, 'כבר תיבת חשבוניות');
  const s = InvoiceInbox.status();
  assert.ok(s.boxes.some((b) => b.id === box && b.by === 'מנהלת' && b.canRead));
  assert.ok(!s.others.some((o) => o.id === box));
  assert.deepEqual(Gmail.boxesOf(u.id, 'mail').map(String), [String(u.id)]);
});
