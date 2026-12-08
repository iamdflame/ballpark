'use client';
// Every range of one question as a bank of lamps. A lamp hangs at the tip of the cone that lights exactly its range, so
// single brackets are the bottom row and the whole field is the one at the top. Its brightness is the crowd's chance.
// Point at one and it lights its range; press and that range opens on the trading screen.
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { FloodlightField, type RangeIdx } from '../field/field.js';
import { type UiMarket, fieldMarket, likeliestRange, rangePrice } from './model.ts';
import { cents, percent, rangeText, times } from './numbers.ts';
import { useSeen } from './useSeen.ts';

const WARM = (a: number) => `oklch(0.94 0.07 88 / ${a})`;

export function Rig({ market }: { market: UiMarket }) {
  const probs = market.probs!;
  const n = probs.length;
  const first = useMemo(() => likeliestRange(probs), [probs]);
  const [at, setAt] = useState<RangeIdx>(first);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const near = useSeen(box, '700px 0px 700px 0px');
  const seen = useSeen(box);
  const on = useRef(0);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const router = useRouter();
  const fm = useMemo(() => fieldMarket(market, probs), [market, probs]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const o = new ResizeObserver(() => setSize({ w: el.clientWidth, h: el.clientHeight }));
    o.observe(el);
    return () => o.disconnect();
  }, []);

  const geo = useMemo(() => {
    if (!size.w || !near) return null; // hundreds of prices are worked out when someone is on their way
    const axis = 34;
    const field = Math.round(size.h * 0.24);
    const c = FloodlightField.curve(fm, size.w, field, 2);
    const top = size.h - axis - field;
    const gap = size.w < 700 ? 10 : 18;
    const rise = (top - gap - 14) / n;
    const lamps: { i: number; j: number; x: number; y: number; p: number; sold: boolean }[] = [];
    for (let i = 0; i < n; i++)
      for (let j = i; j < n; j++) {
        const r = rangePrice(probs, i, j);
        lamps.push({ i, j, x: (c.L[i]! + c.R[j]!) / 2, y: top - gap - (j - i) * rise, p: r.chance, sold: r.sold });
      }
    return { c, top, field, lamps, radius: Math.max(1.7, Math.min(5.2, size.w / n / 7.4)) };
  }, [size, near, fm, n, probs]);

  const draw = useCallback(() => {
    const el = canvas.current;
    if (!el || !geo) return;
    const dpr = Math.min(3, window.devicePixelRatio || 1);
    if (el.width !== Math.round(size.w * dpr)) {
      el.width = Math.round(size.w * dpr);
      el.height = Math.round(size.h * dpr);
    }
    const g = el.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, size.w, size.h);
    const { c, top, field, lamps, radius } = geo;
    const [i, j] = at;
    const [l, r] = [c.L[i]!, c.R[j]!];
    const base = top + field;
    const me = lamps.find((x) => x.i === i && x.j === j)!;
    const up = on.current;

    // the field, in shade, and the part in the light
    g.save();
    g.translate(0, top);
    g.clip(new Path2D(c.area));
    for (let k = 0; k < n; k++) {
      const lit = k >= i && k <= j;
      g.fillStyle = lit ? (k % 2 ? 'oklch(0.62 0.115 135)' : 'oklch(0.675 0.12 134)') : k % 2 ? 'oklch(0.3 0.055 149)' : 'oklch(0.345 0.066 147)';
      g.globalAlpha = lit ? up : 1;
      g.fillRect(c.L[k]!, 0, c.R[k]! - c.L[k]! + 0.6, field);
    }
    g.globalAlpha = 1;
    g.restore();
    g.save();
    g.translate(0, top);
    g.strokeStyle = 'oklch(0.97 0.02 100 / .8)';
    g.lineWidth = 1.5;
    g.stroke(new Path2D(c.edge));
    g.restore();

    // the beam
    g.save();
    g.globalCompositeOperation = 'lighter';
    const beam = g.createLinearGradient(0, me.y, 0, base);
    beam.addColorStop(0, WARM(0.5 * up));
    beam.addColorStop(0.5, WARM(0.16 * up));
    beam.addColorStop(1, WARM(0.1 * up));
    g.fillStyle = beam;
    g.filter = size.w < 700 ? 'blur(1px)' : 'blur(2px)';
    g.beginPath();
    g.moveTo(me.x - radius, me.y);
    g.lineTo(me.x + radius, me.y);
    g.lineTo(r, base);
    g.lineTo(l, base);
    g.closePath();
    g.fill();
    g.filter = 'none';
    g.restore();

    // the lamps come on from the field upwards
    for (const x of lamps) {
      const row = (x.j - x.i) / n;
      const here = Math.max(0, Math.min(1, (up * 1.25 - row) * 5));
      if (here <= 0) continue;
      const inside = x.i >= i && x.j <= j;
      g.beginPath();
      g.arc(x.x, x.y, radius, 0, 7);
      if (x.sold) {
        g.fillStyle = WARM((0.1 + 0.84 * x.p ** 0.62 + (inside ? 0.14 : 0)) * here);
        g.fill();
      } else {
        g.strokeStyle = WARM(0.5 * here);
        g.lineWidth = 1;
        g.stroke();
      }
    }
    const glow = g.createRadialGradient(me.x, me.y, 0, me.x, me.y, radius * 9);
    glow.addColorStop(0, WARM(0.85 * up));
    glow.addColorStop(0.25, WARM(0.3 * up));
    glow.addColorStop(1, WARM(0));
    g.fillStyle = glow;
    g.fillRect(me.x - radius * 9, me.y - radius * 9, radius * 18, radius * 18);
    g.fillStyle = `oklch(0.995 0.015 95 / ${up})`;
    g.beginPath();
    g.arc(me.x, me.y, radius * 1.75, 0, 7);
    g.fill();

    // the two ends, under the field
    g.fillStyle = 'oklch(0.97 0.008 105)';
    g.font = `600 ${size.w < 700 ? 17 : 22}px "Big Shoulders Display", "Arial Narrow", sans-serif`;
    g.textBaseline = 'top';
    const text = rangeText(market.ladder, i, j);
    g.textAlign = 'center';
    const half = g.measureText(text).width / 2;
    g.fillText(text, Math.max(half, Math.min(size.w - half, (l + r) / 2)), base + 9);
  }, [geo, at, size, n, market.ladder]);

  useEffect(() => {
    if (!seen || !geo) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches || on.current === 1;
    if (still) {
      on.current = 1;
      draw();
      return;
    }
    let f = 0;
    const t0 = performance.now();
    const step = (t: number) => {
      const k = Math.min(1, (t - t0) / 1500);
      on.current = 1 - (1 - k) ** 3;
      draw();
      if (k < 1) f = requestAnimationFrame(step);
    };
    f = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(f);
      on.current = 1;
    };
  }, [seen, geo, draw]);

  const point = (e: React.PointerEvent | React.MouseEvent): RangeIdx | null => {
    if (!geo) return null;
    const b = box.current!.getBoundingClientRect();
    const [x, y] = [e.clientX - b.left, e.clientY - b.top];
    let best = null as null | { i: number; j: number };
    let d = (size.w / n) * 2.4;
    for (const p of geo.lamps) {
      const q = Math.hypot(p.x - x, (p.y - y) * 1.3);
      if (q < d) {
        d = q;
        best = p;
      }
    }
    return best ? [best.i, best.j] : null;
  };
  const move = (e: React.PointerEvent) => {
    const p = point(e);
    if (p && (p[0] !== at[0] || p[1] !== at[1])) setAt(p);
  };

  const price = rangePrice(probs, at[0], at[1]);
  const all = (n * (n + 1)) / 2;
  const text = rangeText(market.ladder, at[0], at[1]);
  const href = `/m/${market.slug}#r=${at[0]}-${at[1]}`;
  return (
    <section className="rig" id="rig" aria-labelledby="rigTitle">
      <div className="rig-say">
        <h2 id="rigTitle">
          <span className="fig">{all}</span> ranges. One&nbsp;pool.
        </h2>
        <p>Every lamp is a range of this question you can buy right now. The brighter it is, the likelier the crowd thinks it is. An order book would need a market for each one.</p>
      </div>
      <div className="rig-read" aria-live="polite">
        <p className="rig-q">{market.short}</p>
        <p className="rig-range fig">{text}</p>
        <p className="rig-price">{price.sold ? `${percent(price.chance)} chance, ${cents(price.price)} a share, pays ${times(price.multiple)}` : 'All but certain, so the pool does not sell it'}</p>
        <a className="buy rig-buy" href={href} onClick={(e) => { e.preventDefault(); router.push(href); }}>
          Buy {text}
        </a>
      </div>
      <div ref={box} className="rig-stage" onPointerMove={move} onPointerDown={move}>
        <canvas ref={canvas} aria-hidden="true" onClick={(e) => { if (matchMedia('(hover: hover)').matches && point(e)) router.push(href); }} />
      </div>
      <p className="rig-note">
        <span className="hover-only">Point at a lamp.</span>
        <span className="touch-only">Touch a lamp, and slide.</span> It lights its range on the field.
      </p>
    </section>
  );
}
