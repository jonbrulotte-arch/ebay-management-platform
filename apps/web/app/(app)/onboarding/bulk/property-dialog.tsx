'use client';

import { useRef } from 'react';
import { Label, SubmitButton } from '@/components/form';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

/**
 * Choose the Salsify property that holds an item specific. Saved in Onboarding settings, so every
 * listing (now and future) takes the item specific from that property.
 */
export function PropertyDialog({
  specific,
  current,
  listingIds,
  propertyIds,
  action,
  onClose,
}: {
  specific: string | null;
  current: string;
  listingIds: number[];
  propertyIds: string[];
  action: (form: FormData) => Promise<void>;
  onClose: () => void;
}) {
  const form = useRef<HTMLFormElement>(null);
  const input = useRef<HTMLInputElement>(null);
  return (
    <Dialog open={specific !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Salsify property for {specific}</DialogTitle>
          <DialogDescription>
            The Salsify property ID that holds {specific} on the product record. It is saved for
            every listing, now and in future publishes, and is used before other sources. A value
            typed in a cell here still wins for that listing.
          </DialogDescription>
        </DialogHeader>
        <form ref={form} action={action} className="space-y-4">
          <input type="hidden" name="specific" value={specific ?? ''} />
          {listingIds.map((id) => (
            <input key={id} type="hidden" name="listing" value={id} />
          ))}
          <div className="space-y-1.5">
            <Label htmlFor="property">Salsify property ID</Label>
            <Input
              ref={input}
              id="property"
              name="property"
              list="salsify-property-ids"
              defaultValue={current}
              placeholder="e.g. Finish Color"
              autoFocus
            />
            <datalist id="salsify-property-ids">
              {propertyIds.map((p) => (
                <option key={p} value={p} />
              ))}
            </datalist>
            <p className="text-xs text-gray-500">
              Suggestions are the properties these products have. Property IDs match Salsify
              exactly, including capitals.
            </p>
          </div>
          <DialogFooter>
            {current ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  if (input.current) input.current.value = '';
                  form.current?.requestSubmit();
                }}
              >
                Remove
              </Button>
            ) : null}
            <SubmitButton pending="Saving…">Save</SubmitButton>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
