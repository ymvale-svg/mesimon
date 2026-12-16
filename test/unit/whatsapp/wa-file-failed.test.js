'use strict';
/**
 * 📄 קובץ שלא עבר בוואטסאפ גם אחרי הניסיונות החוזרים (סקירה 14.12.26) — העובד מקבל משפט אחד, ולא נשאר בלי
 * הקובץ ובלי הסבר; הפרטים הטכניים — התראה למנהלי המערכת.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');
const { Whatsapp: WhatsApp } = require('../../../server/integrations');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });

const texts = (wa) => wa.texts();

test('הקובץ לא נשלח — העובד מקבל הסבר קצר, והמנהלים התראה עם הפרטים', async (t) => {
  const wa = Fakes.whatsapp(t);
  t.mock.method(WhatsApp, 'sendFile', async () => { throw new Error('The operation was aborted due to timeout'); });
  const admin = user({ role: 'superadmin' });
  const worker = user();
  await Bot._internal.sendFiles('972500000001@c.us', [{ buf: Buffer.from('x'), fileName: 'GR26000999-טיוטא.pdf' }], { user: worker, base: { userId: worker.id }, action: 'goods_receipt' });
  const out = texts(wa).join('\n');
  assert.match(out, /GR26000999-טיוטא\.pdf/);
  assert.match(out, /לא עבר בוואטסאפ/);
  assert.doesNotMatch(out, /timeout|aborted/i, 'לעובד — בלי פרטים טכניים');
  const n = D.all("SELECT title, body FROM notifications WHERE target_id = ? AND title LIKE '%קובץ%'", admin.id);
  assert.equal(n.length, 1);
  assert.match(n[0].body, /timeout/);
});

test('יש הודעה חלופית (הקראה) — היא נשלחת במקום ההסבר הכללי', async (t) => {
  const wa = Fakes.whatsapp(t);
  t.mock.method(WhatsApp, 'sendFile', async () => { throw new Error('boom'); });
  const worker = user();
  await Bot._internal.sendFiles('972500000001@c.us', [{ buf: Buffer.from('x'), fileName: 'a.ogg' }], { user: worker, base: { userId: worker.id }, action: 'read_aloud', fallback: 'ההקראה לא זמינה כרגע' });
  const out = texts(wa);
  assert.ok(out.includes('ההקראה לא זמינה כרגע'));
  assert.ok(!out.some((x) => /לא עבר בוואטסאפ/.test(x)));
});

test('הקובץ נשלח — בלי הודעה ובלי התראה', async (t) => {
  const wa = Fakes.whatsapp(t);
  const worker = user();
  await Bot._internal.sendFiles('972500000001@c.us', [{ buf: Buffer.from('x'), fileName: 'ok.pdf' }], { user: worker, base: { userId: worker.id }, action: 'x' });
  assert.equal(wa.calls.filter((c) => c.method === 'sendFile').length, 1);
  assert.equal(texts(wa).length, 0);
});

test('🌐 ההתראה למנהלים אומרת לאיזה שרת עלה הקובץ — בלי המפתח של ה-Instance', async (t) => {
  Fakes.whatsapp(t);
  t.mock.method(WhatsApp, 'sendFile', async () => { throw Object.assign(new Error('The operation was aborted due to timeout'), { host: '7105.media.greenapi.com' }); });
  const admin = user({ role: 'superadmin' });
  const worker = user();
  await Bot._internal.sendFiles('972500000001@c.us', [{ buf: Buffer.from('x'), fileName: 'host.pdf' }], { user: worker, base: { userId: worker.id }, action: 'goods_receipt' });
  const n = D.get("SELECT body FROM notifications WHERE target_id = ? AND body LIKE '%host.pdf%'", admin.id);
  assert.match(n.body, /שרת: 7105\.media\.greenapi\.com/);
  assert.doesNotMatch(n.body, /tok/);
});
