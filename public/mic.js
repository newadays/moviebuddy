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
