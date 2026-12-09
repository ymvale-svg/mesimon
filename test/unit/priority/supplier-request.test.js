'use strict';
/** 🆕 בקשה לרכש לפתוח ספק (‎supplier-request.js‎): סוג האישור, ההכרעה מה נמצא בפריוריטי, ותוכן המייל לרכש */
const test = require('node:test');
const assert = require('node:assert/strict');
const SupReq = require('../../../server/priority/supplier-request');

test('‎kindOf‎ — סוג האישור לפי מה שהעובד כתב', () => {
  assert.equal(SupReq.kindOf('זה ניהול ספרים'), 'books');
  assert.equal(SupReq.kindOf('אישור ניהול חשבון'), 'account');
  assert.equal(SupReq.kindOf('אישור מהבנק'), 'account');
  assert.equal(SupReq.kindOf(''), null);
  assert.equal(SupReq.kindOf('שלח'), null);
});

test('‎verdict‎ — לפי ח.פ.: ודאי; בלי ח.פ.: רק שם ברור; התאמה חלשה — הצעה; ספק שנדחה — לא מוצע שוב', () => {
  const row = (o = {}) => ({ vat: '514000001', skip: [], ...o });
  const one = (by, weak = false) => ({ by, weak, list: [{ SUPNAME: '601', SUPDES: 'א' }] });
  assert.deepEqual(SupReq.verdict(one('vat'), row()), { sure: { code: '601', name: 'א' } });
  assert.deepEqual(SupReq.verdict(one('name'), row()), { maybe: [{ code: '601', name: 'א' }] }, 'יש ח.פ. במסמך והספק נמצא רק לפי שם — לא ודאי');
  assert.deepEqual(SupReq.verdict(one('name'), row({ vat: '' })), { sure: { code: '601', name: 'א' } });
  assert.deepEqual(SupReq.verdict(one('name', true), row({ vat: '' })), { maybe: [{ code: '601', name: 'א' }] });
  assert.equal(SupReq.verdict(one('vat'), row({ skip: ['601'] })), null);
  assert.equal(SupReq.verdict({ by: null, list: [] }, row()), null);
});

test('‎requestMail‎ — הספק, הח.פ., הסביבה, מי ביקש, ומה מצורף ומה חסר', () => {
  const m = SupReq.requestMail({ full_name: 'דני' }, { company: 'test11', supplier_name: 'פלדה בע"מ', vat: '514000001', doc_label: 'חשבונית 7', docs: ['books'] }, { total: 1180 });
  assert.match(m.subject, /פתיחת ספק: פלדה בע"מ — .*\(test11\)/);
  assert.match(m.text, /ח\.פ\.: 514000001/);
  assert.match(m.text, /לבקשת: דני/);
  assert.match(m.text, /סה"כ 1,180\.00/);
  assert.match(m.text, /❌ אישור ניהול חשבון — חסר, נא לבקש מהספק/);
  assert.match(m.text, /✅ אישור ניהול ספרים — מצורף/);
  assert.match(m.text, /מצורפים: חשבונית 7, אישור ניהול ספרים\./, 'האישור שצורף — ברשימת המצורפים');
  assert.match(m.text, /יזהה אותו לבד לפי הח\.פ\./);
  const noVat = SupReq.requestMail({ full_name: 'דני' }, { company: 'test11', supplier_name: 'פלדה', vat: '', doc_label: '', docs: [] });
  assert.match(noVat.text, /ח\.פ\.: לא מופיע במסמך/);
  assert.match(noVat.text, /נא לפתוח אותו בשם שבמסמך/);
});
