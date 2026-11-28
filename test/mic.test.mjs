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
console.log('\n1 test passed');
