'use client';

import {
  Bone,
  Bones,
  Card,
  CardFoot,
  Fact,
  Facts,
  Skeleton,
  toast,
  useToast,
} from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { accountErrorText } from '../../lib/accounts';
import type { AgentList } from '../../lib/bots';
import { lacksWorkspace } from '../../lib/brand';
import { ApiError, api } from '../../lib/client';
import { phoneLabel } from '../../lib/crm';
import { dayTimeText } from '../../lib/dates';
import type { Department } from '../../lib/departments';
import { errorText, numberStatusLabel } from '../../lib/format';
import {
  type HistoryProgress,
  historyBroughtText,
  historyFailedHint,
  historyFailedText,
  historyLineText,
  historyLive,
  historyPendingText,
  historyProgressError,
  historyRequestsText,
  historyResumeText,
  historyStateText,
} from '../../lib/history';
import { numbersOf } from '../../lib/numbers';
import type { Me, NumberItem } from '../../lib/types';
import { NumbersBanner, TopBar, useNumbers, useRealtime } from '../chrome';
import { rich, useT } from '../i18n';
import { FactBones, FieldBones } from '../skeletons';
import { EmptyState, ErrorLine, Modal, MoreMenu, NoWorkspace, useRunner } from '../ui';
import { Icon } from '../visual';
import { useWorkspaceChoice } from '../workspace-choice';
import { RemoveNumberDialog } from './remove';

/** It worked before and will not come back by itself: somebody has to connect it. */
const needsHand = (n: NumberItem) =>
  !!n.problem || ['logged_out', 'forbidden', 'qr_expired'].includes(n.status);

export function Numbers({ me, workspace: wanted }: { me: Me; workspace?: string | undefined }) {
  const tr = useT();
  const { numbers, failed, reload } = useNumbers();
  const [connecting, setConnecting] = useState<string | null>(null);
  const [syncing, setSyncing] = useState<{ id: string; label: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const progress = useHistoryProgress();
  useRealtime(
    (e) => {
      if (e.kind === 'number') {
        void reload();
        progress.soon();
      }
      if (e.kind === 'history') progress.soon();
    },
    () => {
      void reload();
      progress.soon();
    },
  );

  const workspaces = [...me.workspaces].sort(
    (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
  );
  // one workspace at a time (130-devices-workspace): the link's, the remembered one, the default, the first
  const [workspaceId, setWorkspace] = useWorkspaceChoice(me.user.id, workspaces, wanted);
  const canAdd = workspaces.some((w) => w.id === workspaceId && w.role === 'admin');
  const { here, elsewhere } = numbersOf(numbers, workspaceId);
  function pickWorkspace(id: string) {
    setWorkspace(id);
    setError(null);
    // reloading keeps what the person picked, not what the link named
    window.history.replaceState(null, '', '/numbers');
  }

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await reload();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'limit_reached') {
        setError(accountErrorText(tr, err.code, err.body));
      } else {
        setError(err instanceof ApiError ? errorText(tr, err.code) : errorText(tr, undefined));
      }
    }
  }

  const [adding, setAdding] = useState(false);
  const [details, setDetails] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<NumberItem | null>(null);
  const [removing, setRemoving] = useState<NumberItem | null>(null);
  // 58-inbox-queues criterion 3
  const [departments, setDepartments] = useState<Department[] | null>(null);
  useEffect(() => {
    api<Department[]>('/departments').then(setDepartments, () => undefined);
  }, []);
  const [savingDepartment, setSavingDepartment] = useState<string | null>(null);
  function setDepartment(id: string, departmentId: string | null) {
    if (savingDepartment) return;
    setSavingDepartment(id);
    void run(() => api(`/numbers/${id}`, { method: 'PATCH', body: { departmentId } })).finally(() =>
      setSavingDepartment(null),
    );
  }
  const shown = numbers?.find((n) => n.id === details) ?? null;
  // what needs a hand comes first; the order holds while a dialog of a number is open
  const busyWithOne = !!(details || choosing || connecting || syncing || adding || removing);
  const order = useRef<string[]>([]);
  if (!busyWithOne || order.current.length === 0) {
    order.current = [...(here ?? [])]
      .sort((a, b) => Number(needsHand(b)) - Number(needsHand(a)))
      .map((n) => n.id);
  }
  const place = (n: NumberItem) => {
    const i = order.current.indexOf(n.id);
    return i < 0 ? order.current.length : i;
  };
  const ordered = [...(here ?? [])].sort((a, b) => place(a) - place(b));

  function start(id: string) {
    void run(async () => {
      await api(`/numbers/${id}/start`, { method: 'POST' });
      setConnecting(id);
    });
  }

  function stop(id: string) {
    void run(async () => {
      await api(`/numbers/${id}/stop`, { method: 'POST' });
      if (connecting === id) setConnecting(null);
    });
  }

  return (
    <div className="app">
      <TopBar me={me} current="numbers" />
      <main className="page numbers">
        <div className="page-title">
          <h1>{tr('numbers.devices')}</h1>
          {workspaces.length > 1 && (
            <label>
              {tr('common.workspace')}
              <select value={workspaceId} onChange={(e) => pickWorkspace(e.target.value)}>
                {workspaces.map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {canAdd && (
            <button className="primary" type="button" onClick={() => setAdding(true)}>
              <Icon name="plus" />

              {tr('numbers.newNumber')}
            </button>
          )}
        </div>
        <NumbersBanner me={me} numbers={elsewhere} />
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {lacksWorkspace(me) ? (
          <NoWorkspace />
        ) : failed ? (
          <p className="empty">{tr('numbers.couldntLoadTheNumbers')}</p>
        ) : here === null ? (
          <NumbersSkeleton />
        ) : here.length === 0 ? (
          <EmptyState
            icon="phone"
            title={tr('numbers.noNumbersRegistered')}
            text={tr('numbers.connectTheFirst')}
          >
            {canAdd && (
              <button className="primary" type="button" onClick={() => setAdding(true)}>
                {tr('numbers.connectANumber')}
              </button>
            )}
          </EmptyState>
        ) : (
          <div className="number-cards">
            {ordered.map((n) => {
              const p = progress.byNumber.get(n.id);
              const own = (departments ?? []).filter((q) => q.workspaceId === n.workspace.id);
              const departmentBot = own.find((q) => q.id === n.departmentId);
              return (
                <Card
                  key={n.id}
                  label={n.label}
                  className="number-card"
                  icon={<Icon name="phone" size={20} />}
                  description={n.phone ? phoneLabel(tr, n.phone) : tr('numbers.noPhoneYet')}
                  title={
                    <>
                      {n.label}{' '}
                      <span
                        className={
                          n.problem
                            ? 'badge warn'
                            : n.status === 'connected'
                              ? 'badge'
                              : 'badge neutral'
                        }
                      >
                        {numberStatusLabel(tr, n.status)}
                      </span>
                    </>
                  }
                  actions={
                    n.canManage && (
                      <>
                        {n.desiredState !== 'running' ? (
                          <button
                            type="button"
                            className={needsHand(n) ? 'primary' : undefined}
                            onClick={() => start(n.id)}
                          >
                            {needsHand(n) ? tr('numbers.connectAgain') : tr('numbers.connect')}
                          </button>
                        ) : (
                          <button type="button" onClick={() => stop(n.id)}>
                            {tr('numbers.stop')}
                          </button>
                        )}
                        <MoreMenu
                          name={n.label}
                          items={[
                            {
                              id: 'remove',
                              label: tr('numbers.remove'),
                              danger: true,
                              onSelect: () => setRemoving(n),
                            },
                          ]}
                        />
                      </>
                    )
                  }
                >
                  <Facts>
                    <Fact
                      icon={<Icon name="bot" size={18} />}
                      label={tr('common.bot')}
                      action={
                        n.canManage && (
                          <button
                            type="button"
                            aria-label={`${n.botAgent ? tr('numbers.changeBot') : tr('numbers.chooseBot')}: ${n.label}`}
                            onClick={() => setChoosing(n)}
                          >
                            {n.botAgent ? tr('numbers.changeBot') : tr('numbers.chooseBot')}
                          </button>
                        )
                      }
                    >
                      {n.botAgent ? (
                        <>
                          <a href={`/bots/${n.botAgent.id}`}>{n.botAgent.name}</a>{' '}
                          {!n.botAgent.active && (
                            <span className="badge neutral">{tr('common.inactive')}</span>
                          )}
                        </>
                      ) : (
                        <span className="muted">{tr('numbers.noBot')}</span>
                      )}
                      {departmentBot?.bot?.active && (
                        <small className="muted number-department-bot">
                          {tr('numbers.inTheDepartmentAnswers', {
                            department: departmentBot.name,
                            bot: departmentBot.bot.name,
                          })}
                        </small>
                      )}
                    </Fact>
                    {(own.length > 0 || (departments && n.canManage)) && (
                      <Fact
                        icon={<Icon name="team" size={18} />}
                        label={tr('common.department')}
                        action={
                          n.canManage &&
                          own.length === 0 && (
                            <a
                              className="button"
                              href={`/settings/service?tab=departments&workspace=${n.workspace.id}`}
                            >
                              {tr('numbers.createDepartment')}
                            </a>
                          )
                        }
                      >
                        {n.canManage && own.length > 0 ? (
                          <select
                            aria-label={tr('numbers.departmentN', { n: n.label })}
                            value={n.departmentId ?? ''}
                            disabled={savingDepartment === n.id}
                            onChange={(e) => setDepartment(n.id, e.target.value || null)}
                          >
                            <option value="">{tr('numbers.noDepartment')}</option>
                            {own.map((q) => (
                              <option key={q.id} value={q.id}>
                                {q.name}
                              </option>
                            ))}
                          </select>
                        ) : (
                          (departmentBot?.name ?? (
                            <span className="muted">{tr('numbers.noDepartment')}</span>
                          ))
                        )}
                      </Fact>
                    )}
                  </Facts>
                  <CardFoot>
                    <span>
                      <Icon name="clock" size={16} />
                      {n.lastSeenAt
                        ? tr('numbers.activeAt', { time: dayTimeText(tr, n.lastSeenAt) })
                        : tr('numbers.neverActive')}
                    </span>
                    <span>
                      <Icon name="chat" size={16} />
                      {p ? (
                        historyLineText(tr, p)
                      ) : progress.failed ? (
                        historyProgressError(tr)
                      ) : (
                        <Skeleton label={tr('numbers.historyLoading')}>
                          <Bone w={210} />
                        </Skeleton>
                      )}
                    </span>
                    <button type="button" onClick={() => setDetails(n.id)}>
                      {tr('numbers.details')}
                    </button>
                  </CardFoot>
                </Card>
              );
            })}
          </div>
        )}
        {adding && (
          <NewNumberDialog
            workspace={workspaceId}
            name={
              workspaces.length > 1 ? workspaces.find((w) => w.id === workspaceId)?.name : undefined
            }
            onClose={() => setAdding(false)}
            onAdded={async () => {
              setAdding(false);
              await reload();
            }}
          />
        )}
        {shown && (
          <Modal
            label={tr('numbers.historySync')}
            title={tr('numbers.detailsOf', { shown: shown.label })}
            onClose={() => setDetails(null)}
            footer={
              <>
                {shown.canManage && shown.status === 'connected' && (
                  <button
                    className="primary"
                    type="button"
                    onClick={() => {
                      setDetails(null);
                      setSyncing({ id: shown.id, label: shown.label });
                    }}
                  >
                    {tr('numbers.syncRecentHistory')}
                  </button>
                )}
                <button type="button" onClick={() => setDetails(null)}>
                  {tr('common.close')}
                </button>
              </>
            }
          >
            <HistoryBlock
              progress={progress.byNumber.get(shown.id)}
              failed={progress.failed}
              canManage={shown.canManage}
            />
          </Modal>
        )}
        {choosing && (
          <NumberBotDialog
            number={choosing}
            onClose={() => setChoosing(null)}
            onCreate={() => setWorkspace(choosing.workspace.id)}
            onSaved={async () => {
              // another number's dialog may be open by now
              setChoosing((c) => (c?.id === choosing.id ? null : c));
              await reload();
            }}
          />
        )}
        {removing && (
          <RemoveNumberDialog
            number={removing}
            onClose={() => setRemoving(null)}
            onRemoved={async () => {
              if (connecting === removing.id) setConnecting(null);
              setRemoving(null);
              toast.success(tr('numbers.removed'));
              await reload();
            }}
          />
        )}
        {connecting && <QrPanel id={connecting} onDone={() => setConnecting(null)} />}
        {syncing && (
          <HistorySyncDialog
            number={syncing}
            onDone={() => {
              setSyncing(null);
              progress.soon();
            }}
          />
        )}
      </main>
    </div>
  );
}

function NumbersSkeleton() {
  return (
    <Skeleton>
      <div className="number-cards">
        <Bones n={3}>
          {() => (
            <Card
              className="number-card"
              icon={<Icon name="phone" size={20} />}
              title={<Bone w={170} />}
              description={<Bone w={190} />}
              actions={<Bone kind="button" w={90} />}
            >
              <FactBones n={2} />
              <CardFoot>
                <Bone w={210} />
                <Bone kind="button" w={110} />
              </CardFoot>
            </Card>
          )}
        </Bones>
      </div>
    </Skeleton>
  );
}

/**
 * Every visible number's history sync progress (28-history-progress criteria 8, 13, 15, 16): a
 * `history` event refetches at most once per 3 s, a running or waiting sync every 30 s, and the
 * page refetches when a waiting sync's next window opens. Read only: it never asks for history.
 */
function useHistoryProgress() {
  const [list, setList] = useState<HistoryProgress[] | null>(null);
  const [failed, setFailed] = useState(false);
  const last = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const load = useCallback(async () => {
    last.current = Date.now();
    try {
      setList(await api<HistoryProgress[]>('/numbers/history-progress'));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  const soon = useCallback(() => {
    if (timer.current) return;
    const wait = Math.max(0, last.current + 3000 - Date.now());
    timer.current = setTimeout(() => {
      timer.current = null;
      void load();
    }, wait);
  }, [load]);
  useEffect(() => {
    void load();
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [load]);
  const live = (list ?? []).some(historyLive);
  const nextWindow = (list ?? [])
    .map((p) => (p.nextWindowAt ? Date.parse(p.nextWindowAt) : Number.NaN))
    .filter((t) => Number.isFinite(t))
    .sort((a, b) => a - b)[0];
  useEffect(() => {
    if (!live) return;
    const t = setInterval(() => void load(), 30_000);
    return () => clearInterval(t);
  }, [live, load]);
  useEffect(() => {
    if (nextWindow === undefined) return;
    const t = setTimeout(() => void load(), Math.max(1000, nextWindow - Date.now() + 1000));
    return () => clearTimeout(t);
  }, [nextWindow, load]);
  const byNumber = new Map((list ?? []).map((p) => [p.numberId, p]));
  return { byNumber, failed, soon };
}

/** One number's "History sync" block (criteria 12-14, 16, 18). */
function HistoryBlock({
  progress,
  failed,
  canManage,
}: {
  progress: HistoryProgress | undefined;
  failed: boolean;
  canManage: boolean;
}) {
  const tr = useT();
  if (!progress) {
    return (
      <section className="history-progress" aria-label={tr('numbers.historySync')}>
        {failed ? (
          <p className="muted">{historyProgressError(tr)}</p>
        ) : (
          <Skeleton>
            <Bone w={110} />
            <Bone w="60%" />
            <Bone w="45%" />
          </Skeleton>
        )}
      </section>
    );
  }
  return (
    <section
      className="history-progress"
      aria-label={tr('numbers.historySync')}
      data-state={progress.state}
    >
      {failed && <span className="error">{historyProgressError(tr)}</span>}
      <h3>
        {tr('numbers.historySync')}{' '}
        <span
          className={
            progress.state === 'error' || progress.state === 'paused'
              ? 'badge warn'
              : progress.state === 'none'
                ? 'badge neutral'
                : 'badge'
          }
        >
          {historyStateText(tr, progress)}
        </span>
      </h3>
      {progress.state === 'waiting' && progress.nextWindowAt && (
        <span>{historyResumeText(tr, progress.nextWindowAt)}</span>
      )}
      <span>{historyBroughtText(tr, progress)}</span>
      {progress.pending > 0 && <span>{historyPendingText(tr, progress.pending)}</span>}
      {progress.failed > 0 && (
        <>
          <span>{historyFailedText(tr, progress.failed)}</span>
          <span className="muted">{historyFailedHint(tr, canManage)}</span>
        </>
      )}
      <span className="muted">{historyRequestsText(tr, progress)}</span>
    </section>
  );
}

/** "New number" (criterion 17): stays open with the error when the api refuses. */
function NewNumberDialog({
  workspace,
  name,
  onClose,
  onAdded,
}: {
  workspace: string;
  /** Said when there are several: the number stays in this one. */
  name: string | undefined;
  onClose: () => void;
  onAdded: () => Promise<void>;
}) {
  const tr = useT();
  const { error, busy, run } = useRunner();

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const label = String(new FormData(e.currentTarget).get('label') ?? '');
    const ok = await run(async () => {
      await api('/numbers', { method: 'POST', body: { workspaceId: workspace, label } });
      return true;
    });
    if (ok) await onAdded();
  }

  return (
    <Modal
      label={tr('numbers.newNumber')}
      title={tr('numbers.newNumber')}
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="number-form" disabled={busy}>
            <Icon name="plus" />

            {tr('numbers.addNumber')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
        </>
      }
    >
      <form
        id="number-form"
        className="stack"
        onSubmit={submit}
        aria-label={tr('numbers.newNumber')}
      >
        {name && (
          <p className="muted">
            {tr('common.workspace')}: <strong>{name}</strong>
          </p>
        )}
        <label>
          {tr('numbers.numberNickname')}
          <input name="label" placeholder={tr('common.eGSales')} required maxLength={80} />
        </label>
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

/** The one bot that answers on a number (54-number-bot criterion 7). */
function NumberBotDialog({
  number,
  onClose,
  onCreate,
  onSaved,
}: {
  number: NumberItem;
  onClose: () => void;
  /** Bots opens on the remembered workspace: this number's. */
  onCreate: () => void;
  onSaved: () => Promise<void>;
}) {
  const tr = useT();
  const [flows, setFlows] = useState<AgentList['items'] | null>(null);
  const [agentId, setAgentId] = useState(number.botAgent?.id ?? '');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const workspaceId = number.workspace.id;

  useEffect(() => {
    let stop = false;
    api<AgentList>(`/bot-agents?workspaceId=${workspaceId}`)
      .then((l) => {
        if (stop) return;
        setFlows(l.items);
        // the card may be older than the list: a flow deleted meanwhile is no choice
        setAgentId((a) => (l.items.some((x) => x.id === a) ? a : ''));
      })
      .catch(() => {
        if (!stop) setError(tr('numbers.couldntLoadTheBots'));
      });
    return () => {
      stop = true;
    };
  }, [workspaceId, tr]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy || !flows) return;
    // nothing chosen: never write back a value a colleague changed meanwhile
    if (!touched) return onClose();
    setBusy(true);
    setError(null);
    try {
      await api(`/numbers/${number.id}/bot`, {
        method: 'PUT',
        body: { agentId: agentId || null },
      });
    } catch (err) {
      setError(errorText(tr, err instanceof ApiError ? err.code : undefined));
      setBusy(false);
      return;
    }
    await onSaved();
  }

  const none = flows?.length === 0;
  return (
    <Modal
      label={tr('numbers.botOfTheNumberNumber', { number: number.label })}
      title={tr('numbers.botOfTheNumberNumber', { number: number.label })}
      onClose={onClose}
      footer={
        <>
          {!none && (
            <button
              className="primary"
              type="submit"
              form="number-bot-form"
              disabled={busy || !flows}
            >
              {tr('common.save')}
            </button>
          )}
          <button type="button" onClick={onClose}>
            {none ? tr('common.close') : tr('common.cancel')}
          </button>
        </>
      }
    >
      <form id="number-bot-form" className="stack" onSubmit={submit}>
        {none ? (
          <p>
            {tr('numbers.thisWorkspaceHasNoBotsYet')}{' '}
            <a href="/bots" onClick={onCreate}>
              {tr('numbers.createABot')}
            </a>
          </p>
        ) : flows ? (
          <>
            <label>
              {tr('common.bot')}
              <select
                value={agentId}
                onChange={(e) => {
                  setAgentId(e.target.value);
                  setTouched(true);
                }}
              >
                <option value="">{tr('numbers.noBot')}</option>
                {flows.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.active ? f.name : tr('numbers.fInactive', { f: f.name })}
                  </option>
                ))}
              </select>
            </label>
            <p className="muted">{tr('numbers.turnOffTheGreetingAndAway')}</p>
          </>
        ) : (
          !error && (
            <Skeleton>
              <FieldBones n={1} />
              <p>
                <Bone w="90%" />
              </p>
            </Skeleton>
          )
        )}
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

/** Shows the QR, refreshed every 3 s, until the number is connected (criterion 34). */
function QrPanel({ id, onDone }: { id: string; onDone: () => void }) {
  const tr = useT();
  const [state, setState] = useState<{ status: string; qrSvg: string | null } | null>(null);
  useEffect(() => {
    let stop = false;
    const tick = async () => {
      try {
        const s = await api<{ status: string; qrSvg: string | null }>(`/numbers/${id}/qr`);
        if (!stop) setState(s);
      } catch {
        // keep the last state; the next tick retries
      }
    };
    void tick();
    const t = setInterval(() => void tick(), 3000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, [id]);
  const connected = state?.status === 'connected';
  return (
    <Modal label={tr('numbers.connectNumber')} size="small" onClose={onDone}>
      <section className="qr" aria-label={tr('numbers.connectNumber')}>
        <strong>
          {connected ? tr('numbers.connected') : tr('numbers.scanTheQrWithWhatsappOn')}
        </strong>
        {!connected && (
          <>
            <p className="step-warn">
              {rich(
                tr,
                'numbers.unofficialConnection',
                {},
                {
                  a: (c) => (
                    <a
                      href="https://www.whatsapp.com/legal/terms-of-service"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {c}
                    </a>
                  ),
                },
              )}
            </p>
            <p className="label">{tr('numbers.whatsappLinkedDevicesLinkADevice')}</p>
          </>
        )}
        {state?.qrSvg && !connected ? (
          // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG generated by the api from the QR payload
          <div className="code" dangerouslySetInnerHTML={{ __html: state.qrSvg }} />
        ) : (
          !connected &&
          (state === null || state.status === 'connecting' ? (
            <Skeleton
              label={tr('numbers.statusNumberstatus', {
                numberStatus: numberStatusLabel(tr, 'connecting'),
              })}
            >
              <div className="code">
                <Bone kind="block" w={260} h={260} />
              </div>
            </Skeleton>
          ) : (
            <p>
              {tr('numbers.statusNumberstatus', {
                numberStatus: numberStatusLabel(tr, state.status),
              })}
            </p>
          ))
        )}
        <button type="button" onClick={onDone}>
          {tr('common.close')}
        </button>
      </section>
    </Modal>
  );
}

/**
 * "Sync recent history" (26-history-sync criterion 23): the period and how many
 * conversations; WhatsApp is then asked one conversation at a time, paced (AD-045).
 */
function HistorySyncDialog({
  number,
  onDone,
}: {
  number: { id: string; label: string };
  onDone: () => void;
}) {
  const tr = useT();
  const warn = useToast('warning');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    warn(null);
    try {
      const r = await api<{ queued: number }>(`/numbers/${number.id}/history-sync`, {
        method: 'POST',
        body: { days: Number(data.get('days')), conversations: Number(data.get('conversations')) },
      });
      if (r.queued === 0) {
        // the period or the amount may still be changed
        warn(tr('numbers.noConversationsToSync'));
        return;
      }
      toast.success(tr('numbers.queuedConversationInTheSyncQueue', { queued: r.queued }));
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? errorText(tr, err.code) : errorText(tr, undefined));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal label={tr('numbers.syncRecentHistory')} onClose={onDone}>
      <form className="history-sync" onSubmit={submit} aria-label={tr('numbers.syncRecentHistory')}>
        <strong>{tr('numbers.syncRecentHistoryNumber', { number: number.label })}</strong>
        <p className="muted">{tr('numbers.fetchesOlderMessagesOfRecentConversations')}</p>
        <label>
          {tr('numbers.period')}
          <select name="days" defaultValue="30">
            <option value="7">{tr('numbers.last7Days')}</option>
            <option value="30">{tr('numbers.last30Days')}</option>
            <option value="90">{tr('numbers.last90Days')}</option>
          </select>
        </label>
        <label>
          {tr('common.conversations')}
          <input name="conversations" type="number" min={1} max={20} defaultValue={10} required />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        <div className="actions">
          <button type="button" onClick={onDone}>
            {tr('common.close')}
          </button>
          <button className="primary" type="submit" disabled={busy}>
            {tr('numbers.sync')}
          </button>
        </div>
      </form>
    </Modal>
  );
}
