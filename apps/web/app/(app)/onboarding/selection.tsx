'use client';

import { useEffect, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import { Button } from '@/components/ui/button';

const boxes = (form: string) => [
  ...document.querySelectorAll<HTMLInputElement>(`input[type=checkbox][name=id][form="${form}"]`),
];

/** Header checkbox that ticks or unticks every listing in the table. */
export function SelectAll({ form }: { form: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const sync = () => {
      const all = boxes(form);
      const ticked = all.filter((b) => b.checked).length;
      if (!ref.current) return;
      ref.current.checked = all.length > 0 && ticked === all.length;
      ref.current.indeterminate = ticked > 0 && ticked < all.length;
    };
    document.addEventListener('change', sync);
    sync();
    return () => document.removeEventListener('change', sync);
  }, [form]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label="Select all listings shown"
      className="h-4 w-4 rounded border-gray-300 text-blue-600"
      onChange={(e) => {
        for (const b of boxes(form)) b.checked = e.target.checked;
        document.dispatchEvent(new Event('change'));
      }}
    />
  );
}

/** "3 ticked", kept up to date as boxes change. */
export function TickedCount({
  form,
  idle = 'Tick listings to edit them together',
}: {
  form: string;
  idle?: string;
}) {
  const [n, setN] = useState(0);
  useEffect(() => {
    const sync = () => setN(boxes(form).filter((b) => b.checked).length);
    document.addEventListener('change', sync);
    sync();
    return () => document.removeEventListener('change', sync);
  }, [form]);
  return <span className="text-sm text-gray-500">{n ? `${n} ticked` : idle}</span>;
}

/** Submits the ticked listings to `action` after the user confirms publishing them to eBay. */
export function PublishTicked({
  form,
  action,
}: {
  form: string;
  action: (data: FormData) => Promise<void>;
}) {
  return (
    <Button
      type="submit"
      size="sm"
      formAction={action}
      onClick={(e) => {
        const n = boxes(form).filter((b) => b.checked).length;
        if (!n) {
          e.preventDefault();
          window.alert('Tick the listings to publish first.');
        } else if (!window.confirm(`Publish ${n} listing${n === 1 ? '' : 's'} to eBay now?`)) {
          e.preventDefault();
        }
      }}
    >
      <Send className="h-4 w-4" />
      Publish ticked to eBay
    </Button>
  );
}
