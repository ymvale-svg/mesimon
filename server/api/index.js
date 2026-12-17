'use strict';
/**
 * נקודות הקצה של ה-HTTP — מחברות את התחומים לאתר.
 *
 * קובץ הכניסה של התחום — הדרך היחידה לגשת אליו מתחום אחר: ‎const { X } = require('../api')‎.
 * כל מודול נטען רק כשמבקשים אותו (getter), כך שסדר הטעינה זהה לייבוא ישיר.
 * קבצים בתוך התחום מייבאים זה את זה ישירות.
 */
module.exports = {
  get Api() { return require('./api'); },
  get ApiAdminSettings() { return require('./api-admin-settings'); },
  get ApiAi() { return require('./api-ai'); },
  get ApiBoard() { return require('./api-board'); },
  get ApiBranding() { return require('./api-branding'); },
  get ApiCall() { return require('./api-call'); },
  get ApiGoogleLogin() { return require('./api-google-login'); },
  get ApiHome() { return require('./api-home'); },
  get ApiInvite() { return require('./api-invite'); },
  get ApiMeetings() { return require('./api-meetings'); },
  get ApiNotifications() { return require('./api-notifications'); },
  get ApiPersonal() { return require('./api-personal'); },
  get ApiPhonebook() { return require('./api-phonebook'); },
  get ApiPlaces() { return require('./api-places'); },
  get ApiPriority() { return require('./api-priority'); },
  get ApiProjectImages() { return require('./api-project-images'); },
  get ApiProjects() { return require('./api-projects'); },
  get ApiShared() { return require('./api-shared'); },
  get ApiSearch() { return require('./api-search'); },
  get ApiTemplates() { return require('./api-templates'); },
  get ApiToday() { return require('./api-today'); },
  get ApiVendors() { return require('./api-vendors'); },
  get ApiWhatsNew() { return require('./api-whats-new'); }
};
