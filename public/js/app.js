'use strict';
/** שלד האפליקציה: מצב גלובלי, ניווט, סרגל עליון, תפריט צד והתראות. */

const App = (() => {
  const { el } = UI;

  const state = {
    actor: null,
    permissions: {},
    boards: [],
    projects: [],
    users: [],
    vendors: [],
    priorities: [],
    settings: {},
    savedFilters: [],
    notifications: [],
    unread: 0,
    // העדפות תצוגה של המשתמש, כפי שהגיעו מהשרת ב-bootstrap
    prefs: {},
    route: { name: 'home', params: {} },
    homeData: null,
    // המונה שעל כפתור Today — משימות של היום, באיחור, ומיילים שמחכים להחלטה
    todayCount: 0
  };

  /**
   * שמירת העדפת תצוגה. נכתבת מיד ל-‎state‎ כדי שהמסך יגיב בלי המתנה לרשת,
   * ונשלחת לשרת בהשהיה — בחירת חתך היא לחיצה אחת אחרי השנייה, ולא צריך
   * בקשה על כל אחת. ‎localStorage‎ נשאר במקביל כמטמון מקומי: הוא זמין
   * מיידית בטעינה, לפני שהשרת ענה.
   *
   * כשל ברשת אינו מוצג למשתמש — העדפת תצוגה שלא נשמרה אינה שווה הודעת
   * שגיאה, והמטמון המקומי ממילא זוכר אותה במכשיר הזה.
   */
  const prefTimers = {};
  function setPref(key, value) {
    state.prefs[key] = value;
    clearTimeout(prefTimers[key]);
    prefTimers[key] = setTimeout(() => {
      API.savePrefs({ [key]: value }).catch(() => {});
    }, 600);
  }

  const getPref = (key, fallback = null) => state.prefs?.[key] ?? fallback;

  // ------------------------------------------------------------- מצב לילה

  /**
   * מראה המערכת: בהיר, לילה, או לפי הגדרת מערכת ההפעלה. ההעדפה נשמרת בשרת
   * כמו כל העדפה — כדי שתלך אחרי המשתמש בין מכשירים — ובמקביל במכשיר:
   * הסקריפט הקטן בראש index.html קורא את העותק המקומי לפני הציור הראשון,
   * ולכן מי שבחר לילה אינו רואה הבזק לבן בכל טעינה.
   *
   * "לפי המערכת" מוחל כאן ל"בהיר" או "לילה" ממש, ולא נשאר ל-CSS: כך יש
   * בגיליון מצב אחד לכל מראה (‎data-theme‎), והמעבר של מערכת ההפעלה בערב
   * מתעדכן חי דרך המאזין למטה.
   */
  const THEME_KEY = 'mesimon.theme';
  const THEMES = [
    { key: 'light', label: 'בהיר', glyph: '☀' },
    { key: 'dark', label: 'לילה', glyph: '☾' },
    // בלי סימן: אין תו "חצי ירח" שמופיע זהה בכל הגופנים, ומילים מספיקות
    { key: 'system', label: 'לפי המערכת', glyph: '' }
  ];
  const DARK_QUERY = window.matchMedia('(prefers-color-scheme: dark)');

  function themePref() {
    let local = null;
    try { local = localStorage.getItem(THEME_KEY); } catch { /* אחסון חסום — נשארים עם השרת */ }
    const value = getPref('theme', null) ?? local;
    return THEMES.some((t) => t.key === value) ? value : 'light';
  }

  function applyTheme(pref = themePref(), { animate = false } = {}) {
    const html = document.documentElement;
    const dark = pref === 'dark' || (pref === 'system' && DARK_QUERY.matches);
    /*
     * מעבר רך רק כשהמשתמש מחליף. בטעינה המצב כבר נכון מהסקריפט שבראש הדף,
     * ומעבר שם היה מנפיש כל כרטיס מלבן לכהה.
     */
    if (animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      html.classList.add('theme-switching');
      setTimeout(() => html.classList.remove('theme-switching'), 320);
    }
    html.dataset.theme = dark ? 'dark' : 'light';
    try { localStorage.setItem(THEME_KEY, pref); } catch { /* המכשיר לא יזכור — השרת כן */ }
  }

  function setTheme(pref) {
    setPref('theme', pref);
    applyTheme(pref, { animate: true });
  }

  DARK_QUERY.addEventListener('change', () => { if (themePref() === 'system') applyTheme(); });

  const root = () => document.getElementById('app');

  // חתך רשימת הפרויקטים בתפריט — 'mine' או 'all'. נשמר במכשיר, לא בשרת.
  const PROJECT_SCOPE_KEY = 'mesimon.projectScope';

  /**
   * האם התפריט נעוץ פתוח. ברצועה מצומצמת צריך להעביר את העכבר בכל פעם כדי
   * לקרוא שם של פרויקט, ומי שעובד עם רשימת פרויקטים ארוכה רוצה אותה פרושה
   * כל הזמן. נעוץ — התוכן מפנה לו מקום ולא נדחף מתחתיו.
   */
  const SIDEBAR_PIN_KEY = 'mesimon.sidebarPinned';
  const sidebarPinned = () => localStorage.getItem(SIDEBAR_PIN_KEY) === '1';

  // מכמה פרויקטים תיבת החיפוש בתפריט מתחילה להופיע
  const PROJECT_SEARCH_MIN = 6;

  /**
   * רוחב התפריט הפרוש, בפיקסלים. נשמר במכשיר ונקבע כמשתנה CSS על השורש —
   * וכך הוא חל גם על הפרוש בריחוף, גם על הנעוץ וגם על השוליים של התוכן,
   * בלי לשכפל את המספר בשלושה מקומות.
   */
  const SIDEBAR_WIDTH_KEY = 'mesimon.sidebarWidth';
  const SIDEBAR_MIN = 210;
  const SIDEBAR_MAX = 520;
  const SIDEBAR_DEFAULT = 292;

  const savedSidebarWidth = () => {
    const raw = Number(localStorage.getItem(SIDEBAR_WIDTH_KEY));
    if (!raw || Number.isNaN(raw)) return null;
    return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, raw));
  };

  function applySidebarWidth(px) {
    const w = px ?? savedSidebarWidth();
    document.documentElement.style.setProperty('--sidebar-w', `${w ?? SIDEBAR_DEFAULT}px`);
  }

  /**
   * הרוחב שממנו המערכת עוברת לפריסת נייד. אותו מספר שב-mobile.css, ולכן הוא
   * נקרא משם דרך matchMedia ולא נכתב כאן שוב — שני מקומות היו נפרדים בשקט
   * ברגע שאחד מהם משתנה.
   */
  const PHONE_QUERY = window.matchMedia('(max-width: 820px)');
  const isPhone = () => PHONE_QUERY.matches;

  /**
   * מעבר בין פריסות בסיבוב המכשיר או בשינוי גודל החלון. בלי זה נשארו מצבים
   * שבורים: כפתור התפריט חושב פעם אחת לפי הרוחב, וסיבוב הטלפון השאיר את
   * הניווט בלתי נגיש או את המגירה פתוחה מעל פריסת מחשב.
   */
  let lastPhone = isPhone();
  const onViewportChange = () => {
    if (isPhone() === lastPhone) return;
    lastPhone = isPhone();
    closeDrawer();
    // התפריט הצף והמגירה התחתונה הם שתי צורות שונות של אותו דבר, ואין מה
    // להמיר ביניהן באמצע — נסגר, והמשתמש יפתח מחדש בפריסה החדשה
    closeProjectMenu?.();
    if (state.actor) render();
  };
  PHONE_QUERY.addEventListener('change', onViewportChange);

  const may = (action) => state.permissions[action] && state.permissions[action] !== false;
  const can = (action) => state.permissions[action] === true;
  const isVendor = () => state.actor?.type === 'vendor';

  const userName = (id) => state.users.find((u) => u.id === id)?.name ?? null;
  const vendorName = (id) => state.vendors.find((v) => v.id === id)?.name ?? null;
  const project = (id) => state.projects.find((p) => p.id === id) ?? null;

  /**
   * הפרויקטים שלי — אותו עולם בכל בורר ומסנן פרויקט במערכת: פרויקט שאני מנהל
   * או פתחתי, שנעצתי, שיש לי בו משימות, או של המחלקה שלי (‎canAddTask‎ מהשרת,
   * אותו כלל ש-‎assertMayUseProject‎ אוכף). לא כל פרויקט בארגון — גם למנהל
   * מערכת, שרשימה של כל הארגון רק מבלבלת אותו.
   *
   * ‎keep‎ — פרויקט שכבר נבחר נשאר ברשימה גם אם אינו "שלי", כדי שבורר לא
   * יוצג ריק ולא ישנה ערך בשקט.
   */
  const myProjects = ({ keep = null, openOnly = false } = {}) => state.projects.filter((p) =>
    (p.canAddTask || p.mine || (keep !== null && keep !== '' && String(p.id) === String(keep)))
    && (!openOnly || p.status !== 'done' || String(p.id) === String(keep)));
  const internalBoard = () => state.boards.find((b) => b.type === 'internal') ?? null;
  const vendorBoards = () => state.boards.filter((b) => b.type === 'vendor');

  // ------------------------------------------------------------- טעינה

  async function boot() {
    UI.mount(root(), UI.spinner());

    // קישור הזמנה — קביעת סיסמה לפני שיש בכלל סשן
    const inviteToken = InviteView.tokenFromUrl();
    if (inviteToken) return InviteView.render(root(), inviteToken, boot);

    // קישור הרשמה עצמית — נשלח לאישור מנהל, ולכן אינו מסתיים בכניסה למערכת
    const signupToken = SignupView.tokenFromUrl();
    if (signupToken) return SignupView.render(root(), signupToken);

    /**
     * כל כניסה למערכת פותחת סשן התראות חדש. האיפוס דווקא כאן, ולא רק
     * בהתנתקות, כי מי שנכנס עכשיו אינו בהכרח מי שיצא: סשן שפג באמצע העבודה
     * עוצר את הסקר אך מותיר בזיכרון את מזהי ההתראות של הקודם ואת הדגל
     * "כבר הוקפץ" — וכך המשתמש הבא באותה לשונית היה מוצף בכל ההתראות
     * שלא נקראו שלו בבת אחת, בדיוק מה שההשהיה הראשונה באה למנוע.
     */
    resetNotifSession();
    applySidebarWidth();

    try {
      const data = await API.bootstrap();
      Object.assign(state, data);
      // ההעדפה מהשרת גוברת על העותק במכשיר — משתמש אחר, או בחירה ממכשיר אחר
      applyTheme();
      /*
       * זרקור "מה חדש": המערכת נטענת בתוך הבאנר לתצוגה בלבד. בלי התראות,
       * בלי סקרים, בלי Service Worker ובלי באנר בתוך באנר — מכאן ‎Spotlight‎
       * מנווט ומודד לפי מה שהבאנר מבקש.
       */
      if (Spotlight.embedded) return Spotlight.embedBoot();
      await refreshNotifications();
      startNotifPolling();
      const params = new URLSearchParams(location.search);
      /*
       * בטלפון מסך הפתיחה הוא Today. במחשב — דף הבית, אלא אם הגיעו מקישור
       * (מייל הבוקר) או מקיצור באפליקציה המותקנת.
       */
      navigate(isVendor() ? 'vendor' : (isPhone() || params.get('view') === 'today') ? 'today' : 'home');
      openTaskFromUrl();
      if (!isVendor()) openRecordingFromUrl();
      if (!isVendor()) {
        // באנר "מה חדש" — רק כשיש גרסה שעוד לא נראתה, או מקישור במייל
        WhatsNewView.maybeShow();
        AiInboxView.handleReturn();
        contactsNotice();
        openFromUrl(params);
        refreshTodayCount();
        clearInterval(todayTimer);
        todayTimer = setInterval(refreshTodayCount, 5 * 60000);
      }
      registerServiceWorker();
      /*
       * רישום מחדש בכל כניסה, ולא רק בהפעלה הראשונה: ההרשמה נשמרת בשרת לפי
       * המשתמש, וכשאדם אחר נכנס מאותו מכשיר יש לקשור את המכשיר אליו. גם
       * הדפדפן עשוי להחליף את ההרשמה מצדו.
       */
      subscribeToPush();
    } catch (err) {
      // בתוך הבאנר אין מסך כניסה — הבאנר עובר לאייקון
      if (Spotlight.embedded) return Spotlight.embedFail();
      if (err.status === 401) {
        // קישור מהבוט ("לחיבור Google") — ממשיכים אליו אחרי הכניסה, גם דרך כניסה עם Google
        const q = new URLSearchParams(location.search);
        const after = q.get('connect') ? `connect:${q.get('connect')}` : q.get('open') ? `open:${q.get('open')}` : null;
        if (after) { try { sessionStorage.setItem('mesimon.afterLogin', after); } catch { /* ריק */ } }
        LoginView.render(root(), boot);
      }
      else {
        UI.mount(root(), el('div.empty', {}, [
          el('div.e-icon', { text: '⚠️' }),
          el('div', { text: `לא ניתן לטעון את המערכת: ${err.message}` }),
          el('button.btn.mt', { onclick: boot }, ['ניסיון חוזר'])
        ]));
      }
    }
  }

  /**
   * אנשי הקשר מ-Google לא עובדים אצלו (לא מחובר, חיבור שפג, הרשאה חסרה, או
   * שלא נטענו) — חלון אחד בפתיחה, פעם ביום, עם הכפתור שמתקן: חיבור, חיבור
   * מחדש או רענון. לא אחרי חזרה מ-Google (שם כבר מתחבר), ולא מעל "מה חדש".
   */
  function contactsNotice() {
    const n = state.contactsNotice;
    const q = new URLSearchParams(location.search);
    if (!n || q.has('gmail') || q.has('connect') || q.has('open')) return;
    const key = 'mesimon.contactsNotice';
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
    try { if (localStorage.getItem(key) === day) return; } catch { /* בלי אחסון — מציגים */ }
    setTimeout(async () => {
      if (document.querySelector('.modal-backdrop, .wn-overlay, dialog[open]')) return; // חלון אחר פתוח — מחר
      try { localStorage.setItem(key, day); } catch { /* ריק */ }
      const okText = { connect: 'חיבור Google', reconnect: 'חיבור מחדש', refresh: '🔄 רענון' }[n.kind];
      if (!await UI.confirm(n.text, { title: `👥 ${n.title}`, okText })) return;
      if (n.kind !== 'refresh') { location.href = '/api/me/gmail/connect'; return; }
      try {
        await API.post('/api/me/google/contacts/sync');
        UI.success('אנשי הקשר נטענים מ-Google ברקע');
      } catch (err) { UI.error(err); }
    }, 1500);
  }

  /**
   * קישורים וקיצורים שפותחים פעולה ולא מסך:
   *   ‎?voice=1‎  — "היי Siri, משימון" / "משימה בקול": ההקלטה נפתחת, שואלת ומאזינה
   *   ‎?new=task‎ — "משימה חדשה" מהקיצור של האפליקציה המותקנת
   * הפרמטרים נמחקים מהכתובת, כדי שרענון לא יפתח שוב.
   */
  function openFromUrl(params) {
    const voice = params.get('voice') === '1';
    const newTask = params.get('new') === 'task';
    /*
     * ‎?connect=google‎ — קישור מהבוט: ישר למסך האישור של Google (חיבור או
     * חיבור מחדש, עם כל ההרשאות). ‎?open=google‎ — חלון חיבור Google במשימון
     * (לרענון אנשי הקשר). נשמר גם דרך מסך הכניסה, אם היה צריך להתחבר קודם.
     */
    let connect = params.get('connect') ?? params.get('open');
    if (connect) connect = `${params.has('connect') ? 'connect' : 'open'}:${connect}`;
    try {
      connect = connect || sessionStorage.getItem('mesimon.afterLogin');
      sessionStorage.removeItem('mesimon.afterLogin');
    } catch { /* ריק */ }
    if (params.has('voice') || params.has('new') || params.has('view') || params.has('connect') || params.has('open')) history.replaceState(null, '', location.pathname);
    if (connect === 'connect:google') { location.href = '/api/me/gmail/connect'; return; }
    if (connect === 'open:google') { setTimeout(() => AiInboxView.openGmail(() => {}), 300); return; }
    if (voice && may('create_task')) setTimeout(() => VoiceView.open({ ask: true, handsFree: true }), 300);
    else if (newTask && may('create_task')) setTimeout(() => BoardView.openTaskDialog(), 300);
  }

  // ------------------------------------------------------------- מונה Today

  let todayTimer = null;

  function setTodayCount(n) {
    state.todayCount = Number(n) || 0;
    for (const node of document.querySelectorAll('.today-badge')) {
      node.textContent = String(state.todayCount);
      node.style.display = state.todayCount ? '' : 'none';
    }
  }

  async function refreshTodayCount() {
    if (!state.actor || isVendor()) return;
    try {
      setTodayCount((await API.get('/api/today/count')).count);
    } catch { /* המונה אינו תנאי לשום דבר */ }
  }

  const todayBadge = () => el('span.today-badge', { text: String(state.todayCount), style: { display: state.todayCount ? '' : 'none' } });

  /**
   * ‎?task=12‎ — קישור ישיר למשימה, כמו זה שנשלח בדואר ההקצאה. הפרמטר נמחק
   * מהכתובת אחרי הפתיחה, כדי שרענון הדף לא יפתח את הכרטיס שוב ושוב.
   */
  function openTaskFromUrl() {
    const id = Number(new URLSearchParams(location.search).get('task'));
    if (!id) return;
    history.replaceState(null, '', location.pathname);
    TaskCardView.open(id);
  }

  /**
   * ‎?rec=mtg_abc&t=760‎ — קישור לרגע בהקלטה (מהנגן, ממשימה שנפתחה מפגישה): הנגן
   * נפתח ומתחיל מהשנייה הזו. גם כאן הפרמטרים נמחקים מהכתובת.
   */
  function openRecordingFromUrl() {
    const q = new URLSearchParams(location.search);
    const id = q.get('rec');
    if (!id || !/^[\w-]{1,80}$/.test(id) || typeof RecordingPlayer === 'undefined') return;
    history.replaceState(null, '', location.pathname);
    RecordingPlayer.open(id, { t: Number(q.get('t')) || 0 });
  }

  /**
   * רישום ה-Service Worker. אינו תנאי לעבודה — בלעדיו האפליקציה פשוט דורשת
   * רשת בכל פתיחה — ולכן כשל בו נרשם ליומן ואינו מפריע לטעינה. הוא גם אינו
   * נרשם ב-http, כי הדפדפן ממילא אינו מאפשר זאת מחוץ ל-localhost.
   */
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('[משימון] רישום ה-Service Worker נכשל:', err.message);
    });
    /*
     * לחיצה על התראת מערכת ההפעלה מגיעה לכאן מה-Service Worker: הוא ממקד את
     * הלשונית ושולח את מזהה המשימה, ואנחנו פותחים את הכרטיס בלי לטעון מחדש.
     */
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'open-task' && event.data.taskId) {
        TaskCardView.open(Number(event.data.taskId));
      }
      /*
       * תגובה נשלחה מתוך התראה, בלי שהדף היה מעורב. המסך מתרענן כדי שהיא
       * תופיע מיד — אחרת המשתמש עונה מההתראה, עובר לאפליקציה, ולא רואה שם
       * את מה שכתב.
       */
      if (event.data?.type === 'comment-added') {
        TaskCardView.refreshIfOpen?.(Number(event.data.taskId));
        refreshNotifications();
      }
    });
  }

  // -------------------------------------------- התראות במחשב (מחוץ לדפדפן)

  /**
   * התראות מערכת ההפעלה — מה שרואים בפינת המסך בוואטסאפ ווב.
   *
   * למה זה נדרש: הכרטיס המוקפץ בתוך הדף עובד רק כשמסתכלים על הדף. מי שכותב
   * לעובד הודעה בתוך משימה מצפה שהיא תגיע אליו גם כשהוא עובד באקסל — ובלי
   * זה השרשור בתוך המשימה הוא תיבת דואר שנפתחת רק במקרה.
   *
   * מוצגות דרך ה-Service Worker ולא דרך ‎new Notification‎: כך הן נכנסות
   * למרכז ההתראות של Windows ונשארות בו, ולא נעלמות עם הלשונית. ‎new
   * Notification‎ נשאר כגיבוי לדפדפן שאין בו Service Worker.
   *
   * מקום ההתראה על המסך אינו בשליטת האפליקציה — Windows מציב אותו בפינה
   * שנקבעה בהגדרות המערכת (בממשק בעברית זו הפינה השמאלית).
   *
   * ההרשאה נדרשת מהמשתמש בלחיצה מפורשת ולא מעצמה: דפדפן חוסם בקשת הרשאה
   * שלא באה ממחווה של המשתמש, ובקשה שקופצת בכניסה הראשונה נדחית כמעט תמיד.
   */
  const DESKTOP_NOTIF_KEY = 'mesimon.desktopNotify';
  const DESKTOP_ASK_KEY = 'mesimon.desktopNotifyAsked';

  /**
   * התקנת משימון כאפליקציה.
   *
   * זה מה שקובע *בשם מי* ההתראה מופיעה במרכז ההתראות של Windows. התראה
   * שיצאה מלשונית בדפדפן נרשמת שם על שם הדפדפן — "Google Chrome" — ולא על
   * שם משימון. WhatsApp ו-Outlook מופיעים שם בשמם ובאייקון שלהם מפני שהם
   * אפליקציות מותקנות, ומשימון מותקן מתנהג בדיוק כמותם: שורה נפרדת, שם
   * ואייקון משלו, וקיבוץ ההתראות תחתיו.
   *
   * הדפדפן מציע התקנה פעם אחת דרך ‎beforeinstallprompt‎, והאירוע הזה נורה
   * לפני שיש למי להציג אותו — לכן הוא נשמר, ולא נאבד.
   */
  let installPrompt = null;
  const installedAsApp = () =>
    window.matchMedia('(display-mode: standalone)').matches
    || window.matchMedia('(display-mode: window-controls-overlay)').matches
    || window.navigator.standalone === true;

  window.addEventListener('beforeinstallprompt', (e) => {
    // מונע את הרצועה של הדפדפן, כדי שההצעה תופיע במקום ובהקשר שאנחנו בוחרים
    e.preventDefault();
    installPrompt = e;
  });
  window.addEventListener('appinstalled', () => { installPrompt = null; });

  async function promptInstall() {
    if (installedAsApp()) return 'already';
    if (!installPrompt) return 'unavailable';
    try {
      installPrompt.prompt();
      const { outcome } = await installPrompt.userChoice;
      // אירוע חד-פעמי: לאחר שימוש אינו תקף שוב
      installPrompt = null;
      return outcome === 'accepted' ? 'installed' : 'dismissed';
    } catch {
      installPrompt = null;
      return 'unavailable';
    }
  }
  const supportsDesktopNotif = () => 'Notification' in window;

  /**
   * ‎'insecure'‎ הוא המצב שאי אפשר לנחש ממנו שמשהו לא בסדר: ב-HTTP רגיל
   * (למשל כניסה לשרת דרך כתובת ה-IP ברשת הפנימית) הדפדפן אינו חושף את
   * ‎Notification‎ כלל — הוא לא מבקש אישור ולא מודיע על שגיאה, פשוט שקט.
   * בלי המצב הזה הכפתור היה נראה שבור ולא היה שום הסבר למה.
   *
   * 'unsupported' | 'insecure' | 'default' | 'granted' | 'denied' | 'muted'
   */
  function desktopNotifState() {
    if (!window.isSecureContext) return 'insecure';
    if (!supportsDesktopNotif()) return 'unsupported';
    if (Notification.permission === 'granted') {
      return localStorage.getItem(DESKTOP_NOTIF_KEY) === '0' ? 'muted' : 'granted';
    }
    return Notification.permission;
  }

  async function enableDesktopNotifications() {
    if (!supportsDesktopNotif()) return 'unsupported';
    // הושתק במכשיר הזה בלבד — אין צורך לבקש הרשאה שוב, רק להסיר את ההשתקה
    if (Notification.permission === 'granted') {
      localStorage.setItem(DESKTOP_NOTIF_KEY, '1');
      subscribeToPush();
      return 'granted';
    }
    try {
      const result = await Notification.requestPermission();
      if (result === 'granted') {
        localStorage.setItem(DESKTOP_NOTIF_KEY, '1');
        subscribeToPush();
      }
      return result;
    } catch {
      return Notification.permission;
    }
  }

  /**
   * הרשמת המכשיר להתראות דחיפה מהשרת.
   *
   * זה מה שמאפשר להתראה להגיע כשמשימון סגור לגמרי — במיוחד בטלפון, שבו
   * מערכת ההפעלה הורגת אפליקציות ברקע ולכן הסקר מהדף כמעט לא רץ. שירות
   * הדחיפה של הדפדפן מעיר את ה-Service Worker, והוא מציג את ההתראה.
   *
   * נקראת בכל כניסה ולא רק בהפעלה הראשונה: ההרשמה יכולה להתחלף מצד הדפדפן
   * (‎pushsubscriptionchange‎), והשרת שומר לפי endpoint — ולכן רישום חוזר
   * מעדכן ואינו מכפיל. נכשלת בשקט: התראות דחיפה הן שיפור, לא תנאי לעבודה.
   */
  /*
   * האם המכשיר הזה רשום לדחיפה. נשמר כאן ולא נשאל בכל התראה: הוא קובע אם
   * הלקוח מציג התראת מערכת בעצמו, וזו הכרעה שנדרשת בכל התראה שמגיעה.
   */
  let pushActive = false;

  async function subscribeToPush() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    if (Notification.permission !== 'granted') return;
    try {
      const reg = await navigator.serviceWorker.ready;
      const existing = await reg.pushManager.getSubscription();
      let sub = existing;
      if (!sub) {
        const { key } = await API.pushKey();
        if (!key) return;
        sub = await reg.pushManager.subscribe({
          // חובה: הדפדפן אינו מתיר דחיפה שקטה שאינה מוצגת למשתמש
          userVisibleOnly: true,
          applicationServerKey: base64UrlToBytes(key)
        });
      }
      await API.pushSubscribe(sub.toJSON());
      pushActive = true;
    } catch (err) {
      pushActive = false;
      console.warn('[משימון] הרשמה להתראות דחיפה נכשלה:', err.message);
    }
  }

  /** המפתח מגיע כ-base64url, ו-‎applicationServerKey‎ דורש בתים */
  function base64UrlToBytes(value) {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  }

  const muteDesktopNotifications = () => localStorage.setItem(DESKTOP_NOTIF_KEY, '0');

  /**
   * שורת ההצעה בראש המסך, כמו בוואטסאפ ווב.
   *
   * הכפתור במגירת ההתראות לבדו לא הספיק: מי שלא חשב לפתוח את המגירה לא ידע
   * שיש בכלל מה להפעיל, ולכן נראה כאילו הדפדפן אינו מבקש אישור. הבקשה עצמה
   * *חייבת* לצאת מלחיצה — דפדפן חוסם ‎requestPermission‎ שלא בא ממחווה של
   * המשתמש, ו-Chrome מעניש אתרים שמבקשים מיד בטעינה. לכן שורה שמזמינה
   * ללחוץ, ולא בקשה שקופצת מעצמה.
   *
   * נדחית לתמיד בלחיצה על "לא עכשיו": הצעה שחוזרת בכל כניסה היא נודניק,
   * והכפתור במגירת ההתראות נשאר שם למי שיתחרט.
   */
  function desktopNotifBanner() {
    if (desktopNotifState() !== 'default') return null;
    if (localStorage.getItem(DESKTOP_ASK_KEY) === '0') return null;
    if (isVendor()) return null;   // לספק אין שרשורים פנימיים שממתינים לו

    const bar = el('div.notif-invite', {}, [
      el('span', { text: '🔔' }),
      el('div', { text: 'להפעיל התראות במחשב? הודעה שנכתבת לך בתוך משימה תופיע בפינת המסך גם כשמשימון מוסתר.' }),
      el('button.btn.btn-sm.btn-primary', {
        onclick: async () => {
          const result = await enableDesktopNotifications();
          bar.remove();
          if (result === 'granted') UI.success('התראות במחשב הופעלו');
          else if (result === 'denied') {
            localStorage.setItem(DESKTOP_ASK_KEY, '0');
            UI.error('הדפדפן חסם את ההתראות. אפשר לאשר אותן בהגדרות האתר');
          }
        }
      }, ['הפעלה']),
      el('button.btn.btn-sm', {
        onclick: () => { localStorage.setItem(DESKTOP_ASK_KEY, '0'); bar.remove(); }
      }, ['לא עכשיו'])
    ]);
    return bar;
  }

  /**
   * מציגה התראת מערכת ההפעלה. מחזירה ‎true‎ אם היא באמת יצאה — ואז הכרטיס
   * בתוך הדף אינו מוצג, כדי שלא תהיה כפילות על אותה הודעה.
   *
   * אין כאן בדיקה אם החלון מול העיניים, בכוונה. ראה ההסבר ב-‎popNewNotifications‎.
   */
  async function showDesktopNotification(n) {
    if (desktopNotifState() !== 'granted') return false;
    if (!desktopKindEnabled(n.kind)) return false;

    /*
     * כשהמכשיר רשום לדחיפה, השרת הוא שמציג את ההתראה — ואין להציג אותה גם
     * מכאן. שני המסלולים יחד הם מה שגרם לכל התראה לקפוץ פעמיים: הסקר כל
     * חצי דקה מצא את ההתראה והציג, והדחיפה הציגה את אותה התראה שוב.
     *
     * הדחיפה היא המסלול המועדף מפני שהוא עובד גם כשמשימון סגור לגמרי, ולכן
     * הוא נשאר והמסלול המקומי מפנה לו את הדרך. המקומי נשאר כגיבוי למכשיר
     * שאינו רשום לדחיפה — דפדפן בלי Push API, או הרשמה שנכשלה.
     *
     * ‎true‎ מוחזר בכל זאת, כדי שהכרטיס בתוך הדף לא יוצג: ההתראה כן תגיע,
     * רק דרך הדחיפה.
     */
    if (pushActive) return true;

    const parts = notifParts(n);

    /*
     * מבנה של הודעה בצ'אט: מי כתב ואיפה בכותרת, ומה הוא כתב בגוף. הגוף
     * שנשמר בשרת בנוי "שם המשימה — ההודעה", ושם המשימה כבר בכותרת — ולכן
     * הוא נחתך כאן. בלי זה שם המשימה מופיע פעמיים באותה התראה קטנה.
     */
    const taskTitle = n.taskTitle ?? '';
    const prefix = taskTitle ? `${taskTitle} — ` : '';
    const message = prefix && parts.body.startsWith(prefix)
      ? parts.body.slice(prefix.length)
      : parts.body;

    const title = parts.author === SYSTEM_AUTHOR
      ? (n.title || 'משימון')
      : [parts.author, taskTitle].filter(Boolean).join(' · ');

    /*
     * כשיש משימה בכותרת, הגוף הוא ההודעה עצמה. כשאין — למשל מינוי לאחראי
     * משימות בפרויקט, שאינו תלוי במשימה — ההסבר מה קרה חייב להיכנס לגוף,
     * אחרת ההתראה מציגה שם של אדם ושם של פרויקט בלי שום פועל שמקשר ביניהם.
     */
    const body = taskTitle
      ? (message || parts.headline)
      : [parts.headline, message].filter(Boolean).join(' — ');

    const options = {
      body: String(body || taskTitle).slice(0, 300),
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      lang: 'he',
      dir: 'rtl',
      // ‎tag‎ לפי מזהה ההתראה — אותה התראה לא תוצג פעמיים אם הסקר חזר עליה
      tag: `mesimon-${n.id}`,
      /*
       * ההתראה נעלמת מעצמה, ואינה נשארת על המסך עד שנוגעים בה.
       *
       * ‎requireInteraction: true‎ היה כאן בכוונה — התראה שמגיעה כשאדם בפגישה
       * ונעלמת לא הודיעה לו דבר. בפועל התוצאה הייתה ערימת התראות שמכסה את
       * הפינה ודורשת סגירה ידנית אחת-אחת, וזה גרוע יותר: מי שנתקל בערימה
       * מנקה אותה בלי לקרוא.
       *
       * אין דרך לקבוע משך מדויק מהדפדפן — הוא נקבע בהגדרת Windows
       * ("ביטול התראות לאחר", ברירת מחדל חמש שניות). ‎false‎ מוסר את
       * ההצמדה ומחזיר את השליטה למשתמש ולמערכת ההפעלה שלו, וההתראה ממילא
       * נשמרת במרכז ההתראות של Windows ואינה אובדת.
       */
      requireInteraction: false,
      data: { taskId: n.taskId ?? null, notificationId: n.id }
    };

    /*
     * דרך ה-Service Worker ולא ‎new Notification‎: כך ההתראה נכנסת למרכז
     * ההתראות של Windows ונשארת בו, ולא נעלמת עם הלשונית. ‎showNotification‎
     * מחזירה ‎undefined‎ בהצלחה, ולכן ההצלחה נמדדת בכך שלא נזרקה שגיאה.
     */
    try {
      const reg = await navigator.serviceWorker?.ready;
      if (reg) {
        await reg.showNotification(title, options);
        return true;
      }
    } catch { /* נופלים לגיבוי שלמטה */ }
    try {
      const note = new Notification(title, options);
      note.onclick = () => {
        window.focus();
        if (n.taskId) TaskCardView.open(n.taskId);
        note.close();
      };
      return true;
    } catch {
      // הדפדפן סירב — הכרטיס בתוך הדף יוצג במקום, ולא ייעלם דבר
      return false;
    }
  }

  async function reloadReference() {
    const data = await API.bootstrap();
    Object.assign(state, data);
  }

  async function logout() {
    // לפני הבקשה ולא אחריה: אם השרת אינו זמין הבקשה נכשלת, והסקר היה נשאר חי
    resetNotifSession();
    clearInterval(todayTimer);
    VoiceWake.stop();
    await API.logout();
    state.actor = null;
    LoginView.render(root(), boot);
  }

  // ------------------------------------------------------------- ניווט

  const ROUTES = {
    today: { label: 'Today', icon: 'my-tasks', render: (c) => TodayView.render(c) },
    calendar: { label: 'יומן', icon: 'my-tasks', render: (c) => CalendarView.render(c) },
    // הקלטות Zoom — לשונית במסך היומן; קישור ישן לכאן מגיע לדף הבית
    recordings: { label: 'הקלטות', icon: 'my-tasks', hidden: true, render: (c) => RecordingsView.render(c) },
    home: { label: 'דף הבית', icon: 'home', render: (c) => HomeView.render(c) },
    board: { label: 'לוח המשימות', icon: 'board', render: (c, p) => BoardView.render(c, { ...p, scope: 'internal' }) },
    vendorBoards: { label: 'כל משימות הספקים', icon: 'vendors', render: (c, p) => BoardView.render(c, { ...p, scope: 'vendors' }) },
    /*
     * פתוח רק למי שנפתח לו בתיק העובד (ברירת המחדל — מחלקת תכנון), כדי שלא
     * יבלבל את כולם. לשאר אינו בתפריט, וניווט אליו מגיע לדף הבית.
     */
    tracker: { label: 'בקרת משימות', icon: 'reports', allowed: () => hasTracker(), render: (c, p) => TrackerView.render(c, p) },
    archive: { label: 'ארכיון', icon: 'archive', render: (c, p) => BoardView.render(c, { ...p, scope: 'internal', archived: true }) },
    reports: { label: 'דוחות', icon: 'reports', render: (c) => ReportsView.render(c) },
    // אלפון ארגוני — מ"החשבון שלי" ומהחלון בדשבורד, לכל העובדים
    phonebook: { label: 'אלפון', icon: 'my-tasks', render: (c) => PhonebookView.render(c) },
    admin: { label: 'ניהול המערכת', icon: 'admin', render: (c, p) => AdminView.render(c, p) },
    // ⚙ ההגדרות שלי — מסך עם תפריט צד (15.11.26). מעיגול השם, מ-⚙ בטלפון ומחיפוש "הגדרות"
    settings: { label: 'ההגדרות שלי', icon: 'admin', render: (c, p) => renderMySettings(c, p) },
    vendor: { label: 'המשימות שלי', icon: 'my-tasks', render: (c) => VendorPortalView.render(c) }
  };

  /** מסך "בקרת משימות" ותתי-משימות — רק למי שנפתח לו (‎publicActor.tracker‎ בשרת) */
  const hasTracker = () => !isVendor() && Boolean(state.actor?.tracker);

  function navigate(name, params = {}) {
    if (ROUTES[name]?.hidden || ROUTES[name]?.allowed?.() === false) name = 'home';
    if (name === 'phonebook' && isVendor()) name = 'vendor';
    state.route = { name, params };
    closeDrawer();
    // הפתיחה המהירה צפה על ה-body ולכן אינה נמחקת עם המסך — היא שייכת
    // לדשבורד, ויציאה ממנו מסירה אותה
    HomeView.closeQuick?.({ all: true });
    render();
  }

  // ------------------------------------------------------------- התראות

  const NOTIF_POLL_MS = 30000;
  const NOTIF_POP_MAX = 3;      // כמה כרטיסים מקפיצים ממחזור אחד, גם אם הגיעו עשר התראות
  const SYSTEM_AUTHOR = 'המערכת';

  // פלטה אחת לסוגי ההתראות, משותפת למגירת ההתראות ולכרטיס המוקפץ
  const NOTIF_STYLE = {
    vendor_reminder: { mask: 'waiting', bg: '#fffbeb', color: '#d97706' },
    manager_alert: { mask: 'bell', bg: '#eff6ff', color: '#2563eb' },
    overdue: { mask: 'overdue', bg: '#fef2f2', color: '#dc2626' },
    escalation: { mask: 'urgent', bg: '#fef2f2', color: '#7c2d12' },
    mention: { icon: '@', bg: '#f0fdfa', color: '#0f766e' },
    status_change: { icon: '🔄', bg: '#f8fafc', color: '#475569' },
    assignment: { mask: 'my-tasks', bg: '#f5f3ff', color: '#7c3aed' },
    // הודעה בשרשור של משימה — הסוג היחיד שהוא שיחה בין אנשים ולא דיווח
    comment: { icon: '💬', bg: '#f0fdf4', color: '#15803d' },
    // משימה שפתחתי ומישהו אחר סגר
    completed: { icon: '✅', bg: '#f0fdf4', color: '#15803d' },
    // משימת AI: תשובה התקבלה, נדרשת החלטה, או שהמעקב נעצר
    ai: { icon: '✨', bg: '#faf5ff', color: '#7c3aed' }
  };

  /**
   * קטלוג ההתראות, לבחירה במסך ניהול ההתראות.
   *
   * ‎desktop‎ הוא ברירת המחדל, לא נעילה: כל שורה כאן ניתנת לשינוי בידי
   * המשתמש. ברירת המחדל דולקת לכל מה שאדם אחר עשה ולמשימה שאיחרה, וכבויה
   * להתראות שמנוע האוטומציות מפיק *על* מישהו אחר (תזכורת שנשלחה לספק,
   * התראה מקדימה למנהל) — אלה מעניינות לקריאה ולא להקפצה מעל כל חלון.
   */
  const NOTIF_CATALOG = [
    { key: 'assignment', label: 'משימה ששוייכה לי, ומינוי לאחראי משימות בפרויקט', desktop: true },
    { key: 'comment', label: 'הודעה בשרשור של משימה שאני חלק ממנה', desktop: true },
    { key: 'mention', label: 'תיוג שלי (@) בתגובה', desktop: true },
    { key: 'completed', label: 'משימה שפתחתי והושלמה בידי אחר', desktop: true },
    { key: 'ai', label: 'משימת AI: תשובה שהתקבלה, או החלטה שמחכה לי', desktop: true },
    { key: 'status_change', label: 'שינוי סטטוס, וחומר שספק הזין', desktop: true },
    { key: 'overdue', label: 'משימה שעברה את תאריך היעד', desktop: true },
    { key: 'escalation', label: 'הקפצת משימה דחופה שאינה זזה', desktop: false },
    { key: 'manager_alert', label: 'התראה מקדימה לפני תאריך היעד', desktop: false },
    { key: 'vendor_reminder', label: 'תזכורת שנשלחה לספק', desktop: false }
  ];

  const NOTIF_DESKTOP_DEFAULTS = Object.fromEntries(NOTIF_CATALOG.map((k) => [k.key, k.desktop]));

  /*
   * בחירה מפורשת של המשתמש גוברת; מה שלא נבחר נופל לברירת המחדל. שמירת
   * הבחירות בלבד, ולא העתק של כל הקטלוג, כדי שסוג התראה שיתווסף בעתיד יקבל
   * את ברירת המחדל שלו ולא ייחשב "כבוי" רק מפני שלא היה קיים בזמן השמירה.
   */
  const desktopKindEnabled = (kind) =>
    getPref('notifyKinds', {})?.[kind] ?? NOTIF_DESKTOP_DEFAULTS[kind] ?? false;

  /**
   * מה כבר ראינו בסשן הזה. ההבאה הראשונה רק ממלאת את הקבוצה ואינה מקפיצה דבר:
   * למי שנכנס בבוקר מחכות לפעמים עשרים התראות שלא נקראו, ועשרים כרטיסים
   * שנפתחים יחד מכסים את המסך במקום להודיע על חדש.
   */
  const seenNotifIds = new Set();
  let notifPrimed = false;
  let notifTimer = null;
  // מאזיני החזרה לחלון נרשמים פעם אחת לכל חיי הדף, ולא בכל התחברות מחדש
  let visibilityHooked = false;

  async function refreshNotifications() {
    try {
      const data = await API.notifications();
      state.notifications = data.notifications;
      state.unread = data.unread;
      updateBell();
      notifPanel?.redraw();
      // בלי await: הבאת כותרות המשימות להקפצה לא תעכב את עדכון הפעמון
      popNewNotifications(data.notifications);
    } catch (err) {
      // סשן שפג — עוצרים את הסקר, אחרת הוא ממשיך לדפוק בשרת כל חצי דקה לשווא
      if (err?.status === 401) stopNotifPolling();
      /* שאר השגיאות בשקט — לא מפריע לעבודה */
    }
  }

  /**
   * סקר יחיד. ‎boot()‎ נקרא שוב אחרי כל התחברות, ושני טיימרים היו מכפילים
   * גם את הבקשות לשרת וגם את ההקפצות.
   *
   * חלון ממוזער או מוסתר ממשיך לסקור, אבל הדפדפן מאט טיימרים בלשונית שאינה
   * נראית — ב-Chrome עד פעם בדקה. לכן נוסף סקר מיד כשחוזרים לחלון: מי שהיה
   * בפגישה ופתח את המסך מקבל את התמונה העדכנית באותו רגע, ולא ממתין למחזור
   * המואט הבא.
   */
  function startNotifPolling() {
    if (notifTimer) return;
    notifTimer = setInterval(refreshNotifications, NOTIF_POLL_MS);
    if (!visibilityHooked) {
      visibilityHooked = true;
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden && notifTimer) refreshNotifications();
      });
      // חלון שהיה פתוח אך לא ממוקד אינו ‎hidden‎, ולכן ‎focus‎ הוא אירוע נפרד
      window.addEventListener('focus', () => { if (notifTimer) refreshNotifications(); });
    }
  }

  function stopNotifPolling() {
    clearInterval(notifTimer);
    notifTimer = null;
  }

  /**
   * ניקוי בין סשנים — נקרא בכל כניסה למערכת ובכל התנתקות. המשתמש הבא לא צריך
   * לראות את ההתראות של קודמו, ואינו צריך שההתראות שלו ייחשבו כמי שכבר הוקפצו.
   */
  function resetNotifSession() {
    stopNotifPolling();
    seenNotifIds.clear();
    notifPrimed = false;
    state.notifications = [];
    state.unread = 0;
    UI.clearNotifyPops();
  }

  /**
   * הקפצת החדשות בלבד, מהישן לחדש: הכרטיסים נוספים בתחתית הערימה, וכך
   * החדשה ביותר יושבת למטה ואף כרטיס שנקרא כרגע אינו זז ממקומו.
   */
  async function popNewNotifications(list) {
    const fresh = [];
    for (const n of list) {          // השרת מחזיר מהחדש לישן
      if (seenNotifIds.has(n.id)) continue;
      seenNotifIds.add(n.id);
      if (notifPrimed && !n.isRead) fresh.push(n);
    }
    notifPrimed = true;              // נקבע לפני ההמתנות, כדי שהבאה מקבילה לא תקפיץ הכול מחדש

    /*
     * התראת Windows קודמת, והכרטיס בתוך הדף הוא רק מה שנשאר כשהיא לא יצאה.
     *
     * בתחילה ההתראה נחסמה כשחלון משימון היה מול העיניים, בהנחה שהכרטיס בדף
     * אומר את אותו דבר. זו הייתה טעות: מי שבדק את התכונה עשה זאת בדיוק כשהוא
     * מסתכל על משימון, ולכן ראה רק חלונית בדפדפן והסיק שהיא אינה עובדת ברמת
     * מערכת ההפעלה. התראה שמתנהגת אחרת כשמסתכלים עליה היא התראה שאי אפשר
     * לבדוק — וההתנהגות המצופה היא של תוכנת דואר: toast של Windows, תמיד.
     *
     * ‎NOTIF_POP_MAX‎ מוגבל כדי לא לכסות את המסך בכרטיסים; ב-Windows אין
     * צורך במגבלה כזו, הוא עצמו מקבץ ומנהל את התור.
     */
    const shown = await Promise.all(fresh.map((n) => showDesktopNotification(n)));
    const leftover = fresh.filter((n, i) => !shown[i]);
    for (const n of leftover.slice(0, NOTIF_POP_MAX).reverse()) popNotification(n);
  }

  /**
   * פירוק ההתראה לחלקי הכרטיס: מי כתב, מה קרה ומה תוכן ההודעה.
   *
   * באובייקט ההתראה אין שדה כותב. כשיש כותב הוא יושב בתוך הכותרת
   * ("דנה לוי תייג/ה אותך בתגובה") או בזנב הגוף בתבנית "משימה — שם", ולכן
   * מזהים אותו מול המשתמשים והספקים שכבר בזיכרון — מהשם הארוך לקצר, כדי
   * ש"דנה" לא תיתפס בתוך "דנה לוי". התראות האוטומציות נכתבות ללא אדם.
   * את השם מקצצים מהטקסט שיוצג, כדי שלא יופיע פעמיים באותו כרטיס.
   */
  function notifParts(n) {
    const names = [...state.users, ...state.vendors]
      .map((p) => p.name).filter(Boolean)
      .sort((a, b) => b.length - a.length);
    const headline = String(n.title ?? '').trim();
    const body = String(n.body ?? '').trim();

    const prefix = names.find((name) => headline.startsWith(name));
    if (prefix) return { author: prefix, headline: headline.slice(prefix.length).trim() || headline, body };

    const inTitle = names.find((name) => headline.includes(name));
    if (inTitle) return { author: inTitle, headline, body };

    // התאמה מלאה בלבד לזנב הגוף: "שם המשימה — הושלם" הוא תווית סטטוס, לא אדם
    const cut = body.lastIndexOf(' — ');
    const tail = cut === -1 ? '' : body.slice(cut + 3).trim();
    if (names.includes(tail)) return { author: tail, headline, body: body.slice(0, cut).trim() };

    return { author: SYSTEM_AUTHOR, headline, body };
  }

  function popNotification(n) {
    const style = NOTIF_STYLE[n.kind] ?? NOTIF_STYLE.status_change;
    // שם המשימה מגיע מהשרת יחד עם ההתראה; קודם נשלחה בקשה נפרדת לכל משימה
    const taskTitle = n.taskTitle ?? null;
    const parts = notifParts(n);

    UI.notifyPop({
      icon: style.mask ? UI.icon(style.mask, { size: 15 }) : style.icon,
      bg: style.bg,
      color: style.color,
      author: parts.author,
      headline: parts.headline,
      // בהתראות כמו הקצאה הגוף הוא בדיוק שם המשימה — שורה כפולה באותו כרטיס
      body: parts.body === taskTitle ? '' : parts.body,
      task: n.taskId ? (taskTitle ?? 'פתיחת המשימה') : null,
      onOpen: n.taskId
        ? () => {
            TaskCardView.open(n.taskId); // קודם נפתחת המשימה — הסימון כנקרא יכול להמתין לרשת
            if (!n.isRead) markNotifRead(n);
          }
        : null
    });
  }

  async function markNotifRead(n) {
    try {
      await API.markRead(n.id);
      n.isRead = true;
      await refreshNotifications();  // המונה על הפעמון יורד
    } catch { /* יסומן בפתיחת מגירת ההתראות */ }
  }

  function updateBell() {
    const badge = document.getElementById('notif-badge');
    if (!badge) return;
    badge.style.display = state.unread ? 'grid' : 'none';
    badge.textContent = state.unread > 99 ? '99+' : String(state.unread);
  }

  /**
   * שורת ההתראות במחשב, בראש מגירת ההתראות. זה המקום הטבעי לשאול עליה —
   * מי שפתח את רשימת ההתראות הוא מי שחושב עליהן כרגע.
   *
   * המצב "נדחה" אינו ניתן לתיקון מתוך הדף: דפדפן שנדחתה בו בקשת ההרשאה לא
   * ישאל שוב, וההחזרה נעשית רק בהגדרות האתר. לכן במצב הזה מוצג הסבר ולא
   * כפתור שלא יעשה כלום.
   */
  function desktopNotifRow(onChanged) {
    // ‎mode‎ ולא ‎state‎: ‎state‎ הוא מצב האפליקציה כולה, והצללה שלו כאן היא באג ממתין
    const mode = desktopNotifState();
    if (mode === 'unsupported') return null;

    const row = (children) => el('div.np-desktop', {}, children);

    if (mode === 'insecure') {
      return row([
        el('span', { text: '🔒' }),
        el('div', { text: `התראות במחשב זמינות רק בכתובת מאובטחת (https). הכתובת הנוכחית היא ${location.protocol}//${location.host}` })
      ]);
    }
    if (mode === 'denied') {
      return row([
        el('span', { text: '🔕' }),
        el('div', { text: 'התראות במחשב חסומות בדפדפן. לפתיחה: סמל המנעול שליד הכתובת ← התראות ← אפשר' })
      ]);
    }
    if (mode === 'granted') {
      return row([
        el('span', { text: '🔔' }),
        el('div', { text: 'התראות במחשב פעילות — הודעה במשימה תופיע גם כשהחלון מוסתר' }),
        el('button.btn.btn-sm', {
          onclick: () => { muteDesktopNotifications(); onChanged?.(); }
        }, ['השתקה'])
      ]);
    }

    // 'default' (טרם נשאל) או 'muted' (הושתק במכשיר הזה)
    return row([
      el('span', { text: '🔔' }),
      el('div', { text: mode === 'muted'
        ? 'התראות במחשב מושתקות במכשיר הזה'
        : 'להפעיל התראות במחשב? הודעה שנכתבת לך במשימה תופיע בפינת המסך גם כשמשימון מוסתר' }),
      el('button.btn.btn-sm.btn-primary', {
        onclick: async () => {
          const result = await enableDesktopNotifications();
          if (result === 'granted') UI.success('התראות במחשב הופעלו');
          else if (result === 'denied') UI.error('הדפדפן חסם את ההתראות. אפשר לאשר אותן בהגדרות האתר');
          onChanged?.();
        }
      }, [mode === 'muted' ? 'ביטול ההשתקה' : 'הפעלה'])
    ]);
  }

  /**
   * התראת בדיקה. נשלחת בלחיצה, ולכן החלון דווקא כן מול העיניים — ומשום כך
   * היא עוקפת את הבדיקה הרגילה שמונעת הקפצה בחלון פעיל. בדיקה שאינה מציגה
   * דבר אינה בדיקה.
   */
  async function sendTestNotification() {
    if (desktopNotifState() !== 'granted') return UI.error('ההתראות במחשב אינן פעילות');
    const options = {
      body: 'אם אתה רואה את זה — התראות המחשב עובדות. כך תיראה הודעה שנכתבת לך במשימה.',
      icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
      lang: 'he', dir: 'rtl', tag: 'mesimon-test',
      // כמו התראה אמיתית — בדיקה שמתנהגת אחרת אינה בדיקה
      requireInteraction: false, data: { taskId: null }
    };
    try {
      const reg = await navigator.serviceWorker?.ready;
      if (reg) {
        await reg.showNotification('משימון · בדיקה', options);
        return UI.success('נשלחה התראת בדיקה — חפש אותה בפינת המסך');
      }
    } catch { /* גיבוי למטה */ }
    try {
      new Notification('משימון · בדיקה', options);
      UI.success('נשלחה התראת בדיקה');
    } catch (err) {
      UI.error(`לא ניתן להציג התראה: ${err.message}`);
    }
  }

  /**
   * ניהול התראות. מסך אישי ולא הגדרת מערכת — לכל אחד תפקיד אחר, ומה שחיוני
   * לאחד הוא רעש לאחר.
   *
   * הבחירה היא על ההקפצה בווינדוס בלבד, ולא על עצם קיום ההתראה: התראה
   * שנעלמת לגמרי פירושה שמשימה שהוקצתה לי לא תופיע בשום מקום, וזו תקלה ולא
   * העדפה. הרשימה במגירת ההתראות נשארת מלאה תמיד.
   */
  /**
   * אבחון. כל שלב בשרשרת שיכול להיכשל בשקט, ומה מצבו כרגע.
   *
   * נדרש מפני ש"ההתראות לא עובדות" הוא תסמין של חמישה דברים שונים לפחות:
   * כתובת שאינה מאובטחת, הרשאה שלא ניתנה או נחסמה, Service Worker שלא נרשם,
   * הרשמת דחיפה שלא נוצרה, או סוג התראה שכובה. בלי לראות אותם צריך לנחש.
   */
  async function notifDiagnostics() {
    const rows = [];
    const add = (label, ok, detail) => rows.push({ label, ok, detail });

    add('כתובת מאובטחת (https)', !!window.isSecureContext,
      `${location.protocol}//${location.host}`);
    add('הדפדפן תומך בהתראות', supportsDesktopNotif(),
      supportsDesktopNotif() ? '' : 'אין Notification API');
    add('הרשאת התראות', supportsDesktopNotif() && Notification.permission === 'granted',
      supportsDesktopNotif() ? Notification.permission : '—');
    add('לא הושתק במכשיר הזה', localStorage.getItem(DESKTOP_NOTIF_KEY) !== '0',
      localStorage.getItem(DESKTOP_NOTIF_KEY) === '0' ? 'מושתק' : '');

    let reg = null;
    try { reg = await navigator.serviceWorker?.getRegistration(); } catch { /* אין */ }
    add('Service Worker רשום', !!reg, reg ? (reg.active ? 'פעיל' : 'ממתין') : 'לא נרשם');

    let sub = null;
    try { sub = reg ? await reg.pushManager.getSubscription() : null; } catch { /* אין */ }
    add('הרשמה לדחיפה מהשרת', !!sub,
      sub ? new URL(sub.endpoint).host : 'אין — התראות יגיעו רק כשמשימון פתוח');

    add('מותקן כאפליקציה', installedAsApp(),
      installedAsApp() ? 'ההתראות מופיעות בשם משימון' : 'ההתראות מופיעות בשם הדפדפן');

    return rows;
  }

  /** ‎into‎ — בתוך לשונית ב"⚙ ההגדרות שלי" במקום חלון */
  function notifSettingsDialog({ into = null } = {}) {
    const body = el('div');

    const draw = () => {
      const mode = desktopNotifState();

      const header = mode === 'insecure'
        ? el('div.alert.alert-danger', {}, [
            el('span', { text: '🔒' }),
            el('div', { text: `התראות במחשב זמינות רק בכתובת מאובטחת (https). הכתובת הנוכחית היא ${location.protocol}//${location.host}` })
          ])
        : mode === 'unsupported'
          ? el('div.alert.alert-danger', {}, [
              el('span', { text: '🚫' }),
              el('div', { text: 'הדפדפן הזה אינו תומך בהתראות מערכת.' })
            ])
          : mode === 'denied'
            ? el('div.alert.alert-danger', {}, [
                el('span', { text: '🔕' }),
                el('div', { text: 'ההתראות חסומות בדפדפן. לפתיחה: סמל המנעול שליד הכתובת ← התראות ← אפשר. אחרי השינוי יש לרענן את הדף.' })
              ])
            : mode === 'granted'
              ? el('div.alert.alert-ok', {}, [
                  el('span', { text: '🔔' }),
                  el('div', { text: 'התראות במחשב פעילות. הן מוצגות כשחלון משימון אינו מול העיניים.' }),
                  el('div.flex', { style: { gap: '6px', flex: 'none' } }, [
                    el('button.btn.btn-sm', { onclick: () => sendTestNotification() }, ['בדיקה']),
                    el('button.btn.btn-sm', {
                      onclick: () => { muteDesktopNotifications(); draw(); }
                    }, ['השתקה'])
                  ])
                ])
              : el('div.alert.alert-info', {}, [
                  el('span', { text: '🔔' }),
                  el('div', { text: mode === 'muted'
                    ? 'ההתראות מושתקות במכשיר הזה. ההגדרות שלמטה יחזרו לפעול עם ביטול ההשתקה.'
                    : 'ההתראות במחשב עדיין לא הופעלו. ההגדרות שלמטה ייכנסו לתוקף לאחר ההפעלה.' }),
                  el('button.btn.btn-sm.btn-primary', {
                    style: { flex: 'none' },
                    onclick: async () => {
                      const r = await enableDesktopNotifications();
                      if (r === 'denied') UI.error('הדפדפן חסם את ההתראות');
                      draw();
                    }
                  }, [mode === 'muted' ? 'ביטול ההשתקה' : 'הפעלה'])
                ]);

      const rows = NOTIF_CATALOG.map((k) => {
        const box = el('input', { type: 'checkbox', checked: desktopKindEnabled(k.key) });
        box.addEventListener('change', () => {
          // נשמרות הבחירות בלבד — ראה ההערה ליד NOTIF_DESKTOP_DEFAULTS
          setPref('notifyKinds', { ...(getPref('notifyKinds', {}) ?? {}), [k.key]: box.checked });
        });
        const style = NOTIF_STYLE[k.key] ?? NOTIF_STYLE.status_change;
        return el('tr', {}, [
          el('td', {}, [
            el('div.flex', {}, [
              el('span.n-icon', { style: { background: style.bg, color: style.color } },
                [style.mask ? UI.icon(style.mask, { size: 14 }) : style.icon]),
              el('span', { text: k.label })
            ])
          ]),
          el('td', { style: { textAlign: 'center', width: '110px' } }, [el('label.checkbox', {}, [box])])
        ]);
      });

      /*
       * שורת ההתקנה. זו התשובה ל"ההתראות מופיעות בדפדפן ולא ברמת Windows":
       * לא חסר קוד, חסרה התקנה. מוצגת רק כשעוד לא מותקן, וכשהדפדפן בכלל
       * מציע להתקין — ב-Firefox ובספארי במחשב אין התקנה כזו.
       */
      const installRow = installedAsApp()
        ? el('div.alert.alert-ok.mt', {}, [
            el('span', { text: '📌' }),
            el('div', { text: 'משימון מותקן כאפליקציה. ההתראות מופיעות במרכז ההתראות של Windows בשם משימון, כמו וואטסאפ ואאוטלוק.' })
          ])
        : el('div.alert.alert-info.mt', {}, [
            el('span', { text: '📌' }),
            el('div', { text: 'משימון אינו מותקן כאפליקציה, ולכן ההתראות נרשמות ב-Windows על שם הדפדפן. התקנה נותנת לו שורה משלו במרכז ההתראות, עם השם והאייקון שלו — בדיוק כמו וואטסאפ ואאוטלוק.' }),
            installPrompt
              ? el('button.btn.btn-sm.btn-primary', {
                  style: { flex: 'none' },
                  onclick: async () => {
                    const r = await promptInstall();
                    if (r === 'installed') UI.success('משימון הותקן. כדאי לפתוח אותו מהאפליקציה מעתה.');
                    else if (r === 'unavailable') UI.error('הדפדפן אינו מציע התקנה כרגע');
                    draw();
                  }
                }, ['התקנה'])
              : el('span.mute-sm', { style: { flex: 'none' },
                  text: 'התקנה מסמל ההתקנה שליד הכתובת' })
          ]);

      UI.mount(body,
        header,
        installRow,
        el('div.table-wrap.mt', {}, [
          el('table.data', {}, [
            el('thead', {}, [el('tr', {}, [
              el('th', { text: 'סוג ההתראה' }),
              el('th', { text: 'קפיצה במחשב', style: { textAlign: 'center' } })
            ])]),
            el('tbody', {}, rows)
          ])
        ]),
        el('div.alert.alert-info.mt', {}, [
          el('span', { text: 'ℹ️' }),
          el('div', { text: 'הכיבוי חל על הקפיצה בפינת המסך בלבד. כל ההתראות ממשיכות להופיע ברשימה שמתחת לפעמון, כדי שדבר לא ייעלם.' })
        ]),
        isVendor() ? null : assignChannelsBox(),
        diagBox
      );

      // האבחון נטען אחרי הציור, כדי שהמסך ייפתח מיד
      notifDiagnostics().then((rows) => UI.mount(diagBox,
        el('h4', { text: 'אבחון', style: { margin: '16px 0 8px', fontSize: 'var(--fs-md)' } }),
        el('div.table-wrap', {}, [
          el('table.data', {}, [
            el('tbody', {}, rows.map((r) => el('tr', {}, [
              el('td', { style: { width: '28px' }, text: r.ok ? '✅' : '⚠️' }),
              el('td', { text: r.label }),
              el('td', { class: r.ok ? 'text-ok' : 'text-danger',
                style: { fontSize: 'var(--fs-sm)', direction: 'ltr', textAlign: 'right' }, text: r.detail || '' })
            ])))
          ])
        ])
      )).catch(() => {});
    };

    const diagBox = el('div');

    /*
     * משימה ששויכה לי — בנוסף לפעמון: מייל, והודעה מבוט הוואטסאפ של הארגון
     * (למי שהטלפון שלו רשום בפרופיל). שניהם דלוקים כברירת מחדל.
     */
    function assignChannelsBox() {
      const chosen = getPref('assignChannels', {}) ?? {};
      const toggle = (key, label, hint) => {
        const box = el('input', { type: 'checkbox', checked: chosen[key] !== false });
        box.addEventListener('change', () => {
          setPref('assignChannels', { ...(getPref('assignChannels', {}) ?? {}), [key]: box.checked });
        });
        return el('tr', {}, [
          el('td', {}, [el('div', { text: label }), hint ? el('div.mute-sm', { text: hint }) : null]),
          el('td', { style: { textAlign: 'center', width: '110px' } }, [el('label.checkbox', {}, [box])])
        ]);
      };
      return el('div', {}, [
        el('h4', { text: 'כשמשייכים לי משימה', style: { margin: '16px 0 8px', fontSize: '13px' } }),
        el('div.table-wrap', {}, [
          el('table.data', {}, [
            el('tbody', {}, [
              toggle('email', '📧 מייל עם פרטי המשימה'),
              toggle('whatsapp', '💬 הודעה מבוט הוואטסאפ', state.actor?.phone ? null : 'נשלחת רק כשהטלפון שלך רשום ב"החשבון שלי"')
            ])
          ])
        ]),
        // 🤖 מה הבוט שולח לי — עבר ל"החשבון שלי ← 🤖 הבוט" (15.11.26), כאן רק קישור
        el('div.mute-sm.mt', {}, ['מה הבוט שולח לך (תזכורות, הצעות תשובה, טיפ יומי) — ', el('a', { href: '#', text: '🤖 הבוט שלי', onclick: (e) => { e.preventDefault(); openBotPrefs(); } })])
      ]);
    }

    draw();
    // סגירה דרך ‎m.close()‎ ולא הסרת ‎.modal-backdrop‎ הראשון במסמך: כשנפתחים
    // שני חלונות זה מעל זה, "הראשון" הוא דווקא זה שמתחת
    const m = UI.modalOrInline(into, {
      title: 'ניהול התראות',
      body,
      footer: [
        el('div.spacer'),
        el('button.btn', { 'data-close': '1', onclick: () => m.close() }, ['סגירה'])
      ]
    });
  }

  /**
   * מגירת ההתראות.
   *
   * מצב יחיד ומסלול סגירה יחיד (‎closeNotifPanel‎). עד כה המאזין ללחיצה
   * בחוץ הוסר רק כשהלחיצה בחוץ היא שסגרה: סגירה בכפתור הפעמון, ב"סמן הכל
   * כנקרא" או במעבר להגדרות השאירה אותו רשום, וכל פתיחה הוסיפה עוד אחד.
   * בנוסף הבדיקה הייתה ‎e.target !== anchor‎ — לחיצה על אייקון הפעמון, שהוא
   * צומת *בתוך* הכפתור, נחשבה "בחוץ": המגירה נסגרה בלחיצה ונפתחה מחדש מיד.
   *
   * בטלפון — מגירה תחתונה (‎UI.sheet‎) במקום הרשימה הנפתחת מהפעמון.
   */
  let notifPanel = null;              // { close, redraw }
  let notifFilter = 'all';            // 'all' | 'unread' — נזכר לאורך הסשן

  function closeNotifPanel() {
    notifPanel?.close();
  }

  /** "היום", "אתמול", או יום בשבוע ותאריך — כותרת לכל יום ברשימה */
  function notifDayLabel(iso) {
    const d = new Date(iso);
    d.setHours(0, 0, 0, 0);
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const days = Math.round((today - d) / 86400000);
    if (days === 0) return 'היום';
    if (days === 1) return 'אתמול';
    const weekday = d.toLocaleDateString('he-IL', { weekday: 'long' });
    return days < 7 ? weekday : `${weekday} · ${UI.formatDate(iso)}`;
  }

  /**
   * קיבוץ: התראות רצופות על אותה משימה ומאותו סוג הופכות לשורה אחת עם
   * "N עדכונים". עשר הודעות בשרשור אחד של משימה אחת דחקו עד כה את כל
   * השאר מחוץ למגירה. רק רצופות — קיבוץ על פני כל הרשימה היה מזיז התראה
   * ישנה אל ראש הרשימה רק משום שיש לה אחות חדשה.
   *
   * וקיבוץ בתוך היום בלבד: שורה אחת שחוצה את "היום" ו"אתמול" אינה שייכת
   * לאף אחת משתי הכותרות.
   */
  function groupNotifs(list) {
    const groups = [];
    for (const n of list) {
      const prev = groups.at(-1);
      const day = notifDayLabel(n.createdAt);
      if (prev && n.taskId && prev.taskId === n.taskId && prev.kind === n.kind && prev.day === day) {
        prev.items.push(n);
      } else {
        groups.push({ taskId: n.taskId, kind: n.kind, day, items: [n] });
      }
    }
    return groups;
  }

  async function markNotifsRead(items) {
    const ids = items.filter((n) => !n.isRead).map((n) => n.id);
    if (!ids.length) return;
    await Promise.all(ids.map((id) => API.markRead(id)));
    for (const n of items) n.isRead = true;
    await refreshNotifications();
  }

  function notifPanelContent({ withTitle, onClose }) {
    const listBox = el('div.np-list');
    const toggleBtns = {};

    const drawList = () => {
      const source = notifFilter === 'unread'
        ? state.notifications.filter((n) => !n.isRead)
        : state.notifications;
      for (const [key, btn] of Object.entries(toggleBtns)) btn.setAttribute('aria-pressed', String(notifFilter === key));

      if (!source.length) {
        UI.mount(listBox, UI.empty(notifFilter === 'unread' ? 'אין התראות שלא נקראו' : 'אין התראות חדשות', UI.icon('bell')));
        return;
      }

      const nodes = [];
      let lastDay = null;
      for (const g of groupNotifs(source)) {
        if (g.day !== lastDay) {
          lastDay = g.day;
          nodes.push(el('div.np-day', { role: 'presentation', text: g.day }));
        }
        nodes.push(notifRow(g));
      }
      UI.mount(listBox, nodes);
    };

    const notifRow = (g) => {
      const n = g.items[0];                       // החדשה בקבוצה — היא שמוצגת
      const unread = g.items.some((x) => !x.isRead);
      const style = NOTIF_STYLE[n.kind] ?? NOTIF_STYLE.status_change;
      const count = g.items.length;

      const main = el('button.n-main', {
        type: 'button',
        onclick: async () => {
          onClose();
          if (n.taskId) TaskCardView.open(n.taskId);
          try { await markNotifsRead(g.items); } catch { /* יסומן בפתיחה הבאה */ }
        }
      }, [
        el('div.n-icon', { style: { background: style.bg, color: style.color } },
          [style.mask ? UI.icon(style.mask, { size: 15 }) : style.icon]),
        el('div.n-body', {}, [
          el('b', { text: n.title }),
          n.body ? el('div.n-text', { text: n.body }) : null,
          el('small', {}, [
            UI.relative(n.createdAt),
            count > 1 ? el('span.n-count', { text: `${count} עדכונים` }) : null
          ])
        ])
      ]);

      // כפתור נפרד ולא לחיצה על השורה: השורה פותחת את המשימה, וכאן רק מסמנים
      const readBtn = unread
        ? el('button.n-read', {
            type: 'button',
            title: 'סימון כנקרא',
            'aria-label': count > 1 ? `סימון ${count} עדכונים כנקראו` : 'סימון כנקרא',
            onclick: async (e) => {
              e.stopPropagation();
              readBtn.disabled = true;
              try {
                await markNotifsRead(g.items);
              } catch (err) {
                readBtn.disabled = false;
                UI.error(err);
              }
            }
          }, [el('span.n-dot', { 'aria-hidden': 'true' })])
        : null;

      return el(`div.notif${unread ? '.unread' : ''}`, {}, [main, readBtn]);
    };

    const segBtn = (key, label) => {
      toggleBtns[key] = el('button.np-seg-btn', {
        type: 'button',
        'aria-pressed': String(notifFilter === key),
        onclick: () => { notifFilter = key; drawList(); }
      }, [label]);
      return toggleBtns[key];
    };

    const markAll = el('button.btn.btn-sm', {
      type: 'button',
      onclick: async () => {
        markAll.disabled = true;
        try {
          await API.markRead(null);
          await refreshNotifications();
        } catch (err) { UI.error(err); }
        markAll.disabled = false;
      }
    }, ['סמן הכל כנקרא']);

    const head = el('div.np-head', {}, [
      withTitle ? el('h3', { text: 'התראות', style: { fontSize: '15px' } }) : null,
      el('div.spacer'),
      markAll,
      el('button.btn.btn-sm', {
        type: 'button',
        title: 'ניהול התראות — מה קופץ בפינת המסך',
        'aria-label': 'ניהול התראות',
        onclick: () => { onClose(); notifSettingsDialog(); }
      }, [UI.lineIcon('settings')]),
      // בשורה משלו, ברוחב מלא — לצד הכותרת והפעולות הוא דחק את ⚙ לשורה שבורה
      el('div.np-seg', { role: 'group', 'aria-label': 'אילו התראות להציג' }, [
        segBtn('unread', 'לא נקראו'),
        segBtn('all', 'הכול')
      ])
    ]);

    const desktopSlot = el('div');
    const drawDesktopRow = () => UI.mount(desktopSlot, desktopNotifRow(drawDesktopRow));

    // ציור מחדש כשהסקר מביא התראות חדשות, או אחרי סימון — בלי לסגור את המגירה
    const redraw = () => {
      markAll.style.display = state.unread ? '' : 'none';
      drawList();
    };
    drawDesktopRow();
    redraw();
    return { node: el('div.np-content', {}, [head, desktopSlot, listBox]), redraw };
  }

  function toggleNotifPanel(anchor) {
    if (notifPanel) { closeNotifPanel(); return; }

    // המגירה נפתחת באותה פינה ומציגה את אותן התראות — הכרטיסים המוקפצים מיותרים כאן
    UI.clearNotifyPops();

    if (isPhone()) {
      let ref = null;
      const content = notifPanelContent({ withTitle: false, onClose: () => ref?.close() });
      ref = UI.sheet({
        title: 'התראות',
        body: content.node,
        className: 'notif-sheet',
        snap: [0.62, 0.92],
        onClose: () => { if (notifPanel?.ref === ref) notifPanel = null; }
      });
      notifPanel = { ref, close: () => ref.close(), redraw: content.redraw };
      return;
    }

    let panel = null;
    const close = () => {
      if (!notifPanel || notifPanel.panel !== panel) return;
      notifPanel = null;
      panel.remove();
      anchor?.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey);
      // המיקוד חוזר לפעמון רק אם הוא היה בתוך המגירה — לא נגזול לחיצה במקום אחר
      if ((!document.activeElement || document.activeElement === document.body) && anchor?.isConnected) anchor.focus();
    };
    const content = notifPanelContent({ withTitle: true, onClose: close });
    panel = el('div.notif-panel#notif-panel', { role: 'dialog', 'aria-label': 'התראות', tabindex: '-1' }, [content.node]);

    const onOutside = (e) => {
      if (panel.contains(e.target) || anchor?.contains(e.target)) return;
      // חלון שנפתח מתוך המגירה, או טוסט "ביטול" — אינם לחיצה בחוץ
      if (e.target.closest?.('#modal-root, .toast-root')) return;
      close();
    };
    const onKey = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      // מחוץ למגירה ובתוך חלון אחר — ה-Escape שייך לחלון
      if (UI.openLayers().length) return;
      e.preventDefault();
      close();
      if (anchor?.isConnected) anchor.focus();
    };

    document.body.appendChild(panel);
    // ‎pointerdown‎ בשלב הלכידה — גם במגע, וגם כשרכיב אחר עוצר את הבעבוע
    document.addEventListener('pointerdown', onOutside, true);
    document.addEventListener('keydown', onKey);
    if (anchor) anchor.setAttribute('aria-expanded', 'true');
    notifPanel = { panel, close, redraw: content.redraw };
    panel.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------- חיפוש גלובלי

  /**
   * חיפוש כללי.
   *
   * מהתו הראשון ולא משניים, ובהשהיה קצרה — התוצאה צריכה להופיע תוך כדי
   * ההקלדה. ‎120‎ מילישניות ולא אפס: הקלדה מהירה של מילה בת שש אותיות הייתה
   * שולחת שש בקשות שכולן נזרקות מלבד האחרונה.
   *
   * כל שורה נושאת תיוג של סוג הפריט ואת המקום שבו נמצאה ההתאמה. בלי המקום,
   * משימה שצצה בגלל מילה שקבורה בתגובה נראית כתוצאה מוטעית.
   */
  const SEARCH_DEBOUNCE_MS = 120;

  /**
   * השוואה עברית סלחנית: בלי ניקוד וטעמים, בלי גרש וגרשיים (גם בכתיב
   * האנגלי שלהם), ואותיות סופיות כרגילות — "דוח", "דו״ח" ו"דו"ח" הם אותה
   * מילה, וכך גם "סיכום" שהוקלד עד "סיכו" (המ"ם עוד לא נעשתה סופית).
   */
  const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };
  const normSearch = (text) => String(text ?? '')
    .toLowerCase()
    .replace(/[֑-ׇ]/g, '')
    .replace(/[׳״'"`]/g, '')
    .replace(/[ךםןףץ]/g, (c) => FINALS[c])
    .replace(/\s+/g, ' ')
    .trim();

  /** האם כל אותיות ‎needle‎ מופיעות ב-‎hay‎ לפי הסדר — "לחמש" מוצא "לוח המשימות" */
  const isSubsequence = (needle, hay) => {
    let i = 0;
    for (const ch of hay) if (ch === needle[i]) i++;
    return i === needle.length;
  };

  /**
   * ניקוד התאמה לפעולה מקומית. התחלת השם גוברת על הכלה, השם גובר על מילת
   * מפתח, והתאמה מפוזרת (תת-רצף) היא המוצא האחרון — כך "דו" מעלה את
   * "דוחות" לפני "לוח המשימות", ו"משימה" את "משימה חדשה" לפני כל השאר.
   */
  function actionScore(q, action) {
    const title = normSearch(action.title);
    const keys = (action.keys ?? []).map(normSearch);
    if (title.startsWith(q)) return 100;
    if (title.includes(q)) return 80;
    if (keys.some((k) => k.startsWith(q))) return 70;
    if (keys.some((k) => k.includes(q))) return 60;
    const compact = q.replace(/ /g, '');
    if (compact.length > 1 && isSubsequence(compact, title.replace(/ /g, ''))) return 30;
    if (compact.length > 1 && keys.some((k) => isSubsequence(compact, k.replace(/ /g, '')))) return 20;
    return 0;
  }

  /**
   * פעולות ומעברים שהחיפוש מציע לפני תוצאות השרת — לב תפריט Ctrl+K.
   *
   * רק מה שהמשתמש רשאי לעשות בפועל: אותם תנאים שקובעים מה מופיע בתפריט
   * הצד ומה מופיע בסרגל העליון. פעולה שמוצעת כאן ונכשלת ב-403 גרועה
   * מפעולה שלא הוצעה.
   *
   * מסך "בקרת משימות" — רק למי שנפתח לו, כמו בתפריט הצד.
   */
  function paletteActions() {
    const route = (name, keys) => ({ kind: 'route', title: ROUTES[name].label, keys, run: () => navigate(name, {}) });
    const notifications = {
      kind: 'action', title: 'התראות', keys: ['פעמון', 'עדכונים', 'notifications'],
      run: () => toggleNotifPanel(document.querySelector('.topbar .notif-bell'))
    };

    if (isVendor()) return [route('vendor', ['משימות', 'שלי', 'בית', 'tasks']), notifications];
    return [
      may('create_task')
        ? { kind: 'action', title: 'משימה חדשה', keys: ['הוספה', 'יצירה', 'חדש', 'פתיחת משימה', 'new task', 'add'], run: () => BoardView.openTaskDialog() }
        : null,
      route('today', ['היום', 'מה להיום', 'יומי', 'today']),
      route('home', ['בית', 'המשימות שלי', 'דשבורד', 'ראשי', 'home']),
      // יומן — לכל העובדים, כמו בתפריט הצד
      route('calendar', ['יומן', 'פגישות', 'לוח שנה', 'calendar']),
      route('board', ['לוח', 'משימות', 'רשימה', 'בורד', 'board']),
      hasTracker() ? route('tracker', ['בקרה', 'בקרת משימות', 'תתי-משימות', 'משימות אב', 'tracker']) : null,
      may('view_vendor_boards') ? route('vendorBoards', ['ספקים', 'ספק', 'vendors']) : null,
      route('archive', ['ארכיון', 'שהושלמו', 'archive']),
      route('phonebook', ['אלפון', 'טלפונים', 'אנשי קשר', 'עובדים', 'phonebook', 'contacts']),
      may('view_reports') ? route('reports', ['דוח', 'דוחות', 'סטטיסטיקה', 'עומס', 'reports']) : null,
      // אותו תנאי בדיוק כמו פריט "ניהול המערכת" בתפריט הצד
      // ⚙ "הגדרות" — קודם ההגדרות של העובד עצמו (החשבון שלי). הגדרות המערכת — "ניהול" / "הגדרות מערכת" (15.11.26)
      { kind: 'action', title: '⚙ ההגדרות שלי', keys: ['הגדרות', 'ההגדרות שלי', 'החשבון שלי', 'פרופיל', 'העדפות', 'settings'], run: () => openMySettings() },
      may('manage_users') || may('manage_automations') || may('assign_task_to_vendor') || can('create_project')
        ? route('admin', ['ניהול', 'הגדרות מערכת', 'משתמשים', 'הרשאות', 'אוטומציות', 'admin', 'system settings'])
        : null,
      notifications
    ].filter(Boolean);
  }

  /** הפעולות שמתאימות לשאילתה, מהטובה לפחות טובה. בלי שאילתה — כולן, בסדר הקבוע */
  function matchActions(query) {
    const all = paletteActions();
    const q = normSearch(query);
    if (!q) return all;
    return all
      .map((a, i) => ({ a, i, score: actionScore(q, a) }))
      .filter((x) => x.score > 0)
      .sort((x, y) => y.score - x.score || x.i - y.i)
      .slice(0, 5)
      .map((x) => x.a);
  }

  // מופע החיפוש שבסרגל העליון — אליו מכוון Ctrl+K במחשב. מתחלף בכל בנייה של הסרגל
  let headerSearch = null;
  let searchSeq = 0;
  const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

  function globalSearch() {
    headerSearch = buildSearch();
    return headerSearch.node;
  }

  /**
   * חיפוש + תפריט פקודות. ‎inline‎ — הגרסה שבתוך חלון החיפוש בטלפון: התוצאות
   * זורמות מתחת לשדה ואינן רשימה נפתחת. ‎onPick‎ — נקרא אחרי בחירה, כדי
   * שהחלון ההוא ייסגר. שתי הגרסאות בונות את התוצאות באותו קוד.
   */
  function buildSearch({ inline = false, onPick = null } = {}) {
    const listId = `gs-list-${++searchSeq}`;
    const input = el('input', {
      type: 'search',
      role: 'combobox',
      'aria-expanded': 'false',
      'aria-autocomplete': 'list',
      'aria-controls': listId,
      'aria-keyshortcuts': IS_MAC ? 'Meta+K' : 'Control+K',
      'aria-label': 'חיפוש משימות ופרויקטים, ומעבר מהיר',
      autocomplete: 'off',
      placeholder: inline ? 'חיפוש, או שם של מסך או פעולה…' : 'חיפוש משימות ופרויקטים…'
    });
    const results = el(`div.search-results${inline ? '.is-inline' : ''}#${listId}`, {
      role: 'listbox', 'aria-label': 'תוצאות', style: { display: 'none' }
    });
    let timer = null;
    // מזהה הבקשה האחרונה: תשובה של הקלדה קודמת שהגיעה באיחור לא תדרוס את החדשה
    let seq = 0;
    /* השורות שעל המסך כרגע, לצורך ניווט במקלדת, והשורה המסומנת */
    let rows = [];
    let cursor = -1;
    /*
     * מצב "תפריט פקודות" — נפתח ב-Ctrl+K. רק בו מוצגות הפעולות גם כשהשדה
     * ריק; לחיצה רגילה בשדה החיפוש נשארת חיפוש, בלי רשימה שקופצת בפנים.
     * ‎returnTo‎ — מה היה ממוקד לפני Ctrl+K, כדי ש-Escape יחזיר אליו.
     */
    let palette = inline;
    let returnTo = null;
    // תוצאות השרת האחרונות: נשארות על המסך עד שהבאות מגיעות, במקום להבהב
    let lastServer = null;

    const show = () => {
      results.style.display = 'block';
      input.setAttribute('aria-expanded', 'true');
    };
    const hide = () => {
      // בגרסה שבחלון הרשימה היא התוכן עצמו — היא חוזרת לפעולות ולא נעלמת
      if (inline) { drawActionsOnly(); return; }
      results.style.display = 'none';
      input.setAttribute('aria-expanded', 'false');
      input.removeAttribute('aria-activedescendant');
      rows = [];
      cursor = -1;
      palette = false;
    };

    /**
     * סימון השורה הפעילה בניווט מקלדת.
     *
     * ‎scrollIntoView‎ עם ‎nearest‎ ולא ‎center‎: הרשימה נגללת בתוך תיבה, ומרכוז
     * היה מקפיץ אותה בכל חץ גם כשהשורה הבאה ממילא נראית.
     *
     * ‎aria-activedescendant‎ — המיקוד נשאר בשדה, ומחלקה בלבד אינה נשמעת
     * בקורא מסך: הוא צריך לדעת איזו אפשרות "עומדת" עכשיו.
     */
    const setCursor = (next) => {
      if (!rows.length) return;
      cursor = (next + rows.length) % rows.length;
      rows.forEach((node, i) => {
        node.classList.toggle('is-active', i === cursor);
        node.setAttribute('aria-selected', String(i === cursor));
      });
      input.setAttribute('aria-activedescendant', rows[cursor].id);
      rows[cursor].scrollIntoView({ block: 'nearest' });
    };

    /** הדגשת המילה שנמצאה בתוך הטקסט — כך רואים למה השורה הזו הוחזרה */
    const highlight = (text, q) => {
      const frag = document.createDocumentFragment();
      const src = String(text ?? '');
      const lower = src.toLowerCase();
      const needle = q.toLowerCase();
      let from = 0;
      for (;;) {
        const at = needle ? lower.indexOf(needle, from) : -1;
        if (at === -1) break;
        if (at > from) frag.appendChild(document.createTextNode(src.slice(from, at)));
        frag.appendChild(el('mark', { text: src.slice(at, at + needle.length) }));
        from = at + needle.length;
      }
      frag.appendChild(document.createTextNode(src.slice(from)));
      return frag;
    };

    const reset = () => {
      clearTimeout(timer);
      seq++;                 // תשובה שעוד בדרך לא תפתח מחדש רשימה שנסגרה
      input.value = '';
      lastServer = null;
      returnTo = null;
      hide();
    };

    /** פתיחת פריט — פרויקט פותח את הלוח שלו, משימה פותחת את הכרטיס */
    const openItem = (item) => {
      reset();
      onPick?.();
      if (item.type === 'project') navigate('board', { projectId: item.id });
      else TaskCardView.open(item.id);
    };

    const runAction = (action) => {
      reset();
      if (!inline) input.blur();
      onPick?.();
      action.run();
    };

    const addRow = (node) => {
      node.id = `${listId}-opt-${rows.length}`;
      node.setAttribute('aria-selected', 'false');
      rows.push(node);
      results.appendChild(node);
    };

    // ‎tabindex=-1‎: המיקוד נשאר בשדה והחצים מנווטים; Tab אינו עובר דרך כל שורה
    const row = (item, q) => el(`button.sr-item${item.archived ? '.is-archived' : ''}`, {
      type: 'button',
      role: 'option',
      tabindex: '-1',
      onclick: () => openItem(item)
    }, [
      el(`span.sr-tag.sr-${item.type}`, { text: item.type === 'project' ? 'פרויקט' : 'משימה' }),
      el('div.sr-body', {}, [
        el('div.sr-title', {}, [highlight(item.title, q)]),
        el('div.sr-meta', {}, [
          item.matchIn ? el('span.sr-where', { text: item.matchIn }) : null,
          item.subtitle ? el('span', { text: item.subtitle }) : null
        ])
      ])
    ]);

    const actionRow = (action) => el('button.sr-item.sr-action-item', {
      type: 'button',
      role: 'option',
      tabindex: '-1',
      onclick: () => runAction(action)
    }, [
      el(`span.sr-tag.sr-${action.kind}`, { text: action.kind === 'route' ? 'מעבר' : 'פעולה' }),
      el('div.sr-body', {}, [el('div.sr-title', { text: action.title })])
    ]);

    const drawActions = (acts) => {
      if (!acts.length) return;
      results.appendChild(el('div.sr-group', { role: 'presentation', text: 'פעולות ומעבר' }));
      acts.forEach((a) => addRow(actionRow(a)));
    };

    /** רק הפעולות — Ctrl+K עם שדה ריק */
    function drawActionsOnly() {
      UI.clear(results);
      rows = [];
      cursor = -1;
      input.removeAttribute('aria-activedescendant');
      drawActions(matchActions(''));
      if (rows.length) setCursor(0);
      show();
    }

    /**
     * ציור התוצאות, מקובצות לפי סוג.
     *
     * כותרות "פרויקטים" ו"משימות" ולא רשימה אחת מעורבת: השאלה הראשונה של
     * מי שמחפש היא איזה סוג פריט מצא, והתיוג שעל כל שורה עונה עליה רק
     * אחרי שקוראים אותה. הקיבוץ עונה עליה במבט.
     *
     * הפעולות המקומיות קודמות לכולן: הן מחושבות כאן בלי רשת ולכן מופיעות
     * מיד, ומי שהקליד "דוחות" רוצה כמעט תמיד את המסך ולא משימה ששמה מכיל
     * את המילה. ‎pending‎ — תוצאות השרת עוד בדרך.
     */
    const draw = (items, data, q, { pending = false } = {}) => {
      UI.clear(results);
      rows = [];
      cursor = -1;
      input.removeAttribute('aria-activedescendant');

      const acts = matchActions(q);
      drawActions(acts);

      // בחתך הרחב נאמר זאת במפורש — אחרת לא ברור למה הופיעו פתאום פריטים זרים
      if (data?.scope === 'all') {
        results.appendChild(el('div.sr-scope', { text: 'תוצאות מכל הארגון' }));
      }

      /*
       * אין תוצאות בחתך "שלי" — אבל יש מחוצה לו. זה המצב שבו דווקא *חייבים*
       * להציע את ההרחבה: הודעת "לא נמצא" לבדה הייתה אומרת למשתמש שהדבר אינו
       * קיים, בזמן שהוא קיים ורק אינו שלו.
       *
       * מצב "מחפש" מוצג לפני תשובת השרת. בלעדיו רשת איטית נראית כחיפוש
       * שאינו פעיל, והמשתמש מקליד שוב את אותה מילה במקום להמתין.
       */
      if (pending && !items.length) {
        results.appendChild(el('div.sr-empty', { text: `מחפש "${q}"…` }));
      } else if (!items.length) {
        results.appendChild(el('div.sr-empty', {
          text: data?.othersCount > 0
            ? `לא נמצא "${q}" במשימות ובפרויקטים שלך`
            : `לא נמצא איזכור ל"${q}" במשימות ובפרויקטים`
        }));
      }

      const groups = [
        ['project', 'פרויקטים'],
        ['task', 'משימות']
      ];
      for (const [type, label] of groups) {
        const list = items.filter((x) => x.type === type);
        if (!list.length) continue;
        results.appendChild(el('div.sr-group', { role: 'presentation', text: `${label} · ${list.length}` }));
        for (const item of list) addRow(row(item, data?.query ?? q));
      }

      // כשיש יותר ממה שמוצג — נאמר, ולא נשתוק
      if (data && data.total > items.length) {
        results.appendChild(el('div.sr-more', {
          text: `מוצגות ${items.length} מתוך ${data.total} — כדאי לצמצם את החיפוש`
        }));
      }

      /*
       * התאמות שמחוץ לחתך "שלי" נספרות ומוצעות, ולא נמחקות בשקט. מי שמחפש
       * משהו שהוא יודע שקיים במחלקה אחרת היה מקבל "לא נמצא" ומסיק שהחיפוש
       * שבור — וזה גרוע יותר מרשימה מעורבבת.
       */
      if (data?.othersCount > 0) {
        addRow(el('button.sr-widen', {
          type: 'button',
          role: 'option',
          tabindex: '-1',
          onclick: () => runSearch({ scope: 'all', now: true })
        }, [`עוד ${data.othersCount} בכל הארגון`]));
      }
      // השורה הראשונה מסומנת מיד, כדי ש-Enter יפתח אותה בלי חץ מקדים
      if (rows.length) setCursor(0);
      show();
    };

    /*
     * ‎scope‎ אינו נדבק: כל הקלדה חדשה חוזרת לחתך "שלי". מי שפתח פעם אחת את
     * החיפוש לכל הארגון לא ביקש בכך שכל חיפוש הבא יהיה רחב.
     * ‎now‎ מדלג על ההשהיה — לחיצה על "עוד בכל הארגון" היא כוונה מפורשת
     * ואין סיבה להמתין אחריה.
     */
    const runSearch = ({ scope = '', now = false } = {}) => {
      clearTimeout(timer);
      const q = input.value.trim();
      const mine = ++seq;
      if (!q) {
        lastServer = null;
        return palette ? drawActionsOnly() : hide();
      }

      // הפעולות המקומיות מיד, ותוצאות השרת הקודמות עד שהחדשות מגיעות
      draw(lastServer?.items ?? [], lastServer?.data ?? null, q, { pending: true });

      timer = setTimeout(async () => {
        try {
          const data = await API.search(q, scope);
          if (mine !== seq) return;      // הקלדה חדשה עקפה את הבקשה הזו

          /*
           * ‎?? []‎ ולא ‎data.results‎ ישירות: תשובה בצורה שאינה מוכרת אינה
           * מפילה כאן חריגה שתיבלע. זה מה שקרה בפועל כשלקוח מגרסה קודמת
           * פגש שרת מעודכן — התשובה הגיעה, המבנה השתנה, וההצגה נשברה בשקט
           * בלי שדבר על המסך רמז שהחיפוש בכלל רץ.
           */
          const items = Array.isArray(data?.results) ? data.results : [];
          lastServer = { items, data };
          // גם רשימה ריקה עוברת דרך ‎draw‎: שם יושבת ההצעה להרחיב לכל הארגון,
          // והיא נחוצה בדיוק כשאין תוצאות בחתך שלי
          draw(items, data, q);
        } catch (err) {
          /*
           * כשל נאמר ואינו נבלע. חיפוש שאינו מציג דבר נראה למשתמש כחיפוש
           * שאינו פעיל, והוא מנסה שוב ושוב באותה מילה — אין שום דבר על
           * המסך שיאמר לו שהבקשה נשלחה ונכשלה. הפעולות המקומיות נשארות.
           */
          if (mine !== seq) return;
          lastServer = null;
          draw([], null, q, { pending: true });
          results.querySelector('.sr-empty')?.remove();
          results.appendChild(el('div.sr-empty', {
            text: `החיפוש נכשל: ${err?.message ?? 'שגיאה לא ידועה'}`
          }));
          show();
        }
      }, now ? 0 : SEARCH_DEBOUNCE_MS);
    };

    input.addEventListener('input', () => runSearch());
    // חזרה לשדה שכבר יש בו טקסט פותחת מחדש את התוצאות במקום להשאיר שדה מת
    input.addEventListener('focus', () => { if (input.value.trim() && !rows.length) runSearch(); });

    /**
     * מקלדת: Enter פותח, חצים מנווטים, Escape סוגר.
     *
     * Enter הוא העיקר כאן — עד כה הוא לא עשה דבר. מי שהקליד מילה והקיש
     * Enter, כמו בכל שדה חיפוש, קיבל מסך שאינו מגיב והסיק שהחיפוש אינו
     * עובד. השורה הראשונה מסומנת מראש, ולכן Enter פותח את ההתאמה הטובה
     * ביותר בלי צורך בחץ מקדים.
     */
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        // בחלון החיפוש בטלפון — Escape שייך לחלון, והוא שסוגר
        if (inline) return;
        const back = returnTo;
        reset();
        // מי שהגיע ב-Ctrl+K חוזר למקום שבו היה, ולא נשאר תקוע בשדה
        if (back?.isConnected && back !== document.body) back.focus({ preventScroll: true });
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (!rows.length) return;
        e.preventDefault();
        setCursor(cursor + (e.key === 'ArrowDown' ? 1 : -1));
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        // Enter לפני שהתוצאות הגיעו מריץ את החיפוש מיד, בלי להמתין להשהיה
        if (!rows.length) return runSearch({ now: true });
        rows[Math.max(0, cursor)].click();
      }
    });

    // הזכוכית ממקדת את השדה — היא נראית כלחיצה, וכדאי שתהיה כזו
    // הזכוכית עצמה מצוירת ברקע השדה (ראה "קרן אור" בגיליון) — כאן רק משטח הלחיצה
    const icon = el('span.icon', { title: 'חיפוש', 'aria-hidden': 'true', onclick: () => input.focus() });
    // רמז לקיצור — רק במחשב, ונעלם כשמקלידים או כשהשדה ממוקד (ב-CSS)
    const kbd = inline ? null : el('kbd.gs-kbd', { 'aria-hidden': 'true', text: IS_MAC ? '⌘K' : 'Ctrl K' });

    /*
     * ✨ שאל את אשל — כפתור נפרד ליד החיפוש, לא חלק ממנו: החיפוש מוצא משימות
     * ופרויקטים, ו"שאל את אשל" עונה על שאלה (מיילים, סוכנים, ידע ארגוני)
     * בחלון משלו. רק בסרגל העליון; בטלפון — כפתור ✨ משלו בסרגל.
     */
    const askBtn = inline || isVendor() ? null : el('button.gs-ask', {
      type: 'button',
      title: 'שאלה חופשית — תשובה מהמיילים, מסוכני המחלקות ומהידע הארגוני',
      onclick: () => { hide?.(); AskView.open(); }
    }, [UI.lineIcon('sparkles'), 'שאל את אשל']);

    const field = el('div.gs-field', {}, [input, icon, kbd, results]);
    const wrap = el(`div.global-search${inline ? '.is-inline' : ''}${askBtn ? '.has-ask' : ''}`, {}, [field, askBtn]);

    /*
     * סגירה בלחיצה בחוץ. המאזין מסיר את עצמו כשהשדה כבר אינו במסמך: הסרגל
     * העליון נבנה מחדש בכל ‎render()‎, ועד כה כל בנייה הוסיפה מאזין שלא הוסר
     * לעולם — אחרי יום עבודה כל לחיצה במסמך הריצה עשרות סוגרים של שדות מתים.
     */
    const onOutsideDown = (e) => {
      if (!wrap.isConnected) { document.removeEventListener('mousedown', onOutsideDown); return; }
      if (!inline && !wrap.contains(e.target)) hide();
    };
    document.addEventListener('mousedown', onOutsideDown);

    /** Ctrl+K: מיקוד השדה ופתיחת הפעולות, גם כשהוא ריק */
    const openPalette = () => {
      if (document.activeElement !== input) returnTo = document.activeElement;
      palette = true;
      input.focus();
      input.select();
      if (input.value.trim()) runSearch({ now: true });
      else drawActionsOnly();
    };

    if (inline) drawActionsOnly();
    return { node: wrap, input, openPalette };
  }

  /**
   * חיפוש ופעולות בטלפון — חלון מלא ולא רשימה נפתחת: בסרגל העליון של
   * הטלפון אין מקום לשדה, והמקלדת הווירטואלית ממילא תופסת חצי מסך.
   */
  function openSearchOverlay() {
    let m = null;
    const search = buildSearch({ inline: true, onPick: () => m?.close() });
    m = UI.modal({ title: 'חיפוש ומעבר מהיר', body: search.node, size: 'palette' });
  }

  /**
   * Ctrl+K (⌘K במק) — מכל מקום שאינו שדה כתיבה.
   *
   * ‎e.code‎ ולא ‎e.key‎: במקלדת עברית ‎e.key‎ הוא "ל", והקיצור היה עובד
   * רק למי שבמקרה כתב באנגלית.
   *
   * בתוך שדה אחר — לא נוגעים: שם המקש שייך לעורך. ומעל חלון פתוח — לא
   * נפתח חיפוש שיישב מאחוריו; פאנל צד של משימה, שאינו חוסם, נסגר לטובתו.
   */
  document.addEventListener('keydown', (e) => {
    if (e.code !== 'KeyK' || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    if (!state.actor || e.defaultPrevented) return;
    const t = e.target;
    const inSearch = !!t?.closest?.('.global-search');
    const editing = !inSearch && (t?.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t?.tagName));
    if (editing) return;
    const open = UI.openLayers();
    if (open.some((l) => !l.side)) return;
    e.preventDefault();
    open.forEach((l) => l.close());
    closeNotifPanel();
    if (isPhone() || !headerSearch?.node.isConnected) openSearchOverlay();
    else headerSearch.openPalette();
  });

  // ------------------------------------------------------------- תצוגה

  /**
   * כפתור נעיצת פרויקט, יושב בתוך שורת הניווט של הפרויקט.
   * השורה עצמה היא כפתור שמנווט ללוח, ולכן חייבים לעצור את בעבוע האירוע —
   * אחרת כל נעיצה הייתה גם מחליפה מסך תחת ידיו של המשתמש.
   */
  async function togglePin(p) {
    try {
      await API.pinProject(p.id, !p.pinned);
      await reloadReference();
      // רק המסגרת: הנעיצה משנה את סדר התפריט ולא את תוכן המסך, ו-‎render()‎
      // מלא היה בונה מחדש גם את המסך שמתחת ומאבד גלילה ומיקוד בלי סיבה
      refreshChrome();
      return true;
    } catch (err) {
      UI.error(err);
      return false;
    }
  }

  function pinButton(p) {
    const btn = el(`button.nav-pin${p.pinned ? '.is-pinned' : ''}`, {
      type: 'button',
      title: p.pinned ? 'שחרור הנעיצה' : 'נעיצה לראש הרשימה'
    }, [UI.icon('pin')]);

    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      e.preventDefault();
      btn.disabled = true; // לחיצה כפולה בזמן הבקשה הייתה שולחת נעיצה וביטול זה אחר זה
      if (!await togglePin(p)) btn.disabled = false;
    });
    return btn;
  }

  const LONG_PRESS_MS = 500;
  const LONG_PRESS_SLOP = 10; // פיקסלים — מעבר לזה זו גלילה, לא לחיצה ארוכה

  /**
   * לחיצה ארוכה על שורת פרויקט — זו ההקלקה הימנית, במחווה של מסך מגע. אין
   * כפתור נוסף בשורה: התפריט נפתח מהשורה עצמה, כמו במחשב.
   *
   * ‎contextmenu‎ אינו מחליף אותה: בדפדפני מגע הוא אינו נורה באופן אחיד, וה-CSS
   * שמשתיק את בועת ההעתקה של iOS הוא גם זה שמונע ממנו להיירות.
   *
   * שלוש מלכודות שחייבות טיפול, אחרת התוצאה גרועה מכלום:
   *  · המגירה נגללת. בלי סף תזוזה וביטול ב-‎touchcancel‎ (שאותו iOS שולח
   *    כשהוא לוקח את המחווה לגלילה) כל גלילה הייתה פותחת את התפריט.
   *  · בשחרור האצבע הדפדפן מסנתז לחיצה, והיא הייתה מנווטת ללוח הפרויקט
   *    מתחת לתפריט שזה עתה נפתח. נבלעת בדיוק אחת, בשלב הלכידה.
   *  · כפתורי הנעיצה והפעולות יושבים בתוך השורה; לחיצה ארוכה עליהם אינה
   *    לחיצה ארוכה על השורה.
   */
  function attachLongPress(node, p) {
    let timer = null;
    let sx = 0, sy = 0;

    const cancel = () => { clearTimeout(timer); timer = null; };

    node.addEventListener('touchstart', (e) => {
      if (e.touches.length !== 1) return cancel();
      if (e.target.closest('.nav-pin')) return; // לכפתור הנעיצה יש פעולה משלו
      sx = e.touches[0].clientX;
      sy = e.touches[0].clientY;
      timer = setTimeout(() => {
        timer = null;
        navigator.vibrate?.(10); // נכשל בשקט היכן שאינו נתמך, ובראשם iOS
        openProjectMenu(p, null, node);
        killNextClick();
      }, LONG_PRESS_MS);
    }, { passive: true });

    node.addEventListener('touchmove', (e) => {
      if (!timer) return;
      const t = e.touches[0];
      if (Math.hypot(t.clientX - sx, t.clientY - sy) > LONG_PRESS_SLOP) cancel();
    }, { passive: true });

    node.addEventListener('touchend', cancel);
    node.addEventListener('touchcancel', cancel);
  }

  /**
   * בליעת הלחיצה המסונתזת שתגיע בשחרור האצבע.
   *
   * הפוגה קצובה ולא ‎once‎ לבדו: כשהמחווה מסתיימת בלי לחיצה מסונתזת — וזה
   * קורה ב-iOS אחרי גלילה או בועת העתקה — מאזין ‎once‎ שנשאר דרוך היה בולע
   * את הלחיצה האמיתית *הבאה* של המשתמש, בכל מקום במערכת.
   */
  function killNextClick() {
    const kill = (e) => { e.stopPropagation(); e.preventDefault(); };
    document.addEventListener('click', kill, { capture: true, once: true });
    setTimeout(() => document.removeEventListener('click', kill, true), 700);
  }

  /**
   * תפריט הפעולות של פרויקט, בהקלקה ימנית על שורתו בתפריט הצד.
   *
   * מוצגות רק הפעולות שהמשתמש רשאי לבצע בפועל: ‎canEdit‎ ו-‎canDelete‎ מחושבים
   * בשרת לפי אותם כללים שנאכפים ב-API, ופעולה אסורה פשוט אינה בתפריט — במקום
   * להופיע ולהיכשל ב-403 אחרי שהמשתמש כבר אישר אותה. הנעיצה אישית ואינה
   * נוגעת בפרויקט עצמו, ולכן היא פתוחה לכל מי שרואה אותו.
   *
   * האירוע ‎contextmenu‎ נורה גם ממקש התפריט ומ-Shift+F10, ולכן התפריט נגיש
   * גם מהמקלדת; כשאין מיקום עכבר הוא נצמד לשורה עצמה.
   *
   * בטלפון אותן פעולות בדיוק, במגירה תחתונה — ראה את בניית ‎shell‎ למטה.
   */
  // הסוגר של התפריט הפתוח, אם יש אחד. מחזיק אותו כדי שאפשר יהיה לסגור
  // אותו *כראוי* — עם המאזינים — מפתיחה חדשה או ממעבר בין פריסות
  let closeProjectMenu = null;

  function openProjectMenu(p, ev, anchor) {
    /*
     * סגירה דרך ‎close()‎ של המופע הקודם ולא ‎remove()‎ על הצומת: הסרת הצומת
     * לבדה משאירה את מאזיני ה-document של אותו מופע רשומים לנצח, וכל פתיחה
     * נוספת מוסיפה עוד זוג. אחרי כמה פתיחות כל לחיצה במסמך מריצה שרשרת של
     * סוגרים מתים.
     */
    closeProjectMenu?.();

    const phone = isPhone();

    // המגירה התחתונה בטלפון — ‎UI.sheet‎ מחזיר אותה, ובמחשב היא נשארת ‎null‎
    let sheetRef = null;
    let closed = false;
    /*
     * מסלול סגירה אחד לשתי הפריסות. בטלפון ‎UI.sheet‎ סוגר גם מעצמו — גרירה
     * למטה, Escape, נגיעה ברקע — ומשם הוא קורא ל-‎close‎ דרך ‎onClose‎;
     * הדגל מונע סגירה כפולה כשהסגירה התחילה כאן.
     */
    const close = () => {
      if (closed) return;
      closed = true;
      if (closeProjectMenu === close) closeProjectMenu = null;
      if (sheetRef) {
        // המגירה מחזירה את המיקוד בעצמה, למה שהיה ממוקד כשנפתחה
        sheetRef.close();
        return;
      }
      shell.remove();
      document.removeEventListener('mousedown', onOutside);
      document.removeEventListener('keydown', onKey);
      // ‎focus()‎ על צומת שנותק הוא no-op שקט, ולכן רק כשהשורה עדיין במסמך
      if (anchor.isConnected) anchor.focus();
    };
    /*
     * כל פעולה סוגרת קודם ורק אז פועלת — דיאלוג שנפתח מאחורי תפריט פתוח.
     *
     * ‎modal‎ מבדיל בין שני סוגי פעולות, ורק בטלפון: פעולה שפותחת חלון מלא
     * מסך סוגרת גם את המגירה, אחרת היא נשארת פתוחה מתחתיו כשכבה שלישית
     * שאי אפשר לראות ואי אפשר לסגור. לעומת זאת נעיצה ושינוי צבע משנים את
     * השורה במקום — והמגירה נשארת פתוחה כדי שאפשר יהיה לראות את התוצאה
     * ולהמשיך לפרויקט הבא.
     */
    const act = (fn, { modal = false } = {}) => () => {
      close();
      if (phone && modal) closeDrawer();
      fn();
    };

    const swatch = (c) => el('button.proj-swatch', {
      type: 'button',
      title: c,
      style: { background: c },
      'aria-label': `צביעת הפרויקט ב-${c}`,
      onclick: act(async () => {
        try {
          await API.updateProject(p.id, { color: c });
          await reloadReference();
          refreshChrome();
          // הצבע מסמן גם את שורות המשימות של הפרויקט, לא רק את הנקודה בתפריט
          await refreshView();
        } catch (err) { UI.error(err); }
      })
    }, p.colorChosen === c ? ['✓'] : []);

    // תוכן אחד לשני המקרים — מה שמשתנה בין מחשב לטלפון הוא המעטפת, לא הפעולות
    const items = [
      may('create_task')
        ? el('button.track-opt', {
            onclick: act(() => BoardView.openTaskDialog(null, { projectId: p.id }), { modal: true })
          }, ['＋ משימה חדשה בפרויקט'])
        : null,
      p.canEdit
        ? el('button.track-opt', {
            onclick: act(() => BoardView.openProjectDialog(p), { modal: true })
          }, ['✎ עריכת פרויקט'])
        : null,
      el('button.track-opt', { onclick: act(() => togglePin(p)) },
        [p.pinned ? '📌 שחרור הנעיצה' : '📌 נעיצה לראש הרשימה']),
      p.canEdit
        ? el('div.proj-pop-colors', { role: 'group', 'aria-label': 'צבע הפרויקט' }, [
            el('span.proj-pop-label', { text: 'צבע' }),
            ...UI.PROJECT_COLORS.map(swatch)
          ])
        : null,
      p.canDelete
        ? el('button.track-opt.is-danger', {
            onclick: act(() => BoardView.deleteProjectFlow(p), { modal: true })
          }, ['🗑 מחיקת פרויקט'])
        : null
    ];

    /*
     * בטלפון — מגירה תחתונה, ולא תפריט ממוקם.
     *
     * תפריט של 232 פיקסלים שנפתח שמאלה מנקודת נגיעה בתוך מגירה שצמודה לימין
     * נדחק אל הקצה הנגדי של המסך ומתנתק מהשורה שפתחה אותו. מלבד זאת ‎60vh‎
     * ו-‎window.innerHeight‎ מודדים בנייד את החלון בלי שורת הכתובת.
     *
     * ‎UI.sheet‎ פותר את כל השאר: הרקע המלא בולע את הנגיעה ואין צורך במאזין
     * על ה-document — שבמגע ממילא לא עבד, כי ה-‎mousedown‎ המסונתז מגיע רק
     * כשהאצבע מתרוממת וסגר את המגירה ברגע השחרור — וגם ההשהיה לפני שהרקע
     * נעשה לחיץ, נגד הלחיצה המסונתזת של הנגיעה שפתחה, נמצאת שם.
     */
    if (phone) {
      sheetRef = UI.sheet({
        title: p.name,
        label: `פעולות בפרויקט ${p.name}`,
        className: 'proj-sheet',
        snap: [0.9],
        body: el('div.proj-sheet-items', {}, [
          ...items,
          el('button.track-opt.is-cancel', { onclick: () => close() }, ['ביטול'])
        ]),
        onClose: close
      });
      closeProjectMenu = close;
      return;
    }

    const shell = el('div.track-pop.proj-pop', { role: 'menu' }, [
      el('div.proj-pop-head', { text: p.name, title: p.name }),
      ...items
    ]);
    document.body.appendChild(shell);

    /*
     * RTL: תפריט הקשר נפתח שמאלה מנקודת הלחיצה, כמו בכל יישום בעברית. בלי
     * זה הוא היה נפתח מהתפריט לתוך התוכן ומכסה אותו.
     */
    const rect = anchor.getBoundingClientRect();
    const px = ev?.clientX || rect.left;
    const py = ev?.clientY || rect.bottom;
    const w = shell.offsetWidth;
    shell.style.left = `${Math.max(8, Math.min(px - w, window.innerWidth - w - 8))}px`;
    shell.style.top = `${Math.max(8, Math.min(py + 2, window.innerHeight - shell.offsetHeight - 8))}px`;

    const onOutside = (e) => { if (!shell.contains(e.target)) close(); };
    const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } };
    setTimeout(() => document.addEventListener('mousedown', onOutside), 0);
    document.addEventListener('keydown', onKey);
    closeProjectMenu = close;
    shell.querySelector('button')?.focus();
  }

  /**
   * סדר הפרויקטים בתפריט, כפי שהמשתמש סידר אותם בגרירה.
   *
   * העדפה אישית ולא הגדרה של הפרויקט: לכל אחד סדר עבודה משלו, ומי שגורר את
   * "רכבים" לראש הרשימה אינו מחליט זאת בשביל כל החברה. נשמר בשרת כמו שאר
   * העדפות התצוגה, ולכן הסדר זהה במחשב ובטלפון.
   *
   * נשמרים מזהים בלבד, וכל מה שאינו ברשימה נופל לסופה בסדר המקורי — כך
   * פרויקט חדש אינו נעלם ואינו קופץ לראש, ופרויקט שנמחק אינו משאיר חור.
   */
  function orderProjects(list) {
    const saved = getPref('projectOrder');
    const rank = new Map((Array.isArray(saved) ? saved : []).map((id, i) => [Number(id), i]));
    const at = (p) => (rank.has(p.id) ? rank.get(p.id) : Number.MAX_SAFE_INTEGER);
    // סדר מקורי כשובר שוויון — ‎sort‎ יציב, ולכן די בהשוואת הדירוג
    const ordered = rank.size ? [...list].sort((a, b) => at(a) - at(b)) : [...list];

    /*
     * תת-פרויקט יושב מתחת לאב שלו, ולא במקומו לפי הסדר הכללי. בלי זה גרירה
     * אחת הייתה מפזרת את חלקי הפרויקט על כל התפריט, וההיררכיה שנראית בהזחה
     * הייתה משקרת.
     *
     * תת-פרויקט שהאב שלו אינו ברשימה (מחוץ לחתך, או שהושלם) מוצג כפריט
     * עצמאי — עדיף מלהיעלם.
     */
    const byId = new Map(ordered.map((p) => [p.id, p]));
    const children = new Map();
    for (const p of ordered) {
      if (p.parentProjectId && byId.has(p.parentProjectId)) {
        if (!children.has(p.parentProjectId)) children.set(p.parentProjectId, []);
        children.get(p.parentProjectId).push(p);
      }
    }
    const out = [];
    for (const p of ordered) {
      if (p.parentProjectId && byId.has(p.parentProjectId)) continue;   // ייכנס עם האב
      out.push(p);
      for (const child of children.get(p.id) ?? []) out.push(child);
    }
    return out;
  }

  /**
   * גרירת שורות בתוך קבוצה אחת. HTML5 drag-and-drop ולא מצביע גולמי: הוא נותן
   * בחינם את סמן הגרירה, את התמונה הנגררת ואת התנהגות הגלילה בקצה הרשימה.
   *
   * הגרירה מוגבלת לקבוצה — נעוצים בין נעוצים, שאר בין שאר. משיכת פרויקט לא
   * נעוץ מעל נעוץ הייתה מבטלת בשקט את משמעות הנעיצה ("לראש הרשימה"), וזה
   * מבלבל יותר ממה שהוא פותר.
   */
  function makeReorderable(entries, onOrder) {
    if (entries.length < 2) return;
    /*
     * לא בטלפון. אין כאן שום מימוש למגע — רק ‎dragstart/dragover/drop‎ — ולכן
     * ‎draggable‎ לא קנה שם דבר מלכתחילה, אבל כן גזל: בדפדפני מגע לחיצה ארוכה
     * על אלמנט ‎draggable‎ מתחילה גרירה מקורית ובולעת את המחווה, כלומר היא
     * הייתה מתחרה בדיוק בלחיצה הארוכה שפותחת את תפריט הפעולות.
     */
    if (isPhone()) return;
    let dragged = null;

    for (const { p, node } of entries) {
      node.draggable = true;
      node.classList.add('nav-draggable');

      node.addEventListener('dragstart', (e) => {
        dragged = { p, node };
        node.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        // נדרש ב-Firefox, שאינו מתחיל גרירה בלי מטען
        e.dataTransfer.setData('text/plain', String(p.id));
      });

      node.addEventListener('dragend', () => {
        node.classList.remove('dragging');
        for (const x of entries) x.node.classList.remove('drop-before', 'drop-after');
        dragged = null;
      });

      node.addEventListener('dragover', (e) => {
        if (!dragged || dragged.node === node) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        // חצי עליון = לפני, חצי תחתון = אחרי. סימון ויזואלי לאן זה ייפול
        const box = node.getBoundingClientRect();
        const after = e.clientY > box.top + box.height / 2;
        node.classList.toggle('drop-before', !after);
        node.classList.toggle('drop-after', after);
      });

      node.addEventListener('dragleave', () => {
        node.classList.remove('drop-before', 'drop-after');
      });

      node.addEventListener('drop', (e) => {
        if (!dragged || dragged.node === node) return;
        e.preventDefault();
        const box = node.getBoundingClientRect();
        const after = e.clientY > box.top + box.height / 2;

        const ids = entries.map((x) => x.p.id).filter((id) => id !== dragged.p.id);
        const target = ids.indexOf(p.id);
        ids.splice(after ? target + 1 : target, 0, dragged.p.id);
        onOrder(ids);
      });
    }
  }

  function sidebar() {
    const items = [];

    /**
     * נעיצה. הכפתור בראש התפריט ולא בהגדרות: זו החלטה שמשנים תוך עבודה,
     * לפי מה שעושים כרגע, ולא פעם אחת בחיים.
     */
    const pinned = sidebarPinned();
    /*
     * ‎aria-label‎ על כל פריט ניווט, ולא רק ‎title‎: ברצועה המכווצת התווית
     * מוסתרת ב-‎display: none‎, וטקסט מוסתר כך אינו נספר בשם הנגיש — קורא
     * מסך שמע "כפתור" בלי לדעת לאן. ‎title‎ נשאר בשביל הריחוף בעכבר.
     */
    items.push(el('button.nav-item.nav-pin-toggle', {
      'aria-label': pinned ? 'כיווץ התפריט' : 'נעיצת התפריט',
      title: pinned ? 'שחרור הנעיצה — התפריט יתכנס לרצועת אייקונים' : 'נעיצת התפריט פתוח',
      onclick: () => {
        localStorage.setItem(SIDEBAR_PIN_KEY, pinned ? '0' : '1');
        refreshChrome();
      }
    }, [
      el('span.ico', {}, [UI.lineIcon(pinned ? 'panel-unpin' : 'panel-pin')]),
      el('span', { text: pinned ? 'כיווץ התפריט' : 'נעיצת התפריט' })
    ]));
    const add = (name, params, extra = {}) => {
      const route = ROUTES[name];
      const label = extra.label ?? route.label;
      items.push(el(`button.nav-item${state.route.name === name && !extra.matchParam ? '.active' : ''}`, {
        'aria-label': extra.count ? `${label} (${extra.count})` : label,
        title: label,
        'aria-current': state.route.name === name && !extra.matchParam ? 'page' : null,
        onclick: () => navigate(name, params ?? {})
      }, [
        el('span.ico', {}, [extra.icon ? extra.icon : UI.icon(route.icon)]),
        el('span', { text: label }),
        extra.count !== undefined ? el('span.count', { text: String(extra.count) }) : null
      ]));
    };

    if (isVendor()) {
      add('vendor');
      return el(`aside.sidebar#sidebar${sidebarPinned() ? '.pinned' : ''}`, {}, [...items, UI.companyLogo('in-sidebar')]);
    }

    add('today', {}, { icon: UI.lineIcon('sun'), count: state.todayCount || undefined });
    add('home');
    // יומן — לכל העובדים: היומן שלי. מזכירות — גם היומנים ששותפו איתן ו"מחכות לקביעה"
    add('calendar', {}, { icon: UI.lineIcon('calendar') });
    // 🗂 משימון פריוריטי — מסך נפרד (‎/priority‎), למי שמורשה בו
    if (state.actor?.priority) {
      items.push(el('a.nav-item', { href: '/priority', 'aria-label': 'משימון פריוריטי', title: 'משימון פריוריטי — מסמכי רכש וכספים' }, [
        el('span.ico', {}, [el('img.nav-prio', { src: '/priority/priority-mark.svg', alt: '' })]),
        el('span', { text: 'משימון פריוריטי' })
      ]));
    } else if (state.actor?.payments) {
      // 💰 מי שהעביר לתשלום ואין לו הרשאות בפריוריטי — ישר לתשלומים שלו
      items.push(el('a.nav-item', { href: '/priority/payments', 'aria-label': 'התשלומים שלי', title: 'מה שהעברת לתשלום — ומתי ישולם' }, [
        el('span.ico', {}, [el('span.nav-emoji', { text: '💰' })]),
        el('span', { text: 'התשלומים שלי' })
      ]));
    }
    add('board');
    if (hasTracker()) add('tracker');
    if (may('view_vendor_boards')) add('vendorBoards');

    // הבלוק הזה כולו לא נבנה לספק — מסלול הספק חזר כבר למעלה עם רשימת הניווט שלו
    const projectItem = (p) => {
      const node = el(`button.nav-item${state.route.name === 'board' && state.route.params.projectId === p.id ? '.active' : ''}${p.parentProjectId ? '.is-subproject' : ''}`, {
        title: p.parentProjectName ? `${p.parentProjectName} ← ${p.name}` : p.name,
        'aria-label': p.name,
        onclick: () => navigate('board', { projectId: p.id }),
        /*
         * הקלקה ימנית פותחת את תפריט הפעולות במקום את תפריט הדפדפן.
         *
         * באנדרואיד הלחיצה הארוכה יורה גם ‎contextmenu‎, מילישניות אחרי שהטיימר
         * שלנו כבר פתח את המגירה — ובלי הבדיקה הזו היא הייתה נסגרת ונבנית
         * מחדש באמצע ההנפשה.
         */
        oncontextmenu: (e) => {
          e.preventDefault();
          if (closeProjectMenu) return;
          openProjectMenu(p, e, e.currentTarget);
        }
      }, [
        // הלוגו כשיש, ואחרת נקודה בצבע הפרויקט — אותו סימן שבשורות המשימות שלו
        el('span.ico', {}, [
          p.logoId
            ? el('img.nav-logo', { src: `/api/project-images/${p.logoId}/view`, alt: '' })
            : el('span.project-dot', { style: { background: p.color, margin: '0' } })
        ]),
        // minWidth: 0 הוא מה שמאפשר לשלוש הנקודות לעבוד בכלל: בלעדיו פריט בתוך flex
        // לא מתכווץ מתחת לרוחב הטקסט, ושם ארוך היה דוחף את המונה ואת כפתור הנעיצה
        // מחוץ לרוחב התפריט — כלומר הנעיצה הייתה נחתכת ולא ניתנת ללחיצה
        // ‎title‎ מלא, כי גם בשתי שורות שם ארוך במיוחד עוד עשוי להיחתך
        el('span.nav-name', { text: p.name, title: p.name }),
        el('span.count', { text: `${p.tasksDone}/${p.tasksTotal}` }),
        pinButton(p)
      ]);
      attachLongPress(node, p);
      return node;
    };

    /**
     * השרת כבר מחזיר את הנעוצים בראש, אך את החלוקה מחשבים כאן מחדש כדי שהחוצץ
     * יישאר במקום הנכון גם אחרי סינון הפרויקטים שהושלמו.
     */
    // "הכול" בתפריט הוא הפרויקטים שלי ושל המחלקה — לא כל הארגון (‎myProjects‎)
    const live = myProjects({ openOnly: true });

    /**
     * למנהל מערכת יש גם עבודה משלו, ורשימה שמערבבת את הפרויקטים שלו עם כל
     * פרויקט בארגון אינה משרתת אף אחד מהשניים. לכן כשיש פרויקטים שאינם שלו
     * מוצג מעבר, וברירת המחדל היא שלו. הבחירה נשמרת במכשיר — מי שעובד תמיד
     * בחתך אחד לא יבחר אותו מחדש בכל טעינה.
     */
    const mineCount = live.filter((p) => p.mine).length;
    const foreign = live.length - mineCount;
    const saved = localStorage.getItem(PROJECT_SCOPE_KEY);
    /**
     * ברירת המחדל היא "שלי", אבל רק כשיש כאלה: מנהל מערכת שלא פתח פרויקט
     * ואינו מנהל אף אחד היה מקבל רשימה ריקה, וזה גרוע יותר מרשימה מעורבת.
     */
    const showAll = foreign > 0 && (saved === 'all' || (!saved && mineCount === 0));
    const openProjects = foreign > 0 && !showAll ? live.filter((p) => p.mine) : live;

    const ordered = orderProjects(openProjects);
    const pinnedProjects = ordered.filter((p) => p.pinned);
    const otherProjects = ordered.filter((p) => !p.pinned);

    /**
     * הרשימה מכילה רק את הפרויקטים של המשתמש, ולכן היא עשויה להיות ריקה
     * לגמרי — ואז גם הכותרת "פרויקטים" מיותרת ולא נבנית, כדי שלא תישאר
     * כותרת תלויה באוויר בלי דבר תחתיה.
     */
    // האלפון הארגוני — שורת חיפוש מעל "פרויקטים", בכל המסכים
    items.push(PhonebookView.sidebarSearch());

    if (openProjects.length || foreign || may('create_project')) {
      items.push(el('div.nav-group.with-action', {}, [
        el('span', { text: 'פרויקטים' }),
        foreign
          ? el('button.nav-scope', {
              title: showAll
                ? `מוצגים כל ${live.length} הפרויקטים בארגון — מעבר לשלי בלבד`
                : `מוצגים הפרויקטים שלי — מעבר לכל ${live.length} שבארגון`,
              onclick: () => {
                localStorage.setItem(PROJECT_SCOPE_KEY, showAll ? 'mine' : 'all');
                refreshChrome();
              }
            }, [showAll ? `כל הארגון · ${live.length}` : `שלי · ${openProjects.length}`])
          : null
      ]));
    }
    /**
     * חיפוש פרויקט. מופיע רק מ-‎PROJECT_SEARCH_MIN‎ פרויקטים ומעלה — בחמישה
     * פרויקטים תיבת חיפוש היא רעש, ובעשרים היא הדרך המהירה היחידה.
     *
     * הסינון מתבצע על הצמתים שכבר בנויים ולא בבנייה מחדש של התפריט: בנייה
     * מחדש בכל הקשה הייתה מחליפה את תיבת החיפוש עצמה ומאבדת את המיקוד
     * והטקסט שהוקלד.
     */
    const pinnedNodes = pinnedProjects.map((p) => ({ p, node: projectItem(p) }));
    const otherNodes = otherProjects.map((p) => ({ p, node: projectItem(p) }));
    const projectNodes = [...pinnedNodes, ...otherNodes];
    const separator = pinnedProjects.length && otherProjects.length ? el('div.nav-pinned-sep') : null;

    /*
     * הסדר החדש נשמר כרשימה של *כל* הפרויקטים הגלויים, ולא של הקבוצה שנגררה
     * בלבד: אחרת גרירה בתוך הנעוצים הייתה מוחקת את הסדר של השאר.
     */
    const commitOrder = (groupIds, groupKey) => {
      const full = groupKey === 'pinned'
        ? [...groupIds, ...otherProjects.map((p) => p.id)]
        : [...pinnedProjects.map((p) => p.id), ...groupIds];
      setPref('projectOrder', full);
      refreshChrome();
    };
    makeReorderable(pinnedNodes, (ids) => commitOrder(ids, 'pinned'));
    makeReorderable(otherNodes, (ids) => commitOrder(ids, 'other'));

    if (openProjects.length >= PROJECT_SEARCH_MIN) {
      const search = el('input.nav-search', { type: 'search', placeholder: 'חיפוש פרויקט…' });
      const noMatch = el('div.nav-note', { text: 'אין פרויקט מתאים', style: { display: 'none' } });

      search.addEventListener('input', () => {
        const q = search.value.trim().toLowerCase();
        let shown = 0;
        for (const { p, node } of projectNodes) {
          const hit = !q || p.name.toLowerCase().includes(q);
          node.style.display = hit ? '' : 'none';
          if (hit) shown++;
        }
        // החוצץ בין הנעוצים לשאר מאבד משמעות בזמן סינון
        if (separator) separator.style.display = q ? 'none' : '';
        noMatch.style.display = shown ? 'none' : '';
      });
      // Escape מנקה ומחזיר את הרשימה המלאה, בלי לצאת מהתפריט
      search.addEventListener('keydown', (e) => {
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        search.value = '';
        search.dispatchEvent(new Event('input'));
      });

      items.push(el('div.nav-search-wrap', {}, [search]));
      items.push(...projectNodes.map((x) => x.node));
      if (separator) items.splice(items.length - otherProjects.length, 0, separator);
      items.push(noMatch);
    } else {
      items.push(...projectNodes.filter((x) => x.p.pinned).map((x) => x.node));
      // חוצץ רק כששתי הקבוצות מאוכלסות — אחרת היה נראה כקו תלוש בראש או בסוף
      if (separator) items.push(separator);
      items.push(...projectNodes.filter((x) => !x.p.pinned).map((x) => x.node));
    }
    // הסבר קצר כשהרשימה ריקה רק מפני שהחתך מצומצם, ולא מפני שאין פרויקטים
    if (!openProjects.length && foreign) {
      items.push(el('div.nav-note', { text: 'אין פרויקטים שאתה חלק מהם' }));
    }
    if (may('create_project')) {
      items.push(el('button.nav-item', {
        'aria-label': 'פרויקט חדש', title: 'פרויקט חדש',
        onclick: () => BoardView.openProjectDialog()
      }, [
        el('span.ico', { text: '＋' }), el('span', { text: 'פרויקט חדש' })
      ]));
    }

    items.push(el('div.nav-group', { text: 'כללי' }));
    add('archive');
    if (may('view_reports')) add('reports');
    // מנהל מחלקה מגיע לניהול ספקים ותבניות; מנהל מערכת מקבל גם משתמשים ואוטומציות
    // עובד פנימי פותח פרויקטים ברמת 'own' ואין לו מה לעשות במסך הניהול,
    // ולכן כאן נדרשת הרשאה מלאה לפרויקטים ולא עצם היכולת לפתוח אחד
    if (may('manage_users') || may('manage_automations') || may('assign_task_to_vendor') || can('create_project')) {
      add('admin');
    }
    // ⚙ הגדרות — החשבון שלי (העדפות, טלפון, Gmail, מראה). במחשב הוא בעיגול השם
    // שבפס העליון; בטלפון גם כאן, כדי שמי שמחפש "הגדרות" בתפריט ימצא אותן
    if (isPhone()) {
      items.push(el('button.nav-item', {
        'aria-label': 'הגדרות', title: 'הגדרות',
        onclick: () => { closeDrawer(); userMenu(); }
      }, [el('span.ico', {}, [UI.icon('admin')]), el('span', { text: 'הגדרות' })]));
    }

    return el(`aside.sidebar#sidebar${sidebarPinned() ? '.pinned' : ''}`, {},
      [...items, UI.companyLogo('in-sidebar'), resizeHandle()]);
  }

  /**
   * ידית לשינוי רוחב התפריט. גרירה קובעת רוחב, לחיצה כפולה מחזירה לברירת
   * המחדל. מוצגת רק בפריסת מחשב (ב-CSS) — בטלפון התפריט הוא מגירה ברוחב קבוע.
   *
   * ‎pointer‎ ולא ‎mouse‎: אותו קוד מטפל גם בעכבר וגם במסך מגע של מחשב נייד,
   * ו-‎setPointerCapture‎ מבטיח שהגרירה נמשכת גם כשהסמן יוצא מהידית — בלעדיו
   * גרירה מהירה "נשמטת" באמצע.
   */
  function resizeHandle() {
    /*
     * ‎button‎ ולא ‎div‎: כך הידית מגיעה בטאב ואפשר להרחיב את התפריט בחצים,
     * בלי לתפוס רצועה של 12 פיקסלים בעכבר. גרירה בעכבר עדיין הדרך המהירה,
     * אבל היא כבר לא הדרך *היחידה*.
     */
    const handle = el('button.sidebar-resize', {
      type: 'button',
      title: 'גרירה לשינוי הרוחב · חצים ← → · לחיצה כפולה לאיפוס',
      'aria-label': 'רוחב התפריט',
      role: 'separator',
      'aria-orientation': 'vertical'
    });

    const setWidth = (px) => {
      const w = Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(px)));
      applySidebarWidth(w);
      handle.setAttribute('aria-valuenow', String(w));
      return w;
    };
    setWidth(savedSidebarWidth() ?? SIDEBAR_DEFAULT);
    handle.setAttribute('aria-valuemin', String(SIDEBAR_MIN));
    handle.setAttribute('aria-valuemax', String(SIDEBAR_MAX));

    // במסמך RTL התפריט בימין: חץ שמאלה מרחיב, חץ ימינה מצמצם
    handle.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 48 : 16;
      const current = savedSidebarWidth() ?? SIDEBAR_DEFAULT;
      let next = null;
      if (e.key === 'ArrowLeft') next = current + step;
      else if (e.key === 'ArrowRight') next = current - step;
      else if (e.key === 'Home') next = SIDEBAR_DEFAULT;
      if (next === null) return;
      e.preventDefault();
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(setWidth(next)));
    });

    handle.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      handle.setPointerCapture(e.pointerId);
      handle.classList.add('dragging');
      // בזמן גרירה אין בחירת טקסט, אחרת כל המסך נצבע בכחול
      document.body.style.userSelect = 'none';

      const bar = document.getElementById('sidebar');
      const startRight = bar.getBoundingClientRect().right;

      // המסמך RTL והתפריט בצד ימין — הרוחב הוא המרחק מקצהו הימני שמאלה
      const onMove = (ev) => setWidth(startRight - ev.clientX);
      const onUp = () => {
        handle.classList.remove('dragging');
        document.body.style.userSelect = '';
        handle.removeEventListener('pointermove', onMove);
        handle.removeEventListener('pointerup', onUp);
        handle.removeEventListener('pointercancel', onUp);
        const now = parseInt(getComputedStyle(document.documentElement).getPropertyValue('--sidebar-w'), 10);
        if (now) localStorage.setItem(SIDEBAR_WIDTH_KEY, String(now));
      };

      handle.addEventListener('pointermove', onMove);
      handle.addEventListener('pointerup', onUp);
      handle.addEventListener('pointercancel', onUp);
    });

    handle.addEventListener('dblclick', () => {
      localStorage.removeItem(SIDEBAR_WIDTH_KEY);
      setWidth(SIDEBAR_DEFAULT);
      UI.toast('רוחב התפריט אופס');
    });

    return handle;
  }

  function topbar() {
    const bell = el('button.icon-btn.notif-bell', { title: 'התראות', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }, [
      UI.icon('bell', { size: 19 }),
      el('span.badge-dot#notif-badge', { style: { display: state.unread ? 'grid' : 'none' } }, [String(state.unread)])
    ]);
    bell.addEventListener('click', () => toggleNotifPanel(bell));

    return el('header.topbar', {}, [
      // הנראות נקבעת ב-CSS ולא כאן: חישוב רוחב חד-פעמי ב-JS השאיר את הכפתור
      // מוסתר אחרי סיבוב המכשיר, ואז לא הייתה דרך להגיע לניווט
      el('button.icon-btn.drawer-btn', { onclick: toggleDrawer, 'aria-label': 'תפריט', title: 'תפריט' }, [UI.lineIcon('menu')]),
      el('div.brand', {}, [UI.logo({ size: 'sm', tagline: true, variant: 'brand' })]),
      /*
       * מרווח משני צדי החיפוש. במסך רחב הוא ממורכז בכל מקרה במיקום מוחלט
       * (ראה ‎.global-search‎ בגיליון), והמרווחים הם מה שמשאיר אותו מאוזן
       * במסכים צרים יותר, שם המיקום המוחלט היה מדריך אותו על הסמל.
       */
      el('div.topbar-spacer'),
      globalSearch(),
      el('div.topbar-spacer'),
      !isVendor()
        ? el(`button.btn.today-btn.icon-only${state.route.name === 'today' ? '.active' : ''}`, { title: 'Today — מה צריך לעשות היום', 'aria-label': 'Today — מה צריך לעשות היום', onclick: () => navigate('today') }, [UI.lineIcon('sun'), todayBadge()])
        : null,
      state.actor.voiceCall
        ? el('a.btn.mic-btn.call-btn', { href: '/call.html', title: 'שיחה קולית עם הבוט', 'aria-label': 'שיחה קולית עם הבוט' }, [UI.lineIcon('phone')])
        : null,
      !isVendor() && may('create_task') && !state.actor.voiceCall
        ? el('button.btn.mic-btn', { title: 'משימה מהקלטה', 'aria-label': 'משימה מהקלטה', onclick: () => VoiceView.open() }, [UI.lineIcon('mic')])
        : null,
      !isVendor() && may('create_task')
        ? el('button.btn.btn-primary', { onclick: () => BoardView.openTaskDialog() }, ['＋ משימה חדשה'])
        : null,
      // בטלפון שדה החיפוש מוסתר — הזכוכית פותחת אותו כחלון מלא (מוצגת רק שם, ב-CSS)
      el('button.icon-btn.m-search-btn', { title: 'חיפוש ומעבר מהיר', 'aria-label': 'חיפוש', onclick: () => openSearchOverlay() }, ['🔍']),
      bell,
      (() => {
        // רמת הגישה מוצגת רק למי שרשאי לראות רמות; לשאר מוצגת המחלקה
        const role = state.actor.roleLabel ?? state.actor.department ?? (isVendor() ? 'ספק חיצוני' : '');
        /*
         * השם והתפקיד גם ב-‎aria-label‎ וב-‎title‎: מתחת ל-1100 פיקסלים הטקסט
         * מוסתר ונשאר רק העיגול (ראה ‎.user-chip‎ בגיליון), ובלי השם הנגיש
         * הכפתור היה אילם — גם לקורא מסך וגם למי שמרחף ותוהה של מי החשבון.
         */
        const who = [state.actor.name, role].filter(Boolean).join(' · ');
        return el('button.user-chip', {
          type: 'button', 'aria-haspopup': 'dialog', 'aria-label': `${who} — תפריט משתמש`, title: who,
          onclick: userMenu
        }, [
          UI.avatar(state.actor.name, { vendor: isVendor() }),
          el('div.uc-text', {}, [
            el('div.name', { text: state.actor.name }),
            el('div.role', { text: role })
          ])
        ]);
      })()
    ]);
  }

  /** הטלפון שלי — כך בוט הוואטסאפ של הארגון מזהה אותי בקבוצות ובפרטי */
  function phoneRow() {
    const cell = el('td');
    const draw = () => UI.mount(cell, el('div.flex', {}, [
      el('span', { dir: 'ltr', text: state.actor.phone ? UI.phone(state.actor.phone) : 'לא הוזן' }),
      el('button.btn.btn-sm', { onclick: edit }, [state.actor.phone ? 'שינוי' : 'הוספה'])
    ]));
    async function edit() {
      const value = await UI.prompt('טלפון נייד', {
        title: '📱 הטלפון שלי',
        value: UI.phone(state.actor.phone),
        hint: 'המספר שאיתו את/ה בקבוצות הוואטסאפ. כך הבוט של משימון יודע מתי בקשה בקבוצה מופנית אלייך, ומאפשר לך לפתוח משימות בהודעה אליו.'
      });
      if (value === null) return;
      try {
        const r = await API.put('/api/me/phone', { phone: value });
        if (r.pending) {
          // המספר נשמר רק אחרי שהקוד שהבוט שלח אליו מוקלד כאן
          for (;;) {
            const code = await UI.prompt('קוד אימות', {
              title: '📱 אימות הטלפון',
              hint: `בוט הוואטסאפ של משימון שלח קוד בן 6 ספרות ל-${UI.phone(r.phone)}. הקלידו אותו כאן.`
            });
            if (code === null) return;
            try {
              state.actor.phone = (await API.post('/api/me/phone/verify', { code })).phone;
              break;
            } catch (err) {
              UI.error(err);
              if (!/שגוי/.test(err.message ?? '')) return;
            }
          }
        } else {
          state.actor.phone = r.phone;
        }
        UI.success('נשמר');
        draw();
      } catch (err) { UI.error(err); }
    }
    draw();
    return el('tr', { 'data-anchor': 'account.phone' }, [el('th', { text: 'טלפון נייד' }), cell]);
  }

  /** הטלפון במשרד / השלוחה שלי — מופיע באלפון. נשמר בלי קוד אימות */
  function officePhoneRow() {
    const cell = el('td');
    const draw = () => UI.mount(cell, el('div.flex', {}, [
      el('span', { dir: 'ltr', text: state.actor.officePhone || 'לא הוזן' }),
      el('button.btn.btn-sm', { onclick: edit }, [state.actor.officePhone ? 'שינוי' : 'הוספה'])
    ]));
    async function edit() {
      const value = await UI.prompt('טלפון במשרד / שלוחה', {
        title: '☎️ הטלפון שלי במשרד',
        value: state.actor.officePhone ?? '',
        hint: 'מספר מלא, שלוחה, או שניהם — למשל "03-1234567 שלוחה 12". מופיע באלפון הארגוני ליד הנייד שלך.'
      });
      if (value === null) return;
      try {
        state.actor.officePhone = (await API.put('/api/me/office-phone', { officePhone: value })).officePhone;
        UI.success('נשמר');
        draw();
      } catch (err) { UI.error(err); }
    }
    draw();
    return el('tr', { 'data-anchor': 'account.office-phone' }, [el('th', { text: 'טלפון במשרד / שלוחה' }), cell]);
  }

  /**
   * בורר המראה בחלון "החשבון שלי" — שלוש אפשרויות במתג אחד. ההחלה מיידית,
   * בלי "שמירה": זו העדפת תצוגה, ורואים אותה ברגע הלחיצה.
   */
  function themeRow() {
    const current = themePref();
    const buttons = THEMES.map((t) => el(`button${t.key === current ? '.active' : ''}`, {
      type: 'button',
      role: 'radio',
      'aria-checked': String(t.key === current),
      onclick: () => {
        setTheme(t.key);
        for (const b of buttons) {
          const on = b === buttons[THEMES.indexOf(t)];
          b.classList.toggle('active', on);
          b.setAttribute('aria-checked', String(on));
        }
      }
    }, [t.glyph ? el('span', { 'aria-hidden': 'true', text: `${t.glyph} ` }) : null, t.label]));
    return el('tr', {}, [
      el('th', { text: 'מראה' }),
      el('td', {}, [el('div.view-switch.theme-switch', { role: 'radiogroup', 'aria-label': 'מראה המערכת' }, buttons)])
    ]);
  }

  /** האם Today כולל את התובנות (מסך, בוט ומייל הבוקר). דלוק כברירת מחדל */
  function botPrefsBox() {
    const box = el('input', { type: 'checkbox', checked: getPref('botPrefs', {})?.insightsInToday !== false });
    box.addEventListener('change', () => {
      setPref('botPrefs', { ...(getPref('botPrefs', {}) ?? {}), insightsInToday: box.checked });
    });
    // 📬 מייל חדש — הבוט פונה ושואל מה לענות. דלוק כברירת מחדל
    const alert = el('input', { type: 'checkbox', checked: getPref('botPrefs', {})?.mailAlert !== false });
    alert.addEventListener('change', () => {
      setPref('botPrefs', { ...(getPref('botPrefs', {}) ?? {}), mailAlert: alert.checked });
    });
    // 🎥 אחרי פגישה מוקלטת — הבוט שואל מה לשלוח. דלוק כברירת מחדל
    const followup = el('input', { type: 'checkbox', checked: getPref('botPrefs', {})?.meetingFollowup !== false });
    followup.addEventListener('change', () => {
      setPref('botPrefs', { ...(getPref('botPrefs', {}) ?? {}), meetingFollowup: followup.checked });
    });
    // ⏰ דדליין ממייל — "זכרת?". דלוק כברירת מחדל
    const deadline = el('input', { type: 'checkbox', checked: getPref('botPrefs', {})?.mailDeadline !== false });
    deadline.addEventListener('change', () => {
      setPref('botPrefs', { ...(getPref('botPrefs', {}) ?? {}), mailDeadline: deadline.checked });
    });
    // 📝 טופס ריק במייל — להציע למלא. דלוק כברירת מחדל
    const formOffer = el('input', { type: 'checkbox', checked: getPref('botPrefs', {})?.formOffer !== false });
    formOffer.addEventListener('change', () => {
      setPref('botPrefs', { ...(getPref('botPrefs', {}) ?? {}), formOffer: formOffer.checked });
    });
    // 💡 הטיפ היומי ב-9 בבוקר — "ידעת שהבוט יודע…?". דלוק כברירת מחדל (‎server/whatsapp/bot-tips.js‎)
    const tips = el('input', { type: 'checkbox', checked: getPref('botPrefs', {})?.tips !== false });
    tips.addEventListener('change', () => {
      setPref('botPrefs', { ...(getPref('botPrefs', {}) ?? {}), tips: tips.checked });
    });
    // ☀️ סיכום בוקר ביום שאין בו כלום — דלוק כברירת מחדל; כבוי = בלי הודעה ביום ריק (‎day-digest.js‎, סקירה 9.12.26)
    const emptyDigest = el('input', { type: 'checkbox', checked: getPref('botPrefs', {})?.digestSkipEmpty !== true });
    emptyDigest.addEventListener('change', () => {
      setPref('botPrefs', { ...(getPref('botPrefs', {}) ?? {}), digestSkipEmpty: !emptyDigest.checked });
    });
    // 🌊 קצב התזכורות מהמייל — כדי לא להציף מי שמקבל עשרות מיילים ביום
    const pace = el('select', {}, [
      ['normal', 'רגיל — עד 5 ביום, חצי שעה לפחות ביניהן'],
      ['light', 'מעט — רק החשובה ביותר, אחת ביום'],
      ['morning', 'רק בסיכום הבוקר'],
      ['off', 'בלי תזכורות']
    ].map(([v, t]) => el('option', { value: v, text: t, selected: (getPref('botPrefs', {})?.remindPace ?? 'normal') === v })));
    pace.addEventListener('change', () => {
      setPref('botPrefs', { ...(getPref('botPrefs', {}) ?? {}), remindPace: pace.value });
    });
    return el('div', {}, [
      el('h4', { text: 'בוט הוואטסאפ', style: { margin: '16px 0 8px', fontSize: '13px' } }),
      el('div.table-wrap', {}, [
        el('table.data', { style: { whiteSpace: 'normal' } }, [
          el('tbody', {}, [
            el('tr', {}, [
              el('td', {}, [
                el('div', { text: '📬 תובנות ב-Today — מהמייל ומהוואטסאפ' }),
                el('div.mute-sm', { text: 'החלק האחרון של Today: במסך, בבוט (בהודעת המשך) ובמייל הבוקר. את הרשימה המלאה מקבלים תמיד לפי בקשה: "תובנות", "תובנות מהיומיים האחרונים".' })
              ]),
              el('td', { style: { textAlign: 'center', width: '110px' } }, [el('label.checkbox', {}, [box])])
            ]),
            el('tr', {}, [
              el('td', {}, [
                el('div', { text: '💡 טיפ יומי — "ידעת שהבוט יודע…?"' }),
                el('div.mute-sm', { text: 'פעם ביום, ב-9 בבוקר: משהו שעוד לא ניסית שהבוט יודע לעשות, עם כפתור "נסו עכשיו". גם בבוט: "מספיק טיפים".' })
              ]),
              el('td', { style: { textAlign: 'center', width: '110px' } }, [el('label.checkbox', {}, [tips])])
            ]),
            el('tr', {}, [
              el('td', {}, [
                el('div', { text: '☀️ סיכום בוקר גם ביום שאין בו כלום' }),
                el('div.mute-sm', { text: 'כבוי — ביום בלי פגישות, משימות ומיילים שמחכים לא תגיע הודעת בוקר. גם בבוט: "לא רוצה עדכון יומי כשאין לי כלום" / "תחזיר את העדכון היומי".' })
              ]),
              el('td', { style: { textAlign: 'center', width: '110px' } }, [el('label.checkbox', {}, [emptyDigest])])
            ]),
            el('tr', {}, [
              el('td', {}, [
                el('div', { text: '📧 מייל חדש — הבוט פונה אליי' }),
                el('div.mute-sm', { text: 'על כל מייל שמחכה ממך למשהו: "קיבלת מייל מ… — לענות לו כך?" עם כן / לא. מייל שכבר קראת — לא נשאל עליו.' })
              ]),
              el('td', { style: { textAlign: 'center', width: '110px' } }, [el('label.checkbox', {}, [alert])])
            ]),
            el('tr', {}, [
              el('td', {}, [
                el('div', { text: '🎥 אחרי פגישה מוקלטת — הבוט שואל אותי' }),
                el('div.mute-sm', { text: '"הפגישה הסתיימה והוקלטה. איך היה? מה לשלוח לך?" — סיכום, המשימות שלי מהפגישה או ההקלטה. רק בפגישות שהשתתפתי בהן.' })
              ]),
              el('td', { style: { textAlign: 'center', width: '110px' } }, [el('label.checkbox', {}, [followup])])
            ]),
            el('tr', {}, [
              el('td', {}, [
                el('div', { text: '🐣 תזכורת ממייל — "זכרת?"' }),
                el('div.mute-sm', { text: 'מייל שמחכה ממך ולא טופל — יום אחרי שהגיע (או בבוקר יום הדדליין): "זכרת?" עם 💡 הצעת תשובה / טיפלתי / התעלם. רק על מייל שאתה האחראי עליו.' })
              ]),
              el('td', { style: { textAlign: 'center', width: '110px' } }, [el('label.checkbox', {}, [deadline])])
            ]),
            el('tr', {}, [
              el('td', {}, [
                el('div', { text: '🌊 קצב התזכורות' }),
                el('div.mute-sm', { text: 'כמה תזכורות על מיילים שלא טופלו במהלך היום — החשובות קודם (דדליין קרוב, עדיפות). לא באמצע פגישה, ורק בשעות העבודה.' }),
                pace
              ]),
              el('td', {}, [])
            ]),
            el('tr', {}, [
              el('td', {}, [
                el('div', { text: '📝 טופס ריק במייל — להציע למלא' }),
                el('div.mute-sm', { text: 'רק כשאני הנמען הראשי (לא בהעתק): הבוט ממלא מכרטיס החברה ומהפרטים שלי, מראה לי, ושולח לשולח רק אחרי אישור.' })
              ]),
              el('td', { style: { textAlign: 'center', width: '110px' } }, [el('label.checkbox', {}, [formOffer])])
            ])
          ])
        ])
      ])
    ]);
  }



  /*
   * ⚙ ההגדרות שלי — מסך אחד עם לשוניות (15.11.26, "תוכנית — חלוקת תפקידים בוט ומשימון.md" סעיף 5.1). כל לשונית מציגה את
   * אותו תוכן שנפתח גם כחלון לבד (‎UI.modalOrInline‎) — כל הגדרה נבנית במקום אחד. הלשוניות תואמות את
   * ‎PERSONAL_TABS‎ בקטלוג ההגדרות (‎server/core/settings-catalog.js‎; נבדק ב-‎settings-catalog.test.js‎).
   */
  const MY_TABS = [
    { key: 'profile', label: '👤 פרטים', hint: 'טלפון, מחלקה והרשאות' },
    { key: 'bot', label: '🤖 הבוט', hint: 'מה הבוט שולח לי', staff: true },
    { key: 'google', label: '🔗 Google ומייל', hint: 'Gmail, יומן והעדפות AI', staff: true },
    { key: 'whatsapp', label: '💬 הוואטסאפ שלי', hint: 'חיבור והצעות מהוואטסאפ', staff: true },
    { key: 'today', label: '☀️ Today והקלטה', hint: 'Today במייל, הקלטה ויומנים', staff: true },
    { key: 'location', label: '📍 מיקום', hint: 'נקודות ציון ותזכורת לפי מיקום', staff: true },
    { key: 'notify', label: '🔔 התראות', hint: 'מה קופץ, ומתי במייל ובוואטסאפ' },
    { key: 'view', label: '🎨 תצוגה', hint: 'בהיר, כהה או לפי המכשיר' }
  ];
  const MY_TAB_KEY = 'mesimon.mySettingsTab';

  function profilePane(close) {
    return el('div', {}, [
      el('div.flex', { style: { gap: '12px', marginBottom: '16px' } }, [
        UI.avatar(state.actor.name, { vendor: isVendor() }),
        el('div', {}, [el('b', { text: state.actor.name }), el('div.mute-sm', { text: state.actor.email })])
      ]),
      el('table.data', { style: { width: '100%' } }, [
        el('tbody', {}, [
          state.actor.roleLabel ? el('tr', {}, [el('th', { text: 'רמת גישה' }), el('td', { text: state.actor.roleLabel })]) : null,
          state.actor.department ? el('tr', {}, [el('th', { text: 'מחלקה' }), el('td', { text: state.actor.department })]) : null,
          isVendor() ? null : phoneRow(),
          isVendor() ? null : officePhoneRow(),
          isVendor() ? el('tr', {}, [el('th', { text: 'הרשאת עדכון' }), el('td', { text: state.actor.readOnly ? 'צפייה בלבד' : 'מלאה' })]) : null
        ])
      ]),
      isVendor() ? null : el('div.flex.mt', { style: { gap: '8px', flexWrap: 'wrap' } }, [
        el('button.btn', { onclick: () => { close(); navigate('phonebook'); } }, ['📒 אלפון ארגוני']),
        el('button.btn', { 'data-anchor': 'account.whats-new', onclick: () => { close(); WhatsNewView.open({ force: true }); } }, ['✨ מה חדש במערכת'])
      ]),
      el('div.mt', {}, [el('button.btn.btn-danger', { type: 'button', onclick: () => logout() }, ['🚪 התנתקות'])]),
      el('div.alert.alert-info.mt', {}, [el('div', {}, [
        el('b', { text: 'מה מותר לי במערכת?' }),
        el('div', { text: 'ההרשאות נקבעות לפי מטריצת ההרשאות של המחלקה. לשינוי — יש לפנות למנהל המערכת.' })
      ])])
    ]);
  }

  /** המסך: תפריט צד (הלשוניות) ותוכן הלשונית. ‎params.tab‎ — לשונית לפתוח */
  function renderMySettings(container, params = {}) {
    const tabs = MY_TABS.filter((t) => !t.staff || !isVendor());
    let saved = null;
    try { saved = localStorage.getItem(MY_TAB_KEY); } catch { /* בלי אחסון */ }
    const current = tabs.find((t) => t.key === (params.tab || saved))?.key ?? 'profile';
    try { localStorage.setItem(MY_TAB_KEY, current); } catch { /* בלי אחסון */ }
    const tab = tabs.find((t) => t.key === current);

    const nav = el('nav.my-settings-nav', { 'aria-label': 'ההגדרות שלי' }, [
      el('ul', { role: 'list' }, tabs.map((t) => el('li', {}, [
        el(`button.my-settings-item${t.key === current ? '.active' : ''}`, {
          type: 'button', 'aria-current': t.key === current ? 'page' : null,
          onclick: () => navigate('settings', { tab: t.key })
        }, [el('span.my-settings-label', { text: t.label }), el('span.my-settings-hint', { text: t.hint })])
      ])))
    ]);
    const box = el('div');
    UI.mount(container,
      el('div.page-head', {}, [el('div', {}, [
        el('h1', {}, [UI.lineIcon('settings'), ' ההגדרות שלי']),
        el('div.sub', { text: 'ההגדרות האישיות שלך. הגדרות המערכת — אצל מנהל המערכת.' })
      ])]),
      el('div.my-settings', {}, [
        nav,
        el('section.card.my-settings-pane', { 'aria-labelledby': 'my-settings-title' }, [
          el('div.card-pad', {}, [el('h2#my-settings-title', { text: tab.label }), box])
        ])
      ])
    );
    if (current === 'profile') UI.mount(box, profilePane(() => {}));
    else if (current === 'bot') UI.mount(box, el('div', {}, [
      el('div.mute-sm', { text: 'הבוט הוא המזכירה: מזכיר, מציע תשובות למיילים ומביא נתונים כשמבקשים. משימות — במשימון.' }),
      botPrefsBox()
    ]));
    else if (current === 'google') AiInboxView.openGmail(() => refreshView(), { into: box });
    else if (current === 'whatsapp') AiTaskView.openWhatsApp({ into: box });
    else if (current === 'today') TodayView.openSettings({ into: box });
    else if (current === 'location') LocationView.openSettings({ into: box });
    else if (current === 'notify') notifSettingsDialog({ into: box });
    else if (current === 'view') UI.mount(box, el('table.data', { style: { width: '100%' } }, [el('tbody', {}, [themeRow()])]));
  }

  function openMySettings(tab = null) { navigate('settings', tab ? { tab } : {}); }

  /** "החשבון שלי" (עיגול השם, ⚙ בטלפון) — מסך ההגדרות שלי, בלשונית הפרטים */
  function userMenu() { openMySettings('profile'); }

  /** ⚙ ההגדרות שלי ← 🤖 הבוט (מקישור בהתראות) */
  function openBotPrefs() { openMySettings('bot'); }

  /** סגירת מגירת הניווט. נקראת גם בניווט, גם בלחיצה על הרקע וגם ב-Escape. */
  /**
   * מצב המגירה חי ב-‎state‎ ולא רק כמחלקה על ה-DOM.
   *
   * כמחלקה בלבד הוא לא שרד בנייה מחדש: ‎sidebar()‎ מחזיר אלמנט חדש בלי
   * ‎.open‎, ולכן כל פעולה שקראה ל-‎render()‎ סגרה את המגירה תחת ידיו של
   * המשתמש — ו-‎refreshChrome()‎ היה גרוע יותר, כי הוא מחליף את התפריט אך לא
   * את הרקע הכהה שמעליו, ומשאיר מסך מוחשך בלי מגירה מאחוריו. זה בדיוק מה
   * שקורה כשמשנים צבע פרויקט או נועצים אותו מתוך המגירה עצמה.
   */
  /*
   * מגירה סגורה היא ‎inert‎. היא רק מוזזת אל מחוץ למסך ב-‎transform‎, ולכן
   * בלי זה Tab עבר דרך כל פריטי הניווט והפרויקטים הבלתי נראים לפני שהגיע
   * לתוכן, וקורא מסך הקריא אותם כאילו הם על המסך. במחשב התפריט תמיד גלוי —
   * שם התכונה מוסרת.
   */
  function applyDrawer() {
    const sidebarNode = document.getElementById('sidebar');
    sidebarNode?.classList.toggle('open', !!state.drawerOpen);
    document.querySelector('.sidebar-veil')?.classList.toggle('open', !!state.drawerOpen);
    if (!sidebarNode) return;
    const hidden = isPhone() && !state.drawerOpen;
    sidebarNode.inert = hidden;
    if (hidden) sidebarNode.setAttribute('aria-hidden', 'true');
    else sidebarNode.removeAttribute('aria-hidden');
  }

  function closeDrawer() {
    const wasOpen = !!state.drawerOpen;
    const sidebarNode = document.getElementById('sidebar');
    // מיקוד שנשאר בתוך מגירה שנעשית ‎inert‎ נופל ל-body; מחזירים אותו לכפתור שפתח
    const focusInside = sidebarNode?.contains(document.activeElement);
    state.drawerOpen = false;
    applyDrawer();
    if (wasOpen && focusInside) document.querySelector('.drawer-btn')?.focus({ preventScroll: true });
  }

  function toggleDrawer() {
    state.drawerOpen = !state.drawerOpen;
    applyDrawer();
    // נפתחה — המיקוד נכנס אליה, אחרת משתמש מקלדת נשאר מאחורי הרקע הכהה
    if (state.drawerOpen && isPhone()) {
      const sidebarNode = document.getElementById('sidebar');
      (sidebarNode?.querySelector('.nav-item.active') ?? sidebarNode?.querySelector('.nav-item'))?.focus({ preventScroll: true });
    }
  }

  /**
   * הניווט התחתון — היעדים שנעשים מהטלפון, וההגדרות. השאר (ניהול, דוחות,
   * ארכיון, בורדי ספקים) נשארים במגירה (☰ למעלה), כי הם מסכים של מחשב.
   */
  function tabbar() {
    const tab = (routeName, iconName, label, extra = {}) => {
      const active = state.route.name === routeName;
      return el(`button${active ? '.active' : ''}`, {
        onclick: () => { closeDrawer(); navigate(routeName, extra.params ?? {}); }
      }, [
        el('span.ic-wrap', {}, [
          extra.line ? UI.lineIcon(extra.line) : UI.icon(iconName),
          extra.badge ? el('span.tab-dot', { text: String(extra.badge) }) : null
        ]),
        el('span.lbl', { text: label })
      ]);
    };

    if (isVendor()) {
      return el('nav.tabbar', {}, [
        tab('vendor', 'my-tasks', 'המשימות שלי'),
        el('button', { onclick: () => toggleNotifPanel(null) }, [
          el('span.ic-wrap', {}, [UI.icon('bell'), state.unread ? el('span.tab-dot', { text: String(state.unread) }) : null]),
          el('span.lbl', { text: 'התראות' })
        ])
      ]);
    }

    return el('nav.tabbar', {}, [
      tab('today', 'my-tasks', 'Today', { line: 'sun' }),
      tab('home', 'my-tasks', 'המשימות שלי'),
      tab('board', 'board', 'הלוח'),
      el('button', { onclick: () => toggleNotifPanel(null) }, [
        el('span.ic-wrap', {}, [UI.icon('bell'), state.unread ? el('span.tab-dot', { text: String(state.unread) }) : null]),
        el('span.lbl', { text: 'התראות' })
      ]),
      /*
       * ⚙ הגדרות — פותח את "החשבון שלי". קודם הכפתור הזה נקרא "עוד", עם אותו
       * גלגל שיניים, ופתח את תפריט הצד: מי שלחץ על גלגל השיניים ציפה להגדרות
       * וקיבל תפריט בלי הגדרות. תפריט הצד (ניהול, דוחות, ארכיון, פרויקטים)
       * נשאר ב-☰ שבפס העליון.
       */
      el('button', { onclick: () => { closeDrawer(); userMenu(); } }, [
        el('span.ic-wrap', {}, [UI.icon('admin')]),
        el('span.lbl', { text: 'הגדרות' })
      ])
    ]);
  }

  /**
   * פס הפעולה בטלפון, מעל הניווט התחתון: ☀ Today ו-🎙 הקלטה בגודל שווה —
   * שתי הפעולות שנעשות מהטלפון יותר מכל — ומתג 👂 ההאזנה למי שהפעיל אותו.
   */
  function actionBar() {
    const wake = VoiceWake.enabledInPrefs() && VoiceWake.supported() && may('create_task');
    return el(`div.m-actionbar${wake ? '.has-wake' : ''}`, {}, [
      // ☀ ו-📞 — אייקונים בלבד (17.12.26, ישראל: "השיחה מחליפה את ההקלטה… רק אייקון")
      el(`button.m-action.m-action-today.icon-only${state.route.name === 'today' ? '.active' : ''}`, { 'aria-label': 'Today — מה צריך לעשות היום', onclick: () => navigate('today') }, [
        UI.lineIcon('sun'), todayBadge()
      ]),
      may('create_task') && !state.actor.voiceCall
        ? el('button.m-action.m-action-mic', { onclick: () => VoiceView.open() }, [UI.lineIcon('mic'), el('span', { text: 'הקלטה' })])
        : null,
      state.actor.voiceCall
        ? el('a.m-action.m-action-call.icon-only', { href: '/call.html', 'aria-label': 'שיחה קולית עם הבוט' }, [UI.lineIcon('phone')])
        : null,
      wake
        ? el(`button.m-action.m-action-wake${VoiceWake.isOn() ? '.on' : ''}`, {
            title: VoiceWake.isOn() ? 'כיבוי ההאזנה' : 'האזנה — אמרו "משימון"',
            onclick: () => VoiceWake.toggle()
          }, [el('span', { text: '👂' }), el('span', { text: VoiceWake.isOn() ? 'מאזין' : 'האזנה' })])
        : null
    ]);
  }

  function render() {
    const content = el('main.main#main');
    const phone = isPhone();

    UI.mount(root(), el(`div.shell${!phone && sidebarPinned() ? '.rail-pinned' : ''}`, {}, [
      topbar(),
      desktopNotifBanner(),
      el('div.body', {}, [sidebar(), content]),
      // הרקע והניווט התחתון נבנים תמיד; ב-CSS הם מוצגים רק בפריסת נייד
      el('div.sidebar-veil', { onclick: closeDrawer }),
      phone ? tabbar() : null,
      phone && !isVendor() ? actionBar() : null,
      phone && !isVendor() && may('create_task')
        ? el('button.fab', { title: 'משימה חדשה', onclick: () => BoardView.openTaskDialog() }, ['＋'])
        : null,
      // ✨ שאל את אשל — עיגול צף מול ה-＋, בהישג האגודל (במקום כפתור קטן בסרגל העליון)
      phone && !isVendor()
        ? el('button.fab-ask', { title: 'שאל את אשל', 'aria-label': 'שאל את אשל', onclick: () => AskView.open() }, [UI.lineIcon('sparkles')])
        : null
    ]));
    UI.refitLogos(); // הסמל נבנה מחדש בכל רינדור — מיישרים את הכיתוב לרוחב השם
    applyDrawer();   // וגם כאן: בנייה מחדש אינה אמורה לסגור מגירה פתוחה

    const route = ROUTES[state.route.name] ?? ROUTES.home;
    /**
     * בטלפון מסך הבית הוא דשבורד אחר לגמרי, ולא הדשבורד של המחשב בפריסה צרה:
     * שם יש טבלה ברוחב מינימלי של 920 פיקסלים וסרגל של שש רשימות נפתחות, ואין
     * דרך לכווץ אותם למשהו שאפשר לעבוד בו על 390 פיקסלים.
     */
    if (phone && state.route.name === 'home' && !isVendor()) MobileView.render(content);
    else route.render(content, state.route.params);
  }

  /** רענון התצוגה הנוכחית לאחר שינוי נתונים */
  async function refresh({ reference = false } = {}) {
    if (reference) await reloadReference();
    await refreshNotifications();
    render();
  }

  /**
   * ריענון המסגרת בלבד — הסרגל העליון ותפריט הצד — בלי לגעת בתוכן המסך.
   * ‎render()‎ בונה מחדש גם את ‎main‎, וכל הרצתו אחרי שינוי קטן נראית למשתמש
   * כרענון של כל האתר: המסך מהבהב, הגלילה קופצת לראש והמיקוד אובד.
   */
  function refreshChrome() {
    const shell = root().querySelector('.shell');
    if (!shell) return;
    shell.querySelector('.topbar')?.replaceWith(topbar());
    shell.querySelector('#sidebar')?.replaceWith(sidebar());
    if (isPhone() && !isVendor()) shell.querySelector('.m-actionbar')?.replaceWith(actionBar());
    // מצב הנעיצה יושב על השלד — הוא מה שקובע כמה מקום התוכן מפנה לתפריט
    shell.classList.toggle('rail-pinned', !isPhone() && sidebarPinned());
    applyDrawer(); // התפריט נבנה מחדש — מחזירים לו את מצב הפתיחה שהיה
    UI.refitLogos(); // הסמל נבנה מחדש — מיישרים שוב את הכיתוב לרוחב השם
  }

  /**
   * ריענון תוכן המסך הנוכחי ברקע. כל מסך יודע לטעון את עצמו מחדש בלי ספינר
   * ובלי לאבד גלילה, ולכן עדכון משימה כבר אינו מחייב בנייה מחדש של האתר.
   */
  const RELOADABLE = {
    today: () => TodayView.reload(),
    calendar: () => CalendarView.reload(),
    home: () => (isPhone() && !isVendor() ? MobileView.reload() : HomeView.reload()),
    board: () => BoardView.reload({ silent: true }),
    vendorBoards: () => BoardView.reload({ silent: true }),
    archive: () => BoardView.reload({ silent: true }),
    vendor: () => VendorPortalView.reload({ silent: true })
  };

  async function refreshView() {
    // משימה נוצרה, הושלמה או הוזזה — המונה של Today מתעדכן בכל מסך
    refreshTodayCount();
    const reload = RELOADABLE[state.route.name];
    // מסך שאין לו טעינה נקודתית (ניהול, דוחות) נבנה מחדש כרגיל
    if (!reload) return render();
    try {
      await reload();
    } catch {
      /* כשל בריענון ברקע אינו מפיל את המסך — התוכן הקיים נשאר על המסך */
    }
  }

  return {
    state, boot, navigate, refresh, refreshNotifications, logout, render,
    refreshChrome, refreshView, isPhone, closeDrawer, setPref, getPref, setTodayCount, refreshTodayCount,
    may, can, isVendor, hasTracker, userName, vendorName, project, myProjects, internalBoard, vendorBoards,
    reloadReference
  };
})();

document.addEventListener('DOMContentLoaded', App.boot);
