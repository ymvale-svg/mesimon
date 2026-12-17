'use strict';
/**
 * שכבת הנתונים של משימון.
 * משתמשת ב-node:sqlite המובנה ב-Node — ללא תלויות חיצוניות.
 * מימוש ישויות הנתונים של המערכת.
 */
const { DatabaseSync } = require('node:sqlite');
const Paths = require('./paths');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const Ports = require('./ports');

const ROOT = Paths.ROOT;

/**
 * האם הנתיב הוא נקודת עיגון של דיסק — כלומר דיסק שחובר לשרת.
 * מזהים לפי מזהה ההתקן: לתיקייה על דיסק אחר יש מזהה שונה מזה של תיקיית האב.
 */
function isMountPoint(dir) {
  try {
    const self = fs.statSync(dir);
    if (!self.isDirectory()) return false;
    fs.accessSync(dir, fs.constants.W_OK);
    return self.dev !== fs.statSync(path.dirname(dir)).dev;
  } catch {
    return false;
  }
}

/**
 * איתור דיסק קבוע כשלא הוגדרו משתני סביבה.
 * בלי זה, שכחה של הגדרה אחת גורמת לכתיבה לתוך תיקיית הקוד — שנמחקת
 * בכל פרסום גרסה בענן, והנתונים נעלמים בלי שום הודעה.
 */
function detectPersistentDisk() {
  for (const candidate of ['/var/mesimon', '/var/data', '/data', '/mnt/data', '/mnt/disk']) {
    if (isMountPoint(candidate)) return candidate;
  }
  return null;
}

const detectedDisk = process.env.DATA_DIR ? null : detectPersistentDisk();

const DATA_DIR = process.env.DATA_DIR
  ?? (detectedDisk ? path.join(detectedDisk, 'data') : path.join(ROOT, 'data'));
const UPLOADS_DIR = process.env.UPLOADS_DIR
  ?? (detectedDisk ? path.join(detectedDisk, 'uploads') : path.join(ROOT, 'uploads'));

// האם הנתונים יושבים במקום שנמחק בכל פרסום גרסה
const STORAGE = {
  dataDir: DATA_DIR,
  uploadsDir: UPLOADS_DIR,
  source: process.env.DATA_DIR ? 'env' : detectedDisk ? 'detected' : 'local',
  disk: detectedDisk,
  ephemeralInCloud: !process.env.DATA_DIR && !detectedDisk && !!process.env.RENDER
};

for (const dir of [DATA_DIR, UPLOADS_DIR]) {
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
}

const DB_PATH = path.join(DATA_DIR, 'mesimon.db');
const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

// ---------------------------------------------------------------------------
// סכמה
// ---------------------------------------------------------------------------

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  full_name     TEXT    NOT NULL,
  email         TEXT    NOT NULL UNIQUE,
  password_hash TEXT    NOT NULL,
  -- רשימת התפקידים נאכפת בקוד (permissions.js) ולא כאן, כדי שהוספת תפקיד
  -- לא תדרוש שינוי סכמה על מסד נתונים חי
  role          TEXT    NOT NULL,
  department    TEXT    NOT NULL DEFAULT '',
  status        TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at    TEXT    NOT NULL,
  -- מתי נרשם דרך לינק ההרשמה. מי שיש לו תאריך כאן ואינו פעיל — ממתין
  -- לאישור, ולא עובד שהושבת. אותו סטטוס, שתי משמעויות שונות לגמרי.
  signup_at     TEXT
);

CREATE TABLE IF NOT EXISTS vendors (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL,
  contact_name  TEXT    NOT NULL DEFAULT '',
  email         TEXT    NOT NULL UNIQUE,
  phone         TEXT    NOT NULL DEFAULT '',
  password_hash TEXT    NOT NULL,
  status        TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended')),
  read_only     INTEGER NOT NULL DEFAULT 0,
  created_at    TEXT    NOT NULL
);

-- בורד פנימי ובורדי ספקים הם ישויות נפרדות לחלוטין
CREATE TABLE IF NOT EXISTS boards (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  type       TEXT    NOT NULL CHECK (type IN ('internal','vendor')),
  vendor_id  INTEGER REFERENCES vendors(id) ON DELETE CASCADE,
  created_at TEXT    NOT NULL
);

-- עמודות מותאמות אישית לכל בורד (הרחבה מעבר לשלוש ברירות המחדל)
CREATE TABLE IF NOT EXISTS board_columns (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  board_id  INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  key       TEXT    NOT NULL,
  label     TEXT    NOT NULL,
  position  INTEGER NOT NULL DEFAULT 0,
  is_final  INTEGER NOT NULL DEFAULT 0,
  color     TEXT    NOT NULL DEFAULT '#94a3b8',
  UNIQUE (board_id, key)
);

CREATE TABLE IF NOT EXISTS projects (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  manager_id  INTEGER REFERENCES users(id),
  start_date  TEXT,
  due_date    TEXT,
  status      TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active','frozen','done')),
  created_at  TEXT    NOT NULL,
  created_by  INTEGER REFERENCES users(id),
  color       TEXT    NOT NULL DEFAULT '',
  /*
   * איזו רשימת סטטוסי בקרה חלה על הפרויקט — המשתמש שבנה אותה. ‎NULL‎ פירושו
   * שלא נבחרה רשימה, ואז שורות הפרויקט אינן נצבעות כלל.
   */
  status_owner_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  /*
   * תת-פרויקט. ‎SET NULL‎ ולא ‎CASCADE‎ בכוונה, להבדיל מתת-משימה: מחיקת
   * פרויקט אב אינה אמורה למחוק את הפרויקטים שתחתיו ואת כל המשימות שבהם —
   * הם עולים לרמה הראשית ונשארים.
   */
  parent_project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  title              TEXT    NOT NULL,
  description        TEXT    NOT NULL DEFAULT '',
  project_id         INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  board_id           INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  assignee_type      TEXT    CHECK (assignee_type IN ('user','vendor')),
  assignee_id        INTEGER,
  status             TEXT    NOT NULL DEFAULT 'new',
  priority           TEXT    NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')),
  due_date           TEXT,
  created_at         TEXT    NOT NULL,
  created_by         INTEGER REFERENCES users(id),
  status_changed_at  TEXT    NOT NULL,
  completed_at       TEXT,
  activate_at        TEXT,               -- משימות עתידיות מתוזמנות
  depends_on_task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  is_recurring       INTEGER NOT NULL DEFAULT 0,
  recurrence_freq    TEXT    CHECK (recurrence_freq IN ('daily','weekly','monthly')),
  recurrence_policy  TEXT    NOT NULL DEFAULT 'inherit',  -- inherit | skip_if_open | always
  recurrence_parent  INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  last_spawned_at    TEXT,
  archived           INTEGER NOT NULL DEFAULT 0,
  escalated          INTEGER NOT NULL DEFAULT 0,
  /*
   * תת-משימה. שדה על ‎tasks‎ ולא טבלה נפרדת, מפני שתת-משימה *היא* משימה:
   * אצל מי שקיבל אותה היא מופיעה בלוח ובדף הבית כמו כל משימה, עם סטטוס,
   * יעד, שרשור, קבצים והתראות. טבלה נפרדת הייתה מחייבת לשכפל את כל אלה,
   * ולבנות כל תכונה עתידית פעמיים.
   */
  parent_task_id     INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  /*
   * סטטוס בטקסט חופשי, שורה אחת: "ממתין לטופס 360", "אושר מחיר". זה מה
   * שמופיע בטבלת הבקרה, ולכן הוא שדה ולא תגובה. העדכון המפורט נשאר בשרשור
   * התגובות — שם יש לו היסטוריה, מחבר, זמן וקבצים, ושדה שנדרס בכל עדכון
   * היה מוחק בדיוק את מה שמעניין בבקרה.
   */
  status_short       TEXT    NOT NULL DEFAULT '',
  /*
   * הופקד ואינו בשימוש: בגרסה הראשונה סטטוס הבקרה היה מפתח מרשימה סגורה
   * בקוד. הרשימה עברה לטבלה ‎task_statuses‎ שהמשתמש בונה, והשיוך עובר דרך
   * ‎track_status_id‎. העמודה נשארת כי הסרת עמודה ב-SQLite מחייבת בניית
   * הטבלה מחדש, וזה מחיר גבוה מדי עבור שדה ריק.
   */
  track_status       TEXT    NOT NULL DEFAULT '',
  /*
   * סטטוס הבקרה שנבחר למשימה. ‎SET NULL‎ — מחיקת סטטוס מהרשימה אינה מוחקת
   * את המשימות שסומנו בו, הן חוזרות ללא סטטוס.
   */
  track_status_id    INTEGER REFERENCES task_statuses(id) ON DELETE SET NULL
);

CREATE TABLE IF NOT EXISTS checklist_items (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id  INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  text     TEXT    NOT NULL,
  done     INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0,
  -- לפעמים לסעיף יש תהליך משל עצמו: הערה חופשית, ולצדה שרשור תגובות
  -- (טבלת comments, דרך checklist_item_id)
  note     TEXT    NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS comments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  -- תגובה על סעיף בצ'קליסט ולא על המשימה כולה. השרשור יושב באותה טבלה
  -- כדי שכל מה שכבר עובד בתגובות — תיוגים, קבצים והערות פנימיות — יעבוד גם שם.
  checklist_item_id INTEGER REFERENCES checklist_items(id) ON DELETE CASCADE,
  author_type TEXT    NOT NULL CHECK (author_type IN ('user','vendor','system')),
  author_id   INTEGER,
  body        TEXT    NOT NULL,
  internal    INTEGER NOT NULL DEFAULT 0,   -- הערות פנימיות מוסתרות מהספק
  created_at  TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS comment_mentions (
  comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (comment_id, user_id)
);

-- אחראים נוספים על משימה, מעבר לאחראי הראשי שיושב על tasks.assignee_id.
--
-- טבלה נפרדת ולא עמודה שנייה: לא כל משימה מתחלקת בין שניים בדיוק, ועמודה
-- שנייה הייתה מחייבת שלישית ורביעית בכל פעם שמישהו מבקש עוד אחד.
--
-- האחראי הראשי נשאר על tasks ואינו עובר לכאן, וזו החלטה מכוונת: הוא לא רק
-- שיוך אלא גם ניתוב — סוג האחראי קובע באיזה בורד המשימה יושבת, לאיזו מחלקה
-- היא נספרת ואיזו זרימת סטטוסים חלה עליה. אחראי נוסף אינו מזיז דבר מאלה,
-- ובדיוק לכן הוא יכול להיות ספק בזמן שהאחראי הראשי הוא עובד פנימי — שני
-- בורדים לאותה משימה אינם אפשריים, ושתי אחריויות כן.
CREATE TABLE IF NOT EXISTS task_assignees (
  task_id       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  assignee_type TEXT    NOT NULL CHECK (assignee_type IN ('user','vendor')),
  assignee_id   INTEGER NOT NULL,
  added_at      TEXT    NOT NULL,
  added_by      INTEGER REFERENCES users(id),
  PRIMARY KEY (task_id, assignee_type, assignee_id)
);

-- קבצים מצורפים עם שמירת גרסאות היסטוריות (לא דריסה)
CREATE TABLE IF NOT EXISTS attachments (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id       INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  filename      TEXT    NOT NULL,
  stored_name   TEXT    NOT NULL,
  version       INTEGER NOT NULL DEFAULT 1,
  size          INTEGER NOT NULL DEFAULT 0,
  mime          TEXT    NOT NULL DEFAULT 'application/octet-stream',
  uploader_type TEXT    NOT NULL CHECK (uploader_type IN ('user','vendor')),
  uploader_id   INTEGER NOT NULL,
  created_at    TEXT    NOT NULL
);

/*
 * תמונות של פרויקט: לוגו אחד, ולצדו גלריה להדמיות ולחומרים חזותיים.
 * טבלה נפרדת ולא attachments, כי שם task_id הוא NOT NULL — תמונה של פרויקט
 * אינה תלויה בשום משימה, ואמורה לשרוד גם כשכל משימותיו נמחקות.
 */
CREATE TABLE IF NOT EXISTS project_images (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  kind        TEXT    NOT NULL CHECK (kind IN ('logo','gallery')),
  filename    TEXT    NOT NULL,
  stored_name TEXT    NOT NULL,
  size        INTEGER NOT NULL DEFAULT 0,
  mime        TEXT    NOT NULL,
  caption     TEXT    NOT NULL DEFAULT '',
  uploaded_by INTEGER REFERENCES users(id),
  created_at  TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS notifications (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type  TEXT    NOT NULL CHECK (target_type IN ('user','vendor')),
  target_id    INTEGER NOT NULL,
  kind         TEXT    NOT NULL,   -- vendor_reminder | manager_alert | overdue | escalation | mention | status_change | assignment
  title        TEXT    NOT NULL,
  body         TEXT    NOT NULL DEFAULT '',
  task_id      INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  is_read      INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT    NOT NULL
);

-- לוג בלתי ניתן לשינוי — נאכף גם ברמת ה-DB
CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id    INTEGER REFERENCES tasks(id) ON DELETE CASCADE,
  actor_type TEXT    NOT NULL CHECK (actor_type IN ('user','vendor','system')),
  actor_id   INTEGER,
  actor_name TEXT    NOT NULL DEFAULT '',
  action     TEXT    NOT NULL,
  details    TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL
);

CREATE TRIGGER IF NOT EXISTS audit_log_no_update
BEFORE UPDATE ON audit_log
BEGIN
  SELECT RAISE(ABORT, 'לוג ההיסטוריה אינו ניתן לעריכה');
END;

CREATE TRIGGER IF NOT EXISTS audit_log_no_delete
BEFORE DELETE ON audit_log
WHEN (SELECT 1 FROM tasks WHERE id = OLD.task_id) IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'לוג ההיסטוריה אינו ניתן למחיקה');
END;

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- מנוע כללים ניתן להרחבה
CREATE TABLE IF NOT EXISTS automation_rules (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  trigger_key TEXT    NOT NULL,
  params      TEXT    NOT NULL DEFAULT '{}',
  action_key  TEXT    NOT NULL,
  enabled     INTEGER NOT NULL DEFAULT 1,
  built_in    INTEGER NOT NULL DEFAULT 0,
  last_run_at TEXT,
  created_at  TEXT    NOT NULL
);

-- מונע שליחת אותה התראה אוטומטית פעמיים
CREATE TABLE IF NOT EXISTS rule_fires (
  rule_id    INTEGER NOT NULL REFERENCES automation_rules(id) ON DELETE CASCADE,
  task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  marker     TEXT    NOT NULL DEFAULT '',
  fired_at   TEXT    NOT NULL,
  PRIMARY KEY (rule_id, task_id, marker)
);

-- נעיצת פרויקטים לראש תפריט הצד. אישית לכל משתמש.
CREATE TABLE IF NOT EXISTS project_pins (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  created_at TEXT    NOT NULL,
  PRIMARY KEY (user_id, project_id)
);

/*
 * העדפות תצוגה אישיות — חתך הלוח, מצב התצוגה וכדומה.
 *
 * נשמרות בשרת ולא רק ב-‎localStorage‎ מפני ש-‎localStorage‎ הוא לכל דפדפן
 * בנפרד: מי שעובד במשרד ובנייד, או שהתחבר מדפדפן אחר, חזר בכל פעם לחתך
 * ריק והרגיש שההעדפה לא נשמרה. כאן היא הולכת אחרי המשתמש.
 *
 * ‎value‎ הוא JSON חופשי — אין כאן סכימה לכל מפתח, כי אלה העדפות ממשק
 * שמשתנות עם המסכים ולא נתונים שמישהו שואל עליהם שאילתות.
 */
/*
 * הרשמות להתראות דחיפה. שורה לכל מכשיר ולא לכל משתמש — לאדם אחד יש מחשב
 * וטלפון, ולכל אחד מהם endpoint משלו אצל שירות הדחיפה.
 *
 * ‎endpoint‎ ייחודי: אותו מכשיר שנרשם מחדש מעדכן את שורתו ואינו מוסיף שורה.
 */
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  endpoint   TEXT    NOT NULL UNIQUE,
  p256dh     TEXT    NOT NULL,
  auth       TEXT    NOT NULL,
  created_at TEXT    NOT NULL
);

/*
 * סטטוסי בקרה — רשימה שכל משתמש בונה לעצמו, ומוחלת על פרויקט.
 *
 * טבלה ולא רשימה בקוד, כי המשתמש מוסיף, עורך, מוחק ובוחר צבעים. ‎user_id‎
 * הוא מי שבנה את הרשימה: הבנייה אישית, אבל השימוש הוא ברמת הפרויקט — פרויקט
 * מצביע על רשימה אחת, וכל מי שרואה את הפרויקט רואה את אותם צבעים. אחרת אותה
 * טבלת בקרה הייתה נראית שונה לכל אדם, ובקרה משותפת דורשת שפה משותפת.
 *
 * ‎position‎ קובע את הסדר בבורר; אין משמעות סמנטית לסדר.
 */
CREATE TABLE IF NOT EXISTS task_statuses (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label      TEXT    NOT NULL,
  color      TEXT    NOT NULL,
  position   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT    NOT NULL
);

CREATE TABLE IF NOT EXISTS user_prefs (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key        TEXT    NOT NULL,
  value      TEXT    NOT NULL,
  updated_at TEXT    NOT NULL,
  PRIMARY KEY (user_id, key)
);

CREATE TABLE IF NOT EXISTS saved_filters (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name       TEXT    NOT NULL,
  payload    TEXT    NOT NULL,
  created_at TEXT    NOT NULL
);

/*
 * תבניות משימה ופרויקט.
 *
 * ‎department_id‎ הוא היקף הראייה: תבנית שייכת למחלקה שיצרה אותה, ועובדי
 * מחלקה אחת אינם רואים את התבניות של השנייה — "רישום רכב גישור" של התפעול
 * אינו רלוונטי לשיווק, ורשימה מעורבת הופכת את הבורר לבלתי שמיש.
 * ‎NULL‎ פירושו תבנית ארגונית שרואים כולם, וזה גם המצב של תבניות שנוצרו
 * לפני ההפרדה.
 */
CREATE TABLE IF NOT EXISTS templates (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  kind          TEXT    NOT NULL CHECK (kind IN ('task','project')),
  name          TEXT    NOT NULL,
  payload       TEXT    NOT NULL,
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  updated_at    TEXT,
  updated_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT    NOT NULL
);

-- הרשאות אישיות מעל התפקיד. מנהל מחלקה מעניק אותן לעובד שלו — למשל מזכירה
-- שצריכה לראות את כל משימות המחלקה ולהקצות משימות לחברי הצוות.
CREATE TABLE IF NOT EXISTS user_grants (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  grant_key  TEXT    NOT NULL,
  granted_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT    NOT NULL,
  PRIMARY KEY (user_id, grant_key)
);

-- מחלקות הארגון. לכל מחלקה מנהל אחד, וכל עובד משויך למחלקה אחת.
CREATE TABLE IF NOT EXISTS departments (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  name            TEXT NOT NULL UNIQUE,
  manager_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
  created_at      TEXT NOT NULL
);

-- הזמנות למערכת: קישור חד-פעמי לקביעת סיסמה, במקום להעביר סיסמאות בדואר
CREATE TABLE IF NOT EXISTS invites (
  token       TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('user','vendor')),
  target_id   INTEGER NOT NULL,
  invited_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  used_at     TEXT
);

CREATE INDEX IF NOT EXISTS idx_invites_target ON invites(target_type, target_id);

CREATE TABLE IF NOT EXISTS sessions (
  token       TEXT PRIMARY KEY,
  actor_type  TEXT NOT NULL CHECK (actor_type IN ('user','vendor')),
  actor_id    INTEGER NOT NULL,
  created_at  TEXT NOT NULL,
  expires_at  TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_tasks_board    ON tasks(board_id);
CREATE INDEX IF NOT EXISTS idx_tasks_project  ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assignee_type, assignee_id);
-- האינדקס ההופכי: המפתח הראשי נפתח ב-task_id, אבל השאילתה השכיחה היא
-- ההפוכה — "אילו משימות אני אחראי עליהן" — והיא זו שרצה בכל רשימת משימות
CREATE INDEX IF NOT EXISTS idx_task_assignees_who ON task_assignees(assignee_type, assignee_id);
CREATE INDEX IF NOT EXISTS idx_notif_target   ON notifications(target_type, target_id, is_read);
CREATE INDEX IF NOT EXISTS idx_audit_task     ON audit_log(task_id);

/*
 * משימת AI — בקשה מאדם מסוים, שה-AI מנסח, שולח ועוקב אחריה עד שהיא מתקבלת.
 *
 * טבלה נלווית ולא עמודות על ‎tasks‎: משימת AI *היא* משימה — היא מופיעה בלוח,
 * בדף הבית ובבקרה כמו כל משימה — וכאן נשמר רק מה שייחודי למעקב. כך כל מה
 * שכבר עובד על משימות (פרויקט, יעד, קבצים, שרשור, היסטוריה) עובד גם עליה.
 */
CREATE TABLE IF NOT EXISTS ai_requests (
  id                  INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id             INTEGER NOT NULL UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
  owner_id            INTEGER NOT NULL REFERENCES users(id),
  instruction         TEXT    NOT NULL,             -- מה שהמשתמש כתב, כלשונו
  goal                TEXT    NOT NULL DEFAULT '',  -- הבקשה בניסוח של ה-AI
  success_criteria    TEXT    NOT NULL DEFAULT '',  -- מתי נחשב שהתקבל
  contact_name        TEXT    NOT NULL DEFAULT '',
  contact_email       TEXT    NOT NULL DEFAULT '',
  contact_phone       TEXT    NOT NULL DEFAULT '',
  contact_type        TEXT    NOT NULL DEFAULT 'external' CHECK (contact_type IN ('external','vendor','user')),
  contact_ref_id      INTEGER,
  -- draft | waiting | needs_user | paused | stalled | completed | stopped
  state               TEXT    NOT NULL DEFAULT 'draft',
  policy              TEXT    NOT NULL DEFAULT '{}',
  -- ניסיונות רצופים שלא נענו — מתאפס בכל תשובה של הנמען
  unanswered_email    INTEGER NOT NULL DEFAULT 0,
  unanswered_whatsapp INTEGER NOT NULL DEFAULT 0,
  next_action_at      TEXT,
  last_outbound_at    TEXT,
  last_inbound_at     TEXT,
  owner_question      TEXT    NOT NULL DEFAULT '',  -- שאלה פתוחה שה-AI מחכה שהמשתמש יענה עליה
  -- למה המעקב מחכה למשתמש: approve_reminder | contact_detected | handled_elsewhere. ריק = אין עצירה מיוחדת
  attention           TEXT    NOT NULL DEFAULT '',
  contact_checked_at  TEXT,                         -- הבדיקה האחרונה בתיבת ה-Gmail: כתבתי לנמען / הוא ענה ישירות אליי
  last_summary        TEXT    NOT NULL DEFAULT '',
  error               TEXT    NOT NULL DEFAULT '',
  created_at          TEXT    NOT NULL,
  updated_at          TEXT    NOT NULL,
  closed_at           TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_requests_due ON ai_requests(state, next_action_at);

/* כל הודעה שיצאה או נכנסה במסגרת המעקב, בכל ערוץ */
CREATE TABLE IF NOT EXISTS ai_messages (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  request_id   INTEGER NOT NULL REFERENCES ai_requests(id) ON DELETE CASCADE,
  direction    TEXT    NOT NULL CHECK (direction IN ('out','in')),
  -- ‎note‎ — עדכון שהמשתמש רשם ("דיברתי איתו") או קשר שזוהה בערוץ אחר. אינו נשלח לאיש
  channel      TEXT    NOT NULL CHECK (channel IN ('email','whatsapp','note')),
  -- initial | reminder | reply | thanks | inbound | manual (עדכון ידני) | owner_contact (המשתמש כתב לנמען בעצמו)
  kind         TEXT    NOT NULL,
  -- pending_approval | sent | failed | received | discarded
  status       TEXT    NOT NULL,
  subject      TEXT    NOT NULL DEFAULT '',
  body         TEXT    NOT NULL DEFAULT '',
  message_id   TEXT,                    -- Message-ID של המייל, לשרשור ולזיהוי תשובה
  external_id  TEXT,                    -- וואטסאפ: מזהה ההודעה אצל הספק. מייל: השרשור ב-Gmail של השולח
  gmail_id     TEXT,                    -- מייל שיצא מתיבת המשתמש: המזהה שלו ב-Gmail, כדי לא לזהות אותו כ"כתבת בעצמך"
  from_address TEXT    NOT NULL DEFAULT '',
  verdict      TEXT,                    -- הכרעת ה-AI על הודעה נכנסת
  analysis     TEXT    NOT NULL DEFAULT '',
  attachment_ids TEXT  NOT NULL DEFAULT '[]',
  error        TEXT    NOT NULL DEFAULT '',
  created_at   TEXT    NOT NULL,
  sent_at      TEXT
);

CREATE INDEX IF NOT EXISTS idx_ai_messages_req ON ai_messages(request_id);
CREATE INDEX IF NOT EXISTS idx_ai_messages_mid ON ai_messages(message_id);

/*
 * ערוצי שליחה אישיים — כרגע וואטסאפ מהמספר של המשתמש. האסימון יושב כאן
 * ולא בהעדפות המשתמש, כי ההעדפות נשלחות ללקוח ב-bootstrap.
 */
CREATE TABLE IF NOT EXISTS user_channels (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider    TEXT    NOT NULL,
  api_url     TEXT    NOT NULL DEFAULT '',
  instance_id TEXT    NOT NULL DEFAULT '',
  api_token   TEXT    NOT NULL DEFAULT '',
  phone       TEXT    NOT NULL DEFAULT '',
  state       TEXT    NOT NULL DEFAULT 'unknown',
  checked_at  TEXT,
  created_at  TEXT    NOT NULL,
  PRIMARY KEY (user_id, provider)
);

/*
 * חיבור Gmail אישי — קריאה בלבד. אסימון הרענון מוצפן (‎server/secrets.js‎),
 * כדי שהסריקה של הבוקר תעבוד גם כשהמשתמש אינו מחובר למערכת.
 */
CREATE TABLE IF NOT EXISTS mail_connections (
  user_id        INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  email          TEXT    NOT NULL DEFAULT '',
  refresh_token  TEXT    NOT NULL DEFAULT '',   -- מוצפן
  scope          TEXT    NOT NULL DEFAULT '',
  state          TEXT    NOT NULL DEFAULT 'ok', -- ok | revoked | error
  error          TEXT    NOT NULL DEFAULT '',
  scan_running   INTEGER NOT NULL DEFAULT 0,
  scan_progress  TEXT    NOT NULL DEFAULT '{}',
  last_scan_at   TEXT,
  created_at     TEXT    NOT NULL
);

/*
 * חשבונות Google נוספים של אותו עובד — "תיבה נוספת". אותם שדות כמו החיבור
 * הראשי (‎mail_connections‎); המזהה הוא מספר התיבה (‎box‎) בטבלאות שמסמנות
 * מאיזו תיבה הגיע משהו. ‎0‎ — התיבה הראשית.
 */
CREATE TABLE IF NOT EXISTS mail_accounts (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email          TEXT    NOT NULL DEFAULT '',
  refresh_token  TEXT    NOT NULL DEFAULT '',   -- מוצפן
  scope          TEXT    NOT NULL DEFAULT '',
  state          TEXT    NOT NULL DEFAULT 'ok',
  error          TEXT    NOT NULL DEFAULT '',
  scan_running   INTEGER NOT NULL DEFAULT 0,
  scan_progress  TEXT    NOT NULL DEFAULT '{}',
  last_scan_at   TEXT,
  created_at     TEXT    NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_mail_accounts_email ON mail_accounts(user_id, email);

/*
 * כל מייל שנסרק, פעם אחת לכל תיבה. ‎header_id‎ הוא ה-Message-ID של המייל —
 * זהה בכל התיבות שקיבלו אותו — ועליו נשענת מניעת הכפילויות בין עובדים.
 */
CREATE TABLE IF NOT EXISTS mail_scanned (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  gmail_id    TEXT    NOT NULL,
  header_id   TEXT,
  outcome     TEXT    NOT NULL,   -- suggested | skipped | reply | duplicate | not_mine | error
  scanned_at  TEXT    NOT NULL,
  PRIMARY KEY (user_id, gmail_id)
);
CREATE INDEX IF NOT EXISTS idx_mail_scanned_header ON mail_scanned(header_id);

/*
 * בוט הוואטסאפ של הארגון — מספר אחד, מחובר דרך Green API, שמצורף לקבוצות
 * הפרויקטים ומקבל גם הודעות פרטיות מעובדים. שורה אחת בלבד (‎id = 1‎).
 * האסימון מוצפן (‎server/secrets.js‎) ואינו נשלח לעולם ללקוח.
 */
CREATE TABLE IF NOT EXISTS wa_bot (
  id          INTEGER PRIMARY KEY CHECK (id = 1),
  api_url     TEXT    NOT NULL DEFAULT '',
  instance_id TEXT    NOT NULL DEFAULT '',
  api_token   TEXT    NOT NULL DEFAULT '',   -- מוצפן
  phone       TEXT    NOT NULL DEFAULT '',
  state       TEXT    NOT NULL DEFAULT 'unknown',
  checked_at  TEXT,
  created_at  TEXT    NOT NULL
);

/*
 * קבוצה שהבוט נמצא בה. קבוצה נקשרת לפרויקט אחד, פעם אחת — וכל משימה שנולדת
 * בה נפתחת תחת אותו פרויקט בלבד, כדי שלא יהיה ערבוב בין פרויקטים.
 * ‎pending‎ — הבוט צורף ועוד לא נבחר פרויקט; ההודעות ממתינות. ‎ignored‎ — לא לקרוא.
 */
CREATE TABLE IF NOT EXISTS wa_groups (
  chat_id         TEXT    PRIMARY KEY,
  name            TEXT    NOT NULL DEFAULT '',
  status          TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','ignored')),
  project_id      INTEGER REFERENCES projects(id) ON DELETE SET NULL,
  bound_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  bound_at        TEXT,
  first_seen_at   TEXT    NOT NULL,
  last_message_at TEXT
);

/*
 * הודעות קבוצה שממתינות לניתוח, וההקשר של ההודעות האחרונות. נשמרות ימים
 * ספורים בלבד ונמחקות — משימון אינו ארכיון של הקבוצה.
 */
CREATE TABLE IF NOT EXISTS wa_messages (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  chat_id      TEXT    NOT NULL,
  message_id   TEXT    NOT NULL UNIQUE,
  sender_phone TEXT    NOT NULL DEFAULT '',
  sender_name  TEXT    NOT NULL DEFAULT '',
  user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  text         TEXT    NOT NULL DEFAULT '',
  at           TEXT    NOT NULL,
  -- 0 ממתינה לניתוח · 1 נותחה
  processed    INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_wa_messages_chat ON wa_messages(chat_id, processed, at);

/*
 * 📞 יומן השיחות הקוליות שהיו בהן סימני אי-הבנה (‎voice-review.js‎): התמליל, הסימנים והלקחים. נמחק אחרי 30 יום.
 */
CREATE TABLE IF NOT EXISTS voice_call_reviews (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER REFERENCES users(id) ON DELETE CASCADE,
  at          TEXT    NOT NULL,
  reason      TEXT    NOT NULL DEFAULT '',
  flags       TEXT    NOT NULL DEFAULT '[]',
  log         TEXT    NOT NULL DEFAULT '[]',
  personal    TEXT    NOT NULL DEFAULT '[]',
  global      TEXT    NOT NULL DEFAULT '[]',
  pr_url      TEXT    NOT NULL DEFAULT '',
  error       TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_voice_call_reviews_at ON voice_call_reviews(at);

/* שיחה פרטית של עובד עם הבוט: טיוטת המשימה שנבנית ושורות אחרונות להקשר */
CREATE TABLE IF NOT EXISTS wa_chats (
  user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  draft       TEXT    NOT NULL DEFAULT '',
  awaiting    INTEGER NOT NULL DEFAULT 0,   -- 1 = הטיוטה הוצגה ומחכה ל"כן"
  history     TEXT    NOT NULL DEFAULT '[]',
  updated_at  TEXT    NOT NULL
);

/*
 * הודעות יזומות של הבוט (קיבלת משימה) שנוצרו מחוץ לשעות הפעילות או בשבת —
 * נשלחות כשהחלון נפתח.
 */
/*
 * הודעות שעובד העביר (Forward) לבוט, וממתינות להוראה מה לעשות איתן ("לשושנה,
 * תפתח משימה"). ‎kind‎: ‎forward‎ — ההודעה שהועברה · ‎note‎ — הוראה חלקית שכבר
 * נאמרה עליהן. נמחקות כשההוראה טופלה, או אחרי חלון ההמתנה.
 */
CREATE TABLE IF NOT EXISTS wa_forwards (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT    NOT NULL DEFAULT 'forward',
  text        TEXT    NOT NULL,
  at          TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_wa_forwards_user ON wa_forwards(user_id, id);

/*
 * הסקירה הלילית של יומן הבוט (‎server/bot-review.js‎): מה עבד, מה לא, מה
 * למדנו על האנשים, ואילו תיקונים מוצעים. ‎fixes‎ — מערך: כותרת, הבעיה, דוגמה,
 * קישור למיזוג, ומצב שהמנהל קובע (‎new‎ · ‎done‎ · ‎dismissed‎) עם הערה —
 * והסקירה הבאה רואה את ההחלטות ולומדת מהן.
 */
CREATE TABLE IF NOT EXISTS bot_reviews (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at     TEXT    NOT NULL,
  period_from    TEXT    NOT NULL DEFAULT '',
  period_to      TEXT    NOT NULL DEFAULT '',
  subject        TEXT    NOT NULL DEFAULT '',
  summary        TEXT    NOT NULL DEFAULT '',
  conversations  INTEGER NOT NULL DEFAULT 0,
  succeeded      INTEGER NOT NULL DEFAULT 0,
  patterns       TEXT    NOT NULL DEFAULT '[]',
  fixes          TEXT    NOT NULL DEFAULT '[]',
  emailed        INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS wa_outbox (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER REFERENCES users(id) ON DELETE CASCADE,
  chat_id     TEXT    NOT NULL,
  text        TEXT    NOT NULL,
  task_id     INTEGER,
  action      TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL
);

/*
 * תובנות מהמיילים: שורה אחת לכל מייל, כדי שבקשה חוזרת לא תנתח שוב את אותו
 * מייל. גוף המייל אינו נשמר — רק השולח, הנושא והתובנה. נמחק אחרי 7 ימים.
 */
/*
 * 🧠 מה המשתמש נוהג לענות — כללים קבועים שנלמדו מתשובות ששלח ("מועד תשלום לספקים:
 * ה-15 לחודש"). נכנסים להצעת התשובה הבאה בנושא (‎ai/reply-memory.js‎). כלל חדש
 * באותו נושא מחליף את הקודם. ‎example‎ — משפט קצר מהתשובה שממנה נלמד.
 */
/*
 * 📅 התראה בבוט לפני פגישה מיומן Google שלא נקבעה ממשימון — פעם אחת לכל משתתף
 * (‎meetings.sendCalendarReminders‎). ‎data‎ — הנושא, הקישור והמשתתפים, לשאלה
 * "מי משתתף?" אחרי ההתראה. נמחק אחרי יומיים.
 */
CREATE TABLE IF NOT EXISTS calendar_reminders (
  uid        TEXT    NOT NULL,
  start_at   TEXT    NOT NULL,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data       TEXT    NOT NULL,
  sent_at    TEXT    NOT NULL,
  PRIMARY KEY (uid, start_at, user_id)
);

/*
 * 🎥 אחרי פגישה מוקלטת — לכל משתתף פנייה אחת (‎ai/meeting-followup.js‎). ‎source‎:
 * ‎zoom‎ (‎ref‎ = ‎meetings.id‎) או ‎timeless‎ (‎ref‎ = מזהה הפגישה ב-Timeless). נמחק אחרי חודש.
 */
CREATE TABLE IF NOT EXISTS meeting_followups (
  source     TEXT    NOT NULL,
  ref        TEXT    NOT NULL,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title      TEXT    NOT NULL DEFAULT '',
  start_at   TEXT    NOT NULL,
  end_at     TEXT    NOT NULL,
  data       TEXT    NOT NULL DEFAULT '{}',
  sent_at    TEXT    NOT NULL,
  PRIMARY KEY (source, ref, user_id)
);
CREATE INDEX IF NOT EXISTS idx_meeting_followups_user ON meeting_followups (user_id, sent_at);

/*
 * 🎙 הקלטת פגישה שנשלחה לבוט (‎ai/meeting-audio.js‎). הקובץ שמור ב-‎uploads/meeting-audio‎ עד
 * שהוא מצורף למשימת הפגישה (‎task_id‎), ואז נמחק משם. ‎meeting‎ — הפגישה שנבחרה (נושא, מועד, משתתפים).
 * ‎status‎: choose / transcribing / timeless (הועלתה ל-Timeless ומחכה לתמליל — ‎timeless_id‎) / ready / empty / error / expired.
 */
CREATE TABLE IF NOT EXISTS meeting_audio (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id          INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  stored_name      TEXT    NOT NULL,
  filename         TEXT    NOT NULL DEFAULT '',
  mime             TEXT    NOT NULL DEFAULT '',
  size             INTEGER NOT NULL DEFAULT 0,
  status           TEXT    NOT NULL DEFAULT 'choose',
  meeting          TEXT,
  task_id          INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  digest           TEXT,
  transcript_chars INTEGER,
  error            TEXT,
  timeless_id      TEXT,
  timeless_at      TEXT,
  duration_sec     INTEGER,
  created_at       TEXT    NOT NULL
);

/*
 * 📄 חשבונית / תעודת משלוח שהגיעה במייל (‎ai/mail-actions.js‎) — הבוט מציע קבלת סחורה, והקובץ
 * יורד מ-Gmail רק כשהעובד אומר "כן". ‎status‎: pending / asked / later / started / declined.
 */
CREATE TABLE IF NOT EXISTS mail_goods_docs (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  gmail_id     TEXT    NOT NULL,
  box          INTEGER NOT NULL DEFAULT 0,
  kind         TEXT    NOT NULL DEFAULT 'invoice',
  filename     TEXT    NOT NULL,
  mime         TEXT    NOT NULL DEFAULT '',
  supplier     TEXT    NOT NULL DEFAULT '',
  from_name    TEXT    NOT NULL DEFAULT '',
  from_email   TEXT    NOT NULL DEFAULT '',
  subject      TEXT    NOT NULL DEFAULT '',
  status       TEXT    NOT NULL DEFAULT 'pending',
  snooze_until TEXT,
  asked_at     TEXT,
  decided_at   TEXT,
  created_at   TEXT    NOT NULL,
  UNIQUE (user_id, gmail_id, filename)
);

/*
 * 👤 בעל המייל (‎server/mail/mail-owner.js‎): לכל מייל (‎Message-ID‎) בעלים אחד בארגון — רק לו הבוט מזכיר, מציע תשובה
 * ומציע קבלת סחורה. ‎bulk‎ — תפוצה (יותר מ-6 ב-"אל"): בלי תזכורות. ‎handled_at‎ — מישהו מהארגון כבר ענה: לאף אחד.
 */
CREATE TABLE IF NOT EXISTS mail_owner (
  header_id   TEXT    PRIMARY KEY,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reason      TEXT    NOT NULL DEFAULT '',
  bulk        INTEGER NOT NULL DEFAULT 0,
  handled_at  TEXT,
  created_at  TEXT    NOT NULL
);

/*
 * 🗂 תור המסמכים של משימון פריוריטי (‎server/priority/priority-docs.js‎): כל מסמך שנכנס לעבודה — ממייל,
 * מגרירה במסך — עם הסוג (‎doc‎), המקור והשלב בשרשרת. הקובץ: ‎file_path‎ (יחסי לתיקיית ההעלאות),
 * ובמסמך ממייל — יורד מ-Gmail בפעם הראשונה שצריך אותו.
 * ‎stage‎: new (התקבל) · bot (בטיפול בבוט) · draft (טיוטא בפריוריטי) · waiting (מחכה לאישור בפריוריטי)
 *         · done (סופי) · cancelled (בוטל) · rejected (הוצא מהתור). ‎docno‎ — המספר בפריוריטי (GR / PD).
 * ‎source‎: mail · upload · whatsapp (נפתח ישר בבוט — נרשם כדי שהשרשרת תראה הכל).
 */
CREATE TABLE IF NOT EXISTS priority_docs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id        INTEGER NOT NULL DEFAULT 1,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  doc           TEXT    NOT NULL,
  source        TEXT    NOT NULL DEFAULT 'upload',
  mail_goods_id INTEGER,
  filename      TEXT    NOT NULL DEFAULT '',
  mime          TEXT    NOT NULL DEFAULT '',
  size          INTEGER NOT NULL DEFAULT 0,
  file_path     TEXT    NOT NULL DEFAULT '',
  supplier      TEXT    NOT NULL DEFAULT '',
  from_name     TEXT    NOT NULL DEFAULT '',
  from_email    TEXT    NOT NULL DEFAULT '',
  subject       TEXT    NOT NULL DEFAULT '',
  stage         TEXT    NOT NULL DEFAULT 'new',
  docno         TEXT    NOT NULL DEFAULT '',
  company       TEXT    NOT NULL DEFAULT '',
  pages         TEXT    NOT NULL DEFAULT '[]',   -- עמודים נוספים של אותו מסמך: ‎[{path, mime, name}]‎
  note          TEXT    NOT NULL DEFAULT '',
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_priority_docs_user ON priority_docs(org_id, user_id, doc, created_at);

-- 📊 צריכת הטרנזקציות של פריוריטי — לפי הספירה של משימון (‎priority/priority-usage.js‎): קריאה = שורה שחזרה (כולל שורות
-- מתת-מסכים ב-‎$expand‎), כתיבה = פעולה. יום (שעון ישראל) × חברה × ישות. המכסה של פריוריטי מתאפסת ב-1 בחודש
/*
 * 🗂 אינדקס הספקים של פריוריטי (‎server/priority/supplier-index.js‎): מספר ספק ← ח.פ., לכל חברה. נקרא פעם אחת במלואו, ואחר כך
 * רק ספקים חדשים (‎sup‎ — המספר הפנימי, עולה). לשיוך חשבוניות מהמייל לשורות בלוח התשלומים לפי הח.פ.
 */
CREATE TABLE IF NOT EXISTS priority_suppliers (
  company    TEXT    NOT NULL,
  supname    TEXT    NOT NULL,
  des        TEXT    NOT NULL DEFAULT '',
  vat        TEXT    NOT NULL DEFAULT '',
  sup        INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT    NOT NULL,
  PRIMARY KEY (company, supname)
);
CREATE INDEX IF NOT EXISTS idx_priority_suppliers_vat ON priority_suppliers(vat);

/*
 * 🆕 בקשות לרכש לפתוח ספק (‎server/priority/supplier-request.js‎): קבלת סחורה מספק שאינו בפריוריטי. ‎state‎ — מצב הקליטה
 * (JSON), להמשך כשהספק נפתח; ‎docs‎ — האישורים שנשלחו (‎account‎ / ‎books‎); ‎skip‎ — ספקים שהוצעו ונדחו; ‎found‎ — הצעות.
 * ‎status‎: pending / opened / maybe / asked / resumed / cancelled / expired. ‎mailed‎ = 0 — הצטרף לבקשה קיימת לאותו ספק.
 */
CREATE TABLE IF NOT EXISTS supplier_requests (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  company       TEXT    NOT NULL,
  user_id       INTEGER REFERENCES users(id) ON DELETE CASCADE,
  supplier_name TEXT    NOT NULL DEFAULT '',
  vat           TEXT    NOT NULL DEFAULT '',
  doc_label     TEXT    NOT NULL DEFAULT '',
  docs          TEXT    NOT NULL DEFAULT '[]',
  skip          TEXT    NOT NULL DEFAULT '[]',
  found         TEXT    NOT NULL DEFAULT '[]',
  state         TEXT    NOT NULL DEFAULT '{}',
  status        TEXT    NOT NULL DEFAULT 'pending',
  mailed        INTEGER NOT NULL DEFAULT 1,
  supname       TEXT,
  supdes        TEXT,
  created_at    TEXT    NOT NULL,
  checked_at    TEXT,
  reminded_at   TEXT,
  opened_at     TEXT,
  notified_at   TEXT,
  done_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_supplier_requests_status ON supplier_requests(status);

/*
 * 💸 תשלומים לספקים (‎server/priority/supplier-payments.js‎) — מהדוח "תשלומים לספקים — פירוט" (‎SUPPAYMENT2‎, Web SDK — לא נספר
 * במכסה), פעם ביום: העברות (BT) **וגם המחאות (CH)**. להצעת התשלום שמתאים לחשבונית בחלון "חשבונית ספק".
 */
CREATE TABLE IF NOT EXISTS supplier_payments (
  company    TEXT    NOT NULL,
  ref        TEXT    NOT NULL,
  supname    TEXT    NOT NULL,
  kind       TEXT    NOT NULL DEFAULT '',
  check_no   TEXT    NOT NULL DEFAULT '',
  gross      REAL    NOT NULL DEFAULT 0,
  wtax       REAL    NOT NULL DEFAULT 0,
  net        REAL    NOT NULL DEFAULT 0,
  pay_date   TEXT    NOT NULL DEFAULT '',
  updated_at TEXT    NOT NULL,
  PRIMARY KEY (company, ref)
);
CREATE INDEX IF NOT EXISTS idx_supplier_payments_sup ON supplier_payments(company, supname);
-- 🧾 תשלומים בלי חשבונית ספק (‎server/priority/unbilled.js‎, 10.12.26) — מהדוח "חשבוניות פתוחות" (‎SUPNOTRECON‎): שורות תשלום שלא הותאמו
--    בכרטיס הספק — הוראות קבע שנרשמו בהתאמת הבנק ("הת" ← ‎ST‎), העברות (‎BT‎) והמחאות (‎CH‎). ‎ref‎ — מספר ההעברה / ההמחאה, ולהוראת קבע
--    תנועת היומן. ‎kind = 'GI'‎ — חשבונית ספק פתוחה (‎ref‎ = ‎IVNUM‎, ‎check_no‎ = מספר החשבונית של הספק): "יש כבר חשבונית — רק לשייך"
CREATE TABLE IF NOT EXISTS unbilled_payments (
  company    TEXT    NOT NULL,
  kind       TEXT    NOT NULL,
  ref        TEXT    NOT NULL,
  supname    TEXT    NOT NULL,
  supdes     TEXT    NOT NULL DEFAULT '',
  amount     REAL    NOT NULL DEFAULT 0,
  pay_date   TEXT    NOT NULL DEFAULT '',
  details    TEXT    NOT NULL DEFAULT '',
  check_no   TEXT    NOT NULL DEFAULT '',
  updated_at TEXT    NOT NULL,
  PRIMARY KEY (company, kind, ref, supname)
);
CREATE INDEX IF NOT EXISTS idx_unbilled_payments_sup ON unbilled_payments(company, supname);
-- 🏦 המחאות שנפרעו — "משיכת שק" בדפי הבנק (בזק זהב), מכל חשבונות הבנק של החברה (‎priority/supplier-payments.js‎, 07.12.26).
--    ‎check_no‎ — בלי אפסים מובילים
CREATE TABLE IF NOT EXISTS bank_checks (
  company    TEXT    NOT NULL,
  check_no   TEXT    NOT NULL,
  cleared_on TEXT    NOT NULL DEFAULT '',
  amount     REAL    NOT NULL DEFAULT 0,
  account    TEXT    NOT NULL DEFAULT '',
  PRIMARY KEY (company, check_no, account)
);
-- 🏦 שורות החובה בדפי הבנק (‎priority/supplier-payments.js‎, 16.12.26) — העברות, הוראות קבע, המחאות, עמלות: התאריך, התיאור, הסכום
--    והאסמכתא בבנק. "שולם" מצמיד כל העברה / הוראת קבע לשורה שלה (אותו סכום, סמוך לתאריך). נכתב מחדש מהיום שנקרא
CREATE TABLE IF NOT EXISTS bank_debits (
  company    TEXT    NOT NULL,
  account    TEXT    NOT NULL DEFAULT '',
  bank_name  TEXT    NOT NULL DEFAULT '',
  line_date  TEXT    NOT NULL,
  details    TEXT    NOT NULL DEFAULT '',
  amount     REAL    NOT NULL DEFAULT 0,
  ref        TEXT    NOT NULL DEFAULT '',
  check_no   TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_bank_debits ON bank_debits(company, amount);
-- 🔁 הוראות קבע וחיובים ישירים (‎priority/supplier-payments.js‎, 16.12.26): כל שורת "הת" בכרטיסי הספקים — **גם מה שכבר הותאם
--    לחשבונית** (‎unbilled_payments‎ — רק מה שלא). ‎ref‎ — תנועת היומן (‎FNCNUM‎); ‎bank_ref‎ — האסמכתא בבנק (‎IVNUM‎)
CREATE TABLE IF NOT EXISTS standing_payments (
  company    TEXT    NOT NULL,
  ref        TEXT    NOT NULL,
  supname    TEXT    NOT NULL,
  supdes     TEXT    NOT NULL DEFAULT '',
  amount     REAL    NOT NULL DEFAULT 0,
  pay_date   TEXT    NOT NULL DEFAULT '',
  entry_date TEXT    NOT NULL DEFAULT '',
  bank_ref   TEXT    NOT NULL DEFAULT '',
  details    TEXT    NOT NULL DEFAULT '',
  updated_at TEXT    NOT NULL,
  PRIMARY KEY (company, ref, supname)
);

CREATE TABLE IF NOT EXISTS priority_usage (
  day     TEXT    NOT NULL,
  company TEXT    NOT NULL,
  entity  TEXT    NOT NULL,
  reads   INTEGER NOT NULL DEFAULT 0,
  writes  INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, company, entity)
);

/*
 * 💰 רשימת התשלומים ל-15 (‎server/priority/payments.js‎; "אפיון — רשימת תשלומים ל-15.md"): כל "חוב" שנכנס לרשימה —
 * קבלת סחורה, חשבון חלקי או חשבון עסקה — נשמר כאן, כדי לעקוב אחריו גם אחרי שיצא מהרשימה של פריוריטי.
 * ‎ref‎ — המפתח הקבוע: ‎חברה:סוג:מספר‎. ‎type‎: receipt · partial · deal.
 * ‎stage‎: open (ממתין לתשלום) · gone (יצא מהרשימה, עוד לא ידוע לאן) · invoiced (עבר לחשבונית ספק) · cancelled · paid (שלב 2).
 * ‎pay_day‎ — ה-15 שבו התשלום יוצא; ‎first_pay_day‎ — המועד בפעם הראשונה שנראה (לראות מה זז).
 * ‎data‎ — השורה האחרונה שנקראה (JSON); ‎invoices‎ — חשבוניות (GI) שכוללות את המסמך או חלק ממנו (JSON).
 * ‎paid_at‎ / ‎payment_ref‎ — תאריך ההעברה ומספרה (BT); ‎paid_how‎ — ‎amount‎ (לפי סכום). ‎notified‎ — מה כבר נשלח (JSON).
 */
CREATE TABLE IF NOT EXISTS payment_items (
  ref           TEXT    PRIMARY KEY,
  org_id        INTEGER NOT NULL DEFAULT 1,
  company       TEXT    NOT NULL,
  type          TEXT    NOT NULL,
  docno         TEXT    NOT NULL,
  stage         TEXT    NOT NULL DEFAULT 'open',
  amount        REAL    NOT NULL DEFAULT 0,
  pay_day       TEXT    NOT NULL DEFAULT '',
  first_pay_day TEXT    NOT NULL DEFAULT '',
  invoices      TEXT    NOT NULL DEFAULT '[]',
  data          TEXT    NOT NULL DEFAULT '{}',
  first_seen    TEXT    NOT NULL,
  last_seen     TEXT    NOT NULL,
  stage_at      TEXT    NOT NULL,
  paid_at       TEXT    NOT NULL DEFAULT '',
  payment_ref   TEXT    NOT NULL DEFAULT '',
  paid_how      TEXT    NOT NULL DEFAULT '',
  notified      TEXT    NOT NULL DEFAULT '{}'
);
CREATE INDEX IF NOT EXISTS idx_payment_items_stage ON payment_items(org_id, stage, pay_day);

/*
 * 🧾 יומן הפעולות הכספיות בלוח התשלומים (‎priority/finance-audit.js‎, #376): מי, מתי, איזו חברה, מה (‎action‎:
 * payment-draft · mark-paid · unmark-paid · supplier-invoice · export-xlsx · close-run · reopen-run · supplier-bank · move-pay-day · move-grant), השורה / המסמך, הסכום, הספק (קוד) וחשבון הבנק — ממוסך
 * (4 הספרות האחרונות בלבד). ‎status‎: ok, או ‎error:<קוד>‎ כשהפעולה נכשלה. רק מוסיפים — לא עורכים ולא מוחקים (נאכף ב-DB).
 * ‎user_id‎ בלי מפתח זר — מחיקת משתמש לא נוגעת ביומן (השם נשמר ב-‎user_name‎).
 */
CREATE TABLE IF NOT EXISTS finance_audit (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id      INTEGER NOT NULL DEFAULT 1,
  at          TEXT    NOT NULL,
  user_id     INTEGER,
  user_name   TEXT    NOT NULL DEFAULT '',
  company     TEXT    NOT NULL DEFAULT '',
  action      TEXT    NOT NULL,
  ref         TEXT    NOT NULL DEFAULT '',
  doc         TEXT    NOT NULL DEFAULT '',
  amount      REAL,
  supplier    TEXT    NOT NULL DEFAULT '',
  account     TEXT    NOT NULL DEFAULT '',
  status      TEXT    NOT NULL DEFAULT 'ok',
  error       TEXT    NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_finance_audit_at ON finance_audit(org_id, at);
CREATE TRIGGER IF NOT EXISTS finance_audit_no_update
BEFORE UPDATE ON finance_audit
BEGIN
  SELECT RAISE(ABORT, 'יומן הפעולות הכספיות אינו ניתן לעריכה');
END;
CREATE TRIGGER IF NOT EXISTS finance_audit_no_delete
BEFORE DELETE ON finance_audit
BEGIN
  SELECT RAISE(ABORT, 'יומן הפעולות הכספיות אינו ניתן למחיקה');
END;

/*
 * 🛒 פנייה לספקים להצעת מחיר (‎ai/rfq.js‎). ‎item‎ — מה מבוקש (JSON), ‎draft‎ — נושא וגוף המייל,
 * ‎file‎ — תמונה / קובץ שנשלחו עם הבקשה (הדמיה), מצורפים למייל: ‎{ name, mime, b64 }‎.
 * ‎status‎: draft / review / sent / summarized / closed / cancelled.
 */
CREATE TABLE IF NOT EXISTS rfq (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status        TEXT    NOT NULL DEFAULT 'draft',
  request       TEXT    NOT NULL DEFAULT '',
  item          TEXT    NOT NULL DEFAULT '{}',
  draft         TEXT    NOT NULL DEFAULT '{}',
  deadline_at   TEXT,
  sent_at       TEXT,
  polled_at     TEXT,
  summarized_at TEXT,
  task_id       INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  file          TEXT,
  created_at    TEXT    NOT NULL
);
/*
 * 🆕 מק"טים לבנייה — פריטים מדרישת רכש שאין להם מק"ט, שנשלחו במייל למנהלת הרכש (‎priority/pd-parts.js‎).
 * ‎header‎ — כותרת הדרישה (פרויקט, מחסן, רשימת מאשרים, תאריך); ‎items‎ — כל שורות הדרישה (כמויות ומק"טים);
 * ‎missing‎ — הפריטים בלי מק"ט: מה ביקשו, אילו מק"טים כבר היו בקטלוג (‎known‎), ומה נבנה (‎built‎).
 * ‎mode‎: wait (הדרישה מחכה לרכש) / partial (נשלחה רק עם המזוהים) / receipt (קבלת סחורה, נקלטה על 000 — רק הודעה כשנבנה).
 * ‎status‎: open (מחכה לבנייה) / asked (נשאל אם לבנות מחדש) / done / expired.
 */
CREATE TABLE IF NOT EXISTS pd_part_requests (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company     TEXT    NOT NULL,
  header      TEXT    NOT NULL DEFAULT '{}',
  items       TEXT    NOT NULL DEFAULT '[]',
  missing     TEXT    NOT NULL DEFAULT '[]',
  mode        TEXT    NOT NULL DEFAULT 'wait',
  prdno       TEXT,
  status      TEXT    NOT NULL DEFAULT 'open',
  sent_to     TEXT    NOT NULL DEFAULT '',
  token       TEXT,
  checked_at  TEXT,
  asked_at    TEXT,
  created_at  TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_pd_part_requests ON pd_part_requests(status, user_id);
/*
 * ✍️ הוראת העברה לחתימה (‎priority/transfer-sign.js‎, 07.12.26): הבקשה, מורשי החתימה (כל אחד עם קישור משלו — ‎token‎), והחתימות.
 * ‎mode‎: all (כולם, לפי הסדר) / any (הראשון שחותם). ‎status‎: pending / approved / rejected / cancelled.
 * ‎letter‎ — נתוני המכתב (לציור מחדש עם החתימות). ‎result‎ — למי נשלח בסוף, ומה צורף לפריוריטי.
 */
CREATE TABLE IF NOT EXISTS transfer_signs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id      INTEGER NOT NULL DEFAULT 1,
  ref         TEXT    NOT NULL,
  company     TEXT    NOT NULL,
  doc_type    TEXT    NOT NULL DEFAULT '',
  docno       TEXT    NOT NULL DEFAULT '',
  supplier    TEXT    NOT NULL DEFAULT '',
  net         REAL    NOT NULL DEFAULT 0,
  letter      TEXT    NOT NULL DEFAULT '{}',
  info        TEXT    NOT NULL DEFAULT '{}',
  mode        TEXT    NOT NULL DEFAULT 'all',
  channel     TEXT    NOT NULL DEFAULT 'both',
  signers     TEXT    NOT NULL DEFAULT '[]',
  status      TEXT    NOT NULL DEFAULT 'pending',
  result      TEXT    NOT NULL DEFAULT '{}',
  created_by  INTEGER,
  created_at  TEXT    NOT NULL,
  done_at     TEXT
);
CREATE INDEX IF NOT EXISTS idx_transfer_signs ON transfer_signs(ref, status);
CREATE TABLE IF NOT EXISTS transfer_sign_tokens (
  token       TEXT    PRIMARY KEY,
  sign_id     INTEGER NOT NULL REFERENCES transfer_signs(id) ON DELETE CASCADE,
  idx         INTEGER NOT NULL
);
/*
 * 📋 קבלת סחורה מול הזמנה, כשמספר ההזמנה לא הופיע בתעודה — לדוח השבועי לרכש (‎priority/buyer-notices.js‎).
 * ‎reported_at‎ — נכלל בדוח. נמחק אחרי 180 יום.
 */
CREATE TABLE IF NOT EXISTS gr_no_po (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  company     TEXT    NOT NULL,
  supname     TEXT    NOT NULL DEFAULT '',
  supdes      TEXT    NOT NULL DEFAULT '',
  booknum     TEXT    NOT NULL DEFAULT '',
  docno       TEXT    NOT NULL,
  ordname     TEXT    NOT NULL DEFAULT '',
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at  TEXT    NOT NULL,
  reported_at TEXT
);
/*
 * 🏷️ הוספה למחירון ספק מהזמנת רכש (‎priority/po-pricelist.js‎). שורה לכל הזמנה (וגרסה).
 * ‎items‎ — הפריטים שאינם במחירון: ‎[{ n, part, des, unit, price, prices, pick }]‎; ‎list‎ — המחירון שאליו כותבים;
 * ‎written‎ — מה נכתב (המפתחות בפריוריטי, בשביל הביטול).
 * ‎status‎: pending (מחכה לשליחה) / asked / done / declined / none (אין מה להציע) / no_list (לספק אין מחירון) / undone / expired.
 */
CREATE TABLE IF NOT EXISTS po_pricelist_offers (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  company     TEXT    NOT NULL,
  ordname     TEXT    NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  supname     TEXT    NOT NULL,
  supdes      TEXT    NOT NULL DEFAULT '',
  projdocno   TEXT,
  projdes     TEXT    NOT NULL DEFAULT '',
  items       TEXT    NOT NULL DEFAULT '[]',
  list        TEXT,
  lists       TEXT    NOT NULL DEFAULT '[]',
  written     TEXT    NOT NULL DEFAULT '[]',
  sent_to     TEXT    NOT NULL DEFAULT '[]',
  status      TEXT    NOT NULL DEFAULT 'pending',
  handler_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  asked_at    TEXT,
  done_at     TEXT,
  created_at  TEXT    NOT NULL,
  UNIQUE(company, ordname, version)
);
CREATE INDEX IF NOT EXISTS idx_po_pricelist_status ON po_pricelist_offers(status);
/*
 * 🔗 קישור קבוע: ספק + תיאור ← מק"ט (‎priority/pd-parts.js‎, פער 6 בפרק 15 באפיון המאוחד). נשמר כשהרכש בונה מק"ט לשורה
 * שנקלטה על 000 (או מציין מק"ט קיים), והקבלה הבאה של אותו פריט מאותו ספק נקלטת עליו (‎goods-receipt.js‎, ‎codeLines‎).
 * 🔒 ‎source‎ (#312, 10.12.26): ‎tick‎ — נמצא בקטלוג בסבב, חל אוטומטית; ‎link‎ — מהקישור לרכש (בלי התחברות), ו-‎legacy‎ — מלפני
 * השינוי: חלים רק אחרי שעובד אישר בקבלה (‎confirmed_by‎ / ‎confirmed_at‎). ‎saved_by‎ — מי שמר, כשידוע.
 */
CREATE TABLE IF NOT EXISTS part_aliases (
  company     TEXT    NOT NULL,
  supname     TEXT    NOT NULL,
  des_key     TEXT    NOT NULL,
  partname    TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL,
  source      TEXT    NOT NULL DEFAULT 'legacy',
  saved_by    TEXT,
  confirmed_by INTEGER,
  confirmed_at TEXT,
  PRIMARY KEY (company, supname, des_key)
);
/*
 * ✍️ "ממתין לאישורך" (‎priority/priority-waiting.js‎): כל מסמך בפריוריטי שממתין לאישור, ומי החותם הבא.
 * נבנה בסבב כל 10 דקות מכל המסכים שיש בהם סבב מאשרים; מסמך שלא חזר בסבב — נמחק. המסך קורא מכאן.
 * ‎signer‎ / ‎alt‎ — שם המשתמש בפריוריטי של החותם הבא ושל המחליף שלו; ‎*_user_id‎ — המשתמש במשימון (‎null‎ — לא מקושר).
 * ‎since‎ — מאז שהגיע תורו (האישור הקודם), או תאריך המסמך.
 */
CREATE TABLE IF NOT EXISTS priority_waiting (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id         INTEGER NOT NULL DEFAULT 1,
  company        TEXT    NOT NULL,
  screen         TEXT    NOT NULL,
  docno          TEXT    NOT NULL,
  status         TEXT    NOT NULL DEFAULT '',
  signer         TEXT,
  signer_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  alt            TEXT,
  alt_user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  subtype        TEXT    NOT NULL DEFAULT '',
  party          TEXT    NOT NULL DEFAULT '',
  project        TEXT    NOT NULL DEFAULT '',
  amount         REAL,
  owner          TEXT    NOT NULL DEFAULT '',
  owner_login    TEXT,
  owner_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  since          TEXT,
  first_seen     TEXT    NOT NULL,
  seen_at        TEXT    NOT NULL,
  UNIQUE(org_id, company, screen, docno)
);
CREATE INDEX IF NOT EXISTS idx_priority_waiting_signer ON priority_waiting(signer_user_id);
/*
 * 📤 "ששלחתי לאישור" — ההיסטוריה (‎priority/priority-waiting.js‎, 01.12.26): מסמך שעובד שלח ויצא מרשימת הממתינים.
 * ‎status‎: left (יצא, עוד לא נבדק) · ok (אושר) · bad (נדחה) · gone (בוטל / חזר לטיוטא / לא נמצא) · back (חזר להמתנה).
 * ‎decided_by‎ — שם המשתמש בפריוריטי שאישר / דחה (מיומן הסטטוסים); ‎sent_at‎ — כשנכנס להמתנה.
 */
CREATE TABLE IF NOT EXISTS priority_sent (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  org_id         INTEGER NOT NULL DEFAULT 1,
  company        TEXT    NOT NULL,
  screen         TEXT    NOT NULL,
  docno          TEXT    NOT NULL,
  owner_user_id  INTEGER REFERENCES users(id) ON DELETE CASCADE,
  status         TEXT    NOT NULL DEFAULT 'left',
  doc_status     TEXT    NOT NULL DEFAULT '',
  subtype        TEXT    NOT NULL DEFAULT '',
  party          TEXT    NOT NULL DEFAULT '',
  project        TEXT    NOT NULL DEFAULT '',
  amount         REAL,
  last_signer    TEXT,
  sent_at        TEXT,
  decided_at     TEXT,
  decided_by     TEXT,
  created_at     TEXT    NOT NULL,
  updated_at     TEXT    NOT NULL,
  UNIQUE(org_id, company, screen, docno)
);
CREATE INDEX IF NOT EXISTS idx_priority_sent_owner ON priority_sent(owner_user_id, status);
CREATE INDEX IF NOT EXISTS idx_priority_waiting_alt ON priority_waiting(alt_user_id);
/*
 * 🏗️ פרויקט בפריוריטי ← מחלקה במשימון (‎priority/project-depts.js‎, 03.12.26). מנהל המחלקה, וכל מנהל מעליה בעץ, רואה את מסמכי
 * הפרויקט ב"שלחתי לאישור" ובמסך התשלומים — גם כשמישהו אחר הכין אותם. ‎name‎ — שם הפרויקט, לזיהוי מסמך שאין בו קוד פרויקט.
 */
CREATE TABLE IF NOT EXISTS priority_projects (
  org_id        INTEGER NOT NULL DEFAULT 1,
  company       TEXT    NOT NULL,
  code          TEXT    NOT NULL,
  name          TEXT    NOT NULL DEFAULT '',
  department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
  updated_at    TEXT    NOT NULL,
  updated_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  PRIMARY KEY (org_id, company, code)
);
/* ספק בפנייה — ‎status‎: pending / no_email / whatsapp (נייד בלי מייל) / wa_link (קיבל העובד קישור) / sent / replied / declined / failed / skipped. ‎offer‎ — מה חולץ מהתשובה */
CREATE TABLE IF NOT EXISTS rfq_vendors (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  rfq_id         INTEGER NOT NULL REFERENCES rfq(id) ON DELETE CASCADE,
  name           TEXT    NOT NULL,
  email          TEXT    NOT NULL DEFAULT '',
  phone          TEXT    NOT NULL DEFAULT '',
  source         TEXT    NOT NULL DEFAULT '',
  source_url     TEXT    NOT NULL DEFAULT '',
  reason         TEXT    NOT NULL DEFAULT '',
  status         TEXT    NOT NULL DEFAULT 'pending',
  message_id     TEXT,
  gmail_id       TEXT,
  thread_id      TEXT,
  sent_at        TEXT,
  reply_at       TEXT,
  reply_gmail_id TEXT,
  offer          TEXT,
  error          TEXT
);
CREATE INDEX IF NOT EXISTS idx_rfq_vendors_msg ON rfq_vendors(message_id);

/*
 * 📝 טופס ריק שהגיע במייל, כשהעובד הוא הנמען הראשי (‎ai/form-fill.js‎). ‎fill‎ — מה מולא (JSON),
 * ‎out_name‎ — שם הקובץ הממולא (נשמר ב-‎uploads/forms‎ עד השליחה). ‎status‎: pending / asked / filled / sent / declined.
 */
CREATE TABLE IF NOT EXISTS mail_forms (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  gmail_id    TEXT    NOT NULL,
  box         INTEGER NOT NULL DEFAULT 0,
  filename    TEXT    NOT NULL,
  mime        TEXT    NOT NULL DEFAULT '',
  title       TEXT    NOT NULL DEFAULT '',
  from_name   TEXT    NOT NULL DEFAULT '',
  from_email  TEXT    NOT NULL DEFAULT '',
  subject     TEXT    NOT NULL DEFAULT '',
  message_id  TEXT    NOT NULL DEFAULT '',
  status      TEXT    NOT NULL DEFAULT 'pending',
  fill        TEXT,
  out_name    TEXT,
  asked_at    TEXT,
  decided_at  TEXT,
  created_at  TEXT    NOT NULL,
  UNIQUE (user_id, gmail_id, filename)
);

/*
 * 📅 תיאום פגישה עם גורם חיצוני (‎ai/meeting-coord.js‎): 3 מועדים במייל, וקביעה כשעונים.
 * ‎source‎: bot / task / mail. ‎reply_to‎ — ה-Message-ID של המייל שעליו עונים (טריגר מייל).
 * ‎status‎: review / waiting / booked / needs_user / declined / cancelled / expired.
 */
CREATE TABLE IF NOT EXISTS meet_coord (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status         TEXT    NOT NULL DEFAULT 'review',
  contact        TEXT    NOT NULL DEFAULT '{}',
  prefs          TEXT    NOT NULL DEFAULT '{}',
  slots          TEXT    NOT NULL DEFAULT '[]',
  task_id        INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  source         TEXT    NOT NULL DEFAULT 'bot',
  reply_to       TEXT    NOT NULL DEFAULT '',
  box            INTEGER NOT NULL DEFAULT 0,
  gmail_ref      TEXT    NOT NULL DEFAULT '',
  suggestion_ids TEXT    NOT NULL DEFAULT '[]',
  message_id     TEXT,
  thread_id      TEXT,
  sent_at        TEXT,
  polled_at      TEXT,
  booked_at      TEXT,
  meeting_id     INTEGER,
  created_at     TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meet_coord_msg ON meet_coord(message_id);

-- 📬 מייל שיצא ממשימון ומחכים לתשובה עליו — "קיבלת תשובה" בבוט (‎mail/reply-watch.js‎)
CREATE TABLE IF NOT EXISTS mail_reply_watch (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  box        INTEGER NOT NULL DEFAULT 0,
  thread_id  TEXT    NOT NULL,
  to_name    TEXT    NOT NULL DEFAULT '',
  to_email   TEXT    NOT NULL DEFAULT '',
  subject    TEXT    NOT NULL DEFAULT '',
  status     TEXT    NOT NULL DEFAULT 'waiting',
  sent_at    TEXT    NOT NULL,
  polled_at  TEXT,
  created_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mail_reply_watch ON mail_reply_watch(status, user_id);

/* ⏰ "תזכיר לי" (‎whatsapp/reminders.js‎). ‎status‎: active / fired / done / cancelled / place (מחכה למיקום — ‎whatsapp/places.js‎) */
CREATE TABLE IF NOT EXISTS reminders (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  text       TEXT    NOT NULL,
  due_at     TEXT    NOT NULL,
  status     TEXT    NOT NULL DEFAULT 'active',
  source     TEXT    NOT NULL DEFAULT 'bot',
  ref        TEXT,
  fired_at   TEXT,
  done_at    TEXT,
  created_at TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders(status, due_at);

/*
 * 📍 נקודות ציון — המשרד והאתרים (‎whatsapp/places.js‎). ‎kind‎: office / site. ‎aliases‎ — ‎JSON‎ של כינויים ("העבודה").
 * ‎active = 0‎ — נמחק (התזכורות שחיכו לו בוטלו).
 */
CREATE TABLE IF NOT EXISTS places (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT    NOT NULL,
  kind       TEXT    NOT NULL DEFAULT 'site',
  lat        REAL    NOT NULL,
  lng        REAL    NOT NULL,
  radius_m   INTEGER NOT NULL DEFAULT 200,
  aliases    TEXT    NOT NULL DEFAULT '[]',
  active     INTEGER NOT NULL DEFAULT 1,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT    NOT NULL,
  updated_at TEXT
);

/*
 * 📍 המיקום האחרון של עובד שבחר לשתף — שורה אחת, נדרסת בכל עדכון (אין היסטוריה). ‎place_id‎ — נקודת הציון שבה היה.
 * מיקום חד-פעמי ממי שלא משתף (מיקום 📍 בבוט) — בלי הנקודה, רק המקום.
 */
CREATE TABLE IF NOT EXISTS user_locations (
  user_id  INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  lat      REAL,
  lng      REAL,
  accuracy REAL,
  source   TEXT,
  place_id INTEGER REFERENCES places(id) ON DELETE SET NULL,
  at       TEXT    NOT NULL
);

/* 📤 מייל ששלחת עם שאלה ולא נענה (‎ai/sent-followup.js‎). ‎status‎: pending / asked / sent / ignored / answered */
CREATE TABLE IF NOT EXISTS sent_followups (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  gmail_id    TEXT    NOT NULL,
  thread_id   TEXT    NOT NULL,
  message_id  TEXT    NOT NULL DEFAULT '',
  to_email    TEXT    NOT NULL,
  to_name     TEXT    NOT NULL DEFAULT '',
  subject     TEXT    NOT NULL DEFAULT '',
  sent_at     TEXT    NOT NULL,
  asked       TEXT    NOT NULL DEFAULT '',
  nudge       TEXT    NOT NULL DEFAULT '',
  status      TEXT    NOT NULL DEFAULT 'pending',
  asked_at    TEXT,
  nudged_at   TEXT,
  created_at  TEXT    NOT NULL,
  UNIQUE (user_id, gmail_id)
);

/* 📋 תדריך לפני פגישה שכבר נשלח (‎ai/briefing.js‎) — פעם אחת לכל פגישה ולכל עובד. נמחק אחרי 3 ימים */
CREATE TABLE IF NOT EXISTS meeting_briefs (
  uid      TEXT    NOT NULL,
  start_at TEXT    NOT NULL,
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  sent_at  TEXT    NOT NULL,
  PRIMARY KEY (uid, start_at, user_id)
);

/* 🌊 קצב התזכורות לכל עובד (‎ai/mail-actions.js‎) — כמה נשלחו היום ומתי האחרונה, כדי לא להציף */
CREATE TABLE IF NOT EXISTS reminder_pace (
  user_id  INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  day      TEXT    NOT NULL,
  count    INTEGER NOT NULL DEFAULT 0,
  last_at  TEXT
);

/* סיכום, החלטות ומשימות של פגישה — פעם אחת לפגישה, לכל המשתתפים. נמחק אחרי חודש */
CREATE TABLE IF NOT EXISTS meeting_digests (
  source     TEXT    NOT NULL,
  ref        TEXT    NOT NULL,
  data       TEXT    NOT NULL,
  created_at TEXT    NOT NULL,
  PRIMARY KEY (source, ref)
);

CREATE TABLE IF NOT EXISTS reply_rules (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic       TEXT    NOT NULL,
  rule        TEXT    NOT NULL,
  example     TEXT    NOT NULL DEFAULT '',
  source      TEXT    NOT NULL DEFAULT '',
  uses        INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_reply_rules_user ON reply_rules(user_id);

CREATE TABLE IF NOT EXISTS mail_insights (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  gmail_id    TEXT    NOT NULL,
  data        TEXT    NOT NULL,
  received_at TEXT    NOT NULL,
  created_at  TEXT    NOT NULL,
  PRIMARY KEY (user_id, gmail_id)
);

/*
 * תובנות מהוואטסאפ — שורה אחת לכל דבר שכדאי לדעת, בלי גוף ההודעה.
 *   ‎group‎ — מקבוצה של הבוט. מנותחת פעם אחת לקבוצה, ונראית רק למי שהטלפון שלו
 *            ברשימת המשתתפים. ‎owner_id‎ = 0.
 *   ‎personal‎ — מהוואטסאפ האישי של עובד (רק אנשי קשר עסקיים). ‎owner_id‎ — העובד.
 * ‎chat_id‎ — הקבוצה, או המספר של השולח בשיחה פרטית. נמחק אחרי 7 ימים.
 */
CREATE TABLE IF NOT EXISTS wa_insights (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  scope        TEXT    NOT NULL CHECK (scope IN ('group','personal')),
  owner_id     INTEGER NOT NULL DEFAULT 0,
  chat_id      TEXT    NOT NULL DEFAULT '',
  message_id   TEXT    NOT NULL DEFAULT '',
  sender_name  TEXT    NOT NULL DEFAULT '',
  kind         TEXT    NOT NULL DEFAULT 'info',
  importance   INTEGER NOT NULL DEFAULT 1,
  insight      TEXT    NOT NULL DEFAULT '',
  due_date     TEXT    NOT NULL DEFAULT '',
  at           TEXT    NOT NULL,
  created_at   TEXT    NOT NULL,
  UNIQUE (scope, owner_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_wa_insights_at ON wa_insights(scope, at);

/*
 * יומן הבוט: כל מה שקיבל ומה עשה עם זה — כדי שמנהל המערכת יראה איפה הוא
 * מבין ואיפה טועה. נשמר 90 יום.
 */
CREATE TABLE IF NOT EXISTS wa_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  at          TEXT    NOT NULL,
  channel     TEXT    NOT NULL,              -- group | private | summary | test
  chat_id     TEXT    NOT NULL DEFAULT '',
  chat_name   TEXT    NOT NULL DEFAULT '',
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  who         TEXT    NOT NULL DEFAULT '',   -- שם או מספר, כפי שנראה בזמן ההודעה
  text        TEXT    NOT NULL DEFAULT '',
  action      TEXT    NOT NULL DEFAULT '',
  result      TEXT    NOT NULL DEFAULT '',
  status      TEXT    NOT NULL DEFAULT 'ok', -- ok | unclear | denied | error
  task_id     INTEGER
);
CREATE INDEX IF NOT EXISTS idx_wa_log_at ON wa_log(at);

/*
 * התראות על הזמנות רכש שהפכו לסופיות בפריוריטי (‎ai/po-notify.js‎) — שורה לכל הזמנה, כדי שלא תישלח פעמיים.
 * ‎status‎: ‎baseline‎ — הייתה סופית כבר בסריקה הראשונה (לא נשלחה); ‎sent‎; ‎error‎ — ינסה שוב;
 * ‎none‎ — אין למי לשלוח. ‎wa_pending‎ — משתמשי משימון שהוואטסאפ אליהם ממתין לשעות הפעילות.
 */
CREATE TABLE IF NOT EXISTS po_notices (
  company     TEXT    NOT NULL,
  ordname     TEXT    NOT NULL,
  version     INTEGER NOT NULL DEFAULT 1,
  status      TEXT    NOT NULL,
  recipients  TEXT    NOT NULL DEFAULT '[]',
  wa_pending  TEXT    NOT NULL DEFAULT '[]',
  attempts    INTEGER NOT NULL DEFAULT 0,
  error       TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL,
  sent_at     TEXT,
  PRIMARY KEY (company, ordname)
);

/*
 * הצעות שה-AI הכין מהמייל וממתינות להחלטה. ‎data‎ — ההצעה עצמה: כותרת,
 * תיאור, צ'קליסט, יעד, אנשים ובקשת AI אם יש.
 */
CREATE TABLE IF NOT EXISTS ai_suggestions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- task | duplicate (המייל כבר הפך למשימה אצל מישהו אחר)
  -- task_close | task_update — הודעה שעונה על משימה שפתחתי / מעדכנת אותה (‎ai/task-sync.js‎)
  -- task_thread (applied) — מייל בשרשור של משימה שנכנס אליה כהערה לבד (‎tasks/task-sync.js‎ ‎followThread‎). לא מוצג
  -- task_merge — שתי משימות במחלקה שנראות אותה עבודה (‎ai/task-dupes.js‎)
  kind          TEXT    NOT NULL DEFAULT 'task',
  -- pending | approved | rejected | auto (נוצרה בלי אישור) | undone | joined | skipped | read | replied | applied
  status        TEXT    NOT NULL DEFAULT 'pending',
  gmail_id      TEXT    NOT NULL DEFAULT '',
  header_id     TEXT,
  from_name     TEXT    NOT NULL DEFAULT '',
  from_email    TEXT    NOT NULL DEFAULT '',
  subject       TEXT    NOT NULL DEFAULT '',
  received_at   TEXT,
  data          TEXT    NOT NULL DEFAULT '{}',
  task_id       INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  created_at    TEXT    NOT NULL,
  decided_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_ai_suggestions_user ON ai_suggestions(user_id, status);
CREATE INDEX IF NOT EXISTS idx_ai_suggestions_header ON ai_suggestions(header_id);
CREATE INDEX IF NOT EXISTS idx_ai_suggestions_task ON ai_suggestions(task_id, kind);

/*
 * החלטות על זוג משימות שנראו כפולות: "לא כפולות" (לא להציע שוב לעולם), או
 * "מוזגו". ‎task_a‎ תמיד המזהה הקטן — כך לזוג יש שורה אחת, לא שתיים.
 */
CREATE TABLE IF NOT EXISTS task_pair_decisions (
  task_a      INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  task_b      INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  decision    TEXT    NOT NULL,              -- not_duplicate | merged
  decided_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  decided_at  TEXT    NOT NULL,
  PRIMARY KEY (task_a, task_b)
);

/*
 * אנשי הקשר של Google — עותק מקומי לכל משתמש, כדי שהחיפוש באשף משימת AI
 * יהיה מיידי ובעברית, בלי שאילתה ל-Google בכל הקלדה. ‎source‎:
 * ‎contacts‎ (שמורים) · ‎other‎ (התכתבתי ולא שמרתי) · ‎directory‎ (ספריית הארגון).
 * נראים רק לבעליהם, ונמחקים בניתוק החיבור.
 */
CREATE TABLE IF NOT EXISTS google_contacts (
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  resource_name  TEXT    NOT NULL,
  source         TEXT    NOT NULL,
  name           TEXT    NOT NULL DEFAULT '',
  emails         TEXT    NOT NULL DEFAULT '[]',
  phones         TEXT    NOT NULL DEFAULT '[]',
  organization   TEXT    NOT NULL DEFAULT '',
  title          TEXT    NOT NULL DEFAULT '',
  photo_url      TEXT    NOT NULL DEFAULT '',
  updated_at     TEXT    NOT NULL,
  PRIMARY KEY (user_id, resource_name)
);

CREATE TABLE IF NOT EXISTS google_contact_sync (
  user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  running      INTEGER NOT NULL DEFAULT 0,
  last_sync_at TEXT,
  counts       TEXT    NOT NULL DEFAULT '{}',
  error        TEXT    NOT NULL DEFAULT ''
);

/*
 * פגישות שנקבעו ממשימון. מקור האמת הוא היומן של Google — כאן נשמר מה שנדרש
 * כדי לקשר את האירוע למשימה, לשלוח התראה לפני, ולזהות שינוי מבחוץ.
 *
 * ‎owner_id‎ — העובד שהפגישה ביומן שלו (המארגן). ‎via_user_id‎ — דרך החיבור של
 * מי פועלים ביומן: העובד עצמו, או מזכירה שהעובד שיתף איתה את היומן.
 */
CREATE TABLE IF NOT EXISTS meetings (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id         INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  created_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
  owner_id        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  via_user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  calendar_id     TEXT    NOT NULL,
  google_event_id TEXT,
  title           TEXT    NOT NULL,
  notes           TEXT    NOT NULL DEFAULT '',
  location_type   TEXT    NOT NULL DEFAULT 'none',   -- zoom | place | link | none
  location        TEXT    NOT NULL DEFAULT '',
  start_at        TEXT    NOT NULL,
  end_at          TEXT    NOT NULL,
  attendees       TEXT    NOT NULL DEFAULT '[]',     -- [{ email, name, response }]
  zoom_user_id    TEXT,
  zoom_meeting_id TEXT,
  zoom_join_url   TEXT,
  status          TEXT    NOT NULL DEFAULT 'scheduled', -- scheduled | cancelled | done
  reminded_at     TEXT,
  etag            TEXT,
  sync_error      TEXT    NOT NULL DEFAULT '',
  synced_at       TEXT,
  created_at      TEXT    NOT NULL,
  updated_at      TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_meetings_task ON meetings(task_id);
CREATE INDEX IF NOT EXISTS idx_meetings_start ON meetings(status, start_at);

/*
 * 🎥 הפגישות מ-Timeless, שמורות במשימון — הצינור היחיד (‎meetings/timeless-store.js‎): נמשכות פעם
 * אחת (סבב כל 5 דקות + webhook כש-Timeless מסיים), וכל המסכים והבוט קוראים מכאן. ‎emails‎ — כל
 * המיילים של המארח והמשתתפים, לסינון מי רואה. ‎documents‎ / ‎transcript‎ — ‎NULL‎ עד שנמשכו.
 * ‎timeless_months‎: חודשים שכבר נמשכו במלואם (מעבר לחודש ישן במסך — פעם אחת).
 */
CREATE TABLE IF NOT EXISTS timeless_meetings (
  id           TEXT PRIMARY KEY,
  title        TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT '',
  start_at     TEXT,
  end_at       TEXT,
  duration_min INTEGER,
  participants TEXT NOT NULL DEFAULT '[]',
  emails       TEXT NOT NULL DEFAULT '[]',
  doc_refs     TEXT NOT NULL DEFAULT '[]',
  documents    TEXT,
  transcript   TEXT,
  details_at   TEXT,
  synced_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_timeless_meetings_start ON timeless_meetings(start_at);
CREATE TABLE IF NOT EXISTS timeless_months (
  month TEXT PRIMARY KEY,
  at    TEXT NOT NULL
);
/*
 * 🎥 Timeless — ‎timeless_alerts‎: פגישה שהמזכירות כבר קיבלו עליה "לא מוקלטת" (פעם אחת
 * לפגישה, לפי ‎iCalUID‎ והמועד); ‎timeless_digests‎: הסיכום המובנה (החלטות, משימות,
 * נקודות פתוחות) — נבנה פעם אחת לפגישה; ‎timeless_tasks‎: משימות שנפתחו מפגישה.
 */
CREATE TABLE IF NOT EXISTS timeless_alerts (
  event_key  TEXT PRIMARY KEY,
  at         TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS timeless_digests (
  meeting_id TEXT PRIMARY KEY,
  data       TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS timeless_tasks (
  meeting_id TEXT    NOT NULL,
  task_id    INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  item       TEXT    NOT NULL DEFAULT '',
  created_at TEXT    NOT NULL,
  PRIMARY KEY (meeting_id, task_id)
);

/* משתמשי ה-Zoom בחשבון החברה — מסונכרנים מ-Zoom, לשיוך לעובדים */
CREATE TABLE IF NOT EXISTS zoom_users (
  id         TEXT PRIMARY KEY,
  account    TEXT NOT NULL DEFAULT '1',   -- חשבון ה-Zoom: 1 (ZOOM_*) או 2 (ZOOM2_*)
  email      TEXT NOT NULL DEFAULT '',
  name       TEXT NOT NULL DEFAULT '',
  license    TEXT NOT NULL DEFAULT 'basic',
  synced_at  TEXT
);

/* כתובות שעליהן המשתמש אמר "לא, תודה" להצעה לשמור באנשי הקשר — לא שואלים שוב */
CREATE TABLE IF NOT EXISTS contact_save_dismissed (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  address     TEXT    NOT NULL,
  created_at  TEXT    NOT NULL,
  PRIMARY KEY (user_id, address)
);

/*
 * אלפון ארגוני — טלפונים, פקס ומיילים משותפים לכל העובדים. כל עובד רואה, מוסיף,
 * משנה ומוחק; נשמר מי יצר ומי שינה לאחרונה. ‎phone_digits‎ — הטלפון בספרות
 * בלבד ובקידומת ישראלית מקומית (0…), לחיפוש ולזיהוי כפילויות.
 */
CREATE TABLE IF NOT EXISTS phonebook (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT    NOT NULL,
  phone         TEXT    NOT NULL DEFAULT '',
  phone_digits  TEXT    NOT NULL DEFAULT '',
  email         TEXT    NOT NULL DEFAULT '',
  note          TEXT    NOT NULL DEFAULT '',
  created_at    TEXT    NOT NULL,
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at    TEXT    NOT NULL,
  updated_by    INTEGER REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_phonebook_digits ON phonebook(phone_digits);
CREATE INDEX IF NOT EXISTS idx_phonebook_email ON phonebook(email);

/*
 * "מה חדש" — הודעות על פיצ'רים שנוספו. כל הודעה היא גרסה אחת עם רשימת
 * פריטים, וכל פריט משויך למסך: כך הבאנר מקבץ לפי מסכים ומציע "לנסות עכשיו".
 * ‎items‎ הוא JSON: ‎[{screen, title, body, image, audience}]‎. התמונה (צילום
 * מסך להמחשה) נשמרת כ-data URL דחוס, ו-‎audience‎ קובע מי רואה את הפריט:
 * כולם, מנהלים (מנהל מחלקה ומעלה) או מנהלי מערכת. טיוטה אינה מוצגת לאיש.
 */
CREATE TABLE IF NOT EXISTS release_notes (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  title         TEXT    NOT NULL,
  summary       TEXT    NOT NULL DEFAULT '',
  items         TEXT    NOT NULL DEFAULT '[]',
  status        TEXT    NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published')),
  published_at  TEXT,
  emailed_at    TEXT,
  emailed_count INTEGER NOT NULL DEFAULT 0,
  emailed_total INTEGER NOT NULL DEFAULT 0,
  created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at    TEXT    NOT NULL,
  updated_at    TEXT    NOT NULL
);

/*
 * הצעת מייל למשימה שהיא פנייה החוצה ("לבקש הצעת מחיר מהדפוס") — לכל משימה
 * ועובד. ‎state‎: none | ready | no_contact | dismissed | sent. ‎fingerprint‎ —
 * הכותרת והתיאור שלפיהם חושבה; שינוי בהם מחשב מחדש. ראה ‎server/ai/task-outreach.js‎
 */
CREATE TABLE IF NOT EXISTS task_outreach (
  task_id     INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state       TEXT    NOT NULL,
  fingerprint TEXT    NOT NULL DEFAULT '',
  data        TEXT    NOT NULL DEFAULT '{}',
  created_at  TEXT    NOT NULL,
  updated_at  TEXT    NOT NULL,
  PRIMARY KEY (task_id, user_id)
);

/* שולחים מיוחדים לכל משתמש: ‎trust‎ — משימות נוצרות ישר, בלי אישור; ‎ignore‎ — לא מציעים מהם משימות */
CREATE TABLE IF NOT EXISTS mail_trusted_senders (
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email       TEXT    NOT NULL,
  mode        TEXT    NOT NULL DEFAULT 'trust' CHECK (mode IN ('trust','ignore')),
  created_at  TEXT    NOT NULL,
  PRIMARY KEY (user_id, email)
);

/*
 * זיכרון העבודה מהמייל (‎ai/mail-memory.js‎) — מה שהעוזר למד מכל היסטוריית
 * התיבה. אישי לחלוטין: כל שורה שייכת לבעל התיבה בלבד, ואיש אחר — גם לא מנהל
 * המערכת — אינו קורא אותה. גוף המייל והקבצים עצמם אינם נשמרים: רק מה שהוסק.
 */

/* מצב סריקת ההיסטוריה — שורה אחת לכל משתמש, וממנה ממשיכים אחרי הפעלה מחדש */
CREATE TABLE IF NOT EXISTS mail_memory_runs (
  user_id       INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  -- idle | mapping (שלב 1) | mapped (ממתין לאישור העלות) | running (שלב 3) | paused | done | error
  state         TEXT    NOT NULL DEFAULT 'idle',
  from_date     TEXT,                         -- מאיזה תאריך; ריק = מההתחלה
  with_docs     INTEGER NOT NULL DEFAULT 1,   -- לקרוא גם את המסמכים המצורפים
  internal      INTEGER NOT NULL DEFAULT 1,   -- לכלול שרשורים פנימיים בין עובדים
  excluded_labels TEXT  NOT NULL DEFAULT '[]',-- שמות תוויות Gmail שלא נסרקות
  page_token    TEXT,                         -- המשך המיפוי מהעמוד הבא
  mapped_at     TEXT,
  stats         TEXT    NOT NULL DEFAULT '{}',-- מונים והערכת עלות
  last_incremental_at TEXT,                   -- עדכון הבוקר האחרון
  error         TEXT    NOT NULL DEFAULT '',
  started_at    TEXT,
  updated_at    TEXT    NOT NULL
);

/*
 * 💰 צריכת ה-AI — שורה לכל יום × עובד × תכונה × מודל × מהירות (‎integrations/ai-usage.js‎). מצטבר, לא שורה לכל קריאה.
 * ‎user_id = 0‎ — עבודת רקע שאינה של עובד אחד (ידע ארגוני, בדיקת בריאות). ‎cost_micro‎ — הערכה במיליוניות דולר.
 * ("תוכנית — חיסכון בקרדיטי AI.md", שלב 0)
 */
CREATE TABLE IF NOT EXISTS ai_usage (
  day          TEXT    NOT NULL,              -- יום בשעון ישראל
  user_id      INTEGER NOT NULL DEFAULT 0,
  feature      TEXT    NOT NULL,
  model        TEXT    NOT NULL,
  fast         INTEGER NOT NULL DEFAULT 0,
  calls        INTEGER NOT NULL DEFAULT 0,
  input        INTEGER NOT NULL DEFAULT 0,
  cache_write  INTEGER NOT NULL DEFAULT 0,
  cache_read   INTEGER NOT NULL DEFAULT 0,
  output       INTEGER NOT NULL DEFAULT 0,
  searches     INTEGER NOT NULL DEFAULT 0,
  cost_micro   INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, user_id, feature, model, fast)
);

/*
 * 👁 אישורי קריאה של הצעות יזומות על מיילים (‎whatsapp/wa-reads.js‎): נשלחה / נמסרה / נקראה. נמחק אחרי 30 יום.
 * ‎counted‎ — כבר נספרה ברצף של "לא נקראו" (לא נספרת שוב).
 */
CREATE TABLE IF NOT EXISTS wa_reads (
  id_message   TEXT    PRIMARY KEY,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind         TEXT    NOT NULL DEFAULT 'mail_alert',
  sent_at      TEXT    NOT NULL,
  status       TEXT    NOT NULL DEFAULT 'sent',   -- sent | delivered | read
  delivered_at TEXT,
  read_at      TEXT,
  counted      INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_wa_reads_user ON wa_reads(user_id, sent_at);

/* 👁 מי שהטלפון שלו מדווח "נקרא" (אישורי קריאה דלוקים) — רק אצלו מסיקים משהו מהודעה שלא נקראה */
CREATE TABLE IF NOT EXISTS wa_read_reporters (
  user_id      INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  last_read_at TEXT    NOT NULL
);

/* תור השרשורים: מה שמופה בשלב 1, ומה שנקרא בשלב 3 */
CREATE TABLE IF NOT EXISTS mail_memory_threads (
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id     TEXT    NOT NULL,
  last_at       TEXT    NOT NULL,
  subject       TEXT    NOT NULL DEFAULT '',
  messages      INTEGER NOT NULL DEFAULT 0,
  has_files     INTEGER NOT NULL DEFAULT 0,
  -- pending | done | skipped (לא נבחר / דיוור / אישי) | error
  status        TEXT    NOT NULL DEFAULT 'pending',
  reason        TEXT    NOT NULL DEFAULT '',
  -- 1 = הגיע בעדכון הבוקר: נקרא מיד, לא מחכה לחלון הלילה
  fresh         INTEGER NOT NULL DEFAULT 0,
  processed_at  TEXT,
  PRIMARY KEY (user_id, thread_id)
);
CREATE INDEX IF NOT EXISTS idx_mm_threads_queue ON mail_memory_threads(user_id, status, fresh, last_at);

/* כרטיס איש קשר — מי הוא ומה הוא עושה בשבילי */
CREATE TABLE IF NOT EXISTS mail_people (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email         TEXT    NOT NULL,
  name          TEXT    NOT NULL DEFAULT '',
  company       TEXT    NOT NULL DEFAULT '',
  role          TEXT    NOT NULL DEFAULT '',   -- "טכנאי מזגנים", "מודד מוסמך"
  phone         TEXT    NOT NULL DEFAULT '',
  -- בכמה שרשורים שונים הופיע אותו טלפון בחתימה שלו. מ-2 ומעלה — מאומת
  phone_hits    INTEGER NOT NULL DEFAULT 0,
  internal      INTEGER NOT NULL DEFAULT 0,    -- עובד בארגון
  mails_in      INTEGER NOT NULL DEFAULT 0,
  mails_out     INTEGER NOT NULL DEFAULT 0,
  threads       INTEGER NOT NULL DEFAULT 0,
  first_at      TEXT,
  last_at       TEXT,
  reply_hours   REAL,                          -- זמן תגובה חציוני שלו, בשעות
  -- המשתמש תיקן ידנית: ה-AI לא דורס את התפקיד והחברה
  edited        INTEGER NOT NULL DEFAULT 0,
  updated_at    TEXT    NOT NULL,
  UNIQUE (user_id, email)
);
CREATE INDEX IF NOT EXISTS idx_mail_people_user ON mail_people(user_id, last_at);

/* רשומת זיכרון — אירוע עבודה אחד, משרשור אחד */
CREATE TABLE IF NOT EXISTS mail_memory (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id     TEXT    NOT NULL,
  gmail_id      TEXT    NOT NULL DEFAULT '',   -- המייל האחרון בשרשור, לקישור
  contact_email TEXT    NOT NULL DEFAULT '',
  domain        TEXT    NOT NULL DEFAULT '',   -- התחום: "תיקון מזגן"
  keywords      TEXT    NOT NULL DEFAULT '',   -- מופרדות ברווח, לחיפוש
  summary       TEXT    NOT NULL,
  -- closed | open | stuck | cancelled | info
  outcome       TEXT    NOT NULL DEFAULT 'info',
  amount        TEXT    NOT NULL DEFAULT '',
  happened_at   TEXT,
  created_at    TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mail_memory_user ON mail_memory(user_id, happened_at);
CREATE INDEX IF NOT EXISTS idx_mail_memory_thread ON mail_memory(user_id, thread_id);

/* כרטיס מסמך — קובץ מצורף שנקרא. הקובץ נשאר ב-Gmail; כאן רק מה שחולץ ממנו */
CREATE TABLE IF NOT EXISTS mail_documents (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  hash          TEXT    NOT NULL,              -- SHA-256 של הקובץ: אותו קובץ נקרא פעם אחת
  thread_id     TEXT    NOT NULL,
  gmail_id      TEXT    NOT NULL,
  filename      TEXT    NOT NULL DEFAULT '',
  mime          TEXT    NOT NULL DEFAULT '',
  -- quote | invoice | contract | plan | permit | report | form | other
  kind          TEXT    NOT NULL DEFAULT 'other',
  from_email    TEXT    NOT NULL DEFAULT '',
  title         TEXT    NOT NULL DEFAULT '',   -- שורת תקציר
  fields        TEXT    NOT NULL DEFAULT '{}', -- סכום, מספר, צדדים, תוקף, גוש/חלקה, פרויקט
  valid_until   TEXT,                          -- YYYY-MM-DD — להתראה לפני שפג
  expiry_noticed INTEGER NOT NULL DEFAULT 0,   -- כבר הוצעה משימת חידוש
  doc_date      TEXT,
  created_at    TEXT    NOT NULL,
  UNIQUE (user_id, hash)
);
CREATE INDEX IF NOT EXISTS idx_mail_documents_user ON mail_documents(user_id, doc_date);
CREATE INDEX IF NOT EXISTS idx_mail_documents_valid ON mail_documents(valid_until, expiry_noticed);

/*
 * קבצים מצורפים גדולים שלא פוענחו בסריקה (‎mail-memory.js‎, מעל ‎mail_memory_doc_mb‎):
 * רק הכרטיס — שם, סוג, גודל, מאיזה מייל. הסוכן רואה אותם בחיפוש, ומבקש פענוח
 * כשהם נחוצים לשאלה (‎mail-doc-queue.js‎). הקובץ עצמו נשאר ב-Gmail.
 */
CREATE TABLE IF NOT EXISTS mail_attachments (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  box           TEXT    NOT NULL DEFAULT '',   -- התיבה (‎whoOf‎) שממנה מושכים
  thread_id     TEXT    NOT NULL,
  gmail_id      TEXT    NOT NULL,              -- ההודעה שהקובץ מצורף אליה
  filename      TEXT    NOT NULL,
  mime          TEXT    NOT NULL DEFAULT '',
  kind          TEXT    NOT NULL DEFAULT '',   -- pdf | image | docx | sheet
  size          INTEGER NOT NULL DEFAULT 0,
  from_email    TEXT    NOT NULL DEFAULT '',
  subject       TEXT    NOT NULL DEFAULT '',
  sent_at       TEXT,
  -- pending (לא פוענח) | queued (ממתין בתור) | reading | done | failed
  status        TEXT    NOT NULL DEFAULT 'pending',
  reason        TEXT    NOT NULL DEFAULT '',
  doc_hash      TEXT,                          -- ‎mail_documents.hash‎ אחרי הפענוח
  requested_at  TEXT,
  done_at       TEXT,
  created_at    TEXT    NOT NULL,
  UNIQUE (user_id, gmail_id, filename, size)
);
CREATE INDEX IF NOT EXISTS idx_mail_attachments_user ON mail_attachments(user_id, sent_at);
CREATE INDEX IF NOT EXISTS idx_mail_attachments_queue ON mail_attachments(status, requested_at);

/* מי מחכה לפענוח קובץ גדול — והשאלה שלו, שתורץ שוב עם המסמך כשהוא מוכן */
CREATE TABLE IF NOT EXISTS mail_doc_waiters (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  attachment_id INTEGER NOT NULL REFERENCES mail_attachments(id) ON DELETE CASCADE,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel       TEXT    NOT NULL DEFAULT 'web',   -- web | whatsapp — לשם נשלחת התשובה
  question      TEXT    NOT NULL,
  history       TEXT    NOT NULL DEFAULT '[]',
  context       TEXT    NOT NULL DEFAULT '',
  status        TEXT    NOT NULL DEFAULT 'waiting', -- waiting | answered | failed
  created_at    TEXT    NOT NULL,
  done_at       TEXT
);
CREATE INDEX IF NOT EXISTS idx_mail_doc_waiters ON mail_doc_waiters(attachment_id, status);

/* יומן "✨ שאל" והסוכנים — איזה סוכן, אילו כלים, כמה זמן. למסך הניהול */
CREATE TABLE IF NOT EXISTS agent_log (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  channel     TEXT    NOT NULL DEFAULT 'web',   -- web | whatsapp
  agent       TEXT    NOT NULL DEFAULT '',
  question    TEXT    NOT NULL DEFAULT '',
  mail        INTEGER NOT NULL DEFAULT 0,
  sources     TEXT    NOT NULL DEFAULT '[]',
  tools       TEXT    NOT NULL DEFAULT '[]',
  ms          INTEGER NOT NULL DEFAULT 0,
  ok          INTEGER NOT NULL DEFAULT 1,
  error       TEXT    NOT NULL DEFAULT '',
  created_at  TEXT    NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agent_log_created ON agent_log(created_at);

/*
 * 💡 איך לסגור — למשימות שלא נולדו ממייל (ידנית, בוט, הקלטה, וואטסאפ).
 * משימה ממייל שומרת את ההצעה בהצעה שלה (‎ai_suggestions.data.closure‎).
 * ‎user_id‎ — מי שההצעה בשבילו (האחראי, או מי שפתח); רק הוא רואה אותה.
 */
CREATE TABLE IF NOT EXISTS task_closures (
  task_id     INTEGER PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data        TEXT    NOT NULL,
  dismissed   INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT    NOT NULL
);

/*
 * 🤖 אינסטינקט — העוזר הכללי (‎server/whatsapp/instinct.js‎). כל בקשה שיצאה אליו, ולמי התשובה שייכת.
 * ‎kind‎: request — בקשה של עובד · answer — תשובה של עובד לשאלה שלו · question — שאלה יזומה שלו שהועברה לעובד.
 * ‎out_id‎ — מזהה ההודעה שלנו אצל וואטסאפ: אינסטינקט עונה בציטוט שלה, וכך יודעים של מי התשובה.
 * ‎in_id‎ — מזהה ההודעה שלו (בשאלה), כדי שתשובת העובד תצא בציטוט שלה.
 */
CREATE TABLE IF NOT EXISTS instinct_requests (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          TEXT    NOT NULL DEFAULT 'request',   -- request | answer | question
  status        TEXT    NOT NULL DEFAULT 'queued',    -- queued | sent | answered | timeout | blocked | error | open | expired
  text          TEXT    NOT NULL DEFAULT '',
  reply         TEXT    NOT NULL DEFAULT '',
  out_id        TEXT    NOT NULL DEFAULT '',
  in_id         TEXT    NOT NULL DEFAULT '',
  user_msg_id   TEXT    NOT NULL DEFAULT '',
  user_chat_id  TEXT    NOT NULL DEFAULT '',
  created_at    TEXT    NOT NULL,
  sent_at       TEXT,
  answered_at   TEXT
);
CREATE INDEX IF NOT EXISTS idx_instinct_out ON instinct_requests(out_id);
CREATE INDEX IF NOT EXISTS idx_instinct_user ON instinct_requests(user_id, kind, status);
`);

// ---------------------------------------------------------------------------
// עזרי גישה
// ---------------------------------------------------------------------------

const nowIso = () => new Date().toISOString();

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const derived = crypto.scryptSync(String(password), salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt] = stored.split(':');
  const candidate = hashPassword(password, salt);
  const a = Buffer.from(candidate);
  const b = Buffer.from(stored);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const all = (sql, ...params) => db.prepare(sql).all(...params);
const get = (sql, ...params) => db.prepare(sql).get(...params);
const run = (sql, ...params) => db.prepare(sql).run(...params);

function getSetting(key, fallback = null) {
  const row = get('SELECT value FROM settings WHERE key = ?', key);
  if (!row) return fallback;
  try {
    return JSON.parse(row.value);
  } catch {
    return row.value;
  }
}

function setSetting(key, value) {
  run(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    key,
    JSON.stringify(value)
  );
}

/**
 * העדפות אישיות. ספקים אינם משתמשים ואין להם שורה בטבלה, ולכן הם מקבלים
 * אובייקט ריק ונשארים עם ההעדפות שנשמרות במכשיר — אין להם מסכים שמצדיקים
 * יותר מזה.
 */
function userPrefs(userId) {
  const out = {};
  if (!userId) return out;
  for (const row of all('SELECT key, value FROM user_prefs WHERE user_id = ?', userId)) {
    try { out[row.key] = JSON.parse(row.value); } catch { out[row.key] = row.value; }
  }
  return out;
}

function setUserPref(userId, key, value) {
  if (!userId) return;
  // ‎null‎ מוחק את ההעדפה — כך "איפוס לברירת מחדל" אינו משאיר שורה מטעה
  if (value === null || value === undefined) {
    run('DELETE FROM user_prefs WHERE user_id = ? AND key = ?', userId, key);
    return;
  }
  run(
    `INSERT INTO user_prefs (user_id, key, value, updated_at) VALUES (?,?,?,?)
     ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    userId, key, JSON.stringify(value), nowIso()
  );
}

function allSettings() {
  const out = {};
  for (const row of all('SELECT key, value FROM settings')) {
    try {
      out[row.key] = JSON.parse(row.value);
    } catch {
      out[row.key] = row.value;
    }
  }
  return out;
}

/**
 * הגדרות המערכת בלבד, למסך ההגדרות. מפתחות בצורת ‎<סוג>:<משתמש>‎ (‎wa_questions:7‎, ‎goods_receipt:7‎ …)
 * הם מצב אישי של עובד — טיוטות מייל, קבלות סחורה, דרישות רכש — ולא נחשפים למנהלי האוטומציות.
 */
function systemSettings() {
  return Object.fromEntries(Object.entries(allSettings()).filter(([k]) => !k.includes(':')));
}

function audit(taskId, actor, action, details = '') {
  run(
    'INSERT INTO audit_log (task_id, actor_type, actor_id, actor_name, action, details, created_at) VALUES (?,?,?,?,?,?,?)',
    taskId ?? null,
    actor?.type ?? 'system',
    actor?.id ?? null,
    actor?.name ?? 'המערכת',
    action,
    details,
    nowIso()
  );
}

/**
 * מאזינים ליצירת התראה. קיים בשביל דחיפת ההתראות (server/push.js): כל התראה
 * במערכת נוצרת דרך ‎notify‎, וזו הנקודה היחידה שמכסה את כולן — אחרת כל
 * נקודת קצה שמתווספת הייתה צריכה לזכור לדחוף בנפרד, ולשכוח.
 *
 * כאן ולא ב-push.js בגלל כיוון התלות: ‎push‎ נזקק ל-‎db‎, ואם ‎db‎ היה
 * נזקק ל-‎push‎ הייתה נוצרת תלות מעגלית.
 */
const notifyListeners = [];
const onNotify = (fn) => { if (typeof fn === 'function') notifyListeners.push(fn); };

/**
 * ‎push‎ הוא מידע נוסף שנוסע רק בהתראת הדחיפה ואינו נשמר במסד — למשל האם
 * אפשר להשיב מההתראה, ואם כן אם התשובה פנימית. שמירתו בטבלת ההתראות הייתה
 * מוסיפה עמודות שאין להן שום שימוש אחר.
 */
/**
 * האם המשתמש הזה מקבל התראות בזכות היותו *פותח* של משימה או פרויקט.
 *
 * מנהל מערכת ואדמין-על פותחים משימות ופרויקטים בשביל כל החברה — הם מקימים
 * את המערכת ולא עושים את העבודה. אם פתיחה נחשבת להם כהחזקה, תיבת ההתראות
 * שלהם מתמלאת בכל מה שקורה בארגון, ובתוכה נעלם מה שכן מיועד להם.
 *
 * הנהלה, מנהל מחלקה ועובד פנימי כן נחשבים: כשהם פותחים משימה זו העבודה שלהם.
 */
function countsAsOpener(userId) {
  if (!userId) return false;
  const role = get('SELECT role FROM users WHERE id = ?', userId)?.role;
  return !!role && !['superadmin', 'admin'].includes(role);
}

function notify({ targetType, targetId, kind, title, body = '', taskId = null, push = null }) {
  /*
   * 🔒 משימה מסווגת (‎ai/classification.js‎): נמען שהסיווג לא מתיר לו לראות אותה
   * מקבל התראה כללית, בלי כותרת ובלי תוכן — גם בדחיפה לטלפון ובמייל.
   */
  if (taskId) {
    const task = get('SELECT * FROM tasks WHERE id = ?', taskId);
    if (task && (Number(task.sens) > 0 || task.project_id)) {
      // הסיווג מגיע דרך שקע (‎ports.js‎) — הוא תלוי במסד, והמסד לא מייבא אותו. לא חובר — נוהגים כבמסווגת
      const Cls = Ports.has('classification') ? Ports.get('classification') : null;
      if (!Cls || (Cls.taskClass(task) && !Cls.mayReadTask({ type: targetType, id: targetId }, task))) {
        title = '🔒 עדכון במשימה מסווגת';
        body = '';
        push = null;
      }
    }
  }
  const res = run(
    'INSERT INTO notifications (target_type, target_id, kind, title, body, task_id, is_read, created_at) VALUES (?,?,?,?,?,?,0,?)',
    targetType,
    targetId,
    kind,
    title,
    body,
    taskId,
    nowIso()
  );
  /*
   * המזהה נמסר למאזינים כדי שההתראה שנדחפת למכשיר תישא את אותו ‎tag‎ שנושאת
   * ההתראה שהלקוח מציג בעצמו. תגיות שונות פירושן שתי התראות נפרדות על אותו
   * דבר, ואותה תגית פירושה שהשנייה מחליפה את הראשונה.
   */
  const id = Number(res.lastInsertRowid);
  // כשל אצל מאזין אינו מבטל את ההתראה עצמה — היא כבר נשמרה
  for (const fn of notifyListeners) {
    try { fn({ id, targetType, targetId, kind, title, body, taskId, push }); } catch { /* בשקט */ }
  }
}

// ---------------------------------------------------------------------------
// ברירות מחדל ונתוני התחלה
// ---------------------------------------------------------------------------

// כל הפרמטרים המספריים הם הגדרות קונפיגורביליות, לא ערכים קבועים בקוד
const DEFAULT_SETTINGS = {
  vendor_reminder_days_before: 3,          // X — תזכורת ראשונה לספק
  manager_alert_hours_before: 24,          // Y — התראה מקדימה למנהל
  escalation_hours_urgent: 24,             // הקפצה למשימת 'דחוף' שלא זזה
  archive_done_after_days: 3,              // כמה ימים משימה שהושלמה נשארת בתצוגה השוטפת
  scheduler_interval_minutes: 5,           // תדירות הרצת מנוע הכללים
  max_upload_mb: 25,
  // ‎wav‎ הוא הקלטת קול — הודעה קולית בתגובה או תיעוד שיחה מצורף למשימה
  // ‎eml‎ ו-‎msg‎ הם קובצי מייל שמורים — ‎eml‎ תקן פתוח, ‎msg‎ של Outlook
  allowed_extensions: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'png', 'jpg', 'jpeg', 'gif', 'svg', 'zip', 'ai', 'psd', 'mp4', 'wav', 'eml', 'msg', 'txt', 'csv', 'ogg', 'opus', 'm4a', 'mp3', 'aac', 'amr', 'webm'],
  recurring_default_policy: 'skip_if_open', // לא נוצר מופע כפול עד לסגירת הקודם
  org_name: 'MESIMON',
  // כתובת המערכת כפי שמשתמשים מגיעים אליה — קישורי ההזמנות נבנים ממנה
  public_url: '',
  org_logo_note: '',
  /*
   * אסימון לינק ההרשמה. ריק = ההרשמה סגורה, וזו ברירת המחדל: מערכת שנפתחת
   * עם לינק הרשמה פעיל היא מערכת שכל מי שינחש את הכתובת ייכנס אליה.
   */
  signup_token: '',
  /*
   * צ'קליסט מלא סוגר את המשימה. דלוק כברירת מחדל — זו ההתנהגות המבוקשת,
   * וההגדרה קיימת בשביל צוות שמשתמש בצ'קליסט כרשימת מעקב במשימה ארוכה
   * שאינה נגמרת כשהרשימה נגמרת.
   */
  auto_done_on_checklist: true,

  /*
   * משימות AI — מדיניות המעקב. אלה ברירות המחדל; כל משימה יכולה לשנות
   * אותן לעצמה בזמן הפתיחה.
   */
  ai_model: 'claude-opus-5-5',
  ai_bot_model: '',                        // הבוט וההקלטה — ריק = המודל הראשי
  ai_fast_mode: false,                     // מצב מהיר לשיחה חיה (בוט, הקלטה) — כבוי מ-17.11.26: פי 2 במחיר
  ai_scan_skip_bulk: true,                 // 📭 ניוזלטרים ומענים אוטומטיים — בלי AI (‎mail/mail-bulk.js‎)
  ai_light_model: 'claude-haiku-5-5',      // 🪶 מיון וסיווג ברקע (‎light: true‎ ב-‎claude.js‎) — ריק = המודל הראשי
  ai_scan_model: 'claude-haiku-5-5',       // מיון המיילים בסריקה (משימה / תשובה / כלום) — זול; התשובה עצמה במודל הראשי
  ai_email_attempts: 2,                    // כמה מיילים שלא נענו לפני מעבר לוואטסאפ
  ai_days_between_emails: 2,
  ai_whatsapp_enabled: true,
  ai_whatsapp_attempts: 3,                 // כמה הודעות וואטסאפ שלא נענו לפני שעוצרים ומדווחים
  ai_days_between_whatsapp: 1,
  ai_send_window: '08:30-18:00',           // שעות שליחה, שעון ישראל
  ai_work_days_only: true,                 // בלי שישי ושבת
  ai_auto_thanks: true,                    // הודעת תודה קצרה כשהבקשה התקבלה
  ai_poll_minutes: 2,                      // תדירות בדיקת תשובות ושליחת תזכורות
  ai_approve_reminders: false,             // ברירת מחדל: תזכורות יוצאות לבד. כל משתמש וכל משימה יכולים לדרוש אישור
  ai_internal_attempts: 3,                 // משימת AI לעובד: תזכורות בתוך המערכת לפני עצירה

  /*
   * סריקת מיילים → משימות. נסרקים רק מיילים שלא נקראו, ורק אצל מי שחיבר
   * את תיבת ה-Gmail שלו.
   */
  /* קביעת פגישות */
  meeting_hours: '08:30-18:00',            // שעות לפגישות — הצעת מועדים ושורת הזמינות, שעון ישראל
  meeting_default_minutes: 30,             // משך ברירת מחדל
  meeting_buffer_minutes: 10,              // מרווח מפגישה צמודה בהצעת מועדים
  meeting_reminder_minutes: 15,            // כמה דקות לפני — התראה ובוט הוואטסאפ, עם קישור הפגישה
  meeting_summary_auto: true,              // 📝 הסיכום של Timeless — במייל ובבוט למשתתפים מהארגון, ולידע הארגוני (מבחוץ — באישור מי שקבע)
  meeting_followup_minutes: 15,            // כמה דקות אחרי סוף פגישה מוקלטת — הבוט שואל את המשתתפים מה לשלוח
  meeting_audio_min_kb: 1024,              // הודעה קולית גדולה מזה (כ-8 דקות) לבוט = הקלטת פגישה, והבוט שואל לאיזו פגישה לשייך
  meeting_audio_timeless_min: 20,          // הקלטת פגישה ארוכה מזה (דקות) — מועלית ל-Timeless, והתמליל והסיכום רק משם
  rfq_daily_max: 20,                       // פנייה לספקים: כמה מיילים לכל היותר לעובד ביום (לא להיחשב דואר זבל)
  bot_pilot: false,                        // 🧪 true — היכולות החדשות בבוט (סבב Instinct) רק למנהלי המערכת. נפתח לכולם 10.11.26; "החזר את היכולות החדשות לפיילוט" — סוגר שוב
  remind_hours: '08:30-17:00',             // 🌊 שעות התזכורות מהמייל (מחוץ להן — לא מזכירים, גם לא בשעות הבוט)
  briefing_minutes: 20,                    // 📋 כמה דקות לפני פגישה — התדריך בבוט
  meeting_ai_alternatives: true,           // הצעות AI להזזת פגישות חופפות
  meeting_record_default: false,           // "הקלטה אוטומטית לענן" מסומן מראש בפגישת Zoom חדשה
  meeting_office_address: '',              // "🏢 במשרד" בקביעת פגישה — הכתובת שנכנסת למיקום ביומן ובהזמנה
  timeless_unrecorded_alert: true,         // פגישה מקוונת שהתחילה ולא מוקלטת ב-Timeless — הודעה למזכירות
  timeless_unrecorded_delay: 2,            // כמה דקות אחרי תחילת הפגישה בודקים (ש-Timeless יספיק להצטרף)

  priority_fast_mode: true,                // ⚡ קבלת סחורה ודרישת רכש מהירות — כל עובד בוחר בפעם הראשונה (‎priority/fast-mode.js‎)
  ai_mail_scan_enabled: true,
  ai_scan_time: '07:00',                   // ריצת הבוקר, שעון ישראל
  ai_scan_daily_limit: 100,                // תקרת מיילים לסריקה ביום, לכל משתמש
  ai_dose_enabled: true,                   // 📉 מינון המייל לפי שימוש (‎mail/mail-dose.js‎)
  ai_insights_warm_days: 7,                // 📬 תובנות מחושבות מראש רק למי שהסתכל בהן בימים האחרונים (0 = לאף אחד)
  ai_dose_week_days: 5,                    // 📉 כמה ימי עבודה בלי שימוש מורידים מדרגה

  /*
   * זיכרון העבודה — סריקת כל היסטוריית המייל (‎ai/mail-memory.js‎).
   * ‎mail_memory_users‎: למי מותר להפעיל. ריק = מנהלי מערכת בלבד,
   * ‎*‎ = כל העובדים, או רשימת כתובות מופרדות בפסיק.
   */
  mail_memory_enabled: true,
  wa_calls_enabled: false,                 // 📞 הבוט עונה לשיחות וואטסאפ (Green API Calls, ניסיון) — כבוי עד שמפעילים
  voice_call_priority_companies: 'test11', // 📞 בשיחה קולית — פריוריטי רק בחברת ההדגמה (17.12.26)
  voice_call_review: true,                // 🎓 שיחה קולית: לומד מאי-הבנות — לקחים אישיים מיד, כלליים ב-PR (17.12.26)
  bot_fix_repo: 'ymvale-svg/mesimon', // 🛠 תיקונים לבוט: "כן" בבוט ← מיזוג מיד (צריך GITHUB_TOKEN בשרת)
  voice_review_repo: 'ymvale-svg/mesimon', // 🎓 המאגר ל-PR של הלקחים (צריך GITHUB_TOKEN בשרת)
  voice_call_realtime: true,              // 🎙️ שיחה קולית בזמן אמת (OpenAI Realtime, 17.12.26) — כבוי: השיחה הרגילה
  voice_call_users: '',                    // 📞 שיחה קולית עם הבוט (ניסיון, 17.12.26) — ריק = מנהל המערכת הראשי בלבד
  mail_memory_auto: true,                  // כל עובד מחובר נסרק אוטומטית, בלי הפעלה ואישור עלות; השליטה — במסך הניהול
  mail_memory_users: '*',                  // פתוח לכל העובדים; כל אחד מפעיל ומאשר עלות לעצמו
  mail_memory_model: 'claude-haiku-5-5',   // מודל זול: הקריאה רבה, ואין צורך בשיקול דעת עמוק
  mail_memory_hours: '22:00-06:00',        // חלון קריאת ההיסטוריה, שעון ישראל. ריק = כל שעה. מיילים חדשים נקראים תמיד
  mail_memory_nightly_threads: 300,        // כמה שרשורים לכל משתמש ביממה — גם בלילה
  mail_memory_night: false,                // 🌙 מצב לילה: יותר במקביל וסבבים ברצף (עדיין עם התקרה היומית)
  mail_memory_night_hours: '22:00-06:00',  // שעות מצב הלילה, שעון ישראל
  mail_memory_doc_mb: 2,                   // 📎 קובץ מצורף גדול מזה לא מפוענח בסריקה — רק נרשם, ומפוענח לפי בקשה
  mail_memory_night_mem_mb: 1400,          // 🌙 בלילה: שרשור נוסף במקביל רק כשזיכרון השרת מתחת לזה (MB)
  mail_doc_expiry_days: 30,                // כמה ימים לפני תום תוקף של מסמך מציעים לחדש
  mail_ask_daily_limit: 60,                // "שאל את המיילים": שאלות ביום לכל משתמש
  mail_ask_memory_first: true,             // ⚡ כשהזיכרון כבר נבנה ומצא — עונים ממנו, בלי חיפוש חי ב-Gmail (לא נמצא — חיפוש חי)
  mail_ask_plan_model: 'claude-haiku-5-5', // תכנון החיפוש ב-Gmail — מודל מהיר וזול
  task_closure_enabled: true,              // 💡 הצעה איך לסגור משימה מהמייל
  agents_daily_limit: 40,                  // ✨ שאל: שאלות לסוכנים ביום, לכל משתמש
  agents_config: {},                       // לכל סוכן: ‎{enabled, departments}‎ — מסך הניהול
  org_knowledge_enabled: true,             // 📚 ידע ארגוני מזיכרון העבודה של כל העובדים
  org_merge_days: 1,                       // כל כמה ימים מאחדים לקחים לערכים
  org_refresh_hours: 2,                    // כל כמה שעות מזקקים לקחים ממה שנוסף לזיכרון
  task_closure_agents: true,               // 💡 איך לסגור: גם סוכן המחלקה המתאים ממליץ (מס, שכר, נדל"ן…)
  task_closure_all: true,                  // 💡 איך לסגור גם למשימות שלא נולדו ממייל (ידנית, בוט, הקלטה)
  mail_reply_suggest: true,                // 📧 הצעת תשובה מוכנה למייל שמחכה לתשובה, ב"ממתין לאישורך"
  org_knowledge_blocklist: '',             // שמות לקוחות שתמיד יוסרו מהידע הארגוני, מופרדים בפסיק

  /*
   * בוט הוואטסאפ: הודעות קבוצה נאספות עד שיש הפסקה בשיחה, ונותחות יחד —
   * קריאה אחת ל-AI לרצף הודעות ולא לכל הודעה.
   */
  wa_bot_enabled: true,
  wa_quiet_minutes: 3,                     // כמה דקות שקט בקבוצה לפני ניתוח
  wa_actions: {},                          // מה הבוט עושה בפרטי: { key: { enabled, audience, examples } }
  wa_summary_time: '08:15',                // סיכום הבוקר בפרטי, שעון ישראל — ההודעה היזומה הראשונה של היום
  wa_hours: '',                            // שעות שבהן הבוט שולח הודעות ("07:00-22:00"). ריק = תמיד
  digest_morning: '08:15',                 // ☀️ סיכום הבוקר — ההודעה היזומה הראשונה (‎agents/day-digest.js‎)
  digest_evening: '17:00',                 // 🌙 סיכום סוף היום — האחרונה
  bot_tip_time: '09:00',                   // 💡 הטיפ היומי — משעה (‎whatsapp/bot-tips.js‎)
  bot_tip_until: '10:00',                  // 💡 … עד שעה
  mail_digest_time: '13:00',               // 📬 "N מיילים מחכים לך" — פעם ביום, משעה
  wa_proactive_hours: '08:15-17:00',        // 🕗 הודעות יזומות (הצעות, תזכורות, מיילים) — רק בשעות אלה, בימי העבודה של העובד. 17:00 — סיכום סוף היום, האחרון
  wa_shabbat: true                         // בשישי מהערב ובשבת הבוט אינו שולח, ועונה במוצאי שבת
};

/*
 * שלושה סטטוסים בבורד הפנימי, ולא יותר.
 *
 * 'חדש' הוא יום הפתיחה בלבד, ומהיום השני המשימה עוברת אוטומטית ל'בטיפול'
 * (הכלל ‎new_ages_to_in_progress‎ ב-BUILT_IN_RULES). כלומר הסטטוס אינו
 * שאלה שהמשתמש נדרש לענות עליה אלא עובדה על גיל המשימה, ומה שנשאר להחליט
 * הוא רק מתי היא הושלמה.
 *
 * 'ממתין לתשובה' הוסר. הוא נראה מדויק — משימה שהכדור בה אצל מישהו אחר —
 * אבל בפועל הוא הפך לחניה: משימות נכנסו אליו ולא יצאו, ואי אפשר היה לדעת
 * אם מחכים לתשובה שלושה ימים או שלושה שבועות. המידע הזה קיים כיום בשדות
 * שנועדו לו — תת-משימה עם אחראי, סטטוס מקוצר, ותאריך יעד.
 */
const INTERNAL_COLUMNS = [
  { key: 'new', label: 'חדש', position: 0, is_final: 0, color: '#64748b' },
  { key: 'in_progress', label: 'בטיפול', position: 1, is_final: 0, color: '#2563eb' },
  { key: 'done', label: 'הושלם', position: 2, is_final: 1, color: '#16a34a' }
];

/* הסטטוס שאליו עוברות משימות מסטטוס שהוסר, וגם מטרת ההזדקנות של 'חדש' */
const RETIRED_INTERNAL_STATUSES = { waiting_reply: 'in_progress' };

// מצבי המשימה בזרימת העבודה מול ספק
const VENDOR_COLUMNS = [
  { key: 'awaiting_upload', label: 'ממתין להעלאת תוצרים', position: 0, is_final: 0, color: '#64748b' },
  { key: 'uploaded', label: 'הועלה — ממתין לבדיקה', position: 1, is_final: 0, color: '#0891b2' },
  { key: 'pending_team_review', label: 'ממתין לבדיקת הצוות', position: 2, is_final: 0, color: '#7c3aed' },
  { key: 'in_team_review', label: 'בבדיקת הצוות', position: 3, is_final: 0, color: '#d97706' },
  { key: 'needs_fix', label: 'נדרש תיקון', position: 4, is_final: 0, color: '#dc2626' },
  { key: 'approved', label: 'הושלם ואושר', position: 5, is_final: 1, color: '#16a34a' }
];

const BUILT_IN_RULES = [
  {
    name: 'תזכורת ראשונה לספק לפני תאריך היעד',
    trigger_key: 'vendor_due_soon',
    action_key: 'notify_vendor',
    params: { days_before_setting: 'vendor_reminder_days_before' }
  },
  {
    // משימה שהושלמה נשארת בתצוגה השוטפת כמה ימים, כדי שאפשר יהיה לראות
    // מה נסגר ולחזור אם צריך, ורק אחר כך יורדת לארכיון
    name: 'העברה לארכיון של משימה שהושלמה',
    trigger_key: 'completed_stale',
    action_key: 'archive_task',
    params: { days_setting: 'archive_done_after_days' }
  },
  {
    name: 'התראה מקדימה למנהל המחלקה',
    trigger_key: 'manager_pre_due',
    action_key: 'notify_managers',
    params: { hours_before_setting: 'manager_alert_hours_before' }
  },
  {
    name: 'התראת חריגה בפועל מתאריך היעד',
    trigger_key: 'task_overdue',
    action_key: 'notify_managers',
    params: {}
  },
  {
    name: 'הקפצה אוטומטית של משימה דחופה שלא זזה',
    trigger_key: 'urgent_stale',
    action_key: 'escalate_to_managers',
    params: { hours_setting: 'escalation_hours_urgent' }
  },
  {
    name: 'יצירת מופע הבא של משימה חוזרת',
    trigger_key: 'recurring_due',
    action_key: 'spawn_recurring',
    params: {}
  },
  {
    name: 'הפעלת משימות עתידיות שהגיע מועדן',
    trigger_key: 'scheduled_activation',
    action_key: 'activate_task',
    params: {}
  },
  {
    // 'חדש' הוא יום הפתיחה בלבד — ראה ההסבר ב-INTERNAL_COLUMNS
    name: 'מעבר מ״חדש״ ל״בטיפול״ מהיום השני',
    trigger_key: 'new_task_aged',
    action_key: 'age_to_in_progress',
    params: {}
  }
];

function ensureBoardColumns(boardId, columns) {
  for (const col of columns) {
    run(
      'INSERT OR IGNORE INTO board_columns (board_id, key, label, position, is_final, color) VALUES (?,?,?,?,?,?)',
      boardId,
      col.key,
      col.label,
      col.position,
      col.is_final,
      col.color
    );
  }
}

function createVendorBoard(vendorId, vendorName) {
  const res = run(
    'INSERT INTO boards (name, type, vendor_id, created_at) VALUES (?, ?, ?, ?)',
    `בורד ספק — ${vendorName}`,
    'vendor',
    vendorId,
    nowIso()
  );
  const boardId = Number(res.lastInsertRowid);
  ensureBoardColumns(boardId, VENDOR_COLUMNS);
  return boardId;
}

function internalBoard() {
  let board = get("SELECT * FROM boards WHERE type = 'internal' LIMIT 1");
  if (!board) {
    const res = run(
      'INSERT INTO boards (name, type, vendor_id, created_at) VALUES (?, ?, NULL, ?)',
      'הבורד הפנימי של הצוות',
      'internal',
      nowIso()
    );
    board = get('SELECT * FROM boards WHERE id = ?', Number(res.lastInsertRowid));
  }
  ensureBoardColumns(board.id, INTERNAL_COLUMNS);
  return board;
}

function boardColumns(boardId) {
  return all('SELECT * FROM board_columns WHERE board_id = ? ORDER BY position', boardId);
}

function bootstrap({ demo = false } = {}) {
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    if (get('SELECT 1 FROM settings WHERE key = ?', key) === undefined) setSetting(key, value);
  }

  internalBoard();

  for (const rule of BUILT_IN_RULES) {
    const exists = get('SELECT 1 FROM automation_rules WHERE trigger_key = ? AND built_in = 1', rule.trigger_key);
    if (exists === undefined) {
      run(
        'INSERT INTO automation_rules (name, trigger_key, params, action_key, enabled, built_in, created_at) VALUES (?,?,?,?,1,1,?)',
        rule.name,
        rule.trigger_key,
        JSON.stringify(rule.params),
        rule.action_key,
        nowIso()
      );
    }
  }

  migrate();

  // סימני חיים של מסד הנתונים — אם התאריך הזה מתאפס אחרי פרסום גרסה,
  // סימן שהנתונים אינם יושבים על דיסק קבוע
  if (getSetting('installed_at') === null) setSetting('installed_at', nowIso());
  setSetting('boot_count', Number(getSetting('boot_count', 0)) + 1);

  // מערכת חדשה מתחילה ריקה, עם חשבון מנהל אחד בלבד.
  // נתוני הדגמה נוצרים רק במפורש: node server/seed-demo.js
  if (demo && get('SELECT COUNT(*) AS c FROM users').c === 0) seedDemoData();
  else ensureFirstAdmin();
}

/**
 * מסדי נתונים שנוצרו בגרסה קודמת מגבילים את עמוד role לשלושה תפקידים בלבד.
 * SQLite אינו מאפשר לשנות CHECK, ולכן בונים את הטבלה מחדש ומעבירים את הנתונים.
 * רץ פעם אחת בלבד — אחרי הבנייה התנאי כבר אינו קיים.
 */
function relaxUserRoleConstraint() {
  const schema = get("SELECT sql FROM sqlite_master WHERE type='table' AND name='users'")?.sql ?? '';
  if (!schema.includes('CHECK (role IN')) return;

  const existing = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
  const carried = ['id', 'full_name', 'email', 'password_hash', 'role', 'department',
    'department_id', 'status', 'created_at'].filter((c) => existing.includes(c));

  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    db.exec(`
      CREATE TABLE users_migrated (
        id            INTEGER PRIMARY KEY AUTOINCREMENT,
        full_name     TEXT    NOT NULL,
        email         TEXT    NOT NULL UNIQUE,
        password_hash TEXT    NOT NULL,
        role          TEXT    NOT NULL,
        department    TEXT    NOT NULL DEFAULT '',
        department_id INTEGER REFERENCES departments(id) ON DELETE SET NULL,
        status        TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
        created_at    TEXT    NOT NULL
      )`);
    db.exec(`INSERT INTO users_migrated (${carried.join(', ')}) SELECT ${carried.join(', ')} FROM users`);
    db.exec('DROP TABLE users');
    db.exec('ALTER TABLE users_migrated RENAME TO users');
    db.exec('COMMIT');
    console.log('[משימון] טבלת המשתמשים הורחבה לתמיכה בתפקידים נוספים.');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

/**
 * ‎ai_messages‎ נוצרה בגרסה ראשונה עם שני ערוצים בלבד (מייל, וואטסאפ).
 * עדכון ידני ("דיברתי איתו") נשמר כערוץ שלישי, ו-SQLite אינו משנה CHECK —
 * לכן הטבלה נבנית מחדש. רץ פעם אחת: אחרי הבנייה התנאי כבר כולל את ‎note‎.
 */
function relaxAiMessagesChannel() {
  const schema = get("SELECT sql FROM sqlite_master WHERE type='table' AND name='ai_messages'")?.sql ?? '';
  if (!schema || schema.includes("'note'")) return;
  const fresh = schema
    .replace(/CREATE TABLE (IF NOT EXISTS )?"?ai_messages"?/, 'CREATE TABLE ai_messages_migrated')
    .replace("CHECK (channel IN ('email','whatsapp'))", "CHECK (channel IN ('email','whatsapp','note'))");
  const cols = db.prepare('PRAGMA table_info(ai_messages)').all().map((c) => c.name).join(', ');
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    db.exec('BEGIN');
    db.exec(fresh);
    db.exec(`INSERT INTO ai_messages_migrated (${cols}) SELECT ${cols} FROM ai_messages`);
    db.exec('DROP TABLE ai_messages');
    db.exec('ALTER TABLE ai_messages_migrated RENAME TO ai_messages');
    db.exec('CREATE INDEX IF NOT EXISTS idx_ai_messages_req ON ai_messages(request_id)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_ai_messages_mid ON ai_messages(message_id)');
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
}

/**
 * הרחבות סכמה על מסד נתונים קיים.
 * חייב להיות בטוח להרצה חוזרת, ובלי לאבד נתונים — הוא רץ על המערכת החיה.
 */
/*
 * 🔕 יצירת משימות מהמייל בלי אישור — כבויה לכולם, פעם אחת (22.11.26, ישראל: אחרי משימה ממייל של Google שנפתחה
 * לעובד לבד). המתג "ליצור משימות מהמייל בלי אישור" כבה וכל ⭐ "נוצר ישר" נמחק (🚫 "לא מציעים" נשאר). מכאן כל משימה
 * מהמייל מחכה לאישור; מי שירצה — מדליק שוב, וזה לא נדרס.
 */
function mailAutoOff() {
  if (getSetting('migr_mail_auto_off', null) !== null) return;
  run("DELETE FROM user_prefs WHERE key = 'mailAutoCreate'");
  run("DELETE FROM mail_trusted_senders WHERE mode = 'trust'");
  setSetting('migr_mail_auto_off', true);
}

function migrate() {
  const columns = (table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

  const addColumn = (table, column, definition) => {
    if (!columns(table).includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  };

  relaxUserRoleConstraint();
  relaxAiMessagesChannel();

  // 💰 תשלומים, שלב 2 (24.11.26): איך זוהה "שולם" (‎amount‎ — לפי סכום), ומה כבר נשלח (‎{ paid: true, unpaid: '2026-12-15' }‎)
  // ✍️ ממתין לאישורך — "ששלחתי לאישור": מי פתח את המסמך (‎priority/priority-waiting.js‎, 26.11.26)
  // ✏️ סיכום של Timeless שתוקן מהבוט (1.12.26) — גובר על הסיכום של Timeless בכל מקום (בוט, מייל, תדריך); הסנכרון לא נוגע בו
  // 🔒 כינוי מק"ט (#312, 10.12.26): מאיפה נשמר ומי אישר. כינויים קיימים — ‎legacy‎: לא ידוע אם באו מהקישור, אז כמו קישור —
  // הבוט מציע אותם לעובד בקבלה הבאה, ורק אחרי "כן" הם חלים לבד
  // 📞 "תתקשר אליי כשהוא עונה" (17.12.26, ‎reply-watch.js‎): בתשובה — הודעה עם קישור לשיחה שמתחילה בהקראת התשובה
  addColumn('mail_reply_watch', 'callback', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('mail_reply_watch', 'reply_from', 'TEXT');
  addColumn('mail_reply_watch', 'reply_text', 'TEXT');
  addColumn('part_aliases', 'source', "TEXT NOT NULL DEFAULT 'legacy'");
  addColumn('part_aliases', 'saved_by', 'TEXT');
  addColumn('part_aliases', 'confirmed_by', 'INTEGER');
  addColumn('part_aliases', 'confirmed_at', 'TEXT');
  addColumn('timeless_meetings', 'summary_edit', 'TEXT');
  addColumn('timeless_meetings', 'summary_edit_at', 'TEXT');
  addColumn('priority_waiting', 'owner_login', 'TEXT');
  addColumn('priority_waiting', 'owner_user_id', 'INTEGER');
  // 💰 טביעת האצבע של הכותרת — בסבב נקראות רק הכותרות, ומסמך שהשתנה נקרא לבד (‎priority/priority-waiting.js‎, 01.12.26)
  addColumn('priority_waiting', 'head', 'TEXT');
  // 🏗️ קוד הפרויקט (‎PROJDOCNO‎) — מנהל הפרויקט רואה את מסמכי הפרויקט; ומי הכין, בהיסטוריה (‎priority/project-depts.js‎, 03.12.26)
  addColumn('priority_waiting', 'project_code', "TEXT NOT NULL DEFAULT ''");
  addColumn('priority_sent', 'project_code', "TEXT NOT NULL DEFAULT ''");
  addColumn('priority_sent', 'owner', "TEXT NOT NULL DEFAULT ''");
  addColumn('payment_items', 'paid_how', "TEXT NOT NULL DEFAULT ''");
  addColumn('payment_items', 'notified', "TEXT NOT NULL DEFAULT '{}'");
  // "שולם" לפי סכום: ‎{ kind: BT/CH, check, ambiguous, options }‎ — המחאה, ושיוך שאינו חד-משמעי (02.12.26)
  // המחאה: 1 — נפרעה (נמצאה בדפי הבנק, ‎cleared_on‎ — מתי), 0 — טרם נפרעה, ‎NULL‎ — לא ידוע (דפי הבנק עוד לא נקראו; 07.12.26)
  addColumn('supplier_payments', 'cleared', 'INTEGER');
  addColumn('supplier_payments', 'cleared_on', "TEXT NOT NULL DEFAULT ''");
  // 🔒 1 — התשלום משויך לחשבונית ספק (מהדוח "העברות בנקאיות" / ההתאמה בכרטיס): סטטוס סופי, לא מוצע לשיוך ביד (06.12.26)
  addColumn('supplier_payments', 'invoiced', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('payment_items', 'paid_info', "TEXT NOT NULL DEFAULT '{}'");
  // 📎 חשבונית מהמייל — מה שנקרא ממנה (‎mail-actions.js‎), לשיוך לשורה בלוח התשלומים לפי הח.פ. (‎priority/mail-invoices.js‎)
  addColumn('mail_goods_docs', 'vat', "TEXT NOT NULL DEFAULT ''");
  addColumn('mail_goods_docs', 'doc_number', "TEXT NOT NULL DEFAULT ''");
  addColumn('mail_goods_docs', 'total', 'REAL');
  addColumn('mail_goods_docs', 'doc_date', "TEXT NOT NULL DEFAULT ''");
  addColumn('mail_goods_docs', 'refs', "TEXT NOT NULL DEFAULT '[]'");
  addColumn('mail_goods_docs', 'linked_ref', "TEXT NOT NULL DEFAULT ''");
  addColumn('mail_goods_docs', 'net', 'REAL');
  addColumn('mail_goods_docs', 'allocation', "TEXT NOT NULL DEFAULT ''");
  // 🧾 חשבונית מס? (17.12.26) 1 — כן · 0 — לא (חשבון תקופתי / עסקה — לא נפתחת ממנו חשבונית ספק) · NULL — נסרק לפני השדה
  addColumn('mail_goods_docs', 'tax_invoice', 'INTEGER');
  // 📎 תיבת חשבוניות של משימון פריוריטי (03.12.26): ‎'invoices'‎ — משימון לא רואה אותה (‎Gmail.boxesOf‎); נסרקת רק לחשבוניות
  //    (‎priority/invoice-inbox.js‎). ריק — תיבה נוספת רגילה
  addColumn('mail_accounts', 'purpose', "TEXT NOT NULL DEFAULT ''");
  // 💬 מק"טים לבנייה — אסימון לדף התשובה של הרכש (‎priority/pd-parts.js‎)
  addColumn('pd_part_requests', 'token', 'TEXT');
  // 🏷️ הוספה למחירון — למי ההצעה כבר יצאה (מזהי משתמשים), כדי לשלוח למנהלת הרכש מה שיצא לאחר (באג 25.11.26)
  addColumn('po_pricelist_offers', 'sent_to', "TEXT NOT NULL DEFAULT '[]'");
  // 🏷️ סריקה לאחור ומייל בוקר (06.12.26): מי הפיקה את ההזמנה (‎OWNERLOGIN‎), תאריך ההזמנה, ומאיפה ההצעה (‎live‎ / ‎backfill‎ —
  //    מהסריקה לאחור: לא נשלחת בבוט, רק במסך ובמייל הבוקר)
  addColumn('po_pricelist_offers', 'owner', 'TEXT');
  addColumn('po_pricelist_offers', 'po_date', 'TEXT');
  addColumn('po_pricelist_offers', 'source', "TEXT NOT NULL DEFAULT 'live'");
  // 🛒 פנייה לספקים — הדמיה / קובץ שנשלחו עם הבקשה, מצורפים למייל לספקים (‎priority/rfq.js‎, 22.11.26)
  addColumn('rfq', 'file', 'TEXT');
  // 🎙 הקלטת פגישה ארוכה מוואטסאפ — הועלתה ל-Timeless, והתמליל משם (‎meetings/meeting-audio.js‎, 18.11.26)
  addColumn('meeting_audio', 'timeless_id', 'TEXT');
  addColumn('meeting_audio', 'timeless_at', 'TEXT');
  addColumn('meeting_audio', 'duration_sec', 'INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS idx_pd_part_token ON pd_part_requests(token)');
  addColumn('users', 'department_id', 'INTEGER REFERENCES departments(id) ON DELETE SET NULL');
  // 📧 משימה שנולדה ממייל — עותק של המייל (מאת, נושא, תאריך, טקסט), כדי שכל מי שעובד עליה יראה על מה מדובר
  addColumn('tasks', 'source_mail', "TEXT NOT NULL DEFAULT ''");
  // קובץ שצורף לתגובה בשיחה — כדי שיוצג בתוך ההודעה שבה נשלח, ולא רק ברשימה
  addColumn('attachments', 'comment_id', 'INTEGER REFERENCES comments(id) ON DELETE SET NULL');
  // הערה: מסדי נתונים שנוצרו בגרסה קודמת מכילים עמודת tasks.level מהרמה
  // הארגונית שבוטלה. היא נותרת ריקה ואינה נקראת; מחיקת עמודה ב-SQLite
  // דורשת בניית טבלה מחדש, וזה סיכון מיותר עבור עמודה שאינה מפריעה.
  addColumn('tasks', 'department_id', 'INTEGER REFERENCES departments(id) ON DELETE SET NULL');
  /*
   * 🔒 סיווג לפי נושא ורמת רגישות (‎ai/classification.js‎). ‎sens = 0‎ — לא מסווג:
   * ההרשאות הרגילות בלבד. משימה בלי סיווג משלה יורשת את זה של הפרויקט.
   */
  for (const t of ['tasks', 'projects']) {
    addColumn(t, 'topic', "TEXT NOT NULL DEFAULT ''");
    addColumn(t, 'sens', 'INTEGER NOT NULL DEFAULT 0');
  }
  // תת-משימה והסטטוס המקוצר שלה — ראה ההסבר בהגדרת הטבלה
  addColumn('tasks', 'parent_task_id', 'INTEGER REFERENCES tasks(id) ON DELETE CASCADE');
  addColumn('tasks', 'status_short', "TEXT NOT NULL DEFAULT ''");
  // משימה שנולדה ממייל: מאיזו תיבה ואיזה מייל. הקישור למייל מוצג רק לבעל התיבה
  addColumn('tasks', 'source', "TEXT NOT NULL DEFAULT ''");
  addColumn('tasks', 'source_ref', 'TEXT');
  addColumn('tasks', 'source_user_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_source_ref ON tasks(source_ref)');
  addColumn('ai_requests', 'attention', "TEXT NOT NULL DEFAULT ''");
  addColumn('ai_requests', 'contact_checked_at', 'TEXT');
  addColumn('ai_messages', 'gmail_id', 'TEXT');
  // סטטוס הבקרה, שצובע את השורה במסך הבקרה
  addColumn('tasks', 'track_status', "TEXT NOT NULL DEFAULT ''");
  addColumn('tasks', 'track_status_id', 'INTEGER REFERENCES task_statuses(id) ON DELETE SET NULL');
  // תת-פרויקט, ורשימת הסטטוסים שחלה על הפרויקט
  addColumn('projects', 'parent_project_id', 'INTEGER REFERENCES projects(id) ON DELETE SET NULL');
  addColumn('projects', 'status_owner_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  // מי פתח את הפרויקט — הפרויקט נשאר ברשימה שלו גם אם מונה לו מנהל אחר
  addColumn('projects', 'created_by', 'INTEGER REFERENCES users(id)');
  // צבע הפרויקט — צובע את שורות המשימות שלו, לזיהוי במבט ולא בקריאה
  addColumn('projects', 'color', "TEXT NOT NULL DEFAULT ''");
  // סעיף צ'קליסט שיש בו תהליך: הערה חופשית ושרשור תגובות משלו
  addColumn('checklist_items', 'note', "TEXT NOT NULL DEFAULT ''");
  // מי שנרשם דרך הלינק וממתין לאישור — להבדיל מעובד שהושבת
  addColumn('users', 'signup_at', 'TEXT');
  // הטלפון של העובד — כך בוט הוואטסאפ יודע מי כתב בקבוצה ומי שולח לו הודעה
  addColumn('users', 'phone', "TEXT NOT NULL DEFAULT ''");
  // טלפון במשרד / שלוחה — טקסט חופשי ("03-1234567 שלוחה 12", או "212"), לאלפון
  addColumn('users', 'office_phone', "TEXT NOT NULL DEFAULT ''");
  /*
   * המייל הארגוני / המחלקתי — התיבה שמחוברת למשימון (דואר, יומן, אנשי קשר).
   * עובדים מחלקתיים נכנסים עם Gmail פרטי (‎email‎), אבל התיבה שנסרקת היא של
   * הארגון — וההסכמה ב-Google צריכה להינתן ממנה, לא מה-Gmail. ריק — כמו ‎email‎.
   */
  addColumn('users', 'work_email', "TEXT NOT NULL DEFAULT ''");
  // חברי קבוצת הוואטסאפ (מספרים), שמורים לכמה שעות — הצעות רק לעובדים שבקבוצה
  addColumn('wa_groups', 'participants', "TEXT NOT NULL DEFAULT '[]'");
  addColumn('wa_groups', 'participants_at', 'TEXT');
  // משימת AI — מי בהעתק (CC) של המייל: ‎[{name, email}]‎
  addColumn('ai_requests', 'cc', "TEXT NOT NULL DEFAULT '[]'");
  // כמה תיבות לעובד: מאיזו תיבה הגיעה ההצעה / איש הקשר, ומאיזו יוצאת משימת AI (‎0‎ — הראשית)
  addColumn('ai_suggestions', 'box', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('google_contacts', 'box', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('ai_requests', 'from_box', 'INTEGER NOT NULL DEFAULT 0');
  // הפנייה יוצאת כתשובה בשרשור קיים עם הנמען (‎mail-thread.js‎): ‎{box, threadId, subject, inReplyTo, references}‎. ריק — מייל חדש
  addColumn('ai_requests', 'reply_thread', "TEXT NOT NULL DEFAULT ''");
  // התקרה היומית של הסריקה — לכל תיבה בנפרד
  addColumn('mail_scanned', 'box', 'INTEGER NOT NULL DEFAULT 0');
  // הרשימה האחרונה שהבוט שלח בפרטי — כדי ש"סיימתי את 2" יידע מה זה 2
  addColumn('wa_chats', 'last_list', "TEXT NOT NULL DEFAULT '[]'");
  // אלפון: טל' 2 ופקס (הטלפון הקיים הוא טל' 1)
  addColumn('phonebook', 'phone2', "TEXT NOT NULL DEFAULT ''");
  addColumn('phonebook', 'fax', "TEXT NOT NULL DEFAULT ''");
  // היום שבו הבוט כבר פתח את השיחה ב-Today ובתפריט — הודעה ראשונה ביום פותחת בהם
  addColumn('wa_chats', 'greeted_on', "TEXT NOT NULL DEFAULT ''");
  // רשימת התובנות מהמיילים שנשלחה לו, ובקשות מאותה הקלטה שממתינות בתור
  addColumn('wa_chats', 'extra', "TEXT NOT NULL DEFAULT '{}'");
  // יומן הבוט: התשובה המלאה שנשלחה, והאם ההודעה הועברה (Forward) — לסקירה הלילית
  addColumn('wa_log', 'reply', "TEXT NOT NULL DEFAULT ''");
  addColumn('wa_log', 'forwarded', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('comments', 'checklist_item_id', 'INTEGER REFERENCES checklist_items(id) ON DELETE CASCADE');
  // תבניות פר מחלקה. תבנית קיימת נשארת ללא מחלקה, כלומר ארגונית — מי שכבר
  // הסתמך עליה לא יגלה אותה נעלמת בעלייה לגרסה
  /*
   * סוגי קבצים שנוספו לרשימת המותרים אחרי שהמערכת כבר עלתה.
   *
   * ‎DEFAULT_SETTINGS‎ נכתב רק כשההגדרה אינה קיימת, ולכן הוספה לברירת
   * המחדל אינה מגיעה למערכת שכבר רצה — שם ההגדרה שמורה מזמן. בלי השורות
   * האלה השינוי היה עובד רק במסד חדש, וזה בדיוק מה שנראה כפיצ'ר שלא עובד.
   *
   * רק מה שחסר נוסף, והסדר נשמר — משתמש שהוסיף או הסיר סוגים בעצמו
   * במסך ההגדרות לא יאבד את הבחירה שלו.
   */
  /*
   * זיכרון העבודה והידע הארגוני — "אוטומטי, מעכשיו" (החלטת ההנהלה, 11.2026):
   * קריאה בכל שעה ולא רק בלילה, יותר שרשורים ביום, ואיחוד לקחים יומי. רק
   * מה שעדיין על ברירת המחדל הישנה מתעדכן — מנהל ששינה ידנית שומר על בחירתו.
   */
  /*
   * 💰 חיסכון בקרדיטי AI (17.11.26, "תוכנית — חיסכון בקרדיטי AI.md" סעיף 5.2): מצב מהיר כבוי — פעם אחת, גם אם נשמר
   * דלוק בטופס ההגדרות. מנהל יכול להדליק שוב ב"🧠 מודלים".
   */
  mailAutoOff();

  if (getSetting('migr_fast_mode_off', null) === null) {
    setSetting('ai_fast_mode', false);
    setSetting('migr_fast_mode_off', true);
  }

  if (getSetting('migr_memory_always_on', null) === null) {
    if (getSetting('mail_memory_hours', null) === '19:00-07:00') setSetting('mail_memory_hours', '');
    if (getSetting('mail_memory_nightly_threads', null) === 400) setSetting('mail_memory_nightly_threads', 1500);
    if (getSetting('org_merge_days', null) === 7) setSetting('org_merge_days', 1);
    setSetting('migr_memory_always_on', true);
  }

  /*
   * זיכרון העבודה — קצב שמרני (11.2026): בשרת עם מעבד אחד הקצב הקודם (כל
   * שעה, 1,500 ליום ובלילה בלי תקרה, 8 במקביל) תקע את השרת ו-Render החזיר
   * 502. פעם אחת בלבד — מנהל יכול לשנות אחר כך במסך ההגדרות.
   */
  if (getSetting('migr_memory_conservative', null) === null) {
    setSetting('mail_memory_hours', '22:00-06:00');
    setSetting('mail_memory_night', false);
    setSetting('mail_memory_night_hours', '22:00-06:00');
    if (Number(getSetting('mail_memory_nightly_threads', 300)) > 300) setSetting('mail_memory_nightly_threads', 300);
    setSetting('migr_memory_conservative', true);
  }

  // 🧪 היכולות החדשות בבוט נפתחו לכולם (הוחלט 10.11.26, ישראל) — פעם אחת: מסד שעלה עם הפיילוט (‎bot_pilot = true‎)
  // נפתח. אחר כך מנהל מערכת יכול להחזיר לפיילוט מהבוט, וזה לא נדרס בעלייה הבאה
  if (!getSetting('migr_bot_pilot_open', false)) {
    setSetting('bot_pilot', false);
    setSetting('migr_bot_pilot_open', true);
  }

  // ‎ogg‎…‎webm‎ — הקלטות פגישה מוואטסאפ (‎ai/meeting-audio.js‎), מצורפות למשימת הפגישה
  const ADDED_EXTENSIONS = ['wav', 'eml', 'msg', 'ogg', 'opus', 'm4a', 'mp3', 'aac', 'amr', 'webm'];
  const currentExt = getSetting('allowed_extensions', null);
  if (Array.isArray(currentExt)) {
    const missing = ADDED_EXTENSIONS.filter((e) => !currentExt.includes(e));
    if (missing.length) setSetting('allowed_extensions', [...currentExt, ...missing]);
  }

  /*
   * ימי עבודה. ‎departments.work_days‎ — ימי השבוע (0 = ראשון) מופרדים בפסיק;
   * ריק = ברירת המחדל א׳–ה׳. ‎users.field_worker‎ — עובד שטח, שעובד גם בשישי
   * בלי שכל המחלקה שלו תעבוד בשישי. שבת לעולם אינה יום עבודה (‎server/workdays.js‎).
   *
   * מחלקת הנדסה מקבלת א׳–ו׳ פעם אחת, כשהעמודה נוצרת — ולא בכל עלייה, כדי
   * ששינוי שמנהל עשה במסך המחלקות לא יידרס.
   */
  if (!columns('departments').includes('work_days')) {
    addColumn('departments', 'work_days', "TEXT NOT NULL DEFAULT ''");
    run("UPDATE departments SET work_days = '0,1,2,3,4,5' WHERE name LIKE '%הנדסה%'");
  }
  addColumn('users', 'field_worker', 'INTEGER NOT NULL DEFAULT 0');
  // מזכירות — מנהלות את היומנים שהעובדים שיתפו איתן, ורואות את מסך היומן
  addColumn('users', 'is_secretary', 'INTEGER NOT NULL DEFAULT 0');
  /*
   * מסך "בקרת משימות" (משימות-אב ותתי-משימות) — פתוח רק למי שביקשנו, כדי
   * שלא יבלבל את כולם. ‎NULL‎ = ברירת המחדל לפי המחלקה (מחלקת תכנון — פתוח,
   * ראה ‎trackerAccess‎); 0/1 — בחירה מפורשת בתיק העובד.
   */
  addColumn('users', 'tracker_access', 'INTEGER');
  // משתמש ה-Zoom בחשבון החברה שמארח את הפגישות של העובד (‎zoom_users.id‎)
  addColumn('users', 'zoom_user_id', 'TEXT');
  // התואר כפי שכתוב בחתימה של האדם עצמו (לא ניחוש) — לתדריך לפני פגישה (17.11.26)
  addColumn('mail_people', 'title', "TEXT NOT NULL DEFAULT ''");
  // מתי נקראה החתימה מהמיילים הקיימים (‎mail/signature-backfill.js‎). ריק — עוד לא
  addColumn('mail_people', 'title_checked_at', 'TEXT');
  // חשבון Zoom שני — לאיזה חשבון שייך כל משתמש Zoom
  addColumn('zoom_users', 'account', "TEXT NOT NULL DEFAULT '1'");
  // הקלטה אוטומטית לענן ב-Zoom — נבחר בקביעת הפגישה
  addColumn('meetings', 'zoom_record', 'INTEGER NOT NULL DEFAULT 0');
  // "📅 פגישה לקביעה" — מחכה שתיקבע לה פגישה
  addColumn('tasks', 'meeting_pending', 'INTEGER NOT NULL DEFAULT 0');
  /*
   * משימה למזכירות — מנהל מחלקה פתח אותה למזכירת החברה (שושנה, לבנה).
   * כשהמזכירה קובעת מתוכה פגישה ביומן — המשימה נסגרת לבד (‎meetings.js‎).
   */
  addColumn('tasks', 'secretary_request', 'INTEGER NOT NULL DEFAULT 0');
  addColumn('templates', 'department_id', 'INTEGER REFERENCES departments(id) ON DELETE SET NULL');
  // תת-מחלקה — "הנדסה וביצוע › אתר אלעד". ריק = מחלקה ראשית
  addColumn('departments', 'parent_id', 'INTEGER REFERENCES departments(id) ON DELETE SET NULL');
  addColumn('templates', 'updated_at', 'TEXT');
  addColumn('templates', 'updated_by', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  // משימה שמוזגה לתוך משימה ותיקה (פרק 11ב) — נסגרת, ומצביעה על זו שנשארה
  addColumn('tasks', 'merged_into_task_id', 'INTEGER REFERENCES tasks(id) ON DELETE SET NULL');
  /*
   * 📍 תזכורת לפי מיקום (‎whatsapp/places.js‎): ‎status = 'place'‎ — מחכה להגעה (‎place_on = 'arrive'‎) או ליציאה (‎'leave'‎)
   * מנקודת הציון ‎place_id‎, או מכל מקום מהסוג ‎place_kind‎ ("כשאגיע לאתר"). ‎due_at‎ שלה — מועד הרישום, עד שהיא נורית
   */
  addColumn('reminders', 'place_id', 'INTEGER REFERENCES places(id) ON DELETE SET NULL');
  addColumn('reminders', 'place_kind', 'TEXT');
  addColumn('reminders', 'place_on', 'TEXT');

  /**
   * סדר העמודות הוא סדר הזרימה, ולכן העמודה הסופית חייבת להיות אחרונה.
   * ‎ensureBoardColumns‎ מוסיף עמודה חדשה במיקום הקבוע שהוגדר לה בקוד, ובמסד
   * קיים המיקום הזה כבר תפוס — כך "ממתין לתשובה", שנוסף לבורד הפנימי, נחת
   * על אותו מספר כמו "הושלם". הסדר נבנה כאן מחדש בכל עלייה: הלא-סופיות לפי
   * סדרן הקיים, והסופית אחריהן.
   */
  /*
   * הסרת סטטוס שיצא משימוש מהבורד הפנימי.
   *
   * ‎ensureBoardColumns‎ עובד ב-INSERT OR IGNORE, ולכן הוצאת עמודה מהמערך
   * אינה מוחקת אותה ממסד קיים — היא רק מפסיקה להיווצר במסד חדש. בלי המחיקה
   * הזו הבורד הפנימי היה נשאר עם ארבעה סטטוסים אצל כל מי שהמערכת שלו כבר
   * רצה, וההגדרה בקוד הייתה משקרת.
   *
   * הסדר חשוב: קודם מזיזים את המשימות ואחר כך מוחקים את העמודה. ההפוך היה
   * משאיר משימות עם ‎status‎ שאין לו עמודה — ואז אין להן לא תווית, לא צבע
   * ולא מקום בלוח, והן נעלמות מהמסך בלי להיעלם מהמסד.
   *
   * בטוח להרצה חוזרת: אחרי המעבר הראשון אין עוד משימות בסטטוס הישן ואין
   * עמודה למחוק, ושתי הפעולות אינן עושות דבר.
   */
  const internal = get("SELECT id FROM boards WHERE type = 'internal' LIMIT 1");
  if (internal) {
    for (const [from, to] of Object.entries(RETIRED_INTERNAL_STATUSES)) {
      const moved = all('SELECT id FROM tasks WHERE board_id = ? AND status = ?', internal.id, from);
      if (moved.length) {
        run('UPDATE tasks SET status = ?, status_changed_at = ? WHERE board_id = ? AND status = ?',
          to, nowIso(), internal.id, from);
        // נרשם ביומן כדי שלא ייראה כאילו מישהו הזיז אותן ביד
        const label = get('SELECT label FROM board_columns WHERE board_id = ? AND key = ?', internal.id, from)?.label ?? from;
        for (const t of moved) {
          run(
            'INSERT INTO audit_log (task_id, actor_type, actor_id, actor_name, action, details, created_at) VALUES (?,?,?,?,?,?,?)',
            t.id, 'system', null, 'המערכת', 'status_changed',
            `הסטטוס "${label}" בוטל — המשימה הועברה לטיפול`, nowIso()
          );
        }
      }
      run('DELETE FROM board_columns WHERE board_id = ? AND key = ?', internal.id, from);
    }
  }

  for (const board of all('SELECT id FROM boards')) {
    const cols = all(
      'SELECT id, position FROM board_columns WHERE board_id = ? ORDER BY is_final, position, id', board.id
    );
    cols.forEach((c, i) => { if (c.position !== i) run('UPDATE board_columns SET position = ? WHERE id = ?', i, c.id); });
  }

  // המחלקות היו עד כה טקסט חופשי בכל משתמש. הופכים אותן לישויות ומקשרים.
  const legacy = all(
    "SELECT DISTINCT department AS name FROM users WHERE department IS NOT NULL AND trim(department) <> ''"
  );
  for (const { name } of legacy) {
    if (!get('SELECT 1 FROM departments WHERE name = ?', name)) {
      run('INSERT INTO departments (name, created_at) VALUES (?,?)', name, nowIso());
    }
  }
  run(`UPDATE users SET department_id = (SELECT id FROM departments d WHERE d.name = users.department)
       WHERE department_id IS NULL AND department IS NOT NULL AND trim(department) <> ''`);

  // מנהל מחלקה שאין לה מנהל מוגדר — נרשם כמנהל שלה
  run(`UPDATE departments SET manager_user_id = (
         SELECT u.id FROM users u
         WHERE u.department_id = departments.id AND u.role = 'manager' AND u.status = 'active'
         ORDER BY u.id LIMIT 1
       ) WHERE manager_user_id IS NULL`);

  // שיוך מחלקתי למשימות קיימות, לפי המחלקה של האחראי
  run(`UPDATE tasks SET department_id = (
         SELECT u.department_id FROM users u WHERE u.id = tasks.assignee_id
       ) WHERE department_id IS NULL AND assignee_type = 'user'`);

  // הגדרת "שם המחלקה" הפכה מיותרת מרגע שיש טבלת מחלקות
  run("DELETE FROM settings WHERE key = 'department_name'");

  // אף אחד אינו רשאי להעניק רמה שווה או גבוהה משלו, ולכן ללא הקידום הזה
  // הרמה העליונה הייתה בלתי-נגישה במערכת קיימת. מקודם המנהל הוותיק ביותר.
  if (!get("SELECT 1 FROM users WHERE role = 'superadmin'")) {
    const first = get("SELECT id, full_name FROM users WHERE role = 'admin' AND status = 'active' ORDER BY id LIMIT 1");
    if (first) {
      run("UPDATE users SET role = 'superadmin' WHERE id = ?", first.id);
      console.log(`[משימון] ${first.full_name} קודם לרמת אדמין על — הרמה העליונה במערכת.`);
    }
  }
}

/** יוצר חשבון מנהל מערכת יחיד כשמסד הנתונים ריק ממשתמשים */
function ensureFirstAdmin() {
  if (get('SELECT COUNT(*) AS c FROM users').c > 0) return;

  const email = (process.env.ADMIN_EMAIL ?? 'admin@eshel.co.il').toLowerCase();
  const generated = !process.env.ADMIN_PASSWORD;
  const password = process.env.ADMIN_PASSWORD ?? crypto.randomBytes(9).toString('base64url');

  run(
    'INSERT INTO users (full_name, email, password_hash, role, department, status, created_at) VALUES (?,?,?,?,?,?,?)',
    process.env.ADMIN_NAME ?? 'מנהל מערכת',
    email,
    hashPassword(password),
    'superadmin',
    'שיווק ומכירות',
    'active',
    nowIso()
  );

  console.log('');
  console.log('  ' + '='.repeat(58));
  console.log('  נוצר חשבון מנהל המערכת הראשון:');
  console.log(`     אימייל:  ${email}`);
  // סיסמה שהוגדרה ב-ADMIN_PASSWORD לא נכתבת ללוג; רק סיסמה שנוצרה כאן מוצגת, פעם אחת
  if (generated) {
    console.log(`     סיסמה:   ${password}`);
    console.log('  יש לשמור אותה עכשיו — היא לא תוצג שוב. מומלץ להחליף אותה בכניסה הראשונה.');
  } else {
    console.log('     סיסמה:   מתוך ADMIN_PASSWORD');
  }
  console.log('  ' + '='.repeat(58));
  console.log('');
}

function daysFromNow(n) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  d.setHours(17, 0, 0, 0);
  return d.toISOString();
}

function seedDemoData() {
  const ts = nowIso();
  // אידמפוטנטי: אם חשבון המנהל הראשוני כבר נוצר, מעדכנים אותו במקום להיכשל
  const mkUser = (name, email, role) => {
    const existing = get('SELECT id FROM users WHERE lower(email) = ?', email.toLowerCase());
    if (existing) {
      run('UPDATE users SET full_name = ?, password_hash = ?, role = ?, status = ? WHERE id = ?',
        name, hashPassword('1234'), role, 'active', existing.id);
      return existing.id;
    }
    return Number(
      run(
        'INSERT INTO users (full_name, email, password_hash, role, department, status, created_at) VALUES (?,?,?,?,?,?,?)',
        name,
        email,
        hashPassword('1234'),
        role,
        'שיווק ומכירות',
        'active',
        ts
      ).lastInsertRowid
    );
  };

  const admin = mkUser('אבי כהן', 'admin@eshel.co.il', 'admin');
  const manager = mkUser('רונית לוי', 'manager@eshel.co.il', 'manager');
  const emp1 = mkUser('דנה שמש', 'dana@eshel.co.il', 'employee');
  const emp2 = mkUser('יוסי ברק', 'yossi@eshel.co.il', 'employee');

  const mkVendor = (name, contact, email, phone) => {
    const id = Number(
      run(
        'INSERT INTO vendors (name, contact_name, email, phone, password_hash, status, read_only, created_at) VALUES (?,?,?,?,?,?,?,?)',
        name,
        contact,
        email,
        phone,
        hashPassword('1234'),
        'active',
        0,
        ts
      ).lastInsertRowid
    );
    return { id, boardId: createVendorBoard(id, name) };
  };

  const design = mkVendor('סטודיו גרפי "פיקסל"', 'מיכל אורן', 'pixel@vendor.co.il', '052-1234567');
  const print = mkVendor('דפוס הצפון', 'עומר גל', 'print@vendor.co.il', '04-9876543');

  const board = internalBoard();

  const mkProject = (name, description, managerId, startDays, dueDays) =>
    Number(
      run(
        'INSERT INTO projects (name, description, manager_id, start_date, due_date, status, created_at) VALUES (?,?,?,?,?,?,?)',
        name,
        description,
        managerId,
        daysFromNow(startDays),
        daysFromNow(dueDays),
        'active',
        ts
      ).lastInsertRowid
    );

  const pExpo = mkProject('תערוכת אגרו 2026', 'ביתן התערוכה, חומרי שיווק והדרכת צוות', manager, -20, 45);
  const pCatalog = mkProject('קטלוג מוצרים חדש', 'עיצוב, צילום והפקת קטלוג 2026', manager, -10, 30);
  const pDigital = mkProject('קמפיין דיגיטל רבעון ג׳', 'ניהול קמפיין ממומן ורשתות חברתיות', manager, -5, 60);

  const mkTask = (t) => {
    const res = run(
      `INSERT INTO tasks
        (title, description, project_id, board_id, assignee_type, assignee_id, status, priority,
         due_date, created_at, created_by, status_changed_at, completed_at, activate_at,
         depends_on_task_id, is_recurring, recurrence_freq, recurrence_policy, archived)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      t.title,
      t.description ?? '',
      t.project_id ?? null,
      t.board_id,
      t.assignee_type ?? null,
      t.assignee_id ?? null,
      t.status,
      t.priority ?? 'normal',
      t.due_date ?? null,
      ts,
      t.created_by ?? manager,
      t.status_changed_at ?? ts,
      t.completed_at ?? null,
      t.activate_at ?? null,
      t.depends_on_task_id ?? null,
      t.is_recurring ? 1 : 0,
      t.recurrence_freq ?? null,
      t.recurrence_policy ?? 'inherit',
      t.archived ? 1 : 0
    );
    const id = Number(res.lastInsertRowid);
    audit(id, { type: 'user', id: manager, name: 'רונית לוי' }, 'created', 'המשימה נוצרה');
    for (const [i, text] of (t.checklist ?? []).entries()) {
      run('INSERT INTO checklist_items (task_id, text, done, position) VALUES (?,?,?,?)', id, text.replace(/^\+/, ''), text.startsWith('+') ? 1 : 0, i);
    }
    return id;
  };

  // --- משימות פנימיות ---
  const brief = mkTask({
    title: 'אישור בריף עיצובי לביתן התערוכה',
    description: 'לגבש בריף מסודר מול ההנהלה לפני העברה לסטודיו.',
    project_id: pExpo, board_id: board.id, assignee_type: 'user', assignee_id: emp1,
    status: 'done', priority: 'high', due_date: daysFromNow(-4), completed_at: daysFromNow(-4),
    checklist: ['+איסוף דרישות מהמנהלים', '+ניסוח בריף', '+אישור תקציב']
  });

  mkTask({
    title: 'הכנת מצגת הדרכה לצוות המכירות',
    description: 'מצגת קצרה עם מסרי המפתח לתערוכה.',
    project_id: pExpo, board_id: board.id, assignee_type: 'user', assignee_id: emp2,
    status: 'in_progress', priority: 'normal', due_date: daysFromNow(6),
    checklist: ['+שלד המצגת', 'עיצוב שקפים', 'חזרה גנרלית']
  });

  mkTask({
    title: 'תיאום לוגיסטי מול מארגני התערוכה',
    description: 'חשמל, ריהוט, שילוט וכניסות.',
    project_id: pExpo, board_id: board.id, assignee_type: 'user', assignee_id: emp1,
    status: 'new', priority: 'urgent', due_date: daysFromNow(-2),
    status_changed_at: daysFromNow(-3)
  });

  mkTask({
    title: 'ריכוז תכני הקטלוג מכל קווי המוצר',
    project_id: pCatalog, board_id: board.id, assignee_type: 'user', assignee_id: emp2,
    status: 'in_progress', priority: 'high', due_date: daysFromNow(3),
    checklist: ['+קו מוצר א׳', 'קו מוצר ב׳', 'קו מוצר ג׳']
  });

  const proof = mkTask({
    title: 'הגהה סופית של הקטלוג לפני דפוס',
    description: 'לא ניתן להתחיל לפני קבלת העימוד מהסטודיו.',
    project_id: pCatalog, board_id: board.id, assignee_type: 'user', assignee_id: emp1,
    status: 'new', priority: 'high', due_date: daysFromNow(14)
  });

  mkTask({
    title: 'דוח ביצועי קמפיין שבועי',
    description: 'משימה חוזרת — ריכוז נתוני הקמפיין והפצה למנהלים.',
    project_id: pDigital, board_id: board.id, assignee_type: 'user', assignee_id: emp2,
    status: 'new', priority: 'normal', due_date: daysFromNow(2),
    is_recurring: 1, recurrence_freq: 'weekly'
  });

  mkTask({
    title: 'הכנת חומרי שיווק לכנס הסתיו',
    description: 'משימה עתידית — תופיע ברשימות רק מתאריך ההפעלה.',
    project_id: pDigital, board_id: board.id, assignee_type: 'user', assignee_id: emp1,
    status: 'new', priority: 'normal', due_date: daysFromNow(75), activate_at: daysFromNow(30)
  });

  mkTask({
    title: 'עדכון רשימת תפוצה ללקוחות',
    project_id: pDigital, board_id: board.id, assignee_type: 'user', assignee_id: emp2,
    status: 'done', priority: 'low', due_date: daysFromNow(-12), completed_at: daysFromNow(-11), archived: 1
  });

  // --- משימות ספקים (בבורדים הנפרדים שלהם) ---
  const layout = mkTask({
    title: 'עימוד גרפי של הקטלוג — 48 עמודים',
    description: 'לפי הבריף המאושר. נדרש PDF להגהה.',
    project_id: pCatalog, board_id: design.boardId, assignee_type: 'vendor', assignee_id: design.id,
    status: 'uploaded', priority: 'high', due_date: daysFromNow(5)
  });
  run('UPDATE tasks SET depends_on_task_id = ? WHERE id = ?', layout, proof);

  mkTask({
    title: 'עיצוב באנרים לביתן התערוכה',
    project_id: pExpo, board_id: design.boardId, assignee_type: 'vendor', assignee_id: design.id,
    status: 'awaiting_upload', priority: 'urgent', due_date: daysFromNow(1)
  });

  mkTask({
    title: 'עיצוב פוסטים לרשתות — סבב ספטמבר',
    project_id: pDigital, board_id: design.boardId, assignee_type: 'vendor', assignee_id: design.id,
    status: 'needs_fix', priority: 'normal', due_date: daysFromNow(4)
  });

  mkTask({
    title: 'הדפסת 5,000 עותקי קטלוג',
    project_id: pCatalog, board_id: print.boardId, assignee_type: 'vendor', assignee_id: print.id,
    status: 'awaiting_upload', priority: 'normal', due_date: daysFromNow(25)
  });

  mkTask({
    title: 'הדפסת רולאפים ושילוט לתערוכה',
    project_id: pExpo, board_id: print.boardId, assignee_type: 'vendor', assignee_id: print.id,
    status: 'pending_team_review', priority: 'high', due_date: daysFromNow(-1)
  });

  run(
    'INSERT INTO comments (task_id, author_type, author_id, body, internal, created_at) VALUES (?,?,?,?,?,?)',
    layout, 'vendor', design.id, 'העליתי גרסה ראשונה לעימוד, מחכה להערותיכם.', 0, ts
  );
  run(
    'INSERT INTO comments (task_id, author_type, author_id, body, internal, created_at) VALUES (?,?,?,?,?,?)',
    layout, 'user', manager, 'דיון פנימי: לבדוק אם התקציב מאפשר נייר כרומו.', 1, ts
  );

  run(
    'INSERT INTO templates (kind, name, payload, created_at) VALUES (?,?,?,?)',
    'task', 'בריף עיצובי לספק',
    JSON.stringify({ title: 'בריף עיצובי — ', priority: 'high', checklist: ['איסוף דרישות', 'ניסוח בריף', 'אישור תקציב', 'העברה לספק'] }),
    ts
  );
  run(
    'INSERT INTO templates (kind, name, payload, created_at) VALUES (?,?,?,?)',
    'project', 'פרויקט תערוכה',
    JSON.stringify({ name: 'תערוכה — ', tasks: ['אישור בריף עיצובי', 'תיאום לוגיסטי', 'הכנת חומרי שיווק', 'הדרכת צוות המכירות', 'סיכום והפקת לקחים'] }),
    ts
  );

  console.log('[משימון] נוצרו נתוני דמו התחלתיים.');
}

/**
 * המחלקה ותתי-המחלקות שלה, בכל עומק. מנהל של "הנדסה וביצוע" אחראי גם על
 * "אתר אלעד" שתחתיה, ולכן כל בדיקת היקף מחלקתי עוברת דרך הרשימה הזו ולא
 * דרך מזהה יחיד. ‎UNION‎ ולא ‎UNION ALL‎ — כך גם מעגל שנוצר בטעות במסד נעצר.
 */
function departmentSubtree(id) {
  if (!id) return [];
  return all(`WITH RECURSIVE sub(id) AS (
                SELECT ?
                UNION
                SELECT d.id FROM departments d JOIN sub ON d.parent_id = sub.id
              ) SELECT id FROM sub`, id).map((r) => r.id);
}

/** שם המחלקה עם שרשרת ההורים שלה: "הנדסה וביצוע › אתר אלעד" */
function departmentPath(id) {
  const names = [];
  const seen = new Set();
  for (let cur = id; cur && !seen.has(cur);) {
    seen.add(cur);
    const d = get('SELECT name, parent_id FROM departments WHERE id = ?', cur);
    if (!d) break;
    names.unshift(d.name);
    cur = d.parent_id;
  }
  return names.join(' › ');
}

/**
 * ברירת המחדל של מסך "בקרת משימות": פתוח למחלקת תכנון ולתתי-המחלקות שלה.
 * לפי השם ולא לפי מזהה — כך גם מחלקת תכנון שתוקם בעתיד מקבלת אותו.
 */
const TRACKER_DEFAULT_DEPT = /תכנון/;

function trackerDefault(departmentId) {
  return departmentPath(departmentId).split(' › ').some((n) => TRACKER_DEFAULT_DEPT.test(n));
}

/** האם המשתמש רואה את "בקרת משימות": בחירה מפורשת בתיק העובד, ובלעדיה — לפי המחלקה */
function trackerAccess(userId) {
  const u = get('SELECT tracker_access, department_id FROM users WHERE id = ?', userId);
  if (!u) return false;
  if (u.tracker_access !== null && u.tracker_access !== undefined) return Boolean(u.tracker_access);
  return trackerDefault(u.department_id);
}

module.exports = {
  departmentSubtree, departmentPath, trackerAccess, trackerDefault,
  db, DB_PATH, UPLOADS_DIR, ROOT, STORAGE,
  all, get, run,
  nowIso, hashPassword, verifyPassword, mailAutoOff,
  getSetting, setSetting, allSettings, systemSettings,
  userPrefs, setUserPref,
  audit, notify, onNotify, countsAsOpener,
  internalBoard, createVendorBoard, boardColumns, ensureBoardColumns,
  INTERNAL_COLUMNS, VENDOR_COLUMNS, DEFAULT_SETTINGS,
  bootstrap, seedDemoData, ensureFirstAdmin
};
