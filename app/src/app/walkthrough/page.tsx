import type { Metadata } from 'next';
import { REPO } from '@/ui/Footer';

export const metadata: Metadata = { title: 'How Ballpark is built', description: 'The code behind one trade: the signed price, the range’s cost, the vault check, the last look, and settlement from Jupiter’s own results.' };

export default function Walkthrough() {
  return (
    <section className="hero pitch" id="main">
      <h1 className="promise">How Ballpark is built.</h1>
      {/* the words are on screen too, so it works with the sound off */}
      <video controls playsInline preload="metadata" poster="/video/code-poster.jpg" width={1920} height={1080}>
        <source src="/video/ballpark-code.mp4" type="video/mp4" />
        <a href="/video/ballpark-code.mp4">Download the film</a>
      </video>
      <p className="promise-sub">Every line on screen is in the repository, at the file and line shown.</p>
      <a href={REPO} className="buy" target="_blank" rel="noreferrer">
        Read the code
      </a>
    </section>
  );
}
