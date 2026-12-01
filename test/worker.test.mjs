// Run with:  npm test     (no keys or network needed)
import assert from 'node:assert/strict';
import worker from '../src/worker.js';
import pagesDoor from '../pages/dist/_worker.js';
import { makeKV, makeAssets, installFetchMock, calls, mock } from './mocks.mjs';
import { reciprocalRank, averagePrecision, ndcg, scoreList } from '../src/metrics.js';
import { useCatalog, catalogFrom } from '../src/tags.js';

installFetchMock();
// The stand-in films reuse small TMDB ids that the real catalog may have
// tagged, so every test starts with no tags; the catalog tests add their own.
const NO_TAGS = catalogFrom({});
const SITE = 'https://moviebuddy.example';
let passed = 0;

function env(extra = {}) {
  return { USAGE: makeKV(), ASSETS: makeAssets(new URL('../public', import.meta.url).pathname), TMDB_TOKEN: 't', MODEL_API_KEY: 'm', PICKER: 'agent', ...extra };
}
function req(path, { method = 'GET', body, ip = '1.1.1.1', origin = SITE, cf } = {}) {
  const headers = { 'CF-Connecting-IP': ip };
  if (origin) headers.Origin = origin;
  if (body) headers['Content-Type'] = 'application/json';
  const request = new Request(SITE + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (cf) Object.defineProperty(request, 'cf', { value: cf }); // what Cloudflare attaches: city, country
  return request;
}
const call = async (e, path, opts) => { const res = await worker.fetch(req(path, opts), e); return { status: res.status, data: await res.json() }; };
const post = (e, path, body, opts = {}) => call(e, path, { method: 'POST', body, ...opts });

const HOST = 'hosthosthosthost';
const DANA = 'danadanadanadana';
const SAM = 'samsamsamsamsam1';
const hostAnswers = { mood: 'gripped', time: 'long', services: [8] };

async function party(e, extra = {}) {
  const { data } = await post(e, '/api/party', { mid: HOST, name: 'Gbenga', answers: hostAnswers, ...extra });
  return data.party.id;
}
const round = (e, id, extra = {}, opts) => post(e, `/api/party/${id}/round`, { mid: HOST, ...extra }, opts);
const vote = (e, id, mid, n, yes) => post(e, `/api/party/${id}/votes`, { mid, round: n, votes: yes });
const state = (e, id, mid) => call(e, `/api/party/${id}?mid=${mid}`).then((r) => r.data.party);
const tools = () => calls.ember.filter((b) => b.tools).length;

async function test(name, fn) {
  Object.assign(mock, { ember: 'good', discoverCount: 20, turnstileOk: true, runtime: 103, recentCount: null, tmdbFlaky: 0, brokenFilms: null, film: null, thinVotes: 0, find: null });
  calls.tmdb.length = 0; calls.ember.length = 0; calls.turnstile.length = 0;
  useCatalog(NO_TAGS);
  await fn(); passed += 1; console.log('ok  ', name);
}

// ---------------------------------------------------------------- the agent

await test('solo round: the agent searches, then answers with three real films', async () => {
  const e = env();
  const id = await party(e);
  const { status, data } = await round(e, id);
  assert.equal(status, 200);
  assert.equal(data.round.variant, 'agent');
  assert.equal(data.round.fallback, null);
  assert.equal(data.round.toolCalls, 1);
  assert.equal(data.round.checks.all_passed, true);
  const p = data.party.picks[0];
  assert.equal(data.party.picks.length, 3);
  assert.equal(p.meta, '2019 · 1h 43m · Thriller');
  assert.equal(p.poster, 'https://image.tmdb.org/t/p/w500/p101.jpg');
  assert.equal(p.byEmber, true);
  assert.deepEqual(p.fitsNames, ['you']);
  assert.deepEqual({ type: p.watch.type, service: p.watch.service, youHave: p.watch.youHave }, { type: 'subscription', service: 'Netflix', youHave: true });
  assert.equal(JSON.stringify(data.party).includes('options'), false, 'the raw service list stays on the server');
  assert.equal(p.trailerUrl, 'https://www.youtube.com/watch?v=yt101');
  assert.equal(calls.ember.length, 3, 'tool step, note, final answer');
  assert.deepEqual({ left: data.usage.left, tokens: data.usage.tokens }, { left: 9, tokens: 3000 });
  // Three calls of 900 tokens in and 100 out, at $0.10 and $0.50 per million.
  assert.equal(data.round.costUsd, 0.00042);
  assert.equal(data.usage.costUsd, 0.00042);
  assert.deepEqual(data.party.cost, { usd: 0.00042, tokens: 3000, calls: 3, searches: 1, estimated: false, agent: true, random: false, taste: false });
});

await test('Meta request format: tools with auto choice, then a schema-only final call', async () => {
  const e = env();
  await round(e, await party(e));
  const [step, , final] = calls.ember;
  assert.equal(step.model, 'muse-ember-1.0');
  assert.equal(step.tool_choice, 'auto');
  assert.equal(step.parallel_tool_calls, false);
  assert.deepEqual(step.tools.map((t) => t.function.name), ['search_films', 'get_film']);
  assert.equal(final.tools, undefined);
  assert.equal(final.response_format.type, 'json_schema');
  const assistant = final.messages.find((m) => m.role === 'assistant' && m.tool_calls);
  const toolMsg = final.messages.find((m) => m.role === 'tool');
  assert.equal(toolMsg.tool_call_id, assistant.tool_calls[0].id, 'tool result answers the call it belongs to');
});

await test('the Worker enforces the rules whatever the agent asks for', async () => {
  const e = env();
  const id = await party(e, { answers: { mood: 'lighter', time: 'short', services: [8, 9] }, kids: true });
  await round(e, id); // the stand-in agent asks for max_minutes 500
  const q = new URL('https://x' + calls.tmdb.find((c) => c.startsWith('/3/discover'))).searchParams;
  assert.equal(q.get('with_runtime.lte'), '90', 'time limit wins over the agent');
  assert.equal(q.get('certification'), 'G|PG', 'exactly G or PG: "PG or lower" would let unrated films in');
  assert.equal(q.get('certification.lte'), null);
  assert.equal(q.get('without_genres'), '27', 'no horror with kids');
  assert.equal(q.get('with_watch_providers'), '8|9');
  assert.equal(q.get('with_genres'), '53|35', 'genres are the agent\'s choice');
});

await test('searches stay recent: last five years, loosened before going older, never classics', async () => {
  const ago = (years) => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - years); return d.toISOString().slice(0, 10); };
  const discover = () => calls.tmdb.filter((c) => c.startsWith('/3/discover')).map((c) => new URL('https://x' + c).searchParams);

  // Plenty of recent films: every search stays inside the five-year window.
  const e = env();
  await round(e, await party(e));
  assert.ok(discover().length > 0);
  assert.ok(discover().every((q) => q.get('primary_release_date.gte') === ago(5)));

  // Too few with the strict filters: loosen them, still within five years.
  calls.tmdb.length = 0;
  mock.recentCount = 2;
  const e2 = env();
  await round(e2, await party(e2));
  const queries = discover();
  assert.ok(queries.every((q) => q.has('primary_release_date.gte')), 'no search without a date floor');
  assert.ok(queries.every((q) => q.get('primary_release_date.gte') >= ago(10)), 'never older than ten years');
  assert.ok(queries.some((q) => q.get('primary_release_date.gte') === ago(5) && q.get('vote_count.gte') === '50'), 'loosened, still recent');
});

await test('names and services never reach Ember; people are P1, P2', async () => {
  const e = env();
  const id = await party(e);
  await post(e, `/api/party/${id}/join`, { mid: DANA, name: 'Dana', answers: { mood: 'lighter', time: 'medium', services: [1899] } });
  await round(e, id);
  const sent = JSON.stringify(calls.ember);
  assert.ok(!sent.includes('Gbenga') && !sent.includes('Dana'));
  assert.deepEqual(JSON.parse(calls.ember[0].messages[1].content).people.map((p) => p.label), ['P1', 'P2']);
});

await test('each person\'s genres reach the agent, and the fallback searches with them', async () => {
  const e = env();
  const id = await party(e, { answers: { ...hostAnswers, genres: ['comedy', 'science fiction'] } });
  await post(e, `/api/party/${id}/join`, { mid: DANA, name: 'Dana', answers: { mood: 'lighter', time: 'medium', services: [8] } });
  await round(e, id);
  const people = JSON.parse(calls.ember[0].messages[1].content).people;
  assert.deepEqual(people.map((p) => p.genres), [['comedy', 'science fiction'], 'any']);
  assert.ok(calls.ember[0].messages[0].content.includes('genres people picked'));

  calls.tmdb.length = 0;
  const off = env({ AGENT: 'off' });
  await round(off, await party(off, { answers: { ...hostAnswers, genres: ['horror', 'comedy'] } }));
  const q = new URL('https://x' + calls.tmdb.find((c) => c.startsWith('/3/discover'))).searchParams;
  assert.equal(q.get('with_genres'), '27|35', 'picked genres, not the mood\'s');
});

// ---------------------------------------------------------------- the random picker (default)

await test('random picker: one recent film per picked genre, explained by Ember', async () => {
  const twoYearsAgo = (() => { const d = new Date(); d.setUTCFullYear(d.getUTCFullYear() - 2); return d.toISOString().slice(0, 10); })();
  const e = env({ PICKER: 'random' });
  const id = await party(e, { answers: { ...hostAnswers, genres: ['comedy', 'horror', 'drama'] } });
  const { status, data } = await round(e, id);
  assert.equal(status, 200);
  assert.deepEqual(data.party.picks.map((p) => p.pickedFor), ['comedy', 'horror', 'drama']);
  assert.ok(data.party.picks.every((p) => p.byEmber && p.why));
  const discover = calls.tmdb.filter((c) => c.startsWith('/3/discover')).map((c) => new URL('https://x' + c).searchParams);
  assert.deepEqual([...new Set(discover.map((q) => q.get('with_genres')))], ['35', '27', '18'], 'one genre per film');
  assert.ok(discover.every((q) => q.get('primary_release_date.gte') === twoYearsAgo), 'last two years');
  assert.equal(calls.ember.length, 1, 'one Ember call to explain, no tool loop');
  assert.ok(!calls.ember[0].tools);
  assert.equal(data.party.cost.random, true);
  assert.equal(new Set(data.party.picks.map((p) => p.id)).size, 3, 'three different films');
});

await test('random picker: no genres picked uses the mood; one genre fills all three', async () => {
  const e = env({ PICKER: 'random' });
  const { data } = await round(e, await party(e, { answers: { ...hostAnswers, genres: ['comedy'] } }));
  assert.deepEqual(data.party.picks.map((p) => p.pickedFor), ['comedy', 'comedy', 'comedy']);
  const e2 = env({ PICKER: 'random' });
  const mood = await round(e2, await party(e2, { answers: { ...hostAnswers, mood: 'gripped', genres: [] } }));
  assert.ok(mood.data.party.picks.every((p) => ['thriller', 'crime', 'mystery', 'action'].includes(p.pickedFor)));
});

await test('random picker: everyone takes turns, the host does not get every genre', async () => {
  const e = env({ PICKER: 'random' });
  const id = await party(e, { answers: { ...hostAnswers, genres: ['family', 'documentary', 'history'] } });
  await post(e, `/api/party/${id}/join`, { mid: DANA, name: 'Dana', answers: { ...hostAnswers, genres: ['romance', 'thriller', 'drama'] } });
  const first = await round(e, id);
  assert.deepEqual(first.data.party.picks.map((p) => p.pickedFor), ['family', 'romance', 'documentary']);
  assert.deepEqual(first.data.party.picks.map((p) => p.pickedByNames), [['you'], ['Dana'], ['you']]);
  const brief = JSON.parse(calls.ember[0].messages[1].content);
  assert.deepEqual(brief.films.map((f) => f.picked_by), [['P1'], ['P2'], ['P1']]);
  assert.match(calls.ember[0].messages[2].content, /Never quote the mood/);
  const danas = await state(e, id, DANA);
  assert.deepEqual(danas.picks.map((p) => p.pickedByNames), [['Gbenga'], ['you'], ['Gbenga']]);
  // The next round, Dana goes first.
  const second = await round(e, id);
  assert.deepEqual(second.data.party.picks.map((p) => p.pickedFor), ['romance', 'family', 'thriller']);
});

await test('random picker: a genre two people share comes first, picked for both', async () => {
  const e = env({ PICKER: 'random' });
  const id = await party(e, { answers: { ...hostAnswers, genres: ['comedy', 'drama'] } });
  await post(e, `/api/party/${id}/join`, { mid: DANA, name: 'Dana', answers: { ...hostAnswers, genres: ['horror', 'drama'] } });
  const { data } = await round(e, id);
  assert.deepEqual(data.party.picks.map((p) => p.pickedFor), ['drama', 'comedy', 'horror']);
  assert.deepEqual(data.party.picks[0].pickedByNames, ['you', 'Dana']);
});

await test('age group: kids get only G or PG and no horror; adults get no family films unless asked', async () => {
  const discover = () => calls.tmdb.filter((c) => c.startsWith('/3/discover')).map((c) => new URL('https://x' + c).searchParams);
  const kids = env({ PICKER: 'random' });
  await round(kids, await party(kids, { answers: { ...hostAnswers, genres: ['comedy'] }, kids: true }));
  assert.ok(discover().every((q) => q.get('certification') === 'G|PG' && q.get('certification_country') === 'US' && q.get('without_genres') === '27'));
  calls.tmdb.length = 0;
  const adults = env({ PICKER: 'random' });
  await round(adults, await party(adults, { answers: { ...hostAnswers, genres: ['comedy'] } }));
  assert.ok(discover().every((q) => q.get('without_genres') === '10751' && !q.get('certification')));
  calls.tmdb.length = 0;
  const asked = env({ PICKER: 'random' });
  await round(asked, await party(asked, { answers: { ...hostAnswers, genres: ['family'] } }));
  assert.ok(discover().every((q) => !q.get('without_genres')), 'someone asked for family films');
});

await test('random picker: films over the time limit are never shown, even if TMDB lets them through', async () => {
  const e = env({ PICKER: 'random' });
  mock.runtime = 140; // TMDB's runtime filter passed them, but the films run long
  const { status } = await round(e, await party(e, { answers: { ...hostAnswers, time: 'medium', genres: ['comedy'] } }));
  assert.equal(status, 404);
  assert.equal(calls.ember.length, 0, 'nothing to explain, nothing spent');
});

await test('random picker: Ember down still shows the three films with TMDB descriptions', async () => {
  const e = env({ PICKER: 'random' });
  mock.ember = 'down';
  const { status, data } = await round(e, await party(e, { answers: { ...hostAnswers, genres: ['drama'] } }));
  assert.equal(status, 200);
  assert.equal(data.party.picks.length, 3);
  assert.ok(data.party.picks.every((p) => p.why && !p.byEmber));
});

await test('random picker: films TMDB cannot load are skipped and failed requests are retried', async () => {
  const e = env({ PICKER: 'random' });
  mock.brokenFilms = (id) => id % 2 === 0; // half the films never load
  const id = await party(e, { answers: { ...hostAnswers, genres: ['comedy'] } });
  mock.tmdbFlaky = 2; // and the next two requests fail
  const { status, data } = await round(e, id);
  assert.equal(status, 200);
  assert.equal(data.party.picks.length, 3);
  assert.ok(data.party.picks.every((p) => Number(p.id) % 2 === 1));
});

await test('agent that searches twice: both searches are in the trace', async () => {
  mock.ember = 'two-searches';
  const e = env();
  const id = await party(e);
  const { data } = await round(e, id);
  assert.equal(data.round.toolCalls, 2);
  const stored = JSON.parse(e.USAGE.map.get(`p:${id}:r:1`));
  const searches = stored.trace.steps.filter((s) => s.tool === 'search_films');
  assert.deepEqual(searches.map((s) => s.args.genres), [['thriller', 'comedy'], ['comedy', 'crime']]);
  assert.ok(searches.every((s) => s.results === 12 && s.tokens === 1000));
});

await test('agent that never stops is cut off after three tool calls and still answers', async () => {
  mock.ember = 'never-stops';
  const e = env();
  const { data } = await round(e, await party(e));
  assert.equal(tools(), 3);
  assert.equal(data.round.toolCalls, 3);
  assert.equal(data.party.picks.length, 3);
  assert.equal(data.round.checks.within_step_limit, true);
});

await test('agent failures fall back to the pipeline and say why', async () => {
  for (const [mode, reason] of [['no-tools', /too few films/], ['bad-args', /too few films/]]) {
    mock.ember = mode;
    const e = env();
    const { status, data } = await round(e, await party(e));
    assert.equal(status, 200, mode);
    assert.match(data.round.fallback, reason, mode);
    assert.equal(data.party.picks.length, 3, mode);
    if (mode === 'bad-args') assert.equal(data.round.checks.tool_calls_valid, false);
  }
});

await test('invented films are dropped and the check records it', async () => {
  mock.ember = 'bad-ids';
  const e = env();
  const { data } = await round(e, await party(e));
  assert.ok(data.party.picks.every((p) => Number(p.id) < 200));
  assert.equal(data.party.picks.length, 3);
  assert.equal(data.round.checks.no_invented_films, false);
  assert.equal(data.round.checks.all_passed, false);
});

await test('non-JSON answers or an Ember outage still give three films', async () => {
  for (const mode of ['garbage', 'down']) {
    mock.ember = mode;
    const e = env();
    const { status, data } = await round(e, await party(e));
    assert.equal(status, 200, mode);
    assert.equal(data.party.picks.length, 3, mode);
    assert.ok(data.party.picks.every((p) => p.byEmber === false && p.why.length > 0), mode);
    if (mode === 'down') assert.equal(data.party.cost.usd, 0, 'an outage costs nothing');
  }
});

await test('every member sees what the round cost; friends pay nothing', async () => {
  const e = env();
  const id = await party(e);
  await post(e, `/api/party/${id}/join`, { mid: DANA, name: 'Dana', answers: hostAnswers }, { ip: '9.9.9.9' });
  await round(e, id);
  assert.equal((await state(e, id, DANA)).cost.usd, 0.00042);
  const danaUsage = (await call(e, '/api/usage', { ip: '9.9.9.9' })).data.usage;
  assert.deepEqual({ used: danaUsage.used, costUsd: danaUsage.costUsd }, { used: 0, costUsd: 0 });
});

await test('films over the time limit fail the check', async () => {
  mock.runtime = 170;
  const e = env();
  const id = await party(e, { answers: { mood: 'gripped', time: 'short', services: [] } });
  const { data } = await round(e, id);
  assert.equal(data.round.checks.within_time_limit, false);
});

await test('AGENT=off runs the pipeline only: one Ember call', async () => {
  const e = env({ AGENT: 'off' });
  const { data } = await round(e, await party(e));
  assert.equal(data.round.variant, 'pipeline');
  assert.deepEqual({ usd: data.party.cost.usd, calls: data.party.cost.calls, agent: data.party.cost.agent }, { usd: 0.00014, calls: 1, agent: false });
  assert.equal(calls.ember.length, 1);
  assert.equal(data.party.picks.length, 3);
});

// ---------------------------------------------------------------- groups

await test('a group: join, shared picks, hidden votes, then the match', async () => {
  const e = env();
  const id = await party(e);
  let s = await state(e, id, DANA);
  assert.deepEqual({ joined: s.joined, hostName: s.hostName, memberCount: s.memberCount, kids: s.kids }, { joined: false, hostName: 'Gbenga', memberCount: 1, kids: false });
  // A guest invited to a family-safe group is told so before answering.
  assert.equal((await state(e, await party(e, { kids: true }), DANA)).kids, true);

  await post(e, `/api/party/${id}/join`, { mid: DANA, name: 'Dana', answers: { mood: 'lighter', time: 'medium', services: [1899] } });
  await post(e, `/api/party/${id}/join`, { mid: SAM, name: 'Sam', answers: { mood: 'gripped', time: 'long', services: [] } });
  assert.equal((await round(e, id, { mid: DANA })).status, 403, 'only the host starts a round');
  const r = await round(e, id);
  assert.equal(r.status, 200);

  s = await state(e, id, DANA);
  assert.deepEqual(s.members.map((m) => [m.name, m.isYou, m.isHost]), [['Gbenga', false, true], ['Dana', true, false], ['Sam', false, false]]);
  assert.deepEqual(s.picks.map((p) => p.id), ['101', '102', '103']);
  assert.deepEqual(s.picks[0].fitsNames, ['Gbenga', 'you', 'Sam']);
  assert.deepEqual(s.picks[1].fitsNames, ['Gbenga']);
  // The film is on Netflix (Gbenga has it) and Max (Dana has it). Each person
  // is shown a service of their own; Sam, with none, sees who does have one.
  const watch = (st) => ({ service: st.picks[0].watch.service, youHave: st.picks[0].watch.youHave, haveNames: st.picks[0].watch.haveNames });
  assert.deepEqual(watch(s), { service: 'Max', youHave: true, haveNames: [] });
  assert.deepEqual(watch(await state(e, id, HOST)), { service: 'Netflix', youHave: true, haveNames: [] });
  assert.deepEqual(watch(await state(e, id, SAM)), { service: 'Netflix', youHave: false, haveNames: ['Gbenga'] });
  assert.equal(s.results, null, 'no peeking before you vote');
  assert.equal(JSON.stringify(s).includes(HOST), false, 'member ids are never sent to other members');

  const yes = (ids) => ['101', '102', '103'].map((p) => ({ id: p, vote: ids.includes(p) ? 'yes' : 'no', reason: ids.includes(p) ? '' : 'seen' }));
  await vote(e, id, HOST, 1, yes(['101', '102']));
  s = (await vote(e, id, DANA, 1, yes(['101', '103']))).data.party;
  assert.equal(s.allVoted, false);
  assert.deepEqual(s.members.map((m) => m.voted), [true, true, false]);
  assert.deepEqual(s.results.map((x) => [x.id, x.yes, x.everyone]), [['101', 2, false], ['102', 1, false], ['103', 1, false]]);

  s = (await vote(e, id, SAM, 1, yes(['101']))).data.party;
  assert.equal(s.allVoted, true);
  assert.deepEqual(s.results.map((x) => [x.id, x.yes, x.of, x.everyone]), [['101', 3, 3, true], ['102', 1, 3, false], ['103', 1, 3, false]]);
});

await test('the group\'s strictest time limit and combined services apply', async () => {
  const e = env();
  const id = await party(e, { answers: { mood: 'gripped', time: 'long', services: [8] } });
  await post(e, `/api/party/${id}/join`, { mid: DANA, name: 'Dana', answers: { mood: 'lighter', time: 'short', services: [1899] } });
  await round(e, id);
  const q = new URL('https://x' + calls.tmdb.find((c) => c.startsWith('/3/discover'))).searchParams;
  assert.equal(q.get('with_runtime.lte'), '90');
  assert.equal(q.get('with_watch_providers'), '8|1899');
});

await test('a second round skips seen films and tells Ember what was rejected', async () => {
  const e = env();
  const id = await party(e);
  await round(e, id);
  await vote(e, id, HOST, 1, [{ id: '101', vote: 'no', reason: 'too-long' }, { id: '102', vote: 'yes' }, { id: '103', vote: 'no', reason: 'seen' }]);
  calls.ember.length = 0;
  const { data } = await round(e, id);
  assert.equal(data.party.round, 2);
  assert.deepEqual(data.party.picks.map((p) => p.id), ['104', '105', '106']);
  const brief = JSON.parse(calls.ember[0].messages[1].content);
  assert.deepEqual(brief.rejected, [{ title: 'Film 101', reason: 'too-long' }, { title: 'Film 103', reason: 'seen' }]);
  assert.deepEqual(brief.liked, ['Film 102']);
  assert.equal(data.party.yourVotes, null, 'new round starts unvoted');
});

await test('someone who joins mid-round waits for the next one', async () => {
  const e = env();
  const id = await party(e);
  await round(e, id);
  await post(e, `/api/party/${id}/join`, { mid: DANA, name: 'Dana', answers: hostAnswers });
  const s = await state(e, id, DANA);
  assert.equal(s.inRound, false);
  const host = (await vote(e, id, HOST, 1, [{ id: '101', vote: 'yes' }])).data.party;
  assert.equal(host.allVoted, true, 'the latecomer does not block the round');
});

await test('group size cap, bad ids and unknown groups', async () => {
  const e = env();
  const id = await party(e);
  for (let i = 0; i < 7; i += 1) await post(e, `/api/party/${id}/join`, { mid: `member${i}`.padEnd(16, 'x'), name: `M${i}`, answers: hostAnswers });
  assert.equal((await post(e, `/api/party/${id}/join`, { mid: 'overflowoverflow', name: 'Extra', answers: hostAnswers })).status, 409);
  assert.equal((await post(e, '/api/party', { mid: 'short', answers: hostAnswers })).status, 400);
  assert.equal((await call(e, '/api/party/zzzzzzzzzz?mid=x')).status, 404);
  assert.equal((await vote(e, id, 'strangerstranger', 1, [])).status, 403);
  const names = await post(e, '/api/party', { mid: HOST, name: '  <b>Very long name that goes on</b>  ', answers: { mood: 'nope', time: 9, services: ['x', 8, -1], genres: ['Comedy', 'nonsense', 'comedy', 'drama', 'horror', 'war'] } });
  const stored = JSON.parse(e.USAGE.map.get(`p:${names.data.party.id}`));
  assert.equal(stored.members[0].name, 'bVery long name that');
  assert.deepEqual(stored.members[0].answers, { mood: 'lighter', time: 'medium', services: [8], genres: ['comedy', 'drama', 'horror'] });
});

// ---------------------------------------------------------------- limits and guards

await test('per-visitor limit: round 11 is refused without calling Ember', async () => {
  const e = env();
  const id = await party(e);
  for (let i = 0; i < 10; i += 1) assert.equal((await round(e, id)).status, 200);
  calls.ember.length = 0;
  const { status, data } = await round(e, id);
  assert.equal(status, 429);
  assert.equal(data.error, 'limit');
  assert.equal(calls.ember.length, 0);
});

await test('request more: five extra rounds, once, with the note kept', async () => {
  const e = env();
  const id = await party(e);
  for (let i = 0; i < 10; i += 1) await round(e, id);
  let r = await post(e, '/api/usage/request', { note: 'rainy sunday' });
  assert.deepEqual({ granted: r.data.granted, left: r.data.usage.left, limit: r.data.usage.limit }, { granted: true, left: 5, limit: 15 });
  assert.equal((await round(e, id)).status, 200);
  r = await post(e, '/api/usage/request', {});
  assert.equal(r.data.granted, false);
  const stored = [...e.USAGE.map.entries()].find(([k]) => k.startsWith('v:'));
  assert.ok(!stored[0].includes('1.1.1.1'), 'raw IP is not stored');
  assert.equal(JSON.parse(stored[1]).note, 'rainy sunday');
});

await test('total daily cap stops everyone', async () => {
  const e = env({ DAILY_ROUND_CAP: '1' });
  assert.equal((await round(e, await party(e))).status, 200);
  const other = await post(e, '/api/party', { mid: DANA, answers: hostAnswers }, { ip: '3.3.3.3' });
  const r = await post(e, `/api/party/${other.data.party.id}/round`, { mid: DANA }, { ip: '3.3.3.3' });
  assert.equal(r.status, 429);
  assert.equal(r.data.error, 'busy');
});

await test('human check: required once, then remembered for the day', async () => {
  const e = env({ TURNSTILE_SECRET: 's' });
  const id = await party(e);
  assert.equal((await round(e, id)).status, 403);
  assert.equal((await round(e, id, { turnstileToken: 'bad' })).status, 403);
  assert.equal(calls.ember.length, 0, 'no Ember call before the check passes');
  assert.equal((await round(e, id, { turnstileToken: 'good-token' })).status, 200);
  assert.equal((await round(e, id)).status, 200);
  assert.equal(calls.turnstile.length, 2);
});

await test('hard dollar ceiling: once the budget is reached, Ember is never called again', async () => {
  // Each stand-in round costs $0.00042. Budget $0.0209 minus the $0.02 reserve leaves room for three.
  const e = env({ BUDGET_USD: '0.0209', ROUNDS_PER_DAY: '50' });
  const id = await party(e);
  for (let i = 0; i < 3; i += 1) assert.equal((await round(e, id)).status, 200, `round ${i + 1}`);
  calls.ember.length = 0;
  const { status, data } = await round(e, id);
  assert.equal(status, 429);
  assert.equal(data.error, 'budget');
  assert.equal(calls.ember.length, 0);
  assert.deepEqual(data.budget, { spentUsd: 0.00126, limitUsd: 0.0209 });
  const other = await post(e, '/api/party', { mid: DANA, answers: hostAnswers }, { ip: '7.7.7.7' });
  assert.equal((await post(e, `/api/party/${other.data.party.id}/round`, { mid: DANA }, { ip: '7.7.7.7' })).data.error, 'budget', 'the ceiling is for the whole site');
  assert.equal((await call(e, '/api/usage')).data.budget.spentUsd, 0.00126);
});

await test('money spent on a round that fails still counts against the budget', async () => {
  // The agent searches (and is billed), finds nothing, and the fallback finds nothing either.
  mock.discoverCount = 0;
  const e = env();
  const { status } = await round(e, await party(e));
  assert.equal(status, 404);
  assert.ok(calls.ember.length >= 1);
  const spent = (await call(e, '/api/usage')).data.budget.spentUsd;
  assert.equal(spent, Math.round(calls.ember.length * 0.00014 * 1e5) / 1e5);
  assert.equal([...e.USAGE.map.keys()].filter((k) => k.startsWith('fail:')).length, 1, 'its prompts are kept for the trace');
});

await test('the prompt/token trace exports every Ember call, behind the admin key', async () => {
  const e = env({ ADMIN_KEY: 'secret' });
  const id = await party(e);
  await post(e, `/api/party/${id}/join`, { mid: DANA, name: 'Dana', answers: hostAnswers });
  await round(e, id);
  await round(e, id);
  const get = (path, key) => worker.fetch(new Request(SITE + path, { headers: key ? { Authorization: `Bearer ${key}` } : {} }), e);
  assert.equal((await get('/api/admin/trace')).status, 404);
  assert.equal((await get('/api/admin/trace', 'wrong')).status, 404);
  assert.equal((await worker.fetch(new Request(SITE + '/api/admin/trace', { headers: { Authorization: 'Bearer x' } }), env())).status, 404, 'off when no key is set');

  const data = await (await get('/api/admin/trace', 'secret')).json();
  assert.equal(data.rounds.length, 2);
  assert.equal(data.nextCursor, null);
  const first = data.rounds[0];
  assert.deepEqual({ outcome: first.outcome, variant: first.variant, groupSize: first.groupSize, costUsd: first.costUsd, calls: first.calls.length }, { outcome: 'served', variant: 'agent', groupSize: 2, costUsd: 0.00042, calls: 3 });
  const c = first.calls[0];
  assert.equal(c.model, 'muse-ember-1.0');
  assert.equal(c.request.messages[0].role, 'system');
  assert.deepEqual(c.request.tools, ['search_films', 'get_film']);
  assert.equal(c.response.tool_calls[0].function.name, 'search_films');
  assert.deepEqual({ inputTokens: c.inputTokens, outputTokens: c.outputTokens, costUsd: c.costUsd }, { inputTokens: 900, outputTokens: 100, costUsd: 0.00014 });
  assert.equal(first.calls[2].request.structuredOutput, 'Picks');
  assert.ok(!JSON.stringify(data).includes('Gbenga') && !JSON.stringify(data).includes('Dana'), 'no names in the trace');
  assert.equal(data.budget.spentUsd, 0.00084);
  // Members never receive the prompts.
  assert.ok(!JSON.stringify(await state(e, id, DANA)).includes('"log"'));
});

await test('the wall: first names and places of people who agreed to be shown', async () => {
  const e = env();
  const wall = () => call(e, '/api/wall').then((r) => r.data);
  assert.deepEqual(await wall(), { people: 0, places: 0, recent: [] });

  const austin = { city: 'Austin', country: 'US' };
  const { data } = await post(e, '/api/party', { mid: HOST, name: 'Gbenga Awodokun', answers: hostAnswers, showOnWall: true }, { cf: austin });
  const id = data.party.id;
  await post(e, `/api/party/${id}/join`, { mid: DANA, name: 'dana99 <b>', answers: hostAnswers, showOnWall: true }, { cf: { city: 'Lagos', country: 'NG' } });
  await post(e, `/api/party/${id}/join`, { mid: SAM, name: 'Sam', answers: hostAnswers }, { cf: austin }); // box unticked
  await post(e, `/api/party/${id}/join`, { mid: 'x1x1x1x1x1x1x1x1', name: '12345', answers: hostAnswers, showOnWall: true }, { cf: austin }); // no usable name

  let w = await wall();
  assert.equal(w.people, 2);
  assert.equal(w.places, 2);
  assert.deepEqual(w.recent.map((r) => [r.name, r.place]), [['dana', 'Lagos, NG'], ['Gbenga', 'Austin, US']], 'newest first, first word only, letters only');
  assert.ok(!JSON.stringify(w).includes(DANA) && !JSON.stringify(w).includes('Sam'), 'no ids, and nobody who opted out');

  // The same person again moves to the front without being counted twice.
  await post(e, '/api/party', { mid: HOST, name: 'Gbenga', answers: hostAnswers, showOnWall: true }, { cf: { country: 'GB' } });
  w = await wall();
  assert.deepEqual({ people: w.people, places: w.places, first: w.recent[0].place, shown: w.recent.length }, { people: 2, places: 3, first: 'GB', shown: 2 });
});

await test('waiting-screen posters come from TMDB as links, never as stored files', async () => {
  const { status, data } = await call(env(), '/api/posters');
  assert.equal(status, 200);
  assert.equal(data.length, 14);
  assert.ok(data.every((p) => p.title && p.poster.startsWith('https://image.tmdb.org/t/p/w342/')));
  assert.ok(calls.tmdb[0].startsWith('/3/movie/popular?'));
  // The first three are the home page's tiles and carry their details.
  assert.ok(data.slice(0, 3).every((p) => p.details && p.details.meta.startsWith('2019') && p.details.about));
  assert.equal(data[0].details.watch, 'Included with Netflix, Max');
  assert.ok(data[0].details.trailerUrl.startsWith('https://www.youtube.com/'));
  assert.ok(data.slice(3).every((p) => !p.details && !('id' in p)));
});

await test('requests from other sites are refused', async () => {
  const e = env();
  const id = await party(e);
  assert.equal((await round(e, id, {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await round(e, id, {}, { origin: null })).status, 403);
});

await test('nothing matches: clear error and no round spent', async () => {
  mock.discoverCount = 0;
  const e = env();
  const { status, data } = await round(e, await party(e));
  assert.equal(status, 404);
  assert.equal(data.error, 'no-matches');
  assert.equal(data.usage.left, 10);
});

await test('providers come from TMDB in priority order; the site itself is served', async () => {
  const e = env();
  const list = (await call(e, '/api/providers')).data;
  assert.deepEqual(list.map((p) => p.provider_name), ['Netflix', 'Amazon Prime Video', 'Max']);
  const page = await worker.fetch(req('/'), e);
  assert.match(await page.text(), /Movie Buddy/);
  assert.equal((await call(e, '/api/nope')).status, 404);
});

// ---------------------------------------------------------------- Just me: rate films, then recommend

// A solo party and a taste round. Ratings carry the film's attributes (f),
// as the page sends them back from /api/rate-films.
async function soloParty(e, extra = {}) {
  const { data } = await post(e, '/api/party', { mid: HOST, name: 'Gbenga', answers: { genres: ['thriller'], services: [8] }, solo: true, ...extra });
  return data.party.id;
}
const rated = (filmId, rating, f, title = `Rated ${filmId}`) => ({ filmId, title, genre: 'thriller', rating, f: { g: [53], k: [], d: [], c: [], e: null, ...f } });
const tasteRound = (e, id, taste) => round(e, id, { taste: { ratings: [], unseen: [], dismissed: [], ...taste } });
const subrequests = () => calls.tmdb.length + calls.ember.length;

await test('rate-films: about ten well-known films per genre, none twice, with what taste needs', async () => {
  const e = env();
  const { status, data } = await call(e, '/api/rate-films?genres=thriller,comedy');
  assert.equal(status, 200);
  assert.deepEqual(Object.keys(data.films), ['thriller', 'comedy'], 'genres in the order picked');
  const all = [...data.films.thriller, ...data.films.comedy];
  assert.equal(data.films.thriller.length, 10);
  assert.equal(data.films.comedy.length, 10);
  assert.equal(new Set(all.map((f) => f.id)).size, 20, 'no film in two genres');
  const f = all[0];
  for (const field of ['id', 'title', 'year', 'runtime', 'certification', 'poster', 'overview', 'genre']) assert.ok(f[field], field);
  assert.ok(f.f.k.length && f.f.d.length && f.f.c.length && f.f.g.length && f.f.e);
  const q = new URL('https://x' + calls.tmdb.find((c) => c.startsWith('/3/discover'))).searchParams;
  assert.equal(q.get('sort_by'), 'vote_count.desc', 'well known: most voted');
  assert.ok(subrequests() < 50, `subrequests ${subrequests()}`);
  assert.equal((await call(e, '/api/rate-films?genres=nope')).status, 400);
});

await test('rate-films: with kids watching, only films rated G or PG and never horror; adults are not limited', async () => {
  const e = env();
  await call(e, '/api/rate-films?genres=comedy&kids=1');
  const kid = calls.tmdb.filter((c) => c.startsWith('/3/discover')).map((c) => new URL('https://x' + c).searchParams);
  assert.ok(kid.length);
  for (const q of kid) {
    assert.equal(q.get('certification'), 'G|PG');
    assert.equal(q.get('certification_country'), 'US');
    assert.ok(q.get('without_genres').split(',').includes('27'), 'no horror');
  }
  calls.tmdb.length = 0;
  await call(e, '/api/rate-films?genres=comedy');
  const adult = calls.tmdb.filter((c) => c.startsWith('/3/discover')).map((c) => new URL('https://x' + c).searchParams);
  assert.ok(adult.every((q) => !q.get('certification') && !q.get('without_genres')), 'adults rate any well-known film');
});

await test('rate-films: a thin genre (few well-known films) lowers the vote bar; rating more moves past films shown', async () => {
  const e = env();
  mock.thinVotes = 2000; // like documentaries: one film with 2000+ votes
  const { data } = await call(e, '/api/rate-films?genres=documentary');
  assert.equal(data.films.documentary.length, 10);
  const bars = calls.tmdb.filter((c) => c.startsWith('/3/discover')).map((c) => new URL('https://x' + c).searchParams.get('vote_count.gte'));
  assert.deepEqual([...new Set(bars)], ['2000', '300']);
  calls.tmdb.length = 0;
  mock.thinVotes = 0;
  const shown = data.films.documentary.map((f) => f.id);
  const more = await call(e, `/api/rate-films?genres=documentary&exclude=${shown.join(',')}`);
  assert.equal(more.data.films.documentary.length, 10);
  assert.ok(more.data.films.documentary.every((f) => !shown.includes(f.id)));
  assert.ok(calls.tmdb.filter((c) => c.startsWith('/3/discover')).length <= 5);
});

await test('taste round: liked attributes pull a film up, disliked ones push it down, with the reason', async () => {
  const e = env();
  // Film 115 shares the liked film's director and a keyword; 116 shares the disliked film's.
  mock.film = (id) => (id === 115 ? { credits: { crew: [{ id: 777, job: 'Director' }], cast: [] }, keywords: { keywords: [{ id: 55 }] } }
    : id === 116 ? { credits: { crew: [{ id: 888, job: 'Director' }], cast: [] }, keywords: { keywords: [{ id: 66 }] } } : {});
  const id = await soloParty(e);
  const { status, data } = await tasteRound(e, id, { ratings: [
    rated(900, 'like', { d: [777], k: [55] }, 'Liked A'),
    rated(901, 'like', { k: [12345] }, 'Liked B'),
    rated(902, 'dislike', { d: [888], k: [66] }, 'Disliked C'),
  ] });
  assert.equal(status, 200);
  const picks = data.party.picks;
  assert.equal(data.party.justMe, true);
  assert.equal(picks.length, 3);
  assert.equal(picks[0].id, '115');
  assert.equal(picks[0].becauseId, '900');
  assert.equal(picks[0].becauseTitle, 'Liked A');
  assert.ok(!picks.some((p) => p.id === '116'), 'look-alike of a disliked film is not shown');
  assert.ok(picks.every((p) => p.byEmber && p.why && p.backdrop && p.service.name === 'Netflix' && p.watchUrl && p.primaryGenre === 'thriller'));
  const brief = JSON.parse(calls.ember[0].messages[1].content);
  assert.ok(brief.shortlist.length <= 10);
  assert.deepEqual(brief.liked, ['Liked A', 'Liked B']);
  assert.deepEqual(brief.not_for_me, ['Disliked C']);
  assert.equal(calls.ember.length, 1);
  assert.ok(!calls.ember[0].tools);
  assert.equal(data.party.cost.taste, true);
  assert.ok(subrequests() < 50, `subrequests ${subrequests()}`);
  const stored = JSON.parse(e.USAGE.map.get(`p:${id}:r:1`));
  assert.equal(stored.rules.taste, true);
  assert.equal(stored.taste.liked, 2);
  assert.ok(stored.reserve.length > 0);
});

await test('taste round: films rated, swapped away or dismissed are never recommended', async () => {
  const e = env();
  const id = await soloParty(e);
  const { data } = await tasteRound(e, id, { ratings: [rated(101, 'like', { k: [5101] })], unseen: [102, 103], dismissed: [104] });
  const brief = JSON.parse(calls.ember[0].messages[1].content);
  const offered = brief.shortlist.map((c) => c.id);
  [101, 102, 103, 104].forEach((n) => assert.ok(!offered.includes(n), `${n} offered`));
  assert.ok(data.party.picks.every((p) => !['101', '102', '103', '104'].includes(p.id)));
});

await test('taste round: only films on your services; kids get G or PG only; adults no family films', async () => {
  const e = env();
  // Even films are on a service the person does not have; 111 is rated G.
  mock.film = (id) => ({
    ...(id % 2 === 0 ? { 'watch/providers': { results: { US: { flatrate: [{ provider_id: 337, provider_name: 'Disney Plus' }] } } } } : {}),
    ...(id === 111 || id === 113 ? { release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ certification: id === 111 ? 'G' : 'PG' }] }] } } : {}),
  });
  const adults = await tasteRound(e, await soloParty(e), { ratings: [rated(900, 'like', {})] });
  assert.ok(adults.data.party.picks.every((p) => Number(p.id) % 2 === 1), 'all on Netflix');
  const discover = calls.tmdb.filter((c) => c.startsWith('/3/discover')).map((c) => new URL('https://x' + c).searchParams);
  assert.ok(discover.every((q) => q.get('without_genres') === '10751' && q.get('with_watch_providers') === '8' && !q.get('with_runtime.lte')));
  calls.tmdb.length = 0;
  const kids = await tasteRound(e, await soloParty(e, { kids: true }), { ratings: [rated(900, 'like', {})] });
  assert.deepEqual(kids.data.party.picks.map((p) => p.id).sort(), ['111', '113'], 'only the G and PG films, fewer than three');
  assert.ok(calls.tmdb.filter((c) => c.startsWith('/3/discover')).every((c) => new URL('https://x' + c).searchParams.get('certification') === 'G|PG'));
});

await test('taste round: two genres picked, no more than two picks from one genre', async () => {
  const e = env();
  const id = await soloParty(e, { answers: { genres: ['thriller', 'comedy'], services: [8] } });
  const { data } = await tasteRound(e, id, { ratings: [rated(900, 'like', { k: [5101, 5102, 5103, 5104] })] });
  const genres = data.party.picks.map((p) => p.primaryGenre);
  assert.equal(genres.length, 3);
  assert.ok(genres.filter((g) => g === 'thriller').length <= 2 && genres.includes('comedy'), genres.join());
});

await test('taste round: Ember cannot invent films, and Ember down still gives the three best matches', async () => {
  const e = env();
  mock.ember = 'bad-ids';
  const { data } = await tasteRound(e, await soloParty(e), { ratings: [rated(900, 'like', {})] });
  assert.equal(data.party.picks.length, 3);
  assert.ok(!data.party.picks.some((p) => p.id === '999999'));
  assert.equal(data.round.checks.no_invented_films, false);
  mock.ember = 'down';
  const down = await tasteRound(e, await soloParty(e), { ratings: [rated(900, 'like', {})] });
  assert.equal(down.status, 200);
  assert.equal(down.data.party.picks.length, 3);
  assert.ok(down.data.party.picks.every((p) => !p.byEmber && p.becauseTitle));
});

await test('taste round: nothing liked gives popular picks, labelled as such', async () => {
  const e = env();
  const { data } = await tasteRound(e, await soloParty(e), { ratings: [rated(900, 'dislike', {}), rated(901, 'dislike', {})] });
  assert.equal(data.party.picks.length, 3);
  assert.ok(data.party.picks.every((p) => p.popularIn === 'thriller' && !p.becauseTitle));
});

await test('replace: "Not for me" swaps only that card, free, until the matches run out', async () => {
  const e = env();
  mock.discoverCount = 3; // few matches: three picks and a short reserve
  const id = await soloParty(e);
  const first = await tasteRound(e, id, { ratings: [rated(900, 'like', {})] });
  const before = first.data.party.picks.map((p) => p.id);
  const used = first.data.usage.used;
  calls.ember.length = 0;
  const swapped = await post(e, `/api/party/${id}/replace`, { mid: HOST, round: 1, filmId: before[1] });
  assert.equal(swapped.status, 200);
  const after = swapped.data.party.picks.map((p) => p.id);
  assert.equal(after[0], before[0]);
  assert.equal(after[2], before[2]);
  assert.notEqual(after[1], before[1]);
  assert.ok(swapped.data.party.picks[1].becauseTitle);
  assert.equal(calls.ember.length, 0, 'no Ember call');
  assert.equal((await call(e, '/api/usage')).data.usage.used, used, 'no round used');
  let status = 200;
  for (let i = 0; i < 10 && status === 200; i += 1) {
    ({ status } = await post(e, `/api/party/${id}/replace`, { mid: HOST, round: 1, filmId: (await state(e, id, HOST)).picks[0].id }));
  }
  assert.equal(status, 404, 'no-more once the reserve is used up');
  const last = (await state(e, id, HOST)).picks[0].id;
  assert.equal(JSON.parse(e.USAGE.map.get(`eval:${id}:1:fb`)).labels[last].grade, 0, '"Not for me" is kept even with nothing to swap in');
  assert.equal((await post(e, `/api/party/${await party(e)}/replace`, { mid: HOST, round: 1, filmId: '1' })).status, 403, 'groups cannot replace');
});

await test('Just me: no mood or time is needed, no runtime cap applies, and nobody can join', async () => {
  const e = env();
  mock.runtime = 200;
  const id = await soloParty(e);
  const { status, data } = await tasteRound(e, id, { ratings: [rated(900, 'like', {})] });
  assert.equal(status, 200);
  assert.equal(data.party.picks.length, 3, 'long films are fine: time is not asked');
  assert.equal((await post(e, `/api/party/${id}/join`, { mid: DANA, name: 'Dana', answers: hostAnswers })).status, 409);
});

// ---------------------------------------------------------------- Just me: sharing

await test('share: a read-only snapshot of the three, free, with no personal details beyond a first name', async () => {
  const e = env();
  const id = await soloParty(e, { name: 'Gbenga Ade' });
  const first = await tasteRound(e, id, { ratings: [rated(900, 'like', {}, 'Liked A')] });
  const used = first.data.usage.used;
  calls.ember.length = 0;
  const made = await post(e, `/api/party/${id}/share`, { mid: HOST, round: 1 });
  assert.equal(made.status, 200);
  assert.match(made.data.url, /^\/s\/[a-z0-9]{8}$/);
  const again = await post(e, `/api/party/${id}/share`, { mid: HOST, round: 1 });
  assert.equal(again.data.id, made.data.id, 'same round, same link');
  const { status, data } = await call(e, `/api/share/${made.data.id}`);
  assert.equal(status, 200);
  assert.equal(data.share.name, 'Gbenga');
  assert.deepEqual(data.share.genres, ['thriller']);
  assert.equal(data.share.picks.length, 3);
  assert.ok(data.share.picks.every((p) => p.title && p.becauseTitle === 'Liked A' && p.watchUrl && p.backdrop));
  const text = JSON.stringify(data.share);
  assert.ok(!text.includes(HOST) && !text.includes('place') && !text.includes('mid'), 'no ids or places');
  assert.equal(calls.ember.length, 0);
  assert.equal((await call(e, '/api/usage')).data.usage.used, used, 'no round used');
  assert.equal((await call(e, '/api/share/zzzzzzzz')).status, 404);
});

await test('share: only the owner of a Just me round, and a swap makes a new snapshot', async () => {
  const e = env();
  const id = await soloParty(e);
  await tasteRound(e, id, { ratings: [rated(900, 'like', {})] });
  assert.equal((await post(e, `/api/party/${id}/share`, { mid: DANA, round: 1 })).status, 403);
  assert.equal((await post(e, `/api/party/${id}/share`, { mid: HOST, round: 2 })).status, 400);
  const group = await party(e);
  await round(e, group);
  assert.equal((await post(e, `/api/party/${group}/share`, { mid: HOST, round: 1 })).status, 403);
  const before = (await post(e, `/api/party/${id}/share`, { mid: HOST, round: 1 })).data.id;
  const picks = (await state(e, id, HOST)).picks;
  await post(e, `/api/party/${id}/replace`, { mid: HOST, round: 1, filmId: picks[0].id });
  const after = (await post(e, `/api/party/${id}/share`, { mid: HOST, round: 1 })).data.id;
  assert.notEqual(after, before);
  const titles = (await call(e, `/api/share/${after}`)).data.share.picks.map((p) => p.title);
  assert.ok(!titles.includes(picks[0].title), 'the swapped-out film is not in the new snapshot');
});

await test('share page: /s/<id> is the site with link-preview tags; an unknown id is the plain page', async () => {
  const e = env();
  const id = await soloParty(e, { name: 'Dana "<b>"' });
  await tasteRound(e, id, { ratings: [rated(900, 'like', {})] });
  const shareId = (await post(e, `/api/party/${id}/share`, { mid: HOST, round: 1 })).data.id;
  const page = await worker.fetch(req(`/s/${shareId}`), e);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /<base href="\/">/);
  assert.match(html, /<meta property="og:title" content="Dana&#39;s three for tonight: Film \d+, Film \d+, Film \d+">/);
  assert.match(html, /<meta property="og:image" content="https:\/\/image\.tmdb\.org\/t\/p\/w780\/b\d+\.jpg">/);
  assert.match(html, /summary_large_image/);
  assert.match(html, /<script src="app\.js"><\/script>/);
  const plain = await (await worker.fetch(req('/s/abcdefgh'), e)).text();
  assert.ok(!plain.includes('og:title'));
  assert.match(plain, /Movie Buddy/);
});

await test('share: at most 30 new links a day from one visitor', async () => {
  const e = env();
  const id = await soloParty(e);
  await tasteRound(e, id, { ratings: [rated(900, 'like', {})] });
  const key = [...e.USAGE.map.keys()].find((k) => k.startsWith('v:'));
  const record = JSON.parse(e.USAGE.map.get(key));
  e.USAGE.map.set(key, JSON.stringify({ ...record, shares: 30 }));
  assert.equal((await post(e, `/api/party/${id}/share`, { mid: HOST, round: 1 })).status, 429);
});

// ---------------------------------------------------------------- evaluation

const kvJson = (e, key) => JSON.parse(e.USAGE.map.get(key) || 'null');
const stats = async (e) => (await call(e, '/api/stats')).data;

await test('metrics: MRR, MAP and NDCG by hand', async () => {
  assert.equal(reciprocalRank([0, 2, 1], 2), 0.5);
  assert.equal(reciprocalRank([0, 1, 0], 2), 0, 'Maybe is not relevant for MRR');
  assert.equal(averagePrecision([2, 0, 2], 2), (1 + 2 / 3) / 2);
  assert.equal(ndcg([2, 1, 0]), 1, 'best first is perfect');
  // DCG = 3/log2(3) + 1/2; ideal = 3 + 1/log2(3)
  const expected = (3 / Math.log2(3) + 0.5) / (3 + 1 / Math.log2(3));
  assert.ok(Math.abs(ndcg([0, 2, 1]) - expected) < 1e-12);
  assert.equal(ndcg([0, 0, 0]), 0);
});

await test('evaluation: a Just me round keeps the list shown with the ranker\'s places, and no personal details', async () => {
  const e = env();
  const id = await soloParty(e);
  const r = await tasteRound(e, id, { ratings: [rated(900, 'like', {})] });
  const list = kvJson(e, `eval:${id}:1`);
  assert.equal(list.flow, 'taste');
  assert.deepEqual(list.shown.map((f) => f.id), r.data.party.picks.map((p) => p.id), 'in the order shown');
  assert.ok(list.shown.every((f) => Number.isInteger(f.rank) && f.rank >= 1 && typeof f.score === 'number'));
  assert.ok(list.ranked.length >= 3);
  const text = JSON.stringify(list);
  assert.ok(!text.includes(HOST) && !text.includes('Gbenga'), 'no mid or name');
  assert.ok(!JSON.stringify(r.data).includes('"rank"'), 'ranks stay on the server');
});

await test('feedback: grades are kept, the footer averages update, and a changed grade is not counted twice', async () => {
  const e = env();
  const id = await soloParty(e);
  const r = await tasteRound(e, id, { ratings: [rated(900, 'like', {})] });
  const [a, b, c] = r.data.party.picks.map((p) => p.id);
  const used = r.data.usage.used;
  calls.ember.length = 0;
  const grade = (filmId, g) => post(e, `/api/party/${id}/feedback`, { mid: HOST, round: 1, filmId, grade: g });
  assert.equal((await grade(a, 1)).status, 200);
  assert.equal((await grade(b, 2)).status, 200);
  assert.equal((await stats(e)).recommendations.taste.rated, 0, 'not counted until all three are graded');
  assert.equal((await grade(c, 0)).status, 200);
  let s = (await stats(e)).recommendations.taste;
  assert.equal(s.rated, 1);
  const want = scoreList([1, 2, 0], 2);
  assert.equal(s.mrr, Math.round(want.rr * 1000) / 1000);
  assert.equal(s.ndcg, Math.round(want.ndcg * 1000) / 1000);
  await grade(a, 2); // changes their mind
  s = (await stats(e)).recommendations.taste;
  assert.equal(s.rated, 1, 'still one list');
  assert.equal(s.mrr, 1);
  assert.equal(kvJson(e, `eval:${id}:1:fb`).labels[a].grade, 2);
  assert.equal(calls.ember.length, 0, 'no Ember call');
  assert.equal((await call(e, '/api/usage')).data.usage.used, used, 'no round used');

  await post(e, `/api/party/${id}/feedback`, { mid: HOST, round: 1, filmId: a, grade: 'click' });
  await post(e, `/api/party/${id}/feedback`, { mid: HOST, round: 1, filmId: a, grade: 'click' });
  assert.deepEqual(kvJson(e, `eval:${id}:1:fb`).clicks, [a], 'a click is noted once');
  assert.equal((await stats(e)).usage.clicks, 1);

  assert.equal((await grade(a, 5)).status, 400, 'bad grade');
  assert.equal((await grade('123456', 2)).status, 404, 'not a film in this round');
  assert.equal((await post(e, `/api/party/${id}/feedback`, { mid: DANA, round: 1, filmId: a, grade: 2 })).status, 403, 'only the owner');
  assert.equal((await post(e, `/api/party/${await party(e)}/feedback`, { mid: HOST, round: 1, filmId: a, grade: 2 })).status, 403, 'not for groups');
});

await test('feedback: "Not for me" is a 0 for that film, and the swap is kept with its place in the ranking', async () => {
  const e = env();
  const id = await soloParty(e);
  const r = await tasteRound(e, id, { ratings: [rated(900, 'like', {})] });
  const before = r.data.party.picks.map((p) => p.id);
  const swapped = await post(e, `/api/party/${id}/replace`, { mid: HOST, round: 1, filmId: before[1] });
  const fb = kvJson(e, `eval:${id}:1:fb`);
  assert.equal(fb.labels[before[1]].grade, 0);
  assert.equal(fb.swaps.length, 1);
  assert.deepEqual({ pos: fb.swaps[0].pos, from: fb.swaps[0].from, to: fb.swaps[0].to }, { pos: 2, from: before[1], to: swapped.data.party.picks[1].id });
  assert.ok(Number.isInteger(fb.swaps[0].rank));
  // The film swapped in can be graded too.
  assert.equal((await post(e, `/api/party/${id}/feedback`, { mid: HOST, round: 1, filmId: fb.swaps[0].to, grade: 2 })).status, 200);
  assert.equal((await stats(e)).usage.swaps, 1);
});

await test('evaluation: group votes are labels per member (P1, P2), each a rated list', async () => {
  const e = env();
  const id = await party(e);
  await post(e, `/api/party/${id}/join`, { mid: DANA, name: 'Dana', answers: { mood: 'lighter', time: 'medium', services: [8] } });
  const r = await round(e, id);
  const ids = r.data.party.picks.map((p) => p.id);
  const list = kvJson(e, `eval:${id}:1`);
  assert.equal(list.groupSize, 2);
  assert.ok(list.shown.every((f) => f.rank === null), 'groups are not ranked by taste');
  await vote(e, id, HOST, 1, [{ id: ids[0], vote: 'no' }, { id: ids[1], vote: 'yes' }, { id: ids[2], vote: 'yes' }]);
  await vote(e, id, DANA, 1, [{ id: ids[0], vote: 'yes' }, { id: ids[1], vote: 'no' }, { id: ids[2], vote: 'no' }]);
  assert.deepEqual(kvJson(e, `eval:${id}:1:v:P1`).labels, { [ids[0]]: 0, [ids[1]]: 1, [ids[2]]: 1 });
  assert.deepEqual(kvJson(e, `eval:${id}:1:v:P2`).labels, { [ids[0]]: 1, [ids[1]]: 0, [ids[2]]: 0 });
  const s = (await stats(e)).recommendations.group;
  assert.equal(s.rated, 2);
  assert.equal(s.mrr, Math.round(((0.5 + 1) / 2) * 1000) / 1000);
  assert.ok(!JSON.stringify([...e.USAGE.map].filter(([k]) => k.startsWith('eval:'))).includes(DANA), 'no mids');
});

await test('stats: seeded once from the rounds already kept; public, with no personal details', async () => {
  const e = env();
  e.USAGE.map.set('p:old1:r:1', JSON.stringify({ createdAt: '2026-11-24T10:00:00.000Z', rules: { taste: true } }));
  e.USAGE.map.set('p:old2:r:1', JSON.stringify({ createdAt: '2026-11-25T10:00:00.000Z', rules: {} }));
  e.USAGE.map.set('p:old2:r:1:v:hosthosthosthost', JSON.stringify({ votes: [] }));
  const s = await stats(e);
  assert.deepEqual(s.usage.rounds, { taste: 1, group: 1 });
  assert.equal(s.since, '2026-11-24T10:00:00.000Z');
  assert.equal(s.recommendations.taste.mrr, null);
  const id = await soloParty(e);
  await tasteRound(e, id, { ratings: [rated(900, 'like', {})] });
  assert.deepEqual((await stats(e)).usage.rounds, { taste: 2, group: 1 }, 'a new round counted once');
});

await test('admin feedback export: needs the key, then returns the eval records', async () => {
  const e = env({ ADMIN_KEY: 'secret' });
  const id = await soloParty(e);
  await tasteRound(e, id, { ratings: [rated(900, 'like', {})] });
  const get = (key) => worker.fetch(new Request(SITE + '/api/admin/feedback', { headers: key ? { Authorization: `Bearer ${key}` } : {} }), e);
  assert.equal((await get()).status, 404);
  assert.equal((await get('wrong')).status, 404);
  const data = await (await get('secret')).json();
  assert.ok(data.records.some((r) => r.key === `eval:${id}:1` && r.value.shown.length === 3));
});

// ---------------------------------------------------------------- the catalog Ember tagged

const TENSE = { moods: { lighter: 0, gripped: 3, moved: 0, amazed: 0 }, tones: ['tense', 'twisty', 'dark'], pace: 'fast', intensity: 2 };
const COSY = { moods: { lighter: 3, gripped: 0, moved: 1, amazed: 0 }, tones: ['warm', 'funny'], pace: 'steady', intensity: 0 };

await test('catalog: Just me learns how the films you liked feel, ranks by it, and says so', async () => {
  // The liked film is tense. Of the thriller candidates (101-140), only 130
  // feels the same; the rest are cosy. Their TMDB attributes are alike.
  const entries = { 900: TENSE, 130: TENSE };
  for (let id = 101; id <= 140; id += 1) if (id !== 130) entries[id] = COSY;
  useCatalog(catalogFrom(entries));
  const e = env();
  const { data } = await tasteRound(e, await soloParty(e), { ratings: [rated(900, 'like', {}, 'Liked A')] });
  const [top] = data.party.picks;
  assert.equal(top.id, '130');
  assert.equal(top.becauseTitle, 'Liked A');
  assert.deepEqual(top.becauseTones, ['tense', 'twisty'], 'two shared tones for the card');
  assert.deepEqual(top.tones, ['tense', 'twisty', 'dark']);
  const brief = JSON.parse(calls.ember[0].messages[1].content);
  const offered = brief.shortlist.find((c) => c.id === 130);
  assert.deepEqual({ tones: offered.tones, moods: offered.moods }, { tones: ['tense', 'twisty', 'dark'], moods: ['gripped'] });
  // A dislike pushes the same feel down instead.
  const e2 = env();
  const disliked = await tasteRound(e2, await soloParty(e2), { ratings: [rated(900, 'dislike', {}), rated(901, 'like', {})] });
  assert.ok(!disliked.data.party.picks.some((p) => p.id === '130'));
});

await test('catalog: the random picker draws films that suit the group\'s moods more often', async () => {
  const entries = {};
  for (let id = 101; id <= 200; id += 1) entries[id] = id === 150 ? TENSE : COSY;
  useCatalog(catalogFrom(entries));
  const random = Math.random;
  Math.random = () => 0.5; // page 3 (films 141-160), the middle of the draw
  try {
    const e = env({ PICKER: 'random' });
    const id = await party(e, { answers: { ...hostAnswers, mood: 'gripped', genres: ['thriller'] } });
    const { data } = await round(e, id);
    // Drawn evenly, the middle of the page is film 151. The one film that
    // suits a gripped mood is drawn instead.
    assert.equal(data.party.picks[0].id, '150');
    assert.equal(data.party.picks[0].moodFit, undefined, 'the fit stays on the server');
    const shown = JSON.parse(e.USAGE.map.get(`eval:${id}:1`)).shown;
    assert.deepEqual(shown.map((f) => f.fit), [3, 0, 0]);
    const brief = JSON.parse(calls.ember[0].messages[1].content);
    assert.deepEqual(brief.films[0].tones, ['tense', 'twisty', 'dark']);
    assert.equal(brief.films[0].mood_fit, undefined, 'Ember is not told the fit');
  } finally {
    Math.random = random;
  }
  // Untagged films are all equally likely: the middle of the page.
  useCatalog(NO_TAGS);
  Math.random = () => 0.5;
  try {
    const e = env({ PICKER: 'random' });
    const { data } = await round(e, await party(e, { answers: { ...hostAnswers, mood: 'gripped', genres: ['thriller'] } }));
    assert.equal(data.party.picks[0].id, '151');
    assert.deepEqual(data.party.picks[0].tones, []);
  } finally {
    Math.random = random;
  }
});

await test('catalog: the agent sees tones in its searches, cards carry them, and stats show what tagging cost', async () => {
  useCatalog(catalogFrom({ 101: TENSE, 102: COSY }, { films: 2, calls: 3, costUsd: 0.00037, to: '2026-11-28T10:00:00.000Z' }));
  const e = env();
  const { data } = await round(e, await party(e));
  const toolMessage = calls.ember.flatMap((b) => b.messages).find((m) => m.role === 'tool');
  const films = JSON.parse(toolMessage.content).films;
  assert.deepEqual(films.find((f) => f.id === 101).tones, ['tense', 'twisty', 'dark']);
  assert.equal(films.find((f) => f.id === 103).tones, undefined, 'untagged films carry nothing');
  assert.deepEqual(data.party.picks.map((p) => p.tones), [['tense', 'twisty', 'dark'], ['warm', 'funny'], []]);
  assert.deepEqual((await stats(e)).catalog, { films: 2, calls: 3, costUsd: 0.00037, taggedAt: '2026-11-28T10:00:00.000Z' });
});

// ---------------------------------------------------------------- find a film

const find = (e, body, opts) => post(e, '/api/find', { services: [8], ...body }, opts);

await test('every card lists the apps that carry the film, with logos: streaming first, then free, then rent or buy', async () => {
  const app = (provider_id, provider_name, display_priority = 1) => ({ provider_id, provider_name, logo_path: `/l${provider_id}.jpg`, display_priority });
  mock.film = () => ({
    'watch/providers': { results: { US: {
      link: 'https://www.themoviedb.org/movie/101/watch',
      flatrate: [app(1796, 'Netflix Standard with Ads', 5), app(8, 'Netflix', 1), app(582, 'Paramount+ Amazon Channel', 9)],
      ads: [app(73, 'Tubi TV')],
      rent: [app(2, 'Apple TV', 2)],
      buy: [app(2, 'Apple TV', 2), app(3, 'Google Play Movies', 3)],
    } } },
  });
  try {
    const e = env();
    const { data } = await find(e, { text: 'film 101' });
    const apps = data.guesses[0].where.apps;
    assert.deepEqual(apps.map((a) => [a.id, a.name, a.kind]), [
      [8, 'Netflix', 'stream'], [73, 'Tubi TV', 'ads'], [2, 'Apple TV', 'rent-buy'], [3, 'Google Play Movies', 'buy'],
    ], 'ads variants and channels are left out; an app to rent and buy from is listed once');
    assert.equal(apps[0].logo, 'https://image.tmdb.org/t/p/w92/l8.jpg');
    assert.deepEqual(data.guesses[0].where.mine.map((m) => m.name), ['Netflix'], 'the sentence leaves the ads variant out too');
    assert.deepEqual(data.guesses[0].where.others, []);
    assert.deepEqual(data.guesses[0].where.rentOrBuy, ['Apple TV', 'Google Play Movies']);
    // A round's picks carry the same list.
    const round1 = await round(e, await party(e));
    assert.deepEqual(round1.data.party.picks[0].apps.map((a) => a.name), ['Netflix', 'Tubi TV', 'Apple TV', 'Google Play Movies']);
  } finally {
    mock.film = null;
  }
});

await test('find: a title is found for free, with where it streams and your services first', async () => {
  const e = env();
  const { status, data } = await find(e, { text: 'film 101' });
  assert.equal(status, 200);
  assert.equal(data.byTitle, true);
  assert.equal(calls.ember.length, 0, 'no Ember call for a title');
  assert.deepEqual(data.guesses.map((c) => c.id), ['101'], 'only the film with that exact title');
  const [c] = data.guesses;
  assert.deepEqual({ mine: c.where.mine.map((m) => m.name), others: c.where.others }, { mine: ['Netflix'], others: ['Max'] });
  assert.ok(c.where.url && c.meta.startsWith('2019') && c.certification === 'PG-13');
  assert.equal((await find(e, { text: 'Film 101 (2019)' })).data.byTitle, true, 'a year in brackets is fine');
  // Two films share a title: both, and no allowance is used.
  const twins = await find(e, { text: 'Twins', services: [] });
  assert.deepEqual(twins.data.guesses.map((c) => c.id), ['801', '802']);
  assert.deepEqual(twins.data.guesses[0].where.mine, [], 'no services chosen: nothing is "yours"');
  assert.equal(calls.ember.length, 0);
  assert.equal(e.USAGE.map.has(`g` + 'f:' + new Date().toISOString().slice(0, 10)), false);
});

await test('find: a description is one cheap Ember call, and only films TMDB knows are shown', async () => {
  const e = env({ ADMIN_KEY: 'secret' });
  const { status, data } = await find(e, { text: 'a tense heist that goes wrong' });
  assert.equal(status, 200);
  assert.equal(data.byTitle, false);
  assert.equal(calls.ember.length, 1);
  const [body] = calls.ember;
  assert.equal(body.reasoning_effort, 'minimal', 'reasoning is billed as output; a search needs little');
  assert.equal(body.response_format.json_schema.name, 'FindQuery');
  assert.ok(!body.tools);
  assert.deepEqual(JSON.parse(body.messages[1].content), { description: 'a tense heist that goes wrong', kids_watching: false });
  assert.ok(!JSON.stringify(body).includes('Netflix'), 'services never reach Ember');
  // Ember named Film 102 and a film that does not exist: only 102 is shown.
  assert.deepEqual(data.guesses.map((c) => ({ id: c.id, why: c.why })), [{ id: '102', why: 'heist that goes wrong' }]);
  // It is on your Netflix, so nothing else is added.
  assert.deepEqual(data.guesses[0].where.mine.map((m) => m.name), ['Netflix']);
  assert.deepEqual({ matches: data.matches.length, vague: data.vague }, { matches: 0, vague: false });
  assert.ok(!calls.tmdb.some((c) => c.startsWith('/3/discover')));
  assert.deepEqual({ calls: data.cost.calls, usd: data.cost.usd, left: data.findsLeft }, { calls: 1, usd: 0.00014, left: 29 });
  // Kept for the trace and the budget: the words, not the services or the visitor.
  const [key] = [...e.USAGE.map.keys()].filter((k) => k.startsWith('find:'));
  const kept = JSON.parse(e.USAGE.map.get(key));
  assert.deepEqual({ text: kept.text, invented: kept.invented, guesses: kept.guesses }, { text: 'a tense heist that goes wrong', invented: 1, guesses: ['102'] });
  assert.ok(!JSON.stringify(kept).includes('"services"') && !JSON.stringify(kept).includes('1.1.1.1'));
  assert.equal(Number(e.USAGE.map.get('spend:total')), 0.00014);
  const trace = await (await worker.fetch(new Request(SITE + '/api/admin/trace?kind=finds', { headers: { Authorization: 'Bearer secret' } }), e)).json();
  assert.equal(trace.rounds.length, 1);
  assert.equal(trace.rounds[0].calls.length, 1);
  assert.equal((await stats(e)).usage.finds, 1);
});

await test('find: limits, the daily cap and the budget refuse before Ember; titles still work', async () => {
  const e = env({ FINDS_PER_DAY: '1' });
  assert.equal((await find(e, { text: 'a tense heist' })).status, 200);
  const second = await find(e, { text: 'a sad robot film' });
  assert.deepEqual({ status: second.status, error: second.data.error }, { status: 429, error: 'limit' });
  assert.equal(calls.ember.length, 1);
  assert.equal((await find(e, { text: 'film 101' })).data.byTitle, true, 'titles cost nothing, so they still work');

  const capped = env({ DAILY_FIND_CAP: '1' });
  await find(capped, { text: 'a tense heist' }, { ip: '2.2.2.2' });
  assert.equal((await find(capped, { text: 'a tense heist' }, { ip: '3.3.3.3' })).data.error, 'busy');

  calls.ember.length = 0;
  const broke = env({ BUDGET_USD: '0.001' });
  assert.equal((await find(broke, { text: 'a tense heist' })).data.error, 'budget');
  assert.equal(calls.ember.length, 0);

  const long = await find(e, { text: 'x'.repeat(301) });
  assert.deepEqual({ status: long.status, error: long.data.error }, { status: 400, error: 'too-long' });
  assert.equal((await find(e, { text: '   ' })).status, 400);
  assert.equal((await post(e, '/api/find', { text: 'heist' }, { origin: 'https://evil.example' })).status, 403);
});

await test('find: "like" a film adds its recommendations; kids get G or PG; Ember down still finds something', async () => {
  const e = env();
  mock.find = () => ({ titles: [], wants: { genres: [], moods: [], tones: [], like_title: 'Film 150' } });
  const like = await find(e, { text: 'something like film 150 but newer' });
  assert.equal(like.data.like, 'Film 150');
  assert.ok(like.data.matches.slice(0, 3).every((c) => Number(c.id) >= 700), 'its recommendations come first');
  assert.ok(!like.data.matches.some((c) => c.id === '150'), 'not the film itself');

  mock.find = () => ({ titles: [], wants: { genres: ['family'], moods: [], tones: [] } });
  mock.film = (id) => (id % 2 ? { release_dates: { results: [{ iso_3166_1: 'US', release_dates: [{ certification: 'G' }] }] } } : {});
  const kids = await find(e, { text: 'a gentle film for the kids', kids: true });
  assert.ok(kids.data.matches.length && kids.data.matches.every((c) => c.certification === 'G'));
  assert.equal(JSON.parse(calls.ember.at(-1).messages[1].content).kids_watching, true);
  assert.ok(calls.tmdb.filter((c) => c.startsWith('/3/discover')).slice(-1).every((c) => new URL('https://x' + c).searchParams.get('certification') === 'G|PG'));

  mock.film = null;
  mock.ember = 'down';
  const down = await find(e, { text: 'that heist one, film 130 or so' });
  assert.equal(down.status, 200);
  assert.deepEqual(down.data.matches.map((c) => c.id), ['130', '131'], 'TMDB\'s own search on the words');
  assert.equal(down.data.cost.calls, 0);
});

await test('find: "a funny heist" needs every genre and the plot keyword, and loosens only when too few match', async () => {
  const e = env();
  mock.find = () => ({ titles: [], wants: { genres: ['comedy', 'crime'], moods: [], tones: ['funny'], keywords: ['heist', 'nonsense words'] } });
  const { data } = await find(e, { text: 'a funny heist movie under 2 hours' });
  const searches = () => calls.tmdb.filter((c) => c.startsWith('/3/discover')).map((c) => new URL('https://x' + c).searchParams)
    .map((q) => [q.get('with_genres'), q.get('with_keywords')]);
  assert.deepEqual(searches(), [['35,80', '10051']], 'comedy AND crime, about a heist; an unknown keyword is dropped');
  assert.equal(data.matches.length, 6);
  // Too few films: any of the genres with the keyword, then the genres alone. Never everything.
  calls.tmdb.length = 0;
  mock.discoverCount = 2;
  await find(e, { text: 'a funny heist movie, but older' });
  assert.deepEqual(searches(), [['35,80', '10051'], ['35|80', '10051'], ['35,80', null], ['35|80', null]]);
});

await test('find: services never leave a film out; they only mark which apps are yours', async () => {
  const e = env();
  // Film 102 streams on Netflix and Max; this person has only Prime Video.
  const { data } = await find(e, { text: 'a tense heist that goes wrong', services: [9] });
  assert.deepEqual(data.guesses.map((c) => c.id), ['102'], 'the film named is the answer');
  assert.deepEqual({ mine: data.guesses[0].where.mine, others: data.guesses[0].where.others }, { mine: [], others: ['Netflix', 'Max'] });
  assert.equal(data.matches.length, 0, 'no other films in its place');
  assert.equal(data.notYours, undefined);
  // Nothing named: films like the description, from every film. The search
  // is not limited to the person's services, and none is left out for that.
  calls.tmdb.length = 0;
  mock.find = () => ({ titles: [], wants: { genres: ['thriller'], moods: [], tones: ['tense'], keywords: [] } });
  const like = await find(e, { text: 'something tense', services: [9] });
  const discover = calls.tmdb.filter((c) => c.startsWith('/3/discover')).map((c) => new URL('https://x' + c).searchParams);
  assert.ok(discover.length && discover.every((q) => !q.get('with_watch_providers') && !q.get('watch_region')));
  assert.equal(like.data.matches.length, 6);
  assert.ok(like.data.matches.every((c) => !c.where.mine.length), 'shown though none is on Prime Video');
});

await test('find: "Films like that" keeps the best matches and shows them newest first; guesses stay best first', async () => {
  const e = env();
  mock.find = () => ({ titles: [], wants: { genres: ['thriller'], moods: [], tones: ['tense'], keywords: [] } });
  const before = await find(e, { text: 'something tense' });
  // Release dates out of order: the newest is not the best match.
  mock.film = (id) => ({ release_date: `${2000 + ((id * 7) % 25)}-0${1 + (id % 9)}-15` });
  const { data } = await find(e, { text: 'something tense again' });
  assert.deepEqual(data.matches.map((c) => c.id).sort(), before.data.matches.map((c) => c.id).sort(), 'the same best matches');
  const dates = data.matches.map((c) => `${2000 + ((Number(c.id) * 7) % 25)}-0${1 + (Number(c.id) % 9)}`);
  assert.deepEqual(dates, [...dates].sort().reverse(), 'newest first');
  assert.ok(data.matches[0].meta.startsWith(dates[0].slice(0, 4)));

  // Named films stay in the order of how likely each is the one meant.
  mock.find = () => ({ titles: [{ title: 'Film 130', year: 0, why: 'older' }, { title: 'Film 102', year: 0, why: 'newer' }], wants: {} });
  mock.film = (id) => ({ release_date: id === 102 ? '2024-01-01' : '2001-01-01' });
  const named = await find(e, { text: 'that heist one' });
  assert.deepEqual(named.data.guesses.map((c) => c.id), ['130', '102']);
});

await test('find: too few words to go on ("I\'m trying to find a movie where") asks for more, with no search', async () => {
  const e = env();
  mock.find = () => ({ titles: [], wants: { genres: [], moods: [], tones: [], keywords: [] } });
  const { data } = await find(e, { text: 'I\'m trying to find a movie where' });
  assert.deepEqual({ vague: data.vague, guesses: data.guesses.length, matches: data.matches.length }, { vague: true, guesses: 0, matches: 0 });
  assert.ok(!calls.tmdb.some((c) => c.startsWith('/3/discover')));
});

await test('find: "Is this the one?" is kept with its search, once per film, and counted in the stats', async () => {
  const e = env();
  const { data } = await find(e, { text: 'a tense heist that goes wrong' });
  assert.match(data.searchId, /^\d{4}-.+Z:[a-z0-9]{6}$/);
  const answer = (body) => post(e, '/api/find/feedback', { searchId: data.searchId, ...body });
  assert.equal((await answer({ filmId: '999', verdict: 'yes' })).status, 404, 'only films this search showed');
  assert.equal((await answer({ filmId: '102', verdict: 'maybe' })).status, 400);
  assert.equal((await post(e, '/api/find/feedback', { searchId: 'p:abc', filmId: '102', verdict: 'yes' })).status, 400);
  assert.deepEqual((await answer({ filmId: '102', verdict: 'no' })).data, { ok: true, kept: 'no' });
  assert.deepEqual((await answer({ filmId: '102', verdict: 'yes' })).data, { ok: true, kept: 'no' }, 'the first answer is kept');
  const log = JSON.parse(e.USAGE.map.get(`find:${data.searchId}`));
  assert.deepEqual(log.feedback, { 102: 'no' });
  assert.deepEqual((await stats(e)).find, { searches: 1, answered: 1, found: 0 });
  // A second search, found: answered and found both count it once.
  const again = await find(e, { text: 'that heist film again' });
  await post(e, '/api/find/feedback', { searchId: again.data.searchId, filmId: '102', verdict: 'yes' });
  assert.deepEqual((await stats(e)).find, { searches: 2, answered: 2, found: 1 });
});

await test('hello: each device is counted once, named or anonymous, and only a ticked name reaches the wall', async () => {
  const e = env();
  const hello = (body) => post(e, '/api/hello', body);
  assert.equal((await hello({ mid: 'not-an-id' })).status, 400);
  await hello({ mid: 'aaaaaaaaaaaaaaaa', name: '', showOnWall: true });
  await hello({ mid: 'aaaaaaaaaaaaaaaa', name: '', showOnWall: true });
  assert.deepEqual((await stats(e)).people, { named: 0, anonymous: 1 }, 'the same device twice is one person');
  assert.equal((await call(e, '/api/wall')).data.recent.length, 0, 'anonymous never reaches the wall');
  // The anonymous device adds a name later: moved, not counted twice.
  await hello({ mid: 'aaaaaaaaaaaaaaaa', name: 'Dana Smith', showOnWall: true });
  await hello({ mid: 'bbbbbbbbbbbbbbbb', name: 'Sam', showOnWall: false });
  assert.deepEqual((await stats(e)).people, { named: 2, anonymous: 0 });
  assert.deepEqual((await call(e, '/api/wall')).data.recent.map((w) => w.name), ['Dana'], 'first name only, and only when ticked');
  assert.ok(![...e.USAGE.map.values()].some((v) => v.includes('Smith')), 'no full name is kept');
  // One connection cannot flood the count.
  await hello({ mid: 'cccccccccccccccc', name: '' });
  assert.equal((await hello({ mid: 'dddddddddddddddd', name: '' })).status, 429);
});

await test('rounds ask Ember for low reasoning: Meta\'s default is max, billed as output', async () => {
  const e = env({ PICKER: 'random' });
  await round(e, await party(e));
  assert.equal(calls.ember[0].reasoning_effort, 'low');
});

await test('moviebuddy.pages.dev: every request reaches the same Worker unchanged; other sites are still refused', async () => {
  const e = env();
  const PAGES = 'https://moviebuddy.pages.dev';
  // The service binding the Pages project has: the movie-buddy Worker itself.
  const pages = { SITE: { fetch: (request) => worker.fetch(request, e) } };
  const via = (path, { origin = PAGES, body } = {}) => pagesDoor.fetch(new Request(PAGES + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'CF-Connecting-IP': '4.4.4.4', 'Content-Type': 'application/json', ...(origin ? { Origin: origin } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  }), pages);
  const home = await via('/');
  assert.equal(home.status, 200);
  assert.match(await home.text(), /Movie Buddy/);
  const found = await via('/api/find', { body: { text: 'film 101', services: [8] } });
  assert.equal(found.status, 200, 'a search from the pages.dev page is its own site');
  assert.equal((await found.json()).byTitle, true);
  assert.equal((await via('/api/find', { origin: 'https://evil.example', body: { text: 'film 101' } })).status, 403);
  assert.equal((await via('/api/find', { origin: SITE, body: { text: 'film 101' } })).status, 403, 'the other address cannot call this one');
});

await test('the old address sends visitors on to moviebuddy.pages.dev, same path; the new one is served', async () => {
  const e = env({ MOVED_TO: 'https://moviebuddy.pages.dev', MOVED_FROM: 'moviebuddy.workhelio.com' });
  const old = await worker.fetch(new Request('https://moviebuddy.workhelio.com/s/abcd1234?x=1'), e);
  assert.equal(old.status, 302);
  assert.equal(old.headers.get('Location'), 'https://moviebuddy.pages.dev/s/abcd1234?x=1');
  assert.equal((await worker.fetch(new Request('https://MovieBuddy.workhelio.com/'), e)).headers.get('Location'), 'https://moviebuddy.pages.dev/');
  const pages = { SITE: { fetch: (request) => worker.fetch(request, e) } };
  const home = await pagesDoor.fetch(new Request('https://moviebuddy.pages.dev/'), pages);
  assert.equal(home.status, 200, 'no loop: pages.dev is served, not redirected');
  assert.equal((await worker.fetch(new Request('https://movie-buddy.workhelio.workers.dev/'), e)).status, 200, 'other addresses are not moved');
  assert.equal((await worker.fetch(new Request('https://moviebuddy.workhelio.com/'), env())).status, 200, 'with no MOVED_TO, nothing moves');
});

console.log(`\n${passed} tests passed`);
