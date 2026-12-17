'use strict';
/**
 * משימון פריוריטי — תוכנה נפרדת בתוך משימון (‎/priority‎). לא טוען שום קוד של האתר הראשי.
 * האפיון: "אפיון — משימון פריוריטי (דשבורד).md".
 *
 * מסכים: הבית (‎/priority‎) · עבודה על פעולה (‎/priority/receipt‎ וכו' — התור, טור המיילים והגרירה)
 *        · הגדרות (‎/priority/settings‎) · הרשאות (‎/priority/access‎). הגדרות והרשאות — מנהלי מערכת.
 */
(() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const main = $('#main');
  /** שם המשתמש בכותרת — גלולה עם עיגול ראשי תיבות (לפי Button with username של Origin UI ב-21st.dev). */
  const initials = (name) => String(name ?? '').trim().split(/\s+/).slice(0, 2).map((w) => w[0] ?? '').join('');
  const userChip = (name) => `<span class="user-chip"><span class="user-av" aria-hidden="true">${esc(initials(name))}</span><span class="user-n">${esc(name)}</span></span>`;
  /** אלמנט "טוען" גרפי (טבעת מסתובבת + כיתוב). small — בתוך פאנל. */
  // ⏳ טבעת עם אחוזים ו"עוד כ-N שניות" (10.12.26) — לפעולה שהזמן שלה ידוע בערך: ההערכה — הממוצע של הפעמים הקודמות בדפדפן
  // (‎localStorage‎, לפי ‎kind‎). עד שמסתיים — לכל היותר 95%; בסוף — 100% ונסגר.
  const progressRing = (label) => `<div class="pring" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" aria-label="${esc(label)}">
      <svg viewBox="0 0 64 64" aria-hidden="true"><circle class="pring-bg" cx="32" cy="32" r="28"/><circle class="pring-fg" cx="32" cy="32" r="28" pathLength="100" stroke-dasharray="100" stroke-dashoffset="100"/></svg>
      <b class="pring-n num">0%</b><span class="pring-t">${esc(label)}…</span><span class="pring-eta muted small" aria-live="polite"></span></div>`;
  const RING_KEY = 'mesimon.ringMs';
  const ringAvg = (kind, dflt = 8000) => { try { return JSON.parse(localStorage.getItem(RING_KEY) || '{}')[kind] || dflt; } catch { return dflt; } };
  const ringLearn = (kind, ms) => { try { const all = JSON.parse(localStorage.getItem(RING_KEY) || '{}'); all[kind] = Math.round(all[kind] ? all[kind] * 0.6 + ms * 0.4 : ms); localStorage.setItem(RING_KEY, JSON.stringify(all)); } catch { /* מצב פרטי */ } };
  /** מפעיל את הטבעת שב-‎box‎; מחזיר ‎stop(ok)‎ — ‎ok‎: מסתיים ב-100% (ונלמד הזמן), אחרת נעצר */
  function runRing(box, kind) {
    const est = ringAvg(kind);
    const t0 = Date.now();
    const el = box.querySelector('.pring');
    const paint = (pct) => {
      if (!el) return;
      el.setAttribute('aria-valuenow', String(pct));
      el.querySelector('.pring-fg').setAttribute('stroke-dashoffset', String(100 - pct));
      el.querySelector('.pring-n').textContent = `${pct}%`;
    };
    const tick = () => {
      const ms = Date.now() - t0;
      // עד ההערכה — ליניארי עד 90%; אחריה מתקרב ל-95% לאט
      const pct = ms < est ? Math.round((ms / est) * 90) : Math.min(95, 90 + Math.round(5 * (1 - Math.exp(-(ms - est) / est))));
      paint(pct);
      const left = Math.ceil((est - ms) / 1000);
      const eta = el?.querySelector('.pring-eta');
      if (eta) eta.textContent = left > 1 ? `עוד כ-${left} שניות` : 'עוד רגע…';
    };
    tick();
    const timer = setInterval(tick, 200);
    return (ok) => {
      clearInterval(timer);
      if (!ok) return Promise.resolve();
      ringLearn(kind, Date.now() - t0);
      paint(100);
      return new Promise((res) => setTimeout(res, 180));
    };
  }
  const letterPre = new Map();
  let letterWatchT = null;
  const LETTER_WATCH_MS = 20000;   // 🚦 מעקב אחרי הוראות שנשלחו לחתימה — טיימר אחד לכל המסך
  const loading = (small = false) => `<div class="loader${small ? ' sm' : ''}" role="status" aria-live="polite"><span class="loader-ring" aria-hidden="true"><i></i><i></i><i></i><i></i></span><span class="loader-t">טוען…</span></div>`;

  async function api(method, url, body) {
    const opts = { method, credentials: 'same-origin', headers: {} };
    if (body !== undefined) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const res = await fetch(url, opts);
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!res.ok) { const e = new Error(data?.error ?? `שגיאה ${res.status}`); e.status = res.status; e.data = data; throw e; }
    return data;
  }

  let toastTimer = null;
  function toast(text, bad = false) {
    const t = $('#toast');
    t.className = bad ? 'toast bad' : 'toast'; t.textContent = text;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.textContent = ''; }, bad ? 6000 : 3500);
  }

  const ICONS = {
    demand: '<path d="M9 4h6a1 1 0 0 1 1 1v1H8V5a1 1 0 0 1 1-1z"/><path d="M8 6H6a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V7a1 1 0 0 0-1-1h-2"/><path d="M9 12h6M9 16h4"/>',
    order: '<path d="M3 4h2l2.4 11.2a1 1 0 0 0 1 .8h8.9a1 1 0 0 0 1-.8L20 8H6.2"/><circle cx="9" cy="20" r="1.3"/><circle cx="17" cy="20" r="1.3"/>',
    receipt: '<path d="M21 8l-9-5-9 5 9 5 9-5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
    partial: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    invoice: '<path d="M6 2h9l5 5v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z"/><path d="M14 2v6h6M9 13h6M9 17h6"/>',
    income: '<rect x="2" y="6" width="20" height="12" rx="2"/><circle cx="12" cy="12" r="2.5"/><path d="M6 10v4M18 10v4"/>',
    payments: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/><path d="M12 12.5v5M10.2 13.6c0-.7.8-1.1 1.8-1.1s1.8.4 1.8 1.1-.8 1-1.8 1.2-1.8.5-1.8 1.2.8 1.1 1.8 1.1 1.8-.4 1.8-1.1"/>',
    pricelist: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1.5"/>',
    contract: '<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 17c1.5-2 2.5-2 3.5 0s2 2 3.5 0"/>',
    deal: '<path d="M12 2v20M17 6H9.5a3 3 0 0 0 0 6h5a3 3 0 0 1 0 6H6"/>',
    doc: '<path d="M6 2h9l5 5v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z"/><path d="M14 2v6h6M9 15l2 2 4-4"/>'
  };
  const UI = {
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    chevD: '<path d="m6 9 6 6 6-6"/>',
    lock: '<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    bot: '<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01M9 17h6"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
    upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
    clip: '<path d="m21 11-8.5 8.5a5 5 0 0 1-7-7L14 4a3.5 3.5 0 0 1 5 5l-8.5 8.5a2 2 0 0 1-3-3L15 7"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    ext: '<path d="M14 4h6v6M20 4l-9 9"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    chevL: '<path d="m15 18-6-6 6-6"/>',
    chevR: '<path d="m9 18 6-6-6-6"/>',
    refresh: '<path d="M21 12a9 9 0 1 1-2.6-6.4L21 8"/><path d="M21 3v5h-5"/>',
    download: '<path d="M12 4v12M7 11l5 5 5-5"/><path d="M4 20h16"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
    calendar: '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    home: '<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/><path d="m9 12 2 2 4-4"/>',
    // 🎨 סבב עיצוב 02.12.26: אייקונים לכפתורי לוח התשלומים
    invoice: '<path d="M6 2h9l5 5v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z"/><path d="M14 2v6h6M9 13h6M9 17h6"/>',
    transfer: '<path d="M4 8h14M14 4l4 4-4 4"/><path d="M20 16H6M10 12l-4 4 4 4"/>',
    // 🔁 הוראת קבע (16.12.26) — "repeat" של Lucide (סט האייקונים של רכיבי 21st.dev)
    standing: '<path d="m17 2 4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="m7 22-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/>',
    cheque: '<rect x="2" y="6" width="20" height="12" rx="2"/><path d="M6 14c1.5-2 2.5-2 3.5 0s2 2 3.5 0M15 10h3"/>',
    page: '<path d="M6 2h9l5 5v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1z"/><path d="M14 2v6h6M9 12h6M9 16h6M9 20h3"/>',
    undo: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
    // 🎨 הגדרות (02.12.26): אייקון לכל אזור
    chart: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>',
    plug: '<path d="M9 2v6M15 2v6"/><path d="M6 8h12v4a6 6 0 0 1-12 0z"/><path d="M12 18v4"/>',
    building: '<rect x="4" y="3" width="16" height="18" rx="1"/><path d="M9 7h2M13 7h2M9 11h2M13 11h2M9 15h2M13 15h2M10 21v-3h4v3"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    cart: '<path d="M3 4h2l2.4 11.2a1 1 0 0 0 1 .8h8.9a1 1 0 0 0 1-.8L20 8H6.2"/><circle cx="9" cy="20" r="1.3"/><circle cx="17" cy="20" r="1.3"/>',
    users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7M21.5 20a6.5 6.5 0 0 0-4-6"/>',
    sliders: '<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M20 18h0"/><circle cx="16" cy="6" r="2"/><circle cx="10" cy="12" r="2"/><circle cx="18" cy="18" r="2"/>',
    history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
    play: '<path d="M17 4v16L4 12z"/>',   // מימין לשמאל — "קדימה" פונה שמאלה
    save: '<path d="M5 3h11l3 3v14a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1z"/><path d="M8 3v5h7V3M8 21v-7h8v7"/>'
  };
  /*
   * שם קובץ בעמוד מימין לשמאל: "תעודת משלוח 881.jpg" הוצג "jpg.881 תעודת משלוח". החלק האחרון, כשהוא מתחיל באנגלית או
   * בספרה, נבודד ככיוון שמאל-ימין (‎<bdi dir="ltr">‎) — והשם נקרא כמו שנכתב.
   */
  const LTR_TAIL = /(^|\s)([A-Za-z0-9][^\s<]*\.[A-Za-z0-9]{2,5})(?=$|\s|[,.;:!?)])/g;
  const fname = (name) => esc(name).replace(LTR_TAIL, '$1<bdi dir="ltr">$2</bdi>');
  const ui = (k) => `<svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${UI[k]}</svg>`;
  const icon = (k) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[k] ?? ''}</svg>`;
  const SUB = {
    demand: 'רשימה מהשטח ← דרישה לחתימה',
    order: 'דרישה מאושרת ← השוואת מחירונים ← הזמנות',
    receipt: 'תעודת משלוח ← השוואה להזמנה ← GR',
    partial: 'חוזה ← כתב הכמויות שנוצל ← לתשלום',
    invoice: 'חשבונית ← משיכת GR ← פערים',
    income: 'שובר ← דירה ובניין ← קבלה',
    payments: 'קבלות סחורה · חשבונות חלקיים · חשבונות עסקה ← ה-15'
  };
  // סדר הבנייה (הוחלט 11.11.26): קודם מה שעובד, אחר כך חשבון חלקי, חשבונית ספק, קבלה, והזמנות רכש בסוף
  const NEXT = { partial: 1, invoice: 2, income: 3, order: 4 };

  const ROLE = { superadmin: 'אדמין על', admin: 'מנהל מערכת', executive: 'הנהלה', manager: 'מנהל מחלקה', employee: 'עובד' };
  let me = null;
  const workDocs = () => me.docs.filter((d) => d.allowed && !d.report);

  // ---------------------------------------------------------------- ניווט
  const ROUTES = { '': home, settings, access, pricelist, payments, approvals, projects };
  const routeOf = () => location.pathname.replace(/^\/priority\/?/, '').split('/')[0];
  const subOf = () => location.pathname.replace(/^\/priority\/?/, '').split('/')[1] ?? '';
  function go(path) { history.pushState(null, '', path); render(); }
  document.addEventListener('click', (e) => {
    const a = e.target.closest('a[data-nav]');
    if (!a || e.metaKey || e.ctrlKey) return;
    e.preventDefault(); go(a.getAttribute('href'));
  });
  window.addEventListener('popstate', render);

  function header() {
    const r = routeOf();
    // מי שאין לו אף מסמך לקליטה (רק מה שהעביר לתשלום) — בית ("ממתין לאישורך") ו"התשלומים שלי"
    const tabs = workDocs().length || me.admin
      ? [['/priority', 'בית', '', ui('home')], ['/priority/payments', 'תשלומים', 'payments', icon('payments')]]
      : [['/priority', 'בית', '', ui('home')], ['/priority/payments', 'התשלומים שלי', 'payments', icon('payments')]];
    if (me.pricelist !== null && me.pricelist !== undefined) tabs.push(['/priority/pricelist', 'מחירונים', 'pricelist', icon('pricelist')]);
    // הרשאות, סוגי אישורים ופרויקטים — בתוך "הגדרות" (בכרטסת שלה, 06.12.26)
    if (me.admin) tabs.push(['/priority/settings', 'הגדרות', 'settings', ui('settings')]);
    const tabKey = SETTINGS_ROUTES.has(r) ? 'settings' : r;
    $('#tabs').innerHTML = tabs.map(([href, label, key, ic]) => `<a href="${href}" data-nav ${tabKey === key ? 'aria-current="page"' : ''}>${ic}<span>${label}</span></a>`).join('');
    $('#tabs').querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    $('#who').innerHTML = `${me.connected ? '' : '<span class="pill p-warn">החיבור לפריוריטי לא הוגדר</span>'} ${userChip(me.name)}<a href="/" class="back-btn" title="חזרה למשימון"><span class="back-btn-ar" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg></span><span class="back-btn-t"><img src="/icons/icon-192.png" alt="" width="18" height="18">משימון</span></a>`;
  }

  async function render() {
    try {
      me = await api('GET', '/api/priority/me');
    } catch (e) {
      if (e.status === 401) { main.innerHTML = '<div class="note">צריך להתחבר למשימון קודם. <a href="/">להתחברות</a>, ואחר כך לחזור לכאן.</div>'; return; }
      main.innerHTML = `<div class="note">${esc(e.message)}</div>`; return;
    }
    header();
    const r = routeOf();
    const docRoute = me.docs.find((d) => d.key === r && !d.report);
    const view = docRoute ? () => workspace(docRoute) : ROUTES[r] ?? home;
    if ((view === settings || view === access || view === approvals || view === projects) && !me.admin) { main.innerHTML = '<div class="note">רק מנהלי מערכת נכנסים למסך הזה.</div>'; return; }
    main.classList.remove('wide', 'full'); main.classList.remove('wide-set');
    main.innerHTML = loading();
    if (SETTINGS_ROUTES.has(r)) { settingsShell(r); $('#set-body').innerHTML = loading(); }
    try { await view(); } catch (e) { pane().innerHTML = `<div class="note">${esc(e.message)}</div>`; }
    if (r === 'settings') showSetting(subOf());
  }

  // ---------------------------------------------------------------- ⚙️ הגדרות: כרטסת קבועה מימין (06.12.26)
  // לפי Settings sidebar מ-21st.dev: קבוצות, סמל לכל פריט, הפריט הפתוח מודגש. ההגדרות עצמן — במסך אחד (שמירה אחת),
  // והכרטסת מראה רק את החלק שנבחר. הרשאות, סוגי אישורים ופרויקטים — מסכים משלהם, באותה מסגרת.
  const SETTINGS_ROUTES = new Set(['settings', 'access', 'approvals', 'projects']);
  const SETTINGS_NAV = [
    ['פריוריטי', [['usage', 'צריכת טרנזקציות', 'chart'], ['connection', 'חיבור לפריוריטי', 'plug'], ['companies', 'חברות', 'building'], ['defaults', 'ברירות מחדל לקליטה', 'sliders']]],
    ['רכש ותשלומים', [['purchase', 'רכש — מק"טים לבנייה', 'cart'], ['paid', 'תשלומים — מי מקבל "שולם"', 'users'], ['signers', 'מורשי חתימה — הוראות העברה', 'transfer'], ['closing', 'התאמות ספקים', 'mail'], ['invoice-box', 'תיבת חשבוניות', 'invoice']]],
    ['גישה ואישורים', [['/access', 'הרשאות', 'shield'], ['/approvals', 'סוגי אישורים', 'check'], ['/projects', 'פרויקטים ומנהלים', 'home']]],
    ['מעקב', [['log', 'יומן שינויים', 'history'], ['finance-log', 'יומן פעולות כספיות', 'history']]],
  ];
  const pane = () => $('#set-body') ?? main;
  const setHref = (k) => (k.startsWith('/') ? `/priority${k}` : `/priority/settings/${k}`);
  function settingsShell(r) {
    main.classList.add('wide-set');
    main.innerHTML = `<div class="set-shell"><nav class="set-rail" aria-label="הגדרות">
        <div class="set-rail-h">${ui('settings')}<span>הגדרות</span></div>
        ${SETTINGS_NAV.map(([g, items]) => `<div class="set-grp"><div class="set-grp-h">${g}</div>${items.map(([k, label, ic]) => `<a href="${setHref(k)}" data-set-nav="${k}" class="set-item">${ui(ic)}<span>${label}</span></a>`).join('')}</div>`).join('')}
      </nav><div class="set-body" id="set-body"></div></div>`;
    markSetting(r === 'settings' ? (subOf() || 'usage') : `/${r}`);
  }
  function markSetting(k) {
    for (const a of main.querySelectorAll('[data-set-nav]')) {
      if (a.dataset.setNav === k) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    }
    main.querySelector('.set-item[aria-current]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }
  /** במסך ההגדרות — מראה רק את החלק שנבחר (השאר נשאר בדף, כדי ש"שמירה" תשמור הכול). */
  function showSetting(k) {
    const secs = [...main.querySelectorAll('[data-set]')];
    if (!secs.length) return;
    const key = secs.some((x) => x.dataset.set === k) ? k : secs[0].dataset.set;
    for (const x of secs) x.hidden = x.dataset.set !== key;
    markSetting(key);
  }
  main.addEventListener('click', (e) => {
    const a = e.target.closest('[data-set-nav]');
    if (!a || e.metaKey || e.ctrlKey) return;
    e.preventDefault();
    const k = a.dataset.setNav;
    // בתוך מסך ההגדרות — בלי לטעון מחדש (שינויים שלא נשמרו נשארים)
    if (!k.startsWith('/') && routeOf() === 'settings') { history.pushState(null, '', setHref(k)); showSetting(k); $('#set-body').scrollTo?.(0, 0); window.scrollTo(0, 0); return; }
    go(setHref(k));
  });

  // ---------------------------------------------------------------- בית
  async function home() {
    const cos = me.allCompanies ? 'כל החברות' : me.companies.map((c) => c.name).join(' · ') || 'אף חברה';
    const [q, inbox, waiting] = await Promise.all([api('GET', '/api/priority/docs'), api('GET', '/api/priority/inbox'),
      api('GET', '/api/priority/waiting').catch(() => ({ items: [], at: null }))]);
    const fromMail = (k) => inbox.items.filter((m) => m.guess === k || (k === 'receipt' && m.guess === 'invoice')).length;
    main.innerHTML = `
      <div class="greet"><h1>שלום, ${esc(me.name)}</h1><p>החברות שלך: ${esc(cos)}${inbox.items.length ? ` · <b>${inbox.items.length}</b> מסמכים חדשים במייל` : ''}</p></div>
      <div id="waiting"></div>
      <div class="tiles">${me.docs.map((d) => {
        if (d.report) {
          // 💰 דוח: מורשה — הכל בחברות שלו; כל עובד אחר — מה שהוא יזם
          return `<a class="tile" href="/priority/${d.key}" data-nav><span class="ic">${icon(d.key)}</span><h2>${esc(d.label)}</h2><span class="sub">${SUB[d.key] ?? ''}</span>
            <span class="foot">${me.payments === 'all' ? '<span class="pill p-ok">כל מה שמחכה לתשלום</span>' : '<span class="pill p-brand">מה שיזמת</span>'}</span></a>`;
        }
        const status = !d.allowed ? '<span class="pill p-mute">אין לך הרשאה</span>'
          : d.ready ? '<span class="pill p-ok">עובד דרך הבוט</span>'
            : `<span class="pill p-mute">איסוף בלבד · ${NEXT[d.key]} בתור לבנייה</span>`;
        const n = q.counts[d.key] ?? 0;
        const m = d.allowed ? fromMail(d.key) : 0;
        const counts = d.allowed ? `<span class="count num">${n}<small>בתור</small></span>${m ? `<span class="pill p-warn">${m} במייל</span>` : ''}` : '';
        const body = `<span class="ic">${icon(d.key)}</span><h2>${esc(d.label)}</h2><span class="sub">${SUB[d.key] ?? ''}</span><span class="foot">${counts}${status}</span>`;
        return d.allowed ? `<a class="tile" href="/priority/${d.key}" data-nav>${body}</a>` : `<div class="tile off">${body}</div>`;
      }).join('')}${me.pricelist !== null && me.pricelist !== undefined ? `<a class="tile" href="/priority/pricelist" data-nav>
          <span class="ic">${icon('pricelist')}</span><h2>פריטים למחירון</h2><span class="sub">הזמנה סופית ← פריטים שאינם במחירון הספק ← למחירון</span>
          <span class="foot"><span class="count num">${me.pricelist}<small>מחכים</small></span><span class="pill p-ok">גם בבוט</span></span></a>` : ''}</div>
      <p class="note">לחצו על פעולה: בצד שמאל המיילים שהגיעו אליכם עם חשבונית או תעודת משלוח, ואפשר לגרור לשם קבצים. דרישת רכש וקבלת סחורה — המסמך נשלח לבוט, והשיחה ממשיכה בוואטסאפ.</p>`;
    Waiting.mount($('#waiting'), waiting);
  }

  // ---------------------------------------------------------------- ✍️ ממתין לאישורך (בראש הבית)
  // האפיון: "אפיון — מסך אישורים במשימון פריוריטי.md". אין שום דבר שממתין — האזור לא קיים בכלל.
  const Waiting = (() => {
    const ALT = '__alt';
    // ‎tab‎ — שתי לשוניות שוות (הוחלט 01.12.26): ‎mine‎ ממתין לאישורי · ‎sent‎ שלחתי לאישור. ‎null‎ — עוד לא נבחרה (הראשונה שיש בה משהו)
    let box = null, data = { items: [], at: null }, filter = 'all', opened = null, sentState = 'all', tab = null;
    // 📤 ששלחתי (01.12.26): 🟠 ממתין · 🟢 אושר (חשבון חלקי ועסקה — עד שמשולם; השאר — עד סוף החודש) · 🔴 נדחה (החודש, ומי דחה)
    const STATE = { wait: ['ממתין', 'p-warn'], ok: ['אושר', 'p-ok'], bad: ['נדחה', 'p-bad'] };
    const stateOf = (w) => w.state ?? 'wait';
    const dmy = (iso) => (iso ? new Date(iso).toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit' }) : '');
    const PAY = { open: 'ממתין לתשלום', invoiced: 'בחשבונית', gone: 'בטיפול', none: 'עוד לא ברשימת התשלומים' };
    const sentWhat = (w) => {
      const st = stateOf(w);
      if (st === 'wait') return w.waitingFor ? `ממתין ל<b>${esc(w.waitingFor)}</b>` : 'אין חותם ידוע';
      const who = w.decidedBy ? ` ע״י <b>${esc(w.decidedBy)}</b>` : '';
      if (st === 'bad') return `נדחה ב-${esc(dmy(w.decidedAt))}${who}`;
      const pay = w.pay ? `<span class="sub">תשלום: ${esc(PAY[w.pay.stage] ?? 'בטיפול')}${w.pay.payDay && w.pay.stage === 'open' ? ` — ${esc(dmy(w.pay.payDay))}` : ''}</span>` : '';
      return `אושר ב-${esc(dmy(w.decidedAt))}${who}${pay}`;
    };
    const statePill = (w) => `<span class="pill ${STATE[stateOf(w)][1]}"><span class="sdot"></span>${STATE[stateOf(w)][0]}</span>`;
    const money = (n) => (n === null || n === undefined ? '' : `₪ ${Math.round(n).toLocaleString('he-IL')}`);
    const ago = (iso) => {
      if (!iso) return '';
      const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
      return m < 1 ? 'עודכן עכשיו' : m < 60 ? `עודכן לפני ${m} דק׳` : `עודכן ב-${new Date(iso).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}`;
    };
    const age = (w) => `<span class="pill ${w.level === 'late' ? 'p-bad' : w.level === 'warn' ? 'p-warn' : 'p-mute'}">${w.days === 0 ? 'היום' : w.days === 1 ? 'יום אחד' : `${w.days} ימים`}</span>`;
    // 🏗️ בפרויקט שהוא מנהל — מישהו אחר הכין (03.12.26)
    const typeCell = (w) => `<span class="wt"><span class="wt-ic">${icon(w.icon)}</span><span>${esc(w.type)}${w.isNew ? ' <span class="pill p-brand">חדש</span>' : ''}${w.altFor ? `<span class="alt">כמחליף של ${esc(w.altFor)}</span>` : ''}${w.viaProject ? `<span class="alt via-proj">${ui('building')} בפרויקט שלך${w.owner ? ` · הכין: ${esc(w.owner)}` : ''}</span>` : ''}</span></span>`;
    // מסמך שכבר הוכרע (‎id‎ שלילי — מההיסטוריה) — אין מה לבדוק כשחוזרים מפריוריטי
    // 📤 ששלחתי שאושר — בלי כפתור (הוחלט 01.12.26): אין מה לעשות בו. נדחה — עם כפתור, לתקן ולשלוח שוב
    // בטבלה (‎compact‎) — אייקון בלבד, עם שם מלא לקוראי מסך ובריחוף; בכרטיס בטלפון — עם הכיתוב (סבב עיצוב 02.12.26)
    const openBtn = (w, compact = false) => (w.role === 'sent' && stateOf(w) === 'ok' ? '' : `<a class="btn prio small wo${compact ? ' icon-only' : ''}" href="${esc(w.link)}" target="_blank" rel="noopener"${w.id > 0 ? ` data-open="${w.id}"` : ''}${compact ? ' title="פתיחה בפריוריטי"' : ''}>${compact ? '' : 'פתיחה בפריוריטי '}${ui('ext')}<span class="sr-only">${compact ? 'פתיחה בפריוריטי' : ''} — ${esc(w.type)} ${esc(w.docno)}</span></a>`);
    const sumOf = (w) => money(w.amount) || '—';

    function draw() {
      if (!box) return;
      // "ממתין לאישורי": "הכל" והמונה — רק מה שהעובד הוא החותם בו; כמחליף — בכפתור "כמחליף" (הוחלט 24.11.26).
      // "שלחתי לאישור" — לשונית משלה, עם מצב בצבע (הוחלט 01.12.26)
      const items = data.items.filter((w) => (w.role ?? (w.altFor ? 'alt' : 'sign')) === 'sign');
      const alt = data.items.filter((w) => (w.role ?? (w.altFor ? 'alt' : 'sign')) === 'alt');
      const sent = data.items.filter((w) => w.role === 'sent');
      if (!items.length && !alt.length && !sent.length) { box.innerHTML = ''; return; }
      const types = [...new Set(items.map((w) => w.type))];
      if (filter === ALT ? !alt.length : (filter !== 'all' && !types.includes(filter))) filter = 'all';
      if (tab === null) tab = items.length || alt.length || !sent.length ? 'mine' : 'sent';
      const ORDER = { wait: 0, bad: 1, ok: 2 };
      const sentShown = sent.filter((w) => sentState === 'all' || stateOf(w) === sentState)
        .sort((a, b) => ORDER[stateOf(a)] - ORDER[stateOf(b)] || (b.days - a.days));
      const isSent = tab === 'sent';
      const shown = isSent ? sentShown : filter === ALT ? alt : items.filter((w) => filter === 'all' || w.type === filter);
      const tabBtn = (k, label, n) => `<button type="button" role="tab" class="seg-t" data-t="${k}" aria-selected="${tab === k}">${label} <span class="cnt num">${n}</span></button>`;
      const cnt = (k) => sent.filter((w) => stateOf(w) === k).length;
      const sbtn = (k, label, cls) => `<button class="sbtn" data-s="${k}" aria-pressed="${sentState === k}">${cls ? `<span class="pill ${cls}"><span class="sdot"></span>${label}</span>` : label} <b class="num">${k === 'all' ? sent.length : cnt(k)}</b></button>`;
      box.innerHTML = `<section class="appr" aria-labelledby="appr-h">
        <div class="appr-head"><h2 id="appr-h">אישורים בפריוריטי</h2>
          <span class="fresh"><span id="appr-at">${esc(ago(data.at))}</span> <button class="btn small icon-only" id="appr-refresh" aria-label="רענון" title="רענון">${ui('refresh')}</button></span></div>
        <div class="seg" role="tablist" aria-label="אישורים">${tabBtn('mine', 'ממתין לאישורי', items.length)}${tabBtn('sent', 'שלחתי לאישור', sent.length)}</div>
        ${!isSent && (types.length > 1 || alt.length) ? `<div class="chips" role="group" aria-label="סינון לפי סוג"><button class="chip" data-f="all" aria-pressed="${filter === 'all'}">הכל <b class="num">${items.length}</b></button>${types.length > 1 ? types.map((t) => `<button class="chip" data-f="${esc(t)}" aria-pressed="${filter === t}">${esc(t)} <b class="num">${items.filter((w) => w.type === t).length}</b></button>`).join('') : ''}${alt.length ? `<button class="chip chip-alt" data-f="${ALT}" aria-pressed="${filter === ALT}">כמחליף <b class="num">${alt.length}</b></button>` : ''}</div>` : ''}
        ${isSent ? `<div class="sent-sum" role="group" aria-label="סינון לפי מצב">${sbtn('all', 'הכל')}${sbtn('wait', 'ממתין', 'p-warn')}${sbtn('ok', 'אושר', 'p-ok')}${sbtn('bad', 'נדחה', 'p-bad')}</div>
          <p class="muted appr-none" data-info>מה ששלחת לאישור (וכל מה שבפרויקטים שאתה מנהל): מה שממתין עכשיו, מה שנדחה החודש, ומה שאושר — חשבון חלקי וחשבון עסקה עד שמשולמים, השאר עד סוף החודש.</p>` : ''}
        ${shown.length ? '' : `<p class="muted appr-none">${isSent ? (sent.length ? 'אין מסמכים במצב הזה.' : 'אין מסמכים ששלחת לאישור.') : 'אין מסמכים שממתינים לחתימה שלך.'}</p>`}
        <div class="scroll appr-wide"${shown.length ? '' : ' hidden'}><table class="t appr-t">
          ${isSent ? '<thead><tr><th>מצב</th><th>סוג</th><th>מספר</th><th>חברה ופרויקט</th><th>ספק / קבלן</th><th>סכום</th><th>פרטים</th><th><span class="sr-only">פתיחה</span></th></tr></thead>'
            : '<thead><tr><th>סוג</th><th>מספר</th><th>חברה ופרויקט</th><th>ספק / קבלן</th><th>סכום</th><th>הוגש ע״י</th><th>ממתין</th><th><span class="sr-only">פתיחה</span></th></tr></thead>'}
          <tbody>${shown.map((w) => (w.done ? `<tr class="appr-done"><td colspan="8">${ui('check')} ${esc(w.done)}</td></tr>` : isSent ? `<tr class="st-${stateOf(w)}">
            <td>${statePill(w)}</td><td>${typeCell(w)}</td><td class="ltr num">${esc(w.docno)}</td>
            <td>${esc(w.companyName)}${w.project ? `<span class="sub">${esc(w.project)}</span>` : ''}</td>
            <td class="wrap">${esc(w.party || '—')}</td><td class="num">${sumOf(w)}</td>
            <td class="wrap">${sentWhat(w)}${stateOf(w) === 'wait' ? ` · ${age(w)}` : ''}</td><td>${openBtn(w, true)}</td></tr>` : `<tr>
            <td>${typeCell(w)}</td><td class="ltr num">${esc(w.docno)}</td>
            <td>${esc(w.companyName)}${w.project ? `<span class="sub">${esc(w.project)}</span>` : ''}</td>
            <td class="wrap">${esc(w.party || '—')}</td><td class="num">${sumOf(w)}</td><td>${esc(w.owner || '—')}</td><td>${age(w)}</td><td>${openBtn(w, true)}</td></tr>`)).join('')}</tbody></table></div>
        <div class="appr-cards"${shown.length ? '' : ' hidden'}>${shown.map((w) => (w.done ? `<div class="appr-card appr-done">${ui('check')} ${esc(w.done)}</div>` : `<div class="appr-card${isSent ? ` st-${stateOf(w)}` : ''}">
            <div class="r1">${typeCell(w)}${isSent ? statePill(w) : age(w)}</div>
            <div class="r2"><span class="ltr num">${esc(w.docno)}</span><span>${esc(w.companyName)}</span></div>
            <div class="r2"><span>${esc(w.party || w.project || '—')}</span><span class="num">${sumOf(w)}</span></div>
            ${isSent ? `<div class="r2"><span>${sentWhat(w)}</span></div>` : ''}
            ${openBtn(w)}</div>`)).join('')}</div>
      </section>`;
    }

    async function refresh(btn) {
      // כפתור אייקון: מסתובב בזמן הרענון (במקום להחליף את הכיתוב)
      if (btn) { btn.disabled = true; btn.classList.add('spin'); btn.setAttribute('aria-label', 'מעדכן…'); }
      try { data = await api('POST', '/api/priority/waiting/refresh'); draw(); toast('עודכן מפריוריטי'); }
      catch (e) { toast(e.message, true); if (btn) { btn.disabled = false; btn.classList.remove('spin'); btn.setAttribute('aria-label', 'רענון'); } }
    }

    /** העובד חזר מפריוריטי — בדיקה של המסמך שפתח */
    async function back() {
      if (document.visibilityState !== 'visible' || !opened || !box?.isConnected) return;
      const id = opened; opened = null;
      try {
        const r = await api('GET', `/api/priority/waiting/${id}/check`);
        if (!r.gone) return;
        const w = data.items.find((x) => x.id === id);
        if (!w) return;
        w.done = r.next ? `${w.docno} — עבר ל${r.next}` : `${w.docno} — ${r.status || 'כבר לא ממתין לך'}`;
        draw();
        setTimeout(() => { data.items = data.items.filter((x) => x.id !== id); draw(); }, 2500);
      } catch { /* בסבב הבא */ }
    }
    document.addEventListener('visibilitychange', back);
    window.addEventListener('focus', back);

    function mount(el, d) {
      box = el; data = d ?? { items: [], at: null };
      draw();
      el.addEventListener('click', (e) => {
        const tb = e.target.closest('[data-t]');
        if (tb) { tab = tb.dataset.t; draw(); box.querySelector(`[data-t="${CSS.escape(tab)}"]`)?.focus(); return; }
        const sb = e.target.closest('[data-s]');
        if (sb) { sentState = sb.dataset.s; draw(); box.querySelector(`[data-s="${CSS.escape(sentState)}"]`)?.focus(); return; }
        const f = e.target.closest('[data-f]');
        if (f) { filter = f.dataset.f; draw(); box.querySelector(`[data-f="${CSS.escape(filter)}"]`)?.focus(); return; }
        const o = e.target.closest('[data-open]');
        if (o) { opened = Number(o.dataset.open); return; }
        const b = e.target.closest('#appr-refresh');
        if (b) refresh(b);
      });
    }
    return { mount };
  })();

  // ---------------------------------------------------------------- עבודה על פעולה: התור, המיילים והגרירה
  const fmtAt = (iso) => {
    const d = new Date(iso);
    const today = new Date().toDateString() === d.toDateString();
    return today ? d.toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' }) : d.toLocaleDateString('he-IL', { day: '2-digit', month: '2-digit' });
  };
  const STAGE_CLS = { new: 'p-warn', bot: 'p-brand', draft: 'p-warn', waiting: 'p-brand', done: 'p-ok', cancelled: 'p-mute', rejected: 'p-mute' };
  const readAsDataUrl = (f) => new Promise((resolve, reject) => { const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(r.error); r.readAsDataURL(f); });

  async function workspace(d) {
    const label = (k) => me.docs.find((x) => x.key === k)?.label ?? k;
    const allowed = (k) => Boolean(me.docs.find((x) => x.key === k)?.allowed);
    if (!d.allowed) { main.innerHTML = '<div class="note">אין לך הרשאה לפעולה הזו. פנו למנהל המערכת.</div>'; return; }
    let items = [];
    let mails = [];
    let selected = null;
    let confirmDel = null;   // ui-ux-pro-max: פעולה הרסנית — לחיצה שנייה לאישור (קובץ שהועלה נמחק)
    let previewTicket = 0;
    let previewUrl = null;
    let desk = null;         // המצב של המנוע (‎/api/priority/desk/<flow>‎) — אותו מנוע כמו בבוט
    let deskBusy = false;
    /*
     * "המערכת קוראת" — כמו "מקליד…" בוואטסאפ: בועה עם נקודות שזזות, השלב שהמערכת בו, פס התקדמות,
     * וקו סריקה שרץ על המסמך. השלבים — הסדר שבו המנוע עובד באמת; הזמנים — הערכה (המנוע לא מדווח באמצע).
     */
    const BUSY = {
      read: ['פותח את המסמך', 'קורא את השורות, הכמויות והמחירים', 'מזהה את החברה ואת הספק', 'מחפש הזמנה פתוחה בפריוריטי', 'משווה את השורות להזמנה', 'מכין את הסיכום'],
      attach: ['קורא את הקובץ', 'בודק אם הוא שייך לקליטה הזו', 'מצרף'],
      answer: ['מעבד את התשובה', 'מעדכן את הקליטה']
    };
    let busyKind = 'answer';
    let busyStep = 0;
    let busyTimer = null;
    let busyStarted = 0;
    function busyOn(kind) {
      busyKind = kind; busyStep = 0; busyStarted = Date.now();
      clearInterval(busyTimer);
      busyTimer = setInterval(() => {
        if (busyStep < BUSY[busyKind].length - 1) busyStep += 1;
        paintBusy();
      }, kind === 'read' ? 3500 : 2500);
      $('#preview')?.classList.toggle('scanning', kind !== 'answer');
    }
    function busyOff() {
      clearInterval(busyTimer); busyTimer = null;
      $('#preview')?.classList.remove('scanning');
    }
    const busyHtml = () => {
      const steps = BUSY[busyKind];
      const sec = Math.round((Date.now() - busyStarted) / 1000);
      return `<div class="typing" aria-hidden="true"><i></i><i></i><i></i></div>
        <p class="busy-step">${esc(steps[busyStep])}…</p>
        <ol class="busy-steps">${steps.map((t, i) => `<li class="${i < busyStep ? 'done' : i === busyStep ? 'now' : ''}">${esc(t)}</li>`).join('')}</ol>
        <div class="busy-bar"><span style="width:${Math.min(95, Math.round(((busyStep + 1) / steps.length) * 100))}%"></span></div>
        ${sec >= 20 ? `<p class="hint" data-keep>${sec} שניות — מסמך ארוך לוקח קצת יותר. אפשר להמשיך לעבוד במסך.</p>` : ''}`;
    };
    function paintBusy() {
      const b = $('#busy-bubble');
      if (b) b.innerHTML = busyHtml();
    }
    let deskConflict = null; // קליטה אחרת פתוחה — מה לעשות איתה

    main.classList.add('wide');
    main.innerHTML = `
      <div class="ws">
        <nav class="rail" aria-label="פעולות">
          <a href="/priority" data-nav title="בית" aria-label="בית">${'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/></svg>'}</a>
          ${me.docs.filter((x) => x.allowed).map((x) => `<a href="/priority/${x.key}" data-nav title="${esc(x.label)}" aria-label="${esc(x.label)}" ${x.key === d.key ? 'aria-current="page"' : ''}>${icon(x.key)}</a>`).join('')}
        </nav>
        <section class="center">
          <div class="ctx"><div><h1>${esc(d.label)}</h1><span class="muted" id="ws-meta"></span></div>
            ${d.ready ? `<span class="ctx-note ctx-hint">"להתחיל כאן" — עובדים על המסמך במסך · "לבוט" — ממשיכים בוואטסאפ</span>` : `<span class="pill p-mute ctx-note">איסוף בלבד — הקליטה תיבנה בהמשך (${NEXT[d.key]} בתור)</span>`}</div>
          <div class="split" id="split">
            <div class="queue" id="queue"></div>
            ${d.ready ? '<section class="desk" id="desk" aria-label="עבודה על המסמך" hidden></section>' : ''}
            <div class="preview" id="preview"><p class="muted">בחרו מסמך מהתור כדי לראות אותו כאן.</p></div>
          </div>
        </section>
        <aside class="inbox">
          <button type="button" class="drop" id="drop" aria-describedby="drop-hint">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/></svg>
            <b>גררו לכאן PDF או תמונה</b><span id="drop-hint">או לחצו לבחירת קובץ · עד 15MB</span><span class="prog" id="drop-prog"></span>
          </button>
          <input type="file" id="file-in" accept="application/pdf,image/*" multiple hidden>
          <div class="drop-choice" id="drop-choice" hidden></div>
          <div class="inbox-h"><h2>מהמייל שלך</h2><span class="pill p-warn num" id="mail-n"></span></div>
          <div class="mails" id="mails"></div>
        </aside>
      </div>`;

    function drawQueue() {
      $('#ws-meta').textContent = items.length ? `${items.length} מסמכים בתור` : '';
      $('#queue').innerHTML = items.length ? items.map((x) => `
        <article class="qcard${selected === x.id ? ' sel' : ''}" data-id="${x.id}">
          <button class="qmain" data-view="${x.id}">
            <span class="qt"><b>${esc(x.supplier || x.fromName || x.filename)}</b><span class="pill ${STAGE_CLS[x.stage] ?? 'p-mute'}">${esc(x.stageLabel)}</span></span>
            <span class="qs">${ui(x.source === 'mail' ? 'mail' : 'upload')} ${fname(x.filename)}</span>
            <span class="qs muted">${x.docno ? `<b class="ltr-inline">${esc(x.docno)}</b> · ` : ''}${x.source === 'mail' ? esc(x.subject || x.fromEmail) : x.source === 'whatsapp' ? 'נפתח בוואטסאפ' : 'הועלה במסך'} · ${fmtAt(x.at)}</span>
          </button>
          <span class="qa">
            ${d.ready && !deskBusy && ['new', 'bot'].includes(x.stage) && desk?.openDocId !== x.id ? `<button type="button" class="btn small pri" data-start="${x.id}" aria-label="להתחיל כאן: ${esc(x.filename)}">${ui('play')}<span>להתחיל כאן</span></button>` : ''}
            ${d.ready && x.stage === 'new' ? `<button type="button" class="btn small" data-bot="${x.id}" aria-label="לשלוח לבוט: ${esc(x.filename)}">${ui('bot')} לבוט</button>` : ''}
            ${['new', 'bot'].includes(x.stage) ? (confirmDel === x.id
              ? `<button type="button" class="btn small confirm" data-del="${x.id}">${x.source === 'upload' ? 'למחוק?' : 'להוציא?'}</button>`
              : `<button type="button" class="btn small" data-del="${x.id}" aria-label="הוצאה מהתור: ${esc(x.filename)}">${ui('x')}</button>`) : ''}
          </span>
        </article>`).join('')
        : '<p class="muted empty">התור ריק. קחו מסמך מהמייל, או גררו קובץ לאזור שבצד.</p>';
    }

    function drawMails() {
      $('#mail-n').textContent = mails.length || '';
      $('#mails').innerHTML = mails.length ? mails.map((m) => {
        const who = `<span class="sr-only"> — ${esc(m.supplier || m.fromName || m.fromEmail)}, ${esc(m.filename)}</span>`;
        const btns = [`<button type="button" class="btn small pri" data-take="${m.id}" data-doc="${d.key}">${ui('plus')}<span>${esc(d.label)}</span>${who}</button>`];
        if (m.guess !== d.key && allowed(m.guess)) btns.push(`<button type="button" class="btn small" data-take="${m.id}" data-doc="${m.guess}">${esc(label(m.guess))}${who}</button>`);
        btns.push(`<button type="button" class="btn small" data-dismiss="${m.id}">${ui('x')}<span>לא רלוונטי</span>${who}</button>`);
        return `<div class="mail">
          <span class="mfrom"><b>${esc(m.supplier || m.fromName || m.fromEmail)}</b><time>${fmtAt(m.at)}</time></span>
          <span class="msubj">${esc(m.subject)}</span>
          <span class="matt">${ui('clip')} ${fname(m.filename)} <span class="pill ${m.guess === d.key ? 'p-brand' : 'p-mute'}">${esc(m.kindLabel)} · נראה כמו ${esc(label(m.guess))}</span></span>
          <span class="mbtns">${btns.join('')}</span>
        </div>`;
      }).join('') : '<p class="muted empty">אין מיילים חדשים עם חשבונית או תעודת משלוח. מה שסריקת המייל מזהה יופיע כאן.</p>';
    }

    function preview(id) {
      selected = id;
      const x = items.find((i) => i.id === id);
      drawQueue();
      if (!x) { $('#preview').innerHTML = '<p class="muted">בחרו מסמך מהתור כדי לראות אותו כאן.</p>'; return; }
      const src = `/api/priority/docs/${x.id}/file`;
      if (!x.filename) { $('#preview').innerHTML = '<p class="muted">למסמך הזה אין קובץ במשימון — הוא נפתח ישר בוואטסאפ.</p>'; return; }
      $('#preview').innerHTML = `<div class="pv-h"><span>${fname(x.filename)}</span><a class="pv-open" href="${src}" target="_blank" rel="noopener">${ui('ext')}<span>פתיחה בחלון</span><span class="sr-only"> (חלון חדש)</span></a></div><p class="muted" aria-busy="true">טוען את המסמך…</p>`;
      // טעינה קודם: קובץ שלא ירד (Gmail) — הודעה ברורה, לא שגיאה גולמית בתוך המסגרת
      const ticket = (previewTicket = (previewTicket || 0) + 1);
      fetch(src, { credentials: 'same-origin' }).then(async (r) => {
        if (ticket !== previewTicket) return;
        if (!r.ok) { const j = await r.json().catch(() => null); throw new Error(j?.error ?? `שגיאה ${r.status}`); }
        const url = URL.createObjectURL(await r.blob());
        if (ticket !== previewTicket) return URL.revokeObjectURL(url);
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        previewUrl = url;
        $('#preview').lastElementChild.outerHTML = /^image\//.test(x.mime) ? `<img src="${url}" alt="${esc(x.filename)}">` : `<iframe src="${url}" title="${esc(x.filename)}"></iframe>`;
      }).catch((e) => { if (ticket === previewTicket) $('#preview').lastElementChild.outerHTML = `<p class="note" role="alert">לא הצלחתי להציג את הקובץ: ${esc(e.message)}</p>`; });
    }

    // ---------------- עבודה על המסמך מתוך המסך
    const fmtWa = (t) => esc(t).replace(LTR_TAIL, '$1<bdi dir="ltr">$2</bdi>').replace(/\*([^*\n]+)\*/g, '<b>$1</b>').replace(/(^|\s)_([^_\n]+)_(?=\s|$)/g, '$1<i>$2</i>').replace(/~([^~\n]+)~/g, '<s>$1</s>').replace(/\n/g, '<br>');
    const num = (v) => (v === null || v === undefined || v === '' ? '' : Number(v).toLocaleString('he-IL', { maximumFractionDigits: 2 }));
    const talkHtml = (messages) => messages.map((m) => `<li class="msg ${m.from}">${m.texts.map((t) => `<p>${fmtWa(t)}</p>`).join('')}${(m.files ?? []).map((f) => `<a class="msg-file" href="/api/priority/desk/file/${encodeURIComponent(f.id)}" target="_blank" rel="noopener">${ui('clip')} ${fname(f.caption || f.name)}</a>`).join('')}</li>`).join('');
    function drawDesk() {
      const box = $('#desk');
      if (!box) return;
      // מה מוצג: קליטה פתוחה, שאלה על קליטה אחרת, או שיחה של מסמך לקריאה בלבד (הסתיימה / מסמך אחר מהתור)
      const readOnly = Boolean(desk && desk.readOnly && !deskBusy);
      const show = Boolean(desk?.active || deskConflict || deskBusy || (readOnly && (desk.messages?.length || desk.doc)));
      $('#split').classList.toggle('desk-on', show);
      box.hidden = !show;
      if (box.hidden) return;
      if (readOnly && !deskConflict) {
        const n = desk.next;
        const doc = desk.doc;
        const status = desk.ended
          ? '<span class="pill p-mute">השיחה הסתיימה — לקריאה בלבד</span>'
          : '<span class="pill p-mute">לקריאה בלבד</span>';
        const empty = !desk.messages?.length
          ? (doc?.source === 'whatsapp' ? '<p class="muted">המסמך הזה נקלט בוואטסאפ — השיחה שמורה ביומן הבוט.</p>'
            : doc?.stage === 'new' ? `<p class="muted">המסמך עוד לא התחיל.</p><button type="button" class="btn pri" data-start="${doc.id}">${ui('play')}<span>להתחיל כאן</span></button>`
              : doc?.stage === 'bot' ? '<p class="muted">המסמך נשלח לבוט — השיחה בוואטסאפ.</p>' : '<p class="muted">אין שיחה שמורה למסמך הזה.</p>')
          : '';
        box.innerHTML = `<div class="desk-h">${status}${doc?.docno ? `<span class="pill p-brand ltr-inline">${esc(doc.docno)}</span>` : ''}</div>
          ${empty}
          ${desk.messages?.length ? `<ol class="talk ro" id="talk" aria-label="השיחה על המסמך">${talkHtml(desk.messages)}</ol>` : ''}
          ${desk.openDocId && desk.openDocId !== desk.docId ? `<button type="button" class="btn" data-view-doc="${desk.openDocId}">חזרה למסמך שבעבודה</button>` : ''}
          ${n ? `<div class="desk-done"><p class="muted">${esc(d.label)} הבאה בתור:</p>
            <div class="next-doc"><b>${esc(n.supplier || n.fromName || n.filename)}</b><span class="muted">${fname(n.filename)}${n.pages ? ` · ${n.pages + 1} עמודים` : ''}</span></div>
            <button type="button" class="btn pri" data-start="${n.id}">${ui('play')}<span>להתחיל את המסמך הבא</span></button></div>` : ''}`;
        const talk = $('#talk'); if (talk) talk.scrollTop = talk.scrollHeight;
        return;
      }
      if (deskConflict) {
        const o = deskConflict.open;
        box.innerHTML = `<div class="desk-conflict" role="alert"><b>יש ${esc(d.label)} פתוחה</b>
          <p>${esc(o?.stepLabel ?? '')}${o?.supplier?.name ? ` · ${esc(o.supplier.name)}` : ''}${o?.docno ? ` · ${esc(o.docno)}` : ''} — התחילה בוואטסאפ או ממסמך אחר.</p>
          <div class="row-actions"><button type="button" class="btn pri" data-continue>להמשיך אותה כאן</button>
          <button type="button" class="btn" data-force="${deskConflict.id}">לבטל אותה ולהתחיל את זו</button></div></div>`;
        return;
      }
      const v = desk.view ?? { stepLabel: '', lines: [] };
      const field = (k, val, cls = '') => (val ? `<div class="field ${cls}"><span class="fl">${k}</span><span class="fv">${val}</span></div>` : '');
      const company = v.company ? `${esc(v.company.name)}${v.company.test ? ' <span class="pill p-warn">סביבת בדיקה</span>' : ''}` : '';
      const fields = d.key === 'receipt'
        ? [field('מסמך', esc([v.docType, v.docNumber].filter(Boolean).join(' '))), field('תאריך', esc(v.date)), field('חברה', company), field('ספק', v.supplier ? `${esc(v.supplier.name)}${v.supplier.guess ? ' <span class="pill p-warn">מהמסמך — לא אושר</span>' : ''}` : ''),
           field('הזמנה', esc(v.order), 'ltr-f'), field('פרויקט', esc(v.project)), field('מחסן', esc(v.warehouse), 'ltr-f'), field('תנאי תשלום', esc(v.pay)), field('GR בפריוריטי', esc(v.docno), 'ltr-f strong')]
        : [field('חברה', company), field('תאריך', esc(v.date)), field('פרויקט', esc(v.project)), field('מחסן', esc(v.warehouse), 'ltr-f'), field('דרישה בפריוריטי', esc(v.docno), 'ltr-f strong')];
      // עריכה ישירה: כל שינוי נשלח למנוע כפקודה מדויקת ("שורה 2 כמות 100") — אותו מסלול כמו תיקון מוקלד
      const ed = v.editable && !deskBusy ? v.editable : null;
      const qtyCell = (l) => (ed?.qty
        ? `<input class="cell-in num" type="number" inputmode="decimal" min="0" step="any" value="${esc(l.qty)}" data-orig="${esc(l.qty)}" data-cell="qty" data-line="${l.n}" aria-label="כמות — שורה ${l.n}: ${esc(l.description)}"> <span class="unit">${esc(l.unit ?? '')}</span>`
        : `${num(l.qty)} ${esc(l.unit ?? '')}`);
      const desCell = (l) => (ed?.description
        ? `<input class="cell-in" type="text" maxlength="120" value="${esc(l.description)}" data-orig="${esc(l.description)}" data-cell="des" data-line="${l.n}" aria-label="תיאור — שורה ${l.n}">`
        : esc(l.description));
      const delCell = (l) => (ed?.remove
        ? `<td><button type="button" class="btn small${confirmLine === l.n ? ' confirm' : ''}" data-del-line="${l.n}" aria-label="הסרת שורה ${l.n}: ${esc(l.description)}">${confirmLine === l.n ? 'להסיר?' : ui('x')}</button></td>` : '');
      // 📋 דרישת רכש: רשימה נפתחת בכל שורה — האפשרויות מהקטלוג, ובסוף "שלח לרכש לבנייה" (נשלח למנוע: "שורה 2 מק"ט …")
      const pick = d.key === 'demand' && v.choose && !deskBusy;
      const partCell = (l) => {
        if (!pick) return l.build ? '<span class="pill p-mute">לבנייה ברכש</span>' : l.open ? '' : `<span class="ltr-inline">${esc(l.part ?? '')}</span>`;
        const cur = l.build ? '__build' : l.open ? '' : l.part;
        const opts = [l.open ? '<option value="" selected disabled>— לבחור —</option>' : '',
          ...(l.choices ?? []).map((c) => `<option value="${esc(c.code)}"${c.code === cur ? ' selected' : ''}>${esc(c.des)} (${esc(c.code)})</option>`),
          `<option value="__build"${cur === '__build' ? ' selected' : ''}>${esc(v.buildLabel ?? 'שלח לרכש לבנייה')}</option>`];
        return `<select class="cell-in pick-in" data-pick="${l.n}" data-orig="${esc(cur)}" aria-label="פריט מהקטלוג — שורה ${l.n}: ${esc(l.description)}">${opts.join('')}</select>`;
      };
      const lines = v.lines?.length ? `${ed ? `<p class="hint">אפשר לתקן כמות או תיאור ישירות בטבלה — Enter שומר, Esc מחזיר.${pick ? ' בעמודת המק"ט — לבחור פריט מהקטלוג או לשלוח לרכש לבנייה; אפשר גם לחזור ולשנות.' : ''}</p>` : ''}<div class="scroll"><table class="t lines"><thead><tr><th>#</th><th>פריט</th><th>כמות</th>${d.key === 'receipt' ? '<th>מחיר</th>' : '<th>מק"ט</th>'}${ed?.remove ? '<th><span class="sr-only">הסרה</span></th>' : ''}</tr></thead><tbody>
        ${v.lines.map((l) => `<tr${l.unclear || l.open ? ' class="unclear"' : ''}><td class="num">${l.n}</td><td class="wrap">${desCell(l)}${l.unclear ? ' <span class="pill p-warn">לא ברור</span>' : ''}${l.open ? ' <span class="pill p-warn">לבחור</span>' : ''}</td><td class="num qty">${qtyCell(l)}</td><td class="${d.key === 'receipt' ? 'num' : 'pick'}">${d.key === 'receipt' ? num(l.price) : partCell(l)}</td>${delCell(l)}</tr>`).join('')}
        </tbody></table></div>` : '';
      const totals = v.totals && v.totals.total !== null ? `<p class="totals num">לפני מע"מ ${num(v.totals.beforeVat)} · מע"מ ${num(v.totals.vat)} · <b>סה"כ ${num(v.totals.total)} ₪</b></p>` : '';
      const last = [...desk.messages].reverse().find((m) => m.from === 'bot');
      box.innerHTML = `
        <div class="desk-h"><span class="pill p-brand">${esc(v.stepLabel)}</span>${v.paused ? '<span class="pill p-warn">מושהה</span>' : ''}</div>
        <div class="fields">${fields.join('')}</div>
        ${lines}${totals}
        ${v.canAttach ? `<div class="attach">
          <button type="button" class="btn small" id="attach-btn" ${deskBusy ? 'disabled' : ''}>${ui('clip')} ${d.key === 'receipt' ? 'צירוף נספח' : 'עוד דף לרשימה'}</button>
          <span class="muted">${v.attachments ? (d.key === 'receipt' ? (v.attachments === 1 ? 'נספח אחד צורף' : `${v.attachments} נספחים צורפו`) : (v.attachments === 1 ? 'קובץ אחד' : `${v.attachments} קבצים`)) : (d.key === 'receipt' ? 'תמונות של הסחורה, דף נוסף — אפשר גם לגרור לכאן' : 'דף נוסף של הרשימה — אפשר גם לגרור לכאן')}</span>
          <input type="file" id="attach-in" accept="application/pdf,image/*" multiple hidden>
        </div>` : ''}
        <ol class="talk" id="talk" aria-label="השיחה עם המערכת">
          ${talkHtml(desk.messages)}
          ${deskBusy ? `<li class="msg bot busy" id="busy-bubble">${busyHtml()}</li>` : ''}
        </ol>
        <form class="say" id="say-form">
          ${last?.buttons?.length ? `<div class="answers" role="group" aria-label="תשובות מהירות">${last.buttons.map((b) => `<button type="button" class="btn ${/✅/.test(b) ? 'pri' : ''}" data-say="${esc(b)}">${esc(b)}</button>`).join('')}</div>` : ''}
          <div class="say-row"><label class="sr-only" for="say-in">תשובה או תיקון</label>
            <input id="say-in" autocomplete="off" placeholder="לענות או לתקן בשפה חופשית: ״מלט קיבלתי רק 100״, ״ספק אחר: …״" ${deskBusy ? 'disabled' : ''}>
            <button type="submit" class="btn pri" ${deskBusy ? 'disabled' : ''}>שליחה</button></div>
          <p class="sr-only" id="desk-busy" role="status">${deskBusy ? (busyKind === 'read' ? 'המערכת קוראת את המסמך' : 'המערכת עובדת על זה') : ''}</p>
        </form>`;
      const talk = $('#talk'); talk.scrollTop = talk.scrollHeight;
      // אחרי ציור מחדש — המקלדת חוזרת לתא שנערך
      if (refocus) { box.querySelector(refocus)?.focus(); refocus = null; }
    }

    let confirmLine = null;
    let refocus = null;
    function commitCell(el) {
      const line = Number(el.dataset.line);
      const val = el.value.trim();
      if (val === String(el.dataset.orig) || deskBusy) return;
      // Enter ו-change יורים שניהם — שליחה אחת בלבד
      const orig = el.dataset.orig;
      el.dataset.orig = val;
      if (el.dataset.cell === 'qty') {
        const q = Number(val);
        if (!val || !Number.isFinite(q) || q < 0) { el.value = orig; el.dataset.orig = orig; toast('כמות לא תקינה', true); return; }
        refocus = `[data-cell="qty"][data-line="${line}"]`;
        deskSend(`שורה ${line} כמות ${q}`);
      } else {
        if (!val) { el.value = orig; el.dataset.orig = orig; return; }
        refocus = `[data-cell="des"][data-line="${line}"]`;
        deskSend(`שורה ${line} תיאור: ${val.replace(/[;\n]+/g, ' ')}`);
      }
    }

    function commitPick(el) {
      const line = Number(el.dataset.pick);
      const val = el.value;
      if (!val || val === el.dataset.orig || deskBusy) return;
      el.dataset.orig = val;
      refocus = `[data-pick="${line}"]`;
      deskSend(val === '__build' ? `שורה ${line} לבנייה` : `שורה ${line} מק"ט ${val}`);
    }

    /** ‎docId‎ — השיחה של מסמך מסוים מהתור; בלי — המסמך שבעבודה */
    async function deskLoad(docId = null) {
      if (!d.ready) return;
      try { desk = await api('GET', `/api/priority/desk/${d.key}${docId ? `?doc=${docId}` : ''}`); } catch { desk = null; }
      drawDesk();
    }

    async function deskSend(text) {
      if (deskBusy || !text) return;
      deskBusy = true; busyOn('answer');
      desk.messages = [...desk.messages, { from: 'user', texts: [text] }];
      drawDesk();
      try { desk = await api('POST', `/api/priority/desk/${d.key}/say`, { text }); } catch (e) { toast(e.message, true); if (e.status === 409) await deskLoad(); }
      deskBusy = false; busyOff();
      drawDesk();
      $('#say-in')?.focus();
      load();
    }

    async function deskStart(id, force = false) {
      if (deskBusy) return;
      deskBusy = true; deskConflict = null; busyOn('read');
      const name = items.find((i) => i.id === id)?.filename ?? 'מסמך';
      desk = { active: true, docId: id, openDocId: id, messages: [{ from: 'user', texts: [`${d.key === 'receipt' ? 'קבלת סחורה' : 'דרישת רכש'}: ${name}`] }], view: { stepLabel: 'קריאת המסמך', lines: [] } };
      drawDesk(); drawQueue();
      try {
        desk = await api('POST', '/api/priority/desk/start', { id, force });
      } catch (e) {
        if (e.status === 409) { deskConflict = { id, open: e.data?.open }; desk = null; } else { toast(e.message, true); desk = null; }
      }
      deskBusy = false; busyOff();
      drawDesk(); load();
    }

    async function load() {
      const [q, inbox] = await Promise.all([api('GET', `/api/priority/docs?doc=${d.key}`), api('GET', '/api/priority/inbox')]);
      items = q.items;
      // המיילים: קודם מה שנראה כמו הפעולה הזו
      mails = inbox.items.sort((a, b) => Number(b.guess === d.key) - Number(a.guess === d.key));
      drawQueue(); drawMails();
    }

    // ---------------- כמה קבצים: נספח לקליטה הפתוחה, מסמך חדש, או מסמך אחד של כמה עמודים
    let pendingFiles = null;
    function askDrop(files) {
      pendingFiles = files;
      const open = desk?.active;
      const many = files.length > 1;
      const opts = open
        ? [['attach', d.key === 'receipt' ? 'נספח לקליטה הזו' : 'דף נוסף לרשימה הזו'], ['new', many ? 'מסמכים חדשים לתור' : 'מסמך חדש לתור']]
        : [['one', 'מסמך אחד (כמה עמודים)'], ['each', 'כל קובץ מסמך נפרד']];
      $('#drop-choice').innerHTML = `<p><b>${files.length === 1 ? esc(files[0].name) : `${files.length} קבצים`}</b> — מה לעשות?</p>
        <div class="row-actions" role="group" aria-label="מה לעשות בקבצים">${opts.map(([k, l], i) => `<button type="button" class="btn small${i === 0 ? ' pri' : ''}" data-drop="${k}">${esc(l)}</button>`).join('')}
        <button type="button" class="btn small" data-drop="cancel">ביטול</button></div>`;
      $('#drop-choice').hidden = false;
      $('#drop-choice').querySelector('[data-drop]')?.focus();
    }
    async function dropChoice(k) {
      const files = pendingFiles ?? [];
      pendingFiles = null;
      $('#drop-choice').hidden = true;
      if (k === 'attach') return attachFiles(files);
      if (k === 'one') return uploadOneDoc(files);
      if (k === 'new' || k === 'each') return uploadFiles(files);
    }
    async function attachFiles(files) {
      for (const f of files) {
        if (deskBusy) break;
        deskBusy = true; busyOn('attach'); drawDesk();
        try {
          const data = await readAsDataUrl(f);
          desk = await api('POST', `/api/priority/desk/${d.key}/file`, { filename: f.name, mime: f.type, data, attach: true });
        } catch (e) { toast(`${f.name}: ${e.message}`, true); }
        deskBusy = false; busyOff(); drawDesk();
      }
      load();
    }
    async function uploadOneDoc(files) {
      const dz = $('#drop');
      dz.setAttribute('aria-busy', 'true');
      try {
        $('#drop-prog').textContent = `מעלה עמוד 1 מתוך ${files.length}…`;
        const first = await api('POST', '/api/priority/docs', { doc: d.key, filename: files[0].name, mime: files[0].type, data: await readAsDataUrl(files[0]) });
        for (let i = 1; i < files.length; i++) {
          $('#drop-prog').textContent = `מעלה עמוד ${i + 1} מתוך ${files.length}…`;
          await api('POST', `/api/priority/docs/${first.doc.id}/pages`, { filename: files[i].name, mime: files[i].type, data: await readAsDataUrl(files[i]) });
        }
        await load(); preview(first.doc.id);
        toast(`נוסף לתור: מסמך אחד, ${files.length} עמודים`);
      } catch (e) { toast(e.message, true); }
      dz.removeAttribute('aria-busy');
      $('#drop-prog').textContent = '';
    }

    async function uploadFiles(files) {
      const dz = $('#drop');
      dz.setAttribute('aria-busy', 'true');
      let n = 0;
      for (const f of files) {
        n += 1;
        $('#drop-prog').textContent = files.length > 1 ? `מעלה ${n} מתוך ${files.length}…` : `מעלה את ${f.name}…`;
        try {
          const data = await readAsDataUrl(f);
          const r = await api('POST', '/api/priority/docs', { doc: d.key, filename: f.name, mime: f.type, data });
          items.unshift(r.doc); drawQueue(); preview(r.doc.id);
          toast(`נוסף לתור: ${f.name}`);
        } catch (e) { toast(`${f.name}: ${e.message}`, true); }
      }
      dz.removeAttribute('aria-busy');
      $('#drop-prog').textContent = '';
    }

    // גרירה לכל המסך (לא רק לאזור) — המאזינים מתחלפים בכל כניסה לפעולה
    const drop = $('#drop');
    const ws = main.querySelector('.ws');
    ['dragenter', 'dragover'].forEach((ev) => ws.addEventListener(ev, (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); drop.classList.add('over'); } }));
    ['dragleave', 'drop'].forEach((ev) => ws.addEventListener(ev, (e) => { if (ev === 'dragleave' && ws.contains(e.relatedTarget)) return; drop.classList.remove('over'); }));
    const incoming = (files) => {
      if (!files.length) return;
      // נגרר על אזור הנספחים בעבודה — נספח, בלי שאלה
      if (desk?.active || files.length > 1) return askDrop(files);
      return uploadFiles(files);
    };
    ws.addEventListener('drop', (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      const files = [...e.dataTransfer.files];
      if (e.target.closest?.('.attach') && desk?.view?.canAttach) return attachFiles(files);
      incoming(files);
    });
    drop.addEventListener('click', () => { if (drop.getAttribute('aria-busy') !== 'true') $('#file-in').click(); });
    $('#file-in').addEventListener('change', (e) => { incoming([...e.target.files]); e.target.value = ''; });
    ws.addEventListener('change', (e) => { if (e.target.id === 'attach-in') { attachFiles([...e.target.files]); e.target.value = ''; } });

    main.querySelector('.ws').addEventListener('change', (e) => {
      if (e.target.matches('.pick-in')) return commitPick(e.target);
      if (e.target.matches('.cell-in')) commitCell(e.target);
    });
    main.querySelector('.ws').addEventListener('keydown', (e) => {
      if (!e.target.matches('.cell-in') || e.target.matches('.pick-in')) return;
      if (e.key === 'Escape') { e.target.value = e.target.dataset.orig; e.target.blur(); }
      if (e.key === 'Enter') { e.preventDefault(); commitCell(e.target); }
    });
    main.querySelector('.ws').addEventListener('submit', (e) => {
      if (e.target.id !== 'say-form') return;
      e.preventDefault();
      const t = $('#say-in').value.trim();
      if (t) deskSend(t);
    });
    main.querySelector('.ws').addEventListener('click', async (e) => {
      const st = e.target.closest('[data-start]');
      if (st) { preview(Number(st.dataset.start)); return deskStart(Number(st.dataset.start)); }
      const fo = e.target.closest('[data-force]');
      if (fo) return deskStart(Number(fo.dataset.force), true);
      if (e.target.closest('[data-continue]')) { deskConflict = null; return deskLoad(); }
      const dc = e.target.closest('[data-drop]');
      if (dc) return dropChoice(dc.dataset.drop);
      if (e.target.closest('#attach-btn')) return $('#attach-in')?.click();
      const sy = e.target.closest('[data-say]');
      if (sy) return deskSend(sy.dataset.say);
      // לחיצה על שורה בדרישת רכש — פותחת את הבחירה שלה
      const row = !e.target.closest('input, select, button, a') && e.target.closest('table.lines tr');
      const sel = row?.querySelector('.pick-in');
      if (sel) { sel.focus(); try { sel.showPicker?.(); } catch { /* דפדפן ישן — המיקוד מספיק */ } return; }
      const dl = e.target.closest('[data-del-line]');
      if (dl) {
        const n = Number(dl.dataset.delLine);
        if (confirmLine !== n) { confirmLine = n; refocus = `[data-del-line="${n}"]`; return drawDesk(); }
        confirmLine = null;
        return deskSend(`שורה ${n} הסרה`);
      }
      const v = e.target.closest('[data-view]');
      if (v) { const id = Number(v.dataset.view); preview(id); if (!deskBusy && !deskConflict) deskLoad(id); return; }
      const vd = e.target.closest('[data-view-doc]');
      if (vd) { const id = Number(vd.dataset.viewDoc); preview(id); return deskLoad(id); }
      const t = e.target.closest('[data-take]');
      if (t) {
        t.disabled = true;
        try {
          const r = await api('POST', `/api/priority/inbox/${t.dataset.take}/take`, { doc: t.dataset.doc });
          mails = mails.filter((m) => m.id !== Number(t.dataset.take)); drawMails();
          if (r.doc.doc === d.key) { items.unshift(r.doc); preview(r.doc.id); toast('נוסף לתור'); } else toast(`נוסף לתור של ${label(r.doc.doc)}`);
        } catch (err) { t.disabled = false; toast(err.message, true); }
        return;
      }
      const x = e.target.closest('[data-dismiss]');
      if (x) {
        try { await api('POST', `/api/priority/inbox/${x.dataset.dismiss}/dismiss`); mails = mails.filter((m) => m.id !== Number(x.dataset.dismiss)); drawMails(); } catch (err) { toast(err.message, true); }
        return;
      }
      const b = e.target.closest('[data-bot]');
      if (b) {
        b.disabled = true;
        try {
          const r = await api('POST', `/api/priority/docs/${b.dataset.bot}/bot`);
          items = items.map((i) => (i.id === r.doc.id ? r.doc : i)); drawQueue();
          toast('נשלח לבוט — המשך בוואטסאפ');
        } catch (err) { b.disabled = false; toast(err.message, true); }
        return;
      }
      const del = e.target.closest('[data-del]');
      if (del && confirmDel !== Number(del.dataset.del)) {
        confirmDel = Number(del.dataset.del); drawQueue();
        main.querySelector(`[data-del="${confirmDel}"]`)?.focus();
        return;
      }
      if (del) {
        confirmDel = null;
        try {
          await api('DELETE', `/api/priority/docs/${del.dataset.del}`);
          items = items.filter((i) => i.id !== Number(del.dataset.del));
          if (selected === Number(del.dataset.del)) preview(null); else drawQueue();
          load();
        } catch (err) { toast(err.message, true); }
      }
    });

    await load();
    await deskLoad();
    // ‎?id=‎ — המסמך הזה פתוח; אחרת — המסמך שבעבודה
    const want = Number(new URLSearchParams(location.search).get('id'));
    if (want && items.some((i) => i.id === want)) preview(want);
    else if (desk?.active && desk.docId && items.some((i) => i.id === desk.docId)) preview(desk.docId);
    else if (items[0]) preview(items[0].id);
  }

  // ---------------------------------------------------------------- 🏷️ פריטים למחירון (‎po-pricelist.js‎ — אותו מנוע כמו הבוט)
  const money = (n) => Number(n ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
  const listName = (l) => (l ? `${l.name}${l.des ? ` · ${l.des}` : ''}${l.general ? ' (כללי)' : l.projects?.length ? ` (${l.projects.join(', ')})` : ''}` : '—');
  const PL_STATUS = { done: ['p-ok', 'נוסף למחירון'], declined: ['p-mute', 'לא נוסף'], undone: ['p-mute', 'בוטל'] };
  const plKey = (l) => (l ? `${l.name}|${l.date}` : '');
  const plDate = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(2, 4)}` : '');
  // 🔎 סינון במסך (06.12.26): מתאריך ההזמנה, ספק, ורק ההזמנות של מנהלת הרכש — נשמר בין רענונים
  const plFilter = { from: '', supplier: '', mine: false };
  let plPoll = null;

  async function pricelist() {
    clearTimeout(plPoll);
    const b = await api('GET', '/api/priority/pricelist');
    const bf = b.backfill ?? {};
    const card = (o) => {
      // כרטיס ההזמנה — לפי Approval Queue של karaui ו-Receipt של ShadcnSpace ב-21st.dev: אריח סמל, מספר ההזמנה כתג, ופרטים כצ'יפים עם סמלים
      const meta = [[ui('calendar'), o.poDate ? `הזמנה מ-${plDate(o.poDate)}` : fmtAt(o.createdAt)], [ui('home'), o.project], [ui('building'), o.companyName]].filter(([, t]) => t);
      const head = `<div class="pl-head"><span class="pl-tile" aria-hidden="true">${icon('order')}</span><div class="pl-head-t">
        <h2 class="pl-h"><span class="pl-sup">${esc(o.supplier)}</span><span class="pl-ord ltr">${esc(o.ordname)}</span></h2>
        <div class="pl-meta">${meta.map(([ic, t]) => `<span class="pl-m">${ic}${esc(t)}</span>`).join('')}${o.source === 'backfill' ? `<span class="pl-m tag">${ui('history')}מהסריקה לאחור</span>` : ''}${o.busy ? `<span class="pill p-warn">בטיפול אצל ${esc(o.handler)}</span>` : ''}</div></div></div>`;
      const rows = o.items.map((it) => `<tr>
          <td><input type="checkbox" class="pl-pick" id="pl-${o.id}-${it.n}" data-n="${it.n}" ${it.pick ? 'checked' : ''}></td>
          <td><label class="pl-item" for="pl-${o.id}-${it.n}"><span class="sr-only">להוסיף: </span>${esc(it.des)}<span class="pl-part ltr">${esc(it.part)}</span></label></td>
          <td class="pl-unit">${it.unit ? `<span class="pl-u">${esc(it.unit)}</span>` : ''}</td>
          <td class="pl-pr"><span class="pl-money"><input class="cell-in num pl-price" data-n="${it.n}" inputmode="decimal" value="${esc(it.price)}" aria-label="מחיר: ${esc(it.des)}"><span class="pl-cur" aria-hidden="true">${esc(o.currency)}</span></span><span class="pl-unit-in muted small">${it.unit ? ` / ${esc(it.unit)}` : ''}</span>${it.prices > 1 ? `<div class="pl-multi small">${ui('alert')} בהזמנה ב-${it.prices} מחירים</div>` : ''}</td>
        </tr>`).join('');
      return `<section class="panel pl-offer" data-id="${o.id}" data-date="${esc(o.poDate || String(o.createdAt || '').slice(0, 10))}" data-sup="${esc(o.supplier)}" data-owner="${esc(o.owner)}">${head}
        <div class="scroll"><table class="t"><tr><th scope="col"><span class="sr-only">לבחור</span></th><th scope="col">פריט</th><th scope="col" class="pl-unit">יחידה</th><th scope="col">מחיר נטו (${esc(o.currency)})</th></tr>${rows}</table></div>
        <div class="pl-foot"><div class="grid-form"><label>מחירון<select class="pl-list">${o.lists.map((l) => `<option value="${esc(plKey(l))}" ${plKey(l) === plKey(o.list) ? 'selected' : ''}>${esc(listName(l))}</option>`).join('')}</select></label></div>
        <p class="pl-hint">${ui('alert')}המחיר — אחרי הנחת השורה. הפריטים שנבחרו ייכנסו למחירון וגם ל"מוצרים לספק".</p>
        <div class="row-actions"><button class="btn pri pl-write" ${o.busy ? 'disabled' : ''}>${ui('plus')}<span>להוסיף למחירון</span><span class="pl-n cnt num">${o.items.filter((it) => it.pick).length}/${o.items.length}</span></button><button class="btn pl-decline" ${o.busy ? 'disabled' : ''}>${ui('x')}<span>לא להוסיף</span></button><span class="pl-confirm" role="status"></span></div></div>
      </section>`;
    };
    const recent = b.recent.map((o) => {
      const [cls, label] = PL_STATUS[o.status] ?? ['p-mute', o.status];
      return `<tr data-id="${o.id}"><td>${esc(o.supplier)} <span class="muted ltr-inline">${esc(o.ordname)}</span></td><td><span class="pill ${cls}">${label}</span></td>
        <td>${o.status === 'done' ? esc(o.written.map((w) => w.des).join(', ')) : ''}</td><td class="muted">${esc(o.handler)}${o.doneAt ? ` · ${fmtAt(o.doneAt)}` : ''}</td>
        <td>${o.canUndo ? `<button class="btn small pl-undo">${ui('undo')}<span>ביטול</span></button>` : ''}</td></tr>`;
    }).join('');
    const bfLine = !bf.ran ? 'עוד לא הורצה.'
      : bf.error ? `נעצרה: ${esc(bf.error)} — ממשיכה לבד בעוד כמה דקות.`
        : bf.running ? `רצה… ${bf.total == null ? 'קוראת את רשימת ההזמנות מפריוריטי' : `נבדקו ${bf.done} מתוך ${bf.total}`}${bf.found ? ` · נמצאו ${bf.found} הזמנות עם פריטים` : ''}`
          : `מ-${plDate(bf.since)}, ההזמנות של ${esc(bf.ownerName || bf.owner || '')}: נבדקו ${bf.done} · ${bf.found} עם פריטים להוספה${bf.noList ? ` · ${bf.noList} לספקים בלי מחירון` : ''} (${fmtAt(bf.finishedAt)})`;
    const sups = [...new Set(b.open.map((o) => o.supplier))].sort((x, y) => x.localeCompare(y, 'he'));
    main.innerHTML = `
      <div class="greet"><h1>פריטים למחירון</h1><p>פריטים מהזמנות רכש סופיות שאינם במחירון של הספק (מחירון הפרויקט של ההזמנה או הכללי). פריט שכבר במחירון — לא מוצע. מה שלא טופל נשאר כאן, ומייל בבוקר מזכיר כמה מחכים.</p></div>
      ${b.enabled ? '' : '<p class="note">הפעולה "הוספה למחירון ספק מהזמנה" כבויה בהגדרות הבוט — הצעות חדשות לא נוצרות עד שמפעילים אותה.</p>'}
      <section class="panel pl-back"><div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${ui('history')}</span>סריקה לאחור</h2><p>ההזמנות הסופיות ש${esc(b.buyer || 'מנהלת הרכש')} הפיקה מהתאריך, שיש בהן פריטים שאינם במחירון של הספק. הן מופיעות כאן (בלי הודעה בבוט לכל הזמנה).</p></div>
        <div class="row-actions"><label class="fld">מתאריך<span class="fld-in date"><input type="date" id="pl-since" value="${esc(bf.since || '2026-10-01')}" ${bf.running && !bf.error ? 'disabled' : ''}></span></label>
        <button class="btn" id="pl-backfill" ${bf.running && !bf.error ? 'disabled' : ''}>${ui('refresh')}<span>לסרוק</span></button>
        <span class="pl-bf ${!bf.ran ? 'idle' : bf.error ? 'err' : bf.running ? 'run' : 'ok'}" role="status" id="pl-bf-line"><i aria-hidden="true"></i>${bfLine}</span></div></section>
      ${b.open.length ? `<div class="pl-filters" role="search"><span class="pl-f-lbl">${ui('sliders')}סינון</span><label class="fld">מתאריך הזמנה<span class="fld-in date"><input type="date" id="plf-from" value="${esc(plFilter.from)}"></span></label>
        <label class="fld">ספק<span class="fld-in">${ui('cart')}<select id="plf-sup"><option value="">כל הספקים</option>${sups.map((x) => `<option ${x === plFilter.supplier ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></span></label>
        ${bf.owner ? `<label class="chk pl-mine"><input type="checkbox" id="plf-mine" ${plFilter.mine ? 'checked' : ''}> רק ההזמנות של ${esc(bf.ownerName || bf.owner)}</label>` : ''}
        <span class="pl-count" id="plf-n" role="status"></span></div>` : ''}
      ${b.open.map(card).join('') || '<p class="note">אין כרגע פריטים שמחכים למחירון.</p>'}
      ${b.noListSuppliers?.length ? `<section class="panel"><div class="panel-h"><h2>ספקים בלי מחירון</h2><p>"לפתוח מחירון" — נפתח לספק מחירון כללי בפריוריטי, וההזמנות שלו נבדקות שוב ומופיעות למעלה.</p></div>
        <div class="scroll"><table class="t pl-nolist" id="pl-nolist">${b.noListSuppliers.map((g) => `<tr data-company="${esc(g.company)}" data-sup="${esc(g.supname)}">
          <td><b>${esc(g.supplier)}</b> <span class="muted small">${esc(g.companyName)}</span></td>
          <td class="muted">${g.orders.length === 1 ? 'הזמנה אחת' : `${g.orders.length} הזמנות`} · ${g.items === 1 ? 'פריט אחד' : `${g.items} פריטים`}<div class="small ltr-inline">${esc(g.orders.slice(0, 4).join(', '))}${g.orders.length > 4 ? '…' : ''}</div></td>
          <td><button class="btn small pl-open">${ui('plus')}<span>לפתוח מחירון</span></button></td></tr>`).join('')}</table></div></section>` : ''}
      ${recent ? `<section class="panel"><div class="panel-h"><h2>טופל בשבוע האחרון</h2><p>ביטול — עד יומיים אחרי ההוספה; נמחק רק מה שנוסף.</p></div>
        <div class="scroll"><table class="t pl-recent" id="pl-recent">${recent}</table></div><span class="pl-confirm" role="status"></span></section>` : ''}`;

    const send = async (id, body, okText) => {
      try { const r = await api('POST', `/api/priority/pricelist/${id}`, body); toast(r.text || okText); pricelist(); } catch (e) { toast(e.message, true); }
    };
    // 🔙 סריקה לאחור — רצה ברקע; בזמן שהיא רצה המסך מתרענן לבד
    $('#pl-backfill').addEventListener('click', async () => {
      const since = $('#pl-since').value;
      if (!since) { toast('בחרו תאריך', true); return; }
      try { await api('POST', '/api/priority/pricelist/backfill', { since }); toast('הסריקה התחילה'); pricelist(); } catch (e) { toast(e.message, true); }
    });
    if (bf.running && !bf.error) plPoll = setTimeout(() => { if (location.pathname === '/priority/pricelist') pricelist(); }, 4000);
    // 🔎 סינון
    const applyFilter = () => {
      let shown = 0;
      const all = main.querySelectorAll('.pl-offer');
      for (const sec of all) {
        const ok = (!plFilter.from || sec.dataset.date >= plFilter.from) && (!plFilter.supplier || sec.dataset.sup === plFilter.supplier) && (!plFilter.mine || sec.dataset.owner === bf.owner);
        sec.hidden = !ok;
        if (ok) shown += 1;
      }
      const n = $('#plf-n');
      if (n) n.textContent = shown === all.length ? `${all.length} הזמנות` : `${shown} מתוך ${all.length} הזמנות`;
    };
    for (const [sel, key, prop] of [['#plf-from', 'from', 'value'], ['#plf-sup', 'supplier', 'value'], ['#plf-mine', 'mine', 'checked']]) {
      const el = $(sel);
      if (el) el.addEventListener('input', () => { plFilter[key] = el[prop]; applyFilter(); });
    }
    applyFilter();
    // 📒 לפתוח מחירון — לחיצה שנייה לאישור
    const nl = $('#pl-nolist');
    if (nl) {
      let armed = null;
      nl.addEventListener('click', async (e) => {
        const btn = e.target.closest('.pl-open');
        if (!btn) return;
        const tr = btn.closest('tr');
        const key = `${tr.dataset.company}|${tr.dataset.sup}`;
        if (armed !== key) { armed = key; btn.classList.add('confirm'); btn.querySelector('span').textContent = 'ללחוץ שוב — לפתוח בפריוריטי'; return; }
        btn.disabled = true;
        try { const r = await api('POST', '/api/priority/pricelist/open-list', { company: tr.dataset.company, supname: tr.dataset.sup }); toast(r.text); pricelist(); } catch (err) { btn.disabled = false; toast(err.message, true); }
      });
    }
    for (const sec of main.querySelectorAll('.pl-offer')) {
      const id = sec.dataset.id;
      const o = b.open.find((x) => String(x.id) === id);
      let armed = false;
      const conf = sec.querySelector('.pl-confirm');
      // המונה בכפתור — כמה פריטים נבחרו מתוך כמה
      const pickN = () => { sec.querySelector('.pl-n').textContent = `${sec.querySelectorAll('.pl-pick:checked').length}/${o.items.length}`; };
      sec.addEventListener('input', () => { armed = false; conf.textContent = ''; pickN(); });
      sec.querySelector('.pl-write').addEventListener('click', () => {
        const items = o.items.map((it) => ({ n: it.n, pick: sec.querySelector(`.pl-pick[data-n="${it.n}"]`).checked, price: Number(String(sec.querySelector(`.pl-price[data-n="${it.n}"]`).value).replace(/,/g, '')) }));
        const n = items.filter((x) => x.pick).length;
        if (!n) { toast('לא נבחר אף פריט', true); return; }
        const bad = items.find((x) => x.pick && !(x.price > 0));
        if (bad) { toast(`מחיר לא תקין בשורה ${bad.n}`, true); return; }
        const list = o.lists.find((l) => plKey(l) === sec.querySelector('.pl-list').value);
        if (!armed) { armed = true; conf.innerHTML = `<span class="dirty">לכתוב ${n === 1 ? 'פריט אחד' : `${n} פריטים`} למחירון ${esc(listName(list))}? ללחוץ שוב כדי לאשר.</span>`; return; }
        send(id, { action: 'write', items, list }, 'נוסף למחירון');
      });
      sec.querySelector('.pl-decline').addEventListener('click', () => send(id, { action: 'decline' }, 'נסגר'));
    }
    const rt = $('#pl-recent');
    if (rt) {
      let armedId = null;
      rt.addEventListener('click', (e) => {
        const btn = e.target.closest('.pl-undo');
        if (!btn) return;
        const id = btn.closest('tr').dataset.id;
        if (armedId !== id) { armedId = id; btn.classList.add('confirm'); btn.querySelector('span').textContent = 'ללחוץ שוב לביטול'; return; }
        send(id, { action: 'undo' }, 'בוטל');
      });
    }
  }

  // ---------------------------------------------------------------- 💰 תשלומים ל-15 (‎payments.js‎ — הסינון והסכומים בשרת, גם לאקסל)
  const shekel = (n) => Number(n ?? 0).toLocaleString('he-IL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const dm = (d) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(2, 4)}` : '');
  /** השם הקצר: כמה שפחות מילים מתחילת השם, כך שאין שם אחר ברשימה שמתחיל באותן מילים */
  const shortName = (name, all) => {
    const w = String(name ?? '').trim().split(/\s+/);
    for (let k = 1; k < w.length; k++) {
      const head = w.slice(0, k).join(' ');
      if (!all.some((o) => o !== name && String(o ?? '').trim().split(/\s+/).slice(0, k).join(' ') === head)) return head;
    }
    return String(name ?? '');
  };
  const dmy15 = (d) => (d ? `15.${d.slice(5, 7)}${d.slice(0, 4) !== String(new Date().getFullYear()) ? `.${d.slice(2, 4)}` : ''}` : '');
  const payFilter = { view: '', bucket: 'next', type: '', company: '', project: '', supplier: '', mine: false };
  // 🔗 סגירת חשבוניות — מיון לפי עמודה (בדפדפן; לחיצה על הכותרת, שוב — הפוך)
  const closeSort = { key: 'pay', dir: 'asc' };
  // 🚦 לוח הסטטוסים (הכל · שולם · המחאה · העברה) — בוטל 17.12.26 (ישראל: "מלא לשוניות"; ב"ממתין" הוא הראה 0 / 0 / 0)
  let payRun = '';   // ה-15 שמוצג באריח (גם כשנבחר אריח אחר)
  const kpiShown = new Map();   // הסכום האחרון שהוצג בכל אריח — הספירה מתחילה ממנו

  let payPoll = null;
  let payViews = null;   // הלשוניות והמספרים מהטעינה האחרונה של הלוח — גם ללשונית "מוכנות להעברה"
  /**
   * 🧭 הלשוניות (ארגון מחדש, 17.12.26 — ישראל: "מלא לשוניות… לא פרקטי"): ממתין לתשלום · שולם · התאמות ספקים · מוכנות להעברה.
   * "הכל" כבר לא לשונית — הוא התוצאות של החיפוש האחד (שדה אחד מעל הכל, על כל השלבים). "שולם" — כל התשלומים לספקים (היה אריח רביעי).
   * "התאמות ספקים" — השם החדש של "סגירת חשבוניות" (תשלום שיצא ועוד אין עליו חשבונית ספק).
   */
  const payLabels = (r) => ({ pending: 'ממתין לתשלום', paid: 'שולם', ...(r?.viewCounts && 'closing' in r.viewCounts ? { closing: 'התאמות ספקים' } : {}), ...(r?.transfers !== null && r?.transfers !== undefined ? { transfers: 'מוכנות להעברה' } : {}) });
  const payTabs = (active) => Object.entries(payViews?.labels ?? { pending: 'ממתין לתשלום' }).map(([k, label]) => {
    const on = k === active;
    const n = payViews?.counts?.[k];
    return `<button type="button" role="radio" class="seg-o pay-v" data-v="${k}" aria-checked="${on}" tabindex="${on || (!active && k === 'pending') ? 0 : -1}"><span>${esc(label)}</span>${n === undefined || n === null ? '' : `<span class="seg-n num">${n}</span>`}</button>`;
  }).join('');
  // מעבר ללשונית: "שולם" — הלוח של התשלומים; כל לשונית מנקה את החיפוש
  const goTab = (k) => {
    payFilter.supplier = '';
    if (k === 'paid') Object.assign(payFilter, { view: 'pending', bucket: 'paid' });
    else Object.assign(payFilter, { view: k, bucket: payFilter.bucket === 'paid' ? 'next' : payFilter.bucket });
    return payments().then(() => main.querySelector(`.pay-v[data-v="${k}"]`)?.focus());
  };

  /**
   * 🏦 "מוכנות להעברה" (06.12.26): הטיוטות שהוכנו מהלוח (כפתור "העברה" / "המחאה" בשורה) ועוד לא נסגרו. טיוטא לא נרשמת בכרטסת.
   * ביום שבו ההעברה יוצאת — מסמנים ("סמן הכל") ← "הפיכה לפקודה": נסגרות בפריוריטי בתאריך שנבחר (לא עתידי — פריוריטי מסרבת).
   */
  async function transfers(refresh = false) {
    if (!main.querySelector('.pay')) main.innerHTML = loading();
    if (!payViews) await api('GET', '/api/priority/payments?view=pending').then((r) => { payViews = { labels: { ...payLabels(r), transfers: 'מוכנות להעברה' }, counts: { pending: r.viewCounts?.pending, closing: r.viewCounts?.closing, transfers: r.transfers ?? 0 } }; }).catch(() => {});
    let t;
    try { t = await api('GET', `/api/priority/payments/transfers${refresh ? '?refresh=1' : ''}`); } catch (err) { main.innerHTML = `<div class="note">${esc(err.message)}</div>`; return; }
    if (payViews) payViews.counts.transfers = t.items.length;
    if (!payViews) payViews = { labels: { pending: 'ממתין לתשלום', paid: 'שולם', transfers: 'מוכנות להעברה' }, counts: { transfers: t.items.length } };
    const views = payTabs('transfers');
    const money = (v) => (v === null || v === undefined ? '<span class="muted">—</span>' : `₪${shekel(v)}`);
    const bankCell = (x) => (x.bank ? `<span class="ltr-inline">${esc(x.bank.bank)}-${esc(x.bank.branch)}-${esc(x.bank.account)}</span>${x.bank.bankName ? `<div class="muted small">${esc(x.bank.bankName)}</div>` : ''}`
      : `<span class="muted small">${x.bankKnown ? 'אין חשבון בנק בכרטיס הספק' : 'עוד לא נקרא מכרטיס הספק'}</span>`);
    const rows = t.items.map((x) => `<tr class="${x.error ? 'pay-unpaid' : ''}" data-key="${esc(x.key)}">
        <td><input type="checkbox" class="tr-pick" aria-label="לסמן — ${esc(x.supplier.name || x.supplier.code)}" ${x.writable ? '' : 'disabled title="החברה אינה פתוחה לכתיבה ממשימון"'}></td>
        <td data-label="חברה">${esc(x.companyName)}</td>
        <td data-label="ספק"><b>${esc(x.supplier.name || x.supplier.code)}</b><div class="muted small">${esc(x.details)}</div></td>
        <td data-label="מסמכים" class="ltr-inline">${esc(x.docs.map((d) => d.docno).join(', '))}</td>
        <td class="num" data-label="לפני מע״מ">${money(x.beforeVat)}</td>
        <td class="num" data-label="כולל מע״מ">${money(x.total)}</td>
        <td class="num" data-label="ניכוי במקור">${money(x.wtax)}</td>
        <td class="num" data-label="נטו לתשלום"><b>${money(x.net)}</b></td>
        <td data-label="בנק · סניף · חשבון">${bankCell(x)}</td>
        <td data-label="טיוטא"><a class="btn small prio" href="${esc(x.link)}" target="_blank" rel="noopener">${esc(x.kindLabel)} · <span class="ltr-inline">${esc(x.ivnum)}</span> ${ui('ext')}</a><div class="muted small">${esc(x.by)}${x.at ? ` · ${dm(x.at.slice(0, 10))}` : ''}</div>${x.error ? `<div class="small tr-err">${esc(x.error)}</div>` : ''}</td>
      </tr>`).join('');
    main.innerHTML = `<div class="pay">
      <div class="chain-h pay-head"><div><h1>מוכנות להעברה</h1><p class="muted">העברות והמחאות שהוכנו מהלוח (כפתור "העברה" / "המחאה" בשורה) — טיוטות בפריוריטי, שעוד לא נרשמו בכרטסת. ביום שבו ההעברה יוצאת: מסמנים ← "הפיכה לפקודה".</p></div>
        <div class="row-actions"><button class="btn tr-refresh" type="button" title="הסכומים והניכוי מהטיוטות, וחשבונות הבנק מכרטיסי הספקים">${ui('refresh')}<span>רענון מפריוריטי</span></button><a class="btn" download href="/api/priority/payments/transfers?format=xlsx" title="ספק, לפני ואחרי מע״מ, ניכוי, נטו, בנק, סניף, חשבון">${ui('download')}<span>ייצוא לאקסל</span></a></div></div>
      <div class="pay-bar"><div class="seg pay-views" role="radiogroup" aria-label="סטטוס">${views}</div></div>
      <section class="panel"><div class="panel-h"><h2>${t.items.length} ${t.items.length === 1 ? 'העברה' : 'העברות'} · נטו ₪${shekel(t.totals.net)}</h2><p>כולל מע״מ ₪${shekel(t.totals.total)} · ניכוי במקור ₪${shekel(t.totals.wtax)}</p></div>
        ${rows ? `<div class="scroll"><table class="t pay-t"><thead><tr><th scope="col"><input type="checkbox" class="tr-all" aria-label="לסמן הכל"></th><th scope="col">חברה</th><th scope="col">ספק · פרטים</th><th scope="col">מסמכים</th><th scope="col">לפני מע״מ</th><th scope="col">כולל מע״מ</th><th scope="col">ניכוי במקור</th><th scope="col">נטו לתשלום</th><th scope="col">בנק · סניף · חשבון</th><th scope="col">טיוטא</th></tr></thead><tbody>${rows}</tbody></table></div>
        <div class="row-actions tr-go"><label>תאריך ההעברה <input type="date" class="tr-date" value="${esc(t.today)}" max="${esc(t.today)}"></label>
          <button type="button" class="btn pri tr-close" disabled>${ui('check')}<span>הפיכה לפקודה</span></button>
          <span class="muted small">${t.canClose ? 'נסגרות בפריוריטי ונרשמות בכרטסת בתאריך הזה. תאריך עתידי — פריוריטי לא מאפשרת.' : 'הסגירה מכאן לא זמינה כרגע — אפשר לסגור במסך בפריוריטי.'}</span></div>`
        : '<p class="muted">אין כרגע העברות מוכנות. מכינים העברה מהלשונית "ממתין לתשלום" — כפתור "העברה" או "המחאה" בשורה.</p>'}
      </section>
      </div>`;
    const picks = () => [...main.querySelectorAll('.tr-pick:checked')].map((c) => c.closest('tr').dataset.key);
    const sync = () => {
      const n = picks().length;
      const b = main.querySelector('.tr-close');
      if (b) { b.disabled = !n || !t.canClose; b.querySelector('span').textContent = n ? `הפיכה לפקודה (${n})` : 'הפיכה לפקודה'; }
    };
    main.querySelector('.tr-all')?.addEventListener('change', (e) => { main.querySelectorAll('.tr-pick:not(:disabled)').forEach((c) => { c.checked = e.target.checked; }); sync(); });
    main.querySelectorAll('.tr-pick').forEach((c) => c.addEventListener('change', sync));
    main.querySelector('.pay-views').addEventListener('click', (e) => {
      const c = e.target.closest('.pay-v');
      if (!c || c.dataset.v === 'transfers') return;
      goTab(c.dataset.v);
    });
    main.querySelector('.tr-refresh').addEventListener('click', (e) => { e.currentTarget.disabled = true; transfers(true).catch((err) => toast(err.message, true)); });
    main.querySelector('.tr-close')?.addEventListener('click', async (e) => {
      const keys = picks();
      const date = main.querySelector('.tr-date').value || t.today;
      const sel = t.items.filter((x) => keys.includes(x.key));
      const net = sel.reduce((a, x) => a + (Number(x.net) || 0), 0);
      if (!keys.length || !confirm(`לסגור ${keys.length === 1 ? 'תשלום אחד' : `${keys.length} תשלומים`} בפריוריטי (נטו ₪${shekel(net)}) בתאריך ${dm(date)}?\nהם יירשמו בכרטסת כשולמו בתאריך הזה.`)) return;
      const btn = e.currentTarget;
      btn.disabled = true;
      btn.querySelector('span').textContent = 'סוגר בפריוריטי…';
      try {
        const res = await api('POST', '/api/priority/payments/transfers/close', { keys, date });
        toast(res.failed ? `נסגרו ${res.closed}, נכשלו ${res.failed} — הסיבה ליד כל שורה` : `נסגרו ${res.closed} ${res.closed === 1 ? 'תשלום' : 'תשלומים'} בפריוריטי ✅`, Boolean(res.failed));
      } catch (err) {
        toast(err.message, true);
      }
      payViews = null;
      transfers();
    });
  }
  // ‎?view=closing‎ — קישור ישיר ללשונית סגירת חשבוניות
  const urlView = new URLSearchParams(location.search).get('view');
  // ‎?view=all‎ (קישור ישן) — "הכל" כבר לא לשונית (17.12.26), נפתח בממתין לתשלום
  if (['pending', 'closing', 'transfers'].includes(urlView)) payFilter.view = urlView;
  // ✅ "שולם" — לשונית (17.12.26; 16.12.26 — אריח רביעי)
  if (urlView === 'paid') Object.assign(payFilter, { view: 'pending', bucket: 'paid' });
  // ✅ "שולם" (‎paid-list.js‎): החודש (ריק — הנוכחי / האחרון שיש; ‎all‎ — כל החודשים), חיפוש על כל החודשים, וסינון
  const paidFilter = { month: '', q: '', company: '', project: '', initiator: '', kind: '' };
  const paidQ = () => new URLSearchParams(Object.entries(paidFilter).filter(([, v]) => v));
  const MONTHS_HE = ['ינואר', 'פברואר', 'מרץ', 'אפריל', 'מאי', 'יוני', 'יולי', 'אוגוסט', 'ספטמבר', 'אוקטובר', 'נובמבר', 'דצמבר'];
  const monthName = (m) => (!m || m === 'all' ? 'כל החודשים' : `${MONTHS_HE[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`);
  const monthShort = (m) => (m && m !== 'all' ? `${m.slice(5, 7)}.${m.slice(2, 4)}` : '');
  // ה-15 שלפני / אחרי (‎n‎ חודשים)
  const run15 = (d, n) => { const x = new Date(`${d.slice(0, 7)}-15T12:00:00Z`); x.setUTCMonth(x.getUTCMonth() + n); return x.toISOString().slice(0, 10); };
  /**
   * ✅ "שולם" (16.12.26, ‎paid-list.js‎): כל תשלום שיצא לספק — העברות, המחאות והוראות קבע. חיפוש על כל החודשים, ובחירת חודש;
   * סינון — חברה, פרויקט, יוזם, אמצעי תשלום. הטבלה — לפי חודש (כותרת עם הסכום), מהחדש לישן. פרויקט / יוזם / לפני מע"מ — מהמסמכים
   * בלוח ששולמו בתשלום; אין — "—". "איך שולם": העברה (לחיצה — חשבון הבנק והאסמכתא) · המחאה ירוקה — נפרעה, אדומה — טרם נפרעה.
   */
  function paidBoard(pd, company, opt, bare = false) {
    if (!pd || pd.error) return `<div class="note">${esc(pd?.error || 'לא נטען')}</div>`;
    const money = (n) => (n === null || n === undefined ? '<span class="muted">—</span>' : `₪${shekel(n)}`);
    const dash = (xs) => (xs.length ? xs.map(esc).join('<br>') : '<span class="muted">—</span>');
    const pays = (n) => (n === 1 ? 'תשלום אחד' : `${n} תשלומים`);
    const how = (p) => {
      if (p.kind === 'CH') {
        const st = p.cleared === true ? `נפרעה${p.clearedOn ? ` ${dm(p.clearedOn)}` : ''}` : p.cleared === false ? 'טרם נפרעה' : 'המחאה';
        return `<button type="button" class="pill ${p.cleared === true ? 'p-ok' : p.cleared === false ? 'p-bad' : ''} paid-how" data-key="${esc(p.key)}" title="המחאה${p.checkNo ? ` ${esc(p.checkNo)}` : ''} — לחיצה לפרטים">${ui('cheque')}<span>${st}</span></button>`;
      }
      if (p.kind === 'BT') return `<button type="button" class="btn small ghost paid-how" data-key="${esc(p.key)}" title="העברה — חשבון הבנק והאסמכתא">${ui('transfer')}<span>העברה</span></button>`;
      return `<button type="button" class="btn small ghost paid-how" data-key="${esc(p.key)}" title="${esc(p.kindLabel)} — האסמכתא בבנק">${ui('calendar')}<span>${esc(p.kindLabel)}</span></button>`;
    };
    const many = pd.facets.companies.length > 1;
    const docsLine = (p) => [many ? esc(p.companyName) : '', p.docs.map((d) => `${esc(d.typeLabel)} <span class="ltr-inline">${esc(d.docno)}</span>`).join(', ')].filter(Boolean).join(' · ');
    // הספק — העמודה הימנית (16.12.26, ישראל)
    const row = (p) => `<tr>
        <td data-label="ספק"><b>${esc(p.supplier.name)}</b>${docsLine(p) ? `<div class="muted small">${docsLine(p)}</div>` : ''}</td>
        <td data-label="פרויקט">${dash(p.projects)}</td>
        <td data-label="יוזם">${dash(p.initiators)}</td>
        <td class="num" data-label="תאריך תשלום">${dm(p.date)}</td>
        <td class="num" data-label="סכום לפני מע״מ">${money(p.beforeVat)}</td>
        <td class="num" data-label="סכום אחרי מע״מ">${money(p.gross)}${p.wtax ? `<div class="muted small">ניכוי ₪${shekel(p.wtax)}</div>` : ''}</td>
        <td data-label="איך שולם">${how(p)}<div class="muted small">${p.checkNo ? `צ'ק <span class="ltr-inline">${esc(p.checkNo)}</span> · ` : ''}<span class="ltr-inline">${esc(p.ref)}</span></div>${p.bank ? `<div class="muted small"${p.bank.details ? ` title="השורה בדף הבנק: ${esc(p.bank.details)}"` : ''}>${ui('building')} בבנק ${dm(p.bank.date)}${p.bank.ref ? ` · <span class="ltr-inline">${esc(p.bank.ref)}</span>` : ''}</div>` : ''}</td></tr>`;
    const body = pd.groups.map((g) => `<tr class="paid-mh"><th scope="rowgroup" colspan="7">${esc(monthName(g.month))} · ${pays(g.count)} · ₪${shekel(g.ils)}</th></tr>${pd.items.filter((p) => p.month === g.month).map(row).join('')}`).join('');
    const f = pd.facets;
    // 🔎 בלי שדה חיפוש משלו (17.12.26) — החיפוש האחד בראש המסך מחפש גם בתשלומים, בכל החודשים (‎bare‎ — רק הטבלה, בתוצאות החיפוש)
    const table = body ? `<div class="scroll"><table class="t pay-t paid-t"><thead><tr><th scope="col">ספק</th><th scope="col">פרויקט</th><th scope="col">יוזם</th><th scope="col">תאריך תשלום</th><th scope="col">סכום לפני מע״מ</th><th scope="col">סכום אחרי מע״מ</th><th scope="col">איך שולם</th></tr></thead><tbody>${body}</tbody></table></div>` : '';
    if (bare) return `<section class="panel"><div class="panel-h"><h2>${pd.totals.count ? `תשלומים שיצאו לספק · ${pays(pd.totals.count)} · ₪${shekel(pd.totals.ils)}` : 'תשלומים שיצאו לספק'}</h2><p>העברות, המחאות והוראות קבע מתחילת 2026.</p></div>${table || '<p class="muted">לא נמצא תשלום.</p>'}</section>`;
    return `<div class="grid-form pay-f paid-f">
        <label>חודש<select data-p="month">${opt('all', 'כל החודשים', pd.month)}${pd.months.map((m) => opt(m.month, `${monthName(m.month)} · ${m.count}`, pd.month)).join('')}</select></label>
        ${f.companies.length > 1 || paidFilter.company ? `<label>חברה<select data-p="company">${opt('', 'כל החברות', paidFilter.company)}${f.companies.map((c) => opt(c.code, c.name, paidFilter.company)).join('')}</select></label>` : ''}
        <label>פרויקט<select data-p="project">${opt('', 'כל הפרויקטים', paidFilter.project)}${f.projects.map((x) => opt(x, x, paidFilter.project)).join('')}</select></label>
        <label>יוזם<select data-p="initiator">${opt('', 'כולם', paidFilter.initiator)}${f.initiators.map((x) => opt(x, x, paidFilter.initiator)).join('')}</select></label>
        ${f.kinds.length > 1 ? `<label>איך שולם<select data-p="kind">${opt('', 'הכל', paidFilter.kind)}${f.kinds.map((k) => opt(k.key, k.label, paidFilter.kind)).join('')}</select></label>` : ''}
      </div>
      <div class="pay-body">
        <section class="panel"><div class="panel-h"><h2>${esc(monthName(pd.month))} · ${pays(pd.totals.count)} · ₪${shekel(pd.totals.ils)}</h2>
          <p>כל תשלום שיצא לספק — העברות, המחאות והוראות קבע מתחילת 2026, לפי תאריך התשלום. פרויקט, יוזם וסכום לפני מע״מ — מהמסמכים בלוח ששולמו בו; תשלום בלי מסמך — "—".</p></div>
          ${table || '<p class="muted">אין תשלומים בחודש הזה.</p>'}
        </section>
      </div>`;
  }

  /** 🏦 פרטי תשלום (לחיצה על "העברה" / המחאה): האסמכתא, חשבון הבנק שאליו יצאה (למורשי תשלומים), הוראת ההעברה החתומה; צ'ק — נפרעה / טרם */
  async function paidDetail(btn, popAt) {
    let d;
    try { d = await api('GET', `/api/priority/payments/paid/detail?key=${encodeURIComponent(btn.dataset.key)}`); } catch (err) { toast(err.message, true); return; }
    const line = (k, v) => (v ? `<div class="paid-dl"><span class="muted">${k}</span><b>${v}</b></div>` : '');
    // 🏦 הצד שלנו — השורה בדף הבנק (האסמכתא בבנק); הצד של הספק — החשבון שאליו (מהוראת ההעברה, ובלעדיה מכרטיס הספק)
    const bl = d.bankLine;
    const ours = bl ? `<div class="pay-pop-sub">${ui('building')} יצא מהבנק</div>${line('תאריך בבנק', dm(bl.date))}${line('אסמכתא בבנק', bl.ref ? `<span class="ltr-inline">${esc(bl.ref)}</span>` : '—')}${bl.account ? line('מחשבון', `${esc(bl.bankName)} <span class="ltr-inline">${esc(bl.account)}</span>`) : ''}${line('בדף הבנק', esc(bl.details))}` : '';
    const bank = d.bank ? `<div class="pay-pop-sub">${ui('transfer')} לחשבון הספק</div>${line('בנק', `${esc(d.bank.bank)}${d.bank.bankName ? ` · ${esc(d.bank.bankName)}` : ''}`)}${line('סניף', `<span class="ltr-inline">${esc(d.bank.branch)}</span>`)}${line('חשבון', `<span class="ltr-inline">${esc(d.bank.account)}</span>`)}${line('IBAN', d.bank.iban ? `<span class="ltr-inline">${esc(d.bank.iban)}</span>` : '')}` : '';
    const html = `<div class="pay-pop-h">${ui(d.kind === 'CH' ? 'cheque' : 'transfer')} ${esc(d.kindLabel)} · ${esc(d.supplier.name)}</div>
      ${line('אסמכתא בפריוריטי', `<span class="ltr-inline">${esc(d.ref)}</span>`)}${line('תאריך', dm(d.date))}${line('סכום', `₪${shekel(d.gross)}`)}${d.wtax ? line('ניכוי במקור', `₪${shekel(d.wtax)}`) : ''}
      ${d.kind === 'CH' ? `${line('מספר צ\'ק', `<span class="ltr-inline">${esc(d.checkNo || '—')}</span>`)}${d.cleared === true ? line('נפרעה', `<span class="pill p-ok">${dm(d.clearedOn) || 'כן'}</span>`) : d.cleared === false ? line('מצב', '<span class="pill p-bad">טרם נפרעה</span>') : ''}` : `${ours}${bank}`}
      ${d.letter?.signed ? `<a class="btn small" download href="/api/priority/payments/letter/signed?ref=${encodeURIComponent(d.letter.ref)}">${ui('download')}<span>הוראת ההעברה החתומה</span></a>` : ''}
      <div class="row-actions"><button type="button" class="btn small ghost paid-pop-x">סגירה</button></div>`;
    const { pop, close } = popAt(btn, html, `${d.kindLabel} ${d.ref}`);
    pop.querySelector('.paid-pop-x').addEventListener('click', close);
  }

  // 📅 החודשים להזזת תשלום (16.12.26): תמיד 8, מה-15 הקרוב — אחרי ה-15 של החודש כבר ה-15 הבא; לא מועד שעבר
  const move15s = (today = new Date()) => {
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-15`;
    const first = today.getDate() > 15 ? run15(iso, 1) : iso;
    return Array.from({ length: 8 }, (_, i) => run15(first, i));
  };
  async function payments(refresh = false) {
    main.classList.add('full');   // לכל רוחב המסך — הטבלה בלי גלילה לרוחב
    if (payFilter.view === 'transfers') return transfers(refresh);
    const q = new URLSearchParams();
    // ‎view‎ ריק — ברירת המחדל של השרת (כספים — ממתין לתשלום; כל השאר — הכל)
    for (const [k, v] of Object.entries(payFilter)) if (v) q.set(k, v === true ? '1' : v);
    // 🔎 החיפוש האחד (17.12.26): כשיש טקסט — כל השלבים ("הכל" בשרת), וגם התשלומים שיצאו לספק, בכל החודשים
    const searching = Boolean(payFilter.supplier.trim());
    if (searching) { q.set('view', 'all'); q.delete('bucket'); }
    if (refresh) q.set('refresh', '1');
    if (!main.querySelector('.pay')) main.innerHTML = loading();
    const r = await api('GET', `/api/priority/payments?${q}`);
    if (!searching) payFilter.view = r.view;
    const paidOn = !searching && r.view === 'pending' && payFilter.bucket === 'paid';
    const pd = paidOn ? await api('GET', `/api/priority/payments/paid?${paidQ()}`).catch((err) => ({ error: err.message }))
      : searching ? await api('GET', `/api/priority/payments/paid?${new URLSearchParams({ q: payFilter.supplier.trim() })}`).catch((err) => ({ error: err.message })) : null;
    if (payFilter.bucket === 'next' && r.view === 'pending') payFilter.bucket = r.bucket;
    const company = (c) => me.companies.find((x) => x.code === c)?.name ?? c;
    // 🏢 (16.12.26) שם קצר לחברה — המילים הראשונות שמבדילות אותה משאר החברות ("אשל", "גשם"); השם המלא בריחוף
    const coShort = (c) => shortName(company(c), me.companies.map((x) => x.name));
    const typeLabel = (k) => r.types.find((t) => t.key === k)?.label ?? k;
    const other = (o) => Object.entries(o ?? {}).map(([cur, v]) => `${shekel(v)} ${esc(cur)}`).join(' · ');
    const money = (t) => `₪${shekel(t.ils)}${Object.keys(t.other ?? {}).length ? ` <span class="muted small">+ ${other(t.other)}</span>` : ''}`;
    // כל חודש שיש בו תשלום (ולפחות שלושת הקרובים); באיחור וחסר תנאי — רק כשיש
    // 🎯 המועד (03.12.26, בהשראת "KPI Stat Card" ו-"Segmented Control" מ-21st.dev): שלושה אריחים — טרם שולם (המועד עבר ולא נמצא
    //    לו תשלום — 06.12.26) · לתשלום ב-15 (ברירת המחדל: הקרוב; לחיצה על הכפתור — ה-15 הבא, ובסוף חוזר; בלי חצים — 06.12.26) · הכל.
    //    "חסר תנאי תשלום" — פס אזהרה, רק לכספים (רק הם מתקנים בפריוריטי)
    const runs = r.runs ?? [];
    const curRun = runs.includes(r.bucket) ? r.bucket : runs.includes(payRun) ? payRun : runs[0] ?? '';
    payRun = curRun;
    const ri = runs.indexOf(curRun);
    const sumOf = (k) => (k === '' ? Object.entries(r.byBucket ?? {}).filter(([b]) => b !== 'unpaid').reduce((a, [, x]) => ({ count: a.count + x.count, ils: a.ils + x.ils }), { count: 0, ils: 0 }) : r.byBucket?.[k] ?? { count: 0, ils: 0 });
    const docs = (n) => (n === 1 ? 'מסמך אחד' : `${n} מסמכים`);
    const kpiBody = (k, tone, label, extra = '') => { const t = sumOf(k); return `<span class="kpi-h"><i class="kpi-dot ${tone}"></i><span>${label}</span>${extra}</span>
        <span class="kpi-v num" data-k="${esc(k || 'all')}" data-to="${Math.round(t.ils)}">₪${Math.round(t.ils).toLocaleString('he-IL')}</span><span class="kpi-n">${docs(t.count)}</span>`; };
    // 🧭 (17.12.26) שלושה אריחים — רק מה שלא שולם: עבר המועד (היה "טרם שולם") · לתשלום ב-15 · כל המועדים. "שולם" — לשונית
    const kpis = r.view !== 'pending' || paidOn || searching ? '' : `<div class="pay-kpis" role="group" aria-label="מה להציג">
      <button type="button" class="kpi" data-b="unpaid" aria-pressed="${r.bucket === 'unpaid'}" title="ה-15 שלו כבר עבר, ולא נמצא לו תשלום">${kpiBody('unpaid', 'bad', 'עבר המועד')}</button>
      <button type="button" class="kpi kpi-run" data-run="${esc(curRun)}" aria-pressed="${r.bucket === curRun}" title="${r.bucket === curRun ? 'לחיצה — ה-15 הבא' : 'להציג'}" aria-label="לתשלום ב-${dmy15(curRun)}${r.bucket === curRun ? ' — לחיצה עוברת ל-15 הבא' : ''}">${kpiBody(curRun, 'brand', `לתשלום ב-<b class="num">${dmy15(curRun)}</b>`, ri === 0 ? ' <span class="kpi-tag">הקרוב</span>' : '')}
        ${runs.length > 1 ? `<span class="kpi-dots" aria-hidden="true">${runs.map((x, k) => `<i${k === ri ? ' class="on"' : ''}></i>`).join('')}</span>` : ''}</button>
      <button type="button" class="kpi" data-b="" aria-pressed="${r.bucket === ''}" title="כל מה שממתין לתשלום, בכל מועדי ה-15 הבאים — בלי מה שהמועד שלו עבר (&quot;עבר המועד&quot;)">${kpiBody('', 'mute', 'כל המועדים')}</button>
    </div>`;
    // 🔒 סגירת הרשימה ל-15 (16.12.26): המועד האחרון להעברה — בין ה-6 ל-10. סגורה — כל מה שמגיע אחר כך עובר ל-15 הבא.
    //    הכפתור — רק לכספים; שאר העובדים רואים רק שהרשימה סגורה
    const rc = r.runClose;
    const closeBar = r.view !== 'pending' || paidOn || searching || (!rc && !r.canConfirm) ? '' : rc
      ? `<div class="pay-closed" role="status">${ui('lock')}<span><b>הרשימה ל-${dmy15(rc.run)} סגורה</b>${rc.at ? ` · נסגרה ב-${dm(rc.at)}${rc.by ? ` על ידי ${esc(rc.by)}` : ''}` : ''}${rc.deferred !== undefined ? ` · ${rc.deferred === 1 ? 'מסמך אחד נדחה' : `${rc.deferred} מסמכים נדחו`} ל-${dmy15(run15(rc.run, 1))}` : ' · מה שמגיע עכשיו — ל-15 הבא'}</span>${r.canConfirm ? `<button type="button" class="btn small ghost pay-run-open">${ui('undo')}<span>פתיחה מחדש</span></button>` : ''}</div>`
      : `<div class="pay-closed open"><span class="muted small">כל מסמך שמגיע עד הסגירה נכנס ל-${dmy15(r.run)}.</span><button type="button" class="btn small pay-run-close">${ui('lock')}<span>סגירת הרשימה ל-${dmy15(r.run)}</span></button></div>`;
    // 🙋 מנהל מחלקה (17.12.26): מי מהעובדים שלו מורשה להזיז תשלומים — כפתור שפותח רשימה עם תיבות סימון
    const mv = r.movers;
    const moversBar = r.view !== 'pending' || paidOn || searching || !mv?.team?.length ? ''
      : `<div class="pay-movers"><button type="button" class="btn small ghost pay-movers-go" aria-haspopup="true">${ui('users')}<span>מי במחלקה מזיז תשלומים${mv.team.some((u) => u.on) ? ` · ${mv.team.filter((u) => u.on).length}` : ''}</span></button></div>`;
    const opt = (v, label, cur) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${esc(label)}</option>`;
    // 💰 שלב 2: ממתין לתשלום · בחשבונית (יצא מהרשימה של פריוריטי, עוד לא שולם) · שולם (120 הימים האחרונים)
    // 🔗 סגירת חשבוניות — רק לכספים (שולם ועוד בלי חשבונית ספק; תזכורות לספק)
    // ✅ "שולם" — לא לשונית (בוטלה 16.12.26): אריח רביעי בממתין לתשלום, עם כל התשלומים לספקים (‎paidBoard‎)
    // 🧾 "בחשבונית" — בוטלה (16.12.26, ישראל: "לא מעניין אותי — אני רואה ומסנן ב'הכל'"); "סגירת חשבוניות" — נשארת
    // הלשוניות — המספר רק ב"ממתין לתשלום", "התאמות ספקים" ו"מוכנות להעברה" (בלי החיפוש; ב"שולם" — בלי מספר)
    if (!searching || !payViews) payViews = { labels: payLabels(r), counts: { pending: r.viewCounts?.pending, closing: r.viewCounts?.closing, transfers: r.transfers ?? 0 } };
    const views = payTabs(searching ? '' : paidOn ? 'paid' : r.view);
    // שולם (ירוק, עם התאריך) או לא שולם (פס אדום בצד) — לכל שורה. תשלום באותו סכום לאותו ספק (עד ₪2) — שולם, בירוק (02.12.26)
    // 🗂️ "הכל" (15.12.26): כל שורה לפי המקום שלה (‎stage‎ — ממתין לתשלום / בחשבונית / שולם)
    const vw = (i) => (r.view === 'all' ? i.stage : r.view);
    const isPaid = (i) => vw(i) === 'paid' || (Boolean(i.paidAt) && !i.paySuggest);
    // המחאה: המספר, ונפרעה (מתי) / טרם נפרעה — לפי "משיכת שק" בדפי הבנק (07.12.26)
    // אמצעי התשלום — מהדוח "תשלומים לספקים", ובלעדיו לפי הקידומת של מספר התשלום
    const kindOf = (i) => i.payKind || (/^CH/i.test(i.paymentRef) ? 'CH' : /^BT/i.test(i.paymentRef) ? 'BT' : '');
    // המחאה (אייקון, המספר, נפרעה / טרם נפרעה) או העברה (אייקון); שולם בלי מע"מ — מסומן
    const checkLine = (i) => {
      const k = kindOf(i);
      const how = k === 'CH' ? `<span class="pay-how">${ui('cheque')}המחאה${i.checkNo ? ` <span class="ltr-inline">${esc(i.checkNo)}</span>` : ''}${i.checkCleared === true ? ` · נפרעה${i.checkClearedOn ? ` ${dm(i.checkClearedOn)}` : ''}` : i.checkCleared === false ? ' · טרם נפרעה' : ''}</span>`
        : k === 'BT' ? `<span class="pay-how">${ui('transfer')}העברה</span>` : '';
      return how || i.exVat ? `<div class="muted small">${how}${i.exVat ? `${how ? ' · ' : ''}<span title="התשלום בסכום שלפני המע״מ — המע״מ ישולם עם חשבונית המס">ללא מע״מ</span>` : ''}</div>` : '';
    };
    // 🏢 "שולם מחשבון אשל" (09.12.26) — הסמל של אשל ושם החברה (להחזיר לה)
    const payerLine = (i) => { const p = i.payer || i.payVia; return p ? `<div class="pay-payer" title="שולם מחשבון ${esc(company(p))} — להחזיר ל${esc(company(p))}"><img src="/img/eshel-mark.svg" alt="" width="16" height="16">מחשבון ${esc(company(p))}</div>` : ''; };
    const payCell = (i) => {
      // 📅 הצעה (07.12.26): תשלום באותו סכום עד חודש לפני הוראת ההעברה — עוד לא "שולם"; 🏦 שולם מאשל — מחשבון של חברה אחרת
      const via = i.payVia ? `<div class="muted small">מ${esc(i.payViaName || i.payVia)}</div>` : '';
      // 💡 הצעה (16.12.26: "אסור שיהיה עמוס — כפתורים עם אייקונים, מינימום טקסט"): תווית אחת — סמל (אשל / ⚠) ותאריך עם "?";
      //    מספר התשלום, מאיזו חברה ובמה — בריחוף
      if (i.paidHow === 'guess' && i.paySuggest) {
        const tip = `${i.payVia && !i.payOrder ? `נראה ששולם מחשבון ${esc(i.payViaName || company(i.payVia))}` : 'נראה ששולם'} · ${esc(i.paymentRef)} · ${dm(i.paidAt)} — באותו סכום לאותו ספק. לבדוק ולאשר`;
        return `<span class="pill p-warn pay-sug" title="${tip}">${i.payVia ? '<img src="/img/eshel-mark.svg" alt="" width="14" height="14">' : ui('alert')}${dm(i.paidAt)}?</span>`;
      }
      if (i.paidHow === 'guess') return `<span class="pill p-ok" title="תשלום ${esc(i.paymentRef)} באותו סכום לאותו ספק — עוד לא הותאם לחשבונית בפריוריטי">שולם ${dm(i.paidAt)}</span><div class="muted small ltr-inline">${esc(i.paymentRef)}</div>${via}${checkLine(i)}<div class="muted small">עוד בלי חשבונית ספק</div>`;
      if (i.paidHow === 'board') return `<span class="pill p-ok" title="התשלום נפתח מהלוח ונסגר בפריוריטי — מחכים לחשבונית המס">שולם ${dm(i.paidAt)}</span><div class="muted small ltr-inline">${esc(i.paymentRef)}</div>${checkLine(i)}<div class="muted small">עוד בלי חשבונית מס</div>`;
      if (vw(i) === 'paid' && i.paidHow === 'manual') return `<span class="pill p-ok">שולם ${dm(i.paidAt)}</span>${i.paymentRef ? `<div class="muted small ltr-inline">${esc(i.paymentRef)}</div>` : ''}<div class="muted small">${i.payOrder ? 'לפי הוראת העברה' : i.payNear ? 'לפי סכום ותאריך · עוד בלי חשבונית ספק' : i.payer || i.payVia ? '' : 'סומן ביד'}</div>${payerLine(i)}${r.canConfirm ? `<button type="button" class="btn small pay-unconfirm" data-ref="${esc(i.ref)}">${ui('undo')}<span>להחזיר לממתין</span></button>` : ''}`;
      if (vw(i) === 'paid') return `<span class="pill p-ok">שולם ${dm(i.paidAt)}</span><div class="muted small ltr-inline">${esc(i.paymentRef)}</div>${payerLine(i)}${checkLine(i)}${i.paidHow === 'amount' ? '<div class="muted small">זוהה לפי סכום</div>' : ''}`;
      if (vw(i) === 'invoiced') return `<span class="pill p-bad">${r.view === 'all' ? 'בחשבונית · ' : ''}לא שולם</span><div class="muted small ltr-inline">${esc((i.invoices ?? []).join(', '))}</div>`;
      return '';
    };
    // 📅 המועד (06.12.26): בלי "באיחור" / "לא שולם" מתחתיו — הצבע של השורה ו"טרם שולם" אומרים את זה. לכספים — התאריך כפתור:
    //    לחיצה ← להזיז את התשלום לחודש אחר (נדחה / הוקדם; רק החודש, היום תמיד ה-15)
    // ‎tail‎ — כפתורי האייקון של הכספים, באותה שורה עם התאריך (16.12.26: "פרופורציונלי, לא בשתי שורות")
    // 👔 מנהל מחלקה (‎canMove = 'dept'‎, 17.12.26) — לדחות או להקדים, אבל לא מועד שקבעה מחלקת הכספים (הוזז ולא על ידי מנהל)
    const finSet = (i) => r.canMove === 'dept' && Boolean(i.moved) && !i.moved.mgr;
    const movable = (i) => r.canMove === 'all' || (r.canMove === 'dept' && !finSet(i));
    // 📅 "תאריך לתשלום" שהכספים קבעו (17.12.26) — במקום המועד המחושב, עם סמל לוח שנה; המחושב ומה נכתב לפריוריטי — בריחוף
    const dayCell = (i, tail = '') => {
      const shown = i.plannedPay || i.payDay;
      const day = shown ? dm(shown) : '<span class="pill p-warn">חסר</span>';
      const ppTip = i.plannedPay ? `תאריך לתשלום שנקבע בלוח${i.plannedPayInPriority ? ' · נכתב בפריוריטי' : ' · עוד לא בפריוריטי'}${i.payDay ? ` · המועד המחושב: ${dm(i.payDay)}` : ''}` : '';
      const pp = i.plannedPay ? `<span class="pay-planned" title="${esc(ppTip)}" aria-label="${esc(ppTip)}">${ui('calendar')}</span>` : '';
      // 🔒 הגיע אחרי שהרשימה ל-15 נסגרה — מנעול עם הסבר בריחוף (בלי שורת טקסט מתחת לתאריך — 06.12.26)
      const lock = i.closedRun ? `<span class="pay-late-lock" title="הגיע אחרי שהרשימה ל-${dmy15(i.closedRun)} נסגרה — עבר ל-15 הבא" aria-label="הגיע אחרי שהרשימה ל-${dmy15(i.closedRun)} נסגרה">${ui('lock')}</span>` : '';
      // הועבר ל-15 אחר — רק התאריך החדש, בלי שורה מתחת (06.12.26: מיותר); המועד המקורי — רק בחלונית ("חזרה למועד המקורי")
      // 📥 נקלט אחרי ה-15 שלו (16.12.26) — עבר ל-15 הבא; המועד לפי התנאים בריחוף
      const late = i.lateEntry && i.calcDay ? `<div class="muted small" title="לפי התנאים — ${esc(dm(i.calcDay))}; נקלט ב-${esc(dm(i.lateEntry))}, ולכן עבר ל-15 הבא">נקלט אחרי ${esc(dm(i.calcDay))}</div>` : '';
      return `<div class="pay-dayrow">${movable(i) ? `<button type="button" class="pay-date num" data-ref="${esc(i.ref)}" data-day="${esc(i.payDay || '')}" data-orig="${esc(i.movedFrom || '')}" data-planned="${esc(i.plannedPay || '')}" data-pw="${i.plannedPayWritable ? '1' : ''}" data-inprio="${i.plannedPayInPriority ? '1' : ''}" aria-haspopup="true" title="להזיז לחודש אחר / תאריך לתשלום">${day}${ui('chevD')}</button>${pp}${lock}` : `${day}${pp}${lock}${finSet(i) ? `<span class="pay-late-lock" title="את המועד קבעה מחלקת הכספים — לשינוי יש לפנות אליה" aria-label="את המועד קבעה מחלקת הכספים">${ui('lock')}</span>` : ''}`}${tail}</div>${late}`;
    };
    // העמודה הראשונה: ממתין — המועד (ו"נראה ששולם"); בחשבונית — החשבונית; שולם — מתי ובמה
    const firstCol = { all: 'איפה זה', pending: 'ישולם ב-', invoiced: 'בחשבונית', paid: 'שולם', closing: 'שולם' }[r.view];
    // 📅 "ישולם ב-" (15.12.26, נעמה: "לא ברור לי המועד שרשום צד ימין") — הכותרת אומרת מה התאריך, וההסבר בריחוף ובשורה מתחתיה
    const PAY_DAY_HINT = 'לפי תנאי התשלום, ב-15 שאחרי';
    // 16.12.26 — בלי השורה "לפי תנאי התשלום…" מתחת לכותרת (ההסבר נשאר בריחוף ובטקסט מעל הטבלה)
    const firstTh = r.view === 'pending' ? `<th scope="col" title="${PAY_DAY_HINT}">${firstCol}</th>` : `<th scope="col">${firstCol}</th>`;
    // 💵 (16.12.26) סכום לפני מע"מ ואחרי מע"מ — שתי עמודות. לפני מע"מ — מהמסמך; מסמך ישן בלי השדה — הכולל חלקי 1.18 (בריחוף)
    const cur = (n, c) => (c === 'ש"ח' ? `₪${shekel(n)}` : `${shekel(n)} ${esc(c)}`);
    const exVatCell = (i) => {
      const known = i.beforeVat !== undefined && i.beforeVat !== null && i.beforeVat !== '';
      if (known) return cur(i.beforeVat, i.currency);
      return i.currency === 'ש"ח' ? `<span title="מחושב — הסכום כולל המע״מ חלקי 1.18">₪${shekel(Math.round((Number(i.amount) || 0) / 1.18 * 100) / 100)}</span>` : '';
    };
    // "הכל": ממתין — התווית והמועד (בלי הכפתורים של כספים — הם בלשונית "ממתין לתשלום"); בחשבונית / שולם — כמו בלשונית שלהם
    const allCell = (i) => (i.stage === 'pending'
      ? `${i.paidHow === 'guess' || i.paidHow === 'board' ? payCell(i) : `<span class="pill p-warn">ממתין לתשלום</span><div class="muted small">${i.payDay ? `ב-${dm(i.payDay)}` : 'חסר תנאי תשלום'}</div>`}`
      : payCell(i));
    // 💡 כפתורי הכספים מתחת למועד — אייקון בלבד, כמו שאר הלוח (16.12.26), ההסבר בריחוף: ✓ שולם · ✕ לא זה (לא יוצע שוב) · 🔗 שיוך לתשלום אחר
    const icoBtn = (cls, icon, label, ref) => `<button type="button" class="pay-ico ${cls}" data-ref="${esc(ref)}" title="${label}" aria-label="${label}">${ui(icon)}</button>`;
    const sugActs = (i) => `<span class="pay-acts">${icoBtn('pay-confirm ok', 'check', 'כן, שולם מזה', i.ref)}${icoBtn('ghost pay-notthis', 'x', 'לא זה — לא יוצע שוב לשורה', i.ref)}${icoBtn('ghost pay-link', 'link', 'שיוך לתשלום אחר', i.ref)}</span>`;
    const sugRow = (i) => i.paidHow === 'guess' && i.paySuggest;
    const dayActs = (i) => (r.canConfirm && !sugRow(i) ? `<span class="pay-acts">${i.paidHow === 'guess' || i.paidHow === 'board' ? icoBtn('pay-confirm ok', 'check', 'שולם בוודאות — להוציא מ\'ממתין לתשלום\'', i.ref) : ''}${i.paidHow === 'board' ? '' : icoBtn('ghost pay-link', 'link', i.paidHow === 'guess' ? 'לא התשלום הזה? לשייך לתשלום אחר שיצא' : 'שיוך לתשלום שכבר יצא (העברה / המחאה)', i.ref)}</span>` : '');
    const first = (i) => (r.view === 'all' ? allCell(i) : r.view === 'pending'
      ? `${dayCell(i, dayActs(i))}${sugRow(i) ? `<div class="pay-dayrow">${payCell(i)}${r.canConfirm ? sugActs(i) : ''}</div>` : i.paidHow === 'guess' || i.paidHow === 'board' ? `<div>${payCell(i)}</div>` : ''}`
      : payCell(i));
    // 🧾 "חשבונית ספק" (כספים ומנהל מערכת): טיוטא שכבר נוצרה — קישור; אחרת כפתור (בינתיים — קבלות סחורה)
    // טיוטא שכבר נוצרה — מי יצר ומתי ("API VPLANS" בפריוריטי בלבל — 02.12.26)
    const invLink = (d) => `<a class="btn small prio" href="${esc(d.link)}" target="_blank" rel="noopener">פתיחה בפריוריטי · <span class="ltr-inline">${esc(d.ivnum)}</span></a>${d.by ? `<div class="muted small">נוצרה ע"י ${esc(d.by)}${d.at ? ` · ${esc(dm(String(d.at).slice(0, 10)))}` : ''}</div>` : ''}`;
    // 🅿️ (10.12.26) בטבלת "ממתין לתשלום" — אייקון פריוריטי, P בעיגול: ירוק — יש חשבונית ספק ועוד לא קושר אליה תשלום
    // (העברה / המחאה); אדום — כל השאר (אין חשבונית, או שכבר יצא תשלום). הקישור / הכפתור — כמו קודם, בלי הכיתוב
    // הסמל של פריוריטי (‎priority-mark.svg‎) בצבעים המקוריים, על רקע לבן בתוך טבעת ירוקה / אדומה (15.12.26)
    const PRIO_MARK = '<svg viewBox="18 -2 226 270"><path fill="#5BCEFB" d="M80 0h4a11 11 0 0 1 11 11v104a10 10 0 0 1-4.6 8.4L40 153a12 12 0 0 1-18-10.3V60A60 60 0 0 1 80 0z"/><path fill="#3B35E3" d="M122 0h46a72 72 0 0 1 72 72v120a13 13 0 0 1-13 13h-42a13 13 0 0 1-13-13V86a13 13 0 0 0-13-13h-37a12 12 0 0 1-12-12V12a12 12 0 0 1 12-12z"/><path fill="#A040FA" d="M105 137h41a12 12 0 0 1 12 12v46a12 12 0 0 1-12 12h-36a12 12 0 0 0-12 12v34a12 12 0 0 1-12 12H42a12 12 0 0 1-12-12v-41a75 75 0 0 1 75-75z"/></svg>';
    const prioP = (ok) => `<span class="prio-p ${ok ? 'pp-ok' : 'pp-bad'}" aria-hidden="true">${PRIO_MARK}</span>`;
    const prioPaid = (i) => Boolean(r.toPayment?.made?.[i.ref] || i.paymentRef);
    const prioLink = (i, href, title) => `<a class="btn small icon-only prio-go" href="${esc(href)}" target="_blank" rel="noopener" title="${esc(title)}" aria-label="${esc(title)}">${prioP(!prioPaid(i))}</a>`;
    const invCell = (i) => {
      const d = r.toInvoice?.drafts?.[i.ref];
      if (d) return `${prioLink(i, d.link, `חשבונית ספק ${d.ivnum} — פתיחה בפריוריטי${d.by ? ` · נוצרה ע"י ${d.by}` : ''}`)}`;
      // חשבון עסקה — המשיכה לחשבונית ספק במסך שלו בפריוריטי (מהלוח — עוד לא)
      const deal = r.toInvoice?.deals?.[i.ref];
      if (deal) return `<a class="btn small prio" href="${esc(deal)}" target="_blank" rel="noopener" title="המשיכה לחשבונית ספק — במסך בפריוריטי">חשבון עסקה בפריוריטי ${ui('ext')}</a>`;
      // השורה היא חשבונית ספק פתוחה (שהמסמך שלה לא היה בלוח) — היא עצמה
      const gi = r.toInvoice?.invoices?.[i.ref];
      if (gi) return prioLink(i, gi, `חשבונית ספק ${i.docno} — פתיחה בפריוריטי (עוד לא שולמה)`);
      return r.toInvoice?.types.includes(i.type) ? `<button type="button" class="btn small icon-only prio-go pay-inv-go" title="אין עדיין חשבונית ספק — לפתוח בפריוריטי">${prioP(false)}<span class="sr-only">חשבונית ספק</span></button>` : '';
    };
    // 💸 "תשלום" (כספים ומנהל מערכת): העברה בנקאית / המחאה לפני החשבונית — שני כפתורים; תשלום שכבר נפתח — קישור
    const payLink = (d) => `<a class="btn small prio" href="${esc(d.link)}" target="_blank" rel="noopener" title="${esc(d.label)}">${d.kind === 'ch' ? 'המחאה' : 'העברה'} ${d.final ? 'שולמה' : 'בפריוריטי'} · <span class="ltr-inline">${esc(d.ivnum)}</span></a>`;
    // ✉️ "הוראת העברה" (07.12.26) — מכתב לבנק, לפי הצורך (לא לכל העברה): הסכום, הניכוי, הנטו ובמילים — מחושבים וממולאים
    // 🚦 (10.12.26) הצבע לפי סבב החתימות: נשלחה וממתינה — אדום; אושרה — ירוק
    const LETTER_ST = { pending: ['lt-sent', 'נשלחה לחתימה — ממתינה'], approved: ['lt-ok', 'אושרה — לחיצה מורידה את ה-PDF החתום'] };
    const letterBtn = (ref) => {
      const [cls, st] = LETTER_ST[r.toPayment?.letters?.[ref]] ?? ['', ''];
      const t = `${st ? `${st} · ` : ''}הוראת העברה — מכתב לבנק (PDF): הסכום, הניכוי במקור, הנטו ובמילים`;
      return `<button type="button" class="btn small icon-only pay-letter-go ${cls}" title="${t}" aria-label="${t}">${ui('page')}</button>`;
    };
    const paintLetter = (ref, status) => {
      if (r.toPayment) { r.toPayment.letters ??= {}; if (status) r.toPayment.letters[ref] = status; else delete r.toPayment.letters[ref]; }
      for (const b of main.querySelectorAll(`.pay-pay[data-ref="${CSS.escape(ref)}"] .pay-letter-go`)) b.outerHTML = letterBtn(ref);
    };
    // ✅ (10.12.26) שורה שמוצגת "שולם" — בלי העברה, המחאה והוראת העברה (רק מה שכבר נפתח: הקישור, והמכתב אם כבר נשלח לחתימה)
    const payGoCell = (i) => {
      const d = r.toPayment?.made?.[i.ref];
      const paid = isPaid(i);
      const sentLetter = Boolean(r.toPayment?.letters?.[i.ref]);
      if (d) return `${payLink(d)}${d.kind === 'ch' || (paid && !sentLetter) ? '' : letterBtn(i.ref)}`;
      if (paid) return sentLetter ? letterBtn(i.ref) : '';
      if (i.paidHow === 'board') return '';
      return `<span class="pay-pay-btns"><button type="button" class="btn small icon-only prio pay-pay-go" data-kind="bt" title="העברה בנקאית (BT)" aria-label="העברה בנקאית (BT)">${ui('transfer')}</button><button type="button" class="btn small icon-only prio pay-pay-go" data-kind="ch" title="המחאה (CH)" aria-label="המחאה (CH)">${ui('cheque')}</button>${letterBtn(i.ref)}</span>`;
    };
    // 🔗 סגירת חשבוניות (03.12.26): תשלום · סוג · ספק · מסמך · סכום · פרויקט · חברה · חשבונית במייל · תזכורת לספק · חשבונית ספק.
    // חשבונית שהגיעה במייל — כפתור שפותח את חלון "חשבונית ספק" מלא; גרירת קובץ לשורה — נקרא, והחלון נפתח מלא עם הקובץ בנספחים
    // 🧾 (16.12.26 — "שיהיה יותר בגדול האייקון של החשבונית", בלי גלילה לרוחב): כפתור אחד — אייקון חשבונית גדול ירוק והמספר; ההסבר בריחוף
    const mailCell = (i) => (i.mailInvoice
      ? `<button type="button" class="pay-mail-go pay-mail-big" data-mail="${i.mailInvoice.id}" title="יש חשבונית במייל שסוגרת את התשלום — לפתוח את חלון חשבונית ספק איתה" aria-label="חשבונית ${esc(i.mailInvoice.number || '')} במייל — לפתוח את חלון חשבונית ספק">${ui('invoice')}<span class="ltr-inline">${esc(i.mailInvoice.number || '—')}</span></button>`
      : '<span class="muted small">—</span>');
    const nagCell = (i) => {
      const n = i.nag;
      if (!n.on) return '<span class="muted small">—</span>';
      const k = esc(n.key);
      if (n.missing) return `<span class="pay-nag-row"><span class="pill p-warn" title="אין מייל בכרטיס הספק">${ui('alert')} אין מייל</span><button type="button" class="pay-ico pay-nag-mail" data-key="${k}" data-sup="${esc(i.supplier.name || i.supplier.code)}" title="להוסיף מייל לכרטיס הספק" aria-label="להוסיף מייל לכרטיס הספק">${ui('plus')}</button></span>`;
      const status = n.stopped === 'max' ? `<span class="pill p-bad" title="${n.count} תזכורות בלי תשובה — לטפל ביד">${ui('alert')} ${n.count} בלי תשובה</span>`
        : n.count ? `<span class="small" title="נשלחו ${n.count} תזכורות · האחרונה ב-${dm(n.last)}">נשלחו ${n.count} · ${dm(n.last)}</span>` : n.next ? `<span class="muted small">תצא ב-${dm(n.next)}</span>` : '<span class="muted small">עוד לא נשלחה</span>';
      return `<span class="pay-nag-row">${status}<button type="button" class="pay-ico pay-nag" data-key="${k}" data-a="send" title="לשלוח תזכורת עכשיו — מייל לספק: טרם התקבלה חשבונית מס" aria-label="לשלוח תזכורת לספק עכשיו">${ui('mail')}</button></span>`;
    };
    const COLS = [['pay', 'תשלום'], ['type', 'סוג'], ['sup', 'ספק'], ['doc', 'מסמך'], ['amount', 'סכום'], ['company', 'חברה'], ['mail', 'במייל'], ['nag', 'תזכורת']];
    const sortVal = {
      pay: (i) => i.paidAt || '', type: (i) => typeLabel(i.type), sup: (i) => i.supplier.name || i.supplier.code, doc: (i) => i.docno,
      amount: (i) => Number(i.amount) || 0, project: (i) => i.project?.name ?? '', company: (i) => company(i.company),
      mail: (i) => (i.mailInvoice ? 1 : 0), nag: (i) => (i.nag.on ? (i.nag.missing ? 1000 : 0) + (i.nag.count ?? 0) : -1)
    };
    const sortClosing = (list) => {
      const f = sortVal[closeSort.key] ?? sortVal.pay;
      const sign = closeSort.dir === 'asc' ? 1 : -1;
      return [...list].sort((a, b) => { const x = f(a), y = f(b); return sign * (typeof x === 'number' ? x - y : String(x).localeCompare(String(y), 'he')); });
    };
    const closingHead = `<tr>${COLS.map(([k, label]) => `<th scope="col" aria-sort="${closeSort.key === k ? (closeSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}"><button type="button" class="pay-sort" data-k="${k}">${esc(label)}<span aria-hidden="true">${closeSort.key === k ? (closeSort.dir === 'asc' ? '▲' : '▼') : '↕'}</span></button></th>`).join('')}<th scope="col"><span class="sr-only">חשבונית ספק</span></th></tr>`;
    // 💡 הצעה (06.12.26): נמצא תשלום באותו סכום (מההעברות וההמחאות מתחילת 2026) — "שולם" לאשר, "שיוך אחר" לתקן
    const proposalCell = (i) => (i.proposal
      ? `<div><span class="pill ${i.ambiguous ? 'p-warn' : 'p-brand'}" title="תשלום באותו סכום לאותו ספק — עוד לא אושר">${ui('alert')} ${i.ambiguous ? 'הצעה — לבדיקה' : 'הצעה · לפי סכום'}</span>${i.exVat ? '<div class="muted small">ללא מע״מ</div>' : ''}</div>${r.canConfirm ? `<div class="pay-acts">${icoBtn('pay-confirm ok', 'check', 'זה התשלום — לסמן שולם', i.ref)}${icoBtn('ghost pay-link', 'link', 'לא התשלום הזה? לשייך לתשלום אחר שיצא', i.ref)}</div>` : ''}`
      : '');
    // 🧾 תשלום בלי חשבונית (סעיף 15, 10.12.26): הוראת קבע / העברה / המחאה שאין עליה מסמך בלוח. "יש כבר חשבונית" — חשבונית ספק פתוחה
    // באותו סכום (רק לשייך); "לבדיקה" — הוראת קבע ועוד העברה באותו סכום (אולי שולם פעמיים)
    const PAY_KIND = { ST: 'הוראת קבע', BT: 'העברה', CH: 'המחאה' };
    // 🔁 (16.12.26) הסוג — אייקון ומילה קצרה: הו"ק (הוראת קבע) · העברה · המחאה; "בלי חשבונית" — בריחוף
    const KIND_SHORT = { ST: 'הו״ק', BT: 'העברה', CH: 'המחאה' };
    const KIND_ICON = { ST: 'standing', BT: 'transfer', CH: 'cheque' };
    const kindPill = (i) => `<span class="pill p-warn pay-kind" title="${esc(PAY_KIND[i.payKind] ?? '')} בלי חשבונית">${KIND_ICON[i.payKind] ? ui(KIND_ICON[i.payKind]) : ''}<span>${esc(KIND_SHORT[i.payKind] ?? '')}</span></span>`;
    // 🔗 (16.12.26 — "במקום רק לשייך, אייקון של הקישור"): החשבונית הקיימת — אייקון ומספר, והשיוך — כפתור אייקון; ההסבר בריחוף
    const unbilledCell = (i) => `${(i.existing ?? []).map((x) => `<div class="pay-ex"><span class="pay-ex-iv" title="יש כבר חשבונית ספק פתוחה של הספק באותו סכום — אין צורך בחדשה">${ui('invoice')}<span class="ltr-inline">${esc(x.ivnum)}</span></span><button type="button" class="pay-ico pay-link-ex" data-ref="${esc(i.ref)}" data-iv="${esc(x.ivnum)}" title="רק לשייך — לסמן את התשלום ב'תשלומים לחשבונית' של ${esc(x.ivnum)}" aria-label="רק לשייך ל-${esc(x.ivnum)}">${ui('link')}</button></div>`).join('')}${(i.twins ?? []).length ? `<div><span class="pill p-warn" title="לבדיקה — אולי שולם פעמיים: עוד תשלום לאותו ספק באותו סכום, קרוב בזמן (${esc(i.twins.join(', '))})">${ui('alert')} לבדיקה</span></div>` : ''}`;
    const closingRow = (i) => `<tr class="pay-paid pay-close-r${i.proposal ? ' pay-prop' : ''}${i.mailInvoice ? ' pay-hit' : ''}" data-ref="${esc(i.ref)}" data-co="${esc(i.company)}" data-sup="${esc(i.supplier.code)}">
        <td class="num pay-day" data-label="תשלום">${i.paymentRef ? `<b class="ltr-inline">${esc(i.paymentRef)}</b><div class="muted small">${dm(i.paidAt)}</div>` : `<b>${dm(i.paidAt) || '—'}</b>`}${i.checkNo ? `<div class="muted small">המחאה ${esc(i.checkNo)}</div>` : ''}${proposalCell(i)}</td>
        <td class="pay-type" data-label="סוג">${i.unbilled ? kindPill(i) : `<span class="pill p-brand">${esc(typeLabel(i.type))}</span>`}</td>
        <td class="pay-sup" data-label="ספק">${esc(i.supplier.name || i.supplier.code)}${i.unbilled && i.details ? `<div class="muted small">${esc(i.details)}</div>` : ''}${i.project?.name ? `<div class="muted small pay-proj" title="פרויקט">${ui('building')}${esc(i.project.name)}</div>` : ''}</td>
        <td data-label="מסמך">${i.unbilled ? (i.payKind === 'ST' ? `<span class="muted small">תנועה <span class="ltr-inline">${esc(i.docno)}</span></span>` : '<span class="muted small">—</span>') : `<span class="ltr-inline">${esc(i.docno)}</span>`}${i.unbilled ? unbilledCell(i) : ''}</td>
        <td class="num pay-amt" data-label="סכום">${i.currency && i.currency !== 'ש"ח' ? `${shekel(i.amount)} ${esc(i.currency)}` : `₪${shekel(i.amount)}`}</td>
        <td data-label="חברה" title="${esc(company(i.company))}">${esc(coShort(i.company))}</td>
        <td data-label="חשבונית במייל" class="pay-mail-c">${mailCell(i)}</td>
        <td data-label="תזכורת לספק" class="pay-nag-c">${nagCell(i)}</td>
        <td class="pay-inv" data-label="חשבונית ספק" data-ref="${esc(i.ref)}">${i.draft ? invLink(i.draft) : invCell(i)}</td>
      </tr>`;
    // 📏 (16.12.26 — "לקצר את החלק העליון"): הסיכום — שורה דקה אחת; מצב התזכורות לספקים בסופה, וההסבר ב-ⓘ
    const nagText = (c) => (c.enabled
      ? `מה-${c.day} בחודש, כל ${c.everyDays === 1 ? 'יום' : `${c.everyDays} ימים`}, עד ${c.maxTimes} פעמים, עד שהחשבונית מגיעה לאינבויס${c.mailbox ? ` (<span class="ltr-inline">${esc(c.mailbox)}</span>)` : ''}. ${c.via === 'mailbox' ? 'נשלחות מתיבת האינבויס.' : c.via === 'user' ? `נשלחות מ-<span class="ltr-inline">${esc(c.from)}</span>, והתשובה — לאינבויס.` : 'נשלחות משרת הדואר של משימון, והתשובה — לאינבויס.'} (טרם התקבלה חשבונית מס על תשלום)`
      : 'מנהל המערכת מפעיל בהגדרות משימון פריוריטי ("התאמות ספקים"). אפשר לשלוח לספק ביד מכל שורה.');
    const nagLine = (c) => (c ? `<span class="pay-nagline">${ui('mail')}תזכורות לספקים: <b>${c.enabled ? 'פעילות' : 'כבויות'}</b><span data-info>${nagText(c)}</span></span>` : '');
    // אין מאיפה לשלוח — אזהרה גלויה (העובד צריך לטפל)
    const nagNote = (c) => (c?.enabled && !['mailbox', 'user', 'smtp'].includes(c.via) ? `<p class="note">${ui('mail')} <b>תזכורות לספקים: אין מאיפה לשלוח</b> — לחבר את תיבת האינבויס למשימון.</p>` : '');
    const closingStats = (list) => {
      const ils = list.filter((i) => !i.currency || i.currency === 'ש"ח').reduce((a, i) => a + (Number(i.amount) || 0), 0);
      const mail = list.filter((i) => i.mailInvoice).length;
      const stuck = new Set(list.filter((i) => i.nag.on && (i.nag.stopped === 'max' || i.nag.missing)).map((i) => i.nag.key)).size;
      const props = list.filter((i) => i.proposal).length;
      const nodoc = list.filter((i) => i.unbilled).length;
      return `<div class="pay-strip"><span>בלי חשבונית${nodoc ? ` (${nodoc} בלי מסמך)` : ''}<b class="num">₪${shekel(ils)}</b></span>${props ? `<span>הצעות לאישור<b class="num">${props}</b></span>` : ''}<span>חשבונית מחכה במייל<b class="num">${mail}</b></span><span>ספקים לטפל ביד<b class="num">${stuck}</b></span>${nagLine(r.closing)}</div>`;
    };
    const shown = r.items;
    // 🔎 החיפוש האחד — שדה אחד, בכל הלשוניות; התוצאות: המסמכים בכל השלבים (עם "איפה זה"), ומתחתם התשלומים שיצאו לספק
    const searchBox = `<label class="pay-q"><span class="sr-only">חיפוש בכל התשלומים</span>${ui('search')}<input data-q type="search" value="${esc(payFilter.supplier)}" placeholder="חיפוש בהכל — ספק, מסמך, חשבונית, מספר תשלום או סכום" autocomplete="off"></label>`;
    // 💰 ב"ממתין" — מה שזוהה ששולם (ירוק) לא בסכום (09.12.26), רק במספר המסמכים
    const ilsOf = (xs) => xs.reduce((s, i) => s + (i.currency === 'ש"ח' && !(r.view === 'pending' && (i.paidHow === 'guess' || i.paidHow === 'board')) ? Number(i.amount) || 0 : 0), 0);
    const paidOutNote = r.paidOut?.count ? ` <span class="muted small">(מתוכם ${r.paidOut.count === 1 ? 'אחד שולם' : `${r.paidOut.count} שולמו`} — ₪${shekel(r.paidOut.ils)}, לא בסכום)</span>` : '';
    const rows = r.view === 'closing' ? sortClosing(r.items).map(closingRow).join('') : shown.map((i) => `<tr class="${isPaid(i) ? 'pay-paid' : 'pay-unpaid'}">
        ${r.view === 'pending' ? `<td class="num pay-day" data-label="ישולם ב-" title="${PAY_DAY_HINT}">${first(i)}</td>` : `<td class="num pay-day" data-label="${firstCol}">${first(i)}</td>`}
        <td class="num pay-entered" data-label="תאריך קליטה" title="מתי נקלט בפריוריטי">${dm(i.entered)}</td>
        <td class="pay-type" data-label="סוג"><span class="pill p-brand">${esc(typeLabel(i.type))}</span></td>
        <td class="pay-sup" data-label="ספק">${esc(i.supplier.name || i.supplier.code)}${me.companies.length > 1 || r.scope === 'mine' ? `<div class="muted small">${esc(company(i.company))}</div>` : ''}</td>
        <td data-label="מסמך"><span class="ltr-inline">${esc(i.docno)}</span>${i.booknum ? `<div class="muted small">אסמכתא ${esc(i.booknum)}</div>` : ''}</td>
        <td class="num" data-label="תאריך · תנאי">${dm(i.date)}${i.terms ? `<div class="muted small">${esc(i.terms)}</div>` : ''}</td>
        <td class="num pay-amt-ex" data-label="סכום לפני מע״מ">${exVatCell(i)}</td>
        <td class="num pay-amt" data-label="סכום אחרי מע״מ">${cur(i.amount, i.currency)}${i.partialInvoiced ? `<div class="muted small" title="${esc(i.invoices.join(', '))}">היתרה שלא בחשבונית, מתוך ₪${shekel(i.total)}</div>` : ''}</td>
        <td data-label="פרויקט">${esc(i.project.name)}</td>
        <td data-label="יוזם">${esc(i.initiatorName || '')}${i.mine && r.scope !== 'mine' ? ' <span class="pill p-ok">שלך</span>' : !i.mine && i.inProject && r.scope !== 'all' ? ` <span class="pill p-brand">${ui('building')}בפרויקט שלך</span>` : ''}</td>
        ${r.toInvoice ? `<td class="pay-inv" data-label="חשבונית ספק" data-ref="${esc(i.ref)}">${invCell(i)}</td>` : ''}
        ${r.toPayment ? `<td class="pay-pay" data-label="תשלום" data-ref="${esc(i.ref)}">${payGoCell(i)}</td>` : ''}
      </tr>`).join('');
    // תקלת קריאה מפריוריטי — ביומן השרת בלבד, לא על המסך (07.12.26: "מיותר" — העובד לא יכול לפתור אותה)
    const intro = r.view === 'closing'
      ? 'כל תשלום שיצא ועדיין אין עליו חשבונית ספק — מהלוח, וגם הוראות קבע, העברות והמחאות בלי מסמך (מכרטיסי הספקים בפריוריטי). משמאל — החשבוניות מתיבת האינבויס: לגרור חשבונית לשורה, או ללחוץ על השורה. "הצעה" — נמצאה העברה / המחאה מתחילת 2026 באותו סכום לאותו ספק: "שולם" מאשר, "שיוך אחר" מתקן. חשבונית שהגיעה במייל — בכפתור בשורה. אפשר גם לגרור לשורה קובץ של החשבונית (סריקה, PDF או צילום מסך).'
      : r.scope === 'all'
      ? `מה נכלל: קבלות סחורה סופיות (רק מה שעוד לא בחשבונית ספק), חשבונות חלקיים מאושרים, חשבונות עסקה מאושרים וחשבוניות ספק שעוד לא שולמו. "ישולם ב-" — ${PAY_DAY_HINT} (סוף החודש ועוד ימי התנאי).${r.canConfirm ? ' תשלום שיוצא ב-15 אחר — לוחצים על התאריך בשורה ומזיזים לחודש אחר.' : ''}`
      : r.scope === 'team' ? 'מה שאתה והעובדים במחלקה שלך העברתם לתשלום (קבלות סחורה, חשבונות חלקיים, חשבונות עסקה) — ומתי צפוי התשלום.'
      : r.items.length ? 'מה שהעברת לתשלום (קבלות סחורה, חשבונות חלקיים, חשבונות עסקה) — ומתי צפוי התשלום.'
        : 'אין כרגע מסמכים שהעברת לתשלום ומחכים לתשלום. אם יש ולא מופיעים — כנראה שם המשתמש שלך בפריוריטי לא מקושר למשימון; פנו למנהל המערכת.';
    const paidHtml = paidOn ? paidBoard(pd, company, opt) : '';
    const xlsxHref = paidOn ? `/api/priority/payments/paid?${paidQ()}&format=xlsx` : `/api/priority/payments?${new URLSearchParams([...q].filter(([k]) => k !== 'refresh'))}&format=xlsx`;
    main.innerHTML = `<div class="pay">
      <div class="chain-h pay-head"><div><h1>${{ all: 'תשלומים', team: 'תשלומים — המחלקה שלי' }[r.scope] ?? 'התשלומים שלי'}</h1><p class="muted">${esc(intro)}</p></div>
        <div class="row-actions"><button class="btn pay-refresh" type="button">${ui('refresh')}<span>רענון מפריוריטי</span></button><a class="btn" download href="${xlsxHref}" title="${paidOn ? 'מה שמוצג עכשיו — החודש או תוצאות החיפוש, וגיליון לכל חודש' : 'מה שמוצג עכשיו — גיליון לכל חברה'}">${ui('download')}<span>ייצוא לאקסל</span></a>${r.toPayment ? `<button class="btn pay-nobank" type="button" title="ספקים בלוח שאין להם חשבון בנק בכרטיס הספק בפריוריטי — להשלים שם (המקור היחיד להוראת העברה)">ספקים בלי חשבון בנק</button>` : ''}${r.toPayment ? `<a class="btn" download href="/api/priority/payments?${new URLSearchParams([...q].filter(([k]) => k !== 'refresh'))}&format=pdf" title="לבנק המלווה / לשותפים: מה שמוצג עכשיו — הטבלה, ולכל שורה דף חוצץ (העברה מספר N) וכל הסריקות מפריוריטי. נאסף מפריוריטי — יכול לקחת כמה דקות">${ui('download')}<span>ייצוא עם נספחים (PDF)</span></a>` : ''}</div></div>
      <div class="pay-bar"><div class="seg pay-views" role="radiogroup" aria-label="לשוניות">${views}</div>${searchBox}</div>
      ${searching ? `<p class="muted small pay-q-note">תוצאות החיפוש — מכל השלבים: ממתין לתשלום, בחשבונית ספק ושולם (ליד כל שורה — איפה זה), ומתחת התשלומים שיצאו לספק. <button type="button" class="btn small ghost pay-q-x">${ui('x')}<span>ניקוי החיפוש</span></button></p>`
        : r.view === 'pending' ? closeBar + moversBar + kpis : r.view === 'closing' ? nagNote(r.closing) : ''}
      ${paidOn ? paidHtml : `<div class="grid-form pay-f">
        <label>סוג<select data-f="type">${opt('', 'הכל', payFilter.type)}${r.types.map((t) => opt(t.key, t.label, payFilter.type)).join('')}</select></label>
        ${r.facets.companies.length > 1 || payFilter.company ? `<label>חברה<select data-f="company">${opt('', 'כל החברות', payFilter.company)}${r.facets.companies.map((c) => opt(c, company(c), payFilter.company)).join('')}</select></label>` : ''}
        <label>פרויקט<select data-f="project">${opt('', 'כל הפרויקטים', payFilter.project)}${r.facets.projects.map((p, _, all) => opt(p.key, all.filter((q) => q.name === p.name).length > 1 ? `${p.name} · ${company(p.company)}` : p.name, payFilter.project)).join('')}</select></label>
        ${r.scope !== 'mine' ? `<label class="pay-mine"><span><input type="checkbox" data-f="mine" ${payFilter.mine ? 'checked' : ''}> רק מה שיזמתי</span></label>` : ''}
      </div>
      <div class="pay-body">
        <section class="panel"><div class="panel-h"><h2>${searching ? `נמצאו ${docs(r.items.length)}` : `${r.items.length} מסמכים · ${money(r.totals.all)}${paidOutNote}`}</h2><p>כולל מע״מ. עודכן ${fmtAt(r.at)}${r.refreshing ? ' · <span class="pill p-brand">מתעדכן מפריוריטי ברקע…</span>' : ''}.</p></div>
          ${r.view === 'closing' && (rows || !searching) ? `${rows ? closingStats(r.items) : ''}<div class="pay-close-wrap">${rows ? `<div class="scroll"><table class="t pay-t pay-close-t"><thead>${closingHead}</thead><tbody>${rows}</tbody></table></div>` : '<p class="muted">אין כרגע תשלום שמחכה לחשבונית ספק.</p>'}<aside class="pay-inbox" aria-label="חשבוניות מהאינבויס"><h3>${ui('mail')} מהאינבויס</h3><p class="muted small" data-info>חשבוניות מס שעוד לא נפתחה מהן חשבונית ספק. לגרור לשורה של אותו ספק (עם שיוך לתשלום), או "חשבונית ספק" — בלי שיוך.</p><label class="pay-inbox-q"><span class="sr-only">חיפוש באינבויס</span><input type="search" class="pay-inbox-s" placeholder="חיפוש — ספק, מספר, סכום, ח.פ." autocomplete="off"></label><p class="muted small pay-inbox-n" aria-live="polite" hidden></p><ul class="pay-inbox-l"><li class="muted small">טוען…</li></ul></aside></div>`
            : rows ? `<div class="scroll"><table class="t pay-t"><thead><tr>${firstTh}<th scope="col" title="מתי נקלט בפריוריטי">תאריך קליטה</th><th scope="col">סוג</th><th scope="col">ספק</th><th scope="col">מסמך</th><th scope="col">תאריך · תנאי</th><th scope="col">סכום לפני מע״מ</th><th scope="col">סכום אחרי מע״מ</th><th scope="col">פרויקט</th><th scope="col">יוזם</th>${r.toInvoice ? '<th scope="col">חשבונית ספק</th>' : ''}${r.toPayment ? '<th scope="col">תשלום</th>' : ''}</tr></thead><tbody>${rows}</tbody></table></div>` : `<p class="muted">${r.view === 'pending' ? 'אין מסמכים במועד הזה.' : r.view === 'closing' ? 'אין כרגע תשלום שמחכה לחשבונית ספק.' : 'אין מסמכים כאן.'}</p>`}
        </section>
        ${searching ? paidBoard(pd, company, opt, true) : ''}
      </div>`}</div>`;

    main.querySelector('.pay-views').addEventListener('click', (e) => {
      const c = e.target.closest('.pay-v');
      if (c) goTab(c.dataset.v);
    });
    // 🔎 החיפוש האחד — אחרי הפסקה בהקלדה; ריק — חזרה ללשונית
    let qTyping = null;
    const qInput = main.querySelector('[data-q]');
    qInput.addEventListener('input', () => {
      clearTimeout(qTyping);
      qTyping = setTimeout(() => { payFilter.supplier = qInput.value; payments().then(() => { const n = main.querySelector('[data-q]'); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }); }, 350);
    });
    main.querySelector('.pay-q-x')?.addEventListener('click', () => { payFilter.supplier = ''; payments().then(() => main.querySelector('[data-q]')?.focus()); });
    // האריחים: לחיצה על הכפתור עצמו (בלי חצים — 06.12.26) — כשה-15 כבר מוצג, ה-15 הבא (ובסוף — חזרה לקרוב)
    const go = (b, focus) => { payFilter.bucket = b; return payments().then(() => main.querySelector(focus)?.focus()); };
    main.querySelector('.pay-kpis')?.addEventListener('click', (e) => {
      const runBtn = e.target.closest('.kpi-run');
      if (runBtn) { const n = r.bucket === curRun ? runs[(ri + 1) % runs.length] : curRun; payRun = n; go(n, '.kpi-run'); return; }
      const k = e.target.closest('.kpi[data-b]');
      if (k) go(k.dataset.b, `.kpi[data-b="${k.dataset.b}"]`);
    });
    // שקעים: חצים במקלדת עוברים בין האפשרויות (כמו ‎radiogroup‎)
    main.querySelectorAll('.seg').forEach((g) => g.addEventListener('keydown', (e) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
      const os = [...g.querySelectorAll('.seg-o')];
      const at = os.indexOf(document.activeElement);
      const n = os[(at + (e.key === 'ArrowLeft' ? 1 : -1) + os.length) % os.length];
      if (n) { e.preventDefault(); n.click(); }
    }));
    // הסכומים באריחים נספרים מהערך הקודם לחדש (בלי — כשמבקשים פחות תנועה)
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    main.querySelectorAll('.kpi-v[data-to]').forEach((el) => {
      const to = Number(el.dataset.to);
      const from = kpiShown.get(el.dataset.k) ?? (still ? to : 0);
      kpiShown.set(el.dataset.k, to);
      if (still || from === to) return;
      const t0 = performance.now();
      const tick = (now) => {
        const p = Math.min(1, (now - t0) / 700);
        el.textContent = `₪${Math.round(from + (to - from) * (1 - (1 - p) ** 4)).toLocaleString('he-IL')}`;
        if (p < 1) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    let typing = null;
    // ✅ "שולם": החיפוש (על כל החודשים), החודש והסינון; לחיצה על "איך שולם" — הפרטים
    let paidTyping = null;
    main.querySelector('.paid-f')?.addEventListener('input', (e) => {
      const el = e.target.closest('[data-p]');
      if (!el) return;
      paidFilter[el.dataset.p] = el.value;
      clearTimeout(paidTyping);
      paidTyping = setTimeout(() => payments().then(() => { const n = main.querySelector(`[data-p="${el.dataset.p}"]`); if (n) { n.focus(); if (n.type === 'search') n.setSelectionRange(n.value.length, n.value.length); } }), el.type === 'search' ? 350 : 0);
    });
    main.querySelector('.paid-t')?.addEventListener('click', (e) => {
      const b = e.target.closest('.paid-how');
      if (b) paidDetail(b, popAt);
    });
    main.querySelector('.pay-f')?.addEventListener('input', (e) => {
      const el = e.target.closest('[data-f]');
      if (!el) return;
      payFilter[el.dataset.f] = el.type === 'checkbox' ? el.checked : el.value;
      clearTimeout(typing);
      typing = setTimeout(() => payments().then(() => { const n = main.querySelector(`[data-f="${el.dataset.f}"]`); if (n && el.type === 'search') { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } }), el.type === 'search' ? 350 : 0);
    });
    // רענון ברקע רץ עכשיו — מציגים את הנתונים הקודמים, ואחרי כמה שניות מביאים את החדשים (בלי לגעת בפריוריטי מהדפדפן)
    clearTimeout(payPoll);
    if (r.refreshing) payPoll = setTimeout(() => { if (routeOf() === 'payments' && main.querySelector('.pay')) payments().catch(() => {}); }, 15000);
    // 🧾 חשבונית ספק: לחיצה ← חלון (רק בו ההצעות): חשבוניות מהמייל של הספק לפי הח.פ., הקבלות הפתוחות של אותו ספק (כמה לחשבונית
    // אחת), ומספר החשבונית ← "פתיחה בפריוריטי": טיוטא עם הקבלות משוכות והקובץ מהמייל בנספחים ← נפתחת בלשונית חדשה
    // 🔗 "רק לשייך": התשלום ← "תשלומים לחשבונית" של חשבונית ספק פתוחה באותו סכום (בלי חשבונית חדשה)
    const linkExisting = (b) => {
      b.disabled = true;
      return api('POST', '/api/priority/payments/to-invoice/link-existing', { ref: b.dataset.ref, ivnum: b.dataset.iv })
        .then((res) => { toast(`שויך ל-${res.ivnum} — יצא מהתאמות ספקים`); b.closest('dialog')?.close(); return payments(); })
        .catch((err) => { b.disabled = false; toast(err.message, true); if (err.data?.link) window.open(err.data.link, '_blank', 'noopener'); });
    };
    const openInvoiceDialog = async (cell, { mailId = null, file = null } = {}) => {
      const go = cell.querySelector('.pay-inv-go');
      const goLabel = go?.querySelector('span');
      if (go) { go.disabled = true; goLabel.textContent = 'רגע…'; }
      let o;
      try { o = await api('GET', `/api/priority/payments/to-invoice?ref=${encodeURIComponent(cell.dataset.ref)}`); }
      catch (err) { toast(err.message, true); if (go) { go.disabled = false; goLabel.textContent = 'חשבונית ספק'; } return; }
      if (go) { go.disabled = false; goLabel.textContent = 'חשבונית ספק'; }
      if (o.existing) { cell.innerHTML = invLink(o.existing); window.open(o.existing.link, '_blank', 'noopener'); return; }
      // מסגירת חשבוניות: החשבונית מהמייל שנלחצה — מסומנת (והמספר, התאריך וההקצאה שלה ממלאים את השדות)
      if (mailId && o.mails.some((m) => m.id === mailId)) o.mailId = mailId;
      const money = (n, cur) => (cur && cur !== 'ש"ח' ? `${shekel(n)} ${esc(cur)}` : `₪${shekel(n)}`);
      const dlg = document.createElement('dialog');
      dlg.className = 'pay-inv-dlg';
      const mailRow = (m) => `<label class="pay-inv-opt"><input type="radio" name="mail" value="${m.id}" data-num="${esc(m.number || '')}" data-date="${esc(m.date || '')}" data-total="${m.total ?? ''}" data-net="${m.net ?? ''}" data-alloc="${esc(m.allocation || '')}" data-refs="${esc(JSON.stringify(m.refs))}" ${o.mailId === m.id ? 'checked' : ''}>
          <span><b>חשבונית <span class="ltr-inline">${esc(m.number || '—')}</span></b>${m.total ? ` · ${money(m.total)}` : ''}${m.date ? ` · ${esc(dm(m.date))}` : ''}${m.strength === 'strong' ? ' <span class="pill p-ok">מתאימה</span>' : ''}
          <a href="${esc(m.file)}" target="_blank" rel="noopener" class="small">צפייה ${ui('ext')}</a></span></label>`;
      // ספק עם עוד כרטיס (ח.פ. אחר) שיש לו חשבונית במייל — אולי הקבלה על הכרטיס הלא נכון; "להחזיר לקולט"
      const twins = (o.twins ?? []).length ? `<div class="note warn pay-inv-twin">${ui('alert')} לספק יש כרטיס נוסף עם ח.פ. אחר, ויש לו חשבונית במייל: ${o.twins.map((t) => `<b>${esc(t.des)}</b> (${esc(t.supname)})`).join(', ')}.
          ייתכן שהקבלה נקלטה על הכרטיס הלא נכון — ואז אי אפשר יהיה למשוך אותה. <button type="button" class="btn small pay-inv-return">להחזיר לקולט לתיקון</button></div>` : '';
      dlg.innerHTML = `<form method="dialog" class="pay-inv-f">
          <h2>חשבונית ספק — ${esc(o.supplier.name || o.supplier.code)}</h2>
          ${twins}
          ${o.mails.length ? `<fieldset><legend>חשבוניות מהמייל של הספק (לפי ח.פ.)</legend>${o.mails.map(mailRow).join('')}
            <label class="pay-inv-opt"><input type="radio" name="mail" value="" ${o.mailId ? '' : 'checked'}><span>בלי חשבונית מהמייל</span></label></fieldset>`
            : '<p class="muted small">אין חשבונית מהמייל של הספק הזה.</p>'}
          ${o.payment ? `<p class="note">${ui('invoice')} <b>${esc(PAY_KIND[o.payment.kind] ?? '')} <span class="ltr-inline">${esc(o.payment.ref)}</span></b> · ₪${shekel(o.payment.amount)} · ${esc(dm(o.payment.date))}${o.payment.details ? ` · ${esc(o.payment.details)}` : ''}. התשלום כבר יצא — נפתחת רק חשבונית ספק, והתשלום מסומן בה.</p>
            ${(o.payment.existing ?? []).map((x) => `<p class="note warn">${ui('alert')} יש כבר חשבונית ספק פתוחה באותו סכום: <a href="${esc(x.link)}" target="_blank" rel="noopener" class="ltr-inline">${esc(x.ivnum)}</a>${x.booknum ? ` (חשבונית ${esc(x.booknum)})` : ''}. <button type="button" class="btn small pay-link-ex" data-ref="${esc(cell.dataset.ref)}" data-iv="${esc(x.ivnum)}">רק לשייך אליה</button></p>`).join('')}` : ''}
          <fieldset><legend>${o.payment ? 'קבלות / חשבונות חלקיים של הספק למשוך (לא חובה)' : 'מסמכים לשייך לחשבונית'}</legend>${o.receipts.length ? '' : '<p class="muted small">אין לספק קבלות או חשבונות חלקיים פתוחים.</p>'}${o.receipts.map((rc, k) => `<label class="pay-inv-opt"><input type="checkbox" name="refs" value="${esc(rc.ref)}" data-amount="${rc.amount}" ${rc.checked ? 'checked' : ''} ${k === 0 && !o.payment ? 'disabled' : ''}>
            <span>${rc.type === 'partial' ? 'חשבון חלקי ' : ''}<span class="ltr-inline">${esc(rc.docno)}</span>${rc.booknum ? ` · אסמכתא <span class="ltr-inline">${esc(rc.booknum)}</span>` : ''} · ${money(rc.amount, rc.currency)}${rc.date ? ` · ${esc(dm(rc.date))}` : ''}</span></label>`).join('')}
            <p class="muted small pay-inv-sum"></p></fieldset>
          <fieldset class="pay-scan"><legend>חשבונית סרוקה</legend>
            <label class="pay-drop" tabindex="-1"><input type="file" name="scan" accept="application/pdf,image/png,image/jpeg,image/webp" class="sr-only">
              <span>לגרור לכאן את הסריקה (PDF / תמונה), או <u>לבחור קובץ</u> — המספר, התאריך ומספר ההקצאה נקראים ממנה</span></label>
            <div class="pay-scan-out muted small" aria-live="polite"></div></fieldset>
          <div class="pay-inv-row">
            <label>מספר החשבונית של הספק<input name="booknum" required maxlength="20" autocomplete="off" value="${esc(o.booknum || o.suggest || '')}"></label>
            <label>תאריך החשבונית<input name="date" type="date" required value="${esc(o.date || '')}"></label>
          </div>
          ${!o.booknum && o.suggest ? '<p class="muted small pay-inv-hint" data-info>המספר הוצע לפי האסמכתא של התעודה — לתקן אם צריך. התאריך — של חשבונית המס.</p>' : ''}
          <label>מספר הקצאה <span class="muted small">(נרשם בחשבונית)</span><input name="allocation" inputmode="numeric" maxlength="20" autocomplete="off" value="${esc(o.allocation || '')}"></label>
          <label>פרטים<input name="details" maxlength="48" value="${esc(o.details || '')}"></label>
          ${o.expense ? `<label class="pay-inv-opt"><input type="checkbox" name="useacc" checked><span>חשבון הוצאה מהפעם הקודמת: <b class="ltr-inline">${esc(o.expense.acc)}</b> ${esc(o.expense.des || '')} <span class="muted small">(${esc(o.expense.from || '')})</span></span></label>`
            : '<p class="muted small">אין חשבון הוצאה מפעם קודמת לספק הזה — לבחור במסך בפריוריטי.</p>'}
          ${o.payment && o.expense?.project ? `<p class="muted small">בשורה (כשלא נמשכות קבלות): פרויקט <b class="ltr-inline">${esc(o.expense.project)}</b> ${esc(o.expense.projectDes || '')}, כמו בחשבונית הקודמת של הספק.</p>` : o.payment ? '<p class="muted small">אין לספק חשבונית קודמת עם פרויקט — את השורה (פרויקט וסכום) משלימים במסך בפריוריטי.</p>' : ''}
          ${o.linkable?.length ? `<fieldset><legend>תשלומים שכבר יצאו — לסמן ב"תשלומים לחשבונית"</legend>${o.linkable.map((p) => `<label class="pay-inv-opt"><input type="checkbox" name="pays" value="${esc(p.ivnum)}" ${p.checked ? 'checked' : ''} ${p.final ? '' : 'disabled'}>
            <span><span class="ltr-inline">${esc(p.label || p.ivnum)}</span>${p.amount ? ` · ${money(p.amount)}` : ''}${p.date ? ` · ${esc(dm(p.date))}` : ''} · ${p.source === 'guess' ? 'זוהה לפי סכום' : p.source === 'report' ? 'בסכום הקבלות' : p.source === 'unbilled' ? 'התשלום של השורה' : 'נפתח מהלוח'}${p.final ? '' : ' <span class="pill p-warn">עוד טיוטא — לסגור קודם בפריוריטי</span>'}</span></label>`).join('')}</fieldset>` : ''}
          <div class="pay-inv-checks" aria-live="polite"></div>
          <div class="row-actions"><button class="btn prio" type="submit" value="ok">פתיחה בפריוריטי ${ui('ext')}</button><button class="btn" type="submit" value="cancel" formnovalidate>ביטול</button></div>
        </form>`;
      document.body.append(dlg);
      const f = dlg.querySelector('form');
      // בדיקות לפני פתיחה: סכום החשבונית מול הקבלות, מספר הקצאה מעל הסף, והתשלום שמתאים (לסמן ברשימת התשלומים למעלה — נרשם בפתיחה)
      const checks = () => {
        const xs = [...f.querySelectorAll('input[name="refs"]:checked')];
        const total = xs.reduce((a, x) => a + Number(x.dataset.amount || 0), 0);
        f.querySelector('.pay-inv-sum').textContent = o.payment && !xs.length ? 'בלי קבלות — החשבונית תיפתח עם שורה אחת (הפריט וחשבון ההוצאה מהפעם הקודמת, לפני מע״מ)' : `${xs.length} ${xs.length === 1 ? 'מסמך' : 'מסמכים'} · ₪${shekel(total)}`;
        const m = f.querySelector('input[name="mail"]:checked');
        const mTotal = Number(m?.dataset.total || 0);
        const net = Number(m?.dataset.net || 0) || (o.payment && !xs.length ? (mTotal || o.payment.amount) : total) / 1.18;
        const out = [];
        // תשלום בלי חשבונית: הסכום מול התשלום (ובלי קבלות — אין מה להשוות לקבלות)
        if (o.payment && m?.value && mTotal && Math.abs(mTotal - o.payment.amount) > 1) out.push(`<p class="note warn">${ui('alert')} סכום החשבונית (₪${shekel(mTotal)}) שונה מהתשלום (₪${shekel(o.payment.amount)}).</p>`);
        if (m?.value && mTotal && xs.length && Math.abs(mTotal - total) > 1) out.push(`<p class="note warn">${ui('alert')} סכום החשבונית (₪${shekel(mTotal)}) שונה מסכום הקבלות שסומנו (₪${shekel(total)}) — לבדוק את המע"מ ואת הקבלות.</p>`);
        if (net >= o.allocationFrom && !f.allocation.value.trim()) out.push(`<p class="note warn">${ui('alert')} חשבונית מעל ₪${shekel(o.allocationFrom)} לפני מע"מ — צריך מספר הקצאה${m?.value ? ', ולא מצאנו אותו בחשבונית' : ''}.</p>`);
        if (o.payment) { f.querySelector('.pay-inv-checks').innerHTML = out.join(''); return; }
        const target = mTotal || total;
        const pays = (o.payments ?? []).filter((p) => Math.abs(p.gross - target) <= o.tol || Math.abs(p.net - target) <= o.tol);
        if (pays.length) out.push(`<p class="muted small">${pays.length > 1 ? `${ui('alert')} יש ${pays.length} תשלומים באותו סכום — לבחור את הנכון` : 'התשלום שמתאים'} (לסמן ב"סימון תשלומים לחשבונית"): ${pays.map((p) => `<b class="ltr-inline">${esc(p.ref)}</b> · ${p.kind === 'CH' ? `המחאה${p.check_no ? ` ${esc(p.check_no)}` : ''}` : 'העברה'} · ${esc(dm(p.pay_date))} · ₪${shekel(p.gross)}${p.wtax ? ` (ניכוי במקור ₪${shekel(p.wtax)})` : ''}`).join('; ')}</p>`);
        else out.push('<p class="muted small">לא נמצא תשלום לספק באותו סכום (חצי שנה אחורה).</p>');
        f.querySelector('.pay-inv-checks').innerHTML = out.join('');
      };
      checks();
      f.allocation.addEventListener('input', checks);
      f.addEventListener('change', (e) => {
        if (e.target.name === 'mail' && e.target.value) {
          // חשבונית מהמייל — המספר והתאריך שלה, והקבלות שהיא מכסה
          if (e.target.dataset.num) f.booknum.value = e.target.dataset.num;
          if (e.target.dataset.date) f.date.value = e.target.dataset.date;
          if (e.target.dataset.alloc) f.allocation.value = e.target.dataset.alloc;
          const cover = new Set(JSON.parse(e.target.dataset.refs || '[]'));
          for (const x of f.querySelectorAll('input[name="refs"]:not(:disabled)')) x.checked = cover.has(x.value);
          f.querySelector('.pay-inv-hint')?.remove();
        }
        checks();
      });
      f.addEventListener('click', (e) => { const b = e.target.closest('.pay-link-ex'); if (b) { e.preventDefault(); linkExisting(b); } });
      f.querySelector('.pay-inv-return')?.addEventListener('click', async (e) => {
        e.target.disabled = true;
        try { const r = await api('POST', '/api/priority/payments/to-invoice/return', { ref: cell.dataset.ref }); toast(`נשלח לתיקון: ${r.to.join(', ')}`); dlg.close(); }
        catch (err) { toast(err.message, true); e.target.disabled = false; }
      });
      // 📄 סריקה: גרירה או בחירה ← קריאה (מספר, הקצאה, סכום, כפילות) ← ממלא את השדות; הקובץ ייכנס לנספחים
      let scanToken = null;
      const out = f.querySelector('.pay-scan-out');
      const drop = f.querySelector('.pay-drop');
      const readScan = async (file) => {
        if (!file) return;
        out.textContent = `קורא את ${file.name}…`;
        const data = await new Promise((ok, bad) => { const rd = new FileReader(); rd.onload = () => ok(String(rd.result).split(',')[1] || ''); rd.onerror = bad; rd.readAsDataURL(file); });
        try {
          const s = await api('POST', '/api/priority/payments/to-invoice/scan', { ref: cell.dataset.ref, name: file.name, mime: file.type, data });
          scanToken = s.token;
          if (s.number) f.booknum.value = s.number;
          if (s.allocation) f.allocation.value = s.allocation;
          if (s.date) f.date.value = s.date;
          f.querySelector('.pay-inv-hint')?.remove();
          const noMail = f.querySelector('input[name="mail"][value=""]'); if (noMail) noMail.checked = true;
          const warn = [!s.isInvoice ? 'לא נראה כמו חשבונית מס' : '', s.vatOk === false ? 'הח.פ. בסריקה לא של הספק הזה' : '',
            ...s.duplicates.map((d) => `כבר יש חשבונית ${d.ivnum} עם המספר הזה`)].filter(Boolean);
          out.innerHTML = `<b>${esc(file.name)}</b> · חשבונית ${esc(s.number || '—')}${s.allocation ? ` · הקצאה ${esc(s.allocation)}` : ' · בלי מספר הקצאה'}${s.total ? ` · ${money(s.total)}` : ''}${s.date ? ` · ${esc(dm(s.date))}` : ''} — הקובץ ייכנס לנספחים. לבדוק בעיניים לפני הפתיחה.${warn.length ? `<div class="pill p-bad">${esc(warn.join(' · '))}</div>` : ''}`;
        } catch (err) { scanToken = null; out.textContent = err.message; }
      };
      f.scan.addEventListener('change', () => readScan(f.scan.files[0]));
      drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
      drop.addEventListener('dragleave', () => drop.classList.remove('over'));
      drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); readScan(e.dataTransfer.files[0]); });
      dlg.addEventListener('close', () => dlg.remove());
      f.addEventListener('submit', (e) => {
        if (e.submitter?.value !== 'ok') return;
        const booknum = f.booknum.value.trim();
        if (!booknum) { e.preventDefault(); f.booknum.focus(); return; }
        if (!f.date.value) { e.preventDefault(); f.date.focus(); return; }
        const refs = [...f.querySelectorAll('input[name="refs"]:checked')].map((x) => x.value);
        const mailId = scanToken ? undefined : Number(f.querySelector('input[name="mail"]:checked')?.value) || undefined;
        const account = f.useacc?.checked && o.expense ? o.expense.acc : '';
        const payments = [...f.querySelectorAll('input[name="pays"]:checked')].map((x) => x.value);
        createInvoice(cell, { refs, booknum, mailId, date: f.date.value, details: f.details.value.trim(), account, scanToken: scanToken || undefined, allocation: f.allocation.value.trim() || undefined, payments, part: o.payment ? (o.expense?.part || undefined) : undefined, project: o.payment ? (o.expense?.project || undefined) : undefined });
      });
      dlg.showModal();
      const pre = f.querySelector('input[name="mail"]:checked');
      if (mailId && pre?.value) pre.dispatchEvent(new Event('change', { bubbles: true }));
      // קובץ שנגרר לשורה — נקרא כאן, כמו גרירה לחלון
      if (file) readScan(file);
    };
    // 📥 מהאינבויס, בלי שורה (17.12.26): חשבונית מס ← חשבונית ספק מרכזת בטיוטא — **בלי שום שיוך לתשלום** (ההתאמה בסוף).
    //    חשבון ההוצאה, הפריט והפרויקט — מהחשבונית הקודמת של הספק. אותו ח.פ. בכמה חברות — קודם בוחרים חברה
    const openInboxInvoice = async (mailId, pick = {}, onDone = () => {}) => {
      const q = pick.company ? `?company=${encodeURIComponent(pick.company)}&supname=${encodeURIComponent(pick.supname)}` : '';
      let o;
      try { o = await api('GET', `/api/priority/payments/closing/inbox/${mailId}/invoice${q}`); }
      catch (err) {
        if (err.data?.need === 'supplier' && err.data.suppliers?.length) return chooseCompany(mailId, err.data.suppliers, onDone);
        toast(err.message, true); return;
      }
      if (o.existing) { toast(`נפתחה כבר: ${o.existing.ivnum} — נפתחת בפריוריטי`); window.open(o.existing.link, '_blank', 'noopener'); onDone(); return; }
      const dlg = document.createElement('dialog');
      dlg.className = 'pay-inv-dlg';
      const e = o.expense;
      dlg.innerHTML = `<form method="dialog" class="pay-inv-f">
          <h2>חשבונית ספק — ${esc(o.supplier.name || o.supplier.code)}</h2>
          <p class="muted small">${esc(o.companyName || o.company)} · <a href="${esc(o.file)}" target="_blank" rel="noopener">צפייה בחשבונית ${ui('ext')}</a></p>
          <p class="note">${ui('invoice')} חשבונית ספק מרכזת בטיוטא, עם הקובץ בנספחים — <b>בלי שיוך לתשלום</b>. את ההתאמה לתשלום עושים אחר כך.</p>
          <div class="pay-inv-row">
            <label>מספר החשבונית של הספק<input name="booknum" required maxlength="20" autocomplete="off" value="${esc(o.booknum || '')}"></label>
            <label>תאריך החשבונית<input name="date" type="date" required value="${esc(o.date || '')}"></label>
          </div>
          <div class="pay-inv-row">
            <label>סכום לפני מע״מ (₪)<input name="net" type="number" step="0.01" min="0.01" inputmode="decimal" value="${o.net ?? (o.total ? (o.total / 1.18).toFixed(2) : '')}"></label>
            <label>מספר הקצאה<input name="allocation" inputmode="numeric" maxlength="20" autocomplete="off" value="${esc(o.allocation || '')}"></label>
          </div>
          <label>פרטים<input name="details" maxlength="48" value="${esc(o.details || '')}"></label>
          ${e ? `<p class="muted small">מהחשבונית הקודמת של הספק (<span class="ltr-inline">${esc(e.from || '')}</span>): חשבון הוצאה <b class="ltr-inline">${esc(e.acc)}</b> ${esc(e.des || '')}${e.project ? ` · פרויקט <b class="ltr-inline">${esc(e.project)}</b> ${esc(e.projectDes || '')}` : ''}${e.part ? ` · פריט <span class="ltr-inline">${esc(e.part)}</span>` : ''}.</p>`
            : '<p class="muted small">אין לספק חשבונית קודמת — את חשבון ההוצאה והפרויקט משלימים במסך בפריוריטי.</p>'}
          <div class="pay-inv-checks" aria-live="polite"></div>
          <div class="row-actions"><button class="btn prio" type="submit" value="ok">פתיחה בפריוריטי ${ui('ext')}</button><button class="btn" type="submit" value="cancel" formnovalidate>ביטול</button></div>
        </form>`;
      document.body.append(dlg);
      const f = dlg.querySelector('form');
      const checks = () => { f.querySelector('.pay-inv-checks').innerHTML = Number(f.net.value) >= o.allocationFrom && !f.allocation.value.trim() ? `<p class="note warn">${ui('alert')} חשבונית מעל ₪${shekel(o.allocationFrom)} לפני מע"מ — צריך מספר הקצאה.</p>` : ''; };
      checks();
      f.addEventListener('input', checks);
      dlg.addEventListener('close', () => dlg.remove());
      f.addEventListener('submit', async (ev) => {
        if (ev.submitter?.value !== 'ok') return;
        ev.preventDefault();
        if (!f.reportValidity()) return;
        const body = { company: o.company, supname: o.supplier.code, booknum: f.booknum.value.trim(), date: f.date.value, net: Number(f.net.value) || undefined,
          allocation: f.allocation.value.trim() || undefined, details: f.details.value.trim() };
        const go = f.querySelector('button[value="ok"]');
        go.disabled = true;
        const win = window.open('', '_blank');
        const send = async (b) => {
          try {
            const res = await api('POST', `/api/priority/payments/closing/inbox/${mailId}/invoice`, b);
            toast(res.existing ? `החשבונית ${res.ivnum} כבר קיימת — נפתחת בפריוריטי` : `נוצרה טיוטא ${res.ivnum}${res.attached ? ', החשבונית בנספחים' : ''}${res.allocated ? ', מספר ההקצאה' : ''} — נפתחת בפריוריטי`);
            if (res.verify?.text) toast(`אימות הקצאה: ${res.verify.text}`, res.verify.ok === false);
            if (res.warning) toast(res.warning, true);
            if (win) win.location.href = res.link; else window.open(res.link, '_blank', 'noopener');
            dlg.close(); onDone();
          } catch (err) {
            if (err.data?.duplicate && !b.force && confirm(`${err.message}.\nלפתוח בכל זאת חשבונית חדשה?`)) return send({ ...b, force: true });
            win?.close(); go.disabled = false; toast(err.message, true);
            if (err.data?.link) { window.open(err.data.link, '_blank', 'noopener'); dlg.close(); onDone(); }
          }
        };
        send(body);
      });
      dlg.showModal();
    };
    const chooseCompany = (mailId, sups, onDone) => {
      const dlg = document.createElement('dialog');
      dlg.className = 'pay-inv-dlg';
      dlg.innerHTML = `<form method="dialog" class="pay-inv-f"><h2>באיזו חברה לפתוח?</h2>
          <p class="muted small">לח.פ. של החשבונית יש ספק בכמה חברות.</p>
          <fieldset><legend>חברה</legend>${sups.map((x, k) => `<label class="pay-inv-opt"><input type="radio" name="sup" value="${k}" ${k === 0 ? 'checked' : ''}><span>${esc(x.companyName || x.company)} · <span class="ltr-inline">${esc(x.supname)}</span> ${esc(x.des || '')}</span></label>`).join('')}</fieldset>
          <div class="row-actions"><button class="btn prio" type="submit" value="ok">המשך</button><button class="btn" type="submit" value="cancel" formnovalidate>ביטול</button></div></form>`;
      document.body.append(dlg);
      const f = dlg.querySelector('form');
      dlg.addEventListener('close', () => dlg.remove());
      f.addEventListener('submit', (ev) => {
        if (ev.submitter?.value !== 'ok') return;
        const x = sups[Number(f.querySelector('input[name="sup"]:checked')?.value) || 0];
        openInboxInvoice(mailId, { company: x.company, supname: x.supname }, onDone);
      });
      dlg.showModal();
    };
    const createInvoice = async (cell, body) => {
      // הלשונית נפתחת בתוך הלחיצה (אחרת הדפדפן חוסם), והכתובת נקבעת כשהחשבונית מוכנה
      const win = window.open('', '_blank');
      try {
        const res = await api('POST', '/api/priority/payments/to-invoice', { ref: cell.dataset.ref, ...body });
        // כל הקבלות ששויכו — "פתיחה בפריוריטי" בשורה שלהן
        for (const ref of new Set([cell.dataset.ref, ...(body.refs ?? [])])) { const c = main.querySelector(`.pay-inv[data-ref="${CSS.escape(ref)}"]`); if (c) c.innerHTML = invLink(res); }
        toast(res.existing ? `החשבונית ${res.ivnum} כבר קיימת — נפתחת בפריוריטי` : `נוצרה טיוטא ${res.ivnum}${res.docs?.length > 1 ? ` עם ${res.docs.length} קבלות` : ''}${res.attached ? ', החשבונית בנספחים' : ''}${res.allocated ? ', מספר ההקצאה' : ''}${res.linked?.length ? `, ומשויך התשלום ${res.linked.join(', ')}` : ''} — נפתחת בפריוריטי`);
        if (res.verify?.text) toast(`אימות הקצאה: ${res.verify.text}`, res.verify.ok === false);
        if (res.warning) toast(res.warning, true);
        if (win) win.location.href = res.link; else window.open(res.link, '_blank', 'noopener');
      } catch (err) {
        if (err.data?.duplicate && !body.force && confirm(`${err.message}.\nלפתוח בכל זאת חשבונית חדשה?`)) { win?.close(); return createInvoice(cell, { ...body, force: true }); }
        win?.close();
        toast(err.message, true);
        if (err.data?.link) cell.innerHTML = invLink(err.data);
        else if (err.data?.duplicate) window.open(err.data.duplicate.link, '_blank', 'noopener');
      }
    };
    // 💸 תשלום: לחיצה על "העברה" / "המחאה" ← חלון: מה משלמים (המסמכים הפתוחים של אותו ספק), כמה, מאיזה חשבון, מתי (ובהמחאה —
    // מספר) ← "פתיחה בפריוריטי": טיוטת תשלום, **בלי שיוך לחשבונית** (אין עדיין) ← נפתחת בלשונית חדשה, וסוגרים שם לפקודה
    const openPaymentDialog = async (cell, kind) => {
      const btns = [...cell.querySelectorAll('.pay-pay-go')];
      btns.forEach((b) => { b.disabled = true; });
      let o;
      try { o = await api('GET', `/api/priority/payments/to-payment?ref=${encodeURIComponent(cell.dataset.ref)}&kind=${kind}`); }
      catch (err) { toast(err.message, true); btns.forEach((b) => { b.disabled = false; }); return; }
      btns.forEach((b) => { b.disabled = false; });
      if (o.existing) { cell.innerHTML = payLink(o.existing); window.open(o.existing.link, '_blank', 'noopener'); return; }
      const money = (n, cur) => (cur && cur !== 'ש"ח' ? `${shekel(n)} ${esc(cur)}` : `₪${shekel(n)}`);
      const dlg = document.createElement('dialog');
      dlg.className = 'pay-inv-dlg';
      const bankOpts = (k) => o.banks[k].list.map((b) => `<option value="${esc(b.cashname)}">${esc(b.des || b.cashname)}</option>`).join('');
      dlg.innerHTML = `<form method="dialog" class="pay-inv-f">
          <h2>תשלום — ${esc(o.supplier.name || o.supplier.code)}</h2>
          <fieldset><legend>איך</legend>${o.kinds.map((k) => `<label class="pay-inv-opt"><input type="radio" name="kind" value="${k.key}" ${k.key === o.kind ? 'checked' : ''}><span>${esc(k.label)}</span></label>`).join('')}</fieldset>
          <fieldset><legend>מה משלמים</legend>${o.docs.map((d, k) => `<label class="pay-inv-opt"><input type="checkbox" name="refs" value="${esc(d.ref)}" data-amount="${d.amount}" ${d.checked ? 'checked' : ''} ${k === 0 ? 'disabled' : ''}>
            <span>${esc(typeLabel(d.type))} <span class="ltr-inline">${esc(d.docno)}</span>${d.booknum ? ` · אסמכתא <span class="ltr-inline">${esc(d.booknum)}</span>` : ''} · ${money(d.amount, d.currency)}${d.payDay ? ` · ל-${esc(dm(d.payDay))}` : ''}${d.invoice ? ' <span class="pill p-warn" title="יש כבר חשבונית מס — עדיף לפתוח קודם חשבונית ספק ולשייך אליה את התשלום">יש חשבונית</span>' : ''}</span></label>`).join('')}
            <p class="muted small pay-inv-sum"></p></fieldset>
          <label>סכום כולל (₪) <span class="muted small">— לפני ניכוי במקור</span><input name="amount" type="number" step="0.01" min="0.01" required inputmode="decimal"></label>
          <label>מחשבון<select name="cashname" required></select></label>
          <label>תאריך <span class="pay-date-l"></span><input name="payDate" type="date" required value="${esc(o.date)}"></label>
          <label class="pay-ch">מספר ההמחאה <span class="muted small">(לא חובה)</span><input name="checknum" maxlength="20" autocomplete="off"></label>
          <p class="muted small">נפתח בפריוריטי <b>בטיוטא</b>, בלי שיוך לחשבונית — את החשבונית משייכים במסך כשהיא מגיעה. סוגרים לפקודה במסך.
            <b>ניכוי במקור</b> לפי האחוז בכרטיס הספק מקוזז בפריוריטי — יוצא הנטו לתשלום. בפרטים: "העברה ל…" / "צ'ק ל…", והבעלים — את/ה.
            יש כבר חשבונית ספק על המסמך — היא מסומנת ב"סימון חשבוניות לתשלום", והסכום והניכוי לפיה.</p>
          <div class="row-actions"><button class="btn prio" type="submit" value="ok">פתיחה בפריוריטי ${ui('ext')}</button><button class="btn" type="submit" value="cancel" formnovalidate>ביטול</button></div>
        </form>`;
      document.body.append(dlg);
      const f = dlg.querySelector('form');
      let touched = false;
      const sum = () => {
        const xs = [...f.querySelectorAll('input[name="refs"]:checked')];
        const s = xs.reduce((a, x) => a + Number(x.dataset.amount || 0), 0);
        f.querySelector('.pay-inv-sum').textContent = `${xs.length} ${xs.length === 1 ? 'מסמך' : 'מסמכים'} · ₪${shekel(s)}`;
        if (!touched) f.amount.value = s.toFixed(2);
      };
      const byKind = () => {
        const k = f.querySelector('input[name="kind"]:checked').value;
        f.cashname.innerHTML = bankOpts(k) || '<option value="">אין חשבונות מתשלומים קודמים בחברה — לפתוח במסך</option>';
        if (o.banks[k].cashname) f.cashname.value = o.banks[k].cashname;
        f.querySelector('.pay-ch').hidden = k !== 'ch';
        f.querySelector('.pay-date-l').textContent = k === 'ch' ? 'הפירעון' : 'ההעברה';
      };
      sum(); byKind();
      f.amount.addEventListener('input', () => { touched = true; });
      f.addEventListener('change', (e) => { if (e.target.name === 'kind') byKind(); if (e.target.name === 'refs') sum(); });
      dlg.addEventListener('close', () => dlg.remove());
      f.addEventListener('submit', (e) => {
        if (e.submitter?.value !== 'ok') return;
        if (!f.cashname.value) { e.preventDefault(); f.cashname.focus(); return; }
        createPayment(cell, {
          kind: f.querySelector('input[name="kind"]:checked').value,
          refs: [...f.querySelectorAll('input[name="refs"]:checked')].map((x) => x.value),
          amount: Number(f.amount.value), cashname: f.cashname.value, payDate: f.payDate.value, checknum: f.checknum.value.trim() || undefined
        });
      });
      dlg.showModal();
    };
    // ✉️ הוראת העברה: חלון — מאושר לתשלום, אחוז ניכוי (מכרטיס הספק) ← הניכוי וסה"כ להעברה מתעדכנים; מאיזה בנק (ברירת מחדל לכל
    // חברה; כמה — לבחור); הלחן — **רק מכרטיס הספק** (אין — לא מפיקים) ← PDF להורדה
    // ⚡ (10.12.26) החלון נפתח מיד, עם טבעת ואחוזים עד שהנתונים מפריוריטי מגיעים (כרטיס הספק — כמה שניות). הבקשה יוצאת כבר
    // כשהעכבר עובר על הכפתור (‎letterFetch‎ — אותה בקשה משמשת את הלחיצה), והזמן הממוצע נזכר בדפדפן להערכת "עוד כמה זמן"
    const letterFetch = (ref) => {
      const hit = letterPre.get(ref);
      if (hit && Date.now() - hit.at < 60000) return hit.p;
      const p = api('GET', `/api/priority/payments/letter?ref=${encodeURIComponent(ref)}`);
      letterPre.set(ref, { p, at: Date.now() });
      p.catch(() => letterPre.delete(ref));
      return p;
    };
    const openLetterDialog = async (cell) => {
      const ref = cell.dataset.ref;
      const dlg = document.createElement('dialog');
      dlg.className = 'pay-inv-dlg';
      dlg.innerHTML = `<div class="pay-inv-f"><h2>הוראת העברה</h2>${progressRing('קורא את כרטיס הספק מפריוריטי')}<div class="row-actions"><button class="btn" type="button" data-close>ביטול</button></div></div>`;
      document.body.append(dlg);
      dlg.addEventListener('close', () => dlg.remove());
      dlg.querySelector('[data-close]').addEventListener('click', () => dlg.close());
      dlg.showModal();
      const stop = runRing(dlg, 'letter');
      let o;
      try { o = await letterFetch(ref); } catch (err) { stop(false); dlg.close(); toast(err.message, true); return; }
      letterPre.delete(ref);
      await stop(true);
      if (!dlg.open) return;
      const sb = o.supplierBank ?? {};
      dlg.innerHTML = `<form method="dialog" class="pay-inv-f">
          <h2>הוראת העברה — ${esc(o.supplier.name || o.supplier.code)}</h2>
          <p class="muted small">${esc(o.companyName)} · <span class="ltr-inline">${esc(o.docno)}</span>. מכתב לבנק עם הלוגו של החברה — להדפסה, לחתימה ולשליחה.</p>
          <div class="pay-inv-row"><label>מאושר לתשלום (₪)<input name="approved" type="number" step="0.01" min="0.01" required inputmode="decimal" value="${o.approved}"></label>
            <label>ניכוי במקור (%)<input name="pct" type="number" step="0.01" min="0" max="100" inputmode="decimal" value="${o.pct}"></label></div>
          <p class="pay-letter-calc" aria-live="polite"></p>
          <div class="pay-inv-row"><label>מאיזה בנק יוצאת ההעברה${o.banks.asked ? ' <span class="muted small">— יש בחברה כמה חשבונות: לבחור (בפעם הבאה — זה יהיה ברירת המחדל)</span>' : ''}<select name="cashname" required>${o.banks.asked ? '<option value="">לבחור…</option>' : ''}${o.banks.list.map((b) => `<option value="${esc(b.cashname)}" data-des="${esc(b.des || '')}">${esc(b.des || b.cashname)}</option>`).join('') || '<option value="">אין חשבונות מתשלומים קודמים בחברה</option>'}</select></label>
            <label>לידי <span class="muted small">(נשמר לחשבון הזה)</span><input name="attn" maxlength="60" placeholder="איש הקשר בבנק"></label></div>
          <fieldset class="pay-sup-bank"><legend>לחן — חשבון הספק</legend>
            ${sb.account ? `<p><b>בנק <span class="ltr-inline">${esc(sb.bank)}</span>${sb.bankName ? ` (${esc(sb.bankName)})` : ''} · סניף <span class="ltr-inline">${esc(sb.branch)}</span> · חשבון <span class="ltr-inline">${esc(sb.account)}</span></b></p>
            <p class="muted small">מכרטיס הספק בפריוריטי (ספקים - כספים ← חשבונות בנק)${o.bankFrom ? ` — ${o.bankFrom.fresh ? 'נקרא עכשיו' : `נקרא ב-${esc(dm(String(o.bankFrom.at).slice(0, 10)))}`}` : ''}. לא נכון — מתקנים בכרטיס.</p>`
    : `<p class="note warn" role="alert">אין חשבון בנק בכרטיס הספק בפריוריטי — לכתוב כאן${o.canSaveBank ? ' ולשמור בכרטיס' : ''}.</p>
            <div class="pay-inv-row three"><label>בנק<input name="sbBank" inputmode="numeric" pattern="\\d{1,3}" maxlength="3" required class="ltr"></label><label>סניף<input name="sbBranch" inputmode="numeric" pattern="\\d{1,4}" maxlength="4" required class="ltr"></label><label>מספר חשבון<input name="sbAccount" inputmode="numeric" pattern="\\d{2,13}" maxlength="13" required class="ltr"></label></div>`}
            <div class="pay-inv-row" role="radiogroup" aria-label="מה מופיע במכתב"><label class="chk"><input type="radio" name="ibanMode" value="acc" checked> מספר חשבון בנק</label><label class="chk"><input type="radio" name="ibanMode" value="iban"> הוספת IBAN</label></div>
            <label class="pay-iban" hidden>IBAN<input name="iban" class="ltr" maxlength="34" placeholder="IL00 0000 0000 0000 0000 000" value="${esc(sb.iban ?? '')}"></label>
            ${o.canSaveBank ? `<p class="pay-save-bank"${sb.account ? ' hidden' : ''}><button type="button" class="btn small" data-save-bank>${ui('save')}<span>שמירה בכרטיס הספק בפריוריטי</span></button> <span class="muted small" aria-live="polite"></span></p>`
    : (sb.account ? '' : '<p class="muted small">החברה לא פתוחה לכתיבה בפריוריטי — המכתב ייצא עם מה שנכתב כאן; לעדכן גם בכרטיס הספק.</p>')}</fieldset>
          <div class="pay-inv-row"><label>תאריך<input name="date" type="date" value="${esc(o.date)}"></label><label>הכין/ה<input name="preparedBy" value="${esc(o.preparedBy)}" maxlength="40"></label></div>
          <fieldset><legend>4. פרטי העברה <span class="muted small">— במכתב, ובנושא ההודעה למורשי החתימה</span></legend>
            ${o.parts?.length ? `<label>מהמסמך<select name="detailsPick">${o.parts.map((x) => `<option value="${esc(x.des)}">${esc(x.des)}${x.part && x.part !== '000' ? ` (${esc(x.part)})` : ''}</option>`).join('')}<option value="">טקסט חופשי…</option></select></label>` : ''}
            <label>פרטים <span class="muted small">(אפשר לתקן)</span><input name="details" value="${esc(o.details)}" maxlength="120"></label></fieldset>
          <fieldset class="pay-sign"><legend>שליחה לחתימה</legend><div class="pay-sign-st" aria-live="polite"></div>
            ${o.signers ? `<div class="pay-inv-row"><label>לשלוח ב<select name="channel"><option value="both">וואטסאפ ומייל</option><option value="wa">וואטסאפ</option><option value="mail">מייל</option></select></label>
              <button class="btn" type="submit" value="sign" ${o.blocked ? 'disabled' : ''}>${ui('transfer')}<span>שליחה ל${o.signers === 1 ? 'מורשה החתימה' : `${o.signers} מורשי החתימה`}</span></button></div>
              <p class="muted small">${o.signMode === 'any' ? 'נשלח לכולם — הראשון שחותם מאשר.' : 'נשלח לכולם במקביל — כשכולם חתמו, ה-PDF עם כל החתימות יוצא.'} בסוף — מייל עם ה-PDF החתום, ומקבלת סחורה, חשבון חלקי או חשבונית ספק — גם לנספחים בפריוריטי.</p>`
    : '<p class="muted small">לא הוגדרו מורשי חתימה לחברה — בהגדרות פריוריטי ← מורשי חתימה.</p>'}</fieldset>
          <div class="row-actions"><button class="btn pri" type="submit" value="ok" ${o.blocked ? 'disabled' : ''}>${ui('download')}<span>הורדת המכתב (PDF)</span></button><button class="btn" type="submit" value="cancel" formnovalidate>ביטול</button></div>
        </form>`;
      const f = dlg.querySelector('form');
      if (o.banks.cashname) f.cashname.value = o.banks.cashname;
      // ✉️ "לידי" — מה שנכתב בפעם הקודמת לחשבון שנבחר (נשמר בהפקה / בשליחה לחתימה)
      let attnTyped = false;
      const fillAttn = () => { if (!attnTyped) f.attn.value = o.attn?.[f.cashname.value] ?? ''; };
      fillAttn();
      f.cashname.addEventListener('change', fillAttn);
      f.attn.addEventListener('input', () => { attnTyped = true; });
      // 🧾 פרטי העברה: מק"ט מהמסמך ← לשדה; "טקסט חופשי" — השדה ריק לכתיבה
      f.detailsPick?.addEventListener('change', () => { f.details.value = f.detailsPick.value; if (!f.detailsPick.value) f.details.focus(); });
      // 🏦 IBAN — רק כשמסמנים; כפתור השמירה בכרטיס — כשיש מה לשמור (חשבון חדש, או IBAN שאינו בכרטיס)
      const ibanBox = f.querySelector('.pay-iban');
      const saveBox = f.querySelector('.pay-save-bank');
      const useIban = () => f.ibanMode.value === 'iban';
      const cleanIban = () => f.iban.value.replace(/\s+/g, '').toUpperCase();
      const syncBank = () => {
        ibanBox.hidden = !useIban();
        f.iban.required = useIban();
        if (saveBox) saveBox.hidden = Boolean(sb.account) && !(useIban() && cleanIban() && cleanIban() !== (sb.iban ?? ''));
      };
      syncBank();
      for (const r of f.querySelectorAll('[name=ibanMode]')) r.addEventListener('change', () => { syncBank(); if (useIban()) f.iban.focus(); });
      f.iban.addEventListener('input', syncBank);
      const typedBank = () => (sb.account ? { bank: sb.bank, branch: sb.branch, account: sb.account } : { bank: f.sbBank.value.trim(), branch: f.sbBranch.value.trim(), account: f.sbAccount.value.trim() });
      saveBox?.querySelector('[data-save-bank]').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        const note = saveBox.querySelector('span.muted');
        for (const el of sb.account ? [] : [f.sbBank, f.sbBranch, f.sbAccount]) if (!el.reportValidity()) return;
        if (useIban() && !f.iban.reportValidity()) return;
        btn.disabled = true; note.textContent = 'שומר בכרטיס הספק…';
        try {
          const r = await api('POST', '/api/priority/payments/letter/bank', { ref: o.ref, ...typedBank(), iban: useIban() ? cleanIban() : '' });
          Object.assign(sb, r.supplierBank ?? {});
          note.textContent = r.added ? 'נשמר בכרטיס הספק ✓' : r.updated ? 'ה-IBAN עודכן בכרטיס ✓' : 'כבר בכרטיס ✓';
          toast(note.textContent);
        } catch (err) { note.textContent = ''; toast(err.message, true); }
        btn.disabled = false;
      });
      const calc = () => {
        const a = Number(f.approved.value) || 0;
        const p = Number(f.pct.value) || 0;
        const w = Math.round(a * p) / 100;
        f.querySelector('.pay-letter-calc').innerHTML = `ניכוי במקור <b>₪${shekel(w)}</b> · סה"כ להעברה <b>₪${shekel(Math.round((a - w) * 100) / 100)}</b>`;
      };
      calc();
      f.addEventListener('input', calc);
      const SIGN_ST = { signed: 'חתם/ה', sent: 'נשלח — ממתין', waiting: 'בתור', skipped: 'לא נדרש', rejected: 'לא אישר/ה' };
      const SIGN_ALL = { pending: 'בסבב חתימות', approved: 'אושרה', rejected: 'לא אושרה', cancelled: 'בוטלה' };
      const drawSign = (sg) => {
        const box = f.querySelector('.pay-sign-st');
        if (!sg) { box.innerHTML = ''; return; }
        box.innerHTML = `<p><span class="pill ${sg.status === 'approved' ? 'p-ok' : sg.status === 'pending' ? '' : 'p-bad'}">${SIGN_ALL[sg.status] ?? sg.status}</span> <span class="muted small">נשלחה ${esc(dm(String(sg.createdAt).slice(0, 10)))}${sg.by ? ` על ידי ${esc(sg.by)}` : ''} · ₪${shekel(sg.net)}</span>
          ${sg.status === 'pending' ? `<button type="button" class="btn small" data-sign-cancel="${sg.id}">ביטול הבקשה</button>` : ''}</p>
          <ul class="small">${sg.signers.map((x) => `<li>${esc(x.name)}${x.title ? ` — ${esc(x.title)}` : ''}${x.optional ? ' <span class="muted">(לא חוסם/ת)</span>' : ''}: ${SIGN_ST[x.state] ?? ''}${x.reason ? ` ("${esc(x.reason)}")` : ''}${x.state === 'sent' && !x.via.length ? ' <span class="p-bad pill">לא נשלח — אין וואטסאפ או מייל</span>' : ''}</li>`).join('')}</ul>
          ${sg.attached ? `<p class="small ${sg.attached.ok ? '' : 'warn'}">${sg.attached.ok ? 'צורפה לנספחים בפריוריטי.' : `לא צורפה לנספחים בפריוריטי: ${esc(sg.attached.error)}`}</p>` : ''}`;
      };
      drawSign(o.sign);
      f.addEventListener('click', async (e) => {
        const b = e.target.closest('[data-sign-cancel]');
        if (!b) return;
        try { const sg = (await api('DELETE', `/api/priority/payments/letter/sign/${b.dataset.signCancel}`)).sign; o.sign = sg; drawSign(sg); paintLetter(ref, sg?.status); toast('הבקשה בוטלה'); } catch (err) { toast(err.message, true); }
      });
      const body = () => ({ ref: o.ref, approved: Number(f.approved.value), pct: Number(f.pct.value) || 0, cashname: f.cashname.value,
        cashdes: f.cashname.selectedOptions[0]?.dataset.des ?? '', attn: f.attn.value.trim(), date: f.date.value, details: f.details.value.trim(), preparedBy: f.preparedBy.value.trim(),
        supplierBank: sb.account ? null : typedBank(), useIban: useIban(), iban: useIban() ? cleanIban() : '' });
      f.addEventListener('submit', async (e) => {
        if (e.submitter?.value === 'sign') {
          e.preventDefault();
          if (!f.cashname.value) { f.cashname.focus(); return; }
          if (o.sign?.status === 'pending' && !confirm('יש כבר בקשה בסבב חתימות. לבטל אותה ולשלוח חדשה?')) return;
          const btn = e.submitter;
          btn.disabled = true;
          try {
            const r = await api('POST', '/api/priority/payments/letter/sign', { ...body(), channel: f.channel.value });
            o.sign = r.sign; drawSign(r.sign); paintLetter(ref, r.sign?.status); toast('נשלח לחתימה');
          } catch (err) { toast(err.message, true); }
          btn.disabled = false;
          return;
        }
        if (e.submitter?.value !== 'ok') return;
        e.preventDefault();
        if (!f.cashname.value) { f.cashname.focus(); return; }
        const btn = e.submitter;
        btn.disabled = true;
        try {
          const res = await fetch('/api/priority/payments/letter', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body()) });
          if (!res.ok) { const j = await res.json().catch(() => null); throw new Error(j?.error ?? `שגיאה ${res.status}`); }
          const url = URL.createObjectURL(await res.blob());
          const a = document.createElement('a');
          a.href = url;
          a.download = `הוראת העברה — ${o.supplier.name || o.supplier.code}.pdf`;
          document.body.append(a); a.click(); a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 30000);
          dlg.close();
        } catch (err) { toast(err.message, true); btn.disabled = false; }
      });
      if (o.sign?.status) paintLetter(ref, o.sign.status);
    };
    const downloadSigned = async (btn) => {
      const ref = btn.closest('.pay-pay')?.dataset.ref;
      if (!ref || btn.disabled) return;
      btn.disabled = true;
      try {
        const res = await fetch(`/api/priority/payments/letter/signed?ref=${encodeURIComponent(ref)}`, { credentials: 'same-origin' });
        if (!res.ok) { const j = await res.json().catch(() => null); throw new Error(j?.error ?? `שגיאה ${res.status}`); }
        const name = decodeURIComponent((res.headers.get('content-disposition') ?? '').match(/filename\*=UTF-8''([^;]+)/)?.[1] ?? 'הוראת העברה חתומה.pdf');
        const url = URL.createObjectURL(await res.blob());
        const a = document.createElement('a');
        a.href = url; a.download = name;
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      } catch (err) { toast(err.message, true); }
      btn.disabled = false;
    };
    const createPayment = async (cell, body) => {
      const win = window.open('', '_blank');
      try {
        const res = await api('POST', '/api/priority/payments/to-payment', { ref: cell.dataset.ref, ...body });
        for (const ref of body.refs ?? [cell.dataset.ref]) { const c = main.querySelector(`.pay-pay[data-ref="${CSS.escape(ref)}"]`); if (c) c.innerHTML = `${payLink(res)}${res.kind === 'ch' ? '' : letterBtn(ref)}`; }
        // ניכוי במקור — פריוריטי חישבה לפי כרטיס הספק: כמה ניכוי וכמה נטו לתשלום
        const wt = res.wtax > 0 ? ` · ניכוי במקור ₪${shekel(res.wtax)} · נטו לתשלום ₪${shekel(res.net)}` : res.wtax === 0 ? ' · בלי ניכוי במקור' : '';
        const mk = res.marked?.length ? ` · סומנה לתשלום ${res.marked.join(', ')}` : '';
        toast(res.existing ? `${res.label} ${res.ivnum} כבר נפתחה — נפתחת בפריוריטי` : `נפתחה ${res.label} ${res.ivnum} בטיוטא, ₪${shekel(res.amount)}${res.docs?.length > 1 ? ` על ${res.docs.length} מסמכים` : ''}${mk}${wt} — נפתחת בפריוריטי`);
        if (win) win.location.href = res.link; else window.open(res.link, '_blank', 'noopener');
      } catch (err) {
        win?.close();
        toast(err.message, true);
      }
    };
    // 🪟 חלונית קטנה מתחת לכפתור (חודש / שיוך לתשלום): נסגרת בלחיצה בחוץ וב-Esc, והפוקוס חוזר לכפתור
    const popAt = (anchor, html, label) => {
      document.querySelector('.pay-pop')?.remove();
      const pop = document.createElement('div');
      pop.className = 'pay-pop';
      pop.setAttribute('role', 'dialog');
      pop.setAttribute('aria-label', label);
      pop.innerHTML = html;
      document.body.append(pop);
      const a = anchor.getBoundingClientRect();
      const w = pop.offsetWidth;
      pop.style.top = `${Math.min(a.bottom + 6, window.innerHeight - pop.offsetHeight - 8) + window.scrollY}px`;
      pop.style.left = `${Math.max(8, Math.min(a.right - w, window.innerWidth - w - 8)) + window.scrollX}px`;
      const close = () => { pop.remove(); document.removeEventListener('pointerdown', out, true); document.removeEventListener('keydown', esc1, true); anchor.focus(); };
      const out = (ev) => { if (!pop.contains(ev.target) && !anchor.contains(ev.target)) close(); };
      const esc1 = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); close(); } };
      document.addEventListener('pointerdown', out, true);
      document.addEventListener('keydown', esc1, true);
      pop.querySelector('button')?.focus();
      return { pop, close };
    };
    // 📅 "תאריך לתשלום" (17.12.26): תאריך מדויק, נשמר במשימון ומוצג במקום המועד המחושב. לפריוריטי — כפתור נפרד, ורק אחרי אישור
    //    (חשבון עסקה / חשבונית ספק בחברה שפתוחה לכתיבה — ‎data-pw‎)
    const plannedBox = (b) => {
      const p = b.dataset.planned;
      return `<div class="pay-planned-box"><label class="pay-pop-h" for="pay-planned-in">תאריך לתשלום</label>
        <div class="pay-planned-row"><input type="date" id="pay-planned-in" class="num" value="${esc(p || '')}">
        <button type="button" class="btn small pay-planned-save">${ui('save')}<span>שמירה</span></button>
        ${p ? `<button type="button" class="btn small ghost pay-planned-clear">${ui('undo')}<span>ניקוי</span></button>` : ''}</div>
        ${p && b.dataset.pw ? (b.dataset.inprio ? '<p class="muted small">נכתב בפריוריטי.</p>' : `<button type="button" class="btn small prio pay-planned-prio">לכתוב בפריוריטי · ${dm(p)}</button>`) : ''}
        ${p && !b.dataset.pw ? '<p class="muted small">נשמר במשימון בלבד (אין שדה מתאים בפריוריטי למסמך הזה).</p>' : ''}</div>`;
    };
    const plannedClick = (ev, b, close) => {
      const ref = b.dataset.ref;
      const fail = (btn) => (err) => { btn.disabled = false; toast(err.message, true); };
      const save = ev.target.closest('.pay-planned-save, .pay-planned-clear');
      if (save) {
        const date = save.classList.contains('pay-planned-clear') ? '' : (save.closest('.pay-pop').querySelector('#pay-planned-in')?.value || '');
        save.disabled = true;
        api('POST', '/api/priority/payments/planned-date', { ref, date })
          .then((res) => { close(); toast(res.date ? `תאריך לתשלום: ${dm(res.date)} (במשימון)` : 'חזר למועד המחושב'); return payments(); })
          .catch(fail(save));
        return true;
      }
      const prio = ev.target.closest('.pay-planned-prio');
      if (prio) {
        if (!confirm(`לכתוב בפריוריטי תאריך לתשלום ${dm(b.dataset.planned)}?`)) return true;
        prio.disabled = true;
        api('POST', '/api/priority/payments/planned-date/priority', { ref, confirm: true })
          .then((res) => { close(); toast(`נכתב בפריוריטי: ${dm(res.written)}`); return payments(); })
          .catch(fail(prio));
        return true;
      }
      return false;
    };
    // 📅 להזיז לחודש אחר: 8 חודשים מה-15 הקרוב (לא מועד שעבר — 16.12.26); המועד הנוכחי מסומן; "חזרה למועד המקורי" — כשהוזז
    const openMove = (b) => {
      const cur = b.dataset.day;
      const orig = b.dataset.orig;
      const months = move15s();
      const mon = (m) => new Date(`${m}T00:00:00Z`).toLocaleDateString('he-IL', { month: 'short', timeZone: 'UTC' });
      const { pop, close } = popAt(b, `<div class="pay-pop-h">להזיז את התשלום לחודש</div>
        <div class="pay-months">${months.map((m) => `<button type="button" class="pay-month${m === cur ? ' on' : ''}${m === orig ? ' orig' : ''}" data-m="${m}" aria-pressed="${m === cur}"><b class="num">${dmy15(m)}</b><span>${mon(m)}</span></button>`).join('')}</div>
        ${orig ? `<button type="button" class="btn small ghost pay-month-reset" data-m="">${ui('undo')}<span>חזרה למועד המקורי · ${dm(orig)}</span></button>` : `<p class="muted small">היום נשאר ה-15; רק החודש משתנה.${r.canMove === 'dept' ? ' אפשר כל עוד הכספים לא סגרו את הרשימה ל-15.' : ''}</p>`}
        ${r.canConfirm ? plannedBox(b) : ''}`, 'להזיז את התשלום לחודש');
      pop.addEventListener('click', (ev) => {
        if (plannedClick(ev, b, close)) return;
        const m = ev.target.closest('[data-m]');
        if (!m || m.dataset.m === cur) { if (m) close(); return; }
        m.disabled = true;
        api('POST', '/api/priority/payments/move', { ref: b.dataset.ref, to: m.dataset.m })
          .then((res) => { close(); toast(res.movedFrom ? `הועבר ל-${dm(res.payDay)}` : `חזר למועד המחושב, ${dm(res.payDay)}`); return payments(); })
          .catch((err) => { m.disabled = false; toast(err.message, true); });
      });
    };
    // 🔗 שיוך לתשלום שכבר יצא: התשלומים של הספק (התואמים בסכום קודם), ולאיזו שורה כל אחד כבר שויך
    const openLink = async (b) => {
      b.disabled = true;
      let o;
      try { o = await api('GET', `/api/priority/payments/link?ref=${encodeURIComponent(b.dataset.ref)}`); } catch (err) { toast(err.message, true); return; } finally { b.disabled = false; }
      const kindL = (p) => (p.kind === 'CH' ? `${ui('cheque')}המחאה${p.checkNo ? ` ${esc(p.checkNo)}` : ''}` : `${ui('transfer')}העברה`);
      const list = o.payments.length ? `<ul class="pay-links">${o.payments.map((p) => `<li><button type="button" class="pay-link-o${p.ref === o.current ? ' on' : ''}" data-p="${esc(p.ref)}">
          <span class="pay-link-a num">₪${shekel(p.gross)}${p.match ? ' <span class="pill p-ok">תואם</span>' : ''}</span>
          <span class="pay-link-m"><span class="ltr-inline">${esc(p.ref)}</span> · ${dm(p.date)} · <span class="pay-how">${kindL(p)}</span></span>
          ${p.takenBy.length ? `<span class="pay-link-t">כבר משויך ל-<span class="ltr-inline">${esc(p.takenBy.join(', '))}</span></span>` : ''}</button></li>`).join('')}</ul>`
        : '<p class="muted">אין לספק הזה תשלום שעוד לא משויך לחשבונית ספק (חצי השנה האחרונה).</p>';
      // 🏢 תשלומים של אשל לאותו ספק (לפי הח.פ.) — "שולם מחשבון אשל"
      const payerList = (o.fromPayer ?? []).length ? `<div class="pay-pop-sub"><img src="/img/eshel-mark.svg" alt="" width="16" height="16">שולם מחשבון ${esc(o.fromPayer[0].payerName)}</div><ul class="pay-links">${o.fromPayer.map((p) => `<li><button type="button" class="pay-link-o" data-p="${esc(p.ref)}" data-payer="${esc(p.payer)}">
          <span class="pay-link-a num">₪${shekel(p.gross)}${p.match ? ' <span class="pill p-ok">תואם</span>' : ''}</span>
          <span class="pay-link-m"><span class="ltr-inline">${esc(p.ref)}</span> · ${dm(p.date)} · <span class="pay-how">${kindL(p)}</span></span></button></li>`).join('')}</ul>` : '';
      const { pop, close } = popAt(b, `<div class="pay-pop-h">שיוך לתשלום שיצא · ₪${shekel(o.amount)}</div><div class="muted small">${esc(o.supplier.name || o.supplier.code || '')} · <span class="ltr-inline">${esc(o.docno)}</span> · רק תשלומים שעוד לא משויכים לחשבונית ספק</div>${list}${payerList}`, 'שיוך לתשלום');
      pop.addEventListener('click', (ev) => {
        const x = ev.target.closest('.pay-link-o');
        if (!x) return;
        x.disabled = true;
        api('POST', '/api/priority/payments/link', { ref: b.dataset.ref, payment: x.dataset.p, payer: x.dataset.payer || '' })
          .then((res) => { close(); toast(`שויך ל-${res.paymentRef}${x.dataset.payer ? ' (מחשבון אשל)' : ''} — עבר ל"שולם"`); return payments(); })
          .catch((err) => { x.disabled = false; toast(err.message, true); });
      });
    };
    // ⚡ העכבר על "הוראת העברה" (או פוקוס במקלדת) — הבקשה יוצאת כבר עכשיו, לפני הלחיצה
    // (רק אחרי רבע שנייה על אותו כפתור — מעבר עכבר על הטבלה לא מעמיס על פריוריטי)
    let preT = null;
    const preLetter = (e) => {
      const b = e.target.closest?.('.pay-letter-go:not(.lt-ok)');
      const ref = b?.closest('.pay-pay')?.dataset.ref;
      clearTimeout(preT);
      if (ref) preT = setTimeout(() => letterFetch(ref).catch(() => {}), e.type === 'focusin' ? 0 : 250);
    };
    // 🚦 (10.12.26) הוראה שנשלחה לחתימה (אדום) — כל 20 שניות בודקים אם אושרה, והכפתור הופך לירוק בלי רענון. רק כשיש אדומות
    // במסך והלשונית גלויה; עוזבים את הלוח — נעצר
    clearTimeout(letterWatchT);
    const payBody = main.querySelector('.pay-body');
    const watchLetters = async () => {
      if (!payBody?.isConnected) return;
      const sent = Object.entries(r.toPayment?.letters ?? {}).filter(([, st]) => st === 'pending').map(([k]) => k);
      if (sent.length && !document.hidden) {
        try {
          const now = (await api('POST', '/api/priority/payments/letters', { refs: sent })).letters ?? {};
          if (!payBody.isConnected) return;
          for (const ref of sent) {
            const st = now[ref];
            if (st === 'pending') continue;
            paintLetter(ref, st === 'approved' ? 'approved' : null);
            const sup = r.items?.find((x) => x.ref === ref)?.supplier;
            const who = sup ? ` ל${sup.name || sup.code}` : '';
            if (st === 'approved') toast(`הוראת העברה${who} אושרה ✓`);
            else if (st === 'rejected') toast(`הוראת העברה${who} לא אושרה`, true);
          }
        } catch { /* ננסה שוב בסבב הבא */ }
      }
      letterWatchT = setTimeout(watchLetters, LETTER_WATCH_MS);
    };
    letterWatchT = setTimeout(watchLetters, LETTER_WATCH_MS);
    main.querySelector('.pay-body')?.addEventListener('pointerover', preLetter);
    main.querySelector('.pay-body')?.addEventListener('focusin', preLetter);
    // 🔒 סגירת הרשימה ל-15 / פתיחה מחדש (הפס מעל האריחים — מחוץ ל-‎.pay-body‎)
    // 🙋 מנהל מחלקה — להרשות / לבטל לעובד להזיז תשלומים
    main.querySelector('.pay-movers-go')?.addEventListener('click', (e) => {
      const b = e.currentTarget;
      const { pop } = popAt(b, `<div class="pay-pop-h">מי במחלקה מזיז תשלומים</div>
        <p class="muted small">עובד מסומן רואה את כל התשלומים של המחלקה ויכול להזיז אותם ל-15 אחר, כל עוד הכספים לא סגרו את הרשימה, ולא מועד שקבעו הכספים.</p>
        <ul class="pay-movers-l">${r.movers.team.map((u) => `<li><label><input type="checkbox" data-u="${u.id}" ${u.on ? 'checked' : ''}> ${esc(u.name)}</label></li>`).join('')}</ul>`, 'מי במחלקה מזיז תשלומים');
      pop.addEventListener('change', (ev) => {
        const cb = ev.target.closest('input[data-u]');
        if (!cb) return;
        cb.disabled = true;
        api('POST', '/api/priority/payments/movers', { userId: Number(cb.dataset.u), on: cb.checked })
          .then((res) => { const u = r.movers.team.find((x) => x.id === res.id); if (u) u.on = res.on; toast(res.on ? 'עכשיו יכול להזיז תשלומים' : 'ההרשאה בוטלה'); })
          .catch((err) => { cb.checked = !cb.checked; toast(err.message, true); })
          .finally(() => { cb.disabled = false; });
      });
    });
    main.querySelector('.pay-closed')?.addEventListener('click', (e) => {
      const rcb = e.target.closest('.pay-run-close, .pay-run-open');
      if (!rcb) return;
      const reopen = rcb.classList.contains('pay-run-open');
      if (!confirm(reopen ? 'לפתוח מחדש את הרשימה? מה שנדחה יחזור ל-15 המקורי.' : `לסגור את הרשימה ל-${dmy15(r.run)}? מה שכבר ברשימה נשאר, וכל מסמך שיגיע מעכשיו (גם קבלת סחורה או חשבון חלקי) יעבור ל-15 הבא.`)) return;
      rcb.disabled = true;
      api('POST', '/api/priority/payments/close-run', { reopen })
        .then((res) => { toast(reopen ? `הרשימה נפתחה — ${res.back} מסמכים חזרו` : `הרשימה ל-${dmy15(res.run)} נסגרה · ${res.count} מסמכים`); return payments(); })
        .catch((err) => { rcb.disabled = false; toast(err.message, true); });
    });
    main.querySelector('.pay-body')?.addEventListener('click', (e) => {
      const mv = e.target.closest('.pay-date');
      if (mv) { openMove(mv); return; }
      const ln = e.target.closest('.pay-link');
      if (ln) { openLink(ln); return; }
      const go = e.target.closest('.pay-inv-go');
      if (go) openInvoiceDialog(go.closest('.pay-inv'));
      // 🔗 סגירת חשבוניות: חשבונית שהגיעה במייל ← החלון, איתה
      const mg = e.target.closest('.pay-mail-go');
      if (mg) openInvoiceDialog(mg.closest('tr').querySelector('.pay-inv'), { mailId: Number(mg.dataset.mail) });
      const lx = e.target.closest('.pay-link-ex');
      if (lx) linkExisting(lx);
      // 🔗 לחיצה על השורה עצמה (לא על כפתור / קישור) ← חלון "חשבונית ספק", עם החשבונית מהמייל אם יש (סעיף 15)
      const tr = e.target.closest('tr.pay-close-r');
      if (tr && !e.target.closest('button, a, input, select, label') && !tr.querySelector('.pay-inv a')) {
        const m = tr.querySelector('.pay-mail-go');
        openInvoiceDialog(tr.querySelector('.pay-inv'), m ? { mailId: Number(m.dataset.mail) } : {});
      }
      const so = e.target.closest('.pay-sort');
      if (so) {
        closeSort.dir = closeSort.key === so.dataset.k && closeSort.dir === 'asc' ? 'desc' : 'asc';
        closeSort.key = so.dataset.k;
        payments().then(() => main.querySelector(`.pay-sort[data-k="${so.dataset.k}"]`)?.focus());
      }
      const am = e.target.closest('.pay-nag-mail');
      if (am) addSupplierEmail(am.dataset.key, am.dataset.sup);
      const pay = e.target.closest('.pay-pay-go');
      if (pay) openPaymentDialog(pay.closest('.pay-pay'), pay.dataset.kind);
      if (e.target.closest('.pay-nobank')) {
        api('GET', `/api/priority/payments/missing-banks?${new URLSearchParams(Object.entries({ bucket: payFilter.bucket || '', company: payFilter.company || '' }))}`).then((res) => {
          const dlg = document.createElement('dialog');
          dlg.className = 'pay-inv-dlg';
          dlg.innerHTML = `<form method="dialog" class="pay-inv-f"><h2>ספקים בלי חשבון בנק בכרטיס</h2>
            <p class="muted small" data-info>הספקים ב"ממתין לתשלום" (לפי המועד והחברה שנבחרו) שאין להם חשבון בנק בכרטיס הספק בפריוריטי — ספקים - כספים ← חשבונות בנק. הוראת העברה נבנית רק מהכרטיס.</p>
            ${res.suppliers.length ? `<div class="scroll"><table class="t"><thead><tr><th scope="col">חברה</th><th scope="col">ספק</th><th scope="col">שורות</th><th scope="col">סכום</th><th scope="col">מה חסר</th><th scope="col"></th></tr></thead><tbody>${res.suppliers.map((x) => `<tr><td>${esc(x.companyName)}</td><td><b>${esc(x.name || x.code)}</b> <span class="muted small ltr-inline">${esc(x.code)}</span></td><td class="num">${x.rows}</td><td class="num">₪${shekel(x.total)}</td><td>${esc(x.reason)}</td><td><a class="btn small prio" href="${esc(x.link)}" target="_blank" rel="noopener">כרטיס בפריוריטי ${ui('ext')}</a></td></tr>`).join('')}</tbody></table></div>` : '<p>לכל הספקים בלוח יש חשבון בנק בכרטיס.</p>'}
            <div class="row-actions"><button class="btn" type="submit">סגירה</button></div></form>`;
          document.body.append(dlg);
          dlg.addEventListener('close', () => dlg.remove());
          dlg.showModal();
        }).catch((err) => toast(err.message, true));
      }
      const lt = e.target.closest('.pay-letter-go');
      // ✅ ירוק (אושרה) — ה-PDF החתום ישר, בלי החלון
      if (lt?.classList.contains('lt-ok')) downloadSigned(lt);
      else if (lt) openLetterDialog(lt.closest('.pay-pay'));
      // 🔗 תזכורת לספק — לשלוח עכשיו
      const ng = e.target.closest('.pay-nag');
      if (ng) {
        ng.disabled = true;
        api('POST', '/api/priority/payments/closing/nag', { key: ng.dataset.key, action: 'send' })
          .then((res) => { toast(`נשלחה תזכורת ${res.count} לספק`); return payments(); })
          .catch((err) => { ng.disabled = false; toast(err.message, true); });
      }
      // ❌ "לא זה" — ההצעה לא נכונה
      const nt = e.target.closest('.pay-notthis');
      if (nt) {
        nt.disabled = true;
        api('POST', '/api/priority/payments/not-this', { ref: nt.dataset.ref })
          .then(() => { toast('ההצעה הוסרה — התשלום הזה לא יוצע שוב לשורה'); return payments(); })
          .catch((err) => { nt.disabled = false; toast(err.message, true); });
        return;
      }
      // ✅ "שולם" ביד / להחזיר
      const cf = e.target.closest('.pay-confirm, .pay-unconfirm');
      if (cf) {
        const undo = cf.classList.contains('pay-unconfirm');
        cf.disabled = true;
        api('POST', '/api/priority/payments/confirm-paid', { ref: cf.dataset.ref, undo })
          .then(() => { toast(undo ? 'הוחזר לממתין לתשלום' : 'סומן "שולם" — עבר ל"שולם", והיוזם מקבל הודעה'); return payments(); })
          .catch((err) => { cf.disabled = false; toast(err.message, true); });
      }
    });
    // ✉️ "להוסיף מייל" — נשמר בכרטיס הספק בפריוריטי, והתזכורת הבאה יוצאת אליו
    const addSupplierEmail = (key, sup) => {
      const dlg = document.createElement('dialog');
      dlg.className = 'pay-inv-dlg';
      dlg.innerHTML = `<form method="dialog" class="pay-inv-f"><h2>מייל לחשבוניות — ${esc(sup)}</h2>
          <label>המייל של הספק לחשבוניות<input name="email" type="email" required class="ltr" autocomplete="off" dir="ltr"></label>
          <p class="muted small">נשמר בכרטיס הספק בפריוריטי, והתזכורת הבאה יוצאת אליו.</p>
          <div class="row-actions"><button class="btn prio" type="submit" value="ok">שמירה בכרטיס הספק</button><button class="btn" type="submit" value="cancel" formnovalidate>ביטול</button></div></form>`;
      document.body.append(dlg);
      const f = dlg.querySelector('form');
      dlg.addEventListener('close', () => dlg.remove());
      f.addEventListener('submit', (e) => {
        if (e.submitter?.value !== 'ok') return;
        api('POST', '/api/priority/payments/closing/nag', { key, action: 'email', email: f.email.value.trim() })
          .then((res) => { toast(res.warning || 'נשמר בכרטיס הספק בפריוריטי', Boolean(res.warning)); return payments(); })
          .catch((err) => toast(err.message, true));
      });
      dlg.showModal();
    };
    // 📎 גרירת קובץ (סריקה / PDF / צילום מסך) לשורה בסגירת חשבוניות ← חלון "חשבונית ספק" נפתח מלא, הקובץ בנספחים
    const closeT = main.querySelector('.pay-close-t tbody');
    const MAIL_T = 'application/x-mesimon-mail';
    let inboxItems = [];
    const inboxL = main.querySelector('.pay-inbox-l');
    if (closeT || inboxL) {
      const rowOf = (e) => (e.dataTransfer?.types?.includes('Files') || e.dataTransfer?.types?.includes(MAIL_T) ? e.target.closest('tr.pay-close-r') : null);
      closeT?.addEventListener('dragover', (e) => { const tr = rowOf(e); if (!tr) return; e.preventDefault(); tr.classList.add('drop-over'); });
      closeT?.addEventListener('dragleave', (e) => { const tr = e.target.closest('tr.pay-close-r'); if (tr && !tr.contains(e.relatedTarget)) tr.classList.remove('drop-over'); });
      closeT?.addEventListener('drop', (e) => {
        const tr = rowOf(e);
        if (!tr) return;
        e.preventDefault();
        tr.classList.remove('drop-over');
        // 📥 חשבונית מהאינבויס שנגררה — רק לשורה של אותו ספק (לפי הח.פ.); אחרת — אומרים, ולא פותחים
        const id = Number(e.dataTransfer.getData(MAIL_T) || 0);
        if (id) {
          const m = inboxItems.find((x) => x.id === id);
          const ok = m?.suppliers.some((x) => x.company === tr.dataset.co && x.supname === tr.dataset.sup);
          if (!ok) { toast(m?.suppliers.length ? `החשבונית של ${m.suppliers.map((x) => x.des || x.supname).join(' / ')} — לא של הספק בשורה הזו` : 'לא מצאנו ספק בפריוריטי עם הח.פ. של החשבונית — לבדוק את הח.פ. בכרטיס הספק', true); return; }
          openInvoiceDialog(tr.querySelector('.pay-inv'), { mailId: id });
          return;
        }
        const file = e.dataTransfer.files[0];
        if (file) openInvoiceDialog(tr.querySelector('.pay-inv'), { file });
      });
      // 📥 משמאל: החשבוניות מהאינבויס — לגרירה. לכל אחת: הספק (לפי ח.פ.) וכמה שורות שלו כאן; מעבר עם העכבר — מדגיש את השורות
      const list = main.querySelector('.pay-inbox-l');
      const rowsOf = (m) => [...(closeT?.querySelectorAll('tr.pay-close-r') ?? [])].filter((tr) => m.suppliers.some((x) => x.company === tr.dataset.co && x.supname === tr.dataset.sup));
      api('GET', '/api/priority/payments/closing/inbox').then((res) => {
        inboxItems = res.items;
        if (!list) return;
        list.innerHTML = inboxItems.length ? inboxItems.map((m) => {
          const n = rowsOf(m).length;
          return `<li class="pay-inbox-i${n ? ' has' : ''}" draggable="true" data-mail="${m.id}" tabindex="0">
            <b>${esc(m.suppliers[0]?.des || (m.vat ? `ח.פ. ${m.vat}` : 'ספק לא מזוהה'))}</b>
            <span class="small">חשבונית <span class="ltr-inline">${esc(m.number || '—')}</span>${m.total ? ` · ₪${shekel(m.total)}` : ''}${m.date ? ` · ${esc(dm(m.date))}` : ''}</span>
            <span class="small ${n ? '' : 'muted'}">${n ? `${n} ${n === 1 ? 'שורה' : 'שורות'} של הספק כאן` : 'אין כאן שורה של הספק'} · <a href="${esc(m.file)}" target="_blank" rel="noopener">צפייה</a></span>
            ${m.suppliers.length ? `<button type="button" class="pay-mail-big pay-inbox-go" title="לפתוח ממנה חשבונית ספק מרכזת בפריוריטי — בלי שיוך לתשלום" aria-label="חשבונית ספק מ-${esc(m.number || 'החשבונית')} — לפתוח בפריוריטי">${ui('invoice')}<span>חשבונית ספק</span></button>` : ''}</li>`;
        }).join('') : '<li class="muted small">אין חשבוניות פתוחות באינבויס.</li>';
        filterInbox();   // מה שהוקלד בזמן הטעינה
      }).catch(() => { if (list) list.innerHTML = '<li class="muted small">האינבויס לא זמין כרגע.</li>'; });
      const mark = (li, on) => { const m = inboxItems.find((x) => x.id === Number(li?.dataset.mail)); if (m) rowsOf(m).forEach((tr) => tr.classList.toggle('pay-match', on)); };
      list?.addEventListener('dragstart', (e) => { const li = e.target.closest('.pay-inbox-i'); if (!li) return; e.dataTransfer.setData(MAIL_T, li.dataset.mail); e.dataTransfer.effectAllowed = 'copy'; mark(li, true); });
      list?.addEventListener('dragend', (e) => mark(e.target.closest('.pay-inbox-i'), false));
      list?.addEventListener('mouseover', (e) => { const li = e.target.closest('.pay-inbox-i'); if (li) mark(li, true); });
      list?.addEventListener('mouseout', (e) => { const li = e.target.closest('.pay-inbox-i'); if (li && !li.contains(e.relatedTarget)) mark(li, false); });
      // מקלדת / טלפון (אין גרירה): Enter על חשבונית ← אם יש שורה אחת של הספק — החלון שלה
      const pick = (e) => {
        const li = e.target.closest('.pay-inbox-i');
        if (!li || e.target.closest('a') || (e.type === 'keydown' && e.key !== 'Enter')) return;
        const m = inboxItems.find((x) => x.id === Number(li.dataset.mail));
        // 📥 "חשבונית ספק" — חשבונית ספק מרכזת בלי שיוך לתשלום; אחרי הפתיחה יוצאת מהטור
        const done = () => { li.remove(); inboxItems = inboxItems.filter((x) => x.id !== m?.id); };
        if (e.target.closest('.pay-inbox-go')) { if (m) openInboxInvoice(m.id, {}, done); return; }
        if (e.target.closest('button')) return;
        const trs = m ? rowsOf(m) : [];
        if (trs.length === 1) openInvoiceDialog(trs[0].querySelector('.pay-inv'), { mailId: m.id });
        else if (!trs.length && m?.suppliers.length) openInboxInvoice(m.id, {}, done);
        else toast(trs.length ? 'יש כמה שורות של הספק — לגרור לשורה הנכונה' : 'לא מצאנו ספק בפריוריטי עם הח.פ. של החשבונית', true);
      };
      // 🔎 חיפוש בטור (17.12.26): ספק, מספר החשבונית, סכום (גם בלי פסיקים / ₪), ח.פ., תאריך — כל המילים
      const qIn = main.querySelector('.pay-inbox-s');
      const qN = main.querySelector('.pay-inbox-n');
      const norm = (v) => String(v ?? '').toLowerCase().replace(/[,₪"'״׳]/g, '').trim();
      const hay = (m) => norm([m.suppliers.map((x) => `${x.des} ${x.supname}`).join(' '), m.number, m.vat, m.total, m.total != null ? Number(m.total).toFixed(2) : '', m.net, m.date ? dm(m.date) : '', m.filename].join(' '));
      const filterInbox = () => {
        const words = norm(qIn?.value).split(/\s+/).filter(Boolean);
        let n = 0;
        for (const li of list?.querySelectorAll('.pay-inbox-i') ?? []) {
          const m = inboxItems.find((x) => x.id === Number(li.dataset.mail));
          const ok = !words.length || (m && words.every((w) => hay(m).includes(w)));
          li.hidden = !ok; if (ok) n++;
        }
        if (qN) { qN.hidden = !words.length; qN.textContent = n ? `${n} מתוך ${inboxItems.length}` : 'לא נמצאה חשבונית'; }
      };
      qIn?.addEventListener('input', filterInbox);
      list?.addEventListener('keydown', pick);
      list?.addEventListener('click', pick);
    }
    main.querySelector('.pay-refresh').addEventListener('click', async (e) => {
      const b = e.currentTarget;
      b.disabled = true; b.querySelector('span').textContent = 'קורא…'; b.classList.add('spin');
      try { await payments(true); toast('עודכן מפריוריטי'); } catch (err) { toast(err.message, true); b.disabled = false; b.classList.remove('spin'); b.querySelector('span').textContent = 'רענון מפריוריטי'; }
    });
  }

  // ---------------------------------------------------------------- 📊 צריכת טרנזקציות
  /*
   * שני גרפים נפרדים (קריאה / כתיבה — סדרי גודל שונים, ולכן לא ציר משותף): המונה המצטבר של החודש (קו מלא ושטח), הצפי
   * עד סוף החודש בקצב של השבוע האחרון (מקווקו), קו ההתראה (85%, נקודות) וקו המכסה (קווקו ארוך) — כל קו עם תווית,
   * לא רק צבע. מעבר עם העכבר / האצבע — היום, המצטבר והצריכה של אותו יום. טבלה מלאה מתחת ("לפי יום").
   */
  const compact = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}K` : String(Math.round(n)));
  const full = (n) => Number(n).toLocaleString('he-IL');
  const dayLabel = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' });

  // רוחב הציור לפי המסך — בטלפון ציור צר יותר, כדי שהטקסט לא יתכווץ (‎viewBox‎ מוקטן לרוחב הכרטיס)
  const usageGeom = (narrow) => (narrow ? { W: 360, H: 220, P: { l: 40, r: 10, t: 14, b: 24 } } : { W: 640, H: 230, P: { l: 46, r: 14, t: 14, b: 26 } });

  function usageChart(u, kind, narrow = false) {
    const { W, H, P } = usageGeom(narrow);
    const N = u.daysInMonth;
    const quota = u.quota[kind] || 0;
    const alert = quota * (u.alertPct / 100);
    const total = u.totals[kind];
    const proj = u.projection[kind];
    const cum = kind === 'reads' ? 'cumReads' : 'cumWrites';
    const yMax = Math.max(quota * 1.08, proj * 1.05, total * 1.05, 10);
    const x = (d) => P.l + ((d - 1) / Math.max(1, N - 1)) * (W - P.l - P.r);
    const y = (v) => H - P.b - (v / yMax) * (H - P.t - P.b);
    const pts = u.days.map((d, i) => [x(i + 1), y(d[cum])]);
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join('');
    const area = pts.length ? `${line}L${pts.at(-1)[0].toFixed(1)},${y(0)}L${pts[0][0].toFixed(1)},${y(0)}Z` : '';
    const last = pts.at(-1);
    const ticksY = quota ? [0, quota / 2, quota] : [0, yMax / 2, yMax];
    const ticksX = [...new Set(narrow ? [1, 15, N] : [1, 8, 15, 22, N])];
    const ref = (v, cls, label) => (v > 0 ? `<line class="u-ref ${cls}" x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}"/><text class="u-ref-t" x="${P.l + 4}" y="${y(v) - 5}" direction="rtl" text-anchor="end">${label}</text>` : '');
    return `<svg class="u-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${kind === 'reads' ? 'קריאות' : 'כתיבות'} מצטברות החודש: ${full(total)}${quota ? ` מתוך ${full(quota)}` : ''}">
      ${ticksY.map((v) => `<line class="u-gl" x1="${P.l}" x2="${W - P.r}" y1="${y(v)}" y2="${y(v)}"/><text class="u-axis" x="${P.l - 6}" y="${y(v) + 4}" text-anchor="end">${compact(v)}</text>`).join('')}
      ${ticksX.map((d) => `<text class="u-axis" x="${x(d)}" y="${H - 8}" text-anchor="middle">${d}</text>`).join('')}
      ${ref(alert, 'warn', `התראה ${u.alertPct}%`)}
      ${ref(quota, 'bad', `מכסה ${compact(quota)}`)}
      ${area ? `<path class="u-area" d="${area}"/>` : ''}
      ${last && u.today && N > u.days.length ? `<path class="u-proj" d="M${last[0]},${last[1]}L${x(N)},${y(proj)}"/>` : ''}
      ${line ? `<path class="u-line" d="${line}"/>` : ''}
      ${last ? `<circle class="u-dot" cx="${last[0]}" cy="${last[1]}" r="4.5"/>` : ''}
      <line class="u-cross" x1="0" x2="0" y1="${P.t}" y2="${H - P.b}" hidden/>
      <circle class="u-hdot" r="4.5" hidden/>
      <rect class="u-hit" x="${P.l}" y="${P.t}" width="${W - P.l - P.r}" height="${H - P.t - P.b}"/>
    </svg>`;
  }

  function usageCard(u, kind, narrow) {
    const quota = u.quota[kind] || 0;
    const pct = u.pct[kind];
    const pp = u.projectionPct[kind];
    const state = pct >= 100 ? ['bad', 'alert', 'המכסה נגמרה'] : pct >= u.alertPct ? ['warn', 'alert', `מעל ${u.alertPct}%`]
      : pp >= 100 ? ['warn', 'alert', 'בקצב הזה — חריגה'] : ['ok', 'check', 'תקין'];
    return `<div class="u-card" data-kind="${kind}">
      <div class="u-head">
        <div><div class="u-title">${kind === 'reads' ? 'קריאות' : 'כתיבות'}</div>
          <div class="u-big num">${full(u.totals[kind])}${quota ? `<span class="muted"> / ${compact(quota)}</span>` : ''}</div></div>
        <span class="pill u-${state[0]}">${ui(state[1])}${esc(state[2])}${quota ? ` · ${pct}%` : ''}</span>
      </div>
      ${usageChart(u, kind, narrow)}
      <div class="u-tip" hidden></div>
      <div class="u-legend"><span><i class="k line"></i>בפועל</span>${u.today ? `<span><i class="k proj"></i>צפי לסוף החודש: <b class="num">${compact(u.projection[kind])}</b>${quota ? ` (${pp}%)` : ''}</span>` : ''}<span><i class="k warn"></i>${u.alertPct}%</span><span><i class="k bad"></i>מכסה</span></div>
    </div>`;
  }

  /** מעבר עם העכבר / האצבע על הגרף — קו אנכי, נקודה ותווית: היום, המצטבר והצריכה של אותו יום */
  function usageHover(card, u, kind, narrow) {
    const svg = card.querySelector('.u-svg');
    const tip = card.querySelector('.u-tip');
    const cross = svg.querySelector('.u-cross');
    const dot = svg.querySelector('.u-hdot');
    const { W, H, P } = usageGeom(narrow);
    const N = u.daysInMonth;
    const cum = kind === 'reads' ? 'cumReads' : 'cumWrites';
    const yMax = Math.max((u.quota[kind] || 0) * 1.08, u.projection[kind] * 1.05, u.totals[kind] * 1.05, 10);
    const hide = () => { cross.setAttribute('hidden', ''); dot.setAttribute('hidden', ''); tip.hidden = true; };
    const show = (ev) => {
      if (!u.days.length) return;
      const r = svg.getBoundingClientRect();
      const vx = ((ev.clientX - r.left) / r.width) * W;
      const i = Math.min(u.days.length - 1, Math.max(0, Math.round(((vx - P.l) / (W - P.l - P.r)) * (N - 1))));
      const d = u.days[i];
      const px = P.l + (i / Math.max(1, N - 1)) * (W - P.l - P.r);
      const py = H - P.b - (d[cum] / yMax) * (H - P.t - P.b);
      cross.setAttribute('x1', px); cross.setAttribute('x2', px); cross.removeAttribute('hidden');
      dot.setAttribute('cx', px); dot.setAttribute('cy', py); dot.removeAttribute('hidden');
      tip.innerHTML = `<b>${dayLabel(d.day)}</b><br>מצטבר: <span class="num">${full(d[cum])}</span><br>באותו יום: <span class="num">${full(d[kind])}</span>`;
      tip.hidden = false;
      const left = (px / W) * r.width;
      tip.style.left = `${Math.min(r.width - tip.offsetWidth - 4, Math.max(4, left - tip.offsetWidth / 2))}px`;
      // ‎offsetTop‎ אין ל-SVG — המיקום ביחס לכרטיס מהגבולות
      const top = r.top - card.getBoundingClientRect().top + (py / H) * r.height - tip.offsetHeight - 10;
      tip.style.top = `${Math.max(0, top)}px`;
    };
    const hit = svg.querySelector('.u-hit');
    hit.addEventListener('pointermove', show);
    hit.addEventListener('pointerdown', show);
    hit.addEventListener('pointerleave', hide);
  }

  async function usagePanel(box, month = null) {
    let u;
    try { u = await api('GET', `/api/priority/usage${month ? `?month=${month}` : ''}`); } catch (e) { box.innerHTML = `<p class="note warn">${ui('alert')} ${esc(e.message)}</p>`; return; }
    const now = new Date();
    const months = [0, 1, 2].map((k) => { const d = new Date(now.getFullYear(), now.getMonth() - k, 1); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; });
    const mLabel = (m) => new Date(`${m}-15T12:00:00`).toLocaleDateString('he-IL', { month: 'long', year: 'numeric' });
    const partial = u.since && u.since > `${u.month}-01`;
    const narrow = box.clientWidth < 560;
    box.innerHTML = `
      <div class="row-actions u-months">${months.map((m) => `<button class="chip" type="button" data-m="${m}" aria-pressed="${m === u.month}">${esc(mLabel(m))}</button>`).join('')}</div>
      ${partial ? `<p class="hint">${ui('alert')} המונה של משימון פועל מ-${esc(dayLabel(u.since))} — מה שנקרא לפני כן בחודש הזה לא נספר כאן.</p>` : ''}
      <div class="u-grid">${usageCard(u, 'reads', narrow)}${usageCard(u, 'writes', narrow)}</div>
      <details class="u-more"><summary>מי צורך — לפי מסך בפריוריטי</summary>
        <div class="scroll"><table class="t"><thead><tr><th>מסך</th><th>קריאות</th><th>כתיבות</th></tr></thead><tbody>
          ${u.entities.length ? u.entities.map((e) => `<tr><td class="ltr">${esc(e.key)}</td><td class="num">${full(e.reads)}</td><td class="num">${full(e.writes)}</td></tr>`).join('') : '<tr><td colspan="3" class="muted">עוד לא נספר כלום החודש</td></tr>'}
        </tbody></table></div></details>
      <details class="u-more"><summary>לפי יום</summary>
        <div class="scroll"><table class="t"><thead><tr><th>יום</th><th>קריאות</th><th>מצטבר</th><th>כתיבות</th><th>מצטבר</th></tr></thead><tbody>
          ${u.days.slice().reverse().map((d) => `<tr><td>${esc(dayLabel(d.day))}</td><td class="num">${full(d.reads)}</td><td class="num">${full(d.cumReads)}</td><td class="num">${full(d.writes)}</td><td class="num">${full(d.cumWrites)}</td></tr>`).join('')}
        </tbody></table></div></details>`;
    for (const kind of ['reads', 'writes']) usageHover(box.querySelector(`.u-card[data-kind="${kind}"]`), u, kind, narrow);
    for (const b of box.querySelectorAll('.u-months .chip')) b.addEventListener('click', () => usagePanel(box, b.dataset.m));
  }

  // 🧾 יומן הפעולות הכספיות (#376) — מנהלי מערכת
  const FIN_ACTIONS = { 'payment-draft': 'טיוטת תשלום', 'mark-paid': 'סומן "שולם"', 'unmark-paid': 'הוחזר לממתין', 'supplier-invoice': 'חשבונית ספק', 'export-xlsx': 'ייצוא לאקסל', 'close-run': 'סגירת הרשימה ל-15', 'reopen-run': 'פתיחת הרשימה ל-15', 'supplier-bank': 'חשבון בנק בכרטיס ספק', 'move-pay-day': 'הועבר ל-15 אחר (מנהל מחלקה)', 'move-grant': 'הרשאה להזיז תשלומים' };
  async function financeLogPanel(box) {
    let r;
    try { r = await api('GET', '/api/priority/finance-log'); } catch (e) { box.innerHTML = `<p class="note warn">${ui('alert')} ${esc(e.message)}</p>`; return; }
    const when = (at) => new Date(at).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });
    box.innerHTML = r.items.length ? `<div class="scroll"><table class="t"><thead><tr><th>מתי</th><th>מי</th><th>פעולה</th><th>חברה</th><th>שורה / סינון</th><th>מסמך</th><th>סכום</th><th>ספק</th><th>חשבון</th><th>מצב</th></tr></thead><tbody>
      ${r.items.map((x) => `<tr><td class="num">${esc(when(x.at))}</td><td>${esc(x.userName || '—')}</td><td>${esc(FIN_ACTIONS[x.action] ?? x.action)}</td><td class="ltr">${esc(x.company)}</td><td class="ltr">${esc(x.ref)}</td><td class="ltr">${esc(x.doc)}</td><td class="num">${x.amount === null ? '' : esc(Number(x.amount).toLocaleString('he-IL'))}</td><td class="ltr">${esc(x.supplier)}</td><td class="ltr">${esc(x.account)}</td><td${x.status === 'ok' ? '' : ` title="${esc(x.error)}"`}>${x.status === 'ok' ? 'בוצע' : `נכשל (${esc(x.status.replace('error:', ''))})`}</td></tr>`).join('')}
    </tbody></table></div>` : '<p class="muted">אין פעולות עדיין.</p>';
  }

  // ---------------------------------------------------------------- הגדרות
  async function settings() {
    const [s, log] = await Promise.all([api('GET', '/api/priority/settings'), api('GET', '/api/priority/log')]);
    let companies = s.companies.map((c) => ({ ...c }));
    const initialWrite = new Set(s.companies.filter((c) => c.write).map((c) => c.code));
    const conn = s.connection;

    pane().innerHTML = `
      <div class="greet"><h1>הגדרות פריוריטי</h1><p>השינויים נשמרים בכפתור "שמירה" שבתחתית — גם כשעוברים בין החלקים בכרטסת.</p></div>
      ${s.testLock ? `<p class="note warn">${ui('alert')} סביבת בדיקות: אף חברה אינה פתוחה לכתיבה, מה שלא יישמר כאן.</p>` : ''}
      <section class="panel" id="usage" data-set="usage">
        <div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${ui('chart')}</span>צריכת טרנזקציות</h2><p>המונה של החודש — מתאפס ב-1 לחודש. קריאה = כל שורה שחוזרת מפריוריטי (כולל תתי-מסכים), כתיבה = פעולה. לפי הספירה של משימון — הקובע הוא דוח "ספירת טרנזקציות API" של פריוריטי. ב-${esc(s.defaults.alertPct ?? 85)}% מהמכסה, וב-100%, מנהלי המערכת מקבלים התראה.</p></div>
        <div id="usage-body">${loading(true)}</div>
        <div class="grid-form">
          <label for="q-read">מכסת קריאות לחודש<input id="q-read" class="ltr num" inputmode="numeric" value="${esc(Number(s.defaults.readQuota ?? 2000000).toLocaleString('en-US'))}"></label>
          <label for="q-write">מכסת כתיבות לחודש<input id="q-write" class="ltr num" inputmode="numeric" value="${esc(Number(s.defaults.writeQuota ?? 50000).toLocaleString('en-US'))}"></label>
          <label for="q-pct">התראה מ-% מהמכסה<input id="q-pct" class="ltr num" type="number" min="50" max="99" value="${esc(s.defaults.alertPct ?? 85)}"></label>
        </div>
        <p class="hint">המכסות — מהחוזה עם פריוריטי. נשמרות בכפתור "שמירה" שבתחתית המסך.</p>
      </section>

      <section class="panel" data-set="connection">
        <div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${ui('plug')}</span>חיבור לפריוריטי</h2><p>משתמש ה-API של הארגון. הסיסמה נשמרת מוצפנת ולא מוצגת שוב — כדי להחליף, מקלידים חדשה.</p></div>
        <div class="grid-form">
          <label for="c-host">כתובת השרת<input id="c-host" class="ltr" value="${esc(conn.host)}"></label>
          <label for="c-ini">קובץ הסביבה<input id="c-ini" class="ltr" value="${esc(conn.ini)}"></label>
          <label for="c-user">שם משתמש API<input id="c-user" class="ltr" value="${esc(conn.user)}" placeholder="${conn.fromServer.user ? 'מוגדר בשרת (PRIORITY_USER)' : ''}" autocomplete="off"></label>
          <label for="c-pass">סיסמת API<input id="c-pass" class="ltr" type="password" autocomplete="new-password" placeholder="${conn.hasPassword ? '•••••••• שמורה' : conn.fromServer.password ? 'מוגדרת בשרת (PRIORITY_PASSWORD)' : 'לא הוגדרה'}"></label>
        </div>
        <div class="row-actions"><button class="btn" id="c-test">${ui('plug')}<span>בדיקת חיבור</span></button><span class="status" id="c-status"></span></div>
      </section>

      <section class="panel" id="invoice-box" data-set="invoice-box">
        <div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${ui('invoice')}</span>תיבת חשבוניות</h2><p>תיבת מייל שכל תפקידה להביא חשבוניות ספק (למשל invoice.me). החשבוניות ממנה מוצעות בחלון "חשבונית ספק" ובהעברות, לפי הח.פ. משימון לא רואה אותה: אין ממנה הצעות משימה, תשובות או הודעות בבוט. תיבות המייל של העובדים לא משתנות — הן ממשיכות להציע משימות וגם להביא חשבוניות.</p></div>
        <div id="ib-body">${loading(true)}</div>
      </section>

      <section class="panel" data-set="companies">
        <div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${ui('building')}</span>חברות</h2><p>כל החברות בפריוריטי. כתיבה — לאן מותר לקלוט מהבוט ומהמסך. התראות — באילו חברות שולחים "הזמנה הועברה לספק" והודעה לחותם הבא על דרישה.</p></div>
        <div class="scroll sticky-wrap" tabindex="0" role="region" aria-label="טבלת החברות"><table class="t" id="co"></table></div>
        <div class="row-actions"><button class="btn small" id="co-add">${ui('plus')}<span>חברה</span></button>
          <label class="btn small co-stamps-btn">${ui('plus')}<span>העלאת חותמות — כמה קבצים</span><input type="file" id="co-stamps" class="sr-only" accept="image/png,image/jpeg" multiple></label>
          <span class="muted small">חותמת — סריקה או צילום (PNG / JPG), והיא הופכת ל-PNG שקוף לפני השמירה. כמה קבצים — לפי שם הקובץ: קוד החברה או הח.פ. (raba.png, 516941705.jpg).</span></div>
      </section>

      <section class="panel" data-set="signers">
        <div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${ui('transfer')}</span>מורשי חתימה — הוראות העברה</h2><p>לכל חברה בנפרד: מי חותם על הוראת העברה (משתמשי משימון, או מורשה חתימה נוסף מחוץ למשימון — שם וטלפון או מייל; עם התפקיד שמופיע מתחת לחתימה במכתב). "שליחה לחתימה" בחלון הוראת העברה שולחת לכל אחד קישור בוואטסאפ או במייל, עם המסמך ומקום לחתימה. לכולם במקביל: כולם חותמים, או הראשון שחותם. בסוף, מי ששלח (ומי שמקבל/ת את ההוראה החתומה) מקבל מייל עם ה-PDF המאוחד, עם כל החתימות. חותמת החברה (בטבלת החברות, ליד הלוגו) נכנסת בסוף הסבב — על חתימות המנכ"ל והיו"ר, או על החותם היחיד. נשמר בכפתור "שמירה".</p></div>
        <div id="sg-list"></div>
      </section>

      <section class="panel" data-set="purchase">
        <div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${ui('cart')}</span>רכש — מק"טים לבנייה</h2><p>פריט בדרישת רכש שאין לו מק"ט נשלח במייל לבניית מק"ט (דרישה לא יוצאת עם מק"ט כללי), והיוזם מקבל הודעה כשהמק"ט נבנה. בקבלת סחורה — הבוט שואל אם לשלוח. היא מקבלת גם דרישה שנשארה טיוטא כי פריוריטי דחה שורה (למשל אין תקציב בפרויקט לתת הפרק). היא גם מקבלת בבוט את הפריטים מהזמנות סופיות שאינם במחירון הספק (פריטים למחירון). ריק — הכל למנהלי המערכת, ובדרישה: רק המזוהים.</p></div>
        <div class="grid-form">
          <label for="b-user">מנהלת הרכש — מתוך המשתמשים של משימון<select id="b-user">
            <option value="">— לא הוגדרה —</option>
            ${(s.users ?? []).map((u) => `<option value="${u.id}"${u.id === s.defaults.buyerUserId ? ' selected' : ''}>${esc(u.name)}${u.department ? ` · ${esc(u.department)}` : ''} — ${esc(u.email)}</option>`).join('')}
          </select></label>
          ${!s.defaults.buyerUserId && s.defaults.buyerEmail ? `<p class="hint" data-keep>מוגדר היום: ${esc(s.defaults.buyerName || '')} ${esc(s.defaults.buyerEmail)} — אינו משתמש פעיל במשימון. בחרו משתמש מהרשימה.</p>` : ''}
        </div>
      </section>


      <section class="panel" data-set="paid">
        <div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${ui('users')}</span>תשלומים — מי עוד מקבל "שולם"</h2><p>כשתשלום יוצא, מקבלים הודעה: מי שהעביר לתשלום, מנהל המחלקה שלו ומנהלי הפרויקט (לפי "פרויקטים ומנהלים"). כאן — מי עוד מקבל, לפי המחלקה של מי שהעביר. למשל: המזכירות מקבלת את כל ה"שולם" של מחלקת התכנון.</p></div>
        <div class="grid-form">
          <label for="paid-mail">"שולם" במייל<select id="paid-mail">
            <option value="digest"${(s.defaults.paidMail ?? 'digest') === 'digest' ? ' selected' : ''}>מייל אחד בבוקר — טבלה ואקסל של מה ששולם</option>
            <option value="instant"${s.defaults.paidMail === 'instant' ? ' selected' : ''}>מייל לכל תשלום, ברגע שזוהה</option>
          </select></label>
        </div>
        <p class="muted">ההתראה במשימון יוצאת בכל מקרה — אחת לכל תשלום.</p>
        <ul class="plain" id="cc-list"></ul>
        <div class="grid-form">
          <label for="cc-dept">מחלקה<select id="cc-dept">${(s.departments ?? []).map((d) => `<option value="${d.id}">${esc(d.name)}</option>`).join('')}</select></label>
          <label for="cc-user">מקבל/ת גם<select id="cc-user">${(s.users ?? []).map((u) => `<option value="${u.id}">${esc(u.name)}${u.department ? ` · ${esc(u.department)}` : ''}</option>`).join('')}</select></label>
        </div>
        <div class="row-actions"><button class="btn small" id="cc-add" type="button">${ui('plus')}<span>הוספה</span></button></div>
      </section>

      <section class="panel" data-set="closing">
        <div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${ui('mail')}</span>התאמות ספקים — תזכורות לספקים</h2><p>ספק ששולם לו (העברה או המחאה) ולא שלח חשבונית מס: מהיום שנקבע בחודש — מייל "טרם התקבלה חשבונית מס" עם התאריך, הסכום, הפרויקט והאסמכתא, ובקשה לשלוח לאינבויס. חוזר כל כמה ימים, בימי עבודה, עד שהחשבונית מגיעה לאינבויס (או נפתחת לה חשבונית ספק). נשלח מתיבת האינבויס אם היא מחוברת למשימון; אחרת — מהשולח שנבחר, והתשובה לאינבויס. <b>מייל החוצה, לספקים</b> — כבוי עד שמסמנים.</p></div>
        <div class="grid-form">
          <label class="pay-mine"><span><input type="checkbox" id="n-on" ${s.defaults.invoiceNag?.enabled ? 'checked' : ''}> לשלוח תזכורות לספקים</span></label>
          <label for="n-box">כתובת האינבויס<input id="n-box" class="ltr" type="email" value="${esc(s.defaults.invoiceNag?.mailbox ?? '')}" placeholder="invoice@…"></label>
          <label for="n-user">שולח, כשהאינבויס לא מחוברת<select id="n-user"><option value="">— שרת הדואר של משימון —</option>
            ${(s.users ?? []).map((u) => `<option value="${u.id}"${u.id === s.defaults.invoiceNag?.senderUserId ? ' selected' : ''}>${esc(u.name)}${u.department ? ` · ${esc(u.department)}` : ''}</option>`).join('')}</select></label>
          <label for="n-day">מאיזה יום בחודש<input id="n-day" class="ltr num" type="number" min="1" max="28" value="${esc(s.defaults.invoiceNag?.day ?? 25)}"></label>
          <label for="n-every">כל כמה ימים<input id="n-every" class="ltr num" type="number" min="1" max="14" value="${esc(s.defaults.invoiceNag?.everyDays ?? 2)}"></label>
          <label for="n-max">עד כמה פעמים<input id="n-max" class="ltr num" type="number" min="1" max="30" value="${esc(s.defaults.invoiceNag?.maxTimes ?? 10)}"></label>
        </div>
      </section>

      <section class="panel" data-set="defaults">
        <div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${ui('sliders')}</span>ברירות מחדל לקליטה</h2><p>מה שהבוט ממלא בקבלת הסחורה ובדרישת הרכש כשהמסמך לא אומר. <b>שינוי חל מיד על כל מה שנכתב לפריוריטי</b> — ונרשם ביומן השינויים.</p></div>
        <div class="grid-form">
          <label for="d-pay">תנאי תשלום<select id="d-pay">${s.payTerms.map((p) => `<option value="${esc(p.code)}"${p.code === s.defaults.payCode ? ' selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
          <label for="d-wh">מחסן, כשלפרויקט אין<input id="d-wh" class="ltr" value="${esc(s.defaults.warehouse)}" maxlength="32" required></label>
          <label for="d-chap">תת פרק לשורה כללית<input id="d-chap" class="ltr" value="${esc(s.defaults.chapter)}" maxlength="20" required></label>
          <label for="d-topic">משאב לשורה כללית<input id="d-topic" class="ltr" value="${esc(s.defaults.topic)}" maxlength="20" required></label>
          <label for="d-pd">סוג דרישת רכש<select id="d-pd">${Object.entries(s.pdTypes ?? {}).map(([c, n]) => `<option value="${esc(c)}"${c === s.defaults.pdType ? ' selected' : ''}>${esc(c)} · ${esc(n)}</option>`).join('')}</select></label>
          <label for="d-final">הזמנה נחשבת סופית כשהיא (מופרד בפסיקים)<input id="d-final" value="${esc(s.defaults.poFinalStatuses.join(', '))}"></label>
          <label for="d-vat">קוד מע"מ למסמך בלי מע"מ<select id="d-vat">${Object.entries(s.taxCodes ?? {}).map(([c, n]) => `<option value="${esc(c)}"${c === s.defaults.noVatCode ? ' selected' : ''}>${esc(c)} · ${esc(n)}</option>`).join('')}</select></label>
          <label for="d-ttl">טיוטא שלא אושרה מתבטלת אחרי (שעות)<input id="d-ttl" class="ltr num" type="number" min="1" max="168" value="${esc(s.defaults.draftTtlHours)}"></label>
        </div>
        <div class="scroll"><table class="t defs">
          <tr><td>פריט כללי לשורה בלי מק"ט</td><td class="ltr">${esc(s.defaults.generalPart)}</td></tr>
        </table></div>
        <p class="muted" data-info>הפריט הכללי קבוע: לפיו הבוט מזהה שורות כלליות גם במסמכים שכבר בפריוריטי.</p>
      </section>

      <div class="row-actions savebar">
        <button class="btn pri" id="save">${ui('save')}<span>שמירה</span></button><span id="confirm"></span>
        <span class="hint">${s.updatedAt ? `נשמר לאחרונה ${new Date(s.updatedAt).toLocaleString('he-IL')}${s.updatedBy ? ` · ${esc(s.updatedBy.name)}` : ''}` : 'עוד לא נשמר במסך — הערכים נגזרים מההגדרות הקודמות'}</span>
      </div>

      <section class="panel" data-set="log">
        <div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${ui('history')}</span>יומן שינויים</h2></div>
        ${log.items.length ? `<ul class="log">${log.items.map((x) => `<li><time class="num">${new Date(x.at).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' })}</time><b>${esc(x.by?.name ?? '—')}</b><span>${x.changes.map(esc).join(' · ')}</span></li>`).join('')}</ul>` : '<p class="muted">אין שינויים עדיין.</p>'}
      </section>

      <section class="panel" data-set="finance-log">
        <div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${ui('history')}</span>יומן פעולות כספיות</h2><p>מה נעשה בלוח התשלומים: טיוטת תשלום, "שולם" ביד והחזרה, חשבונית ספק וייצוא לאקסל — גם מה שנכשל. רק מנהלי מערכת רואים. מהחשבון — 4 הספרות האחרונות בלבד.</p></div>
        <div id="finance-log-body">${loading(true)}</div>
      </section>`;

    financeLogPanel($('#finance-log-body'));

    usagePanel($('#usage-body'));
    invoiceBoxPanel($('#ib-body'));

    // 💰 "מי עוד מקבל שולם" — ‎{ [מחלקה]: [משתמשים] }‎
    const paidCc = Object.fromEntries(Object.entries(s.defaults.paidCc ?? {}).map(([d, ids]) => [d, [...ids].map(Number)]));
    const deptName = (id) => (s.departments ?? []).find((d) => String(d.id) === String(id))?.name ?? `מחלקה ${id}`;
    const userName = (id) => (s.users ?? []).find((u) => u.id === Number(id))?.name ?? `משתמש ${id}`;
    function drawCc() {
      const items = Object.entries(paidCc).flatMap(([d, ids]) => ids.map((u) => ({ d, u })));
      $('#cc-list').innerHTML = items.length ? items.map(({ d, u }) => `<li class="cc-row"><b>${esc(deptName(d))}</b> ← ${esc(userName(u))} <button type="button" class="btn small icon-only" data-cc-del="${d}:${u}" aria-label="להסיר: ${esc(userName(u))} מ${esc(deptName(d))}" title="הסרה">${ui('x')}</button></li>`).join('')
        : '<li class="muted">אין — רק מי שהעביר ומנהל המחלקה שלו.</li>';
    }
    drawCc();
    $('#cc-add').addEventListener('click', () => {
      const d = $('#cc-dept').value; const u = Number($('#cc-user').value);
      if (!d || !u) return;
      paidCc[d] = [...new Set([...(paidCc[d] ?? []), u])]; drawCc();
    });
    $('#cc-list').addEventListener('click', (e) => {
      const b = e.target.closest('[data-cc-del]');
      if (!b) return;
      const [d, u] = b.dataset.ccDel.split(':');
      paidCc[d] = (paidCc[d] ?? []).filter((x) => x !== Number(u));
      if (!paidCc[d].length) delete paidCc[d];
      drawCc();
    });
    const F = { test: 'סביבת בדיקה', write: 'כתיבה', poNotify: 'התראות הזמנות רכש', pdNotify: 'התראה לחותם' };
    const tg = (on, f, i) => `<button type="button" class="tg" role="switch" aria-checked="${Boolean(on)}" data-f="${f}" data-i="${i}" aria-label="${F[f]} — ${esc(companies[i].name || companies[i].code || 'חברה חדשה')}"></button>`;
    const saved = new Set(companies.map((c) => c.code));
    // 🖼 לוגו ו-✍️ חותמת: אריח אחד — גרירת קובץ או לחיצה מעלים / מחליפים; בפינה (במעבר עכבר / פוקוס): בגודל מלא והסרה. נשמרים מיד
    const IMG = { logo: 'הלוגו', stamp: 'החותמת' };
    const imgCell = (kind, c, i) => {
      if (!saved.has(c.code)) return '<span class="muted">אחרי שמירה</span>';
      const nm = esc(c.name || c.code);
      const src = c[kind] ? `/api/priority/settings/${kind}/${encodeURIComponent(c.code)}?v=${encodeURIComponent(c[kind])}` : '';
      const tip = `${c[kind] ? 'החלפת' : kind === 'stamp' ? 'סריקה של' : 'העלאת'} ${IMG[kind]} — גרירה לכאן או לחיצה`;
      return `<div class="co-drop${src ? ' has' : ''}" data-drop="${kind}:${i}">
        <label class="co-pick" title="${tip}">${src ? `<img src="${src}" alt="${IMG[kind]} של ${nm}">` : `${ui('upload')}<span>${kind === 'stamp' ? 'סריקה' : 'העלאה'}</span>`}<input type="file" class="sr-only" accept="image/png,image/jpeg" data-img="${kind}:${i}" aria-label="${tip} (${nm})"></label>
        ${src ? `<div class="co-acts"><a class="co-act" href="${src}" target="_blank" rel="noopener" aria-label="${IMG[kind]} של ${nm} בגודל מלא" title="בגודל מלא">${ui('ext')}</a><button type="button" class="co-act" data-img-del="${kind}:${i}" aria-label="הסרת ${IMG[kind]} של ${nm}" title="הסרה">${ui('x')}</button></div>` : ''}
      </div>`;
    };
    function drawCompanies() {
      const codes = companies.map((c) => c.code);
      $('#co').innerHTML = '<tr><th>קוד</th><th>שם</th><th>ח.פ.</th><th title="לתחתית המכתבים (הוראת העברה): כתובת וטלפון">למכתבים</th><th title="לראש המכתבים (הוראת העברה) — PNG או JPG. הפורמט זהה בכל החברות, רק הלוגו משתנה">לוגו</th><th title="סריקה של חותמת החברה — הופכת ל-PNG שקוף. בסוף סבב החתימות על הוראת העברה: על חתימות המנכ״ל והיו״ר">חותמת</th><th>עותק בדיקה</th><th>סביבת בדיקה</th><th>כתיבה</th><th>התראות הזמנות</th><th>התראה לחותם</th><th></th></tr>' +
        companies.map((c, i) => `<tr>
          <td><input type="text" class="ltr" data-k="code" data-i="${i}" value="${esc(c.code)}" aria-label="קוד"></td>
          <td><input type="text" data-k="name" data-i="${i}" value="${esc(c.name)}" aria-label="שם" class="co-name"></td>
          <td><input type="text" class="ltr num" data-k="vat" data-i="${i}" value="${esc(c.vat)}" aria-label="ח.פ."></td>
          <td class="co-letter"><input type="text" data-k="address" data-i="${i}" value="${esc(c.address ?? '')}" aria-label="כתובת למכתבים" placeholder="כתובת"><input type="text" class="ltr num" data-k="phone" data-i="${i}" value="${esc(c.phone ?? '')}" aria-label="טלפון למכתבים" placeholder="טלפון"></td>
          <td class="co-logo">${imgCell('logo', c, i)}</td>
          <td class="co-logo">${imgCell('stamp', c, i)}</td>
          <td><select data-k="sandbox" data-i="${i}" aria-label="עותק בדיקה"><option value="">—</option>${codes.filter((x) => x !== c.code).map((x) => `<option ${x === c.sandbox ? 'selected' : ''}>${esc(x)}</option>`).join('')}</select></td>
          <td>${tg(c.test, 'test', i)}</td><td>${tg(c.write, 'write', i)}</td><td>${tg(c.poNotify, 'poNotify', i)}</td><td>${tg(c.pdNotify, 'pdNotify', i)}</td>
          <td><button class="btn small" data-del="${i}" aria-label="הסרת ${esc(c.name || c.code || 'השורה')}">${ui('x')}</button></td></tr>`).join('');
    }
    drawCompanies();
    // 🖼 לוגו / ✍️ חותמת — נשמרים מיד; החותמת: הסריקה ← PNG שקוף בדפדפן (‎stamp.js‎). חברה שעוד לא נשמרה — קודם לשמור
    const putImage = async (kind, c, file) => {
      const data = kind === 'stamp' ? await window.Stamp.fromFile(file) : (await window.Logo.fromFile(file)).data;
      const r = await api('PUT', `/api/priority/settings/${kind}/${encodeURIComponent(c.code)}`, { data });
      c[kind] = r.companies.find((x) => x.code === c.code)?.[kind] ?? '';
    };
    // 🖼 לוגו שהועלה עוד לפני החיתוך (07.12.26) — השוליים הריקים נחתכים פעם אחת כשנכנסים להגדרות, כדי שימלא את הריבוע ואת ראש המכתב
    (async () => {
      let n = 0;
      for (const c of companies.filter((x) => x.logo && saved.has(x.code))) {
        try {
          const blob = await (await fetch(`/api/priority/settings/logo/${encodeURIComponent(c.code)}?v=${encodeURIComponent(c.logo)}`)).blob();
          const r = await window.Logo.fromBlob(blob);
          if (!r.trimmed) continue;
          const res = await api('PUT', `/api/priority/settings/logo/${encodeURIComponent(c.code)}`, { data: r.data });
          c.logo = res.companies.find((x) => x.code === c.code)?.logo ?? c.logo;
          n += 1;
        } catch { /* לוגו שלא נקרא — נשאר כמו שהוא */ }
      }
      if (n) { drawCompanies(); toast(`השוליים הריקים סביב ${n === 1 ? 'לוגו אחד' : `${n} לוגואים`} נחתכו — הלוגו ממלא את הריבוע ואת ראש המכתב`); }
    })();
    const uploadImage = async (key, file, el = null) => {
      const [kind, i] = key.split(':');
      const c = companies[+i];
      if (!/^image\/(png|jpeg)$/.test(file.type)) { toast('צריך תמונה מסוג PNG או JPG', true); return; }
      try { await putImage(kind, c, file); drawCompanies(); toast(`${IMG[kind]} של ${c.name || c.code} נשמר${kind === 'stamp' ? 'ה' : ''}`); } catch (err) { toast(err.message, true); if (el) el.value = ''; }
    };
    $('#co').addEventListener('change', (e) => {
      const el = e.target.closest('input[data-img]');
      if (el?.files?.[0]) uploadImage(el.dataset.img, el.files[0], el);
    });
    // גרירת קובץ אל האריח
    $('#co').addEventListener('dragover', (e) => {
      const z = e.target.closest('[data-drop]');
      if (!z || !e.dataTransfer?.types?.includes('Files')) return;
      e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; z.classList.add('over');
    });
    $('#co').addEventListener('dragleave', (e) => { const z = e.target.closest('[data-drop]'); if (z && !z.contains(e.relatedTarget)) z.classList.remove('over'); });
    $('#co').addEventListener('drop', (e) => {
      const z = e.target.closest('[data-drop]');
      if (!z) return;
      e.preventDefault(); z.classList.remove('over');
      const f = e.dataTransfer?.files?.[0];
      if (f) uploadImage(z.dataset.drop, f);
    });
    $('#co').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-img-del]');
      if (!b) return;
      const [kind, i] = b.dataset.imgDel.split(':');
      const c = companies[+i];
      try { await api('DELETE', `/api/priority/settings/${kind}/${encodeURIComponent(c.code)}`); c[kind] = ''; drawCompanies(); toast(`${IMG[kind]} הוסר${kind === 'stamp' ? 'ה' : ''}`); } catch (err) { toast(err.message, true); }
    });
    // כמה חותמות בבת אחת — לפי שם הקובץ: קוד החברה או הח.פ.
    $('#co-stamps').addEventListener('change', async (e) => {
      const done = []; const miss = [];
      for (const f of e.target.files) {
        const base = f.name.replace(/\.[^.]+$/, '').trim().toLowerCase();
        const c = companies.find((x) => saved.has(x.code) && (x.code.toLowerCase() === base || base.startsWith(`${x.code.toLowerCase()}-`) || (x.vat && base.includes(x.vat))));
        if (!c) { miss.push(f.name); continue; }
        try { await putImage('stamp', c, f); done.push(c.name || c.code); } catch (err) { miss.push(`${f.name} (${err.message})`); }
      }
      e.target.value = '';
      drawCompanies();
      toast(`${done.length} חותמות נשמרו${miss.length ? ` · לא הותאמו: ${miss.join(', ')}` : ''}`, Boolean(miss.length));
    });
    $('#co').addEventListener('input', (e) => { const el = e.target.closest('[data-k]'); if (el) companies[+el.dataset.i][el.dataset.k] = el.value; });
    $('#co').addEventListener('change', (e) => { const el = e.target.closest('select[data-k]'); if (el) companies[+el.dataset.i][el.dataset.k] = el.value; });
    $('#co').addEventListener('click', (e) => {
      const t = e.target.closest('.tg');
      if (t) { const c = companies[+t.dataset.i]; c[t.dataset.f] = !c[t.dataset.f]; t.setAttribute('aria-checked', String(c[t.dataset.f])); return; }
      const d = e.target.closest('[data-del]');
      if (d) { companies.splice(+d.dataset.del, 1); drawCompanies(); }
    });
    // ✍️ מורשי חתימה לכל חברה — נשמרים עם החברות (‎signers / signMode / signNotify‎)
    const signUsers = s.signUsers ?? [];
    const suOpts = (sel, empty) => `<option value="">${empty}</option>${signUsers.map((u) => `<option value="${u.id}" ${Number(sel) === u.id ? 'selected' : ''}>${esc(u.name)}${u.wa ? '' : ' (מייל בלבד)'}${u.mail ? '' : ' (וואטסאפ בלבד)'}</option>`).join('')}`;
    function drawSigners() {
      $('#sg-list').innerHTML = companies.filter((c) => c.code && !c.test).map((c) => {
        const i = companies.indexOf(c);
        const list = c.signers ?? [];
        return `<fieldset class="sg-co"><legend>${esc(c.name || c.code)}</legend>
          ${list.length ? `<ol class="sg-rows">${list.map((x, j) => `<li${x.ext ? ' class="sg-ext"' : ''}>${x.ext
            ? `<span class="sg-tag">מורשה חתימה נוסף</span><input type="text" data-sg="${i}:${j}:name" value="${esc(x.name ?? '')}" placeholder="שם מלא" maxlength="60" aria-label="שם מורשה החתימה הנוסף — ${esc(c.name)}">
            <input type="tel" class="ltr" data-sg="${i}:${j}:phone" value="${esc(x.phone ?? '')}" placeholder="טלפון (וואטסאפ)" maxlength="20" aria-label="טלפון">
            <input type="email" class="ltr" data-sg="${i}:${j}:email" value="${esc(x.email ?? '')}" placeholder="מייל" maxlength="120" aria-label="מייל">`
            : `<select data-sg="${i}:${j}:userId" aria-label="מורשה חתימה ${j + 1} — ${esc(c.name)}">${suOpts(x.userId, 'לבחור…')}</select>`}
            <input type="text" data-sg="${i}:${j}:title" value="${esc(x.title ?? '')}" placeholder="תפקיד (מנכ״ל, יו״ר…)" maxlength="30" aria-label="תפקיד">
            <button type="button" class="btn small icon-only" data-sg-del="${i}:${j}" aria-label="הסרה" title="הסרה">${ui('x')}</button></li>`).join('')}</ol>` : '<p class="muted small">אין מורשי חתימה — אי אפשר לשלוח לחתימה בחברה הזו.</p>'}
          <div class="row-actions"><button type="button" class="btn small" data-sg-add="${i}">${ui('plus')}<span>מורשה חתימה</span></button><button type="button" class="btn small" data-sg-add-ext="${i}" title="מי שאינו משתמש במשימון — מקבל את הקישור לחתימה בוואטסאפ או במייל">${ui('plus')}<span>מורשה חתימה נוסף (מחוץ למשימון)</span></button></div>
          <div class="grid-form"><label>מי צריך לחתום<select data-sgf="${i}:signMode"><option value="all" ${c.signMode !== 'any' ? 'selected' : ''}>כולם — במקביל</option><option value="any" ${c.signMode === 'any' ? 'selected' : ''}>אחד מהם — הראשון שחותם</option></select></label>
            <label>מקבל/ת את ההוראה החתומה (מייל עם PDF)<select data-sgf="${i}:signNotify">${suOpts(c.signNotify, 'מי ששלח לחתימה')}</select></label></div>
        </fieldset>`;
      }).join('') || '<p class="muted">אין חברות.</p>';
    }
    drawSigners();
    $('#sg-list').addEventListener('change', (e) => {
      const el = e.target.closest('[data-sg],[data-sgf]');
      if (!el) return;
      if (el.dataset.sgf) { const [i, k] = el.dataset.sgf.split(':'); companies[+i][k] = k === 'signNotify' ? (Number(el.value) || null) : el.value; return; }
      const [i, j, k] = el.dataset.sg.split(':');
      companies[+i].signers[+j][k] = k === 'userId' ? Number(el.value) || null : el.value;
    });
    $('#sg-list').addEventListener('input', (e) => {
      const el = e.target.closest('input[data-sg]');
      if (!el) return;
      const [i, j, k] = el.dataset.sg.split(':');
      companies[+i].signers[+j][k] = el.value;
    });
    $('#sg-list').addEventListener('click', (e) => {
      const a = e.target.closest('[data-sg-add]');
      if (a) { const c = companies[+a.dataset.sgAdd]; c.signers = [...(c.signers ?? []), { userId: null, title: '' }]; drawSigners(); return; }
      const ax = e.target.closest('[data-sg-add-ext]');
      if (ax) { const c = companies[+ax.dataset.sgAddExt]; c.signers = [...(c.signers ?? []), { ext: true, name: '', phone: '', email: '', title: '' }]; drawSigners(); $(`[data-sg="${ax.dataset.sgAddExt}:${c.signers.length - 1}:name"]`)?.focus(); return; }
      const d = e.target.closest('[data-sg-del]');
      if (d) { const [i, j] = d.dataset.sgDel.split(':'); companies[+i].signers.splice(+j, 1); drawSigners(); }
    });
    $('#co-add').addEventListener('click', () => { companies.push({ code: '', name: '', vat: '', sandbox: '', test: false, write: false, poNotify: true, pdNotify: true }); drawCompanies(); });

    $('#c-test').addEventListener('click', async () => {
      const st = $('#c-status'); st.innerHTML = '<span class="muted">בודק…</span>';
      try {
        const r = await api('POST', '/api/priority/settings/test', {});
        st.innerHTML = r.ok ? `<span class="pill p-ok">${ui('check')} מחובר</span> <span class="muted">נבדק מול ${esc(r.company)}</span>` : `<span class="pill p-bad">לא מחובר</span> ${esc(r.error)}`;
      } catch (e) { st.innerHTML = `<span class="pill p-bad">שגיאה</span> ${esc(e.message)}`; }
    });

    let confirmed = false;
    $('#save').addEventListener('click', async () => {
      const opened = companies.filter((c) => c.write && !c.test && !initialWrite.has(c.code)).map((c) => c.code);
      if (opened.length && !confirmed) {
        $('#confirm').innerHTML = `<span class="dirty">פותחים כתיבה לחברה אמיתית: ${esc(opened.join(', '))}. ללחוץ שוב על "שמירה" כדי לאשר.</span>`;
        confirmed = true; return;
      }
      const body = { connection: { host: $('#c-host').value, ini: $('#c-ini').value, user: $('#c-user').value }, companies, defaults: { buyerUserId: Number($('#b-user').value) || null, paidCc, paidMail: $('#paid-mail').value,
        invoiceNag: { enabled: $('#n-on').checked, mailbox: $('#n-box').value, senderUserId: Number($('#n-user').value) || null, day: Number($('#n-day').value), everyDays: Number($('#n-every').value), maxTimes: Number($('#n-max').value) },
        readQuota: $('#q-read').value, writeQuota: $('#q-write').value, alertPct: Number($('#q-pct').value),
        payCode: $('#d-pay').value, warehouse: $('#d-wh').value, chapter: $('#d-chap').value, topic: $('#d-topic').value, pdType: $('#d-pd').value,
        poFinalStatuses: $('#d-final').value, noVatCode: $('#d-vat').value, draftTtlHours: Number($('#d-ttl').value) } };
      if ($('#c-pass').value) body.connection.password = $('#c-pass').value;
      try {
        await api('PUT', '/api/priority/settings', body);
        toast('נשמר'); render();
      } catch (e) { confirmed = false; $('#confirm').textContent = ''; toast(e.message, true); }
    });
  }

  // ---------------------------------------------------------------- 📎 תיבת החשבוניות (בתוך ההגדרות)
  async function invoiceBoxPanel(root) {
    // החזרה מ-Google: ‎?invoiceBox=<כתובת>‎ / ‎?invoiceBoxError=<הודעה>‎ — הודעה אחת, והכתובת מתנקה
    const qs = new URLSearchParams(location.search);
    if (qs.get('invoiceBox')) toast(`תיבת החשבוניות ${qs.get('invoiceBox')} חוברה`);
    if (qs.get('invoiceBoxError')) toast(qs.get('invoiceBoxError'), true);
    if (qs.has('invoiceBox') || qs.has('invoiceBoxError')) history.replaceState(null, '', location.pathname + location.hash);
    const when = (iso) => (iso ? new Date(iso).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'עוד לא');
    let v;
    try { v = await api('GET', '/api/priority/invoice-box'); } catch (e) { root.innerHTML = `<p class="note warn">${esc(e.message)}</p>`; return; }
    function draw() {
      const rows = v.boxes.map((b) => {
        const p = b.progress ?? {};
        const st = b.state !== 'ok' || !b.canRead ? `<span class="pill p-bad">צריך לחבר מחדש</span>${b.error ? ` <span class="muted">${esc(b.error)}</span>` : ''}`
          : b.scanning ? '<span class="pill">סורק…</span>' : p.failed ? `<span class="pill p-bad">הסריקה נכשלה</span> <span class="muted">${esc(p.failed)}</span>` : `<span class="pill p-ok">${ui('check')} פעילה</span>`;
        return `<tr><td class="ltr">${esc(b.email)}</td><td>${st}</td><td>${esc(when(b.lastScanAt))}</td><td class="num">${b.invoices}</td><td>${esc(b.by)}</td>
          <td><button type="button" class="btn small" data-ib-del="${b.id}" aria-label="ניתוק ${esc(b.email)}">${ui('x')}<span>ניתוק</span></button></td></tr>`;
      }).join('');
      root.innerHTML = `
        ${v.boxes.length ? `<div class="scroll"><table class="t"><tr><th>תיבה</th><th>מצב</th><th>נסרקה לאחרונה</th><th>חשבוניות (30 יום)</th><th>חובר על ידי</th><th></th></tr>${rows}</table></div>` : '<p class="muted">לא חוברה תיבת חשבוניות.</p>'}
        <div class="row-actions">
          ${v.enabled ? `<a class="btn" href="/api/priority/invoice-box/connect">${ui('plus')}<span>חיבור תיבת חשבוניות מ-Google</span></a>` : '<span class="note warn">חיבור Google אינו מוגדר בשרת.</span>'}
          ${v.boxes.length ? `<button type="button" class="btn" id="ib-scan">${ui('refresh')}<span>סריקה עכשיו</span></button>` : ''}
        </div>
        ${v.others.length ? `<div class="grid-form">
          <label for="ib-mark">התיבה כבר מחוברת אצל עובד כתיבה נוספת? להפוך אותה לתיבת חשבוניות<select id="ib-mark"><option value="">— בחירה —</option>${v.others.map((o) => `<option value="${o.id}">${esc(o.email)} · ${esc(o.by)}</option>`).join('')}</select></label>
        </div><div class="row-actions"><button type="button" class="btn small" id="ib-mark-go">${ui('check')}<span>להפוך לתיבת חשבוניות</span></button></div>` : ''}
        <p class="hint">החיבור מבקש רק הרשאת קריאת דואר. סורקים כל 10 דקות מיילים עם קובץ מצורף (בחיבור הראשון — חודש אחורה), ונשמרות רק חשבוניות ותעודות משלוח.</p>`;
    }
    draw();
    root.addEventListener('click', async (e) => {
      const del = e.target.closest('[data-ib-del]');
      try {
        if (del) {
          if (!confirm('לנתק את תיבת החשבוניות? החשבוניות שכבר נקלטו נשארות.')) return;
          v = { ...v, ...(await api('DELETE', `/api/priority/invoice-box/${del.dataset.ibDel}`)) }; draw(); toast('נותקה');
        } else if (e.target.closest('#ib-scan')) {
          await api('POST', '/api/priority/invoice-box/scan', {}); toast('הסריקה התחילה — המצב יתעדכן בטעינה הבאה');
        } else if (e.target.closest('#ib-mark-go')) {
          const box = Number($('#ib-mark').value);
          if (!box) return;
          v = { ...v, ...(await api('POST', '/api/priority/invoice-box/mark', { box })) }; draw(); toast('מעכשיו — תיבת חשבוניות בלבד');
        }
      } catch (err) { toast(err.message, true); }
    });
  }

  // ---------------------------------------------------------------- הרשאות
  // ---------------------------------------------------------------- ✍️ סוגי אישורים (מנהלי מערכת)
  async function approvals() {
    let v = await api('GET', '/api/priority/waiting/admin');
    const when = (iso) => (iso ? new Date(iso).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'עוד לא');
    pane().innerHTML = '<div class="greet"><h1>סוגי אישורים</h1><p>אילו מסמכים מפריוריטי מופיעים ב"אישורים בפריוריטי", ומי החותמים.</p></div><div class="stack" id="aa"></div>';
    const root = $('#aa');
    function draw() {
      const ok = v.types.filter((t) => t.status === 'ok');
      const closed = v.types.filter((t) => t.status !== 'ok');
      root.innerHTML = `
        <section class="panel">
          <div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${icon('doc')}</span>מסכים עם רשימת מאשרים</h2>
            <p>כל מסך בפריוריטי שיש בו רשימת מאשרים — נמצא לבד, פעם ביום. סוג חדש מופיע לחותמים מיד ב"ממתין לאישורך"; כאן נותנים לו שם בעברית או מכבים. החותם הבא נמצא לפי אותו כלל בכל המסכים, והקישור נבנה לבד.
            נבדק לאחרונה: ${esc(when(v.discoveredAt))} · סבב אחרון: ${esc(when(v.sweptAt))}${v.errors.length ? ` · <span class="pill p-warn">${v.errors.length} קריאות נכשלו</span>` : ''}</p>
            <button type="button" class="btn small" id="wt-recheck">${ui('refresh')}<span>בדוק עכשיו</span></button></div>
          ${v.types.length ? `<div class="scroll" tabindex="0" role="region" aria-label="סוגי אישורים"><table class="t">
            <thead><tr><th>שם במשימון</th><th>המסך בפריוריטי</th><th>ממתינים עכשיו</th><th>מוצג</th></tr></thead>
            <tbody>${ok.map((t) => `<tr>
              <td><input type="text" class="aa-name" data-name="${esc(t.screen)}" value="${esc(t.name)}" placeholder="${esc(t.suggested || 'מסמך לאישור')}" aria-label="שם בעברית ל-${esc(t.screen)}">${t.isNew ? ' <span class="pill p-brand">חדש</span>' : ''}</td>
              <td class="ltr">${esc(t.screen)}</td><td class="num">${t.count}</td>
              <td><button type="button" class="tg" role="switch" aria-checked="${t.on}" data-on="${esc(t.screen)}" aria-label="להציג את ${esc(t.name || t.screen)}"></button></td></tr>`).join('')}
            ${closed.map((t) => `<tr><td class="muted">—</td><td class="ltr">${esc(t.screen)}</td><td colspan="2"><span class="pill p-warn">${ui('alert')}${t.status === 'blocked' ? 'סגור למשימון' : 'תקלה'}</span>
              <span class="hint">${t.status === 'blocked' ? 'לבקש ממנהל פריוריטי לפתוח את המסך ל-API' : esc(t.error)}</span></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">עוד לא נבדק. הבדיקה הראשונה רצה כמה דקות אחרי שהשרת עולה.</p>'}
        </section>
        <section class="panel">
          <div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${ui('users')}</span>חותמים שלא מקושרים למשימון</h2>
            <p>יש להם מסמכים שממתינים לחתימה, אבל לא נמצא משתמש משימון עם אותו מייל או אותו שם — ולכן הם לא רואים את "ממתין לאישורך". בוחרים משתמש ושומרים.</p></div>
          ${v.unmapped.length ? `<div class="scroll"><table class="t"><thead><tr><th>משתמש בפריוריטי</th><th>השם בפריוריטי</th><th>ממתינים לו</th><th>משתמש במשימון</th><th></th></tr></thead>
            <tbody>${v.unmapped.map((u, i) => `<tr><td class="ltr">${esc(u.login)}</td><td>${esc(u.name || '—')}</td><td class="num">${u.count}</td>
              <td><select id="map-${i}" aria-label="משתמש משימון עבור ${esc(u.login)}"><option value="">— בחירה —</option>${v.users.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></td>
              <td><button class="btn small pri" data-map="${i}">${ui('check')}<span>שמירה</span></button></td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">כל החותמים מקושרים.</p>'}
          ${v.noSigner.length ? `<p class="hint" data-keep>${v.noSigner.length} מסמכים ממתינים בלי חותם ידוע (אין רשימת מאשרים): ${v.noSigner.slice(0, 8).map((d) => esc(`${d.docno} (${d.company})`)).join(' · ')}</p>` : ''}
        </section>`;
    }
    draw();
    root.addEventListener('change', async (e) => {
      const n = e.target.closest('[data-name]');
      if (!n) return;
      try { await api('PUT', `/api/priority/waiting/types/${encodeURIComponent(n.dataset.name)}`, { name: n.value }); toast('השם נשמר'); }
      catch (err) { toast(err.message, true); }
    });
    root.addEventListener('click', async (e) => {
      // 🔄 "בדוק עכשיו" (03.12.26): מסך שנפתח בפריוריטי (למשל PDEAL) — נכנס מיד, בלי לחכות לבדיקה הבאה
      const rc = e.target.closest('#wt-recheck');
      if (rc) {
        rc.disabled = true; rc.classList.add('spin');
        try { v = await api('POST', '/api/priority/waiting/recheck'); draw(); toast('נבדק מפריוריטי'); }
        catch (err) { toast(err.message, true); rc.disabled = false; rc.classList.remove('spin'); }
        return;
      }
      const sw = e.target.closest('[data-on]');
      if (sw) {
        const on = sw.getAttribute('aria-checked') !== 'true';
        try {
          await api('PUT', `/api/priority/waiting/types/${encodeURIComponent(sw.dataset.on)}`, { on });
          sw.setAttribute('aria-checked', String(on));
          toast(on ? 'מוצג לחותמים — מהסבב הבא' : 'כבוי — לא מוצג');
        } catch (err) { toast(err.message, true); }
        return;
      }
      const m = e.target.closest('[data-map]');
      if (m) {
        const u = v.unmapped[Number(m.dataset.map)];
        const userId = Number($(`#map-${m.dataset.map}`).value);
        if (!userId) { toast('בחרו משתמש משימון', true); return; }
        try { await api('POST', '/api/priority/waiting/map', { login: u.login, userId }); toast('נשמר — הוא רואה את הממתינים לו מעכשיו'); v = await api('GET', '/api/priority/waiting/admin'); draw(); }
        catch (err) { toast(err.message, true); }
      }
    });
  }

  // ---------------------------------------------------------------- 🏗️ פרויקטים ומנהלים (מנהלי מערכת, 03.12.26)
  // פרויקט בפריוריטי ← מחלקה בעץ המחלקות. מנהל המחלקה, וכל מנהל מעליו, רואה את מסמכי הפרויקט ב"שלחתי לאישור" ובתשלומים
  async function projects() {
    let v = await api('GET', '/api/priority/projects');
    let f = 'all', q = '', showEmpty = false;
    pane().innerHTML = `<div class="greet"><h1>פרויקטים ומנהלים</h1><p>לכל פרויקט בפריוריטי — המחלקה שלו במשימון. מנהל המחלקה, וכל מנהל מעליו בעץ, רואה את מסמכי הפרויקט
      ב"שלחתי לאישור" ובמסך התשלומים — גם כשמישהו אחר הכין אותם. "ממתין לאישורי" לא משתנה. את המחלקות ואת המנהלים מגדירים במסך המחלקות של משימון.</p></div>
      <section class="panel" id="pj-box"><div id="pj-f"></div><div id="pj"></div></section>`;
    const box = $('#pj-box');
    const deptName = (id) => v.departments.find((d) => d.id === id)?.path ?? '';
    const opts = (sel) => `<option value="">— לא משויך —</option>${v.departments.map((d) => `<option value="${d.id}"${d.id === sel ? ' selected' : ''}>${esc(d.path)}${d.manager ? ` (${esc(d.manager)})` : ''}</option>`).join('')}`;
    const norm = (s) => String(s ?? '').toLowerCase();
    function shown() {
      return v.projects.filter((p) => (f === 'all' || (f === 'none' ? !p.departmentId : p.company === f))
        && (!q || norm(`${p.name} ${p.code} ${deptName(p.departmentId)}`).includes(norm(q))));
    }
    function drawFilters() {
      const none = v.projects.filter((p) => !p.departmentId).length;
      const count = (code) => v.projects.filter((p) => p.company === code).length;
      // סינון — לשוניות עם מונה (Tabs with Count Badge של coss) וחברות כצ'יפים עם מונה (Role Filter Chips של Cnippet), מ-21st.dev
      const tab = (k, label, n, cls = '') => `<button class="pf-tab${cls}" data-pf="${esc(k)}" aria-pressed="${f === k}">${label}<span class="pf-n num">${n}</span></button>`;
      const comps = v.companies.length > 1 ? v.companies.map((c) => ({ ...c, n: count(c.code) })).sort((a, b) => b.n - a.n || String(a.name).localeCompare(String(b.name), 'he')) : [];
      const full = comps.filter((c) => c.n || c.code === f), empty = comps.filter((c) => !c.n && c.code !== f);
      const cchip = (c) => `<button class="pf-chip${c.n ? '' : ' zero'}" data-pf="${esc(c.code)}" aria-pressed="${f === c.code}"><span class="pf-chip-t">${esc(c.name)}</span><span class="pf-n num">${c.n}</span></button>`;
      $('#pj-f').innerHTML = `<div class="pf-bar">
          <div class="pf-tabs" role="group" aria-label="סינון">${tab('all', 'הכל', v.projects.length)}${tab('none', `${ui('alert')}לא משויכים`, none, none ? ' warn' : '')}</div>
          <label class="pf-search">${ui('search')}<input type="search" id="pj-q" value="${esc(q)}" placeholder="חיפוש: 207, מבואות, חיפה…" aria-label="חיפוש פרויקט"></label>
          <span class="pf-res muted" id="pj-n" aria-live="polite"></span>
        </div>
        ${comps.length ? `<div class="pf-chips" role="group" aria-label="סינון לפי חברה"><span class="pf-lbl">${ui('building')}חברה</span>${full.map(cchip).join('')}
          ${empty.length ? (showEmpty ? empty.map(cchip).join('') + '<button class="pf-more" data-pmore="0">הסתרה</button>' : `<button class="pf-more" data-pmore="1">+ ${empty.length} בלי פרויקטים</button>`) : ''}</div>` : ''}
        ${v.errors.length ? `<p class="note warn">${ui('alert')} רשימת הפרויקטים לא נקראה מפריוריטי: ${esc(v.errors.map((e) => e.company).join(', '))}</p>` : ''}`;
    }
    function draw() {
      const list = shown();
      const n = $('#pj-n'); if (n) n.textContent = `${list.length} מתוך ${v.projects.length}`;
      $('#pj').innerHTML = list.length ? `<div class="scroll" tabindex="0" role="region" aria-label="פרויקטים"><table class="t">
        <thead><tr><th>פרויקט בפריוריטי</th><th>חברה</th><th>מחלקה במשימון</th><th>רואים את המסמכים</th><th>ממתינים עכשיו</th><th>תתי פרקים ומשאבים לדרישת רכש</th></tr></thead>
        <tbody>${list.map((p) => {
          const i = v.projects.indexOf(p);
          const who = p.managers.length ? `${esc(p.managers[0])}${p.managers.length > 1 ? `<span class="sub">ומעליו: ${esc(p.managers.slice(1).join(', '))}</span>` : ''}`
            : p.departmentId ? '<span class="muted">למחלקה אין מנהל</span>' : '<span class="muted">רק מי שהכין / חותם</span>';
          const sug = !p.departmentId && p.suggested ? ` <span class="pill p-brand">הצעה: ${esc(deptName(p.suggested).split(' › ').pop())}</span>
            <button class="btn small pri" data-sug="${i}">${ui('check')}<span>אישור</span></button>` : '';
          return `<tr><td><b>${esc(p.name || p.code)}</b><span class="sub ltr">${esc(p.code)}</span>${p.gone ? ' <span class="pill p-warn">לא נמצא בפריוריטי</span>' : ''}</td>
            <td>${esc(p.companyName)}</td>
            <td><select data-pj="${i}" aria-label="מחלקה לפרויקט ${esc(p.name || p.code)}">${opts(p.departmentId)}</select>${sug}</td>
            <td>${who}</td><td class="num">${p.waiting || ''}</td><td data-pl-row="${i}">${listsCell(p, i)}</td></tr>`;
        }).join('')}</tbody></table></div>
        <p class="hint">פרויקט ששויך למחלקה — מנהל המחלקה רואה אותו, וגם כל מנהל של מחלקה מעליה.</p>
        <p class="hint"><b>תתי פרקים ומשאבים:</b> אקסל לפרויקט (לשוניות "תתי פרקים" ו"משאבים") הוא מקור האמת היחיד לדרישת רכש בבוט —
          הבוט יציע רק את מה שברשימה. לשונית ריקה, או בלי אקסל — הכל מפריוריטי. מורידים תבנית, מוחקים מה שלא רלוונטי וגוררים את הקובץ לשורת הפרויקט.</p>
        <input type="file" id="pl-file" accept=".xlsx" hidden>`
        : `<p class="muted">${v.projects.length ? 'אין פרויקטים שמתאימים לסינון.' : 'לא נמצאו פרויקטים בפריוריטי.'}</p>`;
    }
    // 📑 רשימות הפרויקט מאקסל (10.12.26)
    function listsCell(p, i) {
      const l = p.lists;
      const base = `/api/priority/projects/lists/${encodeURIComponent(p.company)}/${encodeURIComponent(p.code)}`;
      const state = l ? `<b>${l.chapters ? `${l.chapters} תתי פרקים` : 'תתי פרקים: הכל'} · ${l.resources ? `${l.resources} משאבים` : 'משאבים: הכל'}</b>
        <span class="sub" title="${esc(l.file)}">${esc(l.by || '')}${l.at ? ` · ${new Date(l.at).toLocaleDateString('he-IL')}` : ''}</span>` : '<span class="muted">הכל מפריוריטי</span>';
      return `${state}<div class="row-actions">
        <a class="btn small" href="${base}" download>${ui('download')}<span>${l ? 'הורדה' : 'תבנית'}</span></a>
        <button class="btn small" data-pl-up="${i}">${ui('upload')}<span>העלאה</span></button>
        ${l ? `<button class="btn small ghost" data-pl-del="${i}" aria-label="הסרת הרשימות של ${esc(p.name || p.code)}">${ui('x')}</button>` : ''}</div>`;
    }
    let upFor = -1;
    async function uploadLists(i, file) {
      const p = v.projects[i];
      if (!file) return;
      if (!/\.xlsx$/i.test(file.name)) { toast('צריך קובץ xlsx', true); return; }
      try {
        const data = await readAsDataUrl(file);
        const r = await api('PUT', `/api/priority/projects/lists/${encodeURIComponent(p.company)}/${encodeURIComponent(p.code)}`, { data, file: file.name });
        p.lists = { chapters: r.chapters, resources: r.resources, file: r.file, at: r.at, by: r.by };
        toast(`נשמר — ${r.chapters || 'כל'} תתי פרקים, ${r.resources || 'כל ה'} משאבים${r.warnings.length ? ` · ${r.warnings.length} אזהרות` : ''}`, Boolean(r.warnings.length));
        if (r.warnings.length) alert(`נשמר, עם אזהרות:\n\n${r.warnings.slice(0, 30).join('\n')}${r.warnings.length > 30 ? `\n… ועוד ${r.warnings.length - 30}` : ''}`);
      } catch (err) { toast(err.message, true); }
      draw();
    }
    drawFilters(); draw();
    box.addEventListener('dragover', (e) => { const td = e.target.closest('[data-pl-row]'); if (!td || !e.dataTransfer?.types?.includes('Files')) return; e.preventDefault(); td.classList.add('drop-over'); });
    box.addEventListener('dragleave', (e) => { const td = e.target.closest('[data-pl-row]'); if (td && !td.contains(e.relatedTarget)) td.classList.remove('drop-over'); });
    box.addEventListener('drop', (e) => {
      const td = e.target.closest('[data-pl-row]');
      if (!td) return;
      e.preventDefault(); td.classList.remove('drop-over');
      uploadLists(Number(td.dataset.plRow), e.dataTransfer.files[0]);
    });
    box.addEventListener('change', (e) => {
      if (e.target.id !== 'pl-file') return;
      const f = e.target.files[0]; e.target.value = '';
      if (upFor >= 0) uploadLists(upFor, f);
    });
    async function save(i, departmentId) {
      const p = v.projects[i];
      try {
        const r = await api('PUT', '/api/priority/projects', { company: p.company, code: p.code, name: p.name, departmentId });
        Object.assign(p, { departmentId: r.departmentId, managers: r.managers, suggested: r.departmentId ? null : p.suggested });
        toast(r.departmentId ? `נשמר — ${r.managers.join(', ') || 'למחלקה אין מנהל'}` : 'השיוך הוסר');
      } catch (err) { toast(err.message, true); }
      drawFilters(); draw();
    }
    box.addEventListener('change', (e) => {
      const sel = e.target.closest('[data-pj]');
      if (sel) save(Number(sel.dataset.pj), sel.value ? Number(sel.value) : null);
    });
    box.addEventListener('click', (e) => {
      const c = e.target.closest('[data-pf]');
      if (c) { f = c.dataset.pf; drawFilters(); draw(); return; }
      const m = e.target.closest('[data-pmore]');
      if (m) { showEmpty = m.dataset.pmore === '1'; drawFilters(); draw(); return; }
      const s2 = e.target.closest('[data-sug]');
      if (s2) { save(Number(s2.dataset.sug), v.projects[Number(s2.dataset.sug)].suggested); return; }
      const up = e.target.closest('[data-pl-up]');
      if (up) { upFor = Number(up.dataset.plUp); $('#pl-file').click(); return; }
      const del = e.target.closest('[data-pl-del]');
      if (del) {
        const p = v.projects[Number(del.dataset.plDel)];
        if (!confirm(`להסיר את רשימות האקסל של ${p.name || p.code}? הבוט יחזור להציע הכל מפריוריטי.`)) return;
        api('DELETE', `/api/priority/projects/lists/${encodeURIComponent(p.company)}/${encodeURIComponent(p.code)}`)
          .then(() => { p.lists = null; toast('הרשימות הוסרו — הכל מפריוריטי'); draw(); }).catch((err) => toast(err.message, true));
      }
    });
    box.addEventListener('input', (e) => {
      if (e.target.id !== 'pj-q') return;
      q = e.target.value; draw();
    });
  }

  async function access() {
    const m = await api('GET', '/api/priority/access');
    const users = m.users.map((u) => ({ ...u, docs: [...u.docs], companies: u.companies ? [...u.companies] : null }));
    const coName = (c) => m.companies.find((x) => x.code === c)?.name ?? c;
    const dirty = new Set();
    let picking = -1;

    pane().innerHTML = `
      <div class="greet"><h1>הרשאות</h1><p>מי רואה ומה עושה במשימון פריוריטי ובבוט — לפי סוג מסמך וחברה.</p></div>
      <section class="panel">
        <div class="panel-h"><h2 class="sec-h"><span class="sec-ic">${ui('shield')}</span>מי יכול מה בפריוריטי</h2>
          <p>לכל משתמש: סוגי המסמכים (כן או לא — מי שמורשה למסמך מורשה לכל מה שבו, בבוט ובמסך), והחברות שהוא שייך אליהן. מנהלי מערכת מורשים תמיד לכל דבר. תשלומים: הנהלה, כספים והנהלת חשבונות — הכל, בכל החברות; מנהל מחלקה — מה שהעובדים שלו יזמו; כל עובד — מה שיזם (בלי לסמן כאן).</p></div>
        <div class="scroll sticky-wrap" tabindex="0" role="region" aria-label="מטריצת ההרשאות"><table class="mtx" id="mtx"></table></div>
        <div class="row-actions"><button class="btn pri" id="save" disabled>${ui('save')}<span>שמירה</span></button><span class="dirty" id="dirty"></span></div>
      </section>`;

    function draw() {
      // שמירת המיקום של המקלדת אחרי ציור מחדש (ui-ux-pro-max: focus management)
      const f = document.activeElement;
      const keep = f && $('#mtx')?.contains(f) ? ['data-u', 'data-d', 'data-co', 'data-pick'].filter((k) => f.hasAttribute(k)).map((k) => `[${k}="${CSS.escape(f.getAttribute(k))}"]`).join('') : '';
      $('#mtx').innerHTML = `<thead><tr><th>משתמש</th>${m.docs.map((d) => `<th>${esc(d.label)}${d.ready ? '' : '<br><span class="pill p-mute">בקרוב</span>'}</th>`).join('')}<th>חברות</th></tr></thead><tbody>` +
        users.map((u, i) => `<tr><td><b>${esc(u.name)}</b><span>${esc([u.department, ROLE[u.role] ?? u.role].filter(Boolean).join(' · '))}</span></td>
          ${m.docs.map((d) => {
            // 💰 מחלקת כספים — "תשלומים" תמיד, בכל החברות
            const fixed = u.admin || d.key === 'payments';   // 💰 תשלומים — לפי התפקיד והמחלקה, לא מהמטריצה (01.12.26)
            return `<td><button type="button" class="ck" role="checkbox" aria-checked="${u.docs.includes(d.key)}" aria-label="${esc(u.name)} — ${esc(d.label)}" data-u="${i}" data-d="${d.key}" ${fixed ? 'disabled' : ''} ${d.key === 'payments' ? `title="${u.finance ? 'הנהלה ומחלקת כספים — תמיד, בכל החברות' : 'רק הנהלה ומחלקת כספים. מנהל מחלקה רואה את המחלקה שלו, עובד — את מה שיזם'}"` : ''}>${ui('check')}</button></td>`;
          }).join('')}
          <td><button type="button" class="cobtn" data-pick="${i}" ${u.admin ? 'disabled' : ''} aria-expanded="${picking === i}" aria-label="החברות של ${esc(u.name)}: ${u.companies === null ? 'כל החברות' : u.companies.length ? esc(u.companies.map(coName).join(', ')) : 'אף חברה'}">${u.companies === null ? '<span class="pill p-ok">כל החברות</span>' : u.companies.length ? u.companies.map((c) => `<span class="pill p-brand">${esc(coName(c))}</span>`).join('') : '<span class="pill p-warn">אף חברה</span>'}</button></td></tr>
          ${picking === i ? `<tr class="copick"><td colspan="${m.docs.length + 2}"><div class="pk"><button data-co="*" data-u="${i}" aria-pressed="${u.companies === null}">כל החברות</button>${m.companies.map((c) => `<button data-co="${esc(c.code)}" data-u="${i}" aria-pressed="${Boolean(u.companies?.includes(c.code))}">${esc(c.name)}</button>`).join('')}</div><span class="hint">חברה חדשה בפריוריטי נוספת אוטומטית רק למי שמסומן "כל החברות".</span></td></tr>` : ''}`).join('') + '</tbody>';
      if (keep) $('#mtx').querySelector(keep)?.focus();
      $('#save').disabled = !dirty.size;
      $('#dirty').textContent = dirty.size ? `${dirty.size} שינויים שלא נשמרו` : '';
    }
    draw();
    $('#mtx').addEventListener('click', (e) => {
      const p = e.target.closest('[data-pick]');
      if (p) { picking = picking === +p.dataset.pick ? -1 : +p.dataset.pick; return draw(); }
      const c = e.target.closest('[data-co]');
      if (c) {
        const u = users[+c.dataset.u];
        if (c.dataset.co === '*') u.companies = u.companies === null ? [] : null;
        else {
          const s = new Set(u.companies ?? m.companies.map((x) => x.code));
          if (s.has(c.dataset.co)) s.delete(c.dataset.co); else s.add(c.dataset.co);
          u.companies = [...s];
        }
        dirty.add(u.id); return draw();
      }
      const b = e.target.closest('.ck');
      if (b && !b.disabled) {
        const u = users[+b.dataset.u];
        u.docs = u.docs.includes(b.dataset.d) ? u.docs.filter((x) => x !== b.dataset.d) : [...u.docs, b.dataset.d];
        dirty.add(u.id); draw();
      }
    });
    $('#save').addEventListener('click', async () => {
      const rows = users.filter((u) => dirty.has(u.id)).map((u) => ({ id: u.id, docs: u.docs, companies: u.companies }));
      try {
        const r = await api('PUT', '/api/priority/access', { rows });
        const told = (r.notified ?? []).map((n) => `${n.name}${n.via === 'app' ? ' (במשימון)' : ''}`);
        toast(`${r.changes.length ? `נשמר: ${r.changes.length} שינויים` : 'נשמר'}${told.length ? ` · הודעה נשלחה ל: ${told.join(', ')}` : ''}`);
        render();
      } catch (e) { toast(e.message, true); }
    });
  }

  render();
})();
