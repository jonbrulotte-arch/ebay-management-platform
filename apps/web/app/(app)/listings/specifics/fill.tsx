'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * "Fill ticked with": puts one value in the box of every ticked listing, for one item specific.
 * For a pick-list it is matched to eBay's values ignoring case; listings whose list lacks it are
 * left as they are.
 */
export function FillTicked({ form, name, list }: { form: string; name: string; list?: string }) {
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const fill = () => {
    const v = value.trim();
    if (!v) return;
    const ticked = [
      ...document.querySelectorAll<HTMLInputElement>(
        `input[type=checkbox][name=id][form="${form}"]:checked`,
      ),
    ];
    let filled = 0;
    let skipped = 0;
    for (const box of ticked) {
      const target = document.querySelector<HTMLInputElement | HTMLSelectElement>(
        `[form="${form}"][name="${CSS.escape(`v|${box.value}|${name}`)}"]`,
      );
      if (!target || target.disabled) continue;
      if (target instanceof HTMLSelectElement) {
        const option = [...target.options].find(
          (o) => o.value && o.value.toLowerCase() === v.toLowerCase(),
        );
        if (!option) {
          skipped++;
          continue;
        }
        target.value = option.value;
      } else target.value = v;
      filled++;
    }
    setNote(
      !ticked.length
        ? 'Tick the listings to fill first.'
        : `Filled ${filled}${skipped ? `; ${skipped} not in that listing's eBay list` : ''}. Check them, then send.`,
    );
  };
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Input
        value={value}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            fill();
          }
        }}
        list={list}
        placeholder={`${name} for the ticked listings`}
        aria-label={`Value of ${name} for the ticked listings`}
        className="h-8 w-72"
      />
      <Button type="button" size="sm" variant="outline" onClick={fill}>
        Fill ticked
      </Button>
      {note ? <span className="text-sm text-gray-500">{note}</span> : null}
    </div>
  );
}
