'use strict';
/**
 * חיבור לתפעול 360: קריאת שירות שנפתחה שם הופכת כאן למשימה, וכשהמשימה
 * מסתיימת — הקריאה נסגרת שם, ומי שפתח אותה מקבל דואר מתפעול 360.
 *
 * זהו חיבור שרת-לשרת, בלי עוגיית התחברות: תפעול 360 מזדהה במפתח משותף
 * (‎TIFUL360_INBOUND_KEY‎), והמשימה נוצרת דרך ‎createTask‎ הרגיל — בשם משתמש
 * מערכת מוגדר — כדי שלא תעקוף אף בדיקה שחלה על משימה רגילה.
 *
 * משתני סביבה:
 *   TIFUL360_INBOUND_KEY      — המפתח שתפעול 360 שולח. בלעדיו החיבור כבוי
 *   TIFUL360_API_URL          — כתובת פונקציית ‎it-api‎ של תפעול 360 (לסגירת הקריאה)
 *   TIFUL360_API_KEY          — מפתח API שהונפק בתפעול 360 עבור משימון
 *   TIFUL360_ACTOR_EMAIL      — בשם מי נוצרות המשימות. ברירת מחדל: מנהל המחלקה
 *   TIFUL360_DEPARTMENT       — שם המחלקה. ברירת מחדל: תפעול
 *   TIFUL360_PROJECT          — פרויקט לקריאה שאין לה נושא. ברירת מחדל: משרד שוטף
 */
const crypto = require('node:crypto');
const path = require('node:path');
const P = require('../core').Permissions;
const D = require('../core').Db;
const Auth = require('../core').Auth;
const { badRequest, unauthorized, readJson, sendJson } = require('../core').HttpKit;

const SOURCE = 'tiful360';

const env = (key, fallback = '') => String(process.env[key] ?? '').trim() || fallback;
const departmentName = () => env('TIFUL360_DEPARTMENT', 'תפעול');
// לכל נושא קריאה פרויקט משלו, בשם הנושא: "מיחשוב", "פריוריטי", "ריהוט משרדי"...
const projectName = (subjectLabel) => clean(subjectLabel, 100) || env('TIFUL360_PROJECT', 'משרד שוטף');

// דחוף בתפעול 360 הוא דחוף כאן; כל השאר — רגיל
const PRIORITY_MAP = { critical: 'urgent', high: 'high', medium: 'normal', low: 'low' };

/**
 * אימות המפתח. השוואה בזמן קבוע, ומגבלת ניסיונות כמו במסך הכניסה — המפתח
 * הוא בפועל סיסמה של שרת, וניחוש שלו פותח יצירת משימות בשם המערכת.
 */
function authenticate(req) {
  const expected = env('TIFUL360_INBOUND_KEY');
  if (!expected) throw unauthorized('החיבור לתפעול 360 אינו מוגדר');
  Auth.checkLoginRate(req);
  const header = String(req.headers.authorization ?? '');
  const given = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const a = crypto.createHash('sha256').update(given).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  if (!given || !crypto.timingSafeEqual(a, b)) {
    Auth.noteFailedLogin(req);
    throw unauthorized('מפתח חיבור שגוי');
  }
}

function department() {
  const name = departmentName();
  const dept = D.get("SELECT * FROM departments WHERE name = ? AND status = 'active'", name);
  if (!dept) throw badRequest(`לא נמצאה במשימון מחלקה פעילה בשם "${name}"`);
  return dept;
}

/**
 * בשם מי נוצרת המשימה: המשתמש שהוגדר, אחרת מנהל המחלקה, אחרת מנהל המערכת
 * הראשון. מי שפתח את הקריאה בתפעול 360 נרשם בתיאור המשימה.
 */
function systemActor(dept) {
  const email = env('TIFUL360_ACTOR_EMAIL').toLowerCase();
  const candidates = [
    email && D.get("SELECT id FROM users WHERE lower(email) = ? AND status = 'active'", email),
    dept.manager_user_id && { id: dept.manager_user_id },
    D.get("SELECT id FROM users WHERE role IN ('superadmin','admin') AND status = 'active' ORDER BY id LIMIT 1")
  ];
  for (const c of candidates) {
    const actor = c && Auth.loadActor('user', c.id);
    if (actor) return actor;
  }
  throw badRequest('לא נמצא במשימון משתמש פעיל שבשמו תיווצר המשימה');
}

/**
 * הפרויקט לפי נושא הקריאה. נושא שעוד אין לו פרויקט — הפרויקט נוצר עם
 * הקריאה הראשונה שלו, והקריאות הבאות באותו נושא נכנסות אליו.
 */
function projectFor(subjectLabel, actor) {
  const name = projectName(subjectLabel);
  const existing = D.get(
    "SELECT id FROM projects WHERE name = ? AND status != 'done' ORDER BY status = 'active' DESC, id LIMIT 1", name);
  if (existing) return existing.id;
  const res = D.run('INSERT INTO projects (name, created_at, created_by, manager_id) VALUES (?,?,?,?)',
    name, D.nowIso(), actor.id, actor.id);
  return Number(res.lastInsertRowid);
}

const clean = (v, max = 4000) => String(v ?? '').trim().slice(0, max);

function buildDescription(b) {
  const lines = [
    `קריאת שירות ${clean(b.ticketCode, 50)} מתפעול 360`,
    b.subjectLabel && `סוג פנייה: ${clean(b.subjectLabel, 100)}`,
    b.employeeName && `נפתחה ע"י: ${clean(b.employeeName, 200)}`,
    b.location && `מיקום: ${clean(b.location, 200)}`,
    b.contactPhone && `טלפון: ${clean(b.contactPhone, 50)}`,
    b.openedBy && `הועברה למשימון ע"י: ${clean(b.openedBy, 200)}`,
    b.ticketUrl && `קישור לקריאה: ${clean(b.ticketUrl, 500)}`
  ].filter(Boolean);
  const description = clean(b.description);
  const note = clean(b.note, 2000);
  if (description) lines.push('', description);
  if (note) lines.push('', `הערה: ${note}`);
  return lines.join('\n');
}

const taskLink = (id) => {
  const root = String(D.getSetting('public_url', '') || process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
  return root ? `${root}/?task=${id}` : null;
};

const MAX_FILES = 5;

/**
 * בדיקת הקבצים לפני יצירת המשימה, באותם כללים של העלאה רגילה (סוג וגודל) —
 * כדי שקובץ פסול לא ישאיר משימה חצי-שמורה בלי הקבצים שלה.
 */
function checkFiles(files) {
  if (files == null) return [];
  if (!Array.isArray(files)) throw badRequest('רשימת הקבצים אינה תקינה');
  if (files.length > MAX_FILES) throw badRequest(`ניתן לצרף עד ${MAX_FILES} קבצים`);
  const allowed = D.getSetting('allowed_extensions', []);
  const maxMb = Number(D.getSetting('max_upload_mb', 25));
  return files.map((f) => {
    const filename = clean(f?.name, 200);
    const data = String(f?.data ?? '');
    if (!filename || !data) throw badRequest('אחד הקבצים ריק');
    const ext = path.extname(filename).replace('.', '').toLowerCase();
    if (allowed.length && !allowed.includes(ext)) {
      throw badRequest(`סוג הקובץ .${ext} אינו מורשה במשימון. מותרים: ${allowed.join(', ')}`);
    }
    const bytes = Math.floor(data.split(',').pop().length * 3 / 4);
    if (bytes > maxMb * 1024 * 1024) throw badRequest(`הקובץ "${filename}" חורג מהמגבלה (${maxMb}MB)`);
    return { filename, mime: clean(f?.mime, 100), data };
  });
}

/**
 * מי שבשמו נוצרת המשימה. מנהל מחלקה רשאי להקצות רק בתוך המחלקה שלו, ולכן
 * כשנבחר אחראי ממחלקה אחרת — המשימה נוצרת בשם מנהל המערכת.
 */
function actorFor(dept, assigneeId) {
  const actor = systemActor(dept);
  if (!assigneeId || P.level(actor, 'assign_department_task') !== 'department') return actor;
  const target = D.get('SELECT department_id FROM users WHERE id = ?', assigneeId);
  if (P.inActorDepartments(actor, target?.department_id ?? null)) return actor;
  const admin = D.get("SELECT id FROM users WHERE role IN ('superadmin','admin') AND status = 'active' ORDER BY id LIMIT 1");
  return (admin && Auth.loadActor('user', admin.id)) || actor;
}

// פרויקט בלי סיווג (כמו ‎ownClass‎ ב-classification.js)
const UNCLASSIFIED = "(COALESCE(topic, '') = '' OR COALESCE(sens, 0) = 0)";

function register(router, { createTask, saveAttachment, getTaskOr404, closeTask, isFinal }) {
  /**
   * מה שתפעול 360 מציג בחלון השליחה: המשתמשים הפעילים לבחירת אחראי, הפרויקטים
   * הפעילים, הפרויקט שיוצע לנושא הקריאה, ומגבלות הקבצים.
   */
  router.get('/api/integrations/tiful360/options', async (req, res) => {
    authenticate(req);
    const dept = department();
    const url = new URL(req.url, 'http://local');
    const users = D.all(
      `SELECT u.id, u.full_name AS name, u.email, COALESCE(d.name, '') AS department
         FROM users u LEFT JOIN departments d ON d.id = u.department_id
        WHERE u.status = 'active' ORDER BY u.full_name`);
    // 🔒 פרויקטים מסווגים אינם נחשפים למערכת חיצונית
    const projects = D.all(`SELECT id, name FROM projects WHERE status = 'active' AND ${UNCLASSIFIED} ORDER BY name`);
    sendJson(res, 200, {
      department: dept.name,
      users,
      projects,
      defaultProject: projectName(url.searchParams.get('subjectLabel')),
      maxFiles: MAX_FILES,
      maxUploadMb: Number(D.getSetting('max_upload_mb', 25)),
      allowedExtensions: D.getSetting('allowed_extensions', [])
    });
  });

  router.post('/api/integrations/tiful360/tasks', async (req, res) => {
    authenticate(req);
    const body = await readJson(req);
    const ticketCode = clean(body.ticketCode, 50);
    if (!ticketCode) throw badRequest('נדרש מספר קריאה');

    // אותה קריאה אינה הופכת לשתי משימות, גם בלחיצה כפולה או בניסיון חוזר
    const existing = D.get('SELECT id FROM tasks WHERE source = ? AND source_ref = ? ORDER BY id LIMIT 1', SOURCE, ticketCode);
    if (existing) return sendJson(res, 200, { taskId: existing.id, url: taskLink(existing.id), existing: true });

    const files = checkFiles(body.files);
    const dept = department();

    /*
     * אחראי: מי שנבחר בחלון (‎assigneeId‎), ואם לא נבחר — מי ששלח את הקריאה,
     * לפי כתובת הדואר. מי שאינו משתמש פעיל כאן — המשימה נוצרת בלי אחראי,
     * ותפעול 360 מציג על כך הודעה.
     */
    let assigneeId = null;
    if (body.assigneeId) {
      const u = D.get("SELECT id FROM users WHERE id = ? AND status = 'active'", Number(body.assigneeId));
      if (!u) throw badRequest('האחראי שנבחר אינו משתמש פעיל במשימון');
      assigneeId = u.id;
    } else {
      const email = clean(body.assigneeEmail, 200).toLowerCase();
      if (email) assigneeId = D.get("SELECT id FROM users WHERE lower(email) = ? AND status = 'active'", email)?.id ?? null;
    }
    const actor = actorFor(dept, assigneeId);

    // פרויקט: מה שנבחר בחלון, ואם לא נבחר — הפרויקט של נושא הקריאה
    let projectId;
    if (body.projectId) {
      const p = D.get(`SELECT id FROM projects WHERE id = ? AND status != 'done' AND ${UNCLASSIFIED}`, Number(body.projectId));
      if (!p) throw badRequest('הפרויקט שנבחר אינו קיים או שהסתיים');
      projectId = p.id;
    } else {
      projectId = projectFor(body.subjectLabel, actor);
    }

    const dueDate = /^\d{4}-\d{2}-\d{2}/.test(String(body.dueDate ?? '')) ? String(body.dueDate).slice(0, 10) : null;
    const id = createTask(actor, {
      title: clean(body.title, 200) || `קריאת שירות ${ticketCode}`,
      description: buildDescription({ ...body, ticketCode }),
      projectId,
      departmentId: dept.id,
      assigneeType: assigneeId ? 'user' : null,
      assigneeId,
      priority: PRIORITY_MAP[body.priority] ?? 'normal',
      dueDate,
      source: SOURCE,
      sourceRef: ticketCode,
      auditNote: `נוצרה מקריאת שירות ${ticketCode} בתפעול 360`
    });

    const task = getTaskOr404(id);
    for (const f of files) {
      const { name, version } = saveAttachment(task, actor, f);
      D.audit(id, { type: 'user', id: actor.id, name: actor.name }, 'attachment', `הועלה קובץ "${name}" (גרסה ${version}) מתפעול 360`);
    }
    sendJson(res, 201, { taskId: id, url: taskLink(id), existing: false, assigned: !!assigneeId, files: files.length });
  });

  /**
   * הקריאה נסגרה בתפעול 360 (גם ע"י איש ה-IT) — המשימה שנוצרה ממנה נסגרת כאן.
   * הסגירה לא נשלחת בחזרה לתפעול 360, כדי שלא תיווצר לולאה. משימה שכבר
   * סגורה — לא משתנה.
   */
  router.post('/api/integrations/tiful360/tasks/close', async (req, res) => {
    authenticate(req);
    const body = await readJson(req);
    const ticketCode = clean(body.ticketCode, 50);
    if (!ticketCode) throw badRequest('נדרש מספר קריאה');
    const row = D.get('SELECT id FROM tasks WHERE source = ? AND source_ref = ? ORDER BY id LIMIT 1', SOURCE, ticketCode);
    if (!row) return sendJson(res, 404, { error: 'לא נמצאה במשימון משימה מהקריאה הזאת' });
    const task = getTaskOr404(row.id);
    if (isFinal(task)) return sendJson(res, 200, { ok: true, taskId: task.id, alreadyClosed: true });

    const actor = systemActor(department());
    const closedBy = clean(body.closedBy, 200);
    const message = clean(body.message, 500);
    const note = `הקריאה ${ticketCode} נסגרה בתפעול 360${closedBy ? ` ע"י ${closedBy}` : ''}${message ? `: ${message}` : ''}`;
    closeTask(task, actor, note);
    sendJson(res, 200, { ok: true, taskId: task.id, alreadyClosed: false });
  });
}

/**
 * משימה שהגיעה מתפעול 360 הסתיימה — הקריאה מסומנת שם "טופלה", ותפעול 360
 * שולח את הדואר למי שפתח אותה.
 *
 * חריג: קריאה שנשלחה (גם) לאיש IT באחריותו, ונשארת פתוחה עד שהוא יסגור אותה.
 * תפעול 360 הוא שיודע אם הקריאה נשלחה לאיש IT — גם אם זה קרה אחרי שהועברה
 * לכאן — ולכן משימון מבקש ‎keep_if_forwarded_to_it‎ ותפעול 360 מחליט.
 *
 * לא ממתינים ולא זורקים: סגירת משימה לא תיכשל ולא תתעכב בגלל מערכת אחרת.
 * התוצאה נרשמת ביומן המשימה, כדי שכשל ייראה ולא ייבלע.
 */
function onTaskCompleted(task, actor) {
  if (task.source !== SOURCE || !task.source_ref) return null;
  const url = env('TIFUL360_API_URL');
  const key = env('TIFUL360_API_KEY');
  if (!url || !key) return null;
  const ref = { type: 'system', id: null, name: 'תפעול 360' };
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      action: 'close_ticket',
      ticket_code: task.source_ref,
      keep_if_forwarded_to_it: true,
      message: `הקריאה טופלה${actor?.name ? ` ע"י ${actor.name}` : ''}.`
    }),
    signal: AbortSignal.timeout(15000)
  })
    .then(async (r) => {
      const data = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
      D.audit(task.id, ref, 'tiful360', closeNote(data));
    })
    .catch((err) => {
      console.error('[משימון] סגירת קריאה בתפעול 360 נכשלה:', err.message);
      try { D.audit(task.id, ref, 'tiful360', `סגירת הקריאה בתפעול 360 נכשלה: ${err.message}`); } catch {}
    });
}

function closeNote(data) {
  if (data.already_closed) return 'הקריאה בתפעול 360 כבר הייתה סגורה';
  if (data.forwarded_to_it) {
    const who = clean(data.it_person, 200);
    return `הקריאה נשלחה לאיש IT${who ? ` (${who})` : ''} ונשארת פתוחה בתפעול 360 — באחריותו`;
  }
  return `הקריאה סומנה "טופלה" בתפעול 360${data.emailed ? ' ונשלח דואר לפותח' : ''}`;
}

// ---------------------------------------------------------------------------
// 🚗 רכבים — דרך ה-API החיצוני של תפעול 360 (‎open-api‎), במפתח נפרד מזה של ‎it-api‎.
// "תוכנית — יומן תחלופת רכבים ופיצול חשבוניות רכב (17.12.26).md", סעיף 2. המפתח: קריאה, write ליומן בלבד, ו-scope שכר.
//   TIFUL360_OPEN_API_URL  — כתובת הפונקציה ‎open-api‎
//   TIFUL360_OPEN_API_KEY  — המפתח שהונפק למשימון
//   TIFUL360_COMPANY_ID    — החברה בתפעול 360 (uuid)
// ---------------------------------------------------------------------------
class Tiful360Error extends Error {
  constructor(message, { status = 502, unknownResource = false } = {}) { super(message); this.status = status; this.unknownResource = unknownResource; }
}

const vehiclesEnabled = () => Boolean(env('TIFUL360_OPEN_API_URL') && env('TIFUL360_OPEN_API_KEY') && env('TIFUL360_COMPANY_ID'));

/** קריאה אחת ל-‎open-api‎. ‎{ rows, count }‎ / השורה. זורק ‎Tiful360Error‎ (‎unknownResource‎ — המשאב עוד לא קיים שם) */
async function openApi(action, resource, extra = {}) {
  if (!vehiclesEnabled()) throw new Tiful360Error('החיבור לרכבים בתפעול 360 אינו מוגדר', { status: 503 });
  let r;
  try {
    r = await fetch(env('TIFUL360_OPEN_API_URL'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env('TIFUL360_OPEN_API_KEY')}` },
      body: JSON.stringify({ action, resource, company_id: env('TIFUL360_COMPANY_ID'), ...extra }),
      signal: AbortSignal.timeout(20000)
    });
  } catch (err) {
    throw new Tiful360Error(`תפעול 360 לא ענה: ${err.message}`);
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok || data.ok === false) {
    const msg = String(data.error || `HTTP ${r.status}`);
    // מפתח / הרשאה שגויים שם — תקלה של החיבור (502), לא "לא מחובר" של המשתמש כאן
    const status = r.status >= 500 || r.status === 401 || r.status === 403 ? 502 : r.status;
    throw new Tiful360Error(msg, { status, unknownResource: /אינו מוכר/.test(msg) });
  }
  return data;
}

/** כל השורות לפי הסינון, בדפים של 200 (עד 5,000) */
async function listAll(resource, filters = [], extra = {}) {
  const out = [];
  for (let offset = 0; offset < 5000; offset += 200) {
    const d = await openApi('list', resource, { filters, limit: 200, offset, ...extra });
    out.push(...(d.rows ?? []));
    if ((d.rows ?? []).length < 200) break;
  }
  return out;
}

const createRow = (resource, data) => openApi('create', resource, { data });

module.exports = { register, onTaskCompleted, SOURCE, vehiclesEnabled, openApi, listAll, createRow, Tiful360Error };
