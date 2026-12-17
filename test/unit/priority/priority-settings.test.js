'use strict';
/**
 * ⚙️ הגדרות משימון פריוריטי (‎server/priority/priority-settings.js‎): זריעה מההגדרות הישנות, שמירה,
 * סיסמה מוצפנת שלא חוזרת לתצוגה, נעילת בדיקות, והחיבור ל-‎integrations/priority.js‎.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D, user } = require('../../helpers/db');
const Settings = require('../../../server/priority/priority-settings');
const Priority = require('../../../server/integrations/priority');
const Secrets = require('../../../server/core/secrets');

boot();
const reset = () => { D.run('DELETE FROM settings WHERE key LIKE ?', 'priority_settings%'); D.run("DELETE FROM settings WHERE key = 'pd_notify_companies'"); };
const withEnv = (vars, fn) => {
  const old = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  try { return fn(); } finally { for (const [k, v] of Object.entries(old)) if (v === undefined) delete process.env[k]; else process.env[k] = v; }
};
test.afterEach(() => { reset(); Priority.configure(null); });

test('זריעה: כל עוד לא נשמר כלום — מה שהיה עד היום (PRIORITY_COMPANIES, PO_NOTIFY_COMPANIES, pd_notify_companies)', () => {
  reset();
  withEnv({ PRIORITY_COMPANIES: 'a160226,elad1', PO_NOTIFY_COMPANIES: 'elad1' }, () => {
    D.setSetting('pd_notify_companies', ['mordot']);
    assert.deepEqual(Settings.writable(1, { ignoreTestLock: true }).sort(), ['a160226', 'elad1']);
    assert.deepEqual(Settings.poNotifyCompanies(), ['elad1']);
    assert.deepEqual(Settings.pdNotifyCompanies(), ['mordot']);
    assert.ok(Settings.companies().some((c) => c.code === 'test11' && c.test));
  });
});

test('זריעה בלי PO_NOTIFY_COMPANIES — התראות הזמנות בכל החברות', () => {
  reset();
  withEnv({ PO_NOTIFY_COMPANIES: undefined }, () => {
    assert.equal(Settings.poNotifyCompanies().length, Settings.companies().length);
  });
});

test('בריצת בדיקות אף חברה אינה פתוחה לכתיבה — גם אם נשמרה פתוחה', () => {
  reset();
  Settings.save({ companies: [{ code: 'elad1', name: 'אלעד סנטר', write: true }] });
  assert.deepEqual(Settings.writable(), []);
  assert.deepEqual(Settings.writable(1, { ignoreTestLock: true }), ['elad1']);
});

test('סיסמה: נשמרת מוצפנת, לא חוזרת לתצוגה, וריק = להשאיר את הקיימת', () => {
  reset();
  const shown = Settings.save({ connection: { user: 'API-USER', password: 'S3cret!' } });
  assert.equal(shown.connection.hasPassword, true);
  assert.equal(JSON.stringify(shown).includes('S3cret'), false);
  const stored = Settings._raw().connection.password;
  assert.notEqual(stored, 'S3cret!');
  assert.equal(Secrets.decrypt(stored), 'S3cret!');
  Settings.save({ connection: { user: 'API-USER', password: '' } });
  assert.equal(Settings.credentials().password, 'S3cret!');
  Settings.save({ connection: { clearPassword: true } });
  assert.equal(Settings._raw().connection.password, '');
});

test('חיבור: שדה ריק במסך — משתנה הסביבה; מלא — המסך גובר', () => {
  reset();
  withEnv({ PRIORITY_USER: 'env-user', PRIORITY_PASSWORD: 'env-pass' }, () => {
    assert.deepEqual([Settings.credentials().user, Settings.credentials().password], ['env-user', 'env-pass']);
    Settings.save({ connection: { user: 'screen-user', password: 'screen-pass', host: 'https://other.example/odata/x' } });
    const c = Settings.credentials();
    assert.deepEqual([c.user, c.password, c.host], ['screen-user', 'screen-pass', 'other.example']);
  });
});

test('חברות: קוד לא תקין, כפילות ועותק בדיקה שאינו ברשימה — נדחים', () => {
  reset();
  assert.throws(() => Settings.save({ companies: [{ code: 'a b' }] }), /קוד חברה לא תקין/);
  assert.throws(() => Settings.save({ companies: [{ code: 'x1' }, { code: 'x1' }] }), /פעמיים/);
  assert.throws(() => Settings.save({ companies: [{ code: 'x1', sandbox: 'nope' }] }), /עותק הבדיקה/);
  assert.throws(() => Settings.save({ companies: [] }), /לפחות חברה אחת/);
});

test('apply: החיבור לפריוריטי קורא מההגדרות — חברות, חיבור וכתיבה', () => {
  reset();
  const before = Priority.COMPANIES.map((c) => ({ ...c }));
  try {
    Settings.save({ connection: { user: 'u1', password: 'p1' }, companies: [{ code: 'zz1', name: 'חברת בדיקה', vat: '51-000000-1', write: true }] });
    assert.deepEqual(Priority.COMPANIES.map((c) => c.code), ['zz1']);
    assert.equal(Priority.COMPANIES[0].vat, '510000001');
    assert.equal(Priority.isEnabled(), true);
    assert.deepEqual(Priority.allowed(), [], 'נעילת הבדיקות עוברת גם לחיבור');
  } finally {
    Priority.syncCompanies(before);
  }
});

test('יומן: כל שינוי נרשם, בלי ערך הסיסמה', () => {
  reset();
  D.run('DELETE FROM settings WHERE key LIKE ?', 'priority_settings_log%');
  Settings.save({ connection: { password: 'Top-Secret' }, companies: [{ code: 'elad1', name: 'אלעד', write: true }] }, { by: { id: 1, name: 'מנהל' } });
  const h = Settings.history();
  assert.equal(h[0].by.name, 'מנהל');
  assert.ok(h[0].changes.some((c) => c.includes('סיסמה הוחלפה')));
  assert.equal(JSON.stringify(h).includes('Top-Secret'), false);
});

test('🆕 מנהלת הרכש (מק"טים לבנייה): נשמרת בברירות המחדל, ומייל לא תקין נדחה', () => {
  reset();
  assert.equal(Settings.defaults().buyerEmail, '', 'ברירת המחדל — לא מוגדרת');
  Settings.save({ defaults: { buyerName: 'רותי', buyerEmail: 'ruti@example.com' } });
  assert.equal(Settings.defaults().buyerName, 'רותי');
  assert.equal(Settings.defaults().buyerEmail, 'ruti@example.com');
  assert.throws(() => Settings.save({ defaults: { buyerEmail: 'לא מייל' } }), /כתובת מייל לא תקינה/);
  assert.equal(Settings.defaults().buyerEmail, 'ruti@example.com');
  Settings.save({ defaults: { buyerEmail: '' } });
  assert.equal(Settings.defaults().buyerEmail, '', 'ריק — מבטל');
});

test('🛒 מנהלת הרכש — משתמש משימון: השם והמייל ממנו, ו-contact של מק"טים לבנייה לפיו', () => {
  reset();
  const Parts = require('../../../server/priority/pd-parts');
  const u = user({ full_name: 'שקמה בסר', email: 'shikma@example.com', status: 'active' });
  const s = Settings.save({ defaults: { buyerUserId: u.id } });
  assert.equal(s.defaults.buyerUserId, u.id);
  assert.ok(s.users.some((x) => x.id === u.id && x.email === 'shikma@example.com'), 'המשתמשים לבחירה במסך');
  assert.equal(Settings.defaults().buyerName, 'שקמה בסר');
  assert.equal(Settings.defaults().buyerEmail, 'shikma@example.com');
  assert.deepEqual(Parts.contact(), { email: 'shikma@example.com', name: 'שקמה בסר', userId: u.id });

  // המייל במשימון השתנה — נלקח מהמשתמש
  D.run('UPDATE users SET email = ? WHERE id = ?', 'shikma2@example.com', u.id);
  assert.equal(Parts.contact().email, 'shikma2@example.com');
  // לא פעיל — אין מנהלת רכש
  D.run("UPDATE users SET status = 'inactive' WHERE id = ?", u.id);
  assert.equal(Parts.contact(), null);
  assert.throws(() => Settings.save({ defaults: { buyerUserId: u.id } }), /אינו פעיל/);
  Settings.save({ defaults: { buyerUserId: null } });
  assert.equal(Settings.defaults().buyerUserId, null);
  assert.equal(Settings.defaults().buyerEmail, '', 'ריק — מבטל');
});

test('🛒 מנהלת הרכש — הגדרה ישנה (שם ומייל שהוקלדו): במסך נבחר המשתמש עם אותו מייל', () => {
  reset();
  const u = user({ full_name: 'רותי', email: 'Ruti.Old@example.com', status: 'active' });
  Settings.save({ defaults: { buyerName: 'רותי', buyerEmail: 'ruti.old@example.com' } });
  assert.equal(Settings.forDisplay().defaults.buyerUserId, u.id);
});

test('⚙️ ברירות המחדל לקליטה (נפתחו לעריכה 07.12.26): נשמרות, קוד לא מוכר נדחה, והקידוד הכללי מההגדרות', () => {
  reset();
  assert.deepEqual(Settings.generalCoding(), Priority.GENERAL, 'בלי שמירה — הקידוד המקורי, עם התיאור "כללי"');
  Settings.save({ defaults: { payCode: '03', warehouse: 'W9', chapter: '102', topic: '98-20', pdType: '01', noVatCode: '007', draftTtlHours: 48, poFinalStatuses: 'אושרה, סגורה' } });
  const d = Settings.defaults();
  assert.deepEqual([d.payCode, d.warehouse, d.chapter, d.topic, d.pdType, d.noVatCode, d.draftTtlHours], ['03', 'W9', '102', '98-20', '01', '007', 48]);
  assert.deepEqual(d.poFinalStatuses, ['אושרה', 'סגורה']);
  assert.deepEqual(Settings.generalCoding(), { chapter: '102', chapterDes: '', topic: '98-20', topicDes: '' });

  assert.throws(() => Settings.save({ defaults: { payCode: '99' } }), /תנאי תשלום לא מוכרים/);
  assert.throws(() => Settings.save({ defaults: { noVatCode: '555' } }), /קוד מע"מ לא מוכר/);
  assert.throws(() => Settings.save({ defaults: { pdType: '07' } }), /סוג דרישת רכש לא מוכר/);
  assert.throws(() => Settings.save({ defaults: { warehouse: 'מחסן ראשי' } }), /קוד מחסן לא תקין/);
  assert.throws(() => Settings.save({ defaults: { chapter: "1'; x" } }), /תת פרק לא תקין/);
  assert.equal(Settings.defaults().payCode, '03', 'שמירה שנדחתה לא שינתה כלום');
  // שדה ריק — חוזר לברירת המחדל המקורית
  Settings.save({ defaults: { warehouse: '' } });
  assert.equal(Settings.defaults().warehouse, 'Main');
});

test('✉️ פרטי החברה למכתבים (כתובת, טלפון): מהרשימה הקבועה עד שנשמרים, ונשמרים מהמסך; פקס — אין', () => {
  reset();
  const seeded = Settings.companies().find((c) => c.code === 'a160226');
  assert.equal(seeded.address, 'התעשייה 51 נשר');
  assert.equal('fax' in seeded, false);
  assert.equal(Settings.forDisplay().companies.find((c) => c.code === 'a160226').phone, '04-8217171');
  const list = Settings.companies().map((c) => (c.code === 'a160226' ? { ...c, address: 'הנשיא 1 חיפה', phone: '04-1111111', fax: '04-2' } : c));
  Settings.save({ companies: list });
  const saved = Settings.companies().find((c) => c.code === 'a160226');
  assert.equal(saved.address, 'הנשיא 1 חיפה');
  assert.equal(saved.phone, '04-1111111');
  assert.equal('fax' in Settings._raw().companies.find((c) => c.code === 'a160226'), false);
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

test('🖼 לוגו לכל חברה: PNG / JPG בלבד, מחליף את הקודם, נשמר גם אחרי שמירת המסך, ומוסר', () => {
  reset();
  assert.equal(Settings.logoOf('raba'), null);
  assert.throws(() => Settings.setLogo('raba', Buffer.from('not an image')), /PNG או JPG/);
  assert.throws(() => Settings.setLogo('nosuch', PNG), /לא נמצאה/);
  Settings.setLogo('raba', PNG, { by: { id: 1, name: 'מנהל' } });
  const first = Settings._raw().companies.find((c) => c.code === 'raba').logo;
  assert.match(first, /^company-raba-\d+\.png$/);
  assert.equal(Settings.logoOf('raba').mime, 'image/png');
  assert.ok(Settings.logoOf('raba').buf.equals(PNG));
  // שמירת המסך (בלי השדה, או עם ערך שהדפדפן שלח) — לא נוגעת בלוגו
  Settings.save({ companies: Settings.companies().map((c) => ({ ...c, logo: 'x.png' })) });
  assert.equal(Settings._raw().companies.find((c) => c.code === 'raba').logo, first);
  assert.ok(Settings.history()[0].changes.some((x) => /raba: לוגו הועלה/.test(x)) || Settings.history().some((h) => h.changes.some((x) => /raba: לוגו הועלה/.test(x))));
  Settings.clearLogo('raba');
  assert.equal(Settings.logoOf('raba'), null);
});

test('✍️ חותמת לכל חברה: PNG בלבד (שקוף — מהדפדפן), נשמרת גם אחרי שמירת המסך, ומוסרת', () => {
  reset();
  const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]);
  assert.throws(() => Settings.setStamp('raba', JPG), /PNG שקוף/);
  Settings.setStamp('raba', PNG);
  const name = Settings._raw().companies.find((c) => c.code === 'raba').stamp;
  assert.match(name, /^stamp-raba-\d+\.png$/);
  assert.ok(Settings.stampOf('raba').buf.equals(PNG));
  Settings.save({ companies: Settings.companies().map((c) => ({ ...c, stamp: 'other.png' })) });
  assert.equal(Settings._raw().companies.find((c) => c.code === 'raba').stamp, name);
  assert.ok(Settings.history().some((h) => h.changes.includes('raba: חותמת הועלתה')));
  Settings.clearStamp('raba');
  assert.equal(Settings.stampOf('raba'), null);
});

test('תנאי התשלום: ברירת המחדל שוטף + 15 (02, החלטה 17.12.26)', () => {
  reset();
  assert.equal(Settings.defaults().payCode, '02');
});

test('תנאי התשלום: 04 שנשמר כשהוא היה ברירת המחדל — מומר פעם אחת ל-02; בחירה מחדש ב-04 נשארת', () => {
  reset();
  D.setSetting('priority_settings:1', { connection: {}, companies: [], defaults: { payCode: '04', warehouse: 'Main' } });
  assert.equal(Settings.defaults().payCode, '02');
  assert.equal(D.getSetting('priority_settings:1').defaults.payCode, '02', 'נשמר');
  Settings.save({ defaults: { payCode: '04' } });
  assert.equal(Settings.defaults().payCode, '04', 'מי שבחר שוב 04 במסך — נשאר 04');
});

test('תנאי התשלום: ערך אחר שנשמר (03) — לא משתנה', () => {
  reset();
  D.setSetting('priority_settings:1', { connection: {}, companies: [], defaults: { payCode: '03' } });
  assert.equal(Settings.defaults().payCode, '03');
});
