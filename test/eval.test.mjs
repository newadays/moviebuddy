// The search accuracy test's own rules (scripts/eval-find.mjs): which films
// are drawn, which descriptions give the title away, and how results score.
// Run with:  npm test
import assert from 'node:assert/strict';
import { drawFilms, titleLeak, score } from '../scripts/eval-find.mjs';

let passed = 0;
async function test(name, fn) { await fn(); passed += 1; console.log(`ok   ${name}`); }

await test('eval: the same films are drawn every run, from all three pools', async () => {
  const films = [
    ...Array.from({ length: 100 }, (_, i) => ({ id: i, pool: 'rate' })),
    ...Array.from({ length: 100 }, (_, i) => ({ id: 100 + i, pool: 'recent' })),
    ...Array.from({ length: 100 }, (_, i) => ({ id: 200 + i, pool: 'search' })),
  ];
  const a = drawFilms(films, 50);
  assert.deepEqual(a.map((f) => f.id), drawFilms(films, 50).map((f) => f.id));
  assert.deepEqual(['rate', 'recent', 'search'].map((p) => a.filter((f) => f.pool === p).length), [20, 15, 15]);
  assert.equal(new Set(a.map((f) => f.id)).size, 50);
  const small = drawFilms(films, 10).map((f) => f.id);
  const big = drawFilms(films, 100).map((f) => f.id);
  assert.ok(small.every((id) => big.includes(id)), 'a bigger run includes a smaller one, so a pilot is not wasted');
});

await test('eval: a description that uses a word from the title is caught; common words are not', async () => {
  assert.deepEqual(titleLeak('Superman III', 'the hero splits into good and evil versions'), []);
  assert.deepEqual(titleLeak('Superman III', 'that superman movie with the bowling alley'), ['superman']);
  assert.deepEqual(titleLeak('The Martian', 'stuck on mars growing potatoes'), []);
  assert.deepEqual(titleLeak('Jaws', 'a shark eats swimmers and they need a bigger boat'), []);
  assert.deepEqual(titleLeak('Knives Out', 'a detective, all the knives on a chair'), ['knives']);
  assert.deepEqual(titleLeak('Love Actually', 'a love story at christmas'), [], '"love" alone is too common to count');
});

await test('eval: found first, in the top three, or at all; set-aside descriptions are not scored', async () => {
  const s = score([
    { scored: true, pool: 'rate', style: 'typed', rank: 1 },
    { scored: true, pool: 'rate', style: 'spoken', rank: 3 },
    { scored: true, pool: 'recent', style: 'typed', rank: 0, inLikeThat: true },
    { scored: true, pool: 'search', style: 'spoken', rank: 0 },
    { scored: false, pool: 'rate', style: 'typed', rank: 0 },
  ]);
  assert.deepEqual(s.all, { films: 4, top1: 1, top3: 2, anywhere: 3 });
  assert.deepEqual(s.byPool.rate, { films: 2, top1: 1, top3: 2, anywhere: 2 });
  assert.equal(s.setAside, 1);
});

console.log(`\n${passed} tests passed`);
