'use strict';
/**
 * 🖼️ תמונות של פרויקט — לוגו וגלריה.
 *   /api/projects/:id/images · /api/project-images/:id
 *
 * פוצל מ-‎api.js‎ (17.12.26). נרשם במקום שבו היו הנתיבים, כדי שסדר ההתאמה של הנתב לא ישתנה.
 */
const D = require('../core').Db;
const { forbidden, notFound, sendJson, readJson, badRequest } = require('../core').HttpKit;
const Cls = require('../core').Classification;
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');
const P = require('../core').Permissions;
const { DEPT_IN, deptsParam, isVendor, requirePerm } = require('./api-shared');

function register(router, { assertMayEditProject, isPreviewable, listProjectsFor, shapeDepartment, sortedDepartments, visibleProjectIds }) {
  // ---------------------------------------------------------------------------
  // תמונות של פרויקט — לוגו וגלריית הדמיות
  // ---------------------------------------------------------------------------

  const shapeProjectImage = (r) => ({
    id: r.id, kind: r.kind, filename: r.filename, mime: r.mime, size: r.size,
    caption: r.caption ?? '', createdAt: r.created_at
  });

  const projectImages = (projectId) =>
    D.all('SELECT * FROM project_images WHERE project_id = ? ORDER BY kind, id', projectId).map(shapeProjectImage);

  router.get('/api/projects/:id/images', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    if (isVendor(actor)) throw forbidden();
    const project = D.get('SELECT * FROM projects WHERE id = ?', Number(ctx.params.id));
    if (!project) throw notFound('הפרויקט לא נמצא');
    // הרשאת הצפייה זהה לזו של רשימת הפרויקטים — פרויקט שאינו נראה, גם תמונותיו לא
    const visible = visibleProjectIds(actor);
    if (visible !== null && !visible.has(project.id)) throw forbidden();
    if (!Cls.mayReadProject(actor, project)) throw forbidden();
    sendJson(res, 200, { images: projectImages(project.id) });
  });

  /**
   * העלאת תמונה. רק תמונות — הגלריה נועדה להדמיות ולחומר חזותי, וקובץ שאינו
   * תמונה אינו ניתן להצגה בה. לוגו הוא יחיד: העלאה חדשה מחליפה את הקודם.
   */
  router.post('/api/projects/:id/images', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    if (isVendor(actor)) throw forbidden();
    const project = D.get('SELECT * FROM projects WHERE id = ?', Number(ctx.params.id));
    if (!project) throw notFound('הפרויקט לא נמצא');
    assertMayEditProject(actor, project);

    const b = await readJson(req);
    const kind = b.kind === 'logo' ? 'logo' : 'gallery';
    const name = String(b.filename ?? '').trim();
    if (!name || !b.data) throw badRequest('חסר קובץ');
    const mime = String(b.mime ?? '').toLowerCase();
    if (!isPreviewable(mime) || !mime.startsWith('image/')) {
      throw badRequest('נדרשת תמונה (PNG, JPG, GIF או WEBP)');
    }

    const buffer = Buffer.from(String(b.data).split(',').pop(), 'base64');
    const maxMb = Number(D.getSetting('max_upload_mb', 25));
    if (!buffer.length) throw badRequest('הקובץ ריק');
    if (buffer.length > maxMb * 1024 * 1024) throw badRequest(`הקובץ חורג מהמגבלה (${maxMb}MB)`);

    const stored = `proj${project.id}_${crypto.randomBytes(8).toString('hex')}${path.extname(name)}`;
    fs.writeFileSync(path.join(D.UPLOADS_DIR, stored), buffer);

    // לוגו יחיד: הקודם נמחק מהדיסק ומהטבלה, אחרת נערמים קבצים שאין להם דרך תצוגה
    if (kind === 'logo') {
      for (const old of D.all("SELECT * FROM project_images WHERE project_id = ? AND kind = 'logo'", project.id)) {
        try { fs.unlinkSync(path.join(D.UPLOADS_DIR, old.stored_name)); } catch { /* אולי כבר נמחק */ }
        D.run('DELETE FROM project_images WHERE id = ?', old.id);
      }
    }

    const r = D.run(
      `INSERT INTO project_images (project_id, kind, filename, stored_name, size, mime, caption, uploaded_by, created_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      project.id, kind, name, stored, buffer.length, mime, String(b.caption ?? ''), actor.id, D.nowIso()
    );

    sendJson(res, 201, {
      image: shapeProjectImage(D.get('SELECT * FROM project_images WHERE id = ?', Number(r.lastInsertRowid))),
      images: projectImages(project.id),
      projects: listProjectsFor(actor)
    });
  });

  router.delete('/api/project-images/:id', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    if (isVendor(actor)) throw forbidden();
    const image = D.get('SELECT * FROM project_images WHERE id = ?', Number(ctx.params.id));
    if (!image) throw notFound('התמונה לא נמצאה');
    const project = D.get('SELECT * FROM projects WHERE id = ?', image.project_id);
    assertMayEditProject(actor, project);

    try { fs.unlinkSync(path.join(D.UPLOADS_DIR, image.stored_name)); } catch { /* אולי כבר נמחק */ }
    D.run('DELETE FROM project_images WHERE id = ?', image.id);
    sendJson(res, 200, { images: projectImages(project.id), projects: listProjectsFor(actor) });
  });

  /** הגשת התמונה עצמה. תמונות בלבד, ולכן תמיד inline ובלי הורדה כפויה. */
  router.get('/api/project-images/:id/view', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    const image = D.get('SELECT * FROM project_images WHERE id = ?', Number(ctx.params.id));
    if (!image) throw notFound('התמונה לא נמצאה');
    const visible = visibleProjectIds(actor);
    if (visible !== null && !visible.has(image.project_id)) throw forbidden();
    if (!Cls.mayReadProject(actor, D.get('SELECT * FROM projects WHERE id = ?', image.project_id))) throw forbidden();

    const filePath = path.join(D.UPLOADS_DIR, image.stored_name);
    if (!fs.existsSync(filePath)) throw notFound('הקובץ אינו קיים בשרת');
    const buf = fs.readFileSync(filePath);
    res.writeHead(200, {
      'content-type': image.mime,
      'content-length': buf.length,
      'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(image.filename)}`,
      'x-content-type-options': 'nosniff'
    });
    res.end(buf);
  });

  router.get('/api/admin/users', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requirePerm(actor, 'manage_users');

    /*
     * בקשות הרשמה שממתינות לאישור אינן משתמשים — הן מוצגות בפאנל נפרד עם
     * אישור ודחייה. בטבלה הראשית הן נראו כ"לא פעיל" בלי הקשר, ומי שהיה עורך
     * אותן שם היה מאשר חשבון בלי לקבוע לו מחלקה ורמת גישה.
     */
    const rows = P.isOrgWide(actor)
      ? D.all(`SELECT id, full_name, email, work_email, phone, office_phone, role, department, department_id, status, field_worker, is_secretary, tracker_access, zoom_user_id FROM users
               WHERE signup_at IS NULL ORDER BY full_name`)
      : D.all(`SELECT id, full_name, email, work_email, phone, office_phone, role, department, department_id, status, field_worker, is_secretary, tracker_access, zoom_user_id FROM users
               WHERE department_id ${DEPT_IN} AND role = 'employee' AND signup_at IS NULL ORDER BY full_name`,
        deptsParam(actor));

    const departments = sortedDepartments(D.all("SELECT * FROM departments WHERE status = 'active' ORDER BY name").map(shapeDepartment));

    sendJson(res, 200, {
      scope: P.isOrgWide(actor) ? 'all' : 'department',
      seesRoles: P.seesRoles(actor),
      department: actor.department,
      departmentId: actor.departmentId,
      departments,
      assignableRoles: P.assignableRoles(actor).map((role) => ({ value: role, label: P.ROLE_LABELS[role] })),
      grantCatalog: P.GRANT_KEYS.map((key) => ({ key, ...P.GRANTS[key] })),
      mayManageDepartments: P.may(actor, 'manage_departments'),
      users: rows.map((u) => ({
        id: u.id, name: u.full_name, email: u.email, workEmail: u.work_email ?? '', phone: u.phone, officePhone: u.office_phone ?? '', role: u.role,
        roleLabel: P.seesRoles(actor) ? P.ROLE_LABELS[u.role] : null, department: u.department,
        departmentId: u.department_id, status: u.status,
        // עובד שטח — עובד גם בשישי (‎server/workdays.js‎)
        fieldWorker: Boolean(u.field_worker),
        // מזכירות — קובעות פגישות ביומנים שהעובדים שיתפו איתן, ורואות את מסך היומן
        secretary: Boolean(u.is_secretary),
        // "בקרת משימות": הערך בפועל, והאם הוא ברירת המחדל של המחלקה ולא בחירה מפורשת
        tracker: D.trackerAccess(u.id),
        trackerByDefault: u.tracker_access === null,
        zoomUserId: u.zoom_user_id ?? null,
        grants: D.all('SELECT grant_key FROM user_grants WHERE user_id = ?', u.id).map((g) => g.grant_key)
      }))
    });
  });
}

module.exports = { register };
