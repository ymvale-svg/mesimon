'use strict';
/**
 * 🏠 דף הבית — הלוח האישי של העובד.
 *   GET /api/home
 *
 * פוצל מ-‎api.js‎ (17.12.26). נרשם במקום שבו היו הנתיבים, כדי שסדר ההתאמה של הנתב לא ישתנה.
 */
const D = require('../core').Db;
const P = require('../core').Permissions;
const Cls = require('../core').Classification;
const { sendJson } = require('../core').HttpKit;
const { EXTRA_ASSIGNEE_SQL, canSeeTask, isVendor, shapeTask } = require('./api-shared');

function register(router) {
  // דף הבית
  // ---------------------------------------------------------------------------

  router.get('/api/home', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    const now = Date.now();

    // "המשימות שלי" בדף הבית — גם אלה שאני אחראי נוסף עליהן. אחראי שאינו רואה
    // את המשימה במסך שהוא פותח בבוקר אינו אחראי בפועל.
    const actorParty = actor.type === 'vendor' ? 'vendor' : 'user';
    const mine = D.all(
      `SELECT t.* FROM tasks t
         JOIN boards b ON b.id = t.board_id
         LEFT JOIN board_columns c ON c.board_id = t.board_id AND c.key = t.status
        WHERE t.archived = 0
          AND (t.activate_at IS NULL OR t.activate_at <= ?)
          AND ((t.assignee_type = ? AND t.assignee_id = ?) OR ${EXTRA_ASSIGNEE_SQL})`,
      D.nowIso(), actorParty, actor.id, actorParty, actor.id
    ).map((t) => shapeTask(t, actor));

    const openMine = mine.filter((t) => !t.isFinal);

    /**
     * משימות שהושלמו ועדיין לא ירדו לארכיון. משימה שסומנה כהושלמה נעלמה עד כה
     * מהמסך באותו רגע, ולא היה שום מקום לראות מה נסגר או לחזור אליו — ומכאן
     * התחושה שהמשימה נמחקה. הן נשארות כאן עד שהאוטומציה מעבירה אותן לארכיון
     * (ברירת המחדל: שלושה ימים מההשלמה).
     */
    const recentlyDone = mine
      .filter((t) => t.isFinal && t.completedAt)
      .sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt));

    /**
     * משימות המחלקה שאינן שלי. מנהל מחלקה צריך לראות במה הצוות שלו עסוק בלי
     * לעבור ללוח ולסנן — זה מה שהופך את דף הבית שלו לכלי ניהול ולא רק לרשימה
     * אישית. ההיקף נגזר מאותה הרשאה שקובעת מה הוא רואה בכל מקום אחר, ולכן גם
     * עובד שקיבל הרשאה אישית לראות את המחלקה מקבל את הכרטיס.
     */
    /*
     * מי רואה את חלון משימות המחלקה: כל מי שמשויך למחלקה ורשאי לראות את
     * הבורד הפנימי ברמת מחלקה או רחבה ממנה.
     *
     * ‎=== 'department'‎ בלבד היה כאן, וזה היה באג: ההרשאה היא ‎'department'‎
     * למנהל מחלקה אבל ‎true‎ למנהל מערכת ולהנהלה — כלומר דווקא מי שרשאי
     * לראות הכי הרבה ננעל החוצה מהחלון. ההנחה הייתה ש"המחלקה שלי" ו"כל
     * הארגון" חופפים אצלו; היא נכונה רק בארגון עם מחלקה אחת, ומרגע שנוספה
     * מחלקה שנייה היא מטעה. מנהל מערכת שמנהל גם מחלקה הוא המקרה הרגיל כאן.
     */
    const seesDepartment = !isVendor(actor)
      && !!actor.departmentId
      && ['department', true].includes(P.level(actor, 'view_internal_board'));

    /*
     * משימות המחלקה — עבודת הצוות, ולא שלי.
     *
     * המשימות האישיות שלי מסוננות: הן יושבות ב"המשימות שלי", וחזרתן לכאן
     * הופכת את החלון מתמונת מצב של הצוות לרשימה שאני מופיע בה פעמיים.
     *
     * החריג הוא משימה שיש עליה אחראי נוסף. שם אני לא לבד — זו עבודה משותפת
     * שהצוות שותף לה, וההסתרה הייתה מעלימה ממנהל המחלקה בדיוק את המשימות
     * שיש בהן יותר מאדם אחד, כלומר את אלה שהתיאום בהן חשוב מכול.
     */
    const departmentTasks = seesDepartment
      ? D.all(
          `SELECT t.* FROM tasks t
             JOIN boards b ON b.id = t.board_id
            WHERE b.type = 'internal' AND t.archived = 0
              AND (t.activate_at IS NULL OR t.activate_at <= ?)
              AND NOT (
                t.assignee_type = 'user' AND t.assignee_id = ?
                AND NOT EXISTS (SELECT 1 FROM task_assignees ta WHERE ta.task_id = t.id)
              )
              AND (
                t.department_id = ?
                OR (t.department_id IS NULL AND t.assignee_type = 'user'
                    AND t.assignee_id IN (SELECT id FROM users WHERE department_id = ?))
              )`,
          D.nowIso(), actor.id, actor.departmentId, actor.departmentId
        ).filter((t) => Cls.mayReadTask(actor, t)).map((t) => shapeTask(t, actor)).filter((t) => !t.isFinal)
      : [];

    let awaitingApproval = [];
    if (P.may(actor, 'approve_vendor_output')) {
      awaitingApproval = D.all(
        `SELECT t.* FROM tasks t JOIN boards b ON b.id = t.board_id
          WHERE b.type = 'vendor' AND t.archived = 0
            AND t.status IN ('pending_team_review','in_team_review','uploaded')`
      ).filter((t) => Cls.mayReadTask(actor, t)).map((t) => shapeTask(t, actor));
    } else if (isVendor(actor)) {
      awaitingApproval = mine.filter((t) => ['pending_team_review', 'in_team_review', 'uploaded'].includes(t.status));
    }

    /**
     * פיד העדכונים — כלי של מנהל המערכת, על כל הארגון.
     *
     * בעבר הוצג לכל העובדים, מצומצם למשימות ולפרויקטים של כל אחד. בפועל רק מי
     * שאחראי על המערכת כולה צריך לראות "מה זז בארגון" ברצף אחד; לעובד יש את
     * ההתראות ואת ההיסטוריה בכרטיס המשימה. לכן ההרשאה היא שורה במטריצה
     * (‎view_activity_feed‎), ומי שאין לו אותה מקבל מערך ריק — והשאילתה כלל
     * אינה רצה, כך שאי אפשר לחלץ את המידע גם בעקיפין.
     *
     * מה שאני עצמי עשיתי אינו עדכון בשבילי: הפיד נועד לומר מה קרה בלי
     * שהסתכלתי, ושורה על כל פעולה שלי הייתה בולעת את מה שאחרים עשו.
     */
    let feed = [];
    if (P.may(actor, 'view_activity_feed')) {
      feed = D.all(
        `SELECT a.*, t.title AS task_title FROM audit_log a
           JOIN tasks t ON t.id = a.task_id
          WHERE NOT (a.actor_type = ? AND a.actor_id = ?)
          ORDER BY a.created_at DESC, a.id DESC LIMIT 120`,
        'user', actor.id
      ).filter((row) => {
        // שכבת הגנה שנייה: ההרשאה לפיד אינה תחליף להרשאה על המשימה
        const task = D.get('SELECT * FROM tasks WHERE id = ?', row.task_id);
        return task && canSeeTask(actor, task);
      }).slice(0, 60).map((row) => ({
        id: row.id, action: row.action, details: row.details,
        actorName: row.actor_name || 'המערכת',
        // הממשק מבדיל חזותית בין עדכון של אדם לעדכון של המערכת
        actorType: row.actor_type ?? 'system',
        taskId: row.task_id,
        taskTitle: row.task_title, createdAt: row.created_at
      }));
    }

    /**
     * הודעות שתויגתי בהן. זה מה שאדם אחר ביקש ממני במפורש, ולכן הוא הדבר
     * שהכי לא צריך להיעלם — ובפיד הכללי הוא נבלע בין עדכוני סטטוס.
     *
     * הערה פנימית אינה נשלחת לספק, גם אם תויג בה בטעות.
     */
    const mentions = isVendor(actor) ? [] : D.all(
      `SELECT c.id, c.body, c.internal, c.created_at, c.author_type, c.author_id,
              c.task_id, t.title AS task_title
         FROM comment_mentions m
         JOIN comments c ON c.id = m.comment_id
         JOIN tasks t ON t.id = c.task_id
        WHERE m.user_id = ?
        ORDER BY c.created_at DESC, c.id DESC LIMIT 40`,
      actor.id
    ).filter((row) => {
      const task = D.get('SELECT * FROM tasks WHERE id = ?', row.task_id);
      return task && canSeeTask(actor, task);
    }).slice(0, 8).map((row) => ({
      id: row.id,
      body: row.body,
      internal: !!row.internal,
      createdAt: row.created_at,
      taskId: row.task_id,
      taskTitle: row.task_title,
      authorName: row.author_type === 'vendor'
        ? D.get('SELECT name FROM vendors WHERE id = ?', row.author_id)?.name ?? 'ספק'
        : D.get('SELECT full_name FROM users WHERE id = ?', row.author_id)?.full_name ?? 'משתמש'
    }));

    const weekAhead = openMine
      .filter((t) => t.dueDate && new Date(t.dueDate).getTime() <= now + 7 * 24 * 60 * 60 * 1000)
      .sort((a, b) => new Date(a.dueDate) - new Date(b.dueDate));

    sendJson(res, 200, {
      widgets: {
        mine: openMine.length,
        overdue: openMine.filter((t) => t.overdue).length,
        urgent: openMine.filter((t) => t.priority === 'urgent').length,
        awaitingApproval: awaitingApproval.length
      },
      tasks: { mine: openMine, awaitingApproval, recentlyDone, department: departmentTasks },
      // כמה ימים משימה שהושלמה נשארת כאן — הממשק אומר זאת למשתמש במקום להסתיר
      archiveAfterDays: Number(D.getSetting('archive_done_after_days', 3)),
      feed,
      mentions,
      weekAhead
    });
  });

}

module.exports = { register };
