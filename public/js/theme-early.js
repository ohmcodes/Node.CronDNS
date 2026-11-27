/* Loaded synchronously in <head> (classic script, not a module) so the saved
   theme is applied before first paint — avoids a dark/light flash.
   Keep in sync with public/js/theme.js. */
(function () {
  var root = document.documentElement;
  var saved = null;
  try { saved = JSON.parse(localStorage.getItem('crondns.theme') || 'null'); } catch (e) { saved = null; }
  var mode = saved && saved.mode === 'light' ? 'light' : 'dark';
  root.setAttribute('data-theme', mode);
  var hex = saved && /^#[0-9a-f]{6}$/i.test(saved.accent || '') ? saved.accent : null;
  if (!hex) return;
  var r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
  root.style.setProperty('--accent', hex);
  root.style.setProperty('--accent-rgb', r + ', ' + g + ', ' + b);
  // Secondary series colour: hue rotated by 140deg.
  var rn = r / 255, gn = g / 255, bn = b / 255;
  var max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), l = (max + min) / 2, h = 0, s = 0;
  if (max !== min) {
    var d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === rn ? (gn - bn) / d + (gn < bn ? 6 : 0) : max === gn ? (bn - rn) / d + 2 : (rn - gn) / d + 4;
    h /= 6;
  }
  h = (h + 140 / 360) % 1;
  function hue(p, q, t) { if (t < 0) t += 1; if (t > 1) t -= 1; if (t < 1 / 6) return p + (q - p) * 6 * t; if (t < 1 / 2) return q; if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6; return p; }
  var q2 = l < 0.5 ? l * (1 + s) : l + s - l * s, p2 = 2 * l - q2;
  var r2 = Math.round(hue(p2, q2, h + 1 / 3) * 255), g2 = Math.round(hue(p2, q2, h) * 255), b2 = Math.round(hue(p2, q2, h - 1 / 3) * 255);
  root.style.setProperty('--accent-2', 'rgb(' + r2 + ', ' + g2 + ', ' + b2 + ')');
  root.style.setProperty('--accent-2-rgb', r2 + ', ' + g2 + ', ' + b2);
})();
