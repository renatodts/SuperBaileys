import { redirect } from 'next/navigation';
import { getT, loadVersion, requireMe } from '../../../lib/server';
import { isSection, one, type Query, settingsSections, tabOf } from '../../../lib/settings';
import { Settings } from '../settings';

export const dynamic = 'force-dynamic';

export default async function SettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ section: string }>;
  searchParams: Promise<Query>;
}) {
  const [{ section }, query, me, tr] = await Promise.all([
    params,
    searchParams,
    requireMe(),
    getT(),
  ]);
  if (!isSection(section)) redirect('/settings');
  const current = settingsSections(tr, me).find((s) => s.id === section);
  if (!current) redirect('/');
  return (
    <Settings
      me={me}
      section={section}
      tab={tabOf(current, one(query.tab))}
      company={one(query.company) ?? null}
      agency={one(query.agency) ?? null}
      version={section === 'platform' ? await loadVersion() : null}
    />
  );
}
