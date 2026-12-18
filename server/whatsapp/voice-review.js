'use strict';
/**
 * 🎓 לימוד משיחות קוליות (17.12.26, ישראל: "סקיל שכל הזמן בודק את השיחות, את היומן, ומשפר באופן אוטומטי את מה שהוא לא
 * הבין… שפעם הבאה מיד ישפר, יפתח PR"). ‎"אפיון — שיחה קולית עם הבוט.md"‎.
 *
 * בסוף כל שיחה: ‎signals‎ מחפש סימני אי-הבנה בתמליל (תיקון / "לא הבנת", חזרה על אותו משפט, תקלה, ניתוק). יש — ה-AI
 * (‎server/ai/skills/voice-review.md‎) עובר על השיחה:
 *   • לקח אישי — נשמר לעובד (‎callLessons‎) ונכנס מיד להנחיות של השיחה הבאה שלו (‎realtimeSession‎);
 *   • לקח כללי — PR לסקיל של הקול (‎whatsapp-chat.md‎, סעיף "לקחים משיחות"), PR אחד ליום; המיזוג — של אדם.
 * היומן (‎voice_call_reviews‎) — 30 יום.
 */
const fs = require('node:fs');
const D = require('../core').Db;
const Paths = require('../core').Paths;
const Claude = require('../integrations').Claude;
const GitHub = require('../integrations').GitHub;
const { mask } = require('./bot-review');

const SKILL = Paths.skill('voice-review.md');
const TARGET = 'server/ai/skills/whatsapp-chat.md';
const SECTION = '## לקחים משיחות';
const KEEP_DAYS = 30;
const MAX_PERSONAL = 12;

const WHO = { user: 'העובד', voice: 'הקול', to_bot: 'לבוט', bot: 'הבוט', note: '' };

// "לא הבנת", "אמרתי ש…", "לא זה", "התכוונתי" — העובד מתקן
const CORRECTION = /(?:^|\s)(?:לא הבנת|לא הבנתם|לא שמעת|לא שומע|לא אמרתי|אמרתי לך|אמרתי ש|אמרתי כבר|לא נכון|טעית|טעות|לא זה|לא לזה|התכוונתי|למה אתה|למה את|מה אתה עושה|מה את עושה|מה זה|שוב אתה|עוד פעם|כבר אמרתי|תקשיב|תקשיבי)(?=$|[\s.,!?])/;
const FAILURE = /משהו השתבש|לא הבנתי|לא הצלחתי|נכשל|לא עבר/;
const words = (t) => String(t ?? '').replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 1);

function similar(a, b) {
  const A = new Set(words(a)), B = new Set(words(b));
  if (A.size < 3 || B.size < 3) return false;
  const both = [...A].filter((w) => B.has(w)).length;
  return both / new Set([...A, ...B]).size >= 0.6;
}

/**
 * סימני אי-הבנה בשיחה. ‎[{ type, text }]‎ — ‎correction‎ / ‎repeat‎ / ‎failure‎ / ‎dropped‎.
 * @param {{who: string, text: string}[]} log
 * @param {string} reason — למה השיחה הסתיימה
 */
function signals(log = [], reason = '') {
  const out = [];
  const users = log.filter((x) => x.who === 'user');
  for (const u of users) if (CORRECTION.test(u.text)) out.push({ type: 'correction', text: u.text });
  for (let i = 1; i < users.length; i++) {
    if (users.slice(Math.max(0, i - 3), i).some((p) => similar(p.text, users[i].text))) out.push({ type: 'repeat', text: users[i].text });
  }
  for (const b of log.filter((x) => x.who === 'bot' || x.who === 'voice')) if (FAILURE.test(b.text)) out.push({ type: 'failure', text: b.text });
  if (/נפל|נכשל/.test(String(reason))) out.push({ type: 'dropped', text: reason });
  return out.slice(0, 20);
}

const transcript = (log) => log.map((x) => (x.who === 'note' ? x.text : `${WHO[x.who] ?? x.who}: ${x.text}`)).join('\n').slice(-12000);
const lessonsOf = (userId) => (Array.isArray(D.userPrefs(userId).callLessons) ? D.userPrefs(userId).callLessons : []);
const short = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, 160);

const SCHEMA = {
  type: 'object',
  properties: {
    personal: { type: 'array', items: { type: 'string' } },
    global: { type: 'array', items: { type: 'object', properties: { lesson: { type: 'string' }, why: { type: 'string' } }, required: ['lesson', 'why'], additionalProperties: false } }
  },
  required: ['personal', 'global'],
  additionalProperties: false
};

/** הסעיף "לקחים משיחות" בסקיל — מוסיף את הלקחים החדשים (בלי כפולים) */
function withLessons(text, lessons) {
  const have = new Set(text.split('\n').filter((l) => l.startsWith('- ')).map((l) => l.slice(2).trim()));
  const add = lessons.map((l) => short(l.lesson)).filter((l) => l && !have.has(l));
  if (!add.length) return text;
  const lines = add.map((l) => `- ${l}`).join('\n');
  // הסעיף תמיד אחרון בקובץ — שורות חדשות בסופו
  if (!text.includes(SECTION)) return `${text.replace(/\s*$/, '')}\n\n${SECTION}\n\nנלמדו אוטומטית משיחות שהקול לא הבין בהן (‎voice-review.js‎); כל שורה אושרה במיזוג.\n\n${lines}\n`;
  return `${text.replace(/\s*$/, '')}\n${lines}\n`;
}

/**
 * סוף שיחה: יש סימני אי-הבנה — לומדים. לא זורק (שגיאה — ביומן). ‎{ flags, personal, global, prUrl } | null‎ (אין מה ללמוד).
 * @param {{user: {id: number}, log: object[]}} call
 */
async function review(call, { reason = '' } = {}) {
  if (!call?.user?.id || !D.getSetting('voice_call_review', true)) return null;
  D.run(`DELETE FROM voice_call_reviews WHERE at < datetime('now', '-${KEEP_DAYS} days')`);
  const log = (call.log ?? []).filter((x) => x?.text);
  const flags = signals(log, reason);
  if (!flags.length || !Claude.isEnabled()) return null;
  const row = D.run('INSERT INTO voice_call_reviews (user_id, at, reason, flags, log) VALUES (?, datetime(\'now\'), ?, ?, ?)',
    call.user.id, String(reason).slice(0, 200), JSON.stringify(flags), JSON.stringify(log.slice(-200)));
  const id = row.lastInsertRowid;
  try {
    const known = lessonsOf(call.user.id);
    const out = await Claude.json({
      feature: 'bot.call_review', userId: call.user.id, system: fs.readFileSync(SKILL, 'utf8'), schema: SCHEMA, effort: 'medium',
      content: [{ type: 'text', text: `סימני אי-הבנה:\n${flags.map((f) => `- ${f.type}: ${f.text}`).join('\n')}\n\nלמה השיחה הסתיימה: ${reason || '(לא ידוע)'}\n\nלקחים קיימים לעובד:\n${known.map((l) => `- ${l}`).join('\n') || '(אין)'}\n\nהתמליל:\n<<<\n${transcript(log)}\n>>>` }]
    });
    const personal = (out.personal ?? []).map(short).filter(Boolean).slice(0, 3);
    // לקח כללי יוצא ל-GitHub (commit ו-PR) — בלי טלפון, מייל וסכום, גם כשה-AI השאיר אותם (אבטחה, 18.12.26)
    const global = (out.global ?? []).map((g) => ({ lesson: short(mask(g.lesson)), why: short(mask(g.why)) })).filter((g) => g.lesson).slice(0, 2);
    if (personal.length) D.setUserPref(call.user.id, 'callLessons', [...known.filter((l) => !personal.includes(l)), ...personal].slice(-MAX_PERSONAL));
    let prUrl = '';
    const repo = String(D.getSetting('voice_review_repo', '') ?? '').trim();
    if (global.length && GitHub.isEnabled(repo)) {
      const pr = await GitHub.proposeFileChange({
        repo, path: TARGET, edit: (text) => withLessons(text, global),
        title: '🎓 לקחים משיחות קוליות — הצעה לשיפור הקול של הבוט',
        message: `לקחים משיחות קוליות: ${global.map((g) => g.lesson).join(' · ').slice(0, 200)}`,
        body: ['נפתח אוטומטית מהבוט אחרי שיחה שהקול לא הבין בה (‎voice-review.js‎). ממזגים רק אחרי קריאה.', '',
          ...global.map((g) => `- **${g.lesson}**\n  למה: ${g.why}`)].join('\n')
      });
      prUrl = pr?.url ?? '';
    }
    D.run('UPDATE voice_call_reviews SET personal = ?, global = ?, pr_url = ? WHERE id = ?', JSON.stringify(personal), JSON.stringify(global), prUrl, id);
    return { flags, personal, global, prUrl };
  } catch (err) {
    console.error('[משימון] 🎓 לימוד משיחה קולית נכשל:', err.message);
    D.run('UPDATE voice_call_reviews SET error = ? WHERE id = ?', String(err.message).slice(0, 300), id);
    return null;
  }
}

module.exports = { signals, review, withLessons, lessonsOf, TARGET };
