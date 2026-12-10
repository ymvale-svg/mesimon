'use strict';
/**
 * בוט הוואטסאפ — הקלטת פגישה מוואטסאפ, לוגו, ושאלות אחרי פגישה מוקלטת.
 * פוצל מ-‎wa-bot.js‎ (11.11.26). מייבא רק מהשכבות שמתחתיו: wa-base ← wa-groups ← wa-private ← wa-tasks ← wa-proactive ← wa-mail ← wa-menu.
 */
const D = require('../core').Db;
const Auth = require('../core').Auth;
const Speech = require('../integrations').Speech;
const WaActions = require('./wa-actions');
const WaUi = require('./wa-ui');
const GoodsReceipt = require('../priority').GoodsReceipt;
const PurchaseDemand = require('../priority').PurchaseDemand;
const MeetingFollowup = require('../meetings').MeetingFollowup;
const MeetingAudio = require('../meetings').MeetingAudio;
const MeetingSummaryEdit = require('../meetings').MeetingSummaryEdit;
const TimelessStore = require('../meetings').TimelessStore;
const MailActions = require('../mail').MailActions;
const Notice = require('./notice');
const { HISTORY_TURNS, currentMsg, hooks, log, react, recentFiles, sendButtons, sendText, splitMessage, taskLink } = require('./wa-base');
const { CANCEL, chatOf, saveChat } = require('./wa-private');
const { rememberBot } = require('./wa-tasks');
const { busyFor } = require('./wa-proactive');


// ---------------------------------------------------------------------------
// 🎙 הקלטת פגישה מוואטסאפ ← משימון (‎meeting-audio.js‎)
// ---------------------------------------------------------------------------

const meetingAudioAllowed = (actor) => actor?.type === 'user' && Boolean(hooks.files) && Speech.isEnabled() && WaActions.allowed(actor, 'meeting_audio') && WaActions.allowed(actor, 'create_task');


/** ההקלטה התקבלה: שומרים, ושואלים לאיזו פגישה לשייך */
async function receiveMeetingAudio(user, msg, base, load) {
  try {
    const file = await load();
    const r = await MeetingAudio.receive(user.id, file);
    const st = chatOf(user.id);
    saveChat(user.id, { ...st, draft: r.draft, awaiting: true, history: [...st.history, { role: 'user', text: '[🎙 הקלטת פגישה]' }, { role: 'bot', text: r.text.slice(0, 500) }].slice(-HISTORY_TURNS) });
    await sendButtons(msg.chatId, r.text, r.buttons);
    log({ ...base, text: `[🎙 הקלטת פגישה · ${(file.buf.length / 1048576).toFixed(1)}MB]`, action: 'meeting_audio', status: 'ok', result: `לאיזו פגישה? ${r.draft.options.map((o) => o.title).join(' · ') || 'אין פגישות ביומן'}`.slice(0, 300) });
  } catch (err) {
    console.error('[משימון] קליטת הקלטת פגישה נכשלה:', err.message);
    log({ ...base, text: '[🎙 הקלטת פגישה]', action: 'meeting_audio', status: 'error', result: err.message });
    await sendText(msg.chatId, 'לא הצלחתי לקבל את ההקלטה. נסו לשלוח שוב 🙏');
  }
}


const meetingAudioDeps = (actor) => ({
  actor, createTask: hooks.createTask, saveAttachment: hooks.files.saveAttachment, actorRef: hooks.files.actorRef,
  getTask: hooks.files.getTask, addComment: (a, id, text) => hooks.tasks.comment(a, id, text), taskLink
});


/** ברקע: תמלול, סיכום ומשימת הפגישה — ובסוף הודעה לעובד */
function processMeetingAudio(actor, audioId) {
  const ref = currentMsg.get(actor.id);
  setImmediate(() => deliverMeetingAudio(actor, audioId, ref, () => MeetingAudio.processAudio(audioId, meetingAudioDeps(actor))));
}

/**
 * 🎥 הקלטות ארוכות שהועלו ל-Timeless: מה שמוכן (תמליל וסיכום) — ממשיך לסיכום, למשימה ולהודעה לעובד.
 * מהסבב של הבוט; לכל היותר פעם בדקה.
 */
let lastTimelessAudio = 0;
async function timelessAudioTick(now = Date.now()) {
  if (now - lastTimelessAudio < 60000) return 0;
  lastTimelessAudio = now;
  let n = 0;
  for (const r of await MeetingAudio.timelessReady(now)) {
    const actor = Auth.loadActor('user', r.user_id);
    if (!actor) continue;
    await deliverMeetingAudio(actor, r.id, null, () => MeetingAudio.finishFromTimeless(r.id, meetingAudioDeps(actor)));
    n++;
  }
  return n;
}

/*
 * "תבדוק" / "מה עם הסיכום?" — כשיש לעובד הקלטה שמחכה ל-Timeless: בודקים עכשיו. באג 18.11.26: הבוט ענה (מה-AI)
 * "אין לי דרך לבדוק את הסטטוס", והסיכום כבר היה מוכן ב-Timeless.
 */
const STATUS_ASK = /^(?:נו|תבדוק|תבדקי|בדוק|בדקי|תבדוק שוב|אפשר לבדוק|מה (?:עם|קורה עם|עם ה?|המצב (?:של|עם)) ?ה?(?:סיכום|הקלטה|תמליל)|ה?(?:סיכום|תמליל) (?:מוכן|הגיע)|יש (?:כבר )?(?:סיכום|תמליל)|(?:עדיין|עוד) לא (?:הגיע|קיבלתי)|למה (?:עוד )?לא (?:הגיע|קיבלתי)(?: את)? ?ה?(?:סיכום)?)(?: לי)?$/;

/*
 * "תנסה שוב" — באג 18.11.26: עיבוד ההקלטה נכשל, העובד כתב "תנסה שוב" שלוש פעמים, והבוט (מה-AI) ענה "אין לי אפשרות
 * להפעיל מחדש מכאן" — והעובד שלח את ההקלטה מחדש פעמיים. הקובץ של הקלטה שנכשלה שמור יומיים (‎prune‎): מריצים אותה שוב.
 * הקלטה שמחכה ל-Timeless — כמו "תבדוק".
 */
const RETRY_ASK = /^(?:ת?נס(?:ה|י|ו)|לנסות)(?: (?:את זה|אותה|אותו))? (?:שוב|מחדש)(?: לי)?$|^(?:תעבד|תריץ|תסכם)(?: (?:אותה|את ההקלטה))? (?:שוב|מחדש)$/;
const RETRY_WITHIN_MS = 24 * 60 * 60 * 1000;

/** ‎null‎ — לא בקשה כזו, או שאין הקלטה שמחכה. אחרת — הטקסט לעובד (ומה שמוכן נשלח מיד אחריו) */
async function timelessAudioCheck(actor, t) {
  const n = WaUi.normalize(t).replace(/[?!.…]+$/g, '').trim();
  const retry = RETRY_ASK.test(n);
  if (retry && !MeetingAudio.pendingTimeless(actor.id).length) {
    const since = new Date(Date.now() - RETRY_WITHIN_MS).toISOString();
    const row = D.get("SELECT id, meeting FROM meeting_audio WHERE user_id = ? AND status = 'error' AND created_at > ? ORDER BY id DESC LIMIT 1", actor.id, since);
    if (!row) return null;
    const title = (() => { try { return JSON.parse(row.meeting)?.title ?? ''; } catch { return ''; } })();
    processMeetingAudio(actor, row.id);
    return `🔁 מנסה שוב לתמלל ולסכם את ההקלטה${title ? ` של *${title}*` : ''} ⏳ — לא צריך לשלוח אותה מחדש. אשלח לך את הסיכום כשהוא מוכן.`;
  }
  if (!(STATUS_ASK.test(n) || retry) || !MeetingAudio.pendingTimeless(actor.id).length) return null;
  const r = await MeetingAudio.checkTimelessNow(actor.id);
  for (const id of r.ready) {
    setImmediate(() => deliverMeetingAudio(actor, id, null, () => MeetingAudio.finishFromTimeless(id, meetingAudioDeps(actor))));
  }
  const lines = r.ready.length ? ['✅ בדקתי ב-Timeless — הסיכום מוכן. שולח לך אותו עכשיו.'] : [];
  for (const w of r.waiting) {
    const where = w.status && w.status !== 'completed' ? 'עדיין בעיבוד' : w.transcript ? 'התמליל מוכן, הסיכום עוד לא' : !w.status ? 'עוד לא מופיעה שם' : 'עדיין בעיבוד';
    lines.push(`⏳ *${w.title}* — בדקתי עכשיו ב-Timeless: ${where}. אבדוק שוב בעצמי כל רבע שעה, ואשלח ברגע שמוכן.`);
  }
  return lines.join('\n');
}

/** מריץ את העיבוד ושולח לעובד את התוצאה (או הודעת שגיאה) */
async function deliverMeetingAudio(actor, audioId, ref, run) {
  const u = D.get('SELECT id, full_name, phone FROM users WHERE id = ?', actor.id);
  const chatId = `${u.phone}@c.us`;
  try {
    const r = await run();
    if (!r) return;
    const st = chatOf(actor.id);
    const busy = st.awaiting && st.draft;
    // באמצע שאלה אחרת — בלי השאלה בסוף (היא תופסת תשובות); אפשר לחזור אליה: "משימות מהפגישה" / "לשלוח למשתתפים"
    const text = r.draft && busy ? `${r.text.replace(/\n(?:📤 \*לשלוח את כל הסיכום|✏️ \*לשנות אחראי)[\s\S]*$/, '')}\n\nלשלוח את הסיכום — כתבו *לשלוח למשתתפים*; לשנות אחראי — *משימות מהפגישה*.` : r.text;
    const parts = splitMessage(text);
    for (let i = 0; i < parts.length; i++) {
      if (i === parts.length - 1 && r.draft && !busy) await sendButtons(chatId, parts[i], r.buttons);
      else await sendText(chatId, parts[i]);
    }
    rememberBot(actor.id, text);
    if (r.draft && !busy) saveChat(actor.id, { ...chatOf(actor.id), draft: r.draft, awaiting: true });
    log({ channel: 'summary', chatId, userId: actor.id, who: u.full_name, action: 'meeting_audio', status: 'ok', result: text.split('\n')[0].slice(0, 300) });
    void react(ref, r.pending ? '⏳' : '✅');
  } catch (err) {
    void react(ref, '⚠️');
    console.error('[משימון] עיבוד הקלטת פגישה נכשל:', err.message);
    D.run("UPDATE meeting_audio SET status = 'error', error = ? WHERE id = ?", String(err.message).slice(0, 500), audioId);
    log({ channel: 'summary', chatId, userId: actor.id, who: u.full_name, action: 'meeting_audio', status: 'error', result: err.message.slice(0, 300) });
    // לעובד — רק מה שהוא יכול לעשות; הפרטים — ליומן ולמנהלי המערכת
    for (const a of D.all("SELECT id FROM users WHERE status = 'active' AND role IN ('superadmin','admin')")) {
      D.notify({ targetType: 'user', targetId: a.id, kind: 'ai', title: '🎙 הקלטת פגישה מוואטסאפ נכשלה', body: `${u.full_name}: ${err.message}`.slice(0, 500) });
    }
    await sendText(chatId, 'לא הצלחתי לתמלל ולסכם את ההקלטה 😕 מנהלי המערכת קיבלו הודעה. אפשר לנסות לשלוח אותה שוב מאוחר יותר.').catch(() => {});
  }
}


// 🎨 לוגו: הודעות "לוגו" ותמונה יכולות להגיע בכל סדר (וגם בסדר הפוך מזה שנשלחו — וואטסאפ לא מבטיח)
const logoArmed = new Map(); // ‎userId‎ → { name, at }

const LOGO_ARM_MS = 10 * 60 * 1000;

const isImageFile = (f) => Boolean(f) && (/^image\//i.test(f.mime ?? '') || /\.(png|jpe?g)$/i.test(f.name ?? ''));


/**
 * ‎{ name, load, fromGoods }‎ — לשמור לוגו; ‎{ arm: true }‎ — "לוגו" בלי קובץ: מחכים לקובץ; ‎null‎ — לא לוגו.
 */
function logoIntent(userId, msg, text) {
  const cap = Notice.logoCaption(text);
  const download = (f) => () => (f.buf ? Promise.resolve({ buf: f.buf, mime: f.mime }) : Speech.download(f.url, f.mime));
  if (msg.file && isImageFile(msg.file)) {
    if (cap) return { name: cap.name, load: download(msg.file) };
    const armed = logoArmed.get(userId);
    if (armed && Date.now() - armed.at < LOGO_ARM_MS && !String(text ?? '').trim()) {
      logoArmed.delete(userId);
      return { name: armed.name, load: download(msg.file) };
    }
    return null;
  }
  if (!cap || msg.file) return null;
  // הקובץ שנשלח רגע לפני: מחכה לשאלה "לקלוט כקבלת סחורה?", או שנשמר כקובץ אחרון
  const gr = GoodsReceipt._load(userId);
  const grFile = gr?.step === 'offer' && Date.now() - (gr.startedAt ?? 0) < LOGO_ARM_MS ? gr.files?.[0] : null;
  if (grFile && /png|jpe?g/i.test(grFile.mime ?? '')) {
    return { name: cap.name, fromGoods: true, load: async () => ({ buf: require('node:fs').readFileSync(grFile.path), mime: grFile.mime }) };
  }
  const recent = recentFiles.get(userId);
  if (recent && Date.now() - recent.at < LOGO_ARM_MS && isImageFile(recent.file)) {
    recentFiles.delete(userId);
    return { name: cap.name, load: download(recent.file) };
  }
  logoArmed.set(userId, { name: cap.name, at: Date.now() });
  return { arm: true };
}


const TRANSLATE = /^(?:תתרגם|תרגם|תתרגמי|תרגמי|תרגום)\s+(?:את\s+(?:זה|ה(?:הודעה|טקסט))\s+)?(?:ל|לשפה\s+ה?)(אנגלית|ערבית|רוסית|צרפתית|ספרדית|גרמנית|אמהרית|תאילנדית|רומנית|סינית|טורקית|עברית)\s*[:\-–]?\s*([\s\S]*)$/;


/**
 * מה שזרימה של פריוריטי (קבלת סחורה, דרישת רכש) ענתה — ליומן, כמו בשאר הבוט: הטקסט, הקבצים והכפתורים.
 * בלי זה הסקירה הלילית לא רואה מה העובד קיבל, בדיוק בזרימות העמוסות. ‎pass‎ — לא נענה כאן (עבר לבוט הרגיל)
 */
function flowReply(r, pre = '') {
  if (!r || r.pass) return '';
  const texts = (r.replies ?? []).map((x, i) => (i === 0 && pre ? `${pre}\n\n${x}` : x)).filter((x) => String(x ?? '').trim());
  return [
    ...(r.files ?? []).map((f) => `[📄 ${f.fileName}]`),
    ...texts,
    r.buttons?.length ? `[${r.buttons.join(' · ')}]` : null
  ].filter(Boolean).join('\n\n');
}


// ---------------------------------------------------------------------------
// 🎥 אחרי פגישה מוקלטת — הבוט שואל את המשתתפים מה לשלוח (‎meeting-followup.js‎)
// ---------------------------------------------------------------------------

let followupsAt = 0;

async function meetingFollowups() {
  if (!WaActions.byKey('meeting_followup')?.enabled || Date.now() - followupsAt < 2 * 60 * 1000) return;
  followupsAt = Date.now();
  await MeetingFollowup.sweep({
    eligible: (userId) => {
      if (D.userPrefs(userId)?.botPrefs?.meetingFollowup === false) return false;
      const actor = Auth.loadActor('user', userId);
      return Boolean(actor && WaActions.allowed(actor, 'meeting_followup'));
    },
    // באמצע שיחה מול הבוט — לא קוטעים; הפנייה מחכה לסבב הבא
    busy: (userId) => busyFor(userId) || GoodsReceipt.active(userId) || PurchaseDemand.active(userId),
    // ‎draft‎ — 📝 "לשלוח את הסיכום גם למשתתפים מבחוץ?" למי שקבע: נשמר כשאלה שמחכה ל"כן" / "לא"
    send: async (userId, text, buttons, m, { draft = null } = {}) => {
      const u = D.get("SELECT id, full_name, phone FROM users WHERE id = ?", userId);
      const chatId = `${u.phone}@c.us`;
      try {
        await sendButtons(chatId, text, buttons, draft ? { owner: 'chat', draft, awaiting: true } : null);
        if (draft) saveChat(userId, { ...chatOf(userId), draft: { ...draft, askedAt: D.nowIso() }, awaiting: true });
        rememberBot(userId, text);
        MailActions.noteProactive(userId);
        log({ channel: 'summary', chatId, userId, who: u.full_name, action: 'meeting_followup', status: 'ok', result: `🎥 ${m.title} (${m.source})`.slice(0, 300), taskId: m.data?.taskId ?? null });
      } catch (err) {
        log({ channel: 'summary', chatId, userId, who: u.full_name, action: 'meeting_followup', status: 'error', result: err.message });
      }
    }
  }).catch((err) => console.error('[משימון] פנייה אחרי פגישה נכשלה:', err.message));
  MeetingFollowup.prune();
  MeetingAudio.prune();
}


// "תפתח את המשימות", "לפתוח אותן", "תפתח רק 1 ו-3" — ‎[1]‎ המשימות, ‎[2]‎ המספרים
const OPEN_WORDS = /^(?:תפתח|פתח|לפתוח|תפתחי)(?:\s+לי)?(?:\s+(אותן|את\s+(?:כל\s+)?ה?משימות|(?:כל\s+)?ה?משימות)(?:\s+מה?פגישה)?)?(?:\s+(?:רק\s+)?(\d[\d\s,ו\-]*))?$/;

/**
 * תשובה לשאלות של הקלטת הפגישה — "לאיזו פגישה?" ו"לפתוח את המשימות?". ‎null‎ — לא שלנו.
 * ‎converse‎ — מהניתוב (‎wa-bot.js‎): הודעה קולית רגילה מתומללת ומטופלת כמו כל הודעה.
 */
async function meetingAudioTurn(user, actor, t, state, { dry, out, converse }) {
  const d = state.draft;
  if (!d || !state.awaiting) return null;
  const n = WaUi.normalize(t);
  if (d.kind === 'meeting_audio_relink') {
    if (CANCEL.test(t) || WaUi.CANCEL.test(n) || WaUi.NO.test(n)) {
      return out('בסדר, השיוך לא השתנה 👍', { draft: null }, { action: 'meeting_audio', status: 'ok', result: 'שיוך מחדש — בוטל' });
    }
    // "פגישה: X" — מה שהעובד כתב קודם (הכפתור מקוצר ל-20 תווים)
    if (d.free && WaUi.sameLabel(n, d.free.label)) return relinkTo(actor, d.audioId, MeetingAudio.freeMeeting(d.free.text), { dry, out });
    const pick = MeetingAudio.resolvePick(d, t);
    if (pick?.ask) return out(pick.ask, { draft: d, awaiting: true }, { action: 'meeting_audio', status: 'ok', result: 'שיוך מחדש — פגישה אחרת' });
    if (!pick?.meeting) {
      return out('לא הבנתי לאיזו פגישה 🤔 בחרו בכפתור, או כתבו נושא ומשתתפים.', { draft: d, awaiting: true },
        { action: 'meeting_audio', status: 'unclear', result: `שיוך מחדש — לא זוהתה פגישה: ${t}`.slice(0, 300), buttons: [...d.options.map((o) => o.label), MeetingAudio.BTN.other] });
    }
    return relinkTo(actor, d.audioId, pick.meeting, { dry, out });
  }
  if (d.kind === 'meeting_audio_pick') {
    if (CANCEL.test(t) || WaUi.CANCEL.test(n)) {
      return out('בסדר, ההקלטה לא שויכה 👍', { draft: null }, { action: 'meeting_audio', status: 'ok', result: 'בוטל' });
    }
    const pick = MeetingAudio.resolvePick(d, t);
    if (!pick) {
      return out('לא הבנתי לאיזו פגישה 🤔 בחרו בכפתור, או כתבו נושא ומשתתפים.', { draft: d, awaiting: true },
        { action: 'meeting_audio', status: 'unclear', result: `לא זוהתה פגישה: ${t}`.slice(0, 300), buttons: [...d.options.map((o) => o.label), MeetingAudio.BTN.other] });
    }
    if (pick.ask) return out(pick.ask, { draft: d, awaiting: true }, { action: 'meeting_audio', status: 'ok', result: 'פגישה אחרת' });
    if (pick.voice) {
      // בכל זאת הודעה קולית רגילה — מתמללים ומטפלים בה כמו בכל הודעה
      const row = D.get('SELECT * FROM meeting_audio WHERE id = ? AND user_id = ?', d.audioId, actor.id);
      const file = row ? require('node:path').join(D.UPLOADS_DIR, 'meeting-audio', row.stored_name) : null;
      let said = '';
      try { said = file ? await Speech.transcribe(require('node:fs').readFileSync(file), row.mime) : ''; } catch { /* ריק */ }
      if (row) { D.run("UPDATE meeting_audio SET status = 'expired' WHERE id = ?", row.id); try { require('node:fs').unlinkSync(file); } catch { /* */ } }
      if (!said) return out('לא שמעתי דיבור בהודעה. נסו שוב, או כתבו לי.', { draft: null }, { action: 'voice', status: 'unclear', result: 'לא נשמע דיבור' });
      const r = await converse(user, actor, said, { ...state, draft: null, awaiting: false }, { dry });
      return { ...r, reply: `🎙 _${said.slice(0, 300)}_\n\n${r.reply}` };
    }
    const m = pick.meeting;
    if (dry) return out(`(בדיקה) הייתי משייך את ההקלטה ל"${m.title}" ומתמלל.`, { draft: null }, { action: 'meeting_audio', status: 'ok', result: 'בדיקה' });
    D.run("UPDATE meeting_audio SET meeting = ?, status = 'transcribing' WHERE id = ? AND user_id = ?", JSON.stringify(m), d.audioId, actor.id);
    processMeetingAudio(actor, d.audioId);
    const who = m.people.length ? `\n👥 ${m.people.map((p) => p.name || p.email).slice(0, 8).join(', ')}` : '\n_לא זיהיתי משתתפים מהארגון — המשימות ייפתחו אצלך, עם השם שנאמר._';
    // ⏳ על ההודעה עד שהסיכום מוכן — בלי הודעת "מתמלל ומסכם"
    return out(`📎 שייכתי ל*${m.title}*.${who}`, { draft: null },
      { action: 'meeting_audio', status: 'ok', result: `שויכה ל"${m.title}" (${m.source})`.slice(0, 300), react: '⏳' });
  }
  if (d.kind === 'meeting_summary_edit') {
    if (WaUi.YES.test(n)) return applySummaryEdit(actor, d, { dry, out });
    if (WaUi.NO.test(n) || CANCEL.test(t) || WaUi.CANCEL.test(n)) {
      return out('בסדר, הסיכום לא השתנה 👍', { draft: null }, { action: 'meeting_audio', status: 'ok', result: `תיקון סיכום — בוטל: ${d.title}`.slice(0, 300) });
    }
    return null;
  }
  if (d.kind === 'meeting_audio_tasks') {
    const log = (result, extra = {}) => ({ action: 'meeting_audio', status: 'ok', result: String(result).slice(0, 300), ...extra });
    // 📤 כל הסיכום במייל למשתתפים (מהמייל של העובד, אחרי אישור)
    const share = WaUi.sameLabel(n, MeetingAudio.BTN.share)
      || /^(?:לשלוח|תשלח|שלח)(?:\s+את)?(?:\s+ה?סיכום)?(?:\s+(?:ל|אל\s+)(?:כל\s+)?ה?משתתפים)?$/.test(n);
    if (share) {
      const r = await MeetingFollowup.shareFor(actor, { source: 'wa', ref: d.audioId });
      if (!r) return out('לא מצאתי את הסיכום של הפגישה הזו.', { draft: null }, log(`אין סיכום לשליחה: ${d.title}`));
      return out(r.text, r.draft ? { draft: r.draft, awaiting: true } : { draft: d, awaiting: true }, log(r.result, { buttons: r.buttons }));
    }
    if (WaUi.sameLabel(n, MeetingAudio.BTN.reassign)) {
      return out('למי להעביר? כתבו את מספרי המשימות ואת השם, למשל: *"2, 5 לגולן"*, *"1 לי"*, *"השאר לישראל"*.', { draft: d, awaiting: true }, log('לשנות אחראי — שאלה'));
    }
    // ✏️ "2, 5 לגולן" — האחראי משתנה בסיכום, וההצעה במשימון עוברת אליו
    const re = MeetingAudio.parseReassign(t);
    if (re) {
      const r = MeetingAudio.reassign(actor, d, re);
      const row = D.get('SELECT meeting, digest FROM meeting_audio WHERE id = ?', d.audioId);
      const buttons = row ? MeetingAudio.nextButtons(JSON.parse(row.meeting || '{}'), JSON.parse(row.digest || '{"items":[]}'), actor) : [];
      return out(r.text, { draft: d, awaiting: true }, log(`שינוי אחראי (${r.changed}): ${t}`, { buttons }));
    }
    // "תפתח את המשימות" / "לפתוח רק 1 ו-3" — רק כשהעובד מבקש במילים; הבוט לא מציע (16.11.26)
    const open = OPEN_WORDS.exec(n);
    if (open && (open[1] || open[2])) {
      const reply = MeetingAudio.openTasks(actor, d, {
        createTask: hooks.createTask, assignBlockReason: hooks.assignBlockReason, taskLink, dry,
        only: open[2] ? [...new Set((open[2].match(/\d+/g) ?? []).map(Number))] : null
      });
      return out(reply, { draft: null }, log(`משימות מהפגישה "${d.title}": ${reply.split('\n')[0]}`));
    }
    if (WaUi.NO.test(n) || CANCEL.test(t)) {
      return out('בסדר 👍 ההצעות מהפגישה מחכות לך במשימון.', { draft: null }, log(`לא: שליחת סיכום / שינוי אחראי מ"${d.title}"`));
    }
  }
  return null;
}

/*
 * 🔗 "לשייך את ההקלטה לפגישה אחרת", "ההקלטה האחרונה שייכת להזמנות מסגרת" (29.11.26) — ההקלטה האחרונה ששלח העובד
 * (או זו שהבוט שאל עליה) עוברת לפגישה אחרת. עם שם פגישה שמתאים ליומן — מיד; אחרת — שאלה עם כפתורים.
 * באג 29.11.26: הבוט ענה "אני לא יכול לשנות מכאן את השיוך".
 */
const RELINK_VERB = /(?:^|[\s,])(?:(?:ל|ת)?שיי?ך|שיי?כ(?:ת|ו|י)|ת?שייכי|שיוך)(?=[\s,?!.]|$)/;
const RELINK_NONE = /^(?:ה?פגישה\s+)?(?:אחרת|נכונה|ה?נכונה)?$/;

/** ‎{ target }‎ — בקשה לשייך מחדש (‎target‎: שם הפגישה, אם נאמר). ‎null‎ — לא בקשה כזו */
// "זה שייך לדיון בנושא …" (סקירה 1.12.26) — רק מיד אחרי שיוך חופשי של הקלטה (נבדק ב-‎meetingAudioRelink‎)
const LOOSE_RELINK = /^(?:זה|זו|זאת)\s+(?:שייך|שייכת|שיך|שיכת)\s+ל(?=ה?(?:דיון|ישיב|פגיש))/;

/*
 * תשובה בציטוט (Reply) מגיעה כ"הטקסט\n(בתגובה ל: "…")" (‎wa-bot.js‎, עד 200 תווים — ייתכן בלי סוגר).
 * הציטוט אינו מה שהעובד כתב: לא "סיכום שהודבק" ולא שם של פגישה (באג 6.12.26 — ציטוט של הודעת הסיכום נקלט כסיכום מודבק)
 */
const QUOTE_TAIL = /\n?\(בתגובה ל:[\s\S]*$/;
const ownText = (text) => String(text ?? '').replace(QUOTE_TAIL, '').trim();

function parseRelink(text) {
  const n = WaUi.normalize(ownText(text)).replace(/[?!.]+$/, '').trim();
  const loose = LOOSE_RELINK.exec(n);
  if (loose) return { target: n.slice(loose[0].length).split('\n')[0].replace(/^ה(?=דיון|ישיב|פגיש)/, '').trim(), loose: true };
  const m = RELINK_VERB.exec(n);
  // "ההקלטה שייכת ל…" / "לשייך לפגישה אחרת" — לא "לאיזו פגישה שייכת המשימה?"
  if (!m || !(/הקלט/.test(n) || (/פגישה/.test(n) && !/משימ/.test(n) && /^(?:ל|ת)?שיי?ך|^שיוך/.test(m[0].trim())))) return null;
  const target = n.slice(m.index + m[0].length).trim()
    // "את ההקלטה" / "את הסיכום" / "את זה" — מה משייכים, לא לאן
    .replace(/^(?:את\s+)?(?:ה?הקלטה|ה?סיכום|זה|זאת)(?:\s+ה?אחרונה)?\s*/, '')
    .replace(/^ל(?:פגישת\s+|פגישה\s+)?/, '')
    .replace(/^(?:של|עם)\s+/, '')
    .trim();
  return { target: RELINK_NONE.test(target) ? '' : target };
}

async function relinkTo(actor, audioId, meeting, { dry, out }) {
  if (dry) return out(`(בדיקה) הייתי משייך את ההקלטה ל"${meeting.title}".`, { draft: null }, { action: 'meeting_audio', status: 'ok', result: 'שיוך מחדש — בדיקה' });
  const r = MeetingAudio.relink(actor, audioId, meeting);
  if (!r) return out('לא מצאתי את ההקלטה הזו 🤔', { draft: null }, { action: 'meeting_audio', status: 'unclear', result: `שיוך מחדש — אין הקלטה ${audioId}` });
  const who = meeting.people?.length ? `\n👥 ${meeting.people.map((p) => p.name || p.email).slice(0, 8).join(', ')}` : '';
  const link = r.taskId ? taskLink(r.taskId) : null;
  return out(`🔗 ההקלטה שויכה ל*${r.title}*${r.before ? ` (במקום "${r.before}")` : ''}.${who}${link ? `\n${link}` : ''}`, { draft: null },
    { action: 'meeting_audio', status: 'ok', result: `שויכה מחדש: "${r.before}" ← "${r.title}"`.slice(0, 300), taskId: r.taskId ?? null });
}

async function meetingAudioRelink(actor, t, state, { dry, out }) {
  if (actor?.type !== 'user') return null;
  const req = parseRelink(t);
  if (!req) return null;
  const fromDraft = ['meeting_audio_tasks', 'meeting_audio_relink'].includes(state.draft?.kind) ? state.draft.audioId : null;
  if (req.loose) {
    // רק על הקלטה ששויכה בטקסט חופשי, בשעה הראשונה — אחרת "זה שייך ל…" הוא לא על ההקלטה
    const row = fromDraft ? D.get('SELECT * FROM meeting_audio WHERE id = ? AND user_id = ?', fromDraft, actor.id) : MeetingAudio.latestFor(actor.id);
    let cur = {};
    try { cur = JSON.parse(row?.meeting || '{}') ?? {}; } catch { /* ריק */ }
    if (!row || cur.source !== 'free' || Date.now() - Date.parse(row.created_at) > LOOSE_RELINK_MS || !req.target) return null;
    const [, ...rest] = WaUi.normalize(t).split('\n');
    const meeting = MeetingAudio.freeMeeting(rest.length ? `${req.target} עם ${rest.join(' ')}` : req.target);
    return relinkTo(actor, row.id, meeting, { dry, out });
  }
  const row = fromDraft ? { id: fromDraft } : MeetingAudio.latestFor(actor.id);
  const data = row ? await MeetingAudio.relinkOptions(actor, row.id) : null;
  if (!data) return out('לא מצאתי הקלטת פגישה ששלחת לי בשבוע האחרון 🤔', { draft: null }, { action: 'meeting_audio', status: 'unclear', result: 'שיוך מחדש — אין הקלטה' });
  const shown = data.options.slice(0, 2);
  const labels = WaUi.labels(shown.map(MeetingAudio.optionLabel));
  const draft = { kind: 'meeting_audio_relink', audioId: data.audioId, options: shown.map((c, i) => ({ ...c, label: labels[i] })), more: data.options.slice(2) };
  if (req.target) {
    // שם שמתאים לפגישה ביומן / במשימון — מיד
    const all = [...draft.options, ...draft.more];
    const words = req.target.split(/\s+/).filter((w) => w.length > 2);
    // "השבועית" ↔ "פגישה שבועית" — ה' הידיעה
    const has = (title, w) => title.includes(w) || (w.length > 3 && w.startsWith('ה') && title.includes(w.slice(1)));
    const hit = all.find((o) => o.title.includes(req.target)) ?? all.find((o) => words.length && words.every((w) => has(o.title, w)));
    if (hit) return relinkTo(actor, data.audioId, hit, { dry, out });
  }
  const free = req.target && !MeetingAudio.isBotLabel(req.target) ? WaUi.label(/פגישה/.test(req.target) ? req.target : `פגישה: ${req.target}`) : null;
  if (free) draft.free = { label: free, text: req.target };
  const text = [
    `🔗 לאיזו פגישה לשייך את ההקלטה *${data.current.title || ''}*?`,
    req.target ? `לא מצאתי ביומן פגישה בשם "${req.target}".` : null,
    ...draft.options.map((c) => `• ${c.title} — ${new Intl.DateTimeFormat('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(c.start))}`),
    'או כתבו נושא ומשתתפים, למשל: _הזמנות מסגרת עם דני ורותי_'
  ].filter(Boolean).join('\n');
  const buttons = [...draft.options.map((o) => o.label), free ?? MeetingAudio.BTN.other].slice(0, 3);
  return out(text, { draft, awaiting: true }, { action: 'meeting_audio', status: 'ok', result: 'שיוך מחדש — שאלה', buttons });
}

/*
 * ✏️ תיקון סיכום של הקלטת פגישה (סקירה 1.12.26) — אחרי שהבוט שלח סיכום:
 *   • "בבולט השישי, זה לא …" / "תתקן כך: …" / "בסיכום צריך לציין …" ← "✏️ לפני ← אחרי", ו"כן" שומר (‎MeetingAudio.saveDigest‎).
 *   • סיכום מתוקן שהודבק (במבנה של הבוט) ← "להחליף את הסיכום?".
 *   • "תשלח לי שוב את הסיכום" ← הסיכום הנוכחי; כשתיקון מחכה — הוא נשמר ונשלח.
 * רק מי ששלח את ההקלטה, ורק סיכום מהיממה האחרונה. באמצע שאלה אחרת (טיוטת מייל, משימה) — לא נוגעים.
 */
const LOOSE_RELINK_MS = 60 * 60 * 1000;
const RECENT_FIX_MS = 2 * 60 * 60 * 1000;
const SUMMARY_WORD = /סיכום|פרוטוקול/;
const ORDINAL = '(?:\\d+|ראשו[נן]ה?|שני(?:יה)?|שלישי(?:ת)?|רביעי(?:ת)?|חמישי(?:ת)?|שישי(?:ת)?|שביעי(?:ת)?|שמיני(?:ת)?|תשיעי(?:ת)?|עשירי(?:ת)?|אחרו[נן]ה?)';
const BULLET_REF = new RegExp(`(?:^|\\s)ב?ה?(?:בולט|סעיף|נקודה|שורה)\\s+(?:מס(?:פר|['׳])?\\s*)?ה?${ORDINAL}(?=[\\s,.:;!?]|$)`);
const FIX_VERB = /(?:^|\s)(?:ת?תקן|תקני|לתקן|תשנה|לשנות|שנה|תעדכן|לעדכן|לציין|תוסיף|להוסיף|תמחק|למחוק)(?=[\s,.:;!?]|$)/;
const FIX_START = /^(?:ת?תקן|תקני|לתקן|תשנה|שנה|תעדכן)(?=[\s,.:;!?]|$)/;
const RESEND = /^(?:ת?שלח|תשלחי|שלחי|תביא|תראה|תציג)\s+(?:לי\s+)?(?:שוב\s+|מחדש\s+|עוד\s+פעם\s+)?(?:את\s+)?(?:ה?הודעה\s+(?:עם\s+)?)?(?:את\s+)?(?:כל\s+)?ה?(?:סיכום|פרוטוקול)/;
const SEND_TO_OTHER = /(?:^|\s)(?:ת?שלח|תעביר|להעביר|לשלוח)\s+ל(?!י(?:\s|$))/;

function summaryMessage(actor, title, meeting, dig, head) {
  return [head, '', MeetingAudio.digestText(meeting, dig), '', MeetingAudio.nextQuestion(meeting, dig, actor)].filter((l) => l !== null).join('\n').trim();
}

async function applySummaryEdit(actor, d, { dry, out }) {
  if (dry) return out(`(בדיקה) הייתי מעדכן את הסיכום של "${d.title}".`, { draft: null }, { action: 'meeting_audio', status: 'ok', result: 'תיקון סיכום — בדיקה' });
  const addComment = hooks.tasks?.comment ? (a, id, text) => hooks.tasks.comment(a, id, text) : null;
  if (d.source && d.source !== 'wa') return applyOtherEdit(actor, d, { out });
  const r = MeetingAudio.saveDigest(actor, d.audioId, d.next, { addComment });
  // הקלטה ארוכה שעלתה ל-Timeless — הסיכום שלה הוא מה שנשלח למשתתפים; גם הוא מתוקן
  if (r && d.tlId && d.nextText) TimelessStore.setSummaryEdit(d.tlId, d.nextText);
  if (!r) return out('לא מצאתי את הסיכום הזה 🤔', { draft: null }, { action: 'meeting_audio', status: 'unclear', result: `תיקון סיכום — אין הקלטה ${d.audioId}` });
  const head = `✅ *הסיכום עודכן* — ${r.meeting.title || d.title}${r.taskId && taskLink(r.taskId) ? `\n${taskLink(r.taskId)}` : ''}`;
  const text = r.shared
    ? [head, '', MeetingAudio.digestText(r.meeting, r.dig), '', '📤 הסיכום הקודם כבר נשלח למשתתפים — לשלוח להם את הגרסה המתוקנת?'].join('\n')
    : summaryMessage(actor, d.title, r.meeting, r.dig, head);
  const draft = { kind: 'meeting_audio_tasks', audioId: d.audioId, title: r.meeting.title || d.title, taskId: r.taskId, n: r.dig.items?.length ?? 0 };
  return out(text, { draft, awaiting: true },
    { action: 'meeting_audio', status: 'ok', result: `הסיכום תוקן: ${d.title}`.slice(0, 300), taskId: r.taskId, buttons: MeetingAudio.nextButtons(r.meeting, r.dig, actor) });
}

async function meetingSummaryEdit(actor, said, state, { dry, out }) {
  if (actor?.type !== 'user') return null;
  // רק מה שהעובד כתב — לא הציטוט של הודעת הסיכום (באג 6.12.26)
  const t = ownText(said);
  if (!t) return null;
  const n = WaUi.normalize(t);
  const d = state.awaiting ? state.draft : null;
  const pending = d?.kind === 'meeting_summary_edit' ? d : null;
  // 🎥 פגישת Zoom / Timeless — הסיכום האחרון שהעובד קיבל (‎meeting-summary-edit.js‎)
  if (pending?.source && pending.source !== 'wa') return otherSummaryEdit(actor, t, state, null, pending, { dry, out });
  const other = pending ? null : MeetingSummaryEdit.target(actor.id);
  if (other) return otherSummaryEdit(actor, t, state, other, null, { dry, out });
  const rec = pending ? null : MeetingAudio.recentSummary(actor.id);
  if (!pending && !rec) return null;
  const audioId = pending?.audioId ?? rec.row.id;
  const taskId = rec?.row.task_id ?? null;
  // ההערה שחיכתה ל"כן" על משימת הפגישה — היא בעצם תיקון לסיכום
  const meetingComment = d?.kind === 'comment' && taskId && d.taskId === taskId ? d : null;
  // באמצע שאלה אחרת — לא שלנו
  if (d && !pending && !meetingComment && !['meeting_audio_tasks'].includes(d.kind)) return null;
  const saved = pending ? MeetingAudio.recentSummary(actor.id, { within: 7 * 24 * 60 * 60 * 1000 }) : rec;
  const base = pending?.next ?? rec.dig;
  const original = saved?.row.id === audioId ? saved.dig : base;
  const meeting = saved?.meeting ?? {};
  const title = pending?.title ?? meeting.title ?? 'הפגישה';
  const log = (result, status = 'ok') => ({ action: 'meeting_audio', status, result: String(result).slice(0, 300) });

  const resend = RESEND.test(n) && /(?:^|\s)(?:לי|שוב|מחדש)(?=\s|$)/.test(n);
  if (resend && pending) return applySummaryEdit(actor, pending, { dry, out });

  const pasted = MeetingAudio.parsePasted(t);
  const recent = rec && Date.now() - Date.parse(rec.sentAt) < RECENT_FIX_MS;
  const fix = !pasted && !SEND_TO_OTHER.test(n) && (
    (BULLET_REF.test(n) && (pending || meetingComment || recent || SUMMARY_WORD.test(n)))
    || (SUMMARY_WORD.test(n) && FIX_VERB.test(n) && !resend)
    || (FIX_START.test(n) && (pending || meetingComment || d?.kind === 'meeting_audio_tasks' || recent)));
  const instruction = resend && meetingComment ? meetingComment.text : fix ? t : null;

  if (resend && !instruction) {
    return out(summaryMessage(actor, title, meeting, base, `🎥 *${title}*`),
      { draft: { kind: 'meeting_audio_tasks', audioId, title, taskId, n: base.items?.length ?? 0 }, awaiting: true },
      { ...log(`הסיכום נשלח שוב: ${title}`), buttons: MeetingAudio.nextButtons(meeting, base, actor) });
  }
  // הקלטה שעלתה ל-Timeless — גם הסיכום של Timeless (הוא מה שנשלח במייל) מתוקן באותה בקשה
  const tlId = pending?.tlId ?? saved?.row.timeless_id ?? null;
  const tlText = pending?.nextText ?? (tlId ? TimelessStore.stored(tlId)?.summary ?? '' : '');
  let next = null;
  let nextText = null;
  if (pasted) {
    next = { ...base, summary: pasted.summary, decisions: pasted.decisions };
    if (tlText) nextText = t.trim();
  } else if (instruction) {
    if (dry) return out(`(בדיקה) הייתי מתקן את הסיכום של "${title}".`, {}, log('תיקון סיכום — בדיקה'));
    try {
      if (tlText) nextText = (await MeetingSummaryEdit.editText(actor, tlText, instruction))?.text ?? null;
      next = await MeetingAudio.editDigest(actor, base, instruction);
    } catch (err) {
      console.error('[משימון] תיקון סיכום נכשל:', err.message);
      return out('לא הצלחתי לתקן את הסיכום כרגע 😕 נסו שוב בעוד רגע.', pending ? { draft: pending, awaiting: true } : {}, log(`תיקון סיכום נכשל: ${err.message}`, 'error'));
    }
    if (!next) {
      return out('לא הבנתי מה לשנות בסיכום 🤔 כתבו למשל: *"בנקודה 6: …"*, או הדביקו את הסיכום המתוקן.', pending ? { draft: pending, awaiting: true } : {}, log(`תיקון סיכום — לא הובן: ${t}`, 'unclear'));
    }
  } else {
    return null;
  }
  const diff = MeetingAudio.diffText(original, next);
  if (!diff) return out('לא מצאתי מה לשנות — הסיכום כבר כך 👍', pending ? { draft: pending, awaiting: true } : {}, log('תיקון סיכום — אין שינוי'));
  const ask = pasted ? `להחליף את הסיכום של *${title}* בנוסח שלך? (המשימות לא משתנות)` : 'לעדכן את הסיכום?';
  const text = [`✏️ *תיקון לסיכום — ${title}*`, '', diff, '', `${ask} *כן* 👍 · *לא* 👎 · או כתבו עוד תיקון.`].join('\n');
  return out(text, { draft: { kind: 'meeting_summary_edit', audioId, title, next, tlId: nextText ? tlId : null, nextText }, awaiting: true },
    { ...log(`${pasted ? 'סיכום שהודבק' : 'תיקון סיכום'} — ממתין לאישור: ${title}`), taskId, buttons: [WaUi.BTN.yes, WaUi.BTN.no] });
}

/** ✏️ "כן" על תיקון סיכום של פגישת Zoom / Timeless — נשמר, והסיכום המעודכן עם "📤 לשלוח למשתתפים" */
async function applyOtherEdit(actor, d, { out }) {
  const log = (result, status = 'ok') => ({ action: 'meeting_followup', status, result: String(result).slice(0, 300) });
  const r = MeetingSummaryEdit.save(actor, { source: d.source, ref: d.ref }, { text: d.nextText, dig: d.nextDig });
  if (!r) return out('לא מצאתי את הסיכום הזה, או שאין לך הרשאה לתקן אותו 🤔', { draft: null }, log(`תיקון סיכום — לא נשמר: ${d.title}`, 'unclear'));
  const body = await MeetingSummaryEdit.view(r).catch(() => '');
  const share = MeetingFollowup.BTN.share;
  const text = [
    `✅ *הסיכום עודכן* — ${r.title}`, '', body, '',
    r.shared ? `📤 הסיכום הקודם כבר נשלח למשתתפים — לשלוח להם את הגרסה המתוקנת? *${share}*` : `📤 לשלוח את הסיכום למשתתפים? *${share}*`
  ].join('\n');
  return out(text, { draft: null }, { ...log(`הסיכום תוקן: ${r.title}`), buttons: [share] });
}

/** ✏️ תיקון סיכום של פגישת Zoom / Timeless — ‎tg‎ מ-‎MeetingSummaryEdit.target‎ (או ‎pending‎ — תיקון שמחכה ל"כן") */
async function otherSummaryEdit(actor, said, state, tg, pending, { dry, out }) {
  const t = ownText(said);
  if (!t) return null;
  const n = WaUi.normalize(t);
  const d = state.awaiting ? state.draft : null;
  // באמצע שאלה אחרת — לא שלנו (חוץ משאלות על אותה פגישה: המשימות שלי, "לשלוח גם למשתתפים מבחוץ?")
  if (d && !pending && !['meeting_tasks', 'meeting_summary_mail'].includes(d.kind)) return null;
  const cur = tg ?? MeetingSummaryEdit.target(actor.id, { within: 7 * 24 * 60 * 60 * 1000 });
  if (!cur || (pending && (cur.source !== pending.source || cur.ref !== pending.ref))) {
    return pending ? out('לא מצאתי את הסיכום הזה 🤔', { draft: null }, { action: 'meeting_followup', status: 'unclear', result: 'תיקון סיכום — אין פגישה' }) : null;
  }
  const log = (result, status = 'ok') => ({ action: 'meeting_followup', status, result: String(result).slice(0, 300) });
  const baseText = pending?.nextText ?? cur.text;
  const baseDig = pending?.nextDig ?? cur.dig;

  const resend = RESEND.test(n) && /(?:^|\s)(?:לי|שוב|מחדש)(?=\s|$)/.test(n);
  if (resend && pending) return applyOtherEdit(actor, pending, { out });
  if (resend) {
    const body = await MeetingSummaryEdit.view(cur).catch(() => '');
    return out([`📝 *סיכום הפגישה: ${cur.title}*`, '', body].join('\n'), {}, { ...log(`הסיכום נשלח שוב: ${cur.title}`), buttons: [MeetingFollowup.BTN.share] });
  }
  const pastedText = baseText && MeetingSummaryEdit.looksPasted(t, baseText);
  const pastedDig = !pastedText && baseDig ? MeetingAudio.parsePasted(t) : null;
  const recent = Date.now() - Date.parse(cur.sentAt) < RECENT_FIX_MS;
  const fix = !pastedText && !pastedDig && !SEND_TO_OTHER.test(n) && (
    (BULLET_REF.test(n) && (pending || recent || SUMMARY_WORD.test(n)))
    || (SUMMARY_WORD.test(n) && FIX_VERB.test(n))
    || (FIX_START.test(n) && (pending || recent)));
  if (!pastedText && !pastedDig && !fix) return null;
  if (!cur.canEdit) {
    return out(`✏️ את הסיכום של *${cur.title}* מתקן רק מי שקבע את הפגישה${cur.organizerName ? ` — ${cur.organizerName}` : ''}, כי כל המשתתפים מקבלים אותו. אפשר לכתוב לו מה לתקן.`,
      {}, log(`תיקון סיכום — לא מי שקבע: ${cur.title}`, 'denied'));
  }
  let nextText = null;
  let nextDig = null;
  let changes = [];
  if (pastedText) nextText = t.trim();
  else if (pastedDig) nextDig = { ...baseDig, summary: pastedDig.summary, decisions: pastedDig.decisions };
  else {
    if (dry) return out(`(בדיקה) הייתי מתקן את הסיכום של "${cur.title}".`, {}, log('תיקון סיכום — בדיקה'));
    try {
      if (baseText) {
        const r = await MeetingSummaryEdit.editText(actor, baseText, t);
        if (r) { nextText = r.text; changes = r.changes; }
      }
      if (baseDig?.summary?.length) nextDig = await MeetingAudio.editDigest(actor, baseDig, t);
    } catch (err) {
      console.error('[משימון] תיקון סיכום נכשל:', err.message);
      return out('לא הצלחתי לתקן את הסיכום כרגע 😕 נסו שוב בעוד רגע.', pending ? { draft: pending, awaiting: true } : {}, log(`תיקון סיכום נכשל: ${err.message}`, 'error'));
    }
  }
  if (!nextText && !nextDig) {
    return out('לא הבנתי מה לשנות בסיכום 🤔 כתבו למשל: *"בנקודה 6: …"*, או הדביקו את הסיכום המתוקן.', pending ? { draft: pending, awaiting: true } : {}, log(`תיקון סיכום — לא הובן: ${t}`, 'unclear'));
  }
  const diff = pastedText ? '' : changes.length ? MeetingSummaryEdit.changesText(changes) : nextDig && cur.dig ? MeetingAudio.diffText(cur.dig, nextDig) : '';
  if (!pastedText && !diff) return out('לא מצאתי מה לשנות — הסיכום כבר כך 👍', pending ? { draft: pending, awaiting: true } : {}, log('תיקון סיכום — אין שינוי'));
  const ask = pastedText || pastedDig ? `להחליף את הסיכום של *${cur.title}* בנוסח שלך?` : 'לעדכן את הסיכום?';
  const who = cur.organizerId ? ' הסיכום משותף — כל המשתתפים יראו את הגרסה המתוקנת.' : '';
  const text = [`✏️ *תיקון לסיכום — ${cur.title}*`, diff ? `\n${diff}` : null, '', `${ask}${who} *כן* 👍 · *לא* 👎 · או כתבו עוד תיקון.`].filter((l) => l !== null).join('\n');
  return out(text, {
    draft: {
      kind: 'meeting_summary_edit', source: cur.source, ref: cur.ref, title: cur.title,
      nextText: nextText ?? pending?.nextText ?? null, nextDig: nextDig ?? pending?.nextDig ?? null
    },
    awaiting: true
  }, { ...log(`${pastedText || pastedDig ? 'סיכום שהודבק' : 'תיקון סיכום'} — ממתין לאישור: ${cur.title}`), buttons: [WaUi.BTN.yes, WaUi.BTN.no] });
}

module.exports = {
  parseRelink, meetingAudioRelink, meetingSummaryEdit,
  flowReply, logoIntent, meetingAudioAllowed, meetingAudioTurn, meetingFollowups, processMeetingAudio, receiveMeetingAudio, timelessAudioCheck, timelessAudioTick, TRANSLATE
};
