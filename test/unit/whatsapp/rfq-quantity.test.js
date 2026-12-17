'use strict';
/**
 * 🛠 יומן 17.12.26: הצעת מחיר לטלפון — אחרי שהחיפוש התחיל, "3" נענה "מה זה 3? מכשירים או משימה 3?", ו"מכשיר אחד" — התפריט.
 * עכשיו: מספר / "מכשיר אחד" מתקן את הכמות בבקשה שבחיפוש. בלי רשת.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Auth = require('../../../server/core/auth');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');

boot();
D.setSetting('wa_actions', {});

test('"3" אחרי שהחיפוש לספקים התחיל — הכמות מתעדכנת, בלי התפריט ובלי "מה זה 3?"', async (t) => {
  Fakes.claude(t, () => ({ intent: 'other', reply: 'לא בטוח שהבנתי מה זה 3', ready: true, request: '' }));
  const u = user({ role: 'superadmin', full_name: 'מבקש הצעה', phone: '972507111111' });
  const actor = Auth.loadActor('user', u.id);
  const id = D.run("INSERT INTO rfq (user_id, status, request, item, draft, created_at) VALUES (?, 'draft', 'x', ?, '{}', ?)", u.id,
    JSON.stringify({ item: 'סמסונג Galaxy S26 Ultra', quantity: '1 יח׳', source: 'web' }), D.nowIso()).lastInsertRowid;
  for (const [text, qty] of [['3', '3 יח׳'], ['מכשיר אחד', '1 יח׳']]) {
    const r = await Bot._internal.converse(u, actor, text, Bot._internal.chatOf(u.id));
    assert.match(r.reply, new RegExp(`הכמות עודכנה: \\*${qty}\\*`), text);
    assert.equal(JSON.parse(D.get('SELECT item FROM rfq WHERE id = ?', id).item).quantity, qty);
  }
});
