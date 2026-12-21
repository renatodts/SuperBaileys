'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, uploadFile } from '../../../lib/client';
import {
  charsText,
  EMPTY_TEXT,
  KB_CONTENT_MAX,
  KB_PDF_MAX_BYTES,
  KB_TITLE_MAX,
  type KbDocumentDetail,
  type KbList,
  kbErrorText,
  PDF_REPLACE,
  QUOTE_WARNING,
  SOURCE_LABEL,
  usageText,
} from '../../../lib/knowledge';
import type { Me } from '../../../lib/types';
import { TopBar } from '../../chrome';
import { useCompanyChoice } from '../../company-choice';
import { ConfirmButton, ErrorLine } from '../../ui';
import { Icon } from '../../visual';
import { BotTabs } from '../tabs';

type Mode =
  | { kind: 'list' }
  | { kind: 'text'; doc: KbDocumentDetail | null }
  | { kind: 'page' }
  | { kind: 'view'; doc: KbDocumentDetail };

const errorOf = (err: unknown) =>
  err instanceof ApiError ? kbErrorText(err.code, err.status) : kbErrorText(undefined);

const when = (iso: string) =>
  new Date(iso).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });

/** "Bots › Base de conhecimento" (36-knowledge-base criteria 1, 2, 6, 7, 16, 19, 20). */
export function KnowledgeList({ me }: { me: Me }) {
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
      setError(errorOf(err));
    }
  }

  async function sendPdf(file: File) {
    setError(null);
    setNotice(null);
    if (file.size > KB_PDF_MAX_BYTES) {
      setError(kbErrorText(undefined, 413));
      return;
    }
    setBusy('Lendo o PDF…');
    try {
      const blob =
        file.type === 'application/pdf' ? file : new Blob([file], { type: 'application/pdf' });
      await uploadFile('/kb/documents/pdf', blob, { companyId, fileName: file.name });
      await done('PDF adicionado.');
    } catch (err) {
      setError(errorOf(err));
    } finally {
      setBusy(null);
      if (fileRef.current) fileRef.current.value = '';
    }
  }

  async function refresh(id: string) {
    setError(null);
    setNotice(null);
    setBusy('Lendo a página…');
    try {
      const doc = await api<KbDocumentDetail>(`/kb/documents/${id}/refresh`, {
        method: 'POST',
        body: {},
      });
      await load();
      setNotice('Página atualizada.');
      if (mode.kind === 'view') setMode({ kind: 'view', doc });
    } catch (err) {
      setError(errorOf(err));
    } finally {
      setBusy(null);
    }
  }

  async function remove(id: string) {
    setError(null);
    setNotice(null);
    try {
      await api(`/kb/documents/${id}`, { method: 'DELETE' });
      await done('Documento excluído.');
    } catch (err) {
      setError(errorOf(err));
    }
  }

  return (
    <div className="app">
      <TopBar me={me} current="bots" />
      <main className="page bots ai-page skills-page kb-page">
        <h1>Bots</h1>
        <BotTabs me={me} current="knowledge">
          <p className="muted">
            Documentos que os agentes de IA consultam com a ferramenta Buscar na base: políticas,
            preços, catálogo, perguntas frequentes. Ligue a ferramenta na página de cada agente.
          </p>
          <p className="kb-warning" role="note">
            {QUOTE_WARNING}
          </p>
          {companies.length > 1 && (
            <label className="company-pick">
              Empresa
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
              onSaved={() => done('Salvo.')}
              onCancel={() => setMode({ kind: 'list' })}
            />
          )}
          {mode.kind === 'page' && (
            <PageForm
              companyId={companyId}
              onSaved={() => done('Página adicionada.')}
              onCancel={() => setMode({ kind: 'list' })}
            />
          )}
          {mode.kind === 'view' && (
            <section className="bot-box kb-view" aria-label={mode.doc.title}>
              <h2>{mode.doc.title}</h2>
              <p className="muted">
                {SOURCE_LABEL[mode.doc.source]} · {charsText(mode.doc.chars)}
                {mode.doc.url ? ` · ${mode.doc.url}` : ''}
                {mode.doc.fileName ? ` · ${mode.doc.fileName}` : ''}
                {mode.doc.truncated ? ' · cortado em 200.000 caracteres' : ''}
              </p>
              {mode.doc.source === 'pdf' && <p className="muted">{PDF_REPLACE}</p>}
              <pre className="kb-content">{mode.doc.content}</pre>
              <div className="row-actions">
                <button
                  type="button"
                  className="primary"
                  onClick={() => setMode({ kind: 'text', doc: mode.doc })}
                >
                  {mode.doc.source === 'text' ? 'Editar' : 'Renomear'}
                </button>
                {mode.doc.source === 'page' && (
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={() => void refresh(mode.doc.id)}
                  >
                    Atualizar
                  </button>
                )}
                <button type="button" onClick={() => setMode({ kind: 'list' })}>
                  Fechar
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
                Adicionar texto
              </button>
              <label className={`button${busy ? ' disabled' : ''}`}>
                Enviar PDF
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
                Importar página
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
            <p className="empty">Não foi possível carregar a base de conhecimento.</p>
          ) : list === null ? (
            <p className="empty">Carregando…</p>
          ) : (
            <>
              <p className="muted kb-usage">{usageText(list.usage)}</p>
              {list.documents.length === 0 ? (
                <p className="empty">{EMPTY_TEXT}</p>
              ) : (
                <table aria-label="Documentos da base de conhecimento">
                  <thead>
                    <tr>
                      <th>Documento</th>
                      <th>Origem</th>
                      <th>Tamanho</th>
                      <th>Atualizado</th>
                      <th aria-label="Ações" />
                    </tr>
                  </thead>
                  <tbody>
                    {list.documents.map((d) => (
                      <tr key={d.id}>
                        <td data-label="Documento">
                          <button type="button" className="link" onClick={() => void open(d.id)}>
                            {d.title}
                          </button>
                        </td>
                        <td data-label="Origem">{SOURCE_LABEL[d.source]}</td>
                        <td data-label="Tamanho">
                          {charsText(d.chars)}
                          {d.truncated && (
                            <span className="muted"> · cortado em 200.000 caracteres</span>
                          )}
                        </td>
                        <td data-label="Atualizado">
                          {when(d.updatedAt)}
                          {d.updatedBy ? ` · ${d.updatedBy}` : ''}
                        </td>
                        <td data-label="Ações" className="row-actions">
                          <button type="button" onClick={() => void open(d.id)}>
                            Abrir
                          </button>
                          {d.source === 'page' && (
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => void refresh(d.id)}
                            >
                              Atualizar
                            </button>
                          )}
                          <ConfirmButton
                            label="Excluir"
                            question={`Excluir o documento ${d.title}? Os agentes deixam de consultá-lo.`}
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
  const textOnly = !doc || doc.source === 'text';
  const [title, setTitle] = useState(doc?.title ?? '');
  const [content, setContent] = useState(doc?.content ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const label = doc ? (textOnly ? 'Editar texto' : 'Renomear documento') : 'Novo texto';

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
      setError(errorOf(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="bot-box skill-form" onSubmit={submit} aria-label={label}>
      <h2>{label}</h2>
      <p className="kb-warning" role="note">
        {QUOTE_WARNING}
      </p>
      <label>
        Título
        <input
          value={title}
          maxLength={KB_TITLE_MAX}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Ex.: Política de trocas"
          required
        />
      </label>
      {textOnly && (
        <label>
          Conteúdo
          <textarea
            value={content}
            maxLength={KB_CONTENT_MAX}
            rows={14}
            onChange={(e) => setContent(e.target.value)}
            required
          />
          <span className="muted counter" aria-live="polite">
            {content.length.toLocaleString('pt-BR')} / {KB_CONTENT_MAX.toLocaleString('pt-BR')}
          </span>
        </label>
      )}
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="submit" className="primary">
          {saving ? 'Salvando…' : 'Salvar'}
        </button>
        <button type="button" onClick={onCancel}>
          Cancelar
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
      setError(errorOf(err));
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="bot-box skill-form" onSubmit={submit} aria-label="Importar página">
      <h2>Importar página</h2>
      <p className="kb-warning" role="note">
        {QUOTE_WARNING}
      </p>
      <label>
        Endereço
        <input
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://www.sualoja.com.br/trocas"
          required
        />
      </label>
      <label>
        Título (opcional)
        <input
          value={title}
          maxLength={KB_TITLE_MAX}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Usa o título da página"
        />
      </label>
      <ErrorLine error={error} />
      <div className="row-actions">
        <button type="submit" className="primary">
          {saving ? 'Lendo a página…' : 'Importar'}
        </button>
        <button type="button" onClick={onCancel}>
          Cancelar
        </button>
      </div>
    </form>
  );
}
