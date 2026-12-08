'use client';
// The stand at night: one seat for every person in our Polymarket sample, and a light on for each one who built a range
// by hand. The counts are the published ones (README, "One trader in five builds a range by hand"); which seats are lit
// is a fixed shuffle. On a phone one seat stands for five people, and the caption says so.
import { useEffect, useRef, useState } from 'react';
import { useSeen } from './useSeen.ts';

const PEOPLE = 20_411;
const BY_HAND = 4_321;

/** A small seeded generator, so the same seats are lit on every visit. */
function seeded(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function Crowd() {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const near = useSeen(box, '700px 0px 700px 0px'); // twenty thousand seats are drawn when someone is on their way
  const seen = useSeen(box);
  const [each, setEach] = useState(1);

  useEffect(() => {
    const host = box.current;
    const el = canvas.current;
    if (!near || !host || !el) return;
    let frame = 0;
    let done = false;
    const paint = () => {
      const [w, h] = [host.clientWidth, host.clientHeight];
      if (!w) return;
      const per = w < 700 ? 5 : 1;
      setEach(per);
      const total = Math.round(PEOPLE / per);
      const lit = Math.round(BY_HAND / per);
      const dpr = Math.min(3, window.devicePixelRatio || 1);
      el.width = Math.round(w * dpr);
      el.height = Math.round(h * dpr);
      const g = el.getContext('2d')!;
      g.scale(dpr, dpr);
      // curved rows, closer together and smaller towards the back
      const rows = w < 700 ? 34 : 52;
      const rnd = seeded(465);
      const weight = Array.from({ length: rows }, (_, r) => 1.28 - 0.56 * (r / (rows - 1)));
      const sum = weight.reduce((a, b) => a + b, 0);
      const seats: { x: number; y: number; s: number; d: number; on: number }[] = [];
      let left = total;
      const gapSum = weight.reduce((a, _, r) => a + 0.6 + (0.9 * r) / rows, 0);
      let y = h * 0.06;
      for (let r = 0; r < rows; r++) {
        const count = r === rows - 1 ? left : Math.min(left, Math.round((total * weight[r]!) / sum));
        left -= count;
        y += ((h * 0.74) / gapSum) * (0.6 + (0.9 * r) / rows);
        for (let k = 0; k < count; k++) {
          const u = (k + 0.5 + (rnd() - 0.5) * 0.5) / count;
          const bend = (u - 0.5) ** 2 * 4;
          seats.push({ x: u * w, y: y - bend * h * 0.17 + h * 0.14 + (rnd() - 0.5) * 1.6, s: 0.62 + (0.62 * r) / rows, d: Math.abs(u - 0.5) * 2 + rnd() * 0.35, on: rnd() });
        }
      }
      // exactly `lit` seats are lit: the ones with the smallest draws
      const limit = [...seats].sort((a, b) => a.on - b.on)[lit - 1]!.on;
      const size = w < 700 ? 1.25 : 1.12;
      g.fillStyle = 'oklch(0.6 0.03 150 / .34)';
      for (const p of seats) {
        if (p.on <= limit) continue;
        g.beginPath();
        g.arc(p.x, p.y, p.s * size * 0.92, 0, 7);
        g.fill();
      }
      const base = g.getImageData(0, 0, el.width, el.height);
      const lights = seats.filter((p) => p.on <= limit);
      const show = (k: number) => {
        g.putImageData(base, 0, 0);
        for (const p of lights) {
          const a = Math.max(0, Math.min(1, (k * 1.5 - p.d) * 4));
          if (!a) continue;
          g.fillStyle = `oklch(0.93 0.08 88 / ${0.13 * a})`;
          g.beginPath();
          g.arc(p.x, p.y, p.s * size * 3.6, 0, 7);
          g.fill();
          g.fillStyle = `oklch(0.975 0.045 92 / ${(0.62 + 0.38 * (p.on / limit)) * a})`;
          g.beginPath();
          g.arc(p.x, p.y, p.s * size * 1.25, 0, 7);
          g.fill();
        }
      };
      if (!seen) return show(0);
      if (done || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return show(1);
      const t0 = performance.now();
      const step = (t: number) => {
        const k = Math.min(1, (t - t0) / 2200);
        show(k);
        if (k < 1) frame = requestAnimationFrame(step);
        else done = true;
      };
      frame = requestAnimationFrame(step);
    };
    const o = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      paint();
    });
    o.observe(host);
    return () => {
      o.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [near, seen]);

  return (
    <figure className="crowd">
      <div ref={box} className="crowd-stage">
        <canvas ref={canvas} role="img" aria-label={`A dark stand with a seat for each of ${PEOPLE.toLocaleString('en-US')} buyers; ${BY_HAND.toLocaleString('en-US')} of them, one in five, have a light on.`} />
      </div>
      <figcaption>
        {each === 1 ? 'Each seat is one buyer' : 'Each seat is five buyers'} on 17 number questions at Polymarket. The lights are the {BY_HAND.toLocaleString('en-US')} who bought two to four neighbouring brackets within ten minutes.
      </figcaption>
    </figure>
  );
}
