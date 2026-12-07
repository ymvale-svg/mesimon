'use strict';
/**
 * "✨ ממתין לאישורך" — כל מה שהעוזר מחכה בו למשתמש, בחלון אחד בדף הבית:
 *
 *   • היום יוצאים     — הנדנודים המתוכננים להיום. עצור · דחה · דיברתי איתו.
 *                        מה שלא נעצר יוצא כמתוכנן.
 *   • מחכה להחלטה שלך — תזכורת לאישור, "ראיתי שהתכתבת", "סוכם בטלפון", שאלה.
 *   • מהמייל          — הצעות משימה מהסריקה. אישור · עריכה · דחייה · הפוך למשימת AI.
 *   • נוספו לבד       — משימות משולחים מהימנים, עם ביטול.
 *
 * וגם חיבור ה-Gmail האישי (‎openGmail‎), מ"החשבון שלי".
 */

const AiInboxView = (() => {
  const { el } = UI;

  const ROLE_LABEL = { assignee: 'אחראי/ת', co_assignee: 'שותף/ה', watcher: 'לידיעה', checklist: 'סעיף' };
  const CHANNEL_LABEL = { email: '📧 מייל', whatsapp: '💬 וואטסאפ', system: '🔔 תזכורת במשימון' };

  const load = () => API.get('/api/ai/inbox');

  const time = (iso) => new Date(iso).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' });

  /** פעולה על כפתור — נעילה בזמן הבקשה, שגיאה למשתמש, ורענון בסוף */
  function run(button, fn, reload) {
    return async () => {
      if (button) button.disabled = true;
      try {
        await fn();
        await reload();
      } catch (err) {
        if (button) button.disabled = false;
        UI.error(err);
      }
    };
  }

  // ------------------------------------------------------------ החלון

  let pollTimer = null;

  /**
   * @param {object} data   התשובה של ‎/api/ai/inbox‎
   * @param {{reload: () => Promise}} opts
   * @returns {HTMLElement|null}  ‎null‎ כשאין מה להציג וגם אין תיבה מחוברת
   */
  function card(data, { reload }) {
    const g = data.gmail;
    const pending = data.suggestions.pending;
    const auto = data.suggestions.auto;
    const total = data.upcoming.length + data.waiting.length + pending.length;
    if (!total && !auto.length && !g.connection) return null;

    // בזמן סריקה — רענון קצר עד שהיא מסתיימת. רק כל עוד החלון עדיין על המסך:
    // אחרי מעבר למסך אחר, רענון של דף הבית היה דורס אותו
    clearTimeout(pollTimer);
    let node = null;
    // כל התיבות — הראשית והנוספות. סריקה באחת מהן = "סורק", עם רענון עד שכולן מסיימות
    const boxes = g.connection ? [g.connection, ...(g.connection.accounts ?? [])] : [];
    const scanning = boxes.filter((b) => b.scanning);
    if (scanning.length) pollTimer = setTimeout(() => { if (node?.isConnected) reload(); }, 5000);

    const sections = [];

    if (scanning.length) {
      for (const b of scanning) {
        const p = b.progress ?? {};
        sections.push(el('div.ai-scan-progress', {}, [
          el('span.spinner-sm'),
          ` סורק את המייל${boxes.length > 1 ? ` (${b.email})` : ''}… ${p.done ?? 0} מתוך ${p.total ?? '?'}`,
          p.suggested ? ` · ${p.suggested} הצעות` : ''
        ]));
      }
    } else if (g.connection?.state === 'revoked') {
      sections.push(el('div.alert.alert-warn', {}, [el('span', { text: '📭' }), el('div', {}, [
        'החיבור ל-Gmail בוטל. ',
        el('a', { href: '#', onclick: (e) => { e.preventDefault(); openGmail(reload); } }, ['לחיבור מחדש'])
      ])]));
    }

    // סריקה ידנית שהסתיימה ב-15 הדקות האחרונות — מה יצא ממנה, גם כשלא נמצא כלום
    if (!scanning.length) {
      for (const b of boxes) {
        const line = scanResultLine(b, boxes.length > 1);
        if (line) sections.push(line);
      }
    }

    if (data.upcoming.length) {
      sections.push(section('🔔 היום יוצאים בשמך', 'מה שלא תעצרו — יוצא כמתוכנן', data.upcoming.map((u) => upcomingRow(u, reload))));
    }
    if (data.waiting.length) {
      sections.push(section('✋ מחכה להחלטה שלך', null, data.waiting.map((w) => waitingRow(w, reload))));
    }
    // פגישות שמחכות להחלטה — לפני הכול: ביטול ביומן, ובקשה להזיז
    const meetings = pending.filter((s) => String(s.kind).startsWith('meeting_'));
    if (meetings.length) sections.push(section('📅 פגישות', null, meetings.map((s) => meetingRow(s, reload))));
    /*
     * הודעה שעונה על משימה שפתחת או מעדכנת אותה, ומשימות כפולות במחלקה (פרק 11)
     * — לפני הצעות המשימה החדשות: הן על עבודה שכבר קיימת.
     */
    const onTasks = pending.filter((s) => s.kind === 'task_close' || s.kind === 'task_update');
    if (onTasks.length) sections.push(section('🔄 עדכונים למשימות שפתחת', 'מהמייל ומהוואטסאפ', onTasks.map((s) => TaskSyncView.row(s, { reload }))));
    const merges = pending.filter((s) => s.kind === 'task_merge');
    if (merges.length) sections.push(section('🔀 משימות כפולות', 'מספיק אישור אחד', merges.map((s) => TaskSyncView.row(s, { reload }))));
    // מוואטסאפ ומהמייל — שני מקורות, אותה הצעה ואותן פעולות
    const rest = pending.filter((s) => !String(s.kind).startsWith('meeting_') && !TaskSyncView.handles(s));
    const fromChat = rest.filter((s) => s.data.source === 'whatsapp');
    // 🎥 המשימות מפגישה מוקלטת — כל אחת אצל האחראי שלה
    const fromMeeting = rest.filter((s) => s.data.source === 'meeting');
    const fromMail = rest.filter((s) => s.data.source !== 'whatsapp' && s.data.source !== 'meeting');
    if (fromMeeting.length) {
      sections.push(section('🎥 מפגישות', 'המשימות שהוטלו עליך בפגישה', fromMeeting.map((s) => suggestionRow(s, reload))));
    }
    if (fromChat.length) {
      sections.push(section('💬 מקבוצות הוואטסאפ', null, fromChat.map((s) => suggestionRow(s, reload))));
    }
    if (fromMail.length) {
      const all = el('button.btn.btn-sm', {}, ['✓ אשר הכול']);
      all.title = 'מאשר את ההצעות שכולן שלך. הצעות עם אנשים נוספים או פנייה החוצה נשארות לבדיקה';
      all.addEventListener('click', run(all, async () => {
        const r = await API.post('/api/ai/suggestions/approve-all');
        UI.success(`${r.approved} משימות נוצרו${r.left ? ` · ${r.left} נשארו לבדיקה שלך` : ''}`);
        App.refreshNotifications();
      }, reload));
      sections.push(section('📧 מהמייל', null, fromMail.map((s) => suggestionRow(s, reload)), all));
    }
    if (auto.length) {
      sections.push(section('➕ נוספו לבד', 'משולחים שסימנת כמהימנים', auto.map((s) => autoRow(s, reload))));
    }
    if (!sections.length) {
      sections.push(UI.empty(g.connection?.lastScanAt ? `אין כלום שמחכה לך. סריקה אחרונה: ${UI.relative(g.connection.lastScanAt)}` : 'אין כלום שמחכה לך', '✅'));
    }

    node = el('div.card.ai-inbox', {}, [
      el('div.card-head', {}, [
        el('span', { text: '✨' }),
        el('h3', { text: 'ממתין לאישורך' }),
        total ? el('span.ai-count', { text: String(total) }) : null,
        el('div.spacer'),
        g.connection?.state === 'ok' && g.scanEnabled
          ? el('button.btn.btn-sm', { disabled: scanning.length > 0, onclick: () => scanDialog(reload) }, ['🔍 סרוק עכשיו'])
          : null,
        el('button.btn.btn-sm', { title: 'בחירת מייל מהתיבה שלך — גם כזה שלא הוצע — ויצירת משימה ממנו', onclick: () => pickMailDialog(reload) }, ['📧 משימה ממייל שאני בוחר/ת…']),
        el('button.btn.btn-sm.btn-ghost', { title: 'חיבור Gmail והעדפות', onclick: () => openGmail(reload) }, ['⚙'])
      ]),
      el('div.card-pad', {}, [el('div.feed-scroll', {}, sections)])
    ]);
    return node;
  }

  /**
   * תוצאת סריקה ידנית שהסתיימה זה עתה — בלעדיה, סריקה שלא מצאה כלום נראית
   * כמו כפתור שלא עובד. ‎null‎ — אין מה לומר (לא ידנית, ישנה, או שנמצאו הצעות).
   */
  function scanResultLine(b, named) {
    const p = b.progress ?? {};
    if (p.trigger !== 'manual' || !p.finishedAt || Date.now() - new Date(p.finishedAt).getTime() > 15 * 60000) return null;
    const found = (p.suggested ?? 0) + (p.auto ?? 0);
    const where = named ? ` (${b.email})` : '';
    let text;
    if (p.failed) text = `הסריקה${where} נכשלה: ${p.failed}`;
    else if (p.total === 0 && p.capped) text = `הסריקה${where} לא רצה: הגעת לתקרה היומית של ${p.limit ?? 100} מיילים לתיבה. מנהל המערכת יכול להעלות אותה ב"סריקת מיילים: תקרה יומית למשתמש", או שהשאר ייסרק מחר.`;
    else if (p.total === 0) text = `הסריקה${where} הסתיימה: אין בטווח מיילים חדשים שלא נקראו. מייל שכבר נפתח, או שכבר נסרק, אינו נסרק שוב.`;
    else if (!found) text = `הסריקה${where} עברה על ${p.total} מיילים ולא מצאה בהם משימה${p.errors ? ` (${p.errors} נכשלו — ייסרקו שוב בפעם הבאה)` : ''}.`;
    else if (p.capped) text = `הסריקה${where}: ${found} הצעות מתוך ${p.total} מיילים. נעצרה בתקרה היומית — השאר ייסרק מחר.`;
    else return null;
    return el('div.mute-sm', { style: { margin: '4px 0 8px' } }, [`🔍 ${text}`]);
  }

  function section(title, hint, rows, action = null) {
    return el('div.ai-sec', {}, [
      el('div.ai-sec-head', {}, [el('b', { text: title }), hint ? el('span.mute-sm', { text: ` · ${hint}` }) : null, el('div.spacer'), action]),
      ...rows
    ]);
  }

  // ------------------------------------------------------------ היום יוצאים

  function upcomingRow(u, reload) {
    const stop = el('button.btn.btn-sm.btn-ghost', {}, ['עצור']);
    stop.addEventListener('click', async () => {
      if (!await UI.confirm(`לעצור את המעקב מול ${u.contactName}? לא יישלחו עוד תזכורות.`, { okText: 'עצירה' })) return;
      run(stop, () => API.post(`/api/ai/tasks/${u.taskId}/action`, { action: 'stop' }), reload)();
    });
    const later = el('button.btn.btn-sm', {}, ['דחה ליום']);
    later.addEventListener('click', run(later, () => API.post(`/api/ai/tasks/${u.taskId}/action`, { action: 'postpone', days: 1 }), reload));
    const talk = el('button.btn.btn-sm', { onclick: () => AiTaskView.talked({ id: u.taskId, title: u.title }, () => reload()) }, ['📞 דיברתי איתו']);
    return el('div.ai-row', {}, [
      el('div.ai-row-main', { onclick: () => TaskCardView.open(u.taskId) }, [
        el('div', {}, [el('b', { text: u.contactName }), el('span.mute-sm', { text: ` · ${CHANNEL_LABEL[u.channel] ?? ''}${u.attempt ? ` · ניסיון ${u.attempt}` : ''} · ${new Date(u.at) < new Date() ? 'בסבב הקרוב' : `מ-${time(u.at)}`}` })]),
        el('div.mute-sm', { text: u.title })
      ]),
      el('div.ai-row-actions', {}, [talk, later, stop])
    ]);
  }

  // ------------------------------------------------------------ מחכה להחלטה

  function waitingRow(w, reload) {
    const open = () => TaskCardView.open(w.taskId);
    let what;
    let actions = [];
    if (w.attention === 'approve_reminder' && w.draft) {
      what = el('div', {}, [el('div', { text: `תזכורת ל${w.contactName} ממתינה לאישורך:` }), el('div.ai-quote', { text: w.draft.body })]);
      const send = el('button.btn.btn-sm.btn-primary', {}, ['✓ שלח']);
      send.addEventListener('click', run(send, () => API.post(`/api/ai/tasks/${w.taskId}/messages/${w.draft.id}/approve`, {}), reload));
      const skip = el('button.btn.btn-sm', {}, ['דלג על התזכורת']);
      skip.addEventListener('click', run(skip, () => API.post(`/api/ai/tasks/${w.taskId}/messages/${w.draft.id}/discard`), reload));
      actions = [send, el('button.btn.btn-sm', { onclick: open }, ['✎ עריכה']), skip,
        el('button.btn.btn-sm', { onclick: () => AiTaskView.talked({ id: w.taskId, title: w.title }, () => reload()) }, ['📞 דיברתי איתו'])];
    } else if (w.attention === 'contact_detected' || w.attention === 'handled_elsewhere') {
      what = el('div', { text: w.attention === 'contact_detected'
        ? (w.question || `ראיתי שהתכתבת עם ${w.contactName}. מה המצב?`)
        : `${w.contactName} כתב/ה שזה סוכם מחוץ להתכתבות${w.summary ? ` — ${w.summary}` : ''}. מה המצב?` });
      actions = [el('button.btn.btn-sm.btn-primary', { onclick: () => AiTaskView.talked({ id: w.taskId, title: w.title }, () => reload()) }, ['📞 עדכון'])];
    } else if (w.state === 'stalled') {
      what = el('div', { text: `לא התקבלה תשובה מ${w.contactName}. ${w.error || ''}`.trim() });
      const again = el('button.btn.btn-sm', {}, ['🔁 סבב נוסף']);
      again.addEventListener('click', run(again, () => API.post(`/api/ai/tasks/${w.taskId}/action`, { action: 'resume' }), reload));
      const stop = el('button.btn.btn-sm.btn-ghost', {}, ['עצירה']);
      stop.addEventListener('click', run(stop, () => API.post(`/api/ai/tasks/${w.taskId}/action`, { action: 'stop' }), reload));
      actions = [again, el('button.btn.btn-sm', { onclick: () => AiTaskView.talked({ id: w.taskId, title: w.title }, () => reload()) }, ['📞 דיברתי איתו']), stop];
    } else {
      // טיוטת תשובה, שאלה מהנמען — ההקשר המלא בכרטיס
      what = el('div', { text: w.question || (w.draft ? `טיוטה ל${w.contactName} ממתינה לאישורך` : w.summary || 'נדרשת החלטה שלך') });
      actions = [el('button.btn.btn-sm.btn-primary', { onclick: open }, ['פתיחה'])];
    }
    // שורה אחת: מה מחכה, ומתחת — המשימה. הנוסח המלא בריחוף ובכרטיס
    what.classList.add('ai-line');
    what.title = what.textContent;
    return el('div.ai-row', {}, [
      el('div.ai-row-main', { onclick: open }, [what, el('div.mute-sm.ai-line', { text: w.title })]),
      el('div.ai-row-actions', {}, actions)
    ]);
  }

  // ------------------------------------------------------------ הצעות מהמייל

  function peopleChips(people) {
    return (people ?? []).map((p) => el('span.ai-chip', { text: `${p.name} · ${ROLE_LABEL[p.role] ?? ''}${p.role === 'checklist' ? ` ${p.checklistIndex}` : ''}` }));
  }

  function fromLine(s) {
    if (s.data?.source === 'meeting') {
      return el('div.mute-sm', {}, [
        `🎥 ${s.data.meetingTitle}`,
        s.from.name ? ` · הסיכום מ${s.from.name}` : '',
        s.receivedAt ? ` · ${UI.relative(s.receivedAt)}` : '',
        s.data.unowned ? ' · לא נאמר מי אחראי' : ''
      ]);
    }
    if (s.data?.source === 'whatsapp') {
      return el('div.mute-sm', {}, [
        s.data.personal ? `💬 ${s.from.name}` : `👥 ${s.data.groupName} · ${s.from.name}`,
        s.receivedAt ? ` · ${UI.relative(s.receivedAt)}` : '',
        s.data.projectName ? ` · 📁 ${s.data.projectName}` : ''
      ]);
    }
    return el('div.mute-sm', {}, [
      `מאת ${s.from.name}`,
      s.receivedAt ? ` · ${UI.relative(s.receivedAt)}` : '',
      // מאיזו תיבה — רק למי שחיבר יותר מחשבון אחד
      s.mailbox ? el('span', { dir: 'ltr', text: ` · 📬 ${s.mailbox}` }) : null,
      s.link ? el('a', { href: s.link, target: '_blank', rel: 'noopener', title: 'פתיחת המייל ב-Gmail', onclick: (e) => e.stopPropagation() }, [' · המייל ↗']) : null
    ]);
  }

  /**
   * פגישות שמחכות להחלטה: פגישה שבוטלה ביומן (לקבוע מחדש או לדחות), ובקשה
   * של מזכירה להזיז פגישה שלי כדי לפנות זמן.
   */
  function meetingRow(s, reload) {
    const d = s.data ?? {};
    const when = (iso) => (iso ? new Date(iso).toLocaleString('he-IL', { weekday: 'short', day: 'numeric', month: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
    if (s.kind === 'meeting_cancelled') {
      const again = el('button.btn.btn-sm.btn-primary', {}, ['📅 לקבוע מחדש']);
      again.addEventListener('click', async () => {
        try {
          const { task } = await API.task(d.taskId);
          MeetingView.openDialog({ task, onDone: () => reload() });
        } catch (err) { UI.error(err); }
      });
      const decline = el('button.btn.btn-sm.btn-ghost', {}, ['✕ לדחות']);
      decline.addEventListener('click', async () => {
        if (!await UI.confirm(`לא לקבוע מחדש את "${d.title}"? המשימה תיסגר.`, { okText: 'סגירת המשימה' })) return;
        run(decline, async () => {
          await API.post(`/api/meetings/cancelled/${s.id}/decline`);
          const { task } = await API.task(d.taskId);
          await MeetingView.closeTask(task, () => {});
        }, reload)();
      });
      return el('div.ai-row', {}, [
        el('div.ai-row-main', { onclick: () => d.taskId && TaskCardView.open(d.taskId) }, [
          el('div', {}, [el('b', { text: `📅 הפגישה בוטלה ביומן: ${d.title}` })]),
          el('div.mute-sm', { text: [when(d.start), d.owner ? `ביומן של ${d.owner}` : null].filter(Boolean).join(' · ') })
        ]),
        el('div.ai-row-actions', {}, [again, decline])
      ]);
    }
    // meeting_move
    const ok = el('button.btn.btn-sm.btn-primary', {}, ['✓ אשר הזזה']);
    ok.addEventListener('click', run(ok, async () => {
      // מה יזוז בפועל — כפי שהפגישה רשומה עכשיו ביומן, לא הטקסט שנשמר בבקשה
      const p = await API.get(`/api/meetings/move-requests/${s.id}`);
      if (!await UI.confirm(`להזיז את "${p.title}" מ-${when(p.from.start)} ל-${when(p.to.start)}? המשתתפים יקבלו עדכון.`, { okText: 'הזזה' })) return;
      await API.post(`/api/meetings/move-requests/${s.id}/approve`);
      UI.success('הפגישה הוזזה — המשתתפים קיבלו עדכון');
    }, reload));
    const no = el('button.btn.btn-sm.btn-ghost', {}, ['✕']);
    no.title = 'לא להזיז';
    no.addEventListener('click', run(no, () => API.post(`/api/meetings/move-requests/${s.id}/reject`), reload));
    return el('div.ai-row', {}, [
      el('div.ai-row-main', {}, [
        el('div', {}, [el('b', { text: `📅 ${d.requestedBy ?? s.from.name} מבקש/ת להזיז את "${d.title}"` })]),
        el('div.mute-sm', { text: `מ-${when(d.from?.start)} ל-${when(d.to?.start)} — כדי לפנות זמן לפגישה אחרת` })
      ]),
      el('div.ai-row-actions', {}, [ok, no])
    ]);
  }

  function suggestionRow(s, reload) {
    if (s.kind === 'meeting_cancelled' || s.kind === 'meeting_move') return meetingRow(s, reload);
    if (TaskSyncView.handles(s)) return TaskSyncView.row(s, { reload });
    if (s.kind === 'duplicate') {
      const join = el('button.btn.btn-sm.btn-primary', {}, ['צרף אותי']);
      join.addEventListener('click', run(join, () => API.post(`/api/ai/suggestions/${s.id}/join`), reload));
      const skip = el('button.btn.btn-sm', {}, ['דלג']);
      skip.addEventListener('click', run(skip, () => API.post(`/api/ai/suggestions/${s.id}/skip`), reload));
      return el('div.ai-row', {}, [
        el('div.ai-row-main', { onclick: () => s.taskId && TaskCardView.open(s.taskId) }, [
          el('div', {}, [el('b', { text: 'כבר קיימת משימה' }), ` — אצל ${s.data.ownerName ?? 'עמית'}`]),
          el('div.mute-sm', { text: s.data.taskTitle ?? s.subject }),
          fromLine(s)
        ]),
        el('div.ai-row-actions', {}, [join, skip])
      ]);
    }

    const d = s.data;
    const approve = el('button.btn.btn-sm.btn-primary', { title: 'אישור — נפתחת משימה' }, ['✓ אישור']);
    approve.addEventListener('click', run(approve, () => API.post(`/api/ai/suggestions/${s.id}/approve`, {}), reload));
    const reject = el('button.btn.btn-sm.btn-ghost', {}, ['✕']);
    reject.title = d.source === 'whatsapp' && d.chatId && !d.personal
      ? 'בוצע / לא צריך — יסומן ✅ בקבוצה, אפשר לבטל'
      : 'לא משימה — נדחית מיד, אפשר לבטל';
    reject.addEventListener('click', run(reject, () => rejectNow(s, reload), reload));
    const toAi = el('button.btn.btn-sm', {}, ['✨ משימת AI']);
    toAi.title = 'לבקש את זה ממישהו — העוזר ינסח פנייה לאישורך ויעקוב';
    toAi.addEventListener('click', () => AiTaskView.openDialog({
      suggestionId: s.id,
      instruction: d.aiRequest?.instruction || `${d.title}. ${d.summary}`,
      contact: d.aiRequest ? { name: d.aiRequest.contactName, email: d.aiRequest.contactEmail, phone: d.aiRequest.contactPhone } : {},
      onCreated: () => reload()
    }));

    /*
     * שורה אחת (הוחלט 09.11.26): הכותרת, מאת מי ומתי — ושלושה כפתורים. כל השאר
     * (תקציר, אנשים, 💡 איך לסגור, 📧 הצעת תשובה, משימת AI) — ב"▾ פרטים".
     */
    const flags = [
      d.dueDate ? el('span.ai-chip', { text: `📅 ${new Date(`${d.dueDate}T12:00:00`).toLocaleDateString('he-IL')}` }) : null,
      d.priority && d.priority !== 'normal' ? el('span.ai-chip.ai-chip-warn', { text: d.priority === 'urgent' ? 'דחוף' : 'גבוהה' }) : null,
      d.checklist?.length ? el('span.ai-chip', { text: `☑ ${d.checklist.length} שלבים` }) : null,
      ...peopleChips(d.people),
      d.aiRequest ? el('span.ai-chip.ai-chip-ai', { text: '✨ בקשה מגורם אחר' }) : null,
      d.expiry ? el('span.ai-chip.ai-chip-warn', { text: '📎 תוקף מסמך' }) : null
    ].filter(Boolean);
    const reply = d.reply && !d.reply.sent && !d.reply.dismissed && d.reply.body;
    const closure = d.closure && !d.closure.dismissed;
    const details = el('div.ai-details', { hidden: true, onclick: (e) => e.stopPropagation() }, [
      d.summary ? el('div.ai-sum', { text: d.summary }) : null,
      flags.length ? el('div.ai-chips', {}, flags) : null,
      d.warning ? el('div.alert.alert-warn.ai-mini', {}, [el('span', { text: '⚠️' }), el('div', { text: `שימו לב: ${d.warning}` })]) : null,
      d.ambiguous?.length ? el('div.mute-sm', { text: `❓ לא ברור למי הכוונה: ${d.ambiguous.join(', ')} — בחרו בעריכה` }) : null,
      d.alsoSuggestedTo?.length ? el('div.mute-sm', { text: `👥 הוצע גם ל${d.alsoSuggestedTo.join(', ')}` }) : null,
      // 👤 המייל נשלח לכמה אנשים — האחראי עליו מקבל את התזכורות בבוט (‎server/mail/mail-owner.js‎)
      d.ownerName ? el('div.mute-sm', { text: `👤 האחראי על המייל: ${d.ownerName} — הוא מקבל את התזכורות` }) : null,
      d.routedAsManager ? el('div.mute-sm', { text: '👤 לא היה ברור למי הבקשה — הגיעה אליך כמנהל/ת הפרויקט. אפשר להעביר בעריכה' }) : null,
      replyLine(s, reload),
      closureLine(s, reload),
      // משימת AI נפתחת בדיאלוג משלה, בלי הפרויקט של הקבוצה — לכן רק ממייל
      d.source === 'whatsapp' || d.source === 'meeting' ? null : el('div', {}, [toAi])
    ]);
    const more = el('button.btn-link.ai-more', { type: 'button', title: 'תקציר, הצעת תשובה ואיך לסגור' }, [reply ? '📧 ▾' : closure ? '💡 ▾' : '▾']);
    more.addEventListener('click', (e) => {
      e.stopPropagation();
      details.hidden = !details.hidden;
      more.classList.toggle('is-open', !details.hidden);
    });
    const marks = [
      d.priority === 'urgent' || d.priority === 'high' ? '⚡' : '',
      d.warning || d.ambiguous?.length ? '⚠️' : '',
      d.dueDate ? `📅 ${new Date(`${d.dueDate}T12:00:00`).toLocaleDateString('he-IL', { day: 'numeric', month: 'numeric' })}` : ''
    ].filter(Boolean).join(' ');

    return el('div.ai-row', {}, [
      el('div.ai-row-main', { onclick: () => editSuggestion(s, reload) }, [
        el('div.ai-line', { title: d.summary || d.title }, [marks ? el('span', { text: `${marks} ` }) : null, el('b', { text: d.title })]),
        el('div.ai-meta', {}, [fromLine(s), more]),
        details
      ]),
      el('div.ai-row-actions', {}, [
        // הצעה עם אנשים נוספים או ספק מחייבת מבט — האישור המהיר עובר דרך העריכה
        (d.people?.length || d.ambiguous?.length || d.warning) ? el('button.btn.btn-sm.btn-primary', { title: 'בדיקה ואישור', onclick: () => editSuggestion(s, reload) }, ['✓ בדיקה']) : approve,
        el('button.btn.btn-sm', { title: 'עריכה', onclick: () => editSuggestion(s, reload) }, ['✎']),
        reject
      ])
    ]);
  }

  /**
   * 💡 איך לסגור — שורה אחת מתחת להצעת המשימה: למי לפנות, באיזה ערוץ ומה לבקש.
   * הכפתור פותח את דיאלוג משימת ה-AI הקיים עם הנמען וההוראה — הנוסח מוצג
   * לפני כל שליחה. "✕" מוריד רק את ההצעה לסגירה, לא את המשימה.
   */
  function closureLine(s, reload) {
    const c = s.data?.closure;
    if (!c || c.dismissed) return null;
    const stop = (e) => e.stopPropagation();
    const dismiss = el('button.btn.btn-sm.btn-ghost', { type: 'button', title: 'לא רלוונטי — ההצעה לסגירה יורדת, המשימה נשארת' }, ['✕']);
    dismiss.addEventListener('click', (e) => { stop(e); run(dismiss, () => API.post(`/api/ai/suggestions/${s.id}/closure-dismiss`), reload)(); });
    const line = closureMain(s, c, dismiss, stop, reload);
    const ask = () => API.post(`/api/ai/suggestions/${s.id}/closure-advise`);
    // עצה בלבד (אין למי לפנות) — ה-✕ עובר אליה
    if (!line) return agentAdvice(c.agent, dismiss) ?? agentOffer(c.agentOffer, ask, reload, dismiss);
    const advice = agentAdvice(c.agent) ?? agentOffer(c.agentOffer, ask, reload);
    return advice ? el('div', { onclick: stop }, [line, advice]) : line;
  }

  /**
   * 🤖 סוכן המחלקה יכול לייעץ, והעצה עוד לא נכתבה — היא נכתבת רק בלחיצה (סבב 2 בחיסכון, 26.11.26).
   * ‎ask‎ — הבקשה לשרת; ‎reload‎ — ציור מחדש אחריה. משותף לכרטיס המשימה.
   */
  function agentOffer(o, ask, reload, dismiss = null) {
    if (!o?.key) return null;
    const btn = el('button.btn.btn-sm', { type: 'button' }, [`${o.icon ?? '🤖'} לשאול את ${o.title}`]);
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      btn.textContent = `${o.icon ?? '🤖'} ${o.title} חושב…`;
      run(btn, ask, reload)().finally(() => { if (btn.isConnected) btn.textContent = `${o.icon ?? '🤖'} לשאול את ${o.title}`; });
    });
    return el('div.ai-closure.ai-advice', { onclick: (e) => e.stopPropagation() }, [
      el('div.ai-closure-main', {}, [el('b', { text: '💡 יש לסוכן עצה איך לסגור' })]),
      el('div.ai-closure-actions', {}, [btn, dismiss].filter(Boolean))
    ]);
  }

  /**
   * 🤖 עצה מסוכן המחלקה — מצטרפת ל-💡 (מס רכישה, שכר, היתר…). מקופלת: שורה
   * אחת, ובלחיצה הטקסט המלא. משותף לכרטיס המשימה.
   */
  function agentAdvice(a, dismiss = null) {
    if (!a?.text) return null;
    const full = el('div.mask-a.ai-advice-text', { style: { display: 'none' }, text: a.text });
    const first = a.text.split(/\n/).map((l) => l.replace(/[*#>-]/g, '').trim()).find(Boolean) ?? '';
    const more = el('button.btn-link', { type: 'button' }, ['עוד']);
    more.addEventListener('click', (e) => { e.stopPropagation(); const open = full.style.display === 'none'; full.style.display = open ? '' : 'none'; more.textContent = open ? 'פחות' : 'עוד'; });
    return el('div.ai-closure.ai-advice', { onclick: (e) => e.stopPropagation() }, [
      el('div.ai-closure-main', {}, [
        el('div', {}, [el('b', { text: `${a.icon ?? '🤖'} ${a.title}: ` }), el('span', { text: first.length > 160 ? `${first.slice(0, 158)}…` : first }), ' ', more]),
        full,
        a.sources?.length ? el('div.mute-sm', { text: `מקורות: ${a.sources.join(' · ')}` }) : null
      ]),
      dismiss
    ]);
  }

  function closureMain(s, c, dismiss, stop, reload) {
    if (c.kind === 'advice') return null;

    if (c.kind === 'self') {
      return el('div.ai-closure', { onclick: stop }, [
        el('div.ai-closure-main', {}, [el('b', { text: '💡 לסגור בעצמך: ' }), el('span', { text: c.steps.join(' · ') })]),
        dismiss
      ]);
    }
    const p = c.primary;
    if (c.kind === 'assign') {
      const give = el('button.btn.btn-sm', { type: 'button' }, [`👤 להעביר ל${p.name}`]);
      give.addEventListener('click', (e) => {
        stop(e);
        run(give, () => API.post(`/api/ai/suggestions/${s.id}/approve`, { people: [{ userId: p.refId, role: 'assignee', checklistIndex: 0 }] }), reload)();
      });
      return el('div.ai-closure', { onclick: stop }, [
        el('div.ai-closure-main', {}, [el('b', { text: `💡 בדרך כלל של ${p.name}` }), p.why ? el('div.mute-sm', { text: p.why }) : null]),
        give, dismiss
      ]);
    }

    const icon = (ch) => (ch === 'whatsapp' ? '💬' : '📧');
    const openAi = (who, channel) => AiTaskView.openDialog({
      suggestionId: s.id,
      instruction: p.instruction,
      contact: { name: who.name, email: who.email, phone: who.phone, type: who.type, refId: who.refId },
      contactFromSystem: true,
      channel,
      onCreated: () => reload()
    });
    const send = el('button.btn.btn-sm.btn-primary', { type: 'button' }, [`${icon(p.channel)} שלח ל${p.name}`]);
    send.title = 'פותח את הפנייה עם הנמען וההוראה — תראו את הנוסח לפני שליחה';
    send.addEventListener('click', (e) => { stop(e); openAi(p, p.channel); });
    const alts = (c.alternatives ?? []).map((a) => el('button.btn.btn-sm.btn-ghost', {
      type: 'button', title: a.why || '', onclick: (e) => { stop(e); openAi(a, a.channel); }
    }, [`או ${icon(a.channel)} ${a.name}`]));
    return el('div.ai-closure', { onclick: stop }, [
      el('div.ai-closure-main', {}, [
        el('div', {}, [el('b', { text: `💡 ${icon(p.channel)} ${p.name}` }), el('span', { text: ` — ${p.instruction}` })]),
        p.why ? el('div.mute-sm', { text: `למה: ${p.why}` }) : null,
        !p.email && !p.phone ? el('div.mute-sm', { text: `אין עדיין כתובת של ${p.name} — תבחרו אותה בחלון הפנייה (או הוסיפו אותה לטבלת "אנשי המקצוע שלי")` }) : null
      ]),
      el('div.ai-closure-actions', {}, [send, ...alts, dismiss])
    ]);
  }

  /**
   * 📧 הצעת תשובה מוכנה — למייל שהשולח מחכה בו לתשובה. "✏️ עריכה ושליחה"
   * פותח את הטיוטה לעריכה; שום דבר לא יוצא בלי לחיצה על "שליחה".
   */
  function replyLine(s, reload) {
    const r = s.data?.reply;
    const stop = (e) => e.stopPropagation();
    // 📉 השולח מחכה לתשובה, והיא לא הוכנה מראש (מינון לפי שימוש) — מכינים בלחיצה
    if (!r && s.data?.replyWanted) {
      const prep = el('button.btn.btn-sm', { type: 'button' }, ['💡 להכין הצעת תשובה']);
      prep.addEventListener('click', (e) => { stop(e); run(prep, () => API.post(`/api/ai/suggestions/${s.id}/reply-prepare`), reload)(); });
      return el('div.ai-closure.ai-reply', { onclick: stop }, [
        el('div.ai-closure-main', {}, [el('b', { text: '📧 השולח מחכה לתשובה ממך' })]),
        el('div.ai-closure-actions', {}, [prep])
      ]);
    }
    if (!r || r.sent || r.dismissed || !r.body) return null;
    const dismiss = el('button.btn.btn-sm.btn-ghost', { type: 'button', title: 'לא צריך לענות — ההצעה יורדת, המשימה נשארת' }, ['✕']);
    dismiss.addEventListener('click', (e) => { stop(e); run(dismiss, () => API.post(`/api/ai/suggestions/${s.id}/reply-dismiss`), reload)(); });
    const open = el('button.btn.btn-sm.btn-primary', { type: 'button' }, ['✏️ עריכה ושליחה']);
    open.addEventListener('click', (e) => { stop(e); replyDialog(s, r, reload); });
    const preview = r.body.replace(/\s+/g, ' ').trim();
    return el('div.ai-closure.ai-reply', { onclick: stop }, [
      el('div.ai-closure-main', {}, [
        el('div', {}, [el('b', { text: `📧 הצעת תשובה ל${r.toName || r.to}: ` }), el('span', { text: preview.length > 140 ? `${preview.slice(0, 138)}…` : preview })]),
        r.missing ? el('div.mute-sm', { text: `⚠️ ${r.missing}` }) : null
      ]),
      el('div.ai-closure-actions', {}, [open, dismiss])
    ]);
  }

  function replyDialog(s, r, reload) {
    const body = el('textarea', { rows: '9' });
    body.value = r.body;
    const send = el('button.btn.btn-primary', { type: 'button' }, ['📧 שליחה']);
    const m = UI.modal({
      title: `📧 תשובה ל${r.toName || r.to}`,
      body: el('div', {}, [
        el('div.mute-sm', { text: r.subject }),
        r.basis?.length ? el('div.mute-sm', { text: `💡 לפי: ${r.basis.join(' · ')}` }) : null,
        r.missing ? el('div.alert.alert-warn.ai-mini', {}, [el('span', { text: '⚠️' }), el('div', { text: r.missing })]) : null,
        body,
        el('div.mute-sm', { text: 'החתימה שלך מ-Gmail תתווסף בשליחה. התשובה יוצאת באותו שרשור, מהתיבה שקיבלה את המייל.' })
      ]),
      footer: [send, el('div.spacer'), el('button.btn', { onclick: () => m.close() }, ['ביטול'])]
    });
    send.addEventListener('click', async () => {
      if (!body.value.trim()) return body.focus();
      if (/\[[^\]]{1,30}\]/.test(body.value) && !confirm('נשארו בטיוטה סוגריים להשלמה (כמו "[מועד]"). לשלוח בכל זאת?')) return;
      send.disabled = true;
      try {
        await API.post('/api/ai/mail-ask/reply/send', { gmailId: r.gmailId, box: r.box ?? 0, body: body.value.trim() });
        await API.post(`/api/ai/suggestions/${s.id}/reply-sent`).catch(() => {});
        m.close();
        UI.success('התשובה נשלחה מתיבת ה-Gmail שלך');
        reload();
      } catch (err) { send.disabled = false; UI.error(err); }
    });
  }

  function autoRow(s, reload) {
    const undo = el('button.btn.btn-sm.btn-ghost', {}, ['ביטול']);
    undo.addEventListener('click', run(undo, () => API.post(`/api/ai/suggestions/${s.id}/undo`), reload));
    return el('div.ai-row', {}, [
      el('div.ai-row-main', { onclick: () => s.taskId && TaskCardView.open(s.taskId) }, [el('b', { text: s.data.title }), fromLine(s)]),
      el('div.ai-row-actions', {}, [undo])
    ]);
  }

  /**
   * "לא משימה" בלחיצה אחת, בלי חלון — כמו ב-Today. ההודעה מאפשרת "ביטול",
   * ולשולח שממנו הגיעה הצעה — גם "לא להציע ממנו עוד" / "לא לסרוק את השיחה"
   * (מהדחייה השנייה מאותו שולח בוואטסאפ האישי — עם הדגשה שזו כבר הפעם השנייה).
   */
  async function rejectNow(s, reload = () => App.refreshView()) {
    await API.post(`/api/ai/suggestions/${s.id}/reject`, {});
    const personal = Boolean(s.data.personal && s.data.chatPhone);
    const label = personal
      ? `${s.senderRejections >= 1 ? '⚠ ' : ''}לא לסרוק את ${s.from.name}`
      : s.from.email ? 'לא להציע ממנו עוד' : null;
    const group = s.data.source === 'whatsapp' && s.data.chatId && !s.data.personal;
    UI.undoToast(group ? `"${s.data.title}" — סומן ✅ בקבוצה "${s.data.groupName}"` : `"${s.data.title}" — לא משימה`, {
      ms: 8000,
      onUndo: async () => {
        await API.post(`/api/ai/suggestions/${s.id}/restore`, {});
        await reload();
      },
      extra: label ? { label, onClick: () => API.post(`/api/ai/suggestions/${s.id}/ignore-sender`, {}) } : null
    });
  }

  async function rejectDialog(s, reload) {
    /*
     * מהוואטסאפ האישי: "לא לסרוק את X מעכשיו". מהדחייה השנייה מאותו שולח —
     * מסומן מראש, עם הסבר למה.
     */
    const personal = Boolean(s.data.personal && s.data.chatPhone);
    const again = personal && s.senderRejections >= 1;
    const ignore = el('input', { type: 'checkbox', checked: again });
    const ok = el('button.btn.btn-primary', {}, ['דחייה']);
    const m = UI.modal({
      title: 'דחיית ההצעה',
      body: el('div', {}, [
        el('p', { text: `"${s.data.title}" לא תיווצר, ולא תוצע שוב.` }),
        personal
          ? el('label.checkbox', {}, [ignore, ` לא לסרוק את השיחה עם ${s.from.name} מעכשיו`])
          : s.from.email ? el('label.checkbox', {}, [ignore, ` לא להציע יותר משימות מ-${s.from.email}`]) : null,
        again ? el('div.mute-sm', { text: `זו כבר הדחייה ה-${s.senderRejections + 1} של הצעה מ${s.from.name}.` }) : null
      ]),
      footer: [ok, el('div.spacer'), el('button.btn', { onclick: () => m.close() }, ['ביטול'])]
    });
    ok.addEventListener('click', run(ok, async () => {
      await API.post(`/api/ai/suggestions/${s.id}/reject`, { ignoreSender: ignore.checked });
      m.close();
    }, reload));
  }

  /** 📤 / 📥 — האם העובד שלח את המייל או קיבל אותו, עם התאריך המלא (מהערה של עובד: "לא ברור אם זה מייל שנשלח") */
  function mailKindLine(s) {
    const when = s.receivedAt ? new Date(s.receivedAt).toLocaleString('he-IL', { weekday: 'long', day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
    return el('div.mute-sm', { text: [s.sent ? '📤 מייל ששלחת' : '📥 מייל שקיבלת', when].filter(Boolean).join(' · ') });
  }

  /**
   * 📧 המייל עצמו — מקופל, נטען מ-Gmail רק בפתיחה הראשונה (כמו "המייל עצמו" בכרטיס המשימה).
   * תקלה — ההודעה מהשרת, ואפשר לסגור ולפתוח שוב כדי לנסות שוב.
   */
  function mailPreview(s) {
    const box = el('div', { style: { marginTop: '6px', padding: '8px 10px', border: '1px solid var(--border, #e2e8f0)', borderRadius: '8px', background: 'var(--surface-2, transparent)' } }, [
      el('div.mute-sm', {}, [el('span.spinner-sm'), ' טוען את המייל…'])
    ]);
    let state = 'idle';
    const details = el('details.source-mail', { style: { marginTop: '6px' } }, [el('summary', { text: '📧 המייל עצמו' }), box]);
    details.addEventListener('toggle', async () => {
      if (!details.open || state === 'loading' || state === 'done') return;
      state = 'loading';
      UI.mount(box, el('div.mute-sm', {}, [el('span.spinner-sm'), ' טוען את המייל…']));
      try {
        const m = await API.get(`/api/ai/suggestions/${s.id}/mail`);
        const when = m.date ? new Date(m.date).toLocaleString('he-IL', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : '';
        UI.mount(box, el('div', {}, [
          el('div', { text: [`מאת: ${m.from || m.fromEmail || ''}${m.from && m.fromEmail ? ` <${m.fromEmail}>` : ''}`, when].filter(Boolean).join(' · ') }),
          m.to ? el('div', { text: `אל: ${m.to}` }) : null,
          el('div', { style: { whiteSpace: 'pre-wrap', marginTop: '6px', maxHeight: '320px', overflow: 'auto' }, text: m.text || '(המייל ריק)' }),
          m.files?.length ? el('div', { style: { marginTop: '6px' }, text: `📎 ${m.files.join(' · ')}` }) : null
        ]));
        state = 'done';
      } catch (err) {
        UI.mount(box, el('div.mute-sm', { text: `⚠️ ${err.message || 'לא הצלחנו להביא את המייל'}` }));
        state = 'idle';
      }
    });
    return details;
  }

  /**
   * עריכה ואישור — כותרת, תקציר, יעד, צ'קליסט ומי מעורב. כל שיוך לעובד אחר
   * נבדק בשרת לפי ההרשאות; מה שלא מורשה ייכשל עם הסבר ולא ייווצר בשקט.
   */
  function editSuggestion(s, reload) {
    const d = s.data;
    const title = el('input', { type: 'text', value: d.title });
    const summary = el('textarea', {});
    summary.value = d.summary ?? '';
    const due = el('input', { type: 'date', value: d.dueDate ?? '' });
    const priority = UI.select([
      { value: 'normal', label: 'רגילה' }, { value: 'high', label: 'גבוהה' }, { value: 'urgent', label: 'דחופה' }, { value: 'low', label: 'נמוכה' }
    ], d.priority ?? 'normal');
    // מקבוצת וואטסאפ — הפרויקט של הקבוצה, נעול: אין ערבוב בין פרויקטים
    const chat = d.source === 'whatsapp';
    const meeting = d.source === 'meeting';
    // 📧 הצעה ממייל (לא מקבוצה, לא מסוכן ולא מפגישה) — "מייל ששלחת / שקיבלת" והמייל עצמו
    const mail = !chat && !meeting && d.source !== 'agent' && Boolean(s.gmailId);
    const project = chat
      ? UI.select([{ value: d.projectId, label: d.projectName }], d.projectId, { disabled: true })
      : UI.select([{ value: '', label: 'ללא פרויקט' }, ...App.state.projects.filter((p) => p.mine).map((p) => ({ value: p.id, label: p.name }))], '');

    // אנשים — שורה לכל אחד, עם תפקיד שאפשר לשנות או להסיר
    const people = (d.people ?? []).map((p) => ({ ...p }));
    // רק מי שמותר לי להקצות לו — אותו סינון של כל בוררי האחראי
    const { near, far } = UI.usersByDepartment();
    const users = [...near, ...far].filter((u) => u.id !== App.state.actor.id);
    const peopleBox = el('div');
    const drawPeople = () => UI.mount(peopleBox, el('div.ai-people', {}, [
      ...people.map((p, i) => {
        const role = UI.select(Object.entries(ROLE_LABEL).filter(([k]) => k !== 'checklist' || p.role === 'checklist').map(([value, label]) => ({ value, label })), p.role);
        role.addEventListener('change', () => { p.role = role.value; });
        return el('div.ai-person', {}, [
          el('b', { text: p.name }), role,
          el('button.btn.btn-sm.btn-ghost', { onclick: () => { people.splice(i, 1); drawPeople(); } }, ['הסרה'])
        ]);
      }),
      addPerson()
    ]));
    function addPerson() {
      const pick = UI.select([{ value: '', label: '+ הוספת עובד/ת' }, ...users.map((u) => ({ value: u.id, label: u.name }))], '');
      pick.addEventListener('change', () => {
        const u = users.find((x) => String(x.id) === pick.value);
        if (u && !people.some((p) => p.userId === u.id && p.role !== 'checklist')) people.push({ userId: u.id, name: u.name, role: 'co_assignee', checklistIndex: 0 });
        drawPeople();
      });
      return pick;
    }
    drawPeople();

    const checklist = el('textarea', { placeholder: 'סעיף בכל שורה' });
    checklist.value = (d.checklist ?? []).join('\n');
    const trust = el('input', { type: 'checkbox', checked: s.trusted });

    const ok = el('button.btn.btn-primary', {}, ['✓ יצירת המשימה']);
    const m = UI.modal({
      title: meeting ? '🎥 משימה מפגישה' : chat ? '💬 משימה מקבוצת וואטסאפ' : '📧 משימה מהמייל',
      size: 'wide',
      body: el('div', {}, [
        el('div.ai-letter', {}, [
          el('div', {}, [el('b', { text: meeting ? d.meetingTitle : chat ? d.groupName : (s.subject || '(ללא נושא)') })]),
          fromLine(s),
          mail ? mailKindLine(s) : null,
          mail ? mailPreview(s) : null
        ]),
        d.warning ? el('div.alert.alert-warn', {}, [el('span', { text: '⚠️' }), el('div', { text: d.warning })]) : null,
        UI.field('כותרת', title),
        UI.field('תקציר', summary, chat ? 'יופיע בתיאור המשימה' : 'יופיע בתיאור המשימה. עמיתים שישויכו יראו את התקציר והכותרת — לא את המייל עצמו'),
        el('div.row', {}, [UI.field('תאריך יעד', due), UI.field('עדיפות', priority), UI.field('פרויקט', project)]),
        UI.field('צ׳קליסט', checklist),
        el('div.ai-section-title', { text: 'מי עוד מעורב' }),
        d.ambiguous?.length ? el('div.mute-sm', { text: `❓ לא ברור למי הכוונה: ${d.ambiguous.join(', ')} — הוסיפו ידנית אם צריך`, style: { marginBottom: '6px' } }) : null,
        peopleBox,
        el('div.mute-sm', { text: 'אחראי/ת — המשימה אצלו/ה, ואת/ה נשאר/ת שותף/ה. שותף/ה — אחראי/ת נוסף/ת. לידיעה — מתויג/ת בהערה ומקבל/ת עדכונים.', style: { margin: '6px 0 10px' } }),
        chat || meeting ? null : el('label.checkbox', {}, [trust, ` מ-${s.from.email} — ליצור ישר בפעם הבאה (רק משימות שכולן שלך)`])
      ]),
      footer: [ok, el('div.spacer'), el('button.btn', { onclick: () => m.close() }, ['ביטול'])]
    });

    ok.addEventListener('click', run(ok, async () => {
      const items = checklist.value.split('\n').map((x) => x.trim()).filter(Boolean);
      const res = await API.post(`/api/ai/suggestions/${s.id}/approve`, {
        title: title.value.trim(),
        summary: summary.value.trim(),
        dueDate: due.value,
        priority: priority.value,
        projectId: project.value || null,
        checklist: items,
        people: people.filter((p) => p.role !== 'checklist' || p.checklistIndex <= items.length),
        trustSender: trust.checked && !s.trusted
      });
      m.close();
      UI.success('המשימה נוצרה');
      App.refreshNotifications();
      if (res.taskId) TaskCardView.open(res.taskId);
    }, reload));
  }

  // ------------------------------------------------------------ משימה ממייל שבוחרים

  /**
   * 📧 בחירת מייל מהתיבה (חיפוש חופשי; ריק — הדואר הנכנס של השבוע) ← הניתוח של הסריקה ← חלון העריכה
   * הרגיל (‎editSuggestion‎). מייל שכבר יש לו הצעה — היא נפתחת; כבר יש עליו משימה — המשימה.
   */
  function pickMailDialog(reload) {
    const q = el('input', { type: 'search', placeholder: 'חיפוש: שם השולח, נושא, מילה מהמייל…' });
    const go = el('button.btn', { type: 'button' }, ['🔍 חיפוש']);
    const list = el('div', { style: { marginTop: '10px', maxHeight: '55vh', overflowY: 'auto' } });
    const STATE = { pending: '💡 יש כבר הצעה', task: '✅ יש כבר משימה' };
    let busy = false;

    async function search() {
      UI.mount(list, el('div.mute-sm', {}, [el('span.spinner-sm'), ' טוען מיילים…']));
      try {
        const r = await API.get(`/api/ai/mail-pick${q.value.trim() ? `?q=${encodeURIComponent(q.value.trim())}` : ''}`);
        UI.mount(list, r.mails.length
          ? el('div', {}, r.mails.map(row))
          : UI.empty(q.value.trim() ? 'לא נמצאו מיילים בחיפוש הזה' : 'אין מיילים בדואר הנכנס מהשבוע האחרון', '📭'));
      } catch (err) {
        UI.mount(list, el('div.alert.alert-warn', {}, [el('span', { text: '📭' }), el('div', { text: err.message })]));
      }
    }

    function row(mail) {
      const main = el('div.ai-row-main', {}, [
        el('b', { text: mail.subject || '(ללא נושא)' }),
        el('div.mute-sm', {}, [
          `מאת ${mail.from.name}`,
          mail.date ? ` · ${UI.relative(mail.date)}` : '',
          mail.mailbox ? el('span', { dir: 'ltr', text: ` · 📬 ${mail.mailbox}` }) : null,
          mail.state ? ` · ${STATE[mail.state]}` : ''
        ])
      ]);
      const r = el('div.ai-row', {}, [main]);
      main.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        r.style.opacity = '0.6';
        UI.mount(main.lastChild, el('span', {}, [el('span.spinner-sm'), ' קורא את המייל ומכין משימה…']));
        try {
          const res = await API.post(`/api/ai/mail-pick/${encodeURIComponent(mail.gmailId)}`, { box: mail.box });
          m.close();
          await reload();
          if (res.task) {
            if (res.task.mine) TaskCardView.open(res.task.id);
            else UI.success(`על המייל הזה כבר קיימת משימה${res.task.ownerName ? ` אצל ${res.task.ownerName}` : ''}`);
            return;
          }
          if (res.created > 1) UI.success(`במייל נמצאו ${res.created} משימות — השאר ממתינות ב"ממתין לאישורך"`);
          editSuggestion(res.suggestion, reload);
        } catch (err) {
          busy = false;
          r.style.opacity = '';
          UI.error(err);
          search();
        }
      });
      return r;
    }

    go.addEventListener('click', search);
    q.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
    const m = UI.modal({
      title: '📧 משימה ממייל שאני בוחר/ת',
      size: 'wide',
      body: el('div', {}, [
        el('p', { style: { marginTop: 0 }, text: 'בחרו מייל מהתיבה שלכם — גם כזה שלא הוצע — והעוזר יכין ממנו משימה לעריכה ואישור.' }),
        el('div.row', {}, [q, go]),
        list
      ]),
      footer: [el('div.spacer'), el('button.btn', { onclick: () => m.close() }, ['סגירה'])]
    });
    search();
    q.focus();
  }

  // ------------------------------------------------------------ סריקה

  function scanDialog(reload) {
    let range = 'yesterday';
    // "עד תאריך" — היום כברירת מחדל (שעון ישראל); "מתאריך" לא יכול להיות אחריו
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem' }).format(new Date());
    const from = el('input', { type: 'date', max: today });
    const to = el('input', { type: 'date', value: today, max: today });
    to.addEventListener('change', () => { from.max = to.value || today; });
    const custom = el('div.row', { style: { display: 'none' } }, [UI.field('מתאריך', from), UI.field('עד תאריך', to)]);
    const seg = el('div.seg', {}, [
      ['yesterday', 'מאתמול'], ['week', 'שבוע אחרון'], ['month', 'חודש אחרון'], ['custom', 'בין תאריכים']
    ].map(([key, label]) => {
      const b = el(`button${key === range ? '.active' : ''}`, { type: 'button' }, [label]);
      b.addEventListener('click', () => {
        range = key;
        for (const x of seg.children) x.classList.toggle('active', x === b);
        custom.style.display = key === 'custom' ? '' : 'none';
      });
      return b;
    }));
    const go = el('button.btn.btn-primary', {}, ['🔍 סריקה']);
    const m = UI.modal({
      title: '🔍 סריקת המייל',
      body: el('div', {}, [
        el('p', { style: { marginTop: 0 }, text: 'רק מיילים שלא נקראו בדואר הנכנס. פרסומות ורשתות חברתיות מדולגות, ומייל שכבר נסרק לא ייסרק שוב.' }),
        seg,
        custom
      ]),
      footer: [go, el('div.spacer'), el('button.btn', { onclick: () => m.close() }, ['ביטול'])]
    });
    go.addEventListener('click', run(go, async () => {
      if (range === 'custom' && !from.value) { from.focus(); throw new Error('נדרש תאריך התחלה'); }
      await API.post('/api/me/gmail/scan', { range, from: from.value, to: to.value });
      m.close();
      UI.success('הסריקה התחילה — ההצעות יופיעו כאן');
    }, reload));
  }

  // ------------------------------------------------------------ חיבור Gmail והעדפות

  /** ‎into‎ — בתוך לשונית ב"⚙ ההגדרות שלי" במקום חלון */
  async function openGmail(onChange = () => {}, { into = null } = {}) {
    let info;
    try {
      info = await API.get('/api/me/gmail');
    } catch (err) {
      return UI.error(err);
    }
    const body = el('div');
    const m = UI.modalOrInline(into, { title: '🔗 חיבור Google ועוזר ה-AI', body, size: 'wide' });

    const refresh = (next) => { info = next; draw(); onChange(); };
    const pref = (key, label, hint) => {
      const box = el('input', { type: 'checkbox', checked: Boolean(info.prefs[key]) });
      box.addEventListener('change', async () => {
        try { refresh(await API.put('/api/me/ai-prefs', { [key]: box.checked })); } catch (err) { box.checked = !box.checked; UI.error(err); }
      });
      return el('div.ai-pref', {}, [el('label.checkbox', {}, [box, ` ${label}`]), hint ? el('div.mute-sm', { text: hint }) : null]);
    };

    /*
     * החתימה מ-Gmail — מה יתווסף בסוף כל מייל שיוצא ממשימון, או למה אין.
     * נטענת בנפרד: קריאת ההגדרות מ-Gmail לוקחת רגע, והחלון לא מחכה לה.
     */
    let sigInfo = null;
    let sigLoading = false;
    const sigSlot = el('div');
    async function loadSignature(fresh = false) {
      try {
        sigInfo = await API.get(`/api/me/gmail/signature${fresh ? '?refresh=1' : ''}`);
      } catch (err) {
        sigInfo = { state: 'error', help: err.message };
      }
      drawSignature();
    }
    function drawSignature() {
      const s = sigInfo;
      const again = el('button.btn.btn-sm', { type: 'button', onclick: (e) => { e.target.disabled = true; loadSignature(true); } }, ['🔄 רענון חתימה']);
      if (!s) return UI.mount(sigSlot, el('div.mute-sm', { text: '✍️ בודק את החתימה ב-Gmail…' }));
      if (s.state === 'ok') {
        const frame = el('iframe.ai-signature', { sandbox: 'allow-same-origin', title: 'החתימה מ-Gmail' });
        frame.srcdoc = `<!DOCTYPE html><html dir="auto"><body style="margin:0;font-family:Arial,sans-serif;font-size:13px;color:#374151">${s.html}</body></html>`;
        return UI.mount(sigSlot, el('div.ai-signature-box', {}, [
          el('div.flex', { style: { gap: '8px', alignItems: 'center' } }, [
            el('span.mute-sm', { text: '✍️ החתימה שלך מ-Gmail — תתווסף בסוף כל מייל שיוצא ממשימון' }), el('div.spacer'), again
          ]),
          frame
        ]));
      }
      if (s.state === 'not_connected') return UI.mount(sigSlot);
      UI.mount(sigSlot, el('div.alert.alert-warn', {}, [
        el('span', { text: '✍️' }),
        el('div', {}, [
          el('b', { text: 'אין חתימה למיילים שיוצאים ממשימון. ' }),
          el('span', { text: s.help ?? '' }),
          s.fallback ? el('div.mute-sm', { style: { marginTop: '4px', whiteSpace: 'pre-line' }, text: `עד אז יתווסף בסוף המייל:\n${s.fallback}` }) : null,
          el('div', { style: { marginTop: '6px' } }, [again])
        ])
      ]));
    }
    /*
     * 🧠 מה למדתי מהתשובות שלך — כללים שנכנסים להצעות התשובה הבאות ("התשלום
     * ב-15 לחודש"). כלל שגוי — מוחקים כאן, או עונים פעם אחת אחרת והוא מתעדכן.
     */
    const rulesSlot = el('div');
    let rules = null;
    async function loadRules() {
      try { rules = (await API.get('/api/me/reply-rules')).rules; } catch { rules = []; }
      drawRules();
    }
    function drawRules() {
      if (!rules?.length) return UI.mount(rulesSlot);
      UI.mount(rulesSlot, el('details.ai-rules', {}, [
        el('summary', { text: `🧠 מה למדתי מהתשובות שלך (${rules.length})` }),
        el('div.mute-sm', { text: 'נכנס להצעות התשובה הבאות, גם לשולחים אחרים. ענית אחרת — הכלל מתעדכן לבד.' }),
        ...rules.map((r) => {
          const del = el('button.btn.btn-sm.btn-ghost', { type: 'button', title: 'לא נכון — למחוק' }, ['✕']);
          del.addEventListener('click', async () => {
            del.disabled = true;
            try { await API.del(`/api/me/reply-rules/${r.id}`); rules = rules.filter((x) => x.id !== r.id); drawRules(); } catch (err) { del.disabled = false; UI.error(err); }
          });
          return el('div.ai-rule', {}, [
            el('div', { style: { flex: '1', minWidth: '0' } }, [el('b', { text: `${r.topic}: ` }), r.rule, r.example ? el('div.mute-sm', { text: `כתבת: "${r.example}"` }) : null]),
            del
          ]);
        })
      ]));
    }
    const rulesBox = () => {
      if (rules === null) { rules = undefined; loadRules(); }
      drawRules();
      return rulesSlot;
    };

    const signatureBox = () => {
      if (!sigInfo && !sigLoading) { sigLoading = true; loadSignature(); }
      drawSignature();
      return sigSlot;
    };

    /*
     * Timeless — אסימון אישי (my.timeless.day/api-token), או הארגוני מהשרת
     * (‎TIMELESS_ACCESS_TOKEN‎) למי שלא חיבר. הסוכנים "סיכום שיחה", "הכנה לשיחה"
     * ו"מצב לקוח" קוראים ממנו פגישות ותמלולים. בארגוני: הנהלה — הכול, עובד — שלו.
     */
    const tlSlot = el('div');
    let tl = null;
    async function loadTimeless() {
      try { tl = await API.get('/api/me/timeless'); } catch { tl = { connected: false }; }
      drawTimeless();
    }
    function drawTimeless() {
      if (!tl) return UI.mount(tlSlot, el('div.mute-sm', { text: 'בודק…' }));
      if (tl.connected && tl.source === 'org') {
        return UI.mount(tlSlot, el('div.flex', { style: { gap: '8px', alignItems: 'center' } }, [
          el('span', { text: '✅' }),
          el('span', { text: `מחובר דרך החשבון הארגוני — ${tl.scope === 'all' ? 'כל פגישות הארגון' : 'הפגישות שהשתתפת בהן'}. אפשר לבקש "סכם את השיחה עם…"` })
        ]));
      }
      if (tl.connected) {
        const off = el('button.btn.btn-sm.btn-ghost', { type: 'button' }, ['ניתוק']);
        off.addEventListener('click', async () => { try { tl = await API.del('/api/me/timeless'); drawTimeless(); } catch (err) { UI.error(err); } });
        return UI.mount(tlSlot, el('div.flex', { style: { gap: '8px', alignItems: 'center' } }, [el('span', { text: '✅' }), el('span', { text: 'מחובר — אפשר לבקש "סכם את השיחה עם…"' }), el('div.spacer'), off]));
      }
      const token = el('input', { type: 'password', placeholder: 'האסימון מ-my.timeless.day/api-token', autocomplete: 'off' });
      const save = el('button.btn.btn-sm.btn-primary', { type: 'button' }, ['חיבור']);
      save.addEventListener('click', async () => {
        if (!token.value.trim()) return token.focus();
        save.disabled = true;
        try { tl = await API.put('/api/me/timeless', { token: token.value.trim() }); UI.success('Timeless חובר'); drawTimeless(); } catch (err) { save.disabled = false; UI.error(err); }
      });
      UI.mount(tlSlot, el('div', {}, [
        tl.state === 'revoked' ? el('div.alert.alert-warn', {}, [el('span', { text: '🔄' }), el('div', { text: 'האסימון כבר לא תקף — חברו מחדש.' })]) : null,
        el('div.flex', { style: { gap: '8px' } }, [token, save]),
        el('div.mute-sm', { text: 'האסימון נשמר מוצפן ואינו מוצג שוב. רק הפגישות שלך.' })
      ]));
    }
    const timelessSection = () => { if (!tl) loadTimeless(); else drawTimeless(); return tlSlot; };

    /*
     * איזו תיבה מתחברת. עובד מחלקתי נכנס עם Gmail פרטי, אבל התיבה שנסרקת היא
     * של הארגון — וההסכמה ב-Google צריכה להינתן ממנה. מי שאין לו עדיין מייל
     * ארגוני שמור כותב אותו כאן; Google נפתח ישר על החשבון הזה.
     */
    const workMailboxBox = () => {
      const go = (email) => { location.href = `/api/me/gmail/connect${email ? `?email=${encodeURIComponent(email)}` : ''}`; };
      if (info.workEmail && !info.loginIsPersonal) return el('a.btn.btn-primary', { href: '/api/me/gmail/connect' }, ['חיבור Google']);
      const input = el('input', { type: 'email', dir: 'ltr', value: info.workEmail ?? '', placeholder: 'bedek@eshel.co.il', style: { maxWidth: '280px' } });
      const btn = el('button.btn.btn-primary', { type: 'button' }, ['חיבור Google']);
      const submit = () => {
        const v = input.value.trim().toLowerCase();
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) { input.focus(); return UI.toast('כתבו את המייל הארגוני / המחלקתי', 'error'); }
        go(v === (info.workEmail ?? '') ? '' : v);
      };
      btn.addEventListener('click', submit);
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } });
      return el('div', {}, [
        el('div.alert.alert-info.ai-mini', {}, [el('span', { text: '🏢' }), el('div', {}, [
          el('b', { text: 'מחברים את המייל הארגוני / המחלקתי — לא את ה-Gmail הפרטי. ' }),
          'הכניסה למשימון נשארת עם החשבון שלך; הדואר, היומן ואנשי הקשר — מהתיבה של הארגון. במסך של Google בחרו בחשבון הזה.'
        ])]),
        UI.field('המייל הארגוני / המחלקתי', input),
        btn
      ]);
    };

    function draw() {
      const c = info.connection;
      const connectBox = !info.enabled
        ? el('div.alert.alert-warn', {}, [el('span', { text: '⚠️' }), el('div', { text: 'חיבור Google אינו מוגדר בשרת. מנהל המערכת צריך להגדיר אותו — ראו "הגדרת Gmail ו-AI".' })])
        : !c || c.state !== 'ok'
          ? el('div', {}, [
              c?.state === 'revoked' ? el('div.alert.alert-warn', {}, [el('span', { text: '📭' }), el('div', { text: c.error || 'החיבור בוטל — יש לחבר מחדש' })]) : null,
              el('p', { style: { marginTop: 0 } }, [
                'אישור אחד ב-Google, ל',
                el('b', { text: 'דואר, יומן ואנשי קשר' }),
                ':'
              ]),
              el('ul.google-what', {}, [
                el('li', { text: '📧 Gmail — מיילים של משימות AI ייצאו מהתיבה שלך (רק מה שאישרת) ויישארו אצלך ב"דואר יוצא"; התשובות ייקלטו; מיילים שלא נקראו יהפכו להצעות משימה. משימון לא מוחק ולא מסמן כנקרא.' }),
                el('li', { text: '📅 יומן — הפגישות של היום ב-Today. ההרשאה כוללת כתיבה לפיצ\'רים עתידיים; כרגע משימון רק קורא.' }),
                el('li', { text: '👥 אנשי קשר — בחירת נמען במשימת AI בלי להקליד מייל וטלפון, ושמירת איש קשר חדש בלחיצה.' })
              ]),
              el('div.mute-sm', { style: { marginBottom: '10px' }, text: 'במסך של Google — סמנו את כל התיבות.' }),
              workMailboxBox()
            ])
          : el('div', {}, [
              // חיבור מלפני היומן ואנשי הקשר — אישור אחד נוסף משלים אותו
              c.missing?.some((k) => ['calendar', 'contacts'].includes(k))
                ? el('div.alert.alert-warn', {}, [el('span', { text: '🔄' }), el('div', {}, [
                    `חסר בחיבור: ${[c.missing.includes('calendar') ? 'יומן' : null, c.missing.includes('contacts') ? 'אנשי קשר' : null].filter(Boolean).join(' ו')}. `,
                    el('a', { href: '/api/me/gmail/connect' }, ['חיבור מחדש']),
                    ' — אותו מסך של Google, לסמן את כל התיבות.'
                  ])])
                : null,
              !c.canSend
                ? el('div.alert.alert-warn', {}, [el('span', { text: '✉️' }), el('div', {}, [
                    'התיבה מחוברת לקריאה בלבד, ולכן מיילים של משימות AI לא יוצאים ממנה. ',
                    el('a', { href: '/api/me/gmail/connect' }, ['חיבור מחדש עם הרשאת שליחה'])
                  ])])
                : null,
              signatureBox(),
              rulesBox(),
              el('div.flex', { style: { gap: '8px', alignItems: 'center' } }, [
                el('span', { text: '✅' }), el('b', { text: c.email }),
                el('span.mute-sm', { text: [c.scopes?.mail ? (c.canSend ? '📧 קריאה ושליחה' : '📧 קריאה') : null, c.scopes?.calendar ? '📅 יומן' : null, c.scopes?.contacts ? '👥 אנשי קשר' : null].filter(Boolean).join(' · ') }),
                el('span.mute-sm', { text: c.lastScanAt ? `סריקה אחרונה ${UI.relative(c.lastScanAt)}` : 'עוד לא נסרקה' }),
                el('div.spacer'),
                (() => {
                  const b = el('button.btn.btn-sm.btn-ghost', {}, ['ניתוק']);
                  b.addEventListener('click', async () => {
                    if (!await UI.confirm('לנתק את Google? הסריקה תיפסק, תזכורות במייל לא ייצאו, היומן ייעלם מ-Today, אנשי הקשר יימחקו ממשימון, וההרשאה תבוטל גם ב-Google.', { danger: true, okText: 'ניתוק' })) return;
                    // זיכרון העבודה — שואלים בזמן הניתוק אם למחוק גם אותו
                    const mc = info.memory?.counts ?? {};
                    const hasMemory = mc.people || mc.events || mc.docs || (info.memory && info.memory.state !== 'idle');
                    const forget = hasMemory
                      ? await UI.confirm('למחוק גם את זיכרון העבודה (אנשי קשר, רשומות ומסמכים שהעוזר למד מהמייל)? אם תשאיר אותו — הוא יחכה לחיבור הבא.', { okText: 'למחוק', cancelText: 'להשאיר' })
                      : false;
                    try { refresh(await API.del(`/api/me/gmail${forget ? '?forget=1' : ''}`)); } catch (err) { UI.error(err); }
                  });
                  return b;
                })()
              ]),
              accountsBox(c),
              info.scanEnabled
                ? el('div.mute-sm', { style: { marginTop: '6px' }, text: `סריקה אוטומטית כל בוקר ב-${info.scanTime}, עד ${info.dailyLimit} מיילים ביום.` })
                : el('div.mute-sm', { style: { marginTop: '6px' }, text: 'סריקת המיילים כבויה כרגע במסך הניהול.' }),
              info.scanEnabled ? el('button.btn.btn-sm.mt', { onclick: () => { m.close(); scanDialog(onChange); } }, ['🔍 סרוק עכשיו']) : null,
              contactsLine()
            ]);
      const memoryBox = c?.state === 'ok' && info.memory ? MailMemoryView.section(info.memory, onChange) : null;
      const timelessBox = timelessSection();

      /**
       * חשבונות Google נוספים — כל אחד נסרק, נכנס לתובנות, לאנשי הקשר
       * וליומן, ואפשר לשלוח ממנו. ניתוק — רק של החשבון הנוסף.
       */
      /** מה מצאה הסריקה האחרונה — כדי ש"אין הצעות" לא ייראה כמו תקלה שקטה */
      function scanSummary(p) {
        if (!p || p.total === undefined) return '';
        const found = (p.suggested ?? 0) + (p.auto ?? 0);
        return [
          ` · ${p.total} מיילים שלא נקראו`,
          ` · ${found} הצעות`,
          p.capped ? ' · הגיעה לתקרה היומית' : '',
          p.errors ? ` · ${p.errors} שגיאות` : ''
        ].join('');
      }

      function accountsBox(main) {
        const rows = (main.accounts ?? []).map((a) => {
          const off = el('button.btn.btn-sm.btn-ghost', {}, ['ניתוק']);
          off.addEventListener('click', async () => {
            if (!await UI.confirm(`לנתק את ${a.email}? הסריקה ממנו תיפסק, אנשי הקשר והיומן שלו ייעלמו ממשימון, וההרשאה תבוטל גם ב-Google. התיבה הראשית נשארת.`, { danger: true, okText: 'ניתוק' })) return;
            try { refresh(await API.del(`/api/me/gmail/accounts/${a.box}`)); } catch (err) { UI.error(err); }
          });
          const ok = a.state === 'ok';
          return el('div.flex', { style: { gap: '8px', alignItems: 'center', flexWrap: 'wrap', marginTop: '6px' } }, [
            el('span', { text: ok ? '📬' : '⚠️' }), el('b', { dir: 'ltr', text: a.email }),
            ok
              ? el('span.mute-sm', { text: [a.scopes?.mail ? (a.canSend ? '📧 קריאה ושליחה' : '📧 קריאה') : null, a.scopes?.calendar ? '📅 יומן' : null, a.scopes?.contacts ? '👥 אנשי קשר' : null].filter(Boolean).join(' · ') })
              : el('a.mute-sm', { href: '/api/me/gmail/connect?add=1', text: `${a.error || 'החיבור פג'} — חיבור מחדש` }),
            ok ? el('span.mute-sm', { text: a.scanning ? 'נסרקת עכשיו…' : a.lastScanAt ? `סריקה אחרונה ${UI.relative(a.lastScanAt)}${scanSummary(a.progress)}` : 'עוד לא נסרקה' }) : null,
            ok && a.scopes && !a.scopes.mail ? el('span.mute-sm.text-warn', { text: 'לא אושרה קריאת דואר — התיבה לא נסרקת. חברו שוב וסמנו את כל התיבות.' }) : null,
            el('div.spacer'),
            off
          ]);
        });
        return el('div.mt', {}, [
          rows.length ? el('div.mute-sm', { text: 'חשבונות נוספים:' }) : null,
          ...rows,
          el('div.flex.mt', { style: { gap: '8px', alignItems: 'center', flexWrap: 'wrap' } }, [
            el('a.btn.btn-sm', { href: '/api/me/gmail/connect?add=1' }, ['➕ הוספת חשבון Google']),
            el('span.mute-sm', { text: 'תיבה נוספת נסרקת להצעות משימה, נכנסת לתובנות, לאנשי הקשר וליומן, ואפשר לשלוח ממנה.' })
          ])
        ]);
      }

      /** אנשי הקשר: כמה סונכרנו, מתי, ורענון */
      function contactsLine() {
        const g = info.contacts;
        if (!g?.available) return null;
        const counts = g.counts ?? {};
        const parts = [
          counts.contacts !== undefined ? `${counts.contacts} שמורים` : null,
          counts.directory !== undefined ? `${counts.directory} בספריית הארגון` : null,
          counts.other !== undefined ? `${counts.other} שהתכתבת איתם` : null
        ].filter(Boolean);
        const sync = el('button.btn.btn-sm', { disabled: g.running }, [g.running ? 'מסתנכרן…' : '🔄 רענון']);
        sync.addEventListener('click', async () => {
          sync.disabled = true;
          try {
            await API.post('/api/me/google/contacts/sync');
            UI.success('אנשי הקשר מסתנכרנים ברקע');
            setTimeout(async () => { try { info = await API.get('/api/me/gmail'); draw(); } catch { /* נשאר */ } }, 4000);
          } catch (err) {
            sync.disabled = false;
            UI.error(err);
          }
        });
        return el('div.flex.mt', { style: { gap: '8px', flexWrap: 'wrap' } }, [
          el('span', { text: '👥' }),
          el('span.mute-sm', { text: g.lastSyncAt ? `אנשי קשר: ${parts.join(' · ') || g.total} · עודכן ${UI.relative(g.lastSyncAt)}` : 'אנשי הקשר עוד לא סונכרנו' }),
          sync,
          g.error ? el('span.mute-sm.text-warn', { text: g.error }) : null
        ]);
      }

      const senderRows = info.senders.map((x) => {
        const b = el('button.btn.btn-sm.btn-ghost', {}, ['הסרה']);
        b.addEventListener('click', async () => { try { refresh(await API.put('/api/me/mail-senders', { email: x.email, mode: null })); } catch (err) { UI.error(err); } });
        return el('div.ai-person', {}, [el('span', { text: x.mode === 'trust' ? '⭐' : '🚫' }), el('bdi', { text: x.email }), el('span.mute-sm', { text: x.mode === 'trust' ? 'נוצר ישר' : 'לא מציעים' }), el('div.spacer'), b]);
      });

      UI.mount(body,
        el('div.ai-section-title', { text: 'חשבון Google' }),
        connectBox,
        memoryBox ? el('div.ai-section-title', { text: '🧠 זיכרון העבודה מהמייל', style: { marginTop: '16px' } }) : null,
        memoryBox,
        el('div.ai-section-title', { text: '🎥 Timeless — הקלטות ותמלולים מ-Zoom', style: { marginTop: '16px' } }),
        timelessBox,
        el('div.ai-section-title', { text: 'העדפות', style: { marginTop: '16px' } }),
        pref('approveReminders', 'כל תזכורת שלי מחכה לאישור לפני שיוצאת',
          'כבוי: אחרי שאישרת את הפנייה הראשונה, התזכורות יוצאות לבד — ובכל בוקר רואים "היום יוצאים" ואפשר לעצור. אפשר לשנות גם לכל משימה בנפרד.'),
        pref('mailAutoCreate', 'ליצור משימות מהמייל בלי אישור',
          'רק משימות שכולן שלך — בלי עובדים נוספים ובלי פנייה החוצה. הן מופיעות תחת "נוספו לבד" עם ביטול.'),
        info.senders.length ? el('div.ai-section-title', { text: 'שולחים', style: { marginTop: '16px' } }) : null,
        ...senderRows
      );
    }
    draw();
  }

  /** החזרה מ-Google אחרי חיבור התיבה — ‎?gmail=connected‎ או ‎?gmailError=…‎ */
  function handleReturn() {
    const q = new URLSearchParams(location.search);
    if (!q.has('gmail') && !q.has('gmailError')) return;
    const error = q.get('gmailError');
    history.replaceState(null, '', location.pathname);
    if (error) {
      UI.toast(`חיבור Google נכשל: ${error}`, 'error');
      return;
    }
    const added = /^added:(.+)$/.exec(q.get('gmail') ?? '');
    UI.success(added ? `החשבון ${added[1]} נוסף — דואר, יומן ואנשי קשר` : 'חשבון Google חובר — דואר, יומן ואנשי קשר');
    setTimeout(() => scanDialog(() => HomeView.reload()), 300);
  }

  return { load, card, openGmail, scanDialog, pickMailDialog, handleReturn, editSuggestion, rejectDialog, rejectNow, meetingRow, closureLine, agentAdvice, agentOffer };
})();
