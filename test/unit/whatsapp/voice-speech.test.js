'use strict';
/**
 * 📞 תשובות הבוט בדיבור (‎voice-speech.js‎): בלי עיצוב ואימוג'י, כפתורים ← שאלה, משפטי התקדמות, ותשובה בדיבור ← כפתור.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../../../server/whatsapp/voice-speech');
const { BTN } = require('../../../server/whatsapp/wa-ui');

test('בלי עיצוב וואטסאפ, אימוג\'י וקישורים — ושורה ← משפט', () => {
  const s = V.toSpeech('✅ *המייל נשלח* לדני כהן\n📎 קובץ: הצעת מחיר\nhttps://x.co/abc');
  assert.equal(s.text, 'המייל נשלח לדני כהן. קובץ: הצעת מחיר.');
  assert.equal(s.full, false);
});

test('"🎙 שמעתי" לא נאמר — העובד שומע את עצמו', () => {
  assert.equal(V.toSpeech('🎙 *שמעתי:* "המשימות שלי"\n\nאין לך משימות פתוחות 🎉').text, 'אין לך משימות פתוחות.');
});

test('רשימה — בלי תבליטים ומספרים', () => {
  assert.equal(V.toSpeech('הפריטים:\n• בלוקים 20\n2. מלט').text, 'הפריטים: בלוקים 20. מלט.');
});

test('כן / לא — "לאשר?" כשהטקסט לא שואל; שואל — בלי תוספת', () => {
  assert.equal(V.toSpeech('אשלח לדני את ההצעה.', [BTN.yes, BTN.no]).text, 'אשלח לדני את ההצעה. לאשר?');
  assert.equal(V.toSpeech('לשלוח לדני?', [BTN.yes, BTN.no]).text, 'לשלוח לדני?');
});

test('אפשרויות — "אפשר לומר: א, ב, או ג"', () => {
  assert.equal(V.toSpeech('לאיזה פרויקט?', ['חדרה', 'עפולה', 'פרויקט אחר']).text, 'לאיזה פרויקט? אפשר לומר: חדרה, עפולה, או פרויקט אחר.');
});

test('תשובה ארוכה — ההתחלה בדיבור, והמלאה בוואטסאפ (full)', () => {
  const long = Array.from({ length: 20 }, (_, i) => `משימה מספר ${i + 1} בפרויקט הגפן`).join('\n');
  const s = V.toSpeech(long);
  assert.equal(s.full, true);
  assert.ok(s.text.length <= V.MAX_SPOKEN);
  assert.match(s.text, /שלחתי לך בוואטסאפ\.$/);
  assert.match(s.text, /^משימה מספר 1 בפרויקט הגפן\./);
});

test('משפטי התקדמות — לאימוג\'י של עבודה; ✅ / ⚠️ / ✍️ — כלום', () => {
  assert.equal(V.progressLine('📤'), 'שולח…');
  assert.equal(V.progressLine('👀'), 'רגע, בודק…');
  assert.equal(V.progressLine('✅'), '');
  assert.equal(V.progressLine('✍️'), '');
});

test('תשובה בדיבור ← הכפתור: כן / לא / ביטול, בדיוק הכיתוב, ולפי הסדר', () => {
  const yn = [BTN.yes, BTN.no];
  assert.equal(V.answerFor('כן.', yn), BTN.yes);
  assert.equal(V.answerFor('כן, תשלח', yn), BTN.yes);
  assert.equal(V.answerFor('סבבה', yn), BTN.yes);
  assert.equal(V.answerFor('לא', yn), BTN.no);
  assert.equal(V.answerFor('מאשר', [BTN.approve, BTN.cancel]), BTN.approve);
  assert.equal(V.answerFor('ביטול', [BTN.approve, BTN.cancel]), BTN.cancel);
  assert.equal(V.answerFor('פרויקט אחר', ['חדרה', 'עפולה', 'פרויקט אחר']), 'פרויקט אחר');
  assert.equal(V.answerFor('האפשרות השנייה', ['חדרה', 'עפולה', 'פרויקט אחר']), 'עפולה');
});

test('שפה חופשית — עוברת כמו שהיא', () => {
  assert.equal(V.answerFor('תוסיף גם 20 שקי מלט', [BTN.yes, BTN.no]), 'תוסיף גם 20 שקי מלט');
  assert.equal(V.answerFor('כן', []), 'כן');
});
