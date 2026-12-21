'use client';

import { Card, ChipsInput, chipLabels, chipsOf, SidePanel, SortableList } from '@superbaileys/ui';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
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
import { useCompanyChoice } from '../company-choice';
import { ConfirmButton, ErrorLine, Modal } from '../ui';
import { Icon } from '../visual';
import { errorOf } from './tags';

type CompanyField = FieldDef & { companyId: string; contacts: number };

function useFields(companyId: string) {
  const [fields, setFields] = useState<CompanyField[] | null>(null);
  const load = useCallback(async () => {
    try {
      if (!companyId) return;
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
  card,
}: {
  contactId: string;
  definitions: FieldDef[];
  values: Record<string, unknown>;
  onSaved: () => void;
  /** The contact page's "Campos" card, "Editar campos" in its header (48-screen-layout 14). */
  card?: boolean;
}) {
  const frame = (body: ReactNode, action?: ReactNode) =>
    card ? (
      <Card title="Campos" actions={action} className="contact-fields">
        {body}
      </Card>
    ) : (
      <div>
        {body}
        {action}
      </div>
    );
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<Record<string, string>>({});
  // What the fields held when editing started: only what the user changed is sent, so a value a
  // colleague saved meanwhile is never put back (criterion 48, review finding 2).
  const [base, setBase] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (definitions.length === 0) {
    return frame(<p className="muted">A empresa ainda não tem campos personalizados.</p>);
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
    return frame(
      <dl className="field-list">
        {definitions.map((d) => (
          <div key={d.id}>
            <dt>{d.label}</dt>
            <dd>{fieldValueLabel(d, values[d.key]) || <span className="muted">—</span>}</dd>
          </div>
        ))}
      </dl>,
      <button type="button" onClick={start}>
        Editar campos
      </button>,
    );
  }

  return frame(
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
    </form>,
  );
}

/** The "Campos" tab (criteria 22-25): company admins and masters only. */
/** A select field's options may hold commas ("Campinas, SP"): only a line break splits them (break H4). */
const OPTION_SEPARATORS = ['\n'];

export function FieldsAdmin({ companies, userId }: { companies: Me['companies']; userId: string }) {
  const [companyId, setCompanyId] = useCompanyChoice(userId, companies);
  const { fields, reload } = useFields(companyId);
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [keyTouched, setKeyTouched] = useState(false);
  const [type, setType] = useState<FieldDef['type']>('text');
  const [options, setOptions] = useState<string[]>([]);
  // "Novo campo" in a dialog (48-screen-layout criterion 18)
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);
  // the field open in the side panel and its form (41-base-components criterion 9)
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<{ label: string; options: string[] }>({
    label: '',
    options: [],
  });
  const [askDiscard, setAskDiscard] = useState<string | null>(null);
  const editingField = fields?.find((f) => f.id === editing) ?? null;
  const dirty =
    !!editingField &&
    (draft.label !== editingField.label ||
      (editingField.type === 'select' &&
        draft.options.join('\n') !== editingField.options.join('\n')));

  function openEditor(f: CompanyField) {
    setDraft({ label: f.label, options: f.options });
    setEditing(f.id);
  }

  /** "Editar" on a field: never throws away what was typed for another one without asking. */
  function edit(f: CompanyField) {
    if (editing === f.id) return;
    if (dirty) setAskDiscard(f.id);
    else openEditor(f);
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

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const ok = await run(() =>
      api('/custom-fields', {
        method: 'POST',
        body: {
          companyId,
          key,
          label,
          type,
          ...(type === 'select' ? { options } : {}),
        },
      }),
    );
    setBusy(false);
    if (ok) closeCreate();
  }

  function closeCreate() {
    setCreating(false);
    setError(null);
    setLabel('');
    setKey('');
    setKeyTouched(false);
    setOptions([]);
    setType('text');
  }

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = editingField;
    if (!f) return;
    const ok = await run(() =>
      api(`/custom-fields/${f.id}`, {
        method: 'PATCH',
        body: {
          label: draft.label,
          ...(f.type === 'select' ? { options: draft.options } : {}),
        },
      }),
    );
    if (ok) setEditing(null);
  }

  return (
    <section aria-label="Campos da empresa">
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
          Novo campo
        </button>
      </div>
      {creating && (
        <Modal
          label="Novo campo"
          title="Novo campo"
          onClose={closeCreate}
          footer={
            <>
              <button className="primary" type="submit" form="field-create" disabled={busy}>
                Criar campo
              </button>
              <button type="button" onClick={closeCreate}>
                Cancelar
              </button>
            </>
          }
        >
          <form id="field-create" className="stack" onSubmit={create} aria-label="Novo campo">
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
              <div className="chips-field">
                <span className="field-label">Opções</span>
                <ChipsInput
                  label="Opções"
                  items={chipsOf(options)}
                  separators={OPTION_SEPARATORS}
                  placeholder="Digite uma opção e tecle Enter"
                  onChange={(items) => setOptions(chipLabels(items))}
                />
              </div>
            )}
            <ErrorLine error={error} />
          </form>
        </Modal>
      )}
      {!creating && <ErrorLine error={error} />}
      {!fields && <p className="muted">Carregando campos…</p>}
      {fields && fields.length === 0 && <p className="empty">Nenhum campo ainda.</p>}
      {fields && fields.length > 0 && (
        <div className="side-panel-host">
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">
                    <span className="sr">Ordem</span>
                  </th>
                  <th scope="col">Campo</th>
                  <th scope="col">Chave</th>
                  <th scope="col">Tipo</th>
                  <th scope="col">Contatos</th>
                  <th scope="col">
                    <span className="sr">Ações</span>
                  </th>
                </tr>
              </thead>
              {/* 41-base-components criterion 9: drag a handle (mouse, finger or keyboard) */}
              <SortableList
                as="tbody"
                label="Campos da empresa"
                items={fields}
                getId={(f) => f.id}
                getLabel={(f) => f.label}
                disabled={editing !== null}
                onMove={(id, after) =>
                  run(() => api(`/custom-fields/${id}`, { method: 'PATCH', body: { after } }))
                }
                renderItem={(f, { handle }) => (
                  <>
                    <td className="sort-cell">{handle}</td>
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
                          aria-label={`Editar ${f.label}`}
                          aria-expanded={editing === f.id}
                          onClick={() => edit(f)}
                        >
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
                  </>
                )}
              />
            </table>
          </div>
          <SidePanel
            open={editingField !== null}
            onClose={() => setEditing(null)}
            title="Editar campo"
            footer={
              <>
                <button className="primary" type="submit" form="field-edit-form">
                  Salvar
                </button>
                <button type="button" onClick={() => setEditing(null)}>
                  Cancelar
                </button>
              </>
            }
          >
            {editingField && (
              <form
                id="field-edit-form"
                className="field-edit"
                onSubmit={(e) => void save(e)}
                aria-label={`Editar ${editingField.label}`}
              >
                <label>
                  Nome do campo
                  <input
                    required
                    maxLength={40}
                    value={draft.label}
                    onChange={(e) => setDraft((d) => ({ ...d, label: e.target.value }))}
                  />
                </label>
                <p className="muted">
                  Chave <code>{editingField.key}</code> ·{' '}
                  {FIELD_TYPES.find((t) => t.value === editingField.type)?.label}
                </p>
                {editingField.type === 'select' && (
                  <div className="chips-field">
                    <span className="field-label">Opções</span>
                    <ChipsInput
                      label="Opções"
                      items={chipsOf(draft.options)}
                      separators={OPTION_SEPARATORS}
                      placeholder="Digite uma opção e tecle Enter"
                      onChange={(items) => setDraft((d) => ({ ...d, options: chipLabels(items) }))}
                    />
                  </div>
                )}
              </form>
            )}
          </SidePanel>
        </div>
      )}
      {askDiscard && (
        <Modal
          label="Descartar as alterações?"
          title="Descartar as alterações?"
          onClose={() => setAskDiscard(null)}
          footer={
            <>
              <button
                type="button"
                className="danger"
                onClick={() => {
                  const next = fields?.find((f) => f.id === askDiscard);
                  setAskDiscard(null);
                  if (next) openEditor(next);
                }}
              >
                Descartar
              </button>
              <button type="button" onClick={() => setAskDiscard(null)}>
                Continuar editando
              </button>
            </>
          }
        >
          <p>O que você digitou em {editingField?.label} ainda não foi salvo.</p>
        </Modal>
      )}
    </section>
  );
}
