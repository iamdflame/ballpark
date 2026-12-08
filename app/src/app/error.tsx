'use client';

export default function PageError({ reset }: { error: Error; reset: () => void }) {
  return (
    <section className="hero lost" id="main">
      <h1 className="promise">The lights went out on this page.</h1>
      <p className="promise-sub">That one is on us. Your money and your ranges are on Solana, not on this page, and nothing was sent.</p>
      <button type="button" className="buy" onClick={reset}>
        Turn them back on
      </button>
    </section>
  );
}
