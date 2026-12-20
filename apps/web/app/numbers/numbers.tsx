'use client';

import { useEffect, useState } from 'react';
import { accountErrorText } from '../../lib/accounts';
import { ApiError, api } from '../../lib/client';
import { errorText, numberStatusLabel, timeLabel } from '../../lib/format';
import type { Me } from '../../lib/types';
import { NumbersBanner, TopBar, useNumbers, useRealtime } from '../chrome';

export function Numbers({ me }: { me: Me }) {
  const { numbers, failed, reload } = useNumbers();
  const [connecting, setConnecting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useRealtime(
    (e) => {
      if (e.kind === 'number') void reload();
    },
    () => void reload(),
  );

  const adminCompanies = me.companies.filter((c) => c.role === 'admin');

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
      <main className="numbers">
        <h1>Números de WhatsApp</h1>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {adminCompanies.length > 0 && (
          <form onSubmit={add} aria-label="Adicionar número">
            <select name="companyId" aria-label="Empresa" required>
              {adminCompanies.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <input
              name="label"
              placeholder="Apelido do número (ex.: Vendas)"
              required
              maxLength={80}
            />
            <button type="submit">Adicionar número</button>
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
                <th>Última atividade</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {numbers.map((n) => (
                <tr key={n.id}>
                  <td>{n.company.name}</td>
                  <td>{n.label}</td>
                  <td>{n.phone ? `+${n.phone}` : '-'}</td>
                  <td className={n.problem ? 'problem' : undefined}>
                    {numberStatusLabel(n.status)}
                  </td>
                  <td>{n.lastSeenAt ? timeLabel(n.lastSeenAt) : '-'}</td>
                  <td>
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
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {connecting && <QrPanel id={connecting} onDone={() => setConnecting(null)} />}
      </main>
    </div>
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
  );
}
