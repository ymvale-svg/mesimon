'use strict';
/**
 * ⚙️ הגדרות מערכת ומנוע כללים — מנהל מערכת.
 *   /api/admin/settings · /api/admin/rules · /api/admin/ai-usage · POST /api/admin/wipe
 *
 * פוצל מ-‎api.js‎ (17.12.26). נרשם במקום שבו היו הנתיבים, כדי שסדר ההתאמה של הנתב לא ישתנה.
 */
const { parseUrl, sendJson, readJson, badRequest, notFound } = require('../core').HttpKit;
const AiUsage = require('../integrations').AiUsage;
const MailDose = require('../mail').MailDose;
const WaReads = require('../whatsapp').WaReads;
const MailBulk = require('../mail').MailBulk;
const fs = require('node:fs');
const D = require('../core').Db;
const SettingsCatalog = require('../core').SettingsCatalog;
const Google = require('../integrations').GoogleAuth;
const Mailer = require('../integrations').Mailer;
const Claude = require('../integrations').Claude;
const Gmail = require('../integrations').Gmail;
const Zoom = require('../integrations').Zoom;
const Rules = require('../tasks').RulesEngine;
const P = require('../core').Permissions;
const AiTasks = require('../tasks').AiTasks;
const path = require('node:path');
const { actorRef, requireFullPerm } = require('./api-shared');

function register(router) {
  // ---------------------------------------------------------------------------
  // הגדרות ומנוע כללים — מנהל מערכת בלבד
  // ---------------------------------------------------------------------------

  /** 💰 עלות ה-AI — לפי תכונה, עובד, יום ומודל (‎?days=30‎). "תוכנית — חיסכון בקרדיטי AI.md", שלב 0 */
  router.get('/api/admin/ai-usage', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requireFullPerm(actor, 'manage_automations');
    const days = Number(parseUrl(req).searchParams.get('days') ?? 30);
    const report = AiUsage.report({ days });
    // 📉 המדרגה של כל עובד במינון המייל (‎mail-dose.js‎) — לראות מי ירד ולמה
    report.byUser = report.byUser.map((u) => (u.userId ? { ...u, dose: MailDose.summary(u.userId), reads: WaReads.stats(u.userId) } : u));
    // 📭 כמה מיילים סוננו בלי AI בתקופה (‎mail-bulk.js‎)
    report.bulk = MailBulk.countSince(new Date(`${report.from}T00:00:00Z`).toISOString());
    sendJson(res, 200, report);
  });

  router.get('/api/admin/settings', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requireFullPerm(actor, 'manage_automations');
    let dbSizeKb = null;
    try {
      dbSizeKb = Math.round(fs.statSync(D.DB_PATH).size / 1024);
    } catch { /* עדיין לא נוצר */ }

    sendJson(res, 200, {
      settings: D.systemSettings(),
      defaults: D.DEFAULT_SETTINGS,
      // 🗂 הטופס לפי לשוניות — מהקטלוג (‎core/settings-catalog.js‎), המקור היחיד לשם ולהסבר של כל הגדרה
      form: SettingsCatalog.formTabs(),
      // מצב החיבורים החיצוניים. בלי התצוגה הזו, מפתח שנמחק בשרת מבטל תכונה
      // שלמה בלי שום סימן בממשק — בדיוק מה שקרה לכניסה עם Google.
      integrations: {
        google: {
          enabled: Google.isEnabled(),
          missing: (process.env.GOOGLE_LOGIN_CLIENT_ID
            ? ['GOOGLE_LOGIN_CLIENT_ID', 'GOOGLE_LOGIN_CLIENT_SECRET']
            : ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']).filter((k) => !process.env[k])
        },
        mail: {
          ...Mailer.status(),
          missing: ['SMTP_HOST', 'SMTP_USER', 'SMTP_PASS'].filter((k) => !process.env[k])
        },
        publicUrl: D.getSetting('public_url', '') || process.env.PUBLIC_URL || null,
        // משימות AI: המודל
        ai: {
          ...Claude.status(),
          missing: ['ANTHROPIC_API_KEY'].filter((k) => !process.env[k])
        },
        gmail: {
          enabled: Gmail.isEnabled(),
          connected: D.get("SELECT COUNT(*) c FROM mail_connections WHERE state = 'ok'").c
        },
        // Zoom של החברה — קישורים לפגישות שנקבעות ממשימון
        zoom: {
          enabled: Zoom.isEnabled(),
          missing: Zoom.missing(),
          accounts: Zoom.accounts(),
          users: D.get('SELECT COUNT(*) c FROM zoom_users').c,
          linked: D.get("SELECT COUNT(*) c FROM users WHERE zoom_user_id IS NOT NULL AND status = 'active'").c
        }
      },
      storage: {
        ...D.STORAGE,
        dbSizeKb,
        installedAt: D.getSetting('installed_at', null),
        bootCount: Number(D.getSetting('boot_count', 0))
      },
      rules: D.all('SELECT * FROM automation_rules ORDER BY id').map((r) => ({
        id: r.id, name: r.name, triggerKey: r.trigger_key, actionKey: r.action_key,
        params: JSON.parse(r.params), enabled: !!r.enabled, builtIn: !!r.built_in, lastRunAt: r.last_run_at
      })),
      catalog: Rules.catalog(),
      matrix: P.matrixForDisplay(),
      roles: P.ROLES,
      roleLabels: P.ROLE_LABELS
    });
  });

  router.put('/api/admin/settings', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requireFullPerm(actor, 'manage_automations');
    const b = await readJson(req);
    for (const [key, value] of Object.entries(b.settings ?? {})) {
      if (!(key in D.DEFAULT_SETTINGS)) continue;
      // כתובת המערכת נכנסת לקישורי ההזמנות — סלאש עודף או כתובת בלי סכימה
      // היו מייצרים קישור שבור אצל הנמען
      if (key === 'public_url') {
        const clean = String(value ?? '').trim().replace(/\/+$/, '');
        if (clean && !/^https?:\/\/[^\s/]+/.test(clean)) {
          throw badRequest('כתובת המערכת חייבת להתחיל ב-https:// או ב-http://');
        }
        D.setSetting(key, clean);
        continue;
      }
      D.setSetting(key, value);
    }
    if (b.settings?.scheduler_interval_minutes) Rules.start();
    if (b.settings?.ai_poll_minutes) AiTasks.start();
    sendJson(res, 200, { settings: D.systemSettings() });
  });

  router.post('/api/admin/rules', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requireFullPerm(actor, 'manage_automations');
    const b = await readJson(req);
    const cat = Rules.catalog();
    if (!cat.triggers.some((t) => t.key === b.triggerKey)) throw badRequest('טריגר לא מוכר');
    if (!cat.actions.some((a) => a.key === b.actionKey)) throw badRequest('פעולה לא מוכרת');
    D.run(
      'INSERT INTO automation_rules (name, trigger_key, params, action_key, enabled, built_in, created_at) VALUES (?,?,?,?,?,0,?)',
      String(b.name ?? 'כלל חדש').trim(), b.triggerKey, JSON.stringify(b.params ?? {}), b.actionKey,
      b.enabled === false ? 0 : 1, D.nowIso()
    );
    sendJson(res, 201, { ok: true });
  });

  router.patch('/api/admin/rules/:id', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requireFullPerm(actor, 'manage_automations');
    const rule = D.get('SELECT * FROM automation_rules WHERE id = ?', Number(ctx.params.id));
    if (!rule) throw notFound();
    const b = await readJson(req);
    D.run(
      'UPDATE automation_rules SET name = ?, params = ?, enabled = ? WHERE id = ?',
      b.name ?? rule.name, JSON.stringify(b.params ?? JSON.parse(rule.params)),
      b.enabled === undefined ? rule.enabled : (b.enabled ? 1 : 0), rule.id
    );
    sendJson(res, 200, { ok: true });
  });

  router.delete('/api/admin/rules/:id', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requireFullPerm(actor, 'manage_automations');
    const rule = D.get('SELECT * FROM automation_rules WHERE id = ?', Number(ctx.params.id));
    if (!rule) throw notFound();
    if (rule.built_in) throw badRequest('לא ניתן למחוק כלל מובנה — ניתן לכבות אותו');
    D.run('DELETE FROM automation_rules WHERE id = ?', rule.id);
    sendJson(res, 200, { ok: true });
  });

  /**
   * אתחול תוכן המערכת — מוחק את כל המשימות, הפרויקטים, הספקים והמשתמשים
   * למעט המשתמש המבצע. ההגדרות וכללי האוטומציה נשמרים.
   * מיועד לניקוי נתוני ההדגמה לפני תחילת עבודה אמיתית.
   */
  router.post('/api/admin/wipe', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requireFullPerm(actor, 'manage_users');
    const { confirm } = await readJson(req);
    if (String(confirm ?? '').trim() !== 'אתחול') {
      throw badRequest('נדרש אישור מפורש כדי לאתחל את המערכת');
    }

    const before = {
      tasks: D.get('SELECT COUNT(*) c FROM tasks').c,
      projects: D.get('SELECT COUNT(*) c FROM projects').c,
      vendors: D.get('SELECT COUNT(*) c FROM vendors').c,
      users: D.get('SELECT COUNT(*) c FROM users').c
    };

    // מחיקת הקבצים מהדיסק — מחיקת השורות לבדה משאירה אותם יתומים
    for (const att of D.all('SELECT stored_name FROM attachments')) {
      try {
        fs.rmSync(path.join(D.UPLOADS_DIR, att.stored_name), { force: true });
      } catch { /* הקובץ כבר אינו קיים */ }
    }

    // סדר המחיקה: המשימות תחילה, כדי שהמחיקה המדורגת תשחרר את לוג הבקרה
    D.run('DELETE FROM tasks');
    D.run('DELETE FROM audit_log');
    D.run('DELETE FROM notifications');
    D.run('DELETE FROM projects');
    D.run('DELETE FROM vendors');          // גורר גם את בורדי הספקים
    D.run('DELETE FROM templates');
    D.run('DELETE FROM saved_filters');
    D.run('DELETE FROM users WHERE id != ?', actor.id);
    D.run("DELETE FROM sessions WHERE NOT (actor_type = 'user' AND actor_id = ?)", actor.id);

    D.audit(null, actorRef(actor), 'system_wipe',
      `אותחל תוכן המערכת: ${before.tasks} משימות, ${before.projects} פרויקטים, ${before.vendors} ספקים, ${before.users - 1} משתמשים`);

    sendJson(res, 200, { ok: true, removed: { ...before, users: before.users - 1 } });
  });

  router.post('/api/admin/rules/run', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requireFullPerm(actor, 'manage_automations');
    sendJson(res, 200, { summary: Rules.runOnce() });
  });
}

module.exports = { register };
