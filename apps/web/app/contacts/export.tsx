'use client';

import { Bone, Skeleton } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { api, downloadFile } from '../../lib/client';
import {
  type ContactPage,
  contactCount,
  exportFileName,
  exportNotes,
  type SuggestionFilter,
} from '../../lib/crm';
import type { Me } from '../../lib/types';
import { useT } from '../i18n';
import { ErrorLine, Modal } from '../ui';
import { errorOf } from './tags';

/**
 * "Export CSV" (61-crm-tools criteria 8-11): says which workspace, how many contacts and which
 * filters before the file is made, and what the import needs to read it back.
 */
export function ExportButton({
  workspaces,
  workspaceId,
  q,
  tag,
  suggestion,
}: {
  workspaces: Me['workspaces'];
  /** The list's workspace; '' when it shows every workspace. */
  workspaceId: string;
  q: string;
  tag: { id: string; name: string; workspaceId: string } | null;
  /** The suggested tag the list is about (64-tag-suggestions criterion 8). */
  suggestion: SuggestionFilter | null;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const only = workspaces.length === 1 ? (workspaces[0]?.id ?? '') : '';
  const [picked, setPicked] = useState('');
  const [total, setTotal] = useState<number | null>(null);
  const [size, setSize] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const workspace = workspaces.find((c) => c.id === picked);
  const search = q.trim();
  const tagId = tag && tag.workspaceId === picked ? tag.id : '';
  const suggestionId = suggestion && suggestion.workspaceId === picked ? suggestion.id : '';

  useEffect(() => {
    if (!open || !picked) return;
    let gone = false;
    setTotal(null);
    setSize(null);
    setError(null);
    const p = new URLSearchParams({ workspaceId: picked });
    if (search) p.set('q', search);
    if (tagId) p.set('tagId', tagId);
    if (suggestionId) p.set('suggestionId', suggestionId);
    api<ContactPage>(`/contacts?${p}`)
      .then((r) => !gone && setTotal(r.total))
      .catch((err: unknown) => !gone && setError(errorOf(tr, err)));
    return () => {
      gone = true;
    };
  }, [open, picked, search, tagId, suggestionId, tr]);

  function start() {
    // "all workspaces" asks for one; a tag already says which
    const wanted = workspaceId || tag?.workspaceId || suggestion?.workspaceId || only;
    setPicked(workspaces.some((c) => c.id === wanted) ? wanted : '');
    setSize(null);
    setError(null);
    setOpen(true);
  }

  async function download() {
    if (!workspace) return;
    setBusy(true);
    setError(null);
    try {
      setSize(
        await downloadFile(
          '/contacts/export',
          {
            workspaceId: workspace.id,
            ...(search ? { q: search } : {}),
            ...(tagId ? { tagId } : {}),
            ...(suggestionId ? { suggestionId } : {}),
          },
          exportFileName(tr, workspace.name, new Date()),
        ),
      );
    } catch (err) {
      setError(errorOf(tr, err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" onClick={start}>
        {tr('contacts.exportCsv')}
      </button>
      {open && (
        <Modal
          label={tr('contacts.exportCsv')}
          title={tr('contacts.exportCsv')}
          onClose={() => setOpen(false)}
          footer={
            <>
              <button
                type="button"
                className="primary"
                disabled={!workspace || !total || busy}
                onClick={() => void download()}
              >
                {busy ? tr('contacts.exporting') : tr('contacts.downloadFile')}
              </button>
              <button type="button" onClick={() => setOpen(false)}>
                {tr('common.close')}
              </button>
            </>
          }
        >
          <div className="stack">
            {workspaces.length > 1 && (
              <label>
                {tr('common.workspace')}
                <select value={picked} onChange={(e) => setPicked(e.target.value)}>
                  <option value="">{tr('contacts.chooseTheWorkspace')}</option>
                  {workspaces.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {workspace && (
              <div aria-live="polite">
                {total === null ? (
                  !error && (
                    <Skeleton label={tr('contacts.countingContacts')}>
                      <p>
                        <Bone w={240} />
                      </p>
                    </Skeleton>
                  )
                ) : (
                  <p>
                    <strong>{contactCount(tr, total)}</strong>{' '}
                    {tr('contacts.fromWorkspace', { workspace: workspace.name })}
                    {search && <>{tr('contacts.matchingTheSearchSearch', { search })}</>}
                    {tagId && <>{tr('contacts.withTheTagTag', { tag: tag?.name })}</>}
                    {suggestionId && (
                      <>
                        {tr('contacts.withTheSuggestedTagSuggestion', {
                          suggestion: suggestion?.name,
                        })}
                      </>
                    )}
                    .
                  </p>
                )}
                {exportNotes(tr, total ?? 0, size).map((n) => (
                  <p key={n} className="muted">
                    {n}
                  </p>
                ))}
                {size !== null && <p>{tr('contacts.fileDownloaded')}</p>}
              </div>
            )}
            <ErrorLine error={error} />
          </div>
        </Modal>
      )}
    </>
  );
}
