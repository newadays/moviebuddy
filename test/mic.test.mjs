// Which browsers show the mic (public/mic.js): Chrome and Safari only.
// Run with:  npm test
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';

// mic.js is a plain page script: run it in a sandbox and use what it defines.
const page = vm.createContext({});
vm.runInContext(await readFile(new URL('../public/mic.js', import.meta.url), 'utf8'), page);

const speech = { webkitSpeechRecognition: function Recognizer() {} };
const brands = (...names) => ({ brands: names.map((brand) => ({ brand, version: '131' })) });
const BROWSERS = [
  // [name, user agent, userAgentData, extra navigator fields, mic shown?]
  ['Chrome on macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', brands('Google Chrome', 'Chromium', 'Not_A Brand'), {}, true],
  ['Chrome on Windows, no client hints', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', null, {}, true],
  ['Chrome on Android', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36', brands('Google Chrome', 'Chromium'), {}, true],
  ['Safari on macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', null, {}, true],
  ['Safari on iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1', null, {}, true],
  ['Firefox on macOS', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0', null, {}, false],
  ['Firefox on Android', 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0', null, {}, false],
  ['Opera', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/116.0.0.0', brands('Opera', 'Chromium'), {}, false],
  ['Opera, no client hints', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 OPR/116.0.0.0', null, {}, false],
  ['Edge', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', brands('Microsoft Edge', 'Chromium'), {}, false],
  ['Brave', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', brands('Brave', 'Chromium'), { brave: {} }, false],
  ['Samsung Internet', 'Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36', brands('Samsung Internet', 'Chromium'), {}, false],
  ['Chrome on iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1', null, {}, false],
  ['Firefox on iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) FxiOS/133.0 Mobile/15E148 Safari/605.1.15', null, {}, false],
  ['an Android app\'s web view', 'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36', null, {}, false],
];

for (const [name, userAgent, userAgentData, extra, shown] of BROWSERS) {
  const nav = { userAgent, ...(userAgentData ? { userAgentData } : {}), ...extra };
  assert.equal(page.micSupported(speech, nav), shown, `${name}: mic ${shown ? 'shown' : 'hidden'}`);
}
// Chrome itself, but with the speech API missing (an old version, or turned off): no mic.
assert.equal(page.micSupported({}, { userAgent: BROWSERS[0][1], userAgentData: BROWSERS[0][2] }), false);

console.log('ok   mic: only Chrome and Safari show it; Firefox, Opera, Edge, Brave, Samsung Internet and other iOS browsers do not');

// The signal trace: read the raw signal on desktops only; phones and tablets
// would have to open the mic twice, which can cut off the speech-to-text.
const meter = (ua, extra = {}) => page.micMeterOk({ userAgent: ua, ...extra });
assert.equal(meter(BROWSERS[0][1]), true, 'Chrome on macOS reads the signal');
assert.equal(meter(BROWSERS[1][1]), true, 'Chrome on Windows reads the signal');
assert.equal(meter(BROWSERS[3][1]), true, 'Safari on macOS reads the signal');
assert.equal(meter(BROWSERS[2][1]), false, 'Chrome on Android follows speech events');
assert.equal(meter(BROWSERS[4][1]), false, 'Safari on iPhone follows speech events');
assert.equal(meter(BROWSERS[3][1], { maxTouchPoints: 5 }), false, 'an iPad asking for the desktop site follows speech events');

// micTrace keeps each slice's biggest swing and stays within -1..1.
const samples = new Float32Array(1024);
samples[100] = 0.8; samples[600] = -1.7;
const trace = page.micTrace(samples, 8);
assert.equal(trace.length, 8);
assert.ok(Math.abs(trace[0] - 0.8) < 1e-6);
assert.equal(trace[4], -1);
assert.ok(trace.every((v) => v >= -1 && v <= 1));
assert.equal(page.micLevel(new Float32Array(64)), 0);
assert.ok(Math.abs(page.micLevel(Float32Array.from({ length: 64 }, () => 0.5)) - 0.5) < 1e-9);

// speechTrace: quiet is nearly flat, speech is tall, and it never leaves -1..1.
const steady = () => 0.5;
const span = (t) => Math.max(...t) - Math.min(...t);
const quiet = page.speechTrace(0, 1.2, 120, steady);
const loud = page.speechTrace(1, 1.2, 120, steady);
assert.equal(loud.length, 120);
assert.ok(span(quiet) < 0.1, 'quiet trace is nearly flat');
assert.ok(span(loud) > 1, 'speech trace is tall');
assert.ok(loud.every((v) => v >= -1 && v <= 1));
console.log('ok   mic trace: raw signal on desktops, speech activity on phones; traces stay in range');


// Words that trail off keep the mic listening, and are not searched yet.
for (const words of ["I'm trying to find a movie where", 'the one with the', 'a film about um', 'something starring']) {
  assert.equal(page.soundsUnfinished(words), true, `${words}: unfinished`);
}
for (const words of ['Jaws', 'the one with the shark', 'a funny heist movie under 2 hours', "the one where they're stuck in a loop", '']) {
  assert.equal(page.soundsUnfinished(words), false, `${words || '(nothing)'}: finished`);
}
console.log('ok   mic: words that trail off ("…a movie where") wait for more');

console.log('\n3 tests passed');
