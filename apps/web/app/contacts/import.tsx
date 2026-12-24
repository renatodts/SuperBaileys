'use client';

import { useState } from 'react';
import { ApiError, api, uploadFile } from '../../lib/client';
import { crmErrorText, type ImportReport } from '../../lib/crm';
import type { Translate } from '../../lib/i18n';
import { skippedReason } from '../../lib/server-text';
import type { Me } from '../../lib/types';
import { useT } from '../i18n';
import { ErrorLine, Hint, Modal } from '../ui';
import { Icon } from '../visual';
import { useWorkspaceChoice } from '../workspace-choice';
import { errorOf } from './tags';

export const foreignHint = (tr: Translate) => tr('contacts.numbersFromOtherCountriesNeedTo');

/** The workspace picker of the two panels: hidden when there is only one choice. */
function WorkspacePick({
  workspaces,
  value,
  onChange,
  id,
}: {
  workspaces: Me['workspaces'];
  value: string;
  onChange: (v: string) => void;
  id: string;
}) {
  const tr = useT();
  if (workspaces.length <= 1) return null;
  return (
    <label htmlFor={id}>
      {tr('common.workspace')}
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
        {workspaces.map((c) => (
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
  const tr = useT();
  return (
    <div className="import-report" aria-live="polite">
      <h3>
        {tr('contacts.valueInWorkspace', {
          value: done ? tr('contacts.importFinished') : tr('contacts.preview'),
          workspace: report.workspace.name,
        })}
      </h3>
      <p>
        {tr('contacts.importSummary', {
          rows: report.rows,
          created: report.created,
          updated: report.updated,
          skipped: report.skippedCount,
        })}
      </p>
      {report.newTags.length > 0 && (
        <p>
          {done ? tr('contacts.tagsCreated') : tr('contacts.tagsToCreate')}:{' '}
          {report.newTags.join(', ')}
        </p>
      )}
      {report.unknownColumns.length > 0 && (
        <p className="muted">
          {tr('contacts.ignoredColumnsUnknowncolumns', {
            unknownColumns: report.unknownColumns.join(', '),
          })}
        </p>
      )}
      {report.skipped.length > 0 && (
        <details open={!done}>
          <summary>
            {tr('contacts.skippedRows')}
            {report.skippedCount > report.skipped.length
              ? tr('contacts.theFirstSkippedOfSkippedcount', {
                  skipped: report.skipped.length,
                  skippedCount: report.skippedCount,
                })
              : ''}
          </summary>
          <ul className="skipped-list">
            {report.skipped.map((s) => (
              <li key={s.line}>
                {tr('contacts.rowLineReason', { line: s.line, reason: skippedReason(tr, s) })}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** "Import CSV" (criteria 32-42): a dry run first, then the same file for real. */
export function ImportButton({
  workspaces,
  userId,
}: {
  workspaces: Me['workspaces'];
  userId: string;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [workspaceId, setWorkspaceId] = useWorkspaceChoice(userId, workspaces);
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
        workspaceId,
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
          ? errorOf(tr, err)
          : dryRun
            ? crmErrorText(tr, undefined)
            : tr('contacts.theImportFailedNothingWasSaved'),
      );
    } finally {
      setBusy(false);
    }
  }
  const toWrite = preview ? preview.created + preview.updated : 0;

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        {tr('contacts.importCsv')}
      </button>
      {open && (
        <Modal
          label={tr('contacts.importCsv')}
          title={tr('contacts.importCsv')}
          onClose={() => {
            setOpen(false);
            reset();
          }}
        >
          {!result && (
            <form
              className="stack"
              onSubmit={(e) => {
                e.preventDefault();
                void send(true);
              }}
            >
              <WorkspacePick
                id="import-workspace"
                workspaces={workspaces}
                value={workspaceId}
                onChange={(v) => {
                  setWorkspaceId(v);
                  setPreview(null);
                }}
              />
              <label htmlFor="import-file">
                {tr('contacts.csvFile')}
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
                {tr('contacts.recognizedColumnsNomeNameTelefonePhone', {
                  foreignhint: foreignHint(tr),
                })}
              </p>
              {!preview && (
                <div className="row-actions">
                  <button type="submit" className="primary" disabled={!file || busy}>
                    {busy ? tr('contacts.reading') : tr('contacts.seePreview')}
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
                    ? tr('contacts.importing')
                    : tr('contacts.importTowriteContactIntoWorkspace', {
                        toWrite,
                        workspace: preview.workspace.name,
                      })}
                </button>
                <button type="button" onClick={reset}>
                  {tr('common.cancel')}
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
                  {tr('common.close')}
                </button>
              </div>
            </>
          )}
        </Modal>
      )}
    </>
  );
}

/** "New contact" (criteria 43, 43a): any member; a known phone offers the existing contact. */
export function NewContactButton({
  workspaces,
  userId,
}: {
  workspaces: Me['workspaces'];
  userId: string;
}) {
  const tr = useT();
  const [open, setOpen] = useState(false);
  const [workspaceId, setWorkspaceId] = useWorkspaceChoice(userId, workspaces);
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
        body: { workspaceId, name, phone },
      });
      window.location.href = `/contacts/${id}`;
    } catch (err) {
      setError(errorOf(tr, err));
      if (err instanceof ApiError && err.code === 'contact_exists') {
        setExisting(String(err.body.contactId ?? ''));
      }
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" className="primary" onClick={() => setOpen(true)}>
        <Icon name="plus" />
        {tr('contacts.newContact')}
      </button>
      {open && (
        <Modal
          label={tr('contacts.newContact')}
          title={tr('contacts.newContact')}
          onClose={() => setOpen(false)}
        >
          <form
            className="stack"
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <WorkspacePick
              id="new-contact-workspace"
              workspaces={workspaces}
              value={workspaceId}
              onChange={setWorkspaceId}
            />
            <label htmlFor="new-contact-name">
              {tr('common.name')}
              <input
                id="new-contact-name"
                value={name}
                maxLength={120}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label htmlFor="new-contact-phone">
              {tr('contacts.phone')}
              <input
                id="new-contact-phone"
                aria-describedby="new-contact-phone-help"
                type="tel"
                required
                placeholder="(11) 98765-4321"
                value={phone}
                maxLength={40}
                onChange={(e) => setPhone(e.target.value)}
              />
              <Hint id="new-contact-phone-help">{foreignHint(tr)}</Hint>
            </label>
            <ErrorLine error={error} />
            {existing && (
              <p>
                <a href={`/contacts/${existing}`}>{tr('contacts.openContact')}</a>
              </p>
            )}
            <div className="row-actions">
              <button type="submit" className="primary" disabled={busy || !phone.trim()}>
                {busy ? tr('common.saving') : tr('contacts.createContact')}
              </button>
              <button type="button" onClick={() => setOpen(false)}>
                {tr('common.cancel')}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  );
}
