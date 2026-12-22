import { redirect } from 'next/navigation';
import { getT, requireMe } from '../../../../lib/server';
import { TopBar } from '../../../chrome';
import { Icon } from '../../../visual';
import { CompanyEvents } from './company-events';

export const dynamic = 'force-dynamic';

/** What went to the store and came from it (73-store-check criterion 14): admins and masters only. */
export default async function StoreEventsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const tr = await getT();
  const { companyId } = await searchParams;
  const me = await requireMe();
  const managed = me.companies.filter((c) => c.role === 'admin');
  if (managed.length === 0) redirect('/sales');
  const wanted = typeof companyId === 'string' ? companyId : undefined;
  return (
    <div className="app">
      <TopBar me={me} current="sales" />
      <main className="page events-page">
        <p>
          <a href="/sales/store" className="back-link">
            <Icon name="back" size={16} /> {tr('store.store')}
          </a>
        </p>
        <h1>{tr('storeEvents.title')}</h1>
        <p className="muted">{tr('storeEvents.about')}</p>
        <CompanyEvents companies={managed} userId={me.user.id} wanted={wanted} />
      </main>
    </div>
  );
}
