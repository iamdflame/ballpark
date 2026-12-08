'use client';
// A figure whose digits turn in place when it changes (the design's BP.roll). The server sends plain text; after that
// the element's contents belong to `roll`, and React only passes the new text in.
import { useEffect, useLayoutEffect, useRef } from 'react';
import { BP } from '../field/bp-core.js';

const useIsoLayout = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export function Roll({ text, className = 'fig' }: { text: string; className?: string }) {
  const el = useRef<HTMLSpanElement>(null);
  const first = useRef(text);
  useIsoLayout(() => {
    if (el.current) BP.roll(el.current, text);
  }, [text]);
  return (
    // the turning digits are a picture of the figure; its text is the label `roll` keeps up to date
    <span ref={el} className={className} role="img" aria-label={first.current} suppressHydrationWarning>
      {first.current}
    </span>
  );
}
