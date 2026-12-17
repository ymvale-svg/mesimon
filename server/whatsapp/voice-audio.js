'use strict';
/**
 * 📞 השמע של שיחה קולית — טהור, בלי רשת ("אפיון — שיחה קולית עם הבוט.md"):
 *   • ‎Endpointer‎ — מתי העובד התחיל לדבר ומתי סיים (לפי עוצמה, עם רצפת רעש שמתעדכנת): משפט שלם ← ‎onUtterance(pcm)‎,
 *     ודיבור קרוב ורציף ← ‎onSpeech()‎ (כדי לקטוע את הבוט כשמדברים עליו — לא קול רחוק ברקע).
 *   • המרות: 48kHz ← 24kHz (ההקראה), 48kHz → 16kHz (לתמלול), ועטיפה ב-WAV.
 * כל השמע כאן — PCM מונו ‎Int16LE‎. מסגרת = 20ms.
 */

/** עוצמה (RMS) של מסגרת */
function rms(buf) {
  const n = Math.floor(buf.length / 2);
  if (!n) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) { const v = buf.readInt16LE(i * 2); sum += v * v; }
  return Math.sqrt(sum / n);
}

/** ×2 בקצב (24kHz ← 48kHz), אינטרפולציה לינארית */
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

/** ÷3 בקצב (48kHz → 16kHz), ממוצע של כל שלוש דגימות (מסנן פשוט נגד כפילות) */
function down3(buf) {
  const n = Math.floor(buf.length / 6);
  const out = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const s = buf.readInt16LE(i * 6) + buf.readInt16LE(i * 6 + 2) + buf.readInt16LE(i * 6 + 4);
    out.writeInt16LE(Math.round(s / 3), i * 2);
  }
  return out;
}

/** קובץ WAV מ-PCM מונו 16 ביט */
function wav(pcm, rate) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

/**
 * מתי מדברים. ‎feed(frame)‎ לכל 20ms.
 *   התחלה — ‎startMs‎ של עוצמה מעל הסף (הסף: ‎minLevel‎, או פי ‎ratio‎ מרצפת הרעש — הגבוה מביניהם).
 *   סוף — ‎endMs‎ של שקט אחרי דיבור, או ‎maxMs‎ של דיבור רצוף. המשפט כולל ‎prerollMs‎ שלפני ההתחלה (המילה הראשונה לא נחתכת).
 *   דיבור קצר מ-‎minSpeechMs‎ (שיעול, טריקה) — נזרק.
 */
class Endpointer {
  constructor({ onUtterance, onSpeech = null, frameMs = 20, startMs = 160, endMs = 650, maxMs = 30000, prerollMs = 300, minSpeechMs = 300, minLevel = 600, ratio = 3, bargeMs = 600, bargeRatio = 1.5 } = {}) {
    Object.assign(this, { onUtterance, onSpeech, frameMs, startMs, endMs, maxMs, prerollMs, minSpeechMs, minLevel, ratio, bargeMs, bargeRatio });
    this.noise = 200;
    this.reset();
  }

  reset() {
    this.pre = [];      // המסגרות האחרונות לפני דיבור
    this.frames = [];   // המשפט
    this.loud = 0;      // ms רצופים מעל הסף
    this.quiet = 0;     // ms רצופים של שקט בתוך משפט
    this.speechMs = 0;
    this.nearMs = 0;
    this.barged = false;
    this.inSpeech = false;
  }

  get threshold() { return Math.max(this.minLevel, this.noise * this.ratio); }

  feed(frame) {
    const level = rms(frame);
    const loud = level > this.threshold;
    if (!this.inSpeech) {
      // רצפת הרעש — רק מתוך שקט, ולאט
      if (!loud) this.noise = this.noise * 0.95 + level * 0.05;
      this.pre.push(frame);
      if (this.pre.length > Math.ceil(this.prerollMs / this.frameMs)) this.pre.shift();
      this.loud = loud ? this.loud + this.frameMs : 0;
      if (this.loud >= this.startMs) {
        this.inSpeech = true;
        this.frames = [...this.pre];
        this.speechMs = this.loud;
        this.nearMs = level > this.threshold * this.bargeRatio ? this.loud : 0;
        this.quiet = 0;
      }
      return;
    }
    this.frames.push(frame);
    if (loud) { this.speechMs += this.frameMs; this.quiet = 0; } else this.quiet += this.frameMs;
    /*
     * 🎚 קטיעת הבוט (17.12.26, ישראל: "מישהו מדבר מאחוריי והוא מפסיק"): רק דיבור קרוב ורציף — ‎bargeMs‎ של עוצמה
     * גבוהה פי ‎bargeRatio‎ מהסף. קול רחוק או "אהה" קצר — לא קוטעים (המשפט עצמו עדיין נקלט).
     */
    if (level > this.threshold * this.bargeRatio) this.nearMs += this.frameMs;
    if (!this.barged && this.nearMs >= this.bargeMs) { this.barged = true; this.onSpeech?.(); }
    const total = this.frames.length * this.frameMs;
    if (this.quiet >= this.endMs || total >= this.maxMs) {
      const pcm = Buffer.concat(this.frames);
      const enough = this.speechMs >= this.minSpeechMs;
      this.reset();
      if (enough) this.onUtterance(pcm);
    }
  }
}

module.exports = { rms, up2, down3, wav, Endpointer };
