/*
 * Tag every film Movie Buddy might show with how it feels to watch, using
 * Muse Ember: one call per film, thousands of films, about a hundredth of a
 * cent each.
 *
 *   npm run tag -- --dry-run      find the films and estimate the cost; no Ember calls
 *   npm run tag -- --limit 20     tag 20 films: a pilot to read through by eye
 *   npm run tag                   tag the rest, up to the spending cap
 *   npm run tag -- --compile      only rebuild src/catalog.js from data/tags.jsonl
 *
 *   --max-usd 3.6      the most all tagging runs together may spend
 *   --concurrency 4    Ember calls at a time
 *   --retry-failed     try again the films whose answer was unusable
 *   --rediscover       search TMDB again instead of reusing data/films.json
 *
 * Keys come from the environment or .dev.vars: TMDB_TOKEN, and MODEL_API_KEY
 * unless it is a dry run. Neither is ever printed.
 *
 * Which films: the ones the site's own searches reach.
 *   rate    the 200 most-voted films in each genre, any era, and the 200 most
 *           voted rated G or PG: the films Just me asks people to rate.
 *   recent  films released in the last five years with 50+ votes and a
 *           rating of 5.5+: the films rounds recommend.
 *   search  every film with 100+ votes, any era: the films "Find a film"
 *           can show under "Films like that". Most voted first, so a run
 *           stopped by the cap has tagged the films people know best.
 *
 * Each call sees one film's title, year, genres, runtime, US certificate,
 * overview, keywords and up to two excerpts of viewers' reviews, and answers
 * in a strict JSON schema (src/tags.js). Every answer is checked in code
 * before it is kept.
 *
 * Money. Before each call its worst case is set aside, so calls running at
 * the same time can never take the total past --max-usd. Every call's tokens
 * and cost go to data/tag-trace.jsonl, which is also the ledger the cap is
 * read from: deleting it resets the cap. The Worker's own ceiling
 * (BUDGET_USD) does not see this spending; keep the two under $10 together.
 *
 * Files. data/ is git-ignored, because the trace holds TMDB's text:
 *   data/films.json           the films found, so a re-run need not search again
 *   data/tags.jsonl           one line per film tagged; a re-run skips these
 *   data/tag-trace.jsonl      every Ember call: prompt, reply, tokens, cost
 *   data/tag-failures.jsonl   films whose answer was unusable; skipped unless --retry-failed
 *   src/catalog.js            the compact catalog the Worker reads, rebuilt at the end
 */
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { META_CHAT, EMBER_MODEL, costUsd, usageOf } from '../src/ember.js';
import { GENRE_IDS, TAG_SYSTEM, TAG_SCHEMA, cleanTags, catalogFrom } from '../src/tags.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TMDB = 'https://api.themoviedb.org/3';
const DETAILS = { append_to_response: 'keywords,reviews,release_dates', language: 'en-US' };

const RECENT_YEARS = 5; // as RECENT_YEARS in src/worker.js
const RECENT_VOTES = 50; // as the Worker's taste and random searches
const RECENT_RATING = 5.5;
const RATE_PAGES = 10; // /api/rate-films reads at most ten pages a genre
const SEARCH_VOTES = 100; // as "Films like that" (filmsLike in src/worker.js): any era, 100+ votes
const SEARCH_FIRST_YEAR = 1915;
const MAX_PAGES = 500; // the most pages TMDB serves for one search
const TMDB_AT_ONCE = 6;
const SAMPLE = 20; // films a dry run builds prompts for
// Muse Ember reasons before it answers unless told not to (Meta's default is
// "max"), and reasoning is billed as output. Tagging needs little of it.
// The pilot at the default spent about 2,000 output tokens a film on a
// 40-token answer. "minimal" is the lowest level Meta accepts.
const REASONING_EFFORT = 'minimal';
const OUTPUT_TYPICAL = 70; // tokens in a typical visible answer; reasoning comes on top
const OUTPUT_WORST = 4000; // tokens set aside per call: above the most the pilot used at max reasoning (3,626)
const GIVE_UP_AFTER = 8; // failed calls in a row before the run stops
const CALL_TIMEOUT_MS = 60000;

const sleepFor = (ms) => new Promise((done) => setTimeout(done, ms));
const n = (x) => Number(x).toLocaleString('en-US');
const usd = (x) => `$${x > 0 && x < 0.01 ? x.toFixed(5) : x.toFixed(2)}`;

async function readJsonl(file) {
  const text = await readFile(file, 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).map((line) => {
    try { return JSON.parse(line); } catch (err) { return null; }
  }).filter(Boolean);
}

// Keys from the environment, else from .dev.vars.
export async function readKeys(root = ROOT) {
  const keys = { TMDB_TOKEN: process.env.TMDB_TOKEN || '', MODEL_API_KEY: process.env.MODEL_API_KEY || '' };
  const text = await readFile(join(root, '.dev.vars'), 'utf8').catch(() => '');
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m && m[1] in keys && !keys[m[1]]) keys[m[1]] = m[2].replace(/^(["'])(.*)\1$/, '$2');
  }
  return keys;
}

// ---------------------------------------------------------------------------
// What Ember is told about one film
// ---------------------------------------------------------------------------

const clip = (text, max) => {
  const t = String(text || '').trim();
  if (t.length <= max) return t;
  const cut = t.lastIndexOf(' ', max);
  return `${t.slice(0, cut > max * 0.6 ? cut : max)}…`;
};

// Reviews are messy: links, markdown and line breaks go, the words stay.
const cleanReview = (text) => String(text || '')
  .replace(/https?:\/\/\S+/g, ' ')
  .replace(/[*_#>`~|]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

export function filmBrief(d) {
  const us = ((d.release_dates && d.release_dates.results) || []).find((r) => r.iso_3166_1 === 'US');
  const rated = ((us && us.release_dates) || []).find((r) => r.certification);
  return {
    title: d.title,
    year: (d.release_date || '').slice(0, 4),
    genres: (d.genres || []).map((g) => g.name),
    minutes: d.runtime || null,
    certificate: rated ? rated.certification : 'unknown',
    overview: clip(d.overview, 600),
    keywords: ((d.keywords && d.keywords.keywords) || []).map((k) => k.name).slice(0, 15),
    reviews: ((d.reviews && d.reviews.results) || []).map((r) => clip(cleanReview(r.content), 500)).filter(Boolean).slice(0, 2),
  };
}

export function tagRequest(brief) {
  return {
    model: EMBER_MODEL,
    messages: [
      { role: 'system', content: TAG_SYSTEM },
      { role: 'user', content: JSON.stringify(brief) },
    ],
    response_format: { type: 'json_schema', json_schema: TAG_SCHEMA },
    reasoning_effort: REASONING_EFFORT,
  };
}

// The most one call could cost, set aside before it starts. Text runs about
// four characters a token; counting three errs high.
function worstCase(body) {
  return costUsd({ input: Math.ceil(JSON.stringify(body).length / 3), cached: 0, output: OUTPUT_WORST });
}

// ---------------------------------------------------------------------------
// TMDB and Ember
// ---------------------------------------------------------------------------

function tmdbClient(token, fetchImpl, sleep) {
  return async function get(path, params = {}) {
    const url = new URL(TMDB + path);
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    });
    for (let attempt = 1; ; attempt += 1) {
      let res = null;
      try {
        res = await fetchImpl(url, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
      } catch (err) {
        if (attempt >= 4) throw err;
      }
      if (res && res.ok) return res.json();
      if (res && res.status !== 429 && res.status < 500) throw new Error(`TMDB ${res.status} on ${path}`);
      if (attempt >= 4) throw new Error(`TMDB ${res ? res.status : 'unreachable'} on ${path}`);
      await sleep(400 * attempt);
    }
  };
}

// One call. Busy (429) and server errors are tried again; nothing is billed
// for those. A call with no answer at all is reported as lost: Meta may still
// have run it, so the caller counts it at its worst case.
async function askEmber(fetchImpl, key, body, sleep) {
  for (let attempt = 1; ; attempt += 1) {
    let res;
    try {
      res = await fetchImpl(META_CHAT, {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
      });
    } catch (err) {
      return { lost: true, error: err && err.name === 'TimeoutError' ? 'timed out' : String((err && err.message) || err) };
    }
    if (res.ok) {
      try { return { data: await res.json() }; } catch (err) { return { lost: true, error: 'reply was not JSON' }; }
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 4) {
      await sleep(1000 * 2 ** (attempt - 1));
      continue;
    }
    const detail = (await res.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 200);
    return { error: `Ember ${res.status}${detail && detail !== '{}' ? `: ${detail}` : ''}` };
  }
}

// Run fn over items, `size` at a time.
async function inPool(items, size, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

// ---------------------------------------------------------------------------
// Which films
// ---------------------------------------------------------------------------

// Calendar years from five years ago to today, so no one search passes TMDB's 500 pages.
function yearWindows(now) {
  const since = new Date(now);
  since.setUTCFullYear(since.getUTCFullYear() - RECENT_YEARS);
  const first = since.toISOString().slice(0, 10);
  const last = now.toISOString().slice(0, 10);
  const windows = [];
  for (let y = Number(first.slice(0, 4)); y <= Number(last.slice(0, 4)); y += 1) {
    windows.push({ from: y === Number(first.slice(0, 4)) ? first : `${y}-01-01`, to: y === Number(last.slice(0, 4)) ? last : `${y}-12-31` });
  }
  return windows;
}

// Every film the site might ask someone to rate or recommend: the films to
// rate first, most voted first, then recent films, most popular first.
export async function discoverFilms(get, { now = new Date(), log = () => {} } = {}) {
  const base = { include_adult: 'false', include_video: 'false', language: 'en-US' };
  const searches = [];
  for (const [name, id] of Object.entries(GENRE_IDS)) {
    searches.push({ pool: 'rate', pages: RATE_PAGES, params: { ...base, with_genres: id, sort_by: 'vote_count.desc' } });
    if (name !== 'horror') {
      searches.push({ pool: 'rate', pages: RATE_PAGES, params: { ...base, with_genres: id, sort_by: 'vote_count.desc', certification_country: 'US', certification: 'G|PG', without_genres: GENRE_IDS.horror } });
    }
  }
  // One search a calendar year, so no one search passes TMDB's 500 pages.
  for (let y = SEARCH_FIRST_YEAR; y <= now.getUTCFullYear(); y += 1) {
    searches.push({ pool: 'search', pages: MAX_PAGES, params: { ...base, sort_by: 'vote_count.desc', 'vote_count.gte': SEARCH_VOTES, 'primary_release_date.gte': `${y}-01-01`, 'primary_release_date.lte': `${y}-12-31` } });
  }
  for (const w of yearWindows(now)) {
    searches.push({ pool: 'recent', pages: MAX_PAGES, params: { ...base, sort_by: 'popularity.desc', 'vote_count.gte': RECENT_VOTES, 'vote_average.gte': RECENT_RATING, 'primary_release_date.gte': w.from, 'primary_release_date.lte': w.to } });
  }

  // A missing page costs up to twenty films, not the run.
  let missing = 0;
  const page = (s, p) => get('/discover/movie', { ...s.params, page: p }).catch(() => { missing += 1; return null; });
  const firsts = new Array(searches.length);
  await inPool(searches.map((_, i) => i), TMDB_AT_ONCE, async (i) => { firsts[i] = await page(searches[i], 1); });
  const results = searches.map((_, i) => [[1, (firsts[i] && firsts[i].results) || []]]);
  const rest = [];
  searches.forEach((s, i) => {
    const pages = Math.min(s.pages, (firsts[i] && firsts[i].total_pages) || 0);
    for (let p = 2; p <= pages; p += 1) rest.push([i, p]);
  });
  log(`  ${n(searches.length + rest.length)} TMDB searches`);
  await inPool(rest, TMDB_AT_ONCE, async ([i, p]) => {
    const data = await page(searches[i], p);
    results[i].push([p, (data && data.results) || []]);
  });
  if (missing) log(`  ${missing} search pages failed and were skipped`);

  const pools = { rate: new Map(), recent: new Map(), search: new Map() };
  searches.forEach((s, i) => results[i].sort((a, b) => a[0] - b[0]).forEach(([, films]) => films.forEach((m) => {
    if (m.poster_path && !pools[s.pool].has(m.id)) {
      pools[s.pool].set(m.id, { id: m.id, title: m.title, year: (m.release_date || '').slice(0, 4), score: s.pool === 'recent' ? m.popularity || 0 : m.vote_count || 0 });
    }
  })));
  const ordered = (pool) => [...pools[pool].values()].sort((a, b) => b.score - a.score).map(({ score, ...f }) => ({ ...f, pool }));
  const films = [];
  const seen = new Set();
  [...ordered('rate'), ...ordered('recent'), ...ordered('search')].forEach((f) => { if (!seen.has(f.id)) { seen.add(f.id); films.push(f); } });
  const both = [...pools.rate.keys()].filter((id) => pools.recent.has(id)).length;
  return { films, counts: { rate: pools.rate.size, recent: pools.recent.size, both, search: pools.search.size } };
}

// ---------------------------------------------------------------------------
// The catalog the Worker reads
// ---------------------------------------------------------------------------

function catalogModule(c) {
  const films = Object.entries(c.films).map(([id, code]) => `    ${JSON.stringify(id)}: ${JSON.stringify(code)},\n`).join('');
  return [
    '// Generated by scripts/tag-catalog.mjs from data/tags.jsonl. Do not edit by hand.',
    '//',
    '// How each film feels to watch, tagged by Muse Ember, one call per film.',
    '// One short code per TMDB film id:',
    '//   a digit 0-3 for each mood, in the order of `moods`',
    '//   the pace, as an index into `paces`',
    '//   the intensity, 0-3 (how dark, violent or frightening)',
    '//   one letter per tone, the most fitting first: a is tones[0], b is tones[1]...',
    '// src/tags.js reads it. `info` is what tagging cost, from data/tag-trace.jsonl.',
    'export const CATALOG = {',
    `  v: ${c.v},`,
    `  moods: ${JSON.stringify(c.moods)},`,
    `  paces: ${JSON.stringify(c.paces)},`,
    `  tones: ${JSON.stringify(c.tones)},`,
    `  info: ${JSON.stringify(c.info)},`,
    '  films: {',
  ].join('\n') + `\n${films}  },\n};\n`;
}

export async function compileCatalog(files, catalogFile) {
  const entries = {};
  const times = [];
  for (const line of await readJsonl(files.tags)) {
    const tags = cleanTags(line.tags);
    if (tags && Number.isInteger(line.id)) {
      entries[line.id] = tags;
      if (line.at) times.push(line.at);
    }
  }
  const calls = await readJsonl(files.trace);
  const sum = (field) => calls.reduce((total, c) => total + (c[field] || 0), 0);
  times.sort();
  const info = {
    films: Object.keys(entries).length,
    calls: calls.length,
    inputTokens: sum('inputTokens'),
    outputTokens: sum('outputTokens'),
    cachedTokens: sum('cachedTokens'),
    costUsd: Math.round(sum('costUsd') * 1e6) / 1e6,
    model: EMBER_MODEL,
    from: times[0] || null,
    to: times[times.length - 1] || null,
  };
  await writeFile(catalogFile, catalogModule(catalogFrom(entries, info)));
  return info;
}

// ---------------------------------------------------------------------------
// The run
// ---------------------------------------------------------------------------

export async function tagCatalog(options = {}, deps = {}) {
  const o = {
    maxUsd: 3.6, concurrency: 4, limit: Infinity, dryRun: false, compileOnly: false, retryFailed: false, rediscover: false,
    dir: join(ROOT, 'data'), catalogFile: join(ROOT, 'src', 'catalog.js'), ...options,
  };
  const fetchImpl = deps.fetch || ((...args) => globalThis.fetch(...args));
  const log = deps.log || console.log;
  const sleep = deps.sleep || sleepFor;
  const now = deps.now || (() => new Date());
  const files = {
    films: join(o.dir, 'films.json'),
    tags: join(o.dir, 'tags.jsonl'),
    trace: join(o.dir, 'tag-trace.jsonl'),
    failures: join(o.dir, 'tag-failures.jsonl'),
  };
  await mkdir(o.dir, { recursive: true });
  if (o.compileOnly) return { catalog: await compileCatalog(files, o.catalogFile) };

  const keys = deps.keys || await readKeys();
  if (!keys.TMDB_TOKEN) throw new Error('TMDB_TOKEN is not set, in the environment or .dev.vars.');
  if (!o.dryRun && !keys.MODEL_API_KEY) throw new Error('MODEL_API_KEY is not set, in the environment or .dev.vars.');
  const get = tmdbClient(keys.TMDB_TOKEN, fetchImpl, sleep);

  // 1. The films, found once and kept.
  let found = o.rediscover ? null : JSON.parse(await readFile(files.films, 'utf8').catch(() => 'null'));
  if (!found) {
    log('Searching TMDB for every film the site can recommend or ask people to rate…');
    found = { at: now().toISOString(), ...await discoverFilms(get, { now: now(), log }) };
    await writeFile(files.films, JSON.stringify(found));
  }
  const tagged = new Set((await readJsonl(files.tags)).map((line) => line.id));
  const failed = new Set((await readJsonl(files.failures)).map((line) => line.id));
  const spentBefore = (await readJsonl(files.trace)).reduce((sum, c) => sum + (c.costUsd || 0), 0);
  const queue = found.films.filter((f) => !tagged.has(f.id) && (o.retryFailed || !failed.has(f.id))).slice(0, o.limit);
  const c = found.counts;
  log(`Films: ${n(found.films.length)} (to rate ${n(c.rate)}, recent ${n(c.recent)}, in both ${n(c.both)}, searchable ${n(c.search || 0)}). Tagged already ${n(tagged.size)}, unusable before ${n(failed.size)}, to tag now ${n(queue.length)}.`);
  log(`Spent on tagging so far: ${usd(spentBefore)} of the ${usd(o.maxUsd)} cap.`);

  // 2. A dry run: the prompts for a sample, and what the whole run would cost.
  if (o.dryRun) {
    const sample = [];
    await inPool(queue.slice(0, SAMPLE).map((film, i) => [film, i]), TMDB_AT_ONCE, async ([film, i]) => {
      const d = await get(`/movie/${film.id}`, DETAILS).catch(() => null);
      if (d) sample.push({ i, film, body: tagRequest(filmBrief(d)) });
    });
    sample.sort((a, b) => a.i - b.i);
    const tokensIn = sample.map(({ body }) => Math.ceil(JSON.stringify(body).length / 4));
    const averageIn = Math.round(tokensIn.reduce((a, b) => a + b, 0) / (tokensIn.length || 1));
    const perFilmUsd = costUsd({ input: averageIn, cached: 0, output: OUTPUT_TYPICAL });
    const estimateUsd = Math.round(perFilmUsd * queue.length * 1e4) / 1e4;
    if (sample.length) log(`\nWhat Ember would be told about ${sample[0].film.title} (${sample[0].film.year}):\n${JSON.stringify(JSON.parse(sample[0].body.messages[1].content), null, 2)}\n`);
    log(`About ${n(averageIn)} tokens in and ${OUTPUT_TYPICAL} out a film, ${usd(perFilmUsd)} each. Tagging ${n(queue.length)} films: about ${usd(estimateUsd)} before reasoning tokens, which only a pilot can measure (npm run tag -- --limit 20).`);
    log('Dry run: no Ember calls were made.');
    return { dryRun: true, films: found.films.length, counts: c, toTag: queue.length, averageIn, perFilmUsd, estimateUsd, spentBefore };
  }

  // 3. One Ember call per film, never past the cap.
  const state = { spent: spentBefore, reserved: 0, inFlight: 0, done: 0, unusable: 0, lost: 0, errorsInRow: 0, stop: null };
  const started = Date.now();
  const waiting = [];
  const settled = () => new Promise((wake) => waiting.push(wake));
  let writes = Promise.resolve();
  const write = (file, record) => { writes = writes.then(() => appendFile(file, `${JSON.stringify(record)}\n`)); return writes; };
  const progress = () => {
    const finished = state.done + state.unusable;
    const minutes = finished ? Math.round((((Date.now() - started) / finished) * (queue.length - finished)) / 60000) : 0;
    log(`  ${n(finished)} of ${n(queue.length)} · ${usd(state.spent - spentBefore)} this run · about ${minutes} min left`);
  };

  await inPool(queue, Math.max(1, o.concurrency), async (film) => {
    if (state.stop) return;
    const details = await get(`/movie/${film.id}`, DETAILS).catch((err) => { log(`  skipped ${film.title}: ${err.message}`); return null; });
    if (!details || state.stop) return;
    const body = tagRequest(filmBrief(details));
    const reserve = worstCase(body);
    // Wait for calls in flight while this one would not fit under the cap.
    while (state.spent + state.reserved + reserve > o.maxUsd) {
      if (!state.inFlight) { state.stop = state.stop || 'the spending cap was reached'; return; }
      await settled();
      if (state.stop) return;
    }
    state.reserved += reserve;
    state.inFlight += 1;
    let outcome;
    try {
      outcome = await askEmber(fetchImpl, keys.MODEL_API_KEY, body, sleep);
    } finally {
      state.reserved -= reserve;
      state.inFlight -= 1;
    }
    const at = now().toISOString();
    const request = { messages: body.messages, structuredOutput: TAG_SCHEMA.name };
    if (outcome.data) {
      state.errorsInRow = 0;
      const message = (outcome.data.choices && outcome.data.choices[0] && outcome.data.choices[0].message) || {};
      const usage = usageOf(outcome.data, body, message);
      const cost = costUsd(usage);
      state.spent += cost;
      let tags = null;
      try { tags = cleanTags(JSON.parse(message.content)); } catch (err) { tags = null; }
      await write(files.trace, { at, filmId: film.id, title: film.title, model: EMBER_MODEL, request, response: message.content ?? null, inputTokens: usage.input, outputTokens: usage.output, reasoningTokens: usage.reasoning, cachedTokens: usage.cached, estimated: usage.estimated, costUsd: cost, ok: !!tags });
      if (tags) {
        state.done += 1;
        await write(files.tags, { id: film.id, title: film.title, year: film.year, pool: film.pool, tags, at });
      } else {
        state.unusable += 1;
        await write(files.failures, { id: film.id, title: film.title, reason: 'unusable answer', at });
      }
      if ((state.done + state.unusable) % 100 === 0) progress();
    } else {
      state.errorsInRow += 1;
      if (state.errorsInRow === 1) log(`  ${film.title}: ${outcome.error}`);
      if (outcome.lost) {
        // Counted at its worst case so the cap holds even if Meta billed it.
        // The film is not marked failed: the next run tries it again.
        state.lost += 1;
        state.spent += reserve;
        await write(files.trace, { at, filmId: film.id, title: film.title, model: EMBER_MODEL, request, response: null, error: outcome.error, inputTokens: Math.ceil(JSON.stringify(body).length / 3), outputTokens: OUTPUT_WORST, cachedTokens: 0, estimated: true, costUsd: reserve, ok: false });
      }
      if (state.errorsInRow >= GIVE_UP_AFTER) state.stop = state.stop || `Ember kept failing (${outcome.error})`;
    }
    waiting.splice(0).forEach((wake) => wake());
  });
  await writes;

  // 4. The catalog the Worker reads.
  const catalog = await compileCatalog(files, o.catalogFile);
  const spentRun = Math.round((state.spent - spentBefore) * 1e6) / 1e6;
  log(`\nTagged ${n(state.done)} films this run${state.unusable ? `, ${n(state.unusable)} unusable` : ''}${state.lost ? `, ${n(state.lost)} with no answer` : ''}. This run ${usd(spentRun)}${state.done ? ` (${usd(spentRun / state.done)} a film)` : ''}; all tagging ${usd(state.spent)} of the ${usd(o.maxUsd)} cap.`);
  if (state.stop) log(`Stopped early: ${state.stop}.`);
  log(`src/catalog.js now has ${n(catalog.films)} films. Check the totals against Meta's Usage page.`);
  return { tagged: state.done, unusable: state.unusable, lost: state.lost, spentRun, spentTotal: state.spent, stopped: state.stop, catalog };
}

function parseArgs(argv) {
  const o = {};
  const number = (flag, value) => {
    const x = Number(value);
    if (!Number.isFinite(x) || x <= 0) throw new Error(`${flag} needs a positive number`);
    return x;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') o.dryRun = true;
    else if (arg === '--compile') o.compileOnly = true;
    else if (arg === '--retry-failed') o.retryFailed = true;
    else if (arg === '--rediscover') o.rediscover = true;
    else if (arg === '--limit') o.limit = Math.floor(number(arg, argv[++i]));
    else if (arg === '--max-usd') o.maxUsd = number(arg, argv[++i]);
    else if (arg === '--concurrency') o.concurrency = Math.floor(number(arg, argv[++i]));
    else throw new Error(`Unknown option ${arg}. See the top of scripts/tag-catalog.mjs.`);
  }
  return o;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await tagCatalog(parseArgs(process.argv.slice(2)));
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
