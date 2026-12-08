// The markets a screen is rendered with, read in-process from the same handlers as /api/markets. Ballpark's own markets
// come first. Until there are enough of them, real ladders that Ballpark will list next fill the page with their live
// curves; they have no pool yet, so the screens show them without a working Buy and say why.
import { type ApiMarket, type UiMarket, toUiMarket, withUniqueSlugs } from '../ui/model.ts';
import { openQuestions, priceApi } from './service.ts';

/** The ladders Ballpark lists first, in the order the home page shows them. */
export const FEATURED = [
  'POLY-1509647', // Elon Musk posts, Dec 8–15
  'POLY-800884', // Nvidia's value, end of 2026
  'POLY-1285841', // Avengers: Doomsday opening weekend
  'POLY-1523639', // Bitcoin, Dec 14
  'POLY-1509645', // Trump posts, Dec 8–15
  'POLY-1418268', // GTA VI copies sold, before 2027
  'POLY-102763', // Starship launches, 2026
  'POLY-1304255', // OpenAI's value, end of 2026
  'POLY-1526684', // Elon Musk posts, Dec 11–18
  'POLY-1304252', // SpaceX's value, end of 2026
  'POLY-688041', // the rental price of an H100, end of 2026
  'POLY-1376034', // US inflation, November
  'POLY-148015', // S&P 500, end of 2026
  'POLY-1498304', // MrBeast Gaming's next video
  'POLY-1464214', // The Hunger Games, US gross by Dec 31
  'POLY-1523163', // Santa's gifts, 2026
  'POLY-1488809', // Elon Musk's net worth, Dec 31
  'POLY-638395', // Waymo cities, Dec 31
  'POLY-1460891', // US consumer sentiment, December
  'POLY-800948', // Apple's value, end of 2026
] as const;

/** Shown only when every bracket's chance is within 1.5 points of the source's own price. */
const GAP_LIMIT = 0.015;
/** A question whose answer is already all but known is not worth a place on the page. */
const DECIDED = 0.95;
const MIN_OPEN = 6;
const HOUR = 3_600;

const worthShowing = (m: UiMarket): boolean => m.probs !== null && m.gap !== null && m.gap <= GAP_LIMIT && Math.max(...m.probs) < DECIDED * 1e6;

async function read(params: Record<string, string>): Promise<UiMarket[]> {
  const r = await priceApi().api.markets(new URLSearchParams(params));
  return ((r.body as { markets?: ApiMarket[] }).markets ?? []).map(toUiMarket);
}

export interface MarketList {
  /** Open and upcoming markets, the hero first. */
  markets: UiMarket[];
  /** Ballpark markets past their close: waiting for a result, settled or void. */
  closed: UiMarket[];
  at: number;
}

/** Every market the site knows, for the home page and for /m/<slug>. Never throws: a dead source gives an empty list. */
export async function loadMarkets(): Promise<MarketList> {
  const at = Date.now();
  const now = at / 1000;
  const listed = await read({ scope: 'listed' }).catch(() => [] as UiMarket[]);
  const open = listed.filter((m) => m.closeTs > now);
  const closed = listed.filter((m) => m.closeTs <= now);
  let upcoming: UiMarket[] = [];
  if (open.length < MIN_OPEN) {
    const have = new Set(listed.map((m) => m.eventId));
    upcoming = (await read({ scope: 'catalogue', events: FEATURED.join(','), limit: String(FEATURED.length) }).catch(() => [] as UiMarket[]))
      .filter((m) => !have.has(m.eventId) && m.closeTs - now > HOUR && worthShowing(m))
      .map((m) => ({ ...m, market: null }));
  }
  const order = (m: UiMarket): number => { const i = (FEATURED as readonly string[]).indexOf(m.eventId); return i < 0 ? FEATURED.length : i; };
  // where one bracket holds most of the crowd there is little left to say, so those come last
  const dull = (m: UiMarket): number => (m.probs && Math.max(...m.probs) < 700_000 ? 0 : 1);
  const all = withUniqueSlugs([...open.sort((a, b) => dull(a) - dull(b) || order(a) - order(b) || (b.sourceVolumeUsd ?? 0) - (a.sourceVolumeUsd ?? 0)), ...upcoming, ...closed]);
  return { markets: all.filter((m) => m.closeTs > now), closed: all.filter((m) => m.closeTs <= now), at };
}

/** Enough pools to fill a board: past this, only questions that can be traded are on it. */
const FULL_BOARD = 20;

/** The whole board: Ballpark's own markets and, while there are few, the number questions at the source it would list next. */
export async function loadBoard(): Promise<MarketList> {
  const list = await loadMarkets();
  if (list.markets.filter((m) => m.market).length >= FULL_BOARD) return list;
  const now = list.at / 1000;
  const have = new Set([...list.markets, ...list.closed].map((m) => m.eventId));
  const ids = openQuestions(now + HOUR).filter((id) => !have.has(id));
  const rest = ids.length ? (await read({ scope: 'catalogue', events: ids.join(','), limit: String(ids.length) }).catch(() => [] as UiMarket[])).filter((m) => worthShowing(m)).map((m) => ({ ...m, market: null })) : [];
  const all = withUniqueSlugs([...list.markets, ...rest, ...list.closed]);
  return { markets: all.filter((m) => m.closeTs > now), closed: all.filter((m) => m.closeTs <= now), at: list.at };
}

export async function loadMarket(slug: string): Promise<{ market: UiMarket | null; others: UiMarket[]; at: number }> {
  let { markets, closed, at } = await loadMarkets();
  if (![...markets, ...closed].some((m) => m.slug === slug)) ({ markets, closed, at } = await loadBoard());
  const market = [...markets, ...closed].find((m) => m.slug === slug) ?? null;
  return { market, others: markets.filter((m) => m.slug !== slug), at };
}
