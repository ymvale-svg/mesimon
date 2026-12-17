'use strict';
/**
 * 🚗 נקודות הקצה של פיצול חשבוניות רכב (משימון פריוריטי ← "חשבוניות רכב").
 * "תוכנית — יומן תחלופת רכבים ופיצול חשבוניות רכב (17.12.26).md".
 *
 * רק הנהלה, מנהלי מערכת ומחלקת כספים (‎PriorityAccess.seesAllPayments‎) — זה מידע אישי על תנאי עובדים. כל השאר: 403,
 * והלשונית לא מוצגת להם.
 *
 *   GET  /api/fleet/splits                 — הפיצולים האחרונים
 *   POST /api/fleet/splits                 — חשבונית חדשה ‎{ name, mime, data, force }‎
 *   GET  /api/fleet/splits/:id             — פיצול
 *   POST /api/fleet/splits/:id/choose      — "בחר" בשורה לבדיקה ‎{ key, choice }‎
 *   POST /api/fleet/splits/:id/assign      — "שייך" רכב לא משויך ‎{ plate, employeeId, from, to, kind }‎ (נכתב לתפעול 360)
 *   POST /api/fleet/splits/:id/refresh     — לשאול שוב את תפעול 360
 *   GET  /api/fleet/splits/:id/xlsx        — אקסל לפי עובד
 *   GET  /api/fleet/employees?q=           — עובדים מתפעול 360 לחלון "שייך"
 */
const Access = require('../priority').PriorityAccess;
const Splits = require('../fleet').VehicleSplits;
const Holders = require('../fleet').VehicleHolders;
const Tiful360 = require('../integrations').Tiful360;
const { HttpError, forbidden, readJson, sendJson, parseUrl } = require('../core').HttpKit;

/** מי רשאי: הנהלה, מנהלי מערכת, כספים */
const mayUse = (actor) => Boolean(actor && actor.type === 'user' && Access.seesAllPayments(actor.id));

function allowed(ctx) {
  const actor = ctx.requireActor();
  if (!mayUse(actor)) throw forbidden('חשבוניות רכב — להנהלה ולמחלקת כספים בלבד');
  return actor;
}

/** שגיאה מהתחום (‎status‎) — כמו שהיא; אחרת 500 עם הודעה כללית */
async function wrap(fn) {
  try { return await fn(); } catch (err) {
    if (err instanceof HttpError) throw err;
    if (err?.status) throw new HttpError(err.status, err.message);
    console.error('[משימון] חשבוניות רכב:', err);
    throw new HttpError(500, 'שגיאה בפיצול החשבונית');
  }
}

function register(router) {
  router.get('/api/fleet/splits', async (req, res, ctx) => {
    allowed(ctx);
    sendJson(res, 200, { splits: Splits.list(), connected: Tiful360.vehiclesEnabled() });
  });

  router.post('/api/fleet/splits', async (req, res, ctx) => {
    const actor = allowed(ctx);
    const b = await readJson(req);
    const r = await wrap(() => Splits.create(actor, { name: b?.name, mime: b?.mime, data: b?.data }, { force: Boolean(b?.force) }));
    sendJson(res, r.duplicate ? 200 : 201, r);
  });

  router.get('/api/fleet/splits/:id', async (req, res, ctx) => {
    allowed(ctx);
    const s = Splits.get(ctx.params.id);
    if (!s) throw new HttpError(404, 'הפיצול לא נמצא');
    sendJson(res, 200, s);
  });

  router.post('/api/fleet/splits/:id/choose', async (req, res, ctx) => {
    allowed(ctx);
    const b = await readJson(req);
    sendJson(res, 200, await wrap(() => Splits.choose(ctx.params.id, String(b?.key ?? ''), String(b?.choice ?? ''))));
  });

  router.post('/api/fleet/splits/:id/assign', async (req, res, ctx) => {
    const actor = allowed(ctx);
    const b = await readJson(req);
    sendJson(res, 200, await wrap(() => Splits.assign(ctx.params.id, actor, { plate: b?.plate, employeeId: b?.employeeId, from: b?.from, to: b?.to, kind: b?.kind })));
  });

  router.post('/api/fleet/splits/:id/refresh', async (req, res, ctx) => {
    allowed(ctx);
    sendJson(res, 200, await wrap(() => Splits.refresh(ctx.params.id)));
  });

  router.get('/api/fleet/splits/:id/xlsx', async (req, res, ctx) => {
    allowed(ctx);
    const { file, name } = await wrap(async () => Splits.xlsx(ctx.params.id));
    res.writeHead(200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-length': file.length,
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
      'x-content-type-options': 'nosniff'
    });
    res.end(file);
  });

  router.get('/api/fleet/employees', async (req, res, ctx) => {
    allowed(ctx);
    const q = parseUrl(req).searchParams.get('q') ?? '';
    sendJson(res, 200, { employees: await wrap(() => Holders.searchEmployees(q)) });
  });
}

module.exports = { register, mayUse };
