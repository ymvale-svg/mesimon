'use strict';
/**
 * 📅 יומן לא מחובר (סקירה 16.12.26): "ישיבת סטטוס בדק" ← היומן נכשל כי תיבת ה-Gmail לא מחוברת, והבוט ענה
 * "נסו שוב בעוד כמה דקות" — ניסיון חוזר לא יעזור. עכשיו: אומר שהיומן לא מחובר ואיך מחברים, בלי כתובת המייל.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user, D } = require('../../helpers/db');
boot();
const Auth = require('../../../server/core/auth');
const { CalendarChat } = require('../../../server/meetings');
const Bot = require('../../../server/whatsapp/wa-bot');

D.setSetting('wa_actions', {});
Bot.init({
  createTask: () => 1, listProjectsFor: () => [], newTaskProjects: () => [], assignableUserIds: () => [], assignBlockReason: () => '', taskTemplates: () => [],
  tasks: { myTasks: () => [], myOpen: () => [], projectTasks: () => [], canSee: () => true, complete: () => {}, comment: () => {} },
  mail: {}
});

async function ask(t, err) {
  t.mock.method(CalendarChat, 'isAbout', () => true);
  t.mock.method(CalendarChat, 'answer', async () => { throw err; });
  const u = user();
  const state = { ...Bot._internal.chatOf(u.id), greetedOn: new Date().toISOString().slice(0, 10) };
  return Bot._internal.converse(u, Auth.loadActor('user', u.id), 'ישיבת סטטוס בדק', state);
}

test('📅 תיבת ה-Gmail לא מחוברת — "היומן לא מחובר" ואיך מחברים, לא "נסו שוב", ובלי כתובת המייל', async (t) => {
  const r = await ask(t, new Error('תיבת ה-Gmail worker@example.com אינה מחוברת'));
  assert.match(r.reply, /לא מחובר/);
  assert.match(r.reply, /החשבון שלי/);
  assert.doesNotMatch(r.reply, /נסו שוב/);
  assert.doesNotMatch(r.reply, /@/);
});

test('📅 תקלה רגעית ביומן — עדיין "נסו שוב"', async (t) => {
  const r = await ask(t, new Error('fetch failed'));
  assert.match(r.reply, /נסו שוב/);
});
