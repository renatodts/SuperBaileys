'use client';

import { useToast } from '@superbaileys/ui';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { api } from '../../lib/client';
import { useT } from '../i18n';
import { ErrorLine, Modal, MoreMenu, useRunner } from '../ui';
import { AddButton, type Company, Rows, useSettings } from './parts';

/** Agency › Companies (82-settings-page criterion 11). */
export function Companies() {
  const tr = useT();
  const router = useRouter();
  const { companies, companiesFailed, reloadCompanies } = useSettings();
  const [editing, setEditing] = useState<Company | 'new' | null>(null);
  const setNotice = useToast('success');

  return (
    <>
      <AddButton
        label={tr('team.newCompany')}
        onClick={() => {
          setNotice(null);
          setEditing('new');
        }}
      />
      <Rows
        label={tr('settings.companies')}
        head={[tr('common.company'), tr('common.status')]}
        empty={tr('team.noCompaniesYet')}
        failed={companiesFailed && !companies && tr('settings.couldntLoadTheList')}
        onRetry={() => void reloadCompanies()}
        items={
          companies &&
          companies.map((c) => ({
            id: c.id,
            name: c.name,
            sub: [c.isDefault && tr('common.primary'), tr('settings.nPeople', { n: c.members })]
              .filter(Boolean)
              .join(' · '),
            state:
              c.status === 'active' ? (
                <span className="badge">{tr('common.active')}</span>
              ) : (
                <span className="badge warn">{tr('team.archived')}</span>
              ),
            open: {
              label: tr('admin.editA', { a: c.name }),
              onOpen: () => {
                setNotice(null);
                setEditing(c);
              },
            },
          }))
        }
      />
      {editing && (
        <CompanyDialog
          company={editing === 'new' ? null : editing}
          onClose={() => setEditing(null)}
          onDone={async (text) => {
            setEditing(null);
            setNotice(text);
            await reloadCompanies();
            // `me` holds the companies the pickers offer
            router.refresh();
          }}
        />
      )}
    </>
  );
}

/** Adds, renames, archives or unarchives a company. */
function CompanyDialog({
  company,
  onClose,
  onDone,
}: {
  company: Company | null;
  onClose: () => void;
  onDone: (text: string) => Promise<void>;
}) {
  const tr = useT();
  const { error, busy, run } = useRunner();
  const title = company ? tr('admin.editA', { a: company.name }) : tr('team.newCompany');

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const name = String(new FormData(e.currentTarget).get('name') ?? '');
    const r = await run(() =>
      company
        ? api(`/account/companies/${company.id}`, { method: 'PATCH', body: { name } })
        : api('/account/companies', { method: 'POST', body: { name } }),
    );
    if (r) await onDone(company ? tr('settings.companySaved') : tr('team.companyCreated'));
  }
  async function change(what: 'archive' | 'unarchive') {
    const ok = await run(async () => {
      await api(`/account/companies/${company?.id}/${what}`, { method: 'POST' });
      return true;
    });
    if (ok) await onDone(tr('settings.companySaved'));
  }

  return (
    <Modal
      label={title}
      title={title}
      onClose={onClose}
      actions={
        company?.status === 'active' && (
          <MoreMenu
            name={company.name}
            items={[
              {
                id: 'archive',
                label: tr('team.archive'),
                question: tr('team.archiveCTheAttendantsLoseAccess', { c: company.name }),
                onSelect: () => change('archive'),
              },
            ]}
          />
        )
      }
      footer={
        <>
          <button className="primary" type="submit" form="company-form" disabled={busy}>
            {busy ? tr('common.saving') : company ? tr('common.save') : tr('team.createCompany')}
          </button>
          <button type="button" onClick={onClose}>
            {tr('common.cancel')}
          </button>
          {company?.status === 'archived' && (
            <span className="apart">
              <button type="button" disabled={busy} onClick={() => void change('unarchive')}>
                {tr('team.unarchive')}
              </button>
            </span>
          )}
        </>
      }
    >
      <form id="company-form" className="stack" onSubmit={submit} aria-label={title}>
        <label>
          {tr('team.companyName')}
          <input name="name" required maxLength={80} defaultValue={company?.name ?? ''} />
        </label>
        <ErrorLine error={error} />
      </form>
    </Modal>
  );
}
