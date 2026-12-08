// The other markets as cards: the picture, the question, the crowd's curve and where the crowd is. Server-rendered.
import Link from 'next/link';
import { MiniField } from './MiniField.tsx';
import { Scoreboard } from './Scoreboard.tsx';
import { artForPage } from './editorial.ts';
import { type UiMarket, crowdSays, fieldMarket, likeliestRange } from './model.ts';
import { timeLeft, volume } from './numbers.ts';

/** `used` names pictures already on the page (the hero's), so no card repeats one. */
export function MarketCards({ markets, now, used = [] }: { markets: UiMarket[]; now: number; used?: string[] }) {
  const pictures = artForPage(markets.map((m) => m.art), used);
  return (
    <ul className="cards">
      {markets.map((m, k) => {
        const a = pictures[k];
        const c = crowdSays(m);
        const probs = m.probs;
        return (
          <li key={m.eventId} className="card">
            <Link className="card-hit" href={`/m/${m.slug}`}>
              <span className="card-art">
                {a ? <img src={a.src} alt={a.alt} width={840} height={472} loading="lazy" decoding="async" /> : <Scoreboard text={c.value} id={`sb-${m.slug}`} />}
              </span>
              <span className="card-q">{m.title}</span>
            </Link>
            {probs && (
              <div className="card-row">
                <MiniField market={fieldMarket(m, probs)} range={likeliestRange(probs)} />
                <p className="card-centre">
                  <span className="card-centre-k">The crowd says</span>
                  {c.how && <span className="about">{c.how}</span>}
                  <span className="fig">{c.value}</span>
                </p>
              </div>
            )}
            <p className="card-meta" suppressHydrationWarning>
              {m.sourceVolumeUsd !== null && `${volume(m.sourceVolumeUsd)} traded on Jupiter Prediction. `}
              Closes in {timeLeft(m.closeTs * 1000, now)}.
            </p>
          </li>
        );
      })}
    </ul>
  );
}
