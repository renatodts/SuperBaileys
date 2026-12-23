import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import {
  checkFlow,
  isFreeHeaderName,
  isJsonPath,
  readPath,
  readSaves,
  savesOk,
  wellFormed,
} from '@superbaileys/bot-engine';
import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  notInArray,
  or,
  sql,
} from 'drizzle-orm';
import { audit } from './accounts.js';
import { notAutomatic } from './automatic.js';
import {
  activeRun,
  type BotOutcome,
  changedOf,
  isOneToOne,
  lockConversation,
  none,
  resumeRun,
  startRun,
} from './bot.js';
import type { Db, Tx } from './client.js';
import { assertCanManage } from './contacts.js';
import { type Actor, findOrCreateContact, InboxError, type InboxTenant } from './inbox.js';
import { contactsByWaIds } from './merged.js';
import { jidDigits, normalizePhone, phoneVariants } from './phone.js';
import {
  botAgents,
  botRuns,
  botWebhookCalls,
  botWebhooks,
  contacts,
  conversations,
  messages,
  type WebhookInput,
  type WebhookVar,
  waNumbers,
} from './schema.js';
import { withTenant } from './tenant.js';
import type { AuthCipher } from './wa-crypto.js';

// Webhooks: another system starts a flow (51-http-integrations S3). The admin's side (criteria 21,
// 22, 31), what the public receiver checks and stores before answering (criteria 23-25), and the
// start itself, run by the worker's `bot.hook` job (criteria 26-32).

export const WEBHOOK_CIPHER_INFO = 'bot_webhooks/v1';
export const WEBHOOKS_PER_FLOW = 10;
export const WEBHOOK_BODY_MAX = 64 * 1024;
/** First contacts a day per WhatsApp number (criterion 28): more gets a number banned. */
export const WEBHOOK_NEW_PER_DAY = 20;
/** Starts a day per conversation (criterion 29). */
export const WEBHOOK_STARTS_PER_DAY = 10;
/** An older call starts nothing (criterion 27). */
export const WEBHOOK_CALL_MAX_AGE_MS = 10 * 60_000;
const KEY_WINDOW_MS = 24 * 3600_000;
const BODY_WINDOW_MS = 10 * 60_000;
const DAY_MS = 24 * 3600_000;
const HUMAN_MS = 2 * 3600_000;
const CALLS_KEPT_MS = 30 * DAY_MS;
const CALLS_SHOWN = 20;
const NAME_MAX = 60;

type Webhook = typeof botWebhooks.$inferSelect;
type Call = typeof botWebhookCalls.$inferSelect;

const signAad = (id: string) => `bot_webhooks:${id}:sign_secret`;
const secretAad = (id: string) => `bot_webhooks:${id}:secret`;
const sha256 = (v: string | Buffer) => createHash('sha256').update(v).digest();

// ------------------------------------------------------------------ the admin's side

export interface WebhookPatch {
  name?: string | undefined;
  numberId?: string | undefined;
  phonePath?: string | undefined;
  namePath?: string | null | undefined;
  vars?: WebhookVar[] | undefined;
  allowNew?: boolean | undefined;
  active?: boolean | undefined;
  /** Null removes the signature; the secret left out keeps the stored one. */
  signing?: { header: string; secret?: string | undefined } | null | undefined;
}

export interface WebhookCallView {
  id: string;
  at: string;
  /** `pending`, `started`, `skipped`, `refused` or `repeated`. */
  status: string;
  reason: string | null;
}

export interface WebhookView {
  id: string;
  name: string;
  active: boolean;
  number: { id: string; label: string };
  phonePath: string;
  namePath: string | null;
  vars: WebhookVar[];
  allowNew: boolean;
  /** The header the signature comes in; null = not signed. Its secret is never returned. */
  signHeader: string | null;
  calls: WebhookCallView[];
}

const bad = (field: string) => new InboxError(400, 'invalid_webhook', { field });

/** Headers that never reach the api from outside, or that the panel itself uses. */
const NOT_SIGNATURE =
  /^(x-sb-|origin$|referer$|x-forwarded-|x-real-ip$|forwarded$|via$|idempotency-key$)/i;

function cleanName(raw: string): string {
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name || name.length > NAME_MAX || /\p{Cc}/u.test(name)) throw bad('name');
  return name;
}

function cleanPath(raw: string, field: string): string {
  const path = raw.trim();
  if (!path || !isJsonPath(path)) throw bad(field);
  return path;
}

function cleanVars(raw: WebhookVar[]): WebhookVar[] {
  const vars = raw.map((v) => ({ path: v.path.trim(), name: v.name.trim() }));
  if (!savesOk(vars)) throw bad('vars');
  return vars;
}

function cleanSignature(cipher: AuthCipher, id: string, header: string, secret: string) {
  if (!/^[\x20-\x7e]{4,500}$/.test(secret)) throw bad('signSecret');
  return {
    signHeader: header,
    signSecret: cipher.encrypt(Buffer.from(secret, 'utf8'), signAad(id)),
  };
}

function cleanSignHeader(raw: string): string {
  const name = raw.trim();
  if (!isFreeHeaderName(name) || NOT_SIGNATURE.test(name)) throw bad('signHeader');
  return name;
}

const seal = (cipher: AuthCipher, id: string, secret: string) =>
  cipher.encrypt(Buffer.from(secret, 'utf8'), secretAad(id));

/** A new secret for the address: the hash checks the calls, the sealed copy shows it again. */
const newSecret = (cipher: AuthCipher, id: string) => {
  const secret = randomBytes(32).toString('base64url');
  return { secret, stored: { secretHash: sha256(secret), secret: seal(cipher, id, secret) } };
};

/** The secret of the address, or null when it was not kept or is not the one in use. */
function keptSecret(cipher: AuthCipher, w: Webhook): string | null {
  if (!w.secret) return null;
  try {
    const secret = cipher.decrypt(w.secret, secretAad(w.id)).toString('utf8');
    return sha256(secret).equals(Buffer.from(w.secretHash)) ? secret : null;
  } catch {
    return null;
  }
}

async function loadAgentOf(tx: Tx, actor: Actor, agentId: string, lock = false) {
  const q = tx.select().from(botAgents).where(eq(botAgents.id, agentId));
  const [agent] = lock ? await q.for('no key update') : await q;
  if (!agent) throw new InboxError(404, 'not_found');
  assertCanManage(actor, agent.companyId);
  return agent;
}

async function loadWebhook(tx: Tx, actor: Actor, id: string): Promise<Webhook> {
  const [row] = await tx.select().from(botWebhooks).where(eq(botWebhooks.id, id));
  if (!row) throw new InboxError(404, 'not_found');
  // the flow first, as a create does, so two saves never wait on each other
  await loadAgentOf(tx, actor, row.agentId, true);
  const [locked] = await tx.select().from(botWebhooks).where(eq(botWebhooks.id, id)).for('update');
  if (!locked) throw new InboxError(404, 'not_found');
  return locked;
}

async function numberOf(tx: Tx, companyId: string, id: string) {
  const [n] = await tx
    .select({ id: waNumbers.id })
    .from(waNumbers)
    .where(and(eq(waNumbers.id, id), eq(waNumbers.companyId, companyId)));
  if (!n) throw bad('numberId');
  return n.id;
}

async function refuseTaken(tx: Tx, agentId: string, name: string, except?: string) {
  const rows = await tx
    .select({ id: botWebhooks.id })
    .from(botWebhooks)
    .where(and(eq(botWebhooks.agentId, agentId), sql`lower(${botWebhooks.name}) = lower(${name})`));
  if (rows.some((r) => r.id !== except)) throw new InboxError(409, 'name_taken');
}

async function viewsOf(tx: Tx, where: ReturnType<typeof eq>): Promise<WebhookView[]> {
  const rows = await tx
    .select({ w: botWebhooks, label: waNumbers.label })
    .from(botWebhooks)
    .innerJoin(waNumbers, eq(waNumbers.id, botWebhooks.waNumberId))
    .where(where)
    .orderBy(asc(botWebhooks.createdAt), asc(botWebhooks.id));
  const out: WebhookView[] = [];
  for (const { w, label } of rows) {
    const calls = await tx
      .select()
      .from(botWebhookCalls)
      .where(eq(botWebhookCalls.webhookId, w.id))
      .orderBy(desc(botWebhookCalls.createdAt), desc(botWebhookCalls.id))
      .limit(CALLS_SHOWN);
    out.push({
      id: w.id,
      name: w.name,
      active: w.active,
      number: { id: w.waNumberId, label },
      phonePath: w.phonePath,
      namePath: w.namePath,
      vars: w.vars,
      allowNew: w.allowNew,
      signHeader: w.signHeader,
      calls: calls.map((c) => {
        // its job was lost: nothing will start it any more
        const lost = c.status === 'pending' && isOld(c, new Date());
        return {
          id: c.id,
          at: c.createdAt.toISOString(),
          status: lost ? 'skipped' : c.status,
          reason: lost ? 'expired' : c.reason,
        };
      }),
    });
  }
  return out;
}

const oneView = async (tx: Tx, id: string) =>
  (await viewsOf(tx, eq(botWebhooks.id, id)))[0] as WebhookView;

const isOld = (c: Pick<Call, 'createdAt'>, now: Date) =>
  now.getTime() - c.createdAt.getTime() > WEBHOOK_CALL_MAX_AGE_MS;

/** `GET /bot-agents/:id/webhooks` (criteria 21, 31). */
export async function listWebhooks(tx: Tx, actor: Actor, agentId: string): Promise<WebhookView[]> {
  await loadAgentOf(tx, actor, agentId);
  return viewsOf(tx, eq(botWebhooks.agentId, agentId));
}

/** `POST /bot-agents/:id/webhooks` (criteria 21, 22). */
export async function createWebhook(
  tx: Tx,
  actor: Actor,
  cipher: AuthCipher,
  agentId: string,
  input: WebhookPatch & { name: string; numberId: string },
): Promise<WebhookView & { secret: string }> {
  const agent = await loadAgentOf(tx, actor, agentId, true);
  const name = cleanName(input.name);
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(botWebhooks)
    .where(eq(botWebhooks.agentId, agentId));
  if (n >= WEBHOOKS_PER_FLOW) throw new InboxError(409, 'too_many_webhooks');
  await refuseTaken(tx, agentId, name);
  const id = randomUUID();
  const { secret, stored } = newSecret(cipher, id);
  if (input.signing && !input.signing.secret) throw bad('signSecret');
  await tx.insert(botWebhooks).values({
    id,
    agencyId: agent.agencyId,
    companyId: agent.companyId,
    agentId,
    waNumberId: await numberOf(tx, agent.companyId, input.numberId),
    name,
    active: input.active ?? true,
    ...stored,
    phonePath: cleanPath(input.phonePath ?? 'phone', 'phonePath'),
    namePath: input.namePath?.trim() ? cleanPath(input.namePath, 'namePath') : null,
    vars: cleanVars(input.vars ?? []),
    allowNew: input.allowNew ?? false,
    ...(input.signing
      ? cleanSignature(
          cipher,
          id,
          cleanSignHeader(input.signing.header),
          input.signing.secret as string,
        )
      : {}),
  });
  await auditWebhook(tx, actor, agent, id, 'create', { name, flow: agent.name });
  return { ...(await oneView(tx, id)), secret };
}

const auditWebhook = (
  tx: Tx,
  actor: Actor,
  t: InboxTenant,
  id: string,
  what: 'create' | 'update' | 'rotate' | 'delete',
  detail: Record<string, unknown>,
) =>
  audit(tx, actor, {
    agencyId: t.agencyId,
    companyId: t.companyId,
    action: `bot_webhook.${what}`,
    targetType: 'bot_webhook',
    targetId: id,
    detail,
  });

/** `PATCH /bot-webhooks/:id` (criterion 21). */
export async function updateWebhook(
  tx: Tx,
  actor: Actor,
  cipher: AuthCipher,
  id: string,
  patch: WebhookPatch,
): Promise<WebhookView> {
  const w = await loadWebhook(tx, actor, id);
  const set: Partial<typeof botWebhooks.$inferInsert> = {};
  if (patch.name !== undefined) {
    const name = cleanName(patch.name);
    if (name !== w.name) {
      await refuseTaken(tx, w.agentId, name, id);
      set.name = name;
    }
  }
  if (patch.numberId !== undefined && patch.numberId !== w.waNumberId) {
    set.waNumberId = await numberOf(tx, w.companyId, patch.numberId);
  }
  if (patch.phonePath !== undefined) {
    const phonePath = cleanPath(patch.phonePath, 'phonePath');
    if (phonePath !== w.phonePath) set.phonePath = phonePath;
  }
  if (patch.namePath !== undefined) {
    const namePath = patch.namePath?.trim() ? cleanPath(patch.namePath, 'namePath') : null;
    if (namePath !== w.namePath) set.namePath = namePath;
  }
  if (patch.vars !== undefined) {
    const vars = cleanVars(patch.vars);
    const flat = (vs: WebhookVar[]) => JSON.stringify(vs.map((v) => [v.path, v.name]));
    if (flat(vars) !== flat(w.vars)) set.vars = vars;
  }
  if (patch.allowNew !== undefined && patch.allowNew !== w.allowNew) set.allowNew = patch.allowNew;
  if (patch.active !== undefined && patch.active !== w.active) set.active = patch.active;
  if (patch.signing === null) {
    if (w.signHeader) Object.assign(set, { signHeader: null, signSecret: null });
  } else if (patch.signing) {
    const header = cleanSignHeader(patch.signing.header);
    if (patch.signing.secret) {
      Object.assign(set, cleanSignature(cipher, id, header, patch.signing.secret));
    } else if (!w.signSecret) throw bad('signSecret');
    else if (header !== w.signHeader) set.signHeader = header;
  }
  const changed = Object.keys(set);
  if (changed.length > 0) {
    await tx
      .update(botWebhooks)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(botWebhooks.id, id));
    // names of the parts only: a path or header is configuration, a secret is not (criterion 34)
    await auditWebhook(tx, actor, w, id, 'update', { name: set.name ?? w.name, changed });
  }
  return oneView(tx, id);
}

/** `GET /bot-webhooks/:id/address` (105 criteria 2, 3, 5): for who may edit the webhook. */
export async function webhookSecret(
  tx: Tx,
  actor: Actor,
  cipher: AuthCipher,
  id: string,
): Promise<{ secret: string | null }> {
  const [w] = await tx.select().from(botWebhooks).where(eq(botWebhooks.id, id));
  if (!w) throw new InboxError(404, 'not_found');
  await loadAgentOf(tx, actor, w.agentId);
  return { secret: keptSecret(cipher, w) };
}

/** `POST /bot-webhooks/:id/rotate` (criterion 22): the old address stops at once. */
export async function rotateWebhook(
  tx: Tx,
  actor: Actor,
  cipher: AuthCipher,
  id: string,
): Promise<WebhookView & { secret: string }> {
  const w = await loadWebhook(tx, actor, id);
  const { secret, stored } = newSecret(cipher, id);
  await tx
    .update(botWebhooks)
    .set({ ...stored, updatedAt: new Date() })
    .where(eq(botWebhooks.id, id));
  await auditWebhook(tx, actor, w, id, 'rotate', { name: w.name });
  return { ...(await oneView(tx, id)), secret };
}

/** `DELETE /bot-webhooks/:id`. */
export async function deleteWebhook(tx: Tx, actor: Actor, id: string): Promise<void> {
  const w = await loadWebhook(tx, actor, id);
  await tx.delete(botWebhooks).where(eq(botWebhooks.id, id));
  await auditWebhook(tx, actor, w, id, 'delete', { name: w.name });
}

// ------------------------------------------------------------------ the public receiver

/** Whose address it is, or null for a wrong id or secret or a company that is off (criterion 24). */
export async function findWebhook(
  appDb: Db,
  id: string,
  secret: string,
): Promise<InboxTenant | null> {
  if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) return null;
  const [row] = await appDb.execute<{
    agency_id: string;
    company_id: string;
    secret_hash: Uint8Array;
  }>(sql`select * from webhook_for_call(${id}::uuid)`);
  const given = sha256(secret);
  // the same comparison for an unknown id
  const stored = row ? Buffer.from(row.secret_hash) : randomBytes(32);
  if (stored.length !== given.length || !timingSafeEqual(stored, given) || !row) return null;
  return { agencyId: row.agency_id, companyId: row.company_id };
}

/** HMAC-SHA256 over the raw body, in hex or base64, with or without `sha256=` (criterion 24). */
export function signatureOk(secret: string, body: Buffer, header: string | undefined): boolean {
  const given = (header ?? '').trim().replace(/^sha256=/i, '');
  const mac = createHmac('sha256', secret).update(body).digest();
  const got = /^[0-9a-f]{64}$/i.test(given)
    ? Buffer.from(given, 'hex')
    : /^[A-Za-z0-9+/_-]{43}=?$/.test(given)
      ? Buffer.from(given, 'base64')
      : null;
  return !!got && got.length === mac.length && timingSafeEqual(got, mac);
}

export type WebhookRefusal =
  'too_large' | 'invalid_signature' | 'invalid_json' | 'invalid_phone' | 'rate_limited';

export type Received =
  /** `queue`: the caller queues the call; false when it was queued before (criterion 25). */
  { ok: true; id: string; queue: boolean } | { ok: false; code: WebhookRefusal };

/** A row that only tells the admin something happened: the newest 20 of its kind are kept. */
async function note(tx: Tx, w: Webhook, status: 'refused' | 'repeated', reason: string | null) {
  await tx.insert(botWebhookCalls).values({
    agencyId: w.agencyId,
    companyId: w.companyId,
    webhookId: w.id,
    waNumberId: w.waNumberId,
    status,
    reason,
    doneAt: new Date(),
  });
  const kind = and(eq(botWebhookCalls.webhookId, w.id), eq(botWebhookCalls.status, status));
  const keep = await tx
    .select({ id: botWebhookCalls.id })
    .from(botWebhookCalls)
    .where(kind)
    .orderBy(desc(botWebhookCalls.createdAt), desc(botWebhookCalls.id))
    .limit(CALLS_SHOWN);
  await tx.delete(botWebhookCalls).where(
    and(
      kind,
      notInArray(
        botWebhookCalls.id,
        keep.map((k) => k.id),
      ),
    ),
  );
}

/** Lists a refusal the api decided by itself (size, rate). */
export async function noteRefusal(
  appDb: Db,
  t: InboxTenant,
  webhookId: string,
  reason: WebhookRefusal,
): Promise<void> {
  await withTenant(appDb, ctxOf(t), async (tx) => {
    const [w] = await tx.select().from(botWebhooks).where(eq(botWebhooks.id, webhookId));
    if (w) await note(tx, w, 'refused', reason);
  });
}

/**
 * Checks one request and stores what the flow needs of it (criteria 24, 25). Repeats are settled
 * under a lock on the webhook and the key, so two that arrive together start one flow.
 */
export async function receiveWebhook(
  appDb: Db,
  cipher: AuthCipher,
  t: InboxTenant,
  webhookId: string,
  request: {
    /** The secret of the address, already checked by `findWebhook`. */
    secret: string;
    body: Buffer;
    header: (name: string) => string | undefined;
  },
  now: Date = new Date(),
): Promise<Received> {
  return withTenant(appDb, ctxOf(t), async (tx): Promise<Received> => {
    const [w] = await tx.select().from(botWebhooks).where(eq(botWebhooks.id, webhookId));
    // deleted since the address was checked: nobody is left to list it for
    if (!w) return { ok: false, code: 'invalid_signature' };
    if (keptSecret(cipher, w) === null) {
      // made before the address was kept: this call brings it (105 criterion 4)
      const inUse = and(
        eq(botWebhooks.id, w.id),
        eq(botWebhooks.secretHash, sha256(request.secret)),
      );
      // apart: a call is never lost for it, and the next one tries again
      await tx
        .transaction(async (sp) => {
          const secret = seal(cipher, w.id, request.secret);
          await sp.update(botWebhooks).set({ secret }).where(inUse);
        })
        .catch(() => undefined);
    }
    const refuse = async (code: WebhookRefusal): Promise<Received> => {
      await note(tx, w, 'refused', code);
      return { ok: false, code };
    };
    if (request.body.length > WEBHOOK_BODY_MAX) return refuse('too_large');
    if (w.signHeader && w.signSecret) {
      let secret: string;
      try {
        secret = cipher.decrypt(w.signSecret, signAad(w.id)).toString('utf8');
      } catch {
        return refuse('invalid_signature');
      }
      if (!signatureOk(secret, request.body, request.header(w.signHeader))) {
        return refuse('invalid_signature');
      }
    }
    let json: unknown;
    const text = request.body.toString('utf8').replace(/^\ufeff/, '');
    try {
      json = JSON.parse(text);
    } catch {
      return refuse('invalid_json');
    }
    const phone = normalizePhone(readPath(json, w.phonePath));
    if (!phone) return refuse('invalid_phone');

    const key = request.header('idempotency-key')?.trim();
    const dedupe = key
      ? `k:${sha256(key).toString('hex')}`
      : `b:${sha256(request.body).toString('hex')}`;
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`webhook:${w.id}:${dedupe}`}, 0))`,
    );
    const [first] = await tx
      .select()
      .from(botWebhookCalls)
      .where(
        and(
          eq(botWebhookCalls.webhookId, w.id),
          eq(botWebhookCalls.dedupe, dedupe),
          gt(
            botWebhookCalls.createdAt,
            new Date(now.getTime() - (key ? KEY_WINDOW_MS : BODY_WINDOW_MS)),
          ),
        ),
      )
      .orderBy(desc(botWebhookCalls.createdAt))
      .limit(1);
    if (first) {
      await note(tx, w, 'repeated', null);
      // still pending: its first request may have died before queueing it; the job id dedupes
      return { ok: true, id: first.id, queue: first.status === 'pending' };
    }
    await sweep(tx, w.companyId, now);
    const id = randomUUID();
    await tx.insert(botWebhookCalls).values({
      id,
      agencyId: w.agencyId,
      companyId: w.companyId,
      webhookId: w.id,
      waNumberId: w.waNumberId,
      dedupe,
      status: 'pending',
      input: {
        phone,
        name: w.namePath ? wellFormed(readPath(json, w.namePath).slice(0, 120)) || null : null,
        vars: readSaves(text, w.vars),
      },
      createdAt: now,
    });
    return { ok: true, id, queue: true };
  });
}

/** Old calls go, and what a lost call still held of its request is erased (door 4). */
async function sweep(tx: Tx, companyId: string, now: Date): Promise<void> {
  await tx
    .delete(botWebhookCalls)
    .where(
      and(
        eq(botWebhookCalls.companyId, companyId),
        lt(botWebhookCalls.createdAt, new Date(now.getTime() - CALLS_KEPT_MS)),
      ),
    );
  await tx
    .update(botWebhookCalls)
    .set({ status: 'skipped', reason: 'expired', input: null, doneAt: now })
    .where(
      and(
        eq(botWebhookCalls.companyId, companyId),
        eq(botWebhookCalls.status, 'pending'),
        lt(botWebhookCalls.createdAt, new Date(now.getTime() - 2 * WEBHOOK_CALL_MAX_AGE_MS)),
      ),
    );
}

// ------------------------------------------------------------------ the start (worker)

export interface HookRef extends InboxTenant {
  callId: string;
  /** The gateway's answer about the phone (door 6). */
  found?: { jid: string | null; lid: string | null } | { failed: true } | undefined;
  /** The lookup never came back: close the call. */
  late?: true | undefined;
}

/** Why a call started nothing (criterion 27); the web has the words. */
export type SkipReason =
  | 'expired'
  | 'webhook_gone'
  | 'webhook_off'
  | 'flow_off'
  | 'flow_invalid'
  | 'number_off'
  | 'own_number'
  | 'contact_off'
  | 'new_not_allowed'
  | 'new_limit'
  | 'not_on_whatsapp'
  | 'lookup_failed'
  | 'busy'
  | 'bot_off'
  | 'human_recent'
  | 'too_many'
  | 'failed';

export type HookResult =
  | { kind: 'none' }
  | { kind: 'skipped'; reason: SkipReason }
  | { kind: 'lookup'; numberId: string; phone: string }
  | { kind: 'started'; outcome: BotOutcome };

const ctxOf = (t: InboxTenant) => ({ agencyId: t.agencyId, companyIds: [t.companyId] });

/** Closes a call that could not be processed (its job failed every attempt). */
export async function failWebhookCall(appDb: Db, ref: HookRef): Promise<void> {
  await withTenant(appDb, ctxOf(ref), (tx) => finish(tx, ref.callId, 'skipped', 'failed'));
}

async function finish(
  tx: Tx,
  id: string,
  status: 'started' | 'skipped',
  reason: SkipReason | null,
  more: { conversationId?: string; runId?: string } = {},
): Promise<void> {
  await tx
    .update(botWebhookCalls)
    .set({ status, reason, ...more, input: null, doneAt: new Date() })
    .where(and(eq(botWebhookCalls.id, id), eq(botWebhookCalls.status, 'pending')));
}

/**
 * The person of a phone in the CRM. A contact whose WhatsApp id is another number's is not them,
 * nor one known only by LID, whose phone somebody typed, unless a merge made that phone an id
 * (60-contact-merge criterion 21).
 */
async function contactOfPhone(tx: Tx, companyId: string, phone: string) {
  const forms = phoneVariants(phone);
  const jids = forms.map((f) => `${f}@s.whatsapp.net`);
  const merged = (await contactsByWaIds(tx, companyId, jids)).map((w) => w.contact.id);
  const rows = await tx
    .select()
    .from(contacts)
    .where(
      and(
        eq(contacts.companyId, companyId),
        or(
          inArray(contacts.jid, jids),
          and(inArray(contacts.phone, forms), isNull(contacts.jid), isNull(contacts.lid)),
          ...(merged.length ? [inArray(contacts.id, merged)] : []),
        ),
      ),
    )
    .orderBy(asc(contacts.createdAt), asc(contacts.id));
  const exact = `${phone}@s.whatsapp.net`;
  return (
    rows.find((r) => r.jid === exact) ??
    rows.find((r) => jidDigits(r.jid)) ??
    rows.find((r) => r.lid) ??
    rows[0] ??
    null
  );
}

/** Whether this person ever wrote to this number (criterion 28). */
async function hasWritten(tx: Tx, numberId: string, contactId: string): Promise<boolean> {
  const [m] = await tx
    .select({ id: messages.id })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .where(
      and(
        eq(conversations.waNumberId, numberId),
        eq(conversations.contactId, contactId),
        eq(messages.direction, 'in'),
      ),
    )
    .limit(1);
  return !!m;
}

/** Takes one of the number's places for new people today; the lock makes the count exact. */
async function takeNewPlace(tx: Tx, call: Call, now: Date): Promise<boolean> {
  if (call.newAt) return true;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`webhook-new:${call.waNumberId}`}, 0))`,
  );
  const [{ n } = { n: 0 }] = await tx
    .select({ n: count() })
    .from(botWebhookCalls)
    .where(
      and(
        eq(botWebhookCalls.waNumberId, call.waNumberId),
        gt(botWebhookCalls.newAt, new Date(now.getTime() - DAY_MS)),
      ),
    );
  if (n >= WEBHOOK_NEW_PER_DAY) return false;
  await tx.update(botWebhookCalls).set({ newAt: now }).where(eq(botWebhookCalls.id, call.id));
  return true;
}

/**
 * One `bot.hook` job (criteria 26-30): starts the webhook's flow with the person of the request,
 * asks for a number lookup first when WhatsApp's id of the person is unknown, or marks the call
 * with the reason nothing started. A retried job that already started recovers what the first turn
 * owed (criterion 16).
 */
export async function startWebhookCall(
  appDb: Db,
  ref: HookRef,
  options: { retried?: boolean; now?: Date } = {},
): Promise<HookResult> {
  const now = options.now ?? new Date();
  return withTenant(appDb, ctxOf(ref), async (tx): Promise<HookResult> => {
    const [call] = await tx
      .select()
      .from(botWebhookCalls)
      .where(eq(botWebhookCalls.id, ref.callId))
      .for('update');
    if (!call) return { kind: 'none' };
    if (call.status !== 'pending') {
      if (!options.retried || !call.runId || !call.conversationId) return { kind: 'none' };
      const { conversationId, runId } = call;
      const outcome = await resumeRun(tx, { ...ref, conversationId, runId, turn: 0 });
      return outcome ? { kind: 'started', outcome } : { kind: 'none' };
    }
    const skip = async (reason: SkipReason): Promise<HookResult> => {
      await finish(tx, call.id, 'skipped', reason);
      return { kind: 'skipped', reason };
    };
    const input = call.input;
    if (ref.late || isOld(call, now) || !input) return skip('expired');
    const [w] = call.webhookId
      ? await tx.select().from(botWebhooks).where(eq(botWebhooks.id, call.webhookId))
      : [];
    if (!w) return skip('webhook_gone');
    if (!w.active) return skip('webhook_off');
    const [agent] = await tx
      .select()
      .from(botAgents)
      .where(eq(botAgents.id, w.agentId))
      // a flow being switched off at this moment is waited for, not started
      .for('key share');
    if (!agent?.active) return skip('flow_off');
    if (!checkFlow(agent.flow).ok) return skip('flow_invalid');
    // the number the call came for: a webhook moved meanwhile starts nothing on the wrong one
    const [number] = await tx.select().from(waNumbers).where(eq(waNumbers.id, w.waNumberId));
    if (!number || number.id !== call.waNumberId || number.desiredState !== 'running') {
      return skip('number_off');
    }
    if (number.phone && phoneVariants(input.phone).includes(number.phone))
      return skip('own_number');

    let contact = await contactOfPhone(tx, w.companyId, input.phone);
    if (contact?.botDisabled) return skip('contact_off');
    if (!contact || !(await hasWritten(tx, number.id, contact.id))) {
      if (!w.allowNew) return skip('new_not_allowed');
      if (!(await takeNewPlace(tx, call, now))) return skip('new_limit');
    }
    if (!contact || !(contact.jid || contact.lid)) {
      if (!ref.found) return { kind: 'lookup', numberId: number.id, phone: input.phone };
      if ('failed' in ref.found) return skip('lookup_failed');
      if (!ref.found.jid) return skip('not_on_whatsapp');
      contact = await findOrCreateContact(tx, {
        agencyId: w.agencyId,
        companyId: w.companyId,
        chatJid: ref.found.jid,
        ...(ref.found.lid ? { chatJidAlt: ref.found.lid } : {}),
        fromMe: false,
        // fills an empty name only (criterion 32)
        ...(input.name ? { givenName: input.name } : {}),
      });
      if (!contact) return skip('lookup_failed');
      // the id may belong to a contact the phone did not find
      if (contact.botDisabled) return skip('contact_off');
    }
    if (!isOneToOne(contact)) return skip('not_on_whatsapp');

    const [created] = await tx
      .insert(conversations)
      .values({
        agencyId: w.agencyId,
        companyId: w.companyId,
        waNumberId: number.id,
        contactId: contact.id,
        status: 'resolved',
        queueId: number.queueId,
        lastMessageAt: now,
        lastMessagePreview: '',
      })
      .onConflictDoNothing()
      .returning({ id: conversations.id });
    const [existing] = created
      ? [created]
      : await tx
          .select({ id: conversations.id })
          .from(conversations)
          .where(
            and(eq(conversations.waNumberId, number.id), eq(conversations.contactId, contact.id)),
          );
    const c = existing ? await lockConversation(tx, existing.id) : null;
    if (!c) return skip('busy');
    if (c.botOff) return skip('bot_off');
    if (c.status !== 'resolved' || (await activeRun(tx, c.id))) return skip('busy');
    const [human] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.conversationId, c.id),
          eq(messages.direction, 'out'),
          inArray(messages.authorType, ['user', 'phone']),
          notAutomatic(),
          gt(messages.createdAt, new Date(now.getTime() - HUMAN_MS)),
        ),
      )
      .limit(1);
    if (human) return skip('human_recent');
    const [{ n } = { n: 0 }] = await tx
      .select({ n: count() })
      .from(botWebhookCalls)
      .where(
        and(
          eq(botWebhookCalls.conversationId, c.id),
          eq(botWebhookCalls.status, 'started'),
          gt(botWebhookCalls.createdAt, new Date(now.getTime() - DAY_MS)),
        ),
      );
    if (n >= WEBHOOK_STARTS_PER_DAY) return skip('too_many');

    // reopened by the business: it waits in the number's queue when the flow hands it over
    // (58-inbox-queues criterion 3)
    if (c.queueId !== number.queueId) {
      await tx
        .update(conversations)
        .set({ queueId: number.queueId, queueSkipUserId: null })
        .where(eq(conversations.id, c.id));
    }
    const outcome = await startRun(tx, c, agent, contact, null, '', undefined, {
      name: w.name,
      vars: input.vars,
    });
    const [run] = await tx
      .select({ id: botRuns.id })
      .from(botRuns)
      .where(and(eq(botRuns.conversationId, c.id), eq(botRuns.trigger, 'webhook')))
      .orderBy(desc(botRuns.startedAt))
      .limit(1);
    if (!run) return skip('flow_invalid');
    await finish(tx, call.id, 'started', null, { conversationId: c.id, runId: run.id });
    return {
      kind: 'started',
      outcome: { ...outcome, changed: changedOf(c), contactId: contact.id },
    };
  });
}
