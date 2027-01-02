import { CURRENCIES } from '@superbaileys/bot-engine';
import {
  type AuditActor,
  acceptInvitation,
  audit,
  brandOfPanel,
  changeOwnPassword,
  checkPassword,
  completeSetup,
  createInvitation,
  createSession,
  createWorkspace,
  type Db,
  findUserByEmail,
  getAccount,
  getCurrency,
  getMode,
  getPoweredBy,
  InboxError,
  type InvitationView,
  insertReset,
  isEmail,
  listAccounts,
  listAudit,
  listInvitations,
  listMembers,
  listOwnWorkspaces,
  listWorkspaces,
  type Manager,
  MODES,
  manageCtx,
  managerOf,
  modeCounts,
  normEmail,
  type PanelPin,
  pinHolds,
  removeMember,
  renameWorkspace,
  revokeInvitation,
  schema,
  setCurrency,
  setMemberRole,
  setMode,
  setPoweredBy,
  setupNeeded,
  setWorkspaceLimits,
  setWorkspaceStatus,
  storesOn,
  type Tx,
  useReset,
  verifyPassword,
  viewInvitation,
  viewReset,
  withSystem,
  withTenant,
} from '@superbaileys/db';
import type { RealtimeEvent } from '@superbaileys/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import {
  type Auth,
  actorFor,
  authenticate,
  clientIp,
  hostPin,
  isHttps,
  isThrottled,
  recordFailure,
  requestAccess,
  returnPasswordChangeAttempt,
  sessionCookie,
  takePasswordChangeAttempt,
} from './session.js';
import { checkSetupCode, recordSetupFailure, SETUP_KEY, setupThrottled } from './setup.js';
import { createUpdates, type VersionInfo } from './updates.js';

// Accounts and access (05-accounts): first install, super-admin, team management, invitations,
// resets and profile. Rules live in `@superbaileys/db` accounts.ts; these handlers pick the
// connection and scope (AD-003, AD-018, AD-024).

export interface AccountsRouteContext {
  db: Db;
  /** Owner connection: only for `/admin/*`, `/setup` and the invitation token routes. */
  ownerDb: Db;
  redis: Redis;
  authed: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  publish: (e: RealtimeEvent) => Promise<unknown>;
  meOf: (auth: Auth) => Promise<Record<string, unknown>>;
  /** Tests only: what is known of new versions, without asking GitHub. */
  updates?: () => Promise<VersionInfo>;
}

const uuid = z.string().uuid();
const limit = z.number().int().min(0).max(1_000_000).nullable().optional();
const limitsOf = <T extends z.ZodRawShape>(shape: T) =>
  z
    .object(shape)
    .strict()
    .transform((l) =>
      Object.fromEntries(Object.entries(l).filter(([, v]) => typeof v === 'number')),
    );
/** Of a workspace (118-workspaces-only criterion 12). */
const workspaceLimits = limitsOf({ numbers: limit, users: limit });
const name80 = z.string().trim().min(1).max(80);
const password = z.string().min(1).max(1024);

export function registerAccountRoutes(app: FastifyInstance, c: AccountsRouteContext): void {
  const { db, ownerDb, redis, authed } = c;

  const param = (req: FastifyRequest, key: string) => {
    const parsed = uuid.safeParse((req.params as Record<string, string | undefined>)[key]);
    if (!parsed.success) throw new InboxError(404, 'not_found');
    return parsed.data;
  };
  const tokenParam = (req: FastifyRequest) =>
    String((req.params as { token?: string }).token ?? '');
  const body = <T extends z.ZodTypeAny>(schemaOf: T, req: FastifyRequest): z.infer<T> => {
    const parsed = schemaOf.safeParse(req.body ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  /** Logs the user in on this response. */
  const startSession = async (req: FastifyRequest, reply: FastifyReply, userId: string) => {
    const [u] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
    if (!u) throw new InboxError(404, 'not_found');
    const r = await requestAccess(db, req, u);
    if (!r) throw new InboxError(404, 'not_found');
    const { access, pin, isSuperAdmin, platformElsewhere } = r;
    const workspaceId = pin?.workspaceId ?? null;
    const { token } = await createSession(db, userId, undefined, workspaceId);
    reply.header('set-cookie', sessionCookie(token, isHttps(req)));
    const session = {
      id: '',
      user: { id: u.id, name: u.name, email: u.email },
      isSuperAdmin,
      workspaceId,
      expiresAt: new Date(),
    };
    return c.meOf({ session, access, actor: actorFor(session, access), platformElsewhere });
  };

  // ---------------------------------------------------------------- first install (S1)

  app.get('/setup', async () => ({ needed: await setupNeeded(db) }));

  app.post('/setup', async (req, reply) => {
    const ip = clientIp(req);
    if (await setupThrottled(redis, ip)) {
      return reply.code(429).send({ error: 'too_many_attempts' });
    }
    const b = body(
      z.object({
        code: z.string().max(200),
        name: name80,
        email: z.string().max(320),
        password,
        // 45-default-org criterion 4: names the default workspace
        workspaceName: name80,
        // 91-operation-mode criterion 2
        mode: z.enum(MODES).optional(),
        // 103-platform-currency criterion 2
        currency: z.enum(CURRENCIES).optional(),
      }),
      req,
    );
    if (!(await setupNeeded(db))) return reply.code(409).send({ error: 'already_set_up' });
    if (!(await checkSetupCode(redis, b.code.trim()))) {
      await recordSetupFailure(redis, ip);
      return reply.code(403).send({ error: 'invalid_code' });
    }
    if (!isEmail(normEmail(b.email))) throw new InboxError(400, 'invalid_request');
    checkPassword(b.password);
    const result = await completeSetup(ownerDb, b);
    if (result.status === 'exists') return reply.code(409).send({ error: 'already_set_up' });
    if (result.status === 'email_taken') return reply.code(409).send({ error: 'email_taken' });
    await redis.del(SETUP_KEY);
    const me = await startSession(req, reply, result.userId);
    return reply.code(201).send(me);
  });

  // ---------------------------------------------------------------- super-admin (S2)

  /** Re-checked on every request from the session row (criterion 3). */
  const superAdmin = <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, actor: AuditActor) => Promise<T>,
  ) =>
    authed(async (req, reply, auth) => {
      if (!auth.session.isSuperAdmin) throw new InboxError(403, 'forbidden');
      return fn(req, reply, { id: auth.session.user.id, name: auth.session.user.name });
    });
  const sys = <T>(fn: (tx: Tx) => Promise<T>) => withSystem(ownerDb, fn);
  /** The super-admin as who manages one workspace, a member of it or not. */
  const platform = (actor: AuditActor, id: string): Manager => ({
    id: String(actor.id),
    name: actor.name,
    adminWorkspaceIds: [id],
    platform: true,
  });

  app.get(
    '/admin/workspaces',
    superAdmin(async () => sys((tx) => listWorkspaces(tx))),
  );
  // 118-workspaces-only criteria 24, 27, 28: only the super-admin makes, archives and brings back
  app.post(
    '/admin/workspaces',
    superAdmin(async (req, reply, actor) => {
      const b = body(
        z
          .object({
            name: name80,
            connectionIds: z.array(uuid).max(200).optional(),
            join: z.boolean().optional(),
          })
          .strict(),
        req,
      );
      const made = await sys((tx) =>
        createWorkspace(tx, actor, {
          name: b.name,
          ...(b.connectionIds ? { connectionIds: b.connectionIds } : {}),
          ...(b.join !== undefined ? { join: b.join } : {}),
        }),
      );
      return reply.code(201).send(made);
    }),
  );
  app.patch(
    '/admin/workspaces/:id',
    superAdmin(async (req, _reply, actor) => {
      const id = param(req, 'id');
      const b = body(
        z
          .object({ name: name80.optional(), limits: workspaceLimits.optional() })
          .strict()
          .refine((v) => v.name !== undefined || v.limits !== undefined),
        req,
      );
      return sys(async (tx) => {
        if (b.name !== undefined) await renameWorkspace(tx, platform(actor, id), id, b.name);
        if (b.limits !== undefined) await setWorkspaceLimits(tx, actor, id, b.limits);
        return (await listWorkspaces(tx, id))[0];
      });
    }),
  );
  for (const [path, status] of [
    ['archive', 'archived'],
    ['unarchive', 'active'],
  ] as const) {
    app.post(
      `/admin/workspaces/:id/${path}`,
      superAdmin(async (req, _reply, actor) => {
        const id = param(req, 'id');
        return sys((tx) => setWorkspaceStatus(tx, actor, id, status));
      }),
    );
  }

  // 90-account-list: every account of the installation, and what one of them may do
  app.get(
    '/admin/accounts',
    superAdmin(async (req) => {
      const q = z
        .object({
          // Postgres refuses a NUL in text
          q: z
            .string()
            .max(320)
            .refine((s) => !s.includes('\u0000'))
            .optional(),
          page: z.coerce.number().int().min(1).max(1_000_000).optional(),
        })
        .safeParse(req.query);
      if (!q.success) throw new InboxError(400, 'invalid_request');
      return sys((tx) =>
        listAccounts(tx, {
          ...(q.data.q !== undefined ? { q: q.data.q } : {}),
          ...(q.data.page !== undefined ? { page: q.data.page } : {}),
        }),
      );
    }),
  );
  app.get(
    '/admin/accounts/:id',
    superAdmin(async (req) => {
      const id = param(req, 'id');
      return sys((tx) => getAccount(tx, id));
    }),
  );

  app.post(
    '/admin/users/:id/password-reset',
    superAdmin(async (req, reply, actor) => {
      const id = param(req, 'id');
      const r = await sys((tx) => insertReset(tx, actor, id));
      return reply.code(201).send(r);
    }),
  );

  app.get(
    '/admin/audit',
    superAdmin(async (req) => {
      const cursor = (req.query as { cursor?: string }).cursor;
      return sys((tx) => listAudit(tx, cursor));
    }),
  );

  // 91-operation-mode criteria 3 to 5
  const modeOf = async (tx: Tx) => ({ mode: await getMode(tx), ...(await modeCounts(tx)) });
  app.get(
    '/admin/mode',
    superAdmin(async () => sys(modeOf)),
  );
  app.put(
    '/admin/mode',
    superAdmin(async (req, _reply, actor) => {
      const b = body(z.object({ mode: z.enum(MODES) }), req);
      return sys(async (tx) => {
        await setMode(tx, actor, b.mode);
        return modeOf(tx);
      });
    }),
  );

  // 103-platform-currency criteria 3 to 5
  const currencyOf = async (tx: Tx) => ({
    currency: await getCurrency(tx),
    stores: await storesOn(tx),
  });
  app.get(
    '/admin/currency',
    superAdmin(async () => sys(currencyOf)),
  );
  app.put(
    '/admin/currency',
    superAdmin(async (req, _reply, actor) => {
      const b = body(z.object({ currency: z.enum(CURRENCIES) }), req);
      return sys(async (tx) => {
        await setCurrency(tx, actor, b.currency);
        return currencyOf(tx);
      });
    }),
  );

  // 135-powered-by criterion 1
  const poweredByOf = async (tx: Tx) => ({ poweredBy: await getPoweredBy(tx) });
  app.get(
    '/admin/powered-by',
    superAdmin(async () => sys(poweredByOf)),
  );
  app.put(
    '/admin/powered-by',
    superAdmin(async (req, _reply, actor) => {
      const b = body(z.object({ poweredBy: z.boolean() }), req);
      return sys(async (tx) => {
        await setPoweredBy(tx, actor, b.poweredBy);
        return poweredByOf(tx);
      });
    }),
  );

  // 107-version-notice criterion 1
  const updates =
    c.updates ??
    createUpdates({
      redis,
      onFailure: (reason) => app.log.info({ reason }, 'new versions could not be read'),
    });
  app.get(
    '/admin/version',
    superAdmin(async () => updates()),
  );

  // ---------------------------------------------------------------- team (S4)

  /** An admin of a workspace, in the scope of those they are an admin of (criterion 20). */
  const managing = <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, m: Manager, auth: Auth) => Promise<T>,
  ) =>
    authed(async (req, reply, auth) => {
      const m = managerOf(auth.access, auth.session.user);
      if (!m) throw new InboxError(403, 'forbidden');
      return fn(req, reply, m, auth);
    });
  const as = <T>(m: Manager, fn: (tx: Tx) => Promise<T>) => withTenant(db, manageCtx(m), fn);

  app.get(
    '/account/workspaces',
    managing(async (_req, _reply, m) => as(m, (tx) => listOwnWorkspaces(tx))),
  );
  app.patch(
    '/account/workspaces/:id',
    managing(async (req, _reply, m) => {
      const id = param(req, 'id');
      const b = body(z.object({ name: name80 }), req);
      const row = await as(m, (tx) => renameWorkspace(tx, m, id, b.name));
      return { id: row?.id, name: row?.name, status: row?.status };
    }),
  );
  app.get(
    '/account/members',
    managing(async (_req, _reply, m) => as(m, (tx) => listMembers(tx))),
  );
  /** Who acts on the people of a workspace, and where: its admin, or the super-admin on any (118). */
  type Manages = <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, m: Manager) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  const operating: Manages = (fn) =>
    superAdmin((req, reply, actor) => fn(req, reply, platform(actor, param(req, 'id'))));

  app.get(
    '/admin/workspaces/:id/people',
    operating(async (_req, _reply, m) =>
      as(m, async (tx) => ({
        members: await listMembers(tx),
        invitations: await listInvitations(tx),
      })),
    ),
  );
  for (const [base, by] of [
    ['/account/workspaces', managing],
    ['/admin/workspaces', operating],
  ] as [string, Manages][]) {
    app.put(
      `${base}/:id/members/:userId`,
      by(async (req, _reply, m) => {
        const workspaceId = param(req, 'id');
        const userId = param(req, 'userId');
        const { role } = body(z.object({ role: z.enum(['admin', 'agent']) }), req);
        await as(m, (tx) => setMemberRole(tx, m, workspaceId, userId, role));
        return { workspaceId, userId, role };
      }),
    );
    app.delete(
      `${base}/:id/members/:userId`,
      by(async (req, reply, m) => {
        const workspaceId = param(req, 'id');
        const userId = param(req, 'userId');
        const released = await as(m, (tx) => removeMember(tx, m, workspaceId, userId));
        for (const r of released) await c.publish({ ...r, kind: 'conversation' });
        return reply.code(204).send();
      }),
    );
  }

  app.get(
    '/account/invitations',
    managing(async (_req, _reply, m) => as(m, (tx) => listInvitations(tx))),
  );
  const invited = z.object({ email: z.string().max(320), role: z.enum(['admin', 'agent']) });
  app.post(
    '/account/invitations',
    managing(async (req, reply, m) => {
      const b = body(invited.extend({ workspaceId: uuid }), req);
      return reply.code(201).send(await as(m, (tx) => createInvitation(tx, m, b)));
    }),
  );
  app.post(
    '/admin/workspaces/:id/invitations',
    operating(async (req, reply, m) => {
      const b = { ...body(invited, req), workspaceId: param(req, 'id') };
      return reply.code(201).send(await as(m, (tx) => createInvitation(tx, m, b)));
    }),
  );
  app.delete(
    '/account/invitations/:id',
    managing(async (req, reply, m) => {
      const id = param(req, 'id');
      await as(m, (tx) => revokeInvitation(tx, m, id));
      return reply.code(204).send();
    }),
  );
  app.delete(
    '/admin/workspaces/:id/invitations/:invitationId',
    operating(async (req, reply, m) => {
      const id = param(req, 'invitationId');
      await as(m, (tx) => revokeInvitation(tx, m, id));
      return reply.code(204).send();
    }),
  );
  app.get(
    '/account/audit',
    managing(async (req, _reply, m) => {
      const asked = z
        .object({ cursor: z.string().optional(), workspaceId: uuid.optional() })
        .safeParse(req.query);
      if (!asked.success) throw new InboxError(400, 'invalid_request');
      const q = asked.data;
      return as(m, (tx) => listAudit(tx, q.cursor, q.workspaceId));
    }),
  );

  // ---------------------------------------------------------------- invitations (S5)

  // 06-white-label criterion 18b, 80-company-brand 8: on a domain, an invitation of another
  // workspace is not found.
  const pinnedOk = async (pin: PanelPin | null, view: InvitationView) => {
    if (!(await pinHolds(db, pin, view.workspaceId))) throw new InboxError(404, 'not_found');
  };

  /** The account behind an e-mail and its password, under the login's own limits. */
  const passwordUser = async (req: FastifyRequest, email: string, pass: string) => {
    const ip = clientIp(req);
    if (await isThrottled(redis, ip, email)) throw new InboxError(429, 'too_many_attempts');
    const u = await findUserByEmail(db, email);
    if (!u || !(await verifyPassword(pass, u.passwordHash))) {
      await recordFailure(redis, ip, email);
      throw new InboxError(403, 'invalid_credentials');
    }
    return { id: u.id, email: u.email };
  };

  app.get('/invitations/:token', async (req) => {
    const view = await sys((tx) => viewInvitation(tx, tokenParam(req)));
    const pin = await hostPin(db, req);
    await pinnedOk(pin, view);
    // criterion 23: the invite page shows the brand of who invites
    // `passwordHere`: signing in on this domain comes only after accepting, so the page asks for the
    // password of an account that exists (break H3 of 80)
    return { ...view, brand: await brandOfPanel(db, view.workspaceId), passwordHere: pin !== null };
  });

  app.post('/invitations/:token/accept', async (req, reply) => {
    const b = body(
      z.object({ name: z.string().max(200).optional(), password: password.optional() }),
      req,
    );
    const auth = await authenticate(db, req);
    let sessionUser = auth ? { id: auth.session.user.id, email: auth.session.user.email } : null;
    const pin = await hostPin(db, req);
    if (pin) {
      // check before accepting, so nothing is created for another panel's token (18b)
      const view = await sys((tx) => viewInvitation(tx, tokenParam(req)));
      await pinnedOk(pin, view);
      if (!sessionUser && view.accountExists && b.password) {
        sessionUser = await passwordUser(req, view.email, b.password);
      }
    }
    const r = await sys(async (tx) => {
      return acceptInvitation(tx, tokenParam(req), {
        sessionUser,
        ...(b.name !== undefined ? { name: b.name } : {}),
        ...(b.password !== undefined ? { password: b.password } : {}),
      });
    });
    if (auth) {
      const user = { id: auth.session.user.id, isSuperAdmin: auth.session.isSuperAdmin };
      const now = await requestAccess(db, req, user);
      if (!now) throw new InboxError(404, 'not_found');
      return c.meOf({ ...auth, access: now.access, actor: actorFor(auth.session, now.access) });
    }
    return startSession(req, reply, r.userId);
  });

  // ---------------------------------------------------------------- passwords and profile (S6)

  app.get('/password-resets/:token', async (req) =>
    withSystem(db, (tx) => viewReset(tx, tokenParam(req))),
  );
  app.post('/password-resets/:token', async (req, reply) => {
    const b = body(z.object({ password }), req);
    await withSystem(db, (tx) => useReset(tx, tokenParam(req), b.password));
    return reply.code(204).send();
  });

  app.patch(
    '/me',
    authed(async (req, _reply, auth) => {
      const b = body(z.object({ name: name80 }), req);
      await db
        .update(schema.users)
        .set({ name: b.name, updatedAt: new Date() })
        .where(eq(schema.users.id, auth.session.user.id));
      const session = { ...auth.session, user: { ...auth.session.user, name: b.name } };
      return c.meOf({ ...auth, session });
    }),
  );

  app.post(
    '/me/password',
    authed(async (req, reply, auth) => {
      const b = body(z.object({ currentPassword: password, newPassword: password }), req);
      if (!(await takePasswordChangeAttempt(redis, auth.session.id))) {
        throw new InboxError(429, 'too_many_attempts');
      }
      const [u] = await db
        .select()
        .from(schema.users)
        .where(eq(schema.users.id, auth.session.user.id));
      if (!u || !(await verifyPassword(b.currentPassword, u.passwordHash))) {
        await recordFailure(redis, clientIp(req), auth.session.user.email);
        throw new InboxError(403, 'invalid_credentials');
      }
      await returnPasswordChangeAttempt(redis, auth.session.id);
      await changeOwnPassword(db, u.id, auth.session.id, b.newPassword);
      return reply.code(204).send();
    }),
  );
}

/** `user.login` (criterion 32): of the installation, so the super-admin alone sees it. */
export async function auditLogin(db: Db, user: { id: string; name: string }): Promise<void> {
  await audit(db, user, {
    action: 'user.login',
    targetType: 'user',
    targetId: user.id,
  });
}
