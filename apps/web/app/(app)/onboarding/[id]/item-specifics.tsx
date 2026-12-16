import type { CategoryAspect } from '@emp/ebay';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';

/** Most of eBay's values to offer per item specific (some have thousands). */
const MAX_SUGGESTIONS = 200;

function AspectRow({
  aspect,
  index,
  current,
  override,
  categoryDefault,
  error,
}: {
  aspect: CategoryAspect;
  index: number;
  current: string[] | undefined;
  override: string[] | undefined;
  categoryDefault: string[] | undefined;
  error: string | undefined;
}) {
  const id = `spec-${index}`;
  const listId = `spec-values-${index}`;
  const notes: string[] = [];
  if (aspect.selectionOnly) notes.push("Pick one of eBay's values");
  if (aspect.multiValued) notes.push('Several values: separate with ;');
  if (aspect.values.length > MAX_SUGGESTIONS)
    notes.push(`${aspect.values.length} eBay values; the first ${MAX_SUGGESTIONS} are suggested`);
  const source = override?.length
    ? null
    : current?.length
      ? categoryDefault?.length && current.join('; ') === categoryDefault.join('; ')
        ? 'category default'
        : 'from Salsify'
      : null;
  return (
    <div className="grid grid-cols-1 gap-1 sm:grid-cols-[14rem_1fr] sm:gap-4">
      <label htmlFor={id} className="pt-2 text-sm font-medium text-gray-700">
        <span className="mr-2">{aspect.name}</span>
        {aspect.required ? (
          <Badge variant="destructive">Required</Badge>
        ) : aspect.recommended ? (
          <Badge variant="default">Recommended</Badge>
        ) : null}
      </label>
      <div>
        <Input
          id={id}
          name={`spec:${aspect.name}`}
          list={aspect.values.length ? listId : undefined}
          defaultValue={override?.join('; ') ?? ''}
          placeholder={
            current?.length
              ? current.join('; ')
              : aspect.values.length
                ? `e.g. ${aspect.values.slice(0, 3).join(', ')}`
                : ''
          }
          className={error ? 'border-red-500' : undefined}
          aria-invalid={error ? true : undefined}
        />
        {aspect.values.length ? (
          <datalist id={listId}>
            {aspect.values.slice(0, MAX_SUGGESTIONS).map((v) => (
              <option key={v} value={v} />
            ))}
          </datalist>
        ) : null}
        <p className="mt-1 text-xs text-gray-500">
          {error ? <span className="text-red-600">{error}. </span> : null}
          {source && current ? `Now ${current.join('; ')} (${source}). ` : null}
          {notes.join('. ')}
        </p>
      </div>
    </div>
  );
}

/**
 * eBay's item specifics for the listing's category, required and recommended first, each with
 * eBay's values to choose from. Fields are named spec:<name>; empty means "keep the current value".
 */
export function ItemSpecificsFields({
  aspects,
  current,
  overrides,
  categoryDefaults,
  problems,
  perVariation,
}: {
  aspects: CategoryAspect[];
  current: Record<string, string[]>;
  overrides: Record<string, string[]>;
  categoryDefaults: Record<string, string[]>;
  problems: { field: string; message: string }[];
  /** Specifics set per variation (the axes), not at listing level. */
  perVariation: string[];
}) {
  const shown = aspects.filter((a) => !perVariation.includes(a.name));
  const main = shown.filter((a) => a.required || a.recommended || current[a.name]?.length);
  const more = shown.filter((a) => !main.includes(a));
  main.sort((a, b) => Number(b.required) - Number(a.required));
  const row = (a: CategoryAspect) => (
    <AspectRow
      key={a.name}
      aspect={a}
      index={aspects.indexOf(a)}
      current={current[a.name]}
      override={overrides[a.name]}
      categoryDefault={categoryDefaults[a.name]}
      error={problems.find((p) => p.field === `itemSpecifics.${a.name}`)?.message}
    />
  );
  return (
    <div className="space-y-3">
      {main.map(row)}
      {more.length ? (
        <details className="rounded-lg border border-gray-200 p-3">
          <summary className="cursor-pointer text-sm font-medium text-gray-700">
            More item specifics eBay accepts for this category ({more.length})
          </summary>
          <div className="mt-3 space-y-3">{more.map(row)}</div>
        </details>
      ) : null}
    </div>
  );
}
