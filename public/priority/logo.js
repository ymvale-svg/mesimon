/**
 * 🖼 לוגו של חברה ← חיתוך השוליים הריקים (07.12.26; הגדרות ← טבלת החברות). רץ בדפדפן לפני ההעלאה, וגם ב-Node לבדיקות.
 *
 * לוגו שנסרק או יוצא מתוכנה מגיע לרוב עם שוליים לבנים רחבים — ואז הוא קטן בריבוע בהגדרות וקטן בראש המכתב (הוראת העברה).
 * ‎box(rgba, width, height)‎ ← המלבן של הלוגו עצמו (בלי הרקע הלבן / השקוף, ועם שוליים דקים) או ‎null‎ (תמונה ריקה).
 * ‎fromFile(file)‎ ← ‎{ data, trimmed }‎: התמונה חתוכה (‎data‎ — data URL, באותו סוג: PNG נשאר PNG, השאר JPG).
 */
(function (root) {
  'use strict';
  /** פיקסל של הלוגו: לא שקוף ולא לבן (גם לבן "מלוכלך" של JPG) */
  const inked = (d, p) => d[p + 3] > 24 && Math.min(d[p], d[p + 1], d[p + 2]) < 230;
  /** שוליים סביב הלוגו: 3% מהצלע הארוכה, לפחות 2 פיקסלים */
  const PAD = 0.03;

  function box(rgba, w, h) {
    const rows = new Uint32Array(h);
    const cols = new Uint32Array(w);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        if (inked(rgba, (y * w + x) * 4)) { rows[y] += 1; cols[x] += 1; }
      }
    }
    // נקודה בודדת של לכלוך לא מרחיבה את המלבן: שורה / עמודה נחשבת רק עם קצת דיו
    const minRow = Math.max(1, Math.floor(w * 0.002));
    const minCol = Math.max(1, Math.floor(h * 0.002));
    let y0 = 0; while (y0 < h && rows[y0] < minRow) y0 += 1;
    if (y0 === h) return null;
    let y1 = h - 1; while (rows[y1] < minRow) y1 -= 1;
    let x0 = 0; while (x0 < w && cols[x0] < minCol) x0 += 1;
    if (x0 === w) return null;
    let x1 = w - 1; while (cols[x1] < minCol) x1 -= 1;
    const pad = Math.max(2, Math.round(Math.max(x1 - x0, y1 - y0) * PAD));
    x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad);
    x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
    return { x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
  }

  /** האם החיתוך שווה משהו — מורידים לפחות 10% מהשטח */
  const worth = (b, w, h) => Boolean(b) && b.width * b.height < w * h * 0.9;

  async function fromBlob(blob) {
    const url = URL.createObjectURL(blob);
    try {
      const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error('לא ניתן לקרוא את התמונה')); i.src = url; });
      const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * k); const h = Math.round(img.naturalHeight * k);
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const b = box(ctx.getImageData(0, 0, w, h).data, w, h);
      const png = blob.type === 'image/png';
      if (!worth(b, w, h) && k === 1) return { data: null, trimmed: false };
      const r = worth(b, w, h) ? b : { x: 0, y: 0, width: w, height: h };
      const out = document.createElement('canvas'); out.width = r.width; out.height = r.height;
      const o = out.getContext('2d');
      if (!png) { o.fillStyle = '#fff'; o.fillRect(0, 0, r.width, r.height); }
      o.drawImage(c, r.x, r.y, r.width, r.height, 0, 0, r.width, r.height);
      return { data: png ? out.toDataURL('image/png') : out.toDataURL('image/jpeg', 0.92), trimmed: worth(b, w, h) };
    } finally { URL.revokeObjectURL(url); }
  }

  /** קובץ שנבחר ← ‎{ data, trimmed }‎; לא היה מה לחתוך — הקובץ כמו שהוא */
  async function fromFile(file) {
    const r = await fromBlob(file);
    if (r.data) return r;
    const data = await new Promise((ok, bad) => { const f = new FileReader(); f.onload = () => ok(f.result); f.onerror = () => bad(f.error); f.readAsDataURL(file); });
    return { data, trimmed: false };
  }

  const api = { box, worth, fromBlob, fromFile };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Logo = api;
}(typeof window !== 'undefined' ? window : globalThis));
