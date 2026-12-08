import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { cache } from 'react';
import { loadMarket } from '@/server/markets';
import { MarketCards } from '@/ui/MarketCards';
import { MarketScreen } from '@/ui/MarketScreen';
import { art, crowdSays } from '@/ui/model';

// Built the first time someone opens a market, then refreshed in the background.
export const revalidate = 10;
export const generateStaticParams = (): { slug: string }[] => [];

const load = cache(loadMarket);
type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { market } = await load((await params).slug);
  if (!market) return { title: 'No such market' };
  const c = crowdSays(market);
  const description = `${c.value ? `The crowd says ${c.how ? `${c.how} ` : ''}${c.value}${market.noun ? ` ${market.noun}` : ''}. ` : ''}Pick any range, buy it in one trade, and get paid if it lands there.`;
  return { title: market.title, description, openGraph: { title: market.title, description } };
}

export default async function MarketPage({ params }: Props) {
  const { market, others, at } = await load((await params).slug);
  if (!market) notFound();
  return (
    <>
      <MarketScreen key={market.slug} market={market} />
      {others.length > 0 && (
        <section className="markets mk-others" aria-labelledby="mkOthers">
          <div className="sec-head">
            <h2 id="mkOthers">More live markets</h2>
          </div>
          <MarketCards markets={others.slice(0, 3)} now={at} used={[art(market).src]} />
        </section>
      )}
    </>
  );
}
