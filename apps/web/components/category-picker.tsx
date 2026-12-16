'use client';

import { useEffect, useRef, useState } from 'react';
import { Search, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';

export interface CategoryOption {
  categoryId: string;
  path: string;
  /** Shown after the path, e.g. "used by 12 live listings". */
  note?: string;
}

interface Hit {
  categoryId: string;
  name: string;
  path: string;
  leaf: boolean;
}

/**
 * Pick an eBay category by searching its name. The chosen number is submitted as `name`.
 * `hints` are shown as one-click choices; `suggestFor` lets eBay suggest categories for a phrase.
 */
export function CategoryPicker({
  name,
  defaultValue,
  defaultPath,
  hints = [],
  suggestFor,
  id,
}: {
  name: string;
  defaultValue?: string;
  defaultPath?: string;
  hints?: CategoryOption[];
  suggestFor?: string;
  id?: string;
}) {
  const [value, setValue] = useState(defaultValue ?? '');
  const [path, setPath] = useState(defaultPath ?? '');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Hit[]>([]);
  const [open, setOpen] = useState(false);
  const [suggested, setSuggested] = useState<Hit[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      return;
    }
    const ctrl = new AbortController();
    const t = setTimeout(async () => {
      try {
        const res = await fetch(`/api/ebay/categories?q=${encodeURIComponent(q)}`, {
          signal: ctrl.signal,
        });
        const body = (await res.json()) as { results: Hit[]; error?: string };
        setResults(body.results ?? []);
        setError(body.error ?? null);
        setOpen(true);
      } catch (e) {
        if ((e as Error).name !== 'AbortError') setError('Search failed');
      }
    }, 250);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [query]);

  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const choose = (categoryId: string, p: string) => {
    setValue(categoryId);
    setPath(p);
    setQuery('');
    setOpen(false);
  };

  const askEbay = async () => {
    if (!suggestFor) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/ebay/categories?suggest=${encodeURIComponent(suggestFor)}`);
      const body = (await res.json()) as { results: Hit[]; error?: string };
      setSuggested(body.results ?? []);
      setError(body.error ?? null);
    } catch {
      setError('eBay suggestions failed');
    } finally {
      setLoading(false);
    }
  };

  const chips: CategoryOption[] = [
    ...hints,
    ...(suggested ?? [])
      .filter((s) => !hints.some((h) => h.categoryId === s.categoryId))
      .map((s) => ({ categoryId: s.categoryId, path: s.path, note: 'eBay suggests' })),
  ].filter((c) => c.categoryId !== value);

  return (
    <div ref={box} className="space-y-2">
      <input type="hidden" name={name} value={value} />
      {value ? (
        <div className="flex items-start gap-2 rounded-md border border-gray-200 bg-gray-50 px-3 py-1.5 text-sm">
          <span className="font-mono text-gray-900">{value}</span>
          <span className="flex-1 text-gray-700">
            {path || 'Not in the stored eBay category list'}
          </span>
          <button
            type="button"
            onClick={() => choose('', '')}
            aria-label="Clear category"
            className="text-gray-400 hover:text-gray-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      ) : null}
      <div className="relative">
        <Search className="pointer-events-none absolute top-2.5 left-2.5 h-4 w-4 text-gray-400" />
        <Input
          id={id}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onFocus={() => results.length && setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault();
            if (e.key === 'Escape') setOpen(false);
          }}
          placeholder={value ? 'Search to change…' : 'Search eBay categories, e.g. tire repair'}
          className="pl-8"
          autoComplete="off"
        />
        {open && query.trim().length >= 2 ? (
          <ul className="absolute z-20 mt-1 max-h-72 w-full overflow-y-auto rounded-md border border-gray-200 bg-white py-1 shadow-lg">
            {results.length ? (
              results.map((r) => (
                <li key={r.categoryId}>
                  <button
                    type="button"
                    onClick={() => choose(r.categoryId, r.path)}
                    disabled={!r.leaf}
                    className="flex w-full items-start gap-3 px-3 py-2 text-left text-sm hover:bg-gray-50 disabled:opacity-50"
                  >
                    <span className="w-16 shrink-0 font-mono text-xs text-gray-500">
                      {r.categoryId}
                    </span>
                    <span className="text-gray-900">{r.path}</span>
                  </button>
                </li>
              ))
            ) : (
              <li className="px-3 py-2 text-sm text-gray-400">No matching categories.</li>
            )}
          </ul>
        ) : null}
      </div>
      {chips.length || suggestFor ? (
        <div className="flex flex-wrap items-center gap-2">
          {chips.slice(0, 6).map((c) => (
            <button
              key={c.categoryId}
              type="button"
              onClick={() => choose(c.categoryId, c.path)}
              title={c.path}
              className={cn(
                'max-w-full truncate rounded-full border px-2.5 py-0.5 text-xs',
                c.note === 'eBay suggests'
                  ? 'border-purple-200 bg-purple-50 text-purple-800 hover:bg-purple-100'
                  : 'border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-100',
              )}
            >
              {c.path.split(' > ').slice(-2).join(' › ')} · {c.categoryId}
              {c.note ? <span className="opacity-70"> ({c.note})</span> : null}
            </button>
          ))}
          {suggestFor && suggested === null ? (
            <Button type="button" variant="ghost" size="sm" onClick={askEbay} disabled={loading}>
              <Sparkles className="h-4 w-4" />
              {loading ? 'Asking eBay…' : 'eBay suggestions'}
            </Button>
          ) : null}
        </div>
      ) : null}
      {error ? <p className="text-xs text-red-600">{error}</p> : null}
    </div>
  );
}
