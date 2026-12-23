'use client';

import { useToast } from '@superbaileys/ui';
import { useRouter } from 'next/navigation';
import { api } from '../../lib/client';
import { severalCompanies } from '../../lib/mode';
import { useT } from '../i18n';
import { ErrorLine, useRunner } from '../ui';
import { useSettings } from './parts';

/** Company › Details: the name of the one company (91-operation-mode criterion 10). */
export function CompanyDetails() {
  const tr = useT();
  const router = useRouter();
  const { me, agencies } = useSettings();
  const setNotice = useToast('success');
  const { error, busy, run } = useRunner();
  const company = me.companies[0];
  if (severalCompanies(me) || !me.isMaster || !company) return null;

  async function save(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setNotice(null);
    const name = String(new FormData(e.currentTarget).get('name') ?? '');
    const r = await run(() =>
      api(`/account/companies/${company?.id}`, { method: 'PATCH', body: { name } }),
    );
    if (!r) return;
    setNotice(tr('settings.companySaved'));
    router.refresh();
    // the agency may have followed the name
    if (me.isSuperAdmin) void agencies.reload();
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
