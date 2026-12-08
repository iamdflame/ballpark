import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import '../styles/floodlight.css';
import '../styles/app.css';
import '../styles/pages.css';
import '../styles/home.css';
import { Footer } from '../ui/Footer.tsx';
import { PlayProvider } from '../ui/PlayMoney.tsx';
import { Nav } from '../ui/Shell.tsx';
import { TradeProvider } from '../ui/trade.tsx';
import { WalletUiProvider } from '../ui/wallet.tsx';
import { Providers } from '../wallet/Providers.tsx';

const SITE = process.env.NEXT_PUBLIC_SITE_URL ?? 'https://ballpark-ecru.vercel.app';
const WHAT = 'A market for numbers on Solana. Pick any range of a number, buy it in one trade at one price, and get paid if the number lands in your range.';

export const metadata: Metadata = {
  metadataBase: new URL(SITE),
  title: { default: 'Ballpark · Bet on the number, not yes or no', template: '%s · Ballpark' },
  description: WHAT,
  applicationName: 'Ballpark',
  openGraph: { title: 'Bet on the number, not yes or no', description: WHAT, siteName: 'Ballpark', type: 'website', url: SITE },
  twitter: { card: 'summary_large_image', title: 'Bet on the number, not yes or no', description: WHAT },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover', themeColor: '#0b1612', colorScheme: 'dark' };

/** Remembers a press on Buy that comes before the page's own code does, so a slow phone never swallows one. */
const EARLY = "addEventListener('click',function(e){var b=e.target.closest&&e.target.closest('[data-early]');if(b&&window.bpEarly!==null){window.bpEarly=b.getAttribute('data-early')}},true)";

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <script dangerouslySetInnerHTML={{ __html: EARLY }} />
        <link rel="preload" as="font" type="font/woff2" href="/fonts/instrument-sans-latin.woff2" crossOrigin="anonymous" />
        <link rel="preload" as="font" type="font/woff2" href="/fonts/big-shoulders-display-latin.woff2" crossOrigin="anonymous" />
      </head>
      <body>
        <a className="skip" href="#main">
          Skip to the market
        </a>
        <div className="sky" aria-hidden="true">
          <picture>
            <source media="(max-width: 699px)" srcSet="/art/sky-phone.webp" />
            <img src="/art/sky-1440.webp" srcSet="/art/sky-1440.webp 1440w, /art/sky.webp 2880w" sizes="100vw" alt="" width={2880} height={1222} decoding="async" fetchPriority="high" />
          </picture>
        </div>
        <Providers>
          <PlayProvider>
            <WalletUiProvider>
              <TradeProvider>
                <Nav />
                <main id="top">{children}</main>
                <Footer />
              </TradeProvider>
            </WalletUiProvider>
          </PlayProvider>
        </Providers>
      </body>
    </html>
  );
}
