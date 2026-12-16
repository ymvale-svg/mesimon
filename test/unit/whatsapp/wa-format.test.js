'use strict';
// 📝 סקירה 16.12.26: תשובות העוזר הגיעו לוואטסאפ ב-Markdown ("**PO26000123**", "- ", "## …") — "לא כאילו זה באנגלית"
const test = require('node:test');
const assert = require('node:assert/strict');
const { waFormat } = require('../../../server/whatsapp/wa-base');

test('📝 Markdown של העוזר הופך לעיצוב של וואטסאפ', () => {
  const md = '## בקצרה\n**PO26000123**, ספק __בטון__.\n- שורה ראשונה\n* שורה שנייה\n\n\n\nראו [המסמך](https://x.example/a)';
  assert.equal(waFormat(md), '*בקצרה*\n*PO26000123*, ספק *בטון*.\n• שורה ראשונה\n• שורה שנייה\n\nראו המסמך https://x.example/a');
});

test('📝 עיצוב וואטסאפ קיים, כוכבית בודדת וקישור — לא משתנים; פעמיים = פעם אחת', () => {
  const wa = '✅ *כן, הוזמן* — 2*3 יח\'\n• פריט\nhttps://mesimon.co.il/?rec=a_b__c';
  assert.equal(waFormat(wa), wa);
  const md = '**א** ו-**ב**\n- ג';
  assert.equal(waFormat(waFormat(md)), waFormat(md));
});

test('📝 sendText ו-sendButtons שולחים את הטקסט אחרי ההמרה', async (t) => {
  const { boot } = require('../../helpers/db');
  boot();
  const Fakes = require('../../fakes');
  const Base = require('../../../server/whatsapp/wa-base');
  const Bot = require('../../../server/whatsapp/wa-bot');
  Bot.save({ apiUrl: 'http://localhost:9', instanceId: '1', apiToken: 'tok', phone: '0509999999' });
  Base.setState('authorized');
  const wa = Fakes.whatsapp(t);
  await Base.sendText('972501111111@c.us', '**שלום**\n- פריט');
  await Base.sendButtons('972501111111@c.us', '## כותרת', ['כן ✅']);
  assert.deepEqual(wa.texts(), ['*שלום*\n• פריט', '*כותרת*']);
});
