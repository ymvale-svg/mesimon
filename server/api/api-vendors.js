'use strict';
/**
 * 🧰 ניהול ספקים.
 *   POST /api/vendors · PATCH /api/vendors/:id
 *
 * פוצל מ-‎api.js‎ (17.12.26). נרשם במקום שבו היו הנתיבים, כדי שסדר ההתאמה של הנתב לא ישתנה.
 */
const { readJson, badRequest, sendJson, notFound } = require('../core').HttpKit;
const D = require('../core').Db;
const crypto = require('node:crypto');
const Invites = require('../core').Invites;
const Google = require('../integrations').GoogleAuth;
const { requirePerm } = require('./api-shared');

function register(router) {
  // ---------------------------------------------------------------------------
  // ניהול ספקים
  // ---------------------------------------------------------------------------

  router.post('/api/vendors', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requirePerm(actor, 'assign_task_to_vendor');
    const b = await readJson(req);
    const name = String(b.name ?? '').trim();
    const email = String(b.email ?? '').trim().toLowerCase();
    if (!name || !email) throw badRequest('נדרשים שם ספק ואימייל');
    if (D.get('SELECT 1 FROM vendors WHERE lower(email)=?', email) || D.get('SELECT 1 FROM users WHERE lower(email)=?', email)) {
      throw badRequest('כתובת האימייל כבר קיימת במערכת');
    }
    const password = b.password || crypto.randomBytes(24).toString('base64url');
    const r = D.run(
      'INSERT INTO vendors (name, contact_name, email, phone, password_hash, status, read_only, created_at) VALUES (?,?,?,?,?,?,?,?)',
      name, b.contactName ?? '', email, b.phone ?? '', D.hashPassword(password),
      'active', b.readOnly ? 1 : 0, D.nowIso()
    );
    const vendorId = Number(r.lastInsertRowid);
    // כל ספק מקבל בורד ייעודי משלו
    D.createVendorBoard(vendorId, name);

    const invite = b.invite === false ? null : await Invites.createAndSend({
      targetType: 'vendor',
      targetId: vendorId,
      email,
      recipientName: b.contactName || name,
      inviter: { id: actor.id, name: actor.name, email: actor.email },
      baseUrl: Google.publicBase(req)
    });

    sendJson(res, 201, { ok: true, invite });
  });

  router.patch('/api/vendors/:id', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    requirePerm(actor, 'assign_task_to_vendor');
    const vendor = D.get('SELECT * FROM vendors WHERE id = ?', Number(ctx.params.id));
    if (!vendor) throw notFound();
    const b = await readJson(req);
    D.run(
      'UPDATE vendors SET name = ?, contact_name = ?, email = ?, phone = ?, status = ?, read_only = ? WHERE id = ?',
      b.name ?? vendor.name, b.contactName ?? vendor.contact_name,
      (b.email ?? vendor.email).toLowerCase(), b.phone ?? vendor.phone,
      b.status ?? vendor.status, b.readOnly !== undefined ? (b.readOnly ? 1 : 0) : vendor.read_only, vendor.id
    );
    if (b.password) D.run('UPDATE vendors SET password_hash = ? WHERE id = ?', D.hashPassword(b.password), vendor.id);
    if (b.name && b.name !== vendor.name) {
      D.run("UPDATE boards SET name = ? WHERE type='vendor' AND vendor_id = ?", `בורד ספק — ${b.name}`, vendor.id);
    }
    sendJson(res, 200, { ok: true });
  });
}

module.exports = { register };
