/**
 * ✍️ סריקה של חותמת ← PNG שקוף (07.12.26; הגדרות ← מורשי חתימה). רץ בדפדפן לפני ההעלאה, וגם ב-Node לבדיקות.
 *
 * ‎clean(rgba, width, height)‎ ← ‎{ data, width, height }‎ (RGBA): הרקע הלבן שקוף, הדיו בצבע אחיד כהה (שקיפות לפי עוצמת הדיו), וחיתוך
 * לטקסט. לכלוך של הסורק יורד: נקודות קטנות, קווים ופסים (רחבים ונמוכים), כתמים גדולים בהרבה מאות, ומה שמימין לסוף השורה השנייה
 * (ח.פ.). אותו אלגוריתם שפירק את דף החותמות של הנהלת החשבונות.
 */
(function (root) {
  'use strict';
  const INK = [20, 24, 40];

  function components(mask, w, h) {
    const lab = new Int32Array(w * h);
    const out = [];
    const stack = new Int32Array(w * h);
    for (let p = 0; p < w * h; p += 1) {
      if (!mask[p] || lab[p]) continue;
      const id = out.length + 1;
      let sp = 0;
      stack[sp++] = p;
      lab[p] = id;
      const c = { id, area: 0, x0: w, y0: h, x1: 0, y1: 0 };
      while (sp) {
        const q = stack[--sp];
        const x = q % w;
        const y = (q - x) / w;
        c.area += 1;
        if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x; if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
        for (let dy = -1; dy <= 1; dy += 1) {
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx; const ny = y + dy;
            if (nx < 0 || ny < 0 || nx >= w || ny >= h) continue;
            const n = ny * w + nx;
            if (mask[n] && !lab[n]) { lab[n] = id; stack[sp++] = n; }
          }
        }
      }
      out.push(c);
    }
    return { lab, list: out };
  }

  const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

  function clean(rgba, w, h) {
    // שקיפות לפי עוצמת הדיו; פיקסל שקוף בקלט — כאילו לבן
    const alpha = new Float32Array(w * h);
    for (let p = 0; p < w * h; p += 1) {
      const a = rgba[p * 4 + 3] / 255;
      const g = ((rgba[p * 4] + rgba[p * 4 + 1] + rgba[p * 4 + 2]) / 3) * a + 255 * (1 - a);
      const v = Math.min(1, Math.max(0, (235 - g) / 145));
      alpha[p] = v < 0.12 ? 0 : v;
    }
    const mask = new Uint8Array(w * h);
    for (let p = 0; p < w * h; p += 1) mask[p] = alpha[p] > 0.35 ? 1 : 0;
    const { lab, list } = components(mask, w, h);
    const real = list.filter((c) => c.area >= 20);
    const medH = median(real.map((c) => c.y1 - c.y0 + 1));
    // גודל אות רגילה — רק מה שבגובה של אות (בלי נקודות וגרשיים)
    const med = median(real.filter((c) => c.y1 - c.y0 + 1 >= 0.7 * medH).map((c) => c.area));
    const solid = (c) => {
      const cw = c.x1 - c.x0 + 1; const ch = c.y1 - c.y0 + 1;
      return c.area > 3 * med || (cw > 2.2 * ch && (c.area / (cw * ch) > 0.2 || ch < 10));
    };
    let letters = list.filter((c) => c.area >= 0.2 * med && c.y1 - c.y0 + 1 >= 0.5 * medH && !solid(c));
    const cy = (c) => (c.y0 + c.y1) / 2;
    letters = letters.filter((c) => letters.filter((o) => o !== c && Math.abs(cy(o) - cy(c)) < 1.2 * medH).length >= 2);
    let box;
    const keep = new Uint8Array(list.length + 1);
    if (letters.length) {
      box = { x0: Math.min(...letters.map((c) => c.x0)), x1: Math.max(...letters.map((c) => c.x1)), y0: Math.min(...letters.map((c) => c.y0)), y1: Math.max(...letters.map((c) => c.y1)) };
      for (const c of list) {
        const cx = (c.x0 + c.x1) / 2;
        if (c.area >= 12 && !solid(c) && cx >= box.x0 - 6 && cx <= box.x1 + 6 && cy(c) >= box.y0 - 6 && cy(c) <= box.y1 + 6) keep[c.id] = 1;
      }
    } else {
      // לא זוהו שורות — כל מה שאינו נקודה
      for (const c of list) if (c.area >= 12) keep[c.id] = 1;
      const kept = list.filter((c) => keep[c.id]);
      if (!kept.length) return null;
      box = { x0: Math.min(...kept.map((c) => c.x0)), x1: Math.max(...kept.map((c) => c.x1)), y0: Math.min(...kept.map((c) => c.y0)), y1: Math.max(...kept.map((c) => c.y1)) };
    }
    // השורה השנייה (ח.פ.): מה שמימין לסוף שלה — לכלוך
    const mid = (box.y0 + box.y1) / 2;
    const low = letters.filter((c) => cy(c) > mid);
    const cut = low.length ? Math.max(...low.map((c) => c.x1)) + 8 : w;
    // לכלוך מימין לסוף השורה השנייה — רק מה שאינו אות (שורה עקומה — האותיות שלה נשארות)
    const isLetter = new Uint8Array(list.length + 1);
    for (const c of letters) isLetter[c.id] = 1;
    const drop = new Uint8Array(list.length + 1);
    for (const c of list) if (!isLetter[c.id] && cy(c) > mid && c.x0 > cut) drop[c.id] = 1;
    // השוליים הרכים של אות שנשמרה — עד 2 פיקסלים ממנה
    const near = new Uint8Array(w * h);
    for (let y = 0; y < h; y += 1) {
      for (let x = 0; x < w; x += 1) {
        const id = lab[y * w + x];
        if (!id || !keep[id] || drop[id]) continue;
        for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) {
          const nx = x + dx; const ny = y + dy;
          if (nx >= 0 && ny >= 0 && nx < w && ny < h) near[ny * w + nx] = 1;
        }
      }
    }
    const x0 = Math.max(box.x0 - 10, 0); const y0 = Math.max(box.y0 - 10, 0);
    const x1 = Math.min(box.x1 + 11, w); const y1 = Math.min(box.y1 + 11, h);
    const ow = x1 - x0; const oh = y1 - y0;
    const data = new Uint8ClampedArray(ow * oh * 4);
    for (let y = 0; y < oh; y += 1) {
      for (let x = 0; x < ow; x += 1) {
        const p = (y + y0) * w + (x + x0);
        const o = (y * ow + x) * 4;
        data[o] = INK[0]; data[o + 1] = INK[1]; data[o + 2] = INK[2];
        data[o + 3] = near[p] ? Math.round(alpha[p] * 255) : 0;
      }
    }
    return { data, width: ow, height: oh };
  }

  /** בדפדפן: קובץ תמונה ← ‎data:image/png‎ שקוף (גדול מ-1600 פיקסלים — מוקטן קודם) */
  async function fromFile(file) {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise((ok, bad) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => bad(new Error('לא ניתן לקרוא את התמונה')); i.src = url; });
      const k = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.round(img.naturalWidth * k); const h = Math.round(img.naturalHeight * k);
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0, w, h);
      const r = clean(ctx.getImageData(0, 0, w, h).data, w, h);
      if (!r) throw new Error('לא נמצאה חותמת בתמונה');
      const out = document.createElement('canvas'); out.width = r.width; out.height = r.height;
      out.getContext('2d').putImageData(new ImageData(r.data, r.width, r.height), 0, 0);
      return out.toDataURL('image/png');
    } finally { URL.revokeObjectURL(url); }
  }

  const api = { clean, fromFile };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Stamp = api;
}(typeof window !== 'undefined' ? window : globalThis));
