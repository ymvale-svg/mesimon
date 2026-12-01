# ספריות חיצוניות בתוך הפרויקט

משימון רץ בלי `npm install` (ב-Render אין שלב התקנה — ראו `render.yaml`). ספרייה חיצונית שצריך
נכנסת לכאן כקובץ בנוי אחד, בגרסה קבועה, עם הרישיון שלה. לעדכון — `npm pack` של הגרסה החדשה והעתקת
אותו קובץ מ-`dist`.

| קובץ | חבילה | גרסה | רישיון | למה |
|---|---|---|---|---|
| `pdf-lib.min.js` | pdf-lib | 1.17.1 | MIT (`LICENSE-pdf-lib.md`) | מילוי טפסי PDF קיימים, ומודעות ומכתבים עם לוגו (`server/pdf-kit.js`) |
| `fontkit.umd.min.js` | @pdf-lib/fontkit | 1.1.1 | MIT (`LICENSE-fontkit.md`) | גופנים עבריים (Liberation; Heebo, Frank Ruhl Libre, Rubik למודעות ולמכתבים — OFL, ב-`server/fonts`) בתוך PDF של pdf-lib |
| `priority-web-sdk.js` | priority-web-sdk | 3.0.39 | ISC (`LICENSE-priority-web-sdk.md`) | ה-Web SDK של פריוריטי — הדפסה רשמית ופעולות מהמסכים (`server/integrations/priority-sdk.js`). הקובץ כמו שהוא; שלוש התלויות שלו (`xhr2`, `base-64`, `moment-timezone`) מוחלפות בתחליפים בקוד שטוען אותו |

הוחלט 09.11.26 (ישראל): להוסיף ספרייה חיצונית למילוי PDF.

הוחלט 29.11.26 (ישראל): Web SDK של פריוריטי. השימוש הראשון (01.12.26): ההדפסה הרשמית של הזמנת רכש שהועברה לספק.
