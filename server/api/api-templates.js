'use strict';
/**
 * 📑 מסננים שמורים ותבניות משימה.
 *   /api/saved-filters · /api/templates
 *
 * פוצל מ-‎api.js‎ (17.12.26). נרשם במקום שבו היו הנתיבים, כדי שסדר ההתאמה של הנתב לא ישתנה.
 */
const { forbidden, readJson, badRequest, sendJson } = require('../core').HttpKit;
const D = require('../core').Db;
const P = require('../core').Permissions;
const { isVendor, requireFullPerm, shapeTemplate, templateOr404, visibleTemplates } = require('./api-shared');

function register(router) {
  // --- מסננים שמורים ותבניות ---

  router.post('/api/saved-filters', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    if (isVendor(actor)) throw forbidden();
    const b = await readJson(req);
    const name = String(b.name ?? '').trim();
    if (!name) throw badRequest('נדרש שם למסנן');
    D.run('INSERT INTO saved_filters (user_id, name, payload, created_at) VALUES (?,?,?,?)',
      actor.id, name, JSON.stringify(b.payload ?? {}), D.nowIso());
    sendJson(res, 201, {
      savedFilters: D.all('SELECT id, name, payload FROM saved_filters WHERE user_id = ? ORDER BY name', actor.id)
        .map((f) => ({ id: f.id, name: f.name, payload: JSON.parse(f.payload) }))
    });
  });

  router.delete('/api/saved-filters/:id', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    D.run('DELETE FROM saved_filters WHERE id = ? AND user_id = ?', Number(ctx.params.id), actor.id);
    sendJson(res, 200, {
      savedFilters: D.all('SELECT id, name, payload FROM saved_filters WHERE user_id = ? ORDER BY name', actor.id)
        .map((f) => ({ id: f.id, name: f.name, payload: JSON.parse(f.payload) }))
    });
  });

  router.get('/api/templates', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    if (isVendor(actor)) throw forbidden();
    sendJson(res, 200, {
      templates: visibleTemplates(actor).map(shapeTemplate),
      // האם המשתמש רואה תבניות של יותר ממחלקה אחת — הממשק מציג תווית מחלקה רק אז
      seesAllDepartments: P.isOrgWide(actor)
    });
  });

  router.post('/api/templates', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    // תבנית היא נכס משותף ולא של מי שיצר אותה, ולכן נדרשת הרשאה מלאה
    requireFullPerm(actor, 'create_project');
    const b = await readJson(req);
    if (!['task', 'project'].includes(b.kind)) throw badRequest('סוג תבנית לא תקין');
    /*
     * המחלקה נבחרת מפורשות בידי מנהל המערכת, כי הוא זה שרואה את כולן. ריק
     * פירושו תבנית ארגונית — זו הבחירה, ולא היעדר בחירה.
     */
    const departmentId = b.departmentId === '' || b.departmentId === null || b.departmentId === undefined
      ? null : Number(b.departmentId);
    D.run(
      'INSERT INTO templates (kind, name, payload, department_id, created_at) VALUES (?,?,?,?,?)',
      b.kind, String(b.name ?? '').trim() || 'תבנית', JSON.stringify(b.payload ?? {}),
      departmentId, D.nowIso()
    );
    sendJson(res, 201, { ok: true });
  });

  /** עריכת תבנית — שם, מחלקה ותוכן. עד כה אפשר היה רק ליצור ולמחוק */
  router.patch('/api/templates/:id', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requireFullPerm(actor, 'create_project');
    const tpl = templateOr404(actor, ctx.params.id);
    const b = await readJson(req);

    if (b.name !== undefined) {
      const name = String(b.name).trim();
      if (!name) throw badRequest('נדרש שם לתבנית');
      D.run('UPDATE templates SET name = ? WHERE id = ?', name, tpl.id);
    }
    if (b.departmentId !== undefined) {
      const dep = b.departmentId === '' || b.departmentId === null ? null : Number(b.departmentId);
      D.run('UPDATE templates SET department_id = ? WHERE id = ?', dep, tpl.id);
    }
    if (b.payload !== undefined) {
      D.run('UPDATE templates SET payload = ? WHERE id = ?', JSON.stringify(b.payload ?? {}), tpl.id);
    }
    D.run('UPDATE templates SET updated_at = ?, updated_by = ? WHERE id = ?',
      D.nowIso(), actor.type === 'user' ? actor.id : null, tpl.id);

    sendJson(res, 200, { template: shapeTemplate(D.get('SELECT * FROM templates WHERE id = ?', tpl.id)) });
  });

  router.delete('/api/templates/:id', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requireFullPerm(actor, 'create_project');
    const tpl = templateOr404(actor, ctx.params.id);
    D.run('DELETE FROM templates WHERE id = ?', tpl.id);
    sendJson(res, 200, { ok: true });
  });
}

module.exports = { register };
