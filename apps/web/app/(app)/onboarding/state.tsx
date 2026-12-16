import type { ListingState, Problem } from '@emp/onboarding';
import { Badge, type BadgeProps } from '@/components/ui/badge';

export const STATE_LABEL: Record<ListingState, string> = {
  error: 'Needs attention',
  ready: 'Ready',
  held: 'On hold',
  publishing: 'Publishing',
  failed: 'eBay rejected',
  published: 'Salsify update pending',
  live: 'Live',
};

const VARIANT: Record<ListingState, BadgeProps['variant']> = {
  error: 'destructive',
  ready: 'default',
  held: 'secondary',
  publishing: 'warning',
  failed: 'destructive',
  published: 'warning',
  live: 'success',
};

export function StateBadge({ state }: { state: ListingState }) {
  return (
    <Badge variant={VARIANT[state]} className="whitespace-nowrap">
      {STATE_LABEL[state]}
    </Badge>
  );
}

export const errorsOf = (problems: Problem[]) => problems.filter((p) => p.severity === 'error');
export const warningsOf = (problems: Problem[]) => problems.filter((p) => p.severity === 'warning');

export const money = (n: number | undefined) => (n === undefined ? '—' : `$${n.toFixed(2)}`);
