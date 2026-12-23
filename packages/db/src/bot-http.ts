import {
  buildRequest,
  HTTP_CALLS_PER_RUN,
  type HttpRequest,
  type HttpStep,
  httpSiteOf,
  httpStepOf,
  httpTurn,
  type RunContext,
  type RunState,
  readSaves,
  requestValue,
} from '@superbaileys/bot-engine';
import { and, eq } from 'drizzle-orm';
import {
  applyTurn,
  type BotEvent,
  type BotOutcome,
  changedOf,
  endRun,
  event,
  flowOfRun,
  lockConversation,
  none,
  resumeRun,
} from './bot.js';
import { type AiTurnRef, counterpartOf, loadTurn } from './bot-ai.js';
import type { Db, Tx } from './client.js';
import { type OpenCredential, openCredential } from './http-credentials.js';
import { botAgents, botRuns, httpCredentials } from './schema.js';
import { withTenant } from './tenant.js';
import { type AuthCipher, AuthKeyUnreadableError } from './wa-crypto.js';

// The "HTTP request" turn (51-http-integrations S2). The worker's `bot-http` job calls
// `prepareHttpTurn`, then the other system outside any transaction, then `applyHttpTurn`, which
// goes on only if the run is still where the job found it (criteria 10, 13, 15-18).

/** Failures in words, for the attendant's summary and the history; the web shows the same. */
export const HTTP_ERROR_TEXT: Record<string, string> = {
  blocked_url: 'O endereço não é permitido.',
  http_address: 'Faltou um valor no endereço.',
  http_redirect: 'O sistema respondeu com um redirecionamento.',
  http_timeout: 'O sistema não respondeu a tempo.',
  http_too_large: 'A resposta é grande demais.',
  http_unreachable: 'Não foi possível conectar ao sistema.',
  http_limit: 'O fluxo já fez requisições demais.',
  http_rate: 'Muitas requisições em pouco tempo.',
  http_unknown: 'Não foi possível confirmar se a requisição foi feita.',
  credential_missing: 'A credencial não existe mais.',
  credential_host: 'A credencial é de outro sistema.',
  credential_unreadable: 'A credencial não pode ser lida.',
};

/** The status the other system answered, or the failure, in words. */
export const httpFailureText = (code: string | undefined, status: number | undefined): string =>
  code
    ? (HTTP_ERROR_TEXT[code] ?? 'A requisição falhou.')
    : status !== undefined
      ? `O sistema respondeu ${status}.`
      : 'A requisição falhou.';

export type PreparedCall =
  | { ok: true; request: HttpRequest; auth: OpenCredential | null; site: string }
  | { ok: false; code: string; site: string };

/** A step as the request to send, with its credential, or why none may leave (criteria 11, 13). */
export async function buildHttpCall(
  tx: Tx,
  cipher: AuthCipher,
  companyId: string,
  step: HttpStep,
  ctx: RunContext,
  vars: Record<string, string>,
): Promise<PreparedCall> {
  const site = httpSiteOf(step.url) ?? '';
  const refuse = (code: string): PreparedCall => ({ ok: false, code, site });
  const request = buildRequest(step, requestValue(ctx, vars));
  if (!request) return refuse('http_address');
  if (!step.credentialId) return { ok: true, request, auth: null, site };
  // by company, not only by tenant: a master's scope may hold several companies
  const [row] = await tx
    .select()
    .from(httpCredentials)
    .where(
      and(eq(httpCredentials.id, step.credentialId), eq(httpCredentials.companyId, companyId)),
    );
  if (!row) return refuse('credential_missing');
  if (row.host !== site) return refuse('credential_host');
  try {
    return { ok: true, request, auth: openCredential(cipher, row), site };
  } catch (err) {
    if (err instanceof AuthKeyUnreadableError) return refuse('credential_unreadable');
    throw err;
  }
}

export type HttpTurnRef = AiTurnRef;

export type PreparedHttp =
  | { kind: 'skip' }
  | { kind: 'done'; outcome: BotOutcome }
  | { kind: 'refused'; stepId: string; code: string }
  | {
      kind: 'call';
      stepId: string;
      request: HttpRequest;
      auth: OpenCredential | null;
    };

const ctxOf = (r: HttpTurnRef) => ({ agencyId: r.agencyId, companyIds: [r.companyId] });

/**
 * Reads what the call needs and records it in the run before it leaves (criterion 16): a retried
 * job that finds the record sends a GET again, anything else never. `retried` also recovers a
 * turn stored by an earlier attempt that died before queueing what it owed.
 */
export async function prepareHttpTurn(
  appDb: Db,
  cipher: AuthCipher,
  ref: HttpTurnRef,
  options: { retried?: boolean } = {},
): Promise<PreparedHttp> {
  return withTenant(appDb, ctxOf(ref), async (tx): Promise<PreparedHttp> => {
    const loaded = await loadTurn(tx, ref);
    if (!loaded) {
      if (!options.retried) return { kind: 'skip' };
      const outcome = await resumeRun(tx, ref);
      return outcome ? { kind: 'done', outcome } : { kind: 'skip' };
    }
    const { c, run } = loaded;
    const ended = async (reason: 'agent_off' | 'flow_changed' | 'loop'): Promise<PreparedHttp> => {
      await endRun(tx, c, run, reason);
      return { kind: 'done', outcome: { ...none(), changed: changedOf(c) } };
    };
    const who = await counterpartOf(tx, c, run);
    if (who.kind === 'skip') return { kind: 'skip' };
    if (who.kind === 'agent_off') return ended('agent_off');
    const state = run.state as RunState;
    const current = await flowOfRun(tx, run, who.agent);
    const step = current ? httpStepOf(current.flow, state) : null;
    if (!step) return ended('flow_changed');
    const stepId = state.stepId as string;
    if (state.httpSent === run.turn) {
      if (step.method !== 'GET') return { kind: 'refused', stepId, code: 'http_unknown' };
    } else if ((state.httpCalls ?? 0) >= HTTP_CALLS_PER_RUN) {
      return ended('loop');
    }
    const call = await buildHttpCall(tx, cipher, c.companyId, step, who.ctx, state.vars);
    if (!call.ok) return { kind: 'refused', stepId, code: call.code };
    if (state.httpSent !== run.turn) {
      const next: RunState = {
        ...state,
        httpSent: run.turn,
        httpCalls: (state.httpCalls ?? 0) + 1,
        httpSite: call.site,
      };
      await tx.update(botRuns).set({ state: next }).where(eq(botRuns.id, run.id));
    }
    return { kind: 'call', stepId, request: call.request, auth: call.auth };
  });
}

export interface HttpResult {
  ok: boolean;
  status?: number | undefined;
  code?: string | undefined;
  /** The answer's body, already masked of the credential. */
  text: string;
}

/**
 * The history event of a call whose result is discarded (criterion 18): the request left, so the
 * conversation says so even when a person took over or the run ended meanwhile. Once per turn.
 */
async function logDiscarded(tx: Tx, ref: HttpTurnRef, result: HttpResult): Promise<BotOutcome> {
  const c = await lockConversation(tx, ref.conversationId);
  if (!c) return none();
  const [run] = await tx
    .select()
    .from(botRuns)
    .where(and(eq(botRuns.id, ref.runId), eq(botRuns.conversationId, c.id)))
    .for('update');
  const state = run?.state as RunState | undefined;
  // not recorded: no request left; past this turn or written already: the event is there
  if (!run || !state || run.turn !== ref.turn) return none();
  if (state.httpSent !== ref.turn || state.httpLogged === ref.turn) return none();
  const [flow] = state.flowId
    ? await tx
        .select({ name: botAgents.name })
        .from(botAgents)
        .where(eq(botAgents.id, state.flowId))
    : [];
  await event(tx, c, callEvent(flow?.name ?? run.agentName, state.httpSite ?? '', result));
  await tx
    .update(botRuns)
    .set({ state: { ...state, httpLogged: ref.turn } })
    .where(eq(botRuns.id, run.id));
  return { ...none(), changed: changedOf(c) };
}

const callEvent = (agentName: string, site: string, r: HttpResult): BotEvent => ({
  event: 'bot_http',
  agentName,
  site,
  ...(r.code ? { error: httpFailureText(r.code, r.status) } : { status: r.status ?? 0 }),
});

/**
 * Applies a call's result in one transaction that locks the conversation and re-checks the owner,
 * the run, the turn, the step and the switches (criterion 15): anything changed discards it.
 */
export async function applyHttpTurn(
  appDb: Db,
  ref: HttpTurnRef,
  stepId: string,
  result: HttpResult,
): Promise<BotOutcome> {
  return withTenant(appDb, ctxOf(ref), async (tx) => {
    const loaded = await loadTurn(tx, ref);
    if (!loaded) return logDiscarded(tx, ref, result);
    const { c, run } = loaded;
    const state = run.state as RunState;
    if (state.stepId !== stepId) return logDiscarded(tx, ref, result);
    const who = await counterpartOf(tx, c, run);
    if (who.kind === 'skip') return logDiscarded(tx, ref, result);
    const current = who.kind === 'ok' ? await flowOfRun(tx, run, who.agent) : null;
    const step = current ? httpStepOf(current.flow, state) : null;
    if (who.kind === 'agent_off' || !current || !step) {
      await logDiscarded(tx, ref, result);
      await endRun(tx, c, run, who.kind === 'agent_off' ? 'agent_off' : 'flow_changed', {
        state: { ...state, httpLogged: ref.turn },
      });
      return { ...none(), changed: changedOf(c) };
    }
    await event(tx, c, callEvent(current.name, httpSiteOf(step.url) ?? '', result));
    // a turn that ends the run keeps its number: a late repeat must not write the event again
    state.httpLogged = ref.turn;
    const turn = httpTurn(
      current.flow,
      state,
      { ok: result.ok, vars: readSaves(result.text, step.save) },
      who.ctx,
    );
    if (turn.end?.reason === 'http_error') {
      turn.state.answers.push({
        question: 'Erro da requisição HTTP',
        answer: httpFailureText(result.code, result.status),
      });
    }
    return applyTurn(tx, {
      c,
      run,
      agent: who.agent,
      contact: who.contact,
      ...(who.group ? { group: who.group } : {}),
      result: turn,
      inputId: null,
      ctx: who.ctx,
      flowName: current.name,
    });
  });
}
