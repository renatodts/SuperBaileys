'use client';

import { Bone, SkeletonTable, useToast } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, uploadFile } from '../../../lib/client';
import { dateTimeText, numberText } from '../../../lib/dates';
import type { Translate } from '../../../lib/i18n';
import {
  charsText,
  KB_CONTENT_MAX,
  KB_PDF_MAX_BYTES,
  KB_TITLE_MAX,
  type KbDocumentDetail,
  type KbList,
  kbErrorText,
  pdfReplace,
  quoteWarning,
  sourceLabels,
  usageText,
} from '../../../lib/knowledge';
import { knowledgeSearchHref } from '../../../lib/settings';
import type { Me } from '../../../lib/types';
import { FormDialog } from '../../form-dialog';
import { useT } from '../../i18n';
import { EmptyState, Modal, MoreMenu } from '../../ui';
import { Icon } from '../../visual';
import { BotArea, useBotWorkspace } from '../area';

type Mode =
  | { kind: 'list' }
  | { kind: 'text'; doc: KbDocumentDetail | null }
  | { kind: 'page' }
  | { kind: 'view'; doc: KbDocumentDetail };

const errorOf = (tr: Translate, err: unknown) =>
  err instanceof ApiError ? kbErrorText(tr, err.code, err.status) : kbErrorText(tr, undefined);

/** "Bots › Knowledge base" (36-knowledge-base criteria 1, 2, 6, 7, 16, 19, 20). */
export function KnowledgeList({ me, wanted }: { me: Me; wanted?: string }) {
  const tr = useT();
  const workspace = useBotWorkspace(me, wanted);
  const workspaceId = workspace.id;
  const [list, setList] = useState<KbList | null>(null);
  const [failed, setFailed] = useState(false);
  const setError = useToast('error');
  const setNotice = useToast('success');
  const [busy, setBusy] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: 'list' });
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    if (!workspaceId) return;
    try {
      setList(await api<KbList>(`/kb/documents?workspaceId=${workspaceId}`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [workspaceId]);

  useEffect(() => {
    void load();
  }, [load]);

  /** Only what the person was doing closes: an upload ends while a text is being typed. */
  const done = async (text: string, close = true) => {
    if (close) setMode({ kind: 'list' });
    setNotice(text);
    await load();
  };

  async function open(id: string) {
    setError(null);
    setNotice(null);
    try {
      setMode({ kind: 'view', doc: await api<KbDocumentDetail>(`/kb/documents/${id}`) });
    } catch (err) {
      setError(errorOf(tr, err));
    }
  }

  async function sendPdf(file: File) {
    setError(null);
    setNotice(null);
    if (file.size > KB_PDF_MAX_BYTES) {
      setError(kbErrorText(tr, undefined, 413));
      return;
    }
    setBusy(tr('knowledge.readingThePdf'));
    try {
      const blob =
        file.type === 'application/pdf' ? file : new Blob([file], { type: 'application/pdf' });
      await uploadFile('/kb/documents/pdf', blob, { workspaceId, fileName: file.name });
      await done(tr('knowledge.pdfAdded'), false);
    } catch (err) {
      setError(errorOf(tr, err));
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function refresh(id: string) {
    setError(null);
    setNotice(null);
    setBusy(tr('knowledge.readingThePage'));
    try {
      const doc = await api<KbDocumentDetail>(`/kb/documents/${id}/refresh`, {
        method: 'POST',
        body: {},
      });
      await load();
      setNotice(tr('knowledge.pageRefreshed'));
      setMode((m) => (m.kind === 'view' && m.doc.id === id ? { kind: 'view', doc } : m));
    } catch (err) {
      setError(errorOf(tr, err));
    } finally {
      setBusy(null);
    }
  }

  async function remove(id: string) {
    setError(null);
    setNotice(null);
    try {
      await api(`/kb/documents/${id}`, { method: 'DELETE' });
      setMode((m) => (m.kind === 'view' && m.doc.id === id ? { kind: 'list' } : m));
      await done(tr('knowledge.documentDeleted'), false);
    } catch (err) {
      setError(errorOf(tr, err));
    }
  }

  return (
    <BotArea
      me={me}
      page="knowledge"
      workspace={workspace}
      className="skills-page kb-page"
      action={
        <>
          <label className={`button${busy ? ' disabled' : ''}`}>
            {tr('knowledge.uploadPdf')}
            <input
              ref={fileRef}
              type="file"
              accept="application/pdf,.pdf"
              className="sr"
              disabled={busy !== null}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void sendPdf(f);
              }}
            />
          </label>
          <button type="button" onClick={() => setMode({ kind: 'page' })}>
            {tr('knowledge.importPage')}
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => setMode({ kind: 'text', doc: null })}
          >
            <Icon name="plus" /> {tr('knowledge.addText')}
          </button>
        </>
      }
    >
      <p className="kb-warning" role="note">
        {quoteWarning(tr)}
      </p>
      {mode.kind === 'text' && (
        <TextForm
          doc={mode.doc}
          workspaceId={workspaceId}
          onSaved={() => done(tr('common.saved'))}
          onClose={() => setMode({ kind: 'list' })}
        />
      )}
      {mode.kind === 'page' && (
        <PageForm
          workspaceId={workspaceId}
          onSaved={() => done(tr('knowledge.pageAdded'))}
          onClose={() => setMode({ kind: 'list' })}
        />
      )}
      {mode.kind === 'view' && (
        <Modal
          label={mode.doc.title}
          title={mode.doc.title}
          size="wide"
          onClose={() => setMode({ kind: 'list' })}
          footer={
            <>
              <button
                type="button"
                className="primary"
                onClick={() => setMode({ kind: 'text', doc: mode.doc })}
              >
                {mode.doc.source === 'text' ? tr('common.edit') : tr('knowledge.rename')}
              </button>
              {mode.doc.source === 'page' && (
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void refresh(mode.doc.id)}
                >
                  {tr('knowledge.refresh')}
                </button>
              )}
            </>
          }
        >
          <p className="muted">
            {sourceLabels(tr)[mode.doc.source]} · {charsText(tr, mode.doc.chars)}
            {mode.doc.url ? ` · ${mode.doc.url}` : ''}
            {mode.doc.fileName ? ` · ${mode.doc.fileName}` : ''}
            {mode.doc.truncated ? tr('knowledge.cutAt200000Characters') : ''}
          </p>
          {mode.doc.source === 'pdf' && <p className="muted">{pdfReplace(tr)}</p>}
          <pre className="kb-content">{mode.doc.content}</pre>
          {busy && (
            <p className="muted" aria-live="polite">
              {busy}
            </p>
          )}
        </Modal>
      )}
      {busy && (
        <p className="muted" aria-live="polite">
          {busy}
        </p>
      )}
      {failed ? (
        <p className="empty">{tr('knowledge.couldntLoadTheKnowledgeBase')}</p>
      ) : list === null ? (
        <>
          <p className="muted kb-usage">
            <Bone w={180} />
          </p>
          <SkeletonTable
            cols={[
              { label: tr('common.document') },
              { label: tr('knowledge.source') },
              { label: tr('common.size') },
              { label: tr('knowledge.updated') },
              { cell: () => <Bone kind="button" w={80} /> },
            ]}
          />
        </>
      ) : (
        <>
          <p className="muted kb-usage">
            {usageText(tr, list.usage)}
            {!list.byMeaning && list.documents.length > 0 && (
              <>
                <span className="kb-dot"> · </span>
                <a href={knowledgeSearchHref(workspaceId)}>{tr('knowledge.improveTheSearch')}</a>
              </>
            )}
          </p>
          {list.documents.length === 0 ? (
            <EmptyState
              icon="note"
              title={tr('knowledge.noDocumentsYet')}
              text={tr('knowledge.whatTheKnowledgeBaseIs')}
            />
          ) : (
            <table aria-label={tr('knowledge.knowledgeBaseDocuments')}>
              <thead>
                <tr>
                  <th>{tr('common.document')}</th>
                  <th>{tr('knowledge.source')}</th>
                  <th>{tr('common.size')}</th>
                  <th>{tr('knowledge.updated')}</th>
                  <th aria-label={tr('common.actions')} />
                </tr>
              </thead>
              <tbody>
                {list.documents.map((d) => (
                  <tr key={d.id}>
                    <td data-label={tr('common.document')}>
                      <button type="button" className="link" onClick={() => void open(d.id)}>
                        {d.title}
                      </button>
                    </td>
                    <td data-label={tr('knowledge.source')}>{sourceLabels(tr)[d.source]}</td>
                    <td data-label={tr('common.size')}>
                      {charsText(tr, d.chars)}
                      {d.truncated && (
                        <span className="muted"> {tr('knowledge.cutAt200000Characters2')}</span>
                      )}
                    </td>
                    <td data-label={tr('knowledge.updated')}>
                      {dateTimeText(tr, d.updatedAt)}
                      {d.updatedBy ? ` · ${d.updatedBy}` : ''}
                    </td>
                    <td data-label={tr('common.actions')} className="row-actions">
                      {d.source === 'page' && (
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => void refresh(d.id)}
                        >
                          {tr('knowledge.refresh')}
                        </button>
                      )}
                      <MoreMenu
                        name={d.title}
                        items={[
                          {
                            id: 'delete',
                            label: tr('common.delete'),
                            danger: true,
                            question: tr('knowledge.deleteTheDocumentDAgentsStop', { d: d.title }),
                            onSelect: () => remove(d.id),
                          },
                        ]}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </BotArea>
  );
}

/** "Add text", "Edit" and "Rename" (criteria 2, 6). */
function TextForm({
  doc,
  workspaceId,
  onSaved,
  onClose,
}: {
  doc: KbDocumentDetail | null;
  workspaceId: string;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const tr = useT();
  const textOnly = !doc || doc.source === 'text';
  const [title, setTitle] = useState(doc?.title ?? '');
  const [content, setContent] = useState(doc?.content ?? '');
  const label = doc
    ? textOnly
      ? tr('knowledge.editText')
      : tr('knowledge.renameDocument')
    : tr('knowledge.newText');

  async function submit() {
    try {
      if (doc) {
        await api(`/kb/documents/${doc.id}`, {
          method: 'PATCH',
          body: textOnly ? { title, content } : { title },
        });
      } else {
        await api('/kb/documents', { method: 'POST', body: { workspaceId, title, content } });
      }
      await onSaved();
      return null;
    } catch (err) {
      return errorOf(tr, err);
    }
  }

  return (
    <FormDialog title={label} size="wide" onSave={submit} onClose={onClose}>
      <p className="kb-warning" role="note">
        {quoteWarning(tr)}
      </p>
      <label>
        {tr('common.title')}
        <input
          value={title}
          maxLength={KB_TITLE_MAX}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={tr('knowledge.eGExchangePolicy')}
          required
        />
      </label>
      {textOnly && (
        <label>
          {tr('knowledge.content')}
          <textarea
            value={content}
            maxLength={KB_CONTENT_MAX}
            rows={14}
            onChange={(e) => setContent(e.target.value)}
            required
          />
          <span className="muted counter" aria-live="polite">
            {numberText(tr, content.length)} / {numberText(tr, KB_CONTENT_MAX)}
          </span>
        </label>
      )}
    </FormDialog>
  );
}

/** "Import page" (criterion 19). */
function PageForm({
  workspaceId,
  onSaved,
  onClose,
}: {
  workspaceId: string;
  onSaved: () => Promise<void>;
  onClose: () => void;
}) {
  const tr = useT();
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');

  async function submit() {
    try {
      await api('/kb/documents/page', {
        method: 'POST',
        body: { workspaceId, url, ...(title.trim() ? { title } : {}) },
      });
      await onSaved();
      return null;
    } catch (err) {
      return errorOf(tr, err);
    }
  }

  return (
    <FormDialog
      title={tr('knowledge.importPage')}
      saveLabel={tr('knowledge.import')}
      savingLabel={tr('knowledge.readingThePage')}
      onSave={submit}
      onClose={onClose}
    >
      <p className="kb-warning" role="note">
        {quoteWarning(tr)}
      </p>
      <label>
        {tr('knowledge.address')}
        <input
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder={tr('knowledge.httpsWwwYourstoreComExchanges')}
          required
        />
      </label>
      <label>
        {tr('common.title')}
        <input
          value={title}
          maxLength={KB_TITLE_MAX}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={tr('knowledge.usesThePageTitle')}
        />
      </label>
    </FormDialog>
  );
}
