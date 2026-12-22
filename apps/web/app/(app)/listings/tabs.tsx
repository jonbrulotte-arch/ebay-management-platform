import Link from 'next/link';
import { cn } from '@/lib/utils';

const TABS = [
  { href: '/listings', label: 'Problems' },
  { href: '/listings/performance', label: 'Performance' },
  { href: '/listings/discontinued', label: 'Discontinued' },
  { href: '/listings/updates', label: 'Updates' },
  { href: '/listings/refresh', label: 'Refresh' },
];

/** The Listings section's tabs. */
export function ListingsTabs({ active }: { active: string }) {
  return (
    <nav className="flex gap-2">
      {TABS.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          className={cn(
            'rounded-md px-3 py-1.5 text-sm font-medium',
            t.href === active ? 'bg-blue-600 text-white' : 'text-gray-700 hover:bg-gray-100',
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
