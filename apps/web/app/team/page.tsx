import { redirect } from 'next/navigation';
import { type Query, teamAddress } from '../../lib/settings';

/** The old address of the team's settings (82-settings-page criterion 4). */
export default async function TeamPage({ searchParams }: { searchParams: Promise<Query> }) {
  redirect(teamAddress(await searchParams));
}
