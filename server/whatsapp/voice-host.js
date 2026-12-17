'use strict';
/**
 * 📞 הקול של הבוט בשיחה — שכבת ה-AI שעושה את השיחה אנושית ("אפיון — שיחה קולית עם הבוט.md", הסקיל ‎voice-call.md‎):
 *   • ‎front‎ — לפני הבוט: מה שנאמר הוא בקשה / תשובה לבוט (‎route: 'bot'‎), או דיבור על השיחה עצמה — תסכול
 *     ("למה אתה לא מבין אותי?"), "תחזור", "לאט", "מי אתה", פרידה — שעליו עונים מיד בלי הבוט (‎route: 'host'‎).
 *   • ‎voice‎ — אחרי הבוט: התשובה שנכתבה לוואטסאפ ← דיבור טבעי, באותו תוכן בדיוק.
 * בלי AI, או בתקלה — כמו קודם: הכול לבוט, והתשובה ב-‎VoiceSpeech.toSpeech‎ (כללים בקוד).
 */
const fs = require('node:fs');
const Paths = require('../core').Paths;
const Claude = require('../integrations').Claude;
const VoiceSpeech = require('./voice-speech');

const SKILL = Paths.skill('voice-call.md');
const RECENT = 10;

const FRONT_SCHEMA = {
  type: 'object',
  properties: {
    route: { type: 'string', enum: ['bot', 'host'] },
    text: { type: 'string' },
    reply: { type: 'string' },
    end: { type: 'boolean' }
  },
  required: ['route', 'text', 'reply', 'end'],
  additionalProperties: false
};
const VOICE_SCHEMA = { type: 'object', properties: { spoken: { type: 'string' } }, required: ['spoken'], additionalProperties: false };

const transcript = (recent) => (recent ?? []).slice(-RECENT).map((x) => `${x.who === 'user' ? 'העובד' : 'הבוט'}: ${x.text}`).join('\n') || '(תחילת השיחה)';
const skill = () => fs.readFileSync(SKILL, 'utf8');
const clean = (s) => VoiceSpeech.plain(String(s ?? ''));

/**
 * ‎{ route: 'bot'|'host', text, reply, end }‎ — ‎text‎ לבוט, ‎reply‎ לומר עכשיו (ב-‎host‎ — התשובה; ב-‎bot‎ — התנצלות
 * קצרה לפני תשובת הבוט, או ריק), ‎end‎ — לסיים את השיחה.
 */
async function front({ said, recent = [], lastBot = '' }) {
  const pass = { route: 'bot', text: said, reply: '', end: false };
  if (!Claude.isEnabled()) return pass;
  try {
    const out = await Claude.json({
      feature: 'bot.call', system: skill(), schema: FRONT_SCHEMA, effort: 'low', live: true,
      content: [{ type: 'text', text: `משימה: front\n\nהשיחה עד כה:\n${transcript(recent)}\n\nהבוט שאל / אמר אחרון: ${lastBot || '(כלום)'}\n\nהעובד אמר עכשיו:\n<<<\n${String(said).slice(0, 1500)}\n>>>` }]
    });
    const reply = clean(out.reply);
    if (out.route === 'host' && reply) return { route: 'host', text: '', reply, end: Boolean(out.end) };
    const text = String(out.text ?? '').trim() || said;
    return { route: 'bot', text, reply, end: false };
  } catch (err) {
    console.error('[משימון] 📞 הבנת המשפט בשיחה נכשלה — ישר לבוט:', err.message);
    return pass;
  }
}

/**
 * תשובת הבוט ← דיבור. ‎full‎ — המלאה נשלחה בוואטסאפ. בלי AI / בתקלה — ‎toSpeech‎.
 * @returns {Promise<{text: string, full: boolean}>}
 */
async function voice({ message, buttons = [], recent = [] }) {
  const rule = VoiceSpeech.toSpeech(message, buttons);
  if (!Claude.isEnabled()) return rule;
  try {
    const out = await Claude.json({
      feature: 'bot.call', system: skill(), schema: VOICE_SCHEMA, effort: 'low', live: true,
      content: [{ type: 'text', text: `משימה: voice\n\nהשיחה עד כה:\n${transcript(recent)}\n\nמה שהבוט כתב:\n<<<\n${String(message).slice(0, 4000)}\n>>>\n\nאפשרויות (כפתורים): ${buttons.length ? buttons.join(' | ') : '(אין)'}\n${rule.full ? 'התשובה המלאה נשלחה לעובד בוואטסאפ.' : ''}` }]
    });
    const spoken = clean(out.spoken);
    return spoken ? { text: spoken, full: rule.full } : rule;
  } catch (err) {
    console.error('[משימון] 📞 ניסוח לדיבור נכשל — בכללים:', err.message);
    return rule;
  }
}

module.exports = { front, voice };
