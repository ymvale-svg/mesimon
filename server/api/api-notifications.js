'use strict';
/**
 * 🔔 התראות באפליקציה.
 *   GET /api/notifications · POST /api/notifications/read
 *
 * פוצל מ-‎api.js‎ (17.12.26). נרשם במקום שבו היו הנתיבים, כדי שסדר ההתאמה של הנתב לא ישתנה.
 */
const D = require('../core').Db;
const { sendJson, readJson } = require('../core').HttpKit;
const { canSeeTask } = require('./api-shared');

function register(router) {
  // ---------------------------------------------------------------------------
  // התראות
  // ---------------------------------------------------------------------------

  router.get('/api/notifications', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    const rows = D.all(
      'SELECT * FROM notifications WHERE target_type = ? AND target_id = ? ORDER BY created_at DESC LIMIT 100',
      actor.type === 'vendor' ? 'vendor' : 'user', actor.id
    ).filter((n) => {
      /**
       * שכבת הגנה שנייה: התראה על משימה שהמשתמש אינו רשאי לראות אינה מוצגת.
       * זה מנקה גם התראות שנוצרו בעבר, כשהמנוע שלח כל התראה לכל מנהל בארגון,
       * ומונע דליפה של כותרת משימה של מחלקה אחרת דרך רשימת ההתראות.
       */
      if (!n.task_id) return true;
      const task = D.get('SELECT * FROM tasks WHERE id = ?', n.task_id);
      return !task || canSeeTask(actor, task);
    });
    // שם המשימה נשלח עם ההתראה. בלעדיו הממשק נאלץ לשלוח בקשה נפרדת לכל
    // משימה כדי להציג את שמה בכרטיס המוקפץ — בקשה לכל התראה.
    const titles = new Map();
    const taskTitle = (id) => {
      if (id === null || id === undefined) return null;
      if (!titles.has(id)) titles.set(id, D.get('SELECT title FROM tasks WHERE id = ?', id)?.title ?? null);
      return titles.get(id);
    };

    sendJson(res, 200, {
      notifications: rows.map((n) => ({
        id: n.id, kind: n.kind, title: n.title, body: n.body,
        taskId: n.task_id, taskTitle: taskTitle(n.task_id),
        isRead: !!n.is_read, createdAt: n.created_at
      })),
      unread: rows.filter((n) => !n.is_read).length
    });
  });

  router.post('/api/notifications/read', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    const { id } = await readJson(req);
    const targetType = actor.type === 'vendor' ? 'vendor' : 'user';
    if (id) D.run('UPDATE notifications SET is_read = 1 WHERE id = ? AND target_type = ? AND target_id = ?', Number(id), targetType, actor.id);
    else D.run('UPDATE notifications SET is_read = 1 WHERE target_type = ? AND target_id = ?', targetType, actor.id);
    sendJson(res, 200, { ok: true });
  });
}

module.exports = { register };
