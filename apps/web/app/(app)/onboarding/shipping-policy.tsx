import { Label } from '@/components/form';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

/** Select value for "use the ship-method mapping in Settings" (Radix can't hold ""). */
export const AUTO_POLICY = 'auto';

/** Name of a shipping policy by ID, or the ID itself when unknown. */
export function policyName(policies: { id: string; name: string }[] | null, id: string) {
  return policies?.find((p) => p.id === id)?.name ?? id;
}

/**
 * The listing's eBay shipping policy: automatic (the product's ship method, mapped in Settings)
 * or a policy chosen for this listing. Falls back to an ID box when eBay's list isn't available.
 */
export function ShippingPolicyField({
  value,
  policies,
}: {
  value: string;
  policies: { id: string; name: string }[] | null;
}) {
  return (
    <div>
      <Label htmlFor="shippingPolicyId" optional>
        eBay shipping policy
      </Label>
      {policies ? (
        <Select name="shippingPolicyId" defaultValue={value || AUTO_POLICY}>
          <SelectTrigger id="shippingPolicyId" className="max-w-md">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={AUTO_POLICY}>
              Automatic, from the product&apos;s ship method
            </SelectItem>
            {value && !policies.some((p) => p.id === value) ? (
              <SelectItem value={value}>{value} (not found on eBay)</SelectItem>
            ) : null}
            {policies.map((p) => (
              <SelectItem key={p.id} value={p.id}>
                {p.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : (
        <Input
          id="shippingPolicyId"
          name="shippingPolicyId"
          defaultValue={value}
          placeholder="Policy ID; empty for automatic"
          className="max-w-md"
        />
      )}
      <p className="mt-1 text-xs text-gray-500">
        Automatic uses the shipping policy mapped to the product&apos;s ship method in Settings.
      </p>
    </div>
  );
}
