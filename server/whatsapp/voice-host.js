'use strict';
/**
 * 📞 הקול של הבוט בשיחה — שכבת ה-AI שעושה את השיחה חכמה ואנושית ("אפיון — שיחה קולית עם הבוט.md", הסקיל ‎voice-call.md‎):
 *   • ‎front‎ — לפני הבוט: מה שנאמר הוא בקשה / תשובה לבוט (‎route: 'bot'‎), או דיבור על השיחה עצמה — תסכול
 *     ("למה אתה לא מבין אותי?"), "תחזור", "מי אתה", פרידה, ו"תדבר מהר / לאט / בקול של אישה" (‎voice‎) — שעליו עונים מיד
 *     בלי הבוט (‎route: 'host'‎).
 *   • ‎voice‎ — אחרי הבוט: התשובה שנכתבה לוואטסאפ ← דיבור טבעי, באותו תוכן. ושאלה של הבוט שלא שייכת לשיחת טלפון
 *     (איך להציג, הכרזה על פיצ'ר, תפריט) — ה-AI עונה עליה בעצמו (‎answer‎) ולא מטריד את העובד; אישור לפעולה — לעולם לא.
 * מודל קל ומהיר (‎light‎) — בשיחה כל שנייה מורגשת. תשובה קצרה ופשוטה בלי שאלה — בכללים, בלי AI.
 * בלי AI, או בתקלה — הכול לבוט, והתשובה ב-‎VoiceSpeech.toSpeech‎ (כללים בקוד).
 */
const fs = require('node:fs');
const Paths = require('../core').Paths;
const Claude = require('../integrations').Claude;
const VoiceSpeech = require('./voice-speech');
const WaUi = require('./wa-ui');

const SKILL = Paths.skill('voice-call.md');
const RECENT = 10;
/** תשובה עד האורך הזה, בלי כפתורים ובלי רשימה — בכללים (מהיר, ולא צריך שיקול דעת) */
const SIMPLE_MAX = 140;

const VOICE_PREFS = {
  type: 'object',
  properties: {
    speed: { type: 'string', enum: ['', 'slower', 'faster', 'normal'] },
    gender: { type: 'string', enum: ['', 'female', 'male'] },
    style: { type: 'string' }
  },
  required: ['speed', 'gender', 'style'],
  additionalProperties: false
};
const FRONT_SCHEMA = {
  type: 'object',
  properties: {
    route: { type: 'string', enum: ['bot', 'host'] },
    text: { type: 'string' },
    reply: { type: 'string' },
    end: { type: 'boolean' },
    voice: VOICE_PREFS
  },
  required: ['route', 'text', 'reply', 'end', 'voice'],
  additionalProperties: false
};
const VOICE_SCHEMA = {
  type: 'object',
  properties: { spoken: { type: 'string' }, answer: { type: 'string' } },
  required: ['spoken', 'answer'],
  additionalProperties: false
};

const transcript = (recent) => (recent ?? []).slice(-RECENT).map((x) => `${x.who === 'user' ? 'העובד' : 'הבוט'}: ${x.text}`).join('\n') || '(תחילת השיחה)';
const skill = () => fs.readFileSync(SKILL, 'utf8');
const clean = (s) => VoiceSpeech.plain(String(s ?? ''));

/** בקשה לשנות את הקול ← ההעדפות החדשות של השיחה (מהירות 0.8–1.6, מגדר, סגנון חופשי) */
function applyVoice(prefs = {}, v = {}) {
  const next = { speed: prefs.speed ?? 1.15, gender: prefs.gender ?? '', style: prefs.style ?? '' };
  if (v.speed === 'faster') next.speed = Math.min(1.6, +(next.speed + 0.15).toFixed(2));
  if (v.speed === 'slower') next.speed = Math.max(0.8, +(next.speed - 0.15).toFixed(2));
  if (v.speed === 'normal') next.speed = 1.15;
  if (v.gender) next.gender = v.gender;
  if (v.style) next.style = String(v.style).slice(0, 200);
  return next;
}
const voiceChanged = (v) => Boolean(v && (v.speed || v.gender || v.style));

/**
 * ‎{ route: 'bot'|'host', text, reply, end, voice }‎ — ‎text‎ לבוט, ‎reply‎ לומר עכשיו (ב-‎host‎ — התשובה; ב-‎bot‎ — התנצלות
 * קצרה לפני תשובת הבוט, או ריק), ‎end‎ — לסיים את השיחה, ‎voice‎ — שינוי בקול (או ‎null‎).
 */
async function front({ said, recent = [], lastBot = '' }) {
  const pass = { route: 'bot', text: said, reply: '', end: false, voice: null };
  if (!Claude.isEnabled()) return pass;
  try {
    const out = await Claude.json({
      feature: 'bot.call', system: skill(), schema: FRONT_SCHEMA, effort: 'low', live: true, light: true,
      content: [{ type: 'text', text: `משימה: front\n\nהשיחה עד כה:\n${transcript(recent)}\n\nהבוט שאל / אמר אחרון: ${lastBot || '(כלום)'}\n\nהעובד אמר עכשיו:\n<<<\n${String(said).slice(0, 1500)}\n>>>` }]
    });
    const reply = clean(out.reply);
    const voice = voiceChanged(out.voice) ? out.voice : null;
    if (out.route === 'host' && reply) return { route: 'host', text: '', reply, end: Boolean(out.end), voice };
    const text = String(out.text ?? '').trim() || said;
    return { route: 'bot', text, reply, end: false, voice };
  } catch (err) {
    console.error('[משימון] 📞 הבנת המשפט בשיחה נכשלה — ישר לבוט:', err.message);
    return pass;
  }
}

/** תשובה פשוטה — קצרה, בלי כפתורים, בלי רשימה: הכללים מספיקים */
const simple = (message, buttons) => !buttons.length && String(message ?? '').length <= SIMPLE_MAX && !/\n\s*(?:[•▫️◽▪️·-]|\d+[.)])\s/u.test(String(message ?? ''));

/** תשובה אוטומטית מותרת: אחד הכפתורים, ולא אישור / ביטול (אלה תמיד של העובד) */
function safeAnswer(answer, buttons) {
  const a = String(answer ?? '').trim();
  if (!a) return '';
  const b = buttons.find((x) => WaUi.sameLabel(a, x) || WaUi.normalize(x).replace(/\s*[\p{Extended_Pictographic}]/gu, '').trim() === a);
  if (!b) return '';
  const core = WaUi.normalize(b);
  if (WaUi.YES.test(core) || WaUi.NO.test(core) || WaUi.CANCEL.test(core) || /אשר|לבטל|סיום|לסגור|שלח|פתח טיוט/.test(core)) return '';
  return b;
}

/**
 * תשובת הבוט ← דיבור. ‎full‎ — המלאה נשלחה בוואטסאפ. ‎answer‎ — לא לומר: לענות לבוט בכפתור הזה (שאלה שלא שייכת לשיחה).
 * @returns {Promise<{text: string, full: boolean, answer: string}>}
 */
async function voice({ message, buttons = [], recent = [] }) {
  const rule = { ...VoiceSpeech.toSpeech(message, buttons), answer: '' };
  if (!Claude.isEnabled() || simple(message, buttons)) return rule;
  try {
    const out = await Claude.json({
      feature: 'bot.call', system: skill(), schema: VOICE_SCHEMA, effort: 'low', live: true, light: true,
      content: [{ type: 'text', text: `משימה: voice\n\nהשיחה עד כה:\n${transcript(recent)}\n\nמה שהבוט כתב:\n<<<\n${String(message).slice(0, 4000)}\n>>>\n\nאפשרויות (כפתורים): ${buttons.length ? buttons.join(' | ') : '(אין)'}\n${rule.full ? 'התשובה המלאה נשלחה לעובד בוואטסאפ.' : ''}` }]
    });
    const answer = safeAnswer(out.answer, buttons);
    if (answer) return { text: '', full: false, answer };
    const spoken = clean(out.spoken);
    return spoken ? { text: spoken, full: rule.full, answer: '' } : rule;
  } catch (err) {
    console.error('[משימון] 📞 ניסוח לדיבור נכשל — בכללים:', err.message);
    return rule;
  }
}

module.exports = { front, voice, applyVoice, safeAnswer };
