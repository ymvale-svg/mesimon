'use strict';
/**
 * 🛒 מידע על מוצר אינו פנייה לספקים (סקירה 16.12.26): "שלח לי תמונה של Brother PT-P910BT ומה המאפיינים שלה והצעות מחיר
 * מאמזון" נפתח כפנייה לספקים ("כמה יחידות צריך?", חיפוש ספקים בישראל) — והתשובה על המוצר לא הגיעה. תמונה, מאפיינים
 * ומחיר באתר / ברשת — לעוזר הכללי, עם הבקשה כמו שהיא. פנייה לספקים — רק כשמבקשים הצעות מספקים.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');
const Instinct = require('../../../server/whatsapp/instinct');
const WaActions = require('../../../server/whatsapp/wa-actions');
const RFQ = require('../../../server/priority/rfq');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});
D.setSetting('instinct_provider', 'instinct');

const IN_CHAT = '16508702892@c.us';
const ASK = 'שלח לי תמונה של Brother PT-P910BT ומה המאפיינים שלה והצעות מחיר מאמזון';
let seq = 0;
const say = (phone, text) => Bot._internal.handleDirect({ phone, chatId: `${phone}@c.us`, text, id: `pi${++seq}` });
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };

test('isRequest — מידע ומחיר של מוצר באתר / ברשת: לא פנייה לספקים', () => {
  for (const t of [ASK, 'תביא לי הצעות מחיר מאמזון למדפסת מדבקות', 'תמצא לי הצעות מחיר ברשת לרחפן DJI Mini 4',
    'תשלח לי הצעות מחיר מהאתר של KSP למסך 27 אינץ\'']) assert.ok(!RFQ.isRequest(t), t);
});

test('isRequest — בקשה מספקים נשארת פנייה לספקים', () => {
  for (const t of ['תבקש הצעות מחיר מספקים למדפסת מדבקות', 'תפנה לספקים להצעת מחיר על 30 שקי מלט',
    'צריך הצעות מחיר לפיגומים', 'תבקש הצעת מחיר מ-3 ספקים על מזגן']) assert.ok(RFQ.isRequest(t), t);
});

test('בבוט: "תמונה, מאפיינים והצעות מחיר מאמזון" — לעוזר הכללי עם הבקשה, לא "כמה יחידות צריך?"', async (t) => {
  Instinct._internal.reset();
  D.run('DELETE FROM instinct_requests');
  t.mock.method(console, 'error', () => {});
  const wa = Fakes.whatsapp(t);
  Fakes.priority(t);
  Fakes.claude(t, (opts) => {
    const keys = Object.keys(opts.schema?.properties ?? {});
    if (keys.includes('identifying')) return { identifying: false, what: '' };
    if (keys.includes('request_id')) return { request_id: 0, asks_for_info: false, reason: '' };
    return { intent: 'instinct', request: ASK, ready: true, reply: '' };
  });
  const u = user({ full_name: 'מבקש מידע על מוצר', role: 'admin', phone: '972507300001' });
  D.setSetting('instinct_users', [...WaActions.instinctPilot(), u.id]);
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), greetedOn: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }) });
  await say(u.phone, ASK);
  await settle();
  assert.doesNotMatch(wa.texts().join('\n'), /כמה יחידות/);
  const out = wa.calls.filter((c) => c.body?.chatId === IN_CHAT).map((c) => c.body.message || '').join('\n');
  assert.match(out, /PT-P910BT/, 'הבקשה יצאה לעוזר הכללי');
  assert.equal(D.get('SELECT COUNT(*) AS n FROM rfq WHERE user_id = ?', u.id).n, 0, 'לא נפתחה פנייה לספקים');
});
