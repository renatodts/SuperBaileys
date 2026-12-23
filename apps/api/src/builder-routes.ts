import { randomUUID } from 'node:crypto';
import { AiError, type AiErrorCode, runToolLoop, type ToolRun } from '@superbaileys/ai';
import {
  BUILDER_FOLLOW_UP,
  BUILDER_TOOLS,
  type BuilderDraft,
  type BuilderFocus,
  type BuilderPreview,
  builderDraftSchema,
  builderMessages,
  builderPreview,
  builderPrompt,
  builderView,
  claimsProposal,
  clip,
  emptyDraft,
  itemForModel,
  keepsHeld,
  mergeProposal,
  promisesChange,
  readQuestion,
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
  freshDraft,
  InboxError,
  lastApply,
  MESSAGE_MAX,
  recordUsage,
  refusalForModel,
  requireBuilder,
  type TestMessage,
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
import { assertWorkerReads } from './flow-guard.js';
import type { Auth } from './session.js';

// The bot builder (50-bot-builder, AD-065). A message starts a turn that runs apart from the
// request and is polled (door 2); it only reads, and tries a proposal in a rolled-back savepoint.
// "Aplicar" is the one route that stores. Logs carry ids and codes, never texts.

export const BUILDER_PER_MINUTE = 10;
export const BUILDER_IN_FLIGHT = 2;
/** One model call: a whole bot is a long answer. */
export const BUILDER_CALL_MS = 150_000;
export const BUILDER_LIMITS = { modelCalls: 10, toolCalls: 12, deadlineMs: 300_000 };
export const BUILDER_TOKENS_PER_TURN = 200_000;
export const BUILDER_MAX_TOKENS = 8000;
/** A running turn's key: gone 30 s after its process stops renewing it (criterion 5). */
export const TURN_ALIVE_S = 30;
const TURN_RENEW_MS = 10_000;
const TURN_KEPT_S = 15 * 60;
const BODY_LIMIT = 4 * 1024 * 1024;

/** What the model said, or that the proposal is ready when it said nothing. */
const said = (text: string): Pick<BuilderTurnResult, 'reply' | 'replyCode'> =>
  text
    ? { reply: clip(text, MESSAGE_MAX) }
    : { reply: 'A proposta está pronta.', replyCode: 'ready' };
const NO_PROPOSAL =
  'Não consegui montar uma proposta válida. Explique de outro jeito ou peça uma parte de cada vez.';

export interface BuilderFailure {
  code: string;
  status?: number;
  message?: string;
}
export interface BuilderTurnResult {
  reply?: string;
  /** Set when the reply is ours and not the model's: the panel has its own text for it. */
  replyCode?: 'no_proposal' | 'ready';
  choices?: string[];
  error?: BuilderFailure;
  /** The draft the panel keeps; the previous one when this turn made none. */
  draft: BuilderDraft;
  preview: BuilderPreview | null;
}
interface StoredTurn {
  userId: string;
  companyId: string;
  status: 'running' | 'done';
  result?: BuilderTurnResult;
}

const uuid = z.string().uuid();
const query = z.object({ companyId: uuid });
const focus = z.object({ kind: z.enum(['flow', 'agent']), id: uuid }).strict();
const messageBody = z
  .object({
    companyId: uuid,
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
const applyBody = z.object({ companyId: uuid, draft: builderDraftSchema }).strict();

const turnKey = (id: string) => `builder:turn:${id}`;

const previewOf = (cat: Parameters<typeof builderPreview>[0], draft: BuilderDraft) =>
  draft.items.length > 0 || draft.missing.length > 0 ? builderPreview(cat, draft) : null;

interface TurnInput {
  a: AiActor;
  companyId: string;
  focus: BuilderFocus | null;
  pair: { connectionId: string; model: string };
  messages: TestMessage[];
  draft: BuilderDraft;
}

export function registerBuilderRoutes(app: FastifyInstance, c: AiRouteContext): void {
  const { authed, scoped, idParam, redis, client } = c;
  const cfg: AiConfig = c.cfg;

  const parse = <T extends z.ZodTypeAny>(schema: T, value: unknown): z.infer<T> => {
    const parsed = schema.safeParse(value ?? {});
    if (!parsed.success) throw new InboxError(400, 'invalid_request');
    return parsed.data;
  };

  const use = (tx: Tx, a: AiActor, companyId: string, connectionId: string) =>
    useConnection(tx, a, cfg, connectionId, { masterOnly: false, companyIds: [companyId] });

  const assertBudget = async (tx: Tx, companyId: string, connectionId: string, budget: number) => {
    await assertWithinBudget(tx, companyId, connectionId, budget);
    await assertBuilderBudget(tx, companyId, connectionId, budget);
  };

  /** One turn: catalog, model, tools. Everything it writes is `ai_usage`. */
  async function runTurn(auth: Auth, t: TurnInput): Promise<BuilderTurnResult> {
    const { a, companyId, pair } = t;
    const { cat, used } = await scoped(auth, async (tx) => ({
      cat: await builderCatalog(tx, a, cfg, companyId),
      used: await use(tx, a, companyId, pair.connectionId),
    }));
    const fresh = freshDraft(cat, t.draft);
    const notes = fresh.dropped.map(
      (n) =>
        `"${clip(n, 60)}" mudou na conta depois da proposta e saiu dela. Se ainda fizer sentido, proponha de novo sobre o conteúdo atual.`,
    );
    /** The last draft that passed the trial: what the person gets. */
    let valid = fresh.draft;
    /** The draft being built, not tried yet when it differs from `valid`. */
    let working = valid;
    const trial = async (draft: BuilderDraft): Promise<string | null> => {
      if (draft.items.length === 0) return null;
      const refusal = await scoped(auth, (tx) => tryDraft(tx, a, companyId, draft));
      return refusal ? refusalForModel(refusal) : null;
    };
    const stale = await trial(valid);
    if (stale) notes.push(`A proposta atual não pode ser aplicada como está: ${stale}. Corrija.`);
    const view = builderView(cat, t.focus, valid);
    const system = builderPrompt(view, t.focus, valid, notes);
    let question: { text: string; choices: string[] } | null = null;
    let proposed = false;
    /** The last `propose` was refused: the model's own words may claim a proposal there is not. */
    let refused = false;
    /** At the follow-up, a `propose` was already refused or waiting for its other parts. */
    let unfinished = false;

    const execute = async (call: {
      function: { name: string; arguments: string };
    }): Promise<ToolRun> => {
      const { name, arguments: args } = call.function;
      if (name === 'view_item') {
        let target = '';
        try {
          target = String((JSON.parse(args) as { target?: unknown }).target ?? '');
        } catch {
          // answered below as an unknown item
        }
        const text = itemForModel(view, working, target);
        return text === null
          ? { ok: false, content: 'erro: item não existe no catálogo' }
          : { ok: true, content: text };
      }
      if (name === 'ask') {
        question = readQuestion(args);
        return question
          ? { ok: true, content: 'ok', stopLast: true }
          : { ok: false, content: 'erro: envie "question" e de 2 a 6 "options"' };
      }
      if (name !== 'propose') return { ok: false, content: 'erro: ferramenta desconhecida' };
      const merged = mergeProposal(view, working, args, { newId: randomUUID, pair });
      refused = !merged.ok;
      if (!merged.ok) {
        return {
          ok: false,
          content: `erro: nada foi guardado deste envio. ${merged.errors.join('; ')}`,
        };
      }
      working = merged.draft;
      if (merged.more) return { ok: true, content: 'guardado; envie o restante com "propose"' };
      const refusal = await trial(working);
      if (refusal) {
        refused = true;
        return {
          ok: false,
          content: `erro: guardei o envio, mas a proposta não pode ser aplicada assim: ${refusal}. Corrija só isso com outro "propose".`,
        };
      }
      valid = working;
      proposed = true;
      return { ok: true, content: 'ok', stopLast: true };
    };

    const loop = await runToolLoop({
      client,
      conn: used.conn,
      request: {
        model: pair.model,
        messages: builderMessages(system, t.messages),
        maxTokens: BUILDER_MAX_TOKENS,
        tools: BUILDER_TOOLS,
        timeoutMs: BUILDER_CALL_MS,
      },
      limits: BUILDER_LIMITS,
      isFinal: () => false,
      execute,
      followUpMs: BUILDER_CALL_MS,
      // text alone changes nothing here: ask once to propose, ask or confirm (AD-071)
      followUp: () => {
        if (proposed || question) return null;
        unfinished = refused || working !== valid;
        return BUILDER_FOLLOW_UP;
      },
      beforeCall: async (tokens) => {
        if (tokens >= BUILDER_TOKENS_PER_TURN) return 'builder_limit';
        try {
          await scoped(auth, (tx) => assertBudget(tx, companyId, pair.connectionId, used.budget));
          return null;
        } catch (err) {
          if (err instanceof InboxError) return err.code;
          throw err;
        }
      },
      onCall: (u) =>
        scoped(auth, (tx) =>
          recordUsage(tx, {
            agencyId: a.agencyId,
            companyId,
            agentId: null,
            connectionId: pair.connectionId,
            source: 'builder',
            model: pair.model,
            ...u,
          }),
        ),
    });

    const done = (r: Pick<BuilderTurnResult, 'reply' | 'replyCode' | 'choices' | 'error'>) => ({
      ...r,
      draft: valid,
      preview: previewOf(cat, valid),
    });
    const failed = (): BuilderTurnResult | null => {
      if (loop.kind !== 'error') return null;
      // the loop's own limits answer `ai_timeout` with no provider error behind it
      if (!loop.error) {
        return done({
          error: { code: loop.code === 'ai_timeout' ? 'builder_limit' : loop.code },
        });
      }
      const { ok: _ok, ...failure } = loop.error.toJSON();
      return done({ error: failure });
    };
    const held = loop.kind === 'stopped' ? undefined : loop.held?.text.trim();
    const last = loop.kind === 'answer' ? loop.answer.text.trim() : '';
    const failure = failed();
    if (failure && !held) return failure;
    if (working !== valid && (await trial(working)) === null) {
      // parts sent with `continua` and never closed: try them as they are (criterion 9)
      valid = working;
      proposed = true;
    }
    const asked = question as { text: string; choices: string[] } | null;
    if (asked) return done({ reply: asked.text, choices: asked.choices });
    /** The model kept its first text, or the follow-up failed. */
    const kept = held !== undefined && (keepsHeld(last) || last === held);
    if (proposed) {
      // after a refusal, or from before the proposal, only the summary of what was kept is true
      const own = refused || kept ? '' : last;
      return done(said(own || valid.summary));
    }
    // nothing was asked of the builder: the person gets the answer as first written
    if (held && !unfinished && !promisesChange(held)) {
      return done({ reply: clip(held, MESSAGE_MAX) });
    }
    if (failure) return failure;
    if (refused || working !== valid) return done({ reply: NO_PROPOSAL, replyCode: 'no_proposal' });
    if (kept && valid.items.length === 0 && claimsProposal(held)) {
      return done({ reply: NO_PROPOSAL, replyCode: 'no_proposal' });
    }
    const text = kept ? held : last;
    return done(said(text || valid.summary));
  }

  app.get(
    '/bot-builder',
    authed(async (req, _reply, auth) => {
      const { companyId } = parse(query, req.query);
      const a = actorOf(auth);
      return scoped(auth, async (tx) => {
        requireBuilder(a, companyId);
        const models = await builderModels(tx, a, cfg, companyId);
        return {
          models,
          suggested: models[0] ?? null,
          lastApply: await lastApply(tx, a, companyId),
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
      const { companyId, model } = body;
      requireBuilder(a, companyId);
      checkTranscript(body.messages);
      try {
        await scoped(auth, async (tx) => {
          const models = await builderModels(tx, a, cfg, companyId);
          if (
            !models.some((m) => m.connectionId === model.connectionId && m.model === model.model)
          ) {
            throw new InboxError(400, 'invalid_model');
          }
          const used = await use(tx, a, companyId, model.connectionId);
          await assertBudget(tx, companyId, model.connectionId, used.budget);
        });
      } catch (err) {
        if (err instanceof AiError) throw new InboxError(400, 'invalid_model');
        throw err;
      }
      if (!(await withinRate(redis, `builder:rate:${companyId}`, BUILDER_PER_MINUTE))) {
        throw new InboxError(429, 'builder_rate_limited');
      }
      const release = await takeSlot(
        redis,
        `builder:slots:${companyId}`,
        BUILDER_IN_FLIGHT,
        BUILDER_LIMITS.deadlineMs + 60_000,
      );
      if (!release) throw new InboxError(429, 'builder_busy');
      const turnId = randomUUID();
      const base = { userId: a.id, companyId };
      const save = (turn: StoredTurn, seconds: number) =>
        redis.set(turnKey(turnId), JSON.stringify(turn), 'EX', seconds);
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
      const run = async () => {
        let result: BuilderTurnResult;
        try {
          result = await runTurn(auth, {
            a,
            companyId,
            focus: body.focus ?? null,
            pair: { connectionId: model.connectionId, model: model.model },
            messages: body.messages,
            draft,
          });
          app.log.info(
            { turnId, companyId, outcome: result.error?.code ?? 'ok' },
            'builder turn done',
          );
        } catch (err) {
          const code: AiErrorCode | string =
            err instanceof AiError || err instanceof InboxError ? err.code : 'internal';
          // the error's name only: a message could quote a bot's text
          app.log.error(
            { turnId, companyId, code, error: err instanceof Error ? err.name : 'unknown' },
            'builder turn failed',
          );
          result = { error: { code }, draft, preview: null };
        } finally {
          clearInterval(renew);
          await release();
        }
        await save({ ...base, status: 'done', result }, TURN_KEPT_S);
      };
      run().catch(() => app.log.error({ turnId, companyId }, 'builder turn not stored'));
      return reply.code(202).send({ turnId });
    }),
  );

  app.get(
    '/bot-builder/turns/:id',
    authed(async (req, _reply, auth) => {
      const raw = await redis.get(turnKey(idParam(req)));
      const turn = raw ? (JSON.parse(raw) as StoredTurn) : null;
      // the person who started it, and only while they may still use the builder there
      if (!turn || turn.userId !== auth.actor.id) throw new InboxError(404, 'not_found');
      requireBuilder(actorOf(auth), turn.companyId);
      return turn.status === 'done'
        ? { status: 'done', result: turn.result }
        : { status: 'running' };
    }),
  );

  app.post(
    '/bot-builder/apply',
    { bodyLimit: BODY_LIMIT },
    authed(async (req, _reply, auth) => {
      const body = parse(applyBody, req.body);
      return scoped(auth, async (tx) => {
        const applied = await applyDraft(tx, actorOf(auth), body.companyId, body.draft);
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
