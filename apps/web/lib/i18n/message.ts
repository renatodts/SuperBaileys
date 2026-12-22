// Fills a catalog text (65-i18n-web). The format is a small part of ICU MessageFormat:
// `{name}` is a value and `{n, plural, one {# contact} other {# contacts}}` picks by number (`#` is
// the number); `<b>...</b>` marks a part the screen wraps in an element (`rich` in `app/i18n.tsx`).

export type Values = Record<string, string | number>;

export type Part =
  | { type: 'text'; text: string }
  | { type: 'value'; name: string }
  | { type: 'plural'; name: string; one: Part[]; other: Part[] };

/** The index of the `}` that closes the `{` at `from`. */
function closing(s: string, from: number): number {
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    if (s[i] === '{') depth++;
    else if (s[i] === '}' && --depth === 0) return i;
  }
  throw new Error(`unclosed { in "${s}"`);
}

function branch(s: string, name: 'one' | 'other'): string {
  const m = new RegExp(`(?:^|[\\s}])${name}\\s*\\{`).exec(s);
  if (!m) throw new Error(`missing "${name}" in "${s}"`);
  const open = m.index + m[0].length - 1;
  return s.slice(open + 1, closing(s, open));
}

export function parseMessage(s: string, count?: string): Part[] {
  const out: Part[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push({ type: 'text', text });
    text = '';
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '#' && count) {
      flush();
      out.push({ type: 'value', name: count });
    } else if (ch === '{') {
      flush();
      const end = closing(s, i);
      const body = s.slice(i + 1, end);
      const plural = /^(\w+),\s*plural,/.exec(body);
      if (plural) {
        const name = plural[1] as string;
        const rest = body.slice(plural[0].length);
        out.push({
          type: 'plural',
          name,
          one: parseMessage(branch(rest, 'one'), name),
          other: parseMessage(branch(rest, 'other'), name),
        });
      } else {
        if (!/^\w+$/.test(body)) throw new Error(`bad placeholder "{${body}}" in "${s}"`);
        out.push({ type: 'value', name: body });
      }
      i = end;
    } else text += ch;
  }
  flush();
  return out;
}

const parsed = new Map<string, Part[]>();
function partsOf(message: string): Part[] {
  let p = parsed.get(message);
  if (!p) {
    p = parseMessage(message);
    parsed.set(message, p);
  }
  return p;
}

const fill = (parts: Part[], values: Values): string =>
  parts
    .map((p) => {
      if (p.type === 'text') return p.text;
      if (p.type === 'value') return String(values[p.name] ?? '');
      return fill(Number(values[p.name]) === 1 ? p.one : p.other, values);
    })
    .join('');

export const formatMessage = (message: string, values: Values = {}): string =>
  message.includes('{') ? fill(partsOf(message), values) : message;

/** Names a text needs, sorted: both catalogs must ask for the same ones (criterion 7). */
export function placeholders(message: string): string[] {
  const names = new Set<string>();
  const walk = (parts: Part[]) => {
    for (const p of parts) {
      if (p.type !== 'text') names.add(p.name);
      if (p.type === 'plural') {
        walk(p.one);
        walk(p.other);
      }
    }
  };
  walk(parseMessage(message));
  for (const m of message.matchAll(/<(\w+)>/g)) names.add(`<${m[1]}>`);
  return [...names].sort();
}
