import {
  getTranscriptionSetting,
  InboxError,
  putTranscriptionSetting,
  queueTranscription,
  schema,
  type TranscribeJobRef,
  type Tx,
} from '@superbaileys/db';
import { enqueueTranscription, type RealtimeEvent } from '@superbaileys/shared';
import { eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { actorOf } from './ai-routes.js';
import type { Auth } from './session.js';

// Audio transcription (27-audio-transcription, AD-046): the company's setting and the
// "Transcrever" button. Rules live in `@superbaileys/db` transcription.ts; the provider call
// runs in the worker's `transcribe` job, queued here after the commit.

export interface TranscriptionRouteContext {
  authed: <T>(
    fn: (req: FastifyRequest, reply: FastifyReply, auth: Auth) => Promise<T>,
  ) => (req: FastifyRequest, reply: FastifyReply) => Promise<T | FastifyReply>;
  scoped: <T>(auth: Auth, fn: (tx: Tx) => Promise<T>) => Promise<T>;
  idParam: (req: FastifyRequest) => string;
  redis: Redis;
  queuePrefix?: string | undefined;
  publish: (e: RealtimeEvent) => Promise<unknown>;
}

const settingBody = z
  .object({
    enabled: z.boolean(),
    connectionId: z.string().uuid().nullable(),
    model: z.string().max(1000),
  })
  .strict();

/** Queues a transcript job after the transaction that marked it pending committed. */
export async function enqueueTranscript(
  redis: Redis,
  job: TranscribeJobRef | null,
  prefix?: string | undefined,
): Promise<void> {
  if (!job) return;
  await enqueueTranscription(redis, job, prefix ? { prefix } : {});
}

export function registerTranscriptionRoutes(
  app: FastifyInstance,
  c: TranscriptionRouteContext,
): void {
  const { authed, scoped, idParam } = c;
  const parse = <T extends z.ZodTypeAny>(s: T, value: unknown): z.infer<T> => {
    const parsed = s.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  app.get(
    '/companies/:id/transcription',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      return scoped(auth, (tx) => getTranscriptionSetting(tx, actorOf(auth), id));
    }),
  );

  app.put(
    '/companies/:id/transcription',
    authed(async (req, _reply, auth) => {
      const id = idParam(req);
      const body = parse(settingBody, req.body);
      return scoped(auth, (tx) => putTranscriptionSetting(tx, actorOf(auth), id, body));
    }),
  );

  // "Transcrever" and "Tentar de novo" (criteria 23, 24)
  app.post(
    '/messages/:id/transcription',
    authed(async (req, reply, auth) => {
      const id = idParam(req);
      const { job, conversationId, agencyId, companyId } = await scoped(auth, async (tx) => {
        const [m] = await tx
          .select({
            conversationId: schema.messages.conversationId,
            agencyId: schema.messages.agencyId,
            companyId: schema.messages.companyId,
          })
          .from(schema.messages)
          .where(eq(schema.messages.id, id));
        if (!m) throw new InboxError(404, 'not_found');
        const queued = await queueTranscription(tx, id, { manual: true });
        return { job: queued, ...m };
      });
      await enqueueTranscript(c.redis, job, c.queuePrefix);
      await c.publish({ agencyId, companyId, conversationId, kind: 'message' });
      return reply.code(202).send({ transcript: { status: 'pending' } });
    }),
  );
}
