import { resolveTools } from '@superbaileys/bot-engine';
import { and, asc, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import { readHidden } from './ai-mcp.js';
import { globalTools, offeredTools, readAiSettings } from './ai-tools.js';
import { workspaceToday } from './bot-deal-data.js';
import type { Tx } from './client.js';
import { assertCanManage, CONTROL_CHARS } from './contacts.js';
import { type Actor, InboxError } from './inbox.js';
import { type Retention, retentionOf } from './retention.js';
import {
  aiAgentMcpTools,
  aiAgents,
  aiConnections,
  aiGlobalMcpServers,
  aiTranscription,
  botAgents,
  contacts,
  kbSearch,
  mcpServers,
  privacyRequests,
  stores,
  users,
  workspaces,
} from './schema.js';

// What people ask about their data and until when the workspace answers (93-privacy S5), who answers for it,
// and which other systems receive data (S7). A request holds no text: it would keep the data again.

export const REQUEST_KINDS = [
  'access',
  'copy',
  'correction',
  'erasure',
  'objection',
  'other',
] as const;
export type RequestKind = (typeof REQUEST_KINDS)[number];
export const REQUEST_OUTCOMES = ['done', 'legal_duty', 'identity', 'repeated'] as const;
export type RequestOutcome = (typeof REQUEST_OUTCOMES)[number];
export const PRIVACY_LAWS = ['lgpd', 'gdpr'] as const;
export type PrivacyLaw = (typeof PRIVACY_LAWS)[number];
export const LEGAL_BASES = ['contract', 'consent', 'legitimate_interest', 'legal_duty'] as const;
export type LegalBasis = (typeof LEGAL_BASES)[number];

export interface PrivacyDetails {
  law: PrivacyLaw;
  /** Who answers for the data: the workspace's legal name. */
  controller: string;
  contactEmail: string;
  basis: LegalBasis | null;
}

const NOTHING: PrivacyDetails = { law: 'lgpd', controller: '', contactEmail: '', basis: null };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function detailsOf(tx: Tx, workspaceId: string): Promise<PrivacyDetails> {
  const [c] = await tx
    .select({ privacy: workspaces.privacy })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  if (!c) throw new InboxError(404, 'not_found');
  return { ...NOTHING, ...(c.privacy as Partial<PrivacyDetails>) };
}

/** `GET /workspaces/:id/privacy`: the workspace's details, how many requests are open, who receives data and for how long it is kept. */
export async function workspacePrivacy(
  tx: Tx,
  actor: Actor,
  workspaceId: string,
): Promise<{
  details: PrivacyDetails;
  open: number;
  recipients: Recipient[];
  retention: Retention;
  workspace: string;
}> {
  assertCanManage(actor, workspaceId);
  const details = await detailsOf(tx, workspaceId);
  const [n] = await tx
    .select({ open: count() })
    .from(privacyRequests)
    .where(and(eq(privacyRequests.workspaceId, workspaceId), isNull(privacyRequests.outcome)));
  return {
    details,
    open: n?.open ?? 0,
    recipients: await recipientsOf(tx, workspaceId),
    retention: await retentionOf(tx, workspaceId),
    workspace: await nameOf(tx, workspaceId),
  };
}

async function nameOf(tx: Tx, workspaceId: string): Promise<string> {
  const [c] = await tx
    .select({ name: workspaces.name })
    .from(workspaces)
    .where(eq(workspaces.id, workspaceId));
  return c?.name ?? '';
}

/** `PUT /workspaces/:id/privacy` (criterion 28). Deadlines already given do not change with the law. */
export async function savePrivacy(
  tx: Tx,
  actor: Actor,
  workspaceId: string,
  input: PrivacyDetails,
): Promise<PrivacyDetails> {
  assertCanManage(actor, workspaceId);
  const before = await detailsOf(tx, workspaceId);
  const controller = input.controller.trim();
  const contactEmail = input.contactEmail.trim();
  if (controller.length > 200 || CONTROL_CHARS.test(controller))
    throw new InboxError(400, 'invalid_request');
  if (contactEmail && (contactEmail.length > 200 || !EMAIL.test(contactEmail)))
    throw new InboxError(422, 'invalid_email');
  const next: PrivacyDetails = { law: input.law, controller, contactEmail, basis: input.basis };
  const changed = (Object.keys(next) as (keyof PrivacyDetails)[]).filter(
    (k) => next[k] !== before[k],
  );
  if (changed.length === 0) return next;
  const [c] = await tx
    .update(workspaces)
    .set({ privacy: { ...next }, updatedAt: new Date() })
    .where(eq(workspaces.id, workspaceId))
    .returning();
  if (!c) throw new InboxError(404, 'not_found');
  await audit(tx, actor, {
    workspaceId,
    action: 'privacy.details',
    targetType: 'workspace',
    targetId: workspaceId,
    detail: { changed },
  });
  return next;
}

export interface PrivacyRequest {
  id: string;
  kind: RequestKind;
  /** Null: the contact was erased or deleted. */
  contact: { id: string; name: string | null; phone: string | null } | null;
  receivedOn: string;
  dueOn: string;
  late: boolean;
  outcome: RequestOutcome | null;
  closedAt: string | null;
  closedByName: string | null;
}

export const REQUESTS_PAGE = 50;

/** `GET /workspaces/:id/privacy/requests` (criterion 17): open ones first, by deadline. */
export async function listRequests(
  tx: Tx,
  actor: Actor,
  workspaceId: string,
  page = 1,
): Promise<{ items: PrivacyRequest[]; total: number; page: number; pageSize: number }> {
  assertCanManage(actor, workspaceId);
  const today = await workspaceToday(tx, workspaceId);
  const [n] = await tx
    .select({ total: count() })
    .from(privacyRequests)
    .where(eq(privacyRequests.workspaceId, workspaceId));
  const rows = await tx
    .select({
      r: privacyRequests,
      contact: { id: contacts.id, name: contacts.name, phone: contacts.phone },
      closedByName: users.name,
    })
    .from(privacyRequests)
    .leftJoin(contacts, eq(contacts.id, privacyRequests.contactId))
    .leftJoin(users, eq(users.id, privacyRequests.closedBy))
    .where(eq(privacyRequests.workspaceId, workspaceId))
    .orderBy(
      sql`${privacyRequests.outcome} is not null`,
      sql`case when ${privacyRequests.outcome} is null then ${privacyRequests.dueOn} end`,
      desc(privacyRequests.closedAt),
      asc(privacyRequests.id),
    )
    .limit(REQUESTS_PAGE)
    .offset((page - 1) * REQUESTS_PAGE);
  return {
    items: rows.map(({ r, contact, closedByName }) => ({
      id: r.id,
      kind: r.kind as RequestKind,
      contact: contact?.id ? contact : null,
      receivedOn: r.receivedOn,
      dueOn: r.dueOn,
      late: r.outcome === null && r.dueOn < today,
      outcome: r.outcome as RequestOutcome | null,
      closedAt: r.closedAt?.toISOString() ?? null,
      closedByName,
    })),
    total: n?.total ?? 0,
    page,
    pageSize: REQUESTS_PAGE,
  };
}

/** 15 days by the LGPD (art. 19), one month by the GDPR (art. 12). */
const dueOn = (law: PrivacyLaw, receivedOn: string) =>
  sql<string>`(${receivedOn}::date + ${law === 'gdpr' ? '1 month' : '15 days'}::interval)::date`;

/** `POST /workspaces/:id/privacy/requests` (criterion 18). */
export async function registerRequest(
  tx: Tx,
  actor: Actor,
  workspaceId: string,
  input: { contactId: string; kind: RequestKind; receivedOn: string },
): Promise<{ id: string }> {
  assertCanManage(actor, workspaceId);
  const [c] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, input.contactId), eq(contacts.workspaceId, workspaceId)))
    // an erasure or a merge at this moment ends first
    .for('share');
  if (!c) throw new InboxError(404, 'not_found');
  // The day is of who types it: in Europe or Asia it is already tomorrow for a workspace in Brazil.
  if (input.receivedOn > new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 10))
    throw new InboxError(422, 'date_in_future');
  return insert(tx, actor, c, { ...input, outcome: null });
}

async function insert(
  tx: Tx,
  actor: Actor,
  c: { id: string; workspaceId: string },
  r: { kind: RequestKind; receivedOn: string; outcome: RequestOutcome | null },
): Promise<{ id: string }> {
  const { law } = await detailsOf(tx, c.workspaceId);
  const of = { workspaceId: c.workspaceId };
  const [row] = await tx
    .insert(privacyRequests)
    .values({
      ...of,
      contactId: c.id,
      kind: r.kind,
      receivedOn: r.receivedOn,
      dueOn: dueOn(law, r.receivedOn),
      createdBy: actor.id,
      ...(r.outcome ? { outcome: r.outcome, closedAt: new Date(), closedBy: actor.id } : {}),
    })
    .returning({ id: privacyRequests.id });
  if (!row) throw new Error('the request was not stored');
  await audit(tx, actor, {
    ...of,
    action: 'privacy.request',
    targetType: 'privacy_request',
    targetId: row.id,
    detail: { kind: r.kind, ...(r.outcome ? { outcome: r.outcome } : {}) },
  });
  return row;
}

/** `POST /privacy-requests/:id/close` (criterion 19). */
export async function closeRequest(
  tx: Tx,
  actor: Actor,
  id: string,
  outcome: RequestOutcome,
): Promise<{ workspaceId: string }> {
  const [r] = await tx
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.id, id))
    .for('update');
  if (!r) throw new InboxError(404, 'not_found');
  assertCanManage(actor, r.workspaceId);
  if (r.outcome) throw new InboxError(409, 'request_closed');
  await close(tx, actor, r, outcome);
  return { workspaceId: r.workspaceId };
}

async function close(
  tx: Tx,
  actor: Actor,
  r: typeof privacyRequests.$inferSelect,
  outcome: RequestOutcome,
) {
  await tx
    .update(privacyRequests)
    .set({ outcome, closedAt: new Date(), closedBy: actor.id })
    .where(eq(privacyRequests.id, r.id));
  await audit(tx, actor, {
    workspaceId: r.workspaceId,
    action: 'privacy.request_close',
    targetType: 'privacy_request',
    targetId: r.id,
    detail: { kind: r.kind, outcome },
  });
}

/** What was asked was just done: closes the open requests of the kind, or registers one done (criterion 20). */
export async function fulfil(
  tx: Tx,
  actor: Actor,
  c: { id: string; workspaceId: string },
  kind: 'copy' | 'erasure',
): Promise<void> {
  const open = await tx
    .select()
    .from(privacyRequests)
    .where(
      and(
        eq(privacyRequests.contactId, c.id),
        eq(privacyRequests.kind, kind),
        isNull(privacyRequests.outcome),
      ),
    )
    .orderBy(asc(privacyRequests.id))
    .for('update');
  for (const r of open) await close(tx, actor, r, 'done');
  if (open.length === 0) {
    const receivedOn = await workspaceToday(tx, c.workspaceId);
    await insert(tx, actor, c, { kind, receivedOn, outcome: 'done' });
  }
}

// ---------------------------------------------------------------- who receives data (criterion 27)

export interface Recipient {
  kind: 'ai' | 'transcription' | 'knowledge' | 'web_search' | 'web_page' | 'mcp' | 'http' | 'store';
  /** The name the workspace gave it; empty when it has none. */
  name: string;
  /** Null when the address is only known when it is called. */
  host: string | null;
}

const hostOf = (url: string | null | undefined): string | null => {
  try {
    const { host } = new URL(url ?? '');
    return host && !host.includes('{') && !host.includes('%7b') ? host : null;
  } catch {
    return null;
  }
};

/** The addresses of the HTTP steps of a flow, whatever its version. */
function httpUrls(flow: unknown): string[] {
  const out: string[] = [];
  const walk = (v: unknown) => {
    if (Array.isArray(v)) return v.forEach(walk);
    if (!v || typeof v !== 'object') return;
    const step = v as { type?: unknown; url?: unknown };
    if (step.type === 'http' && typeof step.url === 'string') out.push(step.url);
    Object.values(v).forEach(walk);
  };
  walk(flow);
  return out;
}

/** The systems that receive data of contacts with what the workspace has on now. Nothing is typed by hand. */
export async function recipientsOf(tx: Tx, workspaceId: string): Promise<Recipient[]> {
  const agents = await tx
    .select({
      tools: aiAgents.tools,
      toolsOff: aiAgents.toolsOff,
      name: aiConnections.name,
      url: aiConnections.baseUrl,
    })
    .from(aiAgents)
    .innerJoin(aiConnections, eq(aiConnections.id, aiAgents.connectionId))
    .where(eq(aiAgents.workspaceId, workspaceId));
  const [voice] = await tx
    .select({ name: aiConnections.name, url: aiConnections.baseUrl })
    .from(aiTranscription)
    .innerJoin(aiConnections, eq(aiConnections.id, aiTranscription.connectionId))
    .where(and(eq(aiTranscription.workspaceId, workspaceId), eq(aiTranscription.enabled, true)));
  const [search] = await tx
    .select({ name: aiConnections.name, url: aiConnections.baseUrl })
    .from(kbSearch)
    .innerJoin(aiConnections, eq(aiConnections.id, kbSearch.connectionId))
    .where(eq(kbSearch.workspaceId, workspaceId));
  const hidden = await readHidden(tx, workspaceId);
  const servers = await tx
    .select({
      globalId: aiAgentMcpTools.globalServerId,
      name: sql<string>`coalesce(${mcpServers.name}, ${aiGlobalMcpServers.name})`,
      url: sql<string>`coalesce(${mcpServers.url}, ${aiGlobalMcpServers.url})`,
    })
    .from(aiAgentMcpTools)
    .leftJoin(mcpServers, eq(mcpServers.id, aiAgentMcpTools.serverId))
    .leftJoin(aiGlobalMcpServers, eq(aiGlobalMcpServers.id, aiAgentMcpTools.globalServerId))
    .where(eq(aiAgentMcpTools.workspaceId, workspaceId));
  const flows = await tx
    .select({ flow: botAgents.flow })
    .from(botAgents)
    .where(and(eq(botAgents.workspaceId, workspaceId), eq(botAgents.active, true)));
  const shops = await tx
    .select({ name: stores.storeName, url: stores.baseUrl })
    .from(stores)
    .where(and(eq(stores.workspaceId, workspaceId), eq(stores.active, true)));
  const instance = await readAiSettings(tx);
  const offered = offeredTools(
    agents.flatMap((a) => resolveTools(a, globalTools(instance))),
    instance,
    hidden.tool,
    shops.length > 0,
  );
  const all: Recipient[] = [
    ...agents.map((a) => ({ kind: 'ai' as const, name: a.name, host: hostOf(a.url) })),
    ...(voice
      ? [{ kind: 'transcription' as const, name: voice.name, host: hostOf(voice.url) }]
      : []),
    // what an agent asks may have what the customer wrote
    ...(search
      ? [{ kind: 'knowledge' as const, name: search.name, host: hostOf(search.url) }]
      : []),
    ...(offered.includes('search_web')
      ? [
          {
            kind: 'web_search' as const,
            name: instance.searchProvider === 'tavily' ? 'Tavily' : 'SearXNG',
            host:
              instance.searchProvider === 'tavily' ? 'api.tavily.com' : hostOf(instance.searchUrl),
          },
        ]
      : []),
    ...(offered.includes('read_page') ? [{ kind: 'web_page' as const, name: '', host: null }] : []),
    ...servers
      .filter((s) => !s.globalId || !hidden.mcp.has(s.globalId))
      .map((s) => ({ kind: 'mcp' as const, name: s.name, host: hostOf(s.url) })),
    ...flows
      .flatMap((f) => httpUrls(f.flow))
      .map((url) => ({ kind: 'http' as const, name: '', host: hostOf(url) })),
    ...shops.map((s) => ({ kind: 'store' as const, name: s.name ?? '', host: hostOf(s.url) })),
  ];
  const once = new Map(all.map((r) => [`${r.kind} ${r.name} ${r.host}`, r]));
  return [...once.values()];
}
