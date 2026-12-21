import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { TranscriptionSettings } from './settings';

export const dynamic = 'force-dynamic';

export default async function TranscriptionPage() {
  const me = await requireMe();
  // 27-audio-transcription criterion 1: company admins and agency masters, like AI agents
  if (!canWork(me) || !me.canManageTeam) redirect('/');
  return <TranscriptionSettings me={me} />;
}
