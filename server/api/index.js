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
  get ApiCall() { return require('./api-call'); },
  get ApiMeetings() { return require('./api-meetings'); },
  get ApiNotifications() { return require('./api-notifications'); },
  get ApiPersonal() { return require('./api-personal'); },
  get ApiPhonebook() { return require('./api-phonebook'); },
  get ApiPlaces() { return require('./api-places'); },
  get ApiPriority() { return require('./api-priority'); },
  get ApiProjectImages() { return require('./api-project-images'); },
  get ApiSearch() { return require('./api-search'); },
  get ApiToday() { return require('./api-today'); },
  get ApiVendors() { return require('./api-vendors'); },
  get ApiWhatsNew() { return require('./api-whats-new'); }
};
