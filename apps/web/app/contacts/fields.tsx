'use client';

import {
  Card,
  ChipsInput,
  chipLabels,
  chipsOf,
  SidePanel,
  SortableList,
  Switch,
} from '@superbaileys/ui';
import { type ReactNode, useCallback, useEffect, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import {
  type FieldDef,
  fieldTypes,
  fieldValueLabel,
  hasOptions,
  keyFromLabel,
  webLink,
} from '../../lib/crm';
import { fieldsToSend, invalidFieldText } from '../../lib/field-input';
import type { Translate } from '../../lib/i18n';
import { numberInput } from '../../lib/i18n/numbers';
import { STORED } from '../../lib/server-text';
import type { Me } from '../../lib/types';
import { useRealtime } from '../chrome';
import { useCompanyChoice } from '../company-choice';
import { rich, useT } from '../i18n';
import { ConfirmButton, ErrorLine, Hint, Modal } from '../ui';
import { Icon } from '../visual';
import { errorOf } from './tags';

type CompanyField = FieldDef & { companyId: string; uses: number };

/** What the fields are of: contacts, or deals (63-sales-pipelines criteria 12-14). */
export type FieldOwner = 'contact' | 'deal';
const owners = (tr: Translate) =>
  ({
    contact: {
      path: '/custom-fields',
      list: tr('contacts.companyFields'),
      column: tr('contacts.contacts'),
      one: tr('contacts.contact'),
      many: tr('contacts.contacts2'),
      keyHint: tr('contacts.theNameOfTheColumnIn'),
    },
    deal: {
      path: '/deal-fields',
      list: tr('contacts.dealFields'),
      column: tr('common.deals'),
      one: tr('contacts.deal'),
      many: tr('contacts.deals'),
      keyHint: null,
    },
  }) as const;

function useFields(companyId: string, owner: FieldOwner) {
  const tr = useT();
  const { path } = owners(tr)[owner];
  const [fields, setFields] = useState<CompanyField[] | null>(null);
  const load = useCallback(async () => {
    try {
      if (!companyId) return;
      setFields(await api<CompanyField[]>(`${path}?companyId=${companyId}`));
    } catch {
      setFields([]);
    }
  }, [companyId, path]);
  useEffect(() => {
    void load();
  }, [load]);
  useRealtime(
    (e) => {
      if (e.kind === owner && !(owner === 'contact' ? e.contactId : e.dealId)) void load();
    },
    () => void load(),
  );
  return { fields, reload: load };
}

/** The value a form input holds for a stored value; several choices, one per line. */
const inputValue = (tr: Translate, v: unknown) =>
  v === undefined || v === null
    ? ''
    : Array.isArray(v)
      ? v.join('\n')
      : typeof v === 'number'
        ? numberInput(v, tr.locale)
        : String(v);

const INPUT_MODE: Partial<Record<FieldDef['type'], 'decimal' | 'email' | 'url'>> = {
  number: 'decimal',
  money: 'decimal',
  email: 'email',
  url: 'url',
};
const placeholders = (tr: Translate): Partial<Record<FieldDef['type'], string>> => ({
  money: tr('contacts.n000'),
  email: tr('contacts.nameCompanyCom'),
  url: tr('contacts.wwwCompanyCom'),
});
const MAX_LENGTH: Partial<Record<FieldDef['type'], number>> = { text: 500, url: 500, email: 254 };

/** A value as read: a link opens in a new tab, with no access to the panel. */
function FieldText({ def, value }: { def: FieldDef; value: unknown }) {
  const tr = useT();
  const link = def.type === 'url' ? webLink(value) : null;
  if (link) {
    return (
      <a href={link} target="_blank" rel="noopener noreferrer">
        {link.replace(/^https?:\/\//i, '')}
      </a>
    );
  }
  return fieldValueLabel(tr, def, value) || <span className="muted">—</span>;
}

/** Several choices as switches; one the company removed stays until it is turned off. */
function Choices({
  def,
  value,
  onChange,
}: {
  def: FieldDef;
  value: string;
  onChange: (value: string) => void;
}) {
  const tr = useT();
  const picked = value ? value.split('\n') : [];
  const removed = picked.filter((p) => !def.options.includes(p));
  const all = [...def.options, ...removed];
  return (
    <fieldset className="choices">
      <legend>{def.label}</legend>
      {all.map((o) => (
        <Switch
          key={o}
          label={removed.includes(o) ? tr('contacts.oOptionRemoved', { o }) : o}
          checked={picked.includes(o)}
          onChange={(on) =>
            onChange(all.filter((x) => (x === o ? on : picked.includes(x))).join('\n'))
          }
        />
      ))}
    </fieldset>
  );
}

/**
 * A contact's or a deal's fields (criteria 26, 27): read view, and an edit form with an input per type.
 * Only the values that changed are sent; the api validates them.
 */
export function FieldsEditor({
  owner = 'contact',
  id,
  definitions,
  values,
  onSaved,
  card,
}: {
  owner?: FieldOwner;
  id: string;
  definitions: FieldDef[];
  values: Record<string, unknown>;
  onSaved: () => void;
  /** The contact page's "Campos" card, "Editar campos" in its header (48-screen-layout 14). */
  card?: boolean;
}) {
  const tr = useT();
  const frame = (body: ReactNode, action?: ReactNode) =>
    card ? (
      <Card title={tr('contacts.fields')} actions={action} className="contact-fields">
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
    return frame(<p className="muted">{tr('contacts.theCompanyHasNoCustomFields')}</p>);
  }

  function start() {
    const current = Object.fromEntries(
      definitions.map((d) => [d.key, inputValue(tr, values[d.key])]),
    );
    setDraft(current);
    setBase(current);
    setError(null);
    setEditing(true);
  }

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const sent = fieldsToSend(tr, definitions, base, draft);
    if (!sent.ok) {
      setError(sent.text);
      return;
    }
    const { fields } = sent;
    if (Object.keys(fields).length === 0) {
      setEditing(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/${owner}s/${id}`, { method: 'PATCH', body: { fields } });
      setEditing(false);
      onSaved();
    } catch (err) {
      const refused =
        err instanceof ApiError && err.code === 'invalid_field'
          ? definitions.find((d) => d.key === err.body.key)
          : undefined;
      setError(refused ? invalidFieldText(tr, refused) : errorOf(tr, err));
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
            <dd>
              <FieldText def={d} value={values[d.key]} />
            </dd>
          </div>
        ))}
      </dl>,
      <button type="button" onClick={start}>
        {tr('contacts.editFields')}
      </button>,
    );
  }

  return frame(
    <form className="field-form" onSubmit={save} aria-label={tr('contacts.editFields')}>
      {definitions.map((d) => {
        const value = draft[d.key] ?? '';
        const set = (v: string) => setDraft((prev) => ({ ...prev, [d.key]: v }));
        const inputId = `field-${id}-${d.key}`;
        return (
          <div key={d.id} className="field">
            {d.type === 'multiselect' ? (
              <Choices def={d} value={value} onChange={set} />
            ) : (
              <label htmlFor={inputId}>{d.label}</label>
            )}
            {d.type === 'multiselect' ? null : d.type === 'select' || d.type === 'boolean' ? (
              <select id={inputId} value={value} onChange={(e) => set(e.target.value)}>
                <option value="">—</option>
                {d.type === 'select' && value && !d.options.includes(value) && (
                  <option value={value}>{tr('contacts.valueOptionRemoved', { value })} </option>
                )}
                {d.type === 'boolean' ? (
                  <>
                    <option value={STORED.yes}>{tr('common.yes')}</option>
                    <option value={STORED.no}>{tr('common.no')}</option>
                  </>
                ) : (
                  d.options.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))
                )}
              </select>
            ) : (
              <input
                id={inputId}
                type={d.type === 'date' ? 'date' : 'text'}
                inputMode={INPUT_MODE[d.type]}
                placeholder={placeholders(tr)[d.type]}
                maxLength={MAX_LENGTH[d.type] ?? 40}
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
          {tr('contacts.saveFields')}
        </button>
        <button type="button" onClick={() => setEditing(false)}>
          {tr('common.cancel')}
        </button>
      </div>
    </form>,
  );
}

/** A select field's options may hold commas ("Campinas, SP"): only a line break splits them (break H4). */
const OPTION_SEPARATORS = ['\n'];

/** The company's fields (criteria 22-25): company admins and masters only. */
export function FieldsAdmin({
  companies,
  userId,
  owner = 'contact',
  wanted,
}: {
  companies: Me['companies'];
  userId: string;
  owner?: FieldOwner;
  /** The company the link comes from. */
  wanted?: string | undefined;
}) {
  const tr = useT();
  const words = owners(tr)[owner];
  const [companyId, setCompanyId] = useCompanyChoice(userId, companies, wanted);
  const { fields, reload } = useFields(companyId, owner);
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
      (hasOptions(editingField.type) &&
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
      setError(errorOf(tr, err));
      return false;
    }
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    const ok = await run(() =>
      api(words.path, {
        method: 'POST',
        body: {
          companyId,
          key,
          label,
          type,
          ...(hasOptions(type) ? { options } : {}),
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
      api(`${words.path}/${f.id}`, {
        method: 'PATCH',
        body: {
          label: draft.label,
          ...(hasOptions(f.type) ? { options: draft.options } : {}),
        },
      }),
    );
    if (ok) setEditing(null);
  }

  return (
    <section aria-label={words.list}>
      <div className="contact-filters">
        {companies.length > 1 && (
          <select
            aria-label={tr('common.company')}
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

          {tr('contacts.newField')}
        </button>
      </div>
      {creating && (
        <Modal
          label={tr('contacts.newField')}
          title={tr('contacts.newField')}
          onClose={closeCreate}
          footer={
            <>
              <button className="primary" type="submit" form="field-create" disabled={busy}>
                {tr('contacts.createField')}
              </button>
              <button type="button" onClick={closeCreate}>
                {tr('common.cancel')}
              </button>
            </>
          }
        >
          <form
            id="field-create"
            className="stack"
            onSubmit={create}
            aria-label={tr('contacts.newField')}
          >
            <label>
              {tr('contacts.fieldName')}
              <input
                required
                maxLength={40}
                value={label}
                placeholder={tr('contacts.eGTaxId')}
                onChange={(e) => {
                  setLabel(e.target.value);
                  if (!keyTouched) setKey(keyFromLabel(e.target.value));
                }}
              />
            </label>
            <label>
              {tr('contacts.key')}
              <input
                aria-describedby={words.keyHint ? 'field-key-help' : undefined}
                required
                maxLength={40}
                pattern="[a-z][a-z0-9_]{0,39}"
                title={tr('contacts.lowercaseLettersWithoutAccentsNumbersAnd')}
                value={key}
                onChange={(e) => {
                  setKey(e.target.value);
                  setKeyTouched(true);
                }}
              />
              {words.keyHint && <Hint id="field-key-help">{words.keyHint}</Hint>}
            </label>
            <label>
              {tr('common.type')}
              <select value={type} onChange={(e) => setType(e.target.value as FieldDef['type'])}>
                {fieldTypes(tr).map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label}
                  </option>
                ))}
              </select>
            </label>
            {hasOptions(type) && (
              <div className="chips-field">
                <span className="field-label">{tr('contacts.options')}</span>
                <ChipsInput
                  label={tr('contacts.options')}
                  items={chipsOf(options)}
                  separators={OPTION_SEPARATORS}
                  placeholder={tr('contacts.typeAnOptionAndPressEnter')}
                  onChange={(items) => setOptions(chipLabels(items))}
                />
              </div>
            )}
            <ErrorLine error={error} />
          </form>
        </Modal>
      )}
      {!creating && <ErrorLine error={error} />}
      {!fields && <p className="muted">{tr('contacts.loadingFields')}</p>}
      {fields && fields.length === 0 && <p className="empty">{tr('contacts.noFieldsYet')}</p>}
      {fields && fields.length > 0 && (
        <div className="side-panel-host">
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th scope="col">
                    <span className="sr">{tr('contacts.order')}</span>
                  </th>
                  <th scope="col">{tr('contacts.field')}</th>
                  <th scope="col">{tr('contacts.key')}</th>
                  <th scope="col">{tr('common.type')}</th>
                  <th scope="col">{words.column}</th>
                  <th scope="col">
                    <span className="sr">{tr('common.actions')}</span>
                  </th>
                </tr>
              </thead>
              {/* 41-base-components criterion 9: drag a handle (mouse, finger or keyboard) */}
              <SortableList
                as="tbody"
                label={words.list}
                items={fields}
                getId={(f) => f.id}
                getLabel={(f) => f.label}
                disabled={editing !== null}
                onMove={(id, after) =>
                  run(() => api(`${words.path}/${id}`, { method: 'PATCH', body: { after } }))
                }
                renderItem={(f, { handle }) => (
                  <>
                    <td className="sort-cell">{handle}</td>
                    <td>
                      {f.label}
                      {hasOptions(f.type) && <div className="muted">{f.options.join(', ')}</div>}
                    </td>
                    <td>
                      <code>{f.key}</code>
                    </td>
                    <td>{fieldTypes(tr).find((t) => t.value === f.type)?.label}</td>
                    <td>{f.uses}</td>
                    <td>
                      <span className="row-actions">
                        <button
                          type="button"
                          aria-label={tr('contacts.editF', { f: f.label })}
                          aria-expanded={editing === f.id}
                          onClick={() => edit(f)}
                        >
                          {tr('common.edit')}
                        </button>
                        <ConfirmButton
                          label={tr('common.delete')}
                          question={tr('contacts.deleteTheFieldFItsValue', {
                            f: f.label,
                            uses: f.uses,
                            one: f.uses === 1 ? words.one : words.many,
                          })}
                          onConfirm={() =>
                            void run(() => api(`${words.path}/${f.id}`, { method: 'DELETE' }))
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
            title={tr('contacts.editField')}
            footer={
              <>
                <button className="primary" type="submit" form="field-edit-form">
                  {tr('common.save')}
                </button>
                <button type="button" onClick={() => setEditing(null)}>
                  {tr('common.cancel')}
                </button>
              </>
            }
          >
            {editingField && (
              <form
                id="field-edit-form"
                className="field-edit"
                onSubmit={(e) => void save(e)}
                aria-label={tr('contacts.editEditingfield', { editingField: editingField.label })}
              >
                <label>
                  {tr('contacts.fieldName')}
                  <input
                    required
                    maxLength={40}
                    value={draft.label}
                    onChange={(e) => setDraft((d) => ({ ...d, label: e.target.value }))}
                  />
                </label>
                <p className="muted">
                  {rich(
                    tr,
                    'contacts.keyKey',
                    { key: editingField.key },
                    { code: (c) => <code>{c}</code> },
                  )}{' '}
                  {fieldTypes(tr).find((t) => t.value === editingField.type)?.label}
                </p>
                {hasOptions(editingField.type) && (
                  <div className="chips-field">
                    <span className="field-label">{tr('contacts.options')}</span>
                    <ChipsInput
                      label={tr('contacts.options')}
                      items={chipsOf(draft.options)}
                      separators={OPTION_SEPARATORS}
                      placeholder={tr('contacts.typeAnOptionAndPressEnter')}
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
          label={tr('contacts.discardTheChanges')}
          title={tr('contacts.discardTheChanges')}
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
                {tr('contacts.discard')}
              </button>
              <button type="button" onClick={() => setAskDiscard(null)}>
                {tr('contacts.keepEditing')}
              </button>
            </>
          }
        >
          <p>
            {tr('contacts.whatYouTypedInEditingfieldHasnt', {
              editingField: editingField?.label,
            })}{' '}
          </p>
        </Modal>
      )}
    </section>
  );
}
