'use strict';
/**
 * 🔑 כניסה עם Google.
 *   GET /api/auth/google/start · GET /api/auth/google/callback
 *
 * פוצל מ-‎api.js‎ (17.12.26). נרשם במקום שבו היו הנתיבים, כדי שסדר ההתאמה של הנתב לא ישתנה.
 */
const Google = require('../integrations').GoogleAuth;
const { badRequest, parseUrl } = require('../core').HttpKit;
const Gmail = require('../integrations').Gmail;
const Calendar = require('../meetings').Calendar;
const GContacts = require('../phonebook').GoogleContacts;
const Auth = require('../core').Auth;

function register(router) {
  // כניסה עם Google
  // ---------------------------------------------------------------------------

  const redirectTo = (res, location) => {
    res.writeHead(302, { location, 'cache-control': 'no-store' });
    res.end();
  };

  router.get('/api/auth/google/start', async (req, res) => {
    if (!Google.isEnabled()) throw badRequest('כניסה עם Google אינה מוגדרת במערכת');
    redirectTo(res, Google.authorizeUrl(req));
  });

  router.get('/api/auth/google/callback', async (req, res, ctx) => {
    const params = parseUrl(req).searchParams;
    const fail = (message) => redirectTo(res, `/?googleError=${encodeURIComponent(message)}`);

    /*
     * חיבור תיבת Gmail חוזר לאותה כתובת כמו הכניסה — כך אין צורך לרשום ב-Google
     * כתובת חזרה נוספת. ה-state מבחין ביניהם, והוא קשור למשתמש שהתחיל את החיבור.
     */
    if (Gmail.isGmailState(params.get('state'))) {
      const back = (key, value) => redirectTo(res, `/?${key}=${encodeURIComponent(value)}`);
      const entry = Gmail.consumeStateFull(params.get('state'));
      const userId = entry?.userId ?? null;
      // 📎 תיבת חשבוניות — חוזרים למסך ההגדרות של משימון פריוריטי, לא למשימון
      if (entry?.purpose === Gmail.INVOICES) {
        const toPriority = (key, value) => redirectTo(res, `/priority/settings?${key}=${encodeURIComponent(value)}#invoice-box`);
        if (params.get('error')) return toPriority('invoiceBoxError', 'החיבור בוטל');
        if (!userId || !ctx.actor || ctx.actor.type !== 'user' || ctx.actor.id !== userId) return toPriority('invoiceBoxError', 'הבקשה פגה או אינה תקינה. נסו לחבר שוב.');
        try {
          const r = await Gmail.connect(userId, params.get('code'), req, { add: true, purpose: Gmail.INVOICES });
          return toPriority('invoiceBox', r.email);
        } catch (err) {
          console.error('[משימון] חיבור תיבת החשבוניות נכשל:', err.message);
          return toPriority('invoiceBoxError', err.message);
        }
      }
      if (params.get('error')) return back('gmailError', 'החיבור בוטל');
      if (!userId || !ctx.actor || ctx.actor.type !== 'user' || ctx.actor.id !== userId) return back('gmailError', 'הבקשה פגה או אינה תקינה. נסו לחבר שוב.');
      try {
        const r = await Gmail.connect(userId, params.get('code'), req, { add: entry.add, expect: entry.expect });
        // החיבור כולל עכשיו גם יומן ואנשי קשר — סנכרון ראשון ברקע, ומטמון יומן נקי
        Calendar.forget(userId);
        GContacts.syncSoon(userId);
        return back('gmail', r.added ? `added:${r.email}` : 'connected');
      } catch (err) {
        console.error('[משימון] חיבור Gmail נכשל:', err.message);
        return back('gmailError', err.message);
      }
    }

    if (!Google.isEnabled()) return fail('כניסה עם Google אינה מוגדרת במערכת');
    if (params.get('error')) return fail('הכניסה בוטלה');

    const code = params.get('code');
    const state = params.get('state');
    if (!code || !state) return fail('חסרים פרטים בחזרה מ-Google');
    // מונע זיוף בקשה: המצב חייב להיות כזה שהמערכת עצמה יצרה ולא נוצל עדיין
    if (!Google.consumeState(state)) return fail('הבקשה פגה או אינה תקינה. נסה להתחבר שוב.');

    try {
      const profile = await Google.exchangeCodeForProfile(code, req);
      const match = Google.matchAccount(profile);
      const actor = Auth.loadActor(match.actorType, match.id);
      if (!actor) return fail('החשבון אינו פעיל במערכת');

      const { token, expires } = Auth.createSession(match.actorType, match.id);
      res.writeHead(302, {
        location: '/',
        'set-cookie': Auth.cookieHeader(token, expires, req),
        'cache-control': 'no-store'
      });
      res.end();
    } catch (err) {
      console.error('[משימון] כניסה עם Google נכשלה:', err.message);
      fail(err.message);
    }
  });

}

module.exports = { register };
