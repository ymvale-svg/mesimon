'use strict';
/**
 * 📅 עותק של הפגישה ליומן Outlook — קובץ הזמנה רגיל (‎.ics‎) במייל לבעל היומן.
 *
 * למה: הפגישה נקבעת ביומן Google של העובד (הוא המארגן), ו-Google לא שולח למארגן
 * הזמנה. מי שעובד עם Outlook ולא חיבר אליו את היומן של Google — לא רואה את
 * הפגישה (עובד/ת דיווח/ה ב-30.11.2026). קובץ ‎.ics‎ הוא התקן ש-Outlook (וכל יומן)
 * מכיר: לחיצה עליו מוסיפה את הפגישה ליומן.
 *
 *   • רק לבעל היומן — המוזמנים כבר מקבלים הזמנה מ-Google, ולא שולחים להם שוב.
 *   • ‎METHOD:PUBLISH‎ בלי ‎ORGANIZER‎ — פגישה רגילה ביומן, בלי "אשר / דחה" למארגן עצמו.
 *   • ‎UID‎ — זה של האירוע ב-Google (‎iCalUID‎), כך שיומן Google שקורא את הקובץ
 *     מזהה שזו אותה פגישה ולא מוסיף אותה פעמיים.
 *   • כבוי כברירת מחדל: ‎meeting_outlook_ics‎ (לשונית "פגישות והקלטות"). נשלח מכתובת
 *     המערכת; כשליחה נכשלת — הפגישה נשארת, ונרשם ביומן השרת.
 *   • שלב ראשון: רק בקביעה. הזזה וביטול עדיין לא מגיעים ל-Outlook.
 */
const D = require('../core').Db;
const W = require('../core').Workdays;
const Mailer = require('../integrations').Mailer;

const enabled = () => D.getSetting('meeting_outlook_ics', false) === true;

/** תאריך בתקן: ‎20261130T080000Z‎ */
const icsDate = (iso) => new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

/** טקסט בתקן: לוכסן הפוך, נקודה-פסיק, פסיק ושורה חדשה — עם בריחה */
const icsText = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

/** קיפול שורה ל-75 בתים (‎RFC 5545‎ 3.1), בלי לחתוך אות עברית באמצע */
function fold(line) {
  const out = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) {
      out.push(cur);
      cur = '';
      bytes = 0;
    }
    cur += ch;
    bytes += n;
  }
  out.push(cur);
  return out.join('\r\n ');
}

/**
 * ‎m‎ — שורה מטבלת ‎meetings‎; ‎ev‎ — מה ש-Google החזיר (‎iCalUID‎). מחזיר את תוכן הקובץ.
 */
function buildIcs(m, ev = {}, { location = m.location_type === 'zoom' ? m.zoom_join_url : m.location, description = m.notes, now = Date.now() } = {}) {
  const uid = ev.iCalUID || (ev.id ? `${ev.id}@google.com` : `mesimon-meeting-${m.id}@mesimon`);
  const lines = [
    'BEGIN:VCALENDAR',
    'PRODID:-//Mesimon//Meetings//HE',
    'VERSION:2.0',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${icsDate(now)}`,
    `DTSTART:${icsDate(m.start_at)}`,
    `DTEND:${icsDate(m.end_at)}`,
    'SEQUENCE:0',
    `SUMMARY:${icsText(m.title)}`,
    description ? `DESCRIPTION:${icsText(description)}` : null,
    location ? `LOCATION:${icsText(location)}` : null,
    'STATUS:CONFIRMED',
    'TRANSP:OPAQUE',
    'END:VEVENT',
    'END:VCALENDAR'
  ].filter(Boolean);
  return `${lines.map(fold).join('\r\n')}\r\n`;
}

const escHtml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const fmtWhen = (iso) => new Intl.DateTimeFormat('he-IL', { timeZone: W.TZ, weekday: 'long', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

/**
 * שולח לבעל היומן את הקובץ. ‎owner‎ — ‎{ email, full_name }‎. מחזיר ‎true‎ כשנשלח,
 * ‎false‎ כשאין למה (כבוי, אין דואר במערכת, אין כתובת). שגיאת שליחה — נזרקת.
 */
async function sendOwnerCopy(m, ev, owner, { description, location, send = (msg) => Mailer.send(msg) } = {}) {
  if (!enabled() || !Mailer.isEnabled()) return false;
  const to = String(owner?.email ?? '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return false;
  const ics = buildIcs(m, ev, { description, location });
  const when = fmtWhen(m.start_at);
  const text = [
    `הפגישה "${m.title}" נקבעה ל-${when} ביומן Google שלך.`,
    'כדי שתופיע גם ביומן Outlook — פתחו את הקובץ המצורף (meeting.ics) ושמרו אותו ביומן.',
    'מי שהיומן של Google כבר מחובר אצלו ל-Outlook — אין צורך לעשות דבר.'
  ].join('\n');
  await send({
    to, toName: owner.full_name || undefined,
    subject: `📅 ליומן Outlook: ${m.title} · ${when}`,
    text, html: `<div dir="rtl">${text.split('\n').map(escHtml).join('<br>')}</div>`,
    attachments: [{ buf: Buffer.from(ics, 'utf8'), fileName: 'meeting.ics', mime: 'text/calendar; charset=UTF-8; method=PUBLISH' }]
  });
  return true;
}

module.exports = { enabled, buildIcs, sendOwnerCopy, _internal: { icsDate, icsText, fold } };
