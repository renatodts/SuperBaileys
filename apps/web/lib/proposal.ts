// What the bot builder proposes, said in the reader's language (50-bot-builder criterion 11,
// 65-i18n-web criterion 10). The api sends each line as a code and its values; a plain text was
// written by a person or by the model and stays as it is.

import { type MessageKey, messageOf, type Translate } from './i18n';
import { toolName } from './server-text';

export type PreviewText =
  string | { code: string; values?: Record<string, PreviewText | PreviewText[]>; next?: string };

const textOf = (tr: Translate, code: string, values: Record<string, string>): string => {
  const key = `proposal.${code}` as MessageKey;
  // a code this page does not know yet still shows what it is about
  return messageOf(tr.locale, key) === key ? Object.values(values).join(' ') : tr(key, values);
};

export function proposalText(tr: Translate, t: PreviewText): string {
  if (typeof t === 'string') return t;
  const values = Object.fromEntries(
    Object.entries(t.values ?? {}).map(([k, v]) => [
      k,
      Array.isArray(v)
        ? v.map((x) => proposalText(tr, x)).join(k === 'fields' ? '; ' : ', ')
        : proposalText(tr, v),
    ]),
  );
  if (t.code === 'tool') return toolName(tr, { id: values.id ?? '' });
  return `${textOf(tr, t.code, values)}${t.next ? ` → ${t.next}` : ''}`;
}

/** The lines of a step. */
export const proposalLines = (tr: Translate, lines: PreviewText[]): string =>
  lines.map((l) => proposalText(tr, l)).join('\n');

/** The name of a setting or a list that changes. */
export const proposalField = (tr: Translate, field: string): string => textOf(tr, field, { field });

export interface Dropped {
  name: string;
  kinds: string[];
}
/** What an undo left out: "Lia: tags, fields". */
export const droppedText = (tr: Translate, d: Dropped): string =>
  tr('proposal.droppedFrom', {
    name: d.name,
    kinds: d.kinds.map((k) => proposalField(tr, k)).join(', '),
  });
