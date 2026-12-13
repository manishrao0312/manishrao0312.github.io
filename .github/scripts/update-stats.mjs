// Refreshes stats.json: the fallback numbers the portfolio shows when the live APIs are unreachable.
// Run daily by .github/workflows/update-stats.yml. No dependencies (Node 20+ has fetch).
import { readFileSync, writeFileSync } from 'node:fs';

const GH_USER = 'manishrao0312';
const LC_USER = 'Manish_M_03';
const FILE = new URL('../../stats.json', import.meta.url);
const ghHeaders = { 'User-Agent': 'portfolio-stats-bot', Accept: 'application/vnd.github+json',
  ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}) };

let prev = {};
try { prev = JSON.parse(readFileSync(FILE, 'utf8')); } catch {}
const out = { ...prev };
const log = (...a) => console.log(...a);

async function getJSON(url, opts = {}) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 30000);
  try {
    const r = await fetch(url, { ...opts, signal: ctl.signal });
    if (!r.ok) throw new Error(`${r.status} ${url}`);
    return await r.json();
  } finally { clearTimeout(t); }
}
async function step(name, fn) { try { await fn(); log('✓', name); } catch (e) { log('✗', name, '-', e.message, '(keeping previous value)'); } }

await step('github contributions', async () => {
  const j = await getJSON(`https://github-contributions-api.jogruber.de/v4/${GH_USER}?y=last`);
  const days = j.contributions.map(x => [x.date, +x.count]);
  if (!days.length) throw new Error('empty');
  out.days = days;
  out.ghTotal = +j.total.lastYear || days.reduce((s, x) => s + x[1], 0);
});

await step('github profile', async () => {
  const j = await getJSON(`https://api.github.com/users/${GH_USER}`, { headers: ghHeaders });
  if (j.public_repos == null) throw new Error('no public_repos');
  out.ghRepos = +j.public_repos;
});

await step('github latest push', async () => {
  const ev = await getJSON(`https://api.github.com/users/${GH_USER}/events/public?per_page=50`, { headers: ghHeaders });
  const p = ev.find(e => e.type === 'PushEvent' && !e.repo.name.endsWith('/manishrao0312.github.io'));
  if (!p) throw new Error('no PushEvent');
  let msg = p.payload?.commits?.length ? p.payload.commits[p.payload.commits.length - 1].message : null;
  if (!msg) msg = (await getJSON(`https://api.github.com/repos/${p.repo.name}/commits/${p.payload.head}`, { headers: ghHeaders })).commit.message;
  out.push = { repo: p.repo.name, msg: String(msg).split('\n')[0].slice(0, 70), at: p.created_at };
});

// LeetCode: official GraphQL first (works server-side), unofficial API as backup.
await step('leetcode', async () => {
  let lc = null, cal = null;
  try {
    const q = `query($u:String!){matchedUser(username:$u){submitStatsGlobal{acSubmissionNum{difficulty count}} userCalendar{streak totalActiveDays submissionCalendar}}}`;
    const j = await getJSON('https://leetcode.com/graphql', { method: 'POST',
      headers: { 'Content-Type': 'application/json', Referer: 'https://leetcode.com', 'User-Agent': 'Mozilla/5.0 portfolio-stats-bot' },
      body: JSON.stringify({ query: q, variables: { u: LC_USER } }) });
    const u = j.data.matchedUser; const n = d => +u.submitStatsGlobal.acSubmissionNum.find(x => x.difficulty === d).count;
    lc = { lcTotal: n('All'), lcE: n('Easy'), lcM: n('Medium'), lcH: n('Hard'), lcStreak: +u.userCalendar.streak, lcDays: +u.userCalendar.totalActiveDays };
    cal = u.userCalendar.submissionCalendar;
    log('  (leetcode.com graphql)');
  } catch (e) {
    log('  leetcode.com failed:', e.message, '- trying alfa-leetcode-api');
    const base = `https://alfa-leetcode-api.onrender.com/${LC_USER}`;
    const s = await getJSON(`${base}/solved`); const c = await getJSON(`${base}/calendar`);
    lc = { lcTotal: +s.solvedProblem, lcE: +s.easySolved, lcM: +s.mediumSolved, lcH: +s.hardSolved, lcStreak: +c.streak, lcDays: +c.totalActiveDays };
    cal = c.submissionCalendar;
  }
  if (Object.values(lc).some(v => !Number.isFinite(v))) throw new Error('bad numbers ' + JSON.stringify(lc));
  out.lc = lc;
  if (cal) { // {unixSec: count} -> {YYYY-MM-DD: count}, non-zero days only
    const obj = typeof cal === 'string' ? JSON.parse(cal) : cal; const m = {};
    for (const [k, v] of Object.entries(obj)) if (+v) { const d = new Date(+k * 1000).toISOString().slice(0, 10); m[d] = (m[d] || 0) + +v; }
    out.lcCal = m;
  }
});

if (!out.days || !out.lc) { console.error('No usable data at all — not writing stats.json'); process.exit(prev.days ? 0 : 1); }
out.updated = new Date().toISOString();
writeFileSync(FILE, JSON.stringify(out) + '\n');
log('wrote stats.json', JSON.stringify({ ghTotal: out.ghTotal, ghRepos: out.ghRepos, ...out.lc, lcCalDays: Object.keys(out.lcCal || {}).length, push: out.push?.repo, days: out.days.length }));
