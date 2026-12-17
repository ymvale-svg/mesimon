'use strict';
/**
 * פיצול ‎api.js‎ לקבצים לפי תחום (17.12.26): כל קובץ רושם את הנתיבים שלו, והנתב הכולל לא השתנה.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot } = require('../../helpers/db');

boot();

const { Router } = require('../../../server/core').HttpKit;
const Api = require('../../../server/api');

const routesOf = (router) => router.routes.map((r) => `${r.method} ${r.regex.source}`);
const has = (router, method, path) => router.match(method, path) !== null;

// תלויות מזויפות — רישום הנתיבים לא קורא להן, רק מעביר אותן ל-handlers
const anyDeps = new Proxy({}, { get: () => () => { throw new Error('לא אמור להיקרא ברישום'); } });

const MODULES = {
  ApiSearch: [['GET', '/api/search']],
  ApiPersonal: [['GET', '/api/push/key'], ['POST', '/api/push/subscribe'], ['DELETE', '/api/push/subscribe'], ['PUT', '/api/prefs']],
  ApiBoard: [['POST', '/api/boards/1/columns'], ['PATCH', '/api/boards/1/columns/2'], ['GET', '/api/status-list'], ['GET', '/api/tracker/export']],
  ApiAdminSettings: [['GET', '/api/admin/settings'], ['PUT', '/api/admin/settings'], ['POST', '/api/admin/rules'], ['POST', '/api/admin/wipe']],
  ApiVendors: [['POST', '/api/vendors'], ['PATCH', '/api/vendors/3']],
  ApiProjectImages: [['GET', '/api/projects/1/images'], ['DELETE', '/api/project-images/1']],
  ApiNotifications: [['GET', '/api/notifications'], ['POST', '/api/notifications/read']],
  // שלב 2 (17.12.26)
  ApiBranding: [['GET', '/api/branding']],
  ApiGoogleLogin: [['GET', '/api/auth/google/start'], ['GET', '/api/auth/google/callback']],
  ApiInvite: [['GET', '/api/invite/abc'], ['POST', '/api/invite/abc']],
  ApiProjects: [['GET', '/api/projects'], ['POST', '/api/projects'], ['PATCH', '/api/projects/1'], ['DELETE', '/api/projects/1']],
  ApiHome: [['GET', '/api/home']],
  ApiTemplates: [['POST', '/api/saved-filters'], ['DELETE', '/api/saved-filters/1'], ['GET', '/api/templates'], ['DELETE', '/api/templates/1']]
};

for (const [name, expected] of Object.entries(MODULES)) {
  test(`${name} רושם את הנתיבים שלו, ורק נתיבי /api`, () => {
    const router = new Router();
    Api[name].register(router, anyDeps);
    for (const [method, path] of expected) assert.ok(has(router, method, path), `${method} ${path}`);
    assert.ok(router.routes.length >= expected.length);
    for (const r of router.routes) assert.ok(r.regex.source.replace(/\\\//g, '/').startsWith('^/api/'), r.regex.source);
  });
}

test('הנתב הכולל — בלי נתיב כפול (אותה שיטה ואותה תבנית)', () => {
  const all = routesOf(Api.Api.router);
  const dupes = all.filter((r, i) => all.indexOf(r) !== i);
  assert.deepEqual(dupes, []);
});

test('הנתיבים שפוצלו עדיין נמצאים בנתב הכולל', () => {
  const { router } = Api.Api;
  for (const expected of Object.values(MODULES)) {
    for (const [method, path] of expected) assert.ok(has(router, method, path), `${method} ${path}`);
  }
});

// שלב 3 (17.12.26): העזרים המשותפים ב-api-shared.js — קובץ בלי נתיבים, שכל קובץ api-*.js מייבא ממנו ישירות
test('api-shared — אותם עזרים שהשרת מייצא, ובלי רישום נתיבים', () => {
  const Shared = Api.ApiShared;
  assert.equal(Api.Api.shapeTask, Shared.shapeTask);
  assert.equal(Api.Api.canSeeTask, Shared.canSeeTask);
  assert.equal(Api.Api.PRIORITIES, Shared.PRIORITIES);
  for (const name of ['getTaskOr404', 'assertVisible', 'mayOnTask', 'actorRef', 'isVendor', 'requirePerm', 'departmentName']) {
    assert.equal(typeof Shared[name], 'function', name);
  }
  const src = require('node:fs').readFileSync(require.resolve('../../../server/api/api-shared.js'), 'utf8');
  assert.doesNotMatch(src, /router\.(get|post|put|patch|delete)\(/);
  assert.doesNotMatch(src, /require\('\.\/api(-[\w-]+)?'\)/, 'api-shared לא מייבא קבצי נתיבים — אחרת יש מעגל');
});
