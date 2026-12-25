import { redirect } from 'next/navigation';
import { requireMe } from '../../../lib/server';

export const dynamic = 'force-dynamic';

/** The transcription left Bots for Settings › AI connections (131 criterion 11); old links still open it. */
export default async function TranscriptionPage() {
  redirect((await requireMe()).canManageTeam ? '/settings/ai?tab=transcription' : '/');
}
