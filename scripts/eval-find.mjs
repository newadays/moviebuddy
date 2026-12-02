/*
 * How often does "Find a film" find the film someone has in mind?
 *
 *   npm run eval -- --films 500 --max-usd 0.75
 *
 * 1. Films are drawn at random (seeded, so a re-run draws the same ones) from
 *    the catalog's three pools in data/films.json: films people rate (well
 *    known), films from the last five years, and older films with 100+ votes.
 * 2. Muse Ember is shown each film's facts and writes what someone who has
 *    forgotten its title might type or say: one sentence, no words from the
 *    title, no names. Half are written as typed, half as spoken. A
 *    description that still uses a word from the title is set aside, not
 *    scored.
 * 3. Each description goes through the real search, the Worker's own
 *    /api/find run here in Node, against real TMDB and Muse Ember, with
 *    its own in-memory storage: the live site's counters, stats and visitor
 *    records are never touched, and nothing here counts as a visitor.
 * 4. A film is found at rank 1, in the top three "Could it be…?" guesses, or
 *    not at all.
 *
 * The same model writes the descriptions and reads them, which may flatter
 * the result; the descriptions are kept in data/eval-results.jsonl so anyone
 * can read them.
 *
 * Money: every Ember call (describing and searching) and its cost go to
 * data/eval-trace.jsonl, the ledger --max-usd is read from (default $0.75,
 * across all runs). A call's worst case is set aside before it starts.
 *
 * Files (git-ignored, like the tagger's):
 *   data/eval-trace.jsonl    every Ember call: prompt, reply, tokens, cost
 *   data/eval-results.jsonl  one line per film: the description and where it ranked
 *   data/eval-summary.json   the totals
 */
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import worker from '../src/worker.js';
import { META_CHAT, EMBER_MODEL, costUsd, usageOf } from '../src/ember.js';
import { makeKV } from '../test/mocks.mjs';
import { readKeys } from './tag-catalog.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const DATA = join(ROOT, 'data');
const FILES = {
  films: join(DATA, 'films.json'),
  trace: join(DATA, 'eval-trace.jsonl'),
  results: join(DATA, 'eval-results.jsonl'),
  summary: join(DATA, 'eval-summary.json'),
};
const TMDB = 'https://api.themoviedb.org/3';
const SHARE = { rate: 0.4, recent: 0.3, search: 0.3 }; // of the films drawn
const SERVICES = [8, 9, 337, 15, 1899]; // Netflix, Prime Video, Disney+, Hulu, Max: only marks apps as yours
const FIND_WORST_USD = 0.002; // set aside per search: about ten times a typical one
const DESCRIBE_WORST_OUT = 1500;
const STOP_WORDS = new Set(['the', 'and', 'with', 'from', 'that', 'this', 'what', 'when', 'where', 'into', 'your', 'part', 'movie', 'film', 'story', 'life', 'love', 'night', 'last', 'first', 'world', 'time', 'house', 'home', 'little', 'great', 'good', 'girl', 'man', 'men', 'woman', 'women', 'boy', 'day', 'days', 'year', 'years', 'back', 'new', 'old', 'big', 'one', 'two']);

const DESCRIBE_SYSTEM = [
  'You help test a film search. You are shown one film\'s facts.',
  'Write what an ordinary person who has forgotten the title might type or say to find it:',
  'one sentence of 8 to 25 words about the plot, a memorable scene or the setting, the way people remember films, a little vague.',
  'Never use any word from the title, any character\'s name, any actor\'s or director\'s name, or the year.',
  'Style "typed": a plain search someone types. Style "spoken": casual speech, as a phone would transcribe it, perhaps starting "um" or "that movie where".',
].join(' ');

const DESCRIBE_SCHEMA = {
  name: 'FilmMemory',
  strict: true,
  schema: { type: 'object', additionalProperties: false, required: ['description'], properties: { description: { type: 'string' } } },
};

const n = (x) => Number(x).toLocaleString('en-US');
const pct = (a, b) => (b ? `${Math.round((a / b) * 1000) / 10}%` : '-');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

async function readJsonl(file) {
  const text = await readFile(file, 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line); } catch (err) { return null; } }).filter(Boolean);
}

// A small seeded random number generator, so the same films are drawn each run.
function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function drawFilms(films, count, seed = 2026) {
  const random = seeded(seed);
  const byPool = { rate: [], recent: [], search: [] };
  films.forEach((f) => { if (byPool[f.pool]) byPool[f.pool].push(f); });
  const drawn = [];
  for (const [pool, share] of Object.entries(SHARE)) {
    const list = [...byPool[pool]];
    for (let i = list.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [list[i], list[j]] = [list[j], list[i]];
    }
    drawn.push(...list.slice(0, Math.round(count * share)));
  }
  return drawn.slice(0, count);
}

// Words of the title a description must not use: four letters or more, not common words.
export function titleLeak(title, description) {
  const words = String(title).toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
    .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
  const text = ` ${String(description).toLowerCase().normalize('NFKD').replace(/[^a-z0-9 ]/g, ' ')} `;
  return words.filter((w) => text.includes(` ${w} `) || text.includes(` ${w}s `));
}

async function tmdb(token, path, params = {}) {
  const url = new URL(TMDB + path);
  Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, String(v)));
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const res = await fetch(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } }).catch(() => null);
    if (res && res.ok) return res.json();
    if (res && res.status !== 429 && res.status < 500) return null;
    await sleep(500 * attempt);
  }
  return null;
}

async function ember(key, body) {
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    const res = await fetch(META_CHAT, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    }).catch((err) => ({ lost: err }));
    if (res.lost) return { lost: true };
    if (res.ok) return { data: await res.json() };
    if (res.status !== 429 && res.status < 500) return { error: `Ember ${res.status}` };
    await sleep(1000 * 2 ** (attempt - 1));
  }
  return { error: 'Ember busy' };
}

function parseArgs(argv) {
  const o = { films: 500, maxUsd: 0.75, concurrency: 6, seed: 2026 };
  for (let i = 0; i < argv.length; i += 1) {
    const value = Number(argv[i + 1]);
    if (argv[i] === '--films') { o.films = Math.floor(value); i += 1; }
    else if (argv[i] === '--max-usd') { o.maxUsd = value; i += 1; }
    else if (argv[i] === '--concurrency') { o.concurrency = Math.floor(value); i += 1; }
    else if (argv[i] === '--seed') { o.seed = Math.floor(value); i += 1; }
    else throw new Error(`Unknown option ${argv[i]}`);
  }
  return o;
}

async function main(o) {
  const keys = await readKeys(ROOT);
  if (!keys.TMDB_TOKEN || !keys.MODEL_API_KEY) throw new Error('TMDB_TOKEN and MODEL_API_KEY are needed, in the environment or .dev.vars.');
  const found = JSON.parse(await readFile(FILES.films, 'utf8'));
  const done = new Map((await readJsonl(FILES.results)).map((r) => [r.id, r]));
  const films = drawFilms(found.films, o.films, o.seed).filter((f) => !done.has(f.id));
  const state = { spent: (await readJsonl(FILES.trace)).reduce((sum, c) => sum + (c.costUsd || 0), 0), reserved: 0, stop: '' };
  console.log(`Evaluating ${n(films.length)} films (${n(done.size)} done before). Spent on evaluation so far: $${state.spent.toFixed(4)} of $${o.maxUsd}.`);

  // The real Worker, with its own storage and limits high enough for a test run.
  const env = {
    USAGE: makeKV(), TMDB_TOKEN: keys.TMDB_TOKEN, MODEL_API_KEY: keys.MODEL_API_KEY,
    FINDS_PER_DAY: '1000000', DAILY_FIND_CAP: '1000000', BUDGET_USD: String(o.maxUsd),
  };
  let writes = Promise.resolve();
  const write = (file, record) => { writes = writes.then(() => appendFile(file, `${JSON.stringify(record)}\n`)); return writes; };
  const hold = async (usd) => {
    if (state.spent + state.reserved + usd > o.maxUsd) { state.stop = 'cap'; return false; }
    state.reserved += usd;
    return true;
  };

  let next = 0;
  let finished = 0;
  const one = async (film, index) => {
    const style = index % 2 ? 'spoken' : 'typed';
    const d = await tmdb(keys.TMDB_TOKEN, `/movie/${film.id}`, { append_to_response: 'keywords', language: 'en-US' });
    if (!d || !d.overview) return;
    const facts = {
      title: d.title, year: (d.release_date || '').slice(0, 4), genres: (d.genres || []).map((g) => g.name),
      overview: String(d.overview).slice(0, 600), keywords: ((d.keywords && d.keywords.keywords) || []).map((k) => k.name).slice(0, 10), style,
    };
    const body = {
      model: EMBER_MODEL,
      messages: [{ role: 'system', content: DESCRIBE_SYSTEM }, { role: 'user', content: JSON.stringify(facts) }],
      response_format: { type: 'json_schema', json_schema: DESCRIBE_SCHEMA },
      reasoning_effort: 'minimal',
    };
    const worst = costUsd({ input: Math.ceil(JSON.stringify(body).length / 3), cached: 0, output: DESCRIBE_WORST_OUT });
    if (!(await hold(worst))) return;
    const reply = await ember(keys.MODEL_API_KEY, body);
    state.reserved -= worst;
    const message = reply.data && reply.data.choices && reply.data.choices[0] && reply.data.choices[0].message;
    const usage = reply.data ? usageOf(reply.data, body, message) : null;
    const cost = usage ? costUsd(usage) : reply.lost ? worst : 0;
    state.spent += cost;
    let description = '';
    try { description = String(JSON.parse(message.content).description || '').trim().slice(0, 300); } catch (err) { /* unusable */ }
    await write(FILES.trace, {
      at: new Date().toISOString(), kind: 'describe', id: film.id, request: body, reply: message ? message.content : null,
      inputTokens: usage ? usage.input : 0, outputTokens: usage ? usage.output : 0, cachedTokens: usage ? usage.cached : 0, costUsd: cost, ok: !!description,
    });
    if (!description) return;
    const leaked = titleLeak(d.title, description);
    const result = { id: film.id, title: d.title, year: facts.year, pool: film.pool, style, description, leaked };
    if (leaked.length) { await write(FILES.results, { ...result, scored: false }); return; }

    // The search, exactly as the site runs it.
    if (!(await hold(FIND_WORST_USD))) return;
    const request = new Request('https://eval.local/api/find', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://eval.local', 'CF-Connecting-IP': `10.0.${(index >> 8) & 255}.${index & 255}` },
      body: JSON.stringify({ text: description, services: SERVICES, kids: false }),
    });
    const res = await worker.fetch(request, env).catch((err) => ({ error: err }));
    state.reserved -= FIND_WORST_USD;
    const data = res.error ? {} : await res.json().catch(() => ({}));
    const findCost = (data.cost && data.cost.usd) || 0;
    state.spent += findCost;
    const stored = data.searchId ? await env.USAGE.get(`find:${data.searchId}`, 'json') : null;
    const trace = stored && stored.trace;
    await write(FILES.trace, {
      at: new Date().toISOString(), kind: 'find', id: film.id, text: description, status: res.status || 0,
      trace, inputTokens: (trace && trace.input) || 0, outputTokens: (trace && trace.output) || 0,
      cachedTokens: (trace && trace.cached) || 0, costUsd: findCost, ok: !!res.ok,
    });
    const guesses = (data.guesses || []).map((c) => Number(c.id));
    const matches = (data.matches || []).map((c) => Number(c.id));
    const rank = guesses.indexOf(film.id) + 1;
    await write(FILES.results, {
      ...result, scored: !!res.ok, status: res.status || 0, error: data.error || null, rank, inLikeThat: matches.includes(film.id),
      guesses: (data.guesses || []).map((c) => `${c.title} (${(c.meta || '').slice(0, 4)})`), costUsd: findCost,
    });
  };

  await Promise.all(Array.from({ length: Math.max(1, o.concurrency) }, async () => {
    while (next < films.length && !state.stop) {
      const index = done.size + next;
      const film = films[next];
      next += 1;
      await one(film, index).catch((err) => console.error(`  ${film.title}: ${err.message}`));
      finished += 1;
      if (finished % 25 === 0) console.log(`  ${n(finished)} of ${n(films.length)} · $${state.spent.toFixed(4)} spent on evaluation`);
    }
  }));
  await writes;
  if (state.stop === 'cap') console.log(`Stopped at the $${o.maxUsd} cap.`);
  return summarize(state.spent);
}

export function score(results) {
  const scored = results.filter((r) => r.scored);
  const group = (list) => ({
    films: list.length,
    top1: list.filter((r) => r.rank === 1).length,
    top3: list.filter((r) => r.rank >= 1 && r.rank <= 3).length,
    anywhere: list.filter((r) => r.rank >= 1 || r.inLikeThat).length,
  });
  const by = (field) => Object.fromEntries([...new Set(scored.map((r) => r[field]))].sort().map((k) => [k, group(scored.filter((r) => r[field] === k))]));
  return { all: group(scored), byPool: by('pool'), byStyle: by('style'), setAside: results.filter((r) => !r.scored).length };
}

async function summarize(spent) {
  const results = await readJsonl(FILES.results);
  const calls = await readJsonl(FILES.trace);
  const sum = (field) => calls.reduce((total, c) => total + (c[field] || 0), 0);
  const summary = {
    at: new Date().toISOString(),
    accuracy: score(results),
    emberCalls: calls.length,
    describeCalls: calls.filter((c) => c.kind === 'describe').length,
    searches: calls.filter((c) => c.kind === 'find').length,
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    estimatedCostUsd: Math.round(spent * 1e5) / 1e5,
  };
  await writeFile(FILES.summary, JSON.stringify(summary, null, 2));
  const a = summary.accuracy;
  const row = (label, g) => ({ group: label, films: g.films, 'found first': pct(g.top1, g.films), 'in top 3': pct(g.top3, g.films), 'found at all': pct(g.anywhere, g.films) });
  console.table([row('all', a.all), ...Object.entries(a.byPool).map(([k, g]) => row(`pool: ${k}`, g)), ...Object.entries(a.byStyle).map(([k, g]) => row(`style: ${k}`, g))]);
  console.log(`${n(a.setAside)} descriptions set aside for using a word from the title. ${n(summary.emberCalls)} Ember calls, about $${summary.estimatedCostUsd} in all.`);
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(parseArgs(process.argv.slice(2))).catch((err) => { console.error(err.message); process.exit(1); });
}
