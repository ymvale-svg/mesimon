'use strict';
/**
 * ⚙️ הגדרות משימון פריוריטי — מקור אמת אחד לבוט ולמסך (‎/priority‎).
 *
 * האפיון: "אפיון — משימון פריוריטי (דשבורד).md". מה שהיה מפוזר בין משתני סביבה, ‎wa_actions‎ וקבועים בקוד:
 *   • חיבור — שרת, קובץ הסביבה, משתמש API וסיסמה (מוצפנת, ‎core/secrets.js‎; לא נשלחת חזרה לדפדפן).
 *   • חברות — הרשימה (קוד, שם, ח.פ., עותק בדיקה), ולכל חברה: כתיבה, התראות הזמנות רכש, התראה לחותם הבא.
 *   • ברירות מחדל לקליטה — תנאי תשלום, מחסן, פריט כללי, תת פרק ומשאב, סוג דרישה, סטטוסים סופיים של הזמנה.
 *
 * **לכל ארגון בנפרד** (הוחלט 11.11.26): נשמר בהגדרה ‎priority_settings:<orgId>‎. היום יש ארגון אחד (1);
 * כשיהיו כמה — ארגון חדש מחבר פריוריטי משלו ולא רואה את האחר.
 *
 * **מעבר בלי הפתעות:** כל עוד לא נשמר כלום במסך, הערכים נגזרים ממה שהיה עד היום (משתני הסביבה,
 * ‎pd_notify_companies‎, הקבועים). השמירה הראשונה במסך מקבעת אותם.
 *
 * **בדיקות:** בריצת בדיקות (‎MESIMON_TEST=1‎) אף חברה אינה פתוחה לכתיבה, מה שלא יישמר — כך גם שרת
 * הבדיקה המלא לא יכול לכתוב לחברה אמיתית.
 */
const D = require('../core').Db;
const Secrets = require('../core').Secrets;
const Priority = require('../integrations').Priority;

const DEFAULT_ORG = 1;
const key = (org) => `priority_settings:${org}`;
const csv = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const testLock = () => process.env.MESIMON_TEST === '1';

/** רשימת החברות המקורית (מהקוד) — לזריעה ראשונה. עותק, כי ‎Priority.COMPANIES‎ מתעדכן במקום */
const SEED_COMPANIES = Priority.COMPANIES.map((c) => ({ ...c }));

const DEFAULTS = Object.freeze({
  payCode: Priority.DEFAULT_PAY,
  warehouse: 'Main',
  generalPart: '000',
  chapter: Priority.GENERAL.chapter,
  topic: Priority.GENERAL.topic,
  pdType: '02',
  poFinalStatuses: ['אושרה', 'נשלחה לספק'],
  noVatCode: Priority.NO_VAT_CODE,
  draftTtlHours: 24,
  // 🆕 מנהלת הרכש — משתמש משימון (‎buyerUserId‎, מ-19.11.26); השם והמייל נלקחים ממנו. מקבלת מק"טים לבנייה ודרישה שנשארה
  // טיוטא כי שורה נדחתה (‎pd-parts.js‎). ‎buyerName‎ / ‎buyerEmail‎ — מה שהוקלד לפני כן (עד שבוחרים משתמש)
  buyerUserId: null,
  buyerName: '',
  buyerEmail: '',
  // 💰 "שולם" — מי עוד מקבל הודעה על תשלום ממחלקה (‎payments.js‎, הוחלט 24.11.26): ‎{ [מזהה מחלקה]: [מזהי משתמשים] }‎.
  // למשל המזכירות מקבלת את כל ה"שולם" של מחלקת התכנון. בלי זה — מי שיזם ומנהל המחלקה שלו
  paidCc: {},
  // 📊 מכסת הטרנזקציות החודשית של פריוריטי (מתאפסת ב-1 בחודש) — לגרף ולהתראה (‎priority-usage.js‎). הערכים — מהחוזה עם
  // פריוריטי; ברירת המחדל לפי נובמבר 2026 (נחסם אחרי ~2.2M קריאות). ‎alertPct‎ — מאיזה אחוז מתריעים למנהלי המערכת
  // 💰 רשימת התשלומים מהדוחות של פריוריטי (Web SDK, לא נספר במכסה) — ומה-API רק מסמך שחדש או השתנה (‎payments-reports.js‎)
  paymentsFromReports: true,
  // 🔗 סגירת חשבוניות (‎invoice-closing.js‎, ישיבה 03.12.26): תזכורת לספק ששולם ולא שלח חשבונית מס — **כבוי עד שמפעילים** (מייל החוצה).
  // ‎mailbox‎ — כתובת האינבויס (אליה הספק שולח; ממנה שולחים אם מחוברת במשימון); ‎senderUserId‎ — ממי שולחים כשהאינבויס לא מחוברת;
  // ‎day‎ — מאיזה יום בחודש; ‎everyDays‎ — כל כמה ימים; ‎maxTimes‎ — אחרי כמה תזכורות מפסיקים ומעבירים לטיפול ביד
  invoiceNag: Object.freeze({ enabled: false, mailbox: '', senderUserId: null, day: 25, everyDays: 2, maxTimes: 10 }),
  readQuota: 2000000,
  writeQuota: 50000,
  alertPct: 85
});

/** מה שהיה נכון עד היום — ממשתני הסביבה ומההגדרות הישנות */
function seed() {
  const envWrite = csv(process.env.PRIORITY_COMPANIES || 'test11');
  const envPo = csv(process.env.PO_NOTIFY_COMPANIES);
  const pd = D.getSetting('pd_notify_companies', null);
  const pdList = Array.isArray(pd) && pd.length ? pd : null;
  return {
    connection: { host: Priority.DEFAULT_HOST, ini: Priority.DEFAULT_INI, user: '', password: '' },
    companies: SEED_COMPANIES.map((c) => ({
      code: c.code, name: c.name, vat: c.vat ?? '', sandbox: c.sandbox ?? '', test: Boolean(c.test),
      write: envWrite.includes(c.code),
      poNotify: envPo.length ? envPo.includes(c.code) : true,
      pdNotify: pdList ? pdList.includes(c.code) : (!c.test || envWrite.includes(c.code))
    })),
    defaults: { ...DEFAULTS, poFinalStatuses: csv(process.env.PO_FINAL_STATUSES).length ? csv(process.env.PO_FINAL_STATUSES) : [...DEFAULTS.poFinalStatuses] },
    seeded: true
  };
}

const saved = (org) => D.getSetting(key(org), null);

/** ההגדרות המלאות (פנימי — כולל הסיסמה המוצפנת) */
function raw(org = DEFAULT_ORG) {
  const s = saved(org);
  if (!s) return seed();
  return {
    connection: { host: Priority.DEFAULT_HOST, ini: Priority.DEFAULT_INI, user: '', password: '', ...(s.connection ?? {}) },
    companies: Array.isArray(s.companies) && s.companies.length ? s.companies : seed().companies,
    defaults: { ...DEFAULTS, ...(s.defaults ?? {}) },
    updatedAt: s.updatedAt ?? null,
    updatedBy: s.updatedBy ?? null
  };
}

/** החיבור, עם הסיסמה גלויה — רק לשימוש השרת. שדה ריק — משתנה הסביבה (עד שממלאים במסך) */
function credentials(org = DEFAULT_ORG) {
  const c = raw(org).connection;
  const password = c.password ? Secrets.decrypt(c.password) ?? '' : '';
  return {
    host: c.host || Priority.DEFAULT_HOST,
    ini: c.ini || Priority.DEFAULT_INI,
    user: c.user || process.env.PRIORITY_USER || '',
    password: password || process.env.PRIORITY_PASSWORD || ''
  };
}

/** קודי החברות הפתוחות לכתיבה. בבדיקות — אף אחת */
function writable(org = DEFAULT_ORG, { ignoreTestLock = false } = {}) {
  if (testLock() && !ignoreTestLock) return [];
  return raw(org).companies.filter((c) => c.write).map((c) => c.code);
}

const poNotifyCompanies = (org = DEFAULT_ORG) => raw(org).companies.filter((c) => c.poNotify).map((c) => c.code);
const pdNotifyCompanies = (org = DEFAULT_ORG) => raw(org).companies.filter((c) => c.pdNotify).map((c) => c.code);
const defaults = (org = DEFAULT_ORG) => raw(org).defaults;
/** תת פרק ומשאב לשורה כללית — מההגדרות; התיאור "כללי" רק כשזה הקידוד המקורי (אחרת לא ידוע בלי פנייה לפריוריטי) */
function generalCoding(org = DEFAULT_ORG) {
  const d = defaults(org);
  const G = Priority.GENERAL;
  return { chapter: d.chapter, chapterDes: d.chapter === G.chapter ? G.chapterDes : '', topic: d.topic, topicDes: d.topic === G.topic ? G.topicDes : '' };
}
// ‎checksAccount‎ — החשבון שההמחאות לספקים נרשמות אליו עד שנפרעות ("צ'קים לפירעון", או הבנק), לבדיקת "המחאה נפרעה" (02.12.26)
const companies = (org = DEFAULT_ORG) => raw(org).companies.map((c) => ({ code: c.code, name: c.name, vat: c.vat, sandbox: c.sandbox || '', test: Boolean(c.test), checksAccount: c.checksAccount || '' }));

/**
 * מנהלת הרכש כמשתמש משימון פעיל: לפי ‎buyerUserId‎, ובהגדרה ישנה (שם ומייל שהוקלדו) — המשתמש עם אותו מייל. ‎null‎ — אין
 */
function buyerOf(defs = defaults()) {
  if (defs.buyerUserId) return D.get("SELECT id, full_name, email FROM users WHERE id = ? AND status = 'active'", defs.buyerUserId) ?? null;
  const e = String(defs.buyerEmail ?? '').trim();
  return e ? D.get("SELECT id, full_name, email FROM users WHERE lower(email) = lower(?) AND status = 'active'", e) ?? null : null;
}

/** לתצוגה במסך: בלי הסיסמה — רק אם יש */
function forDisplay(org = DEFAULT_ORG) {
  const r = raw(org);
  const envUser = Boolean(process.env.PRIORITY_USER);
  const envPass = Boolean(process.env.PRIORITY_PASSWORD);
  return {
    connection: {
      host: r.connection.host, ini: r.connection.ini, user: r.connection.user,
      hasPassword: Boolean(r.connection.password),
      fromServer: { user: !r.connection.user && envUser, password: !r.connection.password && envPass }
    },
    companies: r.companies,
    defaults: { ...r.defaults, buyerUserId: buyerOf(r.defaults)?.id ?? null },
    // לבחירת מנהלת הרכש — משתמשי משימון פעילים עם מייל
    users: D.all("SELECT id, full_name AS name, email, department FROM users WHERE status = 'active' AND email LIKE '%@%' ORDER BY full_name"),
    // 💰 "שולם" — מי עוד מקבל, לפי מחלקה
    departments: D.all("SELECT id, name FROM departments WHERE status = 'active' ORDER BY name"),
    testLock: testLock(),
    updatedAt: r.updatedAt ?? null,
    updatedBy: r.updatedBy ?? null
  };
}

const str = (v, max = 200) => String(v ?? '').trim().slice(0, max);
const CODE = /^[A-Za-z0-9_-]{1,32}$/;

/**
 * שמירה מהמסך. ‎password‎ — רק כשהוקלדה סיסמה חדשה (ריק = להשאיר את הקיימת; ‎clearPassword‎ — למחוק).
 * זורק ‎Error‎ עם הודעה לעובד כשהקלט אינו תקין.
 */
function save(input, { org = DEFAULT_ORG, by = null } = {}) {
  const cur = raw(org);
  const b = input ?? {};
  const conn = { ...cur.connection };
  if (b.connection) {
    if ('host' in b.connection) conn.host = str(b.connection.host).replace(/^https?:\/\//, '').replace(/\/.*$/, '') || Priority.DEFAULT_HOST;
    if ('ini' in b.connection) conn.ini = str(b.connection.ini) || Priority.DEFAULT_INI;
    if ('user' in b.connection) conn.user = str(b.connection.user, 500);
    if (b.connection.clearPassword) conn.password = '';
    else if (b.connection.password) conn.password = Secrets.encrypt(String(b.connection.password));
  }
  let list = cur.companies;
  if (Array.isArray(b.companies)) {
    const seen = new Set();
    list = b.companies.map((c) => {
      const code = str(c?.code, 32);
      if (!CODE.test(code)) throw new Error(`קוד חברה לא תקין: "${code}"`);
      if (seen.has(code)) throw new Error(`החברה ${code} מופיעה פעמיים`);
      seen.add(code);
      return {
        code, name: str(c.name) || code, vat: str(c.vat, 20).replace(/\D/g, ''),
        sandbox: str(c.sandbox, 32), test: Boolean(c.test), checksAccount: str(c.checksAccount, 20).replace(/[^\w-]/g, ''),
        write: Boolean(c.write), poNotify: Boolean(c.poNotify), pdNotify: Boolean(c.pdNotify)
      };
    });
    if (!list.length) throw new Error('צריך לפחות חברה אחת');
    for (const c of list) if (c.sandbox && !seen.has(c.sandbox)) throw new Error(`עותק הבדיקה של ${c.code} (${c.sandbox}) אינו ברשימה`);
  }
  const defs = { ...cur.defaults };
  if (b.defaults) {
    for (const k of ['payCode', 'warehouse', 'generalPart', 'chapter', 'topic', 'pdType', 'noVatCode']) if (k in b.defaults) defs[k] = str(b.defaults[k], 40) || DEFAULTS[k];
    // ברירות המחדל לקליטה (נפתחו לעריכה 07.12.26) — רק ערכים שפריוריטי מכיר; קוד לא מוכר נדחה לפני שמגיע לבוט
    const has = (k) => k in b.defaults;
    if (has('payCode') && !Priority.PAY_TERMS.some((p) => p.code === defs.payCode)) throw new Error(`תנאי תשלום לא מוכרים: ${defs.payCode}`);
    if (has('noVatCode') && !(defs.noVatCode in Priority.TAX_CODES)) throw new Error(`קוד מע"מ לא מוכר: ${defs.noVatCode}`);
    if (has('pdType') && !(defs.pdType in Priority.PD_TYPES)) throw new Error(`סוג דרישת רכש לא מוכר: ${defs.pdType}`);
    if (has('warehouse') && !CODE.test(defs.warehouse)) throw new Error(`קוד מחסן לא תקין: ${defs.warehouse}`);
    for (const k of ['chapter', 'topic']) if (has(k) && !/^[\w.-]{1,20}$/.test(defs[k])) throw new Error(`${k === 'chapter' ? 'תת פרק' : 'משאב'} לא תקין: ${defs[k]}`);
    if ('poFinalStatuses' in b.defaults) {
      const v = Array.isArray(b.defaults.poFinalStatuses) ? b.defaults.poFinalStatuses : csv(b.defaults.poFinalStatuses);
      defs.poFinalStatuses = v.map((x) => str(x, 40)).filter(Boolean);
      if (!defs.poFinalStatuses.length) defs.poFinalStatuses = [...DEFAULTS.poFinalStatuses];
    }
    if ('buyerUserId' in b.defaults) {
      const id = Number(b.defaults.buyerUserId) || null;
      const u = id ? D.get("SELECT id, full_name, email FROM users WHERE id = ? AND status = 'active'", id) : null;
      if (id && !u) throw new Error('מנהלת הרכש — המשתמש אינו פעיל במשימון');
      if (u && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(u.email ?? ''))) throw new Error(`למשתמש ${u.full_name} אין מייל תקין במשימון`);
      defs.buyerUserId = u?.id ?? null;
      defs.buyerName = u?.full_name ?? '';
      defs.buyerEmail = u?.email ?? '';
    }
    if ('buyerName' in b.defaults && !('buyerUserId' in b.defaults)) defs.buyerName = str(b.defaults.buyerName, 80);
    if ('buyerEmail' in b.defaults && !('buyerUserId' in b.defaults)) {
      const e = str(b.defaults.buyerEmail, 120);
      if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error(`כתובת מייל לא תקינה למנהלת הרכש: "${e}"`);
      defs.buyerEmail = e;
    }
    if ('paidCc' in b.defaults) {
      const out = {};
      for (const [dept, list] of Object.entries(b.defaults.paidCc && typeof b.defaults.paidCc === 'object' ? b.defaults.paidCc : {})) {
        const d = Number(dept);
        if (!D.get('SELECT 1 FROM departments WHERE id = ?', d)) throw new Error(`מחלקה ${dept} לא קיימת`);
        const ids = [...new Set((Array.isArray(list) ? list : []).map(Number).filter(Number.isInteger))];
        for (const id of ids) {
          const u = D.get('SELECT role, status FROM users WHERE id = ?', id);
          if (!u || u.status !== 'active' || u.role === 'vendor') throw new Error(`משתמש ${id} לא יכול לקבל הודעות "שולם"`);
        }
        if (ids.length) out[d] = ids;
      }
      defs.paidCc = out;
    }
    if ('invoiceNag' in b.defaults) {
      const v = b.defaults.invoiceNag && typeof b.defaults.invoiceNag === 'object' ? b.defaults.invoiceNag : {};
      const n = { ...DEFAULTS.invoiceNag, ...(cur.defaults.invoiceNag ?? {}) };
      if ('enabled' in v) n.enabled = Boolean(v.enabled);
      if ('mailbox' in v) {
        const e = str(v.mailbox, 120).toLowerCase();
        if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error(`כתובת האינבויס לא תקינה: "${e}"`);
        n.mailbox = e;
      }
      if ('senderUserId' in v) {
        const id = Number(v.senderUserId) || null;
        if (id && !D.get("SELECT 1 FROM users WHERE id = ? AND status = 'active' AND role <> 'vendor'", id)) throw new Error('השולח של התזכורות — המשתמש אינו פעיל במשימון');
        n.senderUserId = id;
      }
      const int = (x, lo, hi, d) => Math.min(hi, Math.max(lo, Math.round(Number(x)) || d));
      if ('day' in v) n.day = int(v.day, 1, 28, DEFAULTS.invoiceNag.day);
      if ('everyDays' in v) n.everyDays = int(v.everyDays, 1, 14, DEFAULTS.invoiceNag.everyDays);
      if ('maxTimes' in v) n.maxTimes = int(v.maxTimes, 1, 30, DEFAULTS.invoiceNag.maxTimes);
      if (n.enabled && !n.mailbox) throw new Error('תזכורות לספקים — צריך את כתובת האינבויס (לאן הספק שולח את החשבונית)');
      defs.invoiceNag = n;
    }
    if ('draftTtlHours' in b.defaults) defs.draftTtlHours = Math.min(168, Math.max(1, Number(b.defaults.draftTtlHours) || DEFAULTS.draftTtlHours));
    // 📊 מכסות ואחוז ההתראה — מספר שלם חיובי; אחוז בין 50 ל-99
    for (const k of ['readQuota', 'writeQuota']) {
      if (!(k in b.defaults)) continue;
      const n = Math.round(Number(String(b.defaults[k]).replace(/[,\s]/g, '')));
      if (!Number.isFinite(n) || n < 1) throw new Error(`מכסת ${k === 'readQuota' ? 'הקריאות' : 'הכתיבות'} חייבת להיות מספר חיובי`);
      defs[k] = n;
    }
    if ('alertPct' in b.defaults) defs.alertPct = Math.min(99, Math.max(50, Math.round(Number(b.defaults.alertPct)) || DEFAULTS.alertPct));
  }
  const next = { connection: conn, companies: list, defaults: defs, updatedAt: D.nowIso(), updatedBy: by };
  D.setSetting(key(org), next);
  log(org, by, cur, next);
  apply(org);
  return forDisplay(org);
}

/** יומן שינויים — מה השתנה (בלי ערכי הסיסמה) */
function log(org, by, before, after) {
  const changes = [];
  for (const k of ['host', 'ini', 'user']) if (before.connection[k] !== after.connection[k]) changes.push(`חיבור: ${k}`);
  if (before.connection.password !== after.connection.password) changes.push(after.connection.password ? 'חיבור: סיסמה הוחלפה' : 'חיבור: סיסמה נמחקה');
  const bc = new Map(before.companies.map((c) => [c.code, c]));
  for (const c of after.companies) {
    const o = bc.get(c.code);
    if (!o) { changes.push(`חברה נוספה: ${c.code}`); continue; }
    for (const [f, label] of [['write', 'כתיבה'], ['poNotify', 'התראות הזמנות רכש'], ['pdNotify', 'התראה לחותם']]) {
      if (Boolean(o[f]) !== Boolean(c[f])) changes.push(`${c.code}: ${label} ${c[f] ? 'נפתחה' : 'נסגרה'}`);
    }
    if (o.name !== c.name || o.vat !== c.vat || (o.sandbox || '') !== (c.sandbox || '') || (o.checksAccount || '') !== (c.checksAccount || '')) changes.push(`${c.code}: פרטי החברה עודכנו`);
  }
  for (const c of before.companies) if (!after.companies.some((x) => x.code === c.code)) changes.push(`חברה הוסרה: ${c.code}`);
  for (const k of Object.keys(after.defaults)) if (JSON.stringify(before.defaults[k]) !== JSON.stringify(after.defaults[k])) changes.push(`ברירת מחדל: ${k}`);
  if (!changes.length) return;
  const list = D.getSetting(logKey(org), []);
  const arr = Array.isArray(list) ? list : [];
  arr.unshift({ at: D.nowIso(), by: by ? { id: by.id, name: by.name } : null, changes });
  D.setSetting(logKey(org), arr.slice(0, 200));
}
const logKey = (org) => `priority_settings_log:${org}`;
const history = (org = DEFAULT_ORG) => { const v = D.getSetting(logKey(org), []); return Array.isArray(v) ? v : []; };

/** רשומה ביומן מבחוץ (למשל שינוי הרשאות) */
function note(org, by, changes) {
  if (!changes?.length) return;
  const arr = history(org);
  arr.unshift({ at: D.nowIso(), by: by ? { id: by.id, name: by.name } : null, changes });
  D.setSetting(logKey(org), arr.slice(0, 200));
}

/** מחבר את ההגדרות לחיבור לפריוריטי (‎integrations/priority.js‎) — נקרא ב-‎wiring.js‎ ואחרי כל שמירה */
function apply(org = DEFAULT_ORG) {
  Priority.syncCompanies(companies(org));
  Priority.configure({ credentials: () => credentials(org), writable: () => writable(org) });
}

module.exports = {
  DEFAULT_ORG, DEFAULTS,
  credentials, writable, poNotifyCompanies, pdNotifyCompanies, defaults, generalCoding, companies,
  forDisplay, save, history, note, apply, buyerOf,
  _raw: raw, _seed: seed, _key: key
};
