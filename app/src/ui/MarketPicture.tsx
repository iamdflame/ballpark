// A question's picture: its own when it has one, and otherwise the scoreboard with the crowd's number.
import { ART } from './editorial.ts';
import { type UiMarket, crowdSays } from './model.ts';
import { Scoreboard } from './Scoreboard.tsx';

/** `market` is null for a market the site no longer knows: the runway lights, which belong to no question. */
export function MarketPicture({ market, at, hero = false, width, height }: { market: UiMarket | null; /** Where it stands on the page, so ids stay unique. */ at: string; hero?: boolean; width: number; height: number }) {
  const a = market ? ART[market.art] : ART.runway;
  if (a) return <img src={hero ? (a.hero ?? a.src) : a.src} alt={a.alt} width={width} height={height} decoding="async" />;
  return <Scoreboard text={crowdSays(market!).value} id={`${at}-${market!.slug}`} />;
}
