// The owner, the expected close date and the deal fields as arguments of a tool (86-bot-deal-fields
// door 3): one shape for the fill of the "Negócio" step and the AI's two deal tools.

/** A deal field's argument is this and its key. */
export const FIELD_ARG = 'campo_';
/** People told to the model. */
const PEOPLE_MAX = 100;
/** Longer than any field takes, so a value too long is refused and never cut. */
const ARG_MAX = 2000;

/** What the model may fill, with what the company has now. */
export interface DealDataSpec {
  /** Names of the people who may own the deal; absent = the owner is not asked for. */
  owner?: { names: readonly string[]; about?: string | undefined };
  /** `today` as the model reads it, like "terça-feira, 2026-12-22". */
  closeOn?: { today: string; about?: string | undefined };
  fields: readonly { key: string; label: string; hint: string; about?: string | undefined }[];
}

export function dealDataProps(s: DealDataSpec): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const add = (key: string, base: string, about: string | undefined, more: object = {}) => {
    const hint = about?.trim();
    out[key] = { type: 'string', description: hint ? `${base} ${hint}` : base, ...more };
  };
  if (s.owner && s.owner.names.length > 0) {
    add('responsavel', 'Pessoa da equipe responsável pelo negócio.', s.owner.about, {
      enum: s.owner.names.slice(0, PEOPLE_MAX),
    });
  }
  if (s.closeOn) {
    add(
      'previsao',
      `Data prevista de fechamento, AAAA-MM-DD, de hoje em diante. Hoje é ${s.closeOn.today}.`,
      s.closeOn.about,
    );
  }
  for (const f of s.fields) {
    add(`${FIELD_ARG}${f.key}`, `${f.label}${f.hint ? `: ${f.hint}` : ''}.`, f.about);
  }
  return out;
}

/** A value of the model as text, in the form it came: a yes or no and a list of choices too. */
export function argText(v: unknown): string | undefined {
  const one = (x: unknown) =>
    typeof x === 'string'
      ? x.trim()
      : typeof x === 'boolean' || (typeof x === 'number' && Number.isFinite(x))
        ? String(x)
        : '';
  const text = Array.isArray(v) ? v.map(one).filter(Boolean).join(' | ') : one(v);
  return text ? text.slice(0, ARG_MAX) : undefined;
}
