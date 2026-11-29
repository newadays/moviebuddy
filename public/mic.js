/*
 * Movie Buddy: may this browser show the mic? Loaded before app.js.
 *
 * The search box can be spoken to, using the browser's own speech-to-text.
 * Only Chrome and Safari are supported. Other browsers can expose the same
 * API and then fail when it is used (Opera, Brave), so the mic shows only
 * when the API exists AND the browser is Chrome or Safari. Everyone can type.
 *
 * Kept apart from app.js so test/mic.test.mjs can check it against sample
 * user agents.
 */

// The speech recognition constructor, or null.
function speechApi(win) {
  return (win && (win.SpeechRecognition || win.webkitSpeechRecognition)) || null;
}

// Chrome (desktop or Android) or Safari (macOS or iOS), and no other browser.
function micBrowser(nav) {
  if (!nav || nav.brave) return false;
  const ua = String(nav.userAgent || '');
  // Chromium browsers say who they are here. Chrome lists "Google Chrome";
  // Edge, Opera, Brave and Samsung Internet list their own names instead.
  const brands = ((nav.userAgentData && nav.userAgentData.brands) || []).map((b) => b.brand);
  if (brands.length && /Chrome\//.test(ua)) return brands.includes('Google Chrome');
  const chrome = /Chrome\/\d/.test(ua)
    && !/OPR\/|Opera|Edg\/|EdgA\/|SamsungBrowser\/|YaBrowser\/|Vivaldi|Brave|; wv\)/.test(ua);
  const safari = /Safari\//.test(ua) && /Version\/\d/.test(ua)
    && !/Chrome|Chromium|CriOS|FxiOS|EdgiOS|OPiOS|Android/.test(ua);
  return chrome || safari;
}

function micSupported(win, nav) {
  return !!speechApi(win) && micBrowser(nav);
}

// While it listens, the page draws the mic's signal so people can see they
// are being heard. Can it read the raw signal? On phones and tablets the mic
// serves one listener at a time, so opening it a second time can cut off the
// speech-to-text; there the trace follows the speech-to-text's own events
// (sound started, words heard) instead.
function micMeterOk(nav) {
  const ua = String((nav && nav.userAgent) || '');
  if (/iPhone|iPad|iPod|Android|Mobi/.test(ua)) return false;
  if (/Macintosh/.test(ua) && nav.maxTouchPoints > 1) return false; // an iPad asking for the desktop site
  return true;
}

// Squeeze a buffer of mic samples down to `points` values, keeping each
// slice's biggest swing so the peaks of speech still show.
function micTrace(samples, points) {
  const out = new Array(points).fill(0);
  const size = samples.length / points;
  for (let i = 0; i < points; i += 1) {
    let peak = 0;
    for (let j = Math.floor(i * size); j < Math.floor((i + 1) * size); j += 1) {
      if (Math.abs(samples[j]) > Math.abs(peak)) peak = samples[j];
    }
    out[i] = Math.max(-1, Math.min(1, peak));
  }
  return out;
}

// How loud a buffer of samples is, 0 to 1 (root mean square).
function micLevel(samples) {
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += samples[i] * samples[i];
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

// A stand-in trace when the raw signal can't be read: a few waves whose
// height follows `level` (0 to 1), with a little noise so an open mic still
// looks alive.
function speechTrace(level, seconds, points, rand = Math.random) {
  const height = 0.04 + 0.85 * Math.max(0, Math.min(1, level));
  const out = [];
  for (let i = 0; i < points; i += 1) {
    const x = i / points;
    const wave = 0.55 * Math.sin(2 * Math.PI * (3 * x + seconds * 1.7))
      + 0.3 * Math.sin(2 * Math.PI * (7.3 * x - seconds * 2.9))
      + 0.15 * Math.sin(2 * Math.PI * (13.1 * x + seconds * 4.3));
    out.push(Math.max(-1, Math.min(1, height * wave + (rand() - 0.5) * 0.06)));
  }
  return out;
}

// Does what was heard stop mid-sentence? "I'm trying to find a movie where"
// does; "Jaws" and "the one with the shark" do not. Used to keep listening
// through a pause, and not to search words that trail off.
const TRAILING_WORDS = new Set(('where when who whose which that what the a an and or but with without about of in on at to for from '
  + 'like is was were are its it\'s his her their my your this these those he she they there um uh er so because then if '
  + 'called named by starring set').split(' '));
function soundsUnfinished(words) {
  const list = String(words || '').toLowerCase().replace(/[^a-z' ]/g, ' ').trim().split(/\s+/).filter(Boolean);
  return list.length > 0 && TRAILING_WORDS.has(list[list.length - 1]);
}
