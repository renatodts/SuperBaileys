import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import {
  brandForAgency,
  clearLogo,
  type Db,
  getBrandingSettings,
  InboxError,
  LOGO_MAX_BYTES,
  logoKey,
  type Manager,
  manageCtx,
  managerOf,
  readBranding,
  resolveBrand,
  setLogo,
  sniffImage,
  type Tx,
  updateBranding,
  withTenant,
} from '@superbaileys/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { MediaDeps } from './media-routes.js';
import { type Auth, authenticate, requestHost } from './session.js';

// White-label (06-white-label, AD-026): the public brand of a request, the master's "Marca"
// settings and the logo file. Rules live in `@superbaileys/db` branding.ts.

export interface BrandingRouteContext {
  db: Db;
  media?: MediaDeps | undefined;
  authed: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  log: { warn: (obj: unknown, msg: string) => void };
}

const settingsBody = z
  .object({
    appName: z.string().max(200).nullable().optional(),
    color: z.string().max(20).nullable().optional(),
  })
  .strict();

export function registerBrandingRoutes(app: FastifyInstance, c: BrandingRouteContext): void {
  const { db, media, authed } = c;

  // --------------------------------------------------------------- public (criteria 1, 2, 17)

  app.get('/branding', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    return brandOfRequest(db, req);
  });

  app.get('/branding/logo/:agencyId', async (req, reply) => {
    const agencyId = String((req.params as { agencyId?: string }).agencyId ?? '');
    const row = await brandForAgency(db, agencyId);
    const logo = row ? readBranding(row.branding).logo : undefined;
    if (!row || !logo || !media) throw new InboxError(404, 'not_found');
    let body: Readable;
    try {
      const res = await media.s3.send(
        new GetObjectCommand({ Bucket: media.bucket, Key: logo.key }),
      );
      body = res.Body as Readable;
    } catch {
      throw new InboxError(404, 'not_found');
    }
    // criterion 12: the stored type, never sniffed by the browser, sandboxed if opened directly
    return reply
      .header('content-type', logo.type)
      .header('cache-control', 'public, max-age=31536000, immutable')
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', 'sandbox')
      .send(body);
  });

  // --------------------------------------------------------------- master settings (S1, S2)

  const mastering = <T>(fn: (req: FastifyRequest, reply: FastifyReply, m: Manager) => Promise<T>) =>
    authed(async (req, reply, auth) => {
      const m = managerOf(auth.access, auth.session.user);
      if (!m?.isMaster) throw new InboxError(403, 'forbidden');
      return fn(req, reply, m);
    });
  const as = <T>(m: Manager, fn: (tx: Tx) => Promise<T>) => withTenant(db, manageCtx(m), fn);

  app.get(
    '/account/branding',
    mastering(async (_req, _reply, m) => as(m, (tx) => getBrandingSettings(tx, m))),
  );

  app.patch(
    '/account/branding',
    mastering(async (req, _reply, m) => {
      const parsed = settingsBody.safeParse(req.body ?? {});
      if (!parsed.success) throw new InboxError(400, 'invalid_request');
      const b = parsed.data;
      return as(m, (tx) =>
        updateBranding(tx, m, {
          ...(b.appName !== undefined ? { appName: b.appName } : {}),
          ...(b.color !== undefined ? { color: b.color } : {}),
        }),
      );
    }),
  );

  const dropObject = async (key: string | null) => {
    if (!key || !media) return;
    try {
      await media.s3.send(new DeleteObjectCommand({ Bucket: media.bucket, Key: key }));
    } catch (err) {
      c.log.warn({ err: { message: (err as Error).message } }, 'old logo not deleted');
    }
  };

  app.register(async (scope) => {
    // The body is the image itself, whatever its declared type (criterion 10 sniffs it).
    scope.removeAllContentTypeParsers();
    scope.addContentTypeParser(
      '*',
      { parseAs: 'buffer', bodyLimit: LOGO_MAX_BYTES },
      (_req, body, done) => done(null, body),
    );
    scope.put(
      '/account/branding/logo',
      { bodyLimit: LOGO_MAX_BYTES },
      mastering(async (req, _reply, m) => {
        const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        const type = sniffImage(data);
        if (!type) throw new InboxError(415, 'unsupported_image');
        if (!media) throw new InboxError(503, 'storage_unavailable');
        const key = logoKey(m.agencyId, randomUUID());
        try {
          await media.s3.send(
            new PutObjectCommand({ Bucket: media.bucket, Key: key, Body: data, ContentType: type }),
          );
        } catch {
          throw new InboxError(503, 'storage_unavailable');
        }
        const r = await as(m, (tx) => setLogo(tx, m, { key, type }));
        await dropObject(r.previousKey);
        return r.settings;
      }),
    );
  });

  app.delete(
    '/account/branding/logo',
    mastering(async (_req, _reply, m) => {
      const r = await as(m, (tx) => clearLogo(tx, m));
      await dropObject(r.previousKey);
      return r.settings;
    }),
  );
}

/** The brand a request gets (criteria 1, 2, 17); a broken session counts as none. */
export async function brandOfRequest(db: Db, req: FastifyRequest) {
  const auth = await authenticate(db, req).catch(() => null);
  return resolveBrand(db, {
    host: requestHost(req),
    activeAgencyId: auth?.access.activeAgencyId ?? null,
  });
}
