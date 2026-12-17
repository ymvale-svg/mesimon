'use strict';
/**
 * 👤 הגדרות אישיות של העובד — הרשמה להתראות דחיפה והעדפות תצוגה.
 *   GET /api/push/key · POST/DELETE /api/push/subscribe · PUT /api/prefs
 *
 * פוצל מ-‎api.js‎ (17.12.26). נרשם במקום שבו היו הנתיבים, כדי שסדר ההתאמה של הנתב לא ישתנה.
 */
const { sendJson, forbidden, readJson, badRequest } = require('../core').HttpKit;
const Push = require('../integrations').Push;
const D = require('../core').Db;
const { isVendor } = require('./api-shared');

function register(router) {
  // --- הרשמה להתראות דחיפה ---

  /*
   * המפתח הציבורי גלוי בכוונה — הוא נמסר לדפדפן בהרשמה, וזה תפקידו. הפרטי
   * לעולם אינו יוצא מהשרת.
   */
  router.get('/api/push/key', async (req, res, ctx) => {
    ctx.requireActor();
    sendJson(res, 200, { key: Push.publicKey() });
  });

  router.post('/api/push/subscribe', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    // לספק אין אפליקציה מותקנת, ואין לו מסכים שמצדיקים דחיפה
    if (isVendor(actor)) throw forbidden();
    const b = await readJson(req);
    if (!Push.saveSubscription(actor.id, b.subscription ?? b)) {
      throw badRequest('פרטי ההרשמה להתראות אינם תקינים');
    }
    sendJson(res, 200, { ok: true });
  });

  router.delete('/api/push/subscribe', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    const b = await readJson(req).catch(() => ({}));
    const endpoint = String(b.endpoint ?? '').trim();
    if (!endpoint) throw badRequest('נדרש מזהה ההרשמה');
    /*
     * מוגבל להרשמות של המבקש: ‎endpoint‎ הוא כתובת ציבורית, ובלי התנאי הזה
     * מי שהשיג אחת היה יכול לבטל התראות של אדם אחר.
     */
    D.run('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', endpoint, actor.id);
    sendJson(res, 200, { ok: true });
  });

  // --- העדפות תצוגה אישיות ---

  /*
   * העדפות ממשק, לא נתונים: חתך הלוח שהמשתמש עבד בו, מצב התצוגה וכדומה.
   * נשמרות בשרת כדי שיילכו אחריו בין מכשירים ובין דפדפנים — ‎localStorage‎
   * לבדו נשאר במכשיר אחד, וזו הייתה הסיבה שההעדפה "לא נשמרה".
   *
   * המפתחות מוגבלים לרשימה סגורה כדי שנקודת הקצה לא תהפוך לאחסון חופשי
   * שכל אחד יכול למלא, והערך מוגבל בגודל מאותה סיבה.
   */
  const PREF_KEYS = [
    'boardFilters', 'boardView', 'projectScope', 'sidebar', 'mobileFilter', 'projectOrder',
    // אילו סוגי התראות קופצים כהתראת מערכת ההפעלה — בחירה אישית לכל משתמש
    'notifyKinds',
    // לחיצה על מייל באלפון: 'gmail' או 'outlook', כשבחרו "לזכור את הבחירה"
    'mailClient',
    // משימה ששויכה לי: גם במייל, גם מבוט הוואטסאפ — ‎{ email, whatsapp }‎
    'assignChannels',
    // "תובנות ב-Today" — במסך, בבוט ובמייל הבוקר — ‎{ insightsInToday }‎
    'botPrefs',
    // חתך הפרויקט וההיקף במסך בקרת המשימות
    'trackerProject', 'trackerScope',
    // בחירת העמודות, סדרן והמיון בטבלת הבקרה
    'trackerColumns',
    // אילו קבוצות פרויקט-אב מקופלות בטבלת הבקרה
    'trackerCollapsed',
    // לוח החלונות בדף הבית — מיקום וגודל לכל חלון (מחשב, מסך בינוני, טלפון) ומה מוסתר
    'homeLayout',
    // חתך הפרויקט ברשימת "המשימות שלי" בדף הבית
    'homeProject',
    // אילו עובדים מוצגים במסך היומן של המזכירה
    'calendarUsers',
    // הלוח הצף "מחכות לקביעה" במסך היומן של המזכירה — 'open' או 'min'
    'calendarDock',
    // מראה המערכת — 'light', 'dark' או 'system' (מצב לילה, ב"החשבון שלי")
    'theme'
  ];
  const PREF_MAX_BYTES = 4096;

  router.put('/api/prefs', async (req, res, ctx) => {
    const actor = ctx.requireActor();
    // לספק אין העדפות בשרת — הוא נשאר עם מה שנשמר במכשיר שלו
    if (isVendor(actor)) return sendJson(res, 200, { prefs: {} });

    const b = await readJson(req);
    const patch = b && typeof b === 'object' ? (b.prefs ?? b) : {};
    for (const [key, value] of Object.entries(patch)) {
      if (!PREF_KEYS.includes(key)) throw badRequest(`העדפה לא מוכרת: ${key}`);
      if (value !== null && Buffer.byteLength(JSON.stringify(value)) > PREF_MAX_BYTES) {
        throw badRequest('ההעדפה גדולה מדי');
      }
      D.setUserPref(actor.id, key, value);
    }
    sendJson(res, 200, { prefs: D.userPrefs(actor.id) });
  });
}

module.exports = { register };
