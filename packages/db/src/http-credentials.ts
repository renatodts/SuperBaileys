import { randomUUID } from 'node:crypto';
import { type Flow, httpSiteOf, isFreeHeaderName } from '@superbaileys/bot-engine';
import { and, asc, count, eq, inArray, sql } from 'drizzle-orm';
import { audit } from './accounts.js';
import type { AiActor } from './ai.js';
import type { Tx } from './client.js';
import { InboxError } from './inbox.js';
import { botAgents, companies, httpCredentials } from './schema.js';
import { type AuthCipher, AuthKeyUnreadableError } from './wa-crypto.js';

// The credential vault of a company (51-http-integrations S1, door 1): what the "Requisição HTTP"
// step signs in with. The secret goes in and never comes out: no view, audit row or error carries
// it, not even a hint. Only `openCredential`, called right before a request, reads it.

export const HTTP_CIPHER_INFO = 'http_credentials/v1';
export const HTTP_CREDENTIALS_PER_COMPANY = 50;
export const HTTP_CREDENTIAL_KINDS = ['header', 'bearer', 'basic'] as const;
export type HttpCredentialKind = (typeof HTTP_CREDENTIAL_KINDS)[number];
const NAME_MAX = 60;
const HOST_MAX = 260;
/** Below this an answer could not be masked of it (`HTTP_SECRET_MIN` of packages/ai). */
export const HTTP_SECRET_MIN = 4;
const VALUE_MAX = 4000;
const USER_MAX = 500;

export type HttpSecret = { value: string } | { username: string; password: string };

export interface HttpCredentialInput {
  name: string;
  kind: HttpCredentialKind;
  /** The site the credential may be sent to: `host` or `host:port`. */
  host: string;
  headerName?: string | null | undefined;
  /** Left out on an edit: keep the stored one (criterion 3). */
  secret?: HttpSecret | undefined;
}

export interface HttpCredentialView {
  id: string;
  name: string;
  kind: HttpCredentialKind;
  host: string;
  headerName: string | null;
  /** Names of the company's flows that use it. */
  flows: string[];
}

type Row = typeof httpCredentials.$inferSelect;

const bad = (field: string) => new InboxError(400, 'invalid_credential', { field });
const aadOf = (id: string) => `http_credentials:${id}:secret`;

function requireAdminOf(a: AiActor, companyId: string): void {
  const role = a.roleIn(companyId);
  if (!role) throw new InboxError(404, 'not_found');
  if (role !== 'admin') throw new InboxError(403, 'forbidden');
}

function cleanName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name || name.length > NAME_MAX || /\p{Cc}/u.test(name)) throw bad('name');
  return name;
}

/** `api.loja.com.br`, or a whole address pasted by mistake, as the site it names. */
export function cleanHost(raw: string): string {
  const text = raw.trim().replace(/^https?:\/\//i, '');
  const site =
    text.length > HOST_MAX || text.includes('://') ? null : httpSiteOf(`https://${text}`);
  if (!site) throw bad('host');
  return site;
}

function cleanHeaderName(kind: HttpCredentialKind, raw: string | null | undefined): string | null {
  if (kind !== 'header') return null;
  const name = (raw ?? '').trim();
  // "Authorization" is allowed here: some systems take a bare key in it
  if (name.toLowerCase() !== 'authorization' && !isFreeHeaderName(name)) throw bad('headerName');
  return name;
}

function cleanSecret(kind: HttpCredentialKind, s: HttpSecret): HttpSecret {
  if (kind === 'basic') {
    if (!('username' in s)) throw bad('secret');
    const ok = (v: string) => v.length >= 1 && v.length <= USER_MAX && !/\p{Cc}/u.test(v);
    if (!ok(s.username) || s.username.includes(':') || !ok(s.password)) throw bad('secret');
    if (s.password.length < HTTP_SECRET_MIN) throw bad('secret');
    return { username: s.username, password: s.password };
  }
  if (!('value' in s)) throw bad('secret');
  const value = kind === 'bearer' ? s.value.trim().replace(/^bearer\s+/i, '') : s.value.trim();
  if (!/^[\x20-\x7e]+$/.test(value)) throw bad('secret');
  if (value.length < HTTP_SECRET_MIN || value.length > VALUE_MAX) throw bad('secret');
  return { value };
}

const seal = (cipher: AuthCipher, id: string, s: HttpSecret) =>
  cipher.encrypt(Buffer.from(JSON.stringify(s), 'utf8'), aadOf(id));

/** What a credential adds to a request, and every text of it an answer must not show. */
export interface OpenCredential {
  name: string;
  value: string;
  mask: string[];
}

/** Opens a credential for one request; throws `AuthKeyUnreadableError` when it cannot be read. */
export function openCredential(cipher: AuthCipher, row: Row): OpenCredential {
  let s: Partial<{ value: string; username: string; password: string }>;
  try {
    s = JSON.parse(cipher.decrypt(row.secret, aadOf(row.id)).toString('utf8'));
  } catch (err) {
    if (err instanceof SyntaxError) throw new AuthKeyUnreadableError();
    throw err;
  }
  if (row.kind === 'basic') {
    const user = s.username ?? '';
    const pass = s.password ?? '';
    const pair = Buffer.from(`${user}:${pass}`, 'utf8').toString('base64');
    return { name: 'Authorization', value: `Basic ${pair}`, mask: [pair, user, pass] };
  }
  const value = s.value ?? '';
  return row.kind === 'bearer'
    ? { name: 'Authorization', value: `Bearer ${value}`, mask: [value] }
    : { name: row.headerName ?? '', value, mask: [value] };
}

/** Names of the company's flows whose `http` steps use each credential. */
async function flowsUsing(tx: Tx, companyId: string): Promise<Map<string, string[]>> {
  const rows = await tx
    .select({ name: botAgents.name, flow: botAgents.flow })
    .from(botAgents)
    .where(eq(botAgents.companyId, companyId))
    .orderBy(asc(botAgents.name));
  const out = new Map<string, string[]>();
  for (const r of rows) {
    const ids = new Set(
      Object.values((r.flow as Flow | null)?.steps ?? {}).flatMap((s) =>
        s.type === 'http' && s.credentialId ? [s.credentialId] : [],
      ),
    );
    for (const id of ids) out.set(id, [...(out.get(id) ?? []), r.name]);
  }
  return out;
}

const view = (r: Row, flows: string[]): HttpCredentialView => ({
  id: r.id,
  name: r.name,
  kind: r.kind as HttpCredentialKind,
  host: r.host,
  headerName: r.headerName,
  flows,
});

/** `GET /http-credentials` (criterion 1). */
export async function listHttpCredentials(
  tx: Tx,
  a: AiActor,
  companyId: string,
): Promise<HttpCredentialView[]> {
  requireAdminOf(a, companyId);
  const rows = await tx
    .select()
    .from(httpCredentials)
    .where(eq(httpCredentials.companyId, companyId))
    .orderBy(sql`lower(${httpCredentials.name})`, asc(httpCredentials.id));
  const uses = await flowsUsing(tx, companyId);
  return rows.map((r) => view(r, uses.get(r.id) ?? []));
}

async function rowOf(tx: Tx, a: AiActor, id: string): Promise<Row> {
  const [row] = await tx
    .select()
    .from(httpCredentials)
    .where(eq(httpCredentials.id, id))
    .for('update');
  if (!row) throw new InboxError(404, 'not_found');
  requireAdminOf(a, row.companyId);
  return row;
}

/** Serialises the limit and the names among the saves of a company. */
async function lockCompany(tx: Tx, companyId: string): Promise<{ agencyId: string }> {
  const [co] = await tx
    .select({ agencyId: companies.agencyId })
    .from(companies)
    .where(eq(companies.id, companyId))
    .for('no key update');
  if (!co) throw new InboxError(404, 'not_found');
  return co;
}

async function refuseTaken(tx: Tx, companyId: string, name: string, except?: string) {
  const rows = await tx
    .select({ id: httpCredentials.id })
    .from(httpCredentials)
    .where(
      and(
        eq(httpCredentials.companyId, companyId),
        sql`lower(${httpCredentials.name}) = lower(${name})`,
      ),
    );
  if (rows.some((r) => r.id !== except)) throw new InboxError(409, 'name_taken');
}

/** `POST /http-credentials` (criteria 2, 5). */
export async function createHttpCredential(
  tx: Tx,
  a: AiActor,
  cipher: AuthCipher,
  companyId: string,
  input: HttpCredentialInput,
): Promise<HttpCredentialView> {
  requireAdminOf(a, companyId);
  const name = cleanName(input.name);
  const host = cleanHost(input.host);
  const headerName = cleanHeaderName(input.kind, input.headerName);
  if (!input.secret) throw new InboxError(400, 'secret_required');
  const secret = cleanSecret(input.kind, input.secret);
  const co = await lockCompany(tx, companyId);
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(httpCredentials)
    .where(eq(httpCredentials.companyId, companyId));
  if (n >= HTTP_CREDENTIALS_PER_COMPANY) throw new InboxError(409, 'too_many_credentials');
  await refuseTaken(tx, companyId, name);
  const id = randomUUID();
  const [row] = await tx
    .insert(httpCredentials)
    .values({
      id,
      agencyId: co.agencyId,
      companyId,
      name,
      kind: input.kind,
      host,
      headerName,
      secret: seal(cipher, id, secret),
    })
    .returning();
  await audit(tx, a, {
    agencyId: co.agencyId,
    companyId,
    action: 'http_credential.create',
    targetType: 'http_credential',
    targetId: id,
    detail: { name, host },
  });
  return view(row as Row, []);
}

/** `PATCH /http-credentials/:id` (criteria 3-5): a new type or site needs the secret again. */
export async function updateHttpCredential(
  tx: Tx,
  a: AiActor,
  cipher: AuthCipher,
  id: string,
  input: HttpCredentialInput,
): Promise<HttpCredentialView> {
  const row = await rowOf(tx, a, id);
  const name = cleanName(input.name);
  const host = cleanHost(input.host);
  const headerName = cleanHeaderName(input.kind, input.headerName);
  const flows = (await flowsUsing(tx, row.companyId)).get(id) ?? [];
  if (host !== row.host && flows.length > 0) {
    throw new InboxError(409, 'credential_in_use', { flows });
  }
  if (!input.secret && (host !== row.host || input.kind !== row.kind)) {
    throw new InboxError(400, 'secret_required');
  }
  const secret = input.secret ? cleanSecret(input.kind, input.secret) : null;
  if (name !== row.name) {
    await lockCompany(tx, row.companyId);
    await refuseTaken(tx, row.companyId, name, id);
  }
  const changed = [
    ...(name !== row.name ? ['name'] : []),
    ...(input.kind !== row.kind ? ['kind'] : []),
    ...(host !== row.host ? ['host'] : []),
    ...(headerName !== row.headerName ? ['headerName'] : []),
    ...(secret ? ['secret'] : []),
  ];
  if (changed.length === 0) return view(row, flows);
  const [after] = await tx
    .update(httpCredentials)
    .set({
      name,
      kind: input.kind,
      host,
      headerName,
      ...(secret ? { secret: seal(cipher, id, secret) } : {}),
      updatedAt: new Date(),
    })
    .where(eq(httpCredentials.id, id))
    .returning();
  await audit(tx, a, {
    agencyId: row.agencyId,
    companyId: row.companyId,
    action: 'http_credential.update',
    targetType: 'http_credential',
    targetId: id,
    detail: { name, changed },
  });
  return view(after as Row, flows);
}

/** `DELETE /http-credentials/:id` (criterion 4). */
export async function deleteHttpCredential(tx: Tx, a: AiActor, id: string): Promise<void> {
  const row = await rowOf(tx, a, id);
  const flows = (await flowsUsing(tx, row.companyId)).get(id) ?? [];
  if (flows.length > 0) throw new InboxError(409, 'credential_in_use', { flows });
  await tx.delete(httpCredentials).where(eq(httpCredentials.id, id));
  await audit(tx, a, {
    agencyId: row.agencyId,
    companyId: row.companyId,
    action: 'http_credential.delete',
    targetType: 'http_credential',
    targetId: id,
    detail: { name: row.name },
  });
}

/** The site of each of these credentials of the company, for a flow's reference check. */
export async function credentialHosts(
  tx: Tx,
  companyId: string,
  ids: string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({ id: httpCredentials.id, host: httpCredentials.host })
    .from(httpCredentials)
    .where(and(eq(httpCredentials.companyId, companyId), inArray(httpCredentials.id, ids)));
  return new Map(rows.map((r) => [r.id, r.host]));
}
