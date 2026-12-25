import { redirect } from 'next/navigation';
import { getT, loadVersion, requireMe } from '../../../lib/server';
import {
  agencyAddress,
  defaultBrandAddress,
  isSection,
  one,
  type Query,
  settingsSections,
  sharedConnectionsAddress,
} from '../../../lib/settings';
import { Settings } from '../settings';

export const dynamic = 'force-dynamic';

export default async function SettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ section: string }>;
  searchParams: Promise<Query>;
}) {
  const [{ section }, query] = await Promise.all([params, searchParams]);
  // Platform is opened from a workspace's domain too, where the person signed in only there
  const [me, tr] = await Promise.all([
    requireMe(section === 'platform' ? '/settings/platform' : undefined),
    getT(),
  ]);
  if (section === 'agency') redirect(agencyAddress(me, one(query.tab)));
  if (!isSection(section)) redirect('/settings');
  // Privacy was a tab of Service on its first day, and the address of an open page was kept
  if (section === 'service' && one(query.tab) === 'privacy') {
    const workspace = one(query.workspace);
    redirect(`/settings/privacy${workspace ? `?${new URLSearchParams({ workspace })}` : ''}`);
  }
  // the default brand was a tab of Platform
  if (section === 'platform' && me.isSuperAdmin && one(query.tab) === 'brand')
    redirect(defaultBrandAddress(me));
  // so were the AI connections
  if (section === 'platform' && me.isSuperAdmin && one(query.tab) === 'connections')
    redirect(sharedConnectionsAddress(me));
  const current = settingsSections(tr, me).find((s) => s.id === section);
  if (!current) redirect('/');
  return (
    <Settings
      me={me}
      section={section}
      tab={one(query.tab) ?? ''}
      workspace={one(query.workspace) ?? null}
      version={section === 'platform' && me.isSuperAdmin ? await loadVersion() : null}
    />
  );
}
