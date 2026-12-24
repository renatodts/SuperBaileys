import { redirect } from 'next/navigation';
import { canWork, lacksWorkspace } from '../../lib/brand';
import { salesTabOf } from '../../lib/sales';
import { getT, requireMe } from '../../lib/server';
import { TopBar } from '../chrome';
import { NoWorkspace } from '../ui';
import { Sales } from './sales';

export const dynamic = 'force-dynamic';

export default async function SalesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const me = await requireMe();
  // 09-sales criterion 1: no funnel for someone with no workspace to work in
  if (!canWork(me)) redirect('/');
  if (lacksWorkspace(me)) {
    const tr = await getT();
    return (
      <div className="app">
        <TopBar me={me} current="sales" />
        <main className="page sales">
          <h1>{tr('sales.sales')}</h1>
          <NoWorkspace />
        </main>
      </div>
    );
  }
  // 10-chat-voice-deals criterion 13: "See all in the pipeline" opens on a workspace and a contact
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : undefined);
  return (
    <Sales
      me={me}
      workspaceId={one(sp.workspaceId)}
      contact={one(sp.contact)}
      pipeline={one(sp.pipeline)}
      tab={salesTabOf(one(sp.tab))}
    />
  );
}
