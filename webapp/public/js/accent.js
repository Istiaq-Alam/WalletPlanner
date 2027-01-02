/* Accent colour palette and colour tokens.
 *
 * This is a device-only setting: the chosen colour lives in localStorage
 * (wp_settings.accent) and never syncs to the server, the API or D1.
 * The stored value is a hex colour like "#078a6e". Older named accents
 * (blue, clay, ...) still map to their hex colour. The old "teal" value
 * meant "no override": the theme style keeps its own default accent.
 *
 * The script is classic (not a module) so boot.js and the admin page can
 * apply the saved colour before first paint.
 */
(function (global) {
  'use strict';

  var DEFAULT_ACCENT = '#078a6e';

  var LEGACY_ACCENTS = {
    blue: '#1c5fa8',
    clay: '#a1502f',
    plum: '#6d4a7c',
    rose: '#b03a5b',
    amber: '#9a6b0f',
    forest: '#22734a',
    midnight: '#35397f',
  };

  /* Preset palette shown in the accent sheet. The first colour is the
     brand teal, the same as the Classic default. */
  var ACCENT_PALETTE = [
    '#078a6e', '#0e7a8a', '#0b6e99', '#14708f',
    '#1c5fa8', '#2f4bb5', '#35397f', '#5b3fa8',
    '#6d4a7c', '#8e3f8f', '#b03a5b', '#8a2f4b',
    '#c0392b', '#a1502f', '#b35c1e', '#9a6b0f',
    '#b8860b', '#6b7a1f', '#4d7c0f', '#22734a',
    '#1f7a5a', '#0f766e', '#7c5c2e', '#475569',
  ];

  var TOKEN_KEYS = [
    '--accent-primary', '--accent-strong', '--accent-bright',
    '--accent-weak', '--accent-gradient', '--accent-contrast',
  ];

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }

  /* Returns a hex colour, or null for "no override": empty, "teal", "default"
     or an unknown value. */
  function parseAccent(value) {
    if (typeof value !== 'string') return null;
    var v = value.trim().toLowerCase();
    if (!v || v === 'teal' || v === 'default') return null;
    if (LEGACY_ACCENTS[v]) return LEGACY_ACCENTS[v];
    if (/^#[0-9a-f]{3}$/.test(v)) return '#' + v[1] + v[1] + v[2] + v[2] + v[3] + v[3];
    return /^#[0-9a-f]{6}$/.test(v) ? v : null;
  }

  function normalizeAccent(value) {
    return parseAccent(value) || DEFAULT_ACCENT;
  }

  function isDefaultAccent(value) {
    return parseAccent(value) === null;
  }

  function hexToRgb(hex) {
    return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
  }

  function rgbToHex(r, g, b) {
    return '#' + [r, g, b].map(function (c) {
      var v = clamp(Math.round(c), 0, 255).toString(16);
      return v.length === 1 ? '0' + v : v;
    }).join('');
  }

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    var max = Math.max(r, g, b);
    var min = Math.min(r, g, b);
    var h = 0;
    var s = 0;
    var l = (max + min) / 2;
    if (max !== min) {
      var d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      if (max === r) h = (g - b) / d + (g < b ? 6 : 0);
      else if (max === g) h = (b - r) / d + 2;
      else h = (r - g) / d + 4;
      h *= 60;
    }
    return { h: h, s: s, l: l };
  }

  function hslToHex(h, s, l) {
    h = ((h % 360) + 360) % 360;
    s = clamp(s, 0, 1);
    l = clamp(l, 0, 1);
    var c = (1 - Math.abs(2 * l - 1)) * s;
    var x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    var m = l - c / 2;
    var r = 0;
    var g = 0;
    var b = 0;
    if (h < 60) { r = c; g = x; }
    else if (h < 120) { r = x; g = c; }
    else if (h < 180) { g = c; b = x; }
    else if (h < 240) { g = x; b = c; }
    else if (h < 300) { r = x; b = c; }
    else { r = c; b = x; }
    return rgbToHex((r + m) * 255, (g + m) * 255, (b + m) * 255);
  }

  function mixHex(a, b, weightA) {
    var ca = hexToRgb(a);
    var cb = hexToRgb(b);
    return rgbToHex(
      ca[0] * weightA + cb[0] * (1 - weightA),
      ca[1] * weightA + cb[1] * (1 - weightA),
      ca[2] * weightA + cb[2] * (1 - weightA),
    );
  }

  function luminance(hex) {
    var rgb = hexToRgb(hex).map(function (c) {
      c /= 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
  }

  /* Build the six accent tokens from one chosen colour. Light mode keeps the
     colour dark enough for text on white; dark mode lifts it for text on the
     dark surfaces. */
  function accentTokens(hex, dark) {
    var base = normalizeAccent(hex);
    var hsl = rgbToHsl.apply(null, hexToRgb(base));
    if (dark) {
      var dl = clamp(hsl.l, 0.58, 0.70);
      var darkPrimary = hslToHex(hsl.h, hsl.s, dl);
      var darkStrong = hslToHex(hsl.h, hsl.s, Math.min(0.84, dl + 0.10));
      return {
        primary: darkPrimary,
        strong: darkStrong,
        bright: darkStrong,
        weak: mixHex(base, '#0f1412', 0.17),
        gradient: 'linear-gradient(135deg, '
          + hslToHex(hsl.h, hsl.s, dl - 0.06) + ' 0%, '
          + hslToHex(hsl.h, hsl.s, Math.max(0.34, dl - 0.14)) + ' 60%, '
          + hslToHex(hsl.h, hsl.s, Math.max(0.26, dl - 0.22)) + ' 100%)',
        contrast: '#ffffff',
      };
    }
    var ll = clamp(hsl.l, 0.24, 0.44);
    var primary = hslToHex(hsl.h, hsl.s, ll);
    var strong = hslToHex(hsl.h, Math.min(1, hsl.s + 0.04), Math.max(0.14, ll - 0.10));
    var bright = hslToHex(hsl.h, Math.min(1, hsl.s + 0.06), Math.min(0.62, ll + 0.13));
    return {
      primary: primary,
      strong: strong,
      bright: bright,
      weak: mixHex(primary, '#ffffff', 0.13),
      gradient: 'linear-gradient(135deg, ' + bright + ' 0%, ' + primary + ' 60%, ' + strong + ' 100%)',
      contrast: luminance(primary) > 0.5 ? '#10201a' : '#ffffff',
    };
  }

  /* Set the accent tokens on the root element. A default or unknown value
     removes the inline tokens so the active theme style shows its own accent. */
  function applyAccent(root, value) {
    root = root || document.documentElement;
    var hex = parseAccent(value);
    if (!hex) {
      root.dataset.accent = 'default';
      TOKEN_KEYS.forEach(function (key) { root.style.removeProperty(key); });
      return DEFAULT_ACCENT;
    }
    var tokens = accentTokens(hex, root.dataset.theme === 'dark');
    root.dataset.accent = hex.slice(1);
    root.style.setProperty('--accent-primary', tokens.primary);
    root.style.setProperty('--accent-strong', tokens.strong);
    root.style.setProperty('--accent-bright', tokens.bright);
    root.style.setProperty('--accent-weak', tokens.weak);
    root.style.setProperty('--accent-gradient', tokens.gradient);
    root.style.setProperty('--accent-contrast', tokens.contrast);
    return hex;
  }

  global.WPAccent = {
    DEFAULT_ACCENT: DEFAULT_ACCENT,
    LEGACY_ACCENTS: LEGACY_ACCENTS,
    PALETTE: ACCENT_PALETTE,
    parseAccent: parseAccent,
    normalizeAccent: normalizeAccent,
    isDefaultAccent: isDefaultAccent,
    accentTokens: accentTokens,
    applyAccent: applyAccent,
  };
})(window);
