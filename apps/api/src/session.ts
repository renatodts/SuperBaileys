import {
  type Access,
  type Actor,
  type Db,
  hostOf,
  loadAccess,
  pinnedAgency,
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
  /** The agency the request's host belongs to (06-white-label, AD-026), or null. */
  pinnedAgencyId?: string | null;
}

/** The host the browser used, as the web proxy reports it (06-white-label criterion 25). */
export const requestHost = (req: FastifyRequest) =>
  hostOf(String(req.headers['x-forwarded-host'] ?? ''));

/** The agency the request's host pins to, or null on the main host. */
export const hostPin = (db: Db, req: FastifyRequest) => pinnedAgency(db, requestHost(req));

/**
 * Where a store reached this panel, for the addresses it is given (77-store-conversation-link criterion
 * 3): only over https, and never a domain of another agency.
 */
export async function calledOrigin(
  db: Db,
  req: FastifyRequest,
  agencyId: string,
): Promise<string | null> {
  const host = requestHost(req);
  if (!isHttps(req) || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return null;
  const pinned = await pinnedAgency(db, host);
  return pinned === null || pinned === agencyId ? `https://${host}` : null;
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
  const session = await resolveSession(db, token);
  if (!session) return null;
  // On an agency's domain the session only ever runs in that agency; a session that lost it
  // (agency blocked, membership removed) is logged out there, never moved to another (break H1).
  const pinned = await hostPin(db, req);
  const access = await loadAccess(db, session.user.id, pinned ?? session.activeAgencyId);
  if (pinned && access.activeAgencyId !== pinned) return null;
  return { session, access, actor: actorFor(session, access), pinnedAgencyId: pinned };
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
