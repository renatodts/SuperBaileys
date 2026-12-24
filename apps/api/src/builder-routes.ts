import { randomUUID } from 'node:crypto';
import { AiError, type AiErrorCode } from '@superbaileys/ai';
import {
  builderDraftSchema,
  emptyDraft,
  withDepartmentNames,
  withQueueNames,
} from '@superbaileys/bot-engine';
import {
  type AiActor,
  type AiConfig,
  applyDraft,
  assertBuilderBudget,
  assertWithinBudget,
  builderCatalog,
  builderModels,
  checkTranscript,
  InboxError,
  lastApply,
  recordUsage,
  refusalForModel,
  requireBuilder,
  TRANSCRIPT_MAX,
  type Tx,
  tryDraft,
  undoApply,
  useConnection,
} from '@superbaileys/db';
import { takeSlot } from '@superbaileys/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { type AiRouteContext, actorOf, withinRate } from './ai-routes.js';
import {
  type BuilderProgress,
  type BuilderTurnResult,
  runBuilderTurn,
  TURN_MS,
  type TurnDeps,
  type TurnInput,
} from './builder-turn.js';
import { assertWorkerReads } from './flow-guard.js';
import type { Auth } from './session.js';

// The bot builder (50-bot-builder, AD-065). A message starts a turn that runs apart from the
// request and is polled (door 2); it only reads, and tries a proposal in a rolled-back savepoint.
// "Apply" is the one route that stores. Logs carry ids and codes, never texts.

export const BUILDER_PER_MINUTE = 10;
export const BUILDER_IN_FLIGHT = 2;
/** A running turn's key: gone 30 s after its process stops renewing it (criterion 5). */
export const TURN_ALIVE_S = 30;
const TURN_RENEW_MS = 10_000;
const TURN_KEPT_S = 15 * 60;
const BODY_LIMIT = 4 * 1024 * 1024;

interface StoredTurn {
  userId: string;
  workspaceId: string;
  /** The same, for v0.1.0 beside this version (118-workspaces-only). */
  companyId?: string;
  status: 'running' | 'done';
  progress?: BuilderProgress[];
  result?: BuilderTurnResult;
}

const uuid = z.string().uuid();
const query = z.object({ workspaceId: uuid });
const focus = z.object({ kind: z.enum(['flow', 'agent']), id: uuid }).strict();
const messageBody = z
  .object({
    workspaceId: uuid,
    focus: focus.optional(),
    model: z.object({ connectionId: uuid, model: z.string().max(200) }).strict(),
    messages: z
      .array(
        z.object({ role: z.enum(['user', 'assistant']), content: z.string().max(20_000) }).strict(),
      )
      .max(TRANSCRIPT_MAX),
    draft: builderDraftSchema.optional(),
  })
  .strict();
const applyBody = z.object({ workspaceId: uuid, draft: builderDraftSchema }).strict();

const turnKey = (id: string) => `builder:turn:${id}`;

export function registerBuilderRoutes(app: FastifyInstance, c: AiRouteContext): void {
  const { authed, scoped, idParam, redis, client } = c;
  const cfg: AiConfig = c.cfg;

  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  const use = (tx: Tx, a: AiActor, workspaceId: string, connectionId: string) =>
    useConnection(tx, a, cfg, connectionId, [workspaceId]);

  const assertBudget = async (
    tx: Tx,
    workspaceId: string,
    connectionId: string,
    budget: number,
  ) => {
    await assertWithinBudget(tx, workspaceId, connectionId, budget);
    await assertBuilderBudget(tx, workspaceId, connectionId, budget);
  };

  /** One turn: its catalog, connection and bookkeeping; the work itself is `builder-turn.ts`. */
  async function runTurn(auth: Auth, a: AiActor, t: TurnInput, progress: TurnDeps['progress']) {
    const { workspaceId, pair } = t;
    const { cat, used } = await scoped(auth, async (tx) => ({
      cat: await builderCatalog(tx, a, cfg, workspaceId),
      used: await use(tx, a, workspaceId, pair.connectionId),
    }));
    return runBuilderTurn(t, {
      client,
      conn: used.conn,
      cat,
      progress,
      // the name only, as below: what was made stands, and says it was not checked
      failed: (err) =>
        app.log.error(
          { workspaceId, error: err instanceof Error ? err.name : 'unknown' },
          'builder agent failed',
        ),
      trial: async (draft) => {
        const refusal = await scoped(auth, (tx) => tryDraft(tx, a, workspaceId, draft));
        return refusal ? refusalForModel(refusal) : null;
      },
      budget: async () => {
        try {
          await scoped(auth, (tx) => assertBudget(tx, workspaceId, pair.connectionId, used.budget));
          return null;
        } catch (err) {
          if (err instanceof InboxError) return err.code;
          throw err;
        }
      },
      record: (u) =>
        scoped(auth, (tx) =>
          recordUsage(tx, {
            workspaceId,
            agentId: null,
            connectionId: pair.connectionId,
            source: 'builder',
            model: pair.model,
            ...u,
          }),
        ),
    });
  }

  app.get(
    '/bot-builder',
    authed(async (req, _reply, auth) => {
      const { workspaceId } = parse(query, req.query);
      const a = actorOf(auth);
      return scoped(auth, async (tx) => {
        requireBuilder(a, workspaceId);
        const models = await builderModels(tx, a, cfg, workspaceId);
        return {
          models,
          suggested: models[0] ?? null,
          lastApply: await lastApply(tx, a, workspaceId),
        };
      });
    }),
  );

  app.post(
    '/bot-builder/messages',
    { bodyLimit: BODY_LIMIT },
    authed(async (req, reply, auth) => {
      const body = parse(messageBody, req.body);
      const a = actorOf(auth);
      const { workspaceId, model } = body;
      requireBuilder(a, workspaceId);
      checkTranscript(body.messages);
      try {
        await scoped(auth, async (tx) => {
          const models = await builderModels(tx, a, cfg, workspaceId);
          if (
            !models.some((m) => m.connectionId === model.connectionId && m.model === model.model)
          ) {
            throw new InboxError(400, 'invalid_model');
          }
          const used = await use(tx, a, workspaceId, model.connectionId);
          await assertBudget(tx, workspaceId, model.connectionId, used.budget);
        });
      } catch (err) {
        if (err instanceof AiError) throw new InboxError(400, 'invalid_model');
        throw err;
      }
      if (!(await withinRate(redis, `builder:rate:${workspaceId}`, BUILDER_PER_MINUTE))) {
        throw new InboxError(429, 'builder_rate_limited');
      }
      const release = await takeSlot(
        redis,
        `builder:slots:${workspaceId}`,
        BUILDER_IN_FLIGHT,
        TURN_MS + 60_000,
      );
      if (!release) throw new InboxError(429, 'builder_busy');
      const turnId = randomUUID();
      const base = { userId: a.id, workspaceId, companyId: workspaceId };
      const save = (turn: StoredTurn, seconds: number) =>
        redis.set(turnKey(turnId), JSON.stringify(withQueueNames(turn)), 'EX', seconds);
      try {
        await save({ ...base, status: 'running' }, TURN_ALIVE_S);
      } catch (err) {
        await release();
        throw err;
      }
      const renew = setInterval(() => {
        redis.expire(turnKey(turnId), TURN_ALIVE_S).catch(() => undefined);
      }, TURN_RENEW_MS);
      const draft = body.draft ?? emptyDraft();
      // one write at a time, and the result last: a slow step never comes back over it
      let saved: Promise<unknown> = Promise.resolve();
      const progress = (steps: BuilderProgress[]) => {
        saved = saved.then(() =>
          save({ ...base, status: 'running', progress: steps }, TURN_ALIVE_S).catch(
            // the person misses a step, not the turn
            () => undefined,
          ),
        );
      };
      const run = async () => {
        let result: BuilderTurnResult;
        try {
          const turn = await runTurn(
            auth,
            a,
            {
              workspaceId,
              focus: body.focus ?? null,
              pair: { connectionId: model.connectionId, model: model.model },
              messages: body.messages,
              draft,
            },
            progress,
          );
          result = turn.result;
          app.log.info(
            {
              turnId,
              workspaceId,
              outcome: result.error?.code ?? 'ok',
              check: result.check?.status,
              checks: turn.checks,
            },
            'builder turn done',
          );
        } catch (err) {
          const code: AiErrorCode | string =
            err instanceof AiError || err instanceof InboxError ? err.code : 'internal';
          // the error's name only: a message could quote a bot's text
          app.log.error(
            { turnId, workspaceId, code, error: err instanceof Error ? err.name : 'unknown' },
            'builder turn failed',
          );
          result = { error: { code }, draft, preview: null };
        } finally {
          clearInterval(renew);
          await release();
        }
        await saved;
        await save({ ...base, status: 'done', result }, TURN_KEPT_S);
      };
      run().catch(() => app.log.error({ turnId, workspaceId }, 'builder turn not stored'));
      return reply.code(202).send({ turnId });
    }),
  );

  app.get(
    '/bot-builder/turns/:id',
    authed(async (req, _reply, auth) => {
      const raw = await redis.get(turnKey(idParam(req)));
      const turn = raw ? (withDepartmentNames(JSON.parse(raw)) as StoredTurn) : null;
      // the person who started it, and only while they may still use the builder there
      if (!turn || turn.userId !== auth.actor.id) throw new InboxError(404, 'not_found');
      requireBuilder(actorOf(auth), turn.workspaceId ?? turn.companyId);
      return turn.status === 'done'
        ? { status: 'done', result: turn.result }
        : { status: 'running', progress: turn.progress ?? [] };
    }),
  );

  app.post(
    '/bot-builder/apply',
    { bodyLimit: BODY_LIMIT },
    authed(async (req, _reply, auth) => {
      const body = parse(applyBody, req.body);
      return scoped(auth, async (tx) => {
        const applied = await applyDraft(tx, actorOf(auth), body.workspaceId, body.draft);
        const flows = body.draft.items.flatMap((i) =>
          i.kind === 'flow' && i.patch.flow ? [i.id] : [],
        );
        await assertWorkerReads(tx, redis, flows);
        return applied;
      });
    }),
  );

  app.post(
    '/bot-builder/applies/:id/undo',
    authed(async (req, _reply, auth) => {
      const { items, dropped } = await scoped(auth, async (tx) => {
        const undone = await undoApply(tx, actorOf(auth), idParam(req));
        const flows = undone.items.flatMap((i) => (i.kind === 'flow' ? [i.id] : []));
        await assertWorkerReads(tx, redis, flows);
        return undone;
      });
      return { items, dropped };
    }),
  );
}
