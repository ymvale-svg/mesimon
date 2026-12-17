'use strict';
/**
 * 🎙️ שיחה קולית בזמן אמת — OpenAI Realtime (‎"אפיון — שיחה קולית עם הבוט.md"‎, 17.12.26, ישראל: "שיחה קולחת, כמו בין אנשים").
 * מודל אחד שומע ומדבר בקול, עם זיהוי סוף משפט, קטיעה וסינון הד משלו. הדפדפן מתחבר אליו ישירות (WebRTC) עם מפתח זמני
 * לשיחה אחת — המפתח הקבוע לא יוצא מהשרת. הבוט של משימון נשאר מי שעושה את העבודה: המודל קורא לו בכלי (‎ask_bot‎).
 *
 * ‎OPENAI_API_KEY‎ (אותו מפתח של ההקראה) · ‎OPENAI_REALTIME_MODEL‎ (ברירת מחדל ‎gpt-realtime‎).
 */
const URL = 'https://api.openai.com/v1/realtime/client_secrets';
const key = () => String(process.env.OPENAI_API_KEY ?? '').trim();
const model = () => String(process.env.OPENAI_REALTIME_MODEL ?? '').trim() || 'gpt-realtime';

const isEnabled = () => Boolean(key());

/**
 * מפתח זמני (10 דקות) לשיחה אחת, עם הגדרות השיחה (‎session‎: הנחיות, קול, כלים). ‎{ secret, model, expiresAt }‎.
 * נכשל — זורק (הדפדפן עובר לשיחה הרגילה).
 */
async function clientSecret(session) {
  if (!isEnabled()) throw new Error('השיחה בזמן אמת אינה מוגדרת (OPENAI_API_KEY)');
  const m = model();
  const res = await fetch(URL, {
    method: 'POST',
    headers: { authorization: `Bearer ${key()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ expires_after: { anchor: 'created_at', seconds: 600 }, session: { type: 'realtime', model: m, ...session } }),
    signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error(`OpenAI (זמן אמת) החזיר ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const out = await res.json();
  const secret = out.value ?? out.client_secret?.value;
  if (!secret) throw new Error('OpenAI (זמן אמת) לא החזיר מפתח');
  return { secret, model: m, expiresAt: out.expires_at ?? out.client_secret?.expires_at ?? null };
}

module.exports = { isEnabled, clientSecret, model };
