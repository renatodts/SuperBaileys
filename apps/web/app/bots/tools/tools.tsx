'use client';

import type { Me } from '../../../lib/types';
import { BotArea, useBotCompany } from '../area';
import { OfferedTools } from './offered-tools';

/**
 * "Default tools" of the AI agents (95-ux-review criterion 9): which of them a workspace offers.
 */
export function DefaultTools({ me }: { me: Me }) {
  const company = useBotCompany(me);
  return (
    <BotArea me={me} page="tools" company={company}>
      <OfferedTools key={company.id} companyId={company.id} />
    </BotArea>
  );
}
