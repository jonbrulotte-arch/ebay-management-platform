'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, Database, RefreshCw, RotateCcw, Save } from 'lucide-react';
import { SubmitButton } from '@/components/form';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { PropertyDialog } from './property-dialog';
import type { BulkColumn, BulkRow } from './types';

const cellKey = (row: number, col: string) => `${row}\u0000${col}`;

const WIDTH: Record<string, string> = {
  title: 'w-96 min-w-96',
  categoryId: 'w-32 min-w-32',
  shippingPolicyId: 'w-60 min-w-60',
};

const saved = (r: BulkRow, col: string) => r.overrides[col] ?? '';
const locked = (r: BulkRow, col: string) => r.locked.includes(col);

/**
 * A spreadsheet-style editor: one row per listing, one column per field. Arrow keys and Enter move
 * between cells, a block copied from Excel pastes across cells, Ctrl+D copies the cell above, and
 * "Fill" copies a column's first value into the empty cells below it. Only changed cells are saved.
 */
export function BulkGrid({
  rows,
  columns,
  categoryNames,
  action,
  sync,
  saveProperty,
  canMap,
  propertyBySpecific,
  propertyIds,
}: {
  rows: BulkRow[];
  columns: BulkColumn[];
  categoryNames: Record<string, string>;
  action: (form: FormData) => Promise<void>;
  /** Fetch these listings' products from Salsify again. */
  sync: (form: FormData) => Promise<void>;
  /** Save the Salsify property for an item specific. */
  saveProperty: (form: FormData) => Promise<void>;
  /** May set Salsify properties (onboarding.settings). */
  canMap: boolean;
  /** Item specific → Salsify property ID. */
  propertyBySpecific: Record<string, string>;
  propertyIds: string[];
}) {
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [mapping, setMapping] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const inputs = useRef(new Map<string, HTMLInputElement | HTMLSelectElement>());
  const visible = useMemo(() => columns.filter((c) => showAll || c.main), [columns, showAll]);
  const hidden = columns.length - columns.filter((c) => c.main).length;

  const valueOf = (r: BulkRow, col: string) => edits[cellKey(r.id, col)] ?? saved(r, col);

  const changes = useMemo(() => {
    const out: Record<string, Record<string, string>> = {};
    for (const r of rows)
      for (const c of columns) {
        const v = edits[cellKey(r.id, c.key)];
        if (v !== undefined && v.trim() !== saved(r, c.key).trim() && !locked(r, c.key))
          (out[r.id] ??= {})[c.key] = v;
      }
    return out;
  }, [edits, rows, columns]);
  const changedCells = Object.values(changes).reduce((n, c) => n + Object.keys(c).length, 0);
  const changedRows = Object.keys(changes).length;

  // Don't lose typed changes to a stray click away.
  useEffect(() => {
    if (!changedCells) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [changedCells]);

  const set = useCallback((updates: [string, string][]) => {
    setEdits((prev) => {
      const next = { ...prev };
      for (const [k, v] of updates) next[k] = v;
      return next;
    });
  }, []);

  const focus = (ri: number, ci: number) => {
    const r = rows[ri];
    const c = visible[ci];
    if (!r || !c) return;
    const el = inputs.current.get(cellKey(r.id, c.key));
    if (el) {
      el.focus();
      if (el instanceof HTMLInputElement) el.select();
    }
  };

  const onKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement | HTMLSelectElement>,
    ri: number,
    ci: number,
  ) => {
    const el = e.currentTarget;
    // In a drop-down, up and down choose an option; left and right always move.
    const isSelect = el instanceof HTMLSelectElement;
    const atStart = isSelect || (el.selectionStart === 0 && el.selectionEnd === 0);
    const atEnd =
      isSelect || (el.selectionStart === el.value.length && el.selectionEnd === el.value.length);
    if ((e.key === 'ArrowDown' && !isSelect) || (e.key === 'Enter' && !e.shiftKey)) {
      e.preventDefault();
      focus(ri + 1, ci);
    } else if ((e.key === 'ArrowUp' && !isSelect) || (e.key === 'Enter' && e.shiftKey)) {
      e.preventDefault();
      focus(ri - 1, ci);
    } else if (e.key === 'ArrowLeft' && atStart) {
      e.preventDefault();
      focus(ri, ci - 1);
    } else if (e.key === 'ArrowRight' && atEnd) {
      e.preventDefault();
      focus(ri, ci + 1);
    } else if (e.key === 'Escape') {
      // Back to the value before editing.
      const r = rows[ri]!;
      const k = cellKey(r.id, visible[ci]!.key);
      setEdits((prev) => {
        const next = { ...prev };
        delete next[k];
        return next;
      });
    } else if (e.key.toLowerCase() === 'd' && (e.ctrlKey || e.metaKey) && ri > 0) {
      e.preventDefault();
      const col = visible[ci]!.key;
      set([[cellKey(rows[ri]!.id, col), valueOf(rows[ri - 1]!, col)]]);
    }
  };

  /** A block copied from a spreadsheet (tabs between cells, a line per row) fills across cells. */
  const onPaste = (e: React.ClipboardEvent<HTMLInputElement>, ri: number, ci: number) => {
    const text = e.clipboardData.getData('text/plain');
    if (!/[\t\n]/.test(text.replace(/\r?\n$/, ''))) return;
    e.preventDefault();
    const lines = text.replace(/\r/g, '').replace(/\n$/, '').split('\n');
    const updates: [string, string][] = [];
    lines.forEach((line, dr) => {
      const r = rows[ri + dr];
      if (!r) return;
      line.split('\t').forEach((value, dc) => {
        const c = visible[ci + dc];
        if (!c || locked(r, c.key)) return;
        const v = value.trim();
        if (!c.options) return void updates.push([cellKey(r.id, c.key), v]);
        // A drop-down column takes an option's value or its name (e.g. a policy name from Excel).
        const o = c.options.find((x) => x.value === v || x.label.toLowerCase() === v.toLowerCase());
        if (o || !v) updates.push([cellKey(r.id, c.key), o?.value ?? '']);
      });
    });
    set(updates);
  };

  /** Copy the column's first value into the empty cells below it. */
  const fill = (col: string) => {
    const start = rows.findIndex((r) => !locked(r, col) && valueOf(r, col).trim());
    if (start < 0) return;
    const value = valueOf(rows[start]!, col);
    set(
      rows
        .slice(start + 1)
        .filter((r) => !locked(r, col) && !valueOf(r, col).trim())
        .map((r) => [cellKey(r.id, col), value]),
    );
  };

  return (
    <>
      <form action={action} className="space-y-3">
        {rows.map((r) => (
          <input key={r.id} type="hidden" name="listing" value={r.id} />
        ))}
        <input type="hidden" name="changes" value={JSON.stringify(changes)} />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm text-gray-700">
            <input
              type="checkbox"
              checked={showAll}
              onChange={(e) => setShowAll(e.target.checked)}
              className="h-4 w-4 rounded border-gray-300 text-blue-600"
            />
            Show all item specifics{hidden ? ` (${hidden} more)` : ''}
          </label>
          <div className="flex items-center gap-2">
            <Button
              type="submit"
              variant="outline"
              size="sm"
              formAction={sync}
              disabled={!!changedCells}
              title={
                changedCells
                  ? 'Save or discard your changes first'
                  : 'Fetch these products from Salsify again and fill in their values'
              }
              onClick={() => setSyncing(true)}
            >
              <RefreshCw className={cn('h-4 w-4', syncing && 'animate-spin')} />
              {syncing ? 'Syncing…' : 'Sync from Salsify'}
            </Button>
            <span className="text-sm text-gray-500">
              {changedCells
                ? `${changedCells} change${changedCells === 1 ? '' : 's'} in ${changedRows} listing${changedRows === 1 ? '' : 's'}`
                : 'No changes yet'}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!changedCells}
              onClick={() => setEdits({})}
            >
              <RotateCcw className="h-4 w-4" />
              Discard
            </Button>
            <SubmitButton size="sm" disabled={!changedCells} pending="Saving and checking…">
              <Save className="h-4 w-4" />
              Save changes
            </SubmitButton>
          </div>
        </div>

        <div className="max-h-[70vh] overflow-auto rounded-lg border border-gray-200 bg-white">
          <table className="border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th className="sticky top-0 left-0 z-30 w-72 min-w-72 max-w-72 border-r border-b border-gray-200 bg-gray-50 px-3 py-2 text-left font-medium text-gray-700">
                  Listing
                </th>
                {visible.map((c) => (
                  <th
                    key={c.key}
                    className={cn(
                      'sticky top-0 z-20 border-r border-b border-gray-200 bg-gray-50 px-2 py-1.5 text-left align-bottom font-medium text-gray-700',
                      WIDTH[c.key] ?? 'w-44 min-w-44',
                    )}
                  >
                    <div className="flex items-end justify-between gap-1">
                      <div>
                        {c.required ? (
                          <div className="text-[10px] font-semibold text-red-600 uppercase">
                            Required
                          </div>
                        ) : c.recommended ? (
                          <div className="text-[10px] font-semibold text-blue-600 uppercase">
                            Recommended
                          </div>
                        ) : null}
                        <div className="truncate" title={c.label}>
                          {c.label}
                        </div>
                      </div>
                      <div className="flex shrink-0">
                        {c.key.startsWith('spec:') && (canMap || propertyBySpecific[c.label]) ? (
                          <button
                            type="button"
                            disabled={!canMap || !!changedCells}
                            onClick={() => setMapping(c.label)}
                            title={
                              (propertyBySpecific[c.label]
                                ? `From the Salsify property "${propertyBySpecific[c.label]}"`
                                : 'Set the Salsify property that holds this item specific') +
                              (canMap && changedCells
                                ? ' (save or discard your changes first)'
                                : '')
                            }
                            className={cn(
                              'rounded p-1 hover:bg-gray-200 disabled:cursor-default disabled:hover:bg-transparent',
                              propertyBySpecific[c.label]
                                ? 'text-blue-600'
                                : 'text-gray-400 hover:text-gray-700',
                            )}
                          >
                            <Database className="h-3.5 w-3.5" />
                            <span className="sr-only">Salsify property for {c.label}</span>
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => fill(c.key)}
                          title="Copy the first value in this column into the empty cells below it"
                          className="rounded p-1 text-gray-400 hover:bg-gray-200 hover:text-gray-700"
                        >
                          <ArrowDownToLine className="h-3.5 w-3.5" />
                          <span className="sr-only">Fill {c.label} down</span>
                        </button>
                      </div>
                    </div>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr key={r.id} className="group">
                  <td className="sticky left-0 z-10 w-72 min-w-72 max-w-72 border-r border-b border-gray-200 bg-white px-3 py-1.5 group-hover:bg-gray-50">
                    <Link
                      href={`/onboarding/${r.id}`}
                      className="font-mono text-xs text-blue-600 hover:underline"
                      target="_blank"
                    >
                      {r.skus}
                    </Link>
                    <div
                      className="line-clamp-2 text-xs text-gray-900"
                      title={valueOf(r, 'title') || r.title}
                    >
                      {valueOf(r, 'title') || r.title}
                    </div>
                    <div className="text-xs text-gray-500">
                      {r.stateLabel}
                      {r.errors.length ? (
                        <span
                          className="text-red-600"
                          title={r.errors.map((e) => e.message).join('\n')}
                        >
                          {' '}
                          · {r.errors.length} problem{r.errors.length === 1 ? '' : 's'}
                        </span>
                      ) : null}
                    </div>
                  </td>
                  {visible.map((c, ci) => {
                    const k = cellKey(r.id, c.key);
                    const isLocked = locked(r, c.key);
                    const value = valueOf(r, c.key);
                    const dirty = changes[r.id]?.[c.key] !== undefined;
                    const problem = r.errors.find(
                      (e) =>
                        e.field === c.key ||
                        (c.key === 'shippingPolicyId' && e.field === 'shippingPolicy') ||
                        (c.key.startsWith('spec:') &&
                          e.field === `itemSpecifics.${c.key.slice(5)}`),
                    );
                    const now = r.current[c.key] ?? '';
                    const hint =
                      c.key === 'categoryId' && (value || now)
                        ? categoryNames[value || now]
                        : undefined;
                    return (
                      <td
                        key={c.key}
                        className={cn(
                          'border-r border-b border-gray-200 p-0',
                          isLocked && 'bg-gray-100',
                          dirty && 'bg-amber-50',
                          problem && !dirty && 'bg-red-50',
                        )}
                      >
                        {c.options && !isLocked ? (
                          <select
                            ref={(el) => {
                              if (el) inputs.current.set(k, el);
                              else inputs.current.delete(k);
                            }}
                            aria-label={`${c.label} for ${r.skus}`}
                            value={value}
                            title={problem?.message}
                            onChange={(e) => set([[k, e.target.value]])}
                            onKeyDown={(e) => onKeyDown(e, ri, ci)}
                            className={cn(
                              'block h-9 w-full bg-transparent px-1.5 text-sm outline-none focus:relative focus:z-0 focus:ring-2 focus:ring-blue-500 focus:ring-inset',
                              value ? 'text-gray-900' : 'text-gray-400',
                            )}
                          >
                            <option value="">
                              {`Automatic${!saved(r, c.key) && now ? `: ${c.options.find((o) => o.value === now)?.label ?? now}` : ''}`}
                            </option>
                            {value && !c.options.some((o) => o.value === value) ? (
                              <option value={value}>{value} (not found on eBay)</option>
                            ) : null}
                            {c.options.map((o) => (
                              <option key={o.value} value={o.value} className="text-gray-900">
                                {o.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            ref={(el) => {
                              if (el) inputs.current.set(k, el);
                              else inputs.current.delete(k);
                            }}
                            aria-label={`${c.label} for ${r.skus}`}
                            value={isLocked ? '' : value}
                            disabled={isLocked}
                            placeholder={isLocked ? '' : now}
                            list={c.values.length ? `bulk-values-${columns.indexOf(c)}` : undefined}
                            title={
                              isLocked
                                ? "Not an item specific of this listing's category (or set per variation)"
                                : [problem?.message, hint].filter(Boolean).join('\n') || undefined
                            }
                            onChange={(e) => set([[k, e.target.value]])}
                            onKeyDown={(e) => onKeyDown(e, ri, ci)}
                            onPaste={(e) => onPaste(e, ri, ci)}
                            className={cn(
                              'block h-9 w-full bg-transparent px-2 text-sm text-gray-900 outline-none placeholder:text-gray-400 focus:relative focus:z-0 focus:ring-2 focus:ring-blue-500 focus:ring-inset disabled:cursor-not-allowed',
                              problem && !dirty && 'placeholder:text-red-400',
                            )}
                          />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {columns.map((c, i) =>
          c.values.length ? (
            <datalist key={c.key} id={`bulk-values-${i}`}>
              {c.values.map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
          ) : null,
        )}
        <p className="text-xs text-gray-500">
          Arrow keys and Enter move between cells; Esc undoes a cell; Ctrl+D copies the cell above.
          Paste a block copied from Excel to fill several cells at once. Several values in one cell
          are separated with ;. Saving checks each changed listing again.
          {canMap
            ? ' The database icon in a header sets the Salsify property that holds that item specific.'
            : ''}
        </p>
      </form>
      <PropertyDialog
        key={mapping ?? ''}
        specific={mapping}
        current={mapping ? (propertyBySpecific[mapping] ?? '') : ''}
        listingIds={rows.map((r) => r.id)}
        propertyIds={propertyIds}
        action={saveProperty}
        onClose={() => setMapping(null)}
      />
    </>
  );
}
