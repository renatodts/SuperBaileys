import { redirect } from 'next/navigation';
import { getT, requireMe } from '../../../lib/server';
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
  // Privacy was a tab of Service on its first day, and the address of an open page was kept
  if (section === 'service' && one(query.tab) === 'privacy') {
    const company = one(query.company);
    redirect(`/settings/privacy${company ? `?${new URLSearchParams({ company })}` : ''}`);
  }
  const current = settingsSections(tr, me).find((s) => s.id === section);
  if (!current) redirect('/');
  return (
    <Settings
      me={me}
      section={section}
      tab={tabOf(current, one(query.tab))}
      company={one(query.company) ?? null}
      agency={one(query.agency) ?? null}
      version={(section === 'platform' && process.env.APP_VERSION) || null}
    />
  );
}
