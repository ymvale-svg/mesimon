'use strict';
/**
 * 🚗 רכבים — פיצול חשבוניות אגרה וחניה (פנגו, כביש 6, מנהרות הכרמל) לפי עובד.
 * "תוכנית — יומן תחלופת רכבים ופיצול חשבוניות רכב (17.12.26).md". יומן הרכבים עצמו — בתפעול 360; כאן רק שואלים אותו.
 *
 * קובץ הכניסה של התחום — הדרך היחידה לגשת אליו מתחום אחר: ‎const { InvoiceSplit } = require('../fleet')‎.
 */
module.exports = {
  get Plates() { return require('./plates'); },
  get Vat() { return require('./vat'); },
  get TollRead() { return require('./toll-read'); },
  get InvoiceSplit() { return require('./invoice-split'); },
  get VehicleHolders() { return require('./vehicle-holders'); },
  get VehicleSplits() { return require('./vehicle-splits'); }
};
