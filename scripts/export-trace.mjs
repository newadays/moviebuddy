// Download the prompt/token trace for the hackathon submission.
//
//   ADMIN_KEY=... node scripts/export-trace.mjs https://your-site.workers.dev
//
// Writes trace.json: every Muse Ember call the site has made, with the full
// prompt, the reply, token counts and cost, plus totals. Rounds are kept for
// 30 days, so run this before the submission deadline.
//
// The catalog tagger's calls are made from this machine, not the site. When
// data/tag-trace.jsonl is here, its totals are added and the file is named:
// submit it beside trace.json, since it holds every tagging prompt and reply.
import { readFile, writeFile } from 'node:fs/promises';

const site = (process.argv[2] || '').replace(/\/$/, '');
const key = process.env.ADMIN_KEY;
if (!site || !key) {
  console.error('Usage: ADMIN_KEY=... node scripts/export-trace.mjs https://your-site.workers.dev');
  process.exit(1);
}

// The Worker returns the trace a page at a time; follow the cursor to the end.
async function fetchAll(kind) {
  const rounds = [];
  let cursor = '';
  let last;
  do {
    const url = `${site}/api/admin/trace?kind=${kind}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
    const res = await fetch(url, { headers: { Authorization: `Bearer ${key}` } });
    if (!res.ok) throw new Error(`${res.status} from ${url}. Is ADMIN_KEY set on the Worker and correct here?`);
    last = await res.json();
    rounds.push(...last.rounds);
    cursor = last.nextCursor;
  } while (cursor);
  return { rounds, last };
}

const served = await fetchAll('rounds');
const failed = await fetchAll('failed');
// Searches (Find a film): one Ember call each, unless found by title for free.
const finds = await fetchAll('finds');
const all = [...served.rounds, ...failed.rounds, ...finds.rounds].sort((a, b) => String(a.at).localeCompare(String(b.at)));

const sum = (field) => all.reduce((total, r) => total + (r[field] || 0), 0);
const totals = {
  roundsServed: served.rounds.length,
  roundsFailed: failed.rounds.length,
  searches: finds.rounds.length,
  emberCalls: all.reduce((total, r) => total + r.calls.length, 0),
  inputTokens: sum('inputTokens'),
  outputTokens: sum('outputTokens'),
  cachedTokens: sum('cachedTokens'),
  // Estimated at list prices from reported token counts. Meta's Usage page is the bill.
  estimatedCostUsd: Math.round(sum('costUsd') * 1e5) / 1e5,
};

// The catalog tagger's calls, one line each.
const tagFile = new URL('../data/tag-trace.jsonl', import.meta.url);
const tagCalls = (await readFile(tagFile, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const tagSum = (field) => tagCalls.reduce((total, c) => total + (c[field] || 0), 0);
const catalogTagging = tagCalls.length ? {
  file: 'data/tag-trace.jsonl',
  emberCalls: tagCalls.length,
  filmsTagged: tagCalls.filter((c) => c.ok).length,
  inputTokens: tagSum('inputTokens'),
  outputTokens: tagSum('outputTokens'),
  cachedTokens: tagSum('cachedTokens'),
  estimatedCostUsd: Math.round(tagSum('costUsd') * 1e5) / 1e5,
} : null;
// The search accuracy test's calls (scripts/eval-find.mjs), one line each:
// Ember describing a film, and the search that tries to find it.
const evalFile = new URL('../data/eval-trace.jsonl', import.meta.url);
const evalCalls = (await readFile(evalFile, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const evalSum = (field) => evalCalls.reduce((total, c) => total + (c[field] || 0), 0);
const searchEvaluation = evalCalls.length ? {
  file: 'data/eval-trace.jsonl',
  describeCalls: evalCalls.filter((c) => c.kind === 'describe').length,
  searches: evalCalls.filter((c) => c.kind === 'find').length,
  // A search is one Ember call (none when Ember is not reached).
  emberCalls: evalCalls.filter((c) => c.kind === 'describe').length + evalCalls.filter((c) => c.kind === 'find' && c.outputTokens).length,
  inputTokens: evalSum('inputTokens'),
  outputTokens: evalSum('outputTokens'),
  cachedTokens: evalSum('cachedTokens'),
  estimatedCostUsd: Math.round(evalSum('costUsd') * 1e5) / 1e5,
} : null;
const parts = [totals, catalogTagging, searchEvaluation].filter(Boolean);
const add = (field) => parts.reduce((total, p) => total + (p[field] || 0), 0);
const combined = {
  emberCalls: add('emberCalls'),
  inputTokens: add('inputTokens'),
  outputTokens: add('outputTokens'),
  estimatedCostUsd: Math.round(add('estimatedCostUsd') * 1e5) / 1e5,
};

await writeFile('trace.json', JSON.stringify({
  exportedAt: new Date().toISOString(),
  site,
  model: served.last.model,
  pricePerMillionUsd: served.last.pricePerMillionUsd,
  budget: served.last.budget,
  totals,
  catalogTagging,
  searchEvaluation,
  combined,
  rounds: all,
}, null, 2));

console.log('Wrote trace.json');
console.log('\nThe site');
console.table(totals);
if (catalogTagging) {
  console.log('\nCatalog tagging (submit data/tag-trace.jsonl too)');
  console.table(catalogTagging);
}
if (searchEvaluation) {
  console.log('\nSearch accuracy test (submit data/eval-trace.jsonl too)');
  console.table(searchEvaluation);
}
if (parts.length > 1) {
  console.log('\nTogether');
  console.table(combined);
}
