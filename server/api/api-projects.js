'use strict';
/**
 * 📁 פרויקטים — רשימה, יצירה, עריכה ומחיקה.
 *   GET/POST /api/projects · PATCH/DELETE /api/projects/:id
 *
 * פוצל מ-‎api.js‎ (17.12.26). נרשם במקום שבו היו הנתיבים, כדי שסדר ההתאמה של הנתב לא ישתנה.
 */
const { forbidden, sendJson, badRequest, readJson, notFound } = require('../core').HttpKit;
const D = require('../core').Db;
const Cls = require('../core').Classification;
const Rules = require('../tasks').RulesEngine;
const P = require('../core').Permissions;
const { actorRef, hexColor, isVendor, requirePerm, visibleTemplates } = require('./api-shared');

function register(router, { assertMayEditProject, listProjectsFor, visibleProjectIds }) {
  // פרויקטים
  // ---------------------------------------------------------------------------

  router.get('/api/projects', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    if (isVendor(actor)) throw forbidden();
    sendJson(res, 200, { projects: listProjectsFor(actor) });
  });

  /**
   * הודעה למי שמונה אחראי המשימות בפרויקט.
   *
   * זו מינוי לתפקיד, לא שורה בטבלה: הפרויקט נכנס לרשימה "שלי" שלו, והוא זה
   * שיישאלו אותו על ההתקדמות. עד כה זה קרה בשקט לגמרי — מישהו בחר שם ברשימה
   * נפתחת, והממונה גילה זאת אם וכאשר הבחין בפרויקט חדש בתפריט.
   *
   * מי שמינה את עצמו אינו מקבל הודעה, כמו בכל שאר ההתראות במערכת.
   */
  /**
   * מתרגם בחירת פרויקט אב למזהה תקף, או ‎null‎.
   *
   * שומר על שתי רמות ומונע מעגל: פרויקט אינו יכול להיות אב של עצמו, ותת-פרויקט
   * שנבחר כאב מתורגם לאב שלו. בלי זה אפשר היה לבנות שרשרת שהצגתה בתפריט נכנסת
   * ללופ אינסופי.
   */
  function resolveParentProject(actor, raw, selfId = null) {
    if (!raw) return null;
    const parent = D.get('SELECT * FROM projects WHERE id = ?', Number(raw));
    if (!parent) throw badRequest('פרויקט האב אינו קיים');
    if (selfId && parent.id === selfId) throw badRequest('פרויקט אינו יכול להיות אב של עצמו');
    const rootId = parent.parent_project_id ?? parent.id;
    if (selfId && rootId === selfId) throw badRequest('לא ניתן לשייך פרויקט תחת תת-פרויקט שלו');
    // מי שרשאי לראות את האב רשאי לתלות תחתיו; ההרשאה ליצור פרויקט נבדקה ממילא
    const visible = visibleProjectIds(actor);
    if (visible !== null && !visible.has(rootId)) throw forbidden('אין לך גישה לפרויקט האב');
    return rootId;
  }

  function notifyProjectManager(projectId, managerId, projectName, actor) {
    if (!managerId || managerId === actor.id) return;
    if (D.get("SELECT 1 FROM users WHERE id = ? AND status = 'active'", managerId) === undefined) return;
    D.notify({
      targetType: 'user', targetId: managerId, kind: 'assignment',
      title: `${actor.name} מינה/תה אותך לאחראי משימות בפרויקט`,
      body: projectName
    });
  }

  router.post('/api/projects', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requirePerm(actor, 'create_project');
    const b = await readJson(req);
    const name = String(b.name ?? '').trim();
    if (!name) throw badRequest('נדרש שם פרויקט');
    /*
     * תת-פרויקט. שתי רמות בלבד, כמו בתתי-משימות: תת-פרויקט של תת-פרויקט נתלה
     * בפרויקט האב המקורי. עץ עמוק היה מחייב תפריט צד רקורסיבי, ובפועל מה
     * שנדרש הוא פרויקט וחלקיו.
     */
    const parentProjectId = resolveParentProject(actor, b.parentProjectId);

    const r = D.run(
      `INSERT INTO projects (name, description, manager_id, start_date, due_date, status, created_at, created_by, color, parent_project_id, status_owner_id)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      name, String(b.description ?? ''), b.managerId ? Number(b.managerId) : null,
      b.startDate || null, b.dueDate || null, b.status ?? 'active', D.nowIso(), actor.id, hexColor(b.color),
      parentProjectId,
      b.statusOwnerId ? Number(b.statusOwnerId) : null
    );
    const id = Number(r.lastInsertRowid);
    if (b.topic) {
      const c = Cls.parseClass(b.topic, b.sens);
      if (c.sens) D.run('UPDATE projects SET topic = ?, sens = ? WHERE id = ?', c.topic, c.sens, id);
    }

    // יצירה מתבנית
    if (b.templateId) {
      // בגבול הראייה: תבנית של מחלקה אחרת אינה זמינה גם אם המזהה שלה נשלח ידנית
      const tpl = visibleTemplates(actor).find((t) => t.id === Number(b.templateId) && t.kind === 'project');
      if (tpl) {
        const payload = JSON.parse(tpl.payload);
        const boardId = D.internalBoard().id;
        for (const title of payload.tasks ?? []) {
          const tr = D.run(
            `INSERT INTO tasks (title, project_id, board_id, status, priority, created_at, created_by, status_changed_at)
             VALUES (?,?,?,?,'normal',?,?,?)`,
            title, id, boardId, Rules.firstColumnKey(boardId), D.nowIso(), actor.id, D.nowIso()
          );
          D.audit(Number(tr.lastInsertRowid), actorRef(actor), 'created', `נוצרה מתבנית "${tpl.name}"`);
        }
      }
    }
    notifyProjectManager(id, b.managerId ? Number(b.managerId) : null, name, actor);
    sendJson(res, 201, { projects: listProjectsFor(actor) });
  });

  router.patch('/api/projects/:id', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requirePerm(actor, 'create_project');
    const project = D.get('SELECT * FROM projects WHERE id = ?', Number(ctx.params.id));
    if (!project) throw notFound();

    assertMayEditProject(actor, project);
    const b = await readJson(req);
    const nextManager = b.managerId !== undefined
      ? (b.managerId ? Number(b.managerId) : null)
      : project.manager_id;
    const nextParent = b.parentProjectId !== undefined
      ? resolveParentProject(actor, b.parentProjectId, project.id)
      : (project.parent_project_id ?? null);

    // 🔒 סיווג הפרויקט — חל על כל משימה בו שאין לה סיווג משלה. להקל — רק מי שהטבלה מתירה לו
    let classNext = null;
    if (b.topic !== undefined || b.sens !== undefined) {
      const next = Cls.parseClass(b.topic ?? project.topic, b.sens ?? project.sens);
      const cur = Cls.classView(project);
      const lowering = cur && (!next.sens || next.sens < cur.sens || next.topic !== cur.topic);
      if (lowering && !Cls.mayRead(Cls.scopeOf(actor), cur.topic, cur.sens)) {
        throw forbidden('רק מי שטבלת הרגישות מתירה לו את הסיווג הנוכחי רשאי להקל אותו');
      }
      classNext = next;
    }
    D.run(
      `UPDATE projects SET name = ?, description = ?, manager_id = ?, start_date = ?, due_date = ?,
                           status = ?, color = ?, parent_project_id = ?, status_owner_id = ? WHERE id = ?`,
      b.name ?? project.name, b.description ?? project.description,
      nextManager,
      b.startDate !== undefined ? (b.startDate || null) : project.start_date,
      b.dueDate !== undefined ? (b.dueDate || null) : project.due_date,
      b.status ?? project.status,
      b.color !== undefined ? hexColor(b.color) : (project.color ?? ''),
      nextParent,
      b.statusOwnerId !== undefined
        ? (b.statusOwnerId ? Number(b.statusOwnerId) : null)
        : (project.status_owner_id ?? null),
      project.id
    );
    if (classNext) D.run('UPDATE projects SET topic = ?, sens = ? WHERE id = ?', classNext.topic, classNext.sens, project.id);
    // רק כשהאחראי באמת התחלף — שמירת הפרויקט בלי לגעת בו אינה מינוי מחדש
    if (nextManager !== project.manager_id) {
      notifyProjectManager(project.id, nextManager, b.name ?? project.name, actor);
    }
    sendJson(res, 200, { projects: listProjectsFor(actor) });
  });

  /**
   * מחיקת פרויקט.
   *
   * מה שקורה בפועל, ולמה זה בטוח יחסית: המשימות אינן נמחקות — ‎project_id‎
   * מוגדר ‎ON DELETE SET NULL‎, והן עוברות ל"ללא פרויקט" בלוח. תתי-פרויקטים
   * עולים לרמה הראשית. מה שכן נמחק לצמיתות: הנעיצות והתמונות של הפרויקט.
   *
   * המספרים נספרים לפני המחיקה ומוחזרים ללקוח, כדי שההודעה תאמר מה קרה
   * בפועל ולא נוסח כללי. מחיקה שקטה של פרויקט עם ארבעים משימות היא בדיוק
   * הפעולה שאסור שתיראה כמו הצלחה חלקה.
   */
  router.delete('/api/projects/:id', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    const id = Number(ctx.params.id);
    const project = D.get('SELECT * FROM projects WHERE id = ?', id);
    if (!project) throw notFound('הפרויקט לא נמצא');

    /*
     * שתי בדיקות נפרדות, ושתיהן נדרשות.
     *
     * ‎assertMayEditProject‎ קובע על *מה* מותר לגעת: ראייה, ובעלות לרמת 'own'.
     * בלעדיו מנהל מחלקה מחק פרויקטים של מחלקות אחרות, שלא הופיעו אצלו ברשימה
     * כלל — בדיקת ההרשאה לבדה עברה, כי היא אינה יודעת על איזה פרויקט מדובר.
     *
     * ואחריה כלל המחיקה עצמו: עובד פנימי מוחק פרויקט שהוא פתח. מי שפתח פרויקט
     * ואינו יכול להסירו נזקק לאדמין כדי לנקות שם שהוקלד בטעות, ואז נשארות
     * במערכת שורות שאיש אינו מוחק.
     *
     * צר יותר מהעריכה במכוון: עריכה מותרת גם למי שמונה מנהל הפרויקט, ומחיקה
     * רק למי שפתח אותו. מינוי לתפקיד אינו רשות למחוק את מה שאחר הקים.
     */
    assertMayEditProject(actor, project);
    if (P.level(actor, 'create_project') !== true && project.created_by !== actor.id) {
      throw forbidden('אפשר למחוק רק פרויקט שפתחת');
    }

    const tasks = D.get('SELECT COUNT(*) c FROM tasks WHERE project_id = ?', id).c;
    const subs = D.get('SELECT COUNT(*) c FROM projects WHERE parent_project_id = ?', id).c;

    D.run('DELETE FROM projects WHERE id = ?', id);
    console.log(`[משימון] נמחק פרויקט "${project.name}" (#${id}) — ${tasks} משימות נותקו`);

    sendJson(res, 200, {
      projects: listProjectsFor(actor),
      name: project.name,
      tasksDetached: tasks,
      subProjectsDetached: subs
    });
  });

}

module.exports = { register };
