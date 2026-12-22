import { redirect } from 'next/navigation';
import { getT, requireMe } from '../../../lib/server';
import { TopBar } from '../../chrome';
import { FieldsAdmin } from '../../contacts/fields';
import { Icon } from '../../visual';

export const dynamic = 'force-dynamic';

/** The company's own deal fields (63-sales-pipelines criterion 12): admins and masters only. */
export default async function DealFieldsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const tr = await getT();
  const { companyId } = await searchParams;
  const me = await requireMe();
  const managed = me.companies.filter((c) => c.role === 'admin');
  if (managed.length === 0) redirect('/sales');
  return (
    <div className="app">
      <TopBar me={me} current="sales" />
      <main className="page contacts">
        <p>
          <a href="/sales" className="back-link">
            <Icon name="back" size={16} /> {tr('sales.sales')}
          </a>
        </p>
        <h1>{tr('sales.dealFields')}</h1>
        <p className="muted">{tr('sales.theInformationYourCompanyKeepsIn')}</p>
        <FieldsAdmin
          companies={managed}
          userId={me.user.id}
          owner="deal"
          wanted={typeof companyId === 'string' ? companyId : undefined}
        />
      </main>
    </div>
  );
}
