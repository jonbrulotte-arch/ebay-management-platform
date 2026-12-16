/**
 * A small template language for listing descriptions, so the HTML can be edited in Settings.
 *
 *   {{Item Name}}               a Salsify property, HTML-escaped (localized values use en-US)
 *   {{{Product Description}}}   the same, not escaped (for properties that hold HTML)
 *   {{#if Warranty}}…{{else}}…{{/if}}
 *   {{#each Feature Bullets}}<li>{{this}}</li>{{/each}}
 *   {{#each features limit=3}}<b>{{this.label}}</b>{{/each}}   at most 3; this.x reads a field
 *
 * Besides Salsify properties, these are worked out for each listing (DESCRIPTION_FIELDS):
 *   title, brand, brandLogo, price ("$19.99", or a range for variations), ebayId (empty until
 *   listed), image1, image2, image3 (Marketplace Image URLs), sizingChart (Sizing Chart at
 *   2000×2000), prop65, features (Feature Bullets split at " - " into this.label and this.text),
 *   videos (Video URLs) and relatedProducts (live listings of Related Items: this.title, this.url).
 * Unknown properties render as empty text.
 */

export type TemplateValues = (name: string) => unknown;

type Node =
  | { t: 'text'; v: string }
  | { t: 'var'; name: string; raw: boolean }
  | { t: 'if'; name: string; then: Node[]; else: Node[] }
  | { t: 'each'; name: string; limit: number | null; body: Node[] };

const TOKEN =
  /\{\{\{\s*([^}]+?)\s*\}\}\}|\{\{\s*([#/]?)(?:(if|each|else)(?=\s|\}\}))?\s*([^}]*?)\s*\}\}/g;

export class TemplateError extends Error {}

export function parseTemplate(src: string): Node[] {
  const root: Node[] = [];
  const stack: { node: Node | null; children: Node[]; inElse?: boolean }[] = [
    { node: null, children: root },
  ];
  const top = () => stack[stack.length - 1]!;
  let last = 0;
  for (const m of src.matchAll(TOKEN)) {
    if (m.index > last) top().children.push({ t: 'text', v: src.slice(last, m.index) });
    last = m.index + m[0].length;
    const [, rawName, sigil, keyword, rest] = m;
    if (rawName !== undefined) {
      top().children.push({ t: 'var', name: rawName, raw: true });
    } else if (sigil === '#' && (keyword === 'if' || keyword === 'each')) {
      if (!rest) throw new TemplateError(`{{#${keyword}}} needs a property name`);
      let node: Node;
      if (keyword === 'if') node = { t: 'if', name: rest, then: [], else: [] };
      else {
        const lim = /^(.*?)\s+limit=(\d+)$/.exec(rest);
        node = lim
          ? { t: 'each', name: lim[1]!, limit: Number(lim[2]), body: [] }
          : { t: 'each', name: rest, limit: null, body: [] };
      }
      top().children.push(node);
      stack.push({ node, children: node.t === 'if' ? node.then : node.body });
    } else if (sigil === '' && keyword === 'else' && !rest) {
      const frame = top();
      if (frame.node?.t !== 'if' || frame.inElse)
        throw new TemplateError('{{else}} outside {{#if}}');
      frame.children = frame.node.else;
      frame.inElse = true;
    } else if (sigil === '/' && (keyword === 'if' || keyword === 'each')) {
      if (top().node?.t !== keyword) throw new TemplateError(`Unexpected {{/${keyword}}}`);
      stack.pop();
    } else {
      if (sigil || keyword) throw new TemplateError(`Cannot read {{${m[0].slice(2, -2).trim()}}}`);
      if (!rest) throw new TemplateError('Empty {{ }}');
      top().children.push({ t: 'var', name: rest, raw: false });
    }
  }
  const open = stack[stack.length - 1]!.node;
  if (open && (open.t === 'if' || open.t === 'each'))
    throw new TemplateError(`{{#${open.t} ${open.name}}} is not closed`);
  if (last < src.length) root.push({ t: 'text', v: src.slice(last) });
  return root;
}

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function truthy(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'string') return v.trim() !== '';
  return v !== null && v !== undefined && v !== false;
}

function asText(v: unknown): string {
  if (v === null || v === undefined || v === false) return '';
  if (Array.isArray(v)) return v.map(asText).join(', ');
  return String(v);
}

function render(nodes: Node[], values: TemplateValues, current: unknown): string {
  const get = (name: string) => {
    if (name === 'this') return current;
    if (name.startsWith('this.'))
      return current && typeof current === 'object'
        ? (current as Record<string, unknown>)[name.slice(5)]
        : undefined;
    return values(name);
  };
  let out = '';
  for (const n of nodes) {
    if (n.t === 'text') out += n.v;
    else if (n.t === 'var') out += n.raw ? asText(get(n.name)) : escapeHtml(asText(get(n.name)));
    else if (n.t === 'if') out += render(truthy(get(n.name)) ? n.then : n.else, values, current);
    else {
      const v = get(n.name);
      const list = Array.isArray(v) ? v : truthy(v) ? [v] : [];
      for (const item of n.limit === null ? list : list.slice(0, n.limit))
        out += render(n.body, values, item);
    }
  }
  return out;
}

export function renderTemplate(src: string, values: TemplateValues): string {
  return render(parseTemplate(src), values, undefined);
}

/** Property names a template refers to. */
export function templateFields(src: string): string[] {
  const names = new Set<string>();
  const walk = (nodes: Node[]) => {
    for (const n of nodes) {
      const own = (name: string) => name === 'this' || name.startsWith('this.');
      if (n.t === 'var' && !own(n.name)) names.add(n.name);
      if (n.t === 'if') {
        if (!own(n.name)) names.add(n.name);
        walk(n.then);
        walk(n.else);
      }
      if (n.t === 'each') {
        names.add(n.name);
        walk(n.body);
      }
    }
  };
  walk(parseTemplate(src));
  return [...names];
}

/**
 * The placeholder used before the store's own template (description-template.ts) existed. Settings
 * that still hold it get the store template instead.
 */
export const PLACEHOLDER_DESCRIPTION_TEMPLATE = `<div style="font-family: Arial, Helvetica, sans-serif; color: #222; max-width: 960px; margin: 0 auto;">
  <h1 style="font-size: 22px;">{{title}}</h1>
  {{#if Product Description}}<p>{{Product Description}}</p>{{/if}}
  {{#if Feature Bullets}}
  <h2 style="font-size: 18px;">Features</h2>
  <ul>{{#each Feature Bullets}}<li>{{this}}</li>{{/each}}</ul>
  {{/if}}
  {{#if What's in the Box}}<h2 style="font-size: 18px;">What's in the box</h2><p>{{What's in the Box}}</p>{{/if}}
  <h2 style="font-size: 18px;">Specifications</h2>
  <ul>
    <li>Brand: {{brand}}</li>
    <li>Part number: {{Part Number}}</li>
    {{#if Material}}<li>Material: {{Material}}</li>{{/if}}
    {{#if Color}}<li>Color: {{Color}}</li>{{/if}}
    {{#if Country of Origin}}<li>Country of origin: {{Country of Origin}}</li>{{/if}}
    {{#if Warranty}}<li>Warranty: {{Warranty}}</li>{{/if}}
  </ul>
  {{#if Needs Prop 65 Warning?}}{{#if Prop 65 Text}}<p style="font-size: 12px;">{{Prop 65 Text}}</p>{{/if}}{{/if}}
</div>`;
