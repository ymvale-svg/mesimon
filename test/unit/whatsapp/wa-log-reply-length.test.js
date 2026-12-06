'use strict';
/** יומן הבוט שומר את תשובת הבוט כולה — עד גודל הודעת וואטסאפ (4096), כדי ש"הצג הכל" ביומן יראה את כל ההודעה */
const test = require('node:test');
const assert = require('node:assert/strict');
const { boot, D } = require('../../helpers/db');
const WaBase = require('../../../server/whatsapp/wa-base');

boot();

test('יומן הבוט שומר תשובה ארוכה במלואה', () => {
  WaBase.log({ channel: 'private', who: 'בדיקה', text: 'בדיקת יומן ארוך', reply: 'א'.repeat(3000) });
  const row = D.get("SELECT reply FROM wa_log WHERE text = 'בדיקת יומן ארוך' ORDER BY id DESC LIMIT 1");
  assert.equal(row.reply.length, 3000);
});
