'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, uploadFile } from '../../../lib/client';
import { dateTimeText, numberText } from '../../../lib/dates';
import type { Translate } from '../../../lib/i18n';
import {
  charsText,
  emptyText,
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
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { useCompanyChoice } from '../../company-choice';
import { useT } from '../../i18n';
import { ConfirmButton, ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { BotTabs } from '../tabs';

type Mode =
  | { kind: 'list' }
  | { kind: 'text'; doc: KbDocumentDetail | null }
  | { kind: 'page' }
  | { kind: 'view'; doc: KbDocumentDetail };

const errorOf = (tr: Translate, err: unknown) =>
  err instanceof ApiError ? kbErrorText(tr, err.code, err.status) : kbErrorText(tr, undefined);

/** "Bots › Base de conhecimento" (36-knowledge-base criteria 1, 2, 6, 7, 16, 19, 20). */
export function KnowledgeList({ me }: { me: Me }) {
  const tr = useT();
  const companies = me.companies
    .filter((c) => c.role === 'admin' || me.isMaster)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  const [companyId, setCompanyId] = useCompanyChoice(me.user.id, companies);
  const [list, setList] = useState<KbList | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: 'list' });
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    if (!companyId) return;
    try {
      setList(await api<KbList>(`/kb/documents?companyId=${companyId}`));
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [companyId]);

  useEffect(() => {
    void load();
  }, [load]);

  const done = async (text: string) => {
    setMode({ kind: 'list' });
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
      await uploadFile('/kb/documents/pdf', blob, { companyId, fileName: file.name });
      await done(tr('knowledge.pdfAdded'));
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
      if (mode.kind === 'view') setMode({ kind: 'view', doc });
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
      await done(tr('knowledge.documentDeleted'));
    } catch (err) {
      setError(errorOf(tr, err));
    }
  }

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bots ai-page skills-page kb-page">
        <h1>{tr('common.bots')}</h1>
        <BotTabs me={me} current="knowledge">
          <p className="muted">{tr('knowledge.documentsThatAiAgentsLookUp')}</p>
          <p className="kb-warning" role="note">
            {quoteWarning(tr)}
          </p>
          {companies.length > 1 && (
            <label className="company-pick">
              {tr('common.company')}
              <select
                value={companyId}
                onChange={(e) => {
                  setMode({ kind: 'list' });
                  setCompanyId(e.target.value);
                }}
              >
                {companies.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {mode.kind === 'text' && (
            <TextForm
              doc={mode.doc}
              companyId={companyId}
              onSaved={() => done(tr('common.saved'))}
              onCancel={() => setMode({ kind: 'list' })}
            />
          )}
          {mode.kind === 'page' && (
            <PageForm
              companyId={companyId}
              onSaved={() => done(tr('knowledge.pageAdded'))}
              onCancel={() => setMode({ kind: 'list' })}
            />
          )}
          {mode.kind === 'view' && (
            <section className="bot-box kb-view" aria-label={mode.doc.title}>
              <h2>{mode.doc.title}</h2>
              <p className="muted">
                {sourceLabels(tr)[mode.doc.source]} · {charsText(tr, mode.doc.chars)}
                {mode.doc.url ? ` · ${mode.doc.url}` : ''}
                {mode.doc.fileName ? ` · ${mode.doc.fileName}` : ''}
                {mode.doc.truncated ? tr('knowledge.cutAt200000Characters') : ''}
              </p>
              {mode.doc.source === 'pdf' && <p className="muted">{pdfReplace(tr)}</p>}
              <pre className="kb-content">{mode.doc.content}</pre>
              <div className="row-actions">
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
                <button type="button" onClick={() => setMode({ kind: 'list' })}>
                  {tr('common.close')}
                </button>
              </div>
            </section>
          )}
          {mode.kind === 'list' && (
            <div className="row-actions">
              <button
                type="button"
                className="primary"
                onClick={() => setMode({ kind: 'text', doc: null })}
              >
                <Icon name="plus" />

                {tr('knowledge.addText')}
              </button>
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
            </div>
          )}
          {busy && (
            <p className="muted" aria-live="polite">
              {busy}
            </p>
          )}
          {notice && (
            <p className="muted" role="status">
              {notice}
            </p>
          )}
          <ErrorLine error={error} />
          {failed ? (
            <p className="empty">{tr('knowledge.couldntLoadTheKnowledgeBase')}</p>
          ) : list === null ? (
            <p className="empty">{tr('common.loading')}</p>
          ) : (
            <>
              <p className="muted kb-usage">{usageText(tr, list.usage)}</p>
              {list.documents.length === 0 ? (
                <p className="empty">{emptyText(tr)}</p>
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
                          <button type="button" onClick={() => void open(d.id)}>
                            {tr('knowledge.open')}
                          </button>
                          {d.source === 'page' && (
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => void refresh(d.id)}
                            >
                              {tr('knowledge.refresh')}
                            </button>
                          )}
                          <ConfirmButton
                            label={tr('common.delete')}
                            question={tr('knowledge.deleteTheDocumentDAgentsStop', { d: d.title })}
                            onConfirm={() => remove(d.id)}
                          />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </>
          )}
        </BotTabs>
      </main>
    </div>
  );
}

/** "Adicionar texto", "Editar" and "Renomear" (criteria 2, 6). */
function TextForm({
  doc,
  companyId,
  onSaved,
  onCancel,
}: {
  doc: KbDocumentDetail | null;
  companyId: string;
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const tr = useT();
  const textOnly = !doc || doc.source === 'text';
  const [title, setTitle] = useState(doc?.title ?? '');
  const [content, setContent] = useState(doc?.content ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const label = doc
    ? textOnly
      ? tr('knowledge.editText')
      : tr('knowledge.renameDocument')
    : tr('knowledge.newText');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      if (doc) {
        await api(`/kb/documents/${doc.id}`, {
          method: 'PATCH',
          body: textOnly ? { title, content } : { title },
        });
      } else {
        await api('/kb/documents', { method: 'POST', body: { companyId, title, content } });
      }
      await onSaved();
    } catch (err) {
      setError(errorOf(tr, err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="bot-box skill-form" onSubmit={submit} aria-label={label}>
      <h2>{label}</h2>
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
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="submit" className="primary">
          {saving ? tr('common.saving') : tr('common.save')}
        </button>
        <button type="button" onClick={onCancel}>
          {tr('common.cancel')}
        </button>
      </div>
    </form>
  );
}

/** "Importar página" (criterion 19). */
function PageForm({
  companyId,
  onSaved,
  onCancel,
}: {
  companyId: string;
  onSaved: () => Promise<void>;
  onCancel: () => void;
}) {
  const tr = useT();
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await api('/kb/documents/page', {
        method: 'POST',
        body: { companyId, url, ...(title.trim() ? { title } : {}) },
      });
      await onSaved();
    } catch (err) {
      setError(errorOf(tr, err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="bot-box skill-form" onSubmit={submit} aria-label={tr('knowledge.importPage')}>
      <h2>{tr('knowledge.importPage')}</h2>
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
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="submit" className="primary">
          {saving ? tr('knowledge.readingThePage') : tr('knowledge.import')}
        </button>
        <button type="button" onClick={onCancel}>
          {tr('common.cancel')}
        </button>
      </div>
    </form>
  );
}
