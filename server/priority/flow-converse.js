'use strict';
/**
 * 🗣 בן שיח לזרימות של פריוריטי (דרישת רכש, קבלת סחורה) — "תוכנית — בוט שמבין שפה חופשית בזרימות.md".
 *
 * הזרימה היא השלד: היא יודעת מה חסר, היא בודקת, והיא היחידה שכותבת לפריוריטי. כשהמזהה הקשיח של השלב לא הבין
 * את העובד, הזרימה שולחת לכאן את ההודעה עם כל הידע: השאלה שנשאלה, מה כבר נקבע, השיחה האחרונה וכל הקטלוגים
 * (חברות, פרויקטים, תתי פרקים, מחסנים, ספקים…). ה-AI מחזיר פעולות מרשימה סגורה ותשובה בשפה רגילה; כל מזהה
 * נבדק כאן מול הקטלוג — מזהה שלא קיים נזרק. אין חיבור AI / תקלה / תשובה לא תקינה ← ‎null‎, והזרימה ממשיכה כמו קודם.
 *
 * ‎entityHits‎ — לפני ה-AI: המילים מההודעה מול כל הקטלוגים, כדי שה-AI ידע ש"נהריה" הוא פרויקט ולא פריט.
 */
const fs = require('node:fs');
const Paths = require('../core').Paths;
const D = require('../core').Db;
const Claude = require('../integrations').Claude;
const { normalize } = require('../whatsapp').WaUi;

const SKILL = Paths.skill('flow-converse.md');
const skill = () => fs.readFileSync(SKILL, 'utf8');

/** קטלוג עד הגודל הזה נשלח מלא; גדול ממנו — ההתאמות מההודעה וראשית הרשימה (הנפוצים) */
const FULL = 40;
const HEAD = 15;
const TIMEOUT_MS = 8000;
const LOG_MAX = 8;

const TYPES = ['set', 'confirm', 'candidates', 'items', 'lines', 'back', 'pause', 'cancel', 'done', 'other_topic', 'chat'];
const str = { type: 'string' };
const SCHEMA = {
  type: 'object',
  properties: {
    say: str,
    actions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { type: { type: 'string', enum: TYPES }, field: str, id: str, ids: { type: 'array', items: str }, text: str },
        required: ['type', 'field', 'id', 'ids', 'text'], additionalProperties: false
      }
    }
  },
  required: ['say', 'actions'], additionalProperties: false
};

const norm = (x) => normalize(String(x ?? '')).toLowerCase().replace(/["'״׳]/g, '').replace(/יי/g, 'י').replace(/וו/g, 'ו').trim();
// מילות קישור ומילים כלליות — לא מזהות שום דבר לבד
const STOP = new Set(['של', 'את', 'עם', 'על', 'זה', 'זו', 'זאת', 'לא', 'כן', 'גם', 'רק', 'אבל', 'או', 'אני', 'הוא', 'היא', 'מה', 'למה', 'איזה',
  'פרויקט', 'מחסן', 'ספק', 'חברה', 'אזור', 'מבנה', 'בניין', 'תת', 'פרק', 'בעמ', 'מגרש', 'שלב', 'כללי', 'דרישת', 'רכש', 'קבלת', 'סחורה']);
/** "לנהריה" / "בנהריה" / "מהמלטה" — גם בלי האות שבראש המילה */
const stems = (w) => {
  const out = [w];
  if (w.length >= 4 && /^[לבמהוש]/.test(w)) out.push(w.slice(1));
  if (w.length >= 5 && /^(מה|לה|בה|וה|של)/.test(w)) out.push(w.slice(2));
  return out;
};
const words = (x) => norm(x).split(/[\s,.;:!?()\-–—/]+/).filter((w) => w.length >= 2 && !STOP.has(w));

/**
 * ההתאמות של הטקסט בכל הקטלוגים: ‎[{ field, id, name, score }]‎, החזקות קודם.
 * ‎catalogs‎ — ‎{ project: [{ id, name, extra? }], … }‎. קוד מדויק / השם המלא בטקסט — 3; כל מילות השם — 2; מילה מזהה
 * (3 אותיות ומעלה, לא מספר) שיש רק בפריט אחד בקטלוג — 1.
 */
function entityHits(text, catalogs = {}) {
  const tx = ` ${norm(text)} `;
  const tw = new Set(words(text).flatMap(stems));
  if (!tx.trim()) return [];
  const hits = [];
  for (const [field, list] of Object.entries(catalogs)) {
    if (!Array.isArray(list) || !list.length) continue;
    const count = new Map();
    for (const it of list) for (const w of new Set(words(it.name))) count.set(w, (count.get(w) ?? 0) + 1);
    for (const it of list) {
      // כינוי שנלמד, שכולו בהודעה — כמו השם המלא
      if ((it.aliases ?? []).some((a) => a.length >= 2 && ` ${aliasText(text)} `.includes(` ${a} `))) { hits.push({ field, id: String(it.id), name: it.name, score: 3 }); continue; }
      const name = norm(it.name);
      const id = norm(it.id);
      let score = 0;
      // קוד — רק כשאינו מספר קצר ("10 שקי מלט" אינו תת פרק 10): אותיות (PR12), או מספר של 4 ספרות ומעלה (ספק)
      const idOk = id.length >= 2 && (/\D/.test(id) || id.length >= 4);
      if ((idOk && tw.has(id)) || (name.length >= 3 && tx.includes(` ${name} `))) score = 3;
      else {
        const ws = words(it.name).filter((w) => !/^\d+$/.test(w));
        const nums = words(it.name).filter((w) => /^\d+$/.test(w));
        const hit = ws.filter((w) => tw.has(w));
        if (ws.length && hit.length === ws.length && (!nums.length || nums.some((n) => tw.has(n)))) score = 2;
        else if (hit.some((w) => w.length >= 3 && count.get(w) === 1)) score = 1;
        // "נהריה 12" — מילה מזהה ומספר מהשם
        if (score === 1 && nums.some((n) => tw.has(n))) score = 2;
      }
      if (score) hits.push({ field, id: String(it.id), name: it.name, score });
    }
  }
  return hits.sort((a, b) => b.score - a.score);
}

// ---------------------------------------------------------------------------
// 🏷️ כינויים (15.12.26): "הבניין של משה" ← פרויקט PR7, אחרי שהעובד אישר. בפעם הבאה — בלי AI, ובהתאמות ל-AI
// ---------------------------------------------------------------------------
const ALIAS_KEY = 'flow_aliases';
const ALIAS_MAX = 200;
/** השדות שלומדים להם כינויים (כפתור / חברה — לא) */
const ALIAS_FIELDS = ['project', 'building', 'warehouse', 'supplier', 'area', 'code'];
const aliasText = (t) => norm(t).replace(/[.,!?;:]+/g, ' ').replace(/\s+/g, ' ').trim();

/** הכינויים של חברה: ‎{ field: { text: { id, n, at } } }‎ */
function aliasesOf(company) {
  return (D.getSetting(ALIAS_KEY, {}) ?? {})[company] ?? {};
}

/** כינוי חדש (או עוד פעם לכינוי קיים). טקסט קצר בלבד (2–40 תווים, עד 5 מילים); לא כשהוא כבר השם עצמו */
function learn(company, field, text, id, name = '') {
  const key = aliasText(text);
  if (!company || !ALIAS_FIELDS.includes(field) || !id || key.length < 2 || key.length > 40 || key.split(' ').length > 5) return false;
  if (name && aliasText(name) === key) return false;
  const all = D.getSetting(ALIAS_KEY, {}) ?? {};
  const mine = all[company] ?? {};
  const list = mine[field] ?? {};
  const prev = list[key];
  list[key] = { id: String(id), n: prev?.id === String(id) ? (prev.n ?? 1) + 1 : 1, at: Date.now() };
  const keys = Object.keys(list);
  if (keys.length > ALIAS_MAX) for (const k of keys.sort((a, b) => list[a].at - list[b].at).slice(0, keys.length - ALIAS_MAX)) delete list[k];
  D.setSetting(ALIAS_KEY, { ...all, [company]: { ...mine, [field]: list } });
  return true;
}

/** כינוי שגוי (העובד חזר אחורה / תיקן) — נמחק */
function forget(company, field, text) {
  const all = D.getSetting(ALIAS_KEY, {}) ?? {};
  const key = aliasText(text);
  if (!all[company]?.[field]?.[key]) return false;
  delete all[company][field][key];
  D.setSetting(ALIAS_KEY, all);
  return true;
}

/** ההודעה היא בדיוק כינוי שנלמד, לשדה מותר ולמזהה שעוד קיים בקטלוג ← ‎{ field, id }‎ */
function aliasHit(company, text, catalogs = {}, fields = Object.keys(catalogs)) {
  const key = aliasText(text);
  if (!company || !key) return null;
  const al = aliasesOf(company);
  for (const f of fields) {
    const a = al[f]?.[key];
    if (a && (catalogs[f] ?? []).some((it) => String(it.id) === a.id)) return { field: f, id: a.id };
  }
  return null;
}

/** הקטלוגים עם הכינויים בשם — כדי שגם התאמה חלקית תמצא אותם (‎entityHits‎) */
function withAliases(company, catalogs) {
  const al = company ? aliasesOf(company) : {};
  const out = {};
  for (const [f, list] of Object.entries(catalogs)) {
    const by = new Map();
    for (const [k, v] of Object.entries(al[f] ?? {})) by.set(v.id, [...(by.get(v.id) ?? []), k]);
    out[f] = (list ?? []).map((it) => (by.has(String(it.id)) ? { ...it, aliases: by.get(String(it.id)) } : it));
  }
  return out;
}

/** הקטלוג כפי שנשלח ל-AI: מלא, או ההתאמות + ראשית הרשימה */
function shown(field, list, hits) {
  if (list.length <= FULL) return list;
  const ids = new Set(hits.filter((h) => h.field === field).map((h) => h.id));
  const out = list.filter((it) => ids.has(String(it.id)));
  for (const it of list) { if (out.length >= HEAD + ids.size) break; if (!ids.has(String(it.id))) out.push(it); }
  return out;
}

function withTimeout(p, ms) {
  let timer;
  return Promise.race([p, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`בן השיח לא ענה תוך ${ms / 1000} שניות`)), ms); timer.unref?.(); })])
    .finally(() => clearTimeout(timer));
}

/** פעולה אחת — רק אם היא תקינה מול הקטלוגים והשדות של הזרימה */
function validAction(a, catalogs, fields) {
  if (!a || !TYPES.includes(a.type)) return null;
  const has = (field, id) => (catalogs[field] ?? []).some((it) => String(it.id) === String(id));
  switch (a.type) {
    case 'set':
    case 'confirm':
      if (!fields.includes(a.field) || !has(a.field, a.id)) return null;
      return { type: a.type, field: a.field, id: String(a.id), text: String(a.text ?? '').trim() };
    case 'candidates': {
      if (!fields.includes(a.field)) return null;
      const ids = [...new Set((a.ids ?? []).map(String))].filter((id) => has(a.field, id)).slice(0, 3);
      if (!ids.length) return null;
      return ids.length === 1 ? { type: 'confirm', field: a.field, id: ids[0], text: String(a.text ?? '').trim() } : { type: 'candidates', field: a.field, ids, text: String(a.text ?? '').trim() };
    }
    case 'items':
    case 'lines':
      return String(a.text ?? '').trim() ? { type: a.type, text: String(a.text).trim() } : null;
    default:
      return { type: a.type };
  }
}

/**
 * תור אחד של בן השיח. ‎ctx‎:
 *   ‎flow‎ — 'purchase_demand' / 'goods_receipt' · ‎step‎ — השלב · ‎asked‎ — השאלה שנשאלה · ‎text‎ — מה העובד כתב
 *   ‎state‎ — מה כבר נקבע (אובייקט קצר) · ‎catalogs‎ — ‎{ field: [{ id, name, extra? }] }‎ · ‎fields‎ — השדות שמותר לקבוע
 *   ‎log‎ — השיחה האחרונה ‎[{ who: 'user'|'bot', text }]‎ · ‎notes‎ — כללים של הזרימה (שורות) · ‎userId‎
 * ← ‎{ say, actions, hits }‎, או ‎null‎ (אין AI / תקלה / אין פעולה ואין תשובה).
 */
async function turn(ctx) {
  const text = String(ctx?.text ?? '').trim();
  if (!text || !Claude.isEnabled()) return null;
  const catalogs = ctx.catalogs ?? {};
  const fields = ctx.fields ?? Object.keys(catalogs);
  const known = withAliases(ctx.company, catalogs);
  const hits = entityHits(text, known);
  const input = {
    task: 'converse',
    flow: ctx.flow,
    step: ctx.step,
    asked: String(ctx.asked ?? '').slice(0, 1200),
    state: ctx.state ?? {},
    log: (ctx.log ?? []).slice(-LOG_MAX).map((x) => ({ who: x.who, text: String(x.text ?? '').slice(0, 400) })),
    hits: hits.slice(0, 12).map((h) => ({ field: h.field, id: h.id, name: h.name, strength: h.score })),
    catalogs: Object.fromEntries(Object.entries(known).map(([f, list]) => [f, shown(f, list ?? [], hits).map((it) => ({ id: String(it.id), name: it.name, ...(it.extra ? { extra: it.extra } : {}), ...(it.aliases ? { aliases: it.aliases } : {}) }))])),
    fields,
    notes: ctx.notes ?? [],
    text
  };
  let out;
  try {
    out = await withTimeout(Claude.json({
      feature: 'priority.converse', system: skill(), content: [{ type: 'text', text: JSON.stringify(input) }],
      schema: SCHEMA, effort: 'low', live: true, userId: ctx.userId ?? null
    }), TIMEOUT_MS);
  } catch (err) {
    console.error('[משימון] בן השיח:', err.message);
    return null;
  }
  const actions = (Array.isArray(out?.actions) ? out.actions : []).map((a) => validAction(a, catalogs, fields)).filter(Boolean);
  const say = String(out?.say ?? '').trim().slice(0, 600);
  if (!actions.length && !say) return null;
  return { say, actions, hits };
}

/** יומן השיחה הקצר במצב של הזרימה (‎s.talkLog‎): מה העובד כתב ומה הבוט ענה */
function remember(s, who, text) {
  if (!s || !String(text ?? '').trim()) return;
  s.talkLog = [...(s.talkLog ?? []), { who, text: String(text).slice(0, 400) }].slice(-LOG_MAX);
}

/** שחזור מצב הזרימה לפני השלב (המזהה הקשיח כבר כתב בו "לא מצאתי…") — בן השיח עונה על השאלה המקורית */
function restore(s, json) {
  const before = JSON.parse(json);
  for (const k of Object.keys(s)) if (!(k in before)) delete s[k];
  Object.assign(s, before);
}

/** השיחה ממשיכה בשאלה שנשאלה, אבל לא באותה הודעה: התשובה של בן השיח לפניה */
const withSay = (say, text) => (say ? `${say}\n\n${text}` : text);

module.exports = { turn, entityHits, remember, withSay, restore, learn, forget, aliasHit, aliasesOf, ALIAS_KEY, SCHEMA, TYPES, _norm: norm };
