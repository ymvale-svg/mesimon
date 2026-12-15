'use strict';
/**
 * ✈️ טלגרם — חשבון משתמש של הבוט (לא "בוט טלגרם"), דרך הממשק הרשמי של טלגרם (MTProto, הספרייה ‎teleproto‎ — ההמשך
 * המתוחזק של GramJS). הוחלט 13.12.26: אינסטינקט יוצא מוואטסאפ (מגבלות של מטא), וממשיך לעבוד בטלגרם. בוט טלגרם לא
 * יכול לפתוח שיחה עם בוט אחר — לכן חשבון משתמש, עם מספר טלפון משלו.
 *
 * מה צריך:
 *   • ‎TELEGRAM_API_ID‎ ו-‎TELEGRAM_API_HASH‎ (משתני סביבה) — נוצרים פעם אחת ב-my.telegram.org, עם המספר של הבוט.
 *   • התחברות פעם אחת (‎beginLogin‎ ← ‎submitCode‎; ‎submitPassword‎ — אם יש אימות דו-שלבי, לא מהבוט). "מפתח ההתחברות"
 *     (StringSession) נשמר מוצפן בהגדרה ‎telegram_session‎, ומאז השרת מתחבר לבד.
 *
 * הספרייה — אופציונלית (כמו ‎priority-web-sdk‎): בלעדיה ‎available()‎ שקר, ומי שמשתמש בטלגרם פשוט לא מחובר.
 * החיבור פתוח כל הזמן: הודעה נכנסת מגיעה מיד (‎listen‎), בלי סקירה.
 */
const D = require('../core').Db;
const Secrets = require('../core').Secrets;

const SESSION_KEY = 'telegram_session';
/**
 * בוטים בטלגרם כותבים תשובה בהדרגה — עורכים את אותה הודעה עד שהיא גמורה. הודעה עוברת הלאה רק אחרי ‎SETTLE_MS‎ בלי
 * עריכה, בגרסה האחרונה שלה — כדי שהעובד לא יקבל חצי תשובה.
 */
const cfg = { SETTLE_MS: 4000, STEP_MS: 90 * 1000, POLL_MS: 30 * 1000, KEEP_MS: 60 * 1000 }; // ‎STEP_MS‎ — שלב בהתחברות שלא מתקדם: שגיאה ברורה, לא המתנה בלי סוף

/** הבטחה עם תקרת זמן — טלגרם לא נגיש מהשרת לא תוקע את הבוט (15.12.26: "לוקח לו זמן לענות") */
function within(promise, ms, what) {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`טלגרם לא ענה תוך ${Math.round(ms / 1000)} שניות (${what}) — נסו שוב בעוד כמה דקות`)), ms); });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;

let lib;          // הספרייה — נטענת בשימוש הראשון
let client = null; // החיבור הפעיל (אחרי התחברות)
let connecting = null;
let login = null;  // התחברות שבאמצע: { client, phone, step, code, password, done }
const listeners = []; // { peer, handler, active, entityId, error, lastIn }
const live = { timer: null, at: 0, error: '', reconnects: 0 }; // השומר של החיבור החי
let seen = null;       // ההודעה הנכנסת האחרונה (מכל שולח) — לאבחון ב"טלגרם מצב"

function load() {
  if (lib !== undefined) return lib;
  if (process.env.MESIMON_TELEGRAM_OFF === '1') return (lib = null);
  try {
    lib = {
      ...require('teleproto'),
      StringSession: require('teleproto/sessions').StringSession,
      NewMessage: require('teleproto/events').NewMessage,
      EditedMessage: require('teleproto/events').EditedMessage,
      CustomFile: require('teleproto/client/uploads').CustomFile
    };
  } catch {
    lib = null;
  }
  return lib;
}

const apiId = () => Number(String(process.env.TELEGRAM_API_ID ?? '').trim()) || 0;
const apiHash = () => String(process.env.TELEGRAM_API_HASH ?? '').trim();
const savedSession = () => Secrets.decrypt(D.getSetting(SESSION_KEY, '') || '') || '';

/** הספרייה מותקנת והמפתחות של טלגרם קיימים */
function available() { return Boolean(load() && apiId() && apiHash()); }
/** אפשר להתחבר בלי קוד — כבר התחברנו פעם */
function configured() { return available() && Boolean(savedSession()); }

function newClient(session = '') {
  const L = load();
  const c = new L.TelegramClient(new L.StringSession(session), apiId(), apiHash(), { connectionRetries: 5, autoReconnect: true });
  c.setLogLevel?.('error');
  return c;
}

/** החיבור הפעיל — מתחבר בשימוש הראשון. ‎null‎ — לא מוגדר או שההתחברות נכשלה */
async function connect() {
  if (client) return client;
  if (!configured()) return null;
  if (connecting) return connecting;
  connecting = (async () => {
    const c = newClient(savedSession());
    await within(c.connect(), cfg.STEP_MS, 'התחברות');
    if (!(await c.checkAuthorization())) {
      await c.disconnect().catch(() => {});
      throw new Error('ההתחברות לטלגרם פגה — צריך להתחבר מחדש ("טלגרם התחבר")');
    }
    client = c;
    await goLive(c);
    for (const l of listeners) attach(l);
    return c;
  })();
  try { return await connecting; } finally { connecting = null; }
}

/**
 * 🔌 חיבור חי וקבוע (15.12.26: "הבוט שולח לטלגרם, וטלגרם לא שולח חזרה"). טלגרם דוחף הודעות נכנסות רק לחיבור שביקש
 * את מצב העדכונים — אחרי התחברות ראשונה (בקוד) זה לא קרה מעצמו. כאן: מבקשים (‎getMe‎ + ‎catchUp‎) מיד כשהחיבור עולה,
 * ושומר שבודק כל ‎KEEP_MS‎ שהחיבור פתוח — מתחבר מחדש אם נפל, ומשלים עדכונים שפוספסו בזמן הניתוק.
 */
async function goLive(c) {
  const check = async () => {
    if (client !== c) { clearInterval(live.timer); return; }
    try {
      if (c.connected === false) { await within(c.connect(), cfg.STEP_MS, 'חיבור מחדש'); live.reconnects += 1; }
      await c.catchUp?.();
      const blocked = c.updates?.authorizationError;
      live.error = blocked ? String(blocked.errorMessage || blocked.message || blocked) : '';
      live.at = Date.now();
    } catch (err) {
      live.error = err.message;
    }
  };
  clearInterval(live.timer);
  try { await c.getMe?.(); } catch (err) { live.error = err.message; }
  await check();
  live.timer = setInterval(() => { void check(); }, cfg.KEEP_MS);
  live.timer.unref?.();
}

// ---------------------------------------------------------------------------
// התחברות — שלבים, כי הקוד מגיע מהמשתמש (בוואטסאפ) ולא מהמקלדת
// ---------------------------------------------------------------------------

/** שלב של ההתחברות — ‎waiting(step)‎ מחזיר הבטחה שנפתרת כשהמשתמש שולח (‎submitCode‎ / ‎submitPassword‎) */
function waiting(step) {
  return new Promise((resolve, reject) => {
    login.step = step;
    login.seq += 1;
    login[step] = { resolve, reject };
    login.notify?.();
  });
}

/** עד שההתחברות מגיעה לשלב הבא: ‎'code'‎, ‎'password'‎, ‎'done'‎ — או נכשלת */
function nextStep() {
  return new Promise((resolve, reject) => {
    const check = () => {
      if (!login) return reject(new Error('אין התחברות פעילה'));
      if (login.error) { const e = login.error; reset(); return reject(e); }
      if (login.seq !== login.seen) { login.seen = login.seq; resolve(login.step); return true; }
      return false;
    };
    if (!check()) login.notify = check;
  });
}

function reset() {
  if (login?.timer) clearTimeout(login.timer);
  login = null;
}

/**
 * מתחיל התחברות עם מספר הטלפון של הבוט. טלגרם שולח קוד (באפליקציה או ב-SMS). מחזיר ‎{ step: 'code', viaApp }‎ —
 * או ‎{ step: 'done' }‎ אם כבר מחובר.
 */
async function beginLogin(phone) {
  if (!available()) throw new Error('טלגרם לא מוגדר: חסרים TELEGRAM_API_ID / TELEGRAM_API_HASH, או שהספרייה לא מותקנת');
  if (login) { await login.client.disconnect().catch(() => {}); reset(); }
  const c = newClient('');
  login = { client: c, phone, step: 'starting', seq: 0, seen: 0, viaApp: false, invalid: '' };
  login.timer = setTimeout(() => { void login?.client.disconnect().catch(() => {}); reset(); }, LOGIN_TIMEOUT_MS);
  login.timer.unref?.();
  const mine = login;
  c.start({
    phoneNumber: phone,
    phoneCode: (viaApp) => { mine.viaApp = Boolean(viaApp); return waiting('code'); },
    password: () => waiting('password'),
    // קוד או סיסמה שגויים — טלגרם שואל שוב (‎false‎ = להמשיך); כל שגיאה אחרת — עוצרים
    onError: (err) => {
      if (/^(?:PHONE_CODE_INVALID|PHONE_CODE_EMPTY|PASSWORD_HASH_INVALID)$/.test(err?.errorMessage ?? '')) { mine.invalid = err.errorMessage; return false; }
      mine.error = err;
      mine.notify?.();
      return true;
    }
  }).then(() => {
    D.setSetting(SESSION_KEY, Secrets.encrypt(c.session.save()));
    // 🔒 חיבור קודם — מנותק, כדי שלא יישאר פתוח לצד החדש (‎appsec:stale-telegram-listener‎)
    if (client && client !== c) void client.disconnect().catch(() => {});
    client = c;
    void goLive(c);
    for (const l of listeners) attach(l);
    mine.step = 'done';
    mine.seq += 1;
    mine.notify?.();
  }).catch((err) => { mine.error = err; mine.notify?.(); });
  let step;
  try {
    step = await within(nextStep(), cfg.STEP_MS, 'שליחת הקוד');
  } catch (err) {
    if (login === mine) { reset(); await c.disconnect().catch(() => {}); }
    throw err;
  }
  return { step, viaApp: mine.viaApp };
}

/** מחזיר ‎{ step }‎ — ואם טלגרם דחה את מה שנשלח ושואל שוב: ‎{ step, invalid: true }‎ */
async function submit(step, value) {
  if (!login || login.step !== step) throw new Error(step === 'code' ? 'אין קוד שמחכה — התחילו מחדש ("טלגרם התחבר …")' : 'אין סיסמה שמחכה');
  login.invalid = '';
  login[step].resolve(String(value).trim());
  const next = await within(nextStep(), cfg.STEP_MS, step === 'code' ? 'בדיקת הקוד' : 'בדיקת הסיסמה');
  const invalid = Boolean(login?.invalid);
  if (next === 'done') reset();
  return invalid ? { step: next, invalid } : { step: next };
}
/** הקוד שטלגרם שלח. מחזיר ‎{ step: 'done' }‎ או ‎{ step: 'password' }‎ (אימות דו-שלבי) */
const submitCode = (code) => submit('code', String(code).replace(/[\s-]/g, ''));
const submitPassword = (password) => submit('password', password);
const loginStep = () => login?.step ?? null;
/** ביטול התחברות שבאמצע (למשל: יש אימות דו-שלבי, והסיסמה לא תיכתב בצ'אט) */
async function cancelLogin() {
  if (!login) return;
  const c = login.client;
  login.password?.reject?.(new Error('AUTH_USER_CANCEL'));
  reset();
  await c.disconnect().catch(() => {});
}

// ---------------------------------------------------------------------------
// שליחה וקבלה
// ---------------------------------------------------------------------------

/** טקסט ל-‎peer‎ (‎@username‎). ‎replyTo‎ — מזהה הודעה שלו (ציטוט). מחזיר את מזהה ההודעה שלנו */
async function sendText(peer, text, { replyTo = null } = {}) {
  const c = await connect();
  if (!c) throw new Error('טלגרם לא מחובר');
  const m = await c.sendMessage(peer, { message: String(text ?? ''), ...(replyTo ? { replyTo: Number(replyTo) } : {}) });
  return String(m?.id ?? '');
}

/** קובץ (‎buf‎) עם כיתוב. מחזיר את מזהה ההודעה */
async function sendFile(peer, { buf, name = 'file', caption = '', replyTo = null }) {
  const c = await connect();
  if (!c) throw new Error('טלגרם לא מחובר');
  const L = load();
  const file = new L.CustomFile(name, buf.length, '', buf);
  const m = await c.sendFile(peer, { file, caption: String(caption ?? ''), forceDocument: !/\.(?:jpe?g|png|webp)$/i.test(name), ...(replyTo ? { replyTo: Number(replyTo) } : {}) });
  return String(m?.id ?? '');
}

/** הודעה מטלגרם ← הצורה שהבוט מכיר: ‎{ id, text, replyTo: { id }, file: { buf, name, mime } }‎. הקובץ יורד כאן */
async function normalize(c, m) {
  let file = null;
  if (m.media && !m.webPreview) {
    const buf = await c.downloadMedia(m, {}).catch(() => null);
    if (Buffer.isBuffer(buf) && buf.length) {
      const mime = m.file?.mimeType || (m.photo ? 'image/jpeg' : 'application/octet-stream');
      file = { buf, mime, name: m.file?.name || (m.photo ? `photo-${m.id}.jpg` : `file-${m.id}`) };
    }
  }
  return {
    id: String(m.id),
    text: String(m.message ?? ''),
    replyTo: { id: m.replyTo?.replyToMsgId ? String(m.replyTo.replyToMsgId) : '', button: false },
    file
  };
}

function attach(l) {
  if (!client || l.attached === client) return;
  l.detach?.();
  l.attached = client;
  const c = client;
  const L = load();
  const pending = new Map(); // מזהה הודעה ← { m, timer } — מחכה שהעריכות ייגמרו
  const done = new Set();    // הודעות שכבר הועברו — לא שוב (גם כשהאירוע והבדיקה התקופתית רואים את אותה הודעה)
  let lastId = 0;
  const flush = async (key) => {
    const p = pending.get(key);
    pending.delete(key);
    if (!p || done.has(key)) return;
    done.add(key);
    if (done.size > 500) done.delete(done.values().next().value);
    l.lastIn = { at: Date.now(), id: key };
    try { await l.handler(await normalize(c, p.m)); } catch (err) { console.error('[משימון] הודעה מטלגרם לא טופלה:', err.message); }
  };
  let id = '';
  const onMessage = ({ message: m }) => {
    if (!m || m.out) return;
    seen = { at: Date.now(), sender: String(m.senderId ?? ''), mine: String(m.senderId ?? '') === id };
    if (!id || !seen.mine) return;
    const key = String(m.id);
    if (done.has(key)) return; // עריכה מאוחרת של הודעה שכבר עברה — לא שולחים שוב
    lastId = Math.max(lastId, Number(m.id) || 0);
    const p = pending.get(key);
    if (p && p.m.message === m.message && Boolean(p.m.media) === Boolean(m.media)) return; // אותה גרסה (מהבדיקה התקופתית)
    if (p) clearTimeout(p.timer);
    const timer = setTimeout(() => { void flush(key); }, cfg.SETTLE_MS);
    timer.unref?.();
    pending.set(key, { m, timer });
  };
  const onNew = (e) => onMessage({ message: e.message, edited: false });
  const onEdit = (e) => onMessage({ message: e.message, edited: true });
  const evNew = new L.NewMessage({ incoming: true });
  const evEdit = new L.EditedMessage({ incoming: true });
  let poller = null;
  l.detach = () => {
    clearInterval(poller);
    for (const p of pending.values()) clearTimeout(p.timer);
    pending.clear();
    try { c.removeEventHandler?.(onNew, evNew); c.removeEventHandler?.(onEdit, evEdit); } catch { /* כבר מנותק */ }
    l.attached = null;
    l.detach = null;
  };
  (async () => {
    const entity = await c.getEntity(l.peer);
    // 🔒 בוטלה (‎unlisten‎) או הוחלף החיבור בזמן ש-‎getEntity‎ רץ — לא נרשמים (‎appsec:stale-telegram-listener‎)
    if (l.attached !== c) return;
    id = String(entity.id);
    l.entityId = id;
    l.error = '';
    c.addEventHandler(onNew, evNew);
    c.addEventHandler(onEdit, evEdit);
    // 🛟 גיבוי לאירועים (15.12.26: אינסטינקט ענה בטלגרם, והתשובה לא הגיעה לבוט) — כל עוד מחכים לתשובה, בודקים את
    // השיחה עצמה כל ‎POLL_MS‎. מתחילים מההודעה האחרונה שכבר יש — לא מעבירים היסטוריה.
    if (typeof c.getMessages !== 'function') return;
    const [last] = await c.getMessages(entity, { limit: 1 }).catch(() => []);
    lastId = Math.max(lastId, Number(last?.id) || 0);
    let busy = false;
    poller = setInterval(async () => {
      if (busy || client !== c || !(l.active?.() ?? true)) return;
      busy = true;
      try {
        const list = await c.getMessages(entity, { limit: 10, minId: lastId });
        l.pollError = '';
        for (const m of [...list].reverse()) onMessage({ message: m, edited: false });
      } catch (err) {
        l.pollError = err.message;
      } finally {
        busy = false;
      }
    }, cfg.POLL_MS);
    poller.unref?.();
  })().catch((err) => {
    l.error = err.message;
    console.error(`[משימון] טלגרם — לא הצלחתי להאזין ל-${l.peer}:`, err.message);
  });
}

/**
 * כל הודעה נכנסת מ-‎peer‎ — ל-‎handler‎. נרשם עכשיו, ומתחבר כשאפשר (גם אחרי התחברות מאוחרת).
 * ‎active()‎ — האם מחכים עכשיו לתשובה (רק אז הבדיקה התקופתית של השיחה רצה).
 */
function listen(peer, handler, { active = null } = {}) {
  const l = { peer, handler, active, attached: null, entityId: '', error: '', lastIn: null };
  listeners.push(l);
  if (client) attach(l);
  else if (configured()) connect().catch((err) => { l.error = err.message; console.error('[משימון] טלגרם — החיבור נכשל:', err.message); });
  return () => { l.detach?.(); const i = listeners.indexOf(l); if (i >= 0) listeners.splice(i, 1); };
}

/** מצב — לתצוגה ולבוט */
function status() {
  return {
    available: available(), configured: configured(), connected: Boolean(client) && client.connected !== false, login: loginStep(),
    live: { at: live.at || null, error: live.error, reconnects: live.reconnects },
    listening: listeners.map((l) => ({ peer: l.peer, ok: Boolean(l.attached && l.entityId), error: l.error || l.pollError || '', lastIn: l.lastIn?.at ?? null })),
    lastIncoming: seen
  };
}

async function logout() {
  clearInterval(live.timer);
  if (client) await client.disconnect().catch(() => {});
  client = null;
  D.setSetting(SESSION_KEY, '');
}

module.exports = {
  SESSION_KEY, available, configured, connect, beginLogin, submitCode, submitPassword, cancelLogin, loginStep, sendText, sendFile, listen, status, logout,
  _internal: { cfg, attach, normalize, setClient: (c) => { client = c; }, setLib: (x) => { lib = x; }, reset: () => { reset(); clearInterval(live.timer); Object.assign(live, { timer: null, at: 0, error: '', reconnects: 0 }); for (const l of listeners) l.detach?.(); client = null; listeners.length = 0; lib = undefined; seen = null; } }
};
