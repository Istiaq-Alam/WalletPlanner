// Apply the saved theme before first paint so there is no flash.
// This must stay a classic blocking script in the <head>. The script policy forbids inline code.
(function () {
  try {
    var raw = JSON.parse(localStorage.getItem('wp_settings') || '{}');
    var theme = raw.theme || 'auto';
    var dark = theme === 'dark' || (theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.dataset.accent = raw.accent || 'teal';
    var skin = raw.skin;
    if (skin !== 'classic' && skin !== 'liquidglass' && skin !== 'vertexone') skin = 'classic';
    document.documentElement.dataset.skin = skin;
    // Apply a local Glass background before first paint so it never flashes.
    try {
      var glassBg = localStorage.getItem('wp_liquidglass_bg');
      if (skin === 'liquidglass' && glassBg) {
        document.documentElement.style.setProperty('--skin-photo', 'url("' + glassBg.replace(/["\\\n\r]/g, '') + '")');
      }
    } catch (e) { /* storage blocked */ }
    // Set the language before first paint so Bangla text never flashes in English.
    document.documentElement.lang = raw.lang === 'bn' ? 'bn' : 'en';
  } catch (e) { /* defaults are already in the markup */ }
  // The launch screen plays once per session; reloads skip it before paint.
  try {
    if (sessionStorage.getItem('wp_splash') === '1') document.documentElement.dataset.splash = 'skip';
  } catch (e) { /* private mode: show the splash */ }
})();
