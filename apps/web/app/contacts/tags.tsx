'use client';

import { Bone, ChipsInput, SkeletonTable, useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../../lib/client';
import {
  crmErrorText,
  reviewText,
  type SuggestionFilter,
  type TagDef,
  type TagView,
  tagColors,
} from '../../lib/crm';
import type { Translate } from '../../lib/i18n';
import type { Me } from '../../lib/types';
import { useRealtime } from '../chrome';
import { useT } from '../i18n';
import { EmptyState, ErrorLine, Modal, MoreMenu } from '../ui';
import { Icon } from '../visual';
import { useWorkspaceChoice } from '../workspace-choice';
import { ReviewTags, useTagSuggestions } from './suggested-tags';

type WorkspaceTag = TagDef & { workspaceId: string };
const NO_TAGS: WorkspaceTag[] = [];

/** Tags of one workspace, or of every workspace in view, refetched on `contact` events. */
export function useTags(workspaceId: string | null) {
  // what was read and for which workspace: the tags of another one never stand in for this one's
  const [read, setRead] = useState<{ of: string | null; tags: WorkspaceTag[] | null } | null>(null);
  const asked = useRef(0);
  const load = useCallback(async () => {
    // '' = the page's workspace is not chosen yet (48-screen-layout criterion 11); null = every workspace
    if (workspaceId === '') return;
    asked.current += 1;
    const mine = asked.current;
    try {
      const tags = await api<WorkspaceTag[]>(
        workspaceId ? `/tags?workspaceId=${encodeURIComponent(workspaceId)}` : '/tags',
      );
      if (mine === asked.current) setRead({ of: workspaceId, tags });
    } catch {
      // a refresh that failed keeps what is on screen
      if (mine === asked.current)
        setRead((r) => (r?.of === workspaceId && r.tags ? r : { of: workspaceId, tags: null }));
    }
  }, [workspaceId]);
  useEffect(() => {
    void load();
  }, [load]);
  useRealtime(
    (e) => {
      if (e.kind === 'contact' && !e.contactId) void load();
    },
    () => void load(),
  );
  const mine = read?.of === workspaceId ? read : null;
  const failed = mine !== null && mine.tags === null;
  return { tags: failed ? NO_TAGS : (mine?.tags ?? null), failed, reload: load };
}

/** `deleting`: what was being deleted, named when there is nothing better to say than that it failed. */
export function errorOf(tr: Translate, err: unknown, deleting?: string): string {
  const text =
    err instanceof ApiError ? crmErrorText(tr, err.code, err.body) : crmErrorText(tr, undefined);
  return deleting && text === crmErrorText(tr, undefined)
    ? tr('common.couldntDeleteWhat', { what: deleting })
    : text;
}

/** A contact's tags with remove buttons and a picker of the workspace's other tags (criterion 18). */
export function TagEditor({
  contactId,
  workspaceId,
  tags,
  onChanged,
}: {
  contactId: string;
  workspaceId: string;
  tags: TagView[];
  onChanged: () => void;
}) {
  const tr = useT();
  const { tags: all } = useTags(workspaceId);
  const setError = useToast('error');
  const [busy, setBusy] = useState(false);

  async function set(tagId: string, on: boolean) {
    setBusy(true);
    setError(null);
    try {
      await api(`/contacts/${contactId}/tags/${tagId}`, { method: on ? 'PUT' : 'DELETE' });
      onChanged();
    } catch (err) {
      setError(errorOf(tr, err));
    } finally {
      setBusy(false);
    }
  }

  const chip = (t: TagView) => ({ id: t.id, label: t.name, className: `tag-${t.color}` });
  return (
    <div className="tag-editor">
      {all && all.length === 0 && tags.length === 0 ? (
        <span className="muted">{tr('contacts.theWorkspaceHasNoTagsYet')}</span>
      ) : (
        // 48-screen-layout criterion 10: restricted chips with the tags' ids; each change saves
        <ChipsInput
          label={tr('contacts.contactsTags')}
          placeholder={tr('contacts.addTag')}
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
    </div>
  );
}

/**
 * The "Tags" tab (criteria 14-17), with the suggestions that wait for a decision in one notice over the
 * list (114-tags-one-tab): workspace admins and masters only.
 */
export function TagsAdmin({
  workspaces,
  userId,
  onShowContacts,
}: {
  workspaces: Me['workspaces'];
  userId: string;
  onShowContacts: (filter: SuggestionFilter) => void;
}) {
  const tr = useT();
  const [workspaceId, setWorkspaceId] = useWorkspaceChoice(userId, workspaces);
  const { tags, failed, reload } = useTags(workspaceId);
  const suggestions = useTagSuggestions(workspaceId);
  const waiting = suggestions.data && reviewText(tr, suggestions.data);
  // the notice sits over the list: both show at once, so the list never moves down
  const ready = tags !== null && (suggestions.data !== null || suggestions.error !== null);
  const [reviewing, setReviewing] = useState(false);
  const newTag = useRef<HTMLButtonElement>(null);
  const reviewed = useRef(false);
  // the button that opened the dialog went away with the last suggestion
  useEffect(() => {
    if (reviewed.current && !reviewing && document.activeElement === document.body)
      newTag.current?.focus();
    reviewed.current = reviewing;
  }, [reviewing]);
  const [error, setError] = useState<string | null>(null);
  const refuse = useToast('error');
  const say = useToast('success');
  const [editing, setEditing] = useState<string | null>(null);
  // "New tag" in a dialog (48-screen-layout criterion 19)
  const [creating, setCreating] = useState(false);
  const [busy, setBusy] = useState(false);

  function edit(id: string | null) {
    setEditing(id);
    setError(null);
  }

  /** The button pressed leaves when the read works, and the focus with it. */
  async function retry(read: () => Promise<void>) {
    await read();
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) newTag.current?.focus();
    });
  }

  function closeCreate() {
    setCreating(false);
    setError(null);
  }

  /** `form`: the error goes beside the form being filled; else, in a toast. */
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

  async function create(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const data = new FormData(e.currentTarget);
    setBusy(true);
    const ok = await run(
      () =>
        api('/tags', {
          method: 'POST',
          body: {
            workspaceId,
            name: String(data.get('name') ?? ''),
            color: String(data.get('color') ?? 'gray'),
          },
        }),
      true,
    );
    setBusy(false);
    if (ok) closeCreate();
  }

  async function save(e: React.FormEvent<HTMLFormElement>, id: string) {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    const ok = await run(
      () =>
        api(`/tags/${id}`, {
          method: 'PATCH',
          body: { name: String(data.get('name') ?? ''), color: String(data.get('color') ?? '') },
        }),
      true,
    );
    if (ok) edit(null);
  }

  return (
    <section aria-label={tr('contacts.workspaceTags')}>
      <div className="contact-filters">
        {workspaces.length > 1 && (
          <select
            aria-label={tr('common.workspace')}
            value={workspaceId}
            onChange={(e) => {
              edit(null);
              setWorkspaceId(e.target.value);
            }}
          >
            {workspaces.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        )}
        <button ref={newTag} className="primary" type="button" onClick={() => setCreating(true)}>
          <Icon name="plus" />

          {tr('contacts.newTag')}
        </button>
      </div>
      {creating && (
        <Modal
          label={tr('contacts.newTag')}
          title={tr('contacts.newTag')}
          onClose={closeCreate}
          footer={
            <>
              <button className="primary" type="submit" form="tag-create" disabled={busy}>
                {tr('contacts.createTag')}
              </button>
              <button type="button" onClick={closeCreate}>
                {tr('common.cancel')}
              </button>
            </>
          }
        >
          <form
            id="tag-create"
            className="stack"
            onSubmit={create}
            aria-label={tr('contacts.newTag')}
          >
            <label>
              {tr('contacts.tagName')}
              <input name="name" required maxLength={40} placeholder={tr('contacts.eGVip')} />
            </label>
            <ColorSelect name="color" defaultValue="gray" />
            <ErrorLine error={error} />
          </form>
        </Modal>
      )}
      {reviewing && suggestions.data && (
        <ReviewTags
          workspaceId={workspaceId}
          data={suggestions.data}
          reload={suggestions.reload}
          onTagsChanged={reload}
          onShowContacts={onShowContacts}
          onClose={() => setReviewing(false)}
        />
      )}
      {ready && waiting && (
        <div className="tags-review">
          <Icon name="spark" size={20} />
          <p>{waiting}</p>
          <button type="button" onClick={() => setReviewing(true)}>
            {tr('contacts.review')}
          </button>
        </div>
      )}
      {ready && suggestions.error && (
        <p className="error" role="alert">
          {suggestions.error}{' '}
          <button type="button" onClick={() => void retry(suggestions.reload)}>
            {tr('common.tryAgain')}
          </button>
        </p>
      )}
      {ready && failed && (
        <p className="error" role="alert">
          {tr('contacts.couldntLoadTheTags')}{' '}
          <button type="button" onClick={() => void retry(reload)}>
            {tr('common.tryAgain')}
          </button>
        </p>
      )}
      {!ready && (
        <SkeletonTable
          cols={[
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
      {ready && !failed && tags.length === 0 && (
        <EmptyState icon="tag" title={tr('contacts.noTagsYet')} />
      )}
      {ready && tags.length > 0 && (
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th scope="col">{tr('common.tag')}</th>
                <th scope="col">{tr('contacts.contacts')}</th>
                <th scope="col">
                  <span className="sr">{tr('common.actions')}</span>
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
                        aria-label={tr('contacts.editT', { t: t.name })}
                      >
                        <label>
                          {tr('common.name')}
                          <input name="name" defaultValue={t.name} required maxLength={40} />
                        </label>
                        <ColorSelect name="color" defaultValue={t.color} />
                        <button className="primary" type="submit">
                          {tr('common.save')}
                        </button>
                        <button type="button" onClick={() => edit(null)}>
                          {tr('common.cancel')}
                        </button>
                        <ErrorLine error={error} />
                      </form>
                    </td>
                  </tr>
                ) : (
                  <tr key={t.id}>
                    <td>
                      <span className={`chip tag-${t.color}`}>{t.name}</span>
                    </td>
                    <td data-label={tr('contacts.contacts')}>{t.contacts}</td>
                    <td>
                      <span className="row-actions">
                        <button type="button" onClick={() => edit(t.id)}>
                          {tr('common.edit')}
                        </button>
                        <MoreMenu
                          name={t.name}
                          items={[
                            {
                              id: 'delete',
                              label: tr('common.delete'),
                              danger: true,
                              question: tr('contacts.deleteTheTagTItWill', {
                                t: t.name,
                                contacts: t.contacts,
                              }),
                              onSelect: () =>
                                void run(
                                  () => api(`/tags/${t.id}`, { method: 'DELETE' }),
                                  false,
                                  t.name,
                                ),
                            },
                          ]}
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
  const tr = useT();
  return (
    <label>
      {tr('contacts.color')}
      <select name={name} defaultValue={defaultValue}>
        {tagColors(tr).map((c) => (
          <option key={c.value} value={c.value}>
            {c.label}
          </option>
        ))}
      </select>
    </label>
  );
}
