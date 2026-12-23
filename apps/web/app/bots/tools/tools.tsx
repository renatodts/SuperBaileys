'use client';

import type { Me } from '../../../lib/types';
import { BotArea } from '../area';
import { AgencyTools } from './agency-tools';

/**
 * "Default tools" of the AI agents (95-ux-review criterion 9): which of them the agency offers.
 */
export function DefaultTools({ me }: { me: Me }) {
  return (
    <BotArea me={me} page="tools">
      <AgencyTools />
    </BotArea>
  );
}
