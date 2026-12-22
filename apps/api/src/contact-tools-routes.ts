import { randomUUID } from 'node:crypto';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import {
  claimPhoto,
  InboxError,
  type PhotoAsk,
  phoneKey,
  photoObject,
  type StartResult,
  savePhoto,
  startConversation,
} from '@superbaileys/db';
import { askLookup, askPhoto, contactPhotoKey, takeQuestion } from '@superbaileys/shared';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { CrmRouteContext } from './crm-routes.js';
import type { MediaDeps } from './media-routes.js';

// Starting a conversation from a contact, and the contact's WhatsApp photo (61-crm-tools S1, S4,
// AD-080). Both may ask the number's gateway something between two transactions.

export interface ContactToolsContext extends CrmRouteContext {
  redis: Redis;
  queuePrefix?: string | undefined;
  media?: MediaDeps | undefined;
  /** How long a person waits for WhatsApp; shorter in tests. */
  askWaitMs?: number | undefined;
}

const startBody = z.object({ numberId: z.string().uuid() }).strict();

export function registerContactToolsRoutes(app: FastifyInstance, c: ContactToolsContext): void {
  const { authed, scoped, idParam, redis } = c;
  const wait = { prefix: c.queuePrefix, waitMs: c.askWaitMs };

  app.post(
    '/contacts/:id/conversations',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = startBody.safeParse(req.body);
      if (!body.success) throw new InboxError(400, 'invalid_request');
      const { numberId } = body.data;
      const start = (answer?: Parameters<typeof startConversation>[4]) =>
        scoped(auth, (tx) => startConversation(tx, auth.actor, id, numberId, answer));
      let r: StartResult = await start();
      if (r.kind === 'ask') {
        const { phone, agencyId, companyId } = r;
        if (!(await takeQuestion(redis, 'lookup', numberId, phoneKey(phone)))) {
          throw new InboxError(429, 'lookup_limit');
        }
        const askId = randomUUID();
        const found = await askLookup(redis, { numberId, agencyId, companyId, askId, phone }, wait);
        if (!found || 'failed' in found) throw new InboxError(409, 'lookup_failed');
        r = await start({ phone, found });
      }
      if (r.kind !== 'done') throw new InboxError(409, 'lookup_failed');
      if (r.changed) {
        await c.publish({ ...r.changed, kind: 'conversation' });
        await c.publish({
          agencyId: r.changed.agencyId,
          companyId: r.changed.companyId,
          contactId: id,
          kind: 'contact',
        });
      }
      return { id: r.id, created: r.created };
    }),
  );

  // running checks stop waiting and end before the api closes its database
  const checking = new Set<Promise<void>>();
  const closing = new AbortController();
  app.addHook('onClose', async () => {
    closing.abort();
    await Promise.all(checking);
  });

  /** Asks and stores; every failure ends quietly, the initials stay (criterion 13). */
  const check = async (ask: PhotoAsk) => {
    const key = contactPhotoKey(ask, ask.contactId);
    if (!(await takeQuestion(redis, 'photo', ask.numberId, ask.contactId))) {
      return { key, photo: 'failed' as const };
    }
    const { agencyId, companyId, numberId, jid } = ask;
    const answer = await askPhoto(
      redis,
      { agencyId, companyId, numberId, jid, key, askId: randomUUID() },
      { ...wait, signal: closing.signal },
    ).catch(() => null);
    return { key, photo: answer?.photo ?? ('failed' as const) };
  };

  app.post(
    '/contacts/:id/photo',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const ask = await scoped(auth, (tx) => claimPhoto(tx, auth.actor, id));
      if (!ask) return { checking: false };
      // never held open: a browser has few connections, and WhatsApp may take half a minute. The
      // realtime event brings the picture
      const work = async () => {
        const { key, photo } = await check(ask);
        const r = await scoped(auth, (tx) => savePhoto(tx, ask, key, photo));
        if (r.remove) await c.removePhoto?.(r.remove);
        if (r.changed) await c.publish({ ...r.changed, kind: 'contact' });
      };
      const running: Promise<void> = work()
        .catch((err: unknown) =>
          req.log.warn(
            { error: err instanceof Error ? err.name : 'unknown' },
            'contact photo failed',
          ),
        )
        .finally(() => checking.delete(running));
      checking.add(running);
      return { checking: true };
    }),
  );

  app.get(
    '/contacts/:id/photo',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const key = await scoped(auth, (tx) => photoObject(tx, auth.actor, id));
      if (!c.media) throw new InboxError(404, 'not_found');
      const res = await c.media.s3
        .send(new GetObjectCommand({ Bucket: c.media.bucket, Key: key }))
        .catch((err: unknown) => {
          if ((err as { name?: string }).name === 'NoSuchKey') return null;
          throw err;
        });
      if (!res?.Body) throw new InboxError(404, 'not_found');
      return reply
        .header('content-type', res.ContentType ?? 'image/jpeg')
        .header('x-content-type-options', 'nosniff')
        .header('content-security-policy', "sandbox; default-src 'none'")
        .header('cache-control', 'private, max-age=300')
        .send(Buffer.from(await res.Body.transformToByteArray()));
    }),
  );
}
