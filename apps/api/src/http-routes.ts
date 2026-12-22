import { type HttpAnswer, sendHttp } from '@superbaileys/ai';
import {
  type AuthCipher,
  createHttpCredential,
  deleteHttpCredential,
  HTTP_CREDENTIAL_KINDS,
  httpFailureText,
  InboxError,
  listHttpCredentials,
  prepareSimHttp,
  simulateHttpResult,
  updateHttpCredential,
} from '@superbaileys/db';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { actorOf, withinRate } from './ai-routes.js';
import { simState, simulateBody } from './bot-routes.js';
import type { CrmRouteContext } from './crm-routes.js';

// The credential vault and the "Testar" of a "Requisição HTTP" step (51-http-integrations S1 and
// criterion 20). Rules live in `@superbaileys/db`; the call runs outside any transaction.

export interface HttpRouteContext extends Pick<CrmRouteContext, 'authed' | 'scoped' | 'idParam'> {
  redis: Redis;
  /** HKDF info `http_credentials/v1` (door 1). */
  cipher: AuthCipher;
  /** `AI_PRIVATE_HOSTS`: refused. */
  privateHosts: readonly string[];
  /** Tests only: the call pointed at a local server. */
  send?: typeof sendHttp;
}

/** Calls of "Testar" per company per minute (criterion 20). */
export const TEST_CALLS_PER_MINUTE = 20;
/** The start of the answer the tester shows. */
export const TEST_PREVIEW_MAX = 2000;

const uuid = z.string().uuid();
const secret = z.union([
  z.object({ value: z.string().max(5000) }).strict(),
  z.object({ username: z.string().max(1000), password: z.string().max(1000) }).strict(),
]);
const credentialBody = z
  .object({
    name: z.string().max(1000),
    kind: z.enum(HTTP_CREDENTIAL_KINDS),
    host: z.string().max(2000),
    headerName: z.string().max(200).nullable().optional(),
    secret: secret.optional(),
  })
  .strict();
const newCredential = credentialBody.extend({ companyId: uuid }).strict();
const listQuery = z.object({ companyId: uuid });
const testBody = simulateBody
  .omit({ text: true })
  .extend({ state: simState, send: z.boolean() })
  .strict();

export function registerHttpRoutes(app: FastifyInstance, c: HttpRouteContext): void {
  const { authed, scoped, idParam, cipher } = c;
  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  app.get(
    '/http-credentials',
    authed(async (req, _reply, auth) => {
      const { companyId } = parse(listQuery, req.query);
      return scoped(auth, async (tx) => ({
        items: await listHttpCredentials(tx, actorOf(auth), companyId),
      }));
    }),
  );

  app.post(
    '/http-credentials',
    authed(async (req, reply, auth) => {
      const { companyId, ...input } = parse(newCredential, req.body);
      const item = await scoped(auth, (tx) =>
        createHttpCredential(tx, actorOf(auth), cipher, companyId, input),
      );
      return reply.code(201).send(item);
    }),
  );

  app.patch(
    '/http-credentials/:id',
    authed(async (req, _reply, auth) => {
      const input = parse(credentialBody, req.body);
      return scoped(auth, (tx) =>
        updateHttpCredential(tx, actorOf(auth), cipher, idParam(req), input),
      );
    }),
  );

  app.delete(
    '/http-credentials/:id',
    authed(async (req, _reply, auth) => {
      await scoped(auth, (tx) => deleteHttpCredential(tx, actorOf(auth), idParam(req)));
      return { ok: true };
    }),
  );

  // A GET is made at once; `send: false` simulates the answer of any other method (criterion 20).
  app.post(
    '/bot-agents/simulate-http',
    authed(async (req, _reply, auth) => {
      const body = parse(testBody, req.body);
      const role = actorOf(auth).roleIn(body.companyId);
      if (!role) throw new InboxError(404, 'not_found');
      if (role !== 'admin') throw new InboxError(403, 'forbidden');
      const { send, ...sim } = body;
      const call = await scoped(auth, (tx) => prepareSimHttp(tx, auth.actor, cipher, sim));
      let answer: Omit<HttpAnswer, 'code'> & { code?: string };
      if (!call.ok) answer = { ok: false, code: call.code, text: '', durationMs: 0 };
      else if (!send) answer = { ok: true, text: '', durationMs: 0 };
      else {
        if (!(await withinRate(c.redis, `http:test:${body.companyId}`, TEST_CALLS_PER_MINUTE))) {
          throw new InboxError(429, 'test_rate_limited');
        }
        answer = await (c.send ?? sendHttp)(call.request, call.auth, {
          privateHosts: c.privateHosts,
        });
      }
      const { saved, ...result } = await scoped(auth, (tx) =>
        simulateHttpResult(tx, auth.actor, sim, answer),
      );
      return {
        ...result,
        call: {
          method: call.method,
          site: call.site,
          sent: send && call.ok,
          ok: answer.ok,
          ...(answer.status !== undefined ? { status: answer.status } : {}),
          ...(answer.ok ? {} : { message: httpFailureText(answer.code, answer.status) }),
          // the panel says it in the reader's language (65-i18n-web criterion 10)
          ...(answer.code ? { code: answer.code } : {}),
          durationMs: answer.durationMs,
          saved,
          preview: answer.text.slice(0, TEST_PREVIEW_MAX),
        },
      };
    }),
  );
}
