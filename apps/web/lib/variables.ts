// The variables of a flow on the screen (96-flow-variables): what the list offers, where it opens in
// a text and what a pick writes. Which variables a step can use is decided in the bot engine, the
// same file the api checks a save with.

import {
  knownVariables,
  NAME_VARIABLE,
  type Outside,
  runVariables,
  type SavedVariable,
  savedVariables,
  splitVariables,
} from '@superbaileys/bot-engine/variables';
import { type Flow, type Step, stepLabels } from './bots';
import type { FieldDef } from './crm';
import type { Translate } from './i18n';
import type { Webhook } from './webhooks';

export type { Outside } from '@superbaileys/bot-engine/variables';
export {
  knownVariables,
  missingIn,
  type OutsideVariable,
  splitVariables,
} from '@superbaileys/bot-engine/variables';

/** One row of the list. */
export interface VariableChoice {
  name: string;
  /** What the person reads: a field's label, else the variable itself. */
  label: string;
  /** Where the value comes from. */
  source?: string;
  /** The heading it goes under; a short list has none. */
  group?: 'contact' | 'service';
}

/** What a step's texts can use, ready for `VariableField`. */
export interface StepVariables {
  choices: VariableChoice[];
  /** What a condition may look at. */
  service: VariableChoice[];
  /** Absent while the contact's fields are being read: nothing is called missing. */
  known?: ReadonlySet<string> | undefined;
  /** The ones a condition may look at. */
  run?: ReadonlySet<string> | undefined;
}

/** The own webhooks as they are on the screen now, once read; the api's answer until then. */
export function liveOutside(outside: Outside | undefined, own: Webhook[] | null): Outside {
  const { vars, loops } = outside ?? { vars: [], loops: false };
  if (!own) return { vars, loops };
  return {
    loops,
    vars: [
      ...own.flatMap((w) =>
        w.vars.map((v) => ({
          name: v.name,
          from: 'webhook' as const,
          label: w.name,
          own: true as const,
        })),
      ),
      ...vars.filter((v) => !v.own),
    ],
  };
}

/** The variables of the service a step can use: what a condition may look at. */
export function serviceChoices(
  tr: Translate,
  flow: Flow,
  stepId: string,
  outside: Outside,
): VariableChoice[] {
  const saved: SavedVariable[] = savedVariables(flow, outside.loops).get(stepId) ?? [];
  const from = (v: SavedVariable) => {
    const step = flow.steps[v.stepId] as Step;
    return `${stepLabels(tr)[step.type]} · ${v.stepId}`;
  };
  const list = [
    ...saved.filter((v) => !v.field).map((v) => ({ name: v.name, source: from(v) })),
    ...outside.vars.map((v) => ({
      name: v.name,
      source: `${tr(v.from === 'webhook' ? 'flow.variableWebhook' : 'common.flow')} · ${v.label}`,
    })),
  ];
  return list
    .filter((v, i) => v.name && list.findIndex((x) => x.name === v.name) === i)
    .map((v) => ({ ...v, label: v.name, group: 'service' }));
}

/** Everything a step's texts can use; a service variable hides the contact field of its name. */
export function stepChoices(
  tr: Translate,
  flow: Flow,
  stepId: string,
  outside: Outside,
  fields: FieldDef[],
): VariableChoice[] {
  // in a text `{{nome}}` is always the contact's name, whatever a step saved
  const service = serviceChoices(tr, flow, stepId, outside).filter((v) => v.name !== NAME_VARIABLE);
  // what this service saved comes first: a contact may have dozens of fields
  return [
    ...service,
    { name: NAME_VARIABLE, label: tr('flow.contactsName'), group: 'contact' },
    ...fields
      .filter((f) => !service.some((s) => s.name === f.key))
      .map((f) => ({ name: f.key, label: f.label, group: 'contact' as const })),
  ];
}

/** The list of a step and what is known of it, for its panel. */
export function stepVariables(
  tr: Translate,
  flow: Flow,
  stepId: string,
  outside: Outside,
  fields: FieldDef[],
  known: ReadonlyMap<string, ReadonlySet<string>> | undefined,
): StepVariables {
  return {
    choices: stepChoices(tr, flow, stepId, outside, fields),
    service: serviceChoices(tr, flow, stepId, outside),
    known: known?.get(stepId),
    run: known && runVariables(flow, outside).get(stepId),
  };
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();

/** The rows that match what was typed after the braces. */
export function matchChoices(choices: VariableChoice[], query: string): VariableChoice[] {
  const q = fold(query);
  return choices.filter((c) => !q || fold(c.name).includes(q) || fold(c.label).includes(q));
}

/** The part of a text a pick replaces. */
export interface Slot {
  from: number;
  to: number;
  query: string;
}

/**
 * The variable being typed at the cursor: from its braces to the cursor, or to its end when only the
 * rest of a name is left. `loose`: with no name yet, braces after the cursor are the JSON's own.
 */
export function slotAt(text: string, caret: number, loose = false): Slot | null {
  const before = /\{\{([^{}\n]*)$/.exec(text.slice(0, caret));
  if (!before) return null;
  const rest = /^([a-z0-9_]*)[ \t]*\}\}/i.exec(text.slice(caret));
  const after = loose && !before[1] && !rest?.[1] ? null : rest;
  return {
    from: before.index,
    to: caret + (after?.[0].length ?? 0),
    query: before[1] as string,
  };
}

/** The whole variable the cursor was put in, to swap it: the list opens with every choice. */
export function slotToSwap(text: string, caret: number): Slot | null {
  const part = splitVariables(text).find(
    (p) => p.variable && p.from < caret && caret < p.from + p.text.length,
  );
  return part ? { from: part.from, to: part.from + part.text.length, query: '' } : null;
}

/** A one-line text of at most `max` characters that never ends inside a variable. */
export function cutText(text: string, max: number): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const end = max - 1;
  const inside = splitVariables(t).find(
    (p) => p.variable && p.from < end && end < p.from + p.text.length,
  );
  return `${t.slice(0, inside?.from ?? end)}…`;
}

/** Where the list goes: under the line of its place, or over it when there is more room there. */
export function placeList(
  at: { left: number; top: number; bottom: number },
  list: { width: number; height: number },
  view: { left: number; top: number; width: number; height: number },
): { left: number; top: number; maxHeight: number } {
  const GAP = 6;
  const EDGE = 8;
  const under = view.top + view.height - EDGE - (at.bottom + GAP);
  const over = at.top - GAP - (view.top + EDGE);
  const below = under >= list.height || under >= over;
  const maxHeight = Math.max(80, Math.min(list.height, below ? under : over));
  const right = view.left + view.width - EDGE - list.width;
  return {
    left: Math.round(Math.max(view.left + EDGE, Math.min(at.left, right))),
    top: Math.round(below ? at.bottom + GAP : at.top - GAP - maxHeight),
    maxHeight: Math.round(maxHeight),
  };
}
