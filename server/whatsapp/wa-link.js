'use strict';
/**
 * 📵 הבוט לא מחובר לוואטסאפ — התראה במייל למנהלי המערכת (הוחלט 06.12.26).
 *
 * כשהבוט מנותק הוא לא יכול להודיע על זה בעצמו בוואטסאפ, ולכן ההתראה נשלחת במייל
 * (וגם כהתראה במשימון). המצב מגיע משני מקורות:
 *   • Green API מודיע שהמצב השתנה (‎stateInstanceChanged‎), מיד;
 *   • הסבב של הבוט שואל את Green API מה המצב, פעם ב-5 דקות (גם כש-Green API עצמו לא עונה).
 *
 *   1. ניתוק (‎notAuthorized‎) או חסימה — התראה מיד: צריך לטפל בטלפון של הבוט.
 *      מצב אחר (טלפון כבוי, אין תשובה מ-Green API…) — רק אם הוא נמשך 10 דקות: תקלה רגעית חולפת לבד.
 *   2. כל עוד זה נמשך — תזכורת כל 6 שעות.
 *   3. הבוט חזר — מייל אחד: כמה זמן זה נמשך.
 *
 * המצב נשמר במסד (‎settings‎), כך שהוא שורד הפעלה מחדש של השרת.
 */
const D = require('../core').Db;
const { Mailer } = require('../integrations');

const KEY = 'wa_link_watch';
const CHECK_EVERY_MS = 5 * 60 * 1000;      // בדיקה יזומה מול Green API
const GRACE_MS = 10 * 60 * 1000;           // תקלה שאינה ניתוק — מתריעים רק אם היא נמשכת
const REMIND_EVERY_MS = 6 * 60 * 60 * 1000;

/** מצבים שאינם תקלה: מחובר, או באמצע עלייה */
const FINE = new Set(['authorized', 'starting', 'unknown', 'not_configured']);
/** מצבים שלא חולפים לבד — מתריעים מיד */
const URGENT = new Set(['notAuthorized', 'blocked']);

/** מה קרה, במילים של מנהל — ומה לעשות */
function reasonOf(state) {
  switch (state) {
    case 'notAuthorized': return { text: 'הבוט נותק מוואטסאפ — הטלפון של הבוט כבר לא מקושר.', fix: 'במשימון: ניהול המערכת ← בוט וואטסאפ ← "הצגת QR לקישור", ובטלפון של הבוט: וואטסאפ ← מכשירים מקושרים ← קישור מכשיר ← לסרוק.' };
    case 'blocked': return { text: 'המספר של הבוט נחסם בוואטסאפ.', fix: 'לבדוק בטלפון של הבוט מה וואטסאפ מציג, ולפנות לתמיכה של Green API.' };
    case 'sleepMode': return { text: 'הטלפון של הבוט כבוי או בלי אינטרנט.', fix: 'להדליק את הטלפון של הבוט ולחבר אותו לחשמל ולרשת.' };
    case 'yellowCard': return { text: 'וואטסאפ הגביל זמנית את השליחה של הבוט (חשד להודעות רבות מדי).', fix: 'בדרך כלל חולף לבד. אם זה נמשך — לבדוק את ה-Instance ב-green-api.com.' };
    case 'error': return { text: 'אין תשובה מ-Green API (השירות שמחבר את הבוט לוואטסאפ).', fix: 'לבדוק ב-green-api.com שה-Instance פעיל ושולם, ושהפרטים במשימון (ניהול המערכת ← בוט וואטסאפ) נכונים.' };
    default: return { text: `מצב החיבור של הבוט: ${state}.`, fix: 'לבדוק את ה-Instance ב-green-api.com ואת מסך "בוט וואטסאפ" במשימון.' };
  }
}

const state = () => D.getSetting(KEY, null) ?? {};
const isDown = () => Boolean(state().since);

/**
 * מצב שנבדק עכשיו. מחזיר התראה (‎{ subject, text }‎) כשצריך לשלוח, אחרת ‎null‎.
 */
function note(current, now = Date.now()) {
  const s = state();
  if (FINE.has(current)) {
    // עלייה / לא ידוע — לא משנים כלום
    if (current !== 'authorized') return null;
    // מחובר, ולא דווחה תקלה — מנקים תקלה רגעית שעוד לא דווחה
    if (!s.since) {
      if (s.pendingSince) D.setSetting(KEY, null);
      return null;
    }
    D.setSetting(KEY, null);
    const mins = Math.max(1, Math.round((now - s.since) / 60000));
    return {
      subject: '✅ בוט הוואטסאפ של משימון חזר לפעול',
      text: `✅ הבוט מחובר שוב לוואטסאפ.\nהוא לא היה מחובר ${mins < 90 ? `${mins} דקות` : `כ-${Math.round(mins / 60)} שעות`}, מ-${hhmm(s.since)}.`
    };
  }
  // תקלה
  const pendingSince = s.pendingSince ?? s.since ?? now;
  const reported = Boolean(s.since);
  const due = reported ? now - (s.lastAlert ?? 0) >= REMIND_EVERY_MS : (URGENT.has(current) || now - pendingSince >= GRACE_MS);
  const changed = reported && s.state !== current && URGENT.has(current);
  if (!due && !changed) {
    D.setSetting(KEY, { ...s, pendingSince, state: current });
    return null;
  }
  D.setSetting(KEY, { pendingSince, since: s.since ?? pendingSince, lastAlert: now, state: current });
  const why = reasonOf(current);
  return {
    subject: reported ? '⚠️ בוט הוואטסאפ של משימון עדיין לא מחובר' : '⚠️ בוט הוואטסאפ של משימון לא מחובר',
    text: [
      `⚠️ ${why.text}`,
      reported ? `זה נמשך מ-${hhmm(s.since)}.` : null,
      '',
      `מה לעשות: ${why.fix}`,
      '',
      'עד שזה יתוקן הבוט לא מקבל ולא שולח הודעות.',
      '_תזכורת — בעוד 6 שעות, אם זה נמשך. כשהבוט יחזור — תגיע הודעה._'
    ].filter((x) => x !== null).join('\n')
  };
}

const admins = () => D.all("SELECT id, full_name, email FROM users WHERE status = 'active' AND role IN ('superadmin','admin')");

/** שליחה למנהלי המערכת: מייל, וגם התראה במשימון (למקרה שהמייל אינו מוגדר) */
async function deliver(alert, { send = (msg) => Mailer.send(msg), mailOn = () => Mailer.isEnabled() } = {}) {
  if (!alert) return 0;
  let sent = 0;
  for (const a of admins()) {
    try { D.notify({ targetType: 'user', targetId: a.id, kind: 'ai', title: alert.subject, body: alert.text.replace(/_/g, '') }); } catch (err) {
      console.error('[משימון] התראה במשימון על חיבור הבוט:', err.message);
    }
    if (!a.email || !mailOn()) continue;
    try {
      await send({ to: a.email, toName: a.full_name, subject: alert.subject, text: alert.text.replace(/_/g, ''), html: html(alert.text), urgent: !alert.subject.startsWith('✅') });
      sent++;
    } catch (err) {
      console.error(`[משימון] מייל למנהל (${a.full_name}) על חיבור הבוט נכשל:`, err.message);
    }
  }
  return sent;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const html = (text) => `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:15px;line-height:1.6">${esc(text).replace(/_([^_]+)_/g, '<span style="color:#777">$1</span>').replace(/\n/g, '<br>')}</div>`;

const hhmm = (ms) => new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(ms));

module.exports = { note, deliver, reasonOf, isDown, CHECK_EVERY_MS, GRACE_MS, REMIND_EVERY_MS, KEY };
