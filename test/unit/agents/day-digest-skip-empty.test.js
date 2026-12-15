'use strict';
/**
 * ☀️ סיכום בוקר ריק (סקירה 9.12.26): עובדת קיבלה "☀️ בוקר טוב, אין היום שום דבר דחוף" וכתבה
 * "לא רוצה לקבל עדכון יומי אם אין לי שום דבר היום" — והבוט ענה שאינו יכול לשנות את זה מכאן.
 * עכשיו: פקודה בבוט ← ‎botPrefs.digestSkipEmpty‎ (בוקר בלי כלום — בלי הודעה); "תחזיר את העדכון היומי" — חוזר.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
const DayDigest = require('../../../server/agents/day-digest');

boot();

const prefs = (id) => D.userPrefs(id)?.botPrefs ?? {};

test('command — "לא רוצה לקבל עדכון יומי אם אין לי שום דבר היום" ← בלי סיכום בוקר ריק', () => {
  const u = user({ role: 'employee' });
  const r = DayDigest.command(u.id, 'לא רוצה לקבל עדכון יומי אם אין לי שום דבר היום');
  assert.ok(r, 'זוהתה כפקודה');
  assert.match(r.text, /תחזיר את העדכון היומי/, 'אומר איך להחזיר');
  assert.equal(prefs(u.id).digestSkipEmpty, true);
  assert.notEqual(prefs(u.id).dayDigest, false, 'בימים עם משהו — ממשיך לקבל');
});

test('command — עוד ניסוחים לבוקר ריק', () => {
  for (const s of ['בלי עדכון בוקר כשאין לי משהו', 'אל תשלח לי סיכום בוקר כשאין כלום', 'לא צריך עדכון יומי כשאין כלום']) {
    const u = user({ role: 'employee' });
    assert.ok(DayDigest.command(u.id, s), s);
    assert.equal(prefs(u.id).digestSkipEmpty, true, s);
  }
});

test('command — "בלי עדכון יומי בכלל" ← כבוי (ההגדרה הקיימת dayDigest)', () => {
  const u = user({ role: 'employee' });
  const r = DayDigest.command(u.id, 'לא רוצה עדכון יומי בכלל');
  assert.ok(r);
  assert.equal(prefs(u.id).dayDigest, false);
});

test('command — "תחזיר את העדכון היומי" מחזיר הכול', () => {
  const u = user({ role: 'employee' });
  D.setUserPref(u.id, 'botPrefs', { dayDigest: false, digestSkipEmpty: true, tips: false });
  const r = DayDigest.command(u.id, 'תחזיר את העדכון היומי');
  assert.ok(r);
  assert.equal(prefs(u.id).dayDigest, true);
  assert.equal(prefs(u.id).digestSkipEmpty, false);
  assert.equal(prefs(u.id).tips, false, 'שאר ההעדפות נשמרות');
});

test('command — לא פקודה: "מה העדכון היומי?", "תשלח לי עדכון על הפרויקט"', () => {
  const u = user({ role: 'employee' });
  for (const s of ['מה העדכון היומי?', 'תשלח לי עדכון על הפרויקט', 'אין לי זמן היום']) assert.equal(DayDigest.command(u.id, s), null, s);
});

test('morning — digestSkipEmpty: יום בלי כלום ← בלי הודעה; בלי ההגדרה ← "אין היום שום דבר דחוף"', async () => {
  const a = user({ role: 'employee' });
  const b = user({ role: 'employee' });
  D.setUserPref(b.id, 'botPrefs', { digestSkipEmpty: true });
  const ma = await DayDigest.morning(a.id);
  assert.match(ma.text, /אין היום שום דבר דחוף/);
  assert.equal(await DayDigest.morning(b.id), null);
});

test('בבוט: "לא רוצה לקבל עדכון יומי אם אין לי שום דבר היום" — נקבע בלי AI, ולא "אני לא יכול לשנות מכאן"', async (t) => {
  const Fakes = require('../../fakes');
  const Auth = require('../../../server/core/auth');
  const Bot = require('../../../server/whatsapp/wa-bot');
  const ai = Fakes.claude(t, () => ({ intent: 'other', reply: 'אני לא יכול לשנות את הגדרות העדכון היומי מכאן.' }));
  const u = user({ role: 'employee' });
  const r = await Bot._internal.converse(u, Auth.loadActor('user', u.id), 'לא רוצה לקבל עדכון יומי אם אין לי שום דבר היום', { ...Bot._internal.chatOf(u.id), draft: null, awaiting: false });
  assert.match(r.reply, /ביום שאין בו כלום לא אשלח/);
  assert.equal(prefs(u.id).digestSkipEmpty, true);
  assert.equal(ai.calls.length, 0, 'בלי AI');
});

// סקירה 14.12.26: "היי, כשאין משהו דחוף אני לא צריכה הודעה על זה. תודה." (בהקלטה) נענה "כתבי לי בדיוק: 'לא רוצה עדכון יומי…'".
// הבקשה ברורה — התנאי קודם ("כשאין…"), והבקשה אחריו ("לא צריכה הודעה") — מבצעים, בלי לדרוש ניסוח מדויק.
test('command — ניסוח חופשי: התנאי קודם, הבקשה אחריו (גם מהקלטה)', () => {
  for (const s of [
    'היי, כשאין משהו דחוף אני לא צריכה הודעה על זה. תודה.',
    'כשאין כלום לא צריך הודעה',
    'אם אין לי כלום היום אל תשלח לי הודעה',
    'אל תשלחי לי הודעת בוקר כשאין כלום',
    'לא צריך עדכון אם אין כלום'
  ]) {
    const u = user({ role: 'employee' });
    const r = DayDigest.command(u.id, s);
    assert.ok(r, s);
    assert.match(r.text, /ביום שאין בו כלום לא אשלח עדכון בוקר/, `${s} — אומר בדיוק מה הוגדר`);
    assert.equal(prefs(u.id).digestSkipEmpty, true, s);
    assert.notEqual(prefs(u.id).dayDigest, false, s);
  }
});

test('command — ניסוח חופשי: לא פקודה כשאין בקשה על הודעה', () => {
  const u = user({ role: 'employee' });
  for (const s of ['כשאין משהו דחוף אני עובדת על הדוח', 'אין לי כלום להוסיף', 'כשאין כלום — מה עושים עם ההודעה של גולן?', 'אם אין לי הודעה ממנו עד מחר תזכיר לי']) {
    assert.equal(DayDigest.command(u.id, s), null, s);
  }
});

test('בבוט: "היי, כשאין משהו דחוף אני לא צריכה הודעה על זה. תודה." — נקבע בלי AI, ולא "כתבי לי בדיוק…"', async (t) => {
  const Fakes = require('../../fakes');
  const Auth = require('../../../server/core/auth');
  const Bot = require('../../../server/whatsapp/wa-bot');
  const ai = Fakes.claude(t, () => ({ intent: 'other', reply: 'כתבי לי בדיוק: "לא רוצה עדכון יומי כשאין לי כלום".' }));
  const u = user({ role: 'employee' });
  const r = await Bot._internal.converse(u, Auth.loadActor('user', u.id), 'היי, כשאין משהו דחוף אני לא צריכה הודעה על זה. תודה.', { ...Bot._internal.chatOf(u.id), draft: null, awaiting: false });
  assert.match(r.reply, /ביום שאין בו כלום לא אשלח עדכון בוקר/);
  assert.doesNotMatch(r.reply, /בדיוק/);
  assert.equal(prefs(u.id).digestSkipEmpty, true);
  assert.equal(ai.calls.length, 0, 'בלי AI');
});
