import {
  type DealData,
  type DealDataSpec,
  type DealNote,
  FIELD_ARG,
  foldName,
  storedText,
} from '@superbaileys/bot-engine';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from './client.js';
import { tryDealFieldsLock } from './contacts.js';
import { getCurrency } from './currency.js';
import { dayIn, dealFieldRows } from './deals.js';
import {
  type FieldType,
  type FieldValue,
  fieldHint,
  optionsOf,
  parseFieldValue,
} from './field-values.js';
import { listWorkspaceAssignees } from './inbox.js';
import { dealFields, deals, users, workspaces } from './schema.js';

// The owner, the expected close date and the deal fields a bot fills (87-bot-deal-fields): the one
// reading of them against the workspace, for the "Deal" step, "Test" and the AI's deal tools.

/** What an AI agent may fill besides the keys of `deal_fields`, which never begin with `$` (door 2). */
export const OWNER_PICK = '$owner';
export const CLOSE_ON_PICK = '$closeOn';
const DEFAULT_ZONE = 'America/Sao_Paulo';

export interface DealFieldFill {
  key: string;
  label: string;
  type: FieldType;
  value: FieldValue;
}
export interface ReadDealData {
  owner?: { id: string; name: string };
  closeOn?: string;
  fields: DealFieldFill[];
  /** What did not fit, by the notes of the deal's history. */
  missed: DealNote[];
}

/** Today where the workspace is, `YYYY-MM-DD`. */
export async function workspaceToday(tx: Tx, workspaceId: string): Promise<string> {
  const [co] = await tx
    .select({ timezone: workspaces.timezone })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  try {
    return dayIn(co?.timezone ?? DEFAULT_ZONE);
  } catch {
    return dayIn(DEFAULT_ZONE);
  }
}

const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** "31/01/2027" as `2027-01-31`; anything else as it came. */
const isoDay = (raw: string) => {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(raw.trim());
  return m ? `${m[3]}-${m[2]?.padStart(2, '0')}-${m[1]?.padStart(2, '0')}` : raw;
};

/** The one person a text names, by name or e-mail; e-mails never leave this query. */
async function ownerOf(tx: Tx, workspaceId: string, wanted: NonNullable<DealData['owner']>) {
  const people = await listWorkspaceAssignees(tx, workspaceId);
  if ('id' in wanted) return people.find((p) => p.id === wanted.id);
  const named = people.filter((p) => foldName(p.name) === foldName(wanted.name));
  if (named.length > 0 || !wanted.name.includes('@')) {
    return named.length === 1 ? named[0] : undefined;
  }
  const ids = people.map((p) => p.id);
  if (ids.length === 0) return undefined;
  const [hit] = await tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(inArray(users.id, ids), sql`lower(${users.email}) = ${wanted.name.trim().toLowerCase()}`),
    );
  return people.find((p) => p.id === hit?.id);
}

/**
 * Reads each datum apart (criterion 4): what does not fit goes to `missed` and never stops the rest.
 * The caller writes the fields in the same transaction, under the lock taken here.
 */
export async function readDealData(
  tx: Tx,
  workspaceId: string,
  data: DealData | undefined,
  /** The deal's present values: a choice the workspace removed is still accepted where it is. */
  current: Record<string, unknown> = {},
): Promise<ReadDealData> {
  const out: ReadDealData = { fields: [], missed: [] };
  if (!data) return out;
  if (data.owner) {
    const owner = await ownerOf(tx, workspaceId, data.owner);
    if (owner) out.owner = owner;
    else out.missed.push('owner');
  }
  if (data.closeOn) {
    const today = await workspaceToday(tx, workspaceId);
    if ('days' in data.closeOn) out.closeOn = addDays(today, data.closeOn.days);
    else {
      const day = parseFieldValue({ type: 'date' }, isoDay(data.closeOn.day));
      if (day.ok && typeof day.value === 'string' && day.value >= today) out.closeOn = day.value;
      else out.missed.push('closeOn');
    }
  }
  if (data.fields?.length) {
    const held = await tryDealFieldsLock(tx, workspaceId);
    const defs = await dealFieldRows(tx, workspaceId);
    const currency = await getCurrency(tx);
    for (const f of data.fields) {
      const def = defs.find((d) => d.key === f.key);
      if (!def) {
        out.missed.push(`field:${f.key}`);
        continue;
      }
      if (!f.value.trim()) continue;
      const raw = def.type === 'date' ? isoDay(f.value) : f.value;
      const parsed = parseFieldValue(
        { type: def.type, options: optionsOf(def) },
        raw,
        currency,
        current[def.key],
      );
      if (held && parsed.ok && parsed.value !== null) {
        out.fields.push({ key: def.key, label: def.label, type: def.type, value: parsed.value });
      } else out.missed.push(`field:${def.label}`);
    }
  }
  return out;
}

/**
 * What was filled, for the run's actions, which every later agent of the run reads: names of the data,
 * never a value (Q6 of 87-bot-deal-fields, 12). '' = nothing.
 */
export function filledText(r: ReadDealData): string {
  const parts = [
    ...(r.owner ? ['responsável'] : []),
    ...(r.closeOn ? ['previsão'] : []),
    ...r.fields.map((f) => f.label),
  ];
  return parts.length > 0 ? `. Dados: ${parts.join(', ')}` : '';
}

/** A datum's name for the AI and the internal note. */
export const datumName = (note: DealNote) =>
  note === 'owner' ? 'responsável' : note === 'closeOn' ? 'previsão' : note.replace(/^field:/, '');

const WEEKDAY = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', timeZone: 'UTC' });

/** What a model may fill, as the workspace has it now; undefined when nothing is left of it. */
export async function dealDataSpec(
  tx: Tx,
  workspaceId: string,
  want: {
    owner?: { about?: string | undefined } | undefined;
    closeOn?: { about?: string | undefined } | undefined;
    fields: readonly { key: string; about?: string | undefined }[];
  },
): Promise<DealDataSpec | undefined> {
  if (!want.owner && !want.closeOn && want.fields.length === 0) return undefined;
  const spec: DealDataSpec = { fields: [] };
  if (want.owner) {
    const names = (await listWorkspaceAssignees(tx, workspaceId)).map((p) => p.name);
    // two people with one name can't be told apart, so neither is offered
    const once = names.filter((n) => names.filter((x) => foldName(x) === foldName(n)).length === 1);
    spec.owner = { names: once, about: want.owner.about };
  }
  if (want.closeOn) {
    const today = await workspaceToday(tx, workspaceId);
    const weekday = WEEKDAY.format(new Date(`${today}T00:00:00Z`));
    spec.closeOn = { today: `${weekday}, ${today}`, about: want.closeOn.about };
  }
  if (want.fields.length > 0) {
    const defs = await dealFieldRows(tx, workspaceId);
    const currency = await getCurrency(tx);
    spec.fields = defs.flatMap((d) => {
      const f = want.fields.find((w) => w.key === d.key);
      const hint = fieldHint({ type: d.type, options: optionsOf(d) }, currency);
      return f ? [{ key: d.key, label: d.label, hint, about: f.about }] : [];
    });
  }
  return spec;
}

/** An agent's picks as what its tools may fill (criterion 10). */
export const picksOf = (picks: readonly string[]) => ({
  owner: picks.includes(OWNER_PICK) ? {} : undefined,
  closeOn: picks.includes(CLOSE_ON_PICK) ? {} : undefined,
  fields: picks.filter((k) => !k.startsWith('$')).map((key) => ({ key })),
});

/** The call's arguments as data to read, and the names of those the agent did not pick. */
export function dataOfArgs(picks: readonly string[], args: Record<string, string>) {
  const data: DealData = {};
  const refused: string[] = [];
  const owner = args.owner?.trim();
  const day = args.close_on?.trim();
  if (owner) {
    if (picks.includes(OWNER_PICK)) data.owner = { name: owner };
    else refused.push('responsável');
  }
  if (day) {
    if (picks.includes(CLOSE_ON_PICK)) data.closeOn = { day };
    else refused.push('previsão');
  }
  const fields: { key: string; value: string }[] = [];
  for (const [k, value] of Object.entries(args)) {
    if (!k.startsWith(FIELD_ARG) || !value.trim()) continue;
    const key = k.slice(FIELD_ARG.length);
    if (picks.includes(key)) fields.push({ key, value });
    else refused.push(key);
  }
  if (fields.length > 0) data.fields = fields;
  return { data, refused };
}

/** The picks that are of the workspace, for a check or to drop those deleted since (criterion 9). */
export async function realPicks(tx: Tx, workspaceId: string, picks: readonly string[]) {
  const keys = picks.filter((k) => !k.startsWith('$'));
  const rows =
    keys.length > 0
      ? await tx
          .select({ key: dealFields.key })
          .from(dealFields)
          .where(and(eq(dealFields.workspaceId, workspaceId), inArray(dealFields.key, keys)))
      : [];
  const real = new Set([OWNER_PICK, CLOSE_ON_PICK, ...rows.map((r) => r.key)]);
  return picks.filter((k) => real.has(k));
}

/** The picked data of the contact's open deals, which a web search must not carry (12). */
export async function dealPrivacy(
  tx: Tx,
  contactId: string,
  picks: readonly string[],
): Promise<string[]> {
  if (picks.length === 0) return [];
  const want = picksOf(picks);
  const keys = want.fields.map((f) => f.key);
  const open = await tx
    .select({ values: deals.customFields, owner: users.name, closeOn: deals.expectedCloseOn })
    .from(deals)
    .leftJoin(users, eq(users.id, deals.ownerUserId))
    .where(and(eq(deals.contactId, contactId), eq(deals.status, 'open')));
  return open.flatMap((d) => {
    const values = d.values as Record<string, unknown>;
    const own = [
      ...(want.owner && d.owner ? [d.owner] : []),
      ...(want.closeOn && d.closeOn ? [d.closeOn, d.closeOn.split('-').reverse().join('/')] : []),
    ];
    const filled = keys.flatMap((k) => {
      const v = values[k];
      return (Array.isArray(v) ? v : [v]).map((x) => storedText(x)).filter(Boolean);
    });
    return [...own, ...filled];
  });
}
