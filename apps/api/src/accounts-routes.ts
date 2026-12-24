import { CURRENCIES } from '@superbaileys/bot-engine';
import {
  type AuditActor,
  acceptInvitation,
  addMaster,
  audit,
  brandOfPanel,
  changeOwnPassword,
  checkPassword,
  completeSetup,
  createAgency,
  createCompany,
  createInvitation,
  createMemberReset,
  createSession,
  type Db,
  findUserByEmail,
  findUserForAdmin,
  getAccount,
  getAgencyItem,
  getCurrency,
  getMode,
  InboxError,
  type InvitationView,
  insertInvitation,
  insertReset,
  isEmail,
  listAccounts,
  listAgencies,
  listAudit,
  listCompanies,
  listInvitations,
  listMembers,
  listWorkspaces,
  type Manager,
  MODES,
  manageCtx,
  managerOf,
  modeCounts,
  normEmail,
  type PanelPin,
  removeMaster,
  removeMember,
  renameCompany,
  revokeInvitation,
  SLUG,
  schema,
  setAgencyStatus,
  setCompanyStatus,
  setCurrency,
  setMemberRole,
  setMode,
  setSessionAgency,
  setupNeeded,
  setWorkspaceLimits,
  storesOn,
  type Tx,
  updateAgency,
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
  requestHost,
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
/** Of an organization, and of a workspace (118-workspaces-only criterion 12). */
const limitsBody = limitsOf({ companies: limit });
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

  /** Logs the user in on this response, landing on `agencyId` when given. */
  const startSession = async (
    req: FastifyRequest,
    reply: FastifyReply,
    userId: string,
    agencyId: string | null,
  ) => {
    const [u] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
    if (!u) throw new InboxError(404, 'not_found');
    const r = await requestAccess(db, req, u, agencyId);
    if (!r) throw new InboxError(404, 'not_found');
    const { access, pin, isSuperAdmin } = r;
    const companyId = pin?.companyId ?? null;
    const { token } = await createSession(db, userId, access.activeAgencyId, undefined, companyId);
    reply.header('set-cookie', sessionCookie(token, isHttps(req)));
    const session = {
      id: '',
      user: { id: u.id, name: u.name, email: u.email },
      isSuperAdmin,
      activeAgencyId: access.activeAgencyId,
      companyId,
      expiresAt: new Date(),
    };
    return c.meOf({ session, access, actor: actorFor(session, access) });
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
        // 45-default-org criterion 4: names the default agency and company
        companyName: name80,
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
    const me = await startSession(req, reply, result.userId, result.agencyId);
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

  app.get(
    '/admin/agencies',
    superAdmin(async () => sys((tx) => listAgencies(tx))),
  );

  app.post(
    '/admin/agencies',
    superAdmin(async (req, reply, actor) => {
      const b = body(
        z.object({
          name: name80,
          slug: z.string().regex(SLUG),
          limits: limitsBody.default({}),
          masterEmail: z.string().max(320).optional(),
          // 45-default-org criterion 8: the super-admin is the first master, no invitation
          masterSelf: z.boolean().optional(),
        }),
        req,
      );
      const r = await sys((tx) => createAgency(tx, actor, b));
      return reply.code(201).send(r);
    }),
  );

  app.patch(
    '/admin/agencies/:id',
    superAdmin(async (req, _reply, actor) => {
      const id = param(req, 'id');
      const b = body(z.object({ name: name80.optional(), limits: limitsBody.optional() }), req);
      return sys(async (tx) => {
        if (b.name === undefined && b.limits === undefined) return getAgencyItem(tx, id);
        return updateAgency(tx, actor, id, {
          ...(b.name !== undefined ? { name: b.name } : {}),
          ...(b.limits !== undefined ? { limits: b.limits } : {}),
        });
      });
    }),
  );

  for (const [path, status] of [
    ['block', 'blocked'],
    ['unblock', 'active'],
  ] as const) {
    app.post(
      `/admin/agencies/:id/${path}`,
      superAdmin(async (req, _reply, actor) => {
        const id = param(req, 'id');
        return sys((tx) => setAgencyStatus(tx, actor, id, status));
      }),
    );
  }

  app.post(
    '/admin/agencies/:id/invitations',
    superAdmin(async (req, reply, actor) => {
      const id = param(req, 'id');
      const b = body(z.object({ email: z.string().max(320) }), req);
      const inv = await sys((tx) =>
        insertInvitation(tx, actor, {
          agencyId: id,
          companyId: null,
          email: b.email,
          role: 'master',
        }),
      );
      return reply.code(201).send(inv);
    }),
  );

  app.get(
    '/admin/workspaces',
    superAdmin(async () => sys((tx) => listWorkspaces(tx))),
  );
  app.patch(
    '/admin/workspaces/:id',
    superAdmin(async (req, _reply, actor) => {
      const id = param(req, 'id');
      const b = body(z.object({ limits: workspaceLimits }).strict(), req);
      return sys((tx) => setWorkspaceLimits(tx, actor, id, b.limits));
    }),
  );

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

  // Read only by the panel of v1.0.0 and before, which may still be up while the api is newer
  // (AD-030); nothing calls it since 90-account-list.
  app.get(
    '/admin/users',
    superAdmin(async (req) => {
      const q = z.object({ email: z.string().min(1).max(320) }).safeParse(req.query);
      if (!q.success) throw new InboxError(400, 'invalid_request');
      return sys((tx) => findUserForAdmin(tx, q.data.email));
    }),
  );

  app.post(
    '/admin/users/:id/password-reset',
    superAdmin(async (req, reply, actor) => {
      const id = param(req, 'id');
      const r = await sys((tx) => insertReset(tx, actor, id, null));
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

  /** A master or company admin of the active agency, in the manage scope (criterion 20). */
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
    '/account/companies',
    managing(async (_req, _reply, m) => as(m, (tx) => listCompanies(tx))),
  );
  app.post(
    '/account/companies',
    managing(async (req, reply, m) => {
      const b = body(z.object({ name: name80 }), req);
      const row = await as(m, (tx) => createCompany(tx, m, b.name));
      return reply.code(201).send({ id: row.id, name: row.name, status: row.status });
    }),
  );
  app.patch(
    '/account/companies/:id',
    managing(async (req, _reply, m) => {
      const id = param(req, 'id');
      const b = body(z.object({ name: name80 }), req);
      const row = await as(m, (tx) => renameCompany(tx, m, id, b.name));
      return { id: row?.id, name: row?.name, status: row?.status };
    }),
  );
  for (const [path, status] of [
    ['archive', 'archived'],
    ['unarchive', 'active'],
  ] as const) {
    app.post(
      `/account/companies/:id/${path}`,
      managing(async (req, _reply, m) => {
        const id = param(req, 'id');
        const row = await as(m, (tx) => setCompanyStatus(tx, m, id, status));
        return { id: row?.id, name: row?.name, status: row?.status };
      }),
    );
  }

  app.get(
    '/account/members',
    managing(async (_req, _reply, m) => as(m, (tx) => listMembers(tx, m))),
  );
  app.put(
    '/account/companies/:id/members/:userId',
    managing(async (req, _reply, m) => {
      const companyId = param(req, 'id');
      const userId = param(req, 'userId');
      const b = body(z.object({ role: z.enum(['admin', 'agent']) }), req);
      const row = await as(m, (tx) => setMemberRole(tx, m, companyId, userId, b.role));
      return { companyId, userId, role: row?.role };
    }),
  );
  app.delete(
    '/account/companies/:id/members/:userId',
    managing(async (req, reply, m) => {
      const companyId = param(req, 'id');
      const userId = param(req, 'userId');
      const released = await as(m, (tx) => removeMember(tx, m, companyId, userId));
      for (const r of released) await c.publish({ ...r, kind: 'conversation' });
      return reply.code(204).send();
    }),
  );
  app.post(
    '/account/masters/:userId',
    managing(async (req, reply, m) => {
      const userId = param(req, 'userId');
      await as(m, (tx) => addMaster(tx, m, userId));
      return reply.code(204).send();
    }),
  );
  app.delete(
    '/account/masters/:userId',
    managing(async (req, reply, m) => {
      const userId = param(req, 'userId');
      await as(m, (tx) => removeMaster(tx, m, userId));
      return reply.code(204).send();
    }),
  );

  app.get(
    '/account/invitations',
    managing(async (_req, _reply, m) => as(m, (tx) => listInvitations(tx, m))),
  );
  app.post(
    '/account/invitations',
    managing(async (req, reply, m) => {
      const b = body(
        z.object({
          email: z.string().max(320),
          role: z.enum(['master', 'admin', 'agent']),
          companyId: uuid.nullable().optional(),
        }),
        req,
      );
      const inv = await as(m, (tx) => createInvitation(tx, m, b));
      return reply.code(201).send(inv);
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
  app.post(
    '/account/members/:userId/password-reset',
    managing(async (req, reply, m) => {
      const userId = param(req, 'userId');
      const r = await as(m, (tx) => createMemberReset(tx, m, userId));
      return reply.code(201).send(r);
    }),
  );
  app.get(
    '/account/audit',
    managing(async (req, _reply, m) => {
      if (!m.isMaster) throw new InboxError(403, 'forbidden');
      const cursor = (req.query as { cursor?: string }).cursor;
      return as(m, (tx) => listAudit(tx, cursor));
    }),
  );

  // ---------------------------------------------------------------- invitations (S5)

  // 06-white-label criterion 18b, 80-company-brand 8: on a domain, an invitation of another agency
  // or company (or of a master, on a company's) is not found.
  const pinnedOk = (pin: PanelPin | null, view: InvitationView) => {
    if (
      pin &&
      (view.agencyId !== pin.agencyId || (pin.companyId && view.companyId !== pin.companyId))
    ) {
      throw new InboxError(404, 'not_found');
    }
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
    pinnedOk(pin, view);
    // criterion 23: the invite page shows the brand of who invites
    // `passwordHere`: signing in on this domain comes only after accepting, so the page asks for the
    // password of an account that exists (break H3 of 80)
    return { ...view, brand: await brandOfPanel(db, view.companyId), passwordHere: pin !== null };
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
      pinnedOk(pin, view);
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
      await setSessionAgency(db, auth.session.id, r.agencyId);
      const user = { id: auth.session.user.id, isSuperAdmin: auth.session.isSuperAdmin };
      const now = await requestAccess(db, req, user, r.agencyId);
      if (!now) throw new InboxError(404, 'not_found');
      return c.meOf({ ...auth, access: now.access, actor: actorFor(auth.session, now.access) });
    }
    return startSession(req, reply, r.userId, r.agencyId);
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

/** `user.login` (criterion 32): under the landing agency's scope, else an instance row. */
export async function auditLogin(
  db: Db,
  user: { id: string; name: string },
  agencyId: string | null,
): Promise<void> {
  const row = {
    agencyId,
    action: 'user.login',
    targetType: 'user',
    targetId: user.id,
  };
  if (agencyId) {
    await withTenant(db, { agencyId, companyIds: [] }, (tx) => audit(tx, user, row));
  } else {
    await audit(db, user, row);
  }
}
