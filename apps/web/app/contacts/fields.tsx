'use client';

import {
  Bone,
  Card,
  ChipsInput,
  chipLabels,
  chipsOf,
  Fact,
  Facts,
  Fields,
  SidePanel,
  SkeletonTable,
  SortableList,
  Switch,
  useToast,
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
import type { Me } from '../../lib/types';
import { useRealtime } from '../chrome';
import { rich, useT } from '../i18n';
import { EmptyState, ErrorLine, Hint, Modal, MoreMenu } from '../ui';
import { Icon } from '../visual';
import { useWorkspaceChoice } from '../workspace-choice';
import { FieldInput, inputValue } from './field-input';
import { errorOf } from './tags';

export type WorkspaceField = FieldDef & { workspaceId: string; uses: number };

/** What the fields are of: contacts, or deals (63-sales-pipelines criteria 12-14). */
export type FieldOwner = 'contact' | 'deal';
export const fieldWords = (tr: Translate) =>
  ({
    contact: {
      path: '/custom-fields',
      list: tr('contacts.workspaceFields'),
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

export function useFields(workspaceId: string, owner: FieldOwner) {
  const tr = useT();
  const { path } = fieldWords(tr)[owner];
  const [fields, setFields] = useState<WorkspaceField[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      if (!workspaceId) return;
      setFields(await api<WorkspaceField[]>(`${path}?workspaceId=${workspaceId}`));
      setFailed(false);
    } catch {
      setFields((now) => now ?? []);
      setFailed(true);
    }
  }, [workspaceId, path]);
  useEffect(() => {
    // never the fields of the workspace before, also when this read fails
    setFields(null);
    void load();
  }, [load]);
  useRealtime(
    (e) => {
      if (e.kind === owner && !(owner === 'contact' ? e.contactId : e.dealId)) void load();
    },
    () => void load(),
  );
  return { fields, failed: failed && !fields?.length, reload: load };
}

/** A value as read: a link opens in a new tab, with no access to the panel. */
export function FieldText({ def, value }: { def: FieldDef; value: unknown }) {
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

/**
 * A contact's fields (criteria 26, 27): read view, and an edit form with an input per type.
 * Only the values that changed are sent; the api validates them.
 */
export function FieldsEditor({
  id,
  definitions,
  values,
  onSaved,
  card,
}: {
  id: string;
  definitions: FieldDef[];
  values: Record<string, unknown>;
  onSaved: () => void;
  /** The contact page's "Fields" card, "Edit fields" in its header (48-screen-layout 14). */
  card?: boolean;
}) {
  const tr = useT();
  const frame = (body: ReactNode, action?: ReactNode) =>
    card ? (
      <Card
        icon={<Icon name="list" />}
        title={tr('contacts.fields')}
        actions={action}
        className="contact-fields"
      >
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
    return frame(<p className="muted">{tr('contacts.theWorkspaceHasNoCustomFields')}</p>);
  }

  function start() {
    const current = Object.fromEntries(
      definitions.map((d) => [d.key, inputValue(tr, values[d.key], d.type)]),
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
      await api(`/contacts/${id}`, { method: 'PATCH', body: { fields } });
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
      <Facts>
        {definitions.map((d) => (
          <Fact key={d.id} label={d.label}>
            <FieldText def={d} value={values[d.key]} />
          </Fact>
        ))}
      </Facts>,
      <button type="button" onClick={start}>
        {tr('contacts.editFields')}
      </button>,
    );
  }

  return frame(
    <form className="stack" onSubmit={save} aria-label={tr('contacts.editFields')}>
      <Fields>
        {definitions.map((d) => (
          <FieldInput
            key={d.id}
            def={d}
            inputId={`field-${id}-${d.key}`}
            value={draft[d.key] ?? ''}
            onChange={(v) => setDraft((prev) => ({ ...prev, [d.key]: v }))}
          />
        ))}
      </Fields>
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

/** A field of an api that does not say it shows, as every one did before (84-new-deal-form). */
export const showsOnCreate = (f: FieldDef) => f.showOnCreate !== false;

function ShowOnCreate({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
}) {
  const tr = useT();
  return (
    <Switch
      label={tr('newDeal.showOnCreate')}
      description={tr('newDeal.showOnCreateHint')}
      checked={checked}
      onChange={onChange}
    />
  );
}

/** "New field" in a dialog (48-screen-layout criterion 18). */
export function NewFieldDialog({
  workspaceId,
  owner,
  onClose,
  onCreated,
}: {
  workspaceId: string;
  owner: FieldOwner;
  onClose: () => void;
  onCreated: () => Promise<unknown>;
}) {
  const tr = useT();
  const words = fieldWords(tr)[owner];
  const say = useToast('success');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [label, setLabel] = useState('');
  const [key, setKey] = useState('');
  const [keyTouched, setKeyTouched] = useState(false);
  const [type, setType] = useState<FieldDef['type']>('text');
  const [options, setOptions] = useState<string[]>([]);
  const [show, setShow] = useState(true);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await api(words.path, {
        method: 'POST',
        body: {
          workspaceId,
          key,
          label,
          type,
          ...(hasOptions(type) ? { options } : {}),
          ...(owner === 'deal' ? { showOnCreate: show } : {}),
        },
      });
      await onCreated();
    } catch (err) {
      setError(errorOf(tr, err));
      setBusy(false);
      return;
    }
    say(tr('common.saved'));
    onClose();
  }

  return (
    <Modal
      label={tr('contacts.newField')}
      title={tr('contacts.newField')}
      onClose={onClose}
      footer={
        <>
          <button className="primary" type="submit" form="field-create" disabled={busy}>
            {tr('contacts.createField')}
          </button>
          <button type="button" onClick={onClose}>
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
        {owner === 'deal' && <ShowOnCreate checked={show} onChange={setShow} />}
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}

export interface FieldDraft {
  label: string;
  options: string[];
  show: boolean;
}
export const draftOf = (f: WorkspaceField): FieldDraft => ({
  label: f.label,
  options: f.options,
  show: showsOnCreate(f),
});
export const isDirty = (f: WorkspaceField, draft: FieldDraft) =>
  draft.label !== f.label ||
  draft.show !== showsOnCreate(f) ||
  (hasOptions(f.type) && draft.options.join('\n') !== f.options.join('\n'));
/** What `PATCH` of a field gets. */
export const fieldBody = (f: WorkspaceField, owner: FieldOwner, draft: FieldDraft) => ({
  label: draft.label,
  ...(hasOptions(f.type) ? { options: draft.options } : {}),
  ...(owner === 'deal' ? { showOnCreate: draft.show } : {}),
});

/** The form of a field that exists; its key and type never change. */
export function FieldEditForm({
  field,
  owner,
  draft,
  onDraft,
  onSubmit,
}: {
  field: WorkspaceField;
  owner: FieldOwner;
  draft: FieldDraft;
  onDraft: (d: FieldDraft) => void;
  onSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
}) {
  const tr = useT();
  return (
    <form
      id="field-edit-form"
      className="field-edit"
      onSubmit={onSubmit}
      aria-label={tr('contacts.editEditingfield', { editingField: field.label })}
    >
      <label>
        {tr('contacts.fieldName')}
        <input
          required
          maxLength={40}
          value={draft.label}
          onChange={(e) => onDraft({ ...draft, label: e.target.value })}
        />
      </label>
      <p className="muted">
        {rich(tr, 'contacts.keyKey', { key: field.key }, { code: (c) => <code>{c}</code> })}{' '}
        {fieldTypes(tr).find((t) => t.value === field.type)?.label}
      </p>
      {hasOptions(field.type) && (
        <div className="chips-field">
          <span className="field-label">{tr('contacts.options')}</span>
          <ChipsInput
            label={tr('contacts.options')}
            items={chipsOf(draft.options)}
            separators={OPTION_SEPARATORS}
            placeholder={tr('contacts.typeAnOptionAndPressEnter')}
            onChange={(items) => onDraft({ ...draft, options: chipLabels(items) })}
          />
        </div>
      )}
      {owner === 'deal' && (
        <ShowOnCreate checked={draft.show} onChange={(on) => onDraft({ ...draft, show: on })} />
      )}
    </form>
  );
}

/** The workspace's contact fields (criteria 22-25), and in Settings those of its deals (settings/deal-fields.tsx): workspace admins and masters only. */
export function FieldsAdmin({
  workspaces,
  userId,
}: {
  workspaces: Me['workspaces'];
  userId: string;
}) {
  const tr = useT();
  const words = fieldWords(tr).contact;
  const [workspaceId, setWorkspaceId] = useWorkspaceChoice(userId, workspaces);
  const { fields, reload } = useFields(workspaceId, 'contact');
  const [error, setError] = useState<string | null>(null);
  const refuse = useToast('error');
  const say = useToast('success');
  // "New field" in a dialog (48-screen-layout criterion 18)
  const [creating, setCreating] = useState(false);
  // the field open in the side panel and its form (41-base-components criterion 9)
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<FieldDraft>({ label: '', options: [], show: true });
  const [askDiscard, setAskDiscard] = useState<string | null>(null);
  const editingField = fields?.find((f) => f.id === editing) ?? null;
  const dirty = !!editingField && isDirty(editingField, draft);

  function openEditor(f: WorkspaceField) {
    setError(null);
    setDraft(draftOf(f));
    setEditing(f.id);
  }

  /** "Edit" on a field: never throws away what was typed for another one without asking. */
  function edit(f: WorkspaceField) {
    if (editing === f.id) return;
    if (dirty) setAskDiscard(f.id);
    else openEditor(f);
  }

  /** `form`: the error goes in the panel being filled; else, in a toast. */
  async function run(fn: () => Promise<unknown>, form = false, deleting?: string) {
    setError(null);
    refuse(null);
    try {
      await fn();
      await reload();
      say(tr('common.saved'));
      return true;
    } catch (err) {
      (form ? setError : refuse)(errorOf(tr, err, deleting));
      return false;
    }
  }

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = editingField;
    if (!f) return;
    const ok = await run(
      () =>
        api(`${words.path}/${f.id}`, {
          method: 'PATCH',
          body: fieldBody(f, 'contact', draft),
        }),
      true,
    );
    if (ok) setEditing(null);
  }

  return (
    <section aria-label={words.list}>
      <div className="contact-filters">
        {workspaces.length > 1 && (
          <select
            aria-label={tr('common.workspace')}
            value={workspaceId}
            onChange={(e) => setWorkspaceId(e.target.value)}
          >
            {workspaces.map((c) => (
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
        <NewFieldDialog
          workspaceId={workspaceId}
          owner="contact"
          onClose={() => setCreating(false)}
          onCreated={reload}
        />
      )}
      {!fields && (
        <SkeletonTable
          cols={[
            { className: 'sort-cell', cell: () => <Bone w={16} /> },
            {},
            {},
            {},
            { cell: () => <Bone w={24} /> },
            {
              cell: () => (
                <span className="row-actions">
                  <Bone kind="button" w={70} />
                  <Bone kind="button" w={40} />
                </span>
              ),
            },
          ]}
        />
      )}
      {fields && fields.length === 0 && (
        <EmptyState icon="note" title={tr('contacts.noFieldsYet')} />
      )}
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
                        <MoreMenu
                          name={f.label}
                          items={[
                            {
                              id: 'delete',
                              label: tr('common.delete'),
                              danger: true,
                              question: tr('contacts.deleteTheFieldFItsValue', {
                                f: f.label,
                                uses: f.uses,
                                one: f.uses === 1 ? words.one : words.many,
                              }),
                              onSelect: () =>
                                void run(
                                  () => api(`${words.path}/${f.id}`, { method: 'DELETE' }),
                                  false,
                                  f.label,
                                ),
                            },
                          ]}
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
              <FieldEditForm
                field={editingField}
                owner="contact"
                draft={draft}
                onDraft={setDraft}
                onSubmit={(e) => void save(e)}
              />
            )}
            <ErrorLine error={error} />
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
