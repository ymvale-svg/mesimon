'use strict';
/**
 * 🗂 נקודות הקצה של משימון פריוריטי (‎/priority‎) — ‎/api/priority/*‎.
 *
 * האפיון: "אפיון — משימון פריוריטי (דשבורד).md".
 *   • ‎GET  /api/priority/me‎        — כל עובד: לאילו מסמכים ולאילו חברות הוא מורשה, והאם הוא מנהל.
 *   • ‎GET|PUT /api/priority/settings‎ — מנהלי מערכת: חיבור, חברות, ברירות מחדל. הסיסמה לעולם לא נשלחת חזרה.
 *   • ‎POST /api/priority/settings/test‎ — בדיקת חיבור (קריאה בלבד).
 *   • ‎GET|PUT|DELETE /api/priority/settings/logo/:code‎ — 🖼 לוגו לכל חברה (למכתבים); ‎…/settings/stamp/:code‎ — ✍️ החותמת.
 *   • ‎GET|PUT /api/priority/access‎  — מנהלי מערכת: מטריצת ההרשאות. מי שנפתחה לו הרשאה — מקבל הודעה בבוט (‎access-notice.js‎).
 *   • ‎GET  /api/priority/log‎       — יומן השינויים בהגדרות ובהרשאות.
 *   • ‎GET  /api/priority/finance-log‎ — 🧾 מנהלי מערכת: יומן הפעולות הכספיות בלוח התשלומים (‎finance-audit.js‎).
 *   • ‎GET|POST /api/priority/parts/:token‎ — 💬 בלי התחברות (האסימון מהמייל): מנהלת הרכש עונה לעובד על מק"טים לבנייה.
 *   • ‎GET /api/priority/pricelist‎, ‎POST /api/priority/pricelist/:id‎ — 🏷️ פריטים למחירון: רק מי שברשימה "רכש — מחירונים" ומנהלי מערכת.
 *   • ‎GET /api/priority/payments‎ — 💰 תשלומים ל-15: הנהלה ומחלקת כספים — הכל; מנהל מחלקה — המחלקה שלו; עובד — מה שיזם.
 *     ‎?format=xlsx‎ — אותו סינון, כקובץ אקסל. ‎?view=closing‎ — 🔗 סגירת חשבוניות (כספים): שולם ועוד בלי חשבונית ספק.
 *   • ‎GET /api/priority/payments?format=pdf‎ — 📦 ייצוא עם נספחים (כספים): לפי הסינון — הטבלה, דף חוצץ לכל שורה והסריקות מפריוריטי.
 *   • ‎GET /api/priority/payments/transfers‎ — 🏦 מוכנות להעברה (כספים): הטיוטות, אקסל; ‎POST …/transfers/close‎ — הפיכה לפקודה.
 *     ‎GET …/payments/letter?ref=‎ — ✉️ הוראת העברה: החלון; ‎POST …/payments/letter‎ — ה-PDF (מכתב לבנק, ממולא ומחושב).
 *     ✏️ ‎POST …/payments/letter/bank‎ — חשבון בנק / IBAN מהחלון לכרטיס הספק בפריוריטי (16.12.26).
 *     ✍️ ‎POST …/payments/letter/sign‎ — שליחה למורשי החתימה; ‎GET …/letter/signed?ref=‎ — ה-PDF החתום (הכפתור הירוק); ‎POST …/payments/letters‎ — מצב ההוראות (לעדכון בלי רענון); ‎DELETE …/letter/sign/:id‎ — ביטול. ‎/api/priority/sign/:token‎ (+‎/pdf‎, ‎/reject‎) —
 *     הדף לחתימה, בלי התחברות.
 *     ‎GET …/payments/missing-banks‎ — ספקים בלוח בלי חשבון בנק בכרטיס (להשלמה בפריוריטי).
 *   • ‎POST /api/priority/payments/move‎ — 📅 להעביר שורה ל-15 אחר (כספים).
 *     ‎POST …/payments/planned-date‎ — 📅 "תאריך לתשלום" במשימון; ‎POST …/planned-date/priority‎ — כתיבה לפריוריטי, רק עם ‎confirm: true‎.
 *     ‎POST …/payments/closing/nag‎ — תזכורת לספק: לשלוח / להפסיק / מייל.
 *   • טור המיילים והגרירה (‎priority-docs.js‎): ‎/api/priority/inbox‎, ‎/api/priority/docs‎ — כל עובד, רק שלו.
 *   • ✍️ "ממתין לאישורך" (‎priority-waiting.js‎): ‎GET /api/priority/waiting‎, ‎POST …/waiting/refresh‎, ‎GET …/waiting/:id/check‎ —
 *     כל עובד, רק מה שהוא החותם הבא בו (פריוריטי קובע — בלי מטריצת ההרשאות, הוחלט 24.11.26).
 *     מנהלי מערכת: ‎GET …/waiting/admin‎, ‎PUT …/waiting/types/:screen‎, ‎POST …/waiting/map‎.
 *   • 🏗️ פרויקטים ומנהלים (‎project-depts.js‎) — מנהלי מערכת: ‎GET /api/priority/projects‎, ‎PUT /api/priority/projects‎
 *     📑 רשימות הפרויקט מאקסל (‎project-lists.js‎): ‎GET / PUT / DELETE /api/priority/projects/lists/:company/:project‎
 *     (‎{ company, code, name, departmentId }‎) — פרויקט בפריוריטי ← מחלקה; מנהל המחלקה ומי שמעליו רואים את מסמכי הפרויקט.
 *   • 📎 תיבת החשבוניות (‎invoice-inbox.js‎) — מנהלי מערכת: ‎GET /api/priority/invoice-box‎, ‎GET …/invoice-box/connect‎ (ל-Google),
 *     ‎POST …/invoice-box/mark‎ (תיבה נוספת קיימת), ‎POST …/invoice-box/scan‎, ‎DELETE …/invoice-box/:id‎.
 */
const Settings = require('../priority').PrioritySettings;
const Access = require('../priority').PriorityAccess;
const AccessNotice = require('../priority').AccessNotice;
const Docs = require('../priority').PriorityDocs;
const Waiting = require('../priority').PriorityWaiting;
const Projects = require('../priority').ProjectDepts;
const ProjectLists = require('../priority').ProjectLists;
const Desk = require('../priority').PriorityDesk;
const PaidList = require('../priority').PaidList;
const Usage = require('../priority').PriorityUsage;
const PdParts = require('../priority').PdParts;
const PoPricelist = require('../priority').PoPricelist;
const Payments = require('../priority').Payments;
const PlannedPayDate = require('../priority').PlannedPayDate;
const ToInvoice = require('../priority').ToInvoice;
const ToPayment = require('../priority').ToPayment;
const FinanceAudit = require('../priority').FinanceAudit;
const TransferBatch = require('../priority').TransferBatch;
const TransferPackage = require('../priority').TransferPackage;
const TransferLetter = require('../priority').TransferLetter;
const TransferSign = require('../priority').TransferSign;
const MailInvoices = require('../priority').MailInvoices;
const Closing = require('../priority').InvoiceClosing;
const InvoiceInbox = require('../priority').InvoiceInbox;
const Gmail = require('../integrations').Gmail;
const Priority = require('../integrations').Priority;
const { HttpError, badRequest, forbidden, notFound, readJson, sendJson, sendUntrustedFile, parseUrl } = require('../core').HttpKit;

const userOnly = (ctx) => {
  const actor = ctx.requireActor();
  if (actor.type !== 'user') throw forbidden();
  return actor;
};
const adminOnly = (ctx) => {
  const actor = userOnly(ctx);
  if (!Access.isAdmin(actor)) throw forbidden('רק מנהלי מערכת מנהלים את הגדרות פריוריטי וההרשאות');
  return actor;
};
const asBad = (fn) => {
  try { return fn(); } catch (err) { throw err?.status ? err : badRequest(err.message); }
};
const who = (actor) => ({ id: actor.id, name: actor.name });
/** שגיאה עם ‎status‎ מ-‎priority-docs.js‎ — כמו שהיא; אחרת 400 */
const docErr = (err) => (err instanceof HttpError ? err : new HttpError(err?.status ?? 400, err?.message ?? 'שגיאה'));
const docs = async (fn) => { try { return await fn(); } catch (err) { throw docErr(err); } };

function register(router) {
  // 💬 מק"טים לבנייה — מנהלת הרכש עונה לעובד ("המק"ט כבר קיים"), מהקישור במייל. בלי התחברות — מוגן באסימון
  router.get('/api/priority/parts/:token', async (req, res, ctx) => {
    const v = PdParts.forBuyer(ctx.params.token);
    if (!v) throw new HttpError(404, 'הקישור אינו תקין');
    sendJson(res, 200, v);
  });
  router.post('/api/priority/parts/:token', async (req, res, ctx) => {
    const b = await readJson(req);
    sendJson(res, 200, await docs(() => PdParts.buyerAnswer(ctx.params.token, b)));
  });

  router.get('/api/priority/me', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const a = Access.of({ id: actor.id, role: actor.role });
    const all = Settings.companies();
    const codes = a.companies === null ? all.map((c) => c.code) : a.companies;
    sendJson(res, 200, {
      name: actor.name,
      admin: Access.isAdmin(actor),
      docs: Access.DOCS.map((d) => ({ key: d.key, label: d.label, ready: d.ready, report: Boolean(d.report), allowed: a.docs.includes(d.key) })),
      // 💰 תשלומים ל-15: ‎all‎ — הכל בחברות שלו; ‎mine‎ — רק מה שהוא יזם
      payments: Access.can(actor, 'payments') ? 'all' : 'mine',
      companies: all.filter((c) => codes.includes(c.code) && !c.test).map((c) => ({ code: c.code, name: c.name })),
      allCompanies: a.companies === null,
      connected: Priority.isEnabled(),
      // 🏷️ כמה הצעות למחירון מחכות; ‎null‎ — העובד אינו ברשימה "רכש — מחירונים"
      pricelist: PoPricelist.openCount(actor.id)
    });
  });

  router.get('/api/priority/pricelist', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    sendJson(res, 200, await docs(() => PoPricelist.forScreen(actor.id)));
  });

  // 🔙 סריקה לאחור — ההזמנות של מנהלת הרכש מתאריך ‎{ since }‎ (06.12.26)
  router.post('/api/priority/pricelist/backfill', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    sendJson(res, 200, await docs(() => PoPricelist.startBackfill(actor.id, { since: b?.since })));
  });

  // 📒 פתיחת מחירון לספק בלי מחירון ‎{ company, supname }‎ (06.12.26)
  router.post('/api/priority/pricelist/open-list', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    sendJson(res, 200, await docs(() => PoPricelist.openList(actor.id, { company: b?.company, supname: b?.supname })));
  });

  router.post('/api/priority/pricelist/:id', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    sendJson(res, 200, await docs(() => PoPricelist.act(actor.id, ctx.params.id, b)));
  });

  router.get('/api/priority/settings', async (req, res, ctx) => {
    adminOnly(ctx);
    sendJson(res, 200, { ...Settings.forDisplay(), payTerms: Priority.PAY_TERMS, taxCodes: Priority.TAX_CODES, pdTypes: Priority.PD_TYPES });
  });

  router.put('/api/priority/settings', async (req, res, ctx) => {
    const actor = adminOnly(ctx);
    const b = await readJson(req);
    sendJson(res, 200, asBad(() => Settings.save(b, { by: who(actor) })));
  });

  // 🖼 לוגו לחברה (לראש המכתבים) ו-✍️ חותמת (על חתימת המנכ"ל בסוף סבב החתימות). ‎PUT‎ ‎{ data }‎ (‎data:‎ URL או base64; לוגו —
  // PNG / JPG, חותמת — PNG שקוף; עד 2MB) · ‎DELETE‎ · ‎GET‎ — התמונה
  for (const kind of Object.keys(Settings.IMAGES)) {
    const label = Settings.IMAGES[kind].label;
    router.get(`/api/priority/settings/${kind}/:code`, async (req, res, ctx) => {
      adminOnly(ctx);
      const l = Settings.imageOf(kind, ctx.params.code);
      if (!l) throw notFound(`אין ${label} לחברה`);
      res.writeHead(200, { 'content-type': l.mime, 'content-length': l.buf.length, 'cache-control': 'no-store' });
      res.end(l.buf);
    });
    router.put(`/api/priority/settings/${kind}/:code`, async (req, res, ctx) => {
      const actor = adminOnly(ctx);
      const b = await readJson(req);
      const buf = Buffer.from(String(b?.data ?? '').split(',').pop(), 'base64');
      sendJson(res, 200, asBad(() => Settings.setImage(kind, ctx.params.code, buf, { by: who(actor) })));
    });
    router.delete(`/api/priority/settings/${kind}/:code`, async (req, res, ctx) => {
      const actor = adminOnly(ctx);
      sendJson(res, 200, asBad(() => Settings.clearImage(kind, ctx.params.code, { by: who(actor) })));
    });
  }

  // 📊 צריכת הטרנזקציות של החודש (‎?month=YYYY-MM‎) — לגרף במסך ההגדרות
  router.get('/api/priority/usage', async (req, res, ctx) => {
    adminOnly(ctx);
    const m = parseUrl(req).searchParams.get('month');
    sendJson(res, 200, Usage.month({ month: /^\d{4}-\d{2}$/.test(m ?? '') ? m : null }));
  });

  router.post('/api/priority/settings/test', async (req, res, ctx) => {
    adminOnly(ctx);
    const b = await readJson(req).catch(() => ({}));
    if (!Priority.isEnabled()) return sendJson(res, 200, { ok: false, error: 'חסרים שם משתמש או סיסמה' });
    const list = Settings.companies();
    const company = list.find((c) => c.code === b?.company)?.code ?? list.find((c) => !c.test)?.code ?? list[0]?.code;
    try {
      await Priority.ping(company);
      sendJson(res, 200, { ok: true, company });
    } catch (err) {
      sendJson(res, 200, { ok: false, company, error: err.message });
    }
  });

  router.get('/api/priority/access', async (req, res, ctx) => {
    adminOnly(ctx);
    sendJson(res, 200, { ...Access.matrix(), companies: Settings.companies().filter((c) => !c.test) });
  });

  router.put('/api/priority/access', async (req, res, ctx) => {
    const actor = adminOnly(ctx);
    const b = await readJson(req);
    const { changes, granted } = asBad(() => Access.saveRows(b?.rows));
    Settings.note(Settings.DEFAULT_ORG, who(actor), changes);
    // 🔓 נפתחה הרשאה — העובד מקבל הודעה מיד בבוט (אין בוט / טלפון — התראה במשימון)
    const notified = await AccessNotice.send(granted).catch((err) => { console.error('[משימון] הודעה על הרשאה:', err.message); return []; });
    sendJson(res, 200, { ...Access.matrix(), companies: Settings.companies().filter((c) => !c.test), changes, notified });
  });

  // ---------------------------------------------------------------- 🏗️ פרויקטים ומנהלים
  router.get('/api/priority/projects', async (req, res, ctx) => {
    adminOnly(ctx);
    const v = await Projects.adminView();
    const lists = ProjectLists.summary();
    for (const p of v.projects) p.lists = lists.get(`${p.company}:${p.code}`) ?? null;
    sendJson(res, 200, v);
  });
  router.put('/api/priority/projects', async (req, res, ctx) => {
    const actor = adminOnly(ctx);
    const b = await readJson(req);
    const r = await docs(() => Projects.set(actor, b ?? {}));
    Settings.note(Settings.DEFAULT_ORG, who(actor), [`פרויקט ${r.code} (${r.company}): ${r.departmentId ? `מחלקה — ${r.managers.join(', ') || 'בלי מנהל'}` : 'הוסר השיוך'}`]);
    sendJson(res, 200, r);
  });

  // 📑 רשימות הפרויקט מאקסל (תתי פרקים ומשאבים לדרישת רכש בבוט, 10.12.26): ‎GET …/lists/:company/:project‎ — תבנית / מה שהועלה
  // (אקסל) · ‎PUT‎ ‎{ data (base64), file }‎ — העלאה · ‎DELETE‎ — חזרה להכל מפריוריטי
  router.get('/api/priority/projects/lists/:company/:project', async (req, res, ctx) => {
    adminOnly(ctx);
    const { company, project } = ctx.params;
    const buf = await ProjectLists.template(company, project);
    const name = `רשימות פרויקט ${company} ${project}.xlsx`;
    res.writeHead(200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-length': buf.length,
      'content-disposition': `attachment; filename="project-lists-${encodeURIComponent(company)}-${encodeURIComponent(project)}.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'cache-control': 'private, no-cache'
    });
    res.end(buf);
  });
  router.put('/api/priority/projects/lists/:company/:project', async (req, res, ctx) => {
    const actor = adminOnly(ctx);
    const { company, project } = ctx.params;
    const b = await readJson(req);
    const buf = Buffer.from(String(b?.data ?? '').split(',').pop(), 'base64');
    let r;
    try { r = await ProjectLists.upload(company, project, buf, { file: b?.file ?? '', by: who(actor) }); } catch (err) {
      if (err instanceof ProjectLists.ListError) return sendJson(res, 400, { error: err.message });
      throw err;
    }
    Settings.note(Settings.DEFAULT_ORG, who(actor), [`פרויקט ${project} (${company}): אקסל רשימות — ${r.chapters.length} תתי פרקים, ${r.resources.length} משאבים`]);
    sendJson(res, 200, { chapters: r.chapters.length, resources: r.resources.length, file: r.file, at: r.at, by: r.by, warnings: r.warnings });
  });
  router.delete('/api/priority/projects/lists/:company/:project', async (req, res, ctx) => {
    const actor = adminOnly(ctx);
    const { company, project } = ctx.params;
    ProjectLists.clear(company, project);
    Settings.note(Settings.DEFAULT_ORG, who(actor), [`פרויקט ${project} (${company}): אקסל הרשימות הוסר — הכל מפריוריטי`]);
    sendJson(res, 200, { ok: true });
  });

  // ---------------------------------------------------------------- 💰 תשלומים ל-15
  router.get('/api/priority/payments', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const sp = parseUrl(req).searchParams;
    const f = {
      bucket: sp.get('bucket') || '', type: sp.get('type') || '', company: sp.get('company') || '', project: sp.get('project') || '',
      supplier: sp.get('supplier') || '', mine: sp.get('mine') === '1', refresh: sp.get('refresh') === '1', view: sp.get('view') || ''   // ריק — ברירת המחדל לפי המשתמש (‎Payments.report‎)
    };
    // 📦 ייצוא עם נספחים (07.12.26): אותו סינון ← PDF — הטבלה, ולכל שורה דף חוצץ וכל הסריקות מפריוריטי
    if (sp.get('format') === 'pdf') {
      try {
        const p = await TransferPackage.build(actor, f);
        res.writeHead(200, {
          'content-type': 'application/pdf',
          'content-length': p.buf.length,
          'content-disposition': `attachment; filename="payments-attachments.pdf"; filename*=UTF-8''${encodeURIComponent(p.fileName)}`,
          'cache-control': 'private, no-cache'
        });
        return res.end(p.buf);
      } catch (err) {
        if (!(err instanceof TransferPackage.PackageError)) throw err;
        return sendJson(res, err.status ?? 400, { error: err.message });
      }
    }
    // 🚦 הוראת העברה בכל שורה: נשלחה לחתימה (אדום) / אושרה (ירוק)
    const withLetters = (r) => { if (r.toPayment) r.toPayment.letters = TransferSign.statusesOf((r.items ?? []).map((i) => i.ref)); return r; };
    // ✅ האריח "שולם" (16.12.26) — בממתין לתשלום: סכום החודש והחודשים (‎paid-list.js‎)
    const withPaid = (r) => { if (r.view === 'pending') r.paidTile = PaidList.tile(actor); return r; };
    if (sp.get('format') !== 'xlsx') return sendJson(res, 200, withPaid(withLetters(await Payments.report(actor, f))));
    // 🧾 ייצוא לאקסל — ביומן הפעולות הכספיות (#376), גם כשנכשל. ‎ref‎ — הסינון; ‎amount‎ — סך השורות בש"ח
    // ‎view‎ — מה שהוצג בפועל (בלי ‎view‎ — ברירת המחדל של המשתמש)
    const refOf = (view) => Object.entries({ view, bucket: f.bucket, type: f.type, project: f.project, mine: f.mine ? '1' : '' }).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(' ');
    const audit = { actor, action: 'export-xlsx', company: f.company, supplier: f.supplier, ref: refOf(f.view) };
    let r, buf;
    try {
      r = withLetters(await Payments.report(actor, f));
      buf = Payments.toXlsx(r, { banks: ToPayment.allowed(actor) });
    } catch (err) {
      FinanceAudit.record({ ...audit, error: err });
      throw err;
    }
    FinanceAudit.record({ ...audit, ref: refOf(r.view), doc: `${r.items.length} שורות`, amount: r.totals?.all?.ils ?? null });
    res.writeHead(200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-length': buf.length,
      'content-disposition': `attachment; filename="payments-${r.today}.xlsx"; filename*=UTF-8''${encodeURIComponent(`תשלומים ${r.today}.xlsx`)}`,
      'cache-control': 'private, no-cache'
    });
    res.end(buf);
  });

  // 🧾 "חשבונית ספק" (כספים ומנהל מערכת): החלון — הצעות (חשבוניות מהמייל לפי ח.פ., קבלות של אותו ספק); היצירה — טיוטא בפריוריטי
  router.get('/api/priority/payments/to-invoice', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    try {
      sendJson(res, 200, await ToInvoice.options(actor, parseUrl(req).searchParams.get('ref')));
    } catch (err) {
      if (!(err instanceof ToInvoice.ToInvoiceError)) throw err;
      sendJson(res, err.status ?? 400, { error: err.message });
    }
  });
  router.post('/api/priority/payments/to-invoice', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, await ToInvoice.create(actor, b?.ref, { refs: b?.refs, booknum: b?.booknum, mailId: b?.mailId, date: b?.date, details: b?.details, account: b?.account, scanToken: b?.scanToken, allocation: b?.allocation, payments: b?.payments, force: Boolean(b?.force), net: b?.net, part: b?.part, project: b?.project }));
    } catch (err) {
      if (!(err instanceof ToInvoice.ToInvoiceError)) throw err;
      sendJson(res, err.status ?? 400, { error: err.message, link: err.link ?? null, ivnum: err.ivnum ?? null, need: err.need ?? null, suggest: err.suggest ?? '', duplicate: err.duplicate ?? null });
    }
  });
  // 🔗 תשלום בלי חשבונית + חשבונית ספק פתוחה באותו סכום — רק לשייך (סעיף 15): ‎{ ref, ivnum }‎
  router.post('/api/priority/payments/to-invoice/link-existing', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, await ToInvoice.linkExisting(actor, b?.ref, b?.ivnum));
    } catch (err) {
      if (!(err instanceof ToInvoice.ToInvoiceError)) throw err;
      sendJson(res, err.status ?? 400, { error: err.message, link: err.link ?? null });
    }
  });
  // 📥 סגירת חשבוניות — החשבוניות מתיבת האינבויס שעוד לא נפתחה מהן חשבונית ספק (צד שמאל, לגרירה לשורה)
  router.get('/api/priority/payments/closing/inbox', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    if (!ToInvoice.allowed(actor)) throw forbidden('רק מחלקת כספים ומנהל המערכת');
    const cos = Access.paymentCompanies(actor, Settings.companies().filter((c) => !c.test).map((c) => c.code));
    sendJson(res, 200, { items: Closing.inbox(cos) });
  });
  // 🧾 מהאינבויס, בלי שורה (17.12.26): חשבונית ספק מרכזת מחשבונית מס — בלי שיוך לתשלום. ‎GET‎ — החלון; ‎POST‎ — טיוטא בפריוריטי
  const inboxErr = (res, err) => {
    if (!(err instanceof ToInvoice.ToInvoiceError)) throw err;
    sendJson(res, err.status ?? 400, { error: err.message, link: err.link ?? null, ivnum: err.ivnum ?? null, need: err.need ?? null, suppliers: err.suppliers ?? null, duplicate: err.duplicate ?? null });
  };
  router.get('/api/priority/payments/closing/inbox/:id/invoice', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const sp = parseUrl(req).searchParams;
    try { sendJson(res, 200, await ToInvoice.mailOptions(actor, ctx.params.id, { company: sp.get('company') || '', supname: sp.get('supname') || '' })); } catch (err) { inboxErr(res, err); }
  });
  router.post('/api/priority/payments/closing/inbox/:id/invoice', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, await ToInvoice.createFromMail(actor, ctx.params.id, { company: b?.company, supname: b?.supname, booknum: b?.booknum, date: b?.date, details: b?.details,
        account: b?.account, allocation: b?.allocation, force: Boolean(b?.force), net: b?.net, part: b?.part, project: b?.project }));
    } catch (err) { inboxErr(res, err); }
  });
  router.get('/api/priority/payments/closing/inbox/:id/file', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    if (!ToInvoice.allowed(actor)) throw forbidden('רק מחלקת כספים ומנהל המערכת');
    let f;
    try { f = await Closing.inboxFile(ctx.params.id); } catch (err) {
      console.warn('[closing-inbox] הורדת הקובץ נכשלה:', err.message);
      throw new HttpError(502, 'לא הצלחתי להוריד את הקובץ מהמייל — נסו שוב בעוד כמה דקות');
    }
    if (!f) throw new HttpError(404, 'החשבונית לא נמצאה');
    sendUntrustedFile(res, f); // 🛡️ הסוג שהשולח הצהיר לא קובע — HTML/SVG יורדים, לא נפתחים באתר
  });
  // ✅ "שולם" ביד (כספים ומנהל מערכת) — יוצא מ"ממתין לתשלום"; ‎undo‎ — מחזיר
  router.post('/api/priority/payments/confirm-paid', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, await Payments.confirmPaid(actor, b?.ref, { undo: Boolean(b?.undo) }));
    } catch (err) {
      if (!err.status) throw err;
      sendJson(res, err.status, { error: err.message });
    }
  });
  // ❌ "לא זה" — הצעה שאינה נכונה (כספים ומנהל מערכת)
  router.post('/api/priority/payments/not-this', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, Payments.rejectGuess(actor, b?.ref));
    } catch (err) {
      if (!err.status) throw err;
      sendJson(res, err.status, { error: err.message });
    }
  });
  // 📅 להעביר שורה ל-15 אחר (כספים ומנהל מערכת): ‎{ ref, to }‎ — ‎to‎ ריק: חזרה למועד המחושב
  router.post('/api/priority/payments/move', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, await Payments.movePayDay(actor, b?.ref, b?.to));
    } catch (err) {
      if (!err.status) throw err;
      sendJson(res, err.status, { error: err.message });
    }
  });
  // 🙋 מנהל מחלקה מרשה לעובד במחלקה להזיז תשלומים: ‎{ userId, on }‎
  router.post('/api/priority/payments/movers', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, Payments.setMover(actor, b?.userId, Boolean(b?.on)));
    } catch (err) {
      if (!err.status) throw err;
      sendJson(res, err.status, { error: err.message });
    }
  });
  // 📅 "תאריך לתשלום" (כספים ומנהל מערכת, 17.12.26): ‎{ ref, date }‎ — במשימון בלבד; ‎date‎ ריק — חזרה למועד המחושב
  router.post('/api/priority/payments/planned-date', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, PlannedPayDate.set(actor, b?.ref, b?.date));
    } catch (err) {
      if (!err.status) throw err;
      sendJson(res, err.status, { error: err.message });
    }
  });
  // 📅 …ולפריוריטי — רק אחרי אישור מפורש: ‎{ ref, confirm: true }‎ (בלי ‎confirm‎ — 428 עם השאלה, ושום דבר לא נכתב)
  router.post('/api/priority/payments/planned-date/priority', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, await PlannedPayDate.writeToPriority(actor, b?.ref, { confirm: b?.confirm === true }));
    } catch (err) {
      if (!err.status) throw err;
      sendJson(res, err.status, { error: err.message, question: err.question ?? null });
    }
  });
  // 🔒 סגירת הרשימה ל-15 (כספים ומנהל מערכת): ‎{ reopen }‎ — ‎true‎: פתיחה מחדש
  router.post('/api/priority/payments/close-run', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, b?.reopen ? await Payments.reopenRun(actor) : await Payments.closeRun(actor));
    } catch (err) {
      if (!err.status) throw err;
      sendJson(res, err.status, { error: err.message });
    }
  });
  // 🔗 סגירת חשבוניות — תזכורת לספק: ‎{ key: "חברה:ספק", action: send | stop | resume | email, email }‎
  router.post('/api/priority/payments/closing/nag', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, await Closing.nagAction(actor, b?.key, { action: b?.action, email: b?.email }));
    } catch (err) {
      if (!(err instanceof Closing.ClosingError)) throw err;
      sendJson(res, err.status ?? 400, { error: err.message });
    }
  });
  // 🔗 שיוך רטרואקטיבי לתשלום שכבר יצא (כספים): ‎GET ?ref=‎ — התשלומים של הספק; ‎POST { ref, payment }‎ — "שולם" בו
  router.get('/api/priority/payments/link', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    try { sendJson(res, 200, Payments.linkOptions(actor, parseUrl(req).searchParams.get('ref'))); } catch (err) { if (!err.status) throw err; sendJson(res, err.status, { error: err.message }); }
  });
  router.post('/api/priority/payments/link', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try { sendJson(res, 200, await Payments.linkPayment(actor, b?.ref, b?.payment, { payer: b?.payer ?? '' })); } catch (err) { if (!err.status) throw err; sendJson(res, err.status, { error: err.message }); }
  });
  // 📄 סריקה שנגררה לחלון: ‎{ ref, name, mime, data (base64) }‎ ← מספר, הקצאה, סכום, תאריך, כפילות
  router.post('/api/priority/payments/to-invoice/scan', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, await ToInvoice.scan(actor, b?.ref, { name: b?.name, mime: b?.mime, data: b?.data }));
    } catch (err) {
      if (!(err instanceof ToInvoice.ToInvoiceError)) throw err;
      sendJson(res, err.status ?? 400, { error: err.message });
    }
  });

  // 💸 "תשלום" (כספים ומנהל מערכת): העברה בנקאית / המחאה בטיוטא, לפני שיש חשבונית — החלון והיצירה (‎to-payment.js‎)
  router.get('/api/priority/payments/to-payment', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const sp = parseUrl(req).searchParams;
    try {
      sendJson(res, 200, await ToPayment.options(actor, sp.get('ref'), sp.get('kind') || 'bt'));
    } catch (err) {
      if (!(err instanceof ToPayment.ToPaymentError)) throw err;
      sendJson(res, err.status ?? 400, { error: err.message });
    }
  });
  router.post('/api/priority/payments/to-payment', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, await ToPayment.create(actor, b?.ref, { kind: b?.kind, refs: b?.refs, amount: b?.amount, cashname: b?.cashname, payDate: b?.payDate, checknum: b?.checknum }));
    } catch (err) {
      if (!(err instanceof ToPayment.ToPaymentError)) throw err;
      sendJson(res, err.status ?? 400, { error: err.message, need: err.need ?? null });
    }
  });

  // 🏦 "מוכנות להעברה" (כספים): הטיוטות שהוכנו מהלוח; ‎?refresh=1‎ — מפריוריטי; ‎?format=xlsx‎ — אקסל; ‎POST …/close { keys, date }‎ — הפיכה לפקודה
  router.get('/api/priority/payments/transfers', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const sp = parseUrl(req).searchParams;
    let r;
    try {
      r = sp.get('refresh') === '1' ? await TransferBatch.refresh(actor) : TransferBatch.list(actor);
    } catch (err) {
      if (!(err instanceof TransferBatch.BatchError)) throw err;
      return sendJson(res, err.status ?? 400, { error: err.message });
    }
    if (sp.get('format') !== 'xlsx') return sendJson(res, 200, r);
    const buf = TransferBatch.toXlsx(r);
    res.writeHead(200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-length': buf.length,
      'content-disposition': `attachment; filename="transfers-${r.today}.xlsx"; filename*=UTF-8''${encodeURIComponent(`מוכנות להעברה ${r.today}.xlsx`)}`,
      'cache-control': 'private, no-cache'
    });
    res.end(buf);
  });
  router.post('/api/priority/payments/transfers/close', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, await TransferBatch.close(actor, b?.keys, { date: b?.date }));
    } catch (err) {
      if (!(err instanceof TransferBatch.BatchError)) throw err;
      sendJson(res, err.status ?? 400, { error: err.message });
    }
  });

  // ✅ "שולם" (16.12.26): כל התשלומים לספקים — לפי חודש התשלום, חיפוש על כל החודשים, סינון; אקסל (‎format=xlsx‎); ‎/detail‎ — פרטי התשלום
  const paidFilter = (sp) => ({ month: sp.get('month') || '', q: sp.get('q') || '', company: sp.get('company') || '', project: sp.get('project') || '',
    initiator: sp.get('initiator') || '', kind: sp.get('kind') || '' });
  router.get('/api/priority/payments/paid', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const sp = parseUrl(req).searchParams;
    const f = paidFilter(sp);
    if (sp.get('format') !== 'xlsx') return sendJson(res, 200, PaidList.report(actor, f));
    const audit = { actor, action: 'export-xlsx', company: f.company, ref: Object.entries({ view: 'paid', ...f }).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join(' ') };
    let r, buf;
    try { r = PaidList.report(actor, f); buf = PaidList.toXlsx(r); } catch (err) { FinanceAudit.record({ ...audit, error: err }); throw err; }
    FinanceAudit.record({ ...audit, doc: `${r.items.length} תשלומים`, amount: r.totals.ils });
    const name = `שולם — ${PaidList.monthLabel(r.month)}.xlsx`;
    res.writeHead(200, {
      'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'content-length': buf.length,
      'content-disposition': `attachment; filename="paid.xlsx"; filename*=UTF-8''${encodeURIComponent(name)}`,
      'cache-control': 'private, no-cache'
    });
    res.end(buf);
  });
  router.get('/api/priority/payments/paid/detail', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const d = await PaidList.detail(actor, parseUrl(req).searchParams.get('key') || '');
    if (!d) throw notFound('התשלום לא נמצא');
    sendJson(res, 200, d);
  });

  router.get('/api/priority/payments/missing-banks', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    if (!ToPayment.allowed(actor)) return sendJson(res, 403, { error: 'רק מחלקת כספים, ההנהלה ומנהל המערכת' });
    const sp = parseUrl(req).searchParams;
    const r = await Payments.report(actor, { bucket: sp.get('bucket') || '', company: sp.get('company') || '', view: 'pending' });
    sendJson(res, 200, { suppliers: TransferLetter.missingBanks(r.items) });
  });
  router.get('/api/priority/payments/letter', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    try {
      const ref = parseUrl(req).searchParams.get('ref');
      const o = await TransferLetter.options(actor, ref);
      const co = Settings.companies().find((c) => c.code === o.company);
      sendJson(res, 200, { ...o, sign: TransferSign.statusOf(ref), signers: (co?.signers ?? []).length, signMode: co?.signMode ?? 'all' });
    } catch (err) {
      if (!(err instanceof TransferLetter.LetterError)) throw err;
      sendJson(res, err.status ?? 400, { error: err.message });
    }
  });
  // ✏️ "שמירה בכרטיס הספק" (16.12.26): חשבון בנק / IBAN שנכתב בחלון ← כרטיס הספק בפריוריטי
  router.post('/api/priority/payments/letter/bank', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try { sendJson(res, 200, await TransferLetter.saveSupplierBank(actor, b ?? {})); } catch (err) {
      if (!(err instanceof TransferLetter.LetterError)) throw err;
      sendJson(res, err.status ?? 400, { error: err.message });
    }
  });
  // ✍️ שליחה לחתימה (‎transfer-sign.js‎): ‎POST …/letter/sign‎ — מה שבחלון ועוד ‎channel‎; ‎DELETE …/letter/sign/:id‎ — ביטול
  const signErr = (res, err) => {
    if (!(err instanceof TransferLetter.LetterError) && !(err instanceof TransferSign.SignError)) throw err;
    sendJson(res, err.status ?? 400, { error: err.message });
  };
  router.post('/api/priority/payments/letter/sign', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try { sendJson(res, 200, { sign: await TransferSign.start(actor, b ?? {}) }); } catch (err) { signErr(res, err); }
  });
  // 🚦 מצב ההוראות שנשלחו לחתימה (‎{ refs: [...] }‎ ← ‎{ letters: { [ref]: status } }‎) — הכפתור בלוח מתעדכן בלי רענון
  router.post('/api/priority/payments/letters', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    if (!ToPayment.allowed(actor)) throw forbidden('רק מחלקת כספים, ההנהלה ומנהל המערכת');
    const b = await readJson(req);
    const refs = Array.isArray(b?.refs) ? b.refs.slice(0, 500) : [];
    sendJson(res, 200, { letters: TransferSign.statusesOf(refs) });
  });
  // ✅ הכפתור הירוק: ה-PDF החתום (‎?ref=‎) — ישר להורדה
  router.get('/api/priority/payments/letter/signed', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    if (!ToPayment.allowed(actor)) throw forbidden('רק מחלקת כספים, ההנהלה ומנהל המערכת');
    const f = await TransferSign.signedPdf(parseUrl(req).searchParams.get('ref'));
    if (!f) throw notFound('אין הוראת העברה מאושרת לשורה הזו');
    res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': f.buf.length, 'cache-control': 'no-store',
      'content-disposition': `attachment; filename="transfer-order-signed.pdf"; filename*=UTF-8''${encodeURIComponent(f.fileName)}` });
    res.end(f.buf);
  });
  router.delete('/api/priority/payments/letter/sign/:id', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    if (!ToPayment.allowed(actor)) throw forbidden('רק מחלקת כספים, ההנהלה ומנהל המערכת');
    try { sendJson(res, 200, { sign: TransferSign.cancel(actor, ctx.params.id) }); } catch (err) { signErr(res, err); }
  });
  // הדף לחתימה (‎/sign.html?t=…‎) — בלי התחברות, מוגן באסימון של מורשה החתימה
  router.get('/api/priority/sign/:token', async (req, res, ctx) => {
    const v = TransferSign.view(ctx.params.token);
    if (!v) throw notFound('הקישור אינו תקין או שפג תוקפו');
    sendJson(res, 200, v);
  });
  router.get('/api/priority/sign/:token/pdf', async (req, res, ctx) => {
    const f = await TransferSign.pdfOf(ctx.params.token);
    if (!f) throw notFound('הקישור אינו תקין או שפג תוקפו');
    res.writeHead(200, { 'content-type': 'application/pdf', 'content-length': f.buf.length, 'cache-control': 'no-store',
      'content-disposition': `inline; filename="transfer-order.pdf"; filename*=UTF-8''${encodeURIComponent(f.fileName)}` });
    res.end(f.buf);
  });
  router.post('/api/priority/sign/:token', async (req, res, ctx) => {
    const b = await readJson(req);
    try { sendJson(res, 200, await TransferSign.sign(ctx.params.token, b ?? {})); } catch (err) { signErr(res, err); }
  });
  router.post('/api/priority/sign/:token/reject', async (req, res, ctx) => {
    const b = await readJson(req);
    try { sendJson(res, 200, await TransferSign.reject(ctx.params.token, b ?? {})); } catch (err) { signErr(res, err); }
  });
  router.post('/api/priority/payments/letter', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      const r = await TransferLetter.build(actor, b ?? {});
      res.writeHead(200, {
        'content-type': 'application/pdf',
        'content-length': r.buf.length,
        'content-disposition': `attachment; filename="transfer-order.pdf"; filename*=UTF-8''${encodeURIComponent(r.fileName)}`,
        'cache-control': 'private, no-cache'
      });
      res.end(r.buf);
    } catch (err) {
      if (!(err instanceof TransferLetter.LetterError)) throw err;
      sendJson(res, err.status ?? 400, { error: err.message });
    }
  });
  // ↩️ "להחזיר לקולט" — קבלה על כרטיס ספק לא נכון: הודעה לעובדים שהעבירו אותה לתשלום
  router.post('/api/priority/payments/to-invoice/return', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, await ToInvoice.returnToInitiator(actor, b?.ref, b?.note));
    } catch (err) {
      if (!(err instanceof ToInvoice.ToInvoiceError)) throw err;
      sendJson(res, err.status ?? 400, { error: err.message });
    }
  });

  // 📎 חשבונית מהמייל שהותאמה לשורה — הקובץ, לצפייה (כספים ומנהל מערכת)
  router.get('/api/priority/payments/mail-invoice/:id/file', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    if (!ToInvoice.allowed(actor)) throw forbidden('רק מחלקת כספים ומנהל המערכת');
    let f;
    try {
      f = await ToInvoice.mailFile(actor, parseUrl(req).searchParams.get('ref'), ctx.params.id);
    } catch (err) {
      if (err instanceof ToInvoice.ToInvoiceError) return sendJson(res, err.status ?? 400, { error: err.message });
      console.warn('[mail-invoice] הורדת הקובץ מהמייל נכשלה:', err.message);
      throw new HttpError(502, 'לא הצלחתי להוריד את הקובץ מהמייל — נסו שוב בעוד כמה דקות');
    }
    if (!f) throw new HttpError(404, 'החשבונית לא נמצאה');
    sendUntrustedFile(res, f); // 🛡️ הסוג שהשולח הצהיר לא קובע — HTML/SVG יורדים, לא נפתחים באתר
  });

  // ---------------------------------------------------------------- 📎 תיבת החשבוניות (מנהלי מערכת)
  router.get('/api/priority/invoice-box', async (req, res, ctx) => {
    adminOnly(ctx);
    sendJson(res, 200, { enabled: Gmail.isEnabled(), ...InvoiceInbox.status() });
  });

  // ניווט (קישור), לא קריאת API — אל מסך ההסכמה של Google; החזרה — ל-‎/priority/settings‎ (‎api.js‎)
  router.get('/api/priority/invoice-box/connect', async (req, res, ctx) => {
    const actor = adminOnly(ctx);
    if (!Gmail.isEnabled()) throw badRequest('חיבור Google אינו מוגדר בשרת');
    res.writeHead(302, { location: Gmail.authorizeUrl(req, { id: actor.id }, { purpose: Gmail.INVOICES }), 'cache-control': 'no-store' });
    res.end();
  });

  router.post('/api/priority/invoice-box/mark', async (req, res, ctx) => {
    adminOnly(ctx);
    const b = await readJson(req);
    if (!InvoiceInbox.mark(b.box)) throw badRequest('התיבה לא נמצאה, או שהיא כבר תיבת חשבוניות');
    sendJson(res, 200, InvoiceInbox.status());
  });

  router.post('/api/priority/invoice-box/scan', async (req, res, ctx) => {
    adminOnly(ctx);
    InvoiceInbox.tick().catch((err) => console.error('[משימון] תיבת החשבוניות:', err.message));
    sendJson(res, 202, { ok: true });
  });

  router.delete('/api/priority/invoice-box/:id', async (req, res, ctx) => {
    adminOnly(ctx);
    if (!(await InvoiceInbox.disconnect(ctx.params.id))) throw new HttpError(404, 'התיבה לא נמצאה');
    sendJson(res, 200, InvoiceInbox.status());
  });

  // ---------------------------------------------------------------- טור המיילים והגרירה
  router.get('/api/priority/inbox', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    sendJson(res, 200, { items: Docs.inbox(actor) });
  });

  router.post('/api/priority/inbox/:id/take', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    sendJson(res, 201, { doc: await docs(() => Docs.take(actor, ctx.params.id, String(b.doc ?? ''))) });
  });

  router.post('/api/priority/inbox/:id/dismiss', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    await docs(() => Docs.dismiss(actor, ctx.params.id));
    sendJson(res, 200, { ok: true });
  });

  router.get('/api/priority/docs', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const doc = parseUrl(req).searchParams.get('doc') || null;
    sendJson(res, 200, { items: Docs.list(actor, { doc }), counts: Docs.counts(actor) });
  });

  router.post('/api/priority/docs', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    sendJson(res, 201, { doc: await docs(() => Docs.upload(actor, b)) });
  });

  router.get('/api/priority/docs/:id/file', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const f = await docs(() => Docs.file(actor, ctx.params.id));
    res.writeHead(200, {
      'content-type': f.mime,
      'content-length': f.buf.length,
      'content-disposition': `${f.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'cache-control': 'private, no-cache',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "frame-ancestors 'self'"
    });
    res.end(f.buf);
  });

  router.delete('/api/priority/docs/:id', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    await docs(() => Docs.remove(actor, ctx.params.id));
    sendJson(res, 200, { ok: true });
  });

  router.post('/api/priority/docs/:id/bot', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    sendJson(res, 200, { doc: await docs(() => Docs.toBot(actor, ctx.params.id)) });
  });

  // ---------------------------------------------------------------- עבודה מתוך המסך (אותו מנוע כמו הבוט)
  router.post('/api/priority/desk/start', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    try {
      sendJson(res, 200, await Desk.start(actor, Number(b.id), { force: Boolean(b.force) }));
    } catch (err) {
      if (err?.status === 409) return sendJson(res, 409, { error: err.message, open: err.open });
      throw docErr(err);
    }
  });

  router.get('/api/priority/desk/file/:id', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const f = await docs(() => Desk.fileOf(actor, ctx.params.id));
    res.writeHead(200, { 'content-type': f.mime, 'content-length': f.buf.length, 'cache-control': 'private, no-cache', 'x-content-type-options': 'nosniff', 'content-security-policy': "frame-ancestors 'self'" });
    res.end(f.buf);
  });

  router.get('/api/priority/desk/:flow', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const docId = parseUrl(req).searchParams.get('doc');
    sendJson(res, 200, await docs(() => Desk.state(actor, ctx.params.flow, { docId: docId ? Number(docId) : null })));
  });

  router.post('/api/priority/desk/:flow/file', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    sendJson(res, 200, await docs(() => Desk.sendFile(actor, ctx.params.flow, b, { attach: b.attach !== false })));
  });

  router.post('/api/priority/docs/:id/pages', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    sendJson(res, 200, { doc: await docs(() => Docs.addPage(actor, ctx.params.id, b)) });
  });

  router.post('/api/priority/desk/:flow/say', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    const b = await readJson(req);
    sendJson(res, 200, await docs(() => Desk.say(actor, ctx.params.flow, b.text)));
  });

  // ---------------------------------------------------------------- ✍️ ממתין לאישורך
  router.get('/api/priority/waiting', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    sendJson(res, 200, await Waiting.forUser(actor.id));
  });
  router.post('/api/priority/waiting/refresh', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    sendJson(res, 200, await docs(() => Waiting.refresh(actor.id)));
  });
  router.get('/api/priority/waiting/admin', async (req, res, ctx) => {
    adminOnly(ctx);
    sendJson(res, 200, await Waiting.adminView());
  });
  // 🔄 מנהלי מערכת: "בדוק עכשיו" — כל המסכים מחדש, וסבב (מסך שנפתח בפריוריטי נכנס מיד, 03.12.26)
  router.post('/api/priority/waiting/recheck', async (req, res, ctx) => {
    adminOnly(ctx);
    sendJson(res, 200, await docs(() => Waiting.recheck()));
  });
  router.get('/api/priority/waiting/:id/check', async (req, res, ctx) => {
    const actor = userOnly(ctx);
    sendJson(res, 200, await docs(() => Waiting.check(actor.id, ctx.params.id)));
  });
  router.put('/api/priority/waiting/types/:screen', async (req, res, ctx) => {
    adminOnly(ctx);
    const b = await readJson(req);
    sendJson(res, 200, await docs(() => Waiting.setType(ctx.params.screen, { name: b?.name, on: b?.on })));
  });
  router.post('/api/priority/waiting/map', async (req, res, ctx) => {
    adminOnly(ctx);
    const b = await readJson(req);
    sendJson(res, 200, await docs(() => Waiting.mapUser(b?.login, b?.userId)));
  });

  // 🧾 יומן הפעולות הכספיות בלוח התשלומים (#376) — מנהלי מערכת בלבד
  router.get('/api/priority/finance-log', async (req, res, ctx) => {
    adminOnly(ctx);
    sendJson(res, 200, { items: FinanceAudit.list({ limit: parseUrl(req).searchParams.get('limit') || 200 }) });
  });
  router.get('/api/priority/log', async (req, res, ctx) => {
    adminOnly(ctx);
    sendJson(res, 200, { items: Settings.history().slice(0, 100) });
  });
}

module.exports = { register };
