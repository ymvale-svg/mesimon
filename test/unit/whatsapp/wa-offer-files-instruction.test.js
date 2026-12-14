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

test('אחרי ההצעה — "לא" לקבלת סחורה: הקבצים לא יוצאים לשום מקום', async (t) => {
  const { wa, u } = setup(t);
  await say(u.phone, '', PDF('c.pdf'));
  await say(u.phone, 'לא ❌');
  await settle();
  assert.equal(toInstinct(wa).length, 0);
  assert.equal(Instinct.peekFile(u.id), null);
});
