// Ballpark's words and picture for each source question. The source writes for an order book ("Elon Musk # tweets
// December 8 - December 15, 2026?"); a person asks "How many times will Elon Musk post on X, Dec 8 – 15?". Weekly and
// daily series are matched by their pattern, so next week's ladder reads right without an edit. A question that matches
// nothing keeps the source's own words.

export interface Story {
  /** The address: /m/<slug>. */
  slug: string;
  title: string;
  /** The question as a name, for tight places: "Elon Musk posts, Dec 8–15". */
  short: string;
  /** What is counted, after the range: "280–339 posts". Empty when the unit says it ($, %, °C). */
  noun: string;
  /** The word at the end of the chart's axis. */
  axis: string;
  art: ArtId;
}

export type ArtId =
  | 'posts' | 'board' | 'stands' | 'boxoffice' | 'boxoffice2' | 'dune' | 'launch' | 'lights' | 'runway'
  | 'bitcoin' | 'prices' | 'quakes' | 'earnings' | 'eggs' | 'weather' | 'rates';

/** Each picture's file in /public/art, and what it shows. A picture that has no file yet falls back to the floodlights. */
export const ART: Partial<Record<ArtId, { src: string; hero?: string; alt: string }>> = {
  posts: { src: '/art/art-posts.webp', hero: '/art/art-posts-hero.webp', alt: 'A phone glowing with notifications on an empty bleacher at night' },
  board: { src: '/art/art-elon-dec4-11.webp', alt: 'A bulb scoreboard glowing through the haze above a dark stand' },
  stands: { src: '/art/art-trump-dec8-15.webp', alt: 'A dark stand at night, dotted with the light of hundreds of phones' },
  boxoffice: { src: '/art/art-boxoffice.webp', alt: 'A striped popcorn bucket and two ticket stubs on a stadium seat at night' },
  dune: { src: '/art/art-dune.webp', alt: 'A moonlit sand dune ridge at night' },
  launch: { src: '/art/art-launch.webp', alt: 'A steel rocket on a floodlit launch pad at night' },
  lights: { src: '/art/art-lights.webp', alt: 'Floodlights glowing through night haze' },
  runway: { src: '/art/art-deportations-2026.webp', alt: 'Distant lights over wet ground at night' },
};
export type Art = { src: string; hero?: string; alt: string };
export const artFor = (id: ArtId): Art => ART[id] ?? ART.lights!;

/** Pictures for a page of markets: each its own when it has one, and never the same picture twice. */
export function artForPage(ids: readonly ArtId[], used: readonly string[] = []): Art[] {
  const taken = new Set(used);
  const own = ids.map((id) => ART[id]);
  for (const a of own) if (a) taken.add(a.src);
  const spare = (['board', 'stands', 'runway', 'lights'] as const).map((id) => ART[id]!);
  const seen = new Set(used);
  return own.map((a) => {
    const pick = a && !seen.has(a.src) ? a : (spare.find((s) => !taken.has(s.src) && !seen.has(s.src)) ?? a ?? ART.lights!);
    seen.add(pick.src);
    return pick;
  });
}

const MONTHS: Record<string, string> = {
  january: 'Jan', february: 'Feb', march: 'Mar', april: 'Apr', may: 'May', june: 'Jun',
  july: 'Jul', august: 'Aug', september: 'Sep', october: 'Oct', november: 'Nov', december: 'Dec',
};
const mon = (m: string): string => MONTHS[m.toLowerCase()] ?? m;
const cap = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

/** "December 8 - December 15" as "Dec 8 – 15"; across months, "Dec 28 – Jan 4". */
function span(m1: string, d1: string, m2: string, d2: string): { long: string; tight: string; slug: string } {
  const a = mon(m1);
  const b = mon(m2);
  const same = a === b;
  return {
    long: `${a} ${d1} – ${same ? '' : `${b} `}${d2}`,
    tight: `${a} ${d1}–${same ? '' : `${b} `}${d2}`,
    slug: `${a}-${d1}-${same ? '' : `${b}-`}${d2}`.toLowerCase(),
  };
}

export const slugify = (s: string): string =>
  s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/['’"“”]/g, '').replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64).replace(/-+$/, '');

type Rule = [RegExp, (m: RegExpMatchArray) => Story];

const RULES: Rule[] = [
  [/^Elon Musk # tweets (\w+) (\d+) - (\w+) (\d+), \d{4}\?$/i, (m) => {
    const s = span(m[1]!, m[2]!, m[3]!, m[4]!);
    return { slug: `elon-posts-${s.slug}`, title: `How many times will Elon Musk post on X, ${s.long}?`, short: `Elon Musk posts, ${s.tight}`, noun: 'posts', axis: 'posts', art: 'posts' };
  }],
  [/^Donald Trump # Truth Social posts (\w+) (\d+) - (\w+) (\d+), \d{4}\?$/i, (m) => {
    const s = span(m[1]!, m[2]!, m[3]!, m[4]!);
    return { slug: `trump-posts-${s.slug}`, title: `How many times will Donald Trump post on Truth Social, ${s.long}?`, short: `Trump posts, ${s.tight}`, noun: 'posts', axis: 'posts', art: 'stands' };
  }],
  [/^["“](.+?)["”] Opening Weekend Box Office( \(Higher Brackets\))?$/i, (m) => ({
    slug: `${slugify(m[1]!)}-opening${m[2] ? '-higher' : ''}`, title: `How much will ${m[1]} make on its opening weekend?`, short: `${m[1]} opening weekend`, noun: '', axis: 'opening weekend', art: /dune/i.test(m[1]!) ? 'dune' : 'boxoffice',
  })],
  [/^["“](.+?)["”] (\d+)-day Opening/i, (m) => ({
    slug: `${slugify(m[1]!)}-opening`, title: `How much will ${m[1]} make in its first ${m[2]} days?`, short: `${m[1]}, first ${m[2]} days`, noun: '', axis: `first ${m[2]} days`, art: 'boxoffice2',
  })],
  [/^["“](.+?)["”] total domestic gross by (\w+) (\d+)\?$/i, (m) => ({
    slug: `${slugify(m[1]!)}-gross-${mon(m[2]!).toLowerCase()}-${m[3]}`, title: `How much will ${m[1]} have made in the US by ${mon(m[2]!)} ${m[3]}?`, short: `${m[1]}, US gross by ${mon(m[2]!)} ${m[3]}`, noun: '', axis: 'US box office', art: 'boxoffice2',
  })],
  [/^(Bitcoin|Ethereum|Solana|XRP) price on (\w+) (\d+)\?$/i, (m) => ({
    slug: `${m[1]!.toLowerCase()}-${mon(m[2]!).toLowerCase()}-${m[3]}`, title: `What will ${m[1]} cost on ${mon(m[2]!)} ${m[3]}?`, short: `${m[1]}, ${mon(m[2]!)} ${m[3]}`, noun: '', axis: `${m[1]} price`, art: 'bitcoin',
  })],
  [/^University of Michigan Consumer Sentiment - (\w+) (\d{4})$/i, (m) => ({
    slug: `consumer-sentiment-${mon(m[1]!).toLowerCase()}`, title: `What will US consumer sentiment be in ${cap(m[1]!)}?`, short: `US consumer sentiment, ${mon(m[1]!)}`, noun: '', axis: 'Michigan index', art: 'prices',
  })],
  [/^Core (PCE|CPI) (YoY|MoM) - (\w+) (\d{4})$/i, (m) => {
    const year = m[2]!.toLowerCase() === 'yoy';
    return { slug: `core-${m[1]!.toLowerCase()}-${year ? 'yearly' : 'monthly'}-${mon(m[3]!).toLowerCase()}`, title: `What will US core inflation (${m[1]!.toUpperCase()}) be for ${cap(m[3]!)}, ${year ? 'year on year' : 'month on month'}?`, short: `US core ${m[1]!.toUpperCase()}, ${mon(m[3]!)}`, noun: '', axis: `core ${m[1]!.toUpperCase()}`, art: 'prices' };
  }],
  [/^(\w+) Inflation US - (Annual|Monthly)$/i, (m) => ({
    slug: `us-inflation-${m[2]!.toLowerCase()}-${mon(m[1]!).toLowerCase()}`, title: `What will US inflation be for ${cap(m[1]!)}, ${/annual/i.test(m[2]!) ? 'year on year' : 'month on month'}?`, short: `US inflation, ${mon(m[1]!)}`, noun: '', axis: 'CPI', art: 'prices',
  })],
  [/^Dozen eggs price in (\w+)\?$/i, (m) => ({
    slug: `eggs-${mon(m[1]!).toLowerCase()}`, title: `What did a dozen eggs cost in the US in ${cap(m[1]!)}?`, short: `A dozen eggs, ${mon(m[1]!)}`, noun: '', axis: 'a dozen eggs', art: 'eggs',
  })],
  [/^How many ([\d.]+) or above earthquakes worldwide (\w+) (\d+) - (\w+) (\d+)\?$/i, (m) => {
    const s = span(m[2]!, m[3]!, m[4]!, m[5]!);
    return { slug: `earthquakes-${s.slug}`, title: `How many earthquakes of ${m[1]} or above will hit worldwide, ${s.long}?`, short: `Earthquakes of ${m[1]}+, ${s.tight}`, noun: 'earthquakes', axis: 'earthquakes', art: 'quakes' };
  }],
  [/^(.+?) (Q\d) adjusted gross margin\?$/i, (m) => ({
    slug: `${slugify(m[1]!)}-margin-${m[2]!.toLowerCase()}`, title: `What will ${m[1]}'s adjusted gross margin be in ${m[2]}?`, short: `${m[1]} gross margin, ${m[2]}`, noun: '', axis: 'gross margin', art: 'earnings',
  })],
  [/^(.+?) (Q\d) organic net sales growth\?$/i, (m) => ({
    slug: `${slugify(m[1]!)}-sales-${m[2]!.toLowerCase()}`, title: `How much will ${m[1]}${/s$/i.test(m[1]!) ? "'" : "'s"} organic sales grow in ${m[2]}?`, short: `${m[1]} organic sales, ${m[2]}`, noun: '', axis: 'sales growth', art: 'earnings',
  })],
  [/^What will the Fed rate be at the end of (\d{4})\?$/i, (m) => ({
    slug: `fed-rate-end-${m[1]}`, title: `Where will the Fed rate be at the end of ${m[1]}?`, short: `Fed rate, end of ${m[1]}`, noun: '', axis: 'Fed rate', art: 'rates',
  })],
  [/^Highest temperature in (.+?)(?: \((.+?)\))? on (\w+) (\d+)\?$/i, (m) => ({
    slug: `heat-${slugify(m[1]!)}-${mon(m[3]!).toLowerCase()}-${m[4]}`, title: `How hot will it get in ${m[1]} on ${mon(m[3]!)} ${m[4]}?`, short: `${m[1]} high, ${mon(m[3]!)} ${m[4]}`, noun: '', axis: 'high for the day', art: 'weather',
  })],
  [/Starship.*(\d{4})/i, (m) => ({
    slug: `starship-launches-${m[1]}`, title: `How many Starship launches will reach space in ${m[1]}?`, short: `Starship launches, ${m[1]}`, noun: 'launches', axis: 'launches', art: 'launch',
  })],
];

/** The source's question in Ballpark's words. */
export function story(q: { eventId: string; title: string; unit: string | null }): Story {
  const t = q.title.trim();
  for (const [re, make] of RULES) {
    const m = t.match(re);
    if (m) return make(m);
  }
  const noun = q.unit && /^[a-z]/i.test(q.unit) && !['USD', 'GBP', 'EUR'].includes(q.unit) ? q.unit.toLowerCase() : '';
  return { slug: slugify(t) || q.eventId.toLowerCase(), title: t, short: t.replace(/\?$/, ''), noun, axis: noun, art: 'lights' };
}
