/**
 * Launch screen control. The splash is plain markup so it paints before any
 * module runs; this script only decides when it leaves.
 *
 * It plays once per session. Later page loads remove it before the first paint
 * (boot.js sets data-splash="skip"), so a reload feels instant.
 */

(function () {
  var splash = document.getElementById('splash');
  if (!splash) return;
  if (document.documentElement.dataset.splash === 'skip') { splash.remove(); return; }

  var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // Long enough for the name to finish building before the splash leaves.
  var MIN_MS = reduced ? 120 : 1400;
  var MAX_MS = 4000;
  var started = Date.now();
  var leaving = false;

  try { sessionStorage.setItem('wp_splash', '1'); } catch (e) { /* private mode */ }

  function leave() {
    if (leaving) return;
    leaving = true;
    var wait = Math.max(0, MIN_MS - (Date.now() - started));
    window.setTimeout(function () {
      splash.classList.add('is-out');
      window.setTimeout(function () { splash.remove(); }, reduced ? 200 : 560);
    }, wait);
  }

  // The app says when the first view is on screen.
  window.addEventListener('wp:ready', leave, { once: true });
  // Safety net: a slow or broken start must not hide the app for ever.
  window.setTimeout(leave, MAX_MS);
})();
