'use strict';
/**
 * 📎 קבצים שקיבלו "לקלוט כקבלת סחורה?" ואחריהם הוראה על הקבצים (סקירה 7.12.26): עובד שלח שני קבצים, הבוט הציע
 * קבלת סחורה, והעובד כתב "לייצר קובץ אחד ללא כפיליות". ההצעה ירדה — והקבצים איתה: ה-AI ענה "איזה קובץ לאחד?
 * צרף אותו כאן". עכשיו הקבצים של ההצעה זמינים לבקשה שאחריה, ושניהם יוצאים לאינסטינקט (אחרי אישור, כמו כל קובץ).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const WhatsApp = require('../../../server/integrations/whatsapp');
const Speech = require('../../../server/integrations/speech');
const Bot = require('../../../server/whatsapp/wa-bot');
const Instinct = require('../../../server/whatsapp/instinct');
const WaActions = require('../../../server/whatsapp/wa-actions');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});
D.setSetting('instinct_provider', 'instinct');

const IN_CHAT = '16508702892@c.us';
let seq = 0;
const say = (phone, text, extra = {}) => Bot._internal.handleDirect({ phone, chatId: `${phone}@c.us`, text, id: `of${++seq}`, ...extra });
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); };
const toInstinct = (wa) => wa.calls.filter((c) => c.body?.chatId === IN_CHAT);

let n = 0;
function setup(t, { intent = 'other' } = {}) {
  Instinct._internal.reset();
  D.run('DELETE FROM instinct_requests');
  t.mock.method(console, 'error', () => {});
  const wa = Fakes.whatsapp(t);
  Fakes.priority(t);
  t.mock.method(WhatsApp, 'download', async () => Buffer.alloc(3000, 1));
  t.mock.method(Speech, 'download', async () => ({ buf: Buffer.alloc(3000, 1), mime: 'application/pdf' }));
  Fakes.claude(t, (opts) => {
    const keys = Object.keys(opts.schema?.properties ?? {});
    if (keys.includes('identifying')) return { identifying: false, what: '' };
    if (keys.includes('request_id')) return { request_id: 0, asks_for_info: false, reason: '' };
    if (keys.includes('document')) return { document: true, what: 'מסמך' };
    return { intent, request: '', ready: true, reply: 'לא בטוח שהבנתי 🙂 איזה קובץ לאחד? צרף אותו כאן.' };
  });
  const real = WaActions.allowed;
  t.mock.method(WaActions, 'allowed', (actor, key) => (key === 'goods_receipt' ? true : real(actor, key)));
  const u = user({ full_name: `שולח קבצים ${++n}`, role: 'admin', phone: `9725072${String(n).padStart(5, '0')}` });
  D.setSetting('instinct_users', [...WaActions.instinctPilot(), u.id]);
  Bot._internal.saveChat(u.id, { ...Bot._internal.chatOf(u.id), greetedOn: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jerusalem' }) });
  return { wa, u };
}

const PDF = (name) => ({ kind: 'documentMessage', file: { url: `https://x/${name}`, mime: 'application/pdf', name } });

test('שני קבצים ← "לקלוט כקבלת סחורה?" ← "לייצר קובץ אחד ללא כפיליות" — שני הקבצים יוצאים לאינסטינקט (אחרי אישור)', async (t) => {
  const { wa, u } = setup(t);
  await say(u.phone, '', PDF('a.pdf'));
  await say(u.phone, '', PDF('b.pdf'));
  assert.match(wa.texts().join('\n'), /קבלת סחורה/, 'הבוט הציע קבלת סחורה');
  wa.clear();
  await say(u.phone, 'לייצר קובץ אחד ללא כפיליות');
  await settle();
  assert.doesNotMatch(wa.texts().join('\n'), /צרף אותו/, 'הקבצים לא אבדו');
  if (!toInstinct(wa).length) {
    assert.match(wa.texts().join('\n'), /לשלוח את 2 הקבצים לאינסטינקט/);
    await say(u.phone, 'כן');
    await settle();
  }
  const out = toInstinct(wa).filter((c) => c.method === 'sendFileByUrl');
  assert.deepEqual(out.map((c) => c.body.urlFile), ['https://x/a.pdf', 'https://x/b.pdf'], 'שני הקבצים, לפי הסדר');
  assert.match(out[0].body.caption, /קובץ אחד ללא כפיליות/);
});

test('אחרי ההצעה — "לא" לקבלת סחורה: הקבצים לא יוצאים לשום מקום (אבל נשארים לבקשה שאחריה)', async (t) => {
  const { wa, u } = setup(t);
  await say(u.phone, '', PDF('c.pdf'));
  await say(u.phone, 'לא ❌');
  await settle();
  assert.equal(toInstinct(wa).length, 0);
  assert.equal(Instinct.peekFile(u.id)?.url, 'https://x/c.pdf');
});

// סקירה 17.12.26: PDF מועבר ← "לקלוט כקבלת סחורה?" ← "לא" ← "פרק לי את המחירון הזה לאקסל". הבוט ענה "לא צורף קובץ"
test('"לא" לקבלת סחורה ← "פרק לי את המחירון הזה לאקסל" — הקובץ יוצא עם הבקשה (אחרי אישור)', async (t) => {
  const { wa, u } = setup(t);
  await say(u.phone, '', { ...PDF('אשל כולל.pdf'), forwarded: true });   // הכיתוב = שם הקובץ ← ריק (‎receiveOne‎)
  assert.match(wa.texts().join('\n'), /קבלת סחורה/);
  await say(u.phone, 'לא ❌');
  wa.clear();
  await say(u.phone, 'פרק לי את המחירון הזה לאקסל עם עמודות מק"ט יחידת מידה ומחיר');
  await settle();
  assert.doesNotMatch(wa.texts().join('\n'), /צרף/, 'הקובץ לא אבד');
  if (!toInstinct(wa).length) {
    assert.match(wa.texts().join('\n'), /לשלוח את הקובץ לאינסטינקט/);
    await say(u.phone, 'כן');
    await settle();
  }
  const out = toInstinct(wa).filter((c) => c.method === 'sendFileByUrl');
  assert.deepEqual(out.map((c) => c.body.urlFile), ['https://x/אשל כולל.pdf']);
  assert.match(out[0].body.caption, /מחירון/);
});

test('ציטוט של קובץ ששלחו קודם, עם הוראה — הקובץ יוצא עם ההוראה', async (t) => {
  const { wa, u } = setup(t);
  await say(u.phone, '', { ...PDF('d.pdf'), id: 'file-d' });
  await say(u.phone, 'לא ❌');
  Instinct._internal.reset();   // עבר זמן — הקובץ כבר לא "ממתין"
  wa.clear();
  await say(u.phone, 'תפרק אותו לאקסל\n(בתגובה ל: "d.pdf")', { replyTo: { id: 'file-d', button: false } });
  await settle();
  const out = toInstinct(wa).filter((c) => c.method === 'sendFileByUrl');
  assert.deepEqual(out.map((c) => c.body.urlFile), ['https://x/d.pdf']);
  assert.match(out[0].body.caption, /לאקסל/);
});

test('ציטוט של קובץ עם "." — הבוט שואל מה לעשות, והתשובה יוצאת עם הקובץ (לא "הקובץ לא הגיע")', async (t) => {
  const { wa, u } = setup(t);
  await say(u.phone, '', { ...PDF('e.pdf'), id: 'file-e' });
  await say(u.phone, 'לא ❌');
  Instinct._internal.reset();
  wa.clear();
  await say(u.phone, '.\n(בתגובה ל: "e.pdf")', { replyTo: { id: 'file-e', button: false } });
  assert.match(wa.texts().join('\n'), /קיבלתי את הקובץ 📎 מה לעשות איתו/);
  assert.equal(toInstinct(wa).length, 0, 'עוד לא יצא');
  await say(u.phone, 'פרק לאקסל עם מחירים');
  await settle();
  const out = toInstinct(wa).filter((c) => c.method === 'sendFileByUrl');
  assert.deepEqual(out.map((c) => c.body.urlFile), ['https://x/e.pdf']);
});

test('ציטוט של הודעה שאינה קובץ — לא מביא קובץ', async (t) => {
  const { wa, u } = setup(t);
  await say(u.phone, '.\n(בתגובה ל: "משהו")', { replyTo: { id: 'not-a-file', button: false } });
  await settle();
  assert.equal(toInstinct(wa).length, 0);
  assert.equal(Instinct.peekFile(u.id), null);
});

// יומן 16.12.26: אלבום של שתי תמונות — "כתבו לי בטקסט 🙏" על הודעת האלבום, ואז ההצעה על התמונות
test('אלבום — אין "כתבו לי בטקסט" על הודעת הפתיחה (התמונות מגיעות בנפרד)', async (t) => {
  const { wa, u } = setup(t);
  await say(u.phone, '', { kind: 'albumMessage' });
  assert.doesNotMatch(wa.texts().join('\n'), /כתבו לי בטקסט/);
});
