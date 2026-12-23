import { resolveTools } from '@superbaileys/bot-engine';
import { and, asc, count, desc, eq, isNull, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import { readHidden } from './ai-mcp.js';
import { globalTools, offeredTools, readAiSettings } from './ai-tools.js';
import { companyToday } from './bot-deal-data.js';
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
  companies,
  contacts,
  mcpServers,
  privacyRequests,
  stores,
  users,
} from './schema.js';

// What people ask about their data and until when the company answers (93-privacy S5), who answers for it,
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
  /** Who answers for the data: the company's legal name. */
  controller: string;
  contactEmail: string;
  basis: LegalBasis | null;
}

const NOTHING: PrivacyDetails = { law: 'lgpd', controller: '', contactEmail: '', basis: null };
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function detailsOf(tx: Tx, companyId: string): Promise<PrivacyDetails> {
  const [c] = await tx
    .select({ privacy: companies.privacy })
    .from(companies)
    .where(eq(companies.id, companyId));
  if (!c) throw new InboxError(404, 'not_found');
  return { ...NOTHING, ...(c.privacy as Partial<PrivacyDetails>) };
}

/** `GET /companies/:id/privacy`: the company's details, how many requests are open, who receives data and for how long it is kept. */
export async function companyPrivacy(
  tx: Tx,
  actor: Actor,
  companyId: string,
): Promise<{
  details: PrivacyDetails;
  open: number;
  recipients: Recipient[];
  retention: Retention;
  company: string;
}> {
  assertCanManage(actor, companyId);
  const details = await detailsOf(tx, companyId);
  const [n] = await tx
    .select({ open: count() })
    .from(privacyRequests)
    .where(and(eq(privacyRequests.companyId, companyId), isNull(privacyRequests.outcome)));
  return {
    details,
    open: n?.open ?? 0,
    recipients: await recipientsOf(tx, companyId),
    retention: await retentionOf(tx, companyId),
    company: await nameOf(tx, companyId),
  };
}

async function nameOf(tx: Tx, companyId: string): Promise<string> {
  const [c] = await tx
    .select({ name: companies.name })
    .from(companies)
    .where(eq(companies.id, companyId));
  return c?.name ?? '';
}

/** `PUT /companies/:id/privacy` (criterion 28). Deadlines already given do not change with the law. */
export async function savePrivacy(
  tx: Tx,
  actor: Actor,
  companyId: string,
  input: PrivacyDetails,
): Promise<PrivacyDetails> {
  assertCanManage(actor, companyId);
  const before = await detailsOf(tx, companyId);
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
    .update(companies)
    .set({ privacy: { ...next }, updatedAt: new Date() })
    .where(eq(companies.id, companyId))
    .returning();
  if (!c) throw new InboxError(404, 'not_found');
  await audit(tx, actor, {
    agencyId: c.agencyId,
    companyId,
    action: 'privacy.details',
    targetType: 'company',
    targetId: companyId,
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

/** `GET /companies/:id/privacy/requests` (criterion 17): open ones first, by deadline. */
export async function listRequests(
  tx: Tx,
  actor: Actor,
  companyId: string,
  page = 1,
): Promise<{ items: PrivacyRequest[]; total: number; page: number; pageSize: number }> {
  assertCanManage(actor, companyId);
  const today = await companyToday(tx, companyId);
  const [n] = await tx
    .select({ total: count() })
    .from(privacyRequests)
    .where(eq(privacyRequests.companyId, companyId));
  const rows = await tx
    .select({
      r: privacyRequests,
      contact: { id: contacts.id, name: contacts.name, phone: contacts.phone },
      closedByName: users.name,
    })
    .from(privacyRequests)
    .leftJoin(contacts, eq(contacts.id, privacyRequests.contactId))
    .leftJoin(users, eq(users.id, privacyRequests.closedBy))
    .where(eq(privacyRequests.companyId, companyId))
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

/** `POST /companies/:id/privacy/requests` (criterion 18). */
export async function registerRequest(
  tx: Tx,
  actor: Actor,
  companyId: string,
  input: { contactId: string; kind: RequestKind; receivedOn: string },
): Promise<{ id: string }> {
  assertCanManage(actor, companyId);
  const [c] = await tx
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, input.contactId), eq(contacts.companyId, companyId)))
    // an erasure or a merge at this moment ends first
    .for('share');
  if (!c) throw new InboxError(404, 'not_found');
  // The day is of who types it: in Europe or Asia it is already tomorrow for a company in Brazil.
  if (input.receivedOn > new Date(Date.now() + 14 * 3_600_000).toISOString().slice(0, 10))
    throw new InboxError(422, 'date_in_future');
  return insert(tx, actor, c, { ...input, outcome: null });
}

async function insert(
  tx: Tx,
  actor: Actor,
  c: { id: string; agencyId: string; companyId: string },
  r: { kind: RequestKind; receivedOn: string; outcome: RequestOutcome | null },
): Promise<{ id: string }> {
  const { law } = await detailsOf(tx, c.companyId);
  const of = { agencyId: c.agencyId, companyId: c.companyId };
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
): Promise<{ companyId: string }> {
  const [r] = await tx
    .select()
    .from(privacyRequests)
    .where(eq(privacyRequests.id, id))
    .for('update');
  if (!r) throw new InboxError(404, 'not_found');
  assertCanManage(actor, r.companyId);
  if (r.outcome) throw new InboxError(409, 'request_closed');
  await close(tx, actor, r, outcome);
  return { companyId: r.companyId };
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
    agencyId: r.agencyId,
    companyId: r.companyId,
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
  c: { id: string; agencyId: string; companyId: string },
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
    const receivedOn = await companyToday(tx, c.companyId);
    await insert(tx, actor, c, { kind, receivedOn, outcome: 'done' });
  }
}

// ---------------------------------------------------------------- who receives data (criterion 27)

export interface Recipient {
  kind: 'ai' | 'transcription' | 'web_search' | 'web_page' | 'mcp' | 'http' | 'store';
  /** The name the company or the agency gave it; empty when it has none. */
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

/** The systems that receive data of contacts with what the company has on now. Nothing is typed by hand. */
export async function recipientsOf(tx: Tx, companyId: string): Promise<Recipient[]> {
  const agents = await tx
    .select({
      tools: aiAgents.tools,
      toolsOff: aiAgents.toolsOff,
      name: aiConnections.name,
      url: aiConnections.baseUrl,
    })
    .from(aiAgents)
    .innerJoin(aiConnections, eq(aiConnections.id, aiAgents.connectionId))
    .where(eq(aiAgents.companyId, companyId));
  const [voice] = await tx
    .select({ name: aiConnections.name, url: aiConnections.baseUrl })
    .from(aiTranscription)
    .innerJoin(aiConnections, eq(aiConnections.id, aiTranscription.connectionId))
    .where(and(eq(aiTranscription.companyId, companyId), eq(aiTranscription.enabled, true)));
  const [company] = await tx
    .select({ agencyId: companies.agencyId })
    .from(companies)
    .where(eq(companies.id, companyId));
  const hidden = await readHidden(tx, company?.agencyId as string);
  const servers = await tx
    .select({
      globalId: aiAgentMcpTools.globalServerId,
      name: sql<string>`coalesce(${mcpServers.name}, ${aiGlobalMcpServers.name})`,
      url: sql<string>`coalesce(${mcpServers.url}, ${aiGlobalMcpServers.url})`,
    })
    .from(aiAgentMcpTools)
    .leftJoin(mcpServers, eq(mcpServers.id, aiAgentMcpTools.serverId))
    .leftJoin(aiGlobalMcpServers, eq(aiGlobalMcpServers.id, aiAgentMcpTools.globalServerId))
    .where(eq(aiAgentMcpTools.companyId, companyId));
  const flows = await tx
    .select({ flow: botAgents.flow })
    .from(botAgents)
    .where(and(eq(botAgents.companyId, companyId), eq(botAgents.active, true)));
  const shops = await tx
    .select({ name: stores.storeName, url: stores.baseUrl })
    .from(stores)
    .where(and(eq(stores.companyId, companyId), eq(stores.active, true)));
  const instance = await readAiSettings(tx);
  const offered = offeredTools(
    agents.flatMap((a) => resolveTools(a, globalTools(instance))),
    instance,
    hidden.tool,
  );
  const all: Recipient[] = [
    ...agents.map((a) => ({ kind: 'ai' as const, name: a.name, host: hostOf(a.url) })),
    ...(voice
      ? [{ kind: 'transcription' as const, name: voice.name, host: hostOf(voice.url) }]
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
