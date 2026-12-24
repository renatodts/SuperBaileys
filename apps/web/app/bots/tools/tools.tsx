'use client';

import type { Me } from '../../../lib/types';
import { BotArea, useBotWorkspace } from '../area';
import { OfferedTools } from './offered-tools';

/**
 * "Default tools" of the AI agents (95-ux-review criterion 9): which of them a workspace offers.
 */
export function DefaultTools({ me }: { me: Me }) {
  const workspace = useBotWorkspace(me);
  return (
    <BotArea me={me} page="tools" workspace={workspace}>
      <OfferedTools key={workspace.id} workspaceId={workspace.id} />
    </BotArea>
  );
}
