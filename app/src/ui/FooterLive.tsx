'use client';
import { useState } from 'react';
import { useAppConfig, usePoll } from '../hooks/index.ts';

export function CopyId({ id }: { id: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="copy"
      aria-label="Copy the program id"
      onClick={() => {
        void navigator.clipboard?.writeText(id).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1600);
        });
      }}
    >
      {done ? 'Copied' : 'Copy'}
    </button>
  );
}

interface Health {
  ok: boolean;
  markets?: { status: string; lastQuoteAgeSec: number | null }[];
}

/** Live from /api/health: are signed prices fresh on every open market? */
export function HealthLine() {
  const cfg = useAppConfig();
  const h = usePoll<Health>(async (signal) => (await fetch(`${cfg.apiBase}/api/health`, { signal, cache: 'no-store' })).json() as Promise<Health>, 20_000, []);
  const open = h.data?.markets?.filter((m) => m.status !== 'closed') ?? [];
  const fresh = open.filter((m) => m.status === 'ok');
  const oldest = Math.max(0, ...fresh.map((m) => m.lastQuoteAgeSec ?? 0));
  const paused = open.length - fresh.length;
  const text = h.error
    ? 'Price service: no answer'
    : !h.data
      ? 'Price service: checking'
      : fresh.length
        ? `Prices live on ${fresh.length} markets, none older than ${Math.max(1, Math.ceil(oldest))} s${paused ? `. ${paused} paused while the source’s prices settle` : ''}`
        : open.length
          ? 'Prices are paused'
          : 'Price service: up';
  return (
    <a href="/api/health" className="foot-health" target="_blank" rel="noreferrer">
      <span className={`lamp${h.error || (h.data && open.length && !fresh.length) ? '' : ' is-now'}`} aria-hidden="true" />
      {text}
    </a>
  );
}
