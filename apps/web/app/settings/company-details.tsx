'use client';

import { useToast } from '@superbaileys/ui';
import { useRouter } from 'next/navigation';
import { api } from '../../lib/client';
import { useT } from '../i18n';
import { ErrorLine, useRunner } from '../ui';
import { useSettings } from './parts';

/** Workspace › Details: its name, which its admin changes (118-workspaces-only criterion 25). */
export function CompanyDetails({ companyId }: { companyId: string }) {
  const tr = useT();
  const router = useRouter();
  const { me } = useSettings();
  const setNotice = useToast('success');
  const { error, busy, run } = useRunner();
  const company = me.companies.find((c) => c.id === companyId);
  if (!company) return null;

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setNotice(null);
    const name = String(new FormData(e.currentTarget).get('name') ?? '');
    const r = await run(() =>
      api(`/account/companies/${companyId}`, { method: 'PATCH', body: { name } }),
    );
    if (!r) return;
    setNotice(tr('settings.companySaved'));
    router.refresh();
  }
  return (
    <form className="ui-card" onSubmit={(e) => void save(e)} aria-label={tr('team.companyName')}>
      <div className="settings-form">
        <label>
          {tr('team.companyName')}
          <input name="name" required maxLength={80} defaultValue={company.name} />
        </label>
      </div>
      <ErrorLine error={error} />
      <div className="row-actions">
        <button className="primary" type="submit" disabled={busy}>
          {busy ? tr('common.saving') : tr('common.save')}
        </button>
      </div>
    </form>
  );
}
