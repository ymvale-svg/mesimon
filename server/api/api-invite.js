'use strict';
/**
 * ✉️ מימוש הזמנה — פתוח בלי התחברות, מוגן באסימון שבקישור.
 *   GET/POST /api/invite/:token
 *
 * פוצל מ-‎api.js‎ (17.12.26). נרשם במקום שבו היו הנתיבים, כדי שסדר ההתאמה של הנתב לא ישתנה.
 */
const Invites = require('../core').Invites;
const { sendJson, readJson, badRequest } = require('../core').HttpKit;
const D = require('../core').Db;
const Auth = require('../core').Auth;
const P = require('../core').Permissions;
const { isVendor } = require('./api-shared');

function register(router, { publicActor }) {
  // מימוש הזמנה — פתוח ללא התחברות, מוגן באמצעות האסימון שבקישור
  // ---------------------------------------------------------------------------

  router.get('/api/invite/:token', async (req, res, ctx) => {
    const found = Invites.find(ctx.params.token);
    if (found.error) return sendJson(res, 200, { valid: false, error: found.error });

    sendJson(res, 200, {
      valid: true,
      name: found.account.name,
      email: found.account.email,
      isVendor: found.invite.target_type === 'vendor',
      inviter: found.inviter,
      orgName: D.getSetting('org_name', ''),
      expiresAt: found.invite.expires_at
    });
  });

  router.post('/api/invite/:token', async (req, res, ctx) => {
    const { password } = await readJson(req);
    const clean = String(password ?? '');
    if (clean.length < 8) throw badRequest('הסיסמה חייבת להכיל לפחות 8 תווים');

    const result = Invites.redeem(ctx.params.token, clean);
    if (result.error) throw badRequest(result.error);

    const actor = Auth.loadActor(result.actorType, result.id);
    if (!actor) throw badRequest('החשבון אינו פעיל');

    const { token, expires } = Auth.createSession(result.actorType, result.id);
    res.setHeader('set-cookie', Auth.cookieHeader(token, expires, req));
    sendJson(res, 200, { actor: publicActor(actor), permissions: P.permissionsFor(actor) });
  });

}

module.exports = { register };
