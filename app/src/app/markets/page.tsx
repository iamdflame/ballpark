import type { Metadata } from 'next';
import { loadBoard } from '@/server/markets';
import { Board } from '@/ui/Board';

export const metadata: Metadata = { title: 'All markets', description: 'Every live number on Ballpark: posts, films, crypto, the economy, the earth and the world, each with the crowd’s curve right now.' };
export const revalidate = 20;

export default async function Markets() {
  const { markets, at } = await loadBoard();
  const trading = markets.filter((m) => m.market).length;
  return (
    <section className="hero board-page" id="main">
      <div className="board-head">
        <h1 className="promise">Every number on the board.</h1>
        <p className="promise-sub">
          {markets.length} live questions. Each curve is what the crowd believes right now, with its likeliest range in the light.{trading && trading < markets.length ? ` ${trading} have a pool you can trade with today, and they come first.` : ''}
        </p>
      </div>
      <Board markets={markets} now={at} />
    </section>
  );
}
