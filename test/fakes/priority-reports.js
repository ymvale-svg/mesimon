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

module.exports = { RECEIPTS, PARTIALS };
