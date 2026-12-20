import {
  type Access,
  type Actor,
  type Db,
  loadAccess,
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
  const access = await loadAccess(db, session.user.id, session.activeAgencyId);
  return { session, access, actor: actorFor(session, access) };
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
