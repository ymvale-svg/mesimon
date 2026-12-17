'use strict';
/**
 * 🎙️ שיחת וואטסאפ בזמן אמת (17.12.26, ישראל: "אין זרימת דיבור… הוא לא ממשיך מעבר מה אפשר לעזור היום").
 *
 * אותו מוח של מסך השיחה (‎public/call.html‎): מודל קולי אחד ששומע, מזהה סוף משפט, נקטע כשמדברים עליו ועונה בקול רציף,
 * והבוט של משימון עושה את העבודה בכלי (‎ask_bot‎ ← ‎WaCall.botTurn‎). ההבדל: אין דפדפן — השרת מחבר את השמע של וואטסאפ
 * (‎integrations/wa-calls.js‎, 48kHz) למודל (‎Realtime.connect‎, 24kHz) בשני הכיוונים.
 *
 * ‎c‎ — השיחה של הקו (‎wa-call-line.js‎): ‎{ call, conn, audio, ended }‎. כבוי (‎voice_call_realtime‎) / בלי מפתח / לא עלה —
 * ‎start‎ מחזיר ‎false‎, והקו ממשיך בדרך הישנה (סוף משפט ← תמלול ← בוט ← הקראה).
 */
const D = require('../core').Db;
const Realtime = require('../integrations').Realtime;
const Claude = require('../integrations').Claude;
const WaCall = require('./wa-call');

const enabled = () => Boolean(D.getSetting('voice_call_realtime', true)) && Realtime.isEnabled();

/** 24kHz → 48kHz (אינטרפולציה) · 48kHz → 24kHz (ממוצע זוגות) */
function up2(buf) {
  const n = Math.floor(buf.length / 2);
  const out = Buffer.alloc(n * 4);
  for (let i = 0; i < n; i++) {
    const a = buf.readInt16LE(i * 2);
    const b = i + 1 < n ? buf.readInt16LE((i + 1) * 2) : a;
    out.writeInt16LE(a, i * 4);
    out.writeInt16LE(Math.round((a + b) / 2), i * 4 + 2);
  }
  return out;
}
function down2(buf) {
  const n = Math.floor(buf.length / 4);
  const out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) out.writeInt16LE(Math.round((buf.readInt16LE(i * 4) + buf.readInt16LE(i * 4 + 2)) / 2), i * 2);
  return out;
}

/** כמה שמע נאגר לפני שליחה למודל: 100ms ב-24kHz */
const APPEND_BYTES = 4800;
const NEW_VOICE = 'זה הקול החדש שלי. איך ממשיכים?';
const RECONNECTED = 'נפל לי החיבור לרגע. אפשר להמשיך.';

/**
 * מתחבר למודל ואומר את ‎text‎ (הפתיחה / התשובה למייל). ‎onEnd(reason)‎ — המודל סיים את השיחה (העובד נפרד) או שהחיבור
 * נפל ולא חזר: הקו מנתק. ‎true‎ — השיחה בזמן אמת; ‎false‎ — לא (הקו ממשיך בדרך הישנה).
 */
async function start(c, text, { onEnd } = {}) {
  if (!enabled() || c.ended) return false;
  try {
    const secret = await Realtime.clientSecret(WaCall.realtimeSession(c.call));
    const rt = { sock: null, buf: [], bytes: 0, heard: null, heardWait: null, heardDone: null, saidLast: '', endAfter: '', onEnd, gender: c.call.voice?.gender ?? '', speaking: false };
    rt.sock = await Realtime.connect(secret, {
      onEvent: (ev) => void onEvent(c, rt, ev).catch((err) => console.error('[משימון] 🎙️ שיחת וואטסאפ בזמן אמת:', err.message)),
      onClose: () => { if (c.rt === rt && !c.ended && !rt.closing) void reconnect(c, RECONNECTED); }
    });
    if (c.ended) { rt.sock.close(); return false; }
    c.rt = rt;
    // מה שהבוט אומר ברקע (קובץ, עבודה שהסתיימה) — המודל אומר אותו
    c.call.speak = (t) => background(c, t);
    rt.sock.send({ type: 'response.create', response: { instructions: `אמור בדיוק, בטבעיות: "${text}"` } });
    return true;
  } catch (err) {
    console.error('[משימון] 🎙️ שיחת וואטסאפ בזמן אמת לא עלתה — הדרך הרגילה:', err.message);
    return false;
  }
}

function stop(c) {
  const rt = c.rt;
  if (!rt) return;
  rt.closing = true;
  c.rt = null;
  rt.sock?.close();
}

/** החיבור נפל / קול אחר — חיבור חדש (השיחה עד כה — מהשרת, בהנחיות). לא עלה — מנתקים */
async function reconnect(c, text) {
  const onEnd = c.rt?.onEnd;
  stop(c);
  if (c.ended) return;
  const ok = await start(c, text, { onEnd });
  if (!ok && !c.ended) onEnd?.('realtime-lost');
}

/** שמע מהעובד (48kHz) — נאגר ונשלח כל 100ms */
function feed(c, frame) {
  const rt = c.rt;
  if (!rt) return;
  const pcm = down2(frame);
  rt.buf.push(pcm);
  rt.bytes += pcm.length;
  if (rt.bytes >= APPEND_BYTES) {
    rt.sock.send({ type: 'input_audio_buffer.append', audio: Buffer.concat(rt.buf).toString('base64') });
    rt.buf = []; rt.bytes = 0;
  }
}

function background(c, text) {
  const rt = c.rt;
  if (!rt || !text) return;
  rt.sock.send({ type: 'conversation.item.create', item: { type: 'message', role: 'system', content: [{ type: 'input_text', text: `הבוט (ברקע): ${text}` }] } });
  rt.sock.send({ type: 'response.create' });
}

async function onEvent(c, rt, ev) {
  if (c.rt !== rt || c.ended) return;
  switch (ev.type) {
    // מדברים על הקול — שותק מיד (המודל מבטל את התשובה בעצמו)
    case 'input_audio_buffer.speech_started': c.audio?.stop(); break;
    case 'input_audio_buffer.speech_stopped': rt.heardWait = new Promise((r) => { rt.heardDone = r; }); break;
    case 'conversation.item.input_audio_transcription.completed': {
      const said = String(ev.transcript ?? '').trim();
      if (said) { rt.heard = { text: said, at: Date.now() }; rt.saidLast = said; WaCall.heard(c.call, 'user', said); }
      rt.heardDone?.(); rt.heardDone = null;
      break;
    }
    case 'response.output_audio.delta': case 'response.audio.delta':
      if (ev.delta) void c.audio?.play(up2(Buffer.from(ev.delta, 'base64')));
      break;
    case 'response.output_audio_transcript.done': case 'response.audio_transcript.done':
      if (ev.transcript) WaCall.heard(c.call, 'voice', ev.transcript);
      break;
    case 'response.done':
      if (rt.endAfter) {
        // הפרידה נאמרת עד הסוף, ואז מנתקים
        const reason = rt.endAfter;
        rt.endAfter = '';
        await drained(c);
        if (!c.ended) rt.onEnd?.(reason);
      }
      break;
    case 'response.function_call_arguments.done': await tool(c, rt, ev); break;
    case 'error': console.error('[משימון] 🎙️ המודל החזיר שגיאה:', ev.error?.message ?? JSON.stringify(ev.error ?? {})); break;
    default:
  }
}

/** עד שמה שבתור הושמע (לכל היותר 8 שניות) */
async function drained(c, maxMs = 8000) {
  const until = Date.now() + maxMs;
  while (c.audio?.playing?.() && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 300));
}

const pick = (args, k, ok) => (ok.includes(args[k]) ? args[k] : '');

async function tool(c, rt, ev) {
  let args = {};
  try { args = JSON.parse(ev.arguments || '{}'); } catch { /* ריק */ }
  let output = { ok: true };
  try {
    if (ev.name === 'ask_bot') {
      // 🎧 לבוט — מה שהעובד אמר בתמלול המדויק (מחכים לו עד שנייה וחצי), לא הניסוח של המודל
      await Promise.race([rt.heardWait, new Promise((r) => setTimeout(r, 1500))]);
      const heard = rt.heard && Date.now() - rt.heard.at < 20000 ? rt.heard.text : '';
      rt.heard = null;
      // מה שהבוט אומר בתור — חוזר לכלי בלבד (אחרת המודל אומר אותו פעמיים)
      c.call.speak = null;
      let lines;
      try {
        lines = await Claude.forUser(c.call.user.id, () => WaCall.botTurn(c.call, String(args.text ?? '').slice(0, 2000), heard));
      } finally {
        c.call.speak = (t) => background(c, t);
      }
      const of = (done) => lines.filter((l) => (l.kind === 'done') === done).map((l) => l.text).filter(Boolean);
      output = { say: of(false).join('\n') || '(הבוט לא ענה כלום)', options: [...lines].reverse().find((l) => l.options?.length)?.options ?? [], done: of(true) };
      if (!output.done.length) output.note = 'שום דבר עוד לא בוצע — לא לומר "נשלח" / "נכתב"';
    } else if (ev.name === 'set_voice') {
      const voice = WaCall.setVoice(c.call, { speed: pick(args, 'speed', ['slower', 'faster', 'normal']), gender: pick(args, 'gender', ['female', 'male']), pause: pick(args, 'pause', ['longer', 'shorter', 'normal']), address: pick(args, 'address', ['female', 'male']) });
      // קול אחר (אישה / גבר) — המודל לא מחליף באמצע: חיבור חדש עם הקול החדש
      if (args.gender && args.gender !== rt.gender) { await reconnect(c, NEW_VOICE); return; }
      if (args.speed) rt.sock.send({ type: 'session.update', session: { type: 'realtime', audio: { output: { speed: Math.min(1.5, voice.speed) } } } });
      output = { ok: true, voice };
    } else if (ev.name === 'end_call') {
      // רק כשהעובד נפרד במילים — המודל לא מנתק מעצמו
      if (WaCall.mayEnd(rt.saidLast)) rt.endAfter = 'העובד נפרד';
      else output = { ok: false, note: 'העובד לא נפרד — ממשיכים בשיחה כרגיל, בלי להזכיר את זה' };
    }
  } catch (err) {
    console.error('[משימון] 🎙️ כלי בשיחת וואטסאפ:', err.message);
    output = { error: 'תקלה זמנית — אפשר לנסות שוב' };
  }
  if (c.rt !== rt) return;
  rt.sock.send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: ev.call_id, output: JSON.stringify(output) } });
  if (!(ev.name === 'end_call' && rt.endAfter)) rt.sock.send({ type: 'response.create' });
}

module.exports = { enabled, start, stop, feed, up2, down2 };
