'use client';

import { Card, Switch } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { accountErrorText } from '../../lib/accounts';
import type { AgentList } from '../../lib/bots';
import { ApiError, api } from '../../lib/client';
import { errorText, numberStatusLabel, timeLabel } from '../../lib/format';
import {
  HISTORY_PROGRESS_ERROR,
  type HistoryProgress,
  historyBroughtText,
  historyFailedHint,
  historyFailedText,
  historyLineText,
  historyLive,
  historyPendingText,
  historyRequestsText,
  historyResumeText,
  historyStateText,
} from '../../lib/history';
import type { Queue } from '../../lib/queues';
import type { Me, NumberItem } from '../../lib/types';
import { NumbersBanner, TopBar, useNumbers, useRealtime } from '../chrome';
import { useCompanyChoice } from '../company-choice';
import { ErrorLine, Modal, useRunner } from '../ui';
import { Icon } from '../visual';

export function Numbers({ me }: { me: Me }) {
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

  const adminCompanies = me.companies.filter((c) => c.role === 'admin');
  // 48-screen-layout criterion 11: the remembered company is pre-selected
  const [addCompany, setAddCompany] = useCompanyChoice(me.user.id, adminCompanies);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await reload();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'limit_reached') {
        setError(accountErrorText(err.code, err.body));
      } else {
        setError(err instanceof ApiError ? errorText(err.code) : errorText(undefined));
      }
    }
  }

  const [adding, setAdding] = useState(false);
  const [details, setDetails] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<NumberItem | null>(null);
  // 57-inbox-replies criterion 20
  const [savingTyping, setSavingTyping] = useState<string | null>(null);
  function setTyping(id: string, on: boolean) {
    if (savingTyping) return;
    setSavingTyping(id);
    void run(() => api(`/numbers/${id}`, { method: 'PATCH', body: { showTyping: on } })).finally(
      () => setSavingTyping(null),
    );
  }
  // 58-inbox-queues criterion 3
  const [queues, setQueues] = useState<Queue[] | null>(null);
  useEffect(() => {
    api<Queue[]>('/queues').then(setQueues, () => undefined);
  }, []);
  const [savingQueue, setSavingQueue] = useState<string | null>(null);
  function setQueue(id: string, queueId: string | null) {
    if (savingQueue) return;
    setSavingQueue(id);
    void run(() => api(`/numbers/${id}`, { method: 'PATCH', body: { queueId } })).finally(() =>
      setSavingQueue(null),
    );
  }
  const shown = numbers?.find((n) => n.id === details) ?? null;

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
      <NumbersBanner numbers={numbers} />
      <main className="page numbers">
        <div className="page-title">
          <h1>Números de WhatsApp</h1>
          {adminCompanies.length > 0 && (
            <button className="primary" type="button" onClick={() => setAdding(true)}>
              <Icon name="plus" />
              Novo número
            </button>
          )}
        </div>
        <p className="muted">Acompanhe a conexão e a última atividade de cada número.</p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {failed ? (
          <p className="empty">Não foi possível carregar os números.</p>
        ) : numbers === null ? (
          <p className="empty">Carregando…</p>
        ) : numbers.length === 0 ? (
          <p className="empty">Nenhum número cadastrado.</p>
        ) : (
          <div className="number-cards">
            {numbers.map((n) => {
              const p = progress.byNumber.get(n.id);
              const own = (queues ?? []).filter((q) => q.companyId === n.company.id);
              return (
                <Card
                  key={n.id}
                  label={n.label}
                  className="number-card"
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
                        {numberStatusLabel(n.status)}
                      </span>
                    </>
                  }
                  actions={
                    n.canManage &&
                    (n.desiredState !== 'running' ? (
                      <button type="button" onClick={() => start(n.id)}>
                        Conectar
                      </button>
                    ) : (
                      <button type="button" onClick={() => stop(n.id)}>
                        Parar
                      </button>
                    ))
                  }
                >
                  <dl className="facts">
                    <div>
                      <dt>Empresa</dt>
                      <dd>{n.company.name}</dd>
                    </div>
                    <div>
                      <dt>Telefone</dt>
                      <dd>{n.phone ? `+${n.phone}` : '-'}</dd>
                    </div>
                    <div>
                      <dt>Bot</dt>
                      <dd className="number-bot">
                        {n.botAgent ? (
                          <>
                            <a href={`/bots/${n.botAgent.id}`}>{n.botAgent.name}</a>
                            {!n.botAgent.active && <span className="badge neutral">Inativo</span>}
                          </>
                        ) : (
                          'Sem bot'
                        )}
                        {n.canManage && (
                          <button
                            type="button"
                            className="link"
                            aria-label={`${n.botAgent ? 'Trocar bot' : 'Escolher bot'}: ${n.label}`}
                            onClick={() => setChoosing(n)}
                          >
                            {n.botAgent ? 'Trocar bot' : 'Escolher bot'}
                          </button>
                        )}
                      </dd>
                    </div>
                    {(own.length > 0 || (queues && n.canManage)) && (
                      <div>
                        <dt>Fila</dt>
                        <dd>
                          {!n.canManage ? (
                            (own.find((q) => q.id === n.queueId)?.name ?? 'Sem fila')
                          ) : own.length === 0 ? (
                            <a href="/team?tab=queues">Criar fila</a>
                          ) : (
                            <select
                              aria-label={`Fila: ${n.label}`}
                              value={n.queueId ?? ''}
                              disabled={savingQueue === n.id}
                              onChange={(e) => setQueue(n.id, e.target.value || null)}
                            >
                              <option value="">Sem fila</option>
                              {own.map((q) => (
                                <option key={q.id} value={q.id}>
                                  {q.name}
                                </option>
                              ))}
                            </select>
                          )}
                        </dd>
                      </div>
                    )}
                    <div>
                      <dt>Última atividade</dt>
                      <dd>{n.lastSeenAt ? timeLabel(n.lastSeenAt) : '-'}</dd>
                    </div>
                  </dl>
                  {n.canManage && (
                    <Switch
                      label="Mostrar quando o cliente está digitando"
                      description="Com uma conversa aberta no painel, o celular pode parar de avisar mensagens novas."
                      checked={!!n.showTyping}
                      busy={savingTyping === n.id}
                      onChange={(on) => setTyping(n.id, on)}
                    />
                  )}
                  <div className="history-line">
                    <span>
                      {p
                        ? historyLineText(p)
                        : progress.failed
                          ? HISTORY_PROGRESS_ERROR
                          : 'Histórico: carregando…'}
                    </span>
                    <button type="button" className="link" onClick={() => setDetails(n.id)}>
                      Detalhes
                    </button>
                  </div>
                </Card>
              );
            })}
          </div>
        )}
        {adding && (
          <NewNumberDialog
            companies={adminCompanies}
            company={addCompany}
            onCompany={setAddCompany}
            onClose={() => setAdding(false)}
            onAdded={async () => {
              setAdding(false);
              await reload();
            }}
          />
        )}
        {shown && (
          <Modal
            label="Sincronização do histórico"
            title={`Sincronização do histórico: ${shown.label}`}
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
                    Sincronizar histórico recente
                  </button>
                )}
                <button type="button" onClick={() => setDetails(null)}>
                  Fechar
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
            onCreate={() => setAddCompany(choosing.company.id)}
            onSaved={async () => {
              // another number's dialog may be open by now
              setChoosing((c) => (c?.id === choosing.id ? null : c));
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

/** One number's "Sincronização do histórico" block (criteria 12-14, 16, 18). */
function HistoryBlock({
  progress,
  failed,
  canManage,
}: {
  progress: HistoryProgress | undefined;
  failed: boolean;
  canManage: boolean;
}) {
  if (!progress) {
    return (
      <section className="history-progress" aria-label="Sincronização do histórico">
        <p className="muted">{failed ? HISTORY_PROGRESS_ERROR : 'Carregando…'}</p>
      </section>
    );
  }
  return (
    <section
      className="history-progress"
      aria-label="Sincronização do histórico"
      data-state={progress.state}
    >
      {failed && <span className="error">{HISTORY_PROGRESS_ERROR}</span>}
      <span
        className={
          progress.state === 'error' || progress.state === 'paused'
            ? 'badge warn'
            : progress.state === 'none'
              ? 'badge neutral'
              : 'badge'
        }
      >
        {historyStateText(progress)}
      </span>
      {progress.state === 'waiting' && progress.nextWindowAt && (
        <span>{historyResumeText(progress.nextWindowAt)}</span>
      )}
      <span>{historyBroughtText(progress)}</span>
      {progress.pending > 0 && <span>{historyPendingText(progress.pending)}</span>}
      {progress.failed > 0 && (
        <>
          <span>{historyFailedText(progress.failed)}</span>
          <span className="muted">{historyFailedHint(canManage)}</span>
        </>
      )}
      <span className="muted">{historyRequestsText(progress)}</span>
    </section>
  );
}

/** "Novo número" (criterion 17): stays open with the error when the api refuses. */
function NewNumberDialog({
  companies,
  company,
  onCompany,
  onClose,
  onAdded,
}: {
  companies: Me['companies'];
  company: string;
  onCompany: (id: string) => void;
  onClose: () => void;
  onAdded: () => Promise<void>;
}) {
  const { error, busy, run } = useRunner();

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const label = String(new FormData(e.currentTarget).get('label') ?? '');
    const ok = await run(async () => {
      await api('/numbers', { method: 'POST', body: { companyId: company, label } });
      return true;
    });
    if (ok) await onAdded();
  }

  return (
    <Modal
      label="Novo número"
      title="Novo número"
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="number-form" disabled={busy}>
            <Icon name="plus" />
            Adicionar número
          </button>
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
        </>
      }
    >
      <form id="number-form" className="stack" onSubmit={submit} aria-label="Novo número">
        <label>
          Empresa
          <select
            name="companyId"
            required
            value={company}
            onChange={(e) => onCompany(e.target.value)}
          >
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Apelido do número
          <input name="label" placeholder="Ex.: Vendas" required maxLength={80} />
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
  /** Bots opens on the remembered company: this number's. */
  onCreate: () => void;
  onSaved: () => Promise<void>;
}) {
  const [flows, setFlows] = useState<AgentList['items'] | null>(null);
  const [agentId, setAgentId] = useState(number.botAgent?.id ?? '');
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const companyId = number.company.id;

  useEffect(() => {
    let stop = false;
    api<AgentList>(`/bot-agents?companyId=${companyId}`)
      .then((l) => {
        if (stop) return;
        setFlows(l.items);
        // the card may be older than the list: a flow deleted meanwhile is no choice
        setAgentId((a) => (l.items.some((x) => x.id === a) ? a : ''));
      })
      .catch(() => {
        if (!stop) setError('Não foi possível carregar os bots.');
      });
    return () => {
      stop = true;
    };
  }, [companyId]);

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
      setError(errorText(err instanceof ApiError ? err.code : undefined));
      setBusy(false);
      return;
    }
    await onSaved();
  }

  const none = flows?.length === 0;
  return (
    <Modal
      label={`Bot do número: ${number.label}`}
      title={`Bot do número: ${number.label}`}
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
              Salvar
            </button>
          )}
          <button type="button" onClick={onClose}>
            {none ? 'Fechar' : 'Cancelar'}
          </button>
        </>
      }
    >
      <form id="number-bot-form" className="stack" onSubmit={submit}>
        {none ? (
          <p>
            Esta empresa ainda não tem bots.{' '}
            <a href="/bots" onClick={onCreate}>
              Criar um bot
            </a>
          </p>
        ) : flows ? (
          <>
            <label>
              Bot
              <select
                value={agentId}
                onChange={(e) => {
                  setAgentId(e.target.value);
                  setTouched(true);
                }}
              >
                <option value="">Sem bot</option>
                {flows.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.active ? f.name : `${f.name} (inativo)`}
                  </option>
                ))}
              </select>
            </label>
            <p className="muted">
              Desative a saudação e a mensagem de ausência do app WhatsApp Business neste número
              para o bot não ser interrompido.
            </p>
          </>
        ) : (
          !error && <p className="muted">Carregando…</p>
        )}
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

/** Shows the QR, refreshed every 3 s, until the number is connected (criterion 34). */
function QrPanel({ id, onDone }: { id: string; onDone: () => void }) {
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
    <Modal label="Conectar número" onClose={onDone}>
      <section className="qr" aria-label="Conectar número">
        <strong>{connected ? 'Conectado!' : 'Escaneie o QR com o WhatsApp do celular'}</strong>
        {!connected && (
          <p className="label">WhatsApp → Aparelhos conectados → Conectar um aparelho.</p>
        )}
        {state?.qrSvg && !connected ? (
          // biome-ignore lint/security/noDangerouslySetInnerHtml: SVG generated by the api from the QR payload
          <div className="code" dangerouslySetInnerHTML={{ __html: state.qrSvg }} />
        ) : (
          !connected && <p>Status: {numberStatusLabel(state?.status ?? 'connecting')}…</p>
        )}
        <button type="button" onClick={onDone}>
          Fechar
        </button>
      </section>
    </Modal>
  );
}

/**
 * "Sincronizar histórico recente" (26-history-sync criterion 23): the period and how many
 * conversations; WhatsApp is then asked one conversation at a time, paced (AD-045).
 */
function HistorySyncDialog({
  number,
  onDone,
}: {
  number: { id: string; label: string };
  onDone: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ queued: number }>(`/numbers/${number.id}/history-sync`, {
        method: 'POST',
        body: { days: Number(data.get('days')), conversations: Number(data.get('conversations')) },
      });
      setResult(
        r.queued === 0
          ? 'Nenhuma conversa para sincronizar.'
          : `${r.queued} ${r.queued === 1 ? 'conversa' : 'conversas'} na fila de sincronização.`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? errorText(err.code) : errorText(undefined));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal label="Sincronizar histórico recente" onClose={onDone}>
      <form className="history-sync" onSubmit={submit} aria-label="Sincronizar histórico recente">
        <strong>Sincronizar histórico recente: {number.label}</strong>
        <p className="muted">
          Busca mensagens mais antigas das conversas recentes. Para o número não parecer automação,
          o WhatsApp é consultado aos poucos, uma conversa por vez.
        </p>
        <label>
          Período
          <select name="days" defaultValue="30">
            <option value="7">Últimos 7 dias</option>
            <option value="30">Últimos 30 dias</option>
            <option value="90">Últimos 90 dias</option>
          </select>
        </label>
        <label>
          Conversas
          <input name="conversations" type="number" min={1} max={20} defaultValue={10} required />
        </label>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {result && <p role="status">{result}</p>}
        <div className="actions">
          <button type="button" onClick={onDone}>
            Fechar
          </button>
          <button className="primary" type="submit" disabled={busy || !!result}>
            Sincronizar
          </button>
        </div>
      </form>
    </Modal>
  );
}
