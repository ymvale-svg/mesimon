'use strict';
/**
 * 📞 הקול של הבוט בשיחה — שכבת ה-AI שעושה את השיחה חכמה ואנושית ("אפיון — שיחה קולית עם הבוט.md", הסקיל ‎whatsapp-chat.md‎):
 *   • ‎front‎ — לפני הבוט: מה שנאמר הוא בקשה / תשובה לבוט (‎route: 'bot'‎), או דיבור על השיחה עצמה — תסכול
 *     ("למה אתה לא מבין אותי?"), "תחזור", "מי אתה", פרידה, ו"תדבר מהר / לאט / בקול של אישה" (‎voice‎) — שעליו עונים מיד
 *     בלי הבוט (‎route: 'host'‎).
 *   • ‎voice‎ — אחרי הבוט: התשובה שנכתבה לוואטסאפ ← דיבור טבעי, באותו תוכן. ושאלה של הבוט שלא שייכת לשיחת טלפון
 *     (איך להציג, הכרזה על פיצ'ר, תפריט) — ה-AI עונה עליה בעצמו (‎answer‎) ולא מטריד את העובד; אישור לפעולה — לעולם לא.
 * מודל קל ומהיר (‎light‎) — בשיחה כל שנייה מורגשת. תשובה קצרה ופשוטה בלי שאלה — בכללים, בלי AI.
 * בלי AI, או בתקלה — הכול לבוט, והתשובה ב-‎VoiceSpeech.toSpeech‎ (כללים בקוד).
 */
const { chatSkill } = require('./wa-base');
const Claude = require('../integrations').Claude;
const VoiceSpeech = require('./voice-speech');
const WaUi = require('./wa-ui');

const RECENT = 16;

const VOICE_PREFS = {
  type: 'object',
  properties: {
    speed: { type: 'string', enum: ['', 'slower', 'faster', 'normal'] },
    gender: { type: 'string', enum: ['', 'female', 'male'] },
    style: { type: 'string' },
    pause: { type: 'string', enum: ['', 'longer', 'shorter', 'normal'] },
    address: { type: 'string', enum: ['', 'female', 'male'] }
  },
  required: ['speed', 'gender', 'style', 'pause', 'address'],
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

const transcript = (recent) => (recent ?? []).slice(-RECENT).map((x) => (x.who === 'note' ? x.text : `${x.who === 'user' ? 'העובד' : 'הבוט'}: ${x.text}`)).join('\n') || '(תחילת השיחה)';
/** איך לפנות לעובד — רק ממה שהוא אמר על עצמו או ביקש (לא לפי השם); לא ידוע — ניטרלי */
const addressLine = (a) => `פנייה לעובד: ${a === 'female' ? 'לשון נקבה' : a === 'male' ? 'לשון זכר' : 'לא ידוע — ניסוח ניטרלי, בלי זכר / נקבה'}`;
const skill = () => chatSkill('call');
const clean = (s) => VoiceSpeech.plain(String(s ?? ''));

/*
 * בקשה לשנות את הקול ← ההעדפות החדשות של השיחה (מהירות 0.8–1.6, מגדר, סגנון חופשי), ו-‎pause‎ — כמה שניות שקט
 * עד שהמשפט של העובד נגמר (17.12.26, ישראל: "שיחה כמו בין אנשים — מקסימום שנייה; מי שצריך רווחים ארוכים יגיד, והבוט
 * יזכור"; 0.7 קטע באמצע משפט — "קוטע כל מילה"): 1 כברירת מחדל, 0.4–3. נשמר לעובד (‎user_prefs.callVoice‎) לשיחה הבאה.
 */
const PAUSE = 1;
function applyVoice(prefs = {}, v = {}) {
  const next = { speed: prefs.speed ?? 1.15, gender: prefs.gender ?? '', style: prefs.style ?? '', pause: prefs.pause ?? PAUSE, address: prefs.address ?? '' };
  if (v.address) next.address = v.address;
  if (v.pause === 'longer') next.pause = Math.min(3, +(next.pause + 0.6).toFixed(1));
  if (v.pause === 'shorter') next.pause = Math.max(0.4, +(next.pause - 0.3).toFixed(1));
  if (v.pause === 'normal') next.pause = PAUSE;
  if (v.speed === 'faster') next.speed = Math.min(1.6, +(next.speed + 0.15).toFixed(2));
  if (v.speed === 'slower') next.speed = Math.max(0.8, +(next.speed - 0.15).toFixed(2));
  if (v.speed === 'normal') next.speed = 1.15;
  if (v.gender) next.gender = v.gender;
  if (v.style) next.style = String(v.style).slice(0, 200);
  return next;
}
const voiceChanged = (v) => Boolean(v && (v.speed || v.gender || v.style || v.pause || v.address));

/**
 * ‎{ route: 'bot'|'host', text, reply, end, voice }‎ — ‎text‎ לבוט, ‎reply‎ לומר עכשיו (ב-‎host‎ — התשובה; ב-‎bot‎ — התנצלות
 * קצרה לפני תשובת הבוט, או ריק), ‎end‎ — לסיים את השיחה, ‎voice‎ — שינוי בקול (או ‎null‎).
 */
async function front({ said, recent = [], lastBot = '', address = '' }) {
  const pass = { route: 'bot', text: said, reply: '', end: false, voice: null };
  if (!Claude.isEnabled()) return pass;
  try {
    const out = await Claude.json({
      feature: 'bot.call', system: skill(), schema: FRONT_SCHEMA, effort: 'low', live: true, light: true,
      content: [{ type: 'text', text: `משימה: front\n\n${addressLine(address)}\n\nהשיחה עד כה:\n${transcript(recent)}\n\nהבוט שאל / אמר אחרון: ${lastBot || '(כלום)'}\n\nהעובד אמר עכשיו:\n<<<\n${String(said).slice(0, 1500)}\n>>>` }]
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

/*
 * ⚡ מהירות (17.12.26, ישראל: "מהירות התגובה מזעזעת"): כל קריאה ל-AI היא שנייה בשיחה.
 *   • בקשת עבודה ברורה ("דרישת רכש…", "המשימות שלי") ובלי מילה על השיחה עצמה — ישר לבוט, בלי ‎front‎ (‎direct‎).
 *   • תשובה עד 320 תווים בלי רשימה, בלי כפתורים או עם כן / לא / ביטול בלבד — בכללים, בלי ‎voice‎.
 */
const WORK = /דריש|הזמנ|קבל(?:ה|ת)|משימ|מייל|תזכ|פגיש|יומן|חשבוני|תשלומ|ספק|פרויקט|פריוריטי|ממתין|לאשר|תשלח|שלח|תפתח|פתח|תביא|תבדוק/;
const META = /למה|לא\s+(?:מבין|הבנת|שומע)|אמרתי|תחזור|חזור|שוב|מהר|לאט|קול|מי\s+אתה|תודה|ביי|להתראות|עזוב|די\b|סליחה|רגע|בוט/;
const direct = (said) => WORK.test(String(said ?? '')) && !META.test(String(said ?? ''));
const YES_NO = /^(?:כן|לא|ביטול|מאשר|אישור|סיום|לבטל)/;
const plainButtons = (buttons) => buttons.every((b) => YES_NO.test(WaUi.normalize(b).replace(/[\p{Extended_Pictographic}\uFE0F]/gu, '').trim()));
const simple = (message, buttons) => plainButtons(buttons) && String(message ?? '').length <= VoiceSpeech.MAX_SPOKEN && !/\n\s*(?:[•▫️◽▪️·-]|\d+[.)])\s/u.test(String(message ?? ''));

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
async function voice({ message, buttons = [], recent = [], address = '' }) {
  const rule = { ...VoiceSpeech.toSpeech(message, buttons), answer: '' };
  if (!Claude.isEnabled() || simple(message, buttons)) return rule;
  try {
    const out = await Claude.json({
      feature: 'bot.call', system: skill(), schema: VOICE_SCHEMA, effort: 'low', live: true, light: true,
      content: [{ type: 'text', text: `משימה: voice\n\n${addressLine(address)}\n\nהשיחה עד כה:\n${transcript(recent)}\n\nמה שהבוט כתב:\n<<<\n${String(message).slice(0, 4000)}\n>>>\n\nאפשרויות (כפתורים): ${buttons.length ? buttons.join(' | ') : '(אין)'}\n${rule.full ? 'התשובה המלאה נשלחה לעובד בוואטסאפ.' : ''}` }]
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

// ---------------------------------------------------------------------------
// 🎙️ שיחה בזמן אמת (OpenAI Realtime) — ההגדרות של השיחה: הנחיות, קול, כלים (17.12.26)
// ---------------------------------------------------------------------------

// התמלול — בלי ‎prompt‎: בשקט המודל "שמע" את הרמז עצמו והוא נשלח לבוט כאילו העובד אמר אותו (באג 17.12.26)
const RT_VOICES = { female: 'marin', male: 'cedar' };
/**
 * כמה מהר לקבוע שהמשפט נגמר — לפי ‎voice.pause‎ (שנייה כברירת מחדל; "תן לי זמן לסיים" — ארוך יותר). ברירת המחדל — ‎high‎
 * (עד כ-2 שניות; ‎auto‎ = ‎medium‎ חיכה עד כ-4 — באג 17.12.26, ישראל: "יש הרבה רווחים בין משפטים").
 */
const eagerness = (pause = PAUSE) => (pause <= 1.2 ? 'high' : pause < 2.2 ? 'medium' : 'low');
const REALTIME_TOOLS = [
  {
    type: 'function', name: 'ask_bot',
    description: 'מעביר לבוט של משימון את מה שהעובד אמר — כל בקשה לעבודה (דרישת רכש, קבלת סחורה, מייל, משימה, תזכורת, פריוריטי, מה יש היום, להתקשר לעובד / להשיג מישהו) וכל תשובה לשאלה של הבוט. מחזיר { say: מה הבוט כתב — לומר כמעט מילה במילה, options: התשובות האפשריות לשאלה של עכשיו (ריק = אין שאלה), done: מה בוצע (ריק = כלום לא בוצע) }.',
    parameters: { type: 'object', properties: { text: { type: 'string', description: 'מה שהעובד אמר, כמעט מילה במילה' } }, required: ['text'] }
  },
  {
    type: 'function', name: 'set_voice',
    description: 'משנה את הקול והקצב של השיחה לפי בקשת העובד, ושומר לפעם הבאה. שדה ריק — בלי שינוי.',
    parameters: {
      type: 'object',
      properties: {
        speed: { type: 'string', enum: ['', 'slower', 'faster', 'normal'] },
        gender: { type: 'string', enum: ['', 'female', 'male'] },
        pause: { type: 'string', enum: ['', 'longer', 'shorter', 'normal'], description: 'כמה לחכות לסוף משפט של העובד' },
        address: { type: 'string', enum: ['', 'female', 'male'], description: 'לפנות לעובד בלשון נקבה / זכר' }
      },
      required: ['speed', 'gender', 'pause', 'address']
    }
  },
  { type: 'function', name: 'end_call', description: 'מסיים את השיחה — אחרי פרידה, כשהעובד סיים.', parameters: { type: 'object', properties: {} } }
];

const WORK_TOOLS = [
  {
    type: 'function', name: 'start_work',
    description: 'פותח עבודה עצמאית בזמן השיחה. mail = מייל, quotes = פנייה מפורשת לספקים להצעות מחיר, research = חיפוש שמות, מפרטים ומחירים פומביים ברשת. דרישת רכש וקבלת סחורה עצמן נשארות ב-ask_bot.',
    parameters: { type: 'object', properties: {
      kind: { type: 'string', enum: ['mail', 'quotes', 'research'] },
      label: { type: 'string', description: 'שם קצר ומובחן לעבודה, למשל מייל לאלכס או הצעות לפטישונים' },
      text: { type: 'string', description: 'בקשה אחת במילות העובד. בחיפוש מוצר מותר להשלים את תיאורו מדבריו הקודמים.' },
      recipient: { type: 'string', description: 'בכל בקשת מייל: הנמען שהעובד אמר' },
      attachment_sender: { type: 'string', description: 'במייל עם קובץ: מי שלח את הקובץ המקורי' },
      attachment_day: { type: 'string', enum: ['yesterday', 'today'], description: 'היום שבו התקבל הקובץ, רק אם נאמר' },
      attachment_name: { type: 'string', description: 'שם הקובץ אם העובד ציין אותו' }
    }, required: ['kind', 'label', 'text'] }
  },
  {
    type: 'function', name: 'continue_work',
    description: 'מעביר תיקון או תשובה של העובד לעבודה המזוהה לפי המזהה. באישור לא ברור, בקש לציין לאיזו עבודה התכוון.',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
  }
];

/**
 * ההגדרות לשיחה בזמן אמת של העובד: ההנחיות (הסקיל + פנייה + שיחה קודמת), הקול והמהירות שלו, זיהוי סוף משפט וכלים.
 * טהור (קורא רק את קובץ הסקיל) — לבדיקות.
 */
function realtimeSession({ voice: v = {}, recent = [], lessons = [], greeting = '', parallel = false } = {}) {
  const prefs = applyVoice(v);
  const earlier = recent.filter((x) => x.who !== 'note');
  const instructions = [
    chatSkill('realtime'),
    parallel ? [
      'בקשות מייל, הצעות מספקים וחיפוש שמות מקצועיים ברשת — start_work מיד, גם כשדרישת רכש מחכה. במקרה של שתי בקשות עצמאיות באותו משפט, פתח שתי עבודות.',
      'בבקשה להעביר קובץ מהמייל, מלא recipient, attachment_sender ו-attachment_day רק לפי דברי העובד. אם חסר פרט, שאל.',
      'כשמבקשים לבדוק מחירים בלי לבקש לפנות לספקים, השתמש ב-research. פנייה לספקים היא quotes ורק לפי הזרימה של הבוט.',
      'אחרי שהעבודה התקבלה, אשר בקצרה והמשך להקשיב. תוצאה תגיע עם שם ומזהה. מסור את התוצאה או השאלה הנוכחית שלה. תן לעובד לסיים לדבר קודם.',
      'תשובות ותיקונים לעבודה — continue_work עם המזהה. אל תעביר כן כללי כשלא ברור מה לאשר; שאל לאיזו עבודה התכוון.',
      'דרישת רכש וקבלת סחורה ממשיכות דרך ask_bot. העבר "נחזור לדרישת רכש" כפי שנאמר, כדי להמשיך את אותה טיוטה. חיפוש ברשת לא משנה את הדרישה.',
      'כשהעובד מצביע על פריטים מתוצאות החיפוש ומבקש להוסיף אותם לדרישה, העבר במלואם את שמות הפריטים והכמויות שהוא בחר. אם ההפניה לא ברורה, אמור את השמות ושאל על איזה מהם. שם מהאינטרנט אינו מק״ט.'
    ].join('\n') : '',
    `\n## עכשיו\n\n${addressLine(prefs.address)}\nהקול שלך: ${prefs.gender === 'female' ? 'קול אישה — על עצמך בלשון נקבה' : 'קול גבר — על עצמך בלשון זכר'}${prefs.style ? `\nסגנון שהעובד ביקש: ${prefs.style}` : ''}${greeting ? `\nהברכה לפי השעה עכשיו: "${greeting}" — רק היא, לא ברכה של שעה אחרת (גם כשהעובד מברך אחרת)` : ''}`,
    lessons.length ? `\n## מה למדתי מהשיחות הקודמות עם העובד הזה\n\n${lessons.map((l) => `- ${l}`).join('\n')}` : '',
    earlier.length ? `\n## שיחה קודמת\n\n${transcript(recent)}` : ''
  ].join('\n');
  return {
    instructions,
    output_modalities: ['audio'],
    audio: {
      input: {
        transcription: { model: 'gpt-4o-transcribe', language: 'he' },
        noise_reduction: { type: 'near_field' },
        turn_detection: { type: 'semantic_vad', eagerness: eagerness(prefs.pause), create_response: true, interrupt_response: true }
      },
      output: { voice: RT_VOICES[prefs.gender] || RT_VOICES.male, speed: Math.min(1.5, Math.max(0.25, prefs.speed)) }
    },
    tools: parallel ? [...REALTIME_TOOLS, ...WORK_TOOLS] : REALTIME_TOOLS,
    tool_choice: 'auto'
  };
}

module.exports = { front, voice, applyVoice, safeAnswer, direct, realtimeSession, eagerness };
