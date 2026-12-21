'use client';

import { useEffect, useState } from 'react';
import { api } from '../../../lib/client';
import { type AgencyToolItem, setHiddenItem } from '../../../lib/mcp';
import { ErrorLine } from '../../ui';

/**
 * "Default tools" for the whole agency (35-mcp-servers criterion 25): a master hides a default
 * tool from every company and agent of the agency. Agency-wide, so it lives here and not on
 * each agent's page.
 */
export function AgencyTools() {
  const [items, setItems] = useState<AgencyToolItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api<AgencyToolItem[]>('/agency-ai-hidden/tools')
      .then(setItems)
      .catch(() => setFailed(true));
  }, []);

  // the box follows the api: it changes only after the save answered OK (38 criterion 2)
  async function toggle(id: string, show: boolean) {
    setBusy(id);
    setError(null);
    try {
      const h = await setHiddenItem(api, 'tools', id, !show);
      setItems((prev) => prev?.map((t) => ({ ...t, hidden: h.tools.includes(t.id) })) ?? prev);
    } catch {
      setError('Não foi possível salvar. Tente de novo.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="bot-box agency-tools" aria-label="Ferramentas padrão da agência">
      <h2>Ferramentas padrão</h2>
      <p className="muted">
        Escolha as ferramentas padrão que os agentes de IA das empresas da agência podem usar.
      </p>
      <ErrorLine error={failed ? 'Não foi possível carregar as ferramentas.' : null} />
      {!failed && !items && <p className="muted">Carregando ferramentas…</p>}
      {items?.map((t) => (
        <label key={t.id} className="tool-row">
          <input
            type="checkbox"
            checked={!t.hidden}
            disabled={busy !== null}
            aria-busy={busy === t.id}
            onChange={(e) => void toggle(t.id, e.target.checked)}
          />
          <span>
            <b>{t.label}</b>
            <span className="muted"> · {t.about}</span>
            {t.reason && <span className="tool-reason">{t.reason}</span>}
          </span>
        </label>
      ))}
      <ErrorLine error={error} />
    </section>
  );
}
