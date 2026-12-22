import { redirect } from 'next/navigation';
import { canWork } from '../../../lib/brand';
import { requireMe } from '../../../lib/server';
import { OpenConversation } from './open';

export const dynamic = 'force-dynamic';

/** The address a store keeps for a contact (77-store-conversation-link, AD-097): it never changes meaning. */
export default async function ConversationLink({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const me = await requireMe(`/c/${id}`);
  if (!canWork(me)) redirect('/');
  return <OpenConversation me={me} id={id} />;
}
