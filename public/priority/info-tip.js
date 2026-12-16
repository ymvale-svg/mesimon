/**
 * ⓘ הסבר באייקון (16.12.26 — "בכל המקומות שיש הסבר נוסף — האייקון ⓘ במקום מלל ארוך").
 *
 * עובד לבד על כל המסכים (‎MutationObserver‎, כמו ‎col-filter.js‎), בלי לגעת בקוד של כל מסך:
 * פסקת הסבר — הפתיח של מסך (‎.chain-h p.muted‎), התיאור של חלונית (‎.panel-h > p‎), הערה (‎.hint‎), וכל אלמנט עם ‎data-info‎ —
 * מוסתרת, ובמקומה ⓘ ליד הכותרת הקרובה (ואם אין — במקום הפסקה). מעבר עכבר, מקלדת או נגיעה — ההסבר בחלונית קטנה.
 * נשארים גלויים: אזהרה (‎.note‎), כל מה שיש בו כפתור / קישור / שדה / תווית / אייקון, טקסט קצר (שורה של סטטוס),
 * ומה שמסומן ‎data-keep‎ (הודעה שהעובד צריך לראות).
 * ‎collapsible‎ — גם ב-Node, לבדיקות.
 */
(function (root) {
  'use strict';
  const MIN = 50;   // פחות מזה — שורת סטטוס, לא הסבר
  const AUTO = '.chain-h p.muted, .panel-h > p, p.hint, [data-info]';
  const LIVE = 'a, button, input, select, textarea, label, .pill, .ico, svg, img';

  /** ‎{ text, live, keep, optIn, warn }‎ ← האם להחליף ב-ⓘ */
  function collapsible({ text, live = false, keep = false, optIn = false, warn = false }) {
    if (keep || warn || live) return false;
    const t = String(text ?? '').replace(/\s+/g, ' ').trim();
    if (!t) return false;
    return optIn || t.length >= MIN;
  }

  const api = { collapsible, MIN, AUTO };
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }
  root.InfoTip = api;
  const doc = root.document;

  let n = 0;
  const host = (p) => {
    const head = p.closest('.chain-h, .panel-h');
    if (head) return head.querySelector('h1, h2, h3');
    // הכותרת הקודמת באותו אזור (חלונית, טופס, חלון)
    const box = p.closest('section, .panel, form, dialog, fieldset, aside');
    if (!box) return null;
    const hs = [...box.querySelectorAll('h1, h2, h3, legend')].filter((h) => h.compareDocumentPosition(p) & 4);
    return hs.pop() ?? null;
  };
  function enhance(p) {
    p.dataset.infoDone = '1';
    const ok = collapsible({ text: p.textContent, live: Boolean(p.querySelector(LIVE)), keep: p.hasAttribute('data-keep'),
      optIn: p.hasAttribute('data-info'), warn: p.classList.contains('note') || Boolean(p.closest('.note')) });
    if (!ok) return;
    const id = `info-src-${++n}`;
    p.id = p.id || id;
    p.hidden = true;
    p.classList.add('info-src');
    const b = doc.createElement('button');
    b.type = 'button';
    b.className = 'info-i';
    b.dataset.for = p.id;
    b.setAttribute('aria-label', 'הסבר');
    b.setAttribute('aria-expanded', 'false');
    b.textContent = 'ⓘ';
    // הסבר בתוך שורה (‎span‎) — ה-ⓘ במקומו, בסוף השורה; פסקה — ליד הכותרת הקרובה
    const h = p.tagName === 'SPAN' ? null : host(p);
    if (h && !h.querySelector('.info-i')) h.append(' ', b);
    else p.before(b);
  }

  // ---------------------------------------------------------------- החלונית
  let pop = null;
  let pinned = false;
  const hide = () => {
    if (!pop) return;
    pop.btn.setAttribute('aria-expanded', 'false');
    pop.el.remove();
    pop = null; pinned = false;
  };
  function show(b) {
    if (pop && pop.btn === b) return;
    hide();
    const src = doc.getElementById(b.dataset.for);
    if (!src) return;
    const el = doc.createElement('div');
    el.className = 'info-pop';
    el.setAttribute('role', 'tooltip');
    el.id = `${b.dataset.for}-pop`;
    el.innerHTML = src.innerHTML;
    doc.body.append(el);
    b.setAttribute('aria-expanded', 'true');
    b.setAttribute('aria-describedby', el.id);
    // מתחת לאייקון, בתוך המסך
    const r = b.getBoundingClientRect();
    const w = el.offsetWidth;
    const vw = doc.documentElement.clientWidth;
    let left = r.left + r.width / 2 - w / 2;
    left = Math.max(8, Math.min(left, vw - w - 8));
    let top = r.bottom + 6;
    if (top + el.offsetHeight > root.innerHeight - 8) top = Math.max(8, r.top - el.offsetHeight - 6);
    el.style.left = `${left}px`;
    el.style.top = `${top}px`;
    pop = { btn: b, el };
  }
  const btnOf = (e) => (e.target.closest ? e.target.closest('.info-i') : null);
  doc.addEventListener('click', (e) => {
    const b = btnOf(e);
    if (b) { e.preventDefault(); e.stopPropagation(); if (pop && pop.btn === b && pinned) hide(); else { show(b); pinned = true; } return; }
    if (pop && !pop.el.contains(e.target)) hide();
  }, true);
  doc.addEventListener('mouseover', (e) => { const b = btnOf(e); if (b && !pinned) show(b); });
  doc.addEventListener('mouseout', (e) => { const b = btnOf(e); if (b && pop && pop.btn === b && !pinned && !b.contains(e.relatedTarget)) hide(); });
  doc.addEventListener('focusin', (e) => { const b = btnOf(e); if (b) show(b); else if (!pinned) hide(); });
  doc.addEventListener('keydown', (e) => { if (e.key === 'Escape' && pop) { const b = pop.btn; hide(); b.focus(); } });
  root.addEventListener('scroll', () => { if (pop && !pinned) hide(); }, true);

  let queued = false;
  const scan = () => {
    queued = false;
    for (const p of doc.querySelectorAll(AUTO)) if (!p.dataset.infoDone) enhance(p);
    if (pop && !pop.btn.isConnected) hide();
  };
  const later = () => { if (!queued) { queued = true; (root.requestAnimationFrame ?? setTimeout)(scan); } };
  const start = () => { new MutationObserver(later).observe(doc.body, { childList: true, subtree: true }); later(); };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
})(typeof window !== 'undefined' ? window : globalThis);
