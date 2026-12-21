'use client';

import { useState } from 'react';
import { ApiError, api, uploadFile } from '../../lib/client';
import { crmErrorText, type ImportReport } from '../../lib/crm';
import type { Me } from '../../lib/types';
import { useCompanyChoice } from '../company-choice';
import { ErrorLine, Modal } from '../ui';
import { errorOf } from './tags';

export const FOREIGN_HINT = 'Números de outros países precisam começar com + e o código do país.';

/** The company picker of the two panels: hidden when there is only one choice. */
function CompanyPick({
  companies,
  value,
  onChange,
  id,
}: {
  companies: Me['companies'];
  value: string;
  onChange: (v: string) => void;
  id: string;
}) {
  if (companies.length <= 1) return null;
  return (
    <label htmlFor={id}>
      Empresa
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {companies.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </select>
    </label>
  );
}

/** Report of a dry or real run (criterion 32). */
function ReportView({ report, done }: { report: ImportReport; done: boolean }) {
  return (
    <div className="import-report" aria-live="polite">
      <h3>
        {done ? 'Importação concluída' : 'Prévia'} em {report.company.name}
      </h3>
      <p>
        {report.rows} {report.rows === 1 ? 'linha' : 'linhas'}: {report.created}{' '}
        {report.created === 1 ? 'novo' : 'novos'}, {report.updated}{' '}
        {report.updated === 1 ? 'atualizado' : 'atualizados'}, {report.skippedCount}{' '}
        {report.skippedCount === 1 ? 'ignorado' : 'ignorados'}
      </p>
      {report.newTags.length > 0 && (
        <p>
          {done ? 'Etiquetas criadas' : 'Etiquetas a criar'}: {report.newTags.join(', ')}
        </p>
      )}
      {report.unknownColumns.length > 0 && (
        <p className="muted">Colunas ignoradas: {report.unknownColumns.join(', ')}</p>
      )}
      {report.skipped.length > 0 && (
        <details open={!done}>
          <summary>
            Linhas ignoradas
            {report.skippedCount > report.skipped.length
              ? ` (as primeiras ${report.skipped.length} de ${report.skippedCount})`
              : ''}
          </summary>
          <ul className="skipped-list">
            {report.skipped.map((s) => (
              <li key={s.line}>
                Linha {s.line}: {s.reason}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** "Importar CSV" (criteria 32-42): a dry run first, then the same file for real. */
export function ImportButton({
  companies,
  userId,
}: {
  companies: Me['companies'];
  userId: string;
}) {
  const [open, setOpen] = useState(false);
  const [companyId, setCompanyId] = useCompanyChoice(userId, companies);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<ImportReport | null>(null);
  const [result, setResult] = useState<ImportReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  function reset() {
    setFile(null);
    setPreview(null);
    setResult(null);
    setError(null);
  }
  async function send(dryRun: boolean) {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const report = await uploadFile<ImportReport>('/contacts/import', file, {
        companyId,
        fileName: file.name,
        ...(dryRun ? { dryRun: '1' } : {}),
      });
      if (dryRun) setPreview(report);
      else setResult(report);
    } catch (err) {
      const known = err instanceof ApiError && err.status < 500 && err.code;
      // Criterion 39: a failed confirmed run wrote nothing.
      setError(
        known
          ? errorOf(err)
          : dryRun
            ? crmErrorText(undefined)
            : 'A importação falhou. Nada foi gravado.',
      );
    } finally {
      setBusy(false);
    }
  }
  const toWrite = preview ? preview.created + preview.updated : 0;

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Importar CSV
      </button>
      {open && (
        <Modal
          label="Importar CSV"
          onClose={() => {
            setOpen(false);
            reset();
          }}
        >
          <h2>Importar CSV</h2>
          {!result && (
            <form
              className="field-form"
              onSubmit={(e) => {
                e.preventDefault();
                void send(true);
              }}
            >
              <CompanyPick
                id="import-company"
                companies={companies}
                value={companyId}
                onChange={(v) => {
                  setCompanyId(v);
                  setPreview(null);
                }}
              />
              <label htmlFor="import-file">
                Arquivo CSV
                <input
                  id="import-file"
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => {
                    setFile(e.target.files?.[0] ?? null);
                    setPreview(null);
                    setError(null);
                  }}
                />
              </label>
              <p className="muted">
                Colunas reconhecidas: nome, telefone (ou celular, whatsapp), etiquetas e os campos
                da empresa. {FOREIGN_HINT}
              </p>
              {!preview && (
                <div className="row-actions">
                  <button type="submit" className="primary" disabled={!file || busy}>
                    {busy ? 'Lendo…' : 'Ver prévia'}
                  </button>
                </div>
              )}
            </form>
          )}
          <ErrorLine error={error} />
          {preview && !result && (
            <>
              <ReportView report={preview} done={false} />
              <div className="row-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={busy || toWrite === 0}
                  onClick={() => void send(false)}
                >
                  {busy
                    ? 'Importando…'
                    : `Importar ${toWrite} ${toWrite === 1 ? 'contato' : 'contatos'} em ${preview.company.name}`}
                </button>
                <button type="button" onClick={reset}>
                  Cancelar
                </button>
              </div>
            </>
          )}
          {result && (
            <>
              <ReportView report={result} done />
              <div className="row-actions">
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    reset();
                  }}
                >
                  Fechar
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
    </>
  );
}

/** "Novo contato" (criteria 43, 43a): any member; a known phone offers the existing contact. */
export function NewContactButton({
  companies,
  userId,
}: {
  companies: Me['companies'];
  userId: string;
}) {
  const [open, setOpen] = useState(false);
  const [companyId, setCompanyId] = useCompanyChoice(userId, companies);
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    setError(null);
    setExisting(null);
    try {
      const { id } = await api<{ id: string }>('/contacts', {
        method: 'POST',
        body: { companyId, name, phone },
      });
      window.location.href = `/contacts/${id}`;
    } catch (err) {
      setError(errorOf(err));
      if (err instanceof ApiError && err.code === 'contact_exists') {
        setExisting(String(err.body.contactId ?? ''));
      }
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="primary" onClick={() => setOpen(true)}>
        Novo contato
      </button>
      {open && (
        <Modal label="Novo contato" onClose={() => setOpen(false)}>
          <h2>Novo contato</h2>
          <form
            className="field-form"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <CompanyPick
              id="new-contact-company"
              companies={companies}
              value={companyId}
              onChange={setCompanyId}
            />
            <label htmlFor="new-contact-name">
              Nome
              <input
                id="new-contact-name"
                value={name}
                maxLength={120}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label htmlFor="new-contact-phone">
              Telefone
              <input
                id="new-contact-phone"
                type="tel"
                required
                placeholder="(11) 98765-4321"
                value={phone}
                maxLength={40}
                onChange={(e) => setPhone(e.target.value)}
              />
            </label>
            <p className="muted">{FOREIGN_HINT}</p>
            <ErrorLine error={error} />
            {existing && (
              <p>
                <a href={`/contacts/${existing}`}>Abrir contato</a>
              </p>
            )}
            <div className="row-actions">
              <button type="submit" className="primary" disabled={busy || !phone.trim()}>
                {busy ? 'Salvando…' : 'Criar contato'}
              </button>
              <button type="button" onClick={() => setOpen(false)}>
                Cancelar
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
