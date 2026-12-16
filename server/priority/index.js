'use strict';
/**
 * פריוריטי — קבלת סחורה, דרישת רכש, אישורים, הזמנות רכש, בקשות להצעת מחיר.
 *
 * קובץ הכניסה של התחום — הדרך היחידה לגשת אליו מתחום אחר: ‎const { X } = require('../priority')‎.
 * כל מודול נטען רק כשמבקשים אותו (getter), כך שסדר הטעינה זהה לייבוא ישיר.
 * קבצים בתוך התחום מייבאים זה את זה ישירות.
 */
module.exports = {
  get GoodsReceipt() { return require('./goods-receipt'); },
  get GrPdf() { return require('./gr-pdf'); },
  get PurchaseDemand() { return require('./purchase-demand'); },
  get FlowConverse() { return require('./flow-converse'); },
  get FastMode() { return require('./fast-mode'); },
  get PdReturn() { return require('./pd-return'); },
  get PdParts() { return require('./pd-parts'); },
  get BuyerNotices() { return require('./buyer-notices'); },
  get PriorityPrefs() { return require('./priority-prefs'); },
  get PriorityLists() { return require('./priority-lists'); },
  get PrioritySettings() { return require('./priority-settings'); },
  get PriorityAccess() { return require('./priority-access'); },
  get AccessNotice() { return require('./access-notice'); },
  get PriorityDocs() { return require('./priority-docs'); },
  get PriorityChain() { return require('./priority-chain'); },
  get PriorityDesk() { return require('./priority-desk'); },
  get Payments() { return require('./payments'); },
  get PaymentsPaid() { return require('./payments-paid'); },
  get PaymentsNotify() { return require('./payments-notify'); },
  get FinanceAudit() { return require('./finance-audit'); },
  get InvoiceClosing() { return require('./invoice-closing'); },
  get PriorityApprovals() { return require('./priority-approvals'); },
  get SignerNotify() { return require('./signer-notify'); },
  get ToInvoice() { return require('./to-invoice'); },
  get ToPayment() { return require('./to-payment'); },
  get TransferBatch() { return require('./transfer-batch'); },
  get TransferPackage() { return require('./transfer-package'); },
  get TransferLetter() { return require('./transfer-letter'); },
  get TransferSign() { return require('./transfer-sign'); },
  get SupplierCards() { return require('./supplier-cards'); },
  get CompanyData() { return require('./company-data'); },
  get InvoiceScan() { return require('./invoice-scan'); },
  get SupplierIndex() { return require('./supplier-index'); },
  get SupplierRequest() { return require('./supplier-request'); },
  get MailInvoices() { return require('./mail-invoices'); },
  get InvoiceInbox() { return require('./invoice-inbox'); },
  get SupplierPayments() { return require('./supplier-payments'); },
  get Unbilled() { return require('./unbilled'); },
  get PriorityWaiting() { return require('./priority-waiting'); },
  get ProjectDepts() { return require('./project-depts'); },
  get ProjectScope() { return require('./project-scope'); },
  get ProjectLists() { return require('./project-lists'); },
  get PriorityUsage() { return require('./priority-usage'); },
  get MyDocs() { return require('./my-docs'); },
  get OpensGuard() { return require('./opens-guard'); },
  get PoNotify() { return require('./po-notify'); },
  get PoPdf() { return require('./po-pdf'); },
  get PoPricelist() { return require('./po-pricelist'); },
  get Rfq() { return require('./rfq'); }
};
