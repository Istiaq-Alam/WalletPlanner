// Apply the saved theme before first paint so there is no flash.
// This must stay a classic blocking script in the <head>. The script policy forbids inline code.
(function () {
  try {
    var raw = JSON.parse(localStorage.getItem('wp_settings') || '{}');
    var theme = raw.theme || 'auto';
    var dark = theme === 'dark' || (theme === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    if (window.WPAccent) window.WPAccent.applyAccent(document.documentElement, raw.accent);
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
    // Bangla needs the web font. English uses the small local font only.
    if (raw.lang === 'bn') {
      var font = document.createElement('link');
      font.rel = 'stylesheet';
      font.dataset.hindFont = '1';
      font.href = 'https://fonts.googleapis.com/css2?family=Hind+Siliguri:wght@400;500;600;700&display=swap';
      document.head.appendChild(font);
    }
  } catch (e) { /* defaults are already in the markup */ }
  // Pick the performance tier before first paint: weak devices start without blur.
  try {
    var tier = 'high';
    var savedMode = localStorage.getItem('wp_perf_mode');
    if (savedMode === 'low' || savedMode === 'high') {
      tier = savedMode;
    } else {
      var conn = navigator.connection || navigator.mozConnection || navigator.webkitConnection;
      var memory = Number(navigator.deviceMemory || 0);
      var cores = Number(navigator.hardwareConcurrency || 0);
      var coarse = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
      if ((conn && conn.saveData) || /^(slow-2g|2g)$/.test(String(conn && conn.effectiveType || ''))
        || (memory && memory <= 2) || (cores && cores <= 2)
        || (coarse && memory && cores && memory <= 4 && cores <= 4)) {
        tier = 'low';
      }
    }
    document.documentElement.dataset.perf = tier;
    if (tier === 'low') document.documentElement.classList.add('perf-lite');
  } catch (e) { /* unknown device: keep the full experience */ }
  // The launch screen plays once per session; reloads and lite mode skip it.
  try {
    if (document.documentElement.dataset.perf === 'low' || sessionStorage.getItem('wp_splash') === '1') {
      document.documentElement.dataset.splash = 'skip';
    }
  } catch (e) { /* private mode: show the splash */ }
})();
