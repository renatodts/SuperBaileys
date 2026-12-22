import { randomUUID } from 'node:crypto';
import { normalizeMcpUrl } from '@superbaileys/ai/rules';
import {
  type AiToolSpec,
  DEFAULT_TOOLS,
  isDefaultTool,
  MCP_TOOLS_PER_AGENT,
  mcpLabel,
  mcpModelName,
  mcpSpec,
} from '@superbaileys/bot-engine';
import { and, asc, count, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { type AuditActor, audit } from './accounts.js';
import type { AiActor } from './ai.js';
import type { Tx } from './client.js';
import { CONTROL_CHARS } from './contacts.js';
import { InboxError } from './inbox.js';
import {
  agencyAiHidden,
  aiAgentMcpTools,
  aiGlobalMcpServers,
  aiGlobalSkills,
  companies,
  type McpToolRow,
  mcpServers,
} from './schema.js';
import { type AuthCipher, AuthKeyUnreadableError } from './wa-crypto.js';

// MCP servers of AI agents (35-mcp-servers, AD-052): a company's servers, written by its admins
// and masters; the instance's global servers, written by the super-admin through the owner pool;
// the agents' tool picks; what an agency hides. Network calls are the caller's (packages/ai).

export const MCP_CIPHER_INFO = 'mcp_servers/v1';
export const MCP_SERVERS_PER_COMPANY = 20;
export const MCP_GLOBAL_SERVERS_MAX = 20;
export const MCP_HEADERS_MAX = 5;
export const MCP_NAME_MAX = 60;
export const MCP_HEADER_NAME_MAX = 100;
export const MCP_HEADER_VALUE_MAX = 2000;
export const MCP_DAILY_DEFAULT = 200;
export const MCP_DAILY_MAX = 100_000;
/** Headers the client sets itself (criterion 2). */
export const MCP_RESERVED_HEADERS = [
  'host',
  'content-length',
  'content-type',
  'accept',
  'mcp-session-id',
  'mcp-protocol-version',
  'connection',
  'transfer-encoding',
];

export type McpKind = 'company' | 'global';
export interface McpHeader {
  name: string;
  value: string;
}
export interface McpHeaderInput {
  name: string;
  /** Left out on an edit: keep the stored value. */
  value?: string;
}
export interface McpServerInput {
  name: string;
  url: string;
  headers: McpHeaderInput[];
}

export interface McpToolView {
  name: string;
  title: string | null;
  description: string;
  readOnly: boolean;
  usable: boolean;
  /** Why it cannot be ticked (criterion 11). */
  reason?: string;
  reasonCode?: McpReason;
}

export interface McpServerView {
  id: string;
  name: string;
  url?: string;
  headers?: { name: string; hint: string }[];
  tools: McpToolView[];
  toolsAt: string | null;
  /** null = never discovered; `ok`, `never` (changed since) or a failure code. */
  status: string | null;
  statusAt: string | null;
  agents?: number;
  dailyPerCompany?: number;
  hidden?: boolean;
}

const bad = () => new InboxError(400, 'invalid_mcp');
const fold = (s: string) => s.toLocaleLowerCase('pt-BR');
const isUuid = (s: string) => /^[0-9a-f-]{36}$/i.test(s);
const aadOf = (kind: McpKind, id: string) =>
  `${kind === 'company' ? 'mcp_servers' : 'ai_global_mcp_servers'}:${id}:headers`;

/** Why a tool can't be used; the panel says it by its code (65-i18n-web criterion 10). */
export const MCP_REASON = {
  schema: 'O servidor não descreveu os argumentos desta ferramenta de um jeito que a IA aceite',
  name: 'Nome longo demais para a IA',
  hidden: 'Escondido pela agência',
  gone: 'Não existe mais no servidor; descubra as ferramentas de novo',
} as const;
export type McpReason = keyof typeof MCP_REASON;

function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') throw bad();
  const v = raw.trim().replace(/\s+/g, ' ');
  if (v.length < 1 || v.length > MCP_NAME_MAX || CONTROL_CHARS.test(v)) throw bad();
  return v;
}

const HEADER_TOKEN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,100}$/;
const HEADER_VALUE = /^[\x20-\x7e\t]{1,2000}$/;

/** Scheme, host and port: a change sends the headers elsewhere (criterion 10a). */
export function originOf(url: string): string {
  const u = new URL(url);
  return `${u.protocol}//${u.host.toLowerCase()}`;
}

/**
 * The headers to store (criteria 2, 10, 10a): names are HTTP tokens that the client does not set
 * itself, at most 5, no repeats (case ignored); a header without a value keeps the stored one,
 * unless the URL's origin changed, in which case it is dropped and named in `dropped`.
 */
export function mergeHeaders(
  input: McpHeaderInput[],
  stored: McpHeader[],
  originChanged: boolean,
): { headers: McpHeader[]; dropped: string[] } {
  if (!Array.isArray(input) || input.length > MCP_HEADERS_MAX) throw bad();
  const seen = new Set<string>();
  const headers: McpHeader[] = [];
  const dropped: string[] = [];
  for (const h of input) {
    const name = typeof h?.name === 'string' ? h.name.trim() : '';
    if (!HEADER_TOKEN.test(name) || MCP_RESERVED_HEADERS.includes(name.toLowerCase())) throw bad();
    if (seen.has(name.toLowerCase())) throw bad();
    seen.add(name.toLowerCase());
    if (h.value === undefined || h.value === null) {
      const old = stored.find((s) => s.name.toLowerCase() === name.toLowerCase());
      if (!old) throw bad();
      if (originChanged) dropped.push(name);
      else headers.push({ name, value: old.value });
      continue;
    }
    const value = String(h.value).trim();
    if (!HEADER_VALUE.test(value)) throw bad();
    headers.push({ name, value });
  }
  return { headers, dropped };
}

function seal(cipher: AuthCipher, kind: McpKind, id: string, headers: McpHeader[]) {
  return {
    headers:
      headers.length > 0
        ? cipher.encrypt(Buffer.from(JSON.stringify(headers), 'utf8'), aadOf(kind, id))
        : null,
    headerNames: headers.map((h) => h.name),
    headerHints: headers.map((h) => h.value.slice(-4)),
  };
}

/** The stored headers in clear; unreadable after an APP_SECRET change (status `mcp_key_unreadable`). */
export function openHeaders(
  cipher: AuthCipher,
  kind: McpKind,
  id: string,
  value: Buffer | null,
): McpHeader[] {
  if (!value) return [];
  const parsed = JSON.parse(cipher.decrypt(value, aadOf(kind, id)).toString('utf8')) as unknown;
  if (!Array.isArray(parsed)) throw new AuthKeyUnreadableError();
  return parsed.filter(
    (h): h is McpHeader => typeof h?.name === 'string' && typeof h?.value === 'string',
  );
}

function headersOrEmpty(cipher: AuthCipher, kind: McpKind, id: string, value: Buffer | null) {
  try {
    return openHeaders(cipher, kind, id, value);
  } catch (err) {
    if (err instanceof AuthKeyUnreadableError || err instanceof SyntaxError) return [];
    throw err;
  }
}

export function toolView(serverId: string, global: boolean, t: McpToolRow): McpToolView {
  const reasonCode = t.unusable
    ? 'schema'
    : mcpModelName(serverId, global, t.name)
      ? undefined
      : 'name';
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    readOnly: t.readOnly,
    usable: !reasonCode,
    ...(reasonCode ? { reason: MCP_REASON[reasonCode], reasonCode } : {}),
  };
}

type ServerRow = typeof mcpServers.$inferSelect;
type GlobalRow = typeof aiGlobalMcpServers.$inferSelect;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

function companyView(r: ServerRow, agents: number): McpServerView {
  return {
    id: r.id,
    name: r.name,
    url: r.url,
    headers: r.headerNames.map((name, i) => ({ name, hint: r.headerHints[i] ?? '' })),
    tools: r.tools.map((t) => toolView(r.id, false, t)),
    toolsAt: iso(r.toolsAt),
    status: r.status,
    statusAt: iso(r.statusAt),
    agents,
  };
}

/** A global server as the super-admin sees it (criterion 23). */
function adminView(r: GlobalRow, agents: number): McpServerView {
  return {
    id: r.id,
    name: r.name,
    url: r.url,
    headers: r.headerNames.map((name, i) => ({ name, hint: r.headerHints[i] ?? '' })),
    tools: r.tools.map((t) => toolView(r.id, true, t)),
    toolsAt: iso(r.toolsAt),
    status: r.status,
    statusAt: iso(r.statusAt),
    agents,
    dailyPerCompany: r.dailyPerCompany,
  };
}

/** A global server as an agency sees it (criterion 26): never its URL or header names. */
function agencyView(r: GlobalRow, hidden: boolean): McpServerView {
  return {
    id: r.id,
    name: r.name,
    tools: r.tools.map((t) => toolView(r.id, true, t)),
    toolsAt: iso(r.toolsAt),
    status: r.status,
    statusAt: iso(r.statusAt),
    hidden,
  };
}

function requireAdminOf(a: AiActor, companyId: string): void {
  const role = a.roleIn(companyId);
  if (!role) throw new InboxError(404, 'not_found');
  if (role !== 'admin') throw new InboxError(403, 'forbidden');
}

async function agentCounts(tx: Tx, kind: McpKind, ids: string[]) {
  if (ids.length === 0) return new Map<string, number>();
  const col = kind === 'company' ? aiAgentMcpTools.serverId : aiAgentMcpTools.globalServerId;
  const rows = await tx
    .select({ id: col, n: sql<number>`count(distinct ${aiAgentMcpTools.agentId})` })
    .from(aiAgentMcpTools)
    .where(and(isNotNull(col), inArray(col, ids)))
    .groupBy(col);
  return new Map(rows.map((r) => [r.id as string, Number(r.n)]));
}

// ------------------------------------------------------------------ hidden global items (25-29)

export interface HiddenSets {
  mcp: Set<string>;
  skill: Set<string>;
  tool: Set<string>;
}

/** What an agency hid (criteria 25, 29); read per turn. */
export async function readHidden(tx: Tx, agencyId: string): Promise<HiddenSets> {
  const rows = await tx
    .select({ kind: agencyAiHidden.kind, ref: agencyAiHidden.ref })
    .from(agencyAiHidden)
    .where(eq(agencyAiHidden.agencyId, agencyId));
  const out: HiddenSets = { mcp: new Set(), skill: new Set(), tool: new Set() };
  for (const r of rows) {
    if (r.kind === 'mcp' || r.kind === 'skill' || r.kind === 'tool') out[r.kind].add(r.ref);
  }
  return out;
}

export interface HiddenLists {
  mcp: string[];
  skills: string[];
  tools: string[];
}

const listsOf = (h: HiddenSets): HiddenLists => ({
  mcp: [...h.mcp].sort(),
  skills: [...h.skill].sort(),
  tools: DEFAULT_TOOLS.filter((t) => h.tool.has(t)),
});

/** `GET /agency-ai-hidden` (criterion 28): masters only. */
export async function getHidden(tx: Tx, a: AiActor): Promise<HiddenLists> {
  if (!a.isMaster) throw new InboxError(403, 'forbidden');
  return listsOf(await readHidden(tx, a.agencyId));
}

/** `PUT /agency-ai-hidden` (criteria 25, 28): replaces the lists, one audit row. */
export async function setHidden(tx: Tx, a: AiActor, input: HiddenLists): Promise<HiddenLists> {
  if (!a.isMaster) throw new InboxError(403, 'forbidden');
  const invalid = () => new InboxError(400, 'invalid_hidden');
  const uniq = (xs: string[]) => new Set(xs).size === xs.length;
  if (!uniq(input.mcp) || !uniq(input.skills) || !uniq(input.tools)) throw invalid();
  if (input.tools.some((t) => !isDefaultTool(t))) throw invalid();
  if ([...input.mcp, ...input.skills].some((x) => !isUuid(x))) throw invalid();
  if (input.mcp.length > 0) {
    const rows = await tx
      .select({ id: aiGlobalMcpServers.id })
      .from(aiGlobalMcpServers)
      .where(inArray(aiGlobalMcpServers.id, input.mcp));
    if (rows.length !== input.mcp.length) throw invalid();
  }
  if (input.skills.length > 0) {
    const rows = await tx
      .select({ id: aiGlobalSkills.id })
      .from(aiGlobalSkills)
      .where(inArray(aiGlobalSkills.id, input.skills));
    if (rows.length !== input.skills.length) throw invalid();
  }
  const before = listsOf(await readHidden(tx, a.agencyId));
  await tx.delete(agencyAiHidden).where(eq(agencyAiHidden.agencyId, a.agencyId));
  const rows = [
    ...input.mcp.map((ref) => ({ kind: 'mcp', ref })),
    ...input.skills.map((ref) => ({ kind: 'skill', ref })),
    ...input.tools.map((ref) => ({ kind: 'tool', ref })),
  ].map((r) => ({ ...r, agencyId: a.agencyId }));
  if (rows.length > 0) await tx.insert(agencyAiHidden).values(rows);
  const after = listsOf(await readHidden(tx, a.agencyId));
  if (JSON.stringify(before) !== JSON.stringify(after)) {
    await audit(tx, a, {
      agencyId: a.agencyId,
      action: 'agency_ai_hidden.update',
      targetType: 'agency',
      targetId: a.agencyId,
      detail: { mcp: after.mcp, skills: after.skills, tools: after.tools },
    });
  }
  return after;
}

// ------------------------------------------------------------------ company servers (S1)

/** `GET /mcp-servers` (criteria 1, 26): the company's servers and the global ones. */
export async function listMcpServers(
  tx: Tx,
  a: AiActor,
  companyId: string,
): Promise<{ items: McpServerView[]; globals: McpServerView[]; canHide: boolean }> {
  requireAdminOf(a, companyId);
  const rows = await tx
    .select()
    .from(mcpServers)
    .where(eq(mcpServers.companyId, companyId))
    .orderBy(asc(mcpServers.name), asc(mcpServers.id));
  const counts = await agentCounts(
    tx,
    'company',
    rows.map((r) => r.id),
  );
  const hidden = await readHidden(tx, a.agencyId);
  const glob = await tx
    .select()
    .from(aiGlobalMcpServers)
    .orderBy(asc(aiGlobalMcpServers.name), asc(aiGlobalMcpServers.id));
  return {
    items: rows.map((r) => companyView(r, counts.get(r.id) ?? 0)),
    // a company admin never sees a hidden global; a master sees it to show it again
    globals: glob
      .filter((r) => a.isMaster || !hidden.mcp.has(r.id))
      .map((r) => agencyView(r, hidden.mcp.has(r.id))),
    canHide: a.isMaster,
  };
}

async function serverRow(tx: Tx, a: AiActor, id: string, lock = false): Promise<ServerRow> {
  if (!isUuid(id)) throw new InboxError(404, 'not_found');
  const q = tx.select().from(mcpServers).where(eq(mcpServers.id, id));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new InboxError(404, 'not_found');
  requireAdminOf(a, row.companyId);
  return row;
}

async function companyNameTaken(tx: Tx, companyId: string, name: string, except?: string) {
  const rows = await tx
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .where(
      and(eq(mcpServers.companyId, companyId), sql`lower(${mcpServers.name}) = ${fold(name)}`),
    );
  return rows.some((r) => r.id !== except);
}

export interface UrlRules {
  /** `AI_PRIVATE_HOSTS`: refused for a company server, allowed for a global one (criteria 3, 24). */
  privateHosts: readonly string[];
}

function companyUrl(raw: unknown, rules: UrlRules): string {
  if (typeof raw !== 'string') throw new InboxError(400, 'invalid_url');
  try {
    return normalizeMcpUrl(raw, { privateHosts: [], refuseHosts: rules.privateHosts });
  } catch (err) {
    const code = (err as { code?: string }).code === 'blocked_url' ? 'blocked_url' : 'invalid_url';
    throw new InboxError(400, code);
  }
}

function globalUrl(raw: unknown, rules: UrlRules): string {
  if (typeof raw !== 'string') throw new InboxError(400, 'invalid_url');
  try {
    return normalizeMcpUrl(raw, { privateHosts: rules.privateHosts });
  } catch (err) {
    const code = (err as { code?: string }).code === 'blocked_url' ? 'blocked_url' : 'invalid_url';
    throw new InboxError(400, code);
  }
}

/** `POST /mcp-servers` (criteria 2, 3): 20 per company, name unique (case ignored). */
export async function createMcpServer(
  tx: Tx,
  a: AiActor,
  cipher: AuthCipher,
  rules: UrlRules,
  input: McpServerInput & { companyId: string },
): Promise<McpServerView> {
  requireAdminOf(a, input.companyId);
  const name = cleanName(input.name);
  const url = companyUrl(input.url, rules);
  const { headers } = mergeHeaders(input.headers ?? [], [], false);
  const [co] = await tx
    .select({ id: companies.id, agencyId: companies.agencyId })
    .from(companies)
    .where(eq(companies.id, input.companyId))
    .for('update');
  if (!co) throw new InboxError(404, 'not_found');
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(mcpServers)
    .where(eq(mcpServers.companyId, co.id));
  if (Number(n) >= MCP_SERVERS_PER_COMPANY) throw new InboxError(400, 'mcp_limit');
  if (await companyNameTaken(tx, co.id, name)) throw new InboxError(409, 'name_taken');
  const id = randomUUID();
  const [row] = await tx
    .insert(mcpServers)
    .values({
      id,
      agencyId: co.agencyId,
      companyId: co.id,
      name,
      url,
      ...seal(cipher, 'company', id, headers),
    })
    .returning();
  if (!row) throw new Error('mcp server not stored');
  await audit(tx, a, {
    agencyId: co.agencyId,
    companyId: co.id,
    action: 'mcp_server.create',
    targetType: 'mcp_server',
    targetId: id,
    detail: { name, headerNames: row.headerNames },
  });
  return companyView(row, 0);
}

export async function getMcpServer(tx: Tx, a: AiActor, id: string): Promise<McpServerView> {
  const row = await serverRow(tx, a, id);
  const counts = await agentCounts(tx, 'company', [row.id]);
  return companyView(row, counts.get(row.id) ?? 0);
}

export interface McpServerPatch {
  name?: string;
  url?: string;
  headers?: McpHeaderInput[];
}

/** `PATCH /mcp-servers/:id` (criteria 10, 10a). `rediscover` when URL or headers changed. */
export async function updateMcpServer(
  tx: Tx,
  a: AiActor,
  cipher: AuthCipher,
  rules: UrlRules,
  id: string,
  patch: McpServerPatch,
): Promise<{ item: McpServerView; headersDropped: string[]; rediscover: boolean }> {
  const row = await serverRow(tx, a, id, true);
  const set = await patchSet(cipher, 'company', row, patch, (u) => companyUrl(u, rules));
  if (set.values.name && (await companyNameTaken(tx, row.companyId, set.values.name, id))) {
    throw new InboxError(409, 'name_taken');
  }
  if (set.changed.length > 0) {
    await tx
      .update(mcpServers)
      .set({ ...set.values, updatedAt: new Date() })
      .where(eq(mcpServers.id, id));
    await audit(tx, a, {
      agencyId: row.agencyId,
      companyId: row.companyId,
      action: 'mcp_server.update',
      targetType: 'mcp_server',
      targetId: id,
      detail: {
        name: set.values.name ?? row.name,
        changed: set.changed,
        headerNames: set.values.headerNames ?? row.headerNames,
      },
    });
  }
  return {
    item: await getMcpServer(tx, a, id),
    headersDropped: set.dropped,
    rediscover: set.rediscover,
  };
}

/** The columns a patch writes, for a company or a global row (criteria 10, 10a). */
async function patchSet(
  cipher: AuthCipher,
  kind: McpKind,
  row: ServerRow | GlobalRow,
  patch: McpServerPatch,
  checkUrl: (raw: unknown) => string,
) {
  const values: Partial<typeof mcpServers.$inferInsert> = {};
  const changed: string[] = [];
  if (patch.name !== undefined) {
    const name = cleanName(patch.name);
    if (name !== row.name) {
      values.name = name;
      changed.push('name');
    }
  }
  let url = row.url;
  if (patch.url !== undefined) {
    url = checkUrl(patch.url);
    if (url !== row.url) {
      values.url = url;
      changed.push('url');
    }
  }
  const originChanged = originOf(url) !== originOf(row.url);
  const stored = headersOrEmpty(cipher, kind, row.id, row.headers);
  // a new origin never receives the stored values (criterion 10a), even with no header patch
  const wanted: McpHeaderInput[] = patch.headers ?? row.headerNames.map((name) => ({ name }));
  const { headers, dropped } = mergeHeaders(wanted, stored, originChanged);
  const same =
    headers.length === stored.length &&
    headers.every((h, i) => h.name === stored[i]?.name && h.value === stored[i]?.value);
  if (!same) {
    Object.assign(values, seal(cipher, kind, row.id, headers));
    changed.push('headers');
  }
  const rediscover = changed.includes('url') || changed.includes('headers');
  if (rediscover) {
    values.status = 'never';
    values.statusAt = new Date();
  }
  return { values, changed, dropped, rediscover };
}

/** `DELETE /mcp-servers/:id` (criterion 10): the agents' picks go with it (FK cascade). */
export async function deleteMcpServer(tx: Tx, a: AiActor, id: string): Promise<void> {
  const row = await serverRow(tx, a, id, true);
  await tx.delete(mcpServers).where(eq(mcpServers.id, id));
  await audit(tx, a, {
    agencyId: row.agencyId,
    companyId: row.companyId,
    action: 'mcp_server.delete',
    targetType: 'mcp_server',
    targetId: id,
    detail: { name: row.name },
  });
}

export interface McpDiscoveryTarget {
  id: string;
  kind: McpKind;
  companyId: string | null;
  url: string;
  headers: McpHeader[];
  /** The row's `updated_at` when read: a discovery result for an older row is dropped. */
  version: string;
}

/** What "Descobrir ferramentas" calls (criterion 5); null headers when the key is unreadable. */
export async function companyDiscoveryTarget(
  tx: Tx,
  a: AiActor,
  cipher: AuthCipher,
  id: string,
): Promise<McpDiscoveryTarget | { unreadable: true }> {
  const row = await serverRow(tx, a, id);
  try {
    return {
      id: row.id,
      kind: 'company',
      companyId: row.companyId,
      url: row.url,
      headers: openHeaders(cipher, 'company', row.id, row.headers),
      version: row.updatedAt.toISOString(),
    };
  } catch (err) {
    if (err instanceof AuthKeyUnreadableError || err instanceof SyntaxError) {
      return { unreadable: true };
    }
    throw err;
  }
}

export type DiscoveryOutcome = { tools: McpToolRow[] } | { code: string };

/**
 * Stores a discovery result (criteria 5, 8): tools and `ok`, or the failure code with the tool
 * list kept. A row edited meanwhile keeps its own state. Company rows under the tenant, global
 * rows through the owner pool.
 */
export async function saveDiscovery(
  tx: Tx,
  kind: McpKind,
  id: string,
  version: string | null,
  outcome: DiscoveryOutcome,
): Promise<void> {
  const now = new Date();
  const values =
    'tools' in outcome
      ? { tools: outcome.tools, toolsAt: now, status: 'ok', statusAt: now }
      : { status: outcome.code, statusAt: now };
  if (kind === 'company') {
    await tx
      .update(mcpServers)
      .set(values)
      .where(
        and(
          eq(mcpServers.id, id),
          version
            ? sql`date_trunc('milliseconds', ${mcpServers.updatedAt}) = ${version}::timestamptz`
            : undefined,
        ),
      );
  } else {
    await tx
      .update(aiGlobalMcpServers)
      .set(values)
      .where(
        and(
          eq(aiGlobalMcpServers.id, id),
          version
            ? sql`date_trunc('milliseconds', ${aiGlobalMcpServers.updatedAt}) = ${version}::timestamptz`
            : undefined,
        ),
      );
  }
}

/**
 * A real turn's call of a company server (criteria 11a, 15): a failure stamps its code; a success
 * sets `ok` only when the status was something else (no write per successful call).
 */
export async function recordMcpStatus(tx: Tx, serverId: string, code: string | 'ok') {
  const now = new Date();
  if (code === 'ok') {
    await tx
      .update(mcpServers)
      .set({ status: 'ok', statusAt: now })
      // only a failure code turns to ok: `never` (edited) and null (not discovered) wait for a
      // discovery (PO Q11, review 5)
      .where(
        and(
          eq(mcpServers.id, serverId),
          isNotNull(mcpServers.status),
          sql`${mcpServers.status} not in ('ok', 'never')`,
        ),
      );
    return;
  }
  await tx
    .update(mcpServers)
    .set({ status: code, statusAt: now })
    .where(eq(mcpServers.id, serverId));
}

// ------------------------------------------------------------------ global servers (S3)
// Called by the super-admin's routes inside `withSystem` (the runtime role may only read them).

export interface GlobalServerInput extends McpServerInput {
  dailyPerCompany?: number;
}

function cleanDaily(raw: unknown): number {
  if (raw === undefined) return MCP_DAILY_DEFAULT;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 0 || raw > MCP_DAILY_MAX) {
    throw bad();
  }
  return raw;
}

export async function listGlobalMcp(tx: Tx): Promise<McpServerView[]> {
  const rows = await tx
    .select()
    .from(aiGlobalMcpServers)
    .orderBy(asc(aiGlobalMcpServers.name), asc(aiGlobalMcpServers.id));
  const counts = await agentCounts(
    tx,
    'global',
    rows.map((r) => r.id),
  );
  return rows.map((r) => adminView(r, counts.get(r.id) ?? 0));
}

async function globalRow(tx: Tx, id: string, lock = false): Promise<GlobalRow> {
  if (!isUuid(id)) throw new InboxError(404, 'not_found');
  const q = tx.select().from(aiGlobalMcpServers).where(eq(aiGlobalMcpServers.id, id));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new InboxError(404, 'not_found');
  return row;
}

async function globalNameTaken(tx: Tx, name: string, except?: string) {
  const rows = await tx
    .select({ id: aiGlobalMcpServers.id })
    .from(aiGlobalMcpServers)
    .where(sql`lower(${aiGlobalMcpServers.name}) = ${fold(name)}`);
  return rows.some((r) => r.id !== except);
}

export async function getGlobalMcp(tx: Tx, id: string): Promise<McpServerView> {
  const row = await globalRow(tx, id);
  const counts = await agentCounts(tx, 'global', [row.id]);
  return adminView(row, counts.get(row.id) ?? 0);
}

/** Criteria 23, 24: 20 servers, `AI_PRIVATE_HOSTS` allowed, audit without values. */
export async function createGlobalMcp(
  tx: Tx,
  a: AuditActor,
  cipher: AuthCipher,
  rules: UrlRules,
  input: GlobalServerInput,
): Promise<McpServerView> {
  const name = cleanName(input.name);
  const url = globalUrl(input.url, rules);
  const { headers } = mergeHeaders(input.headers ?? [], [], false);
  const dailyPerCompany = cleanDaily(input.dailyPerCompany);
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext('ai_global_mcp_servers'))`);
  const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(aiGlobalMcpServers);
  if (Number(n) >= MCP_GLOBAL_SERVERS_MAX) throw new InboxError(400, 'mcp_limit');
  if (await globalNameTaken(tx, name)) throw new InboxError(409, 'name_taken');
  const id = randomUUID();
  const [row] = await tx
    .insert(aiGlobalMcpServers)
    .values({ id, name, url, dailyPerCompany, ...seal(cipher, 'global', id, headers) })
    .returning();
  if (!row) throw new Error('global mcp server not stored');
  await audit(tx, a, {
    agencyId: null,
    action: 'ai_global_mcp.create',
    targetType: 'ai_global_mcp',
    targetId: id,
    detail: { name, headerNames: row.headerNames },
  });
  return adminView(row, 0);
}

export async function updateGlobalMcp(
  tx: Tx,
  a: AuditActor,
  cipher: AuthCipher,
  rules: UrlRules,
  id: string,
  patch: McpServerPatch & { dailyPerCompany?: number },
): Promise<{ item: McpServerView; headersDropped: string[]; rediscover: boolean }> {
  const row = await globalRow(tx, id, true);
  const set = await patchSet(cipher, 'global', row, patch, (u) => globalUrl(u, rules));
  const values: Partial<typeof aiGlobalMcpServers.$inferInsert> = { ...set.values };
  if (patch.dailyPerCompany !== undefined) {
    const d = cleanDaily(patch.dailyPerCompany);
    if (d !== row.dailyPerCompany) {
      values.dailyPerCompany = d;
      set.changed.push('dailyPerCompany');
    }
  }
  if (values.name && (await globalNameTaken(tx, values.name, id))) {
    throw new InboxError(409, 'name_taken');
  }
  if (set.changed.length > 0) {
    await tx
      .update(aiGlobalMcpServers)
      .set({ ...values, updatedAt: new Date() })
      .where(eq(aiGlobalMcpServers.id, id));
    await audit(tx, a, {
      agencyId: null,
      action: 'ai_global_mcp.update',
      targetType: 'ai_global_mcp',
      targetId: id,
      detail: {
        name: values.name ?? row.name,
        changed: set.changed,
        headerNames: values.headerNames ?? row.headerNames,
      },
    });
  }
  return {
    item: await getGlobalMcp(tx, id),
    headersDropped: set.dropped,
    rediscover: set.rediscover,
  };
}

/** Leaves every agent of every agency (FK cascade); the delete dialog counts them first. */
export async function deleteGlobalMcp(tx: Tx, a: AuditActor, id: string): Promise<void> {
  const row = await globalRow(tx, id, true);
  await tx.delete(aiGlobalMcpServers).where(eq(aiGlobalMcpServers.id, id));
  await tx
    .delete(agencyAiHidden)
    .where(and(eq(agencyAiHidden.kind, 'mcp'), eq(agencyAiHidden.ref, id)));
  await audit(tx, a, {
    agencyId: null,
    action: 'ai_global_mcp.delete',
    targetType: 'ai_global_mcp',
    targetId: id,
    detail: { name: row.name },
  });
}

export async function globalDiscoveryTarget(
  tx: Tx,
  cipher: AuthCipher,
  id: string,
): Promise<McpDiscoveryTarget | { unreadable: true }> {
  const row = await globalRow(tx, id);
  try {
    return {
      id: row.id,
      kind: 'global',
      companyId: null,
      url: row.url,
      headers: openHeaders(cipher, 'global', row.id, row.headers),
      version: row.updatedAt.toISOString(),
    };
  } catch (err) {
    if (err instanceof AuthKeyUnreadableError || err instanceof SyntaxError) {
      return { unreadable: true };
    }
    throw err;
  }
}

// ------------------------------------------------------------------ agent picks (S2)

/** When an MCP write of a planned turn runs (56-bot-reevaluate criterion 12). */
export const MCP_RUN_MODES = ['now', 'after_send'] as const;
export type McpRunMode = (typeof MCP_RUN_MODES)[number];

export interface McpPick {
  serverId: string;
  global: boolean;
  tool: string;
  /** Absent on input: a kept pick keeps its mode, a new one is `after_send` (PO Q1). */
  runMode?: McpRunMode;
}

export interface McpPickView extends McpPick {
  serverName: string;
  label: string;
  available: boolean;
  reason?: string;
  reasonCode?: McpReason;
}

/**
 * Checks an agent's MCP picks (criterion 12): at most 30, no repeats, each a usable tool in the
 * cached list of a server of the agent's company or of a global server the agency did not hide.
 */
export async function checkAgentMcp(
  tx: Tx,
  agent: { agencyId: string; companyId: string },
  picks: McpPick[],
  /** Picks already stored stay even when hidden or gone (criterion 25: unhiding restores). */
  keep: McpPick[] = [],
): Promise<McpPick[]> {
  const invalid = () => new InboxError(400, 'invalid_mcp_tools');
  if (!Array.isArray(picks) || picks.length > MCP_TOOLS_PER_AGENT) throw invalid();
  const keys = new Set<string>();
  for (const p of picks) {
    if (!p || !isUuid(p.serverId) || typeof p.tool !== 'string' || typeof p.global !== 'boolean') {
      throw invalid();
    }
    const k = `${p.global}:${p.serverId}:${p.tool}`;
    if (keys.has(k)) throw invalid();
    if (p.runMode !== undefined && !MCP_RUN_MODES.includes(p.runMode)) {
      throw new InboxError(400, 'invalid_run_mode');
    }
    keys.add(k);
  }
  if (picks.length === 0) return [];
  const kept = new Set(keep.map((p) => `${p.global}:${p.serverId}:${p.tool}`));
  const added = picks.filter((p) => !kept.has(`${p.global}:${p.serverId}:${p.tool}`));
  const servers = await usableServers(tx, agent, added);
  for (const p of added) {
    const s = servers.get(`${p.global}:${p.serverId}`);
    const t = s?.tools.find((x) => x.name === p.tool);
    if (!s || s.hidden || !t || !toolView(p.serverId, p.global, t).usable) throw invalid();
  }
  const modes = new Map(keep.map((p) => [`${p.global}:${p.serverId}:${p.tool}`, p.runMode]));
  return picks.map((p) => ({
    serverId: p.serverId,
    global: p.global,
    tool: p.tool,
    runMode: p.runMode ?? modes.get(`${p.global}:${p.serverId}:${p.tool}`) ?? 'after_send',
  }));
}

interface ServerInfo {
  name: string;
  tools: McpToolRow[];
  hidden: boolean;
  dailyPerCompany: number | null;
}

async function usableServers(
  tx: Tx,
  agent: { agencyId: string; companyId: string },
  picks: { serverId: string; global: boolean }[],
): Promise<Map<string, ServerInfo>> {
  const own = [...new Set(picks.filter((p) => !p.global).map((p) => p.serverId))];
  const glob = [...new Set(picks.filter((p) => p.global).map((p) => p.serverId))];
  const out = new Map<string, ServerInfo>();
  if (own.length > 0) {
    const rows = await tx
      .select({ id: mcpServers.id, name: mcpServers.name, tools: mcpServers.tools })
      .from(mcpServers)
      .where(and(eq(mcpServers.companyId, agent.companyId), inArray(mcpServers.id, own)));
    for (const r of rows) {
      out.set(`false:${r.id}`, {
        name: r.name,
        tools: r.tools,
        hidden: false,
        dailyPerCompany: null,
      });
    }
  }
  if (glob.length > 0) {
    const hidden = await readHidden(tx, agent.agencyId);
    const rows = await tx
      .select({
        id: aiGlobalMcpServers.id,
        name: aiGlobalMcpServers.name,
        tools: aiGlobalMcpServers.tools,
        daily: aiGlobalMcpServers.dailyPerCompany,
      })
      .from(aiGlobalMcpServers)
      .where(inArray(aiGlobalMcpServers.id, glob));
    for (const r of rows) {
      out.set(`true:${r.id}`, {
        name: r.name,
        tools: r.tools,
        hidden: hidden.mcp.has(r.id),
        dailyPerCompany: r.daily,
      });
    }
  }
  return out;
}

/** Replaces the agent's MCP picks (criterion 12). */
export async function setAgentMcp(
  tx: Tx,
  agent: { id: string; agencyId: string; companyId: string },
  picks: McpPick[],
): Promise<void> {
  await tx.delete(aiAgentMcpTools).where(eq(aiAgentMcpTools.agentId, agent.id));
  if (picks.length === 0) return;
  // one insert gives every row the same time: a millisecond apart keeps the agent's order
  const base = Date.now();
  await tx.insert(aiAgentMcpTools).values(
    picks.map((p, i) => ({
      createdAt: new Date(base + i),
      agencyId: agent.agencyId,
      companyId: agent.companyId,
      agentId: agent.id,
      serverId: p.global ? null : p.serverId,
      globalServerId: p.global ? p.serverId : null,
      tool: p.tool,
      runMode: p.runMode ?? 'after_send',
    })),
  );
}

/** The agent's stored picks, oldest first. */
export async function agentMcpPicks(tx: Tx, agentId: string): Promise<McpPick[]> {
  const rows = await tx
    .select({
      serverId: aiAgentMcpTools.serverId,
      globalServerId: aiAgentMcpTools.globalServerId,
      tool: aiAgentMcpTools.tool,
      runMode: aiAgentMcpTools.runMode,
    })
    .from(aiAgentMcpTools)
    .where(eq(aiAgentMcpTools.agentId, agentId))
    .orderBy(asc(aiAgentMcpTools.createdAt), asc(aiAgentMcpTools.id));
  return rows.map((r) => ({
    serverId: (r.serverId ?? r.globalServerId) as string,
    global: r.globalServerId !== null,
    tool: r.tool,
    runMode: r.runMode === 'now' ? 'now' : 'after_send',
  }));
}

/** The picks as the agent page shows them (criteria 12, 27): available or why not. */
export async function agentMcpView(
  tx: Tx,
  agent: { agencyId: string; companyId: string },
  picks: McpPick[],
): Promise<McpPickView[]> {
  const servers = await usableServers(tx, agent, picks);
  return picks.map((p) => {
    const s = servers.get(`${p.global}:${p.serverId}`);
    const t = s?.tools.find((x) => x.name === p.tool);
    const v = t ? toolView(p.serverId, p.global, t) : null;
    const reasonCode = !s ? 'gone' : s.hidden ? 'hidden' : !v ? 'gone' : v.reasonCode;
    return {
      ...p,
      serverName: s?.name ?? '',
      label: mcpLabel(s?.name ?? '', { name: p.tool, title: t?.title ?? null }),
      available: !reasonCode,
      ...(reasonCode ? { reason: MCP_REASON[reasonCode], reasonCode } : {}),
    };
  });
}

// ------------------------------------------------------------------ one turn's MCP tools (13, 18)

export interface McpEntry {
  modelName: string;
  serverId: string;
  global: boolean;
  serverName: string;
  tool: string;
  readOnly: boolean;
  label: string;
  /** Global servers: calls per company per UTC day (criterion 24a). */
  dailyPerCompany: number | null;
  /** A write in a planned turn: at once, or after its messages leave (56 criterion 12). */
  runMode: McpRunMode;
}

/** The MCP tools a turn offers (criterion 13): picks still listed, usable and not hidden. */
export async function mcpSetup(
  tx: Tx,
  agent: { agencyId: string; companyId: string },
  picks: McpPick[],
): Promise<{ specs: AiToolSpec[]; entries: McpEntry[] }> {
  if (picks.length === 0) return { specs: [], entries: [] };
  const servers = await usableServers(tx, agent, picks);
  const specs: AiToolSpec[] = [];
  const entries: McpEntry[] = [];
  for (const p of picks) {
    const s = servers.get(`${p.global}:${p.serverId}`);
    const t = s?.tools.find((x) => x.name === p.tool);
    if (!s || s.hidden || !t || t.unusable) continue;
    const modelName = mcpModelName(p.serverId, p.global, t.name);
    if (!modelName || entries.some((e) => e.modelName === modelName)) continue;
    specs.push(mcpSpec(modelName, s.name, t));
    entries.push({
      modelName,
      serverId: p.serverId,
      global: p.global,
      serverName: s.name,
      tool: t.name,
      readOnly: t.readOnly,
      label: mcpLabel(s.name, t),
      dailyPerCompany: s.dailyPerCompany,
      runMode: t.readOnly ? 'now' : (p.runMode ?? 'now'),
    });
  }
  return { specs, entries };
}

/** The URL and headers of one call (criterion 15); throws AuthKeyUnreadableError. */
export async function mcpCallTarget(
  tx: Tx,
  cipher: AuthCipher,
  entry: Pick<McpEntry, 'serverId' | 'global'>,
): Promise<{ url: string; headers: McpHeader[] } | null> {
  if (entry.global) {
    const [r] = await tx
      .select()
      .from(aiGlobalMcpServers)
      .where(eq(aiGlobalMcpServers.id, entry.serverId));
    return r ? { url: r.url, headers: openHeaders(cipher, 'global', r.id, r.headers) } : null;
  }
  const [r] = await tx.select().from(mcpServers).where(eq(mcpServers.id, entry.serverId));
  return r ? { url: r.url, headers: openHeaders(cipher, 'company', r.id, r.headers) } : null;
}
