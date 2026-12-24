import { redirect } from 'next/navigation';
import { getT, loadVersion, requireMe } from '../../../lib/server';
import { agencyAddress, isSection, one, type Query, settingsSections } from '../../../lib/settings';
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
  if (section === 'agency') redirect(agencyAddress(me, one(query.tab)));
  if (!isSection(section)) redirect('/settings');
  // Privacy was a tab of Service on its first day, and the address of an open page was kept
  if (section === 'service' && one(query.tab) === 'privacy') {
    const workspace = one(query.workspace);
    redirect(`/settings/privacy${workspace ? `?${new URLSearchParams({ workspace })}` : ''}`);
  }
  const current = settingsSections(tr, me).find((s) => s.id === section);
  if (!current) redirect('/');
  return (
    <Settings
      me={me}
      section={section}
      tab={one(query.tab) ?? ''}
      workspace={one(query.workspace) ?? null}
      version={section === 'platform' ? await loadVersion() : null}
    />
  );
}
