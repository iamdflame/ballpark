// Generated from the chosen design's js/bp-core.js. Do not edit here: change the design and copy it again. 
/* eslint-disable */
const out = {};
/* Ballpark core for the design directions: real data helpers, the pricing rule, formatting,
   rolling figures and the range gesture. Every direction uses this file so its numbers are right
   and its drag feels the same; each direction draws everything else its own way.
   Pricing rule (matches the program spec): price = chance x (1 + 1% + 2%/width), clamped to 1c..99c.
   A $1 share pays $1 if the number lands in the range. */
(function () {
  'use strict';
  var D = { markets: [] };
  var reduce = false;
  try { reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  function market(slug) {
    for (var i = 0; i < D.markets.length; i++) if (D.markets[i].slug === slug) return D.markets[i];
    return null;
  }

  function chance(m, i, j) {
    var s = 0;
    for (var k = i; k <= j; k++) s += m.buckets[k].p;
    return Math.min(1, s);
  }

  /* A market may bring its own words and prices (the app's real ladders, in any unit): priceRange(i, j) here, rangeText(i, j)
     in the labels below, and startText, endText, edgeText and axisUnit in the field. Without them, everything is as it was. */
  function price(m, i, j) {
    if (typeof m.priceRange === 'function') {
      var own = m.priceRange(i, j);
      return { chance: own.chance, width: own.width, fee: own.fee, price: own.price, multiple: own.multiple }; // a copy: quote() adds to it
    }
    var w = j - i + 1, c = chance(m, i, j);
    var fee = D.fee ? D.fee.base + D.fee.narrow / w : 0.01 + 0.02 / w;
    var p = Math.min(0.99, Math.max(0.01, c * (1 + fee)));
    return { chance: c, width: w, fee: fee, price: p, multiple: 1 / p };
  }

  function quote(m, i, j, stake) {
    var q = price(m, i, j);
    q.stake = stake;
    q.shares = stake / q.price;
    q.payout = q.shares;           // $1 per share if it lands in range
    q.profit = q.payout - stake;
    return q;
  }

  /* The smallest run of buckets around the most likely one that holds at least `target` of the crowd. */
  function defaultRange(m, target) {
    target = target || 0.5;
    var b = m.buckets, mode = 0;
    for (var k = 1; k < b.length; k++) if (b[k].p > b[mode].p) mode = k;
    var i = mode, j = mode, c = b[mode].p;
    while (c < target && (i > 0 || j < b.length - 1)) {
      var left = i > 0 ? b[i - 1].p : -1, right = j < b.length - 1 ? b[j + 1].p : -1;
      if (right >= left) { j++; c += b[j].p; } else { i--; c += b[i].p; }
    }
    return [i, j];
  }

  function modeIndex(m) {
    var b = m.buckets, mode = 0;
    for (var k = 1; k < b.length; k++) if (b[k].p > b[mode].p) mode = k;
    return mode;
  }

  /* ---------- formatting ---------- */
  function usd(x, dp) {
    if (dp === undefined) dp = Math.abs(x) >= 1000 ? 0 : 2;
    return '$' + Number(x).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  }
  function cents(p) { return (p * 100 < 10 ? (p * 100).toFixed(1) : Math.round(p * 100)) + '¢'; }
  function pct(x, dp) { if (dp === undefined) dp = x < 0.1 ? 1 : 0; return (x * 100).toFixed(dp) + '%'; }
  function times(x) { return (x < 10 ? x.toFixed(2) : x.toFixed(1)) + '×'; }
  function compact(x) {
    var a = Math.abs(x);
    if (a >= 1e9) return (x / 1e9).toFixed(a >= 1e10 ? 0 : 1).replace(/\.0$/, '') + 'B';
    if (a >= 1e6) return (x / 1e6).toFixed(a >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
    if (a >= 1e3) return (x / 1e3).toFixed(a >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K';
    return String(Math.round(x));
  }
  /* A bucket's edges as a reader says them: "280–299", "$90M–110M", "under 20", "580+". */
  function edge(m, v) {
    if (m.unit === '$') return '$' + compact(v);
    if (m.unit === 'people') return compact(v);
    return compact(v);
  }
  function bucketLabel(m, k) {
    if (typeof m.rangeText === 'function') return m.rangeText(k, k);
    var b = m.buckets[k], ints = m.unit !== '$' && m.unit !== 'people';
    if (b.open === 'low') return 'under ' + edge(m, b.b);
    if (b.open === 'high') return edge(m, b.a) + '+';
    return edge(m, b.a) + '–' + edge(m, ints ? b.b - 1 : b.b);
  }
  function rangeLabel(m, i, j) {
    if (typeof m.rangeText === 'function') return m.rangeText(i, j);
    var A = m.buckets[i], B = m.buckets[j], ints = m.unit !== '$' && m.unit !== 'people';
    if (i === j) return bucketLabel(m, i);
    if (A.open === 'low' && B.open === 'high') return 'any number';
    if (A.open === 'low') return 'under ' + edge(m, ints ? B.b : B.b);
    if (B.open === 'high') return edge(m, A.a) + ' or more';
    return edge(m, A.a) + '–' + edge(m, ints ? B.b - 1 : B.b);
  }
  function timeLeft(iso, now) {
    var ms = new Date(iso).getTime() - (now || Date.now());
    if (ms <= 0) return 'closed';
    var h = Math.floor(ms / 3600000), d = Math.floor(h / 24);
    if (d >= 2) return d + ' days';
    if (h >= 1) return h + 'h ' + Math.floor((ms % 3600000) / 60000) + 'm';
    return Math.max(1, Math.floor(ms / 60000)) + ' min';
  }
  function asOf() {
    var t = new Date(D.generatedAt);
    return t.toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
  }

  /* ---------- smooth curve through points (Catmull-Rom to cubic Bezier) ---------- */
  function smoothPath(pts, tension) {
    tension = tension === undefined ? 0.5 : tension;
    if (pts.length < 2) return '';
    var d = 'M' + pts[0][0].toFixed(2) + ',' + pts[0][1].toFixed(2);
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      var c1x = p1[0] + (p2[0] - p0[0]) * tension / 3, c1y = p1[1] + (p2[1] - p0[1]) * tension / 3;
      var c2x = p2[0] - (p3[0] - p1[0]) * tension / 3, c2y = p2[1] - (p3[1] - p1[1]) * tension / 3;
      d += 'C' + c1x.toFixed(2) + ',' + c1y.toFixed(2) + ' ' + c2x.toFixed(2) + ',' + c2y.toFixed(2) + ' ' + p2[0].toFixed(2) + ',' + p2[1].toFixed(2);
    }
    return d;
  }

  /* ---------- rolling figures: digits slide like a counter, other characters stay put ---------- */
  function roll(el, text) {
    text = String(text);
    if (el.__bpText === text) return;
    var old = el.__bpText;
    el.__bpText = text;
    el.setAttribute('aria-label', text);
    // rebuild unless every position keeps its kind (digit or not): "8.22×" to "39.5×" has the same length but moves
    // the point, and sliding columns in place would leave text inside a digit column (and the next update throws)
    var shape = function (s) { return s.replace(/\d/g, '9'); };
    if (reduce || old === undefined || old.length !== text.length || shape(old) !== shape(text)) {
      el.textContent = '';
      for (var i = 0; i < text.length; i++) {
        var ch = text[i];
        if (/\d/.test(ch)) {
          var col = document.createElement('span'); col.className = 'bp-col'; col.setAttribute('aria-hidden', 'true');
          var strip = document.createElement('span'); strip.className = 'bp-strip';
          strip.textContent = '0123456789'.split('').join('\n');
          strip.style.transform = 'translateY(' + (-Number(ch)) + 'em)';
          col.appendChild(strip); el.appendChild(col);
        } else {
          var s = document.createElement('span'); s.setAttribute('aria-hidden', 'true'); s.textContent = ch; el.appendChild(s);
        }
      }
      return;
    }
    var kids = el.children;
    for (var k = 0; k < text.length; k++) {
      var c = text[k], node = kids[k];
      if (/\d/.test(c) && node && node.className === 'bp-col') node.firstChild.style.transform = 'translateY(' + (-Number(c)) + 'em)';
      else if (node) node.textContent = c;
    }
  }
  var css = '.bp-col{display:inline-block;height:1em;line-height:1em;overflow:hidden;vertical-align:-0.12em}' +
    '.bp-strip{display:block;white-space:pre;line-height:1em;transition:transform 260ms cubic-bezier(.22,1,.36,1)}' +
    '@media (prefers-reduced-motion: reduce){.bp-strip{transition:none}}';
  if (typeof document !== 'undefined') { var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st); }

  /* ---------- the range gesture ----------
     new BP.Range({ el, n, value:[i,j], axis:'x'|'y', index:(x,y)=>k (optional), onChange, onCommit })
     - drag a handle (any element with data-handle="start" or "end" inside el), or near an edge of the range: move that edge
     - drag inside the range: slide the whole range
     - press outside the range and drag: paint a new range; tap outside: stretch the nearest edge to it
     - keys (el is focusable): arrows slide the range, Shift+arrows move the end edge, Alt+arrows move the start edge
     onChange runs synchronously on every change, so a readout can update on the same frame as the finger. */
  function Range(o) {
    var self = this, el = o.el, n = o.n, axis = o.axis || 'x';
    var v = (o.value || [0, 0]).slice(), mode = null, anchor = 0, grab = 0, moved = false, start = null, pid = null;
    function idx(e) {
      if (o.index) return Math.max(0, Math.min(n - 1, o.index(e.clientX, e.clientY)));
      var r = el.getBoundingClientRect();
      var t = axis === 'x' ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height;
      return Math.max(0, Math.min(n - 1, Math.floor(t * n)));
    }
    function set(a, b, why) {
      a = Math.max(0, Math.min(n - 1, a)); b = Math.max(0, Math.min(n - 1, b));
      if (a > b) { var t = a; a = b; b = t; }
      if (a === v[0] && b === v[1]) return;
      v = [a, b];
      if (o.haptics !== false && navigator.vibrate && why === 'drag') { try { navigator.vibrate(4); } catch (e) {} }
      if (o.onChange) o.onChange(v.slice(), why);
    }
    el.style.touchAction = axis === 'x' ? 'pan-y' : 'pan-x';
    if (!el.hasAttribute('tabindex')) el.tabIndex = 0;
    el.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      var k = idx(e), h = e.target.closest ? e.target.closest('[data-handle]') : null;
      moved = false; start = [e.clientX, e.clientY]; pid = e.pointerId;
      if (h && el.contains(h)) mode = h.getAttribute('data-handle');
      else if (k === v[0] && v[0] !== v[1]) mode = 'start';
      else if (k === v[1] && v[0] !== v[1]) mode = 'end';
      else if (k > v[0] && k < v[1]) { mode = 'move'; grab = k - v[0]; }
      else if (k === v[0] && k === v[1]) { mode = 'end'; }
      else { mode = 'paint'; anchor = k; }
      try { el.setPointerCapture(e.pointerId); } catch (x) {}
      if (e.pointerType !== 'touch') e.preventDefault();
    });
    el.addEventListener('pointermove', function (e) {
      if (!mode || e.pointerId !== pid) return;
      if (!moved && Math.hypot(e.clientX - start[0], e.clientY - start[1]) < 4) return;
      moved = true;
      var k = idx(e);
      if (mode === 'start') set(Math.min(k, v[1]), v[1], 'drag');
      else if (mode === 'end') set(v[0], Math.max(k, v[0]), 'drag');
      else if (mode === 'move') { var w = v[1] - v[0], a = Math.max(0, Math.min(n - 1 - w, k - grab)); set(a, a + w, 'drag'); }
      else if (mode === 'paint') set(Math.min(anchor, k), Math.max(anchor, k), 'drag');
    });
    function end(e) {
      if (!mode || (e && e.pointerId !== pid)) return;
      if (!moved && mode === 'paint') { var k = anchor; if (k < v[0]) set(k, v[1], 'tap'); else set(v[0], k, 'tap'); }
      mode = null; pid = null;
      if (o.onCommit) o.onCommit(v.slice());
    }
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('keydown', function (e) {
      var d = (e.key === 'ArrowRight' || e.key === 'ArrowDown') ? 1 : (e.key === 'ArrowLeft' || e.key === 'ArrowUp') ? -1 : 0;
      if (!d) return;
      e.preventDefault();
      if (e.shiftKey) set(v[0], Math.max(v[0], v[1] + d), 'key');
      else if (e.altKey) set(Math.min(v[1], v[0] + d), v[1], 'key');
      else { var w = v[1] - v[0], a = Math.max(0, Math.min(n - 1 - w, v[0] + d)); set(a, a + w, 'key'); }
      if (o.onCommit) o.onCommit(v.slice());
    });
    self.get = function () { return v.slice(); };
    self.set = function (r) { set(r[0], r[1], 'api'); };
  }

  out.BP = {
    data: D, market: market, chance: chance, price: price, quote: quote, defaultRange: defaultRange, modeIndex: modeIndex,
    fmt: { usd: usd, cents: cents, pct: pct, times: times, compact: compact, bucket: bucketLabel, range: rangeLabel, timeLeft: timeLeft, asOf: asOf },
    smoothPath: smoothPath, roll: roll, Range: Range, reducedMotion: reduce
  };
})();

export const BP = out.BP;
