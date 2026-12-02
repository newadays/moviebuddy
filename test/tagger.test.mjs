// The catalog tagger (scripts/tag-catalog.mjs) against stand-ins for TMDB and
// Muse Ember. Run with:  npm test     (no keys, no network, no spend)
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tagCatalog, filmBrief } from '../scripts/tag-catalog.mjs';
import { installFetchMock, calls, mock } from './mocks.mjs';
import { cleanTags, encodeTags, decodeTags, MOODS, PACES, TONES } from '../src/tags.js';

installFetchMock();
let passed = 0;
// Keys are handed over, so the real .dev.vars is never read.
const deps = { keys: { MODEL_API_KEY: 'm', TMDB_TOKEN: 't' }, log: () => {}, sleep: async () => {} };

// Each run works in a fresh folder of its own, catalog included.
async function run(options = {}, dir) {
  const where = dir || await mkdtemp(join(tmpdir(), 'movie-buddy-tags-'));
  const catalogFile = join(where, 'catalog.mjs');
  const summary = await tagCatalog({ dir: where, catalogFile, ...options }, deps);
  return { dir: where, catalogFile, summary };
}
const lines = async (file) => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const loadCatalog = async (file) => (await import(`${pathToFileURL(file).href}?v=${Date.now()}-${Math.random()}`)).CATALOG;
const discover = () => calls.tmdb.filter((c) => c.startsWith('/3/discover')).map((c) => new URL(`https://x${c}`).searchParams);
const asked = () => calls.ember.map((body) => JSON.parse(body.messages[1].content).title);

async function test(name, fn) {
  Object.assign(mock, { ember: 'good', discoverCount: 20, tags: null, tmdbFlaky: 0, brokenFilms: null, film: null, recentCount: null, thinVotes: 0 });
  calls.tmdb.length = 0; calls.ember.length = 0;
  await fn(); passed += 1; console.log('ok  ', name);
}

await test('tagger: Ember\'s answer is checked before it is kept, and stored as a short code', async () => {
  const answer = { moods: { lighter: 0, gripped: 3, moved: 1, amazed: 0 }, tones: ['Tense', 'twisty', 'not-a-tone', 'tense', 'dark', 'gritty', 'violent'], pace: 'fast', intensity: 2 };
  const tags = cleanTags(answer);
  assert.deepEqual(tags, { moods: answer.moods, tones: ['tense', 'twisty', 'dark', 'gritty'], pace: 'fast', intensity: 2 }, 'known tones only, four at most');
  assert.equal(cleanTags({ ...answer, intensity: 4 }), null, 'out of range');
  assert.equal(cleanTags({ ...answer, intensity: 1.5 }), null, 'not a whole number');
  assert.equal(cleanTags({ ...answer, moods: { lighter: 1 } }), null, 'a mood missing');
  assert.equal(cleanTags({ ...answer, tones: ['nope'] }), null, 'no known tone');
  assert.equal(cleanTags({ ...answer, pace: 'glacial' }), null);
  assert.equal(cleanTags('{"moods":{}}'), null);
  // Moods 0310, pace fast (2), intensity 2, tones tense twisty dark gritty.
  assert.equal(encodeTags(tags), '031022jkqp');
  assert.deepEqual(decodeTags('031022jkqp', { moods: MOODS, paces: PACES, tones: TONES }), tags);
});

await test('tagger: what Ember is told: the film\'s facts, with reviews cleaned and clipped', async () => {
  const brief = filmBrief({
    title: 'Heat', release_date: '1995-12-15', genres: [{ id: 80, name: 'Crime' }], runtime: 170,
    overview: 'A crew of thieves. '.repeat(60),
    keywords: { keywords: Array.from({ length: 20 }, (_, i) => ({ name: `k${i}` })) },
    release_dates: { results: [{ iso_3166_1: 'GB', release_dates: [{ certification: '15' }] }, { iso_3166_1: 'US', release_dates: [{ certification: '' }, { certification: 'R' }] }] },
    reviews: { results: [{ content: '**Great** film, see https://example.com/review\n\n> tense' }, { content: '   ' }, { content: 'Two.' }, { content: 'Three.' }] },
  });
  assert.deepEqual({ year: brief.year, genres: brief.genres, minutes: brief.minutes, certificate: brief.certificate }, { year: '1995', genres: ['Crime'], minutes: 170, certificate: 'R' });
  assert.equal(brief.keywords.length, 15);
  assert.ok(brief.overview.length <= 601 && brief.overview.endsWith('…'));
  assert.deepEqual(brief.reviews, ['Great film, see tense', 'Two.'], 'links and markdown gone, empty reviews skipped, two at most');
  assert.equal(filmBrief({ title: 'Bare' }).certificate, 'unknown');
});

await test('tagger: a dry run finds both pools and prices the run, with no Ember calls', async () => {
  const { dir, summary } = await run({ dryRun: true });
  assert.equal(calls.ember.length, 0);
  // The stand-in TMDB: every genre but comedy has films 101-200, comedy 601-700, recent searches 101-200.
  assert.deepEqual(summary.counts, { rate: 200, recent: 100, both: 100, search: 100 });
  assert.equal(summary.films, 200);
  assert.ok(summary.perFilmUsd > 0 && summary.estimateUsd > 0);
  const q = discover();
  assert.ok(q.some((p) => p.get('sort_by') === 'vote_count.desc' && p.get('certification') === 'G|PG' && p.get('without_genres') === '27'), 'films to rate with kids watching');
  assert.ok(q.some((p) => p.get('sort_by') === 'popularity.desc' && p.get('vote_count.gte') === '50' && p.get('vote_average.gte') === '5.5'), 'recent films');
  assert.ok(q.some((p) => p.get('sort_by') === 'vote_count.desc' && p.get('vote_count.gte') === '100' && p.get('primary_release_date.gte') === '1915-01-01'), 'every film search can show, a year at a time');
  assert.ok(q.filter((p) => p.get('sort_by') === 'vote_count.desc' && !p.get('vote_count.gte')).every((p) => Number(p.get('page')) <= 10));
  assert.equal((await lines(join(dir, 'tag-trace.jsonl'))).length, 0);
  // The films found are kept: the next run does not search again.
  calls.tmdb.length = 0;
  await run({ dryRun: true }, dir);
  assert.equal(discover().length, 0);
});

await test('tagger: one Ember call per film, each call\'s tokens and cost kept, then the catalog the Worker reads', async () => {
  const { dir, catalogFile, summary } = await run({ limit: 5 });
  assert.equal(calls.ember.length, 5);
  const [first] = calls.ember;
  assert.equal(first.model, 'muse-ember-1.0');
  assert.deepEqual({ name: first.response_format.json_schema.name, strict: first.response_format.json_schema.strict }, { name: 'FilmTags', strict: true });
  assert.ok(!first.tools);
  assert.equal(first.reasoning_effort, 'minimal', 'tagging needs little reasoning, and reasoning is billed as output');
  assert.ok(calls.ember.every((body) => body.messages[0].content === first.messages[0].content), 'the same system prompt every time, for the cached rate');
  assert.deepEqual(JSON.parse(first.messages[1].content).reviews, ['Gripping from start to end. More at']);

  const trace = await lines(join(dir, 'tag-trace.jsonl'));
  assert.equal(trace.length, 5);
  // 900 tokens in and 100 out, at $0.10 and $0.50 a million.
  assert.ok(trace.every((c) => c.ok && c.inputTokens === 900 && c.outputTokens === 100 && c.costUsd === 0.00014 && c.request.messages.length === 2 && c.response));
  const tagged = await lines(join(dir, 'tags.jsonl'));
  assert.deepEqual(tagged.map((line) => line.id).sort((a, b) => a - b), [101, 102, 103, 104, 105], 'most-voted films to rate first');
  assert.ok(tagged.every((line) => line.tags.tones.join() === 'tense,twisty'), 'an unknown tone is dropped');
  assert.deepEqual({ tagged: summary.tagged, spentRun: summary.spentRun }, { tagged: 5, spentRun: 0.0007 });

  const catalog = await loadCatalog(catalogFile);
  assert.deepEqual(Object.keys(catalog.films), ['101', '102', '103', '104', '105']);
  assert.deepEqual(decodeTags(catalog.films['101'], catalog), tagged.find((line) => line.id === 101).tags);
  assert.deepEqual({ films: catalog.info.films, calls: catalog.info.calls, costUsd: catalog.info.costUsd }, { films: 5, calls: 5, costUsd: 0.0007 });
  assert.ok(!JSON.stringify(catalog).includes('Film 101'), 'no titles or TMDB text in the catalog');

  // --compile rebuilds it from the files alone.
  calls.tmdb.length = 0;
  const rebuilt = await run({ compileOnly: true }, dir);
  assert.equal(rebuilt.summary.catalog.films, 5);
  assert.equal(calls.tmdb.length + calls.ember.length, 5, 'no new calls');
});

await test('tagger: never spends past the cap, waiting on calls in flight; the cap covers every run', async () => {
  const cap = 0.006; // a few calls' worst case, which includes reasoning
  const { dir, summary } = await run({ maxUsd: cap, concurrency: 4 });
  const trace = await lines(join(dir, 'tag-trace.jsonl'));
  const spent = trace.reduce((sum, c) => sum + c.costUsd, 0);
  assert.ok(spent <= cap, `spent ${spent}`);
  assert.ok(trace.length >= 3, 'the cap is used, not left idle');
  assert.match(summary.stopped, /cap/);
  // The trace is the ledger: a second run under the same cap has nothing left.
  calls.ember.length = 0;
  const again = await run({ maxUsd: cap }, dir);
  assert.equal(calls.ember.length, 0);
  assert.match(again.summary.stopped, /cap/);
  // A higher cap carries on with films not yet tagged.
  const more = await run({ maxUsd: cap * 2, limit: 3 }, dir);
  const ids = (await lines(join(dir, 'tags.jsonl'))).map((line) => line.id);
  assert.equal(more.summary.tagged, 3);
  assert.equal(new Set(ids).size, ids.length, 'no film tagged twice');
});

await test('tagger: an unusable answer is paid for but kept out, and not asked again unless --retry-failed', async () => {
  mock.tags = (brief) => (brief.title === 'Film 102' ? 'Sure! Here are the tags.' : null);
  const { dir, summary } = await run({ limit: 3, concurrency: 1 });
  assert.deepEqual({ tagged: summary.tagged, unusable: summary.unusable }, { tagged: 2, unusable: 1 });
  assert.deepEqual((await lines(join(dir, 'tag-failures.jsonl'))).map((f) => f.id), [102]);
  const call = (await lines(join(dir, 'tag-trace.jsonl'))).find((c) => c.filmId === 102);
  assert.ok(!call.ok && call.costUsd > 0);
  calls.ember.length = 0;
  await run({ limit: 3, concurrency: 1 }, dir);
  assert.deepEqual(asked(), ['Film 104', 'Film 105', 'Film 106']);
  calls.ember.length = 0;
  mock.tags = null;
  await run({ limit: 1, retryFailed: true }, dir);
  assert.deepEqual(asked(), ['Film 102']);
});

await test('tagger: refused calls are retried and cost nothing; a call with no answer is counted at its worst case', async () => {
  mock.ember = 'down';
  const down = await run({ concurrency: 1 });
  assert.equal(down.summary.stopped, 'Ember kept failing (Ember 500)');
  assert.equal(calls.ember.length, 8 * 4, 'four tries a film, eight films in a row, then stop');
  assert.equal((await lines(join(down.dir, 'tag-trace.jsonl'))).length, 0, 'nothing billed');
  assert.equal((await lines(join(down.dir, 'tag-failures.jsonl'))).length, 0, 'the films stay in the queue');

  calls.ember.length = 0;
  mock.ember = 'network';
  const lost = await run({ limit: 2, concurrency: 1 });
  const trace = await lines(join(lost.dir, 'tag-trace.jsonl'));
  assert.equal(lost.summary.lost, 2);
  assert.ok(trace.length === 2 && trace.every((c) => !c.ok && c.estimated && c.error === 'fetch failed' && c.costUsd > 0.0002));
  assert.equal((await lines(join(lost.dir, 'tags.jsonl'))).length + (await lines(join(lost.dir, 'tag-failures.jsonl'))).length, 0, 'tried again next run');
});

console.log(`\n${passed} tests passed`);
