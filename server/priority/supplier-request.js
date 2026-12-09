'use strict';
/**
 * 🆕 בקשה לרכש לפתוח ספק (הוחלט 09.12.26, "אפיון — סריקת מסמכי רכש לפריוריטי.md" — "ספק שלא נמצא").
 *
 * בקבלת סחורה הבוט לא מצא את הספק בפריוריטי — כנראה אין ספק חתום. העובד בוחר *ספק חדש — לרכש*, שולח (אם יש לו)
 * אישור ניהול חשבון ואישור ניהול ספרים, והבקשה יוצאת למנהלת הרכש: מייל עם החשבונית, הנספחים והאישורים — ומה שחסר
 * מסומן ("הרכש יבקש מהספק"). הבקשה נשלחת גם כשחסר (הוחלט 09.12.26).
 *
 *   • **השמירה** — טבלת ‎supplier_requests‎: הספק, החברה (הסביבה), העובד, ומצב קבלת הסחורה (‎state‎) — כדי להמשיך ממנו.
 *   • **בקשה כפולה** — אותו ספק (ח.פ., ובלעדיו — השם) באותה חברה כבר מחכה: לא שולחים שוב לרכש; העובד מצטרף ויקבל הודעה.
 *   • **הזיהוי** (‎check‎) — פעם בשעה לכל ספק שמחכה: חיפוש אחד בפריוריטי (‎findSuppliers‎). לפי ח.פ. — ודאי (‎opened‎);
 *     בלי ח.פ. — שם שמתאים בבירור. התאמה חלשה (ספק חדש שדומה) — ‎maybe‎: העובד נשאל "זה הספק?".
 *   • **ההמשך** — ב-‎goods-receipt.js‎: מצב הקליטה חוזר עם הספק החדש, והבוט ממשיך לבד (הוחלט 09.12.26) — שולח לעובד את
 *     השאלה הבאה (אישור הכותרת). ההודעה ליוזם — בוואטסאפ ובמייל.
 *   • **תזכורת** לרכש — פעם אחת, אחרי יומיים. **פג** — אחרי 30 יום: לעובד הודעה, והקבצים נמחקים.
 *
 * מנהלת הרכש — ‎PdParts.contact()‎. לא הוגדרה — הבקשה נשמרת, ומנהלי המערכת מקבלים התראה.
 */
const fs = require('node:fs');
const D = require('../core').Db;
const Auth = require('../core').Auth;
const P = require('../core').Permissions;
const Priority = require('../integrations').Priority;
const Parts = require('./pd-parts');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
/** בדיקה בפריוריטי לכל ספק שמחכה — לכל היותר פעם בשעה (שאילתה אחת לספק) */
const CHECK_EVERY = HOUR;
const REMIND_AFTER = 2 * DAY;
const EXPIRE_AFTER = 30 * DAY;

/** המסמכים שהרכש צריך לפתיחת ספק */
const DOCS = Object.freeze([
  { kind: 'account', name: 'אישור ניהול חשבון', hint: 'מהבנק', re: /ניהול\s*(?:ה)?חשבון|חשבון\s*(?:ה)?בנק|אישור\s*(?:ה)?בנק|בנק/ },
  { kind: 'books', name: 'אישור ניהול ספרים', hint: '', re: /ניהול\s*(?:ה)?ספרים|ספרים/ }
]);
const docName = (kind) => DOCS.find((d) => d.kind === kind)?.name ?? 'מסמך';
/** סוג האישור לפי מה שהעובד כתב ("זה ניהול ספרים", כיתוב לקובץ). ‎null‎ — לא נאמר */
const kindOf = (text) => DOCS.find((d) => d.re.test(String(text ?? '')))?.kind ?? null;

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const companyName = (c) => Priority.companyOf(c)?.name ?? c;
const normVat = (v) => { const d = String(v ?? '').replace(/\D/g, ''); return d.length >= 7 ? d.padStart(9, '0') : ''; };
const normName = (n) => String(n ?? '').replace(/["'״׳.,\-–()]/g, ' ').replace(/\s+/g, ' ').trim();
const parse = (v, def) => { try { return JSON.parse(v); } catch { return def; } };
const rowOf = (r) => (r ? { ...r, docs: parse(r.docs, []), skip: parse(r.skip, []), found: parse(r.found, []), state: parse(r.state, {}) } : null);
const get = (id) => rowOf(D.get('SELECT * FROM supplier_requests WHERE id = ?', id));

function alertAdmins(title, body) {
  try {
    for (const u of D.all("SELECT id FROM users WHERE status = 'active' AND role IN ('superadmin','admin')")) {
      const actor = Auth.loadActor('user', u.id);
      if (actor && P.can(actor, 'manage_automations')) D.notify({ targetType: 'user', targetId: u.id, kind: 'ai', title: `🆕 פתיחת ספק: ${title}`, body });
    }
  } catch (err) {
    console.error('[משימון] התראה למנהלים על פתיחת ספק:', err.message);
  }
}

/** בקשה פתוחה (שעוד לא נמצא לה ספק) לאותו ספק באותה חברה — לפי ח.פ., ובלעדיו לפי השם. ‎null‎ — אין */
function openFor(company, { vat = '', name = '' } = {}) {
  const v = normVat(vat);
  const rows = D.all("SELECT * FROM supplier_requests WHERE company = ? AND status = 'pending' AND mailed = 1 ORDER BY id", company).map(rowOf);
  return rows.find((r) => (v ? r.vat === v : !r.vat && normName(r.supplier_name) === normName(name))) ?? null;
}

// ---------------------------------------------------------------------------
// המייל לרכש
// ---------------------------------------------------------------------------

/** ‎req‎ — ‎{ company, supplier_name, vat, doc_label, docs }‎; ‎user‎ — מי ביקש */
function requestMail(user, req, { total = null } = {}) {
  const subject = `🆕 פתיחת ספק: ${req.supplier_name || 'ספק חדש'} — ${companyName(req.company)} (${req.company})`;
  const facts = [
    ['ספק', req.supplier_name || '—'],
    ['ח.פ.', req.vat || 'לא מופיע במסמך'],
    ['חברה (סביבה)', `${companyName(req.company)} (${req.company})`],
    ['לבקשת', user.full_name],
    ['המסמך', [req.doc_label, total ? `סה"כ ${Number(total).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₪` : ''].filter(Boolean).join(' · ')]
  ].filter(([, v]) => v);
  const docLines = DOCS.map((d) => (req.docs.includes(d.kind) ? `✅ ${d.name} — מצורף` : `❌ ${d.name} — חסר, נא לבקש מהספק`));
  const missing = DOCS.some((d) => !req.docs.includes(d.kind));
  const auto = req.vat
    ? `כשהספק ייפתח בפריוריטי, משימון יזהה אותו לבד לפי הח.פ., ויודיע ל${user.full_name} להמשיך בקבלת הסחורה.`
    : `במסמך אין ח.פ. — משימון יזהה את הספק לפי השם. נא לפתוח אותו בשם שבמסמך, ומשימון יודיע ל${user.full_name} להמשיך בקבלת הסחורה.`;
  const text = [
    'שלום,', '',
    `${user.full_name} קלט/ה מסמך מספק שאינו קיים בפריוריטי. נא לפתוח ספק חדש:`, '',
    ...facts.map(([k, v]) => `${k}: ${v}`), '',
    'המסמכים לפתיחת הספק:', ...docLines, '',
    `מצורפים: ${req.doc_label || 'המסמך'}${missing ? '' : ', אישור ניהול חשבון ואישור ניהול ספרים'}${req.extra ? ` ועוד ${req.extra} נספחים` : ''}.`,
    auto, '', 'בברכה,', 'משימון'
  ].join('\n');
  const td = 'style="border:1px solid #ccc;padding:6px 8px"';
  const html = `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:14px">
<p>שלום,</p><p>${esc(user.full_name)} קלט/ה מסמך מספק שאינו קיים בפריוריטי. <b>נא לפתוח ספק חדש:</b></p>
<table style="border-collapse:collapse">${facts.map(([k, v]) => `<tr><td ${td}><b>${esc(k)}</b></td><td ${td}>${esc(v)}</td></tr>`).join('')}</table>
<p><b>המסמכים לפתיחת הספק:</b><br>${docLines.map(esc).join('<br>')}</p>
<p>${esc(auto)}</p><p>בברכה,<br>משימון</p></div>`;
  return { subject, text, html };
}

const extOf = (mime) => (String(mime).includes('pdf') ? 'pdf' : String(mime).includes('png') ? 'png' : 'jpg');
function attachmentsOf(files) {
  const out = [];
  for (const f of files) {
    try { out.push({ buf: fs.readFileSync(f.path), fileName: `${String(f.label || 'קובץ').replace(/[\\/:*?"<>|]/g, ' ')}.${extOf(f.mime)}`, mime: f.mime || 'image/jpeg' }); } catch { /* נמחק */ }
  }
  return out;
}

/** מייל והתראה במשימון למנהלת הרכש. ‎{ ok, buyer }‎ — ‎buyer‎: שמה, או ‎null‎ (לא הוגדרה) */
async function toBuyer(user, m) {
  const buyer = Parts.contact();
  if (!buyer) return { ok: false, buyer: null };
  if (buyer.userId) D.notify({ targetType: 'user', targetId: buyer.userId, kind: 'ai', title: m.subject, body: m.text.slice(0, 1500) });
  try {
    await Parts._sendMail(user, m, buyer);
    return { ok: true, buyer: buyer.name };
  } catch (err) {
    console.error('[משימון] בקשה לפתיחת ספק — המייל לרכש:', err.message);
    // התראה במשימון יצאה — הרכש יראה; בלעדיה — מנהלי המערכת
    if (!buyer.userId) alertAdmins('המייל לרכש לא יצא', `${m.subject}\n\n${err.message}`);
    return { ok: Boolean(buyer.userId), buyer: buyer.name, error: err.message };
  }
}

// ---------------------------------------------------------------------------
// יצירה
// ---------------------------------------------------------------------------

/**
 * בקשה חדשה. ‎files‎ — המסמך והנספחים (‎[{ path, mime, label }]‎); ‎docs‎ — האישורים שהעובד שלח (‎[{ path, mime, kind }]‎);
 * ‎state‎ — מצב קבלת הסחורה (נשמר להמשך); ‎skip‎ — ספקים שכבר הוצעו ונדחו.
 * ‎{ id, joined, sent, buyer }‎ — ‎joined‎: כבר יש בקשה לאותו ספק, ולרכש לא נשלח שוב.
 */
async function create(user, { company, supplierName = '', vat = '', docLabel = '', total = null, files = [], docs = [], state = {}, skip = [] }, now = D.nowIso()) {
  const v = normVat(vat);
  const kinds = [...new Set(docs.map((d) => d.kind).filter(Boolean))];
  const prior = openFor(company, { vat: v, name: supplierName });
  const id = Number(D.run(`INSERT INTO supplier_requests (company, user_id, supplier_name, vat, doc_label, docs, skip, state, status, mailed, created_at)
    VALUES (?,?,?,?,?,?,?,?, 'pending', ?, ?)`, company, user.id, supplierName, v, docLabel, JSON.stringify(kinds), JSON.stringify(skip),
  JSON.stringify(state), prior ? 0 : 1, now).lastInsertRowid);
  if (prior) return { id, joined: true, sent: false, buyer: Parts.contact()?.name ?? null, since: prior.created_at };
  const req = { company, supplier_name: supplierName, vat: v, doc_label: docLabel, docs: kinds, extra: Math.max(0, files.length - 1) };
  const m = requestMail(user, req, { total });
  m.attachments = attachmentsOf([...files, ...docs.map((d) => ({ ...d, label: docName(d.kind) }))]);
  const r = await toBuyer(user, m);
  if (!r.buyer) alertAdmins('לא הוגדרה מנהלת רכש', `${m.text}\n\n(הבקשה נשמרה במשימון. מנהלת הרכש — בהגדרות פריוריטי.)`);
  return { id, joined: false, sent: r.ok, buyer: r.buyer };
}

/** הבקשה חוזרת לחכות (העובד אמר שהספק שהוצע אינו הנכון). ‎state‎ — מצב הקליטה העדכני */
function repark(id, state, skip = []) {
  const r = get(id);
  if (!r) return false;
  D.run("UPDATE supplier_requests SET status = 'pending', state = ?, skip = ?, found = '[]', notified_at = NULL WHERE id = ?",
    JSON.stringify(state), JSON.stringify([...new Set([...r.skip, ...skip])]), id);
  return true;
}

/** ‎status‎: resumed (הקליטה המשיכה) / asked (העובד נשאל "זה הספק?") / cancelled / expired */
function close(id, status, now = D.nowIso()) {
  D.run('UPDATE supplier_requests SET status = ?, done_at = ? WHERE id = ?', status, now, id);
}
function markNotified(id, now = D.nowIso()) { D.run('UPDATE supplier_requests SET notified_at = ? WHERE id = ?', now, id); }

// ---------------------------------------------------------------------------
// הזיהוי בפריוריטי
// ---------------------------------------------------------------------------

/** מה שנמצא לספק: ‎{ sure: { code, name } }‎ / ‎{ maybe: [{ code, name }] }‎ / ‎null‎ */
function verdict(found, row) {
  const list = (found?.list ?? []).map((x) => ({ code: x.SUPNAME, name: x.SUPDES })).filter((x) => !row.skip.includes(x.code));
  if (!list.length) return null;
  if (found.by === 'vat' && list.length === 1) return { sure: list[0] };
  if (!row.vat && list.length === 1 && !found.weak) return { sure: list[0] };
  return { maybe: list.slice(0, 3) };
}

/**
 * הבקשות שמחכות (שלא נבדקו בשעה האחרונה) ← פריוריטי. שאילתה אחת לכל ספק (בקשות לאותו ספק — יחד).
 * נמצא ← ‎opened‎ (ספק ודאי) או ‎maybe‎ (ספקים חדשים שדומים). מחזיר כמה השתנו.
 */
async function check({ now = Date.now() } = {}) {
  if (!Priority.isEnabled()) return 0;
  const due = D.all("SELECT * FROM supplier_requests WHERE status = 'pending'").map(rowOf)
    .filter((r) => !r.checked_at || now - Date.parse(r.checked_at) >= CHECK_EVERY);
  const groups = new Map();
  for (const r of due) {
    const k = `${r.company}|${r.vat || normName(r.supplier_name)}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  }
  const iso = new Date(now).toISOString();
  let changed = 0;
  for (const rows of groups.values()) {
    const [first] = rows;
    let found;
    try {
      found = await Priority.findSuppliers(first.company, { vat: first.vat, name: first.supplier_name });
    } catch (err) {
      console.error('[משימון] בדיקת ספק חדש בפריוריטי:', err.message);
      if (Priority.isLimitError?.(err)) break;
      continue;
    }
    for (const r of rows) {
      const v = verdict(found, r);
      if (v?.sure) {
        D.run("UPDATE supplier_requests SET status = 'opened', supname = ?, supdes = ?, opened_at = ?, checked_at = ? WHERE id = ?", v.sure.code, v.sure.name, iso, iso, r.id);
        changed += 1;
      } else if (v?.maybe) {
        D.run("UPDATE supplier_requests SET status = 'maybe', found = ?, checked_at = ? WHERE id = ?", JSON.stringify(v.maybe), iso, r.id);
        changed += 1;
      } else {
        D.run('UPDATE supplier_requests SET checked_at = ? WHERE id = ?', iso, r.id);
      }
    }
  }
  return changed;
}

/** הבקשות שנמצא להן ספק (ודאי או אולי) ושעוד לא המשיכו */
const ready = () => D.all("SELECT * FROM supplier_requests WHERE status IN ('opened', 'maybe') ORDER BY id").map(rowOf);

/** מייל ליוזם: הספק נפתח (פעם אחת) */
async function mailOpened(row) {
  const u = D.get("SELECT id, full_name, email FROM users WHERE id = ? AND status = 'active'", row.user_id);
  if (!u?.email) return false;
  const body = [`הרכש פתח בפריוריטי את הספק ${row.supdes} (${row.supname}) ב${companyName(row.company)} (${row.company}).`, '',
    `קבלת הסחורה של ${row.doc_label || 'המסמך'} ממשיכה בבוט בוואטסאפ, מאותה נקודה.`].join('\n');
  try {
    await Parts.mailPerson(u, { name: u.full_name, email: u.email }, `✅ נפתח ספק: ${row.supdes} — אפשר להמשיך בקבלת הסחורה`, body);
    return true;
  } catch (err) {
    console.error('[משימון] מייל "נפתח ספק" לעובד:', err.message);
    return false;
  }
}

/**
 * תזכורת לרכש (פעם אחת, אחרי יומיים) ופקיעה (30 יום). ‎send(userId, text)‎ — הודעה לעובד על בקשה שפגה.
 * מחזיר ‎{ reminded, expired }‎.
 */
async function housekeeping(send = () => {}, { now = Date.now() } = {}) {
  let reminded = 0;
  let expired = 0;
  for (const r of D.all("SELECT * FROM supplier_requests WHERE status = 'pending'").map(rowOf)) {
    const age = now - Date.parse(r.created_at);
    if (age >= EXPIRE_AFTER) {
      close(r.id, 'expired', new Date(now).toISOString());
      for (const f of r.state?.files ?? []) { try { fs.unlinkSync(f.path); } catch { /* כבר נמחק */ } }
      send(r.user_id, `⏱ הספק *${r.supplier_name}* לא נפתח בפריוריטי חודש מאז הבקשה לרכש, ולכן קבלת הסחורה של ${r.doc_label || 'המסמך'} נסגרה. כשהספק ייפתח — שלחו את המסמך שוב.`);
      expired += 1;
    } else if (age >= REMIND_AFTER && !r.reminded_at && r.mailed) {
      const u = D.get('SELECT id, full_name FROM users WHERE id = ?', r.user_id) ?? { id: r.user_id, full_name: '' };
      const m = requestMail(u, r);
      m.subject = `⏳ תזכורת: ${m.subject.replace(/^🆕\s*/, '')}`;
      m.text = `תזכורת — הבקשה נשלחה לפני יומיים, והספק עוד לא נפתח.\n\n${m.text}`;
      m.html = m.html.replace('<p>שלום,</p>', '<p>שלום,</p><p><b>תזכורת</b> — הבקשה נשלחה לפני יומיים, והספק עוד לא נפתח.</p>');
      await toBuyer(u, m);
      D.run('UPDATE supplier_requests SET reminded_at = ? WHERE id = ?', new Date(now).toISOString(), r.id);
      reminded += 1;
    }
  }
  return { reminded, expired };
}

/** הבקשות של עובד שמחכות לרכש (לתזכורת "אין ספק" ולמסך) */
const pendingOf = (userId) => D.all("SELECT * FROM supplier_requests WHERE user_id = ? AND status = 'pending' ORDER BY id", userId).map(rowOf);

module.exports = { DOCS, docName, kindOf, normVat, openFor, requestMail, create, repark, close, markNotified, verdict, check, ready, mailOpened, housekeeping, pendingOf, get,
  CHECK_EVERY, REMIND_AFTER, EXPIRE_AFTER };
