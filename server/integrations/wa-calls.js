'use strict';
/**
 * 📞 שיחות קוליות בוואטסאפ של הבוט — דרך Green API (‎Calls API‎, בטא), "אפיון — שיחה קולית עם הבוט.md".
 *
 * Green API מחבר את המספר של הבוט כמכשיר מקושר — ועכשיו גם עונה לשיחות שלו:
 *   • איתות (signaling) — WebSocket ‎/waInstance{id}/callsRtc/{token}‎: מצב השיחה (‎state‎: ‎idle‎ / ‎inc-call‎ / ‎on-call‎ …),
 *     ‎offer‎ / ‎answer‎ / ‎ice-candidate‎ של WebRTC, ו-‎stop‎.
 *   • פעולות — REST: ‎callsAccept‎, ‎callsReject‎, ‎callsHangUp‎, ‎callsGetIceServers‎, ‎callsDial‎ (שיחה יוצאת, 17.12.26).
 *   • השמע — WebRTC (Opus 48kHz) בין השרת שלנו לשרת המדיה של Green API. בדפדפן הספרייה שלהם עושה את זה
 *     (‎@green-api/whatsapp-api-calls-client-js‎ — הפרוטוקול כאן הוא שלה, מילה במילה); כאן — ‎werift‎ (WebRTC ב-JS)
 *     ו-‎opusscript‎ (קידוד Opus), כך שהשרת עצמו הוא "הטלפון".
 * החוצה יוצא PCM בלבד: ‎onPcm(frame)‎ — 20ms של 48kHz מונו (‎Int16LE‎), ו-‎play(pcm)‎ — באותו פורמט.
 *
 * הספריות אופציונליות (כמו ‎teleproto‎): בלעדיהן ‎available() === false‎ והבוט פשוט לא עונה לשיחות.
 * צריך ש-Calls יהיה פתוח ב-Instance של הבוט ב-Green API (חשבון חדש — פתוח; קיים — דרך התמיכה שלהם).
 */
const RATE = 48000;
const FRAME = 960; // 20ms
const OPUS_PT = 111;

let lib;
function load() {
  if (lib !== undefined) return lib;
  try {
    lib = { ...require('werift'), Opus: require('opusscript') };
  } catch {
    lib = null;
  }
  return lib;
}
const available = () => Boolean(load());

const baseOf = (ch) => String(ch.api_url || 'https://api.green-api.com').replace(/\/+$/, '');
const urlOf = (ch, method) => `${baseOf(ch)}/waInstance${ch.instance_id}/${method}/${ch.api_token}`;

async function rest(ch, method, { http = 'POST', body = null, query = '' } = {}) {
  const res = await fetch(`${urlOf(ch, method)}${query}`, {
    method: http, signal: AbortSignal.timeout(15000),
    ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {})
  });
  if (!res.ok) throw new Error(`${method}: Green API החזיר ${res.status} ${(await res.text().catch(() => '')).slice(0, 200)}`);
  const text = await res.text();
  try { return text ? JSON.parse(text) : null; } catch { return null; }
}

/**
 * כמה חבילות של 20ms לשלוח עכשיו, כדי שהשמע ילך בקצב השעון. נתקע יותר מ-200ms (השרת היה עסוק) — לא שולחים פרץ, ממשיכים
 * מעכשיו (פרץ היה נזרק אצל המקבל, ונשמע כקטיעה).
 */
function pacer(ms = 20, maxBurst = 10) {
  let t0 = null;
  let sent = 0;
  return (now) => {
    if (t0 === null) { t0 = now; sent = 0; }
    const due = Math.floor((now - t0) / ms) + 1;
    let n = due - sent;
    if (n > maxBurst) { sent = due - 1; n = 1; }
    if (n > 0) sent += n;
    return Math.max(0, n);
  };
}

/** חותך זרם ‎PCM‎ לחבילות של 20ms בדיוק; השארית מחכה לחתיכה הבאה. ‎flush‎ — השארית, מרופדת בשקט */
function framer(bytes = FRAME * 2) {
  let rest = Buffer.alloc(0);
  return {
    push(pcm) {
      const buf = rest.length ? Buffer.concat([rest, pcm]) : pcm;
      const out = [];
      let i = 0;
      for (; i + bytes <= buf.length; i += bytes) out.push(Buffer.from(buf.subarray(i, i + bytes)));
      rest = Buffer.from(buf.subarray(i));
      return out;
    },
    flush() {
      if (!rest.length) return [];
      const f = Buffer.alloc(bytes);
      rest.copy(f);
      rest = Buffer.alloc(0);
      return [f];
    }
  };
}

const ACTIVE = new Set(['inc-call', 'out-call', 'on-call']);

/*
 * 📇 מתקשר עם מזהה פנימי של וואטסאפ (‎…@lid‎) במקום מספר — שלוש דרכים, לפי הסדר (תיעוד Green API: ‎callsRtc‎ ← ‎info.wid‎,
 * ‎faq/lid-important-differences‎, ‎CheckWhatsapp‎):
 *  1. אנשי הקשר של הבוט (‎getContacts‎: ‎id‎ = ‎9725…@c.us‎, ‎newChatId‎ = ה-‎lid‎ שלו) — מטמון 10 דקות.
 *  2. ‎checkWhatsapp { chatId: '…@lid' }‎ ← ‎phoneNumber‎ (‎"[9725…@c.us]"‎; ריק כשהמספר מוסתר בהגדרות הפרטיות).
 *  3. ‎candidates‎ — מספרי העובדים: ‎checkWhatsapp { chatId: '9725…@c.us' }‎ ← ‎chatId‎ = ה-‎lid‎ שלהם (באג 17.12.26:
 *     ‎lid@157621122236544‎ לא היה באנשי הקשר, והשיחה נדחתה). מטמון — יום.
 * ‎'9725…' | null‎.
 */
const LID_TTL = 10 * 60 * 1000;
const CHECK_TTL = 24 * 60 * 60 * 1000;
let lidCache = { at: 0, key: '', map: new Map() };
/** ‎lid → { phone, at }‎ (‎phone‎ ‎null‎ — נבדק ולא נמצא) · ‎phone → { lid, at }‎ */
const lidChecked = new Map();
const phoneChecked = new Map();
const fresh = (e) => e && Date.now() - e.at < CHECK_TTL;
const digitsOf = (v) => { const m = String(v ?? '').match(/(\d{9,16})@(?:c\.us|s\.whatsapp\.net)/) ?? String(v ?? '').match(/^\[?(\d{9,16})\]?$/); return m ? m[1] : null; };

async function fromContacts(ch, wid) {
  const key = `${ch.api_url}|${ch.instance_id}`;
  if (lidCache.key !== key || Date.now() - lidCache.at > LID_TTL || !lidCache.map.has(wid)) {
    const list = await rest(ch, 'getContacts', { http: 'GET', query: '?group=false' }).catch(() => null);
    if (Array.isArray(list)) {
      const map = new Map();
      for (const c of list) if (c?.newChatId && /@c\.us$/.test(String(c.id ?? ''))) map.set(String(c.newChatId), String(c.id).replace(/@.*$/, ''));
      lidCache = { at: Date.now(), key, map };
    }
  }
  return lidCache.map.get(wid) ?? null;
}

async function fromCheck(ch, wid) {
  const hit = lidChecked.get(wid);
  if (fresh(hit)) return hit.phone;
  const r = await rest(ch, 'checkWhatsapp', { body: { chatId: wid } }).catch(() => null);
  if (!r) return null; // תקלה — לא שומרים, ננסה בפעם הבאה
  const phone = digitsOf(r.phoneNumber);
  lidChecked.set(wid, { phone, at: Date.now() });
  return phone;
}

/** ה-‎lid‎ של כל מספר ב-‎candidates‎ (חמישה במקביל) — מי שה-‎lid‎ שלו ‎wid‎ */
async function fromCandidates(ch, wid, candidates) {
  const todo = [...new Set((candidates ?? []).map((p) => String(p ?? '').replace(/\D/g, '')).filter((p) => p.length >= 9))];
  const known = () => todo.find((p) => phoneChecked.get(p)?.lid === wid) ?? null;
  const found = known();
  if (found) return found;
  const queue = todo.filter((p) => !fresh(phoneChecked.get(p)));
  await Promise.all(Array.from({ length: Math.min(5, queue.length) }, async () => {
    for (let p = queue.shift(); p; p = queue.shift()) {
      const r = await rest(ch, 'checkWhatsapp', { body: { chatId: `${p}@c.us` } }).catch(() => null);
      if (r) phoneChecked.set(p, { lid: /@lid$/.test(String(r.chatId ?? '')) ? String(r.chatId) : null, at: Date.now() });
    }
  }));
  return known();
}

async function phoneOfLid(ch, wid, candidates = []) {
  return (await fromContacts(ch, wid)) ?? (await fromCheck(ch, wid)) ?? (await fromCandidates(ch, wid, candidates));
}

/** מילוי מראש של ה-‎lid‎ של העובדים (בחיבור), כדי שהזיהוי בשיחה עצמה יהיה מיידי */
const warmLids = (ch, candidates) => fromCandidates(ch, '\u0000', candidates).then(() => undefined, () => undefined);

/** לבדיקות */
function resetLidCache() { lidCache = { at: 0, key: '', map: new Map() }; lidChecked.clear(); phoneChecked.clear(); }

/**
 * חיבור השיחות של הבוט. מתחבר מחדש לבד (500ms ← 10s); קוד 4xxx מהשרת — סירוב קבוע (אין Calls / אסימון שגוי).
 * @param {{api_url: string, instance_id: string, api_token: string}} ch
 * @param {{ onIncoming?: (info: {id: string, wid: string, name: string}) => void, onEnd?: (cause: string) => void,
 *           onState?: (state: object) => void, onRefused?: (reason: string) => void }} handlers
 */
function connect(ch, handlers = {}) {
  const L = load();
  if (!L) throw new Error('הספריות לשיחות (werift, opusscript) אינן מותקנות');
  let ws = null;
  let closed = false;
  let refused = '';
  let delay = 500;
  let state = null;
  let audio = null;

  const send = (o) => { if (ws?.readyState === 1) ws.send(JSON.stringify(o)); };

  function open() {
    const sock = new WebSocket(urlOf(ch, 'callsRtc').replace(/^http/, 'ws'));
    ws = sock;
    sock.addEventListener('open', () => { delay = 500; });
    sock.addEventListener('message', (e) => {
      let m;
      try { m = JSON.parse(typeof e.data === 'string' ? e.data : Buffer.from(e.data).toString()); } catch { return; }
      void onMessage(m).catch((err) => console.error('[משימון] 📞 שיחות וואטסאפ — הודעה מהשרת:', err.message));
    });
    sock.addEventListener('close', (e) => {
      if (ws !== sock) return;
      ws = null;
      if (state && ACTIVE.has(state.state)) { const was = state; state = null; stopAudio(false); if (was) handlers.onEnd?.('connection-lost'); }
      if (closed) return;
      if (e.code >= 4000 && e.code <= 4999) { refused = e.reason || `קוד ${e.code}`; handlers.onRefused?.(refused); return; }
      setTimeout(() => { if (!closed) open(); }, delay);
      delay = Math.min(delay * 2, 10000);
    });
    sock.addEventListener('error', () => { try { sock.close(); } catch { /* נסגר */ } });
  }

  async function onMessage(m) {
    switch (m.type) {
      case 'state': {
        const prev = state?.state;
        state = m.state;
        handlers.onState?.(state);
        if (state.state === 'inc-call' && prev !== 'inc-call' && state.info) handlers.onIncoming?.(state.info);
        else if (prev && ACTIVE.has(prev) && !ACTIVE.has(state.state)) { stopAudio(true); handlers.onEnd?.(state.reason || 'call-ended'); }
        return;
      }
      case 'answer':
        if (!audio) return;
        await audio.pc.setRemoteDescription(m.answer);
        audio.ready = true;
        for (const c of audio.early.splice(0)) await audio.pc.addIceCandidate(c);
        audio.resolve?.();
        return;
      case 'ice-candidate':
        if (!audio) return;
        if (audio.ready) await audio.pc.addIceCandidate(m.candidate);
        else audio.early.push(m.candidate);
        return;
      case 'error':
        if (audio?.reject) { const r = audio.reject; stopAudio(false); r(new Error(m.message)); return; }
        console.error('[משימון] 📞 שיחות וואטסאפ — שגיאה מהשרת:', m.message);
        return;
      default:
    }
  }

  function stopAudio(tell) {
    if (!audio) return;
    if (tell) send({ type: 'stop' });
    const a = audio;
    audio = null;
    clearInterval(a.timer);
    a.queue.length = 0;
    a.waiters.splice(0).forEach((w) => w());
    void a.pc.close().catch(() => {});
  }

  /**
   * מעלה את השמע (אחרי ‎accept‎ — "קודם איתות, אחר כך שמע"). ‎onPcm(frame)‎ — מה שהמתקשר אומר.
   * @returns {Promise<{ play: (pcm: Buffer) => Promise<void>, stop: () => void, playing: () => boolean }>}
   */
  async function startAudio({ onPcm }) {
    if (audio) throw new Error('השמע כבר פעיל');
    const ice = await rest(ch, 'callsGetIceServers', { http: 'GET' }).catch(() => null);
    const pc = new L.RTCPeerConnection({
      iceServers: Array.isArray(ice) ? ice : [],
      codecs: { audio: [new L.RTCRtpCodecParameters({ mimeType: 'audio/opus', clockRate: RATE, channels: 2, payloadType: OPUS_PT })] }
    });
    const track = new L.MediaStreamTrack({ kind: 'audio' });
    const tx = pc.addTransceiver(track, { direction: 'sendrecv' });
    const dec = new L.Opus(RATE, 1, L.Opus.Application.VOIP);
    const enc = new L.Opus(RATE, 1, L.Opus.Application.VOIP);
    const a = { pc, track, framer: framer(), ready: false, early: [], queue: [], waiters: [], timer: null, seq: Math.floor(Math.random() * 65535), ts: Math.floor(Math.random() * 2 ** 31), resolve: null, reject: null };
    audio = a;
    tx.onTrack.subscribe((t) => t.onReceiveRtp.subscribe((rtp) => {
      if (!rtp.payload?.length) return;
      try { onPcm(Buffer.from(dec.decode(rtp.payload))); } catch { /* חבילה פגומה */ }
    }));
    pc.onIceCandidate.subscribe((c) => { if (c) send({ type: 'ice-candidate', candidate: c.toJSON() }); });
    // 20ms של שמע לכל 20ms של שעון: מה שבתור, אחרת שקט (הזרם לא נקטע). לפי השעון ולא לפי הטיימר — ‎setInterval‎ ב-Node
    // מאחר, וכל איחור היה חור בשמע (באג 17.12.26, ישראל: "חותך מילה מילה")
    const silence = Buffer.alloc(FRAME * 2);
    const pace = pacer();
    a.timer = setInterval(() => {
      for (let n = pace(Date.now()); n > 0; n--) {
        const frame = a.queue.shift() ?? silence;
        if (!a.queue.length) a.waiters.splice(0).forEach((w) => w());
        try {
          const payload = Buffer.from(enc.encode(frame, FRAME));
          a.track.writeRtp(new L.RtpPacket(new L.RtpHeader({ payloadType: OPUS_PT, sequenceNumber: a.seq = (a.seq + 1) & 0xffff, timestamp: a.ts = (a.ts + FRAME) >>> 0, marker: false }), payload));
        } catch { /* עוד לא מחובר */ }
      }
    }, 10);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await new Promise((resolve, reject) => {
      a.resolve = resolve; a.reject = reject;
      send({ type: 'offer', offer: { type: 'offer', sdp: pc.localDescription.sdp } });
      setTimeout(() => reject(new Error('השמע לא עלה תוך 15 שניות')), 15000);
    }).finally(() => { a.resolve = null; a.reject = null; });
    return {
      /**
       * משמיע ‎pcm‎ (48kHz מונו); מסתיים כשהושמע עד הסוף, או כשנעצר. ‎partial‎ — עוד חתיכה מזרם (המודל שולח את הקול
       * בחתיכות): השארית שלא ממלאת 20ms מחכה לחתיכה הבאה, ולא מרופדת בשקט (באג 17.12.26: ריפוד של כל חתיכה = חור קטן
       * באמצע המילים, "חותך מילה מילה"). בסוף הזרם — ‎flush‎.
       */
      play(pcm, { partial = false } = {}) {
        if (audio !== a) return Promise.resolve();
        for (const f of a.framer.push(pcm)) a.queue.push(f);
        if (!partial) for (const f of a.framer.flush()) a.queue.push(f);
        return new Promise((r) => a.waiters.push(r));
      },
      /** סוף הזרם — השארית (מרופדת בשקט עד 20ms) */
      flush() { if (audio === a) for (const f of a.framer.flush()) a.queue.push(f); },
      /** קוטע את מה שמושמע (המתקשר התחיל לדבר) */
      stop() { a.queue.length = 0; a.framer.flush(); a.waiters.splice(0).forEach((w) => w()); },
      playing: () => a.queue.length > 0
    };
  }

  open();
  return {
    accept: () => rest(ch, 'callsAccept'),
    /** 📇 מספר הטלפון של מזהה ‎…@lid‎ (אנשי הקשר של הבוט) — או ‎null‎ */
    phoneOfLid: (wid, candidates) => phoneOfLid(ch, wid, candidates),
    warmLids: (candidates) => warmLids(ch, candidates),
    /** 📞 שיחה יוצאת (‎callsDial‎): ‎chatId‎ — ‎9725…@c.us‎. ‎{ callId }‎; אחריו ‎startAudio‎ (ה-offer — רק אחרי שהחיוג התקבל) */
    dial: (chatId) => rest(ch, 'callsDial', { body: { chatId } }),
    reject: () => rest(ch, 'callsReject'),
    hangUp: () => rest(ch, 'callsHangUp'),
    startAudio,
    stopAudio: () => stopAudio(true),
    state: () => state,
    refused: () => refused,
    connected: () => ws?.readyState === 1,
    close() { closed = true; stopAudio(false); try { ws?.close(); } catch { /* נסגר */ } ws = null; }
  };
}

module.exports = { available, connect, resetLidCache, pacer, framer, RATE, FRAME };
