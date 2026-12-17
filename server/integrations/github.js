'use strict';
/**
 * 🐙 GitHub — פתיחת PR עם שיפור לסקיל (17.12.26, ישראל: "סקיל שכל הזמן בודק את השיחות… יפתח PR ויעשה את זה באופן אוטומטי").
 *
 * רק הצעה: ענף ‎voice-lessons/<תאריך>‎ מ-‎main‎, עדכון קובץ אחד, ו-PR אחד ליום (לקחים נוספים באותו יום — לאותו ענף,
 * וה-PR מתעדכן). המיזוג — של אדם. ‎GITHUB_TOKEN‎ (הרשאות: Contents + Pull requests, רק על המאגר) · המאגר — בהגדרה
 * ‎voice_review_repo‎.
 */
const API = 'https://api.github.com';
const token = () => String(process.env.GITHUB_TOKEN ?? '').trim();
const isEnabled = (repo) => Boolean(token() && /^[\w.-]+\/[\w.-]+$/.test(String(repo ?? '')));

async function gh(method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { authorization: `Bearer ${token()}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28', 'content-type': 'application/json', 'user-agent': 'mesimon-bot' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000)
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub ${method} ${path.split('?')[0]} החזיר ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.status === 204 ? {} : res.json();
}

/**
 * מעדכן קובץ טקסט בענף של היום (‎edit(text) → text‎; אותו טקסט — בלי commit) ופותח PR אם אין. ‎{ url, branch } | null‎ (אין שינוי).
 * @param {{repo: string, path: string, edit: (text: string) => string, title: string, body: string, message: string, day?: string, base?: string}} o
 */
async function proposeFileChange({ repo, path, edit, title, body, message, day = new Date().toISOString().slice(0, 10), base = 'main' }) {
  if (!isEnabled(repo)) throw new Error('GitHub אינו מוגדר (GITHUB_TOKEN / voice_review_repo)');
  const branch = `voice-lessons/${day}`;
  const enc = encodeURIComponent;
  const filePath = path.split('/').map(enc).join('/');
  if (!(await gh('GET', `/repos/${repo}/git/ref/heads/${branch}`))) {
    const main = await gh('GET', `/repos/${repo}/git/ref/heads/${enc(base)}`);
    if (!main) throw new Error(`GitHub: אין ענף ${base}`);
    await gh('POST', `/repos/${repo}/git/refs`, { ref: `refs/heads/${branch}`, sha: main.object.sha });
  }
  const file = await gh('GET', `/repos/${repo}/contents/${filePath}?ref=${enc(branch)}`);
  const before = file ? Buffer.from(file.content, 'base64').toString('utf8') : '';
  const after = edit(before);
  if (after === before) return null;
  await gh('PUT', `/repos/${repo}/contents/${filePath}`, { message, content: Buffer.from(after, 'utf8').toString('base64'), branch, ...(file ? { sha: file.sha } : {}) });
  const [owner] = repo.split('/');
  const open = await gh('GET', `/repos/${repo}/pulls?state=open&head=${enc(`${owner}:${branch}`)}`);
  if (open?.length) return { url: open[0].html_url, branch };
  const pr = await gh('POST', `/repos/${repo}/pulls`, { title, body, head: branch, base });
  return { url: pr.html_url, branch };
}

module.exports = { isEnabled, proposeFileChange };
