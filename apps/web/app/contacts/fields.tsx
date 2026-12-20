'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client';
import {
  changedFields,
  FIELD_TYPES,
  type FieldDef,
  fieldValueLabel,
  keyFromLabel,
} from '../../lib/crm';
import type { Me } from '../../lib/types';
import { useRealtime } from '../chrome';
import { ConfirmButton, ErrorLine } from '../ui';
import { errorOf } from './tags';

type CompanyField = FieldDef & { companyId: string; contacts: number };

function useFields(companyId: string) {
  const [fields, setFields] = useState<CompanyField[] | null>(null);
  const load = useCallback(async () => {
    try {
      setFields(await api<CompanyField[]>(`/custom-fields?companyId=${companyId}`));
    } catch {
      setFields([]);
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
  return { fields, reload: load };
}

/** The value a form input holds for a stored value. */
const inputValue = (v: unknown) =>
  v === undefined || v === null
    ? ''
    : typeof v === 'number'
      ? String(v).replace('.', ',')
      : String(v);

/**
 * A contact's fields (criteria 26, 27): read view, and an edit form with an input per type.
 * Only the values that changed are sent; the api validates them.
 */
export function FieldsEditor({
  contactId,
  definitions,
  values,
  onSaved,
}: {
  contactId: string;
  definitions: FieldDef[];
  values: Record<string, unknown>;
  onSaved: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  // What the fields held when editing started: only what the user changed is sent, so a value a
  // colleague saved meanwhile is never put back (criterion 48, review finding 2).
  const [base, setBase] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (definitions.length === 0) {
    return <p className="muted">A empresa ainda não tem campos personalizados.</p>;
  }

  function start() {
    const current = Object.fromEntries(definitions.map((d) => [d.key, inputValue(values[d.key])]));
    setDraft(current);
    setBase(current);
    setError(null);
    setEditing(true);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const fields = changedFields(
      definitions.map((d) => d.key),
      base,
      draft,
    );
    if (Object.keys(fields).length === 0) {
      setEditing(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/contacts/${contactId}`, { method: 'PATCH', body: { fields } });
      setEditing(false);
      onSaved();
    } catch (err) {
      setError(errorOf(err));
    } finally {
      setBusy(false);
    }
  }

  if (!editing) {
    return (
      <div>
        <dl className="field-list">
          {definitions.map((d) => (
            <div key={d.id}>
              <dt>{d.label}</dt>
              <dd>{fieldValueLabel(d, values[d.key]) || <span className="muted">—</span>}</dd>
            </div>
          ))}
        </dl>
        <button type="button" onClick={start}>
          Editar campos
        </button>
      </div>
    );
  }

  return (
    <form className="field-form" onSubmit={save} aria-label="Editar campos">
      {definitions.map((d) => {
        const value = draft[d.key] ?? '';
        const set = (v: string) => setDraft((prev) => ({ ...prev, [d.key]: v }));
        const inputId = `field-${contactId}-${d.key}`;
        return (
          <div key={d.id} className="field">
            <label htmlFor={inputId}>{d.label}</label>
            {d.type === 'select' ? (
              <select id={inputId} value={value} onChange={(e) => set(e.target.value)}>
                <option value="">—</option>
                {value && !d.options.includes(value) && (
                  <option value={value}>{value} (opção removida)</option>
                )}
                {d.options.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id={inputId}
                type={d.type === 'date' ? 'date' : 'text'}
                inputMode={d.type === 'number' ? 'decimal' : undefined}
                maxLength={d.type === 'text' ? 500 : 40}
                value={value}
                onChange={(e) => set(e.target.value)}
              />
            )}
          </div>
        );
      })}
      <ErrorLine error={error} />
      <div className="row-actions">
        <button className="primary" type="submit" disabled={busy}>
          Salvar campos
        </button>
        <button type="button" onClick={() => setEditing(false)}>
          Cancelar
        </button>
      </div>
    </form>
  );
}

/** The "Campos" tab (criteria 22-25): company admins and masters only. */
export function FieldsAdmin({ companies }: { companies: Me['companies'] }) {
  const [companyId, setCompanyId] = useState(companies[0]?.id ?? '');
  const { fields, reload } = useFields(companyId);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [keyTouched, setKeyTouched] = useState(false);
  const [type, setType] = useState<FieldDef['type']>('text');
  const [options, setOptions] = useState('');
  const [editing, setEditing] = useState<string | null>(null);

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

  const optionList = (text: string) =>
    text
      .split('\n')
      .map((o) => o.trim())
      .filter(Boolean);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    const ok = await run(() =>
      api('/custom-fields', {
        method: 'POST',
        body: {
          companyId,
          key,
          label,
          type,
          ...(type === 'select' ? { options: optionList(options) } : {}),
        },
      }),
    );
    if (ok) {
      setLabel('');
      setKey('');
      setKeyTouched(false);
      setOptions('');
      setType('text');
    }
  }

  async function save(e: React.FormEvent<HTMLFormElement>, f: CompanyField) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const ok = await run(() =>
      api(`/custom-fields/${f.id}`, {
        method: 'PATCH',
        body: {
          label: String(data.get('label') ?? ''),
          ...(f.type === 'select'
            ? { options: optionList(String(data.get('options') ?? '')) }
            : {}),
        },
      }),
    );
    if (ok) setEditing(null);
  }

  return (
    <section aria-label="Campos da empresa">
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
      <form className="inline" onSubmit={create} aria-label="Novo campo">
        <label>
          Nome do campo
          <input
            required
            maxLength={40}
            value={label}
            placeholder="Ex.: CPF"
            onChange={(e) => {
              setLabel(e.target.value);
              if (!keyTouched) setKey(keyFromLabel(e.target.value));
            }}
          />
        </label>
        <label>
          Chave (coluna no CSV)
          <input
            required
            maxLength={40}
            pattern="[a-z][a-z0-9_]{0,39}"
            title="Letras minúsculas sem acento, números e _, começando por letra"
            value={key}
            onChange={(e) => {
              setKey(e.target.value);
              setKeyTouched(true);
            }}
          />
        </label>
        <label>
          Tipo
          <select value={type} onChange={(e) => setType(e.target.value as FieldDef['type'])}>
            {FIELD_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </label>
        {type === 'select' && (
          <label>
            Opções (uma por linha)
            <textarea
              required
              rows={3}
              value={options}
              onChange={(e) => setOptions(e.target.value)}
            />
          </label>
        )}
        <button className="primary" type="submit">
          Criar campo
        </button>
      </form>
      <ErrorLine error={error} />
      {!fields && <p className="muted">Carregando campos…</p>}
      {fields && fields.length === 0 && <p className="empty">Nenhum campo ainda.</p>}
      {fields && fields.length > 0 && (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">Campo</th>
                <th scope="col">Chave</th>
                <th scope="col">Tipo</th>
                <th scope="col">Contatos</th>
                <th scope="col">
                  <span className="sr">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {fields.map((f, i) =>
                editing === f.id ? (
                  <tr key={f.id} className="editing">
                    <td colSpan={5}>
                      <form
                        className="inline"
                        onSubmit={(e) => void save(e, f)}
                        aria-label={`Editar ${f.label}`}
                      >
                        <label>
                          Nome do campo
                          <input name="label" defaultValue={f.label} required maxLength={40} />
                        </label>
                        {f.type === 'select' && (
                          <label>
                            Opções (uma por linha)
                            <textarea
                              name="options"
                              rows={4}
                              defaultValue={f.options.join('\n')}
                              required
                            />
                          </label>
                        )}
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
                  <tr key={f.id}>
                    <td>
                      {f.label}
                      {f.type === 'select' && <div className="muted">{f.options.join(', ')}</div>}
                    </td>
                    <td>
                      <code>{f.key}</code>
                    </td>
                    <td>{FIELD_TYPES.find((t) => t.value === f.type)?.label}</td>
                    <td>{f.contacts}</td>
                    <td>
                      <span className="row-actions">
                        <button
                          type="button"
                          aria-label={`Subir ${f.label}`}
                          disabled={i === 0}
                          onClick={() =>
                            void run(() =>
                              api(`/custom-fields/${f.id}`, {
                                method: 'PATCH',
                                body: { move: 'up' },
                              }),
                            )
                          }
                        >
                          ↑
                        </button>
                        <button
                          type="button"
                          aria-label={`Descer ${f.label}`}
                          disabled={i === fields.length - 1}
                          onClick={() =>
                            void run(() =>
                              api(`/custom-fields/${f.id}`, {
                                method: 'PATCH',
                                body: { move: 'down' },
                              }),
                            )
                          }
                        >
                          ↓
                        </button>
                        <button type="button" onClick={() => setEditing(f.id)}>
                          Editar
                        </button>
                        <ConfirmButton
                          label="Excluir"
                          question={`Excluir o campo ${f.label}? O valor dele será apagado de ${f.contacts} ${f.contacts === 1 ? 'contato' : 'contatos'}.`}
                          onConfirm={() =>
                            void run(() => api(`/custom-fields/${f.id}`, { method: 'DELETE' }))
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
