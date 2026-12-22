'use client';

import { ChipsInput } from '@superbaileys/ui';
import { useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import { crmErrorText, TAG_COLORS, type TagDef, type TagView } from '../../lib/crm';
import type { Me } from '../../lib/types';
import { useRealtime } from '../chrome';
import { useCompanyChoice } from '../company-choice';
import { ConfirmButton, ErrorLine, Modal } from '../ui';
import { Icon } from '../visual';

type CompanyTag = TagDef & { companyId: string };

/** Tags of one company, or of every company in view, refetched on `contact` events. */
export function useTags(companyId: string | null) {
  const [tags, setTags] = useState<CompanyTag[] | null>(null);
  const load = useCallback(async () => {
    // '' = the page's company is not chosen yet (48-screen-layout criterion 11); null = every company
    if (companyId === '') return;
    try {
      setTags(
        await api<CompanyTag[]>(
          companyId ? `/tags?companyId=${encodeURIComponent(companyId)}` : '/tags',
        ),
      );
    } catch {
      setTags([]);
    }
  }, [companyId]);
  useEffect(() => {
    void load();
  }, [load]);
  useRealtime(
    (e) => {
      if (e.kind === 'contact' && !e.contactId) void load();
    },
    () => void load(),
  );
  return { tags, reload: load };
}

export function errorOf(err: unknown): string {
  return err instanceof ApiError ? crmErrorText(err.code, err.body) : crmErrorText(undefined);
}

/** A contact's tags with remove buttons and a picker of the company's other tags (criterion 18). */
export function TagEditor({
  contactId,
  companyId,
  tags,
  onChanged,
}: {
  contactId: string;
  companyId: string;
  tags: TagView[];
  onChanged: () => void;
}) {
  const { tags: all } = useTags(companyId);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function set(tagId: string, on: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api(`/contacts/${contactId}/tags/${tagId}`, { method: on ? 'PUT' : 'DELETE' });
      onChanged();
    } catch (err) {
      setError(errorOf(err));
    } finally {
      setBusy(false);
    }
  }

  const chip = (t: TagView) => ({ id: t.id, label: t.name, className: `tag-${t.color}` });
  return (
    <div className="tag-editor">
      {all && all.length === 0 && tags.length === 0 ? (
        <span className="muted">A empresa ainda não tem etiquetas.</span>
      ) : (
        // 48-screen-layout criterion 10: restricted chips with the tags' ids; each change saves
        <ChipsInput
          label="Etiquetas do contato"
          placeholder="Adicionar etiqueta"
          restricted
          suggestions={(all ?? []).map(chip)}
          items={tags.map(chip)}
          onChange={(items) => {
            if (busy) return;
            const added = items.find((c) => c.id && !tags.some((t) => t.id === c.id));
            const removed = tags.find((t) => !items.some((c) => c.id === t.id));
            if (added?.id) void set(added.id, true);
            else if (removed) void set(removed.id, false);
          }}
        />
      )}
      <ErrorLine error={error} />
    </div>
  );
}

/** The "Etiquetas" tab (criteria 14-17): company admins and masters only. */
export function TagsAdmin({ companies, userId }: { companies: Me['companies']; userId: string }) {
  const [companyId, setCompanyId] = useCompanyChoice(userId, companies);
  const { tags, reload } = useTags(companyId);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  // "Nova etiqueta" in a dialog (48-screen-layout criterion 19)
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);

  function closeCreate() {
    setCreating(false);
    setError(null);
  }

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await reload();
      return true;
    } catch (err) {
      setError(errorOf(err));
      return false;
    }
  }

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    setBusy(true);
    const ok = await run(() =>
      api('/tags', {
        method: 'POST',
        body: {
          companyId,
          name: String(data.get('name') ?? ''),
          color: String(data.get('color') ?? 'gray'),
        },
      }),
    );
    setBusy(false);
    if (ok) closeCreate();
  }

  async function save(e: React.FormEvent<HTMLFormElement>, id: string) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const ok = await run(() =>
      api(`/tags/${id}`, {
        method: 'PATCH',
        body: { name: String(data.get('name') ?? ''), color: String(data.get('color') ?? '') },
      }),
    );
    if (ok) setEditing(null);
  }

  return (
    <section aria-label="Etiquetas da empresa">
      <div className="contact-filters">
        {companies.length > 1 && (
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
        )}
        <button className="primary" type="button" onClick={() => setCreating(true)}>
          <Icon name="plus" />
          Nova etiqueta
        </button>
      </div>
      {creating && (
        <Modal
          label="Nova etiqueta"
          title="Nova etiqueta"
          onClose={closeCreate}
          footer={
            <>
              <button className="primary" type="submit" form="tag-create" disabled={busy}>
                Criar etiqueta
              </button>
              <button type="button" onClick={closeCreate}>
                Cancelar
              </button>
            </>
          }
        >
          <form id="tag-create" className="stack" onSubmit={create} aria-label="Nova etiqueta">
            <label>
              Nome da etiqueta
              <input name="name" required maxLength={40} placeholder="Ex.: VIP" />
            </label>
            <ColorSelect name="color" defaultValue="gray" />
            <ErrorLine error={error} />
          </form>
        </Modal>
      )}
      {!creating && <ErrorLine error={error} />}
      {!tags && <p className="muted">Carregando etiquetas…</p>}
      {tags && tags.length === 0 && <p className="empty">Nenhuma etiqueta ainda.</p>}
      {tags && tags.length > 0 && (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Etiqueta</th>
                <th scope="col">Contatos</th>
                <th scope="col">
                  <span className="sr">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {tags.map((t) =>
                editing === t.id ? (
                  <tr key={t.id} className="editing">
                    <td colSpan={3}>
                      <form
                        className="inline"
                        onSubmit={(e) => void save(e, t.id)}
                        aria-label={`Editar ${t.name}`}
                      >
                        <label>
                          Nome
                          <input name="name" defaultValue={t.name} required maxLength={40} />
                        </label>
                        <ColorSelect name="color" defaultValue={t.color} />
                        <button className="primary" type="submit">
                          Salvar
                        </button>
                        <button type="button" onClick={() => setEditing(null)}>
                          Cancelar
                        </button>
                      </form>
                    </td>
                  </tr>
                ) : (
                  <tr key={t.id}>
                    <td>
                      <span className={`chip tag-${t.color}`}>{t.name}</span>
                    </td>
                    <td>{t.contacts}</td>
                    <td>
                      <span className="row-actions">
                        <button type="button" onClick={() => setEditing(t.id)}>
                          Editar
                        </button>
                        <ConfirmButton
                          label="Excluir"
                          question={`Excluir a etiqueta ${t.name}? Ela será removida de ${t.contacts} ${t.contacts === 1 ? 'contato' : 'contatos'}.`}
                          onConfirm={() =>
                            void run(() => api(`/tags/${t.id}`, { method: 'DELETE' }))
                          }
                        />
                      </span>
                    </td>
                  </tr>
                ),
              )}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function ColorSelect({ name, defaultValue }: { name: string; defaultValue: string }) {
  return (
    <label>
      Cor
      <select name={name} defaultValue={defaultValue}>
        {TAG_COLORS.map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
    </label>
  );
}
