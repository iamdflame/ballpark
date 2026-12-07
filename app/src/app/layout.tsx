import type { ReactNode } from 'react';

// The document shell. The chosen design direction supplies the fonts, tokens and every visible element.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
