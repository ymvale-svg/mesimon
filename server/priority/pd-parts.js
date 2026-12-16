'use strict';
/**
 * 🆕 מק"טים לבנייה — פריטים בדרישת רכש שאין להם מק"ט בפריוריטי (הוחלט 17.11.26).
 *
 * האפיון: "אפיון — סריקת מסמכי רכש לפריוריטי.md", "דרישת רכש ← מק"טים לבנייה".
 *
 *   דרישת רכש — *לא* יוצאת עם מק"ט כללי 000 (הוחלט 17.11.26):
 *   1. "אף אחד" ל"התכוונת ל…" — הפריט בלי מק"ט. ב"סיום": *רק המזוהים* (הדרישה יוצאת בלעדיהם, ‎partial‎) או
 *      *לחכות לרכש* (שום דבר לא נכתב, ‎wait‎). בשני המקרים — מייל דרך משימון למנהלת הרכש, בלי שאלה:
 *      "מק"טים נדרשים לבנייה בהקדם — לבקשת <העובד>".
 *   2. סבב (כל 5 דקות, בשעות העבודה): לכל פריט — מק"ט פעיל *חדש* בקטלוג (שלא היה כשנשלחה הבקשה) שהוא הפריט שביקשו
 *      (ה-AI מכריע; בלי AI — שם דומה). כל מה שנפתח — הודעה ליוזם מיד (גם כשעוד לא נפתחו כולם). מנהלת הרכש לא צריכה לעדכן
 *      אף אחד. **רק המק"טים שנפתחו מאז הסבב הקודם** (‎Priority.newParts‎, לפי ‎PART‎) — קריאה קטנה אחת לחברה, וההתאמה
 *      אצלנו. היה: חיפוש בכל הקטלוג לכל פריט בכל סבב, 24/7 — ‎~400 שורות לפריט כל 5 דקות (דוח הטרנזקציות, 30.11.26).
 *   3. כשכל המק"טים נבנו — ליוזם בבוט *ובמייל*: "המק"טים החסרים נבנו", הרשימה, ו"להמשיך בדרישת הרכש עם הכמויות
 *      והמק"טים?" *כן* ← הדרישה נטענת מוכנה (‎purchase-demand.js‎, ‎startRebuild‎): ב-‎wait‎ — כל הדרישה; ב-‎partial‎ —
 *      החסרים בלבד (השאר כבר יצא). "סיום" שולח אותה.
 *   קבלת סחורה (‎goods-receipt.js‎): שאלה "לשלוח לרכש?" בשלב המק"טים; הקליטה ממשיכה על 000, וכשנבנו — רק הודעה (‎receipt‎).
 *
 * מנהלת הרכש — בהגדרות פריוריטי (‎/priority‎ ← הגדרות): משתמש משימון (‎buyerUserId‎); בהגדרה ישנה — ‎buyerName‎, ‎buyerEmail‎. לא הוגדרה — בדרישה: רק המזוהים, והרשימה
 * למנהלי המערכת; בקבלת סחורה — בלי שאלה.
 */
const crypto = require('node:crypto');
const D = require('../core').Db;
const Auth = require('../core').Auth;
const P = require('../core').Permissions;
const Priority = require('../integrations').Priority;
const Claude = require('../integrations').Claude;
const Paths = require('../core').Paths;
const Xlsx = require('../core').XlsxWrite;
const fs = require('node:fs');
const Mailer = require('../integrations').Mailer;
const Gmail = require('../integrations').Gmail;
const Settings = require('./priority-settings');
const { YES, NO, normalize, sameLabel } = require('../whatsapp').WaUi;
const Ports = require('../core').Ports;

// כל 5 דקות — העובד מחכה עם הדרישה (פער 2, פרק 15 באפיון המאוחד; היה 20). "נפתח" מהרכש — בודק מיד (‎builtCommand‎)
const TICK = 5 * 60 * 1000;
// כיתובים משלה — כדי ש"כן" לשאלה אחרת של הבוט לא ייתפס כאן. "כן" / 👍 סתמי — רק בחצי היום שאחרי השאלה
const BTN_REBUILD = 'כן, להמשיך ✅';
const BTN_MORE = 'כן, דרישה נוספת ✅';
const BTN_SKIP = 'לא, תודה ❌';
const PLAIN_HOURS = 12;
const KEEP_DAYS = 60;
/** 🔒 בקשה סגורה (‎done‎ / ‎expired‎ / ‎asked‎) — נמחקת אחרי ‎PURGE_DAYS‎ מיצירתה; תשובות לפריט דרך הקישור — עד ‎MAX_ANSWERS‎ */
const PURGE_DAYS = 90;
const MAX_ANSWERS = 20;
const ASK_DAYS = 7;
const TZ = 'Asia/Jerusalem';

/** ‎send(userId, text)‎ / ‎ask(userId, text, buttons)‎ — הודעה יזומה בוואטסאפ (‎wa-tasks.js‎, דרך ‎PurchaseDemand.setHooks‎) */
const hooks = { send: null, ask: null };
const setHooks = (h) => Object.assign(hooks, h);

const qty = (n) => Number(n ?? 0).toLocaleString('he-IL', { maximumFractionDigits: 3 });
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const nowHe = () => new Date().toLocaleString('he-IL', { timeZone: TZ, day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
const parse = (v, d) => { try { return JSON.parse(v); } catch { return d; } };
const row = (id) => { const r = D.get('SELECT * FROM pd_part_requests WHERE id = ?', id); return r ? { ...r, header: parse(r.header, {}), items: parse(r.items, []), missing: parse(r.missing, []) } : null; };

function alertAdmins(title, body) {
  try {
    for (const u of D.all("SELECT id FROM users WHERE status = 'active' AND role IN ('superadmin','admin')")) {
      const actor = Auth.loadActor('user', u.id);
      if (actor && P.can(actor, 'manage_automations')) D.notify({ targetType: 'user', targetId: u.id, kind: 'ai', title: `🆕 מק"טים לבנייה: ${title}`, body });
    }
  } catch (err) {
    console.error('[משימון] התראה למנהלים על מק"טים לבנייה:', err.message);
  }
}

// ---------------------------------------------------------------------------
// מנהלת הרכש
// ---------------------------------------------------------------------------

/** ‎{ name, email, userId }‎ — מי שמוגדרת בהגדרות פריוריטי; ‎null‎ — לא הוגדרה (אין שאלות, הזרימה הישנה) */
function contact() {
  const d = Settings.defaults();
  // משתמש משימון שנבחר במסך (מ-19.11.26) — השם והמייל ממנו; לא פעיל עוד — אין מנהלת רכש
  if (d.buyerUserId) {
    const u = Settings.buyerOf(d);
    return u && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(u.email ?? '')) ? { email: u.email, name: u.full_name, userId: u.id } : null;
  }
  const email = String(d.buyerEmail ?? '').trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  const u = D.get("SELECT id, full_name FROM users WHERE lower(email) = lower(?) AND status = 'active'", email);
  return { email, name: String(d.buyerName ?? '').trim() || u?.full_name || 'מנהלת הרכש', userId: u?.id ?? null };
}

// ---------------------------------------------------------------------------
// המייל
// ---------------------------------------------------------------------------

const unitOf = (it) => it.unit || "יח'";
const codingOf = (it) => (it.general ? `${it.general.chapterDes || it.general.chapter || ''} / ${it.general.topicDes || it.general.topic || ''}` : '');
// 🌐 המוצר נבחר מהאתר של היצרן (‎purchase-demand.js‎ — "איזה מהמוצרים של …") — היצרן והקישור, לבניית המק"ט
const webOf = (it) => (it.web ? ` · 🌐 ${it.web.maker}${it.web.url ? `: ${it.web.url}` : ''}` : '');

/** ‎receipt‎ — מקבלת סחורה (‎goods-receipt.js‎): הקליטה ממשיכה על 000, ובלי בנייה מחדש בהמשך */
/** כתובת המערכת (‎public_url‎) — בלעדיה אין קישור לדף התשובה של הרכש */
const baseUrl = () => String(D.getSetting('public_url', '') ?? '').trim().replace(/\/+$/, '');
const answerLink = (token) => (baseUrl() && token ? `${baseUrl()}/parts.html?t=${token}` : '');

function mailOf(user, s, list, to, { source = 'demand', mode = 'wait', token = null } = {}) {
  const link = answerLink(token);
  const company = Priority.companyOf(s.company);
  const receipt = source === 'receipt';
  const via = receipt ? 'קבלת סחורה מבוט משימון' : 'דרישת רכש מבוט משימון';
  const after = receipt
    ? `הסחורה נקלטה בינתיים על מק"ט כללי 000. כשכרטיסי הפריט ייבנו, ${user.full_name} יקבל הודעה בבוט, ובפעם הבאה הבוט ימצא אותם לבד.`
    : `${mode === 'partial' ? 'הדרישה יוצאת בינתיים עם הפריטים שזוהו.' : 'הדרישה ממתינה לבניית המק"טים.'} כשכרטיסי הפריט ייבנו בפריוריטי (בשם דומה), ${user.full_name} יקבל הודעה בבוט ובמייל וימשיך בדרישה עם המק"טים המדויקים.`;
  // ❗ סימן קריאה אדום — בנושא, בראש ההודעה, ובכותרות "חשיבות גבוהה" (‎urgent‎) שמסמנות אותו בתיבה
  const subject = `❗ מק"טים נדרשים לבנייה בהקדם — לבקשת ${user.full_name}`;
  const facts = [
    ['חברה', `${company?.name ?? s.company} (${s.company})`],
    s.project ? ['פרויקט', `${s.project.des} (${s.project.code})`] : null,
    s.supplier ? ['ספק', `${s.supplier.name} (${s.supplier.code})`] : null,
    s.doc?.doc_number ? ['מסמך הספק', s.doc.doc_number] : null,
    ['לבקשת', user.full_name],
    ['תאריך', nowHe()]
  ].filter(Boolean);
  const text = [
    `שלום ${to.name},`, '',
    `להלן מק"טים נדרשים לבנייה בהקדם, לבקשת ${user.full_name} (${via}):`, '',
    ...facts.map(([k, v]) => `${k}: ${v}`), '',
    ...list.map((it, i) => `${i + 1}. ${it.description} — ${qty(it.qty)} ${unitOf(it)}${it.note ? ` (${it.note})` : ''}${codingOf(it) ? ` · מוצע: ${codingOf(it)}` : ''}${it.spec ? ' · 📎 מפרט מצורף' : ''}${webOf(it)}`), '',
    after,
    `\nפותחים מק"ט חדש בפריוריטי — אין צורך לעדכן אף אחד: ${user.full_name} יקבל הודעה בבוט לבד, ברגע שהמק"ט נפתח.`,
    link ? `רק כשהמק"ט כבר קיים, או כדי לכתוב לו הערה: ${link}` : null,
    '', 'בברכה,', 'משימון'
  ].filter((x) => x !== null).join('\n');
  const td = 'style="border:1px solid #ccc;padding:6px 8px"';
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:14px">
<p style="color:#dc2626;font-weight:bold;font-size:16px">❗ דחוף</p>
<p>שלום ${esc(to.name)},</p>
<p><b>להלן מק"טים נדרשים לבנייה בהקדם</b>, לבקשת ${esc(user.full_name)} (${esc(via)}):</p>
<p>${facts.map(([k, v]) => `${esc(k)}: <b>${esc(v)}</b>`).join('<br>')}</p>
<table style="border-collapse:collapse"><tr><th ${td}>#</th><th ${td}>תיאור</th><th ${td}>כמות</th><th ${td}>יחידה</th><th ${td}>הערה</th><th ${td}>תת פרק / משאב מוצע</th></tr>
${list.map((it, i) => `<tr><td ${td}>${i + 1}</td><td ${td}>${esc(it.description)}${it.spec ? '<br>📎 מפרט מצורף' : ''}${it.web ? `<br>🌐 ${esc(it.web.maker)}${it.web.url ? `: <a href="${esc(it.web.url)}">${esc(it.web.url)}</a>` : ''}` : ''}</td><td ${td}>${esc(qty(it.qty))}</td><td ${td}>${esc(unitOf(it))}</td><td ${td}>${esc(it.note)}</td><td ${td}>${esc(codingOf(it))}</td></tr>`).join('\n')}
</table>
<p>${esc(after)}</p>
<p><b>פותחים מק"ט חדש בפריוריטי — אין צורך לעדכן אף אחד:</b> ${esc(user.full_name)} יקבל הודעה בבוט לבד, ברגע שהמק"ט נפתח.</p>
${link ? `<p>רק כשהמק"ט כבר קיים, או כדי לכתוב לו הערה: <a href="${esc(link)}">לענות ל${esc(user.full_name)}</a>.</p>` : ''}
<p>בברכה,<br>משימון</p></div>`;
  return { subject, text, html, urgent: true, attachments: [sheetOf(list), ...specFiles(list)] };
}

/**
 * 📊 הפריטים בלי מק"ט כאקסל מצורף, מימין לשמאל — תיאור ויחידת מידה (בקשת הרכש, 06.12.26): מנהלת הרכש מעתיקה ממנו
 * לבניית המק"טים. אותו קובץ לדרישת רכש ולקבלת סחורה.
 */
function sheetOf(list) {
  const rows = [['תיאור', 'יחידת מידה'], ...list.map((it) => [it.description, unitOf(it)])];
  return { buf: Xlsx.build(rows, { sheetName: 'מק"טים לבנייה', widths: [50, 14] }), fileName: `מק"טים לבנייה ${nowHe().split(',')[0].replace(/[^\d.]/g, '.')}.xlsx`,
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
}

/** 📎 המפרטים שהעובד צירף לפריטים (צילום / PDF) — כקבצים מצורפים למייל לרכש */
function specFiles(list) {
  const out = [];
  for (const it of list) {
    if (!it.spec?.path) continue;
    try {
      const ext = it.spec.mime?.includes('pdf') ? 'pdf' : it.spec.mime?.includes('png') ? 'png' : 'jpg';
      out.push({ buf: fs.readFileSync(it.spec.path), fileName: `מפרט ${out.length + 1} — ${String(it.description).replace(/[\\/:*?"<>|]/g, ' ').slice(0, 60)}.${ext}`, mime: it.spec.mime || 'application/octet-stream' });
    } catch { /* הקובץ כבר נמחק */ }
  }
  return out;
}

/** שליחה דרך משימון: שרת הדואר של המערכת, ואם אינו מוגדר — מתיבת ה-Gmail של העובד. ‎true‎ — יצא */
async function sendMail(user, m, to) {
  const me = D.get('SELECT email, full_name FROM users WHERE id = ?', user.id);
  if (Mailer.isEnabled()) {
    await Mailer.send({ to: to.email, toName: to.name, subject: m.subject, text: m.text, html: m.html, urgent: m.urgent, attachments: m.attachments ?? [], replyTo: me?.email || undefined, replyToName: me?.full_name });
    return true;
  }
  const conn = Gmail.connectionOf(user.id);
  if (!conn?.email) throw new Error('אין שרת דואר במערכת, ולעובד אין תיבת Gmail מחוברת');
  const built = Mailer.buildMessage({ from: conn.email, fromName: user.full_name, to: to.email, toName: to.name, subject: m.subject, text: m.text, html: m.html, urgent: m.urgent, attachments: m.attachments ?? [] });
  await Gmail.send(user.id, built.raw);
  return true;
}

/** מייל טקסט פשוט דרך משימון ל-‎to = { name, email }‎ — עם "שלום" ו"בברכה". זורק כשלא יצא */
async function mailPerson(user, to, subject, body) {
  const text = [`שלום ${to.name},`, '', body, '', 'בברכה,', 'משימון'].join('\n');
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:14px">${text.split('\n').map((l) => esc(l) || '&nbsp;').join('<br>')}</div>`;
  return sendMail(user, { subject, text, html }, to);
}

/**
 * 🛒 שורות בדרישת רכש שפריוריטי לא קיבל (למשל אין תקציב בפרויקט לתת הפרק) — הדרישה נשארה טיוטא. הודעה למנהלת הרכש:
 * התראה במשימון ומייל (הוחלט 19.11.26 — רק לה ולעובד). לא הוגדרה, או שהמייל לא יצא — למנהלי המערכת.
 * מחזיר את שם מי שקיבלה, או ‎null‎.
 */
async function notifyBuyer(user, s, title, lines) {
  const to = contact();
  const company = Priority.companyOf(s.company);
  const body = [`לבקשת: ${user.full_name}`, `חברה: ${company?.name ?? s.company} (${s.company})`, s.project ? `פרויקט: ${s.project.des} (${s.project.code})` : null,
    s.prdno || s.editOf ? `דרישה: ${s.prdno || s.editOf} — נשארה טיוטא, לא נשלחה לאישור` : null, '', ...lines].filter((x) => x !== null).join('\n');
  if (!to) { alertAdmins(title, `${body}\n\n(מנהלת הרכש לא הוגדרה בהגדרות פריוריטי)`); return null; }
  if (to.userId) D.notify({ targetType: 'user', targetId: to.userId, kind: 'ai', title: `🛒 ${title}`, body });
  try {
    await mailPerson(user, to, `${title} — לבקשת ${user.full_name}`, body);
  } catch (err) {
    if (!to.userId) { alertAdmins(title, `${body}\n\nהמייל למנהלת הרכש לא יצא: ${err.message}`); return null; }
  }
  return to.name;
}

/** המק"טים שכבר בקטלוג לתיאור הזה — כדי לזהות בהמשך מק"ט *חדש* */
/**
 * 🛒 רשימת פריטים מעובד שאין לו הרשאה לדרישת רכש בבוט (סקירה 16.12.26) — למנהלת הרכש, כדי שתזמין או תפתח דרישה בשמו:
 * הודעה בבוט, התראה במשימון ומייל. לא הוגדרה — למנהלי המערכת. מחזיר את שם מי שקיבלה, או ‎null‎.
 */
async function forwardList(user, text) {
  const to = contact();
  const title = 'רשימה להזמנה — בלי הרשאה לדרישת רכש';
  const list = String(text ?? '').trim();
  const body = [`מאת: ${user.full_name}`, 'אין לו/ה הרשאה לדרישת רכש בבוט, ולכן הרשימה עברה אלייך — להזמין או לפתוח דרישה בשמו/ה.', '', list].join('\n');
  const toAdmins = (extra) => {
    try {
      for (const u of D.all("SELECT id FROM users WHERE status = 'active' AND role IN ('superadmin','admin')")) {
        D.notify({ targetType: 'user', targetId: u.id, kind: 'ai', title: `🛒 ${title}`, body: `${body}\n\n${extra}` });
      }
    } catch (err) { console.error('[משימון] רשימה לרכש — התראה למנהלים:', err.message); }
  };
  if (!to) { toAdmins('(מנהלת הרכש לא הוגדרה בהגדרות פריוריטי)'); return null; }
  if (to.userId) {
    D.notify({ targetType: 'user', targetId: to.userId, kind: 'ai', title: `🛒 ${title}`, body });
    if (hooks.send) await Promise.resolve(hooks.send(to.userId, `🛒 *${user.full_name}* שלח/ה רשימה להזמנה (אין לו/ה הרשאה לדרישת רכש בבוט):\n\n${list}`))
      .catch((err) => console.error('[משימון] רשימה לרכש — הודעה בבוט:', err.message));
  }
  try {
    await mailPerson(user, to, `${title} — ${user.full_name}`, body);
  } catch (err) {
    if (!to.userId) { toAdmins(`המייל למנהלת הרכש לא יצא: ${err.message}`); return null; }
  }
  return to.name;
}

async function knownCodes(company, description) {
  const found = await Priority.searchParts(company, description).catch(() => []);
  const exact = await Priority.findPartExact(company, description).catch(() => null);
  return [...new Set([exact?.PARTNAME, ...found.map((x) => x.p?.PARTNAME)].filter(Boolean))].slice(0, 300);
}

const headerOf = (s) => ({ supcode: s.supplier?.code ?? null, project: s.project ?? null, warehouse: s.warehouse ?? null, warehouseName: s.warehouseName ?? '', demandCode: s.demandCode ?? null, date: s.date ?? null,
  supplier: s.supplier?.name ?? null, building: s.building ?? null });
const itemsOf = (s) => (s.items ?? []).map(({ n, description, qty: q, unit, note, status, part, general, req, spec, bcoding, zone, web }) => ({ n, description, qty: q, unit, note, status, part, general, req, spec, bcoding, zone, web }));

/**
 * שולח למנהלת הרכש את הפריטים בלי מק"ט (‎list‎ — שורות מהדרישה), ושומר את הבקשה (‎s.partsReq‎).
 * ‎{ ok, to, error }‎.
 */
async function requestBuild(user, s, list, { source = 'demand', mode = 'wait' } = {}) {
  const to = contact();
  if (!to) return { ok: false, error: 'לא הוגדרה מנהלת רכש' };
  if (source === 'receipt') mode = 'receipt';
  const cur = s.partsReq ? row(s.partsReq) : null;
  const reuse = cur && cur.user_id === user.id && cur.status === 'open';
  const token = reuse && cur.token ? cur.token : crypto.randomBytes(18).toString('hex');
  try {
    await sendMail(user, mailOf(user, s, list, to, { source, mode, token }), to);
  } catch (err) {
    alertAdmins('המייל למנהלת הרכש לא נשלח', [`עובד: ${user.full_name}`, `אל: ${to.email}`, err.message].join('\n'));
    return { ok: false, to, error: err.message };
  }
  if (to.userId) {
    D.notify({ targetType: 'user', targetId: to.userId, kind: 'ai', title: `🆕 מק"טים נדרשים לבנייה — לבקשת ${user.full_name}`,
      body: list.map((it) => `• ${it.description} — ${qty(it.qty)} ${unitOf(it)}`).join('\n') });
    // 📨 אונליין בבוט (פער 1, פרק 15 באפיון המאוחד) — העובד מחכה. נכשל — המייל כבר יצא
    if (hooks.send) await Promise.resolve(hooks.send(to.userId, buyerText(user, s, list, source))).catch((err) => console.error('[משימון] מק"טים לבנייה — הודעה לרכש בבוט:', err.message));
  }
  const missing = [];
  for (const it of list) missing.push({ n: it.n, description: it.description, qty: it.qty, unit: unitOf(it), note: it.note ?? '', spec: it.spec ?? null, web: it.web ?? null, known: await knownCodes(s.company, it.description), built: null });
  if (reuse) {
    D.run('UPDATE pd_part_requests SET missing = ?, items = ?, header = ?, token = ? WHERE id = ?',
      JSON.stringify([...cur.missing, ...missing]), JSON.stringify(itemsOf(s)), JSON.stringify(headerOf(s)), token, cur.id);
  } else {
    s.partsReq = Number(D.run('INSERT INTO pd_part_requests (user_id, company, header, items, missing, mode, sent_to, token, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      user.id, s.company, JSON.stringify(headerOf(s)), JSON.stringify(itemsOf(s)), JSON.stringify(missing), mode, to.email, token, D.nowIso()).lastInsertRowid);
  }
  return { ok: true, to };
}

// ---------------------------------------------------------------------------
// 🔗 קישור קבוע: ספק + תיאור ← מק"ט (פער 6)
// ---------------------------------------------------------------------------

/** מפתח לתיאור: בלי גרשיים, רווחים כפולים וסימנים — "בטון ב-30" ו"בטון ב30" הם אותו פריט */
const desKey = (t) => String(t ?? '').toLowerCase().replace(/["'״׳`]/g, '').replace(/(\S)[-–](?=\S)/g, '$1').replace(/[-–_,.:;()/\\]+/g, ' ').replace(/\s+/g, ' ').trim();

/*
 * 🔒 מאיפה הכינוי (סריקת אבטחה 10.12.26, #312): ‎tick‎ — המק"ט נמצא בקטלוג אחרי שנבנה (הסבב) — חל אוטומטית, כמו קודם;
 * ‎link‎ — תשובה מהקישור במייל לרכש (בלי התחברות, רק אסימון) — לא חל לבד: בקבלה הבאה הבוט מציע אותו לעובד, ורק
 * אחרי "כן" הוא קבוע (‎confirmed_by‎ / ‎confirmed_at‎). ‎legacy‎ — כינוי מלפני השינוי (לא ידוע מאיפה) — כמו ‎link‎.
 * ‎saved_by‎ — מי שמר, כשידוע: בקישור — המייל שאליו נשלח הקישור (מי שלחץ בפועל לא ידוע).
 */
const AUTO_SOURCES = new Set(['tick']);

/** מק"ט שנבנה (או צוין) לשורה מספק מסוים — נשמר, והקבלה הבאה של אותו פריט נקלטת עליו (מקישור — רק אחרי אישור העובד) */
function remember(r, m, { source = 'link', by = null } = {}) {
  const sup = r.header?.supcode;
  if (!sup || !m?.built?.code || !desKey(m.description)) return;
  D.run(`INSERT INTO part_aliases (company, supname, des_key, partname, description, created_at, source, saved_by, confirmed_by, confirmed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
    ON CONFLICT(company, supname, des_key) DO UPDATE SET partname = excluded.partname, created_at = excluded.created_at,
      source = excluded.source, saved_by = excluded.saved_by, confirmed_by = NULL, confirmed_at = NULL`,
  r.company, sup, desKey(m.description), m.built.code, String(m.description).slice(0, 200), D.nowIso(), source, by ? String(by).slice(0, 200) : null);
}

const aliasRow = (company, supname, description) => (!supname || !desKey(description) ? null
  : D.get('SELECT partname, source, confirmed_at FROM part_aliases WHERE company = ? AND supname = ? AND des_key = ?', company, supname, desKey(description)));
const isAuto = (a) => AUTO_SOURCES.has(a.source) || Boolean(a.confirmed_at);

/** המק"ט שנקבע לפריט הזה מהספק הזה וחל אוטומטית (מהסבב, או שעובד אישר), או ‎null‎ */
function aliasOf(company, supname, description) {
  const a = aliasRow(company, supname, description);
  return a && isAuto(a) ? a.partname : null;
}

/** 🔒 מק"ט מתשובת הרכש בקישור שעוד לא אושר — להציע לעובד ("בפעם הקודמת הרכש קבע…"), או ‎null‎ */
function aliasToConfirm(company, supname, description) {
  const a = aliasRow(company, supname, description);
  return a && !isAuto(a) ? a.partname : null;
}

/** העובד אישר את המק"ט שהוצע — מעכשיו הכינוי חל אוטומטית (רק אם המק"ט לא השתנה בינתיים) */
function confirmAlias(company, supname, description, partname, userId) {
  if (!supname || !desKey(description)) return false;
  return D.run('UPDATE part_aliases SET confirmed_by = ?, confirmed_at = ? WHERE company = ? AND supname = ? AND des_key = ? AND partname = ?',
    userId ?? null, D.nowIso(), company, supname, desKey(description), partname).changes > 0;
}

/** ההודעה בבוט למנהלת הרכש: מי, מה, ומה לכתוב כשנפתח */
function buyerText(user, s, list, source = 'demand') {
  const receipt = source === 'receipt';
  return [
    receipt ? `🏗️ *מק"טים לבנייה — ${user.full_name} קלט סחורה בלי מק"ט*` : `📨 *${user.full_name} פותח דרישת רכש — ${list.length === 1 ? 'חסר מק"ט אחד' : `חסרים ${list.length} מק"טים`}*`,
    [s.project?.des ? `📁 ${s.project.des}` : null, s.supplier?.name ? `🏪 ${s.supplier.name}` : null, `🏢 ${Priority.companyOf(s.company)?.name ?? s.company}`].filter(Boolean).join(' · '),
    '',
    ...list.map((it, i) => `${i + 1}. ${it.description} — ${qty(it.qty)} ${unitOf(it)}${it.spec ? ' (📎 מפרט במייל)' : ''}`),
    '',
    receipt ? 'הסחורה כבר נקלטה. כשתפתחי מק"ט — בפעם הבאה הבוט ימצא אותו לבד.' : 'העובד מחכה. כשתפתחי את המק"טים בפריוריטי — כתבי כאן *נפתח*, ואעדכן אותו מיד.'
  ].join('\n');
}

/** אחרי "רק המזוהים": מספר הדרישה שיצאה, והשורות כפי שהיו בטיוטא (כולל החסרים) */
function setMode(s, mode, prdno = null) {
  if (!s.partsReq) return;
  D.run('UPDATE pd_part_requests SET mode = ?, prdno = ?, items = ?, header = ? WHERE id = ?', mode, prdno, JSON.stringify(itemsOf(s)), JSON.stringify(headerOf(s)), s.partsReq);
}

// ---------------------------------------------------------------------------
// הסבב: האם המק"טים נבנו
// ---------------------------------------------------------------------------

const wordsOf = (t) => String(t ?? '').replace(/["'״׳(),.:;\-/]/g, ' ').split(/\s+/).filter((w) => w.length >= 2 && !/^\d+$/.test(w));

/*
 * ה-AI מכריע בין המק"טים החדשים: איזה מהם הוא הפריט שהעובד ביקש — גם כשהרכש ניסח אחרת ("5*10" / "5X10", בלי שם היצרן).
 * לא בטוח — אף אחד (עדיף לחכות לסבב הבא מאשר להודיע על פריט אחר). ניתן להחלפה בבדיקות — ‎_ai‎.
 */
const BUILT_SCHEMA = { type: 'object', properties: { code: { type: 'string' }, why: { type: 'string' } }, required: ['code', 'why'], additionalProperties: false };
const ai = {
  async built(m, candidates) {
    const text = JSON.stringify({ task: 'built', item: { description: m.description, qty: m.qty, unit: m.unit, note: m.note ?? '' },
      candidates: candidates.map((p) => ({ code: p.PARTNAME, description: p.PARTDES ?? '' })) });
    return Claude.json({ feature: 'priority.demand', system: fs.readFileSync(Paths.skill('purchase-demand.md'), 'utf8'), content: [{ type: 'text', text }], schema: BUILT_SCHEMA, effort: 'low' });
  }
};

/** מק"ט פעיל חדש (שלא היה כשנשלחה הבקשה) שהוא הפריט שביקשו — או ‎null‎. חיפוש בכל הקטלוג: רק כשאין ‎PART‎ (‎searchMode‎) */
async function findBuilt(company, m) {
  const known = new Set(m.known ?? []);
  const exact = await Priority.findPartExact(company, m.description).catch(() => null);
  if (exact && !known.has(exact.PARTNAME) && (exact.STATDES ?? 'פעיל') === 'פעיל') return exact;
  const found = (await Priority.searchParts(company, m.description).catch(() => [])).filter((x) => x.p && !known.has(x.p.PARTNAME));
  return pickBuilt(m, found);
}

/** המק"טים שנפתחו מאז הסבב הקודם (‎fresh‎ — כבר בידינו): מי מהם הפריט שביקשו — בלי שום קריאה לפריוריטי */
async function builtAmong(m, fresh) {
  const known = new Set(m.known ?? []);
  const pool = fresh.filter((p) => !known.has(p.PARTNAME) && (p.STATDES ?? 'פעיל') === 'פעיל');
  const same = pool.find((p) => normalize(p.PARTDES ?? '') === normalize(m.description));
  if (same) return same;
  return pickBuilt(m, Priority.rankParts(pool, m.description));
}

/** ההכרעה בין המועמדים (‎[{ p, score, full }]‎): ה-AI, ובלעדיו — שם דומה */
async function pickBuilt(m, found) {
  if (!found.length) return null;
  if (Claude.isEnabled()) {
    try {
      const pool = found.slice(0, 10).map((x) => x.p);
      const r = await ai.built(m, pool);
      return pool.find((p) => p.PARTNAME === String(r?.code ?? '').trim()) ?? null;
    } catch (err) {
      console.error('[משימון] מק"טים לבנייה — זיהוי ב-AI (ממשיכים בהתאמת מילים):', err.message);
    }
  }
  const full = found.find((x) => x.full);
  if (full) return full.p;
  // לפחות שתי מילים מהתיאור (או המילה היחידה) — "שם דומה"
  const need = Math.min(2, Math.max(1, wordsOf(m.description).length));
  return found[0].score >= need ? found[0].p : null;
}

const partOf = (p) => ({ code: p.PARTNAME, des: p.PARTDES ?? '', chapter: p.BUD_SUBCHAPTERNAME ?? null, chapterDes: p.BUD_SUBCHAPTERDES ?? '',
  topic: p.BUD_SUBTOPICNAME ?? null, topicDes: p.BUD_SUBTOPICDES ?? '', why: 'נבנה ע"י הרכש' });

/*
 * השאלה — לפי מה שהעובד בחר ב"סיום":
 *   • ‎partial‎ ("רק המזוהים" — הדרישה כבר יצאה): לבנות דרישה חדשה נוספת מהמק"טים שנבנו.
 *   • ‎wait‎ ("לחכות לרכש" — שום דבר עוד לא יצא): להמשיך בדרישה.
 */
const QUESTION = {
  wait: 'להמשיך בדרישת הרכש? (כל הדרישה, עם הכמויות שביקשת והמק"טים שנבנו)',
  partial: 'לבנות דרישה חדשה נוספת מהמק"טים שנבנו, עם הכמויות שביקשת?'
};
const yesBtn = (mode) => (mode === 'partial' ? BTN_MORE : BTN_REBUILD);

/** מייל ליוזם (דרך משימון): המק"טים החסרים נבנו — התשובה בבוט או במשימון. נכשל — רק ביומן */
async function mailWorker(r, text) {
  const u = D.get("SELECT id, full_name, email FROM users WHERE id = ? AND status = 'active'", r.user_id);
  if (!u?.email) return;
  const subject = r.mode === 'partial' ? 'המק"טים החסרים נבנו בפריוריטי — לבנות דרישה נוספת?' : 'המק"טים החסרים נבנו בפריוריטי — להמשיך בדרישת הרכש?';
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:14px">${esc(text).replace(/\*/g, '').replace(/\n/g, '<br>')}</div>`;
  const body = { to: u.email, toName: u.full_name, subject, text: text.replace(/\*/g, ''), html };
  try {
    if (Mailer.isEnabled()) { await Mailer.send(body); return; }
    const conn = Gmail.connectionOf(u.id);
    if (!conn?.email) return;
    await Gmail.send(u.id, Mailer.buildMessage({ ...body, from: conn.email, fromName: 'משימון' }).raw);
  } catch (err) {
    console.error('[משימון] מק"טים לבנייה — מייל ליוזם:', err.message);
  }
}

/** חלק מהמק"טים נפתחו (לא כולם) — הודעה מיד ליוזם, עם הרשימה של מה שנפתח ומה עוד בבנייה; בלי שאלה */
async function tellSome(r, fresh) {
  const left = r.missing.filter((m) => !m.built);
  const text = [`🆕 *נפתחו בפריוריטי המק"טים שלא מצאת:*`, ...fresh.map((m) => `• ${m.description} — ${qty(m.qty)} ${m.unit} ← *${m.built.des}* (${m.built.code})`),
    r.header?.project ? `📁 ${r.header.project.des}` : null, '',
    `⏳ עוד ${left.length === 1 ? 'פריט אחד' : `${left.length} פריטים`} בבנייה ברכש: ${left.map((m) => m.description).join(', ')}.`,
    r.mode === 'receipt' ? null : 'כשכולם ייפתחו — אשאל אם להמשיך בדרישה.'].filter((x) => x !== null).join('\n');
  D.notify({ targetType: 'user', targetId: r.user_id, kind: 'ai', title: '🆕 נפתחו המק"טים שלא מצאת', body: fresh.map((m) => `• ${m.description} ← ${m.built.des} (${m.built.code})`).join('\n') });
  if (hooks.send) await hooks.send(r.user_id, text);
}

/** הודעה ליוזם, בבוט ובמייל: המק"טים החסרים נבנו, הרשימה, ו"להמשיך בדרישה?" (בקבלת סחורה — רק הודעה) */
async function tell(r) {
  const list = r.missing.map((m) => `• ${m.description} — ${qty(m.qty)} ${m.unit} ← *${m.built.des}* (${m.built.code})`);
  const head = `🆕 *המק"טים החסרים נבנו בפריוריטי — להלן הרשימה:*\n${list.join('\n')}`;
  const project = r.header?.project ? `\n📁 ${r.header.project.des}` : '';
  D.notify({ targetType: 'user', targetId: r.user_id, kind: 'ai', title: '🆕 המק"טים החסרים נבנו בפריוריטי', body: r.missing.map((m) => `• ${m.description} ← ${m.built.des} (${m.built.code})`).join('\n') });
  if (r.mode === 'receipt') {
    D.run("UPDATE pd_part_requests SET status = 'done', asked_at = ? WHERE id = ?", D.nowIso(), r.id);
    if (hooks.send) await hooks.send(r.user_id, `${head}${project}\n\nהסחורה${r.header?.supplier ? ` מ${r.header.supplier}` : ''} כבר נקלטה על מק"ט כללי 000 — בפעם הבאה הבוט ימצא אותם לבד.`);
    return;
  }
  const text = `${head}${project}${r.prdno ? `\n_(הדרישה ${r.prdno} כבר נשלחה עם הפריטים שזוהו)_` : ''}\n\n${QUESTION[r.mode] ?? QUESTION.wait}`;
  D.run("UPDATE pd_part_requests SET status = 'asked', asked_at = ? WHERE id = ?", D.nowIso(), r.id);
  if (hooks.ask) await hooks.ask(r.user_id, text, [yesBtn(r.mode), BTN_SKIP]);
  else if (hooks.send) await hooks.send(r.user_id, `${text}\n*כן* 👍 / *לא* 👎`);
  await mailWorker(r, `${text}\n\nלענות — בבוט בוואטסאפ: "${yesBtn(r.mode)}" (או "${BTN_SKIP}").`);
}

/**
 * 🔒 שמירת מידע: בקשה פתוחה ישנה מ-‎KEEP_DAYS‎ — ‎expired‎ והקישור (‎token‎) מתאפס; בקשה שאינה פתוחה ישנה מ-‎PURGE_DAYS‎ — נמחקת
 * (שם העובד, הפרויקט, הספק והפריטים לא נשמרים לתמיד, והקישור במייל לא חי לנצח).
 */
function cleanup() {
  const old = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString();
  D.run("UPDATE pd_part_requests SET status = 'expired', token = NULL WHERE status = 'open' AND created_at < ?", old);
  D.run("UPDATE pd_part_requests SET token = NULL WHERE status = 'expired' AND token IS NOT NULL");
  const purge = new Date(Date.now() - PURGE_DAYS * 86400000).toISOString();
  // 📎 המפרטים של הבקשות שנמחקות — גם הם
  for (const { id } of D.all("SELECT id FROM pd_part_requests WHERE status != 'open' AND created_at < ?", purge)) {
    const r = row(id);
    for (const p of new Set([...r.missing, ...r.items].map((x) => x.spec?.path).filter(Boolean))) { try { fs.unlinkSync(p); } catch { /* כבר נמחק */ } }
  }
  D.run("DELETE FROM pd_part_requests WHERE status != 'open' AND created_at < ?", purge);
}

/*
 * נקודת ההמשך לכל חברה: המספר הפנימי (‎PART‎) הגבוה שכבר נבדק, או ‎'search'‎ — ‎PART‎ סגור ל-API בחברה הזו (חיפוש
 * לפי תיאור, לכל היותר פעם ב-‎SEARCH_GAP‎ לבקשה). מכסת הטרנזקציות נגמרה — החברה מושהית ל-‎QUOTA_PAUSE‎.
 */
const MARKS = 'pd_parts_watermark';
const SEARCH_GAP = 60 * 60 * 1000;
const QUOTA_PAUSE = 60 * 60 * 1000;
const pausedUntil = new Map();
const searchedAt = new Map(); // בקשה ← מתי חיפשנו לה לפי תיאור (מצב ‎search‎)
const marks = () => D.getSetting(MARKS, {}) ?? {};
const setMark = (company, v) => D.setSetting(MARKS, { ...marks(), [company]: v });

/**
 * פריט לפריט: ‎[{ r, m, p }]‎ — מה שנפתח בחברה מאז הסבב הקודם. בהפעלה הראשונה לחברה — נקודת ההתחלה, וחיפוש אחד לפי
 * תיאור (מה שנפתח לפני ההפעלה). ‎force‎ — "נפתח" מהרכש: גם חיפוש לפי תיאור לכל מה שעוד חסר — מק"ט שנפתח בשם אחר
 * וה-AI לא היה בטוח בו כשהופיע לא חוזר בסבב הבא (הסבב רואה רק מה שחדש), ו"נפתח" הוא הדרך לבדוק שוב.
 */
async function builtIn(company, reqs, { force = false } = {}) {
  if ((pausedUntil.get(company) ?? 0) > Date.now()) return [];
  const out = [];
  const open = (r) => r.missing.filter((m) => !m.built);
  const bySearch = async (due) => {
    for (const r of reqs) {
      if (!due(r)) continue;
      searchedAt.set(r.id, Date.now());
      for (const m of open(r)) { const p = await findBuilt(company, m); if (p) out.push({ r, m, p }); }
    }
  };
  const mark = marks()[company];
  try {
    if (mark === 'search') {
      await bySearch((r) => force || Date.now() - (searchedAt.get(r.id) ?? 0) >= SEARCH_GAP);
      return out;
    }
    if (mark == null) {
      const { last } = await Priority.newParts(company, null);
      setMark(company, last);
      await bySearch(() => true);
      return out;
    }
    const { last, parts } = await Priority.newParts(company, mark);
    if (last !== mark) setMark(company, last);
    if (parts.length) for (const r of reqs) for (const m of open(r)) { const p = await builtAmong(m, parts); if (p) out.push({ r, m, p }); }
    if (force) {
      const got = new Set(out.map((x) => x.m));
      for (const r of reqs) for (const m of open(r)) { if (got.has(m)) continue; const p = await findBuilt(company, m); if (p) out.push({ r, m, p }); }
    }
  } catch (err) {
    if (Priority.isLimitError(err)) {
      pausedUntil.set(company, Date.now() + QUOTA_PAUSE);
      console.error(`[משימון] מק"טים לבנייה (${company}) — מכסת הטרנזקציות של פריוריטי נגמרה, נדחה לשעה`);
    } else if (err.noPart) {
      setMark(company, 'search');
      console.error(`[משימון] מק"טים לבנייה (${company}) — ‎PART‎ סגור ל-API, עוברים לחיפוש לפי תיאור (פעם בשעה):`, err.message);
    } else {
      console.error(`[משימון] מק"טים לבנייה (${company}) — סבב:`, err.message);
    }
  }
  return out;
}

let running = false;
/** ‎force‎ — "נפתח" מהרכש: גם מחוץ לשעות העבודה, ובלי לחכות לחיפוש לפי תיאור */
async function tick({ force = false } = {}) {
  if (running || !Priority.isEnabled()) return { checked: 0, told: 0 };
  // מחוץ לשעות העבודה אין למי להודיע — ואין טעם לקרוא מפריוריטי (הבוט דרך השקע — ‎whatsapp‎ כבר מייבא את ‎priority‎)
  if (!force && Ports.has('waBot') && !Ports.get('waBot').workHours()) return { checked: 0, told: 0 };
  running = true;
  let checked = 0;
  let told = 0;
  try {
    cleanup();
    const reqs = D.all("SELECT id FROM pd_part_requests WHERE status = 'open' ORDER BY id").map((x) => row(x.id));
    const companies = new Map();
    for (const r of reqs) { if (!companies.has(r.company)) companies.set(r.company, []); companies.get(r.company).push(r); }
    const freshOf = new Map();
    for (const [company, list] of companies) {
      for (const { r, m, p } of await builtIn(company, list, { force })) {
        if (m.built) continue;
        m.built = partOf(p);
        remember(r, m, { source: 'tick' });
        if (!freshOf.has(r.id)) freshOf.set(r.id, []);
        freshOf.get(r.id).push(m);
      }
    }
    for (const r of reqs) {
      checked += 1;
      D.run('UPDATE pd_part_requests SET missing = ?, checked_at = ? WHERE id = ?', JSON.stringify(r.missing), D.nowIso(), r.id);
      const fresh = freshOf.get(r.id) ?? [];
      if (!fresh.length) continue;
      // כל מה שנפתח — הודעה מיד; כשנפתחו כולם — הרשימה המלאה והשאלה
      try {
        if (r.missing.every((m) => m.built)) await tell(r); else await tellSome(r, fresh);
        told += 1;
      } catch (err) { console.error('[משימון] מק"טים לבנייה — הודעה ליוזם:', err.message); }
    }
  } catch (err) {
    console.error('[משימון] מק"טים לבנייה — סבב:', err.message);
  } finally {
    running = false;
  }
  return { checked, told };
}

/**
 * 🏗️ "נפתח" / "פתחתי" / "נבנו" ממנהלת הרכש בבוט — בודק מיד את כל הבקשות הפתוחות (בלי לחכות לסבב), ומעדכן את העובדים.
 * ‎null‎ — לא ממנהלת הרכש, או לא הודעה כזו.
 */
const BUILT_CMD = /^(?:נפתח|נפתחו|נפתחה|פתחתי|פתחנו|נבנה|נבנו|בניתי|בנינו|מוכן|מוכנים)(?:\s+(?:ה?מק"?טים|ה?מק"?ט|הכל|כולם))?\s*[.!✅👍]*$/;
async function builtCommand(userId, text) {
  const to = contact();
  if (!to?.userId || to.userId !== userId || !BUILT_CMD.test(String(text ?? '').trim())) return null;
  const open = D.all("SELECT id FROM pd_part_requests WHERE status = 'open'").length;
  if (!open) return { text: 'אין כרגע בקשות פתוחות למק"טים 👍', result: 'נפתח: אין בקשות' };
  const r = await tick({ force: true });
  const left = D.all("SELECT id FROM pd_part_requests WHERE status = 'open' ORDER BY id").map((x) => row(x.id))
    .flatMap((x) => x.missing.filter((m) => !m.built).map((m) => ({ m, who: nameOf(x.user_id) })));
  const lines = [
    r.told ? `✅ בדקתי — ${r.told === 1 ? 'עובד אחד עודכן' : `${r.told} עובדים עודכנו`} שהמק"טים נפתחו.` : null,
    left.length ? `⏳ עוד לא מצאתי בקטלוג מק"ט חדש ל: ${left.slice(0, 8).map((x) => `${x.m.description} (${x.who})`).join(', ')}.` : null,
    left.length ? 'אם המק"ט כבר היה קיים, או נפתח בשם אחר — ענו דרך הקישור במייל, וכתבו בו את המק"ט.' : null
  ].filter(Boolean);
  return { text: lines.join('\n') || '✅ בדקתי.', result: `נפתח: עודכנו ${r.told}, נשארו ${left.length}` };
}

let timer = null;
function start() {
  if (timer) clearInterval(timer);
  timer = setInterval(() => void tick(), TICK);
  timer.unref?.();
}

// ---------------------------------------------------------------------------
// תשובת היוזם: לבנות מחדש?
// ---------------------------------------------------------------------------

function asked(userId) {
  const since = new Date(Date.now() - ASK_DAYS * 86400000).toISOString();
  const r = D.get("SELECT id FROM pd_part_requests WHERE user_id = ? AND status = 'asked' AND asked_at >= ? ORDER BY asked_at DESC LIMIT 1", userId, since);
  return r ? row(r.id) : null;
}

/** האם ההודעה היא תשובה לשאלה "לבנות מחדש?" — הכפתורים; "כן" / "לא" / 👍 / 👎 — רק סמוך לשאלה */
function owns(userId, text) {
  const t = normalize(text);
  if (!t || t.split(/\s+/).length > 4) return false;
  const r = asked(userId);
  if (!r) return false;
  if (sameLabel(t, BTN_REBUILD) || sameLabel(t, BTN_MORE) || sameLabel(t, BTN_SKIP)) return true;
  return (YES.test(t) || NO.test(t)) && Date.now() - Date.parse(r.asked_at) < PLAIN_HOURS * 3600000;
}

/**
 * ‎{ rebuild }‎ — הדרישה לבנייה מחדש: חברה, כותרת ושורות (הפריטים החסרים — עם המק"טים שנבנו);
 * או ‎{ replies }‎ — "לא".
 */
function answer(user, text) {
  const r = asked(user.id);
  if (!r) return { replies: ['אין שאלה פתוחה על מק"טים.'], status: 'ok', result: 'מק"טים: אין שאלה' };
  const t = normalize(text);
  D.run("UPDATE pd_part_requests SET status = 'done' WHERE id = ?", r.id);
  if (NO.test(t) || sameLabel(t, BTN_SKIP)) {
    return { replies: ['בסדר — לא נפתחה דרישה. כשתצטרך, כתוב *דרישת רכש* והבוט ימצא את המק"טים החדשים לבד.'], status: 'ok', result: `מק"טים ${r.id}: לא להמשיך` };
  }
  const built = new Map(r.missing.map((m) => [m.n, m]));
  // ‎partial‎ — הדרישה כבר יצאה עם המזוהים: רק הפריטים שנבנו. אחרת — כל הדרישה, והחסרים עם המק"טים החדשים
  const base = r.mode === 'partial' ? r.items.filter((it) => built.has(it.n)) : r.items;
  const items = base.map((it, i) => {
    const m = built.get(it.n);
    const part = m?.built ?? it.part;
    return { ...it, n: i + 1, req: m ? null : it.req, part, status: part && part.code !== '000' ? 'ok' : 'general' };
  });
  return { rebuild: { company: r.company, header: r.header, items, from: r.id, partial: r.mode === 'partial', prdno: r.prdno } };
}

// ---------------------------------------------------------------------------
// 💬 תשובת הרכש לעובד — דף ‎/parts.html?t=…‎ (הקישור במייל; בלי התחברות, מוגן באסימון)
// ---------------------------------------------------------------------------

const byToken = (token) => {
  if (!/^[0-9a-f]{36}$/.test(String(token ?? ''))) return null;
  const r = D.get('SELECT id, status, created_at FROM pd_part_requests WHERE token = ?', token);
  if (!r || r.status === 'expired') return null;
  // 🔒 הקישור במייל תקף ‎KEEP_DAYS‎ מיצירת הבקשה — גם לצפייה בבקשה שכבר נסגרה
  if (Date.parse(r.created_at) < Date.now() - KEEP_DAYS * 86400000) return null;
  return row(r.id);
};
const nameOf = (id) => D.get('SELECT full_name FROM users WHERE id = ?', id)?.full_name ?? '';

/** מה מנהלת הרכש רואה: מי ביקש, אילו פריטים, ומה כבר נענה / נבנה */
function forBuyer(token) {
  const r = byToken(token);
  if (!r) return null;
  return {
    worker: nameOf(r.user_id), company: Priority.companyOf(r.company)?.name ?? r.company, project: r.header?.project?.des ?? '',
    supplier: r.header?.supplier ?? '', receipt: r.mode === 'receipt', open: r.status === 'open', created: r.created_at,
    items: r.missing.map((m) => ({ n: m.n, description: m.description, qty: m.qty, unit: m.unit, note: m.note ?? '', spec: Boolean(m.spec),
      built: m.built ? { code: m.built.code, des: m.built.des } : null, answers: m.answers ?? [] }))
  };
}

/**
 * תשובה של מנהלת הרכש על פריט: ‎code‎ — המק"ט (כבר קיים, או נבנה עכשיו) ו/או ‎note‎ — הערה לעובד.
 * העובד מקבל אותה בבוט מיד. מק"ט — חייב להיות קיים ופעיל בחברה; כשלכל הפריטים יש מק"ט — השאלה "להמשיך?".
 */
async function buyerAnswer(token, { n, code = '', note = '' } = {}) {
  const r = byToken(token);
  if (!r) throw Object.assign(new Error('הקישור אינו תקין'), { status: 404 });
  if (r.status !== 'open') throw Object.assign(new Error('הבקשה כבר טופלה — העובד כבר קיבל את המק"טים'), { status: 409 });
  const m = r.missing.find((x) => x.n === Number(n));
  if (!m) throw Object.assign(new Error('הפריט לא נמצא'), { status: 400 });
  const c = String(code ?? '').trim().toUpperCase().slice(0, 40);
  const text = String(note ?? '').trim().slice(0, 500);
  if (!c && !text) throw Object.assign(new Error('כתבו מק"ט או הערה'), { status: 400 });
  let part = null;
  if (c) {
    const p = await Priority.partByCode(r.company, c).catch(() => null);
    if (!p || (p.STATDES ?? 'פעיל') !== 'פעיל') throw Object.assign(new Error(`אין מק"ט פעיל ${c} ב${Priority.companyOf(r.company)?.name ?? r.company}`), { status: 400 });
    part = { ...partOf(p), why: 'לפי הרכש' };
    m.built = part;
    remember(r, m, { source: 'link', by: r.sent_to });
  }
  // 🔒 הקישור בלי התחברות — כל תשובה שולחת לעובד הודעה; לא בלי סוף
  if ((m.answers?.length ?? 0) >= MAX_ANSWERS) throw Object.assign(new Error('יותר מדי תשובות לפריט הזה — כתבו לעובד ישירות'), { status: 429 });
  (m.answers ??= []).push({ code: part?.code ?? '', note: text, at: D.nowIso() });
  D.run('UPDATE pd_part_requests SET missing = ? WHERE id = ?', JSON.stringify(r.missing), r.id);
  const buyer = contact()?.name ?? 'הרכש';
  const msg = [`💬 *${buyer} (רכש)* על "${m.description}":`, part ? `✅ המק"ט כבר קיים: *${part.des}* (${part.code})` : null, text ? `"${text}"` : null].filter(Boolean).join('\n');
  D.notify({ targetType: 'user', targetId: r.user_id, kind: 'ai', title: `💬 ${buyer} (רכש): ${m.description}`, body: msg.replace(/\*/g, '') });
  try { if (hooks.send) await hooks.send(r.user_id, msg); } catch (err) { console.error('[משימון] תשובת הרכש לעובד:', err.message); }
  if (r.missing.every((x) => x.built)) await tell(r);
  return forBuyer(token);
}

module.exports = { forwardList, builtCommand, aliasOf, aliasToConfirm, confirmAlias, desKey, _remember: remember, _sendMail: sendMail, _ai: ai, BTN_REBUILD, BTN_MORE, BTN_SKIP, notifyBuyer, mailPerson, alertAdmins, forBuyer, buyerAnswer, cleanup, contact, requestBuild, setMode, tick, start, owns, _marks: { MARKS, pausedUntil, searchedAt }, answer, setHooks, _findBuilt: findBuilt, _mailOf: mailOf, _row: row };
