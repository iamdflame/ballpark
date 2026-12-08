import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Ballpark in two minutes', description: 'What Ballpark is, filmed on the real product: pick a range, buy it in one trade, and get paid if the number lands there.' };

export default function Pitch() {
  return (
    <section className="hero pitch" id="main">
      <h1 className="promise">Ballpark in two minutes.</h1>
      {/* the words are on screen too, so it works with the sound off */}
      <video controls playsInline preload="metadata" poster="/video/film-still.jpg" width={1920} height={1080}>
        <source src="/video/ballpark-pitch.mp4" type="video/mp4" />
        <a href="/video/ballpark-pitch.mp4">Download the film</a>
      </video>
      <p className="promise-sub">Filmed on the real product, trading against the real program.</p>
      <Link href="/" className="buy">
        Try it yourself
      </Link>
    </section>
  );
}
