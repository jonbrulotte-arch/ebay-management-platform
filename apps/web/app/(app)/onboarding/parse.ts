/** Parsers for the board's text fields. Kept apart from actions.ts so they can be unit tested. */

/** "Name: value; value" per line → { Name: [value, value] }. "Name:" alone removes that specific. */
export function parseSpecifics(text: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const name = line.slice(0, i).trim();
    if (!name) continue;
    out[name] = line
      .slice(i + 1)
      .split(';')
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return out;
}

export function formatSpecifics(specifics: Record<string, string[]> | undefined): string {
  return Object.entries(specifics ?? {})
    .map(([k, v]) => `${k}: ${v.join('; ')}`)
    .join('\n');
}

/** "SKU: Color=Tan, Glove Size=Small" per line. */
export function parseAxisValues(text: string): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const line of text.split('\n')) {
    const i = line.indexOf(':');
    if (i <= 0) continue;
    const sku = line.slice(0, i).trim();
    const values: Record<string, string> = {};
    for (const pair of line.slice(i + 1).split(',')) {
      const j = pair.indexOf('=');
      if (j <= 0) continue;
      const k = pair.slice(0, j).trim();
      const v = pair.slice(j + 1).trim();
      if (k && v) values[k] = v;
    }
    if (sku && Object.keys(values).length) out[sku] = values;
  }
  return out;
}

export function formatAxisValues(v: Record<string, Record<string, string>> | undefined): string {
  return Object.entries(v ?? {})
    .map(
      ([sku, values]) =>
        `${sku}: ${Object.entries(values)
          .map(([k, x]) => `${k}=${x}`)
          .join(', ')}`,
    )
    .join('\n');
}
