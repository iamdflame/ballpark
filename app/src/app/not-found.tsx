import Link from 'next/link';

export default function NotFound() {
  return (
    <section className="hero lost" id="main">
      <h1 className="promise">That page isn&rsquo;t even in the ballpark.</h1>
      <p className="promise-sub">The market may have closed, or the address has a slip in it. Everything that is open is on the first page.</p>
      <Link href="/" className="buy">
        See the live markets
      </Link>
    </section>
  );
}
