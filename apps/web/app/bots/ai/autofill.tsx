'use client';

import { useEffect, useState } from 'react';
import { api } from '../../../lib/client';

/**
 * "Preenchimento automático pela IA" of one company (34-ai-extra-tools criterion 9): company
 * admins and agency masters. "Salvo." only after the api answered OK.
 */
export function CompanyAutofill({ companyId }: { companyId: string }) {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setEnabled(null);
    setFailed(false);
    setNotice(null);
    setError(null);
    api<{ enabled: boolean }>(`/companies/${companyId}/ai-autofill`)
      .then((r) => {
        if (live) setEnabled(r.enabled);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [companyId]);

  async function toggle(next: boolean) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await api<{ enabled: boolean }>(`/companies/${companyId}/ai-autofill`, {
        method: 'PUT',
        body: { enabled: next },
      });
      setEnabled(r.enabled);
      setNotice('Salvo.');
    } catch {
      setError('Não foi possível salvar.');
    } finally {
      setBusy(false);
    }
  }

  if (failed) return <p className="error">Não foi possível carregar o preenchimento automático.</p>;
  return (
    <section className="ai-autofill" aria-label="Preenchimento automático pela IA">
      <label className="check">
        <input
          type="checkbox"
          checked={enabled ?? false}
          disabled={busy || enabled === null}
          onChange={(e) => void toggle(e.target.checked)}
        />
        Preenchimento automático pela IA
      </label>
      <span className="muted">
        Desligado, nenhum agente de IA salva campos nem mexe em etiquetas dos contatos desta
        empresa.
      </span>
      {notice && (
        <span className="notice" role="status">
          {notice}
        </span>
      )}
      {error && (
        <span className="error" role="alert">
          {error}
        </span>
      )}
    </section>
  );
}
