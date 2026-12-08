// Every live question on one board: the question, the crowd's curve with its likeliest range lit, where the crowd is and
// what that range pays. The filter is plain CSS on radio buttons, so it works before any script has loaded.
import Link from 'next/link';
import { MiniField } from './MiniField.tsx';
import { type UiMarket, crowdSays, fieldMarket, likeliestRange, rangePrice } from './model.ts';
import { rangeText, timeLeft, times, volume } from './numbers.ts';

/** `words` sorts the source's "other" questions by what they are about. */
const KINDS: { id: string; label: string; kinds: string[]; words?: RegExp }[] = [
  { id: 'posts', label: 'Posts and views', kinds: ['posts'], words: /\bviews\b/i },
  { id: 'film', label: 'Film', kinds: ['box_office'] },
  { id: 'companies', label: 'Companies', kinds: ['market_cap'], words: /GPU|margin|organic sales|Waymo|net worth|GTA|be worth|copies/i },
  { id: 'crypto', label: 'Crypto', kinds: ['crypto_price'] },
  { id: 'economy', label: 'Economy', kinds: ['macro'], words: /S&P|Nikkei|yen|yield|inflation/i },
  { id: 'earth', label: 'Earth and space', kinds: ['weather'], words: /Starship|launch|earthquake/i },
  { id: 'world', label: 'World', kinds: [] },
];
const groupOf = (m: UiMarket): string => (KINDS.find((k) => m.kind !== 'macro' && k.words?.test(m.title)) ?? KINDS.find((k) => k.kinds.includes(m.kind)))?.id ?? (/net worth|How rich/i.test(m.title) ? 'companies' : 'world');

export function Board({ markets, now }: { markets: UiMarket[]; now: number }) {
  const shown = markets.filter((m) => m.probs);
  const groups = KINDS.map((k) => ({ ...k, count: shown.filter((m) => groupOf(m) === k.id).length })).filter((k) => k.count);
  return (
    <div className="board">
      <fieldset className="board-pick">
        <legend className="sr-only">Show</legend>
        <label>
          <input type="radio" name="kind" value="all" defaultChecked />
          Everything <span>{shown.length}</span>
        </label>
        {groups.map((g) => (
          <label key={g.id}>
            <input type="radio" name="kind" value={g.id} />
            {g.label} <span>{g.count}</span>
          </label>
        ))}
      </fieldset>
      <ul className="board-rows">
        {shown.map((m) => {
          const probs = m.probs!;
          const range = likeliestRange(probs);
          const c = crowdSays(m);
          const p = rangePrice(probs, range[0], range[1]);
          return (
            <li key={m.eventId} data-kind={groupOf(m)}>
              <Link href={`/m/${m.slug}`}>
                <span className="board-q">
                  <span className="board-title">{m.title}</span>
                  <span className="board-when" suppressHydrationWarning>
                    Closes in {timeLeft(m.closeTs * 1000, now)}.{m.sourceVolumeUsd ? ` ${volume(m.sourceVolumeUsd)} traded on Jupiter Prediction.` : ''}
                  </span>
                </span>
                <MiniField market={fieldMarket(m, probs)} range={range} width={340} height={72} />
                <span className="board-fig">
                  <span className="board-k">The crowd says {c.how}</span>
                  <span className="fig">{c.value}</span>
                </span>
                <span className="board-fig is-pay">
                  <span className="board-k">{rangeText(m.ladder, range[0], range[1])} pays</span>
                  <span className="fig">{times(p.multiple)}</span>
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
