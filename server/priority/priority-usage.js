'use strict';
/**
 * 📊 צריכת הטרנזקציות של פריוריטי — מונה חודשי שמתאפס ב-1 בחודש, גרף במסך ההגדרות, והתראה למנהלי המערכת.
 *
 * הרקע: ב-30.11.26 נגמרה מכסת הקריאות החודשית ("API read transactions limit exceeded") וכל מה שמשימון קורא מפריוריטי
 * נחסם ("תוכנית — חיסכון בטרנזקציות פריוריטי.md"). פריוריטי לא מספקת את המונה שלה ב-API, ולכן סופרים אצלנו, באותה
 * שיטה (‎Priority.onUsage‎): קריאה = שורה שחזרה (כולל תתי-מסכים), כתיבה = פעולה. **הספירה שלנו היא קירוב** — הקובע
 * הוא הדוח של פריוריטי ("ספירת טרנזקציות API"); משתמשי API אחרים (למשל הסריקות) לא נספרים כאן.
 *
 * ההתראה: כשהקריאות או הכתיבות של החודש עוברות ‎alertPct‎ (ברירת מחדל 85%) מהמכסה, ושוב ב-100% — הודעה אחת לכל
 * מדרגה בחודש, לכל מנהל מערכת (‎alertAdmins‎). המכסות והאחוז — במסך ההגדרות של משימון פריוריטי.
 */
const D = require('../core').Db;
const Priority = require('../integrations').Priority;
const Settings = require('./priority-settings');
const Approvals = require('./priority-approvals');

const TZ = 'Asia/Jerusalem';
const ALERTED = 'priority_usage_alerted';   // ‎{ 'YYYY-MM': { reads: [85, 100], writes: [...] } }‎
const CHECK_GAP_MS = 5 * 60 * 1000;

const dayIL = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
const monthOf = (day) => day.slice(0, 7);
const daysIn = (month) => { const [y, m] = month.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).getUTCDate(); };

/** רישום של תשובה אחת מפריוריטי. לעולם לא זורק — מעקב בלבד */
function record({ company, entity, reads = 0, writes = 0 }, now = new Date()) {
  if (!reads && !writes) return;
  try {
    D.run(`INSERT INTO priority_usage (day, company, entity, reads, writes) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(day, company, entity) DO UPDATE SET reads = reads + excluded.reads, writes = writes + excluded.writes`,
    dayIL(now), String(company ?? ''), String(entity ?? '?'), Number(reads) || 0, Number(writes) || 0);
  } catch (err) {
    console.error('[משימון] רישום טרנזקציות פריוריטי נכשל:', err.message);
  }
  maybeCheck(now);
}

/**
 * החודש: ‎days‎ — לכל יום עד היום, הקריאות והכתיבות שלו והמצטבר (הגרף); ‎totals‎; ‎quota‎; ‎pct‎; ‎projection‎ — לסוף
 * החודש בקצב של 7 הימים האחרונים; ‎entities‎ / ‎companies‎ — מי צורך (הכי הרבה קודם). ‎month‎ — ‎'YYYY-MM'‎ (ברירת מחדל: הנוכחי).
 */
function month({ month: m = null, now = new Date() } = {}) {
  const today = dayIL(now);
  const mm = m ?? monthOf(today);
  const last = daysIn(mm);
  const isCurrent = mm === monthOf(today);
  const upTo = isCurrent ? Number(today.slice(8, 10)) : last;
  const rows = D.all('SELECT day, SUM(reads) reads, SUM(writes) writes FROM priority_usage WHERE day LIKE ? GROUP BY day', `${mm}-%`);
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const days = [];
  let cumReads = 0;
  let cumWrites = 0;
  for (let d = 1; d <= upTo; d++) {
    const day = `${mm}-${String(d).padStart(2, '0')}`;
    const r = byDay.get(day) ?? { reads: 0, writes: 0 };
    cumReads += Number(r.reads) || 0;
    cumWrites += Number(r.writes) || 0;
    days.push({ day, reads: Number(r.reads) || 0, writes: Number(r.writes) || 0, cumReads, cumWrites });
  }
  const defs = Settings.defaults();
  const quota = { reads: Number(defs.readQuota) || 0, writes: Number(defs.writeQuota) || 0 };
  const alertPct = Number(defs.alertPct) || 85;
  // קצב: ממוצע 7 הימים האחרונים (כולל היום, שעוד לא נגמר — לכן בלעדיו כשיש מספיק ימים)
  const recent = days.slice(0, isCurrent && days.length > 1 ? -1 : undefined).slice(-7);
  const rate = (k) => (recent.length ? recent.reduce((n, x) => n + x[k], 0) / recent.length : 0);
  const left = isCurrent ? last - upTo : 0;
  const projection = { reads: Math.round(cumReads + rate('reads') * left), writes: Math.round(cumWrites + rate('writes') * left) };
  const pct = (n, q) => (q ? Math.round((n / q) * 1000) / 10 : 0);
  const sum = (by) => D.all(`SELECT ${by} AS key, SUM(reads) reads, SUM(writes) writes FROM priority_usage WHERE day LIKE ? GROUP BY ${by} ORDER BY reads + writes DESC`, `${mm}-%`)
    .map((r) => ({ key: r.key, reads: Number(r.reads) || 0, writes: Number(r.writes) || 0 }));
  return {
    month: mm, daysInMonth: last, today: isCurrent ? today : null,
    days,
    totals: { reads: cumReads, writes: cumWrites },
    quota, alertPct,
    pct: { reads: pct(cumReads, quota.reads), writes: pct(cumWrites, quota.writes) },
    projection,
    projectionPct: { reads: pct(projection.reads, quota.reads), writes: pct(projection.writes, quota.writes) },
    entities: sum('entity').slice(0, 15),
    companies: sum('company'),
    since: D.get('SELECT MIN(day) AS d FROM priority_usage')?.d ?? null
  };
}

const fmt = (n) => Number(n).toLocaleString('he-IL');
const KIND = { reads: 'הקריאות', writes: 'הכתיבות' };

/**
 * בדיקת המדרגות (‎alertPct‎, 100%) — הודעה אחת לכל מדרגה בחודש. מחזיר את ההתראות שיצאו עכשיו (לבדיקות).
 */
function check(now = new Date()) {
  const m = month({ now });
  const done = D.getSetting(ALERTED, {}) ?? {};
  const mine = done[m.month] ?? { reads: [], writes: [] };
  const sent = [];
  for (const kind of ['reads', 'writes']) {
    const q = m.quota[kind];
    if (!q) continue;
    for (const level of [m.alertPct, 100]) {
      if (m.pct[kind] < level || (mine[kind] ?? []).includes(level)) continue;
      const over = level >= 100;
      const title = over
        ? `⛔ מכסת ${KIND[kind]} של פריוריטי נגמרה (${m.pct[kind]}%)`
        : `⚠️ ${m.pct[kind]}% ממכסת ${KIND[kind]} של פריוריטי`;
      const body = [
        `החודש (${m.month}): ${fmt(m.totals[kind])} מתוך ${fmt(q)}, לפי הספירה של משימון.`,
        over ? 'פריוריטי עלולה לחסום כל קריאה מהבוט ומהמסך עד ה-1 לחודש.' : `בקצב הנוכחי — ${fmt(m.projection[kind])} עד סוף החודש (${m.projectionPct[kind]}%).`,
        'הגרף והפירוט לפי מסך: משימון פריוריטי ← הגדרות ← "צריכת טרנזקציות".'
      ].join('\n');
      Approvals.alertAdmins(title, body);
      mine[kind] = [...(mine[kind] ?? []), level];
      sent.push({ kind, level });
    }
  }
  if (sent.length) D.setSetting(ALERTED, { [m.month]: mine });     // רק החודש הנוכחי — הקודמים נמחקים
  return sent;
}

let lastCheck = 0;
function maybeCheck(now) {
  if (now.getTime() - lastCheck < CHECK_GAP_MS) return;
  lastCheck = now.getTime();
  try { check(now); } catch (err) { console.error('[משימון] בדיקת מכסת פריוריטי נכשלה:', err.message); }
}

let wired = false;
/** חיבור למונה של ‎Priority‎ — פעם אחת, בעליית השרת (גם במצב חירום: זה מעקב, לא עבודת רקע) */
function init() {
  if (wired) return;
  wired = true;
  Priority.onUsage((u) => record(u));
}

module.exports = { init, record, month, check, _reset: () => { lastCheck = 0; } };
