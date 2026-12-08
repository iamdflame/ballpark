'use client';
import { type RefObject, useEffect, useState } from 'react';

/** True once the element has come into view; it never goes back. */
export function useSeen(ref: RefObject<Element | null>, margin = '0px 0px -22% 0px'): boolean {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !ref.current) return;
    if (typeof IntersectionObserver === 'undefined') return setSeen(true);
    const o = new IntersectionObserver((e) => e.some((x) => x.isIntersecting) && setSeen(true), { rootMargin: margin });
    o.observe(ref.current);
    return () => o.disconnect();
  }, [ref, seen, margin]);
  return seen;
}
