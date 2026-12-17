'use strict';
/**
 * 📋 הגדרות הלוח ומסך הבקרה — עמודות מותאמות, רשימת סטטוסי הבקרה, ייצוא הבקרה לאקסל.
 *   /api/boards/:id/columns · /api/status-list · GET /api/tracker/export
 *
 * פוצל מ-‎api.js‎ (17.12.26). נרשם במקום שבו היו הנתיבים, כדי שסדר ההתאמה של הנתב לא ישתנה.
 */
const D = require('../core').Db;
const { notFound, readJson, badRequest, sendJson, forbidden, parseUrl } = require('../core').HttpKit;
const crypto = require('node:crypto');
const Rules = require('../tasks').RulesEngine;
const Xlsx = require('../core').XlsxWrite;
const { DEFAULT_STATUS_LIST, DEPT_IN, STATUS_PALETTE, canSeeTask, columnMeta, columnsOf, deptsParam, hexColor, isVendor, requireFullPerm, shapeTask, statusList } = require('./api-shared');

function register(router, { ownedProjectIds }) {
  // --- עמודות מותאמות אישית לבורד ---

  router.post('/api/boards/:id/columns', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requireFullPerm(actor, 'manage_automations');
    const board = D.get('SELECT * FROM boards WHERE id = ?', Number(ctx.params.id));
    if (!board) throw notFound();
    const b = await readJson(req);
    const label = String(b.label ?? '').trim();
    if (!label) throw badRequest('נדרשת כותרת לעמודה');
    const key = String(b.key ?? '').trim() || `col_${crypto.randomBytes(3).toString('hex')}`;
    const maxPos = D.get('SELECT COALESCE(MAX(position), -1) p FROM board_columns WHERE board_id = ?', board.id).p;
    const finalCol = D.get('SELECT position FROM board_columns WHERE board_id = ? AND is_final = 1', board.id);
    const position = finalCol ? finalCol.position : maxPos + 1;
    if (finalCol) D.run('UPDATE board_columns SET position = position + 1 WHERE board_id = ? AND position >= ?', board.id, position);
    D.run('INSERT INTO board_columns (board_id, key, label, position, is_final, color) VALUES (?,?,?,?,0,?)',
      board.id, key, label, position, hexColor(b.color) || '#8b5cf6');
    sendJson(res, 201, { columns: columnsOf(board.id) });
  });

  /**
   * שינוי סטטוס קיים — שם, צבע ומיקום בזרימה. המפתח עצמו אינו ניתן לשינוי:
   * הוא שמור בכל משימה, בכל כלל אוטומציה ובכל מסנן שמור, ושינויו היה מנתק
   * אותם מהסטטוס בלי שדבר על המסך ירמז על כך.
   */
  router.patch('/api/boards/:boardId/columns/:id', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requireFullPerm(actor, 'manage_automations');
    const col = D.get('SELECT * FROM board_columns WHERE id = ? AND board_id = ?',
      Number(ctx.params.id), Number(ctx.params.boardId));
    if (!col) throw notFound('הסטטוס לא נמצא');
    const b = await readJson(req);

    const label = b.label !== undefined ? String(b.label).trim() : col.label;
    if (!label) throw badRequest('נדרשת כותרת לסטטוס');
    D.run('UPDATE board_columns SET label = ?, color = ? WHERE id = ?',
      label, b.color !== undefined ? (hexColor(b.color) || col.color) : col.color, col.id);

    // הזזה בזרימה: הסטטוס הסופי נשאר אחרון, אחרת הסדר מפסיק לתאר את התהליך
    if (b.move === 'up' || b.move === 'down') {
      const dir = b.move === 'up' ? -1 : 1;
      const neighbour = D.get(
        `SELECT * FROM board_columns WHERE board_id = ? AND is_final = ? AND position ${dir < 0 ? '<' : '>'} ?
          ORDER BY position ${dir < 0 ? 'DESC' : 'ASC'} LIMIT 1`,
        col.board_id, col.is_final, col.position
      );
      if (neighbour) {
        D.run('UPDATE board_columns SET position = ? WHERE id = ?', neighbour.position, col.id);
        D.run('UPDATE board_columns SET position = ? WHERE id = ?', col.position, neighbour.id);
      }
    }
    sendJson(res, 200, { columns: columnsOf(col.board_id) });
  });

  /**
   * מחיקת סטטוס. משימות שיושבות בו מועברות לסטטוס אחר שנבחר במפורש — מחיקה
   * שמשאירה משימות עם סטטוס שאינו קיים מוציאה אותן מכל תצוגה ומכל דוח, והן
   * נעלמות בלי שאיש שם לב.
   */
  router.delete('/api/boards/:boardId/columns/:id', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requireFullPerm(actor, 'manage_automations');
    const col = D.get('SELECT * FROM board_columns WHERE id = ? AND board_id = ?',
      Number(ctx.params.id), Number(ctx.params.boardId));
    if (!col) throw notFound('הסטטוס לא נמצא');
    if (col.is_final) throw badRequest('לא ניתן למחוק את הסטטוס הסופי — בלעדיו אי אפשר לסגור משימה');
    if (D.get('SELECT COUNT(*) c FROM board_columns WHERE board_id = ?', col.board_id).c <= 2) {
      throw badRequest('בבורד חייבים להישאר לפחות שני סטטוסים');
    }

    const inUse = D.get('SELECT COUNT(*) c FROM tasks WHERE board_id = ? AND status = ?', col.board_id, col.key).c;
    const moveTo = String(new URL(req.url, 'http://x').searchParams.get('moveTo') ?? '');
    if (inUse) {
      const target = D.get('SELECT key FROM board_columns WHERE board_id = ? AND key = ? AND id <> ?',
        col.board_id, moveTo, col.id);
      if (!target) throw badRequest(`${inUse} משימות נמצאות בסטטוס הזה — יש לבחור לאיזה סטטוס להעביר אותן`);
      D.run('UPDATE tasks SET status = ?, status_changed_at = ? WHERE board_id = ? AND status = ?',
        target.key, D.nowIso(), col.board_id, col.key);
    }
    D.run('DELETE FROM board_columns WHERE id = ?', col.id);
    sendJson(res, 200, { columns: columnsOf(col.board_id), moved: inUse });
  });

  // --- רשימת סטטוסי הבקרה ---

  /*
   * הרשימה אישית: כל אחד בונה את שלו, ומחיל אותה על פרויקטים. אין כאן הרשאת
   * ניהול — משתמש עורך את הרשימה שלו ואינו נוגע באחרת, וזה נאכף בכל שאילתה
   * דרך ‎user_id‎.
   */
  const hexOk = (v) => /^#[0-9a-fA-F]{6}$/.test(String(v ?? ''));

  router.get('/api/status-list', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    if (isVendor(actor)) throw forbidden();
    sendJson(res, 200, {
      statuses: statusList(actor.id),
      palette: STATUS_PALETTE,
      // הרשימות הקיימות בארגון, לבחירה בפרויקט
      lists: D.all(
        `SELECT u.id, u.full_name, COUNT(s.id) c
           FROM users u JOIN task_statuses s ON s.user_id = u.id
          WHERE u.status = 'active'
          GROUP BY u.id ORDER BY u.full_name`
      ).map((r) => ({ ownerId: r.id, ownerName: r.full_name, count: r.c }))
    });
  });

  router.post('/api/status-list', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    if (isVendor(actor)) throw forbidden();
    const b = await readJson(req);

    // זריעה מהרשימה המוצעת, כדי שלא להתחיל מדף חלק
    if (b.seed) {
      if (statusList(actor.id).length) throw badRequest('לרשימה שלך יש כבר סטטוסים');
      DEFAULT_STATUS_LIST.forEach((s, i) => D.run(
        'INSERT INTO task_statuses (user_id, label, color, position, created_at) VALUES (?,?,?,?,?)',
        actor.id, s.label, s.color, i, D.nowIso()
      ));
      return sendJson(res, 201, { statuses: statusList(actor.id) });
    }

    const label = String(b.label ?? '').trim();
    if (!label) throw badRequest('נדרש שם לסטטוס');
    if (!hexOk(b.color)) throw badRequest('נדרש צבע תקין');
    const pos = D.get('SELECT COALESCE(MAX(position), -1) + 1 p FROM task_statuses WHERE user_id = ?', actor.id).p;
    D.run('INSERT INTO task_statuses (user_id, label, color, position, created_at) VALUES (?,?,?,?,?)',
      actor.id, label.slice(0, 60), String(b.color), pos, D.nowIso());
    sendJson(res, 201, { statuses: statusList(actor.id) });
  });

  router.patch('/api/status-list/:id', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    const row = D.get('SELECT * FROM task_statuses WHERE id = ? AND user_id = ?', Number(ctx.params.id), actor.id);
    if (!row) throw notFound('הסטטוס לא נמצא');
    const b = await readJson(req);
    const label = b.label !== undefined ? String(b.label).trim().slice(0, 60) : row.label;
    if (!label) throw badRequest('נדרש שם לסטטוס');
    const color = b.color !== undefined ? String(b.color) : row.color;
    if (!hexOk(color)) throw badRequest('נדרש צבע תקין');
    D.run('UPDATE task_statuses SET label = ?, color = ?, position = ? WHERE id = ?',
      label, color, b.position !== undefined ? Number(b.position) : row.position, row.id);
    sendJson(res, 200, { statuses: statusList(actor.id) });
  });

  router.delete('/api/status-list/:id', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    const row = D.get('SELECT * FROM task_statuses WHERE id = ? AND user_id = ?', Number(ctx.params.id), actor.id);
    if (!row) throw notFound('הסטטוס לא נמצא');
    /*
     * מחיקה מותרת גם כשהסטטוס בשימוש. ‎ON DELETE SET NULL‎ מחזיר את המשימות
     * ללא סטטוס במקום למנוע את המחיקה — חסימה הייתה מכריחה לעבור משימה-משימה
     * כדי לתקן טעות בשם של סטטוס.
     */
    const inUse = D.get('SELECT COUNT(*) c FROM tasks WHERE track_status_id = ?', row.id).c;
    D.run('DELETE FROM task_statuses WHERE id = ?', row.id);
    sendJson(res, 200, { statuses: statusList(actor.id), cleared: inUse });
  });

  // --- ייצוא מסך הבקרה לאקסל ---

  /**
   * אותה טבלה שעל המסך, כקובץ.
   *
   * נבנה בשרת ולא בדפדפן: הסינון לפי מה שהמשתמש רשאי לראות חייב להיאכף במקום
   * שבו הוא נאכף בכל מקום אחר, וקובץ שנבנה בלקוח מכיל בהכרח רק את מה שכבר
   * הגיע אליו — כלומר גם את מגבלות התצוגה, וגם אין בו ערובה לנכונות.
   *
   * החתכים זהים למסך במכוון: משימות-אב בלבד, בלי מה שהושלם, ולפי היקף
   * "שלי" או כל הארגון. קובץ שמכיל משהו אחר ממה שנראה על המסך הוא מלכודת.
   */
  router.get('/api/tracker/export', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    if (isVendor(actor) || !D.trackerAccess(actor.id)) throw forbidden();
    const q = parseUrl(req).searchParams;
    const projectId = q.get('projectId') ? Number(q.get('projectId')) : null;
    /*
     * שלושה חתכים, כמו במסך: שלי, המחלקה שלי, וכל הארגון. הקובץ חייב לצאת
     * זהה למה שמוצג — אחרת מי שמוריד אקסל מקבל טבלה אחרת מזו שהסתכל עליה.
     */
    const scope = q.get('scope') === 'all' ? 'all'
      : q.get('scope') === 'department' ? 'department' : 'mine';

    const owned = scope === 'mine' ? ownedProjectIds(actor) : null;
    // חתך המחלקה נמדד לפי האחראי, בדיוק כמו בלקוח
    const team = scope === 'department'
      ? new Set(D.all(`SELECT id FROM users WHERE department_id ${DEPT_IN}`, deptsParam(actor)).map((u) => u.id))
      : null;
    /*
     * אותו כלל שבמסך: המחלקה היא העבודה של הצוות, בנפרד מהעבודה שלי. משימה
     * שאני האחראי היחיד עליה כבר נמצאת בחתך "שלי", ומקומה אינו כאן — אלא אם
     * יש עליה אחראי נוסף מהצוות, ואז זו עבודה משותפת.
     */
    const forTeam = (t) => {
      const others = D.all(
        'SELECT assignee_id FROM task_assignees WHERE task_id = ? AND assignee_type = ?', t.id, 'user'
      ).filter((e) => team.has(e.assignee_id) && e.assignee_id !== actor.id);
      if (t.assignee_type === 'user' && t.assignee_id === actor.id) return others.length > 0;
      return team.has(t.assignee_id) || others.length > 0;
    };

    const rows = D.all(
      `SELECT t.* FROM tasks t
         JOIN boards b ON b.id = t.board_id
        WHERE b.type = 'internal' AND t.archived = 0 AND t.parent_task_id IS NULL
          ${projectId ? 'AND t.project_id = ?' : ''}
        ORDER BY t.due_date IS NULL, t.due_date, t.id`,
      ...(projectId ? [projectId] : [])
    ).filter((t) => canSeeTask(actor, t))
      .filter((t) => !columnMeta(t.board_id, t.status)?.is_final)
      .filter((t) => !owned || owned.has(t.project_id))
      .filter((t) => !team || forTeam(t));

    const header = ['פרויקט', 'משימה', 'תאריך יעד', 'סטטוס בקרה', 'סטטוס מקוצר', 'סטטוס',
      'תת-משימה', 'אחראי', 'אחראים נוספים', 'ספק', 'תאריך יעד של תת-המשימה'];
    const body = rows.map((t) => {
      const shaped = shapeTask(t, actor);
      const sub = shaped.activeSubtask;
      /*
       * הספק, משני מקורות: אחראי נוסף על המשימה (המשימה נשארת בבורד הפנימי),
       * או האחראי על תת-המשימה הפעילה. אותה גזירה שהעמודה במסך עושה.
       */
      const vendors = [
        ...(shaped.extraAssignees ?? []).filter((e) => e.type === 'vendor').map((e) => e.name),
        ...(sub?.assigneeType === 'vendor' ? [sub.assigneeName] : []),
        ...(sub?.extraAssignees ?? []).filter((e) => e.type === 'vendor').map((e) => e.name)
      ].filter(Boolean);
      return [
        shaped.projectName ?? 'ללא פרויקט',
        shaped.title,
        Rules.formatDate(t.due_date),
        shaped.trackStatusLabel ?? '',
        shaped.statusShort,
        shaped.statusLabel,
        sub ? sub.title : '',
        sub ? (sub.assigneeName ?? '') : '',
        (shaped.extraAssignees ?? []).filter((e) => e.type === 'user').map((e) => e.name).join(', '),
        [...new Set(vendors)].join(', '),
        sub ? Rules.formatDate(sub.dueDate) : ''
      ];
    });

    const file = Xlsx.build([header, ...body], {
      // מספר הרוחבים חייב להישאר זהה למספר הכותרות
      sheetName: 'בקרת משימות',
      widths: [20, 38, 14, 18, 30, 16, 34, 20, 24, 22, 16]
    });
    // התאריך בשם הקובץ, כדי ששני דוחות בתיקיית ההורדות לא יידרסו זה על זה
    const stamp = D.nowIso().slice(0, 10);
    res.writeHead(200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-length': file.length,
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(`בקרת משימות ${stamp}.xlsx`)}`,
      'x-content-type-options': 'nosniff'
    });
    res.end(file);
  });
}

module.exports = { register };
