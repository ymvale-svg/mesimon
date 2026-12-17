'use strict';
/**
 * עזרים משותפים לנקודות הקצה — הרשאות על משימה, הצגת משימה, פרויקטים, מחלקות, סטטוסים.
 * פוצל מ-‎api.js‎ (17.12.26) כדי שכל קובץ ‎api-*.js‎ יוכל לייבא אותם ישירות, בלי להעביר אותם ב-‎register‎.
 */
const D = require('../core').Db;
const P = require('../core').Permissions;
const Cls = require('../core').Classification;
const AiTasks = require('../tasks').AiTasks;
const MailScan = require('../mail').MailScan;
const Secretariat = require('../core').Secretariat;
const { forbidden, notFound, badRequest } = require('../core').HttpKit;

const PRIORITIES = [
  { key: 'low', label: 'נמוכה', color: '#94a3b8' },
  { key: 'normal', label: 'רגילה', color: '#3b82f6' },
  { key: 'high', label: 'גבוהה', color: '#f59e0b' },
  { key: 'urgent', label: 'דחוף', color: '#dc2626' }
];

/**
 * סטטוסי בקרה.
 *
 * נבדלים מהסטטוס של הבורד (חדש / בטיפול / הושלם), שהוא מקומו של הכרטיס
 * בזרימת העבודה. זה מצב הבקרה של הנושא — האם קיים, האם לבחינה, האם לא
 * רלוונטי — וזו השאלה שנשאלת במבט מאקרו על פרויקט.
 *
 * הרשימה אינה בקוד אלא בטבלה שהמשתמש בונה. מה שנשאר כאן: לוח הצבעים שמוצע
 * בבורר, והרשימה שממנה נזרעת רשימה חדשה — כדי שמי שמתחיל לא יתחיל מדף חלק.
 */
const STATUS_PALETTE = [
  '#a9d08e', '#e2efda', '#bfbfbf', '#cc7a7a',
  '#d9e1f2', '#f8cbad', '#fff2cc', '#b4a7d6'
];

const DEFAULT_STATUS_LIST = [
  { label: 'אישור', color: '#a9d08e' },
  { label: 'קיים להעלות', color: '#e2efda' },
  { label: 'לא להתייחס', color: '#bfbfbf' },
  { label: 'לבחינה', color: '#cc7a7a' },
  { label: 'כמעט קיים', color: '#d9e1f2' },
  { label: 'בפעילות', color: '#f8cbad' },
  { label: 'הצהרה אפשר במיידי', color: '#fff2cc' },
  { label: 'מכון בקרה', color: '#b4a7d6' }
];

const statusList = (userId) => (userId
  ? D.all('SELECT * FROM task_statuses WHERE user_id = ? ORDER BY position, id', userId)
    .map((s) => ({ id: s.id, label: s.label, color: s.color, position: s.position }))
  : []);

/**
 * הסטטוס שיוצג למשימה — ורק אם הוא שייך לרשימה שהוחלה על הפרויקט שלה.
 *
 * זו האכיפה של "השימוש ברמת פרויקט": משימה שסומנה בסטטוס, ואחר כך הפרויקט
 * שלה עבר לרשימה אחרת או שהרשימה בוטלה, לא תיצבע בצבע שאינו קיים יותר
 * בהקשר שלה. הסימון נשמר במסד ויחזור אם הרשימה תוחל שוב.
 */
function taskTrackStatus(task) {
  if (!task.track_status_id || !task.project_id) return null;
  const owner = D.get('SELECT status_owner_id FROM projects WHERE id = ?', task.project_id)?.status_owner_id;
  if (!owner) return null;
  const row = D.get('SELECT * FROM task_statuses WHERE id = ? AND user_id = ?', task.track_status_id, owner);
  return row ? { id: row.id, label: row.label, color: row.color } : null;
}

const isVendor = (actor) => actor.type === 'vendor';

const isManagerial = (actor) => actor.type === 'user' && (actor.role === 'admin' || actor.role === 'manager');

function requirePerm(actor, action) {
  if (!P.may(actor, action)) throw forbidden();
}

function requireFullPerm(actor, action) {
  if (!P.can(actor, action)) throw forbidden();
}

function getTaskOr404(id) {
  const task = D.get('SELECT * FROM tasks WHERE id = ?', Number(id));
  if (!task) throw notFound('המשימה לא נמצאה');
  return task;
}

const projectOf = (task) => (task.project_id ? D.get('SELECT * FROM projects WHERE id = ?', task.project_id) : null);

/**
 * צבע הפרויקט. כשלא נבחר צבע נגזר אחד יציב מהמזהה, כדי שכל פרויקט יהיה
 * מובחן במבט כבר מהרגע הראשון — צבע שנשאר קבוע בין טעינות ובין משתמשים.
 */
const PROJECT_COLORS = ['#0f766e', '#c2410c', '#2563eb', '#7c3aed', '#be123c', '#0891b2', '#65a30d', '#a16207'];

const projectColor = (project) => (project ? project.color || PROJECT_COLORS[project.id % PROJECT_COLORS.length] : null);

/** צבע מתקבל רק בתבנית hex — הערך נכנס ישירות ל-style בממשק */
const hexColor = (value) => (/^#[0-9a-fA-F]{6}$/.test(String(value ?? '')) ? String(value) : '');

const boardOf = (task) => D.get('SELECT * FROM boards WHERE id = ?', task.board_id);

/**
 * "המחלקה שלי" בשאילתה: המחלקה ותתי-המחלקות שלה, כפרמטר אחד בתבנית JSON —
 * ‎`t.department_id ${DEPT_IN}`‎ עם ‎deptsParam(actor)‎. כך מנהל של מחלקה
 * ראשית רואה גם את תתי-המחלקות שלה, בלי לבנות רשימת סימני שאלה משתנה.
 */
const DEPT_IN = 'IN (SELECT value FROM json_each(?))';

const deptsParam = (actor) => JSON.stringify(P.actorDepartmentIds(actor));

const subtreeParam = (id) => JSON.stringify(D.departmentSubtree(id));

/** המחלקה של האחראי על המשימה — נדרש להכרעה על משימות ארגוניות */
function assigneeDepartmentId(task) {
  if (task.assignee_type !== 'user' || !task.assignee_id) return null;
  return D.get('SELECT department_id FROM users WHERE id = ?', task.assignee_id)?.department_id ?? null;
}

/**
 * מי מותר לי להטיל עליו אחריות על משימה.
 *
 * הבדיקה הייתה מוטבעת ב-POST בלבד, ו-PATCH ופעולת האצווה שינו אחראי בלי
 * לבדוק אותה כלל: עובד שאין לו ‎assign_department_task‎ יכול היה לפתוח
 * משימה לעצמו — מה שמותר — ומיד אחר כך להעביר אותה בעריכה לכל אדם בארגון.
 * חילוץ לפונקציה אחת סוגר את הפער ומחיל אותו גם על האחראים הנוספים.
 *
 * הקצאה לספק נבדקת גם היא כאן, וכך אין מסלול כתיבה שמדלג עליה.
 */
function assertMayAssignTo(actor, type, id) {
  if (!id) return;
  if (type === 'vendor') {
    requirePerm(actor, 'assign_task_to_vendor');
    if (!D.get('SELECT id FROM vendors WHERE id = ?', id)) throw badRequest('הספק שנבחר אינו קיים');
    return;
  }
  if (type !== 'user' || actor.type !== 'user' || id === actor.id) return;

  /*
   * מזכירות החברה: מנהל מחלקה (ומעלה) פותח משימה למזכירה — גם כשהיא יושבת
   * במחלקה אחרת, ומעבר להיררכיה הרגילה (‎server/secretariat.js‎).
   */
  if (Secretariat.mayRequest(actor, Number(id))) return;

  // הקצאה לאדם אחר אינה מובנת מאליה: עובד פנימי יוצר משימות לעצמו, ורק אם
  // הוענקה לו הרשאה אישית (או שהוא מנהל ומעלה) הוא מקצה לאחרים במחלקתו.
  const lvl = P.level(actor, 'assign_department_task');
  if (lvl === false) throw forbidden('אין לך הרשאה להקצות משימה לאדם אחר');
  const target = D.get('SELECT id, full_name, role, department_id FROM users WHERE id = ?', Number(id));
  if (!target) throw badRequest('המשתמש שנבחר אינו קיים');

  /*
   * היררכיה, בכל המערכת — גם לתפקידים שההרשאה שלהם רחבה לכל הארגון:
   *   • הנהלה מטילה משימות רק על המנהלים שמתחתיה, והם מחליטים אם להעביר
   *     הלאה — לא ישירות על עובד מן השורה. "מתחתיה": מנהלי המחלקה שלה
   *     ותתי-המחלקות; חבר הנהלה בלי מחלקה — מנהלי כל המחלקות.
   *   • כל השאר (כולל מנהל מערכת ואדמין-על) — רק לעובדים שמתחתיהם: המחלקה
   *     שלהם ותתי-המחלקות שלה.
   */
  if (actor.role === 'executive') {
    const isManager = target.role === 'manager'
      || Boolean(D.get('SELECT 1 FROM departments WHERE manager_user_id = ?', target.id));
    if (!isManager) throw forbidden(`הנהלה משייכת משימות רק למנהלים שמתחתיה, והם מעבירים הלאה — ל${target.full_name} אין תפקיד ניהולי`);
    if (actor.departmentId && !P.inActorDepartments(actor, target.department_id ?? null)) {
      throw forbidden(`${target.full_name} לא מהמנהלים שמתחתיך`);
    }
    return;
  }
  if (!P.inActorDepartments(actor, target.department_id ?? null)) {
    throw forbidden(`${target.full_name} לא בצוות שלך — אפשר לשייך משימה רק לעובדים שמתחתיך`);
  }
}

/**
 * קליטת רשימת האחראים הנוספים מהבקשה.
 *
 * מתקבלת גם כמערך אובייקטים וגם כמערך מחרוזות בתבנית ‎'user:3'‎ — זו התבנית
 * שהבוררים בממשק עובדים בה ממילא, ותרגום בלקוח היה מזמין אי-התאמה.
 *
 * האחראי הראשי מסונן מהרשימה: אותו אדם פעמיים אינו שתי אחריויות, והוא היה
 * מייצר גם התראה כפולה.
 */
function parseExtraAssignees(raw, primaryType, primaryId) {
  if (!Array.isArray(raw)) return null;   // ‎null‎ = השדה לא נשלח, אין לגעת
  const seen = new Set();
  const out = [];
  for (const entry of raw) {
    let type; let id;
    if (typeof entry === 'string') {
      const [t, i] = entry.split(':');
      type = t; id = Number(i);
    } else {
      type = entry?.type ?? entry?.assigneeType;
      id = Number(entry?.id ?? entry?.assigneeId);
    }
    if (!['user', 'vendor'].includes(type) || !Number.isInteger(id) || id <= 0) continue;
    if (type === primaryType && id === Number(primaryId)) continue;
    const key = `${type}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ type, id });
  }
  return out;
}

/** כתיבת האחראים הנוספים — החלפה מלאה, ולא מיזוג */
function setExtraAssignees(taskId, list, actor) {
  for (const e of list) assertMayAssignTo(actor, e.type, e.id);
  D.run('DELETE FROM task_assignees WHERE task_id = ?', taskId);
  for (const e of list) {
    D.run(
      `INSERT INTO task_assignees (task_id, assignee_type, assignee_id, added_at, added_by)
       VALUES (?, ?, ?, ?, ?)`,
      taskId, e.type, e.id, D.nowIso(), actor.type === 'user' ? actor.id : null
    );
  }
}

/**
 * אילו תבניות השחקן רואה.
 *
 * תבנית שייכת למחלקה, ועובדי מחלקה אחת אינם רואים את של השנייה: בורר
 * תבניות שמערבב את כל הארגון הוא רשימה שאי אפשר למצוא בה דבר, ותבנית של
 * מחלקה אחרת גם אינה רלוונטית למי שאינו בה.
 *
 * מנהל מערכת ואדמין רואים הכול — הם אלה שמנהלים את התבניות במסך ההגדרות.
 * תבנית ללא מחלקה היא ארגונית ונראית לכולם, וזה גם מצבן של תבניות שנוצרו
 * לפני ההפרדה.
 */
function visibleTemplates(actor) {
  if (P.isOrgWide(actor)) return D.all('SELECT * FROM templates ORDER BY kind, name');
  return D.all(
    `SELECT * FROM templates
      WHERE department_id IS NULL OR department_id = ?
      ORDER BY kind, name`,
    actor.departmentId ?? -1
  );
}

const shapeTemplate = (t) => ({
  id: t.id,
  kind: t.kind,
  name: t.name,
  payload: JSON.parse(t.payload),
  departmentId: t.department_id ?? null,
  departmentName: t.department_id
    ? (D.get('SELECT name FROM departments WHERE id = ?', t.department_id)?.name ?? null)
    : null,
  updatedAt: t.updated_at ?? null,
  updatedBy: t.updated_by ? (D.get('SELECT full_name FROM users WHERE id = ?', t.updated_by)?.full_name ?? null) : null,
  createdAt: t.created_at
});

/** תבנית לפי מזהה, בגבול הראייה של השחקן — 404 ולא 403, כדי לא לאשר קיום */
function templateOr404(actor, id) {
  const tpl = D.get('SELECT * FROM templates WHERE id = ?', Number(id));
  if (!tpl) throw notFound('התבנית לא נמצאה');
  if (!P.isOrgWide(actor)
      && tpl.department_id !== null
      && tpl.department_id !== (actor.departmentId ?? null)) {
    throw notFound('התבנית לא נמצאה');
  }
  return tpl;
}

/** האחראים הנוספים על המשימה, מעבר לאחראי הראשי שיושב על השורה עצמה */
const extraAssigneesOf = (task) => (task?.id
  ? D.all('SELECT assignee_type, assignee_id FROM task_assignees WHERE task_id = ?', task.id)
  : []);

/**
 * "אני אחראי נוסף על המשימה הזו", כפרדיקט SQL.
 *
 * תת-שאילתת ‎EXISTS‎ ולא ‎JOIN‎, וזה לא עניין של טעם: ‎/api/tasks‎ אינה
 * ‎SELECT DISTINCT‎, ו-JOIN לטבלת הקישור היה משכפל כל משימה לפי מספר
 * האחראים עליה — משימה עם שני אחראים הייתה מופיעה פעמיים בלוח, בטבלת
 * הבקרה ובייצוא.
 *
 * שני סימני שאלה: הסוג והמזהה.
 */
const EXTRA_ASSIGNEE_SQL = `EXISTS (
  SELECT 1 FROM task_assignees ta
   WHERE ta.task_id = t.id AND ta.assignee_type = ? AND ta.assignee_id = ?
)`;

/**
 * מה כל שחקן רשאי לראות: ההרשאות הרגילות, ומעליהן הסיווג לפי נושא ורמת
 * רגישות (‎ai/classification.js‎). הסיווג רק מצמצם — משימה מסווגת נשארת
 * גלויה למשתתפים בה ולמי שטבלת הרגישות מתירה, גם אם הוא בהנהלה או מנהל מערכת.
 */
function canSeeTask(actor, task) {
  return canSeeTaskByRole(actor, task) && Cls.mayReadTask(actor, task);
}

/** מה כל שחקן רשאי לראות לפי התפקיד — הבורדים נפרדים, וההיקף נקבע לפי התפקיד */
function canSeeTaskByRole(actor, task) {
  const board = boardOf(task);
  if (!board) return false;
  const extras = extraAssigneesOf(task);

  if (isVendor(actor)) {
    /*
     * ספק רואה את הבורד שלו ואת המשימות שהוקצו לו — או משימה בבורד הפנימי
     * שהוא אחראי נוסף עליה. השנייה היא מה שמאפשר "עובד פנימי אחראי, וספק
     * אחראי איתו": המשימה נשארת בבורד הפנימי, ולכן היא אינה מגיעה לספק דרך
     * הבורד שלו אלא דרך השיוך בלבד.
     */
    if (extras.some((e) => e.assignee_type === 'vendor' && e.assignee_id === actor.id)) return true;
    return board.type === 'vendor' && board.vendor_id === actor.id && task.assignee_id === actor.id;
  }

  // הנהלה ומעלה רואים את כל הארגון
  if (P.isOrgWide(actor)) return true;

  if (actor.role === 'manager') {
    // מנהל מחלקה: משימות המחלקה שלו, ומשימות ארגוניות של אנשיה
    if (board.type === 'vendor') return P.may(actor, 'view_vendor_boards');
    return P.isInActorDepartment(actor, task, assigneeDepartmentId(task))
      || P.isTaskParticipant(actor, task, projectOf(task), extras);
  }

  // עובד פנימי: רק בבורד הפנימי, ורק משימות שהוא חלק מהן — אלא אם הוענקה לו
  // הרשאה אישית לראות את כל המחלקה, ואז אותו היקף כמו למנהל המחלקה
  if (board.type !== 'internal') return false;
  if (P.isTaskParticipant(actor, task, projectOf(task), extras)) return true;
  return P.level(actor, 'view_internal_board') === 'department'
    && P.isInActorDepartment(actor, task, assigneeDepartmentId(task));
}

/**
 * בדיקת הרשאה על משימה, עם המחלקה של האחראי — הכרחית להכרעה על משימות
 * ארגוניות. עוטף את P.canOnTask כדי שאף קורא לא ישכח את הפרמטר הזה.
 */
function mayOnTask(actor, action, task, project = null) {
  return Cls.mayReadTask(actor, task)
    && P.canOnTask(actor, action, task, project, assigneeDepartmentId(task), extraAssigneesOf(task));
}

function assertVisible(actor, task) {
  if (!canSeeTask(actor, task)) throw forbidden('אין לך הרשאה לצפות במשימה זו');
}

const columnsOf = (boardId) => D.boardColumns(boardId);

const columnMeta = (boardId, key) => D.get('SELECT * FROM board_columns WHERE board_id = ? AND key = ?', boardId, key);

function assigneeName(task) {
  if (!task.assignee_id) return null;
  if (task.assignee_type === 'vendor') {
    const v = D.get('SELECT name FROM vendors WHERE id = ?', task.assignee_id);
    return v ? v.name : null;
  }
  const u = D.get('SELECT full_name FROM users WHERE id = ?', task.assignee_id);
  return u ? u.full_name : null;
}

/** שם של אחראי לפי סוג ומזהה — אותה גזירה כמו assigneeName, בלי שורת משימה */
function partyName(type, id) {
  if (!id) return null;
  const row = type === 'vendor'
    ? D.get('SELECT name AS n FROM vendors WHERE id = ?', id)
    : D.get('SELECT full_name AS n FROM users WHERE id = ?', id);
  return row ? row.n : null;
}

/** האחראים הנוספים בצורה שהלקוח מציג — סוג, מזהה ושם */
const shapeExtraAssignees = (taskId) => D.all(
  `SELECT assignee_type, assignee_id FROM task_assignees
    WHERE task_id = ? ORDER BY assignee_type, assignee_id`, taskId
).map((r) => ({
  type: r.assignee_type,
  id: r.assignee_id,
  name: partyName(r.assignee_type, r.assignee_id)
})).filter((r) => r.name);   // אחראי שנמחק מהמערכת אינו מוצג כשורה ריקה

const isOverdue = (task, final) =>
  !!task.due_date && !final && !task.archived && new Date(task.due_date).getTime() < Date.now();

/**
 * ייצוג מקוצר של תת-משימה — רק מה שנדרש לשורה בטבלה ולרשימה בכרטיס האב.
 *
 * לא ‎shapeTask‎ המלא: הוא מריץ כתריסר שאילתות לכל משימה (קבצים, תגובות,
 * צ'קליסט, תלות), ובטבלת בקרה עם חמישים שורות זה מאות שאילתות למסך אחד.
 */
function shapeSubtask(task) {
  const col = columnMeta(task.board_id, task.status);
  const final = col ? !!col.is_final : false;
  return {
    id: task.id,
    title: task.title,
    assigneeType: task.assignee_type,
    assigneeId: task.assignee_id,
    assigneeName: assigneeName(task),
    extraAssignees: shapeExtraAssignees(task.id),
    status: task.status,
    statusLabel: col ? col.label : task.status,
    statusColor: col ? col.color : '#94a3b8',
    statusShort: task.status_short ?? '',
    isFinal: final,
    priority: task.priority,
    dueDate: task.due_date,
    overdue: isOverdue(task, final),
    // לתת-משימה ברמה השנייה — כמה תתי-משימות יש תחתיה
    subtasksTotal: D.get('SELECT COUNT(*) c FROM tasks WHERE parent_task_id = ? AND archived = 0', task.id).c
  };
}

/** עומק ההיררכיה: משימת-אב = 1, משימה תחתיה = 2, תת-משימה = 3 */
const MAX_TASK_DEPTH = 3;

function taskDepth(task) {
  let depth = 1;
  const seen = new Set([task.id]);
  for (let cur = task.parent_task_id; cur && !seen.has(cur) && depth < 10; depth += 1) {
    seen.add(cur);
    cur = D.get('SELECT parent_task_id FROM tasks WHERE id = ?', cur)?.parent_task_id ?? null;
  }
  return depth;
}

/** גובה הענף מתחת למשימה: בלי ילדים = 1, עם ילדים = 2, עם נכדים = 3 */
function subtreeHeight(taskId, guard = 0) {
  if (guard > MAX_TASK_DEPTH) return guard;
  const kids = D.all('SELECT id FROM tasks WHERE parent_task_id = ?', taskId);
  return 1 + kids.reduce((m, k) => Math.max(m, subtreeHeight(k.id, guard + 1)), 0);
}

/**
 * קביעת משימת-אב למשימה קיימת (עריכה). נבדק: האב גלוי לי, אינו המשימה עצמה
 * או אחת מצאצאיה (מעגל), והעץ שנוצר אינו עמוק משלוש רמות.
 */
function assertMayReparent(actor, task, parentId) {
  if (!parentId) return null;
  const parent = getTaskOr404(parentId);
  assertVisible(actor, parent);
  for (let cur = parent, i = 0; cur && i < 10; i += 1) {
    if (cur.id === task.id) throw badRequest('אי אפשר לשים משימה תחת עצמה או תחת תת-משימה שלה');
    cur = cur.parent_task_id ? D.get('SELECT id, parent_task_id FROM tasks WHERE id = ?', cur.parent_task_id) : null;
  }
  if (taskDepth(parent) + subtreeHeight(task.id) > MAX_TASK_DEPTH) {
    throw badRequest('עד שלוש רמות: משימת-אב ← משימה ← תת-משימה. למשימה הזו יש תתי-משימות, ולכן היא לא יכולה לרדת לרמה הזו');
  }
  return parent.id;
}

/** ייצוג משימה לממשק, כולל שדות נגזרים */
function shapeTask(task, actor, { withDetails = false } = {}) {
  const board = boardOf(task);
  const col = columnMeta(task.board_id, task.status);
  const final = col ? !!col.is_final : false;
  const project = projectOf(task);

  const checklist = D.all('SELECT * FROM checklist_items WHERE task_id = ? ORDER BY position, id', task.id);
  const checklistDone = checklist.filter((c) => c.done).length;
  const track = taskTrackStatus(task);

  const dependency = task.depends_on_task_id
    ? D.get('SELECT id, title, status, board_id FROM tasks WHERE id = ?', task.depends_on_task_id)
    : null;
  let dependencyBlocking = false;
  if (dependency) {
    const depCol = columnMeta(dependency.board_id, dependency.status);
    dependencyBlocking = !(depCol && depCol.is_final);
  }

  const base = {
    id: task.id,
    title: task.title,
    description: task.description,
    projectId: task.project_id,
    projectName: project ? project.name : null,
    projectColor: projectColor(project),
    boardId: task.board_id,
    boardType: board ? board.type : null,
    boardName: board ? board.name : null,
    assigneeType: task.assignee_type,
    assigneeId: task.assignee_id,
    assigneeName: assigneeName(task),
    extraAssignees: shapeExtraAssignees(task.id),
    status: task.status,
    statusLabel: col ? col.label : task.status,
    statusColor: col ? col.color : '#94a3b8',
    isFinal: final,
    priority: task.priority,
    priorityLabel: PRIORITIES.find((p) => p.key === task.priority)?.label ?? task.priority,
    dueDate: task.due_date,
    createdAt: task.created_at,
    completedAt: task.completed_at,
    activateAt: task.activate_at,
    scheduled: !!task.activate_at && new Date(task.activate_at).getTime() > Date.now(),
    isRecurring: !!task.is_recurring,
    recurrenceFreq: task.recurrence_freq,
    recurrencePolicy: task.recurrence_policy,
    archived: !!task.archived,
    escalated: !!task.escalated,
    overdue: isOverdue(task, final),
    checklistTotal: checklist.length,
    checklistDone,
    dependsOnTaskId: task.depends_on_task_id,
    dependency: dependency ? { id: dependency.id, title: dependency.title, blocking: dependencyBlocking } : null,
    statusShort: task.status_short ?? '',
    // "📅 פגישה לקביעה" — מחכה שתיקבע לה פגישה (‎meetings.js‎)
    meetingPending: Boolean(task.meeting_pending),
    // משימה למזכירות — נסגרת לבד כשנקבעה מתוכה פגישה
    secretaryRequest: Boolean(task.secretary_request),
    // מי ביקש — במשימה למזכירות, הפגישה נקבעת כברירת מחדל ביומן שלו
    requestedBy: task.secretary_request ? task.created_by : null,
    requestedByName: task.secretary_request && task.created_by
      ? D.get('SELECT full_name FROM users WHERE id = ?', task.created_by)?.full_name ?? null
      : null,
    // מוזגה לתוך משימה ותיקה (פרק 11ב) — הכרטיס מפנה אליה
    mergedInto: task.merged_into_task_id
      ? { id: task.merged_into_task_id, title: D.get('SELECT title FROM tasks WHERE id = ?', task.merged_into_task_id)?.title ?? '' }
      : null,
    trackStatusId: track?.id ?? null,
    trackStatusLabel: track?.label ?? null,
    trackStatusColor: track?.color ?? null,
    // אילו סטטוסים אפשר לבחור למשימה הזו — נגזר מהרשימה שהוחלה על הפרויקט
    trackOptions: project?.status_owner_id ? statusList(project.status_owner_id) : [],
    parentTaskId: task.parent_task_id ?? null,
    // רמה בעץ (1–3) — מתחת לרמה 3 אין "＋ תת-משימה"
    depth: taskDepth(task),
    parentTitle: task.parent_task_id
      ? D.get('SELECT title FROM tasks WHERE id = ?', task.parent_task_id)?.title ?? null
      : null,
    // מונה בלבד בתצוגה המקוצרת; הרשימה עצמה נשלחת רק ב-withDetails
    subtasksTotal: D.get('SELECT COUNT(*) c FROM tasks WHERE parent_task_id = ?', task.id).c,
    subtasksOpen: D.get(
      `SELECT COUNT(*) c FROM tasks t
         LEFT JOIN board_columns bc ON bc.board_id = t.board_id AND bc.key = t.status
        WHERE t.parent_task_id = ? AND t.archived = 0 AND COALESCE(bc.is_final, 0) = 0`,
      task.id
    ).c,
    /*
     * "הפעולה הבאה" — תת-המשימה הפתוחה עם היעד הקרוב. זו השורה שמופיעה
     * בטבלת הבקרה לצד משימת-האב, וזה מה שהמשתמש ביקש: משימה מתמשכת שהסטטוס
     * של הפעולה הבאה בה מתעדכן כל הזמן.
     *
     * משימה בלי יעד נופלת לסוף ולא לראש, אחרת היא הייתה מסתירה תת-משימה
     * דחופה עם תאריך.
     */
    activeSubtask: (() => {
      const row = D.get(
        `SELECT t.* FROM tasks t
           LEFT JOIN board_columns bc ON bc.board_id = t.board_id AND bc.key = t.status
          WHERE t.parent_task_id = ? AND t.archived = 0 AND COALESCE(bc.is_final, 0) = 0
          ORDER BY COALESCE(t.due_date, '9999-12-31'), t.id LIMIT 1`,
        task.id
      );
      return row && Cls.mayReadTask(actor, row) ? shapeSubtask(row) : null;
    })(),
    // 🔒 הסיווג של המשימה עצמה, ומה שהיא יורשת מהפרויקט כשאין לה משלה
    classification: Cls.classView(task),
    inheritedClassification: !Cls.classView(task) && project ? Cls.classView(project) : null,
    departmentId: task.department_id ?? null,
    departmentName: task.department_id
      ? D.get('SELECT name FROM departments WHERE id = ?', task.department_id)?.name ?? null
      : null,
    // רמזי הרשאה ברמת המשימה — מאפשרים לטבלה להציג עריכה במקום רק למי שרשאי
    canEdit: mayOnTask(actor, 'edit_delete_task', task, project),
    canChangeStatus: mayOnTask(actor, 'change_task_status', task, project)
      && !(isVendor(actor) && actor.readOnly),
    attachmentsCount: D.get('SELECT COUNT(*) c FROM attachments WHERE task_id = ?', task.id).c,
    // מספר הקבצים השונים (ולא הגרסאות) — לחישוב "+N" מדויק בשורת המשימה
    filesCount: D.get('SELECT COUNT(DISTINCT filename) c FROM attachments WHERE task_id = ?', task.id).c,
    // הגרסה האחרונה של כל קובץ — כדי שהקובץ יוצג בשורת המשימה עצמה ולא רק במקום נפרד
    attachments: D.all(
      `SELECT id, filename, mime, size, version FROM attachments a
        WHERE task_id = ? AND version = (SELECT MAX(version) FROM attachments WHERE task_id = a.task_id AND filename = a.filename)
        ORDER BY created_at DESC LIMIT 4`, task.id
    ).map((a) => ({ id: a.id, filename: a.filename, mime: a.mime, size: a.size, version: a.version })),
    commentsCount: D.get(
      `SELECT COUNT(*) c FROM comments
        WHERE task_id = ? AND checklist_item_id IS NULL${isVendor(actor) ? ' AND internal = 0' : ''}`,
      task.id
    ).c,
    // משימת AI — מצב המעקב בקצרה, לתגית בשורה. ‎null‎ במשימה רגילה
    ai: isVendor(actor) ? null : AiTasks.summaryFor(task.id)
  };

  if (!withDetails) return base;

  const hideInternal = isVendor(actor);
  const comments = D.all(
    `SELECT * FROM comments
      WHERE task_id = ? AND checklist_item_id IS NULL${hideInternal ? ' AND internal = 0' : ''}
      ORDER BY created_at`,
    task.id
  ).map((c) => ({
    id: c.id,
    body: c.body,
    internal: !!c.internal,
    createdAt: c.created_at,
    authorType: c.author_type,
    authorId: c.author_id,
    authorName:
      c.author_type === 'vendor'
        ? D.get('SELECT name FROM vendors WHERE id = ?', c.author_id)?.name ?? 'ספק'
        : c.author_type === 'user'
          ? D.get('SELECT full_name FROM users WHERE id = ?', c.author_id)?.full_name ?? 'משתמש'
          : 'המערכת',
    // הקבצים שצורפו להודעה הזו — מוצגים בתוכה ולא רק ברשימת הקבצים הכללית
    attachments: D.all(
      'SELECT id, filename, size, mime, version FROM attachments WHERE comment_id = ? ORDER BY id', c.id
    )
  }));

  const attachments = D.all('SELECT * FROM attachments WHERE task_id = ? ORDER BY filename, version DESC', task.id).map((a) => ({
    id: a.id,
    filename: a.filename,
    version: a.version,
    size: a.size,
    mime: a.mime,
    createdAt: a.created_at,
    uploaderType: a.uploader_type,
    uploaderName:
      a.uploader_type === 'vendor'
        ? D.get('SELECT name FROM vendors WHERE id = ?', a.uploader_id)?.name ?? 'ספק'
        : D.get('SELECT full_name FROM users WHERE id = ?', a.uploader_id)?.full_name ?? 'משתמש',
    // ההרשאה נגזרת בשרת ולא בלקוח, אחרת כל מסך היה מחשב אותה מחדש אחרת
    canDelete: mayDeleteAttachment(actor, a, task),
    // קובץ שצורף להודעה בשרשור — המחיקה תסיר אותו גם משם, ויש לומר זאת
    commentId: a.comment_id ?? null
  }));

  // הספק אינו רואה את לוג הבקרה הפנימי
  const history = hideInternal
    ? []
    : D.all('SELECT * FROM audit_log WHERE task_id = ? ORDER BY created_at DESC, id DESC', task.id);

  return {
    ...base,
    // ההתכתבות המלאה של משימת AI, לפאנל בכרטיס המשימה
    aiDetail: isVendor(actor) ? null : AiTasks.detailFor(task.id),
    // משימה שנולדה ממייל: הקישור אליו — רק למי שהמייל בתיבה שלו; העותק של המייל (‎mail‎) — לכל מי שרואה את המשימה
    source: isVendor(actor) || !task.source ? null : {
      type: task.source,
      link: actor.type === 'user' ? MailScan.sourceLink(task, actor.id) : null,
      mail: task.source === 'email' ? MailScan.sourceMailOf(task) : null
    },
    // 💡 איך לסגור — רק לבעל התיבה שממנה נוצרה המשימה
    closure: actor.type === 'user' ? MailScan.closureForTask(task.id, actor.id) : null,
    checklist: checklist.map((c) => ({
      id: c.id, text: c.text, done: !!c.done, note: c.note ?? '',
      commentsCount: D.get(
        `SELECT COUNT(*) c FROM comments
          WHERE checklist_item_id = ?${isVendor(actor) ? ' AND internal = 0' : ''}`, c.id
      ).c
    })),
    comments,
    attachments,
    history: history.map((h) => ({
      id: h.id,
      action: h.action,
      details: h.details,
      actorName: h.actor_name || 'המערכת',
      actorType: h.actor_type,
      createdAt: h.created_at
    })),
    columns: columnsOf(task.board_id).map((c) => ({ key: c.key, label: c.label, color: c.color, isFinal: !!c.is_final })),
    /*
     * תתי-המשימות, בסדר שבו הן נקראות: הפתוחות לפי יעד ואחריהן הסגורות.
     * מסוננות לפי מה שהצופה רשאי לראות — תת-משימה היא משימה, וייתכן שהיא
     * הוקצתה למחלקה אחרת שאינה בתחומו.
     */
    subtasks: D.all(
      `SELECT t.*, COALESCE(bc.is_final, 0) fin FROM tasks t
         LEFT JOIN board_columns bc ON bc.board_id = t.board_id AND bc.key = t.status
        WHERE t.parent_task_id = ?
        ORDER BY fin, COALESCE(t.due_date, '9999'), t.id`,
      task.id
    ).filter((s) => canSeeTask(actor, s)).map((s) => shapeSubtask(s)),
    permissions: {
      edit: mayOnTask(actor, 'edit_delete_task', task, project),
      changeStatus: mayOnTask(actor, 'change_task_status', task, project) && !(isVendor(actor) && actor.readOnly),
      approve: P.may(actor, 'approve_vendor_output'),
      comment: !(isVendor(actor) && actor.readOnly),
      upload: !(isVendor(actor) && actor.readOnly),
      seeInternal: !hideInternal
    }
  };
}

function actorRef(actor) {
  return { type: actor.type === 'vendor' ? 'vendor' : 'user', id: actor.id, name: actor.name };
}

/** ניקוי תיוגים @שם והפקת רשימת משתמשים מתויגים */
function extractMentions(body) {
  const users = D.all("SELECT id, full_name FROM users WHERE status = 'active'");
  const found = new Set();
  for (const u of users) {
    if (body.includes(`@${u.full_name}`)) found.add(u.id);
  }
  return [...found];
}

/**
 * מי רשאי למחוק קובץ מהמשימה.
 *
 * מי שהעלה אותו — קובץ שהועלה בטעות, בשם שגוי או בגרסה לא נכונה, צריך
 * להיות בר-הסרה בידי מי שעשה את הטעות. ובנוסף מי שרשאי לערוך את המשימה:
 * הוא האחראי על תוכנה, וקובץ שגוי שנתקע בה הוא בעיה שלו.
 *
 * ספק מוחק את שלו בלבד, ואינו נוגע בקבצים של הצוות.
 *
 * בשונה מתגובה, שמנהל מערכת אינו מוחק בכוונה — שיחה שאפשר לערוך בדיעבד
 * אינה תיעוד — קובץ הוא תוצר עבודה ולא אמירה, ותיקונו אינו שינוי של מה
 * שנאמר. המחיקה עצמה נרשמת ביומן ואינה נעלמת.
 */
function mayDeleteAttachment(actor, att, task) {
  const myType = isVendor(actor) ? 'vendor' : 'user';
  if (att.uploader_type === myType && att.uploader_id === actor.id) return true;
  if (isVendor(actor)) return false;
  return mayOnTask(actor, 'edit_delete_task', task, projectOf(task));
}

const departmentName = (id) => (id ? D.get('SELECT name FROM departments WHERE id = ?', id)?.name ?? '' : '');

module.exports = {
  PRIORITIES,
  STATUS_PALETTE,
  DEFAULT_STATUS_LIST,
  statusList,
  taskTrackStatus,
  isVendor,
  isManagerial,
  requirePerm,
  requireFullPerm,
  getTaskOr404,
  projectOf,
  PROJECT_COLORS,
  projectColor,
  hexColor,
  boardOf,
  DEPT_IN,
  deptsParam,
  subtreeParam,
  assigneeDepartmentId,
  assertMayAssignTo,
  parseExtraAssignees,
  setExtraAssignees,
  visibleTemplates,
  shapeTemplate,
  templateOr404,
  extraAssigneesOf,
  EXTRA_ASSIGNEE_SQL,
  canSeeTask,
  canSeeTaskByRole,
  mayOnTask,
  assertVisible,
  columnsOf,
  columnMeta,
  assigneeName,
  partyName,
  shapeExtraAssignees,
  isOverdue,
  shapeSubtask,
  MAX_TASK_DEPTH,
  taskDepth,
  subtreeHeight,
  assertMayReparent,
  shapeTask,
  actorRef,
  extractMentions,
  departmentName,
  mayDeleteAttachment
};
