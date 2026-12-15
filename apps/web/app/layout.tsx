import type { ReactNode } from 'react';
import './globals.css';

export const metadata = { title: 'eBay Management Platform' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <strong>eBay Management Platform</strong>
          <span className="muted">Phase 0</span>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
