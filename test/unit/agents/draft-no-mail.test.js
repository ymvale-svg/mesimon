'use strict';
/**
 * ✍️ "תנסח לי…" — ניסוח ישיר, בלי חיפוש במיילים (רעיון מסקירת הבוט, 09.12.26).
 * באג: "תנסח בבקשה לחוזה משפט כזה…" עבר דרך חיפוש בזיכרון המייל — איטי, ומושך מיילים לא קשורים לנוסח.
 * עכשיו: בקשת ניסוח הולכת ישר לסוכן, והמיילים נבדקים רק כשהעובד מפנה למייל מסוים ("למייל של…", "תענה ל…").
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Agents = require('../../../server/agents/agents');
const { MailAsk } = require('../../../server/mail');
const McpClient = require('../../../server/integrations/mcp-client');

boot();

function setup(t) {
  // הנתב של ה-AI מחליט "גם מיילים" — כמו בבאג
  Fakes.claude(t, (opts, kind) => kind === 'json'
    ? { agents: [], mail: true, keywords: [], clarify: '', simple: true }
    : { text: '<<<טיוטה>>>\nהקבלן יישא באחריות לכל נזק.\n<<<סוף טיוטה>>>', calls: [] });
  t.mock.method(McpClient, 'anthropicTools', async () => []); // בלי שרתי MCP בבדיקה
  t.mock.method(MailAsk, 'available', () => true);
  const mail = t.mock.method(MailAsk, 'ask', async () => ({ found: false, answer: '' }));
  const u = user({ role: 'employee' });
  return { mail, u, actor: { type: 'user', id: u.id, role: 'employee' } };
}

for (const q of ['תנסח בבקשה לחוזה משפט כזה: הקבלן אחראי לנזקים', 'נסח לי הודעה לעובדים על החג', 'תכתוב לי נוסח של בקשה להארכת מועד', 'אפשר ניסוח למשפט בחוזה על אחריות?']) {
  test(`בקשת ניסוח — בלי חיפוש במיילים: "${q}"`, async (t) => {
    const { mail, u, actor } = setup(t);
    const r = await Agents.ask(u, actor, q);
    assert.equal(mail.mock.callCount(), 0);
    assert.match(r.agent?.draft ?? '', /הקבלן/);
  });
}

for (const q of ['תנסח תשובה למייל של רונית מהעירייה', 'תנסח לי תשובה לספק לפי מה שהוא כתב במייל']) {
  test(`ניסוח שמפנה למייל — המיילים כן נבדקים: "${q}"`, async (t) => {
    const { mail, u, actor } = setup(t);
    await Agents.ask(u, actor, q);
    assert.equal(mail.mock.callCount(), 1);
  });
}

test('isDraftRequest — בקשות ניסוח, ולא שאלות', () => {
  const { isDraftRequest } = Agents._internal;
  assert.ok(isDraftRequest('תנסח בבקשה לחוזה משפט כזה'));
  assert.ok(isDraftRequest('ניסוח למשפט בחוזה'));
  assert.ok(!isDraftRequest('כמה מס רכישה על 2.4 מיליון?'));
  assert.ok(!isDraftRequest('מה לינור כתבה לי?'));
  assert.ok(!isDraftRequest('תנסח תשובה למייל של רונית'));
});
