'use strict';
/**
 * 🎨 מיתוג — לוגו החברה ושם הארגון (פתוח בלי התחברות).
 *   GET /api/branding
 *
 * פוצל מ-‎api.js‎ (17.12.26). נרשם במקום שבו היו הנתיבים, כדי שסדר ההתאמה של הנתב לא ישתנה.
 */
const path = require('node:path');
const D = require('../core').Db;
const fs = require('node:fs');
const { sendJson } = require('../core').HttpKit;
const Google = require('../integrations').GoogleAuth;

function register(router) {
  // מיתוג — איתור לוגו החברה
  // ---------------------------------------------------------------------------

  const IMG_DIR = path.join(D.ROOT, 'public', 'img');
  const LOGO_EXT = new Set(['.png', '.svg', '.jpg', '.jpeg', '.webp', '.gif']);

  /**
   * מאתר את קובץ הלוגו בתיקיית התמונות, בלי תלות בשם שניתן לו.
   * כך אפשר פשוט לשמור לשם קובץ תמונה והוא ייקלט מעצמו.
   */
  function findCompanyLogo() {
    if (!fs.existsSync(IMG_DIR)) return null;
    const files = fs.readdirSync(IMG_DIR).filter((f) => LOGO_EXT.has(path.extname(f).toLowerCase()));
    if (!files.length) return null;
    const preferred = files.find((f) => /eshel|logo|אשל|לוגו/i.test(f)) ?? files.sort()[0];
    return `/img/${encodeURIComponent(preferred)}`;
  }

  // זמין גם לפני התחברות — מסך הכניסה מציג את הלוגו ואת אמצעי הכניסה
  router.get('/api/branding', async (req, res) => {
    sendJson(res, 200, { companyLogo: findCompanyLogo(), googleLogin: Google.isEnabled() });
  });

}

module.exports = { register };
