'use client';

import {
  Bone,
  ChatScroll,
  type ChatScrollHandle,
  Modal,
  SIDE_PANEL_SHEET_MEDIA,
  SidePanel,
  Skeleton,
  skeletonsSettled,
} from '@superbaileys/ui';
import dynamic from 'next/dynamic';
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  type AppliedItem,
  type BuilderFocus,
  type BuilderState,
  builderErrorText,
  type Check,
  checkText,
  choicesActive,
  emptySession,
  greetings,
  hasProposal,
  type Line,
  lastApplyText,
  lost,
  MESSAGE_MAX,
  modelFor,
  noModelText,
  type Preview,
  type PreviewItem,
  type Progress,
  progressText,
  proposalLight,
  readSession,
  resumed,
  type Session,
  sessionKey,
  stepTitle,
  type TurnResult,
  transcript,
  undoQuestion,
  unsavedText,
  withApplied,
  withResult,
  withTurn,
  withUndone,
  writeSession,
} from '../../lib/builder';
import { positionsFor } from '../../lib/canvas';
import { ApiError, api } from '../../lib/client';
import { restoreText } from '../../lib/composer';
import type { Translate } from '../../lib/i18n';
import { type Dropped, proposalField, proposalLines, proposalText } from '../../lib/proposal';
import { AI_CONNECTIONS_HREF } from '../../lib/settings';
import type { Me } from '../../lib/types';
import { useT } from '../i18n';
import { ConfirmButton, MoreMenu } from '../ui';
import { Icon } from '../visual';

// The bot builder's panel, preview and "See on the canvas" (50-bot-builder criteria 1, 5, 10-17, 21).
// Used by the flows list, a flow's page and an AI agent's page.

const loadCanvas = async () => {
  const { FlowCanvas } = await import('./[id]/canvas');
  await skeletonsSettled();
  return FlowCanvas;
};
const FlowCanvas = dynamic(loadCanvas, {
  ssr: false,
  // keeps the board's room while it loads, so a scroll to it lands
  loading: () => (
    <Skeleton>
      <div className="builder-board-wait fe-loading">
        {[72, 110, 90].map((h) => (
          <Bone key={h} w={200} h={h} kind="block" />
        ))}
      </div>
    </Skeleton>
  ),
});
const POLL_MS = 1000;
const tabStore = () => (typeof window === 'undefined' ? null : window.sessionStorage);

const failText = (tr: Translate, err: unknown) =>
  err instanceof ApiError
    ? builderErrorText(tr, err.code, err.body)
    : tr('builder.noConnectionToTheServerTry');

function useSheet(): boolean {
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    const q = window.matchMedia(SIDE_PANEL_SHEET_MEDIA);
    const on = () => setSheet(q.matches);
    on();
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  return sheet;
}

/** "✦ Use the builder" (criterion 1): shown only to people who can manage the workspace's bots. */
export function BuilderButton({
  open,
  disabled,
  onOpen,
}: {
  open: boolean;
  /** While the page still reads what the builder works on. */
  disabled?: boolean;
  onOpen: () => void;
}) {
  const tr = useT();
  return (
    <button
      type="button"
      className="builder-open"
      aria-expanded={open}
      disabled={disabled}
      onClick={onOpen}
    >
      <Icon name="spark" size={16} /> {tr('builder.useTheBuilder')}
    </button>
  );
}

export interface BuilderHostProps {
  me: Me;
  workspaceId: string;
  /** The flow or AI agent on screen; absent on the list. */
  focus?: BuilderFocus;
  /** The AI agent's own model: the suggested one on its page (criterion 3). */
  model?: { connectionId: string; model: string } | null;
  /** Unsaved edits on the page (criterion 15). */
  dirty?: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Something was stored: the page reads its data again. */
  onStored: (items: AppliedItem[], undone: boolean) => void | Promise<void>;
  /** Shows a proposal of the flow on screen on the page's own board; else a dialog opens. */
  onShowFlow?: (item: PreviewItem, names: Preview['names']) => void;
  /** The proposal changed or went: a board showing the old one comes down. */
  onProposalChange?: () => void;
  /** Tells the page while something is being stored: it saves and edits nothing meanwhile. */
  onStoring?: (on: boolean) => void;
  children: ReactNode;
}

/** The page's content with the builder beside it (a sheet on a phone). */
export function BuilderHost(props: BuilderHostProps) {
  const tr = useT();
  const { me, workspaceId, focus, dirty = false, open, onOpenChange, onStored, onShowFlow } = props;
  const sheet = useSheet();
  const key = sessionKey(me.user.id, workspaceId);
  // the key travels with the session, so a workspace switch never writes one over the other
  const [held, setHeld] = useState<{ key: string; s: Session } | null>(null);
  // held with its workspace: a slow answer of another one is never shown here
  const [loaded, setLoaded] = useState<{ workspaceId: string; state: BuilderState } | null>(null);
  const state = loaded?.workspaceId === workspaceId ? loaded.state : null;
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Applying or undoing: the page is read again after it, so nothing is typed there meanwhile. */
  const [storing, setStoringNow] = useState(false);
  function setStoring(on: boolean) {
    setStoringNow(on);
    props.onStoring?.(on);
  }
  const [shown, setShown] = useState<PreviewItem | null>(null);
  const sending = useRef(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const chat = useRef<ChatScrollHandle>(null);
  const proposal = useRef<HTMLDivElement>(null);
  const s = held?.key === key ? held.s : null;
  const keyNow = useRef(key);
  keyNow.current = key;

  useEffect(() => {
    setHeld({ key, s: resumed(tr, readSession(tabStore(), key)) });
    setError(null);
  }, [key, tr]);
  useEffect(() => {
    if (held) writeSession(tabStore(), held.key, held.s);
  }, [held]);
  const update = useCallback(
    (fn: (s: Session) => Session) => {
      if (keyNow.current === key) setHeld((h) => (h?.key === key ? { key, s: fn(h.s) } : h));
      // the person moved to another workspace meanwhile: the stored conversation gets it
      else writeSession(tabStore(), key, fn(readSession(tabStore(), key)));
    },
    [key],
  );

  const workspaceNow = useRef(workspaceId);
  workspaceNow.current = workspaceId;
  const refresh = useCallback(async () => {
    try {
      const next = await api<BuilderState>(`/bot-builder?workspaceId=${workspaceId}`);
      if (workspaceNow.current === workspaceId) setLoaded({ workspaceId, state: next });
    } catch (err) {
      if (workspaceNow.current === workspaceId) setError(failText(tr, err));
    }
  }, [workspaceId, tr]);
  useEffect(() => {
    if (open && workspaceId) void refresh();
  }, [open, workspaceId, refresh]);

  // the box is where the work goes on; never on a phone, where it opens the keyboard
  useEffect(() => {
    if (open && !window.matchMedia('(pointer: coarse)').matches) box.current?.focus();
  }, [open]);

  const turnId = s?.turnId ?? null;
  const [progress, setProgress] = useState<{ turnId: string; steps: Progress[] } | null>(null);
  const steps = progress?.turnId === turnId ? progress?.steps : undefined;
  useEffect(() => {
    if (!turnId) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      try {
        const r = await api<
          { status: 'running'; progress?: Progress[] } | { status: 'done'; result: TurnResult }
        >(`/bot-builder/turns/${turnId}`);
        if (!live) return;
        if (r.status === 'done') {
          update((x) => (x.turnId === turnId ? withResult(tr, x, r.result) : x));
          return;
        }
        const next = r.progress ?? [];
        setProgress((p) =>
          p?.turnId === turnId && p.steps.length === next.length ? p : { turnId, steps: next },
        );
      } catch (err) {
        if (!live) return;
        // gone: the api restarted (criterion 5); anything else is a hiccup of the network
        if (err instanceof ApiError && (err.status === 404 || err.status === 403)) {
          update((x) => (x.turnId === turnId ? lost(tr, x) : x));
          return;
        }
      }
      timer = setTimeout(() => void poll(), POLL_MS);
    };
    void poll();
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [turnId, update, tr]);

  const changed = useRef(props.onProposalChange);
  changed.current = props.onProposalChange;
  const current = s?.preview ?? null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per proposal
  useEffect(() => {
    changed.current?.();
  }, [current]);

  // On a phone the proposal is under the messages: a long one is read from its top, warnings first.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once per proposal
  useEffect(() => {
    if (open && sheet && proposal.current) chat.current?.show(proposal.current);
  }, [open, sheet, current]);

  const model = state ? modelFor(state, s?.model ?? null, props.model) : null;
  const blocked = dirty || !model || !!turnId || busy;

  async function start(lines: Line[], undo: () => void) {
    if (!s || !model || blocked || sending.current) return;
    sending.current = true;
    chat.current?.toEnd();
    setError(null);
    setBusy(true);
    try {
      const r = await api<{ turnId: string }>('/bot-builder/messages', {
        method: 'POST',
        body: {
          workspaceId,
          ...(focus ? { focus } : {}),
          model: { connectionId: model.connectionId, model: model.model },
          messages: transcript(lines),
          ...(s.draft ? { draft: s.draft } : {}),
        },
      });
      update((x) => withTurn(x, r.turnId));
    } catch (err) {
      undo();
      if (keyNow.current === key) setError(failText(tr, err));
      // the chosen pair stopped being offered: read the list again and fall back (criterion 3)
      if (err instanceof ApiError && err.code === 'invalid_model') {
        update((x) => ({ ...x, model: null }));
        void refresh();
      }
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  /** Where the work goes on after a pressed button went away; not on a phone. */
  function focusBox() {
    if (!window.matchMedia('(pointer: coarse)').matches) box.current?.focus();
  }

  function send(message: string, typed: boolean) {
    const clean = message.trim();
    if (!clean || !s || blocked || sending.current) return;
    const line: Line = { who: 'user', text: clean };
    const lines = [...s.lines, line];
    // out of the box at the press, so a key typed meanwhile is never mixed with it
    flushSync(() => {
      if (typed) setText('');
      update((x) => ({ ...x, lines: [...x.lines, line] }));
    });
    // the pressed choice is disabled now; a typed message keeps the box (never opens a keyboard)
    if (typed) box.current?.focus();
    else focusBox();
    void start(lines, () => {
      update((x) => ({ ...x, lines: x.lines.filter((l) => l !== line) }));
      if (typed && keyNow.current === key)
        setText((now) => restoreText(message, now ? `\n${now}` : now));
    });
  }

  function retry() {
    if (!s) return;
    const last = s.lines.at(-1);
    const lines = s.lines.slice(0, -1);
    update((x) => ({ ...x, lines }));
    void start(lines, () => update((x) => (last ? { ...x, lines: [...x.lines, last] } : x)));
  }

  async function applyNow() {
    if (!s?.draft || blocked || sending.current) return;
    sending.current = true;
    setBusy(true);
    setStoring(true);
    setError(null);
    chat.current?.toEnd();
    focusBox();
    try {
      const r = await api<{ items: AppliedItem[] }>('/bot-builder/apply', {
        method: 'POST',
        body: { workspaceId, draft: s.draft },
      });
      update((x) => withApplied(tr, x, r.items));
      await onStored(r.items, false);
      void refresh();
    } catch (err) {
      setError(failText(tr, err));
      if (err instanceof ApiError && err.code === 'already_applied') {
        update((x) => ({ ...x, draft: null, preview: null }));
        await onStored([], false);
        void refresh();
      }
    } finally {
      sending.current = false;
      setBusy(false);
      setStoring(false);
    }
  }

  async function undoNow(id: string) {
    setBusy(true);
    setStoring(true);
    setError(null);
    try {
      const r = await api<{ items: AppliedItem[]; dropped: Dropped[] }>(
        `/bot-builder/applies/${id}/undo`,
        { method: 'POST' },
      );
      update((x) => withUndone(tr, x, r.dropped));
      await onStored(r.items, true);
    } catch (err) {
      setError(failText(tr, err));
    } finally {
      setBusy(false);
      setStoring(false);
      void refresh();
    }
  }

  function show(item: PreviewItem) {
    if (onShowFlow && focus?.kind === 'flow' && focus.id === item.id && s?.preview) {
      // the sheet covers the board on a phone (criterion 13)
      if (sheet) onOpenChange(false);
      onShowFlow(item, s.preview.names);
    } else setShown(item);
  }

  const preview = s?.preview ? (
    <PreviewCard
      preview={s.preview}
      missing={(s.draft?.missing.length ?? 0) > 0}
      canApply={hasProposal(s) && !blocked}
      onApply={() => void applyNow()}
      canDiscard={!turnId && !busy}
      onDiscard={() => {
        update((x) => ({ ...x, draft: null, preview: null }));
        focusBox();
      }}
      onShow={show}
    />
  ) : null;

  return (
    <div className={`side-panel-host builder-host${open ? ' builder-on' : ''}`}>
      <div className="builder-main" inert={storing}>
        {open && !sheet && preview}
        {props.children}
      </div>
      <SidePanel
        open={open}
        onClose={() => onOpenChange(false)}
        title={tr('builder.builder')}
        fill
        actions={
          s &&
          s.lines.length > 0 && (
            <MoreMenu
              name={tr('builder.builder')}
              items={[
                {
                  id: 'new',
                  label: tr('builder.newConversation'),
                  icon: <Icon name="plus" size={16} />,
                  disabled: !!turnId || busy,
                  ...(hasProposal(s)
                    ? {
                        question: tr('builder.startAnotherConversationTheCurrentProposal'),
                        confirmLabel: tr('builder.startAnother'),
                      }
                    : {}),
                  onSelect: () => {
                    setError(null);
                    chat.current?.toEnd();
                    update((x) => ({ ...emptySession(), model: x.model }));
                  },
                },
              ]}
            />
          )
        }
      >
        <ChatScroll
          className="builder-lines"
          role="log"
          chat={chat}
          // a line that comes as a proposal goes still counts as new
          newest={(s?.lines.length ?? 0) * 2 + (sheet && preview ? 1 : 0)}
          onJump={focusBox}
          aria-label={tr('builder.conversationWithTheBuilder')}
        >
          <p className="tline bot">{greetings(tr)[focus?.kind ?? 'list']}</p>
          {s?.lines.map((l, i) => (
            <Bubble
              // the list only grows at its end
              key={`${i.toString()}-${l.who}`}
              line={l}
              active={!blocked && choicesActive(s.lines, i)}
              canRetry={!blocked && i === s.lines.length - 1}
              onChoice={(c) => send(c, false)}
              onRetry={retry}
            />
          ))}
          {turnId && <Working steps={steps?.length ? steps : [{ code: 'working' }]} />}
          {sheet && preview && <div ref={proposal}>{preview}</div>}
          {state?.lastApply && !hasProposal(s ?? emptySession()) && (
            <div className="builder-undo">
              <p className="muted">{lastApplyText(tr, state.lastApply)}</p>
              {!busy && !dirty && (
                <ConfirmButton
                  label={tr('builder.undo')}
                  question={undoQuestion(tr, state.lastApply.items)}
                  onConfirm={() => undoNow((state.lastApply as { id: string }).id)}
                />
              )}
            </div>
          )}
        </ChatScroll>
        <div className="builder-said">
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {dirty && <p className="notice">{unsavedText(tr)}</p>}
          {state && !model && (
            <p className="notice">
              {noModelText(tr, me.isSuperAdmin)}{' '}
              {me.isSuperAdmin && (
                <a href={AI_CONNECTIONS_HREF}>{tr('builder.openAiConnections')}</a>
              )}
            </p>
          )}
        </div>
        <form
          className="builder-form"
          onSubmit={(e) => {
            e.preventDefault();
            send(text, true);
          }}
        >
          <textarea
            ref={box}
            rows={2}
            aria-label={tr('builder.messageToTheBuilder')}
            placeholder={tr('builder.messageToTheBuilder')}
            value={text}
            maxLength={MESSAGE_MAX}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                send(text, true);
              }
            }}
          />
          <button type="submit" className="primary" disabled={blocked || !text.trim()}>
            {tr('common.send')}
          </button>
        </form>
        {state && state.models.length > 1 && model && (
          <label className="builder-model">
            {tr('common.model')}
            <select
              value={`${model.connectionId} ${model.model}`}
              onChange={(e) => {
                const m = state.models.find(
                  (x) => `${x.connectionId} ${x.model}` === e.target.value,
                );
                if (m) {
                  update((x) => ({
                    ...x,
                    model: { connectionId: m.connectionId, model: m.model },
                  }));
                }
              }}
            >
              {state.models.map((m) => (
                <option key={`${m.connectionId} ${m.model}`} value={`${m.connectionId} ${m.model}`}>
                  {m.model} ({m.connection})
                </option>
              ))}
            </select>
          </label>
        )}
      </SidePanel>
      {shown?.flow && (
        <Modal
          label={tr('builder.previewOfShown', { shown: shown.name })}
          title={tr('builder.previewOfShown', { shown: shown.name })}
          size="wide"
          onClose={() => setShown(null)}
        >
          <ProposalBoard item={shown} names={s?.preview?.names ?? {}} />
        </Modal>
      )}
    </div>
  );
}

function Bubble({
  line,
  active,
  canRetry,
  onChoice,
  onRetry,
}: {
  line: Line;
  active: boolean;
  canRetry: boolean;
  onChoice: (c: string) => void;
  onRetry: () => void;
}) {
  const tr = useT();
  const cls = line.who === 'user' ? 'customer' : line.who === 'builder' ? 'bot' : 'system';
  return (
    <div className={`tline ${cls}`}>
      {line.text}
      {line.links && line.links.length > 0 && (
        <ul className="builder-links">
          {line.links.map((l) => (
            <li key={l.href}>
              <a href={l.href}>{l.label}</a>
            </li>
          ))}
        </ul>
      )}
      {line.choices && (
        <div className="builder-choices">
          {line.choices.map((c) => (
            <button key={c} type="button" disabled={!active} onClick={() => onChoice(c)}>
              {c}
            </button>
          ))}
        </div>
      )}
      {line.check && <CheckLine check={line.check} />}
      {line.retry && canRetry && (
        <div className="builder-choices">
          <button type="button" onClick={onRetry}>
            {tr('common.tryAgain')}
          </button>
        </div>
      )}
    </div>
  );
}

/** What the turn is doing: finished steps with a mark, the current one moving. */
function Working({ steps }: { steps: Progress[] }) {
  const tr = useT();
  return (
    <ul className="builder-progress">
      {steps.map((p, i) => {
        const current = i === steps.length - 1;
        return (
          // the list only grows at its end
          <li key={`${i.toString()}-${p.code}`} className={current ? 'current' : undefined}>
            <span>{!current && <Icon name="tick" size={14} />}</span>
            {progressText(tr, p)}
          </li>
        );
      })}
    </ul>
  );
}

const Mark = ({ ok }: { ok: boolean }) => (
  <span className={ok ? 'good' : 'warn'}>
    <Icon name={ok ? 'tick' : 'alert'} size={16} />
  </span>
);

/** One line on how the check ended; what was checked waits behind it (104-builder-review). */
function CheckLine({ check }: { check: Check }) {
  const tr = useT();
  const ok = check.status === 'ok';
  return (
    <div className="builder-check">
      <p className="builder-mark">
        <Mark ok={ok} />
        <span>{checkText(tr, check)}</span>
      </p>
      {check.requests.length > 0 && (
        <details>
          <summary>
            {tr('builder.seeWhatWasChecked')}
            <Icon name="down" size={14} />
          </summary>
          <ul>
            {check.requests.map((r, i) => {
              const done = r.state === 'done';
              return (
                // the list never changes, and the reader may word two requests the same
                <li key={`${i.toString()}-${r.text}`} className="builder-mark">
                  <Mark ok={done} />
                  <span>
                    {done && <span className="sr">{tr('builder.requestDone')} </span>}
                    {done
                      ? r.text
                      : tr(
                          r.state === 'missing' ? 'builder.requestMissing' : 'builder.requestLeft',
                          { text: r.text },
                        )}
                  </span>
                </li>
              );
            })}
          </ul>
        </details>
      )}
    </div>
  );
}

/** "Preview of the changes" (criterion 11): what the api computed, never the model's words alone. */
function PreviewCard({
  preview,
  missing,
  canApply,
  canDiscard,
  onApply,
  onDiscard,
  onShow,
}: {
  preview: Preview;
  /** The account lacks something the proposal needs. */
  missing: boolean;
  canApply: boolean;
  canDiscard: boolean;
  onApply: () => void;
  onDiscard: () => void;
  onShow: (item: PreviewItem) => void;
}) {
  const tr = useT();
  return (
    <section className="builder-preview" aria-label={tr('builder.previewOfTheChanges')}>
      <h2>{tr('builder.previewOfTheChanges')}</h2>
      {preview.warnings.length > 0 && (
        <section className="builder-warnings" aria-label={tr('builder.warnings')}>
          <h3>{tr('builder.warnings')}</h3>
          <ul>
            {preview.warnings
              .map((w) => proposalText(tr, w))
              .map((w) => (
                <li key={w} className="builder-mark">
                  <Mark ok={false} />
                  <span>{w}</span>
                </li>
              ))}
          </ul>
          <p className="muted">
            {tr(missing ? 'builder.warningsHintMissing' : 'builder.warningsHint')}
          </p>
        </section>
      )}
      <ul className="builder-items">
        {preview.items.map((i) => (
          <li key={i.id}>
            <PreviewRow item={i} onShow={onShow} />
          </li>
        ))}
      </ul>
      <div className="row-actions">
        {preview.items.length > 0 && (
          <button type="button" className="primary" disabled={!canApply} onClick={onApply}>
            {tr('common.apply')}
          </button>
        )}
        <MoreMenu
          name={tr('builder.previewOfTheChanges')}
          items={[
            {
              id: 'discard',
              label: tr('builder.discard'),
              danger: true,
              disabled: !canDiscard,
              onSelect: onDiscard,
            },
          ]}
        />
      </div>
      <p className="muted">{tr('builder.nothingIsSavedUntilYouApply')}</p>
    </section>
  );
}

function PreviewRow({ item, onShow }: { item: PreviewItem; onShow: (item: PreviewItem) => void }) {
  const tr = useT();
  const kind = item.kind === 'flow' ? tr('common.flow') : tr('builder.aiAgent');
  return (
    <>
      <div className="builder-item-head">
        <strong className={item.isNew ? 'builder-new' : 'builder-changed'}>
          <span aria-hidden="true">{item.isNew ? '+' : '~'}</span> {kind} “{item.name}”
          <span className="muted">
            {' '}
            {item.isNew ? tr('builder.willBeCreated') : tr('builder.willChange')}
          </span>
        </strong>
        {item.flow && (
          <button type="button" onClick={() => onShow(item)}>
            {tr('builder.seeOnTheCanvas')}
          </button>
        )}
      </div>
      <ul className="builder-changes">
        {item.settings.map((x) => (
          <li key={x.field}>
            {proposalField(tr, x.field)}:{' '}
            {x.before !== null && <del>{proposalText(tr, x.before) || tr('common.empty')}</del>}{' '}
            <ins>{proposalText(tr, x.after) || tr('common.empty')}</ins>
          </li>
        ))}
        {item.lists.map((l) => (
          <li key={l.field}>
            {proposalField(tr, l.field)}:{' '}
            {[
              ...l.added.map((n) => `+ ${proposalText(tr, n)}`),
              ...l.removed.map((n) => `− ${proposalText(tr, n)}`),
            ].join(', ')}
          </li>
        ))}
        {item.instructions && (
          <li>
            {tr('builder.instructions')}
            <details>
              <summary>{tr('builder.seeText')}</summary>
              {item.instructions.before !== null && (
                <>
                  <h3>{tr('builder.today')}</h3>
                  <p className="builder-text">
                    {item.instructions.before || tr('builder.noInstructions')}
                  </p>
                </>
              )}
              <h3>{tr('builder.new2')}</h3>
              <p className="builder-text">
                {item.instructions.after || tr('builder.noInstructions')}
              </p>
            </details>
          </li>
        )}
        {item.steps.map((x) => (
          <li key={x.id}>
            {stepTitle(tr, x)}
            <details>
              <summary>{tr('builder.seeStep')}</summary>
              {x.before !== null && (
                <>
                  <h3>{tr('builder.today')}</h3>
                  <p className="builder-text">
                    {proposalLines(tr, x.before) || tr('builder.noText')}
                  </p>
                </>
              )}
              {x.after !== null && (
                <>
                  <h3>{tr('builder.new2')}</h3>
                  <p className="builder-text">
                    {proposalLines(tr, x.after) || tr('builder.noText')}
                  </p>
                </>
              )}
            </details>
          </li>
        ))}
      </ul>
    </>
  );
}

/** A proposed flow on a read-only board, its new and changed blocks highlighted (criterion 13). */
export function ProposalBoard({
  item,
  names,
  layout,
  room,
}: {
  item: PreviewItem;
  names: Record<string, string>;
  /** The positions on screen; else the stored ones. */
  layout?: PreviewItem['layout'];
  /** Pixels at each side the page covers with something else. */
  room?: { top?: number; left?: number; right?: number } | undefined;
}) {
  const tr = useT();
  const flow = item.flow;
  const positions = useMemo(
    () => (flow ? positionsFor(tr, flow, layout ?? item.layout) : {}),
    [flow, layout, item.layout, tr],
  );
  const light = useMemo(() => proposalLight(tr, item), [item, tr]);
  if (!flow) return null;
  return (
    <FlowCanvas
      flow={flow}
      positions={positions}
      names={{
        agents: names,
        flows: names,
        tags: names,
        stages: names,
        pipelines: names,
        departments: names,
      }}
      entryText={tr('builder.trigger')}
      proposal={light}
      room={room}
    />
  );
}
