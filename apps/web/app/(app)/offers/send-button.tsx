'use client';

import { Send } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** Submits the ticked listings after the user confirms sending real offers to buyers. */
export function SendTicked({
  form,
  action,
}: {
  form: string;
  action: (data: FormData) => Promise<void>;
}) {
  return (
    <Button
      type="submit"
      formAction={action}
      onClick={(e) => {
        const n = document.querySelectorAll(
          `input[type=checkbox][name=id][form="${form}"]:checked`,
        ).length;
        const discount = (document.getElementById('discountPercent') as HTMLInputElement | null)
          ?.value;
        if (!n) {
          e.preventDefault();
          window.alert('Tick the listings to send offers for first.');
        } else if (
          !window.confirm(
            `Send a ${discount}% offer to the interested buyers of ${n} listing${n === 1 ? '' : 's'} on eBay now?`,
          )
        ) {
          e.preventDefault();
        }
      }}
    >
      <Send className="h-4 w-4" />
      Send offers for ticked
    </Button>
  );
}
