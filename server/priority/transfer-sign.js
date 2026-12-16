'use strict';
/**
 * ✍️ הוראת העברה לחתימה (07.12.26; "אפיון — רשימת תשלומים ל-15.md").
 *
 * מהחלון "הוראת העברה" בלוח — "שליחה לחתימה": לכל מורשה חתימה של החברה (בהגדרות פריוריטי) נשלח **קישור משלו**, בוואטסאפ או במייל:
 * "הוראת העברה לחתימתך בגין <פרטי העברה> — <המוטב>" (‎askSubject‎). בקישור (‎/sign.html?t=…‎, בלי התחברות — מוגן באסימון) — המסמך, למי מעבירים, איך (בנק / סניף /
 * חשבון), כמה (מאושר, ניכוי, נטו), למה (המסמך, הפרויקט, הפרטים), ומקום לחתימה (קנבס).
 *   • נשלח לכל מורשי החתימה **במקביל** (07.12.26). ‎all‎ — כולם חותמים, כל אחד בקישור שלו ובזמן שלו; ההוראה מאושרת כשהאחרון
 *     חתם, וה-PDF המאוחד (כל החתימות) יוצא. ‎any‎ — הראשון שחותם סוגר.
 *   • מורשה חתימה נוסף מחוץ למשימון (שם, טלפון / מייל בהגדרות) — מקבל קישור כמו כולם.
 *   • בסוף — מי ששלח, ומקבל/ת ההוראה (‎signNotify‎ בהגדרות), מקבלים מייל "<החברה> - הוראת העברה ל<המוטב> מאושרת" עם ה-PDF החתום.
 *   • נפתח מקבלת סחורה, חשבון חלקי או חשבונית ספק — ה-PDF החתום נכנס גם לנספחים של המסמך בפריוריטי (חברה פתוחה לכתיבה בלבד).
 *   • **חותמת החברה** (הגדרות ← מורשי חתימה) — מתווספת בסוף הסבב: "אחד מהם" — על החותם; "כולם" — על חתימות המנכ"ל והיו"ר (‎stampsAt‎).
 *   • "לא לאשר" — הבקשה נסגרת, ומי ששלח מקבל הודעה עם הסיבה.
 * קישור פג אחרי ‎TTL_DAYS‎. בקשה חדשה לאותה שורה — מבטלת את הקודמת שעוד לא הסתיימה.
 */
const crypto = require('node:crypto');
const D = require('../core').Db;
const Ports = require('../core').Ports;
const Priority = require('../integrations').Priority;
const Mailer = require('../integrations').Mailer;
const Whatsapp = require('../integrations').Whatsapp;
const T = require('../core').MailTemplates;
const Settings = require('./priority-settings');
const Letter = require('./transfer-letter');
const Payments = require('./payments');

const ORG = 1;
const TTL_DAYS = 30;
const SIG_MAX = 300 * 1024;
/** סוגי השורות שה-PDF החתום נכנס לנספחים שלהם בפריוריטי */
const ATTACH_KINDS = Object.freeze(['receipt', 'partial', 'invoice']);
const CHANNELS = Object.freeze(['both', 'wa', 'mail']);

class SignError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}

const parse = (t, d) => { try { return JSON.parse(t) ?? d; } catch { return d; } };
const baseUrl = () => String(D.getSetting('public_url', '') ?? '').trim().replace(/\/+$/, '');
const linkOf = (token) => `${baseUrl()}/sign.html?t=${token}`;
const newToken = () => crypto.randomBytes(18).toString('hex');
const nis = (v) => `₪${Letter.money(v)}`;
const userOf = (id) => D.get("SELECT id, full_name, email, phone FROM users WHERE id = ? AND status = 'active'", id);
/** לאן שולחים למורשה החתימה: משתמש משימון — מהמשתמש; מורשה חתימה נוסף — מה שנרשם בהגדרות */
const contactOf = (s) => (s.ext ? { id: null, full_name: s.name, phone: s.phone || '', email: s.email || '' } : userOf(s.userId));

function load(id) {
  const r = D.get('SELECT * FROM transfer_signs WHERE id = ?', id);
  return r ? { ...r, letter: parse(r.letter, {}), info: parse(r.info, {}), signers: parse(r.signers, []), result: parse(r.result, {}) } : null;
}
function store(r) {
  D.run('UPDATE transfer_signs SET signers = ?, status = ?, result = ?, done_at = ? WHERE id = ?',
    JSON.stringify(r.signers), r.status, JSON.stringify(r.result ?? {}), r.done_at ?? null, r.id);
}

// ---------------------------------------------------------------------------
// שליחה: וואטסאפ / מייל
// ---------------------------------------------------------------------------

async function wa(user, text) {
  if (!user?.phone || !Ports.has('waBot')) return false;
  const bot = Ports.get('waBot');
  const phone = Whatsapp.normalizePhone(user.phone);
  if (!phone) return false;
  const chatId = `${phone}@c.us`;
  try {
    const sent = await bot.sendText(chatId, text);
    bot.log?.({ channel: 'direct', chatId, userId: user.id, who: user.full_name, action: 'transfer_sign', status: sent ? 'ok' : 'skipped', result: text.split('\n')[0].slice(0, 300) });
    return Boolean(sent);
  } catch (err) {
    console.error(`[משימון] הוראת העברה — וואטסאפ ל${user.full_name}:`, err.message);
    return false;
  }
}

async function mail(user, m) {
  if (!user?.email || !Mailer.isEnabled()) return false;
  try { await Mailer.send({ to: user.email, toName: user.full_name, ...m }); return true; } catch (err) {
    console.error(`[משימון] הוראת העברה — מייל ל${user.full_name}:`, err.message);
    return false;
  }
}

function card(r, intro, link, linkText) {
  const L = r.letter;
  const sb = L.supplierBank ?? {};
  const lines = [
    ['מוטב', L.supplier?.name], ['סכום להעברה', nis(L.net)], ['מאושר לתשלום', nis(L.approved)],
    ...(L.wtax ? [['ניכוי במקור', `${nis(L.wtax)} (${L.pct}%)`]] : []),
    ['בנק / סניף / חשבון', `${sb.bank ?? ''} / ${sb.branch ?? ''} / ${sb.account ?? ''}`], ['חברה', r.info.companyName],
    ['מסמך', [r.info.typeLabel, r.docno].filter(Boolean).join(' ')], ['פרויקט', r.info.project], ['פרטים', L.details], ['הכין/ה', L.preparedBy]
  ].filter(([, v]) => v);
  const html = T.shell({
    title: intro,
    bodyHtml: `<p style="margin:0 0 14px;font-weight:700;font-size:17px;">${T.escape(intro)}</p>
      <table role="presentation" cellpadding="6" style="border-collapse:collapse;font-size:14px;">${lines.map(([k, v]) => `<tr><td style="color:#475569">${T.escape(k)}</td><td><b>${T.escape(v)}</b></td></tr>`).join('')}</table>
      ${link ? T.button(link, linkText) : ''}`,
    footerHtml: 'משימון — הוראות העברה.'
  });
  const text = [intro, ...lines.map(([k, v]) => `${k}: ${v}`), link ? `${linkText}: ${link}` : ''].filter(Boolean).join('\n');
  return { html, text };
}

/**
 * הנושא לחתימה (16.12.26): "הוראת העברה לחתימתך בגין <פרטי העברה> — <המוטב>"; בלי פרטים — "הוראת העברה לשם <המוטב> — לחתימתך".
 * אותו נושא במייל ובוואטסאפ
 */
function askSubject(r) {
  const det = String(r.letter?.details ?? '').trim();
  return det ? `הוראת העברה לחתימתך בגין ${det} — ${r.supplier}` : `הוראת העברה לשם ${r.supplier} — לחתימתך`;
}

/** הקישור למורשה החתימה ‎i‎ — בערוץ שנבחר. מחזיר באילו ערוצים יצא */
async function ask(r, i) {
  const s = r.signers[i];
  const u = contactOf(s);
  const subject = askSubject(r);
  const link = linkOf(s.token);
  const via = [];
  if (r.channel !== 'mail' && await wa(u, `✍️ *${subject}*\n${nis(r.letter.net)} · ${r.info.companyName}\n\nלצפייה ולחתימה:\n${link}`)) via.push('wa');
  if (r.channel !== 'wa' || !via.length) {
    const m = card(r, subject, link, 'לצפייה ולחתימה');
    if (await mail(u, { subject, html: m.html, text: m.text })) via.push('mail');
  }
  s.state = 'sent';
  s.sentAt = D.nowIso();
  s.via = via;
  if (!via.length) console.error(`[משימון] הוראת העברה ${r.id} — לא נשלח ל${u?.full_name ?? s.userId}: אין וואטסאפ מחובר או מייל`);
  return via;
}

/** שליחה לכל מי שעוד לא קיבל — במקביל, בשני המצבים */
async function dispatch(r) {
  for (const [, i] of r.signers.map((s, j) => [s, j]).filter(([s]) => s.state === 'waiting')) await ask(r, i);
  // חותם שחתם בינתיים (הקישור שלו כבר אצלו) — המצב שלו נשמר: מעדכנים רק את מה שהשליחה שינתה
  const cur = load(r.id);
  if (cur) {
    for (const [i, s] of r.signers.entries()) if (cur.signers[i]?.state === 'waiting') cur.signers[i] = { ...cur.signers[i], state: s.state, sentAt: s.sentAt, via: s.via };
    store(cur);
  } else store(r);
}

// ---------------------------------------------------------------------------
// מהלוח: שליחה, מצב, ביטול
// ---------------------------------------------------------------------------

/** ‎b‎ — מה שבחלון (כמו ‎Letter.build‎) ועוד ‎channel‎: both / wa / mail */
async function start(actor, b = {}) {
  const channel = CHANNELS.includes(b.channel) ? b.channel : 'both';
  const { row, d } = await Letter.prepare(actor, b);
  const co = Settings.companies().find((c) => c.code === row.company);
  if (!co?.signers?.length) throw new SignError('אין מורשי חתימה לחברה — מוסיפים בהגדרות פריוריטי ← מורשי חתימה', 409);
  if (!baseUrl()) throw new SignError('חסרה כתובת האתר (public_url בהגדרות המערכת) — בלעדיה אין קישור לחתימה', 409);
  for (const p of D.all("SELECT id FROM transfer_signs WHERE ref = ? AND status = 'pending'", row.ref)) cancelRow(p.id, actor, 'נשלחה הוראה חדשה');
  const signers = co.signers.map((x) => ({
    ...(x.ext ? { ext: true, name: x.name, phone: x.phone || '', email: x.email || '' } : { userId: x.userId, name: userOf(x.userId)?.full_name ?? '' }),
    title: x.title || '', token: newToken(), state: 'waiting'
  }));
  const info = {
    companyName: Letter.companyOf(row.company).name, typeLabel: Payments.typeLabel(row.type), project: row.it.project?.name ?? '',
    by: { id: actor.id, name: actor.name ?? '' }, notify: co.signNotify ?? null
  };
  const id = Number(D.run(`INSERT INTO transfer_signs (org_id, ref, company, doc_type, docno, supplier, net, letter, info, mode, channel, signers, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ORG, row.ref, row.company, row.type, row.docno ?? '', d.supplier.name ?? '', d.net,
  JSON.stringify(d), JSON.stringify(info), co.signMode === 'any' ? 'any' : 'all', channel, JSON.stringify(signers), actor.id, D.nowIso()).lastInsertRowid);
  for (const [i, s] of signers.entries()) D.run('INSERT INTO transfer_sign_tokens (token, sign_id, idx) VALUES (?, ?, ?)', s.token, id, i);
  const r = load(id);
  await dispatch(r);
  console.log(`[משימון] הוראת העברה ${id} נשלחה לחתימה — ${row.ref} (משתמש ${actor.id})`);
  return statusOf(row.ref);
}

/** הבקשה האחרונה לשורה — לחלון: ‎{ id, status, mode, signers: [{ name, title, state, at, via }], createdAt, by }‎ או ‎null‎ */
function statusOf(ref) {
  const x = D.get('SELECT id FROM transfer_signs WHERE ref = ? ORDER BY id DESC LIMIT 1', String(ref ?? ''));
  const r = x ? load(x.id) : null;
  if (!r) return null;
  return {
    id: r.id, status: r.status, mode: r.mode, createdAt: r.created_at, doneAt: r.done_at, by: r.info.by?.name ?? '', net: r.net,
    signers: r.signers.map((s) => ({ name: s.name, title: s.title, state: s.state, at: s.at ?? s.sentAt ?? null, via: s.via ?? [], reason: s.reason ?? '' })),
    attached: r.result.attached ?? null
  };
}

/**
 * 🚦 המצב של הוראת ההעברה בכל שורה בלוח (10.12.26) — לצבע הכפתור: ‎{ [ref]: 'pending' | 'approved' | 'rejected' | 'cancelled' }‎,
 * לפי הבקשה האחרונה של השורה. שורה בלי בקשה — לא ברשימה.
 */
function statusesOf(refs) {
  const list = [...new Set((refs ?? []).map(String))];
  if (!list.length) return {};
  const out = {};
  for (let i = 0; i < list.length; i += 500) {
    const part = list.slice(i, i + 500);
    const rows = D.all(`SELECT ref, status FROM transfer_signs WHERE id IN (SELECT MAX(id) FROM transfer_signs WHERE ref IN (${part.map(() => '?').join(',')}) GROUP BY ref)`, ...part);
    for (const r of rows) out[r.ref] = r.status;
  }
  return out;
}

function cancelRow(id, actor, why) {
  const r = load(id);
  if (!r || r.status !== 'pending') return false;
  r.status = 'cancelled';
  r.done_at = D.nowIso();
  r.result = { ...r.result, cancelled: { by: actor?.name ?? '', why } };
  store(r);
  D.run('DELETE FROM transfer_sign_tokens WHERE sign_id = ?', id);
  return true;
}

function cancel(actor, id) {
  const r = load(Number(id));
  if (!r) throw new SignError('הבקשה לא נמצאה', 404);
  if (!cancelRow(r.id, actor, 'בוטלה מהלוח')) throw new SignError('הבקשה כבר הסתיימה', 409);
  return statusOf(r.ref);
}

// ---------------------------------------------------------------------------
// הדף לחתימה (בלי התחברות — לפי האסימון)
// ---------------------------------------------------------------------------

function byToken(token) {
  if (!/^[0-9a-f]{36}$/.test(String(token ?? ''))) return null;
  const t = D.get('SELECT sign_id, idx FROM transfer_sign_tokens WHERE token = ?', token);
  const r = t ? load(t.sign_id) : null;
  if (!r) return null;
  if (Date.now() - Date.parse(r.created_at) > TTL_DAYS * 86400000) return null;
  return { r, i: t.idx, s: r.signers[t.idx] };
}

/** מה החותם רואה: המסמך ופרטיו, מי כבר חתם, ומה הוא יכול לעשות (‎can‎: sign / done / closed). נשלח לכולם במקביל — אין "עוד לא תורך" */
function view(token) {
  const x = byToken(token);
  if (!x) return null;
  const { r, s } = x;
  const L = r.letter;
  const can = r.status !== 'pending' ? 'closed' : s.state === 'signed' ? 'done' : ['sent', 'waiting'].includes(s.state) ? 'sign' : 'closed';
  return {
    can, status: r.status, mode: r.mode,
    you: { name: s.name, title: s.title },
    company: r.info.companyName, supplier: L.supplier?.name ?? '', supplierBank: L.supplierBank ?? {},
    approved: L.approved, pct: L.pct, wtax: L.wtax, net: L.net, inWords: Letter.inWords(L.net), bank: L.bank, ourAccount: L.ourAccount,
    doc: { type: r.info.typeLabel, docno: r.docno, project: r.info.project, details: L.details }, preparedBy: L.preparedBy, date: L.date, by: r.info.by?.name ?? '',
    signers: r.signers.map((y) => ({ name: y.name, title: y.title, state: y.state, at: y.at ?? null }))
  };
}

/** מנכ"ל — לא סמנכ"ל ("סמנכ"ל כספים") */
const isCeo = (title) => /(^|[^ס])מנכ["״'׳]?ל/.test(String(title ?? '')) || /מנהל(ת)? כללי/.test(String(title ?? ''));
/** יו"ר / יושב ראש (הדירקטוריון) */
const isChair = (title) => /(^|[^א-ת])יו["״'׳]?ר($|[^א-ת])/.test(String(title ?? '')) || /יושב(ת)?[\s-]+ראש/.test(String(title ?? ''));

/**
 * ✍️ על אילו חתימות החותמת: רק כשהסבב הסתיים. "אחד מהם" — על החותם היחיד; "כולם" — על חתימת המנכ"ל **ועל חתימת היו"ר**
 * (16.12.26; לפי התפקיד בהגדרות); אין מנכ"ל ואין יו"ר בין החותמים — על הראשון שחתם. ‎[]‎ — בלי חותמת
 */
function stampsAt(r) {
  if (r.status !== 'approved') return [];
  const signed = r.signers.map((y, i) => [y, i]).filter(([y]) => y.state === 'signed');
  if (!signed.length) return [];
  if (r.mode === 'any') return [signed[0][1]];
  const heads = signed.filter(([y]) => isCeo(y.title) || isChair(y.title)).map(([, i]) => i);
  return heads.length ? heads : [signed[0][1]];
}
/** הראשונה מ-‎stampsAt‎ (‎-1‎ — בלי) */
const stampAt = (r) => stampsAt(r)[0] ?? -1;

function signedOf(r) {
  const at = stampsAt(r);
  const stamp = at.length ? Settings.stampOf(r.company)?.buf ?? null : null;
  return r.signers.map((y, i) => ({ title: y.title || y.name, name: y.name, at: y.at ?? null, sig: y.state === 'signed' && y.sig ? Buffer.from(y.sig, 'base64') : null,
    stamp: at.includes(i) ? stamp : null }));
}

/** המכתב עם החתימות עד עכשיו */
async function pdfOf(token) {
  const x = byToken(token);
  if (!x) return null;
  return { buf: await Letter.render(x.r.company, x.r.letter, signedOf(x.r)), fileName: `הוראת העברה — ${x.r.supplier}.pdf` };
}

/**
 * ✅ (10.12.26) הכפתור הירוק בשורה — ה-PDF החתום של ההוראה שאושרה (האחרונה של השורה), להורדה ישר. ‎null‎ — אין הוראה מאושרת.
 */
async function signedPdf(ref) {
  const x = D.get("SELECT id FROM transfer_signs WHERE ref = ? ORDER BY id DESC LIMIT 1", String(ref ?? ''));
  const r = x ? load(x.id) : null;
  if (!r || r.status !== 'approved') return null;
  return { buf: await Letter.render(r.company, r.letter, signedOf(r)), fileName: `הוראת העברה חתומה — ${r.supplier} — ${Letter.dmy(r.letter.date)}.pdf` };
}

/** חתימה: ‎image‎ — ‎data:image/png;base64,…‎ מהקנבס */
async function sign(token, b = {}) {
  const x = byToken(token);
  if (!x) throw new SignError('הקישור אינו תקין או שפג תוקפו', 404);
  const { r, s } = x;
  if (r.status !== 'pending') throw new SignError('ההוראה כבר נסגרה', 409);
  if (s.state === 'signed') throw new SignError('כבר חתמת על ההוראה הזו', 409);
  if (s.state !== 'sent' && s.state !== 'waiting') throw new SignError('אי אפשר לחתום על ההוראה הזו עכשיו', 409);
  const buf = Buffer.from(String(b.image ?? '').split(',').pop(), 'base64');
  if (!buf.length || buf[0] !== 0x89 || buf.toString('latin1', 1, 4) !== 'PNG') throw new SignError('החתימה חסרה');
  if (buf.length > SIG_MAX) throw new SignError('החתימה גדולה מדי');
  s.state = 'signed';
  s.at = D.nowIso();
  s.sig = buf.toString('base64');
  const done = r.mode === 'any' || r.signers.every((y) => y.state === 'signed');
  if (r.mode === 'any') for (const y of r.signers) if (y.state !== 'signed') y.state = 'skipped';
  // נשמר מיד (בלי ‎await‎ באמצע): שני חותמים במקביל — כל אחד קורא את המצב העדכני, והאחרון הוא שסוגר
  if (done) {
    r.status = 'approved';
    r.done_at = D.nowIso();
  }
  store(r);
  if (done) {
    // מי שחתם — הקישור שלו נשאר (רואה "אושרה"); מי שלא נדרש — הקישור נסגר
    for (const [i, y] of r.signers.entries()) if (y.state !== 'signed') D.run('DELETE FROM transfer_sign_tokens WHERE sign_id = ? AND idx = ?', r.id, i);
    await complete(r);
  }
  return view(token);
}

/** "לא לאשר" — נסגר, ומי ששלח מקבל הודעה עם הסיבה */
async function reject(token, b = {}) {
  const x = byToken(token);
  if (!x) throw new SignError('הקישור אינו תקין או שפג תוקפו', 404);
  const { r, s } = x;
  if (r.status !== 'pending' || !['sent', 'waiting'].includes(s.state)) throw new SignError('אי אפשר לדחות את ההוראה הזו עכשיו', 409);
  s.state = 'rejected';
  s.at = D.nowIso();
  s.reason = String(b.reason ?? '').trim().slice(0, 300);
  r.status = 'rejected';
  r.done_at = D.nowIso();
  store(r);
  // 🔒 כמו בסוף סבב שאושר: הקישורים של שאר החותמים נסגרים (פרטי הבנק וה-PDF — בלי התחברות); מי שדחה — רואה "לא אושרה"
  D.run('DELETE FROM transfer_sign_tokens WHERE sign_id = ? AND idx != ?', r.id, x.i);
  const by = userOf(r.info.by?.id);
  const subject = `הוראת העברה לשם ${r.supplier} — לא אושרה`;
  const m = card(r, `${s.name} לא אישר/ה את ההוראה${s.reason ? `: ${s.reason}` : ''}`, '', '');
  await mail(by, { subject, html: m.html, text: m.text });
  await wa(by, `❌ *${subject}*\n${s.name}${s.reason ? `: ${s.reason}` : ''}`);
  D.notify({ targetType: 'user', targetId: r.info.by?.id, kind: 'ai', title: subject, body: s.reason || s.name });
  return view(token);
}

/** סבב החתימות הסתיים: PDF חתום ← מייל לקבלת ההוראה ולמי ששלח; ממסמך מתאים — גם לנספחים בפריוריטי */
async function complete(r) {
  const buf = await Letter.render(r.company, r.letter, signedOf(r));
  const fileName = `הוראת העברה חתומה — ${r.supplier} — ${Letter.dmy(r.letter.date)}.pdf`;
  const result = { mailed: [], attached: null };
  if (ATTACH_KINDS.includes(r.doc_type) && r.docno) {
    try {
      const num = await Priority.attachFile(r.company, r.doc_type, r.docno, { buf, mime: 'application/pdf', description: `הוראת העברה חתומה ${Letter.dmy(r.done_at)}` });
      result.attached = { ok: true, num };
    } catch (err) {
      result.attached = { ok: false, error: err.message };
      console.error(`[משימון] הוראת העברה ${r.id} — צירוף לנספחים ב-${r.company} ${r.docno}:`, err.message);
    }
  }
  const subject = `${r.info.companyName} - הוראת העברה ל${r.supplier} מאושרת`;
  const names = r.signers.filter((s) => s.state === 'signed').map((s) => s.name).join(', ');
  const intro = `${subject} — נחתמה על ידי ${names}.${result.attached?.ok ? ` צורפה לנספחים של ${r.docno} בפריוריטי.` : ''}`;
  const m = card(r, intro, '', '');
  for (const id of [...new Set([r.info.by?.id, r.info.notify].filter(Boolean))]) {
    const u = userOf(id);
    if (!u) continue;
    if (await mail(u, { subject, html: m.html, text: m.text, attachments: [{ buf, fileName, mime: 'application/pdf' }] })) result.mailed.push(u.full_name);
    D.notify({ targetType: 'user', targetId: u.id, kind: 'ai', title: subject, body: intro });
  }
  r.result = { ...r.result, ...result };
  store(r);
  return result;
}

module.exports = { stampAt, stampsAt, isCeo, isChair, askSubject, start, statusOf, statusesOf, signedPdf, cancel, view, pdfOf, sign, reject, complete, SignError, TTL_DAYS, ATTACH_KINDS, _byToken: byToken };
