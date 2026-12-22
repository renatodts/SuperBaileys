import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import {
  brandCompany,
  clearLogo,
  type Db,
  getBrandingSettings,
  InboxError,
  LOGO_MAX_BYTES,
  logoKey,
  type Manager,
  manageCtx,
  resolveBrand,
  setLogo,
  sniffImage,
  storedLogo,
  type Tx,
  updateBranding,
  withTenant,
} from '@superbaileys/db';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { MediaDeps } from './media-routes.js';
import { PANEL_BASES, panelManaging } from './panel-routes.js';
import { type Auth, authenticate, requestHost } from './session.js';

// White-label (06-white-label, AD-026): the public brand of a request, the "Marca" settings of the
// agency and of each company (78-company-brand, AD-098) and the logo files. Rules live in
// `@superbaileys/db` branding.ts.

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

  const sendLogo = async (
    reply: FastifyReply,
    of: { agencyId: string } | { companyId: string },
  ) => {
    const logo = await storedLogo(db, of);
    if (!logo || !media) throw new InboxError(404, 'not_found');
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
  };
  app.get('/branding/logo/:agencyId', async (req, reply) =>
    sendLogo(reply, { agencyId: String((req.params as { agencyId?: string }).agencyId ?? '') }),
  );
  app.get('/branding/logo/company/:companyId', async (req, reply) =>
    sendLogo(reply, { companyId: String((req.params as { companyId?: string }).companyId ?? '') }),
  );

  // --------------------------------------------------------------- settings (S1, S2; 77 S1)

  const managing = panelManaging(db, authed);
  const as = <T>(m: Manager, fn: (tx: Tx) => Promise<T>) => withTenant(db, manageCtx(m), fn);

  const dropObject = async (key: string | null) => {
    if (!key || !media) return;
    try {
      await media.s3.send(new DeleteObjectCommand({ Bucket: media.bucket, Key: key }));
    } catch (err) {
      c.log.warn({ err: { message: (err as Error).message } }, 'old logo not deleted');
    }
  };

  for (const base of PANEL_BASES) {
    app.get(
      `${base}/branding`,
      managing(async (_req, _reply, m, companyId) =>
        as(m, (tx) => getBrandingSettings(tx, m, companyId)),
      ),
    );

    app.patch(
      `${base}/branding`,
      managing(async (req, _reply, m, companyId) => {
        const parsed = settingsBody.safeParse(req.body ?? {});
        if (!parsed.success) throw new InboxError(400, 'invalid_request');
        const b = parsed.data;
        return as(m, (tx) =>
          updateBranding(tx, m, companyId, {
            ...(b.appName !== undefined ? { appName: b.appName } : {}),
            ...(b.color !== undefined ? { color: b.color } : {}),
          }),
        );
      }),
    );

    app.register(async (scope) => {
      // The body is the image itself, whatever its declared type (criterion 10 sniffs it).
      scope.removeAllContentTypeParsers();
      scope.addContentTypeParser(
        '*',
        { parseAs: 'buffer', bodyLimit: LOGO_MAX_BYTES },
        (_req, body, done) => done(null, body),
      );
      scope.put(
        `${base}/branding/logo`,
        { bodyLimit: LOGO_MAX_BYTES },
        managing(async (req, _reply, m, companyId) => {
          const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
          const type = sniffImage(data);
          if (!type) throw new InboxError(415, 'unsupported_image');
          if (!media) throw new InboxError(503, 'storage_unavailable');
          const key = logoKey(m.agencyId, companyId, randomUUID());
          try {
            await media.s3.send(
              new PutObjectCommand({
                Bucket: media.bucket,
                Key: key,
                Body: data,
                ContentType: type,
              }),
            );
          } catch {
            throw new InboxError(503, 'storage_unavailable');
          }
          const r = await as(m, (tx) => setLogo(tx, m, companyId, { key, type }));
          await dropObject(r.previousKey);
          return r.settings;
        }),
      );
    });

    app.delete(
      `${base}/branding/logo`,
      managing(async (_req, _reply, m, companyId) => {
        const r = await as(m, (tx) => clearLogo(tx, m, companyId));
        await dropObject(r.previousKey);
        return r.settings;
      }),
    );
  }
}

/** The brand a request gets (criteria 1, 2, 17); a broken session counts as none. */
export async function brandOfRequest(db: Db, req: FastifyRequest) {
  const auth = await authenticate(db, req).catch(() => null);
  return resolveBrand(db, {
    host: requestHost(req),
    activeAgencyId: auth?.access.activeAgencyId ?? null,
    companyId: auth ? brandCompany(auth.access) : null,
  });
}
