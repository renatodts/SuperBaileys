import { and, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import type { BotEndReason } from './bot.js';
import type { Tx } from './client.js';
import { assertCanManage } from './contacts.js';
import { type Actor, InboxError } from './inbox.js';
import { botAgents, botRuns, workspaces } from './schema.js';

// Bot reports (33-bot-fixes-reports S3, AD-050): counts of a workspace's bot runs per flow and
// period, read from `bot_runs` only. Counts, ids and names leave this file; never message text or
// contact data (Must never).

/** Longest period one request may ask for (criterion 15). */
export const REPORT_DAYS_MAX = 366;

export type ReportBucket = 'finished' | 'handedOff' | 'failed' | 'human' | 'stopped';

/** Door 3: the one bucket of an ended run's reason; `active` while it has no end. */
const BUCKETS: Record<BotEndReason, ReportBucket> = {
  end: 'finished',
  handoff: 'handedOff',
  customer_asked: 'handedOff',
  limit: 'failed',
  daily_limit: 'failed',
  invalid_answer: 'failed',
  loop: 'failed',
  idle: 'failed',
  ai_error: 'failed',
  ai_budget: 'failed',
  http_error: 'failed',
  human: 'human',
  agent_off: 'stopped',
  conversation_off: 'stopped',
  flow_changed: 'stopped',
};

export function reportBucket(reason: string | null, closed = false): ReportBucket | 'active' {
  if (reason === null) return 'active';
  // the bot closed the service by itself, as its flow asks (134-continuous-bot criterion 9)
  if (closed) return 'finished';
  // a reason a later feature adds and this table misses still counts, as stopped
  return BUCKETS[reason as BotEndReason] ?? 'stopped';
}

export type ReportBy = 'start' | 'end';

export interface ReportRow {
  /** The flow agent; null when it was deleted and only its stored name is left. */
  agentId: string | null;
  name: string;
  deleted: boolean;
  /** Not even a name is left of it: the panel says so (65-i18n-web criterion 10). */
  unnamed?: true;
  runs: number;
  finished: number;
  handedOff: number;
  failed: number;
  human: number;
  stopped: number;
  active: number;
  /** Whole percent of runs that finished, or null with no runs. */
  finishedPct: number | null;
  reasons: Record<string, number>;
}

export interface BotReport {
  workspace: { id: string; name: string; timezone: string };
  from: string;
  to: string;
  by: ReportBy;
  totals: ReportRow;
  agents: ReportRow[];
}

const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** A real calendar date `YYYY-MM-DD` as a UTC midnight, or null. */
function dayOf(s: string): Date | null {
  const m = DATE.exec(s);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === s ? d : null;
}

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** Today's date in a time zone, `YYYY-MM-DD`. */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

export type PeriodInput = { from: string; to: string } | { days: number };

/**
 * The period of a request (criteria 15, 19): `from`..`to` inclusive, or the last `days` days
 * ending today in the workspace's time zone; null when it is not a valid period.
 */
export function reportPeriod(
  input: PeriodInput,
  timeZone: string,
  now: Date = new Date(),
): { from: string; to: string } | null {
  if ('days' in input) {
    if (!Number.isInteger(input.days) || input.days < 1 || input.days > REPORT_DAYS_MAX) {
      return null;
    }
    const to = dayOf(todayIn(timeZone, now)) as Date;
    const from = new Date(to.getTime() - (input.days - 1) * 86_400_000);
    return { from: iso(from), to: iso(to) };
  }
  const from = dayOf(input.from);
  const to = dayOf(input.to);
  if (!from || !to || from > to) return null;
  const days = Math.round((to.getTime() - from.getTime()) / 86_400_000) + 1;
  if (days > REPORT_DAYS_MAX) return null;
  return { from: input.from, to: input.to };
}

const emptyRow = (agentId: string | null, name: string, deleted: boolean): ReportRow => ({
  agentId,
  name,
  deleted,
  runs: 0,
  finished: 0,
  handedOff: 0,
  failed: 0,
  human: 0,
  stopped: 0,
  active: 0,
  finishedPct: null,
  reasons: {},
});

function add(row: ReportRow, reason: string | null, n: number, closed: boolean) {
  row.runs += n;
  const bucket = reportBucket(reason, closed);
  row[bucket] += n;
  if (reason !== null) row.reasons[reason] = (row.reasons[reason] ?? 0) + n;
}

const pct = (row: ReportRow) =>
  row.runs === 0 ? null : Math.round((row.finished * 100) / row.runs);

/**
 * The report (criteria 14-17): every run of the workspace that started in the period, in the
 * workspace's time zone, grouped by the flow that started it (`by: 'start'`) or the flow it ended in
 * (`by: 'end'`, `state.flowId`), most runs first, then name.
 */
export async function botReport(
  tx: Tx,
  actor: Actor,
  input: { workspaceId: string; by?: ReportBy } & PeriodInput,
  now: Date = new Date(),
): Promise<BotReport> {
  assertCanManage(actor, input.workspaceId);
  const [co] = await tx
    .select({ id: workspaces.id, name: workspaces.name, timezone: workspaces.timezone })
    .from(workspaces)
    .where(eq(workspaces.id, input.workspaceId));
  if (!co) throw new InboxError(404, 'not_found');
  const period = reportPeriod(input, co.timezone, now);
  if (!period) throw new InboxError(400, 'invalid_request');
  const by: ReportBy = input.by ?? 'start';
  const tz = co.timezone;
  const start = sql`(${period.from}::date)::timestamp at time zone ${tz}`;
  const end = sql`(${period.to}::date + 1)::timestamp at time zone ${tz}`;
  const key =
    by === 'end'
      ? sql<string | null>`coalesce(${botRuns.state}->>'flowId', ${botRuns.agentId}::text)`
      : sql<string | null>`${botRuns.agentId}::text`;
  const closed = sql<boolean>`(${botRuns.state}->>'closed' is not distinct from 'true')`;
  const rows = await tx
    .select({
      key,
      agentName: botRuns.agentName,
      reason: botRuns.endReason,
      closed,
      n: sql<number>`count(*)::int`,
    })
    .from(botRuns)
    .where(
      and(
        eq(botRuns.workspaceId, co.id),
        gte(botRuns.startedAt, start),
        lt(botRuns.startedAt, end),
      ),
    )
    .groupBy(key, botRuns.agentName, botRuns.endReason, closed);

  const ids = [...new Set(rows.map((r) => r.key).filter((k): k is string => !!k))];
  const agents = ids.length
    ? await tx
        .select({ id: botAgents.id, name: botAgents.name })
        .from(botAgents)
        .where(and(eq(botAgents.workspaceId, co.id), inArray(botAgents.id, ids)))
    : [];
  const names = new Map(agents.map((a) => [a.id, a.name]));

  const groups = new Map<string, ReportRow>();
  const totals = emptyRow(null, 'Total', false);
  for (const r of rows) {
    let groupKey: string;
    let row: ReportRow | undefined;
    if (r.key && names.has(r.key)) {
      groupKey = `id:${r.key}`;
      row = groups.get(groupKey) ?? emptyRow(r.key, names.get(r.key) as string, false);
    } else if (r.key && by === 'end') {
      // the run ended in a flow that was deleted since
      groupKey = `gone:${r.key}`;
      row = groups.get(groupKey) ?? {
        ...emptyRow(null, 'Fluxo excluído', true),
        unnamed: true,
      };
    } else {
      // the agent was deleted: its runs keep the name they were stored with
      groupKey = `name:${r.agentName}`;
      row = groups.get(groupKey) ?? emptyRow(null, r.agentName, true);
    }
    groups.set(groupKey, row);
    add(row, r.reason, r.n, r.closed);
    add(totals, r.reason, r.n, r.closed);
  }
  const list = [...groups.values()];
  for (const row of list) row.finishedPct = pct(row);
  totals.finishedPct = pct(totals);
  list.sort((a, b) => b.runs - a.runs || a.name.localeCompare(b.name, 'pt-BR'));
  return { workspace: co, from: period.from, to: period.to, by, totals, agents: list };
}
