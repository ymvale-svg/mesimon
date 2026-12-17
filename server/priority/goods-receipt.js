'use strict';
/**
 * קבלת סחורה מהבוט — תעודת משלוח או חשבונית ← GR בפריוריטי.
 *
 * האפיון: "אפיון — סריקת מסמכי רכש לפריוריטי.md" (פיילוט: קבלת סחורה).
 *
 * העובד כותב או מקליט "קבלת סחורה" ושולח צילום. הבוט:
 *   1. קורא את המסמך (AI, ‎skills/goods-receipt.md‎).
 *   2. חברה לפי הח.פ. של הנמען — רק חברה שפתוחה ב-‎PRIORITY_COMPANIES‎.
 *   3. ספק — לפי ח.פ., אחרת לפי שם.            ← אישור חברה + ספק
 *   4. הזמנה — מספר PO מהמסמך, אחרת הזמנות פתוחות של הספק (ההתאמה המיטבית),
 *      אחרת "יש מספר הזמנה?" / קליטה לפי המסמך בלבד.
 *   5. השוואה שורה-שורה, וכתב יד לא ברור         ← "זה מה שהתקבל בפועל?"
 *   6. שורות בלי הזמנה: פריט בתיאור זהה, אחרת ‎000‎ + תת פרק      ← אישור
 *   7. פרויקט — מההזמנה; בלי הזמנה — הצעה מהמסמך       ← בחירה
 *   8. נספחים — תמונות נוספות, עד "סיום"
 *   9. קליטה כטיוטא, קריאה חזרה מפריוריטי, סיכום       ← "מאשר" / תיקון / ביטול
 *  10. "מאשר" ← GR סופי, ומספר ה-GR.
 *
 * הבוט אינו עושה דבר לבד: כל הכרעה מוצגת ומאושרת, והמעבר לסופי — רק ב"מאשר".
 * יתרה בהזמנה אינה נסגרת לעולם (הרכש סוגר ידנית). טיוטא שלא אושרה מתבטלת,
 * כי שורה מהזמנה מורידה את היתרה כבר בטיוטא.
 *
 * מצב השיחה נשמר בהגדרה ‎goods_receipt:<userId>‎, והקבצים — בתיקיית ההעלאות
 * עד סוף הקליטה.
 */
const { notOpening, isQuestion } = require('./opens-guard');
const MyDocs = require('./my-docs');
const fs = require('node:fs');
const Paths = require('../core').Paths;
const path = require('node:path');

const D = require('../core').Db;
const Claude = require('../integrations').Claude;
const WaUi = require('../whatsapp').WaUi;
const { BTN, labels, sameLabel } = WaUi;
const Prefs = require('./priority-prefs');
const FastMode = require('./fast-mode');
const Lists = require('./priority-lists');
const Access = require('./priority-access');
const Chain = require('./priority-chain');
const Parts = require('./pd-parts');
const BuyerNotices = require('./buyer-notices');
const SupReq = require('./supplier-request');
const Converse = require('./flow-converse');
const LineCmd = require('./line-commands');
const GrLines = require('./gr-lines');
const Ports = require('../core').Ports;
const GrStamp = require('./gr-stamp');
const Priority = require('../integrations').Priority;
const Settings = require('./priority-settings');
const WhatsApp = require('../integrations').Whatsapp;
const Mailer = require('../integrations').Mailer;
const { receiptPdf } = require('./gr-pdf');
const Auth = require('../core').Auth;
const P = require('../core').Permissions;

/*
 * הודעות לעובד — רק מה שהוא יכול לעשות. פרטים טכניים (שגיאת פריוריטי, הגדרות שרת)
 * אינם מוצגים לו: הם נרשמים ביומן הבוט (‎result‎) ונשלחים כהתראה למנהלי המערכת.
 */
function alertAdmins(user, s, title, details) {
  const body = [`עובד: ${user?.full_name ?? ''}`, s?.company ? `חברה: ${s.company}` : null, s?.docno ? `GR: ${s.docno}` : null,
    s?.doc?.doc_number ? `מסמך: ${s.doc.doc_number}${s.supplier ? ` של ${s.supplier.name}` : ''}` : null, ...details].filter(Boolean).join('\n');
  try {
    for (const u of D.all("SELECT id FROM users WHERE status = 'active' AND role IN ('superadmin','admin')")) {
      const actor = Auth.loadActor('user', u.id);
      if (actor && P.can(actor, 'manage_automations')) D.notify({ targetType: 'user', targetId: u.id, kind: 'ai', title: `📦 קבלת סחורה: ${title}`, body });
    }
  } catch (err) {
    console.error('[משימון] התראה למנהלים על קבלת סחורה:', err.message);
  }
}

const SKILL = Paths.skill('goods-receipt.md');
// ⚙️ ברירות המחדל לקליטה — ממסך ההגדרות (‎priority-settings.js‎, נפתחו לעריכה 07.12.26), לא קבועים בקוד
const Defs = () => Settings.defaults();
const defPay = () => Defs().payCode;
const noVat = () => Defs().noVatCode;
const mainWh = () => Defs().warehouse;
const ttlHours = () => Defs().draftTtlHours;
/** טיוטא שלא אושרה מתבטלת אחרי — "טיוטא שלא אושרה מתבטלת אחרי" במסך */
const ttl = () => ttlHours() * 60 * 60 * 1000;
const TZ = 'Asia/Jerusalem';
const FILES_DIR = () => path.join(D.UPLOADS_DIR, 'goods-receipt');

// גם "קבלות חורה" (התמלול) ו"קליטת תעודות" (סקירה 22.11: עובד כתב אותם, והבוט ענה "כתוב בדיוק 'קבלת סחורה'")
// וגם פועל: "קבל סחורה", "עכשיו לקלוט סחורה חדשה", "תקלוט את החשבונית" (סקירה 2.12: הבוט ענה "כתוב 'קבלת סחורה'").
// לא "לקבל סחורה" ("צריך לקבל סחורה מחר" — משפט, לא בקשה)
const TRIGGER = /קבל(?:ת|ות)\s*ס?חורה|קליט(?:ת|ה)\s+(?:ה)?(?:תעוד(?:ה|ות|ת)|סחורה|חשבוני(?:ת|ות))(?=[\s,.!?]|$)|(?:^|[\s,.])(?:קבל|קלוט|לקלוט|תקלוט|תקלטי|קלטי)\s+(?:את\s+)?(?:ה)?(?:סחורה|תעוד(?:ה|ות|ת)|חשבוני(?:ת|ות))(?=[\s,.!?]|$)/;
// "פריוריטי" לבד — תפריט: מה לעשות בפריוריטי (היום קבלת סחורה; בהמשך חשבוניות חלקיות ועוד)
const PRIORITY = /פריוריטי|פריורטי|פרויוריטי|(?:^|[\s,.])ריורטי(?=[\s,.!?]|$)|priority/i;
// שיחה פעילה — רק כל עוד העובד באמת עונה: 15 דקות מההודעה האחרונה (הוחלט 10.11.26; אותה הגדרה של שאר
// הבוט — ‎wa_question_ttl_min‎). אחרי זה הודעה חדשה מתחילה מההתחלה; רק לחיצה על כפתור (‎late‎) עוד עונה לשאלה
const idleMs = () => Math.max(1, Number(D.getSetting('wa_question_ttl_min', 15)) || 15) * 60 * 1000;
/**
 * ברירת המחדל (הגדרות הבוט): מעבר לנושא אחר *מבטל* את הקליטה — אין חזרה אליה, והבוט עושה מה שביקשו.
 * כבוי — הקליטה רק מושהית, ו"קבלת סחורה" ממשיך מאותה שאלה.
 */
const switchCancels = () => Boolean(D.getSetting('wa_topic_switch_cancels', true));
const DROPPED = 'ℹ️ קבלת הסחורה הקודמת בוטלה — עברתי לבקשה החדשה.';
const YES = /^(כן|נכון|מאשר|מאשרת|אשר|אישור|תקין|יאללה|אוקי|אוקיי|סבבה|ok|yes|👍|👌|✅|✔)([\s,.!]|$)/i;
// "מבוטל" / "מבטל" / "תבטל" — רק לבד (סקירה 2.12: "מבוטל" נקלט כשם חברה וכחיפוש מק"ט); "תבטל שורה 2" — לא ביטול של הכול
const CANCEL = /^(?:(?:ביטול|בטל|לבטל|עזוב|יציאה|stop)(?:[\s,.!]|$)|(?:מבוטל|מבוטלת|מבטל|מבטלת|תבטל|תבטלי)[\s,.!🗑️]*$)/iu;
/** "תוסיף בדו שיח: ...", "הערה: ...", "תרשום בהערות ...", "להכניס הערה ש...", "לציין בהערות ..." — הערה חופשית של המקבל לדו-שיח הפנימי, בכל שלב */
const NOTE_CMD = /^\s*(?:תוסיף|תוסיפי|הוסף|להוסיף|תרשום|תרשמי|לרשום|תכתוב|תכתבי|לכתוב|רשום|כתוב|תכניס|תכניסי|להכניס|הכנס|תציין|תצייני|לציין|ציין)?\s*(?:ל|ב)?\s*(?:דו["״]?\s*-?\s*ח?\s*שיח(?:\s*פנימי)?|הערה|הערות)\s*[,:\-–]?\s*([\s\S]+)$/;
/*
 * כפתורים לתשובה (וואטסאפ, עד 3). הכיתוב של כל כפתור הוא בדיוק המילה שהבוט מבין ("כן ✅", "מאשר ✅" — ✅ ירוק לאישור),
 * כך שלחיצה עובדת גם כשהיא חוזרת כטקסט רגיל. ‎[]‎ — בלי כפתורים (רשימות ממוספרות, שאלות פתוחות).
 */
/**
 * בחירה מרשימה — בכפתורים (לא במספרים): הכיתובים של עד 3 האפשרויות הראשונות נשמרים ב-‎s.choices‎, וכפתור שנלחץ
 * (או הכיתוב שלו) מתורגם ב-‎handle‎ למספר האפשרות — כך הקוד של כל שלב נשאר כמו שהוא. שאר האפשרויות — בשפה חופשית.
 */
function offer(s, names) {
  const list = labels(names.slice(0, 3));
  s.choices = { step: s.step, list };
  return list;
}
const bullet = (x) => `• ${x}`;

function buttonsFor(s) {
  if (!s) return [];
  if (s.confirmCancel) return [BTN.confirmCancel, BTN.backToDraft];
  if (s.confirmFinal) return [BTN.confirmFinal, BTN.backToDraft];
  if (s.talk) return s.talk.kind === 'confirm' ? [BTN.yes, BTN.no] : (s.talk.options ?? []).map((o) => o.btn);
  if (s.escape) return [GR_BACK_BTN, BTN.cancel];
  if (s.creditAsk) return [BTN.yes, BTN.no];
  if (s.pendingNew) return ['צרף כנספח', LATER_BTN, 'להתעלם ❌'];
  if (s.pendingList) return [BTN.yes, BTN.no];
  if (s.step === 'supplier') return supplierButtons(s);
  if (s.choices?.step === s.step && s.choices.list?.length) return s.choices.list;
  switch (s.step) {
    case 'menu': return menuOf(s.allow).buttons;
    case 'fast_offer': return [...FastMode.BUTTONS];
    case 'project': return s.projectPending ? [BTN.yes, BTN.no] : [];
    case 'offer': case 'doctype': return [BTN.yes, BTN.no];
    case 'doc': return s.files?.[0] ? ['נסה שוב 🔄', BTN.cancel] : [BTN.cancel];
    case 'project': return s.projectPending ? [BTN.yes] : [];
    case 'header': return [BTN.yes, s.noVat ? 'עם מע"מ' : 'ללא מע"מ', BTN.cancel];
    case 'order': return ['בלי הזמנה ❌', BTN.cancel];
    case 'lines': return [BTN.yes, BTN.cancel];
    case 'parts': return [BTN.yes, 'כללי'];
    case 'parts_build': return [BTN.yes, BTN.no];
    case 'part_alias': return [BTN.yes, BTN.no];
    case 'shortage': return [BTN.yes, BTN.no];
    case 'files': return s.fast ? [FastMode.BTN_OPEN, BTN.cancel] : [BTN.done];
    case 'supplier_docs': return [SEND_SUP_BTN, BTN.cancel];
    case 'review': return s.fast ? [BTN.done, BTN.cancel] : [BTN.approve, BTN.cancel];
    default: return [];
  }
}

/** "ספק …", "שם ספק: …", "הספק הוא …", "ספק אחר" — ‎[1]‎ השם או המספר */
const SUPPLIER_CMD = /^\s*(?:שם\s*(?:ה)?ספק|(?:ה)?ספק(?:\s+(?:הוא|זה|נכון|אחר))?|לשנות\s*ספק|תשנה\s*ספק|ספק\s*שגוי)(?=[\s:\-–]|$)\s*[:\-–]?\s*([\s\S]*)$/;
// "מס' ספק 603143" / "ספק מס׳ 603143" — מספר הספק (סקירה 23.11: חופש כשם)
const SUPPLIER_NO = /^(?:מס(?:פר|'|׳)?\.?\s*(?:ה)?ספק|מס(?:פר|'|׳)?\.?)?\s*[:\-–]?\s*(\d{3,})\s*$/;
/** התשובה לשאלת הספק — רק השם או המספר ("ספק …", "שם ספק: …", "מס' ספק …") */
function supplierAnswer(text) {
  let t = String(text ?? '').trim();
  const smc = t.match(SUPPLIER_CMD);
  if (smc && smc[1].trim()) t = smc[1].replace(/\s+/g, ' ').trim();
  return t.match(SUPPLIER_NO)?.[1] ?? t;
}
/*
 * 🆕 ספק שאינו בפריוריטי — בקשה לרכש לפתוח אותו (‎supplier-request.js‎, הוחלט 09.12.26). בשאלת הספק: שני הספקים הקרובים
 * ככפתורים, והשלישי *ספק חדש — לרכש*; אין אף התאמה — הוא הראשון. גם בשפה חופשית: "ספק חדש", "לפתוח ספק", "אין ספק כזה".
 */
const NEW_SUP_BTN = 'ספק חדש — לרכש 🆕';
const SEND_SUP_BTN = 'שלח לרכש 📨';
const NEW_SUPPLIER = /^(?:🆕\s*)?(?:(?:ה)?ספק\s*חדש|(?:ל|ת)?פתו?ח\s*(?:את\s*)?(?:ה)?ספק|פתיחת\s*(?:ה)?ספק|אין\s*(?:לנו\s*|לו\s*)?(?:ספק\s*(?:כזה|כזה\s*בפריוריטי|חתום)|חתום)|(?:ה)?ספק\s*(?:לא|אינו)\s*(?:קיים|פתוח|חתום))/;
const isNewSupplier = (t) => NEW_SUPPLIER.test(String(t ?? '').trim()) || sameLabel(t, NEW_SUP_BTN);
/** הכפתורים בשאלת הספק: עד שני ספקים, ו"ספק חדש — לרכש"; בלי ספקים — "ספק חדש" וביטול */
function supplierButtons(s) {
  const names = s.choices?.step === 'supplier' ? (s.choices.list ?? []).slice(0, 2) : [];
  return names.length ? [...names, NEW_SUP_BTN] : [NEW_SUP_BTN, BTN.cancel];
}
const DONE_FILES = /^(סיום|סיימתי|זהו|אין|אין נספחים|בלי נספחים|המשך)([\s,.!]|$)/;
const NO_ORDER = /^(בלי הזמנה|אין הזמנה|ללא הזמנה|לפי המסמך|אין|בלי|לא)([\s,.!]|$)/;

// ---------------------------------------------------------------------------
// מצב
// ---------------------------------------------------------------------------

const key = (userId) => `goods_receipt:${userId}`;
const doneKey = (userId) => `goods_receipt_done:${userId}`;

/*
 * העדפות המשתמש (משתמש משימון), לכל חברה בנפרד: הפרויקט והמחסן שבחר בפעם האחרונה — ברירת המחדל בפעם הבאה.
 * משותף לכל הזרימות של פריוריטי (‎priority-prefs.js‎). נשמר כשהטיוטא נפתחת.
 */
const prefsOf = (userId, company) => Prefs.of(userId, company);
function rememberPrefs(userId, s) {
  if (!userId || !s.company || !s.project?.code) return;
  Prefs.remember(userId, { company: s.company, project: s.project, warehouse: s.warehouse });
}
/** GR שהפך לסופי בבוט ב-15 הדקות האחרונות (‎null‎ — אין) */
function lastFinal(userId) {
  try {
    const row = D.get('SELECT value FROM settings WHERE key = ?', doneKey(userId));
    const v = row ? JSON.parse(row.value) : null;
    return v && Date.now() - v.at < 15 * 60 * 1000 ? v : null;
  } catch { return null; }
}
/** 👎 מיד אחרי אישור סופי — הבוט מטפל בו (ולא העוזר הכללי) */
/** "בטל את מה שאישרתי": 👎, או ביטול (גם כפתור "ביטול 🗑️" ישן שנלחץ אחרי האישור) */
const UNDO_FINAL = (text) => { const t = String(text ?? '').replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F]/gu, '').trim(); return /^👎+$/u.test(t) || /^(?:(?:נא|בבקשה|צריך|אפשר)\s+)?(ביטול|בטל|לבטל|תבטל|תבטלי|🗑)([\s,.!🗑]|$)/u.test(t); };
const wantsUndoFinal = (userId, text) => UNDO_FINAL(text) && Boolean(lastFinal(userId));
function load(userId) {
  const s = D.getSetting(key(userId), null);
  if (!s || typeof s !== 'object' || !s.step) return null;
  return s;
}
function save(userId, s) { D.setSetting(key(userId), { ...s, at: Date.now() }); }
function clear(userId, s) {
  for (const f of [...(s?.files ?? []), ...(s?.supDocs ?? [])]) { try { fs.unlinkSync(f.path); } catch { /* כבר נמחק */ } }
  D.run('DELETE FROM settings WHERE key = ?', key(userId));
}
/** הקליטה יורדת מהשיחה, והקבצים נשארים — הם שמורים בבקשה לרכש לפתוח ספק, להמשך */
function forget(userId) { D.run('DELETE FROM settings WHERE key = ?', key(userId)); }
const fresh = (s) => s && Date.now() - (s.at ?? 0) < ttl();

/**
 * העובד באמצע שיחה עם קבלת הסחורה — ההודעה הבאה שלו הולכת אליה.
 * רק כשהשיחה טרייה (‎IDLE‎) ולא הושהתה. קליטה שנשכחה אינה "בולעת" הודעות: ברירת המחדל היא משימות.
 */
const active = (userId, late = false) => {
  const s = load(userId);
  return Boolean(fresh(s) && !s.paused && (Date.now() - (s.at ?? 0) < idleMs() || (late && s.step !== 'menu')));
};
/** יש קליטה פתוחה (גם מושהית) — לתזכורת ולהמשך ב"קבלת סחורה" */
const pending = (userId) => Boolean(fresh(load(userId)));
/**
 * 🔒 המסמך שהקליטה עליו עכשיו (מספר ה-GR, ולפני הטיוטא — מתי התחילה), ‎null‎ — אין / תפריט. נרשם עם הכפתורים
 * (‎WaQuestions‎), וכפתור או תגובה על הודעה של מסמך אחר — "השאלה כבר לא פתוחה" (#171)
 */
/*
 * 🚫 מק"ט שפריוריטי דחה בפרויקט מסוים (למשל תת פרק שלא במהדורת התכנון של הפרויקט) — נזכר לפי חברה ופרויקט, ובקליטה
 * הבאה השורה נקלטת ישר על הקידוד שעבד (רעיון מסקירה 24.11: אותו מק"ט "כמו בקליטות קודמות" נדחה 4 פעמים ברצף).
 * נשכח אחרי 30 יום — אולי סידרו את הפרויקט בינתיים.
 */
const REJECT_MS = 30 * 86400000;
const rejectKey = (c, project) => `gr_rejected_part:${c}:${project}`;
function rejectedPart(c, project, code) {
  if (!project || !code) return null;
  const hit = D.getSetting(rejectKey(c, project), null)?.[code];
  return hit && Date.now() - Date.parse(hit.at) < REJECT_MS ? hit : null;
}
function rememberRejected(c, project, code, used, why) {
  if (!project || !code) return;
  const all = D.getSetting(rejectKey(c, project), null) ?? {};
  all[code] = { at: new Date().toISOString(), chapter: used.chapter, chapterDes: used.chapterDes ?? '', topic: used.topic, topicDes: used.topicDes ?? '', why: String(why ?? '').slice(0, 300) };
  D.setSetting(rejectKey(c, project), all);
}
const docId = (userId) => { const s = load(userId); return fresh(s) && s.step !== 'menu' ? String(s.docno || s.startedAt || '') || null : null; };
/** 🔒 החברה של המסמך שהשאלה עליו — נשמרת בכפתור, כי מספרי GR רצים בנפרד בכל חברה (סריקת אבטחה 01.12.26) */
const docCompany = (userId) => { const s = load(userId); return fresh(s) && s.step !== 'menu' ? s.company || null : null; };
/**
 * הודעה שנכנסת לפריוריטי — רק במפורש: "קבלת סחורה", "פריוריטי",
 * או קובץ בלי טקסט (הבוט אינו מטפל בקבצים אחרת, ושואל קודם).
 */
// בקשה אחרת או שאלה שמזכירה את פריוריטי ("שלח מייל ל… בעניין פריוריטי") — לא פותחת (‎opens-guard.js‎)
const RETURN_TO_RECEIPT = /^(?:(?:טוב|אוקיי|רגע|אז|עכשיו|בוא(?:ו|י)?)[\s,.]+)*(?:נחזור|תחזור|לחזור|נמשיך|תמשיך)\s+ל?קבלת סחורה(?:\s+שהתחלנו)?[.!?]*$/u;
const opens = (text, file) => ((isTrigger(text) || isPriority(text)) && !notOpening(text)) || RETURN_TO_RECEIPT.test(String(text ?? '').trim()) || Boolean(file && !String(text ?? '').trim());
const isTrigger = (text) => TRIGGER.test(String(text ?? ''));
const isPriority = (text) => PRIORITY.test(String(text ?? ''));
/** תשובה לשאלה של קבלת הסחורה קצרה. משפט ארוך שלא התאים לשלב — כנראה בקשה אחרת (משימה) */
const looksUnrelated = (t) => String(t ?? '').trim().split(/\s+/).filter(Boolean).length >= 6;
// כיתוב של כפתור של הבוט (תפריט, ‎BTN‎…) או שם של זרימה — לא תשובה בשפה חופשית לשאלה שמחכה לשם (ספק וכו')
const FLOW_NAME = /^(?:📦\s*|🛒\s*)?(?:קבלת\s+סחורה|דרישת\s+רכש)(?:\s*[📦🛒])?$/u;
const isFlowLabel = (t) => FLOW_NAME.test(String(t ?? '').trim()) || WaUi.isBotLabel(t);

/** ההודעה אינה לקבלת הסחורה — משהים אותה, והבוט הרגיל מטפל בהודעה */
function pass(s, why) {
  return { s: { ...s, paused: true, pauseNoted: false }, pass: true, replies: [], status: 'ok', result: `לא לקבלת סחורה: ${why}` };
}

/**
 * הודעה רגילה כשיש קליטה פתוחה שאינה פעילה (אחרי הפסקה) — לפי ההגדרה:
 * מבטלים אותה (כולל הטיוטא בפריוריטי) ומחזירים שורת הודעה, או משאירים מושהית.
 */
async function abandon(user) {
  const s = load(user.id);
  if (!fresh(s) || !switchCancels()) return '';
  // פגה אחרי 15 דקות בלי תשובה — יורדת בשקט; מודיעים רק כשבוטלה טיוטא שכבר נכתבה לפריוריטי
  const expired = !s.paused && Date.now() - (s.at ?? 0) >= idleMs();
  await cancel(user, s);
  if (expired && !s.docno) return '';
  return ['menu', 'offer'].includes(s.step) ? '' : DROPPED;
}

/** תזכורת חד-פעמית, אחרי תשובה רגילה, שיש קבלת סחורה מושהית (כשמעבר נושא אינו מבטל) */
function pausedNote(userId) {
  const s = load(userId);
  if (!fresh(s) || s.pauseNoted || ['menu', 'offer'].includes(s.step)) return '';
  if (!s.paused && Date.now() - (s.at ?? 0) < idleMs()) return '';
  D.setSetting(key(userId), { ...s, paused: true, pauseNoted: true });
  return '📦 _יש לך קבלת סחורה פתוחה. להמשך — *קבלת סחורה*, לביטול — *ביטול קבלת סחורה*._';
}

// ---------------------------------------------------------------------------
// עזרים
// ---------------------------------------------------------------------------

const money = (n) => Number(n ?? 0).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtyText = (n) => Number(n ?? 0).toLocaleString('he-IL', { maximumFractionDigits: 3 });
const ymdHe = (d) => (d ? String(d).slice(0, 10).split('-').reverse().join('.') : '');
const nowHe = () => new Date().toLocaleString('he-IL', { timeZone: TZ, day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
const numberIn = (t) => { const m = String(t).match(/\d+/); return m ? Number(m[0]) : null; };
const companyLine = (s) => {
  const c = Priority.companyOf(s.company);
  return Priority.isTest(s.company)
    ? `🧪 *${s.company}* — סביבת בדיקה (${c.name.replace(/ — .*/, '')}). לא נרשם בהנהלת החשבונות`
    : `🏢 *${c.name}* (${s.company}) — *סביבת אמת*${s.companyHow === 'name' ? ' · זוהתה לפי שם הנמען' : s.companyHow === 'id' ? ' · זוהתה לפי מספר במסמך' : ''}`;
};

/** החברה של המסמך: ח.פ. הנמען, כל מספר אחר שבמסמך, או שם הנמען (‎Priority.resolveCompany‎) */
const companyMatch = (d) => Priority.resolveCompany(d?.recipient_vat, { ids: d?.other_ids ?? [], name: d?.recipient_name ?? '' });

/** הקובץ כמו שהגיע מוואטסאפ (הכתובת והשם) — כדי שיהיה אפשר להעביר אותו הלאה אם ההצעה יורדת */
const srcOf = (file) => (file?.url ? { url: file.url, mime: file.mime || '', name: file.name || '' } : null);

async function saveFile(userId, file, label) {
  const buf = file.buf ?? await WhatsApp.download(file.url);
  fs.mkdirSync(FILES_DIR(), { recursive: true });
  const mime = file.mime || 'image/jpeg';
  const ext = mime.includes('pdf') ? 'pdf' : mime.includes('png') ? 'png' : 'jpg';
  const p = path.join(FILES_DIR(), `u${userId}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.${ext}`);
  fs.writeFileSync(p, buf);
  return { path: p, mime, label };
}

// ---------------------------------------------------------------------------
// AI
// ---------------------------------------------------------------------------

const str = { type: 'string' };
const num = { type: 'number' };
const EXTRACT_SCHEMA = {
  type: 'object',
  properties: {
    doc_type: { type: 'string', enum: ['delivery_note', 'invoice', 'payment', 'other'] },
    doc_label: str,
    recipient_name: str, recipient_vat: str, other_ids: { type: 'array', items: str },
    supplier_name: str, supplier_vat: str,
    doc_number: str, po_number: str, supplier_order_ref: str,
    date: str, doc_date: str, delivery_place: str, project_hint: str,
    purchase_type: { type: 'string', enum: ['site', 'office', 'unknown'] },
    lines: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          description: str, supplier_code: str, qty: num, unit: str,
          unit_price: num, discount_pct: num, line_total: num,
          handwritten: str, unclear: { type: 'boolean' }, options: { type: 'array', items: num }
        },
        required: ['description', 'supplier_code', 'qty', 'unit', 'unit_price', 'discount_pct', 'line_total', 'handwritten', 'unclear', 'options'],
        additionalProperties: false
      }
    },
    totals: {
      type: 'object',
      properties: { subtotal: num, doc_discount_pct: num, doc_discount: num, before_vat: num, vat: num, total: num },
      required: ['subtotal', 'doc_discount_pct', 'doc_discount', 'before_vat', 'vat', 'total'],
      additionalProperties: false
    },
    // 🏷️ איפה לכתוב את מספר ה-GR על המסמך (‎gr-stamp.js‎): אזור לבן וריק בעמוד הראשון, עדיף בצד שמאל
    blank_area: {
      type: 'object',
      description: 'אזור לבן וריק לגמרי (בלי טקסט, קווים או חותמות) בעמוד הראשון, לפחות 20% מהרוחב ו-6% מהגובה, עדיף בצד שמאל של הדף. קואורדינטות יחסיות 0–1 מהפינה השמאלית העליונה. אין — הכל 0',
      properties: { x: num, y: num, w: num, h: num },
      required: ['x', 'y', 'w', 'h'],
      additionalProperties: false
    },
    warnings: { type: 'array', items: str }
  },
  required: ['doc_type', 'doc_label', 'recipient_name', 'recipient_vat', 'other_ids', 'supplier_name', 'supplier_vat', 'doc_number', 'po_number', 'supplier_order_ref',
    'date', 'doc_date', 'delivery_place', 'project_hint', 'purchase_type', 'lines', 'totals', 'blank_area', 'warnings'],
  additionalProperties: false
};
const MATCH_SCHEMA = {
  type: 'object',
  properties: {
    best_order: str,
    matches: {
      type: 'array',
      items: {
        type: 'object',
        properties: { doc_line: { type: 'integer' }, order: str, line: { type: 'integer' }, confidence: { type: 'string', enum: ['high', 'low'] } },
        required: ['doc_line', 'order', 'line', 'confidence'],
        additionalProperties: false
      }
    }
  },
  required: ['best_order', 'matches'],
  additionalProperties: false
};
const CLASSIFY_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: ['attachment', 'new_document'] },
    doc_type: { type: 'string', enum: ['delivery_note', 'invoice', 'payment', 'other'] },
    doc_number: str, supplier_name: str
  },
  required: ['kind', 'doc_type', 'doc_number', 'supplier_name'],
  additionalProperties: false
};
const PARTS_SCHEMA = {
  type: 'object',
  properties: { codes: { type: 'array', items: str }, note: str },
  required: ['codes', 'note'],
  additionalProperties: false
};
const TERMS_SCHEMA = {
  type: 'object',
  properties: { terms: { type: 'array', items: str } },
  required: ['terms'],
  additionalProperties: false
};
const PROJECT_SCHEMA = {
  type: 'object',
  properties: { codes: { type: 'array', items: str }, question: str, unrelated: { type: 'boolean' } },
  required: ['codes', 'question', 'unrelated'],
  additionalProperties: false
};
const REPLY_SCHEMA = {
  type: 'object',
  properties: {
    action: { type: 'string', enum: ['confirm', 'cancel', 'update', 'rename', 'add', 'photo', 'answer', 'unclear', 'unrelated'] },
    renames: {
      type: 'array',
      items: { type: 'object', properties: { line: { type: 'integer' }, description: str }, required: ['line', 'description'], additionalProperties: false }
    },
    updates: {
      type: 'array',
      items: { type: 'object', properties: { line: { type: 'integer' }, qty: num }, required: ['line', 'qty'], additionalProperties: false }
    },
    adds: {
      type: 'array',
      items: { type: 'object', properties: { description: str, qty: num, unit: str, unit_price: num }, required: ['description', 'qty', 'unit', 'unit_price'], additionalProperties: false }
    },
    note: str, choice: str, question: str
  },
  required: ['action', 'updates', 'renames', 'adds', 'note', 'choice', 'question'],
  additionalProperties: false
};

const skill = () => fs.readFileSync(SKILL, 'utf8');

/** ניתן להחלפה בבדיקות — ‎_set({ extract, match, reply })‎ */
/*
 * הקובץ לקריאה ב-AI. תמונה גדולה מהמגבלה של תמונה (5MB אחרי base64 — צילום HD מוואטסאפ) נעטפת ב-PDF של עמוד
 * אחד (JPEG כמו שהוא, בלי הקטנה ובלי איבוד איכות), כי המגבלה של מסמך גבוהה בהרבה.
 */
/** שגיאה של שירות ה-AI עצמו (קרדיט, הרשאה, עומס, חיבור) — ולא של הקובץ */
const isServiceError = (err) => /credit|billing|balance|quota|rate.?limit|overloaded|ANTHROPIC_API_KEY|אין חיבור לשירות|authentication|permission/i.test(String(err?.message ?? ''))
  || [401, 402, 403, 429, 500, 502, 503, 529].includes(Number(err?.status));

const IMAGE_MAX = 3.6 * 1024 * 1024;
function fileBlock(file) {
  const buf = fs.readFileSync(file.path);
  if (file.mime.includes('pdf')) return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: buf.toString('base64') } };
  const jpeg = buf[0] === 0xff && buf[1] === 0xd8;
  if (buf.length > IMAGE_MAX && jpeg) {
    const pdf = jpegToPdf(buf);
    if (pdf) return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdf.toString('base64') } };
  }
  return { type: 'image', source: { type: 'base64', media_type: file.mime.includes('png') ? 'image/png' : 'image/jpeg', data: buf.toString('base64') } };
}

/** JPEG ← PDF של עמוד אחד בגודל התמונה (‎DCTDecode‎ — הקובץ עצמו, בלי פענוח). ‎null‎ — לא נמצאו מידות */
function jpegToPdf(jpg) {
  let w = 0, h = 0, comps = 3;
  for (let i = 2; i < jpg.length - 9;) {
    if (jpg[i] !== 0xff) { i++; continue; }
    const m = jpg[i + 1];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) { h = jpg.readUInt16BE(i + 5); w = jpg.readUInt16BE(i + 7); comps = jpg[i + 9]; break; }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
    i += 2 + jpg.readUInt16BE(i + 2);
  }
  if (!w || !h) return null;
  const scale = Math.min(1, 1440 / Math.max(w, h));   // עמוד עד 20 אינץ' — התמונה עצמה ברזולוציה המלאה
  const pw = Math.round(w * scale), ph = Math.round(h * scale);
  const cs = comps === 1 ? '/DeviceGray' : comps === 4 ? '/DeviceCMYK' : '/DeviceRGB';
  const content = `q ${pw} 0 0 ${ph} 0 0 cm /Im0 Do Q`;
  const parts = [];
  const offsets = [];
  let len = 0;
  const push = (x) => { const b = Buffer.isBuffer(x) ? x : Buffer.from(x, 'latin1'); parts.push(b); len += b.length; };
  const obj = (n, body) => { offsets[n] = len; push(`${n} 0 obj\n`); body(); push('\nendobj\n'); };
  push('%PDF-1.4\n%\xff\xff\xff\xff\n');
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'));
  obj(3, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pw} ${ph}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`));
  obj(4, () => { push(`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace ${cs} /BitsPerComponent 8 /Filter /DCTDecode${comps === 4 ? ' /Decode [1 0 1 0 1 0 1 0]' : ''} /Length ${jpg.length} >>\nstream\n`); push(jpg); push('\nendstream'); });
  obj(5, () => push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`));
  const xref = len;
  push(`xref\n0 6\n0000000000 65535 f \n${[1, 2, 3, 4, 5].map((n) => `${String(offsets[n]).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}

const ai = {
  async extract(file) {
    const block = fileBlock(file);
    const first = await Claude.json({ feature: 'priority.goods', system: skill(), content: [block, { type: 'text', text: 'task: extract' }], schema: EXTRACT_SCHEMA, effort: 'high', live: true });
    // בדיקה עצמית: סכום השורות לא תואם לסה"כ השורות במסמך — קוראים שוב את הטבלה, שורה אחרי שורה
    const want = Number(first.totals?.subtotal || (Number(first.totals?.before_vat || 0) + Number(first.totals?.doc_discount || 0)) || 0);
    const gap = (d) => Math.abs(lineSum(d.lines) - want);
    if (!(want > 0) || !(first.lines ?? []).length || gap(first) <= 1) return first;
    const again = await Claude.json({ feature: 'priority.goods', system: skill(), schema: EXTRACT_SCHEMA, effort: 'high', live: true, content: [block, { type: 'text', text: [
      'task: extract',
      `בדיקה: סכום השורות שקראת (${lineSum(first.lines)}) אינו תואם לסה"כ השורות במסמך (${want}). קראת ${first.lines.length} שורות.`,
      'קרא שוב את כל טבלת השורות, שורה אחרי שורה: גם שורות דומות זו לזו, שורות עם אותו מק"ט, שורות שנמשכות על שתי שורות טקסט, ושורות בסוף הטבלה. בדוק כמות × מחיר = סכום בכל שורה.'
    ].join('\n') }] }).catch(() => null);
    return again && (again.lines ?? []).length && gap(again) < gap(first) ? again : first;
  },
  async match(docLines, orders) {
    const text = JSON.stringify({
      task: 'match',
      doc_lines: docLines.map((l, i) => ({ doc_line: i + 1, description: l.description, supplier_code: l.supplier_code, qty: l.qty, unit: l.unit, unit_price: l.unit_price })),
      open_order_lines: orders.flatMap((o) => o.lines.map((l) => ({ order: o.ORDNAME, line: l.LINE, part: l.PARTNAME, description: l.PDES, balance: l.TBALANCE, unit: l.TUNITNAME, price: l.PRICE })))
    });
    return Claude.json({ feature: 'priority.goods', system: skill(), content: [{ type: 'text', text }], schema: MATCH_SCHEMA, effort: 'medium', live: true });
  },
  async classify(current, file) {
    const block = fileBlock(file);
    return Claude.json({ feature: 'priority.goods', system: skill(), content: [block, { type: 'text', text: JSON.stringify({ task: 'classify', current }) }], schema: CLASSIFY_SCHEMA, effort: 'low', live: true });
  },
  async partTerms(text, line) {
    const content = JSON.stringify({ task: 'part_terms', text, line });
    return Claude.json({ feature: 'priority.goods', system: skill(), content: [{ type: 'text', text: content }], schema: TERMS_SCHEMA, effort: 'low', live: true });
  },
  async parts(text, line, candidates) {
    const content = JSON.stringify({ task: 'parts', text, line, candidates: candidates.map((c) => ({ code: c.PARTNAME, description: c.PARTDES, chapter: c.BUD_SUBCHAPTERDES ?? '', resource: c.BUD_SUBTOPICDES ?? '' })) });
    return Claude.json({ feature: 'priority.goods', system: skill(), content: [{ type: 'text', text: content }], schema: PARTS_SCHEMA, effort: 'low', live: true });
  },
  async project(projects, text) {
    const content = JSON.stringify({ task: 'project', text, projects: projects.map((p) => ({ code: p.code, name: p.des, aliases: p.alias ?? '' })) });
    return Claude.json({ feature: 'priority.goods', system: skill(), content: [{ type: 'text', text: content }], schema: PROJECT_SCHEMA, effort: 'low', live: true });
  },
  async reply(shown, text) {
    return Claude.json({ feature: 'priority.goods', system: skill(), content: [{ type: 'text', text: JSON.stringify({ task: 'reply', shown, text }) }], schema: REPLY_SCHEMA, effort: 'low', live: true });
  }
};

// ---------------------------------------------------------------------------
// פרויקטים — כינויים (מהסקיל) וחיפוש בשפה חופשית
// ---------------------------------------------------------------------------

/** "## כינויים לפרויקטים" בסקיל: ‎- מילים מהשם = כינויים‎ */
function projectAliases() {
  const text = skill();
  const at = text.indexOf('### כינויים לפרויקטים');
  if (at < 0) return [];
  const block = text.slice(at).split(/\n(?=---|## )/)[0];
  return block.split('\n').map((l) => l.match(/^-\s*(.+?)\s*=\s*(.+)$/)).filter(Boolean).map((m) => ({ key: m[1], add: m[2].replace(/,/g, ' ') }));
}

/** הפרויקטים של החברה (מהרשימה השמורה, ‎priority-lists.js‎), עם הכינויים. ‎fresh‎ — פרויקט שלא נמצא: מפריוריטי עכשיו */
async function projectsOf(company, { fresh = false } = {}) {
  const list = ((await (fresh ? Lists.freshProjects(company) : Lists.projects(company))) ?? []).map((p) => ({ ...p }));
  for (const a of projectAliases()) {
    for (const p of Priority.matchProjects(list, a.key, { all: true })) {
      const orig = list.find((x) => x.code === p.code);
      orig.alias = `${orig.alias ?? ''} ${a.add}`.trim();
    }
  }
  return list;
}

/** פרויקטים לפי טקסט חופשי: קודם הקוד (כל המילים), ואם לא — ה-AI מול הרשימה */
async function findProjects(all, text, { strict = true } = {}) {
  let list = Priority.matchProjects(all, text, { all: true });
  if (!strict && !list.length) {
    const any = Priority.matchProjects(all, text);
    const top = any.length ? any.filter((p) => p.score === any[0].score) : [];
    list = top;
  }
  if (list.length) return { list, by: 'code' };
  if (!Claude.isEnabled() || !String(text ?? '').trim()) return { list: [], by: null };
  try {
    const out = await ai.project(all, text);
    const codes = (out.codes ?? []).filter((c, i, arr) => arr.indexOf(c) === i);
    return { list: codes.map((c) => all.find((p) => p.code === c)).filter(Boolean).slice(0, 6), by: 'ai', question: out.question, unrelated: Boolean(out.unrelated) };
  } catch (err) {
    console.error('[משימון] התאמת פרויקט ב-AI:', err.message);
    return { list: [], by: null };
  }
}

// ---------------------------------------------------------------------------
// תצוגה
// ---------------------------------------------------------------------------

/** שורת הנחה או זיכוי במסמך ("הנחת לקוח קבוע", כמות או מחיר במינוס) — נקלטת כמו שהיא, ומפחיתה את הסכום */
const isCredit = (l) => Number(l.qty) < 0 || Number(l.price ?? l.unit_price) < 0;
/** קבלה מול הזמנה: שורות בתעודה שאין להן שורה בהזמנה (בלי שורות הנחה) — נקלטות ומסומנות לרכש (‎buyer-notices.js‎) */
/** 📧 חוסר / פגם: שורות שבהן המקבל תיקן את הכמות כלפי מטה מול התעודה (‎buyer-notices.js‎, ב2) */
// ---------------------------------------------------------------------------
// 🧾 חשבונית זיכוי של ספק (סקירה 3.12.26) — לא נקלטת כקבלת סחורה: עוברת לכספים
// ---------------------------------------------------------------------------

/** "חשבון זיכוי", "זו חשבונית זיכוי", "זיכוי" — הודעה קצרה על המסמך (לא "שורה 3 זיכוי", לא משפט ארוך) */
const CREDIT_WORD = /^(?:זה|זו|זאת|הוא|היא|המסמך|המסמך הבא|הבא|הבאה|האחרון|האחרונה)?\s*(?:(?:ה)?(?:חשבו(?:ן|נית)(?:\s*מס)?|תעוד(?:ה|ת)|מסמך)\s+)?(?:של\s+)?(?:ה)?זיכוי[\s,.!?]*$/;
const isCreditWord = (t) => CREDIT_WORD.test(String(t ?? '').trim());
/** המסמך שנקרא הוא חשבונית זיכוי: כתוב עליו "זיכוי" / credit, או שהסכום הכולל במינוס */
function isCreditDoc(doc) {
  if (!doc) return false;
  if (/זיכוי|credit/i.test(`${doc.doc_label ?? ''}`)) return true;
  const total = Number(doc.totals?.total ?? doc.totals?.before_vat);
  if (Number.isFinite(total) && total < 0) return true;
  const lines = doc.lines ?? [];
  return lines.length > 0 && lines.every((l) => Number(l.line_total ?? Number(l.qty) * Number(l.unit_price)) < 0);
}
function creditQuestion(s) {
  const what = s.doc?.doc_number ? ` (${docName(s.doc, true)} ${s.doc.doc_number}${s.doc.supplier_name ? ` של ${s.doc.supplier_name}` : ''})` : '';
  return [`🧾 *חשבונית זיכוי?*${what}`,
    `*כן* 👍 — לא אקלוט אותה כקבלת סחורה, ואעביר אותה לכספים${s.docno ? ` (הטיוטא ${s.docno} תבוטל)` : ''}.`,
    '*לא* 👎 — ממשיכים כקבלה רגילה.'].join('\n');
}

/**
 * מעביר חשבונית זיכוי לכספים: מייל לתיבת החשבוניות (הגדרות פריוריטי ← תזכורת חשבוניות), עם המסמך; התראה במשימון
 * לעובדי מחלקת הכספים. אין לאן — התראה למנהלי המערכת. מחזיר למי עבר, במילים לעובד.
 */
async function forwardCredit(user, s, file, doc) {
  const sup = doc?.supplier_name || s.supplier?.name || '';
  const no = doc?.doc_number ?? '';
  const title = `🧾 חשבונית זיכוי מהשטח${sup ? ` — ${sup}` : ''}${no ? ` ${no}` : ''}`;
  const body = [`${user?.full_name ?? 'עובד'} שלח בבוט חשבונית זיכוי של ספק. היא לא נקלטה כקבלת סחורה בפריוריטי — לטיפול בכספים.`,
    sup ? `ספק: ${sup}` : null, no ? `מספר: ${no}` : null, doc?.doc_date || doc?.date ? `תאריך: ${doc.doc_date || doc.date}` : null].filter(Boolean).join('\n');
  let mailed = false;
  const box = String(Defs().invoiceNag?.mailbox ?? '').trim();
  if (box && file?.path && Mailer.isEnabled()) {
    try {
      const ext = String(file.mime ?? '').includes('pdf') ? 'pdf' : String(file.mime ?? '').includes('png') ? 'png' : 'jpg';
      await Mailer.send({ to: box, subject: title.replace(/^🧾\s*/, ''), text: body, attachments: [{ buf: fs.readFileSync(file.path), fileName: `זיכוי${no ? ` ${no}` : ''}.${ext}`, mime: file.mime || 'image/jpeg' }] });
      mailed = true;
    } catch (err) {
      console.error('[משימון] חשבונית זיכוי — מייל לכספים:', err.message);
    }
  }
  let notified = 0;
  try {
    for (const u of D.all("SELECT id FROM users WHERE status = 'active' AND role <> 'vendor'")) {
      if (!Access.isFinance(u.id)) continue;
      D.notify({ targetType: 'user', targetId: u.id, kind: 'ai', title, body: mailed ? `${body}\nהמסמך נשלח לתיבת החשבוניות.` : body });
      notified += 1;
    }
  } catch (err) {
    console.error('[משימון] חשבונית זיכוי — התראה לכספים:', err.message);
  }
  if (!mailed && !notified) {
    alertAdmins(user, s, 'חשבונית זיכוי — אין למי להעביר', [body, 'אין תיבת חשבוניות בהגדרות פריוריטי ואין עובדים במחלקת הכספים — להעביר ידנית.']);
    return { to: 'מנהל המערכת, שיעביר אותה לכספים', how: 'מנהלי מערכת' };
  }
  return { to: 'הכספים', how: [mailed ? 'תיבת החשבוניות' : null, notified ? `${notified} בכספים` : null].filter(Boolean).join(' + ') };
}

/** "כן" לשאלת הזיכוי — המסמך הנוכחי לא נקלט (טיוטא, אם נפתחה — מבוטלת), ועובר לכספים; ואז המסמך הבא בתור */
async function creditCurrent(user, s) {
  const fwd = await forwardCredit(user, s, s.files?.[0], s.doc);
  const r = await cancel(user, s, 'לא נקלטה');
  const note = r.replies[0].replace(/^קבלת הסחורה לא נקלטה\.\s*/, '');
  const text = `🧾 חשבונית זיכוי לא נקלטת כקבלת סחורה — העברתי אותה ל${fwd.to}.${note ? ` ${note}` : ''}`;
  if (queueOf(s).length) {
    const next = await startQueued(user, s, [text]);
    return { ...next, result: `חשבונית זיכוי ← ${fwd.how}; מעבר למסמך הבא` };
  }
  return { s: null, replies: [text], status: 'ok', result: `חשבונית זיכוי ← ${fwd.how}` };
}

/** "חשבון זיכוי" באמצע קליטה: על מסמך שמחכה ("נספח או חדש?") או שבתור — עובר לכספים מיד; אחרת — שואלים על הנוכחי */
async function onCreditWord(user, s) {
  const back = s.lastPrompt ? `\n\n${s.lastPrompt}` : '';
  let f = null;
  if (s.pendingNew) { f = s.pendingNew.file; s.pendingNew = null; }
  else if (queueOf(s).length) { const q = queueOf(s); f = q.at(-1); s.queued = q.slice(0, -1); }
  if (f) {
    const d = f.cls ?? null;
    const fwd = await forwardCredit(user, s, f, d);
    try { fs.unlinkSync(f.path); } catch { /* כבר נמחק */ }
    return { s, replies: [`🧾 המסמך ששלחת${d?.doc_number ? ` (${d.doc_number})` : ''} — חשבונית זיכוי: לא נקלט כקבלת סחורה, והעברתי אותו ל${fwd.to}.${back}`], result: `חשבונית זיכוי מהתור ← ${fwd.how}` };
  }
  s.creditAsk = { resume: 'prompt' };
  return { s, replies: [creditQuestion(s)], result: 'שאלה: חשבונית זיכוי?' };
}

const shortLines = (s) => (s.lines ?? []).filter((l) => !isCredit(l) && l.docQty != null && Number(l.qty) < Number(l.docQty));
const extraLines = (s) => (s.order ? (s.lines ?? []).filter((l) => !l.order && !isCredit(l)) : []);
/**
 * 🚫 קבלה מול הזמנה — **בלי 000** (הוחלט 20.11.26, ובפרק 15 באפיון המאוחד: "נקלטת ומסומנת לרכש — רק עם מק"ט אמיתי").
 * שורה שלא בהזמנה ובלי מק"ט מתאים — לא נקלטת, ועוברת לרכש. גם רשת הביטחון (שורה שנדחתה ← 000) — לא בקבלה מול הזמנה.
 */
const noGeneral = (s) => Boolean(s.order);
const hasPart = (l) => Boolean(l.part?.code && l.part.code !== '000');

function linesTable(s) {
  return s.lines.map((l) => {
    const head = `*${l.n}.* ${l.description}`;
    const got = isCredit(l)
      ? `   ➖ הנחה / זיכוי: ${qtyText(l.qty)} × ${money(l.price)} = *${money(Number(l.qty) * Number(l.price))}*`
      : `   התקבל: *${qtyText(l.qty)}*${l.unit ? ` ${l.unit}` : ''}`;
    const ord = l.order
      ? `   בהזמנה ${l.order.ordname}/${l.order.line}: ${l.order.des} · יתרה ${qtyText(l.order.balance)}${l.qty > l.order.balance ? ' ⚠️ יותר מהיתרה' : ''}${l.order.confidence === 'low' ? ' ❓ התאמה לא ודאית' : ''}`
      : s.order && !isCredit(l) ? (hasPart(l) || l.part === undefined ? '   ⚠️ לא בהזמנה — יסומן לרכש' : '   ⚠️ לא בהזמנה ובלי מק"ט — לא תיקלט, תעבור לרכש') : (s.order || s.ordersChecked) ? '   ללא שורת הזמנה' : '';
    const hand = l.handwritten ? `   ✍️ ${l.handwritten}` : '';
    const unclear = l.unclear && l.options?.length > 1 ? `   ❓ לא ברור — ${l.options.map(qtyText).join(' או ')}?` : '';
    return [head, got, ord, hand, unclear].filter(Boolean).join('\n');
  }).join('\n');
}

function summaryText(s, gr) {
  const header = [
    `📦 *קבלת סחורה ${gr.DOCNO}* — טיוטא לבדיקה`,
    companyLine(s),
    `🚚 ספק: ${gr.CDES} (${gr.SUPNAME})`,
    `📄 תעודה: ${gr.BOOKNUM ?? ''} · ${ymdHe(gr.CURDATE)}`,
    `🧾 הזמנה: ${s.order ? s.order.ordname : 'ללא הזמנה'}`,
    `📁 פרויקט: ${gr.PROJDOCNO ?? ''} ${gr.PROJDES ?? ''}`.trim(),
    `🏬 מחסן: ${gr.TOWARHSDES ? `${gr.TOWARHSDES} (${gr.TOWARHSNAME})` : gr.TOWARHSNAME ?? ''}`,
    s.area ? `📍 ${s.areaFrom === 'project' ? 'תת פרק' : 'אזור בפרויקט'}: ${areaName(s.area)} (${s.area.chapter})${s.areaFrom === 'project' ? ' — כמו בקבלות של הפרויקט' : ''}` : null,
    `💳 תנאי תשלום: ${Priority.payLabel(gr.MED_MXPAYCODE) || gr.MED_MXPAYDES || '—'}${dueText(s, gr.MED_MXPAYCODE)}${s.order?.payCode && s.order.payCode !== gr.MED_MXPAYCODE ? ` ⚠️ בהזמנה: ${Priority.payLabel(s.order.payCode)}` : ''}`
  ].filter(Boolean);
  const lines = gr.lines.map((l, i) =>
    `*${i + 1}.* ${l.PDES} (${l.PARTNAME})\n   ${qtyText(l.TQUANT)} ${l.TUNITNAME ?? ''} × ${money(l.PRICE)}${l.PERCENT ? ` −${l.PERCENT}%` : ''} = *${money(l.QPRICE)}*` +
    `${l.ORDNAME ? ` · ${l.ORDNAME}/${l.OLINE}` : ''}${l.BUD_SUBCHAPTERNAME ? ` · תת פרק ${l.BUD_SUBCHAPTERNAME}${l.BUD_SUBCHAPTERDES ? ` ${l.BUD_SUBCHAPTERDES}` : ''}` : ''}`);
  const totals = [
    gr.PERCENT ? `הנחת מסמך ${gr.PERCENT}%` : null,
    `לפני מע"מ: ${money(gr.DISPRICE)} · מע"מ: ${money(gr.VAT)}`,
    `*סה"כ: ${money(gr.TOTPRICE)}*`
  ].filter(Boolean);
  // בקרה מול המסמך: לפני מע"מ (כשידוע), אחרת הסה"כ. הפרש עיגול (פחות מ-1 ₪) אינו בעיה
  const before = s.doc?.totals?.before_vat;
  const docTotal = before || s.doc?.totals?.total;
  const grTotal = before ? gr.DISPRICE : gr.TOTPRICE;
  const what = before ? 'לפני מע"מ' : 'סה"כ';
  const src = s.doc?.detail ? `בחשבונית ${s.doc.doc_number}` : 'במסמך';
  const toSrc = s.doc?.detail ? `לחשבונית ${s.doc.doc_number}` : 'למסמך';
  const diff = docTotal ? Math.round((grTotal - docTotal) * 100) / 100 : 0;
  const check = docTotal
    ? (Math.abs(diff) < 0.01 ? `✅ ${what} תואם ${toSrc} (${money(docTotal)})`
      : Math.abs(diff) < 1 ? `✅ ${what} תואם ${toSrc} (${money(docTotal)}; עיגול ${money(diff)})`
        : `⚠️ ${what} ${src}: ${money(docTotal)} — הפרש ${money(diff)}`)
    : null;
  const detailLine = s.doc?.detail ? `📋 הפירוט מ${detailName(s.doc.detail)}` : null;
  const files = [detailLine, `📎 נספחים: ${gr.files.length}`].filter(Boolean).join('\n');
  return [...header, '', ...lines, '', ...totals, check, files, '',
    '*מאשר* 👍 — הופך את ה-GR לסופי.', 'תיקון — כתבו מה לשנות ("שורה 2: 5 ולא 6").', '*ביטול* 👎 — מבטל את הטיוטא (אחרי שאלת אישור).'].filter((x) => x !== null).join('\n');
}

// ---------------------------------------------------------------------------
// השלבים
// ---------------------------------------------------------------------------

/** ‎lastPrompt‎ — השאלה האחרונה, כדי לחזור עליה אחרי נספח שהגיע באמצעה */
/** "לתשלום עד 15.05.2026 (מתאריך החשבונית 15.03.2026)" — מתאריך המסמך הראשי (החשבונית) */
function dueText(s, code) {
  const from = s.doc?.doc_date || s.doc?.date;
  const due = Priority.dueDate(code, from);
  if (!due) return '';
  return ` — לתשלום עד ${ymdHe(due)} (מתאריך ${s.doc?.doc_type === 'invoice' ? 'החשבונית' : 'המסמך'} ${ymdHe(from)})`;
}

/** תפריט פריוריטי — בכפתורים. הכיתוב של כל כפתור הוא הטריגר של הזרימה ("קבלת סחורה", "דרישת רכש") */
const MENU_GR = '📦 קבלת סחורה';
const MENU_PD = '🛒 דרישת רכש';
const MENU_LINES = {
  gr: '📦 *קבלת סחורה* — תעודת משלוח או חשבונית ← GR',
  pd: '🛒 *דרישת רכש* — רשימת פריטים (צילום, הקלטה או הקלדה) ← דרישה לאישור'
};
/**
 * תפריט פריוריטי — רק מה שמותר לעובד (מטריצת ההרשאות, ‎priority-access.js‎; הוחלט 13.11.26).
 * ‎allow‎ חסר (מצב ישן שנשמר לפני השינוי) — כמו קודם, שני הכפתורים; ההרשאה נבדקת שוב בבחירה.
 */
function menuOf(allow) {
  const a = allow ?? { gr: true, pd: true };
  const keys = ['gr', 'pd'].filter((k) => a[k]);
  return {
    text: ['🗂 *פריוריטי* — מה לעשות?', ...keys.map((k) => MENU_LINES[k]), '_או פשוט המשיכו במה שרציתם — זה יגיע למשימות כרגיל._'].join('\n'),
    buttons: keys.map((k) => (k === 'gr' ? MENU_GR : MENU_PD))
  };
}
const GR_START = '📦 *קבלת סחורה* — שלחו צילום של תעודת המשלוח או החשבונית (המסמך הראשי, שממנו נקראים הנתונים).';

const reply = (s, text, extra = {}) => { if (s && s.step) s.lastPrompt = text; return { s, replies: [text], ...extra }; };

const linesOf = (doc) => (doc.lines ?? []).map((l, i) => ({ n: i + 1, description: l.description, supplierCode: l.supplier_code, qty: l.qty, docQty: l.qty, unit: l.unit,
  price: l.unit_price, discount: l.discount_pct, handwritten: l.handwritten, unclear: l.unclear, options: l.options ?? [] }));

/** שם סוג המסמך לתצוגה: "חשבונית", "תעודת משלוח", או כפי שכתוב עליו ("אגרת שלטים", "שובר תשלום") */
function docName(d, short = false) {
  if (!d) return 'מסמך';
  if (d.doc_type === 'invoice') return 'חשבונית';
  if (d.doc_type === 'delivery_note') return short ? 'תעודה' : 'תעודת משלוח';
  const label = String(d.doc_label ?? '').trim();
  return label && label.length <= 24 ? label : d.doc_type === 'payment' ? 'שובר תשלום' : 'מסמך';
}

/*
 * מסמך בלי שורות פריטים אבל עם סכום (אגרה, שובר תשלום) — שורה אחת: תיאור המסמך, כמות 1, הסכום לפני מע"מ.
 */
function oneLineOf(doc) {
  const t = doc.totals ?? {};
  const amount = Number(t.before_vat || t.subtotal || t.total || 0);
  if (!(amount > 0)) return null;
  return { description: [doc.doc_label || docName(doc), doc.doc_number].filter(Boolean).join(' ').slice(0, 48), supplier_code: '', qty: 1, unit: "יח'",
    unit_price: amount, discount_pct: 0, line_total: amount, handwritten: '', unclear: false, options: [] };
}

/*
 * חשבונית מס עם שורה אחת שמפנה לחשבון לתשלום ("ח-ן לתשלום 2011796") — הפירוט בחשבון.
 * השורות של ה-GR נלקחות מהחשבון; מספר התעודה, הסכום לפני מע"מ והבקרה — מהחשבונית.
 */
const refsOf = (doc) => [doc.supplier_order_ref, ...(doc.lines ?? []).map((l) => `${l.description} ${l.supplier_code}`)].join(' ');
function isDetailOf(main, d) {
  if (!main || !d || !(d.lines ?? []).length || !d.doc_number || d.doc_number === main.doc_number) return false;
  if ((main.lines ?? []).length > 2) return false;           // לחשבונית יש פירוט משלה
  return refsOf(main).replace(/\s/g, '').includes(String(d.doc_number).replace(/\s/g, ''));
}
function withDetail(main, d) {
  const n = String(d.doc_number);
  return {
    ...main,
    lines: d.lines,
    detail: { doc_number: n, doc_type: d.doc_type, totals: d.totals },
    // "אין פירוט פריטים" — כבר לא נכון
    warnings: (main.warnings ?? []).filter((w) => !w.includes(n) && !/פירוט/.test(w))
  };
}

/*
 * נספח עם רשימת פריטים (למשל דף השלטים של אגרת שלטים) כשלמסמך הראשי שורה אחת או שתיים: הרשימה היא
 * הפירוט. הסכום תואם לסכום לפני מע"מ במסמך (עד 1 ₪) — מעדכנים לבד; לא תואם — שואלים.
 */
const lineSum = (lines) => Math.round((lines ?? []).reduce((a, l) => a + Number(l.line_total || (l.qty * l.unit_price * (1 - (l.discount_pct || 0) / 100)) || 0), 0) * 100) / 100;
const docBeforeVat = (d) => Number(d?.totals?.before_vat || d?.totals?.subtotal || d?.totals?.total || 0);
function isListFor(main, d) {
  if (!main || !d || main.detail || (main.lines ?? []).length > 2 || (d.lines ?? []).length < 2) return false;
  return !(d.doc_number && String(d.doc_number) === String(main.doc_number));
}
const listMatches = (main, d) => Math.abs(lineSum(d.lines) - docBeforeVat(main)) <= 1;
function withList(main, d) {
  return {
    ...main,
    lines: d.lines,
    detail: { doc_number: d.doc_number || '', doc_type: d.doc_type, totals: d.totals, label: 'רשימת הפריטים שבנספח' },
    warnings: (main.warnings ?? []).filter((w) => !/פירוט/.test(w))
  };
}
/** "חשבון לתשלום 2011796" / "רשימת הפריטים שבנספח" */
const detailName = (x) => x.label || `${x.doc_type === 'invoice' ? 'חשבונית' : 'חשבון לתשלום'} ${x.doc_number}`;

/** סוג המסמך לפי ה-AI הוא מסך של מערכת ("מסך קבלת סחורה בפריוריטי", "צילום מסך") */
const SCREEN_LABEL = /(?:^|[\s"'(])(?:צילום\s+)?מסך(?=[\s"',.)]|$)|screen/i;

async function onMainDoc(user, s, file, pre = null) {
  // ⚡ המצב של העובד (‎fast-mode.js‎) — נקבע בתחילת כל קבלה
  if (s.fast === undefined && user?.id) s.fast = FastMode.on(user.id, 'gr');
  s.files = [file.path ? { ...file, label: 'מסמך ראשי' } : await saveFile(user.id, file, 'מסמך ראשי')];
  let doc;
  try {
    doc = pre ?? await ai.extract(s.files[0]);
  } catch (err) {
    // תקלה בשירות ה-AI (קרדיט שנגמר, עומס, חיבור) — לא הצילום: לעובד "נסו שוב מאוחר יותר", ולמנהלים הסיבה
    const service = isServiceError(err);
    alertAdmins(user, s, service ? (/credit|billing|balance/i.test(err.message) ? 'נגמר הקרדיט של שירות ה-AI' : 'שירות ה-AI לא זמין') : 'קריאת מסמך נכשלה',
      [`קובץ: ${s.files[0]?.mime ?? ''}, ${Math.round((fs.statSync(s.files[0].path).size || 0) / 1024)}KB`, err.message]);
    if (service) {
      return reply(s, '⏳ קריאת המסמכים לא זמינה כרגע — זו תקלה אצלנו, לא בצילום. מנהל המערכת קיבל הודעה. הצילום שמור: כתבו *נסה שוב* בעוד כמה דקות, או *ביטול*.',
        { status: 'error', result: `שירות ה-AI: ${err.message}` });
    }
    return reply(s, 'לא הצלחתי לקרוא את המסמך. נסו לצלם שוב, ישר ובאור טוב, כך שכל הדף ייראה.', { status: 'error', result: `קריאת מסמך נכשלה: ${err.message}` });
  }
  // אזהרות — בעברית בלבד; אזהרה שהגיעה באנגלית למרות ההנחיה אינה מוצגת
  doc.warnings = (doc.warnings ?? []).filter((w) => /[\u0590-\u05FF]/.test(w) && !/^[\x00-\x7F]{12}/.test(String(w).trim()))
    // שורות הנחה במינוס — נקלטות כמו שהן; לא אזהרה
    .filter((w) => !((doc.lines ?? []).some((l) => l.qty < 0 || l.unit_price < 0 || l.line_total < 0) && /שליל|במינוס|מינוס|הנחת לקוח|זיכוי/.test(w)))
    .slice(0, 3);
  s.doc = doc;
  // 🧾 חשבונית זיכוי — לא קבלת סחורה: שואלים לפני שממשיכים
  if (isCreditDoc(doc) && !s.notCredit) {
    s.creditAsk = { resume: 'doc' };
    return { s, replies: [creditQuestion(s)], status: 'unclear', result: `חשבונית זיכוי? ${doc.doc_label || ''}`.trim() };
  }
  // כמעט מכל מסמך ספק אפשר לקלוט קבלת סחורה (גם אגרה או שובר תשלום). רק כשלא ברור שזה מסמך ספק — שואלים
  // צילום מסך של מערכת (פריוריטי, אתר) — לא מסמך ספק: לא מציעים "לקלוט בכל זאת" (סקירה 14.12.26 — נקלט, ו"לא מצאתי שורות")
  if (doc.doc_type === 'other' && SCREEN_LABEL.test(doc.doc_label ?? '')) {
    return reply(null, `📱 זה נראה כמו צילום מסך${doc.doc_label ? ` (${doc.doc_label})` : ''}, לא תעודת משלוח או חשבונית — לא קלטתי אותו.\nיש שאלה על המסך? כתבו אותה. לקליטת סחורה — שלחו צילום של התעודה או החשבונית.`,
      { status: 'unclear', result: `צילום מסך: ${doc.doc_label}` });
  }
  if (doc.doc_type === 'other') {
    s.step = 'doctype';
    return reply(s, [`🤔 זה נראה כמו *${docName(doc)}*${doc.doc_number ? ` ${doc.doc_number}` : ''}${doc.supplier_name ? ` של ${doc.supplier_name}` : ''}, לא תעודת משלוח או חשבונית.`,
      'לקלוט אותו בכל זאת כ*קבלת סחורה*? *כן* 👍 / *לא* 👎'].join('\n'), { status: 'unclear', result: `סוג מסמך לא ברור: ${doc.doc_label || 'other'}` });
  }
  return afterDocType(s);
}

async function afterDocType(s) {
  const doc = s.doc;
  if (!doc.lines?.length) {
    const one = oneLineOf(doc);
    if (!one) return reply(s, 'לא מצאתי במסמך שורות פריטים או סכום. נסו לצלם שוב, כך שכל הדף ייראה.', { status: 'unclear', result: 'אין שורות' });
    doc.lines = [one];
  }
  s.lines = linesOf(doc);
  return resolveCompany(s);
}

async function resolveCompany(s) {
  const r = companyMatch(s.doc);
  // החברה שעל המסמך אינה משויכת לעובד (מטריצת ההרשאות) — לא קולטים אליה
  if (r.company && !Access.filterForUser(s.uid, [r.company]).length) {
    return { s: null, replies: [`המסמך מופנה ל*${Priority.companyOf(r.company).name}* (${r.company}), ואינך משויך לחברה הזו בפריוריטי. קבלת הסחורה בוטלה — פנו למנהל המערכת.`], status: 'denied', result: `חברה לא משויכת לעובד: ${r.company}` };
  }
  if (r.company) {
    s.company = r.company;
    s.via = r.via;
    s.companyHow = r.how;
    return resolveSupplier(s);
  }
  if (r.matched) {
    return { s: null, replies: [`המסמך מופנה ל*${r.matched.name}* (${r.matched.code}), שעדיין לא פתוחה לקליטה מהבוט. קבלת הסחורה בוטלה.`], status: 'denied', result: `חברה סגורה: ${r.matched.code}` };
  }
  // עותק הבדיקה אינו אפשרות לעובד (רק כשהוא היחיד שפתוח). חברות ששמן דומה לנמען — ראשונות
  const all = Access.filterForUser(s.uid, Priority.allowed());
  if (!all.length) return { s: null, replies: ['אינך משויך לאף חברה בפריוריטי. פנו למנהל המערכת.'], status: 'denied', result: 'אין חברות למשתמש (מטריצת ההרשאות)' };
  const real = all.filter((c) => !Priority.isTest(c));
  const near = new Set(Priority.companiesByName(String(s.doc.recipient_name ?? '').split(/\s+/).slice(0, 2).join(' ')).map((c) => c.code));
  const open = (real.length ? real : all).sort((a, b) => Number(near.has(b)) - Number(near.has(a)));
  s.step = 'company';
  s.companyOptions = open;
  offer(s, open.map((c) => Priority.companyOf(c).name));
  return reply(s, [`לא זיהיתי לאיזו חברה המסמך מופנה (נמען: ${s.doc.recipient_name || '—'}${s.doc.recipient_vat ? `, ח.פ. ${s.doc.recipient_vat}` : ''}).`,
    'לאיזו חברה לקלוט?', ...open.map((c) => bullet(`${Priority.companyOf(c).name} (${c})`)), '', open.length > 3 ? 'בחרו בכפתור, או כתבו את שם החברה. *ביטול* — לבטל.' : 'בחרו בכפתור, או *ביטול*.'].join('\n'));
}

/*
 * 🔁 ספק שהעובד בחר לשם שבמסמך (סקירה 25.11: "חברת החשמל לישראל" במסמך, "חברת חשמל לישראל" בפריוריטי — 12 מסמכים,
 * ובכל אחד הבוט לא מצא והעובדת כתבה מחדש). נזכר לפי החברה והשם שבמסמך; בפעם הבאה — נבחר לבד. רק כשאין התאמה ודאית.
 */
const aliasKey = (c) => `gr_supplier_alias:${c}`;
const aliasName = (name) => String(name ?? '').replace(/["'״׳.,\-–()]/g, ' ').replace(/\s+/g, ' ').trim();
function supplierAlias(c, docName) {
  const k = aliasName(docName);
  return k ? D.getSetting(aliasKey(c), null)?.[k] ?? null : null;
}
function rememberSupplierAlias(c, docName, sup) {
  const k = aliasName(docName);
  if (!k || !sup?.code) return;
  const all = D.getSetting(aliasKey(c), null) ?? {};
  all[k] = { code: sup.code, name: sup.name, at: new Date().toISOString() };
  D.setSetting(aliasKey(c), all);
}

async function resolveSupplier(s) {
  const found = await Priority.findSuppliers(s.company, { vat: s.doc.supplier_vat, name: s.doc.supplier_name });
  s.supplierBy = found.by;
  if (found.list.length === 1 && !found.weak) {
    s.supplier = { code: found.list[0].SUPNAME, name: found.list[0].SUPDES };
    return askHeader(s);
  }
  const alias = supplierAlias(s.company, s.doc.supplier_name);
  if (alias) {
    s.supplier = { code: alias.code, name: alias.name };
    s.supplierBy = 'alias';
    return askHeader(s);
  }
  s.step = 'supplier';
  s.supplierOptions = found.list.map((x) => ({ code: x.SUPNAME, name: x.SUPDES }));
  const asked = requestedNote(s);
  if (!found.list.length) {
    return reply(s, [companyLine(s), '', `לא מצאתי בפריוריטי את הספק *${s.doc.supplier_name}*${s.doc.supplier_vat ? ` (ח.פ. ${s.doc.supplier_vat})` : ''} — כנראה אין ספק חתום.`, asked,
      '', `*ספק חדש — לרכש* 🆕 — אשלח לרכש בקשה לפתוח אותו, ואמשיך כשייפתח. או כתבו מספר ספק בפריוריטי. *ביטול* — לבטל.`].filter((x) => x !== null).join('\n'));
  }
  offer(s, s.supplierOptions.map((x) => x.name));
  return reply(s, [companyLine(s), '', found.weak ? `לא מצאתי בפריוריטי ספק בשם *${s.doc.supplier_name}*. אולי אחד מאלה?` : `איזה ספק זה? (במסמך: ${s.doc.supplier_name})`,
    ...s.supplierOptions.map((x) => bullet(`${x.name} (${x.code})`)), asked, '', 'בחרו בכפתור, או כתבו שם אחר / מספר ספק בפריוריטי. אין ביניהם — *ספק חדש — לרכש* 🆕. *ביטול* — לבטל.'].filter((x) => x !== null).join('\n'));
}

// ---------------------------------------------------------------------------
// 🆕 ספק חדש — בקשה לרכש לפתוח אותו (‎supplier-request.js‎)
// ---------------------------------------------------------------------------

/** כבר נשלחה לרכש בקשה לפתוח את הספק של המסמך — שורה לשאלת הספק, או ‎null‎ */
function requestedNote(s) {
  const prior = SupReq.openFor(s.company, { vat: s.doc?.supplier_vat, name: s.doc?.supplier_name });
  return prior ? `⏳ כבר נשלחה לרכש בקשה לפתוח את הספק הזה (${ymdHe(prior.created_at)}).` : null;
}
const supDocName = (kind) => (SupReq.DOCS.some((d) => d.kind === kind) ? SupReq.docName(kind) : 'מסמך נוסף לפתיחת ספק');
/** מה כבר נשלח ומה חסר */
function supDocsText(s, head = '') {
  const have = new Set((s.supDocs ?? []).map((d) => d.kind));
  const missing = SupReq.DOCS.filter((d) => !have.has(d.kind));
  return [head || null, ...SupReq.DOCS.map((d) => `${have.has(d.kind) ? '✅' : '📄'} *${d.name}*${d.hint ? ` (${d.hint})` : ''}`), '',
    missing.length === SupReq.DOCS.length ? 'שלחו צילום או קובץ של כל אחד. אין לכם? *שלח לרכש* 📨 — הבקשה תצא בלעדיהם, והרכש יבקש מהספק.'
      : missing.length ? `עוד חסר: *${missing.map((d) => d.name).join('*, *')}*. שלחו אותו, או *שלח לרכש* 📨 — בלעדיו.`
        : 'יש את שניהם — *שלח לרכש* 📨.'].filter((x) => x !== null).join('\n');
}

/** "ספק חדש — לרכש": מבקשים את האישורים לפתיחת הספק. בקשה שכבר נשלחה לאותו ספק — מצטרפים אליה בלי לשאול */
async function askSupplierDocs(user, s) {
  if (s.supReq || SupReq.openFor(s.company, { vat: s.doc?.supplier_vat, name: s.doc?.supplier_name })) return sendSupplierRequest(user, s);
  s.step = 'supplier_docs';
  s.supDocs = s.supDocs ?? [];
  const vat = String(s.doc?.supplier_vat ?? '').replace(/\D/g, '');
  return reply(s, [companyLine(s), '', `🆕 *פתיחת ספק חדש: ${s.doc?.supplier_name || 'הספק שבמסמך'}*${vat ? ` (ח.פ. ${vat})` : ''}`,
    `אשלח לרכש בקשה לפתוח את הספק, עם ה${docName(s.doc)} והנספחים. לפתיחת ספק הרכש צריך:`, supDocsText(s)].join('\n'));
}

/** האישור לפתיחת ספק שהעובד שלח (קובץ), או תיקון הסוג ("זה ניהול ספרים") */
async function onSupplierDoc(user, s, t, file) {
  s.supDocs = s.supDocs ?? [];
  const said = SupReq.kindOf(t);
  if (file) {
    const have = new Set(s.supDocs.map((d) => d.kind));
    const kind = said ?? SupReq.DOCS.map((d) => d.kind).find((k) => !have.has(k)) ?? 'other';
    const saved = await saveFile(user.id, file, supDocName(kind));
    s.supDocs.push({ ...saved, kind });
    const other = SupReq.DOCS.find((d) => d.kind !== kind && SupReq.DOCS.some((x) => x.kind === kind));
    return reply(s, supDocsText(s, `📎 קיבלתי: *${supDocName(kind)}*.${!said && other ? ` (זה ${other.name}? כתבו "זה ${other.name.replace('אישור ', '')}")` : ''}`));
  }
  const last = s.supDocs.at(-1);
  if (said && last && String(t).split(/\s+/).length <= 6) {
    last.kind = said;
    last.label = supDocName(said);
    return reply(s, supDocsText(s, `👍 תיקנתי: הקובץ האחרון הוא *${supDocName(said)}*.`));
  }
  return null;
}

/**
 * הבקשה יוצאת לרכש (גם כשחסר אישור — מסומן במייל), והקליטה יורדת מהשיחה עד שהספק ייפתח. הקבצים נשארים, במצב
 * שנשמר בבקשה. בקשה שחזרה לעובד ("זה הספק?") ולא — חוזרת לחכות, בלי מייל נוסף.
 */
async function sendSupplierRequest(user, s) {
  const name = s.doc?.supplier_name || 'הספק';
  const skip = (s.supplierOptions ?? []).map((x) => x.code);
  const state = { ...s, step: 'supplier', supDocs: [], supReq: null, supplier: null, prev: null, undo: null, choices: null, paused: false, pauseNoted: false, lastPrompt: '' };
  if (s.supReq && SupReq.repark(s.supReq, state, skip)) {
    return { s: null, keepFiles: true, replies: [`👍 הבקשה לרכש לפתוח את *${name}* עדיין פתוחה. כשהספק ייפתח — אודיע לך ונמשיך.`], status: 'ok', result: `ספק חדש: חוזר לחכות (#${s.supReq})` };
  }
  const docs = (s.supDocs ?? []).filter((d) => fs.existsSync(d.path));
  const r = await SupReq.create(user, { company: s.company, supplierName: s.doc?.supplier_name ?? '', vat: s.doc?.supplier_vat ?? '',
    docLabel: `${docName(s.doc)} ${s.doc?.doc_number ?? ''}`.trim(), total: s.doc?.totals?.total || null,
    files: (s.files ?? []).filter((f) => fs.existsSync(f.path)), docs, state, skip });
  for (const d of s.supDocs ?? []) { try { fs.unlinkSync(d.path); } catch { /* כבר נמחק */ } }
  s.supDocs = [];
  const have = new Set(docs.map((d) => d.kind));
  const missing = SupReq.DOCS.filter((d) => !have.has(d.kind)).map((d) => d.name);
  const head = r.joined ? `⏳ כבר נשלחה לרכש בקשה לפתוח את הספק *${name}* (${ymdHe(r.since)}). צירפתי אליה את הקבלה הזו.`
    : !r.buyer ? `📨 הבקשה לפתוח את הספק *${name}* נשמרה. מנהל המערכת קיבל הודעה ויעביר אותה לרכש.`
      : r.sent ? `📨 נשלחה ל${r.buyer} (רכש) בקשה לפתוח את הספק *${name}* ב${Priority.companyOf(s.company).name}${missing.length ? ` — בלי ${missing.join(' ו')} (הרכש יבקש מהספק)` : ', עם האישורים'}.`
        : `📨 הבקשה לפתוח את הספק *${name}* נשמרה, אבל המייל לרכש לא יצא. מנהל המערכת קיבל הודעה.`;
  return { s: null, keepFiles: true, replies: [`${head}\n🔔 כשהספק ייפתח בפריוריטי אודיע לך כאן ובמייל, ונמשיך את קבלת הסחורה מאותה נקודה.`],
    status: 'ok', result: `בקשה לפתיחת ספק #${r.id}${r.joined ? ' (הצטרף לבקשה קיימת)' : r.sent ? '' : ' — המייל לא יצא'}` };
}

/** הטיוטא / השאלה שהכפתור עונה עליה — כמו בבוט (‎docDraft‎ ב-wa-bot) */
const draftOf = (s) => { const doc = String(s.docno || s.startedAt || ''); return s.company ? { doc, company: s.company } : { doc }; };

/**
 * 🔔 ספקים שנפתחו (‎SupReq.check‎) ← הקליטה ממשיכה לבד: מצב הקליטה חוזר עם הספק החדש, והבוט שולח לעובד את השאלה הבאה
 * (אישור הכותרת). ספק שרק דומה — "זה הספק?". העובד באמצע קליטה אחרת — הודעה, וממשיכים אחריה.
 * ‎ask(userId, text, buttons, q)‎ — ‎'later'‎ מחוץ לשעות (מנסים בסבב הבא). בלעדיו — ‎send‎, טקסט.
 */
async function supplierSweep(send, ask = null) {
  await SupReq.check().catch((err) => console.error('[משימון] בדיקת ספקים שנפתחו:', err.message));
  for (const row of SupReq.ready()) {
    try {
      const firstNews = row.status === 'opened' && !row.notified_at;
      if (firstNews) await SupReq.mailOpened(row);
      const cur = load(row.user_id);
      if (fresh(cur) && cur.step !== 'menu') {
        if (firstNews) send(row.user_id, `✅ הרכש פתח את הספק *${row.supdes}* (${row.supname}). כשתסיימו את קבלת הסחורה הנוכחית — אמשיך את זו של ${row.doc_label}.`);
        if (!row.notified_at) SupReq.markNotified(row.id);
        continue;
      }
      if (!row.state?.step || !row.state.doc) { SupReq.close(row.id, 'cancelled'); continue; }
      const s = { ...row.state, uid: row.user_id, at: Date.now() };
      let out;
      let head = '';
      if (row.status === 'opened') {
        s.supplier = { code: row.supname, name: row.supdes };
        s.supplierBy = 'request';
        rememberSupplierAlias(s.company, s.doc?.supplier_name, s.supplier);
        out = await askHeader(s);
        head = `✅ *הרכש פתח את הספק ${row.supdes}* (${row.supname}) — ממשיכים בקבלת הסחורה של ${row.doc_label}:`;
      } else {
        s.step = 'supplier';
        s.supReq = row.id;
        s.supplierOptions = row.found;
        offer(s, row.found.map((x) => x.name));
        out = reply(s, [companyLine(s), '', `🔔 בפריוריטי נפתח ספק שדומה ל-*${s.doc.supplier_name}* (ביקשת מהרכש לפתוח אותו, ל${row.doc_label}). זה הוא?`,
          ...row.found.map((x) => bullet(`${x.name} (${x.code})`)), '', 'בחרו בכפתור. לא הוא — *ספק חדש — לרכש* 🆕, ואמשיך לחכות לרכש.'].join('\n'));
      }
      const ns = out.s === undefined ? s : out.s;
      const text = [head, ...(out.replies ?? [])].filter(Boolean).join('\n\n');
      const buttons = ns ? buttonsFor(ns) : [];
      const sent = ask && buttons.length ? await ask(row.user_id, text, buttons, { owner: 'goods_receipt', draft: draftOf(ns), awaiting: true }) : send(row.user_id, text);
      if (sent === 'later') continue;   // מחוץ לשעות — בסבב הבא
      if (ns) save(row.user_id, ns);
      else for (const f of s.files ?? []) { try { fs.unlinkSync(f.path); } catch { /* כבר נמחק */ } }
      SupReq.close(row.id, row.status === 'opened' ? 'resumed' : 'asked');
    } catch (err) {
      console.error('[משימון] המשך קבלת סחורה אחרי פתיחת ספק:', err.message);
    }
  }
  await SupReq.housekeeping(send).catch((err) => console.error('[משימון] בקשות לפתיחת ספק:', err.message));
}

/*
 * מע"מ: מסמך עם סכום ובלי מע"מ (אגרה, ארנונה, שכר דירה, חלק משכר הטרחה) — קוד מס ‎000‎ (ללא מע"מ).
 * ברירת המחדל של פריוריטי — ‎002‎ (עם מע"מ). העובד יכול לשנות: "ללא מע"מ" / "עם מע"מ".
 */
const NO_VAT_TEXT = /(ללא|בלי|אין|פטור\s*מ)\s*מע["'״]?מ/;
const WITH_VAT_TEXT = /^(עם|כולל|יש)\s*מע["'״]?מ/;
function docWithoutVat(d) {
  const t = d?.totals ?? {};
  return Number(t.total || t.before_vat || 0) > 0 && !Number(t.vat || 0);
}

/*
 * טיוטא קיימת לאותו מסמך — הקליטה ממשיכה ממנה, בשלב בדיקת הטיוטא: הפרויקט, המחסן ותנאי התשלום מה-GR, השורות
 * והסכומים של המסמך מהקריאה החדשה (לבדיקה מול המסמך, ולעדכון לפי צילום). המסמך כבר בנספחים — לא מצורף שוב.
 */
/*
 * 📦 מי פתח אי פעם קבלת סחורה בפריוריטי (הוחלט 11.11.26, ישראל: "רק עובד שפתח אי פעם קבלת סחורה בפריוריטי יקבל
 * הצעות לבצע קבלת סחורה מחשבונית"). נרשם כשנפתח GR (טיוטא) מהבוט; מלפני הרישום — מיומן הבוט: GR שנפתח, נמשך,
 * נסגר כסופי או בוטל אחרי שנפתח.
 */
const openedKey = (userId) => `goods_receipt_opened:${userId}`;
function markOpened(userId) {
  if (userId && !D.getSetting(openedKey(userId), null)) D.setSetting(openedKey(userId), D.nowIso());
}
function everOpened(userId) {
  if (!userId) return false;
  if (D.getSetting(openedKey(userId), null)) return true;
  const hit = D.get(
    `SELECT 1 FROM wa_log WHERE user_id = ? AND action = 'goods_receipt'
       AND (result LIKE 'GR סופי %' OR result LIKE 'המשך טיוטא %' OR result LIKE 'טיוטא %' OR result GLOB 'ביטול [A-Za-z0-9]*')
     LIMIT 1`, userId);
  if (hit) markOpened(userId);
  return Boolean(hit);
}

/*
 * 🔒 טיוטא ישנה (רעיון מסקירה 25.11, נבנה 26.11): "כן, לסגור" על שאלה מאתמול — ה-GR עוד טיוטא, אבל השיחה כבר על מסמך
 * אחר. ‎oldDraft‎ — באיזו חברה (מאלה שהעובד מורשה) ובאיזה מצב; ‎finalizeOld‎ — סגירה אחרי שאלה חדשה ("כן" שלו).
 */
const writableFor = (uid) => Access.filterForUser(uid, Priority.allowed().filter((c) => Priority.COMPANIES.some((x) => x.code === c)));
// 🔒 מספרי GR רצים בנפרד בכל חברה: עם ‎company‎ (מהכפתור) — רק בה. שאלה ישנה בלי חברה — רק כשהמספר נמצא בחברה אחת בלבד
async function oldDraft(userId, docno, company = null) {
  if (!/^GR\d+$/.test(String(docno ?? ''))) return null;
  const companies = company ? writableFor(userId).filter((c) => c === company) : writableFor(userId);
  const hits = [];
  for (const c of companies) {
    const st = await Priority.receiptStatus(c, docno).catch(() => null);
    if (st) hits.push({ company: c, companyName: Priority.COMPANIES.find((x) => x.code === c)?.name ?? c, docno, status: st });
  }
  return hits.length === 1 ? hits[0] : null;
}
async function finalizeOld(user, company, docno) {
  if (!writableFor(user.id).includes(company)) return { text: 'החברה הזו כבר לא פתוחה לך לכתיבה מהבוט.', status: 'denied', result: `${docno}: חברה סגורה` };
  const st = await Priority.receiptStatus(company, docno);
  if (st === 'סופית') return { text: `✅ *${docno}* כבר סופית.`, status: 'ok', result: `${docno} כבר סופית` };
  if (st !== 'טיוטא') return { text: `*${docno}* במצב "${st ?? 'לא נמצא'}" — לא סגרתי.`, status: 'ok', result: `${docno}: ${st ?? 'לא נמצא'}` };
  try {
    await Priority.finalizeReceipt(company, docno);
  } catch (err) {
    alertAdmins(user, { company, docno }, 'GR לא הפך לסופי', [err.message]);
    return { text: `*${docno}* נשאר טיוטא — לא הפך לסופי. מנהל המערכת קיבל הודעה ויטפל.`, status: 'error', result: `סופית נכשלה: ${err.message}` };
  }
  D.setSetting(doneKey(user.id), { docno, company, supplier: '', at: Date.now() });
  Chain.progress(user.id, 'receipt', { stage: 'done', docno, company, supplier: '' });
  return { text: `✅ *קבלת סחורה ${docno}* נקלטה כסופית.`, status: 'ok', result: `GR סופי ${docno} (טיוטא ישנה)` };
}

async function resumeDraft(s, dup) {
  const gr = await Priority.readReceipt(s.company, dup.DOCNO);
  s.docno = dup.DOCNO;
  s.resumed = true;
  markOpened(s.uid);
  s.project = gr.PROJDOCNO ? { code: gr.PROJDOCNO, des: gr.PROJDES ?? '' } : null;
  s.warehouse = gr.TOWARHSNAME || null;
  s.payCode = gr.MED_MXPAYCODE || s.payCode;
  s.order = null;
  for (const f of s.files ?? []) f.attached = true;
  const out = await showDraft(s, [], null);
  return { ...out, replies: [`📂 *${dup.DOCNO}* כבר קיימת בפריוריטי כ*טיוטא* (${ymdHe(dup.CURDATE)}) — ממשיכים ממנה. זה מה שיש בה עכשיו; לשנות משהו?`, ...out.replies],
    result: `המשך טיוטא ${dup.DOCNO}` };
}

async function askHeader(s) {
  const d = s.doc;
  if (s.noVat === undefined) s.noVat = docWithoutVat(d);
  // אותו מסמך כבר נקלט — פריוריטי ממילא דוחה מספר תעודה כפול לאותו ספק
  const dup = await Priority.findReceiptByBooknum(s.company, s.supplier.code, d.doc_number);
  // אותו מסמך כבר נקלט כטיוטא (למשל נפתח שוב לעריכה בפריוריטי) — ממשיכים ממנה: מציגים מה שיש ושואלים אם לשנות
  if (dup && dup.STATDES === 'טיוטא') return resumeDraft(s, dup);
  if (dup && dup.STATDES !== 'מבוטלת') {
    // "לבטל" מיד אחרי ההודעה הזו — הכוונה ל-GR הקיים: אותה הנחיה כמו ביטול מיד אחרי אישור (ולא "בוטל 👍" כללי)
    if (dup.STATDES === 'סופית' && s.uid) D.setSetting(doneKey(s.uid), { docno: dup.DOCNO, company: s.company, supplier: s.supplier?.name ?? '', at: Date.now() });
    return { s: null, replies: [`המסמך ${d.doc_number} של ${s.supplier.name} כבר נקלט: *${dup.DOCNO}* (${dup.STATDES}, ${ymdHe(dup.CURDATE)}). לא נקלט שוב.`], status: 'denied', result: `כפול: ${dup.DOCNO}` };
  }
  if (dup) {
    return { s: null, replies: [`מספר התעודה ${d.doc_number} כבר תפוס בפריוריטי ב-*${dup.DOCNO}*, שבוטל. פריוריטי לא מקבל את אותו מספר פעמיים, ואי אפשר לעדכן תעודה מבוטלת. פנו לרכש או להנהלת החשבונות.`], status: 'denied', result: `מספר תפוס ב-${dup.DOCNO} (מבוטל)` };
  }
  s.step = 'header';
  const lines = [
    `📦 *קבלת סחורה* — ${docName(d)} ${d.doc_number}`,
    companyLine(s),
    s.via === 'sandbox' ? `   (המסמך מופנה ל${companyMatch(d).matched?.name ?? 'חברה אחרת'} — נקלט לעותק הבדיקה)` : null,
    `🚚 ספק: *${s.supplier.name}* (${s.supplier.code})${s.supplierBy === 'vat' ? ` — לפי ח.פ. ${String(d.supplier_vat).replace(/\D/g, '')}` : s.supplierBy === 'name' ? (d.supplier_vat ? ` — לפי שם: ח.פ. ${String(d.supplier_vat).replace(/\D/g, '')} שבמסמך לא נמצא בכרטיסי הספקים` : ' — לפי שם, אין ח.פ. במסמך') : s.supplierBy === 'user' ? ' — נבחר ע"י המקבל' : s.supplierBy === 'alias' ? ' — כמו בפעם הקודמת (נבחר ע"י המקבל לשם שבמסמך)' : s.supplierBy === 'request' ? ' — נפתח ע"י הרכש לבקשתך' : ['vat_near', 'vat_fuzzy'].includes(s.supplierBy) ? ` — לפי שם וח.פ. דומה (במסמך נקרא ${String(d.supplier_vat).replace(/\D/g, '')})` : ''}`,
    d.date ? `📅 ${ymdHe(d.date)}${d.delivery_place ? ` · ${d.delivery_place}` : ''}` : null,
    `💳 תנאי תשלום: *${Priority.payLabel(s.payCode ?? defPay())}*${(s.payCode ?? defPay()) === defPay() ? ' (ברירת מחדל)' : ''}${dueText(s, s.payCode ?? defPay())}`,
    s.noVat ? `🧾 מע"מ: *ללא מע"מ* — קוד ${noVat()} ${(Priority.TAX_CODES[noVat()] ?? '')}${s.noVatBy === 'user' ? ' (נבחר)' : ' — במסמך אין מע"מ'}` : null,
    d.warnings?.length ? `⚠️ ${d.warnings.join('\n⚠️ ')}` : null,
    '', `נכון? *כן* 👍 להמשך, או *ביטול*. ספק אחר — "ספק …". לתנאי תשלום אחר — כתבו אותו ("שוטף 60"). ${s.noVat ? 'יש מע"מ — *עם מע"מ*.' : 'אין מע"מ — *ללא מע"מ*.'}`
  ];
  return reply(s, lines.filter((x) => x !== null).join('\n'));
}

async function resolveOrder(s) {
  if (s.doc.po_number) {
    const o = await Priority.getOrder(s.company, s.doc.po_number);
    if (o && o.SUPNAME === s.supplier.code && o.STATDES === 'אושרה') return useOrders(s, [{ ...o, lines: o.lines.filter((l) => (l.TBALANCE ?? 0) > 0) }], o.ORDNAME);
    s.orderNote = o ? `ההזמנה ${s.doc.po_number} ${o.SUPNAME !== s.supplier.code ? 'שייכת לספק אחר' : `בסטטוס ${o.STATDES}`}` : `ההזמנה ${s.doc.po_number} לא נמצאה`;
  }
  const open = await Priority.openOrders(s.company, s.supplier.code);
  if (open.length) return useOrders(s, open, '');
  s.step = 'order';
  return reply(s, [s.orderNote ? `⚠️ ${s.orderNote}.` : null, `לספק ${s.supplier.name} אין הזמנות פתוחות.`,
    'יש מספר הזמנה? כתבו אותו (PO…), או *בלי הזמנה* 👎 — קליטה לפי המסמך בלבד.'].filter(Boolean).join('\n'));
}

async function useOrders(s, orders, forced) {
  s.ordersChecked = true;
  const m = await ai.match(s.doc.lines, orders);
  const chosen = forced || m.best_order || '';
  const order = orders.find((o) => o.ORDNAME === chosen) ?? null;
  for (const l of s.lines) {
    // שורת הנחה / זיכוי — לא שורת הזמנה
    const hit = isCredit(l) ? null : m.matches.find((x) => x.doc_line === l.n && x.order === chosen && x.line);
    const ol = hit && order?.lines.find((x) => Number(x.LINE) === Number(hit.line));
    l.order = ol ? { ordname: order.ORDNAME, line: ol.LINE, des: ol.PDES, part: ol.PARTNAME, balance: ol.TBALANCE, price: ol.PRICE ?? null, pct: ol.PERCENT ?? 0, confidence: hit.confidence } : null;
  }
  if (order && s.lines.some((l) => l.order)) {
    s.order = { ordname: order.ORDNAME, project: order.PROJDOCNO, projectDes: order.PROJDES, payCode: order.PAYCODE ?? null, warehouse: order.WARHSNAME ?? null };
    s.project = order.PROJDOCNO ? { code: order.PROJDOCNO, des: order.PROJDES } : null;
  }
  return askLines(s);
}

/*
 * 🧾 חשבונית מול הזמנה (רעיון 12, הוחלט 09.11.26): רק כשיש הזמנה פתוחה של אותו ספק והשורות הותאמו —
 * מקפיצים את ההפרשים: כמות מעל היתרה בהזמנה, ומחיר נטו ליחידה ששונה ביותר מ-1% מהמחיר בהזמנה.
 */
const net = (price, pct) => Number(price) * (1 - (Number(pct) || 0) / 100);
function orderDiffs(s) {
  if (!s.order) return [];
  const out = [];
  for (const l of s.lines) {
    if (!l.order || isCredit(l)) continue;
    if (Number(l.qty) > Number(l.order.balance)) out.push(`*${l.n}.* ${l.description}: כמות ${qtyText(l.qty)} — ביתרת ההזמנה ${qtyText(l.order.balance)} (+${qtyText(Number(l.qty) - Number(l.order.balance))})`);
    if (l.price > 0 && l.order.price > 0) {
      const doc = net(l.price, l.discount);
      const ord = net(l.order.price, l.order.pct);
      if (Math.abs(doc - ord) / ord > 0.01) out.push(`*${l.n}.* ${l.description}: מחיר ליחידה ${money(doc)} — בהזמנה ${money(ord)} (${doc > ord ? '+' : ''}${money(doc - ord)} ליחידה${Number(l.qty) ? `, ${doc > ord ? '+' : ''}${money((doc - ord) * Number(l.qty))} בסה"כ` : ''})`);
    }
  }
  return out;
}

function askLines(s) {
  s.step = 'lines';
  const others = s.order ? '' : (s.ordersChecked ? 'לא מצאתי התאמה בהזמנות הפתוחות של הספק — נקלט לפי המסמך.\n' : '');
  const diffs = orderDiffs(s);
  return reply(s, [s.order ? `🧾 לפי הזמנה *${s.order.ordname}*` : '🧾 ללא הזמנה', others, linesTable(s),
    diffs.length ? `\n⚠️ *הפרשים מול ההזמנה ${s.order.ordname}:*\n${diffs.join('\n')}` : null, '',
    '*זה מה שהתקבל בפועל?*', '*כן* 👍 — להמשך. משהו חסר, נשבר או הוחזר — כתבו מה ("מלט קיבלתי רק 100, 100 שבורים הוחזרו").'].filter(Boolean).join('\n'));
}

/** מה שהעובד כתב על השורות או על הטיוטא */
async function understandReply(s, text) {
  const shown = s.lines.map((l) => ({ line: l.n, description: l.description, qty: l.qty, options: l.unclear ? l.options : [] }));
  return ai.reply(shown, text);
}

/*
 * ✍️ כמות שהעובד כתב בשלב השורות — בלי AI (סקירה 6.12.26: "קפה עלית 8", "8", "כמות 8" נענו שש פעמים "20 או 2?").
 * המספר שהעובד כתב גובר על האפשרויות שהבוט הציע:
 *   • מספר לבד / "כמות 8" — לשורה הפתוחה (לא ברורה, עם כמה אפשרויות) — הראשונה, שעליה הבוט שואל;
 *   • "<שם פריט> <מספר>" — לשורה היחידה שכל מילות השם מופיעות בתיאור שלה.
 * ‎null‎ — לא כזו (ממשיכים ל-AI כרגיל).
 */
const QTY_ONLY = /^(?:ה?כמות\s*(?:היא|הנכונה|:)?\s*)?(\d+(?:\.\d+)?)$/;
const NAME_QTY = /^(.+?)\s+(?:ה?כמות\s*:?\s*)?(\d+(?:\.\d+)?)\s*(?:יח['׳]?|יחידות)?$/;
const nameWords = (x) => String(x ?? '').replace(/["'׳״()\-,.:]/g, ' ').split(/\s+/).filter((w) => w.length > 1);

function typedQty(s, text) {
  const t = String(text ?? '').trim();
  const only = QTY_ONLY.exec(t);
  if (only) {
    const open = s.lines.find((l) => l.unclear && (l.options?.length ?? 0) > 1);
    return open ? { updates: [{ line: open.n, qty: Number(only[1]) }], note: 'כמות שהמקבל כתב' } : null;
  }
  const m = NAME_QTY.exec(t);
  if (!m || /\d/.test(m[1]) || /^(?:שורה|שורות|בשורה)(?:\s|$)/.test(m[1])) return null;
  const words = nameWords(m[1]);
  if (!words.length) return null;
  const hits = s.lines.filter((l) => {
    const des = nameWords(l.description);
    return words.every((w) => des.some((d) => d === w || d.includes(w)));
  });
  return hits.length === 1 ? { updates: [{ line: hits[0].n, qty: Number(m[2]) }], note: 'כמות שהמקבל כתב' } : null;
}

function applyUpdates(s, out) {
  const changed = [];
  for (const u of out.updates ?? []) {
    const l = s.lines.find((x) => x.n === u.line);
    if (!l || !(u.qty >= 0)) continue;
    changed.push(`${l.description}: ${qtyText(l.qty)} ← ${qtyText(u.qty)}`);
    l.qty = u.qty;
    l.unclear = false;
  }
  if (changed.length) s.corrections = [...(s.corrections ?? []), `${changed.join('; ')}${out.note ? ` (${out.note})` : ''}`];
  return changed;
}

// ---------------------------------------------------------------------------
// קידוד השורות — מק"ט, תת פרק ומשאב, נלמד מקבלות הסחורה הקודמות
// ---------------------------------------------------------------------------

const partOf = (p, why) => ({ code: p.PARTNAME, des: p.PARTDES ?? p.PDES ?? '', chapter: p.BUD_SUBCHAPTERNAME ?? null, chapterDes: p.BUD_SUBCHAPTERDES ?? '',
  topic: p.BUD_SUBTOPICNAME ?? null, topicDes: p.BUD_SUBTOPICDES ?? '', why });
const generalPart = (g, why = 'מק"ט כללי') => ({ code: '000', des: 'מוצר כללי', chapter: g?.chapter ?? null, chapterDes: g?.chapterDes ?? '', topic: g?.topic ?? null, topicDes: g?.topicDes ?? '', why });

/**
 * היסטוריית הספק בכל החברות — המק"טים משותפים לכל החברות. בחברה הזו לפי קוד הספק, ובשאר
 * לפי ח.פ. (במקביל). כל שורה מסומנת בחברה שלה. מהחברות האחרות — נשמר לשעה.
 */
const historyCache = new Map();
async function historyFor(s) {
  const own = (await Priority.supplierHistory(s.company, s.supplier.code).catch(() => [])).map((l) => ({ ...l, company: s.company }));
  const vat = String(s.doc?.supplier_vat ?? '').replace(/\D/g, '');
  if (vat.length < 7) return own;
  let others = historyCache.get(vat);
  if (!others || Date.now() - others.at > 3600000) {
    const lists = await Promise.all(Priority.COMPANIES.filter((x) => x.vat && x.code !== s.company && !x.test).map(async (c) => {
      try {
        const f = await Priority.findSuppliers(c.code, { vat });
        if (f.by !== 'vat' || !f.list[0]) return [];
        return (await Priority.supplierHistory(c.code, f.list[0].SUPNAME)).map((l) => ({ ...l, company: c.code }));
      } catch { return []; }
    }));
    others = { at: Date.now(), lines: lists.flat() };
    historyCache.set(vat, others);
  }
  return [...own, ...others.lines.filter((l) => l.company !== s.company)];
}

/*
 * אינדקס שורות מכל החברות — לשורה של ספק שאין לו היסטוריה בשום מקום: שורה קודמת עם תיאור
 * דומה (מכל ספק, מכל חברה) מלמדת באיזה מק"ט קולטים אותה. נבנה ברקע (‎warmIndex‎, חברה אחת בכל
 * סבב) ומתרענן כל 12 שעות; החברה הנוכחית נבנית מיד אם חסרה.
 */
const INDEX_TTL = 12 * 60 * 60 * 1000;
const lineIndex = new Map(); // company → { at, lines }
async function indexOf(company) {
  const hit = lineIndex.get(company);
  if (hit && Date.now() - hit.at < INDEX_TTL) return hit.lines;
  // מהמסד, ומרוענן רק בקבלות חדשות (‎gr-lines.js‎) — היה: 300 הקבלות האחרונות מה-API בכל ריענון
  const lines = (await GrLines.recent(company).catch(() => [])).map((l) => ({ ...l, company }));
  lineIndex.set(company, { at: Date.now(), lines });
  return lines;
}
async function warmIndex() {
  // 💰 רק בשעות העבודה — מחוץ להן אין קליטה, ואין טעם לקרוא מפריוריטי
  if (Ports.has('waBot') && !Ports.get('waBot').workHours()) return;
  const stale = Priority.COMPANIES.filter((c) => c.vat && !c.test).find((c) => !lineIndex.has(c.code) || Date.now() - lineIndex.get(c.code).at > INDEX_TTL);
  if (stale) await indexOf(stale.code);
}
async function similarLines(company, description) {
  await indexOf(company);
  const words = simWords(description).length;
  if (!words) return [];
  const out = [];
  for (const { lines } of lineIndex.values()) {
    for (const l of lines) {
      const sc = similarity(description, l.PDES);
      // לפחות 2 מילים משותפות, ולפחות חצי מהמילים של השורה
      if (sc >= 2 && sc / words >= 0.5) out.push({ l, sc });
    }
  }
  return out.sort((a, b) => b.sc - a.sc);
}

const simWords = (t) => String(t ?? '').replace(/["'״׳]/g, '').split(/[\s,.\-–/()]+/).filter((w) => w.length >= 2 && !/^\d+([.,]\d+)?$/.test(w));
function similarity(a, b) {
  const B = new Set(simWords(b));
  return simWords(a).filter((w) => B.has(w)).length;
}

/** מק"ט מחברה אחרת — רק אם קיים ופעיל כאן, ובקידוד של החברה הזו */
async function partHere(s, h) {
  if (h.company === s.company) return { ...h, PARTDES: h.PDES };
  const p = await Priority.partByCode(s.company, h.PARTNAME).catch(() => null);
  return p && (p.STATDES ?? 'פעיל') === 'פעיל' ? p : null;
}
const where = (s, company) => (company && company !== s.company ? ` (ב${Priority.companyOf(company).name})` : '');

/**
 * לכל שורה בלי הזמנה — תמיד יש מק"ט, תת פרק ומשאב:
 *   1. פריט שתיאורו זהה בקטלוג;
 *   2. המק"ט שהספק נקלט בו — בכל החברות (החברה הזו קודם), הקרוב ביותר בתיאור (לפחות מילה משותפת; אין — הלאה);
 *   3. שורות דומות בתיאור מכל ספק ומכל חברה (אינדקס);
 *   4. ‎000‎ בקידוד שבו הספק נקלט; 5. ‎000‎ בקידוד הכללי של החברה.
 */
async function codeLines(s) {
  const free = s.lines.filter((l) => !l.order);
  for (const l of free) {
    // 🔗 קודם — המק"ט שהרכש בנה לפריט הזה מהספק הזה (פער 6, פרק 15 באפיון המאוחד), אם הוא עדיין פעיל
    const alias = Parts.aliasOf(s.company, s.supplier?.code, l.description);
    const a = alias ? await Priority.partByCode(s.company, alias).catch(() => null) : null;
    if (a && (a.STATDES ?? 'פעיל') === 'פעיל') { l.part = partOf(a, 'המק"ט שהרכש בנה לפריט הזה'); continue; }
    // 🔒 מק"ט מתשובת הרכש בקישור (בלי התחברות, #312) — לא חל לבד: נשמר כהצעה, והעובד מאשר אותו (‎askAlias‎). עד אז — כאילו אין
    l.aliasOffer = null;
    const offered = alias ? null : Parts.aliasToConfirm(s.company, s.supplier?.code, l.description);
    const o = offered ? await Priority.partByCode(s.company, offered).catch(() => null) : null;
    if (o && (o.STATDES ?? 'פעיל') === 'פעיל') l.aliasOffer = o;
    const p = await Priority.findPartExact(s.company, l.description).catch(() => null);
    l.part = p ? partOf(p, 'תיאור זהה בקטלוג') : null;
  }
  const todo = free.filter((l) => !l.part);
  if (!todo.length) return;
  const hist = await historyFor(s);
  // מק"טים שהספק נקלט בהם (לא הכללי) — משקל כפול לחברה הזו
  const learned = new Map();
  const gen = new Map();
  for (const h of hist) {
    const w = h.company === s.company ? 2 : 1;
    if (h.PARTNAME === '000') {
      if (h.BUD_SUBCHAPTERNAME && h.BUD_SUBTOPICNAME && h.company === s.company) {
        const k = `${h.BUD_SUBCHAPTERNAME}|${h.BUD_SUBTOPICNAME}`;
        gen.set(k, { n: (gen.get(k)?.n ?? 0) + 1, h });
      }
      continue;
    }
    const e = learned.get(h.PARTNAME) ?? { n: 0, h, des: [], own: false };
    e.n += w; e.des.push(h.PDES ?? '');
    if (h.company === s.company) { e.own = true; e.h = h; }
    learned.set(h.PARTNAME, e);
  }
  const valid = [];
  for (const e of learned.values()) {
    const p = await partHere(s, e.h);
    if (p) valid.push({ ...e, p });
  }
  valid.sort((a, b) => b.n - a.n);
  const supGen = [...gen.values()].sort((a, b) => b.n - a.n)[0]?.h;
  const general = await GrLines.generalCoding(s.company).catch(() => null);
  for (const l of todo) {
    // 🔤 רק מק"ט שיש לו לפחות מילה משותפת עם השורה (16.12.26, test11: "חול מחצבה" קיבל את מק"ט המלט — המק"ט היחיד של
    // הספק). אין דמיון — לא "הנפוץ" של הספק, אלא השלבים הבאים: שורה דומה, ‎000‎ בקידוד של הספק, ‎000‎ הכללי
    const scored = valid.map((e) => ({ e, sc: Math.max(...e.des.map((d) => similarity(l.description, d)), similarity(l.description, e.p.PARTDES)) }))
      .filter((x) => x.sc > 0)
      .sort((a, b) => b.sc - a.sc || b.e.n - a.e.n);
    if (scored.length) {
      const best = scored[0].e;
      l.part = partOf(best.p, `כמו בקליטות קודמות של הספק${best.own ? '' : where(s, best.h.company)}`);
      continue;
    }
    // הספק בלי היסטוריה בשום חברה — שורות דומות מכל ספק ומכל חברה
    let found = null;
    for (const { l: h } of (await similarLines(s.company, l.description)).slice(0, 10)) {
      const p = await partHere(s, h);
      if (p) { found = { p, h }; break; }
    }
    if (found) l.part = partOf(found.p, `לפי שורה דומה בקליטה קודמת${where(s, found.h.company)}: "${String(found.h.PDES).slice(0, 40)}"`);
    else if (supGen) l.part = generalPart({ chapter: supGen.BUD_SUBCHAPTERNAME, chapterDes: supGen.BUD_SUBCHAPTERDES, topic: supGen.BUD_SUBTOPICNAME, topicDes: supGen.BUD_SUBTOPICDES }, 'מק"ט כללי, כמו בקליטות קודמות של הספק');
    else l.part = generalPart(general);
  }
}

const codeText = (p) => `*${p.code} ${p.des}*${p.chapter ? ` · ${p.chapterDes || p.chapter} / ${p.topicDes || p.topic || '—'}` : ''}`;

/*
 * 🔒 "בפעם הקודמת הרכש קבע מק"ט X" (#312, 10.12.26): מק"ט שנשמר מתשובה בקישור לרכש (בלי התחברות) לא נקלט לבד — שואלים
 * את העובד, שורה אחר שורה. *כן* 👍 — השורה עליו, והכינוי קבוע מעכשיו; *לא* 👎 — ממשיכים כאילו אין כינוי.
 */
function askAlias(s, l) {
  s.step = 'part_alias';
  s.aliasLine = l.n;
  const p = partOf(l.aliasOffer, 'לפי הרכש');
  return reply(s, [`🔗 *${l.n}.* ${l.description}`, `בפעם הקודמת הרכש קבע מק"ט ${codeText(p)}`, '',
    'לקלוט עליו? *כן* 👍 — ומעכשיו גם בפעם הבאה · *לא* 👎 — להמשיך בלי (לפי הקטלוג וההיסטוריה).'].join('\n'));
}

function answerAlias(user, s, yes) {
  const l = s.lines.find((x) => x.n === s.aliasLine && x.aliasOffer);
  s.aliasLine = null;
  if (l) {
    if (yes) {
      l.part = partOf(l.aliasOffer, 'המק"ט שהרכש קבע — אישרת');
      Parts.confirmAlias(s.company, s.supplier?.code, l.description, l.aliasOffer.PARTNAME, user.id);
    }
    l.aliasOffer = null;
  }
  return askParts(s);
}

function askParts(s) {
  const pendingAlias = s.lines.find((l) => !l.order && l.aliasOffer);
  if (pendingAlias) return askAlias(s, pendingAlias);
  s.step = 'parts';
  const free = s.lines.filter((l) => !l.order && l.part);
  if (!free.length) return askProject(s);
  const same = free.every((l) => l.part.code === free[0].part.code && l.part.chapter === free[0].part.chapter && l.part.topic === free[0].part.topic);
  const body = same
    ? [`🏷 ${free.length > 1 ? `כל ${free.length} השורות` : 'השורה'} ← ${codeText(free[0].part)}`, `   (${free[0].part.why})`]
    : free.map((l) => `*${l.n}.* ${l.description}\n   ← ${codeText(l.part)} (${l.part.why})`);
  return reply(s, ['🏷 *מק"ט, תת פרק ומשאב*', ...body, '',
    '*כן* 👍 — להמשיך. לשנות: מק"ט ("A120-035-010"), או במילים שלכם ("שורה 1 מיזוג אוויר", "שורה 2 עכבר אלחוטי"), או *כללי*.'].join('\n'));
}

/*
 * 🆕 שורות שנשארו על מק"ט כללי 000 — "לשלוח למנהלת הרכש לבניית מק"טים?" (‎pd-parts.js‎, הוחלט 17.11.26).
 * בשונה מדרישת רכש: הקליטה ממשיכה על 000 בכל מקרה; כשהמק"ט נבנה — רק הודעה למקבל.
 * רק כשמוגדרת מנהלת רכש, ורק פעם אחת לכל שורה.
 */
const NO_WORD = /^(לא|אל|ממש לא|no|👎|❌)([\s,.!]|$)/i;
const unbuilt = (s) => (Parts.contact() ? s.lines.filter((l) => !l.order && l.part?.code === '000' && !l.req) : []);
// "לשלוח לרכש?" — הוסר (פער 4, 25.11.26): השורות עוברות אוטומטית כשהקבלה סופית (‎sendToBuild‎). התשובה — לקליטות שכבר עמדו בשאלה
async function answerBuild(user, s, yes) {
  const list = unbuilt(s);
  let note = 'בסדר — ממשיכים על מק"ט כללי 000.';
  if (yes && list.length) {
    const r = await Parts.requestBuild(user, s, list.map((l) => ({ n: l.n, description: l.description, qty: l.qty, unit: l.unit || "יח'", note: '', general: l.part })), { source: 'receipt' });
    note = r.ok ? `📧 נשלח ל*${r.to.name}* במייל: ${list.length === 1 ? 'מק"ט אחד' : `${list.length} מק"טים`} לבנייה בהקדם. הקליטה ממשיכה על 000; כשייבנו — אודיע לך.`
      : '⚠️ לא הצלחתי לשלוח את המייל לרכש — מנהל המערכת קיבל פירוט. הקליטה ממשיכה על 000.';
  }
  for (const l of list) l.req = yes ? 'sent' : 'no';
  const out = await askProject(s);
  if (out?.replies?.length) out.replies[0] = `${note}\n\n${out.replies[0]}`;
  return out;
}

/*
 * 🏗️ קבלה בלי הזמנה, שורות על 000 ← "מק"טים לבנייה" למנהלת הרכש, **אוטומטית** כשהקבלה סופית — בלי שאלה לעובד, הודעה
 * אחת לכל קבלה (הוחלט 20.11.26; פער 4, פרק 15 באפיון המאוחד). שירות קבוע (הובלה, השכרה) — נכנס; אגרות, ארנונה,
 * שכר דירה, שכר טרחה ושוברי תשלום — לא (אין מה לבנות להם מק"ט).
 */
const FEE = /אגר[הות]|ארנונה|שכר\s*דירה|שכ"?ט|שכר\s*טרחה|קנס|ריבית|עמלת?\s*בנק|היטל/;
const toBuild = (s) => (s.order || s.doc?.doc_type === 'payment' || s.noVat ? []
  : s.lines.filter((l) => !l.order && !isCredit(l) && Number(l.qty) !== 0 && l.part?.code === '000' && !l.req && !FEE.test(l.description ?? '')));
async function sendToBuild(user, s) {
  const list = toBuild(s);
  if (!list.length || !Parts.contact()) return '';
  const r = await Parts.requestBuild(user, s, list.map((l) => ({ n: l.n, description: l.description, qty: l.qty, unit: l.unit || "יח'", note: '', general: l.part })), { source: 'receipt' })
    .catch((err) => ({ ok: false, error: err.message }));
  for (const l of list) l.req = r.ok ? 'sent' : 'failed';
  return r.ok ? `🏗️ ${list.length === 1 ? 'שורה אחת נקלטה' : `${list.length} שורות נקלטו`} על מק"ט כללי — עבר ל${r.to.name} (רכש) לבניית מק"ט. בפעם הבאה הבוט ימצא אותו לבד.` : '';
}

async function afterLines(s) {
  await codeLines(s);
  return askParts(s);
}

/**
 * קליטה לעותק הבדיקה, ופרויקט שלא נמצא בו — אולי הוא קיים בחברה האמיתית (test11 הוא עותק
 * מיוני, עם 5 פרויקטים בלבד). אז אומרים זאת במפורש, במקום שה-AI ינחש מתוך רשימת הבדיקה.
 */
async function sandboxNote(s, text, testList) {
  // רק טקסט עם מילה — מספר לבד ("2") אינו שם פרויקט
  if (s.via !== 'sandbox' || !/[\u0590-\u05FFA-Za-z]{2}/.test(String(text ?? ''))) return null;
  const real = companyMatch(s.doc).matched;
  if (!real?.code) return null;
  let hits = [];
  try {
    const list = await projectsOf(real.code);
    hits = Priority.matchProjects(list, text, { all: true });
    if (!hits.length) { const any = Priority.matchProjects(list, text); hits = any.length ? any.filter((p) => p.score === any[0].score) : []; }
  } catch (err) {
    console.error('[משימון] בדיקת פרויקט בחברה האמיתית:', err.message);
    return null;
  }
  if (!hits.length) return null;
  s.projectOptions = testList.slice(0, 9);
  offer(s, s.projectOptions.map((p) => p.des));
  return [`📌 ${hits.slice(0, 3).map((p) => `*${p.des}* (${p.code})`).join(', ')} — קיים ב${real.name} (${real.code}),`,
    `אבל הקליטה הזו היא ל*עותק הבדיקה ${s.company}*, שיש בו רק ${testList.length} פרויקטים. ${real.name} עוד לא פתוחה לקליטה מהבוט.`,
    '', `פרויקטים ב-${s.company}:`, ...s.projectOptions.map((p) => bullet(`${p.des} (${p.code})`)), '', 'בחרו בכפתור, כתבו שם פרויקט, או *ביטול*.'].join('\n');
}

async function askProject(s) {
  if (s.project) return chooseWarehouse(s);
  const all = await projectsOf(s.company);
  // פרויקט אחד בחברה — הוא ברירת המחדל, בלי לשאול
  if (all.length === 1) {
    s.project = all[0];
    return chooseWarehouse(s, `📁 פרויקט: *${all[0].des}* (${all[0].code}) — הפרויקט היחיד בחברה`);
  }
  // רמז מהמסמך — עיר, אתר, מגרש: כל הפרויקטים המתאימים ביותר (גם לפי הכינויים), ואם לא — ה-AI
  const hint = [s.doc.project_hint, s.doc.delivery_place].filter(Boolean).join(' · ');
  // הפרויקט שהמשתמש בחר בפעם האחרונה בחברה הזו. המסמך גובר: כשיש בו רמז (עיר, אתר) — הפרויקט שמתאים לרמז מוצע
  // לאישור; הבחירה האחרונה נקבעת לבד רק כשאין רמז, או כשהיא עצמה מתאימה לרמז
  const last = !s.noPref && prefsOf(s.uid, s.company)?.project;
  const lastP = last && all.find((p) => p.code === last.code);
  const prefNote = (p) => `📁 פרויקט: *${p.des}* (${p.code}) — הבחירה האחרונה שלך\n   לשנות פרויקט — כתבו *פרויקט* ושם ("פרויקט אלעד 49").`;
  if (lastP && !hint) { s.project = lastP; s.projectFrom = 'pref'; return chooseWarehouse(s, prefNote(lastP)); }
  if (hint) {
    const byHint = (await findProjects(all, hint, { strict: false })).list;
    if (lastP && byHint.some((p) => p.code === lastP.code)) { s.project = lastP; s.projectFrom = 'pref'; return chooseWarehouse(s, prefNote(lastP)); }
    s.step = 'project';
    if (byHint.length === 1) {
      s.projectPending = byHint[0];
      return reply(s, `📁 לפי המסמך (${hint}): *${byHint[0].des}* (${byHint[0].code})?\n*כן* 👍 — לשייך, או כתבו פרויקט אחר${lastP ? ` (בפעם האחרונה: ${lastP.des})` : ''}.`);
    }
    if (!byHint.length && lastP) {
      s.projectPending = lastP;
      return reply(s, `📁 במסמך: ${hint} — לא מצאתי פרויקט שמתאים. לשייך ל*${lastP.des}* (${lastP.code}), הבחירה האחרונה שלך?\n*כן* 👍, או כתבו פרויקט אחר.`);
    }
  }
  s.step = 'project';
  if (!Priority.matchProjects(all, hint).length) {
    const note = await sandboxNote(s, hint, all);
    if (note) return reply(s, note);
  }
  s.projectOptions = (await findProjects(all, hint, { strict: false })).list.slice(0, 9);
  // אין הצעה מהמסמך, ובחברה עד 9 פרויקטים — מציגים את כולם (ומחכים לבחירה)
  if (!s.projectOptions.length && all.length <= 9) s.projectOptions = all;
  offer(s, s.projectOptions.map((p) => p.des));
  return reply(s, [`📁 לאיזה פרויקט לשייך?${hint ? ` (במסמך: ${hint})` : ''}`,
    ...s.projectOptions.map((p) => bullet(`${p.des} (${p.code})`)),
    s.projectOptions.length ? '' : `לא מצאתי לפי המסמך פרויקט מתאים מתוך ${all.length} הפרויקטים של החברה.`,
    `${s.projectOptions.length ? 'בחרו בכפתור, או כתבו' : 'כתבו'} במילים שלכם ("אלעד 49", "207", "חיפה עין הים") או קוד (PR…).`].join('\n'));
}

/**
 * "לא ❌" לפרויקט שהוצע — שואלים לאיזה, עם כפתורים: הבחירה האחרונה של העובד קודם, ואז שאר הפרויקטים (כשבחברה
 * עד 9 — כולם ברשימה; יותר — רק הבחירה האחרונה בכפתור, והשאר בשפה חופשית). הפרויקט שנדחה אינו מוצע שוב.
 */
async function askOtherProject(s, rejected) {
  const all = await projectsOf(s.company).catch(() => []);
  const last = !s.noPref && prefsOf(s.uid, s.company)?.project;
  const lastP = last && all.find((p) => p.code === last.code);
  const seen = new Set([rejected?.code]);
  s.projectOptions = [lastP, ...(all.length <= 9 ? all : [])].filter((p) => p && !seen.has(p.code) && seen.add(p.code)).slice(0, 9);
  offer(s, s.projectOptions.map((p) => p.des));
  return reply(s, ['לאיזה פרויקט, אם כך?', ...s.projectOptions.map((p) => bullet(`${p.des} (${p.code})`)),
    `${s.projectOptions.length ? 'בחרו בכפתור, או כתבו' : 'כתבו'} במילים שלכם, או קוד (PR…).`].join('\n'));
}

/**
 * המחסן: מההזמנה, כשיש (ורק אם קיים במסך המחסנים); המחסנים של הפרויקט — ממסך המחסנים, ואם אין
 * שם שיוך, מהקבלות הקודמות — אחד הוא ברירת המחדל, כמה — שואלים עם השמות; אף אחד — מחסן הפרויקט
 * אם קיים, אחרת מחסן ברירת המחדל של החברה (‎warehouseOf‎).
 */
async function chooseWarehouse(s, note = '') {
  const go = async (extra) => {
    // לא עוצרים: המחסן נקבע, ולשינוי — "מחסן" בשלב הנספחים מציג את הרשימה
    const change = extra ? '   לשנות מחסן — כתבו *מחסן*.' : '';
    // 📍 קבלה בלי הזמנה — לאיזה אזור בפרויקט (תת פרק)
    const r = (await chooseArea(s)) ?? askFiles(s);
    // ⚡ במצב המהיר — הפרויקט והמחסן כבר בטיוטא
    const pre = s.fast ? '' : [note, extra, change].filter(Boolean).join('\n');
    return pre ? { ...r, replies: [`${pre}\n\n${r.replies[0]}`] } : r;
  };
  if (s.warehouse) return go('');
  if (s.order?.warehouse && await Priority.warehouseExists(s.company, s.order.warehouse).catch(() => true)) {
    s.warehouse = s.order.warehouse;
    return go(`🏬 מחסן: ${s.warehouse} — מההזמנה`);
  }
  const opts = await Priority.projectWarehouses(s.company, s.project?.code).catch(() => []);
  // המחסן שהמשתמש בחר בפעם האחרונה — לפרויקט הזה; אחרת האחרון בכלל, רק אם הוא מחסן של הפרויקט. לפרויקט בלי מחסנים ידועים —
  // לא המחסן האחרון (באג 15.12.26, GR26000464 ב-a160226: פרויקט 36 קיבל את מחסן 126 של עכו, ופריוריטי העביר את הקבלה
  // לפרויקט של המחסן — 24). אז — ‎warehouseOf‎ (המחסן הנפוץ בקבלות הפרויקט / הראשי)
  const pref = prefsOf(s.uid, s.company);
  const lastW = pref?.byProject?.[s.project?.code] ?? (pref?.warehouse && opts.some((w) => w.code === pref.warehouse) ? pref.warehouse : null);
  if (lastW && await Priority.warehouseExists(s.company, lastW).catch(() => false)) {
    s.warehouse = lastW;
    const name = opts.find((w) => w.code === lastW)?.name || ((await Priority.warehouses(s.company).catch(() => null)) ?? []).find((w) => w.code === lastW)?.name;
    return go(`🏬 מחסן: *${name || lastW}* (${lastW}) — הבחירה האחרונה שלך`);
  }
  if (opts.length === 1) { s.warehouse = opts[0].code; return go(`🏬 מחסן: *${opts[0].name || opts[0].code}* (${opts[0].code})`); }
  if (opts.length > 1) {
    // כמה מחסנים — המחסן הראשי אם הוא ביניהם, אחרת הנפוץ בקבלות הפרויקט. לא עוצרים לשאלה
    const w = opts.find((x) => x.code === mainWh()) ?? opts[0];
    s.warehouse = w.code;
    return go(`🏬 מחסן: *${w.name || w.code}* (${w.code})`);
  }
  s.warehouse = await Priority.warehouseOf(s.company, s.project?.code, mainWh());
  const name = ((await Priority.warehouses(s.company).catch(() => null)) ?? []).find((w) => w.code === s.warehouse)?.name;
  return go(`🏬 מחסן: *${name || s.warehouse}* (${s.warehouse})`);
}

/*
 * 📍 קבלה שלא על בסיס הזמנה — משויכת לאזור בפרויקט (תת הפרק, 01.12.26: "צריכה להשתייך לתת פרק"). האזורים — כמו בדרישת
 * הרכש (‎priority-lists.js‎ ‎areas‎): מכרטיס הפרויקט, או מרשימת מרכזי הרווח. שאלה בכל קבלה (האזור האחרון בפרויקט — הכפתור
 * הראשון, משותף עם דרישת הרכש); אזור אחד — בלי שאלה; אין — כמו קודם. השורות בלי הזמנה נכתבות על תת הפרק של האזור, והמשאב —
 * של הפריט. שורות מההזמנה — כמו בהזמנה.
 */
const freeLines = (s) => (s.lines ?? []).filter((l) => !l.order && !isCredit(l));
const areaName = (a) => a.chapterDes || a.chapter;
async function chooseArea(s) {
  if (s.areaProject !== (s.project?.code ?? null)) { s.area = undefined; s.areaProject = s.project?.code ?? null; }
  if (s.order || s.area !== undefined || !freeLines(s).length || !s.project?.code) return null;
  // 📍 לפי הפרויקט (03.12.26): עובד לפי אזורים — שואלים; לא ("200 בדק", "150 מטה") — תת הפרק שלו, בלי שאלה; חדש — כמו קודם
  const { mode, list, used, fixed } = await Lists.projectAreas(s.company, s.project.code).catch(() => ({ mode: 'none', list: [], used: [] }));
  s.areas = list;
  s.usedAreas = used ?? [];
  s.areaFrom = null;
  if (mode === 'fixed') { s.area = fixed; s.areaFrom = 'project'; return null; }
  if (mode === 'none' || !list.length) { s.area = null; return null; }
  if (list.length === 1) { s.area = list[0]; return null; }
  return askArea(s);
}
const MANY_AREAS = 8;
function askArea(s, head = '📍 *לאיזה אזור בפרויקט שייכת הסחורה?* (תת פרק)', only = null) {
  s.step = 'area';
  const all = s.areas ?? [];
  const pref = prefsOf(s.uid, s.company);
  const last = pref?.buildings?.[s.project?.code];
  const recent = pref?.recentChapters ?? [];
  const used = s.usedAreas ?? [];
  const rank = (a) => (a.chapter === last ? 0 : recent.includes(a.chapter) ? 1 + recent.indexOf(a.chapter) : used.includes(a.chapter) ? 10 + used.indexOf(a.chapter) : 99);
  const list = only ?? all;
  const sorted = only ? list : [...list].sort((a, b) => rank(a) - rank(b));
  const opts = (list.length > MANY_AREAS && !only ? sorted.filter((a) => rank(a) < 99) : sorted).slice(0, 3);
  const btns = offer(s, opts.map(areaName));
  s.areaOptions = opts.map((a, i) => ({ chapter: a.chapter, btn: btns[i] }));
  const shown = list.length > MANY_AREAS ? opts : list;
  return reply(s, [head, ...shown.map((a) => bullet(`${areaName(a)} (${a.chapter})${a.chapter === last ? ' ← הבחירה האחרונה שלך' : ''}`)),
    list.length > MANY_AREAS ? `${opts.length ? 'או ' : ''}כתבו את שם האזור במילים שלכם ("מבנה A", "חניון", "כללי").` : list.length > 3 ? 'או כתבו את שם האזור.' : null,
    '_השורות שלא מהזמנה ייקלטו על תת הפרק של האזור. בפעם הבאה אזכור את הבחירה._'].filter(Boolean).join('\n'));
}
/** תשובה ל"לאיזה אזור?" — כפתור, קוד, שם; כמה התאמות — כפתורים */
async function onArea(s, t) {
  const list = s.areas ?? [];
  const n = String(t ?? '').trim();
  // כפתור שנלחץ מגיע לכאן כמספר האפשרות ("2" — ‎s.choices‎ בראש ‎step‎; סקירה 6.12.26: "לא מצאתי אזור כזה" על הכפתור עצמו)
  const byNum = /^\d{1,2}$/.test(n) && !list.some((x) => x.chapter === n) ? (s.areaOptions ?? [])[Number(n) - 1] : null;
  const byBtn = byNum ?? (s.areaOptions ?? []).find((x) => sameLabel(t, x.btn));
  let a = byBtn ? list.find((x) => x.chapter === byBtn.chapter) : list.find((x) => x.chapter === n || areaName(x) === n);
  if (!a) {
    const hits = Lists.matchAreas(list, n);
    if (hits.length === 1) a = hits[0];
    else if (hits.length > 1) return askArea(s, hits.length > 3 ? `📍 יש כמה כאלה${hits.length > MANY_AREAS ? ' — כתבו שם מדויק יותר' : ''}:` : '📍 לאיזה מהם?', hits.slice(0, MANY_AREAS));
  }
  if (!a) return looksUnrelated(t) ? pass(s, 'לא תשובה לאזור') : { ...askArea(s, '📍 לא מצאתי אזור כזה בפרויקט. לאיזה אזור?'), miss: true };
  s.area = a;
  s.areaFrom = 'user';
  s.areaProject = s.project?.code ?? null;
  const pref = prefsOf(s.uid, s.company);
  Prefs.set(s.uid, s.company, 'buildings', { ...(pref?.buildings ?? {}), [s.project.code]: a.chapter });
  Prefs.set(s.uid, s.company, 'recentChapters', [a.chapter, ...(pref?.recentChapters ?? []).filter((x) => x !== a.chapter)].slice(0, 5));
  const r = askFiles(s);
  return { ...r, replies: [`📍 אזור בפרויקט: *${areaName(a)}* (${a.chapter})\n\n${r.replies[0]}`] };
}

function askFiles(s) {
  s.step = 'files';
  // ⚡ במצב המהיר — במקום "נספחים": הטיוטא לבדיקה, לפני שנכתב משהו בפריוריטי
  if (s.fast) return reply(s, fastText(s));
  return reply(s, ['📎 *נספחים* — יש עוד מסמכים לצרף (תעודה נוספת, תמונה של הסחורה)? שלחו אותם עכשיו, אחד אחרי השני.',
    'כשסיימתם, או אם אין — *סיום* 👍.'].join('\n'));
}

// ---------------------------------------------------------------------------
// ⚡ המצב המהיר (‎fast-mode.js‎, הוחלט 15.12.26): טיוטא אחת לפני הכתיבה, ובלי שאלות באמצע כשיש ברירת מחדל
// ---------------------------------------------------------------------------

/** הטיוטא — לפני הכתיבה (‎gr‎ ריק) או כפי שנפתחה בפריוריטי. השורות — מהקליטה, באותם מספרים בשני השלבים */
function fastText(s, gr = null) {
  const d = s.doc ?? {};
  const pay = gr?.MED_MXPAYCODE || (s.payCode ?? defPay());
  const head = [
    gr ? `📦 *קבלת סחורה ${gr.DOCNO}* — טיוטא בפריוריטי` : '📦 *קבלת סחורה — טיוטא לבדיקה* (עוד לא נכתב בפריוריטי)',
    companyLine(s),
    `🚚 ספק: *${s.supplier?.name ?? '—'}*${s.supplier?.code ? ` (${s.supplier.code})` : ''}`,
    `📄 ${docName(d)} ${d.doc_number ?? ''}${d.date ? ` · ${ymdHe(d.date)}` : ''}`.trim(),
    `🧾 הזמנה: ${s.order ? s.order.ordname : 'ללא הזמנה'}`,
    s.project ? `📁 פרויקט: *${s.project.des}* (${s.project.code})${s.projectFrom === 'pref' ? ' — הבחירה האחרונה שלך' : ''}` : null,
    s.warehouse ? `🏬 מחסן: ${gr?.TOWARHSDES ? `${gr.TOWARHSDES} (${s.warehouse})` : s.warehouse}` : null,
    s.area ? `📍 אזור בפרויקט: *${areaName(s.area)}* (${s.area.chapter})` : null,
    `💳 תנאי תשלום: ${Priority.payLabel(pay)}${dueText(s, pay)}`,
    s.noVat ? '🧾 ללא מע"מ' : null,
    ...(d.warnings ?? []).map((w) => `⚠️ ${w}`)
  ];
  const net = (l) => Number(l.qty) * Number(l.price ?? 0) * (1 - (Number(l.discount) || 0) / 100);
  const lines = (s.lines ?? []).map((l) => {
    const top = `*${l.n}.* ${l.description}`;
    if (Number(l.qty) === 0) return `${top}\n   ❌ לא התקבל — לא נקלט`;
    const amount = `   ${qtyText(l.qty)}${l.unit ? ` ${l.unit}` : ''}${l.price != null ? ` × ${money(l.price)}${l.discount ? ` −${l.discount}%` : ''} = *${money(net(l))}*` : ''}`;
    const where = l.order ? `   🧾 ${l.order.ordname}/${l.order.line}${Number(l.qty) > l.order.balance ? ' ⚠️ יותר מהיתרה' : ''}${l.order.confidence === 'low' ? ' ❓ התאמה לא ודאית' : ''}`
      : isCredit(l) ? '   ➖ הנחה / זיכוי'
        : s.order && !hasPart(l) ? '   ⚠️ לא בהזמנה ובלי מק"ט — לא ייקלט, יעבור לרכש'
          : `   🏷 ${l.part?.code && l.part.code !== '000' ? `${l.part.code} ${l.part.des ?? ''}`.trim() : '000 מק"ט כללי'}`;
    const open = l.unclear && (l.options?.length ?? 0) > 1 ? `   ❓ לא ברור — ${l.options.map(qtyText).join(' או ')}?` : '';
    return [top, amount, where, l.handwritten ? `   ✍️ ${l.handwritten}` : '', open].filter(Boolean).join('\n');
  });
  const before = s.doc?.totals?.before_vat;
  const check = (x) => (!before ? null : Math.abs(x - before) < 1 ? `✅ תואם למסמך (${money(before)} לפני מע"מ)` : `⚠️ במסמך לפני מע"מ: ${money(before)} — הפרש ${money(Math.round((x - before) * 100) / 100)}`);
  let totals;
  if (gr) totals = [`לפני מע"מ: ${money(gr.DISPRICE)} · מע"מ: ${money(gr.VAT)}`, `*סה"כ: ${money(gr.TOTPRICE)}*`, check(gr.DISPRICE)];
  else {
    const pct = !s.order ? Number(s.doc?.totals?.doc_discount_pct) || 0 : 0;
    const sum = Math.round((s.lines ?? []).filter((l) => !(s.order && !l.order && !hasPart(l) && !isCredit(l))).reduce((a, l) => a + net(l), 0) * (1 - (pct >= 0.1 ? pct : 0) / 100) * 100) / 100;
    totals = [`*לפני מע"מ: ${money(sum)}*${pct >= 0.1 ? ` (אחרי הנחת מסמך ${pct}%)` : ''}`, check(sum)];
  }
  const foot = gr
    ? ['*סיום* 🏁 — הקבלה הופכת ל*סופית*.', 'לשנות — כתבו במילים שלכם, והטיוטא בפריוריטי מתעדכנת.', '*ביטול* 🗑️ — מבטל את הטיוטא (אחרי שאלת אישור).']
    : ['*פתח טיוטה* ✅ — נכתב לפריוריטי כטיוטא.', 'לשנות — כתבו במילים שלכם: "שורה 2: 5 ולא 6", "בלי שורה 3", "פרויקט …", "אזור …", "ספק …", "שורה 1 מק"ט …".'];
  return [...head.filter(Boolean), '', ...lines, '', ...totals.filter(Boolean), `📎 צילומים: ${(s.files ?? []).length}`, '', ...foot, FastMode.FOOTER].join('\n');
}

/** הטיוטא שוב, עם מה שהשתנה בראש */
function fastAgain(s, note) {
  const r = askFiles(s);
  return { ...r, keep: note ? [note] : [], replies: [[note, r.replies[0]].filter(Boolean).join('\n\n')] };
}

/** מה שנכתב בפריוריטי — כדי לא לכתוב שוב טיוטא שלא השתנתה */
const fingerprint = (s) => JSON.stringify({ sup: s.supplier?.code, proj: s.project?.code, wh: s.warehouse, area: s.area?.chapter ?? null, pay: s.payCode ?? null, vat: Boolean(s.noVat),
  ord: s.order?.ordname ?? null, lines: (s.lines ?? []).map((l) => [l.description, Number(l.qty), l.part?.code ?? null, l.part?.chapter ?? null, l.order?.line ?? null, l.price ?? null]) });

/** התשובה שהבוט נותן לבד לשאלה שיש לה ברירת מחדל. ‎null‎ — שאלה אמיתית: עוצרים */
function fastAnswer(s) {
  if (!s?.fast || s.talk || s.pendingNew || s.pendingList || s.confirmCancel || s.confirmFinal || s.warehouseRetry) return null;
  switch (s.step) {
    case 'doctype': case 'header': return 'כן';
    case 'order': return 'בלי הזמנה';
    case 'lines': return (s.lines ?? []).some((l) => l.unclear && (l.options?.length ?? 0) > 1) ? null : 'כן';
    case 'parts': return s.partOptions?.length ? null : 'כן';
    case 'chapter': return s.chapterSuggestion ? 'כן' : null;
    case 'project': return s.projectPending ? 'כן' : null;
    case 'area': {
      // הבחירה האחרונה בפרויקט — בלי לעצור (מוצגת בטיוטא); אין — שואלים
      const last = prefsOf(s.uid, s.company)?.buildings?.[s.project?.code];
      return (last && (s.areaOptions ?? []).find((x) => x.chapter === last)?.btn) || null;
    }
    case 'files': return s.draftDocno ? FastMode.BTN_OPEN : null;
    default: return null;
  }
}

/** עונה לבד על השאלות שיש להן ברירת מחדל, עד הטיוטא או עד שאלה אמיתית. מה שנאמר בדרך (‎keep‎) — בראש */
async function fastDrive(user, s0, out, allow) {
  const keep = [...(out?.keep ?? [])];
  for (let i = 0; i < 12; i++) {
    if (!out || out.s === null || out.pass || out.goBack) break;
    const s = out.s ?? s0;
    const a = fastAnswer(s);
    if (a === null) break;
    const was = `${s.step}|${s.lastPrompt}`;
    const next = await stepCore(user, s, a, null, allow);
    if (!next) break;
    keep.push(...(next.keep ?? []));
    out = { ...next, files: [...(out.files ?? []), ...(next.files ?? [])] };
    const ns = out.s ?? s;
    if (out.s !== null && `${ns.step}|${ns.lastPrompt}` === was) break;
  }
  const extra = keep.filter((k) => k && !String(out?.replies?.[0] ?? '').includes(k));
  if (out && extra.length) out = { ...out, replies: [[...extra, out.replies?.[0] ?? ''].filter(Boolean).join('\n\n'), ...(out.replies ?? []).slice(1)] };
  return out;
}

/*
 * 📍 "אזור …" / "איזור בפרויקט …" / "תת פרק …" — שינוי האזור (סקירה 15.12.26: "איזור בפרויקט כללי" נקרא כחיפוש מק"ט, והקבלה
 * נסגרה על האזור הקודם). ‎[1]‎ — מה שאחרי (שם האזור).
 */
const AREA_CMD = /^\s*(?:(?:לשנות|שנה|תשנה|תחליף|להחליף)\s+(?:את\s+)?)?(?:ה)?(?:תת\s*פרק|אי?זור)(?:\s+(?:אחר|ב?פרו+י+קט|של\s+הפרו+י+קט))?(?=[\s:\-–]|$)\s*(?:ל(?=\S))?[:\-–]?\s*([\s\S]*)$/;
const FAST_OTHER = /^\s*(?:(?:לשנות|שנה|תשנה|תחליף|להחליף)\s+(?:את\s+)?)?(?:ה)?(?:פרו+י+קט|פרוקט|תת\s*פרק|אי?זור|מחסן|מחסנים|רשימת\s*מחסנים)(?=[\s:\-–]|$)/;
const FAST_PART = /מק"?ט|מקט|(?:^|\s)כללי(?:\s|$)|000/;

/** שינוי בטיוטא לבדיקה (לפני הכתיבה). ‎null‎ — לא שינוי שזוהה כאן (הלאה: פרויקט / אזור / מחסן, ובן השיח) */
async function fastPreviewEdit(user, s, t) {
  if (FastMode.OPEN.test(t) || sameLabel(t, FastMode.BTN_OPEN) || DONE_FILES.test(t) || YES.test(t)) return fastOpen(user, s);
  if (NO_VAT_TEXT.test(t)) { s.noVat = true; s.noVatBy = 'user'; return fastAgain(s, '🧾 עודכן: ללא מע"מ'); }
  if (WITH_VAT_TEXT.test(t.trim())) { s.noVat = false; s.noVatBy = 'user'; return fastAgain(s, '🧾 עודכן: עם מע"מ'); }
  if (isNewSupplier(t)) return askSupplierDocs(user, s);
  // ספק אחר / הזמנה — דרך השלב שלהם, והבוט חוזר לבד לטיוטא
  if (SUPPLIER_CMD.test(t)) { s.step = 'header'; return stepCore(user, s, t, null); }
  if (/PO\s*\d+/i.test(t)) { s.step = 'order'; return stepCore(user, s, t, null); }
  if (s.order && /^(?:בלי|ללא)\s*הזמנה/.test(t)) {
    s.order = null; s.ordersChecked = false;
    for (const l of s.lines) l.order = null;
    await codeLines(s);
    return fastAgain(s, '🧾 עודכן: בלי הזמנה');
  }
  // פרויקט / אזור / מחסן — לפני המק"ט: "פרויקט כללי", "אזור כללי" אינם "מק"ט כללי" (סקירה 15.12.26)
  if (FAST_OTHER.test(t)) return null;
  if (FAST_PART.test(t) && /שורה|שורות|כל/.test(t)) {
    const lm = t.match(/שורה\s*(\d+)/);
    const l = lm && s.lines.find((x) => x.n === Number(lm[1]));
    if (lm && !l) return fastAgain(s, `אין שורה ${lm[1]}.`);
    if (l?.order) return fastAgain(s, `שורה ${l.n} מההזמנה ${l.order.ordname} — המק"ט שלה מההזמנה.`);
    s.step = 'parts';
    return stepCore(user, s, t, null);
  }
  return fastLineEdit(user, s, t);
}

/** כמות, תיאור, שורה שחסרה, "בלי שורה 3" — על שורות הקליטה. ‎null‎ — לא שינוי בשורות */
async function fastLineEdit(user, s, t) {
  const typed = typedQty(s, t);
  if (typed) { const ch = applyUpdates(s, typed); if (ch.length) return fastAgain(s, `✏️ ${ch.join(' · ')}`); }
  const exact = LineCmd.parse(t);
  const out = (exact && LineCmd.asReceiptReply(exact)) || (Claude.isEnabled() ? await understandReply(s, t).catch(() => null) : null);
  if (!out || out.action === 'unrelated') return null;
  if (out.action === 'confirm') return fastOpen(user, s);
  if (out.action === 'cancel') return cancel(user, s).then((r) => ({ s: null, ...r }));
  if (out.action === 'photo') { const r = await rebuildFromLastPhoto(user, s); if (r) return r; }
  const changed = [];
  if (out.action === 'rename') {
    for (const r of out.renames ?? []) {
      const l = s.lines.find((x) => x.n === r.line);
      const des = String(r.description ?? '').trim();
      if (!l || !des) continue;
      changed.push(`שורה ${l.n}: "${l.description}" ← "${des}"`);
      l.description = des;
      if (s.doc.lines?.[l.n - 1]) s.doc.lines[l.n - 1].description = des;
    }
    if (changed.length) s.corrections = [...(s.corrections ?? []), `תיאור: ${changed.join('; ')}`];
  }
  if (out.action === 'add') {
    for (const a of out.adds ?? []) {
      const p = await Priority.findPartExact(s.company, a.description).catch(() => null);
      s.lines.push({ n: s.lines.length + 1, description: a.description, supplierCode: '', qty: a.qty, unit: a.unit, price: a.unit_price, discount: 0, handwritten: '', unclear: false, options: [],
        part: p ? partOf(p, 'תיאור זהה בקטלוג') : null, added: true });
      changed.push(`נוספה: ${a.description} ${qtyText(a.qty)} × ${money(a.unit_price)}`);
    }
    if (changed.length) s.corrections = [...(s.corrections ?? []), `נוספו ע"י המקבל: ${changed.join('; ')}`];
  }
  if (out.action === 'answer' && out.choice) {
    const l = s.lines.find((x) => x.unclear);
    const v = Number(String(out.choice).replace(/[^\d.]/g, ''));
    if (l && Number.isFinite(v) && v >= 0) {
      const opts = l.options ?? [];
      l.qty = opts.includes(v) || !(v >= 1 && v <= opts.length) ? v : opts[v - 1];
      l.unclear = false;
      changed.push(`${l.description}: ${qtyText(l.qty)}`);
    }
  }
  if (out.action === 'update') changed.push(...applyUpdates(s, out));
  if (changed.length) return fastAgain(s, `✏️ ${changed.join(' · ')}`);
  if (out.question) return fastAgain(s, `❓ ${out.question}`);
  return null;
}

/** "פתח טיוטה": לפריוריטי. טיוטא שכבר נפתחה ושונתה — הכותרת מתעדכנת והשורות נכתבות מחדש באותו GR */
async function fastOpen(user, s) {
  const open = (s.lines ?? []).find((l) => l.unclear && (l.options?.length ?? 0) > 1);
  if (open) { s.step = 'lines'; return reply(s, `❓ קודם שורה ${open.n} (${open.description}): ${open.options.map(qtyText).join(' או ')}?`); }
  if (!s.draftDocno) return draftAndShow(user, s);
  s.docno = s.draftDocno;
  s.draftDocno = null;
  if (fingerprint(s) === s.draftPrint) return showDraft(s, [], user);
  const h = s.draftHead ?? {};
  const fields = {};
  if (s.supplier?.code && s.supplier.code !== h.supplier) fields.SUPNAME = s.supplier.code;
  if (s.project?.code && s.project.code !== h.project) fields.PROJDOCNO = s.project.code;
  if ((s.payCode ?? defPay()) !== h.pay) fields.MED_MXPAYCODE = s.payCode ?? defPay();
  if (s.noVat && !h.noVat) fields.TAXCODE = noVat();
  const problems = [];
  // 📁 פריוריטי לא מחליף פרויקט / ספק בתעודה שיש בה שורות ("לא ניתן לרשום פרויקט לתעודה עם פירוט", test11 15.12.26):
  // השורות נמחקות קודם (‎s.rebuild‎ כותב אותן מחדש ממילא), ואז הכותרת
  if (fields.PROJDOCNO || fields.SUPNAME) {
    await Priority.deleteLines(s.company, s.docno).catch((err) => problems.push({ err: `מחיקת השורות לפני עדכון הכותרת: ${err.message}` }));
  }
  if (Object.keys(fields).length) {
    const ok = await Priority.setHeader(s.company, s.docno, fields).then(() => true, (err) => {
      problems.push({ what: `${fields.SUPNAME ? 'הספק' : fields.PROJDOCNO ? 'הפרויקט' : 'הכותרת'} לא עודכן בטיוטא — הטיוטא נשארה כמו שהייתה. אפשר *ביטול* וקליטה מחדש`, err: `עדכון כותרת ${JSON.stringify(fields)}: ${err.message}` });
      return false;
    });
    // נדחה — המסך מציג את מה שבפריוריטי, לא את השינוי שלא נקלט
    if (!ok && s.draftHeadState) Object.assign(s, JSON.parse(s.draftHeadState));
  }
  s.rebuild = true;
  const out = await draftAndShow(user, s);
  if (!problems.length) return out;
  alertAdmins(user, s, 'הכותרת לא עודכנה בטיוטא', problems.map((p) => p.err));
  return { ...out, replies: [`⚠️ ${problems.map((p) => p.what).join('. ')}.\n\n${out.replies?.[0] ?? ''}`, ...(out.replies ?? []).slice(1)] };
}

/**
 * שינוי בשפה חופשית על טיוטא שכבר בפריוריטי: הקליטה חוזרת לרגע לטיוטא לבדיקה (בלי מספר), השינוי נעשה שם
 * (גם בשאלה, אם צריך), והבוט כותב לבד את הטיוטא המעודכנת (‎fastAnswer‎ ← ‎fastOpen‎). לא הובן — הטיוטא כמו שהיא.
 */
async function fastReopen(user, s, t, allow) {
  s.draftDocno = s.docno;
  s.docno = null;
  s.step = 'files';
  const out = await step(user, s, t, null, allow);
  const ns = out?.s === undefined ? s : out?.s;
  if (out && !out.miss && !out.pass && ns !== null) return out;
  if (out?.s === null) return out;
  s.docno = s.draftDocno;
  s.draftDocno = null;
  s.step = 'review';
  if (out?.pass) return pass(s, 'לא תשובה על הטיוטא');
  return reply(s, `לא הבנתי מה לשנות בטיוטא. כתבו למשל "שורה 2: 5 ולא 6", "בלי שורה 3", "אזור חניון", "פרויקט …", "ספק …" — או *סיום* 🏁.`);
}

/** "מחסן" בשלב הנספחים — רשימת המחסנים של החברה, לבחירה בכפתור או בשם */
async function listWarehouses(s) {
  const all = ((await Priority.warehouses(s.company).catch(() => null)) ?? []).slice(0, 9);
  if (!all.length) return reply(s, `🏬 המחסן: *${s.warehouse}*. לא הצלחתי לקרוא את רשימת המחסנים. כתבו *סיום* להמשך.`);
  // המחסן הנוכחי — לא ככפתור (אין מה לבחור בו)
  const list = [...all.filter((w) => w.code !== s.warehouse), ...all.filter((w) => w.code === s.warehouse)];
  s.warehouseChoices = list.map((w) => ({ code: w.code, name: w.name }));
  offer(s, list.filter((w) => w.code !== s.warehouse).map((w) => w.name || w.code));
  return { s, replies: [['🏬 לאיזה מחסן לשייך?', ...list.map((w) => bullet(`${w.name || w.code} (${w.code})${w.code === s.warehouse ? ' ← עכשיו' : ''}`)), '', 'בחרו בכפתור, או כתבו את שם המחסן.'].join('\n')] };
}

async function createDraft(user, s) {
  const c = s.company;
  // החברה נסגרה לכתיבה (PRIORITY_COMPANIES) מאז שהקליטה התחילה — לא כותבים כלום, וגם לא מנסים מחסנים אחרים
  if (!Priority.allowed().includes(c) || !Access.filterForUser(s.uid, [c]).length) return { closed: true };
  // המחסן — נבדק מול מסך המחסנים לפני הקליטה; פריוריטי בכל זאת דוחה אותו — Main
  if (!s.warehouse || !(await Priority.warehouseExists(c, s.warehouse).catch(() => true))) s.warehouse = await Priority.warehouseOf(c, s.project?.code, mainWh());
  const head = { supname: s.supplier.code, booknum: s.doc.doc_number, date: s.doc.date || null, project: s.project?.code, warehouse: s.warehouse, payCode: s.payCode ?? defPay() };
  let docno;
  // בנייה מחדש של השורות (טבלה שנשלחה בבדיקת הטיוטא): אותו GR — מוחקים את השורות וכותבים מחדש
  if (s.docno && s.rebuild) {
    await Priority.deleteLines(c, s.docno);
    docno = s.docno;
  }
  if (!docno) try {
    docno = await Priority.createReceipt(c, head);
  } catch (err) {
    // פריוריטי דחה את הכותרת — מנסים מחסנים אחרים של החברה (של הפרויקט, ברירת המחדל, השאר)
    const first = s.warehouse;
    const alt = [...new Set([
      ...(await Priority.projectWarehouses(c, s.project?.code).catch(() => [])).map((w) => w.code),
      await Priority.defaultWarehouse(c, mainWh()).catch(() => mainWh()),
      ...((await Priority.warehouses(c).catch(() => null)) ?? []).map((w) => w.code)
    ])].filter((w) => w && w !== first).slice(0, 3);
    for (const w of alt) {
      try {
        docno = await Priority.createReceipt(c, { ...head, warehouse: w });
        console.error(`[משימון] קבלת סחורה: מחסן ${first} נדחה (${err.message}), נקלט ל-${w}`);
        s.warehouseNote = `מחסן ${first} נדחה בפריוריטי, נקלט ל-${w}`;
        s.warehouse = w;
        break;
      } catch { /* הבא */ }
    }
    if (!docno) return { failed: err, tried: [first, ...alt] };
  }
  s.docno = docno;
  markOpened(user.id);
  Chain.progress(user.id, 'receipt', { stage: 'draft', docno, company: c, supplier: s.supplier?.name ?? '', note: MyDocs.itemsNote(s.lines) });
  // פריוריטי מציב בפתיחה את מחסן הפרויקט, גם כשנשלח מחסן אחר — מעדכנים למחסן שנבחר (לפני השורות, שיורשות אותו)
  if (s.warehouse) await Priority.setHeader(c, docno, { TOWARHSNAME: s.warehouse }).catch((err) => console.error(`[משימון] מחסן ${s.warehouse} ל-${docno}:`, err.message));
  await keepProject(c, docno, s);
  rememberPrefs(user.id, s);
  save(user.id, s);
  const problems = [];
  if (s.noVat) {
    await Priority.setHeader(c, docno, { TAXCODE: noVat() })
      .catch((err) => problems.push({ what: 'הקבלה נקלטה עם מע"מ — שנו בפריוריטי ל"ללא מע"מ"', err: `קוד מס ${noVat()}: ${err.message}` }));
  }
  // 📎 הנספחים — לפני השורות: בחברה שבה פריוריטי דוחה שורה כשאין עדיין תעודה בנספחים ("חובה לצרף תעודת משלוח
  // חתומה…") כל השורות נפלו, גם על 000 (סקירה 6.12.26, GR26000412)
  for (const f of s.files.filter((x) => !x.attached)) {
    try {
      f.attached = true;
      await Priority.attach(c, docno, { buf: fs.readFileSync(f.path), mime: f.mime, description: f.label === 'מסמך ראשי' ? `${docName(s.doc)} ${s.doc.doc_number}`.slice(0, 32) : f.label });   // התיאור בפריוריטי נחתך אחרי ~32 תווים
    } catch (err) {
      problems.push({ what: `${f.label === 'מסמך ראשי' ? 'צילום המסמך' : f.label} לא צורף לנספחים`, err: `נספח ${f.label}: ${err.message}` });
    }
  }
  // כמות 0 — לא התקבל; כמות במינוס — שורת הנחה / זיכוי מהמסמך, נקלטת כמו שהיא
  for (const l of s.lines.filter((x) => Number(x.qty) !== 0 && Number.isFinite(Number(x.qty)))) {
    l.skipped = false;
    // קבלה מול הזמנה: שורה שלא בהזמנה ובלי מק"ט — לא נקלטת על 000; עוברת לרכש (‎extraLines‎ ← ‎buyer-notices.js‎)
    if (noGeneral(s) && !l.order && !isCredit(l) && !hasPart(l)) {
      l.skipped = true;
      (s.notes ??= []).push(`שורה ${l.n} (${l.description}) — לא בהזמנה ובלי מק"ט: לא נקלטה, עברה לרכש`);
      continue;
    }
    try {
      if (l.order) await Priority.addOrderLine(c, docno, { ordname: l.order.ordname, line: l.order.line, qty: l.qty });
      else if (l.part && l.part.code !== '000') {
        // המק"ט כבר נדחה בפרויקט הזה — ישר לקידוד שנקלט בפעם הקודמת, בלי לנסות שוב (סקירה 24.11: 4 פעמים ברצף)
        const known = rejectedPart(c, s.project?.code, l.part.code);
        if (known) throw Object.assign(new Error(known.why), { known });
        try {
          await Priority.addFreeLine(c, docno, { part: l.part.code, qty: l.qty, price: l.price, discount: l.discount, chapter: s.area?.chapter ?? l.part.chapter, topic: l.part.topic });
        } catch (err) {
          if (!/שלם/.test(err.message) || Number.isInteger(Number(l.qty))) throw err;
          // היחידה של הפריט מקבלת רק כמות שלמה — כמות 1 בסכום השורה
          const net = Math.round(Number(l.qty) * Number(l.price) * (1 - (Number(l.discount) || 0) / 100) * 100) / 100;
          await Priority.addFreeLine(c, docno, { part: l.part.code, qty: 1, price: net, discount: 0, chapter: s.area?.chapter ?? l.part.chapter, topic: l.part.topic });
        }
      } else {
        const chap = s.area?.chapter ?? l.part?.chapter ?? s.chapter?.chapter;
        const topic = l.part?.topic ?? s.chapter?.topic;
        // הפריט הכללי נמדד ב"יח'" ומקבל רק כמות שלמה. כמות שבורה (2.3 מ"א) — כמות 1 בסכום השורה
        // אחרי ההנחה, והכמות והיחידה המקוריות בתחילת התיאור (נחתך אחרי 48 תווים). כך הסכום נשאר מדויק
        const whole = Number.isInteger(Number(l.qty));
        const net = Math.round(Number(l.qty) * Number(l.price) * (1 - (Number(l.discount) || 0) / 100) * 100) / 100;
        await Priority.addFreeLine(c, docno, whole
          ? { part: '000', description: l.description, qty: l.qty, price: l.price, discount: l.discount, chapter: chap, topic }
          : { part: '000', description: `${qtyText(l.qty)} ${l.unit ?? ''} · ${l.description}`.replace(/\s+·/, ' ·'), qty: 1, price: net, discount: 0, chapter: chap, topic });
      }
    } catch (err) {
      // רשת ביטחון: השורה נדחתה (מק"ט בלי תת פרק, יחידה, פריט לא פעיל…) — שוב על מק"ט כללי 000, תת פרק 101 כללי
      // ומשאב 98-10 כללי, עם התיאור מהמסמך. לא קיים בחברה (עותק הבדיקה) — הקידוד הכללי הנפוץ שלה. נכשל — רק אז העובד רואה
      if (l.order) { problems.push({ what: `שורה ${l.n} (${l.description}) לא נקלטה`, err: `שורה ${l.n}: ${err.message}` }); continue; }
      if (noGeneral(s) && !isCredit(l)) {
        // קבלה מול הזמנה — בלי 000: השורה לא נקלטת ועוברת לרכש, והפירוט למנהלי המערכת
        l.skipped = true;
        (s.notes ??= []).push(`שורה ${l.n} (${l.description}) — ${l.part?.code ?? ''} נדחה בפריוריטי: לא נקלטה, עברה לרכש`);
        problems.push({ what: null, err: `שורה ${l.n}: ${l.part?.code ?? ''} נדחה (${err.message}) — קבלה מול הזמנה, לא נקלטה על 000` });
        continue;
      }
      const whole = Number.isInteger(Number(l.qty));
      const net = Math.round(Number(l.qty) * Number(l.price) * (1 - (Number(l.discount) || 0) / 100) * 100) / 100;
      const line = { part: '000', description: whole ? l.description : `${qtyText(l.qty)} ${l.unit ?? ''} · ${l.description}`,
        qty: whole ? l.qty : 1, price: whole ? l.price : net, discount: whole ? l.discount : 0 };
      let used = null, last = null;
      // 📍 האזור נשאר — קודם על תת הפרק של האזור, ורק אחר כך הקידוד הכללי כמו שהוא
      const codings = [err.known, Settings.generalCoding(), await GrLines.generalCoding(c).catch(() => null)].filter(Boolean);
      for (const g of s.area && !isCredit(l) ? codings.flatMap((x) => [{ ...x, chapter: s.area.chapter, chapterDes: s.area.chapterDes }, x]) : codings) {
        try { await Priority.addFreeLine(c, docno, { ...line, chapter: g.chapter, topic: g.topic }); used = g; break; } catch (e) { last = e; }
      }
      if (used && err.known) {
        (s.notes ??= []).push(`שורה ${l.n} (${l.description}) נקלטה על מק"ט כללי 000, ${used.chapter} ${used.chapterDes ?? ''} / ${used.topic} ${used.topicDes ?? ''} — ${l.part.code} לא פתוח בפרויקט הזה (נדחה כבר בקליטה קודמת)`.replace(/\s+\//, ' /'));
      } else if (used) {
        // רק דחייה של הקידוד (תת פרק / משאב) — לא תקלת רשת רגעית
        if (l.part?.code && l.part.code !== '000' && Priority.isCodingError(err)) rememberRejected(c, s.project?.code, l.part.code, used, err.message);
        (s.notes ??= []).push(`שורה ${l.n} (${l.description}) נקלטה על מק"ט כללי 000, ${used.chapter} ${used.chapterDes} / ${used.topic} ${used.topicDes}${l.part?.code && l.part.code !== '000' ? ` — ${l.part.code} נדחה בפריוריטי` : ''}`);
        problems.push({ what: null, err: `שורה ${l.n}: ${l.part?.code ?? ''} נדחה (${err.message}), נקלטה על 000 ${used.chapter}/${used.topic}` });
      } else {
        problems.push({ what: `שורה ${l.n} (${l.description}) לא נקלטה`, err: `שורה ${l.n}: ${err.message} / 000: ${last?.message}`, lineFail: err.message });
      }
    }
  }
  // הנחת מסמך — רק הנחה של ממש (לא עיגול של אגורות, ולא "הנחה" שלילית)
  if (!s.order && s.doc.totals?.doc_discount_pct >= 0.1) {
    await Priority.setHeader(c, docno, { PERCENT: s.doc.totals.doc_discount_pct }).catch((err) => problems.push({ what: 'הנחת המסמך לא נקלטה', err: `הנחת מסמך: ${err.message}` }));
  }
  // פרטים (‎DETAILS‎, עד 24 תווים) — שם המקבל ומספר התעודה; מוצג ברשימת התעודות בחשבונית הספק
  await Priority.setHeader(c, docno, { DETAILS: receiverDetails(user, s.doc.doc_number) }).catch(() => {});
  s.rebuild = false;
  // דו-שיח פנימי שנכשל — לא משהו שהעובד יכול לתקן; רק למנהל
  await writeDialog(user, s).catch((err) => problems.push({ what: null, err: `דו-שיח פנימי: ${err.message}` }));
  return sameLineFailures(problems, s.lines.filter((x) => Number(x.qty) !== 0 && Number.isFinite(Number(x.qty)) && !x.skipped).length);
}

/**
 * ⚠️ כמה שורות שנדחו מאותה סיבה בפריוריטי — משפט אחד לעובד, עם הסיבה (ולא "שורה N לא נקלטה" לכל שורה; סקירה 6.12.26:
 * 8 משפטים זהים). הפירוט לכל שורה נשאר למנהלי המערכת (‎err‎).
 */
function sameLineFailures(problems, total) {
  const by = new Map();
  for (const p of problems.filter((x) => x.lineFail)) by.set(p.lineFail, [...(by.get(p.lineFail) ?? []), p]);
  return problems.flatMap((p) => {
    const same = p.lineFail ? by.get(p.lineFail) : null;
    if (!same || same.length < 2) return [p];
    const reason = String(p.lineFail).trim().replace(/[.\s]+$/, '');
    const head = same.length === total ? `${same.length} השורות` : `${same.length} שורות`;
    return [{ ...p, what: p === same[0] ? `${head} לא נקלטו — פריוריטי: "${reason}"` : null }];
  });
}

/** "ישראל כהן 643340" — השם מתקצר כך שהמספר תמיד נכנס ב-24 התווים */
function receiverDetails(user, number) {
  const num = String(number ?? '').slice(0, 20);
  const name = String(user?.full_name || user?.name || '').trim().replace(/\s+/g, ' ');
  if (!name) return num;
  return `${name.slice(0, Math.max(0, 23 - num.length)).trim()} ${num}`.trim();
}

function writeDialog(user, s) {
  const d = s.doc;
  const short = s.lines.filter((l) => l.order && l.qty < l.order.balance).map((l) => `${l.description}: התקבלו ${qtyText(l.qty)} מתוך יתרה ${qtyText(l.order.balance)}`);
  return Priority.setDialog(s.company, s.docno, [
    'קבלת סחורה דרך בוט משימון',
    `התקבל ע"י: ${user.full_name} | ${nowHe()}`,
    `מסמך מקור: ${docName(d)} ${d.doc_number} של ${s.supplier.name}, מצורף בנספחים`,
    d.supplier_order_ref ? `הזמנה אצל הספק: ${d.supplier_order_ref}` : null,
    d.detail ? `פירוט השורות: מתוך ${detailName(d.detail)}` : null,
    d.date || d.delivery_place ? `אספקה: ${[ymdHe(d.date), d.delivery_place].filter(Boolean).join(', ')}` : null,
    d.purchase_type !== 'unknown' ? `סוג רכש: ${d.purchase_type === 'site' ? 'אתרי' : 'משרדי'}` : null,
    s.noVat ? `מע"מ: קוד ${noVat()} ${(Priority.TAX_CODES[noVat()] ?? '')}${s.noVatBy === 'user' ? ' — נבחר ע"י המקבל' : ' — במסמך אין מע"מ'}` : null,
    `תנאי תשלום: ${Priority.payLabel(s.payCode ?? defPay())}${(s.payCode ?? defPay()) === defPay() ? ' (ברירת מחדל)' : ' (נבחר ע"י המקבל)'}${dueText(s, s.payCode ?? defPay())}`,
    ...(s.corrections ?? []).map((c) => `תיקון המקבל: ${c}`),
    ...short.map((x) => `קבלה חלקית — ${x}. היתרה נשארת פתוחה`),
    ...extraLines(s).map((l) => `שורה ${l.n} (${l.description}) — לא בהזמנה ${s.order.ordname}; לבדיקת הרכש`),
    !s.order && s.project ? `פרויקט נבחר ע"י המקבל: ${s.project.code} ${s.project.des}` : null,
    s.chapter ? `תת פרק לפריט כללי: ${s.chapter.chapter} ${s.chapter.topic}` : null,
    s.warehouseNote ?? null,
    ...(s.notes ?? []),
    ...(s.userNotes ?? []).map((x) => `הערת המקבל: ${x}`),
    ...[...new Set(s.lines.filter((l) => !l.order && l.part).map((l) => `קידוד: ${l.part.code} ${l.part.chapter ?? ''}/${l.part.topic ?? ''} — ${l.part.why}`))]
  ]);
}

/**
 * פותח את הטיוטא ומציג אותה. פריוריטי דחה את הכותרת גם עם מחסנים אחרים — לא "משהו השתבש":
 * שואלים לאיזה מחסן לשייך (הפירוט הטכני — למנהלים). נכשל שוב — הקבלה נשמרת, ומנסים מאוחר יותר.
 */
async function draftAndShow(user, s) {
  const r = await createDraft(user, s);
  if (r?.closed) {
    alertAdmins(user, s, 'החברה אינה פתוחה לכתיבה', [`${s.company} אינה פתוחה לכתיבה במסך ההגדרות של משימון פריוריטי, או שאינה משויכת לעובד (פתוחות: ${Priority.allowed().join(',') || '—'}) — הקבלה לא נכתבה לפריוריטי.`]);
    s.step = 'files';
    const c = Priority.companyOf(s.company);
    return reply(s, `הקבלה לא נקלטה: *${c.name.replace(/ — .*/, '')}* (${s.company}) עדיין לא פתוחה לקליטה מהבוט. מנהל המערכת קיבל הודעה. הכל שמור — כתבו *סיום* כדי לנסות שוב מאוחר יותר, או *ביטול*.`,
      { status: 'denied', result: `חברה סגורה לכתיבה: ${s.company}` });
  }
  if (!r?.failed) return showDraft(s, r, user);
  alertAdmins(user, s, 'הטיוטא לא נפתחה בפריוריטי', [`מחסנים שנוסו: ${r.tried.join(', ')}`, r.failed.message]);
  if (s.warehouseRetry) {
    s.warehouseRetry = false;
    s.step = 'files';
    return reply(s, 'לא הצלחתי לפתוח את הקבלה בפריוריטי גם עם המחסן הזה. מנהל המערכת קיבל פירוט. הכל שמור — כתבו *סיום* כדי לנסות שוב מאוחר יותר, או *ביטול*.', { status: 'error', result: `טיוטא לא נפתחה: ${r.failed.message}` });
  }
  const all = (await Priority.warehouses(s.company).catch(() => null)) ?? [];
  if (!all.length) throw r.failed;
  s.step = 'warehouse';
  s.warehouseRetry = true;
  s.warehouse = null;
  s.warehouseOptions = all.slice(0, 9).map((w) => ({ code: w.code, name: w.name, n: 0 }));
  offer(s, s.warehouseOptions.map((w) => w.name || w.code));
  return reply(s, ['🏬 לאיזה מחסן לשייך את הקבלה? המחסנים בחברה:',
    ...s.warehouseOptions.map((w) => bullet(`${w.name || w.code} (${w.code})`)), '', 'בחרו בכפתור, או כתבו את שם המחסן.'].join('\n'), { result: `מחסן נדחה: ${r.failed.message}` });
}

/*
 * 📁 הפרויקט קובע, לא המחסן (הוחלט 15.12.26, אחרי GR26000464 ב-a160226). מחסן של פרויקט אחר מעביר בפריוריטי את הקבלה
 * לפרויקט של המחסן (test11: PR26000001 + מחסן 102 ← PR26000004). אחרי עדכון המחסן, לפני השורות (בלי שורות פריוריטי
 * מקבל פרויקט), מחזירים את הפרויקט שנבחר; המחסן נשאר (test11, GR26000090: PR26000001 עם מחסן 102). בדרישת רכש המחסן
 * לא מזיז את הפרויקט (PD26000025) — אין צורך.
 */
async function keepProject(c, docno, s) {
  const want = s.project?.code;
  if (!want) return;
  try {
    const got = (await Priority.readReceipt(c, docno))?.PROJDOCNO;
    if (!got || got === want) return;
    await Priority.setHeader(c, docno, { PROJDOCNO: want });
    console.error(`[משימון] ${docno}: פריוריטי העביר את הקבלה לפרויקט ${got} לפי המחסן ${s.warehouse} — הוחזר ל-${want}`);
  } catch (err) {
    console.error(`[משימון] ${docno}: החזרת הפרויקט ${want}:`, err.message);
  }
}

async function showDraft(s, problems = [], user = null) {
  const gr = await Priority.readReceipt(s.company, s.docno);
  /*
   * 📁 הפרויקט בפריוריטי שונה מזה שנבחר גם אחרי ‎keepProject‎ — לא מסתירים: מוצג מה שבפריוריטי, עם אזהרה, ומנהלי
   * המערכת מקבלים פירוט. "פרויקט …" מתקן (מחיקת השורות ← הפרויקט ← השורות מחדש)
   */
  if (gr.PROJDOCNO && s.project?.code && gr.PROJDOCNO !== s.project.code) {
    const wanted = s.project;
    problems = [...problems, {
      what: `הקבלה נרשמה בפריוריטי על פרויקט *${gr.PROJDES || gr.PROJDOCNO}* (${gr.PROJDOCNO}) ולא על *${wanted.des}* (${wanted.code}), ולא הצלחתי לתקן. לתקן — כתבו "פרויקט ${wanted.des}"`,
      err: `הפרויקט בפריוריטי ${gr.PROJDOCNO} שונה מהפרויקט שנבחר ${wanted.code} (מחסן ${gr.TOWARHSNAME})`
    }];
    s.project = { code: gr.PROJDOCNO, des: gr.PROJDES || gr.PROJDOCNO };
    s.projectFrom = 'priority';
    s.warehouse = gr.TOWARHSNAME || s.warehouse;
  }
  s.step = 'review';
  s.reviewLines = gr.lines.map((l, i) => ({ n: i + 1, kline: l.KLINE, description: l.PDES, qty: l.TQUANT }));
  const shown = problems.filter((p) => p.what).map((p) => p.what);
  const warn = shown.length ? `⚠️ ${shown.join('. ')}. בדקו את הטיוטא לפני "מאשר". מנהל המערכת קיבל פירוט.\n\n` : '';
  if (problems.length) alertAdmins(user, s, 'חלק מהטיוטא לא נקלט', problems.map((p) => p.err));
  // ⚡ במצב המהיר — בלי PDF: הטיוטא כפי שנפתחה, באותו מבנה של התצוגה המקדימה (אותם מספרי שורות)
  if (s.fast) {
    s.draftHead = { supplier: s.supplier?.code ?? null, project: gr.PROJDOCNO || s.project?.code || null, pay: gr.MED_MXPAYCODE || (s.payCode ?? defPay()), noVat: Boolean(s.noVat) };
    s.draftPrint = fingerprint(s);
    // מה שבכותרת בפריוריטי — כדי לחזור אליו כשעדכון הכותרת נדחה (המסך לא מציג פרויקט שלא נקלט)
    s.draftHeadState = JSON.stringify({ supplier: s.supplier, project: s.project, projectFrom: s.projectFrom, warehouse: s.warehouse, payCode: s.payCode, noVat: s.noVat });
    return reply(s, warn + fastText(s, gr), problems.length ? { status: 'error', result: `טיוטא ${s.docno}; תקלות: ${problems.map((p) => p.err).join(' | ')}` } : {});
  }
  // ה-PDF לבדיקה — מהשדות כפי שנשמרו, כולל הדו-שיח הפנימי
  const files = [];
  try {
    const dialog = await Priority.readDialog(s.company, s.docno).catch(() => []);
    const c = Priority.companyOf(s.company);
    const buf = receiptPdf(gr, { companyLabel: `${c.name.replace(/ — .*/, '')} (${s.company})`, test: Priority.isTest(s.company), order: s.order?.ordname ?? '', dialog, docTotal: s.doc?.totals?.total || null, due: Priority.dueDate(gr.MED_MXPAYCODE, s.doc?.doc_date || s.doc?.date) });
    files.push({ buf, fileName: `${gr.DOCNO}-טיוטא.pdf`, mime: 'application/pdf', caption: `📄 ${gr.DOCNO} — טיוטא לבדיקה` });
  } catch (err) {
    console.error('[משימון] PDF של קבלת סחורה:', err.message);
  }
  return reply(s, warn + summaryText(s, gr), { files, ...(problems.length ? { status: 'error', result: `טיוטא ${s.docno}; תקלות: ${problems.map((p) => p.err).join(' | ')}` } : {}) });
}

// ---------------------------------------------------------------------------
// קובץ נוסף בשלב הנספחים או בבדיקת הטיוטא: נספח, או מסמך חדש?
// ---------------------------------------------------------------------------

const ATTACH_WORD = /נספח|לצרף|תצרף|צרף/;
const NEW_WORD = /^\s*2\s*$|חדש|קבלת\s*סחורה|מסמך אחר|הבא/;
/*
 * "קבלה נפרדת ⏭️" — המסמך שהגיע באמצע הקליטה נכנס לתור ונקלט אחריה, בלי לבטל אותה (סקירה 22.11: עובד שלח 13 תעודות של
 * ספקים שונים אחת אחרי השנייה; "קבלה חדשה" ביטלה את הנוכחית, אז בחר "צרף כנספח" — וכולן נצמדו לקבלה אחת)
 */
const LATER_BTN = 'קבלה נפרדת ⏭️';
const LATER_WORD = /נפרד|אחר\s*כך|אחרי\s*זה|בתור|לתור|⏭/;

/**
 * "נספח" בכיתוב — נספח. "קבלת סחורה" — מסמך חדש. בלי כיתוב — ה-AI מסווג: תמונה של
 * הסחורה, דף נוסף או תעודה של אותה הזמנה — נספח, בלי שאלה; מסמך עם מספר אחר או ספק אחר —
 * שואלים. גם כשהסיווג נכשל — שואלים, לא מחליטים לבד.
 */
async function routeFile(user, s, file, t) {
  const saved = await saveFile(user.id, file, `נספח ${s.files.length}`);
  // כיתוב שהוא שאלה ("איך עושים את זה?") — לא מסווגים ולא מאמצים שורות מהתמונה: שואלים מה לעשות בה (סקירה 14.12.26)
  if (isQuestion(t)) {
    s.pendingNew = { file: saved, label: '' };
    return { s, replies: [['❓ זו נראית כמו שאלה על התמונה, לא מסמך לקבלת הסחורה — לא צירפתי אותה ולא שיניתי שורות.',
      'לשאלות על פריוריטי — סיימו או בטלו את הקליטה, ושאלו שוב.',
      `*צרף כנספח* — ${s.docno ? `ל-${s.docno}` : 'לקבלת הסחורה הנוכחית'}`, '*קבלה נפרדת* ⏭️ — אקלוט אותה אחרי הנוכחית',
      `*להתעלם* ❌ — וחוזרים ל: ${waitingQuestion(s)}`].join('\n')] };
  }
  if (ATTACH_WORD.test(t)) return attachNow(user, s, saved);
  if (isTrigger(t)) return queueNew(user, s, saved, null);
  let cls = null;
  try {
    cls = await ai.classify({ doc_type: s.doc.doc_type, doc_number: s.doc.doc_number, supplier_name: s.supplier?.name ?? s.doc.supplier_name,
      po_number: s.order?.ordname ?? s.doc.po_number, supplier_order_ref: s.doc.supplier_order_ref, date: s.doc.date,
      // מספרים שהמסמך מפנה אליהם (שורה "ח-ן לתשלום 2011796") — מסמך עם מספר כזה הוא נספח
      lines: (s.doc.lines ?? []).map((l) => l.description).slice(0, 20), warnings: s.doc.warnings ?? [] }, saved);
  } catch (err) {
    console.error('[משימון] סיווג נספח:', err.message);
  }
  if (cls?.kind === 'attachment' || (cls && isDetailRef(s, cls))) {
    const r = await maybeAdoptDetail(user, s, saved, cls) ?? await maybeAdoptList(user, s, saved);
    return r ?? attachNow(user, s, saved);
  }
  s.pendingNew = { file: { ...saved, cls: cls ? { doc_number: cls.doc_number ?? '', supplier_name: cls.supplier_name ?? '' } : null }, label: cls?.doc_number ? `${docName(cls)} ${cls.doc_number}${cls.supplier_name ? ` של ${cls.supplier_name}` : ''}` : '' };
  const cur = s.docno ? `ל-${s.docno}` : 'לקבלת הסחורה הנוכחית';
  // לא ‎reply()‎: השאלה הזו אינה "השאלה של השלב", ואחרי התשובה חוזרים לזו שחיכתה
  return { s, replies: [[cls ? `📄 זה נראה כמו מסמך חדש${s.pendingNew.label ? `: ${s.pendingNew.label}` : ''}.` : '📄 קיבלתי מסמך נוסף.',
    `*צרף כנספח* — ${cur}`, `*קבלה נפרדת* ⏭️ — אקלוט אותו אחרי הנוכחית`,
    ...(!s.docno && s.step !== 'files' ? ['*קבלה חדשה* (בכתב) — הנוכחית תבוטל, ועוברים אליו'] : []),
    `*להתעלם* ❌ — הקובץ לא נקלט, וחוזרים ל: ${waitingQuestion(s)}`].join('\n')] };
}

/** המסמך שהגיע הוא החשבון שהחשבונית מפנה אליו? (לפני שנוצרה טיוטא) */
const isDetailRef = (s, cls) => !s.docno && !s.doc?.detail && cls?.doc_number && (s.doc?.lines ?? []).length <= 2
  && refsOf(s.doc).replace(/\s/g, '').includes(String(cls.doc_number).replace(/\s/g, ''));

/**
 * החשבון לתשלום הגיע אחרי החשבונית: קוראים אותו, לוקחים ממנו את השורות, וחוזרים להשוואה
 * (או ממשיכים בכותרת, אם עוד לא הגענו לשורות). ‎null‎ — לא פירוט; יצורף כנספח רגיל.
 */
async function maybeAdoptDetail(user, s, saved, cls) {
  if (!isDetailRef(s, cls)) return null;
  let d;
  try { d = await ai.extract(saved); } catch { return null; }
  if (!isDetailOf(s.doc, d)) return null;
  s.files.push({ ...saved, label: `${d.doc_type === 'invoice' ? 'חשבונית' : 'חשבון'} ${d.doc_number}` });
  s.doc = withDetail(s.doc, d);
  s.lines = linesOf(s.doc);
  const note = `📋 הפירוט נלקח מ${d.doc_type === 'invoice' ? 'חשבונית' : 'חשבון לתשלום'} ${d.doc_number} (${s.lines.length} שורות). הסכום לפני מע"מ ייבדק מול החשבונית.`;
  if (['company', 'supplier', 'header'].includes(s.step)) return { s, replies: [`${note}${s.lastPrompt ? `\n\n${s.lastPrompt}` : ''}`] };
  // כבר עברנו את השורות — מחשבים שוב את ההתאמה להזמנה ומציגים את השורות החדשות
  s.order = null; s.ordersChecked = false; s.chapter = null; s.warehouse = null;
  const out = await resolveOrder(s);
  return { ...out, replies: [note, ...out.replies] };
}

/**
 * נספח עם רשימת פריטים, לפני שנוצרה טיוטא (‎isListFor‎). ‎null‎ — לא רשימה; יצורף כנספח רגיל.
 */
async function maybeAdoptList(user, s, saved) {
  if (s.docno) return maybeRebuildFromTable(user, s, saved);
  if (!isListFor(s.doc, { lines: [{}, {}] })) return null;
  let d;
  try { d = await ai.extract(saved); } catch { return null; }
  if (!isListFor(s.doc, d)) return null;
  s.files.push({ ...saved, label: 'פירוט פריטים' });
  if (listMatches(s.doc, d)) return adoptList(s, d, `📋 בנספח יש רשימה של ${d.lines.length} פריטים, והסכום תואם (${money(lineSum(d.lines))}) — עדכנתי את שורות הקבלה לפיה.`);
  s.pendingList = { doc: d };
  return { s, replies: [listQuestion(s.doc, d)] };
}
/*
 * בבדיקת הטיוטא: נשלחה טבלה (צילום של שורות החשבונית) שהסכום שלה קרוב יותר לסכום שבמסמך מהשורות
 * שבטיוטא — מציעים לבנות את השורות מחדש לפיה, באותו GR. ‎null‎ — לא טבלה כזו; יצורף כנספח רגיל.
 */
async function maybeRebuildFromTable(user, s, saved, { known = false } = {}) {
  if (s.step !== 'review') return null;
  // הסכום בטיוטא — מה שבאמת נקלט ב-GR (לא מהקריאה של המסמך)
  const gr = await Priority.readReceipt(s.company, s.docno).catch(() => null);
  const want = docBeforeVat(s.doc);
  const now = Number(gr?.DISPRICE ?? 0);
  if (!(want > 0) || Math.abs(now - want) <= 1) return null;   // הטיוטא כבר תואמת — נספח רגיל
  let d = null, why = '';
  try { d = await ai.extract(saved); } catch (err) { why = err.message; }
  if (!known) {
    s.files.push({ ...saved, label: 'טבלת שורות', attached: true });
    const num = await Priority.attach(s.company, s.docno, { buf: fs.readFileSync(saved.path), mime: saved.mime, description: 'טבלת שורות' }).catch(() => { s.files[s.files.length - 1].attached = false; return null; });
    s.undo = { kind: 'attach', path: saved.path, num, at: Date.now() };
  }
  if (!(d?.lines ?? []).length) {
    return { s, replies: [`📎 הצילום צורף לנספחים, אבל לא הצלחתי לקרוא ממנו שורות.\nבטיוטא ${money(now)} לפני מע"מ, ובמסמך ${money(want)}. כתבו את השורה שחסרה ("חסר כבל HDMI 7 מטר, 1 יח', 12"), או תקנו כמות ("שורה 2: 1").`],
      result: `טבלה: לא נקראו שורות${why ? ` (${why})` : ''}` };
  }
  // הטיוטא לא תואמת והצילום יש בו שורות — מציעים תמיד; העובד מחליט לפי הסכומים
  s.pendingList = { doc: d, rebuild: true };
  const sum = lineSum(d.lines);
  return { s, result: `טבלה: ${d.lines.length} שורות, ${sum} (מסמך ${want}, טיוטא ${now})`, replies: [[
    `📋 בצילום יש *${d.lines.length} שורות* בסך ${money(sum)}${listMatches(s.doc, d) ? ' — *תואם* למסמך' : ''}. במסמך: ${money(want)} לפני מע"מ; בטיוטא: ${money(now)}.`,
    ...d.lines.slice(0, 12).map((l, i) => `*${i + 1}.* ${l.description} — ${qtyText(l.qty)} × ${money(l.unit_price)}`),
    '', `לעדכן את שורות ${s.docno} לפי הצילום? *כן* 👍 — לעדכן · *לא* 👎 — להשאיר כנספח בלבד`].join('\n')] };
}

/*
 * "ראה צילום", "לפי הטבלה" — הצילום האחרון שנשלח (נספח שאינו המסמך הראשי). לפני טיוטא — כרשימת פריטים;
 * בבדיקת הטיוטא — כטבלה לבנייה מחדש. ‎null‎ — אין צילום כזה, או שהוא לא מתאים יותר לסכום.
 */
async function rebuildFromLastPhoto(user, s) {
  const last = [...(s.files ?? [])].reverse().find((f) => f.label !== 'מסמך ראשי');
  if (!last) return null;
  if (s.docno) return maybeRebuildFromTable(user, s, last, { known: true });
  let d;
  try { d = await ai.extract(last); } catch { return null; }
  if (!(d.lines ?? []).length || Math.abs(lineSum(d.lines) - docBeforeVat(s.doc)) >= Math.abs(lineSum(s.doc.lines) - docBeforeVat(s.doc))) return null;
  s.pendingList = { doc: d };
  return { s, replies: [listQuestion(s.doc, d)] };
}

function listQuestion(main, d) {
  return [`📋 בנספח יש רשימה של *${d.lines.length} פריטים*, בסך ${money(lineSum(d.lines))}${docBeforeVat(main) ? ` (במסמך: ${money(docBeforeVat(main))} לפני מע"מ)` : ''}.`,
    'לעדכן את שורות הקבלה לפי הרשימה? *כן* 👍 — לעדכן · *לא* 👎 — להשאיר כנספח בלבד'].join('\n');
}
/** השורות מהרשימה; אם כבר עברנו את השורות — חוזרים להשוואה עם ההזמנה ולהצגת השורות */
async function adoptList(s, d, note) {
  if (s.pendingList?.rebuild) { s.rebuild = true; (s.corrections ??= []).push(`השורות נבנו מחדש לפי טבלה שנשלחה בבדיקת הטיוטא (${d.lines.length} שורות)`); }
  s.pendingList = null;
  s.doc = withList(s.doc, d);
  s.lines = linesOf(s.doc);
  if (['company', 'supplier', 'header'].includes(s.step)) return { s, replies: [`${note}${s.lastPrompt ? `\n\n${s.lastPrompt}` : ''}`] };
  // כבר נבחר "בלי הזמנה" — ישר לשורות החדשות; אחרת — השוואה מחדש עם ההזמנה
  const noOrder = !s.order && s.step !== 'order';
  s.order = null; s.ordersChecked = false; s.chapter = null;
  if (!s.rebuild) s.warehouse = null;   // בבנייה מחדש — המחסן והפרויקט של ה-GR נשארים
  const out = noOrder ? await askLines(s) : await resolveOrder(s);
  return { ...out, replies: [note, ...out.replies] };
}

/** השאלה שחיכתה לפני שהגיע הקובץ — בקצרה, לאפשרות 3 */
function waitingQuestion(s) {
  const by = {
    review: `לאשר את ${s.docno ?? 'הטיוטא'} (*מאשר* 👍 / תיקון / *ביטול*)`,
    files: 'נספחים — *סיום* כשסיימתם',
    lines: 'זה מה שהתקבל בפועל?',
    parts: 'מק"ט, תת פרק ומשאב',
    header: 'פרטי המסמך — נכון?',
    order: 'מספר הזמנה, או *בלי הזמנה* 👎',
    supplier: 'איזה ספק?',
    company: 'לאיזו חברה?',
    project: 'לאיזה פרויקט?',
    warehouse: 'לאיזה מחסן?'
  };
  return by[s.step] ?? String(s.lastPrompt ?? '').split('\n').find((l) => l.trim())?.slice(0, 60) ?? 'השאלה הקודמת';
}
const newOrAttach = (s) => `בחרו: *צרף כנספח*${s.docno ? ` (ל-${s.docno})` : ''} · *קבלה נפרדת* ⏭️ · *להתעלם* ❌ — וחוזרים ל: ${waitingQuestion(s)}`;

/** תשובה לשאלה "נספח או חדש?" — ‎null‎ אם התשובה אינה אחת מהשתיים */
async function answerPendingNew(user, s, t) {
  const f = s.pendingNew.file;
  if (/^\s*1\s*$/.test(t) || ATTACH_WORD.test(t)) { s.pendingNew = null; return attachNow(user, s, f); }
  if (LATER_WORD.test(t)) {
    s.pendingNew = null;
    s.queued = [...queueOf(s), f];
    const n = queueOf(s).length;
    return { s, replies: [`📥 בתור${n > 1 ? ` (${n})` : ''} — אקלוט אותו כקבלה נפרדת מיד אחרי הנוכחית.${s.lastPrompt ? `\n\n${s.lastPrompt}` : ''}`] };
  }
  if (NEW_WORD.test(t)) { s.pendingNew = null; return queueNew(user, s, f, null); }
  // "לא" / "אף אחד" / "3" — לא זה ולא זה: הקובץ נמחק, וחוזרים לשאלה שחיכתה
  if (/^\s*3\s*$/.test(t) || /^(לא|אל|אף אחד|שום דבר|לא זה ולא זה|תתעלם|להתעלם|התעלם|עזוב|no)([\s,.!]|$)/i.test(t)) {
    s.pendingNew = null;
    try { fs.unlinkSync(f.path); } catch { /* כבר נמחק */ }
    return { s, replies: [`👍 הקובץ לא צורף, ולא נפתחה קבלה חדשה.${s.lastPrompt ? `\n\n${s.lastPrompt}` : ''}`] };
  }
  return { s, replies: [newOrAttach(s)] };
}

async function attachNow(user, s, f) {
  s.files.push(f);
  s.undo = { kind: 'attach', path: f.path, at: Date.now() };   // 👎 בהודעה הבאה — מבטל את הצירוף
  if (s.step === 'files' && s.fast) return fastAgain(s, `📎 נספח ${s.files.length - 1} נשמר, ויצורף לטיוטא. (צורף בטעות — 👎)`);
  if (s.step === 'files') return reply(s, `📎 נספח ${s.files.length - 1} התקבל. עוד? או *סיום* 👍. (צורף בטעות — 👎)`);
  if (!s.docno) {
    // לפני הטיוטא — נשמר, ויצורף כשהטיוטא תיווצר. חוזרים לשאלה שחיכתה לתשובה
    return { s, replies: [`📎 נשמר כנספח (${s.files.length - 1}), ויצורף לקבלת הסחורה.${s.lastPrompt ? `\n\n${s.lastPrompt}` : ''}`] };
  }
  const problems = [];
  f.attached = true;
  s.undo.num = await Priority.attach(s.company, s.docno, { buf: fs.readFileSync(f.path), mime: f.mime, description: f.label })
    .catch((err) => { problems.push({ what: 'הנספח לא צורף', err: `נספח: ${err.message}` }); return null; });
  const out = await showDraft(s, problems, user);
  return { ...out, replies: [`📎 צורף ל-${s.docno}. צורף בטעות? 👎`, ...out.replies] };
}

/**
 * מסמך חדש בזמן שהנוכחית פתוחה: הוא ממתין בתור, והנוכחית נסגרת קודם — בנספחים: נקלטת
 * כטיוטא לבדיקה; בבדיקת הטיוטא: "מאשר" או "ביטול". אחר כך הבוט עובר אליו לבד.
 */
const queueOf = (s) => (Array.isArray(s?.queued) ? s.queued : s?.queued ? [s.queued] : []);

async function queueNew(user, s, f) {
  s.queued = [...queueOf(s), f];
  if (!s.docno && s.step !== 'files') {
    // עוד אין טיוטא: העובד בחר "קבלת סחורה חדשה" — הנוכחית מתבטלת, ועוברים לחדש
    const was = s.doc?.doc_number ? ` (${docName(s.doc, true)} ${s.doc.doc_number})` : '';
    const r = await cancel(user, s);
    return startQueued(user, s, [r.replies[0].replace('קבלת הסחורה בוטלה.', `קבלת הסחורה הקודמת${was} בוטלה.`)]);
  }
  const note = '📄 המסמך החדש שמור, ואעבור אליו מיד אחרי שנסיים את הנוכחית.';
  if (s.step === 'files') {
    const out = await draftAndShow(user, s);
    return { ...out, replies: [note, ...out.replies] };
  }
  return reply(s, [note, `*${s.docno}* עדיין טיוטא: *מאשר* 👍 — להפוך לסופי, או *ביטול* — לבטל אותה.`].join('\n'));
}

/** סיום הנוכחית — ומעבר למסמך שבתור, בלי לשלוח אותו שוב */
async function startQueued(user, oldS, before = []) {
  const [q, ...rest] = queueOf(oldS);
  const keep = new Set(queueOf(oldS).map((f) => f.path));
  for (const f of oldS.files ?? []) { if (!keep.has(f.path)) { try { fs.unlinkSync(f.path); } catch { /* כבר נמחק */ } } }
  const ns = { step: 'doc', startedAt: Date.now(), ...(rest.length ? { queued: rest } : {}) };
  const out = await onMainDoc(user, ns, q);
  const left = rest.length ? ` (עוד ${rest.length} בתור)` : '';
  return { ...out, s: out.s === null ? null : (out.s ?? ns), replies: [...before, `↪️ עובר למסמך הבא…${left}`, ...out.replies] };
}

/**
 * כמה צילומים ביחד: קוראים את כולם ומחליטים —
 *   • ראשי: הראשון שהוא תעודת משלוח או חשבונית עם שורות;
 *   • נספחים: מה שאינו כזה (חשבון לתשלום, טופס הזמנה, תמונה), ומסמך שמספרו מופיע בראשי
 *     או ההפך, או אותו מספר (דף נוסף);
 *   • קבלות נפרדות: תעודה או חשבונית אחרת — בתור, אחת אחרי השנייה.
 */
async function sortBatch(user, s) {
  const files = s.files.slice(0, 6);
  const read = await Promise.all(files.map((f) => ai.extract(f).then((doc) => ({ f, doc })).catch(() => ({ f, doc: null }))));
  const isMain = (d) => d && ['invoice', 'delivery_note', 'payment'].includes(d.doc_type) && ((d.lines ?? []).length > 0 || d.doc_type === 'payment');
  // המסמך הראשי: מסמך עם מספר (חשבונית, תעודה, שובר) — לא דף תמונות או רשימה בלי מספר
  const main = read.find((x) => isMain(x.doc) && x.doc.doc_number) ?? read.find((x) => x.doc?.doc_number && x.doc.doc_type !== 'other' && x.doc.supplier_name)
    ?? read.find((x) => isMain(x.doc));
  if (!main) return onMainDoc(user, s, files[0], read[0].doc ?? undefined);
  const textOf = (d) => [d.doc_number, d.po_number, d.supplier_order_ref, ...(d.lines ?? []).map((l) => `${l.description} ${l.supplier_code}`)].join(' ');
  const mainText = textOf(main.doc);
  const related = (d) => {
    if (!d?.doc_number) return true;
    const n = String(d.doc_number).replace(/\s/g, '');
    return n === String(main.doc.doc_number).replace(/\s/g, '') || mainText.includes(n) || textOf(d).includes(String(main.doc.doc_number));
  };
  const attach = [], separate = [];
  for (const x of read) {
    if (x === main) continue;
    if (isMain(x.doc) && !related(x.doc)) separate.push(x); else attach.push(x);
  }
  const name = (d) => (d?.doc_number ? `${docName(d, true)} ${d.doc_number}` : 'תמונה');
  const detail = attach.find((x) => isDetailOf(main.doc, x.doc));
  // דף עם רשימת פריטים (בלי מספר) — הפירוט: הסכום תואם — לוקחים ממנו; לא תואם — שואלים אחר כך
  const list = !detail ? attach.find((x) => isListFor(main.doc, x.doc)) : null;
  const pre = detail ? withDetail(main.doc, detail.doc) : list && listMatches(main.doc, list.doc) ? withList(main.doc, list.doc) : main.doc;
  const out = await onMainDoc(user, s, main.f, pre);
  const target = out.s ?? s;
  if (out.s !== null && list && pre === main.doc) { target.pendingList = { doc: list.doc }; out.replies = [...out.replies, listQuestion(main.doc, list.doc)]; }
  if (out.s !== null) {
    attach.forEach((x, i) => target.files.push({ ...x.f, label: `נספח ${i + 1}` }));
    if (separate.length) target.queued = [...queueOf(target), ...separate.map((x) => x.f)];
  }
  const summary = [`📎 ${files.length} צילומים — הראשי: ${name(main.doc)}`,
    attach.length ? `נספחים: ${attach.map((x) => name(x.doc)).join(', ')}` : null,
    separate.length ? `קבלות נפרדות (אחרי זו): ${separate.map((x) => name(x.doc)).join(', ')}` : null].filter(Boolean).join(' · ');
  return { ...out, replies: [summary, ...out.replies] };
}

// ---------------------------------------------------------------------------
// טיוטות שלא אושרו — תזכורת אחרי 4 שעות, ביטול אחרי 24
// ---------------------------------------------------------------------------

const REMIND_AFTER = 4 * 60 * 60 * 1000;
let lastSweep = 0;

/**
 * נקרא מסבב הבוט. ‎send(userId, text)‎ — הודעה יזומה לעובד (בשעות הפעילות, או בתור).
 * הזמן נמדד מההודעה האחרונה של העובד בקליטה (‎at‎), ולכן שמירת "נשלחה תזכורת" לא מאפסת אותו.
 */
async function sweep(send, { force = false, ask = null } = {}) {
  if (!force && Date.now() - lastSweep < 10 * 60 * 1000) return;
  lastSweep = Date.now();
  // 🆕 ספקים שהרכש פתח — הקליטה ממשיכה
  await supplierSweep(send, ask).catch((err) => console.error('[משימון] ספקים חדשים:', err.message));
  // אינדקס השורות לקידוד — חברה אחת בכל סבב, ברקע
  await warmIndex().catch((err) => console.error('[משימון] אינדקס שורות:', err.message));
  for (const row of D.all("SELECT key, value FROM settings WHERE key LIKE 'goods_receipt:%'")) {
    const userId = Number(row.key.split(':')[1]);
    let s;
    try { s = JSON.parse(row.value); } catch { continue; }
    if (!s?.step) continue;
    const age = Date.now() - (s.at ?? 0);
    const user = D.get('SELECT id, full_name FROM users WHERE id = ?', userId) ?? { id: userId, full_name: '' };
    try {
      if (age >= ttl()) {
        if (s.docno) {
          let ok = true;
          const r = await Priority.cancelReceipt(s.company, s.docno).catch((err) => { ok = false; alertAdmins(user, s, 'טיוטא נטושה לא בוטלה', [err.message]); });
          if (r?.skipped) ok = false;   // אושרה או בוטלה במחשב — לא נוגעים ולא מודיעים על ביטול
          if (ok) {
            send(userId, `⏱ *${s.docno}* (${s.supplier?.name ?? ''}) חיכתה לאישור יותר מ-${ttlHours()} שעות, ובוטלה. אם הסחורה התקבלה — שלחו את המסמך שוב.`);
            alertAdmins(user, s, 'טיוטא נטושה בוטלה', [`חיכתה לאישור יותר מ-${ttlHours()} שעות.`]);
          }
        }
        clear(userId, s);
      } else if (s.docno && s.step === 'review' && !s.reminded && age >= REMIND_AFTER) {
        send(userId, `⏳ *${s.docno}* (${s.supplier?.name ?? ''}) מחכה לאישור שלך. *מאשר* 👍 — להפוך לסופי, או *ביטול*. בלי תשובה — תבוטל ${ttlHours() === 24 ? 'מחר' : `${ttlHours()} שעות אחרי שנפתחה`}.`);
        D.setSetting(row.key, { ...s, reminded: true });   // בלי לגעת ב-at
      }
    } catch (err) {
      console.error('[משימון] ניקוי קבלות סחורה:', err.message);
    }
  }
}

// ---------------------------------------------------------------------------
// הכניסה
// ---------------------------------------------------------------------------

/**
 * ביטול של טיוטא שכבר נכתבה לפריוריטי — רק אחרי שאלת אישור ("כן, לבטל 🗑️" / "חזרה לטיוטא"). גם ל"ביטול" וגם ל-👎.
 */
function askCancel(user, s, { mark = '🗑️', result = 'ביטול: שאלת אישור' } = {}) {
  s.confirmCancel = true;
  save(user.id, s);
  return { replies: [`${mark} לבטל את הטיוטא *${s.docno}*? *כן* 👍 — לבטל · או כתבו מה לתקן (כמות, תיאור, שורה שחסרה).`], status: 'ok', result, buttons: buttonsFor(s) };
}

/**
 * 🏷️ מספר ה-GR על המסמך המקורי (‎gr-stamp.js‎) — אחרי שהקבלה סופית. נשמר כנספח ב-GR ומוחזר לעובד.
 * תקלה כאן לא פוגעת בקליטה: בלי חותמת, והפרטים למנהל המערכת.
 */
async function stampDoc(user, s) {
  const main = (s.files ?? [])[0];
  if (!main?.path || !s.docno) return null;
  let buf;
  try { buf = fs.readFileSync(main.path); } catch { return null; }
  const out = await GrStamp.stamp({ buf, mime: main.mime }, { docno: s.docno, area: s.doc?.blank_area ?? null });
  if (!out) return null;
  await Priority.attach(s.company, s.docno, { buf: out.buf, mime: out.mime, description: `${docName(s.doc)} עם מספר ה-GR` })
    .catch((err) => alertAdmins(user, s, 'החותמת לא צורפה ל-GR', [`${s.docno}: ${err.message}`]));
  return { buf: out.buf, fileName: out.fileName, mime: out.mime, caption: `🏷️ ${s.docno} על ה${docName(s.doc)}` };
}

async function cancel(user, s, why = 'בוטלה') {
  let note = '';
  // ⚡ באמצע שינוי של טיוטא שכבר בפריוריטי — הטיוטא עצמה
  if (s && !s.docno && s.draftDocno) { s.docno = s.draftDocno; s.draftDocno = null; }
  if (s?.docno) {
    try {
      const r = await Priority.cancelReceipt(s.company, s.docno);
      note = r?.skipped ? ` ${s.docno} כבר *${r.skipped}* בפריוריטי, ולא שונתה.` : ` הטיוטא ${s.docno} בוטלה בפריוריטי.`;
    } catch (err) {
      note = ` ⚠️ הטיוטא ${s.docno} לא בוטלה בפריוריטי. מנהל המערכת קיבל הודעה ויטפל.`;
      alertAdmins(user, s, 'טיוטא לא בוטלה', [`הטיוטא נשארה בפריוריטי; שורות מהזמנה תופסות יתרה עד שתבוטל.`, err.message]);
    }
  }
  // גם בלי טיוטא — מסמך שנשלח לבוט מהמסך יוצא מ"בטיפול בבוט"
  Chain.progress(user.id, 'receipt', { stage: 'cancelled', docno: s?.docno ?? '', company: s?.company ?? '' });
  clear(user.id, s);
  return { replies: [`קבלת הסחורה ${why}.${note}`], status: 'ok', result: `ביטול${s?.docno ? ` ${s.docno}` : ''}` };
}

/**
 * הודעה של העובד — טקסט, קובץ, או שניהם.
 * @returns {Promise<{replies: string[], status: string, result: string}>}
 */
async function handle({ user, text = '', file = null, reaction = false, allow = { gr: true, pd: false } }) {
  // 👍🏽 → 👍: גוון עור ובורר תצוגה של אימוג'י אינם חלק מהתשובה
  let t = String(text ?? '').replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F]/gu, '').replace(/(👍|👌|✅|✔|👎)\1+/gu, '$1').trim();
  let s = load(user.id);
  if (s) s.uid = user.id;
  if (s && !fresh(s)) {
    // נשכחה — טיוטא שלא אושרה מבוטלת, כדי לא להשאיר יתרה תפוסה בהזמנה
    if ((s.docno || s.draftDocno) && s.step !== 'shortage') await Priority.cancelReceipt(s.company, s.docno || s.draftDocno).catch(() => {});
    clear(user.id, s);
    s = null;
  }
  // ה-GR אושר או בוטל ישר בפריוריטי (במחשב) — הקליטה בבוט נסגרת, וההודעה מטופלת כהתחלה חדשה
  let released = '';
  // שאלת החוסר — אחרי שה-GR כבר סופי (בכוונה); לא "עודכנה במחשב"
  if (s?.docno && s.step !== 'shortage') {
    const status = await Priority.receiptStatus(s.company, s.docno).catch(() => 'טיוטא');
    if (status !== 'טיוטא') {
      released = `ℹ️ *${s.docno}* כבר ${status ? `*${status}*` : 'לא קיימת'} בפריוריטי (עודכנה במחשב), ולכן סגרתי אותה בבוט.`;
      const queued = queueOf(s);
      const keep = new Set(queued.map((f) => f.path));
      clear(user.id, { ...s, files: (s.files ?? []).filter((f) => !keep.has(f.path)) });   // מסמכים בתור נשארים
      s = null;
      if (queued.length && !file && !isTrigger(t)) {
        const out = await startQueued(user, { queued }, [released]);
        if (out.s) save(user.id, out.s);
        return { replies: out.replies, files: out.files ?? [], status: out.status ?? 'ok', result: `שוחרר: ${status}`, docno: null };
      }
      if (!file && !isTrigger(t)) {
        return { replies: [`${released}\nאפשר להתחיל קבלת סחורה חדשה — שלחו צילום, או כתבו *קבלת סחורה*.`], status: 'ok', result: `שוחרר: ${status}` };
      }
    }
  }
  if (!Priority.isEnabled()) return { replies: ['החיבור לפריוריטי עוד לא הוגדר בשרת. פנו למנהל המערכת.'], status: 'error', result: 'פריוריטי לא מוגדר' };

  // 👎 מיד אחרי "מאשר": סופית אי אפשר להחזיר לטיוטא מהבוט — בקשה למנהל המערכת
  if (!s && !file && UNDO_FINAL(text)) {
    const f = lastFinal(user.id);
    if (f) {
      D.run('DELETE FROM settings WHERE key = ?', doneKey(user.id));
      alertAdmins(user, { company: f.company, docno: f.docno }, 'ביקש לבטל GR סופי', [`העובד ביקש לבטל את ${f.docno} (${f.supplier}) מיד אחרי האישור. קיבל הנחיה לפתוח את התעודה לעריכה בפריוריטי ולבטל.`]);
      return { replies: [[`⚠️ לא ניתן לבטל את *${f.docno}* — התעודה נסגרה (סטטוס *סופית*).`,
        'כדי לבטל: בפריוריטי, במסך *קבלות סחורה* ← *פעולות* ← *פתיחת תעודה סופית לעריכה*, ואז לבטל את התעודה.'].join('\n')], status: 'ok', result: `ביטול אחרי סגירה: ${f.docno}` };
    }
  }
  if (!Claude.isEnabled()) return { replies: ['קריאת מסמכים דורשת חיבור AI, שעוד לא הוגדר בשרת.'], status: 'error', result: 'AI לא מוגדר' };

  // "ביטול קבלת סחורה" — גם כשהקליטה מושהית
  if (s && isTrigger(t) && CANCEL.test(t.replace(TRIGGER, '').trim()) && !file) return cancel(user, s);
  if (!s && isTrigger(t) && CANCEL.test(t)) return { replies: ['אין קבלת סחורה פתוחה.'], status: 'ok', result: 'אין מה לבטל' };

  if (!file && RETURN_TO_RECEIPT.test(t)) {
    if (!s || s.step === 'menu') return { replies: [[released, 'אין קבלת סחורה פתוחה. כדי להתחיל, אמרו "קבלת סחורה".'].filter(Boolean).join('\n')], status: 'ok', result: 'אין קליטה פתוחה להמשך' };
    s.paused = false;
    save(user.id, s);
    return { replies: [`📦 ממשיכים בקבלת הסחורה:\n\n${s.lastPrompt || GR_START}`], buttons: buttonsFor(s), status: 'ok', result: 'המשך קליטה' };
  }

  // חזרה לקליטה מושהית או שנשכחה — "קבלת סחורה" / "פריוריטי" בלי קובץ: ממשיכים מאותה שאלה
  const idle = s && (s.paused || Date.now() - (s.at ?? 0) >= idleMs());
  if (s && idle && !file && (isTrigger(t) || isPriority(t)) && !['menu', 'offer', 'doc'].includes(s.step)) {
    s.paused = false;
    save(user.id, s);
    return { replies: [`📦 ממשיכים בקבלת הסחורה מאיפה שעצרנו:\n\n${s.lastPrompt || 'שלחו את התשובה לשאלה האחרונה.'}\n\nלביטול — *ביטול*.`], status: 'ok', result: 'המשך קליטה מושהית' };
  }
  if (s?.paused) s.paused = false;

  // "פריוריטי" בלי "קבלת סחורה" — תפריט. היום יש בו רק קבלת סחורה; בהמשך גם חשבוניות חלקיות ועוד
  // 🔐 רק מה שמותר: קבלת סחורה בלבד — ישר אליה, בלי תפריט; דרישת רכש בלבד — כפתור אחד; כלום — לא פתוח
  if (!s && !file && isPriority(t) && !isTrigger(t)) {
    if (!allow.gr && !allow.pd) return { s: null, replies: [Access.NO_ACCESS], status: 'ok', result: 'פריוריטי — לא מורשה' };
    if (allow.gr && !allow.pd) {
      save(user.id, { step: 'doc', startedAt: Date.now(), lastPrompt: GR_START });
      return { replies: [GR_START], status: 'ok', result: 'פריוריטי ← קבלת סחורה (המסמך היחיד שמותר)', buttons: [BTN.cancel] };
    }
    const m = menuOf(allow);
    save(user.id, { step: 'menu', startedAt: Date.now(), allow: { gr: Boolean(allow.gr), pd: Boolean(allow.pd) } });
    return { replies: [m.text], status: 'ok', result: 'תפריט פריוריטי', buttons: m.buttons };
  }

  // תמונה או מסמך בלי "קבלת סחורה" — כנראה מסמך לקליטה. שואלים, ושומרים את הקובץ עד התשובה
  if (!s && file && !isTrigger(t)) {
    const saved = { ...await saveFile(user.id, file, 'מסמך ראשי'), src: srcOf(file) };
    save(user.id, { step: 'offer', startedAt: Date.now(), files: [saved] });
    return { replies: [...(released ? [released] : []), '📦 לקלוט את המסמך כ*קבלת סחורה* בפריוריטי?\n*כן* 👍 — להמשיך, *לא* 👎 — לא לקלוט.'], status: 'ok', result: 'הצעה: קבלת סחורה מתמונה', buttons: [BTN.yes, BTN.no] };
  }

  // התחלה חדשה: "קבלת סחורה" עם קובץ באמצע קליטה, או קובץ חדש באמצע קליטה שעוד אין לה טיוטא
  // (העובד שלח מסמך אחר במקום לענות) — מתחילים מחדש, ואומרים שהקודמת בוטלה.
  // בנספחים ובבדיקת הטיוטא — הבוט בודק אם זה נספח או מסמך חדש (‎routeFile‎), ולא מבטל טיוטא בשקט.
  let restarted = '';
  // מתחילים מחדש רק כשנכתב "קבלת סחורה" עם הקובץ; קובץ בלי זה באמצע קליטה — נספח או מסמך חדש? (‎routeFile‎)
  const OWN_FILE_STEPS = ['files', 'review', 'offer', 'doc', 'supplier_docs'];
  if (!s || (file && isTrigger(t) && !OWN_FILE_STEPS.includes(s.step))) {
    if (s) {
      const was = s.doc?.doc_number ? `${docName(s.doc, true)} ${s.doc.doc_number}` : '';
      const r = await cancel(user, s, 'הקודמת בוטלה');
      restarted = `↩️ ${r.replies[0].replace('קבלת הסחורה הקודמת בוטלה.', `קבלת הסחורה הקודמת${was ? ` (${was})` : ''} בוטלה.`)} מתחיל עם המסמך החדש.`;
    }
    s = { step: 'doc', startedAt: Date.now(), uid: user.id };
    // ⚡ "קבלת סחורה רגילה" / "קבלת סחורה מהירה" — הבחירה נשמרת
    const sw = FastMode.switchCmd(t);
    if (sw) FastMode.set(user.id, 'gr', sw === 'fast');
    if (!file) {
      if (FastMode.needsOffer(user.id, 'gr')) {
        s.step = 'fast_offer';
        s.lastPrompt = FastMode.offerText('gr');
        save(user.id, s);
        return { replies: [...(released ? [released] : []), s.lastPrompt], buttons: [...FastMode.BUTTONS], status: 'ok', result: 'התחלה — מהירה או רגילה?' };
      }
      save(user.id, s);
      return { replies: [...(released ? [released] : []), `${sw ? `${FastMode.chosenText('gr', sw)}\n\n` : ''}📦 *קבלת סחורה* — שלחו צילום של תעודת המשלוח או החשבונית (המסמך הראשי, שממנו נקראים הנתונים).`], status: 'ok', result: 'התחלה' };
    }
  }

  if (CANCEL.test(t) && !file) {
    // טיוטא שכבר נכתבה לפריוריטי — קודם שואלים (כמו 👎); לפני הכתיבה — מבטלים מיד
    if (s?.docno && !s.confirmCancel) return askCancel(user, s);
    if (!queueOf(s).length) return cancel(user, s);
    // ביטול של הנוכחית, ומעבר למסמך שחיכה בתור
    const r = await cancel(user, s);
    const next = await startQueued(user, s, r.replies);
    if (next.s) save(user.id, next.s);
    return { replies: next.replies, files: next.files ?? [], status: next.status ?? 'ok', result: next.result ?? 'ביטול ומעבר למסמך הבא' };
  }

  // 👎 כהודעה נפרדת (לא תגובה על הודעה) — "בטל את מה שעשיתי עכשיו": נספח שצורף, או התשובה האחרונה (שלב אחורה)
  const prev = s.prev && Date.now() - s.prev.at < 15 * 60 * 1000 ? s.prev : null;
  s.prev = null;
  // ביטול שקט: 👎 בהודעה נפרדת מיד אחרי צירוף קובץ — הנספח נמחק (גם מה-GR בפריוריטי), בלי להציג שוב את הטיוטא
  const undo = s.undo && Date.now() - s.undo.at < 15 * 60 * 1000 ? s.undo : null;
  s.undo = null;
  if (t === '👎' && !reaction && !file && undo?.kind === 'attach' && !s.pendingList && !s.pendingNew) {
    let ok = true;
    if (undo.num && s.docno) await Priority.deleteAttachment(s.company, s.docno, undo.num).catch((err) => { ok = false; alertAdmins(user, s, 'נספח לא נמחק', [err.message]); });
    if (ok) {
      s.files = (s.files ?? []).filter((x) => x.path !== undo.path);
      try { fs.unlinkSync(undo.path); } catch { /* כבר נמחק */ }
    }
    save(user.id, s);
    return { replies: [ok ? `↩️ הנספח האחרון הוסר${s.docno && undo.num ? ` מ-${s.docno}` : ''}.` : '⚠️ לא הצלחתי להסיר את הנספח. מנהל המערכת קיבל הודעה.'], status: ok ? 'ok' : 'error', result: 'ביטול נספח' };
  }
  if (t === '👎' && !reaction && !file && prev && !s.docno) {
    // 🏷️ הכינוי שנלמד / נוצל בתשובה האחרונה היה שגוי
    if (s.lastAlias) Converse.forget(s.company, s.lastAlias.field, s.lastAlias.text);
    // שלב אחד אחורה — המצב שלפני התשובה האחרונה (רק לפני שנפתחה טיוטא; שינוי בפריוריטי לא מתבטל כך)
    const back = JSON.parse(prev.snap);
    const keep = new Set((back.files ?? []).map((f) => f.path));
    for (const f of s.files ?? []) if (!keep.has(f.path)) { try { fs.unlinkSync(f.path); } catch { /* כבר נמחק */ } }
    save(user.id, back);
    return { replies: [`↩️ חזרתי שלב אחד אחורה.${back.lastPrompt ? `\n\n${back.lastPrompt}` : ''}`], status: 'ok', result: `שלב אחורה: ${s.step} ← ${back.step}`, buttons: buttonsFor(back) };
  }
  // תשובה לשאלה "להפוך לסופית?" — כן / 👍 / מאשר: סוגרים; "חזרה לטיוטא" — הטיוטא; כל דבר אחר — ממשיכים בבדיקה
  if (s.confirmFinal) {
    const ok = !file && (YES.test(t) || /^(מאשר|מאשרת|אישור|אשר|👍|👌|✅|✔)([\s,.!]|$)/.test(t));
    // ⏳ השאלה נשאלה לפני יותר מ-15 דקות — "כן" / 👍 לא סוגר: מציגים שוב את הטיוטא ושואלים מחדש (#171)
    if (ok && Date.now() - (s.confirmFinalAt ?? 0) >= idleMs()) {
      s.confirmFinal = false; s.confirmFinalAt = null;
      const out = await showDraft(s, [], user);
      save(user.id, out.s ?? s);
      const again = `⏳ עבר זמן מאז השאלה "להפוך את *${s.docno}* לסופית?", ולכן לא סגרתי. הנה הטיוטא שוב — לבדוק ולאשר מחדש:`;
      return { ...out, replies: [`${again}\n\n${out.replies?.[0] ?? ''}`, ...(out.replies ?? []).slice(1)], buttons: buttonsFor(out.s ?? s), result: 'אישור סופי אחרי 15 דקות — הטיוטא הוצגה שוב' };
    }
    if (!ok) s.confirmFinal = false;
    if (!file && /^חזרה לטיוטא/.test(t)) { const out = await showDraft(s, [], user); save(user.id, out.s ?? s); return { ...out, buttons: buttonsFor(out.s ?? s) }; }
    if (ok) t = 'מאשר';
  }
  // תשובה לשאלה "לבטל את הטיוטא?" — 👍 / כן מבטל (לא מאשר!); כל דבר אחר — ממשיכים בבדיקה
  if (s.confirmCancel) {
    s.confirmCancel = false;
    if (!file && /^חזרה לטיוטא/.test(t)) { const out = await showDraft(s, [], user); save(user.id, out.s ?? s); return { ...out, buttons: buttonsFor(out.s ?? s) }; }
    if (!file && (YES.test(t) || CANCEL.test(t))) {
      const r = await cancel(user, s);
      return queueOf(s).length ? (async () => { const next = await startQueued(user, s, r.replies); if (next.s) save(user.id, next.s); return { replies: next.replies, status: 'ok', result: 'ביטול ומעבר למסמך הבא' }; })() : r;
    }
    save(user.id, s);
  }
  // ⚡ 👍 על טיוטא מלפני יותר מ-15 דקות — לא כותב לפריוריטי: מציגים אותה שוב (#171)
  if (t === '👍' && !file && !reaction && s.fast && ['files', 'review'].includes(s.step) && Date.now() - (s.at ?? 0) >= idleMs()) {
    const o = s.step === 'files' ? askFiles(s) : await showDraft(s, [], user);
    save(user.id, o.s ?? s);
    return { replies: [`⏳ עבר זמן מאז הטיוטא, ולכן לא ${s.step === 'files' ? 'פתחתי אותה' : 'סגרתי'}. הנה היא שוב — לבדוק, ואז ${s.step === 'files' ? '*פתח טיוטה* ✅' : '*סיום* 🏁'}:\n\n${o.replies[0]}`], buttons: buttonsFor(o.s ?? s), status: 'ok', result: '👍 אחרי 15 דקות — הטיוטא הוצגה שוב' };
  }
  // ⚡ "רגילה" / "מהירה" בשפה חופשית — באמצע קבלה: מחליף מעכשיו (ונשמר), וממשיכים מאותה נקודה
  const swNow = !file && !['fast_offer', 'menu', 'offer'].includes(s.step) ? FastMode.switchCmd(t) : null;
  if (swNow) {
    FastMode.set(user.id, 'gr', swNow === 'fast');
    s.fast = swNow === 'fast';
    let o = s.step === 'files' ? askFiles(s) : s.step === 'review' ? await showDraft(s, [], user) : reply(s, s.lastPrompt ?? '');
    o = await fastDrive(user, s, o, allow);
    const ns = o.s ?? s;
    save(user.id, ns);
    return { replies: [[FastMode.chosenText('gr', swNow), o.replies?.[0] ?? ''].filter(Boolean).join('\n\n'), ...(o.replies ?? []).slice(1)], files: o.files ?? [], buttons: buttonsFor(ns), status: 'ok', result: `מעבר ל${swNow === 'fast' ? 'מהירה' : 'רגילה'}` };
  }
  // 👍 בנספחים — "סיום"; בשאלת ההזמנה 👍 אינו תשובה (צריך מספר, או 👎 — בלי הזמנה)
  if (t === '👍' && !file && s.step === 'files' && !s.pendingNew) t = 'סיום';
  if (t === '👍' && !file && s.step === 'order') return { replies: ['כתבו את מספר ההזמנה (PO…), או *בלי הזמנה* 👎.'], status: 'ok', result: '👍 בשאלת ההזמנה' };
  // 👎 — "לא": בשאלת כן/לא — לא; על סיכום — לא ממשיכים ושואלים מה לתקן; על הטיוטא — מבקשים אישור לביטול
  if (t === '👎' && !file) {
    if (s.creditAsk || s.pendingList || s.pendingNew || ['offer', 'doctype', 'shortage', 'part_alias', 'fast_offer'].includes(s.step)) t = 'לא';
    else if (s.step === 'order') t = 'בלי הזמנה';      // "יש מספר הזמנה?" — 👎 = אין, בלי הזמנה
    else if (s.step === 'files' && !s.fast) t = 'סיום';           // "יש עוד נספחים?" — 👎 = אין (במצב המהיר — "מה לא נכון?")
    else if (s.step === 'review') return askCancel(user, s, { mark: '👎', result: '👎 בבדיקת הטיוטא' });
    else {
      save(user.id, s);
      return { replies: [`👎 מה לא נכון? כתבו מה לתקן, או *ביטול* לביטול הקליטה.${s.lastPrompt ? `\n\n${s.lastPrompt}` : ''}`], status: 'ok', result: `👎 בשלב ${s.step}` };
    }
  }

  // הכפתורים שהעובד ראה — לבן השיח ("השני" ← הכפתור), לפני שהבחירות יורדות
  s.shownButtons = buttonsFor(s);
  s.shownChoices = s.choices ?? null;
  // כפתור מרשימה ← מספר האפשרות. הבחירות תקפות לתשובה אחת בלבד (שלב שמציג רשימה — קובע אותן מחדש)
  if (!file && s.choices?.step === s.step) {
    const i = (s.choices.list ?? []).findIndex((b) => sameLabel(t, b));
    if (i >= 0) t = String(i + 1);
  }
  s.choices = null;

  // צילום מצב לפני התשובה — ל-👎 בהודעה הבאה. רק לפני הטיוטא
  const snap = s.docno ? null : JSON.stringify({ ...s, prev: null, undo: null });

  let out;
  try {
    // קובץ באמצע הקליטה, לפני שלב הנספחים: נספח (נשמר, וחוזרים לשאלה), או מסמך חדש (שואלים)
    const early = !OWN_FILE_STEPS.includes(s.step);
    const nm = !file && !s.pendingList ? t.match(NOTE_CMD) : null;
    if (nm && nm[1].trim().length >= 2) {
      (s.userNotes ??= []).push(nm[1].trim().replace(/\s*\n\s*/g, ' '));
      if (s.docno) await writeDialog(user, s).catch(() => {});
      out = { s, replies: [`📝 נרשם בדו-שיח הפנימי${s.docno ? ` של ${s.docno}` : ' (ייכתב עם הטיוטא)'}: "${s.userNotes[s.userNotes.length - 1]}"${s.lastPrompt ? `\n\n${s.lastPrompt}` : ''}`], result: 'הערה לדו-שיח' };
    }
    if (s.pendingList && !file) {
      if (YES.test(t)) out = await adoptList(s, s.pendingList.doc, `📋 עדכנתי את שורות הקבלה לפי הרשימה שבנספח (${s.pendingList.doc.lines.length} פריטים).`);
      else if (/^(לא|אל|בלי|no)([\s,.!]|$)/i.test(t)) { s.pendingList = null; out = { s, replies: [`👍 הרשימה נשארת כנספח בלבד.${s.lastPrompt ? `\n\n${s.lastPrompt}` : ''}`] }; }
      else out = { s, replies: [listQuestion(s.doc, s.pendingList.doc)] };
    }
    if (!out && s.creditAsk && !file) {
      const ask = s.creditAsk;
      if (YES.test(t) || isCreditWord(t)) out = await creditCurrent(user, s);
      else if (/^(לא|אל|ממש לא|no)([\s,.!❌]|$)/i.test(t)) {
        s.creditAsk = null;
        s.notCredit = true;
        if (ask.resume === 'doc') {
          // ממשיכים בדיוק כמו אחרי קריאת המסמך
          out = s.doc.doc_type === 'other' ? await onMainDoc(user, s, s.files[0], s.doc) : await afterDocType(s);
        } else out = { s, replies: [`👍 ממשיכים כקבלה רגילה.${s.lastPrompt ? `\n\n${s.lastPrompt}` : ''}`], result: 'לא זיכוי — ממשיכים' };
      } else out = { s, replies: [creditQuestion(s)], result: 'חשבונית זיכוי? — בלי תשובה', miss: true };
    }
    if (!out && !file && isCreditWord(t) && s.step !== 'menu' && s.step !== 'offer' && s.step !== 'doc') out = await onCreditWord(user, s);
    if (!out && early && s.pendingNew && !file) out = await answerPendingNew(user, s, t);
    if (!out && early && file) out = await routeFile(user, s, file, t);
    if (!out && t && !file) Converse.remember(s, 'user', t);
    if (!out) out = await step(user, s, t, file, allow);
    // ⚡ במצב המהיר — השאלות שיש להן ברירת מחדל נענות לבד, עד הטיוטא (או עד שאלה שבאמת צריך)
    out = await fastDrive(user, s, out, allow);
  } catch (err) {
    console.error('[משימון] קבלת סחורה:', err.message);
    save(user.id, s);
    alertAdmins(user, s, 'תקלה מול פריוריטי', [`שלב: ${s.step}`, err.message]);
    return { replies: [Priority.isLimitError(err) ? Priority.LIMIT_TEXT : 'משהו השתבש מול פריוריטי. נסו שוב בעוד דקה, או *ביטול*.'], status: 'error', result: `שלב ${s.step}: ${err.message}` };
  }
  // 🗣 "רגע, טעיתי" (בן השיח) — כמו 👎: שלב אחורה (רק לפני הטיוטא)
  if (out.goBack) {
    if (s.lastAlias) Converse.forget(s.company, s.lastAlias.field, s.lastAlias.text);
    if (prev && !s.docno) {
      const back = JSON.parse(prev.snap);
      save(user.id, back);
      return { replies: [Converse.withSay(out.say, `↩️ חזרתי שלב אחד אחורה.${back.lastPrompt ? `\n\n${back.lastPrompt}` : ''}`)], status: 'ok', result: out.result, buttons: buttonsFor(back) };
    }
    out = { s, replies: [Converse.withSay(out.say, s.lastPrompt ?? '') || 'אין לאן לחזור.'], result: out.result };
  }
  if (out.s !== null) {
    const ns = out.s ?? s;
    ns.prev = snap && !ns.docno ? { snap, at: Date.now() } : null;
    if (out.replies?.[0]) Converse.remember(ns, 'bot', out.replies[0]);
  }
  if (out.s === null) { if (out.keepFiles) forget(user.id); else clear(user.id, s); }
  else save(user.id, out.s ?? s);
  if (out.pass) {
    // מעבר נושא — ברירת המחדל: הקליטה מבוטלת לגמרי (גם הטיוטא בפריוריטי), והבוט הרגיל מטפל בבקשה
    const live = out.s !== null && load(user.id);
    if (live && switchCancels()) {
      await cancel(user, live);
      return { pass: true, note: ['menu', 'offer'].includes(live.step) ? '' : DROPPED, replies: [], status: out.status, result: `${out.result} — בוטלה`, offerFiles: out.offerFiles ?? [] };
    }
    return { pass: true, note: '', replies: [], status: out.status, result: out.result, offerFiles: out.offerFiles ?? [] };
  }
  if (released) restarted = [released, restarted].filter(Boolean).join('\n');
  return { replies: restarted ? [restarted, ...out.replies] : out.replies, files: out.files ?? [], status: out.status ?? 'ok', result: out.result ?? `שלב ${(out.s ?? s)?.step ?? 'סיום'}`, docno: s.docno ?? null,
    buttons: out.s === null ? [] : buttonsFor(out.s ?? s), ...(out.offerFiles?.length ? { offerFiles: out.offerFiles } : {}) };
}

/** השלבים שאחרי אישור הכותרת ולפני הטיוטא — תנאי תשלום ("תעשה שוטף", "שוטף 60") עדיין מתעדכנים בהם */
const LATE_PAY_STEPS = ['order', 'lines', 'parts', 'project', 'warehouse', 'files'];

/** תנאי תשלום בהודעה קצרה אחרי הכותרת: מעדכנים, והשאלה הפתוחה חוזרת כמו שהיא. ‎null‎ — לא תנאי תשלום */
function latePayChange(s, t) {
  if (!LATE_PAY_STEPS.includes(s.step) || s.docno) return null;
  if (String(t).replace(/🎙/g, '').trim().split(/\s+/).length > 5) return null;
  const pay = Priority.payFromText(t);
  if (!pay) return null;
  const again = s.lastPrompt ? `\n\n${s.lastPrompt}` : '';
  if (pay.unknown !== undefined) return { s, replies: [`אין בפריוריטי תנאי תשלום שוטף + ${pay.unknown}. האפשרויות: ${Priority.PAY_TERMS.map((p) => Priority.payLabel(p.code)).join(', ')}.${again}`], result: `תנאי תשלום לא קיים: ${pay.unknown}` };
  s.payCode = pay.code;
  if (s.fast && s.step === 'files') return { ...fastAgain(s, `💳 תנאי התשלום עודכנו: *${Priority.payLabel(pay.code)}*${dueText(s, pay.code)}.`), result: `תנאי תשלום: ${Priority.payLabel(pay.code)} (בטיוטא)` };
  return { s, replies: [`💳 תנאי התשלום עודכנו: *${Priority.payLabel(pay.code)}*${dueText(s, pay.code)}.${again}`], result: `תנאי תשלום: ${Priority.payLabel(pay.code)} (בשלב ${s.step})` };
}

// ---------------------------------------------------------------------------
// 🗣 בן השיח (‎flow-converse.js‎, 14.12.26): כשהמזהה של השלב לא הבין — ה-AI, עם כל הידע של הקבלה. רק לפני הטיוטא
// ---------------------------------------------------------------------------

const GR_TALK_NOTES = [
  'הסדר: צילום המסמך ← חברה ← ספק ← אישור הכותרת (ספק, תנאי תשלום, מע"מ) ← הזמנה פתוחה של הספק (או בלי הזמנה) ← בדיקת השורות (כמויות) ← מק"טים לשורות שלא מהזמנה ← פרויקט ← מחסן ← אזור בפרויקט ← נספחים ← טיוטא בפריוריטי ← אישור סופי.',
  'המסמך גובר: כשהעובד אומר ספק או פרויקט אחר ממה שנקרא מהמסמך — confirm, לא set.',
  'תיקון של שורה ("הגיעו רק 8 בלוקים", "שורה 2 — 20") — lines, עם הבקשה בניסוח של העובד.',
  'בלי הזמנה = קליטה לפי המסמך בלבד (order: none).',
  'פרויקט נקבע רק משלב הפרויקט והלאה. שם של פרויקט בשלב מוקדם יותר — chat ("אקבע אותו כשנגיע לפרויקט").',
  'עד הטיוטא שום דבר לא נכתב בפריוריטי. "סיום" בשלב הנספחים פותח את הטיוטא — העובד לוחץ עליו בעצמו.'
];
const GR_TALK_LABELS = { option: '', company: '🏢 חברה', supplier: '🚚 ספק', pay: '💳 תנאי תשלום', vat: 'מע"מ', order: '🧾 הזמנה', project: '📁 פרויקט', warehouse: '🏬 מחסן', area: '📍 אזור' };
/** מה מותר לקבוע בכל שלב (שלב שלא כאן — בלי בן שיח) */
const GR_TALK_FIELDS = {
  doctype: [], company: ['company'], supplier: ['supplier', 'pay', 'vat'], header: ['supplier', 'pay', 'vat'], order: ['order', 'supplier', 'pay'],
  lines: ['pay'], parts: ['pay'], parts_build: ['pay'], chapter: ['pay'], project: ['project', 'pay'], warehouse: ['warehouse', 'project', 'pay'],
  area: ['area', 'warehouse', 'project', 'pay'], files: ['area', 'warehouse', 'project', 'pay'], supplier_docs: [],
  // אחרי שנפתחה טיוטא — רק הסבר, וביטול דרך שאלת האישור ("כן, לבטל 🗑️")
  review: [], shortage: []
};
/** שלבים שאחרי הטיוטא — בן השיח רק מסביר, ולא לוחץ על כפתורים (מאשר / שליחת מייל חוסר לספק) */
const GR_AFTER_DRAFT = ['review', 'shortage'];
// כפתורים שבן השיח לא לוחץ בשם העובד: ביטול, "סיום" (פותח טיוטא), אישור סופי, "ספק חדש — לרכש" (פנייה לרכש)
const GR_NO_TALK_BUTTONS = () => [BTN.cancel, BTN.done, BTN.approve, BTN.confirmFinal, BTN.confirmCancel, SEND_SUP_BTN];
const grSafe = async (fn) => { try { return await fn(); } catch { return null; } };

async function grCatalogs(s, t, fields) {
  const cats = {};
  const raw = {};
  const put = (field, list, id, name) => {
    if (!fields.includes(field) || !list?.length) return;
    cats[field] = list.map((x) => ({ id: String(id(x)), name: String(name(x) ?? '') }));
    raw[field] = new Map(list.map((x) => [String(id(x)), x]));
  };
  // הכפתורים שעל השאלה הפתוחה ("השני", "זה של אבי" ← הכפתור)
  if (!GR_AFTER_DRAFT.includes(s.step)) {
    const btns = (s.shownButtons ?? []).filter((b) => b && !GR_NO_TALK_BUTTONS().some((x) => sameLabel(b, x)));
    if (btns.length) { cats.option = btns.map((b) => ({ id: b, name: b })); raw.option = new Map(btns.map((b) => [b, b])); }
  }
  put('company', s.companyOptions ?? [], (c) => c, (c) => Priority.companyOf(c).name);
  if (fields.includes('supplier') && s.company) {
    const seen = new Map();
    const add = (code, name) => { if (code && !seen.has(String(code))) seen.set(String(code), { code: String(code), name }); };
    for (const x of s.supplierOptions ?? []) add(x.code, x.name);
    if (s.supplier) add(s.supplier.code, s.supplier.name);
    const ws = [...new Set(String(t).split(/\s+/).map((w) => w.replace(/^[מהלבוש](?=\S{3,})/, '').replace(/["'״׳.,!?]/g, '')).filter((w) => w.length >= 3))].slice(0, 4);
    for (const w of ws) {
      const found = await grSafe(() => Priority.findSuppliers(s.company, { vat: '', name: w }));
      for (const x of found?.list ?? []) add(x.SUPNAME, x.SUPDES);
    }
    put('supplier', [...seen.values()].slice(0, 30), (x) => x.code, (x) => x.name);
  }
  put('order', [{ code: 'none', name: 'בלי הזמנה (קליטה לפי המסמך)' }], (x) => x.code, (x) => x.name);
  if (fields.includes('project') && s.company) put('project', (await grSafe(() => projectsOf(s.company))) ?? [], (p) => p.code, (p) => p.des);
  if (fields.includes('warehouse') && s.company) {
    const whs = s.warehouseOptions?.length ? s.warehouseOptions : ((await grSafe(() => Priority.warehouses(s.company))) ?? []);
    put('warehouse', whs, (w) => w.code, (w) => w.name || w.code);
  }
  put('area', s.areas ?? [], (a) => a.chapter, areaName);
  put('pay', Priority.PAY_TERMS ?? [], (p) => p.code, (p) => Priority.payLabel(p.code));
  put('vat', [{ code: 'no', name: 'ללא מע"מ' }, { code: 'yes', name: 'עם מע"מ' }], (x) => x.code, (x) => x.name);
  return { cats, raw };
}

function grState(s) {
  return {
    document: s.doc ? `${docName(s.doc)} ${s.doc.doc_number ?? ''}`.trim() : null,
    supplier_on_document: s.doc?.supplier_name ?? null,
    project_hint_on_document: [s.doc?.project_hint, s.doc?.delivery_place].filter(Boolean).join(' · ') || null,
    company: s.company ? Priority.companyOf(s.company).name : null,
    supplier: s.supplier ? `${s.supplier.name} (${s.supplier.code})` : null,
    pay: s.payCode ? Priority.payLabel(s.payCode) : null,
    vat: s.noVat === undefined ? null : s.noVat ? 'ללא מע"מ' : 'עם מע"מ',
    order: s.order?.ordname ?? (s.ordersChecked === false ? 'בלי הזמנה' : null),
    project: s.project ? `${s.project.des} (${s.project.code})` : null,
    warehouse: s.warehouse ?? null,
    area: s.area ? areaName(s.area) : null,
    lines: (s.lines ?? []).slice(0, 30).map((l) => `${l.n}. ${l.description} — ${qtyText(l.qty)} ${l.unit ?? ''}`.trim()),
    last_choices: { project: prefsOf(s.uid, s.company)?.project?.des ?? null }
  };
}

/** קביעת שדה מבן השיח ← ‎{ out }‎ (השלב הבא) או ‎{ note }‎ (עדכון, והשאלה הפתוחה נשארת) */
async function grSet(user, s, field, x) {
  switch (field) {
    case 'option': {
      // כפתור מרשימה — השלב מבין אותו כמספר האפשרות (‎s.choices‎, כמו בלחיצה)
      const i = s.shownChoices?.step === s.step ? (s.shownChoices.list ?? []).findIndex((b) => sameLabel(x, b)) : -1;
      return { out: await stepCore(user, s, i >= 0 ? String(i + 1) : x, null) };
    }
    case 'company':
      s.company = x; s.via = 'direct';
      return { out: await resolveSupplier(s) };
    case 'supplier': {
      const sup = { code: x.code, name: x.name };
      s.supplier = sup; s.supplierBy = 'user'; s.supplierOptions = null;
      if (s.supReq) { SupReq.close(s.supReq, 'resumed'); s.supReq = null; }
      rememberSupplierAlias(s.company, s.doc?.supplier_name, sup);
      return { out: await askHeader(s) };
    }
    case 'pay':
      s.payCode = x.code;
      return s.step === 'header' ? { out: await askHeader(s) } : { note: `💳 תנאי התשלום: *${Priority.payLabel(x.code)}*${dueText(s, x.code)}` };
    case 'vat':
      s.noVat = x.code === 'no'; s.noVatBy = 'user';
      return s.step === 'header' ? { out: await askHeader(s) } : { note: `🧾 ${x.name}` };
    case 'order':
      s.ordersChecked = false;
      return { out: askLines(s) };
    case 'project':
      if (s.project?.code === x.code) return { note: `📁 הפרויקט כבר *${x.des}* (${x.code}).` };
      s.project = { code: x.code, des: x.des }; s.projectFrom = 'user';
      s.warehouse = null; s.noPref = true; s.projectOptions = null; s.projectPending = null; s.area = null;
      return { out: await chooseWarehouse(s, `📁 הפרויקט: *${x.des}* (${x.code}).`) };
    case 'warehouse':
      if (s.step === 'warehouse') return { out: await stepCore(user, s, x.code, null) };
      s.warehouse = x.code;
      return { note: `🏬 המחסן: *${x.name || x.code}* (${x.code})` };
    case 'area':
      return { out: await onArea(s, x.chapter) };
    default:
      return { note: '' };
  }
}

/** תשובה לשאלה של בן השיח (כפתורים) — ‎null‎: לא תשובה לה, וההודעה מטופלת כרגיל */
const grId = (f, x) => (f === 'area' ? x.chapter : x.code ?? x);
const grName = (f, x) => (f === 'area' ? areaName(x) : f === 'project' ? x.des : x.name ?? '');
const GR_STEP_FIELD = { company: 'company', supplier: 'supplier', order: 'order', project: 'project', warehouse: 'warehouse', area: 'area' };
/** הכינוי משנה משהו שכבר נקבע (ולא את מה שנשאל עכשיו) — שואלים קודם */
function grAliasChanges(s, from, alias) {
  if (GR_STEP_FIELD[from] === alias.field) return false;
  const cur = { supplier: s.supplier?.code, project: s.project?.code, warehouse: s.warehouse, area: s.area?.chapter }[alias.field];
  return Boolean(cur) && cur !== alias.id;
}

async function grOnTalk(user, s, t) {
  const tk = s.talk;
  s.talk = null;
  // הפריטים שהוצעו נשמרו עם השאלה (ספק — מחיפוש לפי המילים של אז)
  const pick = (id) => tk.items?.[id] ?? null;
  let x = null;
  if (tk.kind === 'confirm') {
    if (YES.test(t) || sameLabel(t, BTN.yes)) x = pick(tk.id);
    else if (/^(לא|אל|no|👎|❌)([\s,.!]|$)/i.test(t) || sameLabel(t, BTN.no)) {
      if (tk.alias && tk.heard) Converse.forget(s.company, tk.field, tk.heard);
      const r = reply(s, `בסדר, לא שיניתי. 👍\n\n${tk.asked ?? ''}`.trim());
      s.lastPrompt = tk.asked;
      return r;
    }
  } else {
    const o = (tk.options ?? []).find((y) => sameLabel(t, y.btn) || t === String((tk.options ?? []).indexOf(y) + 1));
    if (o) x = pick(o.id);
  }
  s.lastPrompt = tk.asked;
  if (!x) return null;
  if (tk.heard && Converse.learn(s.company, tk.field, tk.heard, grId(tk.field, x), grName(tk.field, x))) s.lastAlias = { field: tk.field, text: tk.heard };
  const r = await grSet(user, s, tk.field, x);
  return r.out ?? reply(s, `${r.note}\n\n${tk.asked ?? ''}`.trim());
}

async function grUnderstand(user, s, t, { asked, from }) {
  // ⚡ בטיוטא של המצב המהיר — כל השדות
  const fields = s.fast && from === 'files' ? ['supplier', 'vat', 'area', 'warehouse', 'project', 'pay'] : GR_TALK_FIELDS[from] ?? [];
  const { cats, raw } = await grCatalogs(s, t, fields);
  // 🏷️ כינוי שנלמד — בלי AI (לשדה שנשאל / שעוד לא נקבע; שינוי — שאלה)
  const alias = Converse.aliasHit(s.company, t, cats, Object.keys(cats).filter((f) => f !== 'option'));
  if (!alias && !Claude.isEnabled()) return null;
  const res = alias ? { say: '', actions: [{ type: grAliasChanges(s, from, alias) ? 'confirm' : 'set', field: alias.field, id: alias.id, text: '' }] } : await Converse.turn({
    flow: 'goods_receipt', step: from, asked, text: t, state: grState(s), catalogs: cats, fields: Object.keys(cats),
    log: s.talkLog ?? [], notes: GR_TALK_NOTES, userId: s.uid, company: s.company
  });
  if (!res) return null;
  if (alias) s.lastAlias = { field: alias.field, text: t };
  const { say, actions } = res;
  const has = (ty) => actions.some((a) => a.type === ty);
  const tag = (r, what) => (r ? { ...r, result: `בן שיח: ${alias ? 'כינוי — ' : ''}${what}` } : r);
  // אחרי הטיוטא: ביטול — רק דרך שאלת האישור; אין שלב אחורה
  if (s.docno && has('cancel')) return tag(askCancel(user, s, { mark: say ? `${say}\n\n🗑️` : '🗑️', result: 'בן שיח: שאלת ביטול' }), 'שאלת ביטול');
  // השאלה הפתוחה, אחרי מה שבן השיח אמר — לא אותה הודעה שוב
  const again = (pre) => {
    if (s.fast && s.step === 'files') return fastAgain(s, pre);
    const r = reply(s, Converse.withSay(pre, asked)); s.lastPrompt = asked; return r;
  };
  if (has('cancel')) {
    const r = await cancel(user, s);
    return tag({ s: null, ...r, replies: [Converse.withSay(say, r.replies?.[0] ?? 'הקליטה בוטלה.'), ...(r.replies ?? []).slice(1)] }, 'ביטול');
  }
  if (has('pause')) return tag({ s: { ...s, paused: true, pauseNoted: false, lastPrompt: asked }, replies: [say || 'בסדר, הקליטה שמורה. כתבו *קבלת סחורה* כדי להמשיך.'] }, 'השהיה');
  if (has('back')) return { s, goBack: true, say, result: 'בן שיח: שלב אחורה' };
  const sets = actions.filter((a) => a.type === 'set');
  const lines = actions.filter((a) => a.type === 'lines').map((a) => a.text).join('\n');
  const ask = actions.find((a) => a.type === 'confirm' || a.type === 'candidates');
  if (!sets.length && !lines && !ask && has('other_topic')) return pass(s, 'בן שיח: נושא אחר');

  let out = null;
  const notes = [];
  for (const f of Object.keys(GR_TALK_LABELS)) {
    const a = sets.find((y) => y.field === f);
    const x = a && raw[f]?.get(a.id);
    if (!x) continue;
    const r = await grSet(user, s, f, x);
    if (r.out) out = r.out;
    else if (r.note) notes.push(r.note);
    if (!alias && f !== 'option' && t.split(/\s+/).length <= 4 && Converse.learn(s.company, f, t, a.id, grName(f, x))) s.lastAlias = { field: f, text: t };
  }
  if (lines && s.step === 'lines') out = (await stepCore(user, s, lines, null)) ?? out;
  else if (lines && s.fast && s.step === 'files') out = (await fastLineEdit(user, s, lines)) ?? out;
  if (out?.pass) out = null;
  const pre = [say, ...notes].filter(Boolean).join('\n');
  if (ask) {
    const base = out ? out.replies?.[0] ?? asked : asked;
    const name = (id) => cats[ask.field]?.find((c) => c.id === id)?.name ?? id;
    s.choices = null;
    if (ask.type === 'confirm') {
      s.talk = { kind: 'confirm', field: ask.field, id: ask.id, asked: base, items: { [ask.id]: raw[ask.field]?.get(ask.id) }, heard: t, alias: Boolean(alias) };
      return tag(reply(s, Converse.withSay(pre, ask.text || `${GR_TALK_LABELS[ask.field] ? `${GR_TALK_LABELS[ask.field]}: ` : ''}*${name(ask.id)}*?`)), `לאשר ${ask.field} ${ask.id}`);
    }
    const btns = labels(ask.ids.map(name));
    s.talk = { kind: 'candidates', field: ask.field, options: ask.ids.map((id, i) => ({ id, btn: btns[i] })), asked: base, items: Object.fromEntries(ask.ids.map((id) => [id, raw[ask.field]?.get(id)])), heard: t };
    return tag(reply(s, Converse.withSay(pre, ask.text || `${GR_TALK_LABELS[ask.field] ?? ''} — איזה מהם?`.trim())), `אפשרויות ${ask.field}`);
  }
  if (out) {
    if (out.replies?.length) out.replies = [Converse.withSay(pre, out.replies[0]), ...out.replies.slice(1)];
    return tag(out, [...sets.map((a) => `${a.field}=${a.id}`), lines ? 'שורות' : null].filter(Boolean).join(', '));
  }
  // "זהו" — באישור הכותרת / השורות זה "כן" (עוד לא נכתב כלום); בנספחים — "סיום" פותח טיוטא, ולכן העובד לוחץ בעצמו
  if (has('done') && ['header', 'lines'].includes(s.step)) {
    const r = await stepCore(user, s, 'כן', null);
    if (r && !r.pass) { if (r.replies?.length && say) r.replies = [Converse.withSay(say, r.replies[0]), ...r.replies.slice(1)]; return tag(r, 'כן'); }
  }
  if (!pre) return null;
  return tag(again(pre), notes.length ? 'עדכון' : 'תשובה');
}

/*
 * 🛟 רשת הביטחון (15.12.26): הבוט לא התקדם באותו שלב 3 פעמים ברצף — לא שואלים שוב: מציעים לצאת (שלב אחורה / ביטול),
 * ומנהלי המערכת מקבלים את ההודעות שלא הובנו.
 */
const GR_STUCK_MAX = 3;
const GR_BACK_BTN = '↩️ שלב אחורה';
const GR_BACK_TEXT = /^(?:↩️\s*)?(?:שלב\s+אחורה|אחורה|חזור|תחזור)(?:\s*↩️)?$/;
function grStuckGuard(user, s, t, out, stuck, { asked, from }) {
  if (!out || (out.s && out.s !== s)) return out;
  if (!stuck) { s.stuck = null; return out; }
  const st = s.stuck?.step === from ? s.stuck : { step: from, n: 0, texts: [] };
  st.n += 1;
  st.texts = [...st.texts, t].slice(-GR_STUCK_MAX);
  s.stuck = st;
  if (st.n < GR_STUCK_MAX) return out;
  s.stuck = null;
  s.escape = true;
  s.choices = null;
  alertAdmins(user, s, `הבוט לא הבין ${GR_STUCK_MAX} פעמים ברצף`, [`שלב: ${from}`, `השאלה: ${String(asked ?? '').replace(/\s+/g, ' ').slice(0, 200)}`, ...st.texts.map((x) => `• ${x}`)]);
  const r = reply(s, ['🤔 אני לא מצליח להבין, ולא רוצה לשאול אותך שוב ושוב. מנהל המערכת קיבל את ההודעות, כדי שאלמד.', '',
    asked, '', s.docno ? 'אפשר לכתוב אחרת, או לבטל את הקליטה.' : 'אפשר לכתוב אחרת, לחזור שלב (↩️) או לבטל את הקליטה.'].filter((x, i, a) => x || a[i - 1]).join('\n'));
  s.lastPrompt = asked;
  return { ...r, result: `לא הבין ${GR_STUCK_MAX} פעמים (שלב ${from}) — הצעה לצאת` };
}

/**
 * שלב בקבלה: קודם המזהה של השלב (‎stepCore‎). לא הבין ("לא מצאתי…", או "לא לקבלה") — בן השיח, על המצב שלפני.
 * לא התקדם 3 פעמים — רשת הביטחון.
 */
async function step(user, s, t, file, allow = { gr: true, pd: false }) {
  const escaped = s.escape;
  s.escape = false;
  s.lastAlias = null;
  if (escaped && !file && (sameLabel(t, GR_BACK_BTN) || GR_BACK_TEXT.test(t))) return { s, goBack: true, say: '', result: 'יציאה: שלב אחורה' };
  if (!file && t && s.talk) {
    const a = await grOnTalk(user, s, t);
    if (a) { s.stuck = null; return a; }
  }
  if (s.talk) s.talk = null;
  const asked = s.lastPrompt ?? '';
  const from = s.step;
  const ctx = { asked, from };
  const before = JSON.stringify(s);
  const out = await stepCore(user, s, t, file, allow);
  const talkable = !file && t && (from in GR_TALK_FIELDS) && (!s.docno || GR_AFTER_DRAFT.includes(from));
  if (!talkable) return grStuckGuard(user, s, t, out, false, ctx);
  if (out && !out.miss && !(out.pass && !out.offerFiles)) return grStuckGuard(user, s, t, out, false, ctx);
  const after = JSON.stringify(s);
  Converse.restore(s, before);
  const u = await grUnderstand(user, s, t, ctx);
  if (u) return grStuckGuard(user, s, t, u, /תשובה$/.test(u.result ?? ''), ctx);
  Converse.restore(s, after);
  return grStuckGuard(user, s, t, out, Boolean(out?.miss), ctx);
}

async function stepCore(user, s, t, file, allow = { gr: true, pd: false }) {
  if (!file) { const pay = latePayChange(s, t); if (pay) return pay; }
  switch (s.step) {
    case 'menu': {
      // "קבלת סחורה" (הכפתור) — מתחילים. "דרישת רכש" — הבוט מעביר לדרישת הרכש (wa-bot), וכאן רק כשאינה פתוחה לעובד.
      // כל דבר אחר — לא לפריוריטי: יוצאים מהתפריט, והבוט הרגיל מטפל
      if (isPriority(t) && !isTrigger(t) && !file) return reply(s, menuOf(s.allow).text);
      // דרישת רכש מגיעה לכאן רק כשאינה פתוחה לעובד (אחרת wa-bot מעביר אותה לדרישת הרכש). ליתר ביטחון — לא "לא פתוחה" למי שמורשה
      if (/דרישת\s*רכש/.test(t)) return { s: null, replies: [allow.pd ? 'כתבו *דרישת רכש* כדי להתחיל.' : 'דרישת רכש עוד לא פתוחה לך בבוט. אם צריך — פנו למנהל המערכת.'], status: 'ok', result: allow.pd ? 'דרישת רכש — הפניה' : 'דרישת רכש — לא מורשה' };
      if (!allow.gr && (file || isTrigger(t) || /^(1|אחת|אחד)([\s,.!]|$)/.test(t))) return { s: null, replies: ['קבלת סחורה עוד לא פתוחה לך בבוט. אם צריך — פנו למנהל המערכת.'], status: 'ok', result: 'קבלת סחורה — לא מורשה' };
      if (file || isTrigger(t) || /^(1|אחת|אחד)([\s,.!]|$)/.test(t)) {
        s.step = 'doc';
        if (file) return onMainDoc(user, s, file);
        return reply(s, GR_START);
      }
      return { s: null, pass: true, replies: [], status: 'ok', result: 'יציאה מתפריט פריוריטי' };
    }

    case 'doc':
      // "נסה שוב" אחרי תקלה בשירות — אותו צילום, בלי לשלוח שוב
      if (!file && s.files?.[0]?.path && fs.existsSync(s.files[0].path) && (YES.test(t) || /^(נסה|נסי|תנסה|לנסות)?\s*שוב|^retry/i.test(t))) return onMainDoc(user, s, s.files[0]);
      if (!file) {
        if (looksUnrelated(t)) return pass(s, 'מחכה לצילום, והגיעה בקשה אחרת');
        return reply(s, 'מחכה לצילום של תעודת המשלוח או החשבונית. או *ביטול*.');
      }
      // ⚡ בפעם הראשונה — מהירה או רגילה? (הצילום נשמר עד התשובה)
      if (FastMode.needsOffer(user.id, 'gr')) {
        s.files = [{ ...await saveFile(user.id, file, 'מסמך ראשי'), src: srcOf(file) }];
        s.step = 'fast_offer';
        return reply(s, FastMode.offerText('gr'), { result: 'מהירה או רגילה?' });
      }
      return onMainDoc(user, s, file);

    case 'fast_offer': {
      // עוד צילום לפני התשובה (אלבום) — נשמר
      if (file) {
        (s.files ??= []).push({ ...await saveFile(user.id, file, `מסמך ${(s.files ?? []).length + 1}`), src: srcOf(file) });
        return { s, replies: [], result: `מהירה או רגילה: ${s.files.length} צילומים` };
      }
      const a = FastMode.answer(t);
      if (!a) {
        if (looksUnrelated(t)) return pass(s, 'לא תשובה למהירה / רגילה');
        return reply(s, FastMode.offerText('gr'), { miss: true });
      }
      FastMode.set(user.id, 'gr', a === 'fast');
      s.fast = a === 'fast';
      const note = FastMode.chosenText('gr', a);
      s.step = 'doc';
      if (!s.files?.length) return reply(s, `${note}\n\n${GR_START}`, { result: `נבחר: ${a}` });
      const out = await (s.files.length > 1 ? sortBatch(user, s) : onMainDoc(user, s, s.files[0]));
      return { ...out, keep: [note, ...(out.keep ?? [])], replies: out.replies?.length ? [`${note}\n\n${out.replies[0]}`, ...out.replies.slice(1)] : [note] };
    }

    case 'doctype': {
      if (YES.test(t)) return afterDocType(s);
      if (/^(לא|אל|ממש לא|no)([\s,.!]|$)/i.test(t)) return { s: null, replies: ['בסדר, לא נקלט. 👍 אפשר להתחיל שוב עם צילום אחר.'], status: 'ok', result: 'מסמך לא נקלט' };
      return reply(s, `לקלוט את ה${docName(s.doc)} כ*קבלת סחורה*? *כן* 👍 / *לא* 👎`, { miss: true });
    }

    case 'offer': {
      if (file) {
        // עוד תמונה לפני התשובה (כמה תמונות ביחד, אלבום) — נשמרות כולן, בלי לשאול שוב על כל אחת
        s.files.push({ ...await saveFile(user.id, file, `מסמך ${s.files.length + 1}`), src: srcOf(file) });
        return { s, replies: [], result: `הצעה: ${s.files.length} צילומים` };
      }
      if (YES.test(t) || isTrigger(t)) {
        if (FastMode.needsOffer(user.id, 'gr')) { s.step = 'fast_offer'; return reply(s, FastMode.offerText('gr'), { result: 'מהירה או רגילה?' }); }
        s.step = 'doc';
        return s.files.length > 1 ? sortBatch(user, s) : onMainDoc(user, s, s.files[0]);
      }
      // "לא" — לא קבלת סחורה, אבל הקבצים נשארים לבקשה שאחריה ("פרק לי את המחירון לאקסל", סקירה 17.12.26: הבוט ענה
      // "לא צורף קובץ"). הם לא יוצאים לשום מקום בלי שאלה (‎flowInstinct‎)
      if (/^(לא|אל|ממש לא|no)([\s,.!]|$)/i.test(t)) return { s: null, replies: ['בסדר, לא נקלט. 👍'], status: 'ok', result: 'הצעה נדחתה', offerFiles: s.files.map((f) => f.src).filter(Boolean) };
      // לא ענה על ההצעה — ההודעה לבוט הרגיל, וההצעה יורדת. הקבצים — לבקשה שבהודעה ("לאחד אותם לקובץ אחד", סקירה 7.12.26)
      return { s: null, pass: true, replies: [], status: 'ok', result: 'הצעה ירדה — הודעה אחרת', offerFiles: s.files.map((f) => f.src).filter(Boolean) };
    }

    case 'company': {
      const n = /^\s*\d{1,2}\s*$/.test(t) ? Number(t) : null;
      const byName = !n ? Priority.companiesByName(t).map((x) => x.code).filter((x) => s.companyOptions.includes(x)) : [];
      const c = (n && s.companyOptions[n - 1]) || (byName.length === 1 ? byName[0] : null);
      if (!c && !byName.length && looksUnrelated(t)) return pass(s, 'לא תשובה לבחירת חברה');
      if (!c && byName.length > 1) {
        const opts = byName.slice(0, 3);
        s.companyOptions = opts;
        offer(s, opts.map((x) => Priority.companyOf(x).name));
        return reply(s, `יש כמה חברות בשם הזה: ${opts.map((x) => Priority.companyOf(x).name).join(' · ')}. בחרו בכפתור.`);
      }
      if (!c) { offer(s, s.companyOptions.map((x) => Priority.companyOf(x).name)); return reply(s, 'בחרו חברה בכפתור, או כתבו את שמה, או *ביטול*.', { miss: true }); }
      s.company = c;
      s.via = 'direct';
      return resolveSupplier(s);
    }

    case 'supplier': {
      // 🆕 "ספק חדש — לרכש" — בקשה לרכש לפתוח את הספק
      if (!file && isNewSupplier(t)) return askSupplierDocs(user, s);
      // כיתוב של כפתור מהודעה קודמת, או שם הזרימה ("קבלת סחורה") — לא שם ספק לחיפוש (סקירה 14.12.26: "לא מצאתי ספק בשם 'קבלת סחורה'")
      if (!file && isFlowLabel(t)) {
        return reply(s, '⏳ מחכה לשם הספק — בחרו בכפתור, או כתבו שם / מספר ספק בפריוריטי. אין ספק כזה — *ספק חדש — לרכש* 🆕, או *ביטול*.');
      }
      // "ספק …" / "שם ספק: …" גם כאן — רק השם
      t = supplierAnswer(t);
      const n = numberIn(t);
      let sup = s.supplierOptions?.length && n && n <= s.supplierOptions.length && /^\d{1,2}$/.test(t) ? s.supplierOptions[n - 1] : null;
      if (!sup && /^\d{3,}$/.test(t)) {
        // מספר ספק בפריוריטי
        const x = await Priority.supplierByCode(s.company, t);
        if (!x) return reply(s, `אין ספק ${t}. כתבו שם או מספר ספק אחר, או *ביטול*.`);
        sup = { code: x.SUPNAME, name: x.SUPDES };
      }
      if (!sup && t && !/^\d+$/.test(t)) {
        const found = await Priority.findSuppliers(s.company, { vat: /^\d{9}$/.test(t) ? t : '', name: t });
        const exact = /^\d+$/.test(t) ? found.list.find((x) => x.SUPNAME === t) : null;
        const list = exact ? [exact] : found.list;
        if (list.length === 1 && (exact || !found.weak)) sup = { code: list[0].SUPNAME, name: list[0].SUPDES };
        else if (list.length) {
          s.supplierOptions = list.map((x) => ({ code: x.SUPNAME, name: x.SUPDES }));
          offer(s, s.supplierOptions.map((x) => x.name));
          return reply(s, [found.weak ? `לא מצאתי ספק בשם "${t}". אולי אחד מאלה?` : 'איזה מהם?', ...s.supplierOptions.map((x) => bullet(`${x.name} (${x.code})`)),
            '', 'בחרו בכפתור, כתבו שם אחר או מספר ספק בפריוריטי. אין ספק כזה — *ספק חדש — לרכש* 🆕, או *ביטול*.'].join('\n'));
        }
      }
      if (!sup && looksUnrelated(t)) return pass(s, 'לא תשובה לבחירת ספק');
      if (!sup) return reply(s, `לא מצאתי ספק${t && !/^\d+$/.test(t) ? ` בשם "${t}"` : ''} בחברה הזו. כתבו שם אחר או מספר ספק בפריוריטי. אין ספק כזה — *ספק חדש — לרכש* 🆕, או *ביטול*.`, { miss: true });
      s.supplier = sup;
      s.supplierBy = 'user';
      // נבחר ספק לבקשה שחזרה מהרכש ("זה הספק?") — הבקשה נסגרה
      if (s.supReq) { SupReq.close(s.supReq, 'resumed'); s.supReq = null; }
      rememberSupplierAlias(s.company, s.doc?.supplier_name, sup);
      return askHeader(s);
    }

    case 'supplier_docs': {
      const got = await onSupplierDoc(user, s, t, file);
      if (got) return got;
      if (sameLabel(t, SEND_SUP_BTN) || YES.test(t) || /^(שלח|שלחי|תשלח|תשלחי|לשלוח|סיום|סיימתי|זהו|אין|אין לי|בלי|המשך)([\s,.!]|$)/.test(t)) return sendSupplierRequest(user, s);
      if (looksUnrelated(t)) return pass(s, 'לא תשובה לאישורים לפתיחת ספק');
      return reply(s, supDocsText(s, 'מחכה לאישורים לפתיחת הספק:'));
    }

    case 'header': {
      const pay = Priority.payFromText(t);
      if (pay?.unknown !== undefined) return reply(s, `אין בפריוריטי תנאי תשלום שוטף + ${pay.unknown}. האפשרויות: ${Priority.PAY_TERMS.map((p) => Priority.payLabel(p.code)).join(', ')}.`);
      if (pay) { s.payCode = pay.code; return askHeader(s); }
      // 🆕 "ספק חדש" — הספק שנמצא אינו הנכון, ואין אחר: בקשה לרכש
      if (!file && isNewSupplier(t)) return askSupplierDocs(user, s);
      // ספק אחר בשפה חופשית: "ספק מועצה מקומית רכסים", "שם ספק: …", "ספק 600038", "ספק אחר"
      const sm = t.match(SUPPLIER_CMD);
      if (sm) {
        const who = sm[1].replace(/\s+/g, ' ').trim();
        s.step = 'supplier';
        s.supplierOptions = null;
        if (!who || /^(אחר|שגוי|לא נכון)$/.test(who)) return reply(s, 'איזה ספק? כתבו את השם או את מספר הספק בפריוריטי.');
        return stepCore(user, s, who, null);
      }
      if (NO_VAT_TEXT.test(t)) { s.noVat = true; s.noVatBy = 'user'; return askHeader(s); }
      if (WITH_VAT_TEXT.test(t.trim())) { s.noVat = false; s.noVatBy = 'user'; return askHeader(s); }
      if (!YES.test(t) && looksUnrelated(t)) return pass(s, 'לא תשובה לאישור חברה וספק');
      if (!YES.test(t)) return reply(s, '*כן* 👍 להמשך, או *ביטול*. ספק אחר — "ספק …" (שם או מספר). לתנאי תשלום אחר — כתבו אותו ("שוטף 60"). מע"מ — *ללא מע"מ* / *עם מע"מ*.', { miss: true });
      return resolveOrder(s);
    }

    case 'order': {
      if (NO_ORDER.test(t)) { s.ordersChecked = false; return askLines(s); }
      const po = (t.match(/PO\s*\d+/i)?.[0] ?? '').replace(/\s+/g, '').toUpperCase();
      if (!po && looksUnrelated(t)) return pass(s, 'לא תשובה למספר הזמנה');
      if (!po) return reply(s, 'כתבו מספר הזמנה (PO…), או *בלי הזמנה* 👎.', { miss: true });
      const o = await Priority.getOrder(s.company, po);
      if (!o) return reply(s, `לא מצאתי את ${po}. כתבו מספר אחר, או *בלי הזמנה* 👎.`);
      if (o.SUPNAME !== s.supplier.code) return reply(s, `${po} שייכת לספק אחר (${o.CDES}). כתבו מספר אחר, או *בלי הזמנה* 👎.`);
      if (o.STATDES !== 'אושרה') return reply(s, `${po} בסטטוס "${o.STATDES}" — אפשר לקבל רק מהזמנה מאושרת. כתבו מספר אחר, או *בלי הזמנה* 👎.`);
      return useOrders(s, [{ ...o, lines: o.lines.filter((l) => (l.TBALANCE ?? 0) > 0) }], o.ORDNAME);
    }

    case 'lines': {
      if (YES.test(t)) {
        const open = s.lines.filter((l) => l.unclear && l.options?.length > 1);
        if (open.length) return reply(s, `❓ קודם שורה ${open[0].n} (${open[0].description}): ${open[0].options.map(qtyText).join(' או ')}?`);
        const low = s.lines.filter((l) => l.order?.confidence === 'low' && !l.lowConfirmed);
        if (low.length && !s.lowAsked) { s.lowAsked = true; return reply(s, `❓ ההתאמה להזמנה בשורות ${low.map((l) => l.n).join(', ')} אינה ודאית. *כן* 👍 — להשאיר, או כתבו "שורה X בלי הזמנה".`); }
        return afterLines(s);
      }
      const noOrder = t.match(/שורה\s*(\d+)\s*בלי הזמנה/);
      if (noOrder) {
        const l = s.lines.find((x) => x.n === Number(noOrder[1]));
        if (l) l.order = null;
        return askLines(s);
      }
      // ✍️ "8" / "כמות 8" על השורה הפתוחה, "קפה עלית 8" — הכמות שהעובד כתב, בלי AI
      const typed = typedQty(s, t);
      if (typed && applyUpdates(s, typed).length) return askLines(s);
      // "שורה 2 כמות 100" — עריכה ישירה מהמסך (או מוקלדת): בלי AI, אותו מסלול
      const exact = LineCmd.parse(t);
      const out = (exact && LineCmd.asReceiptReply(exact)) || await understandReply(s, t);
      if (out.action === 'unrelated') return pass(s, 'לא תשובה על השורות');
      if (out.action === 'confirm') return stepCore(user, s, 'כן', null);
      if (out.action === 'cancel') return cancel(user, s).then((r) => ({ s: null, ...r }));
      if (out.action === 'photo') { const r = await rebuildFromLastPhoto(user, s); if (r) return r; }
      if (out.action === 'rename' && out.renames?.length) {
        const changed = [];
        for (const r of out.renames) {
          const l = s.lines.find((x) => x.n === r.line);
          if (!l || !String(r.description ?? '').trim()) continue;
          changed.push(`שורה ${l.n}: "${l.description}" ← "${r.description.trim()}"`);
          l.description = r.description.trim();
          if (s.doc.lines?.[l.n - 1]) s.doc.lines[l.n - 1].description = l.description;
        }
        if (changed.length) { s.corrections = [...(s.corrections ?? []), `תיאור: ${changed.join('; ')}`]; return askLines(s); }
      }
      if (out.action === 'add' && out.adds?.length) {
        // שורה שחסרה בקריאה — נוספת לרשימה (בלי מק"ט; הקידוד בשלב הבא)
        for (const a of out.adds) {
          (s.doc.lines ??= []).push({ description: a.description, supplier_code: '', qty: a.qty, unit: a.unit, unit_price: a.unit_price, discount_pct: 0, line_total: a.qty * a.unit_price, handwritten: '', unclear: false, options: [] });
          s.lines.push({ n: s.lines.length + 1, description: a.description, supplierCode: '', qty: a.qty, unit: a.unit, price: a.unit_price, discount: 0, handwritten: '', unclear: false, options: [] });
        }
        s.corrections = [...(s.corrections ?? []), `נוספו ע"י המקבל: ${out.adds.map((a) => `${a.description} ${qtyText(a.qty)} × ${money(a.unit_price)}`).join('; ')}`];
        return askLines(s);
      }
      if (out.action === 'answer' && out.choice) {
        const l = s.lines.find((x) => x.unclear);
        const v = Number(String(out.choice).replace(/[^\d.]/g, ''));
        if (l && Number.isFinite(v) && v >= 0) {
          // "180" — הערך עצמו; "2" — האפשרות השנייה (כשאינו אחד הערכים)
          const opts = l.options ?? [];
          l.qty = opts.includes(v) || !(v >= 1 && v <= opts.length) ? v : opts[v - 1];
          l.unclear = false;
        }
        return askLines(s);
      }
      if (out.action === 'update' && applyUpdates(s, out).length) return askLines(s);
      return reply(s, out.question || 'לא הבנתי. *כן* 👍 — אם זה מה שהתקבל, או כתבו מה לתקן (מספר שורה וכמות).', out.question ? {} : { miss: true });
    }

    case 'warehouse': {
      const opts = s.warehouseOptions ?? [];
      const n = /^\d{1,2}$/.test(t) ? Number(t) : null;
      const w = (n && opts[n - 1]) || opts.find((x) => x.code === t.trim() || (x.name && t.trim().length >= 2 && x.name.includes(t.trim())));
      if (!w) { offer(s, opts.map((x) => x.name || x.code)); return reply(s, ['לאיזה מחסן? בחרו בכפתור, או כתבו את שם המחסן:', ...opts.map((x) => bullet(`${x.name || x.code} (${x.code})`))].join('\n'), { miss: true }); }
      s.warehouse = w.code;
      if (s.warehouseRetry) return draftAndShow(user, s);
      const r = askFiles(s);
      return { ...r, replies: [`🏬 מחסן: *${w.name || w.code}* (${w.code})\n\n${r.replies[0]}`] };
    }

    case 'parts': {
      // 🏗️ שורות 000 — בלי שאלה לעובד: עוברות לרכש אוטומטית כשהקבלה סופית (פער 4, פרק 15 באפיון המאוחד)
      if (YES.test(t)) return askProject(s);
      const free = s.lines.filter((l) => !l.order);
      // "שורה 2 ..." — רק לשורה הזו; אחרת — לכל השורות
      const lm = t.match(/שורה\s*(\d+)\s*(.*)$/);
      const target = lm ? free.filter((l) => l.n === Number(lm[1])) : free;
      const rest = (lm ? lm[2] : t).trim();
      if (lm && !target.length) return reply(s, `אין שורה ${lm[1]} בלי הזמנה.`);
      if (/^(כללי|מק"?ט כללי|000)$/.test(rest)) {
        const g = await GrLines.generalCoding(s.company).catch(() => null);
        target.forEach((l) => { l.part = generalPart(g, 'נבחר ע"י המקבל'); });
        return askParts(s);
      }
      // מספר מרשימה שהוצגה — לשורות שהרשימה הוצגה בשבילן
      if (/^\d{1,2}$/.test(rest) && s.partOptions?.length) {
        const p = s.partOptions[Number(rest) - 1];
        const forLines = s.partTarget?.length ? free.filter((l) => s.partTarget.includes(l.n)) : target;
        if (p) { forLines.forEach((l) => { l.part = partOf(p, 'נבחר ע"י המקבל'); }); s.partOptions = null; s.partTarget = null; return askParts(s); }
      }
      const code = rest.match(/[A-Za-z]*\d[\w]*(?:-[\w]+)+/)?.[0];
      if (code) {
        const p = await Priority.partByCode(s.company, code.toUpperCase()).catch(() => null);
        if (!p) return reply(s, `אין מק"ט ${code} בחברה הזו. כתבו מק"ט אחר, מילה מהתיאור, או *כללי*.`);
        target.forEach((l) => { l.part = partOf(p, 'נבחר ע"י המקבל'); });
        return askParts(s);
      }
      // שפה חופשית ("עכבר אלחוטי", "מק"ט העתקות") — חיפוש בקירוב בקטלוג, עם ההקשר של השורה
      const word = rest.replace(/מק"?ט|מקט|פריט/g, '').trim();
      if (word.length >= 2) {
        const context = target.length === 1 ? target[0].description : '';
        let found = await Priority.searchParts(s.company, word, context).catch(() => []);
        let full = found.filter((c) => c.full);
        if (!full.length) {
          // אין התאמה במילים — מילים נרדפות כפי שכתובות בקטלוג ("מזגן" ← "מיזוג אוויר"), וחיפוש נוסף
          const terms = (await ai.partTerms(word, context || target.map((l) => l.description).join(' · ')).catch(() => null))?.terms ?? [];
          const more = [];
          for (const term of terms.slice(0, 5)) more.push(...await Priority.searchParts(s.company, term, context).catch(() => []));
          const seen = new Set(found.map((c) => c.p.PARTNAME));
          found = [...found, ...more.filter((c) => !seen.has(c.p.PARTNAME) && seen.add(c.p.PARTNAME))].sort((a, b) => b.score - a.score);
          full = [];
        }
        // התאמה ברורה: כל המילים נמצאו, ורק פריט אחד כזה (או שהוא מוביל בבירור)
        if (full.length === 1 || (full.length > 1 && full[0].score > full[1].score)) {
          target.forEach((l) => { l.part = partOf(full[0].p, 'נבחר ע"י המקבל'); });
          return askParts(s);
        }
        // אין התאמה מלאה אחת — חלופות לפי ההקשר: ה-AI בוחר עד 5 מתוך המועמדים; בלי AI — לפי הדירוג
        const pool = found.slice(0, 40).map((c) => c.p);
        let pick = [];
        if (pool.length > 5) {
          const r = await ai.parts(word, context || target.map((l) => l.description).join(' · '), pool).catch(() => null);
          pick = (r?.codes ?? []).map((c) => pool.find((p) => p.PARTNAME === c)).filter(Boolean);
        }
        const list = (pick.length ? pick : pool).slice(0, 5);
        if (list.length) {
          s.partOptions = list;
          s.partTarget = target.map((l) => l.n);
          offer(s, list.map((p) => p.PARTDES ?? p.PARTNAME));
          return { s, replies: [[full.length ? `כמה מק"טים מתאימים ל"${word}":` : `לא מצאתי מק"ט שמתאים בדיוק ל"${word}". אולי אחד מאלה:`,
            ...list.map((p) => bullet(codeText(partOf(p, '')))), '', 'בחרו בכפתור, או כתבו תיאור אחר, מק"ט, או *כללי*.'].join('\n')] };
        }
        return reply(s, `לא מצאתי בקטלוג מק"ט שקרוב ל"${word}". כתבו תיאור אחר, מק"ט, או *כללי*.`);
      }
      return reply(s, '*כן* 👍 — להמשיך, או כתבו מק"ט / מילה מהתיאור / *כללי*.', { miss: true });
    }

    case 'shortage': {
      const yes = YES.test(t) || sameLabel(t, BTN.yes);
      if (!yes && !NO_WORD.test(t) && !sameLabel(t, BTN.no)) {
        if (looksUnrelated(t)) return pass(s, 'לא תשובה לחוסר');
        return reply(s, `${s.lastPrompt ?? ''}`.trim(), { miss: true });
      }
      let note = 'בסדר — לא נשלח.';
      if (yes) {
        const files = [];
        try {
          const gr = await Priority.readReceipt(s.company, s.docno);
          const c = Priority.companyOf(s.company);
          files.push({ buf: receiptPdf(gr, { companyLabel: `${c.name.replace(/ — .*/, '')} (${s.company})`, test: Priority.isTest(s.company), order: s.order?.ordname ?? '' }), fileName: `${s.docno}.pdf`, mime: 'application/pdf' });
        } catch (err) { console.error('[משימון] PDF למייל החוסר:', err.message); }
        const r = await BuyerNotices.sendShortage(user, s, shortLines(s), { files, photos: s.files ?? [] });
        note = !r.ok ? '⚠️ לא הצלחתי לשלוח את המייל. מנהל המערכת קיבל פירוט.'
          : r.noSupplierEmail ? `📧 אין מייל לספק בכרטיס בפריוריטי — נשלח לרכש (${r.to}).`
            : `📧 נשלח לספק (${r.to})${r.cc.length ? ', עם עותק לרכש' : ''}.`;
        if (!r.ok) alertAdmins(user, s, 'מייל חוסר / פגם לא נשלח', [r.error]);
      }
      if (queueOf(s).length) return startQueued(user, s, [note]);
      return { s: null, replies: [note], status: 'ok', result: `חוסר ${s.docno}: ${yes ? 'נשלח' : 'לא'}` };
    }
    case 'part_alias': {
      if (YES.test(t) || sameLabel(t, BTN.yes)) return answerAlias(user, s, true);
      if (NO_WORD.test(t) || sameLabel(t, BTN.no)) return answerAlias(user, s, false);
      if (looksUnrelated(t)) return pass(s, 'לא תשובה למק"ט מהרכש');
      return reply(s, `${s.lastPrompt ?? ''}`.trim());
    }
    case 'parts_build': {
      if (YES.test(t)) return answerBuild(user, s, true);
      if (NO_WORD.test(t)) return answerBuild(user, s, false);
      if (looksUnrelated(t)) return pass(s, 'לא תשובה לבניית מק"טים');
      return reply(s, `${s.lastPrompt ?? ''}\n\n*כן* 👍 — לשלוח לרכש, *לא* 👎 — להמשיך בלי.`.trim(), { miss: true });
    }

    case 'chapter': {
      const sug = s.chapterSuggestion;
      if (YES.test(t) && sug) s.chapter = { chapter: sug.chapter, topic: sug.topic };
      else if (YES.test(t)) { await codeLines(s); return askParts(s); }
      else {
        const m = t.match(/(\d{2})\s+(\d{2}-\d{2})/);
        if (!m && looksUnrelated(t)) return pass(s, 'לא תשובה לתת פרק');
        if (!m) return reply(s, 'כתבו תת פרק ותת נושא (למשל "98 90-00"), או *כן* 👍 להצעה.', { miss: true });
        s.chapter = { chapter: m[1], topic: m[2] };
      }
      return askProject(s);
    }

    case 'area': {
      if (file) return reply(s, 'קודם האזור בפרויקט — ואז הנספחים.');
      // 🏬 "מחסן" בשאלת האזור — רשימת המחסנים, ואחרי הבחירה חוזרים לאזור (סקירה 6.12.26: נקלט כשם של אזור)
      if (/^(מחסן|מחסנים|שנה מחסן|לשנות מחסן|החלף מחסן|פירוט מחסנים|רשימת מחסנים)([\s,.!?]|$)/.test(t.trim())) return listWarehouses(s);
      if (s.warehouseChoices) {
        const choices = s.warehouseChoices;
        s.warehouseChoices = null;
        const w = (/^\d{1,2}$/.test(t.trim()) && choices[Number(t) - 1])
          || (t.trim().length >= 2 ? choices.find((x) => x.code === t.trim() || (x.name ?? '').includes(t.trim())) : null);
        if (w) {
          s.warehouse = w.code;
          return askArea(s, `🏬 המחסן שונה ל*${w.name || w.code}* (${w.code}).\n\n📍 *לאיזה אזור בפרויקט שייכת הסחורה?* (תת פרק)`);
        }
      }
      return onArea(s, t);
    }

    case 'project': {
      t = t.replace(/^\s*(?:פרו+י+קט|פרוקט)(?:\s+אחר)?\s*[:\-–]?\s*/, '').trim() || t;
      // הצעה אחת מה-AI מחכה לאישור
      if (s.projectPending) {
        const pend = s.projectPending;
        if (YES.test(t)) { s.projectPending = null; s.project = pend; s.projectFrom = 'doc'; return chooseWarehouse(s); }
        s.projectPending = null;
        if (/^(לא|no)([\s,.!]|$)/i.test(t)) return askOtherProject(s, pend);
      }
      // מספר מהרשימה — רק כשנכתב מספר קטן לבד, והרשימה הוצגה ("2"). "49" או "207" הם מספרי מגרש
      const n = /^\d{1,2}$/.test(t) ? Number(t) : null;
      let p = n && n <= (s.projectOptions?.length ?? 0) ? s.projectOptions[n - 1] : null;
      if (!p) {
        const all = await projectsOf(s.company);
        const code = t.match(/PR\d+/i)?.[0]?.toUpperCase();
        if (code) {
          p = all.find((x) => x.code === code);
          if (!p) return reply(s, `אין פרויקט ${code} בחברה הזו. כתבו את השם במילים שלכם, או קוד אחר.`);
        } else {
          if (!Priority.matchProjects(all, t, { all: true }).length) {
            const note = await sandboxNote(s, t, all);
            if (note) return reply(s, note);
          }
          const found = await findProjects(all, t);
          // ה-AI אמר שההודעה אינה על פרויקט ("תבדוק למה תיוג הרכב לא נשלח") — היא לבוט הרגיל
          if (!found.list.length && (found.unrelated || looksUnrelated(t))) return pass(s, 'לא תשובה לשאלת הפרויקט');
          if (found.list.length === 1 && found.by === 'code') p = found.list[0];
          else if (found.list.length === 1) {
            // ה-AI הבין לבד — שואלים לפני ששייכים
            s.projectPending = found.list[0];
            return reply(s, `📁 *${found.list[0].des}* (${found.list[0].code})? *כן* 👍, או כתבו אחרת.`);
          } else if (found.list.length) {
            s.projectOptions = found.list.slice(0, 9);
            offer(s, s.projectOptions.map((x) => x.des));
            return reply(s, ['לאיזה מהם התכוונת?', ...s.projectOptions.map((x) => bullet(`${x.des} (${x.code})`)), s.projectOptions.length > 3 ? '\nאו כתבו שם מדויק יותר.' : ''].join('\n').trim());
          } else {
            return reply(s, found.question || 'לא מצאתי פרויקט כזה. כתבו במילים אחרות (למשל "אלעד 49" או "נהריה"), או קוד (PR…).', { miss: true });
          }
        }
      }
      s.project = p;
      s.projectFrom = 'user';
      return chooseWarehouse(s);
    }

    case 'files':
      if (s.pendingNew && !file) { const r = await answerPendingNew(user, s, t); if (r) return r; }
      if (file) return routeFile(user, s, file, t);
      // ⚡ הטיוטא לבדיקה: "פתח טיוטה", או שינוי בשפה חופשית
      if (s.fast) { const r = await fastPreviewEdit(user, s, t); if (r) return r; }
      if (/^(מחסן|מחסנים|שנה מחסן|לשנות מחסן|החלף מחסן|פירוט מחסנים|רשימת מחסנים)([\s,.!?]|$)/.test(t.trim())) return listWarehouses(s);
      // 📍 "תת פרק …" / "אזור …" — לפני הטיוטא (קבלה בלי הזמנה)
      const am = !s.order && (s.areas ?? []).length ? t.match(AREA_CMD) : null;
      if (am) {
        const what = am[1].replace(/\s+/g, ' ').trim();
        if (!what || /^אחר$/.test(what)) return askArea(s, '📍 *לאיזה תת פרק?*');
        return onArea(s, what);
      }
      // "פרויקט …" — פרויקט אחר (במקום ברירת המחדל); המחסן נבחר מחדש
      const pm = t.match(/^\s*(?:(?:לשנות|שנה|תשנה)\s+)?(?:ה)?(?:פרו+י+קט|פרוקט)(?:\s+אחר)?(?=[\s:\-–]|$)\s*[:\-–]?\s*([\s\S]*)$/);
      if (pm) {
        s.project = null; s.warehouse = null; s.noPref = true; s.projectOptions = null; s.projectPending = null;
        const what = pm[1].replace(/\s+/g, ' ').trim();
        if (!what || /^אחר$/.test(what)) return askProject(s);
        s.step = 'project';
        return stepCore(user, s, what, null);
      }
      const wByName = s.warehouseChoices && t.trim().length >= 2 ? s.warehouseChoices.find((x) => x.code === t.trim() || (x.name ?? '').includes(t.trim())) : null;
      if (wByName || (/^\d{1,2}$/.test(t.trim()) && s.warehouseChoices?.[Number(t) - 1])) {
        const w = wByName ?? s.warehouseChoices[Number(t) - 1];
        s.warehouseChoices = null;
        s.warehouse = w.code;
        const r = askFiles(s);
        return { ...r, replies: [`🏬 המחסן שונה ל*${w.name || w.code}* (${w.code}).\n\n${r.replies[0]}`] };
      }
      if (!DONE_FILES.test(t) && looksUnrelated(t)) return pass(s, 'לא נספח ולא סיום');
      /*
       * 📁 שם פרויקט לבד ("מטה", "משרדים נשר") — אחרי "פרויקט: X — הבחירה האחרונה שלך" העובד משנה כך את הפרויקט
       * (סקירה 2.12.26: נענה ב"שלחו נספח", והקבלה נפתחה על פרויקט ברירת המחדל). התאמה מדויקת — משתנה מיד;
       * אחרת — שלב הפרויקט (הצעה לאישור או רשימה). לא פרויקט — כמו קודם.
       */
      if (!DONE_FILES.test(t) && t.trim().length >= 2) {
        const all = await projectsOf(s.company).catch(() => []);
        const found = all.length ? await findProjects(all, t).catch(() => null) : null;
        if (found?.list?.length) {
          s.warehouse = null; s.noPref = true; s.projectPending = null; s.projectOptions = null;
          if (found.list.length === 1 && found.by === 'code') {
            const p = found.list[0];
            s.project = p; s.projectFrom = 'user';
            return chooseWarehouse(s, `📁 הפרויקט שונה ל*${p.des}* (${p.code}).`);
          }
          s.project = null; s.step = 'project';
          return stepCore(user, s, t, null);
        }
      }
      if (!DONE_FILES.test(t) && s.fast) return { ...fastAgain(s, 'לא הבנתי מה לשנות. כתבו למשל "שורה 2: 5 ולא 6", "בלי שורה 3", "פרויקט …", "אזור …", "ספק …" — או *פתח טיוטה* ✅.'), miss: true };
      if (!DONE_FILES.test(t)) return reply(s, 'שלחו נספח, או *סיום* 👍 להמשך.', { miss: true });
      return draftAndShow(user, s);

    case 'review': {
      if (s.pendingNew && !file) { const r = await answerPendingNew(user, s, t); if (r) return r; }
      // ⚡ צילום אחרי שנפתחה הטיוטא — נספח, בלי לשאול (הוחלט 15.12.26)
      if (file && s.fast) return attachNow(user, s, await saveFile(user.id, file, `נספח ${s.files.length}`));
      if (file) return routeFile(user, s, file, t);
      if (s.fast) {
        // "סיום" — סופית, בלי שאלת אישור נוספת; כל שינוי — על הטיוטא (‎fastReopen‎)
        if (sameLabel(t, BTN.done) || /^(סיום|סיימתי|זהו|תסיים|לסיים|סופי|סופית|מאשר|מאשרת|אישור|אשר|👍|👌|✅|✔)([\s,.!🏁]|$)/.test(t)) { t = 'מאשר'; s.confirmFinal = true; }
        else if (!Priority.payFromText(t)) return fastReopen(user, s, t, allow);
      }
      const pay = Priority.payFromText(t);
      if (pay?.unknown !== undefined) return reply(s, `אין בפריוריטי תנאי תשלום שוטף + ${pay.unknown}. האפשרויות: ${Priority.PAY_TERMS.map((p) => Priority.payLabel(p.code)).join(', ')}.`);
      if (pay) {
        await Priority.setHeader(s.company, s.docno, { MED_MXPAYCODE: pay.code });
        s.payCode = pay.code;
        await writeDialog(user, s).catch(() => {});
        return showDraft(s);
      }
      if (/^(מאשר|מאשרת|אישור|אשר|👍|👌|✅|✔)([\s,.!]|$)/.test(t)) {
        // שאלת אישור לפני סגירה — אחרי "סופית" אי אפשר לבטל מהבוט
        if (!s.confirmFinal) {
          s.confirmFinal = true;
          s.confirmFinalAt = Date.now();
          return { s, replies: [[`🔒 להפוך את *${s.docno}* לסופית?`,
            'אחרי הסגירה אי אפשר לבטל מהבוט — רק בפריוריטי (פעולות ← פתיחת תעודה סופית לעריכה).',
            '*כן* 👍 — לסגור · *חזרה לטיוטא* — להמשיך לבדוק'].join('\n')], result: 'שאלת אישור לפני סגירה' };
        }
        s.confirmFinal = false;
        try {
          // כבר סופית (אושרה במחשב) — לא מאשרים שוב
          if ((await Priority.receiptStatus(s.company, s.docno)) !== 'סופית') await Priority.finalizeReceipt(s.company, s.docno);
        } catch (err) {
          alertAdmins(user, s, 'GR לא הפך לסופי', [err.message]);
          return { s: null, replies: [`ה-GR *${s.docno}* נשמר כטיוטא, אבל לא הפך לסופי. מנהל המערכת קיבל הודעה ויטפל.`], status: 'error', result: `סופית נכשלה: ${err.message}` };
        }
        // ה-GR האחרון שהפך לסופי — ל-👎 שנשלח מיד אחר כך (פריוריטי לא מחזיר סופית לטיוטא דרך ה-API)
        D.setSetting(doneKey(user.id), { docno: s.docno, company: s.company, supplier: s.supplier?.name ?? '', at: Date.now() });
        Chain.progress(user.id, 'receipt', { stage: 'done', docno: s.docno, company: s.company, supplier: s.supplier?.name ?? '' });
        const stamped = await stampDoc(user, s);
        // 📣 לרכש: שורה שלא בהזמנה (מייל עכשיו), ותעודה בלי מספר הזמנה (לדוח השבועי)
        const toBuyer = [await BuyerNotices.afterFinal(user, s, extraLines(s)).catch((err) => { console.error('[משימון] הודעה לרכש מקבלת סחורה:', err.message); return ''; }),
          await sendToBuild(user, s).catch((err) => { console.error('[משימון] מק"טים לבנייה מקבלת סחורה:', err.message); return ''; })].filter(Boolean).join('\n');
        const done = `✅ *קבלת סחורה ${s.docno}* נקלטה כסופית.\n${companyLine(s)}\nספק: ${s.supplier.name}${s.order ? ` · הזמנה ${s.order.ordname}` : ''}${stamped ? `\n🏷️ מספר ה-GR נכתב על ה${docName(s.doc)} — מצורף, ונשמר כנספח בפריוריטי.` : ''}${toBuyer ? `\n${toBuyer}` : ''}`;
        // 📧 חוסר / פגם מול התעודה — "לשלוח לספק ולרכש?" (הקליטה כבר סופית; התשובה לא משנה אותה)
        const short = shortLines(s);
        if (short.length) {
          s.step = 'shortage';
          return reply(s, [done, '', `📉 *חוסר / פגם מול התעודה:*`,
            ...short.map((l) => `• ${l.description} — בתעודה ${qtyText(l.docQty)}, התקבל ${qtyText(l.qty)}`), '',
            '*לשלוח לספק ולרכש?* (מהמייל שלך, עם הקבלה והתמונות) *כן* 👍 / *לא* 👎'].join('\n'), { files: stamped ? [stamped] : [], result: `GR סופי ${s.docno}; חוסר — שאלה` });
        }
        if (queueOf(s).length) { const q = await startQueued(user, s, [done]); return stamped ? { ...q, files: [stamped, ...(q.files ?? [])] } : q; }
        return { s: null, replies: [done], files: stamped ? [stamped] : [], status: 'ok', result: `GR סופי ${s.docno}` };
      }
      // 📁 "פרויקט …" בטיוטא — הפרויקט לא משתנה בטיוטא שכבר נפתחה בפריוריטי; אומרים את זה, ולא "רשמתי" (סקירה 2.12.26)
      if (/^\s*(?:(?:לשנות|שנה|תשנה)\s+)?(?:ה)?(?:פרו+י+קט|פרוקט)(?=[\s:\-–]|$)/.test(t)) {
        const cur = s.project ? `*${s.project.des}* (${s.project.code})` : 'שנבחר';
        return reply(s, [`📁 הפרויקט בטיוטא: ${cur}.`,
          'מהבוט אי אפשר לשנות פרויקט בטיוטא שכבר נפתחה — אפשר לשנות אותו בפריוריטי, או *ביטול* ולקלוט מחדש (ואז לכתוב את שם הפרויקט לפני *סיום*).',
          '', '*מאשר* 👍 — להמשיך עם הפרויקט הזה.'].join('\n'));
      }
      const exact = LineCmd.parse(t);
      const out = (exact && LineCmd.asReceiptReply(exact)) || await ai.reply(s.reviewLines.map((l) => ({ line: l.n, description: l.description, qty: l.qty, options: [] })), t);
      if (out.action === 'unrelated') return pass(s, 'לא תשובה על הטיוטא');
      if (out.action === 'confirm') return stepCore(user, s, 'מאשר', null);
      if (out.action === 'cancel') {
        const r = await cancel(user, s);
        return queueOf(s).length ? startQueued(user, s, r.replies) : { s: null, ...r };
      }
      if (out.action === 'photo') {
        const r = await rebuildFromLastPhoto(user, s);
        if (r) return r;
        return reply(s, 'לא מצאתי בצילום האחרון שורות שמתאימות יותר לסכום שבמסמך. שלחו צילום של טבלת השורות, או כתבו את השורה שחסרה ("חסר כבל HDMI, 1 יח\', 12 ש"ח").');
      }
      if (out.action === 'rename' && out.renames?.length) {
        // תיאור השורה (‎PDES‎) — פתוח לכתיבה בשורות על המק"ט הכללי 000
        const changed = [], problems = [];
        for (const r of out.renames) {
          const l = s.reviewLines.find((x) => x.n === r.line);
          const des = String(r.description ?? '').trim().slice(0, 48);
          if (!l || !des) continue;
          try {
            await Priority.setLineDes(s.company, s.docno, l.kline, des);
            changed.push(`שורה ${l.n}: "${l.description}" ← "${des}"`);
          } catch (err) {
            problems.push({ what: `התיאור של שורה ${l.n} לא שונה (במק"ט שאינו כללי התיאור מכרטיס הפריט)`, err: `תיאור שורה ${l.n}: ${err.message}` });
          }
        }
        if (changed.length) { s.corrections = [...(s.corrections ?? []), `תיאור: ${changed.join('; ')}`]; await writeDialog(user, s).catch(() => {}); }
        return showDraft(s, problems, user);
      }
      if (out.action === 'add' && out.adds?.length && noGeneral(s)) {
        // קבלה מול הזמנה — שורה שחסרה לא נוספת על 000: נרשמת כשורה שלא בהזמנה, ועוברת לרכש כשהקבלה סופית
        for (const a of out.adds) {
          s.lines.push({ n: s.lines.length + 1, description: a.description, qty: a.qty, unit: a.unit, price: a.unit_price, part: null, order: null, skipped: true, added: true });
        }
        s.corrections = [...(s.corrections ?? []), `נוספו ע"י המקבל (לא בהזמנה, בלי מק"ט — לרכש): ${out.adds.map((a) => `${a.description} ${qtyText(a.qty)} × ${money(a.unit_price)}`).join('; ')}`];
        await writeDialog(user, s).catch(() => {});
        const dv = await showDraft(s, [], user);
        return { ...dv, replies: [`⚠️ ${out.adds.length === 1 ? 'השורה לא בהזמנה ואין לה מק"ט — לא נוספה לקבלה' : 'השורות לא בהזמנה ואין להן מק"ט — לא נוספו לקבלה'}. כשהקבלה תהיה סופית — יעברו לרכש.\n\n${dv.replies?.[0] ?? ''}`, ...(dv.replies?.slice(1) ?? [])] };
      }
      if (out.action === 'add' && out.adds?.length) {
        // שורה שחסרה — נוספת לטיוטא על המק"ט הכללי, עם הקידוד של שאר השורות (או הכללי של החברה)
        const like = s.lines.find((l) => l.part?.chapter) ?? null;
        const g = like ? null : await GrLines.generalCoding(s.company).catch(() => null);
        const problems = [];
        for (const a of out.adds) {
          const whole = Number.isInteger(Number(a.qty));
          try {
            await Priority.addFreeLine(s.company, s.docno, { part: '000', description: whole ? a.description : `${qtyText(a.qty)} ${a.unit} · ${a.description}`, qty: whole ? a.qty : 1,
              price: whole ? a.unit_price : Math.round(a.qty * a.unit_price * 100) / 100, chapter: like?.part.chapter ?? g?.chapter, topic: like?.part.topic ?? g?.topic });
          } catch (err) {
            problems.push({ what: `השורה "${a.description}" לא נוספה`, err: `הוספת שורה: ${err.message}` });
          }
        }
        s.corrections = [...(s.corrections ?? []), `נוספו ע"י המקבל: ${out.adds.map((a) => `${a.description} ${qtyText(a.qty)} × ${money(a.unit_price)}`).join('; ')}`];
        await writeDialog(user, s).catch(() => {});
        if (problems.length) alertAdmins(user, s, 'שורה לא נוספה לטיוטא', problems.map((p) => p.err));
        return showDraft(s, problems, user);
      }
      if (out.action === 'update' && out.updates?.length) {
        const changed = [];
        for (const u of out.updates) {
          const l = s.reviewLines.find((x) => x.n === u.line);
          if (!l || !(u.qty >= 0)) continue;
          await Priority.setLineQty(s.company, s.docno, l.kline, u.qty);
          changed.push(`${l.description}: ${qtyText(l.qty)} ← ${qtyText(u.qty)}`);
        }
        if (changed.length) {
          s.corrections = [...(s.corrections ?? []), `${changed.join('; ')}${out.note ? ` (${out.note})` : ''}`];
          await writeDialog(user, s).catch(() => {});
        }
        return showDraft(s);
      }
      if (!out.question) return reply(s, '*מאשר* 👍, תיקון (מספר שורה וכמות, או תיאור חדש), שורה שחסרה (תיאור, כמות ומחיר), צילום של טבלת השורות, או *ביטול*.', { miss: true });
      return reply(s, out.question || '*מאשר* 👍, תיקון (מספר שורה וכמות, או תיאור חדש), שורה שחסרה (תיאור, כמות ומחיר), צילום של טבלת השורות, או *ביטול*.');
    }
    default:
      return { s: null, replies: ['קבלת הסחורה הסתיימה. להתחלה — "קבלת סחורה" וצילום.'] };
  }
}

/** תפריט פריוריטי פתוח (בלי קליטה) */
const inMenu = (userId) => { const s = load(userId); return Boolean(fresh(s) && s.step === 'menu' && Date.now() - (s.at ?? 0) < idleMs()); };
/** בחירה בזרימה אחרת (דרישת רכש) — התפריט יורד */
function dropMenu(userId) { const s = load(userId); if (s?.step === 'menu') clear(userId, s); }

/**
 * 🗂 תצוגה למסך של משימון פריוריטי (‎priority-desk.js‎) — מה שהבוט יודע עכשיו על הקליטה, כנתונים ולא כטקסט.
 * קריאה בלבד: לא משנה את המצב. ‎null‎ — אין קליטה פתוחה.
 */
const VIEW_STEP = {
  offer: 'מסמך מהמייל', doc: 'קריאת המסמך', doctype: 'סוג המסמך', company: 'חברה', supplier: 'ספק', order: 'הזמנה',
  lines: 'השוואת שורות', parts: 'פריטים בלי הזמנה', parts_build: 'מק"טים לבנייה', part_alias: 'מק"ט שהרכש קבע', shortage: 'חוסר / פגם — לשלוח לספק?', project: 'פרויקט', warehouse: 'מחסן', area: 'אזור בפרויקט', header: 'פרטי הכותרת',
  files: 'נספחים', review: 'טיוטא בפריוריטי — מחכה ל"מאשר"'
};
function view(userId) {
  const s = load(userId);
  if (!s || !fresh(s)) return null;
  const d = s.doc ?? {};
  const t = d.totals ?? {};
  const lines = s.step === 'review' && s.reviewLines?.length
    ? s.reviewLines.map((l) => ({ n: l.n, description: l.description, qty: l.qty }))
    : (s.lines ?? []).map((l) => ({ n: l.n, description: l.description, qty: l.qty, unit: l.unit ?? '', price: l.price ?? null, unclear: Boolean(l.unclear || l.handwritten) }));
  return {
    flow: 'receipt', step: s.step, stepLabel: VIEW_STEP[s.step] ?? s.step, paused: Boolean(s.paused),
    docType: s.doc ? docName(d) : '', docNumber: d.doc_number ?? '', date: d.date ?? '',
    company: s.company ? { code: s.company, name: Priority.companyOf(s.company).name, test: Priority.isTest(s.company) } : null,
    supplier: s.supplier ? { code: s.supplier.code, name: s.supplier.name } : (d.supplier_name ? { code: '', name: d.supplier_name, guess: true } : null),
    order: s.order?.ordname ?? '', project: s.project ? (s.project.des || s.project.code) : (s.order?.projectDes ?? ''), warehouse: s.warehouse ?? '',
    pay: s.payCode ? Priority.payLabel(s.payCode) : '', noVat: Boolean(s.noVat), docno: s.docno ?? '',
    totals: { beforeVat: t.before_vat ?? null, vat: t.vat ?? null, total: t.total ?? null },
    // עריכה ישירה בטבלה (‎line-commands.js‎): בהשוואת השורות ובטיוטא. תיאור בטיוטא — רק בשורות על המק"ט הכללי
    editable: ['lines', 'review'].includes(s.step) && !s.paused ? { qty: true, description: true, remove: false } : null,
    // נספחים: הקובץ הראשון הוא המסמך עצמו. מתי אפשר לצרף מהמסך — בשלב הנספחים ובטיוטא
    attachments: Math.max(0, (s.files ?? []).length - 1),
    canAttach: ['files', 'review'].includes(s.step) && !s.paused,
    lines
  };
}

module.exports = { _supplierAnswer: supplierAnswer, oldDraft, docCompany, finalizeOld, view, everOpened, markOpened, inMenu, dropMenu, isTrigger, isPriority, opens, active, pending, docId, pausedNote, abandon, switchCancels, wantsUndoFinal, handle, sweep, _jpegToPdf: jpegToPdf, _codeLines: codeLines, _orderDiffs: orderDiffs, _similarLines: similarLines, _askParts: askParts, _projectsOf: projectsOf, _findProjects: findProjects, _ai: ai, _load: load, _clear: (userId) => clear(userId, load(userId)) };
