'use strict';
/**
 * 🎓 לימוד משיחות קוליות (‎voice-review.js‎): סימני אי-הבנה, לקח אישי — מיד לשיחה הבאה, לקח כללי — PR (‎GitHub‎ מזויף).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, user: rawUser, D } = require('../../helpers/db');
const Fakes = require('../../fakes');
const Bot = require('../../../server/whatsapp/wa-bot');
const Call = require('../../../server/whatsapp/wa-call');
const Review = require('../../../server/whatsapp/voice-review');
const GitHub = require('../../../server/integrations/github');

boot();
Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
D.setSetting('wa_actions', {});
D.setSetting('voice_call_users', '*');
const user = (o = {}) => rawUser({ full_name: 'דני כהן', role: 'employee', ...o });

test('signals — תיקון ("לא הבנת"), חזרה על אותו משפט, תקלה וניתוק; שיחה חלקה — כלום', () => {
  assert.deepEqual(Review.signals([{ who: 'user', text: 'המשימות שלי' }, { who: 'bot', text: 'אין לך משימות פתוחות.' }, { who: 'user', text: 'זהו, תודה' }], 'העובד נפרד'), []);
  const s = Review.signals([
    { who: 'user', text: 'דרישת רכש למבואות חיפה חמישה פטישים' },
    { who: 'voice', text: 'יש שתי אפשרויות: רק המזוהים או לחכות' },
    { who: 'user', text: 'לא הבנת, אמרתי דרישת רכש למבואות חיפה חמישה פטישים' },
    { who: 'bot', text: 'משהו השתבש אצלי. אפשר לנסות שוב?' }
  ], 'החיבור ל-OpenAI נפל ולא חזר');
  assert.deepEqual([...new Set(s.map((x) => x.type))].sort(), ['correction', 'dropped', 'failure', 'repeat']);
});

test('withLessons — סעיף "לקחים משיחות" בסוף הסקיל, בלי כפולים', () => {
  const a = Review.withLessons('# סקיל\n\nטקסט', [{ lesson: 'טיוטא — קודם משקפים', why: 'x' }]);
  assert.match(a, /## לקחים משיחות[\s\S]*- טיוטא — קודם משקפים\n$/);
  const b = Review.withLessons(a, [{ lesson: 'טיוטא — קודם משקפים', why: 'x' }, { lesson: 'מספרים — כמו שנאמרו', why: 'y' }]);
  assert.equal(b.match(/טיוטא — קודם משקפים/g).length, 1);
  assert.match(b, /- מספרים — כמו שנאמרו\n$/);
  assert.equal(Review.withLessons(b, [{ lesson: 'מספרים — כמו שנאמרו', why: '' }]), b, 'אין חדש — אותו טקסט (בלי commit)');
});

test('שיחה עם אי-הבנה — לקח אישי נכנס מיד לשיחה הבאה; לקח כללי — PR; הכל ביומן', async (t) => {
  Fakes.whatsapp(t);
  const ai = Fakes.claude(t, (opts) => (opts.feature === 'bot.call_review'
    ? { personal: ['אומר "המצויים" כשהוא מתכוון ל"המזוהים"'], global: [{ lesson: 'טיוטא — קודם משקפים מה הובן, ואז השאלה', why: 'הקול קפץ לבחירה עתידית' }] }
    : {}));
  D.setSetting('voice_review_repo', 'acme/repo');
  t.mock.method(GitHub, 'isEnabled', () => true);
  const prs = [];
  t.mock.method(GitHub, 'proposeFileChange', async (o) => { prs.push({ ...o, after: o.edit('# סקיל\n') }); return { url: 'https://github.com/acme/repo/pull/7' }; });
  const u = user({ phone: '972504500001' });
  const { call } = Call.open('0504500001');
  Call.heard(call, 'user', 'רק המצויים');
  Call.heard(call, 'voice', 'הדרישה נפתחה');
  Call.heard(call, 'user', 'לא הבנת אותי, אמרתי רק המצויים');
  await Call.end(call, { reason: 'העובד ניתק' });
  const r = await call.reviewed;
  assert.equal(ai.calls.filter((c) => c.opts.feature === 'bot.call_review').length, 1);
  const prompt = ai.calls.find((c) => c.opts.feature === 'bot.call_review').opts.content[0].text;
  assert.match(prompt, /העובד: לא הבנת אותי/);
  assert.match(prompt, /הקול: הדרישה נפתחה/);
  assert.deepEqual(D.userPrefs(u.id).callLessons, ['אומר "המצויים" כשהוא מתכוון ל"המזוהים"']);
  assert.equal(r.prUrl, 'https://github.com/acme/repo/pull/7');
  assert.equal(prs[0].path, 'server/ai/skills/whatsapp-chat.md');
  assert.match(prs[0].after, /- טיוטא — קודם משקפים מה הובן, ואז השאלה/);
  const row = D.get('SELECT * FROM voice_call_reviews WHERE user_id = ?', u.id);
  assert.equal(row.pr_url, r.prUrl);
  assert.match(row.flags, /correction/);
  // השיחה הבאה — הלקח בהנחיות
  const next = Call.open('0504500001');
  assert.match(Call.realtimeSession(next.call).instructions, /## מה למדתי מהשיחות הקודמות[\s\S]*המצויים/);
  await Call.end(next.call);
});

test('שיחה חלקה — בלי AI ובלי יומן; כבוי בהגדרה — כלום', async (t) => {
  Fakes.whatsapp(t);
  const ai = Fakes.claude(t, () => ({ personal: ['x'], global: [] }));
  const u = user({ phone: '972504500002' });
  const { call } = Call.open('0504500002');
  Call.heard(call, 'user', 'המשימות שלי');
  await Call.end(call, { reason: 'העובד נפרד' });
  assert.equal(await call.reviewed, null);
  const c2 = Call.open('0504500002');
  Call.heard(c2.call, 'user', 'לא הבנת אותי');
  D.setSetting('voice_call_review', false);
  t.after(() => D.setSetting('voice_call_review', true));
  await Call.end(c2.call);
  assert.equal(await c2.call.reviewed, null);
  assert.equal(ai.calls.filter((c) => c.opts.feature === 'bot.call_review').length, 0);
  assert.equal(D.get('SELECT COUNT(*) AS n FROM voice_call_reviews WHERE user_id = ?', u.id).n, 0);
});

test('בלי GitHub — הלקח האישי נשמר, הכללי נשאר ביומן בלי PR', async (t) => {
  Fakes.whatsapp(t);
  Fakes.claude(t, () => ({ personal: ['מדבר מהר'], global: [{ lesson: 'כלל', why: 'סיבה' }] }));
  const u = user({ phone: '972504500003' });
  const { call } = Call.open('0504500003');
  Call.heard(call, 'user', 'לא שמעת מה אמרתי');
  await Call.end(call);
  const r = await call.reviewed;
  assert.equal(r.prUrl, '');
  assert.deepEqual(D.userPrefs(u.id).callLessons, ['מדבר מהר']);
  assert.match(D.get('SELECT global FROM voice_call_reviews WHERE user_id = ?', u.id).global, /כלל/);
});

test('🔒 לקח כללי ל-GitHub — בלי טלפון, מייל וסכום (mask), גם כשה-AI השאיר אותם', async (t) => {
  Fakes.whatsapp(t);
  Fakes.claude(t, (opts) => (opts.feature === 'bot.call_review'
    ? { personal: [], global: [{ lesson: 'כשאומרים 0521234567 או dana@acme.co.il — לחפש איש קשר', why: 'ביקש העברה של ₪12,500 ולא הובן' }] }
    : {}));
  D.setSetting('voice_review_repo', 'acme/repo');
  t.mock.method(GitHub, 'isEnabled', () => true);
  const prs = [];
  t.mock.method(GitHub, 'proposeFileChange', async (o) => { prs.push({ ...o, after: o.edit('# סקיל\n') }); return { url: 'https://github.com/acme/repo/pull/8' }; });
  user({ phone: '972504500003' });
  const { call } = Call.open('0504500003');
  Call.heard(call, 'user', 'לא הבנת אותי');
  await Call.end(call, { reason: 'העובד ניתק' });
  await call.reviewed;
  assert.equal(prs.length, 1);
  for (const s of [prs[0].after, prs[0].message, prs[0].body]) {
    assert.doesNotMatch(s, /0521234567|dana@acme|12,500/);
  }
  assert.match(prs[0].after, /\[טלפון\]/);
});
