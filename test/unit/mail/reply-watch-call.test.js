'use strict';
/**
 * 📞 "תתקשר אליי כשאיציק עונה, ותקריא לי את המייל" (‎ReplyWatch.callMe‎ / ‎announcement‎, ‎flowCallMe‎). Gmail — מזויף.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user: rawUser, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const ReplyWatch = require('../../../server/mail/reply-watch');
const Gmail = require('../../../server/integrations/gmail');
const Mime = require('../../../server/core/mime');
const Bot = require('../../../server/whatsapp/wa-bot');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});
D.setSetting('public_url', 'https://app.example.co.il');
const user = (o = {}) => rawUser({ full_name: 'דני כהן', role: 'employee', ...o });
const send = (u, text) => ReplyWatch.track(u.id, { threadId: `th-${text}`, to: `${text}@x.co`, toName: text, subject: `Re: הצעה ל${text}` }, {});

test('callMe — לפי השם שנאמר; בלי שם — המייל האחרון; אין מייל שמחכה — null', () => {
  const u = user();
  assert.equal(ReplyWatch.callMe(u.id, 'איציק'), null);
  send(u, 'איציק');
  send(u, 'משה');
  assert.equal(ReplyWatch.callMe(u.id, 'כשאיציק').to_name, 'איציק');
  assert.equal(ReplyWatch.callMe(u.id, '').to_name, 'משה');
  assert.deepEqual(D.all('SELECT to_name, callback FROM mail_reply_watch WHERE user_id = ? ORDER BY id', u.id).map((r) => r.callback), [1, 1]);
});

test('התשובה הגיעה — בהודעה קישור לשיחה; השיחה נפתחת בהקראת התשובה (רק לבעל המייל)', async (t) => {
  const u = user();
  send(u, 'איציק');
  ReplyWatch.callMe(u.id, 'איציק');
  t.mock.method(Gmail, 'handle', () => ({}));
  t.mock.method(Gmail, 'threadMeta', async () => [{ id: 'm2', labels: ['INBOX'], at: new Date(Date.now() + 60000), headers: { from: 'itzik@x.co' } }]);
  t.mock.method(Gmail, 'raw', async () => ({ raw: '' }));
  t.mock.method(Mime, 'parse', () => ({ from: { name: 'איציק לוי', address: 'itzik@x.co' }, newText: 'מאשר את ההצעה, נתחיל ביום ראשון.', attachments: [] }));
  const pushed = [];
  await ReplyWatch.tick({ may: (id) => id === u.id, push: async (id, m) => { pushed.push({ id, ...m }); } });
  assert.equal(pushed.length, 1);
  const row = D.get('SELECT * FROM mail_reply_watch WHERE user_id = ?', u.id);
  assert.match(pushed[0].text, /ביקשת שאתקשר/);
  assert.ok(pushed[0].text.includes(`https://app.example.co.il/call.html?about=reply-${row.id}`));
  const said = ReplyWatch.announcement(u.id, row.id);
  assert.match(said, /^איציק לוי ענה על המייל "הצעה לאיציק"\. הוא כתב: מאשר את ההצעה, נתחיל ביום ראשון\. רוצה לענות לו\?$/);
  assert.equal(ReplyWatch.announcement(user().id, row.id), null, 'עובד אחר — כלום');
});

test('בלי בקשה להתקשר — ההודעה הרגילה, בלי קישור', async (t) => {
  const u = user();
  send(u, 'רונית');
  t.mock.method(Gmail, 'handle', () => ({}));
  t.mock.method(Gmail, 'threadMeta', async () => [{ id: 'm3', labels: ['INBOX'], at: new Date(Date.now() + 60000), headers: { from: 'r@x.co' } }]);
  t.mock.method(Gmail, 'raw', async () => ({ raw: '' }));
  t.mock.method(Mime, 'parse', () => ({ from: { name: 'רונית' }, newText: 'תודה', attachments: [] }));
  const pushed = [];
  await ReplyWatch.tick({ may: (id) => id === u.id, push: async (id, m) => { pushed.push(m.text); } });
  assert.equal(pushed.length, 1);
  assert.doesNotMatch(pushed[0], /call\.html/);
});

test('בוט: "תתקשר אליי כשאיציק עונה" — ✅ ומסומן; בלי מייל שמחכה — הסבר; "תתקשר כש…" על משהו אחר — מה אפשר', async (t) => {
  const wa = Fakes.whatsapp(t);
  const u = user({ phone: '972504600001' });
  const say = async (text) => { await Bot.handleDirect({ phone: '972504600001', chatId: '972504600001@c.us', id: `m-${Math.random()}`, text, kind: 'textMessage' }); return wa.texts().at(-1); };
  assert.match(await say('תתקשר אליי כשאיציק עונה'), /לא מצאתי מייל ששלחת/);
  send(u, 'איציק');
  assert.match(await say('תתקשרי אליי כשאיציק עונה ותקריאי לי את המייל'), /^✅ כש\*איציק\* יענה על "הצעה לאיציק" — אתקשר ואקריא את התשובה\.$/);
  assert.equal(D.get('SELECT callback FROM mail_reply_watch WHERE user_id = ?', u.id).callback, 1);
  assert.match(await say('תתקשר אליי כשהמשלוח מגיע'), /כשמגיעה תשובה למייל ששלחת/);
});

test('בוט: מי שהשיחה הקולית לא פתוחה לו — הבקשה לא נתפסת כאן', async (t) => {
  Fakes.whatsapp(t);
  const Ports = require('../../../server/core/ports');
  t.after(Ports.provide('voiceCall', { allowed: () => false }));
  const Flows = require('../../../server/whatsapp/wa-flows');
  const u = user({ phone: '972504600002' });
  send(u, 'איציק');
  const r = await Flows.flowCallMe({ actor: u, dry: false, out: () => 'נתפס', t: 'תתקשר אליי כשאיציק עונה' });
  assert.equal(r, Flows.NEXT);
  assert.equal(D.get('SELECT callback FROM mail_reply_watch WHERE user_id = ?', u.id).callback, 0);
});

test('התשובה הגיעה וביקשו שאתקשר — מחייג בוואטסאפ עם ההקראה (‎voiceLine‎); בלי בקשה — לא', async (t) => {
  const Ports = require('../../../server/core/ports');
  const dialed = [];
  t.after(Ports.provide('voiceLine', { dialOut: async (phone, intro) => { dialed.push({ phone, intro }); return true; } }));
  const u = user({ phone: '972504600009' });
  send(u, 'איציק');
  send(u, 'רונית');
  ReplyWatch.callMe(u.id, 'איציק');
  t.mock.method(Gmail, 'handle', () => ({}));
  t.mock.method(Gmail, 'threadMeta', async () => [{ id: 'm9', labels: ['INBOX'], at: new Date(Date.now() + 60000), headers: { from: 'x@x.co' } }]);
  t.mock.method(Gmail, 'raw', async () => ({ raw: '' }));
  t.mock.method(Mime, 'parse', () => ({ from: { name: 'איציק' }, newText: 'מאשר', attachments: [] }));
  const pushed = [];
  await ReplyWatch.tick({ may: (id) => id === u.id, push: async (id, m) => { pushed.push(m.text); } });
  assert.equal(pushed.length, 2);
  assert.equal(dialed.length, 1, 'רק על המייל שביקשו');
  assert.equal(dialed[0].phone, '972504600009');
  assert.match(dialed[0].intro, /^איציק ענה על המייל "הצעה לאיציק"\. הוא כתב: מאשר\./);
  assert.match(pushed.find((x) => /איציק/.test(x)), /מתקשר עכשיו בוואטסאפ/);
});
