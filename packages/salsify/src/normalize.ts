import type { ProductSnapshot } from '@emp/core';
import { F } from './fields';

export type RawProduct = Record<string, unknown>;

/** Salsify localized values look like { "en-US": "...", "fr-CA": "..." }. Plain values pass through. */
export function pickLocale<T = unknown>(value: unknown, locale = 'en-US'): T | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object' && !Array.isArray(value)) {
    const v = (value as Record<string, unknown>)[locale];
    return v === undefined ? null : (v as T);
  }
  return value as T;
}

function str(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (Array.isArray(value)) return value.length ? String(value[0]) : null;
  const s = String(value).trim();
  return s === '' ? null : s;
}

function strList(value: unknown): string[] {
  if (value === null || value === undefined || value === '') return [];
  return (Array.isArray(value) ? value : [value]).map(String).filter(Boolean);
}

export function normalizeProduct(raw: RawProduct): ProductSnapshot {
  const id = str(raw[F.id]);
  if (!id) throw new Error('Salsify product without salsify:id');
  return {
    salsifyId: id,
    partNumber: str(raw[F.partNumber]),
    ebayId: str(raw[F.ebayId]),
    ebayStatus: str(raw[F.ebayStatus]),
    ebayItemTitle: str(raw[F.ebayItemTitle]),
    ebayCategoryNumber: str(raw[F.ebayCategoryNumber]),
    inventoryStatuses: strList(raw[F.inventoryStatus])
      .map((s) => s.trim())
      .filter(Boolean),
    jspCategories: strList(raw[F.jspCategory]),
    updatedAt: str(raw[F.updatedAt]),
  };
}
