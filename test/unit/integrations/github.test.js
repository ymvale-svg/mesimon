'use strict';
/** 🐙 ‎GitHub.proposeFileChange‎ — ענף של היום, עדכון קובץ, PR אחד. בלי רשת — ‎fetch‎ מזויף. */
const test = require('node:test');
const assert = require('node:assert/strict');
require('../../setup'); // מנקה GITHUB_TOKEN וחוסם רשת
const GitHub = require('../../../server/integrations/github');

function fakeGitHub(t, { branch = false, pr = false } = {}) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
    const path = url.replace('https://api.github.com', '');
    calls.push({ method: init.method, path, body: init.body ? JSON.parse(init.body) : null });
    if (path.includes('/git/ref/heads/voice-lessons/')) return branch ? Response.json({ object: { sha: 'b1' } }) : new Response('', { status: 404 });
    if (path.endsWith('/git/ref/heads/main')) return Response.json({ object: { sha: 'm1' } });
    if (path.endsWith('/git/refs')) return Response.json({}, { status: 201 });
    if (path.includes('/contents/') && init.method === 'GET') return Response.json({ sha: 'f1', content: Buffer.from('# סקיל\n').toString('base64') });
    if (path.includes('/contents/')) return Response.json({});
    if (path.includes('/pulls?')) return Response.json(pr ? [{ html_url: 'https://github.com/a/b/pull/3' }] : []);
    if (path.endsWith('/pulls')) return Response.json({ html_url: 'https://github.com/a/b/pull/4' }, { status: 201 });
    return new Response('?', { status: 500 });
  });
  return calls;
}

const opts = { repo: 'a/b', path: 'server/ai/skills/voice-realtime.md', edit: (s) => `${s}- לקח\n`, title: 'ת', body: 'ג', message: 'מ', day: '2026-12-17' };

test('בלי ‎GITHUB_TOKEN‎ — לא מוגדר', async () => {
  assert.equal(GitHub.isEnabled('a/b'), false);
  await assert.rejects(GitHub.proposeFileChange(opts), /GITHUB_TOKEN/);
});

test('ענף חדש מ-main, עדכון הקובץ, ו-PR חדש', async (t) => {
  process.env.GITHUB_TOKEN = 'ghp_test';
  t.after(() => { delete process.env.GITHUB_TOKEN; });
  const calls = fakeGitHub(t);
  const r = await GitHub.proposeFileChange(opts);
  assert.deepEqual(r, { url: 'https://github.com/a/b/pull/4', branch: 'voice-lessons/2026-12-17' });
  assert.deepEqual(calls.find((c) => c.path.endsWith('/git/refs')).body, { ref: 'refs/heads/voice-lessons/2026-12-17', sha: 'm1' });
  const put = calls.find((c) => c.method === 'PUT');
  assert.equal(Buffer.from(put.body.content, 'base64').toString('utf8'), '# סקיל\n- לקח\n');
  assert.equal(put.body.sha, 'f1');
  assert.equal(calls.find((c) => c.path.endsWith('/pulls')).body.base, 'main');
});

test('ענף ו-PR של היום כבר קיימים — commit נוסף לאותו ענף, בלי PR חדש; אין שינוי — כלום', async (t) => {
  process.env.GITHUB_TOKEN = 'ghp_test';
  t.after(() => { delete process.env.GITHUB_TOKEN; });
  const calls = fakeGitHub(t, { branch: true, pr: true });
  assert.equal((await GitHub.proposeFileChange(opts)).url, 'https://github.com/a/b/pull/3');
  assert.ok(!calls.some((c) => c.path.endsWith('/git/refs') || c.path.endsWith('/pulls')));
  assert.equal(await GitHub.proposeFileChange({ ...opts, edit: (s) => s }), null);
});
