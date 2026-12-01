'use strict';
/**
 * דוחות לדוגמה מפריוריטי (HTML, במבנה של הדוחות האמיתיים — הנתונים מומצאים) — לבדיקות של ‎integrations/priority-reports.js‎
 * ו-‎priority/payments-reports.js‎.
 */
/** דוח בצורה של "סחורה שנתקבלה וטרם חויבה" (‎DOC_DEBIT_S‎) — נתונים מומצאים */
const RECEIPTS = `<html><body><table>
<tr><td>SHEL HAYARDEN</td></tr>
<tr><td>סחורה שנתקבלה וטרם חויבה</td></tr>
<tr><th>מחיר בשקלים</th><th>מטבע</th><th>מחיר</th><th>יח'</th><th>כמות</th><th>תאור מוצר</th><th>מק"ט</th><th>שורה</th><th>מס' תעודה</th><th>סוג תעודה</th><th>תאריך</th></tr>
<tr><td colspan="11">מס' ספק: 600001, ספק: ספק א&quot; בע&quot;מ</td></tr>
<tr><td>1,250.50</td><td>ש"ח</td><td>1,250.50</td><td>יח'</td><td>2</td><td>בטון</td><td>20-10-001</td><td>1</td><td>GR26000001</td><td>קבלות סחורה מספק</td><td>26/10/26</td></tr>
<tr><td>99.00</td><td>ש"ח</td><td>99.00</td><td>יח'</td><td>1</td><td>מסמרים</td><td>20-10-002</td><td>2</td><td>GR26000001</td><td>קבלות סחורה מספק</td><td>26/10/26</td></tr>
<tr><td>1,349.50</td><td>סה"כ למס' ספק: 600001</td></tr>
<tr><td colspan="11">מס' ספק: 600002, ספק: ספק ב</td></tr>
<tr><td>500.00</td><td>ש"ח</td><td>500.00</td><td>יח'</td><td>5</td><td>חול</td><td>01-20-0002</td><td>1</td><td>GR26000002</td><td>קבלות סחורה מספק</td><td>03/11/26</td></tr>
<tr><td>70.00</td><td>ש"ח</td><td>70.00</td><td>יח'</td><td>1</td><td>אחר</td><td>X</td><td>1</td><td>JR26000009</td><td>קבלות סחורה ממחסן ערובה</td><td>03/11/26</td></tr>
</table></body></html>`;

/** "חשבונות חלקיים ללא חשבונית" (‎MEDR_PPCNOINVOICE‎) — שורה בלי פרויקט: התאים ריקים, העמודות לא זזות */
const PARTIALS = `<html><body><table>
<tr><td>חשבונות חלקיים ללא חשבונית</td></tr>
<tr><th>מטבע</th><th>סכום ללא מע"מ</th><th>מספר חשבון</th><th>תאריך החשבון</th><th>שם ספק</th><th>מס' ספק</th><th>חשבון חלקי</th><th>חוזה קבלן</th><th>תאור פרויקט</th><th>פרויקט</th></tr>
<tr><td colspan="10">סניף: , תאור הסניף:</td></tr>
<tr><td>ש"ח</td><td>15,000.00</td><td>1</td><td>07/09/26</td><td>קבלן א</td><td>602150</td><td>PC260000001</td><td>CO260000001</td><td>פרויקט צפון</td><td>PR26000001</td></tr>
<tr><td>ש"ח</td><td>205,176.03</td><td>1</td><td>30/09/26</td><td>קבלן ב</td><td>604120</td><td>PC260000002</td><td>CO260000002</td><td></td><td></td></tr>
</table></body></html>`;

/** "חשבוניות פתוחות" (‎SUPNOTRECON‎) — GI26000002 פתוחה (נשאר 500), GI26000003 שולמה חלקית (נשאר 100) */
const OPEN_INVOICES = `<html><body><table>
<tr><td>חשבוניות פתוחות</td></tr>
<tr><th>מזהה מובנה</th><th>תנועת היומן</th><th>פרטים</th><th>אסמכתא 2</th><th>אסמכתא 1</th><th>סוג תנועה</th><th>מט.</th><th>הפרש</th><th>סכום התשלום</th><th>סכום החשבונית</th><th>תאריך ערך</th><th>ת. חשבונית</th><th>חשבונית</th><th>סוג חש.</th></tr>
<tr><td colspan="14">חשבון: 600001, תאור חשבון: ספק א</td></tr>
<tr><td></td><td>1</td><td>ח-ן</td><td>11</td><td>GI26000002</td><td>חסמ</td><td>ש"ח</td><td>500.00</td><td></td><td>500.00</td><td>15/12/26</td><td>31/10/26</td><td>GI26000002</td><td>חסמ</td></tr>
<tr><td></td><td>2</td><td>ח-ן</td><td>12</td><td>GI26000003</td><td>חסמ</td><td>ש"ח</td><td>100.00</td><td>900.00</td><td>1,000.00</td><td>15/12/26</td><td>31/10/26</td><td>GI26000003</td><td>חסמ</td></tr>
</table></body></html>`;

/** "העברות בנקאיות — דו"ח מפורט" (‎QINVOICES2‎) — BT26000010 משלמת את GI26000001 ואת GI26000004; BT26000011 — בלי חשבונית */
const TRANSFERS = `<html><body><table>
<tr><th>מטבע</th><th>נטו לתשלום</th><th>נכוי מס</th><th>% ניכוי</th><th>הנחה</th><th>סכום התשלום</th><th>פרטים</th><th>תאריך חשבונית</th><th>מספר חשבונית ספק</th><th>מספר חשבונית פנימי</th></tr>
<tr><td colspan="10">מספר תשלום: BT26000010, תאריך: 01/11/26, ת. התשלום: 02/11/26</td></tr>
<tr><td colspan="10">קוד חשבון בנק: 91012742</td></tr>
<tr><td colspan="10">חשבון ספק: 600001, תאור: ספק א</td></tr>
<tr><td>ש"ח</td><td>1,000.00</td><td></td><td>0.00</td><td>0.00</td><td>1,000.00</td><td></td><td>01/10/26</td><td>77</td><td>GI26000001</td></tr>
<tr><td>ש"ח</td><td>300.00</td><td></td><td>0.00</td><td>0.00</td><td>300.00</td><td></td><td>01/10/26</td><td>78</td><td>GI26000004</td></tr>
<tr><td colspan="10">מספר תשלום: BT26000011, תאריך: 05/11/26, ת. התשלום: 05/11/26</td></tr>
<tr><td colspan="10">חשבון ספק: 600002, תאור: ספק ב</td></tr>
<tr><td>ש"ח</td><td>5,000.00</td><td></td><td>0.00</td><td>0.00</td><td>5,000.00</td><td>העברה מהחשבון</td><td></td><td></td><td></td></tr>
</table></body></html>`;

module.exports = { RECEIPTS, PARTIALS, OPEN_INVOICES, TRANSFERS };
