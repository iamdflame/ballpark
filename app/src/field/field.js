/* eslint-disable */
import { BP } from './bp-core.js';
const out = {};
/* Floodlight field: the crowd's curve drawn in light, and the range you drag across it.
   A portable module with no framework. It uses window.BP (bp-core.js) for pricing and labels only.

     var field = new FloodlightField(el, { market, range: [i, j], beam: { canvas, source }, avoid, onChange, onCommit });
     field.setMarket(market, [i, j])   swap the market; the range is optional (defaults to the crowd's likeliest half)
     field.updateMarket(market)        the same ladder with new chances: the range, the focus and any drag stay, the curve eases
     field.setRange([i, j])            move the band (bracket indices, inclusive)
     field.getRange()                  [i, j]
     field.onChange(fn)                fn([i, j], why) runs synchronously on every change: 'drag' | 'key' | 'tap' | 'api' | 'price'
     field.onCommit(fn)                fn([i, j]) when a gesture or key press ends
     field.playIntro()                 the floodlights warm up across the field, then focus on the band
     field.setDim(d)                   0 is full light, 1 is lamps down: for prices that are waiting or stale
     field.setLanded(k | null)         the result: the beam sweeps across once and settles on bracket k; null goes back
     field.resize()                    re-measure (the module also watches its own size)
     field.destroy()                   undo everything: observers, listeners, frames, canvases, the root's children

   Picture: the area under the curve is mown turf, one stripe per bracket, and the same stripes run on in front of it, so every
   bracket can be counted even where its chance is tiny. The band you pick is the part the floodlight hits. The light's
   intensity is the payout: narrow the band and the beam tightens, the turf brightens, and the multiple floating in the light
   grows. An open-ended bracket ("580+") has no width of its own, so it is an end cap: a block set apart from the curve.
   One canvas (devicePixelRatio capped at 2); the stakes, the axis and the multiple are DOM, so they stay crisp, focusable and
   readable by assistive tech.

   beam (optional): a second canvas behind the page's text, and a function giving the lamp's position in page pixels; the beam
   is then drawn from the lamp to the band, like a followspot. Without it, a cone is drawn in the plot.
   avoid (optional): a function returning the page's elements that sit over or beside the plot (the ticket, the question). The
   curve passes clear beneath them, and the multiple never touches them: it shrinks or steps aside.

   A market may bring its own words and prices, for a ladder in any unit. Each is optional:
     priceRange(i, j) -> { chance, width, fee, price, multiple }     rangeText(i, j)     startText(i)     endText(j)
     edgeText(value)     axisUnit     points: true when each bracket is one value (3.1%), so it is labelled at its centre
   CSS may set --fl-headroom on the root: the px kept clear above the curve's peak for the multiple (40% of the plot if unset). */
(function () {
  'use strict';
  var RM = false;
  try { RM = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) {}

  /* ---------- colour: OKLCH tokens, drawn as sRGB ---------- */
  function lab(L, C, h) { var r = h * Math.PI / 180; return [L, C * Math.cos(r), C * Math.sin(r)]; }
  function rgba(c, a) {
    var L = c[0], A = c[1], B = c[2];
    var l = L + 0.3963377774 * A + 0.2158037573 * B, m = L - 0.1055613458 * A - 0.0638541728 * B, s = L - 0.0894841775 * A - 1.2914855480 * B;
    l = l * l * l; m = m * m * m; s = s * s * s;
    var R = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
    var G = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
    var Bb = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s;
    function g(x) { x = Math.max(0, Math.min(1, x)); return Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055)); }
    return 'rgba(' + g(R) + ',' + g(G) + ',' + g(Bb) + ',' + (a === undefined ? 1 : +a.toFixed(4)) + ')';
  }
  var COL = {
    night: lab(0.165, 0.022, 165),
    shadeA: lab(0.4, 0.062, 150), shadeB: lab(0.315, 0.05, 154),
    litA: lab(0.69, 0.108, 134), litB: lab(0.605, 0.101, 137),
    chalk: lab(0.975, 0.008, 105),
    flood: lab(0.98, 0.03, 92), warm: lab(0.93, 0.075, 84)
  };

  function el(tag, cls, parent) { var e = document.createElement(tag); if (cls) e.className = cls; if (parent) parent.appendChild(e); return e; }
  function clamp(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function mix(a, b, t) { return a + (b - a) * t; }
  function smooth(a, b, x) { var t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); }
  function has(m, name) { return typeof m[name] === 'function'; }
  var PAD = 16; // the canvas reaches this far past the plot on each side, so a stake's head at the very end of the field is whole

  /* ---------- words for the edges of a range, as the readout says them ("280" and "339" for 280–339) ---------- */
  function ints(m) { return m.unit !== '$' && m.unit !== 'people'; }
  function edgeVal(m, v) {
    if (has(m, 'edgeText')) return m.edgeText(v);
    var whole = Math.abs(v) >= 1000 || Math.abs(v - Math.round(v)) < 1e-9;
    return (m.unit === '$' ? '$' : '') + (whole ? BP.fmt.compact(v) : String(+v.toFixed(2)));
  }
  function startLabel(m, i) {
    if (has(m, 'startText')) return m.startText(i);
    var b = m.buckets[i];
    return b.open === 'low' && b.a > 0 ? 'under ' + edgeVal(m, b.b) : edgeVal(m, b.a);
  }
  function endLabel(m, j) {
    if (has(m, 'endText')) return m.endText(j);
    var b = m.buckets[j];
    return b.open === 'high' ? edgeVal(m, b.a) + '+' : edgeVal(m, ints(m) ? b.b - 1 : b.b);
  }

  /* ---------- the x axis: one equal stripe per bracket ----------
     An open-ended bracket is an end cap, set apart by a gap. A count's "under 20" starts at zero, so it is an ordinary bracket. */
  function layout(m, W, o) {
    var b = m.buckets, n = b.length, lo = b[0].open === 'low' && b[0].a > 0 ? 1 : 0, hi = b[n - 1].open === 'high' ? 1 : 0;
    if (n - lo - hi < 2) lo = hi = 0;
    var caps = lo + hi, cw = clamp((W - caps * o.gap) / n, o.min, o.max), bw = (W - caps * (o.gap + cw)) / (n - caps);
    var L = [], R = [], x = 0;
    for (var k = 0; k < n; k++) {
      if (hi && k === n - 1) x += o.gap;
      L.push(x); x += (lo && k === 0) || (hi && k === n - 1) ? cw : bw; R.push(x);
      if (lo && k === 0) x += o.gap;
    }
    R[n - 1] = W;
    return { L: L, R: R, bw: bw, gap: o.gap, r: o.r, inset: o.inset, lo: lo, hi: hi, c0: lo, c1: n - 1 - hi };
  }
  function heights(m) {
    var mx = 1e-9, k;
    for (k = 0; k < m.buckets.length; k++) mx = Math.max(mx, m.buckets[k].p);
    return m.buckets.map(function (b) { return b.p / mx; });
  }

  /* ---------- the curve: Catmull-Rom through each closed bracket's centre, damped so it does not ring; then the end caps ---------- */
  function shape(h, lay, base, hmax, minH) {
    var n = h.length, X = [lay.L[lay.c0]], Y, M = [], caps = [], k, line = '';
    function hy(v) { return base - Math.max(minH, v * hmax); }
    Y = [hy(h[lay.c0])];
    for (k = lay.c0; k <= lay.c1; k++) { X.push((lay.L[k] + lay.R[k]) / 2); Y.push(hy(h[k])); }
    X.push(lay.R[lay.c1]); Y.push(hy(h[lay.c1]));
    var N = X.length - 1, top = base - hmax - 6;
    for (k = 0; k <= N; k++) { var a = Math.max(0, k - 1), b = Math.min(N, k + 1); M[k] = 0.85 * (Y[b] - Y[a]) / (X[b] - X[a]); }
    function cl(v) { return Math.max(top, Math.min(base, v)); }
    function f(v) { return v.toFixed(2); }
    for (k = 0; k < N; k++) {
      var dx = (X[k + 1] - X[k]) / 3;
      line += 'C' + f(X[k] + dx) + ',' + f(cl(Y[k] + M[k] * dx)) + ',' + f(X[k + 1] - dx) + ',' + f(cl(Y[k + 1] - M[k + 1] * dx)) + ',' + f(X[k + 1]) + ',' + f(Y[k + 1]);
    }
    var first = f(X[0]) + ',' + f(Y[0]), B = ',' + f(base);
    var edge = 'M' + (lay.lo ? f(X[0]) + B + 'L' : '') + first + line + (lay.hi ? 'L' + f(X[N]) + B : '');
    var area = 'M' + first + line + 'L' + f(X[N]) + B + 'L' + f(X[0]) + B + 'Z';
    function cap(q, x0, x1) {
      var y = hy(h[q]), r = Math.min(lay.r, (base - y) / 2, (x1 - x0) * 0.3);
      var p = 'M' + f(x0) + B + 'L' + f(x0) + ',' + f(y + r) + 'Q' + f(x0) + ',' + f(y) + ',' + f(x0 + r) + ',' + f(y) +
        'L' + f(x1 - r) + ',' + f(y) + 'Q' + f(x1) + ',' + f(y) + ',' + f(x1) + ',' + f(y + r) + 'L' + f(x1) + B;
      edge += p; area += p + 'Z'; caps.push({ x0: x0, x1: x1, y: y });
    }
    if (lay.lo) cap(0, lay.L[0] + lay.inset, lay.R[0]);
    if (lay.hi) cap(n - 1, lay.L[n - 1], lay.R[n - 1] - lay.inset);
    function y(x) {
      for (var q = 0; q < caps.length; q++) if (x >= caps[q].x0 - 0.6 && x <= caps[q].x1 + 0.6 + lay.inset) return caps[q].y;
      // in the gap beside an end cap a stake's head glides from one top to the other
      if (x < X[0]) return lay.lo ? mix(caps[0].y, Y[0], clamp((x - caps[0].x1) / lay.gap, 0, 1)) : Y[0];
      if (x > X[N]) return lay.hi ? mix(Y[N], caps[caps.length - 1].y, clamp((x - X[N]) / lay.gap, 0, 1)) : Y[N];
      var s = 0; while (s < N - 1 && x > X[s + 1]) s++;
      var w = X[s + 1] - X[s], t = w ? (x - X[s]) / w : 0, t2 = t * t, t3 = t2 * t;
      var v = (2 * t3 - 3 * t2 + 1) * Y[s] + (t3 - 2 * t2 + t) * w * M[s] + (-2 * t3 + 3 * t2) * Y[s + 1] + (t3 - t2) * w * M[s + 1];
      return Math.min(base - 0.5, Math.max(top, v));
    }
    return { edge: edge, area: area, y: y };
  }

  /* ---------- the grain of mown turf: short upright blades, tiled ---------- */
  function grainTile(dpr, seed) {
    var size = Math.round(150 * dpr), c = document.createElement('canvas');
    c.width = c.height = size;
    var g = c.getContext('2d'), r = seed || 7;
    function rnd() { r = (r * 16807) % 2147483647; return (r - 1) / 2147483646; }
    for (var i = 0; i < 3000; i++) {
      var x = rnd() * size, y = rnd() * size, h = (1.2 + rnd() * 3.2) * dpr, light = rnd() > 0.55;
      g.fillStyle = light ? 'rgba(235,255,210,' + (0.03 + rnd() * 0.07) + ')' : 'rgba(0,12,4,' + (0.05 + rnd() * 0.13) + ')';
      g.fillRect(x, y, Math.max(1, dpr * 0.7), h);
    }
    return c;
  }

  function FloodlightField(root, opts) {
    opts = opts || {};
    var self = this, listeners = [], commits = [], undo = [], timers = [], dead = false;
    if (opts.onChange) listeners.push(opts.onChange);
    if (opts.onCommit) commits.push(opts.onCommit);
    var beam = opts.beam || null, bctx = beam ? beam.canvas.getContext('2d') : null, avoidEls = opts.avoid || null;
    function on(target, type, fn) { target.addEventListener(type, fn); undo.push(function () { target.removeEventListener(type, fn); }); }

    root.classList.add('fl', 'fl-wait'); // fl-wait: stakes, tags and the multiple stay hidden until the first frame has placed them
    var plot = el('div', 'fl-plot', root);
    var cv = el('canvas', 'fl-canvas', plot); cv.setAttribute('aria-hidden', 'true');
    var ctx = cv.getContext('2d');
    var axis = el('div', 'fl-axis', plot); axis.setAttribute('aria-hidden', 'true');
    var pays = el('div', 'fl-pays', plot); pays.setAttribute('aria-hidden', 'true');
    var paysK = el('span', 'fl-pays-k', pays); paysK.textContent = 'pays';
    var paysV = el('span', 'fl-pays-v fig', pays);
    var band = el('div', 'fl-band', plot);
    band.setAttribute('role', 'slider'); band.tabIndex = 0;
    var hs = el('div', 'fl-handle fl-start', plot), he = el('div', 'fl-handle fl-end', plot);
    [hs, he].forEach(function (h, k) {
      h.setAttribute('role', 'slider'); h.tabIndex = 0;
      h.setAttribute('data-handle', k ? 'end' : 'start');
      el('span', 'fl-cap', h);
    });
    hs.setAttribute('aria-label', 'Start of your range');
    he.setAttribute('aria-label', 'End of your range');
    band.setAttribute('aria-label', 'Your range. Arrow keys slide it.');
    var tagS = el('span', 'fl-tag fl-tag-s fig', plot), tagE = el('span', 'fl-tag fl-tag-e fig', plot);
    tagS.setAttribute('aria-hidden', 'true'); tagE.setAttribute('aria-hidden', 'true');
    var read = el('div', 'fl-read', plot); read.setAttribute('aria-hidden', 'true'); // the bracket a stake is crossing: "300–319 · 12%"

    var S = {
      m: null, n: 0, v: [0, 0], W: 0, H: 0, dpr: 1, touch: false, base: 0, ground: 0, top: 0, hmax: 0, lay: null,
      h: null, fit: 1, grow: null, ys: null, edge: null, body: null, line: null, tex: null, grain: null,
      xs: 0, xe: 0, bs: 0, be: 0, I: 0, It: 0, mult: 1, sc: 0.7, sct: 0.7, hold: 1, dim: 0, dimT: 0, land: null, back: null,
      read: -1, readAt: '', merged: false, wS: 0, wE: 0, pw: 0, ph: 0, px: 0, py: 0, ps: 0,
      intro: 1, introE: 0, sweep: 2, raf: 0, last: 0, axisLabels: [], off: null, placed: false, avoid: []
    };

    /* ---------- geometry ---------- */
    function measure() {
      var r = plot.getBoundingClientRect();
      S.W = Math.max(10, Math.round(r.width)); S.H = Math.max(10, Math.round(r.height));
      S.dpr = Math.min(2, window.devicePixelRatio || 1);
      S.touch = root.clientWidth < 700 || (window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
      root.classList.toggle('fl-touch', S.touch);
      cv.width = Math.round((S.W + 2 * PAD) * S.dpr); cv.height = Math.round(S.H * S.dpr);
      cv.style.left = -PAD + 'px'; cv.style.width = S.W + 2 * PAD + 'px'; cv.style.height = S.H + 'px';
      S.ground = S.touch ? 78 : 54; // the field in front of the curve: the axis is written on it, and on touch the grips stand on it
      S.base = S.H - S.ground;
      var hr = parseFloat(window.getComputedStyle(root).getPropertyValue('--fl-headroom'));
      S.top = Math.round(isNaN(hr) ? S.base * 0.4 : Math.min(hr, S.base * 0.6));
      S.hmax = S.base - S.top;
      axis.style.top = S.base + 'px';
      if (!S.grain || S.grain.dpr !== S.dpr) S.grain = { dpr: S.dpr, tile: grainTile(S.dpr, 11) };
      measureBeam();
    }
    function avoidList() { return typeof avoidEls === 'function' ? avoidEls() : (avoidEls || []); }
    function measureAvoid() {
      S.avoid = [];
      var els = avoidList(), pr = plot.getBoundingClientRect();
      for (var i = 0; i < els.length; i++) {
        if (!els[i]) continue;
        var r = els[i].getBoundingClientRect();
        if (r.width && r.height) S.avoid.push({ l: r.left - pr.left, r: r.right - pr.left, t: r.top - pr.top, b: r.bottom - pr.top });
      }
    }
    function measureBeam() {
      measureAvoid();
      if (!beam) return;
      var c = beam.canvas, pr = plot.getBoundingClientRect(), cr = c.parentNode.getBoundingClientRect();
      // at the screen's own resolution: any lower and the browser's gradient dither grows into a visible grid
      var w = Math.round(cr.width), h = Math.round(pr.bottom - cr.top), q = S.dpr;
      if (c.width !== Math.round(w * q) || c.height !== Math.round(h * q)) {
        c.width = Math.round(w * q); c.height = Math.round(h * q);
        c.style.width = w + 'px'; c.style.height = h + 'px';
      }
      S.off = { x: pr.left - cr.left, y: pr.top - cr.top, w: w, h: h, q: q };
    }

    function build() {
      if (!S.m) return;
      S.lay = layout(S.m, S.W, S.touch ? { gap: 5, min: 18, max: 58, r: 4, inset: 1 } : { gap: 9, min: 30, max: 132, r: 6, inset: 1 });
      S.h = heights(S.m); S.grow = null;
      S.fit = fitFor(S.h);
      form();
      S.tex = { shade: turf(false), lit: turf(true) };
      buildAxis();
    }
    /* the paths for the shape on screen now; every frame while the curve eases to new prices */
    function form() {
      var sp = shape(S.h, S.lay, S.base, S.hmax * S.fit, 2.5), ys = S.ys && S.ys.length === S.W + 1 ? S.ys : new Float32Array(S.W + 1);
      S.edge = new Path2D(sp.edge); S.body = new Path2D(sp.area); S.body.rect(0, S.base, S.W, S.ground);
      for (var x = 0; x <= S.W; x++) ys[x] = sp.y(x);
      S.ys = ys;
      S.line = { shade: edgeLayer(S.line && S.line.shade, false), lit: edgeLayer(S.line && S.line.lit, true) };
    }
    /* the curve's line, and the light it throws into the haze around it */
    function edgeLayer(c, lit) {
      if (!c || c.width !== cv.width || c.height !== cv.height) { c = document.createElement('canvas'); c.width = cv.width; c.height = cv.height; }
      var g = c.getContext('2d'); g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, c.width, c.height); g.setTransform(S.dpr, 0, 0, S.dpr, PAD * S.dpr, 0);
      g.lineJoin = 'round'; g.lineCap = 'round'; g.strokeStyle = lit ? rgba(COL.flood, 1) : rgba(COL.chalk, 0.9);
      var halo = lit ? [[26, 0.55], [9, 0.8]] : [[15, 0.4]];
      for (var q = 0; q < halo.length; q++) { g.shadowColor = rgba(COL.warm, halo[q][1]); g.shadowBlur = halo[q][0] * S.dpr; g.lineWidth = lit ? 2.4 : 1.7; g.stroke(S.edge); }
      return c;
    }
    /* text may stand over the field's low tails: the curve, and a stake's head on it, always pass clear beneath */
    function fitFor(h) {
      var blocks = S.avoid.filter(function (a) { return a.t < S.base - 20 && a.b > S.top - 60; });
      if (!blocks.length) return 1;
      var sp = shape(h, S.lay, S.base, S.hmax, 2.5), f = 1;
      blocks.forEach(function (a) {
        var room = S.base - a.b - 46;
        for (var x = Math.max(0, Math.floor(a.l - 18)); x <= Math.min(S.W, a.r + 18); x += 3) {
          var up = S.base - sp.y(x);
          if (up > 8 && up * f > room) f = Math.max(0.25, room / up);
        }
      });
      return f;
    }
    function refit() { // the page's text changed size (a font arrived, the market changed): the curve makes room
      if (!S.m || !S.lay) return;
      var f = fitFor(S.grow ? S.grow.to : S.h);
      if (Math.abs(f - S.fit) > 0.004) { if (S.grow) S.grow.f1 = f; else { S.fit = f; form(); } }
    }

    /* ---------- mown turf: one stripe per bracket, standing under the curve and lying in front of it ---------- */
    function sheet(paint) {
      var c = document.createElement('canvas'); c.width = cv.width; c.height = cv.height;
      var g = c.getContext('2d'); g.setTransform(S.dpr, 0, 0, S.dpr, PAD * S.dpr, 0);
      paint(g); return c;
    }
    function put(g, c) { g.drawImage(c, -PAD, 0, S.W + 2 * PAD, S.H); }
    function px(x) { return Math.round(x * S.dpr) / S.dpr; } // stripes meet on whole device pixels, so no seam shows between them
    function stripes(g, lit, y, h) {
      for (var k = 0; k < S.n; k++) {
        var x0 = px(S.lay.L[k]), x1 = px(S.lay.R[k]);
        g.fillStyle = rgba(lit ? (k % 2 ? COL.litB : COL.litA) : (k % 2 ? COL.shadeB : COL.shadeA));
        g.fillRect(x0, y, x1 - x0, h);
      }
      var pat = g.createPattern(S.grain.tile, 'repeat');
      if (pat.setTransform) pat.setTransform(new DOMMatrix().scale(1 / S.dpr));
      g.save(); g.globalCompositeOperation = 'source-atop'; g.fillStyle = pat; g.fillRect(0, y, S.W, h); g.restore();
    }
    function turf(lit) {
      return sheet(function (g) {
        stripes(g, lit, 0, S.base);
        // standing turf falls into shadow toward the ground; in the light it is brightest where the light lands, up top
        var v = g.createLinearGradient(0, S.top - 10, 0, S.base);
        if (lit) {
          v.addColorStop(0, rgba(COL.warm, 0.3)); v.addColorStop(0.3, rgba(COL.warm, 0.1)); v.addColorStop(0.7, rgba(COL.night, 0.04)); v.addColorStop(1, rgba(COL.night, 0.2));
        } else {
          v.addColorStop(0, rgba(COL.night, 0)); v.addColorStop(0.55, rgba(COL.night, 0.12)); v.addColorStop(1, rgba(COL.night, 0.28));
        }
        g.fillStyle = v; g.fillRect(0, 0, S.W, S.base);
        // the ground: the same stripes, running toward you and out of the light
        var ground = sheet(function (q) {
          stripes(q, lit, S.base, S.ground);
          q.globalCompositeOperation = 'destination-in';
          var f = q.createLinearGradient(0, S.base, 0, S.H), a = lit ? [0.6, 0.34, 0.12] : [0.86, 0.52, 0.18]; // dark enough for the axis to be read on it
          f.addColorStop(0, 'rgba(0,0,0,' + a[0] + ')'); f.addColorStop(0.35, 'rgba(0,0,0,' + a[1] + ')'); f.addColorStop(0.72, 'rgba(0,0,0,' + a[2] + ')'); f.addColorStop(1, 'rgba(0,0,0,0)');
          q.fillStyle = f; q.fillRect(0, 0, S.W, S.H);
        });
        put(g, ground);
      });
    }
    /* ---------- the axis: values written on the turf exactly where the stripes put them ----------
       A short ladder names every bracket edge that fits; a long one names round steps (1, 2, 2.5 or 5 x 10^k) of its own range. */
    function buildAxis() {
      var m = S.m, b = m.buckets, lay = S.lay, items = [], ends = [], k;
      if (!S.mctx) S.mctx = document.createElement('canvas').getContext('2d');
      var cs = window.getComputedStyle(axis);
      S.mctx.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
      function textWidth(t) { return S.mctx.measureText(t).width; }
      axis.textContent = ''; S.axisLabels = [];
      function mid(q) { return (lay.L[q] + lay.R[q]) / 2; }
      function item(x, v, t) { var w = textWidth(t); return { x: x, v: v, t: t, w: w, at: clamp(x, w / 2 - 20, S.W - w / 2 + 20) }; }
      if (lay.lo) ends.push(item(mid(0), null, BP.fmt.bucket(m, 0)));
      if (lay.hi) ends.push(item(mid(S.n - 1), null, BP.fmt.bucket(m, S.n - 1)));
      for (k = lay.c0; k <= lay.c1; k++) items.push(m.points ? item(mid(k), b[k].a, BP.fmt.bucket(m, k)) : item(lay.L[k], b[k].a, edgeVal(m, b[k].a)));
      if (!m.points && !lay.hi) items.push(item(lay.R[lay.c1], b[lay.c1].b, edgeVal(m, b[lay.c1].b)));
      var isShort = S.n <= 12, air = isShort ? 12 : S.touch ? 18 : 60;
      function clear(p, q, gap) { return Math.abs(p.at - q.at) >= (p.w + q.w) / 2 + gap; }
      items = items.filter(function (p) { return ends.every(function (q) { return clear(p, q, 10); }); });
      function fits(sel) { for (var q = 1; q < sel.length; q++) if (!clear(sel[q - 1], sel[q], air)) return false; return sel.length > 1; }
      var pick = isShort && fits(items) ? items : null;
      if (!pick && items.length > 1) {
        var span = Math.abs(items[items.length - 1].v - items[0].v) || 1, e0 = Math.floor(Math.log(span) / Math.LN10) - 3;
        for (var e = e0; e <= e0 + 4 && !pick; e++) [1, 2, 2.5, 5].forEach(function (q) {
          if (pick) return;
          var step = q * Math.pow(10, e), sel = items.filter(function (p) { var r = p.v / step; return Math.abs(r - Math.round(r)) < 1e-6 * Math.max(1, Math.abs(r)); });
          if (fits(sel)) pick = sel;
        });
        for (var s = 2; s < items.length && !pick; s++) { var nth = items.filter(function (p, q) { return q % s === 0; }); if (fits(nth)) pick = nth; }
      }
      (pick || items.slice(0, 1)).concat(ends).forEach(function (p) {
        var s = el('span', 'fl-ax', axis);
        s.textContent = p.t; s.style.left = p.at.toFixed(1) + 'px';
        S.axisLabels.push({ el: s, x: p.at, w: p.w, near: false });
      });
      var unit = el('span', 'fl-ax fl-ax-unit', axis);
      unit.textContent = m.axisUnit !== undefined ? m.axisUnit : m.unit === '$' ? 'opening weekend' : m.unit;
    }

    /* ---------- the range ---------- */
    function edgesFor(v) { return [S.lay.L[v[0]], S.lay.R[v[1]]]; }
    function tell(why) { for (var i = 0; i < listeners.length; i++) listeners[i](S.v.slice(), why); }
    function set(a, b, why) {
      var n = S.n;
      a = clamp(a, 0, n - 1); b = clamp(b, 0, n - 1);
      if (a > b) { var t = a; a = b; b = t; }
      if (a === S.v[0] && b === S.v[1]) return;
      S.v = [a, b];
      price(); tags();
      if (why === 'drag' && navigator.vibrate && S.touch) { try { navigator.vibrate(4); } catch (e) {} }
      tell(why);
      kick();
    }
    function price() {
      var q = BP.price(S.m, S.v[0], S.v[1]), l = Math.log(Math.max(1, q.multiple));
      S.mult = q.multiple;
      // the light's intensity is the payout: 1x is a dim wash, 20x and up is a hard white spot
      S.It = clamp(0.36 + 0.64 * l / Math.log(20), 0.36, 1);
      // narrower is taller: the multiple grows with the payout
      S.sct = clamp(0.58 + 0.42 * l / Math.log(25), 0.58, 1);
      if (S.land) { // a settled market: the light holds the result, in the size its words allow
        var t = BP.fmt.bucket(S.m, S.land.k);
        paysK.textContent = 'landed in'; BP.roll(paysV, t); S.sct = t.length <= 7 ? 0.6 : Math.max(0.34, 4.2 / t.length);
      } else { paysK.textContent = 'pays'; BP.roll(paysV, BP.fmt.times(q.multiple)); }
      measurePays(); aria();
    }
    function measurePays() { S.pw = pays.offsetWidth; S.ph = pays.offsetHeight; }
    /* the two bounds, written under their stakes; a band too narrow for both shows one label, "300–319" */
    function tags() {
      var m = S.m, a = S.v[0], b = S.v[1], e = edgesFor(S.v), w = e[1] - e[0];
      tagS.textContent = startLabel(m, a); tagE.textContent = endLabel(m, b);
      S.wS = tagS.offsetWidth; S.wE = tagE.offsetWidth;
      if (m.points) w -= (S.lay.R[a] - S.lay.L[a] + S.lay.R[b] - S.lay.L[b]) / 2; // one-value brackets are named at their centres
      S.merged = w < (S.wS + S.wE) / 2 + 8;
      if (S.merged) { tagS.textContent = BP.fmt.range(m, a, b); S.wS = tagS.offsetWidth; }
      tagE.style.visibility = S.merged ? 'hidden' : '';
    }
    function aria() {
      var m = S.m, v = S.v, u = ints(m) && !has(m, 'rangeText') ? ' ' + m.unit : '';
      function chance(k) { return '. ' + BP.fmt.bucket(m, k) + ' has a ' + BP.fmt.pct(BP.price(m, k, k).chance) + ' chance'; }
      hs.setAttribute('aria-valuemin', 0); hs.setAttribute('aria-valuemax', S.n - 1); hs.setAttribute('aria-valuenow', v[0]);
      hs.setAttribute('aria-valuetext', 'from ' + startLabel(m, v[0]) + u + chance(v[0]));
      he.setAttribute('aria-valuemin', 0); he.setAttribute('aria-valuemax', S.n - 1); he.setAttribute('aria-valuenow', v[1]);
      he.setAttribute('aria-valuetext', 'to ' + endLabel(m, v[1]) + u + chance(v[1]));
      band.setAttribute('aria-valuemin', 0); band.setAttribute('aria-valuemax', S.n - 1 - (v[1] - v[0])); band.setAttribute('aria-valuenow', v[0]);
      band.setAttribute('aria-valuetext', BP.fmt.range(m, v[0], v[1]) + u + ', pays ' + BP.fmt.times(S.mult));
    }
    /* the readout of one bracket, beside the stake crossing it (at: 'start' | 'end') or over the one under the mouse ('over') */
    function readout(k, at) {
      if (k === S.read && at === S.readAt) return;
      S.read = k; S.readAt = at || '';
      if (k >= 0) { read.textContent = BP.fmt.bucket(S.m, k) + ' · ' + BP.fmt.pct(BP.price(S.m, k, k).chance); S.rw = read.offsetWidth; S.rh = read.offsetHeight; }
      read.classList.toggle('is-on', k >= 0);
      kick();
    }

    /* ---------- frames ---------- */
    function frame(now) {
      S.raf = 0;
      var late = S.last ? now - S.last : 16, dt = Math.min(64, late); S.last = now;
      S.lag = late > 70 ? (S.lag || 0) + 1 : 0; // a device that cannot keep up gets the end of a movement, not a slow version of it
      var settled = true, tg = edgesFor(S.v), fast = RM ? 1 : 1 - Math.exp(-dt / 55), slow = RM ? 1 : 1 - Math.exp(-dt / 110);
      if (S.grow) {
        S.grow.t = S.lag > 1 ? 1 : Math.min(1, S.grow.t + dt / 400);
        var ge = smooth(0, 1, S.grow.t);
        for (var i = 0; i < S.n; i++) S.h[i] = mix(S.grow.from[i], S.grow.to[i], ge);
        S.fit = mix(S.grow.f0, S.grow.f1, ge);
        if (S.grow.t >= 1) S.grow = null; else settled = false;
        form();
      }
      if (S.intro < 1) {
        // intro: the lamps come up across the field (sweep), then the beam focuses from a wash onto the band
        S.introE = S.lag > 2 ? 1750 : S.introE + Math.min(dt, 34);
        var t = S.introE / 1750;
        S.intro = clamp(t, 0, 1);
        S.sweep = clamp(t / 0.6, 0, 1);
        var f = clamp((t - 0.48) / 0.52, 0, 1); f = 1 - Math.pow(1 - f, 3);
        S.xs = tg[0] * f; S.xe = S.W + (tg[1] - S.W) * f;
        S.I = S.It * clamp((t - 0.3) / 0.4, 0, 1) * (0.6 + 0.4 * f);
        S.sc = S.sct * (0.86 + 0.14 * f);
        pays.style.opacity = clamp((t - 0.7) / 0.25, 0, 1).toFixed(3);
        hs.style.opacity = he.style.opacity = clamp((t - 0.1) / 0.3, 0, 1).toFixed(3);
        tagS.style.opacity = tagE.style.opacity = clamp((f - 0.75) / 0.25, 0, 1).toFixed(3);
        if (S.intro >= 1) { clearIntroStyles(); S.xs = tg[0]; S.xe = tg[1]; S.I = S.It; S.sc = S.sct; } else settled = false;
      } else {
        S.xs += (tg[0] - S.xs) * fast; S.xe += (tg[1] - S.xe) * fast; S.I += (S.It - S.I) * slow; S.sc += (S.sct - S.sc) * slow;
        if (Math.abs(tg[0] - S.xs) > 0.25 || Math.abs(tg[1] - S.xe) > 0.25 || Math.abs(S.It - S.I) > 0.002 || Math.abs(S.sct - S.sc) > 0.002) settled = false;
        else { S.xs = tg[0]; S.xe = tg[1]; S.I = S.It; S.sc = S.sct; }
      }
      if (S.dim !== S.dimT) {
        S.dim += (S.dimT - S.dim) * (RM ? 1 : 1 - Math.exp(-dt / 160));
        if (Math.abs(S.dimT - S.dim) < 0.004) S.dim = S.dimT; else settled = false;
      }
      if (aim(dt)) settled = false;
      if (S.intro >= 1) { // the result is not announced until the light has found it
        var shown = (1 - 0.55 * S.dim) * (S.land ? smooth(0.84, 1, S.land.t) : S.back ? smooth(0.4, 1, S.back.t) : 1), o = shown >= 0.999 ? '' : shown.toFixed(3);
        if (pays.style.opacity !== o) pays.style.opacity = o;
      }
      draw();
      if (beam) drawBeam();
      if (place(slow)) settled = false;
      if (!settled) S.raf = requestAnimationFrame(frame); else S.last = 0;
    }
    function kick() { if (!S.raf && !dead && S.m && S.W) S.raf = requestAnimationFrame(frame); }

    /* where the beam points: on the band, or on its way to the result. Returns true while it is still moving. */
    function aim(dt) {
      var L = S.land;
      if (!L) {
        S.hold = 1;
        if (S.back) { // back from a result to the band
          S.back.t = RM ? 1 : Math.min(1, S.back.t + dt / 500);
          var b = smooth(0, 1, S.back.t);
          S.bs = mix(S.back.x0, S.xs, b); S.be = mix(S.back.x1, S.xe, b); S.hold = Math.max(S.back.hold, b);
          if (S.back.t < 1) return true;
          S.back = null;
        }
        S.bs = S.xs; S.be = S.xe;
        return false;
      }
      var x0 = S.lay.L[L.k], x1 = S.lay.R[L.k], c1 = (x0 + x1) / 2, w1 = x1 - x0, kept = L.k >= S.v[0] && L.k <= S.v[1] ? 1 : 0;
      L.t = RM || L.now ? 1 : Math.min(1, L.t + Math.min(dt, 34) / 1400);
      // out to the end of the field away from the result, then once across it, slowing onto the bracket
      var t = L.t, turn = 0.34, far = c1 > S.W / 2 ? w1 / 2 : S.W - w1 / 2, c, w = mix(L.w0, w1, smooth(0, 0.5, t));
      if (t < turn) c = mix(L.c0, far, smooth(0, 1, t / turn));
      else { var u = (t - turn) / (1 - turn); c = mix(far, c1, 1 - Math.pow(1 - u, 2.6)); }
      S.bs = c - w / 2; S.be = c + w / 2;
      // the band keeps its turf lit only if it holds the result; while the light is away searching, it waits in shade
      S.hold = t >= 1 ? kept : t < 0.8 ? mix(1, 0.18, smooth(0, 0.22, t)) : mix(0.18, kept, smooth(0.8, 1, t));
      return t < 1;
    }

    function curveY(x) { return S.ys[clamp(Math.round(x), 0, S.W)]; }
    function topOver(x0, x1) {
      var y = S.base, a = Math.max(0, Math.ceil(x0)), b = Math.min(S.W, Math.floor(x1));
      for (var x = a; x <= b; x++) if (S.ys[x] < y) y = S.ys[x];
      return y;
    }

    /* the followspot: a soft beam of haze from the lamp to the band, behind the page's text */
    function drawBeam() {
      var g = bctx, o = S.off; if (!o) return;
      var src = beam.source(o.w), I = (S.land ? mix(S.It, 0.86, smooth(0, 0.5, S.land.t)) : S.I) * (1 - 0.92 * S.dim);
      var xs = S.bs + o.x, xe = S.be + o.x, base = S.base + o.y, topY = topOver(S.bs, S.be) + o.y;
      g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, beam.canvas.width, beam.canvas.height);
      if (I <= 0.001) return;
      g.setTransform(o.q, 0, 0, o.q, 0, 0);
      var bwid = Math.max(4, xe - xs), sw = clamp(bwid * 0.36, 34, 170), reveal = S.intro < 1 ? clamp((S.intro - 0.25) / 0.5, 0, 1) : 1;
      var hit = clamp((topY - src.y) / (base - src.y), 0.1, 0.98), N = 26;
      // the cone's shape first, from solid nested layers: a bright core and a penumbra with no visible edge. Then one gradient over
      // it all. (A gradient per layer would add up the browser's dither pattern into a visible grid.)
      g.globalCompositeOperation = 'lighter'; g.fillStyle = 'rgba(255,255,255,0.036)';
      for (var L = 0; L < N; L++) {
        var u = L / (N - 1), spread = clamp(18 + bwid * 0.36, 24, 70) * Math.pow(1 - u, 1.15); // narrow the band and the whole beam tightens
        g.beginPath();
        g.moveTo(src.x - sw / 2 - spread * 0.5, src.y); g.lineTo(src.x + sw / 2 + spread * 0.5, src.y);
        g.lineTo(xe + spread, base); g.lineTo(xs - spread, base); g.closePath(); g.fill();
      }
      // bright at the lamp, quiet through the middle where the multiple hangs, and flaring where it lands on the turf
      var gr = g.createLinearGradient(0, src.y, 0, base), A = Math.min(1, 1.7 * I * reveal);
      gr.addColorStop(0, rgba(COL.warm, 0.7 * A)); gr.addColorStop(hit * 0.36, rgba(COL.warm, 0.3 * A));
      gr.addColorStop(hit * 0.8, rgba(COL.warm, 0.3 * A)); gr.addColorStop(hit, rgba(COL.flood, 0.8 * A)); gr.addColorStop(1, rgba(COL.flood, 0.7 * A));
      g.globalCompositeOperation = 'source-in'; g.fillStyle = gr; g.fillRect(0, 0, o.w, o.h);
      // dust hanging in the beam
      g.save(); g.globalCompositeOperation = 'source-atop';
      g.beginPath(); g.moveTo(src.x - sw / 2, src.y); g.lineTo(src.x + sw / 2, src.y); g.lineTo(xe, base); g.lineTo(xs, base); g.closePath(); g.clip();
      var pat = g.createPattern(S.grain.tile, 'repeat');
      if (pat.setTransform) pat.setTransform(new DOMMatrix().scale(1.8 / S.dpr));
      g.globalAlpha = 0.24; g.fillStyle = pat; g.fillRect(0, src.y, o.w, base - src.y);
      g.restore();
      // it passes behind the page's text, and behind the multiple, and dims there, so every word stays readable wherever the beam points
      for (var q = 0; q < S.avoid.length; q++) { var av = S.avoid[q]; if (av.t < S.base) shade(g, av.l + o.x, av.t + o.y, av.r - av.l, av.b - av.t, S.touch ? 0.1 : 0.13); }
      if (S.placed) { var pw = S.pw * S.ps, ph = S.ph * S.ps; shade(g, S.px + (S.pw - pw) / 2 + o.x, S.py + S.ph - ph + o.y, pw, ph, 0.07 * (1 - S.dim)); }
      g.globalCompositeOperation = 'source-over';
    }
    /* take light away from a rectangle, softly */
    function shade(g, x, y, w, h, a) {
      g.globalCompositeOperation = 'destination-out'; g.fillStyle = 'rgba(0,0,0,' + a.toFixed(3) + ')';
      for (var e = 0; e < 8; e++) { var r = 30 - e * 5; g.beginPath(); if (g.roundRect) g.roundRect(x - r, y - r, w + 2 * r, h + 2 * r, 20 + r); else g.rect(x - r, y - r, w + 2 * r, h + 2 * r); g.fill(); }
    }

    /* turf in the light between x0 and x1, with a little spill past the chalk */
    function light(g, x0, x1, a) {
      if (a < 0.004 || x1 - x0 < 0.5) return;
      g.save(); g.clip(S.body);
      for (var q = 0; q <= 6; q++) {
        g.save(); g.beginPath();
        if (q === 0) g.rect(x0, 0, x1 - x0, S.H); else { g.rect(x0 - q * 4, 0, 4, S.H); g.rect(x1 + (q - 1) * 4, 0, 4, S.H); }
        g.clip(); g.globalAlpha = q === 0 ? a : a * 0.3 * Math.pow(1 - q / 7, 1.6);
        put(g, S.tex.lit);
        if (q === 0) { g.globalCompositeOperation = 'lighter'; g.fillStyle = rgba(COL.warm, 0.16 * S.I * (1 - S.dim)); g.fillRect(x0, 0, x1 - x0, S.base); } // the narrower the band, the harder the light
        g.restore();
      }
      g.restore();
      g.save(); g.beginPath(); g.rect(x0 - 1, 0, x1 - x0 + 2, S.base + 1); g.clip(); g.globalAlpha = a; put(g, S.line.lit); g.restore();
    }

    function draw() {
      var g = ctx, W = S.W, H = S.H, D = S.dim, I = S.I * (1 - 0.8 * D), xs = S.xs, xe = S.xe, bs = S.bs, be = S.be, cx = (bs + be) / 2, bwid = Math.max(2, be - bs);
      var topY = topOver(bs, be), q, k;
      g.setTransform(S.dpr, 0, 0, S.dpr, PAD * S.dpr, 0);
      g.clearRect(-PAD, 0, W + 2 * PAD, H);

      if (!beam) {
        // no page beam: a cone inside the plot, from a lamp high above the field to the band
        var lx = cx + (W * 0.5 - cx) * 0.22, ly = -H * 1.35, tw = Math.max(8, bwid * 0.22);
        g.save(); g.globalCompositeOperation = 'lighter';
        for (q = 0; q < 8; q++) {
          var spread = 30 * Math.pow(1 - q / 7, 1.5), al = 0.1 + 0.2 * q / 7;
          g.beginPath();
          g.moveTo(lx - tw / 2 - spread * 0.3, ly); g.lineTo(lx + tw / 2 + spread * 0.3, ly);
          g.lineTo(be + spread, S.base); g.lineTo(bs - spread, S.base); g.closePath();
          var gr = g.createLinearGradient(0, 0, 0, S.base);
          gr.addColorStop(0, rgba(COL.warm, 0));
          gr.addColorStop(Math.max(0.1, topY / S.base), rgba(COL.flood, 0.17 * I * al));
          gr.addColorStop(1, rgba(COL.flood, 0.2 * I * al));
          g.fillStyle = gr; g.fill();
        }
        g.restore();
      }

      // the field in shadow. It falls away into the night with distance from the light; the curve's own line does not: it is data
      g.save(); g.globalAlpha = 1 - 0.4 * D; g.clip(S.body); put(g, S.tex.shade); g.restore();
      g.save(); g.globalCompositeOperation = 'destination-out';
      var fall = g.createLinearGradient(0, 0, W, 0);
      for (q = 0; q <= 20; q++) { var d = Math.max(0, Math.abs(q / 20 * W - cx) - bwid / 2) / W; fall.addColorStop(q / 20, 'rgba(0,0,0,' + (0.4 * smooth(0.03, 0.5, d)).toFixed(3) + ')'); }
      g.fillStyle = fall; g.fillRect(0, 0, W, H); g.restore();
      g.save(); g.globalAlpha = 1 - 0.25 * D; put(g, S.line.shade); g.restore();

      // the band in the light: bright enough to read as picked even where the beam is off it
      var la = (0.86 + 0.14 * I) * (1 - 0.72 * D);
      light(g, xs, xe, la * S.hold);
      if (S.land || S.back) light(g, bs, be, (1 - 0.72 * D) * (S.land ? 1 : 1 - S.hold));

      // where the light lands: a warm pool on the turf's top, and another on the ground in front
      g.save(); g.globalCompositeOperation = 'lighter';
      var rx = Math.max(30, bwid * 0.7), ry = Math.max(22, (S.base - topY) * 0.5 + 14);
      g.save(); g.translate(cx, topY + 4); g.scale(1, ry / rx);
      var pool = g.createRadialGradient(0, 0, 0, 0, 0, rx);
      pool.addColorStop(0, rgba(COL.warm, 0.22 * I)); pool.addColorStop(0.5, rgba(COL.warm, 0.07 * I)); pool.addColorStop(1, rgba(COL.warm, 0));
      g.fillStyle = pool; g.beginPath(); g.arc(0, 0, rx, 0, Math.PI * 2); g.fill(); g.restore();
      g.beginPath(); g.rect(0, S.base, W, S.ground); g.clip();
      rx = bwid * 0.62 + 46; ry = S.ground * 0.62;
      g.translate(cx, S.base); g.scale(1, ry / rx);
      pool = g.createRadialGradient(0, 0, 0, 0, 0, rx);
      pool.addColorStop(0, rgba(COL.warm, 0.09 * I)); pool.addColorStop(0.55, rgba(COL.warm, 0.035 * I)); pool.addColorStop(1, rgba(COL.warm, 0));
      g.fillStyle = pool; g.beginPath(); g.arc(0, 0, rx, 0, Math.PI * 2); g.fill();
      g.restore();

      // the bracket being read: one stripe picked out, from its top to the ground in front
      if (S.read >= 0) {
        var r0 = px(S.lay.L[S.read]), r1 = px(S.lay.R[S.read]);
        g.save(); g.clip(S.body); g.globalCompositeOperation = 'lighter';
        g.fillStyle = rgba(COL.flood, 0.13); g.fillRect(r0, 0, r1 - r0, S.base + S.ground * 0.4);
        g.restore();
      }

      // the chalk line the curve stands on
      g.fillStyle = rgba(COL.chalk, 0.34); g.fillRect(0, S.base, W, 1);
      if (S.hold < 1) { g.fillStyle = rgba(COL.chalk, 0.6 * (1 - S.hold)); g.fillRect(xs, S.base - 0.5, xe - xs, 2); }

      // the stakes: a chalk line from the ground to a little above the curve, with a round head on it
      var up = S.touch ? 9 : 16, x2 = [xs, xe], narrow = Math.max(1, xe - xs);
      for (k = 0; k < 2; k++) {
        var y0 = curveY(x2[k]) - up, y1 = S.base + (S.touch ? 3 : 1);
        g.fillStyle = rgba(COL.chalk, 0.1); g.fillRect(x2[k] - 2.5, y0, 5, y1 - y0);
        g.fillStyle = rgba(COL.chalk, 0.97); g.fillRect(x2[k] - 1, y0, 2, y1 - y0);
        if (S.touch) ball(g, x2[k], y0, Math.min(5.5, narrow / 2 - 0.6)); // on touch the heads are drawn here and the grips stand on the ground
      }

      // the result: the ball from the mark, at rest between the stakes or outside them
      if (S.land) {
        var drop = smooth(0.72, 0.98, S.land.t), R = S.touch ? 6 : 8;
        if (drop > 0) { g.save(); g.globalAlpha = smooth(0, 0.25, drop); ball(g, (S.lay.L[S.land.k] + S.lay.R[S.land.k]) / 2, mix(topY - 90, S.base - R - 1, drop * drop), R); g.restore(); }
      }

      // intro: the lamps come up bank by bank, left to right, and the field is only there once they have reached it
      if (S.sweep < 1) {
        var sx = -W * 0.3 + S.sweep * W * 1.6;
        g.save(); g.globalCompositeOperation = 'destination-out';
        var dark = g.createLinearGradient(sx - W * 0.3, 0, sx, 0);
        dark.addColorStop(0, 'rgba(0,0,0,0)'); dark.addColorStop(1, 'rgba(0,0,0,0.94)');
        g.fillStyle = dark; g.fillRect(sx - W * 0.3, 0, W * 0.3, H);
        g.fillStyle = 'rgba(0,0,0,0.94)'; g.fillRect(sx, 0, Math.max(0, W + PAD - sx), H);
        g.restore();
      }
    }
    function ball(g, x, y, r) {
      if (r <= 0.5) return;
      g.save();
      g.shadowColor = rgba(COL.warm, 0.55); g.shadowBlur = r * 2.4 * S.dpr;
      var b = g.createRadialGradient(x - r * 0.3, y - r * 0.4, r * 0.1, x, y, r);
      b.addColorStop(0, '#fff'); b.addColorStop(0.6, rgba(COL.chalk, 1)); b.addColorStop(1, rgba(lab(0.85, 0.025, 110), 1));
      g.fillStyle = b; g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill();
      g.restore();
    }

    /* the DOM over the canvas: stakes, bounds, the multiple, the bracket readout. Returns true while the multiple is still gliding. */
    function place(slow) {
      var xs = S.xs, xe = S.xe, cx = (xs + xe) / 2, w = xe - xs, i;
      if (S.touch) {
        // each grip stands on the ground directly under its own line, 44px tall and as wide as the band leaves room for, up to 44px.
        // Its touch area is always at least 48px: on a narrow band it extends outward, so the two never overlap
        var gw = clamp(w - 3, 7, 44), box = 52, gy = S.base + 27;
        var sx = Math.min(xs - box / 2, cx - box), ex = Math.max(xe - box / 2, cx);
        hs.style.transform = 'translate(' + sx.toFixed(1) + 'px,' + gy + 'px)'; he.style.transform = 'translate(' + ex.toFixed(1) + 'px,' + gy + 'px)';
        hs.firstChild.style.width = he.firstChild.style.width = gw.toFixed(1) + 'px';
        hs.firstChild.style.left = (xs - sx - gw / 2).toFixed(1) + 'px'; he.firstChild.style.left = (xe - ex - gw / 2).toFixed(1) + 'px';
        root.classList.toggle('is-slim', gw < 24);
      } else {
        hs.style.transform = 'translate(' + (xs - 20).toFixed(1) + 'px,' + (curveY(xs) - 38).toFixed(1) + 'px)';
        he.style.transform = 'translate(' + (xe - 20).toFixed(1) + 'px,' + (curveY(xe) - 38).toFixed(1) + 'px)';
        hs.style.height = (S.base - curveY(xs) + 38).toFixed(1) + 'px';
        he.style.height = (S.base - curveY(xe) + 38).toFixed(1) + 'px';
      }
      band.style.transform = 'translateX(' + xs.toFixed(1) + 'px)';
      band.style.width = Math.max(4, w).toFixed(1) + 'px';
      var gliding = placePays(slow);
      // the bounds, under their stakes; the axis values they would touch give way
      var a = S.lay.L, b = S.lay.R, v = S.v, t0 = xs, t1 = xe;
      if (S.m.points) { t0 = xs + (b[v[0]] - a[v[0]]) / 2; t1 = xe - (b[v[1]] - a[v[1]]) / 2; }
      if (S.merged) t0 = t1 = cx;
      t0 = clamp(t0, S.wS / 2 - 20, S.W - S.wS / 2 + 20); t1 = clamp(t1, S.wE / 2 - 20, S.W - S.wE / 2 + 20);
      tagS.style.transform = 'translate(' + t0.toFixed(1) + 'px,' + S.base + 'px) translateX(-50%)';
      tagE.style.transform = 'translate(' + t1.toFixed(1) + 'px,' + S.base + 'px) translateX(-50%)';
      for (i = 0; i < S.axisLabels.length; i++) {
        var L = S.axisLabels[i], near = Math.abs(L.x - t0) < (L.w + S.wS) / 2 + 7 || (!S.merged && Math.abs(L.x - t1) < (L.w + S.wE) / 2 + 7);
        if (L.near !== near) { L.near = near; L.el.classList.toggle('is-hidden', near); }
      }
      if (S.read >= 0) placeRead();
      if (!S.placed) { S.placed = true; root.classList.remove('fl-wait'); }
      return gliding;
    }

    /* the multiple floats in the light above the band. It clears the curve beneath it, the stakes' heads and the page's text:
       the largest size that does, as near the band's middle as it can stand */
    function paysAt(sc) {
      var hw = S.pw * sc / 2, h = S.ph * sc, mid = (S.bs + S.be) / 2, lo = hw + 4, hi = S.W - hw - 4, own = topOver(S.bs, S.be) - (S.touch ? 20 : 38);
      var x = clamp(mid, lo, hi), bottom = Math.min(own, topOver(x - hw, x + hw) - (S.touch ? 9 : 16)), i, a;
      for (i = 0; i < S.avoid.length; i++) {
        a = S.avoid[i];
        if (a.t < bottom + 4 && a.b > bottom - h - 10) { if (a.l + a.r < S.W) lo = Math.max(lo, a.r + 18 + hw); else hi = Math.min(hi, a.l - 18 - hw); }
      }
      var ok = lo <= hi;
      if (ok) {
        x = clamp(mid, lo, hi); bottom = Math.min(own, topOver(x - hw, x + hw) - (S.touch ? 9 : 16));
        for (i = 0; i < S.avoid.length; i++) { a = S.avoid[i]; if (a.t < bottom + 4 && a.b > bottom - h - 8 && a.l < x + hw + 12 && a.r > x - hw - 12) ok = false; }
      }
      return { ok: ok && Math.abs(x - mid) <= (S.be - S.bs) / 2 + hw * 0.6 && bottom - h > (S.touch ? -8 : -170), x: x, bottom: bottom, sc: sc };
    }
    function placePays(slow) {
      var p = paysAt(S.sc);
      if (!p.ok) { var lo = 0.3, hi = S.sc; for (var q = 0; q < 8; q++) { var md = (lo + hi) / 2; p = paysAt(md); if (p.ok) lo = md; else hi = md; } p = paysAt(lo); }
      var x = p.x - S.pw / 2, y = p.bottom - S.ph, jump = !S.placed || S.intro < 1 || (S.land && S.land.t < 1);
      var f = jump ? 1 : Math.min(1, slow * 1.6);
      S.px += (x - S.px) * f; S.py += (y - S.py) * f; S.ps += (p.sc - S.ps) * f;
      var moving = Math.abs(x - S.px) > 0.3 || Math.abs(y - S.py) > 0.3 || Math.abs(p.sc - S.ps) > 0.002;
      if (!moving) { S.px = x; S.py = y; S.ps = p.sc; }
      pays.style.transform = 'translate(' + S.px.toFixed(1) + 'px,' + S.py.toFixed(1) + 'px) scale(' + S.ps.toFixed(4) + ')';
      return moving;
    }
    function placeRead() {
      var w = S.rw, h = S.rh, k = S.read, x, y, side = S.readAt, gap = S.touch ? 14 : 20;
      if (side === 'over') {
        // on top of the bracket under the mouse, or just inside its turf where the multiple is in the way
        var top = topOver(S.lay.L[k], S.lay.R[k]), ph = S.ph * S.ps, pw = S.pw * S.ps, pb = S.py + S.ph, pm = S.px + S.pw / 2;
        x = clamp((S.lay.L[k] + S.lay.R[k]) / 2 - w / 2, -8, S.W - w + 8); y = top - h - 12;
        if (x < pm + pw / 2 + 6 && x + w > pm - pw / 2 - 6 && y < pb + 2 && y + h > pb - ph) y = Math.min(top + 12, S.base - h - 4);
      } else {
        // beside the head of the stake being dragged, on its outer side; across the band when there is no room there
        var left = S.xs - gap - w, right = S.xe + gap;
        x = side === 'start' ? (left >= -8 ? left : right) : (right + w <= S.W + 8 ? right : left);
        y = curveY(side === 'start' ? S.xs : S.xe) - (S.touch ? 9 : 16) - h / 2;
      }
      x = clamp(x, -8, S.W - w + 8);
      read.style.transform = 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)';
    }

    /* ---------- input: drag a stake, slide the band, paint a new range, tap to stretch; keys on each slider ---------- */
    var drag = null, readTimer = 0;
    function xAt(e) { return e.clientX - plot.getBoundingClientRect().left; }
    function under(x) { for (var k = 0; k < S.n - 1; k++) if (x < (S.lay.R[k] + S.lay.L[k + 1]) / 2) return k; return S.n - 1; }
    function nearest(xs, x) { var b = 0; for (var k = 1; k < xs.length; k++) if (Math.abs(xs[k] - x) < Math.abs(xs[b] - x)) b = k; return b; }
    plot.addEventListener('pointerdown', function (e) {
      if (S.land || (e.button !== undefined && e.button !== 0)) return;
      if (S.intro < 1) finishIntro();
      var x = xAt(e), h = e.target.closest ? e.target.closest('[data-handle]') : null, ex = edgesFor(S.v), k = under(x), tol = S.touch ? 16 : 12, mode;
      if (h) mode = h.getAttribute('data-handle');
      else if (Math.abs(x - ex[0]) <= tol && Math.abs(x - ex[0]) <= Math.abs(x - ex[1])) mode = 'start';
      else if (Math.abs(x - ex[1]) <= tol) mode = 'end';
      else if (x > ex[0] && x < ex[1]) mode = 'move';
      else mode = 'paint';
      // a stake keeps its distance from the finger, so it never jumps when it is picked up off-centre
      drag = { mode: mode, id: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false, grab: k - S.v[0], anchor: k, off: mode === 'start' ? x - ex[0] : mode === 'end' ? x - ex[1] : 0 };
      root.classList.add('is-dragging', 'drag-' + mode);
      (mode === 'start' ? hs : mode === 'end' ? he : band).classList.add('is-active');
      if (mode === 'start' || mode === 'end') readout(S.v[mode === 'end' ? 1 : 0], mode); else readout(-1);
      try { plot.setPointerCapture(e.pointerId); } catch (x2) {}
      if (e.pointerType !== 'touch') e.preventDefault();
    });
    plot.addEventListener('pointermove', function (e) {
      if (!drag) { // a mouse over the field reads the bracket under it
        if (e.pointerType === 'mouse' && S.intro >= 1 && !S.land) { clearTimeout(readTimer); readout(under(xAt(e)), 'over'); }
        return;
      }
      if (e.pointerId !== drag.id) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 3) return;
      drag.moved = true;
      var x = xAt(e) - drag.off, v = S.v, k = under(x);
      if (drag.mode === 'start') { set(Math.min(nearest(S.lay.L, x), v[1]), v[1], 'drag'); readout(S.v[0], 'start'); }
      else if (drag.mode === 'end') { set(v[0], Math.max(nearest(S.lay.R, x), v[0]), 'drag'); readout(S.v[1], 'end'); }
      else if (drag.mode === 'move') { var w = v[1] - v[0], a = clamp(k - drag.grab, 0, S.n - 1 - w); set(a, a + w, 'drag'); }
      else { set(Math.min(drag.anchor, k), Math.max(drag.anchor, k), 'drag'); readout(k, k < drag.anchor ? 'start' : 'end'); }
    });
    plot.addEventListener('pointerleave', function () { if (!drag) readout(-1); });
    function end(e, cancelled) {
      if (!drag || (e && e.pointerId !== drag.id)) return;
      if (!cancelled && !drag.moved && drag.mode === 'paint') { // a tap outside the band stretches it; a scroll that began here does not
        var k = drag.anchor;
        if (k < S.v[0]) set(k, S.v[1], 'tap'); else if (k > S.v[1]) set(S.v[0], k, 'tap');
      }
      root.classList.remove('is-dragging', 'drag-start', 'drag-end', 'drag-move', 'drag-paint');
      [hs, he, band].forEach(function (h) { h.classList.remove('is-active'); });
      drag = null;
      readout(-1);
      commit();
    }
    plot.addEventListener('pointerup', function (e) { end(e, false); });
    plot.addEventListener('pointercancel', function (e) { end(e, true); });
    plot.addEventListener('lostpointercapture', function (e) { if (drag && e.pointerId === drag.id) end(e, true); });

    function keys(which) {
      return function (e) {
        var d = 0, v = S.v, n = S.n;
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') d = 1;
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') d = -1;
        else if (e.key === 'PageUp') d = 5; else if (e.key === 'PageDown') d = -5;
        else if (e.key === 'Home') d = -n; else if (e.key === 'End') d = n;
        if (!d) return;
        e.preventDefault(); e.stopPropagation();
        if (S.land) return;
        if (S.intro < 1) finishIntro();
        if (which === 'start') set(clamp(v[0] + d, 0, v[1]), v[1], 'key');
        else if (which === 'end') set(v[0], clamp(v[1] + d, v[0], n - 1), 'key');
        else { var w = v[1] - v[0], a = clamp(v[0] + d, 0, n - 1 - w); set(a, a + w, 'key'); }
        if (which !== 'band') { readout(S.v[which === 'end' ? 1 : 0], which); clearTimeout(readTimer); readTimer = setTimeout(function () { if (!drag && !dead) readout(-1); }, 1600); }
        commit();
      };
    }
    hs.addEventListener('keydown', keys('start'));
    he.addEventListener('keydown', keys('end'));
    band.addEventListener('keydown', keys('band'));

    function commit() { for (var i = 0; i < commits.length; i++) commits[i](S.v.slice()); }
    function clearIntroStyles() { pays.style.opacity = hs.style.opacity = he.style.opacity = tagS.style.opacity = tagE.style.opacity = ''; }
    function finishIntro() { S.intro = 1; S.sweep = 1; clearIntroStyles(); root.classList.remove('is-intro'); kick(); }
    function landedStyles() {
      root.classList.toggle('is-landed', !!S.land);
      [hs, he, band].forEach(function (h) { if (S.land) h.setAttribute('aria-disabled', 'true'); else h.removeAttribute('aria-disabled'); });
    }

    /* ---------- API ---------- */
    self.setMarket = function (m, range) {
      if (dead || !m) return;
      var first = !S.m;
      S.m = m; S.n = m.buckets.length; S.land = S.back = null; landedStyles(); readout(-1);
      measure(); build();
      var v = range || BP.defaultRange(m);
      S.v = [-1, -1];
      set(v[0], v[1], 'api');
      if (first) { var e0 = edgesFor(S.v); S.xs = e0[0]; S.xe = e0[1]; S.I = S.It; S.sc = S.sct; }
      else { S.xs = clamp(S.xs, 0, S.W); S.xe = clamp(S.xe, 0, S.W); }
      kick();
    };
    self.updateMarket = function (m) {
      if (dead || !m) return;
      if (!S.m || m.buckets.length !== S.n) { self.setMarket(m, S.m ? S.v.map(function (k) { return Math.min(k, m.buckets.length - 1); }) : undefined); return; }
      S.m = m;
      var to = heights(m), f1 = fitFor(to), moved = 0;
      for (var q = 0; q < S.n; q++) moved = Math.max(moved, Math.abs(to[q] * f1 - S.h[q] * S.fit) * S.hmax);
      // live prices twitch all the time: under a pixel and a half nobody can see it, and redrawing the curve is the dear part
      if (moved < 1.5 && !S.grow) { price(); tell('price'); kick(); return; }
      if (RM) { S.h = to; S.fit = f1; S.grow = null; form(); } else S.grow = { from: S.h.slice(), to: to, f0: S.fit, f1: f1, t: 0 };
      price();
      if (S.read >= 0) { var k = S.read, at = S.readAt; S.read = -2; readout(k, at); }
      tell('price');
      kick();
    };
    self.setRange = function (r) { if (!dead && S.m) set(r[0], r[1], 'api'); };
    self.getRange = function () { return S.v.slice(); };
    self.onChange = function (fn) { listeners.push(fn); };
    self.onCommit = function (fn) { commits.push(fn); };
    self.setDim = function (d) { S.dimT = clamp(+d || 0, 0, 1); root.classList.toggle('is-dim', S.dimT > 0); kick(); };
    self.setLanded = function (k, o) {
      if (dead || !S.m) return;
      var on_ = k !== null && k !== undefined && k >= 0 && k < S.n;
      if (!on_) {
        if (!S.land) return;
        S.back = { x0: S.bs, x1: S.be, hold: S.hold, t: 0 }; S.land = null;
      } else {
        if (S.land && S.land.k === k) return;
        if (S.intro < 1) finishIntro();
        S.land = { k: k, t: 0, now: !!(o && o.instant), c0: (S.bs + S.be) / 2 || S.W / 2, w0: Math.max(8, S.be - S.bs) }; S.back = null;
      }
      readout(-1); landedStyles(); price();
      kick();
    };
    self.playIntro = function () {
      if (RM || dead || !S.m) return;
      S.intro = 0; S.sweep = 0; S.introE = 0; S.I = 0; S.last = 0;
      pays.style.opacity = hs.style.opacity = he.style.opacity = tagS.style.opacity = tagE.style.opacity = '0';
      root.classList.add('is-intro');
      timers.push(setTimeout(function () { root.classList.remove('is-intro'); }, 1900));
      kick();
    };
    self.resize = function () {
      if (dead || !S.m) return;
      var w = S.W, h = S.H, t = S.touch, top = S.top, d = S.dpr; measure();
      if (w === S.W && h === S.H && t === S.touch && top === S.top && d === S.dpr) { refit(); kick(); return; }
      build(); tags(); measurePays();
      var e0 = edgesFor(S.v); S.xs = e0[0]; S.xe = e0[1]; S.placed = false;
      kick();
    };
    self.multiple = function () { return S.mult; };
    self.destroy = function () {
      if (dead) return;
      dead = true;
      cancelAnimationFrame(S.raf); S.raf = 0; clearTimeout(readTimer); timers.forEach(clearTimeout);
      undo.forEach(function (f) { f(); });
      listeners.length = commits.length = 0;
      if (beam) { bctx.setTransform(1, 0, 0, 1, 0, 0); bctx.clearRect(0, 0, beam.canvas.width, beam.canvas.height); }
      root.textContent = '';
      root.classList.remove('fl', 'fl-wait', 'fl-touch', 'is-slim', 'is-dragging', 'is-intro', 'is-dim', 'is-landed', 'drag-start', 'drag-end', 'drag-move', 'drag-paint');
      S.m = S.tex = S.line = S.grain = S.ys = null;
    };

    if (window.ResizeObserver) {
      var ro = new ResizeObserver(function () { self.resize(); }); ro.observe(root); undo.push(function () { ro.disconnect(); });
      if (avoidEls) {
        var ra = new ResizeObserver(function () { if (!dead) { measureAvoid(); refit(); kick(); } });
        avoidList().forEach(function (e) { if (e) ra.observe(e); }); undo.push(function () { ra.disconnect(); });
      }
    }
    on(window, 'resize', function () { self.resize(); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { // the axis and the labels are measured in the real type
      if (dead || !S.m) return;
      measureBeam(); refit(); buildAxis(); tags(); measurePays(); kick();
    });

    if (opts.market) self.setMarket(opts.market, opts.range);
    if (opts.intro) self.playIntro();
  }

  /* The same picture as SVG paths, for small multiples, in a w x h box: { edge, area, base, bw, L, R }. L and R are each
     bracket's left and right edge; bw is the width of one closed bracket. */
  FloodlightField.curve = function (m, w, h, pad) {
    var base = h - 1, lay = layout(m, w, { gap: Math.min(4, w * 0.02), min: w * 0.035, max: w * 0.16, r: 2, inset: 0.6 });
    var sp = shape(heights(m), lay, base, base - (pad || 2), 1);
    return { edge: sp.edge, area: sp.area, base: base, bw: lay.bw, L: lay.L, R: lay.R };
  };

  out.FloodlightField = FloodlightField;
})();

export const FloodlightField = out.FloodlightField;
