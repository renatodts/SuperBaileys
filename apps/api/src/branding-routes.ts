import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import {
  type BrandEditor,
  brandWorkspace,
  clearLogo,
  type Db,
  getBrandingSettings,
  InboxError,
  LOGO_MAX_BYTES,
  logoInUse,
  logoKey,
  manageCtx,
  ownLogos,
  resolveBrand,
  setLogo,
  sniffImage,
  storedLogo,
  type Tx,
  updateBranding,
  withSystem,
  withTenant,
} from '@superbaileys/db';
import { oldOrganization } from '@superbaileys/shared';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { MediaDeps } from './media-routes.js';
import { PANEL_BASE, panelManaging } from './panel-routes.js';
import { type Auth, authenticate, requestHost } from './session.js';

// White-label (06-white-label, AD-026): the public brand of a request, the "Brand" settings of each
// workspace (80-company-brand, AD-100), the platform's default (118-workspaces-only) and the logo files. Rules live in
// `@superbaileys/db` branding.ts.

export interface BrandingRouteContext {
  db: Db;
  ownerDb: Db;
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
  const { db, ownerDb, media, authed } = c;

  // --------------------------------------------------------------- public (criteria 1, 2, 17)

  app.get('/branding', async (req, reply) => {
    reply.header('cache-control', 'no-store');
    const brand = await brandOfRequest(db, req);
    // the domain check of v0.1.0 asks a panel for it
    const agencyId = brand.workspaceId ? await oldOrganization(brand.workspaceId) : null;
    return { ...brand, agencyId };
  });

  const sendLogo = async (
    reply: FastifyReply,
    of: 'default' | { organizationId: string } | { workspaceId: string },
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
  app.get('/branding/logo/default', async (_req, reply) => sendLogo(reply, 'default'));
  // the old domain of a former organization (118 criterion 10), and pages still open on the version before
  app.get('/branding/logo/:organizationId', async (req, reply) =>
    sendLogo(reply, {
      organizationId: String((req.params as { organizationId?: string }).organizationId ?? ''),
    }),
  );
  app.get('/branding/logo/workspace/:workspaceId', async (req, reply) =>
    sendLogo(reply, {
      workspaceId: String((req.params as { workspaceId?: string }).workspaceId ?? ''),
    }),
  );

  // --------------------------------------------------------------- settings (S1, S2; 77 S1)

  /** Whose brand a route changes, the transaction it runs in, and where a new logo goes. */
  interface Editing {
    by: BrandEditor;
    run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
    key: (id: string) => string;
  }
  type Managing = <T>(
    fn: (req: FastifyRequest, e: Editing) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;

  const managed = panelManaging(db, authed);
  const ofWorkspace: Managing = (fn) =>
    managed((req, _reply, m, workspaceId) =>
      fn(req, {
        by: { m, workspaceId },
        run: (work) => withTenant(db, manageCtx(m), work),
        key: (id) => logoKey(workspaceId, id),
      }),
    );
  const ofPlatform: Managing = (fn) =>
    authed(async (req, _reply, auth) => {
      if (!auth.session.isSuperAdmin) throw new InboxError(403, 'forbidden');
      const { id, name } = auth.session.user;
      return fn(req, {
        by: { platform: { id, name } },
        run: (work) => withSystem(ownerDb, work),
        key: (key) => logoKey(null, key),
      });
    });

  const dropObject = async (key: string | null) => {
    if (!key || !media) return;
    if (await withSystem(ownerDb, (tx) => logoInUse(tx, key))) return;
    try {
      await media.s3.send(new DeleteObjectCommand({ Bucket: media.bucket, Key: key }));
    } catch (err) {
      c.log.warn({ err: { message: (err as Error).message } }, 'old logo not deleted');
    }
  };

  const places: [string, Managing][] = [
    [PANEL_BASE, ofWorkspace],
    ['/admin', ofPlatform],
  ];
  for (const [base, managing] of places) {
    app.get(
      `${base}/branding`,
      managing(async (_req, e) => e.run((tx) => getBrandingSettings(tx, e.by))),
    );

    app.patch(
      `${base}/branding`,
      managing(async (req, e) => {
        const parsed = settingsBody.safeParse(req.body ?? {});
        if (!parsed.success) throw new InboxError(400, 'invalid_request');
        const b = parsed.data;
        return e.run((tx) =>
          updateBranding(tx, e.by, {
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
        managing(async (req, e) => {
          const data = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
          const type = sniffImage(data);
          if (!type) throw new InboxError(415, 'unsupported_image');
          if (!media) throw new InboxError(503, 'storage_unavailable');
          const key = e.key(randomUUID());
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
          const r = await e.run((tx) => setLogo(tx, e.by, { key, type }));
          await dropObject(r.previousKey);
          return r.settings;
        }),
      );
    });

    app.delete(
      `${base}/branding/logo`,
      managing(async (_req, e) => {
        const r = await e.run((tx) => clearLogo(tx, e.by));
        await dropObject(r.previousKey);
        return r.settings;
      }),
    );
  }
}

/** Gives each brand its own copy of a logo it shares with others since the update; at each boot. */
export async function separateLogos(
  ownerDb: Db,
  media: Pick<MediaDeps, 's3' | 'bucket'>,
  log: { warn: (obj: unknown, msg: string) => void },
): Promise<number> {
  return ownLogos(
    ownerDb,
    async (from, to, type) => {
      try {
        const got = await media.s3.send(new GetObjectCommand({ Bucket: media.bucket, Key: from }));
        const Body = await got.Body?.transformToByteArray();
        if (!Body) return false;
        await media.s3.send(
          new PutObjectCommand({ Bucket: media.bucket, Key: to, Body, ContentType: type }),
        );
        return true;
      } catch (err) {
        log.warn({ err: { message: (err as Error).message } }, 'logo not copied');
        return (err as Error).name === 'NoSuchKey' ? 'missing' : false;
      }
    },
    randomUUID,
  );
}

/** The brand a request gets (criteria 1, 2, 17); a broken session counts as none. */
export async function brandOfRequest(db: Db, req: FastifyRequest) {
  const auth = await authenticate(db, req).catch(() => null);
  return resolveBrand(db, {
    host: requestHost(req),
    workspaceId: auth ? brandWorkspace(auth.access) : null,
  });
}
