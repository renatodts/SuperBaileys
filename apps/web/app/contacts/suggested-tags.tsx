'use client';

import { Card } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import {
  contactCount,
  type PairTag,
  pairReason,
  pairUseText,
  type SuggestedTag,
  type SuggestionFilter,
  sameTagName,
  suggestionErrorText,
  type TagPair,
  type TagSuggestions,
} from '../../lib/crm';
import type { Me } from '../../lib/types';
import { useRealtime } from '../chrome';
import { useCompanyChoice } from '../company-choice';
import { ConfirmButton, ErrorLine, Modal } from '../ui';
import { ColorSelect, useTags } from './tags';

const textOf = (err: unknown) =>
  err instanceof ApiError
    ? suggestionErrorText(err.code, err.body)
    : suggestionErrorText(undefined);

/** The "Etiquetas sugeridas" tab (64-tag-suggestions criteria 8-13): company admins only. */
export function SuggestedTags({
  companies,
  userId,
  onShowContacts,
}: {
  companies: Me['companies'];
  userId: string;
  onShowContacts: (filter: SuggestionFilter) => void;
}) {
  const [companyId, setCompanyId] = useCompanyChoice(userId, companies);
  const [data, setData] = useState<TagSuggestions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [applying, setApplying] = useState<SuggestedTag | null>(null);
  const [joining, setJoining] = useState<TagPair | null>(null);
  const [busy, setBusy] = useState(false);

  // a slower answer, or one of the company shown before, never replaces a newer one
  const asked = useRef(0);
  const load = useCallback(async () => {
    if (!companyId) return;
    asked.current += 1;
    const mine = asked.current;
    try {
      const next = await api<TagSuggestions>(
        `/tag-suggestions?companyId=${encodeURIComponent(companyId)}`,
      );
      if (mine !== asked.current) return;
      setData(next);
      setError(null);
    } catch (err) {
      if (mine === asked.current) setError(textOf(err));
    }
  }, [companyId]);
  useEffect(() => {
    setData(null);
    setDone(null);
    void load();
  }, [load]);
  useRealtime(
    (e) => {
      if (e.kind === 'contact') void load();
    },
    () => void load(),
  );

  async function dismiss(path: string) {
    if (busy) return;
    setBusy(true);
    setDone(null);
    let failed: string | null = null;
    try {
      await api(path, { method: 'POST' });
    } catch (err) {
      failed = textOf(err);
    }
    await load();
    if (failed) setError(failed);
    setBusy(false);
  }

  return (
    <section className="suggested-tags" aria-label="Etiquetas sugeridas">
      {companies.length > 1 && (
        <div className="contact-filters">
          <select
            aria-label="Empresa"
            value={companyId}
            onChange={(e) => setCompanyId(e.target.value)}
          >
            {companies.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
      )}
      <ErrorLine error={error} />
      {done && (
        <p className="ok" role="status">
          {done} Para os agentes de IA usarem a etiqueta, marque-a em{' '}
          <a href="/bots/ai">Agentes de IA</a>.
        </p>
      )}
      {!data && !error && (
        <p className="muted" aria-busy="true">
          Carregando sugestões…
        </p>
      )}
      {data && (
        <>
          <Card
            title="Novas etiquetas"
            description="Nomes que os agentes de IA sugeriram durante as conversas."
          >
            {data.full && (
              <p className="notice">
                Há sugestões demais em aberto. Aplique ou descarte algumas para receber novas.
              </p>
            )}
            {data.names.length === 0 ? (
              <p className="empty">Nenhuma etiqueta sugerida.</p>
            ) : (
              <ul className="history-list suggestion-list">
                {data.names.map((s) => (
                  <li key={s.id}>
                    <div className="suggestion-name">
                      <strong>{s.name}</strong>
                      <span className="muted">{contactCount(s.contacts)}</span>
                    </div>
                    <div className="row-actions">
                      <button type="button" className="primary" onClick={() => setApplying(s)}>
                        Aplicar
                      </button>
                      <button
                        type="button"
                        onClick={() => onShowContacts({ id: s.id, name: s.name, companyId })}
                      >
                        Ver contatos
                      </button>
                      <ConfirmButton
                        label="Descartar"
                        question={`Descartar a sugestão ${s.name}? Nenhum contato recebe a etiqueta.`}
                        onConfirm={() => dismiss(`/tag-suggestions/${s.id}/dismiss`)}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card
            title="Etiquetas parecidas"
            description="Etiquetas que talvez queiram dizer a mesma coisa."
          >
            {data.pairs.length === 0 ? (
              <p className="empty">Nenhuma etiqueta parecida.</p>
            ) : (
              <ul className="history-list suggestion-list">
                {data.pairs.map((p) => (
                  <li key={p.id}>
                    <div className="suggestion-name">
                      <span className="chips">
                        {p.tags.map((t) => (
                          <span key={t.id} className={`chip tag-${t.color}`}>
                            {t.name}
                          </span>
                        ))}
                      </span>
                      <span className="muted">{pairReason(p.reason)}</span>
                    </div>
                    <div className="row-actions">
                      <button type="button" className="primary" onClick={() => setJoining(p)}>
                        Juntar
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void dismiss(`/tag-merges/${p.id}/dismiss`)}
                      >
                        Manter separadas
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </>
      )}
      {applying && (
        <ApplyDialog
          suggestion={applying}
          companyId={companyId}
          onClose={() => setApplying(null)}
          onStale={load}
          onDone={(text) => {
            setApplying(null);
            setDone(text);
            void load();
          }}
        />
      )}
      {joining && (
        <JoinDialog
          pair={joining}
          onClose={() => setJoining(null)}
          onStale={load}
          onDone={(text) => {
            setJoining(null);
            setDone(text);
            void load();
          }}
        />
      )}
    </section>
  );
}

function ApplyDialog({
  suggestion,
  companyId,
  onClose,
  onStale,
  onDone,
}: {
  suggestion: SuggestedTag;
  companyId: string;
  onClose: () => void;
  onStale: () => Promise<void>;
  onDone: (text: string) => void;
}) {
  const { tags } = useTags(companyId);
  const [name, setName] = useState(suggestion.name);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const existing = tags?.find((t) => sameTagName(t.name, name));

  async function apply(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const color = String(new FormData(e.currentTarget).get('color') ?? 'gray');
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ name: string; contacts: number }>(
        `/tag-suggestions/${suggestion.id}/apply`,
        { method: 'POST', body: { name, color } },
      );
      onDone(`Etiqueta ${r.name} aplicada em ${contactCount(r.contacts)}.`);
    } catch (err) {
      setError(textOf(err));
      setBusy(false);
      await onStale();
    }
  }

  return (
    <Modal
      label="Aplicar etiqueta"
      title="Aplicar etiqueta"
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="suggestion-apply" disabled={busy}>
            {busy ? 'Aplicando…' : 'Aplicar etiqueta'}
          </button>
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
        </>
      }
    >
      <form
        id="suggestion-apply"
        className="stack"
        onSubmit={(e) => void apply(e)}
        aria-label="Aplicar etiqueta"
      >
        <p>Os contatos da sugestão ({suggestion.contacts}) recebem esta etiqueta.</p>
        <label>
          Nome da etiqueta
          <input
            name="name"
            required
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </label>
        {existing ? (
          <p aria-live="polite">
            A etiqueta <span className={`chip tag-${existing.color}`}>{existing.name}</span> já
            existe e será usada, com a cor que tem.
          </p>
        ) : (
          <ColorSelect name="color" defaultValue="gray" />
        )}
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

function JoinDialog({
  pair,
  onClose,
  onStale,
  onDone,
}: {
  pair: TagPair;
  onClose: () => void;
  onStale: () => Promise<void>;
  onDone: (text: string) => void;
}) {
  const [first, second] = pair.tags;
  const [keepId, setKeepId] = useState(first.id);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [keep, other] = keepId === first.id ? [first, second] : [second, first];
  const gained = other.contacts - pair.both;
  const uses = pairUseText(other);

  async function join() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ name: string; contacts: number }>(`/tag-merges/${pair.id}/apply`, {
        method: 'POST',
        body: { keepId },
      });
      onDone(`Etiquetas juntadas em ${r.name}.`);
    } catch (err) {
      setError(textOf(err));
      setBusy(false);
      await onStale();
    }
  }

  return (
    <Modal label="Juntar etiquetas" title="Juntar etiquetas" size="wide" onClose={onClose}>
      <fieldset className="merge-sides" disabled={busy}>
        <legend>Qual etiqueta fica?</legend>
        {pair.tags.map((t: PairTag) => (
          <label key={t.id} className="merge-side">
            <input
              type="radio"
              name="tag-keep"
              checked={t.id === keepId}
              onChange={() => setKeepId(t.id)}
            />
            <span>
              <span className={`chip tag-${t.color}`}>{t.name}</span>
              <span className="muted">{contactCount(t.contacts)}</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="merge-result">
        <p>
          {gained > 0
            ? `${contactCount(gained)} ${gained === 1 ? 'recebe' : 'recebem'} a etiqueta ${keep.name}`
            : 'Nenhum contato novo recebe a etiqueta que fica'}
          , e a etiqueta {other.name} deixa de existir.
        </p>
        {uses.map((u) => (
          <p key={u}>{u}</p>
        ))}
        <p>
          <strong>A união não pode ser desfeita.</strong>
        </p>
      </div>
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="button" className="danger" disabled={busy} onClick={() => void join()}>
          {busy ? 'Juntando…' : 'Juntar etiquetas'}
        </button>
        <button type="button" disabled={busy} onClick={onClose}>
          Cancelar
        </button>
      </div>
    </Modal>
  );
}
