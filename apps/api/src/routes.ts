import type { AiClient, sendHttp, WebOptions } from '@superbaileys/ai';
import type { Currency } from '@superbaileys/bot-engine';
import {
  type AiConfig,
  type AuthCipher,
  addNumber,
  agentNamesByNumber,
  assertRoom,
  audit,
  canManageCrm,
  cleanSignature,
  collectReadReceipts,
  conversationHistory,
  createSession,
  type Db,
  defaultCompanyIds,
  deleteSession,
  endOnboarding,
  findUserByEmail,
  firstSteps,
  getBotOnResolvePreference,
  getConversation,
  getCurrency,
  getLocalePreference,
  getMarkReadPreference,
  getMode,
  getNumber,
  getOnboarding,
  getReceivingPreference,
  getSignaturePreference,
  groupPanel,
  HISTORY_SYNC_DAYS,
  HISTORY_SYNC_MAX_CONVERSATIONS,
  type HistoryFetchInput,
  type HistoryWait,
  hashPassword,
  historyProgressOf,
  InboxError,
  isProblemNumber,
  listAssignees,
  listConversations,
  listMessages,
  listNumbers,
  type Mode,
  markRead,
  numbersHistory,
  ONBOARDING_KEYS,
  type Onboarding,
  PANEL_LOCALES,
  type PanelLocale,
  type PersonKeys,
  pickHistoryConversations,
  postMessage,
  releaseConversation,
  requestHistory,
  resolveConversation,
  roleIn,
  saveGroupBot,
  setBotOnResolvePreference,
  setConversationBot,
  setLocalePreference,
  setMarkReadPreference,
  setNumberDesiredState,
  setNumberQueue,
  setNumberTyping,
  setReceivingPreference,
  setSessionAgency,
  setSignaturePreference,
  stampReadReceipts,
  type Tx,
  takeConversation,
  transferConversation,
  verifyPassword,
  whatsappUnreadFor,
  withTenant,
} from '@superbaileys/db';
import {
  enqueueHistoryFetch,
  enqueueRead,
  enqueueSend,
  hintStoreCheck,
  hintStoreSend,
  historyJobsQueued,
  MAX_MENTIONS,
  publishRealtime,
  type RealtimeEvent,
  s3MediaStore,
  WA_HISTORY_DEFAULT_LIMITS,
  WA_HISTORY_KEYS,
  WA_KEYS,
} from '@superbaileys/shared';
import type { StoreMode } from '@superbaileys/store';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import QRCode from 'qrcode';
import { z } from 'zod';
import { auditLogin, registerAccountRoutes } from './accounts-routes.js';
import { registerAiAdminRoutes } from './ai-admin-routes.js';
import { type McpDiscover, registerMcpRoutes } from './ai-mcp-routes.js';
import type { McpOpen } from './ai-mcp-test.js';
import { registerAiRoutes } from './ai-routes.js';
import { createTestToolIo } from './ai-web-io.js';
import { registerBotRoutes } from './bot-routes.js';
import { registerBrandingRoutes } from './branding-routes.js';
import { registerBuilderRoutes } from './builder-routes.js';
import { registerContactToolsRoutes } from './contact-tools-routes.js';
import { registerCrmRoutes } from './crm-routes.js';
import { createDomainNet, type DomainNet } from './domain-net.js';
import { registerDomainRoutes } from './domain-routes.js';
import { registerFeedRoutes } from './feed-routes.js';
import { registerHookRoutes } from './hook-routes.js';
import { registerHttpRoutes } from './http-routes.js';
import { registerInboxToolsRoutes } from './inbox-tools-routes.js';
import { registerKbRoutes } from './kb-routes.js';
import { type MediaDeps, registerMediaRoutes } from './media-routes.js';
import { registerOrderRoutes } from './order-routes.js';
import type { PdfOptions } from './pdf-text.js';
import { registerPrivacyRoutes } from './privacy-routes.js';
import { registerQueueRoutes } from './queue-routes.js';
import type { RealtimeHub } from './realtime.js';
import { registerSalesRoutes } from './sales-routes.js';
import {
  type Auth,
  authenticate,
  clientIp,
  isHttps,
  isThrottled,
  recordFailure,
  requestAccess,
  sessionCookie,
  unauthenticated,
} from './session.js';
import { registerStoreRoutes } from './store-routes.js';
import { registerTranscriptionRoutes } from './transcription-routes.js';
import type { VersionInfo } from './updates.js';

export interface InboxDeps {
  db: Db;
  redis: Redis;
  hub?: RealtimeHub;
  queuePrefix?: string;
  /** How often an SSE stream re-checks its session and access (criterion 8). */
  recheckMs?: number;
  pingMs?: number;
  /** Owner connection for instance-level account routes (05-accounts); absent in older tests. */
  ownerDb?: Db;
  /** Tests only: what is known of new versions, without asking GitHub (107-version-notice). */
  updates?: () => Promise<VersionInfo>;
  /** How long queuing a read receipt may take before `/read` answers 503 (07 criterion 10). */
  queueTimeoutMs?: number;
  /** How long a person waits for WhatsApp to answer the api (61-crm-tools); shorter in tests. */
  askWaitMs?: number;
  /** Tests only: how long the store waits for what became of a message it asked for. */
  answerByMs?: number;
  /** S3 and ffmpeg for inbox media (04-inbox-media); absent in tests that do not need them. */
  media?: MediaDeps;
  /** Agency domains (52-agency-domains): `CUSTOM_DOMAIN_TARGET`, and the network in tests. */
  domains?: { targetHost: string; net?: DomainNet };
  /** Knows who was erased, and marks who is (93-privacy); absent in tests that do not need it. */
  personKeys?: PersonKeys;
  /** Online stores (69-store-products): HKDF info `stores/v1`, `STORE_MODE`, `STORE_SIM_HOSTS`. */
  store?: {
    cipher: AuthCipher;
    mode: StoreMode;
    simHosts: readonly string[];
    timeoutMs?: number;
  };
  /** AI connections and agents (13-ai-agents); absent in tests that do not need them. */
  /** Tests only: another PDF script or timeout (36-knowledge-base criterion 18). */
  kbPdf?: PdfOptions;
  ai?: {
    cfg: AiConfig;
    client: AiClient;
    /** `AI_TIMEOUT_MS` of the client, for the in-flight slot lifetime; absent = the 300 s maximum. */
    timeoutMs?: number;
    /** Platform › AI's search key (18-ai-tools door 3, HKDF info `ai_settings/v1`). */
    settingsCipher: AuthCipher;
    /** "Read page" and "Web search"; tests point them at local servers. */
    web?: WebOptions;
    /** MCP server headers (35-mcp-servers door 2, HKDF info `mcp_servers/v1`). */
    mcpCipher?: AuthCipher;
    /** Tests only: discovery and "Test" calls against a local server. */
    mcpDiscover?: McpDiscover;
    mcpOpen?: McpOpen;
    /** The credential vault (51-http-integrations door 1, HKDF info `http_credentials/v1`). */
    httpCipher?: AuthCipher;
    /** Signature secrets of webhooks (51 door 3, HKDF info `bot_webhooks/v1`). */
    webhookCipher?: AuthCipher;
    /** Tests only: "Test" calls against a local server. */
    sendHttp?: typeof sendHttp;
  };
}

const uuid = z.string().uuid();
const loginBody = z.object({
  email: z.string().min(1).max(320),
  password: z.string().min(1).max(1024),
});
const listQuery = z.object({
  view: z.enum(['mine', 'waiting', 'all', 'resolved', 'groups']).default('all'),
  companyId: uuid.optional(),
  /** 58-inbox-queues criterion 7 */
  queue: z.union([uuid, z.enum(['mine', 'none'])]).optional(),
  /** 61-crm-tools criterion 12 */
  tagId: uuid.optional(),
  cursor: z.string().max(200).optional(),
});
const postBody = z.object({
  /** Absent only with a poll; an empty text is refused by `postMessage`. */
  text: z.string().default(''),
  /** 62-special-messages criterion 13: `postMessage` checks it (`invalid_poll`). */
  poll: z.unknown().optional(),
  clientMessageId: uuid,
  quotedMessageId: uuid.optional(),
  note: z.boolean().optional(),
  /** Group only (24-wa-groups criteria 17, 18). */
  mentions: z.array(z.string().min(1).max(80)).max(MAX_MENTIONS).optional(),
  mentionAll: z.boolean().optional(),
});

function meOf(
  auth: Auth,
  prefs: {
    markReadOnWhatsApp: boolean;
    botOnResolve: 'ask' | 'on' | 'off';
    signMessages: boolean;
    signature: string | null;
    receiving: boolean;
    locale: PanelLocale | null;
    onboarding: Onboarding;
  },
  mode: Mode,
  currency: Currency,
  defaults: readonly string[] = [],
) {
  return {
    user: auth.session.user,
    agencies: auth.access.agencies,
    activeAgencyId: auth.access.activeAgencyId,
    // 48-screen-layout criterion 11: the default company is pre-selected by the pickers
    companies: auth.access.companies.map((c) => ({ ...c, isDefault: defaults.includes(c.id) })),
    isMaster: auth.access.isMaster,
    isSuperAdmin: auth.session.isSuperAdmin,
    canManageTeam: auth.access.isMaster || auth.access.companies.some((c) => c.role === 'admin'),
    preferences: prefs,
    // 91-operation-mode: what the panel shows, never what a person may do
    mode,
    // 103-platform-currency: what every amount is in
    currency,
  };
}

export function registerRoutes(app: FastifyInstance, deps: InboxDeps): void {
  const { db, redis } = deps;
  // A real hash, so an unknown e-mail costs the same scrypt as a wrong password.
  const dummyHash = hashPassword(crypto.randomUUID());
  const publish = (e: RealtimeEvent) => publishRealtime(redis, e).catch(() => undefined);
  const me = async (auth: Auth) =>
    meOf(
      auth,
      {
        markReadOnWhatsApp: await getMarkReadPreference(db, auth.session.user.id),
        botOnResolve: await getBotOnResolvePreference(db, auth.session.user.id),
        ...(await getSignaturePreference(db, auth.session.user.id)),
        receiving: await getReceivingPreference(db, auth.session.user.id),
        locale: await getLocalePreference(db, auth.session.user.id),
        onboarding: await getOnboarding(db, auth.session.user.id),
      },
      await getMode(db),
      await getCurrency(db),
      auth.access.ctx ? await withTenant(db, auth.access.ctx, (tx) => defaultCompanyIds(tx)) : [],
    );

  // CSRF (AD-017): every non-GET route requires a header a cross-site form cannot send.
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.url === '/health') return;
    // the webhook receiver has no session to protect: its address is the proof (AD-070)
    if ((req.routeOptions.config as { csrf?: boolean } | undefined)?.csrf === false) return;
    if (req.headers['x-sb-csrf'] !== '1') return reply.code(403).send({ error: 'csrf' });
  });

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof InboxError) {
      return reply.code(err.status).send({ error: err.code, ...(err.detail ?? {}) });
    }
    if (err instanceof z.ZodError) return reply.code(400).send({ error: 'invalid_request' });
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 413) return reply.code(413).send({ error: 'too_large' });
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: 'invalid_request' });
    }
    const e = err as { message?: string; code?: string; cause?: { code?: string } };
    // A failed query's message carries its parameters (names, phones, field values): log the
    // database error code only (08-crm criterion 42a, review finding 3).
    const message = e.message?.startsWith('Failed query')
      ? `database query failed (${e.cause?.code ?? 'unknown'})`
      : e.message;
    app.log.error({ err: { message, code: e.code ?? e.cause?.code } }, 'request failed');
    return reply.code(500).send({ error: 'internal' });
  });

  const authed =
    <T>(fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>) =>
    async (req: FastifyRequest, reply: FastifyReply) => {
      const auth = await authenticate(db, req);
      if (!auth) return unauthenticated(reply);
      req.auth = auth;
      return fn(req, reply, auth);
    };

  /** Runs `fn` in the caller's tenant scope; a user with no access sees nothing (404). */
  const scoped = async <T>(auth: Auth, fn: (tx: Tx) => Promise<T>): Promise<T> => {
    if (!auth.access.ctx) throw new InboxError(404, 'not_found');
    return withTenant(db, auth.access.ctx, fn);
  };

  const idParam = (req: FastifyRequest) => {
    const parsed = uuid.safeParse((req.params as { id?: string }).id);
    if (!parsed.success) throw new InboxError(404, 'not_found');
    return parsed.data;
  };

  // ------------------------------------------------------------------ auth (criteria 1-4, 7)

  app.post('/auth/login', async (req, reply) => {
    const body = loginBody.safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'invalid_request' });
    const ip = clientIp(req);
    const { email, password } = body.data;
    if (await isThrottled(redis, ip, email)) {
      return reply.code(429).send({ error: 'too_many_attempts' });
    }
    const user = await findUserByEmail(db, email);
    // Same work and answer for an unknown e-mail and a wrong password.
    const ok = await verifyPassword(password, user?.passwordHash ?? (await dummyHash));
    if (!user || !ok) {
      await recordFailure(redis, ip, email);
      return reply.code(401).send({ error: 'invalid_credentials' });
    }
    // 06-white-label criterion 18, 80-company-brand 6: on a domain only its people get in, with
    // the same answer as a wrong password for everyone else.
    const r = await requestAccess(db, req, user, null);
    if (!r) {
      await recordFailure(redis, ip, email);
      return reply.code(401).send({ error: 'invalid_credentials' });
    }
    const { access, pin, isSuperAdmin } = r;
    const companyId = pin?.companyId ?? null;
    const { token } = await createSession(db, user.id, access.activeAgencyId, undefined, companyId);
    await auditLogin(db, user, access.activeAgencyId);
    reply.header('set-cookie', sessionCookie(token, isHttps(req)));
    const session = {
      id: '',
      user: { id: user.id, name: user.name, email: user.email },
      isSuperAdmin,
      activeAgencyId: access.activeAgencyId,
      companyId,
      expiresAt: new Date(),
    };
    return me({ session, access, actor: { id: user.id, name: user.name, roleIn: () => null } });
  });

  app.post(
    '/auth/logout',
    authed(async (req, reply, auth) => {
      await deleteSession(db, auth.session.id);
      reply.header('set-cookie', sessionCookie('', isHttps(req), 0));
      return reply.code(204).send();
    }),
  );

  app.get(
    '/me',
    authed(async (_req, _reply, auth) => me(auth)),
  );

  // "Mark as read" (07-read-receipts criterion 2): each person sets their own.
  app.patch(
    '/me/preferences',
    authed(async (req, reply, auth) => {
      // "When resolving" (12-bot-resolve criterion 5) sits beside "Mark as read"
      const body = z
        .object({
          markReadOnWhatsApp: z.boolean().optional(),
          botOnResolve: z.enum(['ask', 'on', 'off']).optional(),
          // 57-inbox-replies criterion 10; null goes back to the person's name
          signMessages: z.boolean().optional(),
          signature: z.string().max(200).nullable().optional(),
          // 58-inbox-queues criterion 18
          receiving: z.boolean().optional(),
          // 65-i18n-web criterion 3; null follows the browser
          locale: z.enum(PANEL_LOCALES).nullable().optional(),
          // 95-ux-review criterion 13: what of the welcome ended, one at a time
          onboarding: z.enum(ONBOARDING_KEYS).optional(),
        })
        .strict()
        .refine((b) => Object.values(b).some((v) => v !== undefined))
        .safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'invalid_request' });
      const userId = auth.session.user.id;
      // refused before anything is saved
      if (body.data.signature !== undefined) cleanSignature(body.data.signature);
      if (body.data.markReadOnWhatsApp !== undefined) {
        await setMarkReadPreference(db, userId, body.data.markReadOnWhatsApp);
      }
      if (body.data.botOnResolve !== undefined) {
        await setBotOnResolvePreference(db, userId, body.data.botOnResolve);
      }
      if (body.data.signMessages !== undefined || body.data.signature !== undefined) {
        await setSignaturePreference(db, userId, body.data);
      }
      if (body.data.receiving !== undefined) {
        await setReceivingPreference(db, userId, body.data.receiving);
      }
      if (body.data.locale !== undefined) {
        await setLocalePreference(db, userId, body.data.locale);
      }
      if (body.data.onboarding !== undefined) {
        await endOnboarding(db, userId, body.data.onboarding);
      }
      return me(auth);
    }),
  );

  // 95-ux-review criterion 14: only of the companies this person manages
  app.get(
    '/me/first-steps',
    authed(async (_req, reply, auth) => {
      const { ctx, isMaster, companies } = auth.access;
      const managed = companies.filter((c) => isMaster || c.role === 'admin').map((c) => c.id);
      if (!ctx || managed.length === 0) return reply.code(403).send({ error: 'forbidden' });
      const person = { id: auth.session.user.id, isMaster };
      return withTenant(db, isMaster ? { ...ctx, companyIds: '*' } : ctx, (tx) =>
        firstSteps(tx, person, managed),
      );
    }),
  );

  app.post(
    '/me/agency',
    authed(async (req, reply, auth) => {
      const body = z.object({ agencyId: uuid }).safeParse(req.body);
      if (
        !body.success ||
        !auth.access.agencies.some((a) => a.id === body.data.agencyId) ||
        (auth.pin && auth.pin.agencyId !== body.data.agencyId)
      ) {
        return reply.code(404).send({ error: 'not_found' });
      }
      await setSessionAgency(db, auth.session.id, body.data.agencyId);
      const user = { id: auth.session.user.id, isSuperAdmin: auth.session.isSuperAdmin };
      const r = await requestAccess(db, req, user, body.data.agencyId);
      if (!r) return unauthenticated(reply);
      return me({ ...auth, access: r.access });
    }),
  );

  // ------------------------------------------------------------------ conversations

  app.get(
    '/conversations',
    authed(async (req, reply, auth) => {
      const q = listQuery.safeParse(req.query);
      if (!q.success) return reply.code(400).send({ error: 'invalid_request' });
      if (!auth.access.ctx) return { items: [], nextCursor: null };
      return scoped(auth, (tx) =>
        listConversations(tx, {
          view: q.data.view,
          userId: auth.session.user.id,
          ...(q.data.companyId ? { companyId: q.data.companyId } : {}),
          ...(q.data.queue ? { queue: q.data.queue } : {}),
          ...(q.data.tagId ? { tagId: q.data.tagId } : {}),
          ...(q.data.cursor ? { cursor: q.data.cursor } : {}),
        }),
      );
    }),
  );

  // The group beside a conversation (24-wa-groups criterion 13); 404 for a 1:1 conversation.
  app.get(
    '/conversations/:id/group',
    authed(async (req, _reply, auth) =>
      scoped(auth, async (tx) => {
        const g = await groupPanel(tx, idParam(req));
        if (!g) throw new InboxError(404, 'not_found');
        return { ...g, canManageBot: canManageCrm(auth.actor, g.companyId) };
      }),
    ),
  );

  // The group's bot (25-group-bots criteria 2, 30, 31): who manages the CRM picks the flow.
  app.put(
    '/conversations/:id/group/bot',
    authed(async (req, _reply, auth) => {
      const body = z
        .object({
          agentId: z.string().uuid().nullable(),
          keywords: z.array(z.string().max(200)).max(50),
          participantMode: z.enum(['all', 'only', 'except']),
          participants: z.array(z.string().max(200)).max(1000),
        })
        .strict()
        .safeParse(req.body);
      if (!body.success) throw new InboxError(400, 'invalid_group_bot');
      const r = await scoped(auth, (tx) => saveGroupBot(tx, auth.actor, idParam(req), body.data));
      await publish({ ...r.changed, kind: 'conversation' });
      return { bot: r.bot };
    }),
  );

  app.get(
    '/conversations/:id',
    authed(async (req, _reply, auth) =>
      scoped(auth, async (tx) => {
        const id = idParam(req);
        const c = await getConversation(tx, id, auth.actor);
        return {
          ...c,
          whatsappUnread: await whatsappUnreadFor(tx, id, auth.session.user.id),
          // Older WhatsApp history of this chat (26-history-sync criteria 20, 22).
          history: await conversationHistory(tx, id),
        };
      }),
    ),
  );

  app.get(
    '/conversations/:id/messages',
    authed(async (req, _reply, auth) => {
      const before = (req.query as { before?: string }).before;
      if (before !== undefined && !uuid.safeParse(before).success) {
        throw new InboxError(400, 'invalid_request');
      }
      return scoped(auth, (tx) =>
        listMessages(
          tx,
          idParam(req),
          before,
          (companyId) => auth.actor.roleIn(companyId) === 'admin',
        ),
      );
    }),
  );

  /** Queues history fetches after the commit (26-history-sync door 2). */
  const queueHistory = async (fetches: HistoryFetchInput[]) => {
    for (const f of fetches) {
      await enqueueHistoryFetch(redis, f, deps.queuePrefix ? { prefix: deps.queuePrefix } : {});
    }
  };

  // "Fetch earlier messages" / scroll to the top (26-history-sync criteria 14, 19).
  app.post(
    '/conversations/:id/history',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const r = await scoped(auth, async (tx) => {
        await getConversation(tx, id, auth.actor);
        return requestHistory(tx, id, 'attendant');
      });
      if (r.fetch) {
        await queueHistory([r.fetch]);
        await publish({
          agencyId: r.fetch.agencyId,
          companyId: r.fetch.companyId,
          conversationId: id,
          kind: 'conversation',
        });
        await publish({
          agencyId: r.fetch.agencyId,
          companyId: r.fetch.companyId,
          kind: 'history',
          numberId: r.fetch.numberId,
        });
      }
      return reply.code(202).send({ history: r.history });
    }),
  );

  app.get(
    '/conversations/:id/assignees',
    authed(async (req, _reply, auth) => scoped(auth, (tx) => listAssignees(tx, idParam(req)))),
  );

  app.post(
    '/conversations/:id/messages',
    authed(async (req, reply, auth) => {
      const body = postBody.safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'invalid_request' });
      const id = idParam(req);
      const result = await scoped(auth, (tx) => postMessage(tx, id, auth.actor, body.data));
      // After the commit: a crash here leaves the row pending, and a repost re-queues it (break H1).
      if (result.send) {
        await enqueueSend(
          redis,
          {
            numberId: result.send.numberId,
            agencyId: result.send.agencyId,
            companyId: result.send.companyId,
            to: result.send.to,
            text: result.send.text,
            ...(result.send.poll ? { poll: result.send.poll } : {}),
            clientMessageId: result.send.clientMessageId,
            ...(result.send.quoted ? { quoted: result.send.quoted } : {}),
            ...(result.send.mentions ? { mentions: result.send.mentions } : {}),
          },
          deps.queuePrefix ? { prefix: deps.queuePrefix } : {},
        );
      }
      await publish({ ...result.changed, kind: 'message' });
      const page = await scoped(auth, (tx) => listMessages(tx, id));
      const message = page.items.find((m) => m.id === result.messageId) ?? { id: result.messageId };
      return reply.code(202).send(message);
    }),
  );

  const ownership = (
    action: (
      tx: Tx,
      id: string,
      auth: Auth,
      req: FastifyRequest,
    ) => Promise<{ agencyId: string; companyId: string; conversationId: string }>,
  ) =>
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const changed = await scoped(auth, (tx) => action(tx, id, auth, req));
      await publish({ ...changed, kind: 'conversation' });
      return scoped(auth, (tx) => getConversation(tx, id, auth.actor));
    });

  app.post(
    '/conversations/:id/take',
    ownership((tx, id, auth) => takeConversation(tx, id, auth.actor)),
  );
  app.post(
    '/conversations/:id/transfer',
    ownership((tx, id, auth, req) => {
      const body = z.object({ userId: uuid }).safeParse(req.body);
      if (!body.success) throw new InboxError(422, 'invalid_assignee');
      return transferConversation(tx, id, auth.actor, body.data.userId);
    }),
  );
  app.post(
    '/conversations/:id/release',
    ownership((tx, id, auth) => releaseConversation(tx, id, auth.actor)),
  );
  app.post(
    '/conversations/:id/resolve',
    ownership((tx, id, auth, req) => {
      // 12-bot-resolve criteria 2-4, 11: the optional answer about the bot
      const body = z
        .object({ bot: z.boolean().optional() })
        .strict()
        .safeParse(req.body ?? {});
      if (!body.success) throw new InboxError(422, 'invalid_request');
      return resolveConversation(
        tx,
        id,
        auth.actor,
        body.data.bot === undefined ? {} : { bot: body.data.bot },
      );
    }),
  );

  // "Bot in this conversation" (12-bot-resolve criteria 7, 8, 12, 15)
  app.put(
    '/conversations/:id/bot',
    ownership((tx, id, auth, req) => {
      const body = z.object({ on: z.boolean() }).strict().safeParse(req.body);
      if (!body.success) throw new InboxError(422, 'invalid_request');
      return setConversationBot(tx, id, auth.actor, body.data.on);
    }),
  );

  app.post(
    '/conversations/:id/read',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const { read, receipts } = await scoped(auth, async (tx) => ({
        read: await markRead(tx, id),
        receipts: await collectReadReceipts(tx, id, auth.session.user.id),
      }));
      const { wasUnread, ...changed } = read;
      // A call that changed nothing publishes nothing, or panels would loop (criterion 17a).
      if (wasUnread) await publish({ ...changed, kind: 'conversation' });
      if (!receipts) return reply.code(204).send();
      let timer: NodeJS.Timeout | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('queue timeout')),
            deps.queueTimeoutMs ?? 5_000,
          );
        });
        const queued = enqueueRead(
          redis,
          {
            numberId: receipts.numberId,
            agencyId: receipts.agencyId,
            companyId: receipts.companyId,
            keys: receipts.keys,
          },
          deps.queuePrefix ? { prefix: deps.queuePrefix } : {},
        );
        queued.catch(() => undefined);
        await Promise.race([queued, timeout]);
      } catch (err) {
        // Not stamped: the next open tries these again (criterion 10).
        req.log.warn({ err }, 'queueing read receipts failed');
        return reply.code(503).send({ error: 'queue_unavailable' });
      } finally {
        clearTimeout(timer);
      }
      await scoped(auth, (tx) => stampReadReceipts(tx, receipts.ids));
      if (!wasUnread) await publish({ ...changed, kind: 'conversation' });
      return reply.code(204).send();
    }),
  );

  // ------------------------------------------------------------------ numbers (criteria 32-35)

  const canManage = (auth: Auth, companyId: string) => roleIn(auth.access, companyId) === 'admin';

  app.get(
    '/numbers',
    authed(async (_req, _reply, auth) => {
      if (!auth.access.ctx) return [];
      const [rows, agents] = await scoped(
        auth,
        async (tx) => [await listNumbers(tx), await agentNamesByNumber(tx)] as const,
      );
      const now = new Date();
      return rows.map(({ n, companyName }) => ({
        /** The flow agent answering on it (11-bot criterion 6). */
        botAgent: agents.get(n.id) ?? null,
        id: n.id,
        company: { id: n.companyId, name: companyName },
        label: n.label,
        phone: n.phone,
        status: n.status,
        statusReason: n.statusReason,
        desiredState: n.desiredState,
        lastSeenAt: n.lastSeenAt?.toISOString() ?? null,
        problem: isProblemNumber(n, now),
        canManage: canManage(auth, n.companyId),
        /** 57-inbox-replies criterion 20 */
        showTyping: n.showTyping,
        /** 58-inbox-queues criterion 3 */
        queueId: n.queueId,
      }));
    }),
  );

  app.post(
    '/numbers',
    authed(async (req, reply, auth) => {
      const body = z
        .object({ companyId: uuid, label: z.string().trim().min(1).max(80) })
        .safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'invalid_request' });
      const role = roleIn(auth.access, body.data.companyId);
      if (!role || !auth.access.activeAgencyId) throw new InboxError(404, 'not_found');
      if (role !== 'admin') throw new InboxError(403, 'forbidden');
      const agencyId = auth.access.activeAgencyId;
      // Agency-wide numbers limit under the agency lock (05-accounts criterion 14, break H1).
      const row = await scoped(auth, async (tx) => {
        await assertRoom(tx, agencyId, 'numbers');
        const n = await addNumber(tx, agencyId, body.data.companyId, body.data.label);
        await audit(tx, auth.session.user, {
          agencyId,
          companyId: n.companyId,
          action: 'number.created',
          targetType: 'number',
          targetId: n.id,
          detail: { label: n.label },
        });
        return n;
      });
      await publish({ agencyId, companyId: row.companyId, kind: 'number', numberId: row.id });
      return reply.code(201).send({ id: row.id, label: row.label, status: row.status });
    }),
  );

  // Settings of a number (57-inbox-replies criterion 20, 58-inbox-queues criterion 3)
  app.patch(
    '/numbers/:id',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const body = z
        .object({ showTyping: z.boolean().optional(), queueId: uuid.nullable().optional() })
        .strict()
        .refine((b) => b.showTyping !== undefined || b.queueId !== undefined)
        .safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'invalid_request' });
      const { showTyping, queueId } = body.data;
      const done = await scoped(auth, async (tx) => [
        ...(showTyping === undefined
          ? []
          : [await setNumberTyping(tx, auth.actor, id, showTyping)]),
        ...(queueId === undefined ? [] : [await setNumberQueue(tx, auth.actor, id, queueId)]),
      ]);
      const hit = done.find((d) => d.changed);
      if (hit) {
        const { agencyId, companyId } = hit;
        await publish({ agencyId, companyId, kind: 'number', numberId: id });
      }
      return { id, ...body.data };
    }),
  );

  const managed = async (auth: Auth, id: string) => {
    const n = await scoped(auth, (tx) => getNumber(tx, id));
    if (!canManage(auth, n.companyId)) throw new InboxError(403, 'forbidden');
    return n;
  };

  for (const [path, state] of [
    ['start', 'running'],
    ['stop', 'stopped'],
  ] as const) {
    app.post(
      `/numbers/:id/${path}`,
      authed(async (req, _reply, auth) => {
        const id = idParam(req);
        await managed(auth, id);
        const row = await scoped(auth, (tx) => setNumberDesiredState(tx, id, state));
        await redis.publish(WA_KEYS.control, JSON.stringify({ numberId: id }));
        await publish({
          agencyId: row.agencyId,
          companyId: row.companyId,
          kind: 'number',
          numberId: id,
        });
        return { id: row.id, status: row.status, desiredState: row.desiredState };
      }),
    );
  }

  // History sync progress of every visible number (28-history-progress criteria 4-6, 11). Read
  // only: it never queues a request (Must never).
  app.get(
    '/numbers/history-progress',
    authed(async (_req, _reply, auth) => {
      if (!auth.access.ctx) return [];
      const now = new Date();
      const rows = await scoped(auth, (tx) => numbersHistory(tx, now));
      const limits = parseJson<{ perHour?: unknown }>(await redis.get(WA_HISTORY_KEYS.limits));
      const perHour =
        typeof limits?.perHour === 'number' && limits.perHour > 0
          ? limits.perHour
          : WA_HISTORY_DEFAULT_LIMITS.perHour;
      const prefix = deps.queuePrefix ? { prefix: deps.queuePrefix } : {};
      const out = [];
      for (const r of rows) {
        // A request held past 60 min (pacing, disconnected number) is pending while its job is
        // queued; without one it failed, or is forgotten after 24 h (criterion 5, review F1).
        const queued = await historyJobsQueued(
          redis,
          r.numberId,
          [...r.staleRequested, ...r.oldRequested],
          prefix,
        );
        const staleLost = r.staleRequested.filter((c) => !queued.has(c)).length;
        const times = (
          await redis.zrangebyscore(
            WA_HISTORY_KEYS.requests(r.numberId),
            now.getTime() - 3_600_000,
            '+inf',
            'WITHSCORES',
          )
        )
          .filter((_, i) => i % 2 === 1)
          .map(Number);
        const w = parseJson<Partial<HistoryWait>>(
          await redis.get(WA_HISTORY_KEYS.wait(r.numberId)),
        );
        const wait: HistoryWait | null =
          w && typeof w.until === 'number'
            ? { until: w.until, capped: w.capped === true, cap: Number(w.cap) || perHour }
            : null;
        out.push({
          numberId: r.numberId,
          ...historyProgressOf(
            {
              numberStatus: r.numberStatus,
              messages: r.messages,
              conversations: r.conversations,
              lastBatchAt: r.lastBatchAt,
              pending: r.pendingFresh + queued.size,
              failed: r.failed + staleLost,
              requestTimes: times,
              perHour,
              wait,
            },
            now,
          ),
        });
      }
      return out;
    }),
  );

  // "Sync recent history" (26-history-sync criteria 23-25).
  app.post(
    '/numbers/:id/history-sync',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const body = z
        .object({
          days: z
            .number()
            .int()
            .refine((d) => (HISTORY_SYNC_DAYS as readonly number[]).includes(d)),
          conversations: z.number().int().min(1).max(HISTORY_SYNC_MAX_CONVERSATIONS),
        })
        .safeParse(req.body);
      const n = await managed(auth, id);
      if (!body.success) return reply.code(400).send({ error: 'invalid_request' });
      if (n.status !== 'connected') throw new InboxError(409, 'not_connected');
      const { days, conversations: limit } = body.data;
      const fetches = await scoped(auth, async (tx) => {
        const picked = await pickHistoryConversations(tx, id, days, limit);
        await audit(tx, auth.session.user, {
          agencyId: n.agencyId,
          companyId: n.companyId,
          action: 'number.history_sync',
          targetType: 'number',
          targetId: id,
          detail: { days, conversations: limit, queued: picked.length },
        });
        return picked;
      });
      await queueHistory(fetches);
      if (fetches.length > 0) {
        await publish({
          agencyId: n.agencyId,
          companyId: n.companyId,
          kind: 'history',
          numberId: id,
        });
      }
      for (const f of fetches) {
        await publish({
          agencyId: f.agencyId,
          companyId: f.companyId,
          conversationId: f.conversationId,
          kind: 'conversation',
        });
      }
      return reply.code(202).send({ queued: fetches.length });
    }),
  );

  app.get(
    '/numbers/:id/qr',
    authed(async (req, _reply, auth) => {
      const n = await managed(auth, idParam(req));
      const qr = n.status === 'qr' ? await redis.get(WA_KEYS.qr(n.id)) : null;
      return {
        status: n.status,
        qrSvg: qr ? await QRCode.toString(qr, { type: 'svg', margin: 1 }) : null,
      };
    }),
  );

  if (deps.ownerDb) {
    registerAccountRoutes(app, {
      db,
      ownerDb: deps.ownerDb,
      redis,
      authed,
      publish,
      meOf: me,
      ...(deps.updates ? { updates: deps.updates } : {}),
    });
  }

  if (deps.ownerDb) {
    registerBrandingRoutes(app, {
      db,
      ownerDb: deps.ownerDb,
      media: deps.media,
      authed,
      log: app.log,
    });
    registerDomainRoutes(app, {
      db,
      ownerDb: deps.ownerDb,
      redis,
      authed,
      targetHost: deps.domains?.targetHost ?? '',
      net: deps.domains?.net ?? createDomainNet(),
    });
  }

  const photos = deps.media ? s3MediaStore(deps.media.s3, deps.media.bucket) : null;
  const crm = {
    authed,
    scoped,
    idParam,
    publish,
    removePhoto: photos ? (key: string) => photos.delete(key).catch(() => undefined) : undefined,
  };
  registerCrmRoutes(app, crm);
  if (deps.personKeys) {
    registerPrivacyRoutes(app, {
      ...crm,
      redis,
      queuePrefix: deps.queuePrefix,
      personKeys: deps.personKeys,
      media: deps.media,
      log: app.log,
    });
  }
  registerContactToolsRoutes(app, {
    ...crm,
    redis,
    queuePrefix: deps.queuePrefix,
    media: deps.media,
    askWaitMs: deps.askWaitMs,
  });
  registerInboxToolsRoutes(app, {
    authed,
    scoped,
    idParam,
    publish,
    redis,
    queuePrefix: deps.queuePrefix,
    log: app.log,
  });
  registerQueueRoutes(app, { authed, scoped, idParam, publish, redis });
  // the sweep of the worker is the guarantee: a hint that fails only makes the store wait for it
  const hint = () => {
    hintStoreSend(redis, { prefix: deps.queuePrefix }).catch(() => undefined);
  };
  const hintCheck = () => {
    hintStoreCheck(redis, { prefix: deps.queuePrefix }).catch(() => undefined);
  };
  registerSalesRoutes(app, {
    authed,
    scoped,
    idParam,
    publish,
    hint,
    store: deps.store && { redis, ...deps.store },
  });
  if (deps.store) {
    registerStoreRoutes(app, {
      authed,
      scoped,
      idParam,
      publish,
      redis,
      hint,
      hintCheck,
      queuePrefix: deps.queuePrefix,
      ...deps.store,
    });
    registerFeedRoutes(app, { db, redis, log: app.log, cipher: deps.store.cipher });
    registerOrderRoutes(app, {
      authed,
      scoped,
      idParam,
      publish,
      redis,
      hint,
      hintCheck,
      db,
      log: app.log,
      queuePrefix: deps.queuePrefix,
      answerByMs: deps.answerByMs,
      personKeys: deps.personKeys,
      ...deps.store,
    });
  }
  registerBotRoutes(app, { authed, scoped, idParam, publish, redis });
  registerTranscriptionRoutes(app, {
    authed,
    scoped,
    idParam,
    redis,
    queuePrefix: deps.queuePrefix,
    publish,
  });
  // 36-knowledge-base: pages through the same guard as "Read page" (AI_PRIVATE_HOSTS refused)
  registerKbRoutes(app, {
    authed,
    scoped,
    idParam,
    web: deps.ai?.web ?? { privateHosts: deps.ai?.cfg.privateHosts ?? [] },
    log: app.log,
    ...(deps.kbPdf ? { pdf: deps.kbPdf } : {}),
  });
  if (deps.ai) {
    const { cfg, client, settingsCipher } = deps.ai;
    const web = deps.ai.web ?? { privateHosts: cfg.privateHosts };
    const testToolIo = createTestToolIo({ redis, settingsCipher, web });
    const aiContext = {
      authed,
      scoped,
      idParam,
      redis,
      cfg,
      client,
      ownerDb: deps.ownerDb,
      testToolIo,
      timeoutMs: deps.ai.timeoutMs ?? 300_000,
      ...(deps.ai.mcpCipher ? { mcpCipher: deps.ai.mcpCipher } : {}),
      ...(deps.ai.mcpOpen ? { mcpOpen: deps.ai.mcpOpen } : {}),
    };
    registerAiRoutes(app, aiContext);
    registerBuilderRoutes(app, aiContext);
    if (deps.ownerDb) {
      registerAiAdminRoutes(app, {
        authed,
        idParam,
        ownerDb: deps.ownerDb,
        redis,
        settingsCipher,
        web,
        cfg,
        client,
      });
    }
    if (deps.ai.httpCipher) {
      registerHttpRoutes(app, {
        authed,
        scoped,
        idParam,
        redis,
        cipher: deps.ai.httpCipher,
        privateHosts: cfg.privateHosts,
        ...(deps.ai.sendHttp ? { send: deps.ai.sendHttp } : {}),
      });
    }
    if (deps.ai.webhookCipher) {
      registerHookRoutes(app, {
        authed,
        scoped,
        idParam,
        db,
        redis,
        queuePrefix: deps.queuePrefix,
        cipher: deps.ai.webhookCipher,
      });
    }
    if (deps.ai.mcpCipher) {
      registerMcpRoutes(app, {
        authed,
        scoped,
        idParam,
        redis,
        cipher: deps.ai.mcpCipher,
        privateHosts: cfg.privateHosts,
        ownerDb: deps.ownerDb,
        discover: deps.ai.mcpDiscover,
      });
    }
  }

  if (deps.media) {
    registerMediaRoutes(app, {
      redis,
      queuePrefix: deps.queuePrefix,
      media: deps.media,
      authed,
      scoped,
      idParam,
      publish,
    });
  }

  // ------------------------------------------------------------------ realtime (criterion 8)

  app.get('/events', async (req, reply) => {
    const auth = await authenticate(db, req);
    if (!auth) return unauthenticated(reply);
    const hub = deps.hub;
    if (!hub) return reply.code(503).send({ error: 'unavailable' });
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write(': connected\n\n');
    const client = {
      ctx: auth.access.ctx,
      send: (e: RealtimeEvent) => {
        res.write(`event: change\ndata: ${JSON.stringify(e)}\n\n`);
      },
      close: () => close(),
    };
    const remove = hub.add(client);
    const ping = setInterval(() => res.write(': ping\n\n'), deps.pingMs ?? 25_000);
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      clearInterval(ping);
      clearInterval(recheck);
      remove();
      res.end();
    };
    const recheck = setInterval(() => {
      authenticate(db, req)
        .then((again) => {
          if (!again?.access.ctx) close();
          else client.ctx = again.access.ctx;
        })
        .catch(() => undefined);
    }, deps.recheckMs ?? 60_000);
    req.raw.on('close', close);
  });
}

/** A Redis JSON value, or null when missing or not JSON (display data only). */
function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
