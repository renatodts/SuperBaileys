import { randomUUID } from 'node:crypto';
import {
  type AiClient,
  type CallUsage,
  type Connection,
  type LoopInput,
  type LoopLimits,
  type LoopResult,
  runToolLoop,
  type ToolRun,
} from '@superbaileys/ai';
import {
  type AiPromptMessage,
  type AiToolSpec,
  BUILDER_FOLLOW_UP,
  BUILDER_ITEMS_MAX,
  BUILDER_TOOLS,
  type BuilderCatalog,
  type BuilderDraft,
  type BuilderFocus,
  type BuilderPreview,
  builderMessages,
  builderPreview,
  builderPrompt,
  builderView,
  claimsProposal,
  clip,
  DELEGATE_TOOL,
  fixNotice,
  itemForModel,
  keepsHeld,
  mergeProposal,
  ownPart,
  type Part,
  promisesChange,
  REVIEW_TOOLS,
  type ReviewPoints,
  readParts,
  readQuestion,
  readVerdict,
  reviewMessages,
  reviewPoints,
  storedAlias,
  type Verdict,
  writerNotice,
  writerPrompt,
} from '@superbaileys/bot-engine';
import { freshDraft, MESSAGE_MAX, type TestMessage } from '@superbaileys/db';

// One turn of the bot builder (50-bot-builder AD-065, 104-builder-review AD-130): the builder
// proposes, a reader that never saw its reasoning checks, the builder corrects, a fixed number of
// times. All of them share one clock and one count of tokens, and none stores anything.

/** One model call: a whole bot is a long answer. */
export const BUILDER_CALL_MS = 150_000;
/** Building alone; checks and corrections come after it, inside `TURN_MS`. */
export const BUILDER_LIMITS: LoopLimits = { modelCalls: 10, toolCalls: 12, deadlineMs: 300_000 };
export const TURN_MS = 480_000;
export const BUILDER_TOKENS_PER_TURN = 200_000;
export const BUILDER_MAX_TOKENS = 8000;

/** What each agent ends its work with: offered until its last call. */
const CLOSING = ['propose', 'ask', 'verdict'];
/** A guess of the tokens of a text, on the safe side. */
const tokensOf = (text: string) => Math.ceil(text.length / 3);

const CHECKS_MAX = 3;
const CHECK_TOKENS = 80_000;
const CHECK_LIMITS: LoopLimits = { modelCalls: 3, toolCalls: 4, deadlineMs: 120_000 };
const FIX_LIMITS: LoopLimits = { modelCalls: 4, toolCalls: 6, deadlineMs: 240_000 };
/** With less than this left, another agent has no time to answer. */
const AGENT_MIN_MS = 30_000;
const WRITER_TOKENS = 60_000;
const WRITER_LIMITS: LoopLimits = { modelCalls: 4, toolCalls: 4, deadlineMs: 120_000 };
/** What the writers leave the builder to join their parts in a flow. */
const JOIN_MS = 90_000;

export interface BuilderFailure {
  code: string;
  status?: number;
  message?: string;
}
export interface BuilderCheck {
  /**
   * `ok`: everything asked is there; `open`: something is left to see; `unconfirmed`: the last
   * change could not be checked, the points are of the check before it; `skipped`: not checked.
   */
  status: 'ok' | 'open' | 'unconfirmed' | 'skipped';
  requests: Verdict['requests'];
}
export interface BuilderTurnResult {
  reply?: string;
  /** Set when the reply is ours and not the model's: the panel has its own text for it. */
  replyCode?: 'no_proposal' | 'ready' | 'agents_only';
  choices?: string[];
  error?: BuilderFailure;
  /** Only for a turn that made a proposal. */
  check?: BuilderCheck;
  /** The draft the panel keeps; the previous one when this turn made none. */
  draft: BuilderDraft;
  preview: BuilderPreview | null;
}

/** What the turn is doing, in order; the last one is under way. */
export interface BuilderProgress {
  code: 'working' | 'writing' | 'joining' | 'checking' | 'fixing' | 'rechecking';
  count?: number;
}

export interface TurnInput {
  workspaceId: string;
  focus: BuilderFocus | null;
  pair: { connectionId: string; model: string };
  messages: TestMessage[];
  draft: BuilderDraft;
}
export interface TurnDeps {
  client: AiClient;
  conn: Connection;
  cat: BuilderCatalog;
  /** What "Apply" would refuse, in words for the model; null when it would work. */
  trial: (draft: BuilderDraft) => Promise<string | null>;
  /** The code of a monthly budget that is spent. */
  budget: () => Promise<string | null>;
  record: (usage: CallUsage) => Promise<void>;
  progress: (steps: BuilderProgress[]) => void;
  /** A check that broke for a reason of ours: the turn goes on without it. */
  failed: (err: unknown) => void;
}

/** What the model said, or that the proposal is ready when it said nothing. */
const said = (text: string): Pick<BuilderTurnResult, 'reply' | 'replyCode'> =>
  text
    ? { reply: clip(text, MESSAGE_MAX) }
    : { reply: 'A proposta está pronta.', replyCode: 'ready' };
const NO_PROPOSAL = {
  reply:
    'Não consegui montar uma proposta válida. Explique de outro jeito ou peça uma parte de cada vez.',
  replyCode: 'no_proposal',
} as const;

/** The AI agents were written and the flow that joins them was not. */
const AGENTS_ONLY = {
  reply:
    'Escrevi os agentes de IA, mas não consegui montar o fluxo que junta eles. Peça o fluxo de novo.',
  replyCode: 'agents_only',
} as const;
const NO_FLOW_POINT = 'O fluxo que junta os agentes de IA não foi montado.';

/** One count of tokens for every agent of the turn, with a share for a group of them. */
class Tokens {
  spent = 0;
  private held = 0;
  private waiting: (() => void)[] = [];
  constructor(
    private readonly max: number,
    private readonly all?: Tokens,
  ) {}
  /** Keeps room for a call that is about to start, beside the ones still running. */
  private take(n: number): boolean {
    if (this.spent + this.held + n > this.max) return false;
    if (this.all && !this.all.take(n)) return false;
    this.held += n;
    return true;
  }
  /** `take`, waiting for the calls under way: most of what they hold comes back unspent. */
  async hold(n: number): Promise<boolean> {
    while (!this.take(n)) {
      if (this.held === 0 || this.spent + n > this.max) return false;
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    }
    return true;
  }
  release(n: number): void {
    this.held -= n;
    this.all?.release(n);
    for (const wake of this.waiting.splice(0)) wake();
  }
  add(n: number): void {
    this.spent += n;
    this.all?.add(n);
  }
  get full(): boolean {
    return this.spent >= this.max;
  }
}

interface Agent {
  messages: AiPromptMessage[];
  tools: AiToolSpec[];
  limits: LoopLimits;
  execute: LoopInput['execute'];
  tokens: Tokens;
  followUp?: LoopInput['followUp'];
}

interface Question {
  text: string;
  choices: string[];
}

const viewItem = (
  view: ReturnType<typeof builderView>,
  draft: BuilderDraft,
  args: string,
): ToolRun => {
  let target = '';
  try {
    target = String((JSON.parse(args) as { target?: unknown }).target ?? '');
  } catch {
    // answered below as an unknown item
  }
  const text = itemForModel(view, draft, target);
  return text === null
    ? { ok: false, content: 'erro: item não existe no catálogo' }
    : { ok: true, content: text };
};
const UNKNOWN_TOOL: ToolRun = { ok: false, content: 'erro: ferramenta desconhecida' };

const previewOf = (cat: BuilderCatalog, draft: BuilderDraft) =>
  draft.items.length > 0 || draft.missing.length > 0 ? builderPreview(cat, draft) : null;

const withOpen = (draft: BuilderDraft, open: string[]): BuilderDraft => {
  const { open: _before, ...rest } = draft;
  return open.length > 0 && draft.items.length > 0 ? { ...rest, open } : rest;
};

/** One turn. Everything it writes is `ai_usage`, through `record`. */
export async function runBuilderTurn(
  t: TurnInput,
  d: TurnDeps,
): Promise<{ result: BuilderTurnResult; checks: number }> {
  const { cat } = d;
  const started = Date.now();
  const left = () => TURN_MS - (Date.now() - started);
  const all = new Tokens(BUILDER_TOKENS_PER_TURN);
  const steps: BuilderProgress[] = [];
  const now = (code: BuilderProgress['code'], count?: number) => {
    steps.push(count === undefined ? { code } : { code, count });
    d.progress([...steps]);
  };

  /** An agent at work: each call starts only with room for its prompt and its longest answer. */
  async function run(g: Agent): Promise<LoopResult> {
    const until = Date.now() + g.limits.deadlineMs;
    let last = tokensOf(g.messages.map((m) => m.content ?? '').join('') + JSON.stringify(g.tools));
    let holding = 0;
    const loop = runToolLoop({
      client: d.client,
      conn: d.conn,
      request: {
        model: t.pair.model,
        messages: g.messages,
        maxTokens: BUILDER_MAX_TOKENS,
        tools: g.tools,
        timeoutMs: BUILDER_CALL_MS,
      },
      limits: { ...g.limits, deadlineMs: Math.max(0, Math.min(g.limits.deadlineMs, left())) },
      isFinal: () => false,
      closes: (name) => CLOSING.includes(name),
      execute: async (call) => {
        const r = await g.execute(call);
        last += tokensOf(r.content);
        return r;
      },
      followUpMs: BUILDER_CALL_MS,
      ...(g.followUp ? { followUp: g.followUp } : {}),
      beforeCall: async () => {
        if (g.tokens.full || all.full) return 'builder_limit';
        const spent = await d.budget();
        if (spent) return spent;
        const need = last + BUILDER_MAX_TOKENS;
        if (!(await g.tokens.hold(need))) return 'builder_limit';
        holding = need;
        // it may have waited for the others past its own time
        return Date.now() > until ? 'builder_limit' : null;
      },
      onCall: async (u) => {
        const used = u.promptTokens + u.completionTokens;
        g.tokens.release(holding);
        holding = 0;
        g.tokens.add(used);
        last = Math.max(last, used);
        await d.record(u);
      },
    });
    // a call that ended in no usual way gives its room back, or the others would wait for it
    return loop.finally(() => g.tokens.release(holding));
  }

  const fresh = freshDraft(cat, t.draft);
  const notes = fresh.dropped.map(
    (n) =>
      `"${clip(n, 60)}" mudou na conta depois da proposta e saiu dela. Se ainda fizer sentido, proponha de novo sobre o conteúdo atual.`,
  );
  const trial = async (draft: BuilderDraft) => (draft.items.length > 0 ? d.trial(draft) : null);

  /** The parts of a big request, each by a writer of its own; what the builder reads after. */
  async function write(
    base: BuilderDraft,
    parts: Part[],
    ms: number,
    join: (draft: BuilderDraft, target: string) => Promise<string | null>,
  ): Promise<string> {
    const view = builderView(cat, t.focus, base);
    const tokens = new Tokens(WRITER_TOKENS, all);
    // joined one at a time: a refused part never spoils the trial of the others
    let queue: Promise<unknown> = Promise.resolve();
    const one = async (part: Part): Promise<string> => {
      let why = 'não terminou';
      let wrote: BuilderDraft | null = null;
      await run({
        messages: [
          ...builderMessages(writerPrompt(view, t.focus, base), t.messages),
          { role: 'user', content: writerNotice(part, parts) },
        ],
        tools: BUILDER_TOOLS.filter((x) => x.name !== 'ask'),
        limits: { ...WRITER_LIMITS, deadlineMs: ms },
        tokens,
        execute: async ({ function: { name, arguments: args } }) => {
          if (name === 'view_item') return viewItem(view, base, args);
          if (name !== 'propose') return UNKNOWN_TOOL;
          const own = ownPart(args, part.target);
          const merged = own
            ? mergeProposal(view, base, own, { newId: randomUUID, pair: t.pair })
            : { ok: false as const, errors: [`envie o agente ${part.target} em "agents"`] };
          if (!merged.ok) {
            why = merged.errors.join('; ');
            return { ok: false, content: `erro: ${why}` };
          }
          const mine = queue.then(() => join(merged.draft, part.target));
          queue = mine.catch(() => undefined);
          const refusal = await mine;
          if (refusal) {
            why = refusal;
            return { ok: false, content: `erro: ${refusal}. Corrija com outro "propose".` };
          }
          wrote = merged.draft;
          return { ok: true, content: 'ok', stopLast: true };
        },
        // one that breaks costs its own part, never the turn nor what the others wrote
      }).catch(d.failed);
      return `${part.target}: ${wrote ? 'escrito, já está na proposta' : `não foi escrito (${why}); escreva você`}`;
    };
    return (await Promise.all(parts.map(one))).join('\n');
  }

  /** The builder at work on a draft: the whole request, or a correction of what it proposed. */
  async function build(start: BuilderDraft, messages: AiPromptMessage[], fixing: boolean) {
    const began = Date.now();
    const view = builderView(cat, t.focus, start);
    const s = {
      /** The last draft that passed the trial: what the person gets. */
      valid: start,
      /** The draft being built, not tried yet when it differs from `valid`. */
      working: start,
      question: null as Question | null,
      proposed: false,
      /** The last `propose` was refused: the model's own words may claim a proposal there is not. */
      refused: false,
      /** At the follow-up, a `propose` was already refused or waiting for its other parts. */
      unfinished: false,
      delegated: false,
      joined: false,
    };
    const delegate = async (args: string): Promise<ToolRun> => {
      if (s.delegated) return { ok: false, content: 'erro: o pedido já foi dividido uma vez' };
      const parts = readParts(args);
      if (typeof parts === 'string') return { ok: false, content: `erro: ${parts}` };
      const agents = new Set(view.aliases.agents.values());
      const lost = parts.find(
        (p) => !/^new:[a-z0-9_-]{1,40}$/i.test(p.target) && !agents.has(p.target.toUpperCase()),
      );
      if (lost) {
        return { ok: false, content: `erro: o agente ${clip(lost.target, 60)} não existe` };
      }
      const ms = Math.min(
        WRITER_LIMITS.deadlineMs,
        BUILDER_LIMITS.deadlineMs - (Date.now() - began) - JOIN_MS,
      );
      if (ms < AGENT_MIN_MS) return { ok: false, content: 'erro: sem tempo para dividir' };
      s.delegated = true;
      now('writing', parts.length);
      /** Parts of an unfinished `propose` wait in `working`; the agents are kept without them. */
      const pending = s.working !== s.valid;
      // a draft that was already refused is no fault of the agent that joins it
      const stale = (await trial(s.valid)) !== null;
      const isOf = (i: BuilderDraft['items'][number], target: string) =>
        i.kind === 'agent' &&
        (i.isNew
          ? i.alias === target.toLowerCase()
          : storedAlias(view, i) === target.toUpperCase());
      const place = (i: BuilderDraft['items'][number]) => parts.findIndex((p) => isOf(i, p.target));
      const content = await write(s.working, parts, ms, async (draft, target) => {
        const item = draft.items.find((i) => isOf(i, target));
        if (!item) return 'nada foi escrito';
        // in the order they were asked for, whoever finishes first
        const plus = (to: BuilderDraft): BuilderDraft => ({
          ...to,
          items: [...to.items.filter((i) => i.id !== item.id), item].sort(
            (x, y) => place(x) - place(y),
          ),
        });
        const working = plus(s.working);
        if (working.items.length > BUILDER_ITEMS_MAX) {
          return `a proposta já tem ${BUILDER_ITEMS_MAX} itens`;
        }
        const valid = pending ? plus(s.valid) : working;
        const refusal = stale ? null : await trial(valid);
        if (refusal) return refusal;
        s.working = working;
        s.valid = valid;
        s.joined = true;
        return null;
      });
      now('joining');
      return { ok: true, content: `${content}\nAgora monte o fluxo com "propose".` };
    };
    const execute = async (call: {
      function: { name: string; arguments: string };
    }): Promise<ToolRun> => {
      const { name, arguments: args } = call.function;
      if (name === 'view_item') return viewItem(view, s.working, args);
      if (name === 'ask') {
        s.question = readQuestion(args);
        return s.question
          ? { ok: true, content: 'ok', stopLast: true }
          : { ok: false, content: 'erro: envie "question" e de 2 a 6 "options"' };
      }
      if (name === 'delegate' && !fixing) return delegate(args);
      if (name !== 'propose') return UNKNOWN_TOOL;
      const merged = mergeProposal(view, s.working, args, { newId: randomUUID, pair: t.pair });
      s.refused = !merged.ok;
      if (!merged.ok) {
        return {
          ok: false,
          content: `erro: nada foi guardado deste envio. ${merged.errors.join('; ')}`,
        };
      }
      s.working = merged.draft;
      if (merged.more) return { ok: true, content: 'guardado; envie o restante com "propose"' };
      const refusal = await trial(s.working);
      if (refusal) {
        s.refused = true;
        return {
          ok: false,
          content: `erro: guardei o envio, mas a proposta não pode ser aplicada assim: ${refusal}. Corrija só isso com outro "propose".`,
        };
      }
      s.valid = s.working;
      s.proposed = true;
      return { ok: true, content: 'ok', stopLast: true };
    };
    const loop = await run({
      messages,
      tools: fixing ? BUILDER_TOOLS : [...BUILDER_TOOLS, DELEGATE_TOOL],
      limits: fixing ? FIX_LIMITS : BUILDER_LIMITS,
      tokens: fixing ? checking : all,
      execute,
      // text alone changes nothing here: ask once to propose, ask or confirm (AD-071)
      ...(fixing
        ? {}
        : {
            followUp: () => {
              if (s.proposed || s.question) return null;
              s.unfinished = s.refused || s.working !== s.valid;
              return BUILDER_FOLLOW_UP;
            },
          }),
    }).catch((err: unknown): LoopResult => {
      if (fixing || s.valid === start) throw err;
      // what was already written stays beside the error
      d.failed(err);
      return { kind: 'error', code: 'internal', messages: [], tools: [], calls: 0, tokens: 0 };
    });
    const failed = loop.kind === 'error' && !(loop.held && !fixing);
    if (!failed && s.working !== s.valid && (await trial(s.working)) === null) {
      // parts sent with `more` and never closed: try them as they are (criterion 9)
      s.valid = s.working;
      s.proposed = true;
    }
    return { ...s, loop };
  }

  const checking = new Tokens(CHECK_TOKENS, all);

  /** The reader's verdict; null when it failed, said nothing usable or had no room. */
  async function check(draft: BuilderDraft, earlier: string[]): Promise<Verdict | null> {
    if (left() < AGENT_MIN_MS) return null;
    const view = builderView(cat, t.focus, draft);
    let verdict: Verdict | null = null;
    await run({
      messages: reviewMessages(view, t.focus, draft, t.messages, earlier),
      tools: REVIEW_TOOLS,
      limits: CHECK_LIMITS,
      tokens: checking,
      execute: async ({ function: { name, arguments: args } }) => {
        if (name === 'view_item') return viewItem(view, draft, args);
        if (name !== 'verdict') return UNKNOWN_TOOL;
        const read = readVerdict(args);
        verdict = read ?? verdict;
        return read
          ? { ok: true, content: 'ok', stopLast: true }
          : { ok: false, content: 'erro: envie "requests" e "problems" completos' };
      },
    });
    return verdict;
  }

  /** Check, correct, check again (criteria 3, 5). */
  async function review(first: BuilderDraft) {
    /** A proposal that is ready is never lost to a check that broke. */
    const broke = (err: unknown) => {
      d.failed(err);
      return null;
    };
    type Checked = { draft: BuilderDraft; verdict: Verdict; points: ReviewPoints };
    let best: Checked | null = null;
    let next = first;
    let checks = 0;
    const end = (draft: BuilderDraft, check: BuilderCheck, question: Question | null = null) => ({
      draft: withOpen(draft, best ? best.points.open : (first.open ?? [])),
      check,
      question,
      checks,
      corrected: draft !== first,
    });
    const settled = (b: Checked, question: Question | null = null) => {
      const clean =
        b.points.serious + b.points.minor === 0 &&
        b.draft.missing.length === 0 &&
        b.verdict.requests.every((r) => r.state === 'done');
      return end(
        b.draft,
        { status: clean ? 'ok' : 'open', requests: b.verdict.requests },
        question,
      );
    };
    for (;;) {
      now(checks === 0 ? 'checking' : 'rechecking');
      const verdict = await check(next, best?.points.toFix ?? first.open ?? []).catch(broke);
      if (!verdict) {
        // "unconfirmed" sends the person to the points of the check before: only when there are any
        const before = (best ? best.points.open : (first.open ?? [])).length > 0;
        return end(next, { status: before ? 'unconfirmed' : 'skipped', requests: [] });
      }
      checks += 1;
      const points = reviewPoints(builderView(cat, t.focus, next), next, verdict);
      const better: boolean =
        !best ||
        points.serious < best.points.serious ||
        (points.serious === best.points.serious && points.minor <= best.points.minor);
      const kept: Checked = better || !best ? { draft: next, verdict, points } : best;
      best = kept;
      const found = kept.points.toFix.length;
      if (found === 0 || checks === CHECKS_MAX || left() < AGENT_MIN_MS) return settled(kept);
      now('fixing', found);
      // the points of this check only: one the reader cleared must not be corrected again
      const base = withOpen(kept.draft, []);
      const fix = await build(
        base,
        [
          ...builderMessages(
            builderPrompt(builderView(cat, t.focus, base), t.focus, base),
            t.messages,
          ),
          { role: 'user', content: fixNotice(kept.points.toFix) },
        ],
        true,
      ).catch(broke);
      if (fix?.question) return settled(kept, fix.question);
      if (!fix?.proposed) return settled(kept);
      next = fix.valid;
    }
  }

  now('working');
  const stale = await trial(fresh.draft);
  if (stale) notes.push(`A proposta atual não pode ser aplicada como está: ${stale}. Corrija.`);
  const b = await build(
    fresh.draft,
    builderMessages(
      builderPrompt(builderView(cat, t.focus, fresh.draft), t.focus, fresh.draft, notes),
      t.messages,
    ),
    false,
  );
  const { loop, valid } = b;

  let checks = 0;
  const done = (
    r: Pick<BuilderTurnResult, 'reply' | 'replyCode' | 'choices' | 'error' | 'check'>,
    draft = withOpen(valid, valid.open ?? []),
  ) => ({ result: { ...r, draft, preview: previewOf(cat, draft) }, checks });
  const failure = (): BuilderFailure | null => {
    if (loop.kind !== 'error') return null;
    // the loop's own limits answer `ai_timeout` with no provider error behind it
    if (!loop.error) return { code: loop.code === 'ai_timeout' ? 'builder_limit' : loop.code };
    const { ok: _ok, ...rest } = loop.error.toJSON();
    return rest;
  };
  const held = loop.kind === 'stopped' ? undefined : loop.held?.text.trim();
  const last = loop.kind === 'answer' ? loop.answer.text.trim() : '';
  const error = failure();
  if (error && !held) {
    const made = b.proposed || b.joined;
    return done(made ? { error, check: { status: 'skipped', requests: [] } } : { error });
  }
  if (b.question) return done({ reply: b.question.text, choices: b.question.choices });
  /** The model kept its first text, or the follow-up failed. */
  const kept = held !== undefined && (keepsHeld(last) || last === held);
  if (b.proposed || b.joined) {
    // after a refusal, or from before the proposal, only the summary of what was kept is true
    const own = b.refused || kept ? '' : last;
    if (valid.items.length === 0) return done(said(own || valid.summary));
    const r = await review(valid);
    checks = r.checks;
    if (r.question) {
      return done({ reply: r.question.text, choices: r.question.choices, check: r.check }, r.draft);
    }
    const flowless = !b.proposed && (b.refused || b.working !== valid) && !r.corrected;
    if (flowless && r.check.status !== 'ok') {
      const open = r.draft.open ?? [NO_FLOW_POINT];
      return done({ ...AGENTS_ONLY, check: r.check }, withOpen(r.draft, open));
    }
    return done({ ...said((r.corrected ? '' : own) || r.draft.summary), check: r.check }, r.draft);
  }
  // nothing was asked of the builder: the person gets the answer as first written
  if (held && !b.unfinished && !promisesChange(held)) {
    return done({ reply: clip(held, MESSAGE_MAX) });
  }
  if (error) return done({ error });
  if (b.refused || b.working !== valid) return done(NO_PROPOSAL);
  if (kept && valid.items.length === 0 && claimsProposal(held)) return done(NO_PROPOSAL);
  return done(said((kept ? held : last) || valid.summary));
}
