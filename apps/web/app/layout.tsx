import type { ReactNode } from 'react';
import './globals.css';

export const metadata = { title: 'eBay Management Platform' };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="topbar">
          <a href="/" className="brand">
            eBay Management Platform
          </a>
          <nav>
            <a href="/">Dashboard</a>
            <a href="/settings">Settings</a>
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
