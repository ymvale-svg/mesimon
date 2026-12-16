/**
 * 🔽 סינון עמודות בכל הטבלאות (15.12.26 — "אפשר גם לסנן עמודות בכל הטבלאות"). כמו באקסל: בכל כותרת עמודה כפתור קטן ←
 * חלונית עם חיפוש חופשי ורשימת הערכים שבעמודה (לסמן / להוריד), "ניקוי".
 *
 * עובד לבד על כל ‎table.t‎ במסך (גם טבלה שנבנית מחדש אחרי רענון — ‎MutationObserver‎ על ‎#main‎), בלי לגעת בקוד של כל מסך.
 * הסינון נשמר לכל טבלה ועמודה (לפי הכותרות) עד שעוזבים את המסך — רענון של הלוח לא מאבד אותו.
 * שורה שמספר התאים שלה לא כמו הכותרות (שורת סיכום, ‎colspan‎) — לא מסוננת. עמודה בלי כותרת או עם תיבת סימון — בלי כפתור.
 * ↕️ מיון (16.12.26 — "המיון יהיה בלחיצה על כותרת העמודה"): לחיצה על הכותרת — מהקטן לגדול ↑, עוד לחיצה — מהגדול לקטן ↓,
 * ושלישית — בלי מיון. גם במקלדת (‎Enter‎ / רווח). המשפך — רק סינון.
 * מספרים (₪, פסיקים) לפי הגודל, תאריכים (‎dd.mm.yy‎) לפי הזמן, טקסט לפי הא"ב; ריק — תמיד בסוף. נשמר כמו הסינון.
 * 📌 כותרות קבועות (16.12.26 — "בגלילה העמודות יהיו מוקפאות ורק התוכן ייגלל"): שורת הכותרות (‎tr.cf-head‎) נשארת מתחת
 * לפס העליון (‎--top-h‎ — הגובה שלו, נמדד). טבלה בתוך ‎.scroll‎ שנכנסת ברוחב — ‎cf-fit‎ (בלי גלילה משלה, הכותרת נצמדת לדף);
 * טבלה רחבה מהמסך — גוללת בתוך המסגרת שלה (גובה עד סוף המסך), והכותרת נצמדת לראש המסגרת.
 * החלק בלי הדפדפן (‎match‎, ‎valueOf‎, ‎distinct‎, ‎sortKey‎, ‎compare‎) — גם ב-Node, לבדיקות.
 */
(function (root) {
  'use strict';
  const EMPTY = '(ריק)';
  const MAX_VALUES = 300;

  const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
  /** הערך של תא לרשימה: השורה הראשונה שלו (מתחת יש לפעמים פרטים קטנים) */
  const valueOf = (text) => norm(String(text ?? '').split('\n').find((l) => norm(l)) ?? '') || EMPTY;
  /** ‎f = { q, out }‎: ‎q‎ — חיפוש חופשי בכל התא; ‎out‎ — ערכים שהורדו מהרשימה */
  function match(text, f) {
    if (!f) return true;
    if (f.out && f.out.length && f.out.includes(valueOf(text))) return false;
    if (f.q && !norm(text).toLowerCase().includes(norm(f.q).toLowerCase())) return false;
    return true;
  }
  const active = (f) => Boolean(f && ((f.out && f.out.length) || norm(f.q)));
  /** הערכים השונים, לפי הסדר העברי (ריק בסוף), וכמה מכל אחד */
  function distinct(texts) {
    const n = new Map();
    for (const t of texts) { const v = valueOf(t); n.set(v, (n.get(v) ?? 0) + 1); }
    return [...n.entries()].map(([value, count]) => ({ value, count }))
      .sort((a, b) => (a.value === EMPTY) - (b.value === EMPTY) || a.value.localeCompare(b.value, 'he', { numeric: true }));
  }

  /** מפתח המיון של תא: ‎{ n }‎ — מספר / תאריך, ‎{ s }‎ — טקסט, ‎null‎ — ריק */
  function sortKey(text) {
    const v = valueOf(text);
    if (v === EMPTY) return null;
    const d = /^(\d{1,2})[./](\d{1,2})[./](\d{2}|\d{4})(?!\d)/.exec(v);
    if (d) { const y = d[3].length === 2 ? 2000 + Number(d[3]) : Number(d[3]); return { n: y * 10000 + Number(d[2]) * 100 + Number(d[1]) }; }
    const m = /^[₪$€]?\s*(-?[\d,]+(?:\.\d+)?)(?:\s|$)/.exec(v);
    if (m && /\d/.test(m[1])) return { n: Number(m[1].replace(/,/g, '')) };
    return { s: v };
  }
  /** השוואה לפי הכיוון (‎asc‎ / ‎desc‎); ריק — בסוף בשני הכיוונים; מספרים לפני טקסט */
  function compare(a, b, dir = 'asc') {
    const x = sortKey(a);
    const y = sortKey(b);
    if (!x || !y) return (!x) - (!y);
    const sign = dir === 'desc' ? -1 : 1;
    if ('n' in x && 'n' in y) return sign * (x.n - y.n);
    if ('n' in x !== 'n' in y) return 'n' in x ? -1 : 1;
    return sign * x.s.localeCompare(y.s, 'he', { numeric: true });
  }

  const nextSortOf = (cur, col) => (cur?.col !== col ? { col, dir: 'asc' } : cur.dir === 'asc' ? { col, dir: 'desc' } : null);
  const api = { match, valueOf, distinct, active, sortKey, compare, nextSort: nextSortOf, EMPTY };
  if (typeof module === 'object' && module.exports) { module.exports = api; return; }
  root.ColFilter = api;
  const doc = root.document;
  if (!doc) return;

  // ---------------------------------------------------------------- בדפדפן
  const state = new Map();   // ‎tableKey → Map(col → f)‎
  const sorts = new Map();   // ‎tableKey → { col, dir }‎
  let page = root.location.pathname;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ICON = '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 5h18l-7 8v6l-4 2v-8z"/></svg>';
  const textOf = (el) => (el.innerText ?? el.textContent ?? '');
  const headText = (th) => norm([...th.childNodes].filter((n) => !(n.classList && n.classList.contains('cf-btn'))).map((n) => n.textContent).join(' '));

  function headRow(table) {
    const r = table.tHead?.rows[0] ?? table.rows[0];
    return r && [...r.cells].every((c) => c.tagName === 'TH') ? r : null;
  }
  const bodyRows = (table, head) => [...table.rows].filter((r) => r !== head && r.parentElement !== table.tHead && r.cells.length === head.cells.length && ![...r.cells].every((c) => c.tagName === 'TH'));
  const keyOf = (table, head) => `${page}|${table.className}|${table.id}|${[...head.cells].map(headText).join('¦')}`;
  const filtersOf = (table) => { const k = table.dataset.cfKey; if (!state.has(k)) state.set(k, new Map()); return state.get(k); };

  function apply(table) {
    const head = headRow(table);
    if (!head) return;
    const fs = filtersOf(table);
    for (const r of bodyRows(table, head)) {
      const ok = [...fs.entries()].every(([col, f]) => match(textOf(r.cells[col] ?? { textContent: '' }), f));
      r.classList.toggle('cf-hide', !ok);
    }
    const so = sorts.get(table.dataset.cfKey);
    if (so) sortRows(table, head, so);
    for (const b of head.querySelectorAll('.cf-btn')) {
      const col = Number(b.dataset.col);
      b.classList.toggle('on', active(fs.get(col)));
      b.parentElement.setAttribute('aria-sort', so?.col === col ? (so.dir === 'asc' ? 'ascending' : 'descending') : 'none');
    }
  }

  /** מסדר את השורות בכל ‎tbody‎ — רק כשהסדר באמת משתנה (אחרת ה-‎MutationObserver‎ היה רץ בלי סוף). שורה אחרת (סיכום) — נשארת במקומה */
  function sortRows(table, head, so) {
    const body = new Set(bodyRows(table, head));
    for (const tb of table.tBodies) {
      const rows = [...tb.rows];
      const mine = rows.filter((r) => body.has(r));
      const sorted = mine.map((r, i) => ({ r, i, t: textOf(r.cells[so.col] ?? { textContent: '' }) }))
        .sort((a, b) => compare(a.t, b.t, so.dir) || a.i - b.i).map((x) => x.r);
      let k = 0;
      const next = rows.map((r) => (body.has(r) ? sorted[k++] : r));
      if (next.some((r, i) => r !== rows[i])) tb.append(...next);
    }
  }

  function enhance(table) {
    const head = headRow(table);
    if (!head || bodyRows(table, head).length < 2) return;
    if (!table.dataset.cfKey) table.dataset.cfKey = keyOf(table, head);
    head.classList.add('cf-head');
    fit(table);
    // הכפתורים — גם כשהטבלה נבנתה מחדש בתוך אותו אלמנט
    [...head.cells].forEach((th, col) => {
      const name = headText(th);
      if (!name || th.querySelector('.cf-btn') || th.querySelector('input, select, button')) return;
      th.insertAdjacentHTML('beforeend', `<button type="button" class="cf-btn" data-col="${col}" aria-haspopup="dialog" aria-expanded="false" title="סינון" aria-label="סינון: ${esc(name)}">${ICON}</button>`);
      th.classList.add('cf-sortable');
      th.tabIndex = 0;
      if (!th.title) th.title = 'לחיצה — מיון';
    });
    apply(table);
  }

  /** טבלה בתוך ‎.scroll‎: נכנסת ברוחב — בלי גלילה משלה (כך הכותרת נצמדת לראש הדף); רחבה — גלילה במסגרת */
  function fit(table) {
    const box = table.closest('.scroll');
    if (!box) return;
    box.classList.add('cf-box');
    const wide = table.scrollWidth > box.clientWidth + 1;
    box.classList.toggle('cf-fit', !wide);
  }
  /** הגובה של הפס העליון — הכותרות נעצרות מתחתיו */
  function topHeight() {
    const top = doc.querySelector('header.top');
    const h = top && root.getComputedStyle(top).position === 'sticky' ? Math.round(top.getBoundingClientRect().height) : 0;
    doc.documentElement.style.setProperty('--top-h', `${h}px`);
  }

  // ---------------------------------------------------------------- החלונית
  let pop = null;
  function close() {
    if (!pop) return;
    pop.btn.setAttribute('aria-expanded', 'false');
    pop.el.remove();
    const b = pop.btn;
    pop = null;
    doc.removeEventListener('pointerdown', outside, true);
    if (b.isConnected) b.focus();
  }
  const outside = (e) => { if (pop && !pop.el.contains(e.target) && e.target !== pop.btn) close(); };

  function open(btn) {
    const table = btn.closest('table');
    const head = headRow(table);
    const col = Number(btn.dataset.col);
    const fs = filtersOf(table);
    const f = fs.get(col) ?? { q: '', out: [] };
    // הערכים — מהשורות שעוברות את הסינון של שאר העמודות (כמו באקסל)
    const others = [...fs.entries()].filter(([c]) => c !== col);
    const rows = bodyRows(table, head).filter((r) => others.every(([c, g]) => match(textOf(r.cells[c]), g)));
    const all = distinct(rows.map((r) => textOf(r.cells[col])));
    const values = all.slice(0, MAX_VALUES);
    const el = doc.createElement('div');
    el.className = 'cf-pop';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', `סינון: ${headText(btn.parentElement)}`);
    el.innerHTML = `<input type="search" class="cf-q" placeholder="חיפוש בעמודה" value="${esc(f.q)}" aria-label="חיפוש בעמודה">
      <label class="cf-all"><input type="checkbox" ${f.out.length ? '' : 'checked'}> <b>הכל</b></label>
      <div class="cf-list">${values.map((v, i) => `<label><input type="checkbox" data-i="${i}" ${f.out.includes(v.value) ? '' : 'checked'}> <span>${esc(v.value)}</span> <span class="cf-n">${v.count}</span></label>`).join('')}
        ${all.length > values.length ? `<p class="cf-more">ועוד ${all.length - values.length} — לחפש למעלה</p>` : ''}</div>
      <div class="cf-acts"><button type="button" class="btn small cf-clear">ניקוי</button><button type="button" class="btn small cf-close">סגירה</button></div>`;
    doc.body.appendChild(el);
    const r = btn.getBoundingClientRect();
    const w = el.offsetWidth;
    el.style.top = `${r.bottom + root.scrollY + 4}px`;
    el.style.left = `${Math.max(8, Math.min(r.right + root.scrollX - w, root.scrollX + doc.documentElement.clientWidth - w - 8))}px`;
    btn.setAttribute('aria-expanded', 'true');
    pop = { el, btn };
    doc.addEventListener('pointerdown', outside, true);

    const boxes = () => [...el.querySelectorAll('.cf-list input')];
    const save = () => {
      const out = boxes().filter((b) => !b.checked).map((b) => values[Number(b.dataset.i)].value);
      const next = { q: el.querySelector('.cf-q').value, out };
      if (active(next)) fs.set(col, next); else fs.delete(col);
      el.querySelector('.cf-all input').checked = !out.length;
      apply(table);
    };
    el.querySelector('.cf-q').addEventListener('input', save);
    el.querySelector('.cf-list').addEventListener('change', save);
    el.querySelector('.cf-all input').addEventListener('change', (e) => { for (const b of boxes()) b.checked = e.target.checked; save(); });
    el.querySelector('.cf-clear').addEventListener('click', () => { el.querySelector('.cf-q').value = ''; for (const b of boxes()) b.checked = true; save(); });
    el.querySelector('.cf-close').addEventListener('click', close);
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } });
    el.querySelector('.cf-q').focus();
  }

  /** הכיוון הבא בלחיצה על הכותרת: בלי ← עולה ← יורד ← בלי */
  const nextSort = nextSortOf;
  function sortBy(th) {
    const table = th.closest('table');
    const col = Number(th.querySelector('.cf-btn')?.dataset.col ?? th.cellIndex);
    const n = nextSort(sorts.get(table.dataset.cfKey), col);
    if (n) sorts.set(table.dataset.cfKey, n); else sorts.delete(table.dataset.cfKey);
    close();
    apply(table);
  }
  doc.addEventListener('keydown', (e) => {
    const th = e.target.classList && e.target.classList.contains('cf-sortable') ? e.target : null;
    if (!th || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault();
    sortBy(th);
  });
  doc.addEventListener('click', (e) => {
    const b = e.target.closest && e.target.closest('.cf-btn');
    const th = !b && e.target.closest && e.target.closest('th.cf-sortable');
    if (th && !e.target.closest('a, input, select, label')) { sortBy(th); return; }
    if (!b) return;
    e.preventDefault();
    e.stopPropagation();
    const same = pop && pop.btn === b;
    close();
    if (!same) open(b);
  }, true);

  // כל טבלה חדשה / שנבנתה מחדש
  let queued = false;
  const scan = () => {
    queued = false;
    if (root.location.pathname !== page) { page = root.location.pathname; state.clear(); sorts.clear(); close(); }
    topHeight();
    for (const t of doc.querySelectorAll('table.t')) enhance(t);
  };
  const later = () => { if (!queued) { queued = true; (root.requestAnimationFrame ?? setTimeout)(scan); } };
  const start = () => { new MutationObserver(later).observe(doc.getElementById('main') ?? doc.body, { childList: true, subtree: true }); root.addEventListener('resize', later); later(); };
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
})(typeof window !== 'undefined' ? window : globalThis);
