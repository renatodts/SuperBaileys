import {
  type Access,
  type AccessPin,
  type Actor,
  type Db,
  hostOf,
  InboxError,
  loadAccess,
  type PanelPin,
  pinnedPanel,
  resolveSession,
  roleIn,
  type Session,
} from '@superbaileys/db';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';

export const COOKIE = 'sb_session';
export const MAX_AGE_S = 30 * 24 * 3600;

/** Login throttle (criterion 2, break C3): per IP + e-mail, and per e-mail alone. */
export const THROTTLE = { windowS: 15 * 60, perIpEmail: 10, perEmail: 30 } as const;

export interface Auth {
  session: Session;
  access: Access;
  actor: Actor;
  /** What the request's host belongs to (AD-026, AD-100), or null on the main host. */
  pin?: PanelPin | null;
}

/** The host the browser used, as the web proxy reports it (06-white-label criterion 25). */
export const requestHost = (req: FastifyRequest) =>
  hostOf(String(req.headers['x-forwarded-host'] ?? ''));

/** The company the request's host pins to, or the former organization while its domain waits for one. */
export const hostPin = (db: Db, req: FastifyRequest) => pinnedPanel(db, requestHost(req));

/**
 * What a user may do on this request's host: the only way to an `Access` in the api (AD-100). On a
 * company's domain it is that company alone, and nobody is a super-admin there. A domain that waits
 * for its company (118-workspaces-only criterion 10) opens those its organization held. Null when the
 * host is not theirs.
 */
export async function requestAccess(
  db: Db,
  req: FastifyRequest,
  user: { id: string; isSuperAdmin: boolean },
): Promise<{ access: Access; pin: PanelPin | null; isSuperAdmin: boolean } | null> {
  const pin = await hostPin(db, req);
  const only: AccessPin | null =
    pin && (pin.companyId ? { companyId: pin.companyId } : { agencyId: pin.agencyId });
  const access = await loadAccess(db, user.id, only);
  if (pin && !access.ctx) return null;
  return { access, pin, isSuperAdmin: user.isSuperAdmin && !pin?.companyId };
}

/** The organization the database keeps a company under; 404 for one that is not theirs. */
export function agencyOf(access: Access, companyId: string): string {
  const c = access.companies.find((x) => x.id === companyId);
  if (!c) throw new InboxError(404, 'not_found');
  return c.agencyId;
}

declare module 'fastify' {
  interface FastifyRequest {
    auth?: Auth;
  }
}

export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

/** HttpOnly, SameSite=Lax, Secure behind https (criterion 1, AD-017). */
export function sessionCookie(token: string, secure: boolean, maxAge = MAX_AGE_S): string {
  return [
    `${COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAge}`,
    ...(secure ? ['Secure'] : []),
  ].join('; ');
}

export const isHttps = (req: FastifyRequest) =>
  String(req.headers['x-forwarded-proto'] ?? '')
    .split(',')[0]
    ?.trim() === 'https';

/** The client's address as the web proxy reports it, else the socket's. */
export function clientIp(req: FastifyRequest): string {
  const fwd = String(req.headers['x-forwarded-for'] ?? '')
    .split(',')[0]
    ?.trim();
  return fwd || req.ip;
}

export function actorFor(session: Session, access: Access): Actor {
  return { id: session.user.id, name: session.user.name, roleIn: (c) => roleIn(access, c) };
}

/** Resolves the cookie to a session and what it may see now; null when not logged in. */
export async function authenticate(db: Db, req: FastifyRequest): Promise<Auth | null> {
  const token = readCookie(req.headers.cookie, COOKIE);
  if (!token) return null;
  const found = await resolveSession(db, token);
  if (!found) return null;
  // A session that lost the company of this host (blocked, archived, membership removed)
  // is logged out here, never moved to another (break H1 of 06).
  const r = await requestAccess(db, req, { id: found.user.id, isSuperAdmin: found.isSuperAdmin });
  // Whoever controls a company's DNS could collect the cookies of its domain, so a session is worth
  // something only on the kind of host it began on, and a company's only on that company's (AD-100).
  if (!r || (r.pin?.companyId ?? null) !== found.companyId) return null;
  const session = { ...found, isSuperAdmin: r.isSuperAdmin };
  return { session, access: r.access, actor: actorFor(session, r.access), pin: r.pin };
}

export function unauthenticated(reply: FastifyReply) {
  return reply.code(401).send({ error: 'unauthenticated' });
}

const throttleKeys = (ip: string, email: string) => {
  const e = email.trim().toLowerCase();
  return { pair: `auth:fail:ip:${ip}:${e}`, email: `auth:fail:email:${e}` };
};

export async function isThrottled(redis: Redis, ip: string, email: string): Promise<boolean> {
  const k = throttleKeys(ip, email);
  const [pair, byEmail] = await redis.mget(k.pair, k.email);
  return Number(pair ?? 0) >= THROTTLE.perIpEmail || Number(byEmail ?? 0) >= THROTTLE.perEmail;
}

export async function recordFailure(redis: Redis, ip: string, email: string): Promise<void> {
  const k = throttleKeys(ip, email);
  // The window starts at the first failure and is not extended by later ones.
  await redis
    .multi()
    .incr(k.pair)
    .expire(k.pair, THROTTLE.windowS, 'NX')
    .incr(k.email)
    .expire(k.email, THROTTLE.windowS, 'NX')
    .exec();
}

/**
 * Password change throttle (29-accounts-security criterion 1, AD-048): its own counter per session,
 * never the login keys, so failed logins from elsewhere cannot stop the owner rotating the password.
 */
const pwKey = (sessionId: string) => `auth:fail:pw:${sessionId}`;

/**
 * Takes one attempt before the password is checked, so a burst of requests sent at once cannot
 * pass the limit (review finding 1); false once `THROTTLE.perIpEmail` attempts are in flight or
 * failed in the window.
 */
export async function takePasswordChangeAttempt(redis: Redis, sessionId: string): Promise<boolean> {
  const res = await redis
    .multi()
    .incr(pwKey(sessionId))
    .expire(pwKey(sessionId), THROTTLE.windowS, 'NX')
    .exec();
  return Number(res?.[0]?.[1] ?? Number.POSITIVE_INFINITY) <= THROTTLE.perIpEmail;
}

/** A right current password gives its attempt back: only failures count. */
export async function returnPasswordChangeAttempt(redis: Redis, sessionId: string): Promise<void> {
  await redis.decr(pwKey(sessionId));
}
