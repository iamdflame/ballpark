// The markets a screen is rendered with, read in-process from the same handlers as /api/markets. Ballpark's own markets
// come first. Until there are enough of them, real ladders that Ballpark will list next fill the page with their live
// curves; they have no pool yet, so the screens show them without a working Buy and say why.
import { type ApiMarket, type UiMarket, toUiMarket, withUniqueSlugs } from '../ui/model.ts';
import { openQuestions, priceApi } from './service.ts';

/** The ladders Ballpark lists first, in the order the home page shows them. */
export const FEATURED = [
  'POLY-1509647', // Elon Musk posts, Dec 8–15
  'POLY-1512237', // Bitcoin, Dec 12
  'POLY-1285841', // Avengers: Doomsday opening weekend
  'POLY-1460891', // US consumer sentiment, December
  'POLY-1509645', // Trump posts, Dec 8–15
  'POLY-1506513', // Earthquakes of 5.5+, Dec 7–13
  'POLY-1376034', // US inflation, November
  'POLY-1487974', // Elon Musk posts, Dec 4–11
  'POLY-1460858', // US core PCE, November
  'POLY-1194192', // Micron gross margin, Q1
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
  const all = withUniqueSlugs([...open.sort((a, b) => order(a) - order(b)), ...upcoming, ...closed]);
  return { markets: all.filter((m) => m.closeTs > now), closed: all.filter((m) => m.closeTs <= now), at };
}

/** The whole board: Ballpark's own markets, then every other number question on Jupiter Prediction worth showing. */
export async function loadBoard(): Promise<MarketList> {
  const list = await loadMarkets();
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
