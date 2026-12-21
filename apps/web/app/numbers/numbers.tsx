'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { accountErrorText } from '../../lib/accounts';
import { ApiError, api } from '../../lib/client';
import { errorText, numberStatusLabel, timeLabel } from '../../lib/format';
import {
  HISTORY_PROGRESS_ERROR,
  type HistoryProgress,
  historyBroughtText,
  historyFailedHint,
  historyFailedText,
  historyLive,
  historyPendingText,
  historyRequestsText,
  historyResumeText,
  historyStateText,
} from '../../lib/history';
import type { Me } from '../../lib/types';
import { NumbersBanner, TopBar, useNumbers, useRealtime } from '../chrome';
import { useCompanyChoice } from '../company-choice';
import { Modal } from '../ui';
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

  async function add(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    await run(() =>
      api('/numbers', {
        method: 'POST',
        body: { companyId: String(data.get('companyId')), label: String(data.get('label') ?? '') },
      }),
    );
    form.reset();
  }

  return (
    <div className="app">
      <TopBar me={me} current="numbers" />
      <NumbersBanner numbers={numbers} />
      <main className="page numbers">
        <h1>Números de WhatsApp</h1>
        <p className="muted">Acompanhe a conexão e a última atividade de cada número.</p>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {adminCompanies.length > 0 && (
          <form className="inline" onSubmit={add} aria-label="Adicionar número">
            <label>
              Empresa
              <select
                name="companyId"
                aria-label="Empresa"
                required
                value={addCompany}
                onChange={(e) => setAddCompany(e.target.value)}
              >
                {adminCompanies.map((c) => (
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
            <button className="primary" type="submit">
              <Icon name="plus" />
              Adicionar número
            </button>
          </form>
        )}
        {failed ? (
          <p className="empty">Não foi possível carregar os números.</p>
        ) : numbers === null ? (
          <p className="empty">Carregando…</p>
        ) : numbers.length === 0 ? (
          <p className="empty">Nenhum número cadastrado.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Empresa</th>
                <th>Número</th>
                <th>Telefone</th>
                <th>Status</th>
                <th>Bot</th>
                <th>Última atividade</th>
                <th>Histórico</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {numbers.map((n) => (
                <tr key={n.id}>
                  <td data-label="Empresa">{n.company.name}</td>
                  <td data-label="Número">{n.label}</td>
                  <td data-label="Telefone">{n.phone ? `+${n.phone}` : '-'}</td>
                  <td data-label="Status">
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
                  </td>
                  <td data-label="Bot">
                    {n.botAgent ? <a href={`/bots/${n.botAgent.id}`}>{n.botAgent.name}</a> : '-'}
                  </td>
                  <td data-label="Última atividade">
                    {n.lastSeenAt ? timeLabel(n.lastSeenAt) : '-'}
                  </td>
                  <td data-label="Histórico">
                    <HistoryBlock
                      progress={progress.byNumber.get(n.id)}
                      failed={progress.failed}
                      canManage={n.canManage}
                    />
                  </td>
                  <td data-label="">
                    {n.canManage &&
                      (n.desiredState !== 'running' ? (
                        <button
                          type="button"
                          onClick={() =>
                            void run(async () => {
                              await api(`/numbers/${n.id}/start`, { method: 'POST' });
                              setConnecting(n.id);
                            })
                          }
                        >
                          Conectar
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() =>
                            void run(async () => {
                              await api(`/numbers/${n.id}/stop`, { method: 'POST' });
                              if (connecting === n.id) setConnecting(null);
                            })
                          }
                        >
                          Parar
                        </button>
                      ))}
                    {n.canManage && n.status === 'connected' && (
                      <button
                        type="button"
                        onClick={() => setSyncing({ id: n.id, label: n.label })}
                      >
                        Sincronizar histórico recente
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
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
      <strong>Sincronização do histórico</strong>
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
